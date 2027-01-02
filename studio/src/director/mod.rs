//! Native observer engine. The owning service holds this state across WebView lifetimes.
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::LazyLock,
};
mod bridge;
mod cinematic;
mod diagnostics;
mod install;
mod model;
mod policy;
mod presets;
mod telemetry;
mod trainer;
pub use install::normalize as normalize_launch_options;
pub use install::Installer;
use presets::*;
pub use trainer::request;
type Answer = Result<V, String>;
fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn s(v: &V) -> &str {
    v.as_str().unwrap_or_default()
}
fn num(v: &V, d: f64) -> f64 {
    v.as_f64()
        .or_else(|| s(v).parse().ok())
        .filter(|n| n.is_finite())
        .unwrap_or(d)
}
fn n(v: &V) -> f64 {
    num(v, 0.)
}
fn int(v: &V) -> i64 {
    v.as_i64().unwrap_or_else(|| n(v) as i64)
}
fn arr(v: &V) -> &[V] {
    v.as_array().map(|v| v.as_slice()).unwrap_or_default()
}
fn hash(bytes: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(bytes.as_ref()))
}
fn merge(mut a: V, b: &V) -> V {
    if let (Some(m), Some(p)) = (a.as_object_mut(), b.as_object()) {
        m.extend(p.clone())
    }
    a
}
fn read_json(path: &Path) -> V {
    fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}
fn wrap(d: f64) -> f64 {
    (d + 180.).rem_euclid(360.) - 180.
}
fn set_num(v: &mut V, k: &str, f: f64) {
    v[k] = if f.fract() == 0. && f.abs() < 9e15 {
        json!(f as i64)
    } else {
        json!(f)
    }
}
fn hhmmss() -> String {
    chrono::Local::now().format("%H:%M:%S").to_string()
}
static DEFAULTS: LazyLock<V> =
    LazyLock::new(|| serde_json::from_str(include_str!("defaults.json")).unwrap());
static MAPS: LazyLock<V> =
    LazyLock::new(|| serde_json::from_str(include_str!("maps.json")).unwrap());
