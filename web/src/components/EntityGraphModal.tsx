import { useEffect, useMemo, useState } from "react";
import {
  Building2,
  Check,
  Compass,
  ExternalLink,
  GitFork,
  Scale,
  Search,
  User,
  Users,
  X,
} from "lucide-react";
import type { EngineStatus, EntityTarget, SchoolTuple } from "../types/data";
import { columnarEngine } from "../lib/columnarEngine";
import {
  buildRelatedPersons,
  clusterPersonRecords,
  comparePersonClusters,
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
  onOpenEntity?: (target: EntityTarget) => void;
}

interface PositionedNode {
  id: string;
  title: string;
  sub: string;
  badge: string;
  score: number; // 0..1 similarity/relevance
  strong: boolean;
  selectable: boolean;
  nodeType: "school" | "person" | "candidate";
  personKind?: PersonRelationKind;
  x: number;
  y: number;
  w: number;
  h: number;
  lx: number;
  ly: number;
  rawSchool?: string;
  rawRegion?: string;
  rawName?: string;
}

const VIEW_W = 760;
const VIEW_H = 540;
const CX = VIEW_W / 2;
const CY = VIEW_H / 2;
const CENTER_W = 192;
const CENTER_H = 66;

/** Compute visual width in half-width units (CJK = 2, ASCII = 1). */
function visualLen(str: string): number {
  let len = 0;
  for (const ch of str) {
    len += ch.charCodeAt(0) > 127 ? 2 : 1;
  }
  return len;
}

/** Truncate string cleanly based on visual width units so CJK & ASCII never overflow. */
function truncateVisual(str: string, maxUnits: number): string {
  if (visualLen(str) <= maxUnits) return str;
  let acc = 0;
  let out = "";
  for (const ch of str) {
    const w = ch.charCodeAt(0) > 127 ? 2 : 1;
    if (acc + w > maxUnits - 2) break;
    out += ch;
    acc += w;
  }
  return out + "…";
}

