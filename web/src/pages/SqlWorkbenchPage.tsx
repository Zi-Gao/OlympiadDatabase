import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Download, Play, RotateCcw, Table2 } from "lucide-react";
import type { EngineStatus } from "../types/data";
import { sqlEngine, type SqlEngineStatus, type SqlQueryResult } from "../lib/sqlEngine";
import { downloadCsv, downloadJson, formatNumber } from "../lib/labels";
import { EngineLoadingPanel } from "../components/EngineLoadingPanel";

interface Props {
  engineStatus: EngineStatus;
  onRetryBoot?: () => void;
  initialSql: string;
  onSqlChange: (sql: string) => void;
}

const PRESET_QUERIES: { title: string; desc: string; sql: string }[] = [
  {
    title: "近 5 年各省五大学科一等/金牌榜",
    desc: "统计 2022–2026 各省份全国决赛一等/金牌人数",
    sql: `SELECT
  region AS 省份,
  COUNT(*) AS 总计,
  SUM(CASE WHEN subject = 'math' THEN 1 ELSE 0 END) AS 数学,
  SUM(CASE WHEN subject = 'physics' THEN 1 ELSE 0 END) AS 物理,
  SUM(CASE WHEN subject = 'chemistry' THEN 1 ELSE 0 END) AS 化学,
  SUM(CASE WHEN subject = 'biology' THEN 1 ELSE 0 END) AS 生物,
  SUM(CASE WHEN subject = 'informatics' THEN 1 ELSE 0 END) AS 信息
FROM record_provenance
WHERE year BETWEEN 2022 AND 2026
  AND stage IN ('national', 'national_final')
  AND award_level = 1
  AND publication_status = 'published'
  AND region IS NOT NULL
GROUP BY region
ORDER BY 总计 DESC
LIMIT 35;`,
  },
  {
    title: "各校历年国家集训队人数排行",
    desc: "按学校统计入选国家集训队（selection）总人次",
    sql: `SELECT
  school AS 学校,
  MAX(region) AS 地区,
  COUNT(*) AS 集训队人次,
  COUNT(DISTINCT subject) AS 覆盖学科,
  MIN(year) AS 最早年份,
  MAX(year) AS 最新年份
FROM record_provenance
WHERE stage = 'selection'
  AND school IS NOT NULL
GROUP BY school
ORDER BY 集训队人次 DESC
LIMIT 50;`,
  },
  {
    title: "中国队国际赛（IMO/IPhO/IChO/IBO/IOI）",
    desc: "查询近年五大国际奥赛中国选手个人成绩",
    sql: `SELECT
  year, subject, series, name, school, result, score, rank, notice_title
FROM record_provenance
WHERE stage = 'international'
  AND year >= 2020
ORDER BY year DESC, subject, rank ASC NULLS LAST
LIMIT 200;`,
  },
  {
    title: "按来源类别统计公告与记录数",
    desc: "查看原件、存档、转载核对与转载的占比",
    sql: `SELECT
  s.provenance AS 来源类别,
  COUNT(DISTINCT s.notice_id) AS 公告数,
  SUM(s.row_count) AS 记录数
FROM notice_sources AS s
GROUP BY s.provenance
ORDER BY 记录数 DESC;`,
  },
  {
    title: "2026 浙江物理 OCR 扫描件溯源抽查",
    desc: "README 示例：查询 OCR 提取的浙江物理记录及来源",
    sql: `SELECT
  r.name, r.school, r.result, n.url AS notice_url,
  f.url AS file_url, f.processing_note
FROM records AS r
JOIN notices AS n ON n.id = r.notice_id
JOIN source_files AS f ON f.id = r.source_file_id
WHERE n.subject = 'physics' AND n.year = 2026
  AND r.region = '浙江' AND f.processing_method = 'ocr'
ORDER BY r.row_number
LIMIT 50;`,
  },
];

