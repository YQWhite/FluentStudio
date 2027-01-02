use super::*;
use cloud::{client, hash, simple};
use config::Store;
use regex::Regex;
use sha2::{Digest, Sha256};
use std::os::windows::fs::MetadataExt;
use std::sync::LazyLock;
use std::{
    collections::{BTreeMap, HashSet},
    io::Read,
};

fn safe(name: &str) -> bool {
    static COMPONENT: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^[A-Za-z0-9][A-Za-z0-9._ -]{0,127}$").unwrap());
    static RESERVED: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^(con|prn|aux|nul|com[1-9]|lpt[1-9]|credentials?|account|auth|session|gsi-token|cache)(\.|$)").unwrap()
    });
    if name == "settings.json" {
        return true;
    }
    let Some(path) = name.strip_prefix("uploads/") else {
        return false;
    };
    let ext = path
        .rsplit('.')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    name.len() <= 240
        && path.split('/').count() <= 5
        && "png jpg jpeg webp gif avif bmp svg ico ttf otf woff woff2 wav mp3 ogg flac m4a"
            .split_whitespace()
            .any(|e| e == ext)
        && path
            .split('/')
            .all(|s| COMPONENT.is_match(s) && !RESERVED.is_match(s) && !s.ends_with(['.', ' ']))
}
struct Stage(PathBuf);
impl Stage {
    fn new(data: &Path) -> Result<Self, String> {
        let p = data.join(format!("staging-{}", Uuid::new_v4()));
        fs::create_dir(&p).map_err(err)?;
        Ok(Self(p))
    }
}
impl Drop for Stage {
    fn drop(&mut self) {
        if self
            .0
            .file_name()
            .is_some_and(|n| n.to_string_lossy().starts_with("staging-"))
            && config::inspect_upload_dir(&self.0).is_ok()
        {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}
fn scan(
    base: &Path,
    relative: &str,
    files: &mut BTreeMap<String, V>,
    copy: Option<&Path>,
) -> Result<(), String> {
    let dir = base.join(relative);
    if !dir.exists() {
        return Ok(());
    }
    if config::inspect_upload_dir(&dir).is_err() {
        return Err("素材目录不能是符号链接".into());
    }
    for entry in fs::read_dir(&dir).map_err(err)? {
        let item = entry.map_err(err)?;
        let ty = item.file_type().map_err(err)?;
        if ty.is_symlink() || config::inspect_upload_dir(&item.path()).is_err() {
            return Err("素材不能是符号链接".into());
        }
        let name = format!("{relative}/{}", item.file_name().to_string_lossy());
        if ty.is_dir() {
            if name.split('/').count() <= 5 {
                scan(base, &name, files, copy)?
            }
            continue;
        }
        if !ty.is_file() || !safe(&name) {
            continue;
        }
        if files.len() >= 1000 {
            return Err("素材数量超过限制".into());
        }
        let meta = item.metadata().map_err(err)?;
        if meta.len() == 0 {
            return Err("素材文件为空".into());
        }
        let digest = asset_hash(&item.path(), &meta)?;

        if let Some(copy) = copy {
            let p = copy.join(&name);
            fs::create_dir_all(p.parent().unwrap()).map_err(err)?;
            fs::copy(item.path(), p).map_err(err)?;
        }
        files.insert(
            name.clone(),
            json!({"path":name,"size":meta.len(),"sha256":digest}),
        );
    }
    Ok(())
}
struct Local {
    settings: Vec<u8>,
    files: BTreeMap<String, V>,
    fingerprint: String,
}
fn local(s: &Store, data: &Path, shared:Option<&V>) -> Result<Local, String> {
    let mut settings = s.portable_snapshot();
    if let Some(shared)=shared {
        if !settings["configurationExtras"].is_object(){settings["configurationExtras"]=json!({"version":1});}
        if settings["configurationExtras"].is_object(){settings["configurationExtras"]["sharedConfiguration"]=shared.clone();}
    }
    settings.sort_all_objects();
    let mut bytes = serde_json::to_vec(&settings).map_err(err)?;
    bytes.push(b'\n');
    if bytes.len() > 16 * 1024 * 1024 {
        return Err("云同步设置超过 16 MiB".into());
    }
    let mut files = BTreeMap::new();
    files.insert(
        "settings.json".into(),
        json!({"path":"settings.json","size":bytes.len(),"sha256":hash(&bytes)}),
    );
    scan(data, "uploads", &mut files, None)?;
    let fingerprint = hash(serde_json::to_vec(&files.values().collect::<Vec<_>>()).map_err(err)?);
    Ok(Local {
        settings: bytes,
        files,
        fingerprint,
    })
}
fn direct(
    verb: reqwest::Method,
    item: &V,
    owner: &str,
    file: &V,
) -> Result<reqwest::blocking::RequestBuilder, String> {
    let url = url::Url::parse(text(item, "url")).map_err(err)?;
    let prefix = format!(
        "/fluentstudio/{owner}/config-sync/v1/assets/{}/",
        text(file, "sha256")
    );
    if url.origin().ascii_serialization() != "https://cn-nb2.rains3.com"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || url
            .path()
            .strip_prefix(&prefix)
            .is_none_or(|s| s.is_empty() || s.contains('/'))
    {
        return Err("云同步地址未指向当前账号的可信存储".into());
    }
    let mut r = client()?
        .request(verb, url)
        .timeout(Duration::from_secs(120));
    if let Some(headers) = item["headers"].as_object() {
        for (k, v) in headers {
            if !matches!(
                k.to_lowercase().as_str(),
                "content-type" | "content-length" | "x-amz-meta-sha256" | "x-amz-checksum-sha256"
            ) {
                return Err("无效的存储请求头".into());
            }
            let header = v.as_str().ok_or("存储请求头无效")?;
            if header.contains(['\r', '\n'])
                || k.eq_ignore_ascii_case("content-length")
                    && header.parse::<u64>().ok() != file["size"].as_u64()
            {
                return Err("存储请求头无效".into());
            }
            r = r.header(k, header)
        }
    }
    Ok(r)
}
fn valid(bytes: &[u8], file: &V) -> bool {
    file["size"] == bytes.len() && file["sha256"] == hash(bytes)
}

// A durable marker is the sole authority for who owns settings.json and uploads/.
// Account identifiers are matched case-sensitively, including on Windows.
const MARKER: &str = "local-work-copy.json";
const GUEST: &str = "local";
static CANCELLED: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
type R<T = V> = Result<T, String>;
fn check_id(id: &str) -> R<()> {
    if !simple(id)
        || id.len() > 100
        || matches!(id, "__proto__" | "prototype" | "constructor")
        || matches!(
            id.to_ascii_lowercase().as_str(),
            "con"
                | "prn"
                | "aux"
                | "nul"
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
        )
    {
        return Err("本地工作副本归属无效".into());
    }
    Ok(())
}
fn marker(data: &Path) -> R {
    let path = data.join(MARKER);
    if !path.try_exists().map_err(err)? {
        return Ok(
            json!({"schemaVersion":1,"userId":null,"workspaceId":null,"generation":0,"known":false,"quarantines":[]}),
        );
    }
    config::inspect_upload_dir(&path)?;
    let m = read_json(&path);
    if m["schemaVersion"] != 1 || !m["quarantines"].is_array() || !m["known"].is_boolean() {
        return Err("本地归属记录损坏，已禁止覆盖或同步配置".into());
    }
    if let Some(id) = m["userId"].as_str() {
        check_id(id)?
    }
    if let Some(id) = m["workspaceId"].as_str() {
        check_id(id)?
    }
    Ok(m)
}
fn user_of(v: &V) -> &str {
    v["userId"].as_str().unwrap_or(GUEST)
}
fn owned(m: &V, user: &str, space: &str) -> bool {
    m["known"] == true && user_of(m) == user && text(m, "workspaceId") == space
}
fn ensure_child(base: &Path, child: &Path) -> R<()> {
    let mut here = base.to_path_buf();
    for part in child.strip_prefix(base).map_err(err)?.components() {
        let std::path::Component::Normal(item) = part else {
            return Err("无效的工作副本路径".into());
        };
        here.push(item);
        match fs::symlink_metadata(&here) {
            Ok(_) => config::inspect_upload_dir(&here)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
            Err(e) => return Err(err(e)),
        }
    }
    Ok(())
}
fn check_tree(source: &Path, dest: Option<&Path>, depth: u8) -> R<()> {
    if depth > 48 {
        return Err("本地素材目录过深".into());
    }
    config::inspect_upload_dir(source)?;
    if let Some(dest) = dest {
        fs::create_dir_all(dest).map_err(err)?;
    }
    for entry in fs::read_dir(source).map_err(err)? {
        let entry = entry.map_err(err)?;
        let path = entry.path();
        config::inspect_upload_dir(&path)?;
        let target = dest.map(|d| d.join(entry.file_name()));
        if path.is_dir() {
            check_tree(&path, target.as_deref(), depth + 1)?
        } else if let Some(target) = target {
            fs::copy(&path, target).map_err(err)?;
        }
    }
    Ok(())
}
fn root_for(data: &Path, user: &str, space: &str) -> R<PathBuf> {
    check_id(user)?;
    if !space.is_empty() {
        check_id(space)?
    }
    let name = if space.is_empty() {
        "personal".into()
    } else {
        format!("workspace-{space}")
    };
    let dir = if user == GUEST {
        data.join("local-work-copies").join(".guest")
    } else {
        data.join("local-work-copies").join(user)
    }
    .join(name);
    ensure_child(data, &dir)?;
    Ok(dir)
}
fn last_copy(data: &Path, user: &str, space: &str) -> R<Option<PathBuf>> {
    let root = root_for(data, user, space)?;
    let latest = root.join("latest.json");
    if latest.try_exists().map_err(err)? {
        ensure_child(data, &latest)?;
        let id = Uuid::parse_str(text(&read_json(&latest), "version"))
            .map_err(|_| "本地配置版本无效")?;
        let version = root.join("versions").join(id.to_string());
        ensure_child(data, &version.join("owner.json"))?;
        let owner = read_json(&version.join("owner.json"));
        if !owned(&owner, user, space) {
            return Err("本地工作副本与账号或空间不匹配".into());
        }
        return Ok(Some(version));
    }
    // Compatibility with an original workspace that was closed while signed out.
    if user != GUEST {
        if !space.is_empty() {
            let cache = data.join("workspace-local-cache").join(user);
            ensure_child(data, &cache.join("workspace.json"))?;
            let info = read_json(&cache.join("workspace.json"));
            if info["userId"] == user
                && info["workspaceId"] == space
                && cache.join("settings.json").is_file()
            {
                return Ok(Some(cache));
            }
        } else {
            let context = read_json(&data.join("workspace-context.json"));
            let context = if context["accounts"].get(user).is_some() {
                &context["accounts"][user]
            } else {
                &context
            };
            let backup = data.join("workspace-local-backups").join(user);
            ensure_child(data, &backup)?;
            if !text(context, "workspaceId").is_empty() && backup.join("settings.json").is_file() {
                return Ok(Some(backup));
            }
        }
    }
    Ok(None)
}
fn read_recovery(data: &Path, marker: &V, key: &str) -> R<PathBuf> {
    let id = Uuid::parse_str(key).map_err(err)?;
    let info = marker["quarantines"]
        .as_array()
        .and_then(|rows| rows.iter().find(|x| x["id"] == id.to_string()))
        .ok_or("找不到隔离备份")?;
    let base = data
        .join("local-work-copy-quarantine")
        .join(id.to_string())
        .join("versions");
    let version = PathBuf::from(text(info, "path"));
    if version.parent() != Some(base.as_path())
        || !version
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| Uuid::parse_str(n).is_ok())
    {
        return Err("隔离备份路径无效".into());
    }
    ensure_child(data, &version)?;
    Ok(version)
}
fn defaults() -> V {
    let mut v: V = serde_json::from_str(include_str!("config/defaults.json")).unwrap();
    v["configurationExtras"] = json!({"version":1,"observer":null,"hlae":"","replay":{"gotvDelay":5,"pre":3,"post":2,"retentionRounds":2}});
    v
}
fn pending_owner(old: &V) -> V {
    json!({"schemaVersion":1,"userId":null,"workspaceId":null,"known":false,"generation":old["generation"].as_u64().unwrap_or(0).saturating_add(1),"quarantines":old["quarantines"],"switching":true})
}
fn media_swap(
    data: &Path,
    s: &mut Store,
    staged: &Path,
    settings: &V,
    owner: &str,
    backup: &Path,
    commit: impl FnOnce() -> R<()>,
) -> R<()> {
    let original = s.snapshot();
    let old_owner = s.owner().to_owned();
    let uploads = data.join("uploads");
    let saved = backup.join("uploads");
    ensure_child(data, backup)?;
    check_tree(&uploads, None, 0)?;
    fs::create_dir_all(backup).map_err(err)?;
    save_json(&backup.join("settings.json"), &original)?;
    let disk = data.join("settings.json");
    if disk.try_exists().map_err(err)? {
        config::inspect_upload_dir(&disk)?;
        fs::copy(&disk, backup.join("settings.disk.json")).map_err(err)?;
    }
    fs::rename(&uploads, &saved).map_err(err)?;
    let mut installed = false;
    let mut applied = false;
    let result = (|| {
        fs::rename(staged, &uploads).map_err(err)?;
        installed = true;
        s.replace_owned(settings, owner)?;
        applied = true;
        commit()
    })();
    if let Err(error) = result {
        let rollback = (|| -> R<()> {
            if installed {
                fs::rename(&uploads, staged).map_err(err)?;
            }
            fs::rename(&saved, &uploads).map_err(err)?;
            if applied {
                s.replace_owned(&original, &old_owner)?;
            }
            Ok(())
        })();
        if let Err(issue) = rollback {
            return Err(format!(
                "工作副本切换失败，备份保留在 {}。{issue}",
                backup.display()
            ));
        }
        return Err(error);
    }
    Ok(())
}
fn switch_files(
    data: &Path,
    s: &mut Store,
    user: &str,
    space: &str,
    seed: bool,
    restore: Option<&Path>,
) -> R {
    check_id(user)?;
    if !space.is_empty() {
        check_id(space)?;
    }
    let old = marker(data)?;
    if owned(&old, user, space) && restore.is_none() {
        return Ok(old);
    }
    if s.compatibility["readOnly"] == true {
        return Err("SETTINGS_READ_ONLY:本地设置为只读，无法切换工作副本".into());
    }
    let stage = Stage::new(data)?;
    let staged = stage.0.join("uploads");
    fs::create_dir(&staged).map_err(err)?;
    let source = if let Some(p) = restore {
        Some(p.to_path_buf())
    } else if seed {
        None
    } else {
        last_copy(data, user, space)?
    };
    let next = if let Some(src) = &source {
        let path = src.join("settings.json");
        ensure_child(data, &path)?;
        let next: V = serde_json::from_slice(&fs::read(&path).map_err(err)?).map_err(err)?;
        if src.join("uploads").try_exists().map_err(err)? {
            check_tree(&src.join("uploads"), Some(&staged), 0)?;
        }
        next
    } else if seed && owned(&old, user, "") && !space.is_empty() {
        check_tree(&data.join("uploads"), Some(&staged), 0)?;
        s.snapshot()
    } else {
        defaults()
    };
    let old_user = user_of(&old);
    let old_space = text(&old, "workspaceId");
    let mut m = pending_owner(&old);
    let version = Uuid::new_v4().to_string();
    let anonymous = old["known"] != true;
    let root = if anonymous {
        data.join("local-work-copy-quarantine")
            .join(Uuid::new_v4().to_string())
    } else {
        root_for(data, old_user, old_space)?
    };
    let backup = root.join("versions").join(&version);
    ensure_child(data, &backup)?;
    fs::create_dir_all(&backup).map_err(err)?;
    save_json(&backup.join("owner.json"), &old)?;
    if anonymous {
        m["quarantines"].as_array_mut().unwrap().push(
            json!({"id":root.file_name().unwrap().to_string_lossy(),"path":backup,"savedAt":now()}),
        );
    }
    // Persist uncertainty first. A crash here must never authorize a cross-account upload.
    m["rollback"] = json!({"folder":backup.strip_prefix(data).map_err(err)?});
    save_json(&data.join(MARKER), &m)?;
    m.as_object_mut().unwrap().remove("rollback");
    m["known"] = json!(true);
    m["switching"] = json!(false);
    m["userId"] = json!((user != GUEST).then_some(user));
    m["workspaceId"] = json!((!space.is_empty()).then_some(space));
    let result = media_swap(data, s, &staged, &next, user, &backup, || {
        if !anonymous {
            save_json(
                &root.join("latest.json"),
                &json!({"version":version,"savedAt":now()}),
            )?;
        }
        if source.is_none() && user != GUEST {
            let (file, key) = sync_metadata(data, user, space);
            let mut metadata = read_json(&file);
            if let Some(a) = metadata["accounts"].as_object_mut() {
                a.remove(&key);
                if let Some(scoped) = metadata["scopedAccounts"].as_object_mut() {
                    scoped.remove(&hash(format!("{user}/{space}")));
                }
                save_json(&file, &metadata)?;
            }
        }
        save_json(&data.join(MARKER), &m)
    });
    if let Err(e) = result {
        if !backup.join("uploads").exists() {
            save_json(&data.join(MARKER), &old)?;
        }
        return Err(e);
    }
    Ok(m)
}
fn recover_interrupted(data: &Path, s: &mut Store, pending: &V) -> R {
    let rel = PathBuf::from(text(&pending["rollback"], "folder"));
    if rel.is_absolute()
        || rel
            .components()
            .any(|part| !matches!(part, std::path::Component::Normal(_)))
    {
        return Err("工作副本回滚路径无效".into());
    }
    let backup = data.join(rel);
    let versions = backup.parent().ok_or("工作副本版本目录无效")?;
    if !backup
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| Uuid::parse_str(n).is_ok())
        || !versions.ends_with("versions")
    {
        return Err("工作副本版本无效".into());
    }
    ensure_child(data, &backup.join("owner.json"))?;
    let old = read_json(&backup.join("owner.json"));
    let root = versions.parent().ok_or("工作副本备份位置无效")?;
    let valid = if old["known"] == true {
        root == root_for(data, user_of(&old), text(&old, "workspaceId"))?
    } else {
        root.parent() == Some(data.join("local-work-copy-quarantine").as_path())
            && root
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| Uuid::parse_str(n).is_ok())
    };
    if !valid || old["schemaVersion"] != 1 || !old["quarantines"].is_array() {
        return Err("回滚副本归属无效".into());
    }
    let media = backup.join("uploads");
    if media.try_exists().map_err(err)? {
        let path = if backup.join("settings.disk.json").is_file() {
            backup.join("settings.disk.json")
        } else {
            backup.join("settings.json")
        };
        ensure_child(data, &path)?;
        let original = fs::read(&path).map_err(err)?;
        serde_json::from_slice::<V>(&original).map_err(err)?;
        let uploads = data.join("uploads");
        check_tree(&media, None, 0)?;
        if uploads.try_exists().map_err(err)? {
            config::inspect_upload_dir(&uploads)?;
            fs::rename(
                &uploads,
                backup.join(format!("interrupted-{}", Uuid::new_v4())),
            )
            .map_err(err)?;
        }
        // Write the original configuration before moving the media back. If
        // power fails again the backup stays authoritative until the final move.
        service::write_file(&data.join("settings.json"), &original)?;
        fs::rename(&media, &uploads).map_err(err)?;
        *s = Store::open(data)?;
    }
    save_json(&data.join(MARKER), &old)?;
    Ok(old)
}
#[cfg(test)]
fn prepare_local(data: &Path, s: &mut Store) -> R<()> {
    prepare_startup(data, s, GUEST)
}
pub fn prepare_startup(data: &Path, s: &mut Store, user: &str) -> R<()> {
    let mut m = marker(data)?;
    if m["switching"] == true {
        m = recover_interrupted(data, s, &m)?;
    }
    // Only a verified identity may mount a personal copy. Never seed a new
    // account from a guest's settings, even when the session came from 2.14.
    if user != GUEST || (m["known"] == true && user_of(&m) != GUEST) {
        switch_files(data, s, user, "", false, None)?;
    }
    Ok(())
}
fn sync_metadata(data: &Path, id: &str, space: &str) -> (PathBuf, String) {
    if space.is_empty() {
        (data.join("cloud-sync-state.json"), id.into())
    } else {
        (
            data.join("workspace-sync-state.json"),
            format!("workspace_{space}"),
        )
    }
}

