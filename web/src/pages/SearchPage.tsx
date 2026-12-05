import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  GitFork,
  Hash,
  List,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Terminal,
  Users,
  X,
} from "lucide-react";
import type {
  EngineStatus,
  ManifestData,
  NameMatchMode,
  RecordRow,
  SchoolTuple,
  SearchFilters,
  SortKey,
  SubjectId,
} from "../types/data";
import {
  AWARD_LEVEL_OPTIONS,
  PROVENANCE_LABEL,
  PUB_STATUS_LABEL,
  STAGE_LABEL,
  SUBJECT_LIST,
  downloadCsv,
  formatNumber,
} from "../lib/labels";
import {
  DEFAULT_FILTERS,
  buildSearchQueries,
  countAdvancedFilters,
  hasActiveFilters,
} from "../lib/queryBuilder";
import { clusterPersonRecords } from "../lib/entityGraph";
import { scorePersonCluster } from "../lib/scoring";
import type { GraphTarget } from "../components/EntityGraphModal";
import { duckEngine } from "../lib/duckdb";
import { AwardBadge, ProvenanceTag, PubStatusTag, SubjectTag } from "../components/AwardBadge";
import { SchoolCombobox } from "../components/SchoolCombobox";
import { MultiSelectPopover } from "../components/MultiSelectPopover";

interface Props {
  manifest: ManifestData | null;
  schools: SchoolTuple[];
  engineStatus: EngineStatus;
  filters: SearchFilters;
  onFiltersChange: (next: SearchFilters) => void;
  onOpenSql: (sql: string) => void;
  onSelectRecord: (record: RecordRow) => void;
  onOpenGraph: (target: GraphTarget) => void;
}

const NAME_MODES: { value: NameMatchMode; label: string }[] = [
  { value: "exact", label: "精确" },
  { value: "prefix", label: "前缀" },
  { value: "contains", label: "包含" },
];

const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: "year_desc", label: "年份从新到旧" },
  { value: "year_asc", label: "年份从旧到新" },
  { value: "rank_asc", label: "名次从前到后" },
  { value: "score_desc", label: "分数从高到低" },
  { value: "name_asc", label: "姓名排序" },
];

