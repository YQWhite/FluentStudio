use super::*;
use validate::{color, image, steam, text};
fn camera(v: &V) -> bool {
    let value = s(v).trim();
    text(v, 4096)
        && (value.is_empty()
            || url::Url::parse(value).is_ok_and(|u| matches!(u.scheme(), "http" | "https")))
}
fn avatar_url(v: &V) -> bool {
    if v == "" {
        return true;
    }
    let url=re!(r"\{(year|month|day|hour|minute|second|date|dateCompact|time|timeCompact|datetime|weekday|timestamp|timestampMs|isoUtc|matchId|steamId|tournamentId)\}").replace_all(s(v),"value");
    text(v, 4096)
        && !url.contains(['{', '}'])
        && !url.chars().any(|c| c.is_whitespace() || c.is_control())
        && url::Url::parse(&url).is_ok_and(|u| {
            matches!(u.scheme(), "http" | "https")
                && u.username().is_empty()
                && u.password().is_none()
                && u.fragment().is_none()
        })
}
fn player_field(k: &str, v: &V) -> bool {
    match k {
        "steamId" => steam(v),
        "name" => text(v, 60) && !s(v).trim().is_empty(),
        "realName" => text(v, 100),
        "country" => text(v, 20),
        "avatar" | "portrait" => image(v),
        "isCoach" | "cameraEnabled" => v.is_boolean(),
        "cameraUrl" => camera(v),
        "avatarJsonUrl" => avatar_url(v),
        "avatarJsonPath" => {
            text(v, 200)
                && (v == ""
                    || s(v)
                        .split('.')
                        .all(|x| !reserved(x) && re!(r"^[a-zA-Z0-9_-]+$").is_match(x)))
        }
        _ => true,
    }
}
fn team_field(k: &str, v: &V) -> bool {
    match k {
        "id" => re!(r"^team-[a-zA-Z0-9_-]{1,75}$").is_match(s(v)),
        "name" => text(v, 80) && !s(v).trim().is_empty(),
        "short" => text(v, 12) && !s(v).trim().is_empty(),
        "logo" => image(v),
        "color" => color(v),
        _ => true,
    }
}
pub fn validate(v: &V) -> R<()> {
    check!(
        v["players"].is_array()
            && v["teams"].is_array()
            && arr(&v["players"]).len() <= 1000
            && arr(&v["teams"]).len() <= 200,
        "选手池或战队池格式或数量无效"
    );
    let mut ids = HashSet::new();
    for p in arr(&v["players"]) {
        check!(
            steam(&p["steamId"]) && ids.insert(s(&p["steamId"])),
            "SteamID 重复或不是有效的 17 位 SteamID64"
        );
        for k in ["name", "realName", "country", "avatar"] {
            check!(p.get(k).is_some(), format!("选手字段缺失 {k}"));
        }
        for (k, val) in p.as_object().unwrap() {
            check!(player_field(k, val), format!("选手字段无效 {k}"));
        }
    }
    let mut teams = HashSet::new();
    for t in arr(&v["teams"]) {
        check!(
            teams.insert(s(&t["id"]))
                && ["id", "name", "short", "color", "logo"]
                    .iter()
                    .all(|k| team_field(k, &t[*k])),
            "战队标识、队名、颜色或队标无效"
        );
        let mut roster = HashSet::new();
        check!(
            t["roster"].is_array()
                && arr(&t["roster"]).len() <= 10
                && arr(&t["roster"])
                    .iter()
                    .all(|id| ids.contains(s(id)) && roster.insert(s(id))),
            "战队阵容必须引用选手池中的唯一 SteamID，最多 10 人"
        );
    }
    Ok(())
}
pub fn repair(lib: &mut V, issues: &mut Vec<V>, preserved: &mut Vec<V>) {
    if !lib.is_object() {
        *lib = DEFAULTS["library"].clone();
        return;
    }
    if validate(lib).is_ok() {
        return;
    }
    let mut ids = HashSet::new();
    for (key, id, limit) in [("players", "steamId", 1000), ("teams", "id", 200)] {
        let player = key == "players";
        let rows = match lib[key].take() {
            V::Array(rows) => rows,
            V::Object(map) => map
                .into_iter()
                .map(|(k, mut v)| {
                    if v.is_object() && v[id].is_null() {
                        v[id] = json!(k)
                    }
                    v
                })
                .collect(),
            _ => vec![],
        };
        let mut clean: Vec<V> = vec![];
        for (i, mut row) in rows.into_iter().enumerate() {
            let path = format!("library.{key}[{i}]");
            if player && row.is_object() && row[id].is_null() && steam(&row["steamid"]) {
                row[id] = row["steamid"].clone()
            }
            let value = s(&row[id]).to_owned();
            let existing = clean.iter().position(|x| x[id] == value);
            if clean.len() >= limit
                || if player {
                    !steam(&row[id])
                } else {
                    existing.is_some() || !team_field(id, &row[id])
                }
            {
                issues.push(json!({"path":path,"reason":"无法识别的记录已保留于兼容资料。"}));
                preserved.push(json!({"path":path,"value":row}));
                continue;
            }
            if let Some(n) = existing {
                merge(&mut clean[n], &row);
                row = clean[n].take();
            }
            let base = if player {
                ids.insert(value.clone());
                json!({"name":value,"realName":"","country":"","avatar":""})
            } else {
                json!({"name":value,"short":"TEAM","color":"#9bdcf1","logo":""})
            };
            let mut result = base.clone();
            merge(&mut result, &row);
            for (k, val) in result.as_object_mut().unwrap() {
                if !(if player {
                    player_field(k, val)
                } else {
                    team_field(k, val)
                }) {
                    *val = base.get(k).cloned().unwrap_or_else(|| match k.as_str() {
                        "cameraEnabled" => json!(true),
                        "isCoach" => json!(false),
                        "avatarJsonPath" => json!("avatar"),
                        _ => json!(""),
                    });
                    issues.push(json!({"path":format!("{path}.{k}"),"reason":"修复无效字段。"}));
                }
            }
            if !player {
                let mut used = HashSet::new();
                result["roster"] = V::Array(
                    arr(&row["roster"])
                        .iter()
                        .filter(|x| ids.contains(s(x)) && used.insert(s(x)))
                        .take(10)
                        .cloned()
                        .collect(),
                );
            }
            if let Some(n) = existing {
                clean[n] = result;
            } else {
                clean.push(result)
            }
        }
        lib[key] = V::Array(clean);
    }
}
fn sync(v: &mut V) {
    for slot in ["A", "B"] {
        let pool = s(&v["teams"][slot]["poolId"]);
        if pool.is_empty() {
            continue;
        }
        if let Some(team) = arr(&v["library"]["teams"]).iter().find(|x| x["id"] == pool) {
            v["teams"][slot]["roster"] = team["roster"].clone()
        } else {
            v["teams"][slot]["poolId"] = json!("");
            v["teams"][slot]["roster"] = json!([])
        }
    }
}
impl Store {
    pub(super) fn library_request(&mut self, path: &str, b: &V, frame: &V) -> R {
        self.writable()?;
        let mut v = self.settings.clone();
        let mut reply = V::Null;
        let mut full = false;
        let slot = s(&b["slot"]);
        match path {
            "/api/library" => {
                validate(b)?;
                v["library"] = b.clone();
                sync(&mut v);
            }
            "/api/library/import-current" => {
                let (mut added, mut updated, mut skipped) = (0, 0, 0);
                let players = v["library"]["players"].as_array_mut().ok_or("选手池无效")?;
                for p in arr(&frame["players"]) {
                    if !steam(&p["id"]) {
                        skipped += 1;
                        continue;
                    }
                    let id = s(&p["id"]);
                    if let Some(row) = players.iter_mut().find(|x| x["steamId"] == id) {
                        row["lastSeenName"] = p["name"].clone();
                        updated += 1
                    } else {
                        let ov = &self.settings["players"][id];
                        players.push(json!({"steamId":id,"name":if s(&ov["name"]).is_empty(){&p["name"]}else{&ov["name"]},"lastSeenName":p["name"],"realName":"","country":"","avatar":s(&ov["avatar"])}));
                        added += 1;
                    }
                }
                reply = json!({"added":added,"updated":updated,"skipped":skipped});
            }
            "/api/library/apply" | "/api/library/bind-roster" => {
                check!(matches!(slot, "A" | "B"), "请选择队伍 A 或 B");
                let current = &self.settings["teams"][slot];
                let teams = v["library"]["teams"].as_array_mut().ok_or("战队池无效")?;
                if path.ends_with("apply") {
                    let t = teams
                        .iter()
                        .find(|t| t["id"] == b["id"])
                        .ok_or("战队不存在")?
                        .clone();
                    for key in ["name", "short", "logo", "color", "roster"] {
                        v["teams"][slot][key] = t[key].clone()
                    }
                    v["teams"][slot]["poolId"] = t["id"].clone();
                } else {
                    let id = if let Some(t) =
                        teams.iter_mut().find(|t| t["id"] == current["poolId"])
                    {
                        t["roster"] = b["roster"].clone();
                        t["id"].clone()
                    } else {
                        let id = json!(format!("team-{}", uid()));
                        teams.push(json!({"id":id,"name":current["name"],"short":current["short"],"logo":current["logo"],"color":current["color"],"roster":b["roster"]}));
                        id
                    };
                    v["teams"][slot]["poolId"] = id;
                    sync(&mut v);
                }
                full = true;
            }
            "/api/customization/player" => {
                check!(
                    steam(&b["steamId"])
                        && b.as_object().is_some_and(|m| m.len() > 1
                            && m.keys().all(|k| matches!(
                                k.as_str(),
                                "steamId"
                                    | "name"
                                    | "avatar"
                                    | "portrait"
                                    | "isCoach"
                                    | "avatarJsonUrl"
                                    | "avatarJsonPath"
                            ))),
                    "自定义选手字段或 SteamID64 无效"
                );
                let id = s(&b["steamId"]);
                let players = v["library"]["players"].as_array_mut().ok_or("选手池无效")?;
                let i=players.iter().position(|x|x["steamId"]==id).unwrap_or_else(||{
                    let name=arr(&frame["players"]).iter().find(|x|x["id"]==id).and_then(|p|p["name"].as_str()).filter(|x|!x.is_empty()).unwrap_or(id);
                    players.push(json!({"steamId":id,"name":name.chars().take(60).collect::<String>(),"realName":"","country":"","avatar":"","portrait":""}));
                    players.len()-1
                });
                merge(&mut players[i], b);
                if let Some(name) = b.get("name") {
                    check!(
                        player_field("name", name) && !s(name).chars().any(char::is_control),
                        "选手名称需要 1–60 个字符"
                    );
                    players[i]["name"] = json!(s(name).trim());
                }
                for k in ["name", "avatar"] {
                    if b.get(k).is_some() && v["players"].get(id).is_some() {
                        remove(&mut v["players"][id], k);
                    }
                }
                if v["players"][id].as_object().is_some_and(|m| m.is_empty()) {
                    remove(&mut v["players"], id);
                }
            }
            _ => return Err("不支持的选手操作".into()),
        }
        validate(&v["library"])?;
        for p in v["library"]["players"].as_array_mut().unwrap() {
            if let Some(c) = p.get_mut("cameraUrl") {
                *c = json!(s(c).trim());
            }
        }
        self.commit(v, None)?;
        if full {
            Ok(self.settings.clone())
        } else if reply.is_object() {
            reply["library"] = self.settings["library"].clone();
            Ok(reply)
        } else {
            Ok(self.settings["library"].clone())
        }
    }
}
