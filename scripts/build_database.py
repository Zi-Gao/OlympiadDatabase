"""Build the SQLite database from the collected announcements and source notes."""

import argparse
import hashlib
import json
import sqlite3
from collections import Counter
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from entity_resolution import resolve_entities
from source_files import HTML_EXTENSIONS, SPREADSHEET_EXTENSIONS, extension, reference_name

ROOT = Path(__file__).resolve().parents[1]
DATABASE_NAME = "olympiads.sqlite3"
SCHEMA = """
PRAGMA foreign_keys = ON;
PRAGMA user_version = 2;

CREATE TABLE notices (
    id INTEGER PRIMARY KEY,
    url TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    subject TEXT NOT NULL,
    series TEXT,
    year INTEGER,
    edition INTEGER,
    stage TEXT,
    record_type TEXT,
    publisher TEXT,
    region TEXT,
    published_at TEXT,
    publication_status TEXT,
    catalog_url TEXT,
    status TEXT NOT NULL,
    data_file TEXT UNIQUE,
    row_count INTEGER NOT NULL CHECK (row_count >= 0),
    retained_previous INTEGER NOT NULL CHECK (retained_previous IN (0, 1))
);

CREATE TABLE source_files (
    id INTEGER PRIMARY KEY,
    url TEXT NOT NULL,
    archive_member TEXT NOT NULL DEFAULT '',
    file_name TEXT NOT NULL,
    file_type TEXT,
    processing_method TEXT NOT NULL,
    processing_note TEXT NOT NULL,
    method_basis TEXT NOT NULL CHECK (method_basis IN ('recorded', 'inferred', 'unknown')),
    reprint_page TEXT,
    related_notice TEXT,
    sha256 TEXT,
    UNIQUE (url, archive_member)
);

CREATE TABLE notice_sources (
    notice_id INTEGER NOT NULL REFERENCES notices (id),
    source_index INTEGER NOT NULL CHECK (source_index >= 0),
    source_file_id INTEGER NOT NULL REFERENCES source_files (id),
    label TEXT,
    row_count INTEGER NOT NULL CHECK (row_count >= 0),
    source_note TEXT,
    provenance TEXT NOT NULL DEFAULT 'unclassified'
        CHECK (provenance IN ('primary', 'archived_primary', 'reprint', 'reprint_verified',
                              'secondary_archive', 'unclassified')),
    reprint_url TEXT,
    related_notice_url TEXT,
    CHECK ((provenance IN ('reprint', 'reprint_verified')) = (reprint_url IS NOT NULL)),
    PRIMARY KEY (notice_id, source_index),
    UNIQUE (notice_id, source_index, source_file_id)
);

CREATE TABLE schools (
    id INTEGER PRIMARY KEY,
    uid TEXT NOT NULL UNIQUE,
    uid_int INTEGER NOT NULL UNIQUE,
    canonical_name TEXT NOT NULL,
    norm_name TEXT NOT NULL,
    region TEXT,
    aliases_json TEXT NOT NULL,
    record_count INTEGER NOT NULL CHECK (record_count >= 0)
);

CREATE TABLE persons (
    id INTEGER PRIMARY KEY,
    uid TEXT NOT NULL UNIQUE,
    uid_int INTEGER NOT NULL UNIQUE,
    name TEXT NOT NULL,
    region TEXT,
    primary_school_id INTEGER REFERENCES schools (id),
    cohort INTEGER,
    min_year INTEGER,
    max_year INTEGER,
    record_count INTEGER NOT NULL CHECK (record_count >= 0)
);

CREATE TABLE records (
    notice_id INTEGER NOT NULL,
    row_number INTEGER NOT NULL CHECK (row_number > 0),
    source_index INTEGER NOT NULL,
    source_file_id INTEGER NOT NULL REFERENCES source_files (id),
    name TEXT,
    region TEXT,
    school TEXT,
    grade TEXT,
    result TEXT,
    award_level INTEGER,
    score NUMERIC,
    rank INTEGER,
    province_award TEXT,
    participant_code TEXT,
    school_id INTEGER REFERENCES schools (id),
    person_id INTEGER REFERENCES persons (id),
    CHECK (coalesce(trim(name), '') <> '' OR coalesce(trim(participant_code), '') <> ''),
    PRIMARY KEY (notice_id, row_number),
    FOREIGN KEY (notice_id, source_index, source_file_id)
        REFERENCES notice_sources (notice_id, source_index, source_file_id)
) WITHOUT ROWID;

CREATE TABLE source_file_mirrors (
    source_file_id INTEGER NOT NULL REFERENCES source_files (id),
    mirror_file_id INTEGER NOT NULL REFERENCES source_files (id),
    PRIMARY KEY (source_file_id, mirror_file_id)
) WITHOUT ROWID;

CREATE TABLE notice_issues (
    id INTEGER PRIMARY KEY,
    notice_id INTEGER NOT NULL REFERENCES notices (id),
    url TEXT NOT NULL,
    archive_member TEXT,
    category TEXT NOT NULL,
    reason TEXT NOT NULL
);

CREATE TABLE catalog_errors (
    id INTEGER PRIMARY KEY,
    subject TEXT NOT NULL,
    source TEXT NOT NULL,
    reason TEXT NOT NULL
);

CREATE VIEW record_provenance AS
SELECT r.*, sc.uid AS school_uid, pe.uid AS person_uid,
       n.subject, n.series, n.year, n.stage, n.title AS notice_title, n.url AS notice_url,
       n.publication_status, s.provenance, s.reprint_url, s.related_notice_url, s.source_note,
       f.url AS source_url, f.archive_member, f.processing_method, f.processing_note
FROM records AS r
LEFT JOIN schools AS sc ON sc.id = r.school_id
LEFT JOIN persons AS pe ON pe.id = r.person_id
JOIN notices AS n ON n.id = r.notice_id
JOIN notice_sources AS s ON s.notice_id = r.notice_id AND s.source_index = r.source_index
JOIN source_files AS f ON f.id = r.source_file_id;
"""
INDEXES = """
CREATE INDEX notices_subject_year ON notices (subject, year);
CREATE INDEX notice_sources_file ON notice_sources (source_file_id);
CREATE INDEX notice_sources_provenance ON notice_sources (provenance);
CREATE INDEX records_file ON records (source_file_id, source_index);
CREATE INDEX records_name ON records (name);
CREATE INDEX records_school_id ON records (school_id) WHERE school_id IS NOT NULL;
CREATE INDEX records_person_id ON records (person_id) WHERE person_id IS NOT NULL;
CREATE INDEX records_participant_code ON records (participant_code) WHERE participant_code IS NOT NULL;
CREATE INDEX persons_name ON persons (name);
CREATE INDEX persons_primary_school ON persons (primary_school_id) WHERE primary_school_id IS NOT NULL;
CREATE INDEX schools_norm_name ON schools (norm_name);
"""
NOTICE_INSERT = """
INSERT INTO notices VALUES (
    :id, :url, :title, :subject, :series, :year, :edition, :stage, :record_type, :publisher,
    :region, :published_at, :publication_status, :catalog_url, :status, :data_file,
    :row_count, :retained_previous
)
"""
RECORD_INSERT = """
INSERT INTO records (
    notice_id, row_number, source_index, source_file_id, name, region, school,
    grade, result, award_level, score, rank, province_award, participant_code
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
"""
FILE_INSERT = """
INSERT INTO source_files VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (url, archive_member) DO UPDATE SET
    file_type = CASE WHEN excluded.method_basis = 'recorded'
        THEN COALESCE(excluded.file_type, source_files.file_type)
        ELSE COALESCE(source_files.file_type, excluded.file_type) END,
    processing_method = excluded.processing_method,
    processing_note = excluded.processing_note,
    method_basis = excluded.method_basis,
    reprint_page = COALESCE(excluded.reprint_page, source_files.reprint_page),
    related_notice = COALESCE(excluded.related_notice, source_files.related_notice),
    sha256 = COALESCE(excluded.sha256, source_files.sha256)
WHERE source_files.method_basis = 'unknown'
    OR excluded.method_basis = 'recorded'
    OR (source_files.method_basis = 'inferred' AND excluded.method_basis = 'inferred')
"""
RECORD_FIELDS = (
    "name", "region", "school", "grade", "result", "award_level", "score", "rank", "province_award", "participant_code",
)
METHOD_NOTES = {
    "pdf_text": "直接提取 PDF 文字层，并按名单表格结构整理字段。",
    "spreadsheet": "读取 Excel 工作表，按表头匹配并整理结果字段。",
    "csv_table": "读取 CSV 表格，按表头整理结果字段。",
    "html_table": "提取网页中的名单表格，并按表头整理结果字段。",
    "html_text": "从公告或主办方报道正文整理结果字段。",
    "word_table": "读取 Word 文档中的名单表格，按表头整理结果字段。",
    "international_archive": "提取中国队历史成绩档案，并按赛事年份分组。",
    "json_api": "读取公示平台的分页 API，逐页整理 JSON 结果。",
    "ocr": "识别扫描原件，并将转录结果整理入库。",
    "image_transcription": "识别名单图片，并将转录结果整理入库。",
    "unknown": "现有采集记录未标注提取方式。",
}


