"""Download and normalize public records for China's five school olympiads."""

import argparse
import hashlib
import json
import re
import subprocess
import sys
import threading
import time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import asdict, replace
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, quote, urlencode, urljoin, urlsplit, urlunsplit
from urllib.request import Request, urlopen
from zipfile import BadZipFile

from bs4 import BeautifulSoup
from pdfminer.pdfparser import PDFSyntaxError
from xlrd import XLRDError

from build_database import build_database
from parsers import MAX_BYTES, PDFNeedsOCR, archive_members, clean, international_editions, parse_document, record, region_hint
from source_files import FORMATS, document_format, extension, reference_name
from sources import (CAST_API, DISCOVER, INFORMATICS, INTERNATIONAL_ARCHIVES, MATH, NOI_HOSTS, PUBLISHERS,
                     cast_notices, classify, competition_edition, competition_series, extract_date,
                     informatics_provincial_notices, international_notices, make_notice, regional_notices)

ROOT = Path(__file__).resolve().parents[1]
ARTICLE_BODY = {
    "math": "#article", "physics": ".v_news_content", "chemistry": ".news-con",
    "biology": "#zoom", "informatics": ".detail-con",
}
ARTICLE_DATE = {
    "math": ".article_meta", "physics": ".v_news_content",
    "chemistry": ".news-title", "biology": ".u_content_tip", "informatics": ".detail-con h2",
}
IMAGES = {".png", ".jpg", ".jpeg", ".webp"}
UNSUPPORTED = IMAGES | {".doc", ".docx", ".7z"}
NON_RESULTS = re.compile(r"理论考试折算占比|参考答案|获奖规则|分数线$|报名表|申请表|信息填写说明|模板|队员产生办法")
SUPPORTING_DOCUMENTS = {
    # The competition-renaming notice and the cover letter for the Zhejiang individual list.
    "https://img.chemsoc.org.cn/file/2014/1//%E4%B8%AD%20%E5%9B%BD%20%E5%8C%96%20%E5%AD%A6%20%E4%BC%9A-%E5%8F%98%E6%9B%B4%E5%85%AC%E5%91%8A.pdf",
    "https://zjps.zju.edu.cn/_upload/article/files/bd/35/68aa109a441ba055148f3a841489/56e129b0-892d-4661-996e-7a5047346c89.pdf",
}
CCF_LEGACY_FILE = "/ccf/file/do"
CCF_RESOURCE_PATHS = {"/ccf/contentcore/resource/show", "/ccf/contentcore/resource/download", CCF_LEGACY_FILE}
CCF_GENERIC_LINK = {"点击查看", "查看获奖名单", "获奖名单", "评级名单"}
# Reference counts from the corresponding official lists, used to catch dropped rows.
REFERENCE_COUNTS = {
    "https://www.noi.cn/hjmd/mdgs/2012/2012-05-10/710344.shtml": 83,
    "https://www.xnw.com/m/weibo.php?id=1072347": 279,
    "https://www.cms.org.cn/upload/editor/file/20170116/16154936002.pdf": 362,
    "https://www.cms.org.cn/upload/editor/file/20170116/16153419748.pdf": 337,
    "https://www.cms.org.cn/upload/editor/file/20170116/16132811077.pdf": 345,
    "https://www.cms.org.cn/upload/editor/file/20170401/01144008505.pdf": 363,
    "https://www.cms.org.cn/upload/file/1711/218779.pdf": 356,
    "https://www.cms.org.cn/upload/file/1811/206958.pdf": 367,
    "https://www.cms.org.cn/upload/file/1904/023076.pdf": 1782,
    "https://www.cms.org.cn/article/182.html": 449,
    "https://www.cms.org.cn/upload/file/20260420/1776645923730547.xlsx": 686,
    "https://www.cms.org.cn/Uploads/20241213/d43493c9caf4455e10bb662cbbffde71.pdf": 671,
    "http://www.cms.org.cn/Home/comp/comp_details/id/983.html": 591,
    "https://cpho.pku.edu.cn/info/1126/1412.htm": 589,
    "https://cpho.pku.edu.cn/info/1115/1331.htm": 589,
    "https://www.chemsoc.org.cn/notice/a6942.html": 608,
    "https://www.chemsoc.org.cn/notice/a6175.html": 608,
    "https://zjps.zju.edu.cn/2016/1117/c88834a3153160/page.htm": 1154,
    "https://www.czs.org.cn/swjs/swjs/art/2025/art_aa29da6a0c044fb2a52a8eb8990b7911.html": 580,
    "https://www.noi.cn/hjmd/mdgs/2025/2025-07-18/846584.shtml": 458,
    "https://www.noi.cn/hjmd/mdgs/2026/2026-07-23/917137.shtml": 460,
    "https://www.noi.cn/hjmd/mdgs/2024/2024-02-04/813795.shtml": 346,
    "https://www.noi.cn/hjmd/mdgs/2024/2024-05-22/822684.shtml": 379,
    "https://www.noi.cn/hjmd/mdgs/2024/2024-07-23/828233.shtml": 433,
    "https://www.noi.cn/hjmd/mdgs/2024/2024-12-17/836103.shtml": 5112,
    "https://www.noi.cn/hjmd/mdgs/2022/2022-12-13/781313.shtml": 2525,
    "https://www.noi.cn/hjmd/mdgs/2023/2023-12-12/810464.shtml": 4692,
    "https://www.noi.cn/hjmd/mdgs/2024/2024-11-19/834439.shtml": 45794,
    "https://www.noi.cn/hjmd/mdgs/2025/2025-01-23/837733.shtml": 357,
    "https://www.noi.cn/gs/xw/hn12/2026-10-02/936875.shtml?province=df": 502,
    "https://www.noi.cn/gs/xw/hlj/2026-10-09/938362.shtml?province=df": 37,
    "https://www.noi.cn/gs/xw/nx/2026-11-16/948798.shtml?province=df": 35,
    "http://www.botany.org.cn/swxjs/swxjs_56644/202209/t20220926_586120.html": 380,
    "http://www.botany.org.cn/swxjs/swxjs_56644/201809/t20180906_584963.html": 240,
    "http://www.botany.org.cn/swxjs/swxjs_56644/201512/t20151211_584960.html": 240,
    "http://www.botany.org.cn/swxjs/swxjs_56644/201609/t20160926_584962.html": 237,
    "http://www.botany.org.cn/swxjs/swxjs_56644/202610/t20261023_862815.html": 580,
    "http://www.botany.org.cn/swxjs/swxls/201806/t20180612_584951.html": 15669,
    "http://www.botany.org.cn/swxjs/swxls/202009/t20200902_584956.html": 14145,
}
SOURCE_ERRORS = (
    OSError, ValueError, BadZipFile, XLRDError, PDFSyntaxError, subprocess.SubprocessError,
)


