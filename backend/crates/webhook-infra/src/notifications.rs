use serde_json::Value;
use sqlx::types::Json;
use uuid::Uuid;
use webhook_core::capture::CapturedRequest;

use crate::postgres::PostgresWebhookStore;

#[derive(Default)]
pub struct NotificationSettings {
    pub topic: Option<String>,
    pub paired: bool,
    pub events: Vec<String>,
}

pub struct NotificationJob {
    pub id: i64,
    pub topic: String,
    pub kind: String,
    pub message: Option<String>,
}

pub struct NotificationRule {
    pub id: Uuid,
    pub endpoint_name: String,
    pub path: Vec<String>,
    pub expected: Value,
    pub message: String,
    pub enabled: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum NotificationRuleCreate {
    Created(Uuid),
    NotFound,
    Unpaired,
    InvalidField,
}

impl PostgresWebhookStore {
    pub async fn notification_settings(
        &self,
        issuer: &str,
        subject: Uuid,
    ) -> Result<NotificationSettings, sqlx::Error> {
        let row = sqlx::query_as(
            "SELECT topic, paired, events FROM webhook_ntfy_settings WHERE issuer = $1 AND subject = $2",
        )
        .bind(issuer)
        .bind(subject)
        .fetch_optional(&self.pool)
        .await?;
        Ok(
            row.map_or_else(NotificationSettings::default, |(topic, paired, events)| {
                NotificationSettings {
                    topic,
                    paired,
                    events,
                }
            }),
        )
    }

    pub async fn create_notification_topic(
        &self,
        issuer: &str,
        subject: Uuid,
    ) -> Result<(), sqlx::Error> {
        sqlx::query(
            "INSERT INTO webhook_ntfy_settings (issuer, subject, topic)
             VALUES ($1, $2, 'whi-' || replace(gen_random_uuid()::text, '-', ''))
             ON CONFLICT (issuer, subject) DO UPDATE SET topic = EXCLUDED.topic
             WHERE webhook_ntfy_settings.topic IS NULL",
        )
        .bind(issuer)
        .bind(subject)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn begin_notification_pairing(
        &self,
        issuer: &str,
        subject: Uuid,
        code: &str,
    ) -> Result<Option<String>, sqlx::Error> {
        sqlx::query_scalar(
            "UPDATE webhook_ntfy_settings
             SET pairing_digest = sha256(convert_to(topic || $3, 'UTF8')),
                 pairing_attempts = 0, last_pairing_sent_at = clock_timestamp()
             WHERE issuer = $1 AND subject = $2 AND topic IS NOT NULL AND NOT paired
               AND $3::text ~ '^[0-9a-f]{8}$'
               AND (last_pairing_sent_at IS NULL OR
                    last_pairing_sent_at <= clock_timestamp() - interval '30 seconds')
             RETURNING topic",
        )
        .bind(issuer)
        .bind(subject)
        .bind(code)
        .fetch_optional(&self.pool)
        .await
    }

    pub async fn confirm_notification_pairing(
        &self,
        issuer: &str,
        subject: Uuid,
        code: &str,
        verified_totp: bool,
    ) -> Result<bool, sqlx::Error> {
        let paired = sqlx::query_scalar(
            "WITH challenge AS (
                 SELECT pairing_digest = sha256(convert_to(topic || $3, 'UTF8')) AS valid
                 FROM webhook_ntfy_settings
                 WHERE issuer = $1 AND subject = $2 AND pairing_digest IS NOT NULL
                   AND last_pairing_sent_at > clock_timestamp() - interval '10 minutes'
                 FOR UPDATE
             )
             UPDATE webhook_ntfy_settings AS settings
             SET paired = challenge.valid,
                 verified_totp = challenge.valid AND $4,
                 pairing_digest = CASE WHEN challenge.valid OR pairing_attempts = 4
                                       THEN NULL ELSE pairing_digest END,
                 pairing_attempts = CASE WHEN challenge.valid OR pairing_attempts = 4
                                         THEN 0 ELSE pairing_attempts + 1 END
             FROM challenge
             WHERE settings.issuer = $1 AND settings.subject = $2
             RETURNING settings.paired",
        )
        .bind(issuer)
        .bind(subject)
        .bind(code)
        .bind(verified_totp)
        .fetch_optional(&self.pool)
        .await?;
        Ok(paired.unwrap_or(false))
    }

