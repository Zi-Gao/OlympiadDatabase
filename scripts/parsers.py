"""Extract public competition fields from source tables."""

import csv
import io
import re
import subprocess
import unicodedata
from collections import Counter
from functools import lru_cache
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urljoin
from zipfile import ZipFile

import pdfplumber
import xlrd
from bs4 import BeautifulSoup
from openpyxl import load_workbook

from source_files import FORMATS, document_format

AWARDS = {
    "一等奖": 1, "二等奖": 2, "三等奖": 3,
    "金牌": 1, "银牌": 2, "铜牌": 3,
    "金奖": 1, "银奖": 2, "铜奖": 3,
    "壹等奖": 1, "贰等奖": 2, "叁等奖": 3,
}
AWARD_PATTERN = "|".join(AWARDS)
AWARD_SHORT = {"一等": 1, "二等": 2, "三等": 3, "1等": 1, "2等": 2, "3等": 3}
REGIONS = (
    "北京 天津 河北 山西 内蒙古 辽宁 吉林 黑龙江 上海 江苏 浙江 安徽 福建 江西 山东 河南 湖北 湖南 "
    "广东 广西 海南 重庆 四川 贵州 云南 西藏 陕西 甘肃 青海 宁夏 新疆 香港 澳门 台湾"
).split()
MAX_BYTES = 40 * 1024 * 1024
CTSC_2012_HEADER = "省份姓名总分奖项学校年级"
CTSC_2012_ROW = re.compile(
    rf"(?P<region>{'|'.join(REGIONS)})(?P<name>[\u3400-\u9fff]{{2,4}})"
    r"(?P<score>\d+)(?P<result>[金银铜])(?P<school>.+?)(?P<grade>高[一二三]|初三)"
    rf"(?=(?:{'|'.join(REGIONS)})[\u3400-\u9fff]{{2,4}}\d+[金银铜]|$)"
)
CPHO_2012_REPRINT_ROW = re.compile(
    rf"(?P<region>{'|'.join(REGIONS)})\s+"
    r"(?P<name>[\u3400-\u9fff·]{2,4}|[\u3400-\u9fff]\s+[\u3400-\u9fff])\s+"
    r"(?P<school>.+?)(?<!\d)\s*(?P<rank>\d+)\s+(?P<result>[金银铜]牌)"
)


class PDFNeedsOCR(ValueError):
    """The PDF has page images but neither text extractor found text."""

HEADERS = {
    "name": {"姓名", "学生姓名", "考生姓名", "选手姓名", "参赛者姓名", "获奖学生姓名", "名字"},
    "region": {"省份", "省市", "省市区", "所在省份", "所在省市", "地区", "赛区", "省", "省市自治区",
               "省自治区直辖市", "省自治区直辖市特区", "所在省自治区直辖市", "代表队", "队名"},
    "school": {"学校", "中学", "中学全称", "所在中学", "所在学校", "所在学校名称", "所在学校全称", "学校名称",
               "学校全称", "所在中学全称", "毕业中学", "毕业中学全称", "所在学校全名", "就读学校", "学籍学校"},
    "grade": {"年级", "所在年级", "就读年级", "年级暑假前"},
    "result": {"奖项", "获奖", "获奖等级", "获奖级别", "获奖等第", "获奖类别", "获奖名称", "获奖情况", "赛区奖等级",
               "奖项等级", "奖项名称", "奖牌", "获奖奖项", "奖励等级", "等级", "评级", "认证等级",
               "奖级", "获奖等次", "获奖级别及奖项", "所获奖项", "证书等级",
               "成绩等级", "入选情况", "晋级情况", "等第"},
    "province_award": {"省奖等级"},
    "score": {"总分", "总成绩", "成绩", "总成绩分数", "得分", "最终得分", "分数", "总T值", "总t值", "T总值", "总T值成绩"},
    "rank": {"名次", "排名", "总排名", "总名次", "成绩排名"},
}
HEADER_KEYS = {alias: field for field, aliases in HEADERS.items() for alias in aliases}


def clean(value):
    if value is None:
        return ""
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", str(value))).strip()


def key(value):
    return re.sub(r"[\s\W_]+", "", unicodedata.normalize("NFKC", clean(value)))


def region_of(value):
    value = clean(value)
    for region in REGIONS:
        if re.fullmatch(region + r"(?:特别行政区|回族自治区|壮族自治区|维吾尔自治区|自治区|特区|省|市|赛区|队)?",
                        value.replace(" ", "")):
            return region
    return value or None


