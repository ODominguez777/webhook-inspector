#!/bin/sh
set -eu

: "${1:?Pass the OCI VCN IPv4 CIDR, followed by any routed private IPv4 CIDRs.}"

ensure_rule() {
    firewall=$1
    change=$2
    shift 2
    if ! "$firewall" -w -C "$@" 2>/dev/null; then
        "$firewall" -w "$change" "$@"
    fi
}

# The Docker iptables backend must install its forwarding hook first.
iptables -w -C FORWARD -j DOCKER-USER
if ! iptables -w -S WHI-BETA-EGRESS >/dev/null 2>&1; then
    iptables -w -N WHI-BETA-EGRESS
fi

ensure_rule iptables -A WHI-BETA-EGRESS -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
for bridge in whi-beta-app whi-beta-ntfy; do
    ensure_rule iptables -A WHI-BETA-EGRESS -i "$bridge" -o "$bridge" -j RETURN
done

# OCI DNS uses the same address as its HTTP metadata service.
for transport in udp tcp; do
    ensure_rule iptables -A WHI-BETA-EGRESS -d 169.254.169.254/32 -p "$transport" --dport 53 -j RETURN
done
for blocked in 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16 "$@"; do
    ensure_rule iptables -A WHI-BETA-EGRESS -d "$blocked" -j REJECT
done

for bridge in whi-beta-app whi-beta-ntfy; do
    ensure_rule iptables -I DOCKER-USER -i "$bridge" -j WHI-BETA-EGRESS
    ensure_rule iptables -I INPUT -i "$bridge" -m conntrack ! --ctstate ESTABLISHED,RELATED -j REJECT
    if [ -d /proc/sys/net/ipv6 ]; then
        ensure_rule ip6tables -I INPUT -i "$bridge" -j DROP
        ensure_rule ip6tables -I FORWARD -i "$bridge" -j DROP
    fi
done
