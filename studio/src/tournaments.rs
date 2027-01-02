//! Tournament documents are shared through settings. The loaded fixture stays local to its account and workspace.
use chrono::{DateTime, NaiveDate, NaiveDateTime, SecondsFormat, Utc};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs,
    path::{Path, PathBuf},
};
use uuid::Uuid;

type R<T = V> = Result<T, String>;
fn s(v: &V) -> &str {
    v.as_str().unwrap_or("")
}
fn n(v: &V) -> i64 {
    v.as_i64().unwrap_or(0)
}
fn list(v: &V) -> &[V] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn safe(v: &V, depth: usize) -> R<()> {
    if depth > 20 {
        return Err("锦标赛数据嵌套过深".into());
    }
    if let Some(map) = v.as_object() {
        for (k, v) in map {
            if matches!(k.as_str(), "__proto__" | "prototype" | "constructor") {
                return Err("锦标赛包含不安全字段".into());
            }
            safe(v, depth + 1)?
        }
    }
    for item in list(v) {
        safe(item, depth + 1)?
    }
    Ok(())
}
fn text<'a>(v: &'a V, default: &'a str, max: usize) -> R<&'a str> {
    if v.is_null() {
        return Ok(default);
    }
    let value = s(v);
    if !v.is_string()
        || value.encode_utf16().count() > max
        || value
            .chars()
            .any(|c| c < ' ' && !matches!(c, '\n' | '\r' | '\t'))
    {
        return Err("锦标赛文本格式或长度无效".into());
    }
    Ok(value.trim())
}
fn txt(v: &V) -> R<&str> {
    text(v, "", 160)
}
fn id(v: &V) -> R<&str> {
    let result = txt(v)?;
    if result.is_empty()
        || result
            .chars()
            .any(|c| c.is_whitespace() || "<>\"'\\/".contains(c))
    {
        return Err("锦标赛、队伍、阶段和比赛需要有效的唯一 ID".into());
    }
    Ok(result)
}
fn num(v: &V, default: i64, max: i64) -> R<i64> {
    if v.is_null() {
        return Ok(default);
    }
    v.as_f64()
        .filter(|x| x.fract() == 0. && *x >= 0. && *x <= max as f64)
        .map(|x| x as i64)
        .ok_or_else(|| "比赛分数或顺序无效".into())
}
fn number(v: &V) -> R<i64> {
    num(v, 0, 100000)
}
fn steam(v: &str) -> bool {
    v.starts_with("7656119") && v.len() == 17 && v.bytes().all(|b| b.is_ascii_digit())
}
fn asset(v: &V) -> R<&str> {
    let a = text(v, "", 4096)?;
    if a.is_empty() {
        return Ok(a);
    }
    if (a.starts_with("/assets/") || a.starts_with("/uploads/"))
        && a.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_./% -".contains(&b))
        && !a.contains("..")
        && !["%2e", "%2f", "%5c", "%25"]
            .iter()
            .any(|key| a.to_ascii_lowercase().contains(key))
    {
        return Ok(a);
    }
    let url = url::Url::parse(a).map_err(|_| "锦标赛图片地址无效")?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err("锦标赛图片只支持本地素材或 HTTP / HTTPS 地址".into());
    }
    Ok(a)
}
fn rows<'a>(value: &'a V, key: &str, max: usize) -> R<&'a [V]> {
    if value.is_null() {
        return Ok(&[]);
    }
    let a = list(value);
    let mut seen = HashSet::new();
    if !value.is_array() || a.len() > max || a.iter().any(|v| !v.is_object()) {
        return Err("锦标赛列表格式或数量无效".into());
    }
    for item in a {
        let identity = if key == "steamId" {
            let sid = s(&item[key]);
            if !steam(sid) {
                return Err("选手需要字符串格式的 SteamID64".into());
            }
            sid
        } else {
            id(&item[key])?
        };
        if !seen.insert(identity) {
            return Err("锦标赛列表存在重复 ID".into());
        }
    }
    Ok(a)
}
fn source(v: &V) -> R {
    if v.is_null() {
        return Ok(V::Null);
    }
    if !matches!(s(&v["outcome"]), "winner" | "loser") {
        return Err("晋级来源需要比赛 ID 和 winner / loser".into());
    }
    Ok(json!({"matchId":id(&v["matchId"])?,"outcome":v["outcome"]}))
}
fn timestamp(input: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(input)
        .ok()
        .map(|t| t.timestamp_millis())
        .or_else(|| {
            input
                .parse::<NaiveDateTime>()
                .ok()
                .map(|t| t.and_utc().timestamp_millis())
        })
        .or_else(|| {
            NaiveDate::parse_from_str(input, "%Y-%m-%d")
                .ok()?
                .and_hms_opt(0, 0, 0)
                .map(|t| t.and_utc().timestamp_millis())
        })
}
fn updated(old: &V) -> String {
    let at = Utc::now()
        .timestamp_millis()
        .max(timestamp(s(old)).unwrap_or(0) + 1);
    DateTime::from_timestamp_millis(at)
        .unwrap_or_else(Utc::now)
        .to_rfc3339_opts(SecondsFormat::Millis, true)
}
fn stage(row: &V) -> R {
    let order = &row["teamOrder"];
    let mut seen = HashSet::new();
    if !order.is_null()
        && (!order.is_array()
            || list(order).len() > 200
            || list(order)
                .iter()
                .any(|v| s(v).is_empty() || !seen.insert(s(v))))
    {
        return Err("阶段队伍位置需要不重复的队伍 ID".into());
    }
    let mut positions = vec![];
    for point in rows(&row["diagramPositions"], "id", 512)? {
        let coord = |k: &str| {
            point[k]
                .as_f64()
                .filter(|x| (0.0..=8000.).contains(x))
                .map(|x| x.round() as i64)
                .ok_or("赛制图位置需要 0–8000 范围内的坐标")
        };
        positions.push(json!({"id":id(&point["id"])?,"x":coord("x")?,"y":coord("y")?}))
    }
    let kind = match s(&row["format"]) {
        x @ ("single-elimination" | "double-elimination" | "round-robin" | "swiss") => x,
        _ => "manual",
    };
    Ok(
        json!({"id":id(&row["id"])?,"name":text(&row["name"],s(&row["id"]),160)?,"format":kind,"order":number(&row["order"])?,"pointsWin":num(&row["pointsWin"],3,100)?,"pointsDraw":num(&row["pointsDraw"],1,100)?,"teamOrder":list(order),"diagramPositions":positions}),
    )
}
fn player(row: &V) -> R {
    let name = text(&row["name"], "", 60)?;
    Ok(
        json!({"steamId":row["steamId"],"name":if name.is_empty(){s(&row["steamId"])}else{name},"realName":text(&row["realName"],"",100)?,"country":text(&row["country"],"",20)?,"avatar":asset(&row["avatar"])?,"portrait":asset(&row["portrait"])?,"isCoach":row["isCoach"]==true}),
    )
}
fn team(row: &V) -> R {
    let name = text(&row["name"], "", 80)?;
    let name = if name.is_empty() { s(&row["id"]) } else { name };
    let roster = &row["roster"];
    let mut seen = HashSet::new();
    if !roster.is_null()
        && (!roster.is_array()
            || list(roster).len() > 10
            || list(roster)
                .iter()
                .any(|v| !steam(s(v)) || !seen.insert(s(v))))
    {
        return Err("队伍阵容需要最多 10 个不重复的 SteamID64".into());
    }
    let coach = txt(&row["coachSteamId"])?;
    if !coach.is_empty() && !steam(coach) {
        return Err("教练 SteamID64 无效".into());
    }
    let color = text(&row["color"], "#b9e7ff", 160)?;
    if !color.starts_with('#')
        || color.len() != 7
        || !color[1..].bytes().all(|c| c.is_ascii_hexdigit())
    {
        return Err("队伍颜色无效".into());
    }
    let short = text(&row["short"], "", 12)?;
    let short = if short.is_empty() {
        String::from_utf16_lossy(&name.encode_utf16().take(12).collect::<Vec<_>>())
    } else {
        short.to_owned()
    };
    Ok(
        json!({"id":id(&row["id"])?,"name":name,"short":short,"logo":asset(&row["logo"])?,"color":color,"roster":list(roster),"coachSteamId":coach}),
    )
}
fn map_result(r: &V) -> R {
    let a = &r["players"];
    if !a.is_null() && (!a.is_array() || list(a).len() > 128) {
        return Err("地图选手统计过多".into());
    }
    let mut players = vec![];
    for p in list(a) {
        if !steam(s(&p["steamId"])) || !matches!(s(&p["team"]), "A" | "B") {
            return Err("地图选手统计身份无效".into());
        }
        let mut row = json!({"steamId":p["steamId"],"name":text(&p["name"],s(&p["steamId"]),100)?,"team":p["team"],"adr":p["adr"].as_f64().filter(|x|*x>=0.).map(|x|x.min(10000.))});
        for k in ["kills", "deaths", "assists", "damage"] {
            row[k] = if p[k].is_null() {
                V::Null
            } else {
                json!(number(&p[k])?)
            }
        }
        players.push(row)
    }
    Ok(
        json!({"id":id(&r["id"])?,"map":text(&r["map"],"unknown",80)?,"scoreA":number(&r["scoreA"])?,"scoreB":number(&r["scoreB"])?,"playedAt":text(&r["playedAt"],"",80)?,"players":players}),
    )
}
fn fixture(row: &V) -> R {
    let bo = num(&row["bestOf"], 3, 5)?;
    if !matches!(bo, 1 | 3 | 5) {
        return Err("比赛 BO 数仅支持 1、3、5".into());
    }
    let status = text(&row["status"], "scheduled", 32)?;
    if !matches!(
        status,
        "scheduled" | "live" | "finished" | "postponed" | "cancelled"
    ) {
        return Err("比赛状态无效".into());
    }
    let a = txt(&row["teamAId"])?;
    let b = txt(&row["teamBId"])?;
    if !a.is_empty() && a == b {
        return Err("比赛双方不能是同一支队伍".into());
    }
    let start = text(&row["scheduledAt"], "", 80)?;
    if !start.is_empty() && timestamp(start).is_none() {
        return Err("开赛时间无效，请使用 ISO 日期时间".into());
    }
    let side = text(&row["sideA"], "CT", 2)?;
    if !matches!(side, "CT" | "T") {
        return Err("起始阵营无效".into());
    }
    let veto = &row["veto"];
    if !veto.is_null()
        && (!veto.is_array()
            || list(veto).len() > 7
            || list(veto).iter().any(|r| {
                s(&r["map"]).trim().is_empty() || s(&r["map"]).encode_utf16().count() > 80
            }))
    {
        return Err("地图 BP 格式无效".into());
    }
    let results = rows(&row["mapResults"], "id", 30)?
        .iter()
        .map(map_result)
        .collect::<R<Vec<_>>>()?;
    let score = |k: &str, other: &str| {
        num(
            &row[k],
            results.iter().filter(|r| n(&r[k]) > n(&r[other])).count() as i64,
            10,
        )
    };
    let sa = score("scoreA", "scoreB")?;
    let sb = score("scoreB", "scoreA")?;
    let score_winner = if status == "finished" && sa != sb {
        if sa > sb {
            a
        } else {
            b
        }
    } else {
        ""
    };
    let mut winner = text(&row["winnerId"], score_winner, 160)?;
    if !winner.is_empty() && winner != a && winner != b {
        return Err("获胜队伍必须属于本场双方".into());
    }
    let mode = text(
        &row["resultMode"],
        if !winner.is_empty() && winner != score_winner {
            "adjudication"
        } else {
            "score"
        },
        32,
    )?;
    if !matches!(mode, "adjudication" | "score") {
        return Err("赛果判定方式无效".into());
    }
    let reason = if mode == "adjudication" {
        text(
            &row["resultReason"],
            if row["resultMode"].is_null() {
                "旧版本记录未提供裁决原因"
            } else {
                ""
            },
            2000,
        )?
    } else {
        winner = score_winner;
        ""
    };
    if status == "finished" && mode == "adjudication" && (winner.is_empty() || reason.is_empty()) {
        return Err("指定胜者的裁决需要获胜队伍和原因".into());
    }
    if status == "finished" && winner.is_empty() && sa != sb {
        return Err("非平局的完赛记录需要指定获胜队伍".into());
    }
    let stream = text(&row["streamId"], "main", 80)?;
    let bracket = match s(&row["bracket"]) {
        x @ ("upper" | "lower" | "grand-final") => x,
        _ => "",
    };
    let mut out = json!({"id":id(&row["id"])?,"name":txt(&row["name"])?,"stageId":txt(&row["stageId"])?,"group":text(&row["group"],"",80)?,"bracket":bracket,"round":number(&row["round"])?,"order":number(&row["order"])?,"scheduledAt":start,"streamId":if stream.is_empty(){"main"}else{stream},"bestOf":bo,"status":status,"teamAId":a,"teamBId":b,"sideA":side,"sourceA":source(&row["sourceA"])?,"sourceB":source(&row["sourceB"])?,"scoreA":sa,"scoreB":sb,"winnerId":winner,"resultMode":mode,"resultReason":reason,"veto":list(veto),"resultUpdatedAt":text(&row["resultUpdatedAt"],"",80)?,"notes":text(&row["notes"],"",2000)?});
    out["mapResults"] = V::Array(results);
    Ok(out)
}
fn bracket_order(matches: &[V]) -> R<Vec<usize>> {
    let ids: HashMap<_, _> = matches
        .iter()
        .enumerate()
        .map(|(i, row)| (s(&row["id"]), i))
        .collect();
    let mut pending = vec![0; matches.len()];
    let mut children = vec![vec![]; matches.len()];
    let mut queue = VecDeque::new();
    for (idx, m) in matches.iter().enumerate() {
        for k in ["sourceA", "sourceB"] {
            if let Some(parent) = ids.get(s(&m[k]["matchId"])) {
                pending[idx] += 1;
                children[*parent].push(idx)
            }
        }
        if pending[idx] == 0 {
            queue.push_back(idx)
        }
    }
    let mut order = vec![];
    while let Some(idx) = queue.pop_front() {
        order.push(idx);
        for &child in &children[idx] {
            pending[child] -= 1;
            if pending[child] == 0 {
                queue.push_back(child)
            }
        }
    }
    if order.len() != matches.len() {
        return Err("对阵晋级来源形成循环".into());
    }
    Ok(order)
}
fn resolve(mut cup: V) -> R {
    let matches = cup["matches"].as_array_mut().ok_or("比赛列表格式无效")?;
    let ids: HashMap<String, usize> = matches
        .iter()
        .enumerate()
        .map(|(idx, row)| (s(&row["id"]).to_owned(), idx))
        .collect();
    for idx in bracket_order(matches)? {
        for (key, dest) in [("sourceA", "teamAId"), ("sourceB", "teamBId")] {
            let origin = &matches[idx][key];
            if origin.is_null() {
                continue;
            }
            let mut team = "";
            if let Some(parent) = ids.get(s(&origin["matchId"])) {
                let m = &matches[*parent];
                let winner = s(&m["winnerId"]);
                if m["status"] == "finished" && !winner.is_empty() {
                    team = if origin["outcome"] == "winner" {
                        winner
                    } else if m["teamAId"] == winner {
                        s(&m["teamBId"])
                    } else {
                        s(&m["teamAId"])
                    }
                }
            }
            if matches[idx][dest] != team
                && matches!(s(&matches[idx]["status"]), "live" | "finished")
            {
                return Err("晋级更正会影响已开赛的下游比赛，请先处理下游比赛".into());
            }
            matches[idx][dest] = json!(team);
        }
        if matches[idx]["teamAId"] != "" && matches[idx]["teamAId"] == matches[idx]["teamBId"] {
            return Err("晋级后的比赛双方不能为同一队伍".into());
        }
    }
    Ok(cup)
}
fn validate(input: &V) -> R {
    safe(input, 0)?;
    let cup_id = id(&input["id"])?;
    let mut stages = rows(&input["stages"], "id", 32)?
        .iter()
        .map(stage)
        .collect::<R<Vec<_>>>()?;
    let players = rows(&input["players"], "steamId", 1000)?
        .iter()
        .map(player)
        .collect::<R<Vec<_>>>()?;
    let teams = rows(&input["teams"], "id", 200)?
        .iter()
        .map(team)
        .collect::<R<Vec<_>>>()?;
    let mut matches = rows(&input["matches"], "id", 512)?
        .iter()
        .map(fixture)
        .collect::<R<Vec<_>>>()?;
    let mut scheduled = HashSet::new();
    for m in &mut matches {
        if m["stageId"] == "" {
            m["stageId"] = json!("default")
        }
        if !stages.iter().any(|r| r["id"] == m["stageId"]) {
            if stages.len() >= 32 {
                return Err("锦标赛阶段数量超过 32 个".into());
            }
            stages.push(stage(&json!({"id":m["stageId"],"name":if m["stageId"]=="default"{"默认阶段"}else{s(&m["stageId"])},"order":stages.len()+1}))?)
        }
        if m["round"] == 0
            || m["status"] == "cancelled"
            || stages
                .iter()
                .any(|row| row["id"] == m["stageId"] && row["format"] == "manual")
        {
            continue;
        }
        let bracket = if m["bracket"] != "" {
            s(&m["bracket"])
        } else if m["sourceA"]["outcome"] == "loser" || m["sourceB"]["outcome"] == "loser" {
            "lower"
        } else {
            "upper"
        };
        for team in [&m["teamAId"], &m["teamBId"]] {
            if team != ""
                && !scheduled.insert(json!([m["stageId"], m["round"], m["group"], bracket, team]))
            {
                return Err("同一轮同一分区不能重复安排同一队伍".into());
            }
        }
    }
    bracket_order(&matches)?;
    let zone = text(&input["timeZone"], "local", 80)?;
    if zone != "local" && zone.parse::<chrono_tz::Tz>().is_err() {
        return Err("锦标赛时区无效".into());
    }
    let name = txt(&input["name"])?;
    let mut cup = json!({"id":cup_id,"name":if name.is_empty(){cup_id}else{name},"description":text(&input["description"],"",4000)?,"logo":asset(&input["logo"])?,"timeZone":zone,"updatedAt":text(&input["updatedAt"],"",80)?,"broadcastMatchId":txt(&input["broadcastMatchId"])?,"nextMatchId":txt(&input["nextMatchId"])?});
    cup["stages"] = V::Array(stages);
    cup["players"] = V::Array(players);
    cup["teams"] = V::Array(teams);
    cup["matches"] = V::Array(matches);
    Ok(cup)
}
pub fn validate_tournaments(input: &V) -> R {
    if input["version"] != 1 {
        return Err("锦标赛管理版本无效".into());
    }
    let cups = rows(&input["items"], "id", 24)?
        .iter()
        .map(validate)
        .collect::<R<Vec<_>>>()?;
    let mut out = json!({"version":1});
    out["items"] = V::Array(cups);
    if out.to_string().len() > 8 * 1024 * 1024 {
        return Err("锦标赛数据超过 8 MiB，请导出归档旧锦标赛后再继续".into());
    }
    Ok(out)
}

