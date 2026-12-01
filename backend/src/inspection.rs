use std::env::{self, VarError};

use axum::{
    Json, Router,
    extract::{Request, State},
    http::{
        HeaderMap, HeaderValue, StatusCode,
        header::{AUTHORIZATION, CACHE_CONTROL, WWW_AUTHENTICATE},
    },
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
};
use serde::Serialize;
use subtle::ConstantTimeEq;
use time::OffsetDateTime;
use uuid::Uuid;
use webhook_core::inspection::{EventSummary, InspectionStore, recent_events};

#[cfg(test)]
mod tests;

const INVALID_TOKEN: &str = "OPERATOR_API_TOKEN must contain 64 hexadecimal characters";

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

pub(crate) fn routes<S: InspectionStore + Clone + 'static>(
    store: S,
    token: Option<OperatorToken>,
) -> Router {
    let Some(token) = token else {
        return Router::new();
    };

    Router::new()
        .route("/api/events", get(list_events::<S>))
        .route_layer(middleware::from_fn_with_state(token, require_operator))
        .with_state(store)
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
            delivery_state: "capture_only",
        }
    }
}

async fn list_events<S: InspectionStore>(
    State(store): State<S>,
) -> Result<Json<EventList>, StatusCode> {
    let events = recent_events(&store).await.map_err(|_| {
        eprintln!("Could not read captured webhook events");
        StatusCode::INTERNAL_SERVER_ERROR
    })?;

    Ok(Json(EventList {
        events: events.into_iter().map(EventListItem::from).collect(),
    }))
}
