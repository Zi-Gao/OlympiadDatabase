"""Deterministic school & person entity resolution for OlympiadDatabase.

Generates stable, collision-free entity UIDs (s_<8hex> / p_<8hex>) and
compact integer foreign keys (school_id / person_id) during SQLite build so
that SQLite, rankings.json, ODB columnar partitions, and the Web UI share a
single source of truth without same-school same-name collisions.
"""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

PROVINCE_PREFIXES = (
    "黑龙江省", "内蒙古自治区", "新疆维吾尔自治区", "广西壮族自治区", "宁夏回族自治区", "西藏自治区",
    "北京市", "天津市", "上海市", "重庆市",
    "河北省", "山西省", "辽宁省", "吉林省", "江苏省", "浙江省", "安徽省", "福建省", "江西省",
    "山东省", "河南省", "湖北省", "湖南省", "广东省", "海南省", "四川省", "贵州省", "云南省",
    "陕西省", "甘肃省", "青海省", "台湾省",
    "黑龙江", "内蒙古", "新疆", "广西", "宁夏", "西藏",
    "北京", "天津", "上海", "重庆", "河北", "山西", "辽宁", "吉林", "江苏", "浙江", "安徽",
    "福建", "江西", "山东", "河南", "湖北", "湖南", "广东", "海南", "四川", "贵州", "云南",
    "陕西", "甘肃", "青海", "香港", "澳门",
)

PROVINCE_SHORT = (
    "黑龙江", "内蒙古", "新疆", "广西", "宁夏", "西藏",
    "北京", "天津", "上海", "重庆", "河北", "山西", "辽宁", "吉林", "江苏", "浙江", "安徽",
    "福建", "江西", "山东", "河南", "湖北", "湖南", "广东", "海南", "四川", "贵州", "云南",
    "陕西", "甘肃", "青海", "台湾", "香港", "澳门",
)

# Provinces, municipalities, and prefecture-level cities used to prevent stripping
# city A when a school name actually starts with another city B (e.g. 攀枝花市成都外国语学校).
MAJOR_PLACES = frozenset({
    *PROVINCE_SHORT,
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
})
_MAJOR_PLACES_SORTED = tuple(sorted(MAJOR_PLACES, key=len, reverse=True))

SCHOOL_ALIAS_MAP = {
    "人大附中": "中国人民大学附属中学",
    "杭州二中": "杭州第二中学",
    "华师一附中": "华中师范大学第一附属中学",
    "华中师大一附中": "华中师范大学第一附属中学",
    "华东师大二附中": "华东师范大学第二附属中学",
    "南师附中": "南京师范大学附属中学",
    "东北师大附中": "东北师范大学附属中学",
    "西工大附中": "西北工业大学附属中学",
    "成都七中": "成都第七中学",
    "巴蜀中学": "巴蜀中学校",
    "重庆巴蜀中学": "巴蜀中学校",
    "湖南师大附中": "湖南师范大学附属中学",
    "华南师大附中": "华南师范大学附属中学",
    "北师大实验中学": "北京师范大学附属实验中学",
    "清华附中": "清华大学附属中学",
    "北大附中": "北京大学附属中学",
    "复旦附中": "复旦大学附属中学",
    "交大附中": "上海交通大学附属中学",
    "上中": "上海中学",
    "杭二中": "杭州第二中学",
    "学军中学": "杭州学军中学",
}

