use super::*;
use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        State,
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
const VERSION: &str = env!("CARGO_PKG_VERSION");
const CAMPAIGN: &str = "client-holiday-2026-reopen";
const LANG: &str = "language-preferences.json";
const WELCOME: &str = "client-welcome.json";
const LANGUAGES: [(&str, &str); 6] = [
    ("en-US", "English"),
    ("ja-JP", "日本語"),
    ("ko-KR", "한국어"),
    ("ru-RU", "Русский"),
    ("zh-CN", "简体中文"),
    ("zh-TW", "繁體中文"),
];
pub struct Desktop {
    monitors: V,
    keys: bool,
    overlay: bool,
    observer: bool,
    max: bool,
    full: bool,
    shown: bool,
    welcome: V,
    language: V,
    queue: Vec<Item>,
    secrets: [String; 3],
    pub notices: V,
}
#[derive(Clone)]
struct Item {
    path: PathBuf,
    kind: String,
    meta: V,
    stamp: std::time::SystemTime,
}
fn args() -> Vec<PathBuf> {
    env::args_os()
        .skip(1)
        .map(PathBuf::from)
        .filter(|p| kind(p).is_some())
        .filter_map(|p| std::path::absolute(p).ok())
        .collect()
}
fn kind(p: &Path) -> Option<&'static str> {
    match p.extension()?.to_str()?.to_lowercase().as_str() {
        "fluentconfig" => Some("config"),
        "fluentlayout" => Some("layout"),
        "fluentcampath" => Some("campath"),
        _ => None,
    }
}
fn system() -> &'static str {
    let mut buf = [0u16; 85];
    let n = unsafe {
        windows_sys::Win32::Globalization::GetUserDefaultLocaleName(buf.as_mut_ptr(), 85)
    };
    let s = String::from_utf16_lossy(&buf[..n.saturating_sub(1).max(0) as usize]);
    match s.get(..2) {
        Some("zh") => {
            if matches!(&s[3.min(s.len())..], "HK" | "TW" | "MO") {
                "zh-TW"
            } else {
                "zh-CN"
            }
        }
        Some("ko") => "ko-KR",
        Some("ru") => "ru-RU",
        Some("ja") => "ja-JP",
        _ => "en-US",
    }
}
fn language(p: &V) -> V {
    let lang = text(p, "selection");
    let valid = lang == "system" || LANGUAGES.iter().any(|l| l.0 == lang);
    let selection = if valid { lang } else { "system" };
    let sys = system();
    json!({"selection":selection,"locale":if selection=="system"{sys}else{selection},"recommendation":sys,"needsPrompt":!valid||text(p,"confirmedVersion").is_empty(),"version":VERSION,"languages":LANGUAGES.map(|(locale,name)|json!({"locale":locale,"name":name}))})
}
impl Desktop {
    pub fn new(dir: &Path) -> Self {
        let w = read_json(&dir.join(WELCOME));
        let valid = w["campaign"] == CAMPAIGN;
        let replay = w["campaign"] == "client-theme-2026"
            && matches!(text(&w, "stage"), "gift" | "complete")
            && matches!(text(&w, "mode"), "dark" | "light");
        let welcome = json!({"campaign":CAMPAIGN,"stage":if valid&&matches!(text(&w,"stage"),"gift"|"complete"){text(&w,"stage")}else if replay{"gift"}else{"appearance"},"mode":if (valid||replay)&&w["mode"]=="light"{"light"}else{"dark"},"choice":if valid{w["choice"].clone()}else{V::Null}});
        Self {
            monitors: json!([]),
            keys: false,
            overlay: false,
            observer: false,
            max: false,
            full: false,
            shown: false,
            welcome,
            language: language(&read_json(&dir.join(LANG))),
            queue: vec![],
            secrets: std::array::from_fn(|_| Uuid::new_v4().to_string()),
            notices: json!({"active":null,"announcements":[],"unread":false,"checked":false}),
        }
    }
    pub(crate) fn apply_language(&mut self,prefs:&V)->bool{
        let lang=prefs["language"].as_str().unwrap_or("system");
        let next=language(&json!({"selection":lang,"confirmedVersion":VERSION}));
        if self.language==next{return false}
        self.language=next;
        true
    }
    fn enqueue(&mut self, paths: Vec<PathBuf>) {
        for p in paths {
            let Some(k) = kind(&p) else { continue };
            if !p.is_absolute()
                || self.queue.iter().filter(|i| i.kind == k).count() >= 24
                || self.queue.iter().any(|i| i.path == p)
            {
                continue;
            }
            let Ok(m) = p.symlink_metadata() else {
                continue;
            };
            if !m.is_file()
                || m.is_symlink()
                || !(if k == "campath" {
                    2..=32 * 1024 * 1024
                } else {
                    22..=256 * 1024 * 1024
                })
                .contains(&m.len())
            {
                continue;
            }
            let Ok(stamp) = m.modified() else { continue };
            let meta = json!({"id":Uuid::new_v4(),"name":p.file_name().unwrap().to_string_lossy(),"size":m.len(),"status":"pending"});
            self.queue.push(Item {
                kind: k.into(),
                path: p,
                meta,
                stamp,
            });
        }
    }
    fn list(&self, k: &str) -> Vec<&V> {
        self.queue
            .iter()
            .filter(|i| i.kind == k)
            .map(|i| &i.meta)
            .collect()
    }
    fn public(&self) -> V {
        let displays=self.monitors.as_array().into_iter().flatten().map(|d|{
 let label=text(d,"label");let b=&d["bounds"];
 json!({"id":d["id"].to_string(),"label":format!("{} · {} × {} ({:.0}%)",if label.is_empty(){"显示器"}else{label},b["width"],b["height"],100.*d["scaleFactor"].as_f64().unwrap_or(1.))})
 }).collect::<Vec<_>>();
        json!({"overlay":self.overlay,"observerHud":self.observer,"shortcuts":self.keys,"maximized":self.max,"fullscreen":self.full,"announcement":self.notices,"clientWelcome":self.welcome,"layoutImports":self.list("layout"),"configImports":self.list("config"),"cameraPresetImports":self.list("campath"),"displays":displays})
    }
}
pub fn forward(profile: &Path) -> Result<(), String> {
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(1))
        .build()
        .map_err(err)?;
    for _ in 0..30 {
        let info = read_json(&profile.join("instance.json"));
        if let Some(port) = info["port"].as_u64() {
            if client
                .post(format!("http://127.0.0.1:{port}/instance"))
                .json(&json!({"nonce":info["nonce"],"files":args()}))
                .send()
                .is_ok_and(|r| r.status().is_success())
            {
                return Ok(());
            }
        }
        thread::sleep(Duration::from_millis(100))
    }
    Err("此工作区已在运行，未收到主窗口响应".into())
}
pub async fn instance(State(h): State<Arc<Hub>>, headers: HeaderMap, Json(v): Json<V>) -> Response {
    if headers.contains_key("origin") || v["nonce"] != h.nonce {
        return StatusCode::FORBIDDEN.into_response();
    }
    if v["operation"] == "voice-health" {
        return Json(h.voice.health()).into_response();
    }
    if let Ok(paths) = serde_json::from_value(v["files"].clone()) {
        lock(&h.desk).enqueue(paths);
    }
    h.show();
    h.notify();
    StatusCode::OK.into_response()
}
fn index(label: &str) -> Option<usize> {
    ["main", "overlay", "observer"]
        .iter()
        .position(|l| l == &label)
}
impl Hub {
    pub fn start_desktop(&self, monitors: V, keys: Vec<String>) {
        {
            let mut d = lock(&self.desk);
            d.monitors = monitors;
            d.keys = keys.len() == 2;
            d.enqueue(args());
        }
        self.tray();
        self.create("main");
    }
    pub fn bounds(&self, settings: &V) -> V {
        let d = lock(&self.desk);
        let id = text(&settings["output"], "displayId");
        let m = d
            .monitors
            .as_array()
            .into_iter()
            .flatten()
            .find(|m| m["id"].to_string() == id)
            .unwrap_or(&d.monitors[0]);
        m["bounds"].clone()
    }
    fn create(&self, label: &str) {
        let origin = format!("http://127.0.0.1:{}", self.port);
        let url = format!(
            "{origin}{}",
            match label {
                "main" => "/",
                "overlay" => "/overlay?layer=all",
                _ => "/observer-hud",
            }
        );
        let (secret, locale) = {
            let desk = lock(&self.desk);
            (desk.secrets[index(label).unwrap()].clone(), desk.language["locale"].clone())
        };
        let config = json!({"url":url,"origin":origin,"port":self.port,"token":secret,"label":label,"hidden":self.hidden,"locale":locale});
        let bounds = if label == "main" {
            V::Null
        } else {
            self.bounds(&lock(&self.live).settings)
        };
        let boot = format!("({})({config});", include_str!("webview.js"));
        post(
            &self.commands,
            json!({"op":"create","label":label,"title":if label=="overlay"{"Fluent · all"}else{"Fluent Observer · 运镜打点"},"url":url,"boot":boot,"bounds":bounds}),
        )
    }
    fn window(&self, label: &str, action: &str) {
        post(
            &self.commands,
            json!({"op":"window","label":label,"action":action}),
        )
    }
    fn show(&self) {
        self.window("main", "restore");
        self.window("main", "show")
    }
    pub(crate) fn tray(&self) {
        let d = lock(&self.desk);
        let show = !d.overlay;
        let labels = match text(&d.language, "locale") {
            "zh-CN" => [
                "打开导播控制台",
                if show {
                    "显示屏幕遮罩"
                } else {
                    "隐藏屏幕遮罩"
                },
                "刷新遮罩图层",
                "",
                "退出 Fluent Studio",
            ],
            "zh-TW" => [
                "開啟導播控制台",
                if show {
                    "顯示螢幕遮罩"
                } else {
                    "隱藏螢幕遮罩"
                },
                "重新載入遮罩圖層",
                "",
                "退出 Fluent Studio",
            ],
            "ja-JP" => [
                "Fluent Studio を開く",
                if show {
                    "オーバーレイを表示"
                } else {
                    "オーバーレイを隠す"
                },
                "オーバーレイを再読み込み",
                "",
                "終了",
            ],
            "ko-KR" => [
                "Fluent Studio 열기",
                if show {
                    "오버레이 표시"
                } else {
                    "오버레이 숨기기"
                },
                "오버레이 새로 고침",
                "",
                "종료",
            ],
            "ru-RU" => [
                "Открыть Fluent Studio",
                if show {
                    "Показать оверлей"
                } else {
                    "Скрыть оверлей"
                },
                "Обновить оверлей",
                "",
                "Выйти",
            ],
            _ => [
                "Open Fluent Studio",
                if show { "Show overlay" } else { "Hide overlay" },
                "Reload overlay",
                "",
                "Quit Fluent Studio",
            ],
        };
        post(
            &self.commands,
            json!({"op":"tray","tip":"Fluent Studio","items":labels.map(|s|json!({"label":s}))}),
        )
    }
    pub fn state(&self) -> V {
        let mut v = lock(&self.desk).public();
        v["restoringLegacy"] = json!(migration::running());
        v["account"] = self.cloud.snapshot();
        v["voice"] = self.voice.snapshot();
        self.cloud.populate(&mut v);
        if let V::Object(fields) = self.maintenance.snapshot() {
            v.as_object_mut().unwrap().extend(fields)
        }
        v
    }
    pub fn notify(&self) {
        let _ = self
            .updates
            .send(json!({"topic":"desktop-state","value":self.state()}));
    }
    fn layer(&self, label: &str, action: &str) -> Reply {
        let enabled = {
            let mut d = lock(&self.desk);
            let flag = if label == "overlay" {
                &mut d.overlay
            } else {
                &mut d.observer
            };
            let next = match action {
                "open" => true,
                "close" => false,
                "toggle" => !*flag,
                "state" | "" => *flag,
                _ => return Err("无效的窗口操作".into()),
            };
            if next == *flag {
                drop(d);
                return Ok(self.state());
            }
            *flag = next;
            d.secrets[index(label).unwrap()] = Uuid::new_v4().to_string();
            next
        };
        if enabled {
            self.create(label)
        } else {
            self.window(label, "destroy")
        }
        if label == "overlay" {
            post(&self.commands, json!({"op":"blocker","value":enabled}));
            self.tray()
        }
        self.notify();
        Ok(self.state())
    }
    pub fn event(&self, m: V) {
        match text(&m, "type") {
            "focus" => self.show(),
            "menu" => match number(&m, "index") {
                0 => self.show(),
                1 => {
                    let _ = self.layer("overlay", "toggle");
                }
                2 => self.window("overlay", "reload"),
                4 => post(&self.commands, json!({"op":"exit","code":0})),
                _ => {}
            },
            "shortcut" => {
                if m["key"] == "H" {
                    self.show()
                } else {
                    let _ = self.layer("overlay", "toggle");
                }
            }
            "window" => {
                let mut d = lock(&self.desk);
                let (max, full) = (m["max"] == true, m["full"] == true);
                if (max, full) != (d.max, d.full) {
                    d.max = max;
                    d.full = full;
                    drop(d);
                    self.notify()
                }
            }
            "displays" => {
                lock(&self.desk).monitors = m["monitors"].clone();
                let b = self.bounds(&lock(&self.live).settings);
                for label in ["overlay", "observer"] {
                    post(
                        &self.commands,
                        json!({"op":"window","label":label,"action":"bounds","bounds":b}),
                    )
                }
                self.notify()
            }
            _ => {}
        }
    }
    fn import_queue(&self, a: &str, p: &V) -> Reply {
        let k = a.split('-').next().unwrap_or("");
        let mut d = lock(&self.desk);
        if a.ends_with("-pending") {
            return Ok(json!(d.list(k)));
        }
        let id = text(p, "id");
        let Some(pos) = d
            .queue
            .iter()
            .position(|i| i.kind == k && i.meta["id"] == id)
        else {
            if a.ends_with("-ack") {
                return Ok(json!({"ok":false}));
            }
            return Err("待导入文件不存在".into());
        };
        let i = &mut d.queue[pos];
        if i.meta["status"] == "importing" {
            return Err("导入尚未完成".into());
        }
        if a.ends_with("-ack") {
            d.queue.remove(pos);
            drop(d);
            self.notify();
            return Ok(json!({"ok":true}));
        }
        if i.meta["status"] == "imported" {
            return Err("文件已经导入".into());
        }
        i.meta["status"] = json!("importing");
        let item = i.clone();
        drop(d);
        self.notify();
        let result = (|| -> Reply {
            let bytes = checked(&item.path, Some(&item))?;
            let route = match k {
                "layout" => "/api/layouts/import",
                "campath" => "/api/observer/cinematics/import-file",
                _ => "/api/config/import",
            };
            let v = self.request("POST", route, &V::Null, &V::Null, &bytes)?;
            Ok(if k == "layout" {
                json!({"id":id,"ok":true,"collection":v})
            } else {
                json!({"id":id,"ok":true,"result":v})
            })
        })();
        {
            let mut d = lock(&self.desk);
            if let Some(item) = d.queue.iter_mut().find(|i| i.meta["id"] == id) {
                if let Err(e) = &result {
                    item.meta["status"] = json!("error");
                    item.meta["error"] = json!(e)
                } else {
                    item.meta["status"] = json!("imported");
                    item.meta.as_object_mut().unwrap().remove("error");
                }
            }
        }
        self.notify();
        result
    }
    pub fn invoke(&self, a: &str, p: &V) -> Reply {
        match a {
            "language-state" => return Ok(lock(&self.desk).language.clone()),
            "language-set" => {
                let lang = text(p, "selection");
                if lang != "system" && !LANGUAGES.iter().any(|l| l.0 == lang) {
                    return Err("Unsupported interface language".into());
                }
                self.request("PATCH", "/api/client-preferences", &V::Null, &json!({"language":lang}), &[])?;
                return Ok(lock(&self.desk).language.clone());
            }
            "client-welcome-decide" => {
                let mut d = lock(&self.desk);
                let mode = text(p, "mode");
                let act = text(p, "action");
                if !matches!(mode, "dark" | "light")
                    || !matches!(act, "choose-mode" | "open-gift" | "skip-gift")
                {
                    return Err("Invalid welcome choice".into());
                }
                if d.welcome["stage"] == "complete" {
                    return Ok(d.welcome.clone());
                }
                if act != "choose-mode" && d.welcome["stage"] != "gift" {
                    return Err("Choose an appearance first".into());
                }
                let next = json!({"campaign":CAMPAIGN,"stage":if act=="choose-mode"{"gift"}else{"complete"},"mode":mode,"choice":match act{"open-gift"=>json!("opened"),"skip-gift"=>json!("skipped"),_=>V::Null}});
                save_json(&self.profile.join(WELCOME), &next)?;
                d.welcome = next.clone();
                drop(d);
                self.notify();
                return Ok(next);
            }
            "state" => return Ok(self.state()),
            "toggle-overlay" => return self.layer("overlay", "toggle"),
            "toggle-observer-hud" => return self.layer("observer", "toggle"),
            "observer-hud" => {
                return self.layer("observer", p.as_str().unwrap_or(text(p, "action")))
            }
            "hide" | "minimize" => self.window("main", a),
            "maximize" => self.window(
                "main",
                if lock(&self.desk).max {
                    "unmaximize"
                } else {
                    "maximize"
                },
            ),
            "toggle-fullscreen" | "exit-fullscreen" => {
                let next = a == "toggle-fullscreen" && !lock(&self.desk).full;
                lock(&self.desk).full = next;
                post(
                    &self.commands,
                    json!({"op":"window","label":"main","action":"fullscreen","value":next}),
                );
                return Ok(self.state());
            }
            "migrate-legacy" => {
                let hub = self.weak.get().and_then(|w|w.upgrade()).ok_or("客户端尚未就绪")?;
                migration::offer(hub,false)?;
                return Ok(V::Null);
            }
            "open-data" => {
                if !native::open(&self.data.to_string_lossy()) {
                    return Err("打开目录失败".into());
                }
            }
            "open-url" => {
                let url = url::Url::parse(p.as_str().unwrap_or("")).map_err(err)?;
                if url.origin().ascii_serialization() != format!("http://127.0.0.1:{}", self.port)
                    || !matches!(url.path(), "/preview" | "/overlay")
                    || !url.username().is_empty()
                    || url.password().is_some()
                    || !native::open(url.as_str())
                {
                    return Err("仅允许打开本地捕获页面".into());
                }
            }
            "import-legacy-studio" => {
                let old = PathBuf::from(env::var_os("APPDATA").ok_or("找不到原版配置目录")?)
                    .join("Fluent Studio/data");
                if old.canonicalize().ok()==self.profile.join("data").canonicalize().ok() {
                    return Err("当前已使用正式版配置目录，无需导入自身配置。".into())
                }
                return self.legacy_import(&old);
            }
            "config-import" | "config-export" => {
                let dlg = studio_file_dialog().add_filter("Fluent Studio", &["fluentconfig"]);
                if a == "config-export" {
                    let Some(path) = dlg
                        .set_file_name("FluentStudio-Configuration.fluentconfig")
                        .save_file()
                    else {
                        return Ok(json!({"canceled":true}));
                    };
                    let bytes = lock(&self.store).export(false, &V::Null)?;
                    service::write_file(&path, &bytes)?;
                    return Ok(json!({"saved":true,"filePath":path}));
                }
                let Some(path) = dlg.pick_file() else {
                    return Ok(json!({"canceled":true}));
                };
                return self.request(
                    "POST",
                    "/api/config/import",
                    &V::Null,
                    &V::Null,
                    &checked(&path, None)?,
                );
            }
            a if ["config", "layout", "campath"].iter().any(|k| {
                ["file", "pending", "ack"]
                    .iter()
                    .any(|end| a == format!("{k}-import-{end}"))
            }) =>
            {
                return self.import_queue(a, p)
            }
            "gsi-scan" | "gsi-install" | "gsi-select-directory" | "export-gsi" | "hlae" => {
                let out = if a == "hlae" && p["action"] == "save-options" {
                    lock(&self.director).invoke(a, p)
                } else {
                    let i = lock(&self.director).installer();
                    i.invoke(a, p)
                };
                self.save_director()?;
                return out.ok_or("未知导播指令")?;
            }
            "lan-console" => return self.lan.invoke(self, p),
            "voice" => return self.voice.invoke(self, p),
            "replay" => return self.replay.invoke(self, p),
            "replay-download" => {
                if !native::open("https://fluent.shamirocloud.cn/portal-api/download/replay") {
                    return Err("打开下载页失败".into());
                }
            }
            a if a.starts_with("updater-")
                || a.starts_with("performance-")
                || a == "whats-new-dismiss" =>
            {
                return self.maintenance.invoke(self, a, p)
            }
            _ => return self.cloud_action(a, p),
        }
        Ok(V::Null)
    }
}
fn checked(p: &Path, i: Option<&Item>) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let m = p.symlink_metadata().map_err(err)?;
    if !m.is_file()
        || m.is_symlink()
        || m.len() > 256 * 1024 * 1024
        || i.is_some_and(|v| v.meta["size"] != m.len() || Some(v.stamp) != m.modified().ok())
    {
        return Err("待导入文件已改变，或大小超过 256 MiB".into());
    }
    let mut f = fs::File::open(p).map_err(err)?;
    let mut data = Vec::with_capacity(m.len() as usize);
    (&mut f)
        .take(m.len() + 1)
        .read_to_end(&mut data)
        .map_err(err)?;
    if data.len() as u64 != m.len()
        || f.metadata().map_err(err)?.modified().map_err(err)? != m.modified().map_err(err)?
    {
        return Err("文件在读取期间发生改变".into());
    }
    Ok(data)
}

