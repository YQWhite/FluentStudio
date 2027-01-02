use super::*;
use chrono::{DateTime, SecondsFormat};
fn iso(t: i64) -> V {
    json!(DateTime::from_timestamp_millis(t)
        .map(|dt| dt.to_rfc3339_opts(SecondsFormat::Millis, true)))
}
fn text(v: &V, limit: usize) -> String {
    s(v).chars().take(limit).collect()
}
fn numeric(v: &V) -> V {
    V::Object(
        entries(v)
            .filter(|(k, v)| {
                v.is_number()
                    && k.len() <= 64
                    && k.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
                    && k.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
            })
            .take(64)
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect(),
    )
}
fn loadout(v: &V) -> V {
    let state = &v["state"];
    let weapons:Vec<_>=entries(&v["weapons"]).take(16).map(|(_,w)|json!({"name":text(&w["name"],60),"type":text(&w["type"],40),"state":text(&w["state"],24),"ammo":w.get("ammo_clip").filter(|v|v.is_number()),"reserve":w.get("ammo_reserve").filter(|v|v.is_number())})).collect();
    json!({"money":state.get("money").filter(|v|v.is_number()),"equipmentValue":state.get("equip_value").filter(|v|v.is_number()),"health":state.get("health").filter(|v|v.is_number()),"armor":state.get("armor").filter(|v|v.is_number()),"helmet":state["helmet"].as_bool(),"defuseKit":state["defusekit"].as_bool(),"weapons":weapons})
}
fn ratio(a: Option<i64>, b: Option<i64>, percent: bool) -> V {
    match (a, b) {
        (Some(a), Some(b)) if b > 0 => val(if percent {
            (10000. * a as f64 / b as f64).round() / 100.
        } else {
            (a as f64 / b as f64 * 1000.).round() / 1000.
        }),
        _ => V::Null,
    }
}
fn select(v: &V, keys: &[&str]) -> V {
    let mut out = json!({});
    for &k in keys {
        if let Some(value) = v.get(k) {
            out[k] = value.clone()
        }
    }
    out
}
fn metadata(cfg: &V) -> V {
    let mut out = select(
        cfg,
        &["event", "stage", "matchRules", "mapScoreSync", "veto"],
    );
    for k in ["A", "B"] {
        out["teams"][k] = select(
            &cfg["teams"][k],
            &["name", "short", "side", "series", "poolId", "roster"],
        );
        out["broadcast"]["coaches"][k] = select(&cfg["broadcast"]["coaches"][k], &["steamId"]);
    }
    out["players"] = V::Object(
        entries(&cfg["players"])
            .map(|(id, v)| (id.clone(), select(v, &["name"])))
            .collect(),
    );
    out["library"]["players"] = V::Array(
        list(&cfg["library"]["players"])
            .iter()
            .map(|v| select(v, &["steamId", "name", "realName", "country", "isCoach"]))
            .collect(),
    );
    out
}
#[derive(Default)]
struct Round {
    freeze: bool,
    live: bool,
    ended: bool,
    start: Option<i64>,
    end: Option<i64>,
    players: Vec<RoundPlayer>,
    clutches: Vec<V>,
}
#[derive(Default)]
struct RoundPlayer {
    id: String,
    team: String,
    side: String,
    baseline: V,
    stats: V,
    fields: HashSet<String>,
    first: V,
    last: V,
    hp: Option<f64>,
    final_stats: V,
}
#[derive(Default)]
pub struct ReportTracker {
    map: String,
    id: String,
    match_id: String,
    binding: V,
    settings: V,
    started: Option<i64>,
    first: i64,
    last: i64,
    current: i64,
    players: V,
    rounds: HashMap<i64, Round>,
    events: Vec<V>,
    ids: HashSet<String>,
    truncated: bool,
    done: bool,
    live: bool,
}
impl ReportTracker {
    pub fn reset(&mut self) {
        *self = Self::default()
    }
    pub fn binding(&self) -> V {
        self.binding.clone()
    }
    pub fn event(&mut self, event: &V, source: &str) {
        if self.done || self.current == 0 || self.ids.contains(s(&event["id"])) {
            return;
        }
        if self.events.len() >= 4096 {
            self.truncated = true;
            return;
        }
        self.ids.insert(s(&event["id"]).to_owned());
        let player = |v: &V| {
            if v.is_null() {
                V::Null
            } else {
                json!({"steamId":v["id"],"team":self.players[s(&v["id"])]["team"]})
            }
        };
        let mut e = json!({"id":event["id"],"round":self.current,"occurredAt":iso(i(&event["time"])),"timestamp":event["time"],"source":source,"attacker":player(&event["attacker"]),"victim":player(&event["victim"]),"assist":player(&event["assist"]),"weapon":event["weapon"]});
        for k in [
            "headshot",
            "wallbang",
            "noScope",
            "throughSmoke",
            "attackerBlind",
            "flashAssist",
            "airborne",
        ] {
            e[k] = json!(event[k] == true)
        }
        self.events.push(e)
    }
    pub fn observe(
        &mut self,
        f: &V,
        cfg: &V,
        raw: &V,
        match_id: &str,
        now: i64,
        binding: &V,
    ) -> Option<V> {
        let map = rules::map_name(&f["map"]);
        if map.is_empty() || map == "unknown" {
            return None;
        }
        let done = results::finished(f);
        let state = if s(&f["roundState"]).is_empty() {
            s(&f["phase"])
        } else {
            s(&f["roundState"])
        };
        if !done && (phase(f, "waiting") || phase(f, "warmup")) {
            self.reset();
            return None;
        }
        let score = i(&f["score"]["CT"]) + i(&f["score"]["T"]);
        let idx = i(&f["roundIndex"]);
        if self.map != map
            || (!done
                && idx == 0
                && score == 0
                && (self.done
                    || self.current > 1
                    || (state == "freezetime" && self.rounds.get(&1).is_some_and(|r| r.live))))
        {
            *self = Self {
                map,
                id: Uuid::new_v4().to_string(),
                match_id: match_id.into(),
                first: now,
                binding: binding.clone(),
                settings: metadata(cfg),
                players: json!({}),
                ..Self::default()
            };
        }
        if self.match_id.is_empty() && !match_id.is_empty() {
            self.match_id = match_id.into()
        }
        let at = i(&f["receivedAt"]);
        if self.done || at < self.last {
            return None;
        }
        self.live |= f["mapPhase"] == "live";
        self.last = at;
        let over = state == "over" || done;
        let number = if over {
            score
                .max(idx)
                .max(1)
                .max(if self.rounds.get(&self.current).is_some_and(|r| r.live) {
                    self.current
                } else {
                    0
                })
        } else {
            idx + 1
        };
        self.rounds.retain(|key, _| *key >= number - 255);
        self.current = self.current.max(number);
        let r = self.rounds.entry(number).or_default();
        if !over && state == "freezetime" {
            r.freeze = true
        }
        if !over && matches!(state, "live" | "bomb") {
            r.live = true;
            r.start.get_or_insert(now);
            if number == 1 && r.freeze {
                self.started.get_or_insert(now);
            }
        }
        if over {
            r.ended = true;
            r.end.get_or_insert(now);
        }
        for p in list(&f["players"]).iter().take(64) {
            let id = s(&p["id"]);
            if !steam(id) || p["teamKnown"] == false {
                continue;
            }
            let src = &raw["allplayers"][id];
            if !src.is_object() {
                continue;
            }
            if self.players[id].is_null() {
                if self.players.as_object().is_some_and(|m| m.len() >= 64) {
                    continue;
                }
                let roster =
                    ["A", "B"].map(|k| list(&cfg["teams"][k]["roster"]).iter().any(|v| v == id));
                let a = if roster[0] != roster[1] {
                    roster[0]
                } else {
                    p["team"]
                        == f["teamSides"]
                            .get("A")
                            .unwrap_or(&cfg["teams"]["A"]["side"])
                            .clone()
                };
                self.players[id] = json!({"team":slot(a),"stats":{}});
            }
            let pl = &mut self.players[id];
            pl["name"] = json!(text(
                if s(&src["name"]).is_empty() {
                    &p["name"]
                } else {
                    &src["name"]
                },
                160
            ));
            for (k, v) in entries(&numeric(&src["match_stats"])) {
                pl["stats"][k] = v.clone()
            }
            let gear = loadout(src);
            let index = r
                .players
                .iter()
                .position(|row| row.id == id)
                .unwrap_or_else(|| {
                    r.players.push(RoundPlayer {
                        id: id.into(),
                        team: s(&pl["team"]).into(),
                        side: s(&p["team"]).into(),
                        first: gear.clone(),
                        stats: json!({}),
                        ..Default::default()
                    });
                    r.players.len() - 1
                });
            let row = &mut r.players[index];
            if !r.live && !over && state == "freezetime" {
                row.baseline = numeric(&src["match_stats"]);
                row.first = gear.clone()
            }
            row.last = gear;
            let hp = src["state"]["health"].as_f64();
            let ended = hp.is_some() && (over || (r.live && hp == Some(0.)));
            for (k, v) in
                entries(&numeric(&src["state"])).filter(|(key, _)| key.starts_with("round_"))
            {
                row.stats[k] = val(n(&row.stats[k]).max(n(v)));
                if ended {
                    row.fields.insert(k.clone());
                }
            }
            if ended {
                row.hp = hp
            }
            row.final_stats = pl["stats"].clone();
        }
        if !over && r.live {
            let alive: Vec<_> = list(&f["players"])
                .iter()
                .filter(|p| {
                    p["teamKnown"] != false
                        && n(&p["hp"]) > 0.
                        && !self.players[s(&p["id"])].is_null()
                })
                .collect();
            for k in ["A", "B"] {
                let members: Vec<_> = alive
                    .iter()
                    .filter(|p| self.players[s(&p["id"])]["team"] == k)
                    .collect();
                if members.len() == 1
                    && alive.len() > 1
                    && !r.clutches.iter().any(|c| c["team"] == k)
                {
                    r.clutches.push(
                        json!({"steamId":members[0]["id"],"team":k,"opponents":alive.len()-1}),
                    )
                }
            }
        }
        if !done {
            return None;
        }
        self.done = true;
        Some(self.finish(f, now))
    }
    fn round(&self, outcome: &V, totals: &V) -> V {
        let number = i(&outcome["round"]);
        let empty = Round::default();
        let r = self.rounds.get(&number).unwrap_or(&empty);
        let kills: Vec<_> = self
            .events
            .iter()
            .filter(|e| e["round"] == number && e["source"] == "hlae")
            .collect();
        let mut players = vec![];
        for p in &r.players {
            let delta = |key: &str| {
                count(&p.baseline[key])
                    .zip(count(&p.final_stats[key]))
                    .filter(|(a, b)| b >= a)
                    .map(|(a, b)| b - a)
            };
            let metric = |key: &str| {
                if p.fields.contains(key) {
                    count(&p.stats[key])
                } else {
                    None
                }
            };
            let survived = if r.ended { p.hp.map(|h| h > 0.) } else { None };
            let death = kills.iter().find(|e| e["victim"]["steamId"] == p.id);
            let traded = death.is_some_and(|d| {
                kills.iter().any(|e| {
                    e["victim"]["steamId"] == d["attacker"]["steamId"]
                        && e["attacker"]["team"] == p.team
                        && (0..=5000).contains(&(i(&e["timestamp"]) - i(&d["timestamp"])))
                })
            });
            let k = count(&p.stats["round_kills"]).or_else(|| delta("kills"));
            let assists = delta("assists");
            let observed = r.freeze && p.baseline.is_object();
            let event_kills = kills
                .iter()
                .filter(|e| e["attacker"]["steamId"] == p.id && e["victim"]["team"] != p.team)
                .count();
            let kast =
                k.unwrap_or(0) > 0 || assists.unwrap_or(0) > 0 || survived == Some(true) || traded;
            players.push(json!({"steamId":p.id,"team":p.team,"side":p.side,"kills":k,"deaths":delta("deaths"),"assists":assists,"headshots":metric("round_killhs"),"damage":metric("round_totaldmg"),"survived":survived,"traded":traded.then_some(true),"kast":kast.then_some(true),"observedFromFreeze":observed,"complete":observed&&r.live&&survived.is_some(),"eventKills":event_kills,"gameRoundStats":p.stats,"startLoadout":p.first,"endLoadout":p.last}))
        }
        let event_complete = players.len() >= 2
            && !self.truncated
            && players.iter().all(|p| {
                p["complete"] == true && !p["kills"].is_null() && p["kills"] == p["eventKills"]
            });
        if event_complete {
            for p in &mut players {
                if p["kast"].is_null() && !p["assists"].is_null() && !p["survived"].is_null() {
                    p["kast"] = json!(false)
                }
                if p["traded"].is_null() && i(&p["deaths"]) > 0 {
                    p["traded"] = json!(false)
                }
            }
        }
        let mut row = outcome.clone();
        row["durationMs"] = json!(r.start.zip(r.end).map(|(a, b)| b - a));
        row["observedFromFreeze"] = json!(r.freeze);
        row["complete"] =
            json!(!players.is_empty() && players.iter().all(|p| p["complete"] == true));
        row["economy"] = list(&totals["economy"])
            .iter()
            .find(|v| v["round"] == number)
            .cloned()
            .unwrap_or_else(|| json!({"A":null,"B":null}));
        row["players"] = V::Array(players);
        row["kills"] = V::Array(kills.into_iter().map(public_event).collect());
        row["eventCoverageComplete"] = json!(event_complete);
        row["clutches"] = V::Array(
            r.clutches
                .iter()
                .map(|c| {
                    let mut out = c.clone();
                    out["won"] = json!(outcome["winner"].as_str().map(|w| c["team"] == w));
                    out
                })
                .collect(),
        );
        row
    }
    fn player(&self, id: &str, team: &str, rounds: &[V], completed: i64, result: &V) -> Option<V> {
        let cfg = &self.settings;
        let p = &self.players[id];
        let profile = list(&cfg["library"]["players"])
            .iter()
            .find(|v| v["steamId"] == id)
            .unwrap_or(&V::Null);
        if profile["isCoach"] == true {
            return None;
        }
        let rows: Vec<_> = rounds
            .iter()
            .filter_map(|r| list(&r["players"]).iter().find(|p| p["steamId"] == id))
            .collect();
        let complete = completed > 0
            && rows.len() as i64 == completed
            && rows.iter().all(|p| p["complete"] == true);
        let known = |key: &str| complete && rows.iter().all(|p| !p[key].is_null());
        let sum = |key: &str| rows.iter().map(|p| i(&p[key])).sum::<i64>();
        let data = &p["stats"];
        let kills = count(&data["kills"]);
        let deaths = count(&data["deaths"]);
        let assists = count(&data["assists"]);
        let damage = known("damage").then(|| sum("damage"));
        let hs = known("headshots").then(|| sum("headshots"));
        let event_complete = complete
            && rounds.len() as i64 == completed
            && rounds.iter().all(|r| r["eventCoverageComplete"] == true);
        let own: Vec<_> = self
            .events
            .iter()
            .filter(|e| {
                e["source"] == "hlae"
                    && e["attacker"]["steamId"] == id
                    && e["victim"]["team"] != team
            })
            .collect();
        let mut weapons = json!({});
        for e in &own {
            let w = s(&e["weapon"]);
            weapons[w] = json!(i(&weapons[w]) + 1)
        }
        let flags = |key: &str| own.iter().filter(|e| e[key] == true).count();
        let opening = |key: &str| {
            event_complete.then(|| {
                rounds
                    .iter()
                    .filter(|r| r["kills"][0][key]["steamId"] == id)
                    .count()
            })
        };
        let mut multi = V::Null;
        if known("kills") {
            for k in 1..=5 {
                multi[k.to_string()] =
                    json!(rows.iter().filter(|p| i(&p["kills"]).min(5) == k).count())
            }
        }
        let survived =
            known("survived").then(|| rows.iter().filter(|p| p["survived"] == true).count());
        let kast = known("kast").then(|| rows.iter().filter(|p| p["kast"] == true).count() as i64);
        let name = [
            s(&cfg["players"][id]["name"]),
            s(&profile["name"]),
            s(&p["name"]),
            s(&result["name"]),
        ]
        .into_iter()
        .find(|v| !v.is_empty())
        .unwrap_or(id);
        let stats = json!({"kills":kills,"deaths":deaths,"assists":assists,"kdRatio":ratio(kills,deaths,false),"mvps":count(&data["mvps"]),"score":data["score"],"roundsPlayed":complete.then_some(completed),"damage":damage,"adr":ratio(damage,Some(completed),false),"headshots":hs,"headshotPercent":ratio(hs,kills,true),"survivedRounds":survived,"kastPercent":ratio(kast,Some(completed),true),"multiKillRounds":multi,"openingKills":opening("attacker"),"openingDeaths":opening("victim"),"weaponKills":event_complete.then_some(&weapons),"utilityDamage":null,"enemiesFlashed":null,"accuracyPercent":null,"hltvRating":null});
        let clutches: Vec<_> = rounds
            .iter()
            .flat_map(|r| list(&r["clutches"]))
            .filter(|c| c["steamId"] == id)
            .collect();
        let observed = json!({"damage":sum("damage"),"headshots":sum("headshots"),"killsWithEvents":own.len(),"weaponKills":weapons,"wallbangKills":flags("wallbang"),"noScopeKills":flags("noScope"),"smokeKills":flags("throughSmoke"),"blindKills":flags("attackerBlind"),"airborneKills":flags("airborne"),"flashAssists":self.events.iter().filter(|e|e["assist"]["steamId"]==id&&e["flashAssist"]==true).count(),"clutchAttempts":clutches.len(),"clutchWins":clutches.iter().filter(|c|c["won"]==true).count()});
        Some(
            json!({"steamId":id,"name":name,"gameName":if s(&p["name"]).is_empty(){s(&result["name"])}else{s(&p["name"])},"realName":text(&profile["realName"],160),"country":text(&profile["country"],80),"team":team,"isCoach":false,"stats":stats,"gameMatchStats":if data.is_null(){json!({})}else{data.clone()},"coverage":{"roundsObserved":rows.len(),"roundsComplete":rows.iter().filter(|p|p["complete"]==true).count(),"completeMap":complete,"completeKillEvents":event_complete},"observed":observed}),
        )
    }
    fn finish(&self, f: &V, now: i64) -> V {
        let totals = &f["results"];
        let cfg = &self.settings;
        let completed = i(&f["score"]["CT"]) + i(&f["score"]["T"]);
        let rounds: Vec<_> = list(&totals["rounds"])
            .iter()
            .map(|outcome| self.round(outcome, totals))
            .collect();
        let mut ids: Vec<_> = entries(&self.players).map(|(id, _)| id.as_str()).collect();
        for p in list(&totals["players"]) {
            let id = s(&p["id"]);
            if ids.len() < 64 && !ids.contains(&id) {
                ids.push(id)
            }
        }
        let teams=["A","B"].map(|k|{
            let config=&cfg["teams"][k];let mut players=vec![];
            for &id in &ids{
                let result=list(&totals["players"]).iter().find(|p|p["id"]==id).unwrap_or(&V::Null);
                if result.get("team").unwrap_or(&self.players[id]["team"])!=k{continue}
                if let Some(row)=self.player(id,k,&rounds,completed,result){players.push(row)}
            }
            let mut coaches=vec![];let assigned=s(&cfg["broadcast"]["coaches"][k]["steamId"]);
            for value in list(&config["roster"]).iter().chain(std::iter::once(&cfg["broadcast"]["coaches"][k]["steamId"])){
                let id=s(value);if !steam(id)||coaches.iter().any(|c:&V|c["steamId"]==id){continue}
                let p=list(&cfg["library"]["players"]).iter().find(|p|p["steamId"]==id).unwrap_or(&V::Null);
                if p["isCoach"]==true||id==assigned{coaches.push(json!({"steamId":id,"name":s(&p["name"]),"isCoach":true}))}
            }
            json!({"slot":k,"id":if s(&config["poolId"]).is_empty(){k}else{s(&config["poolId"])},"name":config["name"],"gameName":s(&f["teamNames"][s(&f["teamSides"][k])]),"short":config["short"],"roster":list(&config["roster"]),"players":players,"coaches":coaches})
        });
        let a = i(&f["score"][s(&f["teamSides"]["A"])]);
        let b = i(&f["score"][s(&f["teamSides"]["B"])]);
        let (veto, series) = veto_rows(cfg, f);
        let number = veto
            .iter()
            .filter(|r| r["action"] != "ban")
            .position(|r| rules::map_name(&r["map"]) == self.map)
            .map(|idx| idx + 1);
        let coverage = json!({"sawLiveMap":self.live,"roundsObserved":rounds.iter().filter(|r|!list(&r["players"]).is_empty()).count(),"roundsComplete":rounds.iter().filter(|r|r["complete"]==true).count(),"completeMap":rounds.len()as i64==completed&&rounds.iter().all(|r|r["complete"]==true),"eventsObserved":self.events.len(),"eventsTruncated":self.truncated,"unavailableMetrics":["utilityDamage","enemiesFlashed","accuracyPercent","hltvRating"]});
        let mut out = json!({"format":"fluent-match-result","version":1,"matchId":self.match_id,"reportId":self.id,"event":"map.finished","generatedAt":iso(now),"competition":{"event":cfg["event"],"stage":cfg["stage"],"bestOf":cfg["matchRules"]["bestOf"],"seriesScore":series,"maps":veto},"map":{"id":self.id,"name":f["map"],"number":number,"score":{"A":a,"B":b,"CT":f["score"]["CT"],"T":f["score"]["T"]},"finalSides":f["teamSides"],"winner":(a!=b).then_some(slot(a>b)),"roundsPlayed":completed,"durationMs":totals["durationMs"],"firstObservedAt":iso(self.first),"startedAt":self.started.map(iso),"finishedAt":iso(now)},"coverage":coverage});
        out["teams"] = V::Array(teams.into());
        out["rounds"] = V::Array(rounds);
        out["events"] = V::Array(self.events.iter().map(public_event).collect());
        out
    }
}
fn public_event(v: &V) -> V {
    let mut out = v.clone();
    out.as_object_mut().unwrap().remove("timestamp");
    out
}
fn veto_rows(cfg: &V, f: &V) -> (Vec<V>, V) {
    let mut wins = [0, 0];
    let sync = cfg["mapScoreSync"] == true;
    let rows=list(&cfg["veto"]).iter().enumerate().map(|(idx,row)|{
        let live=&f["mapSeries"][idx];let source=if sync&&row["action"]!="ban"&&live.is_object()&&live["action"]!="ban"&&rules::map_name(&live["map"])==rules::map_name(&row["map"]){live}else{row};
        if sync&&row["action"]!="ban"&&source["state"]=="complete"&&source["resultKnown"]!=false{
            if let Some((a,b))=s(&source["score"]).split_once([':','：','-']){
                if let (Ok(a),Ok(b))=(a.trim().parse::<u32>(),b.trim().parse::<u32>()){if a!=b{wins[(b>a)as usize]+=1}}
            }
        }
        json!({"map":row["map"],"action":row["action"].as_str().unwrap_or("pick"),"picker":row["pickerKey"].as_str().unwrap_or(s(&row["picker"])),"score":source["score"],"state":source["state"],"resultKnown":source["resultKnown"]!=false})
    }).collect();
    let score = if wins == [0, 0] {
        json!({"A":cfg["teams"]["A"]["series"],"B":cfg["teams"]["B"]["series"]})
    } else {
        json!({"A":wins[0],"B":wins[1]})
    };
    (rows, score)
}
