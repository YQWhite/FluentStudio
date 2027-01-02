//! Compatible fluentconfig v1 and fluentlayout v1–3 containers.
//! Only materialize verified, manifest-declared files into a private staging tree.
use super::*;
use std::{
    collections::BTreeSet,
    io::{Cursor, Read},
};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

fn secret(key: &str) -> bool {
    re!(r"(?:token|password|passwd|secret|credential|apikey|smtp)").is_match(key)
        || matches!(
            key,
            "auth"
                | "authorization"
                | "cookie"
                | "session"
                | "sessionid"
                | "bearer"
                | "privatekey"
                | "accesskey"
                | "accountsession"
        )
}
fn normalized(k: &str) -> String {
    k.chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|x| x.to_ascii_lowercase())
        .collect()
}
/// Query parameter ordering and template braces matter to match-data URLs. Drop
/// just the credential-bearing pairs rather than re-encoding the whole string.
pub(crate) fn public_url(value:&str)->String{
    if value.is_empty(){return String::new()}
    let mut result=value.to_string();
    if let Some((scheme,rest))=value.split_once("://"){
        let end=rest.find(['/','?','#']).unwrap_or(rest.len());
        if let Some((_,host))=rest[..end].rsplit_once('@'){
            result=format!("{scheme}://{host}{}",&rest[end..]);
        }
    }
    fn clean(part:&str)->String{
        part.split('&').filter(|pair|{
            let key=pair.split('=').next().unwrap_or_default();
            let name=decode(key).unwrap_or_else(|_|key.to_owned());
            let k=normalized(&name);
            !secret(&k)&&!matches!(k.as_str(),"pass"|"pwd"|"key"|"signature"|"sig"|"push"|"streamkey"|"xamzsignature"|"xamzcredential"|"xgoogsignature"|"xgoogcredential"|"clientkey"|"accesskeyid"|"securitykey"|"authorizationcode"|"authkey"|"passphrase")
        }).collect::<Vec<_>>().join("&")
    }
    let (base,fragment)=result.split_once('#').map_or((result.as_str(),""),|(base,f)|(base,f));
    let (base,query)=base.split_once('?').map_or((base,""),|(base,q)|(base,q));
    let mut out=base.to_string();
    let q=clean(query);if !q.is_empty(){out.push('?');out.push_str(&q)}
    let frag=if let Some((route,params))=fragment.split_once('?'){
        let rest=clean(params);if rest.is_empty(){route.to_owned()}else{format!("{route}?{rest}")}
    }else{clean(fragment)};
    if !frag.is_empty(){out.push('#');out.push_str(&frag)}
    out
}
fn strip(v: &mut V, field: &str, root: bool, local: bool) {
    if let V::Object(map) = v {
        map.retain(|k, v| {
            let key = normalized(k);
            if reserved(k)
                || secret(&key)
                || root
                    && matches!(
                        key.as_str(),
                        "gsikey"
                            | "accesskeyid"
                            | "machineid"
                            | "deviceid"
                            | "account"
                            | "accountid"
                            | "accountkey"
                            | "loginid"
                            | "email"
                            | "cache"
                    )
            {
                return false;
            }
            if local
                && root
                && (matches!(
                    key.as_str(),
                    "gsi"
                        | "replaycontrol"
                        | "obs"
                        | "obswebsocket"
                        | "workspacecontext"
                        | "cloudsyncstate"
                        | "workspacesyncstate"
                        | "diagnostics"
                        | "performancediagnostics"
                        | "observerconfigowner"
                ) || k.trim_end_matches('_') == "_fluentMigrationPreserved")
            {
                return false;
            }
            if local && field=="output"&&k=="displayId"{
                *v=json!("");
            }else if v.is_string()&&(key.ends_with("url")||s(v).starts_with("https://")||s(v).starts_with("http://")) {
                let safe=public_url(s(v));
                if safe!=s(v){*v=json!(safe)}
            } else if !(field == "studio" && k == "values") {
                strip(v, k, k == "configuration", local)
            }
            true
        })
    } else if let V::Array(a) = v {
        for item in a {
            strip(item, "", false, local)
        }
    }
}
pub(super) fn portable(mut v: V) -> V {
    strip(&mut v, "", true, true);
    v
}

