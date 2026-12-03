# INTERFACE_CONTRACTS.md

> Architecture constitution for AI agents working on the scheduler.
>
> This document defines **module boundaries, contracts, invariants, and allowed state transitions**.
> It intentionally does not prescribe implementation details unless those details are required to preserve an invariant.

---

## 0. Purpose

This scheduler is designed to be:

- simple
- recoverable
- observable
- idempotent
- extensible
- understandable by both humans and AI agents

It is **not** intended to become a general-purpose Airflow/Temporal clone.

The architecture borrows selected ideas from mature systems:

- CloudEvents → Event Contract
- Temporal → Run / Attempt / Retry semantics
- Kubernetes → State / Condition / Lease semantics
- OpenTelemetry → Observability
- Stripe-style idempotency → Idempotent execution

Only the minimum concepts needed by this scheduler should be adopted.

---

# 1. Core Architecture

The canonical flow is:

```text
Trigger
  ↓
Run
  ↓
Dependency / Policy
  ↓
Queue
  ↓
Executor
  ↓
Event
  ↓
Other Runs / Dependencies
```

With optional components:

```text
                         ┌──────────────┐
                         │   Schedule   │
                         └──────┬───────┘
                                │
                                ▼
                         ┌──────────────┐
                         │     Run      │
                         └──────┬───────┘
                                │
                     ┌──────────┴──────────┐
                     │                     │
                     ▼                     ▼
              Dependency / Policy       Retry
                     │                     │
                     └──────────┬──────────┘
                                ▼
                         ┌──────────────┐
                         │    Queue     │
                         └──────┬───────┘
                                ▼
                         ┌──────────────┐
                         │   Executor   │
                         └──────┬───────┘
                                │
                    ┌───────────┼───────────┐
                    ▼           ▼           ▼
                  Worker     Workflow    External
                                        Executor
                    │           │           │
                    └───────────┴───────────┘
                                │
                                ▼
                              Event
```

### System boundaries

| Concern | Owner |
|---|---|
| Schedule definition | Scheduler |
| Run creation | Scheduler |
| Dependency readiness | Dependency / Policy layer |
| Delivery | Queue |
| Short execution | Worker |
| Long-running execution | Workflow |
| Browser execution | BrowserRunExecutor |
| Browser execution | Browser Run Executor |
| External execution | Executor adapter |
| Retry decision | Scheduler / Retry layer |
| Business state | Application / D1 |
| Cross-job fact | Event |
| Strong local coordination | Optional DO / lock |
| Cache | KV |
| Observability | OpenTelemetry-compatible layer |

---

# 2. Non-Negotiable Rules

AI agents MUST preserve these rules.

## 2.1 D1 is the source of truth

Core state MUST NOT depend on Queue, KV, or in-memory Worker state.

Core state includes:

- Schedule
- Job
- Run
- Attempt
- Event
- Dependency
- Execution
- retry state
- terminal result

Queue is transport, not state.

KV is cache/config, not source of truth.

---

## 2.2 Schedule is not Run

A Schedule describes **when work should be produced**.

A Run represents **one logical execution**.

```text
Schedule:
  sync_orders / every hour

Run:
  sync_orders / 2026-12-03T08:00:00Z
```

Never use Schedule as the execution record.

---

## 2.3 Run is not Attempt

One Run may contain multiple Attempts.

```text
Run #123
  Attempt #1 → timeout
  Attempt #2 → 500
  Attempt #3 → success

Run #123 → SUCCEEDED
```

Retries MUST NOT create a new logical Run.

---

## 2.4 Jobs must not directly call Jobs

Forbidden:

```text
Job A → Job B
Worker A → Worker B
Cron A → Cron B
```

Preferred:

```text
Job A
  ↓
Event
  ↓
Dependency evaluation
  ↓
Run B
```

This keeps job relationships declarative and observable.

---

## 2.5 Queue is at-least-once delivery

Agents MUST assume duplicate delivery.

Therefore:

```text
duplicate Queue message
        ≠
duplicate business effect
```

Every executor must be idempotent.

---

## 2.6 Worker does not own scheduling policy

Worker MUST NOT:

- create Schedule
- decide retry policy
- create another Job's Run directly
- mutate unrelated Runs
- implement a second retry framework
- use Queue as business state

Worker reports execution results.

Scheduler decides what happens next.

---

## 2.7 Cron is a trigger, not the orchestration engine

Cron should wake the dispatcher/reconciliation loop.

Cron MUST NOT contain complex business dependency logic.

Preferred:

```text
Cron → Dispatcher → D1 → Run → Queue
```

Not:

```text
Cron → Job A → Job B → Job C
```

---

## 2.8 Durable Objects are optional

DO is NOT part of the default architecture.

Use DO only when there is a concrete requirement for:

- serialized access to one resource
- strong local coordination
- actor-like state ownership
- long-lived coordination
- per-resource concurrency control
- rate limiting that requires serialized state

Do not introduce DO merely because it is available.

---

# 3. Contract Hierarchy

The architecture is organized into six core contracts:

```text
01 State Contract
02 Run & Attempt Contract
03 Queue & Executor Contract
04 Event & Dependency Contract
05 Retry & Idempotency Contract
06 Observability & Error Contract
```

Supporting contracts:

```text
Schedule Contract
Execution Contract
Resource Lock Contract
```

These are subordinate to the six core contracts.

---

# 4. State Contract

State transitions are controlled.

A component may only perform transitions assigned to it.

## 4.1 Run state machine

Canonical states:

```text
CREATED
   ↓
WAITING
   ↓
QUEUED
   ↓
RUNNING
   ├──────────────→ SUCCEEDED
   ├──────────────→ FAILED
   ├──────────────→ CANCELLED
   └──────────────→ RETRYING
                         ↓
                       QUEUED
```

Not every Run must use every state.

For example, a Run with no dependency may go:

```text
CREATED → QUEUED → RUNNING → SUCCEEDED
```

## 4.2 Allowed state owners

| Transition | Owner |
|---|---|
| CREATED → WAITING | Scheduler / Dependency layer |
| CREATED → QUEUED | Scheduler |
| WAITING → QUEUED | Dependency layer |
| QUEUED → RUNNING | Executor |
| RUNNING → SUCCEEDED | Executor |
| RUNNING → FAILED | Executor |
| RUNNING → CANCELLED | Cancellation controller |
| FAILED → RETRYING | Retry layer |
| RETRYING → QUEUED | Retry layer |

No component may arbitrarily mutate another component's state.

## 4.3 State transition requirements

Every state mutation MUST be:

- atomic where required
- validated against the current state
- idempotent where possible
- observable
- safe under duplicate delivery

---

# 5. Schedule Contract

A Schedule defines when a Run should be created.

Example:

```ts
interface Schedule {
  schedule_id: string
  job_id: string

  trigger_type: "cron" | "event" | "manual"

  cron?: string
  timezone?: string

  enabled: boolean

  next_run_at?: string
  last_run_at?: string

  concurrency_policy?: "allow" | "forbid" | "queue" | "replace"

  input?: unknown
}
```

## 5.1 Schedule invariant

For time-based scheduling:

```text
(schedule_id, scheduled_at)
        ↓
at most one logical Run
```

This MUST be enforced by a database constraint or equivalent atomic operation.

## 5.2 Schedule responsibilities

Schedule MAY:

- calculate or store next trigger time
- create Run
- update scheduling metadata
- apply schedule-level concurrency policy

Schedule MUST NOT:

- execute business logic
- call another Job
- contain dependency orchestration
- perform external business operations

---

# 6. Run & Attempt Contract

## 6.1 Run

```ts
interface Run {
  run_id: string

  schedule_id?: string
  job_id: string

  trigger_type: "cron" | "event" | "manual"

  scheduled_at?: string
  created_at: string

  status:
    | "CREATED"
    | "WAITING"
    | "QUEUED"
    | "RUNNING"
    | "RETRYING"
    | "SUCCEEDED"
    | "FAILED"
    | "CANCELLED"

  attempt_count: number

  input?: unknown
  output?: unknown
  error?: ErrorInfo
}
```

## 6.2 Attempt