def region_hint(value):
    value = re.sub(r"^\d+[-.\s]*", "", clean(value))
    direct = region_of(value)
    if direct in REGIONS:
        return direct
    match = re.search(r"[（(](" + "|".join(REGIONS) + r")[）)]", value)
    return match[1] if match else None


def result_hint(value):
    value = clean(value)
    rating = re.search(r"(?:CSP-J/?S\s*20\d{2}\s*)?第二轮(?:提高|入门)级([一二三]等)\s*(?:评级)?名单", value)
    if rating:
        return rating[1]
    label = re.search(r"(金牌|银牌|铜牌)分数线上选手", value)
    if label:
        return label[0]
    labels = set(re.findall(AWARD_PATTERN + r"|[一二三四]级", value))
    if len(labels) == 1 and "二、三等奖" not in value and "二三等奖" not in value:
        return labels.pop()
    alias = re.fullmatch(rf"({AWARD_PATTERN})\s*\(({AWARD_PATTERN})\)", value)
    if alias and AWARDS[alias[1]] == AWARDS[alias[2]]:
        return value
    return None


def number(value):
    if not re.fullmatch(r"[+-]?\d+(?:\.\d+)?", value):
        return None
    return float(value) if "." in value else int(value)


def record(name, region=None, school=None, grade=None, result=None, score=None, rank=None, province_award=None,
           participant_code=None):
    name = re.sub(r"\s+", "", clean(name)) if re.fullmatch(r"[\u3400-\u9fff\s·]+", clean(name)) else clean(name)
    result = clean(result)
    levels = {AWARDS[label] for label in re.findall(AWARD_PATTERN, result)}
    award_level = (levels.pop() if len(levels) == 1 and
                   re.fullmatch(rf"(?:{AWARD_PATTERN})(?:\s*\((?:{AWARD_PATTERN})\))?", result) else None)
    row = {
        "name": name, "region": region_of(region), "school": clean(school) or None,
        "grade": clean(grade) or None, "result": result or None,
        "award_level": award_level or AWARD_SHORT.get(result.replace(" ", "")), "score": number(clean(score)),
        "rank": int(clean(rank)) if re.fullmatch(r"[1-9]\d*", clean(rank)) else None,
        "province_award": clean(province_award) or None,
    }
    if participant_code:
        row.update(name=name or None, participant_code=participant_code)
    return row


MEDAL_LEVELS = {"g": 1, "s": 2, "b": 3, "gold": 1, "silver": 2, "bronze": 3}


def individual_archive_editions(document, archive, original_script):
    editions = {}
    expected_size = 4 if original_script else 5
    for row in document.select("table tr"):
        cells = row.find_all("td", recursive=False)
        link = cells[0].find("a", href=True) if cells else None
        if not link or not re.fullmatch(r"(?:19|20)\d{2}", link.get_text(strip=True)):
            continue
        year = int(link.get_text(strip=True))
        if len(cells) != (5 if original_script else 4):
            raise ValueError(f"unexpected columns in the {year} China delegation results")
        values = [cell.get_text(" ", strip=True) for cell in cells]
        name = values[2] if original_script and values[2] else values[1]
        rank, medal = values[-2:]
        edition = editions.setdefault(year, (urljoin(archive, link["href"]), []))
        if not name:
            raise ValueError(f"empty name in the {year} China delegation results")
        entry = record(name, region="中国", result=medal, rank=rank)
        level = MEDAL_LEVELS.get(medal.lower().removesuffix(" medal"))
        edition[1].append(entry | {"award_level": level})
    # The first Chinese IPhO delegation had three contestants.
    historical_sizes = {} if original_script else {1986: 3}
    if not editions or any(len(rows) != historical_sizes.get(year, expected_size)
                           for year, (_, rows) in editions.items()):
        raise ValueError("China delegation results table was missing or incomplete")
    return editions


