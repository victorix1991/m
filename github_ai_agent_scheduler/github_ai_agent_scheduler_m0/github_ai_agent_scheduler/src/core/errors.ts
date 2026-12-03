export type ErrorCode =
  | "VALIDATION_ERROR"
  | "AUTH_FAILED"
  | "NONCE_REPLAY"
  | "EXECUTOR_FORBIDDEN"
  | "FENCING_TOKEN_STALE"
  | "TASK_NOT_FOUND"
  | "INVALID_STATE"
  | "LEASE_LOST"
  | "IDEMPOTENCY_CONFLICT"
  | "INTERNAL";

export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly status = 400,
    public readonly retryable = false,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "AppError";
  }
}
