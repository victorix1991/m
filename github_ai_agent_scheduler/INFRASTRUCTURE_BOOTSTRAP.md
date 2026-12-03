# INFRASTRUCTURE_BOOTSTRAP.md

## Goal

Build the minimum infrastructure required for an AI-agent-readable scheduler platform.

## Phase 1

```text
D1
+
Cron
+
Dispatcher
+
Queue
+
Worker
```

## Phase 1.5: Browser Execution

Add Browser Run as a first-class executor without changing the Scheduler model:

```text
Run
 ↓
Queue
 ↓
BrowserRunExecutor
 ↓
Cloudflare Browser Run
 ↓
D1
```

Use Quick Actions for simple stateless operations such as screenshot, PDF, scraping, or structured extraction. Use Browser Sessions for interactive automation requiring Playwright, Puppeteer, CDP, or Stagehand.

The browser capability is exposed as `executor_type: browser`. It is not a new scheduler, queue, or source of truth.

When implemented inside a Cloudflare Worker, configure a Browser Run browser binding and keep the binding name stable across environments. The current Cloudflare quick-action API requires an appropriate compatibility date; the exact date should follow the current Cloudflare documentation at implementation time.


### D1

Core tables:

```text
jobs
schedules
runs
attempts
events
dependencies
executions
```

Important invariants include:

```text
UNIQUE(schedule_id, scheduled_at)
UNIQUE(run_id, attempt_number)
UNIQUE(execution_id)
```

### Cron

Cron is a wake-up trigger only.

```text
Cron -> Dispatcher
```

Do not create one Cron per business Job.

### Dispatcher

```text
find due schedules
-> create Run
-> advance next_run_at
-> evaluate dependency/policy
-> enqueue run_id
```

### Queue

Queue is delivery only.

Recommended message:

```json
{"run_id":"run_xxx"}
```

Assume at-least-once delivery.

### Worker

```text
receive
-> load Run from D1
-> validate
-> claim Attempt
-> execute
-> persist result
-> update Run
-> emit Event
```

The Worker must be idempotent.

### Reconciliation

Periodically inspect:

- overdue schedules
- stale running attempts
- expired leases
- retryable failures
- missing delivery

### Agent-facing Control Plane

Expose stable APIs around domain concepts:

```text
POST /v1/jobs
GET  /v1/jobs
POST /v1/schedules
GET  /v1/schedules
POST /v1/runs
GET  /v1/runs/:id
POST /v1/runs/:id/cancel
GET  /v1/capabilities
GET  /v1/health
GET  /v1/ready
```

The agent should operate through these domain-level contracts rather than directly manipulating Cloudflare primitives.

## Phase 2

Add only when needed:

```text
Event
Dependency
Concurrency
Resource Lock
```

## Phase 3

Add:

```text
Workflow
```

only for long-lived, multi-step, waiting or resumable work.

## Phase 4

Add only for concrete requirements:

```text
DO
KV
Sharding
Rate Limiting
```
