use std::future::Future;

use time::OffsetDateTime;
use uuid::Uuid;

use crate::installation::{InstallationError, MemberAdministrator};

pub struct AuditEntry {
    pub id: Uuid,
    pub actor_id: Uuid,
    pub action: String,
    pub resource_id: Uuid,
    pub occurred_at: OffsetDateTime,
    pub previous_role: Option<String>,
    pub new_role: Option<String>,
    pub previous_environment_ids: Option<Vec<Uuid>>,
    pub new_environment_ids: Option<Vec<Uuid>>,
    pub recovery_reason: Option<String>,
}

pub trait AuditStore: Send + Sync {
    fn list_organization_audit(
        &self,
        actor: MemberAdministrator<'_>,
    ) -> impl Future<Output = Result<Vec<AuditEntry>, InstallationError>> + Send;
}
