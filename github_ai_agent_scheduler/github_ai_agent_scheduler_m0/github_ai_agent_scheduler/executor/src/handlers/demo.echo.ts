export type HandlerContext = {
  taskRunId: string;
  signal: AbortSignal;
};

export async function demoEcho(payload: unknown, _ctx: HandlerContext): Promise<unknown> {
  if (!payload || typeof payload !== "object") {
    throw new Error("demo.echo payload must be an object");
  }
  return { ok: true, echo: payload };
}
