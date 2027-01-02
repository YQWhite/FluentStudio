//! Main station only. The recorder is the existing Replay installation.
use super::*;
use aes_gcm::{aead::Aead, Aes256Gcm, KeyInit, Nonce};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD as B64},
    Engine as _,
};
use cloud::{hash, simple};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read},
    net::{Ipv4Addr, TcpListener, TcpStream},
    os::windows::process::CommandExt,
    process::{Child, Command, Stdio},
    sync::Weak,
};
use x25519_dalek::PublicKey;
const LIMIT: usize = 18 * 1024 * 1024;
const MAGIC: &str = "FLUENT_REPLAY_1";
type Pending = Arc<Mutex<HashMap<String, mpsc::Sender<Reply>>>>;
fn uid() -> String {
    Uuid::new_v4().to_string()
}
fn valid(v: &V) -> bool {
    v.as_str()
        .is_some_and(|s| s.len() == 36 && Uuid::parse_str(s).is_ok())
}
fn finish(map: &Pending, v: &V) {
    if let Some(tx) = lock(map).remove(text(v, "id")) {
        let _ = tx.send(if v["ok"] == true {
            Ok(v["data"].clone())
        } else {
            Err(text(v, "error").to_string())
        });
    }
}
fn wait(map: &Pending, id: &str, rx: mpsc::Receiver<Reply>, timeout: u64) -> Reply {
    let r = rx.recv_timeout(Duration::from_secs(timeout));
    lock(map).remove(id);
    r.map_err(|_| "回放服务未响应".to_string())?
}
struct Worker {
    process: Child,
    requests: Pending,
}
impl Worker {
    fn start(h: &Hub) -> Result<Self, String> {
        let path = h.resources.join("replay/Fluent.ReplayWorker.exe");
        let mut process = Command::new(path)
            .creation_flags(0x08000000)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(err)?;
        let requests: Pending = Default::default();
        let map = requests.clone();
        let out = process.stdout.take().unwrap();
        let hub = h.weak.get().unwrap().clone();
        thread::spawn(move || {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                let Ok(v) = serde_json::from_str::<V>(&line) else {
                    continue;
                };
                if v["event"] == "disconnected" {
                    if let Some(h) = hub.upgrade() {
                        h.replay.obs_lost()
                    }
                } else {
                    finish(&map, &v)
                }
            }
            lock(&map).clear();
            if let Some(h) = hub.upgrade() {
                h.replay.obs_lost()
            }
        });
        Ok(Self { process, requests })
    }
    fn call(&mut self, a: &str, p: &V) -> Reply {
        let id = uid();
        let (tx, rx) = mpsc::channel();
        lock(&self.requests).insert(id.clone(), tx);
        let input = self.process.stdin.as_mut().ok_or("OBS 引擎已断开")?;
        writeln!(input, "{}", json!({"id":id,"action":a,"data":p})).map_err(err)?;
        wait(
            &self.requests,
            &id,
            rx,
            if a == "connect" { 48 } else { 24 },
        )
    }
}
impl Drop for Worker {
    fn drop(&mut self) {
        self.process.stdin.take();
    }
}
#[derive(Default)]
struct Round {
    label: String,
    id: String,
    index: i64,
    map: String,
    closed: bool,
    order: i64,
    counts: HashMap<String, i64>,
    live: bool,
}
pub struct Replay {
    state: Mutex<V>,
    worker: Mutex<Option<Worker>>,
    requests: Pending,
    peer: Mutex<Option<mpsc::SyncSender<V>>>,
    round: Mutex<Round>,
    play: Mutex<V>,
    serial: Mutex<()>,
    session: Mutex<String>,
    pub dirty: AtomicBool,
    assets: Mutex<V>,
}
fn params(v: &V) -> V {
    let f = |k: &str, lo: f64, hi: f64, d: f64| {
        (v[k].as_f64().unwrap_or(d).clamp(lo, hi) * 10.).round() / 10.
    };
    json!({"gotvDelay":f("gotvDelay",0.,180.,5.),"pre":f("pre",1.,10.,3.),"post":f("post",1.,8.,2.),"ndiName":text(v,"ndiName").trim().chars().take(120).collect::<String>(),"retentionRounds":v["retentionRounds"].as_i64().unwrap_or(2).clamp(1,20)})
}
impl Replay {
    pub fn new(data: &Path) -> Self {
        let cfg = params(&read_json(&data.join("replay-control.json")));
        let state = json!({"role":"main","waiting":false,"paired":false,"host":"","synchronized":false,"syncedAt":0,"obsConnected":false,"obsRestartRequired":false,"peerReady":false,"obsReady":false,"ndiName":"","config":cfg,"clips":[],"enabled":false,"busy":"","error":"","notice":"","recording":false,"playing":false,"version":"","recoveryRequired":false,"network":{"mode":"lan","devices":[],"message":""}});
        Self {
            state: Mutex::new(state),
            worker: Mutex::new(None),
            requests: Default::default(),
            peer: Mutex::new(None),
            round: Mutex::new(Round::default()),
            play: Mutex::new(V::Null),
            serial: Mutex::new(()),
            session: Mutex::new(String::new()),
            dirty: AtomicBool::new(false),
            assets: Mutex::new(json!({})),
        }
    }
    pub fn apply_config(&self, value: &V) {
        if !value.is_object() {
            return;
        }
        let mut state = lock(&self.state);
        let mut merged = params(value);
        merged["ndiName"] = value.get("ndiName").filter(|v|v.is_string()).cloned().unwrap_or_else(||state["config"]["ndiName"].clone());
        if state["config"] != merged {
            state["config"] = merged;
            self.dirty.store(true, Ordering::Release);
        }
    }
    pub(crate) fn portable(&self)->V{let state=lock(&self.state);json!({"gotvDelay":state["config"]["gotvDelay"],"pre":state["config"]["pre"],"post":state["config"]["post"],"retentionRounds":state["config"]["retentionRounds"],"ndiName":state["config"]["ndiName"]})}
    pub fn importing_allowed(&self) -> bool {
        let s = lock(&self.state);
        s["playing"] != true && text(&s, "busy").is_empty()
    }
    fn obs_lost(&self) {
        let mut v = lock(&self.state);
        v["obsConnected"] = json!(false);
        v["obsReady"] = json!(false);
        if v["playing"] == true {
            v["recoveryRequired"] = json!(true)
        }
    }
    fn worker(&self, h: &Hub, action: &str, p: V) -> Reply {
        let mut w = lock(&self.worker);
        if w.as_mut()
            .is_none_or(|w| w.process.try_wait().ok().flatten().is_some())
        {
            *w = Some(Worker::start(h)?)
        }
        w.as_mut().unwrap().call(action, &p)
    }
    fn send(&self, v: V) -> Result<(), String> {
        lock(&self.peer)
            .as_ref()
            .ok_or("副机尚未配对")?
            .try_send(v)
            .map_err(|_| "副机连接繁忙".into())
    }
    fn request(&self, a: &str, mut p: V) -> Reply {
        let id = uid();
        p["id"] = json!(id);
        p["action"] = json!(a);
        p["type"] = json!("command");
        let (tx, rx) = mpsc::channel();
        lock(&self.requests).insert(id.clone(), tx);
        if matches!(a, "play" | "play-timeline") {
            lock(&self.play)["id"] = json!(id)
        }
        if let Err(e) = self.send(p) {
            lock(&self.requests).remove(&id);
            return Err(e);
        }
        wait(
            &self.requests,
            &id,
            rx,
            if a == "prepare-timeline" { 33 } else { 25 },
        )
    }
    pub fn frame(&self, f: &V) {
        if lock(&self.peer).is_none() {
            return;
        }
        let mut r = lock(&self.round);
        let phase = text(f, "phase");
        let map = text(f, "map");
        let kind = text(f, "mapPhase");
        let index = f["round"].as_i64().unwrap_or(0);
        let reset = matches!(kind, "warmup" | "waiting") || matches!(phase, "warmup" | "waiting");
        let end = f["roundState"] == "over"
            || matches!(phase, "over" | "gameover" | "intermission")
            || matches!(kind, "gameover" | "intermission");
        let live = !reset
            && !end
            && (matches!(phase, "live" | "bomb" | "defuse") || f["roundState"] == "live");
        if reset || r.map != map {
            *r = Round {
                order: r.order,
                ..Default::default()
            }
        }
        if reset {
            return;
        }
        let s = lock(&self.state);
        let close = |r: &mut Round| {
            r.closed = true;
            if s["roundReplay"] == true {
                let _ = self.send(json!({"type":"round-closed","id":r.id}));
            }
        };
        if !r.id.is_empty()
            && !r.closed
            && index == r.index + 1
            && (live || phase == "freezetime" || f["roundState"] == "freezetime")
        {
            close(&mut r)
        }
        if live && (r.id.is_empty() || r.index != index) {
            *r = Round {
                label: format!("{map}:{index}"),
                id: uid(),
                index,
                map: map.into(),
                order: r.order + 1,
                ..Default::default()
            }
        }
        let finishing =
            end && !r.id.is_empty() && !r.closed && (index == r.index || index == r.index + 1);
        for p in f["players"].as_array().into_iter().flatten() {
            let id = text(p, "id");
            let n = p["roundKills"].as_i64().unwrap_or(0);
            let old = r.counts.insert(id.into(), n).unwrap_or(n);
            if s["peerReady"] == true
                && !r.closed
                && (live || finishing && r.live)
                && n > old
                && id.starts_with("7656119")
                && id.len() == 17
            {
                let mut kill = json!({"id":uid(),"steamId":id,"name":p["name"],"round":r.label,"roundId":r.id,"roundOrder":r.order,"kills":n,"count":n-old});
                kill.as_object_mut()
                    .unwrap()
                    .extend(s["config"].as_object().unwrap().clone());
                let _ = self.send(json!({"type":"kill","kill":kill}));
            }
        }
        r.live = live;
        if finishing {
            close(&mut r)
        }
    }
    fn manifest(&self, h: &Hub) {
        let s = lock(&h.live).settings.clone();
        let players = s["library"]["players"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|p| {
                let mut v = json!({});
                for k in [
                    "steamId", "name", "realName", "country", "avatar", "portrait", "isCoach",
                ] {
                    if let Some(x) = p.get(k) {
                        v[k] = x.clone()
                    }
                }
                v
            })
            .collect::<Vec<_>>();
        let mut canvas = serde_json::from_str::<V>(include_str!("config/defaults.json")).unwrap()
            ["canvas"]
            .clone();
        canvas["nodes"] = json!({"scoreboard.emblem":{"asset":text(&s["canvas"]["nodes"]["scoreboard.emblem"],"asset")}});
        let mut selected = json!({"library":{"players":players,"teams":s["library"]["teams"]},"output":{"safeArea":s["output"]["safeArea"]},"visible":{"focus":s["visible"]["focus"]},"broadcast":{"ctColor":s["broadcast"]["ctColor"],"tColor":s["broadcast"]["tColor"],"motion":s["broadcast"]["motion"]},"canvas":canvas});
        for k in [
            "schemaVersion",
            "event",
            "stage",
            "teams",
            "players",
            "matchRules",
            "focus",
        ] {
            selected[k] = s[k].clone()
        }
        let mut assets = json!({});
        fn walk(v: &V, assets: &mut V, data: &Path) {
            match v {
                V::String(s)
                    if s.starts_with("/uploads/")
                        && s.len() <= 149
                        && !s.contains("..")
                        && s[9..]
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)) =>
                {
                    let file = data.join(&s[1..]);
                    if file
                        .symlink_metadata()
                        .is_ok_and(|m| m.is_file() && m.len() <= 12 * 1024 * 1024)
                    {
                        if let Ok(bytes) = fs::read(&file) {
                            assets[s] = json!(hash(bytes))
                        }
                    }
                }
                V::Object(o) => {
                    for v in o.values() {
                        walk(v, assets, data)
                    }
                }
                V::Array(a) => {
                    for v in a {
                        walk(v, assets, data)
                    }
                }
                _ => {}
            }
        }
        walk(&selected, &mut assets, &h.data);
        *lock(&self.assets) = assets.clone();
        let retention = lock(&self.state)["config"]["retentionRounds"].clone();
        let _=self.send(json!({"type":"settings","settings":selected,"assets":assets,"retention":retention,"shotWindows":true}));
    }
    fn receive(&self, h: &Hub, v: V) {
        if v["type"] == "response" {
            finish(&self.requests, &v);
            return;
        }
        if v["type"] == "asset-request" {
            let name = text(&v, "ref");
            let expected = lock(&self.assets)[name].clone();
            if expected.is_string() {
                if let Ok(bytes) = fs::read(h.data.join(&name[1..])) {
                    if expected == hash(&bytes) {
                        let _=self.send(json!({"type":"asset","ref":name,"digest":expected,"bytes":STANDARD.encode(bytes)}));
                    }
                }
            }
            return;
        }
        let mut s = lock(&self.state);
        match text(&v, "type") {
            "status" => {
                for key in ["roundReplay", "transport"] {
                    s[if key == "transport" { "modern" } else { key }] = json!(v[key] == true)
                }
                s["peerReady"] = json!(v["ready"] == true);
                if v["ready"] == true {
                    s["synchronized"] = json!(true);
                    s["syncedAt"] = json!(now())
                }
                s["ndiName"] = json!(text(&v, "ndiName").chars().take(120).collect::<String>());
                s["version"] = json!(text(&v, "version").chars().take(24).collect::<String>())
            }
            "clip" if valid(&v["clip"]["id"]) => {
                let mut clip = v["clip"].clone();
                clip["time"] = json!(now());
                clip.as_object_mut().unwrap().retain(|k, _| {
                    matches!(
                        k.as_str(),
                        "id" | "time"
                            | "count"
                            | "player"
                            | "round"
                            | "milliseconds"
                            | "roundOrder"
                            | "roundId"
                            | "confirmed"
                    )
                });
                let clips = s["clips"].as_array_mut().unwrap();
                clips.insert(0, clip);
                clips.truncate(256);
            }
            "round-recorded" if valid(&v["id"]) => {
                let found = s["clips"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|c| c["roundId"] == v["id"])
                    .collect::<Vec<_>>();
                if let Some(c) = found.first() {
                    if number(c, "roundOrder") > number(&s["latestRecordedRound"], "order") {
                        s["latestRecordedRound"] = json!({"id":v["id"],"label":c["round"],"order":c["roundOrder"],"count":found.len()})
                    }
                }
            }
            "pruned" => {
                if let Some(ids) = v["ids"].as_array().filter(|v| v.len() <= 256) {
                    s["clips"]
                        .as_array_mut()
                        .unwrap()
                        .retain(|c| !ids.contains(&c["id"]))
                }
            }
            "clock" if s["playing"] == true => {
                let mut p = lock(&self.play);
                if p["id"] == v["id"] && s["transport"].is_object() {
                    let tr = &mut s["transport"];
                    let dur = tr["durationMs"].as_f64().unwrap_or(0.);
                    let pos = v["positionMs"].as_f64().unwrap_or(0.).clamp(0., dur);
                    let rate = v["rate"].as_f64().unwrap_or(1.).clamp(0.25, 2.);
                    tr["positionMs"] = json!(pos);
                    tr["rate"] = json!(rate);
                    tr["playing"] = json!(true);
                    p["deadline"] = json!(now() + ((dur - pos) / rate) as i64 + 1200)
                }
            }
            "ended" if s["playing"] == true => {
                let mut p = lock(&self.play);
                if p["id"] == v["id"] || v["failed"] == true {
                    p["next"] = json!(
                        v["failed"] != true && p["queue"].as_array().is_some_and(|q| !q.is_empty())
                    );
                    p["deadline"] = json!(now());
                }
            }
            "fault" => {
                s["error"] = json!(text(&v, "message").chars().take(250).collect::<String>())
            }
            _ => {}
        }
    }
    fn finish(&self, h: &Hub, confirmed: bool) -> Result<(), String> {
        let p = lock(&self.play).clone();
        if p.is_null() {
            return Ok(());
        }
        if p["switched"] == true && !confirmed {
            if let Err(e) = self.worker(
                h,
                "return",
                json!({"transitions":true,"returnScene":p["returnScene"]}),
            ) {
                lock(&self.state)["recoveryRequired"] = json!(true);
                lock(&self.play)["deadline"] = V::Null;
                return Err(e);
            }
        }
        *lock(&self.play) = V::Null;
        let _ = self.send(json!({"type":"command","action":"stop","id":uid()}));
        let mut s = lock(&self.state);
        s["playing"] = json!(false);
        s["transport"] = V::Null;
        s["recoveryRequired"] = json!(false);
        Ok(())
    }
    fn play(&self, h: &Hub, p: &V, sequence: bool) -> Result<(), String> {
        let s = lock(&self.state).clone();
        let id = if sequence {
            &s["latestRecordedRound"]["id"]
        } else {
            &p["id"]
        };
        let list = s["clips"]
            .as_array()
            .unwrap()
            .iter()
            .rev()
            .filter(|c| c[if sequence { "roundId" } else { "id" }] == *id)
            .map(|c| c["id"].clone())
            .collect::<Vec<_>>();
        if !valid(id)
            || list.is_empty()
            || sequence && s["roundReplay"] != true
            || s["obsReady"] != true
            || s["peerReady"] != true
            || s["playing"] == true
        {
            return Err("请先配置 OBS 并等待副机片段".into());
        }
        let modern = s["modern"] == true;
        let result = if modern {
            self.request("prepare-timeline", json!({"clips":list}))?
        } else {
            self.request("prepare", json!({"clip":list[0],"sequence":sequence}))?
        };
        let duration = result["durationMs"]
            .as_i64()
            .unwrap_or(6000)
            .clamp(1, list.len() as i64 * 18000 + 1000);
        *lock(&self.play) = json!({"switched":false});
        lock(&self.state)["playing"] = json!(true);
        let switched = self.worker(h, "switch", json!({"ndiName":ndi(&s),"transitions":true}))?;
        *lock(&self.play) = json!({"switched":true,"returnScene":switched["returnScene"],"deadline":now()+duration+1200});
        if !modern && list.len() > 1 {
            lock(&self.play)["queue"] = json!(&list[1..]);
        }
        if modern {
            lock(&self.state)["transport"] = json!({"durationMs":duration,"positionMs":0,"rate":1,"playing":false,"kills":result["kills"]});
        }
        self.request(if modern { "play-timeline" } else { "play" }, json!({}))?;
        Ok(())
    }
    pub fn invoke(&self, h: &Hub, p: &V) -> Reply {
        let a = text(p, "action");
        if a == "status" {
            let mut state = lock(&self.state).clone();
            state["configured"] = json!(lock(&h.cloud.ticket)["payload"]["expires"]
                .as_i64()
                .is_some_and(|v| v > now()));
            state["gsiConnected"] = json!(now() - lock(&h.live).last < 6000);
            return Ok(state);
        }
        if h.cloud.identity() == "local" && a != "install-environment" {
            return Err("设备配对需要登录".into());
        }
        let _serial = self
            .serial
            .try_lock()
            .map_err(|_| "请等待当前回放操作完成")?;
        let s = lock(&self.state).clone();
        lock(&self.state)["busy"] = json!(a);
        let result = (|| -> Result<(), String> {
            match a {
                "wait" | "set-network" => {
                    let mode = if a == "wait" {
                        text(&s["network"], "mode")
                    } else {
                        text(p, "mode")
                    };
                    if !matches!(mode, "lan" | "p2p")
                        || s["playing"] == true
                        || s["peerReady"] == true
                    {
                        return Err("当前无法切换回放网络".into());
                    }
                    if lock(&h.cloud.ticket)["payload"]["expires"]
                        .as_i64()
                        .unwrap_or(0)
                        < now() + 10000
                    {
                        h.cloud.refresh_ticket()?
                    }
                    disconnect_tunnels();
                    let id = uid();
                    *lock(&self.session) = id.clone();
                    {
                        let mut s = lock(&self.state);
                        s["enabled"] = json!(true);
                        s["waiting"] = json!(true);
                        s["network"] = json!({"mode":mode,"devices":[]})
                    }
                    let h = h.weak.get().unwrap().clone();
                    let mode = mode.to_owned();
                    thread::spawn(move || directory(h, id, mode));
                }
                "disconnect" if s["playing"] != true => self.stop(),
                "save-config" => {
                    let cfg = params(p);
                    save_json(&h.data.join("replay-control.json"), &cfg)?;
                    lock(&self.state)["config"] = cfg.clone();
                    let mut portable = cfg;
                    let ndi=portable["ndiName"].take();
                    let mut store=lock(&h.store);
                    store.set_extra("replay", portable)?;
                    store.set_extra("replayNdiName", ndi)?;
                    self.dirty.store(true, Ordering::Release);
                }
                "setup" | "reconnect-obs" => {
                    if a == "setup" {
                        if s["playing"] == true {
                            return Err("请先结束回放".into());
                        }
                        let path = stinger(h)?;
                        self.worker(h, "install-transitions", json!({"file":path}))?;
                    }
                    self.worker(h, "connect", json!({"launch":true}))?;
                    lock(&self.state)["obsConnected"] = json!(true);
                    if a == "setup" {
                        self.worker(h, "setup-main", json!({"ndiName":ndi(&s)}))?;
                    } else {
                        let r = self.worker(h, "inspect-main", json!({}))?;
                        if r["replay"] == false {
                            self.finish(h, true)?
                        }
                    }
                    lock(&self.state)["obsReady"] = json!(true);
                }
                "play" | "play-last-round" => {
                    if let Err(e) = self.play(h, p, a == "play-last-round") {
                        if s["playing"] != true {
                            self.finish(h, false)?
                        }
                        return Err(e);
                    }
                }
                "speed" if s["playing"] == true && s["modern"] == true => {
                    let rate =
                        (p["rate"].as_f64().unwrap_or(1.).clamp(0.25, 2.) * 20.).round() / 20.;
                    self.request("speed", json!({"rate":rate}))?;
                }
                "confirm-live" | "stop" => self.finish(h, a == "confirm-live")?,
                "install-environment" if s["playing"] != true => install(h)?,
                _ => return Err("当前设备或回放状态不支持此操作".into()),
            }
            Ok(())
        })();
        {
            let mut s = lock(&self.state);
            s["busy"] = json!("");
            s["error"] = json!(result.as_ref().err().cloned().unwrap_or_default())
        }
        result?;
        self.invoke(h, &json!({"action":"status"}))
    }
    pub fn stop(&self) {
        lock(&self.session).clear();
        disconnect_tunnels();
        *lock(&self.peer) = None;
        let mut s = lock(&self.state);
        s["clips"] = json!([]);
        s["latestRecordedRound"] = V::Null;
        s["network"]["devices"] = json!([]);
        s["network"]["peerName"] = V::Null;
        s["network"]["plan"] = V::Null;
        for k in ["paired", "waiting", "enabled", "peerReady", "synchronized"] {
            s[k] = json!(false)
        }
        s["network"]["code"] = V::Null;
    }
}
fn ndi(s: &V) -> &str {
    let name = text(&s["config"], "ndiName");
    if name.is_empty() || s["network"]["mode"] == "p2p" {
        text(s, "ndiName")
    } else {
        name
    }
}

