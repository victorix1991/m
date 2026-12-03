# ARCHITECTURE.md

# AI Agent Scheduler & Job Orchestration

## 1. Core architecture

```text
Trigger
  ↓
Run
  ↓
Dependency / Policy
  ↓
Queue
  ↓
Worker / Workflow / DO
  ↓
Event
  ↓
Other Jobs
```

And:

```text
D1 = Source of Truth
```

Component meanings:

```text
Schedule   = when work should be produced
Job        = stable business capability
Run        = one logical execution
Attempt    = one technical execution attempt
Dependency = when execution is allowed
Queue      = reliable delivery
Worker     = short execution
Workflow   = long execution
Event      = decoupling
DO         = strong local coordination
KV         = cache / non-critical configuration
```

## 2. Domain model

```text
Schedule
Job
Run
Attempt
Event
Dependency
Execution
```

Schedule and Job are separate.

A Schedule creates a Run; it does not execute business logic.

## 3. Run lifecycle

```text
CREATED
  ↓
WAITING
  ↓
QUEUED
  ↓
RUNNING
  ├── SUCCEEDED
  ├── FAILED
  └── RETRYING -> QUEUED
```

Cancellation may move:

```text
CREATED / WAITING / QUEUED / RUNNING
  ↓
CANCELLED
```

Retry creates a new Attempt, not a new Run.

## 4. D1

D1 is the canonical state store for:

```text
Job
Schedule
Run
Attempt
Event
Dependency
Execution
```

Queue messages and Worker memory are not sources of truth.

## 5. Trigger and dispatcher

Cron is a simple wake-up mechanism.

```text
Cron -> Dispatcher -> D1
```

Dispatcher:

```text
find due schedules
-> create Run
-> update next_run_at
-> evaluate Dependency / Policy
-> enqueue Run
```

Dispatcher must not run business logic.

## 6. Queue

Queue is delivery only.

Recommended message:

```json
{
  "run_id": "run_xxx"
}
```

The platform must assume at-least-once delivery.

Repeated delivery must not create repeated business side effects.

## 7. Worker

Worker flow:

```text
Queue
 -> load Run
 -> validate state
 -> claim Attempt
 -> execute
 -> persist result
 -> update Run
 -> emit Event
```

Worker is for short-lived work and must be idempotent.

## 8. Retry

Retry is owned by the Scheduler / Run layer.

Typical policy:

```text
max_attempts
backoff
retryable_errors
timeout
```

## 9. Workflow

Workflow is only for:

- long-lived work
- multi-step processes
- waiting for callbacks
- resumable execution

A task that can be completed by a normal Worker should remain a Worker task.

## 10. Event and Dependency

Do not directly chain Jobs.

Wrong:

```text
Job A -> Job B
```

Correct:

```text
Job A
  ↓
Event
  ↓
Dependency
  ↓
Job B
```

Trigger and Dependency are separate concepts.

## 11. Durable Object

DO is disabled by default.

Use it only when there is a concrete requirement for:

- shared strong state
- local serialization
- entity-scoped coordination
- strong local concurrency control
- rate limiting

DO must not become a global scheduler.

## 12. KV

KV is not core state.

Use it for:

- cache
- feature flags
- non-critical configuration
- read optimization

## 13. Executor abstraction

Jobs should depend on an Executor abstraction.

```text
Executor
├── WorkerExecutor
├── BrowserRunExecutor
├── WorkflowExecutor
├── GitHubActionsExecutor
└── HttpExecutor
```

Phase 1 uses Worker execution. Phase 1.5 adds Browser Run as the first specialized executor.

## 14. Reliability model

Assume:

```text
Cron can miss
Queue can duplicate
Worker can crash
Workflow can interrupt
External executor can timeout
Callbacks can duplicate
```

Recovery must be possible from D1.

Use lease / heartbeat for long-running execution where necessary.

## 15. Infrastructure phases

Phase 1:

```text
D1
Cron
Dispatcher
Queue
Worker
```

Phase 1.5:

```text
BrowserRunExecutor
Cloudflare Browser Run
```

Phase 2:

```text
Event
Dependency
Concurrency
Resource Lock
```

Phase 3:

```text
Workflow
```

Phase 4:

```text
DO / KV / Sharding / Rate Limiting
```

Only add later infrastructure when a real requirement exists.

## 16. Agent mental model

Before modifying code, the agent must classify a change as one or more of:

```text
Trigger
Job
Run
Attempt
Dependency
Queue
Execution
Event
State
Coordination
Cache
```

If it cannot classify the request, it must analyze the architecture before coding.