export function EntityGraphModal({
  target,
  schools,
  engineStatus,
  onClose,
  onChangeTarget,
  onSearchSchools,
  onSearchPerson,
  onOpenEntity,
}: Props) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [cooccurNodes, setCooccurNodes] = useState<RelatedSchoolNode[]>([]);
  const [personClusters, setPersonClusters] = useState<PersonCluster[]>([]);
  const [activeClusterKey, setActiveClusterKey] = useState<string>("");
  const [modalView, setModalView] = useState<"graph" | "compare">("graph");
  const [compareClusterKey, setCompareClusterKey] = useState<string>("");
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

  // Load relations when target changes
  useEffect(() => {
    if (!target) return;
    setSelectedIds([]);
    setHoveredId(null);
    setCooccurNodes([]);
    setPersonClusters([]);
    setActiveClusterKey("");
    setCompareClusterKey("");
    setModalView("graph");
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
          const maxShared = Math.max(...items.map((x) => x.shared), 1);
          setCooccurNodes(
            items.map((it) => ({
              school: it.school,
              region: it.region,
              count: it.total,
              kind: "cooccur",
              score: Math.min(0.95, 0.58 + (it.shared / maxShared) * 0.34),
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
      try {
        const rows = columnarEngine.getPersonRecords(target.name, 500);
        const clusters = clusterPersonRecords(rows);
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
      } finally {
        setLoading(false);
      }
    }

    return () => {
      cancelled = true;
    };
  }, [target, schools, engineStatus.phase]);

  const activePerson = useMemo(() => {
    if (!target || target.type !== "person" || personClusters.length === 0) return null;
    return personClusters.find((c) => c.key === activeClusterKey) || personClusters[0];
  }, [target, personClusters, activeClusterKey]);

  // Homonym comparisons sorted by overall similarity descending
  const homonymComparisons = useMemo(() => {
    if (!activePerson || personClusters.length <= 1) return [];
    return personClusters
      .filter((c) => c.key !== activePerson.key)
      .map((other) => comparePersonClusters(activePerson, other))
      .sort((a, b) => b.overallScore - a.overallScore);
  }, [activePerson, personClusters]);

  useEffect(() => {
    if (homonymComparisons.length > 0) {
      if (!homonymComparisons.some((c) => c.b.key === compareClusterKey)) {
        setCompareClusterKey(homonymComparisons[0].b.key);
      }
    } else {
      setCompareClusterKey("");
    }
  }, [homonymComparisons, compareClusterKey]);

  const activeComparison = useMemo(
    () =>
      homonymComparisons.find((c) => c.b.key === compareClusterKey) ||
      homonymComparisons[0] ||
      null,
    [homonymComparisons, compareClusterKey]
  );

  // Fetch same-school co-occurring teammates for the focused person
  useEffect(() => {
    if (!activePerson || engineStatus.phase !== "ready") {
      setTeammates([]);
      return;
    }
    let cancelled = false;
    fetchPersonTeammates(activePerson, 8)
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
        existing.score = Math.max(existing.score, c.score);
        existing.label = `${existing.label} · ${c.label}`;
      } else {
        map.set(c.school, c);
      }
    }
    const related = Array.from(map.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, 12);
    return { school: target.school, region, count, related };
  }, [target, schools, cooccurNodes]);

  // Person graph data
  const personRelated = useMemo(() => {
    if (!activePerson) return [];
    const base = buildRelatedPersons(activePerson, personClusters, teammates, 12);
    // Refine likely_same scores using comparePersonClusters for smooth distance encoding
    return base
      .map((n) => {
        if (n.kind === "likely_same" && n.cluster) {
          const cmp = comparePersonClusters(activePerson, n.cluster);
          return {
            ...n,
            score: Math.max(0.42, Math.min(0.95, cmp.overallScore / 100)),
            label: `疑似同一人 ${cmp.overallScore}%`,
          };
        }
        return n;
      })
      .sort((a, b) => b.score - a.score);
  }, [activePerson, personClusters, teammates]);

  // Similarity-distance radial layout + anti-overlap relaxation
  const positioned: PositionedNode[] = useMemo(() => {
    const items: Omit<PositionedNode, "x" | "y" | "w" | "h" | "lx" | "ly">[] = [];
    if (schoolGraph) {
      for (const n of schoolGraph.related) {
        items.push({
          id: n.school,
          title: n.school,
          sub: `${n.region || "—"} · ${formatNumber(n.count)} 条`,
          badge: n.label,
          score: Math.max(0.35, Math.min(1.0, n.score)),
          strong: n.kind === "alias" || (n.sharedStudents ?? 0) >= 10 || n.score >= 0.85,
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
          score: Math.max(0.35, Math.min(1.0, n.score)),
          strong: n.kind === "school_segment" || n.score >= 0.85,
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
    if (total === 0) return [];

    // Interleave high and low scores around the circle so high-similarity inner nodes don't bunch on one side
    const ordered: typeof items = new Array(total);
    let left = 0;
    let right = total - 1;
    for (let i = 0; i < total; i++) {
      ordered[i] = i % 2 === 0 ? items[left++] : items[right--];
    }

    const nodes: PositionedNode[] = ordered.map((item, idx) => {
      const angle = (idx / Math.max(1, total)) * Math.PI * 2 - Math.PI / 2;
      // Continuous distance mapping: higher similarity (1.0) -> closer to center; lower (0.35) -> outer ring
      const t = Math.max(0, Math.min(1, (1.0 - item.score) / 0.65));
      const rx = 158 + t * 124; // 158..282
      const ry = 114 + t * 94; // 114..208
      const x = CX + Math.cos(angle) * rx;
      const y = CY + Math.sin(angle) * ry;
      const titleUnits = Math.min(20, Math.max(10, visualLen(item.title)));
      const w = Math.max(142, Math.min(184, Math.round(titleUnits * 6.4 + 46)));
      const h = 50;
      return { ...item, x, y, w, h, lx: CX, ly: CY };
    });

    // Lightweight bounding-box collision relaxation while staying within SVG bounds
    const padX = 12;
    const padY = 10;
    for (let iter = 0; iter < 14; iter++) {
      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        // Repel from center node
        const dxC = a.x - CX;
        const dyC = a.y - CY;
        const ovXC = (a.w + CENTER_W) / 2 + 16 - Math.abs(dxC);
        const ovYC = (a.h + CENTER_H) / 2 + 14 - Math.abs(dyC);
        if (ovXC > 0 && ovYC > 0) {
          const dist = Math.hypot(dxC, dyC) || 1;
          a.x += (dxC / dist) * Math.min(ovXC, 10);
          a.y += (dyC / dist) * Math.min(ovYC, 10);
        }

        // Repel from sibling nodes
        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const ovX = (a.w + b.w) / 2 + padX - Math.abs(dx);
          const ovY = (a.h + b.h) / 2 + padY - Math.abs(dy);
          if (ovX > 0 && ovY > 0) {
            if (ovX < ovY) {
              const push = (dx >= 0 ? 1 : -1) * (ovX * 0.52);
              a.x -= push;
              b.x += push;
            } else {
              const push = (dy >= 0 ? 1 : -1) * (ovY * 0.52);
              a.y -= push;
              b.y += push;
            }
          }
        }
      }

      // Clamp inside viewBox
      for (const n of nodes) {
        n.x = Math.max(n.w / 2 + 12, Math.min(VIEW_W - n.w / 2 - 12, n.x));
        n.y = Math.max(n.h / 2 + 16, Math.min(VIEW_H - n.h / 2 - 14, n.y));
      }
    }

    // Recompute edge label midpoints
    for (const n of nodes) {
      n.lx = CX + (n.x - CX) * 0.52;
      n.ly = CY + (n.y - CY) * 0.52;
    }

    return nodes.sort((a, b) => b.score - a.score);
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

  const handleOpenCurrentEntity = () => {
    if (!onOpenEntity) return;
    if (target.type === "school") {
      onOpenEntity({
        type: "school",
        school: target.school,
        region: schoolGraph?.region || target.region,
      });
    } else if (activePerson) {
      onOpenEntity({
        type: "person",
        personUid: activePerson.personUid,
        name: activePerson.name,
        focusSchool: activePerson.school,
        focusRegion: activePerson.region,
      });
    } else {
      onOpenEntity({
        type: "person",
        name: target.name,
        focusSchool: target.focusSchool,
        focusRegion: target.focusRegion,
      });
    }
    onClose();
  };

  const hasHomonyms = target.type === "person" && personClusters.length > 1;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="fixed inset-0 bg-black/40 dark:bg-black/75 backdrop-blur-[2px]"
        onClick={onClose}
      />

      <div className="relative z-10 flex h-[min(90vh,780px)] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#0d1117] shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e4e4e7] dark:border-[#2a323f] px-5 py-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#18181b] dark:bg-[#2f81f7]/20 text-white dark:text-[#79c0ff] dark:ring-1 dark:ring-inset dark:ring-[#388bfd]/40">
              {target.type === "school" ? (
                <Building2 className="h-4 w-4" />
              ) : (
                <User className="h-4 w-4" />
              )}
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-sm font-semibold text-[#09090b] dark:text-[#e6edf3]">
                  {target.type === "school" ? "学校实体关联图" : "人物实体关联图"} · {centerTitle}
                </h2>
                {loading && (
                  <span className="font-mono text-[10px] text-[#71717a] dark:text-[#8b949e]">
                    分析关联中…
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[#71717a] dark:text-[#8b949e]">
                {target.type === "school"
                  ? "节点距中心越近表示相似度/关联度越高；勾选节点可合并检索"
                  : "节点距中心越近表示相关度越高（内环为本人学校，中/外环为疑似同人与同榜队友）"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Mode Switcher when multiple homonyms exist */}
            {hasHomonyms && (
              <div className="inline-flex rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#161b22] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setModalView("graph")}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    modalView === "graph"
                      ? "bg-[#18181b] text-white dark:bg-[#2f81f7]/25 dark:text-[#79c0ff]"
                      : "text-[#52525b] dark:text-[#8b949e] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
                  }`}
                >
                  <GitFork className="h-3 w-3" />
                  关联图谱
                </button>
                <button
                  type="button"
                  onClick={() => setModalView("compare")}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    modalView === "compare"
                      ? "bg-[#18181b] text-white dark:bg-[#2f81f7]/25 dark:text-[#79c0ff]"
                      : "text-[#52525b] dark:text-[#8b949e] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
                  }`}
                >
                  <Scale className="h-3 w-3" />
                  同名实体对比 ({personClusters.length})
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1.5 text-[#71717a] dark:text-[#8b949e] hover:bg-[#f4f4f5] dark:hover:bg-[#1c2330] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
              aria-label="关闭关联图"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Homonym Switcher Bar */}
        {hasHomonyms && (
          <div className="flex items-center gap-2 overflow-x-auto border-b border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#161b22] px-5 py-2 text-xs">
            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-[#71717a] dark:text-[#8b949e]">
              <Users className="h-3.5 w-3.5" />
              当前焦点实体（{personClusters.length} 位同名）：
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
                        ? "border-[#18181b] bg-[#18181b] text-[#fafafa] dark:border-[#388bfd]/50 dark:bg-[#2f81f7]/20 dark:text-[#79c0ff]"
                        : "border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#0d1117] text-[#3f3f46] dark:text-[#b1bac4] hover:border-[#a1a1aa] dark:hover:border-[#484f58]"
                    }`}
                  >
                    {c.region} · {c.school} ({span} · {c.records.length}条)
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Body */}
        {modalView === "compare" && hasHomonyms && activePerson ? (
          /* Homonym Similarity Comparison View */
          <div className="grid flex-1 min-h-0 grid-cols-1 lg:grid-cols-12">
            {/* Left: Candidate List sorted by similarity */}
            <div className="lg:col-span-5 flex flex-col min-h-0 border-b lg:border-b-0 lg:border-r border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa]/60 dark:bg-[#0d1117]">
              <div className="border-b border-[#e4e4e7] dark:border-[#2a323f] px-4 py-2.5 text-xs">
                <div className="font-medium text-[#09090b] dark:text-[#e6edf3]">
                  与「{activePerson.region} · {activePerson.school}」的相似度排行
                </div>
                <div className="mt-0.5 text-[11px] text-[#71717a] dark:text-[#8b949e]">
                  点击左侧任意同名实体查看五维相似度拆解
                </div>
              </div>
              <div className="flex-1 overflow-y-auto divide-y divide-[#e4e4e7]/70 dark:divide-[#1f2630]">
                {homonymComparisons.map((cmp) => {
                  const picked = activeComparison?.b.key === cmp.b.key;
                  const span =
                    cmp.b.minYear === cmp.b.maxYear
                      ? `${cmp.b.minYear ?? "—"}`
                      : `${cmp.b.minYear}–${cmp.b.maxYear}`;
                  return (
                    <button
                      key={cmp.b.key}
                      type="button"
                      onClick={() => setCompareClusterKey(cmp.b.key)}
                      className={`w-full px-4 py-3 text-left text-xs transition-colors ${
                        picked
                          ? "bg-white dark:bg-[#161b22] ring-1 ring-inset ring-[#18181b]/15 dark:ring-[#388bfd]/40"
                          : "hover:bg-white/70 dark:hover:bg-[#161b22]/60"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-semibold text-[#09090b] dark:text-[#e6edf3] truncate">
                            {cmp.b.region} · {cmp.b.schools.join(" → ")}
                          </div>
                          <div className="mt-0.5 font-mono text-[10px] text-[#71717a] dark:text-[#8b949e]">
                            {span} · {cmp.b.records.length} 条记录 · {cmp.b.subjects.length} 科
                          </div>
                        </div>
                        <span
                          className={`shrink-0 rounded px-2 py-0.5 font-mono text-xs font-semibold tabular-nums ${
                            cmp.verdictLevel === "high"
                              ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-400/15 dark:text-emerald-300"
                              : cmp.verdictLevel === "medium"
                                ? "bg-amber-100 text-amber-800 dark:bg-amber-400/15 dark:text-amber-300"
                                : "bg-[#f4f4f5] text-[#52525b] dark:bg-[#212833] dark:text-[#8b949e]"
                          }`}
                        >
                          {cmp.overallScore}%
                        </span>
                      </div>
                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#e4e4e7] dark:bg-[#212833]">
                        <div
                          className={`h-full rounded-full ${
                            cmp.verdictLevel === "high"
                              ? "bg-emerald-600 dark:bg-emerald-400"
                              : cmp.verdictLevel === "medium"
                                ? "bg-amber-500 dark:bg-amber-400"
                                : "bg-[#71717a] dark:bg-[#484f58]"
                          }`}
                          style={{ width: `${Math.max(4, cmp.overallScore)}%` }}
                        />
                      </div>
                      <div className="mt-1.5 text-[11px] text-[#52525b] dark:text-[#8b949e]">
                        {cmp.verdict}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Right: 5-Dimension Side-by-Side Breakdown */}
            <div className="lg:col-span-7 flex flex-col min-h-0 bg-white dark:bg-[#0d1117]">
              {activeComparison ? (
                <>
                  <div className="flex-1 overflow-y-auto p-5 space-y-4">
                    {/* Summary Score Card */}
                    <div className="rounded-xl border border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#161b22] p-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <div className="text-[11px] text-[#71717a] dark:text-[#8b949e]">
                            综合同名同一人相似度
                          </div>
                          <div className="mt-0.5 text-sm font-semibold text-[#09090b] dark:text-[#e6edf3]">
                            {activeComparison.verdict}
                          </div>
                        </div>
                        <div className="font-mono text-3xl font-bold tracking-tight text-[#09090b] dark:text-[#79c0ff] tabular-nums">
                          {activeComparison.overallScore}%
                        </div>
                      </div>

                      <div className="mt-3 grid grid-cols-2 gap-3 border-t border-[#e4e4e7] dark:border-[#2a323f] pt-3 text-xs">
                        <div className="rounded-lg bg-white dark:bg-[#0d1117] p-2.5 border border-[#e4e4e7] dark:border-[#2a323f]">
                          <div className="text-[10px] font-mono uppercase text-[#71717a] dark:text-[#8b949e]">
                            实体 A（当前焦点）
                          </div>
                          <div className="mt-1 font-semibold text-[#09090b] dark:text-[#e6edf3]">
                            {activeComparison.a.region} · {activeComparison.a.school}
                          </div>
                          <div className="mt-0.5 font-mono text-[10px] text-[#71717a] dark:text-[#8b949e]">
                            {activeComparison.a.records.length} 条记录
                          </div>
                        </div>
                        <div className="rounded-lg bg-white dark:bg-[#0d1117] p-2.5 border border-[#e4e4e7] dark:border-[#2a323f]">
                          <div className="text-[10px] font-mono uppercase text-[#71717a] dark:text-[#8b949e]">
                            实体 B（对比候选）
                          </div>
                          <div className="mt-1 font-semibold text-[#09090b] dark:text-[#e6edf3]">
                            {activeComparison.b.region} · {activeComparison.b.school}
                          </div>
                          <div className="mt-0.5 font-mono text-[10px] text-[#71717a] dark:text-[#8b949e]">
                            {activeComparison.b.records.length} 条记录
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* 5 Dimensions */}
                    <div className="space-y-2.5">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-[#71717a] dark:text-[#8b949e]">
                        五维特征对比明细
                      </div>
                      {activeComparison.dimensions.map((dim) => {
                        const pct = Math.round(dim.score * 100);
                        return (
                          <div
                            key={dim.key}
                            className="rounded-lg border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#161b22] p-3 text-xs space-y-1.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-[#09090b] dark:text-[#e6edf3]">
                                {dim.label}
                              </span>
                              <span className="text-[11px] text-[#52525b] dark:text-[#8b949e]">
                                {dim.note} ·{" "}
                                <strong className="font-mono text-[#09090b] dark:text-[#79c0ff]">
                                  {pct}%
                                </strong>
                              </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#f4f4f5] dark:bg-[#212833]">
                              <div
                                className={`h-full rounded-full ${
                                  pct >= 75
                                    ? "bg-emerald-600 dark:bg-emerald-400"
                                    : pct >= 45
                                      ? "bg-amber-500 dark:bg-amber-400"
                                      : "bg-[#a1a1aa] dark:bg-[#484f58]"
                                }`}
                                style={{ width: `${Math.max(3, pct)}%` }}
                              />
                            </div>
                            <div className="grid grid-cols-2 gap-2 pt-0.5 text-[11px] text-[#52525b] dark:text-[#b1bac4]">
                              <div className="truncate" title={dim.detailA}>
                                <span className="text-[#71717a] dark:text-[#8b949e]">A：</span>
                                {dim.detailA}
                              </div>
                              <div className="truncate" title={dim.detailB}>
                                <span className="text-[#71717a] dark:text-[#8b949e]">B：</span>
                                {dim.detailB}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Compare Bottom Bar */}
                  <div className="border-t border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#161b22] px-5 py-3 flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveClusterKey(activeComparison.b.key);
                        setModalView("graph");
                      }}
                      className="rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#0d1117] px-3 py-1.5 text-xs font-medium text-[#3f3f46] dark:text-[#b1bac4] hover:border-[#18181b] dark:hover:border-[#58a6ff]"
                    >
                      将实体 B 设为图谱焦点
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const merged = Array.from(
                          new Set([
                            ...activeComparison.a.schools,
                            ...activeComparison.b.schools,
                          ])
                        ).filter((s) => s && s !== "未注明学校");
                        onSearchPerson(
                          activeComparison.a.name,
                          merged.length > 0 ? merged : undefined
                        );
                        onClose();
                      }}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[#18181b] dark:bg-[#2f81f7] px-3 text-xs font-medium text-white hover:opacity-90 transition-opacity"
                    >
                      <Search className="h-3.5 w-3.5" />
                      合并检索 A + B 全部记录
                    </button>
                  </div>
                </>
              ) : null}
            </div>
          </div>
        ) : (
          /* Graph View: Left SVG Canvas + Right List */
          <div className="grid flex-1 min-h-0 grid-cols-1 lg:grid-cols-12">
            {/* Interactive SVG Graph */}
            <div
              className="relative lg:col-span-8 overflow-hidden border-b lg:border-b-0 lg:border-r border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#0b0f15]"
              style={{
                backgroundImage:
                  "radial-gradient(circle, rgba(139,148,158,0.22) 1px, transparent 1px)",
                backgroundSize: "22px 22px",
              }}
            >
              {positioned.length === 0 && !loading ? (
                <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center text-xs text-[#71717a] dark:text-[#8b949e]">
                  <GitFork className="h-6 w-6 opacity-40" />
                  <div>当前实体暂无更多可展示的关联节点</div>
                </div>
              ) : (
                <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} className="h-full w-full select-none">
                  {/* Concentric similarity guide rings */}
                  <g className="pointer-events-none">
                    {[
                      { rx: 165, ry: 120, label: "高相关 (≥85%)" },
                      { rx: 225, ry: 165, label: "中相关 (≥65%)" },
                      { rx: 285, ry: 210, label: "弱相关" },
                    ].map((ring) => (
                      <g key={ring.label}>
                        <ellipse
                          cx={CX}
                          cy={CY}
                          rx={ring.rx}
                          ry={ring.ry}
                          fill="none"
                          stroke="currentColor"
                          className="text-[#e4e4e7] dark:text-[#212833]"
                          strokeWidth={1}
                          strokeDasharray="3 5"
                        />
                        <text
                          x={CX}
                          y={CY - ring.ry + 11}
                          textAnchor="middle"
                          className="fill-[#a1a1aa] dark:fill-[#484f58] text-[9px] font-mono"
                        >
                          {ring.label}
                        </text>
                      </g>
                    ))}
                  </g>

                  {/* Edges */}
                  {positioned.map((n) => {
                    const isSelected = selectedIds.includes(n.id);
                    const isHover = hoveredId === n.id;
                    const badgeShort = truncateVisual(n.badge, 18);
                    const pillW = Math.max(66, Math.min(116, visualLen(badgeShort) * 5.2 + 16));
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
                              ? "text-[#09090b] dark:text-[#58a6ff]"
                              : n.strong
                                ? "text-[#71717a] dark:text-[#484f58]"
                                : "text-[#d4d4d8] dark:text-[#2a323f]"
                          }
                          strokeWidth={isSelected || isHover ? 2 : n.strong ? 1.4 : 1}
                          strokeDasharray={n.strong ? undefined : "4 4"}
                        />
                        {(isHover || isSelected) && (
                          <g transform={`translate(${n.lx}, ${n.ly})`}>
                            <rect
                              x={-pillW / 2}
                              y={-10}
                              width={pillW}
                              height={20}
                              rx={5}
                              className="fill-white dark:fill-[#161b22] stroke-[#18181b] dark:stroke-[#58a6ff]"
                              strokeWidth={0.9}
                            />
                            <text
                              textAnchor="middle"
                              dominantBaseline="central"
                              className="fill-[#09090b] dark:fill-[#e6edf3] text-[9px] font-medium"
                            >
                              {badgeShort}
                            </text>
                          </g>
                        )}
                      </g>
                    );
                  })}

                  {/* Related Nodes with refined typography & similarity badge */}
                  {positioned.map((n) => {
                    const isSelected = selectedIds.includes(n.id);
                    const isHover = hoveredId === n.id;
                    const hw = n.w / 2;
                    const hh = n.h / 2;
                    const pct = Math.round(n.score * 100);
                    const titleMaxUnits = Math.floor((n.w - 52) / 5.8);
                    const subMaxUnits = Math.floor((n.w - 22) / 4.8);
                    const shortTitle = truncateVisual(n.title, Math.max(10, titleMaxUnits));
                    const shortSub = truncateVisual(n.sub, Math.max(16, subMaxUnits));

                    const accentBarClass =
                      n.nodeType === "school"
                        ? "fill-[#18181b] dark:fill-[#58a6ff]"
                        : n.nodeType === "candidate"
                          ? "fill-amber-500 dark:fill-amber-400"
                          : "fill-emerald-600 dark:fill-emerald-400";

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
                          x={-hw}
                          y={-hh}
                          width={n.w}
                          height={n.h}
                          rx={9}
                          className={
                            isSelected
                              ? "fill-[#18181b] dark:fill-[#1f3a5f] stroke-[#18181b] dark:stroke-[#58a6ff]"
                              : isHover
                                ? "fill-white dark:fill-[#1c2330] stroke-[#18181b] dark:stroke-[#58a6ff]"
                                : "fill-white dark:fill-[#161b22] stroke-[#d4d4d8] dark:stroke-[#2a323f]"
                          }
                          strokeWidth={isSelected || isHover ? 1.5 : 1}
                        />
                        {/* Subtle left accent strip */}
                        <rect
                          x={-hw + 4}
                          y={-hh + 8}
                          width={3}
                          height={n.h - 16}
                          rx={1.5}
                          className={
                            isSelected
                              ? "fill-[#fafafa] dark:fill-[#79c0ff]"
                              : accentBarClass
                          }
                        />
                        {/* Top-left title */}
                        <text
                          x={-hw + 13}
                          y={-6}
                          textAnchor="start"
                          dominantBaseline="central"
                          className={`text-[11px] font-semibold ${
                            isSelected
                              ? "fill-[#fafafa] dark:fill-[#e6edf3]"
                              : "fill-[#09090b] dark:fill-[#e6edf3]"
                          }`}
                        >
                          {shortTitle}
                        </text>
                        {/* Top-right similarity percentage */}
                        <text
                          x={hw - 9}
                          y={-6}
                          textAnchor="end"
                          dominantBaseline="central"
                          className={`text-[9.5px] font-mono font-semibold ${
                            isSelected
                              ? "fill-[#d4d4d8] dark:fill-[#79c0ff]"
                              : "fill-[#52525b] dark:fill-[#79c0ff]"
                          }`}
                        >
                          {pct}%
                        </text>
                        {/* Bottom subtitle */}
                        <text
                          x={-hw + 13}
                          y={11}
                          textAnchor="start"
                          dominantBaseline="central"
                          className={`text-[9px] font-mono ${
                            isSelected
                              ? "fill-[#d4d4d8] dark:fill-[#b1bac4]"
                              : "fill-[#71717a] dark:fill-[#8b949e]"
                          }`}
                        >
                          {shortSub}
                        </text>
                      </g>
                    );
                  })}

                  {/* Center Focus Node */}
                  <g transform={`translate(${CX}, ${CY})`}>
                    <rect
                      x={-CENTER_W / 2}
                      y={-CENTER_H / 2}
                      width={CENTER_W}
                      height={CENTER_H}
                      rx={12}
                      className="fill-[#18181b] dark:fill-[#1f3a5f] stroke-[#18181b] dark:stroke-[#58a6ff]"
                      strokeWidth={2}
                    />
                    <text
                      y={-15}
                      textAnchor="middle"
                      dominantBaseline="central"
                      className="fill-[#a1a1aa] dark:fill-[#79c0ff] text-[9px] font-mono uppercase tracking-wider"
                    >
                      {target.type === "school" ? "学校核心实体" : "人物核心实体"}
                    </text>
                    <text
                      y={2}
                      textAnchor="middle"
                      dominantBaseline="central"
                      className="fill-[#fafafa] dark:fill-[#e6edf3] text-[12.5px] font-semibold"
                    >
                      {truncateVisual(centerTitle, 24)}
                    </text>
                    <text
                      y={19}
                      textAnchor="middle"
                      dominantBaseline="central"
                      className="fill-[#a1a1aa] dark:fill-[#b1bac4] text-[9.5px] font-mono"
                    >
                      {truncateVisual(centerSub, 28)}
                    </text>
                  </g>
                </svg>
              )}
            </div>

            {/* Right List Panel */}
            <div className="lg:col-span-4 flex flex-col min-h-0 bg-white dark:bg-[#0d1117]">
              <div className="flex items-center justify-between border-b border-[#e4e4e7] dark:border-[#2a323f] px-4 py-2.5 text-xs">
                <span className="font-medium text-[#09090b] dark:text-[#e6edf3]">
                  按相似度排序 ({positioned.length})
                </span>
                {target.type === "school" && positioned.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const strongIds = positioned.filter((n) => n.strong).map((n) => n.id);
                      setSelectedIds(
                        strongIds.length > 0 ? strongIds : positioned.map((n) => n.id)
                      );
                    }}
                    className="text-[11px] text-[#52525b] dark:text-[#79c0ff] hover:underline"
                  >
                    选中高置信异名
                  </button>
                )}
              </div>

              <div className="flex-1 overflow-y-auto divide-y divide-[#f4f4f5] dark:divide-[#1f2630]">
                {positioned.map((n) => {
                  const isSelected = selectedIds.includes(n.id);
                  return (
                    <div
                      key={n.id}
                      onMouseEnter={() => setHoveredId(n.id)}
                      onMouseLeave={() => setHoveredId(null)}
                      className={`flex items-start justify-between gap-2 px-4 py-2.5 text-xs transition-colors ${
                        hoveredId === n.id ? "bg-[#fafafa] dark:bg-[#161b22]" : ""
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
                                ? "border-[#18181b] bg-[#18181b] text-white dark:border-[#58a6ff] dark:bg-[#2f81f7] dark:text-white"
                                : "border-[#d4d4d8] dark:border-[#3b4454]"
                            }`}
                          >
                            {isSelected && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                          </span>
                        ) : (
                          <span className="mt-0.5 text-[#71717a] dark:text-[#8b949e] shrink-0">
                            {n.nodeType === "school" ? (
                              <Building2 className="h-3.5 w-3.5" />
                            ) : (
                              <User className="h-3.5 w-3.5" />
                            )}
                          </span>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-[#09090b] dark:text-[#e6edf3] break-all">
                              {n.title}
                            </span>
                            <span className="shrink-0 font-mono text-[10px] font-semibold text-[#52525b] dark:text-[#79c0ff]">
                              {Math.round(n.score * 100)}%
                            </span>
                          </div>
                          <div className="mt-0.5 font-mono text-[10px] text-[#71717a] dark:text-[#8b949e]">
                            {n.sub}
                          </div>
                          <span
                            className={`mt-1 inline-block rounded px-1.5 py-0.5 text-[10px] ${
                              n.strong
                                ? "bg-[#f4f4f5] dark:bg-[#212833] text-[#18181b] dark:text-[#e6edf3] font-medium"
                                : "border border-[#e4e4e7] dark:border-[#2a323f] text-[#71717a] dark:text-[#8b949e]"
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
                          className="shrink-0 rounded p-1 text-[#71717a] dark:text-[#8b949e] hover:bg-[#f4f4f5] dark:hover:bg-[#212833] hover:text-[#09090b] dark:hover:text-[#e6edf3]"
                        >
                          <Compass className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Bottom Action Bar */}
              <div className="border-t border-[#e4e4e7] dark:border-[#2a323f] bg-[#fafafa] dark:bg-[#161b22] p-3 flex flex-wrap items-center justify-between gap-2">
                {onOpenEntity ? (
                  <button
                    type="button"
                    onClick={handleOpenCurrentEntity}
                    className="inline-flex h-8 items-center gap-1 rounded-md border border-[#e4e4e7] dark:border-[#2a323f] bg-white dark:bg-[#0d1117] px-2.5 text-xs font-medium text-[#3f3f46] dark:text-[#79c0ff] hover:border-[#18181b] dark:hover:border-[#58a6ff]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    实体主页
                  </button>
                ) : (
                  <span className="font-mono text-[11px] text-[#71717a] dark:text-[#8b949e]">
                    {target.type === "school"
                      ? `已选 ${selectedIds.length + 1} 所学校`
                      : activePerson?.mergeReason || "点击节点可跳转"}
                  </span>
                )}
                <button
                  type="button"
                  onClick={handleMergeSearch}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-[#18181b] dark:bg-[#2f81f7] px-3 text-xs font-medium text-white hover:opacity-90 transition-opacity"
                >
                  <Search className="h-3.5 w-3.5" />
                  {selectedIds.length > 0
                    ? `合并检索 (${selectedIds.length + 1})`
                    : "检索当前实体"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
