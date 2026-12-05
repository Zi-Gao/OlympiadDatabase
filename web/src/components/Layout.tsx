import type { ReactNode } from "react";
import { BarChart3, Database, FileText, Moon, Search, Sun, Terminal, Trophy } from "lucide-react";
import type { EngineStatus, ManifestData, NavTab } from "../types/data";
import { formatNumber } from "../lib/labels";

interface Props {
  activeTab: NavTab;
  onTabChange: (tab: NavTab) => void;
  engineStatus: EngineStatus;
  manifest: ManifestData | null;
  dark: boolean;
  onToggleDark: () => void;
  children: ReactNode;
}

const TABS: { id: NavTab; label: string; icon: typeof Search }[] = [
  { id: "search", label: "检索", icon: Search },
  { id: "rankings", label: "排行榜", icon: Trophy },
  { id: "notices", label: "公告", icon: FileText },
  { id: "sql", label: "SQL 控制台", icon: Terminal },
  { id: "stats", label: "统计与覆盖", icon: BarChart3 },
];

export function Layout({
  activeTab,
  onTabChange,
  engineStatus,
  manifest,
  dark,
  onToggleDark,
  children,
}: Props) {
  return (
    <div className="min-h-screen flex flex-col bg-[#fafafa] dark:bg-[#09090b] text-[#09090b] dark:text-[#fafafa]">
      <header className="sticky top-0 z-30 border-b border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa]/85 dark:bg-[#09090b]/85 backdrop-blur-md">
        <div className="mx-auto flex h-13 max-w-[1440px] items-center justify-between px-4 sm:px-6">
          <div className="flex items-center gap-6">
            <button
              type="button"
              onClick={() => onTabChange("search")}
              className="flex items-center gap-2 text-left"
            >
              <span className="flex h-6 w-6 items-center justify-center rounded-md bg-[#09090b] dark:bg-[#fafafa] text-[#fafafa] dark:text-[#09090b]">
                <Database className="h-3.5 w-3.5" />
              </span>
              <span className="text-sm font-semibold tracking-tight">OlympiadDB</span>
              {manifest && (
                <span className="hidden lg:inline-block font-mono text-[11px] text-[#71717a] tabular-nums">
                  {manifest.totals.minYear}–{manifest.totals.maxYear} ·{" "}
                  {formatNumber(manifest.totals.records)}
                </span>
              )}
            </button>

            <nav className="flex items-center gap-1" aria-label="主导航">
              {TABS.map((t) => {
                const Icon = t.icon;
                const active = activeTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onTabChange(t.id)}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      active
                        ? "bg-[#18181b] text-[#fafafa] dark:bg-[#fafafa] dark:text-[#09090b]"
                        : "text-[#52525b] dark:text-[#a1a1aa] hover:bg-[#f4f4f5] dark:hover:bg-[#18181b] hover:text-[#09090b] dark:hover:text-[#fafafa]"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-2.5">
            {/* Subtle Engine Status */}
            <div
              className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] px-2.5 py-1 text-[11px] text-[#52525b] dark:text-[#a1a1aa]"
              title={engineStatus.error || engineStatus.message}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  engineStatus.phase === "ready"
                    ? "bg-[#18181b] dark:bg-[#fafafa]"
                    : engineStatus.phase === "error"
                      ? "bg-[#71717a]"
                      : "bg-[#a1a1aa] animate-pulse"
                }`}
              />
              <span className="font-mono">
                {engineStatus.phase === "ready"
                  ? "DuckDB 就绪"
                  : engineStatus.phase === "loading_data"
                    ? `载入 ${engineStatus.loadedFiles}/${engineStatus.totalFiles}`
                    : engineStatus.phase === "error"
                      ? "引擎异常"
                      : "启动中…"}
              </span>
            </div>

            <button
              type="button"
              onClick={onToggleDark}
              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] text-[#52525b] dark:text-[#a1a1aa] hover:text-[#09090b] dark:hover:text-[#fafafa] transition-colors"
              aria-label="切换深浅色主题"
              title={dark ? "切换浅色模式" : "切换深色模式"}
            >
              {dark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-5 sm:px-6">{children}</main>

      <footer className="border-t border-[#e4e4e7] dark:border-[#27272a] py-4 text-[11px] text-[#71717a]">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2 px-4 sm:px-6">
          <span>OlympiadDatabase · 中国五大学科竞赛公开记录检索平台（纯浏览器 DuckDB-WASM）</span>
          {manifest && (
            <span className="font-mono tabular-nums">
              版本 {manifest.version} · {formatNumber(manifest.totals.records)} 条记录 ·{" "}
              {formatNumber(manifest.totals.notices)} 份公告
            </span>
          )}
        </div>
      </footer>
    </div>
  );
}
