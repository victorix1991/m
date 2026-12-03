import type { TaskStatus } from "../types";

const allowed: Record<TaskStatus, readonly TaskStatus[]> = {
  pending: ["claimed", "cancelled", "blocked"],
  claimed: ["running", "pending", "cancelled"],
  running: ["done", "retry_wait", "dead"],
  retry_wait: ["claimed", "cancelled", "blocked"],
  done: [],
  dead: [],
  cancelled: [],
  blocked: ["pending", "cancelled"],
};

export function canTransition(from: TaskStatus, to: TaskStatus): boolean {
  return allowed[from].includes(to);
}
