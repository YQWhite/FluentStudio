use super::*;
struct Sandbox(PathBuf);
impl Sandbox {
    fn new() -> Self {
        let path = env::current_dir()
            .unwrap()
            .join("target")
            .join(format!("maintenance-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}
impl Drop for Sandbox {
    fn drop(&mut self) {
        if self
            .0
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("maintenance-test-")
        {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}
#[test]
fn upgrade_notice_and_invalid_history() {
    let tmp = Sandbox::new();
    let dir = &tmp.0;
    let path = dir.join("version-history.json");
    fs::write(dir.join("release-notes.txt"), "Preview").unwrap();
    assert_eq!(history(dir, dir).unwrap().1["visible"], false);
    save_json(
        &path,
        &json!({"schemaVersion":1,"currentVersion":"0.0.1","dismissedVersions":[]}),
    )
    .unwrap();
    for _ in 0..2 {
        assert_eq!(history(dir, dir).unwrap().1["visible"], true);
    }
    fs::write(&path, b"{bad").unwrap();
    assert_eq!(history(dir, dir).unwrap().1["visible"], false);
    assert!(fs::read_dir(dir).unwrap().flatten().any(|x| x
        .file_name()
        .to_string_lossy()
        .starts_with("version-history.invalid-")));
    assert!(version("1.03.1").is_none());
    assert!(version("1.2.3") < version("1.2.10"));
}
#[test]
fn present_mon_swap_chain_and_expiry() {
    let mut fps = present::Fps::new();
    fps.ingest(
        "Application,SwapChainAddress,ProcessID,MsBetweenPresents",
        0,
    );
    for tick in 0..6 {
        fps.ingest("cs2.exe,A,52,10", tick * 10);
        fps.ingest("other.exe,A,52,1", tick * 10);
        if tick < 4 {
            fps.ingest("cs2.exe,B,52,50", tick * 10)
        }
    }
    assert_eq!(fps.sample(80).as_f64(), Some(100.));
    assert!(fps.sample(600).is_null());
}
#[test]
fn hardware_and_report_shape() {
    let info = hardware::metadata();
    assert!(info["logicalCores"].as_u64().unwrap() > 0 && info["ramBytes"].as_u64().unwrap() > 0);
    let mut counters = hardware::Counters::new();
    thread::sleep(Duration::from_millis(300));
    let (cpu, ram, gpu, cores) = counters.sample();
    println!(
        "diagnostic counters CPU {cpu} RAM {ram} GPU {gpu} per-core {}",
        cores.len()
    );
    assert!(ram.is_number());
    let mut session = Session {
        owner: "fixture".into(),
        start: Instant::now(),
        created: now(),
        samples: vec![],
        cores: vec![],
        hardware: info,
        fps: Arc::new(Mutex::new(present::Fps::new())),
        begin: Arc::new(AtomicBool::new(false)),
        stop: Arc::new(AtomicBool::new(false)),
        sources: HashMap::new(),
        source_kind: None,
        last: None,
        gap: V::Null,
        work: json!(1.4),
    };
    let mut row = cores;
    assert!(!session.sample(&cpu, &ram, &gpu, &mut row, 0.1));
    session.sources.insert(
        "native".into(),
        (Instant::now(), json!({"kind":"native","fps":90})),
    );
    session.sources.insert(
        "OBS".into(),
        (Instant::now(), json!({"kind":"obs","fps":59.9})),
    );
    session.last = Some(Instant::now());
    assert!(session.sample(&cpu, &ram, &gpu, &mut row, 0.1));
    assert_eq!(session.samples[0].as_array().unwrap().len(), 14);
    assert_eq!(session.samples[0][2], 59.9);
    assert_eq!(session.source_kind.as_deref(), Some("obs"));
    let report =
        json!({"samples":session.samples,"cpuCores":session.cores,"hardware":session.hardware});
    let compressed = STANDARD.decode(encode(report.clone()).unwrap()).unwrap();
    let restored: V =
        serde_json::from_reader(flate2::read::GzDecoder::new(compressed.as_slice())).unwrap();
    assert_eq!(restored, report)
}
