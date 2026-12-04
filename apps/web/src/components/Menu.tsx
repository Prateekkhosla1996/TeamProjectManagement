import { useEffect, useRef, useState, type ReactNode } from "react";

export interface MenuItem {
  label: string;
  onClick: () => void;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  title?: string;
}

/** A button that opens a small menu. Closes on Escape, on an outside click, and after choosing something. */
export default function Menu({ label, button, items, className = "btn-ghost" }: { label: string; button: ReactNode; items: (MenuItem | false | null | undefined)[]; className?: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const shown = items.filter((i): i is MenuItem => !!i);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc, true);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc, true); };
  }, [open]);

  if (!shown.length) return null;
  return (
    <div ref={box} className="relative">
      <button type="button" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} className={className} onClick={() => setOpen((o) => !o)}>{button}</button>
      {open && (
        <div role="menu" aria-label={label} className="absolute right-0 z-40 mt-1 min-w-48 overflow-hidden rounded-panel border border-outline-variant bg-surface-container-lowest py-1 text-sm shadow-lg">
          {shown.map((i) => (
            <button key={i.label} role="menuitem" type="button" disabled={i.disabled} title={i.title}
              className={`flex w-full items-center gap-2 px-3 py-1.5 text-left transition-colors duration-100 disabled:opacity-50 pointer-coarse:py-3 ${i.danger ? "text-error hover:bg-error-container/60" : "text-on-surface hover:bg-surface-container-low"}`}
              onClick={() => { setOpen(false); i.onClick(); }}>
              {i.icon && <span className="text-on-surface-variant">{i.icon}</span>}{i.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
