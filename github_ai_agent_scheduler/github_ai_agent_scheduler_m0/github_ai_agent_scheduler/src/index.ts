import { Hono } from "hono";
import type { Env } from "./types";
import { healthRoutes } from "./modules/health/routes";
import { executorRoutes } from "./modules/executor/routes";
import { adminRoutes } from "./modules/admin/routes";
import { taskRoutes } from "./modules/tasks/routes";
import { fail, requestId } from "./http";

const app = new Hono<{ Bindings: Env }>();

app.route("/v1", healthRoutes);
app.route("/v1", executorRoutes);
app.route("/v1/admin", adminRoutes);
app.route("/v1/tasks", taskRoutes);

app.notFound((c) => c.json({
  data: null,
  error: { code: "NOT_FOUND", message: "Not found", retryable: false, details: {} },
  request_id: requestId(c),
}, 404));

app.onError((err, c) => fail(c, err, requestId(c)));

export default app;
