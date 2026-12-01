import { handle, json } from "@/lib/http";
import { decideAction } from "@/lib/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ runId: string; actionId: string }> };

/**
 * POST /api/events/{runId}/actions/{actionId} — live mode only.
 * { op: "approve", body?, status?, plus_ones? } (edit then approve; subject locked) or { op: "reject" }.
 */
export const POST = handle(async (req: Request, ctx: Ctx) => {
  const { runId, actionId } = await ctx.params;
  return json(await decideAction(runId, actionId, req));
});
