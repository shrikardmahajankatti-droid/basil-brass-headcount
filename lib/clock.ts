export const DEFAULT_SPEED = 60;
export const MAX_SPEED = 6000;

/** Virtual minutes per real minute, from env DEMO_SPEED (default 60 = 1 virtual minute per real second). */
export function defaultSpeed(): number {
  const n = Number(process.env.DEMO_SPEED);
  return Number.isFinite(n) && n >= 0 && n <= MAX_SPEED ? n : DEFAULT_SPEED;
}

export interface ClockInput {
  createdAt: number;
  speed: number;
  manualOffset: number;
  windowMinutes: number;
}

/** virtualNow = min(W, max(manualOffset, floor((now - createdAt) / 1000 * speed / 60))) */
export function virtualNow(c: ClockInput, nowMs: number = Date.now()): number {
  const elapsed = Math.floor(((nowMs - c.createdAt) / 1000) * (c.speed / 60));
  return Math.min(c.windowMinutes, Math.max(c.manualOffset, Math.max(0, elapsed)));
}
