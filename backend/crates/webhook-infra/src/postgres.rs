use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::json;
use sqlx::{PgPool, types::Json};

use webhook_core::capture::{CaptureStore, CapturedRequest, StoreError};

#[derive(Clone)]
pub struct PostgresWebhookStore {
    pub(crate) pool: PgPool,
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

        sqlx::query_scalar(
            "WITH captured AS (
                 INSERT INTO webhook_events (endpoint_id, method, request_target, headers, body)
                 SELECT id, $2, $3, $4, $5 FROM webhook_endpoints WHERE ingest_key = $1
                 RETURNING id, endpoint_id
             ), enqueued AS (
                 INSERT INTO webhook_delivery_attempts (event_id, trigger, destination_url)
                 SELECT captured.id, 'forward', destination.url
                 FROM captured
                 JOIN webhook_forward_destinations AS destination USING (endpoint_id)
                 WHERE destination.enabled
             )
             SELECT EXISTS (SELECT 1 FROM captured)",
        )
        .bind(ingest_key)
        .bind(request.method)
        .bind(request.target)
        .bind(Json(headers))
        .bind(request.body.as_ref())
        .fetch_one(&self.pool)
        .await
        .map_err(|_| StoreError)
    }
}
