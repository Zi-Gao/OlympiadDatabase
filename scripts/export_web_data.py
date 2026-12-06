"""Export olympiads.sqlite3 to ultra-compact columnar binary (.odb.gz) & JSON assets."""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import re
import sqlite3
import struct
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DB = ROOT / "olympiads.sqlite3"
DEFAULT_OUT = ROOT / "web" / "public" / "data"
SUBJECTS = ("math", "physics", "chemistry", "biology", "informatics")
MAX_PAGES_FILE_BYTES = 25 * 1024 * 1024  # Cloudflare Pages 25 MiB single-file limit
ODB_MAGIC = b"ODB1"
ODB_VERSION = 1


def sha256_files(paths: list[Path]) -> str:
    h = hashlib.sha256()
    for p in sorted(paths):
        h.update(p.name.encode("utf-8"))
        with p.open("rb") as f:
            while chunk := f.read(1 << 20):
                h.update(chunk)
    return h.hexdigest()[:12]


def _uvarint_encode(nums: list[int]) -> bytes:
    out = bytearray()
    for x in nums:
        while x >= 0x80:
            out.append((x & 0x7F) | 0x80)
            x >>= 7
        out.append(x)
    return bytes(out)


def _delta_uvarint_encode(nums: list[int]) -> bytes:
    out = bytearray()
    prev = 0
    for x in nums:
        d = x - prev
        prev = x
        while d >= 0x80:
            out.append((d & 0x7F) | 0x80)
            d >>= 7
        out.append(d)
    return bytes(out)


def _delta_zigzag_uvarint_encode(nums: list[int]) -> bytes:
    out = bytearray()
    prev = 0
    for x in nums:
        d = x - prev
        prev = x
        u = (-2 * d - 1) if d < 0 else (2 * d)
        while u >= 0x80:
            out.append((u & 0x7F) | 0x80)
            u >>= 7
        out.append(u)
    return bytes(out)


def _front_code_strings(strings: list[str]) -> bytes:
    """Front-code sorted UTF-8 strings: u32 count + [u8 prefix_len, uvarint suffix_len, suffix_bytes]."""
    out = bytearray(struct.pack("<I", len(strings)))
    prev = b""
    for s in strings:
        b = s.encode("utf-8")
        limit = min(len(prev), len(b), 255)
        p = 0
        while p < limit and prev[p] == b[p]:
            p += 1
        suf = b[p:]
        out.append(p)
        sl = len(suf)
        while sl >= 0x80:
            out.append((sl & 0x7F) | 0x80)
            sl >>= 7
        out.append(sl)
        out.extend(suf)
        prev = b
    return bytes(out)


def _write_odb_gz(path: Path, payload: bytes) -> int:
    # mtime=0 ensures deterministic SHA-256 hashes across runs
    compressed = gzip.compress(payload, compresslevel=9, mtime=0)
    path.write_bytes(compressed)
    return len(compressed)


def _pack_byte_planes(nums: list[int], width: int) -> bytes:
    n = len(nums)
    out = bytearray(1 + n * width)
    out[0] = width
    offset = 1
    for shift in range(0, width * 8, 8):
        if shift == 0:
            for i, x in enumerate(nums):
                out[offset + i] = x & 0xFF
        else:
            for i, x in enumerate(nums):
                out[offset + i] = (x >> shift) & 0xFF
        offset += n
    return bytes(out)


