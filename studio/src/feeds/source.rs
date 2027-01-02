use super::*;
fn defaults() -> V {
    json!({"enabled":false,"pauseOnMatchStart":false,"url":"","intervalSeconds":60,"timeZone":"local","matchId":"","avatarJsonUrl":"","avatarJsonPath":"avatar","sourceType":"match","tournamentId":"","followBroadcastMatch":false,"token":""})
}
pub(super) fn clean(v: &V) -> R {
    let mut d = defaults();
    check!(
        v.as_object()
            .is_some_and(|m| m.keys().all(|k| d.get(k).is_some())),
        "数据拉取设置格式无效"
    );
    merge(&mut d, v);
    check!(
        ["enabled", "pauseOnMatchStart", "followBroadcastMatch"]
            .iter()
            .all(|k| d[*k].is_boolean())
            && int(&d["intervalSeconds"], 5, 3600)
            && matches!(s(&d["sourceType"]), "match" | "tournament"),
        "拉取设置或时间间隔无效"
    );
    for (k, max) in [
        ("matchId", 160),
        ("tournamentId", 160),
        ("token", 4096),
        ("url", 4096),
        ("timeZone", 160),
        ("avatarJsonUrl", 4096),
        ("avatarJsonPath", 200),
    ] {
        check!(
            text(&d[k], max) && !s(&d[k]).chars().any(char::is_control),
            format!("{k} 无效")
        );
    }
    check!(
        d["timeZone"] == "local" || s(&d["timeZone"]).parse::<chrono_tz::Tz>().is_ok(),
        "时区无效"
    );
    check!(
        !s(&d["url"]).is_empty() || d["enabled"] != true,
        "请先填写比赛 JSON 拉取地址"
    );
    for k in ["url", "avatarJsonUrl"] {
        if d[k] != "" {
            expand(s(&d[k]), &d, "", now(), true)?;
        }
    }
    avatar_path(s(&d["avatarJsonPath"]))?;
    Ok(d)
}
fn avatar_path(field: &str) -> R<()> {
    check!(
        field.len() <= 200
            && (field.is_empty()
                || field.split('.').all(|x| !x.is_empty()
                    && x.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                    && !matches!(x, "__proto__" | "prototype" | "constructor"))),
        "头像字段路径无效"
    );
    Ok(())
}
pub(super) fn expand(
    template: &str,
    config: &V,
    steam: &str,
    time: i64,
    allow_missing: bool,
) -> R<Url> {
    check!(template.encode_utf16().count() <= 4096, "拉取地址过长");
    let utc = chrono::DateTime::from_timestamp_millis(time).ok_or("时间无效")?;
    let t = if config["timeZone"] == "local" {
        utc.with_timezone(&chrono::Local).fixed_offset()
    } else {
        utc.with_timezone(
            &s(&config["timeZone"])
                .parse::<chrono_tz::Tz>()
                .map_err(err)?,
        )
        .fixed_offset()
    };
    let mut result = template.to_owned();
    for (k, fmt) in [
        ("date", "%F"),
        ("dateCompact", "%Y%m%d"),
        ("time", "%T"),
        ("timeCompact", "%H%M%S"),
        ("datetime", "%FT%T"),
        ("year", "%Y"),
        ("month", "%m"),
        ("day", "%d"),
        ("hour", "%H"),
        ("minute", "%M"),
        ("second", "%S"),
        ("weekday", "%u"),
    ] {
        let needle = format!("{{{k}}}");
        if result.contains(&needle) {
            result = result.replace(&needle, &encode(&t.format(fmt).to_string()))
        }
    }
    for (k, val) in [
        ("timestamp", &*utc.timestamp().to_string()),
        ("timestampMs", &*time.to_string()),
        ("isoUtc", &*iso(time)),
        ("matchId", s(&config["matchId"])),
        ("steamId", steam),
        ("tournamentId", s(&config["tournamentId"])),
    ] {
        let needle = format!("{{{k}}}");
        if result.contains(&needle) {
            check!(
                allow_missing || !val.is_empty(),
                format!("请先填写 {needle} 对应的值")
            );
            result = result.replace(&needle, &encode(val))
        }
    }
    valid_url(&result)
}
fn fetch(mut url: Url, token: &str, image: bool, cached: Option<&V>) -> R<Response> {
    for _ in 0..5 {
        allow_request(&url)?;
        let mut req = client()?
            .get(url.clone())
            .header("Accept", if image { "image/*" } else { "application/json" });
        if !token.is_empty() {
            req = req.bearer_auth(token)
        }
        if let Some(c) = cached {
            if let Some(t) = c["etag"].as_str() {
                req = req.header("If-None-Match", t)
            } else if let Some(t) = c["modified"].as_str() {
                req = req.header("If-Modified-Since", t)
            }
        }
        let res = req.send().map_err(|e| e.without_url().to_string())?;
        if matches!(res.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
            let to = res
                .headers()
                .get("location")
                .and_then(|v| v.to_str().ok())
                .ok_or("服务器跳转地址为空")?;
            let next = valid_url(url.join(to).map_err(err)?.as_str())?;
            check!(
                token.is_empty() || url.origin() == next.origin(),
                "鉴权拉取地址不允许跨域重定向"
            );
            url = next;
            continue;
        }
        check!(
            res.status().is_success() || res.status().as_u16() == 304,
            format!("第三方服务器返回 HTTP {}", res.status().as_u16())
        );
        return Ok(res);
    }
    Err("第三方服务器跳转次数过多".into())
}
fn json_get(url: Url, token: &str, limit: usize) -> R {
    let body = bytes(fetch(url, token, false, None)?, limit)?;
    serde_json::from_slice(body.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&body))
        .map_err(|_| "第三方服务器未返回有效 JSON".into())
}
static CACHE: LazyLock<Mutex<HashMap<(PathBuf, String), V>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
// File acquisition is deliberately separate from publishing the asset. A
// workspace can change while the remote server is still returning an image.
struct DownloadStage(PathBuf);
impl DownloadStage {
    fn start(dir: &Path) -> R<Self> {
        let folder = dir
            .parent()
            .ok_or("上传目录无效")?
            .join(format!(".source-images-{}", uid()));
        fs::create_dir(&folder).map_err(err)?;
        Ok(Self(folder))
    }
    fn commit(&self, dir: &Path) -> R<()> {
        fs::create_dir_all(dir).map_err(err)?;
        crate::config::inspect_upload_dir(dir)?;
        let mut items = vec![];
        for file in fs::read_dir(&self.0).map_err(err)? {
            let file = file.map_err(err)?;
            let src = file.path();
            let dest = dir.join(file.file_name());
            crate::config::inspect_upload_dir(&src)?;
            if dest.try_exists().map_err(err)? {
                crate::config::inspect_upload_dir(&dest)?;
                check!(
                    src.metadata().map_err(err)?.len() == dest.metadata().map_err(err)?.len()
                        && fs::read(&src).map_err(err)? == fs::read(dest).map_err(err)?,
                    "图片与已有素材冲突"
                );
            } else {
                items.push((src, dest));
            }
        }
        for (src, dest) in items {
            fs::rename(src, dest).map_err(err)?
        }
        Ok(())
    }
}
impl Drop for DownloadStage {
    fn drop(&mut self) {
        if self
            .0
            .file_name()
            .is_some_and(|n| n.to_string_lossy().starts_with(".source-images-"))
            && crate::config::inspect_upload_dir(&self.0).is_ok()
        {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}
pub fn download_image(upload_dir: &Path, url: &str) -> R {
    let cache_dir = if upload_dir
        .file_name()
        .is_some_and(|n| n.to_string_lossy().starts_with(".source-images-"))
    {
        upload_dir.with_file_name("uploads")
    } else {
        upload_dir.to_path_buf()
    };
    let key = (cache_dir.clone(), url.to_owned());
    let old = lock(&CACHE).get(&key).cloned().filter(|v| {
        cache_dir
            .join(s(&v["path"]).trim_start_matches("/uploads/"))
            .is_file()
    });
    let res = fetch(valid_url(url)?, "", true, old.as_ref())?;
    if res.status().as_u16() == 304 {
        return old
            .map(|v| json!({"path":v["path"],"bytes":0}))
            .ok_or("图片缓存失效".into());
    }
    let header = |name: &str| {
        res.headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned)
    };
    let (etag, modified) = (header("etag"), header("last-modified"));
    let raw = bytes(res, 8 * MIB)?;
    check!(raw.len() >= 12, "图片内容无效");
    let ext = crate::config::image_extension(&raw).ok_or("图片格式无效")?;
    let digest = format!("{:x}", Sha256::digest(&raw));
    let filename = format!("{}.{ext}", &digest[..24]);
    let path = format!("/uploads/{filename}");
    fs::create_dir_all(upload_dir).map_err(err)?;
    crate::config::inspect_upload_dir(upload_dir)?;
    let target = upload_dir.join(filename);
    if target.try_exists().map_err(err)? {
        crate::config::inspect_upload_dir(&target)?;
        check!(
            fs::metadata(&target).map_err(err)?.len() == raw.len() as u64
                && fs::read(&target).map_err(err)? == raw,
            "图片与已有素材冲突"
        );
    } else {
        store(&target, &raw)?;
    }
    let mut cache = lock(&CACHE);
    if cache.len() >= 2000 {
        cache.clear()
    }
    cache.insert(key, json!({"path":path,"etag":etag,"modified":modified}));
    Ok(json!({"path":path,"bytes":raw.len()}))
}
fn avatar(dir: &Path, url: &str, field: &str, config: &V, steam: &str) -> R {
    avatar_path(field)?;
    let endpoint = expand(url, config, steam, now(), false)?;
    let document = json_get(endpoint.clone(), "", 2 * MIB)?;
    let mut value = &document;
    if !field.is_empty() {
        for key in field.split('.') {
            value = if value.is_array() {
                value.get(key.parse::<usize>().map_err(err)?)
            } else {
                value.get(key)
            }
            .ok_or("头像 JSON 缺少指定字段")?;
        }
    }
    check!(
        !s(value).is_empty(),
        "头像 JSON 的指定字段需要返回图片直链字符串"
    );
    download_image(dir, endpoint.join(s(value)).map_err(err)?.as_str())
}
pub(super) struct Source {
    pub(super) file: PathBuf,
    workspace: String,
    owner: String,
    rev: String,
    pub config: V,
    pub state: V,
    generation: u64,
    pub writeback: Option<(PathBuf, V)>,
    pub pending: Option<V>,
    pub tournament: Option<(V, bool)>,
    pub standalone: Option<(String, String)>,
}
fn empty() -> V {
    json!({"phase":"idle","error":"","lastAttempt":0,"lastSuccess":0,"nextPullAt":0,"completed":0,"total":0,"summary":null,"matchId":"","updatedAt":"","unchanged":false,"busy":false})
}
impl Source {
    pub fn open(data: &Path, user: &str, workspace: &str) -> Self {
        let file = data
            .join("data-sources")
            .join(format!("{}.json", hash(&scope_key(user,workspace))));
        let config = clean(&read(&file)).unwrap_or_else(|_| defaults());
        let mut this = Self {
            file,
            owner: user.into(),
            workspace: workspace.into(),
            rev: String::new(),
            config,
            state: empty(),
            generation: 0,
            writeback: None,
            pending: None,
            tournament: None,
            standalone: None,
        };
        this.rev = fs::read_to_string(this.revision()).unwrap_or_default();
        this
    }
    fn revision(&self) -> PathBuf {
        self.file
            .with_extension(format!("json.scope-{}.revision", hash(&self.workspace)))
    }
    pub fn invalidate(&mut self) -> R<()> {
        let new = uid();
        store(&self.revision(), new.as_bytes())?;
        self.rev = new;
        self.cancel();
        Ok(())
    }
    pub fn cancel(&mut self) {
        self.generation += 1;
        self.state = empty();
        self.writeback = None;
        self.pending = None;
        self.tournament = None;
        self.standalone = None;
    }
    fn paused(&self, live: bool) -> bool {
        live && self.config["sourceType"] == "match" && self.config["pauseOnMatchStart"] == true
    }
    pub fn due(&self, live: bool) -> bool {
        !self.paused(live)
            && self.config["enabled"] == true
            && self.state["busy"] != true
            && now() >= n(&self.state["nextPullAt"])
            && self.pending.is_none()
            && self.tournament.is_none()
    }
    pub fn snapshot(&self, live: bool) -> V {
        let mut v = self.state.clone();
        v["config"] = self.config.clone();
        v["paused"] = json!(self.paused(live));
        v
    }
    pub fn configure(&mut self, v: &V, live: bool) -> R {
        let config = clean(v)?;
        save(&self.file, &config)?;
        self.config = config;
        self.cancel();
        Ok(self.snapshot(live))
    }
    fn baseline(&self, tournament: &str) -> (PathBuf, String) {
        let c = &self.config;
        let key = json!([
            self.owner,
            self.workspace,
            self.rev,
            c["sourceType"],
            c["url"],
            c["matchId"],
            tournament
        ])
        .to_string();
        (
            self.file
                .with_extension(format!("json.baseline-{}.json", hash(&key))),
            key,
        )
    }
}
#[derive(Clone)]
struct Job {
    pointer: String,
    identity: String,
    url: String,
    avatar: Option<(String, String)>,
}
fn image_job(
    doc: &mut V,
    jobs: &mut Vec<Job>,
    sources: &mut V,
    config: &V,
    ptr: String,
    id: String,
) -> R<()> {
    if let Some(url) = doc.pointer_mut(&ptr) {
        let value = url.as_str().ok_or("图片地址必须为字符串")?;
        if value.is_empty() || value.starts_with("/assets/") || value.starts_with("/uploads/") {
            remove(sources, &id);
        } else {
            jobs.push(Job {
                pointer: ptr,
                identity: id,
                url: expand(value, config, "", now(), false)?.to_string(),
                avatar: None,
            });
            *url = json!("");
        }
    }
    Ok(())
}
fn hydrate(
    mut doc: V,
    settings: &V,
    dir: &Path,
    mut config: V,
    mut sources: V,
    progress: &(impl Fn(usize, usize) -> R<()> + Sync),
) -> R<(V, V)> {
    let mut jobs = vec![];
    if !s(&doc["matchId"]).is_empty() {
        config["matchId"] = doc["matchId"].clone();
    }
    if !sources.is_object() {
        sources = json!({})
    }
    for i in 0..arr(&doc["players"]).len() {
        let row = &mut doc["players"][i];
        let id = s(&row["steamId"]).to_string();
        let old = arr(&settings["library"]["players"])
            .iter()
            .find(|p| p["steamId"] == id)
            .unwrap_or(&V::Null);
        let pick = |k: &str| s(row.get(k).or_else(|| old.get(k)).unwrap_or(&config[k])).to_owned();
        let (url, field) = (pick("avatarJsonUrl"), pick("avatarJsonPath"));
        if !url.is_empty() {
            row["avatarJsonUrl"] = json!(url);
            row["avatarJsonPath"] = json!(field);
            row["avatar"] = json!("");
            jobs.push(Job {
                pointer: format!("/players/{i}/avatar"),
                identity: format!("player:{id}:avatar"),
                url,
                avatar: Some((field, id.clone())),
            });
        } else {
            image_job(
                &mut doc,
                &mut jobs,
                &mut sources,
                &config,
                format!("/players/{i}/avatar"),
                format!("player:{id}:avatar"),
            )?;
        }
        image_job(
            &mut doc,
            &mut jobs,
            &mut sources,
            &config,
            format!("/players/{i}/portrait"),
            format!("player:{id}:portrait"),
        )?;
    }
    for k in ["A", "B"] {
        let id = doc["teams"][k]["id"]
            .as_str()
            .or_else(|| settings["teams"][k]["poolId"].as_str())
            .unwrap_or(k);
        let key = format!("team:{id}:logo");
        image_job(
            &mut doc,
            &mut jobs,
            &mut sources,
            &config,
            format!("/teams/{k}/logo"),
            key,
        )?;
    }
    for (path, id) in [
        ("sponsorLogo", "sponsorLogo"),
        ("transition/logo", "transition:logo"),
    ] {
        image_job(
            &mut doc,
            &mut jobs,
            &mut sources,
            &config,
            format!("/settings/broadcast/{path}"),
            format!("broadcast:{id}"),
        )?;
    }
    for i in 0..arr(&doc["settings"]["sponsors"]["items"]).len() {
        let id = s(&doc["settings"]["sponsors"]["items"][i]["id"]).to_owned();
        image_job(
            &mut doc,
            &mut jobs,
            &mut sources,
            &config,
            format!("/settings/sponsors/items/{i}/image"),
            format!("sponsor:{id}:image"),
        )?;
    }
    build_match_import(settings, &doc)?;
    check!(jobs.len() <= 256, "一次拉取最多下载 256 张图片");
    let mut total = 0;
    let mut done = 0;
    progress(0, jobs.len())?;
    for batch in jobs.chunks(4) {
        let results = thread::scope(|scope| {
            let tasks = batch
                .iter()
                .map(|job| {
                    scope.spawn(|| {
                        if let Some((field, steam)) = &job.avatar {
                            avatar(dir, &job.url, field, &config, steam)
                        } else {
                            download_image(dir, &job.url)
                        }
                    })
                })
                .collect::<Vec<_>>();
            tasks
                .into_iter()
                .map(|t| t.join().unwrap_or_else(|_| Err("图片任务异常".into())))
                .collect::<Vec<_>>()
        });
        for (job, image) in batch.iter().zip(results) {
            let image = image.map_err(|e| format!("{} 图片下载失败，{e}", job.identity))?;
            total += n(&image["bytes"]);
            check!(total <= 128 * MIB as i64, "图片总大小超过 128 MB");
            done += 1;
            progress(done, jobs.len())?;
            let (target, key) = job.pointer.rsplit_once('/').unwrap();
            let target = doc.pointer_mut(target).ok_or("图片目标不存在")?;
            if sources[&job.identity] == image["path"] {
                if job.identity.starts_with("sponsor:") {
                    target[key] = arr(&settings["sponsors"]["items"])
                        .iter()
                        .find(|v| v["id"] == target["id"])
                        .map(|v| v["image"].clone())
                        .unwrap_or_else(|| image["path"].clone());
                } else {
                    remove(target, key)
                }
            } else {
                target[key] = image["path"].clone()
            }
            sources[&job.identity] = image["path"].clone();
        }
    }
    Ok((doc, sources))
}
impl Feeds {
    pub(super) fn avatar(&self, b: &V) -> R {
        let (config, dir, tag) = {
            let st = lock(&self.0);
            (
                st.source.config.clone(),
                st.data.join("uploads"),
                (st.epoch, st.source.generation),
            )
        };
        let stage = DownloadStage::start(&dir)?;
        let result = avatar(
            &stage.0,
            s(&b["url"]),
            b["field"].as_str().unwrap_or("avatar"),
            &config,
            s(&b["steamId"]),
        )?;
        let st = lock(&self.0);
        check!(
            st.writable && tag == (st.epoch, st.source.generation),
            "账号或配置已切换，请重新拉取头像"
        );
        stage.commit(&dir)?;
        Ok(result)
    }
    pub(super) fn pull(&self, settings: &V, force: bool) -> R {
        let (config, dir, tag) = {
            let mut st = lock(&self.0);
            check!(st.writable, "当前配置不可写");
            let live = st.live;
            let f = &mut st.source;
            check!(f.state["busy"] != true, "已有拉取任务正在进行");
            if f.paused(live) {
                return Ok(f.snapshot(live));
            }
            check!(f.config["url"] != "", "请先填写并保存比赛 JSON 拉取地址");
            merge(
                &mut f.state,
                &json!({"busy":true,"phase":"fetching","error":"","lastAttempt":now(),"nextPullAt":0,"completed":0,"total":0}),
            );
            (
                f.config.clone(),
                st.data.join("uploads"),
                (st.epoch, st.source.generation),
            )
        };
        let current = |st: &State| st.writable && tag == (st.epoch, st.source.generation);
        let result = (|| -> R<()> {
            let tournament = config["sourceType"] == "tournament";
            let url = expand(s(&config["url"]), &config, "", now(), false)?;
            let input = json_get(
                url,
                s(&config["token"]),
                if tournament { 8 * MIB } else { 2 * MIB },
            )?;
            let tid = if tournament {
                input["tournamentId"].as_str().unwrap_or_default()
            } else {
                s(&config["tournamentId"])
            };
            let (file, key) = {
                let st = lock(&self.0);
                check!(current(&st), "账号或配置已切换");
                st.source.baseline(tid)
            };
            let mut base = read(&file);
            if base["source"] != key {
                base = json!({"source":key})
            }
            if tournament {
                check!(
                    input["format"] == "fluent-tournament-data"
                        && input["version"] == 1
                        && !tid.is_empty()
                        && (config["tournamentId"] == "" || config["tournamentId"] == tid),
                    "网站返回的锦标赛 ID 或数据格式与设置不一致"
                );
                let exists = arr(&settings["tournaments"]["items"])
                    .iter()
                    .any(|x| x["id"] == tid);
                let doc = if force || !exists {
                    input.clone()
                } else {
                    crate::tournaments::changed(&base["tournamentBaseline"], &input)?
                };
                base["tournamentBaseline"] =
                    crate::tournaments::baseline(&base["tournamentBaseline"], &input)?;
                let mut st = lock(&self.0);
                check!(current(&st), "账号或配置已切换");
                st.source.writeback = Some((file, base.clone()));
                st.source.tournament = Some((doc, config["followBroadcastMatch"] == true));
                merge(
                    &mut st.source.state,
                    &json!({"matchId":"","tournamentId":tid,"summary":null,"unchanged":false}),
                );
            } else {
                let input = import::validate(input)?;
                if base["previous"]["matchId"] != input["matchId"] {
                    base = json!({"source":key});
                }
                let id = input["matchId"]
                    .as_str()
                    .filter(|t| !t.is_empty())
                    .unwrap_or(s(&config["matchId"]))
                    .to_owned();
                let stage = DownloadStage::start(&dir)?;
                let (hydrated, sources) = hydrate(
                    input,
                    settings,
                    &stage.0,
                    config.clone(),
                    base["imageSources"].take(),
                    &|done, total| {
                        let mut st = lock(&self.0);
                        check!(
                            current(&st) && !st.source.paused(st.live),
                            "账号或配置已切换，拉取已取消"
                        );
                        merge(
                            &mut st.source.state,
                            &json!({"completed":done,"total":total,"phase":if done==total{"applying"}else{"images"}}),
                        );
                        Ok(())
                    },
                )?;
                let patch = if force {
                    hydrated.clone()
                } else {
                    import::changed(&base["previous"], &hydrated)
                };
                let unchanged = ["settings", "players", "teams", "veto"]
                    .iter()
                    .all(|k| patch.get(k).is_none());
                let mut result = build_match_import(settings, &patch)?;
                let mut st = lock(&self.0);
                check!(current(&st) && !st.source.paused(st.live), "本次拉取已取消");
                check!(
                    !st.live
                        || s(&st.binding["matchId"]).is_empty()
                        || st.binding["matchId"] == id && s(&st.binding["tournamentId"]).is_empty(),
                    "比赛期间禁止切换比赛配置"
                );
                stage.commit(&dir)?;
                base["previous"] = hydrated;
                base["imageSources"] = sources;
                st.source.writeback = Some((file, base.clone()));
                if !unchanged {
                    st.source.pending = Some(patch)
                }
                st.source.standalone = Some((id.clone(), s(&config["url"]).to_owned()));
                result["summary"]["images"] = st.source.state["completed"].clone();
                merge(
                    &mut st.source.state,
                    &json!({"matchId":id,"updatedAt":s(&base["previous"]["updatedAt"]),"summary":result["summary"],"unchanged":unchanged}),
                );
            }
            Ok(())
        })();
        let mut st = lock(&self.0);
        let live = st.live;
        if current(&st) {
            let f = &mut st.source;
            match result {
                Ok(()) => merge(
                    &mut f.state,
                    &json!({"phase":"success","lastSuccess":now(),"error":""}),
                ),
                Err(_) if f.paused(live) => {
                    merge(&mut f.state, &json!({"phase":"paused","error":""}))
                }
                Err(e) => merge(&mut f.state, &json!({"phase":"error","error":e})),
            }
            f.state["busy"] = json!(false);
            f.state["nextPullAt"] = json!(if config["enabled"] == true {
                now() + 1000 * n(&config["intervalSeconds"])
            } else {
                0
            });
        }
        Ok(st.source.snapshot(live))
    }
}
