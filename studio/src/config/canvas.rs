use super::*;
use validate::{color, image, int, range, text};

fn valid_field_id(v: &V) -> bool {
    re!(r"^field_[A-Za-z0-9_-]{1,80}$").is_match(s(v))
}
fn value_ok(f: &V, v: &V) -> bool {
    match s(&f["type"]) {
        "text" => text(v, 1000) && !s(v).chars().any(char::is_control),
        "textarea" => text(v, 20000),
        "number" => range(
            v,
            f["min"].as_f64().unwrap_or(f64::MIN),
            f["max"].as_f64().unwrap_or(f64::MAX),
        ),
        "color" => color(v),
        "image" => image(v),
        "toggle" => v.is_boolean(),
        "select" => arr(&f["options"]).iter().any(|opt| opt["value"] == *v),
        _ => false,
    }
}
fn parts(path: &str) -> R<Vec<String>> {
    check!(path.len() <= 512 && !path.is_empty(), "配置路径无效");
    let path = path.strip_prefix("$.").unwrap_or(path);
    let mut out = vec![];
    let mut offset = 0;
    for cap in re!(r#"(?:^|\.)([a-zA-Z0-9_$-]+)|\[\s*(?:["']([^"'\\]+)["']|([0-9]+))\s*\]"#)
        .captures_iter(path)
    {
        let token = cap.get(0).unwrap();
        check!(token.start() == offset, "配置路径无效");
        let value = cap.iter().skip(1).flatten().next().unwrap().as_str();
        check!(
            !reserved(value)
                && !matches!(value, "auth" | "token")
                && value.len() <= 128
                && out.len() < 32,
            "配置路径无效"
        );
        out.push(value.to_owned());
        offset = token.end();
    }
    check!(offset == path.len() && !out.is_empty(), "配置路径无效");
    Ok(out)
}
fn proxy(path: &str) -> R<String> {
    let path = parts(path)?;
    let dotted = path.join(".");
    check!(re!(r"^(?:event|stage|mapScoreSync|matchRules\.(?:bestOf|autoSides|regulationHalf|overtimeHalf)|focus\.(?:showAvatar|showAvatarBackground|showPortrait|hideDefaultAvatar|hideRosterDefaultAvatars|defaultAvatarCT|defaultAvatarT)|sponsors\.(?:enabled|interval|items\.\d+\.(?:name|image))|teams\.[AB]\.(?:name|short|logo|color|roster\.\d+|side|series)|visible\.(?:scoreboard|rosters|radar|focus|series|announcement|killfeed)|radar\.(?:fps|effects|quality|size|opacity)|output\.(?:width|height|safeArea)|announcement\.(?:visible|title|subtitle)|veto\.\d+\.(?:map|picker|pickerKey|score|state|resultKnown)|players\.7656119[0-9]{10}\.(?:name|avatar)|library\.(?:players\.\d+\.(?:name|realName|country|avatar|portrait|cameraUrl|cameraEnabled)|teams\.\d+\.(?:name|short|logo|color|roster\.\d+))|broadcast\.(?:showGG|overtimePersistent|pauseBrowserAudio|pauseSystemAudio|overtimeIntroSeconds|motion|ctColor|tColor|scene|title|subtitle|coaches\.[AB]\.(?:name|avatar|steamId)|sponsorLogo|brandText|location)|media\.(?:enabled|volume|fadeInMs|fadeOutMs|pause\.(?:enabled|splitKinds|splitSides|resume|fadeInMs|fadeOutMs)|roundWin\.(?:enabled|splitMatchWin)))$").is_match(&dotted)&&!path.iter().any(|p|p.contains(['.','/','~'])),"不可绑定的设置路径");
    Ok(format!("/{}", path.join("/")))
}
pub(super) fn keys(v: &V, allowed: &str) -> bool {
    v.as_object()
        .is_some_and(|m| m.keys().all(|k| allowed.split_whitespace().any(|x| x == k)))
}
fn studio(v: &V) -> R<()> {
    let st = &v["studio"];
    check!(
        st["version"] == 1
            && st["fields"].is_array()
            && arr(&st["fields"]).len() <= 128
            && keys(st, "version fields values"),
        "Studio 版本无效或超过 128 个控件"
    );
    let mut fields = HashMap::new();
    for f in arr(&st["fields"]) {
        check!(keys(f,"id label type section group position order defaultValue options min max step settingPath")&&valid_field_id(&f["id"])&&fields.insert(s(&f["id"]),f).is_none()&&text(&f["label"],80)&&!s(&f["label"]).trim().is_empty()&&text(&f["group"],80)&&int(&f["position"],0,100)&&int(&f["order"],0,1000)&&matches!(s(&f["section"]),"overview"|"match"|"radar"|"output"|"setup"|"customize"),"Studio 控件定义无效");
        if f["type"] == "select" {
            let mut seen = HashSet::new();
            let opts = arr(&f["options"]);
            check!(
                (1..=128).contains(&opts.len())
                    && opts.iter().all(|x| keys(x, "label value")
                        && text(&x["label"], 80)
                        && !s(&x["label"]).trim().is_empty()
                        && (text(&x["value"], 1000)
                            || x["value"].is_boolean()
                            || x["value"].is_number())
                        && seen.insert(x["value"].to_string())),
                "下拉控件选项无效或重复"
            );
        } else {
            check!(f.get("options").is_none(), "仅下拉控件可定义选项");
        }
        for key in ["min", "max", "step"] {
            if let Some(x) = f.get(key) {
                check!(
                    f["type"] == "number"
                        && x.is_number()
                        && (key != "step" || x.as_f64().unwrap_or(0.) > 0.),
                    "数字范围或步长无效"
                );
            }
        }
        check!(value_ok(f, &f["defaultValue"]), "Studio 控件默认值无效");
        if let Some(p) = f.get("settingPath") {
            let ptr = proxy(s(p))?;
            if let Some(leaf) = v.pointer(&ptr) {
                check!(
                    std::mem::discriminant(leaf) == std::mem::discriminant(&f["defaultValue"]),
                    "代理控件类型与原设置不符"
                );
            }
        }
    }
    for (id, x) in st["values"].as_object().ok_or("Studio 控件值无效")? {
        check!(
            fields.get(id.as_str()).is_some_and(|f| value_ok(f, x)),
            format!("无效的 Studio 控件值 {id}")
        );
    }
    Ok(())
}
pub fn apply_patch(next: &mut V, patch: &V) -> R<()> {
    tree(patch, 0)?;
    let old = next["studio"]["values"].clone();
    let replace = patch["studio"].get("fields").is_some();
    for (k, v) in patch.as_object().ok_or("配置必须为对象")? {
        if DEFAULTS.get(k).is_none() || k == "schemaVersion" {
            continue;
        }
        match k.as_str() {
            "canvas" => {
                check!(v.is_object(), "画布格式无效");
                next[k] = DEFAULTS[k].clone();
                merge(&mut next[k], v);
                normalize_canvas(&mut next[k]);
            }
            "studio" if replace => next[k] = v.clone(),
            "media" if v["version"] == 1 => {
                next[k] = DEFAULTS[k].clone();
                merge(&mut next[k], v);
            }
            _ => merge(&mut next[k], v),
        }
    }
    if let Some(values) = patch["studio"]["values"].as_object() {
        studio(next)?;
        for (id, val) in values {
            if replace && old[id] == *val {
                continue;
            }
            if let Some(path) = arr(&next["studio"]["fields"])
                .iter()
                .find(|f| f["id"] == *id)
                .and_then(|f| f["settingPath"].as_str())
            {
                let ptr = proxy(path)?;
                let target = next.pointer_mut(&ptr).ok_or("控件绑定的设置不存在")?;
                check!(
                    std::mem::discriminant(target) == std::mem::discriminant(val),
                    "控件绑定类型不符"
                );
                *target = val.clone();
            }
        }
    }
    Ok(())
}
fn expr(e: &V, depth: usize, count: &mut usize, edges: &mut Vec<String>) -> R<()> {
    *count += 1;
    check!(
        depth <= 8 && *count <= 256,
        "规则最多嵌套 8 层、包含 256 个条件"
    );
    match s(&e["kind"]) {
        "all" | "any" => {
            check!(
                keys(e, "kind items") && (1..=32).contains(&arr(&e["items"]).len()),
                "条件组合需要 1–32 项"
            );
            for sub in arr(&e["items"]) {
                expr(sub, depth + 1, count, edges)?
            }
        }
        "not" => {
            check!(keys(e, "kind item"), "否定条件无效");
            expr(&e["item"], depth + 1, count, edges)?;
        }
        "condition" => {
            check!(
                keys(e, "kind conditionId")
                    && re!(r"^condition_[A-Za-z0-9_-]{1,80}$").is_match(s(&e["conditionId"])),
                "规则标识无效"
            );
            edges.push(format!("c:{}", s(&e["conditionId"])))
        }
        "layer" => {
            check!(
                keys(e, "kind nodeId op")
                    && matches!(s(&e["op"]), "visible" | "hidden")
                    && parts(s(&e["nodeId"])).is_ok(),
                "图层判断无效"
            );
            edges.push(format!("n:{}", s(&e["nodeId"])))
        }
        "switch" => {
            check!(
                keys(e, "kind fieldId") && valid_field_id(&e["fieldId"]),
                "控件标识无效"
            );
        }
        "state" | "gsi" => {
            check!(keys(e, "kind path op value"), "条件含未知字段");
            if e["kind"] == "state" {
                check!(arr(&CATALOG["paths"]).contains(&e["path"]), "条件状态无效");
            } else {
                parts(s(&e["path"]))?;
            }
            let value = &e["value"];
            check!(
                match s(&e["op"]) {
                    "exists" | "missing" => e.get("value").is_none(),
                    "gt" | "lt" | "gte" | "lte" => value.is_number(),
                    "eq" | "ne" =>
                        e.get("value").is_some() && !value.is_array() && !value.is_object(),
                    "contains" => value.is_string(),
                    _ => false,
                },
                "比较方式或取值无效"
            );
        }
        _ => return Err("不支持的规则类型".into()),
    }
    Ok(())
}
pub(super) fn expression(e: &V) -> R<Vec<String>> {
    let mut edges = vec![];
    expr(e, 1, &mut 0, &mut edges)?;
    Ok(edges)
}
fn logic(v: &V) -> R<()> {
    let mut graph = HashMap::new();
    let conditions = arr(&v["logic"]["conditions"]);
    check!(
        conditions.len() <= 64 && keys(&v["logic"], "version conditions"),
        "显示条件超过 64 个或含未知字段"
    );
    for x in conditions {
        let id = s(&x["id"]);
        check!(
            keys(x, "id name when")
                && re!(r"^condition_[A-Za-z0-9_-]{1,80}$").is_match(id)
                && text(&x["name"], 60)
                && !s(&x["name"]).trim().is_empty()
                && graph
                    .insert(format!("c:{id}"), expression(&x["when"])?)
                    .is_none(),
            "条件名称或标识无效"
        );
    }
    for (id, node) in v["canvas"]["nodes"].as_object().ok_or("图层列表无效")? {
        if let Some(rule) = node.get("logic") {
            check!(
                keys(rule, "when then else")
                    && ["then", "else"]
                        .iter()
                        .all(|k| matches!(s(&rule[*k]), "show" | "hide" | "default")),
                "图层显示动作无效"
            );
            graph.insert(format!("n:{id}"), expression(&rule["when"])?);
        }
    }
    if graph.is_empty() {
        return Ok(());
    }
    for (id, parent) in CATALOG["nodes"].as_object().unwrap() {
        if let Some(p) = parent.as_str() {
            graph
                .entry(format!("n:{id}"))
                .or_default()
                .push(format!("n:{p}"));
        }
    }
    let mut indegree = HashMap::new();
    for (node, edges) in &graph {
        indegree.entry(node).or_insert(0);
        for target in edges {
            *indegree.entry(target).or_insert(0) += 1;
        }
    }
    let mut ready = indegree
        .iter()
        .filter_map(|(k, d)| (*d == 0).then_some(*k))
        .collect::<Vec<_>>();
    let mut seen = 0;
    while let Some(node) = ready.pop() {
        seen += 1;
        for key in graph.get(node).into_iter().flatten() {
            let n = indegree.get_mut(key).unwrap();
            *n -= 1;
            if *n == 0 {
                ready.push(key)
            }
        }
    }
    check!(seen == indegree.len(), "条件或图层之间存在循环引用");
    Ok(())
}
use super::styles::css;
fn typography(k: &str, v: &V) -> bool {
    match k {
        "fontSize" => range(v, 6., 200.),
        "fontWeight" => int(v, 100, 900),
        "lineHeight" => range(v, 0.7, 3.),
        "letterSpacing" => range(v, -5., 30.),
        "fontFamily" => arr(&CATALOG["fonts"]).contains(v),
        "fontAsset" => {
            v == "" || re!(r"(?i)^/uploads/[a-f0-9]{24,64}\.(otf|ttf|woff2?)$").is_match(s(v))
        }
        "italic" | "underline" => v.is_boolean(),
        "align" => matches!(s(v), "left" | "right" | "center" | "justify"),
        "color" => re!(r"(?i)^#(?:[a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})$").is_match(s(v)),
        _ => false,
    }
}
fn node_field(k: &str, v: &V) -> bool {
    match k {
        "x" | "y" => range(v, -5., 5.),
        "scale" => range(v, 0.1, 5.),
        "z" => v.as_i64().is_some_and(|n| (-10000..=10000).contains(&n)),
        "hidden" | "locked" | "deleted" => v.is_boolean(),
        "prefix" | "suffix" => text(v, 80),
        "text" => text(v, 200),
        "css" => css(v),
        "asset" => image(v),
        "typography" => v
            .as_object()
            .is_some_and(|m| m.iter().all(|(k, x)| typography(k, x))),
        "frame" => {
            keys(v, "width height overflow wrap")
                && range(&v["width"], 1., 3840.)
                && range(&v["height"], 1., 2160.)
                && matches!(s(&v["overflow"]), "visible" | "clip" | "ellipsis")
                && v["wrap"].is_boolean()
                && !(v["wrap"] == true && v["overflow"] == "ellipsis")
        }
        "logic" => v.is_object(),
        "binding" => match s(&v["source"]) {
            "setting" => keys(v, "source path") && proxy(s(&v["path"])).is_ok(),
            "custom" => keys(v, "source fieldId") && valid_field_id(&v["fieldId"]),
            _ => false,
        },
        _ => false,
    }
}
fn element_field(k: &str, v: &V) -> bool {
    match k {
        "name" => text(v, 60) && !s(v).trim().is_empty(),
        "opacity" => range(v, 0., 1.),
        "width" => range(v, 1., 3840.),
        "height" => range(v, 1., 2160.),
        "defaultText" => text(v, 200),
        "text" => text(v, 2000),
        "prefix" | "suffix" => text(v, 80),
        "asset" => image(v),
        "gsiPath" => v == "" || parts(s(v)).is_ok(),
        "settingPath" => proxy(s(v)).is_ok(),
        "fieldId" => valid_field_id(v),
        "background" => v == "transparent" || typography("color", v),
        "objectFit" => matches!(s(v), "contain" | "cover"),
        "padding" => range(v, 0., 60.),
        "shape" => v.is_object(),
        "id" | "type" | "scene" | "playerSource" | "playerSlot" | "steamId" | "assetField" => true,
        _ => typography(k, v),
    }
}
fn normalize_canvas(c: &mut V) {
    if let Some(nodes) = c["nodes"].as_object_mut() {
        nodes.remove("bp.backdrop.ghost");
        nodes.retain(|_, node| {
            let Some(fields) = node.as_object_mut() else {
                return true;
            };
            fields.retain(|k, v| {
                match k.as_str() {
                    "x" | "y" | "scale" if v.is_number() => {
                        let n = v.as_f64().unwrap();
                        let base = if k == "scale" { 1.0 } else { 0.0 };
                        if n == base {
                            return false;
                        }
                        let ratio = if k == "scale" { 1e6 } else { 1e8 };
                        if n.abs() <= 5. && n.fract() != 0. {
                            *v = json!((n * ratio).round() / ratio);
                        }
                    }
                    "hidden" | "locked" | "deleted" if *v == false => return false,
                    "asset" | "prefix" | "suffix" | "text" if *v == "" => return false,
                    "typography" if v.as_object().is_some_and(|m| m.is_empty()) => return false,
                    "css" if v.is_string() && s(v).len() <= 20480 => {
                        *v = json!(s(v).trim());
                        if *v == "" {
                            return false;
                        }
                    }
                    _ => {}
                }
                true
            });
            !fields.is_empty()
        });
    }
    if let Some(groups) = c["groups"].as_array_mut() {
        groups.retain_mut(|g| {
            let Some(nodes) = g.get_mut("nodes").and_then(V::as_array_mut) else {
                return true;
            };
            let empty = nodes.is_empty();
            let mut seen = HashSet::new();
            nodes.retain(|n| n != "bp.backdrop.ghost" && seen.insert(n.clone()));
            empty || !nodes.is_empty()
        });
    }
    if let Some(elements) = c["elements"].as_array_mut() {
        for x in elements {
            if x.get("id").is_none() {
                continue;
            }
            let mut base = CATALOG["elements"][s(&x["type"])].clone();
            if base.is_object() {
                if x.get("fieldId").is_some() {
                    remove(&mut base, "settingPath");
                }
                merge(&mut base, x);
                *x = base;
            }
        }
    }
}
pub fn repair(v: &mut V, issues: &mut Vec<V>, preserved: &mut Vec<V>) {
    let mut report = |p: String, val: &V| {
        issues.push(json!({"path":p,"reason":"无效的画布字段已移入兼容资料。"}));
        preserved.push(json!({"path":p,"value":val}));
    };
    if studio(v).is_err() {
        let original = v["studio"].take();
        report("studio".into(), &original);
        v["studio"] = DEFAULTS["studio"].clone();
        let mut ids = HashSet::new();
        for (i, field) in arr(&original["fields"]).iter().enumerate() {
            if !valid_field_id(&field["id"])
                || !ids.insert(s(&field["id"]))
                || arr(&v["studio"]["fields"]).len() >= 128
            {
                continue;
            }
            let id = s(&field["id"]);
            let mut next = field.clone();
            if !text(&field["label"], 80) || s(&field["label"]).trim().is_empty() {
                next["label"] = json!(format!("导入控件 {}", i + 1))
            }
            if !text(&field["group"], 80) {
                next["group"] = json!("自定义")
            }
            if !int(&field["order"], 0, 1000) {
                next["order"] = json!(0)
            }
            if !int(&field["position"], 0, 100) {
                next["position"] = json!(0)
            }
            if !matches!(
                s(&field["section"]),
                "overview" | "match" | "setup" | "customize" | "radar" | "output"
            ) {
                next["section"] = json!("overview")
            }
            if field
                .get("settingPath")
                .is_some_and(|x| proxy(s(x)).is_err())
            {
                remove(&mut next, "settingPath");
            }
            if !value_ok(&next, &next["defaultValue"]) {
                next["defaultValue"] = match s(&next["type"]) {
                    "toggle" => json!(false),
                    "color" => json!("#ffffff"),
                    "number" => json!(0f64
                        .max(next["min"].as_f64().unwrap_or(f64::MIN))
                        .min(next["max"].as_f64().unwrap_or(f64::MAX))),
                    "select" => next["options"][0]["value"].clone(),
                    _ => json!(""),
                };
            }
            v["studio"]["fields"]
                .as_array_mut()
                .unwrap()
                .push(next.clone());
            if studio(v).is_err() {
                v["studio"]["fields"].as_array_mut().unwrap().pop();
                continue;
            }
            if let Some(val) = original["values"].get(id).filter(|x| value_ok(&next, x)) {
                v["studio"]["values"][id] = val.clone();
            }
        }
    }
    let c = &mut v["canvas"];
    normalize_canvas(c);
    if let Some(nodes) = c["nodes"].as_object_mut() {
        for (id, node) in nodes {
            if let Some(typo) = node.get_mut("typography").and_then(V::as_object_mut) {
                typo.retain(|k, val| {
                    if typography(k, val) {
                        true
                    } else {
                        report(format!("canvas.nodes.{id}.typography.{k}"), val);
                        false
                    }
                })
            }
            if let Some(m) = node.as_object_mut() {
                m.retain(|k, val| {
                    if node_field(k, val) {
                        true
                    } else {
                        report(format!("canvas.nodes.{id}.{k}"), val);
                        false
                    }
                })
            }
        }
    }
    let mut custom = HashSet::new();
    if let Some(elems) = c["elements"].as_array_mut() {
        elems.retain(|x| {
            if custom.len() < 128
                && re!(r"^custom_[A-Za-z0-9_-]{1,72}$").is_match(s(&x["id"]))
                && arr(&CATALOG["types"]).contains(&x["type"])
                && custom.insert(s(&x["id"]).to_owned())
            {
                true
            } else {
                report("canvas.elements".into(), x);
                false
            }
        });
        for (i, x) in elems.iter_mut().enumerate() {
            let defaults = &CATALOG["elements"][s(&x["type"])];
            if let Some(m) = x.as_object_mut() {
                m.retain(|k, val| {
                    if element_field(k, val) {
                        return true;
                    }
                    report(format!("canvas.elements[{i}].{k}"), val);
                    if let Some(d) = defaults.get(k) {
                        *val = d.clone();
                        true
                    } else {
                        false
                    }
                })
            }
            if let Some(shape) = x.get("shape") {
                if !shape_ok(s(&x["type"]), shape) {
                    report(format!("canvas.elements[{i}].shape"), shape);
                    if let Some(base) = defaults.get("shape") {
                        x["shape"] = base.clone();
                    } else {
                        remove(x, "shape");
                    }
                }
            }
        }
    }
    let known = |node: &str| custom.contains(node) || CATALOG["nodes"].get(node).is_some();
    if let Some(m) = c["nodes"].as_object_mut() {
        m.retain(|id, node| {
            if !known(id) || !node.is_object() {
                report(format!("canvas.nodes.{id}"), node);
                false
            } else {
                true
            }
        });
    }
    if let Some(groups) = c["groups"].as_array_mut() {
        let mut seen = HashSet::new();
        groups.retain_mut(|group| {
            if let Some(nodes) = group.get_mut("nodes").and_then(V::as_array_mut) {
                nodes.retain(|id| known(s(id)))
            }
            if !arr(&group["nodes"]).is_empty()
                && text(&group["name"], 60)
                && !s(&group["name"]).trim().is_empty()
                && re!(r"^[A-Za-z0-9_-]{1,50}$").is_match(s(&group["id"]))
                && seen.len() < 50
                && seen.insert(s(&group["id"]).to_owned())
            {
                true
            } else {
                report("canvas.groups".into(), group);
                false
            }
        });
    }
    if logic(v).is_err() {
        report("logic".into(), &v["logic"]);
        v["logic"] = DEFAULTS["logic"].clone();
        for (id, node) in v["canvas"]["nodes"].as_object_mut().into_iter().flatten() {
            if let Some(rule) = remove(node, "logic") {
                report(format!("canvas.nodes.{id}.logic"), &rule);
            }
        }
    }
}
fn shape_ok(t: &str, shape: &V) -> bool {
    let Some(default) = CATALOG["elements"][t].get("shape") else {
        return false;
    };
    shape.as_object().is_some_and(|m| {
        m.iter().all(|(key, v)| {
            if default.get(key).is_none() && !(key == "points" && t == "polygon") {
                return false;
            }
            match key.as_str() {
                "stroke" | "fill" => v == "transparent" || typography("color", v),
                "strokeWidth" => range(v, 0., 100.),
                "lineStyle" => matches!(s(v), "solid" | "dashed" | "dotted"),
                "lineCap" => matches!(s(v), "round" | "butt" | "square"),
                "direction" => matches!(
                    s(v),
                    "horizontal" | "vertical" | "diagonal-down" | "diagonal-up"
                ),
                "cornerRadius" => range(v, 0., 1080.),
                "sides" => int(v, 3, 32),
                "rotation" => range(v, -360., 360.),
                "points" => {
                    (3..=64).contains(&arr(v).len())
                        && arr(v).iter().all(|p| {
                            keys(p, "x y") && range(&p["x"], 0., 100.) && range(&p["y"], 0., 100.)
                        })
                }
                _ => t == "curve" && range(v, 0., 100.),
            }
        })
    })
}
static TEXT: LazyLock<HashSet<&'static str>> =
    LazyLock::new(|| arr(&CATALOG["textNodes"]).iter().map(s).collect());
static BIND: LazyLock<HashSet<&'static str>> =
    LazyLock::new(|| arr(&CATALOG["bindingNodes"]).iter().map(s).collect());
pub fn validate(v: &V) -> R<()> {
    studio(v)?;
    let c = &v["canvas"];
    check!(
        keys(c, "version nodes groups elements")
            && arr(&c["elements"]).len() <= 128
            && arr(&c["groups"]).len() <= 50,
        "画布字段或图层数量无效"
    );
    let mut ids = HashSet::new();
    for e in arr(&c["elements"]) {
        let id = s(&e["id"]);
        let kind = s(&e["type"]);
        if let Some(shape) = e.get("shape") {
            check!(shape_ok(kind, shape), "图形参数无效");
        }
        if let Some(scene) = e.get("scene") {
            check!(
                matches!(s(scene), "game" | "lineup" | "break" | "veto" | "results")
                    || re!(r"^scene_[a-z0-9-]{1,48}$").is_match(s(scene)),
                "无效的场景标识"
            );
        }
        if kind != "setting" {
            check!(
                e.get("fieldId").is_none() && e.get("settingPath").is_none(),
                "该元素不支持设置绑定"
            );
        }
        if kind == "steam-image" {
            check!(
                e.get("playerSlot").is_none_or(|x| int(x, 1, 5))
                    && e.get("playerSource").is_none_or(|x| matches!(
                        s(x),
                        "observed" | "rosterLeft" | "rosterRight" | "steamId"
                    ))
                    && e.get("steamId")
                        .is_none_or(|x| x == "" || validate::steam(x))
                    && e.get("assetField")
                        .is_none_or(|x| matches!(s(x), "avatar" | "portrait")),
                "选手图片绑定无效"
            );
        } else {
            check!(
                ["playerSource", "playerSlot", "steamId", "assetField"]
                    .iter()
                    .all(|k| e.get(*k).is_none()),
                "该元素不支持选手图片绑定"
            );
        }
        check!(
            re!(r"^custom_[A-Za-z0-9_-]{1,72}$").is_match(id)
                && ids.insert(id)
                && arr(&CATALOG["types"]).contains(&e["type"]),
            "画布元素标识或类型无效"
        );
        for (k, x) in e.as_object().unwrap() {
            check!(element_field(k, x), format!("画布元素字段无效 {id}.{k}"));
        }
        check!(
            e["fontFamily"] != "custom" || !s(&e["fontAsset"]).is_empty(),
            "请先上传自定义字体"
        );
        check!(
            e.get("fieldId").is_none() || e.get("settingPath").is_none(),
            "配置路径和自定义字段只能选择一个"
        );
    }
    let known = |id: &str| ids.contains(id) || CATALOG["nodes"].get(id).is_some();
    for (id, node) in c["nodes"].as_object().ok_or("画布图层无效")? {
        check!(known(id), format!("未知图层 {id}"));
        let text = TEXT.contains(id.as_str());
        if node.get("binding").is_some() {
            check!(
                text || BIND.contains(id.as_str()),
                "只有内置文字和图片图层支持绑定"
            );
        }
        if node.get("frame").is_some() {
            check!(
                text || arr(&c["elements"])
                    .iter()
                    .any(|e| e["id"] == *id && matches!(s(&e["type"]), "text" | "gsi" | "setting")),
                "只有文字图层支持显示区域"
            );
        }
        check!(
            text || ["prefix", "suffix", "text"]
                .iter()
                .all(|k| node.get(*k).is_none()),
            "该图层不支持文字字段"
        );
        check!(
            node["typography"]["fontFamily"] != "custom"
                || !s(&node["typography"]["fontAsset"]).is_empty(),
            "需要先上传字体"
        );
        for (k, x) in node.as_object().ok_or("图层字段无效")? {
            check!(node_field(k, x), format!("图层属性无效 {id}.{k}"));
        }
    }
    let mut groups = HashSet::new();
    for g in arr(&c["groups"]) {
        check!(
            keys(g, "id name nodes z")
                && re!(r"^[a-zA-Z0-9_-]{1,50}$").is_match(s(&g["id"]))
                && groups.insert(s(&g["id"]))
                && text(&g["name"], 60)
                && !s(&g["name"]).trim().is_empty()
                && !arr(&g["nodes"]).is_empty()
                && arr(&g["nodes"]).iter().all(|id| known(s(id)))
                && g.get("z").is_none_or(|x| node_field("z", x)),
            "画布分组无效"
        );
    }
    logic(v)
}
