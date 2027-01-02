use super::*;
use logic::Context;
#[derive(Default)]
pub(super) struct Resolver {
    rules: HashMap<String, (bool, u64)>,
    seen: VecDeque<String>,
    history: VecDeque<String>,
    retired: VecDeque<(String, String)>,
    primed: bool,
    session: u64,
    map: String,
    provider: String,
    resetting: bool,
    disarmed: bool,
    round: Option<i64>,
    scores: Option<[i64; 2]>,
    pending: Option<(i64, String, V)>,
}
fn remember<T: PartialEq>(items: &mut VecDeque<T>, key: T, limit: usize) {
    if !items.contains(&key) {
        items.push_back(key);
        if items.len() > limit {
            items.pop_front();
        }
    }
}
fn track(id: &str, asset: &V, priority: i64, key: String) -> V {
    json!({"id":id,"asset":asset,"volume":1,"loop":false,"resume":false,"priority":priority,"key":key})
}
impl Resolver {
    pub fn due(&self, now: i64) -> bool {
        self.pending.as_ref().is_some_and(|(at, _, _)| *at <= now)
    }
    fn update(
        &mut self,
        c: &mut Context<'_>,
        layer: u16,
        active: bool,
        now: i64,
    ) -> (Vec<V>, Vec<V>, Option<V>) {
        let f = c.f;
        let raw = c.raw;
        let cfg = &c.cfg["media"];
        let rw = &cfg["roundWin"];
        let round = c.flag("roundOver");
        let done = c.flag("matchWin");
        let next_map = if s(&f["map"]).trim().is_empty() {
            self.map.clone()
        } else {
            s(&f["map"]).to_owned()
        };
        let provider = [
            s(&f["providerId"]),
            s(&raw["provider"]["steamid"]),
            self.provider.as_str(),
        ]
        .into_iter()
        .find(|v| !v.is_empty())
        .unwrap_or("")
        .to_owned();
        let changed = (!self.map.is_empty() && next_map != self.map)
            || (!self.provider.is_empty() && provider != self.provider);
        let pre = phase(f, "warmup") || phase(f, "waiting");
        let idx = n(f.get("roundIndex").unwrap_or(&f["round"]));
        let index_known = raw.get("map").is_none() || raw["map"]["round"].is_i64();
        let scores = [n(&f["score"]["CT"]), n(&f["score"]["T"])];
        let total = scores[0] + scores[1];
        let score_known = raw.get("map").is_none()
            || (raw["map"]["team_ct"]["score"].is_number()
                && raw["map"]["team_t"]["score"].is_number());
        let restart = score_known
            && total == 0
            && index_known
            && self.round.is_some_and(|r| idx < r)
            && self.scores.is_some_and(|[a, b]| a + b > 0);
        let mut stale = changed
            && (round || done)
            && self
                .retired
                .iter()
                .any(|(m, p)| *m == next_map && *p == provider);
        if !stale && (changed || (pre && !self.resetting) || restart) {
            if !self.map.is_empty() || !self.provider.is_empty() {
                remember(
                    &mut self.retired,
                    (self.map.clone(), self.provider.clone()),
                    32,
                )
            }
            self.session += 1;
            self.seen.clear();
            self.pending = None;
            self.disarmed = true;
            self.round = None;
            self.scores = None;
        }
        let stable_index = if index_known {
            idx
        } else {
            self.round.unwrap_or(idx)
        };
        let [ct, t] = if score_known {
            scores
        } else {
            self.scores.unwrap_or(scores)
        };
        let match_key = format!("{next_map}:{ct}:{t}");
        let round_key = format!("{next_map}:{stable_index}:{}", s(&f["winner"]));
        let raw_key = if done {
            format!("match:{match_key}")
        } else if rw["when"].is_object() {
            format!("round:{}", json!([next_map, stable_index]))
        } else {
            format!("round:{round_key}")
        };
        if !stale && self.session > 0 && (round || done) && self.history.contains(&raw_key) {
            stale = self.disarmed
                || self.scores.is_some_and(|[a, b]| total > a + b + 1)
                || self.round.is_some_and(|r| idx > r + 1)
        }
        if !stale {
            self.map = next_map;
            self.provider = provider;
            self.resetting = pre;
            if !pre {
                if !round && !done {
                    self.disarmed = false
                }
                if index_known {
                    self.round = Some(idx)
                }
                if score_known {
                    self.scores = Some(scores)
                }
            }
        }
        let allowed = active && cfg["enabled"] == true;
        let victory = !self.disarmed
            && !pre
            && !stale
            && rw
                .get("when")
                .map(|w| c.test(w, layer))
                .unwrap_or(round || done);
        if !allowed
            || rw["enabled"] != true
            || (done
                && self
                    .pending
                    .as_ref()
                    .is_some_and(|(_, key, _)| *key == match_key))
        {
            self.pending = None
        }
        let mut shots = vec![];
        let mut loops = vec![];
        if victory {
            let key = format!("{}:{raw_key}", self.session);
            if done {
                remember(
                    &mut self.seen,
                    format!("{}:round:{round_key}", self.session),
                    256,
                )
            }
            remember(&mut self.history, raw_key, 256);
            if !self.seen.contains(&key) {
                remember(&mut self.seen, key.clone(), 256);
                let asset = &rw[if done && rw["splitMatchWin"] == true {
                    "matchWin"
                } else {
                    "asset"
                }];
                if self.primed && allowed && rw["enabled"] == true && !s(asset).is_empty() {
                    if done {
                        shots.push(track("match-win", asset, 90, key))
                    } else {
                        self.pending =
                            Some((now + 300, match_key, track("round-win", asset, 80, key)))
                    }
                }
            }
        }
        if self.due(now) {
            shots.push(self.pending.take().unwrap().2)
        }
        let pause = &cfg["pause"];
        let pause_track = if allowed
            && pause["enabled"] == true
            && pause
                .get("when")
                .map(|w| c.test(w, layer))
                .unwrap_or_else(|| c.flag("timeout"))
        {
            let side = if c.flag("pauseSideCT") {
                "CT"
            } else if c.flag("pauseSideT") {
                "T"
            } else {
                ""
            };
            let kind = if c.flag("technical") {
                "technical"
            } else if !side.is_empty() {
                "tactical"
            } else {
                ""
            };
            let mut asset = &pause["asset"];
            let mut channel = if pause["splitKinds"] == true || side.is_empty() {
                "all"
            } else {
                side
            };
            if pause["splitSides"] == true && !side.is_empty() && !s(&pause[side]).is_empty() {
                asset = &pause[side];
                channel = side
            } else if pause["splitKinds"] == true && !kind.is_empty() && !s(&pause[kind]).is_empty()
            {
                asset = &pause[kind];
                channel = kind
            }
            if !s(asset).is_empty() {
                let id = format!("pause-{channel}");
                let mut entry = track(&id, asset, 20, format!("{}:{id}", self.session));
                entry["loop"] = json!(true);
                entry["resume"] = pause["resume"].clone();
                for k in ["fadeInMs", "fadeOutMs"] {
                    if let Some(value) = pause.get(k) {
                        entry[k] = value.clone()
                    }
                }
                Some(entry)
            } else {
                None
            }
        } else {
            None
        };
        let rules = arr(&cfg["rules"]);
        self.rules
            .retain(|id, _| rules.iter().any(|r| r["id"] == id.as_str()));
        for r in rules.iter().take(32) {
            let id = s(&r["id"]);
            let yes = c.test(&r["when"], layer);
            let previous = self.rules.entry(id.into()).or_default();
            let entered = yes && !previous.0;
            if entered {
                previous.1 += 1
            }
            previous.0 = yes;
            if !allowed || !yes || s(&r["asset"]).is_empty() {
                continue;
            }
            let mut item = track(
                id,
                &r["asset"],
                n(&r["priority"]),
                format!("{}:{id}:{}", self.session, previous.1),
            );
            for k in ["volume", "loop", "resume"] {
                item[k] = r[k].clone()
            }
            if r["trigger"] == "while" || r["loop"] == true {
                loops.push(item)
            } else if entered && self.primed {
                shots.push(item)
            }
        }
        self.primed = true;
        (loops, shots, pause_track)
    }
}
pub(super) fn resolve(
    resolvers: &mut [Resolver; 2],
    context: &mut Context<'_>,
    allowed: bool,
    now: i64,
) -> V {
    let cfg = &context.cfg["media"];
    let b = &context.cfg["broadcast"];
    let p = &cfg["pause"];
    let r = &cfg["roundWin"];
    let pause = p["enabled"] == true
        && (!s(&p["asset"]).is_empty()
            || (p["splitSides"] == true && (!s(&p["CT"]).is_empty() || !s(&p["T"]).is_empty()))
            || (p["splitKinds"] == true
                && (!s(&p["technical"]).is_empty() || !s(&p["tactical"]).is_empty())));
    let other = (r["enabled"] == true
        && (!s(&r["asset"]).is_empty() || !s(&r["matchWin"]).is_empty()))
        || arr(&cfg["rules"])
            .iter()
            .any(|rule| !s(&rule["asset"]).is_empty());
    if !pause && !other {
        for r in resolvers {
            r.pending = None;
            r.rules.clear();
            r.primed = true
        }
        return V::Null;
    }
    let browser = pause && b["pauseBrowserAudio"] != false;
    let system = pause && b["pauseSystemAudio"] != false;
    let enabled = allowed && cfg["enabled"] == true;
    let mut out = json!({"system":enabled&&system,"native":enabled&&other,"browser":enabled&&(browser||other)});
    for (idx, key) in ["all", "hud"].iter().enumerate() {
        let (loops, shots, music) = resolvers[idx].update(context, 1 << idx, enabled, now);
        let routing = |include_music: bool, include_other: bool| {
            let mut tracks = vec![];
            if include_music {
                if let Some(track) = &music {
                    tracks.push(track)
                }
            }
            if include_other {
                tracks.extend(&loops)
            }
            let signals = if include_other { shots.as_slice() } else { &[] };
            json!({"loops":tracks,"oneShots":signals})
        };
        out[*key] = json!({"browser":routing(browser,true),"native":routing(false,true)});
        if idx == 0 {
            out["monitor"] = routing(system, false)
        }
    }
    out
}
