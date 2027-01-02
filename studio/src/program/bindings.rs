use super::*;
fn forbidden(key: &str) -> bool {
    matches!(key, "auth" | "__proto__" | "prototype" | "constructor")
}
pub(super) fn path<'a>(v: &'a V, input: &str) -> Option<&'a V> {
    if input.is_empty() || input.len() > 2048 || input.chars().any(char::is_control) {
        return None;
    }
    let value = input.trim();
    let mut value = value.strip_prefix('$').unwrap_or(value);
    if value.is_empty() {
        return Some(v);
    }
    let mut at = v;
    let mut count = 0;
    while !value.is_empty() {
        count += 1;
        if count > 32 {
            return None;
        }
        let key;
        if let Some(tail) = value.strip_prefix('[') {
            let part = tail.trim_start();
            let (raw, after) =
                if let Some(quote) = part.chars().next().filter(|c| matches!(c, '\'' | '"')) {
                    let mut text = String::new();
                    let mut escaped = false;
                    let mut stop = None;
                    for (idx, c) in part.char_indices().skip(1) {
                        if escaped {
                            if c != quote && c != '\\' && c != '/' {
                                return None;
                            }
                            text.push(c);
                            escaped = false
                        } else if c == '\\' {
                            escaped = true
                        } else if c == quote {
                            stop = Some(idx + 1);
                            break;
                        } else {
                            text.push(c)
                        }
                    }
                    (text, &part[stop?..])
                } else {
                    let end = part.bytes().take_while(u8::is_ascii_digit).count();
                    (part[..end].into(), &part[end..])
                };
            key = raw;
            value = after.trim_start().strip_prefix(']')?;
        } else {
            let part = if count == 1 {
                value.strip_prefix('.').unwrap_or(value)
            } else {
                value.strip_prefix('.')?
            };
            let end = part
                .bytes()
                .take_while(|c| c.is_ascii_alphanumeric() || b"_$-".contains(c))
                .count();
            key = part[..end].to_owned();
            value = &part[end..]
        }
        if key.is_empty() || key.encode_utf16().count() > 128 || forbidden(&key) {
            return None;
        }
        at = if at.is_array() {
            at.get(key.parse::<usize>().ok()?)?
        } else {
            at.get(&key)?
        }
    }
    Some(at)
}
fn setting<'a>(cfg: &'a V, key: &str) -> Option<&'a V> {
    let root = key.split(['.', '[']).next()?;
    if !matches!(
        root,
        "event"
            | "stage"
            | "matchRules"
            | "mapScoreSync"
            | "focus"
            | "sponsors"
            | "teams"
            | "visible"
            | "radar"
            | "output"
            | "announcement"
            | "veto"
            | "players"
            | "library"
            | "broadcast"
            | "media"
    ) {
        return None;
    }
    let value = path(cfg, key)?;
    (value.is_string() || value.is_boolean() || value.is_number()).then_some(value)
}
pub(super) fn custom<'a>(cfg: &'a V, id: &str) -> Option<(&'a str, &'a V)> {
    let studio = &cfg["studio"];
    let field = arr(&studio["fields"])
        .iter()
        .find(|field| field["id"] == id)?;
    let value = if let Some(path) = field["settingPath"].as_str() {
        setting(cfg, path)?
    } else {
        studio["values"].get(id).unwrap_or(&field["defaultValue"])
    };
    Some((s(&field["type"]), value))
}
fn binding(cfg: &V, id: &str, key: &str) -> V {
    if !id.is_empty() {
        return custom(cfg, id)
            .map(|(kind, v)| json!({"type":kind,"value":v}))
            .unwrap_or_default();
    }
    let value = setting(cfg, key);
    let kind = match key.rsplit('.').next().unwrap_or("") {
        "avatar" | "portrait" | "logo" | "sponsorLogo" | "image" | "defaultAvatarCT"
        | "defaultAvatarT" => "image",
        "color" | "ctColor" | "tColor" => "color",
        _ if value.is_some_and(V::is_boolean) => "toggle",
        _ if value.is_some_and(V::is_number) => "number",
        _ => "text",
    };
    json!({"type":kind,"value":value})
}
fn short(text: &str, limit: usize) -> String {
    if text.encode_utf16().count() <= limit {
        return text.into();
    }
    let mut output =
        String::from_utf16_lossy(&text.encode_utf16().take(limit - 1).collect::<Vec<_>>());
    output.push('…');
    output
}
fn bounded(v: &V, level: u8, budget: &mut i32) -> V {
    if let Some(x) = v.as_str() {
        return json!(short(x, 160));
    }
    if !v.is_object() && !v.is_array() {
        return v.clone();
    }
    *budget -= 1;
    if level > 4 || *budget < 0 {
        return json!("…");
    }
    if v.is_array() {
        return V::Array(
            arr(v)
                .iter()
                .take(20)
                .map(|i| bounded(i, level + 1, budget))
                .collect(),
        );
    }
    V::Object(
        pairs(v)
            .take(20)
            .filter(|(key, _)| !forbidden(key))
            .map(|(key, item)| (key.clone(), bounded(item, level + 1, budget)))
            .collect(),
    )
}
fn image(element: &V, cfg: &V, f: &V) -> V {
    let players = arr(&f["players"]);
    let source = s(&element["playerSource"]);
    let player = match source {
        "steamId" => players.iter().find(|p| p["id"] == element["steamId"]),
        "rosterLeft" | "rosterRight" => {
            let side = &f["teamSides"][if source == "rosterLeft" { "A" } else { "B" }];
            players
                .iter()
                .filter(|p| p["team"] == *side)
                .nth((n(&element["playerSlot"]).max(1) - 1) as usize)
        }
        _ => players.iter().find(|p| p["id"] == f["observed"]),
    };
    let mut id = player
        .map(|p| s(&p["id"]))
        .unwrap_or(if source == "steamId" {
            s(&element["steamId"])
        } else {
            ""
        });
    let profile = arr(&cfg["library"]["players"])
        .iter()
        .find(|p| p["steamId"] == id)
        .unwrap_or(&V::Null);
    if player.is_none() && profile.is_null() {
        id = ""
    }
    let player = player.unwrap_or(&V::Null);
    let team = if player["team"] == "T" { "T" } else { "CT" };
    let demo = id
        .strip_prefix("demo-")
        .and_then(|id| id.parse::<usize>().ok())
        .and_then(|idx| {
            [
                "rook", "ark", "mico", "rainy", "zed", "sayo", "echo", "zen", "coco", "kai",
            ]
            .get(idx)
            .copied()
        })
        .map(|name| format!("/assets/demo-players/{name}.svg"))
        .unwrap_or_default();
    let custom = &cfg["players"][id];
    let fallback = format!("/assets/logos/player_{team}_default.png");
    let src = if id.is_empty() {
        s(&element["asset"])
    } else if element["assetField"] == "portrait" {
        if s(&profile["portrait"]).is_empty() {
            s(&element["asset"])
        } else {
            s(&profile["portrait"])
        }
    } else {
        [
            s(&custom["avatar"]),
            s(&profile["avatar"]),
            demo.as_str(),
            s(&cfg["focus"][format!("defaultAvatar{team}")]),
        ]
        .into_iter()
        .find(|v| !v.is_empty())
        .unwrap_or(&fallback)
    };
    json!({"steamId":id,"src":src,"name":([s(&custom["name"]),s(&profile["name"]),s(&player["name"])]).into_iter().find(|v|!v.is_empty()).unwrap_or("")})
}
pub(super) fn resolve(f: &V, raw: &V, cfg: &V) -> V {
    let canvas = &cfg["canvas"];
    let mut out = json!({"nodes":{},"elements":{}});
    for (id, node) in pairs(&canvas["nodes"]) {
        if let Some(b) = node.get("binding") {
            out["nodes"][id] = binding(cfg, s(&b["fieldId"]), s(&b["path"]))
        }
    }
    for el in arr(&canvas["elements"]) {
        let id = s(&el["id"]);
        let fallback = el["defaultText"].as_str().unwrap_or("—");
        let mut value = json!({});
        let text = match s(&el["type"]) {
            "steam-image" => {
                out["elements"][id] = image(el, cfg, f);
                continue;
            }
            "gsi" => {
                let result = match path(raw, s(&el["gsiPath"])) {
                    None => fallback.to_owned(),
                    Some(v) if v.is_object() || v.is_array() => bounded(v, 0, &mut 100).to_string(),
                    Some(v) if v.is_null() => "null".into(),
                    Some(v) => strval(v),
                };
                short(&result, 500)
            }
            "setting" => {
                let bound = binding(cfg, s(&el["fieldId"]), s(&el["settingPath"]));
                if bound["type"] == "image" {
                    value["image"] = json!(true);
                    value["src"] = bound["value"].clone()
                }
                if bound["value"].is_null() {
                    short(fallback, 2000)
                } else {
                    short(&strval(&bound["value"]), 20000)
                }
            }
            _ => continue,
        };
        value["text"] = json!(format!("{}{}{}", s(&el["prefix"]), text, s(&el["suffix"])));
        out["elements"][id] = value
    }
    out
}
