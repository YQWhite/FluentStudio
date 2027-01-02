//! Opt-in upgrade of Fluent Studio's own 2.14 desktop profile.
//! Only Windows-protected sessions and public appearance values cross the pipe.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use std::{
    io::Read,
    os::windows::process::CommandExt,
    process::{Command, Stdio},
};
const ARCHIVE: &str = "electron-v45.3.1-win32-x64.zip";
const DIGEST: &str = "d92d1aa4700e3a7e7f174731f5086ebd9c21f9773e642b260160fe0a6ebe12d2";
const STATE: &str = "desktop-upgrade-2151.json";
static BUSY: AtomicBool = AtomicBool::new(false);
static RUNNING: AtomicBool = AtomicBool::new(false);
pub fn running() -> bool {
    RUNNING.load(Ordering::Acquire)
}
struct Temp(PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
struct Busy;
impl Drop for Busy {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::Release);
    }
}
fn file(path: &Path, max: u64) -> Option<Vec<u8>> {
    let m = path.symlink_metadata().ok()?;
    if !m.is_file() || m.is_symlink() || m.len() > max {
        return None;
    }
    fs::read(path).ok()
}
fn archive() -> Result<Vec<u8>, String> {
    let verified = |bytes: &[u8]| cloud::hash(bytes) == DIGEST;
    // Reuse an already downloaded official distribution only on an exact match.
    if let Some(root) = env::var_os("LOCALAPPDATA") {
        let cache = PathBuf::from(root).join("electron/Cache");
        if let Ok(dirs) = fs::read_dir(cache) {
            for d in dirs.flatten().take(128) {
                if !d.file_type().is_ok_and(|t| t.is_dir()) {
                    continue;
                }
                if let Some(bytes) = file(&d.path().join(ARCHIVE), 160 * 1024 * 1024) {
                    if verified(&bytes) {
                        return Ok(bytes);
                    }
                }
            }
        }
    }
    if !cloud::background() {
        return Err("当前未开启网络，无法获取兼容组件".into());
    }
    let client = reqwest::blocking::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(240))
        .build()
        .map_err(err)?;
    for host in [
        "https://cdn.npmmirror.com/binaries/electron/45.3.1",
        "https://github.com/electron/electron/releases/download/v45.3.1",
    ] {
        let Ok(r) = client
            .get(format!("{host}/{ARCHIVE}"))
            .send()
            .and_then(|r| r.error_for_status())
        else {
            continue;
        };
        let mut bytes = Vec::new();
        if r.take(160 * 1024 * 1024).read_to_end(&mut bytes).is_ok() && verified(&bytes) {
            return Ok(bytes);
        }
    }
    Err("兼容组件下载或校验失败。请检查网络后在软件设置里重试。".into())
}
fn runtime(data: &Path) -> Result<Temp, String> {
    let bytes = archive()?;
    let dir = data.join(format!("upgrade-{}", Uuid::new_v4()));
    fs::create_dir(&dir).map_err(err)?;
    let tmp = Temp(dir);
    zip::ZipArchive::new(std::io::Cursor::new(bytes))
        .map_err(err)?
        .extract(&tmp.0)
        .map_err(err)?;
    fs::write(
        tmp.0.join("upgrade.cjs"),
        include_str!("legacy-preferences.cjs"),
    )
    .map_err(err)?;
    fs::write(
        tmp.0.join("seal.node"),
        include_bytes!(concat!(env!("OUT_DIR"), "/seal.node")),
    )
    .map_err(err)?;
    Ok(tmp)
}
fn snapshot(profile: &Path, dest: &Path) -> Result<(), String> {
    fs::create_dir(dest).map_err(err)?;
    // Use a disposable copy. Electron must not rewrite the original LevelDB.
    if let Some(state) = file(&profile.join("Local State"), 16 * 1024 * 1024) {
        fs::write(dest.join("Local State"), state).map_err(err)?;
    }
    let storage = "Local Storage/leveldb";
    let from = profile.join(storage);
    if from.is_dir() {
        for dir in [profile.join("Local Storage"), from.clone()] {
            config::inspect_upload_dir(&dir)?;
        }
        fs::create_dir_all(dest.join(storage)).map_err(err)?;
        for entry in fs::read_dir(from).map_err(err)? {
            let e = entry.map_err(err)?;
            let name = e.file_name();
            if !e.file_type().map_err(err)?.is_file() || name == "LOCK" {
                continue;
            }
            fs::copy(e.path(), dest.join(storage).join(name)).map_err(err)?;
        }
    }
    Ok(())
}
fn run(tmp: &Temp, profile: &Path, job: &V) -> Reply {
    let copy = tmp.0.join("profile");
    if copy.exists() {
        fs::remove_dir_all(&copy).map_err(err)?;
    }
    snapshot(profile, &copy)?;
    let mut cmd = Command::new(tmp.0.join("electron.exe"));
    cmd.arg(tmp.0.join("upgrade.cjs"))
        .current_dir(&tmp.0)
        .env_remove("ELECTRON_RUN_AS_NODE")
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .creation_flags(0x08000000)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = cmd.spawn().map_err(err)?;
    let mut out = child.stdout.take().unwrap();
    let reader = thread::spawn(move || {
        let mut buf = Vec::new();
        (&mut out)
            .take(32 * 1024 * 1024)
            .read_to_end(&mut buf)
            .map(|_| buf)
    });
    let started = Instant::now();
    let input = serde_json::to_vec(job).map_err(err)?;
    if child.stdin.take().unwrap().write_all(&input).is_err() {
        let _ = child.kill();
    }
    let status = loop {
        if let Some(code) = child.try_wait().map_err(err)? {
            break code;
        }
        if started.elapsed() > Duration::from_secs(35) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("旧版兼容组件超时".into());
        }
        thread::sleep(Duration::from_millis(50));
    };
    let output = reader
        .join()
        .ok()
        .and_then(Result::ok)
        .ok_or("读取旧版配置失败")?;
    if !status.success() {
        return Err("兼容组件启动失败，请重试".into());
    }
    serde_json::from_slice(&output).map_err(|_| "无法读取兼容组件的结果".to_string())
}
fn legacy_session(data: &Path) -> Option<Vec<u8>> {
    file(&data.join("account-session.bin"), 64 * 1024)
        .filter(|b| b.starts_with(b"v10") || b.starts_with(b"v11"))
}
fn prefs(store: &mut config::Store, legacy: &V) -> Result<usize, String> {
    let mut count = 0;
    let current = store.preferences();
    let mut fields = legacy.clone();
    if !fields.is_object() {
        return Ok(0);
    }
    let image = text(&fields["appearance"], "backgroundImage").to_owned();
    let allow_image =
        current.get("appearance").is_none() && store.extras.get("clientBackground").is_none();
    if fields["appearance"].is_object() {
        fields["appearance"]["backgroundImage"] = json!("");
    }
    for key in ["appearance", "sidebarCollapsed", "language"] {
        if current.get(key).is_none() && fields.get(key).is_some_and(|v| !v.is_null()) {
            let mut check = json!({"version":1});
            check[key] = fields[key].clone();
            if config::validate_client_preferences(&check).is_ok() {
                store.patch_preferences(&check)?;
                count += 1;
            }
        }
    }
    for key in ["tools", "inspector"] {
        let mode = &fields["toolModes"][key];
        if current["toolModes"].get(key).is_none()
            && matches!(mode.as_str(), Some("floating" | "docked" | "detached"))
        {
            let mut patch = json!({"toolModes":{}});
            patch["toolModes"][key] = mode.clone();
            store.patch_preferences(&patch)?;
            count += 1;
        }
    }
    if allow_image && image.starts_with("data:image/") {
        if let Some((_, raw)) = image.split_once(";base64,") {
            if let Ok(bytes) = STANDARD.decode(raw) {
                store
                    .request(
                        "POST",
                        "/api/client-background",
                        &json!({"migrate":"1"}),
                        &V::Null,
                        &bytes,
                        &V::Null,
                    )
                    .ok_or("导入背景失败")??;
                count += 1;
            }
        }
    }
    Ok(count)
}

