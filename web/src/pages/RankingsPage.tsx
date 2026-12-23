import { useMemo, useState } from "react";
import { Building2, ChevronDown, ChevronUp, GitFork, Info, Search, Trophy, User } from "lucide-react";
import type { EngineStatus, EntityTarget, RankingsData, SubjectId } from "../types/data";
import type { GraphTarget } from "../components/EntityGraphModal";
import { STAGE_LABEL, SUBJECT_LIST, formatNumber } from "../lib/labels";
import {
  CALIBRATION_METHOD_LABEL,
  DEFAULT_DECAY,
  SCORING_TIERS,
  computePersonAligned,
  computePersonDecayed,
  computeSchoolAligned,
  computeSchoolDecayed,
  getEffectiveSubjectCalibration,
  getEventPrestigeDetails,
  getScoringModelMeta,
} from "../lib/scoring";
import { matchesPersonKeyword } from "../lib/nameMatch";
import { AwardBadge, SubjectTag } from "../components/AwardBadge";

interface Props {
  rankings: RankingsData | null;
  engineStatus: EngineStatus;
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
  const [aligned, setAligned] = useState<boolean>(true);
  const [decay, setDecay] = useState<number>(DEFAULT_DECAY);
  const [subject, setSubject] = useState<SubjectId | "">("");
  const [region, setRegion] = useState<string>("");
  const [keyword, setKeyword] = useState<string>("");
  const [activeOnly, setActiveOnly] = useState<boolean>(false);
  const [showRules, setShowRules] = useState<boolean>(false);
  const [prestigeSubject, setPrestigeSubject] = useState<SubjectId | "">("");

  const modelMeta = getScoringModelMeta();

  const calibration = useMemo(
    () => (rankings ? getEffectiveSubjectCalibration(rankings, decay) : null),
    [rankings, decay]
  );

  const useAligned = aligned && subject === "" && calibration !== null;

