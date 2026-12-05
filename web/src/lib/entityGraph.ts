import type { RecordRow, SchoolTuple, SubjectId } from "../types/data";
import { duckEngine } from "./duckdb";

const PROVINCE_PREFIXES = [
  "黑龙江省", "内蒙古自治区", "新疆维吾尔自治区", "广西壮族自治区", "宁夏回族自治区", "西藏自治区",
  "北京市", "天津市", "上海市", "重庆市",
  "河北省", "山西省", "辽宁省", "吉林省", "江苏省", "浙江省", "安徽省", "福建省", "江西省",
  "山东省", "河南省", "湖北省", "湖南省", "广东省", "海南省", "四川省", "贵州省", "云南省",
  "陕西省", "甘肃省", "青海省", "台湾省",
  "黑龙江", "内蒙古", "新疆", "广西", "宁夏", "西藏",
  "北京", "天津", "上海", "重庆", "河北", "山西", "辽宁", "吉林", "江苏", "浙江", "安徽",
  "福建", "江西", "山东", "河南", "湖北", "湖南", "广东", "海南", "四川", "贵州", "云南",
  "陕西", "甘肃", "青海", "香港", "澳门",
];

const BRANCH_KEYWORDS = [
  "分校", "校区", "实验学校", "外国语学校", "附属学校", "教育集团", "书院",
  "国际部", "国际学校", "朝阳", "通州", "翠微", "航天城", "三亚", "白马湖", "钱江", "树兰", "台州",
];

const GENERIC_SCHOOL_RE =
  /^(第?[一二三四五六七八九十百0-9]+(中|中学|中学校|高级中学|完全中学|初级中学|实验中学|外国语学校)|实验中学|实验高级中学|高级中学|外国语学校|外国语中学|示范性高中|中学|附属中学|附中|师范大学附属中学|师范大学附中|师范大学第一附属中学|师范大学第二附属中学|大学附属中学|大学附中|师大附中)$/;

export function normalizeSchoolName(raw: string): string {
  let s = raw.trim().replace(/\s+/g, "");
  s = s.replace(/（/g, "(").replace(/）/g, ")");
  s = s.replace(/\([^)]*\)/g, "");
  for (const p of PROVINCE_PREFIXES) {
    if (s.startsWith(p) && s.length - p.length >= 3) {
      const rem = s.slice(p.length);
      if (!GENERIC_SCHOOL_RE.test(rem)) {
        s = rem;
      }
      break;
    }
  }
  const m = s.match(/^[\u4e00-\u9fa5]{2,3}[市区县]/);
  if (m && s.length - m[0].length >= 3) {
    const rem = s.slice(m[0].length);
    if (!GENERIC_SCHOOL_RE.test(rem)) {
      s = rem;
    }
  }
  s = s.replace(/^([\u4e00-\u9fa5]{2,3})市(第?[一二三四五六七八九十]|实验|外国语|高级)/, "$1$2");
  return s;
}

function schoolCoreStem(norm: string): string {
  return norm
    .replace(/高级中学|完全中学|初级中学|附属中学|实验中学|外国语中学|第一中学|第二中学|第三中学|中学|附中|一中|二中|三中/g, "")
    .trim();
}

function bigrams(s: string): Set<string> {
  const set = new Set<string>();
  for (let i = 0; i < s.length - 1; i++) {
    set.add(s.slice(i, i + 2));
  }
  return set;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter += 1;
  return inter / (a.size + b.size - inter);
}

export type SchoolRelationKind = "alias" | "branch" | "cooccur" | "similar";

export interface RelatedSchoolNode {
  school: string;
  region: string;
  count: number;
  kind: SchoolRelationKind;
  score: number;
  label: string;
  sharedStudents?: number;
}

