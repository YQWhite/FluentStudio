use super::*;
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD as B64},
    Engine as _,
};
use ed25519_dalek::{pkcs8::DecodePublicKey, Signature, VerifyingKey};
use reqwest::blocking::Client;
use sha2::{Digest, Sha256};
use std::io::Read;
use std::sync::OnceLock;
use x25519_dalek::{PublicKey, StaticSecret};
pub fn hash(data: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(data))
}
pub fn client() -> Result<&'static Client, String> {
    static CLIENT: OnceLock<Result<Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            Client::builder()
                .timeout(Duration::from_secs(60))
                .connect_timeout(Duration::from_secs(10))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(err)
        })
        .as_ref()
        .map_err(Clone::clone)
}
pub fn background() -> bool {
    env::var("FLUENT_BACKGROUND_NETWORK").as_deref() != Ok("0")
}
pub fn simple(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 160
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}
pub fn verify(key: &str, v: &V) -> Reply {
    let key = VerifyingKey::from_public_key_pem(key).map_err(err)?;
    let sig =
        Signature::from_slice(&STANDARD.decode(text(v, "signature")).map_err(err)?).map_err(err)?;
    let p = &v["payload"];
    key.verify_strict(&serde_json::to_vec(p).map_err(err)?, &sig)
        .map_err(|_| "签名无效")?;
    Ok(p.clone())
}
struct Pending {
    id: String,
    verifier: String,
    deadline: Instant,
}
pub struct Cloud {
    pub api: String,
    pub public_key: String,
    pub device: String,
    pub secret: StaticSecret,
    pub ticket: Mutex<V>,
    token: Mutex<String>,
    user: Mutex<V>,
    pending: Mutex<Option<Pending>>,
    pub gate: Mutex<()>,
    pub sync: Mutex<V>,
    pub team: Mutex<V>,
    pub space: Mutex<V>,
    session: PathBuf,
}
pub fn idle() -> V {
    json!({"phase":"idle","enabled":false,"prompt":false,"decidedAt":null,"revision":0,"lastSyncedAt":null,"progress":0,"error":"","conflict":null})
}
pub fn workspace() -> V {
    json!({"eligible":false,"workspace":null,"active":false,"phase":"idle","error":"","sync":null,"localRecovery":[],"localBackup":null,"userId":null,"workspaceId":null,"generation":0,"switching":false})
}
impl Cloud {
    pub fn new(data: &Path, res: &Path) -> Result<Self, String> {
        let c = read_json(&res.join("config.json"));
        let api = text(&c, "apiUrl").trim_end_matches('/').to_string();
        let base = url::Url::parse(&api).map_err(err)?;
        if base.scheme() != "https" || base.origin().ascii_serialization() != api {
            return Err("账号 API 需要 HTTPS".into());
        }
        let path = data.join("account-device");
        let device = fs::read_to_string(&path)
            .ok()
            .and_then(|s| Uuid::parse_str(s.trim()).ok())
            .unwrap_or_else(Uuid::new_v4)
            .to_string();
        if !path.exists() {
            service::write_file(&path, device.as_bytes())?
        }
        let session = data.join("account-session.bin");
        let token = fs::read(&session)
            .ok()
            .and_then(|b| native::protect("unprotect", &b).ok())
            .and_then(|b| serde_json::from_slice::<V>(&b).ok())
            .map(|v| text(&v, "token").into())
            .unwrap_or_default();
        Ok(Self {
            api,
            public_key: text(&c, "publicKey").to_owned(),
            device,
            secret: StaticSecret::from(rand::random::<[u8; 32]>()),
            ticket: Mutex::new(V::Null),
            token: Mutex::new(token),
            user: Mutex::new(V::Null),
            pending: Mutex::new(None),
            gate: Mutex::new(()),
            sync: Mutex::new(idle()),
            team: Mutex::new(idle()),
            space: Mutex::new(workspace()),
            session,
        })
    }
    pub fn snapshot(&self) -> V {
        json!({"user":*lock(&self.user),"cloudConfigured":true})
    }
    pub fn identity(&self) -> String {
        lock(&self.user)["id"]
            .as_str()
            .unwrap_or("local")
            .to_string()
    }
    pub fn populate(&self, v: &mut V) {
        v["cloudSync"] = lock(&self.sync).clone();
        v["workspace"] = lock(&self.space).clone();
        v["workspaceSync"] = lock(&self.team).clone();
        v["workspace"]["sync"] = v["workspaceSync"].clone()
    }
    // Bound the startup probe. A transient failure keeps the session for the normal retry.
    pub fn resume_startup(&self) -> bool {
        if !background() || lock(&self.token).is_empty() { return false; }
        self.request("GET", "/v1/me", &V::Null, Duration::from_millis(2200))
            .and_then(|reply| self.accept(&reply).map(|_| V::Null)).is_ok()
    }
    pub fn call(&self, method: &str, route: &str, body: &V) -> Reply {
        self.request(method, route, body, Duration::from_secs(15))
    }
    fn request(&self, method: &str, route: &str, body: &V, timeout: Duration) -> Reply {
        if !route.starts_with("/v1/") || route.contains("..") {
            return Err("无效的服务路径".into());
        }
        if !background() {
            return Err("503:离线模式下不连接账号服务".into());
        }
        let mut req = client()?
            .request(method.parse().map_err(err)?, format!("{}{route}", self.api))
            .header("X-Fluent-Client", "open-source")
            .timeout(timeout);
        let token = lock(&self.token).clone();
        if !token.is_empty() {
            req = req.bearer_auth(&token)
        }
        if !body.is_null() && method != "GET" {
            req = req.json(body)
        }
        let res = req.send().map_err(|_| "503:无法连接账号服务")?;
        let code = res.status();
        if code.as_u16() == 204 {
            return Ok(V::Null);
        }
        let date = res
            .headers()
            .get("date")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| httpdate::parse_http_date(v).ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|t| t.as_millis() as i64);
        let mut data =
            serde_json::from_reader::<_, V>(res.take(16 * 1024 * 1024)).unwrap_or_default();
        if !code.is_success() {
            if !token.is_empty()
                && (code.as_u16() == 401
                    || code.as_u16() == 403 && data["code"] == "account_disabled")
                && *lock(&self.token) == token
            {
                self.clear()
            }
            let msg = data["error"]
                .as_str()
                .or(data["message"].as_str())
                .unwrap_or("账号服务错误");
            return Err(format!("{}:{msg}", code.as_u16()));
        }
        if route == "/v1/auth/sso/desktop/start" && data.is_object() {
            data["_date"] = json!(date)
        }
        Ok(data)
    }
    fn clear(&self) {
        lock(&self.token).clear();
        *lock(&self.user) = V::Null;
        *lock(&self.ticket) = V::Null;
        *lock(&self.pending) = None;
        let _ = fs::remove_file(&self.session);
    }
    fn accept(&self, v: &V) -> Result<(), String> {
        if !simple(text(&v["user"], "id")) {
            return Err("账户信息无效".into());
        }
        let mut user = json!({});
        for k in [
            "id",
            "loginId",
            "registrationId",
            "avatar",
            "emailVerified",
            "email",
            "nickname",
        ] {
            if let Some(field) = v["user"].get(k) {
                user[k] = field.clone()
            }
        }
        *lock(&self.user) = user;
        Ok(())
    }
    pub fn refresh_ticket(&self) -> Result<(), String> {
        let uid = self.identity();
        if uid == "local" {
            return Err("请先登录".into());
        }
        let public = PublicKey::from(&self.secret);
        let mut der = vec![48, 42, 48, 5, 6, 3, 43, 101, 110, 3, 33, 0];
        der.extend(public.as_bytes());
        let key = B64.encode(der);
        let reply = self.call(
            "POST",
            "/v1/desktop/identity",
            &json!({"deviceId":self.device,"role":"main","replayKey":key}),
        )?;
        let ticket = &reply["replayTicket"];
        let payload = verify(&self.public_key, ticket)?;
        if payload["user"] != uid
            || payload["device"] != self.device
            || payload["key"] != key
            || payload["role"] != "main"
            || payload["expires"].as_i64().unwrap_or(0) <= now()
            || uid != self.identity()
        {
            return Err("配对身份无效".into());
        }
        *lock(&self.ticket) = ticket.clone();
        Ok(())
    }
    fn login(&self, result: &V) -> Reply {
        let t = text(result, "token");
        if t.is_empty() {
            return Err("登录响应无效".into());
        }
        let saved = native::protect("protect", json!({"token":t}).to_string().as_bytes())?;
        self.accept(result)?;
        if let Err(e) = service::write_file(&self.session, &saved) {
            self.clear();
            return Err(e);
        }
        *lock(&self.token) = t.into();
        *lock(&self.ticket) = V::Null;
        Ok(self.snapshot())
    }
    fn perform(&self, a: &str, b: &V) -> Reply {
        match a {
            "logout" => {
                if !lock(&self.token).is_empty() {
                    let _ = self.call("POST", "/v1/auth/logout", &json!({}));
                }
                self.clear();
                Ok(self.snapshot())
            }
            "refresh" => {
                if !lock(&self.token).is_empty() {
                    self.accept(&self.call("GET", "/v1/me", &V::Null)?)?;
                }
                Ok(self.snapshot())
            }
            "profile" => {
                self.accept(&self.call("PATCH", "/v1/me", b)?)?;
                Ok(self.snapshot())
            }
            "sso-begin" => {
                let verifier = B64.encode(rand::random::<[u8; 32]>());
                let challenge = B64.encode(Sha256::digest(verifier.as_bytes()));
                let start = Instant::now();
                let v = self.call(
                    "POST",
                    "/v1/auth/sso/desktop/start",
                    &json!({"challenge":challenge}),
                )?;
                let id = text(&v, "id");
                let code = text(&v, "code");
                let url = url::Url::parse(text(&v, "url")).map_err(err)?;
                if url.origin().ascii_serialization() != "https://fluent.shamirocloud.cn"
                    || !url.username().is_empty()
                    || url.password().is_some()
                    || url.fragment().is_some()
                    || url.path() != "/api/auth/sso/desktop"
                    || url
                        .query_pairs()
                        .find(|(k, _)| k == "id")
                        .is_none_or(|(_, x)| x != id)
                    || id.len() != 43
                    || !simple(id)
                    || code.len() != 7
                    || !code.bytes().all(|x| x.is_ascii_digit())
                {
                    return Err("统一认证登录请求无效".into());
                }
                let ms = (v["expiresAt"].as_i64().ok_or("确认码无效")?
                    - v["_date"].as_i64().unwrap_or_else(now))
                .clamp(0, 600000);
                let deadline = start + Duration::from_millis(ms as u64);
                if deadline <= Instant::now() {
                    return Err("确认码已过期".into());
                }
                if !native::open(url.as_str()) {
                    return Err("打开认证页面失败".into());
                }
                native::copy(code);
                *lock(&self.pending) = Some(Pending {
                    id: id.into(),
                    verifier,
                    deadline,
                });
                Ok(
                    json!({"code":code,"expiresInMs":deadline.saturating_duration_since(Instant::now()).as_millis(),"copied":true}),
                )
            }
            "sso-poll" => {
                let body = {
                    let pending = lock(&self.pending);
                    let p = pending
                        .as_ref()
                        .filter(|p| p.deadline > Instant::now())
                        .ok_or("登录确认码已过期")?;
                    json!({"id":p.id,"verifier":p.verifier})
                };
                let reply = self.call("POST", "/v1/auth/sso/desktop/poll", &body)?;
                if reply["pending"] == true {
                    return Ok(json!({"pending":true}));
                }
                if reply["user"]["registrationId"].is_null() {
                    return Err("统一登录返回无效".into());
                }
                self.login(&reply)?;
                *lock(&self.pending) = None;
                Ok(json!({"pending":false}))
            }
            "sso-cancel" => {
                *lock(&self.pending) = None;
                Ok(json!({"pending":false}))
            }
            "register" | "verify" | "login" | "resend" | "forgot" | "reset" => {
                let v = self.call("POST", &format!("/v1/auth/{a}"), b)?;
                if matches!(a, "login" | "verify") {
                    self.login(&v)
                } else {
                    Ok(v)
                }
            }
            _ => Err("404:未知账号操作".into()),
        }
    }
}
impl Hub {
    pub fn account(&self, a: &str, b: &V) -> Reply {
        if a == "logout" {
            self.cancel_sync()
        }
        let _op = lock(&self.cloud.gate);
        let previous = self.cloud.identity();
        if a == "logout" && previous != "local" {
            self.suspend_team()?
        }
        let result = self.cloud.perform(a, b);
        let uid = self.cloud.identity();
        if previous != uid {
            lock(&self.desk).notices =
                json!({"active":null,"announcements":[],"unread":false,"checked":true});
            *lock(&self.cloud.sync) = idle();
            *lock(&self.cloud.team) = idle();
            *lock(&self.cloud.space) = workspace();
            if let Err(e) = self.set_scope(&uid, "") {
                self.cloud.clear();
                self.expired_account()?;
                return Err(e);
            }
            if uid != "local" && background() {
                let _ = self.cloud.refresh_ticket();
                if self.cloud.identity() == "local" {
                    self.expired_account()?
                }
            }
        }
        if a != "refresh" || uid != previous {
            self.notify()
        }
        result
    }
    // The isolated upgrade process returns a Windows-protected Studio record.
    // Validate with the service before replacing the old file or changing scopes.
    pub(crate) fn adopt_legacy_login(
        &self,
        old: &[u8],
        sealed: &[u8],
    ) -> Result<(String, u64), String> {
        let _op = lock(&self.cloud.gate);
        let c = &self.cloud;
        if c.identity() != "local"
            || !lock(&c.token).is_empty()
            || fs::read(&c.session).ok().as_deref() != Some(old)
        {
            return Err("登录状态已更改，已保留当前账号".into());
        }
        let v: V = serde_json::from_slice(&native::protect("unprotect", sealed)?)
            .map_err(|_| "旧版登录信息无效")?;
        let t = text(&v, "token");
        if t.is_empty() || !background() {
            return Err("请联网验证旧版登录".into());
        }
        let res = client()?
            .get(format!("{}/v1/me", c.api))
            .header("X-Fluent-Client", "open-source")
            .bearer_auth(t)
            .timeout(Duration::from_secs(15))
            .send()
            .map_err(|_| "无法连接账号服务，请稍后重试")?;
        if !res.status().is_success() {
            return Err("原账号会话未通过验证，请重新登录".into());
        }
        let reply: V =
            serde_json::from_reader(res.take(1024 * 1024)).map_err(|_| "账号服务响应无效")?;
        self.commit_verified_upgrade(old, sealed, t, &reply)
    }

