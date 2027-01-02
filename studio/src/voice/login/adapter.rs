#[path = "collector.rs"]
mod collector;
#[path = "signing_key.rs"]
pub(super) mod signing_key;

use super::{Credentials, LoginRequest};
use crate::{lock, DESKTOP_APP};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use collector::Collector;
use serde_json::{json, Value as V};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex};
use tauri::Manager;
use url::Url;
use uuid::Uuid;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, ICoreWebView2DevToolsProtocolEventReceiver,
};
use webview2_com::{
    CallDevToolsProtocolMethodCompletedHandler, CoTaskMemPWSTR,
    DevToolsProtocolEventReceivedEventHandler,
};
use windows::core::{HSTRING, PWSTR};

const LOGIN_PATH: &str = "/client/v1/login/v2/login";
const WINDOW_ERROR: &str = "无法访问 OOPZ 登录窗口，请关闭后重试。";
const ADAPTER_ERROR: &str = "OOPZ 登录授权通道不可用，请关闭窗口后重试。";
const EVENT_NAMES: [&str; 4] = [
    "Network.requestWillBeSent",
    "Network.requestWillBeSentExtraInfo",
    "Network.responseReceived",
    "Network.loadingFinished",
];

std::thread_local! {
    /// WebView2 keeps a DevTools event subscription alive only while the
    /// per-event receiver lives. Receivers are COM objects owned by the UI
    /// thread and are released there when this attempt ends.
    static RECEIVERS: std::cell::RefCell<
        HashMap<Uuid, Vec<ICoreWebView2DevToolsProtocolEventReceiver>>,
    > = std::cell::RefCell::new(HashMap::new());
}

/// One instance belongs to one BOT login attempt.
pub(super) struct Adapter {
    request: LoginRequest,
    shared: Arc<Mutex<Shared>>,
    attached: bool,
}

struct Shared {
    collector: Collector,
    requests: Requests,
    early_headers: HashMap<String, V>,
    responses: HashSet<String>,
    failed: bool,
}

/// The old provider remembered at most 256 gateway requests. Request ids keep
/// insertion order so the oldest entry can be dropped.
#[derive(Default)]
struct Requests {
    order: VecDeque<String>,
    ids: HashSet<String>,
}

impl Requests {
    fn insert(&mut self, id: &str) {
        if self.ids.contains(id) {
            return;
        }
        while self.ids.len() >= 256 {
            let Some(oldest) = self.order.pop_front() else {
                break;
            };
            self.ids.remove(&oldest);
        }
        self.order.push_back(id.to_owned());
        self.ids.insert(id.to_owned());
    }

    fn contains(&self, id: &str) -> bool {
        self.ids.contains(id)
    }
}

impl Adapter {
    pub(super) fn new(request: LoginRequest) -> Self {
        let private_key = signing_key::client_signing_key().unwrap_or_default();
        let failed = private_key.is_empty();
        Self {
            request,
            shared: Arc::new(Mutex::new(Shared {
                collector: Collector::new(private_key),
                requests: Requests::default(),
                early_headers: HashMap::new(),
                responses: HashSet::new(),
                failed,
            })),
            attached: false,
        }
    }

    /// Called on a background Rust thread about twice per second.
    ///
    /// Ok(None) keeps the login window open.
    /// Ok(Some(credentials)) completes authorization.
    /// Err(message) ends this attempt and displays the message in Studio.
    pub(super) fn poll(&mut self) -> Result<Option<Credentials>, String> {
        self.request.attempt.check()?;
        if !self.attached {
            self.attached = true;
            self.attach()?;
        }
        let shared = lock(&self.shared);
        if shared.failed {
            return Err(ADAPTER_ERROR.to_owned());
        }
        Ok(shared.collector.credentials())
    }

    fn attach(&self) -> Result<(), String> {
        let app = DESKTOP_APP.get().ok_or_else(|| WINDOW_ERROR.to_owned())?;
        let label = format!("oopz-login-{}", self.request.request_id.simple());
        let window = app
            .get_webview_window(&label)
            .ok_or_else(|| WINDOW_ERROR.to_owned())?;
        let state = self.shared.clone();
        let request_id = self.request.request_id;
        window
            .with_webview(move |platform| {
                let controller = platform.controller();
                let Ok(webview) = (unsafe { controller.CoreWebView2() }) else {
                    lock(&state).failed = true;
                    return;
                };
                if setup(&webview, &state, request_id).is_err() {
                    lock(&state).failed = true;
                }
            })
            .map_err(|_| WINDOW_ERROR.to_owned())
    }
}

impl Drop for Adapter {
    fn drop(&mut self) {
        // Release the per-attempt DevTools receivers on the UI thread.
        let id = self.request.request_id;
        if let Some(app) = DESKTOP_APP.get() {
            let _ = app.run_on_main_thread(move || {
                RECEIVERS.with(|receivers| {
                    receivers.borrow_mut().remove(&id);
                });
            });
        }
    }
}