```ts
interface Attempt {
  attempt_id: string
  run_id: string

  attempt_number: number

  status:
    | "CREATED"
    | "RUNNING"
    | "SUCCEEDED"
    | "FAILED"
    | "CANCELLED"

  executor_type: string
  executor_id?: string

  started_at?: string
  finished_at?: string

  error?: ErrorInfo
}
```

## 6.3 Invariants

1. One Run represents one logical execution.
2. One Run may have multiple Attempts.
3. Attempt numbers are monotonically increasing.
4. A successful Run MUST have a successful Attempt.
5. A failed Run MUST have a terminal failed Attempt unless explicitly cancelled.
6. Retrying MUST NOT create a new logical Run.

---

# 7. Queue Message Contract

Queue messages are delivery envelopes.

Recommended minimal message:

```json
{
  "message_id": "msg_xxx",
  "run_id": "run_xxx",
  "schema_version": 1
}
```

Optional:

```json
{
  "message_id": "msg_xxx",
  "run_id": "run_xxx",
  "attempt_id": "attempt_xxx",
  "schema_version": 1
}
```

## 7.1 Queue rules

Queue MUST be treated as:

- at-least-once delivery
- transient transport
- non-authoritative

Queue MUST NOT be treated as:

- Run database
- retry database
- business state
- dependency state

## 7.2 Consumer behavior

Consumer MUST:

1. receive message
2. load Run from D1
3. verify the Run is executable
4. create/claim the appropriate Attempt
5. execute
6. persist result
7. acknowledge/remove the message according to the queue semantics

If the Run is already terminal, duplicate delivery should become a no-op.

---

# 8. Executor Contract

All execution backends should present a common abstraction.

```ts
interface Executor {
  execute(
    run: Run,
    attempt: Attempt
  ): Promise<ExecutionResult>
}
```

Result:

```ts
interface ExecutionResult {
  status: "SUCCEEDED" | "FAILED"

  output?: unknown
  error?: ErrorInfo

  external_id?: string
}
```

Implementations may include:

```text
WorkerExecutor
BrowserRunExecutor
WorkflowExecutor
GitHubActionsExecutor
HttpExecutor
KubernetesExecutor
```

The Scheduler should not depend on the concrete executor implementation.

---

# 9. Execution Contract

Execution represents the technical execution instance behind a Run.

```ts
interface Execution {
  execution_id: string
  run_id: string
  attempt_id: string

  executor_type: string

  status:
    | "PENDING"
    | "RUNNING"
    | "SUCCEEDED"
    | "FAILED"
    | "CANCELLED"

  external_id?: string

  started_at?: string
  finished_at?: string
}
```

Example:

```text
Run
 ↓
Attempt
 ↓
Execution
 ↓
GitHub Actions run #123
```

This allows the scheduler to support different execution systems without changing the Run model.

---

# 10. Event Contract

Events represent facts that have already happened.

Recommended CloudEvents-inspired structure:

```json
{
  "specversion": "1.0",
  "id": "evt_xxx",
  "type": "orders.synced",
  "source": "job/sync_orders",
  "subject": "run/run_xxx",
  "time": "2026-12-03T08:01:32Z",
  "datacontenttype": "application/json",
  "data": {
    "order_count": 123
  }
}
```

Minimum internal fields:

```text
event_id
event_type
source
run_id
occurred_at
schema_version
payload
```

## 10.1 Event rules

Event is a fact:

```text
orders.synced
```

Event is not a command:

```text
please.sync.inventory
```

Events should be immutable after publication.

Event IDs must be unique.

Event consumers must tolerate duplicate delivery.

---

# 11. Dependency Contract

Dependency defines when a Job is eligible to run.

Example:

```text
orders.synced
inventory.synced
       ↓
generate_report
```

Conceptual model:

```ts
interface Dependency {
  dependency_id: string

  job_id: string

  event_type: string

  condition?: unknown

  mode?: "all" | "any"
}
```

Important distinction:

```text
Event
= what happened

Dependency
= what must be true before this Job may run
```

Never collapse these concepts.

## 11.1 Preferred flow

