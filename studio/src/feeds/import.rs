use super::*;
fn only(v: &V, fields: &str) -> R<()> {
    let m = v.as_object().ok_or("必须是 JSON 对象")?;
    for k in m.keys() {
        check!(
            fields.split(' ').any(|f| f == k),
            format!("比赛 JSON 不支持字段 {k}")
        );
    }
    Ok(())
}
pub(super) fn validate(mut v: V) -> R {
    tree(&v, 0)?;
    only(
        &v,
        "format version matchId updatedAt settings players teams veto",
    )?;
    check!(
        v["format"] == "fluent-match-data" && v["version"] == 1,
        "比赛 JSON 需要 fluent-match-data / version 1"
    );
    for (k, len) in [("matchId", 160), ("updatedAt", 80)] {
        check!(
            v.get(k).is_none_or(|x| text(x, len)),
            "比赛 ID 或更新时间无效"
        );
    }
    for k in ["settings", "players", "teams", "veto"] {
        if v[k].is_null() {
            remove(&mut v, k);
        }
    }
    check!(
        ["settings", "players", "teams", "veto"]
            .iter()
            .any(|k| v.get(k).is_some())
            || !s(&v["matchId"]).trim().is_empty(),
        "比赛 JSON 没有可配置的比赛或选手数据"
    );
    if let Some(settings) = v.get_mut("settings") {
        settings
            .as_object_mut()
            .ok_or("比赛配置无效")?
            .retain(|_, x| !x.is_null());
        only(settings,"event stage mapScoreSync matchRules focus visible broadcast announcement sponsors radar output")?;
        for(k,fields)in[
            ("matchRules","bestOf autoSides regulationHalf overtimeHalf"),("focus","showAvatar showAvatarBackground showPortrait hideDefaultAvatar hideRosterDefaultAvatars"),
            ("visible","scoreboard rosters radar focus series announcement killfeed"),("broadcast","showGG autoResults economyCurve overtimePersistent pauseBrowserAudio pauseSystemAudio overtimeIntroSeconds motion ctColor tColor scene title subtitle sponsorLogo brandText location transition"),
            ("announcement","visible title subtitle"),("sponsors","enabled interval items"),("radar","fps effects quality size opacity"),("output","width height safeArea")
        ]{if let Some(x)=settings.get(k){only(x,fields)?;}}
        if let Some(t) = settings["broadcast"].get("transition") {
            only(t, "style durationMs color accent logo")?;
        }
    }
    if let Some(players) = v.get_mut("players") {
        let rows = players.as_array_mut().ok_or("players 应为数组")?;
        check!(rows.len() <= 1000, "选手最多 1000 人");
        let mut ids = HashSet::new();
        for p in rows {
            only(p,"steamId name realName country isCoach avatar portrait cameraUrl cameraEnabled avatarJsonUrl avatarJsonPath")?;
            p.as_object_mut()
                .unwrap()
                .retain(|k, x| k == "steamId" || !x.is_null());
            check!(
                steam(&p["steamId"]) && ids.insert(s(&p["steamId"]).to_owned()),
                "SteamID64 无效或重复"
            );
        }
    }
    if let Some(teams) = v.get_mut("teams") {
        only(teams, "A B")?;
        teams.as_object_mut().unwrap().retain(|_, v| !v.is_null());
        for t in teams.as_object_mut().unwrap().values_mut() {
            only(
                t,
                "id name short logo color side series roster coachSteamId",
            )?;
            t.as_object_mut().unwrap().retain(|k, x| {
                matches!(k.as_str(), "id" | "roster" | "coachSteamId") || !x.is_null()
            });
        }
    }
    if let Some(veto) = v.get_mut("veto") {
        let rows = veto.as_array_mut().ok_or("veto 应为数组")?;
        check!(
            rows.len() <= 7 && rows.iter().all(V::is_object),
            "地图 BP 最多 7 项"
        );
        if rows.iter().any(|x| x.get("order").is_some()) {
            let mut seen = HashSet::new();
            check!(
                rows.iter()
                    .all(|x| int(&x["order"], 1, 7) && seen.insert(n(&x["order"]))),
                "每条 veto 的 order 都应为 1–7 唯一整数"
            );
            rows.sort_by_key(|x| n(&x["order"]));
        }
    }
    Ok(v)
}
fn upsert<'a>(players: &'a mut Vec<V>, id: &str, added: &mut usize) -> &'a mut V {
    let idx=players.iter().position(|p|p["steamId"]==id).unwrap_or_else(||{
        *added+=1;
        players.push(json!({"steamId":id,"name":id,"realName":"","country":"","avatar":"","portrait":"","isCoach":false}));
        players.len()-1
    });
    &mut players[idx]
}
pub fn build_match_import(settings: &V, input: &V) -> R {
    let mut next = settings.clone();
    if let Some(p) = input.get("settings") {
        merge(&mut next, p);
    }
    let mut library = settings["library"].clone();
    let mut players = arr(&library["players"]).to_vec();
    let mut teams = arr(&library["teams"]).to_vec();
    let (mut added, mut updated, mut count, mut coaches) = (0, 0, 0, 0);
    for row in arr(&input["players"]) {
        check!(steam(&row["steamId"]), "SteamID64 无效");
        let id = s(&row["steamId"]);
        let before = added;
        merge(upsert(&mut players, id, &mut added), row);
        if before == added {
            updated += 1;
        }
        if let Some(ov) = next["players"].get_mut(id) {
            for k in ["name", "avatar"] {
                if row.get(k).is_some() {
                    remove(ov, k);
                }
            }
            if ov.as_object().is_some_and(|m| m.is_empty()) {
                remove(&mut next["players"], id);
            }
        }
    }
    for slot in ["A", "B"] {
        let Some(row) = input["teams"].get(slot) else {
            continue;
        };
        let current = &settings["teams"][slot];
        let id = row
            .get("id")
            .filter(|x| !x.is_null())
            .or_else(|| current.get("poolId").filter(|x| !x.is_null()))
            .cloned()
            .unwrap_or_else(|| {
                let name = row.get("name").unwrap_or(&current["name"]);
                json!(format!("team-feed-{}", &hash(s(name))[..16]))
            });
        let idx = teams.iter().position(|t| t["id"] == id);
        let mut team = idx
            .map(|i| teams[i].clone())
            .unwrap_or_else(|| json!({"id":id}));
        for k in ["name", "short", "logo", "color", "roster"] {
            if let Some(value) = row.get(k) {
                team[k] = value.clone()
            } else if team[k].is_null() {
                team[k] = if k == "roster" {
                    json!(arr(&current["roster"]))
                } else {
                    current[k].clone()
                }
            }
        }
        let roster = team["roster"]
            .as_array_mut()
            .ok_or("阵容应为 SteamID 字符串数组")?;
        if let Some(id) = row.get("coachSteamId") {
            if id.is_null() || id == "" {
                roster.retain(|id| {
                    !players
                        .iter()
                        .any(|p| p["steamId"] == *id && p["isCoach"] == true)
                });
                next["broadcast"]["coaches"][slot] = json!({"steamId":"","name":"","avatar":""});
            } else {
                check!(
                    steam(id)
                        && !arr(&input["players"])
                            .iter()
                            .any(|x| x["steamId"] == *id && x["isCoach"] == false),
                    "教练 SteamID 或 isCoach 无效"
                );
                let coach = upsert(&mut players, s(id), &mut added);
                coach["isCoach"] = json!(true);
                if !roster.contains(id) {
                    roster.push(id.clone())
                }
                next["broadcast"]["coaches"][slot] =
                    json!({"steamId":id,"name":coach["name"],"avatar":coach["avatar"]});
                coaches += 1;
            }
        }
        for id in roster.iter() {
            check!(steam(id), "阵容需要有效的 SteamID64 字符串");
            upsert(&mut players, s(id), &mut added);
        }
        let current_slot = &mut next["teams"][slot];
        current_slot["poolId"] = id.clone();
        current_slot["roster"] = team["roster"].clone();
        for k in ["name", "short", "logo", "color", "side", "series"] {
            if let Some(x) = row.get(k) {
                current_slot[k] = x.clone()
            } else if current["poolId"] != id && !matches!(k, "side" | "series") {
                current_slot[k] = team[k].clone()
            }
        }
        if let Some(i) = idx {
            merge(&mut teams[i], &team)
        } else {
            teams.push(team)
        }
        count += 1;
    }
    library["players"] = V::Array(players);
    library["teams"] = V::Array(teams);
    next["library"] = library;
    if input.get("teams").is_some() {
        let (a, b) = (&next["teams"]["A"], &next["teams"]["B"]);
        check!(
            s(&a["poolId"]).is_empty() || a["poolId"] != b["poolId"],
            "比赛双方不能绑定同一个战队 ID"
        );
        check!(
            !arr(&a["roster"])
                .iter()
                .any(|id| arr(&b["roster"]).contains(id)),
            "同一位选手或教练不能同时加入比赛双方"
        );
    }
    if let Some(rows) = input.get("veto") {
        let mut entries = vec![];
        for row in rows.as_array().ok_or("veto 应为数组")? {
            check!(row.is_object(), "地图 BP 无效");
            let key = s(&row["pickerKey"]);
            let picker = match key {
                "decider" => "DECIDER".to_owned(),
                "" => String::new(),
                _ => format!(
                    "{} {}",
                    s(&next["teams"][key]["short"]),
                    if row["action"] == "ban" {
                        "BAN"
                    } else {
                        "PICK"
                    }
                ),
            };
            let mut v = json!({"score":"","state":"next","picker":picker});
            merge(&mut v, row);
            remove(&mut v, "order");
            entries.push(v)
        }
        next["veto"] = V::Array(entries)
    }
    crate::config::validate_settings(&next)?;
    let mut result = json!({"summary":{"addedPlayers":added,"updatedPlayers":updated,"teams":count,"coaches":coaches,"images":0}});
    result["settings"] = next;
    Ok(result)
}
fn diff(previous: &V, current: &V) -> Option<V> {
    if let Some(m) = current.as_object() {
        let out = m
            .iter()
            .filter_map(|(k, x)| diff(&previous[k], x).map(|v| (k.to_owned(), v)))
            .collect::<serde_json::Map<_, _>>();
        (!out.is_empty()).then_some(V::Object(out))
    } else {
        (previous != current).then(|| current.clone())
    }
}
pub(super) fn changed(previous: &V, current: &V) -> V {
    if previous.is_null() || previous["matchId"] != current["matchId"] {
        return current.clone();
    }
    let mut out = json!({"format":"fluent-match-data","version":1,"matchId":current["matchId"]});
    for k in ["settings", "teams", "veto"] {
        if let Some(v) = current.get(k).and_then(|x| diff(&previous[k], x)) {
            out[k] = v;
        }
    }
    for slot in ["A", "B"] {
        if out["teams"].get(slot).is_some() && current["teams"][slot]["id"].is_string() {
            out["teams"][slot]["id"] = current["teams"][slot]["id"].clone()
        }
    }
    let mut players = vec![];
    for p in arr(&current["players"]) {
        let old = arr(&previous["players"])
            .iter()
            .find(|x| x["steamId"] == p["steamId"])
            .unwrap_or(&V::Null);
        if let Some(mut patch) = diff(old, p) {
            patch["steamId"] = p["steamId"].clone();
            players.push(patch)
        }
    }
    if !players.is_empty() {
        out["players"] = V::Array(players)
    }
    out
}
