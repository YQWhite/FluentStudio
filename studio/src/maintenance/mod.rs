//! Optional client diagnostics, upgrade notices and signed native preview updates.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use flate2::{write::GzEncoder, Compression};
use std::collections::HashMap;
mod hardware;
mod present;
#[cfg(test)]
mod tests;
mod update;
const VERSION: &str = env!("CARGO_PKG_VERSION");
const PENDING: &str = "performance-diagnostics-pending.json";
fn metric(x: f64, max: f64) -> V {
    if x.is_finite() {
        json!((x.clamp(0., max) * 10.).round() / 10.)
    } else {
        V::Null
    }
}
fn s(v: &V) -> &str {
    v.as_str().unwrap_or("")
}
fn version(v: &str) -> Option<[u64; 3]> {
    let mut values = [0u64; 3];
    let mut parts = v.split('.');
    for x in &mut values {
        let part = parts.next()?;
        if part.len() > 1 && part.starts_with('0') || !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        *x = part.parse().ok()?;
        if *x > 9_007_199_254_740_991 {
            return None;
        }
    }
    parts.next().is_none().then_some(values)
}
fn history(data: &Path, res: &Path) -> Result<(V, V), String> {
    let file = data.join("version-history.json");
    let mut h = if file.metadata().is_ok_and(|m| m.len() <= 65536) {
        read_json(&file)
    } else {
        V::Null
    };
    if h["schemaVersion"] != 1
        || version(s(&h["currentVersion"])).is_none()
        || !h["dismissedVersions"].is_array()
    {
        if file.is_file() {
            fs::copy(
                &file,
                data.join(format!("version-history.invalid-{}.json", Uuid::new_v4())),
            )
            .map_err(err)?;
        }
        h = json!({"schemaVersion":1,"currentVersion":null,"dismissedVersions":[],"pendingVersion":null});
    }
    let old = version(s(&h["currentVersion"]));
    let upgraded = old.is_some() && version(VERSION) > old;
    if old.is_none() || upgraded {
        h["currentVersion"] = json!(VERSION)
    }
    let dismissed = h["dismissedVersions"].as_array_mut().unwrap();
    dismissed.retain(|v| version(s(v)).is_some());
    if dismissed.len() > 64 {
        dismissed.drain(..dismissed.len() - 64);
    }
    let seen = dismissed.iter().any(|v| v == VERSION);
    let notes = fs::read_to_string(res.join("release-notes.txt"))
        .unwrap_or_default()
        .trim()
        .chars()
        .take(100_000)
        .collect::<String>();
    let visible = !seen
        && !notes.is_empty()
        && (upgraded || h["pendingVersion"] == VERSION || update::ack_path().is_some());
    if visible {
        h["pendingVersion"] = json!(VERSION)
    }
    if read_json(&file) != h {
        save_json(&file, &h)?
    }
    Ok((
        h,
        json!({"version":VERSION,"notes":notes,"visible":visible}),
    ))
}
struct Session {
    owner: String,
    start: Instant,
    created: i64,
    samples: Vec<V>,
    cores: Vec<V>,
    hardware: V,
    fps: Arc<Mutex<present::Fps>>,
    begin: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    sources: HashMap<String, (Instant, V)>,
    source_kind: Option<String>,
    last: Option<Instant>,
    gap: V,
    work: V,
}
impl Session {
    fn sample(&mut self, cpu: &V, ram: &V, gpu: &V, cores: &mut Vec<V>, delay: f64) -> bool {
        let t = self.start.elapsed().as_millis() as u64;
        self.sources
            .retain(|_, (at, _)| at.elapsed().as_millis() <= 1600);
        let Some((_, v)) = self
            .sources
            .values()
            .min_by_key(|(_, v)| match s(&v["kind"]) {
                "obs" if !v["fps"].is_null() => 0,
                "obs" => 1,
                "browser" => 2,
                _ => 3,
            })
        else {
            return false;
        };
        let Some(last) = self.last.filter(|at| at.elapsed().as_secs() < 6) else {
            return false;
        };
        if t >= 1800000 || self.samples.len() >= 7200 {
            return false;
        }
        self.begin.store(true, Ordering::Release);
        if let Some(kind) = v["kind"].as_str() {
            self.source_kind = Some(kind.to_owned());
        }
        let fps = lock(&self.fps).sample(t);
        self.samples.push(json!([
            t,
            self.gap.take(),
            v["fps"],
            v["drawMs"],
            v["rafGap"],
            cpu,
            ram,
            gpu,
            fps,
            metric(delay, 60000.),
            self.sources.len().min(100),
            v["rafFps"],
            metric(last.elapsed().as_secs_f64() * 1000., 60000.),
            self.work
        ]));
        if !cores.is_empty()
            && self.cores.len() < 1200
            && self.hardware["logicalCores"].as_u64().unwrap_or(0).min(256) == cores.len() as u64
        {
            let mut row = vec![json!(t)];
            row.append(cores);
            self.cores.push(V::Array(row));
        }
        true
    }
}
struct Diagnostics {
    session: Option<Session>,
    phase: &'static str,
    report_id: String,
    error: String,
    pending: V,
    user: String,
    changed: bool,
}
impl Diagnostics {
    fn state(&self) -> V {
        let mut v = json!({"phase":self.phase,"reportId":self.report_id,"error":self.error,"count":0,"canRetry":self.pending["owner"]==self.user&&!self.user.is_empty()});
        if let Some(session) = &self.session {
            v["frameCapture"] = json!(lock(&session.fps).status);
            v["count"] = json!(session.samples.len());
        }
        v
    }
    fn status(&mut self, phase: &'static str, error: &str) -> V {
        self.phase = phase;
        self.error = error.to_string();
        self.changed = true;
        self.state()
    }
}
fn encode(mut report: V) -> Result<String, String> {
    loop {
        let raw = serde_json::to_vec(&report).map_err(err)?;
        if raw.len() <= 1024 * 1024 - 4096 {
            let mut zip = GzEncoder::new(vec![], Compression::fast());
            zip.write_all(&raw).map_err(err)?;
            let compressed = STANDARD.encode(zip.finish().map_err(err)?);
            if compressed.len() <= 700000 {
                return Ok(compressed);
            }
        }
        let rows = report["cpuCores"].take();
        let Some(rows) = rows.as_array().filter(|a| !a.is_empty()) else {
            return Err("诊断报告超过服务器容量限制".into());
        };
        report["cpuCores"] = V::Array(rows.iter().skip(1).step_by(2).cloned().collect());
    }
}
pub struct Maintenance {
    diagnostics: Arc<Mutex<Diagnostics>>,
    data: PathBuf,
    resources: PathBuf,
    news: Mutex<(V, V)>,
    updates: update::Updater,
}
impl Maintenance {
    pub fn new(data: &Path, resources: &Path) -> Self {
        let file = data.join(PENDING);
        let mut pending = if file.metadata().is_ok_and(|m| m.len() <= 720000) {
            read_json(&file)
        } else {
            V::Null
        };
        if s(&pending["owner"]).is_empty()
            || s(&pending["data"]).is_empty()
            || s(&pending["data"]).len() > 700000
            || !(0..604800000)
                .contains(&now().saturating_sub(pending["createdAt"].as_i64().unwrap_or(0)))
        {
            pending = V::Null
        }
        let diagnostics = Diagnostics {
            session: None,
            phase: if pending.is_null() { "idle" } else { "failed" },
            pending,
            user: String::new(),
            report_id: String::new(),
            error: String::new(),
            changed: false,
        };
        let news=history(data,resources).unwrap_or_else(|_|(json!({"schemaVersion":1,"currentVersion":VERSION,"dismissedVersions":[],"pendingVersion":null}),json!({"version":VERSION,"notes":"","visible":false})));
        Self {
            diagnostics: Arc::new(Mutex::new(diagnostics)),
            data: data.to_owned(),
            resources: resources.to_owned(),
            news: Mutex::new(news),
            updates: update::Updater::new(data),
        }
    }
    pub fn snapshot(&self) -> V {
        let news = lock(&self.news).1.clone();
        let diagnostic = lock(&self.diagnostics).state();
        json!({"performanceDiagnostics":diagnostic,"whatsNew":news,"update":self.updates.state()})
    }
    pub fn active(&self) -> bool {
        lock(&self.diagnostics).session.is_some()
    }
    pub fn gsi(&self, work_ms: f64) {
        if let Some(session) = lock(&self.diagnostics).session.as_mut() {
            let time = Instant::now();
            session.gap = session
                .last
                .map(|t| metric(time.duration_since(t).as_secs_f64() * 1000., 60000.))
                .unwrap_or_default();
            session.work = metric(work_ms, 5000.);
            session.last = Some(time);
        }
    }
    pub fn sample(&self, id: &str, v: &V) {
        if !matches!(s(&v["kind"]), "obs" | "browser" | "native") {
            return;
        }
        let mut d = lock(&self.diagnostics);
        let Some(session) = d.session.as_mut() else {
            return;
        };
        if session
            .sources
            .get(id)
            .is_some_and(|(t, _)| t.elapsed().as_millis() < 150)
            || session.sources.len() >= 100 && !session.sources.contains_key(id)
        {
            return;
        }
        let mut value = json!({"kind":v["kind"]});
        for (k, max) in [
            ("fps", 240.),
            ("drawMs", 10000.),
            ("rafGap", 10000.),
            ("rafFps", 240.),
        ] {
            value[k] = v[k]
                .as_f64()
                .filter(|x| (0.0..=max).contains(x))
                .map(|x| metric(x, max))
                .unwrap_or_default();
        }
        session.sources.insert(id.into(), (Instant::now(), value));
    }
    pub fn clear_gsi(&self) {
        if let Some(session) = lock(&self.diagnostics).session.as_mut() {
            session.last = None;
            session.sources.clear();
        }
    }
    fn start(&self, h: &Hub) -> V {
        let owner = text(&h.cloud.snapshot()["user"], "id").to_owned();
        let mut d = lock(&self.diagnostics);
        d.user = owner.clone();
        if d.session.is_some() || d.phase == "uploading" {
            return d.state();
        }
        if owner.is_empty() {
            return d.status("idle", "请先登录账号再开启性能诊断。");
        }
        if !d.pending.is_null() {
            return d.status("failed", "请先处理上一次未上传的报告。");
        }
        let start = Instant::now();
        let fps = Arc::new(Mutex::new(present::Fps::new()));
        let stop = Arc::new(AtomicBool::new(false));
        let begin = Arc::new(AtomicBool::new(false));
        d.report_id.clear();
        d.session = Some(Session {
            owner,
            start,
            created: now(),
            samples: vec![],
            cores: vec![],
            hardware: hardware::metadata(),
            fps: fps.clone(),
            begin: begin.clone(),
            stop: stop.clone(),
            sources: HashMap::new(),
            source_kind: None,
            last: None,
            gap: V::Null,
            work: V::Null,
        });
        let value = d.status("waiting", "");
        drop(d);
        h.emit("output", "diagnostics:active", &json!(true));
        present::request(fps, start, stop.clone(), begin, &self.resources);
        let handle = Arc::downgrade(&self.diagnostics);
        thread::spawn(move || {
            let mut counters = hardware::Counters::new();
            let (mut cpu, mut ram, mut gpu, mut cores) = (V::Null, V::Null, V::Null, vec![]);
            let mut hardware = Instant::now();
            while !stop.load(Ordering::Acquire) {
                let t = Instant::now();
                thread::sleep(Duration::from_millis(250));
                let delay = t.elapsed().as_secs_f64() * 1000. - 250.;
                if hardware.elapsed().as_millis() >= 1500 {
                    (cpu, ram, gpu, cores) = counters.sample();
                    hardware = Instant::now();
                }
                let Some(shared) = handle.upgrade() else {
                    break;
                };
                let mut d = lock(&shared);
                let Some(session) = d.session.as_mut() else {
                    break;
                };
                if session.start != start {
                    break;
                }
                let phase = if session.sample(&cpu, &ram, &gpu, &mut cores, delay) {
                    "recording"
                } else {
                    cores.clear();
                    "waiting"
                };
                let count = session.samples.len();
                if d.phase != phase || phase == "recording" && count % 20 == 0 {
                    d.phase = phase;
                    d.changed = true
                }
            }
        });
        value
    }
    fn finish(&self, h: &Hub, upload: bool) -> V {
        let mut d = lock(&self.diagnostics);
        let Some(mut session) = d.session.take() else {
            return d.state();
        };
        session.stop.store(true, Ordering::Release);
        h.emit("output", "diagnostics:active", &json!(false));
        if session.samples.is_empty() {
            return d.status("idle", "没有采集到实战数据。");
        }
        d.status("uploading", "");
        drop(d);
        session.hardware["frameCapture"] = json!(lock(&session.fps).status);
        if let Some(kind) = session.source_kind {
            session.hardware["sourceKind"] = json!(kind);
        }
        let mut report = json!({"id":Uuid::new_v4().to_string(),"version":VERSION,"createdAt":session.created,"durationMs":session.samples.last().unwrap()[0],"platform":"win32","hardware":session.hardware});
        report["samples"] = V::Array(session.samples);
        if !session.cores.is_empty() {
            report["cpuCores"] = V::Array(session.cores)
        }
        let encoded = match encode(report) {
            Ok(v) => v,
            Err(e) => return lock(&self.diagnostics).status("failed", &e),
        };
        let pending = json!({"owner":session.owner,"createdAt":session.created,"data":encoded});
        let mut d = lock(&self.diagnostics);
        d.pending = pending;
        if let Err(e) = save_json(&self.data.join(PENDING), &d.pending) {
            return d.status("failed", &e);
        }
        if !upload {
            return d.status("failed", "报告已保存，请在采集账号下上传。");
        }
        drop(d);
        self.upload(h, true)
    }
    fn upload(&self, h: &Hub, finishing: bool) -> V {
        let mut d = lock(&self.diagnostics);
        if d.session.is_some() || !finishing && d.phase == "uploading" {
            return d.state();
        }
        d.user = text(&h.cloud.snapshot()["user"], "id").into();
        if d.user.is_empty() || d.pending["owner"] != d.user {
            return d.status("failed", "请使用采集时登录的账号上传。");
        }
        if !cloud::background() {
            return d.status("failed", "后台网络已禁用，报告已保留。");
        }
        d.status("uploading", "");
        let body = json!({"data":d.pending["data"]});
        drop(d);
        h.notify();
        let result = h.cloud.call("POST", "/v1/diagnostics", &body);
        let mut d = lock(&self.diagnostics);
        match result {
            Ok(reply) if !s(&reply["id"]).is_empty() => {
                d.report_id = s(&reply["id"]).into();
                let _ = fs::remove_file(self.data.join(PENDING));
                d.pending = V::Null;
                d.status("uploaded", "")
            }
            Ok(_) => d.status("failed", "诊断服务器未返回报告编号。"),
            Err(e) => d.status("failed", &e),
        }
    }
    pub fn tick(&self, h: &Hub) {
        let mut d = lock(&self.diagnostics);
        if d.session.is_none() && d.pending.is_null() {
            return;
        }
        let user = text(&h.cloud.snapshot()["user"], "id").to_owned();
        let changed = d.user != user || std::mem::take(&mut d.changed);
        d.user = user.clone();
        let expired = d
            .session
            .as_ref()
            .is_some_and(|x| x.owner != user || x.start.elapsed().as_secs() >= 1800);
        drop(d);
        if expired {
            if let Some(hub) = h.weak.get().and_then(|w| w.upgrade()) {
                thread::spawn(move || {
                    hub.maintenance.finish(&hub, true);
                    hub.notify();
                });
            }
        } else if changed {
            h.notify()
        }
    }
    pub fn shutdown(&self, h: &Hub) {
        if self.active() {
            self.finish(h, false);
        }
    }
    pub fn ready(&self, profile: &Path) {
        update::acknowledge(profile)
    }
    pub fn invoke(&self, h: &Hub, a: &str, _p: &V) -> Reply {
        let value = match a {
            "performance-start" => self.start(h),
            "performance-stop" => self.finish(h, true),
            "performance-retry" => self.upload(h, false),
            "performance-discard" => {
                let mut d = lock(&self.diagnostics);
                if d.session.is_some() || d.phase == "uploading" {
                    return Ok(d.state());
                }
                let p = self.data.join(PENDING);
                if p.try_exists().map_err(err)? {
                    fs::remove_file(p).map_err(err)?;
                }
                d.pending = V::Null;
                d.report_id.clear();
                d.status("idle", "")
            }
            "whats-new-dismiss" => {
                let mut news = lock(&self.news);
                let mut history = news.0.clone();
                let versions = history["dismissedVersions"]
                    .as_array_mut()
                    .ok_or("版本记录无效")?;
                if !versions.iter().any(|x| x == VERSION) {
                    versions.push(json!(VERSION));
                }
                if versions.len() > 64 {
                    versions.remove(0);
                }
                history["pendingVersion"] = V::Null;
                save_json(&self.data.join("version-history.json"), &history)?;
                news.0 = history;
                news.1["visible"] = json!(false);
                news.1.clone()
            }
            _ => return self.updates.invoke(h, a),
        };
        h.notify();
        Ok(value)
    }
}
pub fn helper() -> bool {
    let args: Vec<_> = env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("--studio-present") => {
            if args.len() == 4 {
                let _ = present::helper(&args[2], &args[3]);
            }
            true
        }
        Some("--studio-update") => {
            let _ = update::run_helper();
            true
        }
        _ => false,
    }
}