const LISTS: [(&str, &str, usize); 4] = [
    ("stages", "id", 32),
    ("players", "steamId", 1000),
    ("teams", "id", 200),
    ("matches", "id", 512),
];
fn apply_rows(previous: &V, incoming: &V, identity: &str, max: usize) -> R {
    let mut items = list(previous).to_vec();
    for row in rows(incoming, identity, max)? {
        let index = items.iter().position(|v| v[identity] == row[identity]);
        if row["deleted"] == true {
            if let Some(idx) = index {
                items.remove(idx);
            }
            continue;
        }
        let idx = index.unwrap_or_else(|| {
            items.push(json!({}));
            items.len() - 1
        });
        for (k, v) in row.as_object().unwrap() {
            if k != "deleted" && !v.is_null() {
                items[idx][k] = v.clone()
            }
        }
    }
    Ok(V::Array(items))
}
fn merge(previous: &V, input: &V) -> R {
    safe(input, 0)?;
    if input["format"] != "fluent-tournament-data" || input["version"] != 1 {
        return Err("需要 fluent-tournament-data / version:1 锦标赛 JSON".into());
    }
    let tournament_id = id(&input["tournamentId"])?;
    let mut base = if previous.is_object() {
        previous.clone()
    } else {
        json!({"id":tournament_id})
    };
    if base["id"] != tournament_id {
        return Err("锦标赛 ID 不匹配".into());
    }
    for k in [
        "name",
        "description",
        "logo",
        "timeZone",
        "updatedAt",
        "broadcastMatchId",
        "nextMatchId",
    ] {
        if !input[k].is_null() {
            base[k] = input[k].clone()
        }
    }
    for (key, identity, max) in LISTS {
        if !input[key].is_null() {
            base[key] = apply_rows(&base[key], &input[key], identity, max)?
        }
    }
    resolve(validate(&base)?)
}
pub fn baseline(previous: &V, input: &V) -> R {
    safe(input, 0)?;
    let mut out = if previous.is_object() && previous["tournamentId"] == input["tournamentId"] {
        previous.clone()
    } else {
        json!({})
    };
    for (key, value) in input.as_object().ok_or("锦标赛需要 JSON 对象")? {
        if value.is_null() {
            continue;
        }
        out[key] = if let Some((_, identity, max)) = LISTS.iter().find(|entry| entry.0 == key) {
            apply_rows(&out[key], value, identity, *max)?
        } else {
            value.clone()
        };
    }
    Ok(out)
}
pub fn changed(previous: &V, input: &V) -> R {
    safe(input, 0)?;
    if !previous.is_object() || previous["tournamentId"] != input["tournamentId"] {
        return Ok(input.clone());
    }
    let mut out = json!({"format":input["format"],"version":input["version"],"tournamentId":input["tournamentId"]});
    for (key, value) in input.as_object().ok_or("锦标赛需要 JSON 对象")? {
        if value.is_null() {
            continue;
        }
        if let Some(&(_, identity, max)) = LISTS.iter().find(|entry| entry.0 == key) {
            let mut delta = vec![];
            for row in rows(value, identity, max)? {
                let Some(before) = list(&previous[key])
                    .iter()
                    .find(|e| e[identity] == row[identity] && row["deleted"] != true)
                else {
                    delta.push(row.clone());
                    continue;
                };
                let mut patch = json!({});
                for (field, val) in row.as_object().unwrap() {
                    if field != identity && !val.is_null() && before[field] != *val {
                        patch[field] = val.clone()
                    }
                }
                if patch != json!({}) {
                    patch[identity] = row[identity].clone();
                    delta.push(patch)
                }
            }
            if !delta.is_empty() {
                out[key] = V::Array(delta)
            }
        } else if previous[key] != *value {
            out[key] = value.clone()
        }
    }
    Ok(out)
}
fn by_id<'a>(rows: &'a V, identity: &str) -> Option<&'a V> {
    list(rows).iter().find(|v| v["id"] == identity)
}
fn generate(cup: &V, body: &V) -> R {
    let stage = s(&body["stageId"]);
    let kind = by_id(&cup["stages"], stage)
        .map(|v| s(&v["format"]))
        .unwrap_or("");
    if !matches!(kind, "single-elimination" | "round-robin") {
        return Err("自动编排支持单淘汰或小组单循环阶段，其他阶段可手动编排".into());
    }
    if list(&cup["matches"]).iter().any(|m| m["stageId"] == stage) {
        return Err("该阶段已有比赛，请先清理或另建阶段".into());
    }
    let teams = list(&body["teamIds"]);
    let mut seen = HashSet::new();
    if !(2..=64).contains(&teams.len())
        || teams
            .iter()
            .any(|k| !seen.insert(s(k)) || by_id(&cup["teams"], s(k)).is_none())
    {
        return Err("请选择 2–64 支不同队伍".into());
    }
    let mut matches = vec![];
    let mut add = |round: usize, a: &V, b: &V| {
        let idx = matches.len() + 1;
        let id = format!("{stage}-m{idx}");
        let mut row =
            json!({"id":id,"stageId":stage,"order":idx,"bestOf":body["bestOf"],"round":round});
        for (k, v, source) in [("teamAId", a, "sourceA"), ("teamBId", b, "sourceB")] {
            if v.is_object() {
                row[source] = v.clone()
            } else {
                row[k] = v.clone()
            }
        }
        matches.push(row);
        json!({"matchId":id,"outcome":"winner"})
    };
    if kind == "round-robin" {
        let mut ring = teams.to_vec();
        if ring.len() % 2 == 1 {
            ring.push(V::Null)
        }
        for r in 1..ring.len() {
            for idx in 0..ring.len() / 2 {
                let a = &ring[idx];
                let b = &ring[ring.len() - 1 - idx];
                if !a.is_null() && !b.is_null() {
                    add(r, a, b);
                }
            }
            ring[1..].rotate_right(1)
        }
    } else {
        let byes = teams.len().next_power_of_two() - teams.len();
        let mut slots = teams[..byes].to_vec();
        for pair in teams[byes..].chunks_exact(2) {
            slots.push(add(1, &pair[0], &pair[1]))
        }
        let mut round = 2;
        while slots.len() > 1 {
            slots = slots
                .chunks_exact(2)
                .map(|pair| add(round, &pair[0], &pair[1]))
                .collect();
            round += 1
        }
    }
    if matches
        .iter()
        .any(|m| by_id(&cup["matches"], s(&m["id"])).is_some())
    {
        return Err("自动比赛 ID 与现有比赛冲突，请更换阶段 ID".into());
    }
    let mut out = cup.clone();
    out["matches"]
        .as_array_mut()
        .ok_or("比赛列表格式无效")?
        .extend(matches);
    resolve(validate(&out)?)
}
fn upcoming<'a>(cup: &'a V, active: &V) -> Option<&'a V> {
    list(&cup["matches"])
        .iter()
        .filter(|m| {
            m["id"] != active["matchId"]
                && m["streamId"] == active["streamId"]
                && m["status"] == "scheduled"
        })
        .min_by_key(|m| {
            (
                m["id"] != cup["nextMatchId"],
                timestamp(s(&m["scheduledAt"]))
                    .filter(|n| *n != 0)
                    .unwrap_or(i64::MAX),
                n(&m["order"]),
                s(&m["id"]).to_lowercase(),
            )
        })
}
pub fn standings(cup: &V, stage: &str, group: &str) -> V {
    let mut table:HashMap<&str,V>=list(&cup["teams"]).iter().map(|t|(s(&t["id"]),json!({"teamId":t["id"],"name":t["name"],"played":0,"won":0,"drawn":0,"lost":0,"points":0,"mapsFor":0,"mapsAgainst":0}))).collect();
    let mut active = HashSet::new();
    for m in list(&cup["matches"]).iter().filter(|m| {
        (stage.is_empty() || m["stageId"] == stage) && (group.is_empty() || m["group"] == group)
    }) {
        let a = s(&m["teamAId"]);
        let b = s(&m["teamBId"]);
        active.extend([a, b]);
        if m["status"] != "finished" || !table.contains_key(a) || !table.contains_key(b) {
            continue;
        }
        let st = by_id(&cup["stages"], s(&m["stageId"])).unwrap_or(&V::Null);
        for (id, score, against) in [(a, "scoreA", "scoreB"), (b, "scoreB", "scoreA")] {
            let row = table.get_mut(id).unwrap();
            let (result, points) = if m["winnerId"] == "" {
                ("drawn", st["pointsDraw"].as_i64().unwrap_or(1))
            } else if m["winnerId"] == id {
                ("won", st["pointsWin"].as_i64().unwrap_or(3))
            } else {
                ("lost", 0)
            };
            for (k, v) in [
                ("played", 1),
                ("mapsFor", n(&m[score])),
                ("mapsAgainst", n(&m[against])),
                (result, 1),
                ("points", points),
            ] {
                row[k] = json!(n(&row[k]) + v)
            }
        }
    }
    let mut out: Vec<V> = table
        .into_iter()
        .filter_map(|(id, row)| active.contains(id).then_some(row))
        .collect();
    out.sort_by_key(|m| {
        (
            -n(&m["points"]),
            n(&m["mapsAgainst"]) - n(&m["mapsFor"]),
            -n(&m["mapsFor"]),
            s(&m["teamId"]).to_lowercase(),
        )
    });
    V::Array(out)
}

