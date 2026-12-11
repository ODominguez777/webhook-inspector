use std::{net::IpAddr, time::Duration};

use reqwest::{
    Client, Url,
    header::{AUTHORIZATION, HeaderMap, HeaderValue},
};

#[derive(Clone)]
pub struct NtfyClient {
    endpoint: Url,
    public_origin: String,
    requires_account: bool,
    client: Client,
}

impl NtfyClient {
    pub fn pilot(loopback_fixture: Option<&str>) -> Result<Self, Box<dyn std::error::Error>> {
        let endpoint = Url::parse(loopback_fixture.unwrap_or("https://ntfy.sh"))?;
        if loopback_fixture.is_some() && !is_loopback_fixture(&endpoint) {
            return Err("WEBHOOK_NTFY_TEST_SERVER must be a numeric loopback HTTP origin".into());
        }
        let public_origin = endpoint.origin().ascii_serialization();
        Self::build(endpoint, public_origin, None)
    }

    pub fn private(
        public_origin: &str,
        publish_url: Option<&str>,
        token: &str,
    ) -> Result<Self, Box<dyn std::error::Error>> {
        let public = Url::parse(public_origin)
            .ok()
            .filter(|url| url.scheme() == "https" && is_private_origin(url))
            .ok_or("WEBHOOK_NTFY_PRIVATE_ORIGIN must be a private HTTPS origin")?;
        let endpoint = match publish_url {
            Some(url) => Url::parse(url)
                .ok()
                .filter(is_private_origin)
                .ok_or("WEBHOOK_NTFY_PRIVATE_PUBLISH_URL must be a private HTTP or HTTPS origin")?,
            None => public.clone(),
        };
        if !token.strip_prefix("tk_").is_some_and(|suffix| {
            suffix.len() == 29 && suffix.bytes().all(|byte| byte.is_ascii_alphanumeric())
        }) {
            return Err("WEBHOOK_NTFY_PRIVATE_TOKEN must be an ntfy access token".into());
        }
        let mut authorization = HeaderValue::from_str(&format!("Bearer {token}"))?;
        authorization.set_sensitive(true);
        Self::build(
            endpoint,
            public.origin().ascii_serialization(),
            Some(authorization),
        )
    }

    fn build(
        endpoint: Url,
        public_origin: String,
        authorization: Option<HeaderValue>,
    ) -> Result<Self, Box<dyn std::error::Error>> {
        let requires_account = authorization.is_some();
        let mut headers = HeaderMap::new();
        if let Some(authorization) = authorization {
            headers.insert(AUTHORIZATION, authorization);
        }
        let client = Client::builder()
            .default_headers(headers)
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .timeout(Duration::from_secs(5))
            .build()?;
        Ok(Self {
            endpoint,
            public_origin,
            requires_account,
            client,
        })
    }

    pub fn server(&self) -> &str {
        &self.public_origin
    }

    pub fn requires_account(&self) -> bool {
        self.requires_account
    }

    pub async fn publish(&self, topic: &str, title: &str, message: &str) -> bool {
        self.client
            .post(self.endpoint.clone())
            .header("Content-Type", "application/json")
            .body(
                serde_json::json!({ "topic": topic, "title": title, "message": message })
                    .to_string(),
            )
            .send()
            .await
            .is_ok_and(|response| response.status().is_success())
    }
}

fn is_private_origin(endpoint: &Url) -> bool {
    matches!(endpoint.scheme(), "https" | "http")
        && endpoint
            .host_str()
            .is_some_and(|host| !host.trim_end_matches('.').eq_ignore_ascii_case("ntfy.sh"))
        && endpoint.username().is_empty()
        && endpoint.password().is_none()
        && endpoint.path() == "/"
        && endpoint.query().is_none()
        && endpoint.fragment().is_none()
}

fn is_loopback_fixture(endpoint: &Url) -> bool {
    endpoint.scheme() == "http"
        && endpoint.host_str().is_some_and(|host| {
            host.trim_matches(['[', ']'])
                .parse::<IpAddr>()
                .is_ok_and(|address| address.is_loopback())
        })
        && endpoint.username().is_empty()
        && endpoint.password().is_none()
        && endpoint.path() == "/"
        && endpoint.query().is_none()
        && endpoint.fragment().is_none()
}

#[cfg(test)]
mod tests {
    use super::NtfyClient;

    #[test]
    fn private_client_exposes_the_phone_origin_and_requires_safe_configuration() {
        let token = concat!("tk_", "fixture000", "fixture000", "fixture00");
        let client = NtfyClient::private(
            "https://ntfy.example.test:8443",
            Some("http://ntfy:80"),
            token,
        )
        .unwrap();
        assert_eq!(client.server(), "https://ntfy.example.test:8443");
        assert!(client.requires_account());
        assert!(!NtfyClient::pilot(None).unwrap().requires_account());
        for origin in [
            "http://ntfy.example.test",
            "https://ntfy.sh",
            "https://user@ntfy.example.test",
            "https://ntfy.example.test/path",
            "https://ntfy.example.test/?token=other",
        ] {
            assert!(NtfyClient::private(origin, None, token).is_err());
        }
        assert!(NtfyClient::private("https://ntfy.example.test", None, "wrong").is_err());
        assert!(
            NtfyClient::private(
                "https://ntfy.example.test",
                Some("http://user@ntfy:80"),
                token
            )
            .is_err()
        );
        assert!(
            NtfyClient::private("https://ntfy.example.test", Some("https://ntfy.sh"), token)
                .is_err()
        );
    }

    #[test]
    fn only_accepts_numeric_loopback_test_origins() {
        for url in ["http://127.0.0.1:4316", "http://[::1]:4316"] {
            assert!(NtfyClient::pilot(Some(url)).is_ok(), "{url}");
        }
        for url in [
            "https://ntfy.example.test",
            "http://192.168.1.1",
            "http://localhost:4316",
            "http://127.0.0.1:4316/private",
            "http://user:password@127.0.0.1:4316",
        ] {
            assert!(NtfyClient::pilot(Some(url)).is_err(), "{url}");
        }
    }
}
