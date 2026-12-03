# CAPABILITIES.md

## Platform capability registry

The initial platform intentionally exposes only the minimum runtime.

### Available

- Job
- Schedule
- Manual Run
- D1 persistence
- Cron trigger
- Dispatcher
- Queue delivery
- Worker executor
- Browser Run executor
- Retry
- Idempotency
- Reconciliation
- Health / readiness
- Basic observability

### Planned / disabled by default

- Workflow
- Event / Dependency graph
- Resource locks
- GitHub Actions executor
- HTTP executor
- Durable Objects
- KV
- Sharding
- Rate limiting

## Agent rule

An AI agent must check this file before assuming a capability exists.

The agent should request a platform capability such as:

- `job`
- `schedule`
- `run`
- `worker-executor`
- `browser-executor`

rather than directly creating Cloudflare infrastructure such as a Queue, Worker binding, or D1 database.
