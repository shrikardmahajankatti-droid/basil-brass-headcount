"use client";

import { Search, Star } from "lucide-react";
import { useMemo, useState } from "react";
import type { EventState } from "@/app/_dashboard/checks";
import { LastEmail } from "@/app/_dashboard/live-ui";
import { Chip, StatusBadge } from "@/app/_dashboard/ui";

const FILTERS = ["ALL", "ATTENDING", "YES", "INVITED", "CLARIFYING", "DECLINED", "STOPPED", "WAITLISTED", "NO_REPLY"];

export function GuestTable(props: { state: EventState; selected: string | null; onOpen: (guestId: string) => void }) {
  const { state } = props;
  const live = state.live;
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("ALL");
  const present = useMemo(() => new Set<string>(state.guests.map((g) => g.status)), [state.guests]);
  const q = query.trim().toLowerCase();
  const rows = state.guests.filter(
    (g) => (status === "ALL" || g.status === status) && (!q || `${g.id} ${g.name} ${g.email}`.toLowerCase().includes(q)),
  );

  return (
    <section aria-labelledby="guests-h" className="rounded-2xl border border-slate-200 bg-white shadow-soft">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 p-4">
        <h2 id="guests-h" className="text-xs font-semibold uppercase tracking-wider text-slate-600">
          Guests <span className="font-normal normal-case tracking-normal text-slate-500">· {state.guests.length} on the list</span>
        </h2>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <label className="relative">
            <span className="sr-only">Search guests</span>
            <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              data-testid="guest-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, ID, email"
              className="w-48 rounded-xl border border-slate-300 bg-white py-1.5 pl-8 pr-2 text-sm"
            />
          </label>
          <label className="text-sm text-slate-700">
            <span className="sr-only">Filter by status</span>
            <select data-testid="status-filter" value={status} onChange={(e) => setStatus(e.target.value)} className="rounded-xl border border-slate-300 bg-white px-2 py-1.5 text-sm">
              {FILTERS.filter((f) => f === "ALL" || present.has(f) || f === status).map((f) => (
                <option key={f} value={f}>
                  {f === "ALL" ? "All statuses" : f}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
      <div className="max-h-[480px] overflow-auto">
        <table data-testid="guests" className="w-full text-left text-sm">
          <thead className="sticky top-0 z-10 bg-white text-xs uppercase tracking-wider text-slate-600 shadow-[0_1px_0_rgb(226_232_240)]">
            <tr>
              <th scope="col" className="px-4 py-2 font-medium">ID</th>
              <th scope="col" className="py-2 pr-3 font-medium">Name</th>
              <th scope="col" className="py-2 pr-3 font-medium">Status</th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">Party</th>
              <th scope="col" className="py-2 pr-3 font-medium">Dietary</th>
              <th scope="col" className="py-2 pr-4 text-right font-medium">Emails</th>
              {live && <th scope="col" className="py-2 pr-4 font-medium">Last email</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((g) => (
              <tr
                key={g.id}
                data-testid={`guest-${g.id}`}
                tabIndex={0}
                aria-label={`${g.name}, ${g.status}. Open details`}
                onClick={() => props.onOpen(g.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    props.onOpen(g.id);
                  }
                }}
                className={`cursor-pointer border-t border-slate-100 hover:bg-basil-50/60 ${props.selected === g.id ? "bg-basil-50" : ""}`}
              >
                <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{g.id}</td>
                <td className="py-2.5 pr-3">
                  <span className="font-medium text-slate-900">{g.name}</span>
                  {g.vip && (
                    <span className="ml-2 inline-flex items-center gap-0.5 rounded bg-brass-50 px-1.5 py-0.5 text-[10px] font-semibold text-brass-700">
                      <Star aria-hidden className="h-3 w-3 fill-brass-400 text-brass-500" /> VIP
                    </span>
                  )}
                  {live?.bounced.includes(g.id) && (
                    <span data-testid="bounce-flag" title="An email to this guest bounced: check the address" className="ml-2 rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                      ⚠ bounced
                    </span>
                  )}
                </td>
                <td className="py-2.5 pr-3">
                  <StatusBadge status={g.status} />
                </td>
                <td className="py-2.5 pr-3 text-right tabular-nums">{g.party}</td>
                <td className="py-2.5 pr-3">
                  <span className="flex flex-wrap gap-1">
                    {g.dietary.map((d) => (
                      <Chip key={d} tone="basil">
                        {d}
                      </Chip>
                    ))}
                  </span>
                </td>
                <td className="py-2.5 pr-4 text-right tabular-nums text-slate-700">{g.emailsSent}</td>
                {live && (
                  <td className="py-2.5 pr-4">
                    <LastEmail state={state} guestId={g.id} />
                  </td>
                )}
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={live ? 7 : 6} className="px-4 py-6 text-center text-sm text-slate-600">
                  No guests match.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
