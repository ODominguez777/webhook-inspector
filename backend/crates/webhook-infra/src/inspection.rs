use base64::{Engine, engine::general_purpose::STANDARD};
use bytes::Bytes;
use serde_json::Value;
use sqlx::types::Json;
use uuid::Uuid;
use webhook_core::{
    capture::CapturedHeader,
    delivery::DeliveryState,
    inspection::{
        EventDetails, EventHistoryFilter, EventSummary, InspectionStore, InspectionStoreError,
        StoredPayload, WebhookEndpoint,
    },
};

use crate::{access::actor, postgres::PostgresWebhookStore};

impl InspectionStore for PostgresWebhookStore {
    async fn list_events(
        &self,
        filter: EventHistoryFilter,
        limit: i64,
    ) -> Result<Vec<EventSummary>, InspectionStoreError> {
        let rows = sqlx::query_as(
            "SELECT event.id, event.endpoint_id, event.method, event.received_at,
                    (SELECT state FROM webhook_delivery_attempts
                     WHERE event_id = event.id ORDER BY queued_at DESC, id DESC LIMIT 1)
             FROM webhook_events AS event
             WHERE webhook_can_access_endpoint($3, event.endpoint_id, false)
               AND (($2::uuid IS NULL AND $9::uuid IS NULL AND $10::uuid IS NULL) OR EXISTS (
                 SELECT 1 FROM webhook_endpoints AS endpoint
                 JOIN webhook_environments AS environment ON environment.id = endpoint.environment_id
                 JOIN webhook_projects AS project ON project.id = environment.project_id
                 WHERE endpoint.id = event.endpoint_id
                   AND ($2::uuid IS NULL OR endpoint.environment_id = $2)
                   AND ($9::uuid IS NULL OR project.organization_id = $9)
                   AND ($10::uuid IS NULL OR project.id = $10)
             ))
               AND ($4::uuid IS NULL OR event.endpoint_id = $4)
               AND ($5::timestamptz IS NULL OR event.received_at >= $5)
               AND ($6::timestamptz IS NULL OR event.received_at < $6)
               AND ($7::timestamptz IS NULL OR (event.received_at, event.id) < ($7, $8::uuid))
             ORDER BY event.received_at DESC, event.id DESC
             LIMIT $1",
        )
        .bind(limit)
        .bind(filter.environment_id)
        .bind(actor())
        .bind(filter.endpoint_id)
        .bind(filter.received_from)
        .bind(filter.received_before)
        .bind(filter.before.map(|cursor| cursor.received_at))
        .bind(filter.before.map(|cursor| cursor.id))
        .bind(filter.organization_id)
        .bind(filter.project_id)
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
                AND webhook_audit_inspection($2, 'payload_downloaded', id)",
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
                    CASE WHEN webhook_can_access_endpoint($4, id, true)
                         THEN ingest_key ELSE '' END,
                    environment_id FROM webhook_endpoints
             WHERE ($1::uuid IS NULL OR id > $1)
               AND ($3::uuid IS NULL OR environment_id = $3)
               AND webhook_can_access_endpoint($4, id, false)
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
        let mut tx = self.pool.begin().await.map_err(|_| InspectionStoreError)?;
        let actor = actor();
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
        .bind(&actor)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|_| InspectionStoreError)?;
        let Some((id, name, ingest_key, environment_id)) = row else {
            return Ok(None);
        };
        let authorized: bool =
            sqlx::query_scalar("SELECT webhook_audit_inspection($1, 'endpoint_created', $2)")
                .bind(actor)
                .bind(id)
                .fetch_one(&mut *tx)
                .await
                .map_err(|_| InspectionStoreError)?;
        if !authorized {
            return Ok(None);
        }
        tx.commit().await.map_err(|_| InspectionStoreError)?;
        Ok(Some(WebhookEndpoint {
            id,
            name,
            ingest_key,
            environment_id,
        }))
    }

    async fn rotate_endpoint_key(
        &self,
        id: Uuid,
        current_key: &str,
    ) -> Result<Option<WebhookEndpoint>, InspectionStoreError> {
        let mut tx = self.pool.begin().await.map_err(|_| InspectionStoreError)?;
        let actor = actor();
        let row = sqlx::query_as(
            "UPDATE webhook_endpoints
             SET ingest_key = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
             WHERE id = $1 AND ingest_key = $2 AND ($3::jsonb IS NULL OR NOT review_pending)
               AND webhook_can_access_environment($3, environment_id, true)
             RETURNING name, ingest_key, environment_id",
        )
        .bind(id)
        .bind(current_key)
        .bind(&actor)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|_| InspectionStoreError)?;
        let Some((name, ingest_key, environment_id)) = row else {
            return Ok(None);
        };
        let authorized: bool =
            sqlx::query_scalar("SELECT webhook_audit_inspection($1, 'endpoint_rotated', $2)")
                .bind(actor)
                .bind(id)
                .fetch_one(&mut *tx)
                .await
                .map_err(|_| InspectionStoreError)?;
        if !authorized {
            return Ok(None);
        }
        tx.commit().await.map_err(|_| InspectionStoreError)?;
        Ok(Some(WebhookEndpoint {
            id,
            name,
            ingest_key,
            environment_id,
        }))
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