pub(super) fn decode(value: &str) -> R<String> {
    let mut out = Vec::with_capacity(value.len());
    let mut bytes = value.bytes();
    while let Some(b) = bytes.next() {
        if b == b'%' {
            let mut nibble = || {
                bytes
                    .next()
                    .and_then(|x| (x as char).to_digit(16))
                    .ok_or("无效路径编码")
            };
            out.push((16 * nibble()? + nibble()?) as u8)
        } else {
            out.push(b)
        }
    }
    String::from_utf8(out).map_err(err)
}
fn ext(path: &str) -> String {
    path.rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default()
}
fn allowed(extension: &str, layouts: bool) -> bool {
    matches!(
        extension,
        "png"
            | "jpg"
            | "jpeg"
            | "webp"
            | "svg"
            | "ttf"
            | "otf"
            | "woff"
            | "woff2"
            | "wav"
            | "mp3"
            | "ogg"
            | "flac"
            | "m4a"
    ) || !layouts && matches!(extension, "gif" | "avif" | "bmp" | "ico")
}
fn relative(path: &str, layouts: bool) -> R<String> {
    let name = if layouts {
        decode(path.strip_prefix('/').ok_or("布局素材路径无效")?)?
    } else {
        path.to_string()
    };
    let parts: Vec<_> = name.split('/').collect();
    check!(
        (layouts && matches!(parts[0], "assets" | "uploads") || !layouts && parts[0] == "uploads")
            && allowed(&ext(&name), layouts),
        "素材格式或路径无效"
    );
    check!(
        parts.len() >= 2 && (layouts || parts.len() <= 6 && name.len() <= 240),
        "素材路径超出范围"
    );
    for p in parts {
        check!(
            !p.is_empty()
                && p != "."
                && p != ".."
                && !p.ends_with(['.', ' '])
                && !re!(r"(?i)^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)").is_match(p),
            "素材路径无效"
        );
        check!(
            if layouts {
                re!(r"^[A-Za-z0-9_.-]+$").is_match(p)
            } else {
                re!(r"^[A-Za-z0-9][A-Za-z0-9._ -]{0,127}$").is_match(p)
            },
            "素材路径含非法字符"
        );
    }
    Ok(name)
}
pub(super) fn no_link(path: &Path) -> R<()> {
    let m = fs::symlink_metadata(path).map_err(err)?;
    check!(!m.is_symlink(), "素材路径包含符号链接");
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        check!(m.file_attributes() & 0x400 == 0, "素材路径包含重解析点");
    }
    Ok(())
}
fn scan(dir: &Path, rel: &str, out: &mut BTreeSet<String>) -> R<()> {
    no_link(dir)?;
    for file in fs::read_dir(dir).map_err(err)? {
        let file = file.map_err(err)?;
        let path = file.path();
        no_link(&path)?;
        let name = format!("{rel}/{}", file.file_name().to_string_lossy());
        if path.is_dir() {
            check!(name.len() < 1024, "素材目录过深");
            scan(&path, &name, out)?;
        } else if allowed(&ext(&name), false) {
            relative(&name, false)?;
            out.insert(name);
        }
    }
    Ok(())
}
fn tokens() -> &'static Regex {
    re!(r#"(?i)https?://[^\s"'()<>]+|//[^\s"'()<>]+|/(?:uploads|assets)/[A-Za-z0-9_%./-]+"#)
}
fn refs(v: &V, layouts: bool, css: bool, out: &mut BTreeSet<String>) -> R<()> {
    match v {
        V::Object(map) => {
            for (k, x) in map {
                refs(x, layouts, k == "css", out)?
            }
        }
        V::Array(list) => {
            for x in list {
                refs(x, layouts, false, out)?
            }
        }
        V::String(value) if layouts || css => {
            for t in tokens().find_iter(value) {
                let x = t.as_str();
                if layouts && (x.starts_with("/uploads/") || x.starts_with("/assets/")) {
                    out.insert(x.into());
                } else if x.starts_with("/uploads/") && allowed(&ext(x), false) {
                    out.insert(decode(&x[1..])?);
                }
            }
        }
        V::String(value) if value.starts_with("/uploads/") && allowed(&ext(value), false) => {
            out.insert(decode(&value[1..])?);
        }
        _ => {}
    }
    Ok(())
}
fn rewrite(v: &mut V, paths: &HashMap<String, String>) {
    match v {
        V::Array(items) => {
            for x in items {
                rewrite(x, paths)
            }
        }
        V::Object(map) => {
            for x in map.values_mut() {
                rewrite(x, paths)
            }
        }
        V::String(t) => {
            *t = tokens()
                .replace_all(t, |c: &regex::Captures| {
                    paths.get(&c[0]).cloned().unwrap_or_else(|| c[0].to_owned())
                })
                .into_owned()
        }
        _ => {}
    }
}
struct Budget {
    single: usize,
    total: usize,
    assets: usize,
    entries: usize,
    manifest: usize,
}
impl Budget {
    fn new(layouts: bool) -> Self {
        if layouts {
            Self {
                single: 32 * MIB,
                total: 256 * MIB,
                assets: 6000,
                entries: 3001,
                manifest: 16 * MIB,
            }
        } else {
            Self {
                single: 64 * MIB,
                total: 512 * MIB,
                assets: 5000,
                entries: 5002,
                manifest: 4 * MIB,
            }
        }
    }
}
fn add(zip: &mut ZipWriter<Cursor<Vec<u8>>>, name: &str, data: &[u8]) -> R<()> {
    let method = if name.ends_with(".json") || name.ends_with(".svg") {
        zip::CompressionMethod::Deflated
    } else {
        zip::CompressionMethod::Stored
    };
    zip.start_file(
        name,
        SimpleFileOptions::default().compression_method(method),
    )
    .map_err(err)?;
    zip.write_all(data).map_err(err)
}
impl Store {
    pub fn export(&self, layouts: bool, query: &V) -> R<Vec<u8>> {
        self.writable()?;
        let mut zip = ZipWriter::new(Cursor::new(vec![]));
        let mut manifest;
        let mut paths = BTreeSet::new();
        let mut expanded = 0usize;
        let limits = Budget::new(layouts);
        if layouts {
            let lib = Self::clean_layouts(self.layout_list());
            let mut chosen = vec![];
            for id in query["ids"]
                .as_str()
                .unwrap_or(s(&lib["activeId"]))
                .split(',')
            {
                let item = arr(&lib["items"])
                    .iter()
                    .find(|x| x["id"] == id)
                    .ok_or("布局不存在")?;
                if chosen.contains(item) {
                    continue;
                }
                refs(&item["configuration"], true, false, &mut paths)?;
                chosen.push(item.clone());
            }
            manifest = json!({"format":"fluent-studio-layouts","version":3,"layouts":chosen});
        } else {
            let snapshot = self.portable_snapshot();
            let mut settings = serde_json::to_vec_pretty(&snapshot).map_err(err)?;
            settings.push(b'\n');
            check!(settings.len() <= 16 * MIB, "配置 JSON 超过 16 MiB");
            scan(&self.data.join("uploads"), "uploads", &mut paths)?;
            let mut used = BTreeSet::new();
            refs(&snapshot, false, false, &mut used)?;
            for u in used {
                check!(paths.contains(&u), format!("配置引用的上传素材不存在 /{u}"));
            }
            expanded = settings.len();
            add(&mut zip, "settings.json", &settings)?;
            manifest = json!({"format":"fluent-studio-complete-config","version":1,"settingsSha256":hash(&settings)});
            if let Some(r) = self.extras.get("replay") {
                manifest["replay"] = r.clone()
            }
        }
        check!(paths.len() <= limits.assets, "配置素材数量超出限制");
        let mut assets = vec![];
        let mut names = HashSet::new();
        for p in paths {
            let rel = relative(&p, layouts)?;
            let root = if rel.starts_with("assets/") {
                &self.dist
            } else {
                &self.data
            };
            let path = root.join(&rel);
            no_link(&path).map_err(|e| format!("{rel} {e}"))?;
            check!(
                path.canonicalize().map_err(err)?.starts_with(
                    root.join(rel.split('/').next().unwrap())
                        .canonicalize()
                        .map_err(err)?
                ),
                "无效素材路径"
            );
            let size = fs::metadata(&path).map_err(err)?.len() as usize;
            check!(
                size <= limits.single && size >= 4 && expanded + size <= limits.total,
                format!("素材 {p} 超过配置包容量限制")
            );
            let bytes = fs::read(path).map_err(err)?;
            let ext = ext(&p);
            check!(
                bytes.len() == size && media::inspect(&ext, &bytes),
                format!("素材内容与格式不符 {p}")
            );
            let digest = hash(&bytes);
            let entry = format!("assets/{digest}.{ext}");
            if names.insert(entry.clone()) {
                check!(
                    names.len() + if layouts { 1 } else { 2 } <= limits.entries,
                    "归档条目超过容量限制"
                );
                add(&mut zip, &entry, &bytes)?;
                expanded += size;
            } else if !layouts {
                expanded += size;
            }
            assets.push(json!({"entry":entry,"path":p,"size":size,"sha256":digest}));
        }
        manifest["assets"] = V::Array(assets);
        let data = serde_json::to_vec(&manifest).map_err(err)?;
        check!(
            data.len() <= limits.manifest && expanded + data.len() <= limits.total,
            "清单或归档大小超过容量限制"
        );
        add(&mut zip, "manifest.json", &data)?;
        let result = zip.finish().map_err(err)?.into_inner();
        check!(result.len() <= 256 * MIB, "归档超过 256 MiB");
        Ok(result)
    }
}
type Archive<'a> = ZipArchive<Cursor<&'a [u8]>>;
fn read(zip: &mut Archive, name: &str, max: usize) -> R<Vec<u8>> {
    let file = zip.by_name(name).map_err(err)?;
    let size = file.size() as usize;
    check!(size <= max, "归档文件过大");
    let mut data = Vec::with_capacity(size);
    file.take(size as u64 + 1)
        .read_to_end(&mut data)
        .map_err(err)?;
    check!(data.len() == size, "归档文件长度不符");
    Ok(data)
}
struct Stage(PathBuf);
impl Drop for Stage {
    fn drop(&mut self) {
        if self
            .0
            .file_name()
            .is_some_and(|x| x.to_string_lossy().starts_with(".config-package-"))
            && no_link(&self.0).is_ok()
        {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}

impl Store {
    pub fn import(&mut self, layouts: bool, data: &[u8]) -> R {
        self.writable()?;
        check!(
            (22..=256 * MIB).contains(&data.len()),
            "归档无效或超过 256 MiB"
        );
        let limits = Budget::new(layouts);
        let mut zip = ZipArchive::new(Cursor::new(data)).map_err(err)?;
        check!(zip.len() <= limits.entries, "配置包文件过多");
        let mut names = HashSet::new();
        let mut total = 0u64;
        for i in 0..zip.len() {
            let file = zip.by_index(i).map_err(err)?;
            let name = file.name();
            check!(
                file.is_file()
                    && file
                        .unix_mode()
                        .is_none_or(|m| matches!(m & 0xf000, 0 | 0x8000))
                    && names.insert(name.to_lowercase()),
                "归档含重复文件或链接"
            );
            let cap = match name {
                "manifest.json" => limits.manifest,
                "settings.json" if !layouts => 16 * MIB,
                _ => {
                    check!(
                        re!(r"^assets/[a-f0-9]{64}\.[a-z0-9]{3,5}$").is_match(name)
                            && allowed(&ext(name), layouts),
                        "归档路径或格式无效"
                    );
                    limits.single
                }
            };
            check!(file.size() <= cap as u64, "归档条目过大");
            total += file.size();
            check!(total <= limits.total as u64, "归档解包大小超出容量限制");
        }
        let manifest_bytes = read(&mut zip, "manifest.json", limits.manifest)?;
        let manifest: V = serde_json::from_slice(&manifest_bytes).map_err(err)?;
        tree(&manifest, 0)?;
        let version = manifest["version"].as_u64().unwrap_or(0);
        let assets = manifest["assets"].as_array().ok_or("缺少素材清单")?;
        check!(assets.len() <= limits.assets, "归档素材数量过多");
        let mut expected = BTreeSet::new();
        let mut expanded = manifest_bytes.len();
        names.remove("manifest.json");
        let mut input = if layouts {
            check!(
                manifest["format"] == "fluent-studio-layouts"
                    && (1..=3).contains(&version)
                    && !arr(&manifest["layouts"]).is_empty()
                    && arr(&manifest["layouts"]).len() <= 30,
                "UI 方案包版本或清单无效"
            );
            let items = manifest["layouts"].clone();
            for x in arr(&items) {
                refs(&x["configuration"], true, false, &mut expected)?
            }
            items
        } else {
            check!(
                manifest["format"] == "fluent-studio-complete-config" && version == 1,
                "完整配置包版本或清单无效"
            );
            let bytes = read(&mut zip, "settings.json", 16 * MIB)?;
            expanded += bytes.len();
            names.remove("settings.json");
            check!(
                hash(&bytes) == manifest["settingsSha256"],
                "程序配置 SHA-256 校验失败"
            );
            let value: V = serde_json::from_slice(&bytes).map_err(err)?;
            tree(&value, 0)?;
            check!(value.is_object(), "配置必须为对象");
            let mut clean = value.clone();
            strip(&mut clean, "", true, false);
            check!(value == clean, "完整配置包不能包含账号或密钥字段");
            let mut config = portable(value);
            refs(&config, false, false, &mut expected)?;
            let mut extras = self.extras.clone();
            if let Some(received) = remove(&mut config, "configurationExtras") {
                validate::extras(&received)?;
                for (k, x) in received.as_object().unwrap() {
                    extras[k] = x.clone();
                }
            }
            extras["version"] = json!(1);
            if let Some(r) = manifest.get("replay") {
                extras["replay"] = r.clone();
            }
            validate::extras(&extras)?;
            config["configurationExtras"] = extras;
            config
        };
        let stage = Stage(self.data.join(format!(".config-package-{}", uid())));
        fs::create_dir(&stage.0).map_err(err)?;
        let staged = stage.0.join("uploads");
        fs::create_dir(&staged).map_err(err)?;
        let mut paths = HashSet::new();
        let mut mapping = HashMap::new();
        let mut files = HashMap::new();
        for a in assets {
            let path = s(&a["path"]);
            let rel = relative(path, layouts)?;
            let name = s(&a["entry"]);
            let digest = s(&a["sha256"]);
            let extension = ext(&rel);
            let len = a["size"].as_u64().ok_or("素材长度无效")?;
            check!(
                paths.insert(if layouts {
                    path.to_string()
                } else {
                    path.to_lowercase()
                }) && re!(r"^[a-f0-9]{64}$").is_match(digest)
                    && name == format!("assets/{digest}.{extension}")
                    && (4..=limits.single as u64).contains(&len),
                "配置素材清单无效"
            );
            let dest = if layouts {
                let rewritten = format!("uploads/{digest}.{extension}");
                mapping.insert(path.to_owned(), format!("/{rewritten}"));
                stage.0.join(rewritten)
            } else {
                stage.0.join(&rel)
            };
            fs::create_dir_all(dest.parent().unwrap()).map_err(err)?;
            if let Some((original, size)) = files.get(name) {
                check!(len == *size, "素材大小不一致");
                if !layouts {
                    expanded += len as usize;
                    check!(expanded <= limits.total, "素材展开容量超过限制");
                    fs::copy(original, dest).map_err(err)?;
                }
            } else {
                expanded += len as usize;
                check!(expanded <= limits.total, "素材展开容量超过限制");
                check!(names.remove(name), "配置包缺少素材文件");
                let content = read(&mut zip, name, len as usize)?;
                check!(
                    content.len() == len as usize
                        && hash(&content) == digest
                        && media::inspect(&extension, &content),
                    format!("素材完整性校验失败 {path}")
                );
                fs::write(&dest, &content).map_err(err)?;
                files.insert(name, (dest, len));
            }
        }
        check!(names.is_empty(), "归档含未声明文件");
        for x in expected {
            check!(
                paths.contains(&if layouts { x.clone() } else { x.to_lowercase() }),
                format!("配置引用的素材不在包内 {x}")
            );
        }
        let uploads = self.data.join("uploads");
        no_link(&uploads)?;
        if layouts {
            let mut lib = self.layout_list();
            check!(
                arr(&lib["items"]).len() + arr(&input).len() <= 30,
                "最多保存 30 套布局"
            );
            for item in input.as_array_mut().unwrap() {
                check!(item.is_object(), "布局条目无效");
                rewrite(&mut item["configuration"], &mapping);
            }
            let mut temp = self.settings.clone();
            temp["layoutLibrary"] =
                json!({"version":if version==1{1}else{2},"items":input,"activeId":input[0]["id"]});
            layout::upgrade(&mut temp)?;
            layout::validate_library(&temp["layoutLibrary"])?;
            let mut ids = vec![];
            let timestamp = now();
            for mut item in temp["layoutLibrary"]["items"]
                .take()
                .as_array_mut()
                .unwrap()
                .drain(..)
            {
                item["id"] = json!(format!("layout-{}", uid()));
                item["createdAt"] = json!(timestamp);
                item["updatedAt"] = json!(timestamp);
                ids.push(item["id"].clone());
                lib["items"].as_array_mut().unwrap().push(item);
            }
            let mut pending = vec![];
            for (source, len) in files.values() {
                let filename = source.file_name().unwrap();
                let target = uploads.join(filename);
                if target.try_exists().map_err(err)? {
                    no_link(&target)?;
                    check!(
                        fs::metadata(&target).map_err(err)?.len() == *len
                            && filename
                                .to_string_lossy()
                                .starts_with(&hash(&fs::read(&target).map_err(err)?)),
                        "现有素材与导入素材冲突"
                    );
                } else {
                    pending.push((source, target))
                }
            }
            let mut installed = vec![];
            let result = (|| {
                for (source, target) in pending {
                    fs::rename(source, &target).map_err(err)?;
                    installed.push(target);
                }
                let mut out = self.store_layouts(lib)?;
                out["importedIds"] = V::Array(ids);
                Ok(out)
            })();
            if result.is_err() {
                for file in installed {
                    let _ = fs::remove_file(file);
                }
            }
            result
        } else {
            let mut raw = input.clone();
            remove(&mut raw, "configurationExtras");
            let (_, _, future) = validate::migrate(&raw)?;
            check!(!future, "配置包版本较新，请先更新软件。");
            let backup_name = format!("config-package-backups/{}-{}", now(), uid());
            let backup = self.data.join(&backup_name);
            fs::create_dir_all(&backup).map_err(err)?;
            no_link(backup.parent().unwrap())?;
            let previous = self.data.join("settings.json");
            if previous.try_exists().map_err(err)? {
                fs::copy(previous, backup.join("settings.json")).map_err(err)?;
            } else {
                fs::write(
                    backup.join("settings.json"),
                    serde_json::to_vec_pretty(&self.snapshot()).map_err(err)?,
                )
                .map_err(err)?;
            }
            if let Some(r) = self.extras.get("replay") {
                fs::write(
                    backup.join("replay-settings.json"),
                    serde_json::to_vec_pretty(r).map_err(err)?,
                )
                .map_err(err)?;
            }
            let old = backup.join("uploads");
            fs::rename(&uploads, &old).map_err(err)?;
            let mut installed = false;
            let result = (|| {
                fs::rename(&staged, &uploads).map_err(err)?;
                installed = true;
                self.replace(&input)
            })();
            if let Err(error) = result {
                let rollback = (|| -> std::io::Result<()> {
                    if installed {
                        fs::rename(&uploads, &staged)?;
                    }
                    fs::rename(&old, &uploads)
                })();
                if let Err(e) = rollback {
                    return Err(format!("配置未能完整恢复，原配置备份 {backup_name}。{e}"));
                }
                return Err(error);
            }
            Ok(json!({"ok":true,"backupName":backup_name}))
        }
    }
}
