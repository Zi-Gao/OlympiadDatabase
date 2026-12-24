"""Export olympiads.sqlite3 to ultra-compact ODB v5 columnar binary (.odb) & JSON assets."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
import sqlite3
import statistics
import struct
import subprocess
import zlib
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

from entity_resolution import _normalize_province, estimate_cohort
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
# Cross-subject person-stitch order: selective subjects first keeps per-school rosters compact
ODB5_SUBJECT_ORDER = ("math", "biology", "chemistry", "physics", "informatics")
MAX_PAGES_FILE_BYTES = 25 * 1024 * 1024  # Cloudflare Pages 25 MiB single-file limit
ODB_MAGIC = b"ODB2"
ODB_VERSION = 5

# 32-bit 4-way / 1-way rANS parameters
_PROB_BITS = 12
_PROB_SCALE = 1 << _PROB_BITS  # 4096
_RANS_L = 1 << 16  # 65536
_TOP_C1_PRED = 512
_TOP_C2_SLOTS = 16
_NUM_C1_CLUSTERS = 16
_PCODE_TAIL_RE = re.compile(r"^(.*?)(\d+)$")
_PREV_AY_SERIES = frozenset({
    "chsbo", "noi", "noi-winter-camp", "apio", "cts",
    "noi-spring", "noi-online-j", "noi-online-s",
})
_PREV_AY_SEL_SERIES = frozenset({"imo", "ipho", "icho", "ibo"})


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


def _deflate_raw(data: bytes) -> bytes:
    """Deterministic raw DEFLATE stream (windowBits=-15, level=9) for browser DecompressionStream('deflate-raw')."""
    comp = zlib.compressobj(9, zlib.DEFLATED, -15)
    return comp.compress(data) + comp.flush()


def _pack_uvarints(nums) -> bytes:
    out = bytearray()
    for x in nums:
        while x >= 0x80:
            out.append((x & 0x7F) | 0x80)
            x >>= 7
        out.append(x)
    return bytes(out)


def _zigzag(d: int) -> int:
    return (-2 * d - 1) if d < 0 else (2 * d)


def _split_bkt(x: int, direct: int) -> tuple[int, int, int]:
    """Split non-negative integer into (rANS bucket, extra_bits_count, extra_bits_val)."""
    if x < direct:
        return x, 0, 0
    v = x - direct + 16
    b = v.bit_length() - 1
    eb = b - 2
    top2 = (v >> eb) & 3
    extra = v & ((1 << eb) - 1)
    return direct + (b - 4) * 4 + top2, eb, extra


def _normalize_freqs(counts: list[int], scale: int = _PROB_SCALE) -> list[int]:
    n = len(counts)
    total = sum(counts)
    if total == 0:
        out = [0] * n
        if n > 0:
            out[0] = scale
        return out
    nonzero = [i for i, c in enumerate(counts) if c > 0]
    if len(nonzero) == 1:
        out = [0] * n
        out[nonzero[0]] = scale
        return out
    if len(nonzero) > scale:
        raise ValueError(f"rANS alphabet size {len(nonzero)} exceeds scale {scale}")
    rem_scale = scale - len(nonzero)
    freqs = [0] * n
    rems: list[tuple[float, int]] = []
    used = 0
    for i in nonzero:
        exact = counts[i] * rem_scale / total
        fl = int(exact)
        freqs[i] = 1 + fl
        used += 1 + fl
        rems.append((exact - fl, i))
    left = scale - used
    rems.sort(reverse=True)
    for k in range(left):
        freqs[rems[k][1]] += 1
    return freqs


def _build_cum(freqs: list[int]) -> list[int]:
    cum = [0] * (len(freqs) + 1)
    s = 0
    for i, f in enumerate(freqs):
        s += f
        cum[i + 1] = s
    return cum


def _rans1_encode_multi(syms: list[int], ctxs: list[int], tables_freqs: list[list[int]]) -> bytes:
    if not syms:
        return b""
    tables_cum = [_build_cum(f) for f in tables_freqs]
    tables_max = [[((_RANS_L >> _PROB_BITS) << 16) * f for f in fs] for fs in tables_freqs]
    words: list[int] = []
    state = _RANS_L
    for i in range(len(syms) - 1, -1, -1):
        s = syms[i]
        c_id = ctxs[i]
        f = tables_freqs[c_id][s]
        c = tables_cum[c_id][s]
        if state >= tables_max[c_id][s]:
            words.append(state & 0xFFFF)
            state >>= 16
        state = (state // f) * _PROB_SCALE + (state % f) + c
    words.reverse()
    out = bytearray(struct.pack("<I", state))
    if words:
        out.extend(struct.pack(f"<{len(words)}H", *words))
    return bytes(out)


def _rans4_encode_single(syms: list[int], freqs: list[int]) -> bytes:
    if not syms:
        return b""
    cum = _build_cum(freqs)
    maxs = [((_RANS_L >> _PROB_BITS) << 16) * f for f in freqs]
    words: list[int] = []
    states = [_RANS_L, _RANS_L, _RANS_L, _RANS_L]
    for i in range(len(syms) - 1, -1, -1):
        lane = i & 3
        s = syms[i]
        f = freqs[s]
        c = cum[s]
        st = states[lane]
        if st >= maxs[s]:
            words.append(st & 0xFFFF)
            st >>= 16
        states[lane] = (st // f) * _PROB_SCALE + (st % f) + c
    words.reverse()
    out = bytearray(struct.pack("<4I", *states))
    if words:
        out.extend(struct.pack(f"<{len(words)}H", *words))
    return bytes(out)


def _rans4_encode_multi(syms: list[int], ctxs: list[int], tables_freqs: list[list[int]]) -> bytes:
    if not syms:
        return b""
    tables_cum = [_build_cum(f) for f in tables_freqs]
    tables_max = [[((_RANS_L >> _PROB_BITS) << 16) * f for f in fs] for fs in tables_freqs]
    words: list[int] = []
    states = [_RANS_L, _RANS_L, _RANS_L, _RANS_L]
    for i in range(len(syms) - 1, -1, -1):
        lane = i & 3
        s = syms[i]
        c_id = ctxs[i]
        f = tables_freqs[c_id][s]
        c = tables_cum[c_id][s]
        st = states[lane]
        if st >= tables_max[c_id][s]:
            words.append(st & 0xFFFF)
            st >>= 16
        states[lane] = (st // f) * _PROB_SCALE + (st % f) + c
    words.reverse()
    out = bytearray(struct.pack("<4I", *states))
    if words:
        out.extend(struct.pack(f"<{len(words)}H", *words))
    return bytes(out)


class _BitWriter:
    __slots__ = ("buf", "acc", "bits")

    def __init__(self) -> None:
        self.buf = bytearray()
        self.acc = 0
        self.bits = 0

    def write(self, val: int, nbits: int) -> None:
        if nbits == 0:
            return
        self.acc |= val << self.bits
        self.bits += nbits
        while self.bits >= 8:
            self.buf.append(self.acc & 0xFF)
            self.acc >>= 8
            self.bits -= 8

    def finish(self) -> bytes:
        if self.bits > 0:
            self.buf.append(self.acc & 0xFF)
            self.acc = 0
            self.bits = 0
        return bytes(self.buf)


def _encode_split_rans4(vals: list[int], direct: int) -> tuple[list[int], bytes, bytes]:
    if not vals:
        return [_PROB_SCALE], b"", b""
    bkts: list[int] = []
    bw = _BitWriter()
    max_b = 0
    for x in vals:
        b, eb, ev = _split_bkt(x, direct)
        bkts.append(b)
        if b > max_b:
            max_b = b
        if eb:
            bw.write(ev, eb)
    counts = [0] * (max_b + 1)
    for b in bkts:
        counts[b] += 1
    freqs = _normalize_freqs(counts)
    return freqs, _rans4_encode_single(bkts, freqs), bw.finish()


def _pack_rans_tables(tables: list[list[int]]) -> bytes:
    out = bytearray(_pack_uvarints([len(tables)]))
    for freqs in tables:
        nz = [(i, f) for i, f in enumerate(freqs) if f > 0]
        if len(nz) * 2 < len(freqs):
            out.append(1)
            out.extend(_pack_uvarints([len(freqs), len(nz)]))
            prev = 0
            for i, f in nz:
                out.extend(_pack_uvarints([i - prev, f]))
                prev = i
        else:
            out.append(0)
            out.extend(_pack_uvarints([len(freqs)]))
            out.extend(_pack_uvarints(freqs))
    return bytes(out)


def _front_code_split(strs: list[str]) -> bytes:
    """Split-plane char-level front-coding: u32 count + u32 suf_len + u8 prefix_lens + UTF-8 \\n-joined suffixes."""
    pl = bytearray()
    sufs: list[str] = []
    prev = ""
    for s in strs:
        lim = min(len(prev), len(s), 255)
        p = 0
        while p < lim and prev[p] == s[p]:
            p += 1
        pl.append(p)
        sufs.append(s[p:])
        prev = s
    suf_b = "\n".join(sufs).encode("utf-8")
    return struct.pack("<II", len(strs), len(suf_b)) + bytes(pl) + suf_b


def _fc_nullable_list(lst: list[str | None]) -> bytes:
    """Front-code nullable strings (None -> empty sentinel via 1-bit null bitmap or empty string)."""
    pl = bytearray()
    sufs: list[str] = []
    prev = ""
    nulls = bytearray()
    for v in lst:
        if v is None:
            nulls.append(1)
            s = ""
        else:
            nulls.append(0)
            s = v
        lim = min(len(prev), len(s), 255)
        p = 0
        while p < lim and prev[p] == s[p]:
            p += 1
        pl.append(p)
        sufs.append(s[p:])
        prev = s
    suf_b = "\n".join(sufs).encode("utf-8")
    return struct.pack("<I", len(suf_b)) + bytes(nulls) + bytes(pl) + suf_b


def _grade_to_coh_code(g_str: str) -> int:
    c_test = estimate_cohort(2000, g_str, "cmo", "national")
    if c_test is None:
        return 0
    c_test2 = estimate_cohort(2010, g_str, "cmo", "national")
    return c_test if c_test == c_test2 else (c_test - 2000)


def _get_academic_year(yr: int | None, ser: str | None, stg: str | None) -> int:
    if not yr:
        return 0
    s = (ser or "").strip().lower()
    t = (stg or "").strip().lower()
    if s == "ioi" and t == "selection":
        return yr - 2
    if s in _PREV_AY_SERIES or (t == "selection" and s in _PREV_AY_SEL_SERIES):
        return yr - 1
    return yr


def _py_round_half_even(total_s: int, cnt: int) -> int:
    q, r = divmod(total_s, cnt)
    twice_r = 2 * r
    if twice_r > cnt:
        return q + 1
    if twice_r < cnt:
        return q
    return q if (q % 2 == 0) else q + 1


def _encode_zero_regex_school_norms(canons: list[str], norms: list[str]) -> bytes:
    """Encode school norm_name as a zero-regex edit script from canonical_name.

    Opcodes:
      0: exact match (norm == canon)
      1: slice(l, r) -> canon[l : len(canon)-r]
      2: slice(l, r) + delete 1 interior char at p1
      3: slice(l, r) + delete 2 interior chars at p1, p2 (p1 < p2)
      4: literal fallback string
    """
    ops = bytearray()
    al = bytearray()
    ar = bytearray()
    ap1 = bytearray()
    ap2 = bytearray()
    lits: list[str] = []

    for canon, norm in zip(canons, norms):
        if canon == norm:
            ops.append(0)
            continue
        idx = canon.find(norm)
        if idx >= 0 and idx < 256 and len(canon) - idx - len(norm) < 256:
            ops.append(1)
            al.append(idx)
            ar.append(len(canon) - idx - len(norm))
            continue
        ni = 0
        del_pos: list[int] = []
        for ci, ch in enumerate(canon):
            if ni < len(norm) and ch == norm[ni]:
                ni += 1
            else:
                del_pos.append(ci)
        found = False
        if ni == len(norm) and len(canon) <= 255:
            del_set = set(del_pos)
            l_trim = 0
            while l_trim < len(canon) and l_trim in del_set:
                l_trim += 1
            r_idx = len(canon) - 1
            while r_idx >= 0 and r_idx in del_set:
                r_idx -= 1
            r_trim = len(canon) - 1 - r_idx
            interior = [p - l_trim for p in del_pos if l_trim < p < r_idx]
            if len(interior) == 1 and l_trim < 256 and r_trim < 256 and interior[0] < 256:
                ops.append(2)
                al.append(l_trim)
                ar.append(r_trim)
                ap1.append(interior[0])
                found = True
            elif (
                len(interior) == 2
                and l_trim < 256
                and r_trim < 256
                and interior[0] < 256
                and interior[1] < 256
            ):
                ops.append(3)
                al.append(l_trim)
                ar.append(r_trim)
                ap1.append(interior[0])
                ap2.append(interior[1])
                found = True
        if not found:
            ops.append(4)
            lits.append(norm)

    lits_b = "\n".join(lits).encode("utf-8")
    return (
        struct.pack("<4I", len(al), len(ar), len(ap1), len(ap2))
        + bytes(ops)
        + bytes(al)
        + bytes(ar)
        + bytes(ap1)
        + bytes(ap2)
        + lits_b
    )


def export_columnar_bin(
    db_path: Path, bin_dir: Path
) -> tuple[dict[str, dict[str, int | str]], dict[str, int | str]]:
    bin_dir.mkdir(parents=True, exist_ok=True)
    # Remove any stale files in bin_dir (both legacy .odb.gz and previous .odb)
    for old in list(bin_dir.glob("*.odb.gz")) + list(bin_dir.glob("*.odb")):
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
    notice_meta = {r[0]: (r[3], r[5], r[4], r[7]) for r in notices_rows}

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

    # Verify structural invariants before lossless encoding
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

    mixed_named_unnamed = sq.execute(
        """
        SELECT COUNT(*) FROM (
            SELECT person_id FROM records
            WHERE person_id IS NOT NULL
            GROUP BY person_id
            HAVING SUM(CASE WHEN name IS NULL THEN 1 ELSE 0 END) > 0
               AND SUM(CASE WHEN name IS NOT NULL THEN 1 ELSE 0 END) > 0
        )
        """
    ).fetchone()[0]
    if mixed_named_unnamed != 0:
        raise RuntimeError(
            f"Invariant violated: {mixed_named_unnamed} persons have both named and unnamed records"
        )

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

    schools_db = sq.execute(
        "SELECT id, uid, uid_int, canonical_name, norm_name, region, aliases_json, record_count FROM schools ORDER BY id"
    ).fetchall()
    school_norm_by_sid = {int(r[0]): r[4] for r in schools_db}

    persons_db = sq.execute(
        "SELECT id, uid_int, name, region, primary_school_id, cohort, min_year, max_year, record_count FROM persons ORDER BY id"
    ).fetchall()
    person_uid_by_old_pid = {int(r[0]): int(r[1]) for r in persons_db}
    person_cohort_by_old_pid = {int(r[0]): (int(r[5]) if r[5] is not None else 0) for r in persons_db}

    # 2. Load all subject records in deterministic order
    subj_rows: dict[str, list[tuple]] = {}
    total_exported = 0
    for subj in ODB5_SUBJECT_ORDER:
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
                r.name,
                r.school_id,
                r.person_id
            FROM records AS r
            JOIN notices AS n ON n.id = r.notice_id
            WHERE n.subject = ?
            ORDER BY n.year DESC NULLS LAST, r.notice_id, r.row_number
            """,
            (subj,),
        ).fetchall()
        if len(rows) > 2097152:
            raise ValueError(f"Subject {subj} row count {len(rows)} exceeds 2^21 row-ref packing limit")
        subj_rows[subj] = rows
        total_exported += len(rows)

    # 3. Build frequency-sorted small vocabularies & region-grouped school dictionary
    reg_cnt: Counter[str] = Counter()
    grd_cnt: Counter[str] = Counter()
    res_cnt: Counter[str] = Counter()
    pa_cnt: Counter[str] = Counter()
    sch_reg_cnt: dict[str, Counter[str | None]] = defaultdict(Counter)
    sch_entity_cnt: dict[str, Counter[int]] = defaultdict(Counter)
    sch_pair_entity: dict[tuple[str, str | None], int] = {}

    for subj in ODB5_SUBJECT_ORDER:
        for r in subj_rows[subj]:
            if r[3] is not None:
                reg_cnt[r[3]] += 1
            if r[5] is not None:
                grd_cnt[r[5]] += 1
            if r[6] is not None:
                res_cnt[r[6]] += 1
            if r[10] is not None:
                pa_cnt[r[10]] += 1
            if r[4] is not None:
                sch_reg_cnt[r[4]][r[3]] += 1
                if r[13] is not None:
                    sch_entity_cnt[r[4]][int(r[13])] += 1
                    sch_pair_entity[(r[4], r[3])] = int(r[13])

    regions = [k for k, _ in reg_cnt.most_common()]
    region_map = {v: i + 1 for i, v in enumerate(regions)}
    grades = [k for k, _ in grd_cnt.most_common()]
    grade_map = {v: i + 1 for i, v in enumerate(grades)}
    results = [k for k, _ in res_cnt.most_common()]
    result_map = {v: i + 1 for i, v in enumerate(results)}
    province_awards = [k for k, _ in pa_cnt.most_common()]
    pa_map = {v: i + 1 for i, v in enumerate(province_awards)}

    norm_provs_set = sorted(
        ({_normalize_province(r) for r in regions} | {r[5] for r in schools_db if r[5]}) - {""}
    )
    norm_prov_map = {p: i + 1 for i, p in enumerate(norm_provs_set)}
    region_id_to_nprov = [0] + [norm_prov_map.get(_normalize_province(r), 0) for r in regions]
    grade_coh_codes = [0] + [_grade_to_coh_code(g) for g in grades]

    # Sort schools by (dominant_region_id, school_name) for optimal front-coding & contiguous region blocks
    sch_dom_reg: dict[str, int] = {}
    sch_dom_ent: dict[str, int] = {}
    for s, ctr in sch_reg_cnt.items():
        dom_r = ctr.most_common(1)[0][0]
        sch_dom_reg[s] = region_map[dom_r] if dom_r is not None else 0
        sch_dom_ent[s] = sch_entity_cnt[s].most_common(1)[0][0] if sch_entity_cnt[s] else 0

    schools = sorted(sch_reg_cnt.keys(), key=lambda s: (sch_dom_reg[s], s))
    school_map = {s: i + 1 for i, s in enumerate(schools)}

    reg_school_start = [0] * (len(regions) + 2)
    reg_school_cnt = [0] * (len(regions) + 1)
    for s in schools:
        reg_school_cnt[sch_dom_reg[s]] += 1
    acc = 1
    for r_id in range(len(regions) + 1):
        reg_school_start[r_id] = acc
        acc += reg_school_cnt[r_id]
    reg_school_start[len(regions) + 1] = acc

    school_dict_to_entity = [sch_dom_ent[s] for s in schools]
    school_region_overrides: list[list[int]] = []
    sch_has_override: set[int] = set()
    for (s_str, r_str), sid in sorted(sch_pair_entity.items(), key=lambda kv: (kv[0][0], kv[0][1] or "")):
        sd = school_map[s_str]
        rd = region_map[r_str] if r_str is not None else 0
        if sid != school_dict_to_entity[sd - 1]:
            school_region_overrides.append([sd, rd, sid])
            sch_has_override.add(sd)

    # 4. Zero-Set notice-batched cross-subject person stitch (assigns new dense personEntityId 1..P)
    old_to_new_pid: dict[int, int] = {}
    next_pid = 1
    sch_arr: dict[int, list[int]] = defaultdict(list)
    sch_pos: dict[int, dict[int, int]] = defaultdict(dict)
    sch_coh_arr: dict[int, list[int]] = defaultdict(list)
    sch_coh_pos: dict[int, dict[int, int]] = defaultdict(dict)
    reg_arr: dict[int, list[int]] = defaultdict(list)
    reg_pos: dict[int, dict[int, int]] = defaultdict(dict)
    reg_coh_arr: dict[int, list[int]] = defaultdict(list)
    reg_coh_pos: dict[int, dict[int, int]] = defaultdict(dict)
    glob_arr: list[int] = []
    glob_pos: dict[int, int] = {}

    p_last_sid: dict[int, int] = {}
    p_last_sckey: dict[int, int] = {}
    p_last_np: dict[int, int] = {}
    p_last_rckey: dict[int, int] = {}

    # Track exact frontend-derivable person & school statistics so overrides guarantee 100.000% parity
    p_coh_sum: dict[int, int] = defaultdict(int)
    p_coh_cnt: dict[int, int] = defaultdict(int)
    p_min_y: dict[int, int] = {}
    p_reg_cnt: dict[int, dict[int, list[int]]] = defaultdict(dict)  # nprov -> [count, min_ni]
    p_sid_cnt: dict[int, dict[int, list[int]]] = defaultdict(dict)  # sid -> [count, min_ni]
    p_name: dict[int, str] = {}
    sid_sd_stats: dict[int, dict[int, list[int]]] = defaultdict(dict)  # sid -> sd -> [count, min_pos]

    subj_person_streams: dict[str, dict] = {}
    all_first_names_3: list[tuple[str, int]] = []
    all_first_names_2: list[tuple[str, int]] = []

    for subj in ODB5_SUBJECT_ORDER:
        rows = subj_rows[subj]
        kinds: list[int] = []
        kind_ctxs: list[int] = []
        name_lens: list[int] = []
        ss_coh_ages: list[int] = []
        ss_ages: list[int] = []
        sr_coh_ages: list[int] = []
        sr_ages: list[int] = []
        gl_ages: list[int] = []
        first_3: list[tuple[str, int]] = []
        first_2: list[tuple[str, int]] = []
        first_other: list[str] = []

        i = 0
        n = len(rows)
        while i < n:
            nid = rows[i][0]
            ni = notice_id_to_idx[nid]
            j = i
            while j < n and rows[j][0] == nid:
                j += 1
            _, yr, ser, stg = notice_meta[nid]
            ay = _get_academic_year(yr, ser, stg)
            yr_b = 0 if (yr or 0) >= 2026 else (1 if (yr or 0) >= 2024 else 2)
            stg_b = 0 if stg in ("regional", "league") else 1
            prev_k = 0
            pending: list[tuple[int, int, int, int, int, bool]] = []

            for k_idx in range(i, j):
                r = rows[k_idx]
                old_pid = int(r[14])
                sd = school_map[r[4]] if r[4] is not None else 0
                sid = int(r[13]) if r[13] is not None else 0
                rd = region_map[r[3]] if r[3] is not None else 0
                nprov = region_id_to_nprov[rd]
                nm = r[12]
                gid = grade_map[r[5]] if r[5] is not None else 0
                gc = grade_coh_codes[gid]
                coh = gc if gc >= 1900 else (ay + gc if (gc > 0 and ay > 0) else 0)
                sc_key = (sid * 256 + (coh - 1900)) if (sid > 0 and coh > 0) else 0
                rc_key = (nprov * 256 + (coh - 1900)) if (nprov > 0 and coh > 0) else 0
                has_sc = 1 if (sc_key > 0 and len(sch_coh_arr.get(sc_key, ())) > 0) else 0
                has_s = 1 if (sid > 0 and len(sch_arr.get(sid, ())) > 0) else 0
                ctx = (((yr_b * 2 + stg_b) * 2 + has_sc) * 2 + has_s) * 4 + min(prev_k, 3)

                if sd > 0 and sid > 0:
                    row_pos_key = (ni << 16) | min(k_idx - i, 65535)
                    st = sid_sd_stats[sid].get(sd)
                    if st is None:
                        sid_sd_stats[sid][sd] = [1, row_pos_key]
                    else:
                        st[0] += 1
                        if row_pos_key < st[1]:
                            st[1] = row_pos_key

                new_pid = old_to_new_pid.get(old_pid)
                if new_pid is None:
                    new_pid = next_pid
                    next_pid += 1
                    old_to_new_pid[old_pid] = new_pid
                    if nm is None:
                        k = 4
                    else:
                        k = 0
                        if len(nm) == 3:
                            name_lens.append(0)
                            first_3.append((nm, nprov))
                            all_first_names_3.append((nm, nprov))
                        elif len(nm) == 2:
                            name_lens.append(1)
                            first_2.append((nm, nprov))
                            all_first_names_2.append((nm, nprov))
                        else:
                            name_lens.append(2)
                            first_other.append(nm)
                    pending.append((new_pid, sid, sc_key, nprov, rc_key, True))
                    p_name[new_pid] = (
                        (nm or "").strip()
                        or (str(r[11]).replace("\n", " ").strip() if r[11] is not None else "")
                    )
                else:
                    if sc_key > 0 and new_pid in sch_coh_pos.get(sc_key, ()):
                        k = 5
                        ss_coh_ages.append(len(sch_coh_arr[sc_key]) - 1 - sch_coh_pos[sc_key][new_pid])
                    elif sid > 0 and new_pid in sch_pos.get(sid, ()):
                        k = 1
                        ss_ages.append(len(sch_arr[sid]) - 1 - sch_pos[sid][new_pid])
                    elif rc_key > 0 and new_pid in reg_coh_pos.get(rc_key, ()):
                        k = 6
                        sr_coh_ages.append(len(reg_coh_arr[rc_key]) - 1 - reg_coh_pos[rc_key][new_pid])
                    elif nprov > 0 and new_pid in reg_pos.get(nprov, ()):
                        k = 2
                        sr_ages.append(len(reg_arr[nprov]) - 1 - reg_pos[nprov][new_pid])
                    else:
                        k = 3
                        gl_ages.append(len(glob_arr) - 1 - glob_pos[new_pid])
                    pending.append((new_pid, sid, sc_key, nprov, rc_key, False))

                kinds.append(k)
                kind_ctxs.append(ctx)
                prev_k = k
                if coh > 0:
                    p_coh_sum[new_pid] += coh
                    p_coh_cnt[new_pid] += 1
                if yr is not None and (new_pid not in p_min_y or yr < p_min_y[new_pid]):
                    p_min_y[new_pid] = yr
                if nprov > 0:
                    e = p_reg_cnt[new_pid].get(nprov)
                    if e is None:
                        p_reg_cnt[new_pid][nprov] = [1, ni]
                    else:
                        e[0] += 1
                        if ni < e[1]:
                            e[1] = ni
                if sid > 0:
                    e = p_sid_cnt[new_pid].get(sid)
                    if e is None:
                        p_sid_cnt[new_pid][sid] = [1, ni]
                    else:
                        e[0] += 1
                        if ni < e[1]:
                            e[1] = ni

            for new_pid, sid, sc_key, nprov, rc_key, is_new in pending:
                if sid > 0 and p_last_sid.get(new_pid, 0) != sid:
                    p_last_sid[new_pid] = sid
                    sch_pos[sid][new_pid] = len(sch_arr[sid])
                    sch_arr[sid].append(new_pid)
                if sc_key > 0 and p_last_sckey.get(new_pid, 0) != sc_key:
                    p_last_sckey[new_pid] = sc_key
                    sch_coh_pos[sc_key][new_pid] = len(sch_coh_arr[sc_key])
                    sch_coh_arr[sc_key].append(new_pid)
                if nprov > 0 and p_last_np.get(new_pid, 0) != nprov:
                    p_last_np[new_pid] = nprov
                    reg_pos[nprov][new_pid] = len(reg_arr[nprov])
                    reg_arr[nprov].append(new_pid)
                if rc_key > 0 and p_last_rckey.get(new_pid, 0) != rc_key:
                    p_last_rckey[new_pid] = rc_key
                    reg_coh_pos[rc_key][new_pid] = len(reg_coh_arr[rc_key])
                    reg_coh_arr[rc_key].append(new_pid)
                if is_new:
                    glob_pos[new_pid] = len(glob_arr)
                    glob_arr.append(new_pid)
            i = j

        subj_person_streams[subj] = {
            "kinds": kinds,
            "kind_ctxs": kind_ctxs,
            "name_lens": name_lens,
            "ss_coh_ages": ss_coh_ages,
            "ss_ages": ss_ages,
            "sr_coh_ages": sr_coh_ages,
            "sr_ages": sr_ages,
            "gl_ages": gl_ages,
            "first_3": first_3,
            "first_2": first_2,
            "first_other": first_other,
        }

    total_persons = next_pid - 1
    new_to_old_pid = [0] * (total_persons + 1)
    for op, np in old_to_new_pid.items():
        new_to_old_pid[np] = op

    # 5. Simulate exact JS derivation for schools & persons and emit minimal overrides for 100.000% parity
    school_canon_overrides: list[list] = []
    school_alias_overrides: list[list] = []
    school_uid_overrides: list[tuple[int, int]] = []
    derived_canons: list[str] = []
    target_norms: list[str] = []

    for sid, _uid, uid_int, exp_canon, exp_norm, exp_reg, exp_aliases_j, _rcnt in schools_db:
        sid = int(sid)
        st_map = sid_sd_stats.get(sid, {})
        ordered = sorted(st_map.items(), key=lambda kv: (-kv[1][0], kv[1][1], kv[0]))
        got_canon = schools[ordered[0][0] - 1].strip() if ordered else ""
        got_aliases = [schools[sd - 1].strip() for sd, _ in ordered[:12]]
        exp_aliases = json.loads(exp_aliases_j)
        if got_canon != exp_canon:
            school_canon_overrides.append([sid, exp_canon])
        if got_aliases != exp_aliases:
            school_alias_overrides.append([sid, exp_aliases])
        derived_canons.append(exp_canon)
        target_norms.append(exp_norm)
        seed = f"school|{exp_reg or ''}|{exp_norm}"
        h = int.from_bytes(hashlib.sha256(seed.encode("utf-8")).digest()[:4], "big") or 1
        if h != int(uid_int):
            school_uid_overrides.append((sid, int(uid_int)))

    def _pick_mode_ni(d: dict[int, list[int]]) -> int:
        best_k = 0
        best_c = -1
        best_ni = 1 << 30
        for k, (c, ni) in d.items():
            if c > best_c or (c == best_c and ni < best_ni):
                best_c = c
                best_ni = ni
                best_k = k
        return best_k

    person_uid_overrides: list[tuple[int, int]] = []
    person_cohort_overrides: list[list[int]] = []
    for np in range(1, total_persons + 1):
        old_pid = new_to_old_pid[np]
        actual_uid = person_uid_by_old_pid[old_pid]
        actual_coh = person_cohort_by_old_pid[old_pid]
        cnt = p_coh_cnt.get(np, 0)
        derived_coh = _py_round_half_even(p_coh_sum[np], cnt) if cnt else 0
        if derived_coh != actual_coh:
            person_cohort_overrides.append([np, actual_coh])
        anchor_y = actual_coh if actual_coh > 0 else p_min_y.get(np, 0)
        preg = norm_provs_set[_pick_mode_ni(p_reg_cnt[np]) - 1] if p_reg_cnt.get(np) else ""
        psid = _pick_mode_ni(p_sid_cnt[np]) if p_sid_cnt.get(np) else 0
        pnorm = school_norm_by_sid.get(psid, "") if psid > 0 else ""
        seed = f"person|{p_name[np]}|{preg}|{pnorm}|{anchor_y}"
        h = int.from_bytes(hashlib.sha256(seed.encode("utf-8")).digest()[:4], "big") or 1
        if h != actual_uid:
            person_uid_overrides.append((np, actual_uid))

    # 6. Build Chinese inline-name tables + static top-16 c2|c1 + 16-cluster EM fallback (100% 4-way rANS)
    c0_cnt = Counter(nm[0] for nm, _ in all_first_names_3) + Counter(nm[0] for nm, _ in all_first_names_2)
    c1_cnt = Counter(nm[1] for nm, _ in all_first_names_3)
    c2_cnt = Counter(nm[2] for nm, _ in all_first_names_3)
    g1_cnt = Counter(nm[1] for nm, _ in all_first_names_2)

    c0_chars = [ch for ch, _ in c0_cnt.most_common()]
    c1_chars = [ch for ch, _ in c1_cnt.most_common()]
    c2_chars = [ch for ch, _ in c2_cnt.most_common()]
    g1_chars = [ch for ch, _ in g1_cnt.most_common()]
    c0_rk = {ch: i for i, ch in enumerate(c0_chars)}
    c1_rk = {ch: i for i, ch in enumerate(c1_chars)}
    c2_rk = {ch: i for i, ch in enumerate(c2_chars)}
    g1_rk = {ch: i for i, ch in enumerate(g1_chars)}

    num_nprovs = len(norm_provs_set) + 1
    c0_counts = [[0] * 224 for _ in range(num_nprovs)]
    for nm, np_id in all_first_names_3 + all_first_names_2:
        c0_counts[np_id][_split_bkt(c0_rk[nm[0]], 192)[0]] += 1
    c0_tables = [_normalize_freqs(cnts) for cnts in c0_counts]

    c1_counts = [0] * 288
    for nm, _ in all_first_names_3:
        c1_counts[_split_bkt(c1_rk[nm[1]], 256)[0]] += 1
    c1_table = _normalize_freqs(c1_counts)

    g1_counts = [0] * 288
    for nm, _ in all_first_names_2:
        g1_counts[_split_bkt(g1_rk[nm[1]], 256)[0]] += 1
    g1_table = _normalize_freqs(g1_counts)

    c1_to_c2: dict[int, Counter[int]] = defaultdict(Counter)
    for nm, _ in all_first_names_3:
        c1_to_c2[c1_rk[nm[1]]][c2_rk[nm[2]]] += 1

    num_top_c1 = min(_TOP_C1_PRED, len(c1_chars))
    c1_top_c2: list[list[int]] = []
    c1_top_map: list[dict[int, int]] = []
    for r1 in range(num_top_c1):
        top = [r2 for r2, _ in c1_to_c2[r1].most_common(_TOP_C2_SLOTS)]
        while len(top) < _TOP_C2_SLOTS:
            top.append(0)
        c1_top_c2.append(top)
        c1_top_map.append({r2: idx for idx, r2 in enumerate(top[: len(c1_to_c2[r1])])})

    num_clusters = max(1, min(_NUM_C1_CLUSTERS, len(c1_chars)))
    cl_dist = [Counter(c1_to_c2[k]) for k in range(num_clusters)]
    c1_cluster = [0] * len(c1_chars)
    for _ in range(6):
        logp = []
        for k in range(num_clusters):
            tot = sum(cl_dist[k].values()) + 256.0
            lp = [math.log((cl_dist[k].get(j, 0) + 1.0) / tot) for j in range(256)]
            logp.append((lp, math.log(1.0 / tot)))
        new_dist = [Counter() for _ in range(num_clusters)]
        for r1, ctr in c1_to_c2.items():
            best_k = 0
            best_s = -1e18
            for k in range(num_clusters):
                lp, lpd = logp[k]
                s = sum(cnt * (lp[r2] if r2 < 256 else lpd) for r2, cnt in ctr.items())
                if s > best_s:
                    best_s = s
                    best_k = k
            c1_cluster[r1] = best_k
            new_dist[best_k].update(ctr)
        cl_dist = new_dist

    c2_slot_counts = [[0] * (_TOP_C2_SLOTS + 1) for _ in range(3)]
    c2_miss_counts = [[0] * 224 for _ in range(num_clusters)]
    subj_c2_static: dict[str, tuple[list[int], list[int], list[int], list[int]]] = {}
    for subj in ODB5_SUBJECT_ORDER:
        s_slots: list[int] = []
        s_slot_ctxs: list[int] = []
        s_misses: list[int] = []
        s_miss_ctxs: list[int] = []
        for nm, _ in subj_person_streams[subj]["first_3"]:
            r1 = c1_rk[nm[1]]
            r2 = c2_rk[nm[2]]
            if r1 < num_top_c1:
                tctx = 0 if r1 < 32 else (1 if r1 < 128 else 2)
                slot = c1_top_map[r1].get(r2, -1)
                if slot != -1:
                    s_slots.append(slot + 1)
                    s_slot_ctxs.append(tctx)
                    c2_slot_counts[tctx][slot + 1] += 1
                    continue
                s_slots.append(0)
                s_slot_ctxs.append(tctx)
                c2_slot_counts[tctx][0] += 1
            cl = c1_cluster[r1]
            s_misses.append(r2)
            s_miss_ctxs.append(cl)
            c2_miss_counts[cl][_split_bkt(r2, 192)[0]] += 1
        subj_c2_static[subj] = (s_slots, s_slot_ctxs, s_misses, s_miss_ctxs)

    c2_slot_tables = [_normalize_freqs(c) for c in c2_slot_counts]
    c2_miss_tables = [_normalize_freqs(c) for c in c2_miss_counts]

    pk_counts = [[0] * 7 for _ in range(96)]
    nlen_counts = [0, 0, 0]
    for subj in ODB5_SUBJECT_ORDER:
        for k, c in zip(subj_person_streams[subj]["kinds"], subj_person_streams[subj]["kind_ctxs"]):
            pk_counts[c][k] += 1
        for nl in subj_person_streams[subj]["name_lens"]:
            nlen_counts[nl] += 1
    pk_tables = [_normalize_freqs(c) for c in pk_counts]
    nlen_table = _normalize_freqs(nlen_counts)

    # 7. Write bin/records_<subject>.odb for each subject
    subject_meta: dict[str, dict[str, int | str]] = {}
    for subj in ODB5_SUBJECT_ORDER:
        rows = subj_rows[subj]
        n = len(rows)

        notice_runs: list[tuple[int, int]] = []
        row_num_is_seq = True
        i = 0
        while i < n:
            nid = rows[i][0]
            j = i
            while j < n and rows[j][0] == nid:
                if int(rows[j][1]) != (j - i + 1):
                    row_num_is_seq = False
                j += 1
            notice_runs.append((notice_id_to_idx[nid], j - i))
            i = j

        nrun_vals: list[int] = []
        prev_ni = 0
        for ni, cnt in notice_runs:
            nrun_vals.append(_zigzag(ni - prev_ni))
            nrun_vals.append(cnt)
            prev_ni = ni

        row_num_fallback_b = b""
        if not row_num_is_seq:
            rnums: list[int] = []
            prev_rn = 0
            for r in rows:
                rn = int(r[1])
                rnums.append(_zigzag(rn - prev_rn))
                prev_rn = rn
            row_num_fallback_b = _pack_uvarints(rnums)

        src_idxs = _pack_uvarints(int(r[2]) for r in rows)
        aw_lvls = bytes(0 if r[7] is None else int(r[7]) for r in rows)
        res_ids = _pack_uvarints(0 if r[6] is None else result_map[r[6]] for r in rows)
        pa_ids = _pack_uvarints(0 if r[10] is None else pa_map[r[10]] for r in rows)
        grd_ids = _pack_uvarints(0 if r[5] is None else grade_map[r[5]] for r in rows)

        reg_enc_vals: list[int] = []
        reg_ids_list = [0] * n
        i = 0
        for _ni, cnt in notice_runs:
            prev_r = -1
            for k in range(i, i + cnt):
                rd = 0 if rows[k][3] is None else region_map[rows[k][3]]
                reg_ids_list[k] = rd
                if rd == prev_r:
                    reg_enc_vals.append(0)
                else:
                    reg_enc_vals.append(rd + 1)
                    prev_r = rd
            i += cnt
        reg_enc_b = _pack_uvarints(reg_enc_vals)

        rk_idx: list[int] = []
        rk_val: list[int] = []
        for k, r in enumerate(rows):
            if r[9] is not None:
                rk_idx.append(k)
                rk_val.append(int(r[9]))
        rk_idx_d: list[int] = []
        prev = 0
        for x in rk_idx:
            rk_idx_d.append(x - prev)
            prev = x
        rk_val_d: list[int] = []
        prev = 0
        for x in rk_val:
            rk_val_d.append(_zigzag(x - prev))
            prev = x

        sc_idx: list[int] = []
        sc_vals: list[float] = []
        sc_nids: list[int] = []
        half_hits = 0
        for k, r in enumerate(rows):
            if r[8] is not None:
                f32_v = struct.unpack("<f", struct.pack("<f", float(r[8])))[0]
                sc_idx.append(k)
                sc_vals.append(f32_v)
                sc_nids.append(r[0])
                if abs(round(f32_v * 2) * 0.5 - f32_v) == 0.0 and abs(f32_v) < 1e7:
                    half_hits += 1
        sc_idx_d: list[int] = []
        prev = 0
        for x in sc_idx:
            sc_idx_d.append(x - prev)
            prev = x

        sc_mode = 0 if (not sc_vals or half_hits >= 0.9 * len(sc_vals)) else 1
        sc_block_a = b""
        sc_rans_tbl = [_PROB_SCALE]
        sc_rans_bytes = b""
        sc_eb_bytes = b""
        if sc_vals:
            if sc_mode == 0:
                ds: list[int] = []
                ex_f32 = bytearray()
                pn = None
                pv = 0
                for v, nid in zip(sc_vals, sc_nids):
                    if nid != pn:
                        pn = nid
                        pv = 0
                    iv = round(v * 2)
                    if iv * 0.5 == v and abs(v) < 1e7:
                        ds.append(_zigzag(iv - pv) + 1)
                        pv = iv
                    else:
                        ds.append(0)
                        ex_f32.extend(struct.pack("<f", v))
                ds_b = _pack_uvarints(ds)
                sc_block_a = struct.pack("<I", len(ds_b)) + ds_b + bytes(ex_f32)
            else:
                first_u32s = bytearray()
                ds = []
                pn = None
                pv = 0
                for v, nid in zip(sc_vals, sc_nids):
                    u32 = struct.unpack("<I", struct.pack("<f", v))[0]
                    if nid != pn:
                        pn = nid
                        pv = u32
                        first_u32s.extend(struct.pack("<I", u32))
                    else:
                        ds.append(_zigzag(u32 - pv))
                        pv = u32
                sc_block_a = bytes(first_u32s)
                sc_rans_tbl, sc_rans_bytes, sc_eb_bytes = _encode_split_rans4(ds, 32)

        pc_idx: list[int] = []
        pc_ops = bytearray()
        pc_deltas: list[int] = []
        pc_lits: list[str] = []
        pn = None
        pp = None
        pnum = 0
        pw = 0
        for k, r in enumerate(rows):
            if r[11] is None:
                continue
            pc_idx.append(k)
            s = str(r[11]).replace("\n", " ")
            nid = r[0]
            m = _PCODE_TAIL_RE.match(s)
            if m and len(m.group(2)) <= 12:
                pref, num_s = m.group(1), m.group(2)
                num = int(num_s)
                w = len(num_s)
                if nid == pn and pref == pp and w == pw:
                    d = num - pnum
                    if d == 1:
                        pc_ops.append(1)
                    elif 0 <= d <= 127:
                        pc_ops.append(2)
                        pc_deltas.append(d)
                    else:
                        pc_ops.append(3)
                        pc_deltas.append(_zigzag(d))
                    pnum = num
                else:
                    pc_ops.append(0)
                    pc_lits.append(s)
                    pn, pp, pnum, pw = nid, pref, num, w
            else:
                pc_ops.append(0)
                pc_lits.append(s)
                pn, pp = nid, None
        pc_idx_d: list[int] = []
        prev = 0
        for x in pc_idx:
            pc_idx_d.append(x - prev)
            prev = x
        pc_lits_b = "\n".join(pc_lits).encode("utf-8")

        # School IDs: 100% 4-way interleaved rANS (RLE run lengths + pre-known 12-ctx MTF slots + region-block misses)
        mtf_lst: dict[int, list[int]] = defaultdict(list)
        mtf_set: dict[int, set[int]] = defaultdict(set)
        sch_run_lens: list[int] = []
        sch_slot_syms: list[int] = []
        sch_slot_ctxs: list[int] = []
        sch_slot_bw = _BitWriter()
        sch_miss_inreg: list[int] = []
        sch_miss_vals: list[int] = []

        i = 0
        for _ni, cnt in notice_runs:
            prev_s = -1
            cur_run = 0
            for k in range(i, i + cnt):
                sd = 0 if rows[k][4] is None else school_map[rows[k][4]]
                rd = reg_ids_list[k]
                if sd == prev_s:
                    cur_run += 1
                    continue
                if prev_s != -1:
                    sch_run_lens.append(cur_run)
                cur_run = 0
                prev_s = sd

                rtot = reg_school_cnt[rd]
                prog = (k * 4) // n if n > 0 else 0
                sctx = (0 if rtot < 300 else (1 if rtot < 1200 else 2)) * 4 + prog

                lst = mtf_lst[rd]
                st = mtf_set[rd]
                if sd in st:
                    p = lst.index(sd)
                    if p > 0:
                        lst.pop(p)
                        lst.insert(0, sd)
                    b, eb, ev = _split_bkt(p, 32)
                    sch_slot_syms.append(b + 1)
                    sch_slot_ctxs.append(sctx)
                    if eb:
                        sch_slot_bw.write(ev, eb)
                else:
                    st.add(sd)
                    lst.insert(0, sd)
                    sch_slot_syms.append(0)
                    sch_slot_ctxs.append(sctx)
                    rs = reg_school_start[rd]
                    re_ = reg_school_start[rd + 1]
                    if sd > 0 and rs <= sd < re_:
                        sch_miss_inreg.append(1)
                        sch_miss_vals.append(sd - rs)
                    else:
                        sch_miss_inreg.append(0)
                        sch_miss_vals.append(sd)
            if prev_s != -1:
                sch_run_lens.append(cur_run)
            i += cnt

        sch_run_tbl, sch_run_bytes, sch_run_eb = _encode_split_rans4(sch_run_lens, 32)
        max_ss = max(sch_slot_syms) if sch_slot_syms else 0
        sch_slot_cnt = [[0] * (max_ss + 1) for _ in range(12)]
        for s, c in zip(sch_slot_syms, sch_slot_ctxs):
            sch_slot_cnt[c][s] += 1
        sch_slot_tbls = [_normalize_freqs(c) for c in sch_slot_cnt]
        sch_slot_bytes = _rans4_encode_multi(sch_slot_syms, sch_slot_ctxs, sch_slot_tbls)
        sch_slot_eb = sch_slot_bw.finish()

        sch_miss_flag_tbl = _normalize_freqs([sch_miss_inreg.count(0), sch_miss_inreg.count(1)])
        sch_miss_flag_bytes = _rans4_encode_single(sch_miss_inreg, sch_miss_flag_tbl)
        sch_miss_tbl, sch_miss_bytes, sch_miss_eb = _encode_split_rans4(sch_miss_vals, 64)

        ps = subj_person_streams[subj]
        pk_bytes = _rans1_encode_multi(ps["kinds"], ps["kind_ctxs"], pk_tables)
        nlen_bytes = _rans4_encode_single(ps["name_lens"], nlen_table)

        age_streams: list[tuple[int, bytes, bytes]] = []
        age_tables: list[list[int]] = []
        for a_key in ("ss_coh_ages", "ss_ages", "sr_coh_ages", "sr_ages", "gl_ages"):
            t_a, b_a, eb_a = _encode_split_rans4(ps[a_key], 16)
            age_tables.append(t_a)
            age_streams.append((len(ps[a_key]), b_a, eb_a))

        f3 = ps["first_3"]
        f2 = ps["first_2"]
        c0_syms: list[int] = []
        c0_ctxs: list[int] = []
        c0_bw = _BitWriter()
        c1_syms: list[int] = []
        c1_bw = _BitWriter()
        for nm, np_id in f3:
            b0, eb0, ev0 = _split_bkt(c0_rk[nm[0]], 192)
            c0_syms.append(b0)
            c0_ctxs.append(np_id)
            if eb0:
                c0_bw.write(ev0, eb0)
            b1, eb1, ev1 = _split_bkt(c1_rk[nm[1]], 256)
            c1_syms.append(b1)
            if eb1:
                c1_bw.write(ev1, eb1)
        g1_syms: list[int] = []
        g1_bw = _BitWriter()
        for nm, np_id in f2:
            b0, eb0, ev0 = _split_bkt(c0_rk[nm[0]], 192)
            c0_syms.append(b0)
            c0_ctxs.append(np_id)
            if eb0:
                c0_bw.write(ev0, eb0)
            bg, ebg, evg = _split_bkt(g1_rk[nm[1]], 256)
            g1_syms.append(bg)
            if ebg:
                g1_bw.write(evg, ebg)

        c0_bytes = _rans4_encode_multi(c0_syms, c0_ctxs, c0_tables)
        c0_eb = c0_bw.finish()
        c1_bytes = _rans4_encode_single(c1_syms, c1_table)
        c1_eb = c1_bw.finish()
        g1_bytes = _rans4_encode_single(g1_syms, g1_table)
        g1_eb = g1_bw.finish()

        c2_slots, c2_slot_ctxs, c2_misses, c2_miss_ctxs = subj_c2_static[subj]
        c2_slot_bytes = _rans4_encode_multi(c2_slots, c2_slot_ctxs, c2_slot_tables)
        c2_miss_syms: list[int] = []
        c2_miss_bw = _BitWriter()
        for r2 in c2_misses:
            bm, ebm, evm = _split_bkt(r2, 192)
            c2_miss_syms.append(bm)
            if ebm:
                c2_miss_bw.write(evm, ebm)
        c2_miss_bytes = _rans4_encode_multi(c2_miss_syms, c2_miss_ctxs, c2_miss_tables)
        c2_miss_eb = c2_miss_bw.finish()
        other_names_b = "\n".join(ps["first_other"]).encode("utf-8")

        nrun_b = _pack_uvarints(nrun_vals)
        rk_idx_b = _pack_uvarints(rk_idx_d)
        rk_val_b = _pack_uvarints(rk_val_d)
        sc_idx_b = _pack_uvarints(sc_idx_d)
        pc_idx_b = _pack_uvarints(pc_idx_d)
        pc_del_b = _pack_uvarints(pc_deltas)
        local_tbls_b = _pack_rans_tables(
            [sch_run_tbl] + sch_slot_tbls + [sch_miss_flag_tbl, sch_miss_tbl, sc_rans_tbl] + age_tables
        )

        ba = bytearray()
        for chunk in (
            nrun_b, src_idxs, aw_lvls, res_ids, pa_ids, grd_ids, reg_enc_b,
            rk_idx_b, rk_val_b, sc_idx_b, sc_block_a,
            pc_idx_b, bytes(pc_ops), pc_del_b, pc_lits_b,
            other_names_b, row_num_fallback_b, local_tbls_b,
        ):
            ba.extend(struct.pack("<I", len(chunk)))
            ba.extend(chunk)
        ba_def = _deflate_raw(bytes(ba))

        bb = bytearray()
        b_streams = [
            sch_run_bytes, sch_run_eb,
            sch_slot_bytes, sch_slot_eb,
            sch_miss_flag_bytes, sch_miss_bytes, sch_miss_eb,
            sc_rans_bytes, sc_eb_bytes,
            pk_bytes, nlen_bytes,
            c0_bytes, c0_eb, c1_bytes, c1_eb, g1_bytes, g1_eb,
            c2_slot_bytes, c2_miss_bytes, c2_miss_eb,
        ]
        for _, b_a, eb_a in age_streams:
            b_streams.append(b_a)
            b_streams.append(eb_a)
        for st in b_streams:
            bb.extend(struct.pack("<I", len(st)))
            bb.extend(st)

        sc_delta_cnt = (len(sc_vals) - len(sc_block_a) // 4) if (sc_mode == 1 and sc_vals) else 0
        hdr = struct.pack(
            "<4sBB21I",
            ODB_MAGIC, ODB_VERSION, 1,
            n, len(notice_runs),
            len(rk_idx), len(sc_idx), sc_mode, sc_delta_cnt, len(pc_idx),
            len(f3), len(f2), len(ps["first_other"]),
            len(sch_run_lens), len(sch_miss_vals), len(c2_slots), len(c2_misses),
            age_streams[0][0], age_streams[1][0], age_streams[2][0], age_streams[3][0], age_streams[4][0],
            len(ba_def), len(bb),
        )
        part_bytes = hdr + ba_def + bytes(bb)
        out_file = bin_dir / f"records_{subj}.odb"
        out_file.write_bytes(part_bytes)
        subject_meta[subj] = {
            "parquetFile": f"bin/records_{subj}.odb",
            "records": n,
            "bytes": len(part_bytes),
        }

    # 8. Build bin/dicts.odb
    rankings_payload, scoring_rules = compute_rankings(sq)

    sch_norm_b = _encode_zero_regex_school_norms(derived_canons, target_norms)
    sch_ent_reg_b = bytes(norm_prov_map.get(r[5] or "", 0) for r in schools_db)

    sch_uid_ov_ids: list[int] = []
    sch_uid_ov_vals = bytearray()
    prev = 0
    for sid, u in school_uid_overrides:
        sch_uid_ov_ids.append(sid - prev)
        prev = sid
        sch_uid_ov_vals.extend(struct.pack("<I", u))
    sch_uid_ov_b = (
        struct.pack("<I", len(school_uid_overrides))
        + _pack_uvarints(sch_uid_ov_ids)
        + bytes(sch_uid_ov_vals)
    )

    sde_d: list[int] = []
    prev = 0
    for x in school_dict_to_entity:
        sde_d.append(_zigzag(x - prev))
        prev = x
    sde_b = _pack_uvarints(sde_d)

    p_ov_pids: list[int] = []
    p_ov_uids = bytearray()
    prev = 0
    for np, u in person_uid_overrides:
        p_ov_pids.append(np - prev)
        prev = np
        p_ov_uids.extend(struct.pack("<I", u))
    p_ov_b = (
        struct.pack("<I", len(person_uid_overrides))
        + _pack_uvarints(p_ov_pids)
        + bytes(p_ov_uids)
    )

    # Columnar notices (sorted by url for URL prefix sharing; u32 count prefixed)
    n_indexed = sorted(enumerate(notices_rows), key=lambda x: x[1][1] or "")
    notices_bin = bytearray(struct.pack("<I", len(notices_rows)))
    notices_bin.extend(_pack_uvarints([idx for idx, _ in n_indexed]))
    notices_bin.extend(b"".join(struct.pack("<Q", int(r[0])) for _, r in n_indexed))
    notices_bin.extend(_fc_nullable_list([r[1] for _, r in n_indexed]))
    notices_bin.extend(_fc_nullable_list([r[13] for _, r in n_indexed]))
    notices_bin.extend(_fc_nullable_list([r[15] for _, r in n_indexed]))
    notices_bin.extend(
        json.dumps(
            [
                [r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10], r[11], r[12], r[14], r[16], r[17]]
                for _, r in n_indexed
            ],
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8")
    )

    # Columnar sourceFiles (sorted by (url, archive_member); raw 32-byte sha256; u32 count prefixed)
    sf_indexed = sorted(enumerate(sf_rows), key=lambda x: (x[1][1] or "", x[1][2] or ""))
    sf_bin = bytearray(struct.pack("<I", len(sf_rows)))
    sf_bin.extend(_pack_uvarints([idx for idx, _ in sf_indexed]))
    sf_bin.extend(b"".join(struct.pack("<Q", int(r[0])) for _, r in sf_indexed))
    sf_bin.extend(_fc_nullable_list([r[1] for _, r in sf_indexed]))
    sf_bin.extend(_fc_nullable_list([r[2] for _, r in sf_indexed]))
    sf_bin.extend(_fc_nullable_list([r[3] for _, r in sf_indexed]))
    sf_rest_json = json.dumps(
        [[r[4], r[5], r[6], r[7], r[8], r[9]] for _, r in sf_indexed],
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")
    sf_bin.extend(struct.pack("<I", len(sf_rest_json)))
    sf_bin.extend(sf_rest_json)
    sha_idx: list[int] = []
    sha_raw = bytearray()
    for pos_i, (_, r) in enumerate(sf_indexed):
        if r[10]:
            sha_idx.append(pos_i)
            sha_raw.extend(bytes.fromhex(r[10]))
    sf_bin.extend(_pack_uvarints([len(sha_idx)] + sha_idx) + bytes(sha_raw))

    # Compact lossless rankings referencing school entity IDs & dense person entity IDs
    uid_to_sid = {r[1]: int(r[0]) for r in schools_db}
    old_uid_to_np = {f"p_{person_uid_by_old_pid[op]:08x}": np for op, np in old_to_new_pid.items()}
    compact_r_schools = [
        [
            uid_to_sid[s["schoolUid"]],
            round(s["totalScore"] * 10),
            round(s["decayedScore"] * 10),
            [[int(y) - 1950, round(v * 10)] for y, v in s["byRetireYear"].items()],
            [round(s["bySubject"].get(sb, 0.0) * 10) for sb in SUBJECTS],
            [round(s["bySubjectDecayed"].get(sb, 0.0) * 10) for sb in SUBJECTS],
            s["intlGold"],
            s["selectionCount"],
            s["nationalGold"],
            s["regionalFirst"],
            s["studentCount"],
            s["activeStudents"],
        ]
        for s in rankings_payload["schools"]
    ]
    compact_r_persons = [
        [
            old_uid_to_np[p["personUid"]],
            region_map.get(p["region"], p["region"]),
            [school_map.get(sc, sc) for sc in p["schools"]],
            p["minYear"],
            p["maxYear"],
            p["retireYear"],
            round(p["totalScore"] * 10),
            round(p["decayedScore"] * 10),
            [round(p["bySubject"].get(sb, 0.0) * 10) for sb in SUBJECTS],
            p["intlGold"],
            p["selectionCount"],
            p["nationalGold"],
            p["regionalFirst"],
            p["topAward"],
            p["eventCount"],
        ]
        for p in rankings_payload["persons"]
    ]

    dims_small = json.dumps(
        {
            "noticeSources": ns_rows,
            "noticeIssues": ni_rows,
            "sourceFileMirrors": sfm_rows,
            "catalogErrors": ce_rows,
            "schoolRegionOverrides": school_region_overrides,
            "schoolCanonOverrides": school_canon_overrides,
            "schoolAliasOverrides": school_alias_overrides,
            "personCohortOverrides": person_cohort_overrides,
            "rankings": {
                "refYear": rankings_payload["refYear"],
                "defaultDecay": rankings_payload["defaultDecay"],
                "subjectCalibration": rankings_payload["subjectCalibration"],
                "schools": compact_r_schools,
                "persons": compact_r_persons,
            },
            "scoringRules": scoring_rules,
        },
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")

    small_vocabs = b"".join(
        struct.pack("<I", len(b)) + b
        for b in ("\n".join(v).encode("utf-8") for v in (regions, grades, results, province_awards, norm_provs_set))
    )
    lookup_meta = (
        struct.pack("<I", len(region_id_to_nprov))
        + bytes(region_id_to_nprov)
        + struct.pack("<I", len(grade_coh_codes))
        + struct.pack(f"<{len(grade_coh_codes)}h", *grade_coh_codes)
    )
    schools_fc = _front_code_split(schools)
    reg_starts_b = struct.pack(f"<{len(reg_school_start)}I", *reg_school_start)
    char_tables = b"".join(
        struct.pack("<I", len(b)) + b
        for b in ("".join(v).encode("utf-8") for v in (c0_chars, c1_chars, c2_chars, g1_chars))
    )
    flat_top_c2 = [r2 for row in c1_top_c2 for r2 in row]
    c2_pred_b = (
        struct.pack("<III", num_top_c1, _TOP_C2_SLOTS, num_clusters)
        + _pack_uvarints(flat_top_c2)
        + bytes(c1_cluster)
    )
    global_rans_tbls = _pack_rans_tables(
        c0_tables + [c1_table, g1_table, nlen_table] + c2_slot_tables + c2_miss_tables + pk_tables
    )

    dicts_raw = bytearray()
    for chunk in (
        dims_small,
        bytes(notices_bin),
        bytes(sf_bin),
        small_vocabs,
        lookup_meta,
        schools_fc,
        reg_starts_b,
        sde_b,
        sch_norm_b,
        sch_ent_reg_b,
        sch_uid_ov_b,
        char_tables,
        c2_pred_b,
        p_ov_b,
        global_rans_tbls,
    ):
        dicts_raw.extend(struct.pack("<I", len(chunk)))
        dicts_raw.extend(chunk)

    dicts_def = _deflate_raw(bytes(dicts_raw))
    dicts_file = bin_dir / "dicts.odb"
    dicts_payload = struct.pack("<4sBBII", ODB_MAGIC, ODB_VERSION, 0, len(schools_db), total_persons) + dicts_def
    dicts_file.write_bytes(dicts_payload)
    dicts_meta: dict[str, int | str] = {
        "file": "bin/dicts.odb",
        "bytes": len(dicts_payload),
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
    # Remove legacy redundant JSON files now bundled inside dicts.odb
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

    bin_files = sorted(bin_dir.glob("*.odb"))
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
