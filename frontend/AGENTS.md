# Frontend guidance

- Follow the release design and engineering guide in `../docs/`.
- Keep the Axum operator API token, backend URL, operator password, and session signing secret in server-only code. Only allow explicit inspection paths through the browser API. Generate Authorization server-side and require same-origin writes.
- Run demo mode with its synthetic simulator and independent session state. Keep demo traffic out of the operator backend.
- Use `npm ci`, then run `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run knip`, `npm test`, and `npm run build`. After building, install Chromium with `npx playwright install chromium` and run `npm run test:e2e`.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
