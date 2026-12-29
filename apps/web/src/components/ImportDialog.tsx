import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  IMPORT_CHUNK_ROWS, IMPORT_FIELDS, IMPORT_FIELD_LABELS, IMPORT_MAX_FILE_BYTES, IMPORT_MAX_ROWS,
  detectMapping, mapPriority, mapStatus, normalizeDate, parseCsv, splitList,
  type ImportField, type ImportResult, type ImportRow, type ListDetail,
} from "@team-pm/shared";
import { api } from "../api";

interface Parsed { name: string; headers: string[]; rows: string[][] }
interface Prepared extends ImportRow { key: string; parentKey: string }

const MAX_CHUNK_BYTES = 400_000; // stays under the server's per-request limit

export default function ImportDialog({ list, wid, onClose, onDone }: { list: ListDetail; wid: string; onClose: () => void; onDone: () => void }) {
  const qc = useQueryClient();
  const members = useQuery({ queryKey: ["members", wid], queryFn: () => api.members(wid) });
  const [file, setFile] = useState<Parsed | null>(null);
  const [mapping, setMapping] = useState<Record<ImportField, number> | null>(null);
  const [error, setError] = useState("");
  const [stage, setStage] = useState<"pick" | "map" | "running" | "done">("pick");
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [summary, setSummary] = useState<{ created: number; w: ImportResult["warnings"]; failed?: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const running = stage === "running";

  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && !running && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose, running]);

  async function choose(f: File | undefined) {
    setError("");
    if (!f) return;
    if (f.size > IMPORT_MAX_FILE_BYTES) { setError(`That file is ${(f.size / 1048576).toFixed(1)} MB. The limit is ${IMPORT_MAX_FILE_BYTES / 1048576} MB; split it into smaller files.`); return; }
    const text = await f.text();
    const all = parseCsv(text);
    if (all.length < 2) { setError("That file has no data rows. It should be a CSV with a header row followed by one row per task."); return; }
    if (all.length - 1 > IMPORT_MAX_ROWS) { setError(`That file has ${all.length - 1} rows. The limit is ${IMPORT_MAX_ROWS} per import; split it into smaller files.`); return; }
    const headers = all[0].map((h, i) => h.trim() || `Column ${i + 1}`);
    setFile({ name: f.name, headers, rows: all.slice(1) });
    setMapping(detectMapping(headers));
    setStage("map");
  }

  // Turn the file into tasks using the chosen columns, and note anything that could not be read.
  const prepared = useMemo(() => {
    if (!file || !mapping) return null;
    const cell = (r: string[], f: ImportField) => (mapping[f] >= 0 ? (r[mapping[f]] ?? "").trim() : "");
    const out: Prepared[] = [];
    let noTitle = 0, badDates = 0;
    for (const r of file.rows) {
      const title = cell(r, "title").slice(0, 300);
      if (!title) { noTitle++; continue; }
      const due = cell(r, "dueDate"), start = cell(r, "startDate");
      const dueDate = due ? normalizeDate(due) : null, startDate = start ? normalizeDate(start) : null;
      if ((due && !dueDate) || (start && !startDate)) badDates++;
      out.push({
        title, description: cell(r, "description").slice(0, 20000) || undefined, status: cell(r, "status").slice(0, 100) || undefined,
        priority: cell(r, "priority").slice(0, 30) || undefined,
        assignees: splitList(cell(r, "assignees")).map((x) => x.slice(0, 200)),
        tags: splitList(cell(r, "tags")).map((x) => x.slice(0, 30)),
        dueDate: dueDate ?? undefined, startDate: startDate ?? undefined, key: cell(r, "id"), parentKey: cell(r, "parent"),
      });
    }
    // Subtasks: one level deep, like the rest of the app. A deeper task becomes a subtask of the top-level one above it.
    const byKey = new Map(out.filter((t) => t.key).map((t) => [t.key, t]));
    // Walks up to the top-level ancestor. null when there is no known parent, or the chain loops back on itself.
    const rootOf = (t: Prepared): Prepared | null => {
      if (!t.parentKey || !byKey.has(t.parentKey)) return null;
      let cur = byKey.get(t.parentKey)!;
      const seen = new Set<Prepared>([t]);
      while (cur.parentKey && byKey.has(cur.parentKey)) {
        if (seen.has(cur)) return null;
        seen.add(cur);
        cur = byKey.get(cur.parentKey)!;
      }
      return seen.has(cur) ? null : cur;
    };
    const parentOf = new Map<Prepared, Prepared>();
    for (const t of out) { const root = rootOf(t); if (root && root !== t) parentOf.set(t, root); }
    return { tasks: out, parentOf, noTitle, badDates };
  }, [file, mapping]);

  // Finished work is imported as done; Delayed, On hold and Closed need a reason, so a file cannot set them.
  const own = useMemo(() => list.statuses.flatMap((s) => (s.category === "todo" || s.category === "active" || s.category === "done" ? [{ ...s, category: s.category }] : [])), [list.statuses]);
  const statusPlan = useMemo(() => {
    if (!prepared || mapping?.status === undefined || mapping.status < 0) return [];
    const counts = new Map<string, number>();
    prepared.tasks.forEach((t) => t.status && counts.set(t.status, (counts.get(t.status) ?? 0) + 1));
    return [...counts].map(([from, n]) => ({ from, n, ...mapStatus(from, own) }));
  }, [prepared, mapping, own]);

  const people = useMemo(() => {
    const byEmail = new Set<string>(), byName = new Map<string, number>();
    for (const m of members.data?.members ?? []) { if (m.role === "guest") continue; byEmail.add(m.email.toLowerCase()); byName.set(m.name.trim().toLowerCase(), (byName.get(m.name.trim().toLowerCase()) ?? 0) + 1); }
    return { match: (x: string) => byEmail.has(x.toLowerCase()) || byName.get(x.trim().toLowerCase()) === 1 };
  }, [members.data]);
  const unmatched = useMemo(() => {
    const s = new Set<string>();
    prepared?.tasks.forEach((t) => t.assignees?.forEach((a) => !people.match(a) && s.add(a)));
    return [...s];
  }, [prepared, people]);
  const badPriorities = useMemo(() => new Set(prepared?.tasks.filter((t) => t.priority && !mapPriority(t.priority)).map((t) => t.priority!)), [prepared]);
  const newTags = useMemo(() => new Set(prepared?.tasks.flatMap((t) => t.tags ?? []).map((t) => t.toLowerCase())).size, [prepared]);

  async function run() {
    if (!prepared) return;
    setError(""); setStage("running");
    const roots = prepared.tasks.filter((t) => !prepared.parentOf.has(t));
    const kids = prepared.tasks.filter((t) => prepared.parentOf.has(t));
    const idFor = new Map<Prepared, string>();
    const totals = { statusDefaulted: 0, assigneesUnmatched: 0, tagsSkipped: 0, badPriority: 0 };
    let created = 0;
    setProgress({ done: 0, total: prepared.tasks.length });
    const send = async (batch: Prepared[]) => {
      const rows: ImportRow[] = batch.map((t) => {
        const p = prepared.parentOf.get(t);
        return { title: t.title, description: t.description, status: t.status, priority: t.priority, assignees: t.assignees?.length ? t.assignees : undefined, tags: t.tags?.length ? t.tags : undefined, dueDate: t.dueDate, startDate: t.startDate, parentId: p ? idFor.get(p) : undefined };
      });
      const r = await api.importTasks(list.list.id, rows);
      batch.forEach((t, i) => idFor.set(t, r.ids[i]));
      created += r.created;
      (Object.keys(totals) as (keyof typeof totals)[]).forEach((k) => { totals[k] += r.warnings[k]; });
      setProgress((p) => ({ ...p, done: created }));
    };
    try {
      // Parents first, so their new ids are known when their subtasks are sent.
      for (const group of [roots, kids]) {
        let batch: Prepared[] = [], bytes = 0;
        for (const t of group) {
          const size = JSON.stringify(t).length;
          if (batch.length >= IMPORT_CHUNK_ROWS || (batch.length && bytes + size > MAX_CHUNK_BYTES)) { await send(batch); batch = []; bytes = 0; }
          batch.push(t); bytes += size;
        }
        if (batch.length) await send(batch);
      }
      setSummary({ created, w: totals });
    } catch (e) {
      setSummary({ created, w: totals, failed: (e as Error).message });
    }
    setStage("done");
    qc.invalidateQueries({ queryKey: ["tags", wid] });
    onDone();
  }

  const colLabel = (i: number) => `${file!.headers[i]}${file!.rows[0]?.[i] ? `  (e.g. ${file!.rows[0][i].replace(/\s+/g, " ").slice(0, 30)})` : ""}`;
  const subtaskCount = prepared?.parentOf.size ?? 0;
  const canRun = !!prepared && prepared.tasks.length > 0 && mapping!.title >= 0;

  return (
    <div className="fixed inset-0 z-50 grid grid-cols-[minmax(0,1fr)] place-items-center bg-scrim backdrop-blur-[2px] p-3" role="dialog" aria-modal="true" aria-labelledby="import-title">
      <div className="flex max-h-[92dvh] w-full min-w-0 max-w-2xl flex-col rounded-2xl bg-surface-container-lowest fade-in shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <h2 id="import-title" className="text-lg font-semibold">Import tasks into {list.list.name}</h2>
          <button className="btn-ghost" onClick={onClose} disabled={running}>{stage === "done" ? "Close" : "Cancel"}</button>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-sm">
          {error && <p role="alert" className="rounded-md bg-red-50 p-3 text-red-700">{error}</p>}

          {stage === "pick" && (
            <div className="space-y-3">
              <p>Choose a CSV file. A <strong>ClickUp</strong> export works as it is: in ClickUp, open your List and use <em>Export to CSV</em>. Other tools (Trello, Jira, Asana, a spreadsheet) work too, as long as the first row holds column names.</p>
              <input ref={input} type="file" accept=".csv,text/csv,text/plain,.txt,.tsv" className="hidden" onChange={(e) => choose(e.target.files?.[0])} aria-label="CSV file" />
              <button className="btn-primary" onClick={() => input.current?.click()}>Choose a CSV file…</button>
              <ul className="list-disc space-y-1 pl-5 text-slate-600">
                <li>Your file is read in your browser; only the tasks you confirm are sent to the server.</li>
                <li>Up to {IMPORT_MAX_ROWS.toLocaleString()} tasks and {IMPORT_MAX_FILE_BYTES / 1048576} MB per file.</li>
                <li>Assignees are matched to people already in this workspace by email or exact name; anyone else is skipped. Tags are created if they do not exist.</li>
              </ul>
            </div>
          )}

          {stage === "map" && file && mapping && prepared && (
            <>
              <p><strong>{file.name}</strong>: {file.rows.length} row{file.rows.length === 1 ? "" : "s"}. Check which column feeds each field.</p>
              <div className="grid grid-cols-1 gap-x-3 gap-y-2 sm:grid-cols-[13rem_1fr] sm:items-center">
                {IMPORT_FIELDS.map((f) => (
                  <label key={f} className="contents">
                    <span className="font-medium sm:font-normal">{IMPORT_FIELD_LABELS[f]}{f === "title" && <span className="text-red-600"> *</span>}</span>
                    <select className="input" value={mapping[f]} onChange={(e) => setMapping({ ...mapping, [f]: Number(e.target.value) })} aria-label={`Column for ${IMPORT_FIELD_LABELS[f]}`}>
                      <option value={-1}>{f === "title" ? "Choose a column…" : "Do not import"}</option>
                      {file.headers.map((_, i) => <option key={i} value={i}>{colLabel(i)}</option>)}
                    </select>
                  </label>
                ))}
              </div>

              <div className="rounded-lg bg-slate-50 p-3" role="status" aria-label="Import summary">
                <div className="font-medium">{prepared.tasks.length} task{prepared.tasks.length === 1 ? "" : "s"} will be imported{subtaskCount > 0 && <> ({subtaskCount} as subtasks)</>}</div>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-slate-600">
                  {mapping.title < 0 && <li className="text-red-700">Choose the column that holds the task name.</li>}
                  {prepared.noTitle > 0 && <li>{prepared.noTitle} row{prepared.noTitle === 1 ? " has" : "s have"} no task name and will be skipped.</li>}
                  {prepared.badDates > 0 && <li>{prepared.badDates} row{prepared.badDates === 1 ? " has" : "s have"} a date that cannot be read; that date is left empty. Dates like 03/04/2023 are read as month/day.</li>}
                  {statusPlan.map((s) => (
                    <li key={s.from}>Status “{s.from}” ({s.n}) goes to <strong>{s.status.name}</strong>{s.how === "default" && <span className="text-on-warning-container"> (no match, so the first status is used)</span>}</li>
                  ))}
                  {mapping.status < 0 && <li>No status column: every task starts as <strong>{own[0]?.name}</strong>.</li>}
                  {badPriorities.size > 0 && <li>Unknown priorities are left as none: {[...badPriorities].slice(0, 5).join(", ")}</li>}
                  {unmatched.length > 0 && <li>{unmatched.length} assignee name{unmatched.length === 1 ? " does" : "s do"} not match anyone in this workspace and will be skipped: {unmatched.slice(0, 5).join(", ")}{unmatched.length > 5 ? "…" : ""}</li>}
                  {newTags > 0 && <li>{newTags} different tag{newTags === 1 ? "" : "s"} found; missing ones are created.</li>}
                </ul>
              </div>

              {prepared.tasks.length > 0 && (
                <div className="overflow-x-auto rounded-lg ring-1 ring-slate-200">
                  <table className="w-full min-w-[32rem] text-left text-xs" aria-label="Preview of the first tasks">
                    <thead className="bg-slate-50 text-slate-500"><tr><th className="px-2 py-1.5">Task</th><th className="px-2 py-1.5">Status</th><th className="px-2 py-1.5">Priority</th><th className="px-2 py-1.5">Due</th><th className="px-2 py-1.5">Assignees</th><th className="px-2 py-1.5">Tags</th></tr></thead>
                    <tbody>
                      {prepared.tasks.slice(0, 5).map((t, i) => (
                        <tr key={i} className="border-t border-outline-variant">
                          <td className="max-w-[14rem] truncate px-2 py-1.5" title={t.title}>{prepared.parentOf.has(t) ? "↳ " : ""}{t.title}</td>
                          <td className="px-2 py-1.5">{(t.status ? mapStatus(t.status, own) : { status: own[0] }).status?.name}</td>
                          <td className="px-2 py-1.5 capitalize">{(t.priority && mapPriority(t.priority)) || "none"}</td>
                          <td className="px-2 py-1.5">{t.dueDate ?? ""}</td>
                          <td className="px-2 py-1.5">{(t.assignees ?? []).join(", ")}</td>
                          <td className="px-2 py-1.5">{(t.tags ?? []).join(", ")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="text-xs text-slate-500">Imported tasks do not send assignment notifications or run this list's automations. Comments, attachments and time tracking from the file are not imported.</p>
            </>
          )}

          {running && (
            <div role="status" aria-live="polite" className="space-y-2">
              <p>Importing… {progress.done} of {progress.total} tasks. Keep this window open.</p>
              <div className="h-2 overflow-hidden rounded-full bg-slate-200" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}><div className="h-full bg-indigo-600 transition-all" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} /></div>
            </div>
          )}

          {stage === "done" && summary && (
            <div role="status" className="space-y-2">
              {summary.failed
                ? <p role="alert" className="rounded-md bg-red-50 p-3 text-red-700">The import stopped after {summary.created} task{summary.created === 1 ? "" : "s"}: {summary.failed}. Tasks already created stay in the list; fix the problem and import the remaining rows from a new file.</p>
                : <p className="rounded-md bg-success-container p-3 text-on-success-container">Imported {summary.created} task{summary.created === 1 ? "" : "s"}.</p>}
              <ul className="list-disc space-y-0.5 pl-5 text-slate-600">
                {summary.w.statusDefaulted > 0 && <li>{summary.w.statusDefaulted} had a status that did not match, so they use the first status.</li>}
                {summary.w.assigneesUnmatched > 0 && <li>{summary.w.assigneesUnmatched} assignee name{summary.w.assigneesUnmatched === 1 ? " was" : "s were"} not matched and skipped.</li>}
                {summary.w.tagsSkipped > 0 && <li>{summary.w.tagsSkipped} tag{summary.w.tagsSkipped === 1 ? " was" : "s were"} skipped because the workspace is at its tag limit.</li>}
                {summary.w.badPriority > 0 && <li>{summary.w.badPriority} had a priority that was not recognised.</li>}
              </ul>
            </div>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3">
          {stage === "map" && <button className="btn-ghost" onClick={() => { setStage("pick"); setFile(null); setMapping(null); }}>Choose another file</button>}
          {stage === "map" && <button className="btn-primary" disabled={!canRun} onClick={run}>Import {prepared?.tasks.length ?? 0} task{prepared?.tasks.length === 1 ? "" : "s"}</button>}
          {stage === "done" && <button className="btn-primary" onClick={onClose}>Done</button>}
        </div>
      </div>
    </div>
  );
}
