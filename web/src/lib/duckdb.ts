import * as duckdb from "@duckdb/duckdb-wasm";
import ehWasmAsset from "@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?wasm-chunks";
import ehWorkerUrl from "@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url";
import mvpWasmAsset from "@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?wasm-chunks";
import mvpWorkerUrl from "@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url";

import type {
  BootLogEntry,
  BootStep,
  BootStepId,
  EngineStatus,
  ManifestData,
  ParquetFileProgress,
} from "../types/data";
import { formatBytes, formatDuration } from "./labels";

interface WasmAssetManifest {
  name: string;
  totalBytes: number;
  chunks: string[];
}

const LOCAL_BUNDLES: duckdb.DuckDBBundles = {
  mvp: { mainModule: mvpWasmAsset.chunks[0], mainWorker: mvpWorkerUrl },
  eh: { mainModule: ehWasmAsset.chunks[0], mainWorker: ehWorkerUrl },
};

const WASM_ASSETS_BY_MODULE = new Map<string, WasmAssetManifest>([
  [mvpWasmAsset.chunks[0], mvpWasmAsset],
  [ehWasmAsset.chunks[0], ehWasmAsset],
]);

const PARQUET_SPECS: readonly { fileName: string; label: string }[] = [
  { fileName: "notices.parquet", label: "公告表" },
  { fileName: "source_files.parquet", label: "来源文件" },
  { fileName: "notice_sources.parquet", label: "公告来源" },
  { fileName: "notice_issues.parquet", label: "数据问题" },
  { fileName: "records_math.parquet", label: "数学记录" },
  { fileName: "records_physics.parquet", label: "物理记录" },
  { fileName: "records_chemistry.parquet", label: "化学记录" },
  { fileName: "records_biology.parquet", label: "生物记录" },
  { fileName: "records_informatics.parquet", label: "信息记录" },
];

const CACHE_PREFIX = "olympiad-db-parquet-";
const WASM_CACHE_PREFIX = "olympiad-db-wasm-";
const WASM_CACHE_NAME = `${WASM_CACHE_PREFIX}${duckdb.PACKAGE_VERSION}`;

const STEP_WEIGHTS: Record<BootStepId, number> = {
  manifest: 5,
  select_bundle: 3,
  worker: 5,
  wasm: 37,
  connect: 3,
  cache: 2,
  parquet: 40,
  views: 5,
};

function createInitialSteps(): BootStep[] {
  return [
    { id: "manifest", label: "获取元数据清单 (manifest.json)", status: "pending" },
    { id: "select_bundle", label: "检测浏览器特性并选择 WASM 包", status: "pending" },
    { id: "worker", label: "启动同源 Web Worker", status: "pending" },
    { id: "wasm", label: "流式加载并编译 DuckDB-WASM 核心", status: "pending" },
    { id: "connect", label: "建立内存 SQL 连接", status: "pending" },
    { id: "cache", label: "检查本地 Cache Storage", status: "pending" },
    { id: "parquet", label: "并行载入并注册 Parquet 数据分区", status: "pending" },
    { id: "views", label: "构建 SQL 查询视图", status: "pending" },
  ];
}

function createInitialFiles(): ParquetFileProgress[] {
  return PARQUET_SPECS.map((spec) => ({
    fileName: spec.fileName,
    label: spec.label,
    status: "pending",
    fromCache: false,
    bytesLoaded: 0,
    bytesTotal: 0,
  }));
}

function getHostFromUrl(url: string): string {
  try {
    return new URL(url, window.location.href).host;
  } catch {
    return "";
  }
}

function getFileNameFromUrl(url: string): string {
  try {
    const pathname = new URL(url, window.location.href).pathname;
    const parts = pathname.split("/");
    return parts[parts.length - 1] || url;
  } catch {
    return url;
  }
}

function detectBundleName(mainModuleUrl: string): string {
  if (mainModuleUrl.includes("duckdb-coi")) return "coi (多线程)";
  if (mainModuleUrl.includes("duckdb-eh")) return "eh (标准 SIMD)";
  if (mainModuleUrl.includes("duckdb-mvp")) return "mvp (兼容)";
  return getFileNameFromUrl(mainModuleUrl);
}

