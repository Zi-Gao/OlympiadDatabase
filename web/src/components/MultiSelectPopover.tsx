import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";
import { formatNumber } from "../lib/labels";

export interface OptionItem {
  value: string;
  label: string;
  count?: number;
}

interface Props {
  label: string;
  options: OptionItem[];
  selected: string[];
  onChange: (next: string[]) => void;
  searchable?: boolean;
  align?: "left" | "right";
}

export function MultiSelectPopover({
  label,
  options,
  selected,
  onChange,
  searchable = true,
  align = "left",
}: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options.slice(0, 80);
    return options
      .filter(
        (o) => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q)
      )
      .slice(0, 80);
  }, [options, query]);

  const toggle = (val: string) => {
    if (selected.includes(val)) {
      onChange(selected.filter((v) => v !== val));
    } else {
      onChange([...selected, val]);
    }
  };

  const summary =
    selected.length === 0
      ? label
      : selected.length === 1
        ? options.find((o) => o.value === selected[0])?.label || selected[0]
        : `${label} (${selected.length})`;

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={`inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors ${
          selected.length > 0
            ? "border-[#18181b] bg-[#18181b] text-[#fafafa] dark:border-[#388bfd]/50 dark:bg-[#2f81f7]/20 dark:text-[#79c0ff]"
            : "border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] text-[#3f3f46] dark:text-[#b1bac4] hover:border-[#a1a1aa] dark:hover:border-[#484f58] dark:hover:text-[#e6edf3]"
        }`}
      >
        <span className="max-w-[130px] truncate">{summary}</span>
        {selected.length > 0 ? (
          <X
            className="h-3 w-3 opacity-80 hover:opacity-100"
            onClick={(e) => {
              e.stopPropagation();
              onChange([]);
            }}
          />
        ) : (
          <ChevronDown className="h-3.5 w-3.5 opacity-60" />
        )}
      </button>

      {open && (
        <div
          className={`absolute top-[calc(100%+4px)] z-40 w-64 rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] p-1.5 shadow-lg dark:shadow-black/50 ${
            align === "right" ? "right-0" : "left-0"
          }`}
        >
          {searchable && (
            <div className="relative mb-1.5">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#71717a] dark:text-[#8b949e]" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`筛选${label}…`}
                autoFocus
                className="h-7 w-full rounded border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] pl-7 pr-2 text-xs text-[#09090b] dark:text-[#e6edf3] placeholder:text-[#a1a1aa] dark:placeholder:text-[#6e7681] focus:border-[#18181b] dark:focus:border-[#58a6ff] focus:outline-none"
              />
            </div>
          )}

          <div className="max-h-60 overflow-y-auto space-y-0.5">
            {filtered.length === 0 ? (
              <div className="px-2 py-4 text-center text-xs text-[#71717a] dark:text-[#8b949e]">无匹配项</div>
            ) : (
              filtered.map((opt) => {
                const checked = selected.includes(opt.value);
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => toggle(opt.value)}
                    className={`flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-xs transition-colors ${
                      checked
                        ? "bg-[#f4f4f5] dark:bg-[#212833] text-[#09090b] dark:text-[#e6edf3] font-medium"
                        : "text-[#3f3f46] dark:text-[#b1bac4] hover:bg-[#fafafa] dark:hover:bg-[#1c2330]"
                    }`}
                  >
                    <span className="flex items-center gap-2 truncate pr-2">
                      <span
                        className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${
                          checked
                            ? "border-[#18181b] bg-[#18181b] text-white dark:border-[#58a6ff] dark:bg-[#2f81f7] dark:text-white"
                            : "border-[#d4d4d8] dark:border-[#3b4454]"
                        }`}
                      >
                        {checked && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                      </span>
                      <span className="truncate">{opt.label}</span>
                    </span>
                    {opt.count !== undefined && (
                      <span className="shrink-0 font-mono text-[11px] text-[#71717a] dark:text-[#8b949e] tabular-nums">
                        {formatNumber(opt.count)}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>

          {selected.length > 0 && (
            <div className="mt-1.5 flex items-center justify-between border-t border-[#e4e4e7] dark:border-[#2a323f] pt-1.5 px-1">
              <span className="text-[11px] text-[#71717a] dark:text-[#8b949e]">已选 {selected.length} 项</span>
              <button
                type="button"
                onClick={() => onChange([])}
                className="text-[11px] font-medium text-[#09090b] dark:text-[#79c0ff] hover:underline"
              >
                清空
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
