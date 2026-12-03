import { AppError } from "../core/errors";
import { retryDelaySeconds } from "../core/retry-policy";
import { randomToken, sha256Hex } from "../security/crypto";
import type { ClaimedTask, Env, TaskRun, TaskStatus } from "../types";
import { LIMITS } from "../config/limits";

type Row = Record<string, unknown>;

function bool(v: unknown): boolean {
  return Number(v) === 1;
}

function parse(row: Row): TaskRun {
  return {
    task_run_id: String(row.task_run_id),
    definition_id: row.definition_id == null ? null : String(row.definition_id),
    type: String(row.type),
    schema_version: Number(row.schema_version),
    payload: JSON.parse(String(row.payload)),
    payload_sha256: String(row.payload_sha256),
    idempotency_key: String(row.idempotency_key),
    scheduled_for: row.scheduled_for == null ? null : Number(row.scheduled_for),
    deadline_at: row.deadline_at == null ? null : Number(row.deadline_at),
    priority: Number(row.priority),
    shard_id: String(row.shard_id),
    status: String(row.status) as TaskStatus,
    executor_id: row.executor_id == null ? null : String(row.executor_id),
    fencing_token: row.fencing_token == null ? null : Number(row.fencing_token),
    lease_until: row.lease_until == null ? null : Number(row.lease_until),
    next_run_at: Number(row.next_run_at),
    attempt_count: Number(row.attempt_count),
    claim_count: Number(row.claim_count),
    failure_count: Number(row.failure_count),
    max_attempts: Number(row.max_attempts),
    timeout_seconds: Number(row.timeout_seconds),
    cancel_requested: bool(row.cancel_requested),
    result: row.result_json == null ? null : JSON.parse(String(row.result_json)),
    result_ref: row.result_ref == null ? null : String(row.result_ref),
    result_sha256: row.result_sha256 == null ? null : String(row.result_sha256),
    last_error_code: row.last_error_code == null ? null : String(row.last_error_code),
    last_error_message: row.last_error_message == null ? null : String(row.last_error_message),
    created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
    started_at: row.started_at == null ? null : Number(row.started_at),
    completed_at: row.completed_at == null ? null : Number(row.completed_at),
  };
}

export class TaskStore {
  constructor(private readonly db: D1Database) {}

  async getRun(id: string): Promise<TaskRun | null> {
    const row = await this.db.prepare("SELECT * FROM task_runs WHERE task_run_id = ?").bind(id).first<Row>();
    return row ? parse(row) : null;
  }

  async createRun(input: {
    taskRunId: string;
    type: string;
    payload: unknown;
    idempotencyKey: string;
    shardId: string;
    priority?: number;
    maxAttempts?: number;
    timeoutSeconds?: number;
    runAt?: number;
  }): Promise<TaskRun> {
    const now = Math.floor(Date.now() / 1000);
    const payloadJson = JSON.stringify(input.payload);
    const hash = await sha256Hex(payloadJson);
    const expires = now + 90 * 24 * 3600;
    const priority = input.priority ?? 100;
    const maxAttempts = input.maxAttempts ?? LIMITS.maxAttempts;
    const timeoutSeconds = input.timeoutSeconds ?? 60;
    const runAt = input.runAt ?? now;

    const existing = await this.db
      .prepare("SELECT * FROM idempotency_records WHERE scope = ? AND idempotency_key = ?")
      .bind("operator", input.idempotencyKey)
      .first<Row>();

    if (existing) {
      if (String(existing.request_sha256) !== hash) {
        throw new AppError("IDEMPOTENCY_CONFLICT", "Idempotency key was used with different content", 409);
      }
      const existingId = existing.task_run_id ? String(existing.task_run_id) : null;
      if (existingId) {
        const run = await this.getRun(existingId);
        if (run) return run;
      }
    }

    await this.db.batch([
      this.db.prepare(`
        INSERT INTO task_runs (
          task_run_id,type,schema_version,payload,payload_sha256,idempotency_key,
          scheduled_for,deadline_at,priority,shard_id,status,next_run_at,
          max_attempts,timeout_seconds,created_at,updated_at
        ) VALUES (?,?,1,?,?,?,?,?,?,?,?, 'pending',?,?,?,?,?)
      `).bind(
        input.taskRunId, input.type, payloadJson, hash, input.idempotencyKey,
        runAt, null, priority, input.shardId, runAt, maxAttempts, timeoutSeconds, now, now
      ),
      this.db.prepare(`
        INSERT INTO idempotency_records
        (scope,idempotency_key,request_sha256,task_run_id,expires_at,created_at)
        VALUES (?,?,?,?,?,?)
      `).bind("operator", input.idempotencyKey, hash, input.taskRunId, expires, now),
    ]);

    const run = await this.getRun(input.taskRunId);
    if (!run) throw new AppError("INTERNAL", "Created task could not be read", 500, true);
    return run;
  }

