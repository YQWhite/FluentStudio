use super::*;
use crate::{
    chat::Chat, cloud::Cloud, config::Store, desktop::Desktop, director::Director,
    match_engine::Engine,
};
use axum::{
    body::{to_bytes, Body},
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Query, Request, State,
    },
    http::{header, HeaderMap, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{any, get},
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use sha2::{Digest, Sha256};
use socketioxide::{
    extract::{SocketRef, TryData},
    SocketIo,
};
use std::sync::atomic::{AtomicI64, AtomicU64};
use tokio::sync::{broadcast, Semaphore};
use tower_http::services::{ServeDir, ServeFile};

pub fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
pub fn read_json(p: &Path) -> V {
    fs::read(p)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}
pub fn save_json(p: &Path, v: &V) -> Result<(), String> {
    write_file(p, &serde_json::to_vec_pretty(v).map_err(err)?)
}
pub fn write_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension(format!("{}.tmp", Uuid::new_v4()));
    let r = (|| {
        let mut f = fs::File::create_new(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, path)
    })();
    if r.is_err() {
        let _ = fs::remove_file(tmp);
    }
    r.map_err(err)
}
pub fn gsi_config(port: u16, token: &str) -> String {
    let fields="provider map round player_id player_state player_weapons player_match_stats player_position allplayers_id allplayers_state allplayers_match_stats allplayers_weapons allplayers_position phase_countdowns allgrenades bomb".split_whitespace().map(|k|format!("    \"{k}\" \"1\"")).collect::<Vec<_>>().join("\n");
    format!("\"Fluent Observer\"\n{{\n  \"uri\" \"http://127.0.0.1:{port}/gsi\"\n  \"timeout\" \"5.0\"\n  \"buffer\" \"0.01\"\n  \"throttle\" \"0.05\"\n  \"heartbeat\" \"5.0\"\n  \"auth\" {{ \"token\" \"{token}\" }}\n  \"data\"\n  {{\n{fields}\n  }}\n}}\n")
}
pub struct Live {
    pub engine: Engine,
    pub program: program::Program,
    pub settings: V,
    pub demo: bool,
    pub last: i64,
    pub packets: u64,
    pub hud: bool,
    pub compatibility: V,
    pub background: V,
    preferences: V,
    pub chat: Chat,
    pub voice: V,
    pub listen: V,
}
pub struct Hub {
    pub weak: std::sync::OnceLock<std::sync::Weak<Hub>>,
    pub replay: replay::Replay,
    pub voice: voice::Voice,
    pub maintenance: maintenance::Maintenance,
    pub lan: lan::Lan,
    pub listen: listen::Listen,
    pub profile: PathBuf,
    pub data: PathBuf,
    pub resources: PathBuf,
    pub port: u16,
    pub token: String,
    pub nonce: String,
    pub hidden: bool,
    pub desk: Mutex<Desktop>,
    pub commands: Pipe,
    pub updates: broadcast::Sender<V>,
    pub live: Mutex<Live>,
    pub director: Mutex<Director>,
    pub store: Mutex<Store>,
    pub cloud: Cloud,
    pub cups: Mutex<tournaments::Tournaments>,
    pub feeds: feeds::Feeds,
    pub generation: AtomicU64,
    layer: socketioxide::layer::SocketIoLayer,
    pub io: SocketIo,
    started: Instant,
    peers: Arc<Semaphore>,
    last_event: AtomicI64,
    uploads: Semaphore,
}
impl Hub {
    pub fn open(
        profile: PathBuf,
        resources: PathBuf,
        port: u16,
        commands: Pipe,
        hidden: bool,
    ) -> Result<Arc<Self>, String> {
        let data = profile.join("data");
        fs::create_dir_all(data.join("uploads")).map_err(err)?;
        let token_path = data.join("gsi-token");
        let token = if token_path.exists() {
            fs::read_to_string(&token_path)
                .map_err(err)?
                .trim()
                .to_string()
        } else {
            let t = rand::random::<[u8; 24]>()
                .iter()
                .map(|n| format!("{n:02x}"))
                .collect::<String>();
            write_file(&token_path, t.as_bytes())?;
            t
        };
        if token.is_empty()
            || !token
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
        {
            return Err("GSI token 文件无效".into());
        }
        let mut store = Store::open(&data)?;
        store.set_dist(&resources.join("dist"));
        let cloud = Cloud::new(&data, &resources)?;
        let authenticated = cloud.resume_startup();
        let user = cloud.identity();
        sync::prepare_startup(&data, &mut store, &user)?;
        let mut engine = Engine::new(&store.settings, now());
        engine.restore(&read_json(&data.join("last-finished-map.json")));
        let mut director = Director::new(&data, &resources, port);
        director.configure(&store.extras, &user, store.owner());
        let mut program = program::Program::default();
        program.apply(
            &mut engine.frame,
            &engine.raw,
            &store.settings,
            false,
            false,
            now(),
        );
        let preferences=store.preferences();
        let mut chat=Chat::default();chat.duration=preferences["chatDuration"].as_i64().unwrap_or(8);
        let live = Live {
            program,
            engine,
            settings: store.settings.clone(),
            demo: false,
            last: 0,
            packets: 0,
            hud: store.extras["hudEnabled"].as_bool().unwrap_or(true),
            compatibility: store.compatibility.clone(),
            background: store.extras["clientBackground"].clone(),
            preferences:preferences.clone(),chat,
            voice: json!({}),
            listen: V::Null,
        };
        let cups = tournaments::Tournaments::open(&data);
        let feeds = feeds::Feeds::open(&data);
        feeds.bind(&cups.binding());
        feeds.set_writable(store.compatibility["readOnly"] != true);
        let mut desk = Desktop::new(&profile);
        if preferences.get("language").is_some(){desk.apply_language(&preferences);}
        let (layer, io) = SocketIo::builder()
            .max_payload(4 * 1024 * 1024)
            .max_buffer_size(128)
            .build_layer();
        let replay = replay::Replay::new(&data);
        replay.apply_config(&store.extras["replay"]);
        let listen = listen::Listen::new(&profile, &resources);
        let hub = Arc::new(Self {
            voice: voice::Voice::new(&profile, &resources)?,
            maintenance: maintenance::Maintenance::new(&data, &resources),
            listen,
            lan: lan::Lan::new(&resources.join("dist")),
            weak: Default::default(),
            replay,
            profile,
            data,
            resources,
            port,
            token,
            nonce: Uuid::new_v4().to_string(),
            hidden,
            desk: Mutex::new(desk),
            commands,
            updates: broadcast::channel(64).0,
            live: Mutex::new(live),
            director: Mutex::new(director),
            store: Mutex::new(store),
            cloud,
            cups: Mutex::new(cups),
            feeds,
            generation: AtomicU64::new(0),
            layer,
            io,
            started: Instant::now(),
            peers: Arc::new(Semaphore::new(2)),
            last_event: AtomicI64::new(0),
            uploads: Semaphore::new(1),
        });
        if authenticated {
            hub.set_scope(&user, "")?;
        }
        Ok(hub)
    }
    pub fn status(&self, l: &Live) -> V {
        json!({"mode":if l.demo{"demo"}else{"live"},"connected":l.demo||l.last>0&&now()-l.last<6000,"lastGsi":l.last,"packets":l.packets,"clients":self.io.of("/").map_or(0,|ns|ns.sockets().len()),"uptime":self.started.elapsed().as_secs_f64().round() as u64,"gsiPort":self.port,"settingsReadOnly":l.compatibility["readOnly"],"settingsSchemaVersion":l.compatibility["schemaVersion"],"settingsCompatibility":l.compatibility})
    }
    pub fn emit(&self, room: &'static str, k: &str, v: &V) {
        let Some(ns) = self.io.of("/") else { return };
        for s in ns.within(room).sockets() {
            let _ = s.emit(k, &(v,));
        }
    }
    pub fn output(&self, l: &Live, k: &str, v: &V) {
        self.emit("control", k, v);
        if l.hud {
            self.emit("output", k, v)
        }
    }
    fn snapshot(&self, l: &Live, s: &SocketRef) {
        for (key, v) in [
            ("finished-map", &l.engine.finished),
            ("match", &l.engine.frame),
            ("gsi", &l.engine.raw),
            ("events", &l.engine.events),
            ("status", &self.status(l)),
            ("voice", &l.voice),
            ("listenin", &l.listen),
            ("chat-display", &l.chat.program),
        ] {
            let _ = s.emit(key, &(v,));
        }
    }
    fn connect(&self, s: SocketRef, auth: V) {
        let l = lock(&self.live);
        let _ = s.emit("hud-output", &json!({"enabled":l.hud}));
        let scope = match text(&auth, "scope") {
            "hud-state" => return,
            "control" => "control",
            "editor" => "editor",
            _ => "output",
        };
        s.join(scope);
        if scope == "control" {
            let _ = s.emit("client-background", &l.background);
            let _ = s.emit("client-preferences",&l.preferences);
        }
        let _ = if scope == "output" {
            s.emit("settings", &l.engine.program_settings(&l.settings))
        } else {
            s.emit("settings", &l.settings)
        };
        if scope == "editor" {
            editor(s, l.settings.clone());
            return;
        }
        if scope == "output" {
            let _ = s.emit("diagnostics:active", &self.maintenance.active());
            let hub = self.weak.get().cloned();
            s.on(
                "diagnostics:sample",
                async move |socket: SocketRef, TryData(sample): TryData<V>| {
                    if let (Some(h), Ok(v)) = (hub.as_ref().and_then(|w| w.upgrade()), sample) {
                        h.maintenance.sample(&socket.id.to_string(), &v)
                    }
                },
            );
        }
        if scope == "control" || l.hud {
            self.snapshot(&l, &s)
        }
        let _ = s.emit("status", &self.status(&l));
    }
    pub fn flush(&self, l: &mut Live) {
        if l.engine.pending_frame() {
            let t = now();
            let available = l.demo || l.last > 0 && t - l.last < 6000;
            l.program.apply(
                &mut l.engine.frame,
                &l.engine.raw,
                &l.settings,
                available,
                l.demo,
                t,
            );
        }
        for (k, v) in l.engine.drain() {
            if k == "match" {
                self.lan.update(&l.engine.frame, &l.settings, &l.engine.raw);
                self.output(l, "match", &l.engine.frame)
            } else {
                self.output(l, &k, &v)
            }
        }
        if let Some(v) = l.engine.take_report() {
            let path = self.data.join("last-finished-map.json");
            if let Err(e) = save_json(&path, &v) {
                log(&self.profile, &e)
            }
        }
    }
    pub fn refresh(&self, s: &Store) {
        self.replay.apply_config(&s.extras["replay"]);
        let mut l = lock(&self.live);
        l.compatibility = s.compatibility.clone();
        let preferences=s.preferences();
        if l.preferences!=preferences{
            if l.preferences["language"]!=preferences["language"]{
                let changed=lock(&self.desk).apply_language(&preferences);
                if changed{self.tray()}
            }
            l.chat.duration=preferences["chatDuration"].as_i64().unwrap_or(8);
            l.preferences=preferences;
            self.emit("control","client-preferences",&l.preferences)
        }
        let enabled=s.extras["hudEnabled"].as_bool().unwrap_or(true);
        let hud_changed=enabled!=l.hud;l.hud=enabled;
        if hud_changed{
            for socket in self.io.of("/").map(|ns|ns.sockets()).unwrap_or_default(){
                let _=socket.emit("hud-output",&json!({"enabled":enabled}));
            }
        }
        if l.background != s.extras["clientBackground"] {
            l.background = s.extras["clientBackground"].clone();
            self.emit("control", "client-background", &l.background)
        }
        if s.settings != l.settings {
            self.replay.dirty.store(true, Ordering::Release);
            l.settings = s.settings.clone();
            l.engine.settings_changed(&s.settings, now());
            self.emit("editor", "settings", &s.settings);
            self.emit("control", "settings", &s.settings);
            self.emit(
                "output",
                "settings",
                &l.engine.program_settings(&s.settings),
            );
            self.flush(&mut l);
            let bounds = self.bounds(&l.settings);
            for label in ["overlay", "observer"] {
                post(
                    &self.commands,
                    json!({"op":"window","action":"bounds","label":label,"bounds":bounds}),
                );
            }
        }
        if hud_changed&&enabled{
            for socket in self.io.of("/").map(|ns|ns.within("output").sockets()).unwrap_or_default(){
                self.snapshot(&l,&socket)
            }
        }
    }
    pub fn save_director(&self) -> Result<(), String> {
        let generation = self.generation.load(Ordering::Acquire);
        let changes = lock(&self.director).take_changes();
        if let Some(changes) = changes {
            let mut s = lock(&self.store);
            sync::write_guard(self, generation)?;
            if let Some(entries) = changes.as_object() {
                for (k, v) in entries {
                    let saved = if k == "observer" {
                        s.set_observer(&self.cloud.identity(), v.clone())
                    } else {
                        s.set_extra(k, v.clone())
                    };
                    if let Err(e) = saved {
                        lock(&self.director).configure(
                            &s.extras,
                            &self.cloud.identity(),
                            s.owner(),
                        );
                        return Err(e);
                    }
                }
            }
        }
        Ok(())
    }
    fn tick(&self, health: bool) {
        if health {
            self.maintenance.tick(self)
        }
        let t = now();
        let patch = {
            let mut l = lock(&self.live);
            let l = &mut *l;
            l.engine.tick(&l.settings, t);
            if l.program.due(l.demo || l.last > 0 && t - l.last < 6000, t) {
                l.engine.republish()
            }
            self.flush(l);
            if l.chat.expire(t) {
                self.output(l, "chat-display", &V::Null)
            }
            if health {
                self.output(l, "status", &self.status(l))
            }
            let mut d = lock(&self.director);
            d.tick(&l.settings, &l.engine.frame, &l.engine.raw, t);
            if let Some(ns) = self.io.of("/observer") {
                for (k, v) in d.drain() {
                    for s in ns.clone().sockets() {
                        let _ = s.emit(&k, &(&v,));
                    }
                }
            }
            l.engine.take_patch()
        };
        if let Some(v) = patch {
            let mut s = lock(&self.store);
            match s.patch(&v) {
                Ok(_) => self.refresh(&s),
                Err(e) => log(&self.profile, &e),
            }
        }
        if let Err(e) = self.save_director() {
            log(&self.profile, &e)
        }
    }
    pub fn publish_listen(&self) {
        let v = self.listen.program();
        let mut l = lock(&self.live);
        if l.listen != v {
            l.listen = v;
            self.output(&l, "listenin", &l.listen)
        }
    }
    pub(crate) fn shared_configuration(&self)->V {
        let extras=lock(&self.store).extras.clone();
        let listen=self.listen.portable();
        let replay=extras.get("replay").cloned().unwrap_or(json!({"gotvDelay":5,"pre":3,"post":2,"retentionRounds":2}));
        json!({"clientPreferences":extras.get("clientPreferences").cloned().unwrap_or(json!({"version":1})),"listenIn":listen,"feeds":self.feeds.portable(),"replay":{"gotvDelay":replay["gotvDelay"],"pre":replay["pre"],"post":replay["post"],"retentionRounds":replay["retentionRounds"],"ndiName":extras.get("replayNdiName").cloned().unwrap_or(json!("")),"networkMode":extras.get("replayNetworkMode").cloned().unwrap_or(json!("lan"))},"voiceBindings":self.voice.portable(),"activeMatch":lock(&self.cups).portable()})
    }
    pub(crate) fn apply_shared_configuration(&self,input:&V)->Reply {
        self.apply_shared_configuration_at(input,self.generation.load(Ordering::Acquire))
    }
    pub(crate) fn apply_shared_configuration_at(&self,input:&V,expected_generation:u64)->Reply {
        if !input.as_object().is_some_and(|m|m.keys().all(|k|matches!(k.as_str(),"clientPreferences"|"listenIn"|"feeds"|"replay"|"voiceBindings"|"activeMatch"))){return Err("共享配置字段无效".into())}
        let prefs=input.get("clientPreferences").cloned().unwrap_or(json!({"version":1}));
        let listen=input.get("listenIn").cloned().unwrap_or_else(listen::default_config);
        let feeds=input.get("feeds").cloned().unwrap_or_else(feeds::default_configuration);
        let replay=input.get("replay").cloned().unwrap_or(json!({"gotvDelay":5,"pre":3,"post":2,"retentionRounds":2,"ndiName":"","networkMode":"lan"}));
        let voice=input.get("voiceBindings").cloned().unwrap_or(json!({"bots":[{"id":"A","area":null,"channel":null,"teamId":"","bindings":[]},{"id":"B","area":null,"channel":null,"teamId":"","bindings":[]}]}));
        let active=input.get("activeMatch").cloned().unwrap_or(V::Null);
        crate::config::validate_client_preferences(&prefs)?;listen::validate_settings(&listen)?;feeds::validate_configuration(&feeds)?;
        if replay.get("retentionRounds").is_none() || !replay["gotvDelay"].as_f64().is_some_and(|v|(0.0..=180.0).contains(&v)) || !replay["pre"].as_f64().is_some_and(|v|(1.0..=10.0).contains(&v)) || !replay["post"].as_f64().is_some_and(|v|(1.0..=8.0).contains(&v)) || !replay["retentionRounds"].as_u64().is_some_and(|v|(1..=20).contains(&v)) || !matches!(text(&replay,"networkMode"),"lan"|"p2p") || replay["ndiName"].as_str().is_none_or(|v|v.encode_utf16().count()>120||v.chars().any(char::is_control)){return Err("共享 Replay 配置无效".into())}
        let before=self.shared_configuration();let identity=self.cloud.identity();let scope_generation=expected_generation;
        {
            let store=lock(&self.store);sync::write_guard(self,scope_generation)?;
            if store.compatibility["readOnly"]==true{return Err("SETTINGS_READ_ONLY:配置只读".into())}
        }
        // Validate all application settings before replacing them. Restore the prior snapshot if a durable write fails.
        let old_store_snapshot=lock(&self.store).snapshot();
        let old_settings=lock(&self.store).settings.clone();
        let old_extras=lock(&self.store).extras.clone();
        let old_cups=lock(&self.cups).clone();
        let mut cups=lock(&self.cups);
        let current_settings=lock(&self.store).settings.clone();
        let live= {let l=lock(&self.live);!l.demo&&l.last>0&&now()-l.last<6000&&l.engine.raw["map"]["phase"]=="live"};
        if let Err(e)=cups.apply_portable(&active,&current_settings,live){*cups=old_cups.clone();return Err(e)}
        let next_settings=cups.take_settings();
        drop(cups);
        if let Some(next)=next_settings {if let Err(e)=lock(&self.store).apply(next){*lock(&self.cups)=old_cups.clone();return Err(e)}}
        let apply=(||->Reply{
            self.feeds.apply_portable(&feeds)?;
            self.listen.apply_portable(&listen)?;
            let settings=lock(&self.store).settings.clone();
            self.voice.apply_portable(&voice,&settings)?;
            let mut extras=lock(&self.store).extras.clone();extras["version"]=json!(1);extras["clientPreferences"]=prefs.clone();
            extras["replay"]=json!({"gotvDelay":replay["gotvDelay"],"pre":replay["pre"],"post":replay["post"],"retentionRounds":replay["retentionRounds"]});
            extras["replayNdiName"]=replay["ndiName"].clone();extras["replayNetworkMode"]=replay["networkMode"].clone();
            lock(&self.store).update_extras(extras)?;
            self.replay.apply_config(&replay);
            self.feeds.bind(&lock(&self.cups).binding());
            sync::write_guard(self,scope_generation)?;
            Ok(V::Null)
        })();
        if let Err(e)=apply{
            let _=self.feeds.apply_portable(&before["feeds"]);
            let _=self.listen.apply_portable(&before["listenIn"]);
            let _=self.voice.apply_portable(&before["voiceBindings"],&old_settings);
            *lock(&self.cups)=old_cups;
            if let Err(restore)=lock(&self.store).replace(&old_store_snapshot){return Err(format!("共享配置应用失败，回滚配置失败：{restore}"))}
            self.replay.apply_config(&old_extras["replay"]);
            return Err(e)
        }
        self.refresh(&lock(&self.store));
        let mut output=self.shared_configuration();output["scope"]=json!(lock(&self.store).token());output["owner"]=json!(identity);Ok(output)
    }
    pub fn request(&self, m: &str, p: &str, q: &V, b: &V, bytes: &[u8]) -> Reply {
        self.request_at(m, p, q, b, bytes, self.generation.load(Ordering::Acquire))
    }
    fn request_at(&self, m: &str, p: &str, q: &V, b: &V, bytes: &[u8], generation: u64) -> Reply {
        let t = now();
        if m != "GET" && m != "HEAD" && p.starts_with("/api/") && !p.starts_with("/api/account/") {
            sync::write_guard(self, generation)?
        }
        if m == "POST" && p == "/api/listenin/lease" {
            return self
                .listen
                .request(m, p, b, &V::Null, &V::Null)
                .ok_or("404:未知的音频接口")?;
        }
        if p == "/api/listenin" {
            let (settings, frame) = {
                let l = lock(&self.live);
                // Audio and chat state does not need the entire canvas or asset library.
                (
                    json!({"teams":l.settings["teams"],"matchRules":l.settings["matchRules"],"broadcast":l.settings["broadcast"],"library":{"teams":l.settings["library"]["teams"]}}),
                    l.engine.frame.clone(),
                )
            };
            let result = self
                .listen
                .request(m, p, b, &settings, &frame)
                .ok_or("404:无效的音频操作")?;
            if m == "POST" && p == "/api/listenin" {
                self.publish_listen()
            }
            return result;
        }
        if [
            "/api/tournaments",
            "/api/data-source",
            "/api/realtime-push",
            "/api/result-push",
        ]
        .iter()
        .any(|prefix| p.starts_with(prefix))
        {
            return self.sports(m, p, b);
        }
        match (m, p) {
            ("GET", "/api/account") => return Ok(self.cloud.snapshot()),
            ("POST" | "PATCH", p)
                if p.starts_with("/api/account/") && !p[13..].starts_with("sso-") =>
            {
                return self.account(&p[13..], b)
            }
            ("GET", "/api/tournament-standings") => {
                let live = lock(&self.live);
                let cup = live.settings["tournaments"]["items"]
                    .as_array()
                    .and_then(|a| a.iter().find(|v| v["id"] == q["id"]))
                    .ok_or("404:锦标赛不存在")?;
                return Ok(tournaments::standings(
                    cup,
                    text(q, "stage"),
                    text(q, "group"),
                ));
            }
            ("GET", "/api/lan-game-local") => return Ok(self.lan.snapshot(self)),
            ("GET", "/api/health") => return Ok(self.status(&lock(&self.live))),
            ("GET", "/api/state") => {
                let l = lock(&self.live);
                return Ok(
                    json!({"settings":l.settings,"status":self.status(&l),"match":l.engine.full_frame(),"gsi":l.engine.raw}),
                );
            }
            ("GET" | "PUT", "/api/hud-output") => {
                if m=="PUT"{
                    let enabled=b["enabled"].as_bool().filter(|_|b.as_object().is_some_and(|m|m.len()==1)).ok_or("HUD 输出开关无效")?;
                    let mut store=lock(&self.store);
                    sync::write_guard(self,generation)?;
                    if store.extras["hudEnabled"]!=enabled{
                        store.set_extra("hudEnabled",json!(enabled))?;
                        self.refresh(&store);
                    }
                }
                return Ok(json!({"enabled":lock(&self.live).hud}));
            }
            ("POST", "/api/mode" | "/api/demo" | "/api/events" | "/gsi") => {
                let start = Instant::now();
                let mut cup = if p == "/gsi" {
                    Some(lock(&self.cups))
                } else {
                    None
                };
                let mut live = lock(&self.live);
                let l = &mut *live;
                let out = match p {
                    "/api/mode" => {
                        l.demo = match text(b, "mode") {
                            "demo" => true,
                            "live" => false,
                            _ => return Err("无效的数据源".into()),
                        };
                        l.chat = Chat::default();
                        l.chat.duration=l.preferences["chatDuration"].as_i64().unwrap_or(8);
                        self.feeds.reset();
                        self.lan.reset();
                        self.maintenance.clear_gsi();
                        self.output(l, "chat-display", &V::Null);
                        if l.demo {
                            l.engine.set_demo(&l.settings, t)
                        } else {
                            l.last = 0;
                            l.engine.reset(&l.settings, t)
                        }
                        self.emit(
                            "output",
                            "settings",
                            &l.engine.program_settings(&l.settings),
                        );
                        self.status(l)
                    }
                    "/api/demo" => {
                        l.engine.demo(b, &l.settings, t)?;
                        json!({"scenario":b["scenario"]})
                    }
                    "/api/events" => {
                        let e = l.engine.kill(b, t)?;
                        if !l.demo {
                            self.feeds.event(&e, &l.engine.frame, &l.settings, "manual");
                            self.lan.event(&e, &l.settings)
                        }
                        e
                    }
                    _ => {
                        if b["auth"]["token"] != self.token {
                            return Err("401:GSI token 无效，请重新导出配置".into());
                        }
                        if !b["provider"].is_object() {
                            return Err("无效的 GSI 数据".into());
                        }
                        if l.demo {
                            return Ok(json!({"ok":true,"ignored":"demo mode"}));
                        }
                        if let Some(c) = cup.as_mut() {
                            if !c.accept(b) {
                                return Ok(
                                    json!({"ok":true,"ignored":"previous fixture gameover"}),
                                );
                            }
                        }
                        l.engine.ingest(b.clone(), &l.settings, t)?;
                        // Publish an automatic map result before the GSI frame that produced it.
                        // Never wait on the store while holding the live lock. A busy store is retried by tick.
                        if let Ok(mut s) = self.store.try_lock() {
                            if let Some(patch) = l.engine.take_patch() {
                                match s.patch(&patch) {
                                    Ok(settings) => {
                                        l.settings = settings;
                                        for room in ["editor", "control", "output"] {
                                            self.emit(room, "settings", &l.settings)
                                        }
                                        self.replay.dirty.store(true, Ordering::Release);
                                    }
                                    Err(e) => log(&self.profile, &e),
                                }
                            }
                        }
                        self.replay.frame(&l.engine.frame);
                        if let Some(c) = cup.as_mut() {
                            c.observe(&l.engine.frame, &l.settings)
                        }
                        self.feeds
                            .observe(&l.engine.frame, &l.settings, &l.engine.raw);
                        lock(&self.director).ingest(&l.engine.raw, &l.engine.frame["phase"], t);
                        l.last = t;
                        l.packets += 1;
                        l.chat.flush(&l.engine.frame, t);
                        self.maintenance.gsi(start.elapsed().as_secs_f64() * 1000.);
                        json!({"ok":true})
                    }
                };
                self.flush(l);
                if p == "/api/mode" {
                    self.output(l, "status", &out)
                }
                if let Some(c) = cup.as_mut() {
                    if let Some(next) = c.take_settings() {
                        let old = l.settings.clone();
                        drop(live);
                        let mut s = lock(&self.store);
                        if s.settings == old {
                            s.apply(next)?;
                            self.refresh(&s)
                        }
                    }
                }
                return Ok(out);
            }
            ("GET" | "POST", "/api/chat-display") => {
                let mut live = lock(&self.live);
                let l = &mut *live;
                if m == "POST" {
                    l.chat.command(b, &l.settings, t)?;
                    self.output(l, "chat-display", &l.chat.program)
                }
                return Ok(l.chat.state(&l.settings,json!({"mode":if l.demo{"demo"}else{"live"},"gsi":!l.demo&&t-l.last<6000,"hlae":self.peers.available_permits()<2,"log":l.chat.log_status()})));
            }
            ("GET" | "PUT", "/api/director-radar") => {
                let mut s = lock(&self.store);
                if m == "PUT" {
                    sync::write_guard(self, generation)?;
                    if !(12..=42).contains(&number(b, "playerSize"))
                        || !(10..=40).contains(&number(b, "iconSize"))
                        || !b["highlightHeldUtility"].is_boolean()
                        || !b["showTrajectories"].is_boolean()
                    {
                        return Err("导播地图设置无效".into());
                    }
                    s.set_extra("directorRadar", b.clone())?;
                }
                return Ok(json!({"options":s.extras["directorRadar"]}));
            }
            _ => {}
        }
        if p.starts_with("/api/observer/")
            || matches!(p, "/api/camera-test-cleanup" | "/api/lan-observer-local")
        {
            if m != "GET" {
                sync::write_guard(self, generation)?
            }
            if m != "GET" && lock(&self.live).compatibility["readOnly"] == true {
                return Err("SETTINGS_READ_ONLY:当前配置只读".into());
            }
            let out = crate::director::request(&self.director, m, p, q, b, bytes)
                .ok_or("404:未知导播接口")??;
            self.save_director()?;
            return Ok(out);
        }
        let mut s = lock(&self.store);
        if m != "GET" {
            sync::write_guard(self, generation)?
        }
        if matches!(p, "/api/media/lease" | "/api/media/release") {
            return s
                .request(m, p, q, b, bytes, &V::Null)
                .ok_or("404:音频接口无效")?;
        }
        if m != "GET" && s.compatibility["readOnly"] == true {
            return Err("SETTINGS_READ_ONLY:当前配置只读".into());
        }
        if p == "/api/settings"
            && b["schemaVersion"].as_u64() > s.compatibility["schemaVersion"].as_u64()
        {
            return Err("SETTINGS_VERSION_TOO_NEW:配置版本过高".into());
        }
        let mut input = None;
        let frame = {
            let l = lock(&self.live);
            if p == "/api/library/import-current" && l.demo {
                return Err("409:演示模式不支持导入".into());
            }
            if p == "/api/preflight" {
                input = Some(
                    json!({"status":self.status(&l),"hudEnabled":l.hud,"authorized":true,"signedIn":!self.cloud.snapshot()["user"].is_null(),"events":{"connected":self.peers.available_permits()<2,"lastEventAt":self.last_event.load(Ordering::Relaxed)},"observer":lock(&self.director).preflight(),"matchId":self.feeds.match_id(),"source":self.feed_state("/api/data-source"),"result":self.feed_state("/api/result-push"),"realtime":self.feed_state("/api/realtime-push"),"hasAllPlayers":l.engine.raw["allplayers"].as_object().is_some_and(|a|!a.is_empty())}),
                );
            }
            l.engine.frame.clone()
        };
        if p == "/api/config/import" && !self.replay.importing_allowed() {
            return Err("409:请先停止回放并结束当前操作".into());
        }
        let out = s
            .request(m, p, q, input.as_ref().unwrap_or(b), bytes, &frame)
            .ok_or_else(|| format!("404:未注册接口 {m} {p}"))??;
        if m != "GET" {
            self.refresh(&s);
            if p == "/api/config/import" {
                let _ = self.feeds.invalidate();
                lock(&self.director).configure(&s.extras, &self.cloud.identity(), s.owner())
            }
        }
        Ok(out)
    }

