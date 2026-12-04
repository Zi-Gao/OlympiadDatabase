"""Identify source filenames and the formats consumed by the collector."""

from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

HTML_EXTENSIONS = {".html", ".htm", ".shtml"}
SPREADSHEET_EXTENSIONS = {".xls", ".xlsx"}
FORMATS = HTML_EXTENSIONS | SPREADSHEET_EXTENSIONS | {".pdf", ".csv", ".zip", ".rar"}


def reference_name(url):
    parts = urlsplit(url)
    query = parse_qs(parts.query)
    return query.get("fileName", query.get("e", [unquote(Path(parts.path).name)]))[0]


def extension(url):
    name = reference_name(url).lower()
    return name if name in FORMATS else Path(name).suffix


def document_format(data, suffix):
    if data.startswith(b"%PDF"):
        return "pdf", "pdf_text"
    if data.startswith(b"\xd0\xcf\x11\xe0"):
        return "xls", "spreadsheet"
    if data.startswith(b"PK") and suffix in SPREADSHEET_EXTENSIONS:
        return "xlsx", "spreadsheet"
    if suffix in HTML_EXTENSIONS | SPREADSHEET_EXTENSIONS:
        return "html", "html_table"
    if suffix == ".csv":
        return "csv", "csv_table"
    return None, None
