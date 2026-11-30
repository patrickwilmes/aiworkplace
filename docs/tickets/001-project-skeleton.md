# 001 Project skeleton and walking skeleton
Status: todo | Milestone: 1 | Blocked by: none

Single-package TypeScript repo with `server/`, `web/`, `shared/`. Vite+React+Tailwind+shadcn/ui+TanStack Router/Query on the web; Fastify (or Hono)+Zod on the server; SQLite via better-sqlite3+Drizzle with migration runner at `~/.aiworkplace/db.sqlite`; SSE channel.

Acceptance:
- `npm run dev` runs both; `npm start` serves the built UI from the server on `127.0.0.1`.
- A `/api/health` round trip is rendered in the UI with shared Zod types.
- Server rejects requests with foreign `Origin`/`Host`; test proves it.
- `execFile` wrapper (arg arrays, timeout, bounded concurrency) with unit tests; no shell strings anywhere.
- Lint, typecheck, test scripts and CI-ready `npm test`.
