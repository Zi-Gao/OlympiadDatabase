import { useEffect, useMemo, useRef, useState } from "react";
import { Building2, X } from "lucide-react";
import type { SchoolTuple } from "../types/data";
import { formatNumber } from "../lib/labels";

interface Props {
  value: string;
  exact: boolean;
  schools: SchoolTuple[];
  onChange: (value: string, exact: boolean) => void;
  onSubmit?: () => void;
}

export function SchoolCombobox({ value, exact, schools, onChange, onSubmit }: Props) {
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);

  const suggestions = useMemo(() => {
    const q = value.trim().toLowerCase();
    if (!q) return schools.slice(0, 10);
    const prefixMatches: SchoolTuple[] = [];
    const containsMatches: SchoolTuple[] = [];
    for (let i = 0; i < schools.length; i++) {
      const item = schools[i];
      const lower = item[0].toLowerCase();
      if (lower.startsWith(q)) {
        prefixMatches.push(item);
        if (prefixMatches.length >= 12) break;
      } else if (lower.includes(q)) {
        if (containsMatches.length < 12) containsMatches.push(item);
      }
    }
    return [...prefixMatches, ...containsMatches].slice(0, 12);
  }, [value, schools]);

  useEffect(() => {
    setActiveIdx(0);
  }, [value]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  return (
    <div ref={containerRef} className="relative flex-1 min-w-[200px]">
      <div className="relative flex items-center">
        <Building2 className="pointer-events-none absolute left-3 h-4 w-4 text-[#71717a]" />
        <input
          type="text"
          value={value}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            onChange(e.target.value, false);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (!open) {
              if (e.key === "Enter" && onSubmit) onSubmit();
              return;
            }
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActiveIdx((i) => Math.min(i + 1, Math.max(0, suggestions.length - 1)));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActiveIdx((i) => Math.max(i - 1, 0));
            } else if (e.key === "Escape") {
              setOpen(false);
            } else if (e.key === "Enter") {
              if (suggestions[activeIdx] && value.trim() !== suggestions[activeIdx][0]) {
                e.preventDefault();
                onChange(suggestions[activeIdx][0], true);
                setOpen(false);
              } else {
                setOpen(false);
                if (onSubmit) onSubmit();
              }
            }
          }}
          placeholder="学校（38,880 所自动补全或模糊关键词）"
          className="h-10 w-full rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#0d1117] pl-9 pr-16 text-sm text-[#09090b] dark:text-[#e6edf3] placeholder:text-[#a1a1aa] dark:placeholder:text-[#6e7681] focus:border-[#18181b] dark:focus:border-[#58a6ff] focus:outline-none transition-colors"
        />
        <div className="absolute right-2 flex items-center gap-1">
          {value && (
            <>
              <button
                type="button"
                onClick={() => onChange(value, !exact)}
                title={exact ? "当前：精确匹配校名，点击切为模糊包含" : "当前：模糊包含，点击切为精确匹配"}
                className={`rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                  exact
                    ? "bg-[#18181b] text-white dark:bg-[#2f81f7]/25 dark:text-[#79c0ff]"
                    : "bg-[#f4f4f5] text-[#52525b] dark:bg-[#212833] dark:text-[#8b949e]"
                }`}
              >
                {exact ? "精确" : "包含"}
              </button>
              <button
                type="button"
                onClick={() => {
                  onChange("", false);
                  setOpen(false);
                }}
                className="rounded p-0.5 text-[#71717a] dark:text-[#8b949e] hover:bg-[#f4f4f5] dark:hover:bg-[#212833] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
                aria-label="清空学校"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {open && suggestions.length > 0 && (
        <div className="absolute left-0 right-0 top-[calc(100%+4px)] z-40 max-h-72 overflow-y-auto rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] p-1 shadow-lg dark:shadow-black/50">
          <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-[#71717a] dark:text-[#8b949e]">
            {value.trim() ? "匹配学校（Enter 精确选中）" : "记录数最多学校"}
          </div>
          {suggestions.map((item, idx) => (
            <button
              key={item[0]}
              type="button"
              onMouseEnter={() => setActiveIdx(idx)}
              onMouseDown={(e) => {
                e.preventDefault();
                onChange(item[0], true);
                setOpen(false);
              }}
              className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${
                idx === activeIdx
                  ? "bg-[#f4f4f5] dark:bg-[#212833] text-[#09090b] dark:text-[#e6edf3]"
                  : "text-[#3f3f46] dark:text-[#b1bac4]"
              }`}
            >
              <span className="truncate pr-2 font-medium">{item[0]}</span>
              <span className="flex shrink-0 items-center gap-2 text-[11px] text-[#71717a] dark:text-[#8b949e] tabular-nums">
                {item[2] && <span>{item[2]}</span>}
                <span className="font-mono">{formatNumber(item[1])}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
