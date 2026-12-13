import type { SearchFilters, SortKey, SubjectId } from "../types/data";

export const DEFAULT_FILTERS: SearchFilters = {
  name: "",
  nameMode: "exact",
  school: "",
  schoolExact: false,
  schools: [],
  participantCode: "",
  subjects: [],
  yearMin: "",
  yearMax: "",
  regions: [],
  awardLevels: [],
  series: [],
  stages: [],
  resultKeyword: "",
  grade: "",
  scoreMin: "",
  scoreMax: "",
  rankMax: "",
  publicationStatuses: [],
  provenances: [],
  sort: "points_desc",
  pageSize: 100,
  page: 1,
};

function esc(str: string): string {
  return `'${str.replace(/'/g, "''")}'`;
}

function escLike(str: string): string {
  return str.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

function inList(values: string[]): string {
  return `(${values.map(esc).join(", ")})`;
}

export function buildWhereClauses(f: SearchFilters): string[] {
  const clauses: string[] = [];

  const name = f.name.trim();
  if (name) {
    if (f.nameMode === "exact") {
      clauses.push(`name = ${esc(name)}`);
    } else if (f.nameMode === "prefix") {
      clauses.push(`name LIKE ${esc(escLike(name) + "%")} ESCAPE '\\'`);
    } else if (f.nameMode === "contains") {
      clauses.push(`name LIKE ${esc("%" + escLike(name) + "%")} ESCAPE '\\'`);
    } else {
      clauses.push(
        `/* 注意：SQLite 不支持客户端 ${f.nameMode}（拼音/模糊）匹配，已退化为 LIKE */ name LIKE ${esc("%" + escLike(name) + "%")} ESCAPE '\\'`
      );
    }
  }

  if (f.schools.length > 0) {
    clauses.push(`school IN ${inList(f.schools)}`);
  } else {
    const school = f.school.trim();
    if (school) {
      if (f.schoolExact) {
        clauses.push(`school = ${esc(school)}`);
      } else {
        clauses.push(`school LIKE ${esc("%" + escLike(school) + "%")} ESCAPE '\\'`);
      }
    }
  }

  const code = f.participantCode.trim();
  if (code) {
    clauses.push(`participant_code LIKE ${esc(escLike(code) + "%")} ESCAPE '\\'`);
  }

  if (f.subjects.length > 0 && f.subjects.length < 5) {
    clauses.push(`subject IN ${inList(f.subjects)}`);
  }

  const yMin = parseInt(f.yearMin, 10);
  if (!Number.isNaN(yMin)) {
    clauses.push(`year >= ${yMin}`);
  }
  const yMax = parseInt(f.yearMax, 10);
  if (!Number.isNaN(yMax)) {
    clauses.push(`year <= ${yMax}`);
  }

  if (f.regions.length > 0) {
    clauses.push(`region IN ${inList(f.regions)}`);
  }

  if (f.awardLevels.length > 0) {
    const nums = f.awardLevels.filter((v) => v !== "none").map((v) => parseInt(v, 10));
    const includeNull = f.awardLevels.includes("none");
    const parts: string[] = [];
    if (nums.length > 0) parts.push(`award_level IN (${nums.join(", ")})`);
    if (includeNull) parts.push(`award_level IS NULL`);
    if (parts.length > 0) clauses.push(`(${parts.join(" OR ")})`);
  }

  if (f.series.length > 0) {
    clauses.push(`series IN ${inList(f.series)}`);
  }

  if (f.stages.length > 0) {
    clauses.push(`stage IN ${inList(f.stages)}`);
  }

  const resKw = f.resultKeyword.trim();
  if (resKw) {
    const pat = esc("%" + escLike(resKw) + "%");
    clauses.push(`(result LIKE ${pat} ESCAPE '\\' OR province_award LIKE ${pat} ESCAPE '\\')`);
  }

  const grade = f.grade.trim();
  if (grade) {
    clauses.push(`grade LIKE ${esc("%" + escLike(grade) + "%")} ESCAPE '\\'`);
  }

  const sMin = parseFloat(f.scoreMin);
  if (!Number.isNaN(sMin)) {
    clauses.push(`score >= ${sMin}`);
  }
  const sMax = parseFloat(f.scoreMax);
  if (!Number.isNaN(sMax)) {
    clauses.push(`score <= ${sMax}`);
  }

  const rMax = parseInt(f.rankMax, 10);
  if (!Number.isNaN(rMax) && rMax > 0) {
    clauses.push(`rank IS NOT NULL AND rank <= ${rMax}`);
  }

  if (f.publicationStatuses.length > 0) {
    clauses.push(`publication_status IN ${inList(f.publicationStatuses)}`);
  }

  if (f.provenances.length > 0) {
    clauses.push(`provenance IN ${inList(f.provenances)}`);
  }

  return clauses;
}

function buildOrderBy(sort: SortKey): string {
  switch (sort) {
    case "points_desc":
      return "/* 注：完整积分含赛事权重与时间衰减，此处按奖项等级近似排序 */ award_level ASC NULLS LAST, year DESC NULLS LAST, rank ASC NULLS LAST";
    case "year_asc":
      return "year ASC NULLS LAST, award_level ASC NULLS LAST, rank ASC NULLS LAST";
    case "rank_asc":
      return "rank ASC NULLS LAST, year DESC NULLS LAST, award_level ASC NULLS LAST";
    case "score_desc":
      return "score DESC NULLS LAST, year DESC NULLS LAST, award_level ASC NULLS LAST";
    case "name_asc":
      return "name ASC NULLS LAST, year DESC NULLS LAST";
    case "year_desc":
    default:
      return "year DESC NULLS LAST, award_level ASC NULLS LAST, rank ASC NULLS LAST, notice_id DESC, row_number ASC";
  }
}

export function buildSearchQueries(f: SearchFilters): {
  readableSql: string;
} {
  const clauses = buildWhereClauses(f);
  const viewWhere = clauses.length > 0 ? `WHERE ${clauses.join("\n  AND ")}` : "";
  const viewOrder = buildOrderBy(f.sort);
  const offset = Math.max(0, (f.page - 1) * f.pageSize);
  const limitClause = offset > 0 ? `LIMIT ${f.pageSize} OFFSET ${offset}` : `LIMIT ${f.pageSize}`;

  const readableSql = `SELECT
  year, subject, series, name, region, school, grade,
  result, award_level, score, rank, participant_code,
  notice_title, provenance
FROM record_provenance
${viewWhere}
ORDER BY ${viewOrder}
${limitClause};`.replace(/\n\n+/g, "\n");

  return { readableSql };
}

export function hasActiveFilters(f: SearchFilters): boolean {
  return (
    f.name.trim() !== "" ||
    f.school.trim() !== "" ||
    f.schools.length > 0 ||
    f.participantCode.trim() !== "" ||
    f.subjects.length > 0 ||
    f.yearMin.trim() !== "" ||
    f.yearMax.trim() !== "" ||
    f.regions.length > 0 ||
    f.awardLevels.length > 0 ||
    f.series.length > 0 ||
    f.stages.length > 0 ||
    f.resultKeyword.trim() !== "" ||
    f.grade.trim() !== "" ||
    f.scoreMin.trim() !== "" ||
    f.scoreMax.trim() !== "" ||
    f.rankMax.trim() !== "" ||
    f.publicationStatuses.length > 0 ||
    f.provenances.length > 0
  );
}

export function countAdvancedFilters(f: SearchFilters): number {
  let n = 0;
  if (f.series.length > 0) n += 1;
  if (f.stages.length > 0) n += 1;
  if (f.resultKeyword.trim()) n += 1;
  if (f.grade.trim()) n += 1;
  if (f.scoreMin.trim() || f.scoreMax.trim()) n += 1;
  if (f.rankMax.trim()) n += 1;
  if (f.publicationStatuses.length > 0) n += 1;
  if (f.provenances.length > 0) n += 1;
  return n;
}

export function filtersToSearchParams(f: SearchFilters): URLSearchParams {
  const p = new URLSearchParams();
  if (f.name) p.set("name", f.name);
  if (f.nameMode !== "exact") p.set("nameMode", f.nameMode);
  if (f.school) p.set("school", f.school);
  if (f.schoolExact) p.set("schoolExact", "1");
  if (f.schools.length) p.set("schools", f.schools.join("|"));
  if (f.participantCode) p.set("code", f.participantCode);
  if (f.subjects.length) p.set("subjects", f.subjects.join(","));
  if (f.yearMin) p.set("yMin", f.yearMin);
  if (f.yearMax) p.set("yMax", f.yearMax);
  if (f.regions.length) p.set("regions", f.regions.join(","));
  if (f.awardLevels.length) p.set("awards", f.awardLevels.join(","));
  if (f.series.length) p.set("series", f.series.join(","));
  if (f.stages.length) p.set("stages", f.stages.join(","));
  if (f.resultKeyword) p.set("res", f.resultKeyword);
  if (f.grade) p.set("grade", f.grade);
  if (f.scoreMin) p.set("sMin", f.scoreMin);
  if (f.scoreMax) p.set("sMax", f.scoreMax);
  if (f.rankMax) p.set("rMax", f.rankMax);
  if (f.publicationStatuses.length) p.set("pub", f.publicationStatuses.join(","));
  if (f.provenances.length) p.set("prov", f.provenances.join(","));
  if (f.sort !== "points_desc") p.set("sort", f.sort);
  if (f.page > 1) p.set("page", String(f.page));
  return p;
}

export function searchParamsToFilters(p: URLSearchParams): SearchFilters {
  const split = (k: string): string[] =>
    (p.get(k) || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

  const nm = p.get("nameMode");
  const sort = p.get("sort") as SortKey | null;

  return {
    ...DEFAULT_FILTERS,
    name: p.get("name") || "",
    nameMode:
      nm === "prefix" ||
      nm === "contains" ||
      nm === "initials" ||
      nm === "pinyin" ||
      nm === "fuzzy"
        ? nm
        : "exact",
    school: p.get("school") || "",
    schoolExact: p.get("schoolExact") === "1",
    schools: (p.get("schools") || "")
      .split("|")
      .map((s) => s.trim())
      .filter(Boolean),
    participantCode: p.get("code") || "",
    subjects: split("subjects") as SubjectId[],
    yearMin: p.get("yMin") || "",
    yearMax: p.get("yMax") || "",
    regions: split("regions"),
    awardLevels: split("awards"),
    series: split("series"),
    stages: split("stages"),
    resultKeyword: p.get("res") || "",
    grade: p.get("grade") || "",
    scoreMin: p.get("sMin") || "",
    scoreMax: p.get("sMax") || "",
    rankMax: p.get("rMax") || "",
    publicationStatuses: split("pub"),
    provenances: split("prov"),
    sort:
      sort &&
      ["points_desc", "year_desc", "year_asc", "rank_asc", "score_desc", "name_asc"].includes(sort)
        ? sort
        : "points_desc",
    page: Math.max(1, parseInt(p.get("page") || "1", 10) || 1),
  };
}
