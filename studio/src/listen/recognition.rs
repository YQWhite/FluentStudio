use super::*;
use reqwest::blocking::{multipart, Client};
use std::io::{BufRead, BufReader};
use std::os::windows::process::CommandExt;
use std::process::{Child, ChildStdin, Command, Stdio};

pub(super) fn status(state: &State) -> V {
    let v = &state.config;
    json!({"provider":v["provider"].as_str().unwrap_or("deepseek"),"url":v["url"].as_str().unwrap_or("https://api.deepseek.com/v1/tools/asr"),"model":s(&v["model"]),"active":v["active"]==true,"hasKey":!s(&v["key"]).is_empty(),"unreadable":state.unreadable})
}
pub(super) fn portable_config(v:&V)->R{
    let provider = s(&v["provider"]);
    if !matches!(provider, "openai" | "deepseek") {
        return Err("请选择识别服务".into());
    }
    let mut url = url::Url::parse(s(&v["url"]).trim()).map_err(|_| "请填写有效的识别接口地址")?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if !(url.scheme() == "https" || (url.scheme() == "http" && local))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("请使用 HTTPS 地址，不要在网址里填写密钥或参数".into());
    }
    let suffix = if provider == "deepseek" {
        "/tools/asr"
    } else {
        "/audio/transcriptions"
    };
    let base = url.path().trim_end_matches('/');
    let path = if base.ends_with(suffix) {
        base.to_owned()
    } else {
        format!("{}{suffix}", if base.is_empty() { "/v1" } else { base })
    };
    url.set_path(&path);
    let model = if provider == "deepseek" {
        ""
    } else {
        s(&v["model"]).trim()
    };
    if provider == "openai" && (model.is_empty() || model.encode_utf16().count() > 160) {
        return Err("请填写语音转写模型名称".into());
    }
    Ok(json!({"provider":provider,"url":url.as_str(),"model":model,"key":"","active":v["active"]==true}))
}
pub(super) fn needs_key(v:&V)->bool{
    s(&v["key"]).is_empty()&&!url::Url::parse(s(&v["url"])).is_ok_and(|url|matches!(url.host_str(),Some("127.0.0.1"|"localhost"|"[::1]")))
}
pub(super) fn normalize(v: &V, previous: &V) -> R {
    let mut cfg=portable_config(v)?;
    let mut key = s(&v["key"]).trim();
    if key.is_empty() && previous["url"]==cfg["url"]&&previous["provider"]==cfg["provider"] {
        key = s(&previous["key"])
    }
    cfg["key"]=json!(key);
    if needs_key(&cfg)
        || key.len() > 2048
        || !key.bytes().all(|b| (33..=126).contains(&b))
    {
        return Err("请为这个接口填写 API Key".into());
    }
    Ok(cfg)
}
pub(super) fn load(path: &Path) -> (V, bool) {
    if !path.is_file() {
        return (V::Null, false);
    }
    let result = (|| -> R {
        let decrypted = crate::native::protect("unprotect", &fs::read(path).map_err(err)?)?;
        let saved: V = serde_json::from_slice(&decrypted).map_err(err)?;
        let mut config = normalize(&saved, &V::Null)?;
        config["active"] = json!(saved["active"] == true);
        Ok(config)
    })();
    result.map(|v| (v, false)).unwrap_or((V::Null, true))
}
pub(super) fn cloud(config: &V, wave: Vec<u8>, language: &str) -> R<Vec<V>> {
    if needs_key(config){return Err("请在本机为此识别接口填写 API Key".into())}
    if !crate::cloud::background()&&!url::Url::parse(s(&config["url"])).is_ok_and(|u|matches!(u.host_str(),Some("127.0.0.1"|"[::1]"))){return Err("后台网络已禁用".into())}
    let duration = ((wave.len() - 44) / 32) as i64;
    let file = multipart::Part::bytes(wave)
        .file_name("speech.wav")
        .mime_str("audio/wav")
        .map_err(err)?;
    let mut form = multipart::Form::new().part("file", file);
    if config["provider"] == "openai" {
        form = form.text("model", s(&config["model"]).to_owned());
        if matches!(language, "zh" | "en") {
            form = form.text("language", language.to_owned())
        }
    }
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(err)?;
    let mut req = client.post(s(&config["url"])).multipart(form);
    if !s(&config["key"]).is_empty() {
        req = req.bearer_auth(s(&config["key"]))
    }
    let response = req
        .send()
        .map_err(|_| "无法连接识别服务，请检查地址和网络")?;
    match response.status().as_u16() {
        200..=299 => {}
        401 | 403 => return Err("识别服务拒绝访问，请检查 API Key 和权限".into()),
        429 => return Err("识别请求过多，请稍后重试".into()),
        code => return Err(format!("识别服务请求失败，HTTP {code}")),
    }
    let invalid = "接口没有返回有效的转写结果";
    let mut buf = Vec::new();
    response
        .take(262145)
        .read_to_end(&mut buf)
        .map_err(|_| invalid)?;
    if buf.len() > 262144 {
        return Err(invalid.into());
    }
    let body: V = serde_json::from_slice(&buf).map_err(|_| invalid)?;
    let text = body["text"].as_str().ok_or(invalid)?.trim();
    let mut segments = vec![];
    for segment in list(&body["segments"]).iter().take(100) {
        let Some((a, b)) = segment["start"].as_f64().zip(segment["end"].as_f64()) else {
            continue;
        };
        let start = (a * 1000.).round().max(0.) as i64;
        let end = ((b * 1000.).round() as i64).min(duration);
        let content = s(&segment["text"]).trim();
        if end > start && !content.is_empty() {
            segments.push(json!({"start":start,"end":end,"text":content.chars().take(500).collect::<String>()}))
        }
    }
    if segments.is_empty() && !text.is_empty() {
        segments.push(
            json!({"start":0,"end":duration,"text":text.chars().take(1000).collect::<String>()}),
        )
    }
    Ok(segments)
}

