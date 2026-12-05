import { useEffect, useMemo, useState } from "react";
import { Building2, Check, Compass, GitFork, Search, User, Users, X } from "lucide-react";
import type { EngineStatus, RecordRow, SchoolTuple } from "../types/data";
import { duckEngine } from "../lib/duckdb";
import {
  buildRelatedPersons,
  clusterPersonRecords,
  fetchPersonTeammates,
  fetchSchoolCoOccurrence,
  findRelatedSchools,
  type PersonCluster,
  type PersonRelationKind,
  type RelatedSchoolNode,
} from "../lib/entityGraph";
import { formatNumber } from "../lib/labels";

export type GraphTarget =
  | { type: "school"; school: string; region?: string }
  | { type: "person"; name: string; focusSchool?: string; focusRegion?: string };

interface Props {
  target: GraphTarget | null;
  schools: SchoolTuple[];
  engineStatus: EngineStatus;
  onClose: () => void;
  onChangeTarget: (next: GraphTarget) => void;
  onSearchSchools: (schoolNames: string[]) => void;
  onSearchPerson: (name: string, schools?: string[]) => void;
}

interface PositionedNode {
  id: string;
  title: string;
  sub: string;
  badge: string;
  strong: boolean;
  selectable: boolean;
  nodeType: "school" | "person" | "candidate";
  personKind?: PersonRelationKind;
  x: number;
  y: number;
  lx: number;
  ly: number;
  rawSchool?: string;
  rawRegion?: string;
  rawName?: string;
}

const CX = 340;
const CY = 250;