fn hash(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}
fn map_name(v: &V) -> String {
    let m = s(v)
        .trim()
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .to_lowercase();
    let name = m
        .strip_prefix("de_")
        .or_else(|| m.strip_prefix("cs_"))
        .unwrap_or(&m);
    match name.replace(['-', '_', ' '], "").as_str() {
        "dustii" | "dust2" => "dust2".into(),
        _ => name.into(),
    }
}
fn remote(v: &V) -> bool {
    s(v).starts_with("https://") || s(v).starts_with("http://")
}
fn sync_images(cup: &mut V, old: &V, dir: &Path, warnings: &mut Vec<String>) -> R<()> {
    let mut jobs = vec![];
    if remote(&cup["logo"]) {
        jobs.push((
            String::new(),
            0,
            "logo",
            s(&cup["logo"]).to_owned(),
            old["logo"].clone(),
            "赛事 Logo".to_owned(),
        ))
    }
    for (name, key, fields) in [
        ("teams", "id", &["logo"][..]),
        ("players", "steamId", &["avatar", "portrait"][..]),
    ] {
        for (idx, row) in list(&cup[name]).iter().enumerate() {
            let before = list(&old[name])
                .iter()
                .find(|p| p[key] == row[key])
                .unwrap_or(&V::Null);
            for &field in fields {
                if remote(&row[field]) {
                    jobs.push((
                        name.into(),
                        idx,
                        field,
                        s(&row[field]).to_owned(),
                        before[field].clone(),
                        format!(
                            "{}{}",
                            s(&row["name"]),
                            if name == "teams" { "队标" } else { "图片" }
                        ),
                    ))
                }
            }
        }
    }
    if jobs.len() > 2200 {
        return Err("锦标赛图片数量过多".into());
    }
    if jobs.is_empty() {
        return Ok(());
    }
    let cursor = std::sync::atomic::AtomicUsize::new(0);
    let results = std::thread::scope(|scope| {
        let workers = (0..jobs.len().min(4))
            .map(|_| {
                scope.spawn(|| {
                    let mut rows = vec![];
                    loop {
                        let index = cursor.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        let Some(job) = jobs.get(index) else { break };
                        rows.push((index, crate::feeds::download_image(dir, &job.3)));
                    }
                    rows
                })
            })
            .collect::<Vec<_>>();
        workers
            .into_iter()
            .map(|w| w.join().map_err(|_| "锦标赛图片下载失败"))
            .collect::<Result<Vec<_>, _>>()
    })?;
    for (index, result) in results.into_iter().flatten() {
        let (name, idx, key, _, before, label) = &jobs[index];
        let value = if let Some(path) = result
            .ok()
            .and_then(|v| v.get("path").cloned())
            .filter(V::is_string)
        {
            path
        } else {
            warnings.push(format!("{label}暂不可用，已保留已有图片或使用默认显示"));
            if !s(before).is_empty() && !remote(before) {
                before.clone()
            } else {
                json!("")
            }
        };
        if name.is_empty() {
            cup[*key] = value
        } else {
            cup[name][*idx][*key] = value
        }
    }
    Ok(())
}