  const prestigeRows = useMemo(() => {
    if (!showRules || !rankings) return [];
    const all = getEventPrestigeDetails();
    return prestigeSubject ? all.filter((r) => r.subject === prestigeSubject) : all;
  }, [showRules, rankings, prestigeSubject]);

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
          useAligned && calibration
            ? computeSchoolAligned(s, decay, rankings.refYear, "", calibration, "total")
            : subject
              ? s.bySubject[subject] || 0
              : s.totalScore;
        const decayed =
          useAligned && calibration
            ? computeSchoolAligned(s, decay, rankings.refYear, "", calibration, "decayed")
            : computeSchoolDecayed(s, decay, rankings.refYear, subject);
        return { ...s, viewTotal: total, viewDecayed: decayed };
      })
      .sort((a, b) =>
        metric === "decayed"
          ? b.viewDecayed - a.viewDecayed
          : b.viewTotal - a.viewTotal
      )
      .slice(0, 150);
  }, [rankings, region, subject, keyword, decay, metric, useAligned, calibration]);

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
          useAligned && calibration
            ? computePersonAligned(p, decay, rankings.refYear, "", calibration, "total")
            : subject
              ? p.bySubject[subject] || 0
              : p.totalScore;
        const decayed =
          useAligned && calibration
            ? computePersonAligned(p, decay, rankings.refYear, "", calibration, "decayed")
            : computePersonDecayed(p, decay, rankings.refYear, subject);
        return { ...p, viewTotal: total, viewDecayed: decayed };
      })
      .sort((a, b) =>
        metric === "decayed"
          ? b.viewDecayed - a.viewDecayed
          : b.viewTotal - a.viewTotal
      )
      .slice(0, 150);
  }, [rankings, activeOnly, region, subject, keyword, decay, metric, useAligned, calibration]);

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

            {subject === "" && (
              <div
                title={
                  board === "person"
                    ? "五科对齐：按各科 Top-10 顶尖均值自动平衡学会赛制差异（如数学可连任 IMO、信息学多场次）"
                    : "五科对齐：按五科总积分等质量（各占 20%）自动平衡学科场次与省赛覆盖差异"
                }
                className="inline-flex rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] p-0.5"
              >
                <button
                  type="button"
                  onClick={() => setAligned(true)}
                  className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                    aligned
                      ? "bg-[#18181b] text-[#fafafa] dark:bg-[#2f81f7]/20 dark:text-[#79c0ff]"
                      : "text-[#52525b] dark:text-[#8b949e]"
                  }`}
                >
                  五科对齐
                </button>
                <button
                  type="button"
                  onClick={() => setAligned(false)}
                  className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                    !aligned
                      ? "bg-[#18181b] text-[#fafafa] dark:bg-[#2f81f7]/20 dark:text-[#79c0ff]"
                      : "text-[#52525b] dark:text-[#8b949e]"
                  }`}
                >
                  原始累计
                </button>
              </div>
            )}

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
                  主线锚定幂律调和累加模型（基准年 {rankings.refYear}）
                </div>
                <p className="font-mono text-[11px] text-[#3f3f46] dark:text-[#b1bac4]">
                  W(e) = {modelMeta.worldGoldBase} × ({modelMeta.canonicalWorldTeam} / K_eff(e))^{modelMeta.beta.toFixed(2)} · 单科分 = Σ W(e)/k · 综合标准分 = Σ α_s · 分_s × λ^t
                </p>
                <p className="leading-relaxed text-[11px] text-[#71717a] dark:text-[#8b949e]">
                  • <strong>回归“积”的调和累加口径</strong>：彻底取消选手重合度扣重，仅去重同一场赛事的重复公告；不同赛事全额累加，同一赛事跨年重复获奖按五科对称调和级数累加（第 1/2/3 次分别计 100% / 50% / 33.3%），非获奖/纯入围名单计 0 分。<br />
                  • <strong>主线幂律 + 非主线等值校准</strong>：主线按全国年均累计规模 K_eff 经标度不变幂律（β={modelMeta.beta.toFixed(2)}，每扩大 10 倍分值降至 1/4）自动计算，五大国际奥赛（含 IdPhO）与国家集训队五科严格等价，省级联赛用 Horvitz-Thompson 比率估计修正缺省样本；选修/专项/认证赛按获奖者同赛季主线对数几何均值等值反插并经 PAVA 保序。<br />
                  • <strong>全五科综合榜自动对齐</strong>：因五大学会赛制差异（数学可连任 IMO、信息学一年 6~7 场赛、物化生禁止连任且仅 2 场国内赛），全五科总榜默认启用学科标度系数 α_s（个人榜按各科 Top-10 均值对齐，学校榜按五科等质量对齐；单科筛选自动显示原始分）。
                </p>
                {calibration && (
                  <div className="pt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10px] text-[#52525b] dark:text-[#8b949e]">
                    <span className="font-sans font-medium text-[#3f3f46] dark:text-[#b1bac4]">
                      当前{board === "person" ? "个人榜" : "学校榜"} α_s ({metric === "decayed" ? `λ=${decay}` : "历史总分"}):
                    </span>
                    {SUBJECT_LIST.map((s) => {
                      const factor =
                        board === "person"
                          ? metric === "decayed"
                            ? calibration.personDecayedFactors[s.id]
                            : calibration.personTotalFactors[s.id]
                          : metric === "decayed"
                            ? calibration.schoolDecayedFactors[s.id]
                            : calibration.schoolTotalFactors[s.id];
                      return (
                        <span key={s.id}>
                          {s.label} ×{factor.toFixed(2)}
                        </span>
                      );
                    })}
                  </div>
                )}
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
                    五科奖项含金量实证测算表（与排行榜计分引擎 100% 同源）
                  </div>
                  <div className="text-[10px] text-[#71717a] dark:text-[#8b949e]">
                    所有单场分值均由数据库实证数据自动算出；K_eff 为等效全国年均累计位次（越小越稀缺），非获奖/纯入围名单统一计 0 分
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
              {prestigeRows.length === 0 ? (
                <div className="py-6 text-center text-[11px] text-[#71717a] dark:text-[#8b949e]">
                  {engineStatus.phase !== "ready"
                    ? "正在加载实证积分参数表…"
                    : "当前筛选条件下暂无计分奖项"}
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
                        <th className="py-1.5 px-2 text-right">等效位次 K_eff</th>
                        <th className="py-1.5 px-2">测算口径</th>
                        <th className="py-1.5 pl-2 pr-3 text-right">单场积分</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#f4f4f5] dark:divide-[#1f2630]">
                      {prestigeRows.map((r) => (
                        <tr
                          key={r.key}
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
                            {r.annualCount.toLocaleString("zh-CN")}
                          </td>
                          <td className="py-1.5 px-2 text-right font-mono tabular-nums text-[#3f3f46] dark:text-[#b1bac4]">
                            {r.kEff.toLocaleString("zh-CN")}
                          </td>
                          <td className="py-1.5 px-2 text-[#52525b] dark:text-[#8b949e] whitespace-nowrap">
                            {CALIBRATION_METHOD_LABEL[r.method] || r.method}
                          </td>
                          <td className="py-1.5 pl-2 pr-3 text-right font-mono font-semibold tabular-nums text-[#09090b] dark:text-amber-300">
                            {r.points.toFixed(1)}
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
            <table className="w-full min-w-[860px] table-fixed border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] text-[11px] font-medium text-[#71717a]">
                  <th className="py-2.5 pl-4 pr-2 w-12">#</th>
                  <th className="py-2.5 px-2">学校（已自动归并异名）</th>
                  <th className="py-2.5 px-2 w-20 whitespace-nowrap">地区</th>
                  <th className="py-2.5 px-2 w-32 text-right whitespace-nowrap">
                    {metric === "decayed"
                      ? `${useAligned ? "标准" : ""}衰减分 (${decay})`
                      : `${useAligned ? "标准" : "历史"}总积分`}
                  </th>
                  <th className="py-2.5 px-2 w-28 text-right whitespace-nowrap">
                    {metric === "decayed"
                      ? `${useAligned ? "标准" : "历史"}总积分`
                      : `${useAligned ? "标准" : ""}衰减分 (${decay})`}
                  </th>
                  <th className="py-2.5 px-2 w-24 hidden md:table-cell whitespace-nowrap">积分条</th>
                  <th className="py-2.5 px-2 text-right w-16 whitespace-nowrap">国际金</th>
                  <th className="py-2.5 px-2 text-right w-16 whitespace-nowrap">集训队</th>
                  <th className="py-2.5 px-2 text-right w-16 whitespace-nowrap">全国金</th>
                  <th className="py-2.5 pl-2 pr-4 text-right w-28 whitespace-nowrap">现役/总人数</th>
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
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="truncate font-medium text-[#09090b] dark:text-[#e6edf3]" title={s.school}>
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
                            className="shrink-0 rounded p-0.5 text-[#a1a1aa] hover:bg-[#e4e4e7] dark:hover:bg-[#27272a] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
                          >
                            <GitFork className="h-3 w-3" />
                          </button>
                        </div>
                        {s.aliases.length > 1 && (
                          <div className="mt-0.5 text-[10px] text-[#71717a] truncate">
                            含 {s.aliases.length} 种写法：{s.aliases.slice(0, 3).join(" / ")}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-2 whitespace-nowrap text-[#52525b] dark:text-[#8b949e]">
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
                      <td className="py-2.5 pl-2 pr-4 text-right font-mono text-[11px] text-[#71717a] tabular-nums whitespace-nowrap">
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
            <table className="w-full min-w-[980px] table-fixed border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] text-[11px] font-medium text-[#71717a]">
                  <th className="py-2.5 pl-4 pr-2 w-11">#</th>
                  <th className="py-2.5 px-2 w-24 whitespace-nowrap">选手</th>
                  <th className="py-2.5 px-2">学校轨迹</th>
                  <th className="py-2.5 px-2 w-32 whitespace-nowrap">学科</th>
                  <th className="py-2.5 px-2 w-36 whitespace-nowrap">最高荣誉</th>
                  <th className="py-2.5 px-2 w-32 whitespace-nowrap">状态 / 届次</th>
                  <th className="py-2.5 px-2 w-32 text-right whitespace-nowrap">
                    {metric === "decayed"
                      ? `${useAligned ? "标准" : ""}衰减分 (${decay})`
                      : `${useAligned ? "标准" : "历史"}总积分`}
                  </th>
                  <th className="py-2.5 px-2 w-28 text-right whitespace-nowrap">
                    {metric === "decayed"
                      ? `${useAligned ? "标准" : "历史"}总积分`
                      : `${useAligned ? "标准" : ""}衰减分 (${decay})`}
                  </th>
                  <th className="py-2.5 pl-2 pr-4 w-24 hidden lg:table-cell whitespace-nowrap">积分条</th>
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
                        <div className="flex items-center gap-1 min-w-0">
                          <span className="truncate font-semibold text-[#09090b] dark:text-[#e6edf3]" title={p.name}>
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
                            className="shrink-0 rounded p-0.5 text-[#a1a1aa] hover:bg-[#e4e4e7] dark:hover:bg-[#27272a] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
                          >
                            <GitFork className="h-3 w-3" />
                          </button>
                        </div>
                        <div className="truncate text-[10px] text-[#71717a]">{p.region || "—"}</div>
                      </td>
                      <td className="py-2.5 px-2 text-[#3f3f46] dark:text-[#b1bac4]">
                        <div className="truncate" title={p.schools.join(" → ")}>
                          {p.schools.join(" → ")}
                        </div>
                        <div className="truncate font-mono text-[10px] text-[#71717a]">
                          {p.minYear === p.maxYear ? p.minYear : `${p.minYear}–${p.maxYear}`} ·{" "}
                          {p.eventCount} 项去重获奖
                        </div>
                      </td>
                      <td className="py-2.5 px-2">
                        <div className="flex flex-wrap items-center gap-1">
                          {p.subjects.map((s) => (
                            <SubjectTag key={s} subject={s} />
                          ))}
                        </div>
                      </td>
                      <td className="py-2.5 px-2">
                        <span
                          className="inline-flex max-w-full items-center gap-1 rounded bg-[#f4f4f5] dark:bg-[#212833] px-1.5 py-0.5 text-[11px] font-medium text-[#18181b] dark:text-[#e6edf3]"
                          title={p.topAward}
                        >
                          <Trophy className="h-2.5 w-2.5 shrink-0" />
                          <span className="truncate">{p.topAward}</span>
                        </span>
                      </td>
                      <td className="py-2.5 px-2 whitespace-nowrap">
                        {p.isActive ? (
                          <span className="inline-flex w-[108px] items-center justify-center rounded bg-[#18181b] dark:bg-[#2f81f7]/20 px-1.5 py-0.5 font-mono text-[11px] font-medium text-white dark:text-[#79c0ff] tabular-nums">
                            现役 · {p.retireYear}届
                          </span>
                        ) : (
                          <span className="inline-flex w-[108px] items-center justify-center rounded bg-[#f4f4f5] dark:bg-[#212833] px-1.5 py-0.5 font-mono text-[11px] text-[#71717a] dark:text-[#8b949e] tabular-nums">
                            退役{p.retiredYears}年 · {p.retireYear}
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
