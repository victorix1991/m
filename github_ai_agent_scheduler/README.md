# AI Agent Scheduler Docs

This directory is the initial architecture and agent contract pack for the scheduler platform.

## Agent reading order

1. `AGENTS.md`
2. `ARCHITECTURE.md`
3. `INTERFACE_CONTRACTS.md`
4. `CAPABILITIES.md`
5. `INFRASTRUCTURE_BOOTSTRAP.md`
6. `BROWSER_RUN_EXECUTOR.md`

## First implementation target

Build the core runtime first, then enable Browser Run as the first specialized executor.

Core:

```text
D1 + Cron + Dispatcher + Queue + Worker
```

Browser execution: 

```text
Run + Queue + BrowserRunExecutor + Browser Run
```

Do not introduce Workflow / DO / KV unless a concrete requirement is documented.

## Suggested GitHub layout

Put these files at repository root:

```text
repo/
├── AGENTS.md
├── ARCHITECTURE.md
├── INTERFACE_CONTRACTS.md
├── CAPABILITIES.md
├── INFRASTRUCTURE_BOOTSTRAP.md
├── migrations/
├── src/
└── tests/
```

## First instruction to an AI agent

> Read `AGENTS.md`, `ARCHITECTURE.md`, `INTERFACE_CONTRACTS.md`, `CAPABILITIES.md`, `INFRASTRUCTURE_BOOTSTRAP.md`, and `BROWSER_RUN_EXECUTOR.md`. Do not write code yet. First summarize the current architecture, identify which Phase-1 infrastructure is missing, and produce a concrete implementation checklist.
