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

/** Synchronize frontend scoring constants with backend-exported dicts.odb.gz rules. */
export function applyScoringRules(rules: {
  refYear: number;
  defaultDecay: number;
  worldOlympiads: string[];
  continentalOlympiads: string[];
  specialSeries: string[];
}): void {
  REF_YEAR = rules.refYear;
  DEFAULT_DECAY = rules.defaultDecay;
  WORLD_OLYMPIADS = new Set(rules.worldOlympiads);
  CONTINENTAL_OLYMPIADS = new Set(rules.continentalOlympiads);
  SPECIAL_SERIES = new Set(rules.specialSeries);
}

export function computeBasePoints(
  series: string | null | undefined,
  stage: string | null | undefined,
  awardLevel: number | null | undefined
): number {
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
  const dedup = new Map<string, number>();
  for (const r of cluster.records as RecordRow[]) {
    const pts = computeBasePoints(r.series, r.stage, r.award_level);
    const key = `${r.subject}::${r.year ?? ""}::${r.series ?? ""}::${r.stage ?? ""}`;
    const prev = dedup.get(key) ?? -1;
    if (pts > prev) dedup.set(key, pts);
  }
  let total = 0;
  for (const pts of dedup.values()) total += pts;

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
  const map = new Map<string, ScoringEventDetail>();
  for (const r of cluster.records as RecordRow[]) {
    const pts = computeBasePoints(r.series, r.stage, r.award_level);
    const key = `${r.subject}::${r.year ?? ""}::${r.series ?? ""}::${r.stage ?? ""}`;
    const prev = map.get(key);
    if (!prev || pts > prev.points) {
      map.set(key, {
        key,
        subject: r.subject,
        year: r.year,
        series: r.series,
        stage: r.stage,
        result: r.result,
        awardLevel: r.award_level,
        points: pts,
        record: r,
      });
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => b.points - a.points || (b.year ?? 0) - (a.year ?? 0)
  );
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
  { tier: "五大国际奥赛", examples: "IMO / IPhO / IChO / IBO / IOI", points: "金 300 · 银 220 · 铜 160 · 参赛 100" },
  { tier: "洲际 / 国际专项", examples: "APhO / EGMO / IMChO / IdPhO", points: "金 150 · 银 110 · 铜 80 · 参赛 50" },
  { tier: "国家集训队", examples: "五科国家集训队名单", points: "入选 140" },
  { tier: "全国决赛", examples: "CMO / CPhO / CChO / CNBO / NOI", points: "金 100 · 银 65 · 铜 40 · 其他 20" },
  { tier: "全国专项赛", examples: "APIO / NOI 冬令营 / CTS / 女子赛", points: "一等 45 · 二等 28 · 三等 16" },
  { tier: "省级联赛 / 复赛", examples: "高中数学联赛 / 物理复赛 / 化学初赛 / 生物联赛 / NOIP", points: "省一 25 · 省二 10 · 省三 4" },
  { tier: "CSP-S 第二轮（提高组）", examples: "CCF CSP-S 提高组认证评级", points: "一级 12 · 二级 5 · 三级 2" },
  { tier: "CSP-J / NOIP 普及组", examples: "CCF CSP-J 入门组 / 历史 NOIP 普及组", points: "一等/一级 6 · 二等/二级 2.5 · 三等/三级 1" },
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
