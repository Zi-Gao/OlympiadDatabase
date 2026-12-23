"""Unit & mathematical invariant tests for the scientific scoring system (`scripts/scoring.py`)."""

from __future__ import annotations

import sqlite3
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

import scoring  # noqa: E402
from export_web_data import compute_rankings  # noqa: E402


class TestScoringNormalization(unittest.TestCase):
    def test_non_award_records_return_none(self) -> None:
        self.assertIsNone(scoring.normalize_effective_event("math", "cmo", "national", "entries", None, None))
        self.assertIsNone(scoring.normalize_effective_event("informatics", "cts", "special", "awards", 0, "未获奖"))
        self.assertIsNone(scoring.normalize_effective_event("informatics", "noi-online-s", "other", "entries", None, None))
        self.assertIsNone(scoring.normalize_effective_event("informatics", "noi-online-j", "other", "scores", None, None))
        self.assertIsNone(scoring.normalize_effective_event("informatics", "csp-s", "regional", "selection", None, "B"))
        self.assertIsNone(scoring.normalize_effective_event("physics", "cpho", "regional", "awards", 0, None))
        self.assertIsNone(scoring.normalize_effective_event("biology", "chsbo", "regional", "scores", 0, None))

    def test_special_normalization_cases(self) -> None:
        self.assertEqual(
            scoring.normalize_effective_event("informatics", "noi", "national", "awards", None, "金牌分数线上选手"),
            ("informatics", "national", "noi-d", 1),
        )
        self.assertEqual(
            scoring.normalize_effective_event("informatics", "noi", "national", "awards", None, "银牌分数线上选手"),
            ("informatics", "national", "noi-d", 2),
        )
        self.assertEqual(
            scoring.normalize_effective_event("informatics", "noi", "national", "awards", None, "铜牌分数线上选手"),
            ("informatics", "national", "noi-d", 3),
        )
        self.assertEqual(
            scoring.normalize_effective_event("math", "math-league", "regional", "awards", None, "浙江省一等奖"),
            ("math", "regional", "math-league", 1),
        )
        self.assertEqual(
            scoring.normalize_effective_event("physics", "idpho", "international", "scores", 1, "金牌"),
            ("physics", "international", "idpho", 1),
        )
        self.assertEqual(
            scoring.normalize_effective_event("math", "imo", "selection", "selection", None, "国家集训队"),
            ("math", "selection", "imo", 0),
        )

    def test_contest_dedup_key_merges_same_contest_only(self) -> None:
        ev_gold = ("math", "international", "imo", 1)
        ev_team = ("math", "international", "imo", 0)
        self.assertEqual(scoring.contest_dedup_key(2025, ev_gold), scoring.contest_dedup_key(2025, ev_team))
        # Different years do NOT collide (pure accumulation across years)
        self.assertNotEqual(scoring.contest_dedup_key(2024, ev_gold), scoring.contest_dedup_key(2025, ev_gold))
        # NOI formal & NOI-D share the same contest slot in the same year
        self.assertEqual(
            scoring.contest_dedup_key(2024, ("informatics", "national", "noi", 1)),
            scoring.contest_dedup_key(2024, ("informatics", "national", "noi-d", 1)),
        )

    def test_contest_repeat_key_groups_same_series_across_years(self) -> None:
        self.assertEqual(
            scoring.contest_repeat_key(("math", "international", "imo", 1)),
            scoring.contest_repeat_key(("math", "international", "imo", 2)),
        )
        # NOI formal & NOI-D share the same national informatics repeat bucket
        self.assertEqual(
            scoring.contest_repeat_key(("informatics", "national", "noi", 1)),
            scoring.contest_repeat_key(("informatics", "national", "noi-d", 2)),
        )
        # Different stages remain distinct
        self.assertNotEqual(
            scoring.contest_repeat_key(("math", "international", "imo", 1)),
            scoring.contest_repeat_key(("math", "selection", "imo", 0)),
        )

    def test_weighted_pava_enforces_strict_monotonicity(self) -> None:
        smoothed = scoring._weighted_pava_decreasing([(1, 15.0, 20), (2, 20.0, 40), (3, 10.0, 50)])
        self.assertGreater(smoothed[1], smoothed[2])
        self.assertGreater(smoothed[2], smoothed[3])


