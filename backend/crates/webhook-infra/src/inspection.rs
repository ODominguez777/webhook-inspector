use base64::{Engine, engine::general_purpose::STANDARD};
use bytes::Bytes;
use serde_json::Value;
use sqlx::types::Json;
use uuid::Uuid;
use webhook_core::{
    capture::CapturedHeader,
    delivery::DeliveryState,
    inspection::{
        EventDetails, EventSummary, InspectionStore, InspectionStoreError, StoredPayload,
        WebhookEndpoint,
    },
};

use crate::{access::actor, postgres::PostgresWebhookStore};

impl InspectionStore for PostgresWebhookStore {
    async fn list_recent(
        &self,
        environment_id: Option<Uuid>,
        limit: i64,
    ) -> Result<Vec<EventSummary>, InspectionStoreError> {
        let rows = sqlx::query_as(
            "SELECT event.id, event.endpoint_id, event.method, event.received_at,
                    (SELECT state FROM webhook_delivery_attempts
                     WHERE event_id = event.id ORDER BY queued_at DESC, id DESC LIMIT 1)
             FROM webhook_events AS event
             WHERE webhook_can_access_endpoint($3, event.endpoint_id, false)
               AND ($2::uuid IS NULL OR EXISTS (
                 SELECT 1 FROM webhook_endpoints AS endpoint
                 WHERE endpoint.id = event.endpoint_id AND endpoint.environment_id = $2
             ))
             ORDER BY event.received_at DESC, event.id DESC
             LIMIT $1",
        )
        .bind(limit)
        .bind(environment_id)
        .bind(actor())
        .fetch_all(&self.pool)
        .await
        .map_err(|_| InspectionStoreError)?;

        rows.into_iter()
            .map(
                |(id, endpoint_id, method, received_at, state): (_, _, _, _, Option<String>)| {
                    Ok(EventSummary {
                        id,
                        endpoint_id,
                        method,
                        received_at,
                        delivery_state: parse_state(state)?,
                    })
                },
            )
            .collect()
    }

    async fn read_event(&self, id: Uuid) -> Result<Option<EventDetails>, InspectionStoreError> {
        let row = sqlx::query_as(
            "SELECT event.id, event.endpoint_id, event.method, event.received_at,
                    (SELECT state FROM webhook_delivery_attempts
                     WHERE event_id = event.id ORDER BY queued_at DESC, id DESC LIMIT 1),
                    event.headers
             FROM webhook_events AS event WHERE event.id = $1
               AND webhook_can_access_endpoint($2, event.endpoint_id, false)",
        )
        .bind(id)
        .bind(actor())
        .fetch_optional(&self.pool)
        .await
        .map_err(|_| InspectionStoreError)?;

        row.map(
            |(id, endpoint_id, method, received_at, state, Json(headers)): (
                _,
                _,
                _,
                _,
                Option<String>,
                Json<Value>,
            )| {
                Ok(EventDetails {
                    summary: EventSummary {
                        id,
                        endpoint_id,
                        method,
                        received_at,
                        delivery_state: parse_state(state)?,
                    },
                    headers: decode_headers(headers).ok_or(InspectionStoreError)?,
                })
            },
        )
        .transpose()
    }

    async fn read_payload(&self, id: Uuid) -> Result<Option<StoredPayload>, InspectionStoreError> {
        let row = sqlx::query_as(
            "SELECT body, headers FROM webhook_events WHERE id = $1
            AND webhook_can_access_endpoint($2, endpoint_id, false)",
        )
        .bind(id)
        .bind(actor())
        .fetch_optional(&self.pool)
        .await
        .map_err(|_| InspectionStoreError)?;

        row.map(|(body, Json(headers)): (Vec<u8>, Json<Value>)| {
            Ok(StoredPayload {
                body: body.into(),
                headers: decode_headers(headers).ok_or(InspectionStoreError)?,
            })
        })
        .transpose()
    }

    async fn read_body(&self, id: Uuid) -> Result<Option<Bytes>, InspectionStoreError> {
        let body = sqlx::query_scalar::<_, Vec<u8>>(
            "SELECT body FROM webhook_events WHERE id = $1
                AND webhook_can_access_endpoint($2, endpoint_id, false)",
        )
        .bind(id)
        .bind(actor())
        .fetch_optional(&self.pool)
        .await
        .map_err(|_| InspectionStoreError)?;
        Ok(body.map(Into::into))
    }

    async fn list_endpoints(
        &self,
        environment_id: Option<Uuid>,
        after: Option<Uuid>,
        limit: i64,
    ) -> Result<Vec<WebhookEndpoint>, InspectionStoreError> {
        let rows = sqlx::query_as(
            "SELECT id, name,
                    CASE WHEN webhook_can_access_environment($4, environment_id, true)
                         THEN ingest_key ELSE '' END,
                    environment_id FROM webhook_endpoints
             WHERE ($1::uuid IS NULL OR id > $1)
               AND ($3::uuid IS NULL OR environment_id = $3)
               AND webhook_can_access_environment($4, environment_id, false)
             ORDER BY id LIMIT $2",
        )
        .bind(after)
        .bind(limit)
        .bind(environment_id)
        .bind(actor())
        .fetch_all(&self.pool)
        .await
        .map_err(|_| InspectionStoreError)?;

        Ok(rows
            .into_iter()
            .map(|(id, name, ingest_key, environment_id)| WebhookEndpoint {
                id,
                name,
                ingest_key,
                environment_id,
            })
            .collect())
    }

    async fn create_endpoint(
        &self,
        name: &str,
        environment_id: Option<Uuid>,
    ) -> Result<Option<WebhookEndpoint>, InspectionStoreError> {
        let row = sqlx::query_as(
            "INSERT INTO webhook_endpoints (name, ingest_key, environment_id)
             SELECT $1, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), id
             FROM webhook_environments
             WHERE id = COALESCE($2, '00000000-0000-4000-8000-000000000003'::uuid)
               AND webhook_can_access_environment($3, id, true)
             RETURNING id, name, ingest_key, environment_id",
        )
        .bind(name)
        .bind(environment_id)
        .bind(actor())
        .fetch_optional(&self.pool)
        .await
        .map_err(|_| InspectionStoreError)?;

        Ok(
            row.map(|(id, name, ingest_key, environment_id)| WebhookEndpoint {
                id,
                name,
                ingest_key,
                environment_id,
            }),
        )
    }
}

fn parse_state(state: Option<String>) -> Result<Option<DeliveryState>, InspectionStoreError> {
    state
        .as_deref()
        .map(str::parse)
        .transpose()
        .map_err(|_| InspectionStoreError)
}

pub(crate) fn decode_headers(value: Value) -> Option<Vec<CapturedHeader>> {
    value
        .as_array()?
        .iter()
        .map(|header| {
            Some(CapturedHeader {
                name: header.get("name")?.as_str()?.to_owned(),
                value: STANDARD.decode(header.get("value")?.as_str()?).ok()?,
            })
        })
        .collect()
}
