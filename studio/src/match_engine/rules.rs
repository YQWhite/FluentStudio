use super::*;
use unicode_normalization::UnicodeNormalization;
pub(super) fn technical(p: &str) -> bool {
    matches!(
        p,
        "paused" | "technical" | "technical_timeout" | "timeout_technical"
    )
}
pub(super) fn paused(p: &str) -> bool {
    technical(p) || p.starts_with("timeout")
}
fn boundary(p: &str) -> bool {
    matches!(p, "waiting" | "warmup" | "gameover" | "intermission")
}
pub(super) fn valid_scores(map: &V) -> bool {
    ["team_ct", "team_t"]
        .iter()
        .all(|k| count(&map[*k]["score"]).is_some_and(|a| a <= 999))
}
#[derive(Default)]
pub(super) struct Pause {
    map: String,
    provider: String,
    round: i64,
    last: i64,
    active: bool,
    timer: f64,
    counts: [Option<i64>; 2],
    confirmed: Option<usize>,
    tech: bool,
    pending: Option<(usize, i64)>,
}
impl Pause {
    pub(super) fn apply(&mut self, f: &mut V, d: &V) {
        let p = s(&f["phase"]);
        if boundary(p) || boundary(s(&f["mapPhase"])) {
            *self = Self::default();
            return;
        }
        let active = paused(p);
        let label = match p {
            "timeout_ct" => Some(0),
            "timeout_t" => Some(1),
            _ => None,
        };
        let counts = ["CT", "T"].map(|side| count(&f["teamStats"][side]["timeouts"]));
        let (now, round, timer) = (i(&f["receivedAt"]), i(&f["roundIndex"]), n(&f["countdown"]));
        let provider = s(&f["providerId"]);
        let map = s(&f["map"]);
        let consecutive = map != "unknown"
            && map == self.map
            && (provider.is_empty() || self.provider.is_empty() || self.provider == provider)
            && (self.round..=self.round + 1).contains(&round)
            && now - self.last <= 8000;
        let same = consecutive && self.active && active;
        let restart = same && timer > self.timer + 2.;
        if !same {
            self.tech = false
        }
        if !same || restart || (label.is_some() && label != self.confirmed) {
            self.confirmed = None
        }
        if !consecutive || restart || self.pending.is_some_and(|(_, at)| now - at > 8000) {
            self.pending = None
        }
        let explicit = [&d["phase_countdowns"], &d["round"], &d["map"]]
            .iter()
            .any(|item| {
                matches!(
                    s(&item["phase"]),
                    "technical" | "technical_timeout" | "timeout_technical"
                )
            });
        let old = &d["previously"]["map"];
        let same_map = old.is_object()
            && (self.map.is_empty() || consecutive)
            && (s(&old["name"]).is_empty() || old["name"] == d["map"]["name"])
            && !boundary(s(&old["phase"]))
            && old["round"]
                .as_i64()
                .is_none_or(|r| (r..=r.saturating_add(1)).contains(&round));
        let delta = [0, 1].map(|idx| {
            let previous = if consecutive { self.counts[idx] } else { None }.or_else(|| {
                if same_map {
                    count(&old[["team_ct", "team_t"][idx]]["timeouts_remaining"])
                } else {
                    None
                }
            });
            previous.zip(counts[idx]).map(|(a, b)| a - b).unwrap_or(0)
        });
        if delta.iter().any(|x| *x < 0) || delta == [1, 1] {
            self.pending = None;
            self.confirmed = None
        }
        if !explicit && (delta == [1, 0] || delta == [0, 1]) {
            self.pending = Some((delta[1] as usize, now))
        }
        if explicit {
            self.tech = true;
            self.confirmed = None;
            self.pending = None
        } else if active
            && timer > 0.
            && !s(&d["map"]["name"]).is_empty()
            && self
                .pending
                .is_some_and(|(idx, _)| label.is_none() || label == Some(idx))
        {
            self.confirmed = self.pending.take().map(|(idx, _)| idx);
            self.tech = false
        } else if technical(p) && self.confirmed.is_none() {
            self.tech = true
        }
        self.map = map.into();
        self.provider = provider.into();
        self.round = round;
        self.last = now;
        self.active = active;
        self.timer = timer;
        self.counts =
            [0, 1].map(|idx| counts[idx].or(if consecutive { self.counts[idx] } else { None }));
        if active {
            if let Some(idx) = self.confirmed {
                f["phase"] = json!(["timeout_ct", "timeout_t"][idx])
            } else if self.tech {
                f["phase"] = json!("paused")
            } else if label.is_some() {
                f["phase"] = json!("timeout")
            }
        }
    }
}

