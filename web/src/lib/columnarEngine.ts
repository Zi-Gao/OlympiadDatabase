import type {
  BootLogEntry,
  BootStep,
  BootStepId,
  EngineStatus,
  ManifestData,
  NoticeItem,
  ParquetFileProgress,
  RankingsData,
  RecordRow,
  SchoolTuple,
  SearchFilters,
  SortKey,
  SubjectId,
} from "../types/data";
import { formatBytes, formatDuration } from "./labels";
import { buildNameMatchMask } from "./nameMatch";
import {
  isOdb2Magic,
  parseDictsOdb5,
  parseRecordsOdb5,
  stitchAndFinalizeOdb5,
  type ParsedDictsOdb5,
  type ParsedRawPartitionOdb5,
} from "./odbCodec";
import { applyScoringRules, computeRecordPoints, type ScoringRulesPayload } from "./scoring";

const SUBJECTS: readonly SubjectId[] = [
  "math",
  "physics",
  "chemistry",
  "biology",
  "informatics",
];

const DATA_SPECS: readonly {
  fileName: string;
  label: string;
  subject: SubjectId | null;
}[] = [
  { fileName: "dicts.odb", label: "词典与公告元数据", subject: null },
  { fileName: "records_math.odb", label: "数学记录", subject: "math" },
  { fileName: "records_physics.odb", label: "物理记录", subject: "physics" },
  { fileName: "records_chemistry.odb", label: "化学记录", subject: "chemistry" },
  { fileName: "records_biology.odb", label: "生物记录", subject: "biology" },
  { fileName: "records_informatics.odb", label: "信息记录", subject: "informatics" },
];

const CACHE_PREFIX = "olympiad-db-odb5-";

const STEP_WEIGHTS: Record<BootStepId, number> = {
  manifest: 8,
  select_bundle: 0,
  worker: 0,
  wasm: 0,
  connect: 0,
  cache: 4,
  parquet: 78,
  views: 10,
};

function createInitialSteps(): BootStep[] {
  return [
    { id: "manifest", label: "获取元数据清单 (manifest.json)", status: "pending" },
    { id: "cache", label: "检查本地 Cache Storage", status: "pending" },
    { id: "parquet", label: "并行载入并解压高压缩列存分区 (.odb)", status: "pending" },
    { id: "views", label: "前端解算实体索引与列存视图", status: "pending" },
  ];
}

