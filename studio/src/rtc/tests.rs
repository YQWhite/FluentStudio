use super::*;
fn project() -> PathBuf {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    if path.ends_with("match-listen") {
        path.parent().unwrap().parent().unwrap().into()
    } else {
        path
    }
}
#[test]
fn official_sdk_loads_without_login_or_media() {
    let root = project().join("src/rtc/x86_64");
    let dll = library(&root).unwrap();
    assert_eq!(unsafe { fs_rtc_probe(dll.as_ptr()) }, 0);
    let client = Rtc::new(&root);
    assert_eq!(client.snapshot("A")["phase"], "offline");
    assert!(client.join("A", "", "", 0, "", &root).is_err());
    assert!(lock(&client.controller).is_none());
}
fn room(bot: &str, dir: &Path) -> Room {
    let mut room = Room::new(RoomInfo {
        bot: bot.into(),
        uid: 100,
        dir: dir.into(),
        channel: bot.into(),
        name: CString::new(bot).unwrap(),
    });
    room.phase = "connected";
    room
}
#[test]
fn isolated_dual_room_pcm_conflicts_and_mute() {
    let dir = project()
        .join("target")
        .join(format!("rtc-test-{}", Uuid::new_v4()));
    let shared: Shared = Default::default();
    let mut a = room("A", &dir);
    let mut b = room("B", &dir);
    a.roster(
        &json!([{"pid":"7","uid":"one","name":"A1"},{"pid":8,"uid":"two","name":"A2"}]),
        &shared,
    );
    b.roster(
        &json!([{"pid":7,"uid":"third","name":"B1"},{"pid":8,"uid":"four","micMuted":true}]),
        &shared,
    );
    a.event(4, 8, 1, &[], 0, &shared);
    let start = now();
    for tick in 0..80 {
        let frame = [if tick >= 50 {
            0
        } else {
            if tick % 2 == 0 {
                3000
            } else {
                -3000
            }
        }; 480];
        for r in [&mut a, &mut b] {
            for id in [7, 8, 99] {
                r.event(0, id, 0, &frame, start + tick * 10, &shared)
            }
        }
        if tick == 40 {
            a.snapshot(&shared, false);
            b.snapshot(&shared, false);
            let view = lock(&shared);
            for bot in ["A", "B"] {
                assert_eq!(view.states[bot]["members"][0]["speaking"], true);
                assert_eq!(view.states[bot]["members"][1]["speaking"], false)
            }
        }
    }
    let files = std::mem::take(&mut lock(&shared).recordings);
    assert_eq!(files.len(), 2);
    assert_eq!(files[0]["uid"], "one");
    assert_eq!(files[1]["uid"], "third");
    for f in files {
        let id = s(&f["id"]);
        let wav = fs::read(dir.join(format!("{id}.wav"))).unwrap();
        assert_eq!(
            wav.len() as i64,
            44 + (f["end"].as_i64().unwrap() - f["start"].as_i64().unwrap()) * 96
        );
        assert!(dir
            .join("pending-recordings")
            .join(format!("{id}.json"))
            .is_file());
    }
    a.roster(
        &json!([{"pid":7,"uid":"one"},{"pid":"7","uid":"two"}]),
        &shared,
    );
    for tick in 0..60 {
        a.event(0, 7, 0, &[10000; 960], start + tick * 20, &shared)
    }
    a.snapshot(&shared, false);
    assert_eq!(
        lock(&shared).states["A"]["members"][0]["identityConflict"],
        true
    );
    assert!(lock(&shared).recordings.is_empty());
    if dir.parent() == Some(project().join("target").as_path())
        && dir
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("rtc-test-")
    {
        fs::remove_dir_all(dir).unwrap()
    }
}

