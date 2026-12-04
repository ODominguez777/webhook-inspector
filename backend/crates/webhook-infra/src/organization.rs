use uuid::Uuid;
use webhook_core::organization::{
    Environment, EnvironmentNames, OrganizationStore, OrganizationStoreError,
};

use crate::{access::actor, postgres::PostgresWebhookStore};

type EnvironmentRow = (Uuid, String, Uuid, String, Uuid, String);

impl PostgresWebhookStore {
    pub async fn list_member_organizations(
        &self,
        issuer: &str,
        subject: Uuid,
        verified_totp: bool,
    ) -> Result<Vec<(Uuid, String, bool)>, OrganizationStoreError> {
        sqlx::query_as(
            "SELECT organization.id, organization.name,
                    member.role = 'administrator' AND $3
             FROM webhook_organization_memberships AS member
             JOIN webhook_organizations AS organization ON organization.id = member.organization_id
             WHERE member.issuer = $1 AND member.subject = $2
               AND (member.role <> 'administrator' OR $3)
             ORDER BY organization.name, organization.id",
        )
        .bind(issuer)
        .bind(subject)
        .bind(verified_totp)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| OrganizationStoreError)
    }
}

impl OrganizationStore for PostgresWebhookStore {
    async fn list_environments(
        &self,
        after: Option<Uuid>,
        limit: i64,
    ) -> Result<Vec<Environment>, OrganizationStoreError> {
        let rows = sqlx::query_as::<_, EnvironmentRow>(
            "SELECT environment.id, environment.name, project.id, project.name,
                    organization.id, organization.name
             FROM webhook_environments AS environment
             JOIN webhook_projects AS project ON project.id = environment.project_id
             JOIN webhook_organizations AS organization ON organization.id = project.organization_id
             WHERE ($1::uuid IS NULL OR environment.id > $1)
               AND webhook_can_access_environment($3, environment.id, false)
             ORDER BY environment.id LIMIT $2",
        )
        .bind(after)
        .bind(limit)
        .bind(actor())
        .fetch_all(&self.pool)
        .await
        .map_err(|_| OrganizationStoreError)?;
        Ok(rows.into_iter().map(environment).collect())
    }

    async fn find_or_create_environment(
        &self,
        names: EnvironmentNames<'_>,
    ) -> Result<Option<Environment>, OrganizationStoreError> {
        // The upserts return the winning IDs even if another request just inserted them.
        let row = sqlx::query_as::<_, EnvironmentRow>(
            "WITH created_organization AS (
                 INSERT INTO webhook_organizations (name) SELECT $1 WHERE $4::jsonb IS NULL
                 ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
                 RETURNING id, name
             ), organization AS (
                 SELECT id, name FROM created_organization
                 UNION ALL
                 SELECT id, name FROM webhook_organizations
                 WHERE $4 IS NOT NULL AND name = $1 AND webhook_can_administer($4, id)
             ), project AS (
                 INSERT INTO webhook_projects (organization_id, name)
                 SELECT id, $2 FROM organization
                 ON CONFLICT (organization_id, name) DO UPDATE SET name = EXCLUDED.name
                 RETURNING id, name, organization_id
             ), environment AS (
                 INSERT INTO webhook_environments (project_id, name)
                 SELECT id, $3 FROM project
                 ON CONFLICT (project_id, name) DO UPDATE SET name = EXCLUDED.name
                 RETURNING id, name, project_id
             )
             SELECT environment.id, environment.name, project.id, project.name,
                    organization.id, organization.name
             FROM environment
             JOIN project ON project.id = environment.project_id
             JOIN organization ON organization.id = project.organization_id",
        )
        .bind(names.organization)
        .bind(names.project)
        .bind(names.environment)
        .bind(actor())
        .fetch_optional(&self.pool)
        .await
        .map_err(|_| OrganizationStoreError)?;
        Ok(row.map(environment))
    }

    async fn assign_endpoint(
        &self,
        endpoint_id: Uuid,
        environment_id: Uuid,
    ) -> Result<bool, OrganizationStoreError> {
        // Only the private operator can release a pending endpoint through assignment.
        let result = sqlx::query(
            "UPDATE webhook_endpoints AS endpoint
             SET environment_id = environment.id,
                 review_pending = endpoint.review_pending
                     AND environment.id = '00000000-0000-4000-8000-000000000003'
             FROM webhook_environments AS environment
             JOIN webhook_projects AS project ON project.id = environment.project_id
             WHERE endpoint.id = $1 AND environment.id = $2
               AND ($3::jsonb IS NULL OR (
                   NOT endpoint.review_pending
                   AND webhook_can_administer($3, project.organization_id)
                   AND EXISTS (
                       SELECT 1 FROM webhook_environments AS source
                       JOIN webhook_projects AS source_project ON source_project.id = source.project_id
                       WHERE source.id = endpoint.environment_id
                         AND source_project.organization_id = project.organization_id
                   )
               ))",
        )
        .bind(endpoint_id)
        .bind(environment_id)
        .bind(actor())
        .execute(&self.pool)
        .await
        .map_err(|_| OrganizationStoreError)?;
        Ok(result.rows_affected() == 1)
    }
}

fn environment(
    (id, name, project_id, project_name, organization_id, organization_name): EnvironmentRow,
) -> Environment {
    Environment {
        id,
        name,
        project_id,
        project_name,
        organization_id,
        organization_name,
    }
}
