import { Hono } from "hono";
import type { Env } from "../../types";
import { TaskStore } from "../../db/task-store";
import { AppError } from "../../core/errors";
import { fail, ok, requestId } from "../../http";

export const taskRoutes = new Hono<{ Bindings: Env }>();

taskRoutes.get("/:id", async (c) => {
  const id = requestId(c);
  try {
    const run = await new TaskStore(c.env.DB).getRun(c.req.param("id"));
    if (!run) throw new AppError("TASK_NOT_FOUND", "Task not found", 404);
    return ok(c, run, id);
  } catch (e) { return fail(c, e, id); }
});
