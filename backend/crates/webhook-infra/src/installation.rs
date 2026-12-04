use uuid::Uuid;
use webhook_core::installation::{
    InstallationError, InstallationStore, MemberAccess, MemberAdministrator,
    OrganizationInvitation, OwnerOrganization, RevokeAccess, normalize_invitation,
    normalize_member_invitation, normalize_recovery_invitation, normalize_redemption,
    validate_member_permissions,
};

use crate::postgres::PostgresWebhookStore;

impl InstallationStore for PostgresWebhookStore {
    async fn is_installation_owner(
        &self,
        issuer: &str,
        subject: Uuid,
    ) -> Result<bool, InstallationError> {
        sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM webhook_installation_owners
                            WHERE issuer = $1 AND subject = $2)",
        )
        .bind(issuer)
        .bind(subject)
        .fetch_one(&self.pool)
        .await
        .map_err(|_| InstallationError::Storage)
    }

    async fn list_owner_organizations(
        &self,
        issuer: &str,
        subject: Uuid,
    ) -> Result<Vec<OwnerOrganization>, InstallationError> {
        let rows = sqlx::query_as::<_, (Uuid, String, bool, bool, Option<String>)>(
            "SELECT id, name, has_administrator, invitation_pending, reissue_email
             FROM webhook_owner_organization_overview($1, $2)",
        )
        .bind(issuer)
        .bind(subject)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| InstallationError::Storage)?;
        Ok(rows
            .into_iter()
            .map(
                |(id, name, has_administrator, invitation_pending, reissue_email)| {
                    OwnerOrganization {
                        id,
                        name,
                        has_administrator,
                        invitation_pending,
                        reissue_email,
                    }
                },
            )
            .collect())
    }

    async fn create_organization_invitation(
        &self,
        issuer: &str,
        subject: Uuid,
        name: &str,
        email: &str,
    ) -> Result<OrganizationInvitation, InstallationError> {
        issue_initial_invitation(
            &self.pool,
            "SELECT status, organization_id, invitation_token
             FROM webhook_create_organization_invitation($1, $2, $3, $4)",
            issuer,
            subject,
            name,
            email,
        )
        .await
    }

    async fn reissue_initial_invitation(
        &self,
        issuer: &str,
        subject: Uuid,
        name: &str,
        email: &str,
    ) -> Result<OrganizationInvitation, InstallationError> {
        issue_initial_invitation(
            &self.pool,
            "SELECT status, organization_id, invitation_token
             FROM webhook_reissue_initial_invitation($1, $2, $3, $4)",
            issuer,
            subject,
            name,
            email,
        )
        .await
    }

    async fn accept_organization_invitation(
        &self,
        issuer: &str,
        subject: Uuid,
        verified_email: &str,
        token: &str,
    ) -> Result<(), InstallationError> {
        let email = normalize_redemption(verified_email, token)?;
        let result: String =
            sqlx::query_scalar("SELECT webhook_accept_member_invitation($1, $2, $3, $4)")
                .bind(issuer)
                .bind(subject)
                .bind(&email)
                .bind(token)
                .fetch_one(&self.pool)
                .await
                .map_err(|_| InstallationError::Storage)?;
        match result.as_str() {
            "created" => return Ok(()),
            "accepted" => return Err(InstallationError::InvitationAlreadyAccepted),
            "unavailable" => return Err(InstallationError::InvitationUnavailable),
            "missing" => {}
            _ => return Err(InstallationError::Storage),
        }

        let accepted: bool =
            sqlx::query_scalar("SELECT webhook_accept_organization_invitation($1, $2, $3, $4)")
                .bind(issuer)
                .bind(subject)
                .bind(&email)
                .bind(token)
                .fetch_one(&self.pool)
                .await
                .map_err(|_| InstallationError::Storage)?;
        if accepted {
            return Ok(());
        }

        let can_resume: bool =
            sqlx::query_scalar("SELECT webhook_can_resume_organization_invitation($1, $2, $3, $4)")
                .bind(issuer)
                .bind(subject)
                .bind(&email)
                .bind(token)
                .fetch_one(&self.pool)
                .await
                .map_err(|_| InstallationError::Storage)?;
        if can_resume {
            return Err(InstallationError::InvitationAlreadyAccepted);
        }

        let activated: bool = sqlx::query_scalar(
            "SELECT CASE WHEN webhook_accept_owner_bootstrap($1, $2, $3, $4) THEN true
                         ELSE webhook_accept_organization_recovery($1, $2, $3, $4) END",
        )
        .bind(issuer)
        .bind(subject)
        .bind(email)
        .bind(token)
        .fetch_one(&self.pool)
        .await
        .map_err(|_| InstallationError::Storage)?;
        if activated {
            Ok(())
        } else {
            Err(InstallationError::InvitationUnavailable)
        }
    }

    async fn recover_organization(
        &self,
        issuer: &str,
        subject: Uuid,
        name: &str,
        email: &str,
        reason: &str,
    ) -> Result<OrganizationInvitation, InstallationError> {
        let (name, email) = normalize_recovery_invitation(name, email, reason)?;
        let row = sqlx::query_as(
            "SELECT status, organization_id, invitation_token
             FROM webhook_create_organization_recovery($1, $2, $3, $4, $5)",
        )
        .bind(issuer)
        .bind(subject)
        .bind(name)
        .bind(email)
        .bind(reason)
        .fetch_one(&self.pool)
        .await
        .map_err(|_| InstallationError::Storage)?;
        read_organization_invitation(row)
    }

    async fn list_members(
        &self,
        actor: MemberAdministrator<'_>,
    ) -> Result<Vec<MemberAccess>, InstallationError> {
        let rows: Vec<_> = sqlx::query_as::<
            _,
            (
                Uuid,
                Option<String>,
                String,
                Vec<Uuid>,
                Option<time::OffsetDateTime>,
            ),
        >(
            "SELECT id, email, role, environment_ids, expires_at
            FROM webhook_list_organization_members($1, $2, $3)",
        )
        .bind(actor.issuer)
        .bind(actor.subject)
        .bind(actor.organization_id)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| InstallationError::Storage)?;
        // An authorized actor is always included in the result.
        if rows.is_empty() {
            return Err(InstallationError::Forbidden);
        }
        Ok(rows
            .into_iter()
            .map(
                |(id, email, role, environment_ids, expires_at)| MemberAccess {
                    id,
                    email,
                    role,
                    environment_ids,
                    expires_at,
                },
            )
            .collect())
    }

    async fn create_member_invitation(
        &self,
        actor: MemberAdministrator<'_>,
        email: &str,
        role: &str,
        environment_ids: &[Uuid],
    ) -> Result<String, InstallationError> {
        let email = normalize_member_invitation(email, role, environment_ids)?;
        let (status, token): (String, Option<String>) = sqlx::query_as(
            "SELECT status, invitation_token
                            FROM webhook_create_member_invitation($1, $2, $3, $4, $5, $6)",
        )
        .bind(actor.issuer)
        .bind(actor.subject)
        .bind(actor.organization_id)
        .bind(email)
        .bind(role)
        .bind(environment_ids)
        .fetch_one(&self.pool)
        .await
        .map_err(|_| InstallationError::Storage)?;
        match (status.as_str(), token) {
            ("created", Some(token)) => Ok(token),
            ("forbidden", _) => Err(InstallationError::Forbidden),
            ("invalid", _) => Err(InstallationError::Invalid),
            ("conflict", _) => Err(InstallationError::PendingInvitationExists),
            _ => Err(InstallationError::Storage),
        }
    }

    async fn update_member_permissions(
        &self,
        actor: MemberAdministrator<'_>,
        target: Uuid,
        role: &str,
        environment_ids: &[Uuid],
    ) -> Result<(), InstallationError> {
        validate_member_permissions(role, environment_ids)?;
        let status: String =
            sqlx::query_scalar("SELECT webhook_update_member_permissions($1, $2, $3, $4, $5, $6)")
                .bind(actor.issuer)
                .bind(actor.subject)
                .bind(actor.organization_id)
                .bind(target)
                .bind(role)
                .bind(environment_ids)
                .fetch_one(&self.pool)
                .await
                .map_err(|_| InstallationError::Storage)?;
        match status.as_str() {
            "updated" => Ok(()),
            "invalid" => Err(InstallationError::Invalid),
            "forbidden" => Err(InstallationError::Forbidden),
            "unavailable" => Err(InstallationError::MemberUnavailable),
            _ => Err(InstallationError::Storage),
        }
    }

    async fn revoke_member_access(
        &self,
        actor: MemberAdministrator<'_>,
        target: RevokeAccess,
    ) -> Result<(), InstallationError> {
        let (target, is_invitation) = match target {
            RevokeAccess::Member(id) => (id, false),
            RevokeAccess::Invitation(id) => (id, true),
        };
        let status: String =
            sqlx::query_scalar("SELECT webhook_revoke_member_access($1, $2, $3, $4, $5)")
                .bind(actor.issuer)
                .bind(actor.subject)
                .bind(actor.organization_id)
                .bind(target)
                .bind(is_invitation)
                .fetch_one(&self.pool)
                .await
                .map_err(|_| InstallationError::Storage)?;
        match status.as_str() {
            "revoked" => Ok(()),
            "forbidden" => Err(InstallationError::Forbidden),
            "unavailable" => Err(InstallationError::InvitationUnavailable),
            _ => Err(InstallationError::Storage),
        }
    }
}