@lru_cache(maxsize=8)
def international_editions(data, archive):
    """Group a China delegation results table by competition year."""
    imo = "imo-official.org" in archive
    document = BeautifulSoup(data, "html.parser")
    if "icho-official.org" in archive or "ipho-unofficial.org" in archive:
        return individual_archive_editions(document, archive, original_script="icho-official.org" in archive)
    table = document.select_one("table.data-table" if imo else "table")
    editions = {}
    year, remaining = None, 0
    for row in table.select("tr") if table else ():
        cells = row.find_all("td", recursive=False)
        if len(cells) < 7:
            continue
        values = [cell.get_text(" ", strip=True) for cell in cells]
        starts_year = bool(re.fullmatch(r"(?:19|20)\d{2}", values[0]))
        if starts_year:
            if remaining:
                raise ValueError("international results ended a year group early")
            year, remaining = int(values[0]), int(cells[0].get("rowspan", 1))
        if not remaining or (imo and not starts_year):
            continue
        name = values[int(starts_year)]
        if imo:
            rank, result, score = values[2], values[4], values[5]
            url = urljoin(archive, cells[0].find("a", href=True)["href"])
        else:
            rank, result, score = values[-3].split("/", 1)[0], values[-1], values[-5]
            url = f"https://stats.ioinformatics.org/delegations/CHN/{year}"
        result = result if result not in {"-", "–", "—", "·"} else ""
        edition = editions.setdefault(year, (url, []))
        entry = record(name, region="中国", result=result, score=score, rank=rank)
        if not entry["name"]:
            raise ValueError(f"official international results contained an empty name for {year}")
        edition[1].append(entry | {"award_level": MEDAL_LEVELS.get(result.lower())})
        remaining -= 1
    if not editions or remaining:
        raise ValueError("official international results table was missing or incomplete")
    return editions


def table_records(rows, label, default_region, roster):
    columns = {}
    result = result_hint(label)
    region = default_region or region_hint(label)
    code_prefix = ({"湖南": "HN", "黑龙江": "HL"}.get(region)
                   if "CSP" in label and re.search(r"BC(?:DE|类)晋级名单", label) else None)
    online_scores = "NOI Online" in label
    for row in rows:
        row = [clean(value) for value in row]
        values = [value for value in row if value]
        if not values:
            continue
        if len(values) == 1:
            result = result_hint(values[0]) or result
            region = region_hint(values[0]) or region
            continue
        if code_prefix and row == ["准考证号", "晋级类别"]:
            columns = {"participant_code": 0, "result": 1}
            continue
        if code_prefix and row == ["准考证号", "分数", "类别", "备注"]:
            columns = {"participant_code": 0, "score": 1, "result": 2}
            continue
        keys = [key(value) for value in row]
        code_header = "准考证号" if "准考证号" in keys else "编号"
        if online_scores and code_header in keys and "总分" in keys:
            columns = {"participant_code": keys.index(code_header), "score": keys.index("总分")}
            continue
        fields = {HEADER_KEYS[value]: index for index, value in enumerate(keys) if value in HEADER_KEYS}
        if "name" in fields and len(fields) > 1:
            if "NOIP" in label and "学籍学校" in keys and "类别仅填写ABCD" in keys:
                fields["result"] = keys.index("类别仅填写ABCD")
            columns = fields
            continue
        if not columns or len(row) <= max(columns.values()):
            continue
        item = {field: row[index] for field, index in columns.items()}
        if code := item.get("participant_code"):
            if (online_scores and re.fullmatch(r"[A-Z]{2,3}-\d{5}", code)
                    and item.get("score") and number(item["score"]) is not None):
                yield record(None, region=region, **item)
            elif code_prefix and re.fullmatch(rf"{code_prefix}-[JS]\d{{5}}", code) and re.fullmatch(
                    r"[BCDE]\d*", item["result"]):
                yield record(None, region=region, **item)
            continue
        name = item.get("name")
        if not name or key(name) in HEADER_KEYS or not re.search(r"[^\W\d_]", name) or len(name) > 40:
            continue
        item["result"] = item.get("result") or result
        item["region"] = item.get("region") or region
        if (item["result"] or item.get("province_award") or item.get("score")
                or item.get("rank") or (roster and len(values) >= 2)):
            yield record(**item)


def html_records(document, label, region, roster):
    for table in document.find_all("table"):
        rows = (
            [cell.get_text(" ", strip=True) for cell in row.find_all(["td", "th"], recursive=False)]
            for row in table.find_all("tr") if row.find_parent("table") is table
        )
        yield from table_records(rows, label, region, roster)
    if "单项奖" in label:
        for paragraph in document.select("p"):
            match = re.fullmatch(r"([^：:]{2,18}奖)[：:]\s*(.+?)(?:[（(]并列[）)])?", paragraph.get_text(strip=True))
            if match:
                for name in re.split(r"[、，,]", match[2]):
                    if re.fullmatch(r"[\u3400-\u9fff·]{2,12}", name):
                        yield record(name, result=match[1])


