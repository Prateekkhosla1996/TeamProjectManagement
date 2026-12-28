import type { IconName } from "../icons";
import { Icon } from "./shared";

export type ViewName = "list" | "board" | "table" | "calendar" | "timeline";
export interface ViewTab<T extends string> { id: T; label: string; icon: IconName }

export const VIEWS: ViewTab<ViewName>[] = [
  { id: "list", label: "List", icon: "format_list_bulleted" },
  { id: "board", label: "Board", icon: "view_kanban" },
  { id: "table", label: "Table", icon: "table_chart" },
  { id: "calendar", label: "Calendar", icon: "calendar_today" },
  { id: "timeline", label: "Timeline", icon: "timeline" },
];

/** The row of tabs that switches how the same tasks are shown. */
export default function ViewTabs<T extends string>({ views, value, onChange }: { views: ViewTab<T>[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="-mx-1 max-w-full overflow-x-auto px-1">
      <div className="inline-flex items-center gap-0.5 rounded-full bg-surface-container p-0.5" role="tablist" aria-label="View">
        {views.map((v) => (
          <button key={v.id} role="tab" aria-selected={value === v.id} onClick={() => onChange(v.id)}
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition-colors duration-100 pointer-coarse:min-h-10 ${value === v.id ? "bg-surface-container-lowest font-semibold text-on-surface shadow-sm [&>svg]:text-primary" : "text-on-surface-variant hover:text-on-surface"}`}>
            <Icon name={v.icon} size={14} />{v.label}
          </button>
        ))}
      </div>
    </div>
  );
}
