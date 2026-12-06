import type { RecordRow, SearchFilters, SortKey, SubjectId } from "../types/data";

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

export function buildSourceTable(subjects: SubjectId[]): string {
  if (subjects.length === 0 || subjects.length === 5) {
    return "records";
  }
  const files = subjects.map((s) => `'records_${s}.parquet'`).join(", ");
  return `read_parquet([${files}])`;
}

export function buildWhereClauses(f: SearchFilters): string[] {
  const clauses: string[] = [];

  const name = f.name.trim();
  if (name) {
    if (f.nameMode === "exact") {
      clauses.push(`r.name = ${esc(name)}`);
    } else if (f.nameMode === "prefix") {
      clauses.push(`r.name LIKE ${esc(escLike(name) + "%")} ESCAPE '\\'`);
    } else if (f.nameMode === "contains") {
      clauses.push(`r.name LIKE ${esc("%" + escLike(name) + "%")} ESCAPE '\\'`);
    } else {
      clauses.push(`/* 客户端 ${f.nameMode} 匹配 */ r.name LIKE ${esc("%" + escLike(name) + "%")} ESCAPE '\\'`);
    }
  }

  if (f.schools.length > 0) {
    clauses.push(`r.school IN ${inList(f.schools)}`);
  } else {
    const school = f.school.trim();
    if (school) {
      if (f.schoolExact) {
        clauses.push(`r.school = ${esc(school)}`);
      } else {
        clauses.push(`r.school LIKE ${esc("%" + escLike(school) + "%")} ESCAPE '\\'`);
      }
    }
  }

  const code = f.participantCode.trim();
  if (code) {
    clauses.push(`r.participant_code LIKE ${esc(escLike(code) + "%")} ESCAPE '\\'`);
  }

  if (f.subjects.length > 0 && f.subjects.length < 5) {
    clauses.push(`n.subject IN ${inList(f.subjects)}`);
  }

  const yMin = parseInt(f.yearMin, 10);
  if (!Number.isNaN(yMin)) {
    clauses.push(`n.year >= ${yMin}`);
  }
  const yMax = parseInt(f.yearMax, 10);
  if (!Number.isNaN(yMax)) {
    clauses.push(`n.year <= ${yMax}`);
  }

  if (f.regions.length > 0) {
    clauses.push(`r.region IN ${inList(f.regions)}`);
  }

  if (f.awardLevels.length > 0) {
    const nums = f.awardLevels.filter((v) => v !== "none").map((v) => parseInt(v, 10));
    const includeNull = f.awardLevels.includes("none");
    const parts: string[] = [];
    if (nums.length > 0) parts.push(`r.award_level IN (${nums.join(", ")})`);
    if (includeNull) parts.push(`r.award_level IS NULL`);
    if (parts.length > 0) clauses.push(`(${parts.join(" OR ")})`);
  }

  if (f.series.length > 0) {
    clauses.push(`n.series IN ${inList(f.series)}`);
  }

  if (f.stages.length > 0) {
    clauses.push(`n.stage IN ${inList(f.stages)}`);
  }

  const resKw = f.resultKeyword.trim();
  if (resKw) {
    const pat = esc("%" + escLike(resKw) + "%");
    clauses.push(`(r.result LIKE ${pat} ESCAPE '\\' OR r.province_award LIKE ${pat} ESCAPE '\\')`);
  }

  const grade = f.grade.trim();
  if (grade) {
    clauses.push(`r.grade LIKE ${esc("%" + escLike(grade) + "%")} ESCAPE '\\'`);
  }

  const sMin = parseFloat(f.scoreMin);
  if (!Number.isNaN(sMin)) {
    clauses.push(`r.score >= ${sMin}`);
  }
  const sMax = parseFloat(f.scoreMax);
  if (!Number.isNaN(sMax)) {
    clauses.push(`r.score <= ${sMax}`);
  }

  const rMax = parseInt(f.rankMax, 10);
  if (!Number.isNaN(rMax) && rMax > 0) {
    clauses.push(`r.rank IS NOT NULL AND r.rank <= ${rMax}`);
  }

  if (f.publicationStatuses.length > 0) {
    clauses.push(`n.publication_status IN ${inList(f.publicationStatuses)}`);
  }

  if (f.provenances.length > 0) {
    clauses.push(`s.provenance IN ${inList(f.provenances)}`);
  }

  return clauses;
}