export function SearchPage({
  manifest,
  schools,
  engineStatus,
  filters,
  onFiltersChange,
  onOpenSql,
  onSelectRecord,
  onOpenGraph,
}: Props) {
  const [showAdvanced, setShowAdvanced] = useState(
    () => countAdvancedFilters(filters) > 0
  );
  const [viewMode, setViewMode] = useState<"table" | "timeline">("table");
  const [rows, setRows] = useState<RecordRow[]>([]);
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const querySeq = useRef(0);

  // Global keyboard shortcut: / or Cmd+K focuses name input
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        nameInputRef.current?.focus();
      } else if (!isInput && e.key === "/") {
        e.preventDefault();
        nameInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const update = useCallback(
    (patch: Partial<SearchFilters>, resetPage = true) => {
      onFiltersChange({
        ...filters,
        ...patch,
        page: resetPage ? 1 : (patch.page ?? filters.page),
      });
    },
    [filters, onFiltersChange]
  );

  const toggleSubject = (id: SubjectId) => {
    const exists = filters.subjects.includes(id);
    update({
      subjects: exists
        ? filters.subjects.filter((s) => s !== id)
        : [...filters.subjects, id],
    });
  };

  const { countSql, dataSql, readableSql } = useMemo(
    () => buildSearchQueries(filters),
    [filters]
  );

  // Execute query whenever filters change and engine is ready
  useEffect(() => {
    if (engineStatus.phase !== "ready") return;
    const seq = ++querySeq.current;
    const timer = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const t0 = performance.now();
        const [cntRes, dataRes] = await Promise.all([
          duckEngine.query(countSql),
          duckEngine.query(dataSql),
        ]);
        if (seq !== querySeq.current) return;
        const total = Number(cntRes.rows[0]?.total ?? 0);
        setTotalCount(total);
        setRows(dataRes.rows as unknown as RecordRow[]);
        setElapsedMs(Math.round(performance.now() - t0));
      } catch (err) {
        if (seq !== querySeq.current) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (seq === querySeq.current) setLoading(false);
      }
    }, 120);

    return () => clearTimeout(timer);
  }, [engineStatus.phase, countSql, dataSql]);

  const personGroups = useMemo(
    () => (viewMode === "timeline" ? clusterPersonRecords(rows) : []),
    [viewMode, rows]
  );

  const regionOptions = useMemo(
    () =>
      (manifest?.facets.regions || []).map(([v, c]) => ({
        value: v,
        label: v,
        count: c,
      })),
    [manifest]
  );

  const seriesOptions = useMemo(
    () =>
      (manifest?.facets.series || []).map(([v, c]) => ({
        value: v,
        label: v.toUpperCase(),
        count: c,
      })),
    [manifest]
  );

  const stageOptions = useMemo(
    () =>
      (manifest?.facets.stages || []).map(([v, c]) => ({
        value: v,
        label: STAGE_LABEL[v] || v,
        count: c,
      })),
    [manifest]
  );

  const provenanceOptions = useMemo(
    () =>
      (manifest?.facets.provenances || []).map(([v, c]) => ({
        value: v,
        label: PROVENANCE_LABEL[v] || v,
        count: c,
      })),
    [manifest]
  );

  const pubStatusOptions = useMemo(
    () =>
      (manifest?.facets.publicationStatuses || []).map(([v, c]) => ({
        value: v,
        label: PUB_STATUS_LABEL[v] || v,
        count: c,
      })),
    [manifest]
  );

  const advCount = countAdvancedFilters(filters);
  const active = hasActiveFilters(filters);
  const totalPages = totalCount !== null ? Math.max(1, Math.ceil(totalCount / filters.pageSize)) : 1;

  const handleExportCsv = () => {
    if (rows.length === 0) return;
    const cols = [
      "year",
      "subject",
      "series",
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
      "provenance",
      "notice_url",
    ];
    downloadCsv(
      `olympiad-search-${new Date().toISOString().slice(0, 10)}.csv`,
      cols,
      rows as unknown as Record<string, unknown>[]
    );
  };

  return (
    <div className="space-y-4">
      {/* Compact Search & Filter Panel */}
      <section className="rounded-xl border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] p-4 space-y-3">
        {/* Tier 1: Primary person / school / code bar */}
        <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center">
          {/* Name input with mode selector */}
          <div className="relative flex-1 min-w-[220px]">
            <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-[#71717a]" />
            <input
              ref={nameInputRef}
              type="text"
              value={filters.name}
              onChange={(e) => update({ name: e.target.value })}
              placeholder="姓名查找…（按 / 或 ⌘K 聚焦）"
              className="h-10 w-full rounded-lg border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] pl-9 pr-32 text-sm text-[#09090b] dark:text-[#fafafa] placeholder:text-[#a1a1aa] focus:border-[#18181b] dark:focus:border-[#fafafa] focus:outline-none transition-colors"
            />
            <div className="absolute right-1.5 top-1.5 flex items-center gap-0.5 rounded-md bg-[#f4f4f5] dark:bg-[#18181b] p-0.5">
              {NAME_MODES.map((m) => (
                <button
                  key={m.value}
                  type="button"
                  onClick={() => update({ nameMode: m.value })}
                  className={`rounded px-1.5 py-1 text-[10px] font-medium transition-colors ${
                    filters.nameMode === m.value
                      ? "bg-[#18181b] text-white dark:bg-[#fafafa] dark:text-[#09090b]"
                      : "text-[#71717a] hover:text-[#09090b] dark:hover:text-[#fafafa]"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {/* School combobox */}
          <SchoolCombobox
            value={filters.school}
            exact={filters.schoolExact}
            schools={schools}
            onChange={(school, schoolExact) => update({ school, schoolExact, schools: [] })}
          />

          {/* Participant code */}
          <div className="relative w-full lg:w-48">
            <Hash className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-[#71717a]" />
            <input
              type="text"
              value={filters.participantCode}
              onChange={(e) => update({ participantCode: e.target.value })}
              placeholder="准考证号 / 编号"
              className="h-10 w-full rounded-lg border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] pl-9 pr-7 font-mono text-xs text-[#09090b] dark:text-[#fafafa] placeholder:font-sans placeholder:text-sm placeholder:text-[#a1a1aa] focus:border-[#18181b] dark:focus:border-[#fafafa] focus:outline-none transition-colors"
            />
            {filters.participantCode && (
              <button
                type="button"
                onClick={() => update({ participantCode: "" })}
                className="absolute right-2 top-2.5 rounded p-0.5 text-[#71717a] hover:text-[#09090b] dark:hover:text-[#fafafa]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Merged multi-school chips from Entity Relation Graph */}
        {filters.schools.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#09090b] px-3 py-2 text-xs">
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#71717a]">
              <GitFork className="h-3 w-3" />
              合并检索学校：
            </span>
            {filters.schools.map((sc) => (
              <span
                key={sc}
                className="inline-flex items-center gap-1 rounded bg-[#18181b] dark:bg-[#fafafa] px-2 py-0.5 text-[11px] font-medium text-[#fafafa] dark:text-[#09090b]"
              >
                {sc}
                <button
                  type="button"
                  onClick={() =>
                    update({ schools: filters.schools.filter((x) => x !== sc) })
                  }
                  className="opacity-70 hover:opacity-100"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
            <button
              type="button"
              onClick={() => update({ schools: [] })}
              className="ml-auto text-[11px] text-[#71717a] hover:text-[#09090b] dark:hover:text-[#fafafa]"
            >
              清空合并
            </button>
          </div>
        )}

        {/* Tier 2: Quick Filter Strip */}
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          {/* Subject Pills */}
          <div className="inline-flex items-center rounded-md border border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#09090b] p-0.5">
            {SUBJECT_LIST.map((s) => {
              const selected = filters.subjects.includes(s.id);
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => toggleSubject(s.id)}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                    selected
                      ? "bg-[#18181b] text-[#fafafa] dark:bg-[#fafafa] dark:text-[#09090b]"
                      : "text-[#52525b] dark:text-[#a1a1aa] hover:text-[#09090b] dark:hover:text-[#fafafa]"
                  }`}
                >
                  {s.label}
                </button>
              );
            })}
          </div>

          {/* Year Range */}
          <div className="inline-flex h-8 items-center gap-1 rounded-md border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] px-2 text-xs">
            <span className="text-[#71717a]">年份</span>
            <input
              type="number"
              min={1956}
              max={2027}
              value={filters.yearMin}
              onChange={(e) => update({ yearMin: e.target.value })}
              placeholder="1956"
              className="w-12 bg-transparent text-center font-mono text-xs text-[#09090b] dark:text-[#fafafa] placeholder:text-[#a1a1aa] focus:outline-none tabular-nums"
            />
            <span className="text-[#a1a1aa]">–</span>
            <input
              type="number"
              min={1956}
              max={2027}
              value={filters.yearMax}
              onChange={(e) => update({ yearMax: e.target.value })}
              placeholder="2027"
              className="w-12 bg-transparent text-center font-mono text-xs text-[#09090b] dark:text-[#fafafa] placeholder:text-[#a1a1aa] focus:outline-none tabular-nums"
            />
            <button
              type="button"
              onClick={() => update({ yearMin: "2024", yearMax: "2027" })}
              className="ml-0.5 rounded bg-[#f4f4f5] dark:bg-[#27272a] px-1.5 py-0.5 text-[10px] text-[#52525b] dark:text-[#a1a1aa] hover:text-[#09090b] dark:hover:text-[#fafafa]"
            >
              近3年
            </button>
            <button
              type="button"
              onClick={() => update({ yearMin: "2022", yearMax: "2027" })}
              className="rounded bg-[#f4f4f5] dark:bg-[#27272a] px-1.5 py-0.5 text-[10px] text-[#52525b] dark:text-[#a1a1aa] hover:text-[#09090b] dark:hover:text-[#fafafa]"
            >
              近5年
            </button>
          </div>

          <MultiSelectPopover
            label="地区"
            options={regionOptions}
            selected={filters.regions}
            onChange={(regions) => update({ regions })}
          />

          <MultiSelectPopover
            label="奖级"
            options={AWARD_LEVEL_OPTIONS}
            selected={filters.awardLevels}
            onChange={(awardLevels) => update({ awardLevels })}
            searchable={false}
          />

          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className={`inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors ${
              showAdvanced || advCount > 0
                ? "border-[#18181b] dark:border-[#fafafa] text-[#09090b] dark:text-[#fafafa] bg-[#f4f4f5] dark:bg-[#18181b]"
                : "border-[#e4e4e7] dark:border-[#27272a] text-[#52525b] dark:text-[#a1a1aa] hover:border-[#a1a1aa] dark:hover:border-[#52525b]"
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>高级筛选</span>
            {advCount > 0 && (
              <span className="rounded bg-[#18181b] dark:bg-[#fafafa] px-1 font-mono text-[10px] text-white dark:text-[#09090b]">
                {advCount}
              </span>
            )}
          </button>

          {active && (
            <button
              type="button"
              onClick={() => onFiltersChange(DEFAULT_FILTERS)}
              className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs text-[#71717a] hover:bg-[#f4f4f5] dark:hover:bg-[#18181b] hover:text-[#09090b] dark:hover:text-[#fafafa]"
            >
              <RotateCcw className="h-3 w-3" />
              <span>重置</span>
            </button>
          )}
        </div>

        {/* Tier 3: Expandable Rich Advanced Selectors */}
        {showAdvanced && (
          <div className="border-t border-[#e4e4e7] dark:border-[#27272a] pt-3 space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <MultiSelectPopover
                label="赛事系列"
                options={seriesOptions}
                selected={filters.series}
                onChange={(series) => update({ series })}
              />
              <MultiSelectPopover
                label="赛事阶段"
                options={stageOptions}
                selected={filters.stages}
                onChange={(stages) => update({ stages })}
                searchable={false}
              />
              <MultiSelectPopover
                label="公告状态"
                options={pubStatusOptions}
                selected={filters.publicationStatuses}
                onChange={(publicationStatuses) => update({ publicationStatuses })}
                searchable={false}
              />
              <MultiSelectPopover
                label="数据来源"
                options={provenanceOptions}
                selected={filters.provenances}
                onChange={(provenances) => update({ provenances })}
                searchable={false}
              />
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
              <input
                type="text"
                value={filters.resultKeyword}
                onChange={(e) => update({ resultKeyword: e.target.value })}
                placeholder="奖项关键词（如 集训队 / 金牌 / 省一）"
                className="h-8 rounded-md border border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#09090b] px-2.5 text-xs text-[#09090b] dark:text-[#fafafa] placeholder:text-[#a1a1aa] focus:border-[#18181b] dark:focus:border-[#fafafa] focus:outline-none"
              />
              <input
                type="text"
                value={filters.grade}
                onChange={(e) => update({ grade: e.target.value })}
                placeholder="年级（如 高二 / 高三 / 初三）"
                className="h-8 rounded-md border border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#09090b] px-2.5 text-xs text-[#09090b] dark:text-[#fafafa] placeholder:text-[#a1a1aa] focus:border-[#18181b] dark:focus:border-[#fafafa] focus:outline-none"
              />
              <div className="flex h-8 items-center gap-1 rounded-md border border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#09090b] px-2 text-xs">
                <span className="text-[#71717a] shrink-0">分数</span>
                <input
                  type="number"
                  value={filters.scoreMin}
                  onChange={(e) => update({ scoreMin: e.target.value })}
                  placeholder="最低"
                  className="w-full bg-transparent font-mono text-xs text-[#09090b] dark:text-[#fafafa] placeholder:text-[#a1a1aa] focus:outline-none"
                />
                <span className="text-[#a1a1aa]">–</span>
                <input
                  type="number"
                  value={filters.scoreMax}
                  onChange={(e) => update({ scoreMax: e.target.value })}
                  placeholder="最高"
                  className="w-full bg-transparent font-mono text-xs text-[#09090b] dark:text-[#fafafa] placeholder:text-[#a1a1aa] focus:outline-none"
                />
              </div>
              <div className="flex h-8 items-center gap-1.5 rounded-md border border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#09090b] px-2 text-xs">
                <span className="text-[#71717a] shrink-0">名次 ≤</span>
                <input
                  type="number"
                  min={1}
                  value={filters.rankMax}
                  onChange={(e) => update({ rankMax: e.target.value })}
                  placeholder="如 50"
                  className="w-full bg-transparent font-mono text-xs text-[#09090b] dark:text-[#fafafa] placeholder:text-[#a1a1aa] focus:outline-none"
                />
              </div>
              <select
                value={filters.sort}
                onChange={(e) => update({ sort: e.target.value as SortKey })}
                className="h-8 rounded-md border border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#09090b] px-2 text-xs text-[#09090b] dark:text-[#fafafa] focus:border-[#18181b] dark:focus:border-[#fafafa] focus:outline-none"
              >
                {SORT_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    排序：{o.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
      </section>

      {/* Toolbar above results */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-3 text-[#52525b] dark:text-[#a1a1aa]">
          {engineStatus.phase !== "ready" ? (
            <span className="font-mono">{engineStatus.message}</span>
          ) : loading ? (
            <span className="font-mono">查询中…</span>
          ) : (
            <span className="tabular-nums">
              命中{" "}
              <strong className="font-mono font-semibold text-[#09090b] dark:text-[#fafafa]">
                {formatNumber(totalCount)}
              </strong>{" "}
              条记录
              {elapsedMs !== null && (
                <span className="ml-2 font-mono text-[11px] text-[#71717a]">
                  ({elapsedMs} ms)
                </span>
              )}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {/* View mode segmented control */}
          <div className="inline-flex rounded-md border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] p-0.5">
            <button
              type="button"
              onClick={() => setViewMode("table")}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors ${
                viewMode === "table"
                  ? "bg-[#18181b] text-[#fafafa] dark:bg-[#fafafa] dark:text-[#09090b]"
                  : "text-[#52525b] dark:text-[#a1a1aa]"
              }`}
            >
              <List className="h-3.5 w-3.5" />
              <span>明细表</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode("timeline")}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors ${
                viewMode === "timeline"
                  ? "bg-[#18181b] text-[#fafafa] dark:bg-[#fafafa] dark:text-[#09090b]"
                  : "text-[#52525b] dark:text-[#a1a1aa]"
              }`}
            >
              <Users className="h-3.5 w-3.5" />
              <span>人物履历</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => onOpenSql(readableSql)}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] px-2.5 text-xs font-medium text-[#3f3f46] dark:text-[#d4d4d8] hover:border-[#18181b] dark:hover:border-[#fafafa] hover:text-[#09090b] dark:hover:text-[#fafafa] transition-colors"
          >
            <Terminal className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">在 SQL 中打开</span>
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={rows.length === 0}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] px-2.5 text-xs font-medium text-[#3f3f46] dark:text-[#d4d4d8] hover:border-[#18181b] dark:hover:border-[#fafafa] disabled:opacity-40 transition-colors"
          >
            <Download className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">导出 CSV</span>
          </button>
        </div>
      </div>

      {/* Error */}
      {error && (
        <div className="rounded-lg border border-[#d4d4d8] dark:border-[#3f3f46] bg-[#f4f4f5] dark:bg-[#18181b] px-4 py-3 font-mono text-xs text-[#09090b] dark:text-[#fafafa]">
          查询出错：{error}
        </div>
      )}

      {/* Results Area */}
      {engineStatus.phase !== "ready" ? (
        <div className="rounded-xl border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] p-12 text-center space-y-3">
          <div className="mx-auto h-1 w-48 overflow-hidden rounded-full bg-[#e4e4e7] dark:bg-[#27272a]">
            <div
              className="h-full bg-[#18181b] dark:bg-[#fafafa] transition-all duration-300"
              style={{
                width: `${Math.max(12, Math.round((engineStatus.loadedFiles / Math.max(1, engineStatus.totalFiles)) * 100))}%`,
              }}
            />
          </div>
          <p className="font-mono text-xs text-[#71717a]">{engineStatus.message}</p>
        </div>
      ) : viewMode === "timeline" ? (
        <div className="space-y-3">
          {personGroups.length === 0 && !loading ? (
            <div className="rounded-xl border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] py-16 text-center text-xs text-[#71717a]">
              未找到匹配记录，请尝试放宽筛选条件或切换姓名匹配模式。
            </div>
          ) : (
            personGroups.map((group) => {
              const score = scorePersonCluster(group);
              return (
              <div
                key={group.key}
                className="rounded-xl border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] overflow-hidden"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#f4f4f5] dark:border-[#18181b] bg-[#fafafa] dark:bg-[#09090b]/50 px-4 py-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-[#09090b] dark:text-[#fafafa]">
                      {group.name}
                    </span>
                    <span className="text-xs text-[#52525b] dark:text-[#a1a1aa]">
                      {group.region} · {group.schools.join(" → ")}
                    </span>
                    {group.mergeReason && (
                      <span
                        title={group.mergeReason}
                        className="rounded border border-[#d4d4d8] dark:border-[#3f3f46] bg-white dark:bg-[#111113] px-1.5 py-0.5 text-[10px] text-[#52525b] dark:text-[#a1a1aa]"
                      >
                        已高置信合并 ({group.segments.length} 校)
                      </span>
                    )}
                    <div className="flex items-center gap-1">
                      {group.subjects.map((s) => (
                        <SubjectTag key={s} subject={s} />
                      ))}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      title={
                        score.isActive
                          ? "现役选手（未退役，衰减系数 1.00）"
                          : `退役约 ${score.retiredYears} 年（默认 λ=0.80 衰减后积分）`
                      }
                      className="inline-flex items-center gap-1.5 rounded bg-[#f4f4f5] dark:bg-[#18181b] px-2 py-0.5 font-mono text-[11px] tabular-nums"
                    >
                      <span className="font-semibold text-[#09090b] dark:text-[#fafafa]">
                        衰减 {formatNumber(Math.round(score.decayedScore))}
                      </span>
                      <span className="text-[#a1a1aa]">/</span>
                      <span className="text-[#71717a]">
                        总 {formatNumber(Math.round(score.totalScore))}
                      </span>
                    </span>
                    <span className="font-mono text-[11px] text-[#71717a] tabular-nums">
                      {group.minYear === group.maxYear
                        ? group.minYear
                        : `${group.minYear}–${group.maxYear}`}{" "}
                      · {group.records.length} 条
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        onOpenGraph({
                          type: "person",
                          name: group.name,
                          focusSchool: group.school,
                          focusRegion: group.region,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] px-2 py-0.5 text-[11px] font-medium text-[#3f3f46] dark:text-[#d4d4d8] hover:border-[#18181b] dark:hover:border-[#fafafa]"
                    >
                      <GitFork className="h-3 w-3" />
                      关联图
                    </button>
                  </div>
                </div>
                <div className="divide-y divide-[#f4f4f5] dark:divide-[#18181b]">
                  {group.records.map((r) => (
                    <button
                      key={`${r.notice_id}-${r.row_number}`}
                      type="button"
                      onClick={() => onSelectRecord(r)}
                      className="flex w-full flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-left text-xs hover:bg-[#fafafa] dark:hover:bg-[#18181b]/70 transition-colors"
                    >
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="w-10 shrink-0 font-mono font-medium text-[#09090b] dark:text-[#fafafa] tabular-nums">
                          {r.year ?? "—"}
                        </span>
                        <AwardBadge level={r.award_level} text={r.result} />
                        {r.province_award && (
                          <span className="text-[11px] text-[#71717a]">{r.province_award}</span>
                        )}
                        <span className="truncate text-[#3f3f46] dark:text-[#d4d4d8]">
                          {r.notice_title}
                        </span>
                        <PubStatusTag status={r.publication_status} />
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {(r.score !== null || r.rank !== null) && (
                          <span className="font-mono text-[11px] text-[#71717a] tabular-nums">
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
              </div>
              );
            })
          )}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113]">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#09090b] text-[11px] font-medium text-[#71717a]">
                  <th className="py-2.5 pl-4 pr-2 w-14">年份</th>
                  <th className="py-2.5 px-2 w-16">学科</th>
                  <th className="py-2.5 px-2 min-w-[84px]">姓名</th>
                  <th className="py-2.5 px-2 w-20">地区</th>
                  <th className="py-2.5 px-2 min-w-[160px]">学校</th>
                  <th className="py-2.5 px-2 min-w-[110px]">奖项 / 结果</th>
                  <th className="py-2.5 px-2 w-24 text-right">分 / 名次</th>
                  <th className="py-2.5 pl-2 pr-4 min-w-[200px]">公告与来源</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f4f4f5] dark:divide-[#18181b]">
                {rows.length === 0 && !loading ? (
                  <tr>
                    <td colSpan={8} className="py-16 text-center text-[#71717a]">
                      未找到匹配记录，请尝试调整筛选条件。
                    </td>
                  </tr>
                ) : (
                  rows.map((r) => (
                    <tr
                      key={`${r.notice_id}-${r.row_number}`}
                      onClick={() => onSelectRecord(r)}
                      className="cursor-pointer hover:bg-[#fafafa] dark:hover:bg-[#18181b]/70 transition-colors"
                    >
                      <td className="py-2.5 pl-4 pr-2 font-mono font-medium text-[#09090b] dark:text-[#fafafa] tabular-nums">
                        {r.year ?? "—"}
                      </td>
                      <td className="py-2.5 px-2">
                        <SubjectTag subject={r.subject} />
                      </td>
                      <td className="py-2.5 px-2 font-medium text-[#09090b] dark:text-[#fafafa]">
                        <div>{r.name || "—"}</div>
                        {r.participant_code && (
                          <div className="font-mono text-[10px] text-[#71717a]">
                            {r.participant_code}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-2 text-[#52525b] dark:text-[#a1a1aa] whitespace-nowrap">
                        {r.region || "—"}
                      </td>
                      <td className="py-2.5 px-2 text-[#3f3f46] dark:text-[#d4d4d8]">
                        <div className="flex items-center gap-1">
                          <span className="max-w-[230px] truncate" title={r.school || ""}>
                            {r.school || "—"}
                          </span>
                          {r.school && (
                            <button
                              type="button"
                              title="查看学校实体关联图"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenGraph({
                                  type: "school",
                                  school: r.school!,
                                  region: r.region || undefined,
                                });
                              }}
                              className="shrink-0 rounded p-0.5 text-[#a1a1aa] hover:bg-[#e4e4e7] dark:hover:bg-[#27272a] hover:text-[#09090b] dark:hover:text-[#fafafa]"
                            >
                              <GitFork className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                        {r.grade && (
                          <span className="text-[10px] text-[#71717a]">{r.grade}</span>
                        )}
                      </td>
                      <td className="py-2.5 px-2">
                        <div className="flex flex-wrap items-center gap-1">
                          <AwardBadge level={r.award_level} text={r.result} />
                          {r.province_award && (
                            <span className="text-[10px] text-[#71717a]">
                              {r.province_award}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono text-[11px] text-[#52525b] dark:text-[#a1a1aa] tabular-nums whitespace-nowrap">
                        {r.score !== null && r.score !== undefined ? r.score : "—"}
                        {" / "}
                        {r.rank !== null && r.rank !== undefined ? `#${r.rank}` : "—"}
                      </td>
                      <td className="py-2.5 pl-2 pr-4">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="max-w-[260px] truncate text-[#52525b] dark:text-[#a1a1aa]"
                            title={r.notice_title}
                          >
                            {r.notice_title}
                          </span>
                          <PubStatusTag status={r.publication_status} />
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          {totalCount !== null && totalCount > filters.pageSize && (
            <div className="flex items-center justify-between border-t border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#09090b] px-4 py-2.5 text-xs">
              <span className="font-mono text-[#71717a] tabular-nums">
                第 {filters.page} / {formatNumber(totalPages)} 页（每页 {filters.pageSize} 条）
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={filters.page <= 1}
                  onClick={() => update({ page: filters.page - 1 }, false)}
                  className="inline-flex h-7 items-center gap-1 rounded border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] px-2 text-xs text-[#3f3f46] dark:text-[#d4d4d8] disabled:opacity-40 hover:border-[#18181b] dark:hover:border-[#fafafa]"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  上一页
                </button>
                <button
                  type="button"
                  disabled={filters.page >= totalPages}
                  onClick={() => update({ page: filters.page + 1 }, false)}
                  className="inline-flex h-7 items-center gap-1 rounded border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#111113] px-2 text-xs text-[#3f3f46] dark:text-[#d4d4d8] disabled:opacity-40 hover:border-[#18181b] dark:hover:border-[#fafafa]"
                >
                  下一页
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
