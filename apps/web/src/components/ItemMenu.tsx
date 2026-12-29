import { useEffect, useRef, useState } from "react";
import { Icon } from "./shared";

/** A small "..." menu for a sidebar item. Closes on Escape, on an outside click, and after choosing something. */
export default function ItemMenu({ label, onRename, onMove, more = [], onArchive }: { label: string; onRename?: () => void; onMove?: () => void; more?: { label: string; onClick: () => void }[]; onArchive?: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc, true);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc, true); };
  }, [open]);

  if (!onRename && !onMove && !onArchive) return null;
  const pick = (fn?: () => void) => () => { setOpen(false); fn?.(); };
  return (
    <div ref={box} className={`relative shrink-0 ${open ? "block" : "hidden group-hover:block group-focus-within:block pointer-coarse:block"}`}>
      <button type="button" aria-label={`Options for ${label}`} aria-haspopup="menu" aria-expanded={open}
        className="grid h-6 w-6 place-items-center rounded text-slate-500 hover:bg-surface-container-high hover:text-on-surface pointer-coarse:h-10 pointer-coarse:w-10"
        onClick={() => setOpen((o) => !o)}><Icon name="more_horiz" /></button>
      {open && (
        <div role="menu" aria-label={`Options for ${label}`} className="absolute right-0 z-40 mt-1 w-40 overflow-hidden card py-1 text-sm shadow-lg">
          {onRename && <button role="menuitem" className="block w-full px-3 py-1.5 text-left hover:bg-surface-container pointer-coarse:py-3" onClick={pick(onRename)}>Rename</button>}
          {onMove && <button role="menuitem" className="block w-full px-3 py-1.5 text-left hover:bg-surface-container pointer-coarse:py-3" onClick={pick(onMove)}>Move to space…</button>}
          {more.map((m) => <button key={m.label} role="menuitem" className="block w-full px-3 py-1.5 text-left hover:bg-surface-container pointer-coarse:py-3" onClick={pick(m.onClick)}>{m.label}</button>)}
          {onArchive && <button role="menuitem" className="block w-full px-3 py-1.5 text-left text-error hover:bg-error-container pointer-coarse:py-3" onClick={pick(onArchive)}>Archive</button>}
        </div>
      )}
    </div>
  );
}
