use std::env::{self, VarError};

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, Query, Request, State, rejection::JsonRejection},
    http::{
        HeaderMap, HeaderValue, StatusCode,
        header::{
            AUTHORIZATION, CACHE_CONTROL, CONTENT_DISPOSITION, CONTENT_TYPE, WWW_AUTHENTICATE,
            X_CONTENT_TYPE_OPTIONS,
        },
    },
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use serde::{Deserialize, Serialize};
use subtle::ConstantTimeEq;
use time::OffsetDateTime;
use uuid::Uuid;
use webhook_core::{
    capture::CapturedHeader,
    inspection::{
        EventCursor, EventHistoryFilter, EventSummary, InspectionError, InspectionStore,
        PayloadPreview, WebhookEndpoint, endpoints, event_details, event_history,
        is_sensitive_header, original_body, preview_payload, provision_endpoint,
    },
};

#[cfg(test)]
mod tests;

const INVALID_TOKEN: &str = "OPERATOR_API_TOKEN must contain 64 hexadecimal characters";
const MAX_PROVISION_REQUEST_BYTES: usize = 4096;

#[derive(Clone)]
pub(crate) struct OperatorToken([u8; 64]);

impl OperatorToken {
    pub(crate) fn from_env() -> Result<Option<Self>, Box<dyn std::error::Error>> {
        match env::var("OPERATOR_API_TOKEN") {
            Ok(value) => Self::parse(&value)
                .map(Some)
                .ok_or_else(|| INVALID_TOKEN.into()),
            Err(VarError::NotPresent) => Ok(None),
            Err(VarError::NotUnicode(_)) => Err(INVALID_TOKEN.into()),
        }
    }

    fn parse(value: &str) -> Option<Self> {
        let bytes: [u8; 64] = value.as_bytes().try_into().ok()?;
        bytes
            .iter()
            .all(u8::is_ascii_hexdigit)
            .then_some(Self(bytes))
    }

    fn authenticates(&self, headers: &HeaderMap) -> bool {
        let values = headers.get_all(AUTHORIZATION);
        let mut values = values.iter();
        let Some((scheme, token)) = values
            .next()
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.split_once(' '))
        else {
            return false;
        };

        values.next().is_none()
            && scheme.eq_ignore_ascii_case("Bearer")
            && bool::from(token.trim_start_matches(' ').as_bytes().ct_eq(&self.0))
    }
}

pub(crate) fn operator_routes<S: InspectionStore + Clone + 'static>(store: S) -> Router {
    Router::new()
        .route("/api/events", get(list_events::<S>))
        .route("/api/events/{id}", get(get_event::<S>))
        .route("/api/events/{id}/payload", get(get_payload::<S>))
        .route("/api/events/{id}/body", get(download_body::<S>))
        .route(
            "/api/endpoints/{id}/rotate-key",
            post(rotate_endpoint_key::<S>)
                .layer(DefaultBodyLimit::max(MAX_PROVISION_REQUEST_BYTES)),
        )
        .route(
            "/api/endpoints",
            get(list_endpoints::<S>).merge(
                post(create_endpoint::<S>)
                    .layer(DefaultBodyLimit::max(MAX_PROVISION_REQUEST_BYTES)),
            ),
        )
        .with_state(store)
}

pub(crate) fn protect(routes: Router, token: Option<OperatorToken>) -> Router {
    match token {
        Some(token) => routes.route_layer(middleware::from_fn_with_state(token, require_operator)),
        None => Router::new(),
    }
}

