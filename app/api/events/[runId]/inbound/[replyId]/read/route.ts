import { handle, json } from "@/lib/http";
import { markReplyRead } from "@/lib/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ runId: string; replyId: string }> };

/** POST /api/events/{runId}/inbound/{replyId}/read — live mode: the host viewed this reply. */
export const POST = handle(async (_req: Request, ctx: Ctx) => {
  const { runId, replyId } = await ctx.params;
  return json(await markReplyRead(runId, replyId));
});
