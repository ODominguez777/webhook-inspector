use std::future::Future;

use uuid::Uuid;

use crate::inspection::normalize_name;

const PAGE_SIZE: usize = 100;

pub struct Environment {
    pub id: Uuid,
    pub name: String,
    pub project_id: Uuid,
    pub project_name: String,
    pub organization_id: Uuid,
    pub organization_name: String,
}

pub struct EnvironmentNames<'a> {
    pub organization: &'a str,
    pub project: &'a str,
    pub environment: &'a str,
}

pub struct EnvironmentPage {
    pub environments: Vec<Environment>,
    pub next_after: Option<Uuid>,
}

pub struct OrganizationStoreError;

pub enum OrganizationError {
    InvalidName,
    NotFound,
    Storage,
}

impl From<OrganizationStoreError> for OrganizationError {
    fn from(_: OrganizationStoreError) -> Self {
        Self::Storage
    }
}

pub trait OrganizationStore: Send + Sync {
    fn list_environments(
        &self,
        after: Option<Uuid>,
        limit: i64,
    ) -> impl Future<Output = Result<Vec<Environment>, OrganizationStoreError>> + Send;

    fn find_or_create_environment(
        &self,
        names: EnvironmentNames<'_>,
    ) -> impl Future<Output = Result<Option<Environment>, OrganizationStoreError>> + Send;

    fn assign_endpoint(
        &self,
        endpoint_id: Uuid,
        environment_id: Uuid,
    ) -> impl Future<Output = Result<bool, OrganizationStoreError>> + Send;
}

pub async fn environments(
    store: &impl OrganizationStore,
    after: Option<Uuid>,
) -> Result<EnvironmentPage, OrganizationError> {
    let mut environments = store
        .list_environments(after, (PAGE_SIZE + 1) as i64)
        .await?;
    let next_after = if environments.len() > PAGE_SIZE {
        environments.truncate(PAGE_SIZE);
        environments.last().map(|environment| environment.id)
    } else {
        None
    };
    Ok(EnvironmentPage {
        environments,
        next_after,
    })
}

pub async fn create_environment(
    store: &impl OrganizationStore,
    names: EnvironmentNames<'_>,
) -> Result<Environment, OrganizationError> {
    let names = EnvironmentNames {
        organization: normalize_name(names.organization).ok_or(OrganizationError::InvalidName)?,
        project: normalize_name(names.project).ok_or(OrganizationError::InvalidName)?,
        environment: normalize_name(names.environment).ok_or(OrganizationError::InvalidName)?,
    };
    store
        .find_or_create_environment(names)
        .await?
        .ok_or(OrganizationError::NotFound)
}

pub async fn move_endpoint(
    store: &impl OrganizationStore,
    endpoint_id: Uuid,
    environment_id: Uuid,
) -> Result<(), OrganizationError> {
    if store.assign_endpoint(endpoint_id, environment_id).await? {
        Ok(())
    } else {
        Err(OrganizationError::NotFound)
    }
}
