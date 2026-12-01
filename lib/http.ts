import { ZodError } from "zod";
import { GuestNotFoundError } from "@/lib/engine";
import { StorageUnavailableError } from "@/lib/store";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

/** Wraps a route handler: every failure becomes a JSON error with a 4xx status (never a 500). */
export function handle<A extends unknown[]>(fn: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await fn(...args);
    } catch (err) {
      if (err instanceof HttpError) return json({ ok: false, error: err.message, ...err.extra }, err.status);
      if (err instanceof StorageUnavailableError) return json({ ok: false, error: "Storage temporarily unavailable" }, 503);
      if (err instanceof GuestNotFoundError) return json({ ok: false, error: err.message }, 404);
      if (err instanceof ZodError) {
        const issues = err.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`);
        return json({ ok: false, error: "Invalid request body", issues }, 400);
      }
      console.error("[api] unexpected error:", err);
      const message = err instanceof Error ? err.message : String(err);
      return json({ ok: false, error: `Request could not be processed: ${message}` }, 400);
    }
  };
}

export async function readJson(req: Request): Promise<unknown> {
  const text = await req.text();
  if (text.trim() === "") return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "Request body is not valid JSON");
  }
}