#[derive(Default, Clone)]
pub struct Tournaments {
    data: PathBuf,
    owner: String,
    workspace: String,
    active: V,
    pending: V,
    warnings: Vec<String>,
    error: String,
    settings: Option<V>,
    loaded: bool,
    awaiting_live: bool,
}
impl Tournaments {
    pub fn open(data: &Path) -> Self {
        let mut out = Self {
            data: data.to_path_buf(),
            ..Self::default()
        };
        out.scope("local", "");
        out
    }
    pub fn scope(&mut self, user: &str, workspace: &str) {
        let owner = json!([if user.is_empty() { "local" } else { user }, workspace]).to_string();
        if self.owner == owner {
            return;
        }
        *self = Self {
            data: self.data.clone(),
            owner,
            workspace: workspace.into(),
            ..Self::default()
        };
        let value: V = fs::read(self.filename())
            .ok()
            .and_then(|raw| serde_json::from_slice(&raw).ok())
            .unwrap_or_default();
        if value["matchId"].is_string()
            && s(&value["matchId"]).encode_utf16().count() <= 160
            && matches!(s(&value["kind"]), "tournament" | "match" | "none")
        {
            self.active = value
        }
    }
    fn filename(&self) -> PathBuf {
        self.data
            .join("tournaments")
            .join(format!("{}.json", hash(&self.owner)))
    }
    pub(crate) fn portable(&self)->V {
        if self.active["kind"]=="match" {json!({"kind":"match","matchId":self.active["matchId"],"url":self.active["url"]})}
        else if self.active["kind"]=="tournament" {json!({"kind":"tournament","tournamentId":self.active["tournamentId"],"matchId":self.active["matchId"]})}
        else {V::Null}
    }
    pub(crate) fn apply_portable(&mut self,v:&V,cfg:&V,live:bool)->R {
        if v.is_null(){self.replace_active(json!({"kind":"none","matchId":"","loadedAt":Utc::now().timestamp_millis()}))?; return Ok(V::Null)}
        if v["kind"]=="match" {
            let url=url::Url::parse(s(&v["url"])).map_err(|e| e.to_string())?;
            if !matches!(url.scheme(),"http"|"https")||!url.username().is_empty()||url.password().is_some()||url.fragment().is_some()||s(&v["matchId"]).encode_utf16().count()>160{return Err("比赛数据源绑定无效".into())}
            self.replace_active(json!({"kind":"match","tournamentId":"","matchId":v["matchId"],"url":v["url"],"streamId":"main","loadedAt":Utc::now().timestamp_millis(),"loadId":Uuid::new_v4().to_string(),"awaitingStart":true}))?;
            return Ok(V::Null)
        }
        if v["kind"]=="tournament" && !s(&v["tournamentId"]).is_empty() && !s(&v["matchId"]).is_empty() {
            return self.load(cfg,s(&v["tournamentId"]),&json!({"matchId":v["matchId"],"force":true,"reload":true}),live)
        }
        Err("比赛数据源绑定无效".into())
    }
    fn save_active(&mut self, active: V) -> R<()> {
        let file = self.filename();
        let temp = file.with_extension(format!("{}.tmp", Uuid::new_v4()));
        let result = (|| -> std::io::Result<()> {
            use std::io::Write;
            fs::create_dir_all(self.data.join("tournaments"))?;
            let mut f = fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&temp)?;
            f.write_all(active.to_string().as_bytes())?;
            f.sync_all()?;
            drop(f);
            fs::rename(&temp, &file)
        })();
        if let Err(err) = result {
            let _ = fs::remove_file(temp);
            return Err(format!("无法保存比赛绑定：{err}"));
        }
        self.active = active;
        Ok(())
    }
    pub fn accept_import(&mut self, next: &Self) {
        self.error = next.error.clone();
        self.warnings = next.warnings.clone();
    }
    pub fn rollback(&mut self, old: Self) -> R<()> {
        if self.active != old.active {
            self.save_active(old.active.clone())?;
        }
        *self = old;
        Ok(())
    }
    fn replace_active(&mut self, context: V) -> R<()> {
        self.save_active(context)?;
        self.loaded = true;
        self.awaiting_live = false;
        Ok(())
    }
    pub fn take_loaded(&mut self) -> bool {
        std::mem::take(&mut self.loaded)
    }
    pub fn binding(&self) -> V {
        if self.active.is_null() {
            return V::Null;
        }
        let a = &self.active;
        let signature = json!([
            "loaded-match",
            self.owner,
            a["kind"],
            s(&a["tournamentId"]),
            a["matchId"],
            a.get("loadId").unwrap_or(&a["loadedAt"])
        ])
        .to_string();
        json!({"matchId":a["matchId"],"tournamentId":s(&a["tournamentId"]),"scope":self.workspace,"signature":signature})
    }
    fn snapshot(&self, cfg: &V, live: bool) -> V {
        let a = &self.active;
        let next = by_id(&cfg["tournaments"]["items"], s(&a["tournamentId"]))
            .and_then(|cup| upcoming(cup, a))
            .map(|m| json!({"tournamentId":a["tournamentId"],"matchId":m["id"]}));
        json!({"active":if a["kind"]=="none"{&V::Null}else{a},"next":next,"busy":false,"warnings":self.warnings,"error":self.error,"matchActive":live,"pendingSelection":self.pending})
    }
    pub fn take_settings(&mut self) -> Option<V> {
        self.settings.take()
    }
    fn find<'a>(&self, cfg: &'a V, key: &str) -> R<&'a V> {
        by_id(&cfg["tournaments"]["items"], key).ok_or_else(|| "找不到该锦标赛".into())
    }
    fn store(&mut self, cfg: &V, mut cup: V, live: bool) -> R {
        let mut next = cfg.clone();
        let items = next["tournaments"]["items"]
            .as_array_mut()
            .ok_or("锦标赛列表格式无效")?;
        if let Some(old) = items.iter_mut().find(|row| row["id"] == cup["id"]) {
            cup["updatedAt"] = json!(updated(&old["updatedAt"]));
            *old = cup
        } else {
            cup["updatedAt"] = json!(updated(&V::Null));
            items.push(cup)
        }
        next["tournaments"] = validate_tournaments(&next["tournaments"])?;
        let out = self.snapshot(&next, live);
        self.settings = Some(next);
        Ok(out)
    }
    fn save(&mut self, cfg: &V, b: &V, live: bool) -> R {
        let value = resolve(validate(&b["tournament"])?)?;
        let old = by_id(&cfg["tournaments"]["items"], s(&value["id"]));
        let mode = b["mode"]
            .as_str()
            .unwrap_or(if b.get("expectedUpdatedAt").is_some() {
                "update"
            } else {
                "create"
            });
        match mode {
            "create" if old.is_some() => return Err("该锦标赛 ID 已存在，请使用不同的 ID".into()),
            "update" => {
                if old.is_none() || b.get("originalId").is_some_and(|id| id != &value["id"]) {
                    return Err("锦标赛 ID 不可更改，或原锦标赛已被删除".into());
                }
                if !b["expectedUpdatedAt"].is_string()
                    || old.unwrap()["updatedAt"] != b["expectedUpdatedAt"]
                {
                    return Err("锦标赛已被其他操作修改，请刷新后重试".into());
                }
            }
            "create" => {}
            _ => return Err("锦标赛保存操作无效".into()),
        }
        if self.active["kind"] == "tournament" && self.active["tournamentId"] == value["id"] {
            let key = s(&self.active["matchId"]);
            let now = by_id(&value["matches"], key).ok_or("请先卸载当前比赛，再删除它")?;
            if live && old.and_then(|item| by_id(&item["matches"], key)) != Some(now) {
                return Err("当前比赛进行中，赛程编辑不能修改已加载的比赛".into());
            }
        }
        self.store(cfg, value, live)
    }
    pub fn import_document(
        &mut self,
        document: &V,
        settings: &V,
        live: bool,
        preserve_results: bool,
    ) -> R {
        self.error.clear();
        self.warnings.clear();
        let result = self.import(document, settings, live, preserve_results);
        if let Err(err) = &result {
            self.error = err.clone()
        }
        result
    }
    fn import(&mut self, document: &V, cfg: &V, live: bool, preserve: bool) -> R {
        let previous =
            by_id(&cfg["tournaments"]["items"], s(&document["tournamentId"])).unwrap_or(&V::Null);
        let mut doc = document.clone();
        if preserve && !previous.is_null() && doc.is_object() {
            if let Some(matches) = doc["matches"].as_array_mut() {
                for m in matches {
                    let Some(saved) = by_id(&previous["matches"], s(&m["id"])) else {
                        continue;
                    };
                    if s(&saved["resultUpdatedAt"]).is_empty()
                        || m["deleted"] == true
                        || timestamp(s(&m["resultUpdatedAt"]))
                            > timestamp(s(&saved["resultUpdatedAt"]))
                    {
                        continue;
                    }
                    for key in [
                        "scoreA",
                        "scoreB",
                        "status",
                        "winnerId",
                        "resultMode",
                        "resultReason",
                        "mapResults",
                        "resultUpdatedAt",
                    ] {
                        m[key] = saved[key].clone()
                    }
                }
            }
        }
        let mut value = merge(previous, &doc)?;
        sync_images(
            &mut value,
            previous,
            &self.data.join("uploads"),
            &mut self.warnings,
        )?;
        let cup_id = value["id"].clone();
        let match_id = value["broadcastMatchId"].clone();
        let mut out = if value == *previous {
            let mut response = self.snapshot(cfg, live);
            response["unchanged"] = json!(true);
            response
        } else {
            if self.active["tournamentId"] == cup_id
                && by_id(&value["matches"], s(&self.active["matchId"])).is_none()
            {
                return Err("网站删除了当前已加载的比赛，请先卸载该比赛后再同步".into());
            }
            self.store(cfg, value, live)?
        };
        out["tournamentId"] = cup_id;
        out["broadcastMatchId"] = match_id;
        Ok(out)
    }
    fn load(&mut self, cfg: &V, key: &str, b: &V, live: bool) -> R {
        let cup = self.find(cfg, key)?;
        let match_id = s(&b["matchId"]);
        let m = by_id(&cup["matches"], match_id)
            .filter(|m| !matches!(s(&m["status"]), "finished" | "cancelled"))
            .ok_or("只能加载尚未结束且未取消的比赛")?;
        if self.active["kind"] == "tournament"
            && self.active["tournamentId"] == key
            && self.active["matchId"] == match_id
            && b["reload"] != true
        {
            return Ok(self.snapshot(cfg, live));
        }
        if live {
            return Err("比赛正在进行，不能切换已加载比赛".into());
        }
        let previous = by_id(
            &cfg["tournaments"]["items"],
            s(&self.active["tournamentId"]),
        )
        .and_then(|c| by_id(&c["matches"], s(&self.active["matchId"])));
        if previous.is_some_and(|p| p["status"] == "live") && b["force"] != true {
            return Err("当前系列赛尚未结束，请确认后再切换比赛".into());
        }
        let mut players = list(&cup["players"]).to_vec();
        let mut teams = json!({});
        for (slot, team_key, score) in [("A", "teamAId", "scoreA"), ("B", "teamBId", "scoreB")] {
            let team_id = s(&m[team_key]);
            let team = by_id(&cup["teams"], team_id)
                .ok_or("本场双方队伍尚未确定，请先补充队伍或等待上场赛果")?;
            let mut roster = list(&team["roster"]).to_vec();
            let coach = s(&team["coachSteamId"]);
            if !coach.is_empty() && !roster.iter().any(|p| p == coach) {
                roster.push(json!(coach))
            }
            for sid in &roster {
                if let Some(p) = players.iter_mut().find(|p| p["steamId"] == *sid) {
                    if sid == coach {
                        p["isCoach"] = json!(true)
                    }
                } else {
                    players.push(player(&json!({"steamId":sid,"isCoach":sid==coach}))?)
                }
            }
            teams[slot] = team.clone();
            teams[slot]["roster"] = V::Array(roster);
            teams[slot]["id"] = json!(format!(
                "team-tournament-{}",
                &hash(&format!("{key}:{team_id}"))[..24]
            ));
            teams[slot]["side"] = json!(if (slot == "A") == (m["sideA"] == "CT") {
                "CT"
            } else {
                "T"
            });
            teams[slot]["series"] = m[score].clone()
        }
        let stage = by_id(&cup["stages"], s(&m["stageId"]))
            .map(|st| s(&st["name"]))
            .unwrap_or("");
        let title = if m["name"] == "" && n(&m["round"]) > 0 {
            format!("ROUND {}", n(&m["round"]))
        } else {
            s(&m["name"]).to_owned()
        };
        let label = [stage.to_owned(), title, format!("BO{}", n(&m["bestOf"]))]
            .into_iter()
            .filter(|t| !t.is_empty())
            .collect::<Vec<_>>()
            .join(" · ");
        let mut veto = m["veto"].clone();
        for r in veto
            .as_array_mut()
            .ok_or("地图 BP 格式无效")?
            .iter_mut()
            .filter(|r| r["action"] != "ban")
        {
            if let Some(result) = list(&m["mapResults"])
                .iter()
                .find(|res| map_name(&res["map"]) == map_name(&r["map"]))
            {
                r["score"] = json!(format!(
                    "{} : {}",
                    n(&result["scoreA"]),
                    n(&result["scoreB"])
                ));
                r["state"] = json!("complete")
            }
        }
        let data = json!({"format":"fluent-match-data","version":1,"matchId":match_id,"teams":teams,"players":players,"veto":veto,"settings":{"event":cup["name"],"stage":label,"matchRules":{"bestOf":m["bestOf"]}}});
        let mut next = crate::feeds::build_match_import(cfg, &data)?["settings"].take();
        if !next.is_object() {
            return Err("比赛配置无效".into());
        }
        next["announcement"]["visible"] = json!(false);
        if s(&next["broadcast"]["sponsorLogo"]).is_empty() && !s(&cup["logo"]).is_empty() {
            next["broadcast"]["sponsorLogo"] = cup["logo"].clone()
        }
        self.replace_active(json!({"kind":"tournament","tournamentId":key,"matchId":match_id,"streamId":m["streamId"],"name":m["name"],"event":cup["name"],"teamA":teams["A"]["name"],"teamB":teams["B"]["name"],"teamAId":m["teamAId"],"teamBId":m["teamBId"],"loadedAt":Utc::now().timestamp_millis(),"loadId":Uuid::new_v4().to_string(),"awaitingStart":true}))?;
        self.pending = V::Null;
        let out = self.snapshot(&next, live);
        self.settings = Some(next);
        Ok(out)
    }
    pub fn follow(&mut self, tournament_id: &str, match_id: &str, settings: &V, live: bool) -> R {
        if match_id.is_empty()
            || (self.active["tournamentId"] == tournament_id && self.active["matchId"] == match_id)
        {
            self.pending = V::Null;
            return Ok(self.snapshot(settings, live));
        }
        self.pending = json!({"tournamentId":tournament_id,"matchId":match_id});
        if !live {
            match self.load(settings, tournament_id, &self.pending.clone(), false) {
                Ok(out) => return Ok(out),
                Err(e) => self.warnings.push(format!("网站指定比赛尚未加载：{e}")),
            }
        }
        Ok(self.snapshot(settings, live))
    }
    pub fn standalone_loaded(&mut self, match_id: &str, url: &str, live: bool) -> R<()> {
        if self.active["kind"] == "match"
            && self.active["matchId"] == match_id
            && self.active["url"] == url
        {
            return Ok(());
        }
        if live
            && !self.active.is_null()
            && (self.active["kind"] != "match" || self.active["matchId"] != match_id)
        {
            return Err("比赛正在进行，不能加载另一场配置".into());
        }
        self.replace_active(json!({"kind":"match","tournamentId":"","matchId":match_id,"url":url,"loadedAt":Utc::now().timestamp_millis(),"loadId":Uuid::new_v4().to_string(),"awaitingStart":true,"streamId":"main"}))
    }

    fn manual(&mut self, key: &str, b: &V, cfg: &V, live: bool) -> R {
        if live && self.active["tournamentId"] == key && self.active["matchId"] == b["matchId"] {
            return Err("当前比赛进行中，不能手动覆盖赛果".into());
        }
        let mut cup = self.find(cfg, key)?.clone();
        let m = cup["matches"]
            .as_array_mut()
            .and_then(|rows| rows.iter_mut().find(|m| m["id"] == b["matchId"]))
            .ok_or("找不到该场比赛")?;
        let mode = text(&b["resultMode"], "score", 32)?;
        if !matches!(mode, "score" | "adjudication") {
            return Err("赛果判定方式无效".into());
        }
        let status = text(&b["status"], "finished", 32)?;
        let adjudication = mode == "adjudication" && status == "finished";
        let reason = s(&b["resultReason"]).trim();
        if adjudication
            && (reason.is_empty()
                || s(&b["winnerId"]).is_empty()
                || (b["winnerId"] != m["teamAId"] && b["winnerId"] != m["teamBId"]))
        {
            return Err("弃权或判罚需要指定本场获胜队伍并填写裁决原因".into());
        }
        let a = num(&b["scoreA"], 0, 10)?;
        let other = num(&b["scoreB"], 0, 10)?;
        m["scoreA"] = json!(a);
        m["scoreB"] = json!(other);
        m["status"] = json!(status);
        m["winnerId"] = if adjudication {
            b["winnerId"].clone()
        } else if status != "finished" || a == other {
            json!("")
        } else {
            m[if a > other { "teamAId" } else { "teamBId" }].clone()
        };
        m["resultMode"] = json!(if adjudication {
            "adjudication"
        } else {
            "score"
        });
        m["resultReason"] = json!(if adjudication { reason } else { "" });
        m["resultUpdatedAt"] = json!(updated(&m["resultUpdatedAt"]));
        self.store(cfg, resolve(validate(&cup)?)?, live)
    }
    fn record(&mut self, key: &str, b: &V, cfg: &V, live: bool) -> R {
        if live && self.active["tournamentId"] == key && self.active["matchId"] == b["matchId"] {
            return Err("比赛正在进行，不能手动录入地图赛果".into());
        }
        let mut cup = self.find(cfg, key)?.clone();
        let m = cup["matches"]
            .as_array_mut()
            .and_then(|rows| rows.iter_mut().find(|m| m["id"] == b["matchId"]))
            .ok_or("找不到赛果对应的比赛")?;
        if m["status"] == "finished"
            || list(&m["mapResults"]).iter().any(|r| {
                r["id"] == b["id"]
                    || (r["map"] == b["map"]
                        && r["scoreA"] == b["scoreA"]
                        && r["scoreB"] == b["scoreB"])
            })
        {
            return Ok(self.snapshot(cfg, live));
        }
        let result = map_result(b)?;
        let a = n(&result["scoreA"]);
        let other = n(&result["scoreB"]);
        m["mapResults"]
            .as_array_mut()
            .ok_or("地图赛果格式无效")?
            .push(result);
        let sa = n(&m["scoreA"]) + (a > other) as i64;
        let sb = n(&m["scoreB"]) + (other > a) as i64;
        m["scoreA"] = json!(sa);
        m["scoreB"] = json!(sb);
        m["resultUpdatedAt"] = json!(updated(&m["resultUpdatedAt"]));
        if sa.max(sb) >= (n(&m["bestOf"]) + 1) / 2 {
            m["status"] = json!("finished");
            m["winnerId"] = m[if sa > sb { "teamAId" } else { "teamBId" }].clone();
        } else {
            m["status"] = json!("live")
        }
        self.store(cfg, resolve(validate(&cup)?)?, live)
    }
    pub fn accept(&mut self, raw: &V) -> bool {
        if self.active.is_null() || self.active["kind"] == "none" {
            return true;
        }
        let phase = s(&raw["map"]["phase"]);
        if self.active["awaitingStart"] == true {
            if !matches!(phase, "live" | "warmup") {
                return false;
            }
            let mut active = self.active.clone();
            active["awaitingStart"] = json!(false);
            if let Err(e) = self.save_active(active) {
                self.error = e;
                return false;
            }
        }
        if phase == "live" && self.active["kind"] == "tournament" {
            self.awaiting_live = true
        }
        true
    }
    pub fn observe(&mut self, _frame: &V, settings: &V) {
        if self.active["kind"] != "tournament" || self.active["awaitingStart"] == true {
            return;
        }
        let key = s(&self.active["tournamentId"]).to_owned();
        let fixture_id = s(&self.active["matchId"]).to_owned();
        if std::mem::take(&mut self.awaiting_live) {
            if let Ok(cup) = self.find(settings, &key) {
                if by_id(&cup["matches"], &fixture_id)
                    .is_some_and(|m| matches!(s(&m["status"]), "scheduled" | "postponed"))
                {
                    let mut cup = cup.clone();
                    if let Some(m) = cup["matches"]
                        .as_array_mut()
                        .and_then(|rows| rows.iter_mut().find(|r| r["id"] == fixture_id))
                    {
                        m["status"] = json!("live");
                        if let Err(e) = self.store(settings, cup, true) {
                            self.error = e
                        }
                    }
                }
            }
        }
    }
    pub fn on_report(&mut self, report: &V, binding: &V, settings: &V) {
        if self.active["kind"] != "tournament"
            || binding["signature"].is_null()
            || binding["signature"] != self.binding()["signature"]
            || binding["tournamentId"] != self.active["tournamentId"]
            || binding["matchId"] != self.active["matchId"]
        {
            if !s(&binding["tournamentId"]).is_empty() {
                self.warnings
                    .drain(..self.warnings.len().saturating_sub(19));
                self.warnings
                    .push("完赛报告未归档：采集时的本地比赛绑定已切换或当前不可编辑".to_owned())
            }
            return;
        }
        let mut players = vec![];
        for team in list(&report["teams"]) {
            for p in list(&team["players"]) {
                let stats = &p["stats"];
                players.push(json!({"steamId":p["steamId"],"name":p["name"],"team":team["slot"],"kills":stats["kills"],"deaths":stats["deaths"],"assists":stats["assists"],"damage":stats["damage"],"adr":stats["adr"]}))
            }
        }
        let result = json!({"id":report["reportId"],"matchId":binding["matchId"],"map":report["map"]["name"],"scoreA":report["map"]["score"]["A"],"scoreB":report["map"]["score"]["B"],"playedAt":report["generatedAt"],"players":players});
        if let Err(e) = self.record(s(&binding["tournamentId"]), &result, settings, false) {
            self.error = format!("锦标赛赛果归档失败：{e}")
        }
    }
    pub fn request(
        &mut self,
        m: &str,
        p: &str,
        b: &V,
        settings: &V,
        _frame: &V,
        live: bool,
    ) -> Option<R> {
        if m == "GET" && p == "/api/tournaments" {
            return Some(Ok(self.snapshot(settings, live)));
        }
        let path = p.strip_prefix("/api/tournaments/")?;
        let (key, action) = path.split_once('/').unwrap_or((path, ""));
        Some(match (m, key, action) {
            ("POST", "import", "") => self.import_document(b, settings, live, false),
            ("POST", "unload", "") => {
                if live {
                    Err("比赛正在进行，不能卸载".into())
                } else {
                    self.replace_active(json!({"kind":"none","matchId":"","loadedAt":Utc::now().timestamp_millis()})).map(|_|self.snapshot(settings,false))
                }
            }
            ("PUT", key, "") => {
                if b["tournament"]["id"] != key {
                    Err("锦标赛 ID 不匹配".into())
                } else {
                    self.save(settings, b, live)
                }
            }
            ("DELETE", key, "") => {
                if self.active["tournamentId"] == key {
                    Err("请先卸载当前比赛，再删除锦标赛".into())
                } else {
                    let mut cfg = settings.clone();
                    if let Some(items) = cfg["tournaments"]["items"].as_array_mut() {
                        items.retain(|r| r["id"] != key)
                    }
                    let result = self.snapshot(&cfg, live);
                    self.settings = Some(cfg);
                    Ok(result)
                }
            }
            ("POST", key, "load") => self.load(settings, key, b, live),
            ("POST", key, "result") => self.manual(key, b, settings, live),
            ("POST", key, "map-result") => self.record(key, b, settings, live),
            ("POST", key, "generate") => self
                .find(settings, key)
                .and_then(|cup| generate(cup, b))
                .and_then(|cup| self.store(settings, cup, live)),
            ("POST", key, "standings") => self
                .find(settings, key)
                .map(|cup| standings(cup, s(&b["stageId"]), s(&b["group"]))),
            _ => return None,
        })
    }
}
