use super::*;
fn half(cfg: &V) -> (i64, i64) {
    let rules = &cfg["matchRules"];
    (
        rules["regulationHalf"]
            .as_i64()
            .filter(|x| (1..=1000).contains(x))
            .unwrap_or(12),
        rules["overtimeHalf"]
            .as_i64()
            .filter(|x| (1..=1000).contains(x))
            .unwrap_or(3),
    )
}
pub(super) fn outcome(f: &V, cfg: &V, raw: &V) -> V {
    let (ct, t) = (n(&f["score"]["CT"]), n(&f["score"]["T"]));
    let (half, ot) = half(cfg);
    let high = ct.max(t);
    let low = ct.min(t);
    let target = if low < half {
        half + 1
    } else {
        half + ((low - half) / ot + 1) * ot + 1
    };
    let winner =
        (ct != t && low >= 0 && f["score"]["CT"].is_number() && f["score"]["T"].is_number())
            .then_some(if ct > t { "CT" } else { "T" });
    let clinched =
        f["roundState"] == "over" && winner.is_some_and(|w| f["winner"] == w) && high >= target;
    let done = clinched || phase(f, "gameover") || raw["map"]["phase"] == "gameover";
    json!({"gameOver":done,"matchWin":done&&winner.is_some(),"winner":if done{winner}else{None},"roundKey":format!("{}:{}:{}",s(&f["map"]),n(f.get("roundIndex").unwrap_or(&f["round"])),s(&f["winner"])),"matchKey":format!("{}:{}:{}",s(&f["map"]),ct,t)})
}
fn parse(v: &V) -> Option<[i64; 2]> {
    let (a, b) = s(v).split_once([':', '：', '-'])?;
    Some([
        a.trim().parse::<u32>().ok()? as i64,
        b.trim().parse::<u32>().ok()? as i64,
    ])
}
fn name(v: &V) -> String {
    let text = s(v)
        .trim()
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .to_lowercase();
    let map = text
        .strip_prefix("de_")
        .or_else(|| text.strip_prefix("cs_"))
        .unwrap_or(&text);
    match map.replace([' ', '-', '_'], "").as_str() {
        "dust2" | "dustii" => "dust2".into(),
        _ => map.into(),
    }
}
fn picker<'a>(v: &'a V, teams: &V) -> Option<&'a str> {
    if matches!(s(&v["pickerKey"]), "A" | "B" | "decider") {
        return v["pickerKey"].as_str();
    }
    let key = s(&v["picker"]).trim().to_uppercase();
    if matches!(key.as_str(), "DECIDER" | "决胜图") {
        return Some("decider");
    }
    let [a, b] = ["A", "B"].map(|slot| {
        ["name", "short"].iter().any(|k| {
            let t = s(&teams[slot][*k]).trim().to_uppercase();
            !t.is_empty() && (key == t || key == format!("{t} PICK"))
        })
    });
    (a != b).then_some(if a { "A" } else { "B" })
}
pub(super) fn summary(f: &V, cfg: &V) -> V {
    let sync = cfg["mapScoreSync"] == true;
    let a = s(&f["teamSides"]["A"]);
    let b = s(&f["teamSides"]["B"]);
    let (half, ot) = half(cfg);
    let idx = n(&f["roundIndex"]);
    let target = (idx >= half * 2).then(|| half + ((idx - 2 * half) / (ot * 2) + 1) * ot + 1);
    let alive = [a, b].map(|side| {
        arr(&f["players"])
            .iter()
            .filter(|p| p["team"] == side && num(&p["hp"]) > 0.)
            .count()
    });
    let mut wins = [0, 0];
    let mut rows = vec![];
    let mut bp = vec![];
    let mut live = None;
    let mut archived = None;
    let map = name(&f["map"]);
    let mut reset = vec![];
    for (idx, v) in arr(&cfg["veto"]).iter().enumerate() {
        let key = name(&v["map"]);
        let synced = &f["mapSeries"][idx];
        let item = if sync
            && synced.is_object()
            && synced["action"] != "ban"
            && name(&synced["map"]) == key
        {
            synced
        } else {
            v
        };
        let item = if v["action"] == "ban" { v } else { item };
        let parsed = parse(&item["score"]);
        let complete = item["state"] == "complete" && item["resultKnown"] != false;
        if v["action"] != "ban" && key == map {
            if item["state"] == "live" && live.is_none() {
                live = Some(parsed)
            }
            if complete {
                archived = parsed
            }
        }
        if let Some([x, y]) =
            parsed.filter(|[x, y]| v["action"] != "ban" && sync && complete && x != y)
        {
            wins[(x < y) as usize] += 1
        }
        let pick = picker(v, &cfg["teams"]);
        let ordered = parsed.map(|[a, b]| if pick == Some("B") { [b, a] } else { [a, b] });
        let result = match ordered {
            Some([x, y]) if x != y && complete && matches!(pick, Some("A" | "B")) => {
                if x > y {
                    "won"
                } else {
                    "lost"
                }
            }
            _ => "neutral",
        };
        let score = ordered
            .map(|[x, y]| format!("{x} : {y}"))
            .unwrap_or_else(|| s(&item["score"]).into());
        let action = if v["action"] == "ban" {
            "ban"
        } else if pick == Some("decider") {
            "decider"
        } else {
            "pick"
        };
        bp.push(json!({"map":v["map"],"state":item["state"],"key":key,"score":score,"picker":v["picker"],"choice":pick,"action":action,"editorScore":item["score"],"automatic":sync&&action!="ban"&&key==map&&f["mapSeries"].is_array()&&item["state"]=="live"}));
        if action == "ban" {
            continue;
        }
        rows.push(json!({"map":v["map"],"state":item["state"],"key":key,"score":score,"result":result,"picker":pick}));
        reset.push(json!([key, v.get("pickerKey").unwrap_or(&v["picker"])]));
    }
    let manual = ["A", "B"].map(|k| n(&cfg["teams"][k]["series"]));
    if wins == [0, 0] {
        wins = manual
    }
    let feed = [n(&f["score"][a]), n(&f["score"][b])];
    let scores = if sync && f["mapSeries"].is_array() && !phase(f, "warmup") && !phase(f, "waiting")
    {
        live.unwrap_or_else(|| if phase(f, "gameover") { archived } else { None })
            .unwrap_or(feed)
    } else {
        feed
    };
    let combat = matches!(s(&f["phase"]), "live" | "bomb" | "defuse") && f["roundState"] != "over";
    json!({"A":f["roundDisplayScore"]["A"].as_i64().unwrap_or(scores[0]),"B":f["roundDisplayScore"]["B"].as_i64().unwrap_or(scores[1]),"series":{"A":wins[0],"B":wins[1]},"rows":rows,"bp":bp,"resetKey":json!([map,reset]).to_string(),"aliveA":alive[0],"aliveB":alive[1],"combat":combat,"target":target,"needed":(n(&cfg["matchRules"]["bestOf"])+1)/2})
}
pub(super) fn clutch(f: &V, cfg: &V) -> V {
    let teams = &f["teamSides"];
    let b = &cfg["broadcast"];
    let players: Vec<_> = arr(&f["players"])
        .iter()
        .filter(|p| p["teamKnown"] != false)
        .collect();
    let alive = ["A", "B"].map(|k| {
        players
            .iter()
            .filter(|p| p["team"] == teams[k] && num(&p["hp"]) > 0.)
            .collect::<Vec<_>>()
    });
    let observed = players.iter().find(|p| p["id"] == f["observed"]);
    let combat = matches!(s(&f["phase"]), "live" | "bomb" | "defuse")
        && f["roundState"] != "over"
        && !matches!(
            s(&f["mapPhase"]),
            "waiting" | "warmup" | "intermission" | "gameover"
        )
        && alive.iter().all(|p| !p.is_empty());
    let duel = combat && b["duel1v1"] == true && alive.iter().all(|p| p.len() == 1);
    let clutch = combat && b["clutch1vN"] == true && alive.iter().any(|p| p.len() == 1);
    let mut cards = vec![];
    let mut rosters = json!({"A":true,"B":true});
    if duel || clutch {
        for (idx, team) in alive.iter().enumerate() {
            if team.len() == 1 {
                rosters[["A", "B"][idx]] = json!(false);
                let position = if duel {
                    ["split-left", "split-right"][idx]
                } else {
                    ["left", "right"][idx]
                };
                cards.push(json!({"id":team[0]["id"],"position":position}))
            }
        }
    }
    if let Some(p) = observed.filter(|p| {
        !duel && (!clutch || num(&p["hp"]) > 0.) && !cards.iter().any(|card| card["id"] == p["id"])
    }) {
        cards.push(json!({"id":p["id"],"position":"center"}))
    }
    json!({"mode":if duel{"1v1"}else if clutch{"1vN"}else{"standard"},"cards":cards,"rosters":rosters})
}
#[derive(Default)]
pub(super) struct Bomb {
    key: String,
    held: V,
    drop_at: Option<i64>,
    stale: bool,
}
impl Bomb {
    pub fn due(&self, now: i64) -> bool {
        self.drop_at.is_some_and(|t| t <= now)
    }
    pub fn update(&mut self, f: &V, paused: bool, now: i64) -> V {
        let b = &f["bomb"];
        let state = s(&b["state"]);
        let phase = s(&f["phase"]);
        let round = n(&f["round"]);
        let over = f["roundState"] == "over";
        let key = format!("{}:{round}", s(&f["map"]));
        let active = matches!(state, "planting" | "planted" | "defusing");
        if self.key != key {
            if self.held["state"] == "defused" && state == "defused" {
                self.stale = true
            }
            self.held = V::Null;
            self.drop_at = None;
            self.key = key
        }
        if !b.is_null() && state != "defused" {
            self.stale = false
        }
        let reset =
            round <= 0 || matches!(phase, "waiting" | "warmup") || (phase == "freezetime" && !over);
        let terminal = over
            || paused
            || matches!(
                phase,
                "freezetime" | "waiting" | "warmup" | "gameover" | "intermission"
            );
        if reset {
            self.stale = state == "defused";
            self.held = V::Null;
            self.drop_at = None
        } else if state == "defused" && !self.stale {
            if self.held["state"] != "defused" {
                self.held = json!({"round":self.key,"state":"defused","defuseDuration":self.held["defuseDuration"].as_i64().unwrap_or(5),"actionEndsAt":now,"explosionEndsAt":now,"explosionDuration":40})
            }
            self.drop_at = None
        } else if self.held["state"] == "defused" {
            self.drop_at = None
        } else if active && !terminal {
            let kit = arr(&f["players"])
                .iter()
                .any(|p| p["id"] == b["player"] && p["defuse"] == true);
            self.held = json!({"round":self.key,"state":state,"defuseDuration":if kit{5}else{10},"actionEndsAt":num(&f["clockAt"])+num(&b["countdown"])*1000.,"explosionEndsAt":num(&b["explosionEndsAt"]),"explosionDuration":b["explosionDuration"].as_f64().unwrap_or(40.)});
            self.drop_at = None
        } else if terminal || !b.is_null() {
            self.held = V::Null;
            self.drop_at = None
        } else if !self.held.is_null() && now >= *self.drop_at.get_or_insert(now + 180) {
            self.held = V::Null;
            self.drop_at = None
        }
        self.held.clone()
    }
}

