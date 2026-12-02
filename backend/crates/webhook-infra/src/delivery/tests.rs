use std::{net::IpAddr, time::Instant};

use reqwest::{
    dns::Resolve,
    header::{CONTENT_ENCODING, CONTENT_TYPE},
};
use webhook_core::{
    capture::CapturedHeader,
    delivery::{DeliveryErrorKind, DeliveryOutcome, DeliverySender, OutboundEvent},
};

use super::{HttpDelivery, PinnedDns, address_allowed, outbound_headers, parse_destination};

#[test]
fn only_allowlisted_private_destinations_can_use_private_addresses() {
    let policy = HttpDelivery::from_allowlist("127.0.0.1:9001, [::1]:9001, receiver:8080").unwrap();
    let allowed = parse_destination("http://127.0.0.1:9001/hook").unwrap();
    let wrong_port = parse_destination("http://127.0.0.1:9002/hook").unwrap();
    let allowed_ipv6 = parse_destination("http://[::1]:9001/hook").unwrap();
    let container = parse_destination("http://receiver:8080/hook").unwrap();

    assert!(policy.permits_private(&allowed));
    assert!(policy.permits_private(&allowed_ipv6));
    assert!(policy.permits_private(&container));
    assert!(!policy.permits_private(&wrong_port));
    assert!(HttpDelivery::from_allowlist("receiver").is_err());
}

#[test]
fn sensitive_address_ranges_are_denied_even_with_an_allowlist_entry() {
    for address in [
        "0.0.0.0",
        "100.100.100.200",
        "168.63.129.16",
        "169.254.169.254",
        "224.0.0.1",
        "::",
        "fd00:ec2::254",
        "fe80::1",
        "ff02::1",
    ] {
        assert!(
            !address_allowed(address.parse::<IpAddr>().unwrap(), true),
            "{address}"
        );
    }
    assert!(!address_allowed("::ffff:127.0.0.1".parse().unwrap(), false));
    assert!(address_allowed("127.0.0.1".parse().unwrap(), true));
    assert!(address_allowed("8.8.8.8".parse().unwrap(), false));
}

#[test]
fn destination_must_have_http_scheme_and_no_user_information() {
    for url in [
        "ftp://receiver.example",
        "https://user:pass@receiver.example",
        "http://@receiver.example",
        "http://receiver.example/#fragment",
    ] {
        assert!(matches!(
            parse_destination(url),
            Err(DeliveryErrorKind::InvalidDestination)
        ));
    }
    assert!(parse_destination("https://receiver.example/webhook?source=forwarder").is_ok());
}

#[test]
fn eligible_representation_and_repeated_headers_survive_filtering() {
    let headers = [
        ("Content-Type", "application/json"),
        ("Content-Encoding", "gzip"),
        ("X-Custom", "first"),
        ("x-custom", "second"),
        ("Connection", " X-Transport , Keep-Alive"),
        ("Connection", "X-Also-Transport"),
        ("X-Transport", "omitted"),
        ("X-Also-Transport", "omitted"),
        ("Keep-Alive", "omitted"),
        ("Authorization", "omitted"),
        ("Cookie", "omitted"),
        ("X-Api-Key", "omitted"),
        ("Idempotency-Key", "same-operation"),
        ("X-Hub-Signature-256", "omitted"),
        ("Host", "omitted"),
        ("Content-Length", "omitted"),
    ]
    .into_iter()
    .map(|(name, value)| CapturedHeader {
        name: name.into(),
        value: value.as_bytes().to_vec(),
    })
    .collect();

    let filtered = outbound_headers(headers);

    assert_eq!(filtered[CONTENT_TYPE], "application/json");
    assert_eq!(filtered[CONTENT_ENCODING], "gzip");
    let repeated: Vec<_> = filtered.get_all("x-custom").iter().collect();
    assert_eq!(repeated, ["first", "second"]);
    assert_eq!(filtered["idempotency-key"], "same-operation");
    assert_eq!(filtered.len(), 5);
}

#[test]
fn hop_by_hop_idempotency_key_is_not_forwarded() {
    let headers = [
        ("connection", "Idempotency-Key"),
        ("idempotency-key", "ignored"),
    ]
    .into_iter()
    .map(|(name, value)| CapturedHeader {
        name: name.into(),
        value: value.as_bytes().to_vec(),
    })
    .collect();
    assert!(!outbound_headers(headers).contains_key("idempotency-key"));
}

#[tokio::test]
async fn loopback_is_rejected_before_sending_without_an_allowlist_entry() {
    let policy = HttpDelivery::from_allowlist("").unwrap();
    let outcome = policy
        .send(
            event("http://127.0.0.1:9001".into()),
            Instant::now() + super::DNS_TIMEOUT,
        )
        .await;

    assert_eq!(
        outcome,
        DeliveryOutcome::NotSent(DeliveryErrorKind::BlockedDestination)
    );
}

#[tokio::test]
async fn pinned_dns_only_returns_addresses_for_the_validated_name() {
    let addresses = vec![
        "8.8.8.8:443".parse().unwrap(),
        "[2001:4860::8888]:443".parse().unwrap(),
    ];
    let resolver = PinnedDns {
        host: "receiver.example".into(),
        addresses: addresses.clone(),
    };
    let resolved: Vec<_> = resolver
        .resolve("receiver.example".parse().unwrap())
        .await
        .unwrap()
        .collect();
    assert_eq!(resolved, addresses);
    assert!(
        resolver
            .resolve("other.example".parse().unwrap())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn connect_is_rejected_without_opening_a_socket() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let address = listener.local_addr().unwrap();
    let policy = HttpDelivery::from_allowlist(&address.to_string()).unwrap();
    let mut request = event(format!("http://{address}/hooks?source=configured"));
    request.method = "CONNECT".into();

    let outcome = policy
        .send(
            request,
            Instant::now() + std::time::Duration::from_millis(300),
        )
        .await;

    assert_eq!(
        outcome,
        DeliveryOutcome::NotSent(DeliveryErrorKind::InvalidRequest)
    );
    assert_eq!(
        listener.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
}

fn event(destination_url: String) -> OutboundEvent {
    OutboundEvent {
        destination_url,
        method: "POST".into(),
        headers: Vec::new(),
        body: b"test webhook"[..].to_owned().into(),
    }
}
