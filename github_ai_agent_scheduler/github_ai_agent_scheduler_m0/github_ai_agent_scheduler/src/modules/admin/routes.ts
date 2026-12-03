import { Hono } from "hono";
import type { Env } from "../../types";
import { verifyHmac } from "../../security/hmac";
import { consumeNonce } from "../../security/nonce";
import { TaskStore } from "../../db/task-store";
import { fail, ok, requestId } from "../../http";

export const adminRoutes = new Hono<{ Bindings: Env }>();

adminRoutes.post("/tasks", async (c) => {
  const id = requestId(c);
  try {
    const raw = await c.req.text();
    const principal = await verifyHmac(c.req.raw, c.env, raw, "operator");
    await consumeNonce(c.env, principal.id, c.req.header("X-Nonce")!);
    const body = JSON.parse(raw);
    const run = await new TaskStore(c.env.DB).createRun({
      taskRunId: `run_${crypto.randomUUID().replaceAll("-", "")}`,
      type: String(body.type),
      payload: body.payload ?? {},
      idempotencyKey: String(body.idempotency_key),
      priority: body.priority,
      maxAttempts: body.max_attempts,
      timeoutSeconds: body.timeout_seconds,
      shardId: String(body.shard_id ?? c.env.DEFAULT_SHARD_ID),
      runAt: body.run_at,
    });
    return ok(c, run, id);
  } catch (e) { return fail(c, e, id); }
});
