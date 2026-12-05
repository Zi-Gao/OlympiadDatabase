import { ExternalLink } from "lucide-react";
import type { ManifestData } from "../types/data";
import {
  ISSUE_CATEGORY_LABEL,
  PROVENANCE_LABEL,
  SUBJECT_LABEL,
  formatBytes,
  formatNumber,
} from "../lib/labels";

interface Props {
  manifest: ManifestData | null;
  onJumpRegion: (region: string) => void;
  onJumpSchool: (school: string) => void;
}

export function StatsPage({ manifest, onJumpRegion, onJumpSchool }: Props) {
  if (!manifest) {
    return (
      <div className="py-16 text-center font-mono text-xs text-[#71717a]">
        正在加载统计元数据…
      </div>
    );
  }

  const maxSubjectRecords = Math.max(...manifest.subjects.map((s) => s.records), 1);
  const maxProvinceTotal = Math.max(...manifest.stats.topProvinces.map((p) => p.total), 1);
  const totalProvenanceRows = manifest.facets.provenances.reduce((acc, [, c]) => acc + c, 0) || 1;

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
            label: "静态 Parquet 体积",
            value: formatBytes(manifest.totals.parquetBytes),
            sub: `版本 ${manifest.version} · ZSTD 列存`,
          },
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="rounded-xl border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] p-4"
          >
            <div className="text-[11px] font-medium text-[#71717a]">{kpi.label}</div>
            <div className="mt-1.5 font-mono text-2xl font-semibold tracking-tight text-[#09090b] dark:text-[#fafafa] tabular-nums">
              {kpi.value}
            </div>
            <div className="mt-1 font-mono text-[11px] text-[#71717a]">{kpi.sub}</div>
          </div>
        ))}
      </section>

      {/* Subjects + Provenance */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">五大学科收录规模</h2>
            <span className="font-mono text-[11px] text-[#71717a]">按记录数</span>
          </div>
          <div className="space-y-3">
            {manifest.subjects.map((s) => (
              <div key={s.id} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#09090b] dark:text-[#fafafa]">
                    {SUBJECT_LABEL[s.id] || s.id}
                    <span className="ml-2 font-mono text-[11px] text-[#71717a]">
                      {s.minYear}–{s.maxYear} · {s.notices} 份公告
                    </span>
                  </span>
                  <span className="font-mono font-medium tabular-nums">
                    {formatNumber(s.records)}
                    <span className="ml-1.5 text-[11px] text-[#71717a]">
                      ({formatBytes(s.bytes)})
                    </span>
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#f4f4f5] dark:bg-[#18181b]">
                  <div
                    className="h-full rounded-full bg-[#18181b] dark:bg-[#fafafa]"
                    style={{ width: `${Math.max(2, (s.records / maxSubjectRecords) * 100)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">数据来源透明度（Provenance）</h2>
            <span className="font-mono text-[11px] text-[#71717a]">按来源行数</span>
          </div>
          <div className="space-y-3">
            {manifest.facets.provenances.map(([prov, count]) => {
              const pct = ((count / totalProvenanceRows) * 100).toFixed(1);
              return (
                <div key={prov} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[#09090b] dark:text-[#fafafa]">
                      {PROVENANCE_LABEL[prov] || prov}
                      <span className="ml-2 font-mono text-[10px] text-[#71717a]">{prov}</span>
                    </span>
                    <span className="font-mono tabular-nums">
                      {formatNumber(count)}{" "}
                      <span className="text-[11px] text-[#71717a]">({pct}%)</span>
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#f4f4f5] dark:bg-[#18181b]">
                    <div
                      className="h-full rounded-full bg-[#52525b] dark:bg-[#a1a1aa]"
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
        <div className="overflow-hidden rounded-xl border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113]">
          <div className="flex items-center justify-between border-b border-[#e4e4e7] dark:border-[#27272a] px-4 py-3">
            <h2 className="text-sm font-semibold">各地区记录分布（点击检索）</h2>
            <span className="font-mono text-[11px] text-[#71717a]">Top 35</span>
          </div>
          <div className="max-h-[420px] overflow-y-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 bg-[#fafafa] dark:bg-[#09090b] text-[11px] text-[#71717a]">
                <tr className="border-b border-[#e4e4e7] dark:border-[#27272a]">
                  <th className="py-2 pl-4 pr-2">地区</th>
                  <th className="py-2 px-2 text-right">总记录</th>
                  <th className="py-2 px-2 text-right">一等/金</th>
                  <th className="py-2 pl-2 pr-4 w-28">占比</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f4f4f5] dark:divide-[#18181b]">
                {manifest.stats.topProvinces.map((p) => (
                  <tr
                    key={p.region}
                    onClick={() => onJumpRegion(p.region)}
                    className="cursor-pointer hover:bg-[#fafafa] dark:hover:bg-[#18181b]/70"
                  >
                    <td className="py-2 pl-4 pr-2 font-medium text-[#09090b] dark:text-[#fafafa]">
                      {p.region}
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums">
                      {formatNumber(p.total)}
                    </td>
                    <td className="py-2 px-2 text-right font-mono text-[#52525b] dark:text-[#a1a1aa] tabular-nums">
                      {formatNumber(p.award1)}
                    </td>
                    <td className="py-2 pl-2 pr-4">
                      <div className="h-1.5 w-full rounded-full bg-[#f4f4f5] dark:bg-[#18181b]">
                        <div
                          className="h-full rounded-full bg-[#18181b] dark:bg-[#fafafa]"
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

        <div className="overflow-hidden rounded-xl border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113]">
          <div className="flex items-center justify-between border-b border-[#e4e4e7] dark:border-[#27272a] px-4 py-3">
            <h2 className="text-sm font-semibold">历年累计记录最多学校（点击检索）</h2>
            <span className="font-mono text-[11px] text-[#71717a]">Top 50</span>
          </div>
          <div className="max-h-[420px] overflow-y-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 bg-[#fafafa] dark:bg-[#09090b] text-[11px] text-[#71717a]">
                <tr className="border-b border-[#e4e4e7] dark:border-[#27272a]">
                  <th className="py-2 pl-4 pr-2 w-10">#</th>
                  <th className="py-2 px-2">学校</th>
                  <th className="py-2 px-2 text-right">总记录</th>
                  <th className="py-2 pl-2 pr-4 text-right">一等/金</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f4f4f5] dark:divide-[#18181b]">
                {manifest.stats.topSchools.map((s, idx) => (
                  <tr
                    key={s.school}
                    onClick={() => onJumpSchool(s.school)}
                    className="cursor-pointer hover:bg-[#fafafa] dark:hover:bg-[#18181b]/70"
                  >
                    <td className="py-2 pl-4 pr-2 font-mono text-[#71717a] tabular-nums">
                      {idx + 1}
                    </td>
                    <td className="py-2 px-2">
                      <div className="font-medium text-[#09090b] dark:text-[#fafafa]">{s.school}</div>
                      <div className="text-[10px] text-[#71717a]">
                        {s.region} · 覆盖 {s.subjects} 学科
                      </div>
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums">
                      {formatNumber(s.total)}
                    </td>
                    <td className="py-2 pl-2 pr-4 text-right font-mono text-[#52525b] dark:text-[#a1a1aa] tabular-nums">
                      {formatNumber(s.award1)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Notice Issues Transparency */}
      {manifest.stats.issues.length > 0 && (
        <section className="overflow-hidden rounded-xl border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113]">
          <div className="flex items-center justify-between border-b border-[#e4e4e7] dark:border-[#27272a] px-4 py-3">
            <h2 className="text-sm font-semibold">待处理附件与采集缺口清单</h2>
            <span className="font-mono text-[11px] text-[#71717a]">
              {manifest.stats.issues.length} 项
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#09090b] text-[11px] text-[#71717a]">
                  <th className="py-2 pl-4 pr-2 w-14">年份</th>
                  <th className="py-2 px-2 w-16">学科</th>
                  <th className="py-2 px-2 w-24">类别</th>
                  <th className="py-2 px-2">所属公告</th>
                  <th className="py-2 pl-2 pr-4">具体原因</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f4f4f5] dark:divide-[#18181b]">
                {manifest.stats.issues.map((item) => (
                  <tr key={item.id}>
                    <td className="py-2 pl-4 pr-2 font-mono tabular-nums">{item.year ?? "—"}</td>
                    <td className="py-2 px-2">{SUBJECT_LABEL[item.subject] || item.subject}</td>
                    <td className="py-2 px-2">
                      <span className="rounded bg-[#f4f4f5] dark:bg-[#27272a] px-1.5 py-0.5 text-[10px]">
                        {ISSUE_CATEGORY_LABEL[item.category] || item.category}
                      </span>
                    </td>
                    <td className="py-2 px-2">
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 hover:underline"
                      >
                        <span>{item.noticeTitle}</span>
                        <ExternalLink className="h-3 w-3 shrink-0 text-[#71717a]" />
                      </a>
                    </td>
                    <td className="py-2 pl-2 pr-4 text-[#71717a]">{item.reason}</td>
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
