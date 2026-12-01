use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::json;
use sqlx::{PgPool, types::Json};

use webhook_core::capture::{CaptureStore, CapturedRequest, StoreError};

#[derive(Clone)]
pub struct PostgresCaptureStore {
    pool: PgPool,
}

impl PostgresCaptureStore {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

impl CaptureStore for PostgresCaptureStore {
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
