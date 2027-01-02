use super::*;
use crate::match_engine::ReportTracker;
fn defaults(result: bool) -> V {
    if result {
        json!({"enabled":false,"url":"","matchId":"","usePulledMatchId":true,"token":"","retryOnFailure":true,"timeoutSeconds":20})
    } else {
        json!({"usePulledMatchId":true,"matchId":"","token":"","timeoutSeconds":10,"gsi":{"enabled":false,"url":"","intervalSeconds":3},"kills":{"enabled":false,"url":"","retryOnFailure":true}})
    }
}
pub(super) fn validate(result: bool, input: &V) -> R {
    fn schema(input: &V, base: &V) -> bool {
        if base.is_object() {
            return input.as_object().is_some_and(|m| {
                m.iter()
                    .all(|(k, v)| base.get(k).is_some_and(|b| schema(v, b)))
            });
        }
        std::mem::discriminant(input) == std::mem::discriminant(base)
    }
    let mut v = defaults(result);
    check!(schema(input, &v), "推送设置字段或类型无效");
    merge(&mut v, input);
    check!(
        int(&v["timeoutSeconds"], 5, 120)
            && text(&v["matchId"], 160)
            && !s(&v["matchId"]).chars().any(char::is_control)
            && text(&v["token"], 2048)
            && !s(&v["token"]).contains(['\n', '\r']),
        "比赛 ID、令牌或请求超时无效"
    );
    if !result {
        v["matchId"] = json!(s(&v["matchId"]).trim());
        check!(
            int(&v["gsi"]["intervalSeconds"], 1, 3600),
            "GSI 推送间隔应为 1–3600 秒"
        );
    }
    for source in if result {
        vec![&v]
    } else {
        vec![&v["gsi"], &v["kills"]]
    } {
        check!(text(&source["url"], 4096), "推送地址过长");
        if source["url"] != "" {
            target(s(&source["url"]), "match-id")?;
        }
        if source["enabled"] == true {
            check!(
                source["url"] != ""
                    && (v["usePulledMatchId"] == true || !s(&v["matchId"]).trim().is_empty()),
                "请填写推送地址和有效比赛 ID"
            );
        }
    }
    Ok(v)
}
fn target(url: &str, id: &str) -> R<Url> {
    valid_url(&url.replace("{matchId}", &encode(id)))
}
fn status() -> V {
    json!({"phase":"idle","error":"","lastAttempt":0,"lastSuccess":0,"sent":0,"busy":false})
}
fn report_id(v: &V) -> &str {
    v["payload"]["reportId"]
        .as_str()
        .unwrap_or(s(&v["payload"]["messageId"]))
}
fn save_record(dir: &Path, v: &V) -> R<()> {
    let id = report_id(v);
    check!(Uuid::parse_str(id).is_ok(), "记录标识无效");
    save(&dir.join(format!("{id}.json")), v)
}
fn finish_save(dir: &Path, v: &mut V) -> R<()> {
    v["persistencePending"] = json!(false);
    v["persistenceError"] = json!("");
    if let Err(e) = save_record(dir, v) {
        v["persistencePending"] = json!(true);
        v["persistenceError"] = json!(if v["phase"] == "sent" {
            format!("远端已接收，本地回执待保存。{e}")
        } else {
            format!("本地推送状态待保存。{e}")
        });
        return Err(e);
    }
    Ok(())
}
pub(super) struct Queue {
    pub(super) dir: PathBuf,
    pub(super) config: V,
    records: Vec<V>,
    pulled: V,
    generation: u64,
    busy: bool,
}
impl Queue {
    fn open(dir: PathBuf, result: bool) -> Self {
        let mut records = vec![];
        let config =
            validate(result, &read(&dir.join("config.json"))).unwrap_or_else(|_| defaults(result));
        let pulled = read(&dir.join("pulled-match.json"));
        for entry in fs::read_dir(&dir).into_iter().flatten().flatten() {
            let filename = entry.file_name().to_string_lossy().to_string();
            if !filename.is_ascii()
                || filename.len() != 41
                || !filename.ends_with(".json")
                || Uuid::parse_str(&filename[..36]).is_err()
            {
                continue;
            }
            let mut record = read(&entry.path());
            let p = &record["payload"];
            if report_id(&record) != &filename[..36]
                || p["version"] != 1
                || if result {
                    p["format"] != "fluent-match-result"
                } else {
                    p["format"] != "fluent-match-live"
                        || p["type"] != "kill"
                        || !record["target"].is_string()
                }
            {
                continue;
            }
            if record["phase"] == "sending" {
                record["phase"] = json!("error");
                record["requested"] = config["retryOnFailure"].clone();
            }
            records.push(record);
        }
        records.sort_by_key(|v| n(&v["createdAt"]));
        if result {
            records.reverse();
        }
        Self {
            dir,
            config,
            records,
            pulled,
            generation: 0,
            busy: false,
        }
    }
    fn effective(&mut self, ctx: &V) -> String {
        if self.config["usePulledMatchId"] != true {
            return s(&self.config["matchId"]).trim().into();
        }
        let signature = hash(s(&ctx["signature"]));
        let id = s(&ctx["matchId"]).trim();
        if !id.is_empty() && id.encode_utf16().count() <= 160 && !id.chars().any(char::is_control) {
            if self.pulled["signature"] != signature || self.pulled["matchId"] != id {
                self.pulled = json!({"signature":signature,"matchId":id});
                let _ = save(&self.dir.join("pulled-match.json"), &self.pulled);
            }
            id.into()
        } else if self.pulled["signature"] == signature {
            s(&self.pulled["matchId"]).trim().into()
        } else {
            String::new()
        }
    }
    fn prune(&mut self, result: bool) {
        let mut kept = 0;
        if !result {
            self.records.reverse();
        }
        self.records.retain(|r| {
            let disposable = if result {
                r["requested"] != true
                    && r["persistencePending"] != true
                    && !matches!(s(&r["phase"]), "sending" | "error")
            } else {
                r["phase"] == "sent"
            };
            if !disposable {
                return true;
            }
            kept += 1;
            if kept <= if result { 30 } else { 4096 } {
                return true;
            }
            let _ = fs::remove_file(self.dir.join(format!("{}.json", report_id(r))));
            false
        });
        if !result {
            self.records.reverse();
        }
    }
}
pub(super) struct Push {
    owner: String,
    pub(super) result: Queue,
    pub(super) realtime: Queue,
    session: String,
    sequence: u64,
    gsi: V,
    kills: V,
    latest: Option<(i64, String, V)>,
    next_gsi: i64,
    next_kill: i64,
    tracker: ReportTracker,
    pub capture_error: String,
    pub reports: VecDeque<(V, V)>,
}
fn side<'a>(frame: &'a V, settings: &'a V, slot: &str) -> &'a str {
    frame["teamSides"][slot]
        .as_str()
        .unwrap_or(s(&settings["teams"][slot]["side"]))
}
fn context(frame: &V, settings: &V, id: &str, time: i64, tournament: &str) -> V {
    let mut teams = vec![];
    for slot in ["A", "B"] {
        let team = &settings["teams"][slot];
        let side = side(frame, settings, slot);
        let ids = arr(&frame["players"])
            .iter()
            .filter(|p| p["team"] == side && p["teamKnown"] != false)
            .map(|p| &p["id"])
            .collect::<Vec<_>>();
        teams.push(json!({"slot":slot,"id":team["poolId"].as_str().filter(|x|!x.is_empty()).unwrap_or(slot),"name":team["name"],"short":team["short"],"side":side,"score":n(&frame["score"][side]),"players":ids}));
    }
    let mut out = json!({"format":"fluent-match-live","version":1,"matchId":id,"capturedAt":iso(time),"competition":{"event":settings["event"],"stage":settings["stage"]},"map":{"name":frame["map"],"round":frame["round"],"roundIndex":frame["roundIndex"],"phase":frame["mapPhase"],"roundPhase":frame["roundState"],"state":frame["phase"]},"teams":teams});
    if !tournament.is_empty() {
        out["tournamentId"] = json!(tournament)
    }
    out
}
impl Push {
    pub fn open(data: &Path, owner: &str,workspace:&str) -> Self {
        let user = hash(&scope_key(owner,workspace));
        Self {
            owner: owner.into(),
            result: Queue::open(data.join("result-push").join(&user), true),
            realtime: Queue::open(data.join("realtime-push").join(&user), false),
            session: uid(),
            sequence: 0,
            gsi: status(),
            kills: status(),
            latest: None,
            next_gsi: 0,
            next_kill: 0,
            tracker: Default::default(),
            capture_error: String::new(),
            reports: VecDeque::new(),
        }
    }
    pub fn clear_latest(&mut self) {
        self.latest = None;
        self.next_gsi = 0;
    }
    pub fn kills_enabled(&self) -> bool {
        self.realtime.config["kills"]["enabled"] == true
    }
    pub fn reset(&mut self) {
        self.clear_latest();
        self.tracker.reset();
        self.session = uid();
        self.sequence = 0;
        self.realtime.generation += 1;
        for state in [&mut self.gsi, &mut self.kills] {
            state["busy"] = json!(false);
            state["phase"] = json!("idle");
            state["error"] = json!("")
        }
    }
    pub fn cancel(&mut self) {
        self.reset();
        self.result.generation += 1;
        self.result.busy = false;
        for record in &mut self.result.records {
            if record["phase"] == "sending" {
                record["phase"] = json!("error");
                record["error"] = json!("推送已中断，联网后将继续补传");
                record["requested"] = self.result.config["retryOnFailure"].clone();
                record["nextRetryAt"] = json!(now() + 5000);
                let _ = finish_save(&self.result.dir, record);
            }
        }
    }
    pub fn configure(&mut self, result: bool, b: &V, ctx: &V) -> R {
        let cfg = validate(result, b)?;
        let q = if result {
            &mut self.result
        } else {
            &mut self.realtime
        };
        if result {
            let target_changed = cfg["url"] != q.config["url"] || cfg["token"] != q.config["token"];
            for r in &mut q.records {
                if r["phase"] == "sending" {
                    r["phase"] = json!("error");
                    r["error"] = json!("推送中断");
                }
                if r["requested"] == true
                    && r["phase"] != "sent"
                    && (target_changed
                        || cfg["enabled"] != true && r["automatic"] == true
                        || cfg["retryOnFailure"] != true && r["phase"] == "error")
                {
                    r["requested"] = json!(false);
                    r["nextRetryAt"] = json!(0);
                    save_record(&q.dir, r)?;
                }
            }
        }
        save(&q.dir.join("config.json"), &cfg)?;
        q.config = cfg;
        q.generation += 1;
        q.busy = false;
        if !result {
            self.clear_latest();
            self.next_kill = 0;
            self.kills = status();
            self.gsi = status();
        }
        self.capture_error.clear();
        Ok(self.snapshot(result, ctx))
    }
    pub fn snapshot(&mut self, result: bool, ctx: &V) -> V {
        let q = if result {
            &mut self.result
        } else {
            &mut self.realtime
        };
        let id = q.effective(ctx);
        let mut out = json!({"owner":self.owner,"config":q.config,"effectiveMatchId":id,"captureError":self.capture_error});
        if result {
            out["busy"] = json!(q.busy);
            out["reports"]=V::Array(q.records.iter().take(30).map(|r|{
                let p=&r["payload"];
                json!({"reportId":p["reportId"],"matchId":p["matchId"],"map":p["map"]["name"],"score":p["map"]["score"],"players":arr(&p["teams"]).iter().map(|x|arr(&x["players"]).len()).sum::<usize>(),"phase":r["phase"],"error":if s(&r["persistenceError"]).is_empty(){&r["error"]}else{&r["persistenceError"]},"persistencePending":r["persistencePending"]==true,"attempts":n(&r["attempts"]),"deliveredAt":n(&r["deliveredAt"]),"createdAt":r["createdAt"],"nextRetryAt":n(&r["nextRetryAt"]),"complete":p["coverage"]["completeMap"]})
            }).collect());
        } else {
            out["gsi"] = self.gsi.clone();
            out["gsi"]["lastCapturedAt"] = json!(self.latest.as_ref().map_or(0, |x| x.0));
            let (mut pending, mut paused, mut failed) = (0, 0, 0);
            for r in &q.records {
                if r["phase"] == "sent" {
                    continue;
                }
                if r["target"] != q.config["kills"]["url"] {
                    paused += 1
                } else {
                    pending += 1;
                    if r["phase"] == "error" {
                        failed += 1
                    }
                }
            }
            out["kills"] = self.kills.clone();
            merge(
                &mut out["kills"],
                &json!({"pending":pending,"paused":paused,"failed":failed}),
            );
        }
        out
    }
    pub fn report(&self, id: &str) -> R {
        self.result
            .records
            .iter()
            .find(|v| report_id(v) == id)
            .map(|v| v["payload"].clone())
            .ok_or("尚无可推送的完赛记录".into())
    }
    pub fn retry(&mut self, ctx: &V) -> R {
        self.next_kill = 0;
        for r in &mut self.realtime.records {
            if r["target"] == self.realtime.config["kills"]["url"] && r["phase"] != "sent" {
                r["requested"] = json!(true);
                r["nextRetryAt"] = json!(now());
                r["attempts"] = json!(0);
                save_record(&self.realtime.dir, r)?;
            }
        }
        Ok(self.snapshot(false, ctx))
    }
    fn stamp(&mut self, p: &mut V) {
        self.sequence += 1;
        p["sequence"] = json!(self.sequence);
        p["sessionId"] = json!(self.session);
        p["messageId"] = json!(uid());
    }
    pub fn observe(&mut self, f: &V, c: &V, raw: &V, ctx: &V) -> R<()> {
        if self.owner == "signed-out" {
            return Ok(());
        }
        let time = now();
        if self.realtime.config["gsi"]["enabled"] == true {
            let id = self.realtime.effective(ctx);
            let tid = if self.realtime.config["usePulledMatchId"] == true {
                s(&ctx["tournamentId"])
            } else {
                ""
            };
            let mut sample = context(f, c, &id, time, tid);
            sample["type"] = json!("gsi");
            sample["intervalSeconds"] = self.realtime.config["gsi"]["intervalSeconds"].clone();
            let mut gsi = json!({});
            for k in [
                "provider",
                "map",
                "round",
                "player",
                "allplayers",
                "phase_countdowns",
                "allgrenades",
                "bomb",
            ] {
                if let Some(v) = raw.get(k) {
                    gsi[k] = v.clone();
                }
            }
            sample["gsi"] = gsi;
            self.latest = Some((time, hash(s(&ctx["signature"])), sample));
        }
        let id = self.result.effective(ctx);
        let Some(mut report) = self.tracker.observe(f, c, raw, &id, time, ctx) else {
            return Ok(());
        };
        let binding = self.tracker.binding();
        if !s(&binding["tournamentId"]).is_empty() {
            report["tournamentId"] = binding["tournamentId"].clone();
            report["competition"]["tournamentId"] = binding["tournamentId"].clone();
        }
        if report["coverage"]["sawLiveMap"] != true
            && self.result.records.iter().any(|r| {
                r["payload"]["matchId"] == report["matchId"]
                    && r["payload"]["map"]["name"] == report["map"]["name"]
                    && r["payload"]["map"]["score"] == report["map"]["score"]
            })
        {
            return Ok(());
        }
        let oversized = serde_json::to_vec(&report).map_err(err)?.len() > 8 * MIB;
        let requested = !oversized
            && self.result.config["enabled"] == true
            && !s(&report["matchId"]).is_empty();
        let mut record = json!({"localBinding":binding,"phase":if oversized{"error"}else{"ready"},"createdAt":time,"attempts":0,"automatic":true,"requested":requested,"nextRetryAt":if requested{time+1000}else{0},"error":if oversized{"完赛数据超过 8 MiB，无法推送"}else{""}});
        self.reports.push_back((report.clone(), binding));
        if self.reports.len() > 4 {
            self.reports.pop_front();
        }
        record["payload"] = report;
        let result = finish_save(&self.result.dir, &mut record);
        self.result.records.insert(0, record);
        self.result.prune(true);
        self.capture_error.clear();
        result
    }
    pub fn event(&mut self, event: &V, frame: &V, c: &V, source: &str, ctx: &V) -> R<()> {
        if self.owner == "signed-out" {
            return Ok(());
        }
        self.tracker.event(event, source);
        if source != "hlae" || !self.kills_enabled() {
            return Ok(());
        }
        let id = self.realtime.effective(ctx);
        let signature = hash(s(&ctx["signature"]));
        let event_key = hash(&json!([signature, id, frame["map"], event["id"]]).to_string());
        if self
            .realtime
            .records
            .iter()
            .any(|r| r["eventKey"] == event_key)
        {
            return Ok(());
        }
        let tid = if self.realtime.config["usePulledMatchId"] == true {
            s(&ctx["tournamentId"])
        } else {
            ""
        };
        let time = event["time"]
            .as_i64()
            .filter(|t| *t > 0)
            .unwrap_or_else(now);
        let mut payload = context(frame, c, &id, time, tid);
        self.stamp(&mut payload);
        let mut kill = json!({"id":event["id"],"source":"hlae","occurredAt":iso(time),"round":frame["round"],"weapon":event["weapon"]});
        for k in ["attacker", "victim", "assist"] {
            let p = &event[k];
            if p.is_null() {
                kill[k] = V::Null;
                continue;
            }
            let id = s(&p["id"]);
            let known = !arr(&frame["players"])
                .iter()
                .any(|x| x["id"] == id && x["teamKnown"] == false);
            let profile = arr(&c["library"]["players"])
                .iter()
                .find(|x| x["steamId"] == id)
                .unwrap_or(&V::Null);
            let name = [&c["players"][id]["name"], &profile["name"], &p["name"]]
                .into_iter()
                .find(|v| !s(v).is_empty());
            let team = ["A", "B"]
                .into_iter()
                .find(|slot| known && p["team"] == side(frame, c, slot));
            kill[k] = json!({"steamId":id,"name":name,"side":if known{&p["team"]}else{&V::Null},"team":team});
        }
        for k in [
            "headshot",
            "wallbang",
            "noScope",
            "throughSmoke",
            "attackerBlind",
            "flashAssist",
            "airborne",
        ] {
            kill[k] = json!(event[k] == true)
        }
        payload["type"] = json!("kill");
        payload["kill"] = kill;
        let r = json!({"payload":payload,"eventKey":event_key,"bindingSignature":signature,"target":self.realtime.config["kills"]["url"],"createdAt":now(),"phase":"pending","attempts":0,"error":"","requested":true,"nextRetryAt":now()});
        save_record(&self.realtime.dir, &r)?;
        self.realtime.records.push(r);
        self.capture_error.clear();
        Ok(())
    }
}

