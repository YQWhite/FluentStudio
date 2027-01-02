use super::*;
use std::{
    io::{BufRead, BufReader},
    net::TcpListener,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{channel, Receiver},
    },
};
struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let d = std::env::current_dir()
            .unwrap()
            .join("target")
            .join(format!("feed-test-{}", uid()));
        fs::create_dir_all(&d).unwrap();
        Self(d)
    }
    fn feeds(&self) -> Feeds {
        Feeds::open(&self.0)
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        if self
            .0
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("feed-test-")
        {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}
fn settings() -> V {
    serde_json::from_str(include_str!("../config/defaults.json")).unwrap()
}
struct Local {
    url: String,
    rx: Receiver<(String, V)>,
    closed: Arc<AtomicBool>,
}
impl Local {
    fn new(handler: impl Fn(&str, &V) -> (u16, Vec<u8>) + Send + 'static) -> Self {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", server.local_addr().unwrap());
        let (tx, rx) = channel();
        let closed = Arc::new(AtomicBool::new(false));
        let flag = closed.clone();
        server.set_nonblocking(true).unwrap();
        thread::spawn(move || {
            while !flag.load(Ordering::Acquire) {
                let Ok((mut socket, _)) = server.accept() else {
                    thread::sleep(Duration::from_millis(5));
                    continue;
                };
                socket.set_nonblocking(false).unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let mut headers = String::new();
                let mut reader = BufReader::new(&socket);
                while !headers.ends_with("\r\n\r\n") {
                    if reader.read_line(&mut headers).unwrap_or_default() == 0 {
                        break;
                    }
                }
                let len = headers
                    .lines()
                    .find_map(|line| {
                        line.to_lowercase()
                            .strip_prefix("content-length:")?
                            .trim()
                            .parse::<usize>()
                            .ok()
                    })
                    .unwrap_or(0);
                let mut data = vec![0; len];
                reader.read_exact(&mut data).unwrap();
                let v = serde_json::from_slice(&data).unwrap_or_default();
                let (code, body) = handler(&headers, &v);
                let _ = tx.send((headers, v));
                let _ = write!(
                    socket,
                    "HTTP/1.1 {code} OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
                    body.len()
                );
                let _ = socket.write_all(&body);
            }
        });
        Self { url, rx, closed }
    }
    fn read(&self) -> (String, V) {
        self.rx.recv_timeout(Duration::from_secs(4)).unwrap()
    }
}
impl Drop for Local {
    fn drop(&mut self) {
        self.closed.store(true, Ordering::Release)
    }
}
fn call(feeds: &Feeds, m: &str, p: &str, b: V, settings: &V) -> V {
    feeds
        .request(m, p, &b, settings, &V::Null)
        .unwrap()
        .unwrap()
}
fn wait_for(test: impl Fn() -> bool) {
    for _ in 0..100 {
        if test() {
            return;
        }
        thread::sleep(Duration::from_millis(25))
    }
    assert!(test())
}
const P1: &str = "76561198000000001";
const P2: &str = "76561198000000002";
#[test]
fn placeholders_and_validation() {
    let cfg = json!({"timeZone":"Asia/Shanghai","matchId":"决赛 & 1"});
    let url = source::expand(
        "http://127.0.0.1/{date}/{dateCompact}?time={time}&id={matchId}&weekday={weekday}",
        &cfg,
        "",
        1797203045123,
        false,
    )
    .unwrap();
    assert_eq!(url.path(), "/2026-12-14/20261214");
    let query = url.query_pairs().collect::<HashMap<_, _>>();
    assert_eq!(query["id"], "决赛 & 1");
    assert_eq!(query["time"], "07:04:05");
    assert_eq!(query["weekday"], "1");
    for bad in [
        "http://127.0.0.1/{unknown}",
        "file:///tmp/hello",
        "http://user:pass@example.invalid",
    ] {
        assert!(source::expand(bad, &cfg, "", 0, false).is_err())
    }
    let temp = Fixture::new();
    let feeds = temp.feeds();
    for bad in [
        json!({"gsi":{"intervalSeconds":0}}),
        json!({"gsi":null}),
        json!({"token":"bad\nheader"}),
        json!({"gsi":{"url":"file:///tmp/local"}}),
    ] {
        assert!(feeds
            .request("PUT", "/api/realtime-push", &bad, &settings(), &V::Null)
            .unwrap()
            .is_err())
    }
}
#[test]
fn delta_does_not_override_live_bp() {
    let v = json!({"format":"fluent-match-data","version":1,"settings":{"event":"original"},"players":[{"steamId":P1,"name":"alias"}],"teams":{"A":{"id":"team-a","roster":[P1],"coachSteamId":P2}},"veto":[{"order":2,"map":"Ancient","pickerKey":"B"},{"order":1,"map":"Mirage","pickerKey":"A"}]});
    let clean = import::validate(v).unwrap();
    let mut current = build_match_import(&settings(), &clean).unwrap()["settings"].take();
    assert_eq!(current["veto"][0]["map"], "Mirage");
    assert_eq!(current["broadcast"]["coaches"]["A"]["steamId"], P2);
    assert_eq!(current["teams"]["A"]["roster"], json!([P1, P2]));
    current["veto"][0]["score"] = json!("10 : 8");
    let mut changed = clean.clone();
    changed["settings"]["event"] = json!("new");
    let next = build_match_import(&current, &import::changed(&clean, &changed)).unwrap();
    assert_eq!(next["settings"]["veto"][0]["score"], "10 : 8");
    assert_eq!(next["settings"]["event"], "new");
    changed["teams"]["B"] = json!({"roster":[P1]});
    assert!(build_match_import(&current, &changed).is_err());
}
#[test]
fn local_pull_avatar_baseline_and_bad_image_rollback() {
    let temp = Fixture::new();
    let fail = Arc::new(AtomicBool::new(false));
    let bad = fail.clone();
    let local = Local::new(move |headers, _| {
        if headers.starts_with("GET /feed") {
            (200,serde_json::to_vec(&json!({"format":"fluent-match-data","version":1,"matchId":"M","players":[{"name":"Game","steamId":P1}],"settings":{"event":"first"}})).unwrap())
        } else if headers.starts_with("GET /avatar") {
            (200, br#"{"data":{"avatar":"/local.png"}}"#.to_vec())
        } else if bad.load(Ordering::Acquire) {
            (200, b"not-an-image".to_vec())
        } else {
            (200, b"\x89PNG\r\n\x1a\nfixture".to_vec())
        }
    });
    let feeds = temp.feeds();
    let initial = settings();
    let cfg = json!({"url":format!("{}/feed",local.url),"avatarJsonUrl":format!("{}/avatar?id={{steamId}}",local.url),"avatarJsonPath":"data.avatar","pauseOnMatchStart":true});
    call(&feeds, "PUT", "/api/data-source", cfg.clone(), &initial);
    let reply = call(&feeds, "POST", "/api/data-source/pull", V::Null, &initial);
    assert_eq!(reply["phase"], "success", "{reply}");
    let mut applied = feeds.take_settings_for(&initial).unwrap().unwrap();
    assert_eq!(applied["event"], "first");
    let path = s(&applied["library"]["players"][0]["avatar"]);
    assert!(path.starts_with("/uploads/"));
    assert_eq!(
        fs::read(temp.0.join(&path[1..])).unwrap(),
        b"\x89PNG\r\n\x1a\nfixture"
    );
    feeds.take_standalone();
    feeds.finish_apply(&Ok(())).unwrap();
    applied["library"]["players"][0]["avatar"] = json!("/uploads/override.png");
    drop(feeds);
    let feeds = temp.feeds();
    let reply = call(&feeds, "POST", "/api/data-source/pull", V::Null, &applied);
    assert_eq!(reply["phase"], "success", "{reply}");
    let next = feeds.take_settings_for(&applied).unwrap().unwrap();
    assert_eq!(
        next["library"]["players"][0]["avatar"],
        "/uploads/override.png"
    );
    feeds.take_standalone();
    feeds.finish_apply(&Ok(())).unwrap();
    fail.store(true, Ordering::Release);
    let reply = call(&feeds, "POST", "/api/data-source/pull", V::Null, &applied);
    assert_eq!(reply["phase"], "error");
    assert!(!feeds.has_pending());
    feeds.observe(
        &json!({"map":"unknown"}),
        &initial,
        &json!({"map":{"phase":"live"}}),
    );
    assert_eq!(
        call(&feeds, "POST", "/api/data-source/pull", V::Null, &initial)["paused"],
        true
    );
}
fn frame() -> V {
    json!({"map":"de_mirage","round":1,"roundIndex":0,"phase":"live","roundState":"live","mapPhase":"live","teamSides":{"A":"CT","B":"T"},"score":{"CT":0,"T":0},"players":[{"id":P1,"name":"One","team":"CT","hp":100},{"id":P2,"name":"Two","team":"T","hp":100}]})
}
fn kill() -> V {
    json!({"id":"k-1","attacker":{"id":P1,"team":"CT","name":"A"},"victim":{"id":P2,"team":"T","name":"B"},"time":now(),"weapon":"ak47","headshot":true})
}
#[test]
fn realtime_delivery_dedup_and_auth_isolation() {
    let temp = Fixture::new();
    let local = Local::new(|_, _| (204, vec![]));
    let feeds = temp.feeds();
    let cfg = settings();
    call(
        &feeds,
        "PUT",
        "/api/realtime-push",
        json!({"matchId":"first map","token":"fixture","usePulledMatchId":false,"gsi":{"enabled":true,"url":format!("{}/{{matchId}}/gsi",local.url)},"kills":{"enabled":true,"url":format!("{}/{{matchId}}/kills",local.url)}}),
        &cfg,
    );
    feeds.observe(&frame(),&cfg,&json!({"provider":{"appid":730},"auth":{"token":"private"},"previously":{"token":"private"}}));
    feeds.event(&kill(), &frame(), &cfg, "manual");
    feeds.event(&kill(), &frame(), &cfg, "hlae");
    feeds.event(&kill(), &frame(), &cfg, "hlae");
    let mut seen = HashSet::new();
    for _ in 0..2 {
        let (head, body) = local.read();
        seen.insert(s(&body["type"]).to_owned());
        assert!(head.contains("/first%20map/"), "{head} {body}");
        assert!(head
            .to_lowercase()
            .contains("authorization: bearer fixture"));
        assert!(head.contains(s(&body["messageId"])));
        assert!(!body.to_string().contains("private"));
        assert_eq!(body["teams"][0]["side"], "CT");
        if body["type"] == "kill" {
            assert_eq!(body["kill"]["attacker"]["team"], "A");
            assert_eq!(body["kill"]["victim"]["team"], "B");
        }
    }
    assert_eq!(seen.len(), 2);
    wait_for(|| call(&feeds, "GET", "/api/realtime-push", V::Null, &cfg)["kills"]["sent"] == 1);
    feeds.scope("another-account", "");
    assert_eq!(
        call(&feeds, "GET", "/api/realtime-push", V::Null, &cfg)["config"]["token"],
        ""
    );
    feeds.scope("local", "");
    feeds.event(&kill(), &frame(), &cfg, "hlae");
    assert!(local.rx.recv_timeout(Duration::from_millis(350)).is_err());
}
#[test]
fn results_archive_and_receipt() {
    let temp = Fixture::new();
    let local = Local::new(|_, body| {
        (
            200,
            serde_json::to_vec(
                &json!({"ok":true,"matchId":body["matchId"],"reportId":body["reportId"]}),
            )
            .unwrap(),
        )
    });
    let feeds = temp.feeds();
    let cfg = settings();
    call(
        &feeds,
        "PUT",
        "/api/result-push",
        json!({"matchId":"M","usePulledMatchId":false,"url":format!("{}/result",local.url)}),
        &cfg,
    );
    let mut f = frame();
    f["mapPhase"] = json!("gameover");
    f["phase"] = json!("gameover");
    f["roundState"] = json!("over");
    f["score"]["CT"] = json!(1);
    f["results"] = json!({"durationMs":5000,"players":[],"economy":[],"rounds":[{"round":1,"winner":"A","side":"CT","reason":"ct_win_elimination"}]});
    feeds.observe(
        &f,
        &cfg,
        &json!({"map":{"phase":"gameover"},"auth":{"token":"secret"}}),
    );
    let receipt = call(&feeds, "POST", "/api/result-push/send", V::Null, &cfg);
    assert_eq!(receipt["reports"][0]["phase"], "sent", "{receipt}");
    let (_, payload) = local.read();
    assert_eq!(payload["format"], "fluent-match-result");
    assert_eq!(payload["matchId"], "M");
    assert_eq!(payload["map"]["winner"], "A");
    assert!(!payload.to_string().contains("secret"));
    drop(feeds);
    let feeds = temp.feeds();
    let report = call(
        &feeds,
        "GET",
        &format!("/api/result-push/reports/{}", s(&payload["reportId"])),
        V::Null,
        &cfg,
    );
    assert_eq!(report, payload);
}

#[test]
fn mid_download_workspace_switch_does_not_publish_old_assets() {
    let home = Fixture::new();
    let entered = Arc::new(AtomicBool::new(false));
    let marker = entered.clone();
    let server = Local::new(move |headers, _| {
        if headers.starts_with("GET /feed") {
            let host = headers
                .lines()
                .find(|line| line.to_ascii_lowercase().starts_with("host:"))
                .unwrap()
                .split_once(':')
                .unwrap()
                .1
                .trim();
            (200,serde_json::to_vec(&json!({"format":"fluent-match-data","version":1,"players":[{"steamId":P1,"avatar":format!("http://{host}/image")}]})).unwrap())
        } else {
            marker.store(true, Ordering::Release);
            thread::sleep(Duration::from_millis(120));
            (200, b"\x89PNG\r\n\x1a\nimage".to_vec())
        }
    });
    let feeds = home.feeds();
    let cfg = settings();
    call(
        &feeds,
        "PUT",
        "/api/data-source",
        json!({"url":format!("{}/feed",server.url)}),
        &cfg,
    );
    let worker = feeds.clone();
    let job = thread::spawn(move || worker.pull(&cfg, true));
    wait_for(|| entered.load(Ordering::Acquire));
    feeds.scope("new", "workspace-two");
    job.join().unwrap().unwrap();
    assert!(!feeds.has_pending());
    assert!(
        !home.0.join("uploads").is_dir()
            || fs::read_dir(home.0.join("uploads"))
                .unwrap()
                .next()
                .is_none()
    );
}
