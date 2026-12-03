import type { Context } from "hono";
import { AppError } from "./core/errors";

export function ok<T>(c: Context, data: T, requestId: string) {
  return c.json({ data, error: null, request_id: requestId });
}

export function fail(c: Context, error: unknown, requestId: string) {
  const e = error instanceof AppError
    ? error
    : new AppError("INTERNAL", "Internal error", 500, true);
  return c.json({
    data: null,
    error: { code: e.code, message: e.message, retryable: e.retryable, details: e.details },
    request_id: requestId,
  }, e.status as 400);
}

export function requestId(c: Context): string {
  return c.req.header("X-Request-Id") ?? `req_${crypto.randomUUID()}`;
}
