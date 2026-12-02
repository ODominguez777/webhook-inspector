use std::{
    collections::HashSet,
    future::ready,
    io,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    sync::Arc,
    time::{Duration, Instant},
};

use reqwest::{
    Client, Method, Url,
    dns::{Addrs, Name, Resolve, Resolving},
    header::{HeaderMap, HeaderName, HeaderValue},
};
use tokio::{
    net::lookup_host,
    time::{timeout, timeout_at},
};
use webhook_core::{
    capture::CapturedHeader,
    delivery::{DeliveryErrorKind, DeliveryOutcome, DeliverySender, OutboundEvent},
    inspection::is_sensitive_header,
};

mod store;
#[cfg(test)]
mod tests;

const DNS_TIMEOUT: Duration = Duration::from_secs(2);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_DESTINATION_URL_BYTES: usize = 4096;

pub struct HttpDelivery {
    private_destinations: HashSet<(String, u16)>,
}

impl HttpDelivery {
    pub fn from_allowlist(entries: &str) -> Result<Self, &'static str> {
        const INVALID: &str =
            "WEBHOOK_PRIVATE_DESTINATIONS must contain comma-separated host:port entries";
        let mut private_destinations = HashSet::new();
        for entry in entries
            .split(',')
            .map(str::trim)
            .filter(|entry| !entry.is_empty())
        {
            let (host, port) = entry.rsplit_once(':').ok_or(INVALID)?;
            let port = port
                .parse::<u16>()
                .ok()
                .filter(|&port| port > 0)
                .ok_or(INVALID)?;
            if host.is_empty() || host.contains(['*', '/', '\\', '?', '#', '@', '%']) {
                return Err(INVALID);
            }
            let url = parse_destination(&format!("http://{entry}")).map_err(|_| INVALID)?;
            if url.port_or_known_default() != Some(port) {
                return Err(INVALID);
            }
            private_destinations
                .insert((canonical_host(url.host_str().ok_or(INVALID)?).into(), port));
        }
        Ok(Self {
            private_destinations,
        })
    }

    fn permits_private(&self, url: &Url) -> bool {
        url.host_str()
            .zip(url.port_or_known_default())
            .is_some_and(|(host, port)| {
                self.private_destinations
                    .contains(&(canonical_host(host).into(), port))
            })
    }

    async fn effective_destination(
        &self,
        raw_url: &str,
    ) -> Result<(Url, PinnedDns), DeliveryErrorKind> {
        let url = parse_destination(raw_url)?;
        let host = url
            .host_str()
            .ok_or(DeliveryErrorKind::InvalidDestination)?;
        let port = url
            .port_or_known_default()
            .ok_or(DeliveryErrorKind::InvalidDestination)?;
        let permit_private = self.permits_private(&url);
        let addresses = if let Ok(literal) = host.trim_matches(['[', ']']).parse::<IpAddr>() {
            vec![SocketAddr::new(literal, port)]
        } else {
            let dns_name = canonical_host(host);
            if infrastructure_name(dns_name) || (!permit_private && local_name(dns_name)) {
                return Err(DeliveryErrorKind::BlockedDestination);
            }
            // Fully qualified names bypass the resolver's local search suffixes.
            let target = if dns_name.contains('.') {
                format!("{dns_name}.")
            } else {
                dns_name.to_owned()
            };
            timeout(DNS_TIMEOUT, lookup_host((target.as_str(), port)))
                .await
                .map_err(|_| DeliveryErrorKind::DnsResolution)?
                .map_err(|_| DeliveryErrorKind::DnsResolution)?
                .collect()
        };
        if addresses.is_empty() {
            return Err(DeliveryErrorKind::DnsResolution);
        }
        if addresses
            .iter()
            .any(|addr| !address_allowed(addr.ip(), permit_private))
        {
            return Err(DeliveryErrorKind::BlockedDestination);
        }
        let dns = PinnedDns {
            host: host.into(),
            addresses,
        };
        Ok((url, dns))
    }
}

impl DeliverySender for HttpDelivery {
    async fn validate_destination(&self, url: &str) -> Result<(), DeliveryErrorKind> {
        self.effective_destination(url).await.map(|_| ())
    }

    async fn send(&self, event: OutboundEvent, deadline: Instant) -> DeliveryOutcome {
        use DeliveryErrorKind as Error;
        use DeliveryOutcome::{NotSent, Response, Uncertain};

        let Ok(method) = Method::from_bytes(event.method.as_bytes()) else {
            return NotSent(Error::InvalidRequest);
        };
        // CONNECT uses an authority target, so it cannot preserve the configured path and query.
        if method == Method::CONNECT {
            return NotSent(Error::InvalidRequest);
        }
        if Instant::now() >= deadline {
            return NotSent(Error::Timeout);
        }
        let (url, dns) = match timeout_at(
            deadline.into(),
            self.effective_destination(&event.destination_url),
        )
        .await
        {
            Ok(Ok(destination)) => destination,
            Ok(Err(error)) => return NotSent(error),
            Err(_) => return NotSent(Error::Timeout),
        };
        // The per-attempt client can only reach addresses validated above. The URL
        // still supplies the HTTP Host and TLS server name.
        let Ok(client) = Client::builder()
            .dns_resolver(Arc::new(dns))
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .referer(false)
            .http1_only()
            .http1_max_headers(100)
            .pool_max_idle_per_host(0)
            .connect_timeout(CONNECT_TIMEOUT)
            .build()
        else {
            return NotSent(Error::ClientSetup);
        };
        let Ok(request) = client
            .request(method, url)
            .headers(outbound_headers(event.headers))
            .body(event.body)
            .build()
        else {
            return NotSent(Error::InvalidRequest);
        };
        if Instant::now() >= deadline {
            return NotSent(Error::Timeout);
        }
        // Only response headers are read. A status is definitive even if the
        // destination sends no response body or keeps streaming one.
        match timeout_at(deadline.into(), client.execute(request)).await {
            Ok(Ok(response)) => Response(response.status().as_u16()),
            Ok(Err(error)) if error.is_connect() => NotSent(Error::Connection),
            Ok(Err(error)) if error.is_timeout() => Uncertain(Error::Timeout),
            Ok(Err(_)) => Uncertain(Error::ConnectionInterrupted),
            Err(_) => Uncertain(Error::Timeout),
        }
    }
}