export function EntityGraphModal({
  target,
  schools,
  engineStatus,
  onClose,
  onChangeTarget,
  onSearchSchools,
  onSearchPerson,
}: Props) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [cooccurNodes, setCooccurNodes] = useState<RelatedSchoolNode[]>([]);
  const [personClusters, setPersonClusters] = useState<PersonCluster[]>([]);
  const [activeClusterKey, setActiveClusterKey] = useState<string>("");
  const [teammates, setTeammates] = useState<
    { name: string; school: string; region: string; sharedNotices: number }[]
  >([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [target, onClose]);

  // Load DuckDB relations when target changes
  useEffect(() => {
    if (!target) return;
    setSelectedIds([]);
    setHoveredId(null);
    setCooccurNodes([]);
    setPersonClusters([]);
    setActiveClusterKey("");
    setTeammates([]);

    if (engineStatus.phase !== "ready") return;
    let cancelled = false;

    if (target.type === "school") {
      const tuple = schools.find((s) => s[0] === target.school);
      const region = target.region || tuple?.[2] || "";
      setLoading(true);
      fetchSchoolCoOccurrence(target.school, region)
        .then((items) => {
          if (cancelled) return;
          setCooccurNodes(
            items.map((it) => ({
              school: it.school,
              region: it.region,
              count: it.total,
              kind: "cooccur",
              score: 0.72,
              label: `共现选手 ${it.shared} 人`,
              sharedStudents: it.shared,
            }))
          );
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    } else {
      setLoading(true);
      const esc = target.name.replace(/'/g, "''");
      duckEngine
        .query(
          `SELECT * FROM record_provenance WHERE name = '${esc}' ORDER BY year DESC NULLS LAST LIMIT 500;`
        )
        .then((res) => {
          if (cancelled) return;
          const clusters = clusterPersonRecords(res.rows as unknown as RecordRow[]);
          setPersonClusters(clusters);
          const matched =
            clusters.find(
              (c) =>
                (!target.focusSchool ||
                  c.school === target.focusSchool ||
                  c.schools.includes(target.focusSchool)) &&
                (!target.focusRegion || c.region === target.focusRegion)
            ) || clusters[0];
          if (matched) setActiveClusterKey(matched.key);
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [target, schools, engineStatus.phase]);

  const activePerson = useMemo(() => {
    if (!target || target.type !== "person" || personClusters.length === 0) return null;
    return personClusters.find((c) => c.key === activeClusterKey) || personClusters[0];
  }, [target, personClusters, activeClusterKey]);

  // Fetch same-school co-occurring teammates for the focused person
  useEffect(() => {
    if (!activePerson || engineStatus.phase !== "ready") {
      setTeammates([]);
      return;
    }
    let cancelled = false;
    fetchPersonTeammates(activePerson, 7)
      .then((list) => {
        if (!cancelled) setTeammates(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activePerson, engineStatus.phase]);

  // School graph data
  const schoolGraph = useMemo(() => {
    if (!target || target.type !== "school") return null;
    const tuple = schools.find((s) => s[0] === target.school);
    const region = target.region || tuple?.[2] || "";
    const count = tuple?.[1] ?? 0;

    const baseRelated = findRelatedSchools(target.school, region, schools, 10);
    const map = new Map<string, RelatedSchoolNode>();
    for (const r of baseRelated) map.set(r.school, r);
    for (const c of cooccurNodes) {
      const existing = map.get(c.school);
      if (existing) {
        existing.sharedStudents = c.sharedStudents;
        existing.label = `${existing.label} · ${c.label}`;
      } else {
        map.set(c.school, c);
      }
    }
    const related = Array.from(map.values()).slice(0, 12);
    return { school: target.school, region, count, related };
  }, [target, schools, cooccurNodes]);

  // Person graph data (only true relations: schools, ambiguous same-province, teammates)
  const personRelated = useMemo(() => {
    if (!activePerson) return [];
    return buildRelatedPersons(activePerson, personClusters, teammates, 12);
  }, [activePerson, personClusters, teammates]);

  // Radial layout
  const positioned: PositionedNode[] = useMemo(() => {
    const items: Omit<PositionedNode, "x" | "y" | "lx" | "ly">[] = [];
    if (schoolGraph) {
      for (const n of schoolGraph.related) {
        items.push({
          id: n.school,
          title: n.school,
          sub: `${n.region || "—"} · ${formatNumber(n.count)} 条`,
          badge: n.label,
          strong: n.kind === "alias" || (n.sharedStudents ?? 0) >= 10,
          selectable: true,
          nodeType: "school",
          rawSchool: n.school,
          rawRegion: n.region,
        });
      }
    } else if (activePerson) {
      for (const n of personRelated) {
        items.push({
          id: n.id,
          title: n.title,
          sub: n.sub,
          badge: n.label,
          strong: n.kind === "school_segment",
          selectable: n.kind === "likely_same",
          nodeType:
            n.kind === "school_segment"
              ? "school"
              : n.kind === "teammate"
                ? "person"
                : "candidate",
          personKind: n.kind,
          rawSchool: n.rawSchool,
          rawRegion: n.rawRegion,
          rawName: n.rawName,
        });
      }
    }

    const total = items.length;
    return items.map((item, idx) => {
      const angle = (idx / Math.max(1, total)) * Math.PI * 2 - Math.PI / 2;
      const rx = item.strong ? 185 : 235;
      const ry = item.strong ? 140 : 182;
      const x = CX + Math.cos(angle) * rx;
      const y = CY + Math.sin(angle) * ry;
      const lx = CX + Math.cos(angle) * (rx * 0.54);
      const ly = CY + Math.sin(angle) * (ry * 0.54);
      return { ...item, x, y, lx, ly };
    });
  }, [schoolGraph, activePerson, personRelated]);

  if (!target) return null;

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleNodeClick = (n: PositionedNode) => {
    if (target.type === "school") {
      toggleSelect(n.id);
      return;
    }
    if (n.nodeType === "school" && n.rawSchool) {
      onChangeTarget({ type: "school", school: n.rawSchool, region: n.rawRegion });
    } else if (n.nodeType === "person" && n.rawName) {
      onChangeTarget({
        type: "person",
        name: n.rawName,
        focusSchool: n.rawSchool,
        focusRegion: n.rawRegion,
      });
    } else if (n.selectable) {
      toggleSelect(n.id);
    }
  };

  const centerTitle =
    target.type === "school"
      ? target.school
      : activePerson
        ? activePerson.name
        : target.name;

  const centerSub =
    target.type === "school"
      ? `${schoolGraph?.region || "—"} · ${formatNumber(schoolGraph?.count ?? 0)} 条`
      : activePerson
        ? `${activePerson.region} · ${activePerson.schools.length > 1 ? `${activePerson.schools.length} 校合并` : activePerson.school} · ${activePerson.records.length} 条`
        : "加载中…";

  const handleMergeSearch = () => {
    if (target.type === "school") {
      const picked = [target.school, ...selectedIds];
      onSearchSchools(Array.from(new Set(picked)));
      onClose();
    } else if (activePerson) {
      const extraSchools = positioned
        .filter((n) => selectedIds.includes(n.id) && n.rawSchool)
        .map((n) => n.rawSchool!);
      const pickedSchools = [...activePerson.schools, ...extraSchools].filter(
        (s) => s && s !== "未注明学校"
      );
      onSearchPerson(
        activePerson.name,
        pickedSchools.length > 0 ? Array.from(new Set(pickedSchools)) : undefined
      );
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="fixed inset-0 bg-black/35 dark:bg-black/70 backdrop-blur-[2px]"
        onClick={onClose}
      />

      <div className="relative z-10 flex h-[min(88vh,740px)] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#09090b] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#e4e4e7] dark:border-[#27272a] px-5 py-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#18181b] dark:bg-[#fafafa] text-white dark:text-[#09090b]">
              {target.type === "school" ? (
                <Building2 className="h-3.5 w-3.5" />
              ) : (
                <User className="h-3.5 w-3.5" />
              )}
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-sm font-semibold text-[#09090b] dark:text-[#fafafa]">
                  {target.type === "school" ? "学校实体关联图" : "人物实体关联图"} · {centerTitle}
                </h2>
                {loading && (
                  <span className="font-mono text-[10px] text-[#71717a]">分析关联中…</span>
                )}
              </div>
              <p className="text-[11px] text-[#71717a]">
                {target.type === "school"
                  ? "实线为高置信异名 / 生源共现校，虚线为分校与相似校；勾选节点可合并检索"
                  : "实线为本人就读/升学学校，虚线为同校同榜队友或同省疑似候选；点击节点可直接跳转探索"}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-[#71717a] hover:bg-[#f4f4f5] dark:hover:bg-[#18181b] hover:text-[#09090b] dark:hover:text-[#fafafa]"
            aria-label="关闭关联图"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Homonym Switcher Bar (only when multiple distinct people share the same name) */}
        {target.type === "person" && personClusters.length > 1 && (
          <div className="flex items-center gap-2 overflow-x-auto border-b border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#111113] px-5 py-2 text-xs">
            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-[#71717a]">
              <Users className="h-3.5 w-3.5" />
              识别出 {personClusters.length} 位同名独立人物（点击切换）：
            </span>
            <div className="flex items-center gap-1.5">
              {personClusters.map((c) => {
                const isActive = activePerson?.key === c.key;
                const span =
                  c.minYear === c.maxYear ? `${c.minYear ?? "—"}` : `${c.minYear}–${c.maxYear}`;
                return (
                  <button
                    key={c.key}
                    type="button"
                    onClick={() => {
                      setActiveClusterKey(c.key);
                      setSelectedIds([]);
                    }}
                    className={`shrink-0 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      isActive
                        ? "border-[#18181b] bg-[#18181b] text-[#fafafa] dark:border-[#fafafa] dark:bg-[#fafafa] dark:text-[#09090b]"
                        : "border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#09090b] text-[#3f3f46] dark:text-[#d4d4d8] hover:border-[#a1a1aa]"
                    }`}
                  >
                    {c.region} · {c.school} ({span} · {c.records.length}条)
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Body: Left SVG Canvas + Right List */}
        <div className="grid flex-1 min-h-0 grid-cols-1 lg:grid-cols-12">
          {/* Interactive SVG Graph */}
          <div
            className="relative lg:col-span-8 overflow-hidden border-b lg:border-b-0 lg:border-r border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#09090b]"
            style={{
              backgroundImage:
                "radial-gradient(circle, rgba(161,161,170,0.28) 1px, transparent 1px)",
              backgroundSize: "20px 20px",
            }}
          >
            {positioned.length === 0 && !loading ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center text-xs text-[#71717a]">
                <GitFork className="h-6 w-6 opacity-40" />
                <div>当前实体暂无更多可展示的关联节点</div>
              </div>
            ) : (
              <svg viewBox="0 0 680 500" className="h-full w-full select-none">
                {/* Edges */}
                {positioned.map((n) => {
                  const isSelected = selectedIds.includes(n.id);
                  const isHover = hoveredId === n.id;
                  return (
                    <g key={`edge-${n.id}`}>
                      <line
                        x1={CX}
                        y1={CY}
                        x2={n.x}
                        y2={n.y}
                        stroke="currentColor"
                        className={
                          isSelected || isHover
                            ? "text-[#09090b] dark:text-[#fafafa]"
                            : n.strong
                              ? "text-[#52525b] dark:text-[#a1a1aa]"
                              : "text-[#d4d4d8] dark:text-[#3f3f46]"
                        }
                        strokeWidth={isSelected || isHover ? 2 : n.strong ? 1.5 : 1}
                        strokeDasharray={n.strong ? undefined : "4 4"}
                      />
                      {(isHover || isSelected || n.strong) && (
                        <g transform={`translate(${n.lx}, ${n.ly})`}>
                          <rect
                            x={-48}
                            y={-9}
                            width={96}
                            height={18}
                            rx={4}
                            className="fill-white dark:fill-[#111113] stroke-[#e4e4e7] dark:stroke-[#27272a]"
                            strokeWidth={0.8}
                          />
                          <text
                            textAnchor="middle"
                            dominantBaseline="central"
                            className="fill-[#52525b] dark:fill-[#a1a1aa] text-[9px] font-medium"
                          >
                            {n.badge.length > 12 ? n.badge.slice(0, 11) + "…" : n.badge}
                          </text>
                        </g>
                      )}
                    </g>
                  );
                })}

                {/* Related Nodes */}
                {positioned.map((n) => {
                  const isSelected = selectedIds.includes(n.id);
                  const isHover = hoveredId === n.id;
                  const shortTitle =
                    n.title.length > 10 ? n.title.slice(0, 9) + "…" : n.title;
                  return (
                    <g
                      key={`node-${n.id}`}
                      transform={`translate(${n.x}, ${n.y})`}
                      className="cursor-pointer"
                      onMouseEnter={() => setHoveredId(n.id)}
                      onMouseLeave={() => setHoveredId(null)}
                      onClick={() => handleNodeClick(n)}
                    >
                      <rect
                        x={-68}
                        y={-21}
                        width={136}
                        height={42}
                        rx={8}
                        className={
                          isSelected
                            ? "fill-[#18181b] dark:fill-[#fafafa] stroke-[#18181b] dark:stroke-[#fafafa]"
                            : isHover
                              ? "fill-white dark:fill-[#18181b] stroke-[#18181b] dark:stroke-[#fafafa]"
                              : "fill-white dark:fill-[#111113] stroke-[#d4d4d8] dark:stroke-[#3f3f46]"
                        }
                        strokeWidth={isSelected || isHover ? 1.5 : 1}
                      />
                      <text
                        y={-4}
                        textAnchor="middle"
                        className={`text-[11px] font-medium ${
                          isSelected
                            ? "fill-[#fafafa] dark:fill-[#09090b]"
                            : "fill-[#09090b] dark:fill-[#fafafa]"
                        }`}
                      >
                        {shortTitle}
                      </text>
                      <text
                        y={11}
                        textAnchor="middle"
                        className={`text-[9px] font-mono ${
                          isSelected
                            ? "fill-[#d4d4d8] dark:fill-[#52525b]"
                            : "fill-[#71717a]"
                        }`}
                      >
                        {n.sub.length > 18 ? n.sub.slice(0, 17) + "…" : n.sub}
                      </text>
                    </g>
                  );
                })}

                {/* Center Focus Node */}
                <g transform={`translate(${CX}, ${CY})`}>
                  <rect
                    x={-84}
                    y={-28}
                    width={168}
                    height={56}
                    rx={12}
                    className="fill-[#09090b] dark:fill-[#fafafa] stroke-[#09090b] dark:stroke-[#fafafa]"
                    strokeWidth={2}
                  />
                  <text
                    y={-5}
                    textAnchor="middle"
                    className="fill-[#fafafa] dark:fill-[#09090b] text-[12px] font-semibold"
                  >
                    {centerTitle.length > 12 ? centerTitle.slice(0, 11) + "…" : centerTitle}
                  </text>
                  <text
                    y={13}
                    textAnchor="middle"
                    className="fill-[#a1a1aa] dark:fill-[#52525b] text-[10px] font-mono"
                  >
                    {centerSub.length > 22 ? centerSub.slice(0, 21) + "…" : centerSub}
                  </text>
                </g>
              </svg>
            )}
          </div>

          {/* Right List Panel */}
          <div className="lg:col-span-4 flex flex-col min-h-0 bg-white dark:bg-[#09090b]">
            <div className="flex items-center justify-between border-b border-[#e4e4e7] dark:border-[#27272a] px-4 py-2.5 text-xs">
              <span className="font-medium text-[#09090b] dark:text-[#fafafa]">
                关联节点 ({positioned.length})
              </span>
              {target.type === "school" && positioned.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const strongIds = positioned.filter((n) => n.strong).map((n) => n.id);
                    setSelectedIds(strongIds.length > 0 ? strongIds : positioned.map((n) => n.id));
                  }}
                  className="text-[11px] text-[#52525b] dark:text-[#a1a1aa] hover:text-[#09090b] dark:hover:text-[#fafafa] hover:underline"
                >
                  选中高置信异名
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-[#f4f4f5] dark:divide-[#18181b]">
              {positioned.map((n) => {
                const isSelected = selectedIds.includes(n.id);
                return (
                  <div
                    key={n.id}
                    onMouseEnter={() => setHoveredId(n.id)}
                    onMouseLeave={() => setHoveredId(null)}
                    className={`flex items-start justify-between gap-2 px-4 py-2.5 text-xs transition-colors ${
                      hoveredId === n.id ? "bg-[#fafafa] dark:bg-[#111113]" : ""
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleNodeClick(n)}
                      className="flex items-start gap-2.5 text-left min-w-0 flex-1"
                    >
                      {n.selectable ? (
                        <span
                          className={`mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${
                            isSelected
                              ? "border-[#18181b] bg-[#18181b] text-white dark:border-[#fafafa] dark:bg-[#fafafa] dark:text-[#09090b]"
                              : "border-[#d4d4d8] dark:border-[#3f3f46]"
                          }`}
                        >
                          {isSelected && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                        </span>
                      ) : (
                        <span className="mt-0.5 text-[#71717a] shrink-0">
                          {n.nodeType === "school" ? (
                            <Building2 className="h-3.5 w-3.5" />
                          ) : (
                            <User className="h-3.5 w-3.5" />
                          )}
                        </span>
                      )}
                      <div className="min-w-0">
                        <div className="font-medium text-[#09090b] dark:text-[#fafafa] break-all">
                          {n.title}
                        </div>
                        <div className="mt-0.5 font-mono text-[10px] text-[#71717a]">{n.sub}</div>
                        <span
                          className={`mt-1 inline-block rounded px-1.5 py-0.5 text-[10px] ${
                            n.strong
                              ? "bg-[#f4f4f5] dark:bg-[#27272a] text-[#18181b] dark:text-[#fafafa] font-medium"
                              : "border border-[#e4e4e7] dark:border-[#27272a] text-[#71717a]"
                          }`}
                        >
                          {n.badge}
                        </span>
                      </div>
                    </button>

                    {target.type === "school" && n.rawSchool && (
                      <button
                        type="button"
                        title="以此校为中心展开"
                        onClick={() =>
                          onChangeTarget({
                            type: "school",
                            school: n.rawSchool!,
                            region: n.rawRegion,
                          })
                        }
                        className="shrink-0 rounded p-1 text-[#71717a] hover:bg-[#f4f4f5] dark:hover:bg-[#18181b] hover:text-[#09090b] dark:hover:text-[#fafafa]"
                      >
                        <Compass className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Bottom Action Bar */}
            <div className="border-t border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#111113] p-3 flex items-center justify-between gap-2">
              <span className="font-mono text-[11px] text-[#71717a]">
                {target.type === "school"
                  ? `已选 ${selectedIds.length + 1} 所学校`
                  : activePerson?.mergeReason
                    ? activePerson.mergeReason
                    : "点击节点可跳转探索"}
              </span>
              <button
                type="button"
                onClick={handleMergeSearch}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-[#18181b] dark:bg-[#fafafa] px-3 text-xs font-medium text-[#fafafa] dark:text-[#09090b] hover:opacity-90 transition-opacity"
              >
                <Search className="h-3.5 w-3.5" />
                {selectedIds.length > 0
                  ? `合并检索 (${selectedIds.length + 1})`
                  : "检索当前实体"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
