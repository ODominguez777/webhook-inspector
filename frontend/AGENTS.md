# Frontend guidance

- Follow the release design and engineering guide in `../docs/`.
- Keep the Axum operator API token, backend URL, operator password, and session signing secret in server-only code. Only allow explicit inspection paths through the browser API. Generate Authorization server-side and require same-origin writes.
- Run demo mode with its synthetic simulator and independent session state. Keep demo traffic out of the operator backend.
- Use `npm ci`, then run `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run knip`, `npm test`, and `npm run build`. After building, install Chromium with `npx playwright install chromium` and run `npm run test:e2e`.
