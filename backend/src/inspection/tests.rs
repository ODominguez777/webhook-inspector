use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

use axum::{
    body::{Body, Bytes, to_bytes},
    http::{Request, header::CONTENT_ENCODING},
};
use serde_json::{Value, json};
use tower::ServiceExt;
use webhook_core::{
    delivery::DeliveryState,
    inspection::{EventDetails, InspectionStoreError, StoredPayload},
};

use super::*;

const EVENT_ID: &str = "00000000-0000-0000-0000-000000000001";
const ENDPOINT_ID: &str = "00000000-0000-0000-0000-000000000002";
const ENVIRONMENT_ID: &str = "00000000-0000-4000-8000-000000000003";
const ORGANIZATION_ID: &str = "00000000-0000-4000-8000-000000000007";
const PROJECT_ID: &str = "00000000-0000-4000-8000-000000000008";
const COMPRESSED_ID: &str = "00000000-0000-0000-0000-000000000003";
const EMPTY_ID: &str = "00000000-0000-0000-0000-000000000004";
const BINARY_ID: &str = "00000000-0000-0000-0000-000000000005";
const UNKNOWN_ID: &str = "00000000-0000-0000-0000-000000000006";
const INGEST_KEY: &str = "fixture-ingest-key";

#[derive(Clone, Default)]
struct TestStore(Arc<AtomicUsize>);

impl InspectionStore for TestStore {
    async fn rotate_endpoint_key(
        &self,
        _id: Uuid,
        _current_key: &str,
    ) -> Result<Option<WebhookEndpoint>, InspectionStoreError> {
        Ok(None)
    }

    async fn list_events(
        &self,
        filter: EventHistoryFilter,
        limit: i64,
    ) -> Result<Vec<EventSummary>, InspectionStoreError> {
        assert_eq!(limit, 51);
        self.0.fetch_add(1, Ordering::Relaxed);
        if let Some(environment_id) = filter.environment_id {
            assert_eq!(environment_id.to_string(), ENVIRONMENT_ID);
            assert_eq!(filter.organization_id.unwrap().to_string(), ORGANIZATION_ID);
            assert_eq!(filter.project_id.unwrap().to_string(), PROJECT_ID);
            assert_eq!(filter.endpoint_id.unwrap().to_string(), ENDPOINT_ID);
            assert_eq!(filter.received_from, Some(OffsetDateTime::UNIX_EPOCH));
            assert_eq!(filter.received_before.unwrap().unix_timestamp(), 86_400);
            return Ok((1..=51)
                .rev()
                .filter(|id| {
                    filter.before.is_none_or(|cursor| {
                        assert_eq!(cursor.received_at, OffsetDateTime::UNIX_EPOCH);
                        Uuid::from_u128(*id) < cursor.id
                    })
                })
                .take(limit as usize)
                .map(|id| summary(id, None))
                .collect());
        }
        Ok(vec![
            summary(4, None),
            summary(1, Some(DeliveryState::Sending)),
        ])
    }

    async fn read_event(&self, id: Uuid) -> Result<Option<EventDetails>, InspectionStoreError> {
        Ok((id.as_u128() == 1).then(|| EventDetails {
            summary: summary(1, Some(DeliveryState::Sending)),
            headers: vec![
                header("x-label", b"first"),
                header("x-label", &[255, 128]),
                header("authorization", b"fixture"),
                header("x-vendor-signature", &[240]),
                header("X-API-KEY", b"fixture"),
                header("cookie", b"fixture"),
                header("X-AuthToken", b"fixture"),
                header("x-webhook-secret", b"fixture"),
                header("x-shopify-hmac-sha256", b"fixture"),
            ],
        }))
    }

    async fn read_payload(&self, id: Uuid) -> Result<Option<StoredPayload>, InspectionStoreError> {
        let (body, headers): (&'static [u8], _) = match id.as_u128() {
            1 => (
                b"{\n  \"ok\": true\n}\n",
                vec![header("content-encoding", b"identity")],
            ),
            3 => (
                b"data",
                vec![
                    header("content-encoding", b"identity"),
                    header("content-encoding", b"gzip"),
                ],
            ),
            4 => (b"", Vec::new()),
            5 => (&[0, 1, 255], Vec::new()),
            _ => return Ok(None),
        };
        Ok(Some(StoredPayload {
            body: Bytes::from_static(body),
            headers,
        }))
    }

    async fn read_body(&self, id: Uuid) -> Result<Option<Bytes>, InspectionStoreError> {
        Ok(self.read_payload(id).await?.map(|payload| payload.body))
    }

    async fn list_endpoints(
        &self,
        _: Option<Uuid>,
        after: Option<Uuid>,
        limit: i64,
    ) -> Result<Vec<WebhookEndpoint>, InspectionStoreError> {
        assert_eq!(limit, 100);
        let endpoint = endpoint("Deploy");
        if after.is_some_and(|after| after >= endpoint.id) {
            Ok(Vec::new())
        } else {
            Ok(vec![endpoint])
        }
    }

