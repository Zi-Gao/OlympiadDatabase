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
    "华中师范大学附属第一中学": "华中师范大学第一附属中学",
    "华东师大二附中": "华东师范大学第二附属中学",
    "华东师范大学二附中": "华东师范大学第二附属中学",
    "华师大二附中": "华东师范大学第二附属中学",
    "南师附中": "南京师范大学附属中学",
    "东北师大附中": "东北师范大学附属中学",
    "西工大附中": "西北工业大学附属中学",
    "成都七中": "成都第七中学",
    "巴蜀中学": "巴蜀中学校",
    "重庆巴蜀中学": "巴蜀中学校",
    "湖南师大附中": "湖南师范大学附属中学",
    "湖南师大附属中学": "湖南师范大学附属中学",
    "华南师大附中": "华南师范大学附属中学",
    "江西师大附中": "江西师范大学附属中学",
    "北师大实验中学": "北京师范大学附属实验中学",
    "清华附中": "清华大学附属中学",
    "北大附中": "北京大学附属中学",
    "复旦附中": "复旦大学附属中学",
    "交大附中": "上海交通大学附属中学",
    "上中": "上海中学",
    "杭二中": "杭州第二中学",
    "学军中学": "杭州学军中学",
    "柳州高中": "柳州高级中学",
    "一零一中学": "第一零一中学",
    "北京一零一中学": "第一零一中学",
    "北京第一零一中学": "第一零一中学",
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
_SHORT_NUM_SCHOOL_RE = re.compile(r"^([\u4e00-\u9fa5]{2,4})([一二三四五六七八九十])中$")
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
    "\u2ea0": "民",
    "\u2ec4": "西",
    "\u2ec6": "西",
    "\u2ec9": "贝",
    "\u2ecb": "车",
    "\u2ed3": "长",
    "\u2ed4": "门",
    "\u2ed8": "青",
    "\u2edb": "风",
    "\u2edc": "飞",
    "\u2ee2": "马",
    "\u2ee9": "黄",
    "\u2eec": "齐",
    "\u2ef0": "龙",
})

_CN_DIGITS = "零一二三四五六七八九"
_ARABIC_ORDINAL_SCHOOL_RE = re.compile(
    r"第(\d{1,3})(中学|中学校|高级中学|实验中学|外国语学校|初级中学|完全中学)"
)
_DIGIT_101_RE = re.compile(r"第?一[0O〇o零]一(中学)")
_NON_SCHOOL_RE = re.compile(
    r"(?:个人报名|社会报名|外省市|其他|培训学校|培训中心|教育科技|信息科技|科技有限公司|少儿编程|"
    r"编程|学而思|童程童美|少年宫|青少年宫|科艺中心|科艺教中心|教体局|考点)"
)
_INTRACITY_CAMPUS_RE = re.compile(r"^(.{4,}?(?:中学|中学校|学校|书院|附中))([\u4e00-\u9fa5]{1,6}校区)$")


def _int_to_cn_school_num(n: int) -> str:
    if n <= 0 or n >= 1000:
        return str(n)
    if n < 10:
        return _CN_DIGITS[n]
    if n < 20:
        return "十" if n == 10 else "十" + _CN_DIGITS[n % 10]
    if n < 100:
        t, u = divmod(n, 10)
        return _CN_DIGITS[t] + "十" + (_CN_DIGITS[u] if u else "")
    # 100..999: schools like 第101中学 -> 第一零一中学, 第171中学 -> 第一七一中学
    return "".join(_CN_DIGITS[int(ch)] for ch in str(n))


def _is_non_school(raw_or_norm: str | None) -> bool:
    if not raw_or_norm:
        return True
    return bool(_NON_SCHOOL_RE.search(raw_or_norm))


def _school_campus_parent(norm_school: str) -> str:
    """Strip an intra-city campus suffix (e.g. 呼和浩特第二中学呼伦校区 -> 呼和浩特第二中学)."""
    m = _INTRACITY_CAMPUS_RE.match(norm_school)
    if not m:
        return norm_school
    base, campus = m.group(1), m.group(2)
    campus_stem = campus[:-2]
    # Never strip if campus name itself is another major city/province
    if campus_stem in MAJOR_PLACES or _GENERIC_SCHOOL_RE.match(base):
        return norm_school
    return base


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
    s = unicodedata.normalize("NFKC", raw).translate(_CJK_RADICAL_FIX).strip()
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
    # Normalize numeric ordinals in school names (e.g. 第27中学 -> 第二十七中学, 第一0一中学/第101中学 -> 第一零一中学)
    s = _DIGIT_101_RE.sub(r"第一零一\1", s)
    s = _ARABIC_ORDINAL_SCHOOL_RE.sub(
        lambda m: f"第{_int_to_cn_school_num(int(m.group(1)))}{m.group(2)}", s
    )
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