def access_issue(url, error):
    reason = str(error)
    if isinstance(error, FileNotFoundError):
        category = "cache_miss"
    elif isinstance(error, (OSError, TimeoutError)) or "access challenge" in reason or "ID is invalid" in reason:
        category = "access"
    else:
        category = "source"
    return {"url": url, "category": category, "reason": reason}


def canonical_url(url):
    parts = urlsplit(url)
    if parts.scheme not in {"http", "https"} or not parts.hostname:
        raise ValueError(f"unsupported URL: {url}")
    return urlunsplit((parts.scheme, parts.netloc, quote(parts.path, safe="/%:@-._~"),
                       quote(parts.query, safe="=&%+/:?;,-._~"), ""))


def notice_url(url):
    section = urlsplit(url).fragment
    url = canonical_url(url)
    parts = urlsplit(url)
    if parts.hostname in NOI_HOSTS:
        parts = parts._replace(scheme="https", netloc="www.noi.cn")
    if parts.path.lower().endswith(".pdf") and re.fullmatch(r"page=[1-9]\d*", section):
        parts = parts._replace(fragment=section)
    return urlunsplit(parts)


def atomic_write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        temporary_path = Path(temp.name)
        try:
            temp.write(data)
            temp.close()
            temporary_path.replace(path)
        finally:
            temporary_path.unlink(missing_ok=True)


