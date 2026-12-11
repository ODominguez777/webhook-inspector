use axum::{
    Extension, Json, Router,
    extract::{Path, State, rejection::JsonRejection},
    http::StatusCode,
    routing::{get, post, put},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;
use webhook_infra::notifications::NotificationRuleCreate;

use super::Notifications;
use crate::{inspection::json_status, supabase::VerifiedIdentity};

pub(super) fn routes() -> Router<Notifications> {
    Router::new()
        .route("/api/events/{id}/notification-rules", post(create))
        .route("/api/notifications/rules", get(list))
        .route("/api/notifications/rules/{id}", put(set_enabled))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateRule {
    path: Vec<String>,
    expected: Value,
    message: String,
}

impl CreateRule {
    fn valid(&self, message: &str) -> bool {
        !self.path.is_empty()
            && self.path.len() <= 8
            && self.path.iter().all(|key| plain_text(key, 100))
            && match &self.expected {
                Value::String(value) => {
                    value.chars().count() <= 200 && !value.chars().any(char::is_control)
                }
                Value::Object(_) | Value::Array(_) => false,
                _ => true,
            }
            && !message.is_empty()
            && message.chars().count() <= 200
            && !message.chars().any(|c| c != '\n' && c.is_control())
    }
}

fn plain_text(value: &str, limit: usize) -> bool {
    !value.is_empty() && value.chars().count() <= limit && !value.chars().any(char::is_control)
}

#[derive(Serialize)]
struct RuleId {
    id: Uuid,
}

async fn create(
    State(notifications): State<Notifications>,
    Extension(identity): Extension<VerifiedIdentity>,
    Path(event_id): Path<Uuid>,
    request: Result<Json<CreateRule>, JsonRejection>,
) -> Result<(StatusCode, Json<RuleId>), StatusCode> {
    let Json(rule) = request.map_err(json_status)?;
    let message = rule.message.trim();
    if !rule.valid(message) {
        return Err(StatusCode::BAD_REQUEST);
    }
    match notifications
        .store
        .create_notification_rule(
            &identity.issuer,
            identity.subject,
            identity.verified_totp,
            event_id,
            &rule.path,
            &rule.expected,
            message,
        )
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    {
        NotificationRuleCreate::Created(id) => Ok((StatusCode::CREATED, Json(RuleId { id }))),
        NotificationRuleCreate::NotFound => Err(StatusCode::NOT_FOUND),
        NotificationRuleCreate::Unpaired => Err(StatusCode::CONFLICT),
        NotificationRuleCreate::InvalidField => Err(StatusCode::BAD_REQUEST),
    }
}

#[derive(Serialize)]
struct RuleSummary {
    id: Uuid,
    endpoint_name: String,
    path: Vec<String>,
    expected: Value,
    message: String,
    enabled: bool,
}

async fn list(
    State(notifications): State<Notifications>,
    Extension(identity): Extension<VerifiedIdentity>,
) -> Result<Json<Vec<RuleSummary>>, StatusCode> {
    let rules = notifications
        .store
        .list_notification_rules(&identity.issuer, identity.subject, identity.verified_totp)
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    Ok(Json(
        rules
            .into_iter()
            .map(|rule| RuleSummary {
                id: rule.id,
                endpoint_name: rule.endpoint_name,
                path: rule.path,
                expected: rule.expected,
                message: rule.message,
                enabled: rule.enabled,
            })
            .collect(),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RuleStatus {
    enabled: bool,
}

async fn set_enabled(
    State(notifications): State<Notifications>,
    Extension(identity): Extension<VerifiedIdentity>,
    Path(id): Path<Uuid>,
    request: Result<Json<RuleStatus>, JsonRejection>,
) -> Result<StatusCode, StatusCode> {
    let Json(status) = request.map_err(json_status)?;
    if !notifications
        .store
        .set_notification_rule_enabled(
            &identity.issuer,
            identity.subject,
            identity.verified_totp,
            id,
            status.enabled,
        )
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    {
        return Err(StatusCode::NOT_FOUND);
    }
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::CreateRule;
    use serde_json::json;

    #[test]
    fn allows_line_feeds_only_in_the_literal_message() {
        let mut rule = CreateRule {
            path: vec!["action".into()],
            expected: json!("open"),
            message: "Merge request opened\nReview requested".into(),
        };
        assert!(rule.valid(&rule.message));
        assert!(!rule.valid("Merge request opened\r\nReview requested"));
        assert!(!rule.valid("Merge request opened\tReview requested"));

        rule.expected = json!("open\nnow");
        assert!(!rule.valid(&rule.message));

        rule.expected = json!("open");
        rule.path = vec!["action\nname".into()];
        assert!(!rule.valid(&rule.message));
    }

    #[test]
    fn preserves_the_exact_rule_number_for_postgres() {
        let rule: CreateRule = serde_json::from_str(
            r#"{"path":["price"],"expected":0.9098847894929349,"message":"Price changed"}"#,
        )
        .unwrap();
        assert_eq!(rule.expected.to_string(), "0.9098847894929349");
    }
}
