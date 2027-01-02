use super::*;
fn assets(v: &V, f: &V) -> Vec<V> {
    fn collect(v: &V, target: &str, out: &mut Vec<V>, depth: u8) {
        if depth > 30 {
            return;
        }
        match v{
            V::Object(o)=>for(k,x)in o{
                if k=="css"{for t in re!(r"(?i)/(assets|uploads)/[a-z0-9_%./-]+").find_iter(s(x)){collect(&json!(t.as_str()),target,out,depth+1)}}
                else{collect(x,target,out,depth+1)}
            },
            V::Array(a)=>for x in a{collect(x,target,out,depth+1)},
            V::String(path)if validate::image(v)&&re!(r"(?i)\.(png|jpe?g|webp|gif|avif|bmp|svg|ico|ttf|otf|woff2?|wav|mp3|ogg|flac|m4a)$").is_match(path)=>{
                let kind=match path.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str(){"ttf"|"otf"|"woff"|"woff2"=>"font","wav"|"mp3"|"ogg"|"flac"|"m4a"=>"audio",_=>"image"};
                if let Some(entry)=out.iter_mut().find(|x|x["path"]==*path){entry["target"]=json!(target)}
                else{out.push(json!({"path":path,"kind":kind,"target":target}))}
            },
            _=>{}
        }
    }
    let mut out = vec![];
    let mut add = |x: &V, t: &str| collect(x, t, &mut out, 0);
    add(&v["teams"], "match");
    add(&v["broadcast"], "overview");
    if v["sponsors"]["enabled"] == true {
        add(&v["sponsors"]["items"], "match")
    }
    if v["media"]["enabled"] == true {
        for key in ["pause", "roundWin", "rules"] {
            if key == "rules" || v["media"][key]["enabled"] == true {
                add(&v["media"][key], "overview")
            }
        }
    }
    let focus = &v["focus"];
    if v["visible"]["rosters"] != false
        && !(focus["hideDefaultAvatar"] == true && focus["hideRosterDefaultAvatars"] == true)
        || focus["showAvatar"] != false && focus["hideDefaultAvatar"] != true
    {
        for side in ["CT", "T"] {
            let default = &focus[format!("defaultAvatar{side}")];
            if s(default).is_empty() {
                add(
                    &json!(format!("/assets/logos/player_{side}_default.png")),
                    "overview",
                )
            } else {
                add(default, "overview")
            }
        }
    }
    for id in arr(&f["players"]).iter().map(|p| &p["id"]).chain(
        ["A", "B"]
            .into_iter()
            .flat_map(|slot| arr(&v["teams"][slot]["roster"])),
    ) {
        let profile = arr(&v["library"]["players"])
            .iter()
            .find(|p| p["steamId"] == *id)
            .unwrap_or(&V::Null);
        let avatar = &v["players"][s(id)]["avatar"];
        add(
            if s(avatar).is_empty() {
                &profile["avatar"]
            } else {
                avatar
            },
            "customize",
        );
        if focus["showPortrait"] != false {
            add(&profile["portrait"], "customize")
        }
    }
    add(&v["canvas"], "canvas");
    for x in arr(&v["studio"]["fields"]) {
        if x["type"] == "image" {
            add(
                v["studio"]["values"]
                    .get(s(&x["id"]))
                    .unwrap_or(&x["defaultValue"]),
                "canvas",
            )
        }
    }
    out
}
pub fn build(v: &V, f: &V, b: &V) -> V {
    let mut items = vec![];
    let mut summary = json!({"pass":0,"warn":0,"fail":0,"skip":0});
    let mut add = |id: &str,
                   title: &str,
                   ok: bool,
                   fallback: &str,
                   yes: &str,
                   no: &str,
                   target: &str| {
        let status = if ok { "pass" } else { fallback };
        summary[status] = json!(summary[status].as_u64().unwrap_or_default() + 1);
        items.push(json!({"id":id,"title":title,"status":status,"detail":if ok{yes}else{no},"target":target}));
    };
    let time = now();
    let status = &b["status"];
    let last = status["lastGsi"].as_u64().unwrap_or_default();
    let live = status["mode"] == "live" && last > 0 && time >= last && time - last < 6000;
    add(
        "local",
        "本地服务",
        true,
        "fail",
        "本地服务已连接。",
        "",
        "setup",
    );
    add(
        "configuration",
        "配置兼容性",
        status["settingsReadOnly"] != true,
        "fail",
        "配置可正常读取。",
        "配置只读，请检查版本或配置文件。",
        "setup",
    );
    add(
        "mode",
        "数据来源",
        status["mode"] == "live",
        "fail",
        "使用实时GSI数据。",
        "正在使用模拟数据，开播前请切换为实时GSI。",
        "overview",
    );
    add(
        "gsi",
        "GSI连接",
        live,
        "fail",
        "最近6秒内已收到GSI数据。",
        "未收到最新GSI数据，请进入观战并检查GSI配置。",
        "setup",
    );
    add(
        "players",
        "选手数据",
        live && b["hasAllPlayers"] == true && !arr(&f["players"]).is_empty(),
        "warn",
        "已收到选手列表。",
        "选手数据不完整，请进入OB/GOTV观战。",
        "setup",
    );
    add(
        "hud",
        "HUD 输出",
        b["hudEnabled"] == true,
        "warn",
        "已开启HUD输出。",
        "HUD输出已关闭，仅使用自动导播时可忽略。",
        "overview",
    );
    add(
        "scene",
        "播出场景",
        v["broadcast"]["scene"] == "game",
        "warn",
        "当前场景为比赛HUD。",
        "当前不是比赛HUD，开赛前请切换场景。",
        "overview",
    );
    let id = s(&b["matchId"]);
    add(
        "match",
        "比赛ID",
        !id.is_empty(),
        "warn",
        &format!("比赛ID {id}"),
        "未加载比赛ID，仅影响网站推送。",
        "tournament",
    );
    let rt = &b["realtime"];
    let need = v["visible"]["killfeed"] == true || rt["config"]["kills"]["enabled"] == true;
    add(
        "events",
        "击杀事件",
        b["events"]["connected"] == true,
        if need { "fail" } else { "skip" },
        "事件通道已连接。",
        if need {
            "事件通道未连接，请检查HLAE与广播配置。"
        } else {
            "未启用击杀相关功能。"
        },
        "setup",
    );
    let auto = b["observer"]["enabled"] == true;
    add(
        "observer",
        "自动导播",
        auto && b["observer"]["connected"] == true,
        if auto { "fail" } else { "skip" },
        "自动导播已开启，HLAE已连接。",
        if auto {
            "自动导播已开启，HLAE未连接。"
        } else {
            "未开启自动导播或运镜。"
        },
        "observer",
    );
    let source = &b["source"];
    let enabled = source["config"]["enabled"] == true;
    add(
        "source",
        "比赛配置拉取",
        enabled && source["phase"] != "error" && source["lastSuccess"].as_u64().unwrap_or(0) > 0,
        if enabled { "warn" } else { "skip" },
        "已有拉取成功记录，本次检查未访问网站。",
        if !enabled {
            "未开启自动拉取，已加载的配置仍可使用。"
        } else if source["phase"] == "error" {
            "拉取失败，请在软件设置中查看错误。"
        } else {
            "暂无成功记录，请手动拉取并核对比赛。"
        },
        "setup",
    );
    for (key, title, channel) in [
        ("result", "完赛数据推送", ""),
        ("gsi-push", "实时 GSI 推送", "gsi"),
        ("kill-push", "击杀数据推送", "kills"),
    ] {
        let result = channel.is_empty();
        let data = if result { &b["result"] } else { rt };
        let config = if result {
            &data["config"]
        } else {
            &data["config"][channel]
        };
        let effective = s(&data["effectiveMatchId"]);
        let phase = |p: &str| {
            if result {
                arr(&data["reports"])
                    .iter()
                    .any(|r| r["matchId"] == effective && r["phase"] == p)
            } else {
                data[channel]["phase"] == p
            }
        };
        let (state, msg) = if config["enabled"] != true {
            ("skip", "未开启推送。")
        } else if s(&config["url"]).is_empty() || effective.is_empty() {
            ("fail", "缺少推送地址或比赛ID。")
        } else if !id.is_empty() && effective != id {
            ("fail", "推送比赛ID与当前比赛不一致，请核对。")
        } else if !s(&data["captureError"]).is_empty()
            || phase("error")
            || data[channel]["failed"].as_u64().unwrap_or(0) > 0
        {
            ("warn", "采集或推送失败，请在软件设置中查看错误。")
        } else if phase("sent") {
            ("pass", "当前比赛已有推送成功记录。")
        } else {
            ("warn", "推送配置完整，暂无成功记录。")
        };
        add(key, title, false, state, "", msg, "setup")
    }
    summary["status"] = json!(if summary["fail"] != 0 {
        "fail"
    } else if summary["warn"] != 0 {
        "warn"
    } else {
        "pass"
    });
    json!({"checkedAt":time,"items":items,"assets":assets(v,f),"summary":summary})
}
