import { handle, json } from "@/lib/http";
import { advanceEvent } from "@/lib/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ runId: string }> };

/** POST /api/events/{runId}/advance — { minutes } or { to: "close" } */
export const POST = handle(async (req: Request, ctx: Ctx) => {
  const { runId } = await ctx.params;
  return json(await advanceEvent(runId, req));
});