pub(super) fn swaps(cfg: &V, index: i64) -> i64 {
    let half = count(&cfg["matchRules"]["regulationHalf"])
        .filter(|h| *h > 0)
        .unwrap_or(12);
    let ot = count(&cfg["matchRules"]["overtimeHalf"])
        .filter(|h| *h > 0)
        .unwrap_or(3);
    if index < half {
        0
    } else if index < half * 2 {
        1
    } else {
        1 + (index - half * 2 + ot) / (ot * 2)
    }
}
pub(super) fn rule_ct(cfg: &V, index: i64) -> bool {
    (cfg["teams"]["A"]["side"] != "T")
        ^ (cfg["matchRules"]["autoSides"] != false && swaps(cfg, index) % 2 == 1)
}
fn canonical(text: &str) -> String {
    text.nfkc()
        .flat_map(char::to_lowercase)
        .filter(|c| c.is_alphanumeric())
        .collect()
}
#[derive(Clone, Copy)]
enum Evidence {
    Missing,
    Conflict,
    Side(bool),
}
fn combine(a: Option<bool>, b: Option<bool>) -> Evidence {
    match (a, b) {
        (Some(a), Some(b)) if a == b => Evidence::Conflict,
        (Some(a), _) => Evidence::Side(a),
        (_, Some(b)) => Evidence::Side(!b),
        _ => Evidence::Missing,
    }
}
fn names(cfg: &V, f: &V) -> Evidence {
    let aliases =
        ["A", "B"].map(|k| ["name", "short"].map(|name| canonical(s(&cfg["teams"][k][name]))));
    let mut found = [None, None];
    for ct in [true, false] {
        let name = canonical(s(&f["teamNames"][side(ct)]));
        if name.encode_utf16().count() < 2 {
            continue;
        }
        let a = aliases[0].contains(&name);
        let b = aliases[1].contains(&name);
        if a != b {
            if found[b as usize].is_some() {
                return Evidence::Conflict;
            }
            found[b as usize] = Some(ct)
        }
    }
    combine(found[0], found[1])
}
fn majority(players: &[V], minimum: usize, belongs: impl Fn(&str) -> bool) -> Option<bool> {
    let (mut ct, mut t) = (0, 0);
    for p in players {
        if belongs(s(&p["id"])) {
            if p["team"] == "CT" {
                ct += 1
            } else if p["team"] == "T" {
                t += 1
            }
        }
    }
    (ct + t >= minimum && ct.max(t) * 5 >= (ct + t) * 3 && ct != t).then_some(ct > t)
}
#[derive(Default)]
pub(super) struct Teams {
    map: String,
    config: V,
    members: [Vec<String>; 2],
    confirmed: bool,
    ct: Option<bool>,
    index: i64,
    swaps: i64,
    warmup: bool,
}
impl Teams {
    pub(super) fn resolve(&mut self, f: &mut V, cfg: &V) {
        let config = json!([
            (["A", "B"]).map(|k| {
                let team = &cfg["teams"][k];
                json!([team["side"], team["roster"], team["poolId"]])
            }),
            cfg["matchRules"]["autoSides"],
            cfg["matchRules"]["regulationHalf"],
            cfg["matchRules"]["overtimeHalf"]
        ]);
        let idx = i(&f["roundIndex"]);
        let swaps = swaps(cfg, idx);
        let warm = phase(f, "warmup");
        if self.map != s(&f["map"])
            || self.config != config
            || warm
            || self.warmup
            || (idx == 0 && self.index > 0 && i(&f["score"]["CT"]) + i(&f["score"]["T"]) == 0)
        {
            *self = Self {
                map: s(&f["map"]).into(),
                config,
                ..Self::default()
            }
        }
        let source;
        if cfg["matchRules"]["autoSides"] == false {
            source = "manual";
            self.ct = Some(cfg["teams"]["A"]["side"] != "T")
        } else {
            let players = list(&f["players"]);
            let roster = (["A", "B"]).map(|k| {
                majority(players, 1, |id| {
                    list(&cfg["teams"][k]["roster"]).iter().any(|x| x == id)
                })
            });
            let tracked =
                [0, 1].map(|k| majority(players, 2, |id| self.members[k].iter().any(|x| x == id)));
            let mut evidence = [
                ("roster", combine(roster[0], roster[1])),
                ("gsi-name", names(cfg, f)),
                ("tracked", combine(tracked[0], tracked[1])),
            ];
            if self.confirmed {
                evidence.swap(1, 2)
            }
            let (key, e) = evidence
                .into_iter()
                .find(|(_, x)| !matches!(x, Evidence::Missing))
                .unwrap_or(("", Evidence::Missing));
            let live = !["warmup", "waiting", "gameover"]
                .iter()
                .any(|k| phase(f, k));
            match e {
                Evidence::Side(ct) => {
                    source = key;
                    self.ct = Some(ct);
                    self.swaps = swaps;
                    if !self.confirmed && key != "tracked" && live {
                        self.members = Default::default();
                        self.confirmed = true
                    }
                }
                Evidence::Conflict => {
                    source = "conflict-hold";
                    if self.ct.is_none() {
                        self.ct = Some(rule_ct(cfg, idx));
                        self.swaps = swaps
                    }
                }
                Evidence::Missing if self.ct.is_some() && f["roundState"] == "over" => {
                    source = "round-over-hold"
                }
                _ => {
                    source = "rules";
                    self.ct = Some(
                        self.ct
                            .map(|c| c ^ ((swaps - self.swaps).abs() % 2 == 1))
                            .unwrap_or_else(|| rule_ct(cfg, idx)),
                    );
                    self.swaps = swaps
                }
            }
            if live && !matches!(e, Evidence::Conflict) {
                for p in players {
                    let id = s(&p["id"]);
                    let idx = (p["team"] != side(self.ct.unwrap())) as usize;
                    if !self.members.iter().any(|m| m.iter().any(|x| x == id)) {
                        self.members[idx].push(id.to_owned())
                    }
                }
                for m in &mut self.members {
                    m.drain(..m.len().saturating_sub(64));
                }
            }
        }
        self.index = idx;
        self.warmup = warm;
        let a = side(self.ct.unwrap());
        f["teamSides"] = json!({"A":a,"B":opposite(a)});
        f["teamSideSource"] = json!(source)
    }
}

