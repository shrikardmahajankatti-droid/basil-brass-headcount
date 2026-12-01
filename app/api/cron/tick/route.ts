import { createHash, timingSafeEqual } from "node:crypto";
import { handle, HttpError, json } from "@/lib/http";
import { tickAllLive } from "@/lib/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function authorize(req: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) throw new HttpError(503, "CRON_SECRET is not configured");
  const given = req.headers.get("authorization") ?? "";
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(`Bearer ${secret}`).digest();
  if (!timingSafeEqual(a, b)) throw new HttpError(401, "Unauthorized");
}

/** POST /api/cron/tick — Authorization: Bearer ${CRON_SECRET}. Advances every live run (external cron, every minute). */
export const POST = handle(async (req: Request) => {
  authorize(req);
  return json(await tickAllLive());
});

/** Vercel Cron calls GET with the same Bearer header. */
export const GET = POST;
