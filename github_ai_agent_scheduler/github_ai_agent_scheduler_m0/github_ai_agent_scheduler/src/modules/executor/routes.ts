import { Hono } from "hono";
import type { Env } from "../../types";
import { TaskStore } from "../../db/task-store";
import { verifyHmac } from "../../security/hmac";
import { consumeNonce } from "../../security/nonce";
import { fail, ok, requestId } from "../../http";
import { AppError } from "../../core/errors";
import { LIMITS } from "../../config/limits";

export const executorRoutes = new Hono<{ Bindings: Env }>();

async function auth(c: Parameters<typeof executorRoutes.post>[1] extends never ? never : any) {
  const raw = await c.req.text();
  const principal = await verifyHmac(c.req.raw, c.env, raw, "executor");
  await consumeNonce(c.env, principal.id, c.req.header("X-Nonce")!);
  let body: any = {};
  if (raw) body = JSON.parse(raw);
  return { principal, body };
}

executorRoutes.post("/claim", async (c) => {
  const id = requestId(c);
  try {
    const { principal, body } = await auth(c);
    const store = new TaskStore(c.env.DB);
    const task = await store.claim({
      executorId: principal.id,
      shardId: body.shard_id ?? c.env.DEFAULT_SHARD_ID,
      types: Array.isArray(body.types) ? body.types : undefined,
      leaseSeconds: Math.min(Number(body.lease_seconds ?? LIMITS.leaseSeconds), LIMITS.leaseSeconds),
    });
    return ok(c, { tasks: task ? [task] : [] }, id);
  } catch (e) { return fail(c, e, id); }
});

executorRoutes.post("/start", async (c) => {
  const id = requestId(c);
  try {
    const { principal, body } = await auth(c);
    const run = await new TaskStore(c.env.DB).start({
      taskRunId: String(body.task_run_id),
      executorId: principal.id,
      claimToken: String(body.claim_token),
      fencingToken: Number(body.fencing_token),
    });
    return ok(c, run, id);
  } catch (e) { return fail(c, e, id); }
});

executorRoutes.post("/heartbeat", async (c) => {
  const id = requestId(c);
  try {
    const { principal, body } = await auth(c);
    const leaseUntil = await new TaskStore(c.env.DB).heartbeat({
      taskRunId: String(body.task_run_id),
      executorId: principal.id,
      claimToken: String(body.claim_token),
      fencingToken: Number(body.fencing_token),
      extendSeconds: Math.min(Number(body.extend_seconds ?? LIMITS.leaseSeconds), LIMITS.leaseSeconds),
    });
    return ok(c, { lease_until: leaseUntil }, id);
  } catch (e) { return fail(c, e, id); }
});

executorRoutes.post("/complete", async (c) => {
  const id = requestId(c);
  try {
    const { principal, body } = await auth(c);
    const run = await new TaskStore(c.env.DB).complete({
      taskRunId: String(body.task_run_id),
      executorId: principal.id,
      claimToken: String(body.claim_token),
      fencingToken: Number(body.fencing_token),
      result: body.result,
      resultRef: body.result_ref,
      resultSha256: body.result_sha256,
    });
    return ok(c, run, id);
  } catch (e) { return fail(c, e, id); }
});

executorRoutes.post("/fail", async (c) => {
  const id = requestId(c);
  try {
    const { principal, body } = await auth(c);
    const error = body.error ?? {};
    const run = await new TaskStore(c.env.DB).fail({
      taskRunId: String(body.task_run_id),
      executorId: principal.id,
      claimToken: String(body.claim_token),
      fencingToken: Number(body.fencing_token),
      code: String(error.code ?? "EXECUTOR_ERROR"),
      message: String(error.message ?? "Task failed"),
      retryable: Boolean(error.retryable),
    });
    return ok(c, run, id);
  } catch (e) { return fail(c, e, id); }
});

executorRoutes.get("/tasks/:id", async (c) => {
  const id = requestId(c);
  try {
    // GET with HMAC uses an empty raw body.
    const principal = await verifyHmac(c.req.raw, c.env, "", "executor");
    await consumeNonce(c.env, principal.id, c.req.header("X-Nonce")!);
    const run = await new TaskStore(c.env.DB).getRun(c.req.param("id"));
    if (!run) throw new AppError("TASK_NOT_FOUND", "Task not found", 404);
    return ok(c, run, id);
  } catch (e) { return fail(c, e, id); }
});
