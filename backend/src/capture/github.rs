use std::env;

use axum::http::HeaderMap;
use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;

type HmacSha256 = Hmac<Sha256>;

const SIGNING_KEY_NAME: &str = "WEBHOOK_GITHUB_SIGNING_KEY";
const SIGNING_KEY_ERROR: &str = "WEBHOOK_GITHUB_SIGNING_KEY must contain exactly 64 hex digits";
const SECRET_DOMAIN: &[u8] = b"webhook-inspector/github/v1:";

#[derive(Clone)]
pub(crate) struct GithubSigningKey([u8; 32]);

impl GithubSigningKey {
    pub(crate) fn from_env() -> Result<Option<Self>, &'static str> {
        match env::var(SIGNING_KEY_NAME) {
            Ok(value) => Self::parse(&value).map(Some),
            Err(env::VarError::NotPresent) => Ok(None),
            Err(env::VarError::NotUnicode(_)) => Err(SIGNING_KEY_ERROR),
        }
    }

    pub(super) fn parse(value: &str) -> Result<Self, &'static str> {
        let mut key = [0; 32];
        hex::decode_to_slice(value, &mut key).map_err(|_| SIGNING_KEY_ERROR)?;
        Ok(Self(key))
    }

    pub(super) fn verifies(&self, ingest_key: &str, headers: &HeaderMap, body: &[u8]) -> bool {
        let mut signatures = headers.get_all("x-hub-signature-256").iter();
        let (Some(signature), None) = (signatures.next(), signatures.next()) else {
            return false;
        };
        let Some(signature) = signature.as_bytes().strip_prefix(b"sha256=") else {
            return false;
        };
        let mut digest = [0; 32];
        if hex::decode_to_slice(signature, &mut digest).is_err() {
            return false;
        }

        let mut secret = HmacSha256::new_from_slice(&self.0).expect("HMAC accepts any key length");
        secret.update(SECRET_DOMAIN);
        secret.update(ingest_key.as_bytes());
        let secret = hex::encode(secret.finalize().into_bytes());

        let mut mac =
            HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
        mac.update(body);
        mac.verify_slice(&digest).is_ok()
    }
}
