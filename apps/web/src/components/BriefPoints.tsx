import type { Brief } from "@team-pm/shared";

export const KIND: Record<Brief["points"][number]["kind"], { label: string; tone: string }> = {
  decision: { label: "Decide", tone: "bg-primary-container text-on-primary-container" },
  risk: { label: "At risk", tone: "bg-warning-container text-on-warning-container" },
  changed: { label: "Progress", tone: "bg-secondary-container text-on-secondary-container" },
};

type Open = (t: { id: string; listId: string }) => void;
export function Points({ points, onOpen }: { points: Brief["points"]; onOpen: Open }) {
  return (
    <ul className="mt-3 space-y-2.5">
      {points.map((p, i) => (
        <li key={i} className="flex flex-col items-start gap-x-3 gap-y-1 text-sm sm:flex-row">
          <span className={`shrink-0 rounded-full px-2 py-0.5 text-center text-xs font-medium sm:w-20 ${KIND[p.kind].tone}`}>{KIND[p.kind].label}</span>
          <div className="min-w-0">
            <p className="text-on-surface">{p.text}</p>
            {p.tasks.length > 0 && (
              <ul className="flex flex-wrap gap-x-4">
                {p.tasks.map((t) => (
                  <li key={t.id} className="max-w-full"><button type="button" onClick={() => onOpen(t)} title={t.title} className="block max-w-full truncate text-left text-xs text-secondary hover:underline sm:max-w-80 pointer-coarse:min-h-11">{t.title}</button></li>
                ))}
              </ul>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** The AI-written brief. Its words are shown as plain text; the only links are to tasks the server has checked. */
export default function BriefPoints({ brief, today, onOpen }: { brief: Brief; today: string; onOpen: Open }) {
  const at = new Date(brief.writtenAt);
  const when = `${brief.day === today ? "today" : at.toLocaleDateString(undefined, { weekday: "long" })} at ${at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
  return (
    <section aria-label="AI brief" className="mt-4 max-w-4xl border-t border-outline-variant pt-4">
      {brief.summary && <p className="text-sm font-medium text-on-surface">{brief.summary}</p>}
      <Points points={brief.points} onOpen={onOpen} />
      <p className="mt-3 text-xs text-on-surface-variant">Written by AI {when}, from the numbers at that time. Check before acting.</p>
    </section>
  );
}
