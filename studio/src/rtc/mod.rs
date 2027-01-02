//! Lazy, receive-only Agora native client. Each room uses separately authorized media credentials.
mod capture;
mod identity;
use capture::Track;
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    ffi::{c_char, c_void, CStr, CString},
    fs,
    os::windows::ffi::OsStrExt,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError, SyncSender},
        Arc, Mutex, MutexGuard,
    },
    thread,
    time::{Duration, Instant},
};
use uuid::Uuid;
type R<T = ()> = Result<T, String>;
fn s(v: &V) -> &str {
    v.as_str().unwrap_or("")
}
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|err| err.into_inner())
}
fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
fn numeric(v: &V) -> Option<u32> {
    v.as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .or_else(|| s(v).parse().ok())
        .filter(|id| *id > 0)
}
fn text(v: &V) -> String {
    if v.is_number() {
        v.to_string()
    } else {
        s(v).to_owned()
    }
}
type Callback = unsafe extern "C" fn(*mut c_void, *const c_char, i32, u32, i32, *const i16, i32);
type DataCallback = unsafe extern "C" fn(*mut c_void, *const c_char, u32, *const u8, i32);
unsafe extern "C" {
    fn fs_rtc_probe(dll: *const u16) -> i32;
    fn fs_rtc_open(
        dll: *const u16,
        app: *const c_char,
        ctx: *mut c_void,
        callback: Callback,
        message: DataCallback,
        out: *mut *mut c_void,
    ) -> i32;
    fn fs_rtc_join(
        handle: *mut c_void,
        channel: *const c_char,
        uid: u32,
        token: *const c_char,
    ) -> i32;
    fn fs_rtc_renew(
        handle: *mut c_void,
        channel: *const c_char,
        uid: u32,
        token: *const c_char,
    ) -> i32;
    fn fs_rtc_leave(handle: *mut c_void, channel: *const c_char, uid: u32);
    fn fs_rtc_pull(handle: *mut c_void);
    fn fs_rtc_close(handle: *mut c_void);
}
const HASHES: &str = include_str!("SHA256SUMS");
fn library(path: &Path) -> R<Vec<u16>> {
    let dir = path.canonicalize().map_err(|_| "未找到声网 RTC 组件")?;
    for line in HASHES.lines() {
        let (expected, name) = line.split_once("  ").ok_or("RTC 组件清单无效")?;
        let mut hash = Sha256::new();
        let mut file =
            fs::File::open(dir.join(name)).map_err(|_| format!("RTC 组件缺失：{name}"))?;
        std::io::copy(&mut file, &mut hash).map_err(|e| e.to_string())?;
        if format!("{:x}", hash.finalize()) != expected {
            return Err(format!("RTC 组件校验失败：{name}"));
        }
    }
    let dll = dir
        .join("agora_rtc_sdk.dll")
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect::<Vec<_>>();
    if unsafe { fs_rtc_probe(dll.as_ptr()) } != 0 {
        return Err("声网 RTC 运行库版本或依赖不匹配".into());
    }
    Ok(dll)
}
struct Native {
    handle: *mut c_void,
    _callback: Box<Dispatch>,
    app: String,
}
impl Drop for Native {
    fn drop(&mut self) {
        // Synchronous SDK release joins all native callback threads before freeing Dispatch.
        unsafe { fs_rtc_close(self.handle) }
    }
}
struct Dispatch {
    sender: SyncSender<Msg>,
    dropped: AtomicBool,
}
unsafe extern "C" fn callback(
    ctx: *mut c_void,
    channel: *const c_char,
    kind: i32,
    uid: u32,
    code: i32,
    pcm: *const i16,
    count: i32,
) {
    if ctx.is_null() || channel.is_null() {
        return;
    }
    // SDK strings and PCM are borrowed only for this callback.
    let ctx = unsafe { &*(ctx as *const Dispatch) };
    let Ok(channel) = unsafe { CStr::from_ptr(channel) }.to_str() else {
        return;
    };
    let samples = if kind == 0 {
        if pcm.is_null() || !(1..=4800).contains(&count) {
            return;
        }
        unsafe { std::slice::from_raw_parts(pcm, count as usize) }.to_vec()
    } else {
        vec![]
    };
    if ctx
        .sender
        .try_send(Msg::Event {
            channel: channel.into(),
            kind,
            uid,
            code,
            samples,
            at: now(),
        })
        .is_err()
    {
        ctx.dropped.store(true, Ordering::Relaxed)
    }
}
unsafe extern "C" fn data_callback(
    ctx: *mut c_void, channel: *const c_char, sender: u32, bytes: *const u8, count: i32,
) {
    if ctx.is_null() || channel.is_null() || bytes.is_null() || !(1..=2048).contains(&count) { return; }
    let Ok(channel) = (unsafe { CStr::from_ptr(channel) }).to_str() else { return };
    let data = unsafe { std::slice::from_raw_parts(bytes, count as usize) };
    let Some((uid, muted)) = identity::metadata(sender, data) else { return };
    let dispatch = unsafe { &*(ctx as *const Dispatch) };
    if dispatch.sender.try_send(Msg::Identity {
        channel:channel.into(),rtc:sender,uid,muted,
    }).is_err() { dispatch.dropped.store(true, Ordering::Relaxed); }
}

