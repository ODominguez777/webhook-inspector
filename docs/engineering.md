# Webhook Inspector engineering guide

[The first-release design](design.md) defines the application behavior. The engineering foundation covers the existing Rust capture service and its checks. Inspection, forwarding, replay, operator authentication, and the demo are release milestones.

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

The local server listens on `127.0.0.1:3001`. Check `GET /health` after startup. `POST /webhooks/{ingest_key}` requires a matching row in `webhook_endpoints` and accepts up to 2 MiB in the current implementation. The basic workspace test suite and static checks run without a live database.

### Operator event list

Run `just migrate` to apply the index for recent events. Set `OPERATOR_API_TOKEN` to a randomly generated 64-character hexadecimal token in the ignored backend `.env` or process environment. The event list is disabled when the variable is absent. A malformed configured token causes a startup error.

Send the token in the `Authorization: Bearer <token>` header to `GET /api/events`. The response contains the latest 50 event summaries, ordered by most recent capture time and then event ID. Each summary includes a redacted path and the current `capture_only` state. Keep the token server-side and use HTTPS if a deployment exposes this API through a reverse proxy.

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

Lefthook checks Rust formatting in the working checkout for Rust changes and scans staged changes for secrets at commit time. The pre-push hook runs the architecture check. Run the full suite before merging. GitHub Actions uses the Nextest `ci` profile and uploads the LCOV report as `rust-coverage`. Its separate Gitleaks job scans the checked-out Git history.

To run a hook manually in Windows PowerShell, use `git hook run pre-commit` or `git hook run pre-push`. Git for Windows supplies the shell Lefthook uses for its jobs.

After the checks have appeared on the remote, configure a ruleset for the default branch with owner approval. Require a pull request and the `Rust checks` and `Secret scan` status checks. Block force pushes and branch deletion. Require a review when an independent reviewer is available. Enable GitHub secret scanning and push protection where available. [GitHub branch protection guidance](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches), [GitHub secret scanning](https://docs.github.com/en/code-security/concepts/secret-security/secret-scanning)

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

The foundation includes capture service unit tests for successful persistence, an unknown endpoint, and a storage failure. The database, HTTP, property-based, browser, and security scenarios in the matrix guide test selection as those suites are added.

## First-release acceptance tests

Implement these scenarios with the corresponding features. The detailed expectations and user-visible states come from the [approved design](design.md#release-acceptance).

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

**Open decisions.** Resolve the self-hosted private-network destination policy before exposing live forwarding in a release. Define which private destinations may be reached and who can configure them. The design also leaves self-hosted authentication, release payload and response limits, and retention defaults open. The current capture limit is a property of the existing route.

## Codex and tools by phase

Codex assembles guidance from its global instructions through the repository root to the session's working directory. Per directory, `AGENTS.override.md` takes precedence over `AGENTS.md`. The root instructions link to the backend file for backend edits launched from the root. The repository skill lives under `.agents/skills/` and loads on demand for architectural reviews. Store release behavior in the design, workflow policy here, and record architecture decisions when they are approved. Use trusted project `.codex/config.toml` for repository MCP settings. [Codex instruction discovery](https://learn.chatgpt.com/docs/agent-configuration/agents-md), [Codex skills](https://learn.chatgpt.com/docs/build-skills), [Codex configuration](https://learn.chatgpt.com/docs/config-file/config-basic)

- Use Superpowers for planning, debugging, and verification. Rust Analyzer is available through the verified VS Code extension and the pinned `rust-analyzer` command. A native Codex language-server integration remains unverified. Run Cargo and Clippy for type and lint results in Codex. Consult the project-scoped Context7 server for version-specific APIs and use official upstream documentation if a library or version is missing. Use the repository architecture skill for code review of responsibilities and port contracts. The Cargo metadata guard fits the three-crate structure by checking the workspace's resolved package data directly.
- Use Rust's built-in tests and Nextest now. Add Tokio time controls, Tower helpers, Wiremock, Proptest, or SQLx test utilities when the corresponding scenario needs them. Add Testcontainers when real-database isolation and CI infrastructure warrant it. Consider Cargo Expand for macro investigation and Cargo Fuzz for an identified parser with a seed corpus. Cargo Deny already handles advisory checks, so a separate Cargo Audit check would repeat that work. Evaluate Semgrep when a concrete rule can catch a recurring regression and Trivy when an image or deployment artifact is available for scanning.
- The frontend starts with an approved Next.js app and API contracts. At that point add `frontend/AGENTS.md`, a lockfile, strict TypeScript, Next.js ESLint for correctness, Prettier for formatting, and Knip for unused exports and dependencies. Use feature-oriented modules and enforce import boundaries if the first features establish a useful boundary. Add Vitest and Testing Library for component behavior, Playwright for working browser journeys, and axe-core checks alongside keyboard and responsive review. Use Impeccable, Vercel React Best Practices, and Playwright MCP when a frontend task benefits from them. Add frontend CI when those commands exercise real code. Revisit Storybook once the app has reusable components worth documenting.