async function readResponseWithProgress(
  resp: Response,
  fallbackTotal: number,
  onProgress: (loaded: number, total: number) => void
): Promise<Uint8Array> {
  const contentLength = Number(resp.headers.get("content-length") || 0);
  const total = contentLength > 0 ? contentLength : fallbackTotal;

  if (!resp.body) {
    const buf = new Uint8Array(await resp.arrayBuffer());
    onProgress(buf.byteLength, Math.max(total, buf.byteLength));
    return buf;
  }

  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  let lastEmit = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      const now = performance.now();
      if (now - lastEmit >= 80) {
        lastEmit = now;
        onProgress(loaded, Math.max(total, loaded));
      }
    }
  }

  const result = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  onProgress(loaded, Math.max(total, loaded));
  return result;
}

async function fetchWasmAssetWithProgress(
  asset: WasmAssetManifest,
  onProgress: (loaded: number, total: number) => void
): Promise<Uint8Array> {
  const chunkCount = asset.chunks.length;
  const loadedPerChunk = new Array<number>(chunkCount).fill(0);
  const totalPerChunk = new Array<number>(chunkCount).fill(0);
  let lastEmit = 0;

  const emitProgress = (force = false) => {
    const now = performance.now();
    if (!force && now - lastEmit < 80) return;
    lastEmit = now;
    const loaded = loadedPerChunk.reduce((sum, n) => sum + n, 0);
    const inferredTotal = totalPerChunk.reduce((sum, n) => sum + n, 0);
    const total = Math.max(asset.totalBytes, inferredTotal, loaded);
    onProgress(loaded, total);
  };

  const parts = await Promise.all(
    asset.chunks.map(async (chunkUrl, idx) => {
      const resp = await fetch(chunkUrl);
      if (!resp.ok) {
        throw new Error(
          `无法加载 DuckDB WASM 分片 ${idx + 1}/${chunkCount} (HTTP ${resp.status})`
        );
      }
      return readResponseWithProgress(resp, 0, (loaded, total) => {
        loadedPerChunk[idx] = loaded;
        totalPerChunk[idx] = total;
        emitProgress(false);
      });
    })
  );

  const totalBytes = parts.reduce((sum, part) => sum + part.byteLength, 0);
  if (asset.totalBytes > 0 && totalBytes !== asset.totalBytes) {
    throw new Error(
      `DuckDB WASM 校验失败：期望 ${asset.totalBytes} 字节，实际接收 ${totalBytes} 字节`
    );
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const part of parts) {
    combined.set(part, offset);
    offset += part.byteLength;
  }
  emitProgress(true);
  return combined;
}

function computeOverallPercent(
  steps: BootStep[],
  files: ParquetFileProgress[]
): number {
  let score = 0;
  for (const step of steps) {
    const w = STEP_WEIGHTS[step.id];
    if (step.status === "done" || step.status === "skipped") {
      score += w;
    } else if (step.status === "active") {
      if (step.id === "parquet") {
        const knownTotal = files.reduce((acc, f) => acc + f.bytesTotal, 0);
        const knownLoaded = files.reduce((acc, f) => acc + f.bytesLoaded, 0);
        const doneCount = files.filter((f) => f.status === "done").length;
        const ratio =
          knownTotal > 0
            ? Math.min(0.98, knownLoaded / knownTotal)
            : doneCount / Math.max(1, files.length);
        score += w * ratio;
      } else if (step.bytesTotal && step.bytesTotal > 0 && step.bytesLoaded !== undefined) {
        const ratio = Math.min(0.92, step.bytesLoaded / step.bytesTotal);
        score += w * ratio;
      } else {
        score += w * 0.25;
      }
    }
  }
  return Math.max(2, Math.min(100, Math.round(score)));
}

export interface SqlQueryResult {
  columns: string[];
  rows: Record<string, unknown>[];
  elapsedMs: number;
  rowCount: number;
}

type StatusListener = (status: EngineStatus) => void;

interface RuntimeHandle {
  db: duckdb.AsyncDuckDB;
  conn: duckdb.AsyncDuckDBConnection;
}

class DuckDBEngine {
  private conn: duckdb.AsyncDuckDBConnection | null = null;
  private db: duckdb.AsyncDuckDB | null = null;
  private worker: Worker | null = null;
  private runtimePromise: Promise<RuntimeHandle> | null = null;
  private initPromise: Promise<void> | null = null;
  private listeners = new Set<StatusListener>();
  private status: EngineStatus = this.makeFreshStatus();

  private makeFreshStatus(): EngineStatus {
    return {
      phase: "idle",
      message: "等待初始化",
      loadedFiles: 0,
      totalFiles: PARQUET_SPECS.length,
      fromCache: false,
      bootStartedAt: null,
      bootElapsedMs: null,
      activeStepId: null,
      steps: createInitialSteps(),
      files: createInitialFiles(),
      logs: [],
      overallPercent: 0,
    };
  }

