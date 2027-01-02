//! In-process match state. All timestamps use the caller's millisecond clock.
mod demo;
mod events;
mod gsi;
mod results;
mod rules;
mod utility;
use serde_json::{json, Value as V};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

fn s(v: &V) -> &str {
    v.as_str().unwrap_or("")
}
fn string(v: &V) -> String {
    if v.is_null() {
        String::new()
    } else if let Some(s) = v.as_str() {
        s.to_owned()
    } else {
        v.to_string()
    }
}
fn num(v: &V) -> Option<f64> {
    v.as_f64()
        .or_else(|| s(v).trim().parse::<f64>().ok())
        .filter(|n| n.is_finite())
}
fn n(v: &V) -> f64 {
    num(v).unwrap_or(0.)
}
fn count(v: &V) -> Option<i64> {
    num(v)
        .filter(|x| {
            x.fract() == 0.
                && (0.0..=9007199254740991.).contains(x)
                && (!v.is_string() || s(v).bytes().all(|c| c.is_ascii_digit()))
        })
        .map(|x| x as i64)
}
fn i(v: &V) -> i64 {
    count(v).unwrap_or(0)
}
fn val(x: f64) -> V {
    if x.fract() == 0. && x.abs() <= 9007199254740991. {
        json!(x as i64)
    } else {
        json!(x)
    }
}
fn list(v: &V) -> &[V] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn entries(v: &V) -> impl Iterator<Item = (&String, &V)> {
    v.as_object().into_iter().flat_map(|m| m.iter())
}
fn steam(id: &str) -> bool {
    id.len() == 17 && id.starts_with("7656119") && id.bytes().all(|b| b.is_ascii_digit())
}
fn opposite(side: &str) -> &'static str {
    if side == "CT" {
        "T"
    } else {
        "CT"
    }
}
fn side(a: bool) -> &'static str {
    if a {
        "CT"
    } else {
        "T"
    }
}
fn slot(a: bool) -> &'static str {
    if a {
        "A"
    } else {
        "B"
    }
}
fn phase(f: &V, which: &str) -> bool {
    f["phase"] == which || f["mapPhase"] == which
}
fn coaches(settings: &V) -> HashSet<&str> {
    list(&settings["library"]["players"])
        .iter()
        .filter(|p| p["isCoach"] == true)
        .map(|p| s(&p["steamId"]))
        .collect()
}

