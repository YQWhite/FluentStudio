//! Official login window and provider lifecycle. Authorization belongs in adapter.rs.
use super::*;
use tauri::webview::{NewWindowResponse, PermissionResponse};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

mod adapter;
pub(super) const LOGIN_URL: &str = "https://web.oopz.cn/#/login";
const TIMEOUT: Duration = Duration::from_secs(10 * 60);
pub(super) const NOT_CONNECTED: &str =
    "请在 OOPZ 官方窗口输入手机号，获取短信验证码并登录。";

/// All fields describe a supported, successfully authorized SDK session.
/// This type deliberately has no Debug or Serialize implementation.
pub(super) struct Credentials {
    pub person_uid: String,
    pub device_id: String,
    pub jwt_token: String,
    pub private_key: String,
}

impl Credentials {
    fn into_value(self) -> Reply {
        let valid_id = |value: &str, max: usize| {
            !value.is_empty() && value.len() <= max
                && value.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
        };
        if !valid_id(&self.person_uid, 100) || !valid_id(&self.device_id, 150) {
            return Err("登录适配器返回的账号或设备标识无效".into());
        }
        let jwt = self.jwt_token.split('.').collect::<Vec<_>>();
        if self.jwt_token.len() > 16000 || jwt.len() != 3
            || !jwt.iter().all(|part| valid_id(part, 16000)) {
            return Err("登录适配器返回的授权格式无效".into());
        }
        if self.private_key.len() > 16000
            || RsaPrivateKey::from_pkcs8_pem(&self.private_key)
                .or_else(|_| RsaPrivateKey::from_pkcs1_pem(&self.private_key)).is_err() {
            return Err("登录适配器返回的 SDK 签名资料无效".into());
        }
        Ok(json!({
            "person_uid":self.person_uid,"device_id":self.device_id,
            "jwt_token":self.jwt_token,"private_key":self.private_key
        }))
    }
}

/// Public context for an authorization provider. No Studio IPC token is included.
#[derive(Clone)]
pub(super) struct LoginRequest {
    #[allow(dead_code)]
    pub bot_id: &'static str,
    #[allow(dead_code)]
    pub request_id: Uuid,
    pub attempt: Arc<Attempt>,
}

pub(super) struct Attempt {
    reason: Mutex<Option<&'static str>>,
}
impl Attempt {
    pub(super) fn new() -> Arc<Self> {
        Arc::new(Self { reason: Mutex::new(None) })
    }
    pub(super) fn cancel(&self, message: &'static str) {
        let mut reason = lock(&self.reason);
        if reason.is_none() { *reason = Some(message); }
    }
    pub(super) fn check(&self) -> Result<(), String> {
        match *lock(&self.reason) {
            Some(message) => Err(message.into()),
            None => Ok(()),
        }
    }
}

fn official(url: &url::Url) -> bool {
    url.origin().ascii_serialization() == "https://web.oopz.cn"
        && url.username().is_empty() && url.password().is_none()
}

