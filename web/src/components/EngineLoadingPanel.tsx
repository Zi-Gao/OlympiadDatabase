import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Copy,
  HardDrive,
  Loader2,
  MinusCircle,
  RefreshCw,
} from "lucide-react";
import type { BootStep, EngineStatus, ParquetFileProgress } from "../types/data";
import { formatBytes, formatDuration } from "../lib/labels";

interface Props {
  engineStatus: EngineStatus;
  onRetry?: () => void;
  variant?: "card" | "popover";
}

const STALL_WARN_MS = 6000;

function StepIcon({ status }: { status: BootStep["status"] }) {
  switch (status) {
    case "done":
      return (
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#18181b] dark:text-emerald-400" />
      );
    case "active":
      return (
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#18181b] dark:text-[#58a6ff]" />
      );
    case "error":
      return (
        <AlertCircle className="h-3.5 w-3.5 shrink-0 text-red-600 dark:text-red-400" />
      );
    case "skipped":
      return (
        <MinusCircle className="h-3.5 w-3.5 shrink-0 text-[#a1a1aa] dark:text-[#52525b]" />
      );
    default:
      return (
        <Circle className="h-3.5 w-3.5 shrink-0 text-[#d4d4d8] dark:text-[#3f3f46]" />
      );
  }
}

function FileStatusBadge({ file }: { file: ParquetFileProgress }) {
  if (file.status === "done") {
    return (
      <span className="inline-flex items-center gap-0.5 rounded bg-[#f4f4f5] dark:bg-[#212833] px-1.5 py-0.5 font-mono text-[10px] text-[#3f3f46] dark:text-[#b1bac4]">
        {file.fromCache && <HardDrive className="h-2.5 w-2.5" />}
        {file.fromCache ? "缓存" : "完成"}
      </span>
    );
  }
  if (file.status === "downloading") {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-[#18181b] dark:bg-[#2f81f7]/25 px-1.5 py-0.5 font-mono text-[10px] text-[#fafafa] dark:text-[#79c0ff]">
        下载中
      </span>
    );
  }
  if (file.status === "registering") {
    return (
      <span className="inline-flex items-center gap-1 rounded border border-[#18181b] dark:border-[#58a6ff] px-1.5 py-0.5 font-mono text-[10px] text-[#18181b] dark:text-[#79c0ff]">
        注册中
      </span>
    );
  }
  if (file.status === "error") {
    return (
      <span className="inline-flex items-center rounded bg-red-100 dark:bg-red-950/60 px-1.5 py-0.5 font-mono text-[10px] text-red-700 dark:text-red-300">
        失败
      </span>
    );
  }
  return (
    <span className="font-mono text-[10px] text-[#a1a1aa] dark:text-[#52525b]">
      等待
    </span>
  );
}

