use axum::{
    Extension, Json, Router,
    extract::{Path, State, rejection::JsonRejection},
    http::{StatusCode, header},
    routing::{get, post, put},
};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;
use webhook_core::installation::{InstallationStore, MemberAdministrator, RevokeAccess};
use webhook_infra::postgres::PostgresWebhookStore;

use super::{VerifiedIdentity, error_status, json_status};

pub(super) fn routes() -> Router<PostgresWebhookStore> {
    Router::new()
        .route("/api/organizations/{organization}/members", get(list))
        .route(
            "/api/organizations/{organization}/members/{target}",
            put(update_member),
        )
        .route(
            "/api/organizations/{organization}/invitations",
            post(invite),
        )
        .route(
            "/api/organizations/{organization}/members/{target}/revoke",
            post(revoke_member),
        )
        .route(
            "/api/organizations/{organization}/invitations/{target}/revoke",
            post(revoke_invitation),
        )
}

fn administrator(
    identity: &VerifiedIdentity,
    organization_id: Uuid,
) -> Result<MemberAdministrator<'_>, StatusCode> {
    if !identity.verified_totp {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(MemberAdministrator {
        issuer: &identity.issuer,
        subject: identity.subject,
        organization_id,
    })
}

#[derive(Serialize)]
struct Member {
    id: Uuid,
    email: Option<String>,
    role: String,
    environment_ids: Vec<Uuid>,
    #[serde(with = "time::serde::rfc3339::option")]
    expires_at: Option<OffsetDateTime>,
}

#[derive(Serialize)]
struct Members {
    current_member_id: Uuid,
    members: Vec<Member>,
    invitations: Vec<Member>,
}

async fn list(
    Path(organization_id): Path<Uuid>,
    State(store): State<PostgresWebhookStore>,
    Extension(identity): Extension<VerifiedIdentity>,
) -> Result<([(header::HeaderName, &'static str); 1], Json<Members>), StatusCode> {
    let mut members = Members {
        current_member_id: identity.subject,
        members: Vec::new(),
        invitations: Vec::new(),
    };
    for entry in store
        .list_members(administrator(&identity, organization_id)?)
        .await
        .map_err(error_status)?
    {
        let list = if entry.expires_at.is_some() {
            &mut members.invitations
        } else {
            &mut members.members
        };
        list.push(Member {
            id: entry.id,
            email: entry.email,
            role: entry.role,
            environment_ids: entry.environment_ids,
            expires_at: entry.expires_at,
        });
    }
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(members)))
}

#[derive(Deserialize)]
struct InviteMember {
    email: String,
    role: String,
    environment_ids: Vec<Uuid>,
}

#[derive(Serialize)]
struct Link {
    invitation_token: String,
}

async fn invite(
    Path(organization_id): Path<Uuid>,
    State(store): State<PostgresWebhookStore>,
    Extension(identity): Extension<VerifiedIdentity>,
    request: Result<Json<InviteMember>, JsonRejection>,
) -> Result<
    (
        StatusCode,
        [(header::HeaderName, &'static str); 1],
        Json<Link>,
    ),
    StatusCode,
> {
    let actor = administrator(&identity, organization_id)?;
    let Json(request) = request.map_err(json_status)?;
    let invitation_token = store
        .create_member_invitation(
            actor,
            &request.email,
            &request.role,
            &request.environment_ids,
        )
        .await
        .map_err(error_status)?;
    Ok((
        StatusCode::CREATED,
        [(header::CACHE_CONTROL, "no-store")],
        Json(Link { invitation_token }),
    ))
}

#[derive(Deserialize)]
struct UpdateMember {
    role: String,
    environment_ids: Vec<Uuid>,
}

async fn update_member(
    Path((organization_id, target)): Path<(Uuid, Uuid)>,
    State(store): State<PostgresWebhookStore>,
    Extension(identity): Extension<VerifiedIdentity>,
    request: Result<Json<UpdateMember>, JsonRejection>,
) -> Result<([(header::HeaderName, &'static str); 1], StatusCode), StatusCode> {
    let actor = administrator(&identity, organization_id)?;
    let Json(request) = request.map_err(json_status)?;
    store
        .update_member_permissions(actor, target, &request.role, &request.environment_ids)
        .await
        .map_err(error_status)?;
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        StatusCode::NO_CONTENT,
    ))
}

async fn revoke_member(
    Path((organization_id, target)): Path<(Uuid, Uuid)>,
    State(store): State<PostgresWebhookStore>,
    Extension(identity): Extension<VerifiedIdentity>,
) -> Result<StatusCode, StatusCode> {
    store
        .revoke_member_access(
            administrator(&identity, organization_id)?,
            RevokeAccess::Member(target),
        )
        .await
        .map_err(error_status)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn revoke_invitation(
    Path((organization_id, target)): Path<(Uuid, Uuid)>,
    State(store): State<PostgresWebhookStore>,
    Extension(identity): Extension<VerifiedIdentity>,
) -> Result<StatusCode, StatusCode> {
    store
        .revoke_member_access(
            administrator(&identity, organization_id)?,
            RevokeAccess::Invitation(target),
        )
        .await
        .map_err(error_status)?;
    Ok(StatusCode::NO_CONTENT)
}
