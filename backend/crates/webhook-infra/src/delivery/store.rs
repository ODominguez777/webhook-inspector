use std::time::Duration;

use serde_json::Value;
use sqlx::types::Json;
use time::OffsetDateTime;
use uuid::Uuid;
use webhook_core::delivery::{
    ClaimedAttempt, DeliveryAttempt, DeliveryErrorKind, DeliveryOutcome, DeliveryStore,
    DeliveryStoreError, DeliveryTrigger, ForwardDestination, OutboundEvent, ReplayAttempt,
};

use crate::{access::actor, inspection::decode_headers, postgres::PostgresWebhookStore};

type AttemptRow = (
    Uuid,
    Uuid,
    String,
    String,
    String,
    OffsetDateTime,
    Option<OffsetDateTime>,
    Option<OffsetDateTime>,
    Option<i32>,
    Option<String>,
);

type OutboundRow = (Uuid, String, String, Json<Value>, Vec<u8>);

impl DeliveryStore for PostgresWebhookStore {
    async fn destination(
        &self,
        endpoint_id: Uuid,
    ) -> Result<Option<ForwardDestination>, DeliveryStoreError> {
        let (url, enabled): (Option<String>, Option<bool>) = sqlx::query_as(
            "SELECT destination.url, destination.enabled
             FROM webhook_endpoints AS endpoint
             LEFT JOIN webhook_forward_destinations AS destination ON endpoint.id = destination.endpoint_id
             WHERE endpoint.id = $1
               AND webhook_can_access_endpoint($2, endpoint.id, true)",
        )
        .bind(endpoint_id)
        .bind(actor())
        .fetch_optional(&self.pool)
        .await
        .map_err(store_error)?
        .ok_or(DeliveryStoreError::NotFound)?;

        Ok(url
            .zip(enabled)
            .map(|(url, enabled)| ForwardDestination { url, enabled }))
    }

    async fn save_destination(
        &self,
        endpoint_id: Uuid,
        destination: ForwardDestination,
    ) -> Result<ForwardDestination, DeliveryStoreError> {
        let (url, enabled) = sqlx::query_as(
            "INSERT INTO webhook_forward_destinations (endpoint_id, url, enabled)
             SELECT id, $2, $3 FROM webhook_endpoints WHERE id = $1
               AND ($4::jsonb IS NULL OR NOT review_pending)
               AND webhook_can_access_environment($4, environment_id, true)
             FOR UPDATE
             ON CONFLICT (endpoint_id) DO UPDATE SET url = excluded.url, enabled = excluded.enabled
             RETURNING url, enabled",
        )
        .bind(endpoint_id)
        .bind(destination.url)
        .bind(destination.enabled)
        .bind(actor())
        .fetch_optional(&self.pool)
        .await
        .map_err(store_error)?
        .ok_or(DeliveryStoreError::NotFound)?;

        Ok(ForwardDestination { url, enabled })
    }

    async fn attempts(
        &self,
        event_id: Uuid,
        before: Option<Uuid>,
        limit: i64,
    ) -> Result<Vec<DeliveryAttempt>, DeliveryStoreError> {
        let cursor_time: Option<OffsetDateTime> = sqlx::query_scalar(
            "SELECT cursor_attempt.queued_at
             FROM webhook_events AS event
             LEFT JOIN webhook_delivery_attempts AS cursor_attempt
                ON cursor_attempt.event_id = event.id AND cursor_attempt.id = $2
             WHERE event.id = $1
               AND webhook_can_access_endpoint($3, event.endpoint_id, false)",
        )
        .bind(event_id)
        .bind(before)
        .bind(actor())
        .fetch_optional(&self.pool)
        .await
        .map_err(store_error)?
        .ok_or(DeliveryStoreError::NotFound)?;
        if before.is_some() && cursor_time.is_none() {
            return Err(DeliveryStoreError::InvalidAttemptCursor);
        }

        let rows: Vec<AttemptRow> = sqlx::query_as(
            "SELECT id, event_id, trigger, destination_url, state, queued_at, started_at, finished_at,
                    response_status, error_kind
             FROM webhook_delivery_attempts
             WHERE event_id = $1
               AND EXISTS (SELECT 1 FROM webhook_events AS event WHERE event.id = $1
                           AND webhook_can_access_endpoint($5, event.endpoint_id, false))
               AND ($2::timestamptz IS NULL OR (queued_at, id) < ($2, $3))
             ORDER BY queued_at DESC, id DESC
             LIMIT $4",
        )
        .bind(event_id)
        .bind(cursor_time)
        .bind(before)
        .bind(limit)
        .bind(actor())
        .fetch_all(&self.pool)
        .await
        .map_err(store_error)?;

        rows.into_iter().map(read_attempt).collect()
    }

