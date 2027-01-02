use super::*;

struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("listen-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        Temp(dir)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        if self.0.parent()
            == Some(
                PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                    .join("target")
                    .as_path(),
            )
            && self
                .0
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("listen-test-")
        {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}
fn test_config() -> V {
    json!({"teams":{"A":{"name":"Alpha","side":"CT","logo":""},"B":{"name":"Beta","side":"T","logo":""}},"broadcast":{"ctColor":"#ffffff","tColor":"#000000"}})
}
fn command(service: &Listen, v: V) -> R {
    service
        .request("POST", "/api/listenin", &v, &test_config(), &V::Null)
        .unwrap()
}
fn state(service: &Listen) -> V {
    service
        .request("GET", "/api/listenin", &V::Null, &test_config(), &V::Null)
        .unwrap()
        .unwrap()
}
fn sample(service: &Listen, start: i64, level: i16, id: &str, team: &str) -> V {
    let uid = Uuid::new_v4().to_string();
    let samples = level.to_le_bytes().repeat(48000);
    fs::write(
        service.directory().join(format!("{uid}.wav")),
        audio::wav(&samples, 48000),
    )
    .unwrap();
    json!({"id":uid,"start":start,"end":start+1000,"bot":"A","uid":id,"steamId":id,"teamId":team,"name":"Test","peaks":[0.5]})
}
#[test]
fn rendering_overlap_silence_and_program() {
    let target = Temp::new();
    let service = Listen::new(&target.0, &target.0);
    let t = now() - 3000;
    for (offset, id, team) in [(0, "1", "A"), (500, "2", "A"), (1000, "3", "B")] {
        service
            .add(&sample(&service, t + offset, 20000, id, team), "local")
            .unwrap();
    }
    let request = json!({"action":"preview","teamId":"A","start":t,"end":t+2000});
    let out = command(&service, request.clone()).unwrap();
    assert_eq!(out["duration"].as_f64(), Some(2.0));
    assert_eq!(list(&out["peaks"]).len(), 20);
    assert!(service.program().is_null());
    let data = audio::pcm(
        &service
            .audio(s(&out["url"]).rsplit('/').next().unwrap())
            .unwrap(),
    )
    .unwrap();
    let point = |sample: usize| i16::from_le_bytes([data[sample * 2], data[sample * 2 + 1]]);
    assert_eq!(point(4800), 15728);
    assert_eq!(point(36000), 31456);
    assert_eq!(point(84000), 0);
    let mut play = request;
    play["action"] = json!("play");
    play["players"] = json!(["1"]);
    play["end"] = json!(t + 200);
    let out = command(&service, play.clone()).unwrap();
    assert_eq!(out["program"]["team"]["id"], "A");
    assert!(!service.program().is_null());
    assert!(command(&service, play).is_err());
    let programme = service.program();
    command(
        &service,
        json!({"action":"output-error","id":programme["id"]}),
    )
    .unwrap();
    assert!(!s(&service.program()["outputError"]).is_empty());
    thread::sleep(Duration::from_millis(1300));
    assert!(service.program().is_null());
    assert!(service.audio("../index.json").is_err());
    assert!(command(
        &service,
        json!({"action":"preview","start":t,"end":t+181000,"teamId":"A"})
    )
    .is_err())
}
#[test]
fn recovery_retention_and_identity() {
    let target = Temp::new();
    let t = now() - 86400000 * 40;
    let service = Listen::new(&target.0, &target.0);
    command(
        &service,
        json!({"action":"preferences","retentionMinutes":0}),
    )
    .unwrap();
    let clip = sample(&service, t, 5000, "speaker", "A");
    let id = s(&clip["id"]);
    let path = service
        .directory()
        .join(format!("pending-recordings/{id}.json"));
    atomic(
        &path,
        json!({"version":1,"recording":clip}).to_string().as_bytes(),
    )
    .unwrap();
    drop(service);
    let service = Listen::new(&target.0, &target.0);
    assert!(!path.exists());
    service.add(&clip, "local").unwrap();
    assert_eq!(list(&state(&service)["clips"]).len(), 1);
    let day = state(&service)["recordingDays"][0].clone();
    let old = command(&service, json!({"action":"history","day":day})).unwrap();
    assert_eq!(old["clips"][0]["id"], id);
    service.scope("other");
    assert!(list(&state(&service)["clips"]).is_empty());
    assert!(service.audio(&format!("{id}.wav")).is_err());
    service.scope("local");
    assert_eq!(state(&service)["clips"][0]["id"], id);
    assert!(command(
        &service,
        json!({"action":"preferences","retentionMinutes":-1})
    )
    .is_err());
    command(
        &service,
        json!({"action":"preferences","retentionMinutes":60}),
    )
    .unwrap();
    assert!(service.audio(&format!("{id}.wav")).is_err());
}
#[test]
fn lease_and_encrypted_cloud_preferences() {
    let target = Temp::new();
    let service = Listen::new(&target.0, &target.0);
    let (a, b) = (Uuid::new_v4().to_string(), Uuid::new_v4().to_string());
    let claim = |id: &str, output: &str| {
        service
            .request(
                "POST",
                "/api/listenin/lease",
                &json!({"clientId":id,"output":output}),
                &V::Null,
                &V::Null,
            )
            .unwrap()
            .unwrap()["owner"]
            == true
    };
    assert!(claim(&a, "fallback"));
    assert!(claim(&b, "obs"));
    assert!(!claim(&a, "main"));
    assert!(claim(&a, "system"));
    let input = json!({"provider":"openai","url":"http://127.0.0.1:9980","model":"test","operation":"activate","key":"test-only-synthetic-value"});
    let cfg = service.asr(&input).unwrap();
    assert_eq!(cfg["url"], "http://127.0.0.1:9980/v1/audio/transcriptions");
    assert!(cfg.get("key").is_none());
    assert_eq!(cfg["hasKey"], true);
    assert!(command(&service, json!({"action":"preferences","recognition":true})).is_err());
    let stored = fs::read(
        target
            .0
            .join("asr")
            .join(format!("{}.bin", account("local"))),
    )
    .unwrap();
    assert!(!String::from_utf8_lossy(&stored).contains("test-only-synthetic-value"));
    drop(service);
    let service = Listen::new(&target.0, &target.0);
    assert_eq!(
        service.asr(&json!({"operation":"read"})).unwrap()["active"],
        true
    );
    assert_eq!(
        service.asr(&json!({"operation":"clear"})).unwrap()["hasKey"],
        false
    );
    assert!(service.asr(&json!({"provider":"deepseek","url":"http://example.invalid","operation":"activate","key":"x"})).is_err())
}
#[test]
fn speech_worker_on_synthetic_signal() {
    let crate_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let root = if crate_path.ends_with("match-listen") {
        crate_path.parent().unwrap().parent().unwrap().to_path_buf()
    } else {
        crate_path
    };
    let target = Temp::new();
    let assets = target.0.join("voice-recognizer");
    fs::create_dir_all(&assets).unwrap();
    for name in [
        "ggml-tiny-q5_1.bin",
        "whisper.dll",
        "ggml-cpu.dll",
        "ggml-base.dll",
        "ggml.dll",
    ] {
        fs::copy(root.join("src/listen/assets").join(name), assets.join(name)).unwrap();
    }
    fs::copy(
        root.join("../build-open-source/studio/package/win-unpacked/resources/voice-recognizer/Fluent.Recognizer.exe"),
        assets.join("Fluent.Recognizer.exe"),
    )
    .unwrap();
    let service = Listen::new(&target.0, &target.0);
    let clip = sample(&service, now() - 2000, 0, "sample", "A");
    service.add(&clip, "local").unwrap();
    command(&service,json!({"action":"preferences","recognition":true,"recognitionModel":"tiny","recognitionLanguage":"en","recognitionAdaptive":false})).unwrap();
    let start = Instant::now();
    loop {
        let snapshot = state(&service);
        if snapshot["clips"][0]["recognition"] == "done" {
            break;
        }
        assert!(
            snapshot["recognition"]["phase"] != "error"
                && start.elapsed() < Duration::from_secs(25),
            "{}",
            snapshot
        );
        thread::sleep(Duration::from_millis(100));
    }
    command(
        &service,
        json!({"action":"preferences","recognition":false}),
    )
    .unwrap();
    thread::sleep(Duration::from_millis(250));
}

#[test]
fn truncated_tail_does_not_hide_next_append_and_paging_is_stable() {
    let target = Temp::new();
    let t = 1700000000000i64;
    let service = Listen::new(&target.0, &target.0);
    command(
        &service,
        json!({"action":"preferences","retentionMinutes":0}),
    )
    .unwrap();

    let root = service.directory();
    let journal = root.join("segments/2023-11-14.jsonl");
    let signal = audio::wav(&[0u8; 96], 48000);
    let mut input = vec![];
    // Several clips may have the same millisecond timestamp. IDs are the second sort key.
    for idx in 0..3001u32 {
        let id = Uuid::from_u128(idx as u128 + 1).to_string();
        fs::write(root.join(format!("{id}.wav")), &signal).unwrap();
        let stamp = t + (idx / 500) as i64;
        writeln!(
            &mut input,
            "{}",
            json!({"id":id,"start":stamp,"end":stamp+1000,"teamId":"A"})
        )
        .unwrap()
    }
    input.extend_from_slice(b"{\"cut");
    fs::write(&journal, input).unwrap();
    let final_clip = sample(&service, t + 100, 0, "2", "A");
    service.add(&final_clip, "local").unwrap();
    drop(service);
    let service = Listen::new(&target.0, &target.0);
    let current = state(&service);
    assert_eq!(list(&current["clips"]).len(), 3000);
    assert_eq!(current["clips"][2999]["id"], final_clip["id"]);
    let previous=command(&service,json!({"action":"history","before":current["nextBefore"],"beforeId":current["nextBeforeId"]})).unwrap();
    assert_eq!(list(&previous["clips"]).len(), 2);
    assert_eq!(previous["clips"][0]["id"], Uuid::from_u128(1).to_string());
}
