# First-release checklist

Baseline is `5f2fd93`. Work is on `codex/first-release`. Capture and the recent event list were already merged.

- [x] Complete authenticated inspection and endpoint provisioning. Live HTTP and PostgreSQL tests passed.
- [x] Persist delivery attempts atomically, run the worker, and support idempotent replay. Live integration covers rollback, competing workers, restart, and ambiguous outcomes.
- [x] Verify operator sessions, destination policy, and public demo isolation. Live integration and Chromium covered the operator and demo.
- [x] Exercise login, capture, download, forwarding, replay, and the ambiguous outcome warning in Chromium against the production containers. Save actual screenshots in `docs/screenshots/`.
- [x] Run frontend lint, formatting, TypeScript, Knip, dependency audit, and production build. Verify operator and demo scenarios in Vitest and Playwright.
- [x] Verify migrations, PostgreSQL concurrency, and production container builds. The CI workflow passes `actionlint`.
- [x] Verify both Compose configurations and document startup, migration, security settings, and retention.

GitHub-hosted CI will run when the branch is pushed. A publicly hosted demo and a project license require the owner's approval.