  subscribe(listener: StatusListener): () => void {
    this.listeners.add(listener);
    listener(this.status);
    return () => this.listeners.delete(listener);
  }

  getStatus(): EngineStatus {
    return this.status;
  }

  private emit(patch: Partial<EngineStatus>): void {
    const nextSteps = patch.steps ?? this.status.steps;
    const nextFiles = patch.files ?? this.status.files;
    const nextPhase = patch.phase ?? this.status.phase;
    const overallPercent =
      nextPhase === "ready"
        ? 100
        : (patch.overallPercent ?? computeOverallPercent(nextSteps, nextFiles));

    this.status = {
      ...this.status,
      ...patch,
      steps: nextSteps,
      files: nextFiles,
      overallPercent,
    };
    for (const listener of this.listeners) {
      listener(this.status);
    }
  }

  private log(text: string, level: BootLogEntry["level"] = "info"): void {
    const start = this.status.bootStartedAt ?? performance.now();
    const entry: BootLogEntry = {
      atMs: Math.max(0, Math.round(performance.now() - start)),
      level,
      text,
    };
    const logs = [...this.status.logs, entry].slice(-80);
    this.status = { ...this.status, logs };
  }

  private updateStep(id: BootStepId, patch: Partial<BootStep>): BootStep[] {
    return this.status.steps.map((s) => (s.id === id ? { ...s, ...patch } : s));
  }

  private startStep(id: BootStepId, detail?: string, host?: string): void {
    const now = performance.now();
    const steps = this.updateStep(id, {
      status: "active",
      startedAt: now,
      endedAt: undefined,
      elapsedMs: undefined,
      error: undefined,
      detail,
      host,
    });
    this.emit({ steps, activeStepId: id });
  }

  private finishStep(
    id: BootStepId,
    detail?: string,
    status: "done" | "skipped" = "done"
  ): number {
    const now = performance.now();
    const prev = this.status.steps.find((s) => s.id === id);
    const elapsedMs = prev?.startedAt ? Math.max(1, Math.round(now - prev.startedAt)) : 0;
    const steps = this.updateStep(id, {
      status,
      endedAt: now,
      elapsedMs,
      detail: detail ?? prev?.detail,
    });
    this.emit({ steps });
    return elapsedMs;
  }

  private failStep(id: BootStepId, errorMsg: string): void {
    const now = performance.now();
    const prev = this.status.steps.find((s) => s.id === id);
    const elapsedMs = prev?.startedAt ? Math.max(1, Math.round(now - prev.startedAt)) : 0;
    const steps = this.updateStep(id, {
      status: "error",
      endedAt: now,
      elapsedMs,
      error: errorMsg,
    });
    this.log(`步骤「${prev?.label ?? id}」失败: ${errorMsg}`, "error");
    this.emit({
      phase: "error",
      message: `在「${prev?.label ?? id}」阶段失败`,
      error: errorMsg,
      steps,
      bootElapsedMs: this.status.bootStartedAt
        ? Math.round(now - this.status.bootStartedAt)
        : null,
    });
  }

  /** Called by App.tsx right before fetching manifest.json */
  beginManifestLoad(url: string): void {
    if (this.status.phase === "ready" && this.conn) return;
    const now = performance.now();
    const host = getHostFromUrl(url);
    const fresh = this.makeFreshStatus();
    fresh.bootStartedAt = now;
    fresh.phase = "loading_meta";
    fresh.message = "正在并行加载元数据与 DuckDB-WASM 运行时…";
    fresh.activeStepId = "manifest";
    fresh.steps = fresh.steps.map((s) =>
      s.id === "manifest"
        ? { ...s, status: "active", startedAt: now, detail: url, host }
        : s
    );
    fresh.logs = [{ atMs: 0, level: "info", text: `开始请求元数据: ${url}` }];
    this.status = fresh;
    this.emit({});
  }

  markManifestLoaded(manifest: ManifestData): void {
    const bytesByFile = new Map<string, number>();
    for (const subj of manifest.subjects) {
      bytesByFile.set(subj.parquetFile, subj.bytes);
    }
    const files = this.status.files.map((f) => ({
      ...f,
      bytesTotal: bytesByFile.get(f.fileName) ?? f.bytesTotal,
    }));
    const detail = `v${manifest.version} · ${manifest.totals.records.toLocaleString("zh-CN")} 条记录 · ${formatBytes(manifest.totals.parquetBytes)}`;
    const ms = this.finishStep("manifest", detail);
    this.log(`manifest.json 载入完成 (${formatDuration(ms)}) — ${detail}`);
    this.emit({ files });
  }

