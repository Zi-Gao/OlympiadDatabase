import { useMemo, useState } from "react";
import { Building2, ChevronDown, ChevronUp, GitFork, Info, Search, Trophy, User } from "lucide-react";
import type { EntityTarget, RankingsData, SubjectId } from "../types/data";
import type { GraphTarget } from "../components/EntityGraphModal";
import { SUBJECT_LIST, formatNumber } from "../lib/labels";
import {
  DEFAULT_DECAY,
  SCORING_TIERS,
  computePersonDecayed,
  computeSchoolDecayed,
} from "../lib/scoring";
import { SubjectTag } from "../components/AwardBadge";

interface Props {
  rankings: RankingsData | null;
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
  onOpenGraph,
  onOpenEntity,
}: Props) {
  const [board, setBoard] = useState<"school" | "person">("school");
  const [metric, setMetric] = useState<"decayed" | "total">("decayed");
  const [decay, setDecay] = useState<number>(DEFAULT_DECAY);
  const [subject, setSubject] = useState<SubjectId | "">("");
  const [region, setRegion] = useState<string>("");
  const [keyword, setKeyword] = useState<string>("");
  const [activeOnly, setActiveOnly] = useState<boolean>(false);
  const [showRules, setShowRules] = useState<boolean>(false);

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
        const total = subject ? s.bySubject[subject] || 0 : s.totalScore;
        const decayed = computeSchoolDecayed(s, decay, rankings.refYear, subject);
        return { ...s, viewTotal: total, viewDecayed: decayed };
      })
      .sort((a, b) =>
        metric === "decayed"
          ? b.viewDecayed - a.viewDecayed
          : b.viewTotal - a.viewTotal
      )
      .slice(0, 150);
  }, [rankings, region, subject, keyword, decay, metric]);

  const personRows = useMemo(() => {
    if (!rankings) return [];
    const q = keyword.trim().toLowerCase();
    return rankings.persons
      .filter((p) => {
        if (activeOnly && !p.isActive) return false;
        if (region && p.region !== region) return false;
        if (subject && !(p.bySubject[subject] > 0)) return false;
        if (q) {
          const hay = `${p.name} ${p.schools.join(" ")} ${p.region} ${p.topAward}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .map((p) => {
        const total = subject ? p.bySubject[subject] || 0 : p.totalScore;
        const decayed = computePersonDecayed(p, decay, rankings.refYear, subject);
        return { ...p, viewTotal: total, viewDecayed: decayed };
      })
      .sort((a, b) =>
        metric === "decayed"
          ? b.viewDecayed - a.viewDecayed
          : b.viewTotal - a.viewTotal
      )
      .slice(0, 150);
  }, [rankings, activeOnly, region, subject, keyword, decay, metric]);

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
            <span>积分与衰减规则</span>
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
              placeholder={board === "school" ? "筛选学校名称或别名…" : "筛选选手姓名或学校…"}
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

        {/* Collapsible Rules Box */}
        {showRules && (
          <div className="border-t border-[#e4e4e7] dark:border-[#2a323f] pt-3 space-y-3 text-xs">
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              <div className="rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] p-3 space-y-1.5">
                <div className="font-semibold text-[#09090b] dark:text-[#e6edf3]">
                  退役后指数衰减模型（基准年 {rankings.refYear}）
                </div>
                <p className="font-mono text-[11px] text-[#3f3f46] dark:text-[#b1bac4]">
                  衰减积分 = 历史总积分 × λ^max(0, {rankings.refYear} - 退役年份)
                </p>
                <p className="leading-relaxed text-[11px] text-[#71717a]">
                  • <strong>退役年份</strong>：优先按选手年级推算高中毕业届次（如 2025 高二 → 2026 届），缺年级时取其最后参赛年份。<br />
                  • <strong>现役选手</strong>（退役年份 ≥ {rankings.refYear}）衰减系数为 1.00，不衰减；每退役 1 年乘以 λ（默认 0.80，半衰期约 3.1 年）。<br />
                  • <strong>去重保护</strong>：同一选手在同年、同赛事系列、同阶段（如公示+正式）仅取最高单次积分，杜绝重复计分。
                </p>
              </div>
              <div className="rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] p-3">
                <div className="mb-1.5 font-semibold text-[#09090b] dark:text-[#e6edf3]">
                  单项赛事基础分值表
                </div>
                <div className="space-y-1 text-[11px]">
                  {SCORING_TIERS.map((t) => (
                    <div key={t.tier} className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[#09090b] dark:text-[#e6edf3] shrink-0">
                        {t.tier}
                      </span>
                      <span className="truncate text-[#71717a] hidden sm:inline">{t.examples}</span>
                      <span className="font-mono text-[#3f3f46] dark:text-[#b1bac4] shrink-0">
                        {t.points}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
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
                        onOpenEntity({ type: "school", school: s.school, region: s.region })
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
                  <th className="py-2.5 px-2 w-24">学科</th>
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
                      <td className="py-2.5 px-2">
                        <div className="flex flex-wrap gap-1">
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