_CITY_PREFIX_RE = re.compile(r"^([\u4e00-\u9fa5]{2,3}[市区县])(.{3,})$")
# Match "成都外国语学校 高二" / "镇海中学 高二" before whitespace removal
_TRAILING_GRADE_RE = re.compile(
    r"\s+(?:高[一二三123]|初[一二三123]|[七八九十12][012]?年级|高\d{2,4}级?|初\d{2,4}级?)$"
)
# Only strip non-distinguishing parenthetical tags (grades, stages, generic labels, 简称).
# Preserve distinguishing tags like (德阳校区), (融侨), (珠海), (紫竹校区), etc.
_NOISE_PAREN_RE = re.compile(
    r"\((?:"
    r"高[一二三123]|初[一二三123]|[七八九十12][012]?年级|高\d{2,4}级?|初\d{2,4}级?"
    r"|高中部?|初中部?|小学部?|少年部?|国际部?|竞赛部?"
    r"|本部|校本部|总校|集团|教育集团|公办|民办"
    r"|简称[:：][^)]*"
    r")\)"
)
_PAIRED_PAREN_RE = re.compile(r"\(([^()]+)\)")
_SCHOOL_LTD_RE = re.compile(r"(中学|中学校|学校|书院)(?:有限|有限责任)公司$")
_CITY_DISTRICT_PREFIX_RE = re.compile(r"^([\u4e00-\u9fa5]{2,3})市([\u4e00-\u9fa5]{2,3}[区县])(.{3,})$")
_CAMPUS_SUFFIX_RE = re.compile(r"^(.{4,}?)(?:校区|分校)$")
_GENERIC_STEM_ENDINGS = (
    "实验", "附小", "小学", "初中", "职业", "师范", "附属", "国际", "双语",
)
# High-confidence education-group abbreviations when followed by school-type nouns
_GROUP_ABBR_RE = re.compile(r"(?:成实外|成外)(?=(?:高级中学|中学|学校))")
_GENERIC_SCHOOL_RE = re.compile(
    r"^(?:第?[一二三四五六七八九十百0-9]+(?:中|中学|中学校|高中|高级中学|高级中学校|完全中学|初级中学|实验中学|外国语学校)"
    r"|实验中学|实验中学校|实验学校|实验高级中学|实验初级中学|实验外国语学校|外国语实验学校"
    r"|高级中学|初级中学|完全中学|外国语学校|外国语中学|外国语高级中学|示范性高中|中学|中学校|一高中|二高中|三高中"
    r"|民族中学|民族高级中学|华侨中学|城关中学|职业中学|田家炳中学|田家炳实验中学"
    r"|附属中学|附中|师范大学附属中学|师范大学附中|师范大学第一附属中学|师范大学第二附属中学|大学附属中学|大学附中|师大附中"
    r"|个人报名|社会报名|外省市|其他)"
    r"(?:分校|校区|[东西南北中]校区?|[东西南北]校|初中部|高中部|新校区|老校区|国际部)?$"
)


_CJK_RADICAL_FIX = str.maketrans({
    "\u2ec4": "西",
    "\u2ec6": "西",
    "\u2ef0": "龙",
    "\u2ed8": "青",
})


def _normalize_province(region: str | None) -> str:
    if not region:
        return ""
    r = unicodedata.normalize("NFKC", region).translate(_CJK_RADICAL_FIX).strip()
    if r in ("中国", "全国", "海外"):
        return ""
    for p in PROVINCE_SHORT:
        if r.startswith(p) or (len(r) >= len(p) + 1 and p in r[: len(p) + 2]):
            return p
    return r


def _starts_with_other_province(rem: str, stem: str) -> bool:
    for p in PROVINCE_SHORT:
        if rem.startswith(p) and p != stem and not stem.startswith(p):
            return True
    return False


def _starts_with_other_place(rem: str, stem: str) -> bool:
    for p in _MAJOR_PLACES_SORTED:
        if rem.startswith(p) and p != stem and not stem.startswith(p):
            return True
    return False


def _split_city_prefix(s: str) -> tuple[str, str] | None:
    """Split a leading city/district prefix when the remainder is safe to consider for merging."""
    m = _CITY_PREFIX_RE.match(s)
    if m:
        pref, rem = m.group(1), m.group(2)
        stem = pref[:-1]
        if not _GENERIC_SCHOOL_RE.match(rem) and not _starts_with_other_place(rem, stem):
            return (stem, rem)
        return None
    for p in _MAJOR_PLACES_SORTED:
        if s.startswith(p) and len(s) - len(p) >= 3:
            rem = s[len(p):]
            if rem[0] in "市区县省":
                return None
            if not _GENERIC_SCHOOL_RE.match(rem) and not _starts_with_other_place(rem, p):
                return (p, rem)
    return None


def _has_city_prefix(s: str) -> bool:
    return bool(_CITY_PREFIX_RE.match(s)) or any(
        s.startswith(p) and len(s) - len(p) >= 3 for p in _MAJOR_PLACES_SORTED
    )


