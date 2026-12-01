# Webhook Inspector

- Use [the approved design](docs/design.md) for behavior and architecture. Use [the engineering guide](docs/engineering.md) for setup, verification, and release criteria. Read [backend guidance](backend/AGENTS.md) for changes under `backend/`.
- Keep the backend as one Rust process using Axum, Tokio, and SQLx, backed by PostgreSQL. Next.js, React, and TypeScript are the approved frontend stack. Use Docker for packaging and GitHub Actions for CI.
- Use the root `Justfile`. For Rust changes, start with `just check` and tests for the affected behavior. Widen coverage for shared contracts and dependencies. Run `just ci` before merging or confirm the corresponding CI checks on the current commit. Report the checks actually run and any outstanding verification.
- Reuse the existing interfaces and preserve behavior during refactors. Add dependencies when they meet a current need. Review maintenance, advisories, licensing, and existing alternatives. Keep lockfiles current.
- Keep credentials and captured customer data out of commits, fixtures, and routine logs. Consult the [security review](docs/engineering.md#security-review) for changes to ingress, inspection, delivery, or the demo.
- Keep documentation with the behavior or decision it describes. Seek approval before changing the stack, deployment topology, crate boundaries, or approved contracts and security policies. Record the approved decision in the relevant design or decision document.