fn stinger(h: &Hub) -> Result<PathBuf, String> {
    const FILE: &str = "fluent-replay-stinger.webm";
    const SHA: &str = "cb2b0cba5bcdf25bc378712481308c810c598c6140776e292a9f5b799b92aecf";
    let path = h.data.join(FILE);
    if fs::read(&path).is_ok_and(|b| hash(b) == SHA) {
        return Ok(path);
    }
    let url=format!("https://cn-nb2.rains3.com/fluentstudio/dependencies/broadcast-assets/replay-stinger/{SHA}/{FILE}");
    get_asset(
        "https://fluentapi.shamirocloud.cn/v1/client/broadcast-assets/replay-stinger",
        &url,
        SHA,
        878593,
        &path,
    )?;
    Ok(path)
}
fn get_asset(
    src: &str,
    destination: &str,
    sha: &str,
    size: u64,
    file: &Path,
) -> Result<(), String> {
    let mut response = cloud::client()?.get(src).send().map_err(err)?;
    if response.status().is_redirection() {
        let link = response
            .headers()
            .get("location")
            .and_then(|v| v.to_str().ok())
            .filter(|s| s.split('?').next() == Some(destination))
            .ok_or("组件下载地址无效")?;
        response = cloud::client()?.get(link).send().map_err(err)?;
    }
    let mut bytes = vec![];
    response
        .error_for_status()
        .map_err(err)?
        .take(size + 1)
        .read_to_end(&mut bytes)
        .map_err(err)?;
    if bytes.len() as u64 != size || hash(&bytes) != sha {
        return Err("下载组件未通过完整性校验".into());
    }
    service::write_file(file, &bytes)
}
fn install(h: &Hub) -> Result<(), String> {
    environment::run(h)
}
fn directory(weak: Weak<Hub>, session: String, mode: String) {
    let mut plan = String::new();
    let mut next = Instant::now();
    loop {
        let Some(h) = weak.upgrade() else { break };
        let r = &h.replay;
        if *lock(&r.session) != session || h.cloud.identity() == "local" {
            break;
        }
        if Instant::now() >= next {
            let interfaces = if_addrs::get_if_addrs()
                .unwrap_or_default()
                .into_iter()
                .filter_map(|n| {
                    if n.is_loopback()
                        || n.name.contains("FluentReplay")
                        || n.name.contains("EasyTier")
                    {
                        return None;
                    }
                    if let if_addrs::IfAddr::V4(addr) = n.addr {
                        Some(json!({"ip":addr.ip,"mask":addr.netmask}))
                    } else {
                        None
                    }
                })
                .collect::<Vec<_>>();
            let ticket = lock(&h.cloud.ticket).clone();
            let result=h.cloud.call("POST","/v1/desktop/replay-network",&json!({"action":"status","instance":session,"mode":mode,"name":env::var("COMPUTERNAME").unwrap_or_default(),"client":{"version":env!("CARGO_PKG_VERSION"),"protocol":1,"settingsSchema":2},"interfaces":interfaces,"ticket":ticket}));
            if *lock(&r.session) != session {
                break;
            }
            let mut s = lock(&r.state);
            match result {
                Ok(v) => {
                    for key in ["code", "devices", "compatibility"] {
                        s["network"][key] = v[key].clone()
                    }
                    let p = &v["plan"];
                    let key = text(p, "id");
                    if v["compatibility"]["compatible"] == false {
                        s["error"] = json!("主端与 Replay 协议不兼容");
                        *lock(&r.peer) = None;
                        plan.clear()
                    } else if !key.is_empty()
                        && key != plan
                        && p["peerDevice"].is_string()
                        && p["peerKey"].is_string()
                    {
                        plan = key.into();
                        s["network"]["peerName"] = p["peerName"].clone();
                        s["network"]["path"] = p["mode"].clone();
                        s["network"]["message"] = json!("正在连接副机");
                        s["network"]["plan"] = json!(key);
                        let weak = weak.clone();
                        let p = p.clone();
                        let session = session.clone();
                        thread::spawn(move || {
                            if let Err(e) = listen(weak.clone(), session, p) {
                                if let Some(h) = weak.upgrade() {
                                    lock(&h.replay.state)["error"] = json!(e)
                                }
                            }
                        });
                    } else if key.is_empty() && s["paired"] != true {
                        plan.clear();
                        s["network"]["plan"] = V::Null;
                        s["network"]["message"] = json!("等待副机输入配对码");
                    }
                }
                Err(e) => s["network"]["message"] = json!(e),
            }
            next = Instant::now() + Duration::from_secs(if plan.is_empty() { 3 } else { 8 });
        }
        thread::sleep(Duration::from_millis(250));
    }
}
fn active(h: &Hub, session: &str, p: &V) -> bool {
    let current = lock(&h.replay.session).clone();
    current == session
        && lock(&h.replay.state)["network"]["plan"] == p["id"]
        && h.cloud.identity() != "local"
}
fn listen(weak: Weak<Hub>, session: String, p: V) -> Result<(), String> {
    let h = weak.upgrade().ok_or("已关闭")?;
    let r = &h.replay;
    let tunnel = if p["mode"] == "p2p" {
        Some(Tunnel::open(&h, &p)?)
    } else if p["mode"] == "lan" {
        None
    } else {
        return Err("未知回放网络".into());
    };
    let bind = tunnel.as_ref().map_or(Ipv4Addr::UNSPECIFIED, |x| x.ip);
    let listener = TcpListener::bind((bind, 42532)).map_err(err)?;
    listener.set_nonblocking(true).map_err(err)?;
    while active(&h, &session, &p) {
        match listener.accept() {
            Ok((stream, addr)) => {
                let std::net::IpAddr::V4(ip) = addr.ip() else {
                    continue;
                };
                if let Some(t) = &tunnel {
                    if t.peer != ip {
                        continue;
                    }
                } else if !ip.is_private() && !ip.is_loopback() && !ip.is_link_local()
                    || !p["addresses"]
                        .as_array()
                        .is_some_and(|a| a.contains(&json!(ip)))
                {
                    continue;
                }
                let result = connection(&h, stream, &session, &p);
                *lock(&r.peer) = None;
                lock(&r.requests).clear();
                *lock(&r.round) = Round::default();
                {
                    let mut s = lock(&r.state);
                    s["paired"] = json!(false);
                    s["synchronized"] = json!(false);
                    s["peerReady"] = json!(false);
                    s["clips"] = json!([]);
                    s["latestRecordedRound"] = V::Null;
                    if let Err(e) = result {
                        s["error"] = json!(e)
                    }
                }
                let _serial = lock(&r.serial);
                let _ = r.finish(&h, false);
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(100))
            }
            Err(e) => return Err(err(e)),
        }
    }
    Ok(())
}
struct Codec {
    cipher: Aes256Gcm,
    seq: u64,
}
impl Codec {
    fn new(shared: &[u8], salt: &[u8], role: &str) -> Self {
        let mut key = [0; 32];
        hkdf::Hkdf::<Sha256>::new(Some(salt), shared)
            .expand(format!("{MAGIC}{role}").as_bytes(), &mut key)
            .unwrap();
        Self {
            cipher: Aes256Gcm::new_from_slice(&key).unwrap(),
            seq: 0,
        }
    }
    fn iv(&mut self) -> [u8; 12] {
        let mut iv = [0u8; 12];
        iv[4..].copy_from_slice(&self.seq.to_be_bytes());
        self.seq += 1;
        iv
    }
    fn write(&mut self, w: &mut impl Write, v: &V) -> Result<(), String> {
        let iv = self.iv();
        let input = serde_json::to_vec(v).map_err(err)?;
        if input.len() > LIMIT * 3 / 4 - 24 {
            return Err("回放控制数据过大".into());
        }
        let bytes = self
            .cipher
            .encrypt(Nonce::from_slice(&iv), input.as_slice())
            .map_err(|_| "回放封装失败")?;
        writeln!(w, "\"{}\"", B64.encode(bytes)).map_err(err)
    }
    fn read(&mut self, s: &str) -> Reply {
        let iv = self.iv();
        let value = serde_json::from_str::<String>(s).map_err(err)?;
        let data = B64.decode(value).map_err(err)?;
        let bytes = self
            .cipher
            .decrypt(Nonce::from_slice(&iv), data.as_slice())
            .map_err(|_| "回放消息校验失败")?;
        serde_json::from_slice(&bytes).map_err(err)
    }
}
fn line(r: &mut impl BufRead, limit: usize) -> Result<String, String> {
    let mut s = String::new();
    r.take(limit as u64 + 1).read_line(&mut s).map_err(err)?;
    if !s.ends_with('\n') || s.len() > limit {
        return Err("回放连接已关闭或消息超长".into());
    }
    Ok(s)
}
fn connection(h: &Hub, mut tcp: TcpStream, session: &str, plan: &V) -> Result<(), String> {
    tcp.set_nonblocking(false).map_err(err)?;
    tcp.set_nodelay(true).map_err(err)?;
    tcp.set_read_timeout(Some(Duration::from_secs(5)))
        .map_err(err)?;
    tcp.set_write_timeout(Some(Duration::from_secs(5)))
        .map_err(err)?;
    let local = lock(&h.cloud.ticket).clone();
    if local["payload"]["expires"].as_i64().unwrap_or(0) <= now() {
        return Err("配对身份已过期".into());
    }
    let nonce = rand::random::<[u8; 24]>();
    writeln!(tcp, "{}", json!({"ticket":local,"nonce":B64.encode(nonce)})).map_err(err)?;
    let mut input = BufReader::new(tcp.try_clone().map_err(err)?);
    let hello: V = serde_json::from_str(&line(&mut input, 8192)?).map_err(err)?;
    let remote = cloud::verify(&h.cloud.public_key, &hello["ticket"])?;
    if remote["type"] != "fluent-lan-v1"
        || remote["role"] != "replay"
        || remote["user"] != h.cloud.identity()
        || remote["device"] != plan["peerDevice"]
        || remote["key"] != plan["peerKey"]
        || remote["expires"].as_i64().unwrap_or(0) <= now()
    {
        return Err("配对身份不匹配".into());
    }
    let key = B64.decode(text(&remote, "key")).map_err(err)?;
    let raw = key
        .strip_prefix(&[48, 42, 48, 5, 6, 3, 43, 101, 110, 3, 33, 0])
        .ok_or("回放证书无效")?;
    let shared = h
        .cloud
        .secret
        .diffie_hellman(&PublicKey::from(<[u8; 32]>::try_from(raw).map_err(err)?));
    let other = B64.decode(text(&hello, "nonce")).map_err(err)?;
    if !shared.was_contributory() || other.len() != 24 {
        return Err("配对会话无效".into());
    }
    let salt = [nonce.as_slice(), other.as_slice()].concat();
    let mut writer = Codec::new(shared.as_bytes(), &salt, "main");
    let mut reader = Codec::new(shared.as_bytes(), &salt, "replay");
    writer.write(&mut tcp, &json!({"type":"ready","match":plan["id"]}))?;
    let ready = reader.read(&line(&mut input, 8192)?)?;
    if ready["type"] != "ready" || ready["match"] != plan["id"] || !active(h, session, plan) {
        return Err("配对握手未完成".into());
    }
    tcp.set_read_timeout(None).map_err(err)?;
    let (tx, rx) = mpsc::sync_channel(64);
    let (send, recv) = mpsc::sync_channel(64);
    *lock(&h.replay.peer) = Some(tx);
    {
        let mut s = lock(&h.replay.state);
        s["paired"] = json!(true);
        s["error"] = json!("");
        s["network"]["message"] = json!("副机已连接")
    }
    thread::spawn(move || {
        while let Ok(s) = line(&mut input, LIMIT) {
            let Ok(v) = reader.read(&s) else { break };
            if send.send(v).is_err() {
                break;
            }
        }
    });
    h.replay.manifest(h);
    while active(h, session, plan) {
        if h.replay.dirty.swap(false, Ordering::AcqRel) {
            h.replay.manifest(h)
        }
        if lock(&h.replay.play)["deadline"]
            .as_i64()
            .is_some_and(|d| d <= now())
        {
            if let Ok(_guard) = h.replay.serial.try_lock() {
                let mut p = lock(&h.replay.play);
                if p["next"] == true {
                    p["deadline"] = V::Null;
                    p["next"] = json!(false);
                    let clip = p["queue"].as_array_mut().unwrap().remove(0);
                    drop(p);
                    let h = h.weak.get().and_then(|w| w.upgrade()).unwrap();
                    thread::spawn(move || {
                        let r = &h.replay;
                        let _op = lock(&r.serial);
                        if lock(&r.play).is_null() {
                            return;
                        }
                        let result = r
                            .request("prepare", json!({"clip":clip,"sequence":true}))
                            .and_then(|_| r.request("play", json!({})));
                        match result {
                            Ok(data) => {
                                lock(&r.play)["deadline"] = json!(
                                    now()
                                        + data["durationMs"]
                                            .as_i64()
                                            .unwrap_or(6000)
                                            .clamp(100, 180000)
                                        + 1200
                                )
                            }
                            Err(e) => {
                                lock(&r.state)["error"] = json!(e);
                                let _ = r.finish(&h, false);
                            }
                        }
                    });
                } else {
                    drop(p);
                    let _ = h.replay.finish(h, false);
                }
            }
        }
        for _ in 0..32 {
            match rx.try_recv() {
                Ok(v) => writer.write(&mut tcp, &v)?,
                Err(mpsc::TryRecvError::Empty) => break,
                Err(_) => return Ok(()),
            }
        }
        match recv.recv_timeout(Duration::from_millis(15)) {
            Ok(v) => h.replay.receive(h, v),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(_) => break,
        }
    }
    let _ = tcp.shutdown(std::net::Shutdown::Both);
    Ok(())
}
mod adapter;
mod admin;
mod environment;
pub(crate) use adapter::adapter_mode;
use adapter::{disconnect_tunnels, Tunnel};
#[test]
fn replay_wire() {
    let mut a = Codec::new(&[4; 32], &[5; 48], "main");
    let mut b = Codec::new(&[4; 32], &[5; 48], "main");
    let mut data = vec![];
    let v = json!({"type":"command","action":"prepare","id":uid()});
    a.write(&mut data, &v).unwrap();
    let s = String::from_utf8(data).unwrap();
    assert_eq!(b.read(&s).unwrap(), v);
    assert!(b.read(&s).is_err())
}

