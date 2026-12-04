use axum::{
    Extension, Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{StatusCode, header},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use webhook_core::installation::{InstallationError, InstallationStore, OrganizationInvitation};
use webhook_infra::postgres::PostgresWebhookStore;

use crate::{inspection::json_status, supabase::VerifiedIdentity};

mod audit;
mod members;

pub(crate) fn routes(store: PostgresWebhookStore) -> Router {
    Router::new()
        .route("/api/installation", get(status))
        .route("/api/installation/organizations", get(owner_organizations))
        .route(
            "/api/installation/reissue-initial-invitation",
            post(reissue),
        )
        .route("/api/installation/recover-organization", post(recover))
        .route("/api/organizations", post(create))
        .route("/api/invitations/accept", post(accept))
        .merge(members::routes())
        .merge(audit::routes())
        .layer(DefaultBodyLimit::max(4096))
        .with_state(store)
}

#[derive(Serialize)]
struct InstallationStatus {
    can_create_organization: bool,
    organizations: Vec<OrganizationSummary>,
}

#[derive(Serialize)]
struct OrganizationSummary {
    id: Uuid,
    name: String,
    can_manage_projects: bool,
}

#[derive(Serialize)]
struct OwnerOrganizationSummary {
    id: Uuid,
    name: String,
    has_administrator: bool,
    invitation_pending: bool,
    reissue_email: Option<String>,
}

async fn owner_organizations(
    State(store): State<PostgresWebhookStore>,
    Extension(identity): Extension<VerifiedIdentity>,
) -> Result<Json<Vec<OwnerOrganizationSummary>>, StatusCode> {
    if !identity.verified_totp
        || !store
            .is_installation_owner(&identity.issuer, identity.subject)
            .await
            .map_err(error_status)?
    {
        return Err(StatusCode::FORBIDDEN);
    }
    let organizations = store
        .list_owner_organizations(&identity.issuer, identity.subject)
        .await
        .map_err(error_status)?
        .into_iter()
        .map(|organization| OwnerOrganizationSummary {
            id: organization.id,
            name: organization.name,
            has_administrator: organization.has_administrator,
            invitation_pending: organization.invitation_pending,
            reissue_email: organization.reissue_email,
        })
        .collect();
    Ok(Json(organizations))
}

async fn status(
    State(store): State<PostgresWebhookStore>,
    Extension(identity): Extension<VerifiedIdentity>,
) -> Result<Json<InstallationStatus>, StatusCode> {
    let can_create_organization = identity.verified_totp
        && store
            .is_installation_owner(&identity.issuer, identity.subject)
            .await
            .map_err(error_status)?;
    let organizations = store
        .list_member_organizations(&identity.issuer, identity.subject, identity.verified_totp)
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
        .into_iter()
        .map(|(id, name, can_manage_projects)| OrganizationSummary {
            id,
            name,
            can_manage_projects,
        })
        .collect();
    Ok(Json(InstallationStatus {
        can_create_organization,
        organizations,
    }))
}

#[derive(Deserialize)]
struct CreateOrganization {
    name: String,
    email: String,
}

#[derive(Serialize)]
struct Invitation {
    organization_id: Uuid,
    invitation_token: String,
}

type InvitationResponse = (
    StatusCode,
    [(header::HeaderName, &'static str); 1],
    Json<Invitation>,
);

async fn create(
    State(store): State<PostgresWebhookStore>,
    Extension(identity): Extension<VerifiedIdentity>,
    request: Result<Json<CreateOrganization>, JsonRejection>,
) -> Result<InvitationResponse, StatusCode> {
    if !identity.verified_totp {
        return Err(StatusCode::FORBIDDEN);
    }
    let Json(request) = request.map_err(json_status)?;
    let invitation = store
        .create_organization_invitation(
            &identity.issuer,
            identity.subject,
            &request.name,
            &request.email,
        )
        .await
        .map_err(error_status)?;
    Ok(invitation_response(invitation))
}

async fn reissue(
    State(store): State<PostgresWebhookStore>,
    Extension(identity): Extension<VerifiedIdentity>,
    request: Result<Json<CreateOrganization>, JsonRejection>,
) -> Result<InvitationResponse, StatusCode> {
    if !identity.verified_totp {
        return Err(StatusCode::FORBIDDEN);
    }
    let Json(request) = request.map_err(json_status)?;
    let invitation = store
        .reissue_initial_invitation(
            &identity.issuer,
            identity.subject,
            &request.name,
            &request.email,
        )
        .await
        .map_err(error_status)?;
    Ok(invitation_response(invitation))
}

#[derive(Deserialize)]
struct RecoverOrganization {
    name: String,
    email: String,
    reason: String,
    representative_authorized: bool,
}

async fn recover(
    State(store): State<PostgresWebhookStore>,
    Extension(identity): Extension<VerifiedIdentity>,
    request: Result<Json<RecoverOrganization>, JsonRejection>,
) -> Result<InvitationResponse, StatusCode> {
    if !identity.verified_totp {
        return Err(StatusCode::FORBIDDEN);
    }
    let Json(request) = request.map_err(json_status)?;
    if !request.representative_authorized
        || identity
            .verified_email
            .as_deref()
            .is_some_and(|email| email.eq_ignore_ascii_case(request.email.trim()))
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    let invitation = store
        .recover_organization(
            &identity.issuer,
            identity.subject,
            &request.name,
            &request.email,
            &request.reason,
        )
        .await
        .map_err(error_status)?;
    Ok(invitation_response(invitation))
}

fn invitation_response(invitation: OrganizationInvitation) -> InvitationResponse {
    (
        StatusCode::CREATED,
        [(header::CACHE_CONTROL, "no-store")],
        Json(Invitation {
            organization_id: invitation.organization_id,
            invitation_token: invitation.invitation_token,
        }),
    )
}

#[derive(Deserialize)]
struct AcceptInvitation {
    token: String,
}

async fn accept(
    State(store): State<PostgresWebhookStore>,
    Extension(identity): Extension<VerifiedIdentity>,
    request: Result<Json<AcceptInvitation>, JsonRejection>,
) -> Result<StatusCode, StatusCode> {
    let Json(request) = request.map_err(json_status)?;
    let email = identity
        .verified_email
        .as_deref()
        .ok_or(StatusCode::NOT_FOUND)?;
    store
        .accept_organization_invitation(&identity.issuer, identity.subject, email, &request.token)
        .await
        .map_err(error_status)?;
    Ok(StatusCode::NO_CONTENT)
}

fn error_status(error: InstallationError) -> StatusCode {
    match error {
        InstallationError::Invalid => StatusCode::BAD_REQUEST,
        InstallationError::Forbidden => StatusCode::FORBIDDEN,
        InstallationError::OrganizationExists
        | InstallationError::InvitationAlreadyAccepted
        | InstallationError::PendingInvitationExists => StatusCode::CONFLICT,
        InstallationError::InvitationUnavailable | InstallationError::MemberUnavailable => {
            StatusCode::NOT_FOUND
        }
        InstallationError::Storage => StatusCode::SERVICE_UNAVAILABLE,
    }
}
