use super::*;
use model::{features, gun, utility, Network, Recent};
#[derive(Default)]
pub(super) struct Predictor {
    pub network: Option<Network>,
    pub info: V,
    pub failure: String,
    previous: HashMap<String, Trace>,
    current: String,
    last: String,
    left: i64,
    entered: i64,
    history: Vec<V>,
    pending: String,
    since: i64,
    streak: i64,
    last_util: i64,
    throw_until: i64,
    death: i64,
    phase: String,
    time: i64,
    exposure: f64,
    recent: Recent,
    was_util: bool,
    dual: bool,
    peers: HashMap<String, i64>,
    flipped: HashMap<(String, String), i64>,
    last_combat: i64,
    hold: i64,
    real_hold: i64,
    peak: f64,
    killer: String,
    utility_lock: bool,
}
#[derive(Default)]
struct Trace {
    hp: f64,
    damage: bool,
    ema: f64,
    t: i64,
    contact: i64,
    killed: i64,
    peer: String,
    seen: i64,
    utility: String,
    started: i64,
    raw: f64,
    fast: f64,
    slow: f64,
    high: i64,
    score: f64,
}
fn round(n: f64) -> f64 {
    (n * 10000.).round() / 10000.
}
fn id(p: &V) -> &str {
    s(&p["steamid"])
}
fn prob(p: &V) -> f64 {
    n(&p["killProb"])
}
impl Predictor {
    pub fn reset(&mut self) {
        self.previous.clear();
        self.current.clear();
        self.pending.clear();
        self.last.clear();
        self.peers.clear();
        self.flipped.clear();
        self.peak = 0.;
        self.last_combat = 0;
        self.hold = 0;
        self.real_hold = 0;
        self.utility_lock = false;
        self.last_util = 0;
        self.throw_until = 0;
        self.death = 0;
        self.exposure = 0.;
        self.time = 0;
        self.was_util = false;
        self.recent = Default::default()
    }
    pub fn evaluate(&mut self, frame: &V, opt: &V, t: i64) -> V {
        let ps = arr(&frame["players"]);
        let ps = &ps[..ps.len().min(10)];
        let auto = opt["autoSwitchEnabled"] == true;
        let key = format!(
            "{}:{}:{}:{}",
            s(&frame["source"]),
            s(&frame["map"]),
            frame["round"],
            frame["roundEpoch"]
        );
        if self.phase != key || t < self.time || t - self.time > 1000 {
            self.reset();
            self.phase = key
        }
        let dt = (t - self.time).clamp(1, 1000) as f64;
        self.time = t;
        self.exposure *= (-dt / 8000.).exp();
        let mut input = features(ps, frame["bombPlanted"] == true);
        for (i, key) in [(1, "aim"), (2, "proximity"), (6, "duel"), (12, "weapon")] {
            let k = num(&opt["featureWeights"][key], 1.);
            for p in input.x.chunks_mut(20) {
                p[i] = (p[i] * k).clamp(0., 1.) as f32 as f64
            }
        }
        let mut raw = vec![0.; 10];
        let mut detail = None;
        if let Some(model) = &self.network {
            if input.alive.contains(&true) {
                raw = model.predict(&input);
                if opt["dualEnabled"] != false {
                    detail = model.score_dual(frame, &input, &raw, t, &mut self.recent)
                }
            }
        }
        let dual = detail.is_some() && opt["dualCameraEnabled"] != false;
        if self.dual != dual {
            self.current.clear();
            self.dual = dual;
            self.pending.clear();
            self.recent = Default::default()
        }
        let alpha = n(&opt["emaAlpha"]).clamp(0.05, 1.);
        let mut predicted = vec![];
        let mut harmed = !frame["recentHurt"].is_null() || !frame["recentKill"].is_null();
        let mut heat = 0f64;
        let by = s(&frame["recentHurt"]["attackerSteamId"]);
        let hurt = s(&frame["recentHurt"]["victimSteamId"]);
        let killer = s(&frame["recentKill"]["attackerSteamId"]);
        let mut counts = [0; 3];
        for i in 0..10 {
            if input.alive[i] {
                counts[input.team[i]] += 1
            }
        }
        self.previous.retain(|_, r| t - r.t < 90000);
        if self.previous.len() > 128 {
            self.previous.clear()
        }
        for (i, p) in ps.iter().enumerate() {
            let sid = id(p);
            let alive = input.alive[i];
            let hp = n(&p["health"]);
            let weapon = s(&p["weapon"]);
            let ty = s(&p["weaponType"]);
            let util = utility(weapon, ty).filter(|_| alive);
            let has_gun = gun(weapon, ty);
            let tr = self.previous.entry(sid.to_owned()).or_default();
            let d = detail.as_ref().and_then(|v| v.get(i)).unwrap_or(&V::Null);
            let mut base = if alive && input.nearest[i].is_some() {
                num(&d["priority"], raw[i])
            } else {
                0.
            };
            let mut adjusted = base;
            if util.is_some() || weapon.contains("c4") {
                base = base.min(0.14);
                adjusted = base
            } else if !has_gun && input.dist[i] > 220. {
                base = base.min(0.16);
                adjusted = base
            } else if alive && input.nearest[i].is_some() {
                if p["scoped"] == true {
                    adjusted = (adjusted + n(&opt["sniperBonus"])).clamp(0., 0.99)
                }
                if counts[input.team[i]] == 1 && base >= 0.15 {
                    adjusted = (adjusted + n(&opt["clutchBonus"])).clamp(0., 0.99)
                }
            }
            tr.ema = if !alive {
                0.
            } else if tr.t == 0 {
                adjusted
            } else {
                tr.ema * (1. - alpha) + adjusted * alpha
            };
            heat = heat.max(tr.ema).max(base);
            let fresh = t - tr.t > 1000 || tr.t == 0;
            if alive && (sid == by || sid == hurt || sid == killer || !fresh && tr.hp - hp >= 8.) {
                tr.contact = t;
                tr.peer = if sid == by {
                    hurt
                } else if sid == hurt {
                    by
                } else if sid == killer {
                    s(&frame["recentKill"]["victimSteamId"])
                } else {
                    ""
                }
                .to_owned();
                if sid == killer {
                    tr.killed = t
                }
                if input.dist[i] <= 2200. {
                    harmed = true
                }
            }
            tr.damage = alive && !fresh && tr.hp - hp >= 8.;
            tr.hp = hp;
            tr.t = t;
            let (kind, label, _) = util.unwrap_or(("", "", 0.));
            if tr.utility != kind || fresh {
                tr.utility = kind.into();
                tr.started = t
            }
            let feature = |j: usize| (input.x[20 * i + j] * 1000.).round() / 1000.;
            let peer = input.nearest[i].map(|j| &ps[j]).unwrap_or(&V::Null);
            if dual {
                let k = n(&d["kill112"]);
                let lead = 0.12 * (1. - 0.58 * (k / 0.40).clamp(0., 1.));
                let mut r = (0.93 - lead) * k + lead * n(&d["engage192"]) + 0.07 * n(&d["tuned"]);
                if util.is_some() {
                    r *= 0.46
                } else if !has_gun && input.dist[i] > 220. {
                    r *= 0.65
                }
                if sid == by {
                    r += 0.035
                }
                if sid == hurt && k < 0.10 {
                    r *= 0.87
                }
                tr.raw = r;
                tr.fast = if fresh {
                    r
                } else {
                    tr.fast + (r - tr.fast) * (1. - (-dt / 125.).exp())
                };
                tr.slow = if fresh {
                    r
                } else {
                    tr.slow + (r - tr.slow) * (1. - (-dt / 650.).exp())
                };
                tr.score = 0.48 * r + 0.52 * tr.fast + 0.07 * (tr.fast - tr.slow).clamp(0., 0.18);
                if r > 0.19 || k > 0.14 {
                    tr.high = t
                }
            } else {
                tr.raw = base;
                tr.score = tr.ema
            }
            predicted.push(json!({"slot":p["slot"].as_u64().unwrap_or(i as u64+1),"steamid":sid,"name":p["name"],"team":p["team"],"alive":alive,"health":hp,"weapon":weapon,"weaponType":ty,"hasFirearm":has_gun,"scoped":p["scoped"]==true,"rawProb":round(base),"killProb":round(tr.ema),"aimAlign":feature(1),"proximity":feature(2),"mutualDuel":feature(6),"nearestDist":input.nearest[i].map(|_|input.dist[i].round()),"duelOpponent":peer["name"],"duelOpponentSteamId":peer["steamid"],"holdingUtility":util.is_some(),"utilityKind":util.map(|u|u.0),"utilityLabel":label,"utilityHoldMs":if util.is_some(){t-tr.started}else{0},"utilityBonus":0,"observeScore":round(tr.ema),"dual":d}))
        }
        let ceiling = n(&opt["utilityCalmCeiling"]).clamp(0.1, 0.45);
        let calm = frame["roundPhase"] == "live" && !harmed && heat < ceiling;
        if calm && opt["utilityPriorityEnabled"] != false {
            for (i, p) in predicted.iter_mut().enumerate() {
                let Some((_, _, weight)) = utility(s(&p["weapon"]), s(&p["weaponType"])) else {
                    continue;
                };
                let dwell = n(&p["utilityHoldMs"]) - n(&opt["utilityDwellMs"]);
                if p["alive"] != true || dwell < 0. {
                    continue;
                }
                let gate = ((ceiling - heat) / (ceiling * 0.45)).clamp(0., 1.);
                let mut factors = 1f64;
                if n(&ps[i]["pitch"]) < -8. {
                    factors += 0.12
                }
                if input.x[20 * i + 7] < 0.45 {
                    factors += 0.08
                }
                if (0.14..=0.62).contains(&input.x[20 * i + 2]) {
                    factors += 0.08
                }
                let last = self.previous[id(p)].seen;
                let freshness = if self.current != id(p)
                    && last > 0
                    && t - last < int(&opt["utilityRevisitCooldownMs"])
                {
                    0.25
                } else {
                    1.
                };
                let bonus = (n(&opt["utilityWeight"]).clamp(0., 0.4)
                    * weight
                    * (0.4 + dwell / 750.).min(1.)
                    * factors.min(1.25)
                    * gate
                    * freshness)
                    .clamp(0., 0.45);
                p["utilityBonus"] = json!(round(bonus));
                p["observeScore"] = json!(round((prob(p) + bonus).min(0.99)))
            }
        }
        predicted.sort_by(|a, b| {
            prob(b)
                .total_cmp(&prob(a))
                .then_with(|| n(&b["observeScore"]).total_cmp(&n(&a["observeScore"])))
        });
        let mut live = predicted
            .iter()
            .filter(|p| p["alive"] == true)
            .collect::<Vec<_>>();
        let max = live.first().map_or(0., |p| prob(p));
        let max_raw = live.iter().map(|p| n(&p["rawProb"])).fold(0., f64::max);
        if dual {
            live.sort_by(|a, b| {
                self.previous[id(b)]
                    .score
                    .total_cmp(&self.previous[id(a)].score)
                    .then_with(|| int(&a["slot"]).cmp(&int(&b["slot"])))
            })
        }
        let mut observed = V::Null;
        let mut camera_state = V::Null;
        if auto && !live.is_empty() {
            let (target, why, remaining) = self.choose(&live, &predicted, frame, opt, t, calm);
            let sid = id(target);
            if sid != self.current {
                if !self.current.is_empty() {
                    if dual
                        || !why.starts_with("UTILITY") && live.iter().any(|p| id(p) == self.current)
                    {
                        self.last = self.current.clone();
                        self.left = t;
                    }
                    self.exposure += 1.;
                    if let Some(old) = self.previous.get_mut(&self.current) {
                        old.seen = t
                    }
                }
                self.peers.clear();
                if why == "DUEL_ASYMMETRIC_FLIP" {
                    let pair = pair_key(&self.current, sid);
                    let lock = int(&opt["duelPairLockMs"]).clamp(1000, 60000);
                    self.flipped.insert(pair, t + lock.max(10000));
                    self.peers.insert(self.current.clone(), t + lock);
                }
                self.current = sid.into();
                self.hold = 0;
                self.real_hold = 0;
                self.last_combat = 0;
                self.peak = 0.;
                self.utility_lock = why.starts_with("UTILITY");
                self.entered = t;
                self.death = 0;
                self.pending.clear();
                self.throw_until = 0;
                if why.starts_with("UTILITY") {
                    self.last_util = t
                }
                self.history.insert(0,json!({"at":hhmmss(),"player":target["name"],"team":target["team"],"prob":target["killProb"],"opponent":target["duelOpponent"],"reason":why}));
                self.history.truncate(20)
            }
            if let Some(r) = self.previous.get_mut(sid) {
                r.seen = t
            }
            self.was_util = target["holdingUtility"] == true;
            observed = merge(
                target.clone(),
                &json!({"reason":why,"holdMs":t-self.entered,"postCombatRemainingMs":if why=="POST_DEATH_HOLD"{0}else{remaining},"postDeathRemainingMs":if why=="POST_DEATH_HOLD"{remaining}else{0},"duelLockCount":self.peers.len()}),
            );
            if dual {
                camera_state = json!({"leader":id(live[0]),"leaderScore":self.previous[id(live[0])].score,"observedScore":self.previous[sid].score,"confirmationMs":if self.pending.is_empty(){0}else{t-self.since},"pending":if self.pending.is_empty(){None}else{Some(&self.pending)},"remainingMs":remaining})
            }
        } else {
            self.current.clear();
            self.pending.clear()
        }
        json!({"autoSwitchEnabled":auto,"maxKillProb":max,"maxRawProb":max_raw,"predictions":predicted,"observed":observed,"history":self.history,"cameraMode":if dual&&auto{"adaptive-v2"}else{"native"},"cameraState":camera_state,"dualStatus":if detail.is_some(){"dual"}else{"transformer"}})
    }
    fn choose<'a>(
        &mut self,
        live: &[&'a V],
        ps: &'a [V],
        frame: &V,
        o: &V,
        t: i64,
        calm: bool,
    ) -> (&'a V, &'static str, i64) {
        let top = live[0];
        let leader = &self.previous[id(top)];
        let age = t - self.entered;
        if !self.dual {
            return self.choose_classic(live, ps, frame, o, t, calm);
        }
        let mut pending = std::mem::take(&mut self.pending);
        let by = s(&frame["recentHurt"]["attackerSteamId"]);
        let ret = |p: &V| {
            o["antiPingpongEnabled"] != false
                && self.last == id(p)
                && t - self.left < int(&o["abReturnLockMs"]).clamp(0, 12000)
        };
        let min = int(&o["cameraMinMs"]).clamp(1000, 5000);
        let normal = int(&o["cameraNormalMs"]).clamp(1500, 8000).max(min);
        let Some(cur) = live.iter().copied().find(|p| id(p) == self.current) else {
            if self.current.is_empty() {
                return (top, "INITIAL_LOCK", 0);
            }
            if let Some(dead) = ps.iter().find(|p| id(p) == self.current) {
                if self.death == 0 {
                    self.death = t
                }
                let cap = int(&o["postDeathHoldMs"]).clamp(0, 60000);
                let urgent =
                    n(&top["dual"]["kill112"]) >= 0.18 || leader.raw >= 0.245 || id(top) == by;
                let grace =
                    int(&o["cameraDeathMs"])
                        .clamp(0, 1600)
                        .min(if urgent { 250 } else { 1600 });
                let cut = (self.death + cap.min(3000))
                    .min((self.death + grace).max(self.entered + min.min(1500)));
                if t < cut {
                    return (dead, "POST_DEATH_HOLD", cut - t);
                }
                if ret(top)
                    && t - self.left <= 3000
                    && id(top) != by
                    && live.len() > 1
                    && (leader.score < 0.16
                        || leader.score - self.previous[id(live[1])].score < 0.22)
                {
                    return (live[1], "POST_DEATH_REFRAME", 0);
                }
                return (top, "POST_DEATH_SWITCH", 0);
            }
            return (top, "TARGET_ELIMINATED", 0);
        };
        self.death = 0;
        let current = &self.previous[id(cur)];
        if self.was_util && cur["holdingUtility"] != true {
            self.throw_until = t + int(&o["utilityThrowGraceMs"]).clamp(0, 60000)
        }
        let recent = t - current.contact;
        let hold = int(&o["cameraContactMs"]).clamp(250, 2000);
        let shield = recent < hold.min(int(&o["postCombatHoldMs"]))
            || t - current.killed < (hold + 250).min(int(&o["postKillHoldMs"]));
        let pair = top["team"] != cur["team"]
            && (current.peer == id(top) && recent < 1000
                || cur["duelOpponentSteamId"] == top["steamid"]
                    && top["duelOpponentSteamId"] == cur["steamid"]
                    && (n(&cur["mutualDuel"]) > 0.4
                        || n(&top["mutualDuel"]) > 0.55
                        || num(&cur["nearestDist"], 9999.) < 320.));
        let idle = age >= normal.max(int(&o["cameraIdleMs"]).clamp(4000, 45000))
            && leader.raw < 0.075
            && leader.score < 0.085;
        let qualified = |p: &V| {
            p["holdingUtility"] == true
                && o["utilityPriorityEnabled"] != false
                && int(&p["utilityHoldMs"]) >= int(&o["utilityDwellMs"])
                && t - self.last_util >= int(&o["utilitySwitchCooldownMs"])
                && t - self.previous[id(p)].seen >= int(&o["utilityRevisitCooldownMs"])
        };
        if idle && !shield && t >= self.throw_until && o["idleSwitchEnabled"] != false {
            let rank = |p: &V| {
                let trace = &self.previous[id(p)];
                trace.score
                    + if qualified(p) {
                        n(&o["utilityWeight"]) * 0.42
                    } else {
                        0.
                    }
                    + 0.03 * ((t - trace.seen) as f64 / 20000.).clamp(0., 1.)
            };
            if let Some(p) = live
                .iter()
                .copied()
                .filter(|p| id(p) != id(cur) && !ret(p))
                .max_by(|a, b| rank(a).total_cmp(&rank(b)))
            {
                return (
                    p,
                    if qualified(p) {
                        "UTILITY_IDLE_ROTATION"
                    } else {
                        "IDLE_ROTATION"
                    },
                    0,
                );
            }
        }
        if id(cur) == id(top) {
            return (
                cur,
                if shield {
                    "CONTACT_HOLD"
                } else {
                    "HOLDING_POV"
                },
                if shield { (hold - recent).max(0) } else { 0 },
            );
        }
        if ret(top) {
            return (
                cur,
                "RETURN_LOCK",
                int(&o["abReturnLockMs"]) - (t - self.left),
            );
        }
        if pair && shield && current.peer == id(top) {
            return (cur, "DUEL_AB_LOCK", (hold - recent).max(0));
        }
        let k = n(&top["dual"]["kill112"]);
        let gap = leader.score - current.score;
        let pressure = (self.exposure - 1.55).clamp(0., 2.);
        let strong = k >= 0.32 && leader.raw - current.raw >= 0.15 && gap >= 0.13
            || id(top) == by
                && frame["recentHurt"]["victimSteamId"] != cur["steamid"]
                && k > 0.1
                && gap > 0.08;
        let warm = leader.raw >= 0.135 || k >= 0.11;
        let hard = if strong {
            min
        } else {
            (if warm { min.max(normal - 750) } else { normal }) + (pressure * 380.).round() as i64
        };
        let fighting = current.raw >= 0.13 || t - current.high < 375;
        let ahead = !strong
            && !shield
            && !fighting
            && current.raw < 0.066
            && leader.fast >= 0.078
            && n(&top["dual"]["engage192"]) > 0.18
            && k > 0.042
            && age >= normal;
        let margin = n(&o["cameraMargin"]).clamp(0.025, 0.25);
        let needed = margin
            * (if strong {
                0.78
            } else if ahead {
                0.72
            } else if warm {
                1.
            } else {
                1.12
            })
            + if pair && o["antiPingpongEnabled"] != false {
                0.06
            } else {
                0.
            }
            + if shield {
                if fighting {
                    0.14
                } else {
                    0.075
                }
            } else if fighting {
                0.037
            } else {
                0.
            }
            + pressure * 0.042;
        if gap < needed
            || leader.raw < 0.065f64.max(margin * if ahead { 0.72 } else { 0.95 })
            || leader.raw < current.raw + 0.012
        {
            return (
                cur,
                if shield {
                    "CONTACT_HOLD"
                } else if pair {
                    "DUEL_AB_LOCK"
                } else {
                    "MARGIN_HOLD"
                },
                if shield { (hold - recent).max(0) } else { 0 },
            );
        }
        if shield && recent < hold.min(375) {
            return (cur, "CONTACT_HOLD", hold - recent);
        }
        if t < self.throw_until && !warm {
            return (cur, "UTILITY_HOLD_LOCK", self.throw_until - t);
        }
        if pending != id(top) {
            self.since = t;
            pending = id(top).into()
        }
        self.pending = pending;
        if age < hard {
            return (cur, "HARD_HOLD_LOCK", hard - age);
        }
        let wait = if strong {
            0
        } else if ahead || !warm {
            250
        } else {
            125
        };
        if t - self.since < wait {
            return (cur, "CONFIRMING_SWITCH", wait - (t - self.since));
        }
        return (
            top,
            if strong {
                "DUAL_FIGHT_SWITCH"
            } else if ahead {
                "DUAL_EARLY_SWITCH"
            } else if warm {
                "DUAL_SPIKE_SWITCH"
            } else {
                "DUAL_PRIORITY_SWITCH"
            },
            0,
        );
    }
    fn choose_classic<'a>(
        &mut self,
        live: &[&'a V],
        all: &'a [V],
        f: &V,
        o: &V,
        t: i64,
        calm: bool,
    ) -> (&'a V, &'static str, i64) {
        let pending = std::mem::take(&mut self.pending);
        let top = live[0];
        let age = t - self.entered;
        let ms = |key: &str| int(&o[key]).clamp(0, 3600000);
        let phase = s(&f["roundPhase"]);
        let by = s(&f["recentHurt"]["attackerSteamId"]);
        let hurt = s(&f["recentHurt"]["victimSteamId"]);
        let killer = s(&f["recentKill"]["attackerSteamId"]);
        let returned = |p: &V| {
            o["antiPingpongEnabled"] != false
                && self.last == id(p)
                && t - self.left < ms("abReturnLockMs")
        };
        let utility = |p: &V| {
            calm && o["utilityPriorityEnabled"] != false
                && p["holdingUtility"] == true
                && int(&p["utilityHoldMs"]) >= ms("utilityDwellMs")
                && n(&p["utilityBonus"]) >= 0.08
                && t - self.previous[id(p)].seen >= ms("utilityRevisitCooldownMs")
        };
        let Some(cur) = live.iter().copied().find(|p| id(p) == self.current) else {
            let initial = live
                .iter()
                .copied()
                .filter(|p| !returned(p) && utility(p))
                .max_by(|a, b| n(&a["observeScore"]).total_cmp(&n(&b["observeScore"])))
                .unwrap_or(top);
            if let Some(dead) = all.iter().find(|p| {
                id(p) == self.current && phase != "freezetime" && ms("postDeathHoldMs") > 0
            }) {
                if self.death == 0 {
                    self.death = t;
                    self.killer = if f["recentKill"]["victimSteamId"] == dead["steamid"] {
                        killer.into()
                    } else {
                        String::new()
                    }
                }
                let age = t - self.death;
                if age >= 600 && killer != self.killer {
                    if let Some(next) = live.iter().find(|p| id(p) == killer) {
                        return (next, "POST_DEATH_SWITCH", 0);
                    }
                }
                if age < ms("postDeathHoldMs") {
                    return (dead, "POST_DEATH_HOLD", ms("postDeathHoldMs") - age);
                }
                return (initial, "POST_DEATH_SWITCH", 0);
            }
            return (
                initial,
                if !self.current.is_empty() {
                    "TARGET_ELIMINATED"
                } else if id(initial) != id(top) {
                    "UTILITY_SETUP_FOCUS"
                } else {
                    "INITIAL_LOCK"
                },
                0,
            );
        };
        self.death = 0;
        let sid = id(cur);
        let hp = self.previous[sid].damage && num(&cur["nearestDist"], 9999.) <= 2200.;
        if self.was_util && cur["holdingUtility"] != true && phase == "live" {
            self.throw_until = t + ms("utilityThrowGraceMs")
        }
        if sid == by || sid == hurt || sid == killer || hp {
            self.last_combat = t;
            self.hold = t + ms("postCombatHoldMs");
            self.real_hold = self.hold;
        }
        if prob(cur) >= 0.55 {
            self.last_combat = t;
            self.peak = self.peak.max(prob(cur))
        } else if self.peak >= 0.55 && prob(cur) < 0.42 {
            self.hold = t + ms("postCombatHoldMs");
            self.peak = 0.
        }
        let post_kill = t - self.previous[sid].killed < ms("postKillHoldMs");
        let hold = t < self.hold || post_kill;
        let real_hold = t < self.real_hold || post_kill;
        let remaining = (self.hold - t).max(0);
        self.peers.retain(|_, until| *until > t);
        self.flipped.retain(|_, until| *until > t);
        let committed =
            prob(cur) >= 0.3 || n(&cur["rawProb"]) >= 0.36 || t - self.last_combat < 2500;
        let roster = arr(&f["players"]);
        let raw = |p: &V| roster.iter().find(|r| id(r) == id(p)).unwrap_or(&V::Null);
        let aim = |p: &V, q: &V| {
            let a = raw(p);
            let b = raw(q);
            let delta = ["x", "y", "z"].map(|k| n(&b[k]) - n(&a[k]));
            let d = delta.iter().map(|v| v * v).sum::<f64>().sqrt();
            let (u, v) = n(&a["pitch"]).to_radians().sin_cos();
            let (y, x) = n(&a["yaw"]).to_radians().sin_cos();
            (
                d,
                if d < 0.001 {
                    1.
                } else {
                    (x * v * delta[0] + y * v * delta[1] - u * delta[2]) / d
                },
            )
        };
        for candidate in live.iter().filter(|p| p["team"] != cur["team"]) {
            let other = id(candidate);
            let (d, towards) = aim(candidate, cur);
            let (_, away) = aim(cur, candidate);
            let hit = by == sid && hurt == other || hurt == sid && by == other;
            let elsewhere = by == other && !hurt.is_empty() && hurt != sid
                || hurt == other && !by.is_empty() && by != sid
                || live
                    .iter()
                    .filter(|p| p["team"] == cur["team"] && id(p) != sid)
                    .any(|p| {
                        let (len, cos) = aim(candidate, p);
                        len < d && cos >= 0.78 && cos > towards + 0.12
                    });
            if hit
                || !elsewhere
                    && committed
                    && d <= 1650.
                    && (d <= 450.
                        || away >= 0.78 && towards >= 0.45
                        || towards >= 0.88 && (away >= 0.25 || prob(candidate) >= 0.35))
            {
                self.peers
                    .insert(other.into(), t + ms("duelPairLockMs").max(1000));
            } else if !committed && elsewhere {
                self.peers.remove(other);
            }
        }
        let peer = |p: &V| {
            o["antiPingpongEnabled"] != false
                && p["team"] != cur["team"]
                && self.peers.contains_key(id(p))
        };
        let blocked = |p: &V| returned(p) || peer(p);
        let find = |id0: &str| {
            live.iter()
                .copied()
                .find(|p| id(p) == id0 && id(p) != sid && !blocked(p))
        };
        let combat = find(killer)
            .or_else(|| {
                if by == sid
                    || hurt == sid
                    || live
                        .iter()
                        .any(|p| (id(p) == by || id(p) == hurt) && peer(p))
                {
                    None
                } else {
                    find(by).or_else(|| find(hurt))
                }
            })
            .or_else(|| {
                live.iter().copied().find(|p| {
                    id(p) != sid
                        && !blocked(p)
                        && self.previous[id(p)].damage
                        && prob(p) >= 0.45
                        && num(&p["nearestDist"], 9999.) <= 2200.
                })
            });
        if phase == "over" {
            return (cur, "ROUND_OVER_HOLD", remaining);
        }
        let commit = n(&o["activeCombatCommitThreshold"]);
        if prob(cur) >= commit
            || n(&cur["rawProb"]) >= commit + 0.08
            || t - self.last_combat < 1800
                && num(&cur["nearestDist"], 9999.) <= 1600.
                && prob(cur) >= 0.3
        {
            return (
                cur,
                if peer(top) {
                    "DUEL_AB_LOCK"
                } else {
                    "ACTIVE_FIGHT_COMMIT"
                },
                remaining,
            );
        }
        let locked = self.utility_lock || cur["holdingUtility"] == true || t < self.throw_until;
        let flanker = n(&o["duelAsymmetricMinProb"]).clamp(0.55, 0.95);
        let max = n(&o["duelAsymmetricMaxCurrentProb"]).clamp(0.05, 0.45);
        let flip = if o["asymmetricDuelFlipEnabled"] != false
            && !real_hold
            && phase == "live"
            && age >= 800
            && prob(cur) <= max
            && n(&cur["rawProb"]) <= max + 0.08
        {
            live.iter().copied().find(|p| {
                if p["team"] == cur["team"]
                    || returned(p)
                    || prob(p) < flanker
                    || n(&p["rawProb"]) < flanker - 0.06
                    || prob(p) - prob(cur) < n(&o["duelAsymmetricMinDelta"]).clamp(0.25, 0.8)
                {
                    return false;
                }
                let (d, cos) = aim(p, cur);
                d <= 1650.
                    && cos >= 0.85
                    && (d <= 220. || p["hasFirearm"] == true)
                    && (peer(p) || d <= 1200. && cos >= 0.88)
                    && !self.flipped.contains_key(&pair_key(sid, id(p)))
            })
        } else {
            None
        };
        if let Some(p) = combat {
            if hold || locked || age >= 600 {
                return (
                    p,
                    if hold {
                        "POST_COMBAT_BREAK_LIVE_FIGHT"
                    } else if locked {
                        "UTILITY_BREAK_LIVE_FIGHT"
                    } else {
                        "LIVE_FIGHT_SWITCH"
                    },
                    0,
                );
            }
        }
        let mut next = flip.map(|p| (p, "DUEL_ASYMMETRIC_FLIP"));
        if next.is_none() {
            if hold {
                if o["breakHoldOnRealFireOnly"] == false {
                    if let Some(p) = live.iter().find(|p| {
                        id(p) != sid && !blocked(p) && prob(p) >= n(&o["postCombatBreakThreshold"])
                    }) {
                        return (p, "POST_COMBAT_BREAK_EXTREME_PROB", 0);
                    }
                }
                return (cur, "POST_COMBAT_HOLD", remaining);
            }
            if age < ms("hardMinHoldMs") {
                return (cur, "HARD_HOLD_LOCK", 0);
            }
            let idle = ms("idleSwitchIntervalMs");
            if o["idleSwitchEnabled"] != false
                && prob(top) < n(&o["idleProbThreshold"])
                && age >= idle
                && !(calm
                    && (cur["holdingUtility"] == true || t < self.throw_until)
                    && age < idle + 4000)
            {
                let mut pool = live
                    .iter()
                    .copied()
                    .filter(|p| id(p) != sid)
                    .collect::<Vec<_>>();
                pool.sort_by(|a, b| {
                    utility(b)
                        .cmp(&utility(a))
                        .then_with(|| {
                            if utility(a) {
                                n(&b["utilityBonus"]).total_cmp(&n(&a["utilityBonus"]))
                            } else {
                                std::cmp::Ordering::Equal
                            }
                        })
                        .then_with(|| self.previous[id(a)].seen.cmp(&self.previous[id(b)].seen))
                        .then_with(|| n(&b["observeScore"]).total_cmp(&n(&a["observeScore"])))
                        .then_with(|| int(&a["slot"]).cmp(&int(&b["slot"])))
                });
                if let Some(p) = pool.first() {
                    return (
                        p,
                        if utility(p) {
                            "UTILITY_IDLE_ROTATION"
                        } else {
                            "IDLE_ROTATION"
                        },
                        0,
                    );
                }
                return (cur, "HOLDING_POV", 0);
            }
            if let Some(p) = live.iter().copied().find(|p| id(p) != sid && !blocked(p)) {
                let gap = prob(p) - prob(cur);
                let shield = calm
                    && (t < self.throw_until
                        || cur["holdingUtility"] == true
                            && (p["holdingUtility"] == true
                                || n(&p["observeScore"]) - n(&cur["observeScore"]) <= 0.06));
                if prob(p) >= n(&o["duelLockThreshold"]) && gap > 0.1 {
                    next = Some((p, "DUEL_OVERRIDE"))
                } else if gap >= n(&o["overrideDelta"]) {
                    next = Some((p, "HIGH_PROB_SPIKE"))
                } else if age >= ms("minHoldMs") && gap > 0.06 && !shield {
                    next = Some((p, "AI_PREDICTED_KILL"))
                }
            }
            if next.is_none()
                && calm
                && cur["holdingUtility"] != true
                && t >= self.throw_until
                && prob(cur) < 0.2
                && n(&cur["rawProb"]) < 0.24
                && age >= ms("utilityMinHoldMs")
                && t - self.last_util >= ms("utilitySwitchCooldownMs")
            {
                next = live
                    .iter()
                    .copied()
                    .filter(|p| {
                        id(p) != sid
                            && !blocked(p)
                            && utility(p)
                            && n(&p["observeScore"]) - n(&cur["observeScore"]) >= 0.08
                    })
                    .max_by(|a, b| n(&a["observeScore"]).total_cmp(&n(&b["observeScore"])))
                    .map(|p| (p, "UTILITY_SETUP_FOCUS"))
            }
        }
        if let Some((p, reason)) = next {
            self.streak = if pending == id(p) { self.streak + 1 } else { 1 };
            self.pending = id(p).into();
            if self.streak
                >= int(&o["confirmTicks"]).clamp(1, if flip.is_some() { 3 } else { 1000 })
            {
                return (p, reason, 0);
            }
            return (
                cur,
                if flip.is_some() {
                    "CONFIRMING_DUEL_FLIP"
                } else if reason == "UTILITY_SETUP_FOCUS" {
                    "CONFIRMING_UTILITY_SWITCH"
                } else {
                    "CONFIRMING_SWITCH"
                },
                remaining,
            );
        }
        (
            cur,
            if blocked(top) {
                "DUEL_AB_LOCK"
            } else if prob(cur) >= 0.45 {
                "ACTIVE_DUEL_LOCK"
            } else if (cur["holdingUtility"] == true || t < self.throw_until) && calm {
                "UTILITY_HOLD_LOCK"
            } else {
                "HOLDING_POV"
            },
            remaining,
        )
    }
}
fn pair_key(a: &str, b: &str) -> (String, String) {
    if a <= b {
        (a.into(), b.into())
    } else {
        (b.into(), a.into())
    }
}
