import type { RecordRow, SchoolTuple, SubjectId } from "../types/data";
import { columnarEngine } from "./columnarEngine";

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

const PROVINCE_SHORT = [
  "黑龙江", "内蒙古", "新疆", "广西", "宁夏", "西藏",
  "北京", "天津", "上海", "重庆", "河北", "山西", "辽宁", "吉林", "江苏", "浙江", "安徽",
  "福建", "江西", "山东", "河南", "湖北", "湖南", "广东", "海南", "四川", "贵州", "云南",
  "陕西", "甘肃", "青海", "台湾", "香港", "澳门",
];

const MAJOR_PLACES = [
  ...PROVINCE_SHORT,
  "石家庄", "唐山", "秦皇岛", "邯郸", "邢台", "保定", "张家口", "承德", "沧州", "廊坊", "衡水",
  "太原", "大同", "阳泉", "长治", "晋城", "朔州", "晋中", "运城", "忻州", "临汾", "吕梁",
  "呼和浩特", "包头", "赤峰", "鄂尔多斯", "通辽", "呼伦贝尔",
  "沈阳", "大连", "鞍山", "抚顺", "本溪", "丹东", "锦州", "营口", "阜新", "辽阳", "盘锦", "铁岭", "朝阳", "葫芦岛",
  "长春", "吉林", "四平", "辽源", "通化", "白山", "松原", "白城", "延边",
  "哈尔滨", "齐齐哈尔", "鸡西", "鹤岗", "双鸭山", "大庆", "伊春", "佳木斯", "牡丹江", "黑河", "绥化",
  "南京", "无锡", "徐州", "常州", "苏州", "南通", "连云港", "淮安", "盐城", "扬州", "镇江", "泰州", "宿迁",
  "杭州", "宁波", "温州", "嘉兴", "湖州", "绍兴", "金华", "衢州", "舟山", "台州", "丽水",
  "合肥", "芜湖", "蚌埠", "淮南", "马鞍山", "淮北", "铜陵", "安庆", "黄山", "滁州", "阜阳", "宿州", "六安", "亳州", "池州", "宣城",
  "福州", "厦门", "莆田", "三明", "泉州", "漳州", "南平", "龙岩", "宁德",
  "南昌", "景德镇", "萍乡", "九江", "新余", "鹰潭", "赣州", "吉安", "宜春", "抚州", "上饶",
  "济南", "青岛", "淄博", "枣庄", "东营", "烟台", "潍坊", "济宁", "泰安", "威海", "日照", "临沂", "德州", "聊城", "滨州", "菏泽",
  "郑州", "开封", "洛阳", "平顶山", "安阳", "鹤壁", "新乡", "焦作", "濮阳", "许昌", "漯河", "三门峡", "南阳", "商丘", "信阳", "周口", "驻马店", "济源",
  "武汉", "黄石", "十堰", "宜昌", "襄阳", "鄂州", "荆门", "孝感", "荆州", "黄冈", "咸宁", "随州", "恩施", "仙桃", "潜江", "天门",
  "长沙", "株洲", "湘潭", "衡阳", "邵阳", "岳阳", "常德", "张家界", "益阳", "郴州", "永州", "怀化", "娄底", "湘西",
  "广州", "韶关", "深圳", "珠海", "汕头", "佛山", "江门", "湛江", "茂名", "肇庆", "惠州", "梅州", "汕尾", "河源", "阳江", "清远", "东莞", "中山", "潮州", "揭阳", "云浮",
  "南宁", "柳州", "桂林", "梧州", "北海", "防城港", "钦州", "贵港", "玉林", "百色", "贺州", "河池", "来宾", "崇左",
  "海口", "三亚", "三沙", "儋州",
  "成都", "自贡", "攀枝花", "泸州", "德阳", "绵阳", "广元", "遂宁", "内江", "乐山", "南充", "眉山", "宜宾", "广安", "达州", "雅安", "巴中", "资阳",
  "贵阳", "六盘水", "遵义", "安顺", "毕节", "铜仁",
  "昆明", "曲靖", "玉溪", "保山", "昭通", "丽江", "普洱", "临沧", "大理",
  "拉萨", "日喀则", "昌都", "林芝",
  "西安", "铜川", "宝鸡", "咸阳", "渭南", "延安", "汉中", "榆林", "安康", "商洛",
  "兰州", "嘉峪关", "金昌", "白银", "天水", "武威", "张掖", "平凉", "酒泉", "庆阳", "定西", "陇南",
  "西宁", "海东",
  "银川", "石嘴山", "吴忠", "固原", "中卫",
  "乌鲁木齐", "克拉玛依", "吐鲁番", "哈密", "昌吉", "喀什", "伊犁", "库尔勒", "石河子",
].sort((a, b) => b.length - a.length);

