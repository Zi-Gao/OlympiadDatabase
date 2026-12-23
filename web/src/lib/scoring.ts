import type { PersonCluster } from "./entityGraph";
import type {
  PersonRankingItem,
  RankingsData,
  RecordRow,
  SchoolRankingItem,
  SubjectCalibrationData,
  SubjectId,
} from "../types/data";

export const ALL_SUBJECTS: readonly SubjectId[] = [
  "math",
  "physics",
  "chemistry",
  "biology",
  "informatics",
];

export let REF_YEAR = 2026;
export let DEFAULT_DECAY = 0.8;
export let POWER_LAW_BETA = 0.6;
export let WORLD_GOLD_BASE = 1000;
export let CANONICAL_WORLD_TEAM = 4.6;
export let CANONICAL_SELECTION_SIZE = 52;

let WORLD_OLYMPIADS = new Set(["imo", "ipho", "icho", "ibo", "ioi", "idpho"]);
let CONTINENTAL_OLYMPIADS = new Set(["apho", "egmo", "imcho"]);
let SPECIAL_SERIES = new Set(["apio", "noi-winter-camp", "cts", "noi-girls"]);

const WORLD_CANON: Record<string, string> = {
  math: "imo",
  physics: "ipho",
  chemistry: "icho",
  biology: "ibo",
  informatics: "ioi",
};

export type CalibrationMethod =
  | "world_charter"
  | "selection_canonical"
  | "mainline_national"
  | "mainline_regional_ht"
  | "continental_anchored"
  | "equated_mainline"
  | "structural_prior";

export const CALIBRATION_METHOD_LABEL: Record<string, string> = {
  world_charter: "国际奥赛 1:2:3 规程",
  selection_canonical: "国家集训队五科均值",
  mainline_national: "主线国决累计稀缺度",
  mainline_regional_ht: "主线联赛分省覆盖修正",
  continental_anchored: "洲际队水平 + 国际规程",
  equated_mainline: "主线对数几何等值校准",
  structural_prior: "历史阶段结构先验",
};

export interface EventPrestigeDetail {
  key: string;
  subject: SubjectId;
  stage: string;
  series: string;
  awardLevel: number;
  points: number;
  kEff: number;
  method: CalibrationMethod | string;
  annualCount: number;
  yearsCount: number;
  totalRecords: number;
}

export interface ScoringRulesPayload {
  version?: number;
  refYear: number;
  defaultDecay: number;
  beta?: number;
  worldGoldBase?: number;
  canonicalWorldTeam?: number;
  canonicalSelectionSize?: number;
  worldOlympiads: string[];
  continentalOlympiads: string[];
  specialSeries: string[];
  eventPoints?: Record<string, number>;
  eventDetails?: EventPrestigeDetail[];
}

/** Empirical data-driven event point lookup table loaded from dicts.odb.gz */
let EVENT_POINTS: Map<string, number> = new Map();
let EVENT_DETAILS: EventPrestigeDetail[] = [];
let EVENT_DETAIL_MAP: Map<string, EventPrestigeDetail> = new Map();

export interface NormalizedEvent {
  subject: SubjectId;
  stage: string;
  series: string;
  awardLevel: number;
  key: string;
}

export function eventKey(
  subject: string | null | undefined,
  stage: string | null | undefined,
  series: string | null | undefined,
  awardLevel: number | null | undefined
): string {
  return `${(subject || "").trim().toLowerCase()}|${(stage || "").trim().toLowerCase()}|${(series || "").trim().toLowerCase()}|${awardLevel ?? 0}`;
}

/**
 * Exact TypeScript mirror of backend `normalize_effective_event` in `scripts/scoring.py`.
 * Returns null for non-award records (entries, ungraded scores, '未获奖', NOI Online, etc.).
 */
