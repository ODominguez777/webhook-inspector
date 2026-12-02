use axum::{
    Json, Router,
    extract::{Path, Query, State, rejection::JsonRejection},
    http::StatusCode,
    routing::{get, put},
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use webhook_core::organization::{
    Environment, EnvironmentNames, OrganizationError, OrganizationStore, create_environment,
    environments, move_endpoint,
};

use crate::inspection::json_status;

pub(crate) fn routes<S: OrganizationStore + Clone + 'static>(store: S) -> Router {
    Router::new()
        .route(
            "/api/environments",
            get(list_environments::<S>).post(save_environment::<S>),
        )
        .route(
            "/api/endpoints/{id}/environment",
            put(assign_environment::<S>),
        )
        .with_state(store)
}

#[derive(Deserialize)]
struct Cursor {
    after: Option<Uuid>,
}

#[derive(Serialize)]
struct EnvironmentList {
    environments: Vec<EnvironmentItem>,
    next_after: Option<Uuid>,
}

#[derive(Serialize)]
struct EnvironmentItem {
    id: Uuid,
    name: String,
    project_id: Uuid,
    project_name: String,
    organization_id: Uuid,
    organization_name: String,
}

impl From<Environment> for EnvironmentItem {
    fn from(environment: Environment) -> Self {
        Self {
            id: environment.id,
            name: environment.name,
            project_id: environment.project_id,
            project_name: environment.project_name,
            organization_id: environment.organization_id,
            organization_name: environment.organization_name,
        }
    }
}

async fn list_environments<S: OrganizationStore>(
    State(store): State<S>,
    Query(cursor): Query<Cursor>,
) -> Result<Json<EnvironmentList>, StatusCode> {
    let page = environments(&store, cursor.after)
        .await
        .map_err(organization_status)?;
    Ok(Json(EnvironmentList {
        environments: page
            .environments
            .into_iter()
            .map(EnvironmentItem::from)
            .collect(),
        next_after: page.next_after,
    }))
}

#[derive(Deserialize)]
struct EnvironmentRequest {
    organization_name: String,
    project_name: String,
    name: String,
}

async fn save_environment<S: OrganizationStore>(
    State(store): State<S>,
    request: Result<Json<EnvironmentRequest>, JsonRejection>,
) -> Result<Json<EnvironmentItem>, StatusCode> {
    let Json(request) = request.map_err(json_status)?;
    let environment = create_environment(
        &store,
        EnvironmentNames {
            organization: &request.organization_name,
            project: &request.project_name,
            environment: &request.name,
        },
    )
    .await
    .map_err(organization_status)?;
    Ok(Json(environment.into()))
}

#[derive(Deserialize)]
struct Assignment {
    environment_id: Uuid,
}

async fn assign_environment<S: OrganizationStore>(
    State(store): State<S>,
    Path(endpoint_id): Path<Uuid>,
    request: Result<Json<Assignment>, JsonRejection>,
) -> Result<StatusCode, StatusCode> {
    let Json(request) = request.map_err(json_status)?;
    move_endpoint(&store, endpoint_id, request.environment_id)
        .await
        .map_err(organization_status)?;
    Ok(StatusCode::NO_CONTENT)
}

fn organization_status(error: OrganizationError) -> StatusCode {
    match error {
        OrganizationError::InvalidName => StatusCode::BAD_REQUEST,
        OrganizationError::NotFound => StatusCode::NOT_FOUND,
        OrganizationError::Storage => {
            eprintln!("Webhook endpoint organization storage operation failed");
            StatusCode::INTERNAL_SERVER_ERROR
        }
    }
}
