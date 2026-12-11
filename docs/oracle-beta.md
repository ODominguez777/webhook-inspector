# Oracle Always Free private beta

Run one Ubuntu ARM virtual machine with Caddy, Next.js, Axum, PostgreSQL and ntfy. Hosted Supabase supplies GitHub identity and TOTP. PostgreSQL on the VM stores the captured requests and inspector permissions. Caddy publishes the inspector and its capture URLs on one HTTPS origin. Private ntfy subscriptions use a separate HTTPS origin.

## Create the VM and reserve an IPv4 address

1. In your OCI home region, choose the Always Free `VM.Standard.A1.Flex` shape with **2 OCPUs**, **12 GB** RAM, a Canonical Ubuntu 24.04 ARM64 platform image and the default boot volume. Use only Always Free capacity remaining in your tenancy. If the availability domain has no free capacity, try another availability domain in your home region or wait for capacity. Oracle can reclaim idle instances, so keep an encrypted backup outside the VM. [Always Free limits](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) · [Ubuntu images](https://docs.oracle.com/en-us/iaas/images/ubuntu-2404/)
2. Use a public subnet with an Internet Gateway and a default route through it. Assign a **reserved public IPv4** from the Oracle pool to the VM's private address on its VNIC. Treat that IP as part of the deployment identity. GitHub webhook URLs, Supabase redirects, invitations and phone subscriptions all depend on it. [OCI public IP addresses](https://docs.oracle.com/en-us/iaas/Content/Network/Tasks/managingpublicIPs.htm)
3. In the OCI network security group and subnet security list, allow inbound TCP `22` from your current admin IP (`/32`), and `80`, `443` and `8443` from the internet. Port `80` serves ACME validation, `443` serves the inspector, and `8443` serves ntfy in the IP-only setup. OCI combines allowed rules from security lists and NSGs. Remove any broader SSH default, including `0.0.0.0/0`. Use SSH key authentication and allow the same inbound traffic in the Ubuntu firewall. Keep ports `3000`, `3001`, `5432` and `8080` closed. Docker published ports can bypass UFW, so enforce the public port list at OCI as well. [OCI security rules](https://docs.oracle.com/en-us/iaas/Content/Network/Concepts/securityrules.htm) · [Docker firewall guidance](https://docs.docker.com/engine/install/ubuntu/#firewall-limitations)
4. Sign in as `ubuntu`, install Ubuntu security updates and install [Docker Engine and the Docker Compose plugin](https://docs.docker.com/engine/install/ubuntu/). Check `uname -m`, `docker version` and `docker compose version`. The Compose override uses `!reset`, so install a current plugin. Keep Docker privileges limited to trusted VM administrators.

## Restrict access from containers to the host and VCN

From the checkout, install the beta firewall script before starting the services. This setup uses Docker's default iptables firewall backend. Replace `10.0.0.0/16` with the actual OCI VCN CIDR in both commands. Add other routed private CIDRs as separate arguments if the VCN has additional networks. The systemd drop-in reapplies the rules when Docker starts.

```sh
sudo install -m 755 deploy/beta/app-egress.sh /usr/local/sbin/webhook-inspector-beta-egress
sudo install -d -m 755 /etc/systemd/system/docker.service.d
sudo tee /etc/systemd/system/docker.service.d/webhook-inspector-beta-egress.conf >/dev/null <<'EOF'
[Service]
ExecStartPost=/usr/local/sbin/webhook-inspector-beta-egress 10.0.0.0/16
EOF
sudo systemctl daemon-reload
sudo /usr/local/sbin/webhook-inspector-beta-egress 10.0.0.0/16
sudo iptables -S WHI-BETA-EGRESS
```

The rules cover the named app and ntfy egress bridges and leave PostgreSQL, private ntfy requests and the optional replay sink on their internal Docker networks. The beta can use ordinary HTTPS for Supabase and Let's Encrypt. OCI's resolver can receive UDP and TCP port 53, while the HTTP metadata service on the same address is blocked. Both named bridges disable IPv6 and the firewall drops IPv6 ingress to the host and forwarding arriving from them if the host supports IPv6. [Docker `DOCKER-USER`](https://docs.docker.com/engine/network/firewall-iptables/) · [OCI metadata](https://docs.oracle.com/en-us/iaas/Content/Compute/Tasks/gettingmetadata.htm) · [OCI DNS resolver](https://docs.oracle.com/en-us/iaas/Content/Network/Concepts/dns.htm)

## Configure the origins and GitHub sign-in

Put the approved checkout on the VM and run the following from its root. Use the reserved IPv4 in place of the example address. Keep the populated environment file private, including when backing it up.

```sh
umask 077
install -d -m 700 "$HOME/.config/webhook-inspector"
beta_env="$HOME/.config/webhook-inspector/beta.env"
install -m 600 .env.beta.example "$beta_env"
beta() { docker compose --env-file "$beta_env" -f compose.yml -f compose.beta.yml "$@"; }
```

- Set `APP_ORIGIN` to `https://<ipv4>` and `WEBHOOK_NTFY_PRIVATE_ORIGIN` to `https://<ipv4>:8443`. Enter a reachable `BETA_ACME_EMAIL`. Caddy requests a public Let's Encrypt IP certificate with the `shortlived` profile over HTTP-01, shares the certificate across both ports and renews it from persistent storage. The certificate is valid for about six days. [Let's Encrypt IP certificates](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability/) · [Caddy ACME issuer options](https://caddyserver.com/docs/caddyfile/directives/tls#acme)
- If you already control a domain, set separate DNS A records pointing to the reserved IP, for example `inspector.example.com` and `ntfy.example.com`. Use their HTTPS origins with the default port and omit port `8443` from OCI inbound rules. In both setups, give Caddy distinct HTTPS origins without a path or trailing slash. Its startup check rejects other forms.
- Generate a different `openssl rand -hex 32` value for each of the seven secret fields listed above the Supabase settings, including `OPERATOR_PASSWORD`, which the shared Compose file requires. Leave `WEBHOOK_NTFY_PRIVATE_TOKEN` blank until the next section. Use the Supabase project's URL and **publishable** key in the file. The GitHub OAuth client secret belongs in Supabase.
- For the existing Supabase project, add the exact `$APP_ORIGIN/auth/callback` URL in **Authentication → URL Configuration → Redirect URLs**. Keep its existing Site URL and GitHub OAuth registration. If you use a new Supabase project, also set its **Site URL** to `APP_ORIGIN`, register a GitHub OAuth app with that homepage and the Supabase provider callback (`https://<project-ref>.supabase.co/auth/v1/callback`), then enable the GitHub provider with the new OAuth credentials. Use a GitHub account with a verified primary email. [Supabase GitHub OAuth setup](https://supabase.com/docs/guides/auth/social-sign-in/auth-github) · [Supabase redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls)

## Start private ntfy and the inspector

Validate the Compose file without rendering secrets. Start ntfy by itself, create a non-admin publisher, restrict it to writing inspector topics and issue an access token. Use a private SSH terminal and paste only the generated token into `WEBHOOK_NTFY_PRIVATE_TOKEN` in the protected environment file.

```sh
beta config --quiet
beta up -d ntfy
beta exec ntfy ntfy user add --role=user inspector-publisher
beta exec ntfy ntfy access inspector-publisher 'whi-*' write-only
beta exec ntfy ntfy token add --label=webhook-inspector inspector-publisher
```

The publisher password prompt is for a separate strong password. The application authenticates with the token. ntfy starts with default deny, maintains its access database and message cache in a persistent volume, and receives authenticated publication from Axum on its private Docker network. The publisher has no subscription permissions. Keep the publisher credential on the host. [ntfy access control](https://docs.ntfy.sh/config/#access-control)

```sh
beta run --rm --no-deps proxy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
beta up -d --build
beta ps -a
beta logs --tail=50 proxy
```

The one-shot migration container must exit successfully. Verify from another network that `curl -fsS https://<ipv4>/api/health` and `curl -fsS https://<ipv4>:8443/v1/health` succeed with normal certificate verification. Use the matching hostnames if you configured DNS. Check that only TCP `80`, `443` and `8443` are published by Compose. From the VM, `beta exec backend curl -sS --max-time 5 -o /dev/null http://169.254.169.254/` must fail to connect, and `beta exec backend curl -sS --max-time 5 -o /dev/null https://<project-ref>.supabase.co/auth/v1/health` must complete its HTTPS connection. The accepted capture path reaches Axum, and other inspector requests reach Next.js, which protects inspection routes and handles sign-in. Proxy request logging is off to keep capture URLs out of logs. Keep proxy debug logging off on a live beta.

If certificate issuance fails, check that the public IPv4 reaches Caddy on TCP 80, that the deployed IP matches the configured origin, and that the proxy can reach Let's Encrypt over HTTPS. The same HTTP-01 port is needed for renewals. Certbot 5.4+ with its `shortlived` profile and `--ip-address` option can also request an IP certificate if you need an alternative. Use its [official webroot and renewal procedure](https://letsencrypt.org/2026/03/11/shorter-certs-certbot) and configure the proxy to load and reload the certificates it obtains before relying on that setup.

## Bootstrap the first owner and invite an administrator

Run this after migrations against the private PostgreSQL container. Use the Supabase Auth issuer such as `https://<project-ref>.supabase.co/auth/v1` and the intended owner's verified primary GitHub email.

```sh
beta exec -e PSQL_HISTORY=/dev/null postgres psql -X -U postgres -d webhook_inspector
```

```sql
\prompt 'Supabase Auth issuer: ' beta_issuer
\prompt 'Verified GitHub email: ' beta_owner_email
SELECT status, invitation_token
FROM webhook_issue_owner_bootstrap(:'beta_issuer', :'beta_owner_email');
\q
```

On `created`, append `/invite#token=<invitation_token>` to `APP_ORIGIN` and open or share the link privately. The link expires after 48 hours, can be used once and is replaced by a new issuance before acceptance. The recipient accepts with the invited GitHub account and completes the authenticator setup and TOTP verification. Once an owner exists, the bootstrap operation is unavailable. [Owner and invitation behavior](engineering.md#create-an-organization-and-invite-its-first-administrator)

In **Organizations → New organization**, enter the first administrator's verified GitHub email and manually share their invitation link. They accept with GitHub, complete TOTP and create the project and beta environment. The installation owner needs an organization role to inspect its webhook data. Keep invitation links out of public channels and tickets.

## Pair each phone

1. Have the invited user sign in to the inspector and open **Phone notifications** to create their personal topic. Ask them to share the exact `whi-…` topic identifier privately with the deployment operator.
2. As the deployment operator, create a distinct ntfy reader account and grant read-only access to that exact topic. Replace `beta-reader` and `EXACT_TOPIC` with the intended account name and topic.

   ```sh
   beta exec ntfy ntfy user add --role=user beta-reader
   beta exec ntfy ntfy access beta-reader EXACT_TOPIC read-only
   beta exec ntfy ntfy access beta-reader
   ```

3. Share the reader credential with its owner over a private channel. On the phone, add that account for the listed HTTPS ntfy server and subscribe to the exact topic. The inspector can supply the address, topic and QR. Enter the reader credential separately, then send the pairing code from the inspector and confirm it. Enable opened and merged pull requests.
4. From an external network, test the read ACL using `curl -sS -o /dev/null -w '%{http_code}\n' '<ntfy-origin>/EXACT_TOPIC/json?poll=1'`. An anonymous read or publish should be denied. Request the same read with `--user beta-reader` and supply the password at curl's prompt. It should return `200`. The reader should be denied when publishing to its own topic or reading another topic. Repeat the exact-topic grant if the user's topic rotates, and remove the prior grant using `beta exec ntfy ntfy access --reset beta-reader OLD_TOPIC`. Delete departed users' separate ntfy accounts with `beta exec ntfy ntfy user del beta-reader`.

Android supports direct delivery from the private ntfy server. Test foreground delivery and background delivery on the intended device. On iPhone, the default beta configuration keeps the relay off and background delivery can be delayed. With the team's approval for upstream metadata sharing, set `BETA_NTFY_IOS_RELAY=https://ntfy.sh` and `BETA_NTFY_NETWORK_INTERNAL=false`, then run `beta down` followed by `beta up -d` to recreate the notification network while preserving volumes. The relay receives a message ID and a SHA-256 hash of the topic URL. The phone fetches the message contents directly from the private server using its own credentials. [ntfy iOS relay behavior](https://docs.ntfy.sh/config/#ios-instant-notifications)

## Verify a signed GitHub delivery and replay

1. In the beta environment, create a dedicated endpoint for a repository you are authorized to use for this check. Open a real pull request for a small, authorized change or use a test repository. Copy the endpoint's HTTPS URL and keep its last path segment, the ingest key, private.
2. Derive the endpoint's GitHub secret on the host. The prompt takes the last URL segment only. The command reads `WEBHOOK_GITHUB_SIGNING_KEY` from the protected environment file and prints the endpoint's derived secret to your private terminal. Enter that derived value in GitHub's webhook **Secret** field.

   ```sh
   python3 - "$beta_env" <<'PY'
   import getpass, hmac, pathlib, re, sys

   entries = pathlib.Path(sys.argv[1]).read_text().splitlines()
   keys = [line.removeprefix('WEBHOOK_GITHUB_SIGNING_KEY=') for line in entries
           if line.startswith('WEBHOOK_GITHUB_SIGNING_KEY=')]
   if len(keys) != 1 or not re.fullmatch(r'[0-9a-fA-F]{64}', keys[0]):
       raise SystemExit('Expected one unquoted 64-character hexadecimal master key.')
   ingest_key = getpass.getpass('Ingest key: ')
   if not re.fullmatch(r'[0-9a-f]{64}', ingest_key):
       raise SystemExit('Expected a 64-character lowercase hexadecimal ingest key.')
   data = b'webhook-inspector/github/v1:' + ingest_key.encode('ascii')
   print(hmac.digest(bytes.fromhex(keys[0]), data, 'sha256').hex())
   PY
   ```

3. In **Repository settings → Webhooks**, add the capture URL with `application/json`, SSL verification enabled, and only the **Pull requests** event selected. Check that GitHub receives a successful response to its signed `ping`. Open and merge a benign test PR. Confirm that GitHub records HTTP `202`, the inspector shows both events, and the intended phone receives the generic notice. Deliveries that reach the phone contain the configured message, so use generic text in any custom rules. If you replace a capture URL, derive a new secret for that URL before testing it. Replacing the signing master requires updating every configured GitHub webhook secret. [GitHub webhook creation](https://docs.github.com/en/webhooks/using-webhooks/creating-webhooks) · [GitHub verification guidance](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks)
4. Temporarily set `WEBHOOK_PRIVATE_DESTINATIONS=replay-sink:8080`, run `beta --profile replay-check up -d`, and set the endpoint's enabled delivery URL to `http://replay-sink:8080/`. Replay the previously captured PR event and confirm its delivery shows HTTP `204`. The sink drains the request body on an internal Docker network and discards it. Clear the endpoint's temporary forwarding destination, stop the sink with `beta --profile replay-check stop replay-sink`, restore the prior `WEBHOOK_PRIVATE_DESTINATIONS` value, and run `beta up -d backend`.

Before inviting the wider beta group, record the certificate check, invite acceptance and MFA, separate-reader ACL checks, real signed PR delivery and isolated replay. Keep the record to status and timing, with capture keys, credentials and payloads redacted. See the [operator deployment guide](deployment.md) for backup, restore, retention and ongoing destination policy.