export function normalizeEffectiveEvent(
  subject: string | null | undefined,
  series: string | null | undefined,
  stage: string | null | undefined,
  recordType: string | null | undefined,
  awardLevel: number | null | undefined,
  result: string | null | undefined
): NormalizedEvent | null {
  const sub = (subject || "").trim().toLowerCase();
  if (!(sub in WORLD_CANON)) return null;
  const ser = (series || "").trim().toLowerCase();
  const stg = (stage || "").trim().toLowerCase();
  const rt = (recordType || "").trim().toLowerCase();
  const lvl = awardLevel ? Number(awardLevel) : 0;
  const res = (result || "").trim();

  if (rt === "entries" || res === "未获奖") return null;
  if (rt === "scores" && stg !== "international" && lvl === 0) return null;
  if (stg === "regional" && rt === "selection") return null;
  if (ser === "noi-online-j" || ser === "noi-online-s") return null;
  if (stg === "regional" && ser === "cpho" && lvl === 0) return null;

  const make = (sStage: string, sSeries: string, sLvl: number): NormalizedEvent => ({
    subject: sub as SubjectId,
    stage: sStage,
    series: sSeries,
    awardLevel: sLvl,
    key: `${sub}|${sStage}|${sSeries}|${sLvl}`,
  });

  if (ser === "idpho" && stg === "international") {
    return make("international", "idpho", lvl);
  }

  if (sub === "informatics" && ser === "noi" && stg === "national" && lvl === 0) {
    if (res.includes("金牌分数线")) return make("national", "noi-d", 1);
    if (res.includes("银牌分数线")) return make("national", "noi-d", 2);
    if (res.includes("铜牌分数线")) return make("national", "noi-d", 3);
    return null;
  }

  if (sub === "math" && ser === "math-league" && stg === "regional" && lvl === 0) {
    if (res.includes("一等")) return make("regional", "math-league", 1);
    if (res.includes("二等")) return make("regional", "math-league", 2);
    if (res.includes("三等")) return make("regional", "math-league", 3);
    return null;
  }

  if (sub === "math" && ser === "cmo" && stg === "national" && lvl === 0) {
    if (res.includes("第一名")) return make("national", "cmo", 1);
    if (res.includes("鼓励")) return make("national", "cmo", 0);
    return null;
  }

  if (sub === "biology" && ser === "chsbo" && stg === "regional" && lvl === 0) {
    return null;
  }

  if (stg === "selection") {
    return make("selection", WORLD_CANON[sub], 0);
  }

  return make(stg, ser, lvl);
}

/** Deduplication key for duplicate notices of the exact same contest instance. */
export function contestDedupKey(year: number | null, ev: NormalizedEvent): string {
  const canonSer = ev.series === "noi-d" ? "noi" : ev.series;
  return `${ev.subject}::${year ?? ""}::${canonSer}::${ev.stage}`;
}

/** Contest-series key for symmetric cross-year harmonic repeat accumulation (W / k). */
export function contestRepeatKey(ev: NormalizedEvent): string {
  const canonSer = ev.series === "noi-d" ? "noi" : ev.series;
  return `${ev.subject}::${ev.stage}::${canonSer}`;
}

/** Synchronize frontend scoring constants & lookup tables with backend-exported dicts.odb.gz rules. */
export function applyScoringRules(rules: ScoringRulesPayload): void {
  REF_YEAR = rules.refYear;
  DEFAULT_DECAY = rules.defaultDecay;
  if (typeof rules.beta === "number") POWER_LAW_BETA = rules.beta;
  if (typeof rules.worldGoldBase === "number") WORLD_GOLD_BASE = rules.worldGoldBase;
  if (typeof rules.canonicalWorldTeam === "number") CANONICAL_WORLD_TEAM = rules.canonicalWorldTeam;
  if (typeof rules.canonicalSelectionSize === "number") {
    CANONICAL_SELECTION_SIZE = rules.canonicalSelectionSize;
  }
  WORLD_OLYMPIADS = new Set(rules.worldOlympiads);
  CONTINENTAL_OLYMPIADS = new Set(rules.continentalOlympiads);
  SPECIAL_SERIES = new Set(rules.specialSeries);
  EVENT_POINTS = new Map(Object.entries(rules.eventPoints ?? {}));
  EVENT_DETAILS = rules.eventDetails ?? [];
  EVENT_DETAIL_MAP = new Map(EVENT_DETAILS.map((d) => [d.key, d]));
}

export function getScoringModelMeta() {
  return {
    refYear: REF_YEAR,
    defaultDecay: DEFAULT_DECAY,
    beta: POWER_LAW_BETA,
    worldGoldBase: WORLD_GOLD_BASE,
    canonicalWorldTeam: CANONICAL_WORLD_TEAM,
    canonicalSelectionSize: CANONICAL_SELECTION_SIZE,
  };
}

export function getEventPrestigeDetails(): EventPrestigeDetail[] {
  return EVENT_DETAILS;
}

