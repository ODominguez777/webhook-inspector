---
name: rust-architecture-review
description: Use when reviewing Webhook Inspector Rust changes to crate dependencies, port contracts, module responsibilities, transaction ownership, or the architecture guard.
---

# Review Rust architecture

1. Read the changed manifests, the affected port and its callers, and the relevant section of the [approved design](../../../docs/design.md). Run `just architecture` from the repository root.
2. Trace the changed use case from Axum through core and the port to its adapter. Look for framework semantics in core even when the types are generic. For example, a `String` carrying a PostgreSQL error code through a core port still couples the application to PostgreSQL. The adapter should map it to an application error.
3. Identify where correctness depends on atomicity or ownership. Trace capture and enqueue, replay key lookup and destination selection, or worker claim and finish as applicable. Flag a split transaction or transport-layer business rule with the observable case it breaks.
4. When the [guard](../../../tools/check_architecture.py) changes, check Cargo package identities, aliases, and transitive paths with all features enabled. Verify that the guard accepts an allowed edge and rejects the relevant forbidden path. Check new HTTP client package names against the core policy.

Report actionable findings with file and line references, the design invariant at risk, and the guard result. State any verification you could not run.