#[test]
fn stream_identity_recovers_each_missing_and_stale_profile() {
    let dir = project().join("target").join(format!("rtc-test-{}", Uuid::new_v4()));
    for stale in [false, true] {
        for missing in 0..5 {
            let shared: Shared = Default::default();
            let mut r = room("A", &dir);
            let roster: Vec<_> = (0..5).map(|i| {
                let mut member = json!({"uid":format!("person-{i}"),
                    "name":if i==missing{"𝓼𝓱𝓪𝓶𝓲𝓻𝓸𝓷𝓮"}else{"Player"}});
                if i != missing || stale { member["pid"] = json!(1000+i); }
                member
            }).collect();
            r.roster(&json!(roster), &shared);
            for i in 0..5 {
                let id = 2000+i;
                r.event(5,id,2,&[],now(),&shared);
                r.claim(id,format!("person-{i}"),false,&shared);
            }
            let start = now();
            for tick in 0..12 {
                for id in 2000..2005 { r.event(0,id,0,&[3000;960],start+tick*20,&shared); }
            }
            r.snapshot(&shared,false);
            let state=lock(&shared).states["A"].clone();
            assert_eq!(state["members"].as_array().unwrap().len(),5);
            assert!(state["members"].as_array().unwrap().iter().all(|m|m["speaking"]==true));
            assert_eq!(state["members"][missing]["name"],"𝓼𝓱𝓪𝓶𝓲𝓻𝓸𝓷𝓮");
            assert_eq!(state["members"][missing]["identitySource"],"stream");
            r.roster(&json!([]),&shared);
            assert!(r.claims.is_empty());
        }
    }
    if dir.exists(){fs::remove_dir_all(dir).unwrap();}
}

#[test]
fn metadata_before_roster_and_profile_refresh_keeps_identity() {
    let shared: Shared=Default::default();
    let dir=project().join("target").join(format!("rtc-test-{}",Uuid::new_v4()));
    let mut r=room("A",&dir);
    r.event(5,202,2,&[],now(),&shared);
    r.claim(202,"person".into(),false,&shared);
    assert!(r.roster.is_empty());
    r.roster(&json!([{"uid":"person","name":"Player"}]),&shared);
    assert_eq!(r.roster[0].rtc,Some(202));
    r.roster(&json!([{"uid":"person","pid":303,"name":"Player"}]),&shared);
    assert_eq!(r.roster[0].rtc,Some(202));
    r.roster(&json!([{"uid":"person"}]),&shared);
    assert_eq!(r.roster[0].rtc,Some(202));
    assert_eq!(r.roster[0].name,"Player");
    r.roster(&json!([]),&shared);
    assert!(r.claims.is_empty());
    r.event(0,202,0,&[3000;960],now(),&shared);
    assert!(lock(&shared).recordings.is_empty());
}

