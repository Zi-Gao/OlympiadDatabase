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
  EntityTarget,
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
import { clusterPersonRecords, getPersonLatestGrade } from "../lib/entityGraph";
import { scorePersonCluster } from "../lib/scoring";
import type { GraphTarget } from "../components/EntityGraphModal";
import { columnarEngine } from "../lib/columnarEngine";
import { AwardBadge, ProvenanceTag, PubStatusTag, SubjectTag } from "../components/AwardBadge";
import { EngineLoadingPanel } from "../components/EngineLoadingPanel";
import { SchoolCombobox } from "../components/SchoolCombobox";
import { MultiSelectPopover } from "../components/MultiSelectPopover";

interface Props {
  manifest: ManifestData | null;
  schools: SchoolTuple[];
  engineStatus: EngineStatus;
  onRetryBoot?: () => void;
  filters: SearchFilters;
  onFiltersChange: (next: SearchFilters) => void;
  onOpenSql: (sql: string) => void;
  onSelectRecord: (record: RecordRow) => void;
  onOpenGraph: (target: GraphTarget) => void;
  onOpenEntity: (target: EntityTarget) => void;
}

const NAME_MODES: { value: NameMatchMode; label: string; hint: string }[] = [
  { value: "smart", label: "全能", hint: "姓名 / 拼音 / 首字母万能混搭…（如：张小明、zxm、张xm，按 / 或 ⌘K 聚焦）" },
  { value: "exact", label: "精确", hint: "姓名精确查找…（按 / 或 ⌘K 聚焦）" },
  { value: "fuzzy", label: "模糊", hint: "智能模糊查找…（支持同音字、跳字、错别字）" },
];

const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: "points_desc", label: "积分从高到低" },
  { value: "year_desc", label: "年份从新到旧" },
  { value: "year_asc", label: "年份从旧到新" },
  { value: "rank_asc", label: "名次从前到后" },
  { value: "score_desc", label: "考分从高到低" },
  { value: "name_asc", label: "姓名排序" },
];

const PEOPLE_PER_PAGE = 25;
const DEFAULT_VISIBLE_RECORDS = 5;