export function findRelatedSchools(
  targetSchool: string,
  targetRegion: string,
  allSchools: SchoolTuple[],
  limit = 14
): RelatedSchoolNode[] {
  const targetNorm = normalizeSchoolName(targetSchool);
  const targetStem = schoolCoreStem(targetNorm);
  const targetBi = bigrams(targetNorm);
  const targetHasBranch = BRANCH_KEYWORDS.some((kw) => targetSchool.includes(kw));

  const results: RelatedSchoolNode[] = [];

  for (let i = 0; i < allSchools.length; i++) {
    const [school, count, region] = allSchools[i];
    if (school === targetSchool) continue;

    const norm = normalizeSchoolName(school);
    const sameRegion = Boolean(targetRegion && region && targetRegion === region);
    const hasBranch = BRANCH_KEYWORDS.some((kw) => school.includes(kw));

    // 1. Exact normalized match -> high-confidence alias
    if (norm === targetNorm && norm.length >= 3) {
      results.push({
        school,
        region,
        count,
        kind: sameRegion || !targetRegion || !region ? "alias" : "similar",
        score: sameRegion ? 1.0 : 0.78,
        label: sameRegion ? "同省异名" : "同名异地",
      });
      continue;
    }

    // 2. Prefix/suffix containment (e.g., 宁波镇海中学 vs 镇海中学, 人大附中 vs 中国人民大学附属中学)
    const contains =
      (norm.length >= 3 && targetNorm.includes(norm)) ||
      (targetNorm.length >= 3 && norm.includes(targetNorm));

    if (contains) {
      const diffHasBranch = hasBranch !== targetHasBranch;
      if (sameRegion && !diffHasBranch && Math.abs(norm.length - targetNorm.length) <= 4) {
        results.push({
          school,
          region,
          count,
          kind: "alias",
          score: 0.92,
          label: "同省简称/全称",
        });
      } else {
        results.push({
          school,
          region,
          count,
          kind: "branch",
          score: sameRegion ? 0.76 : 0.55,
          label: diffHasBranch ? "分校 / 集团校" : "高度相似",
        });
      }
      continue;
    }

    // 3. Same core stem in same region (e.g. 镇海中学 vs 镇海蛟川书院)
    if (sameRegion && targetStem.length >= 2 && norm.includes(targetStem)) {
      const sim = jaccard(targetBi, bigrams(norm));
      if (sim >= 0.22) {
        results.push({
          school,
          region,
          count,
          kind: "branch",
          score: 0.52 + sim * 0.3,
          label: "同地区关联校",
        });
        continue;
      }
    }

    // 4. General bigram similarity (same region prioritized)
    if (sameRegion && Math.abs(norm.length - targetNorm.length) <= 5) {
      const sim = jaccard(targetBi, bigrams(norm));
      if (sim >= 0.45) {
        results.push({
          school,
          region,
          count,
          kind: "similar",
          score: sim * 0.8,
          label: `名称相似 ${Math.round(sim * 100)}%`,
        });
      }
    }
  }

  return results
    .sort((a, b) => {
      if (Math.abs(b.score - a.score) > 0.05) return b.score - a.score;
      return b.count - a.count;
    })
    .slice(0, limit);
}

/** Query DuckDB for schools sharing contestants with targetSchool (same name + same region). */
export async function fetchSchoolCoOccurrence(
  targetSchool: string,
  targetRegion: string
): Promise<{ school: string; region: string; shared: number; total: number }[]> {
  const esc = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const regionFilter = targetRegion ? `AND r2.region = ${esc(targetRegion)}` : "";
  const sql = `
    WITH target_people AS (
      SELECT DISTINCT name, region
      FROM records
      WHERE school = ${esc(targetSchool)}
        AND name IS NOT NULL AND TRIM(name) <> ''
    )
    SELECT
      r2.school AS school,
      MAX(r2.region) AS region,
      COUNT(DISTINCT r2.name) AS shared,
      COUNT(*) AS total
    FROM records AS r2
    JOIN target_people AS tp
      ON r2.name = tp.name AND (tp.region IS NULL OR r2.region = tp.region)
    WHERE r2.school IS NOT NULL
      AND r2.school <> ${esc(targetSchool)}
      ${regionFilter}
    GROUP BY r2.school
    HAVING COUNT(DISTINCT r2.name) >= 3
    ORDER BY shared DESC
    LIMIT 8;
  `;
  const res = await duckEngine.query(sql);
  return res.rows.map((r) => ({
    school: String(r.school),
    region: String(r.region || ""),
    shared: Number(r.shared || 0),
    total: Number(r.total || 0),
  }));
}

export type PersonRelationKind = "school_segment" | "likely_same" | "teammate";

export interface PersonSchoolSegment {
  school: string;
  normSchool: string;
  region: string;
  minYear: number | null;
  maxYear: number | null;
  count: number;
}