type Cache = std::collections::HashMap<PathBuf, (u64, u64, u64, String)>;
static HASHES: LazyLock<Mutex<Cache>> = LazyLock::new(|| Mutex::new(Default::default()));
fn asset_hash(path: &Path, m: &fs::Metadata) -> R<String> {
    let key = (m.len(), m.creation_time(), m.last_write_time());
    if let Some((size, created, changed, digest)) = lock(&HASHES).get(path) {
        if key == (*size, *created, *changed) {
            return Ok(digest.clone());
        }
    }
    let mut file = fs::File::open(path).map_err(err)?;
    let mut hash = Sha256::new();
    if std::io::copy(&mut file, &mut hash).map_err(err)? != key.0 {
        return Err("本地文件已改变".into());
    }
    let digest = format!("{:x}", hash.finalize());
    let mut cache = lock(&HASHES);
    if cache.len() >= 4096 {
        cache.clear();
    }
    cache.insert(path.to_path_buf(), (key.0, key.1, key.2, digest.clone()));
    Ok(digest)
}
fn error_without_url(e: reqwest::Error) -> String {
    e.without_url().to_string()
}
struct Upload {
    file: fs::File,
    epoch: u64,
    digest: Sha256,
    remaining: u64,
    expected: String,
}
impl Read for Upload {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if CANCELLED.load(Ordering::Acquire) != self.epoch {
            return Err(std::io::Error::other("同步已取消"));
        }
        if self.remaining == 0 {
            return Ok(0);
        }
        let count = self.file.read(buf)?;
        if count == 0 || count as u64 > self.remaining {
            return Err(std::io::Error::other("同步期间素材长度已改变"));
        }
        self.digest.update(&buf[..count]);
        self.remaining -= count as u64;
        if self.remaining == 0 && format!("{:x}", self.digest.clone().finalize()) != self.expected {
            return Err(std::io::Error::other("同步期间素材内容已改变"));
        }
        Ok(count)
    }
}
fn upload_body(path: &Path, f: &V, epoch: u64) -> R<reqwest::blocking::Body> {
    config::inspect_upload_dir(path)?;
    let file = fs::File::open(path).map_err(err)?;
    let size = file.metadata().map_err(err)?.len();
    if f["size"] != size {
        return Err("本地素材大小已变更".into());
    }
    Ok(reqwest::blocking::Body::sized(
        Upload {
            file,
            epoch,
            digest: Sha256::new(),
            remaining: size,
            expected: text(f, "sha256").into(),
        },
        size,
    ))
}
fn download_asset(
    r: reqwest::blocking::Response,
    dest: &Path,
    f: &V,
    check: &impl Fn() -> R<()>,
) -> R<()> {
    let size = f["size"].as_u64().ok_or("素材大小无效")?;
    if !r.status().is_success() || r.content_length().is_some_and(|n| n != size) {
        return Err("下载文件长度或状态异常".into());
    }
    fs::create_dir_all(dest.parent().ok_or("无效目录")?).map_err(err)?;
    let mut file = fs::File::create_new(dest).map_err(err)?;
    let mut hash = Sha256::new();
    let mut count = 0;
    let mut buf = vec![0u8; 128 * 1024];
    let mut stream = r.take(size + 1);
    loop {
        check()?;
        let n = stream.read(&mut buf).map_err(err)?;
        if n == 0 {
            break;
        }
        count += n as u64;
        if count > size {
            return Err("云端素材超过声明大小".into());
        }
        hash.update(&buf[..n]);
        file.write_all(&buf[..n]).map_err(err)?;
    }
    if count != size || f["sha256"] != format!("{:x}", hash.finalize()) {
        return Err("云端文件校验失败".into());
    }
    Ok(())
}
impl Hub {
    pub fn legacy_import(&self, root: &Path) -> Reply {
        let p = root.join("settings.json");
        let m = p.symlink_metadata().map_err(err)?;
        if !m.is_file() || m.is_symlink() || m.len() > 16 * 1024 * 1024 {
            return Err("原版设置文件无效".into());
        }
        let stage = Stage::new(&self.data)?;
        fs::copy(&p, stage.0.join("settings.json")).map_err(err)?;
        scan(root, "uploads", &mut BTreeMap::new(), Some(&stage.0))?;
        let mut old = Store::open(&stage.0)?;
        old.set_dist(&self.resources.join("dist"));
        if old.compatibility["readOnly"] == true {
            return Err("原设置无法迁移，未修改当前配置".into());
        }
        if p.metadata().map_err(err)?.modified().ok() != m.modified().ok() {
            return Err("导入期间原设置已变更，请重试".into());
        }
        let bytes = old.export(false, &V::Null)?;
        self.request("POST", "/api/config/import", &V::Null, &V::Null, &bytes)
    }

