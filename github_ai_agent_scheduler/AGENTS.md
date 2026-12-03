# AGENTS.md

## Repository Instruction

This repository implements a Cloudflare-based Scheduler & Job Orchestration platform.

AI agents must read these documents in this order before changing architecture or runtime behavior:

1. `AGENTS.md`
2. `ARCHITECTURE.md`
3. `INTERFACE_CONTRACTS.md`
4. `CAPABILITIES.md`
5. `INFRASTRUCTURE_BOOTSTRAP.md`

## Non-negotiable rules

- D1 is the source of truth for Schedule, Job, Run, Attempt, Event, Dependency and Execution.
- Cron only wakes the Dispatcher. It does not contain business orchestration.
- Job must not directly call Job.
- Cross-job collaboration uses Event / Dependency.
- Run and Attempt are separate concepts.
- Queue is delivery only; assume at-least-once delivery.
- Queue messages should primarily contain `run_id`.
- Worker must be idempotent.
- Retry policy belongs to the Scheduler / Run layer, not to an individual Worker.
- Worker is for short-lived execution.
- Browser Run is a first-class executor for real-browser tasks; do not confuse it with the Scheduler.
- Workflow is only for genuinely long-lived / multi-step / waiting processes.
- Durable Object is off by default; introduce it only for a concrete strong local coordination problem. Browser Run does not imply DO.
- KV is for cache / non-critical configuration, not core scheduler state.
- Executors must be abstracted from scheduling.
- Do not add infrastructure merely because Cloudflare supports it.

## Forbidden patterns

- `Cron -> Worker -> Worker`
- `Cron -> Cron`
- `Job -> Job`
- `Worker -> Job`
- `Worker -> create Schedule`
- `Queue -> business state`
- `KV -> core Run state`
- `DO -> global Scheduler`
- `Workflow -> global Scheduler`
- one Cron per Job
- worker-local global retry orchestration

## Before adding a new component

Answer all three:

1. Why can the existing infrastructure not solve the problem?
2. What exact capability does the new component provide?
3. Is it State, Delivery, Execution, Coordination, Cache, or Trigger?

If this cannot be answered clearly, do not add the component.