def historical_html_records(document, label):
    if "CTSC2012获奖名单" in label:
        paragraph = document.select_one(".detail-con .news-cont p")
        text = paragraph.get_text(strip=True) if paragraph else ""
        if not text.startswith(CTSC_2012_HEADER):
            raise ValueError("CTSC 2012 source header is missing")
        text = text.removeprefix(CTSC_2012_HEADER)
        # This row has an empty grade cell in the flattened source.
        ungraded = "湖南谭纬115银长郡中学"
        left, separator, right = text.partition(ungraded)
        if not separator:
            raise ValueError("CTSC 2012 ungraded row boundary is missing")
        before, after = list(CTSC_2012_ROW.finditer(left)), list(CTSC_2012_ROW.finditer(right))
        if any("".join(match[0] for match in matches) != segment
               for matches, segment in [(before, left), (after, right)]):
            raise ValueError("CTSC 2012 flattened source has unmatched text")
        for match in before:
            yield record(**(match.groupdict() | {"result": match["result"] + "牌"}))
        yield record("谭纬", region="湖南", score=115, result="银牌", school="长郡中学")
        for match in after:
            yield record(**(match.groupdict() | {"result": match["result"] + "牌"}))
    elif "2012年第29届全国中学生物理竞赛决赛获奖名单（文字转载）" in label:
        for paragraph in document.select("._processJaxNotation p"):
            if match := CPHO_2012_REPRINT_ROW.fullmatch(paragraph.get_text(" ", strip=True)):
                yield record(**match.groupdict())


def spreadsheet_records(data, label, region, roster):
    if data.startswith(b"PK"):
        workbook = load_workbook(io.BytesIO(data), read_only=True, data_only=True, keep_links=False)
        try:
            for sheet in workbook.worksheets:
                yield from table_records(sheet.values, sheet.title + " " + label, region, roster)
        finally:
            workbook.close()
    else:
        workbook = xlrd.open_workbook(file_contents=data, on_demand=True)
        try:
            for sheet in workbook.sheets():
                yield from table_records((sheet.row_values(row) for row in range(sheet.nrows)),
                                         sheet.name + " " + label, region, roster)
        finally:
            workbook.release_resources()


CHEM_CERTIFICATE_PREFIX = r"^(?:(?P<certificate>[A-Za-z]+[\d-][\w-]*)\s+)?"
CHEM_PERSON_REGION = r"\s+[男女]\s+(?P<region>\S+)\s+"
CHEM_YEAR = r"20\d{2}(?:年度?)?\s*$"
CHEM_AWARD = r"[一二三]\s*等(?:\s*奖)?"


def chemistry_patterns(name, year_spacing, award):
    prefix = CHEM_CERTIFICATE_PREFIX + rf"(?P<name>{name})" + CHEM_PERSON_REGION
    year = year_spacing + CHEM_YEAR
    return (
        re.compile(r"\s[男女]\s.*" + year),
        re.compile(prefix + rf"(?P<school>.*?)\s*(?P<result>{award})" + year),
        re.compile(prefix + r"(?P<school>.+?)" + year),
    )


CHEM_STANDARD_PATTERNS = chemistry_patterns(r"(?:[^\W\d_]|[· ,'.-]){2,40}?", r"\s+", CHEM_AWARD)
CHEM_RELAXED_PATTERNS = chemistry_patterns(r"(?:[^\W_]|[· ,'.?‘’()-]){2,40}?", r"\s*", CHEM_AWARD + "|优胜奖")
CHEM_CERTIFICATE_LINE = re.compile(r"^\s*[A-Za-z-]+\d{4,}\b")
CHEM_CERTIFICATE_AWARDS = {"C": "一等奖", "CE": "二等奖", "CS": "三等奖"}
CHEM_2015_REGION = re.compile(r"^\s*(?P<region>[^\s:]+)\s*:\s*第\s*29\s*届中国化学奥林匹克\(初赛\)")
CHEM_2015_ROW = re.compile(
    r"^(?P<certificate>C[RS]\d{7}) +(?P<name>[\u3400-\u9fff·• ?()0-9]{2,30}?) {2,}"
    r"(?:[男女] +)?(?P<school>\S.*?)(?: {2,}(?P<grade>[初高][一二三123]))?$"
)
PHYSICS_AWARD_COUNT = re.compile(r"([一二三]等奖)\s*\((\d+)\s*人\)")
PHYSICS_TWO_COLUMN_ROW = re.compile(
    r"(?:^| {5,})(?P<serial>\d{1,4}) +(?P<school>[^\s\d]+) "
    r"+(?P<name>[\u3400-\u9fff· ]+?)(?= {5,}\d{1,4} +\S| *$)"
)
MATH_PRELIM_ROW = re.compile(
    r"^\d+\s+(?P<name>[\u3400-\u9fff· ]{2,30}?)\s+[男女]\s+(?P<school>.+?)\s+"
    r"(?P<grade>[初高][一二三四1-4]|[七八九十]年级)(?:\s|$)"
)
MATH_GRADE = r"[初高][一二三四1-4]|[七八九十]年级"
MATH_NAME = r"[\u3400-\u9fff· ]{2,22}?"
MATH_MEDAL_ROWS = (
    re.compile(rf"^(?P<serial>\d+)\s+(?P<region>\S+)\s+(?P<name>{MATH_NAME})\s+[男女]\s+"
               rf"(?P<school>.+?)\s+(?P<grade>{MATH_GRADE})$"),
    re.compile(rf"^(?P<serial>\d+)\s+(?P<region>\S+)\s+(?P<school>.+?)\s+[男女]\s+"
               rf"(?P<grade>{MATH_GRADE})\s+(?P<name>{MATH_NAME})$"),
)


