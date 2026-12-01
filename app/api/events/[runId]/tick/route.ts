import { handle, json } from "@/lib/http";
import { tickEvent } from "@/lib/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ runId: string }> };

/**
 * POST /api/events/{runId}/tick — live mode only. Called by the open page every 30 s. It only sends what the engine
 * says is due for this one run (idempotent), so it needs no secret; the all-runs tick is /api/cron/tick.
 */
export const POST = handle(async (_req: Request, ctx: Ctx) => {
  const { runId } = await ctx.params;
  return json(await tickEvent(runId));
});
