import type { ReactNode } from "react";
import type { Member } from "@team-pm/shared";
import { Avatar, Icon } from "./shared";

/** A row of faces: one click shows that person's tasks. "" is me, then "all" and "unassigned". */
export default function PeoplePicker({ people, meId, value, onChange }: { people: Member[]; meId?: string; value: string; onChange: (who: string) => void }) {
  const others = people.filter((m) => m.userId !== meId);
  const me = people.find((m) => m.userId === meId);
  const first = (name: string) => name.trim().split(/\s+/)[0];
  // Two people with the same first name are shown in full.
  const short = (m: Member) => (others.some((o) => o !== m && first(o.name).toLowerCase() === first(m.name).toLowerCase()) ? m.name : first(m.name));
  const current = value === meId ? "" : value;
  const pill = (id: string, label: string, face: ReactNode, title?: string) => (
    <button key={id || "me"} type="button" role="radio" aria-checked={current === id} aria-label={title ?? label} title={title} onClick={() => onChange(id)}
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border py-0.5 pr-3 pl-1 text-xs whitespace-nowrap transition-colors duration-100 pointer-coarse:min-h-11 ${current === id
        ? "border-secondary bg-secondary-container font-semibold text-on-secondary-container"
        : "border-outline-variant bg-surface-container-lowest text-on-surface-variant hover:border-outline hover:text-on-surface"}`}>
      {face}{label}
    </button>
  );
  const symbol = (name: "group" | "person_add") => <span className="grid h-6 w-6 place-items-center rounded-full bg-surface-container text-on-surface-variant"><Icon name={name} size={14} /></span>;
  return (
    <div role="radiogroup" aria-label="Show tasks for" className="-mx-3 flex items-center gap-1.5 overflow-x-auto px-3 py-0.5 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0">
      {pill("", "Me", <Avatar name={me?.name ?? "Me"} />)}
      {pill("all", "Everyone", symbol("group"))}
      {pill("unassigned", "Unassigned", symbol("person_add"))}
      <span className="mx-0.5 h-5 w-px shrink-0 bg-outline-variant" aria-hidden="true" />
      {others.map((m) => pill(m.userId, short(m), <Avatar name={m.name} />, `${m.name}${m.placeholder ? " (no account)" : m.role === "guest" ? " (guest)" : ""}`))}
    </div>
  );
}