    // Invoked under cloud.gate only after /v1/me confirms this exact session.
    fn commit_verified_upgrade(
        &self,
        old: &[u8],
        sealed: &[u8],
        t: &str,
        reply: &V,
    ) -> Result<(String, u64), String> {
        let c = &self.cloud;
        if !simple(text(&reply["user"], "id")) {
            return Err("账号服务响应无效".into());
        }
        if c.identity() != "local"
            || !lock(&c.token).is_empty()
            || fs::read(&c.session).ok().as_deref() != Some(old)
        {
            return Err("登录状态已更改，已保留当前账号".into());
        }
        fs::copy(
            &c.session,
            c.session.with_extension(format!("{}.bak", Uuid::new_v4())),
        )
        .map_err(err)?;
        service::write_file(&c.session, sealed)?;
        c.accept(reply)?;
        *lock(&c.token) = t.to_owned();
        let uid = c.identity();
        if let Err(e) = self.set_scope(&uid, "") {
            // Keep the previous encrypted record recoverable after a failed switch.
            *lock(&c.user) = V::Null;
            lock(&c.token).clear();
            service::write_file(&c.session, old)?;
            self.expired_account()?;
            return Err(e);
        }
        self.notify();
        Ok((uid, self.generation.load(Ordering::Acquire)))
    }
    pub fn start_cloud(self: &Arc<Self>) {
        if !background() {
            return;
        }
        let h = self.clone();
        thread::spawn(move || {
            let mut n = 0u64;
            loop {
                h.check_account();
                if n % 60 == 0 && (n != 0 || h.cloud.identity() == "local") && !lock(&h.cloud.token).is_empty() {
                    let _ = h.account("refresh", &V::Null);
                }
                if n % 600 == 5 {
                    if h.cloud_action("announcement-check", &V::Null).is_err() {
                        lock(&h.desk).notices["checked"] = json!(true);
                        h.notify()
                    }
                }
                if h.cloud.identity() != "local" {
                    if n % 10 == 1 {
                        let _ = h.cloud_action("workspace-state", &V::Null);
                    }
                    if n % 8 == 2 {
                        let team = lock(&h.cloud.space)["active"] == true;
                        let _ = h.cloud_action(
                            if team {
                                "workspace-sync-now"
                            } else {
                                "cloud-sync-now"
                            },
                            &V::Null,
                        );
                    }
                    if n % 600 == 7
                        && lock(&h.cloud.ticket)["payload"]["expires"]
                            .as_i64()
                            .unwrap_or_default()
                            < now() + 3600000
                    {
                        let _ = h.cloud.refresh_ticket();
                    }
                }
                n += 1;
                thread::sleep(Duration::from_secs(1));
            }
        });
    }
    pub fn cloud_action(&self, a: &str, p: &V) -> Reply {
        if a == "cloud-sync-set-enabled" && p["enabled"] == false {
            self.cancel_sync()
        }
        if matches!(a, "sso-begin" | "sso-poll" | "sso-cancel") {
            return self.account(a, p);
        }
        let _op = lock(&self.cloud.gate);
        let signed = self.cloud.identity() != "local";
        let result = match a {
            "sso-profile" | "sso-archives" => {
                if native::open(if a == "sso-profile" {
                    "https://profile.shamirocloud.cn"
                } else {
                    "https://fluent.shamirocloud.cn/?account=1"
                }) {
                    Ok(V::Null)
                } else {
                    Err("打开浏览器失败".into())
                }
            }

            "client-gift-check" => {
                if signed {
                    self.cloud.call("GET", "/v1/client/gifts/pending", &V::Null)
                } else {
                    Ok(json!({"gift":null}))
                }
            }
            "client-gift-ack" if signed => self.cloud.call("POST", "/v1/client/gifts/ack", p),
            "announcement-check" | "announcement-dismiss" | "announcement-claim" => {
                self.announcement(a, p, signed)
            }
            a if a.starts_with("workspace-")
                || a.starts_with("cloud-sync-")
                || a == "local-work-copy-import" =>
            {
                if !signed {
                    return Err("请先登录".into());
                }
                let result = self.sync_action(a, p);
                self.notify();
                result
            }
            _ => Err(format!("未支持的桌面操作 {a}")),
        };
        if signed && self.cloud.identity() == "local" {
            self.expired_account()?
        }
        result
    }
    fn expired_account(&self) -> Result<(), String> {
        *lock(&self.cloud.sync) = idle();
        *lock(&self.cloud.team) = idle();
        *lock(&self.cloud.space) = workspace();
        self.set_scope("local", "")?;
        self.notify();
        Ok(())
    }
    pub fn check_account(&self) {
        if self.cloud.identity() != "local" || lock(&self.cloud.space)["userId"].is_null() {
            return;
        }
        if let Ok(_gate) = self.cloud.gate.try_lock() {
            if self.cloud.identity() == "local" && lock(&self.cloud.space)["userId"].is_string() {
                if let Err(e) = self.expired_account() {
                    log(&self.profile, &e)
                }
            }
        }
    }
    fn announcement(&self, a: &str, p: &V, signed: bool) -> Reply {
        let path = self.data.join("announcements-read.json");
        let mut seen = read_json(&path);
        let mut claim = None;
        if a != "announcement-check" {
            let id = text(p, "id");
            let item = lock(&self.desk).notices["announcements"]
                .as_array()
                .and_then(|list| list.iter().find(|v| v["id"] == id))
                .cloned()
                .ok_or("公告不存在")?;
            if !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
                || id.contains("..")
            {
                return Err("公告编号无效".into());
            }
            if signed {
                let op = if a == "announcement-claim" {
                    "claim"
                } else {
                    "read"
                };
                let value = self.cloud.call(
                    "POST",
                    &format!("/v1/client/announcements/{id}/{op}"),
                    &json!({}),
                )?;
                if op == "claim" {
                    claim = Some(value)
                }
            } else if a == "announcement-claim" {
                return Err("请先登录".into());
            } else {
                seen[id] = item["revision"].clone();
                save_json(&path, &seen)?
            }
        }
        let data = self.cloud.call(
            "GET",
            if signed {
                "/v1/client/announcements"
            } else {
                "/v1/client/announcement?list=1"
            },
            &V::Null,
        )?;
        let mut list = vec![];
        if !data.is_null() {
            let items = data["announcements"]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or(std::slice::from_ref(&data));
            for entry in items.iter().take(if signed { 50 } else { 12 }) {
                let mut v = if signed {
                    entry.clone()
                } else {
                    verify(&self.cloud.public_key, entry)?
                };
                if !signed {
                    let id = text(&v, "id");
                    if id.is_empty()
                        || id.len() > 120
                        || number(&v, "revision") < 1
                        || text(&v, "title").is_empty()
                        || text(&v, "body").len() > 400000
                        || v["publishedAt"].as_i64().is_none_or(|a| a > now() + 300000)
                    {
                        return Err("公告格式无效".into());
                    }
                    v["read"] = json!(number(&seen, id) >= number(&v, "revision"))
                }
                list.push(v);
            }
        }
        let first = list.iter().find(|v| v["read"] != true);
        let v = json!({"active":if a=="announcement-dismiss"{None}else{first.or(list.first())},"unread":first.is_some(),"checked":true,"announcements":list});
        lock(&self.desk).notices = v.clone();
        self.notify();
        Ok(claim.unwrap_or(v))
    }
}

