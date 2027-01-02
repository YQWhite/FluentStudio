use super::*;
pub fn int(v: &V, lo: u64, hi: u64) -> bool {
    v.as_u64().is_some_and(|n| (lo..=hi).contains(&n))
}
pub fn range(v: &V, lo: f64, hi: f64) -> bool {
    v.as_f64().is_some_and(|n| (lo..=hi).contains(&n))
}
pub fn text(v: &V, max: usize) -> bool {
    v.as_str().is_some_and(|x| x.encode_utf16().count() <= max)
}
pub fn color(v: &V) -> bool {
    re!(r"^#[a-fA-F0-9]{6}$").is_match(s(v))
}
pub fn image(v: &V) -> bool {
    if v == "" {
        return true;
    }
    text(v, 1999)
        && re!(r"^/(assets|uploads)/[a-zA-Z0-9_./% -]+$").is_match(s(v))
        && s(v).split('/').skip(1).all(|part| {
            archive::decode(part).is_ok_and(|v| {
                !matches!(v.as_str(), "" | "." | "..")
                    && !v.contains(['\\', '/', '?', '#', ':'])
                    && !re!(r"(?i)%[a-f0-9]{2}").is_match(&v)
                    && !v.chars().any(char::is_control)
            })
        })
}
pub fn steam(v: &V) -> bool {
    re!(r"^7656119[0-9]{10}$").is_match(s(v))
}
pub fn extras(v: &V) -> R<()> {
    tree(v, 0)?;
    check!(v["version"] == 1, "无法读取完整配置扩展项");
    if let Some(prefs)=v.get("clientPreferences"){preferences::validate(prefs)?}
    if let Some(hud)=v.get("hudEnabled"){check!(hud.is_boolean(),"HUD 输出开关无效");}
    if let Some(display)=v.get("preferredDisplay"){check!(text(display,128)&&!s(display).chars().any(char::is_control),"显示器标识无效");}
    if let Some(ndi)=v.get("replayNdiName"){check!(text(ndi,120)&&!s(ndi).chars().any(char::is_control),"NDI 源名称无效");}
    if let Some(mode)=v.get("replayNetworkMode"){check!(matches!(s(mode),"lan"|"p2p"),"回放网络模式无效");}
    if let Some(bg) = v.get("clientBackground") {
        check!(bg==""||re!(r"(?i)^/uploads/[a-f0-9]{24,64}\.(png|jpe?g|jpe|jfif|webp|gif|avif|bmp|dib|svg|ico)$").is_match(s(bg)),"客户端背景图片路径无效");
    }
    if let Some(r) = v.get("replay") {
        check!(
            r.as_object().is_some_and(|m| m
                .keys()
                .all(|k| matches!(k.as_str(), "gotvDelay" | "pre" | "post" | "retentionRounds")))
                && range(&r["gotvDelay"], 0., 180.)
                && range(&r["pre"], 1., 10.)
                && range(&r["post"], 1., 8.)
                && r.get("retentionRounds").is_none_or(|v| int(v, 1, 20)),
            "回放时长配置无效"
        );
    }
    let r = &v["directorRadar"];
    check!(
        r.is_null()
            || int(&r["playerSize"], 12, 42)
                && int(&r["iconSize"], 10, 40)
                && r["highlightHeldUtility"].is_boolean()
                && r["showTrajectories"].is_boolean(),
        "导播地图设置无效"
    );
    check!(
        v["observer"].is_null() || v["observer"].is_object(),
        "导播配置无效"
    );
    crate::director::validate_configuration(&v["observer"])?;
    if let Some(options) = v.get("hlae") {
        crate::director::normalize_launch_options(options)?;
    }
    Ok(())
}
fn picker(row: &V, teams: &V) -> Option<&'static str> {
    match s(&row["pickerKey"]) {
        "A" => return Some("A"),
        "B" => return Some("B"),
        "decider" => return Some("decider"),
        _ => {}
    }
    let norm = |x: &V| {
        s(x).split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_uppercase()
    };
    let p = norm(&row["picker"]);
    if matches!(&*p, "DECIDER" | "决胜图") {
        return Some("decider");
    }
    let mut matched = ["A", "B"].into_iter().filter(|k| {
        ["name", "short"].iter().any(|f| {
            let name = norm(&teams[*k][*f]);
            !name.is_empty() && (p == name || p == format!("{name} PICK"))
        })
    });
    matched.next().filter(|_| matched.next().is_none())
}
fn map_name(v: &V) -> String {
    let name = s(v)
        .trim()
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default()
        .to_lowercase();
    let name = name
        .strip_prefix("de_")
        .or_else(|| name.strip_prefix("cs_"))
        .unwrap_or(&name);
    re!(r"^dust[\s_-]?(?:2|ii)$")
        .replace(name, "dust2")
        .into_owned()
}
pub fn veto(next: &mut V, previous: &V) {
    let teams = next["teams"].clone();
    if let Some(rows) = next["veto"].as_array_mut() {
        for row in rows {
            if !row.is_object() || row.get("pickerKey").is_some() {
                continue;
            }
            let key = arr(&previous["veto"])
                .iter()
                .find(|r| {
                    r["picker"] == row["picker"] && map_name(&r["map"]) == map_name(&row["map"])
                })
                .and_then(|r| picker(r, &previous["teams"]))
                .or_else(|| picker(row, &teams));
            if let Some(k) = key {
                row["pickerKey"] = json!(k)
            }
        }
    }
}
fn leaf(path: &str, v: &V, default: &V) -> bool {
    if std::mem::discriminant(v) != std::mem::discriminant(default) {
        return false;
    }
    match path {
        "event" | "stage" | "broadcast.title" => text(v, 100),
        "announcement.title" => text(v, 120),
        "announcement.subtitle" | "broadcast.subtitle" => text(v, 160),
        "matchRules.bestOf" => matches!(v.as_i64(), Some(1 | 3 | 5)),
        "matchRules.regulationHalf" => int(v, 1, 30),
        "matchRules.overtimeHalf" => int(v, 1, 15),
        "teams.A.name" | "teams.B.name" | "broadcast.brandText" | "broadcast.location" => {
            text(v, 80)
        }
        "teams.A.short" | "teams.B.short" => text(v, 12),
        "teams.A.side" | "teams.B.side" => matches!(s(v), "CT" | "T"),
        "teams.A.series" | "teams.B.series" => int(v, 0, 3),
        "teams.A.color"
        | "teams.B.color"
        | "broadcast.ctColor"
        | "broadcast.tColor"
        | "broadcast.transition.color"
        | "broadcast.transition.accent" => color(v),
        "teams.A.logo"
        | "teams.B.logo"
        | "broadcast.sponsorLogo"
        | "broadcast.transition.logo"
        | "broadcast.coaches.A.avatar"
        | "broadcast.coaches.B.avatar"
        | "focus.defaultAvatarCT"
        | "focus.defaultAvatarT" => image(v),
        "broadcast.coaches.A.name" | "broadcast.coaches.B.name" => text(v, 60),
        "radar.fps" => matches!(v.as_i64(), Some(15 | 30 | 60)),
        "radar.quality" => matches!(s(v), "balanced" | "low"),
        "radar.size" => range(v, 240., 460.),
        "radar.opacity" | "media.volume" => range(v, 0., 1.),
        "output.width" => matches!(v.as_i64(), Some(1920 | 2560 | 3840)),
        "output.height" => matches!(v.as_i64(), Some(1080 | 1440 | 2160)),
        "output.safeArea" => range(v, 0., 80.),
        "sponsors.interval" => range(v, 3., 120.),
        "broadcast.motion" => matches!(s(v), "full" | "reduced" | "off"),
        "broadcast.winStreakThreshold" => int(v, 2, 30),
        "broadcast.overtimeIntroSeconds" => int(v, 1, 60),
        "broadcast.transition.style" => matches!(s(v), "stinger" | "fade" | "cut"),
        "broadcast.transition.durationMs" => int(v, 400, 3000),
        "schemaVersion" => v == 2,
        "canvas.version"
        | "studio.version"
        | "media.version"
        | "logic.version"
        | "tournaments.version" => v == 1,
        _ => true,
    }
}
fn walk(v: &V, d: &V, path: &str, issues: &mut Vec<String>) {
    if !leaf(path, v, d) {
        issues.push(path.into());
        return;
    }
    if let Some(m) = d.as_object() {
        for (k, default) in m {
            if path.is_empty() && k == "layoutLibrary" {
                continue;
            }
            let key = if path.is_empty() {
                k.clone()
            } else {
                format!("{path}.{k}")
            };
            walk(&v[k], default, &key, issues)
        }
    }
}
fn veto_ok(x: &V) -> bool {
    x["map"].is_string()
        && x["picker"].is_string()
        && x["score"].is_string()
        && matches!(s(&x["state"]), "complete" | "live" | "next")
        && x.get("action")
            .is_none_or(|v| matches!(s(v), "pick" | "ban"))
        && x.get("pickerKey")
            .is_none_or(|v| matches!(s(v), "A" | "B" | "decider"))
        && (x["action"] != "ban" || matches!(s(&x["pickerKey"]), "A" | "B"))
        && x.get("resultKnown").is_none_or(V::is_boolean)
}
pub fn settings(v: &V) -> R<()> {
    changed_settings(v, &V::Null)
}
pub fn changed_settings(v: &V, previous: &V) -> R<()> {
    tree(v, 0)?;
    let mut issues = vec![];
    walk(v, &DEFAULTS, "", &mut issues);
    if let Some(key) = issues.first() {
        return Err(format!("设置字段无效或超出范围 {key}"));
    }
    check!(
        v["teams"]["A"]["side"] != v["teams"]["B"]["side"],
        "两个队伍需要分属 CT 和 T"
    );
    check!(
        v["output"]["width"].as_u64().unwrap_or(0) * 9
            == v["output"]["height"].as_u64().unwrap_or(0) * 16,
        "请选择 1080p、1440p 或 4K"
    );
    check!(
        arr(&v["veto"]).len() <= 7 && arr(&v["veto"]).iter().all(veto_ok),
        "地图序列无效"
    );
    let mut ids = HashSet::new();
    let items = arr(&v["sponsors"]["items"]);
    check!(
        items.len() <= 24
            && items
                .iter()
                .all(|x| re!(r"^[A-Za-z0-9_-]{1,64}$").is_match(s(&x["id"]))
                    && ids.insert(s(&x["id"]))
                    && text(&x["name"], 80)
                    && image(&x["image"])),
        "赞助商图片或轮播参数无效"
    );
    let b = &v["broadcast"];
    for key in ["A", "B"] {
        check!(
            b["coaches"][key]
                .get("steamId")
                .is_none_or(|v| v == "" || steam(v)),
            "暂停教练 SteamID 无效"
        );
    }
    let mut scenes = HashSet::from(["game", "veto", "results", "lineup", "break"]);
    let custom = arr(&b["customScenes"]);
    check!(
        custom.len() <= 12
            && custom
                .iter()
                .all(|x| re!(r"^scene_[a-z0-9-]{1,48}$").is_match(s(&x["id"]))
                    && scenes.insert(s(&x["id"]))
                    && text(&x["name"], 32)
                    && !s(&x["name"]).trim().is_empty()
                    && !s(&x["name"]).chars().any(char::is_control))
            && scenes.contains(s(&b["scene"])),
        "播出场景无效或不存在"
    );
    if previous["library"] != v["library"] {
        library::validate(&v["library"])?;
    }
    if ["canvas", "logic", "studio"]
        .iter()
        .any(|k| previous[*k] != v[*k])
        || !arr(&v["studio"]["fields"]).is_empty()
    {
        canvas::validate(v)?;
    }
    if previous["media"] != v["media"] {
        media::validate(&v["media"])?;
    }
    Ok(())
}
fn future(v: &V) -> bool {
    let newer =
        |p: &V, max: u64| p.as_u64().or_else(|| s(p).parse().ok()).unwrap_or_default() > max;
    newer(&v["schemaVersion"], 2)
        || newer(&v["layoutLibrary"]["version"], 2)
        || ["canvas", "media", "logic", "studio", "tournaments"]
            .iter()
            .any(|k| newer(&v[*k]["version"], 1))
        || arr(&v["canvas"]["elements"])
            .iter()
            .any(|e| e["type"].is_string() && !arr(&CATALOG["types"]).contains(&e["type"]))
        || arr(&v["layoutLibrary"]["items"])
            .iter()
            .any(|x| future(&x["configuration"]))
}
pub fn migrate(input: &V) -> R<(V, Vec<V>, bool)> {
    check!(input.is_object(), "配置根节点无效");
    tree(input, 0)?;
    let mut next = DEFAULTS.clone();
    merge(&mut next, input);
    if future(input) {
        return Ok((
            next,
            vec![json!({"path":"schemaVersion","reason":"配置来自较新版本，原文件不会被覆盖。"})],
            true,
        ));
    }
    let mut issues = vec![];
    next["schemaVersion"] = json!(2);
    if input.get("sponsors").is_none() && !s(&input["broadcast"]["sponsorLogo"]).is_empty() {
        next["sponsors"] = json!({"enabled":true,"interval":10,"items":[{"id":"legacy-sponsor","name":"合作伙伴","image":input["broadcast"]["sponsorLogo"]}]});
        issues.push(json!({"path":"sponsors","reason":"已迁移旧版赞助商图片。"}));
    }
    if input.get("broadcast").is_none() && next["radar"]["size"] == 370 {
        next["radar"]["size"] = json!(452);
        issues.push(json!({"path":"radar.size","reason":"已迁移旧版雷达默认尺寸。"}))
    }
    let mut preserved = vec![];
    library::repair(&mut next["library"], &mut issues, &mut preserved);
    let mut invalid = vec![];
    walk(&next, &DEFAULTS, "", &mut invalid);
    for path in invalid {
        let ptr = format!("/{}", path.replace('.', "/"));
        let fallback = DEFAULTS.pointer(&ptr).unwrap();
        let old = next.pointer_mut(&ptr).ok_or("配置路径无效")?;
        let converted = if fallback.is_number() {
            serde_json::from_str::<V>(s(old).trim()).ok()
        } else if fallback.is_boolean() && (*old == 1 || *old == 0) {
            Some(json!(*old == 1))
        } else {
            None
        };
        *old = converted
            .filter(|x| leaf(&path, x, fallback))
            .unwrap_or_else(|| fallback.clone());
        issues.push(json!({"path":path,"reason":"仅修复此无效字段，其余配置保留。"}));
    }
    if next["teams"]["A"]["side"] == next["teams"]["B"]["side"] {
        let key = if !matches!(s(&input["teams"]["A"]["side"]), "CT" | "T") {
            "A"
        } else {
            "B"
        };
        next["teams"][key]["side"] = json!(if next["teams"][key]["side"] == "T" {
            "CT"
        } else {
            "T"
        });
        issues.push(json!({"path":format!("teams.{key}.side"),"reason":"已修复重复阵营。"}));
    }
    let out = &mut next["output"];
    if out["width"].as_u64().unwrap_or(0) * 9 != out["height"].as_u64().unwrap_or(0) * 16 {
        if !matches!(input["output"]["width"].as_u64(), Some(1920 | 2560 | 3840)) {
            out["width"] = json!(out["height"].as_u64().unwrap_or(1080) * 16 / 9)
        } else {
            out["height"] = json!(out["width"].as_u64().unwrap_or(1920) * 9 / 16)
        }
        issues.push(json!({"path":"output","reason":"已修复分辨率比例。"}));
    }
    let mut preserve = |path: String, val: V| {
        issues.push(json!({"path":path,"reason":"原始字段已移入兼容资料。"}));
        preserved.push(json!({"path":path,"value":val}));
    };
    if let Some(rows) = next["veto"].as_array_mut() {
        let mut index = 0;
        rows.retain_mut(|x| {
            let i = index;
            index += 1;
            if !x.is_object() || i >= 7 {
                preserve(format!("veto[{i}]"), x.clone());
                return false;
            }
            if !veto_ok(x) {
                preserve(format!("veto[{i}]"), x.clone())
            }
            for (k, d) in [
                ("map", "Mirage"),
                ("picker", ""),
                ("score", ""),
                ("state", "next"),
            ] {
                if !x[k].is_string() {
                    x[k] = json!(d)
                }
            }
            if !matches!(s(&x["state"]), "live" | "complete" | "next") {
                x["state"] = json!("next")
            }
            if x.get("resultKnown").is_some_and(|v| !v.is_boolean()) {
                x["resultKnown"] = json!(false)
            }
            if x.get("pickerKey")
                .is_some_and(|v| !matches!(s(v), "A" | "B" | "decider"))
            {
                remove(x, "pickerKey");
            }
            if x.get("action")
                .is_some_and(|v| !matches!(s(v), "pick" | "ban"))
                || x["action"] == "ban" && !matches!(s(&x["pickerKey"]), "A" | "B")
            {
                remove(x, "action");
            }
            true
        });
    }
    if let Some(rows) = next["sponsors"]["items"].as_array_mut() {
        let mut unique = HashSet::new();
        let mut idx = 0;
        rows.retain_mut(|x| {
            let i = idx;
            idx += 1;
            if !x.is_object() || i >= 24 {
                preserve(format!("sponsors.items[{i}]"), x.clone());
                return false;
            }
            let valid = re!(r"^[A-Za-z0-9_-]{1,64}$").is_match(s(&x["id"]))
                && unique.insert(s(&x["id"]).to_owned());
            if !valid || !text(&x["name"], 80) || !image(&x["image"]) {
                preserve(format!("sponsors.items[{i}]"), x.clone());
            }
            if !valid {
                let mut id = format!("legacy-sponsor-{i}");
                while !unique.insert(id.clone()) {
                    id.push('_')
                }
                x["id"] = json!(id);
            }
            if !text(&x["name"], 80) {
                x["name"] = json!("")
            }
            if !image(&x["image"]) {
                x["image"] = json!("")
            }
            true
        });
    }
    if media::validate(&next["media"]).is_err() {
        let source = next["media"].take();
        preserve("media".into(), source.clone());
        let mut clean = DEFAULTS["media"].clone();
        for (k, v) in source.as_object().into_iter().flatten() {
            if k == "rules" {
                for row in arr(v).iter().take(32) {
                    let mut candidate = clean.clone();
                    candidate["rules"].as_array_mut().unwrap().push(row.clone());
                    if media::validate(&candidate).is_ok() {
                        clean = candidate
                    }
                }
            } else if let Some(fields) = v.as_object() {
                for (field, value) in fields {
                    if !clean[k].is_object() {
                        continue;
                    }
                    let mut candidate = clean.clone();
                    candidate[k][field] = value.clone();
                    if media::validate(&candidate).is_ok() {
                        clean = candidate
                    }
                }
            } else {
                let mut candidate = clean.clone();
                candidate[k] = v.clone();
                if media::validate(&candidate).is_ok() {
                    clean = candidate
                }
            }
        }
        next["media"] = clean;
    }
    canvas::repair(&mut next, &mut issues, &mut preserved);
    if layout::upgrade(&mut next)
        .and_then(|_| layout::validate_library(&next["layoutLibrary"]))
        .is_err()
    {
        issues.push(
            json!({"path":"layoutLibrary","reason":"布局列表格式暂不可识别，原始资料已保留。"}),
        );
        preserved.push(json!({"path":"layoutLibrary","value":input["layoutLibrary"]}));
        next["layoutLibrary"] = DEFAULTS["layoutLibrary"].clone();
    }
    if !preserved.is_empty() {
        let mut key = "_fluentMigrationPreserved".to_string();
        while next.get(&key).is_some() {
            key.push('_')
        }
        next[key] = V::Array(preserved)
    }
    settings(&next)?;
    crate::tournaments::validate_tournaments(&next["tournaments"])?;
    Ok((next, issues, false))
}