def math_medal_lines(lines):
    rows = []
    section = None
    serial = 0
    first_in_section = False
    for line in lines:
        line = line.strip()
        if re.fullmatch(r"[一二三]等奖\s*\([金银铜]牌\)", line):
            section, first_in_section = line, True
        if not section or not re.match(r"^\d+(?=\s)", line):
            continue
        match = next((match for layout in MATH_MEDAL_ROWS if (match := layout.fullmatch(line))), None)
        allowed = {1, serial + 1} if first_in_section else {serial + 1}
        if not match or int(match["serial"]) not in allowed:
            return []
        entry = match.groupdict()
        serial = int(entry.pop("serial"))
        rows.append(record(**entry, result=section))
        first_in_section = False
    return rows if {row["award_level"] for row in rows} == {1, 2, 3} else []


EARLY_CMO_SECTION = re.compile(
    r"(?:第\s*29\s*届中国数学奥林匹克)?([一二三]等奖|鼓励奖)\s*\((\d+)\s*[人名]\)"
)
EARLY_CMO_ROW = re.compile(
    rf"(?:(?P<rank>\d+)\s+)?(?P<region>{'|'.join(REGIONS)})\s+"
    rf"(?P<name>{MATH_NAME})\s+(?:[男女]\s+)?(?P<school>\S.*)"
)
CMO_GUEST_ROW = re.compile(r"(一等奖|二等奖|三等奖|鼓励奖)\s+(\S+)(?:\s+(.*))?")
LEAGUE_2018_HEADING = re.compile(rf"2018\s*年度全国高中数学联赛({'|'.join(REGIONS)}).*一等奖")
LEAGUE_2018_GRADE = rf"(?P<grade>{MATH_GRADE}|少\s*21|早九)"
LEAGUE_2018_ROW = re.compile(
    rf"(?P<serial>\d+)\s+(?P<name>{MATH_NAME})\s+(?P<certificate>M\d{{6}})\s+"
    rf"(?:[男女]\s+)?(?:{LEAGUE_2018_GRADE}\s+)?(?P<school>\S.*)"
)
LEAGUE_2018_WRAPPED_ROW = re.compile(
    rf"(?P<serial>\d+)\s+(?P<name>{MATH_NAME})\s+[男女]\s+{LEAGUE_2018_GRADE}\s+(?P<school>\S.*)"
)


def early_cmo_awards(lines):
    awards = {}
    rows = []
    section = region = None
    for raw_line in lines:
        line = raw_line.strip()
        if heading := EARLY_CMO_SECTION.fullmatch(line):
            section, count = heading.groups()
            awards[section] = int(count)
        elif guest := re.fullmatch(r"(香港|澳门|俄罗斯|新加坡)队获奖名单", line):
            region, section = guest[1], None
        elif section and (row := EARLY_CMO_ROW.fullmatch(line)):
            rows.append(record(**row.groupdict(), result=section))
        elif region and (row := CMO_GUEST_ROW.fullmatch(line)):
            award, name, school = row.groups()
            rows.append(record(name, region=region, school=school, result=award))
    domestic = Counter(row["result"] for row in rows if row["region"] not in {"香港", "澳门", "俄罗斯", "新加坡"})
    if len(awards) < 3 or domestic != awards:
        raise ValueError(f"CMO award counts did not match the headings: {dict(domestic)} vs {awards}")
    return rows