    pub async fn serve(self: Arc<Self>, listener: std::net::TcpListener) -> Result<(), String> {
        let listener = tokio::net::TcpListener::from_std(listener).map_err(err)?;
        let _ = self.weak.set(Arc::downgrade(&self));
        let hub = Arc::downgrade(&self);
        self.io
            .ns("/", async move |s: SocketRef, TryData(auth): TryData<V>| {
                if let Some(h) = hub.upgrade() {
                    h.connect(s, auth.unwrap_or_default())
                }
            });
        let hub = Arc::downgrade(&self);
        self.io.ns("/observer", async move |s: SocketRef| {
            let Some(h) = hub.upgrade() else { return };
            let mut d = lock(&h.director);
            d.clients(h.io.of("/observer").map_or(0, |ns| ns.sockets().len()));
            let _ = s.emit("director:tick", &d.snapshot());
            drop(d);
            // A draft belongs only to this observer and never goes through the saved preset queue.
            let (draft, mut edits) = tokio::sync::watch::channel(Some(V::Null));
            let cancel = draft.clone();
            s.on(
                "cinematics:diagnose",
                async move |TryData(input): TryData<V>| {
                    if let Ok(input) = input {
                        if input.is_null()
                            || (input.is_object() && input.to_string().len() <= 256 * 1024)
                        {
                            let _ = draft.send(Some(input));
                        }
                    }
                },
            );
            let client = s.clone();
            let preview = hub.clone();
            tokio::spawn(async move {
                let mut previous = V::Null;
                let mut active = false;
                while client.connected() {
                    if active {
                        tokio::time::sleep(Duration::from_millis(60)).await;
                    } else if edits.changed().await.is_err() {
                        break;
                    }
                    let Some(h) = preview.upgrade() else { break };
                    let result = {
                        let latest = edits.borrow_and_update();
                        let Some(input) = latest.as_ref() else { break };
                        active = !input.is_null();
                        if !active {
                            previous = V::Null;
                            continue;
                        }
                        lock(&h.director).diagnose_draft(input)
                    };
                    if result != previous {
                        if client.emit("cinematics:diagnosis", &result).is_err() {
                            break;
                        }
                        previous = result;
                    }
                }
            });
            let hub = hub.clone();
            s.on_disconnect(async move |socket: SocketRef| {
                let _ = cancel.send(None);
                if let Some(h) = hub.upgrade() {
                    let n = h.io.of("/observer").map_or(0, |ns| {
                        ns.sockets().iter().filter(|s| s.id != socket.id).count()
                    });
                    lock(&h.director).clients(n);
                }
            });
        });
        let dist = self.resources.join("dist");
        if !dist.join("index.html").is_file() {
            return Err(format!("缺少前端资源 {}", dist.display()));
        }
        let mut app = Router::new()
            .route("/gsi", any(api))
            .route("/api/{*rest}", any(api))
            .route("/desktop", get(desktop::upgrade))
            .route("/instance", axum::routing::post(desktop::instance))
            .route("/observer-hlae", get(events))
            .route("/broadcast-events", get(events))
            .nest_service("/uploads", ServeDir::new(self.data.join("uploads")));
        for p in ["/", "/overlay", "/preview", "/observer-hud"] {
            app = app.route_service(p, ServeFile::new(dist.join("index.html")))
        }
        let app = app
            .fallback_service(ServeDir::new(dist))
            .layer(self.layer.clone())
            .layer(middleware::from_fn_with_state(self.clone(), guard))
            .with_state(self.clone());
        let h = self.clone();
        tokio::spawn(async move {
            if let Err(e) = axum::serve(listener, app).await {
                log(&h.profile, &err(e));
                post(&h.commands, json!({"op":"exit","code":1}));
            }
        });
        let h = self.clone();
        thread::Builder::new()
            .name("studio-clock".into())
            .spawn(move || {
                let mut next = Instant::now();
                let mut health = next + Duration::from_secs(1);
                loop {
                    let n = Instant::now();
                    h.tick(n >= health);
                    if n >= health {
                        health = n + Duration::from_secs(1)
                    }
                    next += Duration::from_millis(50);
                    if next < n {
                        next = n + Duration::from_millis(50)
                    }
                    thread::sleep(next.saturating_duration_since(Instant::now()))
                }
            })
            .map_err(err)?;
        self.start_voice();
        self.feed_loop();
        let audio = self.clone();
        thread::spawn(move || loop {
            thread::sleep(Duration::from_millis(200));
            audio.publish_listen();
        });
        chat::follow(self.clone());
        self.start_cloud();
        Ok(())
    }
}
async fn guard(State(h): State<Arc<Hub>>, req: Request, next: Next) -> Response {
    let host = req
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let allowed = [
        format!("127.0.0.1:{}", h.port),
        format!("localhost:{}", h.port),
    ];
    if !allowed.iter().any(|s| s == host) {
        return failure("403:无效的本机地址");
    }
    if let Some(o) = req.headers().get(header::ORIGIN) {
        if !allowed.iter().any(|s| o == format!("http://{s}").as_str()) {
            return failure("403:仅允许本地控制台操作");
        }
    }
    let svg = req.uri().path().starts_with("/uploads/");
    let api = req.uri().path().starts_with("/api/");
    let document = matches!(req.uri().path(), "/" | "/index.html" | "/overlay" | "/preview" | "/observer-hud");
    let mut r = next.run(req).await;
    r.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    if svg {
        r.headers_mut().insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(
                "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
            ),
        );
    }
    if api || document {
        r.headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    r
}
fn failure(msg: &str) -> Response {
    let (prefix, desc) = msg.split_once(':').unwrap_or(("", msg));
    let mut out = json!({"error":msg});
    let code = match prefix {
        "WORK_COPY_CONFLICT"
        | "LAYOUT_REVISION_CONFLICT"
        | "DRAFT_OWNER_CONFLICT"
        | "WORK_COPY_SWITCHING"
        | "SETTINGS_READ_ONLY"
        | "SETTINGS_VERSION_TOO_NEW" => {
            out = json!({"error":desc,"code":prefix});
            409
        }
        _ => prefix
            .parse::<u16>()
            .ok()
            .filter(|n| (400..600).contains(n))
            .inspect(|_| out["error"] = json!(desc))
            .unwrap_or(400),
    };
    (
        StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_REQUEST),
        Json(out),
    )
        .into_response()
}
fn download(bytes: Vec<u8>, file: &str, typ: &'static str) -> Response {
    let mut r = Body::from(bytes).into_response();
    r.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(typ));
    if let Ok(h) = HeaderValue::from_str(&format!(
        "attachment; filename*=UTF-8''{}",
        url::form_urlencoded::byte_serialize(file.as_bytes()).collect::<String>()
    )) {
        r.headers_mut().insert(header::CONTENT_DISPOSITION, h);
    }
    r
}
async fn api(State(h): State<Arc<Hub>>, req: Request) -> Response {
    let m = req.method().as_str().to_string();
    let p = req.uri().path().to_string();
    if m == "GET" && p.starts_with("/api/listenin/audio/") {
        let file = match h.listen.audio(&p["/api/listenin/audio/".len()..]) {
            Ok(f) => f,
            Err(e) => return failure(&e),
        };
        use tower::ServiceExt;
        return match ServeFile::new(file).oneshot(req).await {
            Ok(r) => r.into_response(),
            Err(never) => match never {},
        };
    }
    if m == "GET" && p == "/api/gsi-config" {
        return download(
            gsi_config(h.port, &h.token).into_bytes(),
            "gamestate_integration_fluent.cfg",
            "text/plain; charset=utf-8",
        );
    }
    let mut q = json!({});
    for (k, v) in url::form_urlencoded::parse(req.uri().query().unwrap_or("").as_bytes()) {
        q[k.as_ref()] = json!(v)
    }
    const PREF_SCOPE:&str="x-fluent-preferences-scope";
    let pref_scope=req.headers().get(PREF_SCOPE).and_then(|v|v.to_str().ok()).map(String::from);
    let typ = req
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("");
    let sync_scope=req.headers().get("x-fluent-sync-scope").and_then(|v|v.to_str().ok()).map(str::to_owned);
    let binary = m == "POST"
        && matches!(
            p.as_str(),
            "/api/config/import"
                | "/api/layouts/import"
                | "/api/observer/cinematics/import-file"
                | "/api/audio"
                | "/api/client-background"
        );
    if binary
        && !(typ == "application/octet-stream"
            || p == "/api/audio" && typ.starts_with("audio/")
            || p == "/api/client-background" && typ.starts_with("image/"))
    {
        return failure("415:文件格式无效");
    }
    let generation = h.generation.load(Ordering::Acquire);
    let _permit = if binary {
        match h.uploads.try_acquire() {
            Ok(v) => Some(v),
            Err(_) => return failure("429:请等待上一项导入完成"),
        }
    } else {
        None
    };
    let limit = if binary {
        if p.starts_with("/api/observer/") {
            32
        } else {
            256
        }
    } else if p.starts_with("/api/tournaments") {
        12
    } else {
        2
    };
    let Ok(bytes) = to_bytes(req.into_body(), limit * 1024 * 1024).await else {
        return failure("413:请求过大");
    };
    let b = if binary || bytes.is_empty() {
        json!({})
    } else {
        match serde_json::from_slice::<V>(&bytes) {
            Ok(v) if v.is_object() || v.is_array() => v,
            _ => return failure("无效的 JSON"),
        }
    };
    let work = h.clone();
    let result = tokio::task::spawn_blocking(move || {
        if generation != work.generation.load(Ordering::Acquire)
            && m != "GET"
            && p.starts_with("/api/")
        {
            return Err("WORK_COPY_CONFLICT:工作副本已变更".into());
        }
        if p=="/api/sync/config" {
            let mut response=if m=="GET"{Json(work.shared_configuration()).into_response()}else if m=="PUT"||m=="POST"{
                let expected=sync_scope.as_deref().ok_or("WORK_COPY_CONFLICT:缺少同步工作副本标识")?;
                if lock(&work.store).token()!=expected{return Err("WORK_COPY_CONFLICT:工作副本已变更".into())}
                Json(work.apply_shared_configuration(&b)?).into_response()
            }else{return Err("404:同步配置接口无效".into())};
            if m=="GET"{response.headers_mut().insert("x-fluent-sync-scope",HeaderValue::from_str(lock(&work.store).token()).map_err(err)?);}
            return Ok(response)
        }
        if p=="/api/client-preferences" || p=="/api/client-background"&&pref_scope.is_some(){
            let mut store=lock(&work.store);
            sync::write_guard(&work,generation)?;
            if m!="GET"&&pref_scope.as_deref()!=Some(store.token()){
                return Err("WORK_COPY_CONFLICT:工作副本已变更，请重新读取客户端偏好".into())
            }
            let out=store.request(&m,&p,&q,&b,&bytes,&V::Null).ok_or("404:无效的偏好操作")??;
            if m!="GET"{work.refresh(&store)}
            let mut reply=Json(out).into_response();
            reply.headers_mut().insert(PREF_SCOPE,HeaderValue::from_str(store.token()).map_err(err)?);
            return Ok(reply)
        }
        if m == "GET" && matches!(p.as_str(), "/api/config/export" | "/api/layouts/export") {
            let layout = p.contains("layouts");
            let bytes = lock(&work.store).export(layout, &q)?;
            return Ok(download(
                bytes,
                if layout {
                    "FluentStudio.fluentlayout"
                } else {
                    "FluentStudio-Configuration.fluentconfig"
                },
                "application/octet-stream",
            ));
        }
        let out = work.request_at(&m, &p, &q, &b, &bytes, generation)?;
        if let Some(blob) = out["$binary"].as_str() {
            return Ok(download(
                STANDARD.decode(blob).map_err(err)?,
                text(&out, "filename"),
                "application/octet-stream",
            ));
        }
        if p == "/api/observer/cinematics/export" {
            return Ok(download(
                serde_json::to_vec(&out).map_err(err)?,
                "FluentStudio-CameraPaths.fluentcampath",
                "application/json",
            ));
        }
        Ok::<_, String>(Json(out).into_response())
    })
    .await;
    match result {
        Ok(Ok(r)) => r,
        Ok(Err(e)) => failure(&e),
        Err(e) => {
            log(&h.profile, &err(e));
            failure("500:服务处理失败")
        }
    }
}
async fn events(
    State(h): State<Arc<Hub>>,
    uri: axum::http::Uri,
    headers: HeaderMap,
    Query(q): Query<V>,
    ws: WebSocketUpgrade,
) -> Response {
    if headers.contains_key("origin") {
        return failure("403:拒绝浏览器连接");
    }
    let token = text(&q, "token");
    if uri.path() == "/observer-hlae" {
        let Some(id) = lock(&h.director).open_connection(token) else {
            return failure("403:无效的导播连接");
        };
        return ws
            .max_message_size(512 * 1024)
            .on_failed_upgrade({
                let h = h.clone();
                move |_| lock(&h.director).close_connection(id)
            })
            .on_upgrade(move |socket| hlae(h, socket, id));
    }
    let expected = format!(
        "{:x}",
        Sha256::digest(format!("fluent-hlae-v1:{}", h.token))
    );
    if token != expected {
        return failure("403:无效的事件连接");
    }
    let Ok(peer) = h.peers.clone().try_acquire_owned() else {
        return failure("429:连接数过多");
    };
    ws.max_message_size(4096)
        .on_upgrade(move |mut socket| async move {
            let _peer = peer;
            let mut rate = Rate::default();
            while let Some(Ok(m)) = socket.recv().await {
                let Message::Text(data) = m else { continue };
                if !rate.allow(32) {
                    continue;
                }
                let Ok(v) = serde_json::from_str::<V>(&data) else {
                    continue;
                };
                let id = text(&v, "id");
                if !id.starts_with("hlae-")
                    || !(6..=81).contains(&id.len())
                    || !id
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                {
                    continue;
                }
                let t = now();
                let mut live = lock(&h.live);
                let l = &mut *live;
                if l.demo {
                    continue;
                }
                match text(&v, "type") {
                    "player_chat" => l.chat.receive(v, &l.engine.frame, t, t - l.last < 6000),
                    "player_disconnect" => l.engine.disconnect(text(&v, "steamId"), t),
                    "player_death" => {
                        if let Ok(e) = l.engine.kill(&v, t) {
                            h.feeds.event(&e, &l.engine.frame, &l.settings, "hlae");
                            h.lan.event(&e, &l.settings)
                        }
                    }
                    _ => continue,
                }
                h.last_event.store(t, Ordering::Relaxed);
                h.flush(l);
            }
        })
}
#[derive(Default)]
struct Rate {
    start: i64,
    hits: u32,
}
impl Rate {
    fn allow(&mut self, max: u32) -> bool {
        if now() - self.start >= 1000 {
            self.start = now();
            self.hits = 0
        }
        self.hits += 1;
        self.hits <= max
    }
}
async fn hlae(h: Arc<Hub>, mut ws: WebSocket, id: u64) {
    let mut interval = tokio::time::interval(Duration::from_millis(16));
    let mut rate = Rate::default();
    'run: loop {
        tokio::select! {
        v=ws.recv()=>match v{Some(Ok(Message::Text(data)))=>if rate.allow(240){if let Ok(v)=serde_json::from_str(&data){lock(&h.director).receive_from(id,&v)}},Some(Ok(Message::Close(_)))|Some(Err(_))|None=>break,_=>{}},
        _=interval.tick()=>{let Some(messages)=lock(&h.director).outgoing_for(id) else{break 'run};for v in messages{if ws.send(Message::Text(v.to_string().into())).await.is_err(){break 'run}}}
        }
    }
    lock(&h.director).close_connection(id);
}