    pub fn cancel_sync(&self) {
        CANCELLED.fetch_add(1, Ordering::AcqRel);
    }
    pub fn set_scope(&self, user: &str, space: &str) -> R<()> {
        self.change_scope(user, space, false, None)
    }
    fn change_scope(&self, user: &str, space: &str, seed: bool, restore: Option<&Path>) -> R<()> {
        self.cancel_sync();
        {
            let mut w = lock(&self.cloud.space);
            w["switching"] = json!(true);
            w["phase"] = json!("switching");
        }
        self.generation.fetch_add(1, Ordering::AcqRel);
        self.feeds.set_writable(false);
        self.notify();
        let result = (|| -> R<()> {
            self.lan.stop();
            self.replay.stop();
            self.listen.scope(user);
            self.voice.scope(user);
            let mut cups = lock(&self.cups);
            let mut store = lock(&self.store);
            let m = switch_files(&self.data, &mut store, user, space, seed, restore)?;
            let generation = self.generation.fetch_add(1, Ordering::AcqRel) + 1;
            let scope = json!({"userId":m["userId"],"workspaceId":m["workspaceId"],"generation":generation,"switching":false});
            store.set_scope(&scope);
            cups.scope(user, space);
            self.feeds.scope(user, space);
            self.feeds.bind(&cups.binding());
            self.feeds.reset();
            lock(&self.director).configure(&store.extras, user, store.owner());
            self.refresh(&store);
            self.emit(
                "control",
                "work-copy-invalidated",
                &json!({"token":Uuid::new_v4()}),
            );
            self.maintenance.clear_gsi();
            {
                let mut live = lock(&self.live);
                let l = &mut *live;
                l.chat = chat::Chat::default();
                l.listen = V::Null;
                l.voice = json!({});
                self.output(l, "chat-display", &V::Null);
                self.output(l, "listenin", &V::Null);
                self.output(l, "voice", &l.voice);
            }
            let recovery = V::Array(
                m["quarantines"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter_map(|x| {
                        let id = text(x, "id");
                        read_recovery(&self.data, &m, id)
                            .ok()
                            .map(|path| json!({"id":id,"savedAt":x["savedAt"],"path":path}))
                    })
                    .collect(),
            );
            let previous = if space.is_empty() {
                None
            } else {
                last_copy(&self.data, user, space).ok().flatten()
            };
            let backup = previous.map(|path| {
                let saved_at = path
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64);
                json!({"userId":user,"workspaceId":space,"savedAt":saved_at,"path":path})
            });
            {
                let mut w = lock(&self.cloud.space);
                for k in ["userId", "workspaceId", "switching", "generation"] {
                    w[k] = scope[k].clone()
                }
                w["active"] = json!(!space.is_empty());
                w["phase"] = json!(if space.is_empty() { "idle" } else { "active" });
                w["error"] = json!("");
                w["localRecovery"] = recovery.clone();
                w["localBackup"] = json!(backup);
                if space.is_empty() {
                    w["workspace"] = V::Null;
                }
            }
            lock(&self.cloud.sync)["localRecovery"] = recovery;
            self.feeds
                .set_writable(store.compatibility["readOnly"] != true);
            Ok(())
        })();
        if let Err(e) = &result {
            let mut w = lock(&self.cloud.space);
            w["phase"] = json!("error");
            w["switching"] = json!(false);
            w["error"] = json!(e);
            self.generation.fetch_add(1, Ordering::AcqRel);
        }
        self.notify();
        result
    }
    pub fn suspend_team(&self) -> R<()> {
        let w = lock(&self.cloud.space).clone();
        let space = text(&w, "workspaceId");
        let id = text(&w, "userId");
        if space.is_empty() {
            return Ok(());
        }
        if w["workspace"]["syncEnabled"] != false
            && cloud::background()
            && id == self.cloud.identity()
        {
            let _ = self.sync_files(id, space, "workspace-sync-now", &V::Null, &self.cloud.team);
        }
        self.set_scope(GUEST, "")?;
        *lock(&self.cloud.team) = cloud::idle();
        Ok(())
    }
    fn workspace_refresh(&self, created: bool) -> Reply {
        let id = self.cloud.identity();
        let v = self.cloud.call("GET", "/v1/workspace/state", &V::Null)?;
        let team = &v["workspace"];
        let next = text(team, "id");
        if !team.is_null() {
            check_id(next)?
        }
        if self.cloud.identity() != id || id == GUEST {
            return Err("账号已切换，无法读取空间".into());
        }
        let old = lock(&self.cloud.space).clone();
        let prev = text(&old, "workspaceId");
        if prev != next {
            if !prev.is_empty() {
                self.set_scope(&id, "")?;
            }
            *lock(&self.cloud.team) = cloud::idle();
            if !next.is_empty() {
                self.change_scope(&id, next, created, None)?;
            }
        }
        {
            let mut w = lock(&self.cloud.space);
            w["eligible"] = json!(v["eligible"] == true);
            w["workspace"] = team.clone();
            w["phase"] = json!(if next.is_empty() {
                "idle"
            } else if team["syncEnabled"] == false {
                "paused"
            } else {
                "active"
            });
            w["error"] = json!("");
        }
        if !next.is_empty()
            && team["syncEnabled"] != false
            && (next != prev || lock(&self.cloud.team)["phase"] == "idle")
        {
            if let Err(e) =
                self.sync_files(&id, next, "workspace-sync-now", &V::Null, &self.cloud.team)
            {
                let mut sync = lock(&self.cloud.team);
                sync["error"] = json!(e);
                sync["phase"] = json!("error");
            }
        }
        let sync = lock(&self.cloud.team).clone();
        let mut w = lock(&self.cloud.space);
        w["sync"] = sync;
        Ok(w.clone())
    }
    pub fn sync_action(&self, a: &str, p: &V) -> Reply {
        let id = self.cloud.identity();
        if id == GUEST {
            return Err("请先登录".into());
        }
        check_id(&id)?;
        let mut w = lock(&self.cloud.space).clone();
        let saved = marker(&self.data)?;
        if !owned(&saved, &id, text(&w, "workspaceId")) {
            self.set_scope(&id, "")?;
            w = lock(&self.cloud.space).clone();
        }
        let group = text(&w, "workspaceId");
        match a {
            "workspace-restore-backup" => {
                if group.is_empty() {
                    return Err("请先进入备份所在的工作空间".into());
                }
                let path = last_copy(&self.data, &id, group)?.ok_or("工作空间没有本地备份")?;
                self.change_scope(&id, group, false, Some(&path))?;
                return Ok(lock(&self.cloud.space).clone());
            }
            "local-work-copy-import" => {
                if !group.is_empty() {
                    return Err("请先退出团队空间，再导入隔离备份".into());
                }
                let copy = read_recovery(&self.data, &marker(&self.data)?, text(p, "id"))?;
                self.change_scope(&id, "", false, Some(&copy))?;
                return Ok(lock(&self.cloud.space).clone());
            }
            _ => {}
        }
        if !cloud::background() {
            return Err("后台网络已禁用".into());
        }
        if a == "workspace-state" {
            let result = self.workspace_refresh(false);
            if let Err(e) = &result {
                let mut w = lock(&self.cloud.space);
                w["phase"] = json!("error");
                w["error"] = json!(e);
            }
            return result;
        }
        if a.starts_with("cloud-sync-")
            || matches!(
                a,
                "workspace-sync-now" | "workspace-use-cloud" | "workspace-use-local"
            )
        {
            let team = a.starts_with("workspace");
            if team == group.is_empty() {
                return Err("当前工作副本不属于此空间".into());
            }
            if team && (w["workspace"]["syncEnabled"] == false || w["workspace"]["id"] != group) {
                return Ok(lock(&self.cloud.team).clone());
            }
            let state = if team {
                &self.cloud.team
            } else {
                &self.cloud.sync
            };
            let result = self.sync_files(&id, group, a, p, state);
            if let Err(e) = &result {
                let mut sync = lock(state);
                sync["phase"] = json!("error");
                sync["error"] = json!(e);
            }
            return result;
        }
        let mut body = p.clone();
        let mut verb = "POST";
        let route = match a {
            "workspace-create" | "workspace-join" => {
                if !group.is_empty() {
                    return Err("请先退出当前工作空间".into());
                }
                if lock(&self.cloud.sync)["enabled"] == true {
                    let state =
                        self.sync_files(&id, "", "cloud-sync-now", &V::Null, &self.cloud.sync)?;
                    if state["phase"] != "synced" {
                        return Err("个人云同步尚未完成，请先解决同步冲突或网络问题".into());
                    }
                }
                a.trim_start_matches("workspace-").to_string()
            }
            "workspace-verification-code" => "verification-code".to_string(),
            "workspace-settings" => {
                verb = "PATCH";
                "settings".into()
            }
            "workspace-share-link" => {
                let sync = lock(&self.cloud.team).clone();
                if group.is_empty()
                    || w["workspace"]["syncReady"] != true
                    || sync["phase"] != "synced"
                    || sync["revision"].as_u64().unwrap_or(0) < 1
                {
                    return Err("空间配置尚未完成首次同步".into());
                }
                "share-link".into()
            }
            "workspace-member" => {
                let user = text(p, "userId");
                check_id(user)?;
                verb = "PATCH";
                body = json!({"role":p["role"],"syncEnabled":p["syncEnabled"]});
                format!("members/{user}")
            }
            "workspace-leave" | "workspace-disband" => {
                if group.is_empty() {
                    return Err("当前不在团队空间".into());
                }
                if w["workspace"]["syncEnabled"] != false {
                    let sync = self.sync_files(
                        &id,
                        group,
                        "workspace-sync-now",
                        &V::Null,
                        &self.cloud.team,
                    );
                    if !sync.as_ref().is_ok_and(|v| {
                        v["phase"] == "synced" && v["revision"].as_u64().unwrap_or(0) >= 1
                    }) && p["localBackup"] != true
                    {
                        return Err("空间同步未完成，可选择保留本地备份并退出。".into());
                    }
                }
                if a == "workspace-leave" {
                    self.cloud.call("POST", "/v1/workspace/leave", &json!({}))?;
                } else {
                    self.cloud
                        .call("DELETE", "/v1/workspace", &json!({"confirm":true}))?;
                }
                self.set_scope(&id, "")?;
                *lock(&self.cloud.team) = cloud::idle();
                return Ok(lock(&self.cloud.space).clone());
            }
            _ => return Err("当前工作副本无法执行此操作".into()),
        };
        let v = self
            .cloud
            .call(verb, &format!("/v1/workspace/{route}"), &body)?;
        if matches!(a, "workspace-share-link" | "workspace-verification-code") {
            return Ok(v);
        }
        let next = self.workspace_refresh(a == "workspace-create")?;
        if matches!(a, "workspace-create" | "workspace-join") {
            Ok(next)
        } else {
            Ok(v)
        }
    }
    fn transfer_progress(&self, state: &Mutex<V>, done: usize, total: usize, last: &mut Instant) {
        if done != total && last.elapsed() < Duration::from_millis(300) {
            return;
        }
        // Leave the final step for validation and the atomic settings swap.
        lock(state)["progress"] = json!(0.95 * done as f64 / total as f64);
        *last = Instant::now();
        self.notify();
    }

