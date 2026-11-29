import { handle, json } from "@/lib/http";
import { simulateOneShot } from "@/lib/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/simulate — stateless one-shot: multipart "file" (+ optional "replies" JSON string)
 * or JSON { guests, event, replies? }. Runs straight to close.
 */
export const POST = handle(async (req: Request) => {
  const { status, body } = await simulateOneShot(req);
  return json(body, status);
});
