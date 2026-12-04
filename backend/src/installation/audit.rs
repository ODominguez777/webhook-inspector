use axum::{
    Extension, Json, Router,
    extract::{Path, State},
    http::{StatusCode, header},
    routing::get,
};
use serde::Serialize;
use time::OffsetDateTime;
use uuid::Uuid;
use webhook_core::{
    audit::{AuditEntry, AuditStore},
    installation::MemberAdministrator,
};
use webhook_infra::postgres::PostgresWebhookStore;

use super::{VerifiedIdentity, error_status};

pub(super) fn routes() -> Router<PostgresWebhookStore> {
    Router::new().route("/api/organizations/{organization}/audit", get(list))
}

#[derive(Serialize)]
struct Entry {
    id: Uuid,
    actor_id: Uuid,
    action: String,
    resource_id: Uuid,
    #[serde(with = "time::serde::rfc3339")]
    occurred_at: OffsetDateTime,
    previous_role: Option<String>,
    new_role: Option<String>,
    previous_environment_ids: Option<Vec<Uuid>>,
    new_environment_ids: Option<Vec<Uuid>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    recovery_reason: Option<String>,
}

impl From<AuditEntry> for Entry {
    fn from(entry: AuditEntry) -> Self {
        Self {
            id: entry.id,
            actor_id: entry.actor_id,
            action: entry.action,
            resource_id: entry.resource_id,
            occurred_at: entry.occurred_at,
            previous_role: entry.previous_role,
            new_role: entry.new_role,
            previous_environment_ids: entry.previous_environment_ids,
            new_environment_ids: entry.new_environment_ids,
            recovery_reason: entry.recovery_reason,
        }
    }
}

#[derive(Serialize)]
struct AuditLog {
    entries: Vec<Entry>,
}

async fn list(
    Path(organization_id): Path<Uuid>,
    State(store): State<PostgresWebhookStore>,
    Extension(identity): Extension<VerifiedIdentity>,
) -> Result<([(header::HeaderName, &'static str); 1], Json<AuditLog>), StatusCode> {
    if !identity.verified_totp {
        return Err(StatusCode::FORBIDDEN);
    }
    let entries = store
        .list_organization_audit(MemberAdministrator {
            issuer: &identity.issuer,
            subject: identity.subject,
            organization_id,
        })
        .await
        .map_err(error_status)?;
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(AuditLog {
            entries: entries.into_iter().map(Entry::from).collect(),
        }),
    ))
}