# Series / (series, stage) whose competition & grade annotation belong to the
# academic year starting in `year - 1` (winter/spring/summer before Sept 1).
_PREV_AY_SERIES = frozenset({
    "chsbo",           # 生物学联赛 (5月)
    "noi",             # NOI 国赛 (7月暑假)
    "noi-winter-camp", # NOI 冬令营 (1-2月寒假)
    "apio",            # APIO (5月)
    "cts",             # CTS (4-5月)
    "noi-spring",      # NOI 春季测试 (3月)
    "noi-online-j",    # NOI Online (3-5月)
    "noi-online-s",    # NOI Online (3-5月)
})
_PREV_AY_SELECTION_SERIES = frozenset({"imo", "ipho", "icho", "ibo"})


def estimate_academic_year(
    year: int | None,
    series: str | None = None,
    stage: str | None = None,
) -> int | None:
    """Return the academic-year start year (e.g. 2024 for the 2024-2025 school year)."""
    if not year:
        return None
    ser = (series or "").strip().lower()
    stg = (stage or "").strip().lower()
    # IOI <year> national team selection is determined at NOI <year-1> (July),
    # which belongs to academic year <year-2>.. <year-1>.
    if ser == "ioi" and stg == "selection":
        return year - 2
    if ser in _PREV_AY_SERIES:
        return year - 1
    if stg == "selection" and ser in _PREV_AY_SELECTION_SERIES:
        return year - 1
    return year


_GRADE_ENROLL_YEAR_RE = re.compile(r"高\s*(20\d{2})\s*级")
_GRADE_GRAD_YEAR_RE = re.compile(r"(?:高\s*)?(20\d{2})\s*届")
_HS_ONLY_SERIES = frozenset({"ccho", "cpho", "math-league", "cmo", "chsbo", "cnbo"})


def estimate_cohort(
    year: int | None,
    grade: str | None,
    series: str | None = None,
    stage: str | None = None,
) -> int | None:
    if not grade:
        return None
    g = re.sub(r"\s+", "", unicodedata.normalize("NFKC", grade))
    m_grad = _GRADE_GRAD_YEAR_RE.search(g)
    if m_grad:
        return int(m_grad.group(1))
    m_enr = _GRADE_ENROLL_YEAR_RE.search(g)
    if m_enr:
        return int(m_enr.group(1)) + 3
    ay = estimate_academic_year(year, series, stage)
    if not ay:
        return None
    if any(k in g for k in ("高三", "高中三", "高3", "12年级", "十二年级", "中六")):
        return ay + 1
    if any(k in g for k in ("高二", "高中二", "高2", "11年级", "十一年级", "中五")):
        return ay + 2
    if any(k in g for k in ("高一", "高中一", "高1", "10年级", "十年级", "中四")):
        return ay + 3
    if any(k in g for k in ("初四", "初三", "初中三", "初3", "9年级", "九年级")):
        return ay + 4
    if any(k in g for k in ("初二", "初中二", "初2", "8年级", "八年级")):
        return ay + 5
    if any(k in g for k in ("初一", "初中一", "初1", "7年级", "七年级")):
        return ay + 6
    if any(k in g for k in ("六年级", "6年级")):
        return ay + 7
    if any(k in g for k in ("五年级", "5年级")):
        return ay + 8
    if any(k in g for k in ("四年级", "4年级")):
        return ay + 9
    return None