    async fn create_endpoint(
        &self,
        name: &str,
        _: Option<Uuid>,
    ) -> Result<Option<WebhookEndpoint>, InspectionStoreError> {
        Ok(Some(endpoint(name)))
    }
}

fn summary(id: u128, delivery_state: Option<DeliveryState>) -> EventSummary {
    EventSummary {
        id: Uuid::from_u128(id),
        endpoint_id: Uuid::from_u128(2),
        method: "POST".into(),
        received_at: OffsetDateTime::UNIX_EPOCH,
        delivery_state,
    }
}

fn header(name: &str, value: &[u8]) -> CapturedHeader {
    CapturedHeader {
        name: name.to_owned(),
        value: value.to_vec(),
    }
}

fn endpoint(name: &str) -> WebhookEndpoint {
    WebhookEndpoint {
        id: Uuid::from_u128(2),
        name: name.to_owned(),
        ingest_key: INGEST_KEY.to_owned(),
        environment_id: ENVIRONMENT_ID.parse().unwrap(),
    }
}

fn routes(store: TestStore, token: Option<OperatorToken>) -> Router {
    protect(operator_routes(store), token)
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
            "events": [
                {
                    "id": EMPTY_ID,
                    "endpoint_id": ENDPOINT_ID,
                    "method": "POST",
                    "received_at": "1970-01-01T00:00:00Z",
                    "request_path": "/webhooks/[redacted]",
                    "delivery_state": "capture_only",
                },
                {
                    "id": EVENT_ID,
                    "endpoint_id": ENDPOINT_ID,
                    "method": "POST",
                    "received_at": "1970-01-01T00:00:00Z",
                    "request_path": "/webhooks/[redacted]",
                    "delivery_state": "sending",
                }
            ],
            "next_before": null
        })
    );
}

#[tokio::test]
async fn event_history_uses_a_cursor_to_page_across_identical_capture_times() {
    let path = format!(
        "/api/events?organization_id={ORGANIZATION_ID}&project_id={PROJECT_ID}&environment_id={ENVIRONMENT_ID}&endpoint_id={ENDPOINT_ID}&received_from=1970-01-01T00:00:00Z&received_before=1970-01-02T00:00:00Z"
    );
    let first = response_json(request("GET", path.clone(), String::new(), true).await).await;
    let events = first["events"].as_array().unwrap();
    assert_eq!(events.len(), 50);
    assert_eq!(events[0]["id"], Uuid::from_u128(51).to_string());
    assert_eq!(events[49]["id"], Uuid::from_u128(2).to_string());

    let cursor = first["next_before"].as_str().unwrap();
    let next = response_json(
        request(
            "GET",
            format!("{path}&before={cursor}"),
            String::new(),
            true,
        )
        .await,
    )
    .await;
    let events = next["events"].as_array().unwrap();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0]["id"], EVENT_ID);
    assert!(next["next_before"].is_null());
}

