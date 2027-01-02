//! Opt-in companion console. Only a projected game state and an explicit set of commands
//! are exposed on the selected private network adapter.
use crate::{err, lock, now, Hub, Reply};
use axum::{
    body::to_bytes,
    extract::{ConnectInfo, Request, State},
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json, Router,
};
use serde_json::{json, Value as V};
use std::{
    collections::HashMap,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, Weak,
    },
    time::Duration,
};
use tokio::sync::oneshot;
mod game;
mod replay;
fn s(v: &V) -> &str {
    v.as_str().unwrap_or_default()
}
fn arr(v: &V) -> &[V] {
    v.as_array().map(|a| a.as_slice()).unwrap_or_default()
}
fn select(v: &V, keys: &[&str]) -> V {
    let mut out = json!({});
    for k in keys {
        if let Some(x) = v.get(*k) {
            out[*k] = x.clone()
        }
    }
    out
}
fn token() -> String {
    rand::random::<[u8; 32]>()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
struct Interface {
    name: String,
    address: Ipv4Addr,
    mask: u32,
}
fn interfaces() -> Vec<Interface> {
    let mut list = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|v| {
            if let if_addrs::IfAddr::V4(ip) = v.addr {
                if ip.ip.is_private() || ip.ip.is_link_local() {
                    return Some(Interface {
                        name: v.name,
                        address: ip.ip,
                        mask: u32::from(ip.netmask),
                    });
                }
            }
            None
        })
        .collect::<Vec<_>>();
    list.sort_by_key(|a| {
        if a.address.is_link_local() {
            2
        } else if a.mask == u32::MAX {
            1
        } else {
            0
        }
    });
    list
}
#[derive(Default)]
struct Auth {
    code: String,
    until: i64,
    failures: u8,
    sessions: HashMap<String, (IpAddr, i64)>,
}
impl Auth {
    fn rotate(&mut self) {
        self.code = format!("{:06}", rand::random_range(0..1_000_000));
        self.until = now() + 300_000;
        self.failures = 0
    }
    fn pair(&mut self, ip: IpAddr, code: &str) -> Result<String, String> {
        let t = now();
        if self.until <= t || self.code.is_empty() {
            return Err("410:配对码已失效，请在桌面生成新配对码".into());
        }
        if code.len() != 6
            || self
                .code
                .bytes()
                .zip(code.bytes())
                .fold(0, |s, (a, b)| s | (a ^ b))
                != 0
        {
            self.failures += 1;
            if self.failures >= 8 {
                self.code.clear();
                self.until = 0
            }
            return Err("403:配对码不正确".into());
        }
        self.sessions.retain(|_, (_, until)| *until > t);
        if self.sessions.len() >= 8 {
            return Err("409:已达到连接上限，请断开其他手机后重试".into());
        }
        let cookie = token();
        self.sessions.insert(cookie.clone(), (ip, t + 43_200_000));
        self.code.clear();
        self.until = 0;
        Ok(cookie)
    }
    fn check(&self, cookie: &str, ip: IpAddr) -> bool {
        self.sessions
            .get(cookie)
            .is_some_and(|(p, until)| *p == ip && now() < *until)
    }
}
struct Listener {
    h: Weak<Hub>,
    identity: String,
    address: Ipv4Addr,
    mask: u32,
    host: String,
    url: String,
    dist: PathBuf,
    closed: AtomicBool,
    auth: Mutex<Auth>,
    operations: Arc<replay::Operations>,
}
struct Running {
    listener: Arc<Listener>,
    cancel: oneshot::Sender<()>,
}
pub struct Lan {
    dist: PathBuf,
    current: Mutex<Option<Running>>,
    log: Mutex<game::Game>,
}
impl Drop for Lan {
    fn drop(&mut self) {
        self.stop();
    }
}
impl Lan {
    pub fn new(dist: &Path) -> Self {
        Self {
            dist: dist.into(),
            current: Mutex::new(None),
            log: Default::default(),
        }
    }
    pub fn update(&self, frame: &V, settings: &V, raw: &V) {
        lock(&self.log).update(frame, settings, raw, now())
    }
    pub fn event(&self, event: &V, settings: &V) {
        lock(&self.log).exact(event, settings)
    }
    pub fn reset(&self) {
        lock(&self.log).reset()
    }
    pub fn snapshot(&self, h: &Hub) -> V {
        let options = lock(&h.store).extras["directorRadar"].clone();
        let live = lock(&h.live);
        let mut result =
            lock(&self.log).snapshot(&live.engine.frame, &live.settings, &h.status(&live));
        result["radarOptions"] = options;
        result
    }
    pub fn stop(&self) {
        if let Some(current) = lock(&self.current).take() {
            shutdown(current)
        }
    }
    pub fn invoke(&self, h: &Hub, p: &V) -> Reply {
        let list = interfaces();
        let mut current = lock(&self.current);
        let owner = h.cloud.identity();
        if current
            .as_ref()
            .is_some_and(|x| x.listener.identity != owner)
        {
            shutdown(current.take().unwrap())
        }
        match s(&p["action"]) {
            "status" => (),
            "start" => {
                if current.is_some() {
                    return Err("已开启随身控制台".into());
                }
                let interface = list
                    .iter()
                    .find(|a| a.address.to_string() == p["address"])
                    .ok_or("请选择可用的网卡")?;
                if !self.dist.join("lan-console/index.html").is_file() {
                    return Err("随身控制台页面不可用。".into());
                }
                if owner.is_empty() {
                    return Err("请先登录".into());
                }
                let socket = std::net::TcpListener::bind((interface.address, 0)).map_err(err)?;
                socket.set_nonblocking(true).map_err(err)?;
                let host = socket.local_addr().map_err(err)?.to_string();
                let mut auth = Auth::default();
                auth.rotate();
                let listener = Arc::new(Listener {
                    h: h.weak.get().cloned().ok_or("服务尚未就绪")?,
                    identity: owner,
                    address: interface.address,
                    mask: interface.mask,
                    url: format!("http://{host}"),
                    host,
                    dist: self.dist.clone(),
                    closed: AtomicBool::new(false),
                    auth: Mutex::new(auth),
                    operations: Default::default(),
                });
                let (cancel, rx) = oneshot::channel();
                let handle = tokio::runtime::Handle::try_current().map_err(err)?;
                let socket = tokio::net::TcpListener::from_std(socket).map_err(err)?;
                let router = Router::new().fallback(route).with_state(listener.clone());
                handle.spawn(async move {
                    let _ = axum::serve(
                        socket,
                        router.into_make_service_with_connect_info::<SocketAddr>(),
                    )
                    .with_graceful_shutdown(async move {
                        let _ = rx.await;
                    })
                    .await;
                });
                *current = Some(Running { listener, cancel })
            }
            "stop" => {
                if let Some(c) = current.take() {
                    shutdown(c)
                }
            }
            "rotate" => lock(&current.as_ref().ok_or("请先开启随身控制台")?.listener.auth).rotate(),
            _ => return Err("未知随身控制台操作".into()),
        }
        let mut status = json!({"addresses":list.iter().map(|a|json!({"name":a.name,"address":a.address})).collect::<Vec<_>>(),"devices":0});
        if let Some(c) = &*current {
            let listener = &c.listener;
            let auth = lock(&listener.auth);
            status["url"] = json!(listener.url);
            status["address"] = json!(listener.address);
            if auth.until > now() {
                status["code"] = json!(auth.code);
                status["expiresAt"] = json!(auth.until)
            }
            status["devices"] = json!(auth.sessions.values().filter(|(_, t)| *t > now()).count())
        }
        Ok(status)
    }
}
fn shutdown(r: Running) {
    r.listener.closed.store(true, Ordering::Release);
    *lock(&r.listener.auth) = Auth::default();
    let _ = r.cancel.send(());
}
fn error(message: String) -> Response {
    let (code, message) = message
        .split_once(':')
        .and_then(|(status, msg)| {
            status
                .parse::<u16>()
                .ok()
                .and_then(|n| StatusCode::from_u16(n).ok())
                .map(|s| (s, msg))
        })
        .unwrap_or((StatusCode::CONFLICT, &message));
    (code, Json(json!({"error":message}))).into_response()
}
fn cookie(value: &str, seconds: u32) -> Response {
    let mut reply = StatusCode::NO_CONTENT.into_response();
    reply.headers_mut().insert(
        header::SET_COOKIE,
        HeaderValue::from_str(&format!(
            "fluent_lan={value}; Max-Age={seconds}; HttpOnly; SameSite=Strict; Path=/api/lan"
        ))
        .unwrap(),
    );
    reply
}
async fn route(
    State(listener): State<Arc<Listener>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
) -> Response {
    let mut reply = inner(listener, peer, req).await.unwrap_or_else(error);
    let h = reply.headers_mut();
    h.entry(header::CACHE_CONTROL)
        .or_insert(HeaderValue::from_static("no-store"));
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    h.insert(header::CONTENT_SECURITY_POLICY,HeaderValue::from_static("default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; font-src 'self'; worker-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"));
    reply
}
fn file_ok(stem: &str) -> bool {
    !stem.is_empty()
        && stem.len() <= 128
        && stem
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}
fn asset(root: &Path, file: &str) -> Result<Response, String> {
    let missing = "404:素材不存在";
    if file.contains("..")
        || file.contains(['\\', ':'])
        || file.starts_with('/')
        || file.len() > 512
    {
        return Err(missing.into());
    }
    let mime = match file
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase())
        .as_deref()
    {
        Some("html") => "text/html; charset=utf-8",
        Some("js") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("ttf") => "font/ttf",
        Some("wav") => "audio/wav",
        Some("json") => "application/json",
        _ => return Err(missing.into()),
    };
    let path = root.join(file).canonicalize().map_err(|_| missing)?;
    if !path.starts_with(root.canonicalize().map_err(|_| missing)?) {
        return Err(missing.into());
    }
    let data = std::fs::read(path).map_err(|_| missing)?;
    let mut result = ([(header::CONTENT_TYPE, mime)], data).into_response();
    if file.ends_with(".js") || file.ends_with(".css") {
        result.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=31536000, immutable"),
        );
    }
    if file.starts_with("assets/logos/") {
        result.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, max-age=43200"),
        );
    }
    Ok(result)
}
async fn inner(
    listener: Arc<Listener>,
    peer: SocketAddr,
    req: Request,
) -> Result<Response, String> {
    let h = listener.h.upgrade().ok_or("503:桌面服务暂不可用")?;
    let ip = peer.ip();
    let method = req.method().as_str().to_string();
    let path = req.uri().path().to_owned();
    let post = method == "POST";
    let (parts, body) = req.into_parts();
    let head = |k: header::HeaderName| parts.headers.get(k).and_then(|v| v.to_str().ok());
    let origin = head(header::ORIGIN);
    if listener.closed.load(Ordering::Acquire)
        || head(header::HOST) != Some(listener.host.as_str())
        || !matches!(ip,IpAddr::V4(a) if u32::from(a)&listener.mask==u32::from(listener.address)&listener.mask)
        || (post || parts.headers.contains_key(header::ORIGIN))
            && origin != Some(listener.url.as_str())
    {
        return Err("403:仅允许在所选局域网内打开控制台".into());
    }
    if !post && method != "GET" {
        return Err("404:页面不存在".into());
    }
    let cookie_value = head(header::COOKIE)
        .unwrap_or("")
        .split(';')
        .find_map(|s| s.trim().strip_prefix("fluent_lan="))
        .unwrap_or("")
        .to_owned();
    let query = url::form_urlencoded::parse(parts.uri.query().unwrap_or("").as_bytes())
        .into_owned()
        .collect::<HashMap<_, _>>();
    let body = if post {
        if !head(header::CONTENT_TYPE)
            .unwrap_or("")
            .split(';')
            .next()
            .is_some_and(|s| s.trim().eq_ignore_ascii_case("application/json"))
        {
            return Err("415:请发送 JSON 请求".into());
        }
        let bytes = tokio::time::timeout(Duration::from_secs(10), to_bytes(body, 4096))
            .await
            .map_err(|_| "408:请求超时")?
            .map_err(|_| "413:请求数据过长")?;
        serde_json::from_slice::<V>(&bytes).map_err(|_| "400:请求数据无效")?
    } else {
        V::Null
    };
    tokio::task::spawn_blocking(move || {
        let ui = listener.dist.join("lan-console");
        if !post {
            if path == "/" {
                return asset(&ui, "index.html");
            }
            if let Some((stem, ext)) = path
                .strip_prefix("/assets/")
                .and_then(|v| v.rsplit_once('.'))
            {
                if file_ok(stem) && matches!(ext, "js" | "css") {
                    return asset(&ui, &path[1..]);
                }
            }
            if let Some(stem) = path
                .strip_prefix("/locales/")
                .and_then(|v| v.strip_suffix(".json"))
            {
                if file_ok(stem) {
                    return asset(&ui, &path[1..]);
                }
            }
        }
        let route = path.strip_prefix("/api/lan/").ok_or("404:页面不存在")?;
        if listener.closed.load(Ordering::Acquire) || h.cloud.identity() != listener.identity {
            return Err("401:桌面账号已更换，请重新启用随身控制台".into());
        }
        if post && route == "pair" {
            let value = lock(&listener.auth).pair(ip, s(&body["code"]))?;
            return Ok(cookie(&value, 43200));
        }
        if !lock(&listener.auth).check(&cookie_value, ip) {
            return Err("401:请重新配对".into());
        }
        let request =
            |method: &str, path: &str, body: &V| h.request(method, path, &V::Null, body, &[]);
        let result = match (method.as_str(), route) {
            ("POST", "disconnect") => {
                lock(&listener.auth).sessions.remove(&cookie_value);
                return Ok(cookie("", 0));
            }
            (_, "director") => {
                if post {
                    let patch = director_patch(&lock(&h.live).settings, &body)?;
                    request("PATCH", "/api/settings", &patch)?;
                }
                let live = lock(&h.live);
                director(&live.settings, live.compatibility["readOnly"] == true)
            }
            ("GET", "game") => h.lan.snapshot(&h),
            (_, "observer") => request(&method, "/api/lan-observer-local", &body)?,
            (_, "listenin" | "chat-display") => request(&method, &format!("/api/{route}"), &body)?,
            ("POST", "radar") => request(
                "PUT",
                "/api/director-radar",
                &select(
                    &body,
                    &[
                        "playerSize",
                        "iconSize",
                        "highlightHeldUtility",
                        "showTrajectories",
                    ],
                ),
            )?,
            ("GET", "replay") => replay::snapshot(&h)?,
            ("POST", "replay") => listener.operations.run(&h, &body)?,
            ("GET", "voice-logo") => {
                let v = request("GET", "/api/listenin", &V::Null)?;
                let team = query.get("team").ok_or("404:队标不可用")?;
                let team = arr(&v["teams"])
                    .iter()
                    .find(|t| t["id"] == team.as_str())
                    .ok_or("404:队标不可用")?;
                let logo = s(&team["logo"]);
                if !logo
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"/._-".contains(&c))
                    || !matches!(
                        logo.rsplit('.').next(),
                        Some("png" | "svg" | "jpg" | "jpeg" | "webp")
                    )
                {
                    return Err("404:队标不可用".into());
                }
                if let Some(file) = logo.strip_prefix("/uploads/") {
                    return asset(&h.data.join("uploads"), file);
                }
                if logo.starts_with("/assets/") {
                    return asset(&listener.dist, &logo[1..]);
                }
                return Err("404:队标不可用".into());
            }
            ("GET", "voice-font") => {
                return asset(
                    &listener.dist,
                    if query.get("weight").is_some_and(|w| w == "bold") {
                        "assets/fonts/Oswald-Bold.ttf"
                    } else {
                        "assets/fonts/Oswald-Medium.ttf"
                    },
                )
            }
            ("GET", r) if r.starts_with("listenin/audio/") => {
                let file = r.trim_start_matches("listenin/audio/");
                let p = h.listen.audio(file)?;
                return asset(p.parent().ok_or("404:录音不可用")?, file);
            }
            ("GET", r) if r.starts_with("game-assets/") => {
                let name = r.trim_start_matches("game-assets/");
                if let Some(worker) = name
                    .strip_prefix("radar-worker-")
                    .and_then(|n| n.strip_suffix(".js"))
                {
                    if file_ok(worker) {
                        return asset(&ui, &path[1..]);
                    }
                }
                if let Some(map) = name.strip_suffix("/radar.png") {
                    if file_ok(map) && crate::lan::maps().get(map).is_some() {
                        return asset(
                            &listener.dist,
                            &format!("assets/logos/radars/{map}/radar.png"),
                        );
                    }
                }
                if let Some(icon) = name.strip_prefix("kill/") {
                    if let Some(stem) = icon.strip_suffix(".svg") {
                        if !stem.is_empty()
                            && stem.len() <= 40
                            && stem
                                .bytes()
                                .all(|v| v.is_ascii_lowercase() || v.is_ascii_digit() || v == b'_')
                        {
                            return asset(&listener.dist, &format!("assets/logos/weapons/{icon}"));
                        }
                    }
                    if matches!(
                        icon,
                        "headshot.png"
                            | "wallbang.png"
                            | "noscope_kill.png"
                            | "smoke_kill.png"
                            | "flashed_kill.png"
                            | "flash_assist.png"
                    ) {
                        return asset(&listener.dist, &format!("assets/logos/{icon}"));
                    }
                }
                return Err("404:素材不存在".into());
            }
            _ => return Err("404:页面不存在".into()),
        };
        Ok(Json(result).into_response())
    })
    .await
    .map_err(|_| "503:桌面服务暂不可用")?
}
fn maps() -> &'static V {
    static MAPS: std::sync::LazyLock<V> = std::sync::LazyLock::new(|| {
        serde_json::from_str(include_str!("../director/maps.json")).unwrap()
    });
    &MAPS
}
const LAYERS: [&str; 7] = [
    "scoreboard",
    "rosters",
    "radar",
    "focus",
    "series",
    "announcement",
    "killfeed",
];
fn scenes(c: &V) -> Vec<V> {
    let mut list = [
        ("game", "比赛 HUD"),
        ("veto", "地图 BP 展示"),
        ("results", "赛后结算"),
        ("lineup", "阵容介绍"),
        ("break", "比赛待机"),
    ]
    .map(|(id, name)| json!({"id":id,"name":name}))
    .to_vec();
    list.extend(
        arr(&c["broadcast"]["customScenes"])
            .iter()
            .map(|s| select(s, &["id", "name"])),
    );
    list
}
fn director(c: &V, readonly: bool) -> V {
    let mut visible = json!({});
    for k in LAYERS {
        visible[k] = json!(c["visible"][k] == true)
    }
    let mut names = arr(&c["sponsors"]["items"])
        .iter()
        .map(|i| i["name"].clone())
        .collect::<Vec<_>>();
    if names.is_empty() && !s(&c["broadcast"]["sponsorLogo"]).is_empty() {
        names.push(json!("合作伙伴"))
    }
    json!({"outputActive":true,"readOnly":readonly,"visible":visible,"scenes":scenes(c),"scene":c["broadcast"]["scene"],"autoResults":c["broadcast"]["autoResults"],"sponsors":{"enabled":c["sponsors"]["enabled"],"interval":c["sponsors"]["interval"],"names":names},"announcement":select(&c["announcement"],&["title","subtitle","visible"])})
}
fn director_patch(c: &V, b: &V) -> Reply {
    let layer = s(&b["layer"]);
    let enabled = &b["enabled"];
    Ok(match s(&b["action"]) {
        "visibility" if LAYERS.contains(&layer) && enabled.is_boolean() => {
            json!({"visible":{(layer):enabled}})
        }
        "scene" if scenes(c).iter().any(|v| v["id"] == b["id"]) => {
            json!({"broadcast":{"scene":b["id"]}})
        }
        "auto-results" if enabled.is_boolean() => json!({"broadcast":{"autoResults":enabled}}),
        "sponsors" if enabled.is_boolean() => json!({"sponsors":{"enabled":enabled}}),
        "sponsor-interval"
            if b["interval"]
                .as_f64()
                .is_some_and(|v| (3.0..=120.).contains(&v)) =>
        {
            json!({"sponsors":{"interval":b["interval"]}})
        }
        "announcement-hide" => json!({"announcement":{"visible":false}}),
        "announcement-save" | "announcement-publish" => {
            let title = b["title"].as_str().ok_or("400:公告标题无效")?;
            let subtitle = b["subtitle"].as_str().ok_or("400:公告副标题无效")?;
            if title.encode_utf16().count() > 120 || subtitle.encode_utf16().count() > 160 {
                return Err("400:公告标题或副标题超过长度限制".into());
            }
            if b["action"] == "announcement-save" {
                json!({"announcement":{"title":title,"subtitle":subtitle}})
            } else {
                if title.trim().is_empty() && subtitle.trim().is_empty() {
                    return Err("400:请先填写公告内容".into());
                }
                json!({"announcement":{"title":title,"subtitle":subtitle,"visible":true},"visible":{"announcement":true}})
            }
        }
        _ => return Err("400:无效的导播操作".into()),
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pairing() {
        let mut a = Auth::default();
        a.rotate();
        let ip = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 22));
        let key = a.code.clone();
        let cookie = a.pair(ip, &key).unwrap();
        assert!(a.check(&cookie, ip));
        assert!(a.pair(ip, &key).is_err());
        assert!(!a.check(&cookie, "192.168.1.21".parse().unwrap()));
        a.rotate();
        for _ in 0..8 {
            assert!(a.pair(ip, "").is_err())
        }
        assert!(a.code.is_empty())
    }
    #[test]
    fn patch() {
        let c = json!({"broadcast":{"customScenes":[{"id":"scene_stage","name":"test"}]}});
        assert!(director_patch(&c, &json!({"action":"scene","id":"scene_stage"})).is_ok());
        assert!(director_patch(
            &c,
            &json!({"action":"visibility","layer":"secrets","enabled":true})
        )
        .is_err());
        assert!(director_patch(
            &c,
            &json!({"action":"announcement-publish","title":"","subtitle":" "})
        )
        .is_err());
    }
}

