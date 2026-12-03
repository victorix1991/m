import { SchedulerClient } from "./client";
import { demoEcho } from "./handlers/demo.echo";

const handlers: Record<string, (payload: unknown, ctx: { taskRunId: string; signal: AbortSignal }) => Promise<unknown>> = {
  "demo.echo": demoEcho,
};

export async function runOnce(client: SchedulerClient, shardId: string) {
  const claimed = await client.claim(shardId, Object.keys(handlers));
  const item = claimed?.tasks?.[0];
  if (!item) return false;

  const { task, claim_token } = item;
  const fencing = task.fencing_token;
  if (fencing == null) throw new Error("Missing fencing token");

  await client.start(task.task_run_id, claim_token, fencing);
  const controller = new AbortController();

  try {
    const handler = handlers[task.type];
    if (!handler) throw new Error(`No handler for ${task.type}`);
    const result = await handler(task.payload, { taskRunId: task.task_run_id, signal: controller.signal });
    await client.complete(task.task_run_id, claim_token, fencing, result);
  } catch (error) {
    await client.fail(task.task_run_id, claim_token, fencing, {
      code: "HANDLER_ERROR",
      message: error instanceof Error ? error.message : "Handler error",
      retryable: true,
    });
  }
  return true;
}
