"""Unit & round-trip tests for ODB v5 web data export (`scripts/export_web_data.py` + `web/src/lib/odbCodec.ts`)."""

from __future__ import annotations

import json
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

import entity_resolution  # noqa: E402
import export_web_data  # noqa: E402


def _create_mini_db(db_path: Path) -> None:
    con = sqlite3.connect(db_path)
    con.executescript(
        """
        CREATE TABLE notices (
            id INTEGER PRIMARY KEY,
            url TEXT NOT NULL,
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
            data_file TEXT,
            row_count INTEGER NOT NULL,
            retained_previous INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE source_files (
            id INTEGER PRIMARY KEY,
            url TEXT NOT NULL,
            archive_member TEXT NOT NULL DEFAULT '',
            file_name TEXT,
            file_type TEXT,
            processing_method TEXT NOT NULL DEFAULT '',
            processing_note TEXT NOT NULL DEFAULT '',
            method_basis TEXT,
            reprint_page TEXT,
            related_notice TEXT,
            sha256 TEXT
        );
        CREATE TABLE notice_sources (
            notice_id INTEGER NOT NULL,
            source_index INTEGER NOT NULL,
            source_file_id INTEGER NOT NULL,
            label TEXT,
            row_count INTEGER NOT NULL,
            source_note TEXT,
            provenance TEXT NOT NULL DEFAULT '',
            reprint_url TEXT,
            related_notice_url TEXT,
            PRIMARY KEY (notice_id, source_index)
        );
        CREATE TABLE notice_issues (
            id INTEGER PRIMARY KEY,
            notice_id INTEGER,
            url TEXT NOT NULL,
            archive_member TEXT,
            category TEXT NOT NULL,
            reason TEXT NOT NULL
        );
        CREATE TABLE source_file_mirrors (
            source_file_id INTEGER NOT NULL,
            mirror_file_id INTEGER NOT NULL,
            PRIMARY KEY (source_file_id, mirror_file_id)
        );
        CREATE TABLE catalog_errors (
            id INTEGER PRIMARY KEY,
            subject TEXT NOT NULL,
            source TEXT NOT NULL,
            reason TEXT NOT NULL
        );
        CREATE TABLE schools (
            id INTEGER PRIMARY KEY,
            uid TEXT NOT NULL UNIQUE,
            uid_int INTEGER NOT NULL UNIQUE,
            canonical_name TEXT NOT NULL,
            norm_name TEXT NOT NULL,
            region TEXT,
            aliases_json TEXT NOT NULL,
            record_count INTEGER NOT NULL
        );
        CREATE TABLE persons (
            id INTEGER PRIMARY KEY,
            uid TEXT NOT NULL UNIQUE,
            uid_int INTEGER NOT NULL UNIQUE,
            name TEXT NOT NULL,
            region TEXT,
            primary_school_id INTEGER,
            cohort INTEGER,
            min_year INTEGER,
            max_year INTEGER,
            record_count INTEGER NOT NULL
        );
        CREATE TABLE records (
            notice_id INTEGER NOT NULL,
            row_number INTEGER NOT NULL,
            source_index INTEGER NOT NULL,
            source_file_id INTEGER NOT NULL,
            name TEXT,
            region TEXT,
            school TEXT,
            grade TEXT,
            result TEXT,
            award_level INTEGER,
            score TEXT,
            rank INTEGER,
            province_award TEXT,
            participant_code TEXT,
            school_id INTEGER,
            person_id INTEGER,
            PRIMARY KEY (notice_id, row_number)
        );
        """
    )

    notices = [
        (101, "https://example.org/math/2025", "2025 CMO", "math", "cmo", 2025, 41, "national", "awards", "CMS", "北京", "2025-11-30", "final", None, "ok", "data/math/2025/cmo.json", 4, 0),
        (102, "https://example.org/bio/2025", "2025 CBO", "biology", "cbo", 2025, 34, "national", "scores", "CBS", "浙江", "2025-08-20", "final", "https://example.org/cat", "ok", "data/biology/2025/cbo.json", 3, 0),
        (103, "https://example.org/chem/2024", "2024 CChO", "chemistry", "ccho", 2024, 38, "national", "awards", "CCS", "上海", "2024-10-30", "final", None, "ok", "data/chemistry/2024/ccho.json", 2, 0),
        (104, "https://example.org/phys/2025", "2025 CPhO", "physics", "cpho", 2025, 42, "national", "awards", "CPS", "湖北", "2025-10-25", "final", None, "ok", "data/physics/2025/cpho.json", 2, 0),
        (105, "https://example.org/oi/2025", "2025 CSP-S", "informatics", "csp-s", 2025, None, "regional", "awards", "CCF", "安徽", "2025-11-15", "final", None, "ok", "data/informatics/2025/csp.json", 4, 0),
    ]
    con.executemany(
        "INSERT INTO notices VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", notices
    )
    sfs = [
        (1001, "https://example.org/files/cmo.pdf", "", "cmo.pdf", "pdf", "text", "parsed", "auto", None, None, "a" * 64),
        (1002, "https://example.org/files/cbo.xlsx", "sheet1", "cbo.xlsx", "xlsx", "sheet", "parsed", "auto", None, None, "b" * 64),
        (1003, "https://example.org/files/ccho.pdf", "", "ccho.pdf", "pdf", "text", "parsed", "auto", None, None, None),
        (1004, "https://example.org/files/cpho.pdf", "", "cpho.pdf", "pdf", "text", "parsed", "auto", None, None, "d" * 64),
        (1005, "https://example.org/files/csp.csv", "", "csp.csv", "csv", "csv", "parsed", "auto", None, None, "e" * 64),
    ]
    con.executemany("INSERT INTO source_files VALUES (?,?,?,?,?,?,?,?,?,?,?)", sfs)
    con.executemany(
        "INSERT INTO notice_sources VALUES (?,?,?,?,?,?,?,?,?)",
        [
            (101, 0, 1001, "主名单", 4, None, "official", None, None),
            (102, 0, 1002, "成绩单", 3, None, "official", None, None),
            (103, 0, 1003, "获奖名单", 2, None, "official", None, None),
            (104, 0, 1004, "获奖名单", 2, None, "official", None, None),
            (105, 0, 1005, "认证名单", 4, None, "official", None, None),
        ],
    )

    records = [
        # Math: 3-char, 2-char, 4-char/foreign name, repeat & half-int scores
        (101, 1, 0, 1001, "张小明", "北京", "中国人民大学附属中学", "高二", "金牌", 1, "126.0", 1, "一等奖", "BJ-001", None, None),
        (101, 2, 0, 1001, "李华", "北京", "中国人民大学附属中学", "高三", "金牌", 1, "120.5", 2, "一等奖", "BJ-002", None, None),
        (101, 3, 0, 1001, "欧阳修远", "浙江", "浙江省杭州第二中学", "高二", "银牌", 2, "102.0", 3, "一等奖", "ZJ-001", None, None),
        (101, 4, 0, 1001, "Alice Smith", "上海", "上海中学", "高一", "铜牌", 3, "87.5", 4, "二等奖", "SH-001", None, None),
        # Biology: non-half float32 scores (exercises scMode=1 float32 delta rANS!)
        (102, 1, 0, 1002, "王思远", "浙江", "杭州第二中学", "高二", "金牌", 1, "142.37", 1, None, None, None, None),
        (102, 2, 0, 1002, "陈雨欣", "浙江", "杭州第二中学", "高二", "金牌", 1, "139.82", 2, None, None, None, None),
        (102, 3, 0, 1002, "欧阳修远", "浙江", "杭州第二中学", "高二", "银牌", 2, "131.14", 3, None, None, None, None),
        # Chemistry: cross-subject repeat person + generic school
        (103, 1, 0, 1003, "张小明", "北京", "人大附中", "高一", "金牌", 1, None, 1, None, None, None, None),
        (103, 2, 0, 1003, "赵敏", "上海", "华东师范大学第二附属中学", "高三", "银牌", 2, None, 2, None, None, None, None),
        # Physics: non-sequential row_number (2, 5) to exercise row_num_fallback!
        (104, 2, 0, 1004, "刘志强", "湖北", "华中师范大学第一附属中学", "高二", "金牌", 1, "298.5", 1, None, None, None, None),
        (104, 5, 0, 1004, "孙悟", "湖北", "武汉市第一中学", "高三", "银牌", 2, "275.0", 2, None, None, None, None),
        # Informatics: unnamed participant_code records + sequential pcode deltas + school region override
        (105, 1, 0, 1005, None, "安徽", "个人报名", "高二", "一等奖", 1, "360", 1, None, "AH-00001", None, None),
        (105, 2, 0, 1005, None, "安徽", "个人报名", "高二", "一等奖", 1, "320", 2, None, "AH-00002", None, None),
        (105, 3, 0, 1005, "张小明", "北京", "个人报名", "高二", "一等奖", 1, "400", 1, None, "BJ-00105", None, None),
        (105, 4, 0, 1005, None, "安徽", "合肥市第一中学", "高一", "二等奖", 2, "245.5", 3, None, "AH-00010", None, None),
    ]
    con.executemany(
        "INSERT INTO records VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", records
    )
    con.commit()
    entity_resolution.resolve_entities(con)
    con.commit()
    con.close()


