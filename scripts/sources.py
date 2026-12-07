"""Find public result notices in the five organizers' catalogs."""

import json
import re
from dataclasses import dataclass
from urllib.parse import urlencode, urljoin, urlsplit

from bs4 import BeautifulSoup

from parsers import international_editions

MATH = "https://www.cms.org.cn"
PHYSICS = "https://cpho.pku.edu.cn"
CHEMISTRY = "https://www.chemsoc.org.cn"
BIOLOGY = "https://www.czs.org.cn"
INFORMATICS = "https://noi.ccf.org.cn"
NOI_HOSTS = {"noi.ccf.org.cn", "www.noi.cn"}
INTERNATIONAL_ARCHIVES = {
    "math": (
        "https://www.imo-official.org/results/individual/country/CHN/",
        "国际数学奥林匹克（IMO）", "International Mathematical Olympiad",
    ),
    "physics": (
        "https://ipho-unofficial.org/countries/CHN/individual",
        "国际物理奥林匹克（IPhO）", "IPhO Unofficial",
    ),
    "chemistry": (
        "https://www.icho-official.org/results/country_info.php?country=China%2C%20People%27s%20Republic%20of",
        "国际化学奥林匹克（IChO）", "IChO Results",
    ),
    "informatics": (
        "https://stats.ioinformatics.org/results/CHN",
        "国际信息学奥林匹克（IOI）", "International Olympiad in Informatics",
    ),
}
CAST_CATALOG = "https://www.cyscc.org/#/gs/competition"
CAST_API = "https://www.cyscc.org/portal/api/gs/"
CAST_PUBLISHER = "中国科协青少年科技中心"

PUBLISHERS = {
    "math": "中国数学会", "physics": "中国物理学会", "chemistry": "中国化学会",
    "biology": "全国中学生生物学竞赛委员会", "informatics": "中国计算机学会",
}
NOTICE = re.compile(
    r"(?:获奖|获[一二三]等奖|[一二三]等奖|金牌|银牌|铜牌|评级|参赛|选手|队员|成员|集训队|代表队|晋级|入选|入围|选拔|营员)"
    r".{0,24}(?:名单|信息汇总表|公示表|公示)|成绩单|成绩(?:及|表|公布|公示|名单|排名)|"
    r"名单.{0,10}(?:公示|公布|更正)"
)
IRRELEVANT = re.compile(r"获奖证书|光荣榜征集|竞赛委员名单|工作人员|获奖分数线|评奖规则|命题专家|拟任|片段教学|教练员")
DATE = re.compile(r"(20\d{2}|19\d{2})[-./年](\d{1,2})[-./月](\d{1,2})")
YEAR = re.compile(r"(?<!\d)(?:20\d{2}|19\d{2})(?!\d)")


@dataclass(frozen=True)
class Notice:
    subject: str
    title: str
    url: str
    catalog_url: str
    year: int | None
    published_at: str | None
    region: str | None = None
    publisher: str | None = None
    body_selector: str | None = None
    attachments: tuple[tuple[str, str], ...] = ()


def extract_date(value):
    match = DATE.search(value)
    if match:
        return f"{match[1]}-{int(match[2]):02d}-{int(match[3]):02d}"
    return None


def make_notice(subject, title, url, catalog, date=None, year=None, region=None, publisher=None,
                body_selector=None, attachments=()):
    title = " ".join(title.split()).lstrip("·• ")
    published = extract_date(date or "")
    match = YEAR.search(title)
    if match:
        year = int(match[0])
    elif subject == "chemistry" and re.search(r"中国化学奥林匹克|全国高中学生化学竞赛", title):
        if edition := competition_edition(title):
            year = 1986 + edition
    elif subject == "biology" and "全国中学生生物学竞赛" in title:
        if edition := competition_edition(title):
            year = 1991 + edition
    return Notice(subject, title, url, catalog, year, published, region, publisher, body_selector,
                  tuple((attachment["url"], attachment["label"]) for attachment in attachments))


def candidates(doc, subject, catalog, selector, year=None, region=None, publisher=None, body_selector=None):
    for link in doc.select(selector):
        title = " ".join((link.get("title") or link.get_text(" ", strip=True)).split())
        title = re.sub(r"\s+20\d{2}[./-]\d{1,2}[./-]\d{1,2}.*$", "", title)
        if NOTICE.search(title) and not IRRELEVANT.search(title):
            date = extract_date(link.parent.get_text(" ", strip=True)) or extract_date(link["href"])
            if not date and link.parent.parent:
                date = extract_date(link.parent.parent.get_text(" ", strip=True))
            yield make_notice(subject, title, urljoin(catalog, link["href"]), catalog, date, year, region,
                              publisher, body_selector)


