import type { FinalStatus } from "@/lib/types";

/**
 * Judgment call: the brief's report has guest lines, total and dietary counts only; silent VIPs are already
 * flagged in their own ESCALATION email. Set to false to drop the "Escalated VIPs" line.
 */
export const INCLUDE_ESCALATED_VIPS_LINE = true;

/** The optional last report line, or null when no VIP was escalated. */
export function escalatedVipsLine(ids: string[]): string | null {
  return ids.length > 0 ? `Escalated VIPs (not counted): ${ids.join(", ")}` : null;
}

export const REPORT_LINE_RE = /^G\d+ \| (ATTENDING|DECLINED|WAITLISTED|NO_REPLY) \| \d+$/;

export interface ReportRow {
  id: string;
  status: FinalStatus;
  /** 1 + plus_ones for ATTENDING; ignored otherwise. */
  party: number;
  dietary: string[];
  escalated: boolean;
}

/** Final headcount body. Guest lines in input order, "\n" line endings, no trailing newline. */
export function buildFinalReport(
  rows: ReportRow[],
  opts: { includeEscalatedVipsLine?: boolean } = {},
): string {
  const includeEscalated = opts.includeEscalatedVipsLine ?? INCLUDE_ESCALATED_VIPS_LINE;
  const lines = rows.map((r) => `${r.id} | ${r.status} | ${r.status === "ATTENDING" ? r.party : 0}`);
  const attending = rows.filter((r) => r.status === "ATTENDING");
  const total = attending.reduce((sum, r) => sum + r.party, 0);

  const counts = new Map<string, number>();
  for (const r of attending) for (const label of new Set(r.dietary)) counts.set(label, (counts.get(label) ?? 0) + 1);
  const dietLines =
    counts.size === 0
      ? ["none"]
      : [...counts.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([l, n]) => `${l}: ${n}`);

  const escalated = includeEscalated ? escalatedVipsLine(rows.filter((r) => r.escalated).map((r) => r.id)) : null;
  return [
    ...lines,
    "",
    `Total headcount: ${total}`,
    "Dietary requirements:",
    ...dietLines,
    ...(escalated ? [escalated] : []),
  ].join("\n");
}