#[cfg(test)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "binds to one selected local private interface, requires native-preview/resources"]
async fn native_pairing_and_game() {
    let base = std::env::current_dir().unwrap();
    let profile = base
        .join("tools/director-test")
        .join(format!("lan-{}", uuid::Uuid::new_v4()));
    let resources = base.join("native-preview/resources");
    let dir = profile.clone();
    let h = tokio::task::spawn_blocking(move || {
        Hub::open(dir, resources, 3299, std::sync::mpsc::channel().0, true)
    })
    .await
    .unwrap()
    .unwrap();
    let _ = h.weak.set(Arc::downgrade(&h));
    let addresses = h
        .invoke("lan-console", &json!({"action":"status"}))
        .unwrap();
    let address = &addresses["addresses"][0]["address"];
    assert!(address.is_string(), "private interface required");
    let state = h
        .invoke("lan-console", &json!({"action":"start","address":address}))
        .unwrap();
    let origin = s(&state["url"]);
    let base = format!("{origin}/api/lan");
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let get = |path: &str, cookie: &str| {
        client
            .get(format!("{base}/{path}"))
            .header(header::COOKIE, cookie)
    };
    let post = |path: &str, cookie: &str, body: V| {
        client
            .post(format!("{base}/{path}"))
            .header(header::COOKIE, cookie)
            .header(header::ORIGIN, origin)
            .json(&body)
    };
    assert!(client
        .get(origin)
        .send()
        .await
        .unwrap()
        .status()
        .is_success());
    for route in [
        "game",
        "observer",
        "replay",
        "game-assets/de_mirage/radar.png",
    ] {
        assert_eq!(get(route, "").send().await.unwrap().status(), 401)
    }
    let code = json!({"code":state["code"]});
    assert_eq!(
        client
            .post(format!("{base}/pair"))
            .json(&code)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    let pair = post("pair", "", code.clone()).send().await.unwrap();
    assert_eq!(pair.status(), 204);
    let cookie = pair.headers()[header::SET_COOKIE]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap();
    assert_eq!(post("pair", "", code).send().await.unwrap().status(), 410);
    assert_eq!(
        client
            .get(format!("{origin}/api/state"))
            .header(header::COOKIE, cookie)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    for route in [
        "game-assets/de_mirage/radar.png",
        "game-assets/kill/ak47.svg",
        "game-assets/kill/wallbang.png",
        "voice-font",
        "director",
        "observer",
        "listenin",
        "replay",
        "chat-display",
    ] {
        assert_eq!(
            get(route, cookie).send().await.unwrap().status(),
            200,
            "{route}"
        )
    }
    assert_eq!(
        get("game-assets/kill/invalid.png", cookie)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    assert_eq!(
        post(
            "observer",
            cookie,
            json!({"control":"recordingMode","enabled":true})
        )
        .send()
        .await
        .unwrap()
        .status(),
        400
    );
    for control in [
        "autoSwitchEnabled",
        "manualSuppressEnabled",
        "cinematicEnabled",
    ] {
        let body = post(
            "observer",
            cookie,
            json!({"control":control,"enabled":true}),
        )
        .send()
        .await
        .unwrap()
        .json::<V>()
        .await
        .unwrap();
        assert_eq!(body["switches"][control], true, "{body}")
    }
    let cmd = json!({"action":"announcement-publish","title":"Rust test","subtitle":""});
    let announcement = post("director", cookie, cmd)
        .send()
        .await
        .unwrap()
        .json::<V>()
        .await
        .unwrap();
    assert_eq!(
        announcement["announcement"]["visible"], true,
        "{announcement}"
    );
    let radar =
        json!({"playerSize":25,"iconSize":20,"highlightHeldUtility":false,"showTrajectories":true});
    let updated = post("radar", cookie, radar.clone())
        .send()
        .await
        .unwrap()
        .json::<V>()
        .await
        .unwrap();
    assert_eq!(updated["options"], radar);
    let packet = json!({"auth":{"token":h.token},"provider":{"appid":730,"steamid":"76561198000000001"},"map":{"name":"de_mirage","round":4,"phase":"live","team_ct":{"score":2},"team_t":{"score":2}},"round":{"phase":"live"},"phase_countdowns":{"phase":"live","phase_ends_in":"93"},"allplayers":{"76561198000000001":{"team":"CT","name":"A","observer_slot":0,"match_stats":{"kills":5},"state":{"health":100,"money":5000},"position":"100,200,300","forward":"1,0,0","weapons":{"weapon_0":{"name":"weapon_smokegrenade","state":"active","type":"Grenade"}}}}});
    h.request("POST", "/gsi", &V::Null, &packet, &[]).unwrap();
    let game = get("game", cookie)
        .send()
        .await
        .unwrap()
        .json::<V>()
        .await
        .unwrap();
    assert_eq!(game["connected"], true);
    assert_eq!(game["round"], 5);
    assert_eq!(
        game["match"]["players"][0]["weapons"][0]["name"],
        "smokegrenade"
    );
    assert_eq!(game["radarOptions"], radar);
    assert!(!game.to_string().contains("money"));
    assert!(game.get("gsi").is_none());
    let play = json!({"action":"play-last-round","intentId":"cde123456789abcd0123456789abcdef"});
    let failure = post("replay", cookie, play.clone())
        .send()
        .await
        .unwrap()
        .json::<V>()
        .await
        .unwrap();
    assert_eq!(failure["status"], "failed");
    assert_eq!(
        post("replay", cookie, play)
            .send()
            .await
            .unwrap()
            .json::<V>()
            .await
            .unwrap(),
        failure
    );
    assert_eq!(
        post("disconnect", cookie, json!({}))
            .send()
            .await
            .unwrap()
            .status(),
        204
    );
    assert_eq!(get("game", cookie).send().await.unwrap().status(), 401);
    h.lan.stop();
    tokio::task::spawn_blocking(move || drop(h)).await.unwrap();
    std::fs::remove_dir_all(profile).unwrap()
}