fn migrate(h: &Hub) -> Result<String, String> {
    let initial = h.cloud.identity();
    let generation = h.generation.load(Ordering::Acquire);
    let old = legacy_session(&h.data).filter(|_| initial == "local");
    if initial == "local" && old.is_none() && h.data.join("account-session.bin").exists() {
        return Err("账号尚未验证，请先联网登录。".into());
    }
    let tmp = runtime(&h.data)?;
    let restored = old.is_some();
    let (user, expected) = if let Some(bytes) = old {
        let output = run(&tmp, &h.profile, &json!({"studio":STANDARD.encode(&bytes)}))?;
        let sealed = STANDARD
            .decode(text(&output, "studio"))
            .map_err(|_| "无法迁移旧账号，请重新登录")?;
        if sealed.is_empty() {
            return Err("旧版会话不可用。请登录原账号，再从软件设置恢复语音和外观。".into());
        }
        h.adopt_legacy_login(&bytes, &sealed)?
    } else {
        (initial, generation)
    };
    if user != h.cloud.identity() || expected != h.generation.load(Ordering::Acquire) {
        return Err("登录状态已变更，已保留现有配置，请重试。".into());
    }
    if user == "local" && h.data.join("account-session.bin").exists() {
        return Err("账号还在验证中。请联网登录后重试。".into());
    }
    let slots = h.voice.legacy_slots(&user);
    let mut job = slots.clone();
    job["preferences"] = json!(true);
    let output = run(&tmp, &h.profile, &job)?;
    let _op = lock(&h.cloud.gate);
    sync::write_guard(h, expected)?;
    if h.cloud.identity() != user {
        return Err("账号已变更，请重新尝试".into());
    }
    let count = if slots.as_object().is_some_and(|m| !m.is_empty()) {
        h.voice.adopt_legacy(h, &user, &slots, &output)?
    } else {
        0
    };
    let team = lock(&h.cloud.space)["active"] == true;
    let changed = if !team {
        let mut store = lock(&h.store);
        sync::write_guard(h, expected)?;
        let before = store.preferences();
        let result = prefs(&mut store, &output["preferences"]);
        if before != store.preferences() || result.as_ref().is_ok_and(|n| *n > 0) {
            h.refresh(&store)
        }
        result?
    } else {
        0
    };
    drop(_op);
    h.notify();
    let mut msg = if restored {
        "已恢复 Studio 登录。".to_string()
    } else {
        "已保留当前 Studio 登录状态。".to_string()
    };
    msg.push_str(&format!(
        "\n恢复了 {count} 个 BOT 的登录记录，补齐了 {changed} 项界面偏好。"
    ));
    if count < slots.as_object().map_or(0, |s| s.len()) {
        msg.push_str("\n部分 BOT 登录不可用，请在语音捕获页重新登录。");
    }
    if team {
        msg.push_str("\n当前为团队空间，未修改共享外观。");
    }
    if user == "local" {
        msg.push_str("\n当前为游客。要恢复个人配置，请登录原账号。");
    }
    Ok(msg)
}
pub fn offer(h: Arc<Hub>, auto: bool) -> Result<(), String> {
    let shown = h.data.join(STATE);
    if auto
        && (shown.exists()
            || (!h.profile.join("Local State").is_file() && legacy_session(&h.data).is_none()))
    {
        return Ok(());
    }
    if BUSY.swap(true, Ordering::AcqRel) {
        return Err("正在恢复旧版数据，请稍候。".into());
    }
    thread::spawn(move || {
        let _busy = Busy;
        if auto {
            for _ in 0..120 {
                if PAINTED.load(Ordering::Acquire) {
                    break;
                }
                thread::sleep(Duration::from_millis(250))
            }
            if !PAINTED.load(Ordering::Acquire) {
                return;
            }
            thread::sleep(Duration::from_secs(2));
        }
        if !h.profile.join("Local State").exists()
            && !h.profile.join("Local Storage/leveldb").exists()
        {
            dialog(
                "恢复旧版数据",
                "没有找到这台电脑上的旧版 Studio 数据。已保留当前配置。",
            );
            return;
        }
        let prompt=rfd::MessageDialog::new().set_title("恢复旧版登录和外观")
            .set_description("要从本机旧版 Fluent Studio 恢复账号、OOPZ 登录和外观吗？\n\n保留已经设置好的项目，只补缺失项。需要临时使用旧版兼容组件（约 151 MB），完成后移除。旧登录会向账号服务验证。\n\n选择“否”可稍后在「软件设置 → 配置包」中操作。")
            .set_buttons(rfd::MessageButtons::YesNo);
        let prompt = match DESKTOP_APP
            .get()
            .and_then(|app| app.get_webview_window("main"))
        {
            Some(w) => prompt.set_parent(&w),
            None => prompt,
        };
        let answer = prompt.show();
        if auto {
            let _ = save_json(&shown, &json!({"offered":true}));
        }
        if answer != rfd::MessageDialogResult::Yes {
            return;
        }
        RUNNING.store(true, Ordering::Release);
        h.notify();
        let msg = migrate(&h).unwrap_or_else(|e| format!("{e}\n可在「软件设置 → 配置包」中重试。"));
        RUNNING.store(false, Ordering::Release);
        h.notify();
        dialog("恢复旧版登录和外观", &msg);
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn home() -> Temp {
        let dir = env::temp_dir().join(format!("studio-upgrade-test-{}", Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        Temp(dir)
    }
    #[test]
    fn existing_values_win_and_import_is_repeatable() {
        let dir = home();
        let mut store = config::Store::open(&dir.0).unwrap();
        store.patch_preferences(&json!({"sidebarCollapsed":false,"toolModes":{"tools":"floating"},"language":"zh-CN","appearance":{"mode":"dark"}})).unwrap();
        store.set_extra("clientBackground", json!("")).unwrap();
        let previous = store.settings.clone();
        let legacy = json!({"sidebarCollapsed":true,"language":"en-US","toolModes":{"tools":"docked","inspector":"detached"},"appearance":{"theme":"christmas","mode":"light","backgroundImage":"data:image/png;base64,AA=="}});
        assert_eq!(prefs(&mut store, &legacy).unwrap(), 1);
        assert_eq!(prefs(&mut store, &legacy).unwrap(), 0);
        let store = config::Store::open(&dir.0).unwrap();
        let v = store.preferences();
        assert_eq!(v["sidebarCollapsed"], false);
        assert_eq!(v["language"], "zh-CN");
        assert_eq!(v["appearance"]["mode"], "dark");
        assert_eq!(v["toolModes"]["tools"], "floating");
        assert_eq!(v["toolModes"]["inspector"], "detached");
        assert_eq!(store.extras["clientBackground"], "");
        assert_eq!(store.settings, previous);
    }
    #[test]
    #[ignore = "needs the pinned Electron distribution"]
    fn windows_legacy_profile() {
        let dir = home();
        let tmp = runtime(&dir.0).unwrap();
        fs::write(
            tmp.0.join("fixture.cjs"),
            include_str!("legacy-fixture.cjs"),
        )
        .unwrap();
        let status = Command::new(tmp.0.join("electron.exe"))
            .arg(tmp.0.join("fixture.cjs"))
            .current_dir(&tmp.0)
            .creation_flags(0x08000000)
            .status()
            .unwrap();
        assert!(status.success(), "fixture exited with {status}");
        let profile = tmp.0.join("fixture");
        let job = read_json(&profile.join("test.json"));
        let original = STANDARD.decode(text(&job, "studio")).unwrap();
        fs::write(profile.join("account-session.bin"), &original).unwrap();
        assert_eq!(legacy_session(&profile), Some(original));
        let old = fs::read(profile.join("Local State")).unwrap();
        let first = run(&tmp, &profile, &json!({"studio":job["studio"]})).unwrap();
        assert!(first["studio"].is_string());
        let result = run(&tmp, &profile, &job).unwrap();
        assert_eq!(fs::read(profile.join("Local State")).unwrap(), old);
        assert!(!result.to_string().contains("fixture"));
        assert_eq!(result["preferences"]["appearance"]["mode"], "light");
        assert_eq!(result["preferences"]["sidebarCollapsed"], true);
        for (slot, field, expected) in [
            ("studio", "token", "fixture-2151"),
            ("A", "person_uid", "bot-a"),
            ("B", "person_uid", "bot-b"),
        ] {
            let b = STANDARD.decode(text(&result, slot)).unwrap();
            assert!(!b.is_empty(), "missing {slot}");
            let record: V =
                serde_json::from_slice(&native::protect("unprotect", &b).unwrap()).unwrap();
            assert_eq!(record[field], expected);
        }
        let resources = dir.0.join("resources");
        fs::create_dir_all(&resources).unwrap();
        save_json(
            &resources.join("config.json"),
            &json!({"apiUrl":"https://test.invalid"}),
        )
        .unwrap();
        let voice = dir.0.join("voice");
        fs::create_dir_all(&voice).unwrap();
        let name = voice.join(format!("{}.json", &cloud::hash("local")[..32]));
        let slots = json!({"version":1,"bots":[
            {"id":"A","account":{"uid":"bot-a"},"teamId":"team-1","channel":{"id":"fixture-room"},"session":job["A"]},
            {"id":"B","account":{"uid":"bot-b"},"session":result["B"]}]});
        save_json(&name, &slots).unwrap();
        let h = Hub::open(
            dir.0.clone(),
            resources,
            3299,
            std::sync::mpsc::channel().0,
            true,
        )
        .unwrap();
        assert_eq!(h.voice.legacy_slots("other"), json!({}));
        let plan = h.voice.legacy_slots("local");
        assert_eq!(plan, json!({"A":job["A"]}));
        let no_match = json!({"A":result["B"]});
        assert_eq!(
            h.voice.adopt_legacy(&h, "local", &plan, &no_match).unwrap(),
            0
        );
        assert_eq!(read_json(&name), slots);
        assert_eq!(
            h.voice.adopt_legacy(&h, "local", &plan, &result).unwrap(),
            1
        );
        let new = read_json(&name);
        assert_eq!(new["bots"][1], slots["bots"][1]);
        assert_eq!(new["bots"][0]["channel"], slots["bots"][0]["channel"]);
        assert_eq!(new["bots"][0]["teamId"], "team-1");
        assert_eq!(
            h.voice.adopt_legacy(&h, "local", &plan, &result).unwrap(),
            0
        );
        assert!(h.voice.snapshot()["bots"][0]["saved"] == true);
        assert!(h.voice.snapshot()["bots"][1]["saved"] == true);
        let mut store = config::Store::open(&dir.0).unwrap();
        assert_eq!(prefs(&mut store, &result["preferences"]).unwrap(), 2);
        assert_eq!(store.preferences()["appearance"]["mode"], "light");
    }
}
