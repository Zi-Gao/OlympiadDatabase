import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Download, ExternalLink, Search } from "lucide-react";
import type { EngineStatus, NoticeItem, RecordRow } from "../types/data";
import {
  PROVENANCE_LABEL,
  PUB_STATUS_LABEL,
  STAGE_LABEL,
  SUBJECT_LIST,
  downloadCsv,
  formatNumber,
} from "../lib/labels";
import { duckEngine } from "../lib/duckdb";
import { AwardBadge, ProvenanceTag, PubStatusTag, SubjectTag } from "../components/AwardBadge";

interface Props {
  notices: NoticeItem[];
  engineStatus: EngineStatus;
  onSelectRecord: (record: RecordRow) => void;
}

export function NoticesPage({ notices, engineStatus, onSelectRecord }: Props) {
  const [keyword, setKeyword] = useState("");
  const [subject, setSubject] = useState<string>("");
  const [stage, setStage] = useState<string>("");
  const [selectedNotice, setSelectedNotice] = useState<NoticeItem | null>(null);
  const [roster, setRoster] = useState<RecordRow[]>([]);
  const [rosterQuery, setRosterQuery] = useState("");
  const [rosterLoading, setRosterLoading] = useState(false);

  const filteredNotices = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return notices.filter((n) => {
      if (subject && n.subject !== subject) return false;
      if (stage && n.stage !== stage) return false;
      if (q) {
        const hay = `${n.title} ${n.year ?? ""} ${n.series ?? ""} ${n.publisher ?? ""} ${n.region ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [notices, keyword, subject, stage]);

  useEffect(() => {
    if (!selectedNotice || engineStatus.phase !== "ready") return;
    let cancelled = false;
    setRosterLoading(true);
    duckEngine
      .query(
        `SELECT * FROM record_provenance WHERE notice_id = ${selectedNotice.id} ORDER BY row_number ASC LIMIT 2000;`
      )
      .then((res) => {
        if (!cancelled) setRoster(res.rows as unknown as RecordRow[]);
      })
      .finally(() => {
        if (!cancelled) setRosterLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedNotice, engineStatus.phase]);

  const filteredRoster = useMemo(() => {
    const q = rosterQuery.trim().toLowerCase();
    if (!q) return roster;
    return roster.filter((r) =>
      `${r.name ?? ""} ${r.school ?? ""} ${r.region ?? ""} ${r.result ?? ""} ${r.participant_code ?? ""}`
        .toLowerCase()
        .includes(q)
    );
  }, [roster, rosterQuery]);

  if (selectedNotice) {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              setSelectedNotice(null);
              setRoster([]);
              setRosterQuery("");
            }}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] px-2.5 py-1.5 text-xs font-medium text-[#3f3f46] dark:text-[#d4d4d8] hover:border-[#18181b] dark:hover:border-[#fafafa]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            返回公告列表
          </button>

          <div className="flex items-center gap-2">
            <a
              href={selectedNotice.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-md border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] px-2.5 py-1.5 text-xs font-medium text-[#09090b] dark:text-[#fafafa] hover:border-[#18181b] dark:hover:border-[#fafafa]"
            >
              <span>访问官方公告</span>
              <ExternalLink className="h-3 w-3 text-[#71717a]" />
            </a>
            <button
              type="button"
              disabled={filteredRoster.length === 0}
              onClick={() =>
                downloadCsv(
                  `notice-${selectedNotice.id}.csv`,
                  ["row_number", "name", "region", "school", "grade", "result", "award_level", "score", "rank", "participant_code"],
                  filteredRoster as unknown as Record<string, unknown>[]
                )
              }
              className="inline-flex items-center gap-1 rounded-md border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] px-2.5 py-1.5 text-xs font-medium text-[#3f3f46] dark:text-[#d4d4d8] disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" />
              导出 CSV
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] p-4 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <SubjectTag subject={selectedNotice.subject} />
            <span className="font-mono text-xs text-[#71717a]">{selectedNotice.year ?? "—"}</span>
            {selectedNotice.series && (
              <span className="font-mono text-xs text-[#71717a] uppercase">
                {selectedNotice.series}
              </span>
            )}
            <PubStatusTag status={selectedNotice.publicationStatus} />
            {selectedNotice.provenances.map((p) => (
              <ProvenanceTag key={p} provenance={p} />
            ))}
          </div>
          <h1 className="text-base font-semibold text-[#09090b] dark:text-[#fafafa]">
            {selectedNotice.title}
          </h1>
          <div className="flex flex-wrap gap-4 text-xs text-[#71717a]">
            <span>发布机构：{selectedNotice.publisher || "—"}</span>
            <span>记录数：{formatNumber(selectedNotice.rowCount)}</span>
            {selectedNotice.publishedAt && <span>发布日期：{selectedNotice.publishedAt}</span>}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="relative w-full max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-[#71717a]" />
            <input
              type="text"
              value={rosterQuery}
              onChange={(e) => setRosterQuery(e.target.value)}
              placeholder="在本公告名单中筛选姓名、学校、奖项…"
              className="h-8 w-full rounded-md border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] pl-8 pr-3 text-xs focus:border-[#18181b] dark:focus:border-[#fafafa] focus:outline-none"
            />
          </div>
          <span className="font-mono text-xs text-[#71717a] tabular-nums">
            显示 {formatNumber(filteredRoster.length)} 条
            {selectedNotice.rowCount > 2000 && "（本页预览前 2,000 条，完整名单请用检索页或 SQL）"}
          </span>
        </div>

        <div className="overflow-hidden rounded-xl border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113]">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#09090b] text-[11px] font-medium text-[#71717a]">
                  <th className="py-2.5 pl-4 pr-2 w-14">序号</th>
                  <th className="py-2.5 px-2">姓名</th>
                  <th className="py-2.5 px-2">地区</th>
                  <th className="py-2.5 px-2">学校</th>
                  <th className="py-2.5 px-2">年级</th>
                  <th className="py-2.5 px-2">奖项 / 结果</th>
                  <th className="py-2.5 pl-2 pr-4 text-right">分 / 名次</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f4f4f5] dark:divide-[#18181b]">
                {rosterLoading ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center font-mono text-[#71717a]">
                      正在加载名单…
                    </td>
                  </tr>
                ) : filteredRoster.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center font-mono text-[#71717a]">
                      {engineStatus.phase !== "ready"
                        ? `${engineStatus.message} (${engineStatus.overallPercent}%)`
                        : "暂无名单记录"}
                    </td>
                  </tr>
                ) : (
                  filteredRoster.map((r) => (
                    <tr
                      key={`${r.notice_id}-${r.row_number}`}
                      onClick={() => onSelectRecord(r)}
                      className="cursor-pointer hover:bg-[#fafafa] dark:hover:bg-[#18181b]/70"
                    >
                      <td className="py-2 pl-4 pr-2 font-mono text-[#71717a] tabular-nums">
                        {r.row_number}
                      </td>
                      <td className="py-2 px-2 font-medium text-[#09090b] dark:text-[#fafafa]">
                        {r.name || r.participant_code || "—"}
                      </td>
                      <td className="py-2 px-2 text-[#52525b] dark:text-[#a1a1aa]">
                        {r.region || "—"}
                      </td>
                      <td className="py-2 px-2 text-[#3f3f46] dark:text-[#d4d4d8]">
                        {r.school || "—"}
                      </td>
                      <td className="py-2 px-2 text-[#71717a]">{r.grade || "—"}</td>
                      <td className="py-2 px-2">
                        <AwardBadge level={r.award_level} text={r.result} />
                      </td>
                      <td className="py-2 pl-2 pr-4 text-right font-mono text-[#52525b] dark:text-[#a1a1aa] tabular-nums">
                        {r.score ?? "—"} / {r.rank !== null ? `#${r.rank}` : "—"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] p-3.5">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#71717a]" />
          <input
            type="text"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索公告标题、年份、赛事系列、发布机构…"
            className="h-9 w-full rounded-lg border border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#09090b] pl-9 pr-3 text-xs focus:border-[#18181b] dark:focus:border-[#fafafa] focus:outline-none"
          />
        </div>

        <div className="inline-flex rounded-md border border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#09090b] p-0.5">
          <button
            type="button"
            onClick={() => setSubject("")}
            className={`rounded px-2.5 py-1 text-xs font-medium ${
              subject === ""
                ? "bg-[#18181b] text-white dark:bg-[#fafafa] dark:text-[#09090b]"
                : "text-[#52525b] dark:text-[#a1a1aa]"
            }`}
          >
            全部
          </button>
          {SUBJECT_LIST.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setSubject(s.id)}
              className={`rounded px-2.5 py-1 text-xs font-medium ${
                subject === s.id
                  ? "bg-[#18181b] text-white dark:bg-[#fafafa] dark:text-[#09090b]"
                  : "text-[#52525b] dark:text-[#a1a1aa]"
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>

        <select
          value={stage}
          onChange={(e) => setStage(e.target.value)}
          className="h-9 rounded-md border border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#09090b] px-2.5 text-xs focus:outline-none"
        >
          <option value="">全部阶段</option>
          {Object.entries(STAGE_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>

        <span className="ml-auto font-mono text-xs text-[#71717a] tabular-nums">
          共 {formatNumber(filteredNotices.length)} 份公告
        </span>
      </div>

      <div className="overflow-hidden rounded-xl border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113]">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#09090b] text-[11px] font-medium text-[#71717a]">
                <th className="py-2.5 pl-4 pr-2 w-14">年份</th>
                <th className="py-2.5 px-2 w-16">学科</th>
                <th className="py-2.5 px-2 min-w-[280px]">公告标题</th>
                <th className="py-2.5 px-2 w-28">阶段</th>
                <th className="py-2.5 px-2 w-24 text-right">记录数</th>
                <th className="py-2.5 pl-2 pr-4 w-36">来源与状态</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#f4f4f5] dark:divide-[#18181b]">
              {filteredNotices.map((n) => (
                <tr
                  key={n.id}
                  onClick={() => setSelectedNotice(n)}
                  className="cursor-pointer hover:bg-[#fafafa] dark:hover:bg-[#18181b]/70 transition-colors"
                >
                  <td className="py-2.5 pl-4 pr-2 font-mono font-medium tabular-nums">
                    {n.year ?? "—"}
                  </td>
                  <td className="py-2.5 px-2">
                    <SubjectTag subject={n.subject} />
                  </td>
                  <td className="py-2.5 px-2">
                    <div className="font-medium text-[#09090b] dark:text-[#fafafa]">{n.title}</div>
                    <div className="mt-0.5 text-[11px] text-[#71717a]">
                      {[n.publisher, n.series?.toUpperCase(), n.publishedAt].filter(Boolean).join(" · ")}
                    </div>
                  </td>
                  <td className="py-2.5 px-2 text-[#52525b] dark:text-[#a1a1aa]">
                    {(n.stage && STAGE_LABEL[n.stage]) || n.stage || "—"}
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono font-medium tabular-nums">
                    {formatNumber(n.rowCount)}
                  </td>
                  <td className="py-2.5 pl-2 pr-4">
                    <div className="flex flex-wrap items-center gap-1">
                      {n.provenances.slice(0, 2).map((p) => (
                        <span
                          key={p}
                          className="rounded bg-[#f4f4f5] dark:bg-[#27272a] px-1.5 py-0.5 text-[10px] text-[#52525b] dark:text-[#a1a1aa]"
                        >
                          {PROVENANCE_LABEL[p] || p}
                        </span>
                      ))}
                      {n.publicationStatus && n.publicationStatus !== "published" && (
                        <span className="rounded border border-dashed border-[#a1a1aa] px-1 py-0.5 text-[10px] text-[#71717a]">
                          {PUB_STATUS_LABEL[n.publicationStatus] || n.publicationStatus}
                        </span>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
