use std::{env, time::Duration};

use axum::{
    Extension, Router,
    extract::{Request, State},
    http::StatusCode,
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Deserialize;
use sqlx::PgPool;
use uuid::Uuid;
use webhook_core::installation::InstallationStore;
use webhook_infra::{access::with_actor, postgres::PostgresWebhookStore};

mod sessions;

#[derive(Clone)]
pub(crate) struct SupabaseAuth {
    client: reqwest::Client,
    issuer: String,
    key: reqwest::header::HeaderValue,
    pool: PgPool,
    email_password_enabled: bool,
}

#[derive(Deserialize)]
struct Claims {
    iss: String,
    sub: Uuid,
    session_id: Uuid,
    aud: String,
    role: String,
    aal: String,
    amr: Vec<Method>,
    exp: i64,
}

#[derive(Deserialize)]
struct Method {
    method: String,
}

#[derive(Deserialize)]
struct User {
    id: Uuid,
    app_metadata: AppMetadata,
    email: Option<String>,
    email_confirmed_at: Option<String>,
    #[serde(default)]
    identities: Vec<ProviderIdentity>,
}

#[derive(Deserialize)]
struct ProviderIdentity {
    provider: String,
    identity_data: Option<IdentityData>,
}

#[derive(Deserialize)]
struct IdentityData {
    email: Option<String>,
    #[serde(default)]
    email_verified: bool,
}

#[derive(Deserialize)]
struct AppMetadata {
    providers: Vec<String>,
}

#[derive(Clone)]
pub(crate) struct VerifiedIdentity {
    pub(crate) issuer: String,
    pub(crate) subject: Uuid,
    session_id: Uuid,
    pub(crate) verified_totp: bool,
    pub(crate) verified_email: Option<String>,
}

impl Claims {
    fn has_verified_totp(&self) -> bool {
        self.aal == "aal2" && self.amr.iter().any(|method| method.method == "totp")
    }

    fn accepts(&self, issuer: &str, user: &User, email_password_enabled: bool) -> bool {
        self.iss == issuer
            && self.sub == user.id
            && !self.session_id.is_nil()
            && self.aud == "authenticated"
            && self.role == "authenticated"
            && self.exp > time::OffsetDateTime::now_utc().unix_timestamp()
            && matches!(self.aal.as_str(), "aal1" | "aal2")
            && user
                .app_metadata
                .providers
                .iter()
                .any(|provider| provider == "github")
            && (self.amr.iter().any(|method| method.method == "oauth")
                || (email_password_enabled
                    && self.amr.iter().any(|method| method.method == "password")
                    && user.verified_github_email().is_some()))
    }
}

impl User {
    fn verified_github_email(&self) -> Option<&str> {
        let email = self.email.as_deref()?;
        self.email_confirmed_at.as_ref()?;
        self.identities
            .iter()
            .any(|identity| {
                identity.provider == "github"
                    && identity.identity_data.as_ref().is_some_and(|data| {
                        data.email_verified
                            && data
                                .email
                                .as_ref()
                                .is_some_and(|verified| verified.eq_ignore_ascii_case(email))
                    })
            })
            .then_some(email)
    }
}

impl SupabaseAuth {
    pub(crate) fn from_env(pool: PgPool) -> Result<Option<Self>, Box<dyn std::error::Error>> {
        let url = env::var("SUPABASE_URL");
        let key = env::var("SUPABASE_PUBLISHABLE_KEY");
        if url.as_deref() == Ok("") && key.as_deref() == Ok("") {
            return Ok(None);
        }
        match (&url, &key) {
            (Err(env::VarError::NotPresent), Err(env::VarError::NotPresent)) => return Ok(None),
            (Ok(_), Ok(_)) => {}
            _ => return Err("Configure both SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY".into()),
        }
        let url = reqwest::Url::parse(&url?)?;
        if url.scheme() != "https"
            || !url.username().is_empty()
            || url.password().is_some()
            || url.host_str().is_none()
            || url.path() != "/"
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err("SUPABASE_URL must be the HTTPS origin of the Supabase project".into());
        }
        let key = key?;
        if !key.starts_with("sb_publishable_") {
            return Err("SUPABASE_PUBLISHABLE_KEY must be a publishable key".into());
        }
        Ok(Some(Self {
            client: reqwest::Client::builder()
                .timeout(Duration::from_secs(5))
                .redirect(reqwest::redirect::Policy::none())
                .build()?,
            issuer: url.join("/auth/v1")?.to_string(),
            key: key.parse()?,
            pool,
            email_password_enabled: env::var("SUPABASE_EMAIL_PASSWORD_ENABLED").as_deref()
                == Ok("true"),
        }))
    }

    pub(crate) fn protect(self, router: Router) -> Router {
        let installation =
            crate::installation::routes(PostgresWebhookStore::new(self.pool.clone()));
        let session_routes = sessions::mutations(self.pool.clone());
        let epoch_route = sessions::epoch(self.pool.clone());
        router
            .route("/api/session", get(|| async { StatusCode::NO_CONTENT }))
            .route_layer(middleware::from_fn_with_state(
                self.pool.clone(),
                require_membership,
            ))
            .merge(installation)
            .route_layer(middleware::from_fn_with_state(
                self.pool.clone(),
                sessions::require_active,
            ))
            .merge(session_routes)
            .route_layer(middleware::from_fn_with_state(self, require_identity))
            .merge(epoch_route)
    }

    async fn validate(&self, token: &str) -> Result<VerifiedIdentity, StatusCode> {
        let invalid = StatusCode::UNAUTHORIZED;
        if token.len() > 8192 {
            return Err(invalid);
        }
        let mut parts = token.split('.');
        let (Some(_), Some(payload), Some(_), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Err(invalid);
        };
        let payload = URL_SAFE_NO_PAD.decode(payload).map_err(|_| invalid)?;
        let claims: Claims = serde_json::from_slice(&payload).map_err(|_| invalid)?;
        if claims.iss != self.issuer {
            return Err(invalid);
        }
        // Supabase Auth verifies the signature and expiration of this exact access token.
        let response = self
            .client
            .get(format!("{}/user", self.issuer))
            .header("apikey", &self.key)
            .bearer_auth(token)
            .send()
            .await
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        match response.status() {
            StatusCode::BAD_REQUEST | StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                return Err(invalid);
            }
            StatusCode::OK => {}
            _ => return Err(StatusCode::SERVICE_UNAVAILABLE),
        }
        let body = response
            .bytes()
            .await
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        let user: User =
            serde_json::from_slice(&body).map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        if !claims.accepts(&self.issuer, &user, self.email_password_enabled) {
            return Err(invalid);
        }
        Ok(VerifiedIdentity {
            verified_totp: claims.has_verified_totp(),
            issuer: claims.iss,
            subject: claims.sub,
            session_id: claims.session_id,
            verified_email: user.verified_github_email().map(str::to_owned),
        })
    }
}

