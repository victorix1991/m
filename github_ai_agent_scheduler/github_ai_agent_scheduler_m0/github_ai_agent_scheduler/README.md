# GitHub AI Agent Scheduler

Cloudflare-first personal task scheduler.

## Architecture baseline

- One Cloudflare Worker as the application/dispatcher entrypoint.
- One D1 database as authoritative task state.
- Logical modules under `src/modules/*`; no per-domain Workers.
- R2 is reserved for large objects/results/logs and later offline outbox.
- Durable Objects are reserved for future strongly-consistent budget/rate-limit coordination.
- KV is cache only and must be rebuildable.
- Pull Executor is separate from the Worker and calls the Worker API.
- M0 deliberately excludes Queue Push, Cron/interval scheduling, batch Claim, ingest, UI, budget reservation, multi-shard failover, and offline R2 outbox.

## Current implementation

This repository is the M0 foundation and is intentionally small. It contains:

- Hono router
- HMAC + timestamp + nonce verification
- D1 schema/migration
- TaskStore
- atomic single-task Claim
- Start / Heartbeat / Complete / Fail
- reclaim of expired leases
- healthz / readyz
- minimal protected task creation
- demo.echo executor
- unit tests for state transitions and HMAC

Before production deployment, run the real D1 concurrency/contract tests against a staging D1. SQLite/local success is not sufficient for the release gate.

## Commands

```bash
npm install
npm run typecheck
npm test
npm run dev
```

Deploy:

```bash
npx wrangler d1 migrations apply scheduler --remote
npx wrangler deploy
```

Never put HMAC secrets in source, D1, browser code, or `wrangler.toml`.