const SCHEMA_TABLES: { name: string; desc: string; cols: string[] }[] = [
  {
    name: "record_provenance",
    desc: "推荐主视图（含赛事与溯源字段）",
    cols: [
      "year",
      "subject",
      "series",
      "stage",
      "name",
      "region",
      "school",
      "grade",
      "result",
      "award_level",
      "score",
      "rank",
      "province_award",
      "participant_code",
      "notice_title",
      "notice_url",
      "publication_status",
      "provenance",
      "reprint_url",
      "source_url",
      "processing_method",
      "processing_note",
    ],
  },
  {
    name: "records",
    desc: "逐条获奖结果",
    cols: [
      "notice_id",
      "row_number",
      "source_index",
      "source_file_id",
      "name",
      "region",
      "school",
      "grade",
      "result",
      "award_level",
      "score",
      "rank",
      "province_award",
      "participant_code",
    ],
  },
  {
    name: "notices",
    desc: "官方公告元数据",
    cols: [
      "id",
      "url",
      "title",
      "subject",
      "series",
      "year",
      "edition",
      "stage",
      "publisher",
      "region",
      "published_at",
      "publication_status",
      "status",
      "row_count",
    ],
  },
  {
    name: "notice_sources",
    desc: "公告与来源文件映射",
    cols: [
      "notice_id",
      "source_index",
      "source_file_id",
      "label",
      "row_count",
      "provenance",
      "reprint_url",
      "source_note",
    ],
  },
  {
    name: "source_files",
    desc: "原始附件与处理方式",
    cols: [
      "id",
      "url",
      "archive_member",
      "file_name",
      "file_type",
      "processing_method",
      "processing_note",
      "method_basis",
      "sha256",
    ],
  },
  {
    name: "persons",
    desc: "消歧后的选手实体表",
    cols: [
      "id",
      "uid",
      "uid_int",
      "name",
      "region",
      "primary_school_id",
      "cohort",
      "min_year",
      "max_year",
      "record_count",
    ],
  },
  {
    name: "schools",
    desc: "归一化的学校实体表",
    cols: [
      "id",
      "uid",
      "uid_int",
      "canonical_name",
      "norm_name",
      "region",
      "aliases_json",
      "record_count",
    ],
  },
  {
    name: "notice_issues",
    desc: "待处理附件问题",
    cols: ["id", "notice_id", "url", "archive_member", "category", "reason"],
  },
];

