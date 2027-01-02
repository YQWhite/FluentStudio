//! Account-scoped data sources and durable push queues. Network calls never hold the live match lock.
use chrono::{SecondsFormat, Utc};
use reqwest::blocking::{Client, Response};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex, MutexGuard},
    thread,
    time::Duration,
};
use url::Url;
use uuid::Uuid;
type R<T = V> = Result<T, String>;
const MIB: usize = 1024 * 1024;
fn now() -> i64 {
    Utc::now().timestamp_millis()
}
fn iso(t: i64) -> String {
    chrono::DateTime::from_timestamp_millis(t)
        .unwrap_or_else(Utc::now)
        .to_rfc3339_opts(SecondsFormat::Millis, true)
}
fn uid() -> String {
    Uuid::new_v4().to_string()
}
fn s(v: &V) -> &str {
    v.as_str().unwrap_or("")
}
fn n(v: &V) -> i64 {
    v.as_i64().unwrap_or(0)
}
fn arr(v: &V) -> &[V] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn text(v: &V, max: usize) -> bool {
    v.as_str().is_some_and(|x| x.encode_utf16().count() <= max)
}
fn int(v: &V, min: i64, max: i64) -> bool {
    v.as_i64().is_some_and(|x| (min..=max).contains(&x))
}
fn steam(v: &V) -> bool {
    let id = s(v);
    id.len() == 17 && id.starts_with("7656119") && id.bytes().all(|x| x.is_ascii_digit())
}
fn hash(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}
fn remove(v: &mut V, key: &str) {
    if let Some(m) = v.as_object_mut() {
        m.remove(key);
    }
}
fn merge(v: &mut V, patch: &V) {
    if let Some(m) = patch.as_object() {
        if !v.is_object() {
            *v = json!({});
        }
        for (k, x) in m {
            if !matches!(k.as_str(), "constructor" | "prototype" | "__proto__") {
                merge(&mut v[k], x)
            }
        }
    } else {
        *v = patch.clone()
    }
}
macro_rules! check {
    ($x:expr,$e:expr) => {
        if !($x) {
            return Err($e.into());
        }
    };
}
fn tree(v: &V, level: usize) -> R<()> {
    check!(level <= 24, "JSON 嵌套层数过多");
    if let Some(m) = v.as_object() {
        for (k, x) in m {
            check!(
                !matches!(k.as_str(), "__proto__" | "constructor" | "prototype"),
                "JSON 包含原型字段"
            );
            tree(x, level + 1)?
        }
    }
    for x in arr(v) {
        tree(x, level + 1)?
    }
    Ok(())
}
fn read(path: &Path) -> V {
    fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}
fn save(path: &Path, v: &V) -> R<()> {
    store(path, &serde_json::to_vec(v).map_err(err)?)
}
fn store(path: &Path, data: &[u8]) -> R<()> {
    let parent = path.parent().ok_or("数据目录无效")?;
    fs::create_dir_all(parent).map_err(err)?;
    let tmp = parent.join(format!(".{}.tmp", uid()));
    let mut f = fs::File::create_new(&tmp).map_err(err)?;
    let result = (|| {
        f.write_all(data)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result.map_err(err)
}
static CLIENT: LazyLock<R<Client>> = LazyLock::new(|| {
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(err)
});
fn client() -> R<&'static Client> {
    CLIENT.as_ref().map_err(Clone::clone)
}
fn valid_url(t: &str) -> R<Url> {
    check!(
        !t.chars().any(|c| c.is_control() || c.is_whitespace()) && !t.contains(['{', '}']),
        "网址含不支持的占位符或空格"
    );
    let url = Url::parse(t).map_err(|_| "请填写有效的 HTTP / HTTPS 地址")?;
    check!(
        matches!(url.scheme(), "https" | "http")
            && url.username().is_empty()
            && url.password().is_none()
            && url.fragment().is_none(),
        "地址仅支持不含账号密码和片段的 HTTP / HTTPS 链接"
    );
    Ok(url)
}
// URL syntax validation also runs while restoring offline snapshots.
// Apply the network boundary only at the point of each actual request.
fn allow_request(url:&Url)->R<()>{
    check!(
        std::env::var("FLUENT_BACKGROUND_NETWORK").as_deref()!=Ok("0") ||
        matches!(url.host_str(),Some("127.0.0.1"|"[::1]")),
        "后台网络已禁用"
    );
    Ok(())
}
fn encode(v: &str) -> String {
    let mut encoded = String::with_capacity(v.len());
    for c in v.bytes() {
        if c.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&c) {
            encoded.push(c as char)
        } else {
            encoded.push_str(&format!("%{c:02X}"))
        }
    }
    encoded
}
fn bytes(response: Response, limit: usize) -> R<Vec<u8>> {
    check!(
        response.content_length().unwrap_or(0) <= limit as u64,
        "服务器返回的内容超过大小限制"
    );
    let mut buf = vec![];
    response
        .take((limit + 1) as u64)
        .read_to_end(&mut buf)
        .map_err(err)?;
    check!(buf.len() <= limit, "服务器返回的内容超过大小限制");
    Ok(buf)
}
mod import;
mod push;
mod portable;
pub(crate) use portable::{validate as validate_configuration, default_configuration};
// Preserve the existing per-account path outside a team.
fn scope_key(owner:&str,workspace:&str)->String{
    if workspace.is_empty(){owner.to_owned()}else{json!([owner,workspace]).to_string()}
}
mod source;
pub use import::build_match_import;
pub use source::download_image;
#[cfg(test)]
mod tests;

