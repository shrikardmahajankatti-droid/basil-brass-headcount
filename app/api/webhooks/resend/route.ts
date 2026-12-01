import { handle, json } from "@/lib/http";
import { receiveWebhook } from "@/lib/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/webhooks/resend — Resend `email.received` (Svix-signed). 401 on a bad signature, 200 once stored. */
export const POST = handle(async (req: Request) => {
  const { status, body } = await receiveWebhook(req);
  return json(body, status);
});