```text
Executor
   ↓
Event
   ↓
Dependency evaluation
   ↓
Run becomes eligible
   ↓
Queue
```

Avoid:

```text
Executor → directly create another Job's Run
```

---

# 12. Retry Contract

Retry belongs to the Run/Scheduler layer.

Recommended policy:

```ts
interface RetryPolicy {
  max_attempts: number

  initial_backoff_ms: number
  max_backoff_ms: number
  backoff_multiplier: number

  retryable_errors?: string[]
  non_retryable_errors?: string[]
}
```

Example:

```json
{
  "max_attempts": 5,
  "initial_backoff_ms": 1000,
  "max_backoff_ms": 60000,
  "backoff_multiplier": 2
}
```

Conceptually:

```text
Attempt 1 → failure
    ↓
Retry decision
    ↓
Attempt 2
    ↓
Retry decision
    ↓
Attempt 3
```

Worker reports failure.

Scheduler decides whether to retry.

Worker MUST NOT implement its own independent retry state machine.

---

# 13. Idempotency Contract

Because Queue delivery is at-least-once, execution must be idempotent.

## 13.1 Required principle

```text
same logical operation
        ↓
same idempotency identity
        ↓
duplicate delivery does not duplicate side effects
```

A Run is normally the primary business idempotency identity.

Example:

```text
run_id = run_123
```

Repeated execution attempts:

```text
process(run_123)
process(run_123)
```

must not cause unintended duplicate business effects.

Examples of protected side effects:

- sending the same email twice
- creating the same order twice
- charging twice
- creating duplicate records
- issuing duplicate external API operations

## 13.2 Idempotency context

```ts
interface IdempotencyContext {
  key: string
  scope: string
}
```

The exact persistence mechanism is implementation-specific.

The invariant is not.

---

# 14. Error Contract

Errors should be structured and machine-readable.

Recommended:

```ts
interface ErrorInfo {
  code: string

  message: string

  category:
    | "TRANSIENT"
    | "PERMANENT"
    | "TIMEOUT"
    | "CANCELLED"
    | "RATE_LIMITED"
    | "UNKNOWN"

  retryable: boolean

  details?: unknown
}
```

Example:

```json
{
  "code": "GITHUB_RATE_LIMIT",
  "message": "GitHub API rate limit exceeded",
  "category": "RATE_LIMITED",
  "retryable": true
}
```

## 14.1 Rules

- `code` is stable and machine-readable.
- `message` is human-readable.
- `retryable` expresses executor knowledge about the error.
- Retry policy remains the scheduler's responsibility.
- Sensitive data must not be placed into error messages or logs.

---

# 15. Resource Lock Contract

Resource locking is optional.

Do not introduce a global lock service unless actual contention requires it.

Conceptual contract:

```ts
interface ResourceLock {
  resource_key: string

  owner_id: string

  lease_until: string
}
```

Operations:

```text
acquire(resource_key)
renew(resource_key)
release(resource_key)
```

Possible implementations:

```text
D1 transaction
DO
database lease
external coordination service
```

The contract should describe the behavior, not force one implementation.

## 15.1 When DO is justified

A DO is justified when the resource requires serialized, strongly coordinated state, for example:

```text
github:repo:owner/repo
user:123
account:456
rate-limit:github
```

Do not use one global DO as the scheduler.

---

# 16. Observability Contract

Use OpenTelemetry-compatible concepts rather than inventing a custom tracing model.

Every execution path should be correlatable through:

```text
trace_id
span_id
job_id
run_id
attempt_id
execution_id
executor_type
```

Recommended hierarchy:

```text
Trace
 └── Scheduler
      └── Run
           └── Attempt
                └── Execution
                     └── Worker / External Executor
```

## 16.1 Minimum logging fields

At minimum:

```text
timestamp
level
message
job_id
run_id
attempt_id
execution_id
```

When available:

```text
trace_id
span_id
executor_type
error_code
duration_ms
```

Logs should make it possible to answer:

- Why did this Run start?
- Which Attempt failed?
- Which Executor ran it?
- Was it retried?
- Which Event was emitted?
- Which dependency became satisfied?
- What external execution ID was used?

---

