use std::time::Duration;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::StatusCode,
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use tokio::{sync::watch, time::sleep};
use uuid::Uuid;
use webhook_core::delivery::{
    DeliveryAttempt, DeliveryErrorKind, DeliverySender, DeliveryService, DeliveryStore,
    DeliveryStoreError, ForwardDestination, SetDestinationError,
};

const CONFIG_BODY_LIMIT: usize = 8 * 1024;
const POLL_INTERVAL: Duration = Duration::from_millis(250);
const STORE_BACKOFF: Duration = Duration::from_secs(1);

pub(crate) fn routes<S, T>(service: DeliveryService<S, T>) -> Router
where
    S: DeliveryStore + 'static,
    T: DeliverySender + 'static,
{
    Router::new()
        .route(
            "/api/endpoints/{id}/destination",
            get(get_destination::<S, T>).put(put_destination::<S, T>),
        )
        .route("/api/events/{id}/attempts", get(list_attempts::<S, T>))
        .route("/api/events/{id}/replay", post(replay::<S, T>))
        .layer(DefaultBodyLimit::max(CONFIG_BODY_LIMIT))
        .with_state(service)
}

pub(crate) async fn run_worker<S: DeliveryStore, T: DeliverySender>(
    service: DeliveryService<S, T>,
    mut shutdown: watch::Receiver<bool>,
) {
    while !*shutdown.borrow() && shutdown.has_changed().is_ok() {
        // Let an in-flight attempt record its outcome before exiting.
        let delay = match service.process_next().await {
            Ok(true) => continue,
            Ok(false) => POLL_INTERVAL,
            Err(_) => {
                eprintln!("Could not process pending webhook delivery");
                STORE_BACKOFF
            }
        };
        tokio::select! {
            _ = shutdown.changed() => {}
            _ = sleep(delay) => {}
        }
    }
}

#[derive(Deserialize, Serialize)]
struct Destination {
    url: String,
    enabled: bool,
}

impl From<ForwardDestination> for Destination {
    fn from(destination: ForwardDestination) -> Self {
        Self {
            url: destination.url,
            enabled: destination.enabled,
        }
    }
}

#[derive(Serialize)]
struct DestinationResponse {
    destination: Option<Destination>,
}

#[derive(Deserialize)]
struct ReplayRequest {
    replay_key: Uuid,
}

#[derive(Serialize)]
struct ReplayResponse {
    id: Uuid,
    state: &'static str,
}

#[derive(Serialize)]
struct AttemptList {
    attempts: Vec<AttemptResponse>,
    next_before: Option<Uuid>,
}

#[derive(Deserialize)]
struct AttemptQuery {
    before: Option<Uuid>,
}

#[derive(Serialize)]
struct AttemptResponse {
    id: Uuid,
    event_id: Uuid,
    trigger: &'static str,
    destination_url: String,
    state: &'static str,
    #[serde(with = "time::serde::rfc3339")]
    queued_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339::option")]
    started_at: Option<OffsetDateTime>,
    #[serde(with = "time::serde::rfc3339::option")]
    finished_at: Option<OffsetDateTime>,
    response_status: Option<u16>,
    error_kind: Option<&'static str>,
}

impl From<DeliveryAttempt> for AttemptResponse {
    fn from(attempt: DeliveryAttempt) -> Self {
        Self {
            id: attempt.id,
            event_id: attempt.event_id,
            trigger: attempt.trigger.as_str(),
            destination_url: attempt.destination_url,
            state: attempt.state.as_str(),
            queued_at: attempt.queued_at,
            started_at: attempt.started_at,
            finished_at: attempt.finished_at,
            response_status: attempt.response_status,
            error_kind: attempt.error_kind.map(DeliveryErrorKind::as_str),
        }
    }
}

async fn get_destination<S: DeliveryStore, T: DeliverySender>(
    State(service): State<DeliveryService<S, T>>,
    Path(endpoint_id): Path<Uuid>,
) -> Result<Json<DestinationResponse>, StatusCode> {
    let destination = service
        .destination(endpoint_id)
        .await
        .map_err(store_error)?
        .map(Destination::from);
    Ok(Json(DestinationResponse { destination }))
}

async fn put_destination<S: DeliveryStore, T: DeliverySender>(
    State(service): State<DeliveryService<S, T>>,
    Path(endpoint_id): Path<Uuid>,
    Json(Destination { url, enabled }): Json<Destination>,
) -> Result<Json<DestinationResponse>, StatusCode> {
    let destination = service
        .set_destination(endpoint_id, ForwardDestination { url, enabled })
        .await
        .map_err(|error| match error {
            SetDestinationError::Destination(DeliveryErrorKind::DnsResolution) => {
                StatusCode::SERVICE_UNAVAILABLE
            }
            SetDestinationError::Destination(_) => StatusCode::BAD_REQUEST,
            SetDestinationError::Store(error) => store_error(error),
        })?;
    Ok(Json(DestinationResponse {
        destination: Some(destination.into()),
    }))
}

async fn list_attempts<S: DeliveryStore, T: DeliverySender>(
    State(service): State<DeliveryService<S, T>>,
    Path(event_id): Path<Uuid>,
    Query(AttemptQuery { before }): Query<AttemptQuery>,
) -> Result<Json<AttemptList>, StatusCode> {
    let page = service
        .attempts(event_id, before)
        .await
        .map_err(store_error)?;
    Ok(Json(AttemptList {
        attempts: page
            .attempts
            .into_iter()
            .map(AttemptResponse::from)
            .collect(),
        next_before: page.next_before,
    }))
}

async fn replay<S: DeliveryStore, T: DeliverySender>(
    State(service): State<DeliveryService<S, T>>,
    Path(event_id): Path<Uuid>,
    Json(ReplayRequest { replay_key }): Json<ReplayRequest>,
) -> Result<(StatusCode, Json<ReplayResponse>), StatusCode> {
    let attempt = service
        .replay(event_id, replay_key)
        .await
        .map_err(store_error)?;
    Ok((
        StatusCode::ACCEPTED,
        Json(ReplayResponse {
            id: attempt.id,
            state: attempt.state.as_str(),
        }),
    ))
}

fn store_error(error: DeliveryStoreError) -> StatusCode {
    match error {
        DeliveryStoreError::NotFound => StatusCode::NOT_FOUND,
        DeliveryStoreError::NoEnabledDestination => StatusCode::CONFLICT,
        DeliveryStoreError::InvalidAttemptCursor => StatusCode::BAD_REQUEST,
        DeliveryStoreError::Unavailable => {
            eprintln!("Could not access webhook delivery data");
            StatusCode::INTERNAL_SERVER_ERROR
        }
    }
}