export interface PersonCluster {
  key: string;
  name: string;
  region: string;
  school: string;
  schools: string[];
  segments: PersonSchoolSegment[];
  normSchool: string;
  subjects: SubjectId[];
  minYear: number | null;
  maxYear: number | null;
  cohort: number | null; // Estimated high-school graduation year
  mergeReason: string | null;
  records: RecordRow[];
}

export interface RelatedPersonNode {
  id: string;
  title: string;
  sub: string;
  kind: PersonRelationKind;
  label: string;
  score: number;
  rawSchool?: string;
  rawRegion?: string;
  rawName?: string;
  cluster?: PersonCluster;
}

/** Query DuckDB for top teammates who appeared in the same notices & same school as this person. */
export async function fetchPersonTeammates(
  person: PersonCluster,
  limit = 7
): Promise<{ name: string; school: string; region: string; sharedNotices: number }[]> {
  const noticeIds = Array.from(new Set(person.records.map((r) => r.notice_id)));
  const realSchools = person.schools.filter((s) => s && s !== "未注明学校");
  if (noticeIds.length === 0 || realSchools.length === 0) return [];

  const esc = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const idList = noticeIds.slice(0, 40).join(", ");
  const schoolList = realSchools.map(esc).join(", ");
  const minShared = noticeIds.length >= 3 ? 2 : 1;

  const sql = `
    SELECT
      r.name AS name,
      MAX(r.school) AS school,
      MAX(r.region) AS region,
      COUNT(DISTINCT r.notice_id) AS shared_notices
    FROM records AS r
    WHERE r.notice_id IN (${idList})
      AND r.school IN (${schoolList})
      AND r.name IS NOT NULL
      AND TRIM(r.name) <> ''
      AND r.name <> ${esc(person.name)}
    GROUP BY r.name
    HAVING COUNT(DISTINCT r.notice_id) >= ${minShared}
    ORDER BY shared_notices DESC, COUNT(*) DESC
    LIMIT ${limit};
  `;
  const res = await duckEngine.query(sql);
  return res.rows.map((r) => ({
    name: String(r.name),
    school: String(r.school || ""),
    region: String(r.region || ""),
    sharedNotices: Number(r.shared_notices || 0),
  }));
}

function estimateCohort(year: number | null, grade: string | null): number | null {
  if (!year || !grade) return null;
  const g = grade.trim();
  if (/高三|12年级|十二年级/.test(g)) return year + 1;
  if (/高二|11年级|十一年级/.test(g)) return year + 2;
  if (/高一|10年级|十年级/.test(g)) return year + 3;
  if (/初三|九年级|9年级/.test(g)) return year + 4;
  if (/初二|八年级|8年级/.test(g)) return year + 5;
  if (/初一|七年级|7年级/.test(g)) return year + 6;
  return null;
}

function buildClusterFromRecords(
  recs: RecordRow[],
  idx: number,
  mergeReason: string | null = null
): PersonCluster {
  const sortedDesc = [...recs].sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
  const name = (sortedDesc[0].name || sortedDesc[0].participant_code || "未知").trim();
  const region =
    sortedDesc.find((x) => x.region && x.region.trim())?.region?.trim() || "未知地区";
  const primarySchool =
    sortedDesc.find((x) => x.school && x.school.trim())?.school?.trim() || "未注明学校";
  const normSchool =
    primarySchool !== "未注明学校" ? normalizeSchoolName(primarySchool) : "未注明学校";

  // Build chronological school segments
  const segMap = new Map<string, PersonSchoolSegment>();
  for (const r of recs) {
    const sc = r.school?.trim() || "未注明学校";
    const ns = sc !== "未注明学校" ? normalizeSchoolName(sc) : "未注明学校";
    const reg = r.region?.trim() || region;
    const seg = segMap.get(ns);
    if (!seg) {
      segMap.set(ns, {
        school: sc,
        normSchool: ns,
        region: reg,
        minYear: r.year,
        maxYear: r.year,
        count: 1,
      });
    } else {
      seg.count += 1;
      if (sc.length > seg.school.length && sc !== "未注明学校") seg.school = sc;
      if (r.year !== null) {
        if (seg.minYear === null || r.year < seg.minYear) seg.minYear = r.year;
        if (seg.maxYear === null || r.year > seg.maxYear) seg.maxYear = r.year;
      }
    }
  }

  const segments = Array.from(segMap.values()).sort(
    (a, b) => (a.minYear ?? 9999) - (b.minYear ?? 9999)
  );
  const schools = segments.map((s) => s.school).filter((s) => s !== "未注明学校");

  const years = recs.map((x) => x.year).filter((y): y is number => y !== null);
  const cohorts = recs
    .map((x) => estimateCohort(x.year, x.grade))
    .filter((c): c is number => c !== null);
  const subjects = Array.from(new Set(recs.map((x) => x.subject)));

  return {
    key: `${name}::${region}::${normSchool}::${idx}`,
    name,
    region,
    school: primarySchool,
    schools: schools.length > 0 ? schools : ["未注明学校"],
    segments,
    normSchool,
    subjects,
    minYear: years.length ? Math.min(...years) : null,
    maxYear: years.length ? Math.max(...years) : null,
    cohort: cohorts.length
      ? Math.round(cohorts.reduce((a, b) => a + b, 0) / cohorts.length)
      : null,
    mergeReason,
    records: sortedDesc,
  };
}

