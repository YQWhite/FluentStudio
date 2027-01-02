//! Client signing credential bundled with the pinned OOPZ SDK.
//!
//! Adapted from Oopz SDK 0.17.1+fluent.1, `oopz_sdk/auth/_builtin_login_bundle.py`
//! (MIT; see `src/oopz-sdk-LICENSE`). The official web client and the SDK use the
//! same client signing key; the SDK returns it as `private_key` from its normal
//! API login and falls back to it when a saved session has no private key.
//!
//! Keeping the SDK's built-in credential lets this adapter finish a web login
//! without touching WebCrypto: the official page never has to export a key that
//! the browser marked as non-extractable.

use base64::{engine::general_purpose::URL_SAFE, Engine as _};
use flate2::read::ZlibDecoder;
use std::io::Read;

const XOR_KEY: &[u8] = b"oopz-sdk-login-bundle";

/// Encoded exactly like the SDK bundle: reverse, base64url, XOR, zlib, UTF-8.
const PARTS: [&str; 27] = [
    "==Q_DtNVtExysCJnNVegM6WBT-",
    "l6izAbyElxe7S2q3CuDPRR6S5mS2QPLCII54AteKkL5LtDG4TedQVVDh9b7LS1O9JWdshvkh6Nxv",
    "8i7kLPngaSlkyFBkrFzPQrEKIQHhg2tgHUqO7yyYkxymTjphKT1mRlBjfuOfBhE-rDH0u6fosVT7",
    "Pwc3cwTKNNImuQgZuPVVUf-",
    "j4VqDf9HTNVP19tNvdbWgAZCoX2KgYjZsD9ZHc_hUi5NaAUg9JwrJVkfwI70MLpfNASLe5NUJoMV",
    "DJgiqtGZablrR6YA050qbni67VoqfjPReEMDIxhz8xbkyAnh6ugdAZK9DOSeCepZOgOi3jjfz2tg",
    "nhNkoWalH4ZGRb7HwS2_mxKAXmXpjMVt4FxIlrOfnjoivlunxqX018ma4WhDbSCGe3B45WIt2Afb",
    "9sppMbZe-F11r6Tq55NDUaPu6I5oNVjhnVP5-",
    "m_QfUqb8NHqU0fSW5XRZjQo_Kv7NffUT_McZKkT9Ctl1mxUlz4Y4iYyJiPeJ4oHS_hWqp1tAJk9D",
    "CRNhaqmHm1kwetjPK5b2xzhVcIuZyHFKCpSS0V69lQW4GCLnCZfLC22qv0HMpmd9l73R6-",
    "LJLmBLffDTSaYMiG0ImWCaFdzKhVlgiLcCvQWnwcx9ANWNMSoV-r6z4d6R-",
    "8HlS8xqDoFBGVL2BfUElEQ8vv4Za9jjGci6TFphE2apdTykehYvJmW3l0QrhQpERXOHIWHNEzkC6",
    "u17NkFmDsRgRgNsT5bSqtEPklGUnVy7IvNGCSi6bWHELaFUekZOiPStzBBbRVYB_E6k-",
    "IAm2tq6KAWhNsv56w5_E-dMbntdfzy0Lu0HLXwJRVh1cX-ntYuoGU-QYdiDYT86VLzaKFADovZYT",
    "EKvgcFVVZRlzkoSCdjNQZVLGCb3SWt44dbB5FIl90qqqxFYuDPe1TmjdplZ-",
    "6oQ7N6Bns6vMeYjjFy3zihdNQY1qduscHUyeNHQstgLQ2HUBPz8h8BJoS7U1Pbwpp0iUmIi9K5z0",
    "077IhnWwLk6Q8SDcwaRnlip1M0ovo_mbEULmwR-1RqkS3xJgbJZbsZn_UD-",
    "47q_yFDZ5JFJGAwh5TzX9BINLSR4CZ1SgEevZmx4hcQSAJoSUnPZfqbgDKWixusgRkN3tczdSjwZ",
    "Cl24gkNrF_cWJReheGms-mD5WGqOykeWgiEHtMPN1oJCq_vm8CnbEH7gco57WI5TCi1je9h0IPS7",
    "qXw2QaaXr0Aca8JU3s3d8wR4qpt56PRDcbGkfGEAvX2uRrNsod7JQ1eoeWgkQT9_8_4TPudE7YBA",
    "MNckY_i0P1yKsktMXmtxEPtvGLorREQK-2ubA8ocbKHwfdbj9yZTAXk-tqeVIeAotsEdoiJ4z8l1",
    "aDOR_EJjCdMzSlmGxGPqVElOKjfjW39QNhnHTVKWUlZ5PjurTsy0dlbnMg9Q-",
    "_KJ8u__tascdQvQKWC3Xyjxv3Y3tUKEwTJNEG4YIkP1CNKnVQEv8ZwFr7PtrBadwUMZ4wCyAkDAu",
    "6RGaJghoj76oCqSo7T_9yl0n1t-VYCgDWL8dWbkr3-",
    "Z_rOB55NfxAIsV55n843W_O6vwaVhpN9leBfVKQz5ofgP-TdaOM9sdIUoJLesXDO7VqC_1vI-vHZ",
    "wZu831TlnA8hdNO3PskC89DRklpyX_Pl1LacutnPFS3o-",
    "h9y19pV7KQmdqhOChV5T4tISew5CosaHh80oF-rnFSPwXakAwNq16ZZVxC5TR69Mwz9p57VU7F",
];

pub(super) fn client_signing_key() -> Option<String> {
    let encoded = PARTS.concat();
    let reversed: String = encoded.chars().rev().collect();
    let xored = URL_SAFE.decode(reversed.as_bytes()).ok()?;
    let compressed: Vec<u8> = xored
        .iter()
        .enumerate()
        .map(|(index, byte)| byte ^ XOR_KEY[index % XOR_KEY.len()])
        .collect();
    let mut pem = String::new();
    ZlibDecoder::new(compressed.as_slice())
        .read_to_string(&mut pem)
        .ok()?;
    (!pem.is_empty()).then_some(pem)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rsa::{pkcs8::DecodePrivateKey, RsaPrivateKey};

    #[test]
    fn pinned_bundle_decodes_to_an_rsa_private_key() {
        let pem = client_signing_key().expect("pinned SDK signing bundle");
        assert!(pem.starts_with("-----BEGIN PRIVATE KEY-----\n"));
        assert!(pem.trim_end().ends_with("-----END PRIVATE KEY-----"));
        assert!(RsaPrivateKey::from_pkcs8_pem(&pem).is_ok());
    }
}