def export_columnar_bin(db_path: Path, bin_dir: Path) -> tuple[dict[str, dict[str, int | str]], dict[str, int | str]]:
    bin_dir.mkdir(parents=True, exist_ok=True)
    # Remove any stale files in bin_dir
    for old in bin_dir.glob("*.odb.gz"):
        old.unlink()

    sq = sqlite3.connect(f"file:{db_path.as_posix()}?mode=ro", uri=True)

    # 1. Load dimension tables
    notices_rows = sq.execute(
        """
        SELECT id, url, title, subject, series, year, edition, stage,
               record_type, publisher, region, published_at, publication_status,
               catalog_url, status, data_file, row_count, retained_previous
        FROM notices
        ORDER BY id
        """
    ).fetchall()
    notice_id_to_idx = {r[0]: i for i, r in enumerate(notices_rows)}

    sf_rows = sq.execute(
        """
        SELECT id, url, archive_member, file_name, file_type,
               processing_method, processing_note, method_basis,
               reprint_page, related_notice, sha256
        FROM source_files
        ORDER BY id
        """
    ).fetchall()
    sf_id_to_idx = {r[0]: i for i, r in enumerate(sf_rows)}

    ns_rows_raw = sq.execute(
        """
        SELECT notice_id, source_index, source_file_id, label, row_count,
               source_note, provenance, reprint_url, related_notice_url
        FROM notice_sources
        ORDER BY notice_id, source_index
        """
    ).fetchall()
    ns_rows = [
        [
            notice_id_to_idx[r[0]],
            r[1],
            sf_id_to_idx[r[2]],
            r[3],
            r[4],
            r[5],
            r[6],
            r[7],
            r[8],
        ]
        for r in ns_rows_raw
    ]

    ni_rows = [
        list(r)
        for r in sq.execute(
            "SELECT id, notice_id, url, archive_member, category, reason FROM notice_issues ORDER BY id"
        ).fetchall()
    ]

    # Verify source_file_id redundancy invariant
    sf_mismatch = sq.execute(
        """
        SELECT COUNT(*) FROM records r
        LEFT JOIN notice_sources ns
          ON ns.notice_id = r.notice_id AND ns.source_index = r.source_index
        WHERE ns.source_file_id IS NULL OR ns.source_file_id != r.source_file_id
        """
    ).fetchone()[0]
    if sf_mismatch != 0:
        raise RuntimeError(
            f"Invariant violated: {sf_mismatch} records have source_file_id != notice_sources.source_file_id"
        )

    # 2. Build global string dictionaries (1-based index, 0 = NULL)
    def build_dict(col: str, sort_utf16: bool) -> tuple[list[str], dict[str, int]]:
        vals = [
            r[0]
            for r in sq.execute(
                f"SELECT DISTINCT {col} FROM records WHERE {col} IS NOT NULL"
            ).fetchall()
        ]
        if sort_utf16:
            # Exact JavaScript UTF-16 code unit order for O(log N) binary search in JS
            vals.sort(key=lambda s: s.encode("utf-16-be"))
        else:
            vals.sort()
        return vals, {v: i + 1 for i, v in enumerate(vals)}

    regions, region_map = build_dict("region", False)
    grades, grade_map = build_dict("grade", False)
    results, result_map = build_dict("result", False)
    province_awards, pa_map = build_dict("province_award", False)
    schools, school_map = build_dict("school", True)
    names, name_map = build_dict("name", True)

    school_width = 2 if len(schools) <= 0xFFFF else 3
    name_width = 2 if len(names) <= 0xFFFF else 3

    # 3. Write bin/dicts.odb.gz
    dims_json = json.dumps(
        {
            "notices": [list(r) for r in notices_rows],
            "sourceFiles": [list(r) for r in sf_rows],
            "noticeSources": ns_rows,
            "noticeIssues": ni_rows,
        },
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")

    dict_payload = bytearray()
    dict_payload.extend(ODB_MAGIC)
    dict_payload.append(ODB_VERSION)
    dict_payload.append(0)  # kind = 0 (dicts & dims)
    dict_payload.extend(struct.pack("<I", len(dims_json)))
    dict_payload.extend(dims_json)

    for small_vocab in (regions, grades, results, province_awards):
        raw = "\n".join(small_vocab).encode("utf-8")
        dict_payload.extend(struct.pack("<I", len(raw)))
        dict_payload.extend(raw)

    dict_payload.extend(_front_code_strings(schools))
    dict_payload.extend(_front_code_strings(names))

    dicts_file = bin_dir / "dicts.odb.gz"
    dicts_bytes = _write_odb_gz(dicts_file, bytes(dict_payload))
    dicts_meta: dict[str, int | str] = {
        "file": "bin/dicts.odb.gz",
        "bytes": dicts_bytes,
    }

    # 4. Write bin/records_<subject>.odb.gz for each subject
    subject_meta: dict[str, dict[str, int | str]] = {}
    total_exported = 0

    for subject in SUBJECTS:
        rows = sq.execute(
            """
            SELECT
                r.notice_id,
                r.row_number,
                r.source_index,
                r.name,
                r.region,
                r.school,
                r.grade,
                r.result,
                r.award_level,
                CASE WHEN r.score IS NULL OR TRIM(CAST(r.score AS TEXT)) = '' THEN NULL ELSE CAST(r.score AS REAL) END,
                r.rank,
                r.province_award,
                r.participant_code
            FROM records AS r
            JOIN notices AS n ON n.id = r.notice_id
            WHERE n.subject = ?
            ORDER BY n.year DESC NULLS LAST, r.notice_id, r.row_number
            """,
            (subject,),
        ).fetchall()

        n = len(rows)
        total_exported += n

        notice_idxs = [notice_id_to_idx[r[0]] for r in rows]
        row_numbers = [int(r[1]) for r in rows]
        source_idxs = bytes(int(r[2]) for r in rows)
        award_levels = bytes(0 if r[8] is None else int(r[8]) for r in rows)
        region_ids = [0 if r[4] is None else region_map[r[4]] for r in rows]
        grade_ids = [0 if r[6] is None else grade_map[r[6]] for r in rows]
        result_ids = [0 if r[7] is None else result_map[r[7]] for r in rows]
        pa_ids = bytes(0 if r[11] is None else pa_map[r[11]] for r in rows)
        school_ids = [0 if r[5] is None else school_map[r[5]] for r in rows]
        name_ids = [0 if r[3] is None else name_map[r[3]] for r in rows]

        sc_idx: list[int] = []
        sc_val: list[float] = []
        rk_idx: list[int] = []
        rk_val: list[int] = []
        pc_idx: list[int] = []
        pc_val: list[str] = []

        for i, r in enumerate(rows):
            if r[9] is not None:
                sc_idx.append(i)
                sc_val.append(float(r[9]))
            if r[10] is not None:
                rk_idx.append(i)
                rk_val.append(int(r[10]))
            if r[12] is not None:
                pc_idx.append(i)
                pc_val.append(str(r[12]).replace("\n", " "))

        part = bytearray()
        part.extend(ODB_MAGIC)
        part.append(ODB_VERSION)
        part.append(1)  # kind = 1 (subject records)
        part.extend(struct.pack("<I", n))

        for encoded in (
            _delta_zigzag_uvarint_encode(notice_idxs),
            _delta_zigzag_uvarint_encode(row_numbers),
        ):
            part.extend(struct.pack("<I", len(encoded)))
            part.extend(encoded)

        part.extend(source_idxs)
        part.extend(award_levels)

        for encoded in (
            _delta_zigzag_uvarint_encode(region_ids),
            _delta_zigzag_uvarint_encode(grade_ids),
            _delta_zigzag_uvarint_encode(result_ids),
        ):
            part.extend(struct.pack("<I", len(encoded)))
            part.extend(encoded)

        part.extend(pa_ids)
        part.extend(_pack_byte_planes(school_ids, school_width))
        part.extend(_pack_byte_planes(name_ids, name_width))

        # Sparse score
        sc_idx_enc = _delta_uvarint_encode(sc_idx)
        part.extend(struct.pack("<II", len(sc_idx), len(sc_idx_enc)))
        part.extend(sc_idx_enc)
        if sc_val:
            part.extend(struct.pack(f"<{len(sc_val)}f", *sc_val))

        # Sparse rank
        rk_idx_enc = _delta_uvarint_encode(rk_idx)
        rk_val_enc = _delta_zigzag_uvarint_encode(rk_val)
        part.extend(struct.pack("<III", len(rk_idx), len(rk_idx_enc), len(rk_val_enc)))
        part.extend(rk_idx_enc)
        part.extend(rk_val_enc)

        # Sparse participant_code
        pc_idx_enc = _delta_uvarint_encode(pc_idx)
        pc_str_enc = "\n".join(pc_val).encode("utf-8")
        part.extend(struct.pack("<III", len(pc_idx), len(pc_idx_enc), len(pc_str_enc)))
        part.extend(pc_idx_enc)
        part.extend(pc_str_enc)

        out_file = bin_dir / f"records_{subject}.odb.gz"
        out_bytes = _write_odb_gz(out_file, bytes(part))
        subject_meta[subject] = {
            "parquetFile": f"bin/records_{subject}.odb.gz",
            "records": n,
            "bytes": out_bytes,
        }

    sqlite_total = sq.execute("SELECT COUNT(*) FROM records").fetchone()[0]
    sq.close()

    if sqlite_total != total_exported:
        raise RuntimeError(
            f"Row count mismatch: sqlite={sqlite_total} vs exported={total_exported}"
        )

    return subject_meta, dicts_meta


def export_meta(
    db_path: Path,
    meta_dir: Path,
    bin_dir: Path,
    subject_bin_meta: dict[str, dict[str, int | str]],
    dicts_meta: dict[str, int | str],
) -> None:
    meta_dir.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(f"file:{db_path.as_posix()}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row

    # 1. notices.json (all 736 notices with provenance & issue counts)
    notices_rows = con.execute(
        """
        SELECT
            n.id, n.url, n.title, n.subject, n.series, n.year, n.edition,
            n.stage, n.record_type, n.publisher, n.region, n.published_at,
            n.publication_status, n.status, n.row_count,
            COALESCE(
                (SELECT GROUP_CONCAT(DISTINCT ns.provenance)
                 FROM notice_sources ns WHERE ns.notice_id = n.id),
                ''
            ) AS provenances,
            (SELECT COUNT(*) FROM notice_sources ns WHERE ns.notice_id = n.id) AS source_count,
            (SELECT COUNT(*) FROM notice_issues ni WHERE ni.notice_id = n.id) AS issue_count
        FROM notices n
        ORDER BY n.year DESC NULLS LAST, n.subject, n.id DESC
        """
    ).fetchall()

    notices_list = [
        {
            "id": r["id"],
            "url": r["url"],
            "title": r["title"],
            "subject": r["subject"],
            "series": r["series"],
            "year": r["year"],
            "edition": r["edition"],
            "stage": r["stage"],
            "recordType": r["record_type"],
            "publisher": r["publisher"],
            "region": r["region"],
            "publishedAt": r["published_at"],
            "publicationStatus": r["publication_status"],
            "status": r["status"],
            "rowCount": r["row_count"],
            "provenances": [p for p in (r["provenances"] or "").split(",") if p],
            "sourceCount": r["source_count"],
            "issueCount": r["issue_count"],
        }
        for r in notices_rows
    ]
    (meta_dir / "notices.json").write_text(
        json.dumps(notices_list, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    # 2. schools.json (compact [[name, count, primary_region], ...])
    schools_rows = con.execute(
        """
        WITH school_region AS (
            SELECT school, region, COUNT(*) AS cnt
            FROM records
            WHERE school IS NOT NULL AND TRIM(school) <> ''
            GROUP BY school, region
        ),
        school_totals AS (
            SELECT school, SUM(cnt) AS total
            FROM school_region
            GROUP BY school
        ),
        primary_region AS (
            SELECT school, region
            FROM (
                SELECT school, region,
                       ROW_NUMBER() OVER (PARTITION BY school ORDER BY cnt DESC, region) AS rn
                FROM school_region
                WHERE region IS NOT NULL AND TRIM(region) <> ''
            )
            WHERE rn = 1
        )
        SELECT st.school, st.total, COALESCE(pr.region, '') AS region
        FROM school_totals st
        LEFT JOIN primary_region pr ON pr.school = st.school
        ORDER BY st.total DESC, st.school
        """
    ).fetchall()

    schools_list = [[r["school"], r["total"], r["region"]] for r in schools_rows]
    (meta_dir / "schools.json").write_text(
        json.dumps(schools_list, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    # 3. manifest.json (totals, facets, pre-aggregated stats, version hash)
    totals_row = con.execute(
        """
        SELECT
            (SELECT COUNT(*) FROM records) AS records,
            (SELECT COUNT(*) FROM notices) AS notices,
            (SELECT COUNT(*) FROM source_files) AS source_files,
            (SELECT COUNT(*) FROM notice_issues) AS issues,
            (SELECT COUNT(DISTINCT name) FROM records WHERE name IS NOT NULL AND TRIM(name) <> '') AS distinct_names,
            (SELECT COUNT(DISTINCT school) FROM records WHERE school IS NOT NULL AND TRIM(school) <> '') AS distinct_schools,
            (SELECT MIN(year) FROM notices WHERE year IS NOT NULL) AS min_year,
            (SELECT MAX(year) FROM notices WHERE year IS NOT NULL) AS max_year
        """
    ).fetchone()

    subject_rows = con.execute(
        """
        SELECT
            n.subject,
            COUNT(DISTINCT n.id) AS notice_count,
            MIN(n.year) AS min_year,
            MAX(n.year) AS max_year
        FROM notices n
        GROUP BY n.subject
        """
    ).fetchall()
    subj_lookup = {r["subject"]: r for r in subject_rows}

    subjects_summary = []
    for s in SUBJECTS:
        sr = subj_lookup.get(s)
        pm = subject_bin_meta[s]
        subjects_summary.append(
            {
                "id": s,
                "records": pm["records"],
                "notices": sr["notice_count"] if sr else 0,
                "minYear": sr["min_year"] if sr else None,
                "maxYear": sr["max_year"] if sr else None,
                "parquetFile": pm["parquetFile"],
                "bytes": pm["bytes"],
            }
        )

    def fetch_pairs(sql: str) -> list[list]:
        return [[r[0], r[1]] for r in con.execute(sql).fetchall()]

    facets = {
        "regions": fetch_pairs(
            """
            SELECT region, COUNT(*) AS cnt
            FROM records
            WHERE region IS NOT NULL AND TRIM(region) <> ''
            GROUP BY region
            ORDER BY cnt DESC
            """
        ),
        "series": fetch_pairs(
            """
            SELECT series, COUNT(*) AS cnt
            FROM notices
            WHERE series IS NOT NULL AND TRIM(series) <> ''
            GROUP BY series
            ORDER BY cnt DESC
            """
        ),
        "stages": fetch_pairs(
            """
            SELECT stage, COUNT(*) AS cnt
            FROM notices
            WHERE stage IS NOT NULL AND TRIM(stage) <> ''
            GROUP BY stage
            ORDER BY cnt DESC
            """
        ),
        "grades": fetch_pairs(
            """
            SELECT grade, COUNT(*) AS cnt
            FROM records
            WHERE grade IS NOT NULL AND TRIM(grade) <> ''
            GROUP BY grade
            ORDER BY cnt DESC
            LIMIT 40
            """
        ),
        "provenances": fetch_pairs(
            """
            SELECT provenance, SUM(row_count) AS cnt
            FROM notice_sources
            GROUP BY provenance
            ORDER BY cnt DESC
            """
        ),
        "publicationStatuses": fetch_pairs(
            """
            SELECT publication_status, COUNT(*) AS cnt
            FROM notices
            WHERE publication_status IS NOT NULL
            GROUP BY publication_status
            ORDER BY cnt DESC
            """
        ),
    }

    by_year_subject = [
        {"year": r[0], "subject": r[1], "records": r[2], "notices": r[3]}
        for r in con.execute(
            """
            SELECT n.year, n.subject, COUNT(*) AS records, COUNT(DISTINCT n.id) AS notices
            FROM records r
            JOIN notices n ON n.id = r.notice_id
            WHERE n.year IS NOT NULL
            GROUP BY n.year, n.subject
            ORDER BY n.year DESC, n.subject
            """
        ).fetchall()
    ]

    top_provinces = [
        {
            "region": r[0],
            "total": r[1],
            "award1": r[2],
            "award2": r[3],
            "award3": r[4],
        }
        for r in con.execute(
            """
            SELECT
                region,
                COUNT(*) AS total,
                SUM(CASE WHEN award_level = 1 THEN 1 ELSE 0 END) AS award1,
                SUM(CASE WHEN award_level = 2 THEN 1 ELSE 0 END) AS award2,
                SUM(CASE WHEN award_level = 3 THEN 1 ELSE 0 END) AS award3
            FROM records
            WHERE region IS NOT NULL AND TRIM(region) <> ''
            GROUP BY region
            ORDER BY total DESC
            LIMIT 35
            """
        ).fetchall()
    ]

    top_schools = [
        {
            "school": r[0],
            "region": r[1],
            "total": r[2],
            "award1": r[3],
            "subjects": r[4],
        }
        for r in con.execute(
            """
            SELECT
                r.school,
                MAX(r.region) AS region,
                COUNT(*) AS total,
                SUM(CASE WHEN r.award_level = 1 THEN 1 ELSE 0 END) AS award1,
                COUNT(DISTINCT n.subject) AS subjects
            FROM records r
            JOIN notices n ON n.id = r.notice_id
            WHERE r.school IS NOT NULL AND TRIM(r.school) <> ''
            GROUP BY r.school
            ORDER BY total DESC
            LIMIT 50
            """
        ).fetchall()
    ]

    issues = [
        {
            "id": r["id"],
            "noticeId": r["notice_id"],
            "noticeTitle": r["title"],
            "subject": r["subject"],
            "year": r["year"],
            "url": r["url"],
            "category": r["category"],
            "reason": r["reason"],
        }
        for r in con.execute(
            """
            SELECT ni.id, ni.notice_id, n.title, n.subject, n.year, ni.url, ni.category, ni.reason
            FROM notice_issues ni
            JOIN notices n ON n.id = ni.notice_id
            ORDER BY n.year DESC NULLS LAST, n.subject, ni.id
            """
        ).fetchall()
    ]

    con.close()

    bin_files = sorted(bin_dir.glob("*.odb.gz"))
    version = sha256_files(bin_files)
    total_bin_bytes = sum(p.stat().st_size for p in bin_files)

    manifest = {
        "version": version,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "totals": {
            "records": totals_row["records"],
            "notices": totals_row["notices"],
            "sourceFiles": totals_row["source_files"],
            "issues": totals_row["issues"],
            "distinctNames": totals_row["distinct_names"],
            "distinctSchools": totals_row["distinct_schools"],
            "minYear": totals_row["min_year"],
            "maxYear": totals_row["max_year"],
            "parquetBytes": total_bin_bytes,
            "dictsBytes": int(dicts_meta["bytes"]),
        },
        "subjects": subjects_summary,
        "facets": facets,
        "stats": {
            "byYearSubject": by_year_subject,
            "topProvinces": top_provinces,
            "topSchools": top_schools,
            "issues": issues,
        },
    }
    (meta_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )


REF_YEAR = 2026
DEFAULT_DECAY = 0.80
WORLD_OLYMPIADS = {"imo", "ipho", "icho", "ibo", "ioi"}
CONTINENTAL_OLYMPIADS = {"apho", "egmo", "imcho", "idpho"}
SPECIAL_SERIES = {"apio", "noi-winter-camp", "cts", "noi-girls"}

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
    "镇海中学": "镇海中学",
}

_CITY_PREFIX_RE = re.compile(r"^[\u4e00-\u9fa5]{2,3}[市区县]")
_PARENS_RE = re.compile(r"\([^)]*\)")
_GENERIC_SCHOOL_RE = re.compile(
    r"^(第?[一二三四五六七八九十百0-9]+(中|中学|中学校|高级中学|完全中学|初级中学|实验中学|外国语学校)"
    r"|实验中学|实验高级中学|高级中学|外国语学校|外国语中学|示范性高中|中学|附属中学|附中"
    r"|师范大学附属中学|师范大学附中|师范大学第一附属中学|师范大学第二附属中学|大学附属中学|大学附中|师大附中)$"
)


def normalize_school(raw: str | None) -> str:
    if not raw:
        return ""
    s = re.sub(r"\s+", "", raw.strip())
    s = s.replace("（", "(").replace("）", ")")
    s = _PARENS_RE.sub("", s)
    if s in SCHOOL_ALIAS_MAP:
        return SCHOOL_ALIAS_MAP[s]
    # Strip province prefix only if remainder is NOT generic (e.g. keep 河南省实验中学, strip 浙江省镇海中学)
    for p in PROVINCE_PREFIXES:
        if s.startswith(p) and len(s) - len(p) >= 3:
            rem = s[len(p):]
            if not _GENERIC_SCHOOL_RE.match(rem):
                s = rem
            break
    if s in SCHOOL_ALIAS_MAP:
        return SCHOOL_ALIAS_MAP[s]
    # Strip city/district prefix ONLY if remainder is NOT generic (keep 天津市第一中学, strip 宁波市镇海中学 -> 镇海中学)
    m = _CITY_PREFIX_RE.match(s)
    if m and len(s) - len(m.group(0)) >= 3:
        rem = s[len(m.group(0)):]
        if not _GENERIC_SCHOOL_RE.match(rem):
            s = rem
    # Normalize "市第" -> "第" (e.g. 成都市第七中学 == 成都第七中学, 杭州市第二中学 == 杭州第二中学)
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


def compute_base_points(series: str | None, stage: str | None, award_level: int | None) -> float:
    ser = (series or "").lower()
    stg = (stage or "").lower()
    if ser in WORLD_OLYMPIADS:
        return {1: 300.0, 2: 220.0, 3: 160.0}.get(award_level, 100.0)
    if ser in CONTINENTAL_OLYMPIADS:
        return {1: 150.0, 2: 110.0, 3: 80.0}.get(award_level, 50.0)
    if stg == "selection":
        return 140.0
    if stg in ("national", "national_final"):
        return {1: 100.0, 2: 65.0, 3: 40.0}.get(award_level, 20.0)
    if ser in SPECIAL_SERIES or stg == "special":
        return {1: 45.0, 2: 28.0, 3: 16.0}.get(award_level, 8.0)
    if ser == "csp-j-s":
        return {1: 10.0, 2: 4.0, 3: 1.5}.get(award_level, 0.5)
    if stg in ("regional", "league"):
        return {1: 25.0, 2: 10.0, 3: 4.0}.get(award_level, 2.0)
    return {1: 15.0, 2: 8.0, 3: 3.0}.get(award_level, 1.0)


def award_priority_label(series: str | None, stage: str | None, award_level: int | None) -> tuple[int, str]:
    ser = (series or "").upper()
    stg = (stage or "").lower()
    if (series or "").lower() in WORLD_OLYMPIADS:
        lvl = {1: "金牌", 2: "银牌", 3: "铜牌"}.get(award_level, "国家队")
        return (1000 + (4 - (award_level or 4)) * 10, f"{ser} {lvl}")
    if (series or "").lower() in CONTINENTAL_OLYMPIADS:
        lvl = {1: "金牌", 2: "银牌", 3: "铜牌"}.get(award_level, "代表队")
        return (800 + (4 - (award_level or 4)) * 10, f"{ser} {lvl}")
    if stg == "selection":
        return (750, "国家集训队")
    if stg in ("national", "national_final"):
        lvl = {1: "金牌/一等", 2: "银牌/二等", 3: "铜牌/三等"}.get(award_level, "决赛")
        return (600 + (4 - (award_level or 4)) * 10, f"{ser or '全国决赛'} {lvl}")
    if (series or "").lower() in SPECIAL_SERIES or stg == "special":
        lvl = {1: "一等/金", 2: "二等/银", 3: "三等/铜"}.get(award_level, "专项赛")
        return (400 + (4 - (award_level or 4)) * 10, f"{ser or '专项赛'} {lvl}")
    if stg in ("regional", "league") and (series or "").lower() != "csp-j-s":
        lvl = {1: "省一", 2: "省二", 3: "省三"}.get(award_level, "省级")
        return (200 + (4 - (award_level or 4)) * 10, f"{ser or '联赛'} {lvl}")
    return (100, ser or "认证")


def export_rankings(db_path: Path, meta_dir: Path) -> None:
    """Compute historical total & post-retirement decayed scores for individuals and schools."""
    meta_dir.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(f"file:{db_path.as_posix()}?mode=ro", uri=True)

    # Fetch all records with name + notice metadata
    cur = con.execute(
        """
        SELECT
            r.name, r.region, r.school, r.grade, r.award_level,
            n.subject, n.year, n.series, n.stage
        FROM records AS r
        JOIN notices AS n ON n.id = r.notice_id
        WHERE n.year IS NOT NULL
        """
    )

    # Group by (name, region, norm_school) -> split on >6 year gaps -> high-confidence merge within same name
    # Store tuples: (year, subject, series, stage, award_level, grade, raw_school, region)
    by_name: dict[str, list[tuple]] = defaultdict(list)
    school_raw_counts: dict[str, Counter[str]] = defaultdict(Counter)
    school_region_counts: dict[str, Counter[str]] = defaultdict(Counter)

    for name, region, school, grade, award_level, subject, year, series, stage in cur:
        raw_school = (school or "").strip()
        norm_school = normalize_school(raw_school)
        reg = (region or "").strip()
        if norm_school:
            school_raw_counts[norm_school][raw_school] += 1
            if reg:
                school_region_counts[norm_school][reg] += 1
        nm = (name or "").strip()
        if nm:
            by_name[nm].append((year, subject, series, stage, award_level, grade, raw_school, norm_school, reg))

    con.close()

    # School aggregators (keyed by norm_school)
    # Track per-school: total, by_retire_year, by_subject, counts, active/total students
    school_stats: dict[str, dict] = {}
    person_entries: list[dict] = []

    def get_school_entry(ns: str) -> dict:
        entry = school_stats.get(ns)
        if entry is None:
            display = school_raw_counts[ns].most_common(1)[0][0] if school_raw_counts[ns] else ns
            primary_reg = school_region_counts[ns].most_common(1)[0][0] if school_region_counts[ns] else ""
            entry = {
                "norm": ns,
                "school": display,
                "aliases": [k for k, _ in school_raw_counts[ns].most_common(8)],
                "region": primary_reg,
                "totalScore": 0.0,
                "decayedScore": 0.0,
                "byRetireYear": defaultdict(float),
                "bySubject": defaultdict(float),
                "bySubjectDecayed": defaultdict(float),
                "intlGold": 0,
                "selectionCount": 0,
                "nationalGold": 0,
                "regionalFirst": 0,
                "studentCount": 0,
                "activeStudents": 0,
            }
            school_stats[ns] = entry
        return entry

    for name, rows in by_name.items():
        # Step 1: group by (reg, norm_school) and split on >6y gap
        buckets: dict[tuple[str, str], list[tuple]] = defaultdict(list)
        for row in rows:
            buckets[(row[8], row[7])].append(row)

        base_clusters: list[dict] = []
        for (reg, ns), list_rows in buckets.items():
            list_rows.sort(key=lambda x: x[0])
            subs: list[list[tuple]] = []
            for r in list_rows:
                if not subs or r[0] - subs[-1][-1][0] > 6:
                    subs.append([r])
                else:
                    subs[-1].append(r)
            for srows in subs:
                years = [r[0] for r in srows]
                cohorts = [c for r in srows if (c := estimate_cohort(r[0], r[5])) is not None]
                base_clusters.append(
                    {
                        "reg": reg,
                        "ns": ns,
                        "min_y": min(years),
                        "max_y": max(years),
                        "cohort": round(sum(cohorts) / len(cohorts)) if cohorts else None,
                        "subjects": {r[1] for r in srows},
                        "rows": srows,
                    }
                )

        # Step 2: high-confidence Union-Find merge within same name
        n_c = len(base_clusters)
        if n_c > 1:
            parent = list(range(n_c))

            def find(i: int) -> int:
                while parent[i] != i:
                    parent[i] = parent[parent[i]]
                    i = parent[i]
                return i

            for i in range(n_c):
                a = base_clusters[i]
                for j in range(i + 1, n_c):
                    b = base_clusters[j]
                    ri, rj = find(i), find(j)
                    if ri == rj:
                        continue
                    if max(a["max_y"], b["max_y"]) - min(a["min_y"], b["min_y"]) > 6:
                        continue
                    same_reg = bool(a["reg"] and b["reg"] and a["reg"] == b["reg"])
                    one_missing_reg = not a["reg"] or not b["reg"]
                    same_ns = bool(a["ns"] and b["ns"] and a["ns"] == b["ns"])
                    if same_ns and (same_reg or one_missing_reg):
                        parent[rj] = ri
                        continue
                    if not same_reg:
                        continue
                    ca, cb = a["cohort"], b["cohort"]
                    if ca is not None and cb is not None:
                        if abs(ca - cb) <= 1:
                            parent[rj] = ri
                        continue
                    gap = max(0, max(a["min_y"], b["min_y"]) - min(a["max_y"], b["max_y"]))
                    if gap <= 1 and (a["subjects"] & b["subjects"]):
                        parent[rj] = ri

            merged_map: dict[int, list[tuple]] = defaultdict(list)
            for i in range(n_c):
                merged_map[find(i)].extend(base_clusters[i]["rows"])
            person_row_groups = list(merged_map.values())
        else:
            person_row_groups = [base_clusters[0]["rows"]]

        # Step 3: Score each merged person & attribute deduplicated points to their schools
        for prows in person_row_groups:
            years = [r[0] for r in prows]
            min_y, max_y = min(years), max(years)
            cohorts = [c for r in prows if (c := estimate_cohort(r[0], r[5])) is not None]
            # Graduation year = retire_year (capped to max_y if they competed after estimated cohort)
            est_cohort = round(sum(cohorts) / len(cohorts)) if cohorts else None
            retire_year = max(est_cohort, max_y) if est_cohort is not None else max_y
            retired_years = max(0, REF_YEAR - retire_year)
            decay_factor = DEFAULT_DECAY ** retired_years

            # Deduplicate per (subject, year, series, stage) taking max base_points
            dedup: dict[tuple, tuple[float, tuple]] = {}
            for r in prows:
                year, subject, series, stage, award_level, grade, raw_school, ns, reg = r
                pts = compute_base_points(series, stage, award_level)
                dkey = (subject, year, series or "", stage or "")
                prev = dedup.get(dkey)
                if prev is None or pts > prev[0]:
                    dedup[dkey] = (pts, r)

            total_pts = 0.0
            by_subj: dict[str, float] = defaultdict(float)
            intl_gold = 0
            selection_cnt = 0
            nat_gold = 0
            reg_first = 0
            best_prio = (-1, "")
            schools_seen_by_year: dict[str, int] = {}
            school_raw_for_person: dict[str, str] = {}
            reg_counter: Counter[str] = Counter()
            person_schools_credited: set[str] = set()

            for pts, r in dedup.values():
                year, subject, series, stage, award_level, grade, raw_school, ns, reg = r
                total_pts += pts
                by_subj[subject] += pts
                if reg:
                    reg_counter[reg] += 1
                ser = (series or "").lower()
                stg = (stage or "").lower()
                if ser in WORLD_OLYMPIADS and award_level == 1:
                    intl_gold += 1
                if stg == "selection":
                    selection_cnt += 1
                if stg in ("national", "national_final") and award_level == 1:
                    nat_gold += 1
                if stg in ("regional", "league") and ser != "csp-j-s" and award_level == 1:
                    reg_first += 1

                prio = award_priority_label(series, stage, award_level)
                if prio[0] > best_prio[0]:
                    best_prio = prio

                if ns:
                    if ns not in schools_seen_by_year or year < schools_seen_by_year[ns]:
                        schools_seen_by_year[ns] = year
                    if raw_school and (ns not in school_raw_for_person or len(raw_school) > len(school_raw_for_person[ns])):
                        school_raw_for_person[ns] = raw_school

                    se = get_school_entry(ns)
                    se["totalScore"] += pts
                    se["decayedScore"] += pts * decay_factor
                    se["byRetireYear"][str(retire_year)] += pts
                    se["bySubject"][subject] += pts
                    se["bySubjectDecayed"][subject] += pts * decay_factor
                    if ser in WORLD_OLYMPIADS and award_level == 1:
                        se["intlGold"] += 1
                    if stg == "selection":
                        se["selectionCount"] += 1
                    if stg in ("national", "national_final") and award_level == 1:
                        se["nationalGold"] += 1
                    if stg in ("regional", "league") and ser != "csp-j-s" and award_level == 1:
                        se["regionalFirst"] += 1
                    person_schools_credited.add(ns)

            for ns in person_schools_credited:
                se = get_school_entry(ns)
                se["studentCount"] += 1
                if retired_years == 0:
                    se["activeStudents"] += 1

            # Keep candidates with meaningful points (>= 40) for personal leaderboard sorting
            if total_pts >= 40.0:
                ordered_schools = [
                    school_raw_for_person.get(ns, ns)
                    for ns, _ in sorted(schools_seen_by_year.items(), key=lambda kv: kv[1])
                ]
                primary_reg = reg_counter.most_common(1)[0][0] if reg_counter else ""
                person_entries.append(
                    {
                        "name": name,
                        "region": primary_reg,
                        "schools": ordered_schools or ["未注明学校"],
                        "subjects": sorted(by_subj.keys()),
                        "minYear": min_y,
                        "maxYear": max_y,
                        "retireYear": retire_year,
                        "retiredYears": retired_years,
                        "isActive": retired_years == 0,
                        "totalScore": round(total_pts, 1),
                        "decayedScore": round(total_pts * decay_factor, 1),
                        "bySubject": {k: round(v, 1) for k, v in by_subj.items()},
                        "intlGold": intl_gold,
                        "selectionCount": selection_cnt,
                        "nationalGold": nat_gold,
                        "regionalFirst": reg_first,
                        "topAward": best_prio[1],
                        "eventCount": len(dedup),
                    }
                )

    # Select top schools (union of Top 200 by total, Top 200 by decayed, and Top 60 per subject)
    all_schools = list(school_stats.values())
    selected_school_keys: set[str] = set()
    for s in sorted(all_schools, key=lambda x: x["totalScore"], reverse=True)[:200]:
        selected_school_keys.add(s["norm"])
    for s in sorted(all_schools, key=lambda x: x["decayedScore"], reverse=True)[:200]:
        selected_school_keys.add(s["norm"])
    for subj in SUBJECTS:
        for s in sorted(all_schools, key=lambda x: x["bySubject"].get(subj, 0.0), reverse=True)[:60]:
            if s["bySubject"].get(subj, 0.0) > 0:
                selected_school_keys.add(s["norm"])

    schools_out = []
    for key in selected_school_keys:
        s = school_stats[key]
        schools_out.append(
            {
                "school": s["school"],
                "aliases": s["aliases"],
                "region": s["region"],
                "totalScore": round(s["totalScore"], 1),
                "decayedScore": round(s["decayedScore"], 1),
                "byRetireYear": {
                    y: round(v, 1) for y, v in sorted(s["byRetireYear"].items()) if v >= 0.5
                },
                "bySubject": {k: round(v, 1) for k, v in s["bySubject"].items() if v >= 0.5},
                "bySubjectDecayed": {
                    k: round(v, 1) for k, v in s["bySubjectDecayed"].items() if v >= 0.5
                },
                "intlGold": s["intlGold"],
                "selectionCount": s["selectionCount"],
                "nationalGold": s["nationalGold"],
                "regionalFirst": s["regionalFirst"],
                "studentCount": s["studentCount"],
                "activeStudents": s["activeStudents"],
            }
        )
    schools_out.sort(key=lambda x: x["decayedScore"], reverse=True)

    # Select top persons (union of Top 200 by total, Top 200 by decayed, and Top 60 per subject)
    selected_person_idxs: set[int] = set()
    for idx in sorted(range(len(person_entries)), key=lambda i: person_entries[i]["totalScore"], reverse=True)[:200]:
        selected_person_idxs.add(idx)
    for idx in sorted(range(len(person_entries)), key=lambda i: person_entries[i]["decayedScore"], reverse=True)[:200]:
        selected_person_idxs.add(idx)
    for subj in SUBJECTS:
        for idx in sorted(
            range(len(person_entries)),
            key=lambda i: person_entries[i]["bySubject"].get(subj, 0.0),
            reverse=True,
        )[:60]:
            if person_entries[idx]["bySubject"].get(subj, 0.0) > 0:
                selected_person_idxs.add(idx)

    persons_out = [person_entries[i] for i in selected_person_idxs]
    persons_out.sort(key=lambda x: x["decayedScore"], reverse=True)

    rankings_payload = {
        "refYear": REF_YEAR,
        "defaultDecay": DEFAULT_DECAY,
        "schools": schools_out,
        "persons": persons_out,
    }
    (meta_dir / "rankings.json").write_text(
        json.dumps(rankings_payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    print(
        f"Rankings computed: {len(schools_out)} schools, {len(persons_out)} persons "
        f"(refYear={REF_YEAR}, defaultDecay={DEFAULT_DECAY})"
    )


def verify_output(out_dir: Path) -> None:
    files = [p for p in out_dir.rglob("*") if p.is_file()]
    oversized = [p for p in files if p.stat().st_size > MAX_PAGES_FILE_BYTES]
    if oversized:
        raise RuntimeError(
            "Files exceed Cloudflare Pages 25 MiB limit: "
            + ", ".join(f"{p.name} ({p.stat().st_size / 1048576:.2f} MiB)" for p in oversized)
        )
    total_bytes = sum(p.stat().st_size for p in files)
    print(f"Export verified: {len(files)} files, {total_bytes / 1048576:.2f} MiB total")
    for p in sorted(files):
        rel = p.relative_to(out_dir)
        print(f"  {rel.as_posix():40s} {p.stat().st_size / 1048576:6.2f} MiB")


def main() -> None:
    parser = argparse.ArgumentParser(description="Export OlympiadDatabase static web assets.")
    parser.add_argument("--db", type=Path, default=DEFAULT_DB)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUT)
    parser.add_argument(
        "--rankings-only",
        action="store_true",
        help="Only recompute meta/rankings.json without re-exporting Parquet.",
    )
    args = parser.parse_args()

    if not args.db.exists():
        raise SystemExit(f"SQLite database not found: {args.db}")

    out_dir = args.output
    out_dir.mkdir(parents=True, exist_ok=True)
    bin_dir = out_dir / "bin"
    meta_dir = out_dir / "meta"

    if not args.rankings_only:
        subject_meta, dicts_meta = export_columnar_bin(args.db, bin_dir)
        export_meta(args.db, meta_dir, bin_dir, subject_meta, dicts_meta)
    export_rankings(args.db, meta_dir)
    verify_output(out_dir)


if __name__ == "__main__":
    main()