def normalize_school(raw: str | None) -> str:
    if not raw:
        return ""
    s = unicodedata.normalize("NFKC", raw).strip()
    # Strip trailing whitespace-separated grade annotations before removing spaces
    # e.g. "成都外国语学校 高二" -> "成都外国语学校", "人大附中 高二" -> "人大附中"
    s = _TRAILING_GRADE_RE.sub("", s)
    s = re.sub(r"\s+", "", s)
    s = _NOISE_PAREN_RE.sub("", s)
    # Unwrap remaining paired parentheses while preserving their distinguishing content
    # e.g. "成都市实验外国语学校(西区)" -> "成都市实验外国语学校西区"
    s = _PAIRED_PAREN_RE.sub(r"\1", s)
    # Strip for-profit private high-school company suffix (e.g. "德阳成外高级中学有限公司" -> "德阳成外高级中学")
    s = _SCHOOL_LTD_RE.sub(r"\1", s)
    if s in SCHOOL_ALIAS_MAP:
        return SCHOOL_ALIAS_MAP[s]
    # Strip province prefix (up to twice for repeated prefixes like 北京北京市...)
    for _ in range(2):
        stripped = False
        for p in PROVINCE_PREFIXES:
            if s.startswith(p) and len(s) - len(p) >= 3:
                rem = s[len(p):]
                p_stem = p.rstrip("省市自治区")
                if not _GENERIC_SCHOOL_RE.match(rem) and not _starts_with_other_province(rem, p_stem):
                    s = rem
                    stripped = True
                break
        if not stripped:
            break
    if s in SCHOOL_ALIAS_MAP:
        return SCHOOL_ALIAS_MAP[s]
    # Normalize "中学校" -> "中学" when non-generic (e.g. 宜宾市成外高级中学校 -> 宜宾市成外高级中学)
    if s.endswith("中学校") and len(s) >= 5 and not _GENERIC_SCHOOL_RE.match(s):
        s = s[:-1]
    # Expand unambiguous education-group abbreviations (e.g. 德阳成外高级中学 -> 德阳成都外国语高级中学)
    s = _GROUP_ABBR_RE.sub("成都外国语", s)
    # Normalize cross-city campus/branch suffix to leading city form:
    # e.g. "成都外国语学校德阳校区" -> "德阳成都外国语学校"
    cm = _CAMPUS_SUFFIX_RE.match(s)
    if cm:
        body = cm.group(1)
        for p in _MAJOR_PLACES_SORTED:
            if body.endswith(p) and len(body) - len(p) >= 4 and not body.startswith(p):
                base = body[: -len(p)]
                if not _GENERIC_SCHOOL_RE.match(base):
                    s = p + base
                break
    # Only strip a city/district prefix statically when it is redundant with the school name itself
    # (e.g. 成都市成都外国语学校 -> 成都外国语学校, 监利县监利中学 -> 监利中学).
    # For cross-city branches (e.g. 德阳市成都外国语学校), keep the city stem and drop only "市".
    m = _CITY_PREFIX_RE.match(s)
    if m:
        pref, rem = m.group(1), m.group(2)
        stem = pref[:-1]
        if rem.startswith(stem) and not _GENERIC_SCHOOL_RE.match(rem):
            s = rem
        elif _starts_with_other_place(rem, stem) and pref.endswith("市"):
            s = stem + rem
    # Normalize "市第" -> "第" while preserving the city name (e.g. 成都市第七中学 -> 成都第七中学)
    s = re.sub(r"^([\u4e00-\u9fa5]{2,3})市(第?[一二三四五六七八九十]|实验|外国语|高级)", r"\1\2", s)
    return SCHOOL_ALIAS_MAP.get(s, s)


def estimate_cohort(year: int | None, grade: str | None) -> int | None:
    if not year or not grade:
        return None
    g = grade.strip()
    if any(k in g for k in ("高三", "12年级", "十二年级")):
        return year + 1
    if any(k in g for k in ("高二", "11年级", "十一年级")):
        return year + 2
    if any(k in g for k in ("高一", "10年级", "十年级")):
        return year + 3
    if any(k in g for k in ("初三", "9年级", "九年级")):
        return year + 4
    if any(k in g for k in ("初二", "8年级", "八年级")):
        return year + 5
    if any(k in g for k in ("初一", "7年级", "七年级")):
        return year + 6
    return None


def _hash_u32(seed: str, used: set[int]) -> int:
    """Deterministic non-zero 32-bit unsigned integer hash with linear-probe collision avoidance."""
    h = int.from_bytes(hashlib.sha256(seed.encode("utf-8")).digest()[:4], "big")
    if h == 0:
        h = 1
    while h in used:
        h = (h + 1) & 0xFFFFFFFF
        if h == 0:
            h = 1
    used.add(h)
    return h


def format_school_uid(uid_int: int) -> str:
    return f"s_{uid_int:08x}"


def format_person_uid(uid_int: int) -> str:
    return f"p_{uid_int:08x}"


def _is_generic_school(norm: str) -> bool:
    return bool(_GENERIC_SCHOOL_RE.match(norm))