def math_league_2018_awards(lines):
    rows, certificates = [], set()
    counts = Counter()
    region = None
    for index, raw_line in enumerate(lines):
        line = raw_line.strip()
        if heading := LEAGUE_2018_HEADING.match(line):
            region = heading[1]
            continue
        if not re.match(r"^\d+\s+[^\d\s]", line):
            continue
        row = LEAGUE_2018_ROW.fullmatch(line)
        certificate = row["certificate"] if row else None
        if region == "宁夏" and row is None:
            # The certificate is typeset across the lines above and below the student row.
            row = LEAGUE_2018_WRAPPED_ROW.fullmatch(line)
            if 0 < index < len(lines) - 1 and lines[index - 1].strip() == "M":
                certificate = "M" + lines[index + 1].strip()
        if not region or not row or not re.fullmatch(r"M\d{6}", certificate or ""):
            raise ValueError("could not read a row of the 2018 mathematics league list")
        counts[region] += 1
        if (int(row["serial"]) != counts[region] or not certificate.endswith(f"{counts[region]:02d}")
                or certificate in certificates):
            raise ValueError("inconsistent sequence or certificate in the 2018 mathematics league list")
        certificates.add(certificate)
        rows.append(record(row["name"], region=region, school=row["school"], grade=row["grade"], result="一等奖"))
    if len(counts) != 31:
        raise ValueError(f"expected 31 provincial lists, parsed {len(counts)}")
    return rows


def chemistry_lines(lines, label, *, relaxed=False):
    candidate, explicit_award, single_award = CHEM_RELAXED_PATTERNS if relaxed else CHEM_STANDARD_PATTERNS
    candidate_indices = [index for index, line in enumerate(lines)
                         if candidate.search(line)]
    if sum(bool(CHEM_CERTIFICATE_LINE.match(line)) for line in lines) > len(candidate_indices):
        return []
    hint = result_hint(label)
    rows = []
    for index in candidate_indices:
        line = lines[index].strip()
        if relaxed:
            line = re.sub(r"(\s[男女]\s+宁夏回族自治区)(?=\S)", r"\1 ", line)
        match = explicit_award.match(line) or single_award.match(line)
        if not match:
            return []
        row = match.groupdict()
        certificate = re.fullmatch(r"(C|CE|CS)\d{5,}", row.pop("certificate") or "")
        inferred = CHEM_CERTIFICATE_AWARDS[certificate[1]] if certificate else None
        result = row.get("result") or hint or inferred
        if not result:
            return []
        row["result"] = result.replace(" ", "")
        school = clean(row["school"]) if relaxed else row["school"]
        if not school and 0 < index < len(lines) - 1:
            neighbors = (lines[index - 1], lines[index + 1])
            if all(re.match(r" {15,}\S", neighbor) for neighbor in neighbors):
                row["school"] = "".join(neighbor.strip() for neighbor in neighbors)
        if clean(row["name"]):
            rows.append(record(**row))
    return rows


def chemistry_2015_certificate_lines(lines):
    region = next((region_of(match["region"]) for line in lines[:6] if (match := CHEM_2015_REGION.match(line))), None)
    if region not in REGIONS:
        return []
    awards = {"CR": "二等奖", "CS": "三等奖"}
    rows = []
    certificates = set()
    for line in lines:
        if not CHEM_CERTIFICATE_LINE.match(line):
            continue
        row = CHEM_2015_ROW.fullmatch(line.strip())
        if not row or row["certificate"] in certificates:
            return []
        certificate = row["certificate"]
        certificates.add(certificate)
        rows.append(record(row["name"], region=region, school=row["school"], grade=row["grade"],
                           result=awards[certificate[:2]]))
    return rows


def physics_two_column_lines(lines, region):
    if region != "浙江":
        return []
    counts = [(award, int(count)) for line in lines for award, count in PHYSICS_AWARD_COUNT.findall(line)]
    if [award for award, _ in counts] != ["一等奖", "二等奖", "三等奖"]:
        return []
    matches = [match for line in lines for match in PHYSICS_TWO_COLUMN_ROW.finditer(line)]
    matches.sort(key=lambda match: int(match["serial"]))
    awards = [award for award, count in counts for _ in range(count)]
    if [int(match["serial"]) for match in matches] != list(range(1, len(awards) + 1)):
        return []
    return [record(match["name"], region=region, school=match["school"], result=award)
            for match, award in zip(matches, awards)]


BIOLOGY_ZHEJIANG_TWO_COLUMN_FILES = (
    "634747458358616250.pdf", "635062872796716250.pdf", "635374843815124453.pdf",
)
BIOLOGY_ZHEJIANG_TWO_COLUMN_ROW = re.compile(
    r"(?:^| {2,})(?:并列\s*)?(?P<rank>\d{1,3})\s+(?P<name>[\u3400-\u9fff·]{2,12})\s+"
    r"(?P<school>\S.*?)(?= {2,}(?:并列\s*)?\d{1,3}\s+\S|$)"
)