def stable_id(*parts):
    encoded = json.dumps(parts, ensure_ascii=False, separators=(",", ":")).encode()
    # Keep IDs exact in clients that display SQLite integers as JavaScript numbers.
    return int.from_bytes(hashlib.sha256(encoded).digest()[:6], "big")


def inferred_processing(url, member):
    suffix = Path(member).suffix.lower() if member else extension(url)
    address = urlsplit(url)
    if address.path == "/portal/api/gs/findUser" and address.hostname == "www.cyscc.org":
        return "json", "json_api"
    if url in {
        "https://www.imo-official.org/results/individual/country/CHN/",
        "https://stats.ioinformatics.org/results/CHN",
    }:
        return "html", "international_archive"
    if suffix == ".pdf":
        return "pdf", "pdf_text"
    if suffix in SPREADSHEET_EXTENSIONS:
        return suffix[1:], "spreadsheet"
    if suffix in HTML_EXTENSIONS:
        return "html", "html_table"
    if suffix in {".png", ".jpg", ".jpeg", ".webp"}:
        return suffix[1:], None
    return None, None


def register_file(db, source, note_overrides):
    url = source["url"]
    member = source.get("member") or ""
    override = note_overrides.get((url, member), {})
    file_type, inferred_method = inferred_processing(url, member)
    file_type = override.get("file_type") or source.get("file_type") or file_type
    method = override.get("method") or source.get("method")
    basis = "recorded" if method else "inferred" if inferred_method else "unknown"
    method = method or inferred_method or "unknown"

    process = override.get("processing_note") or source.get("processing_note") or METHOD_NOTES.get(method, method)
    if member:
        archive = {".zip": "ZIP", ".rar": "RAR"}.get(extension(url), "压缩包")
        process = f"从 {archive} 解包后处理此成员。{process}"
    file_name = override.get("file_name") or source.get("file_name")
    if not file_name:
        file_name = Path(member).name if member else reference_name(url)
        if not file_name or file_name.startswith(".") or not Path(file_name).suffix:
            file_name = source.get("label") or file_name or url
    identifier = stable_id(url, member)
    db.execute(FILE_INSERT, (
        identifier, url, member, file_name, file_type, method, process, basis,
        override.get("reprint_page") or source.get("reprint_page"),
        override.get("related_notice") or source.get("related_notice"),
        source.get("sha256"),
    ))
    return identifier