    pub async fn save_notification_events(
        &self,
        issuer: &str,
        subject: Uuid,
        events: &[String],
    ) -> Result<bool, sqlx::Error> {
        let updated = sqlx::query(
            "UPDATE webhook_ntfy_settings SET events = $3 WHERE issuer = $1 AND subject = $2 AND paired",
        )
        .bind(issuer)
        .bind(subject)
        .bind(events)
        .execute(&self.pool)
        .await?;
        Ok(updated.rows_affected() == 1)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn create_notification_rule(
        &self,
        issuer: &str,
        subject: Uuid,
        verified_totp: bool,
        event_id: Uuid,
        path: &[String],
        expected: &Value,
        message: &str,
    ) -> Result<NotificationRuleCreate, sqlx::Error> {
        if !(1..=8).contains(&path.len())
            || path.iter().any(|segment| {
                segment.is_empty() || segment.chars().count() > 100 || segment.contains('\0')
            })
            || matches!(expected, Value::Array(_) | Value::Object(_))
            || expected
                .as_str()
                .is_some_and(|value| value.chars().count() > 200 || value.contains('\0'))
            || message.trim().is_empty()
            || message.chars().count() > 200
            || message.contains('\0')
        {
            return Ok(NotificationRuleCreate::InvalidField);
        }

        // Canonicalize numeric expectations so the saved identity uses JSONB's numeric equality.
        let (found, paired, id) = sqlx::query_as(
            "WITH source AS MATERIALIZED (
                 SELECT endpoint_id, body FROM webhook_events
                 WHERE id = $4 AND webhook_can_access_endpoint(
                     jsonb_build_object('issuer', $1::text, 'subject', $2::uuid,
                         'aal', CASE WHEN $3 THEN 'aal2' ELSE 'aal1' END),
                     endpoint_id, false
                 )
             ), pairing AS (
                 SELECT topic FROM webhook_ntfy_settings
                 WHERE issuer = $1 AND subject = $2 AND paired AND EXISTS (SELECT 1 FROM source)
                 FOR SHARE
             ), saved AS (
                 INSERT INTO webhook_ntfy_rules (issuer, subject, endpoint_id, path, expected, message, fingerprint, enabled_topic)
                 SELECT $1, $2, source.endpoint_id, $5, $6, $7,
                        sha256(convert_to(jsonb_build_array($5::text[],
                            CASE WHEN jsonb_typeof($6::jsonb) = 'number'
                                 THEN to_jsonb(trim_scale(($6 #>> '{}')::numeric)) ELSE $6 END
                        )::text, 'UTF8')),
                        pairing.topic
                 FROM source CROSS JOIN pairing
                 WHERE jsonb_typeof(webhook_ntfy_json_field(webhook_ntfy_json_body(source.body), $5))
                       IN ('boolean', 'number', 'string', 'null')
                 ON CONFLICT (issuer, subject, endpoint_id, fingerprint) DO UPDATE
                 SET message = EXCLUDED.message, enabled_topic = EXCLUDED.enabled_topic
                 RETURNING id
             )
             SELECT EXISTS (SELECT 1 FROM source), EXISTS (SELECT 1 FROM pairing), (SELECT id FROM saved)",
        )
        .bind(issuer)
        .bind(subject)
        .bind(verified_totp)
        .bind(event_id)
        .bind(path)
        .bind(Json(expected))
        .bind(message)
        .fetch_one(&self.pool)
        .await?;
        Ok(match (found, paired, id) {
            (_, _, Some(id)) => NotificationRuleCreate::Created(id),
            (false, _, None) => NotificationRuleCreate::NotFound,
            (true, false, None) => NotificationRuleCreate::Unpaired,
            (true, true, None) => NotificationRuleCreate::InvalidField,
        })
    }

    pub async fn list_notification_rules(
        &self,
        issuer: &str,
        subject: Uuid,
        verified_totp: bool,
    ) -> Result<Vec<NotificationRule>, sqlx::Error> {
        let rows = sqlx::query_as(
            "SELECT rule.id, endpoint.name, rule.path, rule.expected, rule.message,
                    settings.paired AND COALESCE(rule.enabled_topic = settings.topic, false)
             FROM webhook_ntfy_rules AS rule
             JOIN webhook_endpoints AS endpoint ON endpoint.id = rule.endpoint_id
             JOIN webhook_ntfy_settings AS settings
               ON (settings.issuer, settings.subject) = (rule.issuer, rule.subject)
             WHERE rule.issuer = $1 AND rule.subject = $2
               AND webhook_can_access_endpoint(
                   jsonb_build_object('issuer', $1::text, 'subject', $2::uuid,
                       'aal', CASE WHEN $3 THEN 'aal2' ELSE 'aal1' END),
                   rule.endpoint_id, false
               )
             ORDER BY endpoint.name, rule.id",
        )
        .bind(issuer)
        .bind(subject)
        .bind(verified_totp)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(
                |(id, endpoint_name, path, Json(expected), message, enabled)| NotificationRule {
                    id,
                    endpoint_name,
                    path,
                    expected,
                    message,
                    enabled,
                },
            )
            .collect())
    }

    pub async fn set_notification_rule_enabled(
        &self,
        issuer: &str,
        subject: Uuid,
        verified_totp: bool,
        id: Uuid,
        enabled: bool,
    ) -> Result<bool, sqlx::Error> {
        let updated = sqlx::query(
            "WITH pairing AS (
                 SELECT topic FROM webhook_ntfy_settings
                 WHERE issuer = $1 AND subject = $2 AND (paired OR NOT $5)
                 FOR SHARE
             )
             UPDATE webhook_ntfy_rules AS rule
             SET enabled_topic = CASE WHEN $5 THEN pairing.topic ELSE NULL END
             FROM pairing
             WHERE rule.id = $4 AND rule.issuer = $1 AND rule.subject = $2
               AND webhook_can_access_endpoint(
                   jsonb_build_object('issuer', $1::text, 'subject', $2::uuid,
                       'aal', CASE WHEN $3 THEN 'aal2' ELSE 'aal1' END),
                   rule.endpoint_id, false
               )",
        )
        .bind(issuer)
        .bind(subject)
        .bind(verified_totp)
        .bind(id)
        .bind(enabled)
        .execute(&self.pool)
        .await?;
        Ok(updated.rows_affected() == 1)
    }

    pub async fn disconnect_notifications(
        &self,
        issuer: &str,
        subject: Uuid,
    ) -> Result<(), sqlx::Error> {
        sqlx::query(
            "UPDATE webhook_ntfy_settings
             SET topic = NULL, paired = false, verified_totp = false, events = '{}',
                 pairing_digest = NULL, pairing_attempts = 0
             WHERE issuer = $1 AND subject = $2",
        )
        .bind(issuer)
        .bind(subject)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn claim_notification(&self) -> Result<Option<NotificationJob>, sqlx::Error> {
        for _ in 0..32 {
            let row = sqlx::query_as(
                "WITH candidate AS (
                     SELECT job.id,
                         job.queued_at > clock_timestamp() - interval '10 minutes' AND EXISTS (
                             SELECT 1 FROM webhook_ntfy_settings AS settings
                             WHERE settings.issuer = job.issuer AND settings.subject = job.subject
                               AND settings.paired AND settings.topic = job.topic
                               AND CASE WHEN job.rule_id IS NULL THEN settings.events @> ARRAY[job.kind]
                                   ELSE EXISTS (
                                       SELECT 1 FROM webhook_ntfy_rules AS rule
                                       WHERE rule.id = job.rule_id AND rule.enabled_topic = job.topic
                                         AND rule.endpoint_id = event.endpoint_id
                                         AND (rule.issuer, rule.subject) = (job.issuer, job.subject)
                                   ) END
                               AND webhook_can_access_endpoint(
                                   jsonb_build_object(
                                       'issuer', settings.issuer, 'subject', settings.subject,
                                       'aal', CASE WHEN settings.verified_totp THEN 'aal2' ELSE 'aal1' END
                                   ),
                                   event.endpoint_id, false
                               )
                         ) AS eligible
                     FROM webhook_ntfy_jobs AS job
                     JOIN webhook_events AS event ON event.id = job.event_id
                     WHERE job.state = 'queued'
                     ORDER BY job.queued_at, job.id
                     LIMIT 1 FOR UPDATE OF job SKIP LOCKED
                 )
                 UPDATE webhook_ntfy_jobs AS job
                 SET state = CASE WHEN candidate.eligible THEN 'claimed' ELSE 'skipped' END
                 FROM candidate
                 WHERE job.id = candidate.id
                 RETURNING job.id, job.topic, COALESCE(job.kind, 'custom'), job.message, candidate.eligible",
            )
            .fetch_optional(&self.pool)
            .await?;
            match row {
                Some((id, topic, kind, message, true)) => {
                    return Ok(Some(NotificationJob {
                        id,
                        topic,
                        kind,
                        message,
                    }));
                }
                Some((_, _, _, _, false)) => {}
                None => break,
            }
        }
        Ok(None)
    }

    pub async fn finish_notification(&self, id: i64, sent: bool) -> Result<(), sqlx::Error> {
        sqlx::query("UPDATE webhook_ntfy_jobs SET state = $2 WHERE id = $1 AND state = 'claimed'")
            .bind(id)
            .bind(if sent { "sent" } else { "failed" })
            .execute(&self.pool)
            .await?;
        Ok(())
    }
}

pub(crate) fn classify(request: &CapturedRequest) -> Option<&'static str> {
    if request.method != "POST" {
        return None;
    }
    let mut event_headers = request.headers.iter().filter(|header| {
        header.name.eq_ignore_ascii_case("x-github-event")
            || header.name.eq_ignore_ascii_case("x-gitlab-event")
    });
    let header = event_headers.next()?;
    if event_headers.next().is_some() {
        return None;
    }
    let github = match header.value.as_slice() {
        b"pull_request" if header.name.eq_ignore_ascii_case("x-github-event") => true,
        b"Merge Request Hook" if header.name.eq_ignore_ascii_case("x-gitlab-event") => false,
        _ => return None,
    };
    let body: Value = serde_json::from_slice(&request.body).ok()?;
    if github {
        return match body["action"].as_str()? {
            "opened" => Some("github_pr_opened"),
            "closed" if body["pull_request"]["merged"].as_bool() == Some(true) => {
                Some("github_pr_merged")
            }
            _ => None,
        };
    }
    if body["object_kind"].as_str() == Some("merge_request") {
        return match body["object_attributes"]["action"].as_str()? {
            "open" => Some("gitlab_mr_opened"),
            "merge" => Some("gitlab_mr_merged"),
            _ => None,
        };
    }
    None
}

#[cfg(test)]
mod tests {
    use bytes::Bytes;
    use serde_json::json;
    use sqlx::{PgPool, migrate::Migrator};
    use uuid::Uuid;
    use webhook_core::capture::{CaptureStore, CapturedHeader, CapturedRequest};

