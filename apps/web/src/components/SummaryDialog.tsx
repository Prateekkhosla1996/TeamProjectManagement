import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { MAX_SUMMARY_DAYS, type PeriodSummary } from "@team-pm/shared";
import { api } from "../api";
import { periods, type PeriodId } from "../dashboard";
import { KIND, Points } from "./BriefPoints";
import { Icon } from "./shared";

const long = (d: string) => new Date(d + "T00:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const range = (from: string, to: string) => (from === to ? long(from) : `${long(from)} to ${long(to)}`);

function statLines({ stats: s }: PeriodSummary): { label: string; value: number; note: string }[] {
  return [
    { label: "Finished", value: s.finished, note: `${s.previousFinished} in the same time before` },
    { label: "On time", value: s.onTime, note: s.late ? `${s.late} finished late` : "None finished late" },
    { label: "Created", value: s.created, note: "New tasks added" },
    { label: "Still open", value: s.stillOpen, note: "Were due in this period" },
  ];
}
const asText = (r: PeriodSummary, scopeName: string) => [
  `Summary of ${scopeName}, ${range(r.from, r.to)}`, r.summary, statLines(r).map((x) => `${x.label}: ${x.value}`).join(", "),
  ...r.points.map((p) => `- ${KIND[p.kind].label}: ${p.text}${p.tasks.length ? ` (${p.tasks.map((t) => t.title).join("; ")})` : ""}`),
].filter(Boolean).join("\n");

interface Props {
  wid: string;
  /** Today in the workspace's time zone. */
  today: string;
  scope: { spaceId?: string; listId?: string };
  scopeName: string;
  onOpen: (t: { id: string; listId: string }) => void;
  onClose: () => void;
}

/** Asks the AI to sum up a week, a month or any dates, for whatever the dashboard is showing. */
export default function SummaryDialog({ wid, today, scope, scopeName, onOpen, onClose }: Props) {
  const options = periods(today);
  const [choice, setChoice] = useState<PeriodId | "custom">("this_week");
  const [from, setFrom] = useState(options[0].from);
  const [to, setTo] = useState(today);
  const [copied, setCopied] = useState("");
  const ask = useMutation({ mutationFn: (p: { from: string; to: string }) => api.summary(wid, { ...p, ...scope }) });
  const r = ask.data;

  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, [onClose]);

  const picked = choice === "custom" ? { from, to } : options.find((o) => o.id === choice)!;
  const problem = !picked.from || !picked.to ? "Choose both dates." : picked.from > picked.to ? "The start date must be before the end date."
    : picked.from > today ? "Choose dates that have already started." : (Date.parse(picked.to) - Date.parse(picked.from)) / 864e5 >= MAX_SUMMARY_DAYS ? "Choose one year at most." : "";
  const pick = (id: PeriodId | "custom") => { setChoice(id); ask.reset(); setCopied(""); };
  const copy = () => navigator.clipboard.writeText(asText(r!, scopeName)).then(() => setCopied("Copied"), () => setCopied("Could not copy"));

  return (
    <div className="fixed inset-0 z-50 grid grid-cols-[minmax(0,1fr)] place-items-center bg-scrim backdrop-blur-[2px] p-3" role="dialog" aria-modal="true" aria-labelledby="summary-title"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="flex max-h-[88dvh] w-full min-w-0 max-w-2xl flex-col rounded-2xl bg-surface-container-lowest fade-in shadow-xl">
        <div className="flex items-center justify-between gap-2 border-b border-outline-variant px-4 py-3">
          <h2 id="summary-title" className="flex min-w-0 items-center gap-2 font-semibold"><Icon name="sparkle" size={20} className="shrink-0 text-primary" /><span className="truncate">Summarize {scopeName}</span></h2>
          <button type="button" className="btn-ghost !px-2" onClick={onClose} aria-label="Close"><Icon name="close" size={18} /></button>
        </div>
        <form className="space-y-3 px-4 py-3" onSubmit={(e) => { e.preventDefault(); if (!problem && !ask.isPending) { setCopied(""); ask.mutate({ from: picked.from, to: picked.to }); } }}>
          <fieldset className="flex flex-wrap gap-1.5">
            <legend className="sr-only">Period</legend>
            {[...options, { id: "custom" as const, label: "Custom dates" }].map((o) => (
              <label key={o.id} className={`pill cursor-pointer has-focus-visible:outline-2 has-focus-visible:outline-secondary ${choice === o.id ? "!border-secondary-container !bg-secondary-container !text-on-secondary-container" : ""}`}>
                <input type="radio" name="period" className="sr-only" checked={choice === o.id} disabled={ask.isPending} onChange={() => pick(o.id)} />{o.label}
              </label>
            ))}
          </fieldset>
          {choice === "custom" && (
            <div className="grid grid-cols-2 gap-3 text-sm">
              <label className="min-w-0">From<input type="date" className="input mt-1" value={from} max={today} disabled={ask.isPending} onChange={(e) => { setFrom(e.target.value); ask.reset(); }} /></label>
              <label className="min-w-0">To<input type="date" className="input mt-1" value={to} max={today} disabled={ask.isPending} onChange={(e) => { setTo(e.target.value); ask.reset(); }} /></label>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-on-surface-variant">{problem || range(picked.from, picked.to < today ? picked.to : today)}</p>
            <button type="submit" className="btn-primary" disabled={!!problem || ask.isPending}>{ask.isPending ? "Summarizing…" : "Summarize"}</button>
          </div>
        </form>
        <div className="min-h-0 overflow-y-auto px-4 empty:hidden" aria-live="polite" aria-busy={ask.isPending}>
          {ask.isPending && <div className="space-y-2 pb-4"><span className="skeleton block h-16" /><span className="skeleton block h-4 w-3/4" /><span className="skeleton block h-4 w-2/3" /></div>}
          {ask.error && <p role="alert" className="mb-4 rounded-md bg-error-container px-3 py-2 text-sm text-on-error-container">{(ask.error as Error).message}</p>}
          {r && (
            <div className="border-t border-outline-variant py-4">
              <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {statLines(r).map((x) => (
                  <div key={x.label} className="rounded-lg bg-surface-container-low px-3 py-2">
                    <dt className="text-xs text-on-surface-variant">{x.label}</dt>
                    <dd><span className="block text-xl font-semibold text-on-surface tabular-nums">{x.value}</span><span className="block text-xs text-on-surface-variant">{x.note}</span></dd>
                  </div>
                ))}
              </dl>
              {r.points.length ? (
                <>
                  {r.summary && <p className="mt-4 text-sm font-medium text-on-surface">{r.summary}</p>}
                  <Points points={r.points} onOpen={(t) => { onClose(); onOpen(t); }} />
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-on-surface-variant">Written by AI on {new Date(r.writtenAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}. Check before sharing.</p>
                    <button type="button" className="btn-secondary" onClick={copy}><Icon name="content_copy" /><span role="status">{copied || "Copy"}</span></button>
                  </div>
                </>
              ) : <p className="mt-4 text-sm text-on-surface-variant">Nothing was finished, created or due in this period.</p>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
