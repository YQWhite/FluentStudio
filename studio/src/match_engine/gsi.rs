use super::*;
pub(super) fn empty(now: i64) -> V {
    json!({"map":"de_mirage","round":0,"roundIndex":0,"mapPhase":"waiting","teamNames":{"CT":"","T":""},"phase":"waiting","countdown":0,"clockAt":now,"score":{"CT":0,"T":0},"players":[],"grenades":[],"bomb":null,"observed":"","history":[],"winner":null,"roundState":"","teamStats":{"CT":{"losses":null,"timeouts":null},"T":{"losses":null,"timeouts":null}},"receivedAt":0})
}
pub(super) fn exclude(raw: &mut V, ids: &HashSet<&str>) {
    if ids.is_empty() {
        return;
    }
    if let Some(players) = raw["allplayers"].as_object_mut() {
        players.retain(|id, _| !ids.contains(id.as_str()))
    }
    if ids.contains(s(&raw["player"]["steamid"])) {
        raw.as_object_mut().unwrap().remove("player");
    }
}
pub(super) fn identity(value: &V, grenade: bool) -> String {
    let text = string(value);
    let id = text.trim();
    if id.bytes().all(|b| b == b'0')
        || matches!(
            id.to_ascii_lowercase().as_str(),
            "-1" | "none" | "null" | "undefined" | "unknown"
        )
        || (grenade && id.bytes().all(|b| b.is_ascii_digit()) && !steam(id))
    {
        String::new()
    } else {
        id.into()
    }
}
fn position(v: &V) -> V {
    let mut data = Vec::with_capacity(3);
    if v.is_array() {
        for a in list(v).iter().take(3) {
            if a.is_number() {
                data.push(a.clone())
            }
        }
    } else if let Some(text) = v.as_str() {
        for a in text.split(',').take(3) {
            let x = a.trim();
            if x.is_empty() {
                data.push(json!(0))
            } else if let Ok(a) = x.parse::<f64>() {
                if a.is_finite() {
                    data.push(val(a))
                }
            }
        }
    }
    if data.len() == 3 {
        V::Array(data)
    } else {
        V::Null
    }
}
// JS enumerates integer keys first, even if Valve sends them out of order.
fn ordered(v: &V) -> Vec<(&String, &V)> {
    let mut a: Vec<_> = entries(v).collect();
    a.sort_by_key(|(id, _)| {
        if id.len() > 1 && id.starts_with('0') {
            u32::MAX
        } else {
            id.parse::<u32>().unwrap_or(u32::MAX)
        }
    });
    a
}
fn truth(v: &V) -> bool {
    v == true || n(v) != 0. || !s(v).is_empty()
}
fn number(v: &V) -> V {
    if v.is_number() {
        v.clone()
    } else {
        val(n(v))
    }
}
pub(super) fn normalize(raw: &V, now: i64) -> V {
    let focused = string(&raw["player"]["steamid"]);
    let mut players:Vec<V>=entries(&raw["allplayers"]).map(|(id,p)|{
        let state=&p["state"];let stats=&p["match_stats"];
        let flash=if state["flashed"].is_null()&&id==&focused{&raw["player"]["state"]["flashed"]}else{&state["flashed"]};
        let weapons:Vec<_>=entries(&p["weapons"]).map(|(key,w)|json!({"id":key,"name":s(&w["name"]).replacen("weapon_","",1),"type":s(&w["type"]),"active":w["state"]=="active","ammo":w.get("ammo_clip").filter(|v|!v.is_null()).unwrap_or(&json!(0)),"reserve":w.get("ammo_reserve").filter(|v|!v.is_null()).unwrap_or(&json!(0))})).collect();
        let mut out=json!({"id":id,"name":if s(&p["name"]).is_empty(){"Player"}else{s(&p["name"])},"team":side(p["team"]=="CT"),"teamKnown":matches!(s(&p["team"]),"CT"|"T"),"slot":number(&p["observer_slot"]),"hp":number(&state["health"]),"armor":number(&state["armor"]),"helmet":truth(&state["helmet"]),"money":number(&state["money"]),"flashed":val(n(flash).clamp(0.,255.)),"smoked":number(&state["smoked"]),"burning":number(&state["burning"]),"kills":number(&stats["kills"]),"deaths":number(&stats["deaths"]),"assists":number(&stats["assists"]),"damage":number(&state["round_totaldmg"]),"equipValue":state.get("equip_value").filter(|v|v.is_number()),"roundKills":number(&state["round_kills"]),"defuse":truth(&state["defusekit"]),"position":position(&p["position"]),"forward":position(&p["forward"])});
        out["weapons"]=V::Array(weapons);out
    }).collect();
    players.sort_by(|a, b| n(&a["slot"]).total_cmp(&n(&b["slot"])));
    let map = &raw["map"];
    let round = &raw["round"];
    let clock = &raw["phase_countdowns"];
    let name = s(&map["name"])
        .rsplit('/')
        .next()
        .filter(|x| !x.is_empty())
        .unwrap_or("unknown");
    let team = |t: &V| json!({"losses":t.get("consecutive_round_losses").filter(|v|v.is_number()),"timeouts":count(&t["timeouts_remaining"])});
    let mut history: Vec<String> = ordered(&map["round_wins"])
        .into_iter()
        .map(|(_, v)| string(v))
        .collect();
    if map["round_wins"].is_array() {
        history = list(&map["round_wins"]).iter().map(string).collect()
    }
    history.drain(..history.len().saturating_sub(24));
    let grenades:Vec<_>=ordered(&raw["grenades"]).into_iter().take(64).map(|(id,g)|{
        let flames:Vec<_>=ordered(&g["flames"]).into_iter().map(|(_,x)|x).chain(list(&g["flames"])).take(24).map(position).filter(|p|p.is_array()).collect();
        json!({"id":id,"owner":identity(&g["owner"],true),"type":s(&g["type"]),"position":position(&g["position"]),"velocity":position(&g["velocity"]),"detonated":g["detonated"]==true||g["exploded"]==true,"lifetime":number(&g["lifetime"]),"effecttime":number(&g["effecttime"]),"lifetimeKnown":num(&g["lifetime"]).is_some_and(|a|a>=0.),"effecttimeKnown":num(&g["effecttime"]).is_some_and(|a|a>=0.),"flames":flames})
    }).collect();
    let b = &raw["bomb"];
    let bomb = if b.is_object() {
        let mut out = json!({"position":position(&b["position"]),"countdown":number(&b["countdown"]),"player":identity(&b["player"],false)});
        if let Some(st) = b.get("state") {
            out["state"] = st.clone()
        }
        out
    } else {
        V::Null
    };
    let phases = [s(&clock["phase"]), s(&round["phase"]), s(&map["phase"])];
    let mut phase = phases
        .iter()
        .copied()
        .find(|t| !t.is_empty())
        .unwrap_or("waiting");
    if rules::paused(phase) && phases.iter().any(|p| rules::technical(p)) {
        phase = "paused"
    }
    let mut f = json!({"map":name,"round":val(n(&map["round"])+1.),"roundIndex":val(n(&map["round"]).max(0.)),"mapPhase":s(&map["phase"]),"providerId":identity(&raw["provider"]["steamid"],false),"teamNames":{"CT":s(&map["team_ct"]["name"]),"T":s(&map["team_t"]["name"])},"phase":phase,"countdown":number(&clock["phase_ends_in"]),"clockAt":now,"score":{"CT":number(&map["team_ct"]["score"]),"T":number(&map["team_t"]["score"])},"observed":focused,"winner":round.get("win_team").filter(|v|matches!(s(v),"CT"|"T")),"roundState":s(&round["phase"]),"teamStats":{"CT":team(&map["team_ct"]),"T":team(&map["team_t"])},"receivedAt":now,"bomb":bomb,"history":history});
    f["players"] = V::Array(players);
    f["grenades"] = V::Array(grenades);
    f
}
fn joined(v: &V) -> String {
    list(v)
        .iter()
        .map(|a| n(a).to_string())
        .collect::<Vec<_>>()
        .join(", ")
}
pub(super) fn from_match(f: &V, now: i64) -> V {
    let mut players = json!({});
    for p in list(&f["players"]) {
        let mut weapons = json!({});
        for (index, w) in list(&p["weapons"]).iter().enumerate() {
            weapons[format!("weapon_{index}")] = json!({"name":w["name"],"type":w["type"],"state":if w["active"]==true{"active"}else{"holstered"},"ammo_clip":w["ammo"],"ammo_reserve":w["reserve"]})
        }
        let mut player = json!({"steamid":p["id"],"name":p["name"],"team":p["team"],"observer_slot":p["slot"],"state":{"health":p["hp"],"armor":p["armor"],"helmet":p["helmet"],"money":p["money"],"flashed":p["flashed"],"smoked":p["smoked"],"burning":p["burning"],"equip_value":p["equipValue"],"round_kills":p["roundKills"],"defusekit":p["defuse"]},"match_stats":{"kills":p["kills"],"deaths":p["deaths"],"assists":p["assists"],"mvps":0,"score":0},"position":joined(&p["position"]),"forward":joined(&p["forward"])});
        player["weapons"] = weapons;
        players[s(&p["id"])] = player;
    }
    let mut allgrenades = json!({});
    for g in list(&f["grenades"]) {
        allgrenades[s(&g["id"])] = g.clone()
    }
    let mut raw = json!({"provider":{"name":"Counter-Strike 2","steamid":s(&f["providerId"]),"timestamp":now/1000},"map":{"name":f["map"],"mode":"competitive","phase":if s(&f["mapPhase"]).is_empty(){"live"}else{s(&f["mapPhase"])},"round":f["roundIndex"],"team_ct":{"name":f["teamNames"]["CT"],"score":f["score"]["CT"]},"team_t":{"name":f["teamNames"]["T"],"score":f["score"]["T"]}},"round":{"phase":f["roundState"],"win_team":f["winner"]},"player":players.get(s(&f["observed"])).unwrap_or(&json!({})),"phase_countdowns":{"phase":f["phase"],"phase_ends_in":n(&f["countdown"]).to_string()},"bomb":if f["bomb"].is_null(){json!({})}else{f["bomb"].clone()}});
    raw["allplayers"] = players;
    raw["allgrenades"] = allgrenades;
    raw
}