#[derive(Default)]
pub struct Engine {
    pub frame: V,
    pub raw: V,
    pub events: V,
    pub finished: V,
    pub voice_players: V,
    is_demo: bool,
    scenario: String,
    ticks: i64,
    next_tick: i64,
    health: i64,
    queue: Vec<(String, V)>,
    published: Option<V>,
    teams: rules::Teams,
    pause: rules::Pause,
    series: rules::Series,
    display: rules::Display,
    bomb: utility::Bomb,
    grenades: utility::Grenades,
    results: results::Results,
    disconnects: events::Disconnects,
    latest: V,
    report: Option<V>,
    live_map: String,
    processed: bool,
    auto_map: String,
    auto_at: Option<i64>,
    patch: Option<V>,
}
impl Engine {
    pub fn new(settings: &V, now: i64) -> Self {
        let mut engine = Self {
            raw: json!({}),
            events: json!([]),
            voice_players: json!([]),
            scenario: "normal".to_owned(),
            health: now + 1000,
            finished: json!({"version":null,"report":null}),
            ..Self::default()
        };
        engine.frame = engine.enrich(gsi::empty(now), settings, now);
        engine.frame["finishedMapVersion"] = V::Null;
        engine
    }
    pub fn drain(&mut self) -> Vec<(String, V)> {
        std::mem::take(&mut self.queue)
    }
    pub fn take_report(&mut self) -> Option<V> {
        self.report.take()
    }
    pub fn take_patch(&mut self) -> Option<V> {
        self.patch.take()
    }
    pub fn restore(&mut self, saved: &V) {
        let r = &saved["report"];
        let p = &r["presentation"];
        if saved["version"] == 1
            && results::finished(r)
            && ["rounds", "economy", "players"]
                .iter()
                .all(|k| r["results"][*k].is_array())
            && p["teams"]["A"].is_object()
            && p["teams"]["B"].is_object()
            && p["matchRules"].is_object()
            && p["veto"].is_array()
            && p["event"].is_string()
            && p["stage"].is_string()
        {
            self.latest = r.clone();
            self.latest["_summary"] = crate::program::archived_summary(r);
            if !self.is_demo {
                self.finished = json!({"version":Uuid::new_v4().to_string(),"report":self.latest});
                self.frame["finishedMapVersion"] = self.finished["version"].clone()
            }
        }
    }
    pub fn full_frame(&self) -> V {
        let mut f = self.frame.clone();
        if !self.finished["report"].is_null() {
            f["finishedMap"] = self.finished["report"].clone()
        }
        f
    }
    pub fn program_settings(&self, settings: &V) -> V {
        if self.is_demo {
            demo::program(settings)
        } else {
            settings.clone()
        }
    }
    fn enrich(&mut self, mut f: V, settings: &V, now: i64) -> V {
        self.grenades.apply(&mut f, now);
        self.bomb.apply(&mut f);
        self.teams.resolve(&mut f, settings);
        f
    }
    fn publish(&mut self, gsi: bool) {
        if gsi {
            self.queue.push(("gsi".into(), self.raw.clone()));
        }
        if self.published.as_ref() != Some(&self.finished["version"]) {
            self.published = Some(self.finished["version"].clone());
            self.queue
                .push(("finished-map".into(), self.finished.clone()));
        }
        self.frame["finishedMapVersion"] = self.finished["version"].clone();
        self.queue.push(("match".into(), self.frame.clone()));
    }
    fn observe(&mut self, cfg: &V, now: i64) {
        let f = &self.frame;
        let map = rules::map_name(&f["map"]);
        if results::finished(f) {
            let seen = std::mem::take(&mut self.live_map) == map;
            let repeat =
                rules::map_name(&self.latest["map"]) == map && self.latest["score"] == f["score"];
            if self.is_demo || (!self.processed && (seen || !repeat)) {
                let mut snapshot = json!({"presentation":{}});
                for k in [
                    "map",
                    "mapPhase",
                    "phase",
                    "score",
                    "teamSides",
                    "mapSeries",
                    "results",
                ] {
                    if let Some(v) = f.get(k) {
                        snapshot[k] = v.clone()
                    }
                }
                for k in ["teams", "event", "stage", "veto", "matchRules"] {
                    snapshot["presentation"][k] = cfg[k].clone()
                }
                if !self.is_demo {
                    if let Some(v) = f.get("mapSeries") {
                        snapshot["presentation"]["veto"] = v.clone()
                    }
                    self.report = Some(json!({"version":1,"report":snapshot}));
                }
                snapshot["_summary"] = crate::program::archived_summary(&snapshot);
                if !self.is_demo {
                    self.latest = snapshot.clone()
                }
                if self.finished["report"] != snapshot {
                    self.finished = json!({"version":Uuid::new_v4().to_string(),"report":snapshot})
                }
            }
            self.processed = true;
            if self.auto_map != map {
                self.auto_map = map;
                self.auto_at = (cfg["broadcast"]["autoResults"] == true
                    && cfg["broadcast"]["scene"] == "game")
                    .then_some(now + 5000);
            }
        } else if !map.is_empty() && map != "unknown" && !phase(f, "waiting") {
            if f["results"].is_null() {
                self.processed = false;
                if f["mapPhase"] == "live" {
                    self.live_map = map.clone()
                }
            }
            if self.auto_map != map
                || f["mapPhase"] == "warmup"
                || (i(&f["roundIndex"]) == 0 && i(&f["score"]["CT"]) + i(&f["score"]["T"]) == 0)
            {
                self.auto_map.clear();
                self.auto_at = None;
            }
        }
    }
    pub fn ingest(&mut self, mut raw: V, settings: &V, now: i64) -> Result<(), String> {
        if !raw["provider"].is_object() {
            return Err("无效的 GSI 数据".into());
        }
        if self.is_demo {
            return Ok(());
        }
        self.voice_players=V::Array(entries(&raw["allplayers"]).filter(|(id,_)|steam(id)).take(128).map(|(id,p)|json!({"steamId":id,"name":s(&p["name"]).chars().take(100).collect::<String>(),"side":if matches!(s(&p["team"]),"CT"|"T"){p["team"].clone()}else{V::Null}})).collect());
        let ids = coaches(settings);
        gsi::exclude(&mut raw, &ids);
        let mut f = gsi::normalize(&raw, now);
        self.pause.apply(&mut f, &raw);
        let mut f = self.enrich(f, settings, now);
        for p in self.disconnects.observe(&f, &raw, &ids, now) {
            self.dropped(p, now)
        }
        self.results.update(&mut f, settings, &raw, now);
        let scores = rules::valid_scores(&raw["map"]);
        if let Some(veto) = self.series.sync(&mut f, settings, scores, false, true) {
            self.patch = Some(json!({"veto":veto}))
        }
        self.display.apply(&mut f, &raw["map"], scores);
        self.frame = f;
        self.observe(settings, now);
        for k in ["auth", "previously", "added"] {
            raw.as_object_mut().unwrap().remove(k);
        }
        self.raw = raw;
        self.publish(true);
        Ok(())
    }
    pub fn settings_changed(&mut self, settings: &V, now: i64) {
        let display = self.program_settings(settings);
        let ids = coaches(settings);
        if !self.is_demo && !ids.is_empty() {
            let before = list(&self.frame["players"]).len();
            self.frame["players"]
                .as_array_mut()
                .unwrap()
                .retain(|p| !ids.contains(s(&p["id"])));
            if ids.contains(s(&self.frame["observed"])) {
                self.frame["observed"] = json!("")
            }
            if before != list(&self.frame["players"]).len() {
                gsi::exclude(&mut self.raw, &ids);
                self.queue.push(("gsi".into(), self.raw.clone()))
            }
        }
        self.series.clear_demo();
        let old = self.frame.take();
        let mut f = self.enrich(old, &display, now);
        self.series
            .sync(&mut f, settings, true, self.is_demo, false);
        self.frame = f;
        if settings["broadcast"]["autoResults"] != true || settings["broadcast"]["scene"] != "game"
        {
            self.auto_at = None
        }
        self.publish(false)
    }
    fn switch(&mut self, settings: &V, now: i64, demo: bool) {
        let mut fresh = Self::new(settings, now);
        fresh.scenario = std::mem::take(&mut self.scenario);
        fresh.latest = self.latest.take();
        fresh.queue = self.drain();
        fresh.published = self.published.take();
        fresh.is_demo = demo;
        fresh.next_tick = now + 100;
        fresh.queue.push(("events".into(), json!([])));
        if demo {
            fresh.simulate(settings, now);
        } else {
            if !fresh.latest.is_null() {
                fresh.finished = if self.finished["report"] == fresh.latest {
                    self.finished.take()
                } else {
                    json!({"version":Uuid::new_v4().to_string(),"report":fresh.latest})
                }
            }
            fresh
                .series
                .sync(&mut fresh.frame, settings, true, false, true);
            fresh.publish(true);
        }
        *self = fresh;
    }
    pub fn set_demo(&mut self, settings: &V, now: i64) {
        self.switch(settings, now, true)
    }
    pub fn reset(&mut self, settings: &V, now: i64) {
        self.switch(settings, now, false)
    }
    pub fn demo(&mut self, body: &V, _settings: &V, now: i64) -> Result<(), String> {
        let scenario = s(&body["scenario"]);
        if !matches!(
            scenario,
            "normal"
                | "bomb"
                | "plant"
                | "pause"
                | "technical"
                | "stress"
                | "motion"
                | "overtime"
                | "round"
                | "defuse"
                | "results"
                | "clutch-layouts"
                | "killfeed"
        ) {
            return Err("无效的场景".into());
        }
        if self.is_demo && !list(&self.events).is_empty() {
            self.events = json!([]);
            self.queue.push(("events".into(), json!([])))
        }
        self.scenario = scenario.into();
        self.ticks = 0;
        self.next_tick = now + 100;
        self.auto_at = None;
        self.auto_map.clear();
        Ok(())
    }
    pub fn tick(&mut self, settings: &V, now: i64) {
        if self.is_demo && now >= self.next_tick {
            self.next_tick = if now - self.next_tick >= 100 {
                now + 100
            } else {
                self.next_tick + 100
            };
            self.ticks += 1;
            self.simulate(settings, now)
        }
        if self.auto_at.is_some_and(|at| now >= at) {
            self.auto_at = None;
            if settings["broadcast"]["autoResults"] == true
                && settings["broadcast"]["scene"] == "game"
            {
                self.patch.get_or_insert_with(|| json!({}))["broadcast"] =
                    json!({"scene":"results"});
            }
        }
        if now >= self.health {
            self.health = now + 1000;
            let alive = self.events.as_array_mut().unwrap();
            let len = alive.len();
            alive.retain(|e| i(&e["expiresAt"]) > now);
            if len != alive.len() {
                self.queue.push(("events".into(), self.events.clone()))
            }
        }
    }
}

