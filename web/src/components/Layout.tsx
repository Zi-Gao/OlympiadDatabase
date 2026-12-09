import { useEffect, useRef, useState, type ReactNode } from "react";
import { BarChart3, ChevronDown, FileText, Moon, Search, Sun, Terminal, Trophy, X } from "lucide-react";
import type { EngineStatus, ManifestData, NavTab } from "../types/data";
import { formatDuration, formatNumber } from "../lib/labels";
import { BrandIcon } from "./BrandIcon";
import { EngineLoadingPanel } from "./EngineLoadingPanel";

interface Props {
  activeTab: NavTab;
  onTabChange: (tab: NavTab) => void;
  engineStatus: EngineStatus;
  onRetryBoot?: () => void;
  manifest: ManifestData | null;
  dark: boolean;
  onToggleDark: () => void;
  children: ReactNode;
}

function getHeaderStatusText(status: EngineStatus): string {
  if (status.phase === "ready") {
    return status.bootElapsedMs !== null
      ? `列存就绪 · ${formatDuration(status.bootElapsedMs)}`
      : "列存就绪";
  }
  if (status.phase === "error") return "引擎异常";
  if (status.phase === "loading_meta") return "元数据…";
  if (status.phase === "creating_views") return "建视图…";
  if (status.phase === "loading_data") {
    return `分区 ${status.loadedFiles}/${status.totalFiles}`;
  }
  if (status.phase === "booting") {
    const active = status.steps.find((s) => s.status === "active");
    if (active?.id === "worker") return "Worker…";
    if (active?.id === "wasm") {
      if (active.bytesTotal && active.bytesTotal > 0 && active.bytesLoaded !== undefined) {
        const pct = Math.min(100, Math.round((active.bytesLoaded / active.bytesTotal) * 100));
        return pct >= 100 ? "编译 WASM…" : `WASM ${pct}%`;
      }
      return "WASM…";
    }
    if (active?.id === "connect") return "连接中…";
    if (active?.id === "cache") return "缓存…";
    return "启动中…";
  }
  return "等待中…";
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
  onRetryBoot,
  manifest,
  dark,
  onToggleDark,
  children,
}: Props) {
  const [diagOpen, setDiagOpen] = useState(false);
  const diagRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!diagOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (diagRef.current && !diagRef.current.contains(e.target as Node)) {
        setDiagOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDiagOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [diagOpen]);
  return (
    <div className="min-h-screen flex flex-col bg-[#fafafa] dark:bg-[#0d1117] text-[#09090b] dark:text-[#e6edf3]">
      <header className="sticky top-0 z-30 w-full border-b border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa]/88 dark:bg-[#0d1117]/90 backdrop-blur-md">
        <div className="mx-auto flex h-13 w-full max-w-[1440px] items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex items-center gap-6 min-w-0">
            <button
              type="button"
              onClick={() => onTabChange("search")}
              className="flex items-center gap-2 text-left shrink-0"
            >
              <BrandIcon className="h-6 w-6 shrink-0" />
              <span className="text-sm font-semibold tracking-tight">OlympiadDB</span>
              {manifest && (
                <span className="hidden lg:inline-block font-mono text-[11px] text-[#71717a] dark:text-[#8b949e] tabular-nums">
                  {manifest.totals.minYear}–{manifest.totals.maxYear} ·{" "}
                  {formatNumber(manifest.totals.records)}
                </span>
              )}
            </button>

            <nav className="flex items-center gap-1 overflow-x-auto" aria-label="主导航">
              {TABS.map((t) => {
                const Icon = t.icon;
                const active = activeTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onTabChange(t.id)}
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      active
                        ? "bg-[#18181b] text-[#fafafa] dark:bg-[#2f81f7]/20 dark:text-[#79c0ff] dark:ring-1 dark:ring-inset dark:ring-[#388bfd]/40"
                        : "text-[#52525b] dark:text-[#8b949e] hover:bg-[#f4f4f5] dark:hover:bg-[#1c2330] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {/* Clickable Engine Status + Diagnostics Popover */}
            <div ref={diagRef} className="relative">
              <button
                type="button"
                onClick={() => setDiagOpen((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
                  engineStatus.phase === "error"
                    ? "border-red-300 dark:border-red-500/40 bg-red-50/70 dark:bg-red-950/35 text-red-700 dark:text-red-300"
                    : diagOpen
                      ? "border-[#18181b] dark:border-[#58a6ff] bg-white dark:bg-[#161b22] text-[#09090b] dark:text-[#e6edf3]"
                      : "border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] text-[#52525b] dark:text-[#b1bac4] hover:border-[#a1a1aa] dark:hover:border-[#484f58] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
                }`}
                title="点击查看引擎加载详情与诊断日志"
                aria-expanded={diagOpen}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    engineStatus.phase === "ready"
                      ? "bg-emerald-600 dark:bg-emerald-400"
                      : engineStatus.phase === "error"
                        ? "bg-red-500"
                        : "bg-[#18181b] dark:bg-[#58a6ff] animate-pulse"
                  }`}
                />
                <span className="font-mono tabular-nums">
                  {getHeaderStatusText(engineStatus)}
                </span>
                <ChevronDown
                  className={`h-3 w-3 opacity-60 transition-transform ${
                    diagOpen ? "rotate-180" : ""
                  }`}
                />
              </button>

              {diagOpen && (
                <div className="absolute right-0 top-full mt-2 z-50 w-[min(460px,calc(100vw-2rem))] max-h-[80vh] overflow-y-auto rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] p-4 shadow-xl dark:shadow-black/50">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-[11px] font-medium uppercase tracking-wider text-[#71717a] dark:text-[#8b949e]">
                      引擎加载诊断
                    </span>
                    <button
                      type="button"
                      onClick={() => setDiagOpen(false)}
                      className="rounded p-0.5 text-[#71717a] dark:text-[#8b949e] hover:bg-[#f4f4f5] dark:hover:bg-[#212833] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
                      aria-label="关闭诊断面板"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <EngineLoadingPanel
                    engineStatus={engineStatus}
                    onRetry={onRetryBoot}
                    variant="popover"
                  />
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={onToggleDark}
              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] text-[#52525b] dark:text-[#b1bac4] hover:border-[#a1a1aa] dark:hover:border-[#484f58] hover:text-[#09090b] dark:hover:text-[#e6edf3] transition-colors"
              aria-label="切换深浅色主题"
              title={dark ? "切换浅色模式" : "切换深色模式"}
            >
              {dark ? <Sun className="h-3.5 w-3.5 text-amber-300" /> : <Moon className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-5 sm:px-6">{children}</main>

      <footer className="w-full border-t border-[#e4e4e7] dark:border-[#2a323f] py-4 text-[11px] text-[#71717a] dark:text-[#8b949e]">
        <div className="mx-auto flex w-full max-w-[1440px] flex-wrap items-center justify-between gap-2 px-4 sm:px-6">
          <span>OlympiadDatabase · 中国五大学科竞赛公开记录检索平台（纯浏览器列存引擎）</span>
          {manifest && (
            <span className="font-mono tabular-nums">
              版本 {manifest.version}
              {manifest.gitCommit ? ` (${manifest.gitCommit})` : ""} ·{" "}
              {formatNumber(manifest.totals.records)} 条记录 ·{" "}
              {formatNumber(manifest.totals.notices)} 份公告
            </span>
          )}
        </div>
      </footer>
    </div>
  );
}
