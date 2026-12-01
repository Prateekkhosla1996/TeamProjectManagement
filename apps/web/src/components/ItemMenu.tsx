import { useEffect, useRef, useState } from "react";

/** A small "..." menu for a sidebar item. Closes on Escape, on an outside click, and after choosing something. */
export default function ItemMenu({ label, onRename, onArchive }: { label: string; onRename?: () => void; onArchive?: () => void }) {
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

  if (!onRename && !onArchive) return null;
  const pick = (fn?: () => void) => () => { setOpen(false); fn?.(); };
  return (
    <div ref={box} className="relative">
      <button type="button" aria-label={`Options for ${label}`} aria-haspopup="menu" aria-expanded={open}
        className={`rounded px-1.5 text-slate-500 hover:bg-slate-200 focus:visible group-hover:visible pointer-coarse:visible pointer-coarse:px-3 pointer-coarse:py-1.5 ${open ? "visible" : "invisible"}`}
        onClick={() => setOpen((o) => !o)}>{"⋯"}</button>
      {open && (
        <div role="menu" aria-label={`Options for ${label}`} className="absolute right-0 z-40 mt-1 w-40 overflow-hidden rounded-md bg-white py-1 text-sm shadow-lg ring-1 ring-slate-200">
          {onRename && <button role="menuitem" className="block w-full px-3 py-1.5 text-left hover:bg-slate-100 pointer-coarse:py-3" onClick={pick(onRename)}>Rename</button>}
          {onArchive && <button role="menuitem" className="block w-full px-3 py-1.5 text-left text-red-700 hover:bg-red-50 pointer-coarse:py-3" onClick={pick(onArchive)}>Archive</button>}
        </div>
      )}
    </div>
  );
}
