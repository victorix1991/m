import type { Env } from "../types";
import { sha256Hex } from "./crypto";
import { LIMITS } from "../config/limits";
import { AppError } from "../core/errors";

export async function consumeNonce(env: Env, principalId: string, nonce: string): Promise<void> {
  if (nonce.length < 22) throw new AppError("AUTH_FAILED", "Nonce is too short", 401);
  const now = Math.floor(Date.now() / 1000);
  const hash = await sha256Hex(nonce);
  try {
    await env.DB.prepare(`
      INSERT INTO request_nonces(principal_id,nonce_hash,expires_at,created_at)
      VALUES (?,?,?,?)
    `).bind(principalId, hash, now + LIMITS.nonceRetentionSeconds, now).run();
  } catch {
    throw new AppError("NONCE_REPLAY", "Nonce has already been used", 401);
  }
}