const LIBRARIES: [(&str, &str); 4] = [
    (
        "whisper.dll",
        "4037a6567fbb08fc7efda18e4d128a95df9c31ba171af20439d1a93b785d007e",
    ),
    (
        "ggml-base.dll",
        "61c9c57f49f380896ed54ed3f71735e10a2d986f482c2b0a55e72b47f731b193",
    ),
    (
        "ggml-cpu.dll",
        "eb2f1d023e51c40b27463b5ab165600eb48cb60323740f400b1b62e1c8706c56",
    ),
    (
        "ggml.dll",
        "bcfeaf6e5b59c315fc36e290715aa7a84b22461e968543c13dfcf57df7b1b81d",
    ),
];
struct Asset {
    path: &'static str,
    key: &'static str,
    label: &'static str,
    hash: &'static str,
    size: u64,
}
const TINY: Asset = Asset {
    path: "ggml-tiny-q5_1.bin",
    key: "whisper-tiny-q5-1",
    label: "语音识别模型",
    hash: "818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7",
    size: 32152673,
};
const SMALL: Asset = Asset {
    path: "ggml-small-q5_1.bin",
    key: "whisper-small-q5-1",
    label: "Whisper Small",
    hash: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb",
    size: 190085487,
};
const ZIP: Asset = Asset {
    path: "whisper-1.8.3.zip",
    key: "whisper-cpp-1.8.3-win32-x64",
    label: "识别程序",
    hash: "d824b1e37599f882b396e73f1ee0bfd5d0529f700314c48311dcbd00b803321d",
    size: 3968674,
};
fn digest(path: &Path) -> R<String> {
    let mut f = fs::File::open(path).map_err(err)?;
    let mut hash = Sha256::new();
    std::io::copy(&mut f, &mut hash).map_err(err)?;
    Ok(format!("{:x}", hash.finalize()))
}
fn valid_runtime(dir: &Path) -> bool {
    LIBRARIES
        .iter()
        .all(|(name, expected)| digest(&dir.join(name)).is_ok_and(|hash| hash == *expected))
}
fn valid_model(path: &Path, asset: &Asset) -> bool {
    fs::metadata(path).is_ok_and(|m| m.len() == asset.size)
        && digest(path).is_ok_and(|h| h == asset.hash)
}

