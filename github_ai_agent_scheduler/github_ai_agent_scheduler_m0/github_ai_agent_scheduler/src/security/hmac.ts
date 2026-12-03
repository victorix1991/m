import { AppError } from "../core/errors";
import { constantTimeEqual, hmacSha256Hex, sha256Hex } from "./crypto";
import { LIMITS } from "../config/limits";
import type { Env } from "../types";

export type Principal = {
  kind: "executor" | "operator";
  id: string;
};

export async function verifyHmac(
  request: Request,
  env: Env,
  rawBody: string,
  kind: Principal["kind"],
): Promise<Principal> {
  const id = request.headers.get("X-Executor-Id");
  const timestamp = request.headers.get("X-Timestamp");
  const nonce = request.headers.get("X-Nonce");
  const signature = request.headers.get("X-Signature");
  if (!id || !timestamp || !nonce || !signature) {
    throw new AppError("AUTH_FAILED", "Missing authentication headers", 401);
  }

  const secret = kind === "executor" ? env.EXECUTOR_HMAC_SECRET : env.OPERATOR_HMAC_SECRET;
  if (!secret) throw new AppError("AUTH_FAILED", "Authentication is not configured", 401);

  const ts = Number(timestamp);
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(ts) || Math.abs(now - ts) > LIMITS.hmacWindowSeconds) {
    throw new AppError("AUTH_FAILED", "Timestamp outside allowed window", 401);
  }

  const bodyHash = await sha256Hex(rawBody);
  const path = new URL(request.url).pathname;
  const message = `${timestamp}.${nonce}.${request.method}.${path}.${bodyHash}`;
  const expected = await hmacSha256Hex(secret, message);
  if (!constantTimeEqual(expected, signature)) {
    throw new AppError("AUTH_FAILED", "Invalid signature", 401);
  }

  // Nonce persistence is performed by the request handler before business mutation.
  return { kind, id };
}
