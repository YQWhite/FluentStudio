use super::*;
#[derive(Default)]
pub(super) struct Bomb {
    source: String,
    map: String,
    round: i64,
    phase: String,
    signature: String,
    stale: String,
    grounded: bool,
    inventory: String,
    cleared: bool,
    end: f64,
    total: f64,
    remaining: Option<f64>,
}
fn position(p: &V) -> Option<[f64; 3]> {
    Some([p[0].as_f64()?, p[1].as_f64()?, p[2].as_f64()?])
}
fn distance(a: [f64; 3], b: [f64; 3]) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1]).hypot(a[2] - b[2])
}
impl Bomb {
    pub(super) fn apply(&mut self, f: &mut V) {
        let provider = s(&f["providerId"]);
        if !provider.is_empty() && !self.source.is_empty() && provider != self.source {
            *self = Self::default()
        }
        if !provider.is_empty() {
            self.source = provider.into()
        }
        let p = s(&f["phase"]);
        let map = s(&f["map"]);
        let round = i(&f["round"]);
        let freeze = p == "freezetime" || f["roundState"] == "freezetime";
        let changed = map != self.map || round != self.round;
        let fresh = changed || (freeze && matches!(self.phase.as_str(), "waiting" | "warmup"));
        let b = &f["bomb"];
        let state = s(&b["state"]);
        let owner = s(&b["player"]);
        let resolved = matches!(state, "planted" | "defusing" | "defused" | "exploded");
        let ground = resolved || state == "dropped";
        let stamp = if b.is_null() {
            String::new()
        } else {
            json!([state, if ground { "" } else { owner }, b["position"]]).to_string()
        };
        let previous = map == self.map && stamp == self.signature;
        if fresh {
            self.signature.clear();
            self.stale.clear();
            self.grounded = false;
            self.inventory.clear();
            self.cleared = false
        }
        let players = list(&f["players"]);
        let mut holders = players.iter().filter(|pl| {
            n(&pl["hp"]) > 0.
                && list(&pl["weapons"]).iter().any(|w| {
                    matches!(
                        s(&w["name"]).to_ascii_lowercase().as_str(),
                        "c4" | "weapon_c4"
                    ) || s(&w["type"])
                        .split_whitespace()
                        .collect::<String>()
                        .eq_ignore_ascii_case("c4")
                })
        });
        let holder = holders.next().filter(|_| holders.next().is_none());
        let inventory = holder.map(|pl| s(&pl["id"])).unwrap_or("");
        let pos = position(&b["position"]);
        let attached = state == "dropped"
            && !inventory.is_empty()
            && inventory == owner
            && pos
                .zip(holder.and_then(|pl| position(&pl["position"])))
                .is_some_and(|(a, b)| {
                    (a[0] - b[0]).hypot(a[1] - b[1]) <= 2. && (a[2] - b[2] - 40.).abs() <= 2.
                });
        if !stamp.is_empty() && stamp != self.stale {
            self.stale.clear()
        }
        if freeze
            && !self.grounded
            && ground
            && (resolved || (!inventory.is_empty() && (pos.is_none() || (fresh && previous))))
        {
            self.stale = stamp.clone()
        }
        let stale = !stamp.is_empty() && stamp == self.stale;
        if ground && !stale && !attached {
            self.grounded = true;
            self.inventory = inventory.into();
            self.cleared |= inventory.is_empty()
        } else if attached || matches!(state, "carried" | "planting") {
            self.grounded = false;
            self.cleared = false
        }
        if self.grounded && inventory.is_empty() {
            self.cleared = true
        }
        let mut carrier = if f["roundState"] == "over"
            || matches!(p, "over" | "waiting" | "gameover" | "intermission")
            || (ground && !attached && !stale)
        {
            ""
        } else if matches!(state, "carried" | "planting")
            && !owner.is_empty()
            && players
                .iter()
                .any(|pl| pl["id"] == owner && n(&pl["hp"]) > 0.)
        {
            owner
        } else {
            inventory
        };
        if state.is_empty() && self.grounded {
            if !inventory.is_empty() && (self.cleared || inventory != self.inventory) {
                self.grounded = false
            } else {
                carrier = ""
            }
        }
        let id = (!carrier.is_empty()).then(|| carrier.to_owned());
        self.map = map.into();
        self.round = round;
        self.phase = p.into();
        if !stamp.is_empty() {
            self.signature = stamp
        }
        let inactive = matches!(p, "waiting" | "warmup" | "freezetime" | "gameover");
        let stamp = n(&f["clockAt"]);
        let paused = rules::paused(p);
        if changed || inactive {
            self.end = 0.;
            self.total = 40.;
            self.remaining = None
        }
        if b.is_null() {
            if paused && self.end > 0. {
                self.end = stamp + *self.remaining.get_or_insert((self.end - stamp).max(0.))
            } else if !paused {
                if let Some(left) = self.remaining.take() {
                    self.end = stamp + left
                }
            }
        } else {
            let deadline = n(&b["explosionEndsAt"]);
            let duration = n(&b["explosionDuration"]);
            let timer = n(&b["countdown"]);
            if inactive || f["roundState"] == "over" || !matches!(state, "planted" | "defusing") {
                self.end = 0.;
                self.total = 40.;
                self.remaining = None
            } else if paused {
                if deadline > 0. {
                    self.remaining = Some((deadline - stamp).max(0.));
                    if duration > 0. {
                        self.total = duration
                    }
                } else if state == "planted" && timer > 0. {
                    self.remaining = Some(timer * 1000.);
                    self.total = self.total.max(timer)
                } else if self.remaining.is_none() && self.end > 0. {
                    self.remaining = Some((self.end - stamp).max(0.))
                }
                self.end = self.remaining.map(|r| stamp + r).unwrap_or(0.)
            } else if let Some(left) = self.remaining.take() {
                self.end = if deadline > 0. {
                    deadline
                } else {
                    stamp + left
                };
                if duration > 0. {
                    self.total = duration
                }
            } else if deadline > 0. {
                self.end = deadline;
                self.total = if duration > 0. { duration } else { 40. }
            } else if state == "planted" {
                let candidate = stamp + timer.max(0.) * 1000.;
                if self.end == 0. || (candidate - self.end).abs() <= 1500. {
                    self.end = if self.end == 0. {
                        candidate
                    } else {
                        self.end.min(candidate)
                    };
                    self.total = self.total.max(timer)
                }
            } else if self.end == 0.
                && state == "defusing"
                && p == "bomb"
                && n(&f["countdown"]) > 0.
            {
                self.end = stamp + n(&f["countdown"]) * 1000.;
                self.total = self.total.max(n(&f["countdown"]))
            }
            f["bomb"]["explosionEndsAt"] = val(self.end);
            f["bomb"]["explosionDuration"] = val(self.total);
            f["bomb"]["explosionEstimated"] = json!(self.end == 0.);
        }
        f["bombCarrier"] = json!(id)
    }
}

