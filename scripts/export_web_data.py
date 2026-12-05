"""Export olympiads.sqlite3 to compact static Parquet & JSON assets for Cloudflare Pages."""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import sqlite3
import tempfile
from datetime import datetime, timezone
from pathlib import Path

import duckdb

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DB = ROOT / "olympiads.sqlite3"
DEFAULT_OUT = ROOT / "web" / "public" / "data"
SUBJECTS = ("math", "physics", "chemistry", "biology", "informatics")
MAX_PAGES_FILE_BYTES = 25 * 1024 * 1024  # Cloudflare Pages 25 MiB single-file limit


def sha256_files(paths: list[Path]) -> str:
    h = hashlib.sha256()
    for p in sorted(paths):
        h.update(p.name.encode("utf-8"))
        with p.open("rb") as f:
            while chunk := f.read(1 << 20):
                h.update(chunk)
    return h.hexdigest()[:12]


def export_parquet(db_path: Path, parquet_dir: Path) -> dict[str, dict[str, int | str]]:
    parquet_dir.mkdir(parents=True, exist_ok=True)
    sq = sqlite3.connect(f"file:{db_path.as_posix()}?mode=ro", uri=True)
    con = duckdb.connect(":memory:")

    subject_meta: dict[str, dict[str, int | str]] = {}

    record_cols = (
        "notice_id",
        "row_number",
        "source_index",
        "source_file_id",
        "name",
        "region",
        "school",
        "grade",
        "result",
        "award_level",
        "score",
        "rank",
        "province_award",
        "participant_code",
    )
    record_types = (
        "{'notice_id': 'BIGINT', 'row_number': 'BIGINT', 'source_index': 'INTEGER', "
        "'source_file_id': 'BIGINT', 'name': 'VARCHAR', 'region': 'VARCHAR', "
        "'school': 'VARCHAR', 'grade': 'VARCHAR', 'result': 'VARCHAR', "
        "'award_level': 'INTEGER', 'score': 'DOUBLE', 'rank': 'BIGINT', "
        "'province_award': 'VARCHAR', 'participant_code': 'VARCHAR'}"
    )

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_root = Path(tmpdir)

        for subject in SUBJECTS:
            csv_path = tmp_root / f"records_{subject}.csv"
            cur = sq.execute(
                """
                SELECT
                    r.notice_id,
                    r.row_number,
                    r.source_index,
                    r.source_file_id,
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
                ORDER BY n.year DESC, r.region, r.school, r.award_level, r.name, r.notice_id, r.row_number
                """,
                (subject,),
            )
            with csv_path.open("w", encoding="utf-8", newline="") as f:
                writer = csv.writer(f)
                writer.writerow(record_cols)
                while batch := cur.fetchmany(50_000):
                    writer.writerows(
                        [tuple("\\N" if v is None else v for v in row) for row in batch]
                    )

            out_file = parquet_dir / f"records_{subject}.parquet"
            con.execute(
                f"""
                COPY (
                    SELECT * FROM read_csv(
                        '{csv_path.as_posix()}',
                        header = true,
                        delim = ',',
                        quote = '"',
                        escape = '"',
                        nullstr = '\\N',
                        columns = {record_types}
                    )
                ) TO '{out_file.as_posix()}' (
                    FORMAT PARQUET,
                    COMPRESSION 'ZSTD',
                    ROW_GROUP_SIZE 100000
                );
                """
            )
            row_count = con.execute(
                f"SELECT COUNT(*) FROM read_parquet('{out_file.as_posix()}')"
            ).fetchone()[0]
            subject_meta[subject] = {
                "parquetFile": f"parquet/records_{subject}.parquet",
                "records": int(row_count),
                "bytes": out_file.stat().st_size,
            }

        dim_specs = (
            (
                "notices",
                (
                    "id", "url", "title", "subject", "series", "year", "edition", "stage",
                    "record_type", "publisher", "region", "published_at", "publication_status",
                    "catalog_url", "status", "data_file", "row_count", "retained_previous",
                ),
                "{'id': 'BIGINT', 'url': 'VARCHAR', 'title': 'VARCHAR', 'subject': 'VARCHAR', 'series': 'VARCHAR', 'year': 'INTEGER', 'edition': 'INTEGER', 'stage': 'VARCHAR', 'record_type': 'VARCHAR', 'publisher': 'VARCHAR', 'region': 'VARCHAR', 'published_at': 'VARCHAR', 'publication_status': 'VARCHAR', 'catalog_url': 'VARCHAR', 'status': 'VARCHAR', 'data_file': 'VARCHAR', 'row_count': 'INTEGER', 'retained_previous': 'INTEGER'}",
                "SELECT id, url, title, subject, series, year, edition, stage, record_type, publisher, region, published_at, publication_status, catalog_url, status, data_file, row_count, retained_previous FROM notices ORDER BY year DESC, subject, id",
            ),
            (
                "source_files",
                (
                    "id", "url", "archive_member", "file_name", "file_type",
                    "processing_method", "processing_note", "method_basis",
                    "reprint_page", "related_notice", "sha256",
                ),
                "{'id': 'BIGINT', 'url': 'VARCHAR', 'archive_member': 'VARCHAR', 'file_name': 'VARCHAR', 'file_type': 'VARCHAR', 'processing_method': 'VARCHAR', 'processing_note': 'VARCHAR', 'method_basis': 'VARCHAR', 'reprint_page': 'VARCHAR', 'related_notice': 'VARCHAR', 'sha256': 'VARCHAR'}",
                "SELECT id, url, archive_member, file_name, file_type, processing_method, processing_note, method_basis, reprint_page, related_notice, sha256 FROM source_files ORDER BY id",
            ),
            (
                "notice_sources",
                (
                    "notice_id", "source_index", "source_file_id", "label", "row_count",
                    "source_note", "provenance", "reprint_url", "related_notice_url",
                ),
                "{'notice_id': 'BIGINT', 'source_index': 'INTEGER', 'source_file_id': 'BIGINT', 'label': 'VARCHAR', 'row_count': 'INTEGER', 'source_note': 'VARCHAR', 'provenance': 'VARCHAR', 'reprint_url': 'VARCHAR', 'related_notice_url': 'VARCHAR'}",
                "SELECT notice_id, source_index, source_file_id, label, row_count, source_note, provenance, reprint_url, related_notice_url FROM notice_sources ORDER BY notice_id, source_index",
            ),
            (
                "notice_issues",
                ("id", "notice_id", "url", "archive_member", "category", "reason"),
                "{'id': 'BIGINT', 'notice_id': 'BIGINT', 'url': 'VARCHAR', 'archive_member': 'VARCHAR', 'category': 'VARCHAR', 'reason': 'VARCHAR'}",
                "SELECT id, notice_id, url, archive_member, category, reason FROM notice_issues ORDER BY id",
            ),
        )

        for name, cols, col_types, select_sql in dim_specs:
            csv_path = tmp_root / f"{name}.csv"
            rows = sq.execute(select_sql).fetchall()
            with csv_path.open("w", encoding="utf-8", newline="") as f:
                writer = csv.writer(f)
                writer.writerow(cols)
                writer.writerows(
                    [tuple("\\N" if v is None else v for v in row) for row in rows]
                )
            out_file = parquet_dir / f"{name}.parquet"
            con.execute(
                f"""
                COPY (
                    SELECT * FROM read_csv(
                        '{csv_path.as_posix()}',
                        header = true,
                        delim = ',',
                        quote = '"',
                        escape = '"',
                        nullstr = '\\N',
                        columns = {col_types}
                    )
                ) TO '{out_file.as_posix()}' (FORMAT PARQUET, COMPRESSION 'ZSTD');
                """
            )

    sqlite_total = sq.execute("SELECT COUNT(*) FROM records").fetchone()[0]
    parquet_total = sum(int(m["records"]) for m in subject_meta.values())
    sq.close()
    con.close()

    if sqlite_total != parquet_total:
        raise RuntimeError(
            f"Row count mismatch: sqlite={sqlite_total} vs parquet={parquet_total}"
        )

    return subject_meta


def export_meta(
    db_path: Path,
    meta_dir: Path,
    parquet_dir: Path,
    subject_parquet_meta: dict[str, dict[str, int | str]],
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
        pm = subject_parquet_meta[s]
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

    parquet_files = sorted(parquet_dir.glob("*.parquet"))
    version = sha256_files(parquet_files)
    total_parquet_bytes = sum(p.stat().st_size for p in parquet_files)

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
            "parquetBytes": total_parquet_bytes,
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
    parquet_dir = out_dir / "parquet"
    meta_dir = out_dir / "meta"

    subject_meta = export_parquet(args.db, parquet_dir)
    export_meta(args.db, meta_dir, parquet_dir, subject_meta)
    verify_output(out_dir)


if __name__ == "__main__":
    main()
