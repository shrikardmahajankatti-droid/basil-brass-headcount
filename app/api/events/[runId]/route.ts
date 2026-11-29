import { handle, json } from "@/lib/http";
import { getEventState } from "@/lib/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ runId: string }> };

/** GET /api/events/{runId} — also accepts an eventId (latest run for that event). */
export const GET = handle(async (_req: Request, ctx: Ctx) => {
  const { runId } = await ctx.params;
  return json(await getEventState(runId));
});