def resolve_entities(db: sqlite3.Connection, overrides_path: Path | None = None) -> tuple[int, int]:
    """Resolve schools & persons, populate `schools` / `persons`, and update `records.school_id` / `records.person_id`.

    Returns (school_count, person_count).
    """
    _ = overrides_path  # Reserved for future curated overrides

    rows = db.execute(
        """
        SELECT
            r.notice_id, r.row_number, r.name, r.region, r.school,
            r.grade, r.participant_code, n.subject, n.year, n.stage
        FROM records AS r
        JOIN notices AS n ON n.id = r.notice_id
        ORDER BY r.notice_id, r.row_number
        """
    ).fetchall()

    # ------------------------------------------------------------------
    # Phase 1: School entity resolution
    # ------------------------------------------------------------------
    # Pass 1a: compute base normalized name & normalized province for every record,
    # and gather per-(province, remainder) city-prefix distributions.
    base_norms: list[str] = []
    norm_provs: list[str] = []
    bare_counts: Counter[tuple[str, str]] = Counter()
    rem_stem_counts: dict[tuple[str, str], Counter[str]] = defaultdict(Counter)

    for _, _, _, region, school, _, _, _, _, _ in rows:
        bn = normalize_school(school)
        prov = _normalize_province(region)
        base_norms.append(bn)
        norm_provs.append(prov)
        if not bn:
            continue
        bare_counts[(prov, bn)] += 1
        sp = _split_city_prefix(bn)
        if sp is not None:
            stem, rem = sp
            rem_stem_counts[(prov, rem)][stem] += 1

    # Pass 1b: data-driven safe city-prefix collapse within the same province.
    # Only strip a city/district prefix when:
    #   1) the bare school name itself actually occurs in the same province, AND
    #   2) all significant prefixed occurrences in that province come from a SINGLE city/district.
    # This merges e.g. 宁波市镇海中学/宁波镇海中学/镇海中学 and 长沙市长郡中学/长郡中学,
    # while keeping 汕头市金山中学 vs 潮州市金山中学, 安平县志臻学校 vs 清河县志臻学校,
    # 攀枝花市成都外国语学校 vs 成都外国语学校, and 安徽淮北市天一中学 vs 江苏天一中学 separate.
    safe_collapse: set[tuple[str, str]] = set()
    for (prov, rem), stem_cnts in rem_stem_counts.items():
        if not prov or bare_counts[(prov, rem)] == 0:
            continue
        total = sum(stem_cnts.values())
        sig_stems = [st for st, c in stem_cnts.items() if c >= 2 or c / total >= 0.05]
        if len(sig_stems) == 1:
            safe_collapse.add((prov, rem))

    # Also build a fallback map for records with missing province whose prefixed name
    # uniquely maps to a single (prov, rem) in safe_collapse.
    collapsed_norms: list[str] = []
    norm_region_counts: dict[str, Counter[str]] = defaultdict(Counter)
    for bn, prov in zip(base_norms, norm_provs):
        if not bn:
            collapsed_norms.append("")
            continue
        ns = bn
        sp = _split_city_prefix(bn)
        if sp is not None and prov and (prov, sp[1]) in safe_collapse:
            ns = SCHOOL_ALIAS_MAP.get(sp[1], sp[1])
        collapsed_norms.append(ns)
        if prov:
            norm_region_counts[ns][prov] += 1

    # Handle missing-province prefixed records (e.g. IMO/national team with "宁波市镇海中学" and empty region)
    # when that exact (stem, rem) unambiguously collapses in a single province.
    unique_rem_prov: dict[tuple[str, str], str] = {}
    ambiguous_rem: set[tuple[str, str]] = set()
    for (prov, rem) in safe_collapse:
        for st in rem_stem_counts[(prov, rem)]:
            key = (st, rem)
            if key in unique_rem_prov and unique_rem_prov[key] != prov:
                ambiguous_rem.add(key)
            else:
                unique_rem_prov[key] = prov
    for key in ambiguous_rem:
        unique_rem_prov.pop(key, None)

    for i, (ns, prov) in enumerate(zip(collapsed_norms, norm_provs)):
        if ns and not prov:
            sp = _split_city_prefix(ns)
            if sp is not None and sp in unique_rem_prov:
                collapsed_norms[i] = SCHOOL_ALIAS_MAP.get(sp[1], sp[1])

    # Pass 1c: two data-driven intra-province normalizations:
    #   (i)  Within a province, county/district names are unique: strip redundant parent city
    #        from "XX市YY区/县Z" -> "YY区/县Z", and drop the trailing "区"/"县" when the same
    #        province also uses "YYZ" (matching on school stem so 高级中学/学校 variants align).
    #   (ii) "<stem>高级中学" -> "<stem>学校" when both exist in the same province for the same
    #        non-generic school stem (unifying private K-12 schools whose high-school division is
    #        registered as 高级中学(有限公司)).
    for i, (ns, prov) in enumerate(zip(collapsed_norms, norm_provs)):
        if not ns or not prov:
            continue
        m_cd = _CITY_DISTRICT_PREFIX_RE.match(ns)
        if m_cd:
            dist_form = m_cd.group(2) + m_cd.group(3)
            if not _is_generic_school(dist_form):
                collapsed_norms[i] = dist_form

    def _school_stem(name: str) -> str:
        if name.endswith("高级中学") and len(name) > 6:
            return name[:-4]
        if name.endswith("学校") and len(name) > 4:
            return name[:-2]
        return name

    prov_stem_set: set[tuple[str, str]] = {
        (prov, _school_stem(ns)) for prov, ns in zip(norm_provs, collapsed_norms) if prov and ns
    }
    for i, (ns, prov) in enumerate(zip(collapsed_norms, norm_provs)):
        if not ns or not prov:
            continue
        m_c = _CITY_PREFIX_RE.match(ns)
        if m_c and m_c.group(1).endswith(("区", "县")):
            bare_dist_form = m_c.group(1)[:-1] + m_c.group(2)
            if (prov, _school_stem(bare_dist_form)) in prov_stem_set and not _is_generic_school(bare_dist_form):
                collapsed_norms[i] = bare_dist_form

    prov_norm_set: set[tuple[str, str]] = {
        (prov, ns) for prov, ns in zip(norm_provs, collapsed_norms) if prov and ns
    }
    for i, (ns, prov) in enumerate(zip(collapsed_norms, norm_provs)):
        if not ns or not prov or not ns.endswith("高级中学"):
            continue
        stem = ns[:-4]
        if len(stem) < 3 or stem.endswith(_GENERIC_STEM_ENDINGS):
            continue
        school_form = stem + "学校"
        if (prov, school_form) in prov_norm_set and not _is_generic_school(school_form):
            collapsed_norms[i] = school_form

    # Recompute norm_region_counts after Pass 1c
    norm_region_counts = defaultdict(Counter)
    for ns, prov in zip(collapsed_norms, norm_provs):
        if ns and prov:
            norm_region_counts[ns][prov] += 1

    # Decide school entity key for each record:
    # - Generic names (e.g. "第一中学", "实验中学") MUST be keyed by (prov, norm_school)
    #   so different provinces don't collide.
    # - Non-generic names merge across missing province onto their dominant province.
    # - Cross-province tiny-typo unification only applies when the school name does NOT
    #   carry an explicit city/place prefix (so e.g. 安徽 淮北市天一中学 is never absorbed).
    def school_key_for(ns: str, prov: str) -> tuple[str, str] | None:
        if not ns:
            return None
        reg_counts = norm_region_counts.get(ns)
        if _is_generic_school(ns):
            return (prov, ns)
        if not prov:
            dom = reg_counts.most_common(1)[0][0] if reg_counts else ""
            return (dom, ns)
        if reg_counts and len(reg_counts) == 1:
            return (prov, ns)
        if reg_counts and not _has_city_prefix(ns):
            top_reg, top_cnt = reg_counts.most_common(1)[0]
            if prov != top_reg and reg_counts[prov] <= 2 and top_cnt >= 20:
                return (top_reg, ns)
        return (prov, ns)

    school_raw_counts: dict[tuple[str, str], Counter[str]] = defaultdict(Counter)
    school_record_counts: Counter[tuple[str, str]] = Counter()
    record_school_keys: list[tuple[str, str] | None] = []

    for (_, _, _, _, school, _, _, _, _, _), ns, prov in zip(rows, collapsed_norms, norm_provs):
        sk = school_key_for(ns, prov)
        record_school_keys.append(sk)
        if sk is not None:
            school_raw_counts[sk][(school or "").strip()] += 1
            school_record_counts[sk] += 1

    # Assign deterministic integer IDs (1..M) and stable UIDs (s_<8hex>)
    sorted_school_keys = sorted(school_record_counts.keys())
    used_school_u32: set[int] = set()
    school_key_to_id: dict[tuple[str, str], int] = {}
    school_rows_to_insert: list[tuple] = []

    for idx, sk in enumerate(sorted_school_keys, 1):
        reg, ns = sk
        uid_int = _hash_u32(f"school|{reg}|{ns}", used_school_u32)
        uid = format_school_uid(uid_int)
        raw_cnts = school_raw_counts[sk]
        canonical = raw_cnts.most_common(1)[0][0] if raw_cnts else ns
        aliases = [k for k, _ in raw_cnts.most_common(12)]
        school_key_to_id[sk] = idx
        school_rows_to_insert.append(
            (idx, uid, uid_int, canonical, ns, reg or None, json.dumps(aliases, ensure_ascii=False), school_record_counts[sk])
        )

    # ------------------------------------------------------------------
    # Phase 2: Person entity resolution (same-school same-name safe!)
    # ------------------------------------------------------------------
    # Group record indices by person display name (or participant_code fallback)
    by_name: dict[str, list[int]] = defaultdict(list)
    for i, r in enumerate(rows):
        nm = (r[2] or "").strip()
        if not nm:
            nm = (r[6] or "").strip()
        by_name[nm].append(i)

    # Resolved person clusters: list of dicts
    person_clusters: list[dict] = []

    for nm in sorted(by_name.keys()):
        idxs = by_name[nm]
        # Step 1: bucket by (normalized_province, school_id_or_0)
        # Using norm_provs[i] ensures NFKC normalization ("广⻄"=="广西"), strips
        # redundant suffixes ("浙江省"=="浙江"), and treats country-level tags ("中国") as "".
        buckets: dict[tuple[str, int], list[int]] = defaultdict(list)
        for i in idxs:
            reg = norm_provs[i]
            sk = record_school_keys[i]
            sid = school_key_to_id[sk] if sk is not None else 0
            buckets[(reg, sid)].append(i)

        # Step 2: within each (region, school_id) bucket, split on:
        #   a) year gap > 6 years
        #   b) cohort conflict (|c1 - c2| >= 2)
        #   c) same-notice collision (two rows in the EXACT same notice cannot be the same person)
        base_clusters: list[dict] = []
        for (reg, sid), b_idxs in buckets.items():
            # Sort by (year_or_0, notice_id, row_number)
            b_idxs.sort(key=lambda i: (rows[i][8] or 0, rows[i][0], rows[i][1]))
            sub_clusters: list[dict] = []

            for i in b_idxs:
                notice_id = rows[i][0]
                year = rows[i][8]
                grade = rows[i][5]
                cohort = estimate_cohort(year, grade)
                subj = rows[i][7]
                stage = (rows[i][9] or "").strip().lower()

                # Find best compatible sub-cluster in this bucket
                placed = False
                for sc in reversed(sub_clusters):
                    # Hard rule 1: same notice_id cannot contain the same person twice
                    if notice_id in sc["notices"]:
                        continue
                    # Hard rule 2: year span <= 6
                    if year is not None and sc["min_y"] is not None and sc["max_y"] is not None:
                        if max(sc["max_y"], year) - min(sc["min_y"], year) > 6:
                            continue
                    # Hard rule 3: cohort conflict >= 2 years -> distinct people at same school!
                    if cohort is not None and sc["cohorts"]:
                        avg_c = round(sum(sc["cohorts"]) / len(sc["cohorts"]))
                        if abs(cohort - avg_c) >= 2:
                            continue
                    # Compatible -> attach
                    sc["idxs"].append(i)
                    sc["notices"].add(notice_id)
                    sc["subjects"].add(subj)
                    if stage:
                        sc["stages"].add(stage)
                    if year is not None:
                        sc["min_y"] = year if sc["min_y"] is None else min(sc["min_y"], year)
                        sc["max_y"] = year if sc["max_y"] is None else max(sc["max_y"], year)
                    if cohort is not None:
                        sc["cohorts"].append(cohort)
                    placed = True
                    break

                if not placed:
                    sub_clusters.append(
                        {
                            "reg": reg,
                            "sid": sid,
                            "idxs": [i],
                            "notices": {notice_id},
                            "subjects": {subj},
                            "stages": {stage} if stage else set(),
                            "min_y": year,
                            "max_y": year,
                            "cohorts": [cohort] if cohort is not None else [],
                        }
                    )

            for sc in sub_clusters:
                sc["cohort"] = round(sum(sc["cohorts"]) / len(sc["cohorts"])) if sc["cohorts"] else None
                base_clusters.append(sc)

        # Step 3: high-confidence Union-Find merge across buckets of the same name
        n_c = len(base_clusters)
        if n_c > 1:
            parent = list(range(n_c))
            # Track aggregate constraints per connected component so transitive unions
            # can never violate hard rules (same-notice, year span <= 6, cohort conflict < 2).
            comp_notices: list[set[int]] = [set(bc["notices"]) for bc in base_clusters]
            comp_min_y: list[int | None] = [bc["min_y"] for bc in base_clusters]
            comp_max_y: list[int | None] = [bc["max_y"] for bc in base_clusters]
            comp_cohorts: list[list[int]] = [list(bc["cohorts"]) for bc in base_clusters]
            comp_subjects: list[set[str]] = [set(bc["subjects"]) for bc in base_clusters]
            comp_stages: list[set[str]] = [set(bc["stages"]) for bc in base_clusters]
            comp_anchored: list[bool] = [bool(bc["sid"] > 0 or bc["reg"]) for bc in base_clusters]

            def find(x: int) -> int:
                while parent[x] != x:
                    parent[x] = parent[parent[x]]
                    x = parent[x]
                return x

            def can_union(ri: int, rj: int) -> bool:
                if ri == rj:
                    return False
                # Component-level hard rule 1: never merge if components share any notice_id
                if comp_notices[ri] & comp_notices[rj]:
                    return False
                # Component-level hard rule 2: combined year span <= 6
                if comp_min_y[ri] is not None and comp_min_y[rj] is not None:
                    comb_min = min(comp_min_y[ri], comp_min_y[rj])
                    comb_max = max(comp_max_y[ri], comp_max_y[rj])
                    if comb_max - comb_min > 6:
                        return False
                # Component-level hard rule 3: combined cohort conflict < 2
                if comp_cohorts[ri] and comp_cohorts[rj]:
                    avg_ci = round(sum(comp_cohorts[ri]) / len(comp_cohorts[ri]))
                    avg_cj = round(sum(comp_cohorts[rj]) / len(comp_cohorts[rj]))
                    if abs(avg_ci - avg_cj) >= 2:
                        return False
                return True

            def do_union(ri: int, rj: int) -> None:
                parent[ri] = rj
                comp_notices[rj] |= comp_notices[ri]
                comp_subjects[rj] |= comp_subjects[ri]
                comp_stages[rj] |= comp_stages[ri]
                comp_anchored[rj] = comp_anchored[rj] or comp_anchored[ri]
                if comp_min_y[ri] is not None:
                    comp_min_y[rj] = (
                        comp_min_y[ri]
                        if comp_min_y[rj] is None
                        else min(comp_min_y[rj], comp_min_y[ri])
                    )
                    comp_max_y[rj] = (
                        comp_max_y[ri]
                        if comp_max_y[rj] is None
                        else max(comp_max_y[rj], comp_max_y[ri])
                    )
                comp_cohorts[rj].extend(comp_cohorts[ri])

            for i in range(n_c):
                for j in range(i + 1, n_c):
                    ri, rj = find(i), find(j)
                    if not can_union(ri, rj):
                        continue
                    a, b = base_clusters[i], base_clusters[j]

                    same_sid = a["sid"] > 0 and a["sid"] == b["sid"]
                    same_reg = bool(a["reg"] and b["reg"] and a["reg"] == b["reg"])
                    one_missing_reg = not a["reg"] or not b["reg"]

                    merge = False
                    if same_sid and (same_reg or one_missing_reg):
                        merge = True
                    elif same_reg:
                        if a["cohort"] is not None and b["cohort"] is not None and abs(a["cohort"] - b["cohort"]) <= 1:
                            merge = True
                        elif (a["subjects"] & b["subjects"]) and a["min_y"] is not None and b["min_y"] is not None:
                            gap = max(0, max(a["min_y"], b["min_y"]) - min(a["max_y"], b["max_y"]))
                            if gap <= 1:
                                merge = True

                    if merge:
                        do_union(ri, rj)

            # Step 3b: attach unanchored high-stage components (e.g. IMO/IPhO/IChO/IBO/IOI
            # records whose official notices omit both school and province) to their unique
            # compatible domestic component of the same name & subject.
            _HIGH_STAGES = {"international", "selection", "national", "national_final", "special"}
            roots = sorted({find(i) for i in range(n_c)})
            unanchored_high = [
                r for r in roots
                if not comp_anchored[r] and (comp_stages[r] & _HIGH_STAGES)
            ]
            for u in unanchored_high:
                ru = find(u)
                if comp_anchored[ru]:
                    continue
                u_min, u_max = comp_min_y[ru], comp_max_y[ru]
                if u_min is None or u_max is None:
                    continue
                is_intl = "international" in comp_stages[ru]
                max_gap = 2 if is_intl else 1

                cands: list[int] = []
                for t in roots:
                    rt = find(t)
                    if rt == ru or not comp_anchored[rt]:
                        continue
                    if not (comp_subjects[ru] & comp_subjects[rt]):
                        continue
                    if not can_union(ru, rt):
                        continue
                    t_min, t_max = comp_min_y[rt], comp_max_y[rt]
                    if t_min is None or t_max is None:
                        continue
                    gap = max(0, max(u_min, t_min) - min(u_max, t_max))
                    if gap <= max_gap:
                        cands.append(rt)

                # Deduplicate candidate roots
                cands = sorted(set(cands))
                target: int | None = None
                if len(cands) == 1:
                    target = cands[0]
                elif len(cands) > 1 and is_intl:
                    # International team members come from selection (国家集训队/国家队) or national finals
                    tier_sel = [rt for rt in cands if "selection" in comp_stages[rt]]
                    if len(tier_sel) == 1:
                        target = tier_sel[0]
                    elif len(tier_sel) == 0:
                        tier_nat = [
                            rt for rt in cands
                            if "national" in comp_stages[rt] or "national_final" in comp_stages[rt]
                        ]
                        if len(tier_nat) == 1:
                            target = tier_nat[0]

                if target is not None and can_union(ru, target):
                    do_union(ru, target)

            grouped: dict[int, list[dict]] = defaultdict(list)
            for idx_c, bc in enumerate(base_clusters):
                grouped[find(idx_c)].append(bc)
            final_clusters = list(grouped.values())
        else:
            final_clusters = [[bc] for bc in base_clusters]

        # Build canonical person cluster records & deterministic seed keys
        # Sort clusters deterministically so disambiguation suffixes (#1, #2) are stable
        built_for_name: list[dict] = []
        for group in final_clusters:
            all_idxs: list[int] = []
            reg_cnt: Counter[str] = Counter()
            sid_cnt: Counter[int] = Counter()
            cohorts: list[int] = []
            years: list[int] = []
            for bc in group:
                all_idxs.extend(bc["idxs"])
                if bc["reg"]:
                    reg_cnt[bc["reg"]] += len(bc["idxs"])
                if bc["sid"] > 0:
                    sid_cnt[bc["sid"]] += len(bc["idxs"])
                cohorts.extend(bc["cohorts"])
                if bc["min_y"] is not None:
                    years.append(bc["min_y"])
                if bc["max_y"] is not None:
                    years.append(bc["max_y"])

            all_idxs.sort()
            primary_reg = reg_cnt.most_common(1)[0][0] if reg_cnt else ""
            primary_sid = sid_cnt.most_common(1)[0][0] if sid_cnt else 0
            cohort = round(sum(cohorts) / len(cohorts)) if cohorts else None
            min_y = min(years) if years else None
            max_y = max(years) if years else None
            anchor_year = cohort if cohort is not None else (min_y or 0)
            # Get school canonical norm for stable hash seed
            primary_norm = ""
            if primary_sid > 0:
                primary_norm = sorted_school_keys[primary_sid - 1][1]
            first_row = rows[all_idxs[0]]
            built_for_name.append(
                {
                    "name": nm,
                    "region": primary_reg or None,
                    "primary_school_id": primary_sid if primary_sid > 0 else None,
                    "cohort": cohort,
                    "min_year": min_y,
                    "max_year": max_y,
                    "idxs": all_idxs,
                    "base_seed": f"person|{nm}|{primary_reg}|{primary_norm}|{anchor_year}",
                    "tie_break": (primary_reg, primary_norm, anchor_year, first_row[0], first_row[1]),
                }
            )

        built_for_name.sort(key=lambda x: x["tie_break"])
        seed_seen: Counter[str] = Counter()
        for item in built_for_name:
            base_seed = item["base_seed"]
            occ = seed_seen[base_seed]
            seed_seen[base_seed] += 1
            item["seed"] = base_seed if occ == 0 else f"{base_seed}|#{occ}"
            person_clusters.append(item)

    # Assign deterministic integer IDs (1..P) and stable 32-bit UIDs (p_<8hex>)
    used_person_u32: set[int] = set()
    person_rows_to_insert: list[tuple] = []
    record_updates: list[tuple[int | None, int, int, int]] = []

    for pid, item in enumerate(person_clusters, 1):
        uid_int = _hash_u32(item["seed"], used_person_u32)
        uid = format_person_uid(uid_int)
        person_rows_to_insert.append(
            (
                pid,
                uid,
                uid_int,
                item["name"],
                item["region"],
                item["primary_school_id"],
                item["cohort"],
                item["min_year"],
                item["max_year"],
                len(item["idxs"]),
            )
        )
        for i in item["idxs"]:
            sk = record_school_keys[i]
            sid = school_key_to_id[sk] if sk is not None else None
            record_updates.append((sid, pid, rows[i][0], rows[i][1]))

    db.executemany(
        """
        INSERT INTO schools (id, uid, uid_int, canonical_name, norm_name, region, aliases_json, record_count)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        school_rows_to_insert,
    )
    db.executemany(
        """
        INSERT INTO persons (id, uid, uid_int, name, region, primary_school_id, cohort, min_year, max_year, record_count)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        person_rows_to_insert,
    )
    db.executemany(
        "UPDATE records SET school_id = ?, person_id = ? WHERE notice_id = ? AND row_number = ?",
        record_updates,
    )

    return len(school_rows_to_insert), len(person_rows_to_insert)