#[cfg(test)]
impl Cloud {
    pub fn test_user(&self, id: &str) {
        self.accept(&json!({"user":{"id":id}})).unwrap();
    }
}

#[cfg(test)]
mod upgrade_tests {
    use super::*;

    // No real account or network. The fixture stands in for a successful /v1/me.
    #[test]
    fn legacy_login_preserves_both_scopes_and_cannot_replace_a_newer_login() {
        let dir = env::temp_dir().join(format!("studio-upgrade-session-{}", Uuid::new_v4()));
        let res = dir.join("resources");
        fs::create_dir_all(&res).unwrap();
        save_json(
            &res.join("config.json"),
            &json!({"apiUrl":"https://test.invalid"}),
        )
        .unwrap();
        let h = Hub::open(dir.clone(), res.clone(), 3299, mpsc::channel().0, true).unwrap();
        let _op = lock(&h.cloud.gate);
        h.set_scope("user-A", "").unwrap();
        lock(&h.store)
            .patch(&json!({"event":"old-personal"}))
            .unwrap();
        h.set_scope("local", "").unwrap();
        lock(&h.store).patch(&json!({"event":"new-guest"})).unwrap();
        let old = b"v10-fixture";
        let new = native::protect("protect", br#"{"token":"fixture"}"#).unwrap();
        fs::write(&h.cloud.session, old).unwrap();
        let response = json!({"user":{"id":"user-A"}});
        h.commit_verified_upgrade(old, &new, "fixture", &response)
            .unwrap();
        assert_eq!(h.cloud.identity(), "user-A");
        assert_eq!(lock(&h.store).settings["event"], "old-personal");
        assert!(h
            .commit_verified_upgrade(old, &new, "fixture", &response)
            .is_err());
        assert_eq!(fs::read(&h.cloud.session).unwrap(), new);
        let restarted = Cloud::new(&h.data, &res).unwrap();
        assert_eq!(*lock(&restarted.token), "fixture");
        h.cloud.clear();
        h.expired_account().unwrap();
        assert_eq!(lock(&h.store).settings["event"], "new-guest");
        drop(_op);
        drop(h);
        fs::remove_dir_all(dir).unwrap();
    }
}