def biology_zhejiang_two_column_awards(lines):
    rows, expected = [], {}
    result = None
    for raw_line in lines:
        line = raw_line.strip()
        if heading := re.fullmatch(r"([一二三]等奖)名单\s*\((\d+)\s*人\)", line):
            result = heading[1]
            expected[result] = int(heading[2])
        elif result and line.startswith("二、"):
            break
        elif result:
            for row in BIOLOGY_ZHEJIANG_TWO_COLUMN_ROW.finditer(line):
                rows.append(record(**row.groupdict(), region="浙江", result=result))
    if len(expected) != 3 or Counter(row["result"] for row in rows) != expected:
        raise ValueError("Zhejiang biology award counts did not match the headings")
    return sorted(rows, key=lambda row: row["rank"])


def split_biology_awards(tables, region):
    """Read exported spreadsheets whose left and right columns print on separate pages."""
    if not region or len(tables) < 2 or len(tables) % 2:
        return []
    midpoint = len(tables) // 2
    left, right = tables[:midpoint], tables[midpoint:]
    if any(len(a) != len(b) for a, b in zip(left, right)):
        return []
    identity = {key(value): i for i, value in enumerate(left[0][0])}
    awards = {key(value): i for i, value in enumerate(right[0][0])}
    identity_fields = {"序号", "学生姓名", "中学全称"}
    award_fields = {"总T值成绩", "获奖等级", "证书编号"}
    if not identity_fields <= identity.keys():
        return []
    if not award_fields <= awards.keys():
        return []
    grade_in_identity = "所在年级" in identity
    grade_column = (identity if grade_in_identity else awards).get("所在年级")
    if grade_column is not None:
        (identity_fields if grade_in_identity else award_fields).add("所在年级")
    identity_width = max(identity[field] for field in identity_fields) + 1
    award_width = max(awards[field] for field in award_fields) + 1
    rows = []
    for left_page, right_page in zip(left, right):
        for person, award in zip(left_page, right_page):
            if len(person) < identity_width or len(award) < award_width:
                return []
            if person[identity["序号"]] == "序号":
                continue
            serial, certificate = person[identity["序号"]], award[awards["证书编号"]]
            result = award[awards["获奖等级"]]
            name = person[identity["学生姓名"]]
            # The published certificate suffix independently identifies the matching row.
            if not name or serial != str(len(rows) + 1) or not certificate.endswith(f"{int(serial):03d}") or result not in AWARDS:
                return []
            grade_source = person if grade_in_identity else award
            rows.append(record(name, region=region, school=person[identity["中学全称"]],
                               grade=grade_source[grade_column] if grade_column is not None else None,
                               result=result, score=award[awards["总T值成绩"]]))
    return rows


