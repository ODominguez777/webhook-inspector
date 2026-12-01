# Rust backend

- Put application services, domain models, and ports in `crates/webhook-core/`. Keep Axum, SQLx, and the outbound HTTP client out of core, including framework-specific data and errors exposed through ports.
- Put PostgreSQL and outbound HTTP adapters in `crates/webhook-infra/`. Translate adapter errors at the port boundary and keep SQL transactions and claims in the store implementation. Database migrations live in `migrations/`.
- The `webhook-server` package owns Axum handlers, configuration, and dependency wiring. Handlers translate HTTP input and output and delegate use cases to application services.
- Run `just architecture` when manifests, crate boundaries, or the architecture guard change. Review responsibility and contracts with `$rust-architecture-review` when those boundaries move.
- Select tests using the [test matrix](../docs/engineering.md#development-test-policy). Preserve original body bytes and repeated header values. Capture acknowledgment follows successful persistence. Changes to replay or delivery must preserve idempotency, attempt history, and lease ownership as defined by the design.