class Fetcher:
    def __init__(self, cache, offline=False, reuse_cache=False):
        self.cache = cache
        self.offline = offline
        self.reuse_cache = reuse_cache
        self.downloaded = set()
        self.hosts = defaultdict(lambda: threading.BoundedSemaphore(2))
        noi_gate = threading.BoundedSemaphore(1)
        self.hosts.update(dict.fromkeys(NOI_HOSTS, noi_gate))

    def __call__(self, url, *, referer=None):
        url = notice_url(url)
        parts = urlsplit(url)
        if parts.hostname in NOI_HOSTS and parts.path not in CCF_RESOURCE_PATHS:
            parts = parts._replace(netloc=urlsplit(INFORMATICS).netloc)
        request_url = urlunsplit(parts)
        path = self.cache / hashlib.sha256(url.encode()).hexdigest()
        if (self.offline or self.reuse_cache or url in self.downloaded) and path.is_file():
            cached = path.read_bytes()
            if b'name="aliyun_waf_aa"' not in cached[:1024]:
                return cached
        if self.offline:
            raise FileNotFoundError(f"source absent from the local cache: {url}")
        for attempt in range(2):
            try:
                with self.hosts[parts.hostname]:
                    headers = {"User-Agent": "OlympiadDatabase/1.0 (public competition records)"}
                    if parts.path.endswith(("/article/getlist.html", "/front/page/build/unit")):
                        headers["X-Requested-With"] = "XMLHttpRequest"
                    if referer and parts.hostname in NOI_HOSTS and parts.path in CCF_RESOURCE_PATHS:
                        headers["Referer"] = referer
                    request = Request(request_url, headers=headers)
                    with urlopen(request, timeout=18) as response:
                        data = response.read(MAX_BYTES + 1)
                    time.sleep(0.55 if parts.hostname in NOI_HOSTS else 0.15)
                if len(data) > MAX_BYTES:
                    raise ValueError("source exceeds 40 MiB")
                if b'name="aliyun_waf_aa"' in data[:1024]:
                    raise ValueError(f"website returned an access challenge: {request_url}")
                if parts.path in CCF_RESOURCE_PATHS and data.strip() == "ID传入错误".encode():
                    raise ValueError("CCF reported that the published attachment ID is invalid")
                atomic_write(path, data)
                self.downloaded.add(url)
                return data
            except HTTPError as error:
                if error.code not in {408, 500, 502, 503, 504} or attempt:
                    raise
            except (URLError, TimeoutError):
                if attempt:
                    raise
            time.sleep(1)
        raise RuntimeError("unreachable download state")


def attachment_links(body, notice):
    links = {}
    ccf_legacy_downloads, ccf_legacy_views = {}, set()
    for anchor in body.select("a[href]"):
        href = anchor["href"]
        url = urljoin(notice.url, href)
        if urlsplit(url).scheme not in {"http", "https"}:
            continue
        label = anchor.get_text(" ", strip=True) or anchor.get("title") or anchor.get("aria-label")
        if not label and (image := anchor.select_one("img[alt]")):
            label = image["alt"]
        if not label:
            continue
        suffix = extension(url)
        info = urlsplit(url)
        ccf_resource = info.hostname in NOI_HOSTS and info.path in CCF_RESOURCE_PATHS
        ccf_preview = info.hostname == "www.ccf.org.cn" and info.path.startswith("/ccf/preview/zgjsjxh/noi/")
        if not (suffix in FORMATS | UNSUPPORTED or "weixin.qq.com" in url or ccf_resource):
            continue
        if canonical_url(url) in SUPPORTING_DOCUMENTS or NON_RESULTS.search(label) or NON_RESULTS.search(reference_name(url)):
            continue
        if suffix in {".htm", ".html", ".shtml"} and not (
                "/upload/" in url or ccf_preview or notice.subject == "biology"):
            continue
        if url != notice.url and not href.startswith("#"):
            url = canonical_url(url)
            if (ccf_resource or ccf_preview) and label in CCF_GENERIC_LINK:
                context = anchor.find_parent(["p", "li", "td"])
                if context and len(context.select("a[href]")) == 1:
                    text = context.get_text(" ", strip=True)
                    if len(text) <= 80:
                        label = text
            if ccf_resource and info.path == CCF_LEGACY_FILE:
                params = parse_qs(info.query)
                if fid := params.get("fid", [""])[0]:
                    if params.get("attach") == ["n"]:
                        ccf_legacy_views.add(fid)
                    else:
                        ccf_legacy_downloads[url] = fid
            links.setdefault(url, label)
    for url, fid in ccf_legacy_downloads.items():
        if fid in ccf_legacy_views:
            links.pop(url)
    for iframe in body.select("iframe[src]"):
        url = urljoin(notice.url, iframe["src"])
        if extension(url) in FORMATS:
            links.setdefault(canonical_url(url), reference_name(url))
    if notice.subject == "physics":
        for script in body.find_all("script"):
            for href in re.findall(r'showVsbpdfIframe\("([^"]+)"', script.string or ""):
                url = canonical_url(urljoin(notice.url, href))
                links.setdefault(url, reference_name(url))
    return links