const BASE: &str = "fluent_kill_transformer.json";
#[cfg(test)]
fn resources() -> PathBuf {
    std::env::current_dir()
        .unwrap()
        .ancestors()
        .find(|a| a.join("tools/director-parity.mjs").is_file())
        .unwrap()
        .join("preview/resources/observer-assets")
}
pub struct Director {
    root: PathBuf,
    assets: PathBuf,
    installer: Installer,
    port: u16,
    account: String,
    sessions: HashMap<String, V>,
    controls: V,
    strategy: V,
    changes: V,
    default_zones: Vec<V>,
    zones: Vec<V>,
    settings: V,
    engine: policy::Predictor,
    cine: cinematic::Cinema,
    trainer: trainer::Trainer,
    live: telemetry::Live,
    mode: String,
    snap: V,
    observed: V,
    clients: usize,
    last_tick: i64,
    last_live: bool,
    hlae: V,
    epoch: i64,
    connection_id: u64,
    slots: V,
    slots_at: i64,
    events: Vec<(String, V)>,
    out: Vec<V>,
    recorder: Option<V>,
}
impl Director {
    pub fn new(data: &Path, resources: &Path, port: u16) -> Self {
        let assets = resources.join("observer-assets");
        let root = data.join("observer");
        let mut bundle = read_json(&assets.join("data/cinematics.json"));
        let mut d = Self {
            installer: Installer::new(data, &assets, port),
            root,
            assets,
            port,
            account: "local".into(),
            sessions: HashMap::new(),
            controls: json!({}),
            strategy: V::Null,
            changes: json!({}),
            default_zones: match bundle["cinematics"].take() {
                V::Array(v) => v,
                _ => Vec::new(),
            },
            zones: vec![],
            settings: V::Null,
            engine: Default::default(),
            cine: Default::default(),
            trainer: Default::default(),
            live: Default::default(),
            mode: "live".into(),
            snap: V::Null,
            observed: V::Null,
            clients: 0,
            last_tick: 0,
            last_live: false,
            hlae: bridge::initial(port),
            epoch: 0,
            connection_id: 0,
            slots: V::Null,
            slots_at: 0,
            events: vec![],
            out: vec![],
            recorder: None,
        };
        d.configure(&json!({}), "", "");
        d
    }
    pub fn installer(&self) -> Installer {
        self.installer.clone()
    }
    pub fn invoke(&mut self, action: &str, payload: &V) -> Option<Answer> {
        let v = self.installer.invoke(action, payload)?;
        if action == "hlae" && payload["action"] == "save-options" {
            if let Ok(ref value) = v {
                self.installer.options = s(&value["extraOptions"]).to_owned();
                self.changes["hlae"] = value["extraOptions"].clone();
            }
        }
        Some(v)
    }
    fn configuration(&self) -> V {
        let mut conf = self.controls.clone();
        conf["cinematics"] = json!({"schemaVersion":4,"settings":merge(self.settings.clone(),&json!({"enabled":false})),"cinematics":self.zones});
        conf
    }
    pub fn take_changes(&mut self) -> Option<V> {
        if self.changes.as_object().is_none_or(|c| c.is_empty()) {
            return None;
        }
        let mut v = std::mem::replace(&mut self.changes, json!({}));
        if v["observer"] == true {
            v["observer"] = self.configuration()
        }
        (!v.as_object()?.is_empty()).then_some(v)
    }
    pub fn configure(&mut self, extras: &V, identity: &str, owner: &str) {
        let user = if identity.is_empty() {
            "local"
        } else {
            identity
        };
        if self.installer.identity != user {
            self.sessions
                .insert(self.installer.identity.clone(), self.configuration());
            self.disconnect();
            self.installer.identity = user.into();
            self.account = user.into();
            self.events.clear();
            self.changes = json!({});
            self.trainer.invalidate();
            self.live = Default::default();
            self.mode = "live".into();
            self.hlae = bridge::initial(self.port);
            self.slots = V::Null;
        }
        if let Ok(opt) = install::normalize(&extras["hlae"]) {
            self.installer.options = opt
        }
        let owns = owner.is_empty() || owner == user;
        let mut saved = if owns {
            extras["observer"].clone()
        } else {
            self.sessions.get(user).cloned().unwrap_or_default()
        };
        if saved["version"] != 1 {
            let mut legacy = V::Null;
            if owns && extras.get("observer").is_none() {
                legacy = read_json(&self.root.join("data/controls.json"))[user].clone();
                saved = json!({"cinematics":read_json(&self.root.join("data/cinematics.json"))})
            }
            if !saved.is_object() {
                saved = json!({})
            }
            saved["version"] = json!(1);
            saved["onboarded"] = json!(legacy["onboarded"] == true);
            saved["strategy"] = legacy["strategy"].clone();
            saved["cinematicEnabled"] = json!(legacy["cinematicEnabled"] == true);
        }
        let library = saved["cinematics"].take();
        saved.as_object_mut().unwrap().remove("cinematics");
        self.strategy = DEFAULTS["strategy"].clone();
        self.strategy_patch(&saved["strategy"]);
        saved["strategy"] = self.strategy.clone();
        self.zones = if library["cinematics"].is_array() && int(&library["schemaVersion"]) <= 4 {
            arr(&library["cinematics"]).iter().map(normalize).collect()
        } else {
            self.default_zones.clone()
        };
        self.settings = merge(DEFAULTS["settings"].clone(), &library["settings"]);
        self.settings["enabled"] = json!(saved["cinematicEnabled"] == true);
        self.engine = Default::default();
        self.cine = Default::default();
        self.snap = V::Null;
        self.recorder = None;
        if self.hlae["cinematicActive"] == true {
            self.stop(false, V::Null);
        }
        self.hlae["recorderMenu"] = merge(
            bridge::initial(self.port)["recorderMenu"].take(),
            &saved["recorder"],
        );
        self.controls = saved;
        self.sync_mode();
        self.sync_prefs();
        if self.clients > 0 {
            self.emit("strategy:updated", self.strategy.clone());
            self.emit("cinematics:updated", self.library());
        }
    }
    fn save(&mut self) {
        self.changes["observer"] = json!(true)
    }
    fn emit(&mut self, name: &str, value: V) {
        if self.clients > 0 {
            self.events.push((name.into(), value));
        }
    }
    pub fn drain(&mut self) -> Vec<(String, V)> {
        std::mem::take(&mut self.events)
    }
    pub fn outgoing(&mut self) -> Vec<V> {
        std::mem::take(&mut self.out)
    }
    pub fn clients(&mut self, count: usize) {
        self.clients = count
    }
    pub fn diagnose_draft(&self,input:&V)->V{
        diagnostics::evaluate(input,&self.snap)
    }
    pub fn snapshot(&mut self) -> V {
        self.evaluate(now(), false);
        self.snap.clone()
    }
    pub fn preflight(&self) -> V {
        json!({"enabled":self.settings["enabled"]==true||self.strategy["autoSwitchEnabled"]==true,"connected":self.hlae["connected"]})
    }
    pub fn tick(&mut self, settings: &V, frame: &V, _raw: &V, time: i64) {
        self.training_events();
        if time - self.last_tick < 48 && time >= self.last_tick {
            return;
        }
        let live = self.live.fresh(time);
        if self.mode == "live"
            && self.cine.active.is_null()
            && self.last_live == live
            && (!live
                || self.clients == 0
                    && self.settings["enabled"] != true
                    && self.strategy["autoSwitchEnabled"] != true)
        {
            return;
        }
        if self.last_live != live {
            self.recorder = None
        }
        self.observed = if live {
            arr(&frame["players"])
                .iter()
                .find(|p| p["id"] == frame["observed"])
                .map(|p| {
                    let custom = &settings["players"][s(&p["id"])]["name"];
                    if s(custom).is_empty() {
                        p["name"].clone()
                    } else {
                        custom.clone()
                    }
                })
                .unwrap_or_default()
        } else {
            V::Null
        };
        self.last_tick = time;
        self.last_live = live;
        self.evaluate(time, true)
    }
    fn evaluate(&mut self, time: i64, advance: bool) {
        let mut frame = if self.mode == "demo_replay" {
            self.trainer
                .frame(advance)
                .unwrap_or_else(|| self.live.standby())
        } else {
            self.live.frame(time)
        };
        let live = self.live.fresh(time);
        let switches = self.switches(time);
        let a = switches["autoSwitchEnabled"] == true;
        let c = switches["cinematicEnabled"] == true;
        let ready = self.hlae["recordingMode"] != true;
        let suppressed = switches["manualSuppressActive"] == true
            || int(&switches["cinematicTakeoverUntil"]) > time;
        self.ensure_model();
        let kill = self.engine.evaluate(&frame, &self.strategy, time);
        let cinema = self.cine.evaluate(
            &frame,
            &kill,
            &self.zones,
            &self.settings,
            time,
            suppressed,
            &self.hlae,
        );
        if self.mode == "live" && live && self.hlae["connected"] == true {
            let pb = &cinema["activePlayback"];
            let target = &kill["observed"];
            match s(&cinema["event"]["type"]) {
                "start" | "chain_start"
                    if c && !suppressed && ready && pb["mode"] == "in_game_hlae" =>
                {
                    self.play(pb, false, true);
                }
                "interrupt" | "zone_exit_stop" | "combat3p_stop" | "pause_end_stop"
                | "disabled_stop" => {
                    self.stop(
                        (a || c) && ready,
                        if a && ready { target.clone() } else { V::Null },
                    );
                }
                "complete"
                    if self.hlae["cinematicActive"] == true
                        && self.hlae["cinematicIsManual"] != true =>
                {
                    self.stop((a || c) && ready, V::Null);
                }
                _ => (),
            }
            self.chain(c && !suppressed && ready && !self.cine.queue.is_empty());
            if a && ready
                && switches["manualSuppressActive"] != true
                && pb.is_null()
                && self.hlae["cinematicActive"] != true
                && target["alive"] == true
            {
                self.spec(target, time)
            }
        }
        for k in ["recentFires", "recentKill", "recentHurt"] {
            if let Some(m) = frame.as_object_mut() {
                m.remove(k);
            }
        }
        if advance && self.clients == 0 {
            self.snap = V::Null;
            return;
        }
        let mut snap = json!({"mode":self.mode,"liveConnected":live,"clientsCount":self.clients,"hlae":self.hlae});
        snap["switches"] = switches;
        snap["recorder"] = self.recorder();
        snap["frame"] = frame;
        snap["killEval"] = kill;
        snap["cineEval"] = cinema;
        self.snap = snap;
        if self.clients > 0 {
            self.emit("director:tick", self.snap.clone())
        }
    }
    fn strategy_patch(&mut self, input: &V) {
        for (key, val) in input.as_object().into_iter().flatten() {
            if key == "featureWeights" {
                for (k, v) in val.as_object().into_iter().flatten() {
                    if self.strategy[key][k].is_number() && v.is_number() {
                        self.strategy[key][k] = v.clone()
                    }
                }
            } else if key != "manualSuppressMs"
                && (self.strategy[key].is_boolean() && val.is_boolean()
                    || self.strategy[key].is_number() && val.is_number())
            {
                self.strategy[key] = val.clone()
            }
        }
    }
    fn update_strategy(&mut self, input: &V) -> V {
        self.strategy_patch(input);
        self.controls["strategy"] = self.strategy.clone();
        self.save();
        self.sync_mode();
        self.emit("strategy:updated", self.strategy.clone());
        self.evaluate(now(), false);
        self.strategy.clone()
    }
    fn update_cine(&mut self, input: &V) -> V {
        for (k, v) in input.as_object().into_iter().flatten() {
            if k == "enabled" && !v.is_boolean() {
                continue;
            }
            if v.is_number() || v.is_boolean() || v.is_string() {
                self.settings[k] = v.clone()
            }
        }
        self.controls["cinematicEnabled"] = self.settings["enabled"].clone();
        self.sync_mode();
        if self.settings["enabled"] != true
            && (self.cine.active["isManual"] == false
                || self.hlae["cinematicActive"] == true && self.hlae["cinematicIsManual"] != true)
        {
            self.cine.finish("自动运镜开关已关闭", now());
            self.stop(self.strategy["autoSwitchEnabled"] == true, V::Null);
        }
        self.changed();
        self.evaluate(now(), false);
        self.settings.clone()
    }
    fn pocket(&mut self, method: &str, body: &V) -> Answer {
        if method == "POST" {
            let key = s(&body["control"]);
            let enabled = &body["enabled"];
            if !enabled.is_boolean()
                || !matches!(
                    key,
                    "autoSwitchEnabled" | "cinematicEnabled" | "manualSuppressEnabled"
                )
                || body.as_object().map(|m| m.len()) != Some(2)
            {
                return Err("400:无效的 AI 导播开关".into());
            }
            if key == "cinematicEnabled" {
                self.update_cine(&json!({"enabled":enabled}));
            } else {
                self.update_strategy(&json!({(key):enabled}));
            }
        } else if method != "GET" {
            return Err("无效的控制请求".into());
        }
        let t = now();
        let live = self.mode == "live" && self.live.fresh(t);
        let st = self.switches(t);
        if self.snap.is_null() || self.clients == 0 {
            self.evaluate(t, false)
        }
        let snap = if live || self.mode != "live" {
            &self.snap
        } else {
            &V::Null
        };
        let active = self.hlae["connected"] == true && self.hlae["cinematicActive"] == true;
        Ok(
            json!({"available":true,"mode":self.mode,"live":live,"switches":{"cinematicEnabled":st["cinematicEnabled"],"autoSwitchEnabled":st["autoSwitchEnabled"],"manualSuppressEnabled":st["manualSuppressEnabled"]},"hlaeConnected":self.hlae["connected"],"source":snap["frame"]["source"].as_str().unwrap_or("standby"),"map":snap["frame"]["map"],"round":snap["frame"]["round"],"recommendation":snap["killEval"]["observed"]["name"],"killProbability":if arr(&snap["frame"]["players"]).is_empty(){&V::Null}else{&snap["killEval"]["maxKillProb"]},"cinematicActive":active,"cinematicName":if active{&snap["cineEval"]["activePlayback"]["name"]}else{&V::Null},"recordingMode":self.hlae["connected"]==true&&self.hlae["recordingMode"]==true,"manualSuppressRemainingMs":st["manualSuppressRemainingMs"],"observed":if live{&self.observed}else{&V::Null}}),
        )
    }
    fn set_mode(&mut self, mode: &str) {
        if self.mode != mode && matches!(mode, "live" | "demo_replay") {
            self.mode = mode.into();
            self.cine = Default::default();
            self.engine.reset();
            self.snap = V::Null;
            self.live.mode_reset();
            self.hlae["lastObservedSteamId"] = V::Null;
            self.hlae["cinematicActive"] = json!(false);
            self.hlae["cinematicIsManual"] = json!(false);
            self.hlae["cinematicClipId"] = V::Null;
        }
    }
    pub fn request(
        &mut self,
        method: &str,
        path: &str,
        query: &V,
        body: &V,
        bytes: &[u8],
    ) -> Option<Answer> {
        if path == "/api/lan-observer-local" {
            return Some(self.pocket(method, body));
        }
        if path == "/api/camera-test-cleanup" {
            return Some(self.cleanup(method, body));
        }
        let route = path.strip_prefix("/api/observer/")?;
        Some(match (method, route) {
            ("POST", "onboarding") => {
                self.controls["onboarded"] = json!(true);
                self.save();
                Ok(json!({"ok":true}))
            }
            ("GET", "status") => {
                if self.snap.is_null() || now() - self.last_tick > 150 {
                    self.evaluate(now(), false)
                }
                Ok(
                    json!({"mode":self.mode,"liveConnected":self.live.fresh(now()),"onboardingPending":self.controls["onboarded"]!=true,"switches":self.switches(now()),"recorder":self.recorder(),"strategy":self.strategy,"activeModel":self.engine.info,"hlae":self.hlae,"cinematics":self.library(),"snapshot":self.snap,"maps":*MAPS}),
                )
            }
            ("POST", "mode") => {
                self.set_mode(s(&body["mode"]));
                Ok(json!({"mode":self.mode}))
            }
            ("GET", "maps") => Ok(MAPS.clone()),
            ("GET", "strategy") => Ok(self.strategy.clone()),
            ("POST", "strategy") => Ok(self.update_strategy(body)),
            (_, p) if p.starts_with("cinematics") => self.presets(method, p, body, bytes),
            (_, p) if p.starts_with("hlae/") => self.hlae_api(method, p, body),
            (_, p) if p.starts_with("models") || p.starts_with("demos") => {
                self.models(method, p, query, body)
            }
            _ => return None,
        })
    }
}