  markManifestError(err: unknown): void {
    const msg = err instanceof Error ? err.message : String(err);
    this.failStep("manifest", msg);
  }

  /** Reset engine state (e.g. when user clicks Retry on error or stall) */
  async reset(): Promise<void> {
    this.initPromise = null;
    this.runtimePromise = null;
    try {
      await this.conn?.close();
    } catch {
      // ignore
    }
    try {
      await this.db?.terminate();
    } catch {
      // ignore
    }
    try {
      this.worker?.terminate();
    } catch {
      // ignore
    }
    this.conn = null;
    this.db = null;
    this.worker = null;
    this.status = this.makeFreshStatus();
    this.emit({});
  }

  /**
   * Track A: Start DuckDB-WASM runtime immediately (can run in parallel with manifest.json & Parquet downloads).
   * Uses same-origin self-hosted Vite assets so browsers can use HTTP cache + V8 WASM Code Cache directly.
   */
  warmupRuntime(): Promise<RuntimeHandle> {
    if (this.db && this.conn) {
      return Promise.resolve({ db: this.db, conn: this.conn });
    }
    if (this.runtimePromise) return this.runtimePromise;

    this.runtimePromise = this._bootRuntime().catch((err) => {
      this.runtimePromise = null;
      throw err;
    });
    return this.runtimePromise;
  }