#[derive(Default, Clone)]
struct Item {
    family: &'static str,
    owner: String,
    side: Option<&'static str>,
    cloud: bool,
    life: f64,
    effect: f64,
    pos: Option<[f64; 3]>,
    last: i64,
    absent: bool,
    transition: bool,
}
#[derive(Default)]
pub(super) struct Grenades {
    map: String,
    round: i64,
    owners: Vec<(String, &'static str)>,
    current: HashMap<String, Item>,
    retired: HashMap<String, Item>,
}
fn family(t: &str) -> (&'static str, bool) {
    match t.to_ascii_lowercase().trim_start_matches("weapon_") {
        "inferno" | "fire" => ("fire", true),
        "firebomb" | "molotov" | "incendiary" | "incgrenade" | "incendiarygrenade" => {
            ("fire", false)
        }
        "smoke" | "smokegrenade" => ("smoke", false),
        "frag" | "he" | "hegrenade" => ("frag", false),
        "flash" | "flashbang" => ("flashbang", false),
        _ => ("unknown", false),
    }
}
impl Grenades {
    pub(super) fn apply(&mut self, f: &mut V, now: i64) {
        let map = s(&f["map"]);
        let round = i(&f["round"]);
        if map != self.map || round != self.round {
            if map == self.map {
                for (id, mut item) in self.current.drain() {
                    item.absent = false;
                    item.last = now;
                    self.retired.insert(id, item);
                }
            } else {
                self.current.clear();
                self.retired.clear()
            }
            self.map = map.to_owned();
            self.round = round;
            self.owners.clear();
        }
        let inactive = f["roundState"] == "over"
            || matches!(
                s(&f["phase"]),
                "over" | "freezetime" | "warmup" | "intermission" | "gameover" | "waiting"
            );
        for p in list(&f["players"])
            .iter()
            .filter(|p| p["teamKnown"] != false)
        {
            let id = s(&p["id"]);
            let team = side(p["team"] == "CT");
            if let Some((_, v)) = self.owners.iter_mut().find(|(owner, _)| owner == id) {
                *v = team
            } else {
                self.owners.push((id.into(), team));
                if self.owners.len() > 64 {
                    self.owners.remove(0);
                }
            }
        }
        let incoming: HashSet<String> = list(&f["grenades"])
            .iter()
            .map(|g| s(&g["id"]).into())
            .collect();
        for (id, item) in &mut self.retired {
            if !incoming.contains(id) {
                item.absent = true
            }
        }
        let Some(items) = f["grenades"].as_array_mut() else {
            return;
        };
        items.retain_mut(|g| {
            let id = s(&g["id"]);
            let (family, fire) = family(s(&g["type"]));
            let smoke = family == "smoke";
            let owner = gsi::identity(&g["owner"], true);
            let matches = |prev: &Item| {
                prev.family == family
                    && (owner.is_empty() || prev.owner.is_empty() || prev.owner == owner)
            };
            let mut previous = self.current.get(id).filter(|p| matches(p)).cloned();
            let known = g["lifetimeKnown"] != false;
            let effect_known = g["effecttimeKnown"] != false;
            let mut life = n(&g["lifetime"]).max(0.);
            let mut effect = n(&g["effecttime"]).max(0.);
            let pos = position(&g["position"]);
            let flame = position(&g["flames"][0]);
            if let Some(p) = &previous {
                if !known {
                    life = p.life
                }
                if !effect_known {
                    effect = p.effect
                }
                if p.cloud
                    && owner.is_empty()
                    && !pos.zip(p.pos).is_some_and(|(a, b)| distance(a, b) > 64.)
                    && !(smoke
                        && position(&g["velocity"]).is_some_and(|v| distance(v, [0.; 3]) > 5.))
                {
                    let elapsed = (now - p.last).max(0) as f64 / 1000.;
                    if !known || life + 0.1 < p.life {
                        life = p.life + elapsed
                    }
                    if smoke && (!effect_known || effect + 0.1 < p.effect) {
                        effect = p.effect + elapsed
                    }
                }
            }
            let cloud = fire || (smoke && effect > 0.);
            if inactive {
                let old = self.retired.entry(id.into()).or_default();
                *old = Item {
                    family,
                    owner: if owner.is_empty() {
                        old.owner.clone()
                    } else {
                        owner
                    },
                    cloud,
                    life: life.max(old.life),
                    effect: effect.max(old.effect),
                    last: now,
                    ..Item::default()
                };
                return false;
            }
            let reset = |p: &Item, activating: bool| {
                (known
                    && life + 0.1 < p.life
                    && !activating
                    && !(smoke && cloud && life == 0. && effect >= p.effect))
                    || (smoke && effect_known && p.cloud && effect + 0.1 < p.effect)
            };
            if let Some(old) = self.retired.get_mut(id) {
                if matches(old)
                    && !reset(old, false)
                    && !(old.absent && life <= 0.25 && effect <= 0.25)
                {
                    old.life = old.life.max(life);
                    old.effect = old.effect.max(effect);
                    old.last = now;
                    return false;
                }
                self.retired.remove(id);
            }
            if previous.is_none() && cloud && g["ownerSide"].is_null() {
                if let Some(position) = pos.or(flame) {
                    let age = if smoke { effect } else { life };
                    let mut candidates = self.current.iter_mut().filter(|(key, p)| {
                        if incoming.contains(*key)
                            || p.transition
                            || !matches(p)
                            || p.side.is_none()
                            || p.pos.is_none()
                            || now - p.last > 1500
                        {
                            return false;
                        }
                        let dist = distance(position, p.pos.unwrap());
                        if !p.cloud {
                            return age <= 1.5 && dist <= 192.;
                        }
                        let before = if smoke { p.effect } else { p.life };
                        dist <= 24. && (age - before - (now - p.last) as f64 / 1000.).abs() <= 0.35
                    });
                    if let Some((_, p)) = candidates.next() {
                        if candidates.next().is_none() {
                            p.transition = true;
                            previous = Some(p.clone())
                        }
                    }
                }
            }
            let pos = pos
                .or_else(|| {
                    previous
                        .as_ref()
                        .filter(|p| fire && p.cloud)
                        .and_then(|p| p.pos)
                })
                .or(flame);
            let same = previous.as_ref().filter(|p| {
                !reset(p, cloud && !p.cloud)
                    && !(smoke
                        && cloud
                        && p.cloud
                        && pos.zip(p.pos).is_some_and(|(a, b)| distance(a, b) > 64.))
            });
            let owner = if owner.is_empty() {
                same.map(|p| p.owner.clone()).unwrap_or_default()
            } else {
                owner
            };
            let side = same
                .and_then(|p| p.side)
                .or_else(|| match s(&g["ownerSide"]) {
                    "CT" => Some("CT"),
                    "T" => Some("T"),
                    _ => self.owners.iter().find(|(id, _)| id == &owner).map(|p| p.1),
                });
            self.current.insert(
                id.to_owned(),
                Item {
                    family,
                    owner: owner.clone(),
                    side,
                    cloud,
                    life,
                    effect,
                    pos,
                    last: now,
                    ..Item::default()
                },
            );
            g["owner"] = V::String(owner);
            g["ownerSide"] = json!(side);
            g["lifetime"] = val(life);
            g["effecttime"] = val(effect);
            true
        });
        if inactive {
            self.current.clear()
        }
        for db in [&mut self.current, &mut self.retired] {
            db.retain(|_, item| now - item.last <= 30000);
            while db.len() > 128 {
                let key = db
                    .iter()
                    .min_by_key(|(_, item)| item.last)
                    .unwrap()
                    .0
                    .clone();
                db.remove(&key);
            }
        }
    }
}
