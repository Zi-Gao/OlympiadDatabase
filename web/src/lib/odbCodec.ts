import type {
  RankingsData,
  SchoolTuple,
  SubjectId,
} from "../types/data";
import type {
  DictsAndDims,
  RawNoticeIssueRow,
  RawNoticeRow,
  RawNoticeSourceRow,
  RawSchoolMetaRow,
  RawSourceFileRow,
  ScoringRulesConfig,
  SubjectPartition,
} from "./columnarEngine";

export const ODB5_SUBJECT_ORDER: readonly SubjectId[] = [
  "math",
  "biology",
  "chemistry",
  "physics",
  "informatics",
];

const RANKING_SUBJECTS: readonly SubjectId[] = [
  "math",
  "physics",
  "chemistry",
  "biology",
  "informatics",
];

const RANS_L = 1 << 16; // 65536
const TD = new TextDecoder("utf-8");

export function isOdb2Magic(buf: Uint8Array): boolean {
  return (
    buf.byteLength >= 6 &&
    buf[0] === 0x4f &&
    buf[1] === 0x44 &&
    buf[2] === 0x42 &&
    buf[3] === 0x32 &&
    buf[4] === 5
  );
}

export function formatEntityUid(prefix: "s" | "p", u32: number): string {
  return `${prefix}_${(u32 >>> 0).toString(16).padStart(8, "0")}`;
}

/** Decompress raw DEFLATE (windowBits=-15) using native browser DecompressionStream. */
export async function inflateRaw(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("当前浏览器不支持 DecompressionStream，请升级浏览器后重试。");
  }
  const ds = new DecompressionStream("deflate-raw");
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
// Pure-JS SHA-256 returning big-endian top 32 bits (or 1 if 0) for lazy UIDs
// ============================================================================

const SHA_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const SHA_W = new Int32Array(64);
const SHA_BUF = new Uint8Array(256);

export function sha256TopU32(str: string): number {
  let len = 0;
  let buf = SHA_BUF;
  const sl = str.length;
  if (sl * 3 + 16 > buf.length) {
    buf = new Uint8Array(sl * 3 + 72);
  }
  for (let i = 0; i < sl; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) {
      buf[len++] = c;
    } else if (c < 0x800) {
      buf[len++] = 0xc0 | (c >> 6);
      buf[len++] = 0x80 | (c & 0x3f);
    } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < sl) {
      const c2 = str.charCodeAt(++i);
      const cp = 0x10000 + (((c & 0x3ff) << 10) | (c2 & 0x3ff));
      buf[len++] = 0xf0 | (cp >> 18);
      buf[len++] = 0x80 | ((cp >> 12) & 0x3f);
      buf[len++] = 0x80 | ((cp >> 6) & 0x3f);
      buf[len++] = 0x80 | (cp & 0x3f);
    } else {
      buf[len++] = 0xe0 | (c >> 12);
      buf[len++] = 0x80 | ((c >> 6) & 0x3f);
      buf[len++] = 0x80 | (c & 0x3f);
    }
  }
  const bitLen = len * 8;
  buf[len++] = 0x80;
  const totalLen = (len + 8 + 63) & ~63;
  buf.fill(0, len, totalLen - 4);
  buf[totalLen - 4] = (bitLen >>> 24) & 0xff;
  buf[totalLen - 3] = (bitLen >>> 16) & 0xff;
  buf[totalLen - 2] = (bitLen >>> 8) & 0xff;
  buf[totalLen - 1] = bitLen & 0xff;

  let h0 = 0x6a09e667 | 0;
  let h1 = 0xbb67ae85 | 0;
  let h2 = 0x3c6ef372 | 0;
  let h3 = 0xa54ff53a | 0;
  let h4 = 0x510e527f | 0;
  let h5 = 0x9b05688c | 0;
  let h6 = 0x1f83d9ab | 0;
  let h7 = 0x5be0cd19 | 0;
  const W = SHA_W;
  const K = SHA_K;

  for (let off = 0; off < totalLen; off += 64) {
    for (let i = 0; i < 16; i++) {
      const j = off + (i << 2);
      W[i] = (buf[j] << 24) | (buf[j + 1] << 16) | (buf[j + 2] << 8) | buf[j + 3];
    }
    for (let i = 16; i < 64; i++) {
      const w15 = W[i - 15];
      const w2 = W[i - 2];
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + W[i]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0;
  }
  return (h0 >>> 0) || 1;
}

// ============================================================================
// Binary & 4-Way Interleaved rANS Decoders
// ============================================================================

interface RansLut {
  sym: Uint16Array;
  fb: Uint32Array;
}

function readU32(u8: Uint8Array, pos: number): number {
  return (u8[pos] | (u8[pos + 1] << 8) | (u8[pos + 2] << 16) | (u8[pos + 3] << 24)) >>> 0;
}

function readChunks(u8: Uint8Array, count: number): Uint8Array[] {
  const out = new Array<Uint8Array>(count);
  let p = 0;
  for (let i = 0; i < count; i++) {
    const len = readU32(u8, p);
    p += 4;
    out[i] = u8.subarray(p, p + len);
    p += len;
  }
  return out;
}

function readUvarintsIntoU8(u8: Uint8Array, count: number): Uint8Array {
  const out = new Uint8Array(count);
  let p = 0;
  for (let i = 0; i < count; i++) {
    let b = u8[p++];
    if (b < 0x80) {
      out[i] = b;
      continue;
    }
    let v = b & 0x7f;
    let sh = 7;
    while ((b = u8[p++]) >= 0x80) {
      v |= (b & 0x7f) << sh;
      sh += 7;
    }
    out[i] = (v | (b << sh)) & 0xff;
  }
  return out;
}

function readUvarintsIntoU16(u8: Uint8Array, count: number): Uint16Array {
  const out = new Uint16Array(count);
  let p = 0;
  for (let i = 0; i < count; i++) {
    let b = u8[p++];
    if (b < 0x80) {
      out[i] = b;
      continue;
    }
    let v = b & 0x7f;
    let sh = 7;
    while ((b = u8[p++]) >= 0x80) {
      v |= (b & 0x7f) << sh;
      sh += 7;
    }
    out[i] = (v | (b << sh)) & 0xffff;
  }
  return out;
}

function readUvarints(u8: Uint8Array, count: number): Uint32Array {
  const out = new Uint32Array(count);
  let p = 0;
  for (let i = 0; i < count; i++) {
    let b = u8[p++];
    if (b < 0x80) {
      out[i] = b;
      continue;
    }
    let v = b & 0x7f;
    let sh = 7;
    while ((b = u8[p++]) >= 0x80) {
      v |= (b & 0x7f) << sh;
      sh += 7;
    }
    out[i] = (v | (b << sh)) >>> 0;
  }
  return out;
}

function unzigzag(z: number): number {
  return (z >>> 1) ^ -(z & 1);
}

function decodeFrontCoded(u8: Uint8Array): string[] {
  const count = readU32(u8, 0);
  const sufLen = readU32(u8, 4);
  if (count === 0) return [];
  const pl = u8.subarray(8, 8 + count);
  const sufs = TD.decode(u8.subarray(8 + count, 8 + count + sufLen)).split("\n");
  const out = new Array<string>(count);
  let prev = "";
  for (let i = 0; i < count; i++) {
    const s = (pl[i] === 0 ? "" : prev.slice(0, pl[i])) + sufs[i];
    out[i] = s;
    prev = s;
  }
  return out;
}

function decodeFcNullableList(
  u8: Uint8Array,
  count: number,
  posRef: { p: number }
): (string | null)[] {
  let p = posRef.p;
  const sufLen = readU32(u8, p);
  p += 4;
  const nulls = u8.subarray(p, p + count);
  p += count;
  const pl = u8.subarray(p, p + count);
  p += count;
  const sufs = count > 0 ? TD.decode(u8.subarray(p, p + sufLen)).split("\n") : [];
  p += sufLen;
  posRef.p = p;
  const out = new Array<string | null>(count);
  let prev = "";
  for (let i = 0; i < count; i++) {
    const s = (pl[i] === 0 ? "" : prev.slice(0, pl[i])) + sufs[i];
    prev = s;
    out[i] = nulls[i] === 1 ? null : s;
  }
  return out;
}

function unpackRansTables(u8: Uint8Array): RansLut[] {
  let p = 0;
  const ruv = (): number => {
    let b = u8[p++];
    if (b < 0x80) return b;
    let v = b & 0x7f;
    let sh = 7;
    while ((b = u8[p++]) >= 0x80) {
      v |= (b & 0x7f) << sh;
      sh += 7;
    }
    return (v | (b << sh)) >>> 0;
  };
  const nTables = ruv();
  const luts = new Array<RansLut>(nTables);
  for (let t = 0; t < nTables; t++) {
    const sparse = u8[p++];
    const nSym = ruv();
    const sym = new Uint16Array(4096);
    const fb = new Uint32Array(4096);
    let cum = 0;
    if (sparse === 1) {
      const nz = ruv();
      let idx = 0;
      for (let k = 0; k < nz; k++) {
        idx += ruv();
        const f = ruv();
        const fSh = (f << 16) >>> 0;
        for (let m = 0; m < f; m++) {
          sym[cum + m] = idx;
          fb[cum + m] = (fSh | m) >>> 0;
        }
        cum += f;
      }
    } else {
      for (let i = 0; i < nSym; i++) {
        const f = ruv();
        if (f > 0) {
          const fSh = (f << 16) >>> 0;
          for (let m = 0; m < f; m++) {
            sym[cum + m] = i;
            fb[cum + m] = (fSh | m) >>> 0;
          }
          cum += f;
        }
      }
    }
    luts[t] = { sym, fb };
  }
  return luts;
}

class BitReader {
  private u8: Uint8Array;
  private pos = 0;
  private acc = 0;
  private bits = 0;

  constructor(u8: Uint8Array) {
    this.u8 = u8;
  }

  read(n: number): number {
    if (n === 0) return 0;
    if (n <= 24) {
      while (this.bits < n) {
        this.acc |= this.u8[this.pos++] << this.bits;
        this.bits += 8;
      }
      const v = this.acc & ((1 << n) - 1);
      this.acc >>>= n;
      this.bits -= n;
      return v;
    }
    const lo = this.read(16);
    const hi = this.read(n - 16);
    return lo + hi * 65536;
  }
}