function createInitialFiles(): ParquetFileProgress[] {
  return DATA_SPECS.map((spec) => ({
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

// ============================================================================
// In-Memory Data Structures
// ============================================================================

export interface RawNoticeRow {
  id: number;
  url: string;
  title: string;
  subject: SubjectId;
  series: string | null;
  year: number | null;
  edition: number | null;
  stage: string | null;
  record_type: string | null;
  publisher: string | null;
  region: string | null;
  published_at: string | null;
  publication_status: string | null;
  catalog_url: string | null;
  status: string;
  data_file: string | null;
  row_count: number;
  retained_previous: number;
}

export interface RawSourceFileRow {
  id: number;
  url: string;
  archive_member: string;
  file_name: string | null;
  file_type: string | null;
  processing_method: string;
  processing_note: string;
  method_basis: string | null;
  reprint_page: string | null;
  related_notice: string | null;
  sha256: string | null;
}

export interface RawNoticeSourceRow {
  noticeIdx: number;
  sourceIndex: number;
  sourceFileIdx: number;
  label: string | null;
  row_count: number;
  source_note: string | null;
  provenance: string;
  reprint_url: string | null;
  related_notice_url: string | null;
}

export interface RawNoticeIssueRow {
  id: number;
  notice_id: number;
  url: string;
  archive_member: string | null;
  category: string;
  reason: string;
}

export interface RawSchoolMetaRow {
  id: number;
  uid: string;
  canonical_name: string;
  norm_name: string;
  region: string | null;
  aliases_json: string;
  record_count: number;
}

export type ScoringRulesConfig = ScoringRulesPayload;

export interface DictsAndDims {
  notices: RawNoticeRow[];
  noticeIdToIdx: Map<number, number>;
  sourceFiles: RawSourceFileRow[];
  noticeSources: RawNoticeSourceRow[];
  /** Key: (noticeIdx << 8) | sourceIndex -> RawNoticeSourceRow */
  noticeSourceMap: Map<number, RawNoticeSourceRow>;
  noticeIssues: RawNoticeIssueRow[];
  sourceFileMirrors: [number, number][];
  catalogErrors: [number, string, string, string][];
  schoolsMeta: RawSchoolMetaRow[];
  regions: string[];
  grades: string[];
  results: string[];
  provinceAwards: string[];
  schools: string[];
  schoolNameToId: Map<string, number>;
  /** Lazily deduplicated 1-based unique names (populated on smart/pinyin/fuzzy search or SQL Workbench) */
  names: string[];
  /** ODB v5: 1-based per-person record name ("" for unnamed participant_code-only records) */
  personRecordNames: string[];
  /** ODB v5: sparse Map of pid -> participant_code for unnamed persons (~1.7%) */
  unnamedPersonCode: Map<number, string>;
  /** 1-based entity UID tables (0 = not yet hashed / NULL) */
  schoolEntityUids: Uint32Array;
  personEntityUids: Uint32Array;
  schoolUidToEntityId: Map<string, number>;
  personUidToEntityId: Map<string, number>;
  /** 1-based person columns, school lookup, resolved schools, rankings & scoring rules */
  personNameIds: Uint32Array;
  personCohorts: Uint16Array;
  schoolDictToEntityId: Uint16Array | Uint32Array;
  schoolRegionOverrideMap: Map<number, number>;
  schoolEntities: SchoolTuple[];
  rankings: RankingsData | null;
  scoringRules: ScoringRulesConfig | null;
  /** ODB v5 lazy derivation helpers (0 ms SHA-256 at boot) */
  getPersonUid: (peId: number) => string | null;
  getSchoolUid: (seId: number) => string | null;
  getPersonDisplayName: (peId: number) => string;
  resolvePersonUid: (uid: string, nameHint?: string) => number;
  resolveSchoolUid: (uid: string) => number;
  ensureAllPersonUids: (populateMap?: boolean) => void;
  ensureAllSchoolUids: () => void;
  ensureDeduplicatedNames: (partitions: Map<SubjectId, SubjectPartition>) => void;
}

export interface SubjectPartition {
  subject: SubjectId;
  count: number;
  noticeIdx: Uint16Array;
  rowNumber: Uint32Array;
  sourceIndex: Uint8Array;
  awardLevel: Uint8Array;
  regionId: Uint16Array;
  gradeId: Uint16Array;
  resultId: Uint16Array;
  provinceAwardId: Uint8Array;
  schoolId: Uint16Array | Uint32Array;
  nameId: Uint32Array;
  schoolEntityId: Uint16Array | Uint32Array;
  personEntityId: Uint32Array;
  score: Float32Array; // NaN = NULL
  rank: Uint32Array; // 0 = NULL
  participantCode: Map<number, string>;
  /** Contiguous [start, end) range for each noticeIdx in this partition */
  noticeRanges: Map<number, [number, number]>;
}

// ============================================================================
// ColumnarEngine
// ============================================================================

function computeOverallPercent(
  steps: BootStep[],
  files: ParquetFileProgress[]
): number {
  let score = 0;
  for (const step of steps) {
    const w = STEP_WEIGHTS[step.id] ?? 0;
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
      } else {
        score += w * 0.3;
      }
    }
  }
  return Math.max(2, Math.min(100, Math.round(score)));
}

export interface SearchResult {
  total: number;
  personTotal: number;
  rows: RecordRow[];
  elapsedMs: number;
}

type StatusListener = (status: EngineStatus) => void;

class ColumnarEngine {
  private dicts: DictsAndDims | null = null;
  private partitions = new Map<SubjectId, SubjectPartition>();
  private personLatestGradeCache = new Map<string, { grade: string; year: number | null } | null>();
  private initPromise: Promise<void> | null = null;
  private listeners = new Set<StatusListener>();
  private status: EngineStatus = this.makeFreshStatus();

  private makeFreshStatus(): EngineStatus {
    return {
      phase: "idle",
      message: "等待初始化",
      loadedFiles: 0,
      totalFiles: DATA_SPECS.length,
      fromCache: false,
      bootStartedAt: null,
      bootElapsedMs: null,
      activeStepId: null,
      bundleName: "零 WASM 列存引擎 (ODB v5)",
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

  isReady(): boolean {
    return this.status.phase === "ready" && this.dicts !== null;
  }

  getSchools(): SchoolTuple[] {
    return this.dicts ? this.dicts.schoolEntities : [];
  }

  getRankings(): RankingsData | null {
    return this.dicts ? this.dicts.rankings : null;
  }

  getNotices(): NoticeItem[] {
    if (!this.dicts) return [];
    const { notices, noticeSources, noticeIssues } = this.dicts;
    const provByIdx = new Map<number, Set<string>>();
    const srcCountByIdx = new Map<number, number>();
    for (const ns of noticeSources) {
      srcCountByIdx.set(ns.noticeIdx, (srcCountByIdx.get(ns.noticeIdx) ?? 0) + 1);
      if (ns.provenance) {
        let set = provByIdx.get(ns.noticeIdx);
        if (!set) {
          set = new Set<string>();
          provByIdx.set(ns.noticeIdx, set);
        }
        set.add(ns.provenance);
      }
    }
    const issueCountById = new Map<number, number>();
    for (const ni of noticeIssues) {
      issueCountById.set(ni.notice_id, (issueCountById.get(ni.notice_id) ?? 0) + 1);
    }
    const list: NoticeItem[] = notices.map((n, idx) => ({
      id: n.id,
      url: n.url,
      title: n.title,
      subject: n.subject,
      series: n.series,
      year: n.year,
      edition: n.edition,
      stage: n.stage,
      recordType: n.record_type,
      publisher: n.publisher,
      region: n.region,
      publishedAt: n.published_at,
      publicationStatus: n.publication_status,
      status: n.status,
      rowCount: n.row_count,
      provenances: Array.from(provByIdx.get(idx) ?? []),
      sourceCount: srcCountByIdx.get(idx) ?? 0,
      issueCount: issueCountById.get(n.id) ?? 0,
    }));
    list.sort((a, b) => {
      const ya = a.year ?? -1;
      const yb = b.year ?? -1;
      if (yb !== ya) return yb - ya;
      if (a.subject !== b.subject) return a.subject < b.subject ? -1 : 1;
      return b.id - a.id;
    });
    return list;
  }

  getRawData(): {
    dicts: DictsAndDims;
    partitions: Map<SubjectId, SubjectPartition>;
  } {
    if (!this.dicts) {
      throw new Error("列存数据引擎尚未初始化完成。");
    }
    this.dicts.ensureAllSchoolUids();
    this.dicts.ensureAllPersonUids(false);
    this.dicts.ensureDeduplicatedNames(this.partitions);
    return { dicts: this.dicts, partitions: this.partitions };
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

  beginManifestLoad(url: string): void {
    if (this.isReady()) return;
    const now = performance.now();
    const host = getHostFromUrl(url);
    const fresh = this.makeFreshStatus();
    fresh.bootStartedAt = now;
    fresh.phase = "loading_meta";
    fresh.message = "正在获取元数据清单…";
    fresh.activeStepId = "manifest";
    fresh.bundleHost = host;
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
    if (manifest.totals.dictsBytes) {
      bytesByFile.set("dicts.odb", manifest.totals.dictsBytes);
    }
    for (const subj of manifest.subjects) {
      const name = subj.parquetFile.split("/").pop() || subj.parquetFile;
      bytesByFile.set(name, subj.bytes);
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

  async reset(): Promise<void> {
    this.initPromise = null;
    this.dicts = null;
    this.partitions.clear();
    this.status = this.makeFreshStatus();
    this.emit({});
  }

  async init(manifest: ManifestData): Promise<void> {
    if (this.isReady()) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = this._doInit(manifest).catch((err) => {
      this.initPromise = null;
      const msg = err instanceof Error ? err.message : String(err);
      const activeStep =
        this.status.steps.find((s) => s.status === "active") ??
        this.status.steps.find((s) => s.id === (this.status.activeStepId ?? "parquet"));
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
      this.status = {
        ...this.makeFreshStatus(),
        bootStartedAt: performance.now(),
      };
      this.markManifestLoaded(manifest);
    }

    // 1. Open versioned Cache Storage (and purge old versions + legacy DuckDB caches)
    this.startStep("cache", `检查 ${CACHE_PREFIX}${manifest.version}`);
    const cacheName = `${CACHE_PREFIX}${manifest.version}`;
    let cache: Cache | null = null;
    if (typeof caches !== "undefined") {
      try {
        cache = await caches.open(cacheName);
        caches.keys().then((keys) => {
          for (const k of keys) {
            if (
              (k.startsWith(CACHE_PREFIX) && k !== cacheName) ||
              k.startsWith("olympiad-db-odb-") ||
              k.startsWith("olympiad-db-parquet-") ||
              k.startsWith("olympiad-db-wasm-")
            ) {
              caches.delete(k).catch(() => {});
            }
          }
        });
        const cacheMs = this.finishStep("cache", `已启用 (${manifest.version})`);
        this.log(`Cache Storage 可用 (${formatDuration(cacheMs)})`);
      } catch {
        cache = null;
        this.finishStep("cache", "不可用（将直接网络下载）", "skipped");
      }
    } else {
      this.finishStep("cache", "当前环境不支持 Cache API", "skipped");
    }

    // 2. Parallel download + native deflate-raw + 4-way rANS decode of all 6 .odb files
    let loaded = 0;
    let cacheHits = 0;
    const base = import.meta.env.BASE_URL;
    const dataHost = getHostFromUrl(`${base}data/bin/dicts.odb`);

    this.startStep("parquet", `0/${DATA_SPECS.length} 分区 · ${dataHost}`, dataHost);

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
      const detailParts = [
        `${loaded}/${DATA_SPECS.length} 分区`,
        totalBytesExpected > 0
          ? `${formatBytes(totalBytesLoaded)} / ${formatBytes(totalBytesExpected)}`
          : formatBytes(totalBytesLoaded),
      ];
      if (cacheHits > 0) detailParts.push(`缓存命中 ${cacheHits}`);

      const steps = this.updateStep("parquet", {
        bytesLoaded: totalBytesLoaded,
        bytesTotal: totalBytesExpected,
        detail: detailParts.join(" · "),
      });

      this.emit({
        phase: "loading_data",
        loadedFiles: loaded,
        fromCache: cacheHits === DATA_SPECS.length,
        files,
        steps,
        message:
          cacheHits === loaded && loaded > 0
            ? `从本地缓存解算数据 (${loaded}/${DATA_SPECS.length})…`
            : `正在载入高压缩列存分区 (${loaded}/${DATA_SPECS.length} · ${formatBytes(totalBytesLoaded)})…`,
      });
    };

    let resolveDicts!: (d: ParsedDictsOdb5) => void;
    let rejectDicts!: (err: unknown) => void;
    const dictsReadyPromise = new Promise<ParsedDictsOdb5>((res, rej) => {
      resolveDicts = res;
      rejectDicts = rej;
    });
    // Prevent unhandled rejection if dicts fails before a subject awaits it
    dictsReadyPromise.catch(() => {});

    let parsedDicts: ParsedDictsOdb5 | null = null;
    const rawParts = new Map<SubjectId, ParsedRawPartitionOdb5>();

    await Promise.all(
      DATA_SPECS.map(async (spec) => {
        const { fileName, subject } = spec;
        const fileStart = performance.now();
        const url = `${base}data/bin/${fileName}?v=${encodeURIComponent(manifest.version)}`;
        const existing = this.status.files.find((f) => f.fileName === fileName);
        const fallbackTotal = existing?.bytesTotal ?? 0;

        try {
          updateFile(fileName, { status: "downloading", startedAt: fileStart });
          let compressed: Uint8Array | null = null;
          let hit = false;

          const cached = cache ? await cache.match(url) : undefined;
          if (cached) {
            const cachedBuf = new Uint8Array(await cached.arrayBuffer());
            if (isOdb2Magic(cachedBuf)) {
              hit = true;
              cacheHits += 1;
              compressed = cachedBuf;
              updateFile(fileName, {
                fromCache: true,
                bytesLoaded: compressed.byteLength,
                bytesTotal: Math.max(fallbackTotal, compressed.byteLength),
              });
            } else if (cache) {
              await cache.delete(url).catch(() => {});
            }
          }

          if (!compressed) {
            const resp = await fetch(url);
            if (!resp.ok) {
              throw new Error(`无法加载 ${fileName} (HTTP ${resp.status})`);
            }
            const ct = (resp.headers.get("content-type") || "").toLowerCase();
            if (ct.includes("text/html")) {
              throw new Error(`分区文件 ${fileName} 尚未就绪（返回了 HTML 页面）`);
            }
            const cloneForCache = cache ? resp.clone() : null;
            compressed = await readResponseWithProgress(
              resp,
              fallbackTotal,
              (bLoaded, bTotal) => {
                updateFile(fileName, { bytesLoaded: bLoaded, bytesTotal: bTotal });
              }
            );
            if (!isOdb2Magic(compressed)) {
              throw new Error(`分区文件 ${fileName} 文件头无效（非 ODB v5 格式），请刷新重试`);
            }
            if (cloneForCache && cache) {
              cache.put(url, cloneForCache).catch(() => {});
            }
          }

          const byteLength = compressed.byteLength;
          updateFile(fileName, { status: "registering" });

          if (subject === null) {
            const dParsed = await parseDictsOdb5(compressed);
            if (dParsed.scoringRules) {
              applyScoringRules(dParsed.scoringRules);
            }
            parsedDicts = dParsed;
            resolveDicts(dParsed);
          } else {
            const dParsed = await dictsReadyPromise;
            const partParsed = await parseRecordsOdb5(subject, compressed, dParsed);
            rawParts.set(subject, partParsed);
          }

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
          if (subject === null) rejectDicts(err);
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

    const totalCompressedBytes = this.status.files.reduce(
      (acc, f) => acc + f.bytesLoaded,
      0
    );
    this.finishStep(
      "parquet",
      `${DATA_SPECS.length} 个分区 · ${formatBytes(totalCompressedBytes)}${
        cacheHits === DATA_SPECS.length ? " · 全部命中缓存" : ""
      }`
    );

    // 3. Cross-subject entity stitch + frontend school/person metadata derivation
    this.startStep("views", "解算跨学科人物关联、学校元数据与榜单");
    if (!parsedDicts) {
      throw new Error("词典数据未加载");
    }
    const finalized = stitchAndFinalizeOdb5(parsedDicts, rawParts);
    this.dicts = finalized.dicts;
    this.partitions = finalized.partitions;
    this.personLatestGradeCache.clear();
    const viewsMs = this.finishStep("views", "内存列存就绪（零 WASM · 按需 UID 推导）");
    const totalMs = this.status.bootStartedAt
      ? Math.round(performance.now() - this.status.bootStartedAt)
      : 0;
    this.log(`列存引擎就绪 (${formatDuration(viewsMs)})，总启动耗时 ${formatDuration(totalMs)}`);

    this.emit({
      phase: "ready",
      loadedFiles: DATA_SPECS.length,
      fromCache: cacheHits === DATA_SPECS.length,
      activeStepId: null,
      bootElapsedMs: totalMs,
      message:
        cacheHits === DATA_SPECS.length
          ? `本地缓存就绪 (${formatDuration(totalMs)})`
          : `列存引擎就绪 (${formatDuration(totalMs)})`,
    });
  }

  // ==========================================================================
  // Row Materialization Helper
  // ==========================================================================

  private materializeRow(p: SubjectPartition, i: number): RecordRow {
    const d = this.dicts!;
    const nIdx = p.noticeIdx[i];
    const notice = d.notices[nIdx];
    const sIdx = p.sourceIndex[i];
    const ns = d.noticeSourceMap.get((nIdx << 8) | sIdx);
    const sf = ns ? d.sourceFiles[ns.sourceFileIdx] : undefined;

    const regionId = p.regionId[i];
    const schoolId = p.schoolId[i];
    const gradeId = p.gradeId[i];
    const resultId = p.resultId[i];
    const paId = p.provinceAwardId[i];
    const aw = p.awardLevel[i];
    const sc = p.score[i];
    const rk = p.rank[i];
    const seId = p.schoolEntityId[i];
    const peId = p.personEntityId[i];
    const nameStr = peId > 0 ? d.personRecordNames[peId] : "";
    const schoolUid = d.getSchoolUid(seId);
    const personUid = d.getPersonUid(peId);

    return {
      notice_id: notice.id,
      row_number: p.rowNumber[i],
      source_index: sIdx,
      source_file_id: sf ? sf.id : 0,
      name: nameStr ? nameStr : null,
      region: regionId > 0 ? d.regions[regionId] : null,
      school: schoolId > 0 ? d.schools[schoolId] : null,
      grade: gradeId > 0 ? d.grades[gradeId] : null,
      result: resultId > 0 ? d.results[resultId] : null,
      award_level: aw > 0 ? aw : null,
      score: Number.isNaN(sc) ? null : sc,
      rank: rk > 0 ? rk : null,
      province_award: paId > 0 ? d.provinceAwards[paId] : null,
      participant_code: p.participantCode.get(i) ?? null,
      subject: notice.subject,
      series: notice.series,
      year: notice.year,
      stage: notice.stage,
      record_type: notice.record_type,
      notice_title: notice.title,
      notice_url: notice.url,
      publication_status: notice.publication_status,
      provenance: ns?.provenance ?? "",
      reprint_url: ns?.reprint_url ?? null,
      related_notice_url: ns?.related_notice_url ?? null,
      source_note: ns?.source_note ?? null,
      source_url: sf?.url ?? "",
      archive_member: sf?.archive_member ?? "",
      processing_method: sf?.processing_method ?? "",
      processing_note: sf?.processing_note ?? "",
      school_id: seId > 0 ? seId : null,
      school_uid: schoolUid,
      person_id: peId > 0 ? peId : null,
      person_uid: personUid,
    };
  }

  // ==========================================================================
  // High-Speed Structured Search (Replaces DuckDB SearchPage Queries)
  // ==========================================================================

  private scanMatches(f: SearchFilters): {
    partList: SubjectPartition[];
    matches: number[];
  } {
    const d = this.dicts;
    if (!d) {
      throw new Error("列存引擎尚未初始化完成，请稍候重试。");
    }

    const activeSubjects: readonly SubjectId[] =
      f.subjects.length > 0 && f.subjects.length < 5 ? f.subjects : SUBJECTS;

    // 1. Pre-compute notice mask
    const yMin = parseInt(f.yearMin, 10);
    const hasYMin = !Number.isNaN(yMin);
    const yMax = parseInt(f.yearMax, 10);
    const hasYMax = !Number.isNaN(yMax);
    const seriesSet = f.series.length > 0 ? new Set(f.series) : null;
    const stageSet = f.stages.length > 0 ? new Set(f.stages) : null;
    const pubSet =
      f.publicationStatuses.length > 0 ? new Set(f.publicationStatuses) : null;
    const hasNoticeFilter =
      hasYMin || hasYMax || seriesSet !== null || stageSet !== null || pubSet !== null;

    let noticeMask: Uint8Array | null = null;
    if (hasNoticeFilter) {
      noticeMask = new Uint8Array(d.notices.length);
      for (let i = 0; i < d.notices.length; i++) {
        const n = d.notices[i];
        if (hasYMin && (n.year === null || n.year < yMin)) continue;
        if (hasYMax && (n.year === null || n.year > yMax)) continue;
        if (seriesSet && (!n.series || !seriesSet.has(n.series))) continue;
        if (stageSet && (!n.stage || !stageSet.has(n.stage))) continue;
        if (pubSet && (!n.publication_status || !pubSet.has(n.publication_status))) continue;
        noticeMask[i] = 1;
      }
    }

    // 2. Provenance filter
    const provSet = f.provenances.length > 0 ? new Set(f.provenances) : null;

    // 3. Name filter (direct personMask for exact/prefix/contains -> 0 boot dedup; lazy dedup for smart/pinyin/fuzzy)
    const nameQ = f.name.trim();
    let personMask: Uint8Array | null = null;
    let nameMask: Uint8Array | null = null;
    if (nameQ) {
      const pNames = d.personRecordNames;
      if (f.nameMode === "exact") {
        personMask = new Uint8Array(pNames.length);
        let hits = 0;
        for (let pid = 1; pid < pNames.length; pid++) {
          if (pNames[pid] === nameQ) {
            personMask[pid] = 1;
            hits++;
          }
        }
        if (hits === 0) return { partList: [], matches: [] };
      } else if (f.nameMode === "prefix") {
        personMask = new Uint8Array(pNames.length);
        let hits = 0;
        for (let pid = 1; pid < pNames.length; pid++) {
          if (pNames[pid].startsWith(nameQ)) {
            personMask[pid] = 1;
            hits++;
          }
        }
        if (hits === 0) return { partList: [], matches: [] };
      } else if (
        f.nameMode === "smart" ||
        f.nameMode === "initials" ||
        f.nameMode === "pinyin" ||
        f.nameMode === "fuzzy"
      ) {
        d.ensureDeduplicatedNames(this.partitions);
        const res = buildNameMatchMask(d.names, nameQ, f.nameMode);
        if (res.hits === 0) return { partList: [], matches: [] };
        nameMask = res.mask;
      } else {
        const needle = nameQ.toLowerCase();
        personMask = new Uint8Array(pNames.length);
        let hits = 0;
        for (let pid = 1; pid < pNames.length; pid++) {
          if (pNames[pid].toLowerCase().includes(needle)) {
            personMask[pid] = 1;
            hits++;
          }
        }
        if (hits === 0) return { partList: [], matches: [] };
      }
    }

    // 4. School filter (O(1) schoolNameToId map lookup)
    let schoolExactId = -1;
    let schoolMask: Uint8Array | null = null;
    if (f.schools.length > 0) {
      schoolMask = new Uint8Array(d.schools.length);
      let hits = 0;
      for (const s of f.schools) {
        const id = d.schoolNameToId.get(s) ?? -1;
        if (id > 0) {
          schoolMask[id] = 1;
          hits++;
        }
      }
      if (hits === 0) return { partList: [], matches: [] };
    } else {
      const schoolQ = f.school.trim();
      if (schoolQ) {
        if (f.schoolExact) {
          schoolExactId = d.schoolNameToId.get(schoolQ) ?? -1;
          if (schoolExactId === -1) return { partList: [], matches: [] };
        } else {
          const needle = schoolQ.toLowerCase();
          schoolMask = new Uint8Array(d.schools.length);
          let hits = 0;
          for (let i = 1; i < d.schools.length; i++) {
            if (d.schools[i].toLowerCase().includes(needle)) {
              schoolMask[i] = 1;
              hits++;
            }
          }
          if (hits === 0) return { partList: [], matches: [] };
        }
      }
    }

    // 5. Region filter
    let regionMask: Uint8Array | null = null;
    if (f.regions.length > 0) {
      const regSet = new Set(f.regions);
      regionMask = new Uint8Array(d.regions.length);
      let hits = 0;
      for (let i = 1; i < d.regions.length; i++) {
        if (regSet.has(d.regions[i])) {
          regionMask[i] = 1;
          hits++;
        }
      }
      if (hits === 0) return { partList: [], matches: [] };
    }

    // 6. Award level filter
    let awardMask: Uint8Array | null = null;
    if (f.awardLevels.length > 0) {
      awardMask = new Uint8Array(4);
      for (const v of f.awardLevels) {
        if (v === "none") awardMask[0] = 1;
        else {
          const n = parseInt(v, 10);
          if (n >= 1 && n <= 3) awardMask[n] = 1;
        }
      }
    }

    // 7. Result / Province Award keyword
    const resKw = f.resultKeyword.trim().toLowerCase();
    let resultMask: Uint8Array | null = null;
    let paMask: Uint8Array | null = null;
    if (resKw) {
      resultMask = new Uint8Array(d.results.length);
      paMask = new Uint8Array(d.provinceAwards.length);
      let hits = 0;
      for (let i = 1; i < d.results.length; i++) {
        if (d.results[i].toLowerCase().includes(resKw)) {
          resultMask[i] = 1;
          hits++;
        }
      }
      for (let i = 1; i < d.provinceAwards.length; i++) {
        if (d.provinceAwards[i].toLowerCase().includes(resKw)) {
          paMask[i] = 1;
          hits++;
        }
      }
      if (hits === 0) return { partList: [], matches: [] };
    }

    // 8. Grade keyword
    const gradeKw = f.grade.trim().toLowerCase();
    let gradeMask: Uint8Array | null = null;
    if (gradeKw) {
      gradeMask = new Uint8Array(d.grades.length);
      let hits = 0;
      for (let i = 1; i < d.grades.length; i++) {
        if (d.grades[i].toLowerCase().includes(gradeKw)) {
          gradeMask[i] = 1;
          hits++;
        }
      }
      if (hits === 0) return { partList: [], matches: [] };
    }

    // 9. Score, rank, participant_code
    const sMin = parseFloat(f.scoreMin);
    const hasSMin = !Number.isNaN(sMin);
    const sMax = parseFloat(f.scoreMax);
    const hasSMax = !Number.isNaN(sMax);
    const rMax = parseInt(f.rankMax, 10);
    const hasRMax = !Number.isNaN(rMax) && rMax > 0;
    const codePrefix = f.participantCode.trim().toLowerCase();

    // 10. Scan selected subject partitions
    const partList: SubjectPartition[] = [];
    for (const s of activeSubjects) {
      const p = this.partitions.get(s);
      if (p) partList.push(p);
    }

    const matches: number[] = [];
    const nsMap = d.noticeSourceMap;

    for (let pIdx = 0; pIdx < partList.length; pIdx++) {
      const p = partList[pIdx];
      const n = p.count;
      const baseRef = pIdx * 2097152; // 2^21 (> 2M rows per partition)

      const noticeIdxArr = p.noticeIdx;
      const sourceIndexArr = p.sourceIndex;
      const personIdArr = p.personEntityId;
      const nameIdArr = p.nameId;
      const schoolIdArr = p.schoolId;
      const regionIdArr = p.regionId;
      const awardArr = p.awardLevel;
      const gradeIdArr = p.gradeId;
      const resultIdArr = p.resultId;
      const paIdArr = p.provinceAwardId;
      const scoreArr = p.score;
      const rankArr = p.rank;
      const pcMap = p.participantCode;

      for (let i = 0; i < n; i++) {
        if (personMask && !personMask[personIdArr[i]]) continue;
        if (nameMask && !nameMask[nameIdArr[i]]) continue;

        if (schoolExactId !== -1 && schoolIdArr[i] !== schoolExactId) continue;
        if (schoolMask && !schoolMask[schoolIdArr[i]]) continue;

        if (regionMask && !regionMask[regionIdArr[i]]) continue;
        if (awardMask && !awardMask[awardArr[i]]) continue;

        if (noticeMask && !noticeMask[noticeIdxArr[i]]) continue;
        if (gradeMask && !gradeMask[gradeIdArr[i]]) continue;
        if (resultMask && !resultMask[resultIdArr[i]] && !paMask![paIdArr[i]]) continue;

        if (hasSMin || hasSMax) {
          const sc = scoreArr[i];
          if (Number.isNaN(sc)) continue;
          if (hasSMin && sc < sMin) continue;
          if (hasSMax && sc > sMax) continue;
        }
        if (hasRMax) {
          const rk = rankArr[i];
          if (rk === 0 || rk > rMax) continue;
        }
        if (codePrefix) {
          const pc = pcMap.get(i);
          if (!pc || !pc.toLowerCase().startsWith(codePrefix)) continue;
        }
        if (provSet) {
          const ns = nsMap.get((noticeIdxArr[i] << 8) | sourceIndexArr[i]);
          if (!ns || !provSet.has(ns.provenance)) continue;
        }

        matches.push(baseRef + i);
      }
    }

    return { partList, matches };
  }

  search(f: SearchFilters): SearchResult {
    const t0 = performance.now();
    const d = this.dicts;
    if (!d) {
      throw new Error("列存引擎尚未初始化完成，请稍候重试。");
    }

    const { partList, matches } = this.scanMatches(f);
    const total = matches.length;
    if (total === 0) {
      return { total: 0, personTotal: 0, rows: [], elapsedMs: Math.round(performance.now() - t0) };
    }

    // Count distinct resolved persons in matched rows
    let personTotal = 0;
    const maxPeId = d.personEntityUids.length;
    if (total < 20000) {
      const seenPe = new Set<number>();
      for (let k = 0; k < total; k++) {
        const ref = matches[k];
        const peId = partList[Math.floor(ref / 2097152)].personEntityId[ref & 2097151];
        if (peId > 0) seenPe.add(peId);
        else personTotal++;
      }
      personTotal += seenPe.size;
    } else {
      const seenMask = new Uint8Array(maxPeId);
      for (let k = 0; k < total; k++) {
        const ref = matches[k];
        const peId = partList[Math.floor(ref / 2097152)].personEntityId[ref & 2097151];
        if (peId > 0) {
          if (seenMask[peId] === 0) {
            seenMask[peId] = 1;
            personTotal++;
          }
        } else {
          personTotal++;
        }
      }
    }

    const notices = d.notices;

    // 11. Sort matches (matching SQL NULLS LAST semantics exactly)
    const offset = Math.max(0, (f.page - 1) * f.pageSize);
    const limit = offset + f.pageSize;
    const sort: SortKey = f.sort;

    const cmp = (aRef: number, bRef: number): number => {
      const aP = partList[Math.floor(aRef / 2097152)];
      const aI = aRef & 2097151;
      const bP = partList[Math.floor(bRef / 2097152)];
      const bI = bRef & 2097151;

      const aNotice = notices[aP.noticeIdx[aI]];
      const bNotice = notices[bP.noticeIdx[bI]];
      const aY = aNotice.year;
      const bY = bNotice.year;
      const aAw = aP.awardLevel[aI] || 99;
      const bAw = bP.awardLevel[bI] || 99;
      const aRk = aP.rank[aI] || 999999;
      const bRk = bP.rank[bI] || 999999;

      switch (sort) {
        case "points_desc": {
          const aRes = aP.resultId[aI] > 0 ? d.results[aP.resultId[aI]] : null;
          const bRes = bP.resultId[bI] > 0 ? d.results[bP.resultId[bI]] : null;
          const aPts = computeRecordPoints(
            aNotice.subject,
            aNotice.series,
            aNotice.stage,
            aNotice.record_type,
            aP.awardLevel[aI] || null,
            aRes
          );
          const bPts = computeRecordPoints(
            bNotice.subject,
            bNotice.series,
            bNotice.stage,
            bNotice.record_type,
            bP.awardLevel[bI] || null,
            bRes
          );
          if (aPts !== bPts) return bPts - aPts;
          const ay = aY ?? -999999;
          const by = bY ?? -999999;
          if (ay !== by) return by - ay;
          if (aAw !== bAw) return aAw - bAw;
          return aRk - bRk;
        }
        case "year_asc": {
          const ay = aY ?? 999999;
          const by = bY ?? 999999;
          if (ay !== by) return ay - by;
          if (aAw !== bAw) return aAw - bAw;
          return aRk - bRk;
        }
        case "rank_asc": {
          if (aRk !== bRk) return aRk - bRk;
          const ay = aY ?? -999999;
          const by = bY ?? -999999;
          if (ay !== by) return by - ay;
          return aAw - bAw;
        }
        case "score_desc": {
          const aS = aP.score[aI];
          const bS = bP.score[bI];
          const aNull = Number.isNaN(aS);
          const bNull = Number.isNaN(bS);
          if (aNull !== bNull) return aNull ? 1 : -1;
          if (!aNull && aS !== bS) return bS - aS;
          const ay = aY ?? -999999;
          const by = bY ?? -999999;
          if (ay !== by) return by - ay;
          return aAw - bAw;
        }
        case "name_asc": {
          const aN = d.personRecordNames[aP.personEntityId[aI]] || "";
          const bN = d.personRecordNames[bP.personEntityId[bI]] || "";
          if (aN !== bN) {
            if (!aN) return 1;
            if (!bN) return -1;
            return aN < bN ? -1 : 1;
          }
          const ay = aY ?? -999999;
          const by = bY ?? -999999;
          return by - ay;
        }
        case "year_desc":
        default: {
          const ay = aY ?? -999999;
          const by = bY ?? -999999;
          if (ay !== by) return by - ay;
          if (aAw !== bAw) return aAw - bAw;
          if (aRk !== bRk) return aRk - bRk;
          if (aNotice.id !== bNotice.id) return bNotice.id - aNotice.id;
          return aP.rowNumber[aI] - bP.rowNumber[bI];
        }
      }
    };

    // Fast top-K partial selection when matches is huge and limit is small (e.g. default unfiltered page 1)
    let pageRefs: number[];
    if (matches.length > 5000 && limit <= 1000) {
      pageRefs = selectTopK(matches, limit, cmp).slice(offset, limit);
    } else {
      matches.sort(cmp);
      pageRefs = matches.slice(offset, limit);
    }

    const rows = pageRefs.map((ref) => {
      const p = partList[Math.floor(ref / 2097152)];
      return this.materializeRow(p, ref & 2097151);
    });

    return {
      total,
      personTotal,
      rows,
      elapsedMs: Math.round(performance.now() - t0),
    };
  }

  /**
   * Person-centric search: aggregates matched records by resolved person_id,
   * paginates by person (`peoplePerPage` people per page), and returns ALL
   * matched records for the people on the current page so each person's
   * timeline card is complete rather than truncated by record pagination.
   */
  searchPeople(f: SearchFilters, peoplePerPage = 25): SearchResult {
    const t0 = performance.now();
    const d = this.dicts;
    if (!d) {
      throw new Error("列存引擎尚未初始化完成，请稍候重试。");
    }

    const { partList, matches } = this.scanMatches(f);
    const total = matches.length;
    if (total === 0) {
      return { total: 0, personTotal: 0, rows: [], elapsedMs: Math.round(performance.now() - t0) };
    }

    const notices = d.notices;
    const nNotices = notices.length;
    // Precompute base points lookup table: noticeIdx * 5 + awardLevel (0..4)
    const ptsTable = new Float32Array(nNotices * 5);
    for (let ni = 0; ni < nNotices; ni++) {
      const n = notices[ni];
      const base = ni * 5;
      for (let aw = 0; aw <= 4; aw++) {
        ptsTable[base + aw] = computeRecordPoints(
          n.subject,
          n.series,
          n.stage,
          n.record_type,
          aw || null,
          null
        );
      }
    }

    const maxPeId = d.personEntityUids.length;
    const pCount = new Uint32Array(maxPeId);
    const pSumPts = new Float32Array(maxPeId);
    const pMaxPts = new Float32Array(maxPeId);
    const pMaxYear = new Int16Array(maxPeId);
    const pMinYear = new Int16Array(maxPeId);
    const pMinRank = new Uint32Array(maxPeId);
    const pMaxScore = new Float32Array(maxPeId);

    const matchedPeIds: number[] = [];

    for (let k = 0; k < total; k++) {
      const ref = matches[k];
      const p = partList[Math.floor(ref / 2097152)];
      const i = ref & 2097151;
      const peId = p.personEntityId[i];
      if (peId <= 0) continue;

      const nIdx = p.noticeIdx[i];
      const aw = p.awardLevel[i] <= 4 ? p.awardLevel[i] : 0;
      let pts = ptsTable[nIdx * 5 + aw];
      if (aw === 0 && p.resultId[i] > 0) {
        const n = notices[nIdx];
        pts = computeRecordPoints(
          n.subject,
          n.series,
          n.stage,
          n.record_type,
          null,
          d.results[p.resultId[i]]
        );
      }
      const yr = notices[nIdx].year ?? 0;
      const rk = p.rank[i];
      const sc = p.score[i];

      if (pCount[peId] === 0) {
        matchedPeIds.push(peId);
        pMaxYear[peId] = yr;
        pMinYear[peId] = yr > 0 ? yr : 32767;
        pMinRank[peId] = rk > 0 ? rk : 0xffffffff;
        pMaxScore[peId] = Number.isNaN(sc) ? -1e9 : sc;
      } else {
        if (yr > pMaxYear[peId]) pMaxYear[peId] = yr;
        if (yr > 0 && yr < pMinYear[peId]) pMinYear[peId] = yr;
        if (rk > 0 && rk < pMinRank[peId]) pMinRank[peId] = rk;
        if (!Number.isNaN(sc) && sc > pMaxScore[peId]) pMaxScore[peId] = sc;
      }
      pCount[peId]++;
      pSumPts[peId] += pts;
      if (pts > pMaxPts[peId]) pMaxPts[peId] = pts;
    }

    const personTotal = matchedPeIds.length;
    if (personTotal === 0) {
      return { total, personTotal: 0, rows: [], elapsedMs: Math.round(performance.now() - t0) };
    }

    const sort: SortKey = f.sort;
    const cmpPerson = (a: number, b: number): number => {
      switch (sort) {
        case "points_desc": {
          if (pSumPts[a] !== pSumPts[b]) return pSumPts[b] - pSumPts[a];
          if (pMaxPts[a] !== pMaxPts[b]) return pMaxPts[b] - pMaxPts[a];
          if (pMaxYear[a] !== pMaxYear[b]) return pMaxYear[b] - pMaxYear[a];
          return a - b;
        }
        case "year_asc": {
          if (pMinYear[a] !== pMinYear[b]) return pMinYear[a] - pMinYear[b];
          if (pSumPts[a] !== pSumPts[b]) return pSumPts[b] - pSumPts[a];
          return a - b;
        }
        case "rank_asc": {
          if (pMinRank[a] !== pMinRank[b]) return pMinRank[a] - pMinRank[b];
          if (pMaxYear[a] !== pMaxYear[b]) return pMaxYear[b] - pMaxYear[a];
          return pSumPts[b] - pSumPts[a];
        }
        case "score_desc": {
          if (pMaxScore[a] !== pMaxScore[b]) return pMaxScore[b] - pMaxScore[a];
          if (pMaxYear[a] !== pMaxYear[b]) return pMaxYear[b] - pMaxYear[a];
          return pSumPts[b] - pSumPts[a];
        }
        case "name_asc": {
          const an = d.personRecordNames[a] || "";
          const bn = d.personRecordNames[b] || "";
          if (an !== bn) {
            if (!an) return 1;
            if (!bn) return -1;
            return an < bn ? -1 : 1;
          }
          return pMaxYear[b] - pMaxYear[a];
        }
        case "year_desc":
        default: {
          if (pMaxYear[a] !== pMaxYear[b]) return pMaxYear[b] - pMaxYear[a];
          if (pSumPts[a] !== pSumPts[b]) return pSumPts[b] - pSumPts[a];
          return a - b;
        }
      }
    };

    const offset = Math.max(0, (f.page - 1) * peoplePerPage);
    const limit = offset + peoplePerPage;

    let pagePeIds: number[];
    if (matchedPeIds.length > 5000 && limit <= 1000) {
      pagePeIds = selectTopK(matchedPeIds, limit, cmpPerson).slice(offset, limit);
    } else {
      matchedPeIds.sort(cmpPerson);
      pagePeIds = matchedPeIds.slice(offset, limit);
    }

    const pagePeRank = new Map<number, number>();
    for (let idx = 0; idx < pagePeIds.length; idx++) {
      pagePeRank.set(pagePeIds[idx], idx);
    }

    // Collect all matched records belonging to the selected people on this page
    const buckets: RecordRow[][] = pagePeIds.map(() => []);
    for (let k = 0; k < total; k++) {
      const ref = matches[k];
      const p = partList[Math.floor(ref / 2097152)];
      const i = ref & 2097151;
      const rankIdx = pagePeRank.get(p.personEntityId[i]);
      if (rankIdx !== undefined) {
        buckets[rankIdx].push(this.materializeRow(p, i));
      }
    }

    const rows: RecordRow[] = [];
    for (const b of buckets) {
      for (const r of b) rows.push(r);
    }

    return {
      total,
      personTotal,
      rows,
      elapsedMs: Math.round(performance.now() - t0),
    };
  }

  // ==========================================================================
  // Notice Roster, Person Lookup, School Co-occurrence, Teammates
  // ==========================================================================

  getNoticeRoster(noticeId: number, limit = 2000): RecordRow[] {
    const d = this.dicts;
    if (!d) return [];
    const nIdx = d.noticeIdToIdx.get(noticeId);
    if (nIdx === undefined) return [];
    const notice = d.notices[nIdx];
    const p = this.partitions.get(notice.subject);
    if (!p) return [];
    const range = p.noticeRanges.get(nIdx);
    if (!range) return [];
    const [start, end] = range;
    const take = Math.min(end - start, limit);
    const out = new Array<RecordRow>(take);
    for (let k = 0; k < take; k++) {
      out[k] = this.materializeRow(p, start + k);
    }
    return out;
  }

  getPersonRecords(name: string, limit = 500): RecordRow[] {
    const d = this.dicts;
    if (!d || !name) return [];
    const matchingPeIds = new Set<number>();
    const pNames = d.personRecordNames;
    for (let pid = 1; pid < pNames.length; pid++) {
      if (pNames[pid] === name) matchingPeIds.add(pid);
    }
    if (matchingPeIds.size === 0) return [];

    const rows: RecordRow[] = [];
    for (const s of SUBJECTS) {
      const p = this.partitions.get(s);
      if (!p) continue;
      const arr = p.personEntityId;
      for (let i = 0; i < p.count; i++) {
        if (matchingPeIds.has(arr[i])) {
          rows.push(this.materializeRow(p, i));
        }
      }
    }
    rows.sort((a, b) => (b.year ?? -999999) - (a.year ?? -999999));
    return rows.slice(0, limit);
  }

  getSchoolRecords(schoolNames: string[], limit = 15000): RecordRow[] {
    const d = this.dicts;
    if (!d || schoolNames.length === 0) return [];

    const schoolIds = new Set<number>();
    for (const name of schoolNames) {
      const sid = d.schoolNameToId.get(name) ?? -1;
      if (sid > 0) schoolIds.add(sid);
    }
    if (schoolIds.size === 0) return [];

    const rows: RecordRow[] = [];
    for (const s of SUBJECTS) {
      const p = this.partitions.get(s);
      if (!p) continue;
      const sch = p.schoolId;
      for (let i = 0; i < p.count; i++) {
        if (schoolIds.has(sch[i])) {
          rows.push(this.materializeRow(p, i));
        }
      }
    }
    rows.sort((a, b) => {
      const ay = a.year ?? -999999;
      const by = b.year ?? -999999;
      if (ay !== by) return by - ay;
      const aa = a.award_level ?? 99;
      const ba = b.award_level ?? 99;
      if (aa !== ba) return aa - ba;
      return (a.rank ?? 999999) - (b.rank ?? 999999);
    });
    return rows.slice(0, limit);
  }

  getSubjectYearStats(): {
    year: number;
    subject: SubjectId;
    notices: number;
    records: number;
    award1: number;
    award2: number;
    award3: number;
    schools: number;
    series: string[];
  }[] {
    const d = this.dicts;
    if (!d) return [];

    type Bucket = {
      year: number;
      subject: SubjectId;
      notices: number;
      records: number;
      award1: number;
      award2: number;
      award3: number;
      schoolIds: Set<number>;
      seriesSet: Set<string>;
    };

    const map = new Map<string, Bucket>();
    const getOrCreate = (year: number, subject: SubjectId): Bucket => {
      const key = `${year}::${subject}`;
      let b = map.get(key);
      if (!b) {
        b = {
          year,
          subject,
          notices: 0,
          records: 0,
          award1: 0,
          award2: 0,
          award3: 0,
          schoolIds: new Set<number>(),
          seriesSet: new Set<string>(),
        };
        map.set(key, b);
      }
      return b;
    };

    for (const n of d.notices) {
      if (n.year === null) continue;
      const b = getOrCreate(n.year, n.subject);
      b.notices += 1;
      if (n.series) b.seriesSet.add(n.series.toUpperCase());
    }

    for (const s of SUBJECTS) {
      const p = this.partitions.get(s);
      if (!p) continue;
      const nIdxArr = p.noticeIdx;
      const awArr = p.awardLevel;
      const schArr = p.schoolId;
      for (let i = 0; i < p.count; i++) {
        const notice = d.notices[nIdxArr[i]];
        if (!notice || notice.year === null) continue;
        const b = getOrCreate(notice.year, s);
        b.records += 1;
        const aw = awArr[i];
        if (aw === 1) b.award1 += 1;
        else if (aw === 2) b.award2 += 1;
        else if (aw === 3) b.award3 += 1;
        const sid = schArr[i];
        if (sid > 0) b.schoolIds.add(sid);
      }
    }

    return Array.from(map.values())
      .map((b) => ({
        year: b.year,
        subject: b.subject,
        notices: b.notices,
        records: b.records,
        award1: b.award1,
        award2: b.award2,
        award3: b.award3,
        schools: b.schoolIds.size,
        series: Array.from(b.seriesSet).sort(),
      }))
      .sort((a, b) => b.year - a.year || a.subject.localeCompare(b.subject));
  }

  getSchoolCoOccurrence(
    targetSchool: string,
    targetRegion: string
  ): { school: string; region: string; shared: number; total: number }[] {
    const d = this.dicts;
    if (!d) return [];
    const targetSchoolId = d.schoolNameToId.get(targetSchool) ?? -1;
    if (targetSchoolId <= 0) return [];

    let targetRegionId = -1;
    if (targetRegion) {
      targetRegionId = d.regions.indexOf(targetRegion);
    }

    const pNames = d.personRecordNames;
    // 1. Collect (name, regionId) pairs for targetSchool
    const targetNames = new Set<string>();
    const targetNameRegion = new Map<string, Set<number>>();
    for (const s of SUBJECTS) {
      const p = this.partitions.get(s);
      if (!p) continue;
      const sch = p.schoolId;
      const pe = p.personEntityId;
      const reg = p.regionId;
      for (let i = 0; i < p.count; i++) {
        if (sch[i] === targetSchoolId) {
          const nm = pNames[pe[i]];
          if (!nm) continue;
          targetNames.add(nm);
          let rSet = targetNameRegion.get(nm);
          if (!rSet) {
            rSet = new Set<number>();
            targetNameRegion.set(nm, rSet);
          }
          rSet.add(reg[i]);
        }
      }
    }
    if (targetNames.size === 0) return [];

    // 2. Scan all rows for matching names in other schools
    const stats = new Map<
      number,
      { names: Set<string>; total: number; maxRegion: string }
    >();
    for (const s of SUBJECTS) {
      const p = this.partitions.get(s);
      if (!p) continue;
      const sch = p.schoolId;
      const pe = p.personEntityId;
      const reg = p.regionId;
      for (let i = 0; i < p.count; i++) {
        const nm = pNames[pe[i]];
        if (!nm || !targetNames.has(nm)) continue;
        const sid = sch[i];
        if (sid === 0 || sid === targetSchoolId) continue;
        const rid = reg[i];
        if (targetRegionId > 0 && rid !== targetRegionId) continue;
        const allowedRegions = targetNameRegion.get(nm)!;
        if (!allowedRegions.has(0) && !allowedRegions.has(rid)) continue;

        let st = stats.get(sid);
        if (!st) {
          st = { names: new Set(), total: 0, maxRegion: "" };
          stats.set(sid, st);
        }
        st.names.add(nm);
        st.total += 1;
        const rName = rid > 0 ? d.regions[rid] : "";
        if (rName > st.maxRegion) st.maxRegion = rName;
      }
    }

    const out: { school: string; region: string; shared: number; total: number }[] = [];
    for (const [sid, st] of stats) {
      if (st.names.size >= 3) {
        out.push({
          school: d.schools[sid],
          region: st.maxRegion,
          shared: st.names.size,
          total: st.total,
        });
      }
    }
    out.sort((a, b) => b.shared - a.shared);
    return out.slice(0, 8);
  }

  getPersonTeammates(
    noticeIds: number[],
    schools: string[],
    excludeName: string,
    limit = 7
  ): { name: string; school: string; region: string; sharedNotices: number }[] {
    const d = this.dicts;
    if (!d || noticeIds.length === 0 || schools.length === 0) return [];

    const schoolIds = new Set<number>();
    for (const s of schools) {
      const id = d.schoolNameToId.get(s) ?? -1;
      if (id > 0) schoolIds.add(id);
    }
    if (schoolIds.size === 0) return [];

    const pNames = d.personRecordNames;
    const minShared = noticeIds.length >= 3 ? 2 : 1;
    const stats = new Map<
      string,
      { notices: Set<number>; total: number; school: string; region: string }
    >();

    for (const nid of noticeIds.slice(0, 40)) {
      const nIdx = d.noticeIdToIdx.get(nid);
      if (nIdx === undefined) continue;
      const p = this.partitions.get(d.notices[nIdx].subject);
      if (!p) continue;
      const range = p.noticeRanges.get(nIdx);
      if (!range) continue;

      const [start, end] = range;
      const sch = p.schoolId;
      const pe = p.personEntityId;
      const reg = p.regionId;
      for (let i = start; i < end; i++) {
        const sid = sch[i];
        if (!schoolIds.has(sid)) continue;
        const nm = pNames[pe[i]];
        if (!nm || nm === excludeName) continue;

        let st = stats.get(nm);
        if (!st) {
          st = { notices: new Set(), total: 0, school: "", region: "" };
          stats.set(nm, st);
        }
        st.notices.add(nIdx);
        st.total += 1;
        const sName = d.schools[sid];
        if (sName > st.school) st.school = sName;
        const rName = reg[i] > 0 ? d.regions[reg[i]] : "";
        if (rName > st.region) st.region = rName;
      }
    }

    const out: {
      name: string;
      school: string;
      region: string;
      sharedNotices: number;
      total: number;
    }[] = [];
    for (const [nm, st] of stats) {
      if (st.notices.size >= minShared) {
        out.push({
          name: nm,
          school: st.school,
          region: st.region,
          sharedNotices: st.notices.size,
          total: st.total,
        });
      }
    }
    out.sort((a, b) => b.sharedNotices - a.sharedNotices || b.total - a.total);
    return out.slice(0, limit).map(({ name, school, region, sharedNotices }) => ({
      name,
      school,
      region,
      sharedNotices,
    }));
  }

  /** O(1) lookup of a resolved person's estimated graduation cohort year. */
  getPersonCohort(personUid?: string | null): number | null {
    const d = this.dicts;
    if (!d || !personUid) return null;
    const peId = d.resolvePersonUid(personUid);
    if (!peId) return null;
    const cohort = d.personCohorts[peId];
    return cohort > 0 ? cohort : null;
  }

  /**
   * Look up a person's latest recorded non-empty grade across all subjects (cached by personUid).
   * Useful when a search result page only contains records without a grade column (e.g. IMO/IOI).
   */
  getPersonLatestRecordedGrade(personUid?: string | null): { grade: string; year: number | null } | null {
    const d = this.dicts;
    if (!d || !personUid) return null;
    const cached = this.personLatestGradeCache.get(personUid);
    if (cached !== undefined) return cached;

    const peId = d.resolvePersonUid(personUid);
    if (!peId) {
      this.personLatestGradeCache.set(personUid, null);
      return null;
    }

    let bestGrade = "";
    let bestYear = -1;
    for (const s of SUBJECTS) {
      const p = this.partitions.get(s);
      if (!p) continue;
      const peArr = p.personEntityId;
      const gradeArr = p.gradeId;
      const noticeArr = p.noticeIdx;
      for (let i = 0; i < p.count; i++) {
        if (peArr[i] === peId) {
          const gid = gradeArr[i];
          if (gid > 0) {
            const g = d.grades[gid]?.trim();
            if (g) {
              const yr = d.notices[noticeArr[i]]?.year ?? -1;
              if (yr > bestYear) {
                bestYear = yr;
                bestGrade = g;
              }
            }
          }
        }
      }
    }

    const res = bestGrade ? { grade: bestGrade, year: bestYear > 0 ? bestYear : null } : null;
    this.personLatestGradeCache.set(personUid, res);
    return res;
  }

  /** Fast lookup of all records for a resolved person entity UID (p_xxxxxxxx). */
  getPersonRecordsByUid(personUid: string, limit = 1000, nameHint?: string): RecordRow[] {
    const d = this.dicts;
    if (!d) return [];
    const peId = d.resolvePersonUid(personUid, nameHint);
    if (!peId) return [];
    const out: RecordRow[] = [];
    for (const s of SUBJECTS) {
      const p = this.partitions.get(s);
      if (!p) continue;
      const peArr = p.personEntityId;
      for (let i = 0; i < p.count; i++) {
        if (peArr[i] === peId) {
          out.push(this.materializeRow(p, i));
          if (out.length >= limit) break;
        }
      }
      if (out.length >= limit) break;
    }
    out.sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || (a.award_level ?? 99) - (b.award_level ?? 99));
    return out;
  }

  /** Fast lookup of all records for a resolved school entity UID (s_xxxxxxxx). */
  getSchoolRecordsByUid(schoolUid: string, limit = 15000): RecordRow[] {
    const d = this.dicts;
    if (!d) return [];
    const seId = d.resolveSchoolUid(schoolUid);
    if (!seId) return [];
    const out: RecordRow[] = [];
    for (const s of SUBJECTS) {
      const p = this.partitions.get(s);
      if (!p) continue;
      const seArr = p.schoolEntityId;
      for (let i = 0; i < p.count; i++) {
        if (seArr[i] === seId) {
          out.push(this.materializeRow(p, i));
          if (out.length >= limit) break;
        }
      }
      if (out.length >= limit) break;
    }
    out.sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || (a.award_level ?? 99) - (b.award_level ?? 99));
    return out;
  }
}

/** O(N log K) bounded max-heap top-K selection so huge unfiltered queries sort in ~10ms. */
function selectTopK(
  arr: number[],
  k: number,
  cmp: (a: number, b: number) => number
): number[] {
  const heap: number[] = [];
  const siftUp = (idx: number) => {
    while (idx > 0) {
      const parent = (idx - 1) >>> 1;
      // Max-heap: keep the WORST element at heap[0]
      if (cmp(heap[idx], heap[parent]) > 0) {
        const tmp = heap[idx];
        heap[idx] = heap[parent];
        heap[parent] = tmp;
        idx = parent;
      } else break;
    }
  };
  const siftDown = (idx: number) => {
    const len = heap.length;
    while (true) {
      const left = idx * 2 + 1;
      const right = left + 1;
      let largest = idx;
      if (left < len && cmp(heap[left], heap[largest]) > 0) largest = left;
      if (right < len && cmp(heap[right], heap[largest]) > 0) largest = right;
      if (largest === idx) break;
      const tmp = heap[idx];
      heap[idx] = heap[largest];
      heap[largest] = tmp;
      idx = largest;
    }
  };

  for (let i = 0; i < arr.length; i++) {
    const val = arr[i];
    if (heap.length < k) {
      heap.push(val);
      siftUp(heap.length - 1);
    } else if (cmp(val, heap[0]) < 0) {
      heap[0] = val;
      siftDown(0);
    }
  }
  heap.sort(cmp);
  return heap;
}

export const columnarEngine = new ColumnarEngine();
