import type { Email } from "@/lib/types";

export class RecipientNotAllowedError extends Error {
  constructor(to: string) {
    super(`Refusing to email "${to}": only guests and the host may receive mail`);
    this.name = "RecipientNotAllowedError";
  }
}

/** The demo mail transport: an append-only list. Asserts every recipient is a guest or the host. */
export class OutboxWriter {
  readonly emails: Email[] = [];
  private readonly allowed: Set<string>;

  constructor(allowedRecipients: Iterable<string>) {
    this.allowed = new Set([...allowedRecipients].map((a) => a.toLowerCase()));
  }

  send(email: Omit<Email, "id">): Email {
    if (!this.allowed.has(email.to.toLowerCase())) throw new RecipientNotAllowedError(email.to);
    const full: Email = { id: this.emails.length + 1, ...email };
    this.emails.push(full);
    return full;
  }
}
