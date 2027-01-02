use super::*;
use std::collections::{HashSet, VecDeque};
fn i(v: &V) -> i64 {
    v.as_i64().unwrap_or_default()
}
fn side(v: &V) -> V {
    if matches!(s(v), "T" | "CT") {
        v.clone()
    } else {
        V::Null
    }
}
fn clean(v: &V, len: usize) -> String {
    s(v).chars().take(len).collect()
}
fn player(p: &V, settings: &V) -> String {
    let custom = clean(&settings["players"][s(&p["id"])]["name"], 80);
    if !custom.is_empty() {
        return custom;
    }
    let name = clean(&p["name"], 80);
    if name.is_empty() {
        "选手".into()
    } else {
        name
    }
}
fn slot<'a>(f: &V, settings: &V, faction: &str) -> &'a str {
    let mut a_ct = settings["teams"]["A"]["side"] != "T";
    if settings["matchRules"]["autoSides"] != false {
        if matches!(s(&f["teamSides"]["A"]), "CT" | "T") {
            a_ct = f["teamSides"]["A"] == "CT"
        } else {
            let half = settings["matchRules"]["regulationHalf"]
                .as_i64()
                .unwrap_or(12)
                .clamp(1, 100);
            let overtime = settings["matchRules"]["overtimeHalf"]
                .as_i64()
                .unwrap_or(3)
                .clamp(1, 100);
            let index = f["roundIndex"]
                .as_i64()
                .unwrap_or(i(&f["round"]).clamp(1, 999) - 1)
                .clamp(0, 999);
            let swaps = if index < half {
                0
            } else if index < 2 * half {
                1
            } else {
                1 + (index - 2 * half + overtime) / (overtime * 2)
            };
            a_ct ^= swaps % 2 == 1;
        }
    }
    if a_ct == (faction == "CT") {
        "A"
    } else {
        "B"
    }
}
fn name(f: &V, settings: &V, team: &str) -> String {
    let key = slot(f, settings, team);
    for v in [&settings["teams"][key]["name"], &f["teamNames"][team]] {
        if !s(v).is_empty() {
            return clean(v, 80);
        }
    }
    team.into()
}
fn vec3(v: &V) -> V {
    if arr(v).len() == 3 && arr(v).iter().all(V::is_number) {
        v.clone()
    } else {
        V::Null
    }
}
fn numeric(v: &V) -> V {
    if v.is_number() {
        v.clone()
    } else {
        json!(0)
    }
}
fn frame(f: &V) -> V {
    let mut out = json!({"map":clean(&f["map"],64),"round":i(&f["round"]).clamp(1,999)});
    for k in ["phase", "roundState", "mapPhase", "observed", "bombCarrier"] {
        out[k] = json!(clean(&f[k], 40))
    }
    for k in ["countdown", "clockAt", "receivedAt"] {
        out[k] = numeric(&f[k])
    }
    let b = &f["bomb"];
    out["bomb"] = if b.is_null() {
        V::Null
    } else {
        json!({"state":clean(&b["state"],32),"player":clean(&b["player"],40),"position":vec3(&b["position"]),"countdown":numeric(&b["countdown"]),"explosionEndsAt":numeric(&b["explosionEndsAt"]),"explosionDuration":numeric(&b["explosionDuration"]),"explosionEstimated":b["explosionEstimated"]==true})
    };
    out["players"]=V::Array(arr(&f["players"]).iter().take(16).map(|p|{
 let weapons=arr(&p["weapons"]).iter().filter(|w|w["active"]==true).take(2).map(|w|json!({"name":clean(&w["name"],40),"type":clean(&w["type"],24),"active":true})).collect::<Vec<_>>();
 json!({"id":clean(&p["id"],40),"team":side(&p["team"]),"teamKnown":p["teamKnown"]!=false,"slot":numeric(&p["slot"]),"hp":numeric(&p["hp"]),"burning":numeric(&p["burning"]),"position":vec3(&p["position"]),"forward":vec3(&p["forward"]),"weapons":weapons})
 }).collect());
    out["grenades"]=V::Array(arr(&f["grenades"]).iter().take(64).map(|g|json!({"id":clean(&g["id"],48),"owner":clean(&g["owner"],40),"ownerSide":side(&g["ownerSide"]),"type":clean(&g["type"],32),"position":vec3(&g["position"]),"velocity":vec3(&g["velocity"]),"detonated":g["detonated"]==true,"lifetime":numeric(&g["lifetime"]),"effecttime":numeric(&g["effecttime"]),"lifetimeKnown":g["lifetimeKnown"]==true,"effecttimeKnown":g["effecttimeKnown"]==true,"flames":arr(&g["flames"]).iter().take(40).map(vec3).filter(|p|!p.is_null()).collect::<Vec<_>>() })).collect());
    out
}
#[derive(Default)]
pub(super) struct Game {
    events: VecDeque<V>,
    seen: VecDeque<V>,
    kills: HashMap<String, i64>,
    serial: u64,
    map: String,
    round: i64,
    warm: bool,
    started: bool,
    ended: bool,
    provider: String,
    pause: String,
    bombs: HashSet<String>,
}
impl Game {
    pub fn reset(&mut self) {
        *self = Game {
            serial: self.serial,
            ..Default::default()
        }
    }
    fn append(&mut self, kind: &str, title: &str, t: i64, detail: &str, additional: V) {
        self.serial += 1;
        let mut event =
            json!({"id":self.serial,"at":t,"round":self.round,"kind":kind,"text":title});
        if !detail.is_empty() {
            event["detail"] = json!(detail)
        }
        if let V::Object(extra) = additional {
            event.as_object_mut().unwrap().extend(extra)
        }
        self.events.push_front(event);
        if self.events.len() > 140 {
            let index = self
                .events
                .iter()
                .rposition(|e| !matches!(s(&e["kind"]), "round-start" | "round-end"))
                .unwrap_or(140);
            self.events.remove(index);
        }
    }
    fn finish(&mut self, t: i64, winner: &str, f: &V, c: &V) {
        if self.ended || self.round == 0 {
            return;
        }
        let detail = if matches!(winner, "CT" | "T") {
            format!("{} 获胜", name(f, c, winner))
        } else {
            String::new()
        };
        self.append(
            "round-end",
            &format!("第 {} 回合结束", self.round),
            t,
            &detail,
            V::Null,
        );
        self.ended = true
    }
    pub fn update(&mut self, f: &V, c: &V, raw: &V, t: i64) {
        let next = i(&f["round"]).clamp(1, 999);
        let map = clean(&f["map"], 64);
        let provider = clean(&f["providerId"], 40);
        if map.is_empty() || map == "unknown" {
            return;
        }
        let phase = s(&f["phase"]);
        let map_phase = s(&f["mapPhase"]);
        let round_state = s(&f["roundState"]);
        let warm = [phase, map_phase]
            .iter()
            .any(|p| matches!(*p, "warmup" | "waiting"));
        let score = i(&f["score"]["CT"]) + i(&f["score"]["T"]);
        if self.map != map
            || !self.provider.is_empty() && !provider.is_empty() && self.provider != provider
            || warm && !self.warm
            || !warm && next == 1 && self.round > 1 && score == 0
        {
            self.reset()
        }
        self.map = map;
        if !provider.is_empty() {
            self.provider = provider
        }
        self.warm = warm;
        if warm {
            return;
        }
        let final_map = map_phase == "gameover" || phase == "gameover";
        let over = final_map
            || round_state == "over"
            || matches!(phase, "over" | "intermission")
            || map_phase == "intermission";
        let winner_at = |round: i64| {
            let v = s(&raw["map"]["round_wins"][round.to_string()]).to_ascii_lowercase();
            if v.starts_with("ct_win_") {
                "CT"
            } else if v.starts_with("t_win_") {
                "T"
            } else {
                ""
            }
        };
        if !over && next > self.round {
            let prior = winner_at(self.round);
            if self.started || !prior.is_empty() {
                self.finish(t, prior, f, c)
            }
            self.round = next;
            self.events.retain(|e| i(&e["round"]) > next - 20);
            self.started = false;
            self.ended = false;
            self.bombs.clear()
        } else if over && self.round == 0 {
            self.round = score.max(i(&f["roundIndex"])).clamp(1, 999)
        }
        let pause = match phase {
            "paused" | "technical" | "technical_timeout" | "timeout_technical" => "technical",
            "timeout_ct" => "CT",
            "timeout_t" => "T",
            _ if phase.starts_with("timeout") => "timeout",
            _ => "",
        };
        if !over
            && pause.is_empty()
            && !self.started
            && !self.ended
            && (matches!(
                phase,
                "live" | "plant" | "planting" | "bomb" | "defusing" | "defuse"
            ) || round_state == "live")
        {
            self.append(
                "round-start",
                &format!("第 {} 回合开始", self.round),
                t,
                "",
                V::Null,
            );
            self.started = true
        }
        if pause != self.pause {
            let text = match pause {
                "technical" => "技术暂停".into(),
                "CT" | "T" => format!("{} 战术暂停", name(f, c, pause)),
                "timeout" => "比赛暂停".into(),
                _ => "暂停结束".into(),
            };
            self.append(
                if pause.is_empty() { "resume" } else { "pause" },
                &text,
                t,
                "",
                V::Null,
            );
            self.pause = pause.into()
        }
        let bomb = f["bomb"]["state"].as_str().unwrap_or(match phase {
            "bomb" => "planted",
            "defuse" => "defusing",
            _ => "",
        });
        if self.round > 0 && !self.ended {
            for (state, label) in [
                ("planted", "炸弹已安放"),
                ("defusing", "正在拆除炸弹"),
                ("defused", "炸弹已拆除"),
                ("exploded", "炸弹已引爆"),
            ] {
                if (state == bomb || state == "planted" && bomb == "defusing")
                    && self.bombs.insert(state.into())
                {
                    self.append("bomb", label, t, "", V::Null)
                }
            }
        }
        let mut present = HashSet::new();
        for p in arr(&f["players"]) {
            let sid = s(&p["id"]);
            if sid.is_empty()
                || raw["allplayers"].is_object()
                    && !raw["allplayers"][sid]["match_stats"]["kills"].is_i64()
            {
                continue;
            }
            let Some(k) = p["kills"].as_i64().filter(|k| *k >= 0) else {
                continue;
            };
            present.insert(sid);
            let Some(prior) = self.kills.insert(sid.into(), k) else {
                continue;
            };
            let mut delta = k - prior;
            if !(1..=5).contains(&delta) || self.round == 0 || !self.started && self.ended {
                continue;
            }
            for e in &mut self.events {
                if delta > 0
                    && e["round"] == self.round
                    && e["attacker"] == sid
                    && i(&e["unmatched"]) > 0
                    && t.abs_diff(i(&e["at"])) <= 2000
                {
                    delta -= 1;
                    e["unmatched"] = json!(0)
                }
            }
            if delta > 0 {
                self.append(
                    "kill",
                    &format!("{} 完成击杀", player(p, c)),
                    t,
                    &inferred(delta),
                    json!({"attacker":sid,"inferred":delta}),
                )
            }
        }
        if self.kills.len() > 64 {
            self.kills.retain(|id, _| present.contains(id.as_str()))
        }
        let mut winner = s(&f["winner"]);
        if winner.is_empty() {
            winner = winner_at(self.round)
        }
        if over && (final_map || !winner.is_empty()) {
            self.finish(t, winner, f, c)
        }
    }
    pub fn exact(&mut self, event: &V, c: &V) {
        if self.round == 0
            || !event["attacker"].is_object()
            || !event["victim"].is_object()
            || self.seen.contains(&event["id"])
        {
            return;
        }
        self.seen.push_front(event["id"].clone());
        self.seen.truncate(200);
        let attacker = &event["attacker"];
        let victim = &event["victim"];
        let time = i(&event["time"]);
        let found = self.events.iter().position(|e| {
            i(&e["inferred"]) > 0
                && e["attacker"] == attacker["id"]
                && e["round"] == self.round
                && time.abs_diff(i(&e["at"])) <= 2000
        });
        if let Some(index) = found {
            let remaining = i(&self.events[index]["inferred"]) - 1;
            if remaining > 0 {
                self.events[index]["inferred"] = json!(remaining);
                self.events[index]["detail"] = json!(inferred(remaining))
            } else {
                self.events.remove(index);
            }
        }
        let flags = [
            "flashAssist",
            "headshot",
            "wallbang",
            "noScope",
            "throughSmoke",
            "attackerBlind",
            "airborne",
        ]
        .into_iter()
        .filter(|k| event[k] == true && (*k != "flashAssist" || event["assist"].is_object()))
        .collect::<Vec<_>>();
        let view = |p: &V| {
            if p.is_object() {
                json!({"name":player(p,c),"side":side(&p["team"])})
            } else {
                V::Null
            }
        };
        let kill = json!({"attacker":view(attacker),"victim":view(victim),"assist":view(&event["assist"]),"weapon":clean(&event["weapon"],40),"flags":flags});
        let detail = format!(
            "{}{}",
            s(&kill["weapon"]).to_uppercase(),
            if event["headshot"] == true {
                " · 爆头"
            } else {
                ""
            }
        );
        self.append(
            "kill",
            &format!("{} 击杀 {}", player(attacker, c), player(victim, c)),
            time,
            &detail,
            json!({"attacker":attacker["id"],"unmatched":if found.is_some(){0}else{1},"kill":kill}),
        )
    }
    pub fn snapshot(&self, f: &V, c: &V, status: &V) -> V {
        let connected = status["connected"] == true && f["map"] != "unknown";
        let mut teams = json!({});
        for side in ["CT", "T"] {
            let key = slot(f, c, side);
            let score = f["roundDisplayScore"].get(key).unwrap_or(&f["score"][side]);
            teams[side] = json!({"name":name(f,c,side),"score":if connected{i(score)}else{0}})
        }
        let mut events = vec![];
        for e in &self.events {
            events.push(select(
                e,
                &["id", "at", "round", "kind", "text", "detail", "kill"],
            ))
        }
        json!({"connected":connected,"mode":status["mode"],"map":if connected{clean(&f["map"],64)}else{"unknown".into()},"round":if connected{Some(if self.round==0{i(&f["round"]).clamp(1,999)}else{self.round})}else{None},"teams":teams,"match":if connected{frame(f)}else{V::Null},"settings":{"radar":{"fps":30,"effects":true,"quality":"balanced","opacity":1},"broadcast":select(&c["broadcast"],&["ctColor","tColor","motion"])},"events":events})
    }
}
fn inferred(n: i64) -> String {
    if n > 1 {
        format!("{n} 次击杀 · GSI")
    } else {
        "GSI".into()
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn timeline() {
        let mut g = Game::default();
        let mut f = json!({"map":"de_nuke","phase":"live","round":3,"players":[{"id":"a","team":"CT","name":"A","kills":3,"money":50}],"score":{"CT":1,"T":1}});
        let c = json!({});
        let raw = json!({});
        g.update(&f, &c, &raw, 1000);
        f["players"][0]["kills"] = json!(4);
        g.update(&f, &c, &raw, 1200);
        let kill = json!({"id":"k","time":1700,"attacker":{"id":"a","name":"A","team":"CT"},"victim":{"id":"b","name":"B","team":"T"},"weapon":"awp","headshot":true});
        g.exact(&kill, &c);
        g.exact(&kill, &c);
        for (i, phase) in ["bomb", "paused", "paused", "bomb", "over"]
            .iter()
            .enumerate()
        {
            f["phase"] = json!(phase);
            if *phase == "over" {
                f["round"] = json!(4);
                f["winner"] = json!("CT")
            }
            g.update(&f, &c, &raw, 2000 + i as i64)
        }
        let v = g.snapshot(&f, &c, &json!({"connected":true,"mode":"live"}));
        assert_eq!(v["round"], 3);
        assert_eq!(v["events"][0]["kind"], "round-end");
        assert_eq!(arr(&v["events"]).len(), 6);
        assert!(!v.to_string().contains("money"));
        assert!(!v.to_string().contains("unmatched"));
        assert!(!v.to_string().contains("inferred"))
    }
}