def pdf_records(data, label, region, roster, subject):
    result = subprocess.run(["pdftotext", "-layout", "-enc", "UTF-8", "-", "-"], input=data,
                            capture_output=True, check=True, timeout=45)
    lines = unicodedata.normalize("NFKC", result.stdout.decode("utf-8")).splitlines()
    if not any(line.strip() for line in lines):
        with pdfplumber.open(io.BytesIO(data)) as pdf:
            fallback = []
            has_images = False
            for page in pdf.pages:
                fallback.append(page.extract_text(layout=True) or "")
                has_images |= bool(page.images)
                page.close()
        lines = unicodedata.normalize("NFKC", "\n".join(fallback)).splitlines()
        if not any(line.strip() for line in lines):
            if not fallback:
                # Poppler recognizes scanned PDFs whose pages pdfplumber cannot enumerate.
                images = subprocess.run(["pdfimages", "-list", "-"], input=data,
                                        capture_output=True, check=True, timeout=45)
                has_images = any(re.match(rb"\s*\d+\s+\d+\s+image\s", line)
                                 for line in images.stdout.splitlines())
            if has_images:
                raise PDFNeedsOCR("PDF 含页面图像，pdftotext 和 pdfplumber 均未提取到文字")
            return
    if subject == "chemistry":
        if "第31届中国化学奥林匹克" in label and any(
                re.search(r"第\s*29\s*届中国化学奥林匹克", line) for line in lines[:10]):
            raise ValueError("第31届公告中的此附件实际为第29届名单")
        rows = (chemistry_lines(lines, label) or chemistry_lines(lines, label, relaxed=True)
                or chemistry_2015_certificate_lines(lines))
        if rows:
            yield from rows
            return
    if subject == "physics" and (rows := physics_two_column_lines(lines, region)):
        yield from rows
        return
    if subject == "math" and re.search(r"第\s*(?:29|30|31)\s*届中国数学奥林匹克.{0,8}获奖名单", label):
        yield from early_cmo_awards(lines)
        return
    if subject == "math" and "023076.pdf" in label:
        yield from math_league_2018_awards(lines)
        return
    if subject == "biology" and any(filename in label for filename in BIOLOGY_ZHEJIANG_TWO_COLUMN_FILES):
        yield from biology_zhejiang_two_column_awards(lines)
        return
    if subject == "math" and (rows := math_medal_lines(lines)):
        yield from rows
        return
    with pdfplumber.open(io.BytesIO(data)) as pdf:
        tables = []
        for page in pdf.pages:
            for table in page.extract_tables():
                if table:
                    tables.append([[clean(cell.replace("\n", "") if cell else "") for cell in row] for row in table])
            page.close()
    rows = [row for table in tables for row in table]
    if records := list(table_records(rows, label, region, roster)):
        if subject == "biology" and "634765020539833643.pdf" in label:
            counts = [
                (heading[1], int(heading[2])) for line in lines
                if (heading := re.fullmatch(r"\s*\d、([一二三]等奖)\s*\((\d+)\s*人\)\s*", line))
            ]
            awards = [award for award, count in counts for _ in range(count)]
            if len(awards) != len(records) or [row["rank"] for row in records] != list(range(1, len(awards) + 1)):
                raise ValueError("Yunnan biology results did not match the published ranks and award counts")
            yield from (row | {"result": award, "award_level": AWARDS[award]}
                        for row, award in zip(records, awards))
            return
        if subject == "biology" and region == "宁夏" and "P020250623506643553208.pdf" in label:
            # The final name has readable text, but the table grid omits its cell.
            for line in lines:
                missing = re.fullmatch(
                    r"\s*542\s+\d+\s+(?P<name>\S+)\s+[男女]\s+(?P<school>.+?)\s+"
                    r"(?P<grade>\S+)\s+(?P<score>\d+\.\d+)\s+(?P<result>三等奖)\s+B2029542\s*",
                    line,
                )
                if missing and not any(row["name"] == missing["name"] and row["score"] == float(missing["score"])
                                       for row in records):
                    records.append(record(**missing.groupdict(), region=region))
                    break
        yield from records
        return
    if subject == "biology" and "联赛" in label and (records := split_biology_awards(tables, region)):
        yield from records
        return

    if subject == "math" and region:
        records = [record(**match.groupdict(), region=region, result=result_hint(label))
                   for line in lines if (match := MATH_PRELIM_ROW.match(line.strip()))]
    yield from records or table_records((re.split(r" {2,}|\t+", line.strip()) for line in lines), label, region, roster)


def archive_members(data, rar):
    if not rar:
        with ZipFile(io.BytesIO(data)) as archive:
            for file in archive.infolist():
                filename = file.filename
                if not file.flag_bits & 0x800:
                    # Some published ZIPs contain UTF-8 names without the ZIP UTF-8 flag.
                    try:
                        filename = filename.encode("cp437").decode("utf-8")
                    except UnicodeError:
                        pass
                path = Path(filename)
                if path.parts[:1] == ("__MACOSX",):
                    continue
                if path.suffix.lower() in FORMATS and file.file_size <= MAX_BYTES:
                    yield filename, archive.read(file)
        return
    with TemporaryDirectory() as folder:
        path = Path(folder) / "public.rar"
        path.write_bytes(data)
        names = subprocess.run(["bsdtar", "-tf", str(path)], check=True, capture_output=True,
                               text=True, timeout=30).stdout.splitlines()
        for name in names:
            if Path(name).suffix.lower() in FORMATS:
                buffer = subprocess.run(["bsdtar", "-xOf", str(path), "--", name], capture_output=True,
                                        check=True, timeout=30).stdout
                if len(buffer) <= MAX_BYTES:
                    yield name, buffer


def parse_document(data, suffix, label, region, roster, subject):
    _, method = document_format(data, suffix)
    if method == "pdf_text":
        yield from pdf_records(data, label, region, roster, subject)
    elif method == "spreadsheet":
        yield from spreadsheet_records(data, label, region, roster)
    elif method == "csv_table":
        try:
            decoded = data.decode("utf-8-sig")
        except UnicodeDecodeError:
            decoded = data.decode("gb18030")
        yield from table_records(csv.reader(io.StringIO(decoded)), label, region, roster)
    elif method == "html_table":
        # Some Excel exports declare GB2312 while using characters only present in GBK or GB18030.
        if re.search(rb"charset\s*=\s*['\"]?(?:gb2312|gbk|gb18030)\b", data[:4096], re.I):
            try:
                data = data.decode("gb18030")
            except UnicodeDecodeError:
                pass
        document = BeautifulSoup(data, "html.parser")
        yield from historical_html_records(document, label)
        yield from html_records(document, label, region, roster)
