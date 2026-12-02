# Webhook Inspector engineering guide

[The first-release design](design.md) defines the application behavior. Use the [deployment guide](deployment.md) for the operator and demo container workflows.

## Local setup

Run the `just` recipes from the repository root. The `backend/` Cargo workspace contains `webhook-core` for application code, `webhook-infra` for adapters, and `webhook-server` for the Axum composition root. The server's executable is `webhook-inspector`.

1. Install [Git](https://git-scm.com/install/), [Rustup](https://rustup.rs/), [Python 3](https://www.python.org/downloads/), and [Just](https://github.com/casey/just#installation) on `PATH`. Rustup uses the version and components in [`rust-toolchain.toml`](../rust-toolchain.toml), including Rustfmt, Clippy, Rust Analyzer, and LLVM coverage tools. Windows MSVC builds require the C++ Build Tools and a Windows SDK.
2. Install [Cargo Nextest](https://nexte.st/docs/installation/pre-built-binaries/), [Cargo Deny](https://github.com/EmbarkStudios/cargo-deny#installation), [Cargo Machete](https://github.com/bnjbvr/cargo-machete#installation), [Cargo LLVM Cov](https://github.com/taiki-e/cargo-llvm-cov#installation), [Lefthook](https://lefthook.dev/install/), [Gitleaks](https://github.com/gitleaks/gitleaks#installing), and [SQLx CLI 0.9.1](https://github.com/transact-rs/sqlx/blob/main/sqlx-cli/README.md) from their upstream instructions or a trusted package manager. Use the Rust check versions pinned in [CI](../.github/workflows/ci.yml).
3. Run `just setup` to verify tooling and install the repository's Git hooks. Run `just --list` to see the available recipes.
4. For `just dev`, create an empty local PostgreSQL database and configure `DATABASE_URL` in the process environment or an ignored `backend/.env`, using [`backend/.env.example`](../backend/.env.example) as a template. Give the local migration role permission to create objects in its target schema. Run `just migrate` to apply pending migrations and record SQLx migration history. Use a disposable database for tests that write data.

```powershell
just migrate
just dev
```

The local server listens on `127.0.0.1:3001`. Check `GET /health` after startup. Provision an endpoint through the operator UI or `POST /api/endpoints`, then use its ingest key when sending to `/webhooks/{ingest_key}`. The default upload limit is 2 MiB. The basic workspace tests and static checks run without a live database.

### Operator API

Set `OPERATOR_API_TOKEN` to a randomly generated 64-character hexadecimal token in the ignored backend `.env` or process environment. The operator API is disabled when the variable is absent. A malformed configured token causes a startup error.

### GitHub operator access

Apply the backend migrations before switching operator login. Set `SUPABASE_URL` to the HTTPS project origin and `SUPABASE_PUBLISHABLE_KEY` to its publishable key in the backend environment. Set `OPERATOR_AUTH=supabase` in the frontend environment and provide the same project values there. The frontend also accepts the `NEXT_PUBLIC_SUPABASE_*` equivalents in local development. In Compose, put the three settings in `.env.compose`. Keep the matching `OPERATOR_API_TOKEN` on both services.

The GitHub account signs in at `/auth/github`. To grant access, use the user's UUID from Supabase **Authentication → Users** and the intended organization UUID from `webhook_organizations`. Use the database migration or administrator role to add the membership.

```sql
INSERT INTO webhook_organization_memberships (issuer, subject, organization_id, role)
VALUES ('https://<project-ref>.supabase.co/auth/v1',
        '<supabase-user-uuid>', '<organization-uuid>', 'administrator');
```

An administrator completes TOTP before accessing that organization's data. Maintainers and developers need explicit rows in `webhook_environment_grants` for their own organization. Maintainers can operate on those environments. Developers can read events, payloads and attempt history. Removing a membership removes its environment grants and takes effect on subsequent requests. In GitHub mode, environment creation targets an existing organization and endpoint moves stay within that organization.

After GitHub sign-in, an existing authenticator goes directly to the code prompt. First-time setup displays the Supabase QR code and a manual setup key. Sign-in redirects to the inspector once the session check allows access and any enrolled authenticator has been verified. Axum's session check continues to return HTTP 403 for denied sessions and supplies `X-Inspector-Access: mfa-required` when completing MFA can unlock the membership.

Next.js sends the current Supabase access token alongside the internal service token. Axum verifies it against the configured Supabase Auth service, checks its issuer and user ID, and requires an eligible membership. The legacy password mode is available for existing installations that have not configured Supabase in either service.

Send the token in the `Authorization: Bearer <token>` header. Keep it server-side and use HTTPS outside local development. Operator responses carry `Cache-Control: no-store`.

| Method and route | Behavior |
| --- | --- |
| `GET /api/events` | Return the latest 50 event summaries, newest first. Pass `environment_id` to filter before applying the limit. |
| `GET /api/events/{id}` | Return event metadata and redacted or byte-safe header values. |
| `GET /api/events/{id}/payload` | Return a text preview or a binary or empty indicator. |
| `GET /api/events/{id}/body` | Download the original bytes as an attachment. |
| `GET /api/events/{id}/attempts` | Return up to 100 attempts. Follow `next_before` with `?before={id}` for earlier entries. |
| `POST /api/events/{id}/replay` | Queue or return an attempt for a JSON `replay_key` UUID. A fresh key with no enabled destination returns `409`. |
| `GET /api/endpoints`, `POST /api/endpoints` | List endpoints or provision one with a JSON `name`. Use `?after={id}` for another endpoint page. An optional `environment_id` filters the list or assigns the new endpoint. |
| `GET /api/endpoints/{id}/destination`, `PUT /api/endpoints/{id}/destination` | Read or save a destination with JSON `url` and `enabled`. |
| `PUT /api/endpoints/{id}/environment` | Move an endpoint with a JSON `environment_id`. Its URL and event history are preserved. |
| `GET /api/environments`, `POST /api/environments` | List environments with their application and organization, or create a grouping with `organization_name`, `project_name`, and `name`. Follow `next_after` with `?after={id}` for another page. |

## Commands and merge checks

| Command | Purpose |
| --- | --- |
| `just migrate`, `just dev` | Apply pending migrations or start the local server. Both use the backend working directory. |
| `just fmt`, `just fmt-check` | Format Rust or verify formatting. |
| `just check` | Fast formatting, architecture, and compilation checks. |
| `just lint`, `just compile` | Clippy or compilation checks on their own. |
| `just test-core` | Run the core package tests with Nextest. |
| `just test-all`, `just doctest` | Run workspace tests and doctests, or run only doctests. |
| `just audit`, `just unused-deps` | Enforce Cargo Deny policy and check for unused dependencies with Cargo Machete. |
| `just architecture` | Check the allowed internal crate edges and the resolved core dependency graph. |
| `just coverage` | Run the instrumented workspace tests and write `backend/target/coverage.lcov`. |
| `just ci` | Run the full Rust gate, including coverage-backed tests and separate doctests. |
| `just test-integration` | Exercise real HTTP and PostgreSQL in a temporary schema in `TEST_DATABASE_URL`. |
| `just frontend-check`, `just test-browser` | Run frontend static and unit checks or build and verify browser journeys. |

Lefthook checks Rust formatting in the working checkout for Rust changes and scans staged changes for secrets at commit time. The pre-push hook runs the architecture check. Run the full suite before merging. GitHub Actions uses the Nextest `ci` profile, runs a real PostgreSQL and HTTP integration job, and uploads LCOV as `rust-coverage`. The frontend job builds the app and runs Playwright. The Gitleaks job scans the checked-out Git history.

To run a hook manually in Windows PowerShell, use `git hook run pre-commit` or `git hook run pre-push`. Git for Windows supplies the shell Lefthook uses for its jobs.

After the checks have appeared on the remote, configure a ruleset for the default branch with owner approval. Require a pull request and the `Rust checks`, `Frontend and browser checks`, and `Secret scan` status checks. Block force pushes and branch deletion. Require a review when an independent reviewer is available. Enable GitHub secret scanning and push protection where available. [GitHub branch protection guidance](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches), [GitHub secret scanning](https://docs.github.com/en/code-security/concepts/secret-security/secret-scanning)

## Development test policy

1. Identify affected behaviors and contracts before choosing tests. Start with the affected package or a focused Nextest filter and confirm that it selected the intended tests.
2. Add a regression test at the lowest layer that can reproduce the failure. Exercise the real boundary for serialization, transactions, concurrency, and authorization failures. Keep PostgreSQL, browser, and network fixtures isolated and use synthetic payloads.
3. Expand verification when public types, database migrations, authentication, or dependencies affect multiple components. Run `just ci` or verify the equivalent full checks on the commit being merged. Nextest runs executable tests. `just doctest` covers rustdoc examples separately.
4. Report commands, results, and skipped or unavailable scenarios. Choose tests from changed behavior and dependency boundaries. A changed-file heuristic alone can miss shared contracts and migrations.

For a focused run from the root, `cargo nextest run --manifest-path backend/Cargo.toml --locked -p webhook-core -E 'test(capture)'` selects tests whose names contain `capture`. Use `cargo nextest list` with the same manifest, package, and filter to inspect the selection. [Nextest filtersets](https://nexte.st/docs/filtersets/)

| Change | Targeted verification |
| --- | --- |
| Domain models or application services | Core unit tests and service tests using port fakes. Add property-based tests for invariants such as byte round trips when the input space warrants them. Recheck adapter and HTTP contracts for public port changes. |
| PostgreSQL adapter or migration | Integration tests against a disposable PostgreSQL instance with migrations applied. Cover stored representation, rollback, uniqueness, and concurrent operations as applicable. |
| Axum handlers or route middleware | Router-level HTTP tests for methods, input limits, bytes, repeated headers, and response mapping. Use a real store for capture and transaction end-to-end checks. |
| Delivery worker or HTTP adapter | Run service tests for state transitions and local HTTP fixture tests for exact bytes, eligible headers, deadlines, and ambiguous responses. Use PostgreSQL integration for lease ownership and restart recovery. |
| Authentication, authorization, or redaction | Run HTTP security regressions for every protected operation, credential handling, reduced privileges, and demo session isolation where applicable. Inspect routine logs and response fields with synthetic identifiers. |
| Frontend components or API integration | Run component tests for rendering, states, and interactions. For changed journeys, run browser tests for navigation, replay, keyboard access, and session isolation with accessibility assertions. |
| Crate boundaries or architecture guard | Run `just architecture` and review port types, responsibilities, and transaction ownership. Run compile and tests for the affected packages. |

The capture service unit tests cover successful persistence, an unknown endpoint, and a storage failure. The integration suite verifies the production HTTP and SQLx adapters with an isolated PostgreSQL schema and a controlled HTTP receiver.

## First-release acceptance tests

The detailed expectations and user-visible states come from the approved design. [Release acceptance](design.md#release-acceptance)

| Scenario | Evidence |
| --- | --- |
| Capture and inspection | Compare received, stored, downloaded, and forwarded bytes for JSON, non-JSON, empty, and binary input. Preserve repeated header values as distinct records. Verify request method, target, and capture timestamp. |
| Compressed delivery | Verify the receiver sees unchanged compressed bytes and eligible `Content-Type` and `Content-Encoding` at the configured path and query. Verify transport, hop-by-hop, connection-nominated, and credential headers are handled according to the design. |
| Transactional capture | With forwarding enabled, commit the event and initial attempt together. A persistence or enqueue failure rolls back both. Check that the sender gets `202` after commit independently of the destination outcome. |
| Failed delivery and replay | Show the failure, update the destination, and replay. Check both attempts belong to the original event, each uses its own destination snapshot, and the prior outcome stays visible. A fresh key without an enabled destination returns `409`. |
| Idempotency and concurrency | Submit the same replay key concurrently and check one attempt ID and row. Retry after an accepted response is lost and the destination is edited or disabled. Check that the original attempt is returned. A deliberate new replay uses a new key. |
| Restart and ambiguity | Restart with queued work and observe delivery resume. When delivery may have happened without a definitive response, or the worker lease expires, check `Unknown`, the operator notice, and eligibility for manual replay. Check that an expired claim cannot overwrite the recorded outcome. |
| Operator access and redaction | Unauthenticated requests to reads, downloads, replay, and destination configuration are denied. Verify that access is scoped to the operator as designed and ingest keys are absent from inspector responses and routine application and proxy logs. |
| Demo isolation | Replay the seeded synthetic failure through the simulator, observe both results, and verify a second visitor sees the original fixture. Public ingestion and destination editing are disabled. |

## Security review

- For destination changes, review URL parsing at configuration and the effective destination at connection time. Define permitted schemes, hosts, and ports for the deployment. Check DNS resolution and rebinding resistance against the policy for the address actually used. Use outbound network restrictions as a second control and keep redirects disabled. Verify the public demo uses only the built-in simulator and keeps each visitor's attempts isolated.
- For authentication changes, check reads, byte downloads, replay, and destination writes individually. Enforce the operator's scope before revealing records or creating side effects. Preserve ingest-key redaction in the inspector and both application and proxy logs. Use masked sensitive header values in the UI and synthetic data in tests.
- For ingress and egress changes, review body, header, response, and time limits. Keep credentials and inbound host overrides out of forwarding by default. Preserve eligible representation headers and original body bytes. Recheck expiry and ambiguous delivery handling when deadlines change.
- For storage changes, review SQL parameters, least-privilege roles, protection of captured data and credentials, retention, migration safety, and concurrency. Check applicable advisories using Cargo Deny and scan changes for secrets using Gitleaks. Review any test artifact or log that can contain a sensitive value.

The first release uses a single-operator session and a server-side API token. Private delivery targets require an exact host-and-port allowlist, and deployments can enforce stricter egress rules. Capture defaults to 2 MiB and stored data remains until an operator removes it. [Deployment policy and limits](deployment.md)

## Codex and tools by phase

Codex assembles guidance from its global instructions through the repository root to the session's working directory. Per directory, `AGENTS.override.md` takes precedence over `AGENTS.md`. The root instructions link to the backend file for backend edits launched from the root. The repository skill lives under `.agents/skills/` and loads on demand for architectural reviews. Store release behavior in the design, workflow policy here, and record architecture decisions when they are approved. Use trusted project `.codex/config.toml` for repository MCP settings. [Codex instruction discovery](https://learn.chatgpt.com/docs/agent-configuration/agents-md), [Codex skills](https://learn.chatgpt.com/docs/build-skills), [Codex configuration](https://learn.chatgpt.com/docs/config-file/config-basic)

- Use Superpowers for planning, debugging, and verification. Rust Analyzer is available through the verified VS Code extension and the pinned `rust-analyzer` command. A native Codex language-server integration remains unverified. Run Cargo and Clippy for type and lint results in Codex. Consult the project-scoped Context7 server for version-specific APIs and use official upstream documentation if a library or version is missing. Use the repository architecture skill for code review of responsibilities and port contracts. The Cargo metadata guard fits the three-crate structure by checking the workspace's resolved package data directly.
- Use Rust's built-in tests and Nextest now. Add Tokio time controls, Tower helpers, Wiremock, Proptest, or SQLx test utilities when the corresponding scenario needs them. Add Testcontainers when real-database isolation and CI infrastructure warrant it. Consider Cargo Expand for macro investigation and Cargo Fuzz for an identified parser with a seed corpus. Cargo Deny already handles advisory checks, so a separate Cargo Audit check would repeat that work. Evaluate Semgrep when a concrete rule can catch a recurring regression and Trivy when an image or deployment artifact is available for scanning.
- The Next.js frontend uses strict TypeScript, ESLint, Prettier, and Knip. Vitest and Testing Library cover component behavior. Playwright covers operator and demo journeys and is part of frontend CI. See `frontend/AGENTS.md` for frontend conventions.

## Live browser verification

Run `just test-browser-live` with clean local operator and demo deployments and a controlled HTTP receiver reachable from the operator backend. Set `TEST_OPERATOR_ORIGIN`, `TEST_OPERATOR_PASSWORD`, and `TEST_DEMO_ORIGIN`. Set `TEST_FAILING_DESTINATION` to a URL that returns HTTP 503 and `TEST_WORKING_DESTINATION` to one that returns HTTP 204. Set `TEST_AMBIGUOUS_DESTINATION` to a URL that reads the request body and closes the connection without responding. Install Chromium from `frontend` with `npx playwright install chromium` before running the test. Set `TEST_SCREENSHOT_DIRECTORY` to save screenshots of the live application.