  private async _bootRuntime(): Promise<RuntimeHandle> {
    if (!this.status.bootStartedAt) {
      this.status = {
        ...this.makeFreshStatus(),
        bootStartedAt: performance.now(),
      };
    }

    // 1. Select self-hosted DuckDB WASM bundle
    if (this.status.phase === "idle" || this.status.phase === "loading_meta") {
      this.emit({
        phase: "booting",
        message: "正在检测浏览器 WASM 特性…",
        error: undefined,
      });
    }
    this.startStep("select_bundle", "检测 SIMD / Exception Handling 支持");
    const bundle = await duckdb.selectBundle(LOCAL_BUNDLES);
    if (!bundle.mainWorker) {
      throw new Error("未找到可用的 DuckDB Web Worker 入口");
    }
    const bundleName = detectBundleName(bundle.mainModule);
    const bundleHost = getHostFromUrl(bundle.mainModule);
    const selectMs = this.finishStep(
      "select_bundle",
      `${bundleName} · 同源 (${bundleHost})`
    );
    this.emit({ bundleName, bundleHost });
    this.log(
      `已选择同源 DuckDB 运行时: ${bundleName} (${formatDuration(selectMs)})`
    );
    this.log(`Worker URL: ${bundle.mainWorker}`);
    this.log(`WASM URL: ${bundle.mainModule}`);

    // Open versioned Cache Storage for WASM & Worker (persists 33MB WASM across reloads)
    let wasmCache: Cache | null = null;
    if (typeof caches !== "undefined") {
      try {
        wasmCache = await caches.open(WASM_CACHE_NAME);
        caches.keys().then((keys) => {
          for (const k of keys) {
            if (k.startsWith(WASM_CACHE_PREFIX) && k !== WASM_CACHE_NAME) {
              caches.delete(k).catch(() => {});
            }
          }
        });
      } catch {
        wasmCache = null;
      }
    }

    // 2. Load same-origin Web Worker (Cache Storage first, then network)
    const workerFileName = getFileNameFromUrl(bundle.mainWorker);
    this.startStep("worker", `${workerFileName} · 同源`, bundleHost);

    let workerBlobUrl: string;
    let workerFromCache = false;
    let workerSize = 0;

    const cachedWorker = wasmCache ? await wasmCache.match(bundle.mainWorker) : undefined;
    if (cachedWorker) {
      workerFromCache = true;
      const blob = await cachedWorker.blob();
      workerSize = blob.size;
      workerBlobUrl = URL.createObjectURL(
        new Blob([blob], { type: "text/javascript" })
      );
    } else {
      const workerResp = await fetch(bundle.mainWorker);
      if (!workerResp.ok) {
        throw new Error(`无法加载 DuckDB Worker (HTTP ${workerResp.status})`);
      }
      const workerBytes = await readResponseWithProgress(
        workerResp,
        0,
        (loaded, total) => {
          const pct = total > 0 ? Math.round((loaded / total) * 100) : 0;
          const steps = this.updateStep("worker", {
            bytesLoaded: loaded,
            bytesTotal: total,
            detail:
              total > 0
                ? `${workerFileName} · ${formatBytes(loaded)} / ${formatBytes(total)} (${pct}%)`
                : `${workerFileName} · 已下载 ${formatBytes(loaded)}`,
          });
          this.emit({ steps });
        }
      );
      workerSize = workerBytes.byteLength;
      if (wasmCache) {
        wasmCache
          .put(
            bundle.mainWorker,
            new Response(workerBytes, {
              headers: { "Content-Type": "text/javascript; charset=utf-8" },
            })
          )
          .catch(() => {});
      }
      workerBlobUrl = URL.createObjectURL(
        new Blob([workerBytes], { type: "text/javascript" })
      );
    }

    const worker = new Worker(workerBlobUrl);
    this.worker = worker;

    let rejectWorkerError: ((err: Error) => void) | null = null;
    const workerErrorPromise = new Promise<never>((_, reject) => {
      rejectWorkerError = reject;
    });
    worker.onerror = (ev) => {
      const errMsg = ev.message || "DuckDB Web Worker 执行异常";
      this.log(`Worker onerror: ${errMsg}`, "error");
      rejectWorkerError?.(new Error(errMsg));
    };
    worker.onmessageerror = () => {
      const errMsg = "DuckDB Web Worker 消息反序列化失败";
      this.log(errMsg, "error");
      rejectWorkerError?.(new Error(errMsg));
    };

    const workerMs = this.finishStep(
      "worker",
      `${workerFileName} · ${formatBytes(workerSize)}${workerFromCache ? " · 本地缓存" : ""}`
    );
    this.log(
      `同源 Web Worker 已启动 (${workerFromCache ? "缓存" : "网络"}, ${formatBytes(workerSize)}, ${formatDuration(workerMs)})`
    );

    // 3. Load & compile DuckDB-WASM (Cache Storage first, then same-origin chunked static assets)
    const wasmAsset: WasmAssetManifest = WASM_ASSETS_BY_MODULE.get(bundle.mainModule) ?? {
      name: getFileNameFromUrl(bundle.mainModule),
      totalBytes: 0,
      chunks: [bundle.mainModule],
    };
    const wasmFileName = wasmAsset.name;
    const wasmCacheKey =
      wasmAsset.chunks.length > 1
        ? new URL(
            `/__wasm_cache__/${wasmAsset.chunks.map(getFileNameFromUrl).join("+")}`,
            window.location.href
          ).href
        : bundle.mainModule;

    if (wasmAsset.chunks.length > 1) {
      this.log(
        `WASM 分片 (${wasmAsset.chunks.length} 片, 共 ${formatBytes(wasmAsset.totalBytes)}): ${wasmAsset.chunks.map(getFileNameFromUrl).join(", ")}`
      );
    }

    this.startStep("wasm", `${wasmFileName} · ${bundleHost}`, bundleHost);
    this.emit({
      phase: this.status.phase === "loading_data" ? "loading_data" : "booting",
      message: `正在加载 DuckDB-WASM (${wasmFileName})…`,
    });

    let wasmBlobUrl: string;
    let wasmFromCache = false;
    let wasmSize = 0;

    const cachedWasm = wasmCache ? await wasmCache.match(wasmCacheKey) : undefined;
    if (cachedWasm) {
      wasmFromCache = true;
      const wasmBlob = await cachedWasm.blob();
      wasmSize = wasmBlob.size;
      wasmBlobUrl = URL.createObjectURL(
        new Blob([wasmBlob], { type: "application/wasm" })
      );
      const steps = this.updateStep("wasm", {
        bytesLoaded: wasmSize,
        bytesTotal: wasmSize,
        detail: `${wasmFileName} · ${formatBytes(wasmSize)} · 命中本地缓存，正在编译初始化…`,
      });
      this.emit({
        steps,
        message: `已从本地缓存读取 ${wasmFileName}，正在编译…`,
      });
    } else {
      const wasmBytes = await fetchWasmAssetWithProgress(
        wasmAsset,
        (loaded, total) => {
          const pct = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
          const detail =
            total > 0
              ? `${wasmFileName} · ${formatBytes(loaded)} / ${formatBytes(total)} (${pct}%)`
              : `${wasmFileName} · 已下载 ${formatBytes(loaded)}`;
          const steps = this.updateStep("wasm", {
            bytesLoaded: loaded,
            bytesTotal: total,
            detail,
          });
          this.emit({
            steps,
            message:
              total > 0
                ? `正在下载 DuckDB-WASM (${pct}% · ${formatBytes(loaded)}/${formatBytes(total)})…`
                : `正在下载 DuckDB-WASM (${formatBytes(loaded)})…`,
          });
        }
      );
      wasmSize = wasmBytes.byteLength;
      if (wasmCache) {
        wasmCache
          .put(
            wasmCacheKey,
            new Response(wasmBytes, {
              headers: { "Content-Type": "application/wasm" },
            })
          )
          .catch(() => {});
      }
      wasmBlobUrl = URL.createObjectURL(
        new Blob([wasmBytes], { type: "application/wasm" })
      );
      const steps = this.updateStep("wasm", {
        bytesLoaded: wasmSize,
        bytesTotal: wasmSize,
        detail: `${wasmFileName} · ${formatBytes(wasmSize)} · 下载完成，正在编译初始化…`,
      });
      this.emit({
        steps,
        message: `正在编译初始化 ${wasmFileName}…`,
      });
    }

    const logger = new duckdb.ConsoleLogger(duckdb.LogLevel.WARNING);
    const db = new duckdb.AsyncDuckDB(logger, worker);
    this.db = db;

    await Promise.race([
      db.instantiate(wasmBlobUrl, bundle.pthreadWorker),
      workerErrorPromise,
    ]);
    URL.revokeObjectURL(workerBlobUrl);
    URL.revokeObjectURL(wasmBlobUrl);
    rejectWorkerError = null;

    const wasmMs = this.finishStep(
      "wasm",
      `${wasmFileName} · ${formatBytes(wasmSize)}${wasmFromCache ? " · 本地缓存" : " · 已缓存"}`
    );
    this.log(
      `DuckDB-WASM 编译就绪 (${wasmFromCache ? "缓存" : "网络"}, ${formatBytes(wasmSize)}, ${formatDuration(wasmMs)})`
    );

    // 4. Connect to in-memory DuckDB
    this.startStep("connect", "db.connect()");
    const conn = await db.connect();
    this.conn = conn;
    const connectMs = this.finishStep("connect", "连接成功");
    this.log(`SQL 连接已建立 (${formatDuration(connectMs)})`);

    return { db, conn };
  }