pub async fn upgrade(
    State(h): State<Arc<Hub>>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    if !headers
        .get("origin")
        .is_some_and(|v| v == format!("http://127.0.0.1:{}", h.port).as_str())
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    ws.max_message_size(2 * 1024 * 1024)
        .on_upgrade(move |s| session(h, s))
}
async fn session(h: Arc<Hub>, mut s: WebSocket) {
    let Ok(Some(Ok(Message::Text(first)))) =
        tokio::time::timeout(Duration::from_secs(3), s.recv()).await
    else {
        return;
    };
    let Ok(hello) = serde_json::from_str::<V>(&first) else {
        return;
    };
    let label = text(&hello, "label");
    let Some(idx) = index(label) else { return };
    if hello["token"] != lock(&h.desk).secrets[idx] {
        return;
    }
    let main = idx == 0;
    if main && s.send(Message::Text(
        json!({"topic":"startup-state","value":native::startup_state()}).to_string().into()
    )).await.is_err() { return; }
    if !main
        && s.send(Message::Text(
            json!({"topic":"output-visibility","value":true})
                .to_string()
                .into(),
        ))
        .await
        .is_err()
    {
        return;
    }
    let mut events = h.updates.subscribe();
    let mut timer = tokio::time::interval(Duration::from_secs(5));
    let mut pong = Instant::now();
    let (tx, mut rx) = tokio::sync::mpsc::channel(32);
    let permit = Arc::new(tokio::sync::Semaphore::new(12));
    loop {
        let response = tokio::select! {
        evt=events.recv(),if main=>match evt{Ok(v)=>v,Err(tokio::sync::broadcast::error::RecvError::Lagged(_))=>json!({"topic":"desktop-state","value":h.state()}),Err(_)=>break},
        Some(value)=rx.recv()=>value,
        _=timer.tick()=>{if pong.elapsed()>Duration::from_secs(25){if !main{h.window(label,"reload")}break}json!({"topic":"ping","value":now()})},
        data=s.recv()=>{
        let Some(Ok(Message::Text(data)))=data else{break};let Ok(m)=serde_json::from_str::<V>(&data)else{continue};
        match text(&m,"type"){
        "pong"=>{pong=Instant::now();continue},
        "paint"=>{
        if main{let mut d=lock(&h.desk);if !d.shown{d.shown=true;post(&h.commands,json!({"op":"paint","label":"main","show":!h.hidden}))}continue}
        h.window(label,"inactive");json!({"topic":"output-visibility","value":true})
        },
        "ready" if main=>{h.maintenance.ready(&h.profile);post(&h.commands,json!({"op":"ready","label":label}));continue},
        "startup-error" if main=>{log(&h.profile,"startup view did not mount");continue},
        "drag" if main=>{h.window(label,"drag");continue},
        _ if main&&m["id"].is_u64()&&m["action"].is_string()=>{
        let Ok(slot)=permit.clone().try_acquire_owned()else{break};
        let tx=tx.clone();let h=h.clone();tokio::task::spawn_blocking(move||{
        let _slot=slot;let a=text(&m,"action");let result=h.invoke(a,&m["payload"]);
        let v=match result{Ok(value)=>json!({"id":m["id"],"value":value}),Err(e)=>{log(&h.profile,&format!("IPC {a} failed"));json!({"id":m["id"],"error":e})}};let _=tx.blocking_send(v);
        });continue
        },
        _=>continue
        }
        }
        };
        if s.send(Message::Text(response.to_string().into()))
            .await
            .is_err()
        {
            break;
        }
    }
}
