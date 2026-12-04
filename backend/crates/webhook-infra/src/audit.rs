use sqlx::{Row, postgres::PgRow};
use webhook_core::{
    audit::{AuditEntry, AuditStore},
    installation::{InstallationError, MemberAdministrator},
};

use crate::postgres::PostgresWebhookStore;

impl AuditStore for PostgresWebhookStore {
    async fn list_organization_audit(
        &self,
        actor: MemberAdministrator<'_>,
    ) -> Result<Vec<AuditEntry>, InstallationError> {
        sqlx::query(
            "SELECT id, actor_id, action, resource_id, occurred_at,
                    previous_role, new_role, previous_environment_ids, new_environment_ids,
                    recovery_reason
             FROM webhook_list_organization_audit($1, $2, $3)
             ORDER BY occurred_at DESC, id DESC",
        )
        .bind(actor.issuer)
        .bind(actor.subject)
        .bind(actor.organization_id)
        .try_map(|row: PgRow| {
            Ok(AuditEntry {
                id: row.try_get("id")?,
                actor_id: row.try_get("actor_id")?,
                action: row.try_get("action")?,
                resource_id: row.try_get("resource_id")?,
                occurred_at: row.try_get("occurred_at")?,
                previous_role: row.try_get("previous_role")?,
                new_role: row.try_get("new_role")?,
                previous_environment_ids: row.try_get("previous_environment_ids")?,
                new_environment_ids: row.try_get("new_environment_ids")?,
                recovery_reason: row.try_get("recovery_reason")?,
            })
        })
        .fetch_all(&self.pool)
        .await
        .map_err(|error| {
            if error
                .as_database_error()
                .and_then(|error| error.code())
                .as_deref()
                == Some("42501")
            {
                InstallationError::Forbidden
            } else {
                InstallationError::Storage
            }
        })
    }
}
