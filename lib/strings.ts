import type { RosterError } from "@/lib/types";

/** Every subject starts with "[<event_id>] " (or "[NO-EVENT-ID] "). */
export function prefix(eventId: string | null | undefined): string {
  const id = (eventId ?? "").trim();
  return `[${id === "" ? "NO-EVENT-ID" : id}] `;
}

export const subjects = {
  invite: (eventId: string, eventName: string) => `${prefix(eventId)}RSVP: ${eventName}`,
  reminder: (eventId: string, eventName: string, n: 1 | 2) => `${prefix(eventId)}Reminder ${n}: RSVP for ${eventName}`,
  clarification: (eventId: string, eventName: string) => `${prefix(eventId)}Quick clarification: ${eventName}`,
  confirmed: (eventId: string, eventName: string) => `${prefix(eventId)}Confirmed: ${eventName}`,
  waitlisted: (eventId: string, eventName: string) => `${prefix(eventId)}Waitlisted: ${eventName}`,
  escalation: (eventId: string, guestId: string) => `${prefix(eventId)}ESCALATION [${guestId}]`,
  final: (eventId: string) => `${prefix(eventId)}Final headcount`,
  inputError: (eventId: string) => `${prefix(eventId)}Input error: guest list not processed`,
};

export const WAITLIST_SENTENCE = "You are on the waitlist";
const SIGN_OFF = "Warm regards,\nBasil & Brass Events, Pune";

const QUESTIONS = [
  "1. Are you coming? (yes/no)",
  "2. Are you bringing anyone? If so, how many?",
  "3. Do you (or your guests) have any dietary requirements?",
].join("\n");

export function inviteBody(name: string, eventName: string, windowMinutes: number): string {
  return [
    `Hi ${name},`,
    "",
    `You're invited to ${eventName}! Please reply to this email and tell us:`,
    QUESTIONS,
    "",
    `RSVPs close in ${windowMinutes} minutes.`,
    "",
    SIGN_OFF,
  ].join("\n");
}

export function reminderBody(name: string, eventName: string, n: 1 | 2, minutesLeft: number): string {
  return [
    `Hi ${name},`,
    "",
    `A friendly reminder (${n} of 2): we haven't heard back about ${eventName}. Please reply with:`,
    QUESTIONS,
    "",
    `RSVPs close in ${minutesLeft} minutes.`,
    "",
    SIGN_OFF,
  ].join("\n");
}

export function clarificationBody(name: string, eventName: string): string {
  return [
    `Hi ${name},`,
    "",
    `Thanks for your reply about ${eventName}. We couldn't tell for sure whether you're coming.`,
    "Could you reply with a clear yes or no, how many people you're bringing, and any dietary requirements?",
    "",
    SIGN_OFF,
  ].join("\n");
}

export function confirmedBody(name: string, eventName: string, party: number, dietary: string[]): string {
  const diet = dietary.length > 0 ? `Dietary notes we have: ${dietary.join(", ")}.` : "No dietary requirements noted.";
  return [
    `Hi ${name},`,
    "",
    `Your place at ${eventName} is confirmed for a party of ${party}.`,
    diet,
    "",
    SIGN_OFF,
  ].join("\n");
}

export function waitlistBody(name: string, eventName: string): string {
  return [
    `Hi ${name},`,
    "",
    `Thank you for your RSVP to ${eventName}. ${WAITLIST_SENTENCE}: the venue is at capacity, so we couldn't fit your whole party.`,
    "We'll be in touch if a place opens up.",
    "",
    SIGN_OFF,
  ].join("\n");
}

export function escalationBody(guestId: string, name: string, email: string, eventName: string): string {
  return [
    `VIP guest ${name} (${guestId}, ${email}) has not replied to the RSVP for ${eventName}.`,
    "They are NOT counted in the final headcount. Please follow up with them personally.",
  ].join("\n");
}

export function formatRosterError(e: RosterError): string {
  return `${e.message} (row ${e.row})`;
}

export function inputErrorBody(eventId: string, errors: RosterError[]): string {
  const id = eventId.trim() === "" ? "your event" : eventId.trim();
  return [
    `The guest list for ${id} was not processed, and no emails were sent to guests.`,
    "Please fix these problems and upload the file again:",
    ...errors.map((e) => `- ${formatRosterError(e)}`),
  ].join("\n");
}
