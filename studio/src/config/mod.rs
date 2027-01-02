//! Native owner of settings.json, layout work copies and local media.
//! All mutations require &mut Store and commit to disk before publishing.
use base64::{engine::general_purpose::STANDARD, Engine as _};
use regex::Regex;
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::LazyLock,
};
use uuid::Uuid;

type R<T = V> = Result<T, String>;
const MIB: usize = 1024 * 1024;
static DEFAULTS: LazyLock<V> =
    LazyLock::new(|| serde_json::from_str(include_str!("defaults.json")).unwrap());
static CATALOG: LazyLock<V> =
    LazyLock::new(|| serde_json::from_str(include_str!("catalog.json")).unwrap());
macro_rules! re {
    ($p:literal) => {{
        static RE: LazyLock<Regex> = LazyLock::new(|| Regex::new($p).unwrap());
        &*RE
    }};
}
macro_rules! check {
    ($test:expr,$msg:expr) => {
        if !($test) {
            return Err($msg.into());
        }
    };
}
mod archive;
pub(crate) use archive::public_url;
mod canvas;
mod layout;
mod library;
mod media;
mod preflight;
mod preferences;
pub(crate) use preferences::validate as validate_client_preferences;
mod styles;
#[cfg(test)]
mod tests;
mod validate;
pub(crate) use validate::settings as validate_settings;
pub(crate) fn image_extension(bytes: &[u8]) -> Option<&'static str> {
    media::image_type(bytes).map(|t| t.0)
}
pub(crate) fn inspect_upload_dir(dir: &Path) -> R<()> {
    archive::no_link(dir)
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn uid() -> String {
    Uuid::new_v4().to_string()
}
fn s(v: &V) -> &str {
    v.as_str().unwrap_or_default()
}
fn arr(v: &V) -> &[V] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn remove(v: &mut V, key: &str) -> Option<V> {
    v.as_object_mut()?.remove(key)
}
fn reserved(key: &str) -> bool {
    matches!(key, "constructor" | "__proto__" | "prototype")
}
fn merge(target: &mut V, patch: &V) {
    if let V::Object(map) = patch {
        if !target.is_object() {
            *target = json!({})
        }
        for (k, v) in map {
            if !reserved(k) {
                merge(&mut target[k], v)
            }
        }
    } else {
        *target = patch.clone()
    }
}
fn tree(v: &V, depth: u8) -> R<()> {
    check!(depth < 80, "配置嵌套过深");
    if let V::Object(map) = v {
        for (k, x) in map {
            check!(!reserved(k), "配置包含原型字段");
            tree(x, depth + 1)?
        }
    }
    if let V::Array(items) = v {
        for x in items {
            tree(x, depth + 1)?
        }
    }
    Ok(())
}
fn atomic_write(path: &Path, bytes: &[u8]) -> R<()> {
    let tmp = path.with_extension(format!("{}.tmp", uid()));
    let mut file = fs::File::create_new(&tmp).map_err(err)?;
    let result = (|| -> std::io::Result<()> {
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result.map_err(err)
}

pub struct Store {
    data: PathBuf,
    dist: PathBuf,
    pub settings: V,
    pub extras: V,
    encoded_extras: Vec<u8>,
    pub compatibility: V,
    owner: V,
    scope: V,
    token: String,
    leases: [Option<media::Lease>; 2],
}
impl Store {
    pub fn open(data: &Path) -> R<Self> {
        fs::create_dir_all(data.join("uploads")).map_err(err)?;
        let mut store = Self {
            data: data.to_owned(),
            dist: std::env::current_exe()
                .map_err(err)?
                .with_file_name("resources")
                .join("dist"),
            settings: DEFAULTS.clone(),
            extras: json!({}),
            encoded_extras: Vec::new(),
            compatibility: json!({"schemaVersion":2,"readOnly":false,"backup":null,"issues":[]}),
            owner: V::Null,
            scope: json!({"userId":null,"workspaceId":null,"generation":null,"switching":false}),
            token: uid(),
            leases: [None, None],
        };
        let file = data.join("settings.json");
        if file.try_exists().map_err(err)? {
            if let Err(e) = store.load(&file) {
                store.compatibility["readOnly"] = json!(true);
                store.compatibility["issues"] = json!([{"path":"","reason":format!("无法读取或迁移配置，原文件已保护为只读模式。{e}")}]);
            }
        }
        validate::veto(&mut store.settings, &V::Null);
        Ok(store)
    }
    pub fn set_dist(&mut self, dist: &Path) {
        self.dist = dist.to_path_buf();
    }
    pub fn set_scope(&mut self, scope: &V) {
        let next = json!({"userId":scope["userId"],"workspaceId":scope["workspaceId"],"generation":scope["generation"],"switching":scope["switching"]==true||scope["phase"]=="switching"});
        if next != self.scope {
            self.scope = next;
            self.invalidate();
        }
    }
    fn invalidate(&mut self) {
        self.token = uid();
        self.leases = [None, None];
    }
    fn load(&mut self, file: &Path) -> R<()> {
        let bytes = fs::read(file).map_err(err)?;
        let mut input: V =
            serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes))
                .map_err(err)?;
        check!(input.is_object(), "配置根节点无效");
        if let Some(v) = remove(&mut input, "configurationExtras") {
            validate::extras(&v)?;
            self.encoded_extras = serde_json::to_vec(&v).map_err(err)?;
            self.extras = v;
        }
        self.owner = remove(&mut input, "_observerConfigOwner")
            .filter(V::is_string)
            .unwrap_or_default();
        let (settings, issues, future) = validate::migrate(&input)?;
        self.settings = settings;
        self.compatibility = json!({"schemaVersion":self.settings["schemaVersion"],"readOnly":future,"backup":null,"issues":issues});
        if !future && input != self.settings {
            let name = format!("settings.backup-{}-{}.json", now(), uid());
            atomic_write(&self.data.join(&name), &bytes)?;
            self.compatibility["backup"] = json!(name);
            self.save(&self.settings, &self.encoded_extras)?;
        }
        Ok(())
    }
    fn writable(&self) -> R<()> {
        check!(
            self.compatibility["readOnly"] != true,
            "SETTINGS_READ_ONLY:当前配置为只读模式，已阻止覆盖原文件。"
        );
        check!(
            self.scope["switching"] != true,
            "WORK_COPY_SWITCHING:工作副本正在切换，草稿已保留。"
        );
        Ok(())
    }
    fn save(&self, settings: &V, extras: &[u8]) -> R<()> {
        check!(
            self.compatibility["readOnly"] != true,
            "SETTINGS_READ_ONLY:当前配置为只读模式"
        );
        // The cinematic paths can be orders of magnitude larger than a score
        // change. Reuse only bytes produced by serde_json for committed extras.
        check!(
            settings.is_object()
                && settings.get("configurationExtras").is_none()
                && settings.get("_observerConfigOwner").is_none(),
            "主设置包含保留字段"
        );
        let mut output = Vec::with_capacity(8192 + extras.len());
        serde_json::to_writer(&mut output, settings).map_err(err)?;
        check!(
            output.len() > 2 && output.pop() == Some(b'}'),
            "设置文档格式无效"
        );
        if !extras.is_empty() {
            output.extend_from_slice(br#","configurationExtras":"#);
            output.extend_from_slice(extras);
        }
        if !s(&self.owner).is_empty() {
            output.extend_from_slice(br#","_observerConfigOwner":"#);
            serde_json::to_writer(&mut output, &self.owner).map_err(err)?;
        }
        output.push(b'}');
        atomic_write(&self.data.join("settings.json"), &output)
    }
    pub fn snapshot(&self) -> V {
        let mut saved = self.settings.clone();
        if self.extras["version"] == 1 {
            saved["configurationExtras"] = self.extras.clone()
        }
        saved
    }
    pub fn portable_snapshot(&self) -> V {
        archive::portable(self.snapshot())
    }
    pub fn replace(&mut self, value: &V) -> R<()> {
        let mut input = value.clone();
        let mut extras = remove(&mut input, "configurationExtras").unwrap_or_else(|| json!({}));
        remove(&mut input, "_observerConfigOwner");
        check!(extras.is_object(), "配置扩展项无效");
        extras["version"] = json!(1);
        validate::extras(&extras)?;
        let (mut next, issues, future) = validate::migrate(&input)?;
        check!(!future, "配置来自较新版本，请先更新软件。");
        next["output"]["displayId"] = self.settings["output"]["displayId"].clone();
        self.commit(next, Some(extras))?;
        self.compatibility["issues"] = V::Array(issues);
        self.invalidate();
        Ok(())
    }
    pub fn token(&self)->&str{&self.token}
    pub fn set_extra(&mut self, key: &str, value: V) -> R<()> {
        self.writable()?;
        check!(!reserved(key), "配置扩展项无效");
        let mut extras = self.extras.clone();
        extras["version"] = json!(1);
        if value.is_null() {
            remove(&mut extras, key);
        } else {
            extras[key] = value;
        }
        self.update_extras(extras)
    }
    pub(crate) fn update_extras(&mut self, mut extras:V)->R<()>{
        self.writable()?;
        extras["version"]=json!(1);
        validate::extras(&extras)?;
        let encoded = serde_json::to_vec(&extras).map_err(err)?;
        self.save(&self.settings, &encoded)?;
        self.encoded_extras = encoded;
        self.extras = extras;
        Ok(())
    }
    fn commit(&mut self, mut next: V, extras: Option<V>) -> R<()> {
        self.writable()?;
        next["schemaVersion"] = json!(2);
        validate::veto(&mut next, &self.settings);
        validate::changed_settings(&next, &self.settings)?;
        if next["tournaments"] != self.settings["tournaments"] {
            next["tournaments"] = crate::tournaments::validate_tournaments(&next["tournaments"])?;
        }
        if next["layoutLibrary"] != self.settings["layoutLibrary"] {
            layout::validate_library(&next["layoutLibrary"])?;
        }
        layout::capture_active(&mut next);
        let encoded = extras
            .as_ref()
            .map(serde_json::to_vec)
            .transpose()
            .map_err(err)?;
        self.save(&next, encoded.as_deref().unwrap_or(&self.encoded_extras))?;
        self.settings = next;
        if let (Some(v), Some(bytes)) = (extras, encoded) {
            self.encoded_extras = bytes;
            self.extras = v;
        }
        Ok(())
    }
    pub fn patch(&mut self, patch: &V) -> R {
        self.writable()?;
        let mut next = self.settings.clone();
        canvas::apply_patch(&mut next, patch)?;
        if patch["output"].get("displayId").is_some(){
            let mut extras=self.extras.clone();
            extras["version"]=json!(1);
            extras["preferredDisplay"]=next["output"]["displayId"].clone();
            validate::extras(&extras)?;
            self.commit(next,Some(extras))?;
        }else{self.commit(next,None)?}
        Ok(self.settings.clone())
    }
    pub fn request(
        &mut self,
        method: &str,
        path: &str,
        query: &V,
        body: &V,
        bytes: &[u8],
        frame: &V,
    ) -> Option<R> {
        let result = match (method, path) {
            ("GET", "/api/settings") => Ok(self.settings.clone()),
            ("GET","/api/client-preferences")=>Ok(self.preferences()),
            ("PATCH","/api/client-preferences")=>self.patch_preferences(body),
            ("GET", "/api/settings/compatibility") => Ok(self.compatibility.clone()),
            ("PATCH", "/api/settings") => self.patch(body),
            ("GET", "/api/preflight") => Ok(preflight::build(&self.settings, frame, body)),
            ("PUT", "/api/library")
            | (
                "POST",
                "/api/customization/player"
                | "/api/library/import-current"
                | "/api/library/apply"
                | "/api/library/bind-roster",
            ) => self.library_request(path, body, frame),
            ("GET", "/api/config/export" | "/api/layouts/export") => {
                let layouts = path == "/api/layouts/export";
                self.export(layouts,query).map(|data|json!({"$binary":STANDARD.encode(data),"filename":if layouts{"FluentStudio-Layouts.fluentlayout"}else{"FluentStudio-Configuration.fluentconfig"}}))
            }
            ("POST", "/api/config/import" | "/api/layouts/import") => {
                self.import(path == "/api/layouts/import", bytes)
            }
            ("GET", "/api/layouts") => Ok(self.layout_list()),
            ("POST" | "DELETE", p) if p == "/api/layouts" || p.starts_with("/api/layouts/") => {
                self.layout_request(method, path, body)
            }
            ("POST", "/api/media/lease" | "/api/media/release") => self.media_lease(path, body),
            ("POST", "/api/assets" | "/api/fonts" | "/api/audio" | "/api/client-background") => {
                self.upload(path, query, body, bytes)
            }
            ("DELETE", "/api/client-background") => self
                .set_extra("clientBackground", json!(""))
                .map(|_| json!({"ok":true})),
            _ => return None,
        };
        Some(result)
    }
}

impl Store {
    pub fn owner(&self) -> &str {
        s(&self.owner)
    }
    pub fn apply(&mut self, settings: V) -> R<()> {
        self.commit(settings, None)
    }
}
impl Store {
    pub(crate) fn replace_owned(&mut self, value: &V, owner: &str) -> R<()> {
        let previous = std::mem::replace(&mut self.owner, json!(owner));
        if let Err(e) = self.replace(value) {
            self.owner = previous;
            return Err(e);
        }
        Ok(())
    }
    pub fn set_observer(&mut self, owner: &str, value: V) -> R<()> {
        let old = std::mem::replace(&mut self.owner, json!(owner));
        if let Err(e) = self.set_extra("observer", value) {
            self.owner = old;
            return Err(e);
        }
        Ok(())
    }
}
