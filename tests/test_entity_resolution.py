"""Unit tests for deterministic school & person entity resolution."""

import sqlite3
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from build_database import SCHEMA
from entity_resolution import estimate_cohort, normalize_school, resolve_entities


class EntityResolutionTests(unittest.TestCase):
    def _make_db(self) -> sqlite3.Connection:
        db = sqlite3.connect(":memory:")
        db.executescript(SCHEMA)
        db.execute(
            "INSERT INTO source_files VALUES (1, 'https://example.org/a.pdf', '', 'a.pdf', 'pdf', 'pdf_text', 'note', 'recorded', NULL, NULL, NULL)"
        )
        return db

    def _add_notice(self, db: sqlite3.Connection, nid: int, year: int, subject: str = "math"):
        db.execute(
            "INSERT INTO notices VALUES (?, ?, 't', ?, 'cmo', ?, NULL, 'national', 'award', 'pub', '北京', NULL, 'published', NULL, 'ok', NULL, 0, 0)",
            (nid, f"https://example.org/n/{nid}", subject, year),
        )
        db.execute(
            "INSERT INTO notice_sources VALUES (?, 0, 1, NULL, 0, NULL, 'primary', NULL, NULL)",
            (nid,),
        )

    def test_same_school_different_cohort_split(self):
        db = self._make_db()
        self._add_notice(db, 10, 2024, "math")
        self._add_notice(db, 11, 2024, "physics")
        # Same school, same name, different grades in 2024 -> cohort 2027 vs cohort 2025 -> MUST split!
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (10, 1, 0, 1, '王伟', '北京', '中国人民大学附属中学', '高一')"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (11, 1, 0, 1, '王伟', '北京', '人大附中', '高三')"
        )
        s_cnt, p_cnt = resolve_entities(db)
        self.assertEqual(s_cnt, 1)  # 人大附中 & 中国人民大学附属中学 unified to 1 school entity
        self.assertEqual(p_cnt, 2)  # Different cohorts split into 2 distinct person entities

    def test_same_notice_same_school_homonym_split(self):
        db = self._make_db()
        self._add_notice(db, 20, 2025, "informatics")
        # Two rows in the exact same notice with same name and school -> MUST split!
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (20, 1, 0, 1, '张明', '浙江', '浙江省镇海中学', '高二')"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (20, 2, 0, 1, '张明', '浙江', '浙江省镇海中学', '高二')"
        )
        s_cnt, p_cnt = resolve_entities(db)
        self.assertEqual(s_cnt, 1)
        self.assertEqual(p_cnt, 2)
        uids = [r[0] for r in db.execute("SELECT uid FROM persons ORDER BY id").fetchall()]
        self.assertEqual(len(set(uids)), 2)

    def test_same_person_across_years_merged(self):
        db = self._make_db()
        self._add_notice(db, 30, 2023, "math")
        self._add_notice(db, 31, 2024, "math")
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (30, 1, 0, 1, '李华', '上海', '上海市上海中学', '高一')"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (31, 1, 0, 1, '李华', '上海', '上海中学', '高二')"
        )
        s_cnt, p_cnt = resolve_entities(db)
        self.assertEqual(s_cnt, 1)
        self.assertEqual(p_cnt, 1)

    def test_helpers(self):
        self.assertEqual(normalize_school("人大附中"), "中国人民大学附属中学")
        self.assertEqual(estimate_cohort(2024, "高二"), 2026)


if __name__ == "__main__":
    unittest.main()
