import type { FinalStatus } from "@/lib/types";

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
export function buildFinalReport(rows: ReportRow[]): string {
  const lines = rows.map((r) => `${r.id} | ${r.status} | ${r.status === "ATTENDING" ? r.party : 0}`);
  const attending = rows.filter((r) => r.status === "ATTENDING");
  const total = attending.reduce((sum, r) => sum + r.party, 0);

  const counts = new Map<string, number>();
  for (const r of attending) for (const label of new Set(r.dietary)) counts.set(label, (counts.get(label) ?? 0) + 1);
  const dietLines =
    counts.size === 0
      ? ["none"]
      : [...counts.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([l, n]) => `${l}: ${n}`);

  const escalated = rows.filter((r) => r.escalated).map((r) => r.id);
  return [
    ...lines,
    "",
    `Total headcount: ${total}`,
    "Dietary requirements:",
    ...dietLines,
    ...(escalated.length > 0 ? [`Escalated VIPs (not counted): ${escalated.join(", ")}`] : []),
  ].join("\n");
}