const BRANCH_KEYWORDS = [
  "分校", "校区", "附属小学", "附小", "实验学校", "外国语学校", "附属学校", "教育集团", "书院",
  "国际部", "国际学校", "朝阳", "通州", "翠微", "航天城", "三亚", "白马湖", "钱江", "树兰", "台州",
];

const TRAILING_GRADE_RE =
  /\s+(?:高[一二三123]|初[一二三123]|[七八九十12][012]?年级|高\d{2,4}级?|初\d{2,4}级?)$/;

const NOISE_PAREN_RE =
  /\((?:高[一二三123]|初[一二三123]|[七八九十12][012]?年级|高\d{2,4}级?|初\d{2,4}级?|高中部?|初中部?|小学部?|少年部?|国际部?|竞赛部?|本部|校本部|总校|集团|教育集团|公办|民办|简称[:：][^)]*)\)/g;

const SCHOOL_LTD_RE = /(中学|中学校|学校|书院)(?:有限|有限责任)公司$/;

const GENERIC_SCHOOL_RE =
  /^(?:第?[一二三四五六七八九十百0-9]+(?:中|中学|中学校|高中|高级中学|高级中学校|完全中学|初级中学|实验中学|外国语学校)|实验中学|实验中学校|实验学校|实验高级中学|实验初级中学|实验外国语学校|外国语实验学校|高级中学|初级中学|完全中学|外国语学校|外国语中学|外国语高级中学|示范性高中|中学|中学校|一高中|二高中|三高中|民族中学|民族高级中学|华侨中学|城关中学|职业中学|田家炳中学|田家炳实验中学|附属中学|附中|师范大学附属中学|师范大学附中|师范大学第一附属中学|师范大学第二附属中学|大学附属中学|大学附中|师大附中|个人报名|社会报名|外省市|其他)(?:分校|校区|[东西南北中]校区?|[东西南北]校|初中部|高中部|新校区|老校区|国际部)?$/;

function startsWithOtherProvince(rem: string, stem: string): boolean {
  return PROVINCE_SHORT.some((p) => rem.startsWith(p) && p !== stem && !stem.startsWith(p));
}

function startsWithOtherPlace(rem: string, stem: string): boolean {
  return MAJOR_PLACES.some((p) => rem.startsWith(p) && p !== stem && !stem.startsWith(p));
}