export function getWorldOlympiads(): ReadonlySet<string> {
  return WORLD_OLYMPIADS;
}

/** Structural power-law fallback used only before dicts.odb.gz loads. */
function fallbackPowerLawPoints(series: string, stage: string, awardLevel: number): number {
  const k0 = CANONICAL_WORLD_TEAM;
  const fromK = (k: number) =>
    Math.round(WORLD_GOLD_BASE * Math.pow(k0 / Math.max(1, k), POWER_LAW_BETA) * 10) / 10;

  if (WORLD_OLYMPIADS.has(series)) {
    const rel = awardLevel === 1 ? 1 : awardLevel === 2 ? 3 : awardLevel === 3 ? 6 : 12;
    return fromK(k0 * Math.sqrt(rel));
  }
  if (stage === "selection") {
    return fromK(CANONICAL_SELECTION_SIZE);
  }
  if (CONTINENTAL_OLYMPIADS.has(series)) {
    const rel = awardLevel === 1 ? 1 : awardLevel === 2 ? 3 : awardLevel === 3 ? 6 : 12;
    return fromK(100 * Math.sqrt(rel));
  }
  if (stage === "national" || stage === "national_final") {
    return fromK(awardLevel === 1 ? 175 : awardLevel === 2 ? 420 : awardLevel === 3 ? 560 : 2000);
  }
  if (SPECIAL_SERIES.has(series) || stage === "special") {
    return fromK(awardLevel === 1 ? 200 : awardLevel === 2 ? 600 : awardLevel === 3 ? 1500 : 5000);
  }
  if (series === "csp-s") {
    return fromK(awardLevel === 1 ? 9000 : awardLevel === 2 ? 60000 : 200000);
  }
  if (series === "csp-j" || series === "noip-junior") {
    return awardLevel === 1 ? 0.5 : 0.1;
  }
  if (stage === "regional" || stage === "league") {
    return fromK(awardLevel === 1 ? 2100 : awardLevel === 2 ? 10000 : awardLevel === 3 ? 18000 : 50000);
  }
  return 0;
}

/** Exact single-record point lookup aligned 1:1 with backend scoring model. */
export function computeRecordPoints(
  subject: string | null | undefined,
  series: string | null | undefined,
  stage: string | null | undefined,
  recordType: string | null | undefined,
  awardLevel: number | null | undefined,
  result: string | null | undefined
): number {
  const ev = normalizeEffectiveEvent(subject, series, stage, recordType, awardLevel, result);
  if (!ev) return 0;
  if (EVENT_POINTS.size > 0) {
    return EVENT_POINTS.get(ev.key) ?? 0;
  }
  return fallbackPowerLawPoints(ev.series, ev.stage, ev.awardLevel);
}

/** Convenience helper for callers with (series, stage, awardLevel, subject?, recordType?, result?). */
export function computeBasePoints(
  series: string | null | undefined,
  stage: string | null | undefined,
  awardLevel: number | null | undefined,
  subject?: string | null,
  recordType?: string | null,
  result?: string | null
): number {
  if (subject) {
    return computeRecordPoints(subject, series, stage, recordType ?? null, awardLevel, result ?? null);
  }
  const ser = (series || "").trim().toLowerCase();
  const stg = (stage || "").trim().toLowerCase();
  const lvl = awardLevel ? Number(awardLevel) : 0;
  return fallbackPowerLawPoints(ser, stg, lvl);
}

export interface PersonScoreSummary {
  totalScore: number;
  decayedScore: number;
  retireYear: number | null;
  retiredYears: number;
  isActive: boolean;
}

/** Compute pure-accumulation historical total & post-retirement decayed score for a PersonCluster. */
export function scorePersonCluster(
  cluster: PersonCluster,
  decay: number = DEFAULT_DECAY,
  refYear: number = REF_YEAR
): PersonScoreSummary {
  const breakdown = getPersonScoringBreakdown(cluster);
  let total = 0;
  for (const item of breakdown) total += item.points;

  const retireYear =
    cluster.cohort !== null && cluster.maxYear !== null
      ? Math.max(cluster.cohort, cluster.maxYear)
      : cluster.maxYear;
  const retiredYears = retireYear !== null ? Math.max(0, refYear - retireYear) : 0;
  const decayed = total * Math.pow(decay, retiredYears);

  return {
    totalScore: Math.round(total * 10) / 10,
    decayedScore: Math.round(decayed * 10) / 10,
    retireYear,
    retiredYears,
    isActive: retiredYears === 0,
  };
}