#[test]
fn stream_metadata_ignores_malformed_cid_and_outsiders() {
    use identity::metadata;
    assert_eq!(metadata(7,br#"{"cid":"7","uid":"person","m":0}"#),Some(("person".into(),false)));
    assert_eq!(metadata(7,br#"{"cid":7,"uid":"person","m":1}"#),Some(("person".into(),true)));
    for invalid in [
        br#"{"cid":8,"uid":"person","m":0}"#.as_slice(),
        br#"{"cid":7,"uid":"person","m":2}"#.as_slice(),
        br#"{"cid":7,"uid":"","m":0}"#.as_slice(),
        br#"{"cid":7,"uid":17,"m":0}"#.as_slice(),
        b"not json".as_slice(),
    ] { assert!(metadata(7,invalid).is_none()); }
    assert!(metadata(7,&vec![b' ';2049]).is_none());
    let shared: Shared=Default::default();
    let mut r=room("A",&project().join("target"));
    r.roster(&json!([{"uid":"person","pid":7}]),&shared);
    r.claim(7,"outsider".into(),false,&shared);
    r.event(0,7,0,&[5000;960],now(),&shared);
    assert!(r.roster[0].conflict);
    assert!(!r.tracks[&7].speaking);
}

#[test]
fn duplicate_streams_stay_unassigned_until_one_is_unique() {
    let shared: Shared=Default::default();
    let mut r=room("A",&project().join("target"));
    r.roster(&json!([{"uid":"person"}]),&shared);
    for id in [7,8] {
        r.event(5,id,2,&[],now(),&shared);
        r.claim(id,"person".into(),false,&shared);
    }
    assert!(r.roster[0].conflict);
    assert_eq!(r.roster[0].rtc,None);
    r.event(5,8,0,&[],now(),&shared);
    assert!(!r.roster[0].conflict);
    assert_eq!(r.roster[0].rtc,Some(7));
    r.event(3,8,0,&[],now(),&shared);
    assert_eq!(r.roster[0].rtc,Some(7));
}

#[test]
fn live_unmute_overrides_stale_profile_flag_and_rooms_are_independent() {
    let shared: Shared=Default::default();
    let dir=project().join("target").join(format!("rtc-test-{}",Uuid::new_v4()));
    let mut a=room("A",&dir);
    let mut b=room("B",&dir);
    a.roster(&json!([{"uid":"one","pid":7,"micMuted":true}]),&shared);
    b.roster(&json!([{"uid":"other","pid":7,"micMuted":false}]),&shared);
    a.claim(7,"one".into(),false,&shared);
    b.claim(7,"other".into(),true,&shared);
    for tick in 0..3 {
        a.event(0,7,0,&[4000;960],now()+tick*20,&shared);
        b.event(0,7,0,&[4000;960],now()+tick*20,&shared);
    }
    assert!(a.tracks[&7].speaking);
    assert!(!b.tracks[&7].speaking);
    a.event(4,7,1,&[],now(),&shared);
    assert!(!a.tracks[&7].speaking);
    a.event(4,7,0,&[],now(),&shared);
    assert_eq!(a.roster[0].muted,Some(false));
}

#[test]
fn unknown_stream_metadata_is_bounded_and_expires() {
    let shared: Shared=Default::default();
    let mut r=room("A",&project().join("target"));
    r.roster(&json!([{"uid":"known","pid":7}]),&shared);
    r.claim(7,"known".into(),false,&shared);
    for id in 1000..1500 { r.claim(id,format!("unknown-{id}"),false,&shared); }
    assert!(r.claims.len()<=129);
    r.trim_unknown(now()+16_000);
    assert_eq!(r.claims.len(),1);
    assert_eq!(r.roster[0].rtc,Some(7));
    assert!(r.tracks.contains_key(&7));
}

#[test]
fn stream_reassignment_finishes_audio_with_the_previous_owner() {
    let dir=project().join("target").join(format!("rtc-test-{}",Uuid::new_v4()));
    let shared: Shared=Default::default();
    let mut r=room("A",&dir);
    r.roster(&json!([{"uid":"one"},{"uid":"two"}]),&shared);
    r.claim(7,"one".into(),false,&shared);
    let start=now();
    for tick in 0..12 { r.event(0,7,0,&[3000;960],start+tick*20,&shared); }
    r.claim(7,"two".into(),false,&shared);
    for tick in 12..24 { r.event(0,7,0,&[6000;960],start+tick*20,&shared); }
    r.roster(&json!([]),&shared);
    let records=std::mem::take(&mut lock(&shared).recordings);
    assert_eq!(records.len(),2);
    for (record, uid, sample) in [(&records[0],"one",3000_i16),(&records[1],"two",6000_i16)] {
        assert_eq!(record["uid"],uid);
        let bytes=fs::read(dir.join(format!("{}.wav",s(&record["id"])))).unwrap();
        assert!(bytes[44..].chunks_exact(2).all(|v|i16::from_le_bytes([v[0],v[1]])==sample));
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn metadata_callback_copies_only_valid_room_scoped_identity() {
    let (sender,receiver)=mpsc::sync_channel(8);
    let mut dispatch=Dispatch { sender,dropped:AtomicBool::new(false) };
    let channel=CString::new("room-A").unwrap();
    let bytes=br#"{"cid":"7","uid":"person","m":1}"#;
    unsafe { data_callback((&mut dispatch as *mut Dispatch).cast(),channel.as_ptr(),7,bytes.as_ptr(),bytes.len() as i32); }
    match receiver.try_recv().unwrap() {
        Msg::Identity { channel,rtc,uid,muted } => {
            assert_eq!(channel,"room-A");assert_eq!(rtc,7);assert_eq!(uid,"person");assert!(muted);
        }
        _=>panic!("expected stream identity"),
    }
    unsafe { data_callback((&mut dispatch as *mut Dispatch).cast(),channel.as_ptr(),8,bytes.as_ptr(),bytes.len() as i32); }
    assert!(receiver.try_recv().is_err());
}

