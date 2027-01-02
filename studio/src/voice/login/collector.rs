//! Pure credential collector for one official OOPZ web login attempt.
//!
//! Ported from the previous Electron provider. It only reads what the official
//! page already sends to the OOPZ gateway: the account id, the device id of this
//! login and the JWT issued by the login response. The RSA signing credential is
//! supplied by the pinned OOPZ SDK's built-in login bundle (see signing_key.rs),
//! so nothing is exported from WebCrypto and no page script is injected.

use super::Credentials;
use serde_json::Value as V;

/// State for exactly one BOT login. The four values are accepted only when
/// every field is present and valid; a partial session is never returned.
pub(super) struct Collector {
    person_uid: Option<String>,
    device_id: Option<String>,
    jwt_token: Option<String>,
    private_key: String,
}

impl Collector {
    pub(super) fn new(private_key: String) -> Self {
        Self {
            person_uid: None,
            device_id: None,
            jwt_token: None,
            private_key,
        }
    }

    /// OOPZ request headers carry the account, device and session after login.
    /// Header names are matched case-insensitively, like the old provider did.
    pub(super) fn headers(&mut self, headers: &V) {
        let Some(headers) = headers.as_object() else {
            return;
        };
        for (name, value) in headers {
            let Some(value) = value.as_str() else {
                continue;
            };
            match name.to_ascii_lowercase().as_str() {
                "oopz-person" if valid_id(value, 100) => {
                    self.person_uid = Some(value.to_owned())
                }
                "oopz-device-id" if valid_id(value, 150) => {
                    self.device_id = Some(value.to_owned())
                }
                "oopz-signature" if valid_token(value) => self.jwt_token = Some(value.to_owned()),
                _ => {}
            }
        }
    }

    /// The login request body contains the device id selected for this login.
    pub(super) fn body(&mut self, post_data: &str) {
        let Ok(body) = serde_json::from_str::<V>(post_data) else {
            return;
        };
        if let Some(device_id) = body["deviceId"].as_str() {
            if valid_id(device_id, 150) {
                self.device_id = Some(device_id.to_owned());
            }
        }
    }

    /// Only a successful login response may complete the session. Failed
    /// responses leave the official page open so the user can correct the code
    /// and try again (the old provider kept waiting in the same situation).
    pub(super) fn response(&mut self, payload: &V) -> bool {
        if payload["status"] != true {
            return false;
        }
        let data = &payload["data"];
        if let Some(uid) = data["uid"].as_str() {
            if valid_id(uid, 100) {
                self.person_uid = Some(uid.to_owned());
            }
        }
        if let Some(signature) = data["signature"].as_str() {
            if valid_token(signature) {
                self.jwt_token = Some(signature.to_owned());
            }
        }
        true
    }

    pub(super) fn credentials(&self) -> Option<Credentials> {
        if self.private_key.is_empty() {
            return None;
        }
        Some(Credentials {
            person_uid: self.person_uid.clone()?,
            device_id: self.device_id.clone()?,
            jwt_token: self.jwt_token.clone()?,
            private_key: self.private_key.clone(),
        })
    }
}

fn valid_id(value: &str, max: usize) -> bool {
    !value.is_empty()
        && value.len() <= max
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}

fn valid_token(value: &str) -> bool {
    if value.len() >= 16000 {
        return false;
    }
    let mut parts = 0;
    for part in value.split('.') {
        parts += 1;
        if part.is_empty()
            || !part
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
        {
            return false;
        }
    }
    parts == 3
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn collector() -> Collector {
        Collector::new("-----BEGIN PRIVATE KEY-----\nfixture\n-----END PRIVATE KEY-----".into())
    }

    #[test]
    fn waits_for_a_complete_session_and_never_shares_state() {
        let mut a = collector();
        let b = collector();
        let jwt = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhIn0.fixture-signature";
        a.headers(&json!({
            "OOPZ-Person": "user-a",
            "oopz-device-id": "device-a",
            "oopz-signature": jwt
        }));
        assert!(a.credentials().is_some());
        assert!(b.credentials().is_none(), "another BOT never inherits a session");
        assert!(!a.response(&json!({"status": false, "data": {"uid": "wrong"}})));
        assert_eq!(a.credentials().unwrap().person_uid, "user-a");
        assert_eq!(a.credentials().unwrap().jwt_token, jwt);
    }

    #[test]
    fn collects_the_login_body_and_rejects_malformed_values() {
        let mut c = collector();
        c.body(r#"{"deviceId":"device-a","auto":true}"#);
        assert!(c.credentials().is_none());
        c.response(&json!({
            "status": true,
            "data": {"uid": "user-a", "signature": "part.one.two"}
        }));
        let credentials = c.credentials().expect("complete session");
        assert_eq!(credentials.device_id, "device-a");
        assert_eq!(credentials.person_uid, "user-a");

        let mut bad = collector();
        bad.headers(&json!({"oopz-person": "bad id", "oopz-device-id": "x".repeat(151)}));
        bad.body(r#"{"deviceId":"contains space"}"#);
        bad.response(&json!({"status": true, "data": {"uid": "bad/uid", "signature": "not-a-jwt"}}));
        assert!(bad.credentials().is_none());
    }
}
