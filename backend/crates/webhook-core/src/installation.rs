use std::future::Future;

use uuid::Uuid;

use crate::inspection::normalize_name;

pub struct OrganizationInvitation {
    pub organization_id: Uuid,
    pub invitation_token: String,
}

pub struct OwnerOrganization {
    pub id: Uuid,
    pub name: String,
    pub has_administrator: bool,
    pub invitation_pending: bool,
    pub reissue_email: Option<String>,
}

pub struct MemberAdministrator<'a> {
    pub issuer: &'a str,
    pub subject: Uuid,
    pub organization_id: Uuid,
}

pub struct MemberAccess {
    pub id: Uuid,
    pub email: Option<String>,
    pub role: String,
    pub environment_ids: Vec<Uuid>,
    pub expires_at: Option<time::OffsetDateTime>,
}

pub enum RevokeAccess {
    Member(Uuid),
    Invitation(Uuid),
}

#[derive(Debug, PartialEq, Eq)]
pub enum InstallationError {
    Invalid,
    Forbidden,
    OrganizationExists,
    InvitationAlreadyAccepted,
    PendingInvitationExists,
    InvitationUnavailable,
    MemberUnavailable,
    Storage,
}

pub trait InstallationStore: Send + Sync {
    fn is_installation_owner(
        &self,
        issuer: &str,
        subject: Uuid,
    ) -> impl Future<Output = Result<bool, InstallationError>> + Send;

    fn list_owner_organizations(
        &self,
        issuer: &str,
        subject: Uuid,
    ) -> impl Future<Output = Result<Vec<OwnerOrganization>, InstallationError>> + Send;

    fn create_organization_invitation(
        &self,
        issuer: &str,
        subject: Uuid,
        name: &str,
        email: &str,
    ) -> impl Future<Output = Result<OrganizationInvitation, InstallationError>> + Send;

    fn reissue_initial_invitation(
        &self,
        issuer: &str,
        subject: Uuid,
        name: &str,
        email: &str,
    ) -> impl Future<Output = Result<OrganizationInvitation, InstallationError>> + Send;

    fn recover_organization(
        &self,
        issuer: &str,
        subject: Uuid,
        name: &str,
        email: &str,
        reason: &str,
    ) -> impl Future<Output = Result<OrganizationInvitation, InstallationError>> + Send;

    fn accept_organization_invitation(
        &self,
        issuer: &str,
        subject: Uuid,
        verified_email: &str,
        token: &str,
    ) -> impl Future<Output = Result<(), InstallationError>> + Send;

    fn list_members(
        &self,
        actor: MemberAdministrator<'_>,
    ) -> impl Future<Output = Result<Vec<MemberAccess>, InstallationError>> + Send;

    fn create_member_invitation(
        &self,
        actor: MemberAdministrator<'_>,
        email: &str,
        role: &str,
        environment_ids: &[Uuid],
    ) -> impl Future<Output = Result<String, InstallationError>> + Send;

    fn update_member_permissions(
        &self,
        actor: MemberAdministrator<'_>,
        target: Uuid,
        role: &str,
        environment_ids: &[Uuid],
    ) -> impl Future<Output = Result<(), InstallationError>> + Send;

    fn revoke_member_access(
        &self,
        actor: MemberAdministrator<'_>,
        target: RevokeAccess,
    ) -> impl Future<Output = Result<(), InstallationError>> + Send;
}

pub fn normalize_member_invitation(
    email: &str,
    role: &str,
    scopes: &[Uuid],
) -> Result<String, InstallationError> {
    validate_member_permissions(role, scopes)?;
    normalize_email(email).ok_or(InstallationError::Invalid)
}

pub fn validate_member_permissions(role: &str, scopes: &[Uuid]) -> Result<(), InstallationError> {
    let valid_scope = match role {
        "administrator" => scopes.is_empty(),
        "maintainer" | "developer" => (1..=50).contains(&scopes.len()),
        _ => false,
    };
    if !valid_scope {
        return Err(InstallationError::Invalid);
    }
    Ok(())
}

pub fn normalize_invitation<'a>(
    name: &'a str,
    email: &str,
) -> Result<(&'a str, String), InstallationError> {
    let name = normalize_name(name).ok_or(InstallationError::Invalid)?;
    let email = normalize_email(email).ok_or(InstallationError::Invalid)?;
    Ok((name, email))
}

pub fn normalize_recovery_invitation<'a>(
    name: &'a str,
    email: &str,
    reason: &str,
) -> Result<(&'a str, String), InstallationError> {
    if !matches!(
        reason,
        "administrator_departed" | "administrator_unavailable" | "administrator_access_lost"
    ) {
        return Err(InstallationError::Invalid);
    }
    normalize_invitation(name, email)
}

pub fn normalize_redemption(
    verified_email: &str,
    token: &str,
) -> Result<String, InstallationError> {
    if token.len() != 64
        || !token
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    {
        return Err(InstallationError::InvitationUnavailable);
    }
    normalize_email(verified_email).ok_or(InstallationError::InvitationUnavailable)
}

fn normalize_email(email: &str) -> Option<String> {
    let email = email.trim();
    let (local, domain) = email.split_once('@')?;
    if email.len() > 254
        || local.is_empty()
        || domain.is_empty()
        || domain.contains('@')
        || email
            .chars()
            .any(|character| character.is_whitespace() || character.is_control())
    {
        return None;
    }
    Some(email.to_ascii_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_member_roles_and_environment_count() {
        let scope = Uuid::from_u128(1);
        assert_eq!(validate_member_permissions("administrator", &[]), Ok(()));
        assert_eq!(validate_member_permissions("maintainer", &[scope]), Ok(()));
        assert_eq!(
            validate_member_permissions("developer", &[scope; 50]),
            Ok(())
        );
        for (role, scopes) in [
            ("administrator", &[scope][..]),
            ("developer", &[][..]),
            ("maintainer", &[scope; 51][..]),
            ("unknown", &[scope][..]),
        ] {
            assert_eq!(
                validate_member_permissions(role, scopes),
                Err(InstallationError::Invalid)
            );
        }
    }

    #[test]
    fn compares_invitation_and_verified_email_after_the_same_normalization() {
        let (name, issued_to) =
            normalize_invitation(" Demo ", " Admin+Test@EXAMPLE.TEST ").unwrap();
        let verified = normalize_redemption("admin+test@example.test", &"a".repeat(64)).unwrap();

        assert_eq!(name, "Demo");
        assert_eq!(issued_to, verified);
        assert_ne!(issued_to, "admin@example.test");
    }

    #[test]
    fn rejects_bad_email_and_noncanonical_invitation_tokens() {
        assert_eq!(
            normalize_invitation("Demo", "admin@@example.test"),
            Err(InstallationError::Invalid),
        );
        for token in ["", &"A".repeat(64), &"a".repeat(63)] {
            assert_eq!(
                normalize_redemption("admin@example.test", token),
                Err(InstallationError::InvitationUnavailable),
            );
        }
    }

    #[test]
    fn validates_recovery_reason_and_normalizes_the_representative() {
        assert_eq!(
            normalize_recovery_invitation(
                " Demo ",
                " Representative@EXAMPLE.TEST ",
                "administrator_departed",
            ),
            Ok(("Demo", "representative@example.test".into()))
        );
        assert_eq!(
            normalize_recovery_invitation("Demo", "representative@example.test", "free text"),
            Err(InstallationError::Invalid)
        );
    }
}