async fn require_identity(
    State(auth): State<SupabaseAuth>,
    mut request: Request,
    next: Next,
) -> Response {
    let mut values = request.headers().get_all("x-inspector-session").iter();
    let Some(token) = values.next().and_then(|value| value.to_str().ok()) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    if values.next().is_some() {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let identity = match auth.validate(token).await {
        Ok(identity) => identity,
        Err(status) => return status.into_response(),
    };
    request.extensions_mut().insert(identity);
    next.run(request).await
}

async fn require_membership(
    State(pool): State<PgPool>,
    Extension(identity): Extension<VerifiedIdentity>,
    request: Request,
    next: Next,
) -> Response {
    let membership = sqlx::query_as::<_, (bool, bool)>(
        "SELECT COALESCE(BOOL_OR(role = 'administrator'), false),
                COALESCE(BOOL_OR(role <> 'administrator'), false)
         FROM webhook_organization_memberships WHERE issuer = $1 AND subject = $2",
    )
    .bind(&identity.issuer)
    .bind(identity.subject)
    .fetch_one(&pool)
    .await;
    let Ok((has_admin, has_non_admin)) = membership else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let session_probe = request.uri().path() == "/api/session";
    let needs_owner_status = !has_admin && (session_probe || !has_non_admin);
    let is_owner = if needs_owner_status {
        match PostgresWebhookStore::new(pool)
            .is_installation_owner(&identity.issuer, identity.subject)
            .await
        {
            Ok(owner) => owner,
            Err(_) => return StatusCode::SERVICE_UNAVAILABLE.into_response(),
        }
    } else {
        false
    };
    if let Some(response) = denied_membership(
        has_admin || is_owner,
        has_non_admin,
        identity.verified_totp,
        session_probe,
    ) {
        return response;
    }
    with_actor(
        &identity.issuer,
        identity.subject,
        identity.verified_totp,
        next.run(request),
    )
    .await
}

fn denied_membership(
    has_admin: bool,
    has_non_admin: bool,
    verified_totp: bool,
    session_probe: bool,
) -> Option<Response> {
    // Prompt during sign-in even if another organization grants non-administrative access.
    if session_probe && has_admin && !verified_totp {
        return Some(
            (
                StatusCode::FORBIDDEN,
                [("x-inspector-access", "mfa-required")],
            )
                .into_response(),
        );
    }
    (!(has_non_admin || (has_admin && verified_totp)))
        .then(|| StatusCode::FORBIDDEN.into_response())
}

pub(crate) async fn reject_individual_session(request: Request, next: Next) -> Response {
    if request.headers().contains_key("x-inspector-session") {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    next.run(request).await
}

#[cfg(test)]
#[path = "supabase/invitations_tests.rs"]
mod invitations_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Json, http::HeaderMap};
    use serde_json::json;

    #[test]
    fn requires_totp_and_aal2_to_elevate_an_administrator() {
        for (aal, method, verified) in [
            ("aal1", "oauth", false),
            ("aal1", "totp", false),
            ("aal2", "otp", false),
            ("aal2", "totp", true),
        ] {
            let claims: Claims = serde_json::from_value(json!({
                "iss": "https://fixture.example/auth/v1",
                "sub": Uuid::nil(),
                "session_id": Uuid::new_v4(),
                "aud": "authenticated",
                "role": "authenticated",
                "aal": aal,
                "amr": [{"method": "oauth"}, {"method": method}],
                "exp": i64::MAX,
            }))
            .unwrap();
            assert_eq!(claims.has_verified_totp(), verified, "{aal} with {method}");
        }
    }

    #[test]
    fn mixed_membership_prompts_for_totp_without_removing_non_admin_access() {
        let probe = denied_membership(true, true, false, true).unwrap();
        assert_eq!(probe.status(), StatusCode::FORBIDDEN);
        assert_eq!(probe.headers()["x-inspector-access"], "mfa-required");
        assert!(denied_membership(true, true, false, false).is_none());
        assert!(denied_membership(true, true, true, true).is_none());
        assert!(denied_membership(false, true, false, true).is_none());
        let admin_only = denied_membership(true, false, false, false).unwrap();
        assert_eq!(admin_only.status(), StatusCode::FORBIDDEN);
        let outsider = denied_membership(false, false, false, true).unwrap();
        assert_eq!(outsider.status(), StatusCode::FORBIDDEN);
        assert!(!outsider.headers().contains_key("x-inspector-access"));
    }

    #[tokio::test]
    async fn accepts_only_access_tokens_verified_by_the_configured_provider() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let issuer = format!("http://{}/auth/v1", listener.local_addr().unwrap());
        let subject = Uuid::new_v4();
        let payload = json!({
            "iss": issuer, "sub": subject, "session_id": Uuid::new_v4(),
            "aud": "authenticated", "role": "authenticated",
            "aal": "aal2", "amr": [{"method":"oauth"}],
            "exp": time::OffsetDateTime::now_utc().unix_timestamp() + 60,
        });
        let token = format!(
            "header.{}.signature",
            URL_SAFE_NO_PAD.encode(payload.to_string())
        );
        let authorized = format!("Bearer {token}");
        let mock = Router::new().route(
            "/auth/v1/user",
            get(move |headers: HeaderMap| {
                let authorized = authorized.clone();
                async move {
                    if headers
                        .get("authorization")
                        .and_then(|value| value.to_str().ok())
                        != Some(authorized.as_str())
                        || headers.get("apikey").and_then(|value| value.to_str().ok())
                            != Some("sb_publishable_fixture")
                    {
                        return StatusCode::UNAUTHORIZED.into_response();
                    }
                    Json(json!({"id":subject, "app_metadata":{"providers":["github"]}}))
                        .into_response()
                }
            }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });
        let auth = SupabaseAuth {
            client: reqwest::Client::new(),
            issuer,
            key: reqwest::header::HeaderValue::from_static("sb_publishable_fixture"),
            pool: PgPool::connect_lazy("postgres://localhost/unused").unwrap(),
            email_password_enabled: false,
        };
        assert_eq!(auth.validate(&token).await.unwrap().subject, subject);
        let fake_signature = format!("{token}changed");
        assert!(matches!(
            auth.validate(&fake_signature).await,
            Err(StatusCode::UNAUTHORIZED)
        ));
        server.abort();
    }

    #[test]
    fn password_access_is_opt_in_and_requires_the_linked_github_primary_email() {
        let issuer = "https://fixture.example/auth/v1";
        let subject = Uuid::new_v4();
        let claims: Claims = serde_json::from_value(json!({
            "iss": issuer, "sub": subject, "session_id": Uuid::new_v4(),
            "aud": "authenticated", "role": "authenticated",
            "aal": "aal1", "amr": [{"method":"password"}], "exp": i64::MAX,
        }))
        .unwrap();
        let user = |providers: &[&str], identity_email, confirmed, verified| {
            serde_json::from_value::<User>(json!({
                "id": subject,
                "app_metadata": {"providers": providers},
                "email": "primary@example.test",
                "email_confirmed_at": confirmed,
                "identities": [{
                    "provider": "github",
                    "identity_data": {"email": identity_email, "email_verified": verified},
                }],
            }))
            .unwrap()
        };
        let linked = user(
            &["github"],
            "PRIMARY@example.test",
            Some("2026-12-01T00:00:00Z"),
            true,
        );
        assert!(!claims.accepts(issuer, &linked, false));
        assert!(claims.accepts(issuer, &linked, true));
        assert!(!claims.has_verified_totp());
        for invalid in [
            user(&["github"], "primary@example.test", None, true),
            user(
                &["github"],
                "primary@example.test",
                Some("2026-12-01T00:00:00Z"),
                false,
            ),
            user(
                &["github"],
                "different@example.test",
                Some("2026-12-01T00:00:00Z"),
                true,
            ),
            user(
                &["email"],
                "primary@example.test",
                Some("2026-12-01T00:00:00Z"),
                true,
            ),
        ] {
            assert!(!claims.accepts(issuer, &invalid, true));
        }
        let missing_session = Claims {
            session_id: Uuid::nil(),
            ..claims
        };
        assert!(!missing_session.accepts(issuer, &linked, true));
    }
}