# 17. Cancellation Contract

Cancellation should be explicit.

A cancellation request means:

```text
"Do not continue this logical Run."
```

It does not necessarily mean:

```text
"Immediately kill the underlying process."
```

The Executor should attempt graceful cancellation where supported.

A cancelled Run must not be automatically retried unless an explicit policy says so.

---

# 18. Concurrency Contract

Concurrency policy belongs to the Scheduler/Run layer.

Supported conceptual policies:

```text
allow
forbid
queue
replace
```

Meaning:

### allow

Multiple Runs may execute concurrently.

### forbid

Do not start a new Run while another matching Run is active.

### queue

Allow trigger creation, but defer execution until capacity is available.

### replace

Cancel or supersede the currently active Run according to explicit cancellation semantics.

Concurrency must not be implemented independently by every Worker.

---

# 19. Browser Run Executor Contract

Browser Run is a specialized Executor for jobs that require a real browser.

```text
Run
 ↓
Attempt
 ↓
Execution
 ↓
BrowserRunExecutor
 ↓
Browser Run
```

The scheduler remains responsible for scheduling, retry policy, and Run state. Browser Run is responsible only for browser execution.

Supported execution modes:

```text
quick_action
    = simple stateless browser action

session
    = interactive browser control
```

The first implementation should expose:

```ts
type BrowserRunConfig = {
  mode: "quick_action" | "session"
  action?: string
  url?: string
  input?: unknown
  timeout_ms?: number
}
```

BrowserRunExecutor MUST:

- create or use the required browser execution
- map browser results into the common ExecutionResult
- return normalized errors
- preserve run_id / attempt_id / execution_id correlation
- enforce execution timeout
- avoid logging secrets

BrowserRunExecutor MUST NOT:

- create Schedule
- create another Job
- decide global retry policy
- mutate unrelated Runs
- become the source of truth

For a simple browser action, use Browser Run directly. Do not add Workflow.

Use Workflow only when the overall business process needs long-lived state, waiting, resumability, or human approval.

See `BROWSER_RUN_EXECUTOR.md` for the detailed implementation contract.

---

# 19. External Executor Contract

External systems are adapters.

Example:

```text
Scheduler
   ↓
Run
   ↓
Execution
   ↓
GitHubActionsExecutor
   ↓
GitHub Actions
```

The Scheduler should only care about:

```text
executor_type
execution_id
external_id
status
result
error
```

It should not contain GitHub-specific workflow logic.

The same pattern must work for:

```text
Worker
Browser Run
Workflow
GitHub Actions
HTTP
Kubernetes
other executor
```

---

# 20. Contract Ownership Matrix

| Contract | Primary Owner |
|---|---|
| Schedule | Scheduler |
| State Transition | Scheduler + Executor + Policy layer |
| Run | Scheduler |
| Attempt | Executor / Scheduler |
| Queue Message | Queue adapter |
| Executor | Executor layer |
| Execution | Executor layer |
| Event | Event layer |
| Dependency | Dependency / Policy layer |
| Retry | Scheduler |
| Idempotency | Executor + application |
| Error | Executor + Scheduler |
| Resource Lock | Coordination layer |
| Observability | Platform layer |
| Cancellation | Scheduler + Executor |

---

# 21. Forbidden Patterns

AI agents MUST NOT introduce these patterns without explicit architectural approval.

```text
Cron → Worker → Worker

Cron → Cron

Job → Job

Worker → Job

Worker → create Schedule

Worker → decide RetryPolicy

Queue → business state

KV → Run source of truth

DO → global Scheduler

Workflow → whole Scheduler

one Cron per Job when a dispatcher can handle it

separate retry framework inside every Worker

direct cross-job database mutation

implicit state transitions

non-idempotent Queue consumers
```

---

# 22. How AI Agents Should Add a New Feature

Before coding, classify the feature.

Ask:

```text
Is this a Trigger?
Is this a Job?
Is this a Run?
Is this an Attempt?
Is this an Event?
Is this a Dependency?
Is this an Execution?
Is this Retry policy?
Is this Idempotency?
Is this Observability?
Is this strongly coordinated State?
```

