"""Unit tests for deterministic school & person entity resolution."""

import sqlite3
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from build_database import SCHEMA
from entity_resolution import estimate_academic_year, estimate_cohort, normalize_school, resolve_entities


class EntityResolutionTests(unittest.TestCase):
    def _make_db(self) -> sqlite3.Connection:
        db = sqlite3.connect(":memory:")
        db.executescript(SCHEMA)
        db.execute(
            "INSERT INTO source_files VALUES (1, 'https://example.org/a.pdf', '', 'a.pdf', 'pdf', 'pdf_text', 'note', 'recorded', NULL, NULL, NULL)"
        )
        return db

    def _add_notice(
        self,
        db: sqlite3.Connection,
        nid: int,
        year: int,
        subject: str = "math",
        stage: str = "national",
        series: str = "cmo",
    ):
        db.execute(
            "INSERT INTO notices VALUES (?, ?, 't', ?, ?, ?, NULL, ?, 'award', 'pub', '北京', NULL, 'published', NULL, 'ok', NULL, 0, 0)",
            (nid, f"https://example.org/n/{nid}", subject, series, year, stage),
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

        # Case 2: transitive cohort conflict through an ungraded missing-school bridge record
        db2 = self._make_db()
        self._add_notice(db2, 80, 2019, "math")
        self._add_notice(db2, 81, 2020, "math")
        self._add_notice(db2, 82, 2021, "math")
        db2.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (80, 1, 0, 1, '林峰', '北京', '人大附中', '高三')"
        )  # cohort 2020
        db2.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (81, 1, 0, 1, '林峰', '北京', NULL, NULL)"
        )  # missing-school bridge, same_reg + same subject + gap <= 1
        db2.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (82, 1, 0, 1, '林峰', '北京', '人大附中', '高一')"
        )  # cohort 2024
        _, p_cnt2 = resolve_entities(db2)
        self.assertEqual(p_cnt2, 2)

        # Case 3: transitive same-notice collision (A and C share notice 90, missing-school B bridges them)
        db3 = self._make_db()
        self._add_notice(db3, 90, 2023, "physics")
        self._add_notice(db3, 91, 2024, "physics")
        db3.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (90, 1, 0, 1, '周杰', '上海', '上海中学')"
        )
        db3.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (91, 1, 0, 1, '周杰', '上海', NULL)"
        )
        db3.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (90, 2, 0, 1, '周杰', '上海', '上海中学')"
        )
        _, p_cnt3 = resolve_entities(db3)
        self.assertEqual(p_cnt3, 2)

    def test_international_no_school_merges_with_domestic_same_subject(self):
        db = self._make_db()
        self._add_notice(db, 100, 2025, "physics", stage="national", series="cpho")
        self._add_notice(db, 101, 2026, "physics", stage="selection", series="ipho")
        self._add_notice(db, 102, 2026, "physics", stage="international", series="ipho")
        self._add_notice(db, 103, 2026, "informatics", stage="regional", series="csp-j")

        # Same person: CPhO 2025 + IPhO selection 2026 + IPhO international 2026 (no school, region='中国')
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (100, 1, 0, 1, '胡可为', '辽宁', '大连市第二十四中学', '高三')"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (101, 1, 0, 1, '胡可为', '辽宁', '大连市第二十四中学', NULL)"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (102, 1, 0, 1, '胡可为', '中国', NULL, NULL)"
        )
        # Distinct homonym in informatics
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (103, 1, 0, 1, '胡可为', '广东', '清远市博爱学校', '七年级')"
        )
        _, p_cnt = resolve_entities(db)
        self.assertEqual(p_cnt, 2)
        pids = dict(db.execute("SELECT notice_id, person_id FROM records").fetchall())
        self.assertEqual(pids[100], pids[101])
        self.assertEqual(pids[100], pids[102])
        self.assertNotEqual(pids[100], pids[103])

    def test_international_stage_tier_disambiguation_and_ambiguity_guard(self):
        # Case 1: National/selection candidate wins over regional homonym
        db = self._make_db()
        self._add_notice(db, 110, 2024, "math", stage="national", series="cmo")
        self._add_notice(db, 111, 2024, "math", stage="regional", series="math-league")
        self._add_notice(db, 112, 2025, "math", stage="international", series="imo")
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (110, 1, 0, 1, '李嘉伦', '浙江省', '杭州学军中学')"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (111, 1, 0, 1, '李嘉伦', '江苏', '南京外国语学校')"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (112, 1, 0, 1, '李嘉伦', '中国', NULL)"
        )
        _, p_cnt = resolve_entities(db)
        self.assertEqual(p_cnt, 2)
        pids = dict(db.execute("SELECT notice_id, person_id FROM records").fetchall())
        self.assertEqual(pids[112], pids[110])
        self.assertNotEqual(pids[112], pids[111])

        # Case 2: Two regional homonyms in different provinces -> stays unmerged (3 entities)
        db2 = self._make_db()
        self._add_notice(db2, 120, 2008, "math", stage="regional", series="math-league")
        self._add_notice(db2, 121, 2008, "math", stage="regional", series="math-league")
        self._add_notice(db2, 122, 2008, "math", stage="international", series="imo")
        db2.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (120, 1, 0, 1, '陈卓', '天津', '南开中学')"
        )
        db2.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (121, 1, 0, 1, '陈卓', '湖北', '华师一附中')"
        )
        db2.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (122, 1, 0, 1, '陈卓', '中国', NULL)"
        )
        _, p_cnt2 = resolve_entities(db2)
        self.assertEqual(p_cnt2, 3)

    def test_province_nfkc_and_suffix_normalization_in_person_merge(self):
        db = self._make_db()
        self._add_notice(db, 130, 2024, "math", stage="national", series="cmo")
        self._add_notice(db, 131, 2024, "math", stage="regional", series="math-league")
        # U+2EC6 Kangxi Radical ⻄ vs normal 西
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (130, 1, 0, 1, '蒋名仪', '广\u2ec6', '南宁三中')"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (131, 1, 0, 1, '蒋名仪', '广西壮族自治区', '南宁市第三中学')"
        )
        _, p_cnt = resolve_entities(db)
        self.assertEqual(p_cnt, 1)

    def test_academic_year_and_cohort_for_winter_spring_summer_contests(self):
        # Autumn 2025 (2025-2026 AY) 高二 -> cohort 2027
        self.assertEqual(estimate_academic_year(2025, "csp-s", "regional"), 2025)
        self.assertEqual(estimate_cohort(2025, "高二", "csp-s", "regional"), 2027)
        # Winter camp Feb 2026 (still 2025-2026 AY) 高二 -> cohort 2027
        self.assertEqual(estimate_academic_year(2026, "noi-winter-camp", "special"), 2025)
        self.assertEqual(estimate_cohort(2026, "高二", "noi-winter-camp", "special"), 2027)
        # Biology league May 2026 (still 2025-2026 AY) 高二 -> cohort 2027
        self.assertEqual(estimate_academic_year(2026, "chsbo", "regional"), 2025)
        self.assertEqual(estimate_cohort(2026, "高二", "chsbo", "regional"), 2027)
        # NOI July 2026 (still 2025-2026 AY) 高二 -> cohort 2027
        self.assertEqual(estimate_academic_year(2026, "noi", "national"), 2025)
        self.assertEqual(estimate_cohort(2026, "高二", "noi", "national"), 2027)
        # IOI 2027 selection (from NOI 2026, 2025-2026 AY) 高二 -> cohort 2027
        self.assertEqual(estimate_academic_year(2027, "ioi", "selection"), 2025)
        self.assertEqual(estimate_cohort(2027, "高二", "ioi", "selection"), 2027)

    def test_same_academic_year_different_schools_never_merge(self):
        db = self._make_db()
        # Same province, same name, same academic year (2025-2026), different schools -> MUST NOT merge
        # Even across calendar years: autumn 2025 (AY 2025) vs summer NOI 2026 (AY 2025)
        self._add_notice(db, 140, 2025, "chemistry", stage="regional", series="ccho")
        self._add_notice(db, 141, 2025, "informatics", stage="regional", series="csp-s")
        self._add_notice(db, 142, 2026, "informatics", stage="national", series="noi")
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (140, 1, 0, 1, '王钰博', '内蒙古', '鄂尔多斯市第一中学', NULL)"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (141, 1, 0, 1, '王钰博', '内蒙古', '呼和浩特市第二中学', '高二')"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (142, 1, 0, 1, '王钰博', '内蒙古', '鄂尔多斯市第一中学', '高二')"
        )
        _, p_cnt = resolve_entities(db)
        self.assertEqual(p_cnt, 2)
        pids = dict(db.execute("SELECT notice_id, person_id FROM records").fetchall())
        self.assertEqual(pids[140], pids[142])
        self.assertNotEqual(pids[140], pids[141])

    def test_cross_academic_year_school_transition_still_merges(self):
        db = self._make_db()
        # Middle school (AY 2023, 初三) -> High school (AY 2024, 高一) in same province -> allowed to merge
        self._add_notice(db, 150, 2023, "informatics", stage="regional", series="csp-s")
        self._add_notice(db, 151, 2024, "informatics", stage="national", series="noi")
        self._add_notice(db, 152, 2024, "informatics", stage="regional", series="csp-s")
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (150, 1, 0, 1, '王钰博', '内蒙古', '内蒙古农业大学附属中学', '初三')"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (151, 1, 0, 1, '王钰博', '内蒙古', '内蒙古农业大学附属中学', '初三')"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (152, 1, 0, 1, '王钰博', '内蒙古', '呼和浩特市第二中学', '高一')"
        )
        _, p_cnt = resolve_entities(db)
        self.assertEqual(p_cnt, 1)

    def test_distinct_high_schools_never_merge_even_across_years(self):
        db = self._make_db()
        # Same province, same cohort (2019), different academic years, but two distinct high schools -> MUST NOT merge
        self._add_notice(db, 160, 2017, "math", stage="national", series="cmo")
        self._add_notice(db, 161, 2018, "physics", stage="regional", series="cpho")
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (160, 1, 0, 1, '李一笑', '江苏', '江苏省天一中学', '高二')"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (161, 1, 0, 1, '李一笑', '江苏', '江苏省海安高级中学', '高三')"
        )
        _, p_cnt = resolve_entities(db)
        self.assertEqual(p_cnt, 2)

    def test_intracity_campus_variants_merge_for_same_person(self):
        db = self._make_db()
        self._add_notice(db, 170, 2025, "informatics", stage="regional", series="csp-s")
        self._add_notice(db, 171, 2025, "math", stage="regional", series="math-league")
        self._add_notice(db, 172, 2026, "math", stage="national", series="cmo")
        self._add_notice(db, 173, 2025, "chemistry", stage="regional", series="ccho")
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (170, 1, 0, 1, '王钰博', '内蒙古', '呼和浩特市第二中学', '高二')"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (171, 1, 0, 1, '王钰博', '内蒙古', '呼和浩特市第二中学(如意校区)', '高二')"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (172, 1, 0, 1, '王钰博', '内蒙古', '呼和浩特市第二中学(呼伦校区)', '高三')"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (173, 1, 0, 1, '王钰博', '内蒙古', '鄂尔多斯市第一中学', NULL)"
        )
        _, p_cnt = resolve_entities(db)
        self.assertEqual(p_cnt, 2)
        pids = dict(db.execute("SELECT notice_id, person_id FROM records").fetchall())
        self.assertEqual(len({pids[170], pids[171], pids[172]}), 1)
        self.assertNotEqual(pids[170], pids[173])

    def test_unanchored_international_records_do_not_merge_across_subjects_or_long_gaps(self):
        db = self._make_db()
        # 1998 IBO vs 2002 IBO (4-year gap, unanchored) -> MUST split
        self._add_notice(db, 180, 1998, "biology", stage="international", series="ibo")
        self._add_notice(db, 181, 2002, "biology", stage="international", series="ibo")
        # 1997 IChO vs 2003 IMO (different subjects, unanchored) -> MUST split
        self._add_notice(db, 182, 1997, "chemistry", stage="international", series="icho")
        self._add_notice(db, 183, 2003, "math", stage="international", series="imo")
        # 1993 IOI vs 1994 IOI (consecutive years, same subject) -> MUST merge
        self._add_notice(db, 184, 1993, "informatics", stage="international", series="ioi")
        self._add_notice(db, 185, 1994, "informatics", stage="international", series="ioi")
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (180, 1, 0, 1, '凌晨', '中国', NULL)"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (181, 1, 0, 1, '凌晨', '中国', NULL)"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (182, 1, 0, 1, '周游', '中国', NULL)"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (183, 1, 0, 1, '周游', '中国', NULL)"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (184, 1, 0, 1, '黄天明', '中国', NULL)"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school) VALUES (185, 1, 0, 1, '黄天明', '中国', NULL)"
        )
        _, p_cnt = resolve_entities(db)
        self.assertEqual(p_cnt, 5)
        pids = dict(db.execute("SELECT notice_id, person_id FROM records").fetchall())
        self.assertNotEqual(pids[180], pids[181])
        self.assertNotEqual(pids[182], pids[183])
        self.assertEqual(pids[184], pids[185])

    def test_cjk_radicals_numeric_schools_and_extended_grades(self):
        self.assertEqual(normalize_school("中国人\u2ea0大学附属中学"), "中国人民大学附属中学")
        self.assertEqual(normalize_school("北京市第一〇一中学"), "第一零一中学")
        self.assertEqual(normalize_school("北京市第一 0 一中学"), "第一零一中学")
        self.assertEqual(normalize_school("北京市第101中学"), "第一零一中学")
        self.assertEqual(normalize_school("芜湖市第27中学"), "芜湖第二十七中学")
        self.assertEqual(normalize_school("芜湖市第27中学"), normalize_school("芜湖市第二十七中学"))
        self.assertEqual(estimate_cohort(2021, "高中一年级", "math-league", "regional"), 2024)
        self.assertEqual(estimate_cohort(2023, "高2021级", "chsbo", "regional"), 2024)
        self.assertEqual(estimate_cohort(2020, "初四", "csp-s", "regional"), 2024)

    def test_primary_to_high_school_span_preserved(self):
        db = self._make_db()
        # Primary (AY 2019) -> Middle (AY 2021-2023) -> High (AY 2024-2025, IOI 2027 selection)
        self._add_notice(db, 190, 2019, "informatics", stage="regional", series="csp-j")
        self._add_notice(db, 191, 2021, "informatics", stage="regional", series="csp-j")
        self._add_notice(db, 192, 2024, "informatics", stage="regional", series="csp-s")
        self._add_notice(db, 193, 2027, "informatics", stage="selection", series="ioi")
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (190, 1, 0, 1, '殷骏', '重庆', '西南大学附属小学', '小学/无')"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (191, 1, 0, 1, '殷骏', '重庆', '重庆市鲁能巴蜀中学校', '初一')"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (192, 1, 0, 1, '殷骏', '重庆', '重庆市巴蜀中学校', '高一')"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (193, 1, 0, 1, '殷骏', '重庆', '重庆市巴蜀中学校', '高二')"
        )
        _, p_cnt = resolve_entities(db)
        self.assertEqual(p_cnt, 1)

    def test_homonymous_city_and_county_schools_stay_separate(self):
        db = self._make_db()
        self._add_notice(db, 200, 2024, "physics", stage="regional", series="cpho")
        self._add_notice(db, 201, 2025, "physics", stage="regional", series="cpho")
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (200, 1, 0, 1, '刘宇轩', '湖南', '长沙市第一中学', '高二')"
        )
        db.execute(
            "INSERT INTO records (notice_id, row_number, source_index, source_file_id, name, region, school, grade) VALUES (201, 1, 0, 1, '刘宇轩', '湖南', '长沙县第一中学', '高三')"
        )
        s_cnt, p_cnt = resolve_entities(db)
        self.assertEqual(s_cnt, 2)
        self.assertEqual(p_cnt, 2)


if __name__ == "__main__":
    unittest.main()
