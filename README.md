# Webhook Inspector

Capture webhooks, inspect what arrived, and replay a delivery after fixing its destination. Webhook Inspector is a self-hosted tool for debugging HTTP integrations. It keeps the original bytes and records the outcome of every delivery attempt.

## What you can do

- Provision a webhook URL, send a request, and inspect its method, time, repeated headers, and payload.
- Group capture endpoints by organization, application, and environment. Filter the event log by environment.
- Download the exact captured body, including binary and compressed payloads.
- Set a forwarding destination and see queued, sending, succeeded, failed, and unknown outcomes.
- Replay an event using the current destination while keeping the original delivery history.
- Try the same inspector in a local demo with synthetic data and simulated delivery.

## Screenshots

![Operator inspector showing a failed delivery and a successful manual replay](docs/screenshots/operator-delivery.png)

[Formatted JSON inspector](docs/screenshots/operator-payload.png) · [Isolated demo replay](docs/screenshots/demo-replay.png)

## Start the self-hosted app

Install Docker with the Compose plugin and `just`. Copy `.env.compose.example` to `.env.compose` and fill the secret values with distinct random strings. A command such as `python -c "import secrets; print(secrets.token_hex(32))"` generates a suitable hexadecimal value. Run it separately for each secret.

```text
just compose-up
```

Open the operator app and sign in with `OPERATOR_PASSWORD`. Create an endpoint in **Endpoint settings**, then replace `<webhook-url>` in the PowerShell command with the URL you copied. [Open the operator app](http://localhost:3000)

```powershell
Invoke-WebRequest -Uri '<webhook-url>' -Method Post -ContentType 'application/json' -Body '{"type":"order.created","order_id":"demo-123"}'
```

The server returns `202 Accepted` after PostgreSQL stores the request. Open the event in the inspector to view its headers, payload, and delivery history. Configure a destination for the endpoint, then use **Replay** to send an already captured event. If the result is **Unknown**, the downstream service may already have processed the request.

Use **Endpoint settings** to create an environment or move an existing endpoint. Its webhook URL stays valid, and its event history follows it into the selected environment. Migration `0004` groups existing endpoints under **Default organization / Default application / Unassigned** so you can assign them at your own pace.

Use `just compose-down` to stop the stack. The database volume persists across restarts. See the [deployment guide](docs/deployment.md) for migration, proxy, and credential configuration.

## Run the demo

Copy `.env.demo.example` to `.env.demo` and supply a random `SESSION_SECRET` independent of the operator deployment. Run `just demo-up` and open [the local demo](http://localhost:3002). Open the seeded failed event and replay it to see a simulated success alongside the original failure. Use `just demo-down` to stop the demo.

[90-second demo walkthrough in Spanish](docs/demo-script.md)

## Architecture

Next.js and React provide the operator interface and server-side session boundary. Axum handles ingestion and operator APIs. A Tokio worker claims delivery attempts from PostgreSQL through SQLx, sends requests outside the database transaction, and records outcomes while it still owns the lease. The Rust service runs as one process with core application code, infrastructure adapters, and HTTP composition in separate crates. [First-release design](docs/design.md)

## Verify locally

| Command | Scope |
| --- | --- |
| `just ci` | Rust formatting, lint, architecture, tests, dependency review, and coverage |
| `just test-integration` | Real HTTP and PostgreSQL tests in an isolated schema in `TEST_DATABASE_URL` |
| `just frontend-check` | Frontend formatting, lint, TypeScript, dependency checks, and unit tests |
| `just test-browser` | Production frontend build and operator/demo Playwright journeys |
| `just test-browser-live` | Operator and demo journeys against the running stack and a controlled receiver |
| `just compose-build` | Production backend and frontend container images |

Run `npm ci` and `npx playwright install chromium` from `frontend` before frontend verification. See the [engineering guide](docs/engineering.md) for the complete development workflow.

## Security and limits

Use HTTPS when exposing the application beyond loopback. Browser sessions use signed, expiring cookies, and the backend operator token stays server-side. Keep webhook URLs private. The inspector masks sensitive headers and omits the ingest key from event paths. Forwarding validates and pins resolved addresses, disables redirects, and blocks private destinations by default. Demo mode has synthetic data and no backend or outbound forwarding service.

The self-hosted app supports a single operator with password access or individual GitHub sign-in with organization memberships and environment grants. It lists the most recent 50 events across accessible environments or within the selected environment. Replay is manual. The capture limit defaults to 2 MiB. Captures and attempts persist until an operator explicitly removes them from PostgreSQL. [GitHub operator access](docs/engineering.md#github-operator-access)
