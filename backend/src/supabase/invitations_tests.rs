use super::*;
use axum::{
    Json,
    body::{Body, to_bytes},
    http::{HeaderMap, Method, Request},
    routing::post,
};
use serde_json::{Value, json};
use tower::ServiceExt;

#[derive(Clone, Copy)]
struct Account {
    id: Uuid,
    session: Uuid,
    email: &'static str,
    verified_email: bool,
    totp: bool,
}

impl Account {
    fn new(email: &'static str) -> Self {
        Self {
            id: Uuid::new_v4(),
            session: Uuid::new_v4(),
            email,
            verified_email: true,
            totp: false,
        }
    }

    fn token(&self, issuer: &str) -> String {
        let mut amr = vec![json!({"method": "oauth"})];
        if self.totp {
            amr.push(json!({"method": "totp"}));
        }
        let payload = json!({
            "iss": issuer,
            "sub": self.id,
            "session_id": self.session,
            "aud": "authenticated",
            "role": "authenticated",
            "exp": i64::MAX,
            "aal": if self.totp { "aal2" } else { "aal1" },
            "amr": amr,
        });
        format!(
            "fixture.{}.signature",
            URL_SAFE_NO_PAD.encode(payload.to_string())
        )
    }
}

async fn send(app: &Router, method: Method, path: &str, session: &str, body: Value) -> Response {
    app.clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(path)
                .header("x-inspector-session", session)
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap()
}

async fn installation_status(app: &Router, session: &str) -> Value {
    let response = send(app, Method::GET, "/api/installation", session, Value::Null).await;
    assert_eq!(response.status(), StatusCode::OK);
    serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap()
}

async fn registration_epoch(app: &Router) -> Value {
    let response = send(
        app,
        Method::GET,
        "/api/session/registration-epoch",
        "",
        Value::Null,
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    let body: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 1024).await.unwrap()).unwrap();
    assert!(body["epoch"].is_i64());
    body
}

async fn register(app: &Router, session: &str, epoch: &Value) -> StatusCode {
    send(
        app,
        Method::POST,
        "/api/session/register",
        session,
        epoch.clone(),
    )
    .await
    .status()
}