  async init(manifest: ManifestData): Promise<void> {
    if (this.status.phase === "ready" && this.conn) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = this._doInit(manifest).catch((err) => {
      this.initPromise = null;
      const msg = err instanceof Error ? err.message : String(err);
      const activeStep =
        this.status.steps.find((s) => s.status === "active") ??
        this.status.steps.find((s) => s.id === (this.status.activeStepId ?? "wasm"));
      if (activeStep && activeStep.status !== "error") {
        this.failStep(activeStep.id, msg);
      } else if (this.status.phase !== "error") {
        this.emit({ phase: "error", message: "引擎初始化失败", error: msg });
      }
      throw err;
    });

    return this.initPromise;
  }

  private async _doInit(manifest: ManifestData): Promise<void> {
    if (!this.status.bootStartedAt) {
      const now = performance.now();
      this.status = {
        ...this.makeFreshStatus(),
        bootStartedAt: now,
      };
      this.markManifestLoaded(manifest);
    }

    // Ensure Track A (WASM runtime) is running in parallel with Track B (Cache + Parquet fetch)
    const runtimePromise = this.warmupRuntime();

    // Track B Step 1: Open versioned Cache Storage
    this.startStep("cache", `检查 ${CACHE_PREFIX}${manifest.version}`);
    const cacheName = `${CACHE_PREFIX}${manifest.version}`;
    let cache: Cache | null = null;
    if (typeof caches !== "undefined") {
      try {
        cache = await caches.open(cacheName);
        caches.keys().then((keys) => {
          for (const k of keys) {
            if (k.startsWith(CACHE_PREFIX) && k !== cacheName) {
              caches.delete(k).catch(() => {});
            }
          }
        });
        const cacheMs = this.finishStep("cache", `已启用 (${manifest.version})`);
        this.log(`Cache Storage 可用 (${formatDuration(cacheMs)})`);
      } catch {
        cache = null;
        this.finishStep("cache", "不可用（将直接网络下载）", "skipped");
        this.log("Cache Storage 不可用，将跳过本地缓存", "warn");
      }
    } else {
      this.finishStep("cache", "当前环境不支持 Cache API", "skipped");
      this.log("当前环境不支持 Cache API，将直接下载", "warn");
    }

    // Track B Step 2: Fetch all 9 Parquet partitions in parallel WHILE WASM is still compiling!
    let loaded = 0;
    let cacheHits = 0;
    const base = import.meta.env.BASE_URL;
    const dataHost = getHostFromUrl(`${base}data/parquet/notices.parquet`);

    this.startStep(
      "parquet",
      `0/${PARQUET_SPECS.length} 分区 · ${dataHost}`,
      dataHost
    );

    const updateFile = (
      fileName: string,
      patch: Partial<ParquetFileProgress>
    ) => {
      const files = this.status.files.map((f) =>
        f.fileName === fileName ? { ...f, ...patch } : f
      );
      const totalBytesLoaded = files.reduce((acc, f) => acc + f.bytesLoaded, 0);
      const totalBytesExpected = files.reduce(
        (acc, f) => acc + Math.max(f.bytesTotal, f.bytesLoaded),
        0
      );
      const activeNames = files
        .filter((f) => f.status === "downloading" || f.status === "registering")
        .map((f) => f.label)
        .slice(0, 3);

      const detailParts = [
        `${loaded}/${PARQUET_SPECS.length} 分区`,
        totalBytesExpected > 0
          ? `${formatBytes(totalBytesLoaded)} / ${formatBytes(totalBytesExpected)}`
          : formatBytes(totalBytesLoaded),
      ];
      if (cacheHits > 0) detailParts.push(`缓存命中 ${cacheHits}`);
      if (activeNames.length > 0 && loaded < PARQUET_SPECS.length) {
        detailParts.push(`进行中: ${activeNames.join("、")}`);
      }

      const steps = this.updateStep("parquet", {
        bytesLoaded: totalBytesLoaded,
        bytesTotal: totalBytesExpected,
        detail: detailParts.join(" · "),
      });

      const wasmStillRunning = steps.some(
        (s) =>
          (s.id === "select_bundle" || s.id === "worker" || s.id === "wasm" || s.id === "connect") &&
          s.status === "active"
      );

      this.emit({
        phase: wasmStillRunning ? "booting" : "loading_data",
        loadedFiles: loaded,
        fromCache: cacheHits === PARQUET_SPECS.length,
        files,
        steps,
        message: wasmStillRunning
          ? this.status.message
          : cacheHits === loaded && loaded > 0
            ? `从本地缓存载入分区 (${loaded}/${PARQUET_SPECS.length})…`
            : `正在载入数据分区 (${loaded}/${PARQUET_SPECS.length} · ${formatBytes(totalBytesLoaded)})…`,
      });
    };

    await Promise.all(
      PARQUET_SPECS.map(async (spec) => {
        const { fileName } = spec;
        const fileStart = performance.now();
        const url = `${base}data/parquet/${fileName}?v=${encodeURIComponent(manifest.version)}`;
        const existing = this.status.files.find((f) => f.fileName === fileName);
        const fallbackTotal = existing?.bytesTotal ?? 0;

        try {
          updateFile(fileName, { status: "downloading", startedAt: fileStart });
          let bytes: Uint8Array;
          let hit = false;

          const cached = cache ? await cache.match(url) : undefined;
          if (cached) {
            hit = true;
            cacheHits += 1;
            const buf = await cached.arrayBuffer();
            bytes = new Uint8Array(buf);
            updateFile(fileName, {
              fromCache: true,
              bytesLoaded: bytes.byteLength,
              bytesTotal: Math.max(fallbackTotal, bytes.byteLength),
            });
          } else {
            const resp = await fetch(url);
            if (!resp.ok) {
              throw new Error(`无法加载 ${fileName} (HTTP ${resp.status})`);
            }
            if (cache) {
              cache.put(url, resp.clone()).catch(() => {});
            }
            bytes = await readResponseWithProgress(
              resp,
              fallbackTotal,
              (bLoaded, bTotal) => {
                updateFile(fileName, {
                  bytesLoaded: bLoaded,
                  bytesTotal: bTotal,
                });
              }
            );
          }

          const byteLength = bytes.byteLength;
          updateFile(fileName, { status: "registering" });

          // Wait for Track A (WASM runtime) before registering buffer into DuckDB
          const { db } = await runtimePromise;
          await db.registerFileBuffer(fileName, bytes);

          loaded += 1;
          const elapsedMs = Math.max(1, Math.round(performance.now() - fileStart));
          this.log(
            `${fileName} ${hit ? "(缓存)" : "(网络)"} ${formatBytes(byteLength)} · ${formatDuration(elapsedMs)}`
          );
          updateFile(fileName, {
            status: "done",
            fromCache: hit,
            bytesLoaded: byteLength,
            bytesTotal: Math.max(fallbackTotal, byteLength),
            elapsedMs,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          updateFile(fileName, {
            status: "error",
            elapsedMs: Math.max(1, Math.round(performance.now() - fileStart)),
            error: msg,
          });
          throw err;
        }
      })
    );

    const { conn } = await runtimePromise;

    const totalParquetBytes = this.status.files.reduce(
      (acc, f) => acc + f.bytesLoaded,
      0
    );
    const parquetMs = this.finishStep(
      "parquet",
      `${PARQUET_SPECS.length} 个分区 · ${formatBytes(totalParquetBytes)}${
        cacheHits === PARQUET_SPECS.length
          ? " · 全部命中缓存"
          : cacheHits > 0
            ? ` · 缓存命中 ${cacheHits}/${PARQUET_SPECS.length}`
            : ""
      }`
    );
    this.log(
      `全部 ${PARQUET_SPECS.length} 个 Parquet 分区载入完成 (${formatDuration(parquetMs)})`
    );

    // 7. Create SQL views matching olympiads.sqlite3 schema
    this.emit({
      phase: "creating_views",
      message: "正在构建 SQL 查询视图 (records / record_provenance)…",
    });
    this.startStep("views", "创建 6 个逻辑视图");

    await conn.query(`
      CREATE OR REPLACE VIEW notices AS SELECT * FROM read_parquet('notices.parquet');
      CREATE OR REPLACE VIEW source_files AS SELECT * FROM read_parquet('source_files.parquet');
      CREATE OR REPLACE VIEW notice_sources AS SELECT * FROM read_parquet('notice_sources.parquet');
      CREATE OR REPLACE VIEW notice_issues AS SELECT * FROM read_parquet('notice_issues.parquet');
      CREATE OR REPLACE VIEW records AS
        SELECT * FROM read_parquet([
          'records_math.parquet',
          'records_physics.parquet',
          'records_chemistry.parquet',
          'records_biology.parquet',
          'records_informatics.parquet'
        ]);
      CREATE OR REPLACE VIEW record_provenance AS
        SELECT
          r.notice_id,
          r.row_number,
          r.source_index,
          r.source_file_id,
          r.name,
          r.region,
          r.school,
          r.grade,
          r.result,
          r.award_level,
          r.score,
          r.rank,
          r.province_award,
          r.participant_code,
          n.subject,
          n.series,
          n.year,
          n.stage,
          n.title AS notice_title,
          n.url AS notice_url,
          n.publication_status,
          s.provenance,
          s.reprint_url,
          s.related_notice_url,
          s.source_note,
          f.url AS source_url,
          f.archive_member,
          f.processing_method,
          f.processing_note
        FROM records AS r
        JOIN notices AS n ON n.id = r.notice_id
        JOIN notice_sources AS s ON s.notice_id = r.notice_id AND s.source_index = r.source_index
        JOIN source_files AS f ON f.id = r.source_file_id;
    `);

    const viewsMs = this.finishStep("views", "6 个视图就绪");
    const totalMs = this.status.bootStartedAt
      ? Math.round(performance.now() - this.status.bootStartedAt)
      : 0;
    this.log(
      `SQL 视图构建完成 (${formatDuration(viewsMs)})，总启动耗时 ${formatDuration(totalMs)}`
    );

    this.emit({
      phase: "ready",
      loadedFiles: PARQUET_SPECS.length,
      fromCache: cacheHits === PARQUET_SPECS.length,
      activeStepId: null,
      bootElapsedMs: totalMs,
      message:
        cacheHits === PARQUET_SPECS.length
          ? `本地缓存就绪 (${formatDuration(totalMs)})`
          : `SQL 引擎就绪 (${formatDuration(totalMs)})`,
    });
  }

  async query(sql: string): Promise<SqlQueryResult> {
    if (!this.conn) {
      throw new Error("DuckDB 引擎尚未初始化完成，请稍候重试。");
    }
    const t0 = performance.now();
    const table = await this.conn.query(sql);
    const elapsedMs = Math.round(performance.now() - t0);
    const columns = table.schema.fields.map((f) => f.name);
    const rawRows = table.toArray();
    const rows: Record<string, unknown>[] = rawRows.map((proxy) => {
      const obj: Record<string, unknown> = {};
      for (const col of columns) {
        const val = proxy[col];
        obj[col] = typeof val === "bigint" ? Number(val) : val;
      }
      return obj;
    });
    return {
      columns,
      rows,
      elapsedMs,
      rowCount: rows.length,
    };
  }
}

export const duckEngine = new DuckDBEngine();