  async claim(input: {
    executorId: string;
    shardId: string;
    types?: string[];
    leaseSeconds?: number;
  }): Promise<ClaimedTask | null> {
    const now = Math.floor(Date.now() / 1000);
    const lease = Math.min(input.leaseSeconds ?? LIMITS.leaseSeconds, LIMITS.maxTotalRuntimeSeconds);
    const claimToken = randomToken(32);
    const tokenHash = await sha256Hex(claimToken);

    // M0 limit=1. The UPDATE itself chooses one eligible row and returns it.
    // No SELECT-then-unconditional-UPDATE pattern is allowed.
    const typeFilter = input.types?.length
      ? ` AND type IN (${input.types.map(() => "?").join(",")})`
      : "";

    const sql = `
      UPDATE task_runs
      SET status='claimed',
          executor_id=?,
          claim_token_hash=?,
          lease_until=?,
          fencing_token=(SELECT fencing_token FROM shard_ownership WHERE shard_id=?),
          claim_count=claim_count+1,
          updated_at=?
      WHERE task_run_id = (
        SELECT tr.task_run_id
        FROM task_runs tr
        JOIN shard_ownership so ON so.shard_id=tr.shard_id
        JOIN executor_registry er ON er.executor_id=?
        WHERE tr.shard_id=?
          AND tr.status IN ('pending','retry_wait')
          AND tr.next_run_at <= ?
          AND so.state='active'
          AND so.owner_executor=?
          AND er.enabled=1
          AND EXISTS (
            SELECT 1 FROM json_each(er.allowed_shards_json) WHERE value=tr.shard_id
          )
          ${typeFilter ? `AND EXISTS (
            SELECT 1 FROM json_each(er.allowed_types_json) WHERE value=tr.type
          )` : ""}
        ORDER BY tr.priority DESC, tr.next_run_at ASC, tr.created_at ASC
        LIMIT 1
      )
      AND status IN ('pending','retry_wait')
      RETURNING *
    `;
    const binds: unknown[] = [
      input.executorId, tokenHash, now + lease, input.shardId, now,
      input.executorId, input.shardId, now, input.executorId,
      ...(input.types ?? []),
    ];
    const row = await this.db.prepare(sql).bind(...binds).first<Row>();
    if (!row) return null;
    return { task: parse(row), claim_token: claimToken };
  }

  private async leaseMutation(
    input: { taskRunId: string; executorId: string; claimToken: string; fencingToken: number },
    from: "claimed" | "running",
    to: "running" | "done" | "retry_wait" | "dead",
    extraSql: string,
    extraBinds: unknown[],
  ): Promise<TaskRun> {
    const now = Math.floor(Date.now() / 1000);
    const tokenHash = await sha256Hex(input.claimToken);
    const result = await this.db.prepare(`
      UPDATE task_runs
      SET status=?, updated_at=? ${extraSql}
      WHERE task_run_id=?
        AND status=?
        AND executor_id=?
        AND claim_token_hash=?
        AND fencing_token=?
        AND lease_until > ?
      RETURNING *
    `).bind(
      to, now, ...extraBinds, input.taskRunId, from, input.executorId,
      tokenHash, input.fencingToken, now
    ).first<Row>();

    if (!result) {
      const run = await this.getRun(input.taskRunId);
      if (!run) throw new AppError("TASK_NOT_FOUND", "Task not found", 404);
      if (run.fencing_token !== input.fencingToken) {
        throw new AppError("FENCING_TOKEN_STALE", "Fencing token is stale", 403);
      }
      throw new AppError("LEASE_LOST", "Lease is no longer valid", 409);
    }
    return parse(result);
  }

  async start(input: { taskRunId: string; executorId: string; claimToken: string; fencingToken: number }): Promise<TaskRun> {
    return this.leaseMutation(
      input, "claimed", "running",
      ", attempt_count=attempt_count+1, started_at=COALESCE(started_at,?), updated_at=updated_at",
      [Math.floor(Date.now()/1000)],
    );
  }