export function normalizeSchoolName(raw: string): string {
  let s = raw.normalize("NFKC").trim();
  s = s.replace(TRAILING_GRADE_RE, "");
  s = s.replace(/\s+/g, "");
  s = s.replace(NOISE_PAREN_RE, "");
  s = s.replace(/\(([^()]+)\)/g, "$1");
  s = s.replace(SCHOOL_LTD_RE, "$1");
  for (let pass = 0; pass < 2; pass++) {
    let stripped = false;
    for (const p of PROVINCE_PREFIXES) {
      if (s.startsWith(p) && s.length - p.length >= 3) {
        const rem = s.slice(p.length);
        const pStem = p.replace(/[省市自治区]+$/, "");
        if (!GENERIC_SCHOOL_RE.test(rem) && !startsWithOtherProvince(rem, pStem)) {
          s = rem;
          stripped = true;
        }
        break;
      }
    }
    if (!stripped) break;
  }
  if (s.endsWith("中学校") && s.length >= 5 && !GENERIC_SCHOOL_RE.test(s)) {
    s = s.slice(0, -1);
  }
  s = s.replace(/(?:成实外|成外)(?=(?:高级中学|中学|学校))/g, "成都外国语");
  const cm = s.match(/^(.{4,}?)(?:校区|分校)$/);
  if (cm) {
    const body = cm[1];
    for (const p of MAJOR_PLACES) {
      if (body.endsWith(p) && body.length - p.length >= 4 && !body.startsWith(p)) {
        const base = body.slice(0, -p.length);
        if (!GENERIC_SCHOOL_RE.test(base)) {
          s = p + base;
        }
        break;
      }
    }
  }
  const m = s.match(/^([\u4e00-\u9fa5]{2,3}[市区县])(.{3,})$/);
  if (m) {
    const [, pref, rem] = m;
    const stem = pref.slice(0, -1);
    if (rem.startsWith(stem) && !GENERIC_SCHOOL_RE.test(rem)) {
      s = rem;
    } else if (startsWithOtherPlace(rem, stem) && pref.endsWith("市")) {
      s = stem + rem;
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

    // 2. Prefix/suffix containment (e.g., 德阳成都外国语学校 vs 成都外国语学校, 成都外国语学校附属小学 vs 成都外国语学校)
    // Treat containment with non-equal normalized names as branch/group schools rather than aliases,
    // so cross-city branches and affiliated schools are never merged into the main school.
    const contains =
      (norm.length >= 3 && targetNorm.includes(norm)) ||
      (targetNorm.length >= 3 && norm.includes(targetNorm));

    if (contains) {
      const diffHasBranch = hasBranch !== targetHasBranch;
      results.push({
        school,
        region,
        count,
        kind: "branch",
        score: sameRegion ? 0.78 : 0.55,
        label: diffHasBranch ? "分校 / 集团校" : sameRegion ? "关联校 / 分校" : "高度相似",
      });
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

/** Query in-memory columnar index for schools sharing contestants with targetSchool. */
export async function fetchSchoolCoOccurrence(
  targetSchool: string,
  targetRegion: string
): Promise<{ school: string; region: string; shared: number; total: number }[]> {
  return columnarEngine.getSchoolCoOccurrence(targetSchool, targetRegion);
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
  personUid?: string;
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

/** Query in-memory columnar index for top teammates who appeared in the same notices & same school. */
export async function fetchPersonTeammates(
  person: PersonCluster,
  limit = 7
): Promise<{ name: string; school: string; region: string; sharedNotices: number }[]> {
  const noticeIds = Array.from(new Set(person.records.map((r) => r.notice_id)));
  const realSchools = person.schools.filter((s) => s && s !== "未注明学校");
  if (noticeIds.length === 0 || realSchools.length === 0) return [];
  return columnarEngine.getPersonTeammates(noticeIds, realSchools, person.name, limit);
}

export interface PersonGradeInfo {
  grade: string;
  year: number | null;
  label: string;
  title: string;
}

const COHORT_GRADE_NAMES: Record<number, string> = {
  1: "高三",
  2: "高二",
  3: "高一",
  4: "初三",
  5: "初二",
  6: "初一",
};

const GRADE_ORDER_PATTERNS: [RegExp, number][] = [
  [/高三|12年级|十二年级/, 12],
  [/高二|11年级|十一年级/, 11],
  [/高一|10年级|十年级/, 10],
  [/初三|九年级|9年级/, 9],
  [/初二|八年级|8年级/, 8],
  [/初一|七年级|7年级/, 7],
  [/六年级|6年级/, 6],
  [/五年级|5年级/, 5],
];

function gradeRank(grade: string): number {
  for (const [re, rank] of GRADE_ORDER_PATTERNS) {
    if (re.test(grade)) return rank;
  }
  return 0;
}

export function getPersonLatestGrade(
  person: PersonCluster,
  fallbackCohort?: number | null,
  refYear = 2026
): PersonGradeInfo | null {
  let best: { grade: string; year: number | null; rank: number } | null = null;
  for (const r of person.records) {
    const g = r.grade?.trim();
    if (!g) continue;
    const yr = r.year ?? -1;
    const rk = gradeRank(g);
    if (!best || yr > (best.year ?? -1) || (yr === (best.year ?? -1) && rk > best.rank)) {
      best = { grade: g, year: r.year, rank: rk };
    }
  }
  // If the current page's records (e.g. IMO/IOI) lack a grade column, look up the person's full history
  if (!best && person.personUid) {
    const rec = columnarEngine.getPersonLatestRecordedGrade(person.personUid);
    if (rec) best = { ...rec, rank: gradeRank(rec.grade) };
  }
  const dbCohort = columnarEngine.getPersonCohort(person.personUid);
  const cohort = person.cohort ?? dbCohort ?? fallbackCohort ?? null;

  if (best) {
    const label = best.year ? `${best.year} ${best.grade}` : best.grade;
    const cohortSuffix = cohort ? `（预计 ${cohort} 届）` : "";
    const title = best.year
      ? `最近记录年级：${best.year} 年 ${best.grade}${cohortSuffix}`
      : `最近记录年级：${best.grade}${cohortSuffix}`;
    return { ...best, label, title };
  }

  if (cohort && cohort > 1900) {
    const diff = cohort - refYear;
    const inferredGrade = COHORT_GRADE_NAMES[diff];
    if (inferredGrade) {
      return {
        grade: inferredGrade,
        year: refYear,
        label: `约${inferredGrade} (${cohort}届)`,
        title: `按数据库届别推算：预计 ${cohort} 届（${refYear} 年约${inferredGrade}）`,
      };
    }
    return {
      grade: `${cohort}届`,
      year: cohort,
      label: `${cohort}届`,
      title: `按参赛履历推算：预计 ${cohort} 届`,
    };
  }

  return null;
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
  const isNonProvinceRegion = (r: string | null | undefined): boolean => {
    const s = (r || "").trim();
    return !s || s === "中国" || s === "全国" || s === "海外";
  };
  const region =
    sortedDesc.find((x) => !isNonProvinceRegion(x.region))?.region?.trim() ||
    sortedDesc.find((x) => x.region && x.region.trim())?.region?.trim() ||
    "未知地区";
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

  const personUid = sortedDesc.find((x) => x.person_uid)?.person_uid || undefined;

  return {
    key: personUid || `${name}::${region}::${normSchool}::${idx}`,
    personUid,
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
  // Single source of truth: when SQLite-resolved person_uid is present, group directly by person_uid!
  const hasEntityIds = rows.some((r) => Boolean(r.person_uid));
  if (hasEntityIds) {
    const byUid = new Map<string, RecordRow[]>();
    const fallback: RecordRow[] = [];
    for (const r of rows) {
      if (r.person_uid) {
        const arr = byUid.get(r.person_uid);
        if (arr) arr.push(r);
        else byUid.set(r.person_uid, [r]);
      } else {
        fallback.push(r);
      }
    }
    const clusters: PersonCluster[] = [];
    let idx = 0;
    for (const [, recs] of byUid) {
      clusters.push(buildClusterFromRecords(recs, idx++));
    }
    if (fallback.length > 0) {
      const fbBuckets = new Map<string, RecordRow[]>();
      for (const r of fallback) {
        const name = (r.name || r.participant_code || "未知").trim();
        const region = (r.region || "未知地区").trim();
        const normSchool = r.school ? normalizeSchoolName(r.school) : "未注明学校";
        const key = `${name}::${region}::${normSchool}`;
        const arr = fbBuckets.get(key) || [];
        arr.push(r);
        fbBuckets.set(key, arr);
      }
      for (const [, recs] of fbBuckets) {
        clusters.push(buildClusterFromRecords(recs, idx++));
      }
    }
    return clusters.sort(
      (a, b) =>
        b.records.length - a.records.length ||
        (b.maxYear ?? 0) - (a.maxYear ?? 0)
    );
  }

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
  const compNotices = baseClusters.map((c) => new Set(c.records.map((r) => r.notice_id)));
  const compMinY = baseClusters.map((c) => c.minYear);
  const compMaxY = baseClusters.map((c) => c.maxYear);
  const compCohorts = baseClusters.map((c) => (c.cohort !== null ? [c.cohort] : []));
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const ri = find(i);
      const rj = find(j);
      if (ri === rj) continue;

      // Component-level hard constraints to prevent transitive violations
      let noticeOverlap = false;
      for (const nid of compNotices[ri]) {
        if (compNotices[rj].has(nid)) {
          noticeOverlap = true;
          break;
        }
      }
      if (noticeOverlap) continue;

      if (compMinY[ri] !== null && compMinY[rj] !== null && compMaxY[ri] !== null && compMaxY[rj] !== null) {
        const combMin = Math.min(compMinY[ri]!, compMinY[rj]!);
        const combMax = Math.max(compMaxY[ri]!, compMaxY[rj]!);
        if (combMax - combMin > 6) continue;
      }

      if (compCohorts[ri].length > 0 && compCohorts[rj].length > 0) {
        const avgI = Math.round(compCohorts[ri].reduce((a, b) => a + b, 0) / compCohorts[ri].length);
        const avgJ = Math.round(compCohorts[rj].reduce((a, b) => a + b, 0) / compCohorts[rj].length);
        if (Math.abs(avgI - avgJ) >= 2) continue;
      }

      const reason = shouldHighConfidenceMerge(baseClusters[i], baseClusters[j]);
      if (reason) {
        parent[rj] = ri;
        for (const nid of compNotices[rj]) compNotices[ri].add(nid);
        if (compMinY[rj] !== null) {
          compMinY[ri] = compMinY[ri] === null ? compMinY[rj] : Math.min(compMinY[ri]!, compMinY[rj]!);
        }
        if (compMaxY[rj] !== null) {
          compMaxY[ri] = compMaxY[ri] === null ? compMaxY[rj] : Math.max(compMaxY[ri]!, compMaxY[rj]!);
        }
        compCohorts[ri].push(...compCohorts[rj]);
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

export interface HomonymComparisonDimension {
  key: "region" | "school" | "time" | "cohort" | "subject";
  label: string;
  score: number; // 0..1
  detailA: string;
  detailB: string;
  note: string;
}

export interface HomonymComparison {
  a: PersonCluster;
  b: PersonCluster;
  overallScore: number; // 0..100
  verdict: string;
  verdictLevel: "high" | "medium" | "low";
  dimensions: HomonymComparisonDimension[];
}

/**
 * Multi-dimensional similarity comparison between two distinct PersonClusters sharing the same name.
 */
export function comparePersonClusters(a: PersonCluster, b: PersonCluster): HomonymComparison {
  // 1. Region similarity (weight 0.28)
  const aReg = a.region && a.region !== "未知地区" ? a.region : "";
  const bReg = b.region && b.region !== "未知地区" ? b.region : "";
  let regionScore = 0;
  let regionNote = "跨省不同地区";
  if (aReg && bReg) {
    if (aReg === bReg) {
      regionScore = 1.0;
      regionNote = "同省/同赛区";
    } else {
      regionScore = 0.0;
      regionNote = `跨省（${aReg} vs ${bReg}）`;
    }
  } else {
    regionScore = 0.45;
    regionNote = "一方缺少地区信息";
  }

  // 2. School name similarity (weight 0.25)
  const aSchools = a.schools.filter((s) => s && s !== "未注明学校");
  const bSchools = b.schools.filter((s) => s && s !== "未注明学校");
  let schoolScore = 0;
  let schoolNote = "校名无明显重叠";
  if (aSchools.length === 0 || bSchools.length === 0) {
    schoolScore = 0.35;
    schoolNote = "一方未注明学校";
  } else {
    for (const sa of aSchools) {
      const na = normalizeSchoolName(sa);
      const stemA = schoolCoreStem(na);
      const biA = bigrams(na);
      for (const sb of bSchools) {
        const nb = normalizeSchoolName(sb);
        if (na === nb) {
          schoolScore = 1.0;
          schoolNote = "归一化后同校";
        } else if (
          (na.length >= 3 && nb.includes(na)) ||
          (nb.length >= 3 && na.includes(nb))
        ) {
          if (0.78 > schoolScore) {
            schoolScore = 0.78;
            schoolNote = "存在简称/分校包含关系";
          }
        } else if (stemA.length >= 2 && nb.includes(stemA)) {
          const sim = 0.5 + jaccard(biA, bigrams(nb)) * 0.3;
          if (sim > schoolScore) {
            schoolScore = sim;
            schoolNote = "同词干关联校";
          }
        } else {
          const sim = jaccard(biA, bigrams(nb));
          if (sim > schoolScore) {
            schoolScore = sim;
            schoolNote = sim >= 0.35 ? `字符相似 ${Math.round(sim * 100)}%` : "不同学校";
          }
        }
      }
    }
  }

  // 3. Time continuity (weight 0.22)
  const spanA =
    a.minYear !== null && a.maxYear !== null
      ? a.minYear === a.maxYear
        ? `${a.minYear}`
        : `${a.minYear}–${a.maxYear}`
      : "未知";
  const spanB =
    b.minYear !== null && b.maxYear !== null
      ? b.minYear === b.maxYear
        ? `${b.minYear}`
        : `${b.minYear}–${b.maxYear}`
      : "未知";
  let timeScore = 0.4;
  let timeNote = "缺少参赛年份";
  if (
    a.minYear !== null &&
    a.maxYear !== null &&
    b.minYear !== null &&
    b.maxYear !== null
  ) {
    const gap = Math.max(0, Math.max(a.minYear, b.minYear) - Math.min(a.maxYear, b.maxYear));
    const totalSpan = Math.max(a.maxYear, b.maxYear) - Math.min(a.minYear, b.minYear);
    if (gap === 0 && totalSpan <= 6) {
      timeScore = 1.0;
      timeNote = "参赛年份重叠";
    } else if (gap <= 1 && totalSpan <= 6) {
      timeScore = 0.88;
      timeNote = `紧密衔接（间隔 ${gap} 年）`;
    } else if (gap <= 3 && totalSpan <= 7) {
      timeScore = 0.62;
      timeNote = `可能为初高中升学（间隔 ${gap} 年）`;
    } else if (gap <= 5) {
      timeScore = 0.25;
      timeNote = `跨度偏大（间隔 ${gap} 年）`;
    } else {
      timeScore = 0.0;
      timeNote = `明显不同时代（间隔 ${gap} 年）`;
    }
  }

  // 4. Cohort alignment (weight 0.15)
  let cohortScore = 0.5;
  let cohortNote = "年级信息不足";
  if (a.cohort !== null && b.cohort !== null) {
    const diff = Math.abs(a.cohort - b.cohort);
    if (diff === 0) {
      cohortScore = 1.0;
      cohortNote = `同为约 ${a.cohort} 届`;
    } else if (diff === 1) {
      cohortScore = 0.78;
      cohortNote = `届次相差 1 年`;
    } else {
      cohortScore = 0.0;
      cohortNote = `届次冲突（相差 ${diff} 年）`;
    }
  }

  // 5. Subject overlap (weight 0.10)
  const setA = new Set<string>(a.subjects);
  const setB = new Set<string>(b.subjects);
  const subjectScore = jaccard(setA, setB);
  const sharedSubs = a.subjects.filter((s) => setB.has(s));
  const subjectNote =
    sharedSubs.length > 0
      ? `共同参加 ${sharedSubs.length} 门学科`
      : "参赛学科无重合";

  // Weighted score with hard penalty when cohort conflicts or >6y gap
  let raw =
    regionScore * 0.28 +
    schoolScore * 0.25 +
    timeScore * 0.22 +
    cohortScore * 0.15 +
    subjectScore * 0.10;
  if (timeScore === 0 || cohortScore === 0) {
    raw *= 0.45;
  }
  const overallScore = Math.max(0, Math.min(99, Math.round(raw * 100)));

  let verdict = "低概率 · 大概率为不同人";
  let verdictLevel: "high" | "medium" | "low" = "low";
  if (overallScore >= 68) {
    verdict = "高度疑似同一人（可能为异名/升学）";
    verdictLevel = "high";
  } else if (overallScore >= 42) {
    verdict = "存在一定关联（需结合升学/跨科判断）";
    verdictLevel = "medium";
  } else if (timeScore === 0) {
    verdict = "年代跨度过大 · 不同人";
    verdictLevel = "low";
  } else if (regionScore === 0) {
    verdict = "跨省同名 · 大概率不同人";
    verdictLevel = "low";
  }

  const dimensions: HomonymComparisonDimension[] = [
    {
      key: "region",
      label: "赛区地区",
      score: regionScore,
      detailA: a.region || "未知",
      detailB: b.region || "未知",
      note: regionNote,
    },
    {
      key: "school",
      label: "就读学校",
      score: schoolScore,
      detailA: a.schools.join(" / "),
      detailB: b.schools.join(" / "),
      note: schoolNote,
    },
    {
      key: "time",
      label: "参赛年份",
      score: timeScore,
      detailA: spanA,
      detailB: spanB,
      note: timeNote,
    },
    {
      key: "cohort",
      label: "推算届次",
      score: cohortScore,
      detailA: a.cohort ? `约 ${a.cohort} 届` : "未知",
      detailB: b.cohort ? `约 ${b.cohort} 届` : "未知",
      note: cohortNote,
    },
    {
      key: "subject",
      label: "学科重合",
      score: subjectScore,
      detailA: `${a.subjects.length} 科`,
      detailB: `${b.subjects.length} 科`,
      note: subjectNote,
    },
  ];

  return { a, b, overallScore, verdict, verdictLevel, dimensions };
}