fn editor(socket: SocketRef, mut settings: V) {
    let (tx, mut rx) = tokio::sync::watch::channel(json!({}));
    socket.on("editor:scene", async move |TryData(v): TryData<V>| {
        if let Ok(v) = v {
            if v.is_object() {
                let _ = tx.send(v);
            }
        }
    });
    tokio::spawn(async move {
        let mut clock = tokio::time::interval(Duration::from_millis(100));
        clock.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut program = program::Program::default();
        let mut scene = "game".to_string();
        let mut tick = 0;
        while socket.connected() {
            tokio::select! {_=clock.tick()=>{},r=rx.changed()=>{if r.is_err(){break}
                       let v=rx.borrow_and_update();
                       scene=text(&v,"scene").to_string();for k in ["event","stage"]{if v[k].is_string(){settings[k]=v[k].clone()}}
                       for k in ["teams","matchRules","broadcast","players","canvas","logic","studio","media","visible","sponsors","announcement","focus","library","radar","output","veto","mapScoreSync"]{
            if v[k].is_object()||matches!(k,"sponsors"|"veto")&&v[k].is_array()||k=="mapScoreSync"&&v[k].is_boolean(){settings[k]=v[k].clone()}}
                       }}
            tick += 1;
            let mut frame = match_engine::editor_frame(tick, &scene, &settings, now());
            let raw = frame["gsi"].take();
            program.apply(&mut frame["match"], &raw, &settings, true, true, now());
            frame["gsi"] = raw;
            if tick > 1 {
                frame.as_object_mut().unwrap().remove("events");
            }
            if socket.emit("editor:frame", &frame).is_err() {
                break;
            }
        }
    });
}