class TestScoringSyntheticModel(unittest.TestCase):
    def test_synthetic_pyramid_and_symmetry(self) -> None:
        rows = []
        pid = 1
        for sub in scoring.SUBJECTS:
            wser = scoring.WORLD_CANON[sub]
            nser = scoring.MAINLINE_NATIONAL[sub]
            rser = scoring.MAINLINE_REGIONAL[sub]
            for yr in (2022, 2023, 2024):
                # 5 world gold, 50 selection, 100 nat1, 150 nat2, 100 nat3, 600 reg1, 1200 reg2, 1800 reg3
                for _ in range(5):
                    rows.append((pid, yr, sub, wser, "international", "scores", 1, "Gold", "北京", "测试中学"))
                    pid += 1
                for _ in range(50):
                    rows.append((pid, yr, sub, wser, "selection", "selection", None, "国家集训队", "北京", "测试中学"))
                    pid += 1
                for lv, cnt in ((1, 100), (2, 150), (3, 100)):
                    for _ in range(cnt):
                        rows.append((pid, yr, sub, nser, "national", "awards", lv, f"{lv}等奖", "北京", "测试中学"))
                        pid += 1
                for lv, cnt in ((1, 600), (2, 1200), (3, 1800)):
                    for i in range(cnt):
                        reg = f"省{i % 30}"
                        rows.append((pid, yr, sub, rser, "regional", "awards", lv, f"{lv}等奖", reg, "测试中学"))
                        pid += 1

        model = scoring.build_scoring_model(rows)
        rules = model.export_rules_dict()
        self.assertEqual(rules["beta"], 0.6)
        self.assertEqual(rules["repeatRule"], "harmonic")
        self.assertNotIn("sameOverlap", rules)
        self.assertNotIn("crossOverlap", rules)
        self.assertNotIn("eventInfo", rules)

        # Five-subject apex & selection symmetry
        for sub in scoring.SUBJECTS:
            wser = scoring.WORLD_CANON[sub]
            nser = scoring.MAINLINE_NATIONAL[sub]
            rser = scoring.MAINLINE_REGIONAL[sub]
            self.assertAlmostEqual(model.event_points[(sub, "international", wser, 1)], 1000.0, places=3)
            self.assertGreater(
                model.event_points[(sub, "international", wser, 1)],
                model.event_points[(sub, "international", wser, 2)],
            )
            self.assertGreater(
                model.event_points[(sub, "international", wser, 2)],
                model.event_points[(sub, "international", wser, 3)],
            )
            self.assertGreater(
                model.event_points[(sub, "international", wser, 3)],
                model.event_points[(sub, "selection", wser, 0)],
            )
            self.assertGreater(
                model.event_points[(sub, "selection", wser, 0)],
                model.event_points[(sub, "national", nser, 1)],
            )
            self.assertGreater(
                model.event_points[(sub, "national", nser, 1)],
                model.event_points[(sub, "national", nser, 2)],
            )
            self.assertGreater(
                model.event_points[(sub, "national", nser, 2)],
                model.event_points[(sub, "national", nser, 3)],
            )
            self.assertGreater(
                model.event_points[(sub, "national", nser, 3)],
                model.event_points[(sub, "regional", rser, 1)],
            )
            self.assertGreater(
                model.event_points[(sub, "regional", rser, 1)],
                model.event_points[(sub, "regional", rser, 2)],
            )
            self.assertGreater(
                model.event_points[(sub, "regional", rser, 2)],
                model.event_points[(sub, "regional", rser, 3)],
            )


