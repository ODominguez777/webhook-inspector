use std::{env, net::SocketAddr, time::Duration};

use axum::{Extension, Json, Router, extract::State, http::StatusCode, routing::get};
use serde::{Deserialize, Serialize};
use tokio::{sync::watch, time};
use uuid::Uuid;
use webhook_infra::{ntfy::NtfyClient, postgres::PostgresWebhookStore};

use crate::supabase::VerifiedIdentity;

mod rules;

#[derive(Clone)]
pub(crate) struct Notifications {
    store: PostgresWebhookStore,
    client: NtfyClient,
}

#[derive(Serialize)]
struct Settings {
    server: String,
    requires_account: bool,
    topic: Option<String>,
    paired: bool,
    events: Vec<String>,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Action {
    Create,
    SendCode,
    Confirm { code: String },
    Save { events: Vec<String> },
    Disconnect,
}

impl Notifications {
    pub(crate) fn from_env(
        store: PostgresWebhookStore,
        listener: SocketAddr,
        individual_access: bool,
    ) -> Result<Option<Self>, Box<dyn std::error::Error>> {
        let local_test = match env::var("WEBHOOK_NTFY_LOCAL_TEST").as_deref() {
            Ok("false") | Err(env::VarError::NotPresent) => false,
            Ok("true") if listener.ip().is_loopback() && individual_access => true,
            Ok("true") => return Err("The ntfy pilot requires loopback and Supabase access".into()),
            _ => return Err("WEBHOOK_NTFY_LOCAL_TEST must be true or false".into()),
        };
        let origin = optional_env("WEBHOOK_NTFY_PRIVATE_ORIGIN")?;
        let publish = optional_env("WEBHOOK_NTFY_PRIVATE_PUBLISH_URL")?;
        let token = optional_env("WEBHOOK_NTFY_PRIVATE_TOKEN")?;
        match (origin, publish, token) {
            (Some(origin), publish, Some(token)) => {
                if local_test || !individual_access {
                    return Err(
                        "Private ntfy requires Supabase access and disables the local pilot".into(),
                    );
                }
                let client = NtfyClient::private(&origin, publish.as_deref(), &token)?;
                return Ok(Some(Self::new(store, client)));
            }
            (None, None, None) if !local_test => return Ok(None),
            (None, None, None) => {}
            _ => {
                return Err(
                    "Configure both WEBHOOK_NTFY_PRIVATE_ORIGIN and WEBHOOK_NTFY_PRIVATE_TOKEN"
                        .into(),
                );
            }
        };
        let fixture = match env::var("WEBHOOK_NTFY_TEST_SERVER") {
            Ok(value) => Some(value),
            Err(env::VarError::NotPresent) => None,
            Err(error) => return Err(error.into()),
        };
        Ok(Some(Self::new(
            store,
            NtfyClient::pilot(fixture.as_deref())?,
        )))
    }

    pub(crate) fn new(store: PostgresWebhookStore, client: NtfyClient) -> Self {
        Self { store, client }
    }

    pub(crate) fn routes(&self) -> Router {
        Router::new()
            .route("/api/notifications", get(settings).post(update))
            .merge(rules::routes())
            .with_state(self.clone())
    }

    pub(crate) async fn run(self, mut shutdown: watch::Receiver<bool>) {
        let mut timer = time::interval(Duration::from_millis(500));
        timer.set_missed_tick_behavior(time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                _ = shutdown.changed() => return,
                _ = timer.tick() => {
                    let Ok(Some(job)) = self.store.claim_notification().await else { continue };
                    let content = if let Some(message) = job.message.as_deref() {
                        Some(("Webhook Inspector - Event matched", message))
                    } else {
                        notification_title(&job.kind).map(|title| (title, "Open Webhook Inspector to inspect the captured event."))
                    };
                    let sent = if let Some((title, message)) = content {
                        self.client.publish(&job.topic, title, message).await
                    } else {
                        false
                    };
                    if self.store.finish_notification(job.id, sent).await.is_err() {
                        eprintln!("Could not record the ntfy delivery outcome");
                    }
                }
            }
        }
    }
}

fn optional_env(name: &'static str) -> Result<Option<String>, Box<dyn std::error::Error>> {
    match env::var(name) {
        Ok(value) => Ok(Some(value)),
        Err(env::VarError::NotPresent) => Ok(None),
        Err(_) => Err(format!("{name} must be valid text").into()),
    }
}

fn notification_title(kind: &str) -> Option<&'static str> {
    match kind {
        "github_pr_opened" => Some("GitHub - Pull request opened"),
        "github_pr_merged" => Some("GitHub - Pull request merged"),
        "gitlab_mr_opened" => Some("GitLab - Merge request opened"),
        "gitlab_mr_merged" => Some("GitLab - Merge request merged"),
        _ => None,
    }
}

async fn settings(
    State(notifications): State<Notifications>,
    Extension(identity): Extension<VerifiedIdentity>,
) -> Result<Json<Settings>, StatusCode> {
    read_settings(&notifications, &identity).await
}

async fn read_settings(
    notifications: &Notifications,
    identity: &VerifiedIdentity,
) -> Result<Json<Settings>, StatusCode> {
    let settings = notifications
        .store
        .notification_settings(&identity.issuer, identity.subject)
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    Ok(Json(Settings {
        server: notifications.client.server().to_owned(),
        requires_account: notifications.client.requires_account(),
        topic: settings.topic,
        paired: settings.paired,
        events: settings.events,
    }))
}

async fn update(
    State(notifications): State<Notifications>,
    Extension(identity): Extension<VerifiedIdentity>,
    Json(action): Json<Action>,
) -> Result<Json<Settings>, StatusCode> {
    let store = &notifications.store;
    let issuer = &identity.issuer;
    let subject = identity.subject;
    let unavailable = |_| StatusCode::SERVICE_UNAVAILABLE;
    match action {
        Action::Create => store
            .create_notification_topic(issuer, subject)
            .await
            .map_err(unavailable)?,
        Action::SendCode => {
            let code = Uuid::new_v4().simple().to_string()[..8].to_owned();
            let topic = store
                .begin_notification_pairing(issuer, subject, &code)
                .await
                .map_err(unavailable)?
                .ok_or(StatusCode::TOO_MANY_REQUESTS)?;
            if !notifications
                .client
                .publish(
                    &topic,
                    "Webhook Inspector - Pair your phone",
                    &format!("Pairing code: {code}"),
                )
                .await
            {
                return Err(StatusCode::SERVICE_UNAVAILABLE);
            }
        }
        Action::Confirm { code } => {
            let code = code.trim();
            if code.len() != 8
                || !code.bytes().all(|byte| byte.is_ascii_hexdigit())
                || !store
                    .confirm_notification_pairing(
                        issuer,
                        subject,
                        &code.to_ascii_lowercase(),
                        identity.verified_totp,
                    )
                    .await
                    .map_err(unavailable)?
            {
                return Err(StatusCode::BAD_REQUEST);
            }
        }
        Action::Save { mut events } => {
            if events.len() > 4
                || events
                    .iter()
                    .any(|event| notification_title(event).is_none())
            {
                return Err(StatusCode::BAD_REQUEST);
            }
            events.sort_unstable();
            events.dedup();
            if !store
                .save_notification_events(issuer, subject, &events)
                .await
                .map_err(unavailable)?
            {
                return Err(StatusCode::CONFLICT);
            }
        }
        Action::Disconnect => store
            .disconnect_notifications(issuer, subject)
            .await
            .map_err(unavailable)?,
    }
    read_settings(&notifications, &identity).await
}
