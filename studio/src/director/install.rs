//! Native Steam discovery and transactional installation of the CS2 broadcast files.
use super::*;
use std::{
    io::{Read, Write},
    os::windows::{fs::MetadataExt, process::CommandExt},
    process::{Command, Stdio},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use uuid::Uuid;
use windows_sys::Win32::{
    Foundation::*,
    Storage::FileSystem::GetLogicalDrives,
    System::{Diagnostics::ToolHelp::*, Registry::*, Threading::*},
};

const CFG: &str = "gamestate_integration_fluent.cfg";
const SCRIPT: &str = "fluent_observer_hlae.mjs";
const REC: &str = "fluent_campath_recorder.cfg";
const VERSION: &str = "2.193.2";
const FIXED: &str =
    "-steam -insecure -worldwide -allow_third_party_software -condebug +exec fluent_broadcast.cfg";
const MAX: u64 = 4 * 1024 * 1024;
const GAME: &str = "game/csgo";
const CS2: &str = "game/bin/win64/cs2.exe";
type R<T> = Result<T, String>;
fn norm(p: &Path) -> String {
    let val = p.to_string_lossy().replace('/', "\\");
    if let Some(unc) = val.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{unc}");
    }
    val.trim_start_matches(r"\\?\").to_owned()
}
fn ident(p: &Path) -> String {
    hash(norm(p).to_lowercase())[..24].into()
}
fn real(p: &Path) -> R<PathBuf> {
    fs::canonicalize(p)
        .map(|p| PathBuf::from(norm(&p)))
        .map_err(err)
}
fn regular(p: &Path, dir: bool) -> R<fs::Metadata> {
    let m = fs::symlink_metadata(p).map_err(err)?;
    if m.file_attributes() & 0x400 != 0
        || dir != m.is_dir()
        || norm(&real(p)?).to_lowercase() != norm(p).to_lowercase()
    {
        return Err(format!(
            "路径不是安装目录内的普通文件或目录 {}",
            p.display()
        ));
    }
    Ok(m)
}
fn read(p: &Path) -> R<Option<Vec<u8>>> {
    match fs::symlink_metadata(p) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        _ => (),
    }
    if regular(p, false)?.len() > MAX {
        return Err("文件过大".into());
    }
    Ok(Some(fs::read(p).map_err(err)?))
}
fn game_root(p: &Path) -> Option<PathBuf> {
    p.ancestors()
        .take(6)
        .find(|p| {
            p.join(GAME).is_dir()
                && (p.join(CS2).is_file() || p.join(GAME).join("gameinfo.gi").is_file())
        })
        .and_then(|p| real(p).ok())
}
fn kv(v: &V, key: &str) -> V {
    v.as_object()
        .and_then(|m| m.iter().find(|(k, _)| k.eq_ignore_ascii_case(key)))
        .map(|(_, v)| v.clone())
        .unwrap_or_default()
}
// Valve KeyValues1 preserves unescaped Windows path separators and duplicate keys.
fn parse(bytes: &[u8]) -> R<V> {
    if bytes.len() as u64 > MAX {
        return Err("VDF 文件过大".into());
    }
    let text = std::str::from_utf8(bytes)
        .map_err(err)?
        .trim_start_matches('\u{feff}');
    let mut it = text.chars().peekable();
    let mut stack: Vec<(V, String)> = vec![];
    let (mut cur, mut key) = (json!({}), None::<String>);
    let mut count = 0;
    while let Some(c) = it.next() {
        if c.is_whitespace() {
            continue;
        }
        if c == '/' && it.peek() == Some(&'/') {
            while it.next().is_some_and(|c| c != '\n') {}
            continue;
        }
        if c == '/' && it.peek() == Some(&'*') {
            it.next();
            loop {
                let d = it.next().ok_or("VDF 注释未结束")?;
                if d == '*' && it.peek() == Some(&'/') {
                    it.next();
                    break;
                }
            }
            continue;
        }
        count += 1;
        if count > 200000 || stack.len() > 64 {
            return Err("VDF 过于复杂".into());
        }
        let (k, v) = match c {
            '{' => {
                stack.push((cur, key.take().ok_or("VDF 括号位置无效")?));
                cur = json!({});
                continue;
            }
            '}' => {
                if key.is_some() {
                    return Err("VDF 缺少值".into());
                }
                let (parent, k) = stack.pop().ok_or("VDF 括号位置无效")?;
                (k, std::mem::replace(&mut cur, parent))
            }
            _ => {
                let mut token = String::new();
                if c == '"' {
                    loop {
                        match it.next().ok_or("VDF 字符串未结束")? {
                            '"' => break,
                            '\\' if matches!(it.peek(), Some('\\' | '"')) => {
                                token.push(it.next().unwrap())
                            }
                            c => token.push(c),
                        }
                    }
                } else {
                    token.push(c);
                    while it
                        .peek()
                        .is_some_and(|c| !c.is_whitespace() && *c != '{' && *c != '}')
                    {
                        token.push(it.next().unwrap());
                    }
                }
                if let Some(k) = key.take() {
                    (k, V::String(token))
                } else {
                    key = Some(token);
                    continue;
                }
            }
        };
        if cur.get(&k).is_some() {
            if !cur[&k].is_array() {
                cur[&k] = json!([cur[&k]]);
            }
            cur[&k].as_array_mut().unwrap().push(v)
        } else {
            cur[&k] = v
        }
    }
    if key.is_some() || !stack.is_empty() {
        Err("VDF 缺少值或右括号".into())
    } else {
        Ok(cur)
    }
}
fn compatible(a: &[u8], b: &[u8]) -> bool {
    fn shape(b: &[u8]) -> Option<V> {
        let raw = parse(b).ok()?;
        let m = raw.as_object()?;
        if m.len() != 1 {
            return None;
        }
        let v = m.values().next()?;
        Some(json!([
            kv(v, "uri"),
            kv(&kv(v, "auth"), "token"),
            kv(v, "data")
        ]))
    }
    let (Some(a), Some(b)) = (shape(a), shape(b)) else {
        return false;
    };
    a[0] == b[0]
        && a[1] == b[1]
        && b[2]
            .as_object()
            .is_some_and(|m| m.iter().all(|(k, v)| kv(&a[2], k) == *v))
}
fn library_paths(v: &V, inside: bool, roots: &mut Vec<PathBuf>) {
    if let Some(list) = v.as_array() {
        for val in list {
            library_paths(val, inside, roots)
        }
    }
    if let Some(m) = v.as_object() {
        for (k, val) in m {
            if inside && (k.eq_ignore_ascii_case("path") || k.parse::<u32>().is_ok()) {
                if let Some(s) = val.as_str() {
                    add(roots, Path::new(s))
                }
            }
            library_paths(
                val,
                inside || k.eq_ignore_ascii_case("libraryfolders"),
                roots,
            )
        }
    }
}
fn add(v: &mut Vec<PathBuf>, p: &Path) {
    if v.len() < 160 && p.is_absolute() && !v.iter().any(|x| x == p) {
        v.push(p.to_owned())
    }
}
fn wide(t: &str) -> Vec<u16> {
    t.encode_utf16().chain([0]).collect()
}
fn steam_roots() -> Vec<PathBuf> {
    let mut roots = vec![];
    for (h, key) in [
        (HKEY_CURRENT_USER, r"Software\Valve\Steam"),
        (HKEY_LOCAL_MACHINE, r"SOFTWARE\Valve\Steam"),
        (HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Valve\Steam"),
    ] {
        for suffix in ["", r"\ActiveProcess"] {
            let k = wide(&format!("{key}{suffix}"));
            for name in [
                "SteamPath",
                "InstallPath",
                "SteamExe",
                "SteamClientDll",
                "SteamClientDll64",
            ] {
                let mut buf = [0u16; 4096];
                let mut len = 8192;
                if unsafe {
                    RegGetValueW(
                        h,
                        k.as_ptr(),
                        wide(name).as_ptr(),
                        RRF_RT_REG_SZ,
                        std::ptr::null_mut(),
                        buf.as_mut_ptr().cast(),
                        &mut len,
                    )
                } == 0
                {
                    let mut p = PathBuf::from(
                        String::from_utf16_lossy(&buf[..(len / 2).saturating_sub(1) as usize])
                            .trim_matches('"'),
                    );
                    if p.is_file() {
                        p.pop();
                    }
                    add(&mut roots, &p)
                }
            }
        }
    }
    if let Some(p) = std::env::var_os("FLUENT_STEAM_DIR") {
        add(&mut roots, Path::new(&p))
    }
    for key in ["ProgramFiles(x86)", "ProgramFiles", "ProgramW6432"] {
        if let Some(p) = std::env::var_os(key) {
            add(&mut roots, &PathBuf::from(p).join("Steam"))
        }
    }
    let drives = unsafe { GetLogicalDrives() };
    for i in 0..26u8 {
        if drives & (1 << i) != 0 {
            for folder in [
                "Steam",
                "SteamLibrary",
                "SteamGames",
                "Games/Steam",
                "Games/SteamLibrary",
                "Program Files/Steam",
                "Program Files (x86)/Steam",
            ] {
                let p = PathBuf::from(format!("{}:\\{}", (b'A' + i) as char, folder));
                if p.join("steamapps").is_dir() {
                    add(&mut roots, &p)
                }
            }
        }
    }
    roots
}
fn running() -> R<Vec<(String, PathBuf)>> {
    let mut result = vec![];
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return Err("无法读取进程列表".into());
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of_val(&entry) as u32;
        let mut more = Process32FirstW(snap, &mut entry);
        while more != 0 {
            let name = String::from_utf16_lossy(&entry.szExeFile)
                .trim_end_matches('\0')
                .to_lowercase();
            if name == "cs2.exe" || name == "steam.exe" {
                let proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, entry.th32ProcessID);
                let mut buf = [0u16; 4096];
                let mut size = buf.len() as u32;
                let mut p = PathBuf::new();
                if !proc.is_null() {
                    if QueryFullProcessImageNameW(proc, 0, buf.as_mut_ptr(), &mut size) != 0 {
                        p = PathBuf::from(String::from_utf16_lossy(&buf[..size as usize]));
                    }
                    CloseHandle(proc);
                }
                result.push((name, p))
            }
            more = Process32NextW(snap, &mut entry)
        }
        CloseHandle(snap);
    }
    Ok(result)
}
pub(super) fn discover(
    manual: &[PathBuf],
    issues: &mut Vec<String>,
) -> Vec<(PathBuf, &'static str)> {
    let mut libs = steam_roots();
    let mut games = vec![];
    if let Ok(ps) = running() {
        for (name, p) in ps {
            if name == "steam.exe" {
                if let Some(d) = p.parent() {
                    add(&mut libs, d)
                }
            } else if let Some(r) = game_root(&p) {
                games.push((r, "运行中的 CS2"))
            }
        }
    }
    for p in manual {
        if let Some(root) = game_root(p) {
            games.push((root, "手动选择"))
        } else if p.join("steamapps").is_dir() {
            add(&mut libs, p)
        } else {
            issues.push(format!("所选目录不是可验证的 CS2 安装目录 {}", p.display()))
        }
    }
    let mut i = 0;
    while i < libs.len() {
        let dir = libs[i].clone();
        i += 1;
        for f in ["steamapps/libraryfolders.vdf", "config/libraryfolders.vdf"] {
            if let Ok(Some(raw)) = read(&dir.join(f)) {
                match parse(&raw) {
                    Ok(v) => library_paths(&v, false, &mut libs),
                    Err(e) => issues.push(e),
                }
            }
        }
        let common = dir.join("steamapps/common");
        if let Ok(Some(raw)) = read(&dir.join("steamapps/appmanifest_730.acf")) {
            if let Ok(v) = parse(&raw) {
                let a = kv(&v, "appstate");
                let sub = kv(&a, "installdir");
                let folder = Path::new(s(&sub));
                if kv(&a, "appid") == "730"
                    && folder
                        .components()
                        .all(|c| matches!(c, std::path::Component::Normal(_)))
                {
                    if let Some(g) = game_root(&common.join(folder)) {
                        games.push((g, "Steam CS2 安装清单"))
                    }
                }
            }
        }
        if let Some(g) = game_root(&common.join("Counter-Strike Global Offensive")) {
            games.push((g, "Steam 库中的 CS2"))
        }
    }
    games
}
#[derive(Default)]
struct Selection {
    preferred: Option<PathBuf>,
    manual: Vec<PathBuf>,
    scan: V,
}
#[derive(Clone)]
pub struct Installer {
    data: PathBuf,
    assets: PathBuf,
    port: u16,
    token: String,
    pub(super) identity: String,
    pub(super) options: String,
    selection: Arc<Mutex<Selection>>,
}
struct Change {
    target: PathBuf,
    old: Option<Vec<u8>>,
    new: Vec<u8>,
}
impl Installer {
    pub(super) fn new(data: &Path, assets: &Path, port: u16) -> Self {
        let token = fs::read_to_string(data.join("gsi-token"))
            .unwrap_or_default()
            .trim()
            .to_owned();
        let options = normalize(&read_json(&data.join("hlae-launch-options.json"))["extraOptions"])
            .unwrap_or_default();
        Self {
            data: data.into(),
            assets: assets.into(),
            port,
            token,
            identity: "local".into(),
            options,
            selection: Default::default(),
        }
    }
    pub(super) fn observer_token(&self) -> String {
        hash(json!(["fluent-observer-hlae-v1", self.token, self.identity]).to_string())
    }
    pub(super) fn valid(&self) -> bool {
        (16..=256).contains(&self.token.len())
            && self
                .token
                .bytes()
                .all(|x| x.is_ascii_alphanumeric() || matches!(x, b'_' | b'-'))
            && self.port != 0
    }
    fn assets(&self, cfg: &Path) -> R<Vec<(&'static str, Vec<u8>)>> {
        if !self.valid() {
            return Err("无法取得本地 GSI 配置".into());
        }
        let port = self.port;
        let dir = self.assets.join("hlae");
        let script = fs::read_to_string(dir.join(SCRIPT)).map_err(err)?;
        if !script.contains("__FLUENT_OBSERVER_WS_URL__") {
            return Err("AI 导播脚本缺少本机连接配置".into());
        }
        let script = script.replace(
            "__FLUENT_OBSERVER_WS_URL__",
            &format!(
                "\"ws://127.0.0.1:{port}/observer-hlae?token={}\"",
                self.observer_token()
            ),
        );
        let ev = include_str!("events.mjs.in").replace(
            "__ENDPOINT__",
            &format!(
                "\"ws://127.0.0.1:{port}/broadcast-events?token={}\"",
                hash(format!("fluent-hlae-v1:{}", self.token))
            ),
        );
        let path = norm(cfg).replace('\\', "/");
        if path.chars().any(|c| c == '"' || c.is_control()) {
            return Err("CS2 路径无效".into());
        }
        let boot=format!("exec cinematic.cfg\r\nmirv_script_load \"{path}/fluent_events.mjs\"\r\nexec fluent_campath_recorder\r\nmirv_script_load \"{path}/{SCRIPT}\"\r\n");
        let cine = include_bytes!("cinematic.cfg");
        if hash(cine) != "8a345265545d00747088163612f0c07dc2d2364f90ed4ba1c7cb9a1a6f0f16c4" {
            return Err("无法校验 cinematic.cfg".into());
        }
        Ok(vec![
            (CFG, crate::gsi_config(port, &self.token).into_bytes()),
            ("cinematic.cfg", cine.to_vec()),
            ("fluent_events.mjs", ev.into_bytes()),
            (REC, fs::read(dir.join(REC)).map_err(err)?),
            (SCRIPT, script.into_bytes()),
            ("fluent_broadcast.cfg", boot.into_bytes()),
        ])
    }
    fn inspect(&self, root: &Path, sources: V) -> (V, Vec<Change>) {
        let cfg = root.join(GAME).join("cfg");
        let mut item = json!({"id":ident(root),"installDir":root,"cfgDir":cfg,"filePath":cfg.join(CFG),"files":[],"status":"unreadable","writable":false,"sources":sources});
        let mut changes = vec![];
        let inspect = (|| -> R<()> {
            regular(&root.join(GAME), true)?;
            if cfg.exists() {
                regular(&cfg, true)?;
            }
            let mut writable = true;
            for (name, new) in self.assets(&cfg)? {
                let target = cfg.join(name);
                let old = read(&target)?;
                let current = old
                    .as_ref()
                    .is_some_and(|b| *b == new || name == CFG && compatible(b, &new));
                let status = if current {
                    "installed"
                } else if old.is_some() {
                    "stale"
                } else {
                    "missing"
                };
                item["files"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!({"name":name,"status":status}));
                if !current {
                    if old.is_some() && fs::OpenOptions::new().write(true).open(&target).is_err() {
                        writable = false
                    }
                    changes.push(Change { target, old, new })
                }
            }
            item["status"] = json!(if changes.is_empty() {
                "installed"
            } else if !writable {
                "unreadable"
            } else if changes.len() == 6 && changes.iter().all(|c| c.old.is_none()) {
                "missing"
            } else {
                "stale"
            });
            item["writable"] = json!(writable);
            Ok(())
        })();
        if let Err(e) = inspect {
            item["reason"] = json!(e)
        }
        (item, changes)
    }
    fn scan(&self, sel: &mut Selection, directory: Option<PathBuf>, preferred: &str) -> V {
        if let Some(d) = &directory {
            add(&mut sel.manual, d)
        }
        let mut issues = vec![];
        let mut list: Vec<V> = vec![];
        let mut running = None;
        for (root, source) in discover(&sel.manual, &mut issues) {
            let id = ident(&root);
            if source == "运行中的 CS2" {
                running = Some(id.clone())
            }
            if let Some(item) = list.iter_mut().find(|c| c["id"] == id) {
                item["sources"].as_array_mut().unwrap().push(json!(source));
            } else {
                list.push(self.inspect(&root, json!([source])).0)
            }
        }
        list.sort_by_key(|v| (v["status"] != "installed", s(&v["installDir"]).to_owned()));
        if let Some(r) = list.iter().find(|v| {
            v["id"] == preferred
                || directory.as_ref().is_some_and(|d| {
                    game_root(d).is_some_and(|p| ident(&p) == v["id"])
                        || Path::new(s(&v["installDir"])).starts_with(d.join("steamapps/common"))
                })
        }) {
            sel.preferred = Some(s(&r["installDir"]).into())
        }
        let selected = if let Some(p) = &sel.preferred {
            let v = list.iter().find(|v| v["id"] == ident(p));
            if v.is_none() {
                issues.insert(0, format!("此前选择的 CS2 安装不可用 {}", p.display()))
            }
            v
        } else {
            list.iter()
                .find(|v| Some(s(&v["id"])) == running.as_deref())
                .or(list.first())
        };
        let status = selected.map(|x| s(&x["status"])).unwrap_or("not-found");
        issues.truncate(12);
        sel.scan = json!({"supported":true,"status":status,"candidates":list,"selectedId":selected.map(|x|&x["id"]),"promptRequired":status!="installed","issues":issues,"scannedAt":now()});
        sel.scan.clone()
    }
    fn install(&self, sel: &mut Selection, id: &str) -> R<V> {
        if sel.scan.is_null() {
            self.scan(sel, None, "");
        }
        let selected = arr(&sel.scan["candidates"])
            .iter()
            .find(|v| v["id"] == id)
            .ok_or("请重新扫描并选择 CS2 安装目录")?;
        let root = game_root(Path::new(s(&selected["installDir"])))
            .filter(|r| ident(r) == id)
            .ok_or("所选 CS2 安装已移动或不可用")?;
        let (item, changes) = self.inspect(&root, selected["sources"].clone());
        if item["writable"] != true {
            return Err(item["reason"]
                .as_str()
                .unwrap_or("当前用户没有配置目录的读写权限")
                .into());
        }
        let cfg = root.join(GAME).join("cfg");
        let backups = commit(&cfg, &changes)?;
        let scan = self.scan(sel, None, id);
        let candidate = arr(&scan["candidates"])
            .iter()
            .find(|v| v["id"] == id && v["status"] == "installed")
            .ok_or("CS2 配置未通过写入后的校验")?;
        Ok(
            json!({"installed":true,"changed":!changes.is_empty(),"candidate":candidate,"backupPath":backups.iter().find(|b|b["name"]==CFG).map(|b|&b["path"]),"backups":backups,"restartRequired":!changes.is_empty(),"scan":scan}),
        )
    }
    pub fn invoke(&self, action: &str, payload: &V) -> Option<R<V>> {
        if !matches!(
            action,
            "export-gsi" | "gsi-scan" | "gsi-select-directory" | "gsi-install" | "hlae"
        ) {
            return None;
        }
        Some((|| {
            if action == "export-gsi" {
                if !self.valid() {
                    return Err("无法取得本地 GSI 配置".into());
                }
                if let Some(p) = rfd::FileDialog::new()
                    .set_title("导出 CS2 GSI 配置")
                    .set_file_name(CFG)
                    .add_filter("CS2 Config", &["cfg"])
                    .save_file()
                {
                    fs::write(p, crate::gsi_config(self.port, &self.token)).map_err(err)?;
                    return Ok(json!({"saved":true}));
                }
                return Ok(json!({"canceled":true}));
            }
            let mut sel = self.selection.lock().map_err(err)?;
            match action {
                "gsi-scan" => Ok(self.scan(&mut sel, None, s(&payload["preferredId"]))),
                "gsi-select-directory" => match rfd::FileDialog::new()
                    .set_title("选择 CS2 游戏目录或 Steam 库")
                    .pick_folder()
                {
                    Some(p) => Ok(self.scan(&mut sel, Some(p), "")),
                    None => Ok(json!({"canceled":true})),
                },
                "gsi-install" => self.install(&mut sel, s(&payload["candidateId"])),
                "hlae" => self.hlae(&mut sel, payload),
                _ => unreachable!(),
            }
        })())
    }
}
fn exclusive(p: &Path, data: &[u8]) -> R<()> {
    let mut f = fs::File::create_new(p).map_err(err)?;
    if let Err(e) = f.write_all(data).and_then(|_| f.sync_all()) {
        drop(f);
        let _ = fs::remove_file(p);
        return Err(err(e));
    }
    Ok(())
}
fn commit(cfg: &Path, changes: &[Change]) -> R<Vec<V>> {
    if changes.is_empty() {
        return Ok(vec![]);
    }
    regular(cfg.parent().ok_or("cfg 目录错误")?, true)?;
    if !cfg.exists() {
        fs::create_dir(cfg).map_err(err)?;
    }
    let mut pending = vec![];
    let mut done = 0;
    let mut backups = vec![];
    let verify = |c: &Change| -> R<()> {
        regular(cfg, true)?;
        if read(&c.target)? != c.old {
            return Err("CS2 配置文件在安装期间已更改，请重新扫描".into());
        }
        Ok(())
    };
    let r = (|| {
        for c in changes {
            verify(c)?;
            if let Some(old) = &c.old {
                let name = c.target.file_name().unwrap().to_string_lossy();
                let path = cfg.join(format!("{name}.{}.{}.bak", now(), Uuid::new_v4()));
                exclusive(&path, old)?;
                backups.push(json!({"name":name,"path":path}))
            }
            let tmp = cfg.join(format!(".fluent-gsi-{}.tmp", Uuid::new_v4()));
            exclusive(&tmp, &c.new)?;
            pending.push(tmp)
        }
        for (c, tmp) in changes.iter().zip(&pending) {
            verify(c)?;
            fs::rename(tmp, &c.target).map_err(err)?;
            done += 1;
        }
        Ok(backups)
    })();
    if regular(cfg, true).is_ok() {
        if r.is_err() {
            for c in changes[..done].iter().rev() {
                if read(&c.target).ok().flatten().as_ref() != Some(&c.new) {
                    continue;
                }
                if let Some(b) = &c.old {
                    let tmp = cfg.join(format!(".fluent-restore-{}.tmp", Uuid::new_v4()));
                    if exclusive(&tmp, b).is_ok() {
                        let _ = fs::rename(tmp, &c.target);
                    }
                } else {
                    let _ = fs::remove_file(&c.target);
                }
            }
        }
        for p in pending.iter().skip(done) {
            let _ = fs::remove_file(p);
        }
    }
    r
}