async fn require_operator(
    State(token): State<OperatorToken>,
    request: Request,
    next: Next,
) -> Response {
    let mut response = if token.authenticates(request.headers()) {
        next.run(request).await
    } else {
        (StatusCode::UNAUTHORIZED, [(WWW_AUTHENTICATE, "Bearer")]).into_response()
    };
    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

#[derive(Serialize)]
struct EventList {
    events: Vec<EventListItem>,
    next_before: Option<String>,
}

#[derive(Deserialize)]
struct EventFilter {
    organization_id: Option<Uuid>,
    project_id: Option<Uuid>,
    environment_id: Option<Uuid>,
    endpoint_id: Option<Uuid>,
    #[serde(default, with = "time::serde::rfc3339::option")]
    received_from: Option<OffsetDateTime>,
    #[serde(default, with = "time::serde::rfc3339::option")]
    received_before: Option<OffsetDateTime>,
    before: Option<String>,
}

fn encode_event_cursor(cursor: EventCursor) -> String {
    let mut bytes = [0; 32];
    bytes[..16].copy_from_slice(&cursor.received_at.unix_timestamp_nanos().to_be_bytes());
    bytes[16..].copy_from_slice(cursor.id.as_bytes());
    URL_SAFE_NO_PAD.encode(bytes)
}

fn decode_event_cursor(value: &str) -> Result<EventCursor, StatusCode> {
    let invalid = StatusCode::BAD_REQUEST;
    if value.len() != 43 {
        return Err(invalid);
    }
    let mut bytes = [0; 32];
    let size = URL_SAFE_NO_PAD
        .decode_slice(value, &mut bytes)
        .map_err(|_| invalid)?;
    if size != bytes.len() {
        return Err(invalid);
    }
    let (time, id) = bytes.split_at(16);
    let nanos = i128::from_be_bytes(time.try_into().map_err(|_| invalid)?);
    if nanos % 1_000 != 0 {
        return Err(invalid);
    }
    Ok(EventCursor {
        received_at: OffsetDateTime::from_unix_timestamp_nanos(nanos).map_err(|_| invalid)?,
        id: Uuid::from_slice(id).map_err(|_| invalid)?,
    })
}

#[derive(Serialize)]
struct EventListItem {
    id: Uuid,
    endpoint_id: Uuid,
    method: String,
    #[serde(with = "time::serde::rfc3339")]
    received_at: OffsetDateTime,
    request_path: &'static str,
    delivery_state: &'static str,
}

impl From<EventSummary> for EventListItem {
    fn from(event: EventSummary) -> Self {
        Self {
            id: event.id,
            endpoint_id: event.endpoint_id,
            method: event.method,
            received_at: event.received_at,
            request_path: "/webhooks/[redacted]",
            delivery_state: event
                .delivery_state
                .map_or("capture_only", |state| state.as_str()),
        }
    }
}

async fn list_events<S: InspectionStore>(
    State(store): State<S>,
    Query(filter): Query<EventFilter>,
) -> Result<Json<EventList>, StatusCode> {
    let page = event_history(
        &store,
        EventHistoryFilter {
            organization_id: filter.organization_id,
            project_id: filter.project_id,
            environment_id: filter.environment_id,
            endpoint_id: filter.endpoint_id,
            received_from: filter.received_from,
            received_before: filter.received_before,
            before: filter
                .before
                .as_deref()
                .map(decode_event_cursor)
                .transpose()?,
        },
    )
    .await
    .map_err(inspection_status)?;
    Ok(Json(EventList {
        events: page.events.into_iter().map(EventListItem::from).collect(),
        next_before: page.next_before.map(encode_event_cursor),
    }))
}

#[derive(Serialize)]
struct EventDetail {
    #[serde(flatten)]
    summary: EventListItem,
    headers: Vec<HeaderItem>,
}

#[derive(Serialize)]
struct HeaderItem {
    name: String,
    value: String,
    encoding: &'static str,
    redacted: bool,
}

impl From<CapturedHeader> for HeaderItem {
    fn from(header: CapturedHeader) -> Self {
        let redacted = is_sensitive_header(&header.name);
        let (value, encoding) = if redacted {
            ("[redacted]".to_owned(), "text")
        } else {
            match String::from_utf8(header.value) {
                Ok(value) => (value, "text"),
                Err(error) => (STANDARD.encode(error.as_bytes()), "base64"),
            }
        };
        Self {
            name: header.name,
            value,
            encoding,
            redacted,
        }
    }
}

async fn get_event<S: InspectionStore>(
    State(store): State<S>,
    Path(id): Path<Uuid>,
) -> Result<Json<EventDetail>, StatusCode> {
    let detail = event_details(&store, id).await.map_err(inspection_status)?;
    Ok(Json(EventDetail {
        summary: detail.summary.into(),
        headers: detail.headers.into_iter().map(HeaderItem::from).collect(),
    }))
}

#[derive(Serialize)]
struct Payload {
    kind: &'static str,
    text: Option<String>,
    size_bytes: usize,
}

async fn get_payload<S: InspectionStore>(
    State(store): State<S>,
    Path(id): Path<Uuid>,
) -> Result<Json<Payload>, StatusCode> {
    let preview = preview_payload(&store, id)
        .await
        .map_err(inspection_status)?;
    let (kind, size_bytes, text) = match preview {
        PayloadPreview::Text(text) => ("text", text.len(), Some(text)),
        PayloadPreview::Binary(size) => ("binary", size, None),
        PayloadPreview::Empty => ("empty", 0, None),
    };
    Ok(Json(Payload {
        kind,
        text,
        size_bytes,
    }))
}

async fn download_body<S: InspectionStore>(
    State(store): State<S>,
    Path(id): Path<Uuid>,
) -> Result<Response, StatusCode> {
    let body = original_body(&store, id).await.map_err(inspection_status)?;
    Ok((
        [
            (CONTENT_TYPE, "application/octet-stream"),
            (
                CONTENT_DISPOSITION,
                "attachment; filename=\"webhook-body.bin\"",
            ),
            (X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        body,
    )
        .into_response())
}

#[derive(Serialize)]
struct EndpointList {
    endpoints: Vec<EndpointItem>,
}

#[derive(Serialize)]
struct EndpointItem {
    id: Uuid,
    name: String,
    ingest_key: String,
    environment_id: Uuid,
}

impl From<WebhookEndpoint> for EndpointItem {
    fn from(endpoint: WebhookEndpoint) -> Self {
        Self {
            id: endpoint.id,
            name: endpoint.name,
            ingest_key: endpoint.ingest_key,
            environment_id: endpoint.environment_id,
        }
    }
}

#[derive(Deserialize)]
struct EndpointPage {
    environment_id: Option<Uuid>,
    after: Option<Uuid>,
}

async fn list_endpoints<S: InspectionStore>(
    State(store): State<S>,
    Query(page): Query<EndpointPage>,
) -> Result<Json<EndpointList>, StatusCode> {
    let endpoints = endpoints(&store, page.environment_id, page.after)
        .await
        .map_err(inspection_status)?;
    Ok(Json(EndpointList {
        endpoints: endpoints.into_iter().map(EndpointItem::from).collect(),
    }))
}

#[derive(Deserialize)]
struct EndpointRequest {
    name: String,
    environment_id: Option<Uuid>,
}

async fn create_endpoint<S: InspectionStore>(
    State(store): State<S>,
    body: Result<Json<EndpointRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<EndpointItem>), StatusCode> {
    let Json(request) = body.map_err(json_status)?;
    let endpoint = provision_endpoint(&store, &request.name, request.environment_id)
        .await
        .map_err(inspection_status)?;
    Ok((StatusCode::CREATED, Json(endpoint.into())))
}

#[derive(Deserialize)]
struct RotateKeyRequest {
    current_key: String,
}

async fn rotate_endpoint_key<S: InspectionStore>(
    State(store): State<S>,
    Path(id): Path<Uuid>,
    body: Result<Json<RotateKeyRequest>, JsonRejection>,
) -> Result<Json<EndpointItem>, StatusCode> {
    let Json(request) = body.map_err(json_status)?;
    if request.current_key.is_empty() || request.current_key.len() > 1024 {
        return Err(StatusCode::BAD_REQUEST);
    }
    let endpoint = store
        .rotate_endpoint_key(id, &request.current_key)
        .await
        .map_err(|error| inspection_status(error.into()))?
        .ok_or(StatusCode::NOT_FOUND)?;
    Ok(Json(endpoint.into()))
}

pub(crate) fn json_status(error: JsonRejection) -> StatusCode {
    match error.status() {
        StatusCode::UNPROCESSABLE_ENTITY => StatusCode::BAD_REQUEST,
        status => status,
    }
}

fn inspection_status(error: InspectionError) -> StatusCode {
    match error {
        InspectionError::NotFound => StatusCode::NOT_FOUND,
        InspectionError::InvalidEndpointName | InspectionError::InvalidEventRange => {
            StatusCode::BAD_REQUEST
        }
        InspectionError::Storage => {
            eprintln!("Webhook inspection storage operation failed");
            StatusCode::INTERNAL_SERVER_ERROR
        }
    }
}