function shouldHighConfidenceMerge(a: PersonCluster, b: PersonCluster): string | null {
  if (a.name !== b.name) return null;

  const minY = Math.min(a.minYear ?? 9999, b.minYear ?? 9999);
  const maxY = Math.max(a.maxYear ?? 0, b.maxYear ?? 0);
  if (minY < 9999 && maxY > 0 && maxY - minY > 6) return null;

  const sameRegion =
    a.region !== "未知地区" && b.region !== "未知地区" && a.region === b.region;
  const oneMissingRegion = a.region === "未知地区" || b.region === "未知地区";
  const sameNormSchool =
    a.normSchool !== "未注明学校" &&
    b.normSchool !== "未注明学校" &&
    a.normSchool === b.normSchool;

  // Rule 1: Exact same normalized school (even if one record lacked region, e.g., IMO/national team)
  if (sameNormSchool && (sameRegion || oneMissingRegion)) {
    return "同校异名 / 缺省地区补全";
  }

  if (!sameRegion) return null;

  const cohortMatch =
    a.cohort !== null && b.cohort !== null && Math.abs(a.cohort - b.cohort) <= 1;
  const cohortConflict =
    a.cohort !== null && b.cohort !== null && Math.abs(a.cohort - b.cohort) >= 2;
  if (cohortConflict) return null;

  const spanGap =
    a.minYear !== null && b.minYear !== null && a.maxYear !== null && b.maxYear !== null
      ? Math.max(0, Math.max(a.minYear, b.minYear) - Math.min(a.maxYear, b.maxYear))
      : 99;
  const sharedSubject = a.subjects.some((s) => b.subjects.includes(s));

  // Rule 2: Same province + matching graduation cohort (strong middle->high school or transfer signal)
  if (cohortMatch) {
    return `同省同届（约 ${a.cohort} 届）`;
  }

  // Rule 3: Same province + same subject + continuous years (gap <= 1) -> high-confidence progression
  if (sharedSubject && spanGap <= 1) {
    return "同省同学科连续升学/转校";
  }

  return null;
}

/**
 * High-confidence person clustering:
 * 1) Base group by (name, region, normalized school) split on >6-year gaps
 * 2) Union-Find high-confidence merge for same-province cohort/subject-continuous progressions
 */
