import { Icon } from "./shared";
import type { IconName } from "../icons";

/** One big number. With onClick, the tasks behind it can be opened. */
export function Stat({ label, value, tone, note, onClick, icon }: { label: string; value: number | string; tone: string; note?: React.ReactNode; onClick?: () => void; icon: IconName }) {
  const body = (
    <>
      <span className="flex items-center gap-2.5">
        <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${tone}`}><Icon name={icon} size={19} /></span>
        <span className="text-[26px] leading-8 font-semibold tracking-tight text-on-surface tabular-nums">{value}</span>
        {onClick && <Icon name="arrow_forward" size={16} className="ml-auto text-on-surface-variant opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100 pointer-coarse:opacity-100" />}
      </span>
      <span className="mt-2 block text-sm font-medium text-on-surface">{label}</span>
      {note && <span className="mt-0.5 block text-xs text-on-surface-variant">{note}</span>}
    </>
  );
  return onClick
    ? <button onClick={onClick} className="group card flex flex-col items-stretch justify-start p-4 text-left transition-[box-shadow,border-color] duration-150 hover:border-outline hover:shadow-lift">{body}</button>
    : <div className="card p-4">{body}</div>;
}

/** A titled box on a dashboard. */
export const Card = ({ title, children, note, icon }: { title: string; children: React.ReactNode; note?: string; icon: IconName }) => (
  <section className="card p-4 sm:p-5">
    <h2 className="mb-4 flex items-center gap-2 text-title-md text-on-surface"><Icon name={icon} size={18} className="text-primary" />{title}</h2>
    {children}
    {note && <p className="mt-3 text-xs text-on-surface-variant">{note}</p>}
  </section>
);