async fn verify_personal_notifications(
    app: &Router,
    pool: &PgPool,
    messages: &mut tokio::sync::mpsc::UnboundedReceiver<Value>,
    [admin, admin_without_totp, other]: [&str; 3],
    environment: &Value,
) {
    let path = "/api/notifications";
    let change = |session, body| send(app, Method::POST, path, session, body);
    assert_eq!(
        send(app, Method::GET, path, admin_without_totp, Value::Null)
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    let created = change(admin, json!({"action":"create"})).await;
    assert_eq!(created.status(), StatusCode::OK);
    let settings: Value =
        serde_json::from_slice(&to_bytes(created.into_body(), 4096).await.unwrap()).unwrap();
    assert_eq!(settings["paired"], false);
    assert_eq!(settings["requires_account"], true);
    assert_eq!(settings["server"], "https://ntfy.example.test");
    assert!(settings.get("token").is_none());
    let separate = send(app, Method::GET, path, other, Value::Null).await;
    assert_eq!(separate.status(), StatusCode::OK);
    let other_settings: Value =
        serde_json::from_slice(&to_bytes(separate.into_body(), 4096).await.unwrap()).unwrap();
    assert!(other_settings["topic"].is_null());
    assert_eq!(
        change(admin, json!({"action":"send_code"})).await.status(),
        StatusCode::OK
    );
    let message = tokio::time::timeout(Duration::from_secs(5), messages.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(message["topic"], settings["topic"]);
    let code = message["message"]
        .as_str()
        .unwrap()
        .strip_prefix("Pairing code: ")
        .unwrap();
    let confirm = json!({"action":"confirm","code":code});
    assert_eq!(
        change(other, confirm.clone()).await.status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        change(admin, confirm.clone()).await.status(),
        StatusCode::OK
    );
    assert_eq!(
        change(admin, confirm).await.status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        change(
            admin,
            json!({"action":"save","events":["gitlab_mr_opened"]})
        )
        .await
        .status(),
        StatusCode::OK
    );

    let endpoint = send(
        app,
        Method::POST,
        "/api/endpoints",
        admin,
        json!({"name":"Notification test", "environment_id":environment}),
    )
    .await;
    assert_eq!(endpoint.status(), StatusCode::CREATED);
    let endpoint: Value =
        serde_json::from_slice(&to_bytes(endpoint.into_body(), 4096).await.unwrap()).unwrap();
    let key = endpoint["ingest_key"].as_str().unwrap();
    let outside: String = sqlx::query_scalar(
        "INSERT INTO webhook_endpoints (name, ingest_key) VALUES ('Outside notification scope', 'notification-outside') RETURNING ingest_key",
    ).fetch_one(pool).await.unwrap();
    for (key, action) in [(&*outside, "open"), (key, "merge"), (key, "open")] {
        let captured = app.clone().oneshot(Request::builder()
            .method(Method::POST)
            .uri(format!("/webhooks/{key}"))
            .header("x-gitlab-event", "Merge Request Hook")
            .body(Body::from(json!({"object_kind":"merge_request", "object_attributes":{"action":action,"title":"Private test title"}}).to_string())).unwrap()).await.unwrap();
        assert_eq!(captured.status(), StatusCode::ACCEPTED);
    }
    let delivered = tokio::time::timeout(Duration::from_secs(5), messages.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(delivered["topic"], settings["topic"]);
    assert_eq!(delivered["title"], "GitLab - Merge request opened");
    assert!(!delivered.to_string().contains("Private test title"));
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM webhook_ntfy_jobs")
        .fetch_one(pool)
        .await
        .unwrap();
    assert_eq!(count, 1);
    let sample_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM webhook_events WHERE endpoint_id = $1 ORDER BY received_at DESC LIMIT 1",
    )
    .bind(endpoint["id"].as_str().unwrap().parse::<Uuid>().unwrap())
    .fetch_one(pool)
    .await
    .unwrap();
    verify_notification_rules(
        app,
        pool,
        messages,
        [admin, other],
        environment,
        key,
        sample_id,
    )
    .await;
    assert_eq!(
        change(admin, json!({"action":"disconnect"})).await.status(),
        StatusCode::OK
    );
}

async fn post_rule_fixture(app: &Router, key: &str, gitlab: bool, body: Value) {
    let mut request = Request::builder()
        .method(Method::POST)
        .uri(format!("/webhooks/{key}"));
    if gitlab {
        request = request.header("x-gitlab-event", "Merge Request Hook");
    }
    let response = app
        .clone()
        .oneshot(request.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::ACCEPTED);
}

async fn verify_notification_rules(
    app: &Router,
    pool: &PgPool,
    messages: &mut tokio::sync::mpsc::UnboundedReceiver<Value>,
    [admin, other]: [&str; 2],
    environment: &Value,
    gitlab_key: &str,
    gitlab_sample: Uuid,
) {
    let gitlab_body = json!({"object_kind":"merge_request","object_attributes":{"action":"open","title":"Private fixture title"}});
    let gitlab_path = format!("/api/events/{gitlab_sample}/notification-rules");
    let gitlab_rule = json!({"path":["object_attributes","action"],"expected":"open","message":"GitLab rule matched"});
    assert_eq!(
        send(app, Method::POST, &gitlab_path, other, gitlab_rule.clone())
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        send(app, Method::POST, &gitlab_path, admin, gitlab_rule)
            .await
            .status(),
        StatusCode::CREATED
    );
    assert_eq!(
        send(
            app,
            Method::POST,
            &gitlab_path,
            admin,
            json!({"path":["missing"],"expected":false,"message":"Never applies"})
        )
        .await
        .status(),
        StatusCode::BAD_REQUEST
    );

    let stripe = send(
        app,
        Method::POST,
        "/api/endpoints",
        admin,
        json!({"name":"Stripe rule test","environment_id":environment}),
    )
    .await;
    assert_eq!(stripe.status(), StatusCode::CREATED);
    let stripe: Value =
        serde_json::from_slice(&to_bytes(stripe.into_body(), 4096).await.unwrap()).unwrap();
    let stripe_key = stripe["ingest_key"].as_str().unwrap();
    let stripe_body = json!({"type":"payment_intent.payment_failed","data":{"object":{"client_secret":"private_test_secret"}}});
    post_rule_fixture(app, stripe_key, false, stripe_body.clone()).await;
    let sample: Uuid = sqlx::query_scalar(
        "SELECT id FROM webhook_events WHERE endpoint_id = $1 ORDER BY received_at DESC LIMIT 1",
    )
    .bind(stripe["id"].as_str().unwrap().parse::<Uuid>().unwrap())
    .fetch_one(pool)
    .await
    .unwrap();
    let stripe_path = format!("/api/events/{sample}/notification-rules");
    let stripe_rule = json!({"path":["type"], "expected":"payment_intent.payment_failed", "message":"Stripe rule matched"});
    let created = send(app, Method::POST, &stripe_path, admin, stripe_rule.clone()).await;
    assert_eq!(created.status(), StatusCode::CREATED);
    let created: Value =
        serde_json::from_slice(&to_bytes(created.into_body(), 4096).await.unwrap()).unwrap();
    let repeated = send(app, Method::POST, &stripe_path, admin, stripe_rule).await;
    assert_eq!(repeated.status(), StatusCode::CREATED);
    let repeated: Value =
        serde_json::from_slice(&to_bytes(repeated.into_body(), 4096).await.unwrap()).unwrap();
    assert_eq!(created["id"], repeated["id"]);
    let list = send(
        app,
        Method::GET,
        "/api/notifications/rules",
        admin,
        Value::Null,
    )
    .await;
    let list: Value =
        serde_json::from_slice(&to_bytes(list.into_body(), 8192).await.unwrap()).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 2);

    post_rule_fixture(app, gitlab_key, true, gitlab_body).await;
    post_rule_fixture(
        app,
        stripe_key,
        false,
        json!({"type":"payment_intent.succeeded"}),
    )
    .await;
    post_rule_fixture(app, gitlab_key, false, stripe_body.clone()).await;
    post_rule_fixture(app, stripe_key, false, stripe_body.clone()).await;
    for expected in ["GitLab rule matched", "Stripe rule matched"] {
        let message = tokio::time::timeout(Duration::from_secs(5), messages.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(message["message"], expected);
        assert!(!message.to_string().contains("private_test_secret"));
    }
    let setting_path = format!(
        "/api/notifications/rules/{}",
        created["id"].as_str().unwrap()
    );
    assert_eq!(
        send(
            app,
            Method::PUT,
            &setting_path,
            other,
            json!({"enabled":false})
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        send(
            app,
            Method::PUT,
            &setting_path,
            admin,
            json!({"enabled":false})
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    post_rule_fixture(app, stripe_key, false, stripe_body).await;
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM webhook_ntfy_jobs")
        .fetch_one(pool)
        .await
        .unwrap();
    assert_eq!(count, 3);
}

async fn verify_live_member_edit(
    app: &Router,
    pool: &PgPool,
    [admin, admin_without_totp, developer]: [&str; 3],
    member_path: &str,
    [initial_environment, replacement_environment]: [&Value; 2],
) {
    let mut events = Vec::new();
    for environment in [initial_environment, replacement_environment] {
        let key = Uuid::new_v4().simple().to_string();
        let endpoint = sqlx::query_scalar::<_, Uuid>(
            "INSERT INTO webhook_endpoints (name, ingest_key, environment_id)
             VALUES ('Member edit fixture', $1, $2) RETURNING id",
        )
        .bind(&key)
        .bind(serde_json::from_value::<Uuid>(environment.clone()).unwrap())
        .fetch_one(pool)
        .await
        .unwrap();
        let event = sqlx::query_scalar::<_, Uuid>(
            "INSERT INTO webhook_events (endpoint_id, method, request_target, headers, body)
             VALUES ($1, 'POST', '/fixture', '[]', 'test') RETURNING id",
        )
        .bind(endpoint)
        .fetch_one(pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO webhook_forward_destinations (endpoint_id, url, enabled) VALUES ($1, 'https://receiver.example.test/webhooks', true)")
            .bind(endpoint)
            .execute(pool)
            .await
            .unwrap();
        events.push((endpoint, event, key));
    }

    let update = json!({"role":"maintainer","environment_ids":[replacement_environment]});
    for session in [admin_without_totp, developer] {
        assert_eq!(
            send(app, Method::PUT, member_path, session, update.clone())
                .await
                .status(),
            StatusCode::FORBIDDEN
        );
    }
    for (shifted, (visible, hidden)) in [(false, (0, 1)), (true, (1, 0))] {
        if shifted {
            assert_eq!(
                send(app, Method::PUT, member_path, admin, update.clone())
                    .await
                    .status(),
                StatusCode::NO_CONTENT
            );
        }
        let visible_event = events[visible].1;
        let hidden_event = events[hidden].1;
        let response = send(app, Method::GET, "/api/events", developer, Value::Null).await;
        assert_eq!(response.status(), StatusCode::OK);
        let history: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
        assert_eq!(history["events"].as_array().unwrap().len(), 1);
        assert_eq!(history["events"][0]["id"], json!(visible_event));
        for (event, status) in [
            (visible_event, StatusCode::OK),
            (hidden_event, StatusCode::NOT_FOUND),
        ] {
            for suffix in ["", "/body"] {
                let path = format!("/api/events/{event}{suffix}");
                assert_eq!(
                    send(app, Method::GET, &path, developer, Value::Null)
                        .await
                        .status(),
                    status
                );
            }
        }
        let endpoint = json!({"name":"New capture from open session", "environment_id": if shifted { replacement_environment } else { initial_environment }});
        let expected = if shifted {
            StatusCode::CREATED
        } else {
            StatusCode::NOT_FOUND
        };
        assert_eq!(
            send(app, Method::POST, "/api/endpoints", developer, endpoint)
                .await
                .status(),
            expected
        );
        let replay_key = Uuid::new_v4();
        for (event, status) in [
            (
                visible_event,
                if shifted {
                    StatusCode::ACCEPTED
                } else {
                    StatusCode::NOT_FOUND
                },
            ),
            (hidden_event, StatusCode::NOT_FOUND),
        ] {
            for _ in 0..2 {
                assert_eq!(
                    send(
                        app,
                        Method::POST,
                        &format!("/api/events/{event}/replay"),
                        developer,
                        json!({"replay_key":replay_key})
                    )
                    .await
                    .status(),
                    status
                );
            }
        }
    }
    assert_eq!(
        send(
            app,
            Method::PUT,
            member_path,
            admin,
            json!({"role":"developer","environment_ids":["00000000-0000-4000-8000-000000000003"]})
        )
        .await
        .status(),
        StatusCode::BAD_REQUEST
    );

    let audit = sqlx::query_as::<_, (String, String, Vec<Uuid>, Vec<Uuid>)>(
        "SELECT previous_role, new_role, previous_environment_ids, new_environment_ids
         FROM webhook_audit_log WHERE action = 'member_access_updated' AND resource_id = $1",
    )
    .bind(Uuid::parse_str(member_path.rsplit('/').next().unwrap()).unwrap())
    .fetch_all(pool)
    .await
    .unwrap();
    let initial = serde_json::from_value::<Uuid>(initial_environment.clone()).unwrap();
    let replacement = serde_json::from_value::<Uuid>(replacement_environment.clone()).unwrap();
    assert_eq!(
        audit,
        vec![(
            "developer".into(),
            "maintainer".into(),
            vec![initial],
            vec![replacement]
        )]
    );
    let downloads: Vec<Uuid> = sqlx::query_scalar(
        "SELECT resource_id FROM webhook_audit_log WHERE action = 'payload_downloaded' ORDER BY occurred_at",
    )
    .fetch_all(pool)
    .await
    .unwrap();
    assert_eq!(downloads, vec![events[0].1, events[1].1]);
    let created: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM webhook_audit_log WHERE action = 'endpoint_created'",
    )
    .fetch_one(pool)
    .await
    .unwrap();
    assert_eq!(created, 1);
    let replays: Vec<Uuid> = sqlx::query_scalar(
        "SELECT resource_id FROM webhook_audit_log WHERE action = 'replay_requested'",
    )
    .fetch_all(pool)
    .await
    .unwrap();
    assert_eq!(replays, vec![events[1].1]);

    for (index, expected) in [(0, StatusCode::NOT_FOUND), (1, StatusCode::OK)] {
        let (endpoint, _, key) = &events[index];
        assert_eq!(
            send(
                app,
                Method::POST,
                &format!("/api/endpoints/{endpoint}/rotate-key"),
                developer,
                json!({"current_key": key})
            )
            .await
            .status(),
            expected
        );
    }
    let audit_path = format!("{}/audit", member_path.split("/members/").next().unwrap());
    for session in [admin_without_totp, developer] {
        assert_eq!(
            send(app, Method::GET, &audit_path, session, Value::Null)
                .await
                .status(),
            StatusCode::FORBIDDEN
        );
    }
    let foreign_audit = "/api/organizations/00000000-0000-4000-8000-000000000001/audit";
    assert_eq!(
        send(app, Method::GET, foreign_audit, admin, Value::Null)
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    let response = send(app, Method::GET, &audit_path, admin, Value::Null).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["cache-control"], "no-store");
    let audit: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 8192).await.unwrap()).unwrap();
    let entries = audit["entries"].as_array().unwrap();
    assert!(
        entries
            .iter()
            .any(|entry| entry["action"] == "member_access_updated"
                && entry["previous_role"] == "developer"
                && entry["new_role"] == "maintainer")
    );
    let rotations: Vec<_> = entries
        .iter()
        .filter(|entry| entry["action"] == "endpoint_rotated")
        .collect();
    assert_eq!(rotations.len(), 1);
    assert_eq!(rotations[0]["resource_id"], json!(events[1].0));
    assert!(!audit.to_string().contains(&events[1].2));
}

#[tokio::test]
#[ignore = "requires TEST_DATABASE_URL for a disposable PostgreSQL database"]
async fn invited_first_administrator_creates_a_project_only_after_totp() {
    let mut database = reqwest::Url::parse(&env::var("TEST_DATABASE_URL").unwrap()).unwrap();
    let root = PgPool::connect(database.as_str()).await.unwrap();
    let schema = format!("invitation_{}", Uuid::new_v4().simple());
    // The schema identifier is generated locally from a UUID.
    sqlx::query(sqlx::AssertSqlSafe(format!("CREATE SCHEMA {schema}")))
        .execute(&root)
        .await
        .unwrap();
    database
        .query_pairs_mut()
        .append_pair("options", &format!("-csearch_path={schema}"));
    let pool = PgPool::connect(database.as_str()).await.unwrap();
    sqlx::migrate::Migrator::new(std::path::Path::new("migrations"))
        .await
        .unwrap()
        .run(&pool)
        .await
        .unwrap();

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let issuer = format!("http://{}/auth/v1", listener.local_addr().unwrap());
    let owner = Account::new("owner@example.test");
    let owner_totp = Account {
        totp: true,
        ..owner
    };
    let owner_pending = Account {
        session: Uuid::new_v4(),
        ..owner
    };
    let owner_fresh = Account {
        session: Uuid::new_v4(),
        ..owner_totp
    };
    let candidate = Account::new("admin@example.test");
    let candidate_totp = Account {
        totp: true,
        ..candidate
    };
    let unrelated = Account::new("unrelated@example.test");
    let unrelated_totp = Account {
        totp: true,
        ..unrelated
    };
    let developer = Account::new("developer@example.test");
    let same_email = Account::new("admin@example.test");
    let same_email_totp = Account {
        totp: true,
        ..same_email
    };
    let unconfirmed = Account {
        verified_email: false,
        ..Account::new("admin@example.test")
    };
    let owner_token = owner.token(&issuer);
    let owner_totp_token = owner_totp.token(&issuer);
    let candidate_token = candidate.token(&issuer);
    let candidate_totp_token = candidate_totp.token(&issuer);
    let unrelated_token = unrelated.token(&issuer);
    let unrelated_totp_token = unrelated_totp.token(&issuer);
    let developer_token = developer.token(&issuer);
    let same_email_token = same_email.token(&issuer);
    let unconfirmed_token = unconfirmed.token(&issuer);
    let users: Vec<_> = [
        owner,
        owner_totp,
        owner_pending,
        owner_fresh,
        candidate,
        candidate_totp,
        unrelated,
        unrelated_totp,
        developer,
        same_email,
        same_email_totp,
        unconfirmed,
    ]
    .into_iter()
    .map(|account| {
        (
            format!("Bearer {}", account.token(&issuer)),
            json!({
                "id": account.id,
                "app_metadata": {"providers":["github"]},
                "email": account.email,
                "email_confirmed_at": account.verified_email.then_some("2026-01-01T00:00:00Z"),
                    "identities": [{"provider": "github", "identity_data":{
                        "email": account.email, "email_verified": account.verified_email
                    }}],
            }),
        )
    })
    .collect();
    let (notifications_sent, mut notifications_received) = tokio::sync::mpsc::unbounded_channel();
    let publisher_token = concat!("tk_", "fixture000", "fixture000", "fixture00");
    let provider = Router::new()
        .route(
            "/",
            post(move |headers: HeaderMap, Json(message): Json<Value>| {
                let sender = notifications_sent.clone();
                async move {
                    if !headers
                        .get("authorization")
                        .and_then(|value| value.to_str().ok())
                        .and_then(|value| value.strip_prefix("Bearer "))
                        .is_some_and(|token| token == publisher_token)
                    {
                        return StatusCode::FORBIDDEN;
                    }
                    sender.send(message).unwrap();
                    StatusCode::OK
                }
            }),
        )
        .route(
            "/auth/v1/user",
            get(move |headers: HeaderMap| {
                let users = users.clone();
                async move {
                    let bearer = headers
                        .get("authorization")
                        .and_then(|value| value.to_str().ok());
                    match users
                        .into_iter()
                        .find(|(token, _)| Some(token.as_str()) == bearer)
                    {
                        Some((_, user)) => Json(user).into_response(),
                        None => StatusCode::UNAUTHORIZED.into_response(),
                    }
                }
            }),
        );
    let server = tokio::spawn(async move { axum::serve(listener, provider).await.unwrap() });
    let (issued, bootstrap) = sqlx::query_as::<_, (String, String)>(
        "SELECT status, invitation_token FROM webhook_issue_owner_bootstrap($1, $2)",
    )
    .bind(&issuer)
    .bind(owner.email)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(issued, "created");
    let auth = SupabaseAuth {
        client: reqwest::Client::new(),
        issuer: issuer.clone(),
        key: "sb_publishable_fixture".parse().unwrap(),
        pool: pool.clone(),
        email_password_enabled: false,
    };
    let store = PostgresWebhookStore::new(pool.clone());
    let delivery = webhook_core::delivery::DeliveryService::new(
        std::sync::Arc::new(store.clone()),
        std::sync::Arc::new(webhook_infra::delivery::HttpDelivery::from_allowlist("").unwrap()),
    );
    let notifications = crate::notifications::Notifications::new(
        store.clone(),
        webhook_infra::ntfy::NtfyClient::private(
            "https://ntfy.example.test",
            Some(issuer.strip_suffix("/auth/v1").unwrap()),
            publisher_token,
        )
        .unwrap(),
    );
    let (notify_stop, notify_receiver) = tokio::sync::watch::channel(false);
    let notify_worker = tokio::spawn(notifications.clone().run(notify_receiver));
    let capture_store = store.clone().with_notifications();
    let app = auth
        .protect(
            crate::organization::routes(store.clone())
                .merge(crate::inspection::operator_routes(store))
                .merge(crate::delivery::routes(delivery))
                .merge(notifications.routes()),
        )
        .merge(crate::capture::routes(capture_store, 4096, None));

    let accept = "/api/invitations/accept";
    assert_eq!(
        send(
            &app,
            Method::GET,
            "/api/installation",
            &owner_totp_token,
            Value::Null
        )
        .await
        .status(),
        StatusCode::UNAUTHORIZED
    );
    let epoch = registration_epoch(&app).await;
    for session in [
        &owner_token,
        &candidate_token,
        &unrelated_token,
        &developer_token,
        &same_email_token,
        &unconfirmed_token,
    ] {
        assert_eq!(
            register(&app, session, &epoch).await,
            StatusCode::NO_CONTENT
        );
    }
    let bootstrap = json!({"token":bootstrap});
    assert_eq!(
        send(
            &app,
            Method::POST,
            accept,
            &unrelated_token,
            bootstrap.clone()
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        send(&app, Method::POST, accept, &owner_token, bootstrap.clone())
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        send(&app, Method::POST, accept, &owner_token, bootstrap)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );

    let organization = json!({"name":"Fixture organization","email":"ADMIN@example.test"});
    let project = json!({"organization_name":"Fixture organization","project_name":"First project","name":"Test"});
    let owner_probe = send(&app, Method::GET, "/api/session", &owner_token, Value::Null).await;
    assert_eq!(owner_probe.headers()["x-inspector-access"], "mfa-required");
    assert_eq!(
        send(
            &app,
            Method::POST,
            "/api/organizations",
            &owner_token,
            organization.clone()
        )
        .await
        .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        send(
            &app,
            Method::POST,
            "/api/organizations",
            &candidate_totp_token,
            organization.clone()
        )
        .await
        .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        send(
            &app,
            Method::GET,
            "/api/session",
            &owner_totp_token,
            Value::Null
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    let created = send(
        &app,
        Method::POST,
        "/api/organizations",
        &owner_totp_token,
        organization,
    )
    .await;
    assert_eq!(created.status(), StatusCode::CREATED);
    let invitation: Value =
        serde_json::from_slice(&to_bytes(created.into_body(), 4096).await.unwrap()).unwrap();
    let owner_organizations = "/api/installation/organizations";
    for session in [&owner_token, &candidate_totp_token] {
        assert_eq!(
            send(&app, Method::GET, owner_organizations, session, Value::Null)
                .await
                .status(),
            StatusCode::FORBIDDEN
        );
    }
    let owned = send(
        &app,
        Method::GET,
        owner_organizations,
        &owner_totp_token,
        Value::Null,
    )
    .await;
    assert_eq!(owned.status(), StatusCode::OK);
    let owned: Value =
        serde_json::from_slice(&to_bytes(owned.into_body(), 4096).await.unwrap()).unwrap();
    assert!(owned.as_array().unwrap().contains(&json!({
        "id": invitation["organization_id"],
        "name": "Fixture organization",
        "has_administrator": false,
        "invitation_pending": true,
        "reissue_email": "admin@example.test"
    })));
    let reissued = send(
        &app,
        Method::POST,
        "/api/installation/reissue-initial-invitation",
        &owner_totp_token,
        json!({"name": "Fixture organization", "email": "admin@example.test"}),
    )
    .await;
    assert_eq!(reissued.status(), StatusCode::CREATED);
    let reissued: Value =
        serde_json::from_slice(&to_bytes(reissued.into_body(), 4096).await.unwrap()).unwrap();
    assert_eq!(reissued["organization_id"], invitation["organization_id"]);
    assert_ne!(reissued["invitation_token"], invitation["invitation_token"]);
    assert_eq!(
        send(
            &app,
            Method::POST,
            accept,
            &candidate_token,
            json!({"token": invitation["invitation_token"]})
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    let token = json!({"token":reissued["invitation_token"]});
    assert_eq!(
        send(
            &app,
            Method::POST,
            "/api/environments",
            &owner_totp_token,
            project.clone()
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    for session in [&unrelated_token, &unconfirmed_token] {
        assert_eq!(
            send(
                &app,
                Method::POST,
                "/api/invitations/accept",
                session,
                token.clone()
            )
            .await
            .status(),
            StatusCode::NOT_FOUND
        );
    }
    let (first, second) = tokio::join!(
        send(
            &app,
            Method::POST,
            "/api/invitations/accept",
            &candidate_token,
            token.clone()
        ),
        send(
            &app,
            Method::POST,
            "/api/invitations/accept",
            &candidate_token,
            token.clone()
        ),
    );
    let mut statuses = [first.status(), second.status()];
    statuses.sort_unstable();
    assert_eq!(statuses, [StatusCode::NO_CONTENT, StatusCode::CONFLICT]);
    let owned = send(
        &app,
        Method::GET,
        owner_organizations,
        &owner_totp_token,
        Value::Null,
    )
    .await;
    assert_eq!(owned.status(), StatusCode::OK);
    let owned: Value =
        serde_json::from_slice(&to_bytes(owned.into_body(), 4096).await.unwrap()).unwrap();
    assert!(owned.as_array().unwrap().contains(&json!({
        "id": invitation["organization_id"],
        "name": "Fixture organization",
        "has_administrator": true,
        "invitation_pending": false,
        "reissue_email": null
    })));
    assert_eq!(
        send(
            &app,
            Method::POST,
            "/api/invitations/accept",
            &same_email_token,
            token.clone()
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    let candidate_probe = send(
        &app,
        Method::GET,
        "/api/session",
        &candidate_token,
        Value::Null,
    )
    .await;
    assert_eq!(candidate_probe.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        candidate_probe.headers()["x-inspector-access"],
        "mfa-required"
    );
    assert_eq!(
        send(
            &app,
            Method::POST,
            "/api/environments",
            &candidate_token,
            project.clone()
        )
        .await
        .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        installation_status(&app, &owner_totp_token).await,
        json!({"can_create_organization": true, "organizations": []})
    );
    assert_eq!(
        installation_status(&app, &candidate_token).await,
        json!({"can_create_organization": false, "organizations": []})
    );
    assert_eq!(
        installation_status(&app, &candidate_totp_token).await,
        json!({
            "can_create_organization": false,
            "organizations": [{
                "id": invitation["organization_id"],
                "name": "Fixture organization",
                "can_manage_projects": true
            }]
        })
    );
    sqlx::query(
        "INSERT INTO webhook_organization_memberships (issuer, subject, organization_id, role)
         SELECT issuer, $2, organization_id, 'maintainer'
         FROM webhook_organization_memberships WHERE subject = $1",
    )
    .bind(candidate.id)
    .bind(unrelated.id)
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(
        installation_status(&app, &unrelated_token).await,
        json!({
            "can_create_organization": false,
            "organizations": [{
                "id": invitation["organization_id"],
                "name": "Fixture organization",
                "can_manage_projects": false
            }]
        })
    );
    let created_project = send(
        &app,
        Method::POST,
        "/api/environments",
        &candidate_totp_token,
        project,
    )
    .await;
    assert_eq!(created_project.status(), StatusCode::OK);
    let environment: Value =
        serde_json::from_slice(&to_bytes(created_project.into_body(), 4096).await.unwrap())
            .unwrap();
    assert_eq!(environment["project_name"], "First project");
    assert_eq!(
        environment["organization_id"],
        invitation["organization_id"]
    );
    let production = send(
            &app,
            Method::POST,
            "/api/environments",
            &candidate_totp_token,
            json!({"organization_name":"Fixture organization","project_name":"First project","name":"Production"}),
        )
        .await;
    assert_eq!(production.status(), StatusCode::OK);
    let production: Value =
        serde_json::from_slice(&to_bytes(production.into_body(), 4096).await.unwrap()).unwrap();
    let organization_id = invitation["organization_id"].as_str().unwrap();
    let invitations_path = format!("/api/organizations/{organization_id}/invitations");
    let members_path = format!("/api/organizations/{organization_id}/members");
    let invite_developer = json!({
        "email":"developer@example.test",
        "role":"developer",
        "environment_ids":[environment["id"]]
    });
    for session in [&owner_totp_token, &candidate_token, &unrelated_token] {
        assert_eq!(
            send(
                &app,
                Method::POST,
                &invitations_path,
                session,
                invite_developer.clone()
            )
            .await
            .status(),
            StatusCode::FORBIDDEN,
        );
    }
    let mut wrong_scope = invite_developer.clone();
    wrong_scope["environment_ids"] = json!([Uuid::nil()]);
    assert_eq!(
        send(
            &app,
            Method::POST,
            &invitations_path,
            &candidate_totp_token,
            wrong_scope
        )
        .await
        .status(),
        StatusCode::BAD_REQUEST,
    );
    let invited = send(
        &app,
        Method::POST,
        &invitations_path,
        &candidate_totp_token,
        invite_developer.clone(),
    )
    .await;
    assert_eq!(invited.status(), StatusCode::CREATED);
    let member_link: Value =
        serde_json::from_slice(&to_bytes(invited.into_body(), 4096).await.unwrap()).unwrap();
    let member_token = json!({"token": member_link["invitation_token"]});
    assert_eq!(
        send(
            &app,
            Method::POST,
            &invitations_path,
            &candidate_totp_token,
            invite_developer.clone()
        )
        .await
        .status(),
        StatusCode::CONFLICT,
    );
    for (session, status) in [
        (&unrelated_token, StatusCode::NOT_FOUND),
        (&developer_token, StatusCode::NO_CONTENT),
        (&developer_token, StatusCode::CONFLICT),
    ] {
        assert_eq!(
            send(&app, Method::POST, accept, session, member_token.clone())
                .await
                .status(),
            status,
        );
    }
    let response = send(
        &app,
        Method::GET,
        "/api/environments",
        &developer_token,
        Value::Null,
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    let scope: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
    assert_eq!(scope["environments"].as_array().unwrap().len(), 1);
    assert_eq!(scope["environments"][0]["id"], environment["id"]);
    let members = send(
        &app,
        Method::GET,
        &members_path,
        &candidate_totp_token,
        Value::Null,
    )
    .await;
    assert_eq!(members.status(), StatusCode::OK);
    let members: Value =
        serde_json::from_slice(&to_bytes(members.into_body(), 4096).await.unwrap()).unwrap();
    assert!(members["members"].as_array().unwrap().iter().any(|entry| {
        entry["email"] == developer.email
            && entry["role"] == "developer"
            && entry["environment_ids"] == json!([environment["id"]])
    }));
    verify_live_member_edit(
        &app,
        &pool,
        [&candidate_totp_token, &candidate_token, &developer_token],
        &format!("{members_path}/{}", developer.id),
        [&environment["id"], &production["id"]],
    )
    .await;
    assert_eq!(
        send(
            &app,
            Method::POST,
            &format!("{members_path}/{}/revoke", candidate.id),
            &candidate_totp_token,
            Value::Null
        )
        .await
        .status(),
        StatusCode::FORBIDDEN,
    );
    assert_eq!(
        send(
            &app,
            Method::POST,
            &format!("{members_path}/{}/revoke", developer.id),
            &candidate_totp_token,
            Value::Null
        )
        .await
        .status(),
        StatusCode::NO_CONTENT,
    );
    assert_eq!(
        send(
            &app,
            Method::GET,
            "/api/session",
            &developer_token,
            Value::Null
        )
        .await
        .status(),
        StatusCode::FORBIDDEN,
    );
    assert_eq!(
        send(&app, Method::POST, accept, &developer_token, member_token)
            .await
            .status(),
        StatusCode::NOT_FOUND,
    );
    let pending = send(
        &app,
        Method::POST,
        &invitations_path,
        &candidate_totp_token,
        invite_developer,
    )
    .await;
    assert_eq!(pending.status(), StatusCode::CREATED);
    let pending: Value =
        serde_json::from_slice(&to_bytes(pending.into_body(), 4096).await.unwrap()).unwrap();
    let pending_token = json!({"token": pending["invitation_token"]});
    let members = send(
        &app,
        Method::GET,
        &members_path,
        &candidate_totp_token,
        Value::Null,
    )
    .await;
    let members: Value =
        serde_json::from_slice(&to_bytes(members.into_body(), 4096).await.unwrap()).unwrap();
    let pending_id = members["invitations"][0]["id"].as_str().unwrap();
    let cancel = format!("{invitations_path}/{pending_id}/revoke");
    assert_eq!(
        send(
            &app,
            Method::POST,
            &cancel,
            &candidate_totp_token,
            Value::Null
        )
        .await
        .status(),
        StatusCode::NO_CONTENT,
    );
    assert_eq!(
        send(&app, Method::POST, accept, &developer_token, pending_token)
            .await
            .status(),
        StatusCode::NOT_FOUND,
    );
    assert_eq!(
        send(
            &app,
            Method::POST,
            "/api/invitations/accept",
            &candidate_totp_token,
            token.clone()
        )
        .await
        .status(),
        StatusCode::CONFLICT
    );
    sqlx::query(
        "UPDATE webhook_organization_invitations
         SET expires_at = now() - interval '1 minute' WHERE accepted_by = $1",
    )
    .bind(candidate.id)
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(
        send(
            &app,
            Method::POST,
            "/api/invitations/accept",
            &candidate_token,
            token.clone()
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    sqlx::query(
        "UPDATE webhook_organization_invitations
         SET expires_at = now() + interval '1 minute' WHERE accepted_by = $1",
    )
    .bind(candidate.id)
    .execute(&pool)
    .await
    .unwrap();
    verify_personal_notifications(
        &app,
        &pool,
        &mut notifications_received,
        [&candidate_totp_token, &candidate_token, &unrelated_token],
        &environment["id"],
    )
    .await;
    sqlx::query("DELETE FROM webhook_organization_memberships WHERE subject = $1")
        .bind(candidate.id)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        send(
            &app,
            Method::POST,
            "/api/invitations/accept",
            &candidate_token,
            token
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    let recovery_path = "/api/installation/recover-organization";
    let recovery = json!({"name":"Fixture organization", "email": unrelated.email, "reason":"administrator_departed", "representative_authorized": true});
    assert_eq!(
        send(
            &app,
            Method::POST,
            recovery_path,
            &owner_token,
            recovery.clone()
        )
        .await
        .status(),
        StatusCode::FORBIDDEN
    );
    let response = send(
        &app,
        Method::POST,
        recovery_path,
        &owner_totp_token,
        recovery.clone(),
    )
    .await;
    assert_eq!(response.status(), StatusCode::CREATED);
    let data: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
    let recovery_token = json!({"token":data["invitation_token"]});
    assert_eq!(
        send(
            &app,
            Method::POST,
            accept,
            &owner_totp_token,
            recovery_token.clone()
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        send(&app, Method::POST, accept, &unrelated_token, recovery_token)
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        send(
            &app,
            Method::POST,
            recovery_path,
            &owner_totp_token,
            recovery
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    let audit_path = format!("/api/organizations/{organization_id}/audit");
    for session in [&owner_totp_token, &unrelated_token] {
        assert_eq!(
            send(&app, Method::GET, &audit_path, session, Value::Null)
                .await
                .status(),
            StatusCode::FORBIDDEN
        );
    }
    let response = send(
        &app,
        Method::GET,
        &audit_path,
        &unrelated_totp_token,
        Value::Null,
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    let audit: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 16_384).await.unwrap()).unwrap();
    assert!(
        audit["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["action"] == "organization_recovered"
                && entry["recovery_reason"] == "administrator_departed"
                && entry["actor_id"] == json!(unrelated.id))
    );
    sqlx::query("INSERT INTO webhook_organization_memberships (issuer, subject, organization_id, role) VALUES ($1, $2, $3, 'maintainer')")
        .bind(&issuer).bind(owner.id).bind(Uuid::parse_str(organization_id).unwrap())
        .execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO webhook_environment_grants (issuer, subject, organization_id, environment_id) VALUES ($1, $2, $3, $4)")
        .bind(&issuer).bind(owner.id).bind(Uuid::parse_str(organization_id).unwrap())
        .bind(serde_json::from_value::<Uuid>(environment["id"].clone()).unwrap())
        .execute(&pool).await.unwrap();
    let owner_recovered: String =
        sqlx::query_scalar("SELECT webhook_recover_installation_owner($1, $2, $3)")
            .bind(&issuer)
            .bind(owner.id)
            .bind(same_email.id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(owner_recovered, "recovered");
    let new_epoch = registration_epoch(&app).await;
    assert_ne!(epoch, new_epoch);
    assert_eq!(
        register(&app, &owner_pending.token(&issuer), &epoch).await,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        register(&app, &owner_totp_token, &new_epoch).await,
        StatusCode::UNAUTHORIZED
    );
    for session in [&owner_token, &owner_totp_token] {
        assert_eq!(
            send(&app, Method::GET, "/api/events", session, Value::Null)
                .await
                .status(),
            StatusCode::UNAUTHORIZED
        );
    }
    let owner_fresh = owner_fresh.token(&issuer);
    assert_eq!(
        register(&app, &owner_fresh, &new_epoch).await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        installation_status(&app, &owner_fresh).await["can_create_organization"],
        false
    );
    assert_eq!(
        send(&app, Method::GET, "/api/events", &owner_fresh, Value::Null)
            .await
            .status(),
        StatusCode::OK
    );
    let replacement = same_email_totp.token(&issuer);
    assert_eq!(
        installation_status(&app, &replacement).await,
        json!({"can_create_organization":true,"organizations":[]})
    );
    assert_eq!(
        send(
            &app,
            Method::POST,
            "/api/session/revoke",
            &owner_fresh,
            Value::Null
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        send(&app, Method::GET, "/api/events", &owner_fresh, Value::Null)
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let _ = notify_stop.send(true);
    notify_worker.await.unwrap();
    server.abort();
    pool.close().await;
    sqlx::query(sqlx::AssertSqlSafe(format!("DROP SCHEMA {schema} CASCADE")))
        .execute(&root)
        .await
        .unwrap();
}
