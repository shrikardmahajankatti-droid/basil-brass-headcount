import { handle, json } from "@/lib/http";
import { createEvent } from "@/lib/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/events — multipart "file" (xlsx) or JSON { guests, event }. Optional ?speed=. */
export const POST = handle(async (req: Request) => {
  const { status, body } = await createEvent(req);
  return json(body, status);
});