async fn issue_initial_invitation(
    pool: &sqlx::PgPool,
    query: &'static str,
    issuer: &str,
    subject: Uuid,
    name: &str,
    email: &str,
) -> Result<OrganizationInvitation, InstallationError> {
    let (name, email) = normalize_invitation(name, email)?;
    let row = sqlx::query_as(query)
        .bind(issuer)
        .bind(subject)
        .bind(name)
        .bind(email)
        .fetch_one(pool)
        .await
        .map_err(|_| InstallationError::Storage)?;
    read_organization_invitation(row)
}

fn read_organization_invitation(
    (status, organization_id, invitation_token): (String, Option<Uuid>, Option<String>),
) -> Result<OrganizationInvitation, InstallationError> {
    match (status.as_str(), organization_id, invitation_token) {
        ("created", Some(organization_id), Some(invitation_token)) => Ok(OrganizationInvitation {
            organization_id,
            invitation_token,
        }),
        ("forbidden", _, _) => Err(InstallationError::Forbidden),
        ("invalid", _, _) => Err(InstallationError::Invalid),
        ("organization_exists", _, _) => Err(InstallationError::OrganizationExists),
        ("unavailable", _, _) => Err(InstallationError::InvitationUnavailable),
        _ => Err(InstallationError::Storage),
    }
}