export interface ScoringEventDetail {
  key: string;
  eventKey: string;
  subject: SubjectId;
  year: number | null;
  series: string | null;
  stage: string | null;
  result: string | null;
  awardLevel: number | null;
  basePoints: number;
  repeatRank: number;
  points: number;
  kEff: number | null;
  method: string | null;
  record: RecordRow;
}

/**
 * Return deduplicated scoring events for a person cluster with symmetric
 * Harmonic Repeat Accumulation (`W / k` for the k-th win of the same contest series across years).
 * Deduplicates ONLY duplicate notices of the exact same contest `(subject, year, series, stage)`.
 */
export function getPersonScoringBreakdown(cluster: PersonCluster): ScoringEventDetail[] {
  const dedup = new Map<
    string,
    { basePts: number; pubRank: number; ev: NormalizedEvent; record: RecordRow }
  >();

  for (const r of cluster.records as RecordRow[]) {
    const ev = normalizeEffectiveEvent(
      r.subject,
      r.series,
      r.stage,
      r.record_type ?? null,
      r.award_level,
      r.result
    );
    if (!ev) continue;
    const basePts =
      EVENT_POINTS.size > 0
        ? (EVENT_POINTS.get(ev.key) ?? 0)
        : fallbackPowerLawPoints(ev.series, ev.stage, ev.awardLevel);
    if (basePts <= 0) continue;

    const pubRank =
      r.publication_status === "published" || r.publication_status === "corrected" ? 2 : 1;
    const dkey = contestDedupKey(r.year, ev);
    const prev = dedup.get(dkey);
    if (!prev || basePts > prev.basePts || (basePts === prev.basePts && pubRank > prev.pubRank)) {
      dedup.set(dkey, { basePts, pubRank, ev, record: r });
    }
  }

  // Sort by basePoints desc then year desc so k=1 is always the highest achievement in each contest series
  const ordered = Array.from(dedup.entries()).sort(
    (a, b) => b[1].basePts - a[1].basePts || (b[1].record.year ?? 0) - (a[1].record.year ?? 0)
  );
  const repeatCounts = new Map<string, number>();

  const out: ScoringEventDetail[] = [];
  for (const [dkey, item] of ordered) {
    const rkey = contestRepeatKey(item.ev);
    const k = (repeatCounts.get(rkey) ?? 0) + 1;
    repeatCounts.set(rkey, k);
    const effPts = item.basePts / k;
    const meta = EVENT_DETAIL_MAP.get(item.ev.key);
    out.push({
      key: dkey,
      eventKey: item.ev.key,
      subject: item.ev.subject,
      year: item.record.year,
      series: item.ev.series,
      stage: item.ev.stage,
      result: item.record.result,
      awardLevel: item.ev.awardLevel || null,
      basePoints: Math.round(item.basePts * 10) / 10,
      repeatRank: k,
      points: Math.round(effPts * 10) / 10,
      kEff: meta ? meta.kEff : null,
      method: meta ? meta.method : null,
      record: item.record,
    });
  }

  return out.sort((a, b) => b.points - a.points || (b.year ?? 0) - (a.year ?? 0));
}

/** Dynamically compute a school's decayed score for any decay factor lambda. */
export function computeSchoolDecayed(
  item: SchoolRankingItem,
  decay: number,
  refYear: number,
  subject: SubjectId | ""
): number {
  if (subject) {
    const baseDecayed = item.bySubjectDecayed[subject] || 0;
    if (Math.abs(decay - DEFAULT_DECAY) < 1e-6) return baseDecayed;
    const ratio =
      item.decayedScore > 0
        ? computeSchoolDecayed(item, decay, refYear, "") / item.decayedScore
        : 1;
    return Math.round(baseDecayed * ratio * 10) / 10;
  }
  let sum = 0;
  for (const [yearStr, pts] of Object.entries(item.byRetireYear)) {
    const y = parseInt(yearStr, 10);
    const t = Math.max(0, refYear - y);
    sum += pts * Math.pow(decay, t);
  }
  return Math.round(sum * 10) / 10;
}

export function computePersonDecayed(
  item: PersonRankingItem,
  decay: number,
  refYear: number,
  subject: SubjectId | ""
): number {
  const base = subject ? item.bySubject[subject] || 0 : item.totalScore;
  const t = Math.max(0, refYear - item.retireYear);
  return Math.round(base * Math.pow(decay, t) * 10) / 10;
}

