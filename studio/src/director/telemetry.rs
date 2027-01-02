use super::*;
#[derive(Default)]
pub(super) struct Live {
    gsi: Vec<V>,
    hlae: Vec<V>,
    gsi_at: i64,
    hlae_at: i64,
    phase_at: i64,
    hphase_at: i64,
    last_change: i64,
    last_start: i64,
    last_pause: i64,
    live_at: i64,
    metadata: V,
    hphase: String,
    planted: bool,
    kill: V,
    hurt: V,
    fires: Vec<V>,
}
fn vector(v: &V, default: &str) -> [f64; 3] {
    let mut result = [0.; 3];
    for (i, d) in v.as_str().unwrap_or(default).split(',').take(3).enumerate() {
        result[i] = d.trim().parse().unwrap_or(0.)
    }
    result
}
fn motion(p: &mut V, prev: &[V], dt: i64) {
    let old = prev.iter().find(|v| v["steamid"] == p["steamid"]);
    for (k, v) in [
        ("x", "vx"),
        ("y", "vy"),
        ("z", "vz"),
        ("pitch", "angVelPitch"),
        ("yaw", "angVelYaw"),
    ] {
        let speed = old
            .map(|o| {
                let diff = n(&p[k]) - n(&o[k]);
                let speed =
                    if k == "yaw" { wrap(diff) } else { diff } / (dt as f64 / 1000.).max(0.05);
                if k == "pitch" || k == "yaw" {
                    (n(&o[v]) + speed) * 0.5
                } else {
                    speed
                }
            })
            .unwrap_or(0.);
        p[v] = json!(speed)
    }
}
impl Live {
    pub(super) fn mode_reset(&mut self) {
        self.clear_events();
        self.init();
        self.pause("", V::Null, 0);
        for p in &mut self.gsi {
            p["_ammo"] = V::Null
        }
    }
    pub fn clear_events(&mut self) {
        self.kill = V::Null;
        self.hurt = V::Null;
        self.fires.clear()
    }
    pub fn fresh(&self, t: i64) -> bool {
        let stamp = self.gsi_at.max(self.hlae_at);
        stamp > 0 && t - stamp < 15000
    }
    pub fn map(&self) -> &str {
        self.metadata["map"].as_str().unwrap_or("de_dust2")
    }
    fn init(&mut self) {
        if self.metadata.is_null() {
            self.metadata = json!({"map":"de_dust2","round":1,"roundEpoch":0,"score":{"CT":0,"T":0},"bombPlanted":false,"roundPhase":"live","isPaused":false,"pauseType":"","pauseEndsIn":null,"elapsedSec":0,"scenario":"standby","killFeed":[]})
        }
    }
    pub fn standby(&self) -> V {
        json!({"source":"standby","scenario":"standby","map":self.map(),"round":0,"roundEpoch":int(&self.metadata["roundEpoch"]),"score":{"CT":0,"T":0},"bombPlanted":false,"roundPhase":"live","isFreezePeriod":false,"isRoundOver":false,"isPaused":false,"pauseType":"","pauseEndsIn":null,"elapsedSec":0,"players":[],"killFeed":[]})
    }
    pub fn frame(&mut self, t: i64) -> V {
        let h = t - self.hlae_at < 3000 && !self.hlae.is_empty();
        if !h && (self.gsi_at == 0 || t - self.gsi_at >= 15000) {
            return self.standby();
        }
        let mut frame = self.metadata.clone();
        frame["source"] = json!(if h { "hlae" } else { "gsi" });
        frame["players"] = V::Array(if h {
            self.hlae.clone()
        } else {
            self.gsi.clone()
        });
        for p in frame["players"].as_array_mut().unwrap() {
            p.as_object_mut().unwrap().remove("_ammo");
        }
        if self.hphase_at > 0
            && (self.hphase_at >= self.phase_at
                || t - self.hphase_at < 2500
                    && self.hphase == "live"
                    && frame["roundPhase"] == "freezetime")
        {
            frame["roundPhase"] = json!(self.hphase)
        }
        frame["isFreezePeriod"] = json!(frame["roundPhase"] == "freezetime");
        frame["isRoundOver"] = json!(frame["roundPhase"] == "over");
        frame["bombPlanted"] = json!(self.planted || frame["bombPlanted"] == true);
        if h && self.live_at > 0 {
            frame["elapsedSec"] = json!(((t - self.live_at) as f64 / 100.).round() / 10.)
        }
        frame["recentKill"] = self.kill.take();
        frame["recentHurt"] = self.hurt.take();
        frame["recentFires"] = V::Array(std::mem::take(&mut self.fires));
        frame
    }
    fn fire(&mut self, id: &str, weapon: &str, t: i64, source: &str) {
        if id.is_empty() || weapon.is_empty() || !model::gun(weapon, "") {
            return;
        }
        if self.fires.len() >= 20 {
            self.fires.remove(0);
        }
        self.fires
            .push(json!({"shooterSteamId":id,"weapon":weapon,"at":t,"source":source}))
    }
    pub fn telemetry(&mut self, v: &V, t: i64) {
        self.init();
        let mut players = vec![];
        for src in arr(&v["players"]).iter().filter(|p| p.is_object()).take(64) {
            let extra = self
                .gsi
                .iter()
                .find(|p| p["steamid"] == src["steamid"])
                .unwrap_or(&V::Null);
            let mut p = json!({"slot":src["slot"],"steamid":src["steamid"],"name":src["name"],"team":src["team"].as_str().unwrap_or(if src["teamNum"]==3{"CT"}else{"T"}),"alive":n(&src["health"])>0.,"health":n(&src["health"]),"armor":num(&extra["armor"],100.),"scoped":false,"flash":n(&extra["flash"])});
            for key in ["x", "y", "z", "pitch", "yaw"] {
                p[key] = json!(n(&src[key]))
            }
            for k in ["weapon", "weaponType"] {
                p[k] = json!(if s(&src[k]).is_empty() {
                    s(&extra[k])
                } else {
                    s(&src[k])
                })
            }
            motion(&mut p, &self.hlae, t - self.hlae_at);
            players.push(p);
        }
        if !players.is_empty() {
            self.hlae = players
        }
        self.hlae_at = t
    }
    pub fn event(&mut self, ev: &V, t: i64) {
        self.init();
        let kind = s(&ev["name"]);
        let a = s(&ev["attackerSteamId"]);
        let b = s(&ev["victimSteamId"]);
        let roster = if self.hlae.is_empty() {
            &self.gsi
        } else {
            &self.hlae
        };
        let team = |id: &str| {
            roster
                .iter()
                .find(|p| p["steamid"] == id)
                .map(|p| s(&p["team"]))
        };
        let enemy = !a.is_empty() && a != b && (team(a).is_none() || team(a) != team(b));
        let w = s(&ev["weapon"]);
        match kind {
            "player_death" if enemy => self.kill = ev.clone(),
            "player_hurt" if enemy => {
                let utility = |w: &str| model::utility(w, "").is_some() || w.contains("inferno");
                if ["flash", "smoke", "decoy"].iter().any(|n| w.contains(n))
                    || n(&ev["dmgHealth"]) < if utility(w) { 25. } else { 8. }
                {
                    return;
                }
                let prior = utility(s(&self.hurt["weapon"]));
                if self.hurt.is_null()
                    || prior && !utility(w)
                    || prior == utility(w) && n(&ev["dmgHealth"]) > n(&self.hurt["dmgHealth"])
                {
                    self.hurt = ev.clone()
                }
            }
            "weapon_fire" => self.fire(
                ev["shooterSteamId"]
                    .as_str()
                    .or(ev["victimSteamId"].as_str())
                    .unwrap_or(a),
                w,
                t,
                "hlae_fire",
            ),
            "bomb_planted" => self.planted = true,
            "bomb_defused" | "bomb_exploded" => {
                self.planted = false;
                self.live_at = t
            }
            "round_start" | "round_end" | "round_freeze_end" => {
                self.hphase_at = t;
                self.hphase = match kind {
                    "round_start" => "freezetime",
                    "round_end" => "over",
                    _ => "live",
                }
                .into();
                if kind == "round_start" {
                    self.planted = false;
                    self.clear_events();
                    if t - self.last_change > 3000 && t - self.last_start > 3000 {
                        self.metadata["roundEpoch"] = json!(int(&self.metadata["roundEpoch"]) + 1)
                    }
                    self.last_start = t;
                    self.live_at = 0;
                    self.metadata["elapsedSec"] = json!(0);
                } else if kind == "round_freeze_end" {
                    self.live_at = t;
                    if t - self.last_pause > 200 {
                        self.pause("", V::Null, t)
                    }
                }
            }
            _ => (),
        }
    }
    fn pause(&mut self, p: &str, end: V, t: i64) {
        self.metadata["isPaused"] = json!(!p.is_empty());
        self.metadata["pauseType"] = json!(p);
        self.metadata["pauseEndsIn"] = end;
        self.last_pause = t;
    }
    fn gsi(&mut self, v: &V, phase: &V, t: i64) -> V {
        self.init();
        let map = &v["map"];
        let m = &mut self.metadata;
        if !s(&map["name"]).is_empty() && m["map"] != map["name"] {
            m["map"] = map["name"].clone();
            m["roundEpoch"] = json!(int(&m["roundEpoch"]) + 1);
            self.last_change = t
        }
        if let Some(r) = map["round"].as_u64().filter(|r| *r < 1000000) {
            if m["round"] != r + 1 {
                m["round"] = json!(r + 1);
                if t - self.last_start > 3000 {
                    m["roundEpoch"] = json!(int(&m["roundEpoch"]) + 1)
                }
                self.last_change = t
            }
        }
        if map["team_ct"].is_object() && map["team_t"].is_object() {
            m["score"] =
                json!({"CT":int(&map["team_ct"]["score"]),"T":int(&map["team_t"]["score"])})
        }
        let rp = s(&v["round"]["phase"]);
        m["bombPlanted"] = json!(v["round"]["bomb"] == "planted");
        if !rp.is_empty()
            && (rp != m["roundPhase"] || self.phase_at == 0)
            && !(rp == "freezetime" && self.hphase == "live" && t - self.hphase_at < 2500)
        {
            self.phase_at = t;
            m["roundPhase"] = json!(rp);
            self.live_at = if rp == "live" { t } else { 0 };
            m["elapsedSec"] = json!(0)
        }
        let cd = &v["phase_countdowns"];
        let cp = s(&cd["phase"]);
        let left = &cd["phase_ends_in"];
        if cp == "live" && !left.is_null() {
            m["elapsedSec"] = json!(((115. - n(left)).max(0.) * 10.).round() / 10.)
        } else if self.live_at > 0 {
            m["elapsedSec"] = json!(((t - self.live_at) as f64 / 100.).round() / 10.)
        }
        let phases = if s(phase).is_empty() {
            [cp, rp, s(&map["phase"])]
        } else {
            [s(phase), "", ""]
        };
        if let Some(p) = phases
            .into_iter()
            .find(|p| p.contains("pause") || p.contains("timeout"))
        {
            self.pause(
                p,
                if left.is_null() {
                    V::Null
                } else {
                    json!((n(left) * 10.).round() / 10.)
                },
                t,
            )
        } else if matches!(
            cp,
            "live" | "over" | "freezetime" | "warmup" | "defuse" | "bomb" | "intermission"
        ) || cp.is_empty() && matches!(rp, "live" | "over")
        {
            self.pause("", V::Null, t)
        }
        let mut slots = vec![V::Null; 10];
        if let Some(players) = v["allplayers"].as_object() {
            let mut list = vec![];
            for (i, (id, src)) in players.iter().take(64).enumerate() {
                if let Some(slot) = src["observer_slot"].as_u64().filter(|i| *i < 10) {
                    if matches!(s(&src["team"]), "CT" | "T")
                        && id.len() == 17
                        && id.starts_with("7656119")
                        && id.bytes().all(|c| c.is_ascii_digit())
                    {
                        slots[slot as usize] = json!(id)
                    }
                }
                let [x, y, z] = vector(&src["position"], "0,0,0");
                let [a, b, c] = vector(&src["forward"], "1,0,0");
                let w = src["weapons"]
                    .as_object()
                    .and_then(|m| m.values().find(|w| w["state"] == "active"))
                    .unwrap_or(&V::Null);
                let state = &src["state"];
                let mut p = json!({"steamid":id,"slot":src["observer_slot"].as_u64().unwrap_or(i as u64+1),"name":src["name"].as_str().unwrap_or(&format!("Player_{}",i+1)),"team":if src["team"]=="CT"{"CT"}else{"T"},"alive":n(&state["health"])>0.,"health":int(&state["health"]),"armor":int(&state["armor"]),"flash":n(&state["flashed"])/85.,"scoped":false,"x":x,"y":y,"z":z,"yaw":b.atan2(a).to_degrees(),"pitch":-c.clamp(-1.,1.).asin().to_degrees(),"weapon":s(&w["name"]),"weaponType":s(&w["type"]),"_ammo":w["ammo_clip"]});
                motion(&mut p, &self.gsi, t - self.gsi_at);
                if w["ammo_clip"].is_number()
                    && self.gsi.iter().any(|o| {
                        o["steamid"] == id.as_str()
                            && o["weapon"] == w["name"]
                            && o["_ammo"].is_number()
                            && (1.0..=10.0).contains(&(n(&o["_ammo"]) - n(&w["ammo_clip"])))
                    })
                {
                    self.fire(id, s(&w["name"]), t, "gsi_ammo")
                }
                list.push(p)
            }
            self.gsi = list;
        }
        self.gsi_at = t;
        V::Array(slots)
    }
}
impl Director {
    pub fn ingest(&mut self, gsi: &V, phase: &V, time: i64) {
        let map = self.live.map().to_owned();
        let was = self.live.fresh(time);
        let paused = self.live.metadata["pauseType"].clone();
        let slots = self.live.gsi(gsi, phase, time);
        if !was || map != self.live.map() {
            self.recorder = None
        }
        if gsi["allplayers"].is_object() && (slots != self.slots || time - self.slots_at >= 1500) {
            self.slots = slots.clone();
            self.slots_at = time;
            self.send("observer_slots", slots);
        }
        if self.live.metadata["pauseType"] != paused
            && (!s(&paused).is_empty() || !s(&self.live.metadata["pauseType"]).is_empty())
        {
            self.evaluate(time, false)
        }
    }
}
