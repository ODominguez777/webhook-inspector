use std::{env, time::Duration};

use axum::{
    Router,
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
use webhook_infra::access::with_actor;

#[derive(Clone)]
pub(crate) struct SupabaseAuth {
    client: reqwest::Client,
    issuer: String,
    key: reqwest::header::HeaderValue,
    pool: PgPool,
}

#[derive(Deserialize)]
struct Claims {
    iss: String,
    sub: Uuid,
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
}

#[derive(Deserialize)]
struct AppMetadata {
    providers: Vec<String>,
}

impl Claims {
    fn accepts(&self, issuer: &str, user: &User) -> bool {
        self.iss == issuer
            && self.sub == user.id
            && self.aud == "authenticated"
            && self.role == "authenticated"
            && self.exp > time::OffsetDateTime::now_utc().unix_timestamp()
            && matches!(self.aal.as_str(), "aal1" | "aal2")
            && user
                .app_metadata
                .providers
                .iter()
                .any(|provider| provider == "github")
            && self.amr.iter().any(|method| method.method == "oauth")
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
        }))
    }

    pub(crate) fn protect(self, router: Router) -> Router {
        router
            .route("/api/session", get(|| async { StatusCode::NO_CONTENT }))
            .route_layer(middleware::from_fn_with_state(self, require_session))
    }

    async fn validate(&self, token: &str) -> Result<Claims, StatusCode> {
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
        let user = serde_json::from_slice(&body).map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        claims
            .accepts(&self.issuer, &user)
            .then_some(claims)
            .ok_or(invalid)
    }
}

async fn require_session(
    State(auth): State<SupabaseAuth>,
    request: Request,
    next: Next,
) -> Response {
    let mut values = request.headers().get_all("x-inspector-session").iter();
    let Some(token) = values.next().and_then(|value| value.to_str().ok()) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    if values.next().is_some() {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let claims = match auth.validate(token).await {
        Ok(claims) => claims,
        Err(status) => return status.into_response(),
    };
    let access: Result<(bool, bool), _> = sqlx::query_as(
        "SELECT COUNT(*) > 0, COALESCE(BOOL_OR(role <> 'administrator' OR $3 = 'aal2'), false)
         FROM webhook_organization_memberships WHERE issuer = $1 AND subject = $2",
    )
    .bind(&claims.iss)
    .bind(claims.sub)
    .bind(&claims.aal)
    .fetch_one(&auth.pool)
    .await;
    match access {
        Ok((_, true)) => with_actor(&claims.iss, claims.sub, &claims.aal, next.run(request)).await,
        Ok((true, false)) if request.uri().path() == "/api/session" => (
            StatusCode::FORBIDDEN,
            [("x-inspector-access", "mfa-required")],
        )
            .into_response(),
        Ok((_, false)) => StatusCode::FORBIDDEN.into_response(),
        Err(_) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

pub(crate) async fn reject_individual_session(request: Request, next: Next) -> Response {
    if request.headers().contains_key("x-inspector-session") {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    next.run(request).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Json, http::HeaderMap};
    use serde_json::json;

    #[tokio::test]
    async fn accepts_only_access_tokens_verified_by_the_configured_provider() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let issuer = format!("http://{}/auth/v1", listener.local_addr().unwrap());
        let subject = Uuid::new_v4();
        let payload = json!({
            "iss": issuer, "sub": subject, "aud": "authenticated", "role": "authenticated",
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
        };
        assert_eq!(auth.validate(&token).await.unwrap().sub, subject);
        let fake_signature = format!("{token}changed");
        assert!(matches!(
            auth.validate(&fake_signature).await,
            Err(StatusCode::UNAUTHORIZED)
        ));
        server.abort();
    }
}
