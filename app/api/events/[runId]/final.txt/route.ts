import { handle } from "@/lib/http";
import { getFinalText } from "@/lib/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ runId: string }> };

/** GET /api/events/{runId}/final.txt — the final headcount as text/plain (404 JSON before close). */
export const GET = handle(async (_req: Request, ctx: Ctx) => {
  const { runId } = await ctx.params;
  const text = await getFinalText(runId);
  return new Response(text, {
    status: 200,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
});