#[derive(Copy, Clone, PartialEq)]
enum Channel {
    Result,
    Gsi,
    Kills,
}
struct Job {
    channel: Channel,
    epoch: u64,
    generation: u64,
    config: V,
    payload: V,
    url: String,
}
impl Job {
    fn post(&self) -> Result<(), (String, bool)> {
        let result = self.channel == Channel::Result;
        let limit = if result { 8 * MIB } else { 4 * MIB };
        let body = serde_json::to_vec(&self.payload).map_err(|e| (err(e), false))?;
        if body.len() > limit {
            return Err(("推送数据超过大小限制".into(), false));
        }
        let url = target(&self.url, s(&self.payload["matchId"])).map_err(|e| (e, false))?;
        allow_request(&url).map_err(|e|(e,false))?;
        let id = s(&self.payload[if result { "reportId" } else { "messageId" }]);
        let mut req = client()
            .map_err(|e| (e, false))?
            .post(url)
            .timeout(Duration::from_secs(n(&self.config["timeoutSeconds"]) as u64))
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .header("Idempotency-Key", id)
            .body(body);
        if self.config["token"] != "" {
            req = req.bearer_auth(s(&self.config["token"]))
        }
        let response = req
            .send()
            .map_err(|e| (e.without_url().to_string(), true))?;
        let code = response.status().as_u16();
        if !response.status().is_success() {
            return Err((
                format!("推送服务器返回 HTTP {code}"),
                code == 429 || code >= 500,
            ));
        }
        if result {
            let receipt: V =
                serde_json::from_slice(&bytes(response, 65536).map_err(|e| (e, false))?)
                    .map_err(|_| ("完赛服务器需要返回 JSON 回执".to_string(), false))?;
            if receipt["ok"] != true
                || receipt["reportId"] != id
                || receipt["matchId"] != self.payload["matchId"]
            {
                return Err(("完赛服务器回执中的比赛 ID 或报告 ID 不匹配".into(), false));
            }
        }
        Ok(())
    }
}
impl Push {
    fn prepare(
        &mut self,
        ch: Channel,
        epoch: u64,
        ctx: &V,
        manual: Option<&str>,
    ) -> R<Option<Job>> {
        let time = now();
        match ch {
            Channel::Result => {
                let q = &mut self.result;
                if q.busy {
                    return Ok(None);
                }
                for v in &mut q.records {
                    if v["persistencePending"] == true {
                        let _ = finish_save(&q.dir, v);
                    }
                }
                let Some(i) = q.records.iter().position(|r| {
                    if let Some(id) = manual {
                        id.is_empty() || id == report_id(r)
                    } else {
                        r["requested"] == true
                            && r["phase"] != "sent"
                            && (r["automatic"] != true || q.config["enabled"] == true)
                            && n(&r["nextRetryAt"]) <= time
                    }
                }) else {
                    return Ok(None);
                };
                check!(q.config["url"] != "", "请先保存完赛推送地址");
                let mut r = q.records[i].clone();
                if s(&r["payload"]["matchId"]).is_empty() {
                    let id = q.effective(ctx);
                    check!(!id.is_empty(), "请先设置或拉取有效的比赛 ID");
                    r["payload"]["matchId"] = json!(id);
                }
                if manual.is_some() {
                    r["attempts"] = json!(0);
                    r["automatic"] = json!(false)
                }
                r["attempts"] = json!(n(&r["attempts"]).saturating_add(1));
                merge(
                    &mut r,
                    &json!({"phase":"sending","requested":true,"nextRetryAt":0,"error":""}),
                );
                finish_save(&q.dir, &mut r)?;
                q.records[i] = r;
                q.busy = true;
                Ok(Some(Job {
                    channel: ch,
                    epoch,
                    generation: q.generation,
                    config: q.config.clone(),
                    payload: q.records[i]["payload"].clone(),
                    url: s(&q.config["url"]).into(),
                }))
            }
            Channel::Gsi => {
                if self.realtime.config["gsi"]["enabled"] != true
                    || self.gsi["busy"] == true
                    || time < self.next_gsi
                {
                    return Ok(None);
                }
                let Some((at, sig, sample)) = &self.latest else {
                    return Ok(None);
                };
                if time - *at > 15000 {
                    self.gsi["phase"] = json!("stale");
                    return Ok(None);
                }
                if sample["matchId"] == ""
                    || sample["matchId"] != self.realtime.effective(ctx)
                    || *sig != hash(s(&ctx["signature"]))
                {
                    self.gsi["phase"] = json!("waiting");
                    return Ok(None);
                }
                let mut payload = sample.clone();
                self.stamp(&mut payload);
                let q = &self.realtime;
                self.next_gsi = time + 1000 * n(&q.config["gsi"]["intervalSeconds"]);
                merge(
                    &mut self.gsi,
                    &json!({"phase":"sending","busy":true,"lastAttempt":time,"error":""}),
                );
                Ok(Some(Job {
                    channel: ch,
                    epoch,
                    generation: q.generation,
                    config: q.config.clone(),
                    payload,
                    url: s(&q.config["gsi"]["url"]).into(),
                }))
            }
            Channel::Kills => {
                if !self.kills_enabled() || self.kills["busy"] == true || time < self.next_kill {
                    return Ok(None);
                }
                let q = &mut self.realtime;
                let Some(i) = q.records.iter().position(|r| {
                    r["phase"] != "sent"
                        && r["target"] == q.config["kills"]["url"]
                        && r["requested"] == true
                        && n(&r["nextRetryAt"]) <= time
                }) else {
                    return Ok(None);
                };
                let mut r = q.records[i].clone();
                if s(&r["payload"]["matchId"]).is_empty() {
                    let id = q.effective(ctx);
                    if id.is_empty() {
                        merge(
                            &mut self.kills,
                            &json!({"phase":"waiting","error":"请先设置或拉取有效的比赛 ID"}),
                        );
                        return Ok(None);
                    }
                    if q.config["usePulledMatchId"] != true
                        || r["bindingSignature"] != hash(s(&ctx["signature"]))
                    {
                        merge(
                            &mut r,
                            &json!({"phase":"error","requested":false,"error":"待发击杀的比赛来源已变化，已停止自动绑定"}),
                        );
                        merge(
                            &mut self.kills,
                            &json!({"phase":"error","error":r["error"]}),
                        );
                        save_record(&q.dir, &r)?;
                        q.records[i] = r;
                        return Ok(None);
                    }
                    r["payload"]["matchId"] = json!(id);
                }
                r["attempts"] = json!(n(&r["attempts"]).saturating_add(1));
                r["phase"] = json!("pending");
                save_record(&q.dir, &r)?;
                q.records[i] = r;
                merge(
                    &mut self.kills,
                    &json!({"phase":"sending","busy":true,"lastAttempt":time,"error":""}),
                );
                Ok(Some(Job {
                    channel: ch,
                    epoch,
                    generation: q.generation,
                    config: q.config.clone(),
                    payload: q.records[i]["payload"].clone(),
                    url: s(&q.config["kills"]["url"]).into(),
                }))
            }
        }
    }
    fn finish(&mut self, job: Job, outcome: Result<(), (String, bool)>) -> R<()> {
        let result = job.channel == Channel::Result;
        let q = if result {
            &mut self.result
        } else {
            &mut self.realtime
        };
        if job.generation != q.generation {
            return Ok(());
        }
        let time = now();
        if result {
            q.busy = false
        } else {
            let state = if job.channel == Channel::Gsi {
                &mut self.gsi
            } else {
                &mut self.kills
            };
            state["busy"] = json!(false);
            match &outcome {
                Ok(()) => {
                    state["sent"] = json!(n(&state["sent"]) + 1);
                    state["phase"] = json!("sent");
                    state["lastSuccess"] = json!(time);
                    state["error"] = json!("");
                }
                Err((error, _)) => {
                    state["phase"] = json!("error");
                    state["error"] = json!(error);
                }
            }
        }
        if job.channel == Channel::Gsi {
            return Ok(());
        }
        let id = s(&job.payload[if result { "reportId" } else { "messageId" }]);
        let Some(r) = q.records.iter_mut().find(|r| report_id(r) == id) else {
            return Ok(());
        };
        match outcome {
            Ok(()) => {
                merge(
                    r,
                    &json!({"phase":"sent","error":"","deliveredAt":time,"requested":false,"nextRetryAt":0}),
                );
                if !result {
                    self.next_kill = 0
                }
            }
            Err((error, retryable)) => {
                let attempts = n(&r["attempts"]);
                let backoff = if result && attempts > 5 {
                    300_000
                } else {
                    (2_000_i64 << (attempts - 1).clamp(0, 8)).min(300_000)
                };
                let retry = retryable
                    && if result {
                        q.config["retryOnFailure"] == true
                    } else {
                        q.config["kills"]["retryOnFailure"] == true
                    };
                if retryable && !result {
                    self.next_kill = time + backoff
                }
                merge(
                    r,
                    &json!({"phase":"error","error":error,"requested":retry,"nextRetryAt":if retry{time+backoff}else{0}}),
                );
            }
        }
        finish_save(&q.dir, r)?;
        q.prune(result);
        Ok(())
    }
}
impl Feeds {
    pub(super) fn dispatch(&self) {
        let mut st = lock(&self.0);
        if !st.writable
            || st.owner == "signed-out"
            || st.push.latest.is_none()
                && st.push.result.records.is_empty()
                && st.push.realtime.records.is_empty()
        {
            return;
        }
        let ctx = st.context();
        let epoch = st.epoch;
        for ch in [Channel::Gsi, Channel::Kills, Channel::Result] {
            match st.push.prepare(ch, epoch, &ctx, None) {
                Ok(Some(job)) => {
                    let weak = Arc::downgrade(&self.0);
                    thread::spawn(move || {
                        let Some(state) = weak.upgrade() else { return };
                        {
                            let st = lock(&state);
                            if st.epoch != job.epoch
                                || !st.writable
                                || job.generation
                                    != if ch == Channel::Result {
                                        st.push.result.generation
                                    } else {
                                        st.push.realtime.generation
                                    }
                            {
                                return;
                            }
                        }
                        let outcome = job.post();
                        let mut st = lock(&state);
                        if st.epoch != job.epoch {
                            return;
                        }
                        if let Err(e) = st.push.finish(job, outcome) {
                            st.push.capture_error = e;
                        }
                    });
                }
                Err(e) => st.push.capture_error = e,
                _ => {}
            }
        }
    }
    pub(super) fn send_manual(&self, id: &str) -> R {
        let job = {
            let mut st = lock(&self.0);
            check!(
                st.writable && st.owner != "signed-out",
                "当前无法推送完赛数据"
            );
            check!(!st.push.result.busy, "已有完赛数据正在推送");
            let ctx = st.context();
            let epoch = st.epoch;
            st.push
                .prepare(Channel::Result, epoch, &ctx, Some(id))?
                .ok_or("尚无可推送的完赛记录")?
        };
        let outcome = job.post();
        let mut st = lock(&self.0);
        if st.epoch == job.epoch {
            st.push.finish(job, outcome)?;
        }
        let ctx = st.context();
        Ok(st.push.snapshot(true, &ctx))
    }
}

// An incoming settings snapshot changes the active configuration only. Reports,
// retry decisions, and the locally entered service credential remain on this host.
impl Push{
 pub(super) fn replace_portable(&mut self,result:bool,next:V){
    if result{
       let q=&mut self.result;
       let changed=q.config["url"]!=next["url"]||q.config["token"]!=next["token"];
       for record in &mut q.records{
           if record["phase"]=="sending"{record["phase"]=json!("error");record["error"]=json!("推送已中断")}
           if changed||next["enabled"]!=true&&record["automatic"]==true||next["retryOnFailure"]!=true&&record["phase"]=="error"{
               record["requested"]=json!(false);record["nextRetryAt"]=json!(0)
           }
       }
       q.config=next;q.busy=false;q.generation+=1;
    }else{
       self.realtime.config=next;self.realtime.generation+=1;self.realtime.busy=false;
       self.clear_latest();self.next_kill=0;self.kills=status();self.gsi=status();
    }
    self.capture_error.clear()
 }
}