def soup(fetch, url):
    return BeautifulSoup(fetch(url), "html.parser")


def math_notices(fetch, years, pages):
    categories = {
        30: "NationalHighSchoolMathematicsLeague", 31: "NationalMiddleSchoolMathematicsWinterCamp",
        32: "InternationalMathematicalOlympiadChineseTeam", 33: "ChineseWomenMathematicalOlympiad",
    }
    for category, path in categories.items():
        catalog = f"{MATH}/competition/{path}.html"
        page = 1
        while pages is None or page <= pages:
            params = urlencode({"cid": category, "page": page, "pageSize": 8})
            data = json.loads(fetch(f"{MATH}/article/getlist.html?{params}"))["data"]
            for entry in data["list"]:
                title = entry["title"]
                if NOTICE.search(title) and not IRRELEVANT.search(title):
                    yield make_notice("math", title, urljoin(MATH, entry["link"]), catalog, entry["date"])
            if page >= data["pageCount"]:
                break
            page += 1


def physics_notices(fetch, years, pages):
    doc = soup(fetch, PHYSICS + "/")
    indexes = sorted({link["href"] for link in doc.select('a[href*="hjmd/a"]')})
    for href in indexes:
        match = YEAR.search(href)
        if not match:
            continue
        year = int(match[0])
        if years and year not in years:
            continue
        catalog = urljoin(PHYSICS + "/", href)
        for url, page in paginated(fetch, catalog, 'a[href*="/info/"]', pages):
            yield from candidates(page, "physics", url, 'a[href*="/info/"]', year)


def regional_notices(fetch, years, pages, config):
    root, subject = config["url"], config["subject"]
    indexes = {None: root}
    if "year_selector" in config:
        indexes.clear()
        for link in soup(fetch, root).select(config["year_selector"]):
            match = re.fullmatch(r"(20\d{2})年获奖名单", link.get_text(strip=True))
            if match:
                indexes[int(match[1])] = urljoin(root, link["href"])
    selector = config["notice_selector"]
    for year, catalog in sorted(indexes.items()):
        if year and years and year not in years:
            continue
        for url, page in paginated(fetch, catalog, selector, pages):
            for notice in candidates(page, subject, url, selector, year, config.get("region"),
                                     config["publisher"], config.get("body_selector")):
                if re.search(config["title_pattern"], notice.title):
                    yield notice


def cast_notices(fetch):
    subjects = {"数学": "math", "物理": "physics", "化学": "chemistry", "生物学": "biology", "信息学": "informatics"}
    response = json.loads(fetch(CAST_API + "findCompetition?MOLAWARE=1&courseId="))
    if not response.get("success"):
        raise ValueError("public award platform did not return its competition catalog")
    for competition in response["data"]:
        subject = subjects.get(competition["courseName"])
        if not subject:
            continue
        for prize in competition["prizeList"]:
            params = urlencode({"MOLAWARE": 1, "competitionId": competition["id"], "prizeId": prize["id"],
                                "page": 1, "size": 20})
            title = f"{competition['name']}（{competition['courseName']}）"
            if prize["name"] not in title:
                title += f" · {prize['name']}"
            yield make_notice(subject, title, f"{CAST_API}findUser?{params}", CAST_CATALOG,
                              year=int(competition["year"]), publisher=CAST_PUBLISHER)


def chemistry_notices(fetch, years, pages):
    root = CHEMISTRY + "/notice/"
    catalog = f"{root}?page=1"
    seen = set()
    while catalog not in seen and (pages is None or len(seen) < pages):
        seen.add(catalog)
        doc = soup(fetch, catalog)
        notices = list(candidates(doc, "chemistry", catalog, 'a[href*="/notice/a"]'))
        for entry in notices:
            if re.search(r"奥林匹克|高中学生化学竞赛|中学生化学竞赛", entry.title):
                year = entry.year or (int(entry.published_at[:4]) if entry.published_at else None)
                yield make_notice("chemistry", entry.title, entry.url, catalog, entry.published_at, year)
        next_link = doc.select_one('a.next[href^="?page="]:not(.disabled)')
        if not next_link:
            break
        catalog = urljoin(catalog, next_link["href"])


