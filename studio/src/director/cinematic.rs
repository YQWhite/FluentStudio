use super::*;
use std::f64::consts::PI;
#[derive(Default)]
pub(super) struct Cinema {
    pub active: V,
    pub queue: Vec<V>,
    pub logs: Vec<V>,
    key: String,
    phase: String,
    spawn: bool,
    awaiting: bool,
    global: i64,
    cooldown_ms: i64,
    last_pause: bool,
    last_combat: i64,
    spikes: usize,
    history: Vec<(i64, f64)>,
    counts: HashMap<String, i64>,
    cool: HashMap<String, i64>,
    last: HashMap<String, String>,
    locked: HashMap<String, HashSet<String>>,
    supp: HashMap<String, Vec<Suppression>>,
    death: i64,
}
struct Suppression {
    source: String,
    name: String,
    rule: String,
    until: i64,
    ms: i64,
    factor: f64,
    blocked: bool,
}
pub(super) fn duration(cam: &V) -> f64 {
    (num(&cam["durationSec"], 5.2) / num(&cam["speedMultiplier"], 1.).max(0.2)).clamp(0.3, 86400.)
}
fn seconds(ms: i64) -> f64 {
    (ms.max(0) as f64 / 100.).round() / 10.
}
fn weighted<'a>(items: &[&'a V], weight: impl Fn(&V) -> f64) -> Option<&'a V> {
    let mut score = rand::random::<f64>() * items.iter().map(|i| weight(i)).sum::<f64>();
    for &i in items {
        score -= weight(i);
        if score <= 0. {
            return Some(i);
        }
    }
    items.last().copied()
}
fn pose(pb: &mut V, players: &[&V], time: i64, h: &V) {
    let start = int(&pb["startedAt"]);
    let t = ((time - start) as f64 / (int(&pb["endsAt"]) - start).max(250) as f64).clamp(0., 1.);
    pb["progress"] = json!((t * 1000.).round() / 1000.);
    if h["connected"] == true && h["cinematicActive"] == true && h["lastView"].is_object() {
        pb["cameraPose"] = h["lastView"].clone();
        return;
    }
    let cam = &pb["camera"];
    let points = arr(&pb["waypoints"]);
    if points.len() < 2 {
        return;
    }
    let t = match s(&cam["easeMode"]) {
        "linear" => t,
        "cubic" if t < 0.5 => 4. * t.powi(3),
        "cubic" => 1. - (-2. * t + 2.).powi(3) / 2.,
        "ease_out" => 1. - (1. - t).powi(3),
        _ => 0.5 - 0.5 * (PI * t).cos(),
    };
    let u = t * (points.len() - 1) as f64;
    let i = (u.floor() as usize).min(points.len() - 2);
    let t = u - i as f64;
    let get = |idx: usize| {
        if cam["reverse"] == true {
            &points[points.len() - 1 - idx]
        } else {
            &points[idx]
        }
    };
    let (a, b, c, d) = (
        get(i.saturating_sub(1)),
        get(i),
        get(i + 1),
        get((i + 2).min(points.len() - 1)),
    );
    let cubic = |key: &str| {
        let [a, b, c, d] = [a, b, c, d].map(|p| num(&p[key], if key == "fov" { 90. } else { 0. }));
        0.5 * (2. * b
            + (c - a) * t
            + (2. * a - 5. * b + 4. * c - d) * t * t
            + (-a + 3. * b - 3. * c + d) * t * t * t)
    };
    let x = cubic("x");
    let y = cubic("y");
    let z = cubic("z") + n(&cam["zOffset"]);
    let fov = (cubic("fov") + n(&cam["fovOffset"])).clamp(25., 135.);
    let rx = n(&b["rX"]) + (n(&c["rX"]) - n(&b["rX"])) * t;
    let mut ry = n(&b["rY"]) + wrap(n(&c["rY"]) - n(&b["rY"])) * t;
    if cam["lookAtMode"] != "path" && !players.is_empty() {
        let selected = players
            .iter()
            .copied()
            .filter(|p| arr(&pb["targetSteamIds"]).contains(&p["steamid"]))
            .collect::<Vec<_>>();
        let pool = if selected.is_empty() {
            players
        } else {
            &selected
        };
        let mean = |k: &str| pool.iter().map(|p| n(&p[k])).sum::<f64>() / pool.len() as f64;
        let look = (mean("y") - y).atan2(mean("x") - x).to_degrees();
        ry += wrap(look - ry)
            * if cam["lookAtMode"] == "blend" {
                n(&cam["lookAtWeight"]).clamp(0., 1.)
            } else {
                1.
            }
    }
    pb["cameraPose"] = json!({"x":x.round(),"y":y.round(),"z":z.round(),"rX":(rx*10.).round()/10.,"rY":(ry*10.).round()/10.,"fov":fov.round()})
}
fn position(p: &V, tau: f64) -> V {
    let x = n(&p["x"]);
    let y = n(&p["y"]);
    let z = n(&p["z"]);
    let vx = n(&p["vx"]);
    let vy = n(&p["vy"]);
    let speed = vx.hypot(vy);
    json!({"steamid":p["steamid"],"team":p["team"],"name":p["name"],"curX":x,"curY":y,"curZ":z,"predX":x+tau*vx,"predY":y+tau*vy,"predZ":z+tau*n(&p["vz"]),"speed":speed.round(),"yaw":n(&p["yaw"]),"headingDeg":if speed>25.{vy.atan2(vx).to_degrees().round()}else{n(&p["yaw"]).round()}})
}
fn distance(p: &V, tr: &V, pred: bool) -> (f64, f64) {
    let (x, y) = if pred {
        (n(&p["predX"]), n(&p["predY"]))
    } else {
        (n(&p["curX"]), n(&p["curY"]))
    };
    let path = arr(&tr["movementPath"]);
    if tr["movementMode"] == "trajectory" && path.len() >= 2 {
        let mut best = (f64::INFINITY, 0.);
        for seg in path.windows(2) {
            let a = n(&seg[0][0]);
            let b = n(&seg[0][1]);
            let dx = n(&seg[1][0]) - a;
            let dy = n(&seg[1][1]) - b;
            let t = (((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy).max(1e-9)).clamp(0., 1.);
            let d = (x - a - dx * t).hypot(y - b - dy * t);
            if d < best.0 {
                best = (d, dy.atan2(dx).to_degrees())
            }
        }
        return (best.0 - num(&tr["pathCorridorRadius"], 260.), best.1);
    }
    (
        (x - n(&tr["center"][0])).hypot(y - n(&tr["center"][1])) - num(&tr["radius"], 440.),
        n(&tr["headingDeg"]),
    )
}
fn team(p: &V, tr: &V) -> bool {
    matches!(s(&tr["team"]), "" | "ANY") || p["team"] == tr["team"]
}
fn matches(tr: &V, ps: &[V], f: &V) -> V {
    let kind = s(&tr["type"]);
    let movement = s(&tr["movementMode"]);
    let pause = kind == "match_pause";
    let empty = kind == "zone_empty";
    let combat = kind == "combat_third_person";
    let (min_ct, min_t) = (
        int(&tr["minCTPlayers"]).clamp(1, 5),
        int(&tr["minTPlayers"]).clamp(1, 5),
    );
    let req = if pause || empty {
        0
    } else if combat {
        min_ct + min_t
    } else {
        int(&tr["minPlayers"]).max(1)
    };
    let mut actors = vec![];
    let mut occupants = 0;
    for p in ps {
        if pause || !combat && !team(p, tr) {
            continue;
        }
        if kind == "round_freeze_start" {
            if actors.len() < 5 {
                actors.push(p)
            }
            continue;
        }
        let a = distance(p, tr, false);
        let b = distance(p, tr, true);
        let (dist, heading) = if a.0 <= b.0
            || movement == "stationary_hold"
            || kind == "bomb_planted" && movement != "trajectory"
        {
            a
        } else {
            b
        };
        if dist > 0. {
            continue;
        }
        if empty || combat {
            occupants += 1;
            if empty {
                continue;
            }
        }
        let speed = n(&p["speed"]);
        let tol = num(&tr["headingTolerance"], 180.);
        if !combat
            && match movement {
                "stationary_hold" => {
                    speed > num(&tr["maxHoldSpeed"], 45.)
                        || tr["checkAimYawOnHold"] == true
                            && tol < 179.
                            && wrap(n(&p["yaw"]) - heading).abs() > tol
                }
                "trajectory" | "directional" => {
                    speed < num(&tr["minSpeed"], 60.)
                        || tol < 179. && wrap(n(&p["headingDeg"]) - heading).abs() > tol
                }
                _ => false,
            }
        {
            continue;
        }
        actors.push(p)
    }
    let ct = actors.iter().filter(|p| p["team"] == "CT").count() as i64;
    let t = actors.len() as i64 - ct;
    let met = actors.len() as i64 >= req
        && match kind {
            "match_pause" => f["isPaused"] == true,
            "combat_third_person" => f["roundPhase"] == "live" && ct >= min_ct && t >= min_t,
            "zone_empty" => f["roundPhase"] == "live" && occupants == 0 && !ps.is_empty(),
            "round_freeze_start" => f["roundPhase"] == "freezetime",
            "bomb_planted" | "site_retake" => f["bombPlanted"] == true,
            "mid_standoff" => ct > 0 && t > 0,
            "zone_entry" => true,
            _ => false,
        };
    let readiness = if req == 0 {
        if met {
            1.
        } else {
            0.
        }
    } else {
        (actors.len() as f64 / req as f64).min(1.)
    };
    json!({"conditionMet":met,"required":req,"readiness":readiness,"matchedCount":actors.len(),"occupantCount":occupants,"ctCount":ct,"tCount":t,"matchedNames":actors.iter().map(|p|&p["name"]).collect::<Vec<_>>(),"targetSteamIds":actors.iter().map(|p|&p["steamid"]).collect::<Vec<_>>()})
}
impl Cinema {
    fn log(&mut self, p: &V, event: &str, reason: &str) {
        self.logs.insert(
            0,
            json!({"at":hhmmss(),"id":p["id"],"name":p["name"],"event":event,"reason":reason}),
        );
        self.logs.truncate(50)
    }
    fn suppressed(&self, id: &str, t: i64) -> V {
        let mut names = vec![];
        let mut factor = 1.;
        let mut blocked = false;
        let mut until = 0;
        for r in self
            .supp
            .get(id)
            .into_iter()
            .flatten()
            .filter(|r| r.until > t)
        {
            factor *= r.factor;
            blocked |= r.blocked;
            until = until.max(r.until);
            if !names.contains(&&r.name) {
                names.push(&r.name)
            }
        }
        json!({"suppressedBlocked":blocked,"suppressedMode":if names.is_empty(){V::Null}else if factor==0.{json!("block")}else{json!("reduce_prob")},"suppressedProbFactor":factor,"suppressedRemainingSec":if until==i64::MAX{-1.}else{seconds(until-t)},"suppressedBy":names})
    }
    pub fn start(
        &mut self,
        z: &V,
        settings: &V,
        time: i64,
        manual: bool,
        trigger: &V,
    ) -> Option<V> {
        let id = s(&z["id"]);
        let kind = s(&z["trigger"]["type"]);
        if !manual
            && (settings["enabled"] != true
                || self.suppressed(id, time)["suppressedBlocked"] == true
                || self.cool.get(id).is_some_and(|t| *t > time))
        {
            return None;
        }
        let mut valid = arr(&z["cameras"])
            .iter()
            .filter(|c| arr(&c["waypoints"]).len() >= 2)
            .collect::<Vec<_>>();
        let shot = if !s(&trigger["cameraId"]).is_empty() {
            valid
                .iter()
                .copied()
                .find(|c| c["id"] == trigger["cameraId"])
                .or(valid.first().copied())?
        } else {
            valid.retain(|c| c["enabled"] != false);
            if valid.iter().any(|c| n(&c["weight"]) > 0.) {
                valid.retain(|c| n(&c["weight"]) > 0.)
            }
            weighted(&valid, |c| {
                n(&c["weight"]).max(1.)
                    * if self.last.get(id).is_some_and(|v| v == s(&c["id"])) {
                        0.65
                    } else {
                        1.
                    }
            })?
        };
        self.last.insert(id.into(), s(&shot["id"]).into());
        let dur = duration(&shot["camera"]);
        let end = time + (dur * 1000.).round() as i64;
        let pause = !manual && kind == "match_pause";
        let combat = !manual && kind == "combat_third_person";
        let mut history = arr(&trigger["chainHistory"]).to_vec();
        history.push(z["id"].clone());
        self.death = 0;
        self.active = json!({"id":id,"zoneId":id,"zoneName":z["name"],"cameraId":shot["id"],"cameraName":shot["name"],"cameraWeight":shot["weight"],"isManual":manual,"stopOnPlayerExit":shot["stopOnPlayerExit"],"hasSeenPlayerInside":false,"isCombatThirdPerson":combat,"isMatchPause":pause,"useWallClock":pause,"pauseType":s(&trigger["pauseType"]),"holdAtEndUntilStop":combat,"combat3pDeathRemainingMs":0,
 "name":format!("{} · {}",s(&z["name"]),s(&shot["name"])),"map":z["map"],"mode":settings["playbackMode"],"triggerType":kind,"triggerCenter":z["trigger"]["center"],"cooldownSec":z["trigger"]["cooldownSec"],"waypoints":shot["waypoints"],"camera":shot["camera"],"startedAt":time,"endsAt":end,"durationSec":dur,"matchedPlayers":arr(&trigger["matchedNames"]),"targetSteamIds":arr(&trigger["targetSteamIds"]),"reason":trigger["reason"],"interrupted":false,"progress":0,"cameraPose":null,"chainDepth":history.len()-1,"chainFromZoneId":trigger["chainFromZoneId"],"chainHistory":history});
        if !manual {
            self.cooldown_ms = (n(&settings["globalCooldownSec"]).clamp(0., 86400.) * 1000.) as i64;
            *self.counts.entry(id.into()).or_default() += 1;
            self.locked.insert(
                id.into(),
                arr(&trigger["targetSteamIds"])
                    .iter()
                    .map(|p| s(p).to_owned())
                    .collect(),
            );
            for rule in arr(&z["suppressionRules"])
                .iter()
                .filter(|r| r["enabled"] != false)
            {
                for target in arr(&rule["targetZoneIds"]).iter().filter(|r| s(r) != id) {
                    let list = self.supp.entry(s(target).into()).or_default();
                    list.retain(|r| r.until > time && (r.source != id || r.rule != s(&rule["id"])));
                    let ms = (1000. * n(&rule["durationSec"]).clamp(0., 180.)) as i64;
                    let factor = if rule["mode"] == "reduce_prob" {
                        n(&rule["probMultiplier"]).clamp(0.05, 0.95)
                    } else {
                        0.
                    };
                    list.push(Suppression {
                        source: id.into(),
                        name: s(&z["name"]).into(),
                        rule: s(&rule["id"]).into(),
                        until: if ms > 0 { end + ms } else { i64::MAX },
                        ms,
                        factor,
                        blocked: rand::random::<f64>() >= factor,
                    })
                }
            }
        }
        let pb = self.active.clone();
        self.log(&pb, "TRIGGERED", s(&trigger["reason"]));
        Some(pb)
    }
    pub fn finish(&mut self, why: &str, time: i64) -> V {
        let old = self.active.take();
        if old.is_null() {
            return old;
        }
        let id = s(&old["id"]);
        if old["isManual"] != true {
            self.cool
                .insert(id.into(), time + (1000. * n(&old["cooldownSec"])) as i64);
            for r in self
                .supp
                .values_mut()
                .flatten()
                .filter(|r| r.source == id && r.ms > 0)
            {
                r.until = time + r.ms;
            }
            self.global = self.global.max(time + self.cooldown_ms)
        }
        self.last_pause = old["isMatchPause"] == true;
        self.queue.clear();
        self.log(&old, "STOPPED", why);
        old
    }
    fn risk(
        &mut self,
        f: &V,
        k: &V,
        t: i64,
        settings: &V,
        players: &[&V],
    ) -> (String, bool, f64, i64) {
        let mut closest = f64::INFINITY;
        let mut imminent = false;
        let tau = n(&settings["imminentLookaheadSec"]);
        let limit = n(&settings["imminentEnemyDist"]);
        for a in players.iter().filter(|p| p["team"] == "CT") {
            for b in players.iter().filter(|p| p["team"] == "T") {
                let dist = |dt: f64| {
                    [("x", "vx"), ("y", "vy"), ("z", "vz")]
                        .iter()
                        .map(|(x, v)| (n(&a[x]) - n(&b[x]) + dt * (n(&a[v]) - n(&b[v]))).powi(2))
                        .sum::<f64>()
                        .sqrt()
                };
                let d = dist(0.);
                let future = dist(tau);
                closest = closest.min(d);
                imminent |= d <= limit || future <= limit * 0.88 && d - future > 120.
            }
        }
        let mut peak = n(&k["maxKillProb"]);
        let mut raw = num(&k["maxRawProb"], peak);
        if !arr(&k["predictions"]).is_empty() {
            peak = 0.;
            raw = 0.;
            for p in arr(&k["predictions"]) {
                let d = num(&p["nearestDist"], 9999.);
                if p["alive"] == true
                    && p["holdingUtility"] != true
                    && (p["hasFirearm"] != false || d <= 220.)
                    && (d <= 1850. || p["scoped"] == true && d <= 2600. && n(&p["aimAlign"]) >= 0.7)
                    && (n(&p["aimAlign"]) >= 0.25 || n(&p["mutualDuel"]) >= 0.12 || d <= 900.)
                {
                    peak = peak.max(n(&p["killProb"]));
                    raw = raw.max(n(&p["rawProb"]));
                }
            }
        }
        self.history.retain(|(at, _)| t - *at <= 1200);
        self.history.push((t, raw));
        let min = self.history.iter().map(|(_, p)| *p).fold(raw, f64::min);
        let threshold = n(&settings["interruptKillThreshold"]);
        let freeze = f["roundPhase"] == "freezetime";
        self.spikes = if !freeze && raw >= (threshold + 0.12).min(0.95) {
            self.spikes + 1
        } else {
            0
        };
        let combat = !freeze
            && (peak >= threshold
                || self.spikes >= if k["predictions"].is_array() { 2 } else { 1 }
                || f["recentKill"].is_object()
                || f["recentHurt"].is_object());
        if combat {
            self.last_combat = t
        }
        let remaining = if self.last_combat == 0 {
            0
        } else {
            ((n(&settings["combatLockoutSec"]).clamp(0., 86400.) * 1000.) as i64
                - (t - self.last_combat))
                .max(0)
        };
        let block = if freeze || f["isPaused"] == true && settings["enablePauseCinematics"] != false
        {
            ""
        } else if f["roundPhase"] == "over" && settings["preferSpawnSlowmoAfterRoundEnd"] != false {
            "ROUND_END_WAIT_SPAWN"
        } else if remaining > 0 {
            "COMBAT_LOCKOUT"
        } else if peak.max(raw) >= n(&settings["safeKillThreshold"]) {
            "HIGH_PROB"
        } else if raw >= 0.16 && raw - min >= n(&settings["probTrendBlockDelta"]) {
            "RISING_PROB"
        } else if imminent {
            "IMMINENT_CONTACT"
        } else {
            ""
        };
        (block.into(), combat, closest, remaining)
    }

    fn score(&mut self, z: &V, frame: &V, ps: &[V], t: i64) -> V {
        let id = s(&z["id"]);
        let tr = &z["trigger"];
        let kind = s(&tr["type"]);
        let mut res = matches(tr, ps, frame);
        let count = self.counts.get(id).copied().unwrap_or(0);
        let cap = int(&tr["maxTriggersPerRound"]);
        let capped = cap > 0 && count >= cap;
        let exit_margin =
            if tr["movementMode"] == "trajectory" && arr(&tr["movementPath"]).len() >= 2 {
                n(&tr["pathCorridorRadius"]) * 0.25
            } else {
                n(&tr["radius"]) * 0.15
            };
        let locked = self.locked.entry(id.into()).or_default();
        locked.retain(|sid| {
            ps.iter()
                .any(|p| s(&p["steamid"]) == sid && distance(p, tr, false).0 <= exit_margin)
        });
        let dwell = tr["requireReentry"] != false
            && !matches!(kind, "round_freeze_start" | "zone_empty" | "match_pause")
            && !locked.is_empty()
            && arr(&res["targetSteamIds"])
                .iter()
                .all(|p| locked.contains(s(p)));
        let elapsed = n(&frame["elapsedSec"]);
        let delta = (n(&tr["roundTimeMinSec"]) - elapsed)
            .max(elapsed - n(&tr["roundTimeMaxSec"]))
            .max(0.);
        let floor = n(&tr["minTimeWeightFactor"]);
        let decay =
            floor + (1. - floor) * 0.5_f64.powf(delta / n(&tr["timeDecayHalfLifeSec"]).max(1.));
        let (delta, decay) = if kind == "match_pause" {
            (0., 1.)
        } else {
            ((delta * 10.).round() / 10., (decay * 1e4).round() / 1e4)
        };
        let weight = (n(&z["weight"]) * decay * 100.).round() / 100.;
        let boost = if kind == "zone_empty" { 2.5 } else { 1. };
        let shots = arr(&z["cameras"])
            .iter()
            .filter(|c| c["enabled"] != false && arr(&c["waypoints"]).len() >= 2)
            .count();
        res = merge(
            res,
            &json!({"id":id,"name":z["name"],"map":z["map"],"team":tr["team"],"movementMode":tr["movementMode"],"triggerType":kind,"minCTPlayers":tr["minCTPlayers"],"minTPlayers":tr["minTPlayers"],"emptyBoost":boost,"dwellLocked":dwell,"roundCapReached":capped,"triggersThisRound":count,"maxTriggersPerRound":cap,"baseWeight":z["weight"],"timeDistanceSec":delta,"timeFactor":decay,"effectiveWeight":weight,"roundTimeMinSec":tr["roundTimeMinSec"],"roundTimeMaxSec":tr["roundTimeMaxSec"],"cameraCount":shots}),
        );
        self.refresh(&mut res, t);
        res
    }
    fn refresh(&self, z: &mut V, t: i64) {
        let id = s(&z["id"]).to_owned();
        let remaining = self.cool.get(&id).copied().unwrap_or_default() - t;
        z["isPlaying"] = json!(self.active["id"] == id);
        z["onCooldown"] = json!(remaining > 0);
        z["cooldownRemainingSec"] = json!(seconds(remaining));
        *z = merge(z.take(), &self.suppressed(&id, t));
    }
    fn stop_reason(
        &mut self,
        z: Option<&V>,
        ps: &[V],
        f: &V,
        t: i64,
        enabled: bool,
        combat: bool,
        pause_enabled: bool,
    ) -> Option<(&'static str, &'static str)> {
        if self.active["isManual"] == true {
            return None;
        }
        if !enabled {
            return Some(("disabled_stop", "自动运镜开关已关闭"));
        }
        let paused = f["isPaused"] == true;
        if self.active["isMatchPause"] == true {
            return (!paused || !pause_enabled).then_some(("pause_end_stop", "比赛暂停已结束"));
        }
        if self.active["isCombatThirdPerson"] == true {
            let tr = &z?["trigger"];
            let victim = &f["recentKill"]["victimSteamId"];
            let mut missing = false;
            let mut died = false;
            for side in ["CT", "T"] {
                if !ps.iter().any(|p| {
                    p["team"] == side
                        && p["steamid"] != *victim
                        && (distance(p, tr, false).0 <= 0. || distance(p, tr, true).0 <= 0.)
                }) {
                    missing = true;
                    died |= arr(&f["players"]).iter().any(|p| {
                        p["team"] == side
                            && arr(&self.active["targetSteamIds"]).contains(&p["steamid"])
                            && (p["steamid"] == *victim
                                || p["alive"] == false
                                || n(&p["health"]) <= 0.)
                    })
                }
            }
            if died && self.death == 0 {
                self.death = t
            }
            if self.death > 0 {
                self.active["combat3pDeathRemainingMs"] = json!((1000 - (t - self.death)).max(0));
                if t - self.death >= 1000 {
                    return Some(("combat3p_stop", "交火一方阵亡满 1 秒"));
                }
            } else if missing {
                return Some(("combat3p_stop", "交火双方已离开判定点位"));
            }
        } else if !paused && combat {
            return Some(("interrupt", "实时交火打断"));
        } else if !paused && self.active["stopOnPlayerExit"] == true && f["roundPhase"] == "live" {
            let tr = &z?["trigger"];
            let inside = |future| {
                ps.iter()
                    .any(|p| team(p, tr) && distance(p, tr, future).0 <= 0.)
            };
            let cur = inside(false);
            if cur {
                self.active["hasSeenPlayerInside"] = json!(true)
            }
            if if tr["type"] == "zone_empty" {
                cur
            } else {
                !cur && (self.active["hasSeenPlayerInside"] == true || !inside(true))
            } {
                return Some(("zone_exit_stop", "选手离开判定区域"));
            }
        }
        None
    }
    pub fn evaluate(
        &mut self,
        f: &V,
        kill: &V,
        zones: &[V],
        cfg: &V,
        t: i64,
        suppressed: bool,
        h: &V,
    ) -> V {
        let enabled = cfg["enabled"] == true && !suppressed;
        let paused = f["isPaused"] == true;
        let pause_enabled = cfg["enablePauseCinematics"] != false;
        let phase = s(&f["roundPhase"]);
        let key = format!(
            "{}:{}",
            s(&f["map"]),
            f.get("roundEpoch").unwrap_or(&f["round"])
        );
        if key != self.key || self.phase == "over" && phase == "freezetime" {
            self.key = key;
            self.spawn = false;
            self.queue.clear();
            self.counts.clear();
            self.locked.clear();
            self.supp.clear();
            if phase == "freezetime" {
                self.last_combat = 0;
                self.spikes = 0;
                self.history.clear()
            }
        }
        self.phase = phase.into();
        if phase == "over" {
            self.awaiting = true;
            self.spawn = false
        }
        if phase == "live" && n(&f["elapsedSec"]) > 2. {
            self.awaiting = false
        }
        let players = arr(&f["players"])
            .iter()
            .filter(|p| p["alive"] != false && n(&p["health"]) > 0.)
            .collect::<Vec<_>>();
        let ps = players
            .iter()
            .map(|p| position(p, n(&cfg["defaultLookaheadSec"])))
            .collect::<Vec<_>>();
        let (reason, combat, dist, lock) = self.risk(f, kill, t, cfg, &players);
        let safe = reason.is_empty();
        let mut scores = vec![];
        let mut candidates = vec![];
        let mut diagnostics = vec![];
        for z in zones
            .iter()
            .filter(|z| z["map"] == f["map"] && z["enabled"] != false)
        {
            let mut res = self.score(z, f, &ps, t);
            if !pause_enabled && res["triggerType"] == "match_pause" {
                res["conditionMet"] = json!(false);
                res["readiness"] = json!(0)
            }
            let kind = s(&res["triggerType"]);
            if ![
                "isPlaying",
                "onCooldown",
                "dwellLocked",
                "roundCapReached",
                "suppressedBlocked",
            ]
            .iter()
            .any(|k| res[k] == true)
                && res["conditionMet"] == true
                && n(&res["effectiveWeight"]) > 0.01
                && int(&res["cameraCount"]) > 0
            {
                let selection = n(&res["effectiveWeight"])
                    * (0.5 + 0.15 * n(&z["priority"]))
                    * (1. + 0.1 * (n(&res["matchedCount"]) - n(&res["required"])).max(0.))
                    * n(&res["emptyBoost"])
                    * n(&res["suppressedProbFactor"]);
                candidates.push(json!({"source":if kind=="match_pause"{"pause_auto"}else{"auto_zone"},"zoneId":z["id"],"zoneName":z["name"],"type":kind,"priority":z["priority"],"effectiveWeight":selection,"reason":format!("{} · {} 人命中",s(&z["name"]),int(&res["matchedCount"])),"pauseType":f["pauseType"],"handoffMode":cfg["defaultChainHandoff"],"queuedAt":t,"matchedNames":res["matchedNames"],"targetSteamIds":res["targetSteamIds"]}));
            }
            scores.push(res);
        }
        let active_zone = zones.iter().find(|z| z["id"] == self.active["zoneId"]);
        let mut event = V::Null;
        let mut handoff = None;
        if !self.active.is_null() {
            pose(&mut self.active, &players, t, h);
            let is_pause = self.active["isMatchPause"] == true;
            let mut stop = self.stop_reason(active_zone, &ps, f, t, enabled, combat, pause_enabled);
            if stop.is_none() && self.active["isCombatThirdPerson"] != true {
                let progress = n(&self.active["progress"]);
                let depth = int(&cfg["maxChainDepth"]);
                let can_chain = enabled
                    && safe
                    && self.active["isManual"] != true
                    && (depth == 0 || int(&self.active["chainDepth"]) < depth);
                self.queue.clear();
                if is_pause && enabled && paused {
                    self.queue.extend(
                        candidates
                            .iter()
                            .filter(|c| c["type"] == "match_pause")
                            .cloned(),
                    )
                } else if can_chain
                    && cfg["dynamicChainEnabled"] != false
                    && (!paused || !pause_enabled)
                {
                    if let Some(src) = active_zone {
                        for rule in arr(&src["chainRules"])
                            .iter()
                            .filter(|r| r["enabled"] != false && n(&r["minProgress"]) <= progress)
                        {
                            let Some(target) = zones
                                .iter()
                                .find(|z| z["id"] == rule["targetZoneId"] && z["map"] == f["map"])
                            else {
                                continue;
                            };
                            if arr(&self.active["chainHistory"]).contains(&target["id"]) {
                                continue;
                            }
                            let target_id = s(&target["id"]);
                            let mut entry = candidates
                                .iter()
                                .find(|c| c["zoneId"] == target_id)
                                .cloned()
                                .unwrap_or_default();
                            if rule["conditionMode"] != "target_trigger"
                                || target["enabled"] == false
                            {
                                if self.cool.get(target_id).is_some_and(|t0| *t0 > t)
                                    || self.suppressed(target_id, t)["suppressedBlocked"] == true
                                {
                                    continue;
                                }
                                let mut tr = target["trigger"].clone();
                                if rule["conditionMode"] != "target_trigger" {
                                    let base = tr.clone();
                                    tr = merge(tr, rule);
                                    tr["type"] = json!(if rule["conditionMode"] == "zone_empty" {
                                        "zone_empty"
                                    } else {
                                        "zone_entry"
                                    });
                                    tr["movementMode"] = rule["conditionMode"].clone();
                                    if !tr["center"].is_array() {
                                        tr["center"] = base["center"].clone()
                                    }
                                    if s(&tr["team"]).is_empty() {
                                        tr["team"] = base["team"].clone()
                                    }
                                }
                                let res = matches(&tr, &ps, f);
                                if res["conditionMet"] != true {
                                    continue;
                                }
                                entry = merge(
                                    json!({"zoneId":target_id,"zoneName":target["name"],"queuedAt":t}),
                                    &res,
                                );
                            }
                            if entry.is_null() {
                                continue;
                            }
                            self.queue.push(merge(entry,&json!({"source":"chain_rule","ruleId":rule["id"],"ruleName":rule["name"],"cameraId":rule["targetCameraId"],"handoffMode":rule["handoffMode"],"priority":rule["priority"],"effectiveWeight":rule["weight"],"reason":rule["name"]})))
                        }
                    }
                    if cfg["autoQueueAnyMatchingZone"] == true
                        && progress >= n(&cfg["minChainProgress"])
                    {
                        for c in &candidates {
                            if !arr(&self.active["chainHistory"]).contains(&c["zoneId"])
                                && !self.queue.iter().any(|q| q["zoneId"] == c["zoneId"])
                            {
                                self.queue.push(c.clone())
                            }
                        }
                    }
                }
                let complete = t >= int(&self.active["endsAt"]);
                self.queue.sort_by(|a, b| {
                    n(&b["priority"])
                        .total_cmp(&n(&a["priority"]))
                        .then_with(|| n(&b["effectiveWeight"]).total_cmp(&n(&a["effectiveWeight"])))
                });
                if let Some(next) = self
                    .queue
                    .iter()
                    .find(|q| complete || q["handoffMode"] == "immediate")
                {
                    handoff = Some(merge(
                        next.clone(),
                        &json!({"chainHistory":if is_pause{json!([])}else{self.active["chainHistory"].clone()},"chainFromZoneId":self.active["zoneId"]}),
                    ));
                    stop = Some(("complete", "连续运镜衔接"));
                } else if complete {
                    stop = Some(("complete", "预设轨迹飞行完毕"))
                }
            }
            if let Some((ty, why)) = stop {
                let previous = self.global;
                let old = self.finish(why, t);
                if handoff.is_some() {
                    self.global = previous
                }
                event = json!({"type":ty,"playback":old})
            }
        }
        let chained = handoff.is_some();
        if self.active.is_null() && enabled && event.is_null() {
            let mut pool = candidates
                .iter()
                .filter(|c| {
                    if paused {
                        return pause_enabled
                            && c["type"] == "match_pause"
                            && (!self.last_pause || t >= self.global);
                    }
                    c["type"] == "combat_third_person"
                        || safe && t >= self.global && c["type"] != "match_pause"
                })
                .collect::<Vec<_>>();
            if pool.iter().any(|p| p["type"] == "combat_third_person") {
                pool.retain(|p| p["type"] == "combat_third_person")
            } else if !self.spawn
                && phase == "freezetime"
                && cfg["preferSpawnSlowmoAfterRoundEnd"] != false
                && pool.iter().any(|p| p["type"] == "round_freeze_start")
            {
                pool.retain(|p| p["type"] == "round_freeze_start")
            }
            handoff = weighted(&pool, |c| n(&c["effectiveWeight"])).cloned()
        }
        if let Some(candidate) = handoff {
            if let Some(zone) = zones.iter().find(|z| z["id"] == candidate["zoneId"]) {
                if self.start(zone, cfg, t, false, &candidate).is_some() {
                    if zone["trigger"]["type"] == "round_freeze_start" {
                        self.spawn = true;
                        self.awaiting = false
                    }
                    pose(&mut self.active, &players, t, h);
                    event = json!({"type":if chained{"chain_start"}else{"start"},"playback":self.active})
                }
            }
        }
        for z in &mut scores {
            self.refresh(z, t)
        }
        for z in zones.iter().filter(|z| z["map"] == f["map"]) {
            for r in arr(&z["chainRules"]) {
                let target = scores
                    .iter()
                    .find(|zs| zs["id"] == r["targetZoneId"])
                    .unwrap_or(&V::Null);
                let playing = self.active["zoneId"] == z["id"];
                let eligible = candidates.iter().any(|c| c["zoneId"] == r["targetZoneId"]);
                diagnostics.push(json!({"ruleId":r["id"],"ruleName":r["name"],"conditionMode":r["conditionMode"],"sourceZoneId":z["id"],"sourcePlaying":playing,"targetZoneId":r["targetZoneId"],"targetZoneName":s(&target["name"]),"targetStandaloneDisabled":target.is_null(),"enabled":r["enabled"],"handoffMode":r["handoffMode"],"minProgress":r["minProgress"],"progressOk":playing&&n(&self.active["progress"])>=n(&r["minProgress"]),"targetReady":eligible,"targetBlockReason":if eligible{V::Null}else{json!("触发条件未满足或点位冷却中")},"matchedCount":int(&target["matchedCount"]),"occupantCount":int(&target["occupantCount"]),"matchedNames":arr(&target["matchedNames"]),"required":int(&target["required"]),"conditionMet":target["conditionMet"]==true,"queued":self.queue.iter().any(|c|c["ruleId"]==r["id"])}))
            }
        }
        json!({"enabled":enabled,"activePlayback":self.active,"event":event,"dynamicQueue":self.queue,"chainDiagnostics":diagnostics,"predictedPositions":ps,"zoneScores":scores,"combatSafe":safe,"combatLocked":!safe,"combatLockRemainingSec":seconds(lock),"onGlobalCooldown":self.global>t,"globalCooldownRemainingSec":seconds(self.global-t),"blockReason":if safe{V::Null}else{json!(reason)},"minEnemyDist":dist.round(),"awaitingRoundStartSpawn":self.awaiting,"isPaused":paused,"pauseType":f["pauseType"],"pauseEndsIn":f["pauseEndsIn"],"logs":self.logs})
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    const TIME: i64 = 1800000000000;
    fn frame(z: &V) -> V {
        let tr = &z["trigger"];
        let mut x = n(&tr["center"][0]);
        let mut y = n(&tr["center"][1]);
        let height = n(&tr["center"][2]);
        let mut angle = n(&tr["headingDeg"]).to_radians();
        let mut speed = n(&tr["minSpeed"]) + 35.;
        if tr["movementMode"] == "trajectory" {
            let a = &tr["movementPath"][0];
            let b = &tr["movementPath"][1];
            x = (n(&a[0]) + n(&b[0])) * 0.5;
            y = (n(&a[1]) + n(&b[1])) * 0.5;
            angle = (n(&b[1]) - n(&a[1])).atan2(n(&b[0]) - n(&a[0]))
        } else if tr["movementMode"] != "directional" {
            speed = 0.
        }
        let players=(0..int(&tr["minPlayers"])).map(|i|json!({"name":format!("actor{i}"),"steamid":(i+1).to_string(),"alive":true,"health":100,"team":if tr["team"]=="ANY"{"T"}else{s(&tr["team"])},"x":x+i as f64,"y":y,"z":height,"vx":angle.cos()*speed,"vy":angle.sin()*speed,"vz":0})).collect::<Vec<_>>();
        json!({"map":z["map"],"round":1,"roundPhase":"live","isPaused":tr["type"]=="match_pause","bombPlanted":tr["type"]=="bomb_planted","players":players,"elapsedSec":((n(&tr["roundTimeMinSec"])+n(&tr["roundTimeMaxSec"]))/2.).round()})
    }
    #[test]
    fn campacks() {
        let library = read_json(&resources().join("data/cinematics.json"));
        let zones = arr(&library["cinematics"]);
        assert_eq!(zones.len(), 74);
        assert_eq!(
            zones
                .iter()
                .map(|z| arr(&z["cameras"]).len())
                .sum::<usize>(),
            77
        );
        let cfg = merge(library["settings"].clone(), &json!({"enabled":true}));
        assert_eq!(library["settings"], DEFAULTS["settings"]);
        let mut links = 0;
        let mut suppressed = 0;
        let mut count = 0;
        for z in zones {
            let normalized = normalize(z);
            assert!(normalized == *z, "{} normalized differently", z["id"]);
            if z["source"] != "mulnx-campacks" {
                continue;
            }
            count += 1;
            let eval = |c: &mut Cinema, f: &V, t: i64| {
                c.evaluate(
                    f,
                    &V::Null,
                    std::slice::from_ref(z),
                    &cfg,
                    t,
                    false,
                    &V::Null,
                )["event"]
                    .clone()
            };
            let mut c = Cinema::default();
            let f = frame(z);
            let first = eval(&mut c, &f, TIME);
            assert_eq!(first["type"], "start", "{}", z["id"]);
            let mut bad = f.clone();
            bad["map"] = json!("de_wrong");
            assert!(eval(&mut Cinema::default(), &bad, TIME).is_null());
            if z["trigger"]["type"] == "match_pause" {
                let bad = merge(f.clone(), &json!({"isPaused":false}));
                assert_eq!(eval(&mut c, &bad, TIME + 1000)["type"], "pause_end_stop");
                continue;
            }
            assert!(Cinema::default().evaluate(
                &f,
                &json!({"maxKillProb":1}),
                std::slice::from_ref(z),
                &cfg,
                TIME,
                false,
                &V::Null
            )["event"]
                .is_null());
            let mut bad = f.clone();
            bad["players"].as_array_mut().unwrap().pop();
            assert!(eval(&mut Cinema::default(), &bad, TIME).is_null());
            let mut bad = f.clone();
            for p in bad["players"].as_array_mut().unwrap() {
                p["x"] = json!(n(&p["x"]) + 3750.)
            }
            assert!(
                eval(&mut Cinema::default(), &bad, TIME).is_null(),
                "{}",
                z["id"]
            );
            if z["cameras"][0]["stopOnPlayerExit"] == true {
                let mut c = Cinema::default();
                eval(&mut c, &f, TIME);
                assert_eq!(eval(&mut c, &bad, TIME + 80)["type"], "zone_exit_stop");
            }
            for rule in arr(&z["chainRules"]) {
                let target = zones
                    .iter()
                    .find(|p| p["id"] == rule["targetZoneId"])
                    .unwrap();
                let pair = [z.clone(), target.clone()];
                let mut c = Cinema::default();
                eval(&mut c, &f, TIME);
                let threshold = TIME as f64
                    + n(&rule["minProgress"]) * n(&first["playback"]["durationSec"]) * 1000.;
                let next = frame(target);
                for (df, offset) in [
                    (next.clone(), -90.),
                    (merge(next.clone(), &json!({"players":[]})), 20.),
                ] {
                    let v = c.evaluate(
                        &df,
                        &V::Null,
                        &pair,
                        &cfg,
                        (threshold + offset).ceil() as i64,
                        false,
                        &V::Null,
                    );
                    assert!(
                        v["event"].is_null(),
                        "{} premovement {} {}",
                        z["id"],
                        offset,
                        v["event"]["type"]
                    )
                }
                let v = c.evaluate(
                    &next,
                    &V::Null,
                    &pair,
                    &cfg,
                    (threshold + 150.).ceil() as i64,
                    false,
                    &V::Null,
                );
                assert_eq!(
                    v["event"]["type"], "chain_start",
                    "{} -> {}",
                    z["id"], target["id"]
                );
                assert_eq!(v["event"]["playback"]["cameraId"], rule["targetCameraId"]);
                links += 1
            }
            c.finish("test", TIME + 300);
            for r in arr(&z["suppressionRules"]) {
                for id in arr(&r["targetZoneIds"]) {
                    let expiry = TIME + 300 + int(&r["durationSec"]) * 1000;
                    assert_eq!(c.suppressed(s(id), expiry - 1)["suppressedBlocked"], true);
                    assert_eq!(c.suppressed(s(id), expiry + 1)["suppressedBlocked"], false);
                    suppressed += 1
                }
            }
        }
        assert_eq!(count, 62);
        assert_eq!(links, 43);
        assert_eq!(suppressed, 177);
    }
}