    use super::{NotificationRuleCreate, PostgresWebhookStore, classify};

    fn request(method: &str, headers: &[(&str, &[u8])], body: &[u8]) -> CapturedRequest {
        CapturedRequest {
            method: method.to_owned(),
            target: "/synthetic".to_owned(),
            headers: headers
                .iter()
                .map(|(name, value)| CapturedHeader {
                    name: (*name).to_owned(),
                    value: value.to_vec(),
                })
                .collect(),
            body: Bytes::copy_from_slice(body),
        }
    }

    #[test]
    fn classifies_only_unambiguous_merge_request_and_pull_request_events() {
        let github: (&str, &[u8]) = ("X-GitHub-Event", b"pull_request");
        let gitlab: (&str, &[u8]) = ("x-gitlab-event", b"Merge Request Hook");
        for (method, headers, body, expected) in [
            (
                "POST",
                &[github][..],
                br#"{"action":"opened"}"#.as_slice(),
                Some("github_pr_opened"),
            ),
            (
                "POST",
                &[github][..],
                br#"{"action":"closed","pull_request":{"merged":true}}"#,
                Some("github_pr_merged"),
            ),
            (
                "POST",
                &[github][..],
                br#"{"action":"closed","pull_request":{"merged":false}}"#,
                None,
            ),
            (
                "POST",
                &[github][..],
                br#"{"action":"closed","pull_request":{"merged":"true"}}"#,
                None,
            ),
            (
                "POST",
                &[gitlab][..],
                br#"{"object_kind":"merge_request","object_attributes":{"action":"open"}}"#,
                Some("gitlab_mr_opened"),
            ),
            (
                "POST",
                &[gitlab][..],
                br#"{"object_kind":"merge_request","object_attributes":{"action":"merge"}}"#,
                Some("gitlab_mr_merged"),
            ),
            (
                "POST",
                &[gitlab][..],
                br#"{"object_kind":"issue","object_attributes":{"action":"open"}}"#,
                None,
            ),
            ("POST", &[][..], br#"{"action":"opened"}"#, None),
            (
                "POST",
                &[github, github][..],
                br#"{"action":"opened"}"#,
                None,
            ),
            (
                "POST",
                &[github, gitlab][..],
                br#"{"action":"opened"}"#,
                None,
            ),
            ("POST", &[github][..], b"non-JSON", None),
            ("GET", &[github][..], br#"{"action":"opened"}"#, None),
        ] {
            assert_eq!(classify(&request(method, headers, body)), expected);
        }
    }

    #[tokio::test]
    #[ignore = "requires TEST_DATABASE_URL for a disposable PostgreSQL database"]
    async fn pairs_and_claims_only_current_subscriptions() {
        let mut database =
            reqwest::Url::parse(&std::env::var("TEST_DATABASE_URL").unwrap()).unwrap();
        let root = PgPool::connect(database.as_str()).await.unwrap();
        let schema = format!("ntfy_{}", Uuid::new_v4().simple());
        sqlx::query(sqlx::AssertSqlSafe(format!("CREATE SCHEMA {schema}")))
            .execute(&root)
            .await
            .unwrap();
        database
            .query_pairs_mut()
            .append_pair("options", &format!("-csearch_path={schema}"));
        let pool = PgPool::connect(database.as_str()).await.unwrap();
        let migrations = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../migrations");
        Migrator::new(migrations)
            .await
            .unwrap()
            .run(&pool)
            .await
            .unwrap();
        let store = PostgresWebhookStore::new(pool.clone()).with_notifications();
        let issuer = "https://synthetic.example";
        let subject = Uuid::new_v4();
        let code = "1234abcd";
        let events = ["github_pr_opened".to_owned()];
        assert!(
            store
                .notification_settings(issuer, subject)
                .await
                .unwrap()
                .topic
                .is_none()
        );
        assert!(
            !store
                .save_notification_events(issuer, subject, &events)
                .await
                .unwrap()
        );
        store
            .create_notification_topic(issuer, subject)
            .await
            .unwrap();
        let topic = store
            .notification_settings(issuer, subject)
            .await
            .unwrap()
            .topic
            .unwrap();
        store
            .create_notification_topic(issuer, subject)
            .await
            .unwrap();
        assert_eq!(
            store
                .notification_settings(issuer, subject)
                .await
                .unwrap()
                .topic
                .as_ref(),
            Some(&topic)
        );
        assert!(
            store
                .notification_settings("other-issuer", subject)
                .await
                .unwrap()
                .topic
                .is_none()
        );

        let (left, right) = tokio::join!(
            store.begin_notification_pairing(issuer, subject, code),
            store.begin_notification_pairing(issuer, subject, code),
        );
        let (left, right) = (left.unwrap(), right.unwrap());
        assert_ne!(left.is_some(), right.is_some());
        assert_eq!(left.or(right).as_ref(), Some(&topic));
        assert!(
            !store
                .confirm_notification_pairing(issuer, subject, "00000000", true)
                .await
                .unwrap()
        );
        let (left, right) = tokio::join!(
            store.confirm_notification_pairing(issuer, subject, code, true),
            store.confirm_notification_pairing(issuer, subject, code, true),
        );
        assert_ne!(left.unwrap(), right.unwrap());
        assert!(
            store
                .save_notification_events(issuer, subject, &events)
                .await
                .unwrap()
        );

        let organization = Uuid::new_v4();
        let project = Uuid::new_v4();
        let environment = Uuid::new_v4();
        let endpoint = Uuid::new_v4();
        sqlx::query("INSERT INTO webhook_organizations (id, name) VALUES ($1, 'Synthetic')")
            .bind(organization)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO webhook_projects (id, organization_id, name) VALUES ($1, $2, 'Synthetic')",
        )
        .bind(project)
        .bind(organization)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO webhook_environments (id, project_id, name) VALUES ($1, $2, 'Synthetic')",
        )
        .bind(environment)
        .bind(project)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO webhook_endpoints (id, environment_id, ingest_key, name) VALUES ($1, $2, 'synthetic-ntfy', 'Synthetic')")
            .bind(endpoint).bind(environment).execute(&pool).await.unwrap();
        sqlx::query(
            "INSERT INTO webhook_organization_memberships VALUES ($1, $2, $3, 'administrator')",
        )
        .bind(issuer)
        .bind(subject)
        .bind(organization)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO webhook_forward_destinations (endpoint_id, url, enabled)
             VALUES ($1, 'https://synthetic.example/forward', true)",
        )
        .bind(endpoint)
        .execute(&pool)
        .await
        .unwrap();
        let capture = || {
            request(
                "POST",
                &[("x-github-event", b"pull_request")],
                br#"{"action":"opened","flags":[{"deploy":false}],"build.number":3}"#,
            )
        };
        assert!(
            store
                .insert_for_endpoint("synthetic-ntfy", capture())
                .await
                .ok()
                .unwrap()
        );
        let (left, right) = tokio::join!(store.claim_notification(), store.claim_notification());
        let (left, right) = (left.unwrap(), right.unwrap());
        assert_ne!(left.is_some(), right.is_some());
        let job = left.or(right).unwrap();
        assert_eq!(job.topic, topic);
        assert_eq!(job.kind, "github_pr_opened");
        assert!(job.message.is_none());
        store.finish_notification(job.id, true).await.unwrap();

