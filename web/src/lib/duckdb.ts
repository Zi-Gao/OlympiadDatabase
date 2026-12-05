import * as duckdb from "@duckdb/duckdb-wasm";

import type { EngineStatus, ManifestData } from "../types/data";

const PARQUET_FILES = [
  "notices.parquet",
  "source_files.parquet",
  "notice_sources.parquet",
  "notice_issues.parquet",
  "records_math.parquet",
  "records_physics.parquet",
  "records_chemistry.parquet",
  "records_biology.parquet",
  "records_informatics.parquet",
] as const;

const CACHE_PREFIX = "olympiad-db-parquet-";

export interface SqlQueryResult {
  columns: string[];
  rows: Record<string, unknown>[];
  elapsedMs: number;
  rowCount: number;
}

type StatusListener = (status: EngineStatus) => void;

class DuckDBEngine {
  private conn: duckdb.AsyncDuckDBConnection | null = null;
  private initPromise: Promise<void> | null = null;
  private listeners = new Set<StatusListener>();
  private status: EngineStatus = {
    phase: "idle",
    message: "等待初始化",
    loadedFiles: 0,
    totalFiles: PARQUET_FILES.length,
    fromCache: false,
  };

  subscribe(listener: StatusListener): () => void {
    this.listeners.add(listener);
    listener(this.status);
    return () => this.listeners.delete(listener);
  }

  getStatus(): EngineStatus {
    return this.status;
  }

  private emit(patch: Partial<EngineStatus>): void {
    this.status = { ...this.status, ...patch };
    for (const listener of this.listeners) {
      listener(this.status);
    }
  }

  async init(manifest: ManifestData): Promise<void> {
    if (this.status.phase === "ready" && this.conn) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = this._doInit(manifest).catch((err) => {
      this.initPromise = null;
      const msg = err instanceof Error ? err.message : String(err);
      this.emit({ phase: "error", message: "引擎初始化失败", error: msg });
      throw err;
    });

    return this.initPromise;
  }

  private async _doInit(manifest: ManifestData): Promise<void> {
    this.emit({
      phase: "booting",
      message: "正在启动 DuckDB SQL 引擎…",
      loadedFiles: 0,
      totalFiles: PARQUET_FILES.length,
      error: undefined,
    });

    const bundles = duckdb.getJsDelivrBundles();
    const bundle = await duckdb.selectBundle(bundles);
    const workerUrl = URL.createObjectURL(
      new Blob([`importScripts("${bundle.mainWorker!}");`], {
        type: "text/javascript",
      })
    );
    const worker = new Worker(workerUrl);
    const logger = new duckdb.ConsoleLogger(duckdb.LogLevel.WARNING);
    const db = new duckdb.AsyncDuckDB(logger, worker);
    await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
    URL.revokeObjectURL(workerUrl);

    this.conn = await db.connect();

    // Open versioned Cache Storage if available
    const cacheName = `${CACHE_PREFIX}${manifest.version}`;
    let cache: Cache | null = null;
    if (typeof caches !== "undefined") {
      try {
        cache = await caches.open(cacheName);
        // Clean up old versions asynchronously
        caches.keys().then((keys) => {
          for (const k of keys) {
            if (k.startsWith(CACHE_PREFIX) && k !== cacheName) {
              caches.delete(k).catch(() => {});
            }
          }
        });
      } catch {
        cache = null;
      }
    }

    let loaded = 0;
    let cacheHits = 0;
    this.emit({
      phase: "loading_data",
      message: `正在载入数据分区 (0/${PARQUET_FILES.length})…`,
      loadedFiles: 0,
    });

    // Fetch all 9 Parquet files in parallel (total ~11.4 MiB)
    const base = import.meta.env.BASE_URL;
    await Promise.all(
      PARQUET_FILES.map(async (fileName) => {
        const url = `${base}data/parquet/${fileName}?v=${encodeURIComponent(manifest.version)}`;
        let buf: ArrayBuffer;

        const cached = cache ? await cache.match(url) : undefined;
        if (cached) {
          cacheHits += 1;
          buf = await cached.arrayBuffer();
        } else {
          const resp = await fetch(url);
          if (!resp.ok) {
            throw new Error(`无法加载 ${fileName} (HTTP ${resp.status})`);
          }
          if (cache) {
            cache.put(url, resp.clone()).catch(() => {});
          }
          buf = await resp.arrayBuffer();
        }

        await db.registerFileBuffer(fileName, new Uint8Array(buf));
        loaded += 1;
        this.emit({
          phase: "loading_data",
          loadedFiles: loaded,
          fromCache: cacheHits === PARQUET_FILES.length,
          message:
            cacheHits === loaded
              ? `从本地缓存载入 (${loaded}/${PARQUET_FILES.length})…`
              : `正在载入数据分区 (${loaded}/${PARQUET_FILES.length})…`,
        });
      })
    );

    // Register views matching olympiads.sqlite3 schema exactly
    await this.conn.query(`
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

    this.emit({
      phase: "ready",
      loadedFiles: PARQUET_FILES.length,
      fromCache: cacheHits === PARQUET_FILES.length,
      message: cacheHits === PARQUET_FILES.length ? "本地缓存就绪" : "SQL 引擎就绪",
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
