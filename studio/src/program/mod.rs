//! Compute one program snapshot per GSI frame for all WebView and OBS outputs.
mod bindings;
mod logic;
mod media;
mod score;
use serde_json::{json, Value as V};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    hash::{DefaultHasher, Hash, Hasher},
    sync::LazyLock,
};
fn s(v: &V) -> &str {
    v.as_str().unwrap_or("")
}
fn n(v: &V) -> i64 {
    v.as_i64().unwrap_or(0)
}
fn num(v: &V) -> f64 {
    v.as_f64().unwrap_or(0.)
}
fn arr(v: &V) -> &[V] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn pairs(v: &V) -> impl Iterator<Item = (&String, &V)> {
    v.as_object().into_iter().flat_map(|m| m.iter())
}
fn strval(v: &V) -> String {
    if v.is_null() {
        String::new()
    } else if let Some(t) = v.as_str() {
        t.into()
    } else if let Some(n) = v.as_f64() {
        n.to_string()
    } else {
        v.to_string()
    }
}
fn phase(f: &V, name: &str) -> bool {
    f["phase"] == name || f["mapPhase"] == name
}
static CATALOG: LazyLock<V> =
    LazyLock::new(|| serde_json::from_str(include_str!("../config/catalog.json")).unwrap());

#[derive(Default)]
pub struct Program {
    connected: bool,
    demo: bool,
    scene: String,
    prior: V,
    until: i64,
    media: [media::Resolver; 2],
    bomb: score::Bomb,
}
impl Program {
    pub fn due(&self, available: bool, now: i64) -> bool {
        self.connected != available || self.media.iter().any(|m| m.due(now)) || self.bomb.due(now)
    }
    pub fn apply(
        &mut self,
        frame: &mut V,
        raw: &V,
        cfg: &V,
        connected: bool,
        demo: bool,
        now: i64,
    ) {
        if !frame.is_object() {
            return;
        }
        if self.demo != demo {
            *self = Self::default()
        }
        self.demo = demo;
        self.connected = connected;
        let scene = cfg["broadcast"]["scene"].as_str().unwrap_or("game");
        let old = frame.as_object_mut().unwrap().remove("_program");
        if scene != self.scene {
            self.until = now + 3000;
            self.prior = old
                .as_ref()
                .and_then(|v| v.get("visible"))
                .map(|mask| json!({"scene":self.scene,"visible":mask}))
                .unwrap_or_default();
            self.scene = scene.into()
        }
        if now >= self.until {
            self.prior = V::Null
        }
        let mut context = logic::Context::new(frame, raw, cfg, connected, scene);
        let mut visibility = context.visibility();
        // A standalone BP source stays on its own scene while the main program changes.
        let mut standalone = logic::Context::new(frame, raw, cfg, connected, "veto");
        let standalone_bp = standalone.show("bp").yes & logic::VETO;
        visibility["bp"] = json!(n(&visibility["bp"]) as u16 & !logic::VETO | standalone_bp);
        let mut data = json!({"scene":scene,"previous":self.prior,"visible":visibility,"state":context.public(),"outcome":context.outcome});
        data["scoreboard"] = score::summary(frame, cfg);
        data["clutch"] = score::clutch(frame, cfg);
        data["timeout"] = score::timeout(frame);
        data["results"] = score::results(frame, cfg);
        data["bomb"] = self.bomb.update(frame, context.flag("timeout"), now);
        data["media"] = media::resolve(&mut self.media, &mut context, connected && !demo, now);
        data["bindings"] = bindings::resolve(frame, raw, cfg);
        // The UI subscribes to this token and the radar uses the full motion stream.
        let mut hash = DefaultHasher::new();
        for (key, value) in pairs(frame) {
            if matches!(
                key.as_str(),
                "clockAt" | "receivedAt" | "grenades" | "finishedMap"
            ) {
                continue;
            }
            key.hash(&mut hash);
            match key.as_str() {
                "players" => {
                    for player in arr(value) {
                        for (k, v) in pairs(player) {
                            if !matches!(k.as_str(), "position" | "forward") {
                                k.hash(&mut hash);
                                v.hash(&mut hash)
                            }
                        }
                    }
                }
                "bomb" => {
                    for (k, v) in pairs(value) {
                        if k != "position" {
                            k.hash(&mut hash);
                            v.hash(&mut hash)
                        }
                    }
                }
                _ => value.hash(&mut hash),
            }
        }
        data.hash(&mut hash);
        data["revision"] = json!(format!("{:x}", hash.finish()));
        frame["_program"] = data
    }
}

pub(crate) fn archived_summary(report: &V) -> V {
    let mut cfg = report["presentation"].clone();
    if !cfg.is_object() {
        return V::Null;
    }
    cfg["mapScoreSync"] = V::Bool(true);
    score::results(report, &cfg)
}
