import { Hono } from "hono";
import type { Env } from "../../types";

export const healthRoutes = new Hono<{ Bindings: Env }>();

healthRoutes.get("/healthz", (c) => c.json({ ok: true }));

healthRoutes.get("/readyz", async (c) => {
  try {
    const schema = await c.env.DB.prepare(
      "SELECT MAX(version) AS version FROM schema_migrations"
    ).first<{version:number|null}>();
    const shard = await c.env.DB.prepare(
      "SELECT state FROM shard_ownership WHERE shard_id=?"
    ).bind(c.env.DEFAULT_SHARD_ID).first<{state:string}>();
    if (!schema?.version || shard?.state !== "active") {
      return c.json({ ok: false }, 503);
    }
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false }, 503);
  }
});