export function EngineLoadingPanel({
  engineStatus,
  onRetry,
  variant = "card",
}: Props) {
  const isRunning =
    engineStatus.phase !== "ready" &&
    engineStatus.phase !== "error" &&
    engineStatus.phase !== "idle";

  const [now, setNow] = useState<number>(() => performance.now());
  const [showLogs, setShowLogs] = useState<boolean>(false);
  const [showFiles, setShowFiles] = useState<boolean>(true);
  const [copied, setCopied] = useState<boolean>(false);

  // Live clock while booting so the user can immediately see which step's timer is climbing
  useEffect(() => {
    if (!isRunning) {
      setNow(performance.now());
      return;
    }
    const id = window.setInterval(() => setNow(performance.now()), 120);
    return () => window.clearInterval(id);
  }, [isRunning]);

  const totalElapsedMs = useMemo(() => {
    if (engineStatus.bootElapsedMs !== null) return engineStatus.bootElapsedMs;
    if (engineStatus.bootStartedAt !== null) {
      return Math.max(0, Math.round(now - engineStatus.bootStartedAt));
    }
    return 0;
  }, [engineStatus.bootElapsedMs, engineStatus.bootStartedAt, now]);

  const activeStep = useMemo(() => {
    const actives = engineStatus.steps.filter((s) => s.status === "active");
    if (actives.length === 0) return null;
    return actives.reduce((oldest, cur) =>
      (cur.startedAt ?? Infinity) < (oldest.startedAt ?? Infinity) ? cur : oldest
    );
  }, [engineStatus.steps]);

  const activeStepElapsedMs = useMemo(() => {
    if (!activeStep?.startedAt) return 0;
    return Math.max(0, Math.round(now - activeStep.startedAt));
  }, [activeStep, now]);

  const isStalled = isRunning && activeStep !== null && activeStepElapsedMs >= STALL_WARN_MS;

  // Auto-open logs on error
  useEffect(() => {
    if (engineStatus.phase === "error") {
      setShowLogs(true);
    }
  }, [engineStatus.phase]);

  const parquetStep = engineStatus.steps.find((s) => s.id === "parquet");
  const hasParquetActivity =
    parquetStep && parquetStep.status !== "pending";

  const handleCopyDiagnostics = () => {
    const lines = [
      `OlympiadDB Engine Diagnostics`,
      `Phase: ${engineStatus.phase} (${engineStatus.overallPercent}%)`,
      `Elapsed: ${formatDuration(totalElapsedMs)}`,
      engineStatus.bundleName ? `Bundle: ${engineStatus.bundleName}` : null,
      engineStatus.bundleHost ? `WASM Host: ${engineStatus.bundleHost}` : null,
      engineStatus.error ? `Error: ${engineStatus.error}` : null,
      ``,
      `Steps:`,
      ...engineStatus.steps.map((s) => {
        const dur =
          s.elapsedMs !== undefined
            ? formatDuration(s.elapsedMs)
            : s.status === "active" && s.startedAt
              ? `${formatDuration(now - s.startedAt)} (running)`
              : "-";
        return `  [${s.status}] ${s.label} | ${dur}${s.detail ? ` | ${s.detail}` : ""}${s.error ? ` | ERR: ${s.error}` : ""}`;
      }),
      ``,
      `Data Partitions:`,
      ...engineStatus.files.map(
        (f) =>
          `  [${f.status}${f.fromCache ? "/cache" : ""}] ${f.fileName} | ${formatBytes(f.bytesLoaded)}/${formatBytes(f.bytesTotal)}${f.elapsedMs ? ` | ${formatDuration(f.elapsedMs)}` : ""}${f.error ? ` | ERR: ${f.error}` : ""}`
      ),
      ``,
      `Logs:`,
      ...engineStatus.logs.map(
        (l) => `  [+${(l.atMs / 1000).toFixed(2)}s] (${l.level}) ${l.text}`
      ),
    ].filter((x): x is string => x !== null);

    navigator.clipboard?.writeText(lines.join("\n")).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    });
  };

  const isPopover = variant === "popover";

  return (
    <div
      className={
        isPopover
          ? "space-y-3 text-left"
          : "rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] p-5 sm:p-6 space-y-4 text-left"
      }
    >
      {/* Header summary */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center gap-2">
            {engineStatus.phase === "ready" ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-[#18181b] dark:text-[#e6edf3]" />
            ) : engineStatus.phase === "error" ? (
              <AlertCircle className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
            ) : (
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#18181b] dark:text-[#e6edf3]" />
            )}
            <h3 className="text-xs sm:text-sm font-semibold text-[#09090b] dark:text-[#e6edf3] truncate">
              {engineStatus.message}
            </h3>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 pl-6 font-mono text-[11px] text-[#71717a] tabular-nums">
            <span>总耗时 {formatDuration(totalElapsedMs)}</span>
            <span>进度 {engineStatus.overallPercent}%</span>
            {engineStatus.bundleName && <span>运行时 {engineStatus.bundleName}</span>}
            {engineStatus.bundleHost && <span>来源 {engineStatus.bundleHost}</span>}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleCopyDiagnostics}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#1c2330] px-2 text-[11px] font-medium text-[#52525b] dark:text-[#8b949e] hover:border-[#18181b] dark:hover:border-[#58a6ff] hover:text-[#09090b] dark:hover:text-[#e6edf3] transition-colors"
            title="复制加载诊断报告"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3" />
                <span>已复制</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" />
                <span>复制诊断</span>
              </>
            )}
          </button>
          {onRetry && (engineStatus.phase === "error" || isStalled) && (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex h-7 items-center gap-1 rounded-md bg-[#18181b] dark:bg-[#2f81f7] px-2.5 text-[11px] font-medium text-[#fafafa] dark:text-white hover:opacity-90 transition-opacity"
            >
              <RefreshCw className="h-3 w-3" />
              <span>重试</span>
            </button>
          )}
        </div>
      </div>

      {/* Overall progress bar */}
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#f4f4f5] dark:bg-[#212833]">
        <div
          className={`h-full transition-all duration-200 ${
            engineStatus.phase === "error"
              ? "bg-red-500 dark:bg-red-400"
              : "bg-[#18181b] dark:bg-[#58a6ff]"
          }`}
          style={{ width: `${Math.max(3, engineStatus.overallPercent)}%` }}
        />
      </div>

      {/* Stall / Slow warning */}
      {isStalled && activeStep && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-300/80 dark:border-amber-700/60 bg-amber-50/70 dark:bg-amber-950/30 px-3 py-2 text-[11px] text-amber-900 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <div className="space-y-0.5 leading-relaxed">
            <div>
              当前停留在「<strong>{activeStep.label}</strong>」已等待{" "}
              <span className="font-mono font-semibold tabular-nums">
                {formatDuration(activeStepElapsedMs)}
              </span>
              。
            </div>
            {activeStep.host && (
              <div className="text-amber-800/90 dark:text-amber-300/90">
                正在等待 <code className="font-mono font-medium">{activeStep.host}</code>{" "}
                响应；若长时间无字节增长，可能是网络或 CDN 访问受限，可检查网络后点击右上角「重试」。
              </div>
            )}
          </div>
        </div>
      )}

      {/* Error banner */}
      {engineStatus.phase === "error" && engineStatus.error && (
        <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 px-3 py-2 font-mono text-[11px] text-red-800 dark:text-red-200 break-all">
          错误详情：{engineStatus.error}
        </div>
      )}

      {/* Step-by-step pipeline */}
      <div className="rounded-lg border border-[#f4f4f5] dark:border-[#1f2630] bg-[#fafafa]/70 dark:bg-[#0d1117]/50 divide-y divide-[#f4f4f5] dark:divide-[#1f2630]">
        {engineStatus.steps.map((step, idx) => {
          const stepElapsed =
            step.elapsedMs !== undefined
              ? formatDuration(step.elapsedMs)
              : step.status === "active" && step.startedAt
                ? formatDuration(now - step.startedAt)
                : "—";

          const stepPct =
            step.status === "active" &&
            step.bytesTotal &&
            step.bytesTotal > 0 &&
            step.bytesLoaded !== undefined
              ? Math.min(100, Math.round((step.bytesLoaded / step.bytesTotal) * 100))
              : null;

          return (
            <div
              key={step.id}
              className={`px-3 py-2 transition-colors ${
                step.status === "active"
                  ? "bg-white dark:bg-[#1c2330]/90"
                  : ""
              }`}
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <StepIcon status={step.status} />
                  <span className="font-mono text-[10px] text-[#a1a1aa] tabular-nums w-3.5 shrink-0">
                    {idx + 1}.
                  </span>
                  <span
                    className={`truncate ${
                      step.status === "active"
                        ? "font-medium text-[#09090b] dark:text-[#e6edf3]"
                        : step.status === "done"
                          ? "text-[#3f3f46] dark:text-[#b1bac4]"
                          : step.status === "error"
                            ? "font-medium text-red-700 dark:text-red-300"
                            : "text-[#a1a1aa] dark:text-[#52525b]"
                    }`}
                  >
                    {step.label}
                  </span>
                </div>

                <span
                  className={`shrink-0 font-mono text-[11px] tabular-nums ${
                    step.status === "active"
                      ? "font-medium text-[#09090b] dark:text-[#e6edf3]"
                      : step.status === "error"
                        ? "text-red-600 dark:text-red-400"
                        : "text-[#71717a]"
                  }`}
                >
                  {stepElapsed}
                </span>
              </div>

              {(step.detail || step.error) && (
                <div className="mt-1 pl-7 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-[#71717a] dark:text-[#8b949e]">
                  <span className="truncate" title={step.error || step.detail}>
                    {step.error ? `失败: ${step.error}` : step.detail}
                  </span>
                </div>
              )}

              {stepPct !== null && step.id !== "parquet" && (
                <div className="mt-1.5 pl-7">
                  <div className="h-1 w-full overflow-hidden rounded-full bg-[#e4e4e7] dark:bg-[#212833]">
                    <div
                      className="h-full bg-[#18181b] dark:bg-[#2f81f7] transition-all duration-150"
                      style={{ width: `${Math.max(2, stepPct)}%` }}
                    />
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Per-file Parquet partition breakdown */}
      {hasParquetActivity && (
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => setShowFiles((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-[#52525b] dark:text-[#8b949e] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
          >
            {showFiles ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            <span>
              数据分区明细 ({engineStatus.loadedFiles}/{engineStatus.totalFiles})
            </span>
          </button>

          {showFiles && (
            <div
              className={`grid gap-2 ${
                isPopover ? "grid-cols-1" : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3"
              }`}
            >
              {engineStatus.files.map((file) => {
                const pct =
                  file.status === "done"
                    ? 100
                    : file.bytesTotal > 0
                      ? Math.min(99, Math.round((file.bytesLoaded / file.bytesTotal) * 100))
                      : file.status === "downloading"
                        ? 15
                        : 0;

                const fileElapsed =
                  file.elapsedMs !== undefined
                    ? formatDuration(file.elapsedMs)
                    : file.startedAt &&
                        (file.status === "downloading" || file.status === "registering")
                      ? formatDuration(now - file.startedAt)
                      : null;

                return (
                  <div
                    key={file.fileName}
                    className={`rounded-lg border px-2.5 py-2 space-y-1.5 ${
                      file.status === "error"
                        ? "border-red-300 dark:border-red-800 bg-red-50/40 dark:bg-red-950/20"
                        : file.status === "downloading" || file.status === "registering"
                          ? "border-[#18181b]/40 dark:border-[#fafafa]/40 bg-white dark:bg-[#1c2330]"
                          : "border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa]/60 dark:bg-[#0d1117]/40"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="text-xs font-medium text-[#09090b] dark:text-[#e6edf3]">
                          {file.label}
                        </span>
                        <span className="ml-1.5 font-mono text-[10px] text-[#71717a] truncate">
                          {file.fileName}
                        </span>
                      </div>
                      <FileStatusBadge file={file} />
                    </div>

                    <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-[#71717a] tabular-nums">
                      <span>
                        {file.bytesTotal > 0
                          ? file.status === "done"
                            ? formatBytes(file.bytesLoaded)
                            : `${formatBytes(file.bytesLoaded)} / ${formatBytes(file.bytesTotal)}`
                          : file.bytesLoaded > 0
                            ? formatBytes(file.bytesLoaded)
                            : "—"}
                      </span>
                      {fileElapsed && <span>{fileElapsed}</span>}
                    </div>

                    <div className="h-1 w-full overflow-hidden rounded-full bg-[#e4e4e7] dark:bg-[#212833]">
                      <div
                        className={`h-full transition-all duration-150 ${
                          file.status === "error"
                            ? "bg-red-500"
                            : "bg-[#18181b] dark:bg-[#2f81f7]"
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Collapsible event log */}
      {engineStatus.logs.length > 0 && (
        <div className="space-y-1.5">
          <button
            type="button"
            onClick={() => setShowLogs((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-[#52525b] dark:text-[#8b949e] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
          >
            {showLogs ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            <span>详细启动日志 ({engineStatus.logs.length})</span>
          </button>

          {showLogs && (
            <div className="max-h-40 overflow-y-auto rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] p-2.5 font-mono text-[11px] leading-relaxed space-y-0.5">
              {engineStatus.logs.map((entry, i) => (
                <div
                  key={i}
                  className={`flex gap-2 ${
                    entry.level === "error"
                      ? "text-red-600 dark:text-red-400"
                      : entry.level === "warn"
                        ? "text-amber-700 dark:text-amber-300"
                        : "text-[#52525b] dark:text-[#8b949e]"
                  }`}
                >
                  <span className="shrink-0 text-[#a1a1aa] dark:text-[#52525b] tabular-nums">
                    +{(entry.atMs / 1000).toFixed(2)}s
                  </span>
                  <span className="break-all">{entry.text}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
