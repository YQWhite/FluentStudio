use super::*;
struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let dir = std::env::current_dir()
            .unwrap()
            .join("target")
            .join(format!("config-test-{}", uid()));
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
    fn store(&self) -> Store {
        Store::open(&self.0).unwrap()
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        if self
            .0
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("config-test-")
        {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}
#[test]
fn preserves_original_bytes_and_repairs_only_invalid_fields() {
    let tmp = Temp::new();
    let original=br#"{"event":"LTS","radar":{"fps":999,"size":350},"future":{"custom":"yes"},"teams":{"A":{"side":"invalid"},"B":{"side":"CT"}},"output":{"width":-1,"height":2160},"library":{"players":{"76561198000000001":{"name":"test","avatar":"../../bad.png","cameraUrl":"javascript:bad"}}}}"#;
    fs::write(tmp.0.join("settings.json"), original).unwrap();
    let mut st = tmp.store();
    assert_eq!(st.compatibility["readOnly"], false, "{}", st.compatibility);
    assert_eq!(
        fs::read(tmp.0.join(s(&st.compatibility["backup"]))).unwrap(),
        original
    );
    assert_eq!(st.settings["teams"]["A"]["side"], "T");
    assert_eq!(st.settings["output"]["width"], 3840);
    assert_eq!(
        st.settings["library"]["players"][0]["steamId"],
        "76561198000000001"
    );
    assert_eq!(st.settings["library"]["players"][0]["avatar"], "");
    assert_eq!(st.settings["radar"]["fps"], 30);
    st.patch(&json!({"event":"edited"})).unwrap();
    let st = tmp.store();
    assert_eq!(st.settings["event"], "edited");
    assert_eq!(st.settings["future"]["custom"], "yes");
    assert!(st.compatibility["backup"].is_null());
}
#[test]
fn protect_future_and_corrupt() {
    for src in [
        "{bad",
        r#"{"schemaVersion":3}"#,
        r#"{"canvas":{"elements":[{"type":"future-effect"}]}}"#,
    ] {
        let tmp = Temp::new();
        let file = tmp.0.join("settings.json");
        fs::write(&file, src).unwrap();
        let mut st = tmp.store();
        assert!(st.patch(&json!({"event":"bad"})).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), src);
    }
}
#[test]
fn proxy_values_and_cycle_detection() {
    let tmp = Temp::new();
    let mut st = tmp.store();
    let fields = json!([{"id":"field_score","label":"Score","group":"Match","type":"text","section":"overview","position":0,"order":1,"defaultValue":"","settingPath":"veto[0].score"}]);
    st.patch(&json!({"studio":{"version":1,"fields":fields,"values":{"field_score":"1 : 0"}}}))
        .unwrap();
    assert_eq!(st.settings["veto"][0]["score"], "1 : 0");
    let old = st.settings.clone();
    assert!(st
        .patch(&json!({"studio":{"values":{"field_score":false}}}))
        .is_err());
    assert!(st.patch(&json!({"logic":{"conditions":[{"id":"condition_x","name":"cycle","when":{"kind":"condition","conditionId":"condition_x"}}]}})).is_err());
    assert!(st.patch(&json!({"canvas":{"nodes":{"scoreboard":{"css":"background:url(https://outside.invalid)"}}}})).is_err());
    assert_eq!(tmp.store().settings, old);
}
#[test]
fn layouts_reject_conflict_and_keep_display() {
    let tmp = Temp::new();
    let mut st = tmp.store();
    let fresh = st
        .layout_request("POST", "/api/layouts", &json!({"name":"第二套"}))
        .unwrap();
    let guard = json!({"expectedRevision":fresh["items"][0]["revision"],"expectedWorkCopy":fresh["workCopy"]["token"],"name":"A"});
    st.patch(&json!({"event":"changed","output":{"displayId":"2"}}))
        .unwrap();
    assert!(st
        .layout_request("POST", "/api/layouts/layout-default/save", &guard)
        .unwrap_err()
        .starts_with("LAYOUT_REVISION_CONFLICT"));
    st.layout_request(
        "POST",
        &format!("/api/layouts/{}/activate", s(&fresh["createdId"])),
        &json!({}),
    )
    .unwrap();
    assert_eq!(st.settings["event"], DEFAULTS["event"]);
    assert_eq!(st.settings["output"]["displayId"], "2");
    assert_eq!(tmp.store().settings, st.settings);
    st.set_scope(&json!({"userId":"other"}));
    assert!(st
        .layout_request("POST", "/api/layouts/layout-default/save", &guard)
        .unwrap_err()
        .starts_with("WORK_COPY_CONFLICT"));
}
#[test]
fn library_binding_customization_and_preservation() {
    let tmp = Temp::new();
    let mut st = tmp.store();
    let id = "76561198000000001";
    let frame = json!({"players":[{"id":id,"name":"N"},{"id":"demo-1"}]});
    let report = st
        .library_request("/api/library/import-current", &V::Null, &frame)
        .unwrap();
    assert_eq!(report["added"], 1);
    assert_eq!(report["skipped"], 1);
    st.library_request(
        "/api/library/bind-roster",
        &json!({"slot":"A","roster":[id]}),
        &frame,
    )
    .unwrap();
    let pool = st.settings["teams"]["A"]["poolId"].clone();
    st.library_request(
        "/api/customization/player",
        &json!({"steamId":id,"name":"Alias","isCoach":true}),
        &frame,
    )
    .unwrap();
    assert_eq!(st.settings["library"]["players"][0]["name"], "Alias");
    assert_eq!(st.settings["library"]["teams"][0]["id"], pool);
    assert_eq!(tmp.store().settings, st.settings);
}
#[test]
fn program_audio_priority_and_independent_system() {
    let tmp = Temp::new();
    let mut st = tmp.store();
    let (one, two, three) = (uid(), uid(), uid());
    let mut lease = |id: &str, output: &str| {
        st.media_lease("/api/media/lease", &json!({"clientId":id,"output":output}))
            .unwrap()["owner"]
            == true
    };
    assert!(lease(&one, "main"));
    assert!(lease(&two, "system"));
    assert!(lease(&three, "obs"));
    assert!(!lease(&one, "main"));
    assert!(lease(&two, "system"));
}
#[test]
fn complete_import_backup_and_no_secret_leak() {
    let tmp = Temp::new();
    let mut st = tmp.store();
    let img = b"\x89PNG\r\n\x1a\n0123";
    let upload = st
        .upload(
            "/api/assets",
            &V::Null,
            &json!({"data":format!("data:image/png;base64,{}",STANDARD.encode(img))}),
            &[],
        )
        .unwrap();
    st.patch(&json!({"teams":{"A":{"logo":upload["path"]}},"event":"before","output":{"displayId":"source"}})).unwrap();
    let zip = st.export(false, &V::Null).unwrap();
    st.patch(&json!({"event":"after","output":{"displayId":"target"}}))
        .unwrap();
    let saved = st.import(false, &zip).unwrap();
    let old: V = serde_json::from_slice(
        &fs::read(tmp.0.join(s(&saved["backupName"])).join("settings.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(old["event"], "after");
    assert_eq!(st.settings["event"], "before");
    assert_eq!(st.settings["output"]["displayId"], "target");
    let mut invalid = zip;
    invalid.truncate(invalid.len() / 2);
    assert!(st.import(false, &invalid).is_err());
    assert_eq!(tmp.store().settings, st.settings);
    let portable = archive::portable(
        json!({"account":"private","tokens":"hidden","cameraUrl":"http://localhost:4000","studio":{"values":{"field_token":"personal"}}}),
    );
    assert_eq!(
        portable,
        json!({"cameraUrl":"http://localhost:4000","studio":{"values":{"field_token":"personal"}}})
    );
}
#[test]
#[ignore = "Build-time Node oracle requires runtime test sources"]
fn original_round_trip() {
    let tmp = Temp::new();
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let root = if root.ends_with("configcheck") {
        root.parent().unwrap().parent().unwrap()
    } else {
        &root
    };
    let oracle = |action: &str| {
        assert!(std::process::Command::new("node")
            .current_dir(root)
            .arg("tools/configcheck/interop.mjs")
            .arg(action)
            .arg(&tmp.0)
            .env("TEMP", &tmp.0)
            .status()
            .unwrap()
            .success())
    };
    oracle("create");
    let mut st = Store::open(&tmp.0.join("native")).unwrap();
    st.set_dist(&root.join("runtime/dist"));
    for (layout, name) in [(false, "config"), (true, "layout")] {
        st.import(
            layout,
            &fs::read(tmp.0.join(format!("original.{name}"))).unwrap(),
        )
        .unwrap();
        assert_eq!(st.settings["event"], "跨版本测试");
        fs::write(
            tmp.0.join(format!("rust.{name}")),
            st.export(layout, &V::Null).unwrap(),
        )
        .unwrap();
    }
    oracle("read");
}

#[test]
fn complex_canvas_bindings_groups_shapes_and_conditions() {
    let home = Temp::new();
    let mut st = home.store();
    let mut elements = vec![];
    for kind in arr(&CATALOG["types"]) {
        let mut element = CATALOG["elements"][s(kind)].clone();
        element["id"] = json!(format!("custom_{}", s(kind)));
        if kind == "setting" {
            remove(&mut element, "settingPath");
            element["fieldId"] = json!("field_caption");
        }
        elements.push(element);
    }
    let value = json!({"canvas":{"nodes":{
        "scoreboard.stage":{"binding":{"source":"custom","fieldId":"field_caption"},"prefix":"[","suffix":"]","css":"font-size:clamp(12px,2vw,32px);","frame":{"width":300,"height":42,"wrap":false,"overflow":"ellipsis"}},
        "scoreboard.logoA":{"binding":{"source":"setting","path":"teams.B.logo"}},
        "custom_setting":{"x":0.54,"y":-0.125,"logic":{"when":{"kind":"condition","conditionId":"condition_test"},"then":"show","else":"hide"}},
        "custom_polygon":{"scale":1.8},"custom_line":{"x":0,"hidden":false}
    },"groups":[{"name":"Group","id":"g1","nodes":["custom_setting","custom_polygon"]}],"elements":elements},
    "studio":{"version":1,"fields":[{"id":"field_caption","label":"Caption","section":"overview","group":"Flags","type":"text","order":0,"position":0,"defaultValue":"HQ"}],"values":{"field_caption":"Live"}},
    "logic":{"conditions":[{"id":"condition_test","name":"Live","when":{"kind":"all","items":[{"kind":"state","path":"running","op":"eq","value":true},{"kind":"gsi","path":"map.phase","op":"eq","value":"live"}]}}]}});
    st.patch(&value).unwrap();
    assert!(st.settings["canvas"]["nodes"].get("custom_line").is_none());
    let settings = st.settings.clone();
    let package = st.export(false, &V::Null).unwrap();
    st.import(false, &package).unwrap();
    assert_eq!(home.store().settings["canvas"], settings["canvas"]);
    assert_eq!(home.store().settings["logic"], settings["logic"]);
    for invalid in [
        json!({"nodes":{"scoreboard":{"binding":{"source":"setting","path":"event"}}}}),
        json!({"nodes":{"scoreboard.stage":{"binding":{"source":"setting","path":"event","fieldId":"field_caption"}}}}),
        json!({"elements":[{"type":"text","id":"custom_t","fieldId":"field_caption"}]}),
        json!({"elements":[{"type":"steam-image","id":"custom_i","playerSlot":6}]}),
        json!({"elements":[{"type":"curve","id":"custom_c","shape":{"control2X":501}}]}),
        json!({"elements":[{"type":"polygon","id":"custom_p","shape":{"points":[{"x":1,"y":2}]}}]}),
    ] {
        assert!(st.patch(&json!({"canvas":invalid})).is_err(), "{invalid}");
    }
}
#[test]
fn nested_css_scoping_and_syntax() {
    for source in [
        "color:red;&:hover{opacity:.5}& .name,.label + .value{font-weight:700}@media(min-width:600px){font-size:20px}@supports(display:grid){& > span{display:grid}}",
        "background: url(\"/uploads/asset.png\") center/cover;",
        "font-size:clamp(12px, 2vw, 30px);",
        "color:var(--team);",
        ".name{letter-spacing:1px}",
        "color: red; font-size: 24px; --ink: #fff;",
    ]{assert!(styles::css(&json!(source)),"{source}");}
    for source in [
        "}body{color:red}/*",
        "& + .other{color:red}",
        "& ~ *{opacity:0}",
        "html{color:red}",
        ":root{color:red}",
        "&:is(& + .other){color:red}",
        "@import \"https://example.com/x.css\";",
        "@font-face{font-family:x;src:url(/uploads/x.woff2)}",
        "@keyframes spin{to{opacity:0}}",
        "@layer x{color:red}",
        "behavior:url(/uploads/a.htc)",
        "-moz-binding:url(/uploads/a.xml)",
        "width:expression(alert(1))",
        "background:url(https://invalid.invalid/x.png)",
        "background:url(//invalid.invalid/x.png)",
        "background:url(data:text/html,hi)",
        "background:image-set(\"https://invalid.invalid/x.png\" 1x)",
        "background:url(/uploads/../private.png)",
        "background:url(/uploads/%2e%2e/private.png)",
        "color:red;<script>alert(1)</script>",
        "color:",
        "color:???",
        "&:hover{background:",
        "font-size:potato",
    ] {
        assert!(!styles::css(&json!(source)), "{source}");
    }
}
#[test]
fn invalid_save_leaves_memory_unchanged() {
    let home = Temp::new();
    let mut st = home.store();
    let old = st.settings.clone();
    fs::create_dir(home.0.join("settings.json")).unwrap();
    assert!(st.patch(&json!({"event":"do-not-save"})).is_err());
    assert_eq!(old, st.settings);
    assert!(!fs::read_dir(&home.0)
        .unwrap()
        .flatten()
        .any(|x| x.file_name().to_string_lossy().ends_with(".tmp")));
}

#[test]
#[ignore = "Read actual profile only when STUDIO_TEST_LEGACY_PROFILE=1"]
fn profile_edit_retains_existing_layouts() {
    if std::env::var("STUDIO_TEST_LEGACY_PROFILE").as_deref() != Ok("1") {
        return;
    }
    let dir = PathBuf::from(std::env::var_os("APPDATA").unwrap()).join("Fluent Studio/data");
    let original = fs::read(dir.join("settings.json")).unwrap();
    let input: V = serde_json::from_slice(&original).unwrap();
    let home = Temp::new();
    fs::write(home.0.join("settings.json"), &original).unwrap();
    let mut st = home.store();
    assert_eq!(st.compatibility["readOnly"], false);
    assert!(st.extras == input["configurationExtras"]);
    let layouts = arr(&input["layoutLibrary"]["items"]);
    assert_eq!(
        arr(&st.settings["layoutLibrary"]["items"]).len(),
        layouts.len()
    );
    let mut times = vec![];
    for i in 0..16 {
        let mut veto = st.settings["veto"].clone();
        if let Some(item) = veto
            .as_array_mut()
            .and_then(|a| a.iter_mut().find(|v| v["state"] == "live"))
        {
            item["score"] = json!(format!("{i} : 1"))
        }
        let begin = std::time::Instant::now();
        st.patch(&json!({"veto":veto,"broadcast":{"showGG":i%2==0}}))
            .unwrap();
        times.push(begin.elapsed().as_micros());
    }
    times.sort();
    let bytes = fs::metadata(home.0.join("settings.json")).unwrap().len();
    println!("Isolated profile 16 settings writes, median {} µs max {} µs. Before {} bytes, after {} bytes.",times[8],times[15],original.len(),bytes);
    let again = home.store();
    assert!(again.extras == input["configurationExtras"]);
    assert!(again.settings["canvas"] == input["canvas"]);
    assert_eq!(
        arr(&again.settings["layoutLibrary"]["items"]).len(),
        layouts.len()
    );
    assert!(again.settings == st.settings);
    assert!(original == fs::read(dir.join("settings.json")).unwrap());
}
#[test]
fn migration_repair_and_shape_rules() {
    let original = json!({"canvas":{"nodes":{"focus.name":{"prefix":"NAME ","x":999,"typography":{"fontSize":999,"align":"right"}}},"elements":[{"id":"custom_keep","type":"text","fontSize":999,"width":500,"text":"Keep"}]},"library":{"players":[{"steamId":"76561198000000001","name":"One","realName":"Known","country":"US","cameraUrl":"bad url","avatar":"../bad.png","portrait":"/uploads/player.png"}],"teams":[]},"studio":{"version":1,"fields":[{"id":"field_keep","type":"text","defaultValue":"Still valid"}],"values":{"field_keep":"Kept","field_missing":"Invalid"}}});
    let (migrated, issues, read_only) = validate::migrate(&original).unwrap();
    assert!(!read_only && !issues.is_empty());
    assert_eq!(migrated["canvas"]["nodes"]["focus.name"]["prefix"], "NAME ");
    assert_eq!(
        migrated["canvas"]["nodes"]["focus.name"]["typography"]["align"],
        "right"
    );
    assert_eq!(migrated["canvas"]["elements"][0]["width"], 500);
    assert_eq!(migrated["library"]["players"][0]["avatar"], "");
    assert_eq!(
        migrated["library"]["players"][0]["portrait"],
        "/uploads/player.png"
    );
    assert_eq!(migrated["studio"]["values"]["field_keep"], "Kept");
    assert!(migrated["_fluentMigrationPreserved"].is_array());
    let (again, _, _) = validate::migrate(&migrated).unwrap();
    assert_eq!(again, migrated);
}