pub(super) fn timeout(f: &V) -> V {
    let mut rows = json!({});
    for side in ["CT", "T"] {
        let stats = &f["teamStats"][side];
        let alive: Vec<_> = arr(&f["players"])
            .iter()
            .filter(|p| p["team"] == side && num(&p["hp"]) > 0.)
            .collect();
        let equip = if alive.is_empty() {
            None
        } else {
            alive
                .iter()
                .map(|p| p["equipValue"].as_f64())
                .sum::<Option<f64>>()
        };
        let loss = stats["losses"]
            .as_f64()
            .map(|losses| (1400. + losses.max(0.) * 500.).min(3400.));
        rows[side] = json!({"equip":equip,"loss":loss,"timeouts":stats["timeouts"]});
    }
    rows
}
pub(super) fn results(f: &V, cfg: &V) -> V {
    let rows = if arr(&cfg["veto"]).is_empty() {
        arr(&f["mapSeries"])
    } else {
        arr(&cfg["veto"])
    };
    let waiting = phase(f, "waiting");
    let warmup = phase(f, "warmup");
    let done = phase(f, "gameover");
    let results = &f["results"];
    let rounds = arr(&results["rounds"]);
    let economy = arr(&results["economy"]);
    let players = arr(&results["players"]);
    let has_results = results["durationMs"].is_number()
        || !rounds.is_empty()
        || !economy.is_empty()
        || !players.is_empty();
    let map = name(&f["map"]);
    let key = map.replace([' ', '-', '_'], "");
    let known = !key.is_empty() && key != "unknown" && (!waiting || has_results);
    let maps: Vec<_> = rows
        .iter()
        .enumerate()
        .filter_map(|(i, row)| {
            if row["action"] == "ban" || s(&row["map"]).is_empty() {
                return None;
            }
            let live = &f["mapSeries"][i];
            let src = if cfg["mapScoreSync"] == true
                && live.is_object()
                && live["action"] != "ban"
                && name(&live["map"]) == name(&row["map"])
            {
                live
            } else {
                row
            };
            let score = if src["state"] == "complete" && src["resultKnown"] != false {
                parse(&src["score"])
            } else {
                None
            };
            Some((name(&row["map"]).replace([' ', '-', '_'], ""), score))
        })
        .collect();
    let index = maps.iter().position(|(id, _)| known && id == &key);
    let recorded = index.and_then(|j| maps[j].1);
    let final_score = known && (done || (recorded.is_some() && !warmup));
    let feed = if known && !waiting && !warmup {
        f["score"][s(&f["teamSides"]["A"])]
            .as_i64()
            .zip(f["score"][s(&f["teamSides"]["B"])].as_i64())
            .map(|(a, b)| [a, b])
    } else {
        None
    };
    let score = if done {
        feed.or(recorded)
    } else if final_score {
        recorded
    } else {
        feed
    };
    let mut wins = [0, 0];
    for (j, (_, completed)) in maps.iter().enumerate() {
        let result = if done && index == Some(j) && score.is_some() {
            score
        } else {
            *completed
        };
        if let Some([a, b]) = result.filter(|[a, b]| a != b) {
            wins[(b > a) as usize] += 1
        }
    }
    let manual = wins == [0, 0];
    if manual {
        wins = ["A", "B"].map(|slot| n(&cfg["teams"][slot]["series"]))
    }
    let winner = score
        .filter(|[a, b]| final_score && a != b)
        .map(|[a, b]| if a > b { "A" } else { "B" });
    let total = rounds
        .iter()
        .chain(economy)
        .map(|r| n(&r["round"]))
        .max()
        .unwrap_or(0)
        .max(score.map(|[a, b]| a + b).unwrap_or(0));
    let valid = |v: &V| v.as_f64().is_some_and(|x| x >= 0.);
    let complete = final_score
        && score.is_some()
        && valid(&results["durationMs"])
        && total > 0
        && ["A", "B"].iter().all(|k| {
            players
                .iter()
                .filter(|p| p["team"] == *k && valid(&p["rating"]))
                .count()
                >= 5
        })
        && (economy
            .iter()
            .filter(|r| valid(&r["A"]) && valid(&r["B"]))
            .map(|r| n(&r["round"]))
            .filter(|n| *n > 0)
            .collect::<HashSet<_>>()
            .len() as i64)
            >= total
        && (rounds
            .iter()
            .filter(|r| !s(&r["winner"]).is_empty())
            .map(|r| n(&r["round"]))
            .filter(|n| *n > 0)
            .collect::<HashSet<_>>()
            .len() as i64)
            >= total;
    json!({"known":known,"key":key,"name":map,"score":score,"isFinal":final_score,"winner":winner,"series":wins,"manual":manual,"roundCount":total,"state":if !has_results&&score.is_none(){"waiting"}else if complete{"ready"}else{"partial"}})
}
