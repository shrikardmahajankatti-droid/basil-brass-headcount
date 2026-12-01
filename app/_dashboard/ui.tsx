/** Shared presentation primitives for the dashboard (no logic). */
import {
  AlertOctagon,
  AlertTriangle,
  BellRing,
  FileText,
  Hourglass,
  Mail,
  MessageCircleQuestion,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

export const cardClass = "rounded-2xl border border-slate-200 bg-white shadow-soft";

export function Card(props: { children: ReactNode; className?: string; testId?: string; label?: string; as?: "section" | "div" }) {
  const Tag = props.as ?? "section";
  return (
    <Tag data-testid={props.testId} aria-label={props.label} className={`${cardClass} ${props.className ?? "p-4"}`}>
      {props.children}
    </Tag>
  );
}

export function CardTitle({ children, id, aside }: { children: ReactNode; id?: string; aside?: ReactNode }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-2">
      <h2 id={id} className="text-xs font-semibold uppercase tracking-wider text-slate-600">
        {children}
      </h2>
      {aside}
    </div>
  );
}

/** Guest status colours (AA contrast on their backgrounds). */
export const STATUS_STYLE: Record<string, string> = {
  ATTENDING: "bg-basil-100 text-basil-800 ring-1 ring-basil-200",
  YES: "bg-basil-50 text-basil-800 ring-1 ring-basil-200",
  WAITLISTED: "bg-amber-100 text-amber-900 ring-1 ring-amber-200",
  CLARIFYING: "bg-sky-100 text-sky-900 ring-1 ring-sky-200",
  UNRESOLVED: "bg-slate-200 text-slate-700",
  DECLINED: "bg-slate-200 text-slate-700",
  STOPPED: "bg-slate-200 text-slate-700",
  NO_REPLY: "bg-slate-700 text-white",
  INVITED: "bg-white text-slate-700 ring-1 ring-slate-300",
};

export function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`inline-flex rounded-md px-2 py-0.5 text-xs font-semibold ${STATUS_STYLE[status] ?? "bg-slate-100 text-slate-700"}`}>
      {status}
    </span>
  );
}

export function Chip({ children, tone = "slate" }: { children: ReactNode; tone?: "slate" | "basil" | "brass" }) {
  const tones = {
    slate: "bg-slate-100 text-slate-700",
    basil: "bg-basil-50 text-basil-800",
    brass: "bg-brass-50 text-brass-700",
  };
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>;
}

export const KIND_ICON: Record<string, LucideIcon> = {
  invite: Mail,
  reminder: BellRing,
  clarification: MessageCircleQuestion,
  waitlisted: Hourglass,
  escalation: AlertTriangle,
  final: FileText,
  input_error: AlertOctagon,
};

export function KindIcon({ kind, className = "h-4 w-4" }: { kind: string; className?: string }) {
  const Icon = KIND_ICON[kind] ?? Mail;
  return <Icon aria-hidden className={className} />;
}

export const buttonPrimary =
  "inline-flex items-center justify-center gap-1.5 rounded-xl bg-basil-600 px-3 py-2 text-sm font-medium text-white hover:bg-basil-700 disabled:opacity-50";
export const buttonDark =
  "inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-800 px-3 py-2 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-40";
export const buttonSecondary =
  "inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-40";