#[derive(Default)]
pub(super) struct Display {
    map: String,
    provider: String,
    open: Option<(i64, [i64; 2], bool)>,
    awarded: Option<(i64, [i64; 2])>,
}
impl Display {
    pub(super) fn apply(&mut self, f: &mut V, map: &V, scores: bool) {
        if f["map"] == "unknown" || s(&map["name"]).is_empty() {
            if f["phase"] == "intermission" {
                self.show(f)
            }
            return;
        }
        let boundary = phase(f, "waiting") || phase(f, "warmup");
        let done = phase(f, "gameover");
        let provider = s(&f["providerId"]);
        let a = f["teamSides"]["A"] == "CT";
        let feed = [i(&f["score"][side(a)]), i(&f["score"][side(!a)])];
        let total = feed[0] + feed[1];
        if self.map != s(&f["map"])
            || (!provider.is_empty() && !self.provider.is_empty() && self.provider != provider)
            || boundary
            || (map["round"] == 0
                && scores
                && total == 0
                && (self.open.is_some_and(|o| o.0 > 0) || self.awarded.is_some_and(|a| a.0 > 1)))
        {
            *self = Self::default()
        }
        self.map = s(&f["map"]).into();
        if !provider.is_empty() {
            self.provider = provider.into()
        }
        if boundary {
            return;
        }
        let Some(idx) = map["round"].as_i64().filter(|x| *x >= 0) else {
            return self.show(f);
        };
        let active = !done
            && matches!(
                s(&f["phase"]),
                "live" | "freezetime" | "bomb" | "defuse" | "plant" | "planting" | "defusing"
            )
            && f["roundState"] != "over"
            && f["mapPhase"] != "intermission";
        if self.awarded.is_some_and(|(end, _)| {
            idx > end || (scores && (total > end || ((active || done) && total >= end)))
        }) {
            self.awarded = None
        }
        if active && scores && total == idx && self.awarded.is_none_or(|(end, _)| idx >= end) {
            self.open = Some((idx, feed, a))
        }
        if let Some((start, mut score, ct)) = self.open.filter(|(start, _, _)| {
            idx >= *start
                && idx <= start + 1
                && self.awarded.is_none_or(|(end, _)| end != start + 1)
        }) {
            let history = s(&map["round_wins"][(start + 1).to_string()]).to_ascii_lowercase();
            let winner = if (f["roundState"] == "over" || done) && !f["winner"].is_null() {
                Some(f["winner"] == "CT")
            } else if !active && (history.starts_with("ct_win_") || history.starts_with("t_win_")) {
                Some(history.starts_with("ct"))
            } else {
                None
            };
            if let Some(win) = winner {
                score[(win != ct) as usize] += 1;
                self.awarded = Some((
                    start + 1,
                    if scores && total == start + 1 && ct == a {
                        feed
                    } else {
                        score
                    },
                ));
                self.open = None;
                if done && scores && total > start {
                    self.awarded = None
                }
            }
        }
        if done {
            self.open = None
        }
        self.show(f)
    }
    fn show(&self, f: &mut V) {
        if let Some((_, score)) = self.awarded {
            f["roundDisplayScore"] = json!({"A":score[0],"B":score[1]})
        }
    }
}