export function SqlWorkbenchPage({
  engineStatus,
  onRetryBoot,
  initialSql,
  onSqlChange,
}: Props) {
  const [sql, setSql] = useState(initialSql || PRESET_QUERIES[0].sql);
  const [result, setResult] = useState<SqlQueryResult | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openTable, setOpenTable] = useState<string>("record_provenance");
  const [sqlStatus, setSqlStatus] = useState<SqlEngineStatus>(sqlEngine.getStatus());
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => sqlEngine.subscribe(setSqlStatus), []);

  useEffect(() => {
    if (initialSql && initialSql !== sql) {
      setSql(initialSql);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSql]);

  const runSql = useCallback(
    async (overrideSql?: string) => {
      const target = (overrideSql ?? sql).trim();
      if (!target || engineStatus.phase !== "ready") return;
      setRunning(true);
      setError(null);
      try {
        const res = await sqlEngine.query(target);
        setResult(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        setResult(null);
      } finally {
        setRunning(false);
      }
    },
    [sql, engineStatus.phase]
  );

  // Lazy-boot SQLite-WASM & auto-run once when columnar data is ready
  useEffect(() => {
    if (engineStatus.phase === "ready" && !result && !error && !running) {
      runSql();
    }
  }, [engineStatus.phase, result, error, running, runSql]);

  const insertText = (text: string) => {
    const el = textareaRef.current;
    if (!el) {
      const next = sql + " " + text;
      setSql(next);
      onSqlChange(next);
      return;
    }
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const next = sql.slice(0, start) + text + sql.slice(end);
    setSql(next);
    onSqlChange(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + text.length, start + text.length);
    });
  };

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      {/* Left Sidebar: Templates & Schema */}
      <aside className="lg:col-span-3 space-y-4">
        <div className="rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] p-3">
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#71717a]">
            常用查询模板
          </div>
          <div className="space-y-1">
            {PRESET_QUERIES.map((p) => (
              <button
                key={p.title}
                type="button"
                onClick={() => {
                  setSql(p.sql);
                  onSqlChange(p.sql);
                  runSql(p.sql);
                }}
                className="w-full rounded-md px-2.5 py-2 text-left hover:bg-[#f4f4f5] dark:hover:bg-[#1c2330] transition-colors"
              >
                <div className="text-xs font-medium text-[#09090b] dark:text-[#e6edf3]">
                  {p.title}
                </div>
                <div className="mt-0.5 text-[11px] text-[#71717a]">{p.desc}</div>
              </button>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] p-3">
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#71717a]">
            表结构速查（点击插入）
          </div>
          <div className="space-y-1">
            {SCHEMA_TABLES.map((t) => {
              const isOpen = openTable === t.name;
              return (
                <div
                  key={t.name}
                  className="rounded-md border border-transparent hover:border-[#e4e4e7] dark:hover:border-[#27272a]"
                >
                  <button
                    type="button"
                    onClick={() => setOpenTable(isOpen ? "" : t.name)}
                    className="flex w-full items-center justify-between px-2 py-1.5 text-left"
                  >
                    <span className="flex items-center gap-1.5 font-mono text-xs font-medium text-[#09090b] dark:text-[#e6edf3]">
                      <Table2 className="h-3 w-3 text-[#71717a]" />
                      {t.name}
                    </span>
                    {isOpen ? (
                      <ChevronDown className="h-3.5 w-3.5 text-[#71717a]" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 text-[#71717a]" />
                    )}
                  </button>
                  {isOpen && (
                    <div className="px-2 pb-2 space-y-1.5">
                      <div className="text-[10px] text-[#71717a]">{t.desc}</div>
                      <div className="flex flex-wrap gap-1">
                        {t.cols.map((col) => (
                          <button
                            key={col}
                            type="button"
                            onClick={() => insertText(col)}
                            className="rounded bg-[#f4f4f5] dark:bg-[#1c2330] px-1.5 py-0.5 font-mono text-[10px] text-[#3f3f46] dark:text-[#b1bac4] hover:bg-[#18181b] hover:text-white dark:hover:bg-[#2f81f7] dark:hover:text-white transition-colors"
                          >
                            {col}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </aside>

      {/* Right Main Panel: Editor & Result Table */}
      <div className="lg:col-span-9 space-y-4">
        <div className="rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-3.5 py-2">
            <div className="flex items-center gap-2 text-xs">
              <span className="font-mono font-semibold text-[#09090b] dark:text-[#e6edf3]">
                SQLite SQL
              </span>
              <span className="text-[11px] text-[#71717a]">
                按需 SQLite-WASM (672 KiB) 本地内存只读执行 · ⌘Enter 运行
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setSql("");
                  onSqlChange("");
                }}
                className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-[#71717a] hover:bg-[#f4f4f5] dark:hover:bg-[#1c2330] hover:text-[#09090b] dark:hover:text-[#fafafa]"
              >
                <RotateCcw className="h-3 w-3" />
                清空
              </button>
              <button
                type="button"
                disabled={engineStatus.phase !== "ready" || running}
                onClick={() => runSql()}
                className="inline-flex h-7 items-center gap-1.5 rounded-md bg-[#18181b] dark:bg-[#2f81f7] px-3 text-xs font-medium text-[#fafafa] dark:text-white hover:opacity-90 disabled:opacity-40 transition-opacity"
              >
                <Play className="h-3 w-3 fill-current" />
                {running ? "执行中…" : "运行 SQL"}
              </button>
            </div>
          </div>

          <textarea
            ref={textareaRef}
            value={sql}
            onChange={(e) => {
              setSql(e.target.value);
              onSqlChange(e.target.value);
            }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                runSql();
              }
            }}
            rows={10}
            spellCheck={false}
            placeholder="输入标准 SQL（SQLite 语法），例如：SELECT * FROM record_provenance WHERE name = '张三' LIMIT 100;"
            className="w-full resize-y bg-white dark:bg-[#161b22] p-4 font-mono text-xs leading-relaxed text-[#09090b] dark:text-[#e6edf3] placeholder:text-[#a1a1aa] focus:outline-none"
          />
        </div>

        {engineStatus.phase !== "ready" && (
          <EngineLoadingPanel engineStatus={engineStatus} onRetry={onRetryBoot} />
        )}

        {engineStatus.phase === "ready" && sqlStatus.phase === "loading" && (
          <div className="rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] p-4 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-[#09090b] dark:text-[#e6edf3]">
                {sqlStatus.message}
              </span>
              <span className="font-mono text-[#71717a] tabular-nums">
                {sqlStatus.percent}%
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#f4f4f5] dark:bg-[#212833]">
              <div
                className="h-full bg-[#18181b] dark:bg-[#2f81f7] transition-all duration-200"
                style={{ width: `${Math.max(5, sqlStatus.percent)}%` }}
              />
            </div>
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-[#d4d4d8] dark:border-[#3f3f46] bg-[#f4f4f5] dark:bg-[#1c2330] p-4 font-mono text-xs text-[#09090b] dark:text-[#e6edf3] whitespace-pre-wrap">
            {error}
          </div>
        )}

        {result && (
          <div className="overflow-hidden rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-4 py-2 text-xs">
              <span className="font-mono text-[#52525b] dark:text-[#8b949e] tabular-nums">
                返回 <strong className="text-[#09090b] dark:text-[#e6edf3]">{formatNumber(result.rowCount)}</strong> 行 ·{" "}
                {result.columns.length} 列 · 耗时 {result.elapsedMs} ms
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    downloadCsv(
                      `olympiad-sql-${new Date().toISOString().slice(0, 10)}.csv`,
                      result.columns,
                      result.rows
                    )
                  }
                  className="inline-flex h-6 items-center gap-1 rounded border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] px-2 text-[11px] font-medium hover:border-[#18181b] dark:hover:border-[#58a6ff]"
                >
                  <Download className="h-3 w-3" />
                  CSV
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadJson(
                      `olympiad-sql-${new Date().toISOString().slice(0, 10)}.json`,
                      result.rows
                    )
                  }
                  className="inline-flex h-6 items-center gap-1 rounded border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] px-2 text-[11px] font-medium hover:border-[#18181b] dark:hover:border-[#58a6ff]"
                >
                  <Download className="h-3 w-3" />
                  JSON
                </button>
              </div>
            </div>

            <div className="max-h-[560px] overflow-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 bg-[#fafafa] dark:bg-[#0d1117]">
                  <tr className="border-b border-[#e4e4e7] dark:border-[#2a323f] font-mono text-[11px] font-medium text-[#71717a]">
                    <th className="py-2 pl-4 pr-2 w-10">#</th>
                    {result.columns.map((col) => (
                      <th key={col} className="py-2 px-2.5 whitespace-nowrap">
                        {col}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f4f4f5] dark:divide-[#1f2630]">
                  {result.rows.slice(0, 1000).map((row, idx) => (
                    <tr
                      key={idx}
                      className="hover:bg-[#fafafa] dark:hover:bg-[#1c2330]/60"
                    >
                      <td className="py-1.5 pl-4 pr-2 font-mono text-[11px] text-[#a1a1aa] tabular-nums">
                        {idx + 1}
                      </td>
                      {result.columns.map((col) => {
                        const val = row[col];
                        const isNum = typeof val === "number";
                        return (
                          <td
                            key={col}
                            className={`py-1.5 px-2.5 max-w-[320px] truncate ${
                              isNum ? "font-mono tabular-nums" : ""
                            } ${
                              val === null || val === undefined
                                ? "text-[#a1a1aa]"
                                : "text-[#09090b] dark:text-[#e6edf3]"
                            }`}
                            title={val === null || val === undefined ? "" : String(val)}
                          >
                            {val === null || val === undefined ? "NULL" : String(val)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
              {result.rowCount > 1000 && (
                <div className="border-t border-[#e4e4e7] dark:border-[#2a323f] px-4 py-2 text-center font-mono text-[11px] text-[#71717a]">
                  表格仅渲染前 1,000 行，导出 CSV / JSON 可获取全部 {formatNumber(result.rowCount)} 行。
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
