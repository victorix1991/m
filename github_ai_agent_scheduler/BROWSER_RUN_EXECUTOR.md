# BROWSER_RUN_EXECUTOR.md

## Browser Run Executor

Browser Run is a first-class execution capability in this scheduler.

It is an **Executor**, not a Scheduler, not a source of truth, and not a replacement for Worker or Workflow.

The canonical flow remains:

```text
Trigger
  ↓
Run
  ↓
Queue
  ↓
BrowserRunExecutor
  ↓
Cloudflare Browser Run
  ↓
Execution Result
  ↓
D1
```

Cloudflare Browser Run currently provides two broad integration modes:

- Quick Actions for simple, stateless browser operations such as screenshots, PDFs, and scraping.
- Browser Sessions for direct browser control through Playwright, Puppeteer, CDP, or Stagehand.

Browser Run can be used through a Workers browser binding or through its APIs/CDP, depending on the execution mode.

## 1. Why Browser Run exists

Use Browser Run when the job requires a real browser rather than a normal Worker HTTP request.

Examples:

- open a JavaScript-heavy site
- interact with a web application
- fill forms
- click buttons
- capture screenshots
- generate PDFs
- extract structured page data
- crawl web pages
- run browser automation scripts

Do not use Browser Run for simple HTTP requests that a normal Worker can perform.

## 2. Executor type

The platform executor type is:

```text
browser
```

Implementation name:

```text
BrowserRunExecutor
```

## 3. Executor interface

```ts
interface BrowserRunExecutorConfig {
  mode: "quick_action" | "session";

  action?:
    | "content"
    | "screenshot"
    | "pdf"
    | "markdown"
    | "snapshot"
    | "accessibility_tree"
    | "scrape"
    | "json"
    | "links"
    | "crawl";

  url?: string;

  script?: string;

  timeout_ms?: number;

  input?: Record<string, unknown>;
}
```

The scheduler stores the job configuration; execution-specific runtime state belongs to the Execution / Attempt layer.

## 4. Quick Action mode

Use `quick_action` when the task can be expressed as a single stateless browser operation.

Examples:

```text
screenshot
pdf
content
markdown
json
links
crawl
```

Conceptually:

```text
Run
 ↓
Queue
 ↓
BrowserRunExecutor
 ↓
Quick Action
 ↓
Result
 ↓
D1
```

Do not create a Workflow for a simple one-shot browser action.

## 5. Session mode

Use `session` when the task requires interactive browser control.

Examples:

```text
open page
 ↓
login
 ↓
click
 ↓
fill
 ↓
wait
 ↓
download
```

Conceptually:

```text
Run
 ↓
Queue
 ↓
BrowserRunExecutor
 ↓
Browser Session
 ↓
Playwright / CDP / Puppeteer / Stagehand
 ↓
Execution Result
 ↓
D1
```

A session is an execution detail. It must not become the scheduler's source of truth.

## 6. Worker relationship

Worker remains the scheduler's short-task executor.

Browser Run is a specialized execution backend.

```text
Executor
├── WorkerExecutor
├── BrowserRunExecutor
├── WorkflowExecutor
├── GitHubActionsExecutor
└── HttpExecutor
```

The choice should be driven by the job's execution requirements.

```text
simple HTTP / compute
    → Worker

real browser required
    → Browser Run

long-lived / multi-step / waiting
    → Workflow
```

## 7. Queue relationship

Browser jobs use the same Queue contract as all other jobs.

Recommended message:

```json
{
  "run_id": "run_xxx"
}
```

Do not create a separate browser-specific scheduler queue unless a concrete isolation requirement appears.

## 8. Run / Attempt / Execution

The browser does not replace the platform execution model.

```text
Run
 └── Attempt
      └── Execution
           └── Browser Session / Quick Action
```

A retry creates another Attempt for the same Run.

A duplicate Queue message must not create a second logical Run.

## 9. Idempotency

Browser operations can have side effects.

Examples:

- submitting a form
- creating an order
- sending a message
- publishing content
- deleting a resource

Every side-effecting browser job must define an idempotency strategy.

Preferred order:

1. use an application-level idempotency key supported by the target application;
2. use a D1 unique constraint or platform-side idempotency record;
3. use a browser-side guard only as a last resort.

Do not assume that opening the same page twice is harmless.

## 10. Authentication and secrets

Browser credentials must never be placed in:

- Queue messages
- Git
- logs
- Run input in plaintext when avoidable
- public Job definitions

Use platform secrets / secure configuration for credentials.

Browser Run supports authenticated page rendering through supported authentication mechanisms; the exact mechanism should be selected by the Job implementation rather than hard-coded into the scheduler.

## 11. Timeouts

Browser execution is more failure-prone than simple HTTP work.

Every BrowserRunExecutor should have an explicit timeout strategy.

Do not use unbounded browser execution.

Timeout belongs to the Execution / Attempt policy and may be combined with the Run retry policy.

## 12. Failure categories

Browser executor errors should be normalized into platform errors such as:

```text
BROWSER_START_FAILED
BROWSER_NAVIGATION_FAILED
BROWSER_TIMEOUT
BROWSER_ACTION_FAILED
BROWSER_AUTH_FAILED
BROWSER_TARGET_ERROR
BROWSER_RATE_LIMITED
BROWSER_RESOURCE_EXHAUSTED
BROWSER_UNKNOWN
```

The scheduler decides whether an error is retryable.

## 13. Browser-specific observability

Every browser execution should be traceable by:

```text
run_id
attempt_id
execution_id
executor_type=browser
```

Where available, store:

```text
browser execution identifier
session identifier
target URL
action / mode
started_at
completed_at
result metadata
error code
```

Do not store credentials or sensitive page content in logs by default.

## 14. Browser artifacts

Browser jobs may produce artifacts such as:

- screenshot
- PDF
- downloaded file
- extracted JSON
- extracted Markdown
- HTML snapshot

Artifacts should be referenced from the Execution result rather than embedded as large Queue messages.

If persistent artifact storage becomes a requirement, add an explicit artifact storage contract instead of abusing D1 or Queue.

## 15. When Browser Run should become Workflow

Do not turn every browser automation task into a Workflow.

Use Browser Run directly when one execution can complete the task.

Use Workflow when the overall business operation needs:

```text
long lifecycle
multiple durable steps
waiting for external callbacks
resume after long delays
human approval
```

Example:

```text
Workflow
  ↓
BrowserRunExecutor
  ↓
login / collect data
  ↓
wait for approval
  ↓
BrowserRunExecutor
  ↓
submit result
```

Workflow owns the long lifecycle; Browser Run owns browser execution.

## 16. Durable Object relationship

DO is still optional.

Do not add a DO merely because Browser Run exists.

Consider DO only for a concrete browser-related coordination problem such as a strongly serialized per-entity session/resource state.

The default remains:

```text
D1 + Queue + BrowserRunExecutor
```

## 17. AI Agent capability

The capability registry should expose:

```yaml
executors:
  worker: true
  browser: true
  workflow: false
  github_actions: false
  http: false
```

An AI agent should request:

```yaml
executor: browser
```

instead of manually creating Browser Run infrastructure.

## 18. Browser Job examples

### Screenshot

```json
{
  "name": "daily_homepage_snapshot",
  "executor_type": "browser",
  "executor_config": {
    "mode": "quick_action",
    "action": "screenshot",
    "url": "https://example.com"
  }
}
```

### Structured extraction

```json
{
  "name": "extract_daily_metrics",
  "executor_type": "browser",
  "executor_config": {
    "mode": "quick_action",
    "action": "json",
    "url": "https://example.com/metrics"
  }
}
```

### Interactive automation

```json
{
  "name": "download_daily_report",
  "executor_type": "browser",
  "executor_config": {
    "mode": "session"
  }
}
```

The implementation of the session logic belongs to the BrowserRunExecutor, not the Scheduler.

## 19. Architectural rule

Browser Run extends the Executor layer.

It does not change these invariants:

```text
D1 = source of truth
Queue = delivery
Run = logical execution
Attempt = technical attempt
Executor = execution mechanism
Workflow = long lifecycle
DO = optional coordination
```