    fn apply_download(
        &self,
        stage: &Stage,
        id: &str,
        original_hash: &str,
        preserve_extras: bool,
        unchanged: impl Fn() -> R<()>,
    ) -> R<String> {
        let staged = Store::open(&stage.0)?;
        if staged.compatibility["readOnly"] == true {
            return Err("云端配置来自较新版本或格式无效".into());
        }
        let mut clean = staged.portable_snapshot();
        let received_shared = staged.extras.get("sharedConfiguration").cloned();
        // shared_configuration also takes store and cups. Capture it before
        // locking the store, as for the initial snapshot and the upload path.
        let current_shared = self.shared_configuration();
        let mut s = lock(&self.store);
        if local(&s, &self.data, Some(&current_shared))?.fingerprint != original_hash {
            return Err("下载期间工作副本已改变".into());
        }
        unchanged()?;
        let preserve_missing = clean.get("configurationExtras").is_none() && preserve_extras;
        if preserve_missing && s.extras["version"] == 1 {
            clean["configurationExtras"] = s.extras.clone();
        }
        let original_snapshot = s.snapshot();
        let original_owner = s.owner().to_owned();
        let backup = self
            .data
            .join("cloud-sync-backups")
            .join(Uuid::new_v4().to_string());
        media_swap(
            &self.data,
            &mut s,
            &stage.0.join("uploads"),
            &clean,
            id,
            &backup,
            unchanged,
        )?;
        lock(&HASHES).clear();
        self.generation.fetch_add(1, Ordering::AcqRel);
        self.feeds.invalidate()?;
        self.emit(
            "control",
            "work-copy-invalidated",
            &json!({"token":Uuid::new_v4()}),
        );
        self.refresh(&s);
        drop(s);
        if let Some(shared) = received_shared.filter(|v| v.is_object()) {
            if let Err(issue) =
                self.apply_shared_configuration_at(&shared, self.generation.load(Ordering::Acquire))
            {
                // The settings/media swap already committed. Restore both durable
                // files and the in-memory store before reporting the failed pull.
                let failed_uploads = self
                    .data
                    .join(format!("cloud-sync-rollback-{}", Uuid::new_v4()));
                let uploads = self.data.join("uploads");
                if uploads.try_exists().map_err(err)? {
                    fs::rename(&uploads, &failed_uploads).map_err(err)?;
                }
                let saved_uploads = backup.join("uploads");
                if saved_uploads.try_exists().map_err(err)? {
                    fs::rename(&saved_uploads, &uploads).map_err(err)?;
                }
                let _ = fs::remove_dir_all(&failed_uploads);
                let mut rollback_store = lock(&self.store);
                rollback_store.replace_owned(&original_snapshot, &original_owner)?;
                self.feeds.invalidate()?;
                self.refresh(&rollback_store);
                return Err(issue);
            }
        }
        let restored_shared = self.shared_configuration();
        let s = lock(&self.store);
        lock(&self.director).configure(&s.extras, id, s.owner());
        Ok(local(&s, &self.data, Some(&restored_shared))?.fingerprint)
    }

