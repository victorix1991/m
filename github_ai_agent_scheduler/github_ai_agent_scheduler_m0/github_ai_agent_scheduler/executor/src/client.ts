import { createHmac, randomBytes, createHash } from "node:crypto";

export class SchedulerClient {
  constructor(
    private readonly baseUrl: string,
    private readonly executorId: string,
    private readonly secret: string,
  ) {}

  private async request<T>(method: string, path: string, body: unknown): Promise<T> {
    const raw = JSON.stringify(body ?? {});
    const timestamp = Math.floor(Date.now()/1000).toString();
    const nonce = randomBytes(32).toString("hex");
    const hash = createHash("sha256").update(raw).digest("hex");
    const message = `${timestamp}.${nonce}.${method}.${path}.${hash}`;
    const signature = createHmac("sha256", this.secret).update(message).digest("hex");

    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        "X-Executor-Id": this.executorId,
        "X-Timestamp": timestamp,
        "X-Nonce": nonce,
        "X-Signature": signature,
      },
      body: raw,
    });
    const data = await res.json() as any;
    if (!res.ok) throw new Error(data?.error?.message ?? `HTTP ${res.status}`);
    return data.data as T;
  }

  claim(shardId: string, types: string[]) {
    return this.request<any>("POST", "/v1/claim", {
      shard_id: shardId, types, limit: 1, lease_seconds: 120
    });
  }

  start(taskRunId: string, claimToken: string, fencingToken: number) {
    return this.request<any>("POST", "/v1/start", { task_run_id: taskRunId, claim_token: claimToken, fencing_token: fencingToken });
  }

  heartbeat(taskRunId: string, claimToken: string, fencingToken: number) {
    return this.request<any>("POST", "/v1/heartbeat", { task_run_id: taskRunId, claim_token: claimToken, fencing_token: fencingToken, extend_seconds: 120 });
  }

  complete(taskRunId: string, claimToken: string, fencingToken: number, result: unknown) {
    return this.request<any>("POST", "/v1/complete", { task_run_id: taskRunId, claim_token: claimToken, fencing_token: fencingToken, result });
  }

  fail(taskRunId: string, claimToken: string, fencingToken: number, error: unknown) {
    return this.request<any>("POST", "/v1/fail", { task_run_id: taskRunId, claim_token: claimToken, fencing_token: fencingToken, error });
  }
}