#[tokio::test]
async fn event_history_rejects_invalid_filters_and_cursors() {
    for query in [
        "organization_id=not-a-uuid",
        "project_id=not-a-uuid",
        "endpoint_id=not-a-uuid",
        "received_from=2026-12-02",
        "received_before=2026-12-02T25:00:00Z",
        "received_from=2026-12-03T00:00:00Z&received_before=2026-12-02T00:00:00Z",
        "received_from=2026-12-02T00:00:00Z&received_before=2026-12-02T00:00:00Z",
        "received_before=9999-12-31T23:59:59.999999999Z",
        "before=not-a-cursor",
        "before=",
    ] {
        let response = request("GET", format!("/api/events?{query}"), String::new(), true).await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{query}");
    }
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

async fn request(method: &str, uri: String, body: String, authenticate: bool) -> Response {
    let token = "a".repeat(64);
    let mut request = Request::builder().method(method).uri(uri);
    if authenticate {
        request = request.header(AUTHORIZATION, format!("Bearer {token}"));
    }
    if method == "POST" {
        request = request.header(CONTENT_TYPE, "application/json");
    }
    routes(TestStore::default(), OperatorToken::parse(&token))
        .oneshot(request.body(Body::from(body)).unwrap())
        .await
        .unwrap()
}

async fn response_json(response: Response) -> Value {
    assert_eq!(response.headers()[CACHE_CONTROL], "no-store");
    let body = to_bytes(response.into_body(), 65536).await.unwrap();
    serde_json::from_slice(&body).unwrap()
}

#[tokio::test]
async fn event_detail_preserves_repeated_and_opaque_headers_while_masking_secrets() {
    let response = request(
        "GET",
        format!("/api/events/{EVENT_ID}"),
        String::new(),
        true,
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response_json(response).await,
        json!({
            "id": EVENT_ID,
            "endpoint_id": ENDPOINT_ID,
            "method": "POST",
            "received_at": "1970-01-01T00:00:00Z",
            "request_path": "/webhooks/[redacted]",
            "delivery_state": "sending",
            "headers": [
                {"name": "x-label", "value": "first", "encoding": "text", "redacted": false},
                {"name": "x-label", "value": "/4A=", "encoding": "base64", "redacted": false},
                {"name": "authorization", "value": "[redacted]", "encoding": "text", "redacted": true},
                {"name": "x-vendor-signature", "value": "[redacted]", "encoding": "text", "redacted": true},
                {"name": "X-API-KEY", "value": "[redacted]", "encoding": "text", "redacted": true},
                {"name": "cookie", "value": "[redacted]", "encoding": "text", "redacted": true},
                {"name": "X-AuthToken", "value": "[redacted]", "encoding": "text", "redacted": true},
                {"name": "x-webhook-secret", "value": "[redacted]", "encoding": "text", "redacted": true},
                {"name": "x-shopify-hmac-sha256", "value": "[redacted]", "encoding": "text", "redacted": true}
            ]
        })
    );
}

#[tokio::test]
async fn payload_preview_distinguishes_text_binary_compressed_and_empty_bodies() {
    for (id, kind, preview, size) in [
        (EVENT_ID, "text", Some("{\n  \"ok\": true\n}\n"), 17),
        (COMPRESSED_ID, "binary", None, 4),
        (EMPTY_ID, "empty", None, 0),
        (BINARY_ID, "binary", None, 3),
    ] {
        let response = request(
            "GET",
            format!("/api/events/{id}/payload"),
            String::new(),
            true,
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response_json(response).await,
            json!({"kind": kind, "text": preview, "size_bytes": size})
        );
    }
}

#[tokio::test]
async fn raw_download_serves_original_bytes_as_an_attachment() {
    let response = request(
        "GET",
        format!("/api/events/{BINARY_ID}/body"),
        String::new(),
        true,
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[CACHE_CONTROL], "no-store");
    assert_eq!(response.headers()[CONTENT_TYPE], "application/octet-stream");
    assert_eq!(response.headers()[X_CONTENT_TYPE_OPTIONS], "nosniff");
    assert!(
        response.headers()[CONTENT_DISPOSITION]
            .to_str()
            .unwrap()
            .starts_with("attachment")
    );
    assert!(!response.headers().contains_key(CONTENT_ENCODING));
    let body = to_bytes(response.into_body(), 4096).await.unwrap();
    assert_eq!(body.as_ref(), [0, 1, 255]);
}

#[tokio::test]
async fn missing_events_return_not_found_across_inspection_routes() {
    for suffix in ["", "/payload", "/body"] {
        let response = request(
            "GET",
            format!("/api/events/{UNKNOWN_ID}{suffix}"),
            String::new(),
            true,
        )
        .await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert_eq!(response.headers()[CACHE_CONTROL], "no-store");
    }
}

#[tokio::test]
async fn endpoint_configuration_returns_the_operator_ingest_key() {
    let list = request("GET", "/api/endpoints".into(), String::new(), true).await;
    assert_eq!(list.status(), StatusCode::OK);
    let endpoint = json!({"id": ENDPOINT_ID, "name": "Deploy", "ingest_key": INGEST_KEY, "environment_id": ENVIRONMENT_ID});
    assert_eq!(response_json(list).await, json!({"endpoints": [&endpoint]}));

    let created = request(
        "POST",
        "/api/endpoints".into(),
        json!({"name": " Deploy "}).to_string(),
        true,
    )
    .await;
    assert_eq!(created.status(), StatusCode::CREATED);
    assert_eq!(response_json(created).await, endpoint);
}

#[tokio::test]
async fn endpoint_listing_accepts_the_last_endpoint_id_as_cursor() {
    let response = request(
        "GET",
        format!("/api/endpoints?after={ENDPOINT_ID}"),
        String::new(),
        true,
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response_json(response).await, json!({"endpoints": []}));
}

#[tokio::test]
async fn endpoint_creation_rejects_invalid_names_and_oversized_requests() {
    for name in [" ", "some\u{0000}name", &"a".repeat(101)] {
        let response = request(
            "POST",
            "/api/endpoints".into(),
            json!({"name": name}).to_string(),
            true,
        )
        .await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    }
    let response = request(
        "POST",
        "/api/endpoints".into(),
        json!({"name": "x".repeat(4096)}).to_string(),
        true,
    )
    .await;
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
}

#[tokio::test]
async fn additional_inspection_routes_require_operator_credentials() {
    for (method, uri) in [
        ("GET", format!("/api/events/{EVENT_ID}")),
        ("GET", format!("/api/events/{EVENT_ID}/payload")),
        ("GET", format!("/api/events/{EVENT_ID}/body")),
        ("GET", "/api/endpoints".into()),
        ("POST", "/api/endpoints".into()),
    ] {
        let response = request(method, uri, String::new(), false).await;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(response.headers()[WWW_AUTHENTICATE], "Bearer");
        assert_eq!(response.headers()[CACHE_CONTROL], "no-store");
    }
}
