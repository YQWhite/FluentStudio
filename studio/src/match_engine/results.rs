use super::*;
pub(super) fn finished(f: &V) -> bool {
    !matches!(s(&f["map"]), "" | "unknown")
        && f["results"].is_object()
        && phase(f, "gameover")
        && count(&f["score"]["CT"])
            .zip(count(&f["score"]["T"]))
            .is_some_and(|(a, b)| a + b > 0)
}
pub(super) fn side_at(cfg: &V, round: i64, anchor: i64, ct: bool) -> bool {
    ct ^ (cfg["matchRules"]["autoSides"] != false
        && (rules::swaps(cfg, round - 1) - rules::swaps(cfg, anchor - 1)).abs() % 2 == 1)
}
pub(super) fn rating(p: &V, rounds: i64) -> V {
    if rounds == 0 {
        return V::Null;
    }
    val((100.
        * (1. + (n(&p["kills"]) + 0.5 * n(&p["assists"]) - n(&p["deaths"])) / rounds as f64)
            .max(0.))
    .round()
        / 100.)
}
fn equipment(players: &[V], ct: bool) -> Option<i64> {
    let mut ids = HashSet::new();
    let mut total = 0;
    for p in players
        .iter()
        .filter(|p| p["team"] == side(ct) && p["teamKnown"] != false)
    {
        if s(&p["id"]).is_empty() || !ids.insert(&p["id"]) || ids.len() > 5 {
            return None;
        }
        total += count(&p["equipValue"])?;
    }
    (ids.len() == 5 && total <= 9007199254740991).then_some(total)
}
#[derive(Default)]
struct Round {
    a: Option<bool>,
    equip: [Option<i64>; 2],
    live: bool,
    outcome: Option<(bool, String, u8)>,
}
#[derive(Default)]
pub(super) struct Results {
    map: String,
    rounds: HashMap<i64, Round>,
    order: Vec<i64>,
    players: Vec<V>,
    complete: i64,
    active: i64,
    scored: Option<(i64, i64, bool)>,
    last: i64,
    started: Option<i64>,
    result: V,
}
fn reason(input: &str) -> Option<(bool, u8)> {
    let (ct, suffix) = if let Some(t) = input.strip_prefix("ct_win") {
        (true, t)
    } else {
        (false, input.strip_prefix("t_win")?)
    };
    if suffix.is_empty() {
        return Some((ct, 4));
    }
    let rest = suffix.strip_prefix('_')?;
    ((1..=40).contains(&rest.len())
        && rest
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_'))
    .then_some((ct, 5))
}
impl Results {
    fn round(&mut self, r: i64) -> &mut Round {
        self.rounds.entry(r).or_insert_with(|| {
            self.order.push(r);
            Round::default()
        })
    }
    fn outcome(&mut self, r: i64, ct: bool, reason: &str, quality: u8) {
        let row = self.round(r);
        if row
            .outcome
            .as_ref()
            .is_none_or(|(_, _, prev)| quality > *prev || (quality == *prev && quality >= 4))
        {
            row.outcome = Some((ct, reason.to_owned(), quality))
        }
    }
    fn side(&self, r: i64, cfg: &V) -> bool {
        if let Some(a) = self.rounds.get(&r).and_then(|item| item.a) {
            return a;
        }
        let (anchor, ct) = self
            .order
            .iter()
            .filter_map(|idx| self.rounds.get(idx)?.a.map(|ct| (*idx, ct)))
            .min_by_key(|(idx, _)| (r - idx).abs())
            .unwrap_or((1, cfg["teams"]["A"]["side"] != "T"));
        side_at(cfg, r, anchor, ct)
    }
    pub(super) fn update(&mut self, f: &mut V, cfg: &V, raw: &V, now: i64) {
        self.ingest(f, cfg, raw, now);
        let mut team = None;
        let mut wins = 0;
        for r in (1..=self.complete).rev() {
            let Some((ct, _, _)) = self.rounds.get(&r).and_then(|e| e.outcome.as_ref()) else {
                break;
            };
            let winner = slot(*ct == self.side(r, cfg));
            if team.is_some_and(|old| old != winner) {
                break;
            }
            team = Some(winner);
            wins += 1;
        }
        f["winStreak"] = json!({"team":team,"wins":wins});
        if !self.result.is_null() {
            f["results"] = self.result.clone()
        }
    }
    fn ingest(&mut self, f: &V, cfg: &V, raw: &V, now: i64) {
        let map = s(&f["map"]);
        if map.is_empty() || map == "unknown" || (now > 0 && now < self.last) {
            return;
        }
        if map != self.map {
            *self = Self::default()
        }
        let done = phase(f, "gameover");
        if !done && (phase(f, "warmup") || f["mapPhase"] == "waiting") {
            *self = Self::default();
            return;
        }
        let index = i(&f["roundIndex"]);
        let score = &f["score"];
        let total = count(&score["CT"])
            .zip(count(&score["T"]))
            .map(|(a, b)| a + b)
            .filter(|a| *a <= 9007199254740991);
        let state = if s(&f["roundState"]).is_empty() {
            s(&f["phase"])
        } else {
            s(&f["roundState"])
        };
        let freeze = state == "freezetime";
        let live = matches!(state, "live" | "bomb");
        let over = state == "over";
        if !done
            && index == 0
            && total == Some(0)
            && (freeze || live)
            && (self.complete > 0
                || self.active > 1
                || !self.result.is_null()
                || (freeze && self.rounds.get(&1).is_some_and(|r| r.live)))
        {
            *self = Self::default()
        }
        if !self.result.is_null() {
            return;
        }
        self.map = map.into();
        self.last = now;
        let history = &raw["map"]["round_wins"];
        let mut history_end = 0;
        for (key, value) in entries(history) {
            if let Ok(r) = key.parse::<i64>() {
                if r > history_end
                    && r <= 9007199254740991
                    && key == &r.to_string()
                    && reason(s(value)).is_some()
                {
                    history_end = r
                }
            }
        }
        if history.is_array() {
            history_end = list(history)
                .iter()
                .rposition(|x| reason(s(x)).is_some())
                .unwrap_or(0) as i64
        }
        let mut ended = 0;
        if over || (done && !f["winner"].is_null()) {
            ended = index.max(total.unwrap_or(0)).max(history_end);
            if self.active == index + 1 {
                ended = ended.max(self.active)
            }
            if ended == 0 && !f["winner"].is_null() {
                ended = 1
            }
        }
        self.complete = self
            .complete
            .max(index)
            .max(total.unwrap_or(0))
            .max(history_end)
            .max(ended);
        let first = (self.complete - 255).max(1);
        self.rounds.retain(|idx, _| *idx >= first);
        self.order.retain(|idx| *idx >= first);
        for r in first..=history_end {
            let text = if history.is_array() {
                s(&history[r as usize])
            } else {
                s(&history[r.to_string()])
            };
            if let Some((ct, q)) = reason(text) {
                self.outcome(r, ct, text, q)
            }
        }
        let current = index + 1;
        let r = if ended > 0 {
            ended
        } else if done && self.complete > 0 {
            self.complete
        } else {
            current
        };
        let a = f["teamSides"]["A"] == "CT";
        let players = list(&f["players"]);
        if !done && !over && (freeze || live) && current >= self.active && current > self.complete {
            self.active = current;
            let row = self.round(current);
            if !row.live {
                for idx in [0, 1] {
                    if freeze || row.equip[idx].is_none() {
                        row.equip[idx] = equipment(players, idx == 0).or(row.equip[idx])
                    }
                }
                row.live = live;
            }
            row.a = Some(a);
            if freeze && current == 1 && self.started.is_none() {
                self.started = Some(now)
            }
        } else if (ended >= first || done) && r >= first {
            self.round(r).a.get_or_insert(a);
        }
        if ended >= first {
            let bomb = match s(&f["bomb"]["state"]) {
                "defused" => Some(true),
                "exploded" => Some(false),
                _ => None,
            };
            if let Some(ct) = bomb.filter(|ct| f["winner"].is_null() || f["winner"] == side(*ct)) {
                self.outcome(
                    ended,
                    ct,
                    if ct { "ct_win_defuse" } else { "t_win_bomb" },
                    3,
                )
            } else if !f["winner"].is_null() {
                self.outcome(ended, f["winner"] == "CT", "unknown", 2)
            }
        }
        let ct = i(&score["CT"]);
        let t = i(&score["T"]);
        if let (Some(sum), Some((before_ct, before_t, before_a))) = (total, self.scored) {
            if sum >= first
                && before_ct + before_t == sum - 1
                && a == before_a
                && matches!((ct - before_ct, t - before_t), (1, 0) | (0, 1))
            {
                self.outcome(sum, ct > before_ct, "unknown", 1)
            }
        }
        self.scored = total.map(|_| (ct, t, a));
        for p in players {
            let id = s(&p["id"]);
            if id.is_empty() || p["teamKnown"] == false {
                continue;
            }
            let mut pl = self
                .players
                .iter()
                .position(|x| x["id"] == id)
                .map(|pos| self.players.remove(pos))
                .unwrap_or_else(|| json!({"id":id}));
            pl["name"] = p["name"].clone();
            if !done || pl["team"].is_null() {
                pl["team"] = json!(slot(p["team"] == side(a)))
            }
            for key in ["kills", "deaths", "assists"] {
                if !raw["allplayers"][id]["match_stats"][key].is_null() && count(&p[key]).is_some()
                {
                    pl[key] = p[key].clone()
                }
            }
            self.players.push(pl);
            if self.players.len() > 64 {
                self.players.remove(0);
            }
        }
        if !done {
            return;
        }
        let mut rounds = vec![];
        let mut economy = vec![];
        for r in first..=self.complete {
            let a = self.side(r, cfg);
            let row = self.rounds.get(&r);
            let outcome = row.and_then(|v| v.outcome.as_ref());
            rounds.push(json!({"round":r,"winner":outcome.map(|o|slot(o.0==a)),"side":outcome.map(|o|side(o.0)),"reason":outcome.map(|o|o.1.as_str()).unwrap_or("unknown")}));
            economy.push(json!({"round":r,"A":row.and_then(|p|p.equip[(!a)as usize]),"B":row.and_then(|p|p.equip[a as usize])}))
        }
        let mut players: Vec<V> = self
            .players
            .iter()
            .filter(|p| {
                ["kills", "deaths", "assists"]
                    .iter()
                    .all(|k| count(&p[*k]).is_some())
            })
            .cloned()
            .collect();
        for player in &mut players {
            player["rating"] = rating(player, self.complete)
        }
        players.sort_by(|a, b| {
            s(&a["team"])
                .cmp(s(&b["team"]))
                .then_with(|| n(&b["rating"]).total_cmp(&n(&a["rating"])))
                .then_with(|| s(&a["id"]).cmp(s(&b["id"])))
        });
        self.result = json!({"durationMs":self.started.filter(|start|now>=*start).map(|start|now-start),"rounds":rounds,"economy":economy,"players":players});
    }
}
