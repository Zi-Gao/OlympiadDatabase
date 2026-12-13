"""Export olympiads.sqlite3 to ultra-compact columnar binary (.odb.gz) & JSON assets."""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import math
import re
import sqlite3
import statistics
import struct
import subprocess
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

from entity_resolution import estimate_cohort, normalize_school

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DB = ROOT / "olympiads.sqlite3"
DEFAULT_OUT = ROOT / "web" / "public" / "data"
SUBJECTS = ("math", "physics", "chemistry", "biology", "informatics")
MAX_PAGES_FILE_BYTES = 25 * 1024 * 1024  # Cloudflare Pages 25 MiB single-file limit
ODB_MAGIC = b"ODB1"
ODB_VERSION = 4


def get_git_commit() -> str | None:
    """Return the short Git commit hash for ROOT, or None if unavailable."""
    try:
        out = subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=ROOT,
            stderr=subprocess.DEVNULL,
            text=True,
        )
        commit = out.strip()
        return commit or None
    except (OSError, subprocess.CalledProcessError):
        return None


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

    sfm_rows = [
        list(r)
        for r in sq.execute(
            "SELECT source_file_id, mirror_file_id FROM source_file_mirrors ORDER BY source_file_id, mirror_file_id"
        ).fetchall()
    ]

    ce_rows = [
        list(r)
        for r in sq.execute(
            "SELECT id, subject, source, reason FROM catalog_errors ORDER BY id"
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

    # Verify records.name == persons.name invariant (when name is non-null)
    name_mismatch = sq.execute(
        """
        SELECT COUNT(*) FROM records r
        LEFT JOIN persons p ON p.id = r.person_id
        WHERE r.name IS NOT NULL AND (p.id IS NULL OR r.name <> p.name)
        """
    ).fetchone()[0]
    if name_mismatch != 0:
        raise RuntimeError(
            f"Invariant violated: {name_mismatch} records have non-null name != persons.name"
        )

    # Verify (school, region) -> school_id functional dependency invariant
    school_fd_conflicts = sq.execute(
        """
        SELECT COUNT(*) FROM (
            SELECT school, COALESCE(region, '')
            FROM records
            WHERE school IS NOT NULL
            GROUP BY school, COALESCE(region, '')
            HAVING COUNT(DISTINCT school_id) > 1
        )
        """
    ).fetchone()[0]
    if school_fd_conflicts != 0:
        raise RuntimeError(
            f"Invariant violated: {school_fd_conflicts} (school, region) pairs map to multiple school_ids"
        )
    null_school_entity = sq.execute(
        "SELECT COUNT(*) FROM records WHERE school IS NULL AND school_id IS NOT NULL"
    ).fetchone()[0]
    if null_school_entity != 0:
        raise RuntimeError(
            f"Invariant violated: {null_school_entity} records have NULL school but non-null school_id"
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

    # Load deterministic entity tables (1-based index matching schools.id / persons.id)
    schools_table_rows = sq.execute(
        "SELECT id, uid, uid_int, canonical_name, norm_name, region, aliases_json, record_count FROM schools ORDER BY id"
    ).fetchall()
    school_uid_ints = [int(r[2]) for r in schools_table_rows]
    # Compact schoolsMeta: [canonical_dict_id_or_str, norm_name, region_id, record_count, alias_dict_ids_or_strs]
    # (id = 1-based index, uid = derived from school_uid_ints, schoolEntities = derived in JS)
    schools_meta = []
    for r in schools_table_rows:
        canon = r[3]
        canon_ref = school_map.get(canon, canon)
        reg_ref = region_map.get(r[5], r[5]) if r[5] is not None else 0
        aliases_raw = json.loads(r[6])
        alias_refs = [school_map.get(a, a) for a in aliases_raw]
        schools_meta.append([canon_ref, r[4], reg_ref, int(r[7]), alias_refs])

    # Build (school_dict_id, region_id) -> school_entity_id lossless lookup
    # Eliminates redundant school_entity_ids column from all 5 subject partitions!
    school_pair_counts: dict[int, Counter[int]] = defaultdict(Counter)
    school_pair_map: dict[tuple[int, int], int] = {}
    for sch_str, reg_str, sid, cnt in sq.execute(
        """
        SELECT school, region, school_id, COUNT(*) AS cnt
        FROM records
        WHERE school IS NOT NULL AND school_id IS NOT NULL
        GROUP BY school, region, school_id
        """
    ).fetchall():
        s_dict_id = school_map[sch_str]
        r_dict_id = region_map[reg_str] if reg_str is not None else 0
        sid_int = int(sid)
        school_pair_counts[s_dict_id][sid_int] += int(cnt)
        school_pair_map[(s_dict_id, r_dict_id)] = sid_int

    school_dict_to_entity_id = [0] * len(schools)
    for s_dict_id, ctr in school_pair_counts.items():
        school_dict_to_entity_id[s_dict_id - 1] = ctr.most_common(1)[0][0]

    school_region_overrides: list[list[int]] = []
    for (s_dict_id, r_dict_id), sid_int in sorted(school_pair_map.items()):
        if sid_int != school_dict_to_entity_id[s_dict_id - 1]:
            school_region_overrides.append([s_dict_id, r_dict_id, sid_int])

    named_person_ids = {
        int(r[0])
        for r in sq.execute(
            "SELECT DISTINCT person_id FROM records WHERE name IS NOT NULL AND person_id IS NOT NULL"
        ).fetchall()
    }
    person_uid_ints: list[int] = []
    person_name_ids: list[int] = []
    person_cohort_offsets = bytearray()
    for pid, uid_int, pname, pcohort in sq.execute(
        "SELECT id, uid_int, name, cohort FROM persons ORDER BY id"
    ).fetchall():
        person_uid_ints.append(int(uid_int))
        person_name_ids.append(name_map[pname] if pid in named_person_ids else 0)
        if pcohort is None:
            person_cohort_offsets.append(0)
        else:
            off = int(pcohort) - 1900
            person_cohort_offsets.append(max(1, min(255, off)))

    rankings_payload, scoring_rules_extra = compute_rankings(sq)

    school_width = 2 if len(schools) <= 0xFFFF else 3
    name_width = 2 if len(names) <= 0xFFFF else 3
    school_entity_width = 2 if len(school_uid_ints) <= 0xFFFF else 3
    person_entity_width = 2 if len(person_uid_ints) <= 0xFFFF else 3

    # 3. Write bin/dicts.odb.gz
    dims_json = json.dumps(
        {
            "notices": [list(r) for r in notices_rows],
            "sourceFiles": [list(r) for r in sf_rows],
            "noticeSources": ns_rows,
            "noticeIssues": ni_rows,
            "sourceFileMirrors": sfm_rows,
            "catalogErrors": ce_rows,
            "schoolsMeta": schools_meta,
            "schoolRegionOverrides": school_region_overrides,
            "rankings": rankings_payload,
            "scoringRules": {
                "refYear": REF_YEAR,
                "defaultDecay": DEFAULT_DECAY,
                "worldOlympiads": sorted(WORLD_OLYMPIADS),
                "continentalOlympiads": sorted(CONTINENTAL_OLYMPIADS),
                "specialSeries": sorted(SPECIAL_SERIES),
                **scoring_rules_extra,
            },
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

    # ODB v2+: entity UID tables (u32 count + packed little-endian u32 uid_ints)
    dict_payload.extend(struct.pack("<I", len(school_uid_ints)))
    if school_uid_ints:
        dict_payload.extend(struct.pack(f"<{len(school_uid_ints)}I", *school_uid_ints))
    dict_payload.extend(struct.pack("<I", len(person_uid_ints)))
    if person_uid_ints:
        dict_payload.extend(struct.pack(f"<{len(person_uid_ints)}I", *person_uid_ints))

    # ODB v4: person_name_ids + 1-byte cohort offsets (cohort - 1900) + school_dict_to_entity_id
    # (other persons columns are derived losslessly from records in sqlWorker.ts)
    dict_payload.extend(_pack_byte_planes(person_name_ids, name_width))
    dict_payload.extend(person_cohort_offsets)
    dict_payload.extend(_pack_byte_planes(school_dict_to_entity_id, school_entity_width))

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
                r.participant_code,
                r.school_id,
                r.person_id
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
        school_entity_ids = [0 if r[13] is None else int(r[13]) for r in rows]
        person_entity_ids = [0 if r[14] is None else int(r[14]) for r in rows]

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
        # ODB v3: name_ids omitted here; derived from person_entity_ids -> person_name_ids in dicts.odb.gz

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

        # ODB v4: school_entity_ids omitted (derived losslessly from (school_id, region_id));
        # only person_entity_ids is stored per record
        part.extend(_pack_byte_planes(person_entity_ids, person_entity_width))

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
    # Remove legacy redundant JSON files now bundled inside dicts.odb.gz
    for stale in ("notices.json", "schools.json", "rankings.json"):
        stale_path = meta_dir / stale
        if stale_path.exists():
            stale_path.unlink()

    con = sqlite3.connect(f"file:{db_path.as_posix()}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row

    # manifest.json (totals, facets, pre-aggregated stats, version hash)
    totals_row = con.execute(
        """
        SELECT
            (SELECT COUNT(*) FROM records) AS records,
            (SELECT COUNT(*) FROM notices) AS notices,
            (SELECT COUNT(*) FROM source_files) AS source_files,
            (SELECT COUNT(*) FROM notice_issues) AS issues,
            (SELECT COUNT(DISTINCT name) FROM records WHERE name IS NOT NULL AND TRIM(name) <> '') AS distinct_names,
            (SELECT COUNT(*) FROM schools) AS distinct_schools,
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
                s.canonical_name,
                COALESCE(s.region, '') AS region,
                COUNT(*) AS total,
                SUM(CASE WHEN r.award_level = 1 THEN 1 ELSE 0 END) AS award1,
                COUNT(DISTINCT n.subject) AS subjects
            FROM records r
            JOIN schools s ON s.id = r.school_id
            JOIN notices n ON n.id = r.notice_id
            GROUP BY s.id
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
        "gitCommit": get_git_commit(),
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

# First-principles geometric-mean cohort pool: N_blend = sqrt(N_0 * N_subject)
N_0 = 150000.0
N_SUBJECT: dict[str, float] = {
    "math": 150000.0,
    "physics": 200000.0,
    "chemistry": 100000.0,
    "biology": 60000.0,
    "informatics": 120000.0,
}
MAINLINE_NATIONAL: dict[str, tuple[str, str]] = {
    "math": ("cmo", "national"),
    "physics": ("cpho", "national"),
    "chemistry": ("ccho", "national"),
    "biology": ("cnbo", "national"),
    "informatics": ("noi", "national"),
}
MAINLINE_REGIONAL = {"math-league", "cpho", "ccho", "chsbo", "noip", "csp-s", "csp-j"}


def _event_key_str(ev: tuple[str, str, str, int]) -> str:
    return f"{ev[0]}|{ev[1]}|{ev[2]}|{ev[3]}"


def _build_scoring_model(
    by_person: dict[int, list[tuple]],
) -> tuple[
    dict[tuple[str, str, str, int], float],
    dict[tuple[str, str, str, int], float],
    dict[tuple[tuple[str, str, str, int], tuple[str, str, str, int]], float],
    dict[tuple[tuple[str, str, str, int], tuple[str, str, str, int]], float],
    dict,
]:
    """Build empirical first-principles scoring tables from resolved person records.

    1. Effective pool: N_eff(S) = r_attend(S) * sqrt(N_0 * N_subject)
    2. Cumulative tail self-information: I(e) = -log2(K_cum(e) / N_eff(S))
    3. Symmetric same-year & cross-year overlap coefficient:
       ov(A, B) = max(P(B|A), P(A|B)) = |A ∩ B| / min(|A|, |B|)
    """
    mainline_pids: dict[tuple[str, int], set[int]] = defaultdict(set)
    contest_pids: dict[tuple[str, str, str, int], set[int]] = defaultdict(set)
    by_ss_lvl_yr: dict[tuple[tuple[str, str, str], int], dict[int, int]] = defaultdict(lambda: defaultdict(int))
    ss_levels: dict[tuple[str, str, str], set[int]] = defaultdict(set)

    for pid, prows in by_person.items():
        for year, subject, series, stage, award_level, *_ in prows:
            ser = (series or "").lower()
            stg = (stage or "").lower()
            lvl = int(award_level or 0)
            ss = (subject, ser, stg)
            by_ss_lvl_yr[(ss, lvl)][year] += 1
            ss_levels[ss].add(lvl)
            if 2018 <= year <= 2025:
                if (ser, stg) == MAINLINE_NATIONAL.get(subject):
                    mainline_pids[(subject, year)].add(pid)
                contest_pids[(subject, ser, stg, year)].add(pid)

    r_attend: dict[tuple[str, str, str], float] = {}
    for ss in ss_levels:
        sub, ser, stg = ss
        if (
            ser in WORLD_OLYMPIADS
            or stg in ("selection", "national", "national_final")
            or (ser, stg) == MAINLINE_NATIONAL.get(sub)
            or (stg in ("regional", "league") and ser in MAINLINE_REGIONAL)
        ):
            r_attend[ss] = 1.0
            continue
        rates = []
        for yr in range(2018, 2026):
            mp = mainline_pids.get((sub, yr))
            cp = contest_pids.get((sub, ser, stg, yr))
            if mp and cp:
                rates.append(len(mp & cp) / len(mp))
        r_attend[ss] = min(1.0, max(0.05, statistics.median(rates))) if rates else 1.0

    k_raw: dict[tuple[tuple[str, str, str], int], float] = {}
    for (ss, lvl), yr_counts in by_ss_lvl_yr.items():
        recent = [c for y, c in yr_counts.items() if 2020 <= y <= 2025]
        vals = recent if len(recent) >= 2 else list(yr_counts.values())
        k_raw[(ss, lvl)] = max(1.0, float(statistics.median(vals)))

    info_event: dict[tuple[str, str, str, int], float] = {}
    p_base: dict[tuple[str, str, str, int], float] = {}
    for ss, lvls in ss_levels.items():
        sub, ser, stg = ss
        n_sub = N_SUBJECT.get(sub, N_0)
        n_blend = math.sqrt(N_0 * n_sub)
        n_eff = r_attend[ss] * n_blend
        ordered_lvls = [l for l in (1, 2, 3) if l in lvls]
        if 0 in lvls:
            ordered_lvls.append(0)
        for l in sorted(lvls):
            if l not in ordered_lvls:
                ordered_lvls.append(l)
        running = 0.0
        for l in ordered_lvls:
            running += k_raw[(ss, l)]
            ev = (sub, ser, stg, l)
            p_eff = min(0.99, running / n_eff)
            p_base[ev] = p_eff
            info_event[ev] = max(0.1, -math.log2(p_eff))

    # Empirical same-year & cross-year co-occurrences
    same_cnt: dict[tuple[str, str, str, int], int] = defaultdict(int)
    same_pair: dict[tuple[tuple[str, str, str, int], tuple[str, str, str, int]], int] = defaultdict(int)
    cross_cnt: dict[tuple[str, str, str, int], int] = defaultdict(int)
    cross_pair: dict[tuple[tuple[str, str, str, int], tuple[str, str, str, int]], int] = defaultdict(int)

    for pid, prows in by_person.items():
        by_sub_yr: dict[str, dict[int, dict[tuple[str, str], tuple[str, str, str, int]]]] = defaultdict(
            lambda: defaultdict(dict)
        )
        for year, subject, series, stage, award_level, *_ in prows:
            ser = (series or "").lower()
            stg = (stage or "").lower()
            lvl = int(award_level or 0)
            ev = (subject, ser, stg, lvl)
            ss = (ser, stg)
            prev = by_sub_yr[subject][year].get(ss)
            if prev is None or info_event[ev] > info_event[prev]:
                by_sub_yr[subject][year][ss] = ev

        for sub, yr_map in by_sub_yr.items():
            for yr, ss_map in yr_map.items():
                evs = list(ss_map.values())
                for e1 in evs:
                    same_cnt[e1] += 1
                for i in range(len(evs)):
                    for j in range(i + 1, len(evs)):
                        a, b = evs[i], evs[j]
                        if a > b:
                            a, b = b, a
                        same_pair[(a, b)] += 1

            yrs = sorted(yr_map.keys())
            if len(yrs) >= 2:
                for idx, y1 in enumerate(yrs[:-1]):
                    evs1 = list(yr_map[y1].values())
                    later: set[tuple[str, str, str, int]] = set()
                    for y2 in yrs[idx + 1 :]:
                        later.update(yr_map[y2].values())
                    for a in evs1:
                        cross_cnt[a] += 1
                        for b in later:
                            cross_pair[(a, b)] += 1

    # Precompute symmetric overlap tables (only storing pairs with meaningful overlap >= 0.08)
    same_ov: dict[tuple[tuple[str, str, str, int], tuple[str, str, str, int]], float] = {}
    for (a, b), cab in same_pair.items():
        m = min(same_cnt[a], same_cnt[b])
        if m < 5:
            continue
        p_prior = max(p_base[a], p_base[b])
        ov_emp = cab / m
        w = m / (m + 10.0)
        val = min(0.999, max(p_prior, w * ov_emp + (1.0 - w) * p_prior))
        if val >= 0.08:
            same_ov[(a, b)] = val

    cross_ov: dict[tuple[tuple[str, str, str, int], tuple[str, str, str, int]], float] = {}
    cross_keys: set[tuple[tuple[str, str, str, int], tuple[str, str, str, int]]] = set()
    for a, b in cross_pair:
        cross_keys.add((a, b) if a <= b else (b, a))
    for a, b in cross_keys:
        p_prior = max(p_base[a], p_base[b])
        best = p_prior
        for x, y in ((a, b), (b, a)):
            cx = cross_cnt[x]
            if cx >= 5:
                p_emp = cross_pair.get((x, y), 0) / cx
                w = cx / (cx + 10.0)
                val = w * p_emp + (1.0 - w) * p_prior
                if val > best:
                    best = val
        best = min(0.999, best)
        if best >= 0.08:
            cross_ov[(a, b)] = best

    export_extra = {
        "eventInfo": {_event_key_str(ev): round(inf, 3) for ev, inf in info_event.items()},
        "sameOverlap": {
            f"{_event_key_str(a)}||{_event_key_str(b)}": round(v, 3) for (a, b), v in same_ov.items()
        },
        "crossOverlap": {
            f"{_event_key_str(a)}||{_event_key_str(b)}": round(v, 3) for (a, b), v in cross_ov.items()
        },
    }
    return info_event, p_base, same_ov, cross_ov, export_extra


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
    if ser == "csp-s":
        return {1: 12.0, 2: 5.0, 3: 2.0}.get(award_level, 0.8)
    if ser in ("csp-j", "noip-junior"):
        return {1: 6.0, 2: 2.5, 3: 1.0}.get(award_level, 0.3)
    if ser == "csp-j-s":
        return {1: 10.0, 2: 4.0, 3: 1.5}.get(award_level, 0.5)
    if ser in ("noi-online-s", "noi-online-j", "noi-spring", "ccf-rating"):
        return {1: 4.0, 2: 2.0, 3: 1.0}.get(award_level, 0.5)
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
    if stg in ("regional", "league") and (series or "").lower() not in ("csp-j-s", "csp-j", "csp-s", "noip-junior"):
        lvl = {1: "省一", 2: "省二", 3: "省三"}.get(award_level, "省级")
        return (200 + (4 - (award_level or 4)) * 10, f"{ser or '联赛'} {lvl}")
    return (100, ser or "认证")


def compute_rankings(con: sqlite3.Connection) -> dict:
    """Compute historical total & post-retirement decayed scores using resolved SQLite entities."""
    # Load resolved schools dimension table
    schools_dim: dict[int, dict] = {}
    for sid, uid, canonical, norm_name, reg, aliases_json in con.execute(
        "SELECT id, uid, canonical_name, norm_name, region, aliases_json FROM schools"
    ):
        schools_dim[sid] = {
            "id": sid,
            "uid": uid,
            "school": canonical,
            "norm": norm_name,
            "region": reg or "",
            "aliases": json.loads(aliases_json),
        }

    # Load resolved persons dimension table
    persons_dim: dict[int, tuple[str, str, str, int | None]] = {}
    for pid, uid, name, reg, cohort in con.execute(
        "SELECT id, uid, name, region, cohort FROM persons"
    ):
        persons_dim[pid] = (uid, name, reg or "", cohort)

    # Fetch all records with resolved entity IDs
    cur = con.execute(
        """
        SELECT
            r.person_id, r.school_id, r.name, r.region, r.school, r.grade, r.award_level,
            n.subject, n.year, n.series, n.stage
        FROM records AS r
        JOIN notices AS n ON n.id = r.notice_id
        WHERE n.year IS NOT NULL AND r.person_id IS NOT NULL
        """
    )

    by_person: dict[int, list[tuple]] = defaultdict(list)
    for pid, sid, name, region, school, grade, award_level, subject, year, series, stage in cur:
        by_person[pid].append(
            (year, subject, series, stage, award_level, grade, (school or "").strip(), sid, (region or "").strip())
        )

    info_event, p_base, same_ov, cross_ov, scoring_rules_extra = _build_scoring_model(by_person)

    def lookup_overlap(ev: tuple[str, str, str, int], prev_ev: tuple[str, str, str, int], is_same_year: bool) -> float:
        if is_same_year and ev == prev_ev:
            return 0.999
        a, b = (ev, prev_ev) if ev <= prev_ev else (prev_ev, ev)
        table = same_ov if is_same_year else cross_ov
        return max(p_base[ev], table.get((a, b), p_base[ev]))

    school_stats: dict[int, dict] = {}
    person_entries: list[dict] = []

    def get_school_entry(sid: int) -> dict:
        entry = school_stats.get(sid)
        if entry is None:
            meta = schools_dim[sid]
            entry = {
                "id": sid,
                "uid": meta["uid"],
                "school": meta["school"],
                "aliases": meta["aliases"][:8],
                "region": meta["region"],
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
            school_stats[sid] = entry
        return entry

    for pid, prows in by_person.items():
        p_uid, name, p_reg, p_cohort = persons_dim[pid]
        years = [r[0] for r in prows]
        min_y, max_y = min(years), max(years)
        retire_year = max(p_cohort, max_y) if p_cohort is not None else max_y
        retired_years = max(0, REF_YEAR - retire_year)
        decay_factor = DEFAULT_DECAY ** retired_years

        # Deduplicate per (subject, year, series, stage) taking max base info
        dedup: dict[tuple, tuple[float, tuple[str, str, str, int], tuple]] = {}
        for r in prows:
            year, subject, series, stage, award_level, grade, raw_school, sid, reg = r
            ev = (subject, (series or "").lower(), (stage or "").lower(), int(award_level or 0))
            inf = info_event.get(ev, 1.0)
            dkey = (subject, year, ev[1], ev[2])
            prev = dedup.get(dkey)
            if prev is None or inf > prev[0]:
                dedup[dkey] = (inf, ev, r)

        # Group by subject and apply first-principles chain-rule (peak first, overlap deduplication)
        by_sub_items: dict[str, list[tuple[float, int, tuple[str, str, str, int], tuple]]] = defaultdict(list)
        for inf, ev, r in dedup.values():
            by_sub_items[ev[0]].append((inf, r[0], ev, r))

        scored_events: list[tuple[float, tuple]] = []
        for sub, items in by_sub_items.items():
            items.sort(key=lambda x: (-x[0], -x[1]))
            seen: list[tuple[int, tuple[str, str, str, int]]] = []
            for inf, yr, ev, r in items:
                if not seen:
                    d_inf = inf
                else:
                    max_ov = max(lookup_overlap(ev, pev, pyr == yr) for pyr, pev in seen)
                    d_inf = max(0.0, -math.log2(max_ov))
                pts = d_inf * d_inf
                seen.append((yr, ev))
                scored_events.append((pts, r))

        total_pts = 0.0
        by_subj: dict[str, float] = defaultdict(float)
        intl_gold = 0
        selection_cnt = 0
        nat_gold = 0
        reg_first = 0
        best_prio = (-1, "")
        schools_seen_by_year: dict[int, int] = {}
        school_raw_for_person: dict[int, str] = {}
        reg_counter: Counter[str] = Counter()
        person_schools_credited: set[int] = set()

        for pts, r in scored_events:
            year, subject, series, stage, award_level, grade, raw_school, sid, reg = r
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
            if stg in ("regional", "league") and ser not in ("csp-j-s", "csp-j", "csp-s", "noip-junior") and award_level == 1:
                reg_first += 1

            prio = award_priority_label(series, stage, award_level)
            if prio[0] > best_prio[0]:
                best_prio = prio

            if sid is not None and sid in schools_dim:
                if sid not in schools_seen_by_year or year < schools_seen_by_year[sid]:
                    schools_seen_by_year[sid] = year
                if raw_school and (sid not in school_raw_for_person or len(raw_school) > len(school_raw_for_person[sid])):
                    school_raw_for_person[sid] = raw_school

                se = get_school_entry(sid)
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
                if stg in ("regional", "league") and ser not in ("csp-j-s", "csp-j", "csp-s", "noip-junior") and award_level == 1:
                    se["regionalFirst"] += 1
                person_schools_credited.add(sid)

        for sid in person_schools_credited:
            se = get_school_entry(sid)
            se["studentCount"] += 1
            if retired_years == 0:
                se["activeStudents"] += 1

        if total_pts >= 40.0:
            ordered_schools = [
                school_raw_for_person.get(sid, schools_dim[sid]["school"])
                for sid, _ in sorted(schools_seen_by_year.items(), key=lambda kv: kv[1])
            ]
            primary_reg = reg_counter.most_common(1)[0][0] if reg_counter else p_reg
            person_entries.append(
                {
                    "personUid": p_uid,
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
    selected_school_ids: set[int] = set()
    for s in sorted(all_schools, key=lambda x: x["totalScore"], reverse=True)[:200]:
        selected_school_ids.add(s["id"])
    for s in sorted(all_schools, key=lambda x: x["decayedScore"], reverse=True)[:200]:
        selected_school_ids.add(s["id"])
    for subj in SUBJECTS:
        for s in sorted(all_schools, key=lambda x: x["bySubject"].get(subj, 0.0), reverse=True)[:60]:
            if s["bySubject"].get(subj, 0.0) > 0:
                selected_school_ids.add(s["id"])

    schools_out = []
    for sid in selected_school_ids:
        s = school_stats[sid]
        schools_out.append(
            {
                "schoolUid": s["uid"],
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
    print(
        f"Rankings computed: {len(schools_out)} schools, {len(persons_out)} persons "
        f"(refYear={REF_YEAR}, defaultDecay={DEFAULT_DECAY}, "
        f"eventInfo={len(scoring_rules_extra['eventInfo'])}, "
        f"sameOv={len(scoring_rules_extra['sameOverlap'])}, "
        f"crossOv={len(scoring_rules_extra['crossOverlap'])})"
    )
    return rankings_payload, scoring_rules_extra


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

    subject_meta, dicts_meta = export_columnar_bin(args.db, bin_dir)
    export_meta(args.db, meta_dir, bin_dir, subject_meta, dicts_meta)
    verify_output(out_dir)


if __name__ == "__main__":
    main()