pub fn editor_frame(tick: i64, scene: &str, settings: &V, now: i64) -> V {
    let scenario = match scene {
        "pause" | "technical" | "round" | "results" => scene,
        _ => "normal",
    };
    let mut frame = demo::frame(tick.max(0), scenario, settings, now);
    if scene == "overtime" {
        let half = count(&settings["matchRules"]["regulationHalf"])
            .filter(|x| *x > 0)
            .unwrap_or(12);
        frame["round"] = json!(half * 2 + 1);
        frame["roundIndex"] = json!(half * 2);
        frame["mapPhase"] = json!("live");
        frame["phase"] = json!("freezetime");
        frame["roundState"] = json!("freezetime");
        frame["countdown"] = val(n(&settings["broadcast"]["overtimeIntroSeconds"]).min(5.));
        frame["score"] = json!({"CT":half,"T":half});
    }
    let a = if scene == "results" {
        true
    } else {
        rules::rule_ct(settings, i(&frame["roundIndex"]))
    };
    frame["teamSides"] = json!({"A":side(a),"B":side(!a)});
    let events = static_samples();
    let mut out = json!({"events":events});
    out["gsi"] = gsi::from_match(&frame, now);
    out["match"] = frame;
    out
}
fn static_samples() -> &'static V {
    static SAMPLE: std::sync::OnceLock<V> = std::sync::OnceLock::new();
    SAMPLE.get_or_init(||{
        let mut engine=Engine{is_demo:true,frame:demo::frame(0,"normal",&json!({}),0),events:json!([]),..Engine::default()};
        for (_,a,v,assist,weapon,flags) in &demo::PLAYS[..3]{
            let mut e=json!({"attackerSteamId":format!("demo-{a}"),"victimSteamId":format!("demo-{v}"),"assistSteamId":assist.map(|id|format!("demo-{id}")),"weapon":weapon});
            for flag in *flags{e[*flag]=json!(true)}
            let _=engine.kill(&e,0);
        }
        engine.events
    })
}

mod report;
pub use report::ReportTracker;

impl Engine {
    pub fn pending_frame(&self) -> bool {
        self.queue.iter().any(|(key, _)| key == "match")
    }
    pub fn republish(&mut self) {
        if !self.pending_frame() {
            self.queue.push(("match".into(), self.frame.clone()))
        }
    }
}
