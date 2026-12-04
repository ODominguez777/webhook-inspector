use std::sync::{Arc, Mutex};

use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use tower::ServiceExt;
use webhook_core::capture::{CaptureStore, CapturedRequest, StoreError};

use super::{GithubSigningKey, routes};

const INGEST_KEY: &str = "example-endpoint";
const BODY: &[u8] = "{ \"name\": \"café\" }\n".as_bytes();
const MASTER_KEY: &str = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
// Derived independently with Python's hmac module.
const SIGNATURE: &str = "sha256=dc2935f8212cabab569908796ad08412ca06de179c55c199c8667795ce9c0dcf";

#[derive(Clone, Default)]
struct RecordingStore(Arc<Mutex<Vec<(String, CapturedRequest)>>>);

impl CaptureStore for RecordingStore {
    async fn insert_for_endpoint(
        &self,
        ingest_key: &str,
        request: CapturedRequest,
    ) -> Result<bool, StoreError> {
        self.0
            .lock()
            .unwrap()
            .push((ingest_key.to_owned(), request));
        Ok(true)
    }
}

fn signed_routes(store: RecordingStore) -> axum::Router {
    routes(
        store,
        1024,
        Some(GithubSigningKey::parse(MASTER_KEY).unwrap()),
    )
}

async fn send(
    router: axum::Router,
    key: &str,
    body: &'static [u8],
    signatures: &[&str],
) -> StatusCode {
    let mut request = Request::builder()
        .method("POST")
        .uri(format!("/webhooks/{key}?fixture=1"));
    for signature in signatures {
        request = request.header("x-hub-signature-256", *signature);
    }
    router
        .oneshot(request.body(Body::from(body)).unwrap())
        .await
        .unwrap()
        .status()
}

#[tokio::test]
async fn signed_capture_records_an_authentic_body_unchanged() {
    let store = RecordingStore::default();
    let status = send(signed_routes(store.clone()), INGEST_KEY, BODY, &[SIGNATURE]).await;

    assert_eq!(status, StatusCode::ACCEPTED);
    let requests = store.0.lock().unwrap();
    let [(ingest_key, request)] = requests.as_slice() else {
        panic!("Expected exactly one captured request");
    };
    assert_eq!(ingest_key, INGEST_KEY);
    assert_eq!(request.method, "POST");
    assert_eq!(request.target, "/webhooks/example-endpoint?fixture=1");
    assert_eq!(request.body.as_ref(), BODY);
    assert_eq!(request.headers[0].name, "x-hub-signature-256");
    assert_eq!(request.headers[0].value, SIGNATURE.as_bytes());
}

#[tokio::test]
async fn signed_capture_rejects_unverified_requests_before_store() {
    let store = RecordingStore::default();
    let app = signed_routes(store.clone());
    let wrong = "sha256=ac2935f8212cabab569908796ad08412ca06de179c55c199c8667795ce9c0dcf";
    let combined = format!("{SIGNATURE}, {SIGNATURE}");
    let cases: &[(&str, &str, &[u8], &[&str])] = &[
        ("missing signature", INGEST_KEY, BODY, &[]),
        ("wrong signature", INGEST_KEY, BODY, &[wrong]),
        ("malformed signature", INGEST_KEY, BODY, &["sha256=xyz"]),
        (
            "duplicate signatures",
            INGEST_KEY,
            BODY,
            &[SIGNATURE, SIGNATURE],
        ),
        ("combined signatures", INGEST_KEY, BODY, &[&combined]),
        ("different endpoint", "other-endpoint", BODY, &[SIGNATURE]),
        (
            "modified bytes",
            INGEST_KEY,
            &BODY[..BODY.len() - 1],
            &[SIGNATURE],
        ),
    ];

    for &(case, key, body, signatures) in cases {
        assert_eq!(
            send(app.clone(), key, body, signatures).await,
            StatusCode::FORBIDDEN,
            "{case}"
        );
    }
    assert!(store.0.lock().unwrap().is_empty());
}

#[tokio::test]
async fn standalone_capture_accepts_unsigned_arbitrary_bytes() {
    let store = RecordingStore::default();
    let body = b"\x00\xff\n";
    let status = send(routes(store.clone(), 1024, None), INGEST_KEY, body, &[]).await;

    assert_eq!(status, StatusCode::ACCEPTED);
    let requests = store.0.lock().unwrap();
    let [(_, request)] = requests.as_slice() else {
        panic!("Expected exactly one captured request");
    };
    assert_eq!(request.body.as_ref(), body);
}

#[test]
fn signing_key_requires_exactly_64_hex_digits() {
    for invalid in [
        "".to_owned(),
        "a".repeat(63),
        "a".repeat(65),
        "g".repeat(64),
        format!(" {MASTER_KEY}"),
    ] {
        assert!(GithubSigningKey::parse(&invalid).is_err());
    }
    assert!(GithubSigningKey::parse(&MASTER_KEY.to_uppercase()).is_ok());
}