export function clusterPersonRecords(rows: RecordRow[]): PersonCluster[] {
  const buckets = new Map<string, RecordRow[]>();
  for (const r of rows) {
    const name = (r.name || r.participant_code || "未知").trim();
    const region = (r.region || "未知地区").trim();
    const normSchool = r.school ? normalizeSchoolName(r.school) : "未注明学校";
    const key = `${name}::${region}::${normSchool}`;
    const arr = buckets.get(key) || [];
    arr.push(r);
    buckets.set(key, arr);
  }

  const baseClusters: PersonCluster[] = [];
  for (const [, list] of buckets) {
    const sorted = [...list].sort((a, b) => (a.year ?? 0) - (b.year ?? 0));
    const subGroups: RecordRow[][] = [];
    for (const r of sorted) {
      const lastGroup = subGroups[subGroups.length - 1];
      if (!lastGroup) {
        subGroups.push([r]);
      } else {
        const lastYear = lastGroup[lastGroup.length - 1].year;
        if (r.year !== null && lastYear !== null && Math.abs(r.year - lastYear) > 6) {
          subGroups.push([r]);
        } else {
          lastGroup.push(r);
        }
      }
    }
    subGroups.forEach((recs, idx) => {
      baseClusters.push(buildClusterFromRecords(recs, idx));
    });
  }

  // Union-Find high-confidence merge among clusters of the same name
  const n = baseClusters.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const reasons = new Map<number, Set<string>>();
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const ri = find(i);
      const rj = find(j);
      if (ri === rj) continue;
      const reason = shouldHighConfidenceMerge(baseClusters[i], baseClusters[j]);
      if (reason) {
        parent[rj] = ri;
        const set = reasons.get(ri) || new Set<string>();
        set.add(reason);
        const setJ = reasons.get(rj);
        if (setJ) for (const r of setJ) set.add(r);
        reasons.set(ri, set);
      }
    }
  }

  const mergedGroups = new Map<number, RecordRow[]>();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    const arr = mergedGroups.get(root) || [];
    arr.push(...baseClusters[i].records);
    mergedGroups.set(root, arr);
  }

  const finalClusters: PersonCluster[] = [];
  let idx = 0;
  for (const [root, recs] of mergedGroups) {
    const reasonSet = reasons.get(root);
    const reasonText = reasonSet ? Array.from(reasonSet).slice(0, 2).join(" · ") : null;
    finalClusters.push(buildClusterFromRecords(recs, idx++, reasonText));
  }

  return finalClusters.sort((a, b) => {
    if (b.records.length !== a.records.length) return b.records.length - a.records.length;
    return (b.maxYear ?? 0) - (a.maxYear ?? 0);
  });
}

export function buildRelatedPersons(
  focus: PersonCluster,
  allClusters: PersonCluster[],
  teammates: { name: string; school: string; region: string; sharedNotices: number }[] = [],
  limit = 12
): RelatedPersonNode[] {
  const nodes: RelatedPersonNode[] = [];

  // 1. Always show this person's real school(s) / merged school progression
  for (const seg of focus.segments) {
    if (seg.school === "未注明学校") continue;
    const span =
      seg.minYear === seg.maxYear
        ? `${seg.minYear ?? "—"}`
        : `${seg.minYear}–${seg.maxYear}`;
    nodes.push({
      id: `school::${seg.normSchool}`,
      title: seg.school,
      sub: `${seg.region} · ${span} · ${seg.count} 条`,
      kind: "school_segment",
      label: focus.segments.length > 1 ? `升学轨迹 (${span})` : "就读学校",
      score: 1.0,
      rawSchool: seg.school,
      rawRegion: seg.region,
    });
  }

  // 2. ONLY connect ambiguous same-province candidates (never connect unrelated cross-province homonyms!)
  for (const c of allClusters) {
    if (c.key === focus.key) continue;
    const sameRegion =
      focus.region !== "未知地区" && c.region !== "未知地区" && focus.region === c.region;
    if (!sameRegion) continue;

    const minA = focus.minYear ?? 0;
    const maxA = focus.maxYear ?? 0;
    const minB = c.minYear ?? 0;
    const maxB = c.maxYear ?? 0;
    const spanGap =
      minA && minB
        ? Math.max(0, Math.max(minA, minB) - Math.min(maxA, maxB))
        : 99;
    if (spanGap > 3) continue;

    const span =
      c.minYear === c.maxYear ? `${c.minYear ?? "—"}` : `${c.minYear}–${c.maxYear}`;
    nodes.push({
      id: `cand::${c.key}`,
      title: c.schools.join(" / "),
      sub: `${c.region} · ${span} · ${c.records.length} 条`,
      kind: "likely_same",
      label: `同省疑似同一人（差 ${spanGap} 年）`,
      score: 0.85,
      rawSchool: c.school,
      rawRegion: c.region,
      cluster: c,
    });
  }

  // 3. Same-school co-occurring teammates (real social/competition graph!)
  for (const tm of teammates) {
    nodes.push({
      id: `tm::${tm.name}`,
      title: tm.name,
      sub: `${tm.school}`,
      kind: "teammate",
      label: `同校同榜 ${tm.sharedNotices} 次`,
      score: 0.65 + Math.min(0.2, tm.sharedNotices * 0.03),
      rawName: tm.name,
      rawSchool: tm.school,
      rawRegion: tm.region,
    });
  }

  return nodes.sort((a, b) => b.score - a.score).slice(0, limit);
}
