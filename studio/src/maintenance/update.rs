//! Signed native ZIP and installer transactions. Validate the native payload before swapping.
use super::*;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    io::{Read, Seek, SeekFrom},
    os::windows::{fs::MetadataExt, process::CommandExt},
    process::Command,
};

const EXECUTABLE: &str = "Fluent Studio.exe";
const MAX_ZIP: u64 = 1024 * 1024 * 1024;
const DELTA_INDEX: &str = ".fluent-delta.json";
const DELTA_BLOCK_SIZE: u64 = 64 * 1024;
const MAX_DELTA_PATCH: u64 = 16 * 1024 * 1024;
const MAX_DELTA_MANIFEST: u64 = 1024 * 1024;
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
fn is_hex64(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
fn matching_delta<'a>(release: &'a V, current: &str) -> Option<&'a V> {
    release["deltas"]
        .as_array()?
        .iter()
        .find(|item| s(&item["from"]) == current)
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
        is_hex64(digest)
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
    if !release["deltas"].is_null() {
        let deltas = release["deltas"]
            .as_array()
            .ok_or("差量更新清单无效")?;
        ensure(deltas.len() <= 12, "差量更新清单无效")?;
        let full_size = release["size"].as_u64().unwrap();
        let target_ver = version(ver);
        let mut seen_bases = HashSet::new();
        for delta in deltas {
            let from = s(&delta["from"]);
            ensure(
                version(from).is_some()
                    && version(from) < target_ver
                    && seen_bases.insert(from)
                    && is_hex64(s(&delta["sha256"]))
                    && delta["size"]
                        .as_u64()
                        .is_some_and(|v| v >= 100 && v < full_size),
                "差量更新清单无效",
            )?;
        }
    }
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
fn safe_target_path(dest: &Path, name: &str, size: u64, installer: bool) -> ResultOf<PathBuf> {
    if installer
        && matches!(
            name,
            "Uninstall Fluent Studio.exe"
                | ".fluent-install-files.json"
                | ".fluent-install-history.json"
                | "layout-file.ico"
                | "config-package.ico"
                | "fluentcampath.ico"
                | "resources/app.asar"
        )
    {
        if name == "resources/app.asar" {
            ensure(size < 16384, "兼容清单异常")?;
        }
        return Ok(dest.join(name));
    }
    secure_path(dest, name)
}
fn verify_staged_install(dest: &Path, release: &V, installer: bool) -> ResultOf<()> {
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
        let identity = read_json(&dest.join("resources/studio-runtime.json"));
        ensure(
            identity["runtime"] == "rust-webview2"
                && identity["version"] == release["version"]
                && dest.join("Uninstall Fluent Studio.exe").is_file()
                && dest.join(".fluent-install-files.json").is_file(),
            "安装程序不属于此版本的原生主端",
        )?;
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
    let installer = release["packageFormat"] == "installer";
    let file = if installer {
        ensure(len > 80, "安装包长度无效")?;
        file.seek(SeekFrom::End(-80)).map_err(err)?;
        let mut footer = [0u8; 80];
        file.read_exact(&mut footer).map_err(err)?;
        let offset = u64::from_le_bytes(footer[32..40].try_into().unwrap());
        let size = u64::from_le_bytes(footer[40..48].try_into().unwrap());
        ensure(
            &footer[..22] == b"FLUENT_STUDIO_SETUP_V1"
                && offset > 0
                && size > 100
                && offset.checked_add(size) == Some(len - 80),
            "安装包尾部无效",
        )?;
        file.seek(SeekFrom::Start(offset)).map_err(err)?;
        let inner = path.with_file_name("native-payload.zip");
        let mut out = fs::OpenOptions::new()
            .create_new(true)
            .read(true)
            .write(true)
            .open(&inner)
            .map_err(err)?;
        ensure(
            std::io::copy(&mut file.take(size), &mut out).map_err(err)? == size,
            "内部包长度不符",
        )?;
        out.rewind().map_err(err)?;
        let mut check = Sha256::new();
        std::io::copy(&mut out, &mut check).map_err(err)?;
        ensure(check.finalize()[..] == footer[48..], "内部包摘要不符")?;
        out
    } else {
        file
    };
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
        let size = entry.size();
        let path = safe_target_path(dest, name, size, installer)?;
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
    verify_staged_install(dest, release, installer)
}
struct DeltaFile {
    path: String,
    size: u64,
    sha256: String,
    changed: bool,
    blocks: Option<Vec<u64>>,
    patch_size: Option<u64>,
}
fn validate_delta_manifest(
    manifest: &V,
    release: &V,
    from: &str,
    dest: &Path,
) -> ResultOf<Vec<DeltaFile>> {
    ensure(
        manifest["schema"] == 1
            && manifest["from"] == from
            && manifest["version"] == release["version"],
        "差量包不适用于当前版本",
    )?;
    let files = manifest["files"].as_array().ok_or("差量包清单无效")?;
    ensure(
        !files.is_empty() && files.len() <= 9999,
        "差量包文件数量无效",
    )?;
    let installer = release["packageFormat"] == "installer";
    let mut seen = HashSet::new();
    let mut total = 0u64;
    let mut out = Vec::with_capacity(files.len());
    for entry in files {
        let rel = entry["path"].as_str().ok_or("差量包文件信息无效")?;
        let size = entry["size"].as_u64().ok_or("差量包文件信息无效")?;
        let sha = entry["sha256"].as_str().ok_or("差量包文件信息无效")?;
        let changed = entry["changed"].as_bool().ok_or("差量包文件信息无效")?;
        ensure(
            !rel.eq_ignore_ascii_case(DELTA_INDEX),
            "差量包包含保留文件名",
        )?;
        safe_target_path(dest, rel, size, installer)?;
        ensure(
            seen.insert(rel.to_ascii_lowercase()),
            "差量包包含重复路径",
        )?;
        ensure(is_hex64(sha) && size <= MAX_ZIP, "差量包文件信息无效")?;
        total = total
            .checked_add(size)
            .ok_or("差量包展开大小超出限制")?;
        ensure(total <= 2 * MAX_ZIP, "差量包展开大小超出限制")?;
        let (blocks, patch_size) = if entry.get("blocks").is_some_and(|v| !v.is_null()) {
            ensure(changed, "未变更文件不能包含差量块")?;
            let list = entry["blocks"].as_array().ok_or("差量块索引无效")?;
            let count = size.div_ceil(DELTA_BLOCK_SIZE);
            ensure(
                !list.is_empty() && (list.len() as u64) < count,
                "差量块索引无效",
            )?;
            let mut indices = Vec::with_capacity(list.len());
            let mut prev: Option<u64> = None;
            let mut patch = 0u64;
            for item in list {
                let b = item.as_u64().ok_or("差量块索引无效")?;
                ensure(
                    b < count && prev.is_none_or(|p| b > p),
                    "差量块索引无效",
                )?;
                let len = DELTA_BLOCK_SIZE.min(size - b * DELTA_BLOCK_SIZE);
                patch = patch.checked_add(len).ok_or("差量块大小超出限制")?;
                ensure(patch <= MAX_DELTA_PATCH, "差量块大小超出限制")?;
                prev = Some(b);
                indices.push(b);
            }
            (Some(indices), Some(patch))
        } else {
            (None, None)
        };
        out.push(DeltaFile {
            path: rel.to_owned(),
            size,
            sha256: sha.to_owned(),
            changed,
            blocks,
            patch_size,
        });
    }
    for f in &out {
        let lower = f.path.to_ascii_lowercase();
        let parts: Vec<&str> = lower.split('/').collect();
        for i in 1..parts.len() {
            let prefix = parts[..i].join("/");
            ensure(!seen.contains(&prefix), "差量包文件与目录冲突")?;
        }
    }
    Ok(out)
}
fn open_verified_delta_zip(
    delta_zip: &Path,
    delta: &V,
) -> ResultOf<(zip::ZipArchive<fs::File>, HashMap<String, (usize, u64)>, V)> {
    let mut file = fs::OpenOptions::new()
        .read(true)
        .open(delta_zip)
        .map_err(err)?;
    let len = file.metadata().map_err(err)?.len();
    ensure(
        len <= MAX_ZIP && delta["size"].as_u64() == Some(len),
        "差量包大小不符",
    )?;
    let mut hash = Sha256::new();
    std::io::copy(&mut file, &mut hash).map_err(err)?;
    ensure(
        s(&delta["sha256"]) == format!("{:x}", hash.finalize()),
        "差量包 SHA-256 校验失败",
    )?;
    file.rewind().map_err(err)?;
    let mut zip = zip::ZipArchive::new(file).map_err(err)?;
    ensure(zip.len() <= 10000, "差量包条目过多")?;
    let mut entries = HashMap::new();
    let mut lower_seen = HashSet::new();
    let mut manifest_entry = None;
    for i in 0..zip.len() {
        let entry = zip.by_index(i).map_err(err)?;
        let name = entry.name().to_owned();
        if entry.is_dir() {
            continue;
        }
        ensure(
            entry.is_file()
                && entry
                    .unix_mode()
                    .is_none_or(|v| matches!(v & 0xf000, 0 | 0x8000))
                && lower_seen.insert(name.to_ascii_lowercase()),
            "差量包含链接或重复文件",
        )?;
        let size = entry.size();
        if name.eq_ignore_ascii_case(DELTA_INDEX) {
            ensure(size <= MAX_DELTA_MANIFEST, "差量清单过大")?;
            manifest_entry = Some((i, size));
        } else {
            entries.insert(name, (i, size));
        }
    }
    let (midx, msize) = manifest_entry.ok_or("差量包缺少清单文件")?;
    let manifest: V = {
        let entry = zip.by_index(midx).map_err(err)?;
        let mut raw = Vec::new();
        entry
            .take(msize + 1)
            .read_to_end(&mut raw)
            .map_err(err)?;
        ensure(raw.len() as u64 == msize, "差量清单长度不符")?;
        serde_json::from_slice(&raw).map_err(err)?
    };
    Ok((zip, entries, manifest))
}
fn checked_base_file(install_dir: &Path, rel: &str, expected_size: u64) -> ResultOf<PathBuf> {
    let parts: Vec<&str> = rel.split('/').collect();
    let mut cur = install_dir.to_owned();
    for (i, part) in parts.iter().enumerate() {
        cur.push(part);
        let meta = cur.symlink_metadata().map_err(err)?;
        ensure(
            meta.file_attributes() & 0x400 == 0,
            "本地安装基线包含符号链接",
        )?;
        if i + 1 == parts.len() {
            ensure(
                meta.is_file() && meta.len() == expected_size,
                "本地安装与差量包所需的基线不同",
            )?;
        } else {
            ensure(meta.is_dir(), "本地安装与差量包所需的基线不同")?;
        }
    }
    Ok(cur)
}
fn materialize_delta(
    delta_zip: &Path,
    install_dir: &Path,
    release: &V,
    delta: &V,
    from: &str,
    dest: &Path,
    cancel: &AtomicBool,
) -> ResultOf<()> {
    let (mut zip, mut entries, manifest) = open_verified_delta_zip(delta_zip, delta)?;
    let files = validate_delta_manifest(&manifest, release, from, dest)?;
    let mut plan = Vec::with_capacity(files.len());
    for file in &files {
        let found = if file.changed {
            let (idx, zsize) = entries
                .remove(&file.path)
                .ok_or("差量包缺少变更文件")?;
            let expected = file.patch_size.unwrap_or(file.size);
            ensure(zsize == expected, "差量包变更文件大小不符")?;
            Some(idx)
        } else {
            None
        };
        plan.push(found);
    }
    ensure(entries.is_empty(), "差量包包含未声明文件")?;
    let installer = release["packageFormat"] == "installer";
    fs::create_dir(dest).map_err(err)?;
    let mut buf = vec![0u8; DELTA_BLOCK_SIZE as usize];
    for (file, zip_idx) in files.iter().zip(plan.into_iter()) {
        ensure(!cancel.load(Ordering::Acquire), "更新已取消")?;
        let target = safe_target_path(dest, &file.path, file.size, installer)?;
        fs::create_dir_all(target.parent().ok_or("更新路径为空")?).map_err(err)?;
        let mut output = fs::File::create_new(&target).map_err(err)?;
        let mut hash = Sha256::new();
        let mut written = 0u64;
        if let Some(ref indices) = file.blocks {
            let idx = zip_idx.ok_or("差量包缺少补丁数据")?;
            let patch_size = file.patch_size.ok_or("差量补丁大小无效")?;
            let patch = {
                let entry = zip.by_index(idx).map_err(err)?;
                let mut data = Vec::with_capacity(patch_size as usize);
                entry
                    .take(MAX_DELTA_PATCH + 1)
                    .read_to_end(&mut data)
                    .map_err(err)?;
                ensure(data.len() as u64 == patch_size, "差量补丁长度不符")?;
                data
            };
            let base_path = checked_base_file(install_dir, &file.path, file.size)?;
            let mut base = fs::File::open(base_path).map_err(err)?;
            let mut offset = 0u64;
            let mut block = 0u64;
            let mut next = 0usize;
            let mut pos = 0usize;
            while offset < file.size {
                ensure(!cancel.load(Ordering::Acquire), "更新已取消")?;
                let len = DELTA_BLOCK_SIZE.min(file.size - offset) as usize;
                let slice = if next < indices.len() && indices[next] == block {
                    let end = pos
                        .checked_add(len)
                        .filter(|&e| e <= patch.len())
                        .ok_or("差量补丁越界")?;
                    let s = &patch[pos..end];
                    pos = end;
                    next += 1;
                    s
                } else {
                    base.seek(SeekFrom::Start(offset)).map_err(err)?;
                    base.read_exact(&mut buf[..len]).map_err(err)?;
                    &buf[..len]
                };
                output.write_all(slice).map_err(err)?;
                hash.update(slice);
                written += len as u64;
                offset += len as u64;
                block += 1;
            }
            ensure(
                pos == patch.len() && next == indices.len(),
                "差量补丁未使用完整",
            )?;
        } else if let Some(idx) = zip_idx {
            let mut entry = zip.by_index(idx).map_err(err)?;
            loop {
                ensure(!cancel.load(Ordering::Acquire), "更新已取消")?;
                let n = entry.read(&mut buf).map_err(err)?;
                if n == 0 {
                    break;
                }
                written += n as u64;
                ensure(written <= file.size, "差量文件过大")?;
                output.write_all(&buf[..n]).map_err(err)?;
                hash.update(&buf[..n]);
            }
        } else {
            let base_path = checked_base_file(install_dir, &file.path, file.size)?;
            let mut base = fs::File::open(base_path).map_err(err)?;
            loop {
                ensure(!cancel.load(Ordering::Acquire), "更新已取消")?;
                let n = base.read(&mut buf).map_err(err)?;
                if n == 0 {
                    break;
                }
                written += n as u64;
                ensure(written <= file.size, "基线文件过大")?;
                output.write_all(&buf[..n]).map_err(err)?;
                hash.update(&buf[..n]);
            }
        }
        ensure(
            written == file.size && format!("{:x}", hash.finalize()) == file.sha256,
            "差量包文件完整性校验失败",
        )?;
    }
    verify_staged_install(dest, release, installer)
}
fn collect_staged_files(root: &Path, dir: &Path, out: &mut HashSet<String>) -> ResultOf<()> {
    for entry in fs::read_dir(dir).map_err(err)? {
        let entry = entry.map_err(err)?;
        let path = entry.path();
        let meta = path.symlink_metadata().map_err(err)?;
        ensure(
            meta.file_attributes() & 0x400 == 0,
            "暂存更新目录包含符号链接",
        )?;
        if meta.is_dir() {
            collect_staged_files(root, &path, out)?;
        } else if meta.is_file() {
            let rel = path
                .strip_prefix(root)
                .map_err(err)?
                .to_string_lossy()
                .replace('\\', "/");
            ensure(out.insert(rel), "暂存更新目录包含重复路径")?;
        } else {
            return Err("暂存更新目录包含不支持的文件类型".into());
        }
    }
    Ok(())
}
fn verify_staged_delta(delta_zip: &Path, staged: &Path, release: &V, from: &str) -> ResultOf<()> {
    let delta = matching_delta(release, from).ok_or("未找到匹配的差量包信息")?;
    let (_, _, manifest) = open_verified_delta_zip(delta_zip, delta)?;
    let files = validate_delta_manifest(&manifest, release, from, staged)?;
    ensure(regular(staged), "暂存更新目录无效")?;
    let mut actual = HashSet::new();
    collect_staged_files(staged, staged, &mut actual)?;
    ensure(actual.len() == files.len(), "暂存更新文件数量不符")?;
    let installer = release["packageFormat"] == "installer";
    for file in &files {
        ensure(actual.remove(&file.path), "暂存更新缺少文件")?;
        let target = safe_target_path(staged, &file.path, file.size, installer)?;
        let meta = target.symlink_metadata().map_err(err)?;
        ensure(
            meta.file_attributes() & 0x400 == 0
                && meta.is_file()
                && meta.len() == file.size
                && hash_file(&target)? == file.sha256,
            "暂存更新文件校验失败",
        )?;
    }
    ensure(actual.is_empty(), "暂存更新包含未声明文件")?;
    verify_staged_install(staged, release, installer)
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
fn validate_download_descriptor(
    descriptor: &V,
    release: &V,
    delta: Option<(&str, &V)>,
) -> ResultOf<String> {
    let url = url::Url::parse(s(&descriptor["url"])).map_err(err)?;
    let expires = timestamp(&descriptor["expiresAt"]);
    let (expected_path, expected_size, expected_sha) = if let Some((from, d)) = delta {
        ensure(descriptor["from"] == from, "下载直连信息与签名清单不符")?;
        (
            format!(
                "/fluentstudio/releases/lts/win32/x64/{}/delta/{}/{}.zip",
                s(&release["version"]),
                from,
                s(&d["sha256"])
            ),
            &d["size"],
            &d["sha256"],
        )
    } else {
        (
            format!(
                "/fluentstudio/releases/lts/win32/x64/{}/{}.{}",
                s(&release["version"]),
                s(&release["sha256"]),
                if release["packageFormat"] == "installer" {
                    "exe"
                } else {
                    "zip"
                }
            ),
            &release["size"],
            &release["sha256"],
        )
    };
    ensure(
        url.scheme() == "https"
            && url.host_str() == Some("cn-nb2.rains3.com")
            && url.username().is_empty()
            && url.password().is_none()
            && url.port().is_none()
            && url.fragment().is_none()
            && url.path() == expected_path
            && descriptor["version"] == release["version"]
            && &descriptor["size"] == expected_size
            && &descriptor["sha256"] == expected_sha
            && expires > now()
            && expires <= now() + 900000,
        "下载直连信息与签名清单不符",
    )?;
    Ok(url.to_string())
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
    validate_download_descriptor(&descriptor, release, None)
}
fn download_delta_url(release: &V, delta: &V, from: &str, api: &str) -> ResultOf<String> {
    let res = cloud::client()?
        .get(format!(
            "{api}/v1/client/releases/download-link?version={}&from={from}",
            s(&release["version"])
        ))
        .timeout(Duration::from_secs(15))
        .send()
        .map_err(err)?;
    if !res.status().is_success()
        || !res
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.contains("application/json"))
    {
        return Err("差量更新直连不可用".into());
    }
    let descriptor = read_response(res, 16384)?;
    validate_download_descriptor(&descriptor, release, Some((from, delta)))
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
    fn download_to_file(
        &self,
        h: &Hub,
        url: &str,
        dest: &Path,
        total: u64,
        expected_sha256: &str,
    ) -> ResultOf<()> {
        self.patch(
            h,
            json!({"phase":"downloading","canCancel":true,"downloadedBytes":0,"progress":0,"totalBytes":total,"error":""}),
        );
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
        let mut output = fs::File::create_new(dest).map_err(err)?;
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
        ensure(hash_file(dest)? == expected_sha256, "更新包校验失败")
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
            let mut staged_delta = false;
            if let Some(delta) = matching_delta(&release, VERSION) {
                let delta_zip = transaction.join("delta.zip");
                let staged = transaction.join("new");
                let delta_result = (|| -> ResultOf<()> {
                    let total = delta["size"].as_u64().ok_or("差量包大小无效")?;
                    let sha = s(&delta["sha256"]);
                    let url = download_delta_url(&release, delta, VERSION, &h.cloud.api)?;
                    self.download_to_file(h, &url, &delta_zip, total, sha)?;
                    ensure(!self.cancel.load(Ordering::Acquire), "更新已取消")?;
                    materialize_delta(
                        &delta_zip,
                        root,
                        &release,
                        delta,
                        VERSION,
                        &staged,
                        &self.cancel,
                    )
                })();
                if delta_result.is_ok() {
                    staged_delta = true;
                } else {
                    if self.cancel.load(Ordering::Acquire) {
                        return Err("更新已取消".into());
                    }
                    let _ = fs::remove_file(&delta_zip);
                    if regular(&staged) {
                        let _ = fs::remove_dir_all(&staged);
                    }
                }
            }
            if !staged_delta {
                let total = release["size"].as_u64().unwrap();
                let url = download_url(&release, &h.cloud.api)?;
                self.download_to_file(
                    h,
                    &url,
                    &transaction.join("package.zip"),
                    total,
                    s(&release["sha256"]),
                )?;
            }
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
        if tx.join("package.zip").is_file() {
            extract(
                &tx.join("package.zip"),
                &release,
                &tx.join("new"),
                &AtomicBool::new(false),
            )?;
        } else if tx.join("delta.zip").is_file() {
            verify_staged_delta(&tx.join("delta.zip"), &tx.join("new"), &release, VERSION)?;
        } else {
            return Err("缺少更新包文件".into());
        }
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
        let _ = fs::remove_file(tx.join("delta.zip"));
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
    fn sha_hex(bytes: &[u8]) -> String {
        let mut h = Sha256::new();
        h.update(bytes);
        format!("{:x}", h.finalize())
    }
    fn make_delta_zip(path: &Path, entries: &[(&str, &[u8])]) -> (u64, String) {
        use std::io::Write;
        let file = fs::File::create(path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let opts = zip::write::SimpleFileOptions::default();
        for (name, data) in entries {
            writer.start_file(*name, opts).unwrap();
            writer.write_all(data).unwrap();
        }
        writer.finish().unwrap();
        let len = fs::metadata(path).unwrap().len();
        (len, hash_file(path).unwrap())
    }
    #[test]
    fn signed_validates_deltas() {
        let key = SigningKey::from_bytes(&[7; 32]);
        let public = key
            .verifying_key()
            .to_public_key_pem(LineEnding::LF)
            .unwrap();
        let api = "https://update.invalid";
        let sign = |deltas: V| {
            let mut v = json!({
                "payload": {
                    "version": "99.1.2",
                    "platform": "win32",
                    "arch": "x64",
                    "channel": "lts",
                    "notes": "local",
                    "runtime": "rust-webview2",
                    "packageFormat": "installer",
                    "size": 10000,
                    "sha256": "a".repeat(64),
                    "publishedAt": now(),
                    "url": format!("{api}/v1/client/releases/download?version=99.1.2"),
                    "deltas": deltas
                }
            });
            v["signature"] = json!(STANDARD.encode(
                key.sign(&serde_json::to_vec(&v["payload"]).unwrap())
                    .to_bytes()
            ));
            v
        };
        assert!(signed(
            &sign(json!([
                {"from": "99.1.1", "size": 2000, "sha256": "b".repeat(64)},
                {"from": "99.1.0", "size": 3000, "sha256": "c".repeat(64)}
            ])),
            api,
            &public
        )
        .is_ok());
        assert!(signed(&sign(json!([])), api, &public).is_ok());
        // duplicate from
        assert!(signed(
            &sign(json!([
                {"from": "99.1.1", "size": 2000, "sha256": "b".repeat(64)},
                {"from": "99.1.1", "size": 2500, "sha256": "c".repeat(64)}
            ])),
            api,
            &public
        )
        .is_err());
        // from >= version
        assert!(signed(
            &sign(json!([{"from": "99.1.2", "size": 2000, "sha256": "b".repeat(64)}])),
            api,
            &public
        )
        .is_err());
        assert!(signed(
            &sign(json!([{"from": "99.2.0", "size": 2000, "sha256": "b".repeat(64)}])),
            api,
            &public
        )
        .is_err());
        // bad sha256
        assert!(signed(
            &sign(json!([{"from": "99.1.1", "size": 2000, "sha256": "B".repeat(64)}])),
            api,
            &public
        )
        .is_err());
        assert!(signed(
            &sign(json!([{"from": "99.1.1", "size": 2000, "sha256": "short"}])),
            api,
            &public
        )
        .is_err());
        // size >= full_size or < 100
        assert!(signed(
            &sign(json!([{"from": "99.1.1", "size": 10000, "sha256": "b".repeat(64)}])),
            api,
            &public
        )
        .is_err());
        assert!(signed(
            &sign(json!([{"from": "99.1.1", "size": 99, "sha256": "b".repeat(64)}])),
            api,
            &public
        )
        .is_err());
        // > 12 entries
        let too_many: Vec<V> = (0..13)
            .map(|i| json!({"from": format!("98.0.{i}"), "size": 200, "sha256": "b".repeat(64)}))
            .collect();
        assert!(signed(&sign(json!(too_many)), api, &public).is_err());
        // non-array
        assert!(signed(&sign(json!({"from": "99.1.1"})), api, &public).is_err());
    }
    #[test]
    fn download_descriptor_validates_full_and_delta() {
        let full_sha = "a".repeat(64);
        let delta_sha = "b".repeat(64);
        let release = json!({
            "version": "2.15.4",
            "packageFormat": "installer",
            "size": 100000,
            "sha256": full_sha
        });
        let delta = json!({"from": "2.15.3", "size": 20000, "sha256": delta_sha});
        let exp = now() + 300_000;
        let full_desc = json!({
            "version": "2.15.4",
            "size": 100000,
            "sha256": full_sha,
            "expiresAt": exp,
            "url": format!("https://cn-nb2.rains3.com/fluentstudio/releases/lts/win32/x64/2.15.4/{full_sha}.exe?sig=1")
        });
        assert!(validate_download_descriptor(&full_desc, &release, None).is_ok());

        let delta_desc = json!({
            "version": "2.15.4",
            "from": "2.15.3",
            "size": 20000,
            "sha256": delta_sha,
            "expiresAt": exp,
            "url": format!("https://cn-nb2.rains3.com/fluentstudio/releases/lts/win32/x64/2.15.4/delta/2.15.3/{delta_sha}.zip?sig=1")
        });
        assert!(
            validate_download_descriptor(&delta_desc, &release, Some(("2.15.3", &delta))).is_ok()
        );

        let mut bad = delta_desc.clone();
        bad["from"] = json!("2.15.2");
        assert!(validate_download_descriptor(&bad, &release, Some(("2.15.3", &delta))).is_err());

        let mut bad = delta_desc.clone();
        bad["url"] = json!(format!("https://cn-nb2.rains3.com/fluentstudio/releases/lts/win32/x64/2.15.4/delta/2.15.2/{delta_sha}.zip"));
        assert!(validate_download_descriptor(&bad, &release, Some(("2.15.3", &delta))).is_err());

        let mut bad = delta_desc.clone();
        bad["sha256"] = json!("c".repeat(64));
        assert!(validate_download_descriptor(&bad, &release, Some(("2.15.3", &delta))).is_err());

        let mut bad = delta_desc.clone();
        bad["expiresAt"] = json!(now() - 1000);
        assert!(validate_download_descriptor(&bad, &release, Some(("2.15.3", &delta))).is_err());

        let mut bad = delta_desc;
        bad["url"] = json!(format!("https://evil.invalid/fluentstudio/releases/lts/win32/x64/2.15.4/delta/2.15.3/{delta_sha}.zip"));
        assert!(validate_download_descriptor(&bad, &release, Some(("2.15.3", &delta))).is_err());
    }
    #[test]
    fn materialize_delta_reconstructs_unchanged_changed_and_block_patched_files() {
        let dir = env::current_dir()
            .unwrap()
            .join("target")
            .join(format!("delta-test-{}", Uuid::new_v4()));
        let base_dir = dir.join("base");
        let staged = dir.join("staged");
        let target_ver = "99.2.0";
        let from_ver = "99.1.0";

        let block_sz = DELTA_BLOCK_SIZE as usize;
        let mut old_exe = vec![0x11u8; 160 * 1024];
        old_exe[0] = b'M';
        old_exe[1] = b'Z';
        let mut new_exe = old_exe.clone();
        new_exe[block_sz..2 * block_sz].fill(0x22u8);
        let patch_block = new_exe[block_sz..2 * block_sz].to_vec();

        let unchanged = b"unchanged binary payload".repeat(32);
        let old_html = b"<html>old</html>".to_vec();
        let new_html = b"<html>new</html>".to_vec();
        let old_rt = json!({"runtime":"rust-webview2","version":from_ver})
            .to_string()
            .into_bytes();
        let new_rt = json!({"runtime":"rust-webview2","version":target_ver})
            .to_string()
            .into_bytes();
        let config_bytes = KEY.as_bytes().to_vec();
        let asar_bytes = b"asar-meta".to_vec();
        let uninstall_bytes = b"MZuninstall".to_vec();
        let install_files_bytes = b"[]".to_vec();

        for (rel, data) in [
            (EXECUTABLE, old_exe.as_slice()),
            ("resources/config.json", config_bytes.as_slice()),
            ("resources/dist/index.html", old_html.as_slice()),
            ("resources/studio-runtime.json", old_rt.as_slice()),
            ("resources/unchanged.bin", unchanged.as_slice()),
            ("resources/app.asar", asar_bytes.as_slice()),
            ("Uninstall Fluent Studio.exe", uninstall_bytes.as_slice()),
            (".fluent-install-files.json", install_files_bytes.as_slice()),
        ] {
            let p = base_dir.join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, data).unwrap();
        }

        let manifest = json!({
            "schema": 1,
            "from": from_ver,
            "version": target_ver,
            "files": [
                {"path": EXECUTABLE, "size": new_exe.len(), "sha256": sha_hex(&new_exe), "changed": true, "blocks": [1]},
                {"path": "resources/config.json", "size": config_bytes.len(), "sha256": sha_hex(&config_bytes), "changed": false},
                {"path": "resources/dist/index.html", "size": new_html.len(), "sha256": sha_hex(&new_html), "changed": true},
                {"path": "resources/studio-runtime.json", "size": new_rt.len(), "sha256": sha_hex(&new_rt), "changed": true},
                {"path": "resources/unchanged.bin", "size": unchanged.len(), "sha256": sha_hex(&unchanged), "changed": false},
                {"path": "resources/app.asar", "size": asar_bytes.len(), "sha256": sha_hex(&asar_bytes), "changed": false},
                {"path": "Uninstall Fluent Studio.exe", "size": uninstall_bytes.len(), "sha256": sha_hex(&uninstall_bytes), "changed": false},
                {"path": ".fluent-install-files.json", "size": install_files_bytes.len(), "sha256": sha_hex(&install_files_bytes), "changed": false}
            ]
        });
        let manifest_bytes = serde_json::to_vec(&manifest).unwrap();
        let delta_zip = dir.join("delta.zip");
        let (dsize, dsha) = make_delta_zip(
            &delta_zip,
            &[
                (DELTA_INDEX, &manifest_bytes),
                (EXECUTABLE, &patch_block),
                ("resources/dist/index.html", &new_html),
                ("resources/studio-runtime.json", &new_rt),
            ],
        );
        let delta = json!({"from": from_ver, "size": dsize, "sha256": dsha});
        let release = json!({
            "version": target_ver,
            "packageFormat": "installer",
            "deltas": [delta.clone()]
        });

        materialize_delta(
            &delta_zip,
            &base_dir,
            &release,
            &delta,
            from_ver,
            &staged,
            &AtomicBool::new(false),
        )
        .unwrap();
        assert_eq!(fs::read(staged.join(EXECUTABLE)).unwrap(), new_exe);
        assert_eq!(
            fs::read(staged.join("resources/dist/index.html")).unwrap(),
            new_html
        );
        assert_eq!(
            fs::read(staged.join("resources/unchanged.bin")).unwrap(),
            unchanged
        );
        verify_staged_delta(&delta_zip, &staged, &release, from_ver).unwrap();

        // Tampered staged file must fail verification
        fs::write(staged.join("resources/unchanged.bin"), b"tampered").unwrap();
        assert!(verify_staged_delta(&delta_zip, &staged, &release, from_ver).is_err());
        fs::write(staged.join("resources/unchanged.bin"), &unchanged).unwrap();

        // Extra undeclared file in staged must fail verification
        fs::write(staged.join("resources/extra.bin"), b"x").unwrap();
        assert!(verify_staged_delta(&delta_zip, &staged, &release, from_ver).is_err());
        fs::remove_file(staged.join("resources/extra.bin")).unwrap();

        // Mutated local baseline must fail materialization
        fs::write(base_dir.join("resources/unchanged.bin"), vec![0x99u8; unchanged.len()]).unwrap();
        let staged_bad = dir.join("staged-bad");
        assert!(materialize_delta(
            &delta_zip,
            &base_dir,
            &release,
            &delta,
            from_ver,
            &staged_bad,
            &AtomicBool::new(false),
        )
        .is_err());

        // Extra undeclared file in delta.zip must fail
        let extra_zip = dir.join("extra.zip");
        let (esize, esha) = make_delta_zip(
            &extra_zip,
            &[
                (DELTA_INDEX, &manifest_bytes),
                (EXECUTABLE, &patch_block),
                ("resources/dist/index.html", &new_html),
                ("resources/studio-runtime.json", &new_rt),
                ("resources/surprise.bin", b"boo"),
            ],
        );
        let extra_delta = json!({"from": from_ver, "size": esize, "sha256": esha});
        assert!(materialize_delta(
            &extra_zip,
            &base_dir,
            &release,
            &extra_delta,
            from_ver,
            &dir.join("staged-extra"),
            &AtomicBool::new(false),
        )
        .is_err());

        // Disallowed paths and invalid blocks must fail manifest validation
        for bad_path in ["../escape", "resources/node.exe"] {
            let bad_m = json!({
                "schema": 1,
                "from": from_ver,
                "version": target_ver,
                "files": [{"path": bad_path, "size": 1, "sha256": sha_hex(b"x"), "changed": true}]
            });
            assert!(validate_delta_manifest(&bad_m, &release, from_ver, &staged).is_err());
        }
        for bad_blocks in [json!([1, 1]), json!([2, 1]), json!([3]), json!([0, 1, 2])] {
            let bad_m = json!({
                "schema": 1,
                "from": from_ver,
                "version": target_ver,
                "files": [{"path": EXECUTABLE, "size": new_exe.len(), "sha256": sha_hex(&new_exe), "changed": true, "blocks": bad_blocks}]
            });
            assert!(validate_delta_manifest(&bad_m, &release, from_ver, &staged).is_err());
        }

        if dir
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("delta-test-")
        {
            let _ = fs::remove_dir_all(dir);
        }
    }
}