type Job = (String, i64);
pub(super) struct Worker {
    cancel: Arc<AtomicBool>,
    send: mpsc::SyncSender<Job>,
}
impl Drop for Worker {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Release)
    }
}
impl Worker {
    pub fn enqueue(&self, clip: &V) -> bool {
        self.send
            .try_send((s(&clip["id"]).into(), time(&clip["start"])))
            .is_ok()
    }
    pub fn start(
        shared: Weak<Mutex<State>>,
        state: &mut State,
        profile: &Path,
        resources: &Path,
    ) -> Self {
        let cloud = state.cloud();
        let cancel = Arc::new(AtomicBool::new(false));
        let (send, receive) = mpsc::sync_channel(if cloud { 15 } else { 3000 });
        let mut history = VecDeque::new();
        for clip in &mut state.clips {
            if cloud {
                if clip["recognition"] == "queued" {
                    clip["recognition"] = json!("off")
                }
                continue;
            }
            if !s(&clip["text"]).is_empty() || clip["recognition"] == "done" {
                continue;
            }
            clip["recognition"] = json!("queued");
            history.push_back((s(&clip["id"]).to_owned(), time(&clip["start"])))
        }
        let task = Task {
            shared,
            cancel: cancel.clone(),
            cloud: if cloud { state.config.clone() } else { V::Null },
            root: state.store.root.clone(),
            cache: profile.join("data/listen-in/recognizer"),
            assets: resources.join("voice-recognizer"),
            small: state.prefs["recognitionModel"] == "small",
        };
        thread::spawn(move || {
            if let Err(e) = task.run(receive, history) {
                task.update(phase("error", &e))
            }
        });
        Self { cancel, send }
    }
}
struct Task {
    shared: Weak<Mutex<State>>,
    cancel: Arc<AtomicBool>,
    cloud: V,
    root: PathBuf,
    cache: PathBuf,
    assets: PathBuf,
    small: bool,
}
impl Task {
    fn active(&self) -> bool {
        !self.cancel.load(Ordering::Acquire) && self.shared.strong_count() > 0
    }
    fn update(&self, value: V) {
        if let Some(state) = self.shared.upgrade() {
            let mut state = lock(&state);
            if self.active() {
                state.recognition = value
            }
        }
    }
    fn download(&self, asset: &Asset, dest: &Path, completed: u64, total: u64) -> R<()> {
        let client = Client::builder()
            .https_only(true)
            .timeout(Duration::from_secs(600))
            .connect_timeout(Duration::from_secs(20))
            .build()
            .map_err(err)?;
        let temp = dest.with_extension(format!("{}.download", Uuid::new_v4()));
        let emit = |name: &str, bytes: u64| {
            self.update(json!({"phase":name,"component":asset.label,"progress":(completed+bytes)as f64/total as f64,"downloadedBytes":completed+bytes,"totalBytes":total,"error":""}))
        };
        let attempt = || -> R<()> {
            emit("downloading", 0);
            let mut body = client
                .get(format!(
                    "https://fluentapi.shamirocloud.cn/v1/client/broadcast-assets/{}",
                    asset.key
                ))
                .send()
                .and_then(|r| r.error_for_status())
                .map_err(|_| "模型下载未完成，请检查网络后重试")?;
            let mut file = fs::File::create(&temp).map_err(err)?;
            let mut buf = vec![0; 65536];
            let mut size = 0;
            let mut hash = Sha256::new();
            let mut last = Instant::now();
            while self.active() {
                let count = body.read(&mut buf).map_err(err)?;
                if count == 0 {
                    break;
                }
                size += count as u64;
                if size > asset.size {
                    return Err("识别组件校验失败，请重试".into());
                }
                file.write_all(&buf[..count]).map_err(err)?;
                hash.update(&buf[..count]);
                if last.elapsed() >= Duration::from_millis(400) {
                    emit("downloading", size);
                    last = Instant::now()
                }
            }
            drop(file);
            if !self.active() {
                return Err("识别已停止".into());
            }
            emit("verifying", size);
            if size != asset.size || format!("{:x}", hash.finalize()) != asset.hash {
                return Err("识别组件校验失败，请重试".into());
            }
            fs::rename(&temp, dest).map_err(err)
        };
        let mut result = attempt();
        for _ in 0..2 {
            if result.is_ok() || !self.active() {
                break;
            }
            result = attempt()
        }
        let _ = fs::remove_file(temp);
        result
    }
    fn prepare(&self) -> R<Recognizer> {
        let asset = if self.small { &SMALL } else { &TINY };
        let helper = self.assets.join("Fluent.Recognizer.exe");
        if !helper.is_file() {
            return Err("未找到本地识别程序".into());
        }
        let bin = if valid_runtime(&self.assets) {
            self.assets.clone()
        } else {
            self.cache.join("whisper-1.8.3")
        };
        let model = if valid_model(&self.assets.join(asset.path), asset) {
            self.assets.join(asset.path)
        } else {
            self.cache.join(asset.path)
        };
        let runtime_needed = bin != self.assets && !valid_runtime(&bin);
        let model_needed = !model.starts_with(&self.assets) && !valid_model(&model, asset);
        let total = runtime_needed as u64 * ZIP.size + model_needed as u64 * asset.size;
        if total > 0 {
            fs::create_dir_all(&self.cache).map_err(err)?
        }
        if runtime_needed {
            let archive = self.cache.join(ZIP.path);
            self.download(&ZIP, &archive, 0, total)?;
            self.update(json!({"phase":"installing","component":ZIP.label,"progress":ZIP.size as f64/total as f64,"downloadedBytes":ZIP.size,"totalBytes":total,"error":""}));
            let file = fs::File::open(&archive).map_err(err)?;
            let mut zip = zip::ZipArchive::new(file).map_err(err)?;
            for idx in 0..zip.len() {
                let item = zip.by_index(idx).map_err(err)?;
                let Some(path) = item.enclosed_name() else {
                    continue;
                };
                let name = path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or("");
                let Some((_, hash)) = LIBRARIES.iter().find(|(lib, _)| *lib == name) else {
                    continue;
                };
                let mut bytes = vec![];
                item.take(60 * 1024 * 1024 + 1)
                    .read_to_end(&mut bytes)
                    .map_err(err)?;
                if format!("{:x}", Sha256::digest(&bytes)) != *hash {
                    return Err("识别组件校验失败，请重试".into());
                }
                atomic(&bin.join(name), &bytes)?
            }
            drop(zip);
            let _ = fs::remove_file(archive);
            if !valid_runtime(&bin) {
                return Err("识别组件校验失败，请重试".into());
            }
        }
        if model_needed {
            self.download(asset, &model, total - asset.size, total)?
        }
        if !self.active() {
            return Err("识别已停止".into());
        }
        Recognizer::open(&helper, &bin.join("whisper.dll"), &model, &self.cancel)
    }
    fn run(&self, receive: mpsc::Receiver<Job>, mut history: VecDeque<Job>) -> R<()> {
        let mut worker = if self.cloud.is_null() {
            Some(self.prepare()?)
        } else {
            None
        };
        self.update(phase("ready", ""));
        while self.active() {
            let next = receive.try_recv().ok().or_else(|| history.pop_front());
            let (id, start) = if let Some(job) = next {
                job
            } else {
                match receive.recv_timeout(Duration::from_secs(2)) {
                    Ok(job) => job,
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        if worker
                            .as_mut()
                            .is_some_and(|w| w.child.try_wait().ok().flatten().is_some())
                        {
                            return Err("本地识别程序已退出，请重试".into());
                        }
                        continue;
                    }
                }
            };
            let (language, adaptive) = {
                let Some(shared) = self.shared.upgrade() else {
                    break;
                };
                let mut state = lock(&shared);
                if !self.active() {
                    break;
                }
                state.recognition = phase("recognizing", "");
                (
                    s(&state.prefs["recognitionLanguage"]).to_owned(),
                    state.prefs["recognitionAdaptive"] != false,
                )
            };
            let result = audio::pcm(&self.root.join(format!("{id}.wav"))).and_then(|pcm| {
                if !self.active() {
                    return Err("识别已停止".into());
                }
                if let Some(w) = worker.as_mut() {
                    w.request(&pcm, &language, adaptive, &self.cancel)
                } else {
                    cloud(&self.cloud, audio::resample(&pcm), &language)
                }
            });
            if let Err(e) = &result {
                if worker.is_none() {
                    self.finish(&id, start, &result)?;
                    while let Ok((id, start)) = receive.try_recv() {
                        self.finish(&id, start, &result)?
                    }
                    return Err(e.clone());
                }
                if e.contains("超时") || e.contains("已退出") {
                    return Err(e.clone());
                }
            }
            self.finish(&id, start, &result)?;
            self.update(phase("ready", ""));
        }
        Ok(())
    }
    fn finish(&self, id: &str, start: i64, result: &R<Vec<V>>) -> R<()> {
        let Some(shared) = self.shared.upgrade() else {
            return Ok(());
        };
        let mut state = lock(&shared);
        if !self.active() {
            return Ok(());
        }
        let Some(mut clip) = state.store.find(id, start)? else {
            return Ok(());
        };
        let duration = time(&clip["end"]) - start;
        match result {
            Err(e) => {
                clip["recognition"] = json!("error");
                clip["error"] = json!(e.chars().take(200).collect::<String>())
            }
            Ok(segments) => {
                clip["recognition"] = json!("done");
                clip["error"] = json!("");
                clip["text"] = json!(segments
                    .iter()
                    .map(|v| s(&v["text"]))
                    .collect::<Vec<_>>()
                    .join(" ")
                    .chars()
                    .take(1000)
                    .collect::<String>());
                clip["segments"]=V::Array(segments.iter().take(100).filter_map(|seg|{
                    let a=time(&seg["start"]).clamp(0,duration);let b=time(&seg["end"]).clamp(0,duration);
                    (b>a).then(||json!({"start":start+a,"end":start+b,"text":s(&seg["text"]).chars().take(500).collect::<String>()}))
                }).collect())
            }
        }
        state.store.write(&clip)?;
        if let Some(c) = state.clips.iter_mut().find(|c| c["id"] == id) {
            *c = clip
        }
        state.revision += 1;
        Ok(())
    }
}
struct Recognizer {
    child: Child,
    input: ChildStdin,
    lines: mpsc::Receiver<String>,
}
impl Drop for Recognizer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
impl Recognizer {
    fn open(helper: &Path, dll: &Path, model: &Path, cancel: &AtomicBool) -> R<Self> {
        let mut cmd = Command::new(helper);
        for k in [
            "OMP_NUM_THREADS",
            "OMP_THREAD_LIMIT",
            "OPENBLAS_NUM_THREADS",
            "MKL_NUM_THREADS",
            "GGML_N_THREADS",
            "BLIS_NUM_THREADS",
            "VECLIB_MAXIMUM_THREADS",
        ] {
            cmd.env(k, "1");
        }
        let mut child = cmd
            .arg(dll.canonicalize().map_err(err)?)
            .arg(model.canonicalize().map_err(err)?)
            .env("OMP_WAIT_POLICY", "PASSIVE")
            .env("MKL_DYNAMIC", "FALSE")
            .creation_flags(0x08000000)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(err)?;
        let input = child.stdin.take().ok_or("识别程序输入管道不可用")?;
        let output = child.stdout.take().ok_or("识别程序输出管道不可用")?;
        let (send, lines) = mpsc::sync_channel(128);
        thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                if send.send(line).is_err() {
                    break;
                }
            }
        });
        let session = Self {
            child,
            input,
            lines,
        };
        if session.line(cancel, Instant::now())? != "READY" {
            return Err("本地识别程序未就绪".into());
        }
        Ok(session)
    }
    fn line(&self, cancel: &AtomicBool, start: Instant) -> R<String> {
        while !cancel.load(Ordering::Acquire) && start.elapsed() < Duration::from_secs(90) {
            match self.lines.recv_timeout(Duration::from_millis(200)) {
                Ok(line) => return Ok(line),
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err("本地识别程序已退出，请重试".into())
                }
                _ => {}
            }
        }
        Err("识别超时，请重试".into())
    }
    fn request(
        &mut self,
        bytes: &[u8],
        language: &str,
        adaptive: bool,
        cancel: &AtomicBool,
    ) -> R<Vec<V>> {
        let count = (bytes.len() / 6 * 3) as u32;
        if count == 0 || count > 48000 * 20 {
            return Err("录音格式无效".into());
        }
        let flags: u32 = match language {
            "zh" => 1,
            "en" => 2,
            _ => 0,
        } | if adaptive { 4 } else { 0 };
        let start = Instant::now();
        self.input
            .write_all(&count.to_le_bytes())
            .and_then(|_| self.input.write_all(&flags.to_le_bytes()))
            .and_then(|_| self.input.write_all(&bytes[..count as usize * 2]))
            .map_err(|_| "本地识别程序已退出，请重试")?;
        let mut segments = vec![];
        loop {
            let line = self.line(cancel, start)?;
            let mut fields = line.splitn(4, '\t');
            match fields.next() {
                Some("S") => {
                    let from = fields
                        .next()
                        .and_then(|x| x.parse::<i64>().ok())
                        .unwrap_or(0)
                        .max(0);
                    let until = fields
                        .next()
                        .and_then(|x| x.parse::<i64>().ok())
                        .unwrap_or(0);
                    let text = fields.next().unwrap_or("").trim();
                    if !text.is_empty() && until > from && segments.len() < 100 {
                        segments.push(json!({"start":from,"end":until,"text":text}))
                    }
                }
                Some("DONE") => return Ok(segments),
                Some("ERROR") => return Err("此段识别未完成，可继续手动试听".into()),
                _ => return Err("本地识别程序已退出，请重试".into()),
            }
        }
    }
}
