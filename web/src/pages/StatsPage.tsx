import { useMemo, useState } from "react";
import { Download, ExternalLink, Grid3X3, Table2 } from "lucide-react";
import type { EngineStatus, EntityTarget, ManifestData, SubjectId } from "../types/data";
import { columnarEngine } from "../lib/columnarEngine";
import {
  ISSUE_CATEGORY_LABEL,
  PROVENANCE_LABEL,
  SUBJECT_LABEL,
  SUBJECT_LIST,
  downloadCsv,
  formatBytes,
  formatNumber,
} from "../lib/labels";
import { SubjectTag } from "../components/AwardBadge";

interface Props {
  manifest: ManifestData | null;
  engineStatus: EngineStatus;
  onJumpRegion: (region: string) => void;
  onJumpSubjectYear: (subject: SubjectId | null, year: number) => void;
  onOpenEntity: (target: EntityTarget) => void;
}

interface EnrichedYearSubjectRow {
  year: number;
  subject: SubjectId;
  notices: number;
  records: number;
  award1: number | null;
  award2: number | null;
  award3: number | null;
  schools: number | null;
  series: string[];
}

export function StatsPage({
  manifest,
  engineStatus,
  onJumpRegion,
  onJumpSubjectYear,
  onOpenEntity,
}: Props) {
  const [tableView, setTableView] = useState<"matrix" | "detail">("matrix");
  const [subjectFilter, setSubjectFilter] = useState<SubjectId | "">("");
  const [yearKeyword, setYearKeyword] = useState("");

  // Enrich byYearSubject with columnar engine award-level + series + school stats when ready
  const detailedRows = useMemo<EnrichedYearSubjectRow[]>(() => {
    if (!manifest) return [];
    if (engineStatus.phase === "ready") {
      const live = columnarEngine.getSubjectYearStats();
      if (live.length > 0) {
        return live.map((r) => ({
          year: r.year,
          subject: r.subject,
          notices: r.notices,
          records: r.records,
          award1: r.award1,
          award2: r.award2,
          award3: r.award3,
          schools: r.schools,
          series: r.series,
        }));
      }
    }
    return [...manifest.stats.byYearSubject]
      .map((r) => ({
        year: r.year,
        subject: r.subject,
        notices: r.notices,
        records: r.records,
        award1: null,
        award2: null,
        award3: null,
        schools: null,
        series: [],
      }))
      .sort((a, b) => b.year - a.year || a.subject.localeCompare(b.subject));
  }, [manifest, engineStatus.phase]);

  // Matrix rows: one row per year across all 5 subjects
  const matrixData = useMemo(() => {
    const yearMap = new Map<
      number,
      {
        year: number;
        totalNotices: number;
        totalRecords: number;
        bySubject: Partial<Record<SubjectId, EnrichedYearSubjectRow>>;
      }
    >();
    const subjectTotals: Record<SubjectId, { notices: number; records: number }> = {
      math: { notices: 0, records: 0 },
      physics: { notices: 0, records: 0 },
      chemistry: { notices: 0, records: 0 },
      biology: { notices: 0, records: 0 },
      informatics: { notices: 0, records: 0 },
    };
    let grandNotices = 0;
    let grandRecords = 0;

    for (const r of detailedRows) {
      let entry = yearMap.get(r.year);
      if (!entry) {
        entry = { year: r.year, totalNotices: 0, totalRecords: 0, bySubject: {} };
        yearMap.set(r.year, entry);
      }
      entry.bySubject[r.subject] = r;
      entry.totalNotices += r.notices;
      entry.totalRecords += r.records;

      subjectTotals[r.subject].notices += r.notices;
      subjectTotals[r.subject].records += r.records;
      grandNotices += r.notices;
      grandRecords += r.records;
    }

    const q = yearKeyword.trim();
    const rows = Array.from(yearMap.values())
      .filter((row) => (!q ? true : String(row.year).includes(q)))
      .sort((a, b) => b.year - a.year);

    return { rows, subjectTotals, grandNotices, grandRecords };
  }, [detailedRows, yearKeyword]);

  const filteredDetailRows = useMemo(() => {
    const q = yearKeyword.trim();
    return detailedRows.filter((r) => {
      if (subjectFilter && r.subject !== subjectFilter) return false;
      if (q && !String(r.year).includes(q)) return false;
      return true;
    });
  }, [detailedRows, subjectFilter, yearKeyword]);

  if (!manifest) {
    return (
      <div className="py-16 text-center font-mono text-xs text-[#71717a] dark:text-[#8b949e]">
        正在加载统计元数据…
      </div>
    );
  }

  const maxSubjectRecords = Math.max(...manifest.subjects.map((s) => s.records), 1);
  const maxProvinceTotal = Math.max(...manifest.stats.topProvinces.map((p) => p.total), 1);
  const totalProvenanceRows = manifest.facets.provenances.reduce((acc, [, c]) => acc + c, 0) || 1;

  const handleExportBigTable = () => {
    if (tableView === "matrix") {
      const cols = [
        "年份",
        "总比赛/公告数",
        "总获奖人次",
        "数学场次",
        "数学人次",
        "物理场次",
        "物理人次",
        "化学场次",
        "化学人次",
        "生物场次",
        "生物人次",
        "信息场次",
        "信息人次",
      ];
      const exportRows = matrixData.rows.map((r) => ({
        年份: r.year,
        "总比赛/公告数": r.totalNotices,
        总获奖人次: r.totalRecords,
        数学场次: r.bySubject.math?.notices ?? 0,
        数学人次: r.bySubject.math?.records ?? 0,
        物理场次: r.bySubject.physics?.notices ?? 0,
        物理人次: r.bySubject.physics?.records ?? 0,
        化学场次: r.bySubject.chemistry?.notices ?? 0,
        化学人次: r.bySubject.chemistry?.records ?? 0,
        生物场次: r.bySubject.biology?.notices ?? 0,
        生物人次: r.bySubject.biology?.records ?? 0,
        信息场次: r.bySubject.informatics?.notices ?? 0,
        信息人次: r.bySubject.informatics?.records ?? 0,
      }));
      downloadCsv("olympiad-subject-year-matrix.csv", cols, exportRows);
    } else {
      const cols = [
        "年份",
        "学科",
        "比赛/公告数",
        "涵盖赛事系列",
        "总获奖人次",
        "一等/金牌",
        "二等/银牌",
        "三等/铜牌",
        "涉及学校数",
      ];
      const exportRows = filteredDetailRows.map((r) => ({
        年份: r.year,
        学科: SUBJECT_LABEL[r.subject] || r.subject,
        "比赛/公告数": r.notices,
        涵盖赛事系列: r.series.join(" / "),
        总获奖人次: r.records,
        "一等/金牌": r.award1 ?? "",
        "二等/银牌": r.award2 ?? "",
        "三等/铜牌": r.award3 ?? "",
        涉及学校数: r.schools ?? "",
      }));
      downloadCsv("olympiad-subject-year-detail.csv", cols, exportRows);
    }
  };

  return (
    <div className="space-y-6">
      {/* KPI Grid */}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          {
            label: "总获奖记录",
            value: formatNumber(manifest.totals.records),
            sub: `${manifest.totals.minYear}–${manifest.totals.maxYear} 年跨度`,
          },
          {
            label: "收录官方公告",
            value: formatNumber(manifest.totals.notices),
            sub: `${formatNumber(manifest.totals.sourceFiles)} 份来源文件`,
          },
          {
            label: "覆盖不重复姓名",
            value: formatNumber(manifest.totals.distinctNames),
            sub: `${formatNumber(manifest.totals.distinctSchools)} 所学校`,
          },
          {
            label: "高压缩列存体积",
            value: formatBytes(manifest.totals.parquetBytes),
            sub: `版本 ${manifest.version}${manifest.gitCommit ? ` (${manifest.gitCommit})` : ""} · 列存分区`,
          },
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] p-4"
          >
            <div className="text-[11px] font-medium text-[#71717a] dark:text-[#8b949e]">
              {kpi.label}
            </div>
            <div className="mt-1.5 font-mono text-2xl font-semibold tracking-tight text-[#09090b] dark:text-[#e6edf3] tabular-nums">
              {kpi.value}
            </div>
            <div className="mt-1 font-mono text-[11px] text-[#71717a] dark:text-[#8b949e]">
              {kpi.sub}
            </div>
          </div>
        ))}
      </section>

      {/* Subjects + Provenance */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#09090b] dark:text-[#e6edf3]">
              五大学科收录规模
            </h2>
            <span className="font-mono text-[11px] text-[#71717a] dark:text-[#8b949e]">
              按记录数
            </span>
          </div>
          <div className="space-y-3">
            {manifest.subjects.map((s) => (
              <div key={s.id} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#09090b] dark:text-[#e6edf3]">
                    {SUBJECT_LABEL[s.id] || s.id}
                    <span className="ml-2 font-mono text-[11px] text-[#71717a] dark:text-[#8b949e]">
                      {s.minYear}–{s.maxYear} · {s.notices} 份公告
                    </span>
                  </span>
                  <span className="font-mono font-medium text-[#09090b] dark:text-[#e6edf3] tabular-nums">
                    {formatNumber(s.records)}
                    <span className="ml-1.5 text-[11px] text-[#71717a] dark:text-[#8b949e]">
                      ({formatBytes(s.bytes)})
                    </span>
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#f4f4f5] dark:bg-[#212833]">
                  <div
                    className="h-full rounded-full bg-[#18181b] dark:bg-[#58a6ff]"
                    style={{ width: `${Math.max(2, (s.records / maxSubjectRecords) * 100)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#09090b] dark:text-[#e6edf3]">
              数据来源透明度（Provenance）
            </h2>
            <span className="font-mono text-[11px] text-[#71717a] dark:text-[#8b949e]">
              按来源行数
            </span>
          </div>
          <div className="space-y-3">
            {manifest.facets.provenances.map(([prov, count]) => {
              const pct = ((count / totalProvenanceRows) * 100).toFixed(1);
              return (
                <div key={prov} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[#09090b] dark:text-[#e6edf3]">
                      {PROVENANCE_LABEL[prov] || prov}
                      <span className="ml-2 font-mono text-[10px] text-[#71717a] dark:text-[#8b949e]">
                        {prov}
                      </span>
                    </span>
                    <span className="font-mono text-[#09090b] dark:text-[#e6edf3] tabular-nums">
                      {formatNumber(count)}{" "}
                      <span className="text-[11px] text-[#71717a] dark:text-[#8b949e]">
                        ({pct}%)
                      </span>
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#f4f4f5] dark:bg-[#212833]">
                    <div
                      className="h-full rounded-full bg-[#52525b] dark:bg-[#8b949e]"
                      style={{ width: `${Math.max(1, (count / totalProvenanceRows) * 100)}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Top Provinces & Top Schools */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="overflow-hidden rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22]">
          <div className="flex items-center justify-between border-b border-[#e4e4e7] dark:border-[#2a323f] px-4 py-3">
            <h2 className="text-sm font-semibold text-[#09090b] dark:text-[#e6edf3]">
              各地区记录分布（点击检索）
            </h2>
            <span className="font-mono text-[11px] text-[#71717a] dark:text-[#8b949e]">Top 35</span>
          </div>
          <div className="max-h-[420px] overflow-y-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 bg-[#fafafa] dark:bg-[#0d1117] text-[11px] text-[#71717a] dark:text-[#8b949e]">
                <tr className="border-b border-[#e4e4e7] dark:border-[#2a323f]">
                  <th className="py-2 pl-4 pr-2">地区</th>
                  <th className="py-2 px-2 text-right">总记录</th>
                  <th className="py-2 px-2 text-right">一等/金</th>
                  <th className="py-2 pl-2 pr-4 w-28">占比</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f4f4f5] dark:divide-[#1f2630]">
                {manifest.stats.topProvinces.map((p) => (
                  <tr
                    key={p.region}
                    onClick={() => onJumpRegion(p.region)}
                    className="cursor-pointer hover:bg-[#fafafa] dark:hover:bg-[#1c2330] transition-colors"
                  >
                    <td className="py-2 pl-4 pr-2 font-medium text-[#09090b] dark:text-[#e6edf3]">
                      {p.region}
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums">
                      {formatNumber(p.total)}
                    </td>
                    <td className="py-2 px-2 text-right font-mono text-[#52525b] dark:text-[#8b949e] tabular-nums">
                      {formatNumber(p.award1)}
                    </td>
                    <td className="py-2 pl-2 pr-4">
                      <div className="h-1.5 w-full rounded-full bg-[#f4f4f5] dark:bg-[#212833]">
                        <div
                          className="h-full rounded-full bg-[#18181b] dark:bg-[#58a6ff]"
                          style={{ width: `${(p.total / maxProvinceTotal) * 100}%` }}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="overflow-hidden rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22]">
          <div className="flex items-center justify-between border-b border-[#e4e4e7] dark:border-[#2a323f] px-4 py-3">
            <h2 className="text-sm font-semibold text-[#09090b] dark:text-[#e6edf3]">
              历年累计记录最多学校（点击进入主页）
            </h2>
            <span className="font-mono text-[11px] text-[#71717a] dark:text-[#8b949e]">Top 50</span>
          </div>
          <div className="max-h-[420px] overflow-y-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 bg-[#fafafa] dark:bg-[#0d1117] text-[11px] text-[#71717a] dark:text-[#8b949e]">
                <tr className="border-b border-[#e4e4e7] dark:border-[#2a323f]">
                  <th className="py-2 pl-4 pr-2 w-10">#</th>
                  <th className="py-2 px-2">学校</th>
                  <th className="py-2 px-2 text-right">总记录</th>
                  <th className="py-2 pl-2 pr-4 text-right">一等/金</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f4f4f5] dark:divide-[#1f2630]">
                {manifest.stats.topSchools.map((s, idx) => (
                  <tr
                    key={s.school}
                    onClick={() =>
                      onOpenEntity({ type: "school", school: s.school, region: s.region })
                    }
                    className="cursor-pointer hover:bg-[#fafafa] dark:hover:bg-[#1c2330] transition-colors"
                  >
                    <td className="py-2 pl-4 pr-2 font-mono text-[#71717a] dark:text-[#8b949e] tabular-nums">
                      {idx + 1}
                    </td>
                    <td className="py-2 px-2">
                      <div className="font-medium text-[#09090b] dark:text-[#79c0ff]">
                        {s.school}
                      </div>
                      <div className="text-[10px] text-[#71717a] dark:text-[#8b949e]">
                        {s.region} · 覆盖 {s.subjects} 学科
                      </div>
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums">
                      {formatNumber(s.total)}
                    </td>
                    <td className="py-2 pl-2 pr-4 text-right font-mono text-[#52525b] dark:text-[#8b949e] tabular-nums">
                      {formatNumber(s.award1)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Big Statistical Table: Competitions by Subject & Year */}
      <section className="overflow-hidden rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e4e4e7] dark:border-[#2a323f] px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-[#09090b] dark:text-[#e6edf3]">
              五大学科按年份比赛统计大表
            </h2>
            <p className="mt-0.5 text-[11px] text-[#71717a] dark:text-[#8b949e]">
              按学科与年份汇总赛事公告场次、获奖人次及奖级分布；点击任意单元格可直达该年该科检索结果
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* View switcher */}
            <div className="inline-flex rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setTableView("matrix")}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                  tableView === "matrix"
                    ? "bg-[#18181b] text-white dark:bg-[#2f81f7]/20 dark:text-[#79c0ff]"
                    : "text-[#52525b] dark:text-[#8b949e] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
                }`}
              >
                <Grid3X3 className="h-3 w-3" />
                五科全景矩阵
              </button>
              <button
                type="button"
                onClick={() => setTableView("detail")}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                  tableView === "detail"
                    ? "bg-[#18181b] text-white dark:bg-[#2f81f7]/20 dark:text-[#79c0ff]"
                    : "text-[#52525b] dark:text-[#8b949e] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
                }`}
              >
                <Table2 className="h-3 w-3" />
                分学科赛事明细
              </button>
            </div>

            {tableView === "detail" && (
              <select
                value={subjectFilter}
                onChange={(e) => setSubjectFilter(e.target.value as SubjectId | "")}
                className="h-7 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-2 text-xs text-[#09090b] dark:text-[#e6edf3] focus:outline-none"
              >
                <option value="">全部五科</option>
                {SUBJECT_LIST.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            )}

            <input
              type="text"
              value={yearKeyword}
              onChange={(e) => setYearKeyword(e.target.value)}
              placeholder="筛选年份…"
              className="h-7 w-24 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-2 font-mono text-xs text-[#09090b] dark:text-[#e6edf3] placeholder:font-sans placeholder:text-[#a1a1aa] dark:placeholder:text-[#6e7681] focus:border-[#18181b] dark:focus:border-[#58a6ff] focus:outline-none"
            />

            <button
              type="button"
              onClick={handleExportBigTable}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#0d1117] px-2.5 text-xs font-medium text-[#3f3f46] dark:text-[#b1bac4] hover:border-[#18181b] dark:hover:border-[#58a6ff] transition-colors"
            >
              <Download className="h-3 w-3" />
              导出 CSV
            </button>
          </div>
        </div>

        {tableView === "matrix" ? (
          <div className="max-h-[540px] overflow-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 bg-[#fafafa] dark:bg-[#0d1117] text-[11px] font-medium text-[#71717a] dark:text-[#8b949e]">
                <tr className="border-b border-[#e4e4e7] dark:border-[#2a323f]">
                  <th className="py-2.5 pl-4 pr-2 w-16">年份</th>
                  <th className="py-2.5 px-2 text-right min-w-[110px]">五科合计</th>
                  {SUBJECT_LIST.map((s) => (
                    <th key={s.id} className="py-2.5 px-2 text-right min-w-[115px]">
                      {s.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f4f4f5] dark:divide-[#1f2630]">
                {/* Sticky summary row at top */}
                <tr className="bg-[#f4f4f5]/70 dark:bg-[#1c2330]/80 font-semibold">
                  <td className="py-2 pl-4 pr-2 font-mono text-[#09090b] dark:text-[#e6edf3]">
                    总计
                  </td>
                  <td className="py-2 px-2 text-right font-mono tabular-nums text-[#09090b] dark:text-[#79c0ff]">
                    <div>{formatNumber(matrixData.grandRecords)} 人次</div>
                    <div className="text-[10px] font-normal text-[#71717a] dark:text-[#8b949e]">
                      {formatNumber(matrixData.grandNotices)} 份公告
                    </div>
                  </td>
                  {SUBJECT_LIST.map((s) => (
                    <td
                      key={s.id}
                      className="py-2 px-2 text-right font-mono tabular-nums text-[#09090b] dark:text-[#e6edf3]"
                    >
                      <div>{formatNumber(matrixData.subjectTotals[s.id].records)}</div>
                      <div className="text-[10px] font-normal text-[#71717a] dark:text-[#8b949e]">
                        {formatNumber(matrixData.subjectTotals[s.id].notices)} 场/份
                      </div>
                    </td>
                  ))}
                </tr>

                {matrixData.rows.map((row) => (
                  <tr
                    key={row.year}
                    className="hover:bg-[#fafafa] dark:hover:bg-[#1c2330]/60 transition-colors"
                  >
                    <td className="py-2 pl-4 pr-2 font-mono font-semibold text-[#09090b] dark:text-[#e6edf3] tabular-nums">
                      <button
                        type="button"
                        onClick={() => onJumpSubjectYear(null, row.year)}
                        className="hover:underline dark:hover:text-[#79c0ff]"
                      >
                        {row.year}
                      </button>
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums">
                      <button
                        type="button"
                        onClick={() => onJumpSubjectYear(null, row.year)}
                        className="w-full text-right hover:underline"
                      >
                        <div className="font-semibold text-[#09090b] dark:text-[#e6edf3]">
                          {formatNumber(row.totalRecords)}
                        </div>
                        <div className="text-[10px] text-[#71717a] dark:text-[#8b949e]">
                          {row.totalNotices} 份
                        </div>
                      </button>
                    </td>
                    {SUBJECT_LIST.map((s) => {
                      const cell = row.bySubject[s.id];
                      return (
                        <td key={s.id} className="py-2 px-2 text-right font-mono tabular-nums">
                          {cell ? (
                            <button
                              type="button"
                              onClick={() => onJumpSubjectYear(s.id, row.year)}
                              title={`点击查看 ${row.year} 年${s.label}获奖记录`}
                              className="w-full rounded px-1.5 py-0.5 text-right hover:bg-[#f4f4f5] dark:hover:bg-[#212833] transition-colors"
                            >
                              <div className="font-medium text-[#09090b] dark:text-[#e6edf3]">
                                {formatNumber(cell.records)}
                              </div>
                              <div className="text-[10px] text-[#71717a] dark:text-[#8b949e]">
                                {cell.notices} 份
                                {cell.award1 !== null ? ` · 一等 ${formatNumber(cell.award1)}` : ""}
                              </div>
                            </button>
                          ) : (
                            <span className="text-[#d4d4d8] dark:text-[#30363d]">—</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="max-h-[540px] overflow-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 bg-[#fafafa] dark:bg-[#0d1117] text-[11px] font-medium text-[#71717a] dark:text-[#8b949e]">
                <tr className="border-b border-[#e4e4e7] dark:border-[#2a323f]">
                  <th className="py-2.5 pl-4 pr-2 w-16">年份</th>
                  <th className="py-2.5 px-2 w-20">学科</th>
                  <th className="py-2.5 px-2 w-24 text-right">比赛/公告</th>
                  <th className="py-2.5 px-2 min-w-[180px]">涵盖赛事系列</th>
                  <th className="py-2.5 px-2 w-24 text-right">总人次</th>
                  <th className="py-2.5 px-2 w-20 text-right">一等/金</th>
                  <th className="py-2.5 px-2 w-20 text-right">二等/银</th>
                  <th className="py-2.5 px-2 w-20 text-right">三等/铜</th>
                  <th className="py-2.5 pl-2 pr-4 w-24 text-right">涉及学校</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f4f4f5] dark:divide-[#1f2630]">
                {filteredDetailRows.map((r) => (
                  <tr
                    key={`${r.year}-${r.subject}`}
                    onClick={() => onJumpSubjectYear(r.subject, r.year)}
                    className="cursor-pointer hover:bg-[#fafafa] dark:hover:bg-[#1c2330] transition-colors"
                  >
                    <td className="py-2 pl-4 pr-2 font-mono font-semibold text-[#09090b] dark:text-[#e6edf3] tabular-nums">
                      {r.year}
                    </td>
                    <td className="py-2 px-2">
                      <SubjectTag subject={r.subject} />
                    </td>
                    <td className="py-2 px-2 text-right font-mono text-[#3f3f46] dark:text-[#b1bac4] tabular-nums">
                      {formatNumber(r.notices)}
                    </td>
                    <td className="py-2 px-2">
                      {r.series.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {r.series.slice(0, 5).map((ser) => (
                            <span
                              key={ser}
                              className="rounded bg-[#f4f4f5] dark:bg-[#212833] px-1.5 py-0.5 font-mono text-[10px] text-[#52525b] dark:text-[#b1bac4]"
                            >
                              {ser}
                            </span>
                          ))}
                          {r.series.length > 5 && (
                            <span className="font-mono text-[10px] text-[#71717a] dark:text-[#8b949e]">
                              +{r.series.length - 5}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-[11px] text-[#a1a1aa] dark:text-[#6e7681]">
                          {engineStatus.phase === "ready" ? "—" : "列存加载后显示"}
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-2 text-right font-mono font-semibold text-[#09090b] dark:text-[#e6edf3] tabular-nums">
                      {formatNumber(r.records)}
                    </td>
                    <td className="py-2 px-2 text-right font-mono text-[#3f3f46] dark:text-amber-300 tabular-nums">
                      {r.award1 !== null ? formatNumber(r.award1) : "—"}
                    </td>
                    <td className="py-2 px-2 text-right font-mono text-[#52525b] dark:text-[#b1bac4] tabular-nums">
                      {r.award2 !== null ? formatNumber(r.award2) : "—"}
                    </td>
                    <td className="py-2 px-2 text-right font-mono text-[#71717a] dark:text-[#8b949e] tabular-nums">
                      {r.award3 !== null ? formatNumber(r.award3) : "—"}
                    </td>
                    <td className="py-2 pl-2 pr-4 text-right font-mono text-[#52525b] dark:text-[#8b949e] tabular-nums">
                      {r.schools !== null ? formatNumber(r.schools) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Notice Issues Transparency */}
      {manifest.stats.issues.length > 0 && (
        <section className="overflow-hidden rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22]">
          <div className="flex items-center justify-between border-b border-[#e4e4e7] dark:border-[#2a323f] px-4 py-3">
            <h2 className="text-sm font-semibold text-[#09090b] dark:text-[#e6edf3]">
              待处理附件与采集缺口清单
            </h2>
            <span className="font-mono text-[11px] text-[#71717a] dark:text-[#8b949e]">
              {manifest.stats.issues.length} 项
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] text-[11px] text-[#71717a] dark:text-[#8b949e]">
                  <th className="py-2 pl-4 pr-2 w-14">年份</th>
                  <th className="py-2 px-2 w-16">学科</th>
                  <th className="py-2 px-2 w-24">类别</th>
                  <th className="py-2 px-2">所属公告</th>
                  <th className="py-2 pl-2 pr-4">具体原因</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f4f4f5] dark:divide-[#1f2630]">
                {manifest.stats.issues.map((item) => (
                  <tr key={item.id} className="hover:bg-[#fafafa] dark:hover:bg-[#1c2330]/50">
                    <td className="py-2 pl-4 pr-2 font-mono tabular-nums">{item.year ?? "—"}</td>
                    <td className="py-2 px-2">{SUBJECT_LABEL[item.subject] || item.subject}</td>
                    <td className="py-2 px-2">
                      <span className="rounded bg-[#f4f4f5] dark:bg-[#212833] px-1.5 py-0.5 text-[10px] text-[#3f3f46] dark:text-[#b1bac4]">
                        {ISSUE_CATEGORY_LABEL[item.category] || item.category}
                      </span>
                    </td>
                    <td className="py-2 px-2">
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 dark:text-[#79c0ff] hover:underline"
                      >
                        <span>{item.noticeTitle}</span>
                        <ExternalLink className="h-3 w-3 shrink-0 text-[#71717a] dark:text-[#8b949e]" />
                      </a>
                    </td>
                    <td className="py-2 pl-2 pr-4 text-[#71717a] dark:text-[#8b949e]">
                      {item.reason}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