def insert_notice(db, root, notice, note_overrides, source_provenance):
    url = notice["url"]
    notice_id = stable_id(url)
    count = notice["row_count"]
    filename = notice["data_file"]
    db.execute(NOTICE_INSERT, {"retained_previous": False} | notice | {"id": notice_id})
    issues = list(notice["issues"])
    if filename:
        path = (root / filename).resolve()
        if not path.is_relative_to(root / "data"):
            raise ValueError(f"data file is outside the data directory: {filename}")
        document = json.loads(path.read_bytes())
        if document["event"]["url"] != url or len(document["records"]) != count:
            raise ValueError(f"announcement or row count differs from the coverage index: {filename}")
        for issue in document["issues"]:
            if issue not in issues:
                issues.append(issue)

        source_ids = {}
        for index, source in enumerate(document["sources"]):
            source_url = source["url"]
            provenance = source_provenance.get(source_url, "unclassified")
            override = note_overrides.get((source_url, source.get("member") or ""), {})
            reprint_url = None
            if provenance in {"reprint", "reprint_verified"}:
                reprint_url = source.get("reprint_page") or override.get("reprint_page") or source_url
            related_notice_url = source.get("related_notice") or override.get("related_notice")
            file_source = source
            if provenance == "reprint_verified":
                # The reprint establishes selection for this notice only. The file is an official result PDF.
                file_source = source | {"reprint_page": None, "related_notice": None}
            file_id = register_file(db, file_source, note_overrides)
            source_ids[index] = file_id
            db.execute("""
                INSERT INTO notice_sources
                    (notice_id, source_index, source_file_id, label, row_count, source_note,
                     provenance, reprint_url, related_notice_url)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (
                notice_id, index, file_id, source.get("label"), source["rows"], source.get("note"),
                provenance, reprint_url, related_notice_url,
            ))
            for mirror in source.get("mirrors", ()):
                mirror_id = register_file(db, mirror, note_overrides)
                if mirror_id != file_id:
                    db.execute("INSERT OR IGNORE INTO source_file_mirrors VALUES (?, ?)", (file_id, mirror_id))

        actual_counts = Counter()

        def rows():
            for number, record in enumerate(document["records"], 1):
                index = record.get("source_index")
                if type(index) is not int or index not in source_ids:
                    raise ValueError(f"invalid source_index in {filename}, row {number}: {index!r}")
                actual_counts[index] += 1
                yield (notice_id, number, index, source_ids[index], *(record.get(field) for field in RECORD_FIELDS))

        db.executemany(RECORD_INSERT, rows())
        for index, source in enumerate(document["sources"]):
            if actual_counts[index] != source["rows"]:
                raise ValueError(f"source {index} row count differs in {filename}")
    elif count:
        raise ValueError(f"announcement has {count} rows but no data file: {url}")

    db.executemany(
        "INSERT INTO notice_issues (notice_id, url, archive_member, category, reason) VALUES (?, ?, ?, ?, ?)",
        ((notice_id, issue["url"], issue.get("member"), issue.get("category", "review"), issue["reason"])
         for issue in issues),
    )


def build_database(root, destination=None):
    root = root.resolve()
    destination = Path(destination or root / DATABASE_NAME).absolute()
    coverage = root / "sources" / "coverage.json"
    manifest_bytes = coverage.read_bytes()
    manifest = json.loads(manifest_bytes)
    notes_path = root / "sources" / "file_processing.json"
    if not notes_path.is_file():
        notes_path = ROOT / "sources" / "file_processing.json"
    notes = json.loads(notes_path.read_bytes())
    note_overrides = {(entry["url"], entry.get("member") or ""): entry for entry in notes}
    if len(note_overrides) != len(notes):
        raise ValueError(f"duplicate file-processing notes in {notes_path}")
    provenance_path = root / "sources" / "notice_provenance.json"
    if not provenance_path.is_file():
        provenance_path = ROOT / "sources" / "notice_provenance.json"
    provenance = json.loads(provenance_path.read_bytes()) if provenance_path.is_file() else {}

    destination.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=".sqlite-build-", dir=destination.parent) as temp:
        staging = Path(temp) / DATABASE_NAME
        with closing(sqlite3.connect(staging)) as db:
            db.executescript(SCHEMA)
            with db:
                for notice in manifest["notices"]:
                    insert_notice(db, root, notice, note_overrides, provenance.get(notice["url"], {}))
                db.executemany(
                    "INSERT INTO catalog_errors (subject, source, reason) VALUES (:subject, :source, :reason)",
                    manifest["catalog_errors"],
                )
                overrides_path = root / "sources" / "entity_overrides.json"
                resolve_entities(db, overrides_path if overrides_path.is_file() else None)
            db.executescript(INDEXES)
            db.execute("VACUUM")
            if db.execute("PRAGMA foreign_key_check").fetchone():
                raise ValueError("database contains a broken source or announcement link")
            if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                raise ValueError("SQLite integrity check failed")
        if coverage.read_bytes() != manifest_bytes:
            raise ValueError("the coverage index changed during the build; rebuild from the updated index")
        staging.replace(destination)
    return destination


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT, help="directory containing data/ and sources/")
    parser.add_argument("--database", type=Path, help=f"destination (default: ROOT/{DATABASE_NAME})")
    args = parser.parse_args()
    print(build_database(args.root, args.database))


if __name__ == "__main__":
    main()
