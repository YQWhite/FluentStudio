//! Per-user recording journals, private audition mixes, on-air playback and ASR.
mod audio;
mod recognition;
mod portable;
pub(crate) use portable::{validate as validate_settings,default_config};
mod store;
use chrono::Utc;
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex, MutexGuard, Weak,
    },
    thread,
    time::{Duration, Instant},
};
use uuid::Uuid;
type R<T = V> = Result<T, String>;
fn now() -> i64 {
    Utc::now().timestamp_millis()
}
fn time(v: &V) -> i64 {
    v.as_f64().unwrap_or(0.) as i64
}
fn s(v: &V) -> &str {
    v.as_str().unwrap_or("")
}
fn list(v: &V) -> &[V] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn err(e: impl ToString) -> String {
    e.to_string()
}
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}
fn valid_id(id: &str) -> bool {
    id.len() == 36
        && id
            .bytes()
            .all(|b| b == b'-' || b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn valid_wav(name: &str) -> bool {
    name.strip_suffix(".wav").is_some_and(valid_id)
}
fn regular(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_file())
}
fn read_json(path: &Path) -> V {
    fs::read(path)
        .ok()
        .and_then(|v| serde_json::from_slice(&v).ok())
        .unwrap_or_default()
}
fn atomic(path: &Path, data: &[u8]) -> R<()> {
    let parent = path.parent().ok_or("文件路径无效")?;
    fs::create_dir_all(parent).map_err(err)?;
    let tmp = parent.join(format!("{}.tmp", Uuid::new_v4()));
    let result = (|| -> std::io::Result<()> {
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&tmp)?;
        file.write_all(data)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result.map_err(err)
}
fn account(user: &str) -> String {
    format!("{:x}", Sha256::digest(user.as_bytes()))[..32].to_string()
}
fn phase(name: &str, error: &str) -> V {
    json!({"phase":name,"error":error,"component":"","progress":if matches!(name,"ready"|"recognizing"){1}else{0},"downloadedBytes":0,"totalBytes":0})
}
fn teams(cfg: &V, f: &V) -> V {
    let mut rows = vec![];
    let library = list(&cfg["library"]["teams"]);
    let broadcast = &cfg["broadcast"];
    for slot in ["A", "B"] {
        let team = &cfg["teams"][slot];
        let id = if s(&team["poolId"]).is_empty() {
            slot
        } else {
            s(&team["poolId"])
        };
        let side = if cfg["matchRules"]["autoSides"] != false
            && matches!(s(&f["teamSides"][slot]), "CT" | "T")
        {
            s(&f["teamSides"][slot])
        } else {
            s(&team["side"])
        };
        let color = &broadcast[if side == "CT" { "ctColor" } else { "tColor" }];
        let brand = library
            .iter()
            .find(|p| p["id"] == id)
            .and_then(|p| p.get("color"))
            .filter(|v| !s(v).is_empty())
            .unwrap_or(color);
        rows.push(json!({"id":id,"name":team["name"],"logo":team["logo"],"side":side,"brandColor":brand,"color":color}))
    }
    for team in library {
        if !rows.iter().any(|r| r["id"] == team["id"]) {
            rows.push(json!({"id":team["id"],"name":team["name"],"logo":team["logo"],"side":null,"brandColor":team.get("color").unwrap_or(&broadcast["tColor"]),"color":broadcast["tColor"]}))
        }
    }
    V::Array(rows)
}
#[derive(Default)]
struct Lease {
    client: String,
    until: i64,
    priority: i32,
}
struct State {
    owner: String,
    generation: u64,
    store: store::Store,
    prefs: V,
    clips: Vec<V>,
    revision: u64,
    program: V,
    file: String,
    leases: [Lease; 2],
    rendering: bool,
    maintenance: i64,
    recognition: V,
    config: V,
    unreadable: bool,
    cloud_start: i64,
    worker: Option<recognition::Worker>,
}
impl State {
    fn open(profile: &Path, user: &str, generation: u64) -> Self {
        let id = account(user);
        let root = profile.join("data/listen-in").join(&id);
        let mut store = store::Store::new(&root);
        let mut prefs=portable::default_preferences();
        let mut recognition = phase("off", "");
        if let Err(e) = store.recover(&mut prefs) {
            recognition = phase("error", &e)
        }
        let _ = store.prune(time(&prefs["retentionMinutes"]));
        let clips = store.recent("", i64::MAX, "").unwrap_or_default();
        let (config, unreadable) =
            recognition::load(&profile.join("asr").join(format!("{id}.bin")));
        Self {
            owner: user.into(),
            generation,
            store,
            prefs,
            clips,
            revision: 1,
            program: V::Null,
            file: String::new(),
            leases: Default::default(),
            rendering: false,
            maintenance: now(),
            recognition,
            config,
            unreadable,
            cloud_start: i64::MAX,
            worker: None,
        }
    }
    fn cloud(&self) -> bool {
        self.config["active"] == true
    }
    fn stop(&mut self) {
        self.program = V::Null;
        self.file.clear();
        self.leases = Default::default()
    }
    fn maintain(&mut self) {
        if !self.program.is_null() && now() >= time(&self.program["endAt"]) + 150 {
            self.stop()
        }
        if now() - self.maintenance < 30000 {
            return;
        }
        self.maintenance = now();
        let minutes = time(&self.prefs["retentionMinutes"]);
        if minutes > 0 && self.store.prune(minutes).is_ok() {
            let cutoff = self.maintenance - minutes * 60000;
            self.clips.retain(|v| time(&v["end"]) >= cutoff)
        }
        let _ = store::cleanup(&self.store.root, &self.file, false);
    }
    fn claim(&mut self, b: &V) -> R {
        let id = s(&b["clientId"]);
        if !valid_id(&id.to_ascii_lowercase()) {
            return Err("音频输出标识无效".into());
        }
        let (channel, priority) = match b["output"].as_str().unwrap_or("fallback") {
            "fallback" => (0, 0),
            "main" => (0, 1),
            "obs" => (0, 2),
            "system" => (1, 0),
            _ => return Err("音频输出类型无效".into()),
        };
        let at = now();
        let lease = &mut self.leases[channel];
        if lease.until <= at || lease.client == id || priority > lease.priority {
            *lease = Lease {
                client: id.into(),
                until: at + 5000,
                priority,
            }
        }
        Ok(json!({"owner":lease.client==id,"expiresAt":lease.until}))
    }
    fn snapshot(&mut self, cfg: &V, f: &V, b: &V) -> R {
        self.maintain();
        let day = s(&b["day"]);
        let before = if let Some(v) = b.get("before") {
            v.as_i64().ok_or("录音分页位置无效")?
        } else {
            i64::MAX
        };
        let mut out = json!({"revision":self.revision,"preferences":self.prefs,"recognition":self.recognition,"cloudRecognition":self.cloud(),"teams":teams(cfg,f),"program":self.program,"engineAvailable":true,"retentionMinutes":self.prefs["retentionMinutes"],"recordingDays":self.store.days(),"historyDay":day,"nextBefore":null,"nextBeforeId":null});
        if before != i64::MAX {
            out["historyBefore"] = json!(before)
        }
        let clips = if !day.is_empty() || before != i64::MAX {
            self.store.recent(day, before, s(&b["beforeId"]))?
        } else {
            self.clips.clone()
        };
        if clips.len() == 3000 {
            out["nextBefore"] = clips[0]["start"].clone();
            out["nextBeforeId"] = clips[0]["id"].clone()
        }
        out["clips"] = V::Array(clips);
        Ok(out)
    }
    fn save(&mut self, next: V) -> R<()> {
        self.store.save(&next)?;
        self.prefs = next;
        self.revision += 1;
        Ok(())
    }
}
impl Drop for State {
    fn drop(&mut self) {
        self.worker.take();
        let _ = store::cleanup(&self.store.root, "", true);
    }
}

pub struct Listen {
    profile: PathBuf,
    resources: PathBuf,
    inner: Arc<Mutex<State>>,
}
impl Listen {
    pub fn new(profile: &Path, resources: &Path) -> Self {
        let state = State::open(profile, "local", 1);
        let out = Self {
            profile: profile.into(),
            resources: resources.into(),
            inner: Arc::new(Mutex::new(state)),
        };
        out.recognize(&mut lock(&out.inner));
        let path = profile.join("data/listen-in");
        thread::spawn(move || {
            for item in fs::read_dir(path).into_iter().flatten().flatten() {
                let name = item.file_name().to_string_lossy().into_owned();
                if item.file_type().is_ok_and(|v| v.is_dir())
                    && name.len() == 32
                    && name.bytes().all(|b| b.is_ascii_hexdigit())
                {
                    let _ = store::cleanup(&item.path(), "", false);
                }
            }
        });
        out
    }
    pub fn scope(&self, user: &str) {
        let user = if user.is_empty() { "local" } else { user };
        let mut state = lock(&self.inner);
        if state.owner == user {
            return;
        }
        *state = State::open(&self.profile, user, state.generation + 1);
        self.recognize(&mut state)
    }
    pub fn directory(&self) -> PathBuf {
        lock(&self.inner).store.root.clone()
    }
    pub fn program(&self) -> V {
        let mut state = lock(&self.inner);
        state.maintain();
        state.program.clone()
    }
    pub fn audio(&self, file: &str) -> R<PathBuf> {
        if !valid_wav(file) {
            return Err("音频标识无效".into());
        }
        let root = self.directory();
        let temp = root.join("temporary-audio").join(file);
        let target = if regular(&temp) {
            temp
        } else {
            root.join(file)
        };
        if !regular(&target)
            || !target
                .canonicalize()
                .map_err(err)?
                .starts_with(root.canonicalize().map_err(err)?)
        {
            return Err("404:录音已过期".into());
        }
        Ok(target)
    }
    pub fn add(&self, recording: &V, user: &str) -> R<()> {
        if user.is_empty() {
            return Err("录音归属无效".into());
        }
        let mut state = lock(&self.inner);
        if state.owner != user {
            let mut store =
                store::Store::new(&self.profile.join("data/listen-in").join(account(user)));
            store.add(recording, false)?;
            return Ok(());
        }
        let enabled = state.prefs["recognition"] == true
            && (!state.cloud() || time(&recording["start"]) >= state.cloud_start);
        if let Some(mut clip) = state.store.add(recording, enabled)? {
            if enabled && state.worker.as_ref().is_none_or(|w| !w.enqueue(&clip)) {
                clip["recognition"] = json!("error");
                clip["error"] = json!("识别暂停或排队过多，录音已保存在本机");
                state.store.write(&clip)?;
            }
            let key = |c: &V| (time(&c["start"]), s(&c["id"]).to_owned());
            let index = state.clips.partition_point(|c| key(c) < key(&clip));
            state.clips.insert(index, clip);
            if state.clips.len() > 3000 {
                state.clips.remove(0);
            }
            state.revision += 1;
            state.maintain()
        }
        Ok(())
    }
    fn recognize(&self, state: &mut State) {
        state.worker.take();
        if state.prefs["recognition"] != true {
            state.recognition = phase("off", "");
            return;
        }
        if state.cloud()&&recognition::needs_key(&state.config){
            state.cloud_start=i64::MAX;
            state.recognition=phase("error","已同步识别设置，请在本机为此接口填写 API Key。");
            return;
        }
        state.recognition = phase("verifying", "");
        state.cloud_start = if state.cloud() { now() } else { i64::MAX };
        state.worker = Some(recognition::Worker::start(
            Arc::downgrade(&self.inner),
            state,
            &self.profile,
            &self.resources,
        ));
    }
    pub fn asr(&self, input: &V) -> R {
        let mut state = lock(&self.inner);
        let op = s(&input["operation"]);
        let was = state.cloud();
        let file = self
            .profile
            .join("asr")
            .join(format!("{}.bin", account(&state.owner)));
        match op {
            "read" => {}
            "test" => {
                let cfg = recognition::normalize(input, &state.config)?;
                let generation = state.generation;
                drop(state);
                recognition::cloud(&cfg, audio::wav(&vec![0; 32000], 16000), "auto")?;
                state = lock(&self.inner);
                if state.generation != generation {
                    return Err("账号已切换，请重试".into());
                }
            }
            "clear" | "activate" | "local" | "resume" => {
                let mut prefs = state.prefs.clone();
                let config = match op {
                    "clear" => {
                        if file.exists() {
                            fs::remove_file(&file).map_err(err)?
                        }
                        if was {
                            prefs["recognition"] = json!(false)
                        }
                        V::Null
                    }
                    "activate" => {
                        prefs["recognition"] = json!(true);
                        let mut cfg = recognition::normalize(input, &state.config)?;
                        cfg["active"] = json!(true);
                        cfg
                    }
                    "local" if !state.config.is_null() => {
                        let mut cfg = state.config.clone();
                        cfg["active"] = json!(false);
                        cfg
                    }
                    "resume" if was&&!recognition::needs_key(&state.config) => {
                        prefs["recognition"] = json!(true);
                        state.config.clone()
                    }
                    "local" => return Ok(recognition::status(&state)),
                    _ => return Err("识别选项无效".into()),
                };
                if !config.is_null() && op != "resume" {
                    atomic(
                        &file,
                        &crate::native::protect("protect", config.to_string().as_bytes())?,
                    )?
                }
                state.config = config;
                state.unreadable = false;
                if was || op == "activate" {
                    state.save(prefs)?;
                    self.recognize(&mut state)
                }
            }
            _ => return Err("识别选项无效".into()),
        }
        Ok(recognition::status(&state))
    }
    fn preferences(&self, state: &mut State, b: &V) -> R<()> {
        if state.cloud() && b["recognition"] == true {
            return Err("请在主机语音捕获页面操作。".into());
        }
        let mut prefs = state.prefs.clone();
        if let Some(value) = b.get("retentionMinutes") {
            if !value.as_i64().is_some_and(|v| (0..=5256000).contains(&v)) {
                return Err("录音保留时间应为 1–5256000 分钟，0 表示永久保存".into());
            }
            prefs["retentionMinutes"] = value.clone()
        }
        for k in [
            "recognition",
            "recognitionAdaptive",
            "recognitionLanguage",
            "recognitionModel",
        ] {
            if let Some(v) = b.get(k) {
                if !match k {
                    "recognitionLanguage" => matches!(s(v), "zh" | "en" | "auto"),
                    "recognitionModel" => matches!(s(v), "tiny" | "small"),
                    _ => v.is_boolean(),
                } {
                    return Err("识别选项无效".into());
                }
                prefs[k] = v.clone()
            }
        }
        if let Some(v) = b.get("label") {
            prefs["label"] = json!(s(v).chars().take(70).collect::<String>())
        }
        let restart = b.get("recognition").is_some()
            || (!state.cloud() && prefs["recognitionModel"] != state.prefs["recognitionModel"]);
        state.save(prefs)?;
        if b.get("retentionMinutes").is_some() {
            state.maintenance = 0;
            state.maintain()
        }
        if restart {
            self.recognize(state)
        }
        Ok(())
    }
    fn render(&self, b: &V, cfg: &V, frame: &V, play: bool) -> R {
        let start = b["start"].as_f64().ok_or("请选择录音开始时间")?;
        let end = b["end"].as_f64().ok_or("请选择录音结束时间")?;
        if !(100.0..=180000.).contains(&(end - start)) {
            return Err("请选择 0.1 至 180 秒的回放范围".into());
        }
        let team = s(&b["teamId"]);
        let selected = list(&b["players"]);
        if team.is_empty()
            || (!b["players"].is_null() && !b["players"].is_array())
            || selected.len() > 64
        {
            return Err("请选择队伍和选手".into());
        }
        let mut state = lock(&self.inner);
        state.maintain();
        if play && !state.program.is_null() {
            return Err("当前 Listen-in 正在播出，请先停止".into());
        }
        if state.rendering {
            return Err("正在合成音轨，请稍候".into());
        }
        let clips = state.store.between(start, end, team, selected)?;
        if clips.is_empty() {
            return Err("所选范围内没有这些选手的录音".into());
        }
        let generation = state.generation;
        state.rendering = true;
        drop(state);
        let result = audio::mix(&clips, start, end);
        let mut state = lock(&self.inner);
        if generation != state.generation {
            return Err("账号已切换".into());
        }
        state.rendering = false;
        let (data, peaks) = result?;
        let file = format!("{}.wav", Uuid::new_v4());
        let url = format!("/api/listenin/audio/{file}");
        let duration = (end - start) / 1000.;
        store::add_mix(&state.store.root, &file, &data, play)?;
        if !play {
            return Ok(json!({"url":url,"duration":duration,"peaks":peaks}));
        }
        let all = teams(cfg, frame);
        let selected = list(&all)
            .iter()
            .find(|row| row["id"] == team)
            .ok_or("队伍已变更，请重新选择")?;
        let label = b["label"]
            .as_str()
            .unwrap_or(s(&state.prefs["label"]))
            .chars()
            .take(70)
            .collect::<String>();
        let mut prefs = state.prefs.clone();
        prefs["label"] = json!(label);
        state.save(prefs)?;
        let at = now() + 900;
        state.file = file;
        state.program = json!({"id":Uuid::new_v4().to_string(),"url":url,"startAt":at,"endAt":at as f64+(end-start),"sourceStart":start,"sourceEnd":end,"duration":duration,"peaks":peaks,"team":selected,"label":label,"outputError":""});
        state.snapshot(cfg, frame, &V::Null)
    }
    pub fn request(&self, m: &str, p: &str, b: &V, settings: &V, frame: &V) -> Option<R> {
        if m == "POST" && p == "/api/listenin/lease" {
            return Some(lock(&self.inner).claim(b));
        }
        if p != "/api/listenin" {
            return None;
        }
        if m == "GET" {
            return Some(lock(&self.inner).snapshot(settings, frame, &V::Null));
        }
        if m != "POST" {
            return None;
        }
        let action = s(&b["action"]);
        if matches!(action, "preview" | "play") {
            return Some(self.render(b, settings, frame, action == "play"));
        }
        let mut state = lock(&self.inner);
        match action {
            "history" => return Some(state.snapshot(settings, frame, b)),
            "preferences" => {
                if let Err(e) = self.preferences(&mut state, b) {
                    return Some(Err(e));
                }
            }
            "stop" => state.stop(),
            "output-error" => {
                if !state.program.is_null() && state.program["id"] == b["id"] {
                    state.program["outputError"] = json!(
                        "浏览器源未能播放音频，请检查 OBS 音频设置或点击浏览器允许音频后重试。"
                    )
                }
            }
            _ => return Some(Err("未知的 Listen-in 操作".into())),
        }
        Some(state.snapshot(settings, frame, &V::Null))
    }
}

#[cfg(test)]
mod tests;

pub(crate) fn recording_wav(pcm: &[u8]) -> Vec<u8> {
    audio::wav(pcm, 48000)
}