#[test]
#[ignore = "development oracle uses the original Node Replay peer on loopback"]
fn original_peer() {
    use std::sync::Arc;
    let base = env::current_dir().unwrap();
    let dir = base.join("bench").join(format!("pair-{}", uid()));
    let mut h = Hub::open(
        dir.clone(),
        base.join("native-preview/resources"),
        3299,
        mpsc::channel().0,
        true,
    )
    .unwrap();
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    let public = PublicKey::from(&h.cloud.secret);
    let mut der = vec![48, 42, 48, 5, 6, 3, 43, 101, 110, 3, 33, 0];
    der.extend(public.as_bytes());
    let mut child = Command::new("node")
        .arg("tools/replay-interop.cjs")
        .arg(port.to_string())
        .arg(B64.encode(der))
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let msg: V = serde_json::from_str(
        &line(&mut BufReader::new(child.stdout.take().unwrap()), 8192).unwrap(),
    )
    .unwrap();
    let hub = Arc::get_mut(&mut h).unwrap();
    hub.cloud.public_key = text(&msg, "signingKey").to_owned();
    hub.cloud.test_user("test-replay");
    *lock(&hub.cloud.ticket) = msg["main"].clone();
    *lock(&hub.replay.session) = "test".into();
    lock(&hub.replay.state)["network"]["plan"] = json!("interop-test");
    let asset = "/uploads/test.png";
    fs::write(hub.data.join(&asset[1..]), b"test-asset").unwrap();
    {
        let mut l = lock(&hub.live);
        l.settings["event"] = json!("Interop");
        l.settings["teams"]["A"]["logo"] = json!(asset);
    }
    let other = h.clone();
    let plan = json!({"id":"interop-test","peerDevice":"replay-test","peerKey":msg["peerKey"]});
    let connection = thread::spawn(move || {
        listener.set_nonblocking(true).unwrap();
        for _ in 0..120 {
            if let Ok((stream, _)) = listener.accept() {
                let r = connection(&other, stream, "test", &plan);
                eprintln!("interop connection: {r:?}");
                return r;
            }
            thread::sleep(Duration::from_millis(25))
        }
        Err("Replay did not connect".into())
    });
    fn until(test: impl Fn() -> bool) {
        for _ in 0..200 {
            if test() {
                return;
            }
            thread::sleep(Duration::from_millis(20))
        }
        panic!("Timed out waiting for original Replay")
    }
    until(|| lock(&h.replay.state)["peerReady"] == true);
    eprintln!("interop: paired and received settings");
    for (count, phase) in [(0, "live"), (2, "live"), (2, "over")] {
        h.replay.frame(&json!({"map":"de_mirage","mapPhase":"live","round":5,"phase":phase,"roundState":phase,"players":[{"id":"76561198000000001","roundKills":count}]}))
    }
    until(|| lock(&h.replay.state)["latestRecordedRound"]["count"] == 1);
    assert_eq!(
        h.replay.request("speed", json!({"rate":0.75})).unwrap()["rate"],
        0.75
    );
    assert!(child.wait().unwrap().success());
    connection.join().unwrap().unwrap();
    drop(h);
    let _ = fs::remove_dir_all(dir);
}
