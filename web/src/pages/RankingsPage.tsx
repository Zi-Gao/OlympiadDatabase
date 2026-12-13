import { useMemo, useState } from "react";
import { Building2, ChevronDown, ChevronUp, GitFork, Info, Scale, Search, Trophy, User } from "lucide-react";
import type { EngineStatus, EntityTarget, RankingsData, SubjectId } from "../types/data";
import type { GraphTarget } from "../components/EntityGraphModal";
import { STAGE_LABEL, SUBJECT_LIST, formatNumber } from "../lib/labels";
import {
  DEFAULT_DECAY,
  SCORING_TIERS,
  computeAwardPrestigeRows,
  computePersonDecayed,
  computePersonNormalized,
  computeSchoolDecayed,
  computeSchoolNormalized,
  computeSubjectCalibration,
} from "../lib/scoring";
import { columnarEngine } from "../lib/columnarEngine";
import { matchesPersonKeyword } from "../lib/nameMatch";
import { AwardBadge, SubjectTag } from "../components/AwardBadge";

interface Props {
  rankings: RankingsData | null;
  engineStatus: EngineStatus;
  onJumpSchool: (school: string) => void;
  onJumpPerson: (name: string, schools?: string[]) => void;
  onOpenGraph: (target: GraphTarget) => void;
  onOpenEntity: (target: EntityTarget) => void;
}

const DECAY_PRESETS: { value: number; label: string; hint: string }[] = [
  { value: 0.7, label: "λ=0.70", hint: "强衰减（半衰期 1.9 年）" },
  { value: 0.8, label: "λ=0.80", hint: "标准（半衰期 3.1 年）" },
  { value: 0.85, label: "λ=0.85", hint: "温和（半衰期 4.3 年）" },
  { value: 0.9, label: "λ=0.90", hint: "长尾（半衰期 6.6 年）" },
];

