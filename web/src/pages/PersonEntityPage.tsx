import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Building2,
  Download,
  GitFork,
  Scale,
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
} from "../types/data";
import type { GraphTarget } from "../components/EntityGraphModal";
import { columnarEngine } from "../lib/columnarEngine";
import {
  clusterPersonRecords,
  comparePersonClusters,
  fetchPersonTeammates,
  getPersonLatestGrade,
  type PersonCluster,
} from "../lib/entityGraph";
import {
  CALIBRATION_METHOD_LABEL,
  DEFAULT_DECAY,
  REF_YEAR,
  getPersonScoringBreakdown,
  scorePersonCluster,
} from "../lib/scoring";
import { STAGE_LABEL, downloadCsv, formatNumber } from "../lib/labels";
import { AwardBadge, ProvenanceTag, PubStatusTag, SubjectTag } from "../components/AwardBadge";
import { EngineLoadingPanel } from "../components/EngineLoadingPanel";

interface Props {
  personUid?: string;
  name: string;
  focusSchool?: string;
  focusRegion?: string;
  rankings: RankingsData | null;
  engineStatus: EngineStatus;
  onRetryBoot?: () => void;
  onBack: () => void;
  onOpenEntity: (target: EntityTarget) => void;
  onOpenGraph: (target: GraphTarget) => void;
  onSearchPerson: (name: string, schools?: string[]) => void;
  onSelectRecord: (record: RecordRow) => void;
}

const DECAY_PRESETS = [0.7, 0.8, 0.85, 0.9];

