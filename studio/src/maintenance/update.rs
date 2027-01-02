//! Signed native ZIP and installer transactions. Validate the native payload before swapping.
use super::*;
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    io::Read,
    os::windows::{fs::MetadataExt, process::CommandExt},
    process::Command,
};

const EXECUTABLE: &str = "Fluent Studio.exe";
const MAX_ZIP: u64 = 1024 * 1024 * 1024;
const HELPER: &str = "Studio Native Update.exe";
const KEY: &str = include_str!("../../assets-native/client/config.json");
type ResultOf<T = V> = Result<T, String>;
fn ensure(test: bool, message: &str) -> ResultOf<()> {
    if test {
        Ok(())
    } else {
        Err(message.into())
    }
}
fn item(dir: &Path, key: &str) -> PathBuf {
    dir.join(key)
}
fn timestamp(v: &V) -> i64 {
    v.as_i64()
        .or_else(|| {
            chrono::DateTime::parse_from_rfc3339(s(v))
                .ok()
                .map(|t| t.timestamp_millis())
        })
        .unwrap_or(0)
}
fn signed(raw: &V, api: &str, key: &str) -> ResultOf {
    let release = cloud::verify(key, raw)?;
    let ver = s(&release["version"]);
    ensure(
        version(ver).is_some()
            && release["channel"] == "lts"
            && release["platform"] == "win32"
            && release["arch"] == "x64",
        "更新版本或主端平台无效",
    )?;
    let url = url::Url::parse(s(&release["url"])).map_err(err)?;
    let query = |key: &str| {
        url.query_pairs()
            .find(|p| p.0 == key)
            .map(|p| p.1.into_owned())
    };
    ensure(
        url.scheme() == "https"
            && url.origin().ascii_serialization() == api
            && url.username().is_empty()
            && url.password().is_none()
            && url.fragment().is_none()
            && url.path() == "/v1/client/releases/download"
            && query("version").as_deref() == Some(ver)
            && query("channel").as_deref().unwrap_or("lts") == "lts",
        "更新下载地址无效",
    )?;
    let digest = s(&release["sha256"]);
    let published = timestamp(&release["publishedAt"]);
    ensure(
        digest.len() == 64
            && digest
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            && release["size"]
                .as_u64()
                .is_some_and(|v| (100..=MAX_ZIP).contains(&v))
            && published > 0
            && published <= now() + 300_000
            && release["notes"]
                .as_str()
                .is_some_and(|x| x.encode_utf16().count() <= 30000),
        "更新清单内容无效",
    )?;
    ensure(
        matches!(
            release["updatePolicy"].as_str().unwrap_or("optional"),
            "required" | "optional" | "silent"
        ),
        "无效的升级策略",
    )?;
    Ok(release)
}
fn native_release(envelope: &V) -> ResultOf {
    let config: V = serde_json::from_str(KEY).map_err(err)?;
    let release = signed(envelope, s(&config["apiUrl"]), s(&config["publicKey"]))?;
    ensure(
        (release["runtime"] == "rust-webview2" && release["packageFormat"] == "zip")
            || (release["packageFormat"] == "installer" && (release["runtime"].is_null() || release["runtime"] == "rust-webview2")),
        "更新包不适用于当前主端。",
    )?;
    ensure(
        version(s(&release["version"])) > version(VERSION),
        "无需安装旧版本",
    )?;
    Ok(release)
}
fn secure_path(root: &Path, name: &str) -> ResultOf<PathBuf> {
    ensure(
        !name.is_empty()
            && !name.contains(['\\', ':'])
            && !name.chars().any(char::is_control)
            && name.encode_utf16().count() <= 240,
        "更新包内的路径无效",
    )?;
    let lower = name.to_ascii_lowercase();
    ensure(
        name == EXECUTABLE || name.starts_with("resources/"),
        "更新包包含非主端文件",
    )?;
    for part in lower.split('/') {
        ensure(
            !part.is_empty()
                && part != "."
                && part != ".."
                && !part.ends_with([' ', '.'])
                && !part.contains(['<', '>', '"', '|', '?', '*']),
            "更新包路径无效",
        )?;
        let stem = part.split('.').next().unwrap_or_default();
        ensure(
            !matches!(
                stem,
                "nul"
                    | "con"
                    | "prn"
                    | "aux"
                    | "com1"
                    | "com2"
                    | "com3"
                    | "com4"
                    | "com5"
                    | "com6"
                    | "com7"
                    | "com8"
                    | "com9"
                    | "lpt1"
                    | "lpt2"
                    | "lpt3"
                    | "lpt4"
                    | "lpt5"
                    | "lpt6"
                    | "lpt7"
                    | "lpt8"
                    | "lpt9"
            ),
            "更新包含系统设备名",
        )?;
        ensure(
            !matches!(
                part,
                "node"
                    | "node.exe"
                    | "node.dll"
                    | "electron"
                    | "electron.exe"
                    | "electron.dll"
                    | "node_modules"
                    | "app.asar.unpacked"
                    | "app.asar"
            ) && !part.ends_with(".asar")
                && !part.ends_with(".node")
                && !part.ends_with(".cjs"),
            "更新包包含不兼容的运行时",
        )?;
    }
    Ok(root.join(name))
}
fn hash_file(path: &Path) -> ResultOf<String> {
    let mut h = Sha256::new();
    std::io::copy(&mut fs::File::open(path).map_err(err)?, &mut h).map_err(err)?;
    Ok(format!("{:x}", h.finalize()))
}
fn regular(path: &Path) -> bool {
    path.symlink_metadata()
        .is_ok_and(|m| m.file_attributes() & 0x400 == 0)
}
fn extract(path: &Path, release: &V, dest: &Path, cancel: &AtomicBool) -> ResultOf<()> {
    let mut file = fs::OpenOptions::new().read(true).open(path).map_err(err)?;
    let len = file.metadata().map_err(err)?.len();
    ensure(len <= MAX_ZIP && release["size"] == len, "更新包大小不符")?;
    let mut hash = Sha256::new();
    std::io::copy(&mut file, &mut hash).map_err(err)?;
    ensure(
        release["sha256"] == format!("{:x}", hash.finalize()),
        "更新包 SHA-256 校验失败",
    )?;
    // The outer signature and full digest were checked above. Never execute a downloaded stub.
    let installer = release["packageFormat"]=="installer";
    let file=if installer {
        use std::io::{Seek,SeekFrom};
        ensure(len>80,"安装包长度无效")?;
        file.seek(SeekFrom::End(-80)).map_err(err)?;
        let mut footer=[0u8;80];
        file.read_exact(&mut footer).map_err(err)?;
        let offset=u64::from_le_bytes(footer[32..40].try_into().unwrap());
        let size=u64::from_le_bytes(footer[40..48].try_into().unwrap());
        ensure(&footer[..22]==b"FLUENT_STUDIO_SETUP_V1" && offset>0 && size>100
            && offset.checked_add(size)==Some(len-80),"安装包尾部无效")?;
        file.seek(SeekFrom::Start(offset)).map_err(err)?;
        let inner=path.with_file_name("native-payload.zip");
        let mut out=fs::OpenOptions::new().create_new(true).read(true).write(true).open(&inner).map_err(err)?;
        ensure(std::io::copy(&mut file.take(size),&mut out).map_err(err)?==size,"内部包长度不符")?;
        out.rewind().map_err(err)?;
        let mut check=Sha256::new();
        std::io::copy(&mut out,&mut check).map_err(err)?;
        ensure(check.finalize()[..]==footer[48..],"内部包摘要不符")?;
        out
    } else {file};
    let mut zip = zip::ZipArchive::new(file).map_err(err)?;
    ensure(zip.len() <= 10000, "更新包条目过多")?;
    fs::create_dir(dest).map_err(err)?;
    let mut names = HashSet::new();
    let mut total = 0u64;
    for i in 0..zip.len() {
        ensure(!cancel.load(Ordering::Acquire), "更新已取消")?;
        let entry = zip.by_index(i).map_err(err)?;
        let name = entry.name();
        if entry.is_dir() {
            let directory = name.trim_end_matches('/');
            if directory != "resources" {
                secure_path(dest, directory)?;
            }
            continue;
        }
        ensure(
            entry.is_file()
                && entry
                    .unix_mode()
                    .is_none_or(|v| matches!(v & 0xf000, 0 | 0x8000))
                && names.insert(name.to_lowercase()),
            "更新包含链接或重复文件",
        )?;
        let path = if installer && matches!(name,"Uninstall Fluent Studio.exe"|".fluent-install-files.json"|".fluent-install-history.json"|"layout-file.ico"|"config-package.ico"|"fluentcampath.ico"|"resources/app.asar") {
            if name=="resources/app.asar" {ensure(entry.size()<16384,"兼容清单异常")?;}
            dest.join(name)
        } else {secure_path(dest, name)?};
        let size = entry.size();
        ensure(
            size <= MAX_ZIP && total + size <= 2 * MAX_ZIP,
            "更新解包超过容量限制",
        )?;
        total += size;
        fs::create_dir_all(path.parent().ok_or("更新路径为空")?).map_err(err)?;
        let mut output = fs::File::create_new(path).map_err(err)?;
        ensure(
            std::io::copy(&mut entry.take(size + 1), &mut output).map_err(err)? == size,
            "更新解包长度错误",
        )?;
    }
    for required in [
        EXECUTABLE,
        "resources/config.json",
        "resources/dist/index.html",
    ] {
        ensure(
            item(dest, required).is_file(),
            "原生更新包缺少主程序、配置或界面",
        )?;
    }
    let mut magic = [0u8; 2];
    fs::File::open(dest.join(EXECUTABLE))
        .map_err(err)?
        .read_exact(&mut magic)
        .map_err(err)?;
    ensure(magic == *b"MZ", "主程序格式无效")?;
    if installer {
        let identity=read_json(&dest.join("resources/studio-runtime.json"));
        ensure(identity["runtime"]=="rust-webview2" && identity["version"]==release["version"] &&
             dest.join("Uninstall Fluent Studio.exe").is_file() && dest.join(".fluent-install-files.json").is_file(),"安装程序不属于此版本的原生主端")?;
    }
    let config = read_json(&dest.join("resources/config.json"));
    let expected: V = serde_json::from_str(KEY).map_err(err)?;
    ensure(
        config["publicKey"] == expected["publicKey"]
            && config["apiUrl"] == expected["apiUrl"]
            && config["role"] == "main",
        "原生包签名身份或设备角色无效",
    )
}
fn read_response(r: reqwest::blocking::Response, limit: usize) -> ResultOf {
    ensure(
        r.status().is_success() && r.content_length().unwrap_or(0) <= limit as u64,
        "更新服务未返回有效信息",
    )?;
    let mut data = vec![];
    r.take(limit as u64 + 1)
        .read_to_end(&mut data)
        .map_err(err)?;
    ensure(data.len() <= limit, "清单过大")?;
    serde_json::from_slice(&data).map_err(err)
}
fn download_url(release: &V, api: &str) -> ResultOf<String> {
    let fallback = s(&release["url"]).to_owned();
    let res = cloud::client()?
        .get(format!(
            "{api}/v1/client/releases/download-link?version={}",
            s(&release["version"])
        ))
        .timeout(Duration::from_secs(15))
        .send()
        .map_err(err)?;
    if matches!(res.status().as_u16(), 404 | 405 | 501)
        || !res
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.contains("application/json"))
    {
        return Ok(fallback);
    }
    let descriptor = read_response(res, 16384)?;
    let url = url::Url::parse(s(&descriptor["url"])).map_err(err)?;
    let expires = timestamp(&descriptor["expiresAt"]);
    ensure(
        url.scheme() == "https"
            && url.host_str() == Some("cn-nb2.rains3.com")
            && url.username().is_empty()
            && url.password().is_none()
            && url.port().is_none()
            && url.fragment().is_none()
            && url.path()
                == format!(
                    "/fluentstudio/releases/lts/win32/x64/{}/{}.{}",
                    s(&release["version"]),
                    s(&release["sha256"]), if release["packageFormat"]=="installer" {"exe"} else {"zip"}
                )
            && descriptor["version"] == release["version"]
            && descriptor["size"] == release["size"]
            && descriptor["sha256"] == release["sha256"]
            && expires > now()
            && expires <= now() + 900000,
        "下载直连信息与签名清单不符",
    )?;
    Ok(url.to_string())
}
pub struct Updater {
    status: Mutex<V>,
    envelope: Mutex<V>,
    serial: Mutex<()>,
    cancel: AtomicBool,
    data: PathBuf,
}
impl Updater {
    pub fn new(data: &Path) -> Self {
        let mut status = json!({"phase":"idle","currentVersion":VERSION,"release":null,"downloadedBytes":0,"totalBytes":0,"progress":0,"error":"","canCancel":false,"deferred":false,"recoveryError":false});
        let rollback = data.join("native-rollback.json");
        if rollback.is_file() {
            status["phase"] = json!("error");
            status["recoveryError"] = json!(true);
            status["error"] = read_json(&rollback)["error"].clone();
        }
        Self {
            status: Mutex::new(status),
            envelope: Mutex::new(V::Null),
            serial: Mutex::new(()),
            cancel: AtomicBool::new(false),
            data: data.to_owned(),
        }
    }
    pub fn state(&self) -> V {
        lock(&self.status).clone()
    }
    fn patch(&self, h: &Hub, v: V) {
        lock(&self.status)
            .as_object_mut()
            .unwrap()
            .extend(v.as_object().unwrap().clone());
        h.notify()
    }
    fn check(&self, h: &Hub) -> ResultOf<()> {
        self.patch(
            h,
            json!({"phase":"checking","error":"","recoveryError":false,"release":null}),
        );
        *lock(&self.envelope) = V::Null;
        let r = cloud::client()?
            .get(format!(
                "{}/v1/client/releases/latest?platform=win32&arch=x64&channel=lts",
                h.cloud.api
            ))
            .timeout(Duration::from_secs(15))
            .send()
            .map_err(err)?;
        let release = if r.status().as_u16() == 204 {
            None
        } else {
            let envelope = read_response(r, 65536)?;
            let payload = signed(&envelope, &h.cloud.api, &h.cloud.public_key)?;
            if version(s(&payload["version"])) <= version(VERSION) {
                None
            } else {
                let native = native_release(&envelope)?;
                *lock(&self.envelope) = envelope;
                Some(
                    json!({"version":native["version"],"notes":native["notes"],"publishedAt":native["publishedAt"],"size":native["size"],"updatePolicy":"optional"}),
                )
            }
        };
        self.patch(h,json!({"phase":if release.is_some(){"available"}else{"current"},"release":release,"deferred":false}));
        let _ = fs::remove_file(self.data.join("native-rollback.json"));
        Ok(())
    }
    fn safe_to_quit(h: &Hub) -> ResultOf<()> {
        ensure(!h.voice.busy(), "请先断开语音 BOT，再更新客户端")?;
        let replay = h.replay.invoke(h, &json!({"action":"status"}))?;
        let l = lock(&h.live);
        ensure(
            (l.demo || l.last == 0 || now() - l.last >= 30000)
                && !h.maintenance.active()
                && replay["recording"] != true
                && replay["playing"] != true
                && s(&replay["busy"]).is_empty(),
            "请先停止直播、回放和性能诊断，再手动更新",
        )
    }
    fn install(&self, h: &Hub) -> ResultOf<()> {
        Self::safe_to_quit(h)?;
        let envelope = lock(&self.envelope).clone();
        ensure(envelope.is_object(), "请先检查原生版本更新")?;
        let release = native_release(&envelope)?;
        let exe = env::current_exe().map_err(err)?;
        let root = exe.parent().ok_or("安装目录无效")?;
        ensure(
            exe.file_name().is_some_and(|n| n == EXECUTABLE)
                && regular(root)
                && regular(&root.join("resources")),
            "请从主端安装目录执行更新",
        )?;
        let transaction = root.join(format!(".fluent-upgrade-{}", Uuid::new_v4()));
        fs::create_dir(&transaction).map_err(err)?;
        let result = (|| {
            let total = release["size"].as_u64().unwrap();
            self.patch(h,json!({"phase":"downloading","canCancel":true,"downloadedBytes":0,"progress":0,"totalBytes":total,"error":""}));
            let url = download_url(&release, &h.cloud.api)?;
            let mut r = cloud::client()?
                .get(url)
                .header("Accept-Encoding", "identity")
                .timeout(Duration::from_secs(900))
                .send()
                .map_err(|e| e.without_url().to_string())?;
            ensure(
                r.status().is_success() && r.content_length().is_none_or(|n| n == total),
                "更新下载大小或状态不符",
            )?;
            let mut output = fs::File::create_new(transaction.join("package.zip")).map_err(err)?;
            let mut buf = vec![0u8; 128 * 1024];
            let mut written = 0u64;
            let mut last = Instant::now();
            loop {
                ensure(!self.cancel.load(Ordering::Acquire), "更新已取消")?;
                let read = r.read(&mut buf).map_err(err)?;
                if read == 0 {
                    break;
                }
                written += read as u64;
                ensure(written <= total, "更新包过大")?;
                output.write_all(&buf[..read]).map_err(err)?;
                if last.elapsed().as_millis() >= 250 {
                    self.patch(
                        h,
                        json!({"progress":written as f64/total as f64,"downloadedBytes":written}),
                    );
                    last = Instant::now();
                }
            }
            output.sync_all().map_err(err)?;
            drop(output);
            ensure(written == total, "下载不完整")?;
            self.patch(
                h,
                json!({"phase":"verifying","progress":1,"downloadedBytes":written}),
            );
            ensure(
                hash_file(&transaction.join("package.zip"))? == release["sha256"],
                "更新包校验失败",
            )?;
            ensure(!self.cancel.load(Ordering::Acquire), "更新已取消")?;
            Self::safe_to_quit(h)?;
            save_json(&transaction.join("plan.json"), &envelope)?;
            fs::copy(&exe, transaction.join(HELPER)).map_err(err)?;
            self.patch(h, json!({"phase":"installing","canCancel":false}));
            Command::new(transaction.join(HELPER))
                .arg("--studio-update")
                .arg(std::process::id().to_string())
                .current_dir(&transaction)
                .env("FLUENT_INSTANCE_DIR", &h.profile)
                .creation_flags(0x08000000)
                .spawn()
                .map_err(err)?;
            post(&h.commands, json!({"op":"exit","code":0}));
            Ok(())
        })();
        if result.is_err() && regular(&transaction) {
            let _ = fs::remove_dir_all(transaction);
        }
        result
    }
    pub fn invoke(&self, h: &Hub, action: &str) -> Reply {
        if action == "updater-state" {
            return Ok(self.state());
        }
        if action == "updater-cancel" {
            if self.state()["canCancel"] == true {
                self.cancel.store(true, Ordering::Release)
            }
            return Ok(self.state());
        }
        let Ok(_guard) = self.serial.try_lock() else {
            return Ok(self.state());
        };
        self.cancel.store(false, Ordering::Release);
        let result = if !cloud::background() {
            Err("后台网络已禁用。".to_string())
        } else {
            match action {
                "updater-check" => self.check(h),
                "updater-install" => self.install(h),
                _ => return Err("更新操作无效".into()),
            }
        };
        if let Err(e) = result {
            if self.cancel.load(Ordering::Acquire) {
                self.patch(
                    h,
                    json!({"phase":"available","canCancel":false,"error":"","progress":0}),
                )
            } else {
                self.patch(h, json!({"phase":"error","error":e,"canCancel":false}))
            }
        }
        Ok(self.state())
    }
}
fn folder(exe: &Path) -> Option<(&Path, &str)> {
    let tx = exe.parent()?;
    let id = tx.file_name()?.to_str()?.strip_prefix(".fluent-upgrade-")?;
    Uuid::parse_str(id).ok()?;
    Some((tx, id))
}
pub fn ack_path() -> Option<PathBuf> {
    let id = env::args().skip_while(|x| x != "--studio-updated").nth(1)?;
    if Uuid::parse_str(&id).ok()?.to_string() != id {
        return None;
    }
    let tx = env::current_exe()
        .ok()?
        .parent()?
        .join(format!(".fluent-upgrade-{id}"));
    if !regular(&tx) || !tx.join("plan.json").is_file() {
        return None;
    }
    Some(tx.join("ready.json"))
}
// Clients through 2.14.7 launch the replacement from a sibling transaction.
fn acknowledge_legacy(profile: &Path) -> Option<()> {
    let args:Vec<_>=env::args().collect();
    let arg=|name:&str| args.iter().position(|v|v==name).and_then(|i|args.get(i+1));
    let plan=Path::new(arg("--fluent-update-plan")?);
    let token=arg("--fluent-update-token")?;
    let tx=plan.parent()?;
    let exe=env::current_exe().ok()?;
    let app=exe.parent()?;
    let hex=|v:&str,len|v.len()==len && v.bytes().all(|b|b.is_ascii_hexdigit()&&!b.is_ascii_uppercase());
    if !hex(token,64) || plan.file_name()? != "plan.json"
        || !hex(tx.file_name()?.to_str()?.strip_prefix(".fluent-update-")?,32)
        || !regular(tx) || !regular(plan) || tx.parent()?.canonicalize().ok()? != app.parent()?.canonicalize().ok()? {return None}
    let v=read_json(plan);
    let matches_dir=|k:&str,d:&Path|Path::new(s(&v[k])).canonicalize().is_ok_and(|p|d.canonicalize().is_ok_and(|b|p==b));
    if v["token"]!=token.as_str() || v["version"]!=VERSION || !matches_dir("appDir",app)
        || !matches_dir("transactionDir",tx) || !matches_dir("userDataDir",&profile.join("data")) {return None}
    let mut f=fs::File::create_new(tx.join("health.json")).ok()?;
    serde_json::to_writer(&mut f,&json!({"version":VERSION,"pid":std::process::id(),"token":token})).ok()?;
    Some(())
}
pub fn acknowledge(profile:&Path) {
    acknowledge_legacy(profile);
    if let Some(path) = ack_path() {
        let _ = save_json(&path, &json!({"version":VERSION,"pid":std::process::id()}));
    }
}
fn exchange(root: &Path, tx: &Path, run: impl FnOnce() -> ResultOf<()>) -> ResultOf<()> {
    let backup = tx.join("previous");
    fs::create_dir(&backup).map_err(err)?;
    let staged = tx.join("new");
    let mut moves = vec![];
    let result = (|| {
        let mut files=vec![EXECUTABLE,"resources"];
        for name in ["Uninstall Fluent Studio.exe",".fluent-install-files.json",".fluent-install-history.json","layout-file.ico","config-package.ico","fluentcampath.ico"] {
            if staged.join(name).is_file() {files.push(name)}
        }
        for (from, to) in [(root, backup.as_path()), (staged.as_path(), root)] {
            for &name in &files {
                if from==root && name!=EXECUTABLE && name!="resources" && !root.join(name).try_exists().map_err(err)? { continue; }
                let a = from.join(name);
                let b = to.join(name);
                ensure(regular(&a) && !b.try_exists().map_err(err)?, "安装目录冲突")?;
                fs::rename(&a, &b).map_err(err)?;
                moves.push((a, b));
            }
        }
        run()
    })();
    if let Err(error) = result {
        for (a, b) in moves.iter().rev() {
            if let Err(e) = fs::rename(b, a) {
                return Err(format!("回滚未完成，备份位置 {}。{e}", backup.display()));
            }
        }
        return Err(error);
    }
    Ok(())
}
pub fn run_helper() -> ResultOf<()> {
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE},
    };
    let exe = env::current_exe().map_err(err)?;
    let (tx, id) = folder(&exe).ok_or("更新事务目录无效")?;
    let root = tx.parent().ok_or("安装路径无效")?;
    ensure(
        exe.file_name().is_some_and(|x| x == HELPER)
            && regular(tx)
            && regular(root)
            && hash_file(&exe)? == hash_file(&root.join(EXECUTABLE))?,
        "更新进程无效",
    )?;
    let pid = env::args()
        .nth(2)
        .ok_or("缺少主进程标识")?
        .parse::<u32>()
        .map_err(err)?;
    unsafe {
        let handle = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
        if !handle.is_null() {
            let status = WaitForSingleObject(handle, 30000);
            CloseHandle(handle);
            ensure(status == 0, "等待主端退出超时")?;
        }
    }
    let launch = || {
        let mut p = Command::new(root.join(EXECUTABLE));
        p.current_dir(root);
        p
    };
    let result = (|| {
        let release = native_release(&read_json(&tx.join("plan.json")))?;
        extract(
            &tx.join("package.zip"),
            &release,
            &tx.join("new"),
            &AtomicBool::new(false),
        )?;
        exchange(root, tx, || {
            let mut child = launch()
                .args(["--studio-updated", id])
                .spawn()
                .map_err(err)?;
            let deadline = Instant::now() + Duration::from_secs(50);
            while Instant::now() < deadline {
                ensure(child.try_wait().map_err(err)?.is_none(), "新版本启动失败")?;
                let ack = read_json(&tx.join("ready.json"));
                if ack["version"] == release["version"] && ack["pid"] == child.id() {
                    return Ok(());
                }
                thread::sleep(Duration::from_millis(200))
            }
            let _ = child.kill();
            let _ = child.wait();
            Err("新版本未就绪，已触发回滚。".into())
        })
    })();
    if let Err(e) = &result {
        if let Some(profile) = env::var_os("FLUENT_INSTANCE_DIR") {
            let _ = save_json(
                &PathBuf::from(profile).join("data/native-rollback.json"),
                &json!({"error":e}),
            );
        }
        if hash_file(&exe)? == hash_file(&root.join(EXECUTABLE))? {
            let _ = launch().spawn();
        }
    } else {
        let _ = fs::remove_file(tx.join("package.zip"));
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{
        pkcs8::{spki::der::pem::LineEnding, EncodePublicKey},
        Signer, SigningKey,
    };
    #[test]
    fn signature_and_artifact_constraints() {
        let key = SigningKey::from_bytes(&[42; 32]);
        let public = key
            .verifying_key()
            .to_public_key_pem(LineEnding::LF)
            .unwrap();
        let api = "https://update.invalid";
        let mut v = json!({"payload":{"version":"99.1.2","platform":"win32","arch":"x64","channel":"lts","notes":"local","runtime":"rust-webview2","packageFormat":"zip","size":9999,"sha256":"a".repeat(64),"publishedAt":now(),"url":format!("{api}/v1/client/releases/download?version=99.1.2")}});
        v["signature"] = json!(STANDARD.encode(
            key.sign(&serde_json::to_vec(&v["payload"]).unwrap())
                .to_bytes()
        ));
        assert!(signed(&v, api, &public).is_ok());
        assert!(signed(&v, "https://other.invalid", &public).is_err());
        v["payload"]["notes"] = json!("modified");
        assert!(signed(&v, api, &public).is_err());
        for bad in [
            "../other",
            "resources/node.exe",
            "resources/app.asar",
            "resources/Electron.exe",
            "resources/dir/../x",
            "resources/CON",
            "resources/node_modules/example.js",
        ] {
            assert!(secure_path(Path::new("."), bad).is_err(), "{bad}")
        }
    }
    #[test]
    fn failed_candidate_restores_previous_executable_and_resources() {
        let dir = env::current_dir()
            .unwrap()
            .join("target")
            .join(format!("update-test-{}", Uuid::new_v4()));
        let tx = dir.join(".fluent-upgrade-fixture");
        for (root, tag) in [(&dir, b"old"), (&tx.join("new"), b"new")] {
            fs::create_dir_all(root.join("resources")).unwrap();
            fs::write(root.join(EXECUTABLE), tag).unwrap();
            fs::write(root.join("resources/check"), tag).unwrap();
        }
        let result = exchange(&dir, &tx, || {
            assert_eq!(fs::read(dir.join(EXECUTABLE)).unwrap(), b"new");
            Err("timeout".into())
        });
        assert!(result.is_err());
        assert_eq!(fs::read(dir.join(EXECUTABLE)).unwrap(), b"old");
        assert_eq!(fs::read(dir.join("resources/check")).unwrap(), b"old");
        if dir
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("update-test-")
        {
            let _ = fs::remove_dir_all(dir);
        }
    }
}
