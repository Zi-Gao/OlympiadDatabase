"""Export olympiads.sqlite3 to ultra-compact columnar binary (.odb.gz) & JSON assets."""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import sqlite3
import statistics
import struct
import subprocess
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

from scoring import (
    DEFAULT_DECAY,
    REF_YEAR,
    WORLD_OLYMPIADS,
    award_priority_label,
    build_scoring_model,
    contest_dedup_key,
    contest_repeat_key,
    normalize_effective_event,
)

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

    rankings_payload, scoring_rules = compute_rankings(sq)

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
            "scoringRules": scoring_rules,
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
                r.region,
                r.school,
                r.grade,
                r.result,
                r.award_level,
                CASE WHEN r.score IS NULL OR TRIM(CAST(r.score AS TEXT)) = '' THEN NULL ELSE CAST(r.score AS REAL) END,
                r.rank,
                r.province_award,
                r.participant_code,
                r.person_id
            FROM records AS r
            JOIN notices AS n ON n.id = r.notice_id
            WHERE n.subject = ?
            ORDER BY n.year DESC NULLS LAST, r.notice_id, r.row_number
            """,
            (subject,),
        ).fetchall()

        n = len(rows)
        if n > 2097152:
            raise ValueError(f"Subject {subject} row count {n} exceeds 2^21 row-ref packing limit")
        total_exported += n

        def _pack_u8_col(vals: list[int], col_name: str) -> bytes:
            for v in vals:
                if v < 0 or v > 255:
                    raise ValueError(f"Subject {subject} column {col_name} value {v} out of uint8 range [0, 255]")
            return bytes(vals)

        notice_idxs = [notice_id_to_idx[r[0]] for r in rows]
        row_numbers = [int(r[1]) for r in rows]
        source_idxs = _pack_u8_col([int(r[2]) for r in rows], "source_index")
        award_levels = _pack_u8_col([0 if r[7] is None else int(r[7]) for r in rows], "award_level")
        region_ids = [0 if r[3] is None else region_map[r[3]] for r in rows]
        grade_ids = [0 if r[5] is None else grade_map[r[5]] for r in rows]
        result_ids = [0 if r[6] is None else result_map[r[6]] for r in rows]
        pa_ids = _pack_u8_col([0 if r[10] is None else pa_map[r[10]] for r in rows], "province_award")
        school_ids = [0 if r[4] is None else school_map[r[4]] for r in rows]
        person_entity_ids = [0 if r[12] is None else int(r[12]) for r in rows]

        sc_idx: list[int] = []
        sc_val: list[float] = []
        rk_idx: list[int] = []
        rk_val: list[int] = []
        pc_idx: list[int] = []
        pc_val: list[str] = []

        for i, r in enumerate(rows):
            if r[8] is not None:
                sc_idx.append(i)
                sc_val.append(float(r[8]))
            if r[9] is not None:
                rk_idx.append(i)
                rk_val.append(int(r[9]))
            if r[11] is not None:
                pc_idx.append(i)
                pc_val.append(str(r[11]).replace("\n", " "))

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


def compute_rankings(con: sqlite3.Connection) -> tuple[dict, dict]:
    """Compute cumulative & post-retirement decayed scores using Mainline-Anchored Power-Law Accumulation."""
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
            r.person_id, r.school_id, r.name, r.region, r.school, r.grade, r.award_level, r.result,
            n.subject, n.year, n.series, n.stage, n.record_type, n.publication_status
        FROM records AS r
        JOIN notices AS n ON n.id = r.notice_id
        WHERE n.year IS NOT NULL AND r.person_id IS NOT NULL
        """
    )

    by_person: dict[int, list[tuple]] = defaultdict(list)
    model_rows: list[tuple] = []
    for (
        pid,
        sid,
        name,
        region,
        school,
        grade,
        award_level,
        result,
        subject,
        year,
        series,
        stage,
        record_type,
        pub_status,
    ) in cur:
        reg_clean = (region or "").strip()
        sch_clean = (school or "").strip()
        by_person[pid].append(
            (
                year,
                subject,
                series,
                stage,
                record_type,
                award_level,
                result,
                grade,
                sch_clean,
                sid,
                reg_clean,
                pub_status,
            )
        )
        model_rows.append(
            (pid, year, subject, series, stage, record_type, award_level, result, reg_clean, sch_clean)
        )

    model = build_scoring_model(model_rows)
    ev_points_map = model.event_points
    scoring_rules = model.export_rules_dict()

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

        # Deduplicate ONLY duplicate notices of the exact same contest instance
        # (subject, year, canonical_series, stage), keeping max points.
        dedup: dict[tuple, tuple[float, int, tuple[str, str, str, int], tuple]] = {}
        for r in prows:
            year, subject, series, stage, record_type, award_level, result, grade, raw_school, sid, reg, pub_status = r
            ev = normalize_effective_event(subject, series, stage, record_type, award_level, result)
            if ev is None:
                continue
            pts = ev_points_map.get(ev, 0.0)
            if pts <= 0.0:
                continue
            pub_rank = 2 if pub_status in ("published", "corrected") else 1
            dkey = contest_dedup_key(year, ev)
            prev = dedup.get(dkey)
            if prev is None or pts > prev[0] or (pts == prev[0] and pub_rank > prev[1]):
                dedup[dkey] = (pts, pub_rank, ev, r)

        if not dedup:
            continue

        # Symmetric harmonic repeat accumulation (W / k for k-th win of the same contest series)
        ordered_events = sorted(dedup.values(), key=lambda x: (-x[0], -x[3][0]))
        repeat_counts: dict[tuple[str, str, str], int] = defaultdict(int)
        scored_events: list[tuple[float, tuple[str, str, str, int], tuple]] = []
        for base_pts, _pub_rank, ev, r in ordered_events:
            rkey = contest_repeat_key(ev)
            repeat_counts[rkey] += 1
            eff_pts = base_pts / repeat_counts[rkey]
            scored_events.append((eff_pts, ev, r))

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

        for pts, ev, r in scored_events:
            year, subject, _series, _stage, _rt, _aw, result, _grade, raw_school, sid, reg, _ps = r
            ev_sub, ev_stg, ev_ser, ev_lvl = ev
            total_pts += pts
            by_subj[ev_sub] += pts
            if reg:
                reg_counter[reg] += 1
            if ev_ser in WORLD_OLYMPIADS and ev_lvl == 1:
                intl_gold += 1
            if ev_stg == "selection":
                selection_cnt += 1
            if ev_stg in ("national", "national_final") and ev_ser != "noi-d" and ev_lvl == 1:
                nat_gold += 1
            if (
                ev_stg in ("regional", "league")
                and ev_ser not in ("csp-j-s", "csp-j", "csp-s", "noip-junior")
                and ev_lvl == 1
            ):
                reg_first += 1

            prio = award_priority_label(ev_ser, ev_stg, ev_lvl or None, result)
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
                se["bySubject"][ev_sub] += pts
                se["bySubjectDecayed"][ev_sub] += pts * decay_factor
                if ev_ser in WORLD_OLYMPIADS and ev_lvl == 1:
                    se["intlGold"] += 1
                if ev_stg == "selection":
                    se["selectionCount"] += 1
                if ev_stg in ("national", "national_final") and ev_ser != "noi-d" and ev_lvl == 1:
                    se["nationalGold"] += 1
                if (
                    ev_stg in ("regional", "league")
                    and ev_ser not in ("csp-j-s", "csp-j", "csp-s", "noip-junior")
                    and ev_lvl == 1
                ):
                    se["regionalFirst"] += 1
                person_schools_credited.add(sid)

        for sid in person_schools_credited:
            se = get_school_entry(sid)
            se["studentCount"] += 1
            if retired_years == 0:
                se["activeStudents"] += 1

        if total_pts >= 30.0:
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

    # Compute full-database Five-Subject Alignment Factors before Top-K truncation:
    # - Persons: Top-10 single-subject benchmark alignment (eliminates society-policy asymmetry
    #   such as 2x IMO vs 1x IPhO/IChO/IBO/IOI and OI's multi-contest calendar)
    # - Schools: Equal-mass 20%-per-subject alignment
    all_schools = list(school_stats.values())

    person_top10_dec: dict[str, float] = {}
    person_top10_tot: dict[str, float] = {}
    for subj in SUBJECTS:
        dec_vals = sorted(
            (
                p["bySubject"].get(subj, 0.0) * (DEFAULT_DECAY ** p["retiredYears"])
                for p in person_entries
                if p["bySubject"].get(subj, 0.0) > 0.0
            ),
            reverse=True,
        )[:10]
        tot_vals = sorted(
            (
                p["bySubject"].get(subj, 0.0)
                for p in person_entries
                if p["bySubject"].get(subj, 0.0) > 0.0
            ),
            reverse=True,
        )[:10]
        person_top10_dec[subj] = statistics.mean(dec_vals) if dec_vals else 1.0
        person_top10_tot[subj] = statistics.mean(tot_vals) if tot_vals else 1.0

    p_dec_target = statistics.mean(person_top10_dec.values())
    p_tot_target = statistics.mean(person_top10_tot.values())
    person_dec_factors = {s: p_dec_target / person_top10_dec[s] for s in SUBJECTS}
    person_tot_factors = {s: p_tot_target / person_top10_tot[s] for s in SUBJECTS}

    school_dec_mass = {
        s: sum(sc["bySubjectDecayed"].get(s, 0.0) for sc in all_schools) for s in SUBJECTS
    }
    school_tot_mass = {
        s: sum(sc["bySubject"].get(s, 0.0) for sc in all_schools) for s in SUBJECTS
    }
    mean_s_dec_mass = statistics.mean(school_dec_mass.values()) or 1.0
    mean_s_tot_mass = statistics.mean(school_tot_mass.values()) or 1.0
    school_dec_factors = {
        s: (mean_s_dec_mass / school_dec_mass[s] if school_dec_mass[s] > 0 else 1.0) for s in SUBJECTS
    }
    school_tot_factors = {
        s: (mean_s_tot_mass / school_tot_mass[s] if school_tot_mass[s] > 0 else 1.0) for s in SUBJECTS
    }
    total_s_dec_mass = sum(school_dec_mass.values()) or 1.0

    subject_calibration = {
        "personDecayedFactors": {s: round(person_dec_factors[s], 4) for s in SUBJECTS},
        "personTotalFactors": {s: round(person_tot_factors[s], 4) for s in SUBJECTS},
        "schoolDecayedFactors": {s: round(school_dec_factors[s], 4) for s in SUBJECTS},
        "schoolTotalFactors": {s: round(school_tot_factors[s], 4) for s in SUBJECTS},
        "personTop10Decayed": {s: round(person_top10_dec[s], 1) for s in SUBJECTS},
        "personTop10Total": {s: round(person_top10_tot[s], 1) for s in SUBJECTS},
        "schoolDecayedMassShare": {
            s: round(100.0 * school_dec_mass[s] / total_s_dec_mass, 1) for s in SUBJECTS
        },
    }

    def school_aligned_dec(sc: dict) -> float:
        return sum(sc["bySubjectDecayed"].get(s, 0.0) * school_dec_factors[s] for s in SUBJECTS)

    def school_aligned_tot(sc: dict) -> float:
        return sum(sc["bySubject"].get(s, 0.0) * school_tot_factors[s] for s in SUBJECTS)

    def person_aligned_dec(p: dict) -> float:
        df = DEFAULT_DECAY ** p["retiredYears"]
        return sum(p["bySubject"].get(s, 0.0) * person_dec_factors[s] for s in SUBJECTS) * df

    def person_aligned_tot(p: dict) -> float:
        return sum(p["bySubject"].get(s, 0.0) * person_tot_factors[s] for s in SUBJECTS)

    # Select top schools (union of Top 200 raw/aligned total/decayed + Top 60 per subject)
    selected_school_ids: set[int] = set()
    for key_fn in (
        lambda x: x["totalScore"],
        lambda x: x["decayedScore"],
        school_aligned_tot,
        school_aligned_dec,
    ):
        for s in sorted(all_schools, key=key_fn, reverse=True)[:200]:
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

    # Select top persons (union of Top 200 raw/aligned total/decayed + Top 60 per subject)
    selected_person_idxs: set[int] = set()
    for key_fn in (
        lambda i: person_entries[i]["totalScore"],
        lambda i: person_entries[i]["decayedScore"],
        lambda i: person_aligned_tot(person_entries[i]),
        lambda i: person_aligned_dec(person_entries[i]),
    ):
        for idx in sorted(range(len(person_entries)), key=key_fn, reverse=True)[:200]:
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
    persons_out.sort(key=lambda x: person_aligned_dec(x), reverse=True)

    rankings_payload = {
        "refYear": REF_YEAR,
        "defaultDecay": DEFAULT_DECAY,
        "subjectCalibration": subject_calibration,
        "schools": schools_out,
        "persons": persons_out,
    }
    print(
        f"Rankings computed: {len(schools_out)} schools, {len(persons_out)} persons "
        f"(refYear={REF_YEAR}, defaultDecay={DEFAULT_DECAY}, beta={scoring_rules['beta']}, "
        f"eventPoints={len(scoring_rules['eventPoints'])}, "
        f"worldTeam={scoring_rules['canonicalWorldTeam']}, "
        f"selectionSize={scoring_rules['canonicalSelectionSize']})"
    )
    return rankings_payload, scoring_rules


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