/**
 * Return exact full-database five-subject calibration factors for default decay,
 * or dynamically recompute decayed factors when the user selects another lambda.
 */
export function getEffectiveSubjectCalibration(
  rankings: RankingsData,
  decay: number
): SubjectCalibrationData {
  const baseCal = rankings.subjectCalibration;
  if (baseCal && Math.abs(decay - rankings.defaultDecay) < 1e-6) {
    return baseCal;
  }

  // Recompute Top-10 decayed person benchmarks & equal-mass school factors for custom lambda
  const personTop10Decayed = {} as Record<SubjectId, number>;
  const personTop10Total = {} as Record<SubjectId, number>;
  const personDecayedFactors = {} as Record<SubjectId, number>;
  const personTotalFactors = {} as Record<SubjectId, number>;

  for (const sub of ALL_SUBJECTS) {
    const decVals: number[] = [];
    const totVals: number[] = [];
    for (const p of rankings.persons) {
      const raw = p.bySubject[sub] || 0;
      if (raw <= 0) continue;
      totVals.push(raw);
      const t = Math.max(0, rankings.refYear - p.retireYear);
      decVals.push(raw * Math.pow(decay, t));
    }
    decVals.sort((a, b) => b - a);
    totVals.sort((a, b) => b - a);
    const kDec = Math.min(10, decVals.length);
    const kTot = Math.min(10, totVals.length);
    const mDec = kDec > 0 ? decVals.slice(0, kDec).reduce((a, b) => a + b, 0) / kDec : 1;
    const mTot = kTot > 0 ? totVals.slice(0, kTot).reduce((a, b) => a + b, 0) / kTot : 1;
    personTop10Decayed[sub] = Math.round(mDec * 10) / 10;
    personTop10Total[sub] = baseCal ? baseCal.personTop10Total[sub] : Math.round(mTot * 10) / 10;
  }

  const meanPDec =
    ALL_SUBJECTS.reduce((acc, s) => acc + personTop10Decayed[s], 0) / ALL_SUBJECTS.length;
  const meanPTot =
    ALL_SUBJECTS.reduce((acc, s) => acc + personTop10Total[s], 0) / ALL_SUBJECTS.length;
  for (const sub of ALL_SUBJECTS) {
    personDecayedFactors[sub] = personTop10Decayed[sub] > 0 ? meanPDec / personTop10Decayed[sub] : 1;
    personTotalFactors[sub] = baseCal
      ? baseCal.personTotalFactors[sub]
      : personTop10Total[sub] > 0
        ? meanPTot / personTop10Total[sub]
        : 1;
  }

  const schoolDecMass = { math: 0, physics: 0, chemistry: 0, biology: 0, informatics: 0 } as Record<
    SubjectId,
    number
  >;
  const schoolTotMass = { math: 0, physics: 0, chemistry: 0, biology: 0, informatics: 0 } as Record<
    SubjectId,
    number
  >;
  for (const sc of rankings.schools) {
    const ratio =
      sc.decayedScore > 0 ? computeSchoolDecayed(sc, decay, rankings.refYear, "") / sc.decayedScore : 1;
    for (const sub of ALL_SUBJECTS) {
      schoolDecMass[sub] += (sc.bySubjectDecayed[sub] || 0) * ratio;
      schoolTotMass[sub] += sc.bySubject[sub] || 0;
    }
  }
  const totalSDec = ALL_SUBJECTS.reduce((a, s) => a + schoolDecMass[s], 0) || 1;
  const meanSDec = totalSDec / ALL_SUBJECTS.length;
  const meanSTot = (ALL_SUBJECTS.reduce((a, s) => a + schoolTotMass[s], 0) || 1) / ALL_SUBJECTS.length;
  const schoolDecayedFactors = {} as Record<SubjectId, number>;
  const schoolTotalFactors = {} as Record<SubjectId, number>;
  const schoolDecayedMassShare = {} as Record<SubjectId, number>;
  for (const sub of ALL_SUBJECTS) {
    schoolDecayedFactors[sub] = schoolDecMass[sub] > 0 ? meanSDec / schoolDecMass[sub] : 1;
    schoolTotalFactors[sub] = baseCal
      ? baseCal.schoolTotalFactors[sub]
      : schoolTotMass[sub] > 0
        ? meanSTot / schoolTotMass[sub]
        : 1;
    schoolDecayedMassShare[sub] = Math.round((1000 * schoolDecMass[sub]) / totalSDec) / 10;
  }

  return {
    personDecayedFactors,
    personTotalFactors,
    schoolDecayedFactors,
    schoolTotalFactors,
    personTop10Decayed,
    personTop10Total,
    schoolDecayedMassShare,
  };
}