struct Popup {
    app: tauri::AppHandle,
    label: String,
    data: PathBuf,
}
impl Popup {
    fn open(profile: &Path, request: &LoginRequest) -> Result<Self, String> {
        let app = DESKTOP_APP.get().ok_or("登录需要桌面窗口，请从主客户端打开")?.clone();
        let label = format!("oopz-login-{}", request.request_id.simple());
        let data = profile.join("OopzLogin").join(request.request_id.simple().to_string());
        let window_data = data.clone();
        let (tx, rx) = mpsc::channel();
        let owner = app.clone();
        let id = label.clone();
        let attempt = request.attempt.clone();
        let bot = request.bot_id;
        app.run_on_main_thread(move || {
            let result = (|| {
                attempt.check()?;
                let title = format!("OOPZ 验证码登录 · BOT {}", if bot == "A" { "01" } else { "02" });
                let builder = WebviewWindowBuilder::new(
                    &owner, &id, WebviewUrl::External(url::Url::parse(LOGIN_URL).map_err(err)?))
                    .title(&title)
                    .inner_size(1280., 900.)
                    .min_inner_size(1024., 760.)
                    .center()
                    .visible(true)
                    .focused(true)
                    .background_color(tauri::window::Color(16, 18, 20, 255))
                    .data_directory(window_data)
                    .incognito(true)
                    .devtools(false)
                    .disable_drag_drop_handler()
                    .on_navigation(official)
                    .on_new_window(|_, _| NewWindowResponse::Deny)
                    .on_download(|_, _| false)
                    .on_permission_request(|_, _| PermissionResponse::Deny)
                    .on_page_load(move |window, _| { let _ = window.set_title(&title); });
                let builder = match owner.get_webview_window("main") {
                    Some(main) => builder.owner(&main).map_err(err)?,
                    None => return Err("主窗口已关闭".into()),
                };
                let window = builder.build().map_err(|_| "无法打开 OOPZ 官方登录窗口".to_string())?;
                window.on_window_event(move |event| {
                    if matches!(event, WindowEvent::CloseRequested { .. }) {
                        attempt.cancel("OOPZ 登录窗口已关闭，尚未完成本次授权。");
                    }
                });
                Ok::<_, String>(())
            })();
            let _ = tx.send(result);
        }).map_err(|_| "无法调度 OOPZ 登录窗口")?;
        match rx.recv_timeout(Duration::from_secs(20)) {
            Ok(Ok(())) => Ok(Self { app, label, data }),
            Ok(Err(error)) => Err(error),
            Err(_) => {
                request.attempt.cancel("打开 OOPZ 登录窗口超时，请重试。");
                drop(Self { app, label, data });
                Err("打开 OOPZ 登录窗口超时，请重试。".into())
            }
        }
    }
}
impl Drop for Popup {
    fn drop(&mut self) {
        let app = self.app.clone();
        let label = self.label.clone();
        let data = self.data.clone();
        let _ = self.app.run_on_main_thread(move || {
            if let Some(window) = app.get_webview_window(&label) { let _ = window.destroy(); }
            if let Some(main) = app.get_webview_window("main") { let _ = main.set_focus(); }
            thread::spawn(move || {
                if data.parent().and_then(Path::file_name).and_then(|s| s.to_str()) != Some("OopzLogin")
                    || data.file_name().and_then(|s| s.to_str()).and_then(|s| Uuid::parse_str(s).ok()).is_none() {
                    return;
                }
                for _ in 0..20 {
                    let Ok(metadata) = data.symlink_metadata() else { break };
                    use std::os::windows::fs::MetadataExt;
                    if metadata.file_attributes() & 0x400 != 0 { break; }
                    if fs::remove_dir_all(&data).is_ok() { break; }
                    thread::sleep(Duration::from_millis(500));
                }
            });
        });
    }
}

pub(super) fn authorize(profile: &Path, id: &'static str, attempt: Arc<Attempt>) -> Reply {
    let request = LoginRequest { bot_id: id, request_id: Uuid::new_v4(), attempt };
    let _popup = Popup::open(profile, &request)?;
    let mut adapter = adapter::Adapter::new(request.clone());
    wait(&request.attempt, TIMEOUT, || adapter.poll())
}

fn wait(attempt: &Attempt, timeout: Duration,
    mut poll: impl FnMut() -> Result<Option<Credentials>, String>) -> Reply {
    let start = Instant::now();
    loop {
        attempt.check()?;
        if start.elapsed() >= timeout {
            return Err("OOPZ 登录已超时，请重新打开官方登录窗口。".into());
        }
        if let Some(credentials) = poll()? {
            attempt.check()?;
            return credentials.into_value();
        }
        // Bound cancellation latency without busy waiting.
        for _ in 0..5 {
            thread::sleep(Duration::from_millis(100));
            attempt.check()?;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wait_observes_cancel_and_timeout_before_polling_the_provider() {
        let attempt = Attempt::new();
        let request = LoginRequest { bot_id:"A", request_id:Uuid::new_v4(), attempt:attempt.clone() };
        let mut adapter = adapter::Adapter::new(request);
        assert!(wait(&attempt, Duration::ZERO, || adapter.poll()).unwrap_err().contains("超时"));
        attempt.cancel("已取消");
        assert_eq!(wait(&attempt, TIMEOUT, || adapter.poll()).unwrap_err(), "已取消");
        assert!(official(&url::Url::parse(LOGIN_URL).unwrap()));
        for url in ["http://web.oopz.cn", "https://web.oopz.cn.evil.test", "https://evil.test", "https://web.oopz.cn@evil.test"] {
            assert!(!official(&url::Url::parse(url).unwrap()));
        }
    }
    #[test]
    fn malformed_authorization_is_rejected() {
        let attempt = Attempt::new();
        let auth = Credentials { person_uid:"test".into(),device_id:"test".into(),
            jwt_token:"fictional.token.only".into(),private_key:"not-a-key".into() };
        let mut value = Some(auth);
        let error = wait(&attempt, TIMEOUT, || Ok(value.take())).unwrap_err();
        assert!(!error.contains("not-a-key"));
        assert!(error.contains("签名资料"));
    }
}