@unittest.skipUnless((ROOT / "olympiads.sqlite3").exists(), "olympiads.sqlite3 not built")
class TestScoringRealDatabaseInvariants(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        con = sqlite3.connect(ROOT / "olympiads.sqlite3")
        try:
            cls.rankings, cls.rules = compute_rankings(con)
        finally:
            con.close()
        cls.pts = cls.rules["eventPoints"]

    def test_no_overlap_fields_exported(self) -> None:
        self.assertEqual(self.rules["version"], 2)
        self.assertEqual(self.rules["beta"], 0.6)
        self.assertEqual(self.rules["repeatRule"], "harmonic")
        self.assertNotIn("sameOverlap", self.rules)
        self.assertNotIn("crossOverlap", self.rules)
        self.assertNotIn("eventInfo", self.rules)

    def test_subject_calibration_and_five_subject_balance(self) -> None:
        cal = self.rankings.get("subjectCalibration")
        self.assertIsNotNone(cal)
        for field in (
            "personDecayedFactors",
            "personTotalFactors",
            "schoolDecayedFactors",
            "schoolTotalFactors",
        ):
            factors = cal[field]
            self.assertEqual(set(factors.keys()), set(scoring.SUBJECTS))
            for sub, val in factors.items():
                self.assertGreater(val, 0.5, msg=f"{field}[{sub}] too small: {val}")
                self.assertLess(val, 2.0, msg=f"{field}[{sub}] too large: {val}")

        # Verify Top 15 Aligned Decayed persons span all 5 subjects with no single-subject monopoly
        pf = cal["personDecayedFactors"]
        decay = self.rankings["defaultDecay"]

        def aligned_decayed(p: dict) -> float:
            return sum(p["bySubject"].get(s, 0.0) * pf[s] for s in scoring.SUBJECTS) * (
                decay ** p["retiredYears"]
            )

        top15 = sorted(self.rankings["persons"], key=aligned_decayed, reverse=True)[:15]
        primary_counts: dict[str, int] = {s: 0 for s in scoring.SUBJECTS}
        for p in top15:
            primary_sub = max(p["bySubject"].items(), key=lambda kv: kv[1])[0]
            primary_counts[primary_sub] += 1
        for sub, cnt in primary_counts.items():
            self.assertGreaterEqual(cnt, 1, msg=f"Subject {sub} missing from Top 15 Aligned Decayed: {primary_counts}")
            self.assertLessEqual(cnt, 6, msg=f"Subject {sub} dominates Top 15 Aligned Decayed: {primary_counts}")

    def test_five_world_olympiads_strictly_symmetric(self) -> None:
        world_keys = [
            "math|international|imo|1",
            "physics|international|ipho|1",
            "physics|international|idpho|1",
            "chemistry|international|icho|1",
            "biology|international|ibo|1",
            "informatics|international|ioi|1",
        ]
        for k in world_keys:
            self.assertAlmostEqual(self.pts[k], 1000.0, places=1)
        # Selection strictly symmetric across 5 subjects
        sel_vals = [self.pts[f"{sub}|selection|{scoring.WORLD_CANON[sub]}|0"] for sub in scoring.SUBJECTS]
        self.assertEqual(len(set(sel_vals)), 1)

    def test_strict_medal_monotonicity_across_every_contest(self) -> None:
        by_contest: dict[tuple[str, str, str], dict[int, float]] = {}
        for k, v in self.pts.items():
            sub, stg, ser, lv_s = k.split("|")
            by_contest.setdefault((sub, stg, ser), {})[int(lv_s)] = v
        for contest, lv_map in by_contest.items():
            ordered = [lv for lv in (1, 2, 3, 0) if lv in lv_map]
            for a, b in zip(ordered, ordered[1:]):
                self.assertGreater(
                    lv_map[a],
                    lv_map[b],
                    msg=f"Monotonicity violated in {contest}: lv={a} ({lv_map[a]}) <= lv={b} ({lv_map[b]})",
                )

    def test_historical_and_niche_contests_never_exceed_national_team(self) -> None:
        sel_pts = self.pts["math|selection|imo|0"]
        self.assertLess(self.pts["math|regional|math-contest|1"], sel_pts)
        self.assertLess(self.pts["math|national|math-contest|1"], sel_pts)
        self.assertLess(self.pts["informatics|special|noi|1"], sel_pts)
        self.assertLess(self.pts["informatics|special|noi-girls|1"], self.pts["informatics|regional|noip|1"])
        self.assertLess(self.pts["informatics|regional|csp-s|1"], self.pts["informatics|regional|noip|3"])
        self.assertLess(self.pts["informatics|regional|csp-j|1"], self.pts["informatics|regional|csp-s|3"])

    def test_no_silver_beats_gold_on_subject_leaderboards(self) -> None:
        # In the old overlap system, Biology & Chemistry top ranks were dominated by IBO/IChO Silver medalists!
        for sub in ("biology", "chemistry", "math", "physics"):
            sub_top = sorted(
                (p for p in self.rankings["persons"] if p["bySubject"].get(sub, 0) > 0),
                key=lambda x: -x["bySubject"][sub],
            )[:5]
            self.assertTrue(len(sub_top) >= 3)
            for p in sub_top:
                self.assertGreaterEqual(
                    p["intlGold"],
                    1,
                    msg=f"Top {sub} person {p['name']} ({p['topAward']}) should hold at least 1 international Gold",
                )


if __name__ == "__main__":
    unittest.main()