pub fn normalize(v: &V) -> R<String> {
    let raw = v.as_str().ok_or("请输入单行 CS2 启动项")?;
    if raw.encode_utf16().count() > 1024 || raw.chars().any(|c| c.is_control() || c == ';') {
        return Err("请输入单行 CS2 启动项，最多 1024 个字符。".into());
    }
    let mut rest = raw.trim();
    let mut args = vec![];
    if rest.is_empty() {
        return Ok(String::new());
    }
    if !rest.starts_with(['+', '-'])
        || !rest
            .as_bytes()
            .get(1)
            .is_some_and(|c| c.is_ascii_alphabetic() || *c == b'_')
    {
        return Err("请使用 + 或 - 开头的启动项".into());
    }
    while !rest.is_empty() {
        let end = if let Some(t) = rest.strip_prefix('"') {
            t.find('"').ok_or("启动项引号未闭合")? + 2
        } else {
            rest.find(' ').unwrap_or(rest.len())
        };
        let (arg, next) = rest.split_at(end);
        if !next.is_empty() && !next.starts_with(' ')
            || arg.ends_with("\\\"")
            || !arg.starts_with('"') && arg.contains('"')
        {
            return Err("请用空格分隔启动项，并给包含空格的参数值加双引号。".into());
        }
        let key = arg
            .trim_matches('"')
            .split('=')
            .next()
            .unwrap_or_default()
            .to_lowercase();
        if matches!(
            key.as_str(),
            "-steam"
                | "-nosteam"
                | "-insecure"
                | "-secure"
                | "-trusted"
                | "-untrusted"
                | "-worldwide"
                | "-perfectworld"
                | "-allow_third_party_software"
                | "-game"
                | "-basedir"
                | "-usercon"
                | "+exec"
                | "+execifexists"
                | "+mirv_script_load"
        ) {
            return Err(format!("附加启动项不能覆盖固定参数 {key}。"));
        }
        args.push(arg);
        rest = next.trim_start_matches(' ')
    }
    Ok(args.join(" "))
}
fn verify_release(dir: &Path) -> R<()> {
    fn visit(
        root: &Path,
        d: &Path,
        entries: &mut Vec<(String, String)>,
        size: &mut u64,
        depth: u32,
    ) -> R<()> {
        if depth > 12 {
            return Err("HLAE 安装目录无效".into());
        }
        regular(d, true)?;
        for file in fs::read_dir(d).map_err(err)? {
            let file = file.map_err(err)?;
            let p = file.path();
            if file.file_type().map_err(err)?.is_dir() {
                visit(root, &p, entries, size, depth + 1)?;
                continue;
            }
            *size += regular(&p, false)?.len();
            if *size > 25084516 || entries.len() >= 211 {
                return Err("HLAE 安装包包含未知文件".into());
            }
            entries.push((
                p.strip_prefix(root)
                    .map_err(err)?
                    .to_string_lossy()
                    .replace('\\', "/"),
                hash(fs::read(p).map_err(err)?),
            ))
        }
        Ok(())
    }
    let mut entries = vec![];
    visit(dir, dir, &mut entries, &mut 0, 0)?;
    entries.sort();
    if hash(serde_json::to_vec(&entries).map_err(err)?)
        != "0d54286ec41f1e13edef7d266f8ce7573f5d2a3d91d18e6adf06f70af207db5b"
    {
        return Err("HLAE 安装文件校验失败".into());
    }
    Ok(())
}
fn fetch(url: &str, seconds: u64) -> R<Vec<u8>> {
    let mut bytes = vec![];
    reqwest::blocking::Client::builder()
        .https_only(true)
        .timeout(Duration::from_secs(seconds))
        .build()
        .map_err(err)?
        .get(url)
        .send()
        .map_err(err)?
        .error_for_status()
        .map_err(err)?
        .take(9137062)
        .read_to_end(&mut bytes)
        .map_err(err)?;
    if bytes.len() != 9137061
        || hash(&bytes) != "44eec643c4abbe2965b17a0b5e0a9afce5cb77f437b1907a5dd359c021e0dd86"
    {
        return Err("HLAE 安装包大小或校验不匹配".into());
    }
    Ok(bytes)
}
fn install_release(base: &Path, root: &Path) -> R<()> {
    let bytes = fetch(
        "https://fluentapi.shamirocloud.cn/v1/client/broadcast-assets/hlae",
        12,
    )
    .or_else(|_| {
        fetch(
            "https://github.com/advancedfx/advancedfx/releases/download/v2.193.2/hlae_2_193_2.zip",
            90,
        )
    })?;
    fs::create_dir_all(base).map_err(err)?;
    regular(base, true)?;
    let staging = base.join(format!(".install-{}", Uuid::new_v4()));
    let ready = staging.join("release");
    let previous = staging.join("previous");
    fs::create_dir(&staging).map_err(err)?;
    let mut keep = false;
    let result = (|| {
        fs::create_dir(&ready).map_err(err)?;
        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(err)?;
        for i in 0..zip.len() {
            let mut file = zip.by_index(i).map_err(err)?;
            if file.is_dir() {
                continue;
            }
            if file.is_symlink() || file.name().contains([':', '\\']) {
                return Err("HLAE ZIP 包含无效路径".into());
            }
            let p = ready.join(file.enclosed_name().ok_or("HLAE ZIP 包含无效路径")?);
            fs::create_dir_all(p.parent().unwrap()).map_err(err)?;
            let mut data = vec![];
            file.read_to_end(&mut data).map_err(err)?;
            exclusive(&p, &data)?
        }
        verify_release(&ready)?;
        let replace = root.exists();
        if replace {
            regular(root, true)?;
            fs::rename(root, &previous).map_err(err)?;
        }
        if let Err(e) = fs::rename(&ready, root) {
            keep = replace && fs::rename(&previous, root).is_err();
            return Err(err(e));
        }
        Ok(())
    })();
    if !keep {
        let _ = fs::remove_dir_all(&staging);
    }
    result
}
impl Installer {
    fn hlae(&self, sel: &mut Selection, payload: &V) -> R<V> {
        let base = self.data.join("hlae");
        let root = base.join(VERSION);
        let mut status = if !root.exists() {
            "missing"
        } else if verify_release(&root).is_ok() {
            "installed"
        } else {
            "repair"
        };
        let mut options = self.options.clone();
        let mut launched = false;
        match s(&payload["action"]) {
            "status" => (),
            "save-options" => options = normalize(&payload["extraOptions"])?,
            "install" => {
                if status != "installed" {
                    install_release(&base, &root)?;
                    status = "installed"
                }
            }
            "launch" => {
                if status != "installed" {
                    return Err("请先安装并校验 HLAE。".into());
                }
                let state = self.scan(sel, None, "");
                let candidate = arr(&state["candidates"])
                    .iter()
                    .find(|v| v["id"] == state["selectedId"] && v["status"] == "installed")
                    .ok_or("请先完成 CS2 GSI 与广播配置。")?;
                let exe = Path::new(s(&candidate["installDir"])).join(CS2);
                regular(&exe, false)?;
                if running()?.iter().any(|(name, _)| name == "cs2.exe") {
                    return Err("请先关闭正在运行的 CS2，再启动观战模式。".into());
                }
                let steam = steam_roots()
                    .into_iter()
                    .find(|p| p.join("steam.exe").is_file())
                    .ok_or("未找到 Steam 安装目录。")?;
                let mut child = Command::new(root.join("HLAE.exe"))
                    .creation_flags(0x08000000)
                    .current_dir(&root)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .env("SteamPath", steam)
                    .env("SteamClientLaunch", "1")
                    .env("SteamGameId", "730")
                    .env("SteamAppId", "730")
                    .env("SteamOverlayGameId", "730")
                    .args([
                        "-noConfig",
                        "-customLoader",
                        "-autoStart",
                        "-noGui",
                        "-hookDllPath",
                    ])
                    .arg(root.join("x64/AfxHookSource2.dll"))
                    .arg("-programPath")
                    .arg(exe)
                    .arg("-cmdLine")
                    .arg(format!("{FIXED} {options}").trim())
                    .spawn()
                    .map_err(err)?;
                let start = Instant::now();
                loop {
                    if let Some(exit) = child.try_wait().map_err(err)? {
                        if !exit.success() {
                            return Err("HLAE 未能启动 CS2。请确认 Steam 已启动并登录。".into());
                        }
                        launched = true;
                        break;
                    }
                    if start.elapsed() > Duration::from_secs(60) {
                        let _ = child.kill();
                        let _ = child.wait();
                        return Err("HLAE 启动超时".into());
                    }
                    std::thread::sleep(Duration::from_millis(50))
                }
            }
            _ => return Err("未知 HLAE 操作".into()),
        }
        let mut result = json!({"supported":true,"version":VERSION,"fixedOptions":FIXED,"installation":status,"extraOptions":options});
        if launched {
            result["launched"] = json!(true)
        }
        Ok(result)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn vdf() {
        let v = parse(
            br#"//comment
 "libraryfolders"{ "0" "C:\\Program Files\\Steam" "1" { path "D:\new\tools" } /* end */ }"#,
        )
        .unwrap();
        let mut roots = vec![];
        library_paths(&v, false, &mut roots);
        assert_eq!(
            roots,
            vec![
                PathBuf::from(r"C:\Program Files\Steam"),
                PathBuf::from(r"D:\new\tools")
            ]
        );
        assert!(parse(b"broken { foo ").is_err());
    }
    #[test]
    fn options() {
        assert_eq!(
            normalize(&json!(" -novid   -w 1920 +name \"a  b\" ")).unwrap(),
            "-novid -w 1920 +name \"a  b\""
        );
        for bad in [
            "-x -secure",
            "-x;echo foo",
            "-novid \"+exec\" x",
            "-x \"abc",
        ] {
            assert!(normalize(&json!(bad)).is_err())
        }
    }
    #[test]
    fn staged_files() {
        let root = std::env::current_dir()
            .unwrap()
            .join(format!("director-test-{}", Uuid::new_v4()));
        fs::create_dir_all(root.join(GAME)).unwrap();
        fs::write(root.join(GAME).join("gameinfo.gi"), "test").unwrap();
        fs::write(root.join("gsi-token"), "test-123456789_0123456789").unwrap();
        let ins = Installer::new(&root, &resources(), 3299);
        let (a, changes) = ins.inspect(&root, json!([]));
        assert_eq!(a["status"], "missing");
        assert_eq!(changes.len(), 6);
        let cfg = root.join(GAME).join("cfg");
        assert_eq!(commit(&cfg, &changes).unwrap().len(), 0);
        assert_eq!(ins.inspect(&root, json!([])).0["status"], "installed");
        fs::write(cfg.join(CFG), "previous").unwrap();
        let (a, changes) = ins.inspect(&root, json!([]));
        assert_eq!(a["status"], "stale");
        fs::write(cfg.join(CFG), "edited").unwrap();
        assert!(commit(&cfg, &changes).is_err());
        let backups = commit(&cfg, &ins.inspect(&root, json!([])).1).unwrap();
        assert_eq!(backups.len(), 1);
        assert_eq!(
            fs::read_to_string(s(&backups[0]["path"])).unwrap(),
            "edited"
        );
        fs::remove_dir_all(root).unwrap()
    }
}

impl Installer {
    pub fn chat_log(&self) -> Option<PathBuf> {
        let sel = self.selection.try_lock().ok()?;
        let candidate = arr(&sel.scan["candidates"])
            .iter()
            .find(|c| c["id"] == sel.scan["selectedId"])?;
        let p = Path::new(s(&candidate["installDir"]))
            .join(GAME)
            .join("console.log");
        if p.exists() && regular(&p, false).is_err() {
            return None;
        }
        Some(p)
    }
}