function buildOrderBy(sort: SortKey): string {
  switch (sort) {
    case "points_desc":
      return "r.award_level ASC NULLS LAST, n.year DESC NULLS LAST, r.rank ASC NULLS LAST";
    case "year_asc":
      return "n.year ASC NULLS LAST, r.award_level ASC NULLS LAST, r.rank ASC NULLS LAST";
    case "rank_asc":
      return "r.rank ASC NULLS LAST, n.year DESC NULLS LAST, r.award_level ASC NULLS LAST";
    case "score_desc":
      return "r.score DESC NULLS LAST, n.year DESC NULLS LAST, r.award_level ASC NULLS LAST";
    case "name_asc":
      return "r.name ASC NULLS LAST, n.year DESC NULLS LAST";
    case "year_desc":
    default:
      return "n.year DESC NULLS LAST, r.award_level ASC NULLS LAST, r.rank ASC NULLS LAST, r.notice_id DESC, r.row_number ASC";
  }
}

export function buildSearchQueries(f: SearchFilters): {
  countSql: string;
  dataSql: string;
  readableSql: string;
} {
  const srcTable = buildSourceTable(f.subjects);
  const clauses = buildWhereClauses(f);
  const where = clauses.length > 0 ? `WHERE ${clauses.join("\n  AND ")}` : "";
  const orderBy = buildOrderBy(f.sort);
  const offset = Math.max(0, (f.page - 1) * f.pageSize);
  const needsNoticeSources = f.provenances.length > 0;

  // Filter records (+ notices, and notice_sources only if provenance is filtered)
  // BEFORE joining source_files on just the paginated page rows -> 5-10x faster.
  const filterFrom = needsNoticeSources
    ? `FROM ${srcTable} AS r
JOIN notices AS n ON n.id = r.notice_id
JOIN notice_sources AS s ON s.notice_id = r.notice_id AND s.source_index = r.source_index`
    : `FROM ${srcTable} AS r
JOIN notices AS n ON n.id = r.notice_id`;

  const countSql = `SELECT COUNT(*) AS total\n${filterFrom}\n${where};`;

  const dataSql = `WITH matched AS (
  SELECT
    r.notice_id,
    r.row_number,
    r.source_index,
    r.source_file_id,
    r.name,
    r.region,
    r.school,
    r.grade,
    r.result,
    r.award_level,
    r.score,
    r.rank,
    r.province_award,
    r.participant_code,
    n.subject,
    n.series,
    n.year,
    n.stage,
    n.title AS notice_title,
    n.url AS notice_url,
    n.publication_status
  ${filterFrom}
  ${where}
  ORDER BY ${orderBy}
  LIMIT ${f.pageSize} OFFSET ${offset}
)
SELECT
  m.*,
  s.provenance,
  s.reprint_url,
  s.related_notice_url,
  s.source_note,
  f.url AS source_url,
  f.archive_member,
  f.processing_method,
  f.processing_note
FROM matched AS m
JOIN notice_sources AS s ON s.notice_id = m.notice_id AND s.source_index = m.source_index
JOIN source_files AS f ON f.id = m.source_file_id;`;

  // Clean user-facing SQL using the standard record_provenance view for SQL Workbench
  const viewWhere =
    clauses.length > 0
      ? `WHERE ${clauses
          .map((c) => c.replace(/\b[rnsf]\./g, ""))
          .join("\n  AND ")}`
      : "";
  const viewOrder = orderBy.replace(/\b[rnsf]\./g, "");
  const readableSql = `SELECT
  year, subject, series, name, region, school, grade,
  result, award_level, score, rank, participant_code,
  notice_title, provenance
FROM record_provenance
${viewWhere}
ORDER BY ${viewOrder}
LIMIT ${f.pageSize};`.replace(/\n\n+/g, "\n");

  return { countSql, dataSql, readableSql };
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

export interface PersonGroup {
  key: string;
  name: string;
  region: string;
  school: string;
  subjects: SubjectId[];
  minYear: number | null;
  maxYear: number | null;
  records: RecordRow[];
}

export function groupRecordsByPerson(rows: RecordRow[]): PersonGroup[] {
  const map = new Map<string, PersonGroup>();
  for (const r of rows) {
    const name = (r.name || r.participant_code || "未知").trim();
    const region = (r.region || "未知地区").trim();
    const school = (r.school || "未注明学校").trim();
    const key = `${name}::${region}::${school}`;
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        name,
        region,
        school,
        subjects: [],
        minYear: r.year,
        maxYear: r.year,
        records: [],
      };
      map.set(key, group);
    }
    group.records.push(r);
    if (!group.subjects.includes(r.subject)) {
      group.subjects.push(r.subject);
    }
    if (r.year !== null) {
      if (group.minYear === null || r.year < group.minYear) group.minYear = r.year;
      if (group.maxYear === null || r.year > group.maxYear) group.maxYear = r.year;
    }
  }
  return Array.from(map.values()).sort((a, b) => {
    if (b.records.length !== a.records.length) return b.records.length - a.records.length;
    return (b.maxYear ?? 0) - (a.maxYear ?? 0);
  });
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