export function PersonEntityPage({
  personUid,
  name,
  focusSchool,
  focusRegion,
  rankings,
  engineStatus,
  onRetryBoot,
  onBack,
  onOpenEntity,
  onOpenGraph,
  onSearchPerson,
  onSelectRecord,
}: Props) {
  const [decay, setDecay] = useState<number>(DEFAULT_DECAY);
  const [activeClusterKey, setActiveClusterKey] = useState<string>("");
  const [teammates, setTeammates] = useState<
    { name: string; school: string; region: string; sharedNotices: number }[]
  >([]);

  const clusters = useMemo<PersonCluster[]>(() => {
    if (engineStatus.phase !== "ready") return [];
    let resolvedName = name;
    let uidRows: RecordRow[] = [];
    if (personUid) {
      uidRows = columnarEngine.getPersonRecordsByUid(personUid, 800, name);
      if (!resolvedName && uidRows.length > 0 && uidRows[0].name) {
        resolvedName = uidRows[0].name;
      }
    }
    const nameRows = resolvedName ? columnarEngine.getPersonRecords(resolvedName, 1200) : [];
    const combined = nameRows.length > 0 ? nameRows : uidRows;
    if (uidRows.length > 0 && nameRows.length > 0) {
      const seen = new Set(nameRows.map((r) => `${r.notice_id}:${r.row_number}`));
      for (const r of uidRows) {
        const k = `${r.notice_id}:${r.row_number}`;
        if (!seen.has(k)) combined.push(r);
      }
    }
    return clusterPersonRecords(combined);
  }, [engineStatus.phase, name, personUid]);

  useEffect(() => {
    if (clusters.length === 0) {
      setActiveClusterKey("");
      return;
    }
    const matched =
      (personUid ? clusters.find((c) => c.personUid === personUid) : undefined) ||
      clusters.find(
        (c) =>
          (!focusSchool || c.school === focusSchool || c.schools.includes(focusSchool)) &&
          (!focusRegion || c.region === focusRegion)
      ) ||
      clusters[0];
    setActiveClusterKey(matched.key);
  }, [clusters, personUid, focusSchool, focusRegion]);

  const activePerson = useMemo(() => {
    if (clusters.length === 0) return null;
    return clusters.find((c) => c.key === activeClusterKey) || clusters[0];
  }, [clusters, activeClusterKey]);

  useEffect(() => {
    if (!activePerson || engineStatus.phase !== "ready") {
      setTeammates([]);
      return;
    }
    let cancelled = false;
    fetchPersonTeammates(activePerson, 10)
      .then((list) => {
        if (!cancelled) setTeammates(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activePerson, engineStatus.phase]);

  const refYear = rankings?.refYear ?? REF_YEAR;
  const scoreSummary = useMemo(
    () => (activePerson ? scorePersonCluster(activePerson, decay, refYear) : null),
    [activePerson, decay, refYear]
  );

  const scoreBreakdown = useMemo(
    () => (activePerson ? getPersonScoringBreakdown(activePerson) : []),
    [activePerson]
  );

  const homonymComparisons = useMemo(() => {
    if (!activePerson || clusters.length <= 1) return [];
    return clusters
      .filter((c) => c.key !== activePerson.key)
      .map((other) => comparePersonClusters(activePerson, other))
      .sort((a, b) => b.overallScore - a.overallScore);
  }, [activePerson, clusters]);

  const activeGradeInfo = useMemo(
    () => (activePerson ? getPersonLatestGrade(activePerson, scoreSummary?.retireYear, refYear) : null),
    [activePerson, scoreSummary?.retireYear, refYear]
  );

  const topAwardText = scoreBreakdown[0]?.result || "—";

  return (
    <div className="space-y-4">
      {/* Top action bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] px-2.5 py-1.5 text-xs font-medium text-[#3f3f46] dark:text-[#b1bac4] hover:border-[#18181b] dark:hover:border-[#58a6ff] hover:text-[#09090b] dark:hover:text-[#e6edf3] transition-colors"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          返回
        </button>

        {activePerson && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                onOpenGraph({
                  type: "person",
                  name: activePerson.name,
                  focusSchool: activePerson.school,
                  focusRegion: activePerson.region,
                })
              }
              className="inline-flex items-center gap-1.5 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] px-2.5 py-1.5 text-xs font-medium text-[#3f3f46] dark:text-[#b1bac4] hover:border-[#18181b] dark:hover:border-[#58a6ff] hover:text-[#09090b] dark:hover:text-[#e6edf3] transition-colors"
            >
              <GitFork className="h-3.5 w-3.5" />
              人物关联图{clusters.length > 1 ? " & 同名对比" : ""}
            </button>
            <button
              type="button"
              onClick={() =>
                onSearchPerson(
                  activePerson.name,
                  activePerson.schools.filter((s) => s !== "未注明学校")
                )
              }
              className="inline-flex items-center gap-1.5 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] px-2.5 py-1.5 text-xs font-medium text-[#3f3f46] dark:text-[#b1bac4] hover:border-[#18181b] dark:hover:border-[#58a6ff] hover:text-[#09090b] dark:hover:text-[#e6edf3] transition-colors"
            >
              <Search className="h-3.5 w-3.5" />
              在检索页查看
            </button>
            <button
              type="button"
              onClick={() =>
                downloadCsv(
                  `person-${activePerson.name}.csv`,
                  ["year", "subject", "series", "name", "region", "school", "grade", "result", "award_level", "score", "rank", "notice_title"],
                  activePerson.records as unknown as Record<string, unknown>[]
                )
              }
              className="inline-flex items-center gap-1.5 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] px-2.5 py-1.5 text-xs font-medium text-[#3f3f46] dark:text-[#b1bac4] hover:border-[#18181b] dark:hover:border-[#58a6ff] transition-colors"
            >
              <Download className="h-3.5 w-3.5" />
              导出 CSV
            </button>
          </div>
        )}
      </div>

      {engineStatus.phase !== "ready" ? (
        <EngineLoadingPanel engineStatus={engineStatus} onRetry={onRetryBoot} />
      ) : !activePerson || !scoreSummary ? (
        <div className="rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] py-16 text-center text-xs text-[#71717a] dark:text-[#8b949e]">
          暂未检索到选手「{name}」的公开记录。
        </div>
      ) : (
        <>
          {/* Person Hero Card */}
          <section className="rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-start gap-3 min-w-0">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#18181b] dark:bg-[#2f81f7]/20 text-white dark:text-[#79c0ff] dark:ring-1 dark:ring-inset dark:ring-[#388bfd]/40">
                  <User className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="text-lg font-semibold text-[#09090b] dark:text-[#e6edf3]">
                      {activePerson.name}
                    </h1>
                    {activePerson.personUid && (
                      <span
                        title="数据库全局唯一实体 ID（同校同名严格区分）"
                        className="rounded border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-1.5 py-0.5 font-mono text-[10px] text-[#71717a] dark:text-[#8b949e]"
                      >
                        {activePerson.personUid}
                      </span>
                    )}
                    <span className="rounded bg-[#f4f4f5] dark:bg-[#212833] px-2 py-0.5 text-xs font-medium text-[#52525b] dark:text-[#b1bac4]">
                      {activePerson.region}
                    </span>
                    {activeGradeInfo && (
                      <span
                        title={activeGradeInfo.title}
                        className="rounded bg-[#f4f4f5] dark:bg-[#212833] px-2 py-0.5 text-xs font-medium text-[#3f3f46] dark:text-[#c9d1d9]"
                      >
                        {activeGradeInfo.label}
                      </span>
                    )}
                    {scoreSummary.isActive ? (
                      <span className="rounded bg-[#18181b] dark:bg-emerald-400/15 px-2 py-0.5 font-mono text-[11px] font-medium text-white dark:text-emerald-300 dark:ring-1 dark:ring-inset dark:ring-emerald-400/30">
                        现役 · 约 {scoreSummary.retireYear} 届
                      </span>
                    ) : (
                      <span className="rounded border border-[#e4e4e7] dark:border-[#2a323f] px-2 py-0.5 font-mono text-[11px] text-[#71717a] dark:text-[#8b949e]">
                        退役约 {scoreSummary.retiredYears} 年 ({scoreSummary.retireYear ?? "—"})
                      </span>
                    )}
                    {activePerson.mergeReason && (
                      <span className="rounded border border-dashed border-[#a1a1aa] dark:border-[#388bfd]/40 px-2 py-0.5 text-[11px] text-[#52525b] dark:text-[#79c0ff]">
                        {activePerson.mergeReason}
                      </span>
                    )}
                  </div>

                  {/* School progression clickable trail */}
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="text-[#71717a] dark:text-[#8b949e]">学校轨迹：</span>
                    {activePerson.segments.map((seg, idx) => (
                      <span key={`${seg.normSchool}-${idx}`} className="inline-flex items-center gap-1.5">
                        {idx > 0 && <span className="text-[#a1a1aa] dark:text-[#6e7681]">→</span>}
                        {seg.school !== "未注明学校" ? (
                          <button
                            type="button"
                            onClick={() =>
                              onOpenEntity({
                                type: "school",
                                school: seg.school,
                                region: seg.region,
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-2 py-0.5 font-medium text-[#09090b] dark:text-[#79c0ff] hover:border-[#18181b] dark:hover:border-[#58a6ff] transition-colors"
                          >
                            <Building2 className="h-3 w-3 opacity-70" />
                            <span>{seg.school}</span>
                            <span className="font-mono text-[10px] text-[#71717a] dark:text-[#8b949e]">
                              ({seg.minYear === seg.maxYear ? seg.minYear : `${seg.minYear}–${seg.maxYear}`})
                            </span>
                          </button>
                        ) : (
                          <span className="text-[#71717a] dark:text-[#8b949e]">未注明学校</span>
                        )}
                      </span>
                    ))}
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {activePerson.subjects.map((s) => (
                      <SubjectTag key={s} subject={s} />
                    ))}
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
          </section>

          {/* KPI Score Grid */}
          <section className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            {[
              {
                label: `退役衰减积分 (λ=${decay})`,
                value: formatNumber(Math.round(scoreSummary.decayedScore)),
                sub: scoreSummary.isActive ? "现役未衰减 (×1.00)" : `衰减系数 ${Math.pow(decay, scoreSummary.retiredYears).toFixed(2)}`,
                highlight: true,
              },
              {
                label: "历史总积分",
                value: formatNumber(Math.round(scoreSummary.totalScore)),
                sub: `${scoreBreakdown.length} 项去重计分赛事`,
              },
              {
                label: "最高荣誉",
                value: topAwardText,
                sub: scoreBreakdown[0] ? `单场 +${scoreBreakdown[0].points} 分` : "—",
              },
              {
                label: "参赛跨度",
                value:
                  activePerson.minYear === activePerson.maxYear
                    ? `${activePerson.minYear ?? "—"}`
                    : `${activePerson.minYear}–${activePerson.maxYear}`,
                sub: `${activePerson.records.length} 条公开记录`,
              },
              {
                label: "涉及学科",
                value: `${activePerson.subjects.length} 科`,
                sub: `${activePerson.schools.filter((s) => s !== "未注明学校").length} 所学校`,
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
                  className={`mt-1.5 font-mono text-lg font-semibold truncate tabular-nums ${
                    k.highlight
                      ? "text-[#09090b] dark:text-[#79c0ff]"
                      : "text-[#09090b] dark:text-[#e6edf3]"
                  }`}
                  title={k.value}
                >
                  {k.value}
                </div>
                <div className="mt-0.5 text-[10px] text-[#71717a] dark:text-[#8b949e]">
                  {k.sub}
                </div>
              </div>
            ))}
          </section>

          {/* Score Breakdown + Teammates */}
          <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* Deduplicated scoring breakdown */}
            <div className="lg:col-span-7 overflow-hidden rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22]">
              <div className="flex items-center justify-between border-b border-[#e4e4e7] dark:border-[#2a323f] px-4 py-3">
                <h2 className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#09090b] dark:text-[#e6edf3]">
                  <Trophy className="h-4 w-4 text-[#71717a] dark:text-amber-300" />
                  累计积分明细构成
                </h2>
                <span className="font-mono text-[11px] text-[#71717a] dark:text-[#8b949e]">
                  同赛事跨年 1/k 调和累加 · 合计 {formatNumber(Math.round(scoreSummary.totalScore))} 分
                </span>
              </div>
              <div className="divide-y divide-[#f4f4f5] dark:divide-[#1f2630] max-h-[340px] overflow-y-auto">
                {scoreBreakdown.map((ev) => (
                  <button
                    key={ev.key}
                    type="button"
                    onClick={() => onSelectRecord(ev.record)}
                    title={
                      [
                        ev.repeatRank > 1
                          ? `同赛事第 ${ev.repeatRank} 次：基准 ${ev.basePoints} ÷ ${ev.repeatRank} = ${ev.points} 分`
                          : `单场基准 ${ev.basePoints} 分`,
                        ev.kEff !== null
                          ? `等效全国位次 K_eff ≈ ${ev.kEff}（${(ev.method && CALIBRATION_METHOD_LABEL[ev.method]) || ev.method || "实证测算"}）`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    }
                    className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-xs hover:bg-[#fafafa] dark:hover:bg-[#1c2330] transition-colors"
                  >
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span className="w-10 shrink-0 font-mono font-medium text-[#09090b] dark:text-[#e6edf3] tabular-nums">
                        {ev.year ?? "—"}
                      </span>
                      <SubjectTag subject={ev.subject} />
                      <AwardBadge level={ev.awardLevel} text={ev.result} />
                      <span className="truncate text-[#52525b] dark:text-[#8b949e]">
                        {ev.series ? ev.series.toUpperCase() : ""}{" "}
                        {ev.stage ? `· ${STAGE_LABEL[ev.stage] || ev.stage}` : ""}
                      </span>
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-1.5 font-mono tabular-nums">
                      {ev.repeatRank > 1 && (
                        <span className="rounded bg-[#f4f4f5] dark:bg-[#212833] px-1.5 py-0.5 text-[10px] text-[#71717a] dark:text-[#8b949e]">
                          第{ev.repeatRank}次 ×1/{ev.repeatRank}
                        </span>
                      )}
                      <span className="font-semibold text-[#09090b] dark:text-[#79c0ff]">
                        +{ev.points} 分
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* Teammates */}
            <div className="lg:col-span-5 rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#09090b] dark:text-[#e6edf3]">
                  <Users className="h-4 w-4 text-[#71717a] dark:text-[#8b949e]" />
                  同校同榜队友 ({teammates.length})
                </h2>
              </div>
              {teammates.length === 0 ? (
                <div className="py-10 text-center text-xs text-[#71717a] dark:text-[#8b949e]">
                  暂无高频同榜队友记录
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 max-h-[300px] overflow-y-auto pr-0.5">
                  {teammates.map((tm) => (
                    <button
                      key={`${tm.name}-${tm.school}`}
                      type="button"
                      onClick={() =>
                        onOpenEntity({
                          type: "person",
                          name: tm.name,
                          focusSchool: tm.school,
                          focusRegion: tm.region,
                        })
                      }
                      className="flex flex-col rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-3 py-2 text-left text-xs hover:border-[#18181b] dark:hover:border-[#58a6ff] transition-colors"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-semibold text-[#09090b] dark:text-[#e6edf3]">
                          {tm.name}
                        </span>
                        <span className="font-mono text-[10px] text-[#52525b] dark:text-[#79c0ff]">
                          同榜 {tm.sharedNotices} 次
                        </span>
                      </div>
                      <span className="mt-0.5 truncate text-[10px] text-[#71717a] dark:text-[#8b949e]">
                        {tm.school}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* Homonym similarity comparison quick section */}
          {homonymComparisons.length > 0 && (
            <section className="rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#09090b] dark:text-[#e6edf3]">
                  <Scale className="h-4 w-4 text-[#71717a] dark:text-[#79c0ff]" />
                  同名不同实体相似度对比（共 {homonymComparisons.length} 位其他同名实体）
                </h2>
                <button
                  type="button"
                  onClick={() =>
                    onOpenGraph({
                      type: "person",
                      name: activePerson.name,
                      focusSchool: activePerson.school,
                      focusRegion: activePerson.region,
                    })
                  }
                  className="text-xs font-medium text-[#52525b] dark:text-[#79c0ff] hover:underline"
                >
                  在关联图中深度对比 →
                </button>
              </div>
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
                {homonymComparisons.slice(0, 6).map((cmp) => (
                  <div
                    key={cmp.b.key}
                    className="rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] p-3 space-y-2 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate font-medium text-[#09090b] dark:text-[#e6edf3]">
                          {cmp.b.region} · {cmp.b.school}
                        </div>
                        <div className="font-mono text-[10px] text-[#71717a] dark:text-[#8b949e]">
                          {cmp.b.minYear === cmp.b.maxYear
                            ? cmp.b.minYear
                            : `${cmp.b.minYear}–${cmp.b.maxYear}`}{" "}
                          · {cmp.b.records.length} 条记录
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold ${
                          cmp.verdictLevel === "high"
                            ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-400/15 dark:text-emerald-300"
                            : cmp.verdictLevel === "medium"
                              ? "bg-amber-100 text-amber-800 dark:bg-amber-400/15 dark:text-amber-300"
                              : "bg-[#f4f4f5] text-[#71717a] dark:bg-[#212833] dark:text-[#8b949e]"
                        }`}
                      >
                        {cmp.overallScore}%
                      </span>
                    </div>
                    <div className="text-[11px] text-[#52525b] dark:text-[#b1bac4]">
                      {cmp.verdict}
                    </div>
                    <div className="flex items-center justify-between pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveClusterKey(cmp.b.key);
                          if (cmp.b.personUid) {
                            onOpenEntity({
                              type: "person",
                              personUid: cmp.b.personUid,
                              name: cmp.b.name,
                              focusSchool: cmp.b.school,
                              focusRegion: cmp.b.region,
                            });
                          }
                        }}
                        className="text-[11px] font-medium text-[#09090b] dark:text-[#79c0ff] hover:underline"
                      >
                        切换到此实体
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Full chronological records */}
          <section className="overflow-hidden rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22]">
            <div className="flex items-center justify-between border-b border-[#e4e4e7] dark:border-[#2a323f] px-4 py-3">
              <h2 className="text-sm font-semibold text-[#09090b] dark:text-[#e6edf3]">
                完整参赛履历 ({activePerson.records.length} 条原始记录)
              </h2>
              <span className="text-[11px] text-[#71717a] dark:text-[#8b949e]">
                点击任意记录查看官方来源溯源
              </span>
            </div>
            <div className="divide-y divide-[#f4f4f5] dark:divide-[#1f2630]">
              {activePerson.records.map((r) => (
                <button
                  key={`${r.notice_id}-${r.row_number}`}
                  type="button"
                  onClick={() => onSelectRecord(r)}
                  className="flex w-full flex-wrap items-center justify-between gap-2 px-4 py-3 text-left text-xs hover:bg-[#fafafa] dark:hover:bg-[#1c2330] transition-colors"
                >
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="w-10 shrink-0 font-mono font-semibold text-[#09090b] dark:text-[#e6edf3] tabular-nums">
                      {r.year ?? "—"}
                    </span>
                    <SubjectTag subject={r.subject} />
                    <AwardBadge level={r.award_level} text={r.result} />
                    {r.school && (
                      <span className="text-[#52525b] dark:text-[#b1bac4]">{r.school}</span>
                    )}
                    {r.grade && (
                      <span className="rounded bg-[#f4f4f5] dark:bg-[#212833] px-1.5 py-0.5 text-[10px] text-[#71717a] dark:text-[#8b949e]">
                        {r.grade}
                      </span>
                    )}
                    <span className="truncate text-[#71717a] dark:text-[#8b949e]">
                      {r.notice_title}
                    </span>
                    <PubStatusTag status={r.publication_status} />
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {(r.score !== null || r.rank !== null) && (
                      <span className="font-mono text-[11px] text-[#3f3f46] dark:text-[#b1bac4] tabular-nums">
                        {r.score !== null ? `${r.score}分` : ""}
                        {r.score !== null && r.rank !== null ? " / " : ""}
                        {r.rank !== null ? `#${r.rank}` : ""}
                      </span>
                    )}
                    <ProvenanceTag provenance={r.provenance} />
                  </div>
                </button>
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