function rans4DecodeSingle(u8: Uint8Array, count: number, lut: RansLut): Uint16Array {
  const out = new Uint16Array(count);
  if (count === 0) return out;
  const sym = lut.sym;
  const fb = lut.fb;
  let s0 = readU32(u8, 0);
  let s1 = readU32(u8, 4);
  let s2 = readU32(u8, 8);
  let s3 = readU32(u8, 12);
  let p = 16;
  let i = 0;
  const n4 = count & ~3;
  while (i < n4) {
    let slot = s0 & 4095;
    let e = fb[slot];
    out[i] = sym[slot];
    s0 = (s0 >>> 12) * (e >>> 16) + (e & 0xffff);
    if (s0 < RANS_L) { s0 = ((s0 << 16) | u8[p] | (u8[p + 1] << 8)) >>> 0; p += 2; }

    slot = s1 & 4095;
    e = fb[slot];
    out[i + 1] = sym[slot];
    s1 = (s1 >>> 12) * (e >>> 16) + (e & 0xffff);
    if (s1 < RANS_L) { s1 = ((s1 << 16) | u8[p] | (u8[p + 1] << 8)) >>> 0; p += 2; }

    slot = s2 & 4095;
    e = fb[slot];
    out[i + 2] = sym[slot];
    s2 = (s2 >>> 12) * (e >>> 16) + (e & 0xffff);
    if (s2 < RANS_L) { s2 = ((s2 << 16) | u8[p] | (u8[p + 1] << 8)) >>> 0; p += 2; }

    slot = s3 & 4095;
    e = fb[slot];
    out[i + 3] = sym[slot];
    s3 = (s3 >>> 12) * (e >>> 16) + (e & 0xffff);
    if (s3 < RANS_L) { s3 = ((s3 << 16) | u8[p] | (u8[p + 1] << 8)) >>> 0; p += 2; }

    i += 4;
  }
  const states = [s0, s1, s2, s3];
  for (let lane = 0; i < count; i++, lane++) {
    let st = states[lane];
    const slot = st & 4095;
    const e = fb[slot];
    out[i] = sym[slot];
    st = (st >>> 12) * (e >>> 16) + (e & 0xffff);
    if (st < RANS_L) { st = ((st << 16) | u8[p] | (u8[p + 1] << 8)) >>> 0; p += 2; }
    states[lane] = st;
  }
  return out;
}

function rans4DecodeMulti(
  u8: Uint8Array,
  count: number,
  ctxs: Uint8Array,
  luts: RansLut[]
): Uint16Array {
  const out = new Uint16Array(count);
  if (count === 0) return out;
  let s0 = readU32(u8, 0);
  let s1 = readU32(u8, 4);
  let s2 = readU32(u8, 8);
  let s3 = readU32(u8, 12);
  let p = 16;
  let i = 0;
  const n4 = count & ~3;
  while (i < n4) {
    let lut = luts[ctxs[i]];
    let slot = s0 & 4095;
    let e = lut.fb[slot];
    out[i] = lut.sym[slot];
    s0 = (s0 >>> 12) * (e >>> 16) + (e & 0xffff);
    if (s0 < RANS_L) { s0 = ((s0 << 16) | u8[p] | (u8[p + 1] << 8)) >>> 0; p += 2; }

    lut = luts[ctxs[i + 1]];
    slot = s1 & 4095;
    e = lut.fb[slot];
    out[i + 1] = lut.sym[slot];
    s1 = (s1 >>> 12) * (e >>> 16) + (e & 0xffff);
    if (s1 < RANS_L) { s1 = ((s1 << 16) | u8[p] | (u8[p + 1] << 8)) >>> 0; p += 2; }

    lut = luts[ctxs[i + 2]];
    slot = s2 & 4095;
    e = lut.fb[slot];
    out[i + 2] = lut.sym[slot];
    s2 = (s2 >>> 12) * (e >>> 16) + (e & 0xffff);
    if (s2 < RANS_L) { s2 = ((s2 << 16) | u8[p] | (u8[p + 1] << 8)) >>> 0; p += 2; }

    lut = luts[ctxs[i + 3]];
    slot = s3 & 4095;
    e = lut.fb[slot];
    out[i + 3] = lut.sym[slot];
    s3 = (s3 >>> 12) * (e >>> 16) + (e & 0xffff);
    if (s3 < RANS_L) { s3 = ((s3 << 16) | u8[p] | (u8[p + 1] << 8)) >>> 0; p += 2; }

    i += 4;
  }
  const states = [s0, s1, s2, s3];
  for (let lane = 0; i < count; i++, lane++) {
    let st = states[lane];
    const lut = luts[ctxs[i]];
    const slot = st & 4095;
    const e = lut.fb[slot];
    out[i] = lut.sym[slot];
    st = (st >>> 12) * (e >>> 16) + (e & 0xffff);
    if (st < RANS_L) { st = ((st << 16) | u8[p] | (u8[p + 1] << 8)) >>> 0; p += 2; }
    states[lane] = st;
  }
  return out;
}

function decodeSplitRans4U16(
  rBytes: Uint8Array,
  ebBytes: Uint8Array,
  count: number,
  direct: number,
  lut: RansLut
): Uint16Array {
  const out = new Uint16Array(count);
  if (count === 0) return out;
  const bkts = rans4DecodeSingle(rBytes, count, lut);
  const br = new BitReader(ebBytes);
  const base = direct - 16;
  for (let i = 0; i < count; i++) {
    const b = bkts[i];
    if (b < direct) {
      out[i] = b;
    } else {
      const k = b - direct;
      const eb = (k >>> 2) + 2;
      out[i] = base + ((4 + (k & 3)) << eb) + br.read(eb);
    }
  }
  return out;
}

function decodeSplitRans4MultiU16(
  rBytes: Uint8Array,
  ebBytes: Uint8Array,
  count: number,
  direct: number,
  ctxs: Uint8Array,
  luts: RansLut[]
): Uint16Array {
  const out = new Uint16Array(count);
  if (count === 0) return out;
  const bkts = rans4DecodeMulti(rBytes, count, ctxs, luts);
  const br = new BitReader(ebBytes);
  const base = direct - 16;
  for (let i = 0; i < count; i++) {
    const b = bkts[i];
    if (b < direct) {
      out[i] = b;
    } else {
      const k = b - direct;
      const eb = (k >>> 2) + 2;
      out[i] = base + ((4 + (k & 3)) << eb) + br.read(eb);
    }
  }
  return out;
}

function decodeSplitRans4(
  rBytes: Uint8Array,
  ebBytes: Uint8Array,
  count: number,
  direct: number,
  lut: RansLut
): Uint32Array {
  const out = new Uint32Array(count);
  if (count === 0) return out;
  const bkts = rans4DecodeSingle(rBytes, count, lut);
  const br = new BitReader(ebBytes);
  const base = direct - 16;
  for (let i = 0; i < count; i++) {
    const b = bkts[i];
    if (b < direct) {
      out[i] = b;
    } else {
      const k = b - direct;
      const eb = (k >>> 2) + 2;
      const top = 4 + (k & 3);
      out[i] =
        eb <= 27
          ? base + (top << eb) + br.read(eb)
          : base + top * 2 ** eb + br.read(eb);
    }
  }
  return out;
}

function pyRoundHalfEven(sum: number, cnt: number): number {
  const q = (sum / cnt) | 0;
  const r = sum - q * cnt;
  const tr = r + r;
  if (tr > cnt) return q + 1;
  if (tr < cnt) return q;
  return (q & 1) === 0 ? q : q + 1;
}

const PREV_AY_SER = new Set([
  "chsbo", "noi", "noi-winter-camp", "apio", "cts",
  "noi-spring", "noi-online-j", "noi-online-s",
]);
const PREV_AY_SEL = new Set(["imo", "ipho", "icho", "ibo"]);

function getAcademicYear(yr: number | null, ser: string | null, stg: string | null): number {
  if (!yr) return 0;
  const s = (ser || "").trim().toLowerCase();
  const t = (stg || "").trim().toLowerCase();
  if (s === "ioi" && t === "selection") return yr - 2;
  if (PREV_AY_SER.has(s) || (t === "selection" && PREV_AY_SEL.has(s))) return yr - 1;
  return yr;
}

// ============================================================================
// Stage 1: Parse dicts.odb
// ============================================================================

interface CompactRankingsRaw {
  refYear: number;
  defaultDecay: number;
  subjectCalibration: RankingsData["subjectCalibration"];
  schools: unknown[][];
  persons: unknown[][];
}

export interface ParsedDictsOdb5 {
  numSchoolEntities: number;
  totalPersons: number;
  notices: RawNoticeRow[];
  noticeIdToIdx: Map<number, number>;
  noticeAy: Int16Array;
  noticeYr: Int16Array;
  noticeYrB: Uint8Array;
  noticeStgB: Uint8Array;
  sourceFiles: RawSourceFileRow[];
  noticeSources: RawNoticeSourceRow[];
  noticeSourceMap: Map<number, RawNoticeSourceRow>;
  noticeIssues: RawNoticeIssueRow[];
  sourceFileMirrors: [number, number][];
  catalogErrors: [number, string, string, string][];
  regions: string[];
  grades: string[];
  results: string[];
  provinceAwards: string[];
  normProvs: string[];
  regionIdToNprov: Uint8Array;
  gradeCohCodes: Int16Array;
  schools: string[];
  schoolNameToId: Map<string, number>;
  regStarts: Uint32Array;
  regTotTier: Uint8Array;
  schoolDictToEntity: Uint32Array;
  schoolRegionOverrideMap: Map<number, number>;
  hasSchOv: Uint8Array;
  schoolCanonOverrides: [number, string][];
  schoolAliasOverrides: [number, string[]][];
  personCohortOverrides: [number, number][];
  schNormChunk: Uint8Array;
  schEntReg: Uint8Array;
  schoolUidOverrides: Map<number, number>;
  personUidOverrides: Map<number, number>;
  c0Chars: string[];
  c1Chars: string[];
  c2Chars: string[];
  g1Chars: string[];
  numTopC1: number;
  topC2Slots: number;
  topC2Flat: Uint16Array;
  c1Cluster: Uint8Array;
  c0Luts: RansLut[];
  c1Lut: RansLut;
  g1Lut: RansLut;
  nlenLut: RansLut;
  c2SlotLuts: RansLut[];
  c2MissLuts: RansLut[];
  pkLuts: RansLut[];
  compactRankings: CompactRankingsRaw | null;
  scoringRules: ScoringRulesConfig | null;
}