struct PinnedDns {
    host: String,
    addresses: Vec<SocketAddr>,
}

impl Resolve for PinnedDns {
    fn resolve(&self, name: Name) -> Resolving {
        let result =
            if canonical_host(name.as_str()).eq_ignore_ascii_case(canonical_host(&self.host)) {
                Ok(Box::new(self.addresses.clone().into_iter()) as Addrs)
            } else {
                Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "Unvalidated destination name",
                )
                .into())
            };
        Box::pin(ready(result))
    }
}

fn canonical_host(host: &str) -> &str {
    host.strip_suffix('.').unwrap_or(host)
}

fn parse_destination(raw: &str) -> Result<Url, DeliveryErrorKind> {
    use DeliveryErrorKind::InvalidDestination;
    let (_, target) = raw.split_once("://").ok_or(InvalidDestination)?;
    let authority = target.split(['/', '?', '#']).next().unwrap_or_default();
    if raw.len() > MAX_DESTINATION_URL_BYTES
        || raw
            .bytes()
            .any(|byte| byte.is_ascii_whitespace() || byte.is_ascii_control())
        || raw.contains('\\')
        || authority.is_empty()
        || authority.contains('@')
    {
        return Err(InvalidDestination);
    }
    let url = Url::parse(raw).map_err(|_| InvalidDestination)?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || url.fragment().is_some()
        || url.port_or_known_default().is_none_or(|port| port == 0)
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(InvalidDestination);
    }
    Ok(url)
}

fn infrastructure_name(host: &str) -> bool {
    host.split('.')
        .any(|label| matches!(label, "metadata" | "instance-data"))
}

fn local_name(host: &str) -> bool {
    !host.contains('.')
        || [".localhost", ".local", ".internal", ".home.arpa"]
            .iter()
            .any(|suffix| host.ends_with(suffix))
        || host == "home.arpa"
}

fn address_allowed(ip: IpAddr, permit_private: bool) -> bool {
    match ip {
        IpAddr::V4(ip) => ipv4_allowed(ip, permit_private),
        IpAddr::V6(ip) => {
            if let Some(mapped) = ip.to_ipv4_mapped() {
                return ipv4_allowed(mapped, permit_private);
            }
            if ip == Ipv6Addr::new(0xfd00, 0xec2, 0, 0, 0, 0, 0, 0x254) {
                return false;
            }
            if ip.is_loopback() || ip.is_unique_local() {
                return permit_private;
            }
            let [first, second, ..] = ip.segments();
            first & 0xe000 == 0x2000
                && !matches!(
                    (first, second),
                    (0x2001, 0x0000..=0x01ff | 0x0db8) | (0x2002, _) | (0x3fff, 0..=0x0fff)
                )
        }
    }
}

fn ipv4_allowed(ip: Ipv4Addr, permit_private: bool) -> bool {
    if ip.is_private() || ip.is_loopback() {
        return permit_private;
    }
    !matches!(
        ip.octets(),
        [0 | 224..=255, ..]
            | [100, 64..=127, ..]
            | [168, 63, 129, 16]
            | [169, 254, ..]
            | [192, 0, 0 | 2, _]
            | [192, 88, 99, _]
            | [198, 18 | 19, ..]
            | [198, 51, 100, _]
            | [203, 0, 113, _]
    )
}

fn outbound_headers(headers: Vec<CapturedHeader>) -> HeaderMap {
    let nominated: HashSet<HeaderName> = headers
        .iter()
        .filter(|header| header.name.eq_ignore_ascii_case("connection"))
        .flat_map(|header| header.value.split(|&byte| byte == b','))
        .filter_map(|name| HeaderName::from_bytes(name.trim_ascii()).ok())
        .collect();
    let mut forwarded = HeaderMap::new();
    for header in headers {
        let Ok(name) = HeaderName::from_bytes(header.name.as_bytes()) else {
            continue;
        };
        if nominated.contains(&name) || strip_header(name.as_str()) {
            continue;
        }
        if let Ok(value) = HeaderValue::from_bytes(&header.value) {
            forwarded.append(name, value);
        }
    }
    forwarded
}

fn strip_header(name: &str) -> bool {
    matches!(
        name,
        "connection"
            | "content-length"
            | "expect"
            | "forwarded"
            | "host"
            | "keep-alive"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "proxy-connection"
            | "te"
            | "trailer"
            | "transfer-encoding"
            | "upgrade"
            | "via"
            | "x-real-ip"
    ) || name.starts_with("x-forwarded-")
        || (name != "idempotency-key" && is_sensitive_header(name))
}
