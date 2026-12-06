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
    for p in PROVINCE_PREFIXES:
        if s.startswith(p) and len(s) - len(p) >= 3:
            rem = s[len(p):]
            if not _GENERIC_SCHOOL_RE.match(rem):
                s = rem
            break
    if s in SCHOOL_ALIAS_MAP:
        return SCHOOL_ALIAS_MAP[s]
    m = _CITY_PREFIX_RE.match(s)
    if m and len(s) - len(m.group(0)) >= 3:
        rem = s[len(m.group(0)):]
        if not _GENERIC_SCHOOL_RE.match(rem):
            s = rem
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
    # Optional manual overrides (reserved for future curated splits/merges)
    _overrides = {}
    if overrides_path and overrides_path.is_file():
        _overrides = json.loads(overrides_path.read_bytes())

    rows = db.execute(
        """
        SELECT
            r.notice_id, r.row_number, r.name, r.region, r.school,
            r.grade, r.participant_code, n.subject, n.year
        FROM records AS r
        JOIN notices AS n ON n.id = r.notice_id
        ORDER BY r.notice_id, r.row_number
        """
    ).fetchall()

    # ------------------------------------------------------------------
    # Phase 1: School entity resolution
    # ------------------------------------------------------------------
    # First pass: determine dominant region for each normalized school name
    norm_region_counts: dict[str, Counter[str]] = defaultdict(Counter)
    for _, _, _, region, school, _, _, _, _ in rows:
        ns = normalize_school(school)
        if not ns:
            continue
        reg = (region or "").strip()
        if reg:
            norm_region_counts[ns][reg] += 1

    # Decide school entity key for each record:
    # - Generic names (e.g. "第一中学", "实验中学") MUST be keyed by (region, norm_school)
    #   so different provinces don't collide.
    # - Non-generic names (e.g. "中国人民大学附属中学", "镇海中学") merge across missing region
    #   and unify onto their dominant region unless they genuinely exist with high volume in 2+ provinces.
    def school_key_for(raw_school: str | None, raw_region: str | None) -> tuple[str, str] | None:
        ns = normalize_school(raw_school)
        if not ns:
            return None
        reg = (raw_region or "").strip()
        reg_counts = norm_region_counts.get(ns)
        if _is_generic_school(ns):
            return (reg, ns)
        if not reg:
            # Attach missing-region record (e.g. IMO/national team) to dominant province
            dom = reg_counts.most_common(1)[0][0] if reg_counts else ""
            return (dom, ns)
        if reg_counts and len(reg_counts) == 1:
            return (reg, ns)
        # Non-generic school appearing in multiple provinces: keep (reg, ns) distinct
        # unless the other province is a tiny typo (< 5% and <= 2 records)
        if reg_counts:
            top_reg, top_cnt = reg_counts.most_common(1)[0]
            if reg != top_reg and reg_counts[reg] <= 2 and top_cnt >= 20:
                return (top_reg, ns)
        return (reg, ns)

    school_raw_counts: dict[tuple[str, str], Counter[str]] = defaultdict(Counter)
    school_record_counts: Counter[tuple[str, str]] = Counter()
    record_school_keys: list[tuple[str, str] | None] = []

    for _, _, _, region, school, _, _, _, _ in rows:
        sk = school_key_for(school, region)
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
        # Step 1: bucket by (region, school_id_or_0)
        buckets: dict[tuple[str, int], list[int]] = defaultdict(list)
        for i in idxs:
            reg = (rows[i][3] or "").strip()
            sk = record_school_keys[i]
            sid = school_key_to_id[sk] if sk is not None else 0
            buckets[(reg, sid)].append(i)

        # Step 2: within each (region, school_id) bucket, split on:
        #   a) year gap > 6 years
        #   b) cohort conflict (|c1 - c2| >= 2)
        #   c) same-notice collision (two rows in the EXACT same notice cannot be the same person)
        base_clusters: list[dict] = []
        for (reg, sid), b_idxs in buckets.items():
            # Sort by (year_or_0, notice_id, row_number)
            b_idxs.sort(key=lambda i: (rows[i][8] or 0, rows[i][0], rows[i][1]))
            sub_clusters: list[dict] = []

            for i in b_idxs:
                notice_id = rows[i][0]
                year = rows[i][8]
                grade = rows[i][5]
                cohort = estimate_cohort(year, grade)
                subj = rows[i][7]

                # Find best compatible sub-cluster in this bucket
                placed = False
                for sc in reversed(sub_clusters):
                    # Hard rule 1: same notice_id cannot contain the same person twice
                    if notice_id in sc["notices"]:
                        continue
                    # Hard rule 2: year span <= 6
                    if year is not None and sc["min_y"] is not None and sc["max_y"] is not None:
                        if max(sc["max_y"], year) - min(sc["min_y"], year) > 6:
                            continue
                    # Hard rule 3: cohort conflict >= 2 years -> distinct people at same school!
                    if cohort is not None and sc["cohorts"]:
                        avg_c = round(sum(sc["cohorts"]) / len(sc["cohorts"]))
                        if abs(cohort - avg_c) >= 2:
                            continue
                    # Compatible -> attach
                    sc["idxs"].append(i)
                    sc["notices"].add(notice_id)
                    sc["subjects"].add(subj)
                    if year is not None:
                        sc["min_y"] = year if sc["min_y"] is None else min(sc["min_y"], year)
                        sc["max_y"] = year if sc["max_y"] is None else max(sc["max_y"], year)
                    if cohort is not None:
                        sc["cohorts"].append(cohort)
                    placed = True
                    break

                if not placed:
                    sub_clusters.append(
                        {
                            "reg": reg,
                            "sid": sid,
                            "idxs": [i],
                            "notices": {notice_id},
                            "subjects": {subj},
                            "min_y": year,
                            "max_y": year,
                            "cohorts": [cohort] if cohort is not None else [],
                        }
                    )

            for sc in sub_clusters:
                sc["cohort"] = round(sum(sc["cohorts"]) / len(sc["cohorts"])) if sc["cohorts"] else None
                base_clusters.append(sc)

        # Step 3: high-confidence Union-Find merge across buckets of the same name
        n_c = len(base_clusters)
        if n_c > 1:
            parent = list(range(n_c))

            def find(x: int) -> int:
                while parent[x] != x:
                    parent[x] = parent[parent[x]]
                    x = parent[x]
                return x

            for i in range(n_c):
                for j in range(i + 1, n_c):
                    ri, rj = find(i), find(j)
                    if ri == rj:
                        continue
                    a, b = base_clusters[i], base_clusters[j]

                    # Never merge if they share a notice_id (two people in the same notice)
                    if a["notices"] & b["notices"]:
                        continue

                    # Year span check
                    if a["min_y"] is not None and b["min_y"] is not None:
                        if max(a["max_y"], b["max_y"]) - min(a["min_y"], b["min_y"]) > 6:
                            continue

                    # Cohort conflict check
                    if a["cohort"] is not None and b["cohort"] is not None:
                        if abs(a["cohort"] - b["cohort"]) >= 2:
                            continue

                    same_sid = a["sid"] > 0 and a["sid"] == b["sid"]
                    same_reg = bool(a["reg"] and b["reg"] and a["reg"] == b["reg"])
                    one_missing_reg = not a["reg"] or not b["reg"]

                    merge = False
                    if same_sid and (same_reg or one_missing_reg):
                        merge = True
                    elif same_reg:
                        if a["cohort"] is not None and b["cohort"] is not None and abs(a["cohort"] - b["cohort"]) <= 1:
                            merge = True
                        elif (a["subjects"] & b["subjects"]) and a["min_y"] is not None and b["min_y"] is not None:
                            gap = max(0, max(a["min_y"], b["min_y"]) - min(a["max_y"], b["max_y"]))
                            if gap <= 1:
                                merge = True

                    if merge:
                        parent[ri] = rj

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
