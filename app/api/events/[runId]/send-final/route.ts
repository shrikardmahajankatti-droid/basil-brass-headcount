import { handle, json } from "@/lib/http";
import { sendFinalNow } from "@/lib/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ runId: string }> };

/** POST /api/events/{runId}/send-final — live mode: send a held Final headcount now (approved statuses only). */
export const POST = handle(async (_req: Request, ctx: Ctx) => {
  const { runId } = await ctx.params;
  return json(await sendFinalNow(runId));
});