def document_jobs(fetch, notice):
    url = notice.url
    suffix = extension(url)
    attachments = {canonical_url(url): label for url, label in notice.attachments}
    if attachments:
        return url, None, None, attachments
    article = re.fullmatch(r"/Home/comp/comp_details/id/(\d+)\.html", urlsplit(url).path, re.I)
    if notice.subject == "math" and article:
        url = f"{MATH}/article/{article[1]}.html"
    content = fetch(url)
    if suffix not in {"", ".html", ".htm", ".shtml", ".php"} or content.startswith(b"%PDF"):
        return url, content, None, {}
    soup = BeautifulSoup(content, "html.parser")
    if article and notice.subject == "math":
        headline = soup.select_one(".article_title")
        title = re.sub(r"[\s()（）]+", "", headline.get_text(strip=True)) if headline else ""
        expected = re.sub(r"[\s()（）]+", "", notice.title)
        if title != expected:
            raise ValueError(f"migrated article does not match the original notice: {url}")
    body = soup.select_one(notice.body_selector or ARTICLE_BODY[notice.subject]) or soup
    return url, content, soup, attachment_links(body, replace(notice, url=url))


def load_cast_list(fetch, notice):
    parts = urlsplit(notice.url)
    params = {key: value[0] for key, value in parse_qs(parts.query).items()}
    sources, records, issues = [], [], []
    page, expected = 1, None
    seen_pages = set()
    while expected is None or len(records) < expected:
        params["page"] = page
        url = urlunsplit(parts._replace(query=urlencode(params)))
        try:
            response = json.loads(fetch(url))
            if not response["success"]:
                raise ValueError("public award platform did not return its results")
            payload = response["data"]
            expected = int(payload["count"])
            entries = payload["list"]
            if not entries:
                raise ValueError(f"expected {expected} rows, parsed {len(records)}")
            rows = [
                record(entry["name"], region=entry["province"], school=entry["school"], result=entry["prizeName"])
                for entry in entries if clean(entry["name"])
            ]
            signature = tuple((row["name"], row["region"], row["school"]) for row in rows)
            if not rows or signature in seen_pages:
                raise ValueError(f"page contains no new results, expected {expected} rows, parsed {len(records)}")
            seen_pages.add(signature)
        except (OSError, ValueError, TypeError, KeyError) as exc:
            issues.append({"url": url, "reason": str(exc)})
            break
        source_index = len(sources)
        sources.append({"url": url, "label": f"第{page}页", "member": None, "rows": len(rows),
                        "file_type": "json", "method": "json_api"})
        records.extend(row | {"source_index": source_index} for row in rows)
        page += 1
    if expected is not None and len(records) > expected:
        issues.append({"url": notice.url, "reason": f"expected {expected} rows, parsed {len(records)}"})
    return sources, records, issues, "published", notice.published_at


