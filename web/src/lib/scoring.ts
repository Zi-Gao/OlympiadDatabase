import type { PersonCluster } from "./entityGraph";
import type {
  PersonRankingItem,
  RankingsData,
  RecordRow,
  SchoolRankingItem,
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

let WORLD_OLYMPIADS = new Set(["imo", "ipho", "icho", "ibo", "ioi"]);
let CONTINENTAL_OLYMPIADS = new Set(["apho", "egmo", "imcho", "idpho"]);
let SPECIAL_SERIES = new Set(["apio", "noi-winter-camp", "cts", "noi-girls"]);

/** Empirical first-principles scoring tables loaded from dicts.odb.gz */
let EVENT_INFO: Map<string, number> = new Map();
let SAME_OVERLAP: Map<string, number> = new Map();
let CROSS_OVERLAP: Map<string, number> = new Map();

function eventKey(
  subject: string | null | undefined,
  series: string | null | undefined,
  stage: string | null | undefined,
  awardLevel: number | null | undefined
): string {
  return `${(subject || "").toLowerCase()}|${(series || "").toLowerCase()}|${(stage || "").toLowerCase()}|${awardLevel ?? 0}`;
}

function lookupOverlap(evA: string, evB: string, isSameYear: boolean, pBaseA: number): number {
  if (isSameYear && evA === evB) return 0.999;
  const pairKey = evA <= evB ? `${evA}||${evB}` : `${evB}||${evA}`;
  const table = isSameYear ? SAME_OVERLAP : CROSS_OVERLAP;
  const ov = table.get(pairKey);
  return ov !== undefined && ov > pBaseA ? ov : pBaseA;
}

/** Synchronize frontend scoring constants with backend-exported dicts.odb.gz rules. */
export function applyScoringRules(rules: {
  refYear: number;
  defaultDecay: number;
  worldOlympiads: string[];
  continentalOlympiads: string[];
  specialSeries: string[];
  eventInfo?: Record<string, number>;
  sameOverlap?: Record<string, number>;
  crossOverlap?: Record<string, number>;
}): void {
  REF_YEAR = rules.refYear;
  DEFAULT_DECAY = rules.defaultDecay;
  WORLD_OLYMPIADS = new Set(rules.worldOlympiads);
  CONTINENTAL_OLYMPIADS = new Set(rules.continentalOlympiads);
  SPECIAL_SERIES = new Set(rules.specialSeries);
  EVENT_INFO = new Map(Object.entries(rules.eventInfo ?? {}));
  SAME_OVERLAP = new Map(Object.entries(rules.sameOverlap ?? {}));
  CROSS_OVERLAP = new Map(Object.entries(rules.crossOverlap ?? {}));
}

export function computeBasePoints(
  series: string | null | undefined,
  stage: string | null | undefined,
  awardLevel: number | null | undefined,
  subject?: string | null
): number {
  if (subject && EVENT_INFO.size > 0) {
    const inf = EVENT_INFO.get(eventKey(subject, series, stage, awardLevel));
    if (inf !== undefined) return Math.round(inf * inf * 10) / 10;
  }
  const ser = (series || "").toLowerCase();
  const stg = (stage || "").toLowerCase();
  const lvl = awardLevel ?? 0;

  if (WORLD_OLYMPIADS.has(ser)) {
    return lvl === 1 ? 300 : lvl === 2 ? 220 : lvl === 3 ? 160 : 100;
  }
  if (CONTINENTAL_OLYMPIADS.has(ser)) {
    return lvl === 1 ? 150 : lvl === 2 ? 110 : lvl === 3 ? 80 : 50;
  }
  if (stg === "selection") {
    return 140;
  }
  if (stg === "national" || stg === "national_final") {
    return lvl === 1 ? 100 : lvl === 2 ? 65 : lvl === 3 ? 40 : 20;
  }
  if (SPECIAL_SERIES.has(ser) || stg === "special") {
    return lvl === 1 ? 45 : lvl === 2 ? 28 : lvl === 3 ? 16 : 8;
  }
  if (ser === "csp-s") {
    return lvl === 1 ? 12 : lvl === 2 ? 5 : lvl === 3 ? 2 : 0.8;
  }
  if (ser === "csp-j" || ser === "noip-junior") {
    return lvl === 1 ? 6 : lvl === 2 ? 2.5 : lvl === 3 ? 1 : 0.3;
  }
  if (ser === "csp-j-s") {
    return lvl === 1 ? 10 : lvl === 2 ? 4 : lvl === 3 ? 1.5 : 0.5;
  }
  if (ser === "noi-online-s" || ser === "noi-online-j" || ser === "noi-spring" || ser === "ccf-rating") {
    return lvl === 1 ? 4 : lvl === 2 ? 2 : lvl === 3 ? 1 : 0.5;
  }
  if (stg === "regional" || stg === "league") {
    return lvl === 1 ? 25 : lvl === 2 ? 10 : lvl === 3 ? 4 : 2;
  }
  return lvl === 1 ? 15 : lvl === 2 ? 8 : lvl === 3 ? 3 : 1;
}

export interface PersonScoreSummary {
  totalScore: number;
  decayedScore: number;
  retireYear: number | null;
  retiredYears: number;
  isActive: boolean;
}

/** Compute deduplicated historical total & post-retirement decayed score for a PersonCluster. */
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
  subject: SubjectId;
  year: number | null;
  series: string | null;
  stage: string | null;
  result: string | null;
  awardLevel: number | null;
  points: number;
  record: RecordRow;
}