export function RankingsPage({
  rankings,
  engineStatus,
  onOpenGraph,
  onOpenEntity,
}: Props) {
  const [board, setBoard] = useState<"school" | "person">("school");
  const [metric, setMetric] = useState<"decayed" | "total">("decayed");
  const [normalized, setNormalized] = useState<boolean>(true);
  const [decay, setDecay] = useState<number>(DEFAULT_DECAY);
  const [subject, setSubject] = useState<SubjectId | "">("");
  const [region, setRegion] = useState<string>("");
  const [keyword, setKeyword] = useState<string>("");
  const [activeOnly, setActiveOnly] = useState<boolean>(false);
  const [showRules, setShowRules] = useState<boolean>(false);
  const [prestigeSubject, setPrestigeSubject] = useState<SubjectId | "">("");

  const calibration = useMemo(
    () => (rankings ? computeSubjectCalibration(rankings, decay) : null),
    [rankings, decay]
  );

  const prestigeRows = useMemo(() => {
    if (!showRules || engineStatus.phase !== "ready") return [];
    const raw = columnarEngine.getAwardPrestigeStats();
    const all = computeAwardPrestigeRows(raw, calibration);
    return prestigeSubject ? all.filter((r) => r.subject === prestigeSubject) : all;
  }, [showRules, engineStatus.phase, calibration, prestigeSubject]);

  const regions = useMemo(() => {
    if (!rankings) return [];
    const set = new Set<string>();
    for (const s of rankings.schools) if (s.region) set.add(s.region);
    return Array.from(set).sort((a, b) => a.localeCompare(b, "zh-CN"));
  }, [rankings]);

  const schoolRows = useMemo(() => {
    if (!rankings) return [];
    const q = keyword.trim().toLowerCase();
    return rankings.schools
      .filter((s) => {
        if (region && s.region !== region) return false;
        if (subject && !(s.bySubject[subject] > 0)) return false;
        if (q) {
          const hay = `${s.school} ${s.aliases.join(" ")} ${s.region}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .map((s) => {
        const total =
          normalized && calibration
            ? computeSchoolNormalized(s, decay, rankings.refYear, subject, calibration, "total")
            : subject
              ? s.bySubject[subject] || 0
              : s.totalScore;
        const decayed =
          normalized && calibration
            ? computeSchoolNormalized(s, decay, rankings.refYear, subject, calibration, "decayed")
            : computeSchoolDecayed(s, decay, rankings.refYear, subject);
        return { ...s, viewTotal: total, viewDecayed: decayed };
      })
      .sort((a, b) =>
        metric === "decayed"
          ? b.viewDecayed - a.viewDecayed
          : b.viewTotal - a.viewTotal
      )
      .slice(0, 150);
  }, [rankings, region, subject, keyword, decay, metric, normalized, calibration]);

  const personRows = useMemo(() => {
    if (!rankings) return [];
    const q = keyword.trim();
    return rankings.persons
      .filter((p) => {
        if (activeOnly && !p.isActive) return false;
        if (region && p.region !== region) return false;
        if (subject && !(p.bySubject[subject] > 0)) return false;
        if (q) {
          const extra = `${p.schools.join(" ")} ${p.region} ${p.topAward}`;
          if (!matchesPersonKeyword(p.name, extra, q)) return false;
        }
        return true;
      })
      .map((p) => {
        const total =
          normalized && calibration
            ? computePersonNormalized(p, decay, rankings.refYear, subject, calibration, "total")
            : subject
              ? p.bySubject[subject] || 0
              : p.totalScore;
        const decayed =
          normalized && calibration
            ? computePersonNormalized(p, decay, rankings.refYear, subject, calibration, "decayed")
            : computePersonDecayed(p, decay, rankings.refYear, subject);
        return { ...p, viewTotal: total, viewDecayed: decayed };
      })
      .sort((a, b) =>
        metric === "decayed"
          ? b.viewDecayed - a.viewDecayed
          : b.viewTotal - a.viewTotal
      )
      .slice(0, 150);
  }, [rankings, activeOnly, region, subject, keyword, decay, metric, normalized, calibration]);

  if (!rankings) {
    return (
      <div className="py-16 text-center font-mono text-xs text-[#71717a]">
        正在加载积分榜单…
      </div>
    );
  }

  const maxSchoolMetric = Math.max(
    ...schoolRows.map((r) => (metric === "decayed" ? r.viewDecayed : r.viewTotal)),
    1
  );
  const maxPersonMetric = Math.max(
    ...personRows.map((r) => (metric === "decayed" ? r.viewDecayed : r.viewTotal)),
    1
  );

  return (
    <div className="space-y-4">
      {/* Control Bar */}
      <section className="rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Board + Metric Segmented Controls */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] p-0.5">
              <button
                type="button"
                onClick={() => setBoard("school")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  board === "school"
                    ? "bg-[#18181b] text-[#fafafa] dark:bg-[#2f81f7]/20 dark:text-[#79c0ff]"
                    : "text-[#52525b] dark:text-[#8b949e]"
                }`}
              >
                <Building2 className="h-3.5 w-3.5" />
                学校榜
              </button>
              <button
                type="button"
                onClick={() => setBoard("person")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  board === "person"
                    ? "bg-[#18181b] text-[#fafafa] dark:bg-[#2f81f7]/20 dark:text-[#79c0ff]"
                    : "text-[#52525b] dark:text-[#8b949e]"
                }`}
              >
                <User className="h-3.5 w-3.5" />
                个人榜
              </button>
            </div>

            <div className="inline-flex rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] p-0.5">
              <button
                type="button"
                onClick={() => setMetric("decayed")}
                className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  metric === "decayed"
                    ? "bg-[#18181b] text-[#fafafa] dark:bg-[#2f81f7]/20 dark:text-[#79c0ff]"
                    : "text-[#52525b] dark:text-[#8b949e]"
                }`}
              >
                退役衰减积分
              </button>
              <button
                type="button"
                onClick={() => setMetric("total")}
                className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  metric === "total"
                    ? "bg-[#18181b] text-[#fafafa] dark:bg-[#2f81f7]/20 dark:text-[#79c0ff]"
                    : "text-[#52525b] dark:text-[#8b949e]"
                }`}
              >
                历史总积分
              </button>
            </div>

            <div className="inline-flex rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] p-0.5">
              <button
                type="button"
                onClick={() => setNormalized(true)}
                title="按五大学科等权 / 国家队基准对齐，消除信息学等赛事频次差异导致的霸榜偏差"
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  normalized
                    ? "bg-[#18181b] text-[#fafafa] dark:bg-[#2f81f7]/20 dark:text-[#79c0ff]"
                    : "text-[#52525b] dark:text-[#8b949e]"
                }`}
              >
                <Scale className="h-3 w-3" />
                五科对齐归一化
              </button>
              <button
                type="button"
                onClick={() => setNormalized(false)}
                title="未做跨学科对齐的原始分值累加"
                className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  !normalized
                    ? "bg-[#18181b] text-[#fafafa] dark:bg-[#2f81f7]/20 dark:text-[#79c0ff]"
                    : "text-[#52525b] dark:text-[#8b949e]"
                }`}
              >
                原始积分
              </button>
            </div>

            {metric === "decayed" && (
              <div className="inline-flex items-center gap-1 rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-2 py-1 text-[11px]">
                <span className="text-[#71717a] mr-0.5">衰减系数</span>
                {DECAY_PRESETS.map((p) => (
                  <button
                    key={p.value}
                    type="button"
                    title={p.hint}
                    onClick={() => setDecay(p.value)}
                    className={`rounded px-1.5 py-0.5 font-mono transition-colors ${
                      decay === p.value
                        ? "bg-[#18181b] text-white dark:bg-[#2f81f7]/20 dark:text-[#79c0ff]"
                        : "text-[#52525b] dark:text-[#8b949e] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setShowRules((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] px-2.5 py-1.5 text-xs text-[#52525b] dark:text-[#8b949e] hover:border-[#18181b] dark:hover:border-[#58a6ff] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
          >
            <Info className="h-3.5 w-3.5" />
            <span>含金量测算与规则</span>
            {showRules ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>

        {/* Active Subject Normalization Factor Strip */}
        {normalized && calibration && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-3 py-1.5 text-[11px]">
            <span className="font-medium text-[#52525b] dark:text-[#8b949e]">
              {board === "school" ? "学校榜五科等权系数" : "个人榜国家队基准系数"}：
            </span>
            {SUBJECT_LIST.map((s) => {
              const factor =
                board === "school"
                  ? metric === "decayed"
                    ? calibration.schoolDecayedFactors[s.id]
                    : calibration.schoolTotalFactors[s.id]
                  : metric === "decayed"
                    ? calibration.personDecayedFactors[s.id]
                    : calibration.personTotalFactors[s.id];
              return (
                <span key={s.id} className="inline-flex items-center gap-1 font-mono tabular-nums">
                  <span className="text-[#52525b] dark:text-[#8b949e]">{s.label}</span>
                  <span className="font-semibold text-[#09090b] dark:text-[#79c0ff]">
                    ×{factor.toFixed(2)}
                  </span>
                </span>
              );
            })}
            <button
              type="button"
              onClick={() => setShowRules(true)}
              className="ml-auto text-[11px] text-[#52525b] dark:text-[#79c0ff] hover:underline"
            >
              查看奖项含金量测算表 →
            </button>
          </div>
        )}

        {/* Filter strip */}
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#71717a]" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder={
                board === "school"
                  ? "筛选学校名称或别名…"
                  : "筛选选手姓名（支持拼音/首字母/模糊）或学校…"
              }
              className="h-8 w-full rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] pl-8 pr-3 text-xs focus:border-[#18181b] dark:focus:border-[#58a6ff] focus:outline-none"
            />
          </div>

          <div className="inline-flex rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] p-0.5">
            <button
              type="button"
              onClick={() => setSubject("")}
              className={`rounded px-2 py-1 text-xs font-medium ${
                subject === ""
                  ? "bg-[#18181b] text-white dark:bg-[#2f81f7]/20 dark:text-[#79c0ff]"
                  : "text-[#52525b] dark:text-[#8b949e]"
              }`}
            >
              全五科
            </button>
            {SUBJECT_LIST.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setSubject(s.id)}
                className={`rounded px-2 py-1 text-xs font-medium ${
                  subject === s.id
                    ? "bg-[#18181b] text-white dark:bg-[#2f81f7]/20 dark:text-[#79c0ff]"
                    : "text-[#52525b] dark:text-[#8b949e]"
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>

          <select
            value={region}
            onChange={(e) => setRegion(e.target.value)}
            className="h-8 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-2 text-xs focus:outline-none"
          >
            <option value="">全部地区</option>
            {regions.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>

          {board === "person" && (
            <button
              type="button"
              onClick={() => setActiveOnly((v) => !v)}
              className={`h-8 rounded-md border px-2.5 text-xs font-medium transition-colors ${
                activeOnly
                  ? "border-[#18181b] bg-[#18181b] text-white dark:border-[#388bfd]/50 dark:bg-[#2f81f7]/20 dark:text-[#79c0ff]"
                  : "border-[#e4e4e7] dark:border-[#2a323f] text-[#52525b] dark:text-[#8b949e]"
              }`}
            >
              仅看现役（未退役）
            </button>
          )}
        </div>

        {/* Collapsible Rules & Empirical Award Prestige Box */}
        {showRules && (
          <div className="border-t border-[#e4e4e7] dark:border-[#2a323f] pt-3 space-y-3 text-xs">
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              <div className="rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] p-3 space-y-1.5">
                <div className="font-semibold text-[#09090b] dark:text-[#e6edf3]">
                  第一性原理客观积分模型（基准年 {rankings.refYear}）
                </div>
                <p className="font-mono text-[11px] text-[#3f3f46] dark:text-[#b1bac4]">
                  I(e) = -log₂(K_cum / (r_attend · √(N₀·N_sub))) · 总分 = Σ (ΔI)² × λ^max(0, {rankings.refYear} - 退役年)
                </p>
                <p className="leading-relaxed text-[11px] text-[#71717a] dark:text-[#8b949e]">
                  • <strong>几何平均基数</strong>：以统一高中基数 N₀ 与各科真实参赛规模 N_sub 的几何平均 √(N₀·N_sub) 为分母，兼顾五科荣誉等价与学科竞争烈度。<br />
                  • <strong>累计尾部概率与参与率还原</strong>：按“获得该等第或更高”的累计人数 K_cum 保证金 &gt; 银 &gt; 铜严格单调；对 APIO/WC/EGMO 等非全员选修赛按主线选手实测参与率 r_attend 还原等效排名。<br />
                  • <strong>重叠系数自动去重</strong>：同赛季晋级赛、子集榜单及跨年连任按历史实测对称重叠系数 Overlap 自动计算边际增量 ΔI，跨科与独立赛全额累加；退役后每年乘以 λ（默认 0.80）。
                </p>
              </div>
              <div className="rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] p-3">
                <div className="mb-1.5 font-semibold text-[#09090b] dark:text-[#e6edf3]">
                  客观积分规则与典型分值参考
                </div>
                <div className="space-y-1 text-[11px]">
                  {SCORING_TIERS.map((t) => (
                    <div key={t.tier} className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[#09090b] dark:text-[#e6edf3] shrink-0">
                        {t.tier}
                      </span>
                      <span className="truncate text-[#71717a] dark:text-[#8b949e] hidden sm:inline">{t.examples}</span>
                      <span className="font-mono text-[#3f3f46] dark:text-[#b1bac4] shrink-0">
                        {t.points}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Empirical Award Prestige Table */}
            <div className="rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e4e4e7] dark:border-[#2a323f] px-3 py-2">
                <div>
                  <div className="font-semibold text-[#09090b] dark:text-[#e6edf3]">
                    五科奖项含金量实证测算表（基于年均获奖人数与信息熵稀缺度）
                  </div>
                  <div className="text-[10px] text-[#71717a] dark:text-[#8b949e]">
                    稀缺度 = log₂(50,000 / 年均获奖人数)，越高代表越稀缺；综合含金量结合学科对齐系数与稀缺度修正
                  </div>
                </div>
                <select
                  value={prestigeSubject}
                  onChange={(e) => setPrestigeSubject(e.target.value as SubjectId | "")}
                  className="h-7 rounded border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] px-2 text-[11px] text-[#09090b] dark:text-[#e6edf3] focus:outline-none"
                >
                  <option value="">全部五科</option>
                  {SUBJECT_LIST.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
              {engineStatus.phase !== "ready" ? (
                <div className="py-6 text-center text-[11px] text-[#71717a] dark:text-[#8b949e]">
                  列存引擎加载完成后自动计算各奖项实时含金量…
                </div>
              ) : (
                <div className="max-h-72 overflow-auto">
                  <table className="w-full border-collapse text-left text-[11px]">
                    <thead className="sticky top-0 bg-white dark:bg-[#161b22] text-[10px] text-[#71717a] dark:text-[#8b949e]">
                      <tr className="border-b border-[#e4e4e7] dark:border-[#2a323f]">
                        <th className="py-1.5 pl-3 pr-2">学科</th>
                        <th className="py-1.5 px-2">赛事系列</th>
                        <th className="py-1.5 px-2">阶段</th>
                        <th className="py-1.5 px-2">奖级</th>
                        <th className="py-1.5 px-2 text-right">收录年数</th>
                        <th className="py-1.5 px-2 text-right">年均人数</th>
                        <th className="py-1.5 px-2 text-right">稀缺度 (bits)</th>
                        <th className="py-1.5 px-2 text-right">原始分</th>
                        <th className="py-1.5 px-2 text-right">学科对齐分</th>
                        <th className="py-1.5 pl-2 pr-3 text-right">含金量指数</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#f4f4f5] dark:divide-[#1f2630]">
                      {prestigeRows.slice(0, 80).map((r) => (
                        <tr
                          key={`${r.subject}-${r.series}-${r.stage}-${r.awardLevel}`}
                          className="hover:bg-white dark:hover:bg-[#1c2330]/70"
                        >
                          <td className="py-1.5 pl-3 pr-2">
                            <SubjectTag subject={r.subject} />
                          </td>
                          <td className="py-1.5 px-2 font-mono text-[#09090b] dark:text-[#e6edf3]">
                            {r.series || "—"}
                          </td>
                          <td className="py-1.5 px-2 text-[#52525b] dark:text-[#8b949e]">
                            {STAGE_LABEL[r.stage] || r.stage || "—"}
                          </td>
                          <td className="py-1.5 px-2">
                            <AwardBadge level={r.awardLevel || null} />
                          </td>
                          <td className="py-1.5 px-2 text-right font-mono tabular-nums text-[#71717a] dark:text-[#8b949e]">
                            {r.yearsCount}
                          </td>
                          <td className="py-1.5 px-2 text-right font-mono tabular-nums text-[#09090b] dark:text-[#e6edf3]">
                            {r.avgPerYear.toLocaleString("zh-CN")}
                          </td>
                          <td className="py-1.5 px-2 text-right font-mono tabular-nums text-[#3f3f46] dark:text-[#b1bac4]">
                            {r.rarityBits.toFixed(2)}
                          </td>
                          <td className="py-1.5 px-2 text-right font-mono tabular-nums text-[#71717a] dark:text-[#8b949e]">
                            {r.rawPoints}
                          </td>
                          <td className="py-1.5 px-2 text-right font-mono tabular-nums text-[#09090b] dark:text-[#79c0ff]">
                            {r.alignedPoints}
                          </td>
                          <td className="py-1.5 pl-2 pr-3 text-right font-mono font-semibold tabular-nums text-[#09090b] dark:text-amber-300">
                            {r.empiricalPrestige}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* School Leaderboard */}
      {board === "school" ? (
        <div className="overflow-hidden rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22]">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] text-[11px] font-medium text-[#71717a]">
                  <th className="py-2.5 pl-4 pr-2 w-12">#</th>
                  <th className="py-2.5 px-2 min-w-[200px]">学校（已自动归并异名）</th>
                  <th className="py-2.5 px-2 w-16">地区</th>
                  <th className="py-2.5 px-2 w-28 text-right">
                    {metric === "decayed" ? `衰减积分 (${decay})` : "历史总积分"}
                  </th>
                  <th className="py-2.5 px-2 w-24 text-right">
                    {metric === "decayed" ? "历史总积分" : `衰减积分 (${decay})`}
                  </th>
                  <th className="py-2.5 px-2 w-24 hidden md:table-cell">战力条</th>
                  <th className="py-2.5 px-2 text-right w-16">国际金</th>
                  <th className="py-2.5 px-2 text-right w-16">集训队</th>
                  <th className="py-2.5 px-2 text-right w-16">全国金</th>
                  <th className="py-2.5 pl-2 pr-4 text-right w-20">现役/总人数</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f4f4f5] dark:divide-[#1f2630]">
                {schoolRows.map((s, idx) => {
                  const primaryVal = metric === "decayed" ? s.viewDecayed : s.viewTotal;
                  const secondaryVal = metric === "decayed" ? s.viewTotal : s.viewDecayed;
                  return (
                    <tr
                      key={s.school}
                      onClick={() =>
                        onOpenEntity({
                          type: "school",
                          schoolUid: s.schoolUid,
                          school: s.school,
                          region: s.region,
                        })
                      }
                      className="cursor-pointer hover:bg-[#fafafa] dark:hover:bg-[#1c2330] transition-colors"
                    >
                      <td className="py-2.5 pl-4 pr-2 font-mono font-semibold text-[#71717a] tabular-nums">
                        {idx + 1}
                      </td>
                      <td className="py-2.5 px-2">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-[#09090b] dark:text-[#e6edf3]">
                            {s.school}
                          </span>
                          <button
                            type="button"
                            title="查看学校实体关联图"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenGraph({
                                type: "school",
                                school: s.school,
                                region: s.region,
                              });
                            }}
                            className="rounded p-0.5 text-[#a1a1aa] hover:bg-[#e4e4e7] dark:hover:bg-[#27272a] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
                          >
                            <GitFork className="h-3 w-3" />
                          </button>
                        </div>
                        {s.aliases.length > 1 && (
                          <div className="mt-0.5 text-[10px] text-[#71717a] truncate max-w-[260px]">
                            含 {s.aliases.length} 种写法：{s.aliases.slice(0, 3).join(" / ")}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-2 text-[#52525b] dark:text-[#8b949e]">
                        {s.region || "—"}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono font-semibold text-[#09090b] dark:text-[#e6edf3] tabular-nums">
                        {formatNumber(Math.round(primaryVal))}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono text-[#71717a] tabular-nums">
                        {formatNumber(Math.round(secondaryVal))}
                      </td>
                      <td className="py-2.5 px-2 hidden md:table-cell">
                        <div className="h-1.5 w-full rounded-full bg-[#f4f4f5] dark:bg-[#1c2330]">
                          <div
                            className="h-full rounded-full bg-[#18181b] dark:bg-[#58a6ff]"
                            style={{ width: `${Math.max(2, (primaryVal / maxSchoolMetric) * 100)}%` }}
                          />
                        </div>
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                        {s.intlGold || "—"}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                        {s.selectionCount || "—"}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                        {s.nationalGold || "—"}
                      </td>
                      <td className="py-2.5 pl-2 pr-4 text-right font-mono text-[11px] text-[#71717a] tabular-nums">
                        {formatNumber(s.activeStudents)} / {formatNumber(s.studentCount)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        /* Personal Leaderboard */
        <div className="overflow-hidden rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22]">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] text-[11px] font-medium text-[#71717a]">
                  <th className="py-2.5 pl-4 pr-2 w-12">#</th>
                  <th className="py-2.5 px-2 min-w-[100px]">选手</th>
                  <th className="py-2.5 px-2 min-w-[180px]">学校轨迹</th>
                  <th className="py-2.5 px-2 whitespace-nowrap">学科</th>
                  <th className="py-2.5 px-2 w-28">最高荣誉</th>
                  <th className="py-2.5 px-2 w-24">状态 / 届次</th>
                  <th className="py-2.5 px-2 w-28 text-right">
                    {metric === "decayed" ? `衰减积分 (${decay})` : "历史总积分"}
                  </th>
                  <th className="py-2.5 px-2 w-24 text-right">
                    {metric === "decayed" ? "历史总积分" : `衰减积分 (${decay})`}
                  </th>
                  <th className="py-2.5 pl-2 pr-4 w-24 hidden lg:table-cell">积分条</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f4f4f5] dark:divide-[#1f2630]">
                {personRows.map((p, idx) => {
                  const primaryVal = metric === "decayed" ? p.viewDecayed : p.viewTotal;
                  const secondaryVal = metric === "decayed" ? p.viewTotal : p.viewDecayed;
                  return (
                    <tr
                      key={`${p.name}-${p.region}-${p.retireYear}-${idx}`}
                      onClick={() =>
                        onOpenEntity({
                          type: "person",
                          personUid: p.personUid,
                          name: p.name,
                          focusSchool: p.schools[p.schools.length - 1],
                          focusRegion: p.region,
                        })
                      }
                      className="cursor-pointer hover:bg-[#fafafa] dark:hover:bg-[#1c2330] transition-colors"
                    >
                      <td className="py-2.5 pl-4 pr-2 font-mono font-semibold text-[#71717a] tabular-nums">
                        {idx + 1}
                      </td>
                      <td className="py-2.5 px-2">
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-[#09090b] dark:text-[#e6edf3]">
                            {p.name}
                          </span>
                          <button
                            type="button"
                            title="查看人物实体关联图"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenGraph({
                                type: "person",
                                name: p.name,
                                focusSchool: p.schools[p.schools.length - 1],
                                focusRegion: p.region,
                              });
                            }}
                            className="rounded p-0.5 text-[#a1a1aa] hover:bg-[#e4e4e7] dark:hover:bg-[#27272a] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
                          >
                            <GitFork className="h-3 w-3" />
                          </button>
                        </div>
                        <div className="text-[10px] text-[#71717a]">{p.region || "—"}</div>
                      </td>
                      <td className="py-2.5 px-2 text-[#3f3f46] dark:text-[#b1bac4]">
                        <div className="max-w-[260px] truncate" title={p.schools.join(" → ")}>
                          {p.schools.join(" → ")}
                        </div>
                        <div className="font-mono text-[10px] text-[#71717a]">
                          {p.minYear === p.maxYear ? p.minYear : `${p.minYear}–${p.maxYear}`} ·{" "}
                          {p.eventCount} 项去重获奖
                        </div>
                      </td>
                      <td className="py-2.5 px-2 whitespace-nowrap">
                        <div className="flex flex-nowrap items-center gap-1">
                          {p.subjects.map((s) => (
                            <SubjectTag key={s} subject={s} />
                          ))}
                        </div>
                      </td>
                      <td className="py-2.5 px-2">
                        <span className="inline-flex items-center gap-1 rounded bg-[#f4f4f5] dark:bg-[#212833] px-1.5 py-0.5 text-[11px] font-medium text-[#18181b] dark:text-[#e6edf3] whitespace-nowrap">
                          <Trophy className="h-2.5 w-2.5" />
                          {p.topAward}
                        </span>
                      </td>
                      <td className="py-2.5 px-2 font-mono text-[11px] tabular-nums">
                        {p.isActive ? (
                          <span className="inline-flex items-center rounded bg-[#18181b] dark:bg-[#2f81f7]/20 px-1.5 py-0.5 text-[10px] font-medium text-white dark:text-[#79c0ff]">
                            现役 · {p.retireYear}届
                          </span>
                        ) : (
                          <span className="text-[#71717a]">
                            退役 {p.retiredYears}年 ({p.retireYear})
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono font-semibold text-[#09090b] dark:text-[#e6edf3] tabular-nums">
                        {formatNumber(Math.round(primaryVal))}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono text-[#71717a] tabular-nums">
                        {formatNumber(Math.round(secondaryVal))}
                      </td>
                      <td className="py-2.5 pl-2 pr-4 hidden lg:table-cell">
                        <div className="h-1.5 w-full rounded-full bg-[#f4f4f5] dark:bg-[#1c2330]">
                          <div
                            className="h-full rounded-full bg-[#18181b] dark:bg-[#58a6ff]"
                            style={{ width: `${Math.max(2, (primaryVal / maxPersonMetric) * 100)}%` }}
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
