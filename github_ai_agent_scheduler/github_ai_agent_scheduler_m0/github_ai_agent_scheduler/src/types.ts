export type Env = {
  DB: D1Database;
  ENVIRONMENT: string;
  DEFAULT_SHARD_ID: string;
  DEFAULT_EXECUTOR_ID: string;
  EXECUTOR_HMAC_SECRET?: string;
  OPERATOR_HMAC_SECRET?: string;
};

export type TaskStatus =
  | "pending"
  | "claimed"
  | "running"
  | "retry_wait"
  | "done"
  | "dead"
  | "cancelled"
  | "blocked";

export type ActorType = "dispatcher" | "executor" | "operator" | "system";

export type TaskRun = {
  task_run_id: string;
  definition_id: string | null;
  type: string;
  schema_version: number;
  payload: unknown;
  payload_sha256: string;
  idempotency_key: string;
  scheduled_for: number | null;
  deadline_at: number | null;
  priority: number;
  shard_id: string;
  status: TaskStatus;
  executor_id: string | null;
  fencing_token: number | null;
  lease_until: number | null;
  next_run_at: number;
  attempt_count: number;
  claim_count: number;
  failure_count: number;
  max_attempts: number;
  timeout_seconds: number;
  cancel_requested: boolean;
  result: unknown | null;
  result_ref: string | null;
  result_sha256: string | null;
  last_error_code: string | null;
  last_error_message: string | null;
  created_at: number;
  updated_at: number;
  started_at: number | null;
  completed_at: number | null;
};

export type ClaimedTask = {
  task: TaskRun;
  claim_token: string;
};
