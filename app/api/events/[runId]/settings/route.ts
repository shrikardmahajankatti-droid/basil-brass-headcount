import { handle, json } from "@/lib/http";
import { updateLiveSettings } from "@/lib/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ runId: string }> };

/** POST /api/events/{runId}/settings — live mode: { autoApprove: boolean }. */
export const POST = handle(async (req: Request, ctx: Ctx) => {
  const { runId } = await ctx.params;
  return json(await updateLiveSettings(runId, req));
});
