use std::future::Future;

use bytes::Bytes;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::{capture::CapturedHeader, delivery::DeliveryState};

const EVENT_PAGE_LIMIT: usize = 50;
const ENDPOINT_PAGE_LIMIT: i64 = 100;
const MAX_NAME_CHARS: usize = 100;

pub struct EventSummary {
    pub id: Uuid,
    pub endpoint_id: Uuid,
    pub method: String,
    pub received_at: OffsetDateTime,
    pub delivery_state: Option<DeliveryState>,
}

#[derive(Clone, Copy)]
pub struct EventCursor {
    pub received_at: OffsetDateTime,
    pub id: Uuid,
}

pub struct EventHistoryFilter {
    pub organization_id: Option<Uuid>,
    pub project_id: Option<Uuid>,
    pub environment_id: Option<Uuid>,
    pub endpoint_id: Option<Uuid>,
    pub received_from: Option<OffsetDateTime>,
    pub received_before: Option<OffsetDateTime>,
    pub before: Option<EventCursor>,
}

pub struct EventHistoryPage {
    pub events: Vec<EventSummary>,
    pub next_before: Option<EventCursor>,
}

pub struct EventDetails {
    pub summary: EventSummary,
    pub headers: Vec<CapturedHeader>,
}

pub struct StoredPayload {
    pub body: Bytes,
    pub headers: Vec<CapturedHeader>,
}

pub enum PayloadPreview {
    Text(String),
    Binary(usize),
    Empty,
}

pub struct WebhookEndpoint {
    pub id: Uuid,
    pub name: String,
    pub ingest_key: String,
    pub environment_id: Uuid,
}

pub struct InspectionStoreError;

pub enum InspectionError {
    NotFound,
    InvalidEndpointName,
    InvalidEventRange,
    Storage,
}

impl From<InspectionStoreError> for InspectionError {
    fn from(_: InspectionStoreError) -> Self {
        Self::Storage
    }
}

pub trait InspectionStore: Send + Sync {
    fn list_events(
        &self,
        filter: EventHistoryFilter,
        limit: i64,
    ) -> impl Future<Output = Result<Vec<EventSummary>, InspectionStoreError>> + Send;

    fn read_event(
        &self,
        id: Uuid,
    ) -> impl Future<Output = Result<Option<EventDetails>, InspectionStoreError>> + Send;

    fn read_payload(
        &self,
        id: Uuid,
    ) -> impl Future<Output = Result<Option<StoredPayload>, InspectionStoreError>> + Send;

    fn read_body(
        &self,
        id: Uuid,
    ) -> impl Future<Output = Result<Option<Bytes>, InspectionStoreError>> + Send;

    fn list_endpoints(
        &self,
        environment_id: Option<Uuid>,
        after: Option<Uuid>,
        limit: i64,
    ) -> impl Future<Output = Result<Vec<WebhookEndpoint>, InspectionStoreError>> + Send;

    fn create_endpoint(
        &self,
        name: &str,
        environment_id: Option<Uuid>,
    ) -> impl Future<Output = Result<Option<WebhookEndpoint>, InspectionStoreError>> + Send;

    fn rotate_endpoint_key(
        &self,
        id: Uuid,
        current_key: &str,
    ) -> impl Future<Output = Result<Option<WebhookEndpoint>, InspectionStoreError>> + Send;
}

pub async fn event_history(
    store: &impl InspectionStore,
    mut filter: EventHistoryFilter,
) -> Result<EventHistoryPage, InspectionError> {
    if let (Some(from), Some(before)) = (filter.received_from, filter.received_before)
        && from >= before
    {
        return Err(InspectionError::InvalidEventRange);
    }

    filter.received_from = filter.received_from.map(event_time_bound).transpose()?;
    filter.received_before = filter.received_before.map(event_time_bound).transpose()?;
    let mut events = store
        .list_events(filter, EVENT_PAGE_LIMIT as i64 + 1)
        .await?;
    let next_before = if events.len() > EVENT_PAGE_LIMIT {
        events.truncate(EVENT_PAGE_LIMIT);
        events.last().map(|event| EventCursor {
            received_at: event.received_at,
            id: event.id,
        })
    } else {
        None
    };

    Ok(EventHistoryPage {
        events,
        next_before,
    })
}

fn event_time_bound(value: OffsetDateTime) -> Result<OffsetDateTime, InspectionError> {
    // Captured timestamps have microsecond precision. For both >= and <, round a finer bound upward.
    let nanos = value.unix_timestamp_nanos();
    OffsetDateTime::from_unix_timestamp_nanos(nanos + (-nanos).rem_euclid(1_000))
        .map_err(|_| InspectionError::InvalidEventRange)
}

pub async fn event_details(
    store: &impl InspectionStore,
    id: Uuid,
) -> Result<EventDetails, InspectionError> {
    store.read_event(id).await?.ok_or(InspectionError::NotFound)
}

pub async fn preview_payload(
    store: &impl InspectionStore,
    id: Uuid,
) -> Result<PayloadPreview, InspectionError> {
    let payload = store
        .read_payload(id)
        .await?
        .ok_or(InspectionError::NotFound)?;
    if payload.body.is_empty() {
        return Ok(PayloadPreview::Empty);
    }
    if !payload.headers.iter().any(has_content_encoding)
        && let Ok(text) = std::str::from_utf8(&payload.body)
        && text
            .chars()
            .all(|character| !character.is_control() || matches!(character, '\r' | '\n' | '\t'))
    {
        return Ok(PayloadPreview::Text(text.to_owned()));
    }
    Ok(PayloadPreview::Binary(payload.body.len()))
}

fn has_content_encoding(header: &CapturedHeader) -> bool {
    header.name.eq_ignore_ascii_case("content-encoding")
        && !std::str::from_utf8(&header.value).is_ok_and(|value| {
            value
                .split(',')
                .all(|encoding| encoding.trim().eq_ignore_ascii_case("identity"))
        })
}

pub async fn original_body(
    store: &impl InspectionStore,
    id: Uuid,
) -> Result<Bytes, InspectionError> {
    store.read_body(id).await?.ok_or(InspectionError::NotFound)
}

pub async fn endpoints(
    store: &impl InspectionStore,
    environment_id: Option<Uuid>,
    after: Option<Uuid>,
) -> Result<Vec<WebhookEndpoint>, InspectionError> {
    Ok(store
        .list_endpoints(environment_id, after, ENDPOINT_PAGE_LIMIT)
        .await?)
}

pub async fn provision_endpoint(
    store: &impl InspectionStore,
    name: &str,
    environment_id: Option<Uuid>,
) -> Result<WebhookEndpoint, InspectionError> {
    let name = normalize_name(name).ok_or(InspectionError::InvalidEndpointName)?;
    store
        .create_endpoint(name, environment_id)
        .await?
        .ok_or(InspectionError::NotFound)
}

pub(crate) fn normalize_name(name: &str) -> Option<&str> {
    let name = name.trim();
    (!name.is_empty()
        && name.chars().count() <= MAX_NAME_CHARS
        && !name.chars().any(char::is_control))
    .then_some(name)
}

pub fn is_sensitive_header(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    [
        "authorization",
        "authentication",
        "cookie",
        "credential",
        "hmac",
        "token",
        "secret",
        "password",
        "signature",
        "key",
    ]
    .iter()
    .any(|part| name.contains(part))
        || name
            .split(|character: char| !character.is_ascii_alphanumeric())
            .any(|part| matches!(part, "auth" | "jwt" | "session" | "sig"))
}