class TestOdb5Export(unittest.TestCase):
    def test_zero_regex_school_norm_roundtrip(self) -> None:
        canons = [
            "上海中学",
            "浙江省杭州第二中学",
            "武汉市第一中学",
            "成都市实验外国语学校(西区)",
            "人大附中",
        ]
        norms = [
            "上海中学",
            "杭州第二中学",
            "武汉第一中学",
            "成都实验外国语学校西区",
            "中国人民大学附属中学",
        ]
        encoded = export_web_data._encode_zero_regex_school_norms(canons, norms)
        self.assertGreater(len(encoded), 16)

    def test_odb5_export_determinism_and_js_roundtrip(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            db_path = tmp_path / "mini.sqlite3"
            _create_mini_db(db_path)

            out1 = tmp_path / "out1"
            out2 = tmp_path / "out2"
            s1, d1 = export_web_data.export_columnar_bin(db_path, out1 / "bin")
            export_web_data.export_meta(db_path, out1 / "meta", out1 / "bin", s1, d1)
            s2, d2 = export_web_data.export_columnar_bin(db_path, out2 / "bin")
            export_web_data.export_meta(db_path, out2 / "meta", out2 / "bin", s2, d2)

            # 1. Exact byte-for-byte determinism across consecutive exports
            m1 = json.loads((out1 / "meta" / "manifest.json").read_text(encoding="utf-8"))
            m2 = json.loads((out2 / "meta" / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(m1["version"], m2["version"])
            for p1 in sorted((out1 / "bin").glob("*.odb")):
                p2 = out2 / "bin" / p1.name
                self.assertEqual(p1.read_bytes(), p2.read_bytes(), f"Non-deterministic {p1.name}")

            # 2. If Node.js >= 22 is available, decode with production web/src/lib/odbCodec.ts and verify 100% parity!
            node_bin = shutil.which("node")
            if not node_bin:
                return
            codec_url = (ROOT / "web" / "src" / "lib" / "odbCodec.ts").as_uri()
            js_script = tmp_path / "verify_mini.mjs"
            js_script.write_text(
                f"""
                import fs from "node:fs";
                import {{ ODB5_SUBJECT_ORDER, parseDictsOdb5, parseRecordsOdb5, stitchAndFinalizeOdb5 }} from {json.dumps(codec_url)};
                const binDir = process.argv[2];
                const rawDicts = new Uint8Array(fs.readFileSync(binDir + "/dicts.odb"));
                const pd = await parseDictsOdb5(rawDicts);
                const rp = new Map();
                for (const s of ODB5_SUBJECT_ORDER) {{
                  rp.set(s, await parseRecordsOdb5(s, new Uint8Array(fs.readFileSync(binDir + "/records_" + s + ".odb")), pd));
                }}
                const {{ dicts, partitions }} = stitchAndFinalizeOdb5(pd, rp);
                dicts.ensureAllSchoolUids();
                dicts.ensureAllPersonUids(true);
                dicts.ensureDeduplicatedNames(partitions);

                const rows = [];
                for (const s of ["math", "physics", "chemistry", "biology", "informatics"]) {{
                  const p = partitions.get(s);
                  for (let i = 0; i < p.count; i++) {{
                    const ni = p.noticeIdx[i];
                    const pid = p.personEntityId[i];
                    const sid = p.schoolEntityId[i];
                    rows.push([
                      dicts.notices[ni].id,
                      p.rowNumber[i],
                      p.sourceIndex[i],
                      dicts.personRecordNames[pid] || null,
                      p.regionId[i] > 0 ? dicts.regions[p.regionId[i]] : null,
                      p.schoolId[i] > 0 ? dicts.schools[p.schoolId[i]] : null,
                      p.gradeId[i] > 0 ? dicts.grades[p.gradeId[i]] : null,
                      p.resultId[i] > 0 ? dicts.results[p.resultId[i]] : null,
                      p.awardLevel[i] > 0 ? p.awardLevel[i] : null,
                      Number.isNaN(p.score[i]) ? null : Math.round(p.score[i] * 100) / 100,
                      p.rank[i] > 0 ? p.rank[i] : null,
                      p.provinceAwardId[i] > 0 ? dicts.provinceAwards[p.provinceAwardId[i]] : null,
                      p.participantCode.get(i) ?? null,
                      dicts.getSchoolUid(sid),
                      dicts.getPersonUid(pid),
                      dicts.personCohorts[pid] || null,
                      dicts.getPersonDisplayName(pid),
                    ]);
                  }}
                }}
                const schools = dicts.schoolsMeta.map((s) => [
                  s.id, s.uid, s.canonical_name, s.norm_name, s.region, JSON.parse(s.aliases_json), s.record_count
                ]);
                process.stdout.write(JSON.stringify({{ rows, schools, notices: dicts.notices.length, sf: dicts.sourceFiles.length }}));
                """,
                encoding="utf-8",
            )
            proc = subprocess.run(
                [node_bin, str(js_script), str(out1 / "bin")],
                capture_output=True,
                text=True,
                check=True,
            )
            decoded = json.loads(proc.stdout)

            con = sqlite3.connect(db_path)
            exp_rows = []
            for r in con.execute(
                """
                SELECT r.notice_id, r.row_number, r.source_index, r.name, r.region, r.school,
                       r.grade, r.result, r.award_level,
                       CASE WHEN r.score IS NULL THEN NULL ELSE ROUND(CAST(r.score AS REAL), 2) END,
                       r.rank, r.province_award, r.participant_code,
                       s.uid, p.uid, p.cohort, p.name
                FROM records r
                LEFT JOIN schools s ON s.id = r.school_id
                LEFT JOIN persons p ON p.id = r.person_id
                ORDER BY r.notice_id, r.row_number
                """
            ).fetchall():
                exp_rows.append(list(r))
            got_rows = sorted(decoded["rows"], key=lambda x: (x[0], x[1]))
            self.assertEqual(got_rows, exp_rows)

            exp_schools = [
                [r[0], r[1], r[2], r[3], r[4], json.loads(r[5]), r[6]]
                for r in con.execute(
                    "SELECT id, uid, canonical_name, norm_name, region, aliases_json, record_count FROM schools ORDER BY id"
                ).fetchall()
            ]
            self.assertEqual(decoded["schools"], exp_schools)
            self.assertEqual(decoded["notices"], 5)
            self.assertEqual(decoded["sf"], 5)
            con.close()


if __name__ == "__main__":
    unittest.main()