Then identify the contract it belongs to.

## Required process

```text
1. Identify the contract.
2. Check existing invariants.
3. Define state transitions if needed.
4. Define the interface/message shape.
5. Implement the smallest change.
6. Add idempotency/recovery behavior.
7. Add observability.
8. Verify duplicate delivery behavior.
9. Verify failure/retry behavior.
```

Do not introduce a new abstraction merely because it makes one local implementation easier.

---

# 23. Contract Change Rules

Changing a Contract is an architectural change.

Examples:

- changing Run states
- changing Queue message schema
- changing Event schema
- changing retry semantics
- changing executor lifecycle
- changing idempotency identity
- changing who owns a state transition

These changes MUST:

1. update this document
2. identify affected modules
3. define backward compatibility where necessary
4. update tests
5. update AI-agent instructions if behavior changes
6. document migration requirements

Implementation changes that preserve the Contract do not require architectural changes.

---

# 24. Minimal Versioning Rules

Schemas that cross module/process boundaries should be versioned.

Examples:

```text
Queue message schema_version
Event schema_version
Executor adapter version where necessary
```

Prefer additive changes.

Avoid breaking existing consumers unless a migration is explicitly defined.

---

# 25. Recommended Database Constraints

The exact schema is implementation-specific, but the following invariants should be enforced as close to the database as practical.

### Schedule uniqueness

```text
(schedule_id, scheduled_at) → unique logical Run
```

### Attempt uniqueness

```text
(run_id, attempt_number) → unique
```

### Event identity

```text
event_id → unique
```

### Execution identity

```text
execution_id → unique
```

Database constraints are preferred over relying only on application-level checks.

---

# 26. Recovery Model

The system must assume that any component can disappear between two operations.

Examples:

```text
Worker crashes after business side effect
Worker crashes before updating Run
Queue delivers twice
Workflow callback arrives twice
GitHub callback is delayed
Cron runs twice
Scheduler crashes after creating Run
Scheduler crashes before updating next_run_at
```

Therefore the architecture must rely on:

```text
D1 source of truth
+
idempotent operations
+
state validation
+
reconciliation
+
leases/timeouts where required
+
at-least-once delivery
```

Do not attempt to guarantee distributed exactly-once execution.

Target:

> **At-least-once delivery + idempotent effects + recoverable state transitions.**

---

# 27. Canonical Mental Model

When in doubt, use this:

```text
Trigger
  ↓
Run
  ↓
Dependency / Policy
  ↓
Queue
  ↓
Executor
  ↓
Attempt / Execution
  ↓
Result
  ↓
Event
  ↓
Dependency / Other Run
```

And remember:

```text
Schedule = when
Job      = what
Run      = one logical execution
Attempt  = one try
Queue    = delivery
Executor = how it runs
Event    = what happened
Dependency = what must be true
Retry    = whether to try again
Execution = technical execution instance
DO       = optional strong local coordination
KV       = cache / non-critical configuration
D1       = source of truth
```

---

# 28. Final AI-Agent Rules

When modifying this repository:

1. Preserve the contracts before optimizing implementation.
2. Treat D1 as authoritative for core scheduler state.
3. Assume Queue delivery is at-least-once.
4. Make execution idempotent.
5. Keep Run and Attempt separate.
6. Keep Event and Dependency separate.
7. Keep Trigger and Dependency separate.
8. Keep Scheduler policy out of Workers.
9. Keep business Jobs decoupled from one another.
10. Prefer Events + Dependencies over direct Job calls.
11. Use Workflow only for genuinely long/multi-step processes.
12. Use DO only for concrete strong-coordination requirements.
13. Use KV only for cache or non-critical configuration.
14. Prefer adapters over executor-specific scheduler logic.
15. Make state transitions explicit.
16. Make errors machine-readable.
17. Make important operations observable.
18. Design for duplicate delivery and process crashes.
19. Prefer database-enforced invariants.
20. Do not introduce infrastructure complexity without a concrete requirement.

The architecture should remain:

```text
simple
recoverable
observable
idempotent
extensible
```

not:

```text
distributed-orchestration-framework-for-everything
```
