use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use serde_json::{Value, json};
use tower::ServiceExt;
use webhook_core::inspection::InspectionError;

use super::*;

#[derive(Clone, Default)]
struct TestStore(Arc<AtomicUsize>);

impl InspectionStore for TestStore {
    async fn list_recent(&self, limit: i64) -> Result<Vec<EventSummary>, InspectionError> {
        assert_eq!(limit, 50);
        self.0.fetch_add(1, Ordering::Relaxed);
        Ok(vec![EventSummary {
            id: Uuid::from_u128(1),
            endpoint_id: Uuid::from_u128(2),
            method: "POST".into(),
            received_at: OffsetDateTime::UNIX_EPOCH,
        }])
    }
}

#[tokio::test]
async fn denies_missing_wrong_and_repeated_credentials_before_reading() {
    let store = TestStore::default();
    let token = "a".repeat(64);
    let valid_header = format!("Bearer {token}");
    let app = routes(store.clone(), OperatorToken::parse(&token));

    for headers in [
        vec![],
        vec![format!("Bearer {}", "b".repeat(64))],
        vec![format!("Basic {token}")],
        vec![valid_header.clone(), valid_header.clone()],
    ] {
        let mut request = Request::builder().uri("/api/events");
        for header in headers {
            request = request.header(AUTHORIZATION, header);
        }

        let response = app
            .clone()
            .oneshot(request.body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(response.headers()[WWW_AUTHENTICATE], "Bearer");
    }
    assert_eq!(store.0.load(Ordering::Relaxed), 0);
}

#[tokio::test]
async fn authenticated_list_exposes_only_event_summaries() {
    let token = "a".repeat(64);
    let response = routes(TestStore::default(), OperatorToken::parse(&token))
        .oneshot(
            Request::builder()
                .uri("/api/events")
                .header(AUTHORIZATION, format!("bEaReR  {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[CACHE_CONTROL], "no-store");
    let body = to_bytes(response.into_body(), 4096).await.unwrap();
    let body: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        body,
        json!({
            "events": [{
                "id": "00000000-0000-0000-0000-000000000001",
                "endpoint_id": "00000000-0000-0000-0000-000000000002",
                "method": "POST",
                "received_at": "1970-01-01T00:00:00Z",
                "request_path": "/webhooks/[redacted]",
                "delivery_state": "capture_only",
            }]
        })
    );
}

#[tokio::test]
async fn leaves_inspection_disabled_without_a_token() {
    assert!(OperatorToken::parse("too-short").is_none());
    assert!(OperatorToken::parse(&"g".repeat(64)).is_none());

    let store = TestStore::default();
    let response = routes(store.clone(), None)
        .oneshot(
            Request::builder()
                .uri("/api/events")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    assert_eq!(store.0.load(Ordering::Relaxed), 0);
}