def biology_notices(fetch, years, pages):
    for channel in ("swls", "swjs", "dlyxbs", "gjas", "wgljswascj", "tz"):
        catalog = f"{BIOLOGY}/swjs/{channel}/index.html"
        doc = soup(fetch, catalog)
        script = doc.select_one("script[querydata][url]")
        if not script:
            yield from candidates(doc, "biology", catalog, 'a[href*="/art/"]')
            continue
        params = json.loads(script["querydata"].replace("'", '"'))
        endpoint = urljoin(catalog, script["url"])
        page = 1
        seen = set()
        while pages is None or page <= pages:
            query = params | {"paramJson": json.dumps({"pageNo": page, "pageSize": 15}, separators=(",", ":"))}
            html = json.loads(fetch(f"{endpoint}?{urlencode(query)}"))["data"]["html"]
            fragment = BeautifulSoup(html, "html.parser")
            links = {link["href"] for link in fragment.select('a[href*="/art/"]')}
            if not links - seen:
                break
            seen.update(links)
            yield from candidates(fragment, "biology", catalog, 'a[href*="/art/"]')
            if len(links) < 15:
                break
            page += 1


def informatics_notices(fetch, years, pages):
    root = INFORMATICS + "/hjmd/mdgs/"
    doc = soup(fetch, root)
    archives = {
        int(match[1]): urljoin(root, link["href"])
        for link in doc.select("a[href]")
        if (match := re.fullmatch(r"/hjmd/mdgs/(\d{4})/", link["href"]))
    }
    # The site also lists 2015 and earlier announcements on the central paginated index.
    for catalog, page in paginated(fetch, root, 'a[href*="/hjmd/mdgs/"][href$=".shtml"]', pages):
        yield from candidates(page, "informatics", catalog, 'a[href*="/hjmd/mdgs/"][href$=".shtml"]')
    for year, catalog in sorted(archives.items(), reverse=True):
        if not years or year in years:
            for url, page in paginated(fetch, catalog, 'a[href$=".shtml"]', pages):
                yield from candidates(page, "informatics", url, 'a[href*="/hjmd/mdgs/"][href$=".shtml"]', year)


def informatics_provincial_notices(fetch, years, pages):
    provincial = INFORMATICS + "/gs/xw/"
    doc = soup(fetch, provincial)
    regions = {
        urljoin(provincial, link["href"]): link.get_text(strip=True)
        for link in doc.select('.noi-provincelist a[href]')
    }
    for catalog, region in sorted(regions.items()):
        for url, page in paginated(fetch, catalog, '.news-item a[href]', pages):
            links = page.select('.news-item a[href]')
            yield from candidates(page, "informatics", url, '.news-item a[href]', region=region)
            dates = [date for link in links if (date := extract_date(link["href"]))]
            if years and dates and all(int(date[:4]) < min(years) - 1 for date in dates):
                break


def international_notices(fetch, subject, years):
    archive, title, publisher = INTERNATIONAL_ARCHIVES[subject]
    for year, (url, _) in international_editions(fetch(archive), archive).items():
        if not years or year in years:
            yield make_notice(subject, f"{year}年{title}中国队个人成绩", url, archive, publisher=publisher)


def paginated(fetch, root, selector, pages):
    url = root
    seen = set()
    visited = 0
    while url and url not in seen and (pages is None or visited < pages):
        seen.add(url)
        visited += 1
        doc = soup(fetch, url)
        yield url, doc
        if not doc.select(selector):
            break
        next_link = next(
            (link["href"] for link in doc.select("a[href]")
             if link.get_text(strip=True).strip("›>» \xa0") in {"下一页", "下页"}
             or link.get_text(strip=True) in {"›", ">", "»"} or link.get("rel") == ["next"]),
            None,
        )
        url = urljoin(url, next_link) if next_link and not next_link.startswith("javascript:") else None


DISCOVER = {
    "math": math_notices, "physics": physics_notices, "chemistry": chemistry_notices,
    "biology": biology_notices, "informatics": informatics_notices,
}