def load_source(fetch, notice):
    """
    Keep each organizer publication as its own dataset, including amendments and
    preliminary lists. Counts refer to source rows, not unique contestants.
    """
    if notice.url.startswith(CAST_API + "findUser?"):
        return load_cast_list(fetch, notice)
    if spec := INTERNATIONAL_ARCHIVES.get(notice.subject):
        archive = spec[0]
        if notice.catalog_url == archive:
            try:
                _, rows = international_editions(fetch(archive), archive)[notice.year]
            except (*SOURCE_ERRORS, KeyError) as exc:
                return [], [], [{"url": archive, "reason": str(exc)}], "published", None
            source = {"url": archive, "label": notice.title, "member": None, "rows": len(rows),
                      "file_type": "html", "method": "international_archive"}
            return [source], [row | {"source_index": 0} for row in rows], [], "published", None
    files, records, issues = [], [], []
    seen_tables = {}
    stage, publication, kind = classify(notice)
    roster = kind in {"entries", "selection"} or stage == "selection"
    published_at = notice.published_at
    try:
        article_url, content, soup, attachments = document_jobs(fetch, notice)
    except SOURCE_ERRORS as exc:
        return files, records, [access_issue(notice.url, exc)], publication, published_at

    if soup:
        date_node = soup.select_one(ARTICLE_DATE[notice.subject])
        if date_node:
            published_at = extract_date(date_node.get_text(" ", strip=True)) or published_at
    if publication == "published" and kind == "scores" and any("公示" in reference_name(url) for url in attachments):
        publication = "provisional"

    def add_rows(url, data, label, member=None, optional=False):
        filename = member or reference_name(url)
        suffix = Path(member).suffix.lower() if member else extension(url)
        if suffix in {"", ".php"}:
            suffix = ".html"
        file_type, method = document_format(data, suffix)
        if suffix in IMAGES and file_type is None:
            is_image = (data.startswith((b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff")) or
                        data.startswith(b"RIFF") and data[8:12] == b"WEBP")
            issues.append({"url": url, "member": member, "category": "ocr" if is_image else "format",
                           "reason": "图片名单待 OCR" if is_image else "附件返回内容缺少受支持的图片文件签名"})
            return
        try:
            contextual_label = f"{label} {filename} {notice.title}"
            region = region_hint(label) or region_hint(filename) or notice.region
            # Publication titles can list multiple groups. An attachment title takes precedence.
            rows = list(parse_document(data, suffix, contextual_label, region, roster, notice.subject))
            if not rows:
                if not optional:
                    category = "format" if suffix == ".pdf" and file_type != "pdf" else "parse"
                    reason = ("附件返回内容缺少 PDF 文件签名" if category == "format" else
                              "PDF 文字层未解析出可用名单行" if method == "pdf_text" else
                              "no supported participant rows")
                    issues.append({"url": url, "member": member, "category": category, "reason": reason})
                return
        except SOURCE_ERRORS as exc:
            category = "ocr" if isinstance(exc, PDFNeedsOCR) else "parse"
            issues.append({"url": url, "member": member, "category": category, "reason": str(exc)})
            return
        signature = hashlib.sha256(json.dumps(rows, ensure_ascii=False, separators=(",", ":")).encode()).digest()
        if method == "html_table" and ("CTSC2012获奖名单" in label or
                                       "2012年第29届全国中学生物理竞赛决赛获奖名单（文字转载）" in label):
            method = "html_text"
        source = {"url": url, "member": member, "file_type": file_type, "method": method}
        if signature in seen_tables:
            files[seen_tables[signature]].setdefault("mirrors", []).append(source)
            return
        sources_index = len(files)
        seen_tables[signature] = sources_index
        files.append(source | {"label": label, "rows": len(rows)})
        records.extend(row | {"source_index": sources_index} for row in rows)

    def add_document(url, data, label, optional=False):
        suffix = extension(url)
        if suffix in {".zip", ".rar"}:
            try:
                found = False
                for member, buffer in archive_members(data, suffix == ".rar"):
                    found = True
                    add_rows(url, buffer, label, member)
                if not found:
                    issues.append({"url": url, "reason": "archive has no supported attachments"})
            except SOURCE_ERRORS as exc:
                issues.append({"url": url, "reason": str(exc)})
        else:
            add_rows(url, data, label, optional=optional)

    if content is not None:
        add_document(article_url, content, notice.title, optional=bool(attachments))
    alternatives = defaultdict(list)
    for url, label in attachments.items():
        # PDF and spreadsheet renditions with the same title are alternative sources.
        name = reference_name(url)
        stem = re.sub(r"[\W_]+", "", Path(name).stem) if not name.startswith(".") else ""
        alternatives[stem if stem and extension(url) in {".pdf", ".xlsx", ".xls"} else url].append((url, label))
    for group in alternatives.values():
        before_count, before_issues = len(records), len(issues)
        for url, label in sorted(group, key=lambda item: extension(item[0]) not in {".xlsx", ".xls"}):
            attempt_issues = len(issues)
            suffix = extension(url)
            if suffix in UNSUPPORTED - IMAGES or "weixin.qq.com" in url:
                issues.append({"url": url, "category": "format", "reason": "document or external article requires parsing"})
                continue
            try:
                add_document(url, fetch(url, referer=article_url), label)
            except SOURCE_ERRORS as exc:
                issues.append(access_issue(url, exc))
            if len(records) > before_count:
                del issues[before_issues:attempt_issues]
                break

    if not records and not attachments and soup and notice.subject == "math":
        body = soup.select_one(ARTICLE_BODY["math"])
        if body and "微信公众号" in body.get_text(strip=True):
            issues = [{"url": notice.url, "reason": "organizer refers to its WeChat account for the list"}]

    expected = REFERENCE_COUNTS.get(notice.url)
    if expected is not None and len(records) != expected:
        issues.append({"url": notice.url, "category": "review",
                       "reason": f"expected {expected} rows, parsed {len(records)}"})
    if records and notice.url == "https://www.xnw.com/m/weibo.php?id=1072347":
        issues.append({"url": notice.url, "category": "review",
                       "reason": "279 行来自公开文字转载，安徽 7 人的姓名与奖级已交叉核对，仍待找到全国决赛原始公告。"})
    return files, records, issues, publication, published_at


def encode(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


def notice_summary(notice):
    stage, publication, kind = classify(notice)
    metadata = asdict(notice)
    metadata.pop("body_selector")
    metadata.pop("attachments")
    return metadata | {
        "stage": stage, "series": competition_series(notice), "edition": competition_edition(notice.title),
        "publisher": notice.publisher or PUBLISHERS[notice.subject],
        "publication_status": publication, "record_type": kind,
    }


def collect_notice(fetch, out, notice):
    sources, records, issues, publication, published_at = load_source(fetch, notice)
    summary = notice_summary(notice) | {"publication_status": publication, "published_at": published_at}
    uid = hashlib.sha256(notice_url(notice.url).encode()).hexdigest()[:12]
    path = Path("data", notice.subject, str(notice.year or "unknown"), f"{summary['series'] or 'notice'}-{uid}.json")
    summary |= {
        "status": "partial" if issues and records else "collected" if records else "pending",
        "row_count": len(records), "issues": issues, "data_file": str(path) if records else None,
    }
    if records:
        previous = out / path
        if issues and previous.exists():
            saved = json.loads(previous.read_bytes())
            if len(saved["records"]) > len(records):
                return summary | {"data_file": str(path), "row_count": len(saved["records"]),
                                  "retained_previous": True}
        # One line per record keeps data usable with both JSON readers and Git diffs.
        header = encode({"schema_version": 1, "event": notice_summary(notice) | {
            "publication_status": publication, "published_at": published_at,
        }, "sources": sources, "issues": issues}).decode().removesuffix("\n}\n")
        body = ",\n".join("    " + json.dumps(record, ensure_ascii=False) for record in records)
        atomic_write(out / path, (header + ',\n  "records": [\n' + body + "\n  ]\n}\n").encode())
    elif (out / path).exists():
        saved = json.loads((out / path).read_bytes())
        summary |= {"data_file": str(path), "row_count": len(saved["records"]),
                    "retained_previous": True}
    return summary


def discover_subject(fetch, subject, years, pages, catalogs):
    notices = []
    errors = []
    discovery_jobs = [(subject, DISCOVER[subject](fetch, years, pages))]
    if subject == "informatics":
        discovery_jobs.append((INFORMATICS + "/gs/xw/", informatics_provincial_notices(fetch, years, pages)))
    if subject in INTERNATIONAL_ARCHIVES:
        discovery_jobs.append((INTERNATIONAL_ARCHIVES[subject][0], international_notices(fetch, subject, years)))
    discovery_jobs.extend((catalog["url"], regional_notices(fetch, years, pages, catalog)) for catalog in catalogs
                          if catalog["subject"] == subject)
    for source, entries in discovery_jobs:
        try:
            notices.extend(entries)
        except (OSError, ValueError, KeyError, TypeError) as exc:
            errors.append({"subject": subject, "source": source, "reason": str(exc)})
    return notices, errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--subject", choices=DISCOVER, action="append", help="repeat to select multiple subjects")
    parser.add_argument("--year", type=int, action="append", help="repeat to select years; default: all catalog years")
    parser.add_argument("--catalog-pages", type=int, help="optional cap per paginated catalog")
    parser.add_argument("--discover-only", action="store_true", help="update the index without downloading results")
    parser.add_argument("--incremental", action="store_true", help="keep collected files and retry incomplete notices")
    parser.add_argument("--output", type=Path, default=ROOT, help="directory containing data/ and sources/")
    parser.add_argument("--cache", type=Path, default=ROOT / ".olympiad-cache")
    cache_mode = parser.add_mutually_exclusive_group()
    cache_mode.add_argument("--offline", action="store_true", help="replay sources already in the local cache")
    cache_mode.add_argument("--reuse-cache", action="store_true", help="only download uncached sources")
    args = parser.parse_args()
    if args.catalog_pages is not None and args.catalog_pages < 1:
        parser.error("--catalog-pages must be at least 1")
    subjects = args.subject or list(DISCOVER)
    years = set(args.year or ())
    fetch = Fetcher(args.cache, args.offline, args.reuse_cache)
    index_path = args.output / "sources" / "coverage.json"
    index = json.loads(index_path.read_bytes()) if index_path.exists() else {"notices": [], "catalog_errors": []}
    previous = {notice_url(item["url"]): item for item in index["notices"]}
    catalog_errors = [item for item in index["catalog_errors"] if item["subject"] not in {*subjects, "cast"}]
    catalogs_path = ROOT / "sources" / "catalogs.json"
    catalogs = json.loads(catalogs_path.read_bytes()) if catalogs_path.exists() else []

    with ThreadPoolExecutor(max_workers=5) as pool:
        jobs = {subject: pool.submit(discover_subject, fetch, subject, years, args.catalog_pages, catalogs)
                for subject in dict.fromkeys(subjects)}
        found = {}
        for subject, future in jobs.items():
            entries, errors = future.result()
            for error in errors:
                print(f"{subject}: {error['reason']}", file=sys.stderr, flush=True)
            catalog_errors.extend(errors)
            for entry in entries:
                if entry.year is None and entry.published_at:
                    entry = replace(entry, year=int(entry.published_at[:4]))
                if not years or entry.year in years:
                    entry = replace(entry, url=notice_url(entry.url))
                    found.setdefault(entry.url, entry)
            print(f"{subject}: {sum(entry.subject == subject for entry in found.values())} notices", flush=True)

        try:
            for notice in cast_notices(fetch):
                if notice.subject in subjects and (not years or notice.year in years):
                    found[notice.url] = notice
        except (OSError, ValueError, TypeError, KeyError) as exc:
            catalog_errors.append({"subject": "cast", "source": CAST_API, "reason": str(exc)})
            print(f"cast: {exc}", file=sys.stderr, flush=True)

        manual_sources = ROOT / "sources" / "extra.json"
        if manual_sources.is_file():
            for row in json.loads(manual_sources.read_bytes()):
                notice = make_notice(**row)
                if notice.subject in subjects and (not years or notice.year in years):
                    notice = replace(notice, url=notice_url(notice.url))
                    found[notice.url] = notice

        if args.incremental:
            for url, item in previous.items():
                # These notices index an already curated section of a shared PDF.
                # The generic parser reads whole files.
                if urlsplit(url).fragment:
                    continue
                if item["subject"] in subjects and item["status"] != "collected" and (not years or item["year"] in years):
                    found.setdefault(url, make_notice(item["subject"], item["title"], url, item["catalog_url"],
                                                      item["published_at"], item["year"], item["region"], item["publisher"]))

        def save_index():
            summaries = sorted(previous.values(), key=lambda row: (row["subject"], -(row["year"] or 0), row["url"]))
            atomic_write(index_path, encode({"schema_version": 1, "notices": summaries,
                                           "catalog_errors": catalog_errors}))

        for url, notice in found.items():
            previous.setdefault(url, notice_summary(notice) | {
                "status": "uncollected", "row_count": 0, "issues": [], "data_file": None,
            })
        save_index()
        if not args.discover_only:
            ordered = sorted(
                (item for url, item in found.items() if not args.incremental or previous[url]["status"] != "collected"),
                key=lambda item: (-(item.year or 0), item.subject, item.url),
            )
            jobs = {pool.submit(collect_notice, fetch, args.output, notice): notice for notice in ordered}
            for count, future in enumerate(as_completed(jobs), 1):
                notice = jobs[future]
                summary = future.result()
                previous[notice_url(notice.url)] = summary
                if count % 10 == 0:
                    save_index()
                print(f"{summary['status']:9} {summary['row_count']:6} {notice.title}", flush=True)
            save_index()

    database = build_database(args.output)
    print(f"database={database}", flush=True)
    statuses = Counter(previous[url]["status"] for url in found)
    print(f"notices={len(found)} statuses={dict(sorted(statuses.items()))}", flush=True)
    return int(any(error["subject"] in {*subjects, "cast"} for error in catalog_errors))


if __name__ == "__main__":
    sys.exit(main())
