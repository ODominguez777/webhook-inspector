use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::json;
use sqlx::{PgPool, types::Json};

use webhook_core::capture::{CaptureStore, CapturedRequest, StoreError};
use webhook_core::inspection::{EventSummary, InspectionError, InspectionStore};

#[derive(Clone)]
pub struct PostgresWebhookStore {
    pool: PgPool,
}

impl PostgresWebhookStore {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

impl CaptureStore for PostgresWebhookStore {
    async fn insert_for_endpoint(
        &self,
        ingest_key: &str,
        request: CapturedRequest,
    ) -> Result<bool, StoreError> {
        let headers: Vec<_> = request
            .headers
            .into_iter()
            .map(|header| {
                json!({
                    "name": header.name,
                    "value": STANDARD.encode(header.value),
                })
            })
            .collect();

        let result = sqlx::query(
            "INSERT INTO webhook_events (endpoint_id, method, request_target, headers, body)
             SELECT id, $2, $3, $4, $5
             FROM webhook_endpoints
             WHERE ingest_key = $1",
        )
        .bind(ingest_key)
        .bind(request.method)
        .bind(request.target)
        .bind(Json(headers))
        .bind(request.body.as_ref())
        .execute(&self.pool)
        .await
        .map_err(|_| StoreError)?;

        Ok(result.rows_affected() == 1)
    }
}

impl InspectionStore for PostgresWebhookStore {
    async fn list_recent(&self, limit: i64) -> Result<Vec<EventSummary>, InspectionError> {
        let rows = sqlx::query_as(
            "SELECT id, endpoint_id, method, received_at
             FROM webhook_events
             ORDER BY received_at DESC, id DESC
             LIMIT $1",
        )
        .bind(limit)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| InspectionError)?;

        Ok(rows
            .into_iter()
            .map(|(id, endpoint_id, method, received_at)| EventSummary {
                id,
                endpoint_id,
                method,
                received_at,
            })
            .collect())
    }
}