    async fn enqueue_replay(
        &self,
        event_id: Uuid,
        replay_key: Uuid,
    ) -> Result<ReplayAttempt, DeliveryStoreError> {
        // Concurrent replays for this event observe earlier inserts before consulting config.
        let mut tx = self
            .pool
            .begin_with("BEGIN ISOLATION LEVEL READ COMMITTED")
            .await
            .map_err(store_error)?;
        let endpoint_id: Uuid = sqlx::query_scalar(
            "SELECT endpoint.id FROM webhook_events AS event
                JOIN webhook_endpoints AS endpoint ON endpoint.id = event.endpoint_id
                WHERE event.id = $1
                  AND ($2::jsonb IS NULL OR NOT endpoint.review_pending)
                  AND webhook_can_access_environment($2, endpoint.environment_id, true)
                FOR UPDATE OF event, endpoint",
        )
        .bind(event_id)
        .bind(actor())
        .fetch_optional(&mut *tx)
        .await
        .map_err(store_error)?
        .ok_or(DeliveryStoreError::NotFound)?;

        let existing = sqlx::query_as(
            "SELECT id, state FROM webhook_delivery_attempts WHERE event_id = $1 AND replay_key = $2",
        )
        .bind(event_id)
        .bind(replay_key)
        .fetch_optional(&mut *tx)
        .await
        .map_err(store_error)?;

        let added = existing.is_none();
        let (id, state): (Uuid, String) = match existing {
            Some(existing) => existing,
            None => sqlx::query_as(
                "INSERT INTO webhook_delivery_attempts (event_id, trigger, destination_url, replay_key)
                 SELECT $1, 'replay', url, $2
                 FROM webhook_forward_destinations
                 WHERE endpoint_id = $3 AND enabled
                 RETURNING id, state",
            )
            .bind(event_id)
            .bind(replay_key)
            .bind(endpoint_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(store_error)?
            .ok_or(DeliveryStoreError::NoEnabledDestination)?,
        };

        if added {
            let authorized: bool =
                sqlx::query_scalar("SELECT webhook_audit_inspection($1, 'replay_requested', $2)")
                    .bind(actor())
                    .bind(event_id)
                    .fetch_one(&mut *tx)
                    .await
                    .map_err(store_error)?;
            if !authorized {
                return Err(DeliveryStoreError::NotFound);
            }
        }

        tx.commit().await.map_err(store_error)?;
        let state = state.parse().map_err(|_| DeliveryStoreError::Unavailable)?;
        Ok(ReplayAttempt { id, state })
    }

    async fn claim_next(
        &self,
        lease: Duration,
    ) -> Result<Option<ClaimedAttempt>, DeliveryStoreError> {
        let lease_owner = Uuid::new_v4();
        let row: Option<OutboundRow> = sqlx::query_as(
            "WITH next AS (
                 SELECT id FROM webhook_delivery_attempts
                 WHERE state = 'queued'
                 ORDER BY queued_at, id
                 LIMIT 1
                 FOR UPDATE SKIP LOCKED
             ), claimed AS (
                 UPDATE webhook_delivery_attempts AS attempt
                 SET state = 'sending', started_at = clock_timestamp(), lease_owner = $1,
                     lease_expires_at = clock_timestamp() + make_interval(secs => $2)
                 FROM next
                 WHERE attempt.id = next.id
                 RETURNING attempt.id, attempt.event_id, attempt.destination_url
             )
             SELECT claimed.id, claimed.destination_url, event.method, event.headers, event.body
             FROM claimed JOIN webhook_events AS event ON event.id = claimed.event_id",
        )
        .bind(lease_owner)
        .bind(lease.as_secs_f64())
        .fetch_optional(&self.pool)
        .await
        .map_err(store_error)?;

        let Some((id, destination_url, method, Json(headers), body)) = row else {
            return Ok(None);
        };
        let Some(headers) = decode_headers(headers) else {
            self.finish(
                id,
                lease_owner,
                DeliveryOutcome::NotSent(DeliveryErrorKind::InvalidRequest),
            )
            .await?;
            return Ok(None);
        };
        Ok(Some(ClaimedAttempt {
            id,
            lease_owner,
            event: OutboundEvent {
                destination_url,
                method,
                headers,
                body: body.into(),
            },
        }))
    }