pub(super) fn map_name(name: &V) -> String {
    let m = s(name)
        .trim()
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .to_lowercase();
    let short = m
        .strip_prefix("de_")
        .or_else(|| m.strip_prefix("cs_"))
        .unwrap_or(&m);
    match short.replace(['-', '_', ' '], "").as_str() {
        "dustii" | "dust2" => "dust2".into(),
        _ => short.into(),
    }
}
fn picker(value: &V) -> String {
    s(value)
        .nfkc()
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_uppercase()
}
fn stabilize(row: &mut V, cfg: &V) {
    if matches!(s(&row["pickerKey"]), "A" | "B" | "decider") {
        return;
    }
    let p = picker(&row["picker"]);
    if p == "DECIDER" || p == "决胜图" {
        row["pickerKey"] = json!("decider");
        return;
    }
    let known = (["A", "B"]).map(|k| {
        ["name", "short"].iter().any(|field| {
            let a = picker(&cfg["teams"][k][*field]);
            !a.is_empty() && (a == p || format!("{a} PICK") == p)
        })
    });
    if known[0] != known[1] {
        row["pickerKey"] = json!(slot(known[0]))
    }
}
fn parse(row: &V) -> Option<[i64; 2]> {
    let (a, b) = s(&row["score"]).split_once([':', '：', '-'])?;
    Some([
        a.trim().parse::<u32>().ok()? as i64,
        b.trim().parse::<u32>().ok()? as i64,
    ])
}
#[derive(Default)]
pub(super) struct Series {
    active: String,
    baseline: Option<V>,
    demo: Option<V>,
}
impl Series {
    pub(super) fn clear_demo(&mut self) {
        self.demo = None;
        self.baseline = None
    }
    pub(super) fn sync(
        &mut self,
        f: &mut V,
        cfg: &V,
        scores: bool,
        demo: bool,
        observe: bool,
    ) -> Option<V> {
        f.as_object_mut().unwrap().remove("mapSeries");
        if cfg["mapScoreSync"] != true {
            return None;
        }
        let old = if demo {
            self.demo.as_ref()
        } else {
            self.baseline.as_ref()
        }
        .unwrap_or(&cfg["veto"]);
        let changed = if observe || demo {
            Self::update(&mut self.active, f, cfg, old, scores, demo)
        } else {
            None
        };
        if demo {
            if let Some(rows) = changed {
                self.demo = Some(rows)
            }
            if let Some(rows) = &self.demo {
                f["mapSeries"] = rows.clone()
            }
            None
        } else {
            f["mapSeries"] = changed.as_ref().unwrap_or(old).clone();
            if let Some(rows) = &changed {
                self.baseline = Some(rows.clone())
            }
            changed
        }
    }
    fn update(active: &mut String, f: &V, cfg: &V, old: &V, scores: bool, demo: bool) -> Option<V> {
        let map = map_name(&f["map"]);
        let done = phase(f, "gameover");
        if map.is_empty()
            || map == "unknown"
            || phase(f, "waiting")
            || phase(f, "warmup")
            || (!done && phase(f, "intermission"))
            || (!demo && done && !active.is_empty() && active != &map)
        {
            return None;
        }
        let rows = list(old);
        let matches = |row: &V| row["action"] != "ban" && map_name(&row["map"]) == map;
        let find = |state: &str| rows.iter().position(|r| matches(r) && r["state"] == state);
        let live = find("live");
        let archived = find("complete").is_some();
        let opening = f["roundIndex"] == 0 || f["round"] == 1;
        let score = ["A", "B"].map(|k| i(&f["score"][s(&f["teamSides"][k])]));
        let total = (scores && score.iter().all(|x| *x <= 999)).then_some(score[0] + score[1]);
        if done && total.unwrap_or(0) == 0 {
            return None;
        }
        let candidate = live
            .or_else(|| {
                if !archived || (!done && opening && total == Some(0)) {
                    find("next")
                } else {
                    None
                }
            })
            .or_else(|| {
                if demo {
                    rows.iter().position(matches)
                } else {
                    None
                }
            });
        let Some(index) = candidate else {
            if !done && !archived {
                *active = map
            }
            return None;
        };
        if !demo {
            if let (Some(prior), Some(sum)) = (live.and_then(|idx| parse(&rows[idx])), total) {
                let previous = prior[0] + prior[1];
                if active == &map && sum < previous && !(opening && sum == 0) {
                    return None;
                }
                if done
                    && archived
                    && sum > previous + 1
                    && rows
                        .iter()
                        .any(|r| matches(r) && r["state"] == "complete" && parse(r) == Some(score))
                {
                    return None;
                }
            }
        }
        let mut next = rows.to_vec();
        for (idx, row) in next.iter_mut().enumerate() {
            if !row.is_object() {
                continue;
            }
            stabilize(row, cfg);
            if row["action"] == "ban" {
                continue;
            }
            if idx == index {
                if total.is_some() {
                    row["score"] = json!(format!("{} : {}", score[0], score[1]))
                }
                row["state"] = json!(if done { "complete" } else { "live" });
                row["resultKnown"] = json!(done);
            } else if row["state"] == "live" {
                row["state"] = json!(if parse(row).is_some_and(|a| a[0] + a[1] > 0) {
                    "complete"
                } else {
                    "next"
                });
                row["resultKnown"] = json!(false);
            }
        }
        *active = map;
        (rows != next).then_some(V::Array(next))
    }
}