impl Native {
    fn new(dir: &Path, app: &str, sender: SyncSender<Msg>) -> R<Self> {
        let dll = library(dir)?;
        let app_id = CString::new(app).map_err(|_| "RTC App ID 无效")?;
        let mut dispatch = Box::new(Dispatch {
            sender,
            dropped: AtomicBool::new(false),
        });
        let mut handle = std::ptr::null_mut();
        let rc = unsafe {
            fs_rtc_open(
                dll.as_ptr(),
                app_id.as_ptr(),
                (&mut *dispatch as *mut Dispatch).cast(),
                callback,
                data_callback,
                &mut handle,
            )
        };
        if rc != 0 || handle.is_null() {
            return Err(format!("声网 RTC 初始化失败（{rc}）"));
        }
        Ok(Self {
            handle,
            _callback: dispatch,
            app: app.into(),
        })
    }
    fn join(&self, room: &RoomInfo, token: &str, renew: bool) -> R {
        let token = CString::new(token).map_err(|_| "RTC 频道凭证无效")?;
        let rc = unsafe {
            if renew {
                fs_rtc_renew(self.handle, room.name.as_ptr(), room.uid, token.as_ptr())
            } else {
                fs_rtc_join(self.handle, room.name.as_ptr(), room.uid, token.as_ptr())
            }
        };
        if rc == 0 {
            Ok(())
        } else {
            Err(format!("声网频道连接失败（{rc}）"))
        }
    }
}
#[derive(Default)]
struct View {
    states: HashMap<String, V>,
    recordings: Vec<V>,
    recording_error: String,
}
type Shared = Arc<Mutex<View>>;
struct RoomInfo {
    bot: String,
    channel: String,
    name: CString,
    uid: u32,
    dir: PathBuf,
}
#[derive(Clone)]
struct Member {
    uid: String,
    name: String,
    rtc: Option<u32>,
    muted: Option<bool>,
    conflict: bool,
    profile_rtc: Option<u32>,
    profile_muted: Option<bool>,
    declared_conflict: bool,
    identity_source: &'static str,
}
struct Room {
    info: RoomInfo,
    phase: &'static str,
    error: String,
    renew: bool,
    roster: Vec<Member>,
    tracks: HashMap<u32, Track>,
    claims: HashMap<u32, String>,
    peer_cleanup: i64,
}
impl Room {
    fn new(info: RoomInfo) -> Self {
        Self {
            info,
            phase: "joining",
            error: String::new(),
            renew: false,
            roster: vec![],
            tracks: HashMap::new(),
            claims: HashMap::new(),
            peer_cleanup: 0,
        }
    }
    fn roster(&mut self, input: &V, view: &Shared) {
        self.update_roster(input, view)
    }
    fn event(&mut self, kind: i32, uid: u32, code: i32, samples: &[i16], at: i64, view: &Shared) {
        match kind {
            1 => {
                self.phase = "connected";
                self.error.clear()
            }
            6 => {
                self.phase = match uid {
                    2 => "joining",
                    3 => "connected",
                    4 => "reconnecting",
                    5 => "error",
                    _ => "disconnected",
                };
                if uid == 5 {
                    self.error = format!("声网频道连接失败（{code}）")
                } else if uid == 3 {
                    self.error.clear()
                }
            }
            7 => {
                self.renew = true;
                if code != 0 {
                    self.phase = "disconnected";
                    self.error = "频道授权已到期，请重新连接".into()
                }
            }
            8 => {
                self.error = format!("声网音频错误（{code}）");
                self.phase = "error"
            }
            _ => {
                self.media_event(kind, uid, code, samples, at, view)
            }
        }
    }
    fn snapshot(&mut self, view: &Shared, closing: bool) {
        let at = now();
        if at - self.peer_cleanup >= 1000 {
            self.trim_unknown(at);
            self.peer_cleanup = at;
        }
        let mut members = Vec::with_capacity(self.roster.len());
        for m in &self.roster {
            let track = m.rtc.and_then(|id| self.tracks.get_mut(&id));
            if let Some(t) = track.as_deref() {
                if closing || self.phase != "connected" || at - t.last > 350 {
                    if t.speaking || closing {
                        if let Some(t) = self.tracks.get_mut(&m.rtc.unwrap()) {
                            t.stop(m, &self.info, view)
                        }
                    }
                }
            }
            if closing {
                continue;
            }
            let t = m.rtc.and_then(|id| self.tracks.get(&id));
            let speaking = t.is_some_and(|t| t.speaking)
                && !m.conflict
                && m.muted != Some(true)
                && self.phase == "connected";
            members.push(json!({"uid":m.uid,"name":m.name,"rtc":m.rtc.map(|id|id.to_string()).unwrap_or_default(),"inChannel":true,"identityConflict":m.conflict,"identitySource":m.identity_source,
                "connected":t.is_some_and(|t|t.connected),"published":t.is_some_and(|t|t.published),"micMuted":m.muted.or_else(||t.and_then(|t|t.muted)),"speaking":speaking,
                "volume":if speaking{(t.unwrap().volume*100.).round()/100.}else{0.}}));
        }
        let mut shared = lock(view);
        if closing {
            shared.states.remove(&self.info.bot);
        } else {
            let error = if self.error.is_empty() {
                &shared.recording_error
            } else {
                &self.error
            };
            let mut state =
                json!({"phase":self.phase,"error":error,"renewToken":self.renew,"updatedAt":at});
            state["members"] = V::Array(members);
            shared.states.insert(self.info.bot.clone(), state);
        }
    }
}
enum Msg {
    Join(RoomInfo, String, String, mpsc::Sender<R>),
    Leave(String, mpsc::Sender<()>),
    Roster(String, V),
    Identity { channel: String, rtc: u32, uid: String, muted: bool },
    Event {
        channel: String,
        kind: i32,
        uid: u32,
        code: i32,
        samples: Vec<i16>,
        at: i64,
    },
    Shutdown,
}
struct Actor {
    native: Option<Native>,
    rooms: HashMap<String, Room>,
    dir: PathBuf,
    sender: SyncSender<Msg>,
    view: Shared,
}
impl Actor {
    fn leave(&mut self, bot: &str) {
        if let Some(mut room) = self.rooms.remove(bot) {
            if let Some(engine) = &self.native {
                unsafe { fs_rtc_leave(engine.handle, room.info.name.as_ptr(), room.info.uid) }
            }
            room.snapshot(&self.view, true)
        }
        if self.rooms.is_empty() {
            self.native = None
        }
    }
    fn join(&mut self, info: RoomInfo, app: &str, token: &str) -> R {
        if self.rooms.values().any(|r| {
            r.info.bot != info.bot && (r.info.channel == info.channel || r.info.uid == info.uid)
        }) {
            return Err("两个 BOT 需要不同的账号和频道".into());
        }
        if let Some(room) = self.rooms.get_mut(&info.bot).filter(|r| {
            r.info.channel == info.channel
                && r.info.uid == info.uid
                && r.info.dir == info.dir
                && r.phase == "connected"
        }) {
            if let Some(engine) = self.native.as_ref().filter(|engine| engine.app == app) {
                engine.join(&info, token, true)?;
                room.renew = false;
                return Ok(());
            }
        }
        self.leave(&info.bot);
        if self.native.is_none() {
            self.native = Some(Native::new(&self.dir, app, self.sender.clone())?)
        }
        let engine = self.native.as_ref().unwrap();
        if engine.app != app {
            return Err("两个 BOT 的声网项目不一致".into());
        }
        if let Err(e) = engine.join(&info, token, false) {
            if self.rooms.is_empty() {
                self.native = None
            }
            return Err(e);
        }
        let mut room = Room::new(info);
        room.snapshot(&self.view, false);
        self.rooms.insert(room.info.bot.clone(), room);
        Ok(())
    }
    fn run(mut self, rx: Receiver<Msg>) {
        let mut pull = Instant::now();
        let mut refresh = pull;
        loop {
            let message = if self.native.is_some() {
                rx.recv_timeout(pull.saturating_duration_since(Instant::now()))
            } else {
                rx.recv().map_err(|_| RecvTimeoutError::Disconnected)
            };
            match message {
                Ok(Msg::Shutdown) | Err(RecvTimeoutError::Disconnected) => break,
                Ok(Msg::Join(info, app, token, reply)) => {
                    let _ = reply.send(self.join(info, &app, &token));
                }
                Ok(Msg::Leave(bot, reply)) => {
                    self.leave(&bot);
                    let _ = reply.send(());
                }
                Ok(Msg::Roster(bot, members)) => {
                    if let Some(room) = self.rooms.get_mut(&bot) {
                        room.roster(&members, &self.view)
                    }
                }
                Ok(Msg::Identity { channel, rtc, uid, muted }) => {
                    if let Some(room) = self.rooms.values_mut().find(|r| r.info.channel == channel) {
                        room.claim(rtc, uid, muted, &self.view)
                    }
                }
                Ok(Msg::Event {
                    channel,
                    kind,
                    uid,
                    code,
                    samples,
                    at,
                }) => {
                    if let Some(room) = self.rooms.values_mut().find(|r| r.info.channel == channel)
                    {
                        room.event(kind, uid, code, &samples, at, &self.view)
                    }
                }
                Err(RecvTimeoutError::Timeout) => {}
            }
            let at = Instant::now();
            if let Some(engine) = &self.native {
                if at >= pull {
                    if self.rooms.values().any(|r| r.phase == "connected") {
                        unsafe { fs_rtc_pull(engine.handle) }
                    }
                    pull += Duration::from_millis(10);
                    if pull <= at {
                        pull = at + Duration::from_millis(10)
                    }
                }
                if at >= refresh {
                    if engine._callback.dropped.swap(false, Ordering::Relaxed) {
                        lock(&self.view).recording_error = "音频处理积压，录音可能不完整".into()
                    }
                    for room in self.rooms.values_mut() {
                        room.snapshot(&self.view, false)
                    }
                    refresh = at + Duration::from_millis(80)
                }
            }
        }
        self.leave("A");
        self.leave("B")
    }
}
struct Controller {
    sender: SyncSender<Msg>,
    thread: thread::JoinHandle<()>,
}
pub struct Rtc {
    dir: PathBuf,
    view: Shared,
    controller: Mutex<Option<Controller>>,
}
impl Rtc {
    pub fn new(resources: &Path) -> Self {
        Self {
            dir: resources.join("rtc"),
            view: Default::default(),
            controller: Mutex::new(None),
        }
    }
    pub fn join(
        &self,
        bot: &str,
        app_id: &str,
        channel: &str,
        uid: u32,
        token: &str,
        directory: &Path,
    ) -> R {
        if !matches!(bot, "A" | "B")
            || app_id.len() != 32
            || !app_id.bytes().all(|b| b.is_ascii_hexdigit())
            || uid == 0
            || channel.is_empty()
            || channel.len() > 64
            || token.is_empty()
            || token.len() > 8192
        {
            return Err("RTC 频道授权信息无效".into());
        }
        let name = CString::new(channel).map_err(|_| "RTC 频道无效")?;
        let info = RoomInfo {
            bot: bot.into(),
            channel: channel.into(),
            name,
            uid,
            dir: directory.into(),
        };
        let mut ctrl = lock(&self.controller);
        if ctrl.is_none() {
            let (sender, rx) = mpsc::sync_channel(1024);
            let view = self.view.clone();
            let dir = self.dir.clone();
            let tx = sender.clone();
            let thread = thread::Builder::new()
                .name("studio-rtc".into())
                .spawn(move || {
                    Actor {
                        native: None,
                        rooms: HashMap::new(),
                        dir,
                        sender: tx,
                        view,
                    }
                    .run(rx)
                })
                .map_err(|e| e.to_string())?;
            *ctrl = Some(Controller { sender, thread })
        }
        let sender = ctrl.as_ref().unwrap().sender.clone();
        drop(ctrl);
        let (tx, rx) = mpsc::channel();
        sender
            .send(Msg::Join(info, app_id.into(), token.into(), tx))
            .map_err(|_| "语音引擎已退出")?;
        rx.recv().map_err(|_| "语音引擎已退出")?
    }
    pub fn leave(&self, bot: &str) {
        let (tx, rx) = mpsc::channel();
        if let Some(ctrl) = lock(&self.controller).as_ref() {
            if ctrl.sender.send(Msg::Leave(bot.into(), tx)).is_ok() {
                let _ = rx.recv();
            }
        }
    }
    pub fn roster(&self, bot: &str, members: &V) {
        if let Some(ctrl) = lock(&self.controller).as_ref() {
            let _ = ctrl.sender.send(Msg::Roster(bot.into(), members.clone()));
        }
    }
    pub fn snapshot(&self, bot: &str) -> V {
        lock(&self.view).states.get(bot).cloned().unwrap_or_else(
            || json!({"phase":"offline","members":[],"error":"","renewToken":false}),
        )
    }
    pub fn drain(&self) -> Vec<V> {
        std::mem::take(&mut lock(&self.view).recordings)
    }
}
impl Drop for Rtc {
    fn drop(&mut self) {
        if let Some(ctrl) = lock(&self.controller).take() {
            let _ = ctrl.sender.send(Msg::Shutdown);
            let _ = ctrl.thread.join();
        }
    }
}

#[cfg(test)]
mod tests;