    async fn finish(
        &self,
        id: Uuid,
        lease_owner: Uuid,
        outcome: DeliveryOutcome,
    ) -> Result<(), DeliveryStoreError> {
        let (status, error_kind) = match outcome {
            DeliveryOutcome::Response(status) => (Some(i32::from(status)), None),
            DeliveryOutcome::NotSent(kind) | DeliveryOutcome::Uncertain(kind) => {
                (None, Some(kind.as_str()))
            }
        };
        sqlx::query(
            "UPDATE webhook_delivery_attempts
             SET state = $3, finished_at = clock_timestamp(), response_status = $4, error_kind = $5,
                 lease_owner = NULL, lease_expires_at = NULL
             WHERE id = $1 AND state = 'sending' AND lease_owner = $2
               AND lease_expires_at > clock_timestamp()",
        )
        .bind(id)
        .bind(lease_owner)
        .bind(outcome.state().as_str())
        .bind(status)
        .bind(error_kind)
        .execute(&self.pool)
        .await
        .map_err(store_error)?;
        Ok(())
    }

    async fn expire_leases(&self) -> Result<(), DeliveryStoreError> {
        sqlx::query(
            "WITH expired AS (
                 SELECT id FROM webhook_delivery_attempts
                 WHERE state = 'sending' AND lease_expires_at <= statement_timestamp()
                 ORDER BY lease_expires_at
                 LIMIT 100
                 FOR UPDATE SKIP LOCKED
             )
             UPDATE webhook_delivery_attempts AS attempt
             SET state = 'unknown', finished_at = clock_timestamp(), error_kind = $1,
                 lease_owner = NULL, lease_expires_at = NULL
             FROM expired
             WHERE attempt.id = expired.id",
        )
        .bind(DeliveryErrorKind::LeaseExpired.as_str())
        .execute(&self.pool)
        .await
        .map_err(store_error)?;
        Ok(())
    }
}

fn read_attempt(row: AttemptRow) -> Result<DeliveryAttempt, DeliveryStoreError> {
    let (
        id,
        event_id,
        trigger,
        destination_url,
        state,
        queued_at,
        started_at,
        finished_at,
        response_status,
        error_kind,
    ) = row;
    let trigger = match trigger.as_str() {
        "forward" => DeliveryTrigger::Forward,
        "replay" => DeliveryTrigger::Replay,
        _ => return Err(DeliveryStoreError::Unavailable),
    };
    let state = state.parse().map_err(|_| DeliveryStoreError::Unavailable)?;
    let response_status = response_status
        .map(u16::try_from)
        .transpose()
        .map_err(|_| DeliveryStoreError::Unavailable)?;
    let error_kind = error_kind.as_deref().map(str::parse).transpose()?;
    Ok(DeliveryAttempt {
        id,
        event_id,
        trigger,
        destination_url,
        state,
        queued_at,
        started_at,
        finished_at,
        response_status,
        error_kind,
    })
}

fn store_error(_: sqlx::Error) -> DeliveryStoreError {
    DeliveryStoreError::Unavailable
}
