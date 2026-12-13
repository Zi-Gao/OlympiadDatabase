import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Award,
  Building2,
  Download,
  GitFork,
  Search,
  Trophy,
  User,
  Users,
} from "lucide-react";
import type {
  EngineStatus,
  EntityTarget,
  RankingsData,
  RecordRow,
  SchoolTuple,
  SubjectId,
} from "../types/data";
import type { GraphTarget } from "../components/EntityGraphModal";
import { columnarEngine } from "../lib/columnarEngine";
import {
  clusterPersonRecords,
  fetchSchoolCoOccurrence,
  findRelatedSchools,
  normalizeSchoolName,
} from "../lib/entityGraph";
import {
  DEFAULT_DECAY,
  REF_YEAR,
  computeBasePoints,
  scorePersonCluster,
} from "../lib/scoring";
import {
  SUBJECT_LABEL,
  SUBJECT_LIST,
  downloadCsv,
  formatNumber,
} from "../lib/labels";
import { AwardBadge, ProvenanceTag, PubStatusTag, SubjectTag } from "../components/AwardBadge";
import { EngineLoadingPanel } from "../components/EngineLoadingPanel";

interface Props {
  schoolUid?: string;
  school: string;
  region?: string;
  schools: SchoolTuple[];
  rankings: RankingsData | null;
  engineStatus: EngineStatus;
  onRetryBoot?: () => void;
  onBack: () => void;
  onOpenEntity: (target: EntityTarget) => void;
  onOpenGraph: (target: GraphTarget) => void;
  onSearchSchools: (schoolNames: string[]) => void;
  onSelectRecord: (record: RecordRow) => void;
}

const DECAY_PRESETS = [0.7, 0.8, 0.85, 0.9];
const WORLD_SERIES = new Set(["imo", "ipho", "icho", "ibo", "ioi"]);