fn setup(
    webview: &ICoreWebView2,
    state: &Arc<Mutex<Shared>>,
    request_id: Uuid,
) -> Result<(), ()> {
    let mut receivers = Vec::with_capacity(EVENT_NAMES.len());
    for event in EVENT_NAMES {
        let receiver = unsafe { webview.GetDevToolsProtocolEventReceiver(&HSTRING::from(event)) }
            .map_err(|_| ())?;
        let event_state = state.clone();
        let handler = DevToolsProtocolEventReceivedEventHandler::create(Box::new(
            move |sender, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let mut raw = PWSTR::null();
                if unsafe { args.ParameterObjectAsJson(&mut raw) }.is_err() {
                    return Ok(());
                }
                let text = CoTaskMemPWSTR::from(raw).to_string();
                let Ok(data) = serde_json::from_str::<V>(&text) else {
                    return Ok(());
                };
                handle_event(sender.as_ref(), &event_state, event, &data);
                Ok(())
            },
        ));
        let mut token = 0i64;
        if unsafe { receiver.add_DevToolsProtocolEventReceived(&handler, &mut token) }.is_err() {
            return Err(());
        }
        receivers.push(receiver);
    }
    RECEIVERS.with(|store| {
        store.borrow_mut().insert(request_id, receivers);
    });

    let events = state.clone();
    let completed = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
        move |result, _| {
            if result.is_err() {
                lock(&events).failed = true;
            }
            Ok(())
        },
    ));
    let params = json!({"maxPostDataSize": 65536}).to_string();
    unsafe {
        webview.CallDevToolsProtocolMethod(
            &HSTRING::from("Network.enable"),
            &HSTRING::from(params),
            &completed,
        )
    }
    .map_err(|_| ())
}

fn gateway(url: &str) -> bool {
    Url::parse(url).is_ok_and(|url| url.origin().ascii_serialization() == "https://gateway.oopz.cn")
}

fn is_login_endpoint(url: &str) -> bool {
    Url::parse(url).is_ok_and(|url| url.path() == LOGIN_PATH)
}

fn handle_event(
    sender: Option<&ICoreWebView2>,
    state: &Arc<Mutex<Shared>>,
    event: &str,
    data: &V,
) {
    let Some(request_id) = data["requestId"].as_str() else {
        return;
    };
    match event {
        "Network.requestWillBeSent" => {
            let Some(url) = data["request"]["url"].as_str() else {
                return;
            };
            if !gateway(url) {
                return;
            }
            let mut shared = lock(state);
            shared.requests.insert(request_id);
            shared.collector.headers(&data["request"]["headers"]);
            if let Some(early) = shared.early_headers.remove(request_id) {
                shared.collector.headers(&early);
            }
            if is_login_endpoint(url) {
                if let Some(body) = data["request"]["postData"].as_str() {
                    shared.collector.body(body);
                }
            }
        }
        "Network.requestWillBeSentExtraInfo" => {
            let headers = &data["headers"];
            let mut shared = lock(state);
            if shared.requests.contains(request_id) {
                shared.collector.headers(headers);
            } else if shared.early_headers.len() < 64 && headers.is_object() {
                // Extra headers can arrive before requestWillBeSent.
                shared
                    .early_headers
                    .insert(request_id.to_owned(), headers.clone());
            }
        }
        "Network.responseReceived" => {
            let Some(url) = data["response"]["url"].as_str() else {
                return;
            };
            if gateway(url) && is_login_endpoint(url) {
                lock(state).responses.insert(request_id.to_owned());
            }
        }
        "Network.loadingFinished" => {
            let wanted = lock(state).responses.remove(request_id);
            if wanted {
                if let Some(webview) = sender {
                    request_body(webview, request_id, state.clone());
                }
            }
        }
        _ => {}
    }
}

fn request_body(webview: &ICoreWebView2, request_id: &str, state: Arc<Mutex<Shared>>) {
    let params = json!({"requestId": request_id}).to_string();
    let completed = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
        move |result, body| {
            if result.is_ok() {
                accept_response_body(&state, &body);
            }
            Ok(())
        },
    ));
    let _ = unsafe {
        webview.CallDevToolsProtocolMethod(
            &HSTRING::from("Network.getResponseBody"),
            &HSTRING::from(params),
            &completed,
        )
    };
}

fn accept_response_body(state: &Arc<Mutex<Shared>>, envelope: &str) {
    let Ok(envelope) = serde_json::from_str::<V>(envelope) else {
        return;
    };
    let Some(body) = envelope["body"].as_str() else {
        return;
    };
    // The old provider ignored oversized login payloads.
    if body.len() >= 131072 {
        return;
    }
    let text = if envelope["base64Encoded"].as_bool() == Some(true) {
        let Ok(bytes) = STANDARD.decode(body) else {
            return;
        };
        let Ok(text) = String::from_utf8(bytes) else {
            return;
        };
        text
    } else {
        body.to_owned()
    };
    let Ok(payload) = serde_json::from_str::<V>(&text) else {
        return;
    };
    // Failed attempts keep the official window open for a retry.
    let _ = lock(state).collector.response(&payload);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn official_gateway_and_login_endpoint_are_strict() {
        assert!(gateway("https://gateway.oopz.cn/client/v1/person/v2/selfDetail"));
        assert!(gateway("https://gateway.oopz.cn/client/v1/login/v2/login"));
        assert!(!gateway("http://gateway.oopz.cn/client/v1/login/v2/login"));
        assert!(!gateway("https://gateway.oopz.cn.evil.test/client/v1/login/v2/login"));
        assert!(!gateway("https://gateway.oopz.cn@evil.test/client/v1/login/v2/login"));
        assert!(!gateway("https://evil.test/client/v1/login/v2/login"));
        assert!(is_login_endpoint("https://gateway.oopz.cn/client/v1/login/v2/login"));
        assert!(!is_login_endpoint("https://gateway.oopz.cn/client/v1/login/v2/login/extra"));
    }

    #[test]
    fn gateway_request_log_keeps_only_the_latest_ids() {
        let mut requests = Requests::default();
        for index in 0..300 {
            requests.insert(&format!("request-{index}"));
        }
        assert_eq!(requests.ids.len(), 256);
        assert!(!requests.contains("request-0"));
        assert!(requests.contains("request-299"));
        requests.insert("request-299");
        assert_eq!(requests.ids.len(), 256);
    }
}