def estimate_edu_stage(
    grade: str | None,
    school_norm: str | None = None,
    series: str | None = None,
) -> str | None:
    """Classify a record's education stage: 'primary', 'middle', 'high', or None."""
    if grade:
        g = re.sub(r"\s+", "", unicodedata.normalize("NFKC", grade))
        if _GRADE_ENROLL_YEAR_RE.search(g) or _GRADE_GRAD_YEAR_RE.search(g):
            return "high"
        if any(k in g for k in (
            "高三", "高二", "高一", "高中", "高3", "高2", "高1",
            "12年级", "11年级", "10年级", "十二年级", "十一年级", "十年级",
            "中六", "中五", "中四",
        )):
            return "high"
        if any(k in g for k in (
            "初四", "初三", "初二", "初一", "初中", "初3", "初2", "初1",
            "9年级", "8年级", "7年级", "九年级", "八年级", "七年级",
        )):
            return "middle"
        if any(k in g for k in ("小学", "六年级", "五年级", "四年级", "三年级", "6年级", "5年级", "4年级")):
            return "primary"
    sn = school_norm or ""
    if sn and not _is_non_school(sn):
        if any(k in sn for k in ("小学", "附小")) and "中学" not in sn:
            return "primary"
        if any(k in sn for k in ("初级中学", "初中部", "初级实验中学")) and "高级" not in sn:
            return "middle"
        if any(k in sn for k in ("高级中学", "高中部")) and "初级" not in sn:
            return "high"
    ser = (series or "").strip().lower()
    if ser in _HS_ONLY_SERIES:
        return "high"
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
            r.grade, r.participant_code, n.subject, n.year, n.stage, n.series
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

    for _, _, _, region, school, _, _, _, _, _, _ in rows:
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
            dist_stem = m_c.group(1)[:-1]
            # Never strip "区"/"县" when the stem is itself a prefecture-level city/province
            # (e.g. 长沙县第一中学 must stay distinct from 长沙市第一中学 -> 长沙第一中学).
            if dist_stem in MAJOR_PLACES:
                continue
            bare_dist_form = dist_stem + m_c.group(2)
            if (prov, _school_stem(bare_dist_form)) in prov_stem_set and not _is_generic_school(bare_dist_form):
                collapsed_norms[i] = bare_dist_form

    prov_norm_set: set[tuple[str, str]] = {
        (prov, ns) for prov, ns in zip(norm_provs, collapsed_norms) if prov and ns
    }
    for i, (ns, prov) in enumerate(zip(collapsed_norms, norm_provs)):
        if not ns or not prov:
            continue
        m_sn = _SHORT_NUM_SCHOOL_RE.match(ns)
        if m_sn:
            full_form = f"{m_sn.group(1)}第{m_sn.group(2)}中学"
            if (prov, full_form) in prov_norm_set and not _is_generic_school(full_form):
                collapsed_norms[i] = full_form
                continue
        if ns.endswith("附属学校") and len(ns) >= 6:
            mid_form = ns[:-2] + "中学"
            if (prov, mid_form) in prov_norm_set and not _is_generic_school(mid_form):
                collapsed_norms[i] = mid_form
                continue
        if not ns.endswith("高级中学"):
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

    for (_, _, _, _, school, _, _, _, _, _, _), ns, prov in zip(rows, collapsed_norms, norm_provs):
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

    # Build school_id -> base_school_key mapping for Phase 2 person resolution:
    # - Non-schools (个人报名, 培训机构, 编程机构) map to None so they never cause
    #   spurious "different school" conflicts or high-school cross-merge blocks.
    # - Intra-city campus variants (e.g. 呼和浩特第二中学呼伦校区) map to their parent
    #   school (呼和浩特第二中学), while cross-city branches (德阳成都外国语学校) stay distinct.
    school_id_to_base_key: dict[int, tuple[str, str] | None] = {}
    school_id_to_norm: dict[int, str] = {}
    for idx, sk in enumerate(sorted_school_keys, 1):
        reg, ns = sk
        school_id_to_norm[idx] = ns
        if _is_non_school(ns):
            school_id_to_base_key[idx] = None
        else:
            school_id_to_base_key[idx] = (reg, _school_campus_parent(ns))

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
        #   a) academic-year span limit (<= 6 normally, <= 8 when primary school is included;
        #      for unanchored sid=0 & reg="" buckets, same subject only & year span <= 2)
        #   b) cohort conflict (max(cohorts) - min(cohorts) >= 2)
        #   c) same-notice collision (two rows in the EXACT same notice cannot be the same person)
        base_clusters: list[dict] = []
        for (reg, sid), b_idxs in buckets.items():
            # Sort by (academic_year_or_year_or_0, notice_id, row_number)
            b_idxs.sort(
                key=lambda i: (
                    estimate_academic_year(rows[i][8], rows[i][10], rows[i][9]) or rows[i][8] or 0,
                    rows[i][0],
                    rows[i][1],
                )
            )
            sub_clusters: list[dict] = []
            base_key = school_id_to_base_key.get(sid) if sid > 0 else None
            school_norm = school_id_to_norm.get(sid, "") if sid > 0 else ""

            for i in b_idxs:
                notice_id = rows[i][0]
                year = rows[i][8]
                grade = rows[i][5]
                subj = rows[i][7]
                stage = (rows[i][9] or "").strip().lower()
                series = (rows[i][10] or "").strip().lower()
                ay = estimate_academic_year(year, series, stage)
                cohort = estimate_cohort(year, grade, series, stage)
                edu_stage = estimate_edu_stage(grade, school_norm, series)

                # Find best compatible sub-cluster in this bucket
                placed = False
                for sc in reversed(sub_clusters):
                    # Hard rule 1: same notice_id cannot contain the same person twice
                    if notice_id in sc["notices"]:
                        continue
                    # Unanchored bucket (no school & no province, e.g. international team notices):
                    # never merge across different subjects or > 2 year span.
                    if sid == 0 and not reg:
                        if subj not in sc["subjects"]:
                            continue
                        if year is not None and sc["min_y"] is not None and sc["max_y"] is not None:
                            if max(sc["max_y"], year) - min(sc["min_y"], year) > 2:
                                continue
                    elif sid == 0:
                        # Province-only (missing school): don't blindly merge unrelated subjects
                        # when neither side has cohort evidence.
                        if cohort is None and not sc["cohorts"] and subj not in sc["subjects"]:
                            continue
                    # Hard rule 2: academic-year span limit
                    if ay is not None and sc["min_ay"] is not None and sc["max_ay"] is not None:
                        has_primary = (edu_stage == "primary") or ("primary" in sc["edu_stages"])
                        max_span = 8 if has_primary else 6
                        if max(sc["max_ay"], ay) - min(sc["min_ay"], ay) > max_span:
                            continue
                    # Hard rule 3: strict cohort range check (no average drift!)
                    if cohort is not None and sc["cohorts"]:
                        if max(sc["max_c"], cohort) - min(sc["min_c"], cohort) >= 2:
                            continue
                    # Compatible -> attach
                    sc["idxs"].append(i)
                    sc["notices"].add(notice_id)
                    sc["subjects"].add(subj)
                    if stage:
                        sc["stages"].add(stage)
                    if edu_stage:
                        sc["edu_stages"].add(edu_stage)
                    if year is not None:
                        sc["min_y"] = year if sc["min_y"] is None else min(sc["min_y"], year)
                        sc["max_y"] = year if sc["max_y"] is None else max(sc["max_y"], year)
                    if ay is not None:
                        sc["min_ay"] = ay if sc["min_ay"] is None else min(sc["min_ay"], ay)
                        sc["max_ay"] = ay if sc["max_ay"] is None else max(sc["max_ay"], ay)
                        if base_key is not None:
                            sc["ay_schools"][ay].add(base_key)
                    if base_key is not None and edu_stage == "high":
                        sc["hs_schools"].add(base_key)
                    if cohort is not None:
                        sc["cohorts"].append(cohort)
                        sc["min_c"] = cohort if sc["min_c"] is None else min(sc["min_c"], cohort)
                        sc["max_c"] = cohort if sc["max_c"] is None else max(sc["max_c"], cohort)
                    placed = True
                    break

                if not placed:
                    ay_schools: dict[int, set[tuple[str, str]]] = defaultdict(set)
                    if ay is not None and base_key is not None:
                        ay_schools[ay].add(base_key)
                    hs_schools: set[tuple[str, str]] = set()
                    if base_key is not None and edu_stage == "high":
                        hs_schools.add(base_key)
                    sub_clusters.append(
                        {
                            "reg": reg,
                            "sid": sid,
                            "base_key": base_key,
                            "idxs": [i],
                            "notices": {notice_id},
                            "subjects": {subj},
                            "stages": {stage} if stage else set(),
                            "edu_stages": {edu_stage} if edu_stage else set(),
                            "min_y": year,
                            "max_y": year,
                            "min_ay": ay,
                            "max_ay": ay,
                            "ay_schools": ay_schools,
                            "hs_schools": hs_schools,
                            "cohorts": [cohort] if cohort is not None else [],
                            "min_c": cohort,
                            "max_c": cohort,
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
            # can never violate hard rules.
            comp_notices: list[set[int]] = [set(bc["notices"]) for bc in base_clusters]
            comp_min_y: list[int | None] = [bc["min_y"] for bc in base_clusters]
            comp_max_y: list[int | None] = [bc["max_y"] for bc in base_clusters]
            comp_min_ay: list[int | None] = [bc["min_ay"] for bc in base_clusters]
            comp_max_ay: list[int | None] = [bc["max_ay"] for bc in base_clusters]
            comp_cohorts: list[list[int]] = [list(bc["cohorts"]) for bc in base_clusters]
            comp_min_c: list[int | None] = [bc["min_c"] for bc in base_clusters]
            comp_max_c: list[int | None] = [bc["max_c"] for bc in base_clusters]
            comp_subjects: list[set[str]] = [set(bc["subjects"]) for bc in base_clusters]
            comp_stages: list[set[str]] = [set(bc["stages"]) for bc in base_clusters]
            comp_edu_stages: list[set[str]] = [set(bc["edu_stages"]) for bc in base_clusters]
            comp_anchored: list[bool] = [bool(bc["sid"] > 0 or bc["reg"]) for bc in base_clusters]
            comp_ay_schools: list[dict[int, set[tuple[str, str]]]] = [
                {ay: set(skeys) for ay, skeys in bc["ay_schools"].items()} for bc in base_clusters
            ]
            comp_hs_schools: list[set[tuple[str, str]]] = [set(bc["hs_schools"]) for bc in base_clusters]
            comp_base_schools: list[set[tuple[str, str]]] = [
                {bc["base_key"]} if bc["base_key"] is not None else set() for bc in base_clusters
            ]

            def find(x: int) -> int:
                while parent[x] != x:
                    parent[x] = parent[parent[x]]
                    x = parent[x]
                return x

            def can_union(ri: int, rj: int) -> bool:
                if ri == rj:
                    return False
                # Hard rule 1: never merge if components share any notice_id
                if comp_notices[ri] & comp_notices[rj]:
                    return False
                # Hard rule 2: academic-year span <= 6 (or <= 8 when primary school is included)
                if comp_min_ay[ri] is not None and comp_min_ay[rj] is not None:
                    comb_min_ay = min(comp_min_ay[ri], comp_min_ay[rj])
                    comb_max_ay = max(comp_max_ay[ri], comp_max_ay[rj])
                    has_primary = ("primary" in comp_edu_stages[ri]) or ("primary" in comp_edu_stages[rj])
                    max_span = 8 if has_primary else 6
                    if comb_max_ay - comb_min_ay > max_span:
                        return False
                # Hard rule 3: never merge records from different regular parent schools
                # in the same academic year.
                ay_i, ay_j = comp_ay_schools[ri], comp_ay_schools[rj]
                if ay_i and ay_j:
                    for ay, skeys_i in ay_i.items():
                        skeys_j = ay_j.get(ay)
                        if skeys_j and (skeys_i != skeys_j or len(skeys_i) > 1):
                            return False
                # Hard rule 4: never merge two distinct regular high schools
                comb_hs = comp_hs_schools[ri] | comp_hs_schools[rj]
                if len(comb_hs) > 1:
                    return False
                # Hard rule 5: strict cohort range check (no average drift!)
                # Same parent school allows spread <= 1; cross-school requires exact cohort match (spread == 0).
                if comp_min_c[ri] is not None and comp_min_c[rj] is not None:
                    comb_min_c = min(comp_min_c[ri], comp_min_c[rj])
                    comb_max_c = max(comp_max_c[ri], comp_max_c[rj])
                    comb_base_schools = comp_base_schools[ri] | comp_base_schools[rj]
                    max_spread = 0 if len(comb_base_schools) > 1 else 1
                    if comb_max_c - comb_min_c > max_spread:
                        return False
                return True

            def do_union(ri: int, rj: int) -> None:
                parent[ri] = rj
                comp_notices[rj] |= comp_notices[ri]
                comp_subjects[rj] |= comp_subjects[ri]
                comp_stages[rj] |= comp_stages[ri]
                comp_edu_stages[rj] |= comp_edu_stages[ri]
                comp_hs_schools[rj] |= comp_hs_schools[ri]
                comp_base_schools[rj] |= comp_base_schools[ri]
                comp_anchored[rj] = comp_anchored[rj] or comp_anchored[ri]
                for ay, skeys in comp_ay_schools[ri].items():
                    if ay in comp_ay_schools[rj]:
                        comp_ay_schools[rj][ay] |= skeys
                    else:
                        comp_ay_schools[rj][ay] = set(skeys)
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
                if comp_min_ay[ri] is not None:
                    comp_min_ay[rj] = (
                        comp_min_ay[ri]
                        if comp_min_ay[rj] is None
                        else min(comp_min_ay[rj], comp_min_ay[ri])
                    )
                    comp_max_ay[rj] = (
                        comp_max_ay[ri]
                        if comp_max_ay[rj] is None
                        else max(comp_max_ay[rj], comp_max_ay[ri])
                    )
                if comp_min_c[ri] is not None:
                    comp_min_c[rj] = (
                        comp_min_c[ri]
                        if comp_min_c[rj] is None
                        else min(comp_min_c[rj], comp_min_c[ri])
                    )
                    comp_max_c[rj] = (
                        comp_max_c[ri]
                        if comp_max_c[rj] is None
                        else max(comp_max_c[rj], comp_max_c[ri])
                    )
                comp_cohorts[rj].extend(comp_cohorts[ri])

            _EDU_RANK = {"primary": 1, "middle": 2, "high": 3}

            def _is_valid_promotion(a: dict, b: dict) -> bool:
                """Check whether two different regular schools form a valid progression
                (primary -> middle, primary -> high, or middle -> high)."""
                ra = [_EDU_RANK[s] for s in a["edu_stages"] if s in _EDU_RANK]
                rb = [_EDU_RANK[s] for s in b["edu_stages"] if s in _EDU_RANK]
                if not ra or not rb:
                    return False
                a_max_r, a_min_r = max(ra), min(ra)
                b_max_r, b_min_r = max(rb), min(rb)
                # Must be strictly ordered across education tiers (never high->high or middle->middle)
                if a_max_r < b_min_r:
                    low, high = a, b
                elif b_max_r < a_min_r:
                    low, high = b, a
                else:
                    return False
                # Academic years must progress forward (no time reversal)
                if low["max_ay"] is not None and high["min_ay"] is not None:
                    if low["max_ay"] >= high["min_ay"]:
                        return False
                # Require exact cohort match when both have cohorts;
                # otherwise (e.g. "小学/无" -> middle/high) require same subject & adjacent years.
                if low["min_c"] is not None and high["min_c"] is not None:
                    return low["min_c"] == high["min_c"] and low["max_c"] == high["max_c"]
                if (low["subjects"] & high["subjects"]) and low["max_ay"] is not None and high["min_ay"] is not None:
                    return (high["min_ay"] - low["max_ay"]) <= 2
                return False

            # Merge in priority tiers so same-school/campus clusters assemble before cross-school checks:
            #   Tier 1: same regular parent school (including intra-city campuses & missing-province records)
            #   Tier 2: same-province cross-tier school promotion (primary->middle->high)
            #   Tier 3: same-province merge involving missing-school / non-school (个人报名/培训机构)
            tier1_pairs: list[tuple[int, int]] = []
            tier2_pairs: list[tuple[int, int]] = []
            tier3_pairs: list[tuple[int, int]] = []

            for i in range(n_c):
                for j in range(i + 1, n_c):
                    a, b = base_clusters[i], base_clusters[j]
                    same_base = a["base_key"] is not None and a["base_key"] == b["base_key"]
                    same_reg = bool(a["reg"] and b["reg"] and a["reg"] == b["reg"])
                    one_missing_reg = not a["reg"] or not b["reg"]
                    if same_base and (same_reg or one_missing_reg):
                        tier1_pairs.append((i, j))
                    elif same_reg:
                        if a["base_key"] is not None and b["base_key"] is not None:
                            if _is_valid_promotion(a, b):
                                tier2_pairs.append((i, j))
                        elif a["base_key"] is not None or b["base_key"] is not None:
                            # One side is missing school or a training/personal-registration entry
                            if a["min_c"] is not None and b["min_c"] is not None:
                                if a["min_c"] == b["min_c"] and a["max_c"] == b["max_c"]:
                                    tier3_pairs.append((i, j))
                            elif (a["subjects"] & b["subjects"]) and a["min_ay"] is not None and b["min_ay"] is not None:
                                gap = max(0, max(a["min_ay"], b["min_ay"]) - min(a["max_ay"], b["max_ay"]))
                                if gap <= 1:
                                    tier3_pairs.append((i, j))

            for pairs in (tier1_pairs, tier2_pairs, tier3_pairs):
                for i, j in pairs:
                    ri, rj = find(i), find(j)
                    if can_union(ri, rj):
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