export function SchoolEntityPage({
  schoolUid,
  school: initialSchool,
  region: initialRegion,
  schools,
  rankings,
  engineStatus,
  onRetryBoot,
  onBack,
  onOpenEntity,
  onOpenGraph,
  onSearchSchools,
  onSelectRecord,
}: Props) {
  const [decay, setDecay] = useState<number>(DEFAULT_DECAY);
  const [includeAliases, setIncludeAliases] = useState<boolean>(true);
  const [subjectFilter, setSubjectFilter] = useState<SubjectId | "">("");
  const [yearFilter, setYearFilter] = useState<string>("");
  const [keyword, setKeyword] = useState<string>("");
  const [cooccur, setCooccur] = useState<
    { school: string; region: string; shared: number; total: number }[]
  >([]);

  const rankingEntry = useMemo(() => {
    if (!rankings) return null;
    if (schoolUid) {
      const byUid = rankings.schools.find((s) => s.schoolUid === schoolUid);
      if (byUid) return byUid;
    }
    if (!initialSchool) return null;
    const norm = normalizeSchoolName(initialSchool);
    return (
      rankings.schools.find(
        (s) =>
          s.school === initialSchool ||
          s.aliases.includes(initialSchool) ||
          normalizeSchoolName(s.school) === norm
      ) || null
    );
  }, [rankings, schoolUid, initialSchool]);

  const school = initialSchool || rankingEntry?.school || "";

  const schoolTuple = useMemo(
    () => schools.find((s) => s[0] === school),
    [schools, school]
  );

  const resolvedRegion =
    initialRegion || rankingEntry?.region || schoolTuple?.[2] || "";

  const relatedSchools = useMemo(
    () => findRelatedSchools(school, resolvedRegion, schools, 10),
    [school, resolvedRegion, schools]
  );

  // Resolve authoritative school_uid from prop, rankings, or exact school lookup in columnar engine
  const authoritativeSchoolUid = useMemo(() => {
    if (schoolUid) return schoolUid;
    if (rankingEntry?.schoolUid) return rankingEntry.schoolUid;
    if (engineStatus.phase === "ready" && school) {
      const sample = columnarEngine.getSchoolRecords([school], 1);
      if (sample.length > 0 && sample[0].school_uid) {
        return sample[0].school_uid;
      }
    }
    return undefined;
  }, [schoolUid, rankingEntry?.schoolUid, engineStatus.phase, school]);

  // Fetch records from columnar engine:
  // When includeAliases is on, prefer authoritative school_uid (resolved by backend SQLite)
  // so cross-city branches are never merged by frontend heuristics.
  const records = useMemo(() => {
    if (engineStatus.phase !== "ready") return [];
    if (includeAliases && authoritativeSchoolUid) {
      const byUid = columnarEngine.getSchoolRecordsByUid(authoritativeSchoolUid, 20000);
      if (byUid.length > 0) return byUid;
    }
    if (!includeAliases) {
      return columnarEngine.getSchoolRecords([school], 20000);
    }
    const fallbackNames = new Set<string>([school]);
    if (rankingEntry) {
      for (const a of rankingEntry.aliases) fallbackNames.add(a);
    }
    for (const r of relatedSchools) {
      if (r.kind === "alias") fallbackNames.add(r.school);
    }
    return columnarEngine.getSchoolRecords(Array.from(fallbackNames), 20000);
  }, [engineStatus.phase, includeAliases, authoritativeSchoolUid, school, rankingEntry, relatedSchools]);

  // Derive actual merged alias names from authoritative UID records (or rankingEntry)
  const aliasNames = useMemo(() => {
    const counts = new Map<string, number>();
    if (includeAliases && authoritativeSchoolUid && records.length > 0) {
      for (const r of records) {
        if (r.school) counts.set(r.school, (counts.get(r.school) ?? 0) + 1);
      }
      if (counts.size > 0) {
        return Array.from(counts.entries())
          .sort((a, b) => b[1] - a[1])
          .map(([name]) => name);
      }
    }
    const set = new Set<string>([school]);
    if (rankingEntry) {
      for (const a of rankingEntry.aliases) set.add(a);
    }
    if (!authoritativeSchoolUid) {
      for (const r of relatedSchools) {
        if (r.kind === "alias") set.add(r.school);
      }
    }
    return Array.from(set);
  }, [includeAliases, authoritativeSchoolUid, records, school, rankingEntry, relatedSchools]);

  const activeSchoolNames = useMemo(
    () => (includeAliases ? aliasNames : [school]),
    [includeAliases, aliasNames, school]
  );

  // Fetch co-occurring schools
  useEffect(() => {
    if (engineStatus.phase !== "ready") return;
    let cancelled = false;
    fetchSchoolCoOccurrence(school, resolvedRegion)
      .then((list) => {
        if (!cancelled) setCooccur(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [school, resolvedRegion, engineStatus.phase]);

  const resolvedSchoolUid =
    authoritativeSchoolUid || records.find((r) => r.school_uid)?.school_uid || undefined;

  // Compute full school profile live from records
  const profile = useMemo(() => {
    if (records.length === 0) return null;

    const refYear = rankings?.refYear ?? REF_YEAR;
    const clusters = clusterPersonRecords(records);

    let totalScore = 0;
    let decayedScore = 0;
    let activeStudents = 0;
    const bySubjectTotal: Record<SubjectId, number> = {
      math: 0,
      physics: 0,
      chemistry: 0,
      biology: 0,
      informatics: 0,
    };
    const bySubjectCount: Record<SubjectId, number> = {
      math: 0,
      physics: 0,
      chemistry: 0,
      biology: 0,
      informatics: 0,
    };
    const byYearMap = new Map<
      number,
      { year: number; records: number; award1: number; points: number }
    >();

    let intlGold = 0;
    let selectionCount = 0;
    let nationalGold = 0;
    let regionalFirst = 0;

    // Score each student cluster to avoid double-counting provisional + published
    const scoredStudents = clusters.map((c) => {
      const sc = scorePersonCluster(c, decay, refYear);
      totalScore += sc.totalScore;
      decayedScore += sc.decayedScore;
      if (sc.isActive) activeStudents += 1;

      const dedup = new Map<
        string,
        { pts: number; subject: SubjectId; year: number | null; series: string; stage: string; level: number | null }
      >();
      for (const r of c.records) {
        const pts = computeBasePoints(r.series, r.stage, r.award_level);
        const key = `${r.subject}::${r.year ?? ""}::${r.series ?? ""}::${r.stage ?? ""}`;
        const prev = dedup.get(key);
        if (!prev || pts > prev.pts) {
          dedup.set(key, {
            pts,
            subject: r.subject,
            year: r.year,
            series: (r.series || "").toLowerCase(),
            stage: (r.stage || "").toLowerCase(),
            level: r.award_level,
          });
        }
      }

      let bestPts = 0;
      let topAward = "";
      for (const ev of dedup.values()) {
        bySubjectTotal[ev.subject] += ev.pts;
        if (ev.year !== null) {
          const yb = byYearMap.get(ev.year) || {
            year: ev.year,
            records: 0,
            award1: 0,
            points: 0,
          };
          yb.points += ev.pts;
          byYearMap.set(ev.year, yb);
        }
        if (WORLD_SERIES.has(ev.series) && ev.level === 1) intlGold += 1;
        else if (ev.stage === "selection") selectionCount += 1;
        else if ((ev.stage === "national" || ev.stage === "national_final") && ev.level === 1)
          nationalGold += 1;
        else if ((ev.stage === "regional" || ev.stage === "league") && ev.level === 1)
          regionalFirst += 1;
      }

      for (const r of c.records) {
        const pts = computeBasePoints(r.series, r.stage, r.award_level);
        if (pts > bestPts) {
          bestPts = pts;
          topAward = r.result || (r.award_level === 1 ? "一等奖" : "");
        }
      }

      return { cluster: c, score: sc, topAward };
    });

    for (const r of records) {
      bySubjectCount[r.subject] += 1;
      if (r.year !== null) {
        const yb = byYearMap.get(r.year) || {
          year: r.year,
          records: 0,
          award1: 0,
          points: 0,
        };
        yb.records += 1;
        if (r.award_level === 1) yb.award1 += 1;
        byYearMap.set(r.year, yb);
      }
    }

    const years = Array.from(byYearMap.values()).sort((a, b) => b.year - a.year);
    const minYear = years.length ? years[years.length - 1].year : null;
    const maxYear = years.length ? years[0].year : null;

    scoredStudents.sort(
      (a, b) =>
        b.score.totalScore - a.score.totalScore ||
        b.score.decayedScore - a.score.decayedScore
    );

    return {
      totalScore: Math.round(totalScore * 10) / 10,
      decayedScore: Math.round(decayedScore * 10) / 10,
      studentCount: clusters.length,
      activeStudents,
      intlGold,
      selectionCount,
      nationalGold,
      regionalFirst,
      bySubjectTotal,
      bySubjectCount,
      years,
      minYear,
      maxYear,
      topStudents: scoredStudents.slice(0, 30),
    };
  }, [records, decay, rankings]);

  const filteredRecords = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return records.filter((r) => {
      if (subjectFilter && r.subject !== subjectFilter) return false;
      if (yearFilter && String(r.year ?? "") !== yearFilter) return false;
      if (q) {
        const hay = `${r.name ?? ""} ${r.result ?? ""} ${r.notice_title} ${r.grade ?? ""} ${r.series ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [records, subjectFilter, yearFilter, keyword]);

  const maxSubjectPts = profile
    ? Math.max(...Object.values(profile.bySubjectTotal), 1)
    : 1;
  const recentYears = useMemo(
    () => (profile ? profile.years.slice(0, 14).reverse() : []),
    [profile]
  );
  const maxYearPts = Math.max(...recentYears.map((y) => y.points), 1);

  return (
    <div className="space-y-4">
      {/* Top bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] px-2.5 py-1.5 text-xs font-medium text-[#3f3f46] dark:text-[#b1bac4] hover:border-[#18181b] dark:hover:border-[#58a6ff] hover:text-[#09090b] dark:hover:text-[#e6edf3] transition-colors"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          返回
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              onOpenGraph({ type: "school", school, region: resolvedRegion || undefined })
            }
            className="inline-flex items-center gap-1.5 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] px-2.5 py-1.5 text-xs font-medium text-[#3f3f46] dark:text-[#b1bac4] hover:border-[#18181b] dark:hover:border-[#58a6ff] hover:text-[#09090b] dark:hover:text-[#e6edf3] transition-colors"
          >
            <GitFork className="h-3.5 w-3.5" />
            学校关联图
          </button>
          <button
            type="button"
            onClick={() => onSearchSchools(activeSchoolNames)}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] px-2.5 py-1.5 text-xs font-medium text-[#3f3f46] dark:text-[#b1bac4] hover:border-[#18181b] dark:hover:border-[#58a6ff] hover:text-[#09090b] dark:hover:text-[#e6edf3] transition-colors"
          >
            <Search className="h-3.5 w-3.5" />
            在检索页查看
          </button>
          <button
            type="button"
            disabled={filteredRecords.length === 0}
            onClick={() =>
              downloadCsv(
                `school-${school}.csv`,
                ["year", "subject", "series", "name", "region", "school", "grade", "result", "award_level", "score", "rank", "notice_title"],
                filteredRecords as unknown as Record<string, unknown>[]
              )
            }
            className="inline-flex items-center gap-1.5 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] px-2.5 py-1.5 text-xs font-medium text-[#3f3f46] dark:text-[#b1bac4] hover:border-[#18181b] dark:hover:border-[#58a6ff] disabled:opacity-40 transition-colors"
          >
            <Download className="h-3.5 w-3.5" />
            导出 CSV
          </button>
        </div>
      </div>

      {/* Hero Header Card */}
      <section className="rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#18181b] dark:bg-[#2f81f7]/20 text-white dark:text-[#79c0ff] dark:ring-1 dark:ring-inset dark:ring-[#388bfd]/40">
              <Building2 className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg font-semibold text-[#09090b] dark:text-[#e6edf3] break-all">
                  {school || records[0]?.school || resolvedSchoolUid || "学校实体"}
                </h1>
                {resolvedSchoolUid && (
                  <span
                    title="数据库全局唯一学校实体 ID"
                    className="rounded border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-1.5 py-0.5 font-mono text-[10px] text-[#71717a] dark:text-[#8b949e]"
                  >
                    {resolvedSchoolUid}
                  </span>
                )}
                {resolvedRegion && (
                  <span className="rounded bg-[#f4f4f5] dark:bg-[#212833] px-2 py-0.5 text-xs font-medium text-[#52525b] dark:text-[#b1bac4]">
                    {resolvedRegion}
                  </span>
                )}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#71717a] dark:text-[#8b949e]">
                {profile && (
                  <span className="font-mono tabular-nums">
                    覆盖年份 {profile.minYear ?? "—"}–{profile.maxYear ?? "—"}
                  </span>
                )}
                <span className="font-mono tabular-nums">
                  {formatNumber(records.length)} 条公开获奖记录
                </span>
                {aliasNames.length > 1 && (
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-[#3f3f46] dark:text-[#b1bac4]">
                    <input
                      type="checkbox"
                      checked={includeAliases}
                      onChange={(e) => setIncludeAliases(e.target.checked)}
                      className="rounded accent-[#18181b] dark:accent-[#58a6ff]"
                    />
                    合并 {aliasNames.length} 个异名写法
                  </label>
                )}
              </div>
            </div>
          </div>

          {/* Decay factor selector */}
          <div className="inline-flex items-center gap-1 rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-2 py-1 text-[11px]">
            <span className="text-[#71717a] dark:text-[#8b949e] mr-0.5">衰减 λ</span>
            {DECAY_PRESETS.map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setDecay(v)}
                className={`rounded px-1.5 py-0.5 font-mono transition-colors ${
                  decay === v
                    ? "bg-[#18181b] text-white dark:bg-[#2f81f7]/25 dark:text-[#79c0ff]"
                    : "text-[#52525b] dark:text-[#8b949e] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
                }`}
              >
                {v.toFixed(2)}
              </button>
            ))}
          </div>
        </div>

        {/* Aliases strip */}
        {aliasNames.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-[#f4f4f5] dark:border-[#1f2630] pt-3 text-[11px]">
            <span className="text-[#71717a] dark:text-[#8b949e]">包含校名写法：</span>
            {aliasNames.map((a) => (
              <button
                key={a}
                type="button"
                onClick={() => onOpenEntity({ type: "school", school: a, region: resolvedRegion || undefined })}
                className={`rounded px-2 py-0.5 transition-colors ${
                  a === school
                    ? "bg-[#18181b] text-white dark:bg-[#2f81f7]/20 dark:text-[#79c0ff]"
                    : "bg-[#f4f4f5] dark:bg-[#212833] text-[#52525b] dark:text-[#b1bac4] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
                }`}
              >
                {a}
              </button>
            ))}
          </div>
        )}
      </section>

      {engineStatus.phase !== "ready" ? (
        <EngineLoadingPanel engineStatus={engineStatus} onRetry={onRetryBoot} />
      ) : !profile ? (
        <div className="rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] py-16 text-center text-xs text-[#71717a] dark:text-[#8b949e]">
          暂未检索到「{school}」的获奖记录。
        </div>
      ) : (
        <>
          {/* KPI Score Grid */}
          <section className="grid grid-cols-2 gap-3 lg:grid-cols-6">
            {[
              {
                label: `退役衰减积分 (λ=${decay})`,
                value: formatNumber(Math.round(profile.decayedScore)),
                sub: "现役权重 1.00",
                highlight: true,
              },
              {
                label: "历史总积分",
                value: formatNumber(Math.round(profile.totalScore)),
                sub: "去重累计分值",
              },
              {
                label: "国际金牌",
                value: formatNumber(profile.intlGold),
                sub: "IMO/IPhO/IChO/IBO/IOI",
              },
              {
                label: "国家集训队",
                value: formatNumber(profile.selectionCount),
                sub: "五科集训队人次",
              },
              {
                label: "全国决赛金牌",
                value: formatNumber(profile.nationalGold),
                sub: `省一 ${formatNumber(profile.regionalFirst)} 人次`,
              },
              {
                label: "现役 / 总选手",
                value: `${formatNumber(profile.activeStudents)} / ${formatNumber(profile.studentCount)}`,
                sub: `${formatNumber(records.length)} 条原始记录`,
              },
            ].map((k) => (
              <div
                key={k.label}
                className={`rounded-xl border p-3.5 ${
                  k.highlight
                    ? "border-[#18181b]/25 dark:border-[#388bfd]/40 bg-white dark:bg-[#161b22]"
                    : "border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22]"
                }`}
              >
                <div className="text-[11px] font-medium text-[#71717a] dark:text-[#8b949e]">
                  {k.label}
                </div>
                <div
                  className={`mt-1.5 font-mono text-xl font-semibold tabular-nums ${
                    k.highlight
                      ? "text-[#09090b] dark:text-[#79c0ff]"
                      : "text-[#09090b] dark:text-[#e6edf3]"
                  }`}
                >
                  {k.value}
                </div>
                <div className="mt-0.5 text-[10px] text-[#71717a] dark:text-[#8b949e]">
                  {k.sub}
                </div>
              </div>
            ))}
          </section>

          {/* Subject Breakdown + Yearly Trend */}
          <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="lg:col-span-5 rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-[#09090b] dark:text-[#e6edf3]">
                  五大学科积分构成
                </h2>
                <span className="font-mono text-[11px] text-[#71717a] dark:text-[#8b949e]">
                  历史总分 / 记录数
                </span>
              </div>
              <div className="space-y-3">
                {SUBJECT_LIST.map((s) => {
                  const pts = Math.round(profile.bySubjectTotal[s.id] || 0);
                  const cnt = profile.bySubjectCount[s.id] || 0;
                  return (
                    <div key={s.id} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-[#09090b] dark:text-[#e6edf3]">
                          {s.label}
                        </span>
                        <span className="font-mono tabular-nums text-[#3f3f46] dark:text-[#b1bac4]">
                          <strong className="text-[#09090b] dark:text-[#e6edf3]">
                            {formatNumber(pts)}
                          </strong>{" "}
                          分 · {formatNumber(cnt)} 条
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#f4f4f5] dark:bg-[#212833]">
                        <div
                          className="h-full rounded-full bg-[#18181b] dark:bg-[#58a6ff]"
                          style={{
                            width: pts > 0 ? `${Math.max(3, (pts / maxSubjectPts) * 100)}%` : "0%",
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="lg:col-span-7 rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-[#09090b] dark:text-[#e6edf3]">
                  近年积分与获奖走势（点击年份筛选明细）
                </h2>
                <span className="font-mono text-[11px] text-[#71717a] dark:text-[#8b949e]">
                  近 {recentYears.length} 个参赛年份
                </span>
              </div>
              <div className="flex h-40 items-end gap-1.5 pt-4">
                {recentYears.map((y) => {
                  const pct = Math.max(6, Math.round((y.points / maxYearPts) * 100));
                  const isPicked = yearFilter === String(y.year);
                  return (
                    <button
                      key={y.year}
                      type="button"
                      onClick={() =>
                        setYearFilter((prev) =>
                          prev === String(y.year) ? "" : String(y.year)
                        )
                      }
                      title={`${y.year} 年：${Math.round(y.points)} 分 · ${y.records} 条记录 · 一等/金 ${y.award1}`}
                      className="group flex flex-1 flex-col items-center gap-1 h-full justify-end min-w-0"
                    >
                      <span className="font-mono text-[9px] text-[#71717a] dark:text-[#8b949e] opacity-80 group-hover:opacity-100 tabular-nums">
                        {Math.round(y.points)}
                      </span>
                      <div
                        className={`w-full max-w-[34px] rounded-t transition-colors ${
                          isPicked
                            ? "bg-[#18181b] dark:bg-[#79c0ff]"
                            : "bg-[#d4d4d8] dark:bg-[#2f81f7]/50 group-hover:bg-[#52525b] dark:group-hover:bg-[#58a6ff]"
                        }`}
                        style={{ height: `${pct}%` }}
                      />
                      <span className="font-mono text-[10px] text-[#52525b] dark:text-[#8b949e] tabular-nums">
                        {String(y.year).slice(-2)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          {/* Top Students + Related Schools */}
          <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="lg:col-span-8 overflow-hidden rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22]">
              <div className="flex items-center justify-between border-b border-[#e4e4e7] dark:border-[#2a323f] px-4 py-3">
                <h2 className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#09090b] dark:text-[#e6edf3]">
                  <Trophy className="h-4 w-4 text-[#71717a] dark:text-amber-300" />
                  核心选手积分榜（点击进入人物实体主页）
                </h2>
                <span className="font-mono text-[11px] text-[#71717a] dark:text-[#8b949e]">
                  Top {profile.topStudents.length}
                </span>
              </div>
              <div className="max-h-[380px] overflow-y-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="sticky top-0 bg-[#fafafa] dark:bg-[#0d1117] text-[11px] text-[#71717a] dark:text-[#8b949e]">
                    <tr className="border-b border-[#e4e4e7] dark:border-[#2a323f]">
                      <th className="py-2 pl-4 pr-2 w-10">#</th>
                      <th className="py-2 px-2">选手</th>
                      <th className="py-2 px-2">学科</th>
                      <th className="py-2 px-2">最高荣誉</th>
                      <th className="py-2 px-2 w-20 text-right">总积分</th>
                      <th className="py-2 pl-2 pr-4 w-20 text-right">衰减分</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#f4f4f5] dark:divide-[#1f2630]">
                    {profile.topStudents.map((st, idx) => (
                      <tr
                        key={st.cluster.key}
                        onClick={() =>
                          onOpenEntity({
                            type: "person",
                            personUid: st.cluster.personUid,
                            name: st.cluster.name,
                            focusSchool: st.cluster.school,
                            focusRegion: st.cluster.region,
                          })
                        }
                        className="cursor-pointer hover:bg-[#fafafa] dark:hover:bg-[#1c2330] transition-colors"
                      >
                        <td className="py-2 pl-4 pr-2 font-mono text-[#71717a] dark:text-[#8b949e] tabular-nums">
                          {idx + 1}
                        </td>
                        <td className="py-2 px-2">
                          <div className="flex items-center gap-1.5">
                            <User className="h-3 w-3 text-[#71717a] dark:text-[#8b949e]" />
                            <span className="font-medium text-[#09090b] dark:text-[#e6edf3]">
                              {st.cluster.name}
                            </span>
                            {st.score.isActive && (
                              <span className="rounded bg-[#18181b] dark:bg-emerald-400/15 px-1 py-0.2 text-[9px] text-white dark:text-emerald-300">
                                现役
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-[10px] text-[#71717a] dark:text-[#8b949e]">
                            {st.cluster.minYear === st.cluster.maxYear
                              ? st.cluster.minYear
                              : `${st.cluster.minYear}–${st.cluster.maxYear}`}{" "}
                            · {st.cluster.records.length} 条
                          </div>
                        </td>
                        <td className="py-2 px-2">
                          <div className="flex flex-wrap gap-1">
                            {st.cluster.subjects.map((sub) => (
                              <SubjectTag key={sub} subject={sub} />
                            ))}
                          </div>
                        </td>
                        <td className="py-2 px-2 text-[#3f3f46] dark:text-[#b1bac4]">
                          {st.topAward || "—"}
                        </td>
                        <td className="py-2 px-2 text-right font-mono font-semibold text-[#09090b] dark:text-[#e6edf3] tabular-nums">
                          {formatNumber(Math.round(st.score.totalScore))}
                        </td>
                        <td className="py-2 pl-2 pr-4 text-right font-mono text-[#71717a] dark:text-[#8b949e] tabular-nums">
                          {formatNumber(Math.round(st.score.decayedScore))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="lg:col-span-4 rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#09090b] dark:text-[#e6edf3]">
                  <Users className="h-4 w-4 text-[#71717a] dark:text-[#8b949e]" />
                  关联校与生源共现校
                </h2>
                <button
                  type="button"
                  onClick={() =>
                    onOpenGraph({ type: "school", school, region: resolvedRegion || undefined })
                  }
                  className="text-[11px] text-[#52525b] dark:text-[#79c0ff] hover:underline"
                >
                  打开图谱
                </button>
              </div>
              <div className="space-y-2 max-h-[340px] overflow-y-auto pr-0.5">
                {relatedSchools.slice(0, 6).map((r) => (
                  <button
                    key={r.school}
                    type="button"
                    onClick={() =>
                      onOpenEntity({ type: "school", school: r.school, region: r.region })
                    }
                    className="flex w-full items-center justify-between gap-2 rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-3 py-2 text-left text-xs hover:border-[#18181b] dark:hover:border-[#58a6ff] transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-[#09090b] dark:text-[#e6edf3]">
                        {r.school}
                      </div>
                      <div className="text-[10px] text-[#71717a] dark:text-[#8b949e]">
                        {r.label} · {formatNumber(r.count)} 条
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-[10px] text-[#52525b] dark:text-[#79c0ff]">
                      {Math.round(r.score * 100)}%
                    </span>
                  </button>
                ))}
                {cooccur.slice(0, 5).map((c) => (
                  <button
                    key={`co-${c.school}`}
                    type="button"
                    onClick={() =>
                      onOpenEntity({ type: "school", school: c.school, region: c.region })
                    }
                    className="flex w-full items-center justify-between gap-2 rounded-lg border border-dashed border-[#d4d4d8] dark:border-[#2a323f] bg-white dark:bg-[#0d1117]/60 px-3 py-2 text-left text-xs hover:border-[#18181b] dark:hover:border-[#58a6ff] transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-[#09090b] dark:text-[#e6edf3]">
                        {c.school}
                      </div>
                      <div className="text-[10px] text-[#71717a] dark:text-[#8b949e]">
                        共现选手 {c.shared} 人 · {c.region || "—"}
                      </div>
                    </div>
                  </button>
                ))}
                {relatedSchools.length === 0 && cooccur.length === 0 && (
                  <div className="py-8 text-center text-xs text-[#71717a] dark:text-[#8b949e]">
                    暂无关联校数据
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* Full Award Records Table */}
          <section className="overflow-hidden rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e4e4e7] dark:border-[#2a323f] px-4 py-3">
              <div className="flex items-center gap-2">
                <Award className="h-4 w-4 text-[#71717a] dark:text-[#8b949e]" />
                <h2 className="text-sm font-semibold text-[#09090b] dark:text-[#e6edf3]">
                  全部获奖明细 ({formatNumber(filteredRecords.length)})
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder="筛选姓名、奖项、公告…"
                  className="h-7 w-44 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-2.5 text-xs text-[#09090b] dark:text-[#e6edf3] placeholder:text-[#a1a1aa] dark:placeholder:text-[#6e7681] focus:border-[#18181b] dark:focus:border-[#58a6ff] focus:outline-none"
                />
                <select
                  value={subjectFilter}
                  onChange={(e) => setSubjectFilter(e.target.value as SubjectId | "")}
                  className="h-7 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-2 text-xs text-[#09090b] dark:text-[#e6edf3] focus:outline-none"
                >
                  <option value="">全五科</option>
                  {SUBJECT_LIST.map((s) => (
                    <option key={s.id} value={s.id}>
                      {SUBJECT_LABEL[s.id]}
                    </option>
                  ))}
                </select>
                <select
                  value={yearFilter}
                  onChange={(e) => setYearFilter(e.target.value)}
                  className="h-7 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-2 text-xs font-mono text-[#09090b] dark:text-[#e6edf3] focus:outline-none"
                >
                  <option value="">全部年份</option>
                  {profile.years.map((y) => (
                    <option key={y.year} value={String(y.year)}>
                      {y.year} 年 ({y.records})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="max-h-[460px] overflow-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 bg-[#fafafa] dark:bg-[#0d1117] text-[11px] font-medium text-[#71717a] dark:text-[#8b949e]">
                  <tr className="border-b border-[#e4e4e7] dark:border-[#2a323f]">
                    <th className="py-2 pl-4 pr-2 w-14">年份</th>
                    <th className="py-2 px-2 w-16">学科</th>
                    <th className="py-2 px-2 w-24">姓名</th>
                    <th className="py-2 px-2">奖项 / 结果</th>
                    <th className="py-2 px-2 w-24 text-right">分 / 名次</th>
                    <th className="py-2 pl-2 pr-4">公告与来源</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f4f4f5] dark:divide-[#1f2630]">
                  {filteredRecords.slice(0, 300).map((r) => (
                    <tr
                      key={`${r.notice_id}-${r.row_number}`}
                      onClick={() => onSelectRecord(r)}
                      className="cursor-pointer hover:bg-[#fafafa] dark:hover:bg-[#1c2330] transition-colors"
                    >
                      <td className="py-2 pl-4 pr-2 font-mono font-medium text-[#09090b] dark:text-[#e6edf3] tabular-nums">
                        {r.year ?? "—"}
                      </td>
                      <td className="py-2 px-2">
                        <SubjectTag subject={r.subject} />
                      </td>
                      <td className="py-2 px-2">
                        {r.name ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenEntity({
                                type: "person",
                                personUid: r.person_uid ?? undefined,
                                name: r.name!,
                                focusSchool: r.school || school,
                                focusRegion: r.region || resolvedRegion || undefined,
                              });
                            }}
                            className="font-medium text-[#09090b] dark:text-[#79c0ff] hover:underline"
                          >
                            {r.name}
                          </button>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="py-2 px-2">
                        <div className="flex flex-wrap items-center gap-1">
                          <AwardBadge level={r.award_level} text={r.result} />
                          {r.grade && (
                            <span className="text-[10px] text-[#71717a] dark:text-[#8b949e]">
                              {r.grade}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2 px-2 text-right font-mono text-[11px] text-[#52525b] dark:text-[#b1bac4] tabular-nums whitespace-nowrap">
                        {r.score !== null ? r.score : "—"} / {r.rank !== null ? `#${r.rank}` : "—"}
                      </td>
                      <td className="py-2 pl-2 pr-4">
                        <div className="flex items-center gap-1.5">
                          <span className="max-w-[300px] truncate text-[#52525b] dark:text-[#8b949e]">
                            {r.notice_title}
                          </span>
                          <PubStatusTag status={r.publication_status} />
                          <ProvenanceTag provenance={r.provenance} />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {filteredRecords.length > 300 && (
                <div className="border-t border-[#e4e4e7] dark:border-[#2a323f] px-4 py-2 text-center font-mono text-[11px] text-[#71717a] dark:text-[#8b949e]">
                  当前展示前 300 条记录，点击上方「在检索页查看」或「导出 CSV」可查看全部 {formatNumber(filteredRecords.length)} 条。
                </div>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
