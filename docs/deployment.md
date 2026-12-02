# Deployment

## Self-hosted operator app

1. Copy `.env.compose.example` to `.env.compose`. Generate separate secrets for the database administrator, migration role, application role, API token, operator login, and session signing. Use hexadecimal database passwords because Compose inserts them into PostgreSQL URLs. For the API token, use exactly 64 hexadecimal characters. Use a session secret of at least 32 characters.
2. Run `just compose-up`. PostgreSQL bootstraps migration and runtime roles on an empty volume. The one-shot `migrate` service applies SQLx migrations, then the application starts. PostgreSQL and migrations use an internal network that the frontend cannot join.
3. Open `APP_ORIGIN` and sign in with `OPERATOR_PASSWORD`. The defaults expose the frontend at `http://localhost:3000` and the capture server at `http://localhost:3001`, both through host loopback mappings.

Use `just compose-build` to build the production images and `just compose-down` to stop the services. Compose preserves the database volume. To apply migrations separately with PostgreSQL running, run `docker compose --env-file .env.compose run --rm migrate`. Back up the database before upgrades. Database bootstrap scripts run on a new volume. Rotate existing PostgreSQL credentials in the database and in the deployment environment together.

For a routed deployment, set `APP_ORIGIN` to the browser-facing HTTPS origin and set `ALLOW_INSECURE_HTTP=false`. Set `PUBLIC_WEBHOOK_BASE_URL` to the HTTPS origin that accepts webhooks. Point a TLS reverse proxy at host port 3000 for the frontend and forward only `/webhooks/` to port 3001 for ingestion. Remove request targets from ingress access logs or redact the path segment containing the ingest key. Keep PostgreSQL and the backend operator routes private.

Set `TRUST_PROXY_CLIENT_IP=true` for the routed operator app. Configure the proxy to overwrite `X-Real-IP` with the connecting client's verified address and keep direct access to the frontend port private. For a directly connected nginx proxy, use `proxy_set_header X-Real-IP $remote_addr;`. The frontend applies the sign-in limit separately to each address. Loopback development uses one local limit.

The backend binds to `127.0.0.1:3001` outside containers by default. Set `WEBHOOK_BIND_ADDR` to change that binding. The production image sets it to `0.0.0.0:3001` inside the container. The capture limit is configurable through `MAX_CAPTURE_BODY_BYTES` up to the 2 MiB first-release ceiling.

### Forwarding and retention

The worker validates HTTP and HTTPS destinations at configuration and at delivery. It disables redirects and uses pinned DNS results for a connection. For a trusted private receiver, set `WEBHOOK_PRIVATE_DESTINATIONS` to a comma-separated list of exact host and port pairs. Include only receivers managed by the operator. Infrastructure-sensitive addresses remain blocked.

For a deployed operator instance, configure host or container egress rules as a second control. Allow the backend to reach PostgreSQL on the internal network and its approved receiver IP and port pairs. Block infrastructure and metadata destinations, and deny traffic to other internal systems. Use the deployment's network policy to enforce any custom IP routes.

The worker uses an eight-second delivery deadline and a 30-second lease. A timeout after sending may have started, a dropped connection, or an expired claim becomes `Unknown`. An operator can replay that attempt and should account for duplicate downstream side effects.

The application keeps captured events and delivery attempts until an operator removes them. Plan database storage and backups accordingly. Take a backup and remove only the intended records in a PostgreSQL transaction, accounting for delivery history and foreign keys.

## Public demo

Copy `.env.demo.example` to `.env.demo`, set an independent `SESSION_SECRET`, and run `just demo-up`. Open `http://localhost:3002` locally. To deploy behind a proxy, set `APP_ORIGIN` to the demo’s HTTPS origin and `ALLOW_INSECURE_HTTP=false`. The demo Compose file runs only the Next.js service in demo mode. Each visitor gets isolated, expiring simulated history. `just demo-down` stops the service.

Run one frontend instance per deployment in this release. Operator sessions expire after eight hours or on logout. Demo sessions expire after 30 minutes. In-memory session state is cleared when the frontend process restarts.
