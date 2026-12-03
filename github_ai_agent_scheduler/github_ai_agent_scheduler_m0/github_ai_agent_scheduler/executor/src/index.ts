import { SchedulerClient } from "./client";
import { runOnce } from "./runner";

const baseUrl = process.env.SCHEDULER_URL;
const executorId = process.env.EXECUTOR_ID ?? "executor-m0";
const secret = process.env.EXECUTOR_HMAC_SECRET;
const shardId = process.env.SHARD_ID ?? "default";

if (!baseUrl || !secret) {
  throw new Error("SCHEDULER_URL and EXECUTOR_HMAC_SECRET are required");
}

const client = new SchedulerClient(baseUrl, executorId, secret);

while (true) {
  const worked = await runOnce(client, shardId);
  if (!worked) await new Promise((r) => setTimeout(r, 1000));
}
