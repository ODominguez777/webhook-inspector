use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::json;
use sqlx::{PgPool, types::Json};

use webhook_core::capture::{CaptureStore, CapturedRequest, StoreError};

use crate::notifications::classify;

#[derive(Clone)]
pub struct PostgresWebhookStore {
    pub(crate) pool: PgPool,
    notifications_enabled: bool,
}

impl PostgresWebhookStore {
    pub fn new(pool: PgPool) -> Self {
        Self {
            pool,
            notifications_enabled: false,
        }
    }

    pub fn with_notifications(mut self) -> Self {
        self.notifications_enabled = true;
        self
    }
}

impl CaptureStore for PostgresWebhookStore {
    async fn insert_for_endpoint(
        &self,
        ingest_key: &str,
        request: CapturedRequest,
    ) -> Result<bool, StoreError> {
        let notification_kind = self
            .notifications_enabled
            .then(|| classify(&request))
            .flatten();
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
             ), eligible_rules AS MATERIALIZED (
                 SELECT captured.id AS event_id, rule.id AS rule_id, rule.issuer, rule.subject,
                        settings.topic, rule.path, rule.expected, rule.message
                 FROM captured
                 JOIN webhook_ntfy_rules AS rule ON rule.endpoint_id = captured.endpoint_id
                 JOIN webhook_ntfy_settings AS settings
                   ON (settings.issuer, settings.subject) = (rule.issuer, rule.subject)
                 WHERE $7 AND settings.paired AND rule.enabled_topic IS NOT NULL
                   AND rule.enabled_topic = settings.topic
                   AND webhook_can_access_endpoint(
                       jsonb_build_object(
                           'issuer', settings.issuer, 'subject', settings.subject,
                           'aal', CASE WHEN settings.verified_totp THEN 'aal2' ELSE 'aal1' END
                       ),
                       captured.endpoint_id, false
                   )
             ), document AS MATERIALIZED (
                 SELECT webhook_ntfy_json_body($5) AS body
                 WHERE EXISTS (SELECT 1 FROM eligible_rules)
             ), matched_rules AS MATERIALIZED (
                 SELECT eligible_rules.* FROM eligible_rules CROSS JOIN document
                 WHERE webhook_ntfy_json_field(document.body, eligible_rules.path) = eligible_rules.expected
             ), notification_enqueued AS (
                 INSERT INTO webhook_ntfy_jobs (event_id, issuer, subject, topic, kind, rule_id, message)
                 SELECT event_id, issuer, subject, topic, NULL, rule_id, message FROM matched_rules
                 UNION ALL
                 SELECT captured.id, settings.issuer, settings.subject, settings.topic, $6, NULL, NULL
                 FROM captured
                 CROSS JOIN webhook_ntfy_settings AS settings
                 WHERE $6::text IS NOT NULL AND settings.paired
                   AND settings.events @> ARRAY[$6]
                   AND NOT EXISTS (
                       SELECT 1 FROM matched_rules
                       WHERE matched_rules.event_id = captured.id
                         AND (matched_rules.issuer, matched_rules.subject) = (settings.issuer, settings.subject)
                   )
                   AND webhook_can_access_endpoint(
                       jsonb_build_object(
                           'issuer', settings.issuer, 'subject', settings.subject,
                           'aal', CASE WHEN settings.verified_totp THEN 'aal2' ELSE 'aal1' END
                       ),
                       captured.endpoint_id, false
                   )
             )
             SELECT EXISTS (SELECT 1 FROM captured)",
        )
        .bind(ingest_key)
        .bind(request.method)
        .bind(request.target)
        .bind(Json(headers))
        .bind(request.body.as_ref())
        .bind(notification_kind)
        .bind(self.notifications_enabled)
        .fetch_one(&self.pool)
        .await
        .map_err(|_| StoreError)
    }
}