struct State {
    data: PathBuf,
    owner: String,
    workspace: String,
    binding: V,
    live: bool,
    source: source::Source,
    push: push::Push,
    epoch: u64,
    writable: bool,
}
impl State {
    fn new(data: PathBuf, user: &str, workspace: &str, epoch: u64) -> Self {
        let owner = if user.is_empty() { "local" } else { user };
        Self {
            owner: owner.into(),
            workspace: workspace.into(),
            binding: V::Null,
            live: false,
            source: source::Source::open(&data, owner, workspace),
            push: push::Push::open(&data, owner,workspace),
            data,
            epoch,
            writable: true,
        }
    }
    fn context(&self) -> V {
        if self.binding.is_object() {
            return self.binding.clone();
        }
        let c = &self.source.config;
        if c["sourceType"] == "tournament" {
            return json!({"matchId":"","tournamentId":c["tournamentId"],"signature":json!(["tournament",c["url"],c["tournamentId"]]).to_string()});
        }
        let id = if s(&self.source.state["matchId"]).is_empty() {
            &c["matchId"]
        } else {
            &self.source.state["matchId"]
        };
        json!({"matchId":id,"signature":json!([c["url"],c["matchId"]]).to_string()})
    }
}
#[derive(Clone)]
pub struct Feeds(Arc<Mutex<State>>);
impl Feeds {
    pub fn open(data: &Path) -> Self {
        let this = Self(Arc::new(Mutex::new(State::new(
            data.into(),
            "local",
            "",
            0,
        ))));
        let weak = Arc::downgrade(&this.0);
        thread::spawn(move || {
            while let Some(shared) = weak.upgrade() {
                let feeds = Feeds(shared);
                feeds.dispatch();
                drop(feeds);
                thread::sleep(Duration::from_millis(250));
            }
        });
        this
    }
    pub fn scope(&self, user: &str, workspace: &str) {
        let mut state = lock(&self.0);
        let user = if user.is_empty() { "local" } else { user };
        if state.owner == user && state.workspace == workspace {
            return;
        }
        let epoch = state.epoch + 1;
        let writable = state.writable;
        *state = State::new(state.data.clone(), user, workspace, epoch);
        state.writable = writable;
    }
    pub fn set_writable(&self, value: bool) {
        let mut state = lock(&self.0);
        if state.writable != value {
            state.writable = value;
            state.epoch += 1;
            state.source.cancel();
            state.push.cancel();
        }
    }
    pub fn bind(&self, binding: &V) {
        let mut state = lock(&self.0);
        if state.binding != *binding {
            state.binding = binding.clone();
            state.push.clear_latest();
        }
    }
    pub fn reset(&self) {
        let mut state = lock(&self.0);
        state.live = false;
        state.push.reset();
    }
    pub fn invalidate(&self) -> R<()> {
        let mut st = lock(&self.0);
        st.source.invalidate()
    }
    pub fn has_pending(&self) -> bool {
        let st = lock(&self.0);
        st.source.pending.is_some()
            || st.source.tournament.is_some()
            || st.source.standalone.is_some()
            || !st.push.reports.is_empty()
    }
    pub fn finish_apply(&self, result: &R<()>) -> R<()> {
        let mut st = lock(&self.0);
        let Some((file, baseline)) = st.source.writeback.take() else {
            return result.clone();
        };
        let outcome = result.clone().and_then(|_| save(&file, &baseline));
        if let Err(e) = &outcome {
            st.source.standalone = None;
            st.source.pending = None;
            st.source.tournament = None;
            merge(
                &mut st.source.state,
                &json!({"phase":"error","error":e,"lastSuccess":0}),
            );
        }
        outcome
    }
    pub fn take_tournament(&self) -> Option<(V, bool)> {
        lock(&self.0).source.tournament.take()
    }
    pub fn take_standalone(&self) -> Option<(String, String)> {
        lock(&self.0).source.standalone.take()
    }
    pub fn take_report(&self) -> Option<(V, V)> {
        lock(&self.0).push.reports.pop_front()
    }
    pub fn match_id(&self) -> V {
        lock(&self.0).context()["matchId"].clone()
    }
    pub fn take_settings_for(&self, current: &V) -> R<Option<V>> {
        let mut st = lock(&self.0);
        if let Some(patch) = st.source.pending.take() {
            return Ok(Some(
                build_match_import(current, &patch)?["settings"].take(),
            ));
        }
        Ok(None)
    }
    pub fn tick(&self, settings: &V) {
        let due = {
            let st = lock(&self.0);
            st.writable && st.source.due(st.live)
        };
        if due {
            let this = self.clone();
            let cfg = settings.clone();
            thread::spawn(move || {
                let _ = this.pull(&cfg, false);
            });
        }
    }
    pub fn observe(&self, frame: &V, settings: &V, raw: &V) {
        let mut st = lock(&self.0);
        if !st.writable {
            return;
        }
        match s(&raw["map"]["phase"]) {
            "live" => st.live = true,
            "warmup" | "gameover" | "intermission" => st.live = false,
            _ => {}
        }
        let context = st.context();
        if let Err(e) = st.push.observe(frame, settings, raw, &context) {
            st.push.capture_error = e;
        }
    }
    pub fn event(&self, event: &V, frame: &V, settings: &V, source: &str) {
        let mut st = lock(&self.0);
        if !st.writable {
            return;
        }
        let context = st.context();
        if let Err(e) = st.push.event(event, frame, settings, source, &context) {
            st.push.capture_error = e;
        }
        let send = st.push.kills_enabled();
        drop(st);
        if send {
            self.dispatch()
        }
    }
    pub fn request(&self, m: &str, p: &str, b: &V, settings: &V, _frame: &V) -> Option<R> {
        match (m, p) {
            ("POST", "/api/data-source/pull") => Some(self.pull(settings, true)),
            ("POST", "/api/data-source/avatar") => Some(self.avatar(b)),
            ("POST", "/api/result-push/send") => Some(self.send_manual(s(&b["reportId"]))),
            _ => {
                let mut st = lock(&self.0);
                if m != "GET" && !st.writable {
                    return Some(Err("当前工作副本不可写".into()));
                }
                let ctx = st.context();
                let live = st.live;
                Some(match (m, p) {
                    ("GET", "/api/data-source") => Ok(st.source.snapshot(live)),
                    ("PUT", "/api/data-source") => st.source.configure(b, live),
                    ("GET", "/api/realtime-push") => Ok(st.push.snapshot(false, &ctx)),
                    ("GET", "/api/result-push") => Ok(st.push.snapshot(true, &ctx)),
                    ("PUT", "/api/realtime-push" | "/api/result-push") => {
                        st.push.configure(p == "/api/result-push", b, &ctx)
                    }
                    ("POST", "/api/realtime-push/retry-kills") => st.push.retry(&ctx),
                    ("GET", path) if path.starts_with("/api/result-push/reports/") => st
                        .push
                        .report(path.trim_start_matches("/api/result-push/reports/")),
                    _ => return None,
                })
            }
        }
    }
}
