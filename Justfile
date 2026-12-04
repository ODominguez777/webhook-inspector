set minimum-version := "1.56.0"

[windows]
set shell := ["cmd.exe", "/d", "/c"]

python := if os() == "windows" { "python" } else { "python3" }

[private]
default:
    @just --list

# Verify the development tools and install the repository hooks.
setup:
    rustc --version
    rust-analyzer --version
    cargo fmt --version
    cargo clippy --version
    cargo nextest --version
    cargo deny --version
    cargo machete --version
    cargo llvm-cov --version
    sqlx --version
    {{python}} --version
    gitleaks version
    lefthook version
    lefthook install

# Run the server from the directory containing its local .env file.
[working-directory: "backend"]
dev:
    cargo run --locked --bin webhook-inspector

# Apply pending PostgreSQL migrations using the backend environment.
[working-directory: "backend"]
migrate:
    sqlx migrate run

# List imported endpoints awaiting review with the trusted PostgreSQL connection.
review-imports:
    node tools/review_imports.mjs list

# Format the Rust workspace.
[working-directory: "backend"]
fmt:
    cargo fmt --all

# Verify workspace formatting.
[working-directory: "backend"]
fmt-check:
    cargo fmt --all -- --check

# Run Clippy on the workspace, including test targets.
[working-directory: "backend"]
lint:
    cargo clippy --locked --workspace --all-targets -- -D warnings

# Type-check the workspace and its test targets.
[working-directory: "backend"]
compile:
    cargo check --locked --workspace --all-targets

# Run the fast local checks.
check: fmt-check architecture compile

# Run the core crate's tests with Nextest.
[working-directory: "backend"]
test-core:
    cargo nextest run --locked -p webhook-core

# Run workspace tests with Nextest, then run Rust documentation tests.
test-all: _test-workspace doctest

[working-directory: "backend"]
_test-workspace:
    cargo nextest run --locked --workspace

# Run the workspace's Rust documentation tests.
[working-directory: "backend"]
doctest:
    cargo test --locked --workspace --doc

# Run the workspace suite and write the LCOV report to backend/target/coverage.lcov.
[working-directory: "backend"]
coverage:
    cargo llvm-cov nextest --locked --workspace --lcov --output-path target/coverage.lcov
    cargo llvm-cov report --workspace

# Check dependencies for advisories, license violations, bans, and unapproved sources.
[working-directory: "backend"]
audit:
    cargo deny --locked --workspace --config deny.toml check --show-stats

# Find unused direct dependencies, including in workspace member crates.
unused-deps:
    cargo machete --skip-target-dir backend

# Enforce the Rust workspace's dependency boundaries.
architecture:
    {{python}} tools/check_architecture.py

# Run the backend CI checks. Coverage runs the workspace's executable tests.
ci: check lint audit unused-deps doctest coverage

# Build the backend test executable before exercising PostgreSQL and real HTTP.
[working-directory: "backend"]
_integration-build:
    cargo build --locked --bin webhook-inspector

# Exercise member invitations with a verified identity fixture and PostgreSQL.
[working-directory: "backend"]
_integration-members:
    cargo test --locked --bin webhook-inspector invited_first_administrator -- --ignored

# Run release integration tests in an isolated schema in TEST_DATABASE_URL.
test-integration: _integration-build _integration-members
    node tools/test_backend.mjs

# Measure synthetic capture, queue and delivery latency using disposable loopback PostgreSQL.
measure-latency: _integration-build
    node tools/test_backend.mjs --measure-latency

# Run the Next.js development server with frontend/.env.local.
[working-directory: "frontend"]
frontend-dev:
    npm run dev

# Build the Next.js application for production.
[working-directory: "frontend"]
frontend-build:
    npm run build

# Run the frontend checks and component tests.
[working-directory: "frontend"]
frontend-check:
    npm run format:check
    npm run lint
    npm run typecheck
    npm run knip
    npm test
    npm audit --omit=dev --audit-level=high

# Exercise the production build in Playwright.
[working-directory: "frontend"]
test-browser: frontend-build
    npm run test:e2e

# Exercise both running deployments and a controlled HTTP receiver in Chromium.
test-browser-live:
    node tools/smoke_browser.mjs

# Build both production images without starting services.
compose-build:
    docker compose --env-file .env.compose build

# Start PostgreSQL, apply migrations, and start both production app services.
compose-up:
    docker compose --env-file .env.compose up --build --detach --wait

# Stop the operator deployment and preserve the database volume.
compose-down:
    docker compose --env-file .env.compose down

# Start the isolated demo frontend.
demo-up:
    docker compose --env-file .env.demo -f compose.demo.yml -p webhook-inspector-demo up --build --detach --wait

# Stop the demo frontend.
demo-down:
    docker compose --env-file .env.demo -f compose.demo.yml -p webhook-inspector-demo down
