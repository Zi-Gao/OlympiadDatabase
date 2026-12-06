import type { PersonCluster } from "./entityGraph";
import type { PersonRankingItem, RecordRow, SchoolRankingItem, SubjectId } from "../types/data";

export const REF_YEAR = 2026;
export const DEFAULT_DECAY = 0.8;

const WORLD_OLYMPIADS = new Set(["imo", "ipho", "icho", "ibo", "ioi"]);
const CONTINENTAL_OLYMPIADS = new Set(["apho", "egmo", "imcho", "idpho"]);
const SPECIAL_SERIES = new Set(["apio", "noi-winter-camp", "cts", "noi-girls"]);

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
  if (ser === "csp-j-s") {
    return lvl === 1 ? 10 : lvl === 2 ? 4 : lvl === 3 ? 1.5 : 0.5;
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
  { tier: "CSP-J/S 第二轮", examples: "CCF CSP-J/S 认证评级", points: "一级 10 · 二级 4 · 三级 1.5" },
];
