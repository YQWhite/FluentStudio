use super::*;
use validate::text;
fn capture(v: &V) -> V {
    V::Object(
        v.as_object()
            .into_iter()
            .flatten()
            .filter(|(k, _)| {
                !matches!(
                    k.as_str(),
                    "layoutLibrary"
                        | "tournaments"
                        | "configurationExtras"
                        | "_observerConfigOwner"
                )
            })
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect(),
    )
}
pub fn capture_active(v: &mut V) {
    if arr(&v["layoutLibrary"]["items"]).is_empty() {
        return;
    }
    let config = capture(v);
    let lib = &mut v["layoutLibrary"];
    let active = lib["activeId"].clone();
    if let Some(item) = lib["items"]
        .as_array_mut()
        .and_then(|a| a.iter_mut().find(|x| x["id"] == active))
    {
        if item["configuration"] != config {
            item["configuration"] = config;
            item["updatedAt"] =
                json!(now().max(item["updatedAt"].as_u64().unwrap_or(0).saturating_add(1)))
        }
    }
}
fn restore(settings: &V, config: &V, library: V) -> V {
    let mut v = capture(config);
    v["output"]["displayId"] = settings["output"]["displayId"].clone();
    v["tournaments"] = settings["tournaments"].clone();
    v["layoutLibrary"] = library;
    v
}
fn complete(input: &V, template: &V, legacy: bool, path: &str) -> bool {
    let Some(fields) = template.as_object() else {
        return !template.is_array() || input.is_array();
    };
    if !input.is_object() {
        return false;
    }
    for (k, expected) in fields {
        let ptr = format!("{path}/{k}");
        if matches!(
            ptr.as_str(),
            "/layoutLibrary"
                | "/tournaments"
                | "/broadcast/autoResults"
                | "/broadcast/economyCurve"
                | "/broadcast/customScenes"
                | "/broadcast/transition"
                | "/broadcast/overtimePersistent"
                | "/broadcast/overtimeIntroSeconds"
                | "/broadcast/pauseBrowserAudio"
                | "/broadcast/pauseSystemAudio"
                | "/broadcast/technicalPauseDefaultUI"
                | "/focus/hideDefaultAvatar"
                | "/focus/hideRosterDefaultAvatars"
                | "/focus/defaultAvatarCT"
                | "/focus/defaultAvatarT"
                | "/media/pause/splitKinds"
                | "/media/pause/technical"
                | "/media/pause/tactical"
        ) || legacy && matches!(ptr.as_str(), "/logic" | "/media" | "/broadcast/showGG")
        {
            continue;
        }
        if !input
            .get(k)
            .is_some_and(|child| complete(child, expected, legacy, &ptr))
        {
            return false;
        }
    }
    true
}
pub fn upgrade(v: &mut V) -> R<()> {
    let legacy = v["layoutLibrary"]["version"] == 1;
    let base = if legacy {
        capture(v)
    } else {
        capture(&DEFAULTS)
    };
    let lib = &mut v["layoutLibrary"];
    check!(legacy || lib["version"] == 2, "UI 方案版本无效");
    for x in lib["items"].as_array_mut().ok_or("UI 方案列表无效")? {
        let input = &x["configuration"];
        check!(
            input["canvas"].is_object() && input.get("layoutLibrary").is_none(),
            "布局缺少画布配置"
        );
        if legacy {
            check!(
                input.as_object().unwrap().keys().all(|k| matches!(
                    k.as_str(),
                    "canvas"
                        | "focus"
                        | "visible"
                        | "radar"
                        | "output"
                        | "players"
                        | "library"
                        | "sponsors"
                        | "teams"
                        | "broadcast"
                        | "event"
                        | "stage"
                )),
                "旧布局含无效字段"
            );
            if let Some(teams) = input.get("teams") {
                check!(
                    teams
                        .as_object()
                        .is_some_and(|m| m.iter().all(|(k, t)| matches!(k.as_str(), "A" | "B")
                            && t.as_object().is_some_and(|v| v
                                .keys()
                                .all(|k| matches!(k.as_str(), "logo" | "color"))))),
                    "旧布局不能修改当前比赛的队名、比分或阵容"
                );
            }
            check!(
                input
                    .get("output")
                    .is_none_or(|v| canvas::keys(v, "width height safeArea"))
                    && ["scene", "title", "subtitle"]
                        .iter()
                        .all(|k| input["broadcast"].get(*k).is_none()),
                "旧布局不能切换显示器或导播场景"
            );
        } else {
            check!(
                input["schemaVersion"].as_u64().unwrap_or(1) <= 2
                    && complete(input, &base, input["schemaVersion"] != 2, ""),
                "UI 方案缺少完整配置或来自较新版本"
            );
        }
        let mut config = base.clone();
        merge(&mut config, input);
        config["canvas"] = DEFAULTS["canvas"].clone();
        merge(&mut config["canvas"], &input["canvas"]);
        config["schemaVersion"] = json!(2);
        x["configuration"] = config;
        for key in ["createdAt", "updatedAt"] {
            if !x[key].is_u64() {
                x[key] = json!(0)
            }
        }
        remove(x, "revision");
    }
    remove(lib, "workCopy");
    lib["version"] = json!(2);
    Ok(())
}
pub fn validate_library(lib: &V) -> R<()> {
    let items = lib["items"].as_array().ok_or("布局列表无效")?;
    check!(
        lib["version"] == 2 && items.len() <= 30,
        "最多保存 30 套布局"
    );
    let mut ids = HashSet::new();
    for item in items {
        let id = s(&item["id"]);
        check!(
            re!(r"^layout-[A-Za-z0-9_-]{1,80}$").is_match(id)
                && ids.insert(id)
                && text(&item["name"], 60)
                && !s(&item["name"]).trim().is_empty()
                && !s(&item["name"]).chars().any(char::is_control),
            "布局名称或标识无效"
        );
        let c = &item["configuration"];
        check!(
            c.is_object() && c.get("layoutLibrary").is_none() && c["canvas"].is_object(),
            "布局缺少完整配置"
        );
        let mut full = c.clone();
        full["tournaments"] = DEFAULTS["tournaments"].clone();
        validate::settings(&full)?;
    }
    check!(
        items.is_empty() && lib["activeId"].is_null() || ids.contains(s(&lib["activeId"])),
        "只能启用一套已保存的布局"
    );
    Ok(())
}
impl Store {
    pub(super) fn layout_list(&self) -> V {
        let mut lib = if arr(&self.settings["layoutLibrary"]["items"]).is_empty() {
            json!({"version":2,"activeId":"layout-default","items":[{"id":"layout-default","name":"默认 UI","createdAt":0,"updatedAt":0,"configuration":capture(&self.settings)}]})
        } else {
            self.settings["layoutLibrary"].clone()
        };
        lib["workCopy"] = self.scope.clone();
        lib["workCopy"]["token"] = json!(self.token);
        for item in lib["items"].as_array_mut().unwrap() {
            let bytes = serde_json::to_vec(item).unwrap();
            item["revision"] = json!(hash(&bytes));
        }
        lib
    }
    pub(super) fn clean_layouts(mut lib: V) -> V {
        remove(&mut lib, "workCopy");
        if let Some(items) = lib["items"].as_array_mut() {
            for item in items {
                remove(item, "revision");
            }
        }
        lib
    }
    pub(super) fn store_layouts(&mut self, lib: V) -> R {
        let mut v = self.settings.clone();
        v["layoutLibrary"] = Self::clean_layouts(lib);
        self.commit(v, None)?;
        Ok(self.layout_list())
    }
    pub(super) fn layout_request(&mut self, method: &str, path: &str, b: &V) -> R {
        self.writable()?;
        let mut lib = self.layout_list();
        let parts: Vec<_> = path.trim_start_matches('/').split('/').collect();
        let id = parts.get(2).copied().unwrap_or_default();
        let idx = arr(&lib["items"]).iter().position(|x| x["id"] == id);
        if b.get("expectedWorkCopy").is_some()
            || parts.get(3) == Some(&"save")
            || b.get("recoveryConfiguration").is_some()
        {
            check!(
                b["expectedWorkCopy"] == self.token,
                "WORK_COPY_CONFLICT:工作副本已更换，当前草稿未写入。请重新加载。"
            );
            if !id.is_empty() {
                check!(
                    idx.is_some_and(|n| b["expectedRevision"] == lib["items"][n]["revision"]),
                    "LAYOUT_REVISION_CONFLICT:布局已由其他操作更新。请另存草稿或重新加载。"
                );
            }
        }
        if method == "POST" && parts.len() == 2 {
            let config = if let Some(recovery) = b.get("recoveryConfiguration") {
                check!(
                    b["sourceScope"].is_object()
                        && b["sourceScope"]["userId"] == self.scope["userId"]
                        && b["sourceScope"]["workspaceId"] == self.scope["workspaceId"],
                    "DRAFT_OWNER_CONFLICT:请返回创建草稿时的账号和工作空间。"
                );
                capture(recovery)
            } else if !s(&b["sourceId"]).is_empty() {
                arr(&lib["items"])
                    .iter()
                    .find(|x| x["id"] == b["sourceId"])
                    .ok_or("布局不存在")?["configuration"]
                    .clone()
            } else {
                capture(&self.settings)
            };
            let new_id = format!("layout-{}", uid());
            let name = b["name"]
                .as_str()
                .filter(|x| !x.is_empty())
                .unwrap_or("新布局")
                .trim();
            let time = now();
            lib["items"].as_array_mut().unwrap().push(json!({"id":new_id,"name":name,"createdAt":time,"updatedAt":time,"configuration":config}));
            let mut out = self.store_layouts(lib)?;
            out["createdId"] = json!(new_id);
            return Ok(out);
        }
        let n = idx.ok_or("布局不存在")?;
        match (method, parts.as_slice()) {
            ("DELETE", [_, _, _]) => {
                check!(lib["activeId"] != id, "请先启用另一套布局，再删除当前布局");
                lib["items"].as_array_mut().unwrap().remove(n);
                return self.store_layouts(lib);
            }
            ("POST", [_, _, _, "activate"]) => lib["activeId"] = json!(id),
            ("POST", [_, _, _, "save"]) => {
                let item = &mut lib["items"][n];
                if let Some(config) = b.get("configuration") {
                    canvas::apply_patch(&mut item["configuration"], config)?
                }
                if let Some(canvas) = b.get("canvas") {
                    canvas::apply_patch(&mut item["configuration"], &json!({"canvas":canvas}))?
                }
                if let Some(name) = b.get("name") {
                    item["name"] = json!(s(name).trim())
                }
                item["updatedAt"] =
                    json!(now().max(item["updatedAt"].as_u64().unwrap_or(0).saturating_add(1)));
            }
            _ => return Err("布局操作无效".into()),
        }
        if lib["activeId"] == id {
            let lib = Self::clean_layouts(lib);
            validate_library(&lib)?;
            let config = lib["items"][n]["configuration"].clone();
            self.commit(restore(&self.settings, &config, lib), None)?;
            Ok(self.layout_list())
        } else {
            self.store_layouts(lib)
        }
    }
}