/** Return deduplicated scoring events for a person cluster, sorted by points desc then year desc. */
export function getPersonScoringBreakdown(cluster: PersonCluster): ScoringEventDetail[] {
  const dedup = new Map<string, { baseInfo: number; evKey: string; record: RecordRow }>();
  const useEmpirical = EVENT_INFO.size > 0;

  for (const r of cluster.records as RecordRow[]) {
    const evKey = eventKey(r.subject, r.series, r.stage, r.award_level);
    const baseInfo = useEmpirical
      ? (EVENT_INFO.get(evKey) ?? 1.0)
      : Math.sqrt(Math.max(0, computeBasePoints(r.series, r.stage, r.award_level, r.subject)));
    const key = `${r.subject}::${r.year ?? ""}::${(r.series || "").toLowerCase()}::${(r.stage || "").toLowerCase()}`;
    const prev = dedup.get(key);
    if (!prev || baseInfo > prev.baseInfo) {
      dedup.set(key, { baseInfo, evKey, record: r });
    }
  }

  // Group by subject and apply first-principles chain-rule (peak first, overlap deduplication)
  const bySubject = new Map<string, { key: string; baseInfo: number; evKey: string; record: RecordRow }[]>();
  for (const [key, val] of dedup.entries()) {
    const sub = val.record.subject;
    const arr = bySubject.get(sub) ?? [];
    arr.push({ key, ...val });
    bySubject.set(sub, arr);
  }

  const out: ScoringEventDetail[] = [];
  for (const items of bySubject.values()) {
    items.sort((a, b) => b.baseInfo - a.baseInfo || (b.record.year ?? 0) - (a.record.year ?? 0));
    const seen: { year: number | null; evKey: string }[] = [];
    for (const item of items) {
      let pts: number;
      if (!useEmpirical) {
        pts = Math.round(item.baseInfo * item.baseInfo * 10) / 10;
      } else if (seen.length === 0) {
        pts = Math.round(item.baseInfo * item.baseInfo * 10) / 10;
      } else {
        const pBase = Math.min(0.99, Math.pow(2, -item.baseInfo));
        let maxOv = pBase;
        for (const prev of seen) {
          const sameYr = prev.year !== null && item.record.year !== null && prev.year === item.record.year;
          const ov = lookupOverlap(item.evKey, prev.evKey, sameYr, pBase);
          if (ov > maxOv) maxOv = ov;
        }
        const dInf = Math.max(0, -Math.log2(maxOv));
        pts = Math.round(dInf * dInf * 10) / 10;
      }
      seen.push({ year: item.record.year, evKey: item.evKey });
      out.push({
        key: item.key,
        subject: item.record.subject,
        year: item.record.year,
        series: item.record.series,
        stage: item.record.stage,
        result: item.record.result,
        awardLevel: item.record.award_level,
        points: pts,
        record: item.record,
      });
    }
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
    // For single subject, scale proportionally when decay differs from default 0.80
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

export const SCORING_TIERS: { tier: string; examples: string; points: string }[] = [
  { tier: "单奖客观信息量 I(e)", examples: "累计尾部概率 K_cum / (r_attend · √(N₀·N_subject))", points: "按实测稀缺度自动计算 I(e)²，金 > 银 > 铜严格单调" },
  { tier: "五大国际奥赛", examples: "IMO / IPhO / IChO / IBO / IOI", points: "约 200 ~ 230（按累计人数与几何平均基数自动算出）" },
  { tier: "国家集训队 / NOI 金牌", examples: "五科集训队 · NOI 金牌（50~60 人）", points: "约 115 ~ 135（五科天然等价）" },
  { tier: "全国决赛金/银/铜", examples: "CMO / CPhO / CChO / CNBO / NOI 银铜", points: "约 50 ~ 100（由各科实际获奖人数决定）" },
  { tier: "选修 / 专项 / 洲际赛", examples: "APIO / NOI WC / APhO / EGMO / IMChO / 女子赛", points: "按主线选手实测参与率 r_attend 还原等效排名" },
  { tier: "省级联赛 / NOIP / CSP", examples: "五科省一 / NOIP 一等 / CSP-S / CSP-J", points: "省一约 28 ~ 40 · 省二三与普及组按累计人数递减" },
  { tier: "多奖叠加去重", examples: "同赛季晋级赛 · 跨年连任 · 子集榜单", points: "按对称重叠系数 Overlap 自动扣重，跨科/独立赛全额累加" },
];

// ============================================================================
// Cross-Subject Alignment & Award Prestige Calibration
// ============================================================================

export interface SubjectCalibration {
  /** Equal-mass alignment factor per subject for school decayed scores (all 5 subjects share 20% mass). */
  schoolDecayedFactors: Record<SubjectId, number>;
  /** Equal-mass alignment factor per subject for school historical total scores. */
  schoolTotalFactors: Record<SubjectId, number>;
  /** Top-5 National Team anchor (= 500 std pts) alignment factor per subject for person decayed scores. */
  personDecayedFactors: Record<SubjectId, number>;
  /** Top-5 National Team anchor (= 500 std pts) alignment factor per subject for person historical scores. */
  personTotalFactors: Record<SubjectId, number>;
  /** Raw total decayed school score mass per subject (for transparency display). */
  schoolDecayedMass: Record<SubjectId, number>;
  /** Raw Top-5 mean decayed person score per subject (for transparency display). */
  personTop5Decayed: Record<SubjectId, number>;
}

const PERSON_BENCHMARK_TARGET = 500;

/**
 * Compute empirical cross-subject normalization factors from the rankings dataset:
 * - Schools: equal-mass alignment so each of the 5 subjects contributes 20% of total leaderboard mass,
 *   preventing subjects with more competition tiers (e.g. Informatics CSP/WC/APIO/NOIP/NOI) from dominating.
 * - Persons: Top-5 National Team anchor (IMO/IPhO/IChO/IBO/IOI each have 4-6 national team members),
 *   aligning each discipline's elite ceiling to 500 standard points.
 */
export function computeSubjectCalibration(
  rankings: RankingsData,
  decay: number = DEFAULT_DECAY
): SubjectCalibration {
  const schoolDecayedMass: Record<SubjectId, number> = {
    math: 0,
    physics: 0,
    chemistry: 0,
    biology: 0,
    informatics: 0,
  };
  const schoolTotalMass: Record<SubjectId, number> = {
    math: 0,
    physics: 0,
    chemistry: 0,
    biology: 0,
    informatics: 0,
  };

  for (const s of rankings.schools) {
    const ratio =
      Math.abs(decay - DEFAULT_DECAY) < 1e-6 || s.decayedScore <= 0
        ? 1
        : computeSchoolDecayed(s, decay, rankings.refYear, "") / s.decayedScore;
    for (const sub of ALL_SUBJECTS) {
      schoolTotalMass[sub] += s.bySubject[sub] || 0;
      schoolDecayedMass[sub] += (s.bySubjectDecayed[sub] || 0) * ratio;
    }
  }

  const meanSchoolDecayed =
    ALL_SUBJECTS.reduce((acc, sub) => acc + schoolDecayedMass[sub], 0) / ALL_SUBJECTS.length;
  const meanSchoolTotal =
    ALL_SUBJECTS.reduce((acc, sub) => acc + schoolTotalMass[sub], 0) / ALL_SUBJECTS.length;

  const schoolDecayedFactors = {} as Record<SubjectId, number>;
  const schoolTotalFactors = {} as Record<SubjectId, number>;
  for (const sub of ALL_SUBJECTS) {
    schoolDecayedFactors[sub] =
      schoolDecayedMass[sub] > 0 ? meanSchoolDecayed / schoolDecayedMass[sub] : 1;
    schoolTotalFactors[sub] =
      schoolTotalMass[sub] > 0 ? meanSchoolTotal / schoolTotalMass[sub] : 1;
  }

  // Persons: Top-5 National Team anchor per subject
  const personDecayedFactors = {} as Record<SubjectId, number>;
  const personTotalFactors = {} as Record<SubjectId, number>;
  const personTop5Decayed = {} as Record<SubjectId, number>;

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
    const kDec = Math.min(5, decVals.length);
    const kTot = Math.min(5, totVals.length);
    const avgDec = kDec > 0 ? decVals.slice(0, kDec).reduce((a, b) => a + b, 0) / kDec : 0;
    const avgTot = kTot > 0 ? totVals.slice(0, kTot).reduce((a, b) => a + b, 0) / kTot : 0;
    personTop5Decayed[sub] = Math.round(avgDec * 10) / 10;
    personDecayedFactors[sub] = avgDec > 0 ? PERSON_BENCHMARK_TARGET / avgDec : 1;
    personTotalFactors[sub] = avgTot > 0 ? PERSON_BENCHMARK_TARGET / avgTot : 1;
  }

  return {
    schoolDecayedFactors,
    schoolTotalFactors,
    personDecayedFactors,
    personTotalFactors,
    schoolDecayedMass,
    personTop5Decayed,
  };
}

/** Compute cross-subject normalized school score (decayed or historical total). */
export function computeSchoolNormalized(
  item: SchoolRankingItem,
  decay: number,
  refYear: number,
  subject: SubjectId | "",
  cal: SubjectCalibration,
  metric: "decayed" | "total"
): number {
  const factors = metric === "decayed" ? cal.schoolDecayedFactors : cal.schoolTotalFactors;
  if (subject) {
    const raw =
      metric === "decayed"
        ? computeSchoolDecayed(item, decay, refYear, subject)
        : item.bySubject[subject] || 0;
    return Math.round(raw * factors[subject] * 10) / 10;
  }
  if (metric === "total") {
    let sum = 0;
    for (const sub of ALL_SUBJECTS) {
      sum += (item.bySubject[sub] || 0) * factors[sub];
    }
    return Math.round(sum * 10) / 10;
  }
  const ratio =
    Math.abs(decay - DEFAULT_DECAY) < 1e-6 || item.decayedScore <= 0
      ? 1
      : computeSchoolDecayed(item, decay, refYear, "") / item.decayedScore;
  let sum = 0;
  for (const sub of ALL_SUBJECTS) {
    sum += (item.bySubjectDecayed[sub] || 0) * ratio * factors[sub];
  }
  return Math.round(sum * 10) / 10;
}

/** Compute cross-subject normalized person score (decayed or historical total). */
export function computePersonNormalized(
  item: PersonRankingItem,
  decay: number,
  refYear: number,
  subject: SubjectId | "",
  cal: SubjectCalibration,
  metric: "decayed" | "total"
): number {
  const factors = metric === "decayed" ? cal.personDecayedFactors : cal.personTotalFactors;
  const t = Math.max(0, refYear - item.retireYear);
  const decayMult = metric === "decayed" ? Math.pow(decay, t) : 1;
  if (subject) {
    return Math.round((item.bySubject[subject] || 0) * factors[subject] * decayMult * 10) / 10;
  }
  let sum = 0;
  for (const sub of ALL_SUBJECTS) {
    sum += (item.bySubject[sub] || 0) * factors[sub];
  }
  return Math.round(sum * decayMult * 10) / 10;
}

export interface AwardPrestigeStatRaw {
  subject: SubjectId;
  series: string;
  stage: string;
  awardLevel: number;
  yearsCount: number;
  totalRecords: number;
  avgPerYear: number;
}

export interface AwardPrestigeRow extends AwardPrestigeStatRaw {
  /** Shannon self-information rarity: log2(50000 / max(avgPerYear, 1)) */
  rarityBits: number;
  /** Raw tier points before subject alignment */
  rawPoints: number;
  /** Subject-aligned prestige score (school equal-mass calibration) */
  alignedPoints: number;
  /** Empirical rarity-calibrated prestige score */
  empiricalPrestige: number;
}

const REFERENCE_ANNUAL_COHORT = 50000;

/**
 * Enrich empirical award statistics with Shannon rarity (bits) and
 * cross-subject calibrated prestige scores.
 */
export function computeAwardPrestigeRows(
  rawStats: AwardPrestigeStatRaw[],
  cal: SubjectCalibration | null
): AwardPrestigeRow[] {
  return rawStats
    .map((r) => {
      const rawPoints = computeBasePoints(r.series, r.stage, r.awardLevel || null);
      const rarityBits = Math.max(
        0.5,
        Math.log2(REFERENCE_ANNUAL_COHORT / Math.max(1, r.avgPerYear))
      );
      const subFactor = cal ? cal.personDecayedFactors[r.subject] : 1;
      const alignedPoints = Math.round(rawPoints * subFactor * 10) / 10;
      // Empirical rarity modifier relative to a typical 10-bit (~50/yr) national gold benchmark
      const rarityWeight = Math.min(1.6, Math.max(0.35, rarityBits / 9.0));
      const empiricalPrestige = Math.round(rawPoints * subFactor * rarityWeight * 10) / 10;
      return {
        ...r,
        rarityBits: Math.round(rarityBits * 100) / 100,
        rawPoints,
        alignedPoints,
        empiricalPrestige,
      };
    })
    .sort((a, b) => b.empiricalPrestige - a.empiricalPrestige || a.avgPerYear - b.avgPerYear);
}