export async function parseDictsOdb5(compressed: Uint8Array): Promise<ParsedDictsOdb5> {
  if (!isOdb2Magic(compressed) || compressed[5] !== 0) {
    throw new Error("无效的 dicts.odb 文件头");
  }
  const numSchoolEntities = readU32(compressed, 6);
  const totalPersons = readU32(compressed, 10);
  const raw = await inflateRaw(compressed.subarray(14));
  const dChunks = readChunks(raw, 15);

  const dimsSmall = JSON.parse(TD.decode(dChunks[0])) as {
    noticeSources: unknown[][];
    noticeIssues: unknown[][];
    sourceFileMirrors?: [number, number][];
    catalogErrors?: [number, string, string, string][];
    schoolRegionOverrides?: [number, number, number][];
    schoolCanonOverrides?: [number, string][];
    schoolAliasOverrides?: [number, string[]][];
    personCohortOverrides?: [number, number][];
    rankings?: CompactRankingsRaw | null;
    scoringRules?: ScoringRulesConfig | null;
  };

  // Decode columnar notices_bin
  const nb = dChunks[1];
  const nNotices = readU32(nb, 0);
  const notices = new Array<RawNoticeRow>(nNotices);
  const noticeIdToIdx = new Map<number, number>();
  {
    let p = 4;
    const origIdx = new Uint32Array(nNotices);
    for (let i = 0; i < nNotices; i++) {
      let b = nb[p++];
      if (b < 0x80) origIdx[i] = b;
      else {
        let v = b & 0x7f, sh = 7;
        while ((b = nb[p++]) >= 0x80) { v |= (b & 0x7f) << sh; sh += 7; }
        origIdx[i] = (v | (b << sh)) >>> 0;
      }
    }
    const dv = new DataView(nb.buffer, nb.byteOffset, nb.byteLength);
    const ids = new Array<number>(nNotices);
    for (let i = 0; i < nNotices; i++) {
      ids[i] = Number(dv.getBigUint64(p, true));
      p += 8;
    }
    const pref = { p };
    const urls = decodeFcNullableList(nb, nNotices, pref);
    const catUrls = decodeFcNullableList(nb, nNotices, pref);
    const dataFiles = decodeFcNullableList(nb, nNotices, pref);
    const rest = JSON.parse(TD.decode(nb.subarray(pref.p))) as unknown[][];
    for (let i = 0; i < nNotices; i++) {
      const r = rest[i];
      const idx = origIdx[i];
      const row: RawNoticeRow = {
        id: ids[i],
        url: urls[i] ?? "",
        title: (r[0] as string) ?? "",
        subject: r[1] as SubjectId,
        series: (r[2] as string | null) ?? null,
        year: (r[3] as number | null) ?? null,
        edition: (r[4] as number | null) ?? null,
        stage: (r[5] as string | null) ?? null,
        record_type: (r[6] as string | null) ?? null,
        publisher: (r[7] as string | null) ?? null,
        region: (r[8] as string | null) ?? null,
        published_at: (r[9] as string | null) ?? null,
        publication_status: (r[10] as string | null) ?? null,
        catalog_url: catUrls[i],
        status: (r[11] as string) ?? "",
        data_file: dataFiles[i],
        row_count: (r[12] as number) ?? 0,
        retained_previous: (r[13] as number) ?? 0,
      };
      notices[idx] = row;
      noticeIdToIdx.set(row.id, idx);
    }
  }

  const noticeAy = new Int16Array(nNotices);
  const noticeYr = new Int16Array(nNotices);
  const noticeYrB = new Uint8Array(nNotices);
  const noticeStgB = new Uint8Array(nNotices);
  for (let i = 0; i < nNotices; i++) {
    const nt = notices[i];
    const yr = nt.year || 0;
    noticeYr[i] = yr;
    noticeAy[i] = getAcademicYear(nt.year, nt.series, nt.stage);
    noticeYrB[i] = yr >= 2026 ? 0 : yr >= 2024 ? 1 : 2;
    noticeStgB[i] = nt.stage === "regional" || nt.stage === "league" ? 0 : 1;
  }

  // Decode columnar sourceFiles
  const sb = dChunks[2];
  const nSf = readU32(sb, 0);
  const sourceFiles = new Array<RawSourceFileRow>(nSf);
  {
    let p = 4;
    const origIdx = new Uint32Array(nSf);
    for (let i = 0; i < nSf; i++) {
      let b = sb[p++];
      if (b < 0x80) origIdx[i] = b;
      else {
        let v = b & 0x7f, sh = 7;
        while ((b = sb[p++]) >= 0x80) { v |= (b & 0x7f) << sh; sh += 7; }
        origIdx[i] = (v | (b << sh)) >>> 0;
      }
    }
    const dv = new DataView(sb.buffer, sb.byteOffset, sb.byteLength);
    const ids = new Array<number>(nSf);
    for (let i = 0; i < nSf; i++) {
      ids[i] = Number(dv.getBigUint64(p, true));
      p += 8;
    }
    const pref = { p };
    const urls = decodeFcNullableList(sb, nSf, pref);
    const members = decodeFcNullableList(sb, nSf, pref);
    const fileNames = decodeFcNullableList(sb, nSf, pref);
    p = pref.p;
    const restLen = readU32(sb, p);
    p += 4;
    const rest = JSON.parse(TD.decode(sb.subarray(p, p + restLen))) as unknown[][];
    p += restLen;

    const ruvSf = (): number => {
      let b = sb[p++];
      if (b < 0x80) return b;
      let v = b & 0x7f, sh = 7;
      while ((b = sb[p++]) >= 0x80) { v |= (b & 0x7f) << sh; sh += 7; }
      return (v | (b << sh)) >>> 0;
    };
    const shaCnt = ruvSf();
    const shaPos = new Uint32Array(shaCnt);
    for (let i = 0; i < shaCnt; i++) shaPos[i] = ruvSf();
    const shaHexByPos = new Array<string | null>(nSf).fill(null);
    const HEX = "0123456789abcdef";
    for (let i = 0; i < shaCnt; i++) {
      let hex = "";
      for (let b = 0; b < 32; b++) {
        const byte = sb[p++];
        hex += HEX[byte >>> 4] + HEX[byte & 0xf];
      }
      shaHexByPos[shaPos[i]] = hex;
    }

    for (let i = 0; i < nSf; i++) {
      const r = rest[i];
      sourceFiles[origIdx[i]] = {
        id: ids[i],
        url: urls[i] ?? "",
        archive_member: members[i] ?? "",
        file_name: fileNames[i],
        file_type: (r[0] as string | null) ?? null,
        processing_method: (r[1] as string) ?? "",
        processing_note: (r[2] as string) ?? "",
        method_basis: (r[3] as string | null) ?? null,
        reprint_page: (r[4] as string | null) ?? null,
        related_notice: (r[5] as string | null) ?? null,
        sha256: shaHexByPos[i],
      };
    }
  }

  const noticeSources: RawNoticeSourceRow[] = dimsSmall.noticeSources.map((r) => ({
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
  const noticeIssues: RawNoticeIssueRow[] = dimsSmall.noticeIssues.map((r) => ({
    id: r[0] as number,
    notice_id: r[1] as number,
    url: r[2] as string,
    archive_member: (r[3] as string | null) ?? null,
    category: r[4] as string,
    reason: r[5] as string,
  }));

  // Small vocabularies (1-based: index 0 = "")
  const svChunks = readChunks(dChunks[3], 5);
  const splitVocab = (u: Uint8Array): string[] =>
    u.byteLength === 0 ? [""] : [""].concat(TD.decode(u).split("\n"));
  const regions = splitVocab(svChunks[0]);
  const grades = splitVocab(svChunks[1]);
  const results = splitVocab(svChunks[2]);
  const provinceAwards = splitVocab(svChunks[3]);
  const normProvs = splitVocab(svChunks[4]);

  // Lookup meta
  const lm = dChunks[4];
  const len1 = readU32(lm, 0);
  const regionIdToNprov = lm.subarray(4, 4 + len1);
  const len2 = readU32(lm, 4 + len1);
  const gradeCohCodes = new Int16Array(len2);
  const lmDv = new DataView(lm.buffer, lm.byteOffset + 8 + len1, len2 * 2);
  for (let i = 0; i < len2; i++) gradeCohCodes[i] = lmDv.getInt16(i * 2, true);

  // Schools dictionary + O(1) lookup map
  const schools = [""].concat(decodeFrontCoded(dChunks[5]));
  const numSchoolsDict = schools.length - 1;
  const schoolNameToId = new Map<string, number>();
  for (let i = 1; i <= numSchoolsDict; i++) {
    schoolNameToId.set(schools[i], i);
  }

  const regStarts = new Uint32Array(dChunks[6].byteLength >>> 2);
  for (let i = 0; i < regStarts.length; i++) regStarts[i] = readU32(dChunks[6], i * 4);
  const regTotTier = new Uint8Array(regions.length);
  for (let r = 0; r < regions.length; r++) {
    const rtot = regStarts[r + 1] - regStarts[r];
    regTotTier[r] = rtot < 300 ? 0 : rtot < 1200 ? 1 : 2;
  }

  // school_dict_to_entity
  const sdeZ = readUvarints(dChunks[7], numSchoolsDict);
  const schoolDictToEntity = new Uint32Array(numSchoolsDict + 1);
  {
    let acc = 0;
    for (let i = 0; i < numSchoolsDict; i++) {
      acc += unzigzag(sdeZ[i]);
      schoolDictToEntity[i + 1] = acc;
    }
  }
  const schoolRegionOverrideMap = new Map<number, number>();
  const hasSchOv = new Uint8Array(numSchoolsDict + 1);
  for (const [sd, rd, sid] of dimsSmall.schoolRegionOverrides ?? []) {
    schoolRegionOverrideMap.set(sd * 65536 + rd, sid);
    hasSchOv[sd] = 1;
  }

  const schNormChunk = dChunks[8];
  const schEntReg = dChunks[9];

  const decodeUidOverrides = (u8: Uint8Array): Map<number, number> => {
    const map = new Map<number, number>();
    const cnt = readU32(u8, 0);
    if (cnt === 0) return map;
    let p = 4;
    let prev = 0;
    const ids = new Uint32Array(cnt);
    for (let i = 0; i < cnt; i++) {
      let b = u8[p++];
      if (b < 0x80) prev += b;
      else {
        let v = b & 0x7f, sh = 7;
        while ((b = u8[p++]) >= 0x80) { v |= (b & 0x7f) << sh; sh += 7; }
        prev += (v | (b << sh)) >>> 0;
      }
      ids[i] = prev;
    }
    for (let i = 0; i < cnt; i++) {
      map.set(ids[i], readU32(u8, p));
      p += 4;
    }
    return map;
  };
  const schoolUidOverrides = decodeUidOverrides(dChunks[10]);

  const ctChunks = readChunks(dChunks[11], 4);
  const c0Chars = Array.from(TD.decode(ctChunks[0]));
  const c1Chars = Array.from(TD.decode(ctChunks[1]));
  const c2Chars = Array.from(TD.decode(ctChunks[2]));
  const g1Chars = Array.from(TD.decode(ctChunks[3]));

  const cp = dChunks[12];
  const numTopC1 = readU32(cp, 0);
  const topC2Slots = readU32(cp, 4);
  const numClusters = readU32(cp, 8);
  const topC2Flat = new Uint16Array(numTopC1 * topC2Slots);
  let cpp = 12;
  for (let i = 0; i < topC2Flat.length; i++) {
    let b = cp[cpp++];
    if (b < 0x80) topC2Flat[i] = b;
    else {
      let v = b & 0x7f, sh = 7;
      while ((b = cp[cpp++]) >= 0x80) { v |= (b & 0x7f) << sh; sh += 7; }
      topC2Flat[i] = (v | (b << sh)) >>> 0;
    }
  }
  const c1Cluster = cp.subarray(cpp, cpp + c1Chars.length);

  const personUidOverrides = decodeUidOverrides(dChunks[13]);

  const gLuts = unpackRansTables(dChunks[14]);
  const numNprovs = normProvs.length;
  let lt = 0;
  const c0Luts = gLuts.slice(lt, (lt += numNprovs));
  const c1Lut = gLuts[lt++];
  const g1Lut = gLuts[lt++];
  const nlenLut = gLuts[lt++];
  const c2SlotLuts = gLuts.slice(lt, (lt += 3));
  const c2MissLuts = gLuts.slice(lt, (lt += numClusters));
  const pkLuts = gLuts.slice(lt, (lt += 96));

  return {
    numSchoolEntities,
    totalPersons,
    notices,
    noticeIdToIdx,
    noticeAy,
    noticeYr,
    noticeYrB,
    noticeStgB,
    sourceFiles,
    noticeSources,
    noticeSourceMap,
    noticeIssues,
    sourceFileMirrors: dimsSmall.sourceFileMirrors ?? [],
    catalogErrors: dimsSmall.catalogErrors ?? [],
    regions,
    grades,
    results,
    provinceAwards,
    normProvs,
    regionIdToNprov,
    gradeCohCodes,
    schools,
    schoolNameToId,
    regStarts,
    regTotTier,
    schoolDictToEntity,
    schoolRegionOverrideMap,
    hasSchOv,
    schoolCanonOverrides: dimsSmall.schoolCanonOverrides ?? [],
    schoolAliasOverrides: dimsSmall.schoolAliasOverrides ?? [],
    personCohortOverrides: dimsSmall.personCohortOverrides ?? [],
    schNormChunk,
    schEntReg,
    schoolUidOverrides,
    personUidOverrides,
    c0Chars,
    c1Chars,
    c2Chars,
    g1Chars,
    numTopC1,
    topC2Slots,
    topC2Flat,
    c1Cluster,
    c0Luts,
    c1Lut,
    g1Lut,
    nlenLut,
    c2SlotLuts,
    c2MissLuts,
    pkLuts,
    compactRankings: dimsSmall.rankings ?? null,
    scoringRules: dimsSmall.scoringRules ?? null,
  };
}

// ============================================================================
// Stage 2: Decode Subject Partition (100% Independent Per Subject!)
// ============================================================================

export interface ParsedRawPartitionOdb5 {
  subject: SubjectId;
  n: number;
  nRuns: number;
  runNoticeIdx: Uint16Array;
  runCounts: Uint32Array;
  noticeIdx: Uint16Array;
  rowNumber: Uint32Array;
  noticeRanges: Map<number, [number, number]>;
  sourceIndex: Uint8Array;
  awardLevel: Uint8Array;
  resultId: Uint16Array;
  provinceAwardId: Uint8Array;
  gradeId: Uint16Array;
  regionId: Uint16Array;
  schoolId: Uint16Array | Uint32Array;
  score: Float32Array;
  rank: Uint32Array;
  pcodeIdx: Uint32Array;
  pcodeVals: string[];
  participantCode: Map<number, string>;
  ages: Uint32Array[];
  nameLens: Uint16Array;
  nF3: number;
  nF2: number;
  nFOther: number;
  pkBytes: Uint8Array;
  c0Bytes: Uint8Array;
  c0Eb: Uint8Array;
  c1Ranks: Uint16Array;
  c2Ranks: Uint16Array;
  g1Ranks: Uint16Array;
  otherNames: string[];
}

export async function parseRecordsOdb5(
  subject: SubjectId,
  raw: Uint8Array,
  dicts: ParsedDictsOdb5
): Promise<ParsedRawPartitionOdb5> {
  if (!isOdb2Magic(raw) || raw[5] !== 1) {
    throw new Error(`无效的 records_${subject}.odb 文件头`);
  }
  const h = new Uint32Array(21);
  for (let k = 0; k < 21; k++) h[k] = readU32(raw, 6 + k * 4);
  const [
    n, nRuns, nRk, nSc, scMode, scDeltaCnt, nPc, nF3, nF2, nFOther,
    nSchRuns, nSchMiss, nC2Slot, nC2Miss, nAge0, nAge1, nAge2, nAge3, nAge4,
    baDefLen, bbLen,
  ] = h;

  const baRaw = await inflateRaw(raw.subarray(90, 90 + baDefLen));
  const ba = readChunks(baRaw, 18);
  const bb = readChunks(raw.subarray(90 + baDefLen, 90 + baDefLen + bbLen), 30);

  // Notice runs -> noticeIdx, rowNumber, noticeRanges
  const nrunU = readUvarints(ba[0], nRuns * 2);
  const runNoticeIdx = new Uint16Array(nRuns);
  const runCounts = new Uint32Array(nRuns);
  const noticeIdx = new Uint16Array(n);
  const rowNumber = new Uint32Array(n);
  const noticeRanges = new Map<number, [number, number]>();
  const hasRowFallback = ba[16].byteLength > 0;
  {
    let prevNi = 0;
    let pos = 0;
    for (let r = 0; r < nRuns; r++) {
      prevNi += unzigzag(nrunU[r * 2]);
      const cnt = nrunU[r * 2 + 1];
      runNoticeIdx[r] = prevNi;
      runCounts[r] = cnt;
      noticeIdx.fill(prevNi, pos, pos + cnt);
      noticeRanges.set(prevNi, [pos, pos + cnt]);
      if (!hasRowFallback) {
        for (let k = 0; k < cnt; k++) rowNumber[pos + k] = k + 1;
      }
      pos += cnt;
    }
    if (hasRowFallback) {
      const rnZ = readUvarints(ba[16], n);
      let acc = 0;
      for (let i = 0; i < n; i++) {
        acc += unzigzag(rnZ[i]);
        rowNumber[i] = acc;
      }
    }
  }

  // Simple columns (decode directly into target typed arrays -> zero temp Uint32Array allocations!)
  const sourceIndex = readUvarintsIntoU8(ba[1], n);
  const awardLevel = ba[2].slice();
  const resultId = readUvarintsIntoU16(ba[3], n);
  const provinceAwardId = readUvarintsIntoU8(ba[4], n);
  const gradeId = readUvarintsIntoU16(ba[5], n);

  // Region IDs (0 = same_prev within notice; fused single-pass uvarint decode!)
  const regEncB = ba[6];
  const regionId = new Uint16Array(n);
  {
    let pos = 0;
    let rp = 0;
    for (let r = 0; r < nRuns; r++) {
      const cnt = runCounts[r];
      let prevR = 0;
      for (let k = 0; k < cnt; k++, pos++) {
        let e = regEncB[rp++];
        if (e >= 0x80) {
          let v = e & 0x7f, sh = 7;
          let b: number;
          while ((b = regEncB[rp++]) >= 0x80) { v |= (b & 0x7f) << sh; sh += 7; }
          e = v | (b << sh);
        }
        if (e !== 0) prevR = e - 1;
        regionId[pos] = prevR;
      }
    }
  }

  // Sparse rank
  const rank = new Uint32Array(n);
  if (nRk > 0) {
    const rkIdxD = readUvarints(ba[7], nRk);
    const rkValZ = readUvarints(ba[8], nRk);
    let idxAcc = 0;
    let valAcc = 0;
    for (let i = 0; i < nRk; i++) {
      idxAcc += rkIdxD[i];
      valAcc += unzigzag(rkValZ[i]);
      rank[idxAcc] = valAcc;
    }
  }

  // Local rANS tables (1 schRun + 12 schSlot + 1 missFlag + 1 missVal + 1 scRans + 5 ages = 21)
  const lLuts = unpackRansTables(ba[17]);
  const schRunLut = lLuts[0];
  const schSlotLuts = lLuts.slice(1, 13);
  const schMissFlagLut = lLuts[13];
  const schMissLut = lLuts[14];
  const scRansLut = lLuts[15];
  const ageLuts = lLuts.slice(16, 21);

  // Schools: 100% 4-WAY INTERLEAVED rANS + monomorphic Uint16Array MTF with inline small-pM fast path!
  const needU32School = dicts.schools.length > 0x10000;
  const schoolId: Uint16Array | Uint32Array = needU32School ? new Uint32Array(n) : new Uint16Array(n);
  if (nSchRuns > 0) {
    const runExtras = decodeSplitRans4(bb[0], bb[1], nSchRuns, 32, schRunLut);
    const slotPos = new Uint32Array(nSchRuns);
    const slotCtxs = new Uint8Array(nSchRuns);
    const regTotTier = dicts.regTotTier;
    const invN4 = n > 0 ? 4 / n : 0;
    {
      let pos = 0;
      let runIdx = 0;
      for (let r = 0; r < nRuns; r++) {
        const end = pos + runCounts[r];
        while (pos < end) {
          slotPos[runIdx] = pos;
          const prog = (pos * invN4) | 0;
          slotCtxs[runIdx] = regTotTier[regionId[pos]] * 4 + (prog > 3 ? 3 : prog);
          pos += runExtras[runIdx] + 1;
          runIdx++;
        }
      }
    }
    const slotSyms = rans4DecodeMulti(bb[2], nSchRuns, slotCtxs, schSlotLuts);
    const slotBr = new BitReader(bb[3]);
    const missFlags = rans4DecodeSingle(bb[4], nSchMiss, schMissFlagLut);
    const missVals = decodeSplitRans4(bb[5], bb[6], nSchMiss, 64, schMissLut);

    const numRegs = dicts.regions.length;
    const regStarts = dicts.regStarts;
    const mtfLens = new Uint16Array(numRegs);
    let missPtr = 0;

    if (!needU32School) {
      const s16 = schoolId as Uint16Array;
      const mtfArrs: (Uint16Array | undefined)[] = new Array(numRegs);
      for (let r = 0; r < nSchRuns; r++) {
        const pos = slotPos[r];
        const rd = regionId[pos];
        let arr = mtfArrs[rd];
        const sz = mtfLens[rd];
        const symP = slotSyms[r];
        let sd: number;
        if (symP === 0) {
          const inReg = missFlags[missPtr];
          const mv = missVals[missPtr++];
          sd = inReg === 1 ? regStarts[rd] + mv : mv;
          if (arr === undefined) {
            arr = new Uint16Array(32);
            mtfArrs[rd] = arr;
          } else if (sz === arr.length) {
            const na = new Uint16Array(sz * 2);
            na.set(arr);
            arr = na;
            mtfArrs[rd] = arr;
          }
          if (sz > 0) {
            if (sz <= 16) {
              for (let j = sz; j > 0; j--) arr[j] = arr[j - 1];
            } else {
              arr.copyWithin(1, 0, sz);
            }
          }
          arr[0] = sd;
          mtfLens[rd] = sz + 1;
        } else {
          const b = symP - 1;
          let pM: number;
          if (b < 32) {
            pM = b;
          } else {
            const kk = b - 32;
            const eb = (kk >>> 2) + 2;
            pM = 16 + ((4 + (kk & 3)) << eb) + slotBr.read(eb);
          }
          const a = arr!;
          sd = a[pM];
          if (pM === 1) {
            a[1] = a[0];
            a[0] = sd;
          } else if (pM > 1) {
            if (pM <= 16) {
              for (let j = pM; j > 0; j--) a[j] = a[j - 1];
            } else {
              a.copyWithin(1, 0, pM);
            }
            a[0] = sd;
          }
        }
        const extra = runExtras[r];
        if (extra === 0) {
          s16[pos] = sd;
        } else if (extra <= 4) {
          for (let j = 0; j <= extra; j++) s16[pos + j] = sd;
        } else {
          s16.fill(sd, pos, pos + extra + 1);
        }
      }
    } else {
      const s32 = schoolId as Uint32Array;
      const mtfArrs: (Uint32Array | undefined)[] = new Array(numRegs);
      for (let r = 0; r < nSchRuns; r++) {
        const pos = slotPos[r];
        const rd = regionId[pos];
        let arr = mtfArrs[rd];
        const sz = mtfLens[rd];
        const symP = slotSyms[r];
        let sd: number;
        if (symP === 0) {
          const inReg = missFlags[missPtr];
          const mv = missVals[missPtr++];
          sd = inReg === 1 ? regStarts[rd] + mv : mv;
          if (arr === undefined) {
            arr = new Uint32Array(32);
            mtfArrs[rd] = arr;
          } else if (sz === arr.length) {
            const na = new Uint32Array(sz * 2);
            na.set(arr);
            arr = na;
            mtfArrs[rd] = arr;
          }
          if (sz > 0) arr.copyWithin(1, 0, sz);
          arr[0] = sd;
          mtfLens[rd] = sz + 1;
        } else {
          const b = symP - 1;
          let pM: number;
          if (b < 32) {
            pM = b;
          } else {
            const kk = b - 32;
            const eb = (kk >>> 2) + 2;
            pM = 16 + ((4 + (kk & 3)) << eb) + slotBr.read(eb);
          }
          const a = arr!;
          sd = a[pM];
          if (pM > 0) {
            a.copyWithin(1, 0, pM);
            a[0] = sd;
          }
        }
        const extra = runExtras[r];
        if (extra === 0) s32[pos] = sd;
        else s32.fill(sd, pos, pos + extra + 1);
      }
    }
  }

  // Sparse scores
  const score = new Float32Array(n);
  score.fill(NaN);
  if (nSc > 0) {
    const scIdxD = readUvarints(ba[9], nSc);
    const scIdx = new Uint32Array(nSc);
    let acc = 0;
    for (let i = 0; i < nSc; i++) {
      acc += scIdxD[i];
      scIdx[i] = acc;
    }
    const baSc = ba[10];
    if (scMode === 0) {
      const dsLen = readU32(baSc, 0);
      const dsU = readUvarints(baSc.subarray(4, 4 + dsLen), nSc);
      const exDv = new DataView(baSc.buffer, baSc.byteOffset + 4 + dsLen, baSc.byteLength - 4 - dsLen);
      let exOff = 0, pv = 0, runPtr = 0, runEnd = runCounts[0], prevRun = -1;
      for (let i = 0; i < nSc; i++) {
        const row = scIdx[i];
        while (row >= runEnd) { runPtr++; runEnd += runCounts[runPtr]; }
        if (runPtr !== prevRun) { prevRun = runPtr; pv = 0; }
        const d = dsU[i];
        if (d === 0) {
          score[row] = exDv.getFloat32(exOff, true);
          exOff += 4;
        } else {
          pv += unzigzag(d - 1);
          score[row] = pv * 0.5;
        }
      }
    } else {
      const firstDv = new DataView(baSc.buffer, baSc.byteOffset, baSc.byteLength);
      const deltas = decodeSplitRans4(bb[7], bb[8], scDeltaCnt, 32, scRansLut);
      const f32Buf = new ArrayBuffer(4);
      const u32View = new Uint32Array(f32Buf);
      const f32View = new Float32Array(f32Buf);
      let fOff = 0, dPtr = 0, pv = 0, runPtr = 0, runEnd = runCounts[0], prevRun = -1;
      for (let i = 0; i < nSc; i++) {
        const row = scIdx[i];
        while (row >= runEnd) { runPtr++; runEnd += runCounts[runPtr]; }
        if (runPtr !== prevRun) {
          prevRun = runPtr;
          pv = firstDv.getUint32(fOff, true);
          fOff += 4;
        } else {
          pv = (pv + unzigzag(deltas[dPtr++])) >>> 0;
        }
        u32View[0] = pv;
        score[row] = f32View[0];
      }
    }
  }

  // Sparse participant_code
  const pcodeIdx = new Uint32Array(nPc);
  const pcodeVals = new Array<string>(nPc);
  const participantCode = new Map<number, string>();
  if (nPc > 0) {
    const pcIdxD = readUvarints(ba[11], nPc);
    const pcOps = ba[12];
    let delCnt = 0;
    for (let i = 0; i < nPc; i++) if (pcOps[i] >= 2) delCnt++;
    const pcDels = readUvarints(ba[13], delCnt);
    const pcLits = ba[14].byteLength > 0 ? TD.decode(ba[14]).split("\n") : [];
    let acc = 0, litPtr = 0, delPtr = 0;
    let pp = "", pnum = 0, pw = 0;
    const reTail = /^(.*?)(\d+)$/;
    for (let i = 0; i < nPc; i++) {
      acc += pcIdxD[i];
      pcodeIdx[i] = acc;
      const op = pcOps[i];
      let val: string;
      if (op === 0) {
        val = pcLits[litPtr++];
        const m = reTail.exec(val);
        if (m && m[2].length <= 12) {
          pp = m[1]; pnum = Number(m[2]); pw = m[2].length;
        } else {
          pp = ""; pnum = 0; pw = 0;
        }
      } else {
        if (op === 1) pnum += 1;
        else if (op === 2) pnum += pcDels[delPtr++];
        else pnum += unzigzag(pcDels[delPtr++]);
        const ns = String(pnum);
        val = pp + (ns.length < pw ? ns.padStart(pw, "0") : ns);
      }
      pcodeVals[i] = val;
      participantCode.set(acc, val);
    }
  }

  // Person recency ages (all 5 streams 4-way rANS)
  const ageLens = [nAge0, nAge1, nAge2, nAge3, nAge4];
  const ages = new Array<Uint32Array>(5);
  for (let a = 0; a < 5; a++) {
    ages[a] = decodeSplitRans4(bb[20 + a * 2], bb[21 + a * 2], ageLens[a], 16, ageLuts[a]);
  }
  const nameLens = rans4DecodeSingle(bb[10], nF3 + nF2 + nFOther, dicts.nlenLut);

  // Names c1, c2_slot, c2_miss, g1 (100% 4-way rANS, Uint16Array for half cache bandwidth!)
  const c1Ranks = decodeSplitRans4U16(bb[13], bb[14], nF3, 256, dicts.c1Lut);
  const g1Ranks = decodeSplitRans4U16(bb[15], bb[16], nF2, 256, dicts.g1Lut);
  const { numTopC1, topC2Slots, topC2Flat, c1Cluster, c2SlotLuts, c2MissLuts } = dicts;
  const c2SlotCtxs = new Uint8Array(nC2Slot);
  let sp = 0;
  for (let i = 0; i < nF3; i++) {
    const r1 = c1Ranks[i];
    if (r1 < numTopC1) c2SlotCtxs[sp++] = r1 < 32 ? 0 : r1 < 128 ? 1 : 2;
  }
  const c2Slots = rans4DecodeMulti(bb[17], nC2Slot, c2SlotCtxs, c2SlotLuts);
  const c2MissCtxs = new Uint8Array(nC2Miss);
  let mp = 0;
  sp = 0;
  for (let i = 0; i < nF3; i++) {
    const r1 = c1Ranks[i];
    if (r1 < numTopC1) {
      if (c2Slots[sp++] === 0) c2MissCtxs[mp++] = c1Cluster[r1];
    } else {
      c2MissCtxs[mp++] = c1Cluster[r1];
    }
  }
  const c2Misses = decodeSplitRans4MultiU16(bb[18], bb[19], nC2Miss, 192, c2MissCtxs, c2MissLuts);
  const c2Ranks = new Uint16Array(nF3);
  sp = 0;
  mp = 0;
  for (let i = 0; i < nF3; i++) {
    const r1 = c1Ranks[i];
    if (r1 < numTopC1) {
      const sl = c2Slots[sp++];
      c2Ranks[i] = sl > 0 ? topC2Flat[r1 * topC2Slots + (sl - 1)] : c2Misses[mp++];
    } else {
      c2Ranks[i] = c2Misses[mp++];
    }
  }
  const otherNames = nFOther > 0 ? TD.decode(ba[15]).split("\n") : [];

  return {
    subject,
    n,
    nRuns,
    runNoticeIdx,
    runCounts,
    noticeIdx,
    rowNumber,
    noticeRanges,
    sourceIndex,
    awardLevel,
    resultId,
    provinceAwardId,
    gradeId,
    regionId,
    schoolId,
    score,
    rank,
    pcodeIdx,
    pcodeVals,
    participantCode,
    ages,
    nameLens,
    nF3,
    nF2,
    nFOther,
    pkBytes: bb[9],
    c0Bytes: bb[11],
    c0Eb: bb[12],
    c1Ranks,
    c2Ranks,
    g1Ranks,
    otherNames,
  };
}

// ============================================================================
// Stage 3: Zero-GC Cross-Subject Stitch + Frontend Metadata Derivation
// ============================================================================

export function stitchAndFinalizeOdb5(
  d: ParsedDictsOdb5,
  rawParts: Map<SubjectId, ParsedRawPartitionOdb5>
): { dicts: DictsAndDims; partitions: Map<SubjectId, SubjectPartition> } {
  const {
    numSchoolEntities,
    totalPersons,
    noticeAy,
    noticeYr,
    noticeYrB,
    noticeStgB,
    regionIdToNprov,
    gradeCohCodes,
    schools,
    normProvs,
    schoolDictToEntity,
    schoolRegionOverrideMap,
    hasSchOv,
    pkLuts,
    c0Chars,
    c1Chars,
    c2Chars,
    g1Chars,
    c0Luts,
  } = d;

  const numSchoolsDict = schools.length - 1;
  const numNprovs = normProvs.length;
  const maxP = totalPersons + 1;
  const needU32SchoolEnt = numSchoolEntities > 0xffff;

  let totalRecords = 0;
  for (const subj of ODB5_SUBJECT_ORDER) {
    const pt = rawParts.get(subj);
    if (pt) totalRecords += pt.n;
  }

  // Zero-Set batch roster tracking
  const pLastSid = new Uint32Array(maxP);
  const pLastSckey = new Uint32Array(maxP);
  const pLastNp = new Uint8Array(maxP);
  const pLastRckey = new Uint16Array(maxP);

  // L2-cache-resident 262K OA Int32Array hash table (2 MiB!) + O(1) Array buckets (zero pointer chasing!)
  let htSize = 262144;
  let htMask = htSize - 1;
  let htKey = new Int32Array(htSize);
  let htVal = new Int32Array(htSize);
  let htUsed = 0;
  let htLimit = (htSize * 0.65) | 0;
  const scBuckets: number[][] = [[]];

  const rehashScHt = () => {
    const oldKey = htKey;
    const oldVal = htVal;
    htSize <<= 1;
    htMask = htSize - 1;
    htLimit = (htSize * 0.65) | 0;
    htKey = new Int32Array(htSize);
    htVal = new Int32Array(htSize);
    for (let i = 0; i < oldKey.length; i++) {
      const k = oldKey[i];
      if (k !== 0) {
        let sl = (Math.imul(k, 2654435761) >>> 14) & htMask;
        while (htKey[sl] !== 0) sl = (sl + 1) & htMask;
        htKey[sl] = k;
        htVal[sl] = oldVal[i];
      }
    }
  };

  // Direct-indexed flat arrays for school, region, (region, cohort), global rosters
  const schArr: (Uint32Array | undefined)[] = new Array(numSchoolEntities + 1);
  const schLen = new Uint32Array(numSchoolEntities + 1);
  const regArr: (Uint32Array | undefined)[] = new Array(numNprovs);
  const regLen = new Uint32Array(numNprovs);
  const regCohArr: (number[] | undefined)[] = new Array(numNprovs * 256);
  const globArr = new Uint32Array(maxP);
  let globLen = 0;

  // Derived person stats for cohort & lazy person UID
  const pCohSum = new Uint32Array(maxP);
  const pCohCnt = new Uint16Array(maxP);
  const pMinY = new Uint16Array(maxP);
  pMinY.fill(65535);
  const pReg1 = new Uint8Array(maxP);
  const pReg1Cnt = new Uint16Array(maxP);
  const pReg1Ni = new Uint16Array(maxP);
  const pRegExtra = new Map<number, Map<number, [number, number]>>();
  const pSid1 = new Uint32Array(maxP);
  const pSid1Cnt = new Uint16Array(maxP);
  const pSid1Ni = new Uint16Array(maxP);
  const pSidExtra = new Map<number, Map<number, [number, number]>>();

  // Derived school stats for canonical_name, aliases, record_count
  const schRecCnt = new Uint32Array(numSchoolEntities + 1);
  const schDictCnt = new Uint32Array(numSchoolsDict + 1);
  const schDictFirstPos = new Uint32Array(numSchoolsDict + 1);
  schDictFirstPos.fill(0xffffffff);
  const ovPairStats = new Map<number, [number, number]>();

  // Single 741K string array + tiny 12K Map for unnamed participant-code persons (halves GC write barriers!)
  const personRecordNames = new Array<string>(maxP);
  personRecordNames[0] = "";
  const unnamedPersonCode = new Map<number, string>();

  let pendCap = 4096;
  let pendPid = new Uint32Array(pendCap);
  let pendSid = new Uint32Array(pendCap);
  let pendSck = new Uint32Array(pendCap);
  let pendNp = new Uint8Array(pendCap);
  let pendRck = new Uint16Array(pendCap);
  let pendNew = new Uint8Array(pendCap);

  let nextPid = 1;
  const partitions = new Map<SubjectId, SubjectPartition>();
  const f3PidsBySubj: Uint32Array[] = [];
  const f2PidsBySubj: Uint32Array[] = [];
  const f0CtxsBySubj: Uint8Array[] = [];
  const orderedRawParts: ParsedRawPartitionOdb5[] = [];

  for (const subj of ODB5_SUBJECT_ORDER) {
    const pt = rawParts.get(subj);
    if (!pt) continue;
    orderedRawParts.push(pt);
    const {
      n, nRuns, runNoticeIdx, runCounts, gradeId, regionId, schoolId,
      ages, nameLens, pkBytes, otherNames, pcodeIdx, pcodeVals, nF3, nF2,
    } = pt;

    const personEntityId = new Uint32Array(n);
    const schoolEntityId: Uint16Array | Uint32Array = needU32SchoolEnt
      ? new Uint32Array(n)
      : new Uint16Array(n);
    const f3Pids = new Uint32Array(nF3);
    const f2Pids = new Uint32Array(nF2);
    const f0Ctxs = new Uint8Array(nF3 + nF2);
    f3PidsBySubj.push(f3Pids);
    f2PidsBySubj.push(f2Pids);
    f0CtxsBySubj.push(f0Ctxs);

    const a0 = ages[0], a1 = ages[1], a2 = ages[2], a3 = ages[3], a4 = ages[4];
    let p0 = 0, p1 = 0, p2 = 0, p3 = 0, p4 = 0;
    let nlPtr = 0, i3 = 0, i2 = 0, iO = 0;
    let pcPtr = 0;
    const nPc = pcodeIdx.length;

    let stPk = n > 0 ? readU32(pkBytes, 0) : 0;
    let pPk = 4;
    let pos = 0;

    for (let r = 0; r < nRuns; r++) {
      const ni = runNoticeIdx[r];
      const cnt = runCounts[r];
      const ay = noticeAy[ni];
      const yr = noticeYr[ni];
      const ctxBase = (noticeYrB[ni] * 2 + noticeStgB[ni]) * 16;
      const niShift = (ni << 16) >>> 0;

      if (cnt > pendCap) {
        pendCap = cnt * 2;
        pendPid = new Uint32Array(pendCap);
        pendSid = new Uint32Array(pendCap);
        pendSck = new Uint32Array(pendCap);
        pendNp = new Uint8Array(pendCap);
        pendRck = new Uint16Array(pendCap);
        pendNew = new Uint8Array(pendCap);
      }

      let prevK = 0;
      for (let k = 0; k < cnt; k++, pos++) {
        const sd = schoolId[pos];
        const rd = regionId[pos];
        let sid = schoolDictToEntity[sd];
        const isOv = hasSchOv[sd] === 1;
        if (isOv) {
          const ov = schoolRegionOverrideMap.get(sd * 65536 + rd);
          if (ov !== undefined) sid = ov;
        }
        schoolEntityId[pos] = sid;
        if (sid > 0) {
          schRecCnt[sid]++;
          if (!isOv) {
            schDictCnt[sd]++;
            if (niShift < schDictFirstPos[sd]) {
              const rowPosKey = (niShift | (k < 65535 ? k : 65535)) >>> 0;
              if (rowPosKey < schDictFirstPos[sd]) schDictFirstPos[sd] = rowPosKey;
            }
          } else {
            const rowPosKey = (niShift | (k < 65535 ? k : 65535)) >>> 0;
            const pk = sid * 65536 + sd;
            const cur = ovPairStats.get(pk);
            if (!cur) ovPairStats.set(pk, [1, rowPosKey]);
            else {
              cur[0]++;
              if (rowPosKey < cur[1]) cur[1] = rowPosKey;
            }
          }
        }

        const nprov = regionIdToNprov[rd];
        const gc = gradeCohCodes[gradeId[pos]];
        const coh = gc >= 1900 ? gc : gc > 0 && ay > 0 ? ay + gc : 0;
        const scKey = sid > 0 && coh > 0 ? sid * 256 + (coh - 1900) : 0;
        const rcKey = nprov > 0 && coh > 0 ? nprov * 256 + (coh - 1900) : 0;

        const hasS = sid > 0 && schLen[sid] > 0 ? 1 : 0;
        // Skip HT probe completely whenever school has no prior roster (hasS === 0 -> mathematically hasSc === 0!)
        let scBucketId = 0;
        if (hasS === 1 && scKey > 0) {
          let sl = (Math.imul(scKey, 2654435761) >>> 14) & htMask;
          while (true) {
            const hk = htKey[sl];
            if (hk === scKey) { scBucketId = htVal[sl]; break; }
            if (hk === 0) break;
            sl = (sl + 1) & htMask;
          }
        }
        const hasSc = scBucketId !== 0 ? 1 : 0;
        const ctx = ctxBase + (hasSc * 2 + hasS) * 4 + (prevK < 3 ? prevK : 3);

        const lut = pkLuts[ctx];
        const slot = stPk & 4095;
        const e = lut.fb[slot];
        const kind = lut.sym[slot];
        stPk = (stPk >>> 12) * (e >>> 16) + (e & 0xffff);
        if (stPk < RANS_L) {
          stPk = ((stPk << 16) | pkBytes[pPk] | (pkBytes[pPk + 1] << 8)) >>> 0;
          pPk += 2;
        }
        prevK = kind;

        while (pcPtr < nPc && pcodeIdx[pcPtr] < pos) pcPtr++;

        let pid: number;
        let isNew = 0;
        if (kind === 0) {
          pid = nextPid++;
          isNew = 1;
          const nl = nameLens[nlPtr++];
          if (nl === 0) {
            f3Pids[i3] = pid;
            f0Ctxs[i3] = nprov;
            i3++;
          } else if (nl === 1) {
            f2Pids[i2] = pid;
            f0Ctxs[nF3 + i2] = nprov;
            i2++;
          } else {
            personRecordNames[pid] = otherNames[iO++];
          }
        } else if (kind === 4) {
          pid = nextPid++;
          isNew = 1;
          personRecordNames[pid] = "";
          const pc = pcPtr < nPc && pcodeIdx[pcPtr] === pos ? pcodeVals[pcPtr].trim() : "";
          if (pc) unnamedPersonCode.set(pid, pc);
        } else if (kind === 5) {
          const b = scBuckets[scBucketId];
          pid = b[b.length - 1 - a0[p0++]];
        } else if (kind === 1) {
          pid = schArr[sid]![schLen[sid] - 1 - a1[p1++]];
        } else if (kind === 6) {
          const arr = regCohArr[rcKey]!;
          pid = arr[arr.length - 1 - a2[p2++]];
        } else if (kind === 2) {
          pid = regArr[nprov]![regLen[nprov] - 1 - a3[p3++]];
        } else {
          pid = globArr[globLen - 1 - a4[p4++]];
        }

        personEntityId[pos] = pid;
        pendPid[k] = pid;
        pendSid[k] = sid;
        pendSck[k] = scKey;
        pendNp[k] = nprov;
        pendRck[k] = rcKey;
        pendNew[k] = isNew;

        if (coh > 0) {
          pCohSum[pid] += coh;
          pCohCnt[pid]++;
        }
        if (yr > 0 && yr < pMinY[pid]) pMinY[pid] = yr;

        if (nprov > 0) {
          const r1 = pReg1[pid];
          if (r1 === 0) {
            pReg1[pid] = nprov;
            pReg1Cnt[pid] = 1;
            pReg1Ni[pid] = ni;
          } else if (r1 === nprov) {
            pReg1Cnt[pid]++;
            if (ni < pReg1Ni[pid]) pReg1Ni[pid] = ni;
          } else {
            let ex = pRegExtra.get(pid);
            if (!ex) {
              ex = new Map([[r1, [pReg1Cnt[pid], pReg1Ni[pid]]]]);
              pRegExtra.set(pid, ex);
              pReg1[pid] = 255;
            }
            const cur = ex.get(nprov);
            if (!cur) ex.set(nprov, [1, ni]);
            else {
              cur[0]++;
              if (ni < cur[1]) cur[1] = ni;
            }
          }
        }
        if (sid > 0) {
          const s1 = pSid1[pid];
          if (s1 === 0) {
            pSid1[pid] = sid;
            pSid1Cnt[pid] = 1;
            pSid1Ni[pid] = ni;
          } else if (s1 === sid) {
            pSid1Cnt[pid]++;
            if (ni < pSid1Ni[pid]) pSid1Ni[pid] = ni;
          } else {
            let ex = pSidExtra.get(pid);
            if (!ex) {
              ex = new Map([[s1, [pSid1Cnt[pid], pSid1Ni[pid]]]]);
              pSidExtra.set(pid, ex);
              pSid1[pid] = 0xffffffff;
            }
            const cur = ex.get(sid);
            if (!cur) ex.set(sid, [1, ni]);
            else {
              cur[0]++;
              if (ni < cur[1]) cur[1] = ni;
            }
          }
        }
      }

      // Notice batch commit (ZERO Sets!)
      for (let k = 0; k < cnt; k++) {
        const pid = pendPid[k];
        const sid = pendSid[k];
        if (sid > 0 && pLastSid[pid] !== sid) {
          pLastSid[pid] = sid;
          let arr = schArr[sid];
          const len = schLen[sid];
          if (!arr) {
            arr = new Uint32Array(16);
            schArr[sid] = arr;
          } else if (len === arr.length) {
            const na = new Uint32Array(len * 2);
            na.set(arr);
            arr = na;
            schArr[sid] = arr;
          }
          arr[len] = pid;
          schLen[sid] = len + 1;
        }
        const sck = pendSck[k];
        if (sck > 0 && pLastSckey[pid] !== sck) {
          pLastSckey[pid] = sck;
          if (htUsed >= htLimit) rehashScHt();
          let sl = (Math.imul(sck, 2654435761) >>> 14) & htMask;
          while (true) {
            const hk = htKey[sl];
            if (hk === sck) {
              scBuckets[htVal[sl]].push(pid);
              break;
            }
            if (hk === 0) {
              htKey[sl] = sck;
              htVal[sl] = scBuckets.length;
              scBuckets.push([pid]);
              htUsed++;
              break;
            }
            sl = (sl + 1) & htMask;
          }
        }
        const np = pendNp[k];
        if (np > 0 && pLastNp[pid] !== np) {
          pLastNp[pid] = np;
          let arr = regArr[np];
          const len = regLen[np];
          if (!arr) {
            arr = new Uint32Array(256);
            regArr[np] = arr;
          } else if (len === arr.length) {
            const na = new Uint32Array(len * 2);
            na.set(arr);
            arr = na;
            regArr[np] = arr;
          }
          arr[len] = pid;
          regLen[np] = len + 1;
        }
        const rck = pendRck[k];
        if (rck > 0 && pLastRckey[pid] !== rck) {
          pLastRckey[pid] = rck;
          let arr = regCohArr[rck];
          if (!arr) {
            arr = [pid];
            regCohArr[rck] = arr;
          } else {
            arr.push(pid);
          }
        }
        if (pendNew[k] === 1) {
          globArr[globLen++] = pid;
        }
      }
    }

    partitions.set(subj, {
      subject: subj,
      count: n,
      noticeIdx: pt.noticeIdx,
      rowNumber: pt.rowNumber,
      sourceIndex: pt.sourceIndex,
      awardLevel: pt.awardLevel,
      regionId: pt.regionId,
      gradeId: pt.gradeId,
      resultId: pt.resultId,
      provinceAwardId: pt.provinceAwardId,
      schoolId: pt.schoolId,
      nameId: new Uint32Array(0), // Lazily populated when deduplicated names or SQL Workbench are requested
      schoolEntityId,
      personEntityId,
      score: pt.score,
      rank: pt.rank,
      participantCode: pt.participantCode,
      noticeRanges: pt.noticeRanges,
    });
  }

  // Decode c0 (4-way rANS!) & assemble all 3-char & 2-char names (single array write -> 2x faster!)
  for (let si = 0; si < orderedRawParts.length; si++) {
    const pt = orderedRawParts[si];
    const f3Pids = f3PidsBySubj[si];
    const f2Pids = f2PidsBySubj[si];
    const f0Ctxs = f0CtxsBySubj[si];
    const { nF3, nF2, c0Bytes, c0Eb, c1Ranks, c2Ranks, g1Ranks } = pt;
    const c0Ranks = decodeSplitRans4MultiU16(c0Bytes, c0Eb, nF3 + nF2, 192, f0Ctxs, c0Luts);
    for (let i = 0; i < nF3; i++) {
      personRecordNames[f3Pids[i]] = c0Chars[c0Ranks[i]] + c1Chars[c1Ranks[i]] + c2Chars[c2Ranks[i]];
    }
    for (let i = 0; i < nF2; i++) {
      personRecordNames[f2Pids[i]] = c0Chars[c0Ranks[nF3 + i]] + g1Chars[g1Ranks[i]];
    }
  }

  // Finalize person cohorts & modal (primaryReg, primarySid)
  const personCohorts = new Uint16Array(maxP);
  for (let pid = 1; pid <= totalPersons; pid++) {
    const cnt = pCohCnt[pid];
    if (cnt > 0) personCohorts[pid] = pyRoundHalfEven(pCohSum[pid], cnt);
  }
  for (const [pid, coh] of d.personCohortOverrides) {
    personCohorts[pid] = coh;
  }
  for (const [pid, m] of pRegExtra) {
    let bk = 0, bc = -1, bni = 1 << 30;
    for (const [k, [c, ni]] of m) {
      if (c > bc || (c === bc && ni < bni)) { bc = c; bni = ni; bk = k; }
    }
    pReg1[pid] = bk;
  }
  for (const [pid, m] of pSidExtra) {
    let bk = 0, bc = -1, bni = 1 << 30;
    for (const [k, [c, ni]] of m) {
      if (c > bc || (c === bc && ni < bni)) { bc = c; bni = ni; bk = k; }
    }
    pSid1[pid] = bk;
  }

  // Derive schoolsMeta (canonical_name, aliases, record_count, norm_name) in ~2 ms with ZERO regexes!
  const schPrimarySd = new Uint32Array(numSchoolEntities + 1);
  const schMulti = new Map<number, [number, number, number][]>();
  const addSchoolSpelling = (sid: number, sd: number, cnt: number, firstPos: number) => {
    const prevSd = schPrimarySd[sid];
    if (prevSd === 0) {
      schPrimarySd[sid] = sd;
    } else {
      let arr = schMulti.get(sid);
      if (!arr) {
        const pCnt = hasSchOv[prevSd] === 1
          ? (ovPairStats.get(sid * 65536 + prevSd)?.[0] ?? 0)
          : schDictCnt[prevSd];
        const pPos = hasSchOv[prevSd] === 1
          ? (ovPairStats.get(sid * 65536 + prevSd)?.[1] ?? 0xffffffff)
          : schDictFirstPos[prevSd];
        arr = [[prevSd, pCnt, pPos]];
        schMulti.set(sid, arr);
      }
      arr.push([sd, cnt, firstPos]);
    }
  };
  for (let sd = 1; sd <= numSchoolsDict; sd++) {
    if (hasSchOv[sd] === 0 && schDictCnt[sd] > 0) {
      const sid = schoolDictToEntity[sd];
      if (sid > 0) addSchoolSpelling(sid, sd, schDictCnt[sd], schDictFirstPos[sd]);
    }
  }
  for (const [pk, [cnt, firstPos]] of ovPairStats) {
    const sid = Math.floor(pk / 65536);
    const sd = pk - sid * 65536;
    if (sid > 0 && sd > 0) addSchoolSpelling(sid, sd, cnt, firstPos);
  }

  const schoolCanon = new Array<string>(numSchoolEntities + 1);
  const schoolAliasesList = new Array<string[]>(numSchoolEntities + 1);
  schoolCanon[0] = "";
  schoolAliasesList[0] = [];
  for (let sid = 1; sid <= numSchoolEntities; sid++) {
    const multi = schMulti.get(sid);
    if (!multi) {
      const sd = schPrimarySd[sid];
      const s = sd > 0 ? schools[sd].trim() : "";
      schoolCanon[sid] = s;
      schoolAliasesList[sid] = s ? [s] : [];
    } else {
      multi.sort((a, b) => b[1] - a[1] || a[2] - b[2] || a[0] - b[0]);
      schoolCanon[sid] = schools[multi[0][0]].trim();
      const lim = Math.min(12, multi.length);
      const al = new Array<string>(lim);
      for (let i = 0; i < lim; i++) al[i] = schools[multi[i][0]].trim();
      schoolAliasesList[sid] = al;
    }
  }
  for (const [sid, canon] of d.schoolCanonOverrides) schoolCanon[sid] = canon;
  for (const [sid, al] of d.schoolAliasOverrides) schoolAliasesList[sid] = al;

  // Apply zero-regex school norm edit script (0=exact, 1=slice, 2=slice+del1, 3=slice+del2, 4=literal)
  const schoolNorm = new Array<string>(numSchoolEntities + 1);
  schoolNorm[0] = "";
  {
    const nb = d.schNormChunk;
    const lenAl = readU32(nb, 0);
    const lenAr = readU32(nb, 4);
    const lenAp1 = readU32(nb, 8);
    const lenAp2 = readU32(nb, 12);
    let p = 16;
    const ops = nb.subarray(p, p + numSchoolEntities); p += numSchoolEntities;
    const al = nb.subarray(p, p + lenAl); p += lenAl;
    const ar = nb.subarray(p, p + lenAr); p += lenAr;
    const ap1 = nb.subarray(p, p + lenAp1); p += lenAp1;
    const ap2 = nb.subarray(p, p + lenAp2); p += lenAp2;
    const lits = p < nb.byteLength ? TD.decode(nb.subarray(p)).split("\n") : [];
    let il = 0, ir = 0, ip1 = 0, ip2 = 0, ilit = 0;
    for (let sid = 1; sid <= numSchoolEntities; sid++) {
      const op = ops[sid - 1];
      const canon = schoolCanon[sid];
      if (op === 0) {
        schoolNorm[sid] = canon;
      } else if (op === 1) {
        const l = al[il++];
        const r = ar[ir++];
        schoolNorm[sid] = canon.slice(l, canon.length - r);
      } else if (op === 2) {
        const l = al[il++];
        const r = ar[ir++];
        const p1 = ap1[ip1++];
        const sub = canon.slice(l, canon.length - r);
        schoolNorm[sid] = sub.slice(0, p1) + sub.slice(p1 + 1);
      } else if (op === 3) {
        const l = al[il++];
        const r = ar[ir++];
        const p1 = ap1[ip1++];
        const p2 = ap2[ip2++];
        const sub = canon.slice(l, canon.length - r);
        schoolNorm[sid] = sub.slice(0, p1) + sub.slice(p1 + 1, p2) + sub.slice(p2 + 1);
      } else {
        schoolNorm[sid] = lits[ilit++] ?? "";
      }
    }
  }

  // Lazy SHA-256 UID derivation (ZERO SHA-256 at boot!)
  const schoolEntityUids = new Uint32Array(numSchoolEntities + 1);
  const schoolUidToEntityId = new Map<string, number>();
  const schoolUidOverrides = d.schoolUidOverrides;
  const schEntReg = d.schEntReg;
  let allSchoolsHashed = false;

  const computeSchoolUidU32 = (sid: number): number => {
    let u = schoolEntityUids[sid];
    if (u !== 0) return u;
    const ov = schoolUidOverrides.get(sid);
    if (ov !== undefined) {
      u = ov;
    } else {
      const reg = normProvs[schEntReg[sid - 1]];
      u = sha256TopU32(`school|${reg}|${schoolNorm[sid]}`);
    }
    schoolEntityUids[sid] = u;
    schoolUidToEntityId.set(formatEntityUid("s", u), sid);
    return u;
  };

  const getSchoolUid = (sid: number): string | null => {
    if (sid <= 0 || sid > numSchoolEntities) return null;
    return formatEntityUid("s", computeSchoolUidU32(sid));
  };

  const ensureAllSchoolUids = (): void => {
    if (allSchoolsHashed) return;
    for (let sid = 1; sid <= numSchoolEntities; sid++) {
      if (schoolEntityUids[sid] === 0) {
        computeSchoolUidU32(sid);
      }
    }
    allSchoolsHashed = true;
  };

  const resolveSchoolUid = (uid: string): number => {
    const hit = schoolUidToEntityId.get(uid);
    if (hit !== undefined) return hit;
    if (!allSchoolsHashed) {
      ensureAllSchoolUids();
      return schoolUidToEntityId.get(uid) ?? 0;
    }
    return 0;
  };

  const personEntityUids = new Uint32Array(maxP);
  const personUidToEntityId = new Map<string, number>();
  const personUidOverrides = d.personUidOverrides;
  const personUidOverridesRev = new Map<number, number>();
  for (const [pid, u] of personUidOverrides) personUidOverridesRev.set(u, pid);
  const getPersonDisplayName = (pid: number): string => {
    const nm = personRecordNames[pid];
    return nm ? nm.trim() : unnamedPersonCode.get(pid) ?? "";
  };

  let allPersonsHashed = false;
  let allPersonsMapped = false;

  const computePersonUidU32 = (pid: number, populateMap = true): number => {
    let u = personEntityUids[pid];
    if (u !== 0) return u;
    const ov = personUidOverrides.get(pid);
    if (ov !== undefined) {
      u = ov;
    } else {
      const coh = personCohorts[pid];
      const anchorY = coh > 0 ? coh : pMinY[pid] === 65535 ? 0 : pMinY[pid];
      const preg = normProvs[pReg1[pid]];
      const psid = pSid1[pid];
      const pnorm = psid > 0 ? schoolNorm[psid] : "";
      u = sha256TopU32(`person|${getPersonDisplayName(pid)}|${preg}|${pnorm}|${anchorY}`);
    }
    personEntityUids[pid] = u;
    if (populateMap) {
      personUidToEntityId.set(formatEntityUid("p", u), pid);
    }
    return u;
  };

  const getPersonUid = (pid: number): string | null => {
    if (pid <= 0 || pid > totalPersons) return null;
    return formatEntityUid("p", computePersonUidU32(pid, true));
  };

  const ensureAllPersonUids = (populateMap = false): void => {
    if (!allPersonsHashed) {
      for (let pid = 1; pid <= totalPersons; pid++) {
        if (personEntityUids[pid] === 0) {
          computePersonUidU32(pid, populateMap);
        } else if (populateMap && !allPersonsMapped) {
          personUidToEntityId.set(formatEntityUid("p", personEntityUids[pid]), pid);
        }
      }
      allPersonsHashed = true;
      if (populateMap) allPersonsMapped = true;
    } else if (populateMap && !allPersonsMapped) {
      for (let pid = 1; pid <= totalPersons; pid++) {
        personUidToEntityId.set(formatEntityUid("p", personEntityUids[pid]), pid);
      }
      allPersonsMapped = true;
    }
  };

  const resolvePersonUid = (uid: string, nameHint?: string): number => {
    const hit = personUidToEntityId.get(uid);
    if (hit !== undefined) return hit;
    if (uid.startsWith("p_") && uid.length === 10) {
      const u32 = parseInt(uid.slice(2), 16) >>> 0;
      const ovPid = personUidOverridesRev.get(u32);
      if (ovPid !== undefined) {
        personEntityUids[ovPid] = u32;
        personUidToEntityId.set(uid, ovPid);
        return ovPid;
      }
    }
    if (nameHint) {
      const target = nameHint.trim();
      for (let pid = 1; pid <= totalPersons; pid++) {
        if (personRecordNames[pid] === target || getPersonDisplayName(pid) === target) {
          const u = computePersonUidU32(pid, true);
          if (formatEntityUid("p", u) === uid) return pid;
        }
      }
    }
    if (!allPersonsMapped) {
      ensureAllPersonUids(true);
      return personUidToEntityId.get(uid) ?? 0;
    }
    return 0;
  };

  // Lazy schoolsMeta & schoolEntities (aliases_json serialized lazily only for SQL Workbench -> -10 ms boot!)
  const schoolsMeta = new Array<RawSchoolMetaRow>(numSchoolEntities);
  const schoolEntities = new Array<SchoolTuple>(numSchoolEntities);
  for (let sid = 1; sid <= numSchoolEntities; sid++) {
    const regStr = normProvs[schEntReg[sid - 1]] || null;
    const canon = schoolCanon[sid];
    const rc = schRecCnt[sid];
    schoolsMeta[sid - 1] = {
      id: sid,
      uid: "",
      canonical_name: canon,
      norm_name: schoolNorm[sid],
      region: regStr,
      aliases_json: "",
      record_count: rc,
    };
    schoolEntities[sid - 1] = [canon, rc, regStr ?? ""];
  }
  schoolEntities.sort(
    (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
  );

  // Reconstruct lossless RankingsData from compact rankings (~0.2 ms for 232 schools + 443 persons!)
  let rankings: RankingsData | null = null;
  if (d.compactRankings) {
    const cr = d.compactRankings;
    const refYear = cr.refYear;
    const rSchools = cr.schools.map((row) => {
      const sid = row[0] as number;
      const tot10 = row[1] as number;
      const dec10 = row[2] as number;
      const byRetArr = row[3] as [number, number][];
      const bySubjArr = row[4] as number[];
      const bySubjDecArr = row[5] as number[];
      const byRetireYear: Record<string, number> = {};
      for (const [yOff, v10] of byRetArr) {
        byRetireYear[String(1950 + yOff)] = v10 / 10;
      }
      const bySubject: Record<string, number> = {};
      const bySubjectDecayed: Record<string, number> = {};
      for (let i = 0; i < 5; i++) {
        if (bySubjArr[i] > 0) bySubject[RANKING_SUBJECTS[i]] = bySubjArr[i] / 10;
        if (bySubjDecArr[i] > 0) bySubjectDecayed[RANKING_SUBJECTS[i]] = bySubjDecArr[i] / 10;
      }
      return {
        schoolUid: getSchoolUid(sid) ?? "",
        school: schoolCanon[sid] ?? "",
        aliases: schoolAliasesList[sid].slice(0, 8),
        region: normProvs[schEntReg[sid - 1]] ?? "",
        totalScore: tot10 / 10,
        decayedScore: dec10 / 10,
        byRetireYear,
        bySubject,
        bySubjectDecayed,
        intlGold: row[6] as number,
        selectionCount: row[7] as number,
        nationalGold: row[8] as number,
        regionalFirst: row[9] as number,
        studentCount: row[10] as number,
        activeStudents: row[11] as number,
      };
    });
    const rPersons = cr.persons.map((row) => {
      const pid = row[0] as number;
      const regRef = row[1] as number | string;
      const schRefs = row[2] as (number | string)[];
      const minYear = row[3] as number;
      const maxYear = row[4] as number;
      const retireYear = row[5] as number;
      const tot10 = row[6] as number;
      const dec10 = row[7] as number;
      const bySubjArr = row[8] as number[];
      const bySubject: Record<string, number> = {};
      const subjects: SubjectId[] = [];
      for (let i = 0; i < 5; i++) {
        if (bySubjArr[i] > 0) {
          bySubject[RANKING_SUBJECTS[i]] = bySubjArr[i] / 10;
          subjects.push(RANKING_SUBJECTS[i]);
        }
      }
      subjects.sort();
      const retiredYears = Math.max(0, refYear - retireYear);
      return {
        personUid: getPersonUid(pid) ?? "",
        name: getPersonDisplayName(pid),
        region: typeof regRef === "number" ? d.regions[regRef] ?? "" : regRef,
        schools: schRefs.map((s) => (typeof s === "number" ? schools[s] ?? "" : s)),
        subjects,
        minYear,
        maxYear,
        retireYear,
        retiredYears,
        isActive: retiredYears === 0,
        totalScore: tot10 / 10,
        decayedScore: dec10 / 10,
        bySubject,
        intlGold: row[9] as number,
        selectionCount: row[10] as number,
        nationalGold: row[11] as number,
        regionalFirst: row[12] as number,
        topAward: row[13] as string,
        eventCount: row[14] as number,
      };
    });
    rankings = {
      refYear,
      defaultDecay: cr.defaultDecay,
      subjectCalibration: cr.subjectCalibration,
      schools: rSchools,
      persons: rPersons,
    };
  }

  let namesDeduplicated = false;
  const dictsObj: DictsAndDims = {
    notices: d.notices,
    noticeIdToIdx: d.noticeIdToIdx,
    sourceFiles: d.sourceFiles,
    noticeSources: d.noticeSources,
    noticeSourceMap: d.noticeSourceMap,
    noticeIssues: d.noticeIssues,
    sourceFileMirrors: d.sourceFileMirrors,
    catalogErrors: d.catalogErrors,
    schoolsMeta,
    regions: d.regions,
    grades: d.grades,
    results: d.results,
    provinceAwards: d.provinceAwards,
    schools,
    schoolNameToId: d.schoolNameToId,
    names: [""],
    personRecordNames,
    unnamedPersonCode,
    schoolEntityUids,
    personEntityUids,
    schoolUidToEntityId,
    personUidToEntityId,
    personNameIds: new Uint32Array(0),
    personCohorts,
    schoolDictToEntityId: schoolDictToEntity,
    schoolRegionOverrideMap,
    schoolEntities,
    rankings,
    scoringRules: d.scoringRules,
    getPersonUid,
    getSchoolUid,
    getPersonDisplayName,
    resolvePersonUid,
    resolveSchoolUid,
    ensureAllPersonUids,
    ensureAllSchoolUids: () => {
      ensureAllSchoolUids();
      for (let sid = 1; sid <= numSchoolEntities; sid++) {
        const meta = schoolsMeta[sid - 1];
        if (!meta.uid) {
          meta.uid = formatEntityUid("s", schoolEntityUids[sid]);
        }
        if (!meta.aliases_json) {
          meta.aliases_json = JSON.stringify(schoolAliasesList[sid]);
        }
      }
    },
    ensureDeduplicatedNames: (partsMap: Map<SubjectId, SubjectPartition>) => {
      if (namesDeduplicated) return;
      namesDeduplicated = true;
      const nameToId = new Map<string, number>();
      const uniqNames: string[] = [""];
      const pNameIds = new Uint32Array(maxP);
      for (let pid = 1; pid <= totalPersons; pid++) {
        const nm = personRecordNames[pid];
        if (!nm) continue;
        let nid = nameToId.get(nm);
        if (nid === undefined) {
          nid = uniqNames.length;
          uniqNames.push(nm);
          nameToId.set(nm, nid);
        }
        pNameIds[pid] = nid;
      }
      dictsObj.names = uniqNames;
      dictsObj.personNameIds = pNameIds;
      for (const p of partsMap.values()) {
        if (p.nameId.length !== p.count) {
          const nArr = new Uint32Array(p.count);
          const pe = p.personEntityId;
          for (let i = 0; i < p.count; i++) nArr[i] = pNameIds[pe[i]];
          p.nameId = nArr;
        }
      }
    },
  };

  return { dicts: dictsObj, partitions };
}
