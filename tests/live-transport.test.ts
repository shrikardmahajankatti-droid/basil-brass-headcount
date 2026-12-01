import { describe, expect, it } from "vitest";
import { DemoTransport, isTestAddress, newMessageId, ResendTransport } from "@/lib/mail/transport";

type Call = { url: string; init: RequestInit };
function fakeFetch(responses: Array<{ status: number; body: unknown }>) {
  const calls: Call[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const r = responses[Math.min(calls.length - 1, responses.length - 1)];
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fn, calls };
}

const msg = {
  to: "priya@gmail.com",
  subject: "[EV-01] RSVP: Basil & Brass Diwali Dinner",
  text: "Hi Priya,\n\nYou're invited",
  messageId: "<abc@stackin4u.shop>",
  idempotencyKey: "run1:invite:G001:1",
};

describe("ResendTransport", () => {
  it("posts the exact subject and body from RESEND_FROM with reply_to, Message-ID and Idempotency-Key", async () => {
    const f = fakeFetch([{ status: 200, body: { id: "re_123" } }]);
    const t = new ResendTransport({ apiKey: "re_test", from: "events@stackin4u.shop", fetch: f.fn });
    const res = await t.send(msg);

    expect(res).toEqual({ ok: true, id: "re_123" });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].url).toBe("https://api.resend.com/emails");
    const headers = new Headers(f.calls[0].init.headers);
    expect(headers.get("authorization")).toBe("Bearer re_test");
    expect(headers.get("idempotency-key")).toBe("run1:invite:G001:1");
    expect(headers.get("user-agent")).toBeTruthy();
    const body = JSON.parse(String(f.calls[0].init.body));
    expect(body).toEqual({
      from: "events@stackin4u.shop",
      to: ["priya@gmail.com"],
      subject: msg.subject,
      text: msg.text,
      reply_to: "events@stackin4u.shop",
      headers: { "Message-ID": "<abc@stackin4u.shop>" },
    });
  });

  it("adds In-Reply-To and References when threading", async () => {
    const f = fakeFetch([{ status: 200, body: { id: "re_1" } }]);
    const t = new ResendTransport({ apiKey: "k", from: "events@stackin4u.shop", fetch: f.fn });
    await t.send({ ...msg, inReplyTo: "<g2@gmail.com>", references: ["<a@stackin4u.shop>", "<g2@gmail.com>"] });
    expect(JSON.parse(String(f.calls[0].init.body)).headers).toEqual({
      "Message-ID": "<abc@stackin4u.shop>",
      "In-Reply-To": "<g2@gmail.com>",
      References: "<a@stackin4u.shop> <g2@gmail.com>",
    });
  });

  it.each([
    [429, "daily_quota_exceeded", "quota"],
    [429, "monthly_quota_exceeded", "quota"],
    [429, "rate_limit_exceeded", "throttled"],
    [409, "concurrent_idempotent_requests", "throttled"],
    [503, "service_unavailable", "error"],
    [422, "validation_error", "error"],
  ])("classifies HTTP %i %s as %s", async (status, name, kind) => {
    const f = fakeFetch([{ status, body: { statusCode: status, name, message: "nope" } }]);
    const res = await new ResendTransport({ apiKey: "k", from: "events@stackin4u.shop", fetch: f.fn }).send(msg);
    expect(res).toMatchObject({ ok: false, kind, status, name });
  });

  it("turns a network failure into a retryable error instead of throwing", async () => {
    const boom = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    const res = await new ResendTransport({ apiKey: "k", from: "events@stackin4u.shop", fetch: boom }).send(msg);
    expect(res).toMatchObject({ ok: false, kind: "error", status: 0 });
  });
});

describe("DemoTransport", () => {
  it("records what it is given without changing it", async () => {
    const t = new DemoTransport();
    await t.send(msg);
    expect(t.sent).toEqual([msg]);
  });
});

describe("helpers", () => {
  it.each([
    ["a@example.com", true],
    ["host@basilbrass.example.com", true],
    ["a@example.org", true],
    ["a@example.net", true],
    ["a@shop.test", true],
    ["a@x.invalid", true],
    ["a@foo.example", true],
    ["a@gmail.com", false],
    ["a@notexample.com", false],
    ["a@example.com.au", false],
  ])("isTestAddress(%s) = %s", (email, expected) => {
    expect(isTestAddress(email)).toBe(expected);
  });

  it("makes Message-IDs on the sending domain", () => {
    const id = newMessageId("Basil & Brass <events@stackin4u.shop>");
    expect(id).toMatch(/^<[0-9a-f-]{36}@stackin4u\.shop>$/);
    expect(newMessageId("events@stackin4u.shop")).not.toBe(id);
  });
});
