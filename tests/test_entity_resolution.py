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
        self.assertEqual(normalize_school("成都外国语学校（高二）"), "成都外国语学校")
        self.assertEqual(normalize_school("成都外国语学校 高二"), "成都外国语学校")
        self.assertEqual(normalize_school("德阳市成都外国语学校"), "德阳成都外国语学校")
        self.assertEqual(normalize_school("攀枝花市成都外国语学校"), "攀枝花成都外国语学校")
        self.assertEqual(normalize_school("成都外国语学校(德阳校区)"), "德阳成都外国语学校")
        self.assertEqual(normalize_school("南开(融侨)中学"), "南开融侨中学")
        self.assertEqual(normalize_school("德阳成外高级中学有限公司"), "德阳成都外国语高级中学")
        self.assertEqual(estimate_cohort(2024, "高二"), 2026)

    def test_cross_city_branch_schools_stay_separate(self):
        db = self._make_db()
        self._add_notice(db, 40, 2025, "informatics")
        rows = [
            (40, 1, "张三", "四川", "成都外国语学校"),
            (40, 2, "李四", "四川", "成都外国语学校（高二）"),
            (40, 3, "王五", "四川", "成都外国语学校 高二"),
            (40, 4, "赵六", "四川", "德阳成都外国语学校"),
            (40, 5, "钱七", "四川", "德阳市成都外国语学校"),
            (40, 6, "孙八", "四川", "成都外国语学校(德阳校区)"),
            (40, 7, "周九", "四川", "德阳成外高级中学有限公司"),
            (40, 8, "吴十", "四川", "攀枝花市成都外国语学校"),
            (40, 9, "郑一", "四川", "成都市新津区成实外高级中学有限公司"),
            (40, 10, "王二", "四川", "成都市新津区成实外高级中学"),
            (40, 11, "陈三", "四川", "成都市新津区成外学校"),
            (40, 12, "林四", "四川", "新津成外高级中学"),
        ]
        for nid, rn, name, reg, sch in rows:
            db.execute(
                "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (?, ?, 0, 1, ?, ?, ?)",
                (nid, rn, name, reg, sch),
            )
        s_cnt, _ = resolve_entities(db)
        # Expect 4 distinct schools:
        # 1. 成都外国语学校 (rows 1, 2, 3)
        # 2. 德阳成都外国语学校 (rows 4, 5, 6, 7)
        # 3. 攀枝花市成都外国语学校 (row 8)
        # 4. 成都市新津区成外学校 / 成实外高级中学 (rows 9, 10, 11, 12)
        self.assertEqual(s_cnt, 4)
        ids = dict(db.execute("SELECT row_number, school_id FROM records").fetchall())
        self.assertEqual(len({ids[1], ids[2], ids[3]}), 1)
        self.assertEqual(len({ids[4], ids[5], ids[6], ids[7]}), 1)
        self.assertEqual(len({ids[9], ids[10], ids[11], ids[12]}), 1)
        self.assertEqual(len({ids[1], ids[4], ids[8], ids[9]}), 4)

    def test_same_province_multi_city_homonymous_schools_stay_separate(self):
        db = self._make_db()
        self._add_notice(db, 50, 2025, "physics")
        rows = [
            (50, 1, "甲", "广东", "汕头市金山中学"),
            (50, 2, "乙", "广东", "汕头市金山中学"),
            (50, 3, "丙", "广东", "潮州市金山中学"),
            (50, 4, "丁", "广东", "潮州市金山中学"),
            (50, 5, "戊", "广东", "金山中学"),
            # Single-city unique school in Zhejiang should still merge
            (50, 6, "己", "浙江", "宁波市镇海中学"),
            (50, 7, "庚", "浙江", "宁波镇海中学"),
            (50, 8, "辛", "浙江", "浙江省镇海中学"),
            (50, 9, "壬", "浙江", "镇海中学"),
            (50, 10, "癸", "浙江", "浙江省宁波市镇海中学"),
        ]
        for nid, rn, name, reg, sch in rows:
            db.execute(
                "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (?, ?, 0, 1, ?, ?, ?)",
                (nid, rn, name, reg, sch),
            )
        resolve_entities(db)
        ids = dict(db.execute("SELECT row_number, school_id FROM records").fetchall())
        # 汕头市金山中学 != 潮州市金山中学
        self.assertNotEqual(ids[1], ids[3])
        # 宁波市镇海中学 == 宁波镇海中学 == 浙江省镇海中学 == 镇海中学 == 浙江省宁波市镇海中学
        self.assertEqual(len({ids[6], ids[7], ids[8], ids[9], ids[10]}), 1)

    def test_cross_province_prefixed_school_not_absorbed(self):
        db = self._make_db()
        self._add_notice(db, 60, 2025, "math")
        for i in range(1, 25):
            db.execute(
                "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (60, ?, 0, 1, ?, '江苏', '江苏省天一中学')",
                (i, f"苏{i}"),
            )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (60, 25, 0, 1, '皖1', '安徽', '淮北市天一中学')"
        )
        s_cnt, _ = resolve_entities(db)
        self.assertEqual(s_cnt, 2)

    def test_transitive_union_find_respects_year_span_cohort_and_notice(self):
        # Case 1: transitive year span > 6 (2015 -> 2020 -> 2025 via same_sid with missing region)
        db = self._make_db()
        self._add_notice(db, 70, 2015, "math")
        self._add_notice(db, 71, 2020, "math")
        self._add_notice(db, 72, 2025, "math")
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (70, 1, 0, 1, '陈浩', '浙江', '镇海中学')"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (71, 1, 0, 1, '陈浩', '', '镇海中学')"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (72, 1, 0, 1, '陈浩', '浙江', '镇海中学')"
        )
        _, p_cnt = resolve_entities(db)
        self.assertEqual(p_cnt, 2)

        # Case 2: transitive cohort conflict through an ungraded bridge record
        db2 = self._make_db()
        self._add_notice(db2, 80, 2019, "math")
        self._add_notice(db2, 81, 2020, "math")
        self._add_notice(db2, 82, 2021, "math")
        db2.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (80, 1, 0, 1, '林峰', '北京', '人大附中', '高三')"
        )  # cohort 2019
        db2.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (81, 1, 0, 1, '林峰', '北京', '清华附中', NULL)"
        )  # no cohort, same_reg + same subject + gap <= 1
        db2.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (82, 1, 0, 1, '林峰', '北京', '北大附中', '高一')"
        )  # cohort 2024
        _, p_cnt2 = resolve_entities(db2)
        self.assertEqual(p_cnt2, 2)

        # Case 3: transitive same-notice collision (A and C share notice 90, B bridges them)
        db3 = self._make_db()
        self._add_notice(db3, 90, 2023, "physics")
        self._add_notice(db3, 91, 2024, "physics")
        db3.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (90, 1, 0, 1, '周杰', '上海', '上海中学')"
        )
        db3.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (91, 1, 0, 1, '周杰', '上海', '华东师大二附中')"
        )
        db3.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (90, 2, 0, 1, '周杰', '上海', '复旦附中')"
        )
        _, p_cnt3 = resolve_entities(db3)
        self.assertEqual(p_cnt3, 2)


if __name__ == "__main__":
    unittest.main()