/** Compute five-subject aligned score for a person (returns raw points when filtering single subject). */
export function computePersonAligned(
  item: PersonRankingItem,
  decay: number,
  refYear: number,
  subject: SubjectId | "",
  cal: SubjectCalibrationData,
  metric: "decayed" | "total"
): number {
  const t = Math.max(0, refYear - item.retireYear);
  const decayMult = metric === "decayed" ? Math.pow(decay, t) : 1;
  if (subject) {
    return Math.round((item.bySubject[subject] || 0) * decayMult * 10) / 10;
  }
  const factors = metric === "decayed" ? cal.personDecayedFactors : cal.personTotalFactors;
  let sum = 0;
  for (const sub of ALL_SUBJECTS) {
    sum += (item.bySubject[sub] || 0) * (factors[sub] ?? 1);
  }
  return Math.round(sum * decayMult * 10) / 10;
}

/** Compute five-subject equal-mass aligned score for a school (returns raw points when filtering single subject). */
export function computeSchoolAligned(
  item: SchoolRankingItem,
  decay: number,
  refYear: number,
  subject: SubjectId | "",
  cal: SubjectCalibrationData,
  metric: "decayed" | "total"
): number {
  if (subject) {
    return metric === "decayed"
      ? computeSchoolDecayed(item, decay, refYear, subject)
      : Math.round((item.bySubject[subject] || 0) * 10) / 10;
  }
  const factors = metric === "decayed" ? cal.schoolDecayedFactors : cal.schoolTotalFactors;
  if (metric === "total") {
    let sum = 0;
    for (const sub of ALL_SUBJECTS) {
      sum += (item.bySubject[sub] || 0) * (factors[sub] ?? 1);
    }
    return Math.round(sum * 10) / 10;
  }
  const ratio =
    Math.abs(decay - DEFAULT_DECAY) < 1e-6 || item.decayedScore <= 0
      ? 1
      : computeSchoolDecayed(item, decay, refYear, "") / item.decayedScore;
  let sum = 0;
  for (const sub of ALL_SUBJECTS) {
    sum += (item.bySubjectDecayed[sub] || 0) * ratio * (factors[sub] ?? 1);
  }
  return Math.round(sum * 10) / 10;
}

export const SCORING_TIERS: { tier: string; examples: string; points: string }[] = [
  {
    tier: "五大国际奥赛",
    examples: "IMO / IPhO(含IdPhO) / IChO / IBO / IOI",
    points: "金 1000 · 银 719.2 · 铜 584.2 · 表扬 474.5（五科对称）",
  },
  {
    tier: "国家集训队",
    examples: "五科国家集训队（50~60 人统一均值 52）",
    points: "233.4（五科严格等价）",
  },
  {
    tier: "洲际国际奥赛",
    examples: "APhO / IMChO / EGMO",
    points: "按中国队实测国内主线水平 + 国际 1:2:3 规程自动测算",
  },
  {
    tier: "全国决赛金/银/铜",
    examples: "NOI / CNBO / CPhO / CChO / CMO",
    points: "按近年实测累计获奖人数幂律计算（约 53 ~ 239 分）",
  },
  {
    tier: "专项 / 选修 / 认证赛",
    examples: "CTS / APIO / NOI WC / 女生赛 / CSP-S/J",
    points: "按获奖者同赛季主线对数几何均值等值校准 + 保序回归 PAVA",
  },
  {
    tier: "五大省级联赛",
    examples: "高联 / CPhO复赛 / CChO初赛 / 生物联赛 / NOIP",
    points: "Horvitz-Thompson 分省修正后计算（省一约 24 ~ 31 分）",
  },
  {
    tier: "跨年调和累加 + 五科对齐",
    examples: "取消选手重合度扣重；同赛事第 k 次按 1/k 累加",
    points: "全五科综合榜按各科 Top-10 / 等质量自动对齐赛制差异",
  },
];