SERIES = {
    "math": [
        (r"全国(?:部分省市)?中学数学竞赛|(?:北京|上海|成都)市(?:中学|中学生|高中)数学竞赛", "math-contest"),
        (r"东南地区数学", "csmo"), (r"西部数学", "cwmc"), (r"欧洲女子|EGMO", "egmo"),
        (r"国际数学奥林匹克|\bIMO\b", "imo"), (r"中国女子数学|CGMO", "cgmo"),
        (r"数学联赛|数学奥林匹克竞赛.{0,5}[预初]赛", "math-league"),
        (r"全国中学生数学|中国数学奥林匹克|\bCMO\b", "cmo"),
    ],
    "physics": [
        (r"国际分布式物理|IdPhO", "idpho"),
        (r"亚洲物理|APhO", "apho"), (r"国际物理|IPhO", "ipho"),
        (r"国际奥林匹克学科竞赛国家集训队", "ipho"), (r"学术创新竞赛|JSYPT", "jsypt"),
        (r"物理竞赛|物理奥林匹克|省级竞赛|全国竞赛", "cpho"),
    ],
    "chemistry": [(r"门捷列夫|IMChO", "imcho"), (r"国际化学|IChO", "icho"), (r"化学奥林匹克|化学竞赛", "ccho")],
    "biology": [
        (r"国际生物|IBO", "ibo"), (r"生物学联赛", "chsbo"),
        (r"生物学竞赛|生物学奥林匹克|CNBO", "cnbo"),
    ],
    "informatics": [
        (r"CSP|非专业级", "csp-j-s"), (r"NOIP|信息学奥林匹克联赛", "noip"), (r"APIO|亚太", "apio"),
        (r"IOI|国际信息学", "ioi"), (r"CTS|国家队选拔", "cts"),
        (r"女生", "noi-girls"), (r"冬令营", "noi-winter-camp"),
        (r"NOI|信息学奥林匹克|全国青少年计算机(?:程序设计(?:浪潮杯)?竞赛|竞赛)", "noi"),
    ],
}


def competition_series(notice):
    if notice.publisher == CAST_PUBLISHER and "国际奥林匹克" in notice.title:
        return {"math": "imo", "physics": "ipho", "chemistry": "icho", "biology": "ibo", "informatics": "ioi"}[
            notice.subject
        ]
    return next((series for pattern, series in SERIES[notice.subject] if re.search(pattern, notice.title, re.I)), None)


def competition_edition(title):
    match = re.search(r"第\s*([0-9]{1,3}|[一二三四五六七八九十]{1,3})\s*届", title)
    if not match:
        return None
    value = match[1]
    if value.isascii():
        return int(value)
    digits = "一二三四五六七八九"
    if "十" in value:
        tens, ones = value.split("十", 1)
        return (digits.index(tens) + 1 if tens else 1) * 10 + (digits.index(ones) + 1 if ones else 0)
    return digits.index(value) + 1 if len(value) == 1 and value in digits else None


def classify(notice):
    title = notice.title
    series = competition_series(notice)
    if notice.region or series in {"chsbo", "math-league", "noip", "noip-junior", "csp-j-s", "csp-j", "csp-s", "csmo", "cwmc"}:
        stage = "regional"
    elif re.search(r"国家集训队|选拔|入选|入围", title):
        stage = "selection"
    elif series in {"imo", "egmo", "apho", "ipho", "idpho", "icho", "imcho", "ibo", "apio", "ioi"}:
        stage = "international"
    elif re.search(r"省级|省赛|省队|赛区|初赛|预赛|复赛", title):
        stage = "regional"
    elif series in {"cgmo", "noi-girls", "noi-winter-camp", "jsypt"} or re.search(r"夏令营|单项奖|专项", title):
        stage = "special"
    elif series == "math-contest" or (series == "cmo" and "冬令营" in title) or re.search(
            r"决赛|全国竞赛|全国中学生生物学竞赛|(?<![A-Z])NOI\s*20\d{2}", title, re.I):
        stage = "national"
    else:
        stage = "other"

    if re.search(r"更正|勘误|修订", title):
        status = "corrected"
    elif "公示" in title:
        status = "provisional"
    else:
        status = "published"

    if re.search(r"评级|认证", title):
        kind = "rating"
    elif re.search(r"获奖|奖名单|奖牌|等奖|荣誉名单", title):
        kind = "awards"
    elif "成绩" in title:
        kind = "scores"
    elif re.search(r"入选|选拔|集训队|国家队|省队|代表队|晋级|入围", title):
        kind = "selection"
    else:
        kind = "entries"
    return stage, status, kind