  async heartbeat(input: { taskRunId: string; executorId: string; claimToken: string; fencingToken: number; extendSeconds: number }): Promise<number> {
    const now = Math.floor(Date.now() / 1000);
    const tokenHash = await sha256Hex(input.claimToken);
    const maxLease = now + Math.min(input.extendSeconds, LIMITS.maxTotalRuntimeSeconds);
    const row = await this.db.prepare(`
      UPDATE task_runs
      SET lease_until=MIN(?, COALESCE(started_at, ?) + ?), updated_at=?
      WHERE task_run_id=? AND status='running' AND executor_id=?
        AND claim_token_hash=? AND fencing_token=? AND lease_until > ?
      RETURNING lease_until
    `).bind(
      maxLease, now, LIMITS.maxTotalRuntimeSeconds, now,
      input.taskRunId, input.executorId, tokenHash, input.fencingToken, now
    ).first<{lease_until:number}>();
    if (!row) throw new AppError("LEASE_LOST", "Lease is no longer valid", 409);
    return Number(row.lease_until);
  }

  async complete(input: { taskRunId: string; executorId: string; claimToken: string; fencingToken: number; result?: unknown; resultRef?: string | null; resultSha256?: string | null }): Promise<TaskRun> {
    if (input.result === undefined && !input.resultRef) {
      throw new AppError("VALIDATION_ERROR", "result or result_ref is required", 400);
    }
    const json = input.result === undefined ? null : JSON.stringify(input.result);
    return this.leaseMutation(
      input, "running", "done",
      ", result_json=?, result_ref=?, result_sha256=?, completed_at=?, updated_at=?",
      [json, input.resultRef ?? null, input.resultSha256 ?? null, Math.floor(Date.now()/1000), Math.floor(Date.now()/1000)],
    );
  }

  async fail(input: { taskRunId: string; executorId: string; claimToken: string; fencingToken: number; code: string; message: string; retryable: boolean }): Promise<TaskRun> {
    const run = await this.getRun(input.taskRunId);
    if (!run) throw new AppError("TASK_NOT_FOUND", "Task not found", 404);
    const nextFailure = run.failure_count + 1;
    const shouldRetry = input.retryable && run.attempt_count < run.max_attempts;
    const to: "retry_wait" | "dead" = shouldRetry ? "retry_wait" : "dead";
    const nextAt = shouldRetry
      ? Math.floor(Date.now()/1000) + retryDelaySeconds(nextFailure)
      : Math.floor(Date.now()/1000);

    return this.leaseMutation(
      input, "running", to,
      ", failure_count=failure_count+1, next_run_at=?, last_error_code=?, last_error_message=?, updated_at=?",
      [nextAt, input.code.slice(0,128), input.message.slice(0,1000), Math.floor(Date.now()/1000)],
    );
  }

  async reclaimExpired(now = Math.floor(Date.now()/1000), limit = LIMITS.reclaimBatch): Promise<number> {
    // Claimed expiry: no failure.
    const claimed = await this.db.prepare(`
      UPDATE task_runs
      SET status='pending', executor_id=NULL, claim_token_hash=NULL, fencing_token=NULL,
          lease_until=NULL, next_run_at=?, updated_at=?
      WHERE task_run_id IN (
        SELECT task_run_id FROM task_runs
        WHERE status='claimed' AND lease_until <= ?
        ORDER BY lease_until ASC LIMIT ?
      )
    `).bind(now, now, now, limit).run();

    // Running expiry: counts as failure.
    const running = await this.db.prepare(`
      UPDATE task_runs
      SET status=CASE WHEN failure_count+1 >= max_attempts THEN 'dead' ELSE 'retry_wait' END,
          failure_count=failure_count+1,
          executor_id=NULL, claim_token_hash=NULL, fencing_token=NULL, lease_until=NULL,
          next_run_at=?, updated_at=?
      WHERE task_run_id IN (
        SELECT task_run_id FROM task_runs
        WHERE status='running' AND lease_until <= ?
        ORDER BY lease_until ASC LIMIT ?
      )
    `).bind(now, now, now, limit).run();

    return (claimed.meta.changes ?? 0) + (running.meta.changes ?? 0);
  }
}
