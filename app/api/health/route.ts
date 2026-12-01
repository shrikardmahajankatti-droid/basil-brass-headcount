import { handle, json } from "@/lib/http";
import { getStore } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** { ok: true, storage: "redis" | "memory" }: "memory" in production means runs can disappear between requests. */
export const GET = handle(async () => json({ ok: true, storage: getStore().backend }));