export function SearchPage({
  manifest,
  schools,
  engineStatus,
  onRetryBoot,
  filters,
  onFiltersChange,
  onOpenSql,
  onSelectRecord,
  onOpenGraph,
  onOpenEntity,
}: Props) {
  const [showAdvanced, setShowAdvanced] = useState(
    () => countAdvancedFilters(filters) > 0
  );
  const [viewMode, setViewMode] = useState<"timeline" | "table">("timeline");
  const [rows, setRows] = useState<RecordRow[]>([]);
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const [personTotal, setPersonTotal] = useState<number | null>(null);
  const [expandedPeople, setExpandedPeople] = useState<Set<string>>(() => new Set());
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

  const { readableSql } = useMemo(() => buildSearchQueries(filters), [filters]);

  // Execute query whenever filters or viewMode change and engine is ready
  useEffect(() => {
    if (engineStatus.phase !== "ready") return;
    const seq = ++querySeq.current;
    const timer = setTimeout(() => {
      setLoading(true);
      setError(null);
      try {
        const res =
          viewMode === "timeline"
            ? columnarEngine.searchPeople(filters, PEOPLE_PER_PAGE)
            : columnarEngine.search(filters);
        if (seq !== querySeq.current) return;
        setTotalCount(res.total);
        setPersonTotal(res.personTotal);
        setRows(res.rows);
        setExpandedPeople(new Set());
        setElapsedMs(res.elapsedMs);
      } catch (err) {
        if (seq !== querySeq.current) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (seq === querySeq.current) setLoading(false);
      }
    }, 60);

    return () => clearTimeout(timer);
  }, [engineStatus.phase, filters, viewMode]);

  const personGroups = useMemo(() => {
    if (viewMode !== "timeline") return [];
    const groups = clusterPersonRecords(rows);
    if (filters.sort === "points_desc") {
      return [...groups].sort((a, b) => {
        const sa = scorePersonCluster(a);
        const sb = scorePersonCluster(b);
        if (sb.totalScore !== sa.totalScore) return sb.totalScore - sa.totalScore;
        if (sb.decayedScore !== sa.decayedScore) return sb.decayedScore - sa.decayedScore;
        return (b.maxYear ?? 0) - (a.maxYear ?? 0);
      });
    }
    return groups;
  }, [viewMode, rows, filters.sort]);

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
  const effectiveTotal = viewMode === "timeline" ? personTotal : totalCount;
  const effectivePageSize = viewMode === "timeline" ? PEOPLE_PER_PAGE : filters.pageSize;
  const totalPages =
    effectiveTotal !== null ? Math.max(1, Math.ceil(effectiveTotal / effectivePageSize)) : 1;

  const switchViewMode = (next: "timeline" | "table") => {
    if (next === viewMode) return;
    setViewMode(next);
    if (filters.page > 1) {
      update({ page: 1 }, false);
    }
  };

  const toggleExpandPerson = (key: string) => {
    setExpandedPeople((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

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
      <section className="rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] p-4 space-y-3">
        {/* Tier 1: Primary person / school / code bar */}
        <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center">
          {/* Name input with mode selector */}
          <div className="flex flex-1 min-w-[260px] flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-0 sm:rounded-lg sm:border sm:border-[#e4e4e7] sm:dark:border-[#2a323f] sm:bg-white sm:dark:bg-[#161b22] sm:focus-within:border-[#18181b] sm:dark:focus-within:border-[#58a6ff] transition-colors">
            <div className="relative flex-1 min-w-[160px]">
              <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-[#71717a]" />
              <input
                ref={nameInputRef}
                type="text"
                value={filters.name}
                onChange={(e) => update({ name: e.target.value })}
                placeholder={
                  NAME_MODES.find((m) => m.value === filters.nameMode)?.hint ||
                  "姓名查找…（按 / 或 ⌘K 聚焦）"
                }
                className="h-10 w-full rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] sm:border-0 bg-white dark:bg-[#161b22] sm:bg-transparent pl-9 pr-7 text-sm text-[#09090b] dark:text-[#e6edf3] placeholder:text-[#a1a1aa] focus:border-[#18181b] dark:focus:border-[#58a6ff] sm:focus:border-0 focus:outline-none transition-colors"
              />
              {filters.name && (
                <button
                  type="button"
                  onClick={() => update({ name: "" })}
                  className="absolute right-1.5 top-2.5 rounded p-0.5 text-[#71717a] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-0.5 rounded-md bg-[#f4f4f5] dark:bg-[#1c2330] p-0.5 sm:mr-1.5">
              {NAME_MODES.map((m) => (
                <button
                  key={m.value}
                  type="button"
                  title={m.hint}
                  onClick={() => update({ nameMode: m.value })}
                  className={`rounded px-1.5 py-1 text-[10px] font-medium whitespace-nowrap transition-colors ${
                    filters.nameMode === m.value
                      ? "bg-[#18181b] text-white dark:bg-[#2f81f7]/20 dark:text-[#79c0ff]"
                      : "text-[#71717a] dark:text-[#8b949e] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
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
              className="h-10 w-full rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] pl-9 pr-7 font-mono text-xs text-[#09090b] dark:text-[#e6edf3] placeholder:font-sans placeholder:text-sm placeholder:text-[#a1a1aa] focus:border-[#18181b] dark:focus:border-[#58a6ff] focus:outline-none transition-colors"
            />
            {filters.participantCode && (
              <button
                type="button"
                onClick={() => update({ participantCode: "" })}
                className="absolute right-2 top-2.5 rounded p-0.5 text-[#71717a] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Merged multi-school chips from Entity Relation Graph */}
        {filters.schools.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-3 py-2 text-xs">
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
              className="ml-auto text-[11px] text-[#71717a] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
            >
              清空合并
            </button>
          </div>
        )}

        {/* Tier 2: Quick Filter Strip */}
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          {/* Subject Pills */}
          <div className="inline-flex items-center rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] p-0.5">
            {SUBJECT_LIST.map((s) => {
              const selected = filters.subjects.includes(s.id);
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => toggleSubject(s.id)}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                    selected
                      ? "bg-[#18181b] text-[#fafafa] dark:bg-[#2f81f7]/20 dark:text-[#79c0ff]"
                      : "text-[#52525b] dark:text-[#8b949e] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
                  }`}
                >
                  {s.label}
                </button>
              );
            })}
          </div>

          {/* Year Range */}
          <div className="inline-flex h-8 items-center gap-1 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] px-2 text-xs">
            <span className="text-[#71717a]">年份</span>
            <input
              type="number"
              min={1956}
              max={2027}
              value={filters.yearMin}
              onChange={(e) => update({ yearMin: e.target.value })}
              placeholder="1956"
              className="w-12 bg-transparent text-center font-mono text-xs text-[#09090b] dark:text-[#e6edf3] placeholder:text-[#a1a1aa] focus:outline-none tabular-nums"
            />
            <span className="text-[#a1a1aa]">–</span>
            <input
              type="number"
              min={1956}
              max={2027}
              value={filters.yearMax}
              onChange={(e) => update({ yearMax: e.target.value })}
              placeholder="2027"
              className="w-12 bg-transparent text-center font-mono text-xs text-[#09090b] dark:text-[#e6edf3] placeholder:text-[#a1a1aa] focus:outline-none tabular-nums"
            />
            <button
              type="button"
              onClick={() => update({ yearMin: "2024", yearMax: "2027" })}
              className="ml-0.5 rounded bg-[#f4f4f5] dark:bg-[#212833] px-1.5 py-0.5 text-[10px] text-[#52525b] dark:text-[#8b949e] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
            >
              近3年
            </button>
            <button
              type="button"
              onClick={() => update({ yearMin: "2022", yearMax: "2027" })}
              className="rounded bg-[#f4f4f5] dark:bg-[#212833] px-1.5 py-0.5 text-[10px] text-[#52525b] dark:text-[#8b949e] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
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
                ? "border-[#18181b] dark:border-[#58a6ff] text-[#09090b] dark:text-[#e6edf3] bg-[#f4f4f5] dark:bg-[#1c2330]"
                : "border-[#e4e4e7] dark:border-[#2a323f] text-[#52525b] dark:text-[#8b949e] hover:border-[#a1a1aa] dark:hover:border-[#52525b]"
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
              className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs text-[#71717a] hover:bg-[#f4f4f5] dark:hover:bg-[#1c2330] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
            >
              <RotateCcw className="h-3 w-3" />
              <span>重置</span>
            </button>
          )}
        </div>

        {/* Tier 3: Expandable Rich Advanced Selectors */}
        {showAdvanced && (
          <div className="border-t border-[#e4e4e7] dark:border-[#2a323f] pt-3 space-y-2.5">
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
                className="h-8 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-2.5 text-xs text-[#09090b] dark:text-[#e6edf3] placeholder:text-[#a1a1aa] focus:border-[#18181b] dark:focus:border-[#58a6ff] focus:outline-none"
              />
              <input
                type="text"
                value={filters.grade}
                onChange={(e) => update({ grade: e.target.value })}
                placeholder="年级（如 高二 / 高三 / 初三）"
                className="h-8 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-2.5 text-xs text-[#09090b] dark:text-[#e6edf3] placeholder:text-[#a1a1aa] focus:border-[#18181b] dark:focus:border-[#58a6ff] focus:outline-none"
              />
              <div className="flex h-8 items-center gap-1 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-2 text-xs">
                <span className="text-[#71717a] shrink-0">分数</span>
                <input
                  type="number"
                  value={filters.scoreMin}
                  onChange={(e) => update({ scoreMin: e.target.value })}
                  placeholder="最低"
                  className="w-full bg-transparent font-mono text-xs text-[#09090b] dark:text-[#e6edf3] placeholder:text-[#a1a1aa] focus:outline-none"
                />
                <span className="text-[#a1a1aa]">–</span>
                <input
                  type="number"
                  value={filters.scoreMax}
                  onChange={(e) => update({ scoreMax: e.target.value })}
                  placeholder="最高"
                  className="w-full bg-transparent font-mono text-xs text-[#09090b] dark:text-[#e6edf3] placeholder:text-[#a1a1aa] focus:outline-none"
                />
              </div>
              <div className="flex h-8 items-center gap-1.5 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-2 text-xs">
                <span className="text-[#71717a] shrink-0">名次 ≤</span>
                <input
                  type="number"
                  min={1}
                  value={filters.rankMax}
                  onChange={(e) => update({ rankMax: e.target.value })}
                  placeholder="如 50"
                  className="w-full bg-transparent font-mono text-xs text-[#09090b] dark:text-[#e6edf3] placeholder:text-[#a1a1aa] focus:outline-none"
                />
              </div>
              <select
                value={filters.sort}
                onChange={(e) => update({ sort: e.target.value as SortKey })}
                className="h-8 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-2 text-xs text-[#09090b] dark:text-[#e6edf3] focus:border-[#18181b] dark:focus:border-[#58a6ff] focus:outline-none"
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
        <div className="flex items-center gap-3 text-[#52525b] dark:text-[#8b949e]">
          {engineStatus.phase !== "ready" ? (
            <span className="font-mono">{engineStatus.message}</span>
          ) : loading ? (
            <span className="font-mono">查询中…</span>
          ) : !active ? (
            <span className="tabular-nums">
              共收录{" "}
              <strong className="font-mono font-semibold text-[#09090b] dark:text-[#e6edf3]">
                {formatNumber(personTotal)}
              </strong>{" "}
              位选手 ·{" "}
              <span className="font-mono text-[#3f3f46] dark:text-[#b1bac4]">
                {formatNumber(totalCount)}
              </span>{" "}
              条记录
              {elapsedMs !== null && (
                <span className="ml-2 font-mono text-[11px] text-[#71717a]">
                  ({elapsedMs} ms)
                </span>
              )}
            </span>
          ) : viewMode === "timeline" ? (
            <span className="tabular-nums">
              找到{" "}
              <strong className="font-mono font-semibold text-[#09090b] dark:text-[#e6edf3]">
                {formatNumber(personTotal)}
              </strong>{" "}
              位选手
              <span className="ml-1.5 text-[11px] text-[#71717a]">
                （共 {formatNumber(totalCount)} 条记录）
              </span>
              {elapsedMs !== null && (
                <span className="ml-2 font-mono text-[11px] text-[#71717a]">
                  ({elapsedMs} ms)
                </span>
              )}
            </span>
          ) : (
            <span className="tabular-nums">
              找到{" "}
              <strong className="font-mono font-semibold text-[#09090b] dark:text-[#e6edf3]">
                {formatNumber(totalCount)}
              </strong>{" "}
              条记录
              <span className="ml-1.5 text-[11px] text-[#71717a]">
                （涉及 {formatNumber(personTotal)} 位选手）
              </span>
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
          <div className="inline-flex rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] p-0.5">
            <button
              type="button"
              onClick={() => switchViewMode("timeline")}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors ${
                viewMode === "timeline"
                  ? "bg-[#18181b] text-[#fafafa] dark:bg-[#2f81f7]/20 dark:text-[#79c0ff]"
                  : "text-[#52525b] dark:text-[#8b949e] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
              }`}
            >
              <Users className="h-3.5 w-3.5" />
              <span>人物履历</span>
            </button>
            <button
              type="button"
              onClick={() => switchViewMode("table")}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors ${
                viewMode === "table"
                  ? "bg-[#18181b] text-[#fafafa] dark:bg-[#2f81f7]/20 dark:text-[#79c0ff]"
                  : "text-[#52525b] dark:text-[#8b949e] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
              }`}
            >
              <List className="h-3.5 w-3.5" />
              <span>明细表</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => onOpenSql(readableSql)}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] px-2.5 text-xs font-medium text-[#3f3f46] dark:text-[#b1bac4] hover:border-[#18181b] dark:hover:border-[#58a6ff] hover:text-[#09090b] dark:hover:text-[#e6edf3] transition-colors"
          >
            <Terminal className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">在 SQL 中打开</span>
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={rows.length === 0}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] px-2.5 text-xs font-medium text-[#3f3f46] dark:text-[#b1bac4] hover:border-[#18181b] dark:hover:border-[#58a6ff] disabled:opacity-40 transition-colors"
          >
            <Download className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">导出 CSV</span>
          </button>
        </div>
      </div>

      {/* Error */}
      {error && (
        <div className="rounded-lg border border-[#d4d4d8] dark:border-[#3f3f46] bg-[#f4f4f5] dark:bg-[#1c2330] px-4 py-3 font-mono text-xs text-[#09090b] dark:text-[#e6edf3]">
          查询出错：{error}
        </div>
      )}

      {/* Results Area */}
      {engineStatus.phase !== "ready" ? (
        <EngineLoadingPanel engineStatus={engineStatus} onRetry={onRetryBoot} />
      ) : viewMode === "timeline" ? (
        <div className="space-y-3">
          {personGroups.length === 0 && !loading ? (
            <div className="rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] py-16 text-center text-xs text-[#71717a] dark:text-[#8b949e] space-y-2">
              <div>未找到匹配记录，请尝试放宽筛选条件或切换姓名匹配模式。</div>
              {filters.name.trim() && filters.nameMode !== "fuzzy" && (
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  {filters.nameMode === "exact" && (
                    <button
                      type="button"
                      onClick={() => update({ nameMode: "smart" })}
                      className="rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-2.5 py-1 text-[11px] font-medium text-[#09090b] dark:text-[#79c0ff] hover:border-[#18181b] dark:hover:border-[#58a6ff]"
                    >
                      用「全能」查找 “{filters.name.trim()}”
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => update({ nameMode: "fuzzy" })}
                    className="rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-2.5 py-1 text-[11px] font-medium text-[#09090b] dark:text-[#79c0ff] hover:border-[#18181b] dark:hover:border-[#58a6ff]"
                  >
                    用「模糊 / 同音字」查找 “{filters.name.trim()}”
                  </button>
                </div>
              )}
            </div>
          ) : (
            personGroups.map((group) => {
              const score = scorePersonCluster(group);
              const gradeInfo = getPersonLatestGrade(group, score.retireYear);
              return (
              <div
                key={group.key}
                className="rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] overflow-hidden"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#f4f4f5] dark:border-[#18181b] bg-[#fafafa] dark:bg-[#0d1117]/50 px-4 py-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        onOpenEntity({
                          type: "person",
                          personUid: group.personUid,
                          name: group.name,
                          focusSchool: group.school,
                          focusRegion: group.region,
                        })
                      }
                      className="text-sm font-semibold text-[#09090b] dark:text-[#79c0ff] hover:underline"
                    >
                      {group.name}
                    </button>
                    {gradeInfo && (
                      <span
                        title={gradeInfo.title}
                        className="rounded bg-[#f4f4f5] dark:bg-[#212833] px-1.5 py-0.5 text-[11px] font-medium text-[#52525b] dark:text-[#b1bac4]"
                      >
                        {gradeInfo.label}
                      </span>
                    )}
                    <span className="text-xs text-[#52525b] dark:text-[#8b949e]">
                      {group.region} ·{" "}
                      {group.schools.map((sc, sIdx) => (
                        <span key={`${sc}-${sIdx}`}>
                          {sIdx > 0 && " → "}
                          {sc !== "未注明学校" ? (
                            <button
                              type="button"
                              onClick={() => {
                                const matchedRec = group.records.find(
                                  (rec) => rec.school === sc && rec.school_uid
                                );
                                onOpenEntity({
                                  type: "school",
                                  schoolUid: matchedRec?.school_uid ?? undefined,
                                  school: sc,
                                  region: group.region !== "未知地区" ? group.region : undefined,
                                });
                              }}
                              className="hover:text-[#09090b] dark:hover:text-[#e6edf3] hover:underline"
                            >
                              {sc}
                            </button>
                          ) : (
                            sc
                          )}
                        </span>
                      ))}
                    </span>
                    {group.mergeReason && (
                      <span
                        title={group.mergeReason}
                        className="rounded border border-[#d4d4d8] dark:border-[#3f3f46] bg-white dark:bg-[#161b22] px-1.5 py-0.5 text-[10px] text-[#52525b] dark:text-[#8b949e]"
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
                      className="inline-flex items-center gap-1.5 rounded bg-[#f4f4f5] dark:bg-[#1c2330] px-2 py-0.5 font-mono text-[11px] tabular-nums"
                    >
                      <span className="font-semibold text-[#09090b] dark:text-[#e6edf3]">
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
                        onOpenEntity({
                          type: "person",
                          personUid: group.personUid,
                          name: group.name,
                          focusSchool: group.school,
                          focusRegion: group.region,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] px-2 py-0.5 text-[11px] font-medium text-[#3f3f46] dark:text-[#79c0ff] hover:border-[#18181b] dark:hover:border-[#58a6ff]"
                    >
                      人物主页
                    </button>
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
                      className="inline-flex items-center gap-1 rounded border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] px-2 py-0.5 text-[11px] font-medium text-[#3f3f46] dark:text-[#b1bac4] hover:border-[#18181b] dark:hover:border-[#58a6ff]"
                    >
                      <GitFork className="h-3 w-3" />
                      关联图
                    </button>
                  </div>
                </div>
                <div className="divide-y divide-[#f4f4f5] dark:divide-[#1f2630]">
                  {(expandedPeople.has(group.key)
                    ? group.records
                    : group.records.slice(0, DEFAULT_VISIBLE_RECORDS)
                  ).map((r) => (
                    <button
                      key={`${r.notice_id}-${r.row_number}`}
                      type="button"
                      onClick={() => onSelectRecord(r)}
                      className="flex w-full flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-left text-xs hover:bg-[#fafafa] dark:hover:bg-[#1c2330]/70 transition-colors"
                    >
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="w-10 shrink-0 font-mono font-medium text-[#09090b] dark:text-[#e6edf3] tabular-nums">
                          {r.year ?? "—"}
                        </span>
                        <AwardBadge level={r.award_level} text={r.result} />
                        {r.grade && (
                          <span className="rounded bg-[#f4f4f5] dark:bg-[#212833] px-1.5 py-0.5 text-[10px] text-[#71717a] dark:text-[#8b949e]">
                            {r.grade}
                          </span>
                        )}
                        {r.province_award && (
                          <span className="text-[11px] text-[#71717a]">{r.province_award}</span>
                        )}
                        <span className="truncate text-[#3f3f46] dark:text-[#b1bac4]">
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
                  {group.records.length > DEFAULT_VISIBLE_RECORDS && (
                    <button
                      type="button"
                      onClick={() => toggleExpandPerson(group.key)}
                      className="w-full bg-[#fafafa]/60 dark:bg-[#0d1117]/40 px-4 py-1.5 text-center text-[11px] font-medium text-[#52525b] dark:text-[#8b949e] hover:text-[#09090b] dark:hover:text-[#79c0ff] transition-colors"
                    >
                      {expandedPeople.has(group.key)
                        ? "收起部分记录"
                        : `展开其余 ${group.records.length - DEFAULT_VISIBLE_RECORDS} 条记录（共 ${group.records.length} 条）`}
                    </button>
                  )}
                </div>
              </div>
              );
            })
          )}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22]">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] text-[11px] font-medium text-[#71717a]">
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
              <tbody className="divide-y divide-[#f4f4f5] dark:divide-[#1f2630]">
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
                      className="cursor-pointer hover:bg-[#fafafa] dark:hover:bg-[#1c2330]/70 transition-colors"
                    >
                      <td className="py-2.5 pl-4 pr-2 font-mono font-medium text-[#09090b] dark:text-[#e6edf3] tabular-nums">
                        {r.year ?? "—"}
                      </td>
                      <td className="py-2.5 px-2">
                        <SubjectTag subject={r.subject} />
                      </td>
                      <td className="py-2.5 px-2 font-medium text-[#09090b] dark:text-[#e6edf3]">
                        {r.name ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenEntity({
                                type: "person",
                                personUid: r.person_uid ?? undefined,
                                name: r.name!,
                                focusSchool: r.school || undefined,
                                focusRegion: r.region || undefined,
                              });
                            }}
                            className="text-left hover:text-[#18181b] dark:text-[#79c0ff] hover:underline"
                          >
                            {r.name}
                          </button>
                        ) : (
                          <div>—</div>
                        )}
                        {r.participant_code && (
                          <div className="font-mono text-[10px] text-[#71717a] dark:text-[#8b949e]">
                            {r.participant_code}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-2 text-[#52525b] dark:text-[#8b949e] whitespace-nowrap">
                        {r.region || "—"}
                      </td>
                      <td className="py-2.5 px-2 text-[#3f3f46] dark:text-[#b1bac4]">
                        <div className="flex items-center gap-1">
                          {r.school ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenEntity({
                                  type: "school",
                                  schoolUid: r.school_uid ?? undefined,
                                  school: r.school!,
                                  region: r.region || undefined,
                                });
                              }}
                              className="max-w-[230px] truncate text-left hover:text-[#09090b] dark:hover:text-[#79c0ff] hover:underline"
                              title={r.school}
                            >
                              {r.school}
                            </button>
                          ) : (
                            <span>—</span>
                          )}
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
                              className="shrink-0 rounded p-0.5 text-[#a1a1aa] hover:bg-[#e4e4e7] dark:hover:bg-[#27272a] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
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
                      <td className="py-2.5 px-2 text-right font-mono text-[11px] text-[#52525b] dark:text-[#8b949e] tabular-nums whitespace-nowrap">
                        {r.score !== null && r.score !== undefined ? r.score : "—"}
                        {" / "}
                        {r.rank !== null && r.rank !== undefined ? `#${r.rank}` : "—"}
                      </td>
                      <td className="py-2.5 pl-2 pr-4">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="max-w-[260px] truncate text-[#52525b] dark:text-[#8b949e]"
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
        </div>
      )}

      {/* Shared Pagination (person-based in timeline view, record-based in table view) */}
      {engineStatus.phase === "ready" &&
        effectiveTotal !== null &&
        effectiveTotal > effectivePageSize && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0d1117] px-4 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[#71717a] tabular-nums">
                {viewMode === "timeline"
                  ? `第 ${filters.page} / ${formatNumber(totalPages)} 页（每页 ${PEOPLE_PER_PAGE} 位选手，共 ${formatNumber(effectiveTotal)} 位）`
                  : `第 ${filters.page} / ${formatNumber(totalPages)} 页（每页 ${filters.pageSize} 条，共 ${formatNumber(effectiveTotal)} 条）`}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={filters.page <= 1}
                onClick={() => update({ page: filters.page - 1 }, false)}
                className="inline-flex h-7 items-center gap-1 rounded border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] px-2 text-xs text-[#3f3f46] dark:text-[#b1bac4] disabled:opacity-40 hover:border-[#18181b] dark:hover:border-[#58a6ff]"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                上一页
              </button>
              <button
                type="button"
                disabled={filters.page >= totalPages}
                onClick={() => update({ page: filters.page + 1 }, false)}
                className="inline-flex h-7 items-center gap-1 rounded border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] px-2 text-xs text-[#3f3f46] dark:text-[#b1bac4] disabled:opacity-40 hover:border-[#18181b] dark:hover:border-[#58a6ff]"
              >
                下一页
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
    </div>
  );
}
