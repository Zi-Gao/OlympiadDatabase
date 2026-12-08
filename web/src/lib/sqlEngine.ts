import { columnarEngine } from "./columnarEngine";
import type { SerializedPartition, SqlWorkerInitPayload } from "./sqlWorker";

export interface SqlQueryResult {
  columns: string[];
  rows: Record<string, unknown>[];
  elapsedMs: number;
  rowCount: number;
}

export interface SqlEngineStatus {
  phase: "idle" | "loading" | "ready" | "error";
  message: string;
  percent: number;
  error?: string;
}

type Listener = (status: SqlEngineStatus) => void;

class LazySqliteEngine {
  private worker: Worker | null = null;
  private initPromise: Promise<void> | null = null;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (val: unknown) => void; reject: (err: Error) => void }
  >();
  private listeners = new Set<Listener>();
  private status: SqlEngineStatus = {
    phase: "idle",
    message: "按需加载 SQLite-WASM (672 KiB)",
    percent: 0,
  };

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.status);
    return () => this.listeners.delete(listener);
  }

  getStatus(): SqlEngineStatus {
    return this.status;
  }

  private emit(patch: Partial<SqlEngineStatus>): void {
    this.status = { ...this.status, ...patch };
    for (const l of this.listeners) l(this.status);
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL("./sqlWorker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (ev: MessageEvent) => {
      const msg = ev.data;
      if (msg.type === "progress") {
        this.emit({
          phase: "loading",
          message: msg.message,
          percent: msg.percent,
        });
        return;
      }
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.type === "ok") {
        p.resolve(msg.result);
      } else {
        p.reject(new Error(msg.error || "SQLite Worker 执行失败"));
      }
    };
    worker.onerror = (ev) => {
      const err = new Error(ev.message || "SQLite Worker 异常");
      for (const [, p] of this.pending) p.reject(err);
      this.pending.clear();
      this.emit({ phase: "error", message: "SQLite 引擎异常", error: err.message });
    };
    this.worker = worker;
    return worker;
  }

  private call<T>(message: Record<string, unknown>): Promise<T> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      worker.postMessage({ ...message, id });
    });
  }

  async ensureReady(): Promise<void> {
    if (this.status.phase === "ready") return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = this._doInit().catch((err) => {
      this.initPromise = null;
      const msg = err instanceof Error ? err.message : String(err);
      this.emit({ phase: "error", message: "SQLite 引擎初始化失败", error: msg });
      throw err;
    });
    return this.initPromise;
  }

  private async _doInit(): Promise<void> {
    if (!columnarEngine.isReady()) {
      throw new Error("请等待列存数据加载完成后再使用 SQL 工作台。");
    }
    this.emit({
      phase: "loading",
      message: "正在按需启动 SQLite-WASM (672 KiB)…",
      percent: 5,
      error: undefined,
    });

    const { dicts, partitions } = columnarEngine.getRawData();
    const serializedParts: SerializedPartition[] = [];
    for (const p of partitions.values()) {
      serializedParts.push({
        count: p.count,
        noticeIdx: p.noticeIdx,
        rowNumber: p.rowNumber,
        sourceIndex: p.sourceIndex,
        awardLevel: p.awardLevel,
        regionId: p.regionId,
        gradeId: p.gradeId,
        resultId: p.resultId,
        provinceAwardId: p.provinceAwardId,
        schoolId: p.schoolId,
        nameId: p.nameId,
        schoolEntityId: p.schoolEntityId,
        personEntityId: p.personEntityId,
        score: p.score,
        rank: p.rank,
        participantCodeEntries: Array.from(p.participantCode.entries()),
      });
    }

    const payload: SqlWorkerInitPayload = {
      notices: dicts.notices,
      sourceFiles: dicts.sourceFiles,
      noticeSources: dicts.noticeSources,
      noticeIssues: dicts.noticeIssues,
      sourceFileMirrors: dicts.sourceFileMirrors,
      catalogErrors: dicts.catalogErrors,
      schoolsMeta: dicts.schoolsMeta,
      schoolEntityUids: dicts.schoolEntityUids,
      personEntityUids: dicts.personEntityUids,
      personNameIds: dicts.personNameIds,
      personRegionIds: dicts.personRegionIds,
      personPrimarySchoolIds: dicts.personPrimarySchoolIds,
      personCohorts: dicts.personCohorts,
      personMinYears: dicts.personMinYears,
      personMaxYears: dicts.personMaxYears,
      personRecordCounts: dicts.personRecordCounts,
      regions: dicts.regions,
      grades: dicts.grades,
      results: dicts.results,
      provinceAwards: dicts.provinceAwards,
      schools: dicts.schools,
      names: dicts.names,
      partitions: serializedParts,
    };

    await this.call({ type: "init", payload });
    this.emit({
      phase: "ready",
      message: "SQLite-WASM 就绪",
      percent: 100,
    });
  }

  async query(sql: string): Promise<SqlQueryResult> {
    await this.ensureReady();
    return this.call<SqlQueryResult>({ type: "query", sql });
  }

  reset(): void {
    this.initPromise = null;
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.pending.clear();
    this.status = {
      phase: "idle",
      message: "按需加载 SQLite-WASM (672 KiB)",
      percent: 0,
    };
    this.emit({});
  }
}

export const sqlEngine = new LazySqliteEngine();
