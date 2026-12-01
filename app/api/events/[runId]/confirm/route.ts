import { handle, json } from "@/lib/http";
import { confirmEvent } from "@/lib/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ runId: string }> };

/** POST /api/events/{runId}/confirm — live mode only: the host confirms sending; starts the live clock. */
export const POST = handle(async (req: Request, ctx: Ctx) => {
  const { runId } = await ctx.params;
  return json(await confirmEvent(runId, req));
});