    fn sync_files(&self, id: &str, space: &str, a: &str, p: &V, state: &Mutex<V>) -> Reply {
        if !cloud::background() {
            return Err("后台网络已禁用".into());
        }
        let (prefix, owner) = if space.is_empty() {
            ("/v1/sync", format!("users/{id}"))
        } else {
            ("/v1/workspace/sync", format!("workspaces/{space}"))
        };
        let epoch = CANCELLED.load(Ordering::Acquire);
        let generation = self.generation.load(Ordering::Acquire);
        let unchanged = || -> R<()> {
            if CANCELLED.load(Ordering::Acquire) != epoch
                || self.generation.load(Ordering::Acquire) != generation
                || self.cloud.identity() != id
            {
                return Err("工作副本已切换或同步已取消".into());
            }
            Ok(())
        };
        let api = |verb: &str, sub: &str, body: &V| {
            if sub != "cancel" {
                unchanged()?;
            }
            let response = self.cloud.call(verb, &format!("{prefix}/{sub}"), body)?;
            if sub != "cancel" {
                unchanged()?;
            }
            Ok::<V, String>(response)
        };
        let check = || -> R<()> {
            unchanged()?;
            if !owned(&marker(&self.data)?, id, space)
                || lock(&self.store).compatibility["readOnly"] == true
            {
                return Err("本地配置归属已变化或只读".into());
            }
            Ok(())
        };
        check()?;
        let (file, key) = sync_metadata(&self.data, id, space);
        let mut metadata = read_json(&file);
        if !metadata.is_object() || !metadata["accounts"].is_object() {
            metadata = json!({"schemaVersion":1,"deviceId":self.cloud.device,"workspaceUserId":null,"accounts":{}})
        }
        let account_key = hash(format!("{id}/{space}"));
        let saved = if space.is_empty() {
            metadata["accounts"][&key].clone()
        } else if !metadata["scopedAccounts"][&account_key].is_null() {
            metadata["scopedAccounts"][&account_key].clone()
        } else if metadata["workspaceUserId"] == id {
            metadata["accounts"][format!("{id}-{space}")].clone()
        } else {
            V::Null
        };
        let remote = if a == "cloud-sync-set-enabled" {
            let enabled = p["enabled"].as_bool().ok_or("无效的同步设置")?;
            api("PATCH", "state", &json!({"enabled":enabled}))?
        } else {
            api("GET", "state", &V::Null)?
        };
        if !remote["enabled"].is_boolean() {
            return Err("无效的同步授权状态".into());
        }
        let rev = remote["revision"].as_u64().ok_or("云端版本无效")?;
        {
            let mut s = lock(state);
            s["enabled"] = json!(remote["enabled"] == true);
            s["revision"] = json!(rev);
            s["decidedAt"] = remote["decidedAt"].clone();
            s["prompt"] = json!(remote["decidedAt"].is_null());
            s["error"] = json!("");
            s["conflict"] = V::Null;
            if remote["enabled"] != true {
                s["phase"] = json!(if s["prompt"] == true {
                    "prompt"
                } else {
                    "disabled"
                });
                return Ok(s.clone());
            }
        }
        if rev == 0 && a.ends_with("-cloud") {
            return Err("当前账号还没有云端快照".into());
        }
        if !space.is_empty()
            && rev == 0
            && lock(&self.cloud.space)["workspace"]["syncReady"] == true
        {
            return Err("工作空间快照尚未就绪，请稍后重试".into());
        }
        let shared=self.shared_configuration();
        let here = local(&lock(&self.store), &self.data,Some(&shared))?;
        let dirty = saved["lastHash"] != here.fingerprint;
        let advanced = rev > saved["revision"].as_u64().unwrap_or(0);
        if !saved.is_null() && dirty && advanced && !a.ends_with("-local") && !a.ends_with("-cloud")
        {
            let mut s = lock(state);
            s["phase"] = json!("conflict");
            s["conflict"] = json!({"localChanged":true,"remoteRevision":rev});
            s["error"] = json!("本地与云端配置都有修改，请选择要保留的版本");
            return Ok(s.clone());
        }
        let mut version = rev;
        let mut committed_hash = here.fingerprint.clone();
        let permissions = || -> R<()> {
            check()?;
            let remote = api("GET", "state", &V::Null)?;
            if remote["enabled"] != true || remote["revision"] != rev {
                return Err("云端版本或同步权限已变化，请重新同步".into());
            }
            Ok(())
        };
        if a.ends_with("-cloud")
            || (rev > 0 && (saved.is_null() || advanced && !dirty) && !a.ends_with("-local"))
        {
            let snapshot = api("GET", "snapshot", &V::Null)?;
            let files = snapshot["files"]
                .as_array()
                .filter(|a| !a.is_empty() && a.len() <= 1000)
                .ok_or("无效的云端清单")?;
            version = snapshot["revision"]
                .as_u64()
                .filter(|n| *n >= rev)
                .ok_or("无效的云端版本")?;
            {
                let mut status = lock(state);
                status["phase"] = json!("downloading");
                status["progress"] = json!(0);
            }
            let mut last_progress = Instant::now();
            self.notify();
            let stage = Stage::new(&self.data)?;
            let mut seen = HashSet::new();
            for (i, f) in files.iter().enumerate() {
                unchanged()?;
                let name = text(f, "path");
                let size = f["size"].as_u64().ok_or("无效的素材大小")?;
                if !safe(name)
                    || !seen.insert(name.to_ascii_lowercase())
                    || size == 0
                    || size > 9_007_199_254_740_991
                    || name == "settings.json" && size > 16 * 1024 * 1024
                    || !text(f, "sha256").bytes().all(|b| b.is_ascii_hexdigit())
                    || text(f, "sha256").len() != 64
                {
                    return Err("无效的云端素材".into());
                }
                let response = direct(reqwest::Method::GET, f, &owner, f)?
                    .send()
                    .map_err(error_without_url)?;
                download_asset(response, &stage.0.join(name), f, &unchanged)?;
                self.transfer_progress(state, i + 1, files.len(), &mut last_progress);
            }
            if !seen.contains("settings.json") {
                return Err("云端缺少配置".into());
            }
            permissions()?;
            committed_hash = self.apply_download(
                &stage, id, &here.fingerprint, space.is_empty() || !saved.is_null(), unchanged,
            )?;
        } else if dirty || a.ends_with("-local") {
            check()?;
            {
                let mut status = lock(state);
                status["phase"] = json!("uploading");
                status["progress"] = json!(0);
            }
            let mut last_progress = Instant::now();
            self.notify();
            let prepared = api(
                "POST",
                "prepare",
                &json!({"baseRevision":rev,"clientVersion":env!("CARGO_PKG_VERSION"),"deviceId":self.cloud.device,"files":here.files.values().collect::<Vec<_>>()}),
            )?;
            if !prepared["uploadId"].is_string() || prepared["baseRevision"] != rev {
                return Err("云同步上传会话无效".into());
            }
            let session = json!({"uploadId":prepared["uploadId"]});
            let result = (|| -> Reply {
                let uploads = prepared["uploads"].as_array().ok_or("上传清单无效")?;
                let mut sent = HashSet::new();
                for (i, item) in uploads.iter().enumerate() {
                    let name = text(item, "path");
                    let f = here
                        .files
                        .get(name)
                        .filter(|_| sent.insert(name))
                        .ok_or("上传文件未在清单中")?;
                    unchanged()?;
                    let body = if name == "settings.json" {
                        if !valid(&here.settings, f) {
                            return Err("设置摘要不匹配".into());
                        }
                        reqwest::blocking::Body::from(here.settings.clone())
                    } else {
                        let path = self.data.join(name);
                        ensure_child(&self.data, &path)?;
                        upload_body(&path, f, epoch)?
                    };
                    let response = direct(reqwest::Method::PUT, item, &owner, f)?
                        .body(body)
                        .send()
                        .map_err(error_without_url)?;
                    if !response.status().is_success() {
                        return Err(format!(
                            "云端素材上传失败 HTTP {}",
                            response.status().as_u16()
                        ));
                    }
                    self.transfer_progress(state, i + 1, uploads.len(), &mut last_progress);
                }
                let current_shared=self.shared_configuration();
                if local(&lock(&self.store), &self.data,Some(&current_shared))?.fingerprint != here.fingerprint
                    || self.cloud.identity() != id
                {
                    return Err("同步期间工作副本已改变".into());
                }
                permissions()?;
                api("POST", "commit", &session)
            })();
            match result {
                Err(e) => {
                    let _ = api("POST", "cancel", &session);
                    return Err(e);
                }
                Ok(v) => version = v["revision"].as_u64().ok_or("云同步提交版本无效")?,
            }
        }
        if dirty || advanced || a.ends_with("-local") || a.ends_with("-cloud") {
            metadata["workspaceUserId"] = json!(key);
            metadata["deviceId"] = json!(self.cloud.device);
            metadata["accounts"][&key] =
                json!({"revision":version,"lastHash":committed_hash,"lastSyncedAt":now()});
            if !space.is_empty() {
                if !metadata["scopedAccounts"].is_object() {
                    metadata["scopedAccounts"] = json!({})
                }
                metadata["scopedAccounts"][&account_key] = metadata["accounts"][&key].clone();
            }
            save_json(&file, &metadata)?;
        }
        let mut s = lock(state);
        s["phase"] = json!("synced");
        s["revision"] = json!(version);
        s["progress"] = json!(1);
        s["lastSyncedAt"] = if !space.is_empty() {
            metadata["scopedAccounts"][&account_key]["lastSyncedAt"].clone()
        } else {
            metadata["accounts"][&key]["lastSyncedAt"].clone()
        };
        Ok(s.clone())
    }
}
#[test]
fn file_scope() {
    for invalid in [
        "../settings.json",
        "uploads/../test.png",
        "uploads/com1.png",
        "uploads/auth.json",
        "uploads/x.png:cache",
        "uploads/A\\\\file.jpg",
    ] {
        assert!(!safe(invalid))
    }
    assert!(safe("uploads/a/foo.woff2"))
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Home(PathBuf);
    impl Home {
        fn new() -> Self {
            let dir = env::current_dir()
                .unwrap()
                .join("target")
                .join(format!("sync-test-{}", Uuid::new_v4()));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn read(&self) -> Store {
            Store::open(&self.0).unwrap()
        }
        fn image(&self) -> PathBuf {
            self.0.join("uploads/local.png")
        }
        fn switch(&self, store: &mut Store, user: &str, space: &str, create: bool) -> V {
            switch_files(&self.0, store, user, space, create, None).unwrap()
        }
    }
    impl Drop for Home {
        fn drop(&mut self) {
            if self
                .0
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("sync-test-")
            {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
    }
    #[test]
    fn cloud_download_completes_for_personal_and_workspace() {
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            for space in ["", "test-space"] {
                let home = Home::new();
                let res = home.0.join("resources");
                fs::create_dir(&res).unwrap();
                save_json(
                    &res.join("config.json"),
                    &json!({"apiUrl":"https://test.invalid"}),
                )
                .unwrap();
                let h = Hub::open(home.0.clone(), res, 3299, mpsc::channel().0, true).unwrap();
                h.set_scope(GUEST, space).unwrap();
                let initial = h.shared_configuration();
                let here = local(&lock(&h.store), &h.data, Some(&initial)).unwrap();
                let stage = Stage::new(&h.data).unwrap();
                let mut remote: V = serde_json::from_slice(&here.settings).unwrap();
                remote["event"] = json!("pulled");
                remote["configurationExtras"]["sharedConfiguration"]["clientPreferences"] =
                    json!({"version":1,"sidebarCollapsed":true});
                save_json(&stage.0.join("settings.json"), &remote).unwrap();
                fs::create_dir(stage.0.join("uploads")).unwrap();
                fs::write(stage.0.join("uploads/test.png"), b"fixture").unwrap();
                let hash = h
                    .apply_download(&stage, GUEST, &here.fingerprint, true, || Ok(()))
                    .unwrap();
                let current = h.shared_configuration();
                assert_eq!(current["clientPreferences"]["sidebarCollapsed"], true);
                let s = lock(&h.store);
                assert_eq!(s.settings["event"], "pulled");
                assert_eq!(
                    fs::read(h.data.join("uploads/test.png")).unwrap(),
                    b"fixture"
                );
                assert_eq!(
                    local(&s, &h.data, Some(&current)).unwrap().fingerprint,
                    hash
                );
                drop(s);
                assert!(h
                    .apply_download(&stage, GUEST, &here.fingerprint, true, || Ok(()))
                    .is_err());
                assert_eq!(lock(&h.store).settings["event"], "pulled");
            }
            tx.send(()).unwrap();
        });
        rx.recv_timeout(Duration::from_secs(12))
            .expect("download stalled or failed");
    }
    #[test]
    fn startup_keeps_verified_personal_copy_and_separates_guests() {
        let home = Home::new();
        let mut s = home.read();
        home.switch(&mut s, "user-A", "", false);
        s.patch(&json!({"event":"personal-a"})).unwrap();
        fs::write(home.image(), b"user-image").unwrap();
        let before = marker(&home.0).unwrap();
        for _ in 0..2 {
            prepare_startup(&home.0, &mut s, "user-A").unwrap();
        }
        assert_eq!(marker(&home.0).unwrap(), before);
        assert_eq!(s.settings["event"], "personal-a");
        prepare_startup(&home.0, &mut s, GUEST).unwrap();
        assert_ne!(s.settings["event"], "personal-a");
        assert!(!home.image().exists());
        s.patch(&json!({"event":"guest-changes"})).unwrap();
        prepare_startup(&home.0, &mut s, "user-A").unwrap();
        assert_eq!(s.settings["event"], "personal-a");
        assert_eq!(fs::read(home.image()).unwrap(), b"user-image");
        prepare_startup(&home.0, &mut s, GUEST).unwrap();
        assert_eq!(s.settings["event"], "guest-changes");
    }
    #[test]
    fn guest_quarantine_and_personal_restoration() {
        let home = Home::new();
        let mut store = home.read();
        store.patch(&json!({"event":"legacy"})).unwrap();
        fs::write(home.image(), b"legacy-media").unwrap();
        let m = home.switch(&mut store, "user-A", "", false);
        assert!(owned(&m, "user-A", ""));
        assert_ne!(store.settings["event"], "legacy");
        assert!(!home.image().exists());
        let id = text(&m["quarantines"][0], "id");
        let path = read_recovery(&home.0, &m, id).unwrap();
        switch_files(&home.0, &mut store, "user-A", "", false, Some(&path)).unwrap();
        assert_eq!(fs::read(home.image()).unwrap(), b"legacy-media");
        store.patch(&json!({"event":"private-A"})).unwrap();
        home.switch(&mut store, "user-B", "", false);
        assert_ne!(store.settings["event"], "private-A");
        assert!(!home.image().exists());
        store.patch(&json!({"event":"private-B"})).unwrap();
        fs::write(home.image(), b"other").unwrap();
        home.switch(&mut store, "user-A", "", false);
        assert_eq!(home.read().settings["event"], "private-A");
        assert_eq!(fs::read(home.image()).unwrap(), b"legacy-media");
        assert_eq!(home.read().owner(), "user-A");
        home.switch(&mut store, "user-B", "", false);
        assert_eq!(home.read().settings["event"], "private-B");
        assert_eq!(fs::read(home.image()).unwrap(), b"other");
    }
    #[test]
    fn team_signout_and_restart_cannot_leak_team_to_personal() {
        let home = Home::new();
        let mut store = home.read();
        home.switch(&mut store, "owner", "", false);
        store.patch(&json!({"event":"personal"})).unwrap();
        fs::write(home.image(), b"personal").unwrap();
        home.switch(&mut store, "owner", "created", true);
        assert_eq!(store.settings["event"], "personal");
        store.patch(&json!({"event":"shared"})).unwrap();
        fs::write(home.image(), b"shared").unwrap();
        store = home.read();
        prepare_local(&home.0, &mut store).unwrap();
        assert_ne!(store.settings["event"], "shared");
        assert!(!home.image().exists());
        home.switch(&mut store, "owner", "", false);
        assert_eq!(store.settings["event"], "personal");
        assert_eq!(fs::read(home.image()).unwrap(), b"personal");
        home.switch(&mut store, "owner", "new-space", false);
        assert_ne!(store.settings["event"], "personal");
        assert_ne!(store.settings["event"], "shared");
        assert!(!home.image().exists());
        home.switch(&mut store, "owner", "created", false);
        assert_eq!(store.settings["event"], "shared");
        assert_eq!(fs::read(home.image()).unwrap(), b"shared");
        home.switch(&mut store, "different", "created", false);
        assert_ne!(store.settings["event"], "shared");
        assert!(!home.image().exists());
    }
    #[test]
    #[ignore = "Opt in with STUDIO_TEST_LEGACY_PROFILE=1. Reads settings and media only."]
    fn profile_package_compatibility() {
        if env::var("STUDIO_TEST_LEGACY_PROFILE").as_deref() != Ok("1") {
            return;
        }
        for (key, relative) in [
            ("APPDATA", "Fluent Studio/data"),
            ("LOCALAPPDATA", "FluentStudioNext/TauriPreview/data"),
        ] {
            let source = PathBuf::from(env::var_os(key).unwrap()).join(relative);
            let before = fs::read(source.join("settings.json")).unwrap();
            let input: V = serde_json::from_slice(&before).unwrap();
            let tmp = Home::new();
            let mut store = tmp.read();
            store.replace(&input).unwrap();
            let mut files = BTreeMap::new();
            scan(&source, "uploads", &mut files, Some(&tmp.0)).unwrap();
            let artifact = store.export(false, &V::Null).unwrap();
            let restored = Home::new();
            let mut copy = restored.read();
            copy.import(false, &artifact).unwrap();
            let reopened = restored.read();
            assert_eq!(reopened.compatibility["readOnly"], false);
            let extras = &input["configurationExtras"];
            for (name, entry) in extras.as_object().unwrap() {
                assert!(reopened.extras[name] == *entry, "扩展项内容发生变化 {name}");
            }
            assert!(
                input["canvas"] == reopened.settings["canvas"],
                "画布内容与原配置不一致"
            );
            for item in input["layoutLibrary"]["items"].as_array().unwrap() {
                let after = reopened.settings["layoutLibrary"]["items"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|x| x["id"] == item["id"])
                    .unwrap();
                assert!(
                    item["configuration"]["canvas"] == after["configuration"]["canvas"],
                    "布局内画布不一致"
                );
            }
            let entries = |v: &V| v["cinematics"].as_array().unwrap().clone();
            let mut director = crate::director::Director::new(
                &restored.0,
                &restored.0.join("no-bundled-defaults"),
                0,
            );
            director.configure(&reopened.extras, "local", reopened.owner());
            let live = director
                .request("GET", "/api/observer/status", &V::Null, &V::Null, &[])
                .unwrap()
                .unwrap();
            let a = entries(&extras["observer"]["cinematics"]);
            let b = entries(&live["cinematics"]);
            assert_eq!(a.len(), b.len());
            let mut camera_count = 0;
            let mut diff = std::collections::BTreeMap::<String, usize>::new();
            for (x, y) in a.iter().zip(&b) {
                assert!(x["id"] == y["id"]);
                let a = x["cameras"].as_array().unwrap();
                let b = y["cameras"].as_array().unwrap();
                assert_eq!(a.len(), b.len());
                camera_count += a.len();
                for (k, v) in x.as_object().unwrap() {
                    if y[k] != *v {
                        *diff.entry(k.clone()).or_default() += 1;
                    }
                }
                for (p, q) in a.iter().zip(b) {
                    for (k, v) in p.as_object().unwrap() {
                        if q[k] != *v {
                            *diff.entry(format!("camera.{k}")).or_default() += 1;
                        }
                    }
                }
            }
            println!("{key} director loaded {} presets, {camera_count} cameras, changed fields {diff:?}; extras {}, canvas nodes {}, groups {}, elements {}",a.len(),extras.as_object().unwrap().len(),input["canvas"]["nodes"].as_object().unwrap().len(), input["canvas"]["groups"].as_array().unwrap().len(),input["canvas"]["elements"].as_array().unwrap().len());
            for field in [
                "event",
                "stage",
                "canvas",
                "matchRules",
                "teams",
                "veto",
                "tournaments",
                "library",
                "media",
                "studio",
                "logic",
            ] {
                assert!(
                    copy.settings[field] == reopened.settings[field],
                    "Changed after restart: {field}"
                );
            }
            for path in [
                "/library/players",
                "/library/teams",
                "/tournaments/items",
                "/layoutLibrary/items",
                "/canvas/elements",
                "/configurationExtras/observer/cinematics/cinematics",
            ] {
                let len = |x: &V| x.pointer(path).and_then(V::as_array).map(Vec::len);
                assert_eq!(
                    len(&input),
                    len(&reopened.snapshot()),
                    "Changed row count: {path}"
                );
            }
            for f in files.values() {
                let saved = fs::read(restored.0.join(text(f, "path"))).unwrap();
                assert!(valid(&saved, f));
            }
            println!("{key} verified package size {} bytes, {} files, {} players, {} teams, {} tournaments",artifact.len(),files.len(),reopened.settings["library"]["players"].as_array().unwrap().len(),reopened.settings["library"]["teams"].as_array().unwrap().len(),reopened.settings["tournaments"]["items"].as_array().unwrap().len());
            assert!(fs::read(source.join("settings.json")).unwrap() == before);
        }
    }
    #[test]
    fn interrupted_replacement_is_recovered_from_the_recorded_backup() {
        let home = Home::new();
        let mut store = home.read();
        home.switch(&mut store, "A", "", false);
        home.switch(&mut store, GUEST, "", false);
        store.patch(&json!({"stage":"previous"})).unwrap();
        fs::write(home.image(), b"original").unwrap();
        let old = marker(&home.0).unwrap();
        let target = root_for(&home.0, GUEST, "")
            .unwrap()
            .join("versions")
            .join(Uuid::new_v4().to_string());
        fs::create_dir_all(&target).unwrap();
        save_json(&target.join("owner.json"), &old).unwrap();
        save_json(&target.join("settings.json"), &store.snapshot()).unwrap();
        let mut pending = pending_owner(&old);
        pending["rollback"] = json!({"folder":target.strip_prefix(&home.0).unwrap()});
        save_json(&home.0.join(MARKER), &pending).unwrap();
        fs::rename(home.0.join("uploads"), target.join("uploads")).unwrap();
        fs::create_dir(home.0.join("uploads")).unwrap();
        fs::write(home.image(), b"partial replacement").unwrap();
        store.patch(&json!({"stage":"after"})).unwrap();
        prepare_local(&home.0, &mut store).unwrap();
        assert_eq!(store.settings["stage"], "previous");
        assert_eq!(fs::read(home.image()).unwrap(), b"original");
        assert_eq!(marker(&home.0).unwrap(), old);
    }
    #[test]
    fn failure_does_not_commit_new_owner_or_media() {
        let home = Home::new();
        let mut store = home.read();
        home.switch(&mut store, "A", "", false);
        store.patch(&json!({"stage":"before"})).unwrap();
        fs::write(home.image(), b"old").unwrap();
        let staging = Stage::new(&home.0).unwrap();
        let dir = staging.0.join("uploads");
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("local.png"), b"new").unwrap();
        let err = media_swap(
            &home.0,
            &mut store,
            &dir,
            &defaults(),
            "B",
            &home.0.join("recovery"),
            || Err("simulated interrupted marker commit".into()),
        );
        assert!(err.is_err());
        assert_eq!(store.settings["stage"], "before");
        assert!(owned(&marker(&home.0).unwrap(), "A", ""));
        assert_eq!(home.read().owner(), "A");
        assert_eq!(fs::read(home.image()).unwrap(), b"old");
    }
    #[test]
    fn invalid_backup_reference_or_scope_is_rejected() {
        let home = Home::new();
        assert!(root_for(&home.0, "../A", "").is_err());
        assert!(root_for(&home.0, "owner", "COM1").is_err());
        let id = Uuid::new_v4().to_string();
        let m = json!({"quarantines":[{"id":id,"path":home.0.join("not-backup")}]});
        assert!(read_recovery(&home.0, &m, &id).is_err());
        let elsewhere = root_for(&home.0, "user", "").unwrap();
        let path = elsewhere.join("versions").join(&id);
        fs::create_dir_all(&path).unwrap();
        save_json(&elsewhere.join("latest.json"), &json!({"version":id})).unwrap();
        save_json(
            &path.join("owner.json"),
            &json!({"known":true,"userId":"other"}),
        )
        .unwrap();
        assert!(last_copy(&home.0, "user", "").is_err());
    }
    #[test]
    fn transfer_guard_stops_before_sending_changed_bytes() {
        let home = Home::new();
        let file = home.0.join("example.png");
        fs::write(&file, b"content").unwrap();
        let mut reader = Upload {
            file: fs::File::open(&file).unwrap(),
            remaining: 7,
            expected: hash("content"),
            digest: Sha256::new(),
            epoch: CANCELLED.load(Ordering::Acquire),
        };
        let mut buf = [0; 16];
        assert_eq!(reader.read(&mut buf).unwrap(), 7);
        reader.epoch = reader.epoch.wrapping_sub(1);
        assert!(reader.read(&mut buf).is_err());
        let mut altered = Upload {
            file: fs::File::open(&file).unwrap(),
            remaining: 7,
            expected: hash("other"),
            digest: Sha256::new(),
            epoch: CANCELLED.load(Ordering::Acquire),
        };
        assert!(altered.read(&mut buf).is_err());
    }
}

/// Call after acquiring the store lock. Capturing the epoch before reading the
/// request body also prevents a slow upload from crossing an account switch.
pub fn write_guard(h: &Hub, expected: u64) -> R<()> {
    let scope = lock(&h.cloud.space);
    if scope["switching"] == true {
        return Err("WORK_COPY_SWITCHING:工作副本正在切换".into());
    }
    if h.generation.load(Ordering::Acquire) != expected {
        return Err("WORK_COPY_CONFLICT:工作副本已变更".into());
    }
    let user = h.cloud.identity();
    if user_of(&scope) != user {
        return Err("WORK_COPY_CONFLICT:账号归属尚未确认".into());
    }
    Ok(())
}
