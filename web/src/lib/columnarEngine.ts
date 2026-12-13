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
import { applyScoringRules, computeBasePoints } from "./scoring";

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
  { fileName: "dicts.odb.gz", label: "词典与公告元数据", subject: null },
  { fileName: "records_math.odb.gz", label: "数学记录", subject: "math" },
  { fileName: "records_physics.odb.gz", label: "物理记录", subject: "physics" },
  { fileName: "records_chemistry.odb.gz", label: "化学记录", subject: "chemistry" },
  { fileName: "records_biology.odb.gz", label: "生物记录", subject: "biology" },
  { fileName: "records_informatics.odb.gz", label: "信息记录", subject: "informatics" },
];

const CACHE_PREFIX = "olympiad-db-odb-";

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
    { id: "parquet", label: "并行载入并解压高压缩列存分区 (.odb.gz)", status: "pending" },
    { id: "views", label: "构建内存列存索引", status: "pending" },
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

function isOdb1Magic(buf: Uint8Array): boolean {
  return (
    buf.byteLength >= 6 &&
    buf[0] === 0x4f &&
    buf[1] === 0x44 &&
    buf[2] === 0x42 &&
    buf[3] === 0x31
  );
}

function isGzipMagic(buf: Uint8Array): boolean {
  return buf.byteLength >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

/** Decompress gzip bytes using native browser DecompressionStream (C++/SIMD). */
async function gunzip(compressed: Uint8Array): Promise<Uint8Array> {
  if (isOdb1Magic(compressed)) {
    return compressed;
  }
  if (!isGzipMagic(compressed)) {
    throw new Error("分区文件头无效（非 gzip / ODB1 数据），请重试加载");
  }
  if (typeof DecompressionStream === "undefined") {
    throw new Error("当前浏览器不支持 DecompressionStream，请升级浏览器后重试。");
  }
  const ds = new DecompressionStream("gzip");
  const writer = ds.writable.getWriter();
  writer.write(compressed as unknown as BufferSource);
  writer.close();

  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

// ============================================================================
// ODB1 Binary Decoders
// ============================================================================

const utf8Decoder = new TextDecoder("utf-8");

function readU32(buf: Uint8Array, pos: number): number {
  return (
    (buf[pos] |
      (buf[pos + 1] << 8) |
      (buf[pos + 2] << 16) |
      (buf[pos + 3] << 24)) >>>
    0
  );
}

function decodeDeltaZigzagUvarint(
  buf: Uint8Array,
  start: number,
  byteLen: number,
  count: number,
  target: Uint16Array | Uint32Array
): void {
  let pos = start;
  const end = start + byteLen;
  let prev = 0;
  for (let i = 0; i < count && pos < end; i++) {
    let u = 0;
    let shift = 0;
    while (true) {
      const b = buf[pos++];
      u |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
    }
    const d = (u >>> 1) ^ -(u & 1);
    prev += d;
    target[i] = prev;
  }
}

function decodeDeltaUvarint(
  buf: Uint8Array,
  start: number,
  byteLen: number,
  count: number
): Uint32Array {
  const out = new Uint32Array(count);
  let pos = start;
  const end = start + byteLen;
  let prev = 0;
  for (let i = 0; i < count && pos < end; i++) {
    let d = 0;
    let shift = 0;
    while (true) {
      const b = buf[pos++];
      d |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
    }
    prev += d;
    out[i] = prev;
  }
  return out;
}

function decodeFrontCodedStrings(
  buf: Uint8Array,
  start: number
): { values: string[]; nextPos: number } {
  const count = readU32(buf, start);
  let pos = start + 4;
  // 1-based dictionary: index 0 is "" (unused / NULL sentinel)
  const values = new Array<string>(count + 1);
  values[0] = "";

  let prevBuf = new Uint8Array(256);
  let prevLen = 0;

  for (let i = 1; i <= count; i++) {
    const prefixLen = buf[pos++];
    let sufLen = 0;
    let shift = 0;
    while (true) {
      const b = buf[pos++];
      sufLen |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
    }
    const fullLen = prefixLen + sufLen;
    if (fullLen > prevBuf.length) {
      const next = new Uint8Array(Math.max(fullLen, prevBuf.length * 2));
      next.set(prevBuf.subarray(0, prevLen), 0);
      prevBuf = next;
    }
    prevBuf.set(buf.subarray(pos, pos + sufLen), prefixLen);
    pos += sufLen;
    prevLen = fullLen;
    values[i] = utf8Decoder.decode(prevBuf.subarray(0, fullLen));
  }

  return { values, nextPos: pos };
}

function decodeNewlineDict(buf: Uint8Array, start: number, byteLen: number): string[] {
  if (byteLen === 0) return [""];
  const text = utf8Decoder.decode(buf.subarray(start, start + byteLen));
  const parts = text.split("\n");
  const out = new Array<string>(parts.length + 1);
  out[0] = "";
  for (let i = 0; i < parts.length; i++) {
    out[i + 1] = parts[i];
  }
  return out;
}

function decodeBytePlanesU16(
  buf: Uint8Array,
  start: number,
  n: number
): { arr: Uint16Array | Uint32Array; nextPos: number } {
  const width = buf[start];
  const p0 = start + 1;
  if (width === 2) {
    const arr = new Uint16Array(n);
    const p1 = p0 + n;
    for (let i = 0; i < n; i++) {
      arr[i] = buf[p0 + i] | (buf[p1 + i] << 8);
    }
    return { arr, nextPos: p0 + 2 * n };
  }
  const arr = new Uint32Array(n);
  const p1 = p0 + n;
  const p2 = p1 + n;
  for (let i = 0; i < n; i++) {
    arr[i] = buf[p0 + i] | (buf[p1 + i] << 8) | (buf[p2 + i] << 16);
  }
  return { arr, nextPos: p0 + 3 * n };
}

function decodeBytePlanesU32(
  buf: Uint8Array,
  start: number,
  n: number
): { arr: Uint32Array; nextPos: number } {
  const width = buf[start];
  const p0 = start + 1;
  const arr = new Uint32Array(n);
  if (width === 2) {
    const p1 = p0 + n;
    for (let i = 0; i < n; i++) {
      arr[i] = buf[p0 + i] | (buf[p1 + i] << 8);
    }
    return { arr, nextPos: p0 + 2 * n };
  }
  const p1 = p0 + n;
  const p2 = p1 + n;
  for (let i = 0; i < n; i++) {
    arr[i] = buf[p0 + i] | (buf[p1 + i] << 8) | (buf[p2 + i] << 16);
  }
  return { arr, nextPos: p0 + 3 * n };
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

export interface ScoringRulesConfig {
  refYear: number;
  defaultDecay: number;
  worldOlympiads: string[];
  continentalOlympiads: string[];
  specialSeries: string[];
  eventInfo?: Record<string, number>;
  sameOverlap?: Record<string, number>;
  crossOverlap?: Record<string, number>;
}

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
  names: string[];
  /** ODB v2+: 1-based entity UID tables (0 = NULL) */
  schoolEntityUids: Uint32Array;
  personEntityUids: Uint32Array;
  schoolUidToEntityId: Map<string, number>;
  personUidToEntityId: Map<string, number>;
  /** ODB v3/v4: 1-based person columns, school lookup, resolved schools, rankings & scoring rules */
  personNameIds: Uint32Array;
  personCohorts: Uint16Array;
  schoolDictToEntityId: Uint16Array | Uint32Array;
  schoolRegionOverrideMap: Map<number, number>;
  schoolEntities: SchoolTuple[];
  rankings: RankingsData | null;
  scoringRules: ScoringRulesConfig | null;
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

function formatEntityUid(prefix: "s" | "p", u32: number): string {
  return `${prefix}_${(u32 >>> 0).toString(16).padStart(8, "0")}`;
}

function parseDictsPayload(buf: Uint8Array): DictsAndDims {
  if (
    buf[0] !== 0x4f ||
    buf[1] !== 0x44 ||
    buf[2] !== 0x42 ||
    buf[3] !== 0x31 ||
    buf[5] !== 0
  ) {
    throw new Error("无效的 dicts.odb.gz 文件头");
  }
  let pos = 6;
  const dimsLen = readU32(buf, pos);
  pos += 4;
  const dimsObj = JSON.parse(
    utf8Decoder.decode(buf.subarray(pos, pos + dimsLen))
  ) as {
    notices: unknown[][];
    sourceFiles: unknown[][];
    noticeSources: unknown[][];
    noticeIssues: unknown[][];
    sourceFileMirrors?: [number, number][];
    catalogErrors?: [number, string, string, string][];
    schoolsMeta?: unknown[][];
    schoolRegionOverrides?: [number, number, number][];
    schoolEntities?: SchoolTuple[];
    rankings?: RankingsData | null;
    scoringRules?: ScoringRulesConfig | null;
  };
  pos += dimsLen;

  const notices: RawNoticeRow[] = dimsObj.notices.map((r) => ({
    id: r[0] as number,
    url: r[1] as string,
    title: r[2] as string,
    subject: r[3] as SubjectId,
    series: (r[4] as string | null) ?? null,
    year: (r[5] as number | null) ?? null,
    edition: (r[6] as number | null) ?? null,
    stage: (r[7] as string | null) ?? null,
    record_type: (r[8] as string | null) ?? null,
    publisher: (r[9] as string | null) ?? null,
    region: (r[10] as string | null) ?? null,
    published_at: (r[11] as string | null) ?? null,
    publication_status: (r[12] as string | null) ?? null,
    catalog_url: (r[13] as string | null) ?? null,
    status: r[14] as string,
    data_file: (r[15] as string | null) ?? null,
    row_count: r[16] as number,
    retained_previous: r[17] as number,
  }));

  const noticeIdToIdx = new Map<number, number>();
  for (let i = 0; i < notices.length; i++) {
    noticeIdToIdx.set(notices[i].id, i);
  }

  const sourceFiles: RawSourceFileRow[] = dimsObj.sourceFiles.map((r) => ({
    id: r[0] as number,
    url: r[1] as string,
    archive_member: (r[2] as string) ?? "",
    file_name: (r[3] as string | null) ?? null,
    file_type: (r[4] as string | null) ?? null,
    processing_method: (r[5] as string) ?? "",
    processing_note: (r[6] as string) ?? "",
    method_basis: (r[7] as string | null) ?? null,
    reprint_page: (r[8] as string | null) ?? null,
    related_notice: (r[9] as string | null) ?? null,
    sha256: (r[10] as string | null) ?? null,
  }));

  const noticeSources: RawNoticeSourceRow[] = dimsObj.noticeSources.map((r) => ({
    noticeIdx: r[0] as number,
    sourceIndex: r[1] as number,
    sourceFileIdx: r[2] as number,
    label: (r[3] as string | null) ?? null,
    row_count: r[4] as number,
    source_note: (r[5] as string | null) ?? null,
    provenance: (r[6] as string) ?? "",
    reprint_url: (r[7] as string | null) ?? null,
    related_notice_url: (r[8] as string | null) ?? null,
  }));

  const noticeSourceMap = new Map<number, RawNoticeSourceRow>();
  for (const ns of noticeSources) {
    noticeSourceMap.set((ns.noticeIdx << 8) | ns.sourceIndex, ns);
  }

  const noticeIssues: RawNoticeIssueRow[] = dimsObj.noticeIssues.map((r) => ({
    id: r[0] as number,
    notice_id: r[1] as number,
    url: r[2] as string,
    archive_member: (r[3] as string | null) ?? null,
    category: r[4] as string,
    reason: r[5] as string,
  }));

  const readSmall = (): string[] => {
    const len = readU32(buf, pos);
    pos += 4;
    const arr = decodeNewlineDict(buf, pos, len);
    pos += len;
    return arr;
  };

  const regions = readSmall();
  const grades = readSmall();
  const results = readSmall();
  const provinceAwards = readSmall();

  const schoolsRes = decodeFrontCodedStrings(buf, pos);
  pos = schoolsRes.nextPos;
  const namesRes = decodeFrontCodedStrings(buf, pos);
  pos = namesRes.nextPos;

  const version = buf[4];
  let schoolEntityUids = new Uint32Array(1);
  let personEntityUids = new Uint32Array(1);
  let personNameIds = new Uint32Array(1);
  let personCohorts = new Uint16Array(1);
  let schoolDictToEntityId: Uint16Array | Uint32Array = new Uint16Array(1);
  const schoolUidToEntityId = new Map<string, number>();
  const personUidToEntityId = new Map<string, number>();
  const schoolRegionOverrideMap = new Map<number, number>();
  for (const [sDictId, rDictId, sid] of dimsObj.schoolRegionOverrides ?? []) {
    schoolRegionOverrideMap.set(sDictId * 65536 + rDictId, sid);
  }

  if (version >= 2 && pos + 8 <= buf.byteLength) {
    const sCount = readU32(buf, pos);
    pos += 4;
    schoolEntityUids = new Uint32Array(sCount + 1);
    if (sCount > 0) {
      const sView = new Uint32Array(buf.slice(pos, pos + sCount * 4).buffer);
      schoolEntityUids.set(sView, 1);
      pos += sCount * 4;
      for (let i = 1; i <= sCount; i++) {
        schoolUidToEntityId.set(formatEntityUid("s", schoolEntityUids[i]), i);
      }
    }
    const pCount = readU32(buf, pos);
    pos += 4;
    personEntityUids = new Uint32Array(pCount + 1);
    if (pCount > 0) {
      const pView = new Uint32Array(buf.slice(pos, pos + pCount * 4).buffer);
      personEntityUids.set(pView, 1);
      pos += pCount * 4;
      for (let i = 1; i <= pCount; i++) {
        personUidToEntityId.set(formatEntityUid("p", personEntityUids[i]), i);
      }
    }
    if (version >= 4 && pCount > 0 && pos < buf.byteLength) {
      const pnDec = decodeBytePlanesU32(buf, pos, pCount);
      personNameIds = new Uint32Array(pCount + 1);
      personNameIds.set(pnDec.arr, 1);
      pos = pnDec.nextPos;

      personCohorts = new Uint16Array(pCount + 1);
      for (let i = 0; i < pCount; i++) {
        const off = buf[pos + i];
        personCohorts[i + 1] = off > 0 ? 1900 + off : 0;
      }
      pos += pCount;

      const sDictCount = schoolsRes.values.length - 1;
      if (sDictCount > 0 && pos < buf.byteLength) {
        const sdDec = decodeBytePlanesU16(buf, pos, sDictCount);
        const out =
          sdDec.arr instanceof Uint32Array
            ? new Uint32Array(sDictCount + 1)
            : new Uint16Array(sDictCount + 1);
        out.set(sdDec.arr, 1);
        schoolDictToEntityId = out;
        pos = sdDec.nextPos;
      }
    } else if (version === 3 && pCount > 0 && pos < buf.byteLength) {
      const pnDec = decodeBytePlanesU32(buf, pos, pCount);
      personNameIds = new Uint32Array(pCount + 1);
      personNameIds.set(pnDec.arr, 1);
      pos = pnDec.nextPos;
    }
  }

  const schoolsMeta: RawSchoolMetaRow[] = (dimsObj.schoolsMeta ?? []).map((r, idx) => {
    if (version >= 4) {
      const id = idx + 1;
      const canonRef = r[0] as number | string;
      const canonical_name =
        typeof canonRef === "number" ? schoolsRes.values[canonRef] ?? "" : canonRef;
      const norm_name = r[1] as string;
      const regRef = r[2] as number | string;
      const region =
        typeof regRef === "number"
          ? regRef > 0
            ? regions[regRef] ?? null
            : null
          : regRef;
      const record_count = r[3] as number;
      const aliasRefs = (r[4] as (number | string)[]) ?? [];
      const aliases = aliasRefs.map((a) =>
        typeof a === "number" ? schoolsRes.values[a] ?? "" : a
      );
      return {
        id,
        uid: formatEntityUid("s", schoolEntityUids[id] ?? 0),
        canonical_name,
        norm_name,
        region,
        aliases_json: JSON.stringify(aliases),
        record_count,
      };
    }
    return {
      id: r[0] as number,
      uid: r[1] as string,
      canonical_name: r[2] as string,
      norm_name: r[3] as string,
      region: (r[4] as string | null) ?? null,
      aliases_json: r[5] as string,
      record_count: r[6] as number,
    };
  });

  const schoolEntities: SchoolTuple[] =
    dimsObj.schoolEntities ??
    schoolsMeta
      .map((s): SchoolTuple => [s.canonical_name, s.record_count, s.region ?? ""])
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

  return {
    notices,
    noticeIdToIdx,
    sourceFiles,
    noticeSources,
    noticeSourceMap,
    noticeIssues,
    sourceFileMirrors: dimsObj.sourceFileMirrors ?? [],
    catalogErrors: dimsObj.catalogErrors ?? [],
    schoolsMeta,
    regions,
    grades,
    results,
    provinceAwards,
    schools: schoolsRes.values,
    names: namesRes.values,
    schoolEntityUids,
    personEntityUids,
    schoolUidToEntityId,
    personUidToEntityId,
    personNameIds,
    personCohorts,
    schoolDictToEntityId,
    schoolRegionOverrideMap,
    schoolEntities,
    rankings: dimsObj.rankings ?? null,
    scoringRules: dimsObj.scoringRules ?? null,
  };
}

function parseRecordsPayload(
  subject: SubjectId,
  buf: Uint8Array
): SubjectPartition {
  if (
    buf[0] !== 0x4f ||
    buf[1] !== 0x44 ||
    buf[2] !== 0x42 ||
    buf[3] !== 0x31 ||
    buf[5] !== 1
  ) {
    throw new Error(`无效的 records_${subject}.odb.gz 文件头`);
  }
  const version = buf[4];
  const n = readU32(buf, 6);
  let pos = 10;

  const noticeIdx = new Uint16Array(n);
  const noticeLen = readU32(buf, pos);
  pos += 4;
  decodeDeltaZigzagUvarint(buf, pos, noticeLen, n, noticeIdx);
  pos += noticeLen;

  const rowNumber = new Uint32Array(n);
  const rowNumLen = readU32(buf, pos);
  pos += 4;
  decodeDeltaZigzagUvarint(buf, pos, rowNumLen, n, rowNumber);
  pos += rowNumLen;

  const sourceIndex = buf.slice(pos, pos + n);
  pos += n;

  const awardLevel = buf.slice(pos, pos + n);
  pos += n;

  const regionId = new Uint16Array(n);
  const regLen = readU32(buf, pos);
  pos += 4;
  decodeDeltaZigzagUvarint(buf, pos, regLen, n, regionId);
  pos += regLen;

  const gradeId = new Uint16Array(n);
  const grdLen = readU32(buf, pos);
  pos += 4;
  decodeDeltaZigzagUvarint(buf, pos, grdLen, n, gradeId);
  pos += grdLen;

  const resultId = new Uint16Array(n);
  const resLen = readU32(buf, pos);
  pos += 4;
  decodeDeltaZigzagUvarint(buf, pos, resLen, n, resultId);
  pos += resLen;

  const provinceAwardId = buf.slice(pos, pos + n);
  pos += n;

  const schDec = decodeBytePlanesU16(buf, pos, n);
  const schoolId = schDec.arr;
  pos = schDec.nextPos;

  let nameId: Uint32Array;
  if (version < 3) {
    const nameDec = decodeBytePlanesU32(buf, pos, n);
    nameId = nameDec.arr;
    pos = nameDec.nextPos;
  } else {
    // ODB v3: derived from dicts.personNameIds[personEntityId[i]] after dicts load
    nameId = new Uint32Array(n);
  }

  // Sparse score
  const score = new Float32Array(n);
  score.fill(NaN);
  const scCount = readU32(buf, pos);
  const scIdxLen = readU32(buf, pos + 4);
  pos += 8;
  if (scCount > 0) {
    const scIdxs = decodeDeltaUvarint(buf, pos, scIdxLen, scCount);
    pos += scIdxLen;
    // Copy to aligned buffer for Float32Array view
    const f32Bytes = buf.slice(pos, pos + scCount * 4);
    const f32Vals = new Float32Array(f32Bytes.buffer);
    pos += scCount * 4;
    for (let i = 0; i < scCount; i++) {
      score[scIdxs[i]] = f32Vals[i];
    }
  } else {
    pos += scIdxLen;
  }

  // Sparse rank
  const rank = new Uint32Array(n);
  const rkCount = readU32(buf, pos);
  const rkIdxLen = readU32(buf, pos + 4);
  const rkValLen = readU32(buf, pos + 8);
  pos += 12;
  if (rkCount > 0) {
    const rkIdxs = decodeDeltaUvarint(buf, pos, rkIdxLen, rkCount);
    pos += rkIdxLen;
    const rkVals = new Uint32Array(rkCount);
    decodeDeltaZigzagUvarint(buf, pos, rkValLen, rkCount, rkVals);
    pos += rkValLen;
    for (let i = 0; i < rkCount; i++) {
      rank[rkIdxs[i]] = rkVals[i];
    }
  } else {
    pos += rkIdxLen + rkValLen;
  }

  // Sparse participant_code
  const participantCode = new Map<number, string>();
  const pcCount = readU32(buf, pos);
  const pcIdxLen = readU32(buf, pos + 4);
  const pcStrLen = readU32(buf, pos + 8);
  pos += 12;
  if (pcCount > 0) {
    const pcIdxs = decodeDeltaUvarint(buf, pos, pcIdxLen, pcCount);
    pos += pcIdxLen;
    const pcStrs = utf8Decoder
      .decode(buf.subarray(pos, pos + pcStrLen))
      .split("\n");
    pos += pcStrLen;
    for (let i = 0; i < pcCount; i++) {
      participantCode.set(pcIdxs[i], pcStrs[i]);
    }
  } else {
    pos += pcIdxLen + pcStrLen;
  }

  // ODB v2/v3/v4: entity foreign keys (v4 derives schoolEntityId from (schoolId, regionId))
  let schoolEntityId: Uint16Array | Uint32Array = new Uint16Array(n);
  let personEntityId = new Uint32Array(n);
  if (version >= 4 && pos < buf.byteLength) {
    const peDec = decodeBytePlanesU32(buf, pos, n);
    personEntityId = peDec.arr;
    pos = peDec.nextPos;
  } else if (version >= 2 && pos < buf.byteLength) {
    const seDec = decodeBytePlanesU16(buf, pos, n);
    schoolEntityId = seDec.arr;
    pos = seDec.nextPos;
    const peDec = decodeBytePlanesU32(buf, pos, n);
    personEntityId = peDec.arr;
    pos = peDec.nextPos;
  }

  // Build contiguous notice ranges (rows are sorted by year DESC, notice_id, row_number)
  const noticeRanges = new Map<number, [number, number]>();
  let i = 0;
  while (i < n) {
    const nIdx = noticeIdx[i];
    const start = i;
    while (i < n && noticeIdx[i] === nIdx) i++;
    noticeRanges.set(nIdx, [start, i]);
  }

  return {
    subject,
    count: n,
    noticeIdx,
    rowNumber,
    sourceIndex,
    awardLevel,
    regionId,
    gradeId,
    resultId,
    provinceAwardId,
    schoolId,
    nameId,
    schoolEntityId,
    personEntityId,
    score,
    rank,
    participantCode,
    noticeRanges,
  };
}

// ============================================================================
// Binary Search on 1-based UTF-16 Sorted Dictionary
// ============================================================================

function binarySearchExact(dict: string[], target: string): number {
  let lo = 1;
  let hi = dict.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const v = dict[mid];
    if (v === target) return mid;
    if (v < target) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

function binarySearchPrefixRange(dict: string[], prefix: string): [number, number] {
  let lo = 1;
  let hi = dict.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (dict[mid] < prefix) lo = mid + 1;
    else hi = mid;
  }
  const start = lo;
  // Upper bound: find first string not starting with prefix
  let end = start;
  // Since prefix matches are contiguous in UTF-16 sorted order, binary search the end
  let rLo = start;
  let rHi = dict.length;
  while (rLo < rHi) {
    const mid = (rLo + rHi) >>> 1;
    if (dict[mid].startsWith(prefix)) rLo = mid + 1;
    else rHi = mid;
  }
  end = rLo;
  return [start, end];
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
      bundleName: "零 WASM 列存引擎",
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
      bytesByFile.set("dicts.odb.gz", manifest.totals.dictsBytes);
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

    // 2. Parallel download + native gunzip + unpack all 6 .odb.gz files
    let loaded = 0;
    let cacheHits = 0;
    const base = import.meta.env.BASE_URL;
    const dataHost = getHostFromUrl(`${base}data/bin/dicts.odb.gz`);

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
            ? `从本地缓存解压数据 (${loaded}/${DATA_SPECS.length})…`
            : `正在载入高压缩列存分区 (${loaded}/${DATA_SPECS.length} · ${formatBytes(totalBytesLoaded)})…`,
      });
    };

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
            if (isGzipMagic(cachedBuf) || isOdb1Magic(cachedBuf)) {
              hit = true;
              cacheHits += 1;
              compressed = cachedBuf;
              updateFile(fileName, {
                fromCache: true,
                bytesLoaded: compressed.byteLength,
                bytesTotal: Math.max(fallbackTotal, compressed.byteLength),
              });
            } else if (cache) {
              // Evict poisoned cache entry (e.g., dev SPA HTML fallback) and re-fetch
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
            if (
              cloneForCache &&
              cache &&
              (isGzipMagic(compressed) || isOdb1Magic(compressed))
            ) {
              cache.put(url, cloneForCache).catch(() => {});
            }
          }

          const byteLength = compressed.byteLength;
          updateFile(fileName, { status: "registering" });

          const raw = await gunzip(compressed);
          if (subject === null) {
            this.dicts = parseDictsPayload(raw);
            if (this.dicts.scoringRules) {
              applyScoringRules(this.dicts.scoringRules);
            }
          } else {
            this.partitions.set(subject, parseRecordsPayload(subject, raw));
          }

          loaded += 1;
          const elapsedMs = Math.max(1, Math.round(performance.now() - fileStart));
          this.log(
            `${fileName} ${hit ? "(缓存)" : "(网络)"} ${formatBytes(byteLength)} → ${formatBytes(raw.byteLength)} · ${formatDuration(elapsedMs)}`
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

    // ODB v3/v4: hydrate partition.nameId and partition.schoolEntityId from dicts
    if (this.dicts) {
      const pNameIds = this.dicts.personNameIds;
      const sDictToEnt = this.dicts.schoolDictToEntityId;
      const sOverrides = this.dicts.schoolRegionOverrideMap;
      const hydrateNames = pNameIds.length > 1;
      const hydrateSchools = sDictToEnt.length > 1;
      const needU32Schools = this.dicts.schoolEntityUids.length > 0x10000;
      for (const p of this.partitions.values()) {
        if (hydrateNames) {
          const peIds = p.personEntityId;
          const nIds = p.nameId;
          for (let i = 0; i < p.count; i++) {
            nIds[i] = pNameIds[peIds[i]];
          }
        }
        if (hydrateSchools) {
          if (needU32Schools && p.schoolEntityId instanceof Uint16Array) {
            p.schoolEntityId = new Uint32Array(p.count);
          }
          const sIds = p.schoolId;
          const rIds = p.regionId;
          const seIds = p.schoolEntityId;
          if (sOverrides.size > 0) {
            for (let i = 0; i < p.count; i++) {
              const sd = sIds[i];
              if (sd === 0) {
                seIds[i] = 0;
              } else {
                const ov = sOverrides.get(sd * 65536 + rIds[i]);
                seIds[i] = ov !== undefined ? ov : sDictToEnt[sd];
              }
            }
          } else {
            for (let i = 0; i < p.count; i++) {
              seIds[i] = sDictToEnt[sIds[i]];
            }
          }
        }
      }
    }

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

    // 3. Finalize index check
    this.startStep("views", "校验列存索引与映射表");
    if (!this.dicts) {
      throw new Error("词典数据未加载");
    }
    const viewsMs = this.finishStep("views", "内存列存就绪（零 WASM 开销）");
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

    const nameId = p.nameId[i];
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
    const schoolUid =
      seId > 0 && seId < d.schoolEntityUids.length
        ? formatEntityUid("s", d.schoolEntityUids[seId])
        : null;
    const personUid =
      peId > 0 && peId < d.personEntityUids.length
        ? formatEntityUid("p", d.personEntityUids[peId])
        : null;

    return {
      notice_id: notice.id,
      row_number: p.rowNumber[i],
      source_index: sIdx,
      source_file_id: sf ? sf.id : 0,
      name: nameId > 0 ? d.names[nameId] : null,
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

    // 3. Name filter
    const nameQ = f.name.trim();
    let nameExactId = -1;
    let nameRangeStart = -1;
    let nameRangeEnd = -1;
    let nameMask: Uint8Array | null = null;
    if (nameQ) {
      if (f.nameMode === "exact") {
        nameExactId = binarySearchExact(d.names, nameQ);
        if (nameExactId === -1) return { partList: [], matches: [] };
      } else if (f.nameMode === "prefix") {
        const [s, e] = binarySearchPrefixRange(d.names, nameQ);
        if (s >= e) return { partList: [], matches: [] };
        nameRangeStart = s;
        nameRangeEnd = e;
      } else if (
        f.nameMode === "smart" ||
        f.nameMode === "initials" ||
        f.nameMode === "pinyin" ||
        f.nameMode === "fuzzy"
      ) {
        const res = buildNameMatchMask(d.names, nameQ, f.nameMode);
        if (res.hits === 0) return { partList: [], matches: [] };
        nameMask = res.mask;
      } else {
        const needle = nameQ.toLowerCase();
        nameMask = new Uint8Array(d.names.length);
        let hits = 0;
        for (let i = 1; i < d.names.length; i++) {
          if (d.names[i].toLowerCase().includes(needle)) {
            nameMask[i] = 1;
            hits++;
          }
        }
        if (hits === 0) return { partList: [], matches: [] };
      }
    }

    // 4. School filter
    let schoolExactId = -1;
    let schoolMask: Uint8Array | null = null;
    if (f.schools.length > 0) {
      schoolMask = new Uint8Array(d.schools.length);
      let hits = 0;
      for (const s of f.schools) {
        const id = binarySearchExact(d.schools, s);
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
          schoolExactId = binarySearchExact(d.schools, schoolQ);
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
        if (nameExactId !== -1 && nameIdArr[i] !== nameExactId) continue;
        if (nameRangeStart !== -1) {
          const nid = nameIdArr[i];
          if (nid < nameRangeStart || nid >= nameRangeEnd) continue;
        }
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
          const aPts = computeBasePoints(aNotice.series, aNotice.stage, aP.awardLevel[aI] || null);
          const bPts = computeBasePoints(bNotice.series, bNotice.stage, bP.awardLevel[bI] || null);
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
          const aN = aP.nameId[aI] || 0x7fffffff;
          const bN = bP.nameId[bI] || 0x7fffffff;
          if (aN !== bN) return aN - bN;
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
        ptsTable[base + aw] = computeBasePoints(n.series, n.stage, aw || null, n.subject);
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
    const pNameId = new Uint32Array(maxPeId);

    const matchedPeIds: number[] = [];

    for (let k = 0; k < total; k++) {
      const ref = matches[k];
      const p = partList[Math.floor(ref / 2097152)];
      const i = ref & 2097151;
      const peId = p.personEntityId[i];
      if (peId <= 0) continue;

      const nIdx = p.noticeIdx[i];
      const aw = p.awardLevel[i] <= 4 ? p.awardLevel[i] : 0;
      const pts = ptsTable[nIdx * 5 + aw];
      const yr = notices[nIdx].year ?? 0;
      const rk = p.rank[i];
      const sc = p.score[i];

      if (pCount[peId] === 0) {
        matchedPeIds.push(peId);
        pMaxYear[peId] = yr;
        pMinYear[peId] = yr > 0 ? yr : 32767;
        pMinRank[peId] = rk > 0 ? rk : 0xffffffff;
        pMaxScore[peId] = Number.isNaN(sc) ? -1e9 : sc;
        pNameId[peId] = p.nameId[i];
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
          const an = pNameId[a] || 0x7fffffff;
          const bn = pNameId[b] || 0x7fffffff;
          if (an !== bn) return an - bn;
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
    if (!d) return [];
    const nameId = binarySearchExact(d.names, name);
    if (nameId <= 0) return [];

    const rows: RecordRow[] = [];
    for (const s of SUBJECTS) {
      const p = this.partitions.get(s);
      if (!p) continue;
      const arr = p.nameId;
      for (let i = 0; i < p.count; i++) {
        if (arr[i] === nameId) {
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
      const sid = binarySearchExact(d.schools, name);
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
    const targetSchoolId = binarySearchExact(d.schools, targetSchool);
    if (targetSchoolId <= 0) return [];

    let targetRegionId = -1;
    if (targetRegion) {
      targetRegionId = d.regions.indexOf(targetRegion);
    }

    // 1. Collect (nameId, regionId) pairs for targetSchool
    const targetNames = new Set<number>();
    const targetNameRegion = new Map<number, Set<number>>();
    for (const s of SUBJECTS) {
      const p = this.partitions.get(s);
      if (!p) continue;
      const sch = p.schoolId;
      const nm = p.nameId;
      const reg = p.regionId;
      for (let i = 0; i < p.count; i++) {
        if (sch[i] === targetSchoolId) {
          const nid = nm[i];
          if (nid === 0) continue;
          targetNames.add(nid);
          let rSet = targetNameRegion.get(nid);
          if (!rSet) {
            rSet = new Set<number>();
            targetNameRegion.set(nid, rSet);
          }
          rSet.add(reg[i]);
        }
      }
    }
    if (targetNames.size === 0) return [];

    // 2. Scan all rows for matching names in other schools
    const stats = new Map<
      number,
      { names: Set<number>; total: number; maxRegion: string }
    >();
    for (const s of SUBJECTS) {
      const p = this.partitions.get(s);
      if (!p) continue;
      const sch = p.schoolId;
      const nm = p.nameId;
      const reg = p.regionId;
      for (let i = 0; i < p.count; i++) {
        const nid = nm[i];
        if (!targetNames.has(nid)) continue;
        const sid = sch[i];
        if (sid === 0 || sid === targetSchoolId) continue;
        const rid = reg[i];
        if (targetRegionId > 0 && rid !== targetRegionId) continue;
        const allowedRegions = targetNameRegion.get(nid)!;
        if (!allowedRegions.has(0) && !allowedRegions.has(rid)) continue;

        let st = stats.get(sid);
        if (!st) {
          st = { names: new Set(), total: 0, maxRegion: "" };
          stats.set(sid, st);
        }
        st.names.add(nid);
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
      const id = binarySearchExact(d.schools, s);
      if (id > 0) schoolIds.add(id);
    }
    if (schoolIds.size === 0) return [];

    const excludeNameId = binarySearchExact(d.names, excludeName);
    const minShared = noticeIds.length >= 3 ? 2 : 1;
    const stats = new Map<
      number,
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
      const nm = p.nameId;
      const reg = p.regionId;
      for (let i = start; i < end; i++) {
        const sid = sch[i];
        if (!schoolIds.has(sid)) continue;
        const nameId = nm[i];
        if (nameId === 0 || nameId === excludeNameId) continue;

        let st = stats.get(nameId);
        if (!st) {
          st = { notices: new Set(), total: 0, school: "", region: "" };
          stats.set(nameId, st);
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
    for (const [nameId, st] of stats) {
      if (st.notices.size >= minShared) {
        out.push({
          name: d.names[nameId],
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

  /** O(1) lookup of a resolved person's estimated graduation cohort year from dicts.odb.gz. */
  getPersonCohort(personUid?: string | null): number | null {
    const d = this.dicts;
    if (!d || !personUid) return null;
    const peId = d.personUidToEntityId.get(personUid);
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

    const peId = d.personUidToEntityId.get(personUid);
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
  getPersonRecordsByUid(personUid: string, limit = 1000): RecordRow[] {
    const d = this.dicts;
    if (!d) return [];
    const peId = d.personUidToEntityId.get(personUid);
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
    const seId = d.schoolUidToEntityId.get(schoolUid);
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

  /**
   * Aggregate empirical annual awardee counts by (subject, series, stage, awardLevel)
   * for scientific award prestige & rarity calibration.
   */
  getAwardPrestigeStats(): {
    subject: SubjectId;
    series: string;
    stage: string;
    awardLevel: number;
    yearsCount: number;
    totalRecords: number;
    avgPerYear: number;
  }[] {
    const d = this.dicts;
    if (!d) return [];

    const buckets = new Map<
      string,
      {
        subject: SubjectId;
        series: string;
        stage: string;
        awardLevel: number;
        years: Set<number>;
        totalRecords: number;
      }
    >();

    for (const sub of SUBJECTS) {
      const p = this.partitions.get(sub);
      if (!p) continue;
      const notices = d.notices;
      const nIdxArr = p.noticeIdx;
      const awArr = p.awardLevel;

      for (let i = 0; i < p.count; i++) {
        const notice = notices[nIdxArr[i]];
        if (!notice || !notice.year) continue;
        const series = notice.series || "";
        const stage = notice.stage || "";
        const aw = awArr[i];
        if (!series && !stage) continue;
        const key = `${sub}::${series}::${stage}::${aw}`;
        let b = buckets.get(key);
        if (!b) {
          b = {
            subject: sub,
            series,
            stage,
            awardLevel: aw,
            years: new Set(),
            totalRecords: 0,
          };
          buckets.set(key, b);
        }
        b.years.add(notice.year);
        b.totalRecords += 1;
      }
    }

    const out: {
      subject: SubjectId;
      series: string;
      stage: string;
      awardLevel: number;
      yearsCount: number;
      totalRecords: number;
      avgPerYear: number;
    }[] = [];

    for (const b of buckets.values()) {
      const yearsCount = b.years.size;
      if (yearsCount === 0) continue;
      out.push({
        subject: b.subject,
        series: b.series,
        stage: b.stage,
        awardLevel: b.awardLevel,
        yearsCount,
        totalRecords: b.totalRecords,
        avgPerYear: Math.round((b.totalRecords / yearsCount) * 10) / 10,
      });
    }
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
