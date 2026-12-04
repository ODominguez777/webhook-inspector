use axum::{
    Extension, Json, Router,
    extract::{DefaultBodyLimit, Request, State, rejection::JsonRejection},
    http::StatusCode,
    middleware::Next,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;

use super::VerifiedIdentity;
use crate::inspection::json_status;

pub(super) fn mutations(pool: PgPool) -> Router {
    Router::new()
        .route("/api/session/register", post(register))
        .route("/api/session/revoke", post(revoke))
        .layer(DefaultBodyLimit::max(1024))
        .with_state(pool)
}

pub(super) fn epoch(pool: PgPool) -> Router {
    Router::new()
        .route("/api/session/registration-epoch", get(read_epoch))
        .with_state(pool)
}

#[derive(Serialize)]
struct RegistrationEpoch {
    epoch: i64,
}

async fn read_epoch(State(pool): State<PgPool>) -> Result<Json<RegistrationEpoch>, StatusCode> {
    let epoch = sqlx::query_scalar("SELECT webhook_inspector_registration_epoch()")
        .fetch_one(&pool)
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    Ok(Json(RegistrationEpoch { epoch }))
}

#[derive(Deserialize)]
struct Registration {
    epoch: i64,
}

async fn register(
    State(pool): State<PgPool>,
    Extension(identity): Extension<VerifiedIdentity>,
    body: Result<Json<Registration>, JsonRejection>,
) -> Result<StatusCode, StatusCode> {
    let Json(registration) = body.map_err(json_status)?;
    let registered: bool =
        sqlx::query_scalar("SELECT webhook_register_inspector_session($1, $2, $3, $4, $5)")
            .bind(identity.issuer)
            .bind(identity.subject)
            .bind(identity.session_id)
            .bind(registration.epoch)
            .bind(identity.verified_email.is_some())
            .fetch_one(&pool)
            .await
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    if !registered {
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn revoke(
    State(pool): State<PgPool>,
    Extension(identity): Extension<VerifiedIdentity>,
) -> Result<StatusCode, StatusCode> {
    sqlx::query("SELECT webhook_revoke_inspector_session($1, $2, $3)")
        .bind(identity.issuer)
        .bind(identity.subject)
        .bind(identity.session_id)
        .execute(&pool)
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn require_active(
    State(pool): State<PgPool>,
    Extension(identity): Extension<VerifiedIdentity>,
    request: Request,
    next: Next,
) -> Response {
    let active =
        sqlx::query_scalar::<_, bool>("SELECT webhook_inspector_session_active($1, $2, $3)")
            .bind(identity.issuer)
            .bind(identity.subject)
            .bind(identity.session_id)
            .fetch_one(&pool)
            .await;
    match active {
        Ok(true) => next.run(request).await,
        Ok(false) => StatusCode::UNAUTHORIZED.into_response(),
        Err(_) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}