/// Validate imported observer settings before publishing or replacing a work copy.
pub fn validate_configuration(input: &V) -> Result<(), String> {
    if input.is_null() {
        return Ok(());
    }
    let bad = "AI 导播配置数据无效或来自较新版本";
    let cine = &input["cinematics"];
    let scalar = |v: &V| v.is_boolean() || v.is_number() || v.is_string();
    let scalar_map = |v: &V| v.as_object().is_some_and(|m| m.values().all(scalar));
    if input["version"] != 1
        || cine["schemaVersion"] != 4
        || !scalar_map(&cine["settings"])
        || !cine["cinematics"].is_array()
        || arr(&cine["cinematics"]).len() > 250
        || !input["onboarded"].is_boolean()
        || !input["cinematicEnabled"].is_boolean()
        || input.get("recorder").is_some_and(|r| !scalar_map(r))
    {
        return Err(bad.into());
    }
    let mut ids = HashSet::new();
    for z in arr(&cine["cinematics"]) {
        if s(&z["id"]).is_empty()
            || !ids.insert(s(&z["id"]))
            || !z["cameras"].is_array()
            || arr(&z["cameras"]).len() > 64
        {
            return Err(bad.into());
        }
        for c in arr(&z["cameras"]) {
            if !c["camera"].is_object()
                || !c["waypoints"].is_array()
                || arr(&c["waypoints"]).len() > 2500
                || !arr(&c["waypoints"]).iter().all(V::is_object)
            {
                return Err(bad.into());
            }
        }
    }
    for (key, v) in input["strategy"].as_object().ok_or(bad)? {
        if key == "featureWeights" {
            if !v.as_object().is_some_and(|m| m.values().all(V::is_number)) {
                return Err(bad.into());
            }
        } else if !v.is_number() && !v.is_boolean() {
            return Err(bad.into());
        }
    }
    let custom = &input["customModel"];
    if !custom.is_null() {
        let name = s(&custom["filename"]);
        if name.len() > 185
            || !name.to_ascii_lowercase().ends_with(".json")
            || name.len() < 6
            || !name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
        {
            return Err(bad.into());
        }
        let data = &custom["model"];
        if serde_json::to_vec(data).map_err(err)?.len() > 8 * 1024 * 1024 {
            return Err(bad.into());
        }
        model::Network::new(data).map_err(|_| bad)?;
    }
    Ok(())
}