        let source = sqlx::query_scalar("SELECT id FROM webhook_events WHERE endpoint_id = $1")
            .bind(endpoint)
            .fetch_one(&pool)
            .await
            .unwrap();
        let path = ["flags".to_owned(), "0".to_owned(), "deploy".to_owned()];
        let expected = json!(true);
        let literal = "Deploy approved for {{build.number}}";
        assert_eq!(
            store
                .create_notification_rule(
                    "other-issuer",
                    subject,
                    true,
                    source,
                    &path,
                    &expected,
                    literal
                )
                .await
                .unwrap(),
            NotificationRuleCreate::NotFound,
        );
        assert_eq!(
            store
                .create_notification_rule(
                    issuer,
                    subject,
                    true,
                    source,
                    &path[..1],
                    &expected,
                    literal
                )
                .await
                .unwrap(),
            NotificationRuleCreate::InvalidField,
        );
        let NotificationRuleCreate::Created(rule_id) = store
            .create_notification_rule(issuer, subject, true, source, &path, &expected, literal)
            .await
            .unwrap()
        else {
            panic!("rule could not be created from a scalar in the source event");
        };
        let dotted_path = ["build.number".into()];
        let NotificationRuleCreate::Created(dotted_id) = store
            .create_notification_rule(
                issuer,
                subject,
                true,
                source,
                &dotted_path,
                &json!(3),
                "Build three",
            )
            .await
            .unwrap()
        else {
            panic!("rule could not be created from an object key containing a period");
        };
        assert!(store.claim_notification().await.unwrap().is_none());
        let other_subject = Uuid::new_v4();
        let other_topic = format!("whi-{}", Uuid::new_v4().simple());
        sqlx::query(
            "INSERT INTO webhook_organization_memberships VALUES ($1, $2, $3, 'administrator')",
        )
        .bind(issuer)
        .bind(other_subject)
        .bind(organization)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO webhook_ntfy_settings (issuer, subject, topic, paired, verified_totp, events)
             VALUES ($1, $2, $3, true, true, $4)",
        )
        .bind(issuer)
        .bind(other_subject)
        .bind(&other_topic)
        .bind(&events[..])
        .execute(&pool)
        .await
        .unwrap();
        let matching_body = br#"{"action":"opened","flags":[{"deploy":true}],"build.number":3.0}"#;
        let matching = || {
            request(
                "POST",
                &[("x-github-event", b"pull_request")],
                matching_body,
            )
        };
        assert!(
            store
                .insert_for_endpoint("synthetic-ntfy", matching())
                .await
                .ok()
                .unwrap()
        );
        assert_eq!(
            store
                .create_notification_rule(
                    issuer,
                    subject,
                    true,
                    source,
                    &dotted_path,
                    &json!(3.0),
                    "Later message"
                )
                .await
                .unwrap(),
            NotificationRuleCreate::Created(dotted_id),
        );
        let mut messages = Vec::new();
        let mut fixed_topics = Vec::new();
        for _ in 0..3 {
            let job = store.claim_notification().await.unwrap().unwrap();
            if let Some(message) = job.message {
                assert_eq!(job.topic, topic);
                messages.push(message);
            } else {
                assert_eq!(job.kind, "github_pr_opened");
                fixed_topics.push(job.topic);
            }
            store.finish_notification(job.id, true).await.unwrap();
        }
        messages.sort_unstable();
        assert_eq!(messages, ["Build three", literal]);
        assert_eq!(fixed_topics, [other_topic]);
        assert!(store.claim_notification().await.unwrap().is_none());
        assert!(
            store
                .save_notification_events(issuer, other_subject, &[])
                .await
                .unwrap()
        );
        assert!(
            store
                .insert_for_endpoint("synthetic-ntfy", matching())
                .await
                .ok()
                .unwrap()
        );
        assert!(
            store
                .set_notification_rule_enabled(issuer, subject, true, rule_id, false)
                .await
                .unwrap()
        );
        assert!(
            store
                .set_notification_rule_enabled(issuer, subject, true, dotted_id, false)
                .await
                .unwrap()
        );
        assert!(store.claim_notification().await.unwrap().is_none());
        assert!(
            store
                .set_notification_rule_enabled(issuer, subject, true, rule_id, true)
                .await
                .unwrap()
        );
        assert!(
            store
                .insert_for_endpoint(
                    "synthetic-ntfy",
                    request("POST", &[], br#"{"flags":[{"deploy":"true"}]}"#),
                )
                .await
                .ok()
                .unwrap()
        );
        assert!(store.claim_notification().await.unwrap().is_none());
        let generic = br#"{"flags":[{"deploy":true}]}"#;
        assert!(
            store
                .insert_for_endpoint("synthetic-ntfy", request("POST", &[], generic))
                .await
                .ok()
                .unwrap()
        );
        let job = store.claim_notification().await.unwrap().unwrap();
        assert_eq!(job.message.as_deref(), Some(literal));
        store.finish_notification(job.id, true).await.unwrap();
        for malformed in [
            b"\xff".as_slice(),
            br#"{"null":"\u0000","flags":[{"deploy":true}]}"#,
            br#"{"number":1e1234567,"flags":[{"deploy":true}]}"#,
            br#"{"flags":[{"deploy":true}]"#,
        ] {
            assert!(
                store
                    .insert_for_endpoint("synthetic-ntfy", request("POST", &[], malformed))
                    .await
                    .ok()
                    .unwrap()
            );
            assert!(sqlx::query_scalar::<_, bool>("SELECT EXISTS(
                    SELECT 1 FROM webhook_events AS event JOIN webhook_delivery_attempts AS attempt ON attempt.event_id = event.id
                    WHERE event.endpoint_id = $1 AND event.body = $2 AND attempt.trigger = 'forward'
                )")
                .bind(endpoint).bind(malformed).fetch_one(&pool).await.unwrap());
            assert!(store.claim_notification().await.unwrap().is_none());
        }

        assert!(
            store
                .insert_for_endpoint("synthetic-ntfy", capture())
                .await
                .ok()
                .unwrap()
        );
        let job = store.claim_notification().await.unwrap().unwrap();
        assert_eq!(job.topic, topic);
        assert_eq!(job.kind, "github_pr_opened");
        assert!(job.message.is_none());
        store.finish_notification(job.id, true).await.unwrap();
        assert!(
            store
                .insert_for_endpoint("synthetic-ntfy", request("POST", &[], generic))
                .await
                .ok()
                .unwrap()
        );
        sqlx::query(
            "DELETE FROM webhook_organization_memberships WHERE issuer = $1 AND subject = $2",
        )
        .bind(issuer)
        .bind(subject)
        .execute(&pool)
        .await
        .unwrap();
        assert!(store.claim_notification().await.unwrap().is_none());
        store
            .disconnect_notifications(issuer, subject)
            .await
            .unwrap();
        let settings = store.notification_settings(issuer, subject).await.unwrap();
        assert!(!settings.paired);
        assert!(settings.topic.is_none());
        assert!(settings.events.is_empty());
        assert_eq!(
            store
                .create_notification_rule(issuer, subject, true, source, &path, &expected, literal)
                .await
                .unwrap(),
            NotificationRuleCreate::NotFound,
        );
        sqlx::query(
            "INSERT INTO webhook_organization_memberships VALUES ($1, $2, $3, 'administrator')",
        )
        .bind(issuer)
        .bind(subject)
        .bind(organization)
        .execute(&pool)
        .await
        .unwrap();
        assert_eq!(
            store
                .create_notification_rule(issuer, subject, true, source, &path, &expected, literal)
                .await
                .unwrap(),
            NotificationRuleCreate::Unpaired,
        );
        let rules = store
            .list_notification_rules(issuer, subject, true)
            .await
            .unwrap();
        assert_eq!(rules.len(), 2);
        assert!(rules.iter().all(|rule| !rule.enabled));
        assert!(
            store
                .list_notification_rules("other-issuer", subject, true)
                .await
                .unwrap()
                .is_empty()
        );
        store
            .create_notification_topic(issuer, subject)
            .await
            .unwrap();
        assert_ne!(
            store
                .notification_settings(issuer, subject)
                .await
                .unwrap()
                .topic
                .as_ref(),
            Some(&topic)
        );
        assert!(
            store
                .begin_notification_pairing(issuer, subject, code)
                .await
                .unwrap()
                .is_none()
        );
        let age_challenge = || {
            sqlx::query(
                "UPDATE webhook_ntfy_settings SET last_pairing_sent_at = clock_timestamp() - interval '11 minutes'
                 WHERE issuer = $1 AND subject = $2",
            )
            .bind(issuer)
            .bind(subject)
            .execute(&pool)
        };
        age_challenge().await.unwrap();
        assert!(
            store
                .begin_notification_pairing(issuer, subject, code)
                .await
                .unwrap()
                .is_some()
        );
        age_challenge().await.unwrap();
        assert!(
            !store
                .confirm_notification_pairing(issuer, subject, code, false)
                .await
                .unwrap()
        );
        assert!(
            store
                .begin_notification_pairing(issuer, subject, code)
                .await
                .unwrap()
                .is_some()
        );
        for _ in 0..5 {
            assert!(
                !store
                    .confirm_notification_pairing(issuer, subject, "00000000", false)
                    .await
                    .unwrap()
            );
        }
        assert!(
            !store
                .confirm_notification_pairing(issuer, subject, code, false)
                .await
                .unwrap()
        );
        pool.close().await;
        sqlx::query(sqlx::AssertSqlSafe(format!("DROP SCHEMA {schema} CASCADE")))
            .execute(&root)
            .await
            .unwrap();
    }
}
