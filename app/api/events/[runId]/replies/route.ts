import { handle, json } from "@/lib/http";
import { postReply } from "@/lib/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ runId: string }> };

/** POST /api/events/{runId}/replies — { guest_id? | from?, text, at_minute? } */
export const POST = handle(async (req: Request, ctx: Ctx) => {
  const { runId } = await ctx.params;
  return json(await postReply(runId, req));
});
