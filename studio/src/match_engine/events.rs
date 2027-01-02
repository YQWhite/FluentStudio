use super::*;

fn identity(p: &V) -> V {
    json!({"id":p["id"],"name":p["name"],"team":p["team"]})
}
impl Engine {
    fn append(&mut self, event: V) {
        let events = self.events.as_array_mut().unwrap();
        events.push(event);
        if events.len() > 5 {
            events.remove(0);
        }
        self.queue.push(("events".into(), self.events.clone()))
    }
    pub(super) fn dropped(&mut self, p: V, now: i64) {
        self.append(json!({"type":"disconnect","id":format!("disconnect-{}",Uuid::new_v4()),"player":identity(&p),"time":now,"expiresAt":now+6500}))
    }
    pub fn disconnect(&mut self, id: &str, now: i64) {
        if let Some(p) = self.disconnects.confirm(id, now) {
            self.dropped(p, now)
        }
    }
    pub fn kill(&mut self, input: &V, now: i64) -> Result<V, String> {
        let lookup = |key: &str| -> Result<V, String> {
            let id = s(&input[key]);
            if !(steam(id)
                || (self.is_demo
                    && id.len() == 6
                    && id.starts_with("demo-")
                    && id.as_bytes()[5].is_ascii_digit()))
            {
                return Err("击杀事件需要 SteamID64，不能使用昵称匹配".into());
            }
            list(&self.frame["players"])
                .iter()
                .find(|p| p["id"] == id)
                .map(identity)
                .ok_or_else(|| "事件选手不在当前 GSI 对局中".to_string())
        };
        let w = s(&input["weapon"]);
        if !(1..=40).contains(&w.len())
            || !w
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
        {
            return Err("武器标识无效".into());
        }
        let mut id = string(&input["id"]);
        if id.is_empty() {
            id = format!(
                "{now}-{}-{}",
                s(&input["attackerSteamId"]),
                s(&input["victimSteamId"])
            )
        }
        if id.encode_utf16().count() > 160 {
            return Err("事件标识过长".into());
        }
        let mut e = json!({"id":id,"attacker":lookup("attackerSteamId")?,"victim":lookup("victimSteamId")?,"assist":if !input["assistSteamId"].is_null()&&input["assistSteamId"]!=""{lookup("assistSteamId")?}else{V::Null},"weapon":w,"time":now,"expiresAt":now+6500});
        for k in [
            "headshot",
            "wallbang",
            "noScope",
            "throughSmoke",
            "attackerBlind",
            "flashAssist",
            "airborne",
        ] {
            e[k] = json!(input[k] == true)
        }
        if !list(&self.events).iter().any(|item| item["id"] == id) {
            self.append(e.clone())
        }
        Ok(e)
    }
}

#[derive(Default)]
struct Entry {
    player: V,
    reported: bool,
    absent: Option<i64>,
    stable: bool,
    ambiguous: bool,
}
#[derive(Default)]
pub(super) struct Disconnects {
    source: String,
    last: i64,
    round: i64,
    entries: HashMap<String, Entry>,
    order: Vec<String>,
}
impl Disconnects {
    fn confirm(&mut self, id: &str, now: i64) -> Option<V> {
        let e = self.entries.get_mut(id)?;
        if e.reported || now - self.last >= 6000 {
            return None;
        }
        e.reported = true;
        Some(e.player.clone())
    }
    pub(super) fn observe(&mut self, f: &V, raw: &V, coaches: &HashSet<&str>, now: i64) -> Vec<V> {
        let current: Vec<_> = list(&f["players"])
            .iter()
            .filter(|p| {
                p["teamKnown"] == true && steam(s(&p["id"])) && !coaches.contains(s(&p["id"]))
            })
            .collect();
        if current.is_empty()
            || f["map"] == "unknown"
            || f["mapPhase"] != "live"
            || !raw["allplayers"].is_object()
        {
            *self = Self::default();
            return vec![];
        }
        let key = format!("{}:{}", s(&f["map"]), s(&f["providerId"]));
        let round = i(&f["roundIndex"]);
        if key != self.source || now - self.last >= 6000 || round < self.round {
            *self = Self::default()
        }
        self.source = key;
        self.last = now;
        self.round = round;
        let ids: HashSet<_> = current.iter().map(|p| s(&p["id"])).collect();
        let replaced = ids.iter().any(|id| !self.entries.contains_key(*id));
        self.entries.retain(|id, e| {
            ids.contains(id.as_str())
                || (!coaches.contains(id.as_str())
                    && raw["allplayers"].get(id).is_none()
                    && !e.absent.is_some_and(|t| now - t > 12000))
        });
        self.order.retain(|id| self.entries.contains_key(id));
        let missing = self
            .entries
            .iter()
            .filter(|(id, e)| !ids.contains(id.as_str()) && !e.reported)
            .count();
        let mut dropped = vec![];
        for id in &self.order {
            if ids.contains(id.as_str()) {
                continue;
            }
            let e = self.entries.get_mut(id).unwrap();
            e.ambiguous |= replaced || missing > 2 || ids.len() < missing || !e.stable;
            if now - *e.absent.get_or_insert(now) >= 1500 && !e.ambiguous && !e.reported {
                e.reported = true;
                dropped.push(e.player.clone())
            }
        }
        for player in current {
            let id = s(&player["id"]);
            if let Some(e) = self.entries.get_mut(id) {
                if e.absent.is_none() {
                    e.stable = true;
                    e.player = identity(player);
                    continue;
                }
            } else {
                self.order.push(id.to_owned())
            }
            self.entries.insert(
                id.to_owned(),
                Entry {
                    player: identity(player),
                    ..Entry::default()
                },
            );
        }
        dropped
    }
}
