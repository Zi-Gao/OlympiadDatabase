"""Scientific, data-driven Olympiad points & prestige calculation model.

Core design principles (Mainline-Anchored Power-Law Harmonic Accumulation):
1. Accumulation ("积"), NOT latent skill rating:
   - Completely abolishes person-set overlap discounting (`sameOverlap` / `crossOverlap`).
   - Deduplicates duplicate notices of the exact same contest instance
     `(subject, year, canonical_series, stage)` (e.g., provisional vs published,
     provincial reprint vs national summary, team roster vs medal results).
   - Distinct contests accumulate additively; repeating the exact same contest series
     across years uses symmetric Harmonic Repeat Accumulation (`W / k` for the k-th
     highest award, i.e. 100% / 50% / 33.3% / ...), preserving strict monotonicity
     while preventing policy asymmetry (e.g. 2x IMO vs 1x IPhO/IChO/IBO/IOI or 6x CSP)
     from creating an uncatchable gap.
2. Strictly Data-Driven, Scale-Invariant Prestige (`W(e)`):
   - Mainline pyramid (World Olympiad -> National Training Team -> National Final -> Provincial League)
     uses the scale-invariant Pareto/Zipf power law:
         W(e) = W_0 * (K_0 / K_eff(e)) ** BETA,  W_0 = 1000.0,  BETA = 0.60 (~ log10(4))
     No arbitrary reference population N_0 is needed; every 10x increase in cumulative
     awardees divides single-award prestige by ~4x.
   - World Olympiads (IMO/IPhO/IdPhO/IChO/IBO/IOI) share a unified canonical team anchor
     K_0 = mean(annual team sizes across 5 subjects) and differentiate Gold/Silver/Bronze/HM
     via the official international 1:2:3 medal charter quantiles (1:3:6:12).
   - National Training Teams (`selection`) share the canonical 5-subject annual mean size.
   - National Finals use recent (2020-2025) unique-person annual cumulative medians.
   - Provincial Leagues use Horvitz-Thompson province-ratio estimation (anchored on full
     31-province 1st-prize distributions) to eliminate partial-province collection bias.
   - Non-mainline / special / certification contests (APIO, NOI WC, CTS, NOI D-class,
     NOI Girls, CSP-S/J, NOIP Junior, NOI Spring, CCF Rating, CPhO Special, etc.) are
     calibrated via Psychometric Equating: computing the zero-anchored Shifted Geometric Mean
     (Log-Mean-Exp) of winners' same-season (+-1 yr) domestic mainline prestige and mapping
     apples-to-apples through the subject's monotonic domestic anchor curve, followed by
     Weighted Isotonic Regression (PAVA) to guarantee Gold > Silver > Bronze monotonicity.
   - Continental / secondary international olympiads (APhO, EGMO, IMChO) anchor Gold on
     the Chinese team's empirical domestic mainline prestige and scale Silver/Bronze/HM via
     the official 1:2:3 international medal charter.
3. Post-Retirement Decay:
   - Preserves `decayedScore = totalScore * (decay ** max(0, refYear - retireYear))` as
     default leaderboard metric alongside cumulative `totalScore`.
"""

from __future__ import annotations

import math
import statistics
from collections import defaultdict
from dataclasses import dataclass
from typing import Iterable

SUBJECTS: tuple[str, ...] = ("math", "physics", "chemistry", "biology", "informatics")

REF_YEAR = 2026
DEFAULT_DECAY = 0.80

# Scale-invariant power-law parameters:
# W(e) = W_WORLD_GOLD * (K_0 / K_eff(e)) ** BETA
# BETA = 0.60 (~ log10(4)): every 10x wider selectivity divides single-award points by ~4x.
W_WORLD_GOLD = 1000.0
POWER_LAW_BETA = 0.60

WORLD_OLYMPIADS = frozenset({"imo", "ipho", "icho", "ibo", "ioi", "idpho"})
CONTINENTAL_OLYMPIADS = frozenset({"apho", "egmo", "imcho"})
SPECIAL_SERIES = frozenset({"apio", "noi-winter-camp", "cts", "noi-girls"})

WORLD_CANON: dict[str, str] = {
    "math": "imo",
    "physics": "ipho",
    "chemistry": "icho",
    "biology": "ibo",
    "informatics": "ioi",
}
MAINLINE_NATIONAL: dict[str, str] = {
    "math": "cmo",
    "physics": "cpho",
    "chemistry": "ccho",
    "biology": "cnbo",
    "informatics": "noi",
}
MAINLINE_REGIONAL: dict[str, str] = {
    "math": "math-league",
    "physics": "cpho",
    "chemistry": "ccho",
    "biology": "chsbo",
    "informatics": "noip",
}

# Official international olympiad 1:2:3 medal charter cumulative ratio relative to Gold (1/12):
# Gold = top 1/12 (1x), Silver+ = top 3/12 (3x), Bronze+ = top 6/12 (6x), HM/Team = 12/12 (12x).
CHARTER_REL_TO_GOLD: dict[int, float] = {
    1: 1.0,
    2: 3.0,
    3: 6.0,
    0: 12.0,
}

EventKey = tuple[str, str, str, int]  # (subject, stage, series, award_level)


def event_key_str(ev: EventKey) -> str:
    return f"{ev[0]}|{ev[1]}|{ev[2]}|{ev[3]}"


def normalize_effective_event(
    subject: str | None,
    series: str | None,
    stage: str | None,
    record_type: str | None,
    award_level: int | None,
    result: str | None,
) -> EventKey | None:
    """Normalize a raw record into its canonical scorable EventKey, or None if non-award.

    Non-award records (entry/participant lists, ungraded score sheets, '未获奖',
    first-round regional promotions, NOI Online entries, ungraded city-level lists)
    return None and score 0 points.
    """
    sub = (subject or "").strip().lower()
    if sub not in WORLD_CANON:
        return None
    ser = (series or "").strip().lower()
    stg = (stage or "").strip().lower()
    rt = (record_type or "").strip().lower()
    lvl = int(award_level or 0)
    res = (result or "").strip()

    # Non-award filtering
    if rt == "entries" or res == "未获奖":
        return None
    if rt == "scores" and stg != "international" and lvl == 0:
        return None
    if stg == "regional" and rt == "selection":
        return None
    if ser in ("noi-online-j", "noi-online-s"):
        return None
    if stg == "regional" and ser == "cpho" and lvl == 0:
        return None

    # Official 2020 COVID replacement for IPhO (5-person Chinese national team)
    if ser == "idpho" and stg == "international":
        return (sub, "international", "idpho", lvl)

    # NOI D-class cutline records (award_level=NULL, result='金牌/银牌/铜牌分数线上选手')
    if sub == "informatics" and ser == "noi" and stg == "national" and lvl == 0:
        if "金牌分数线" in res:
            return (sub, "national", "noi-d", 1)
        if "银牌分数线" in res:
            return (sub, "national", "noi-d", 2)
        if "铜牌分数线" in res:
            return (sub, "national", "noi-d", 3)
        return None

    # 2012 Zhejiang math-league reprint where award_level was unparsed in result text
    if sub == "math" and ser == "math-league" and stg == "regional" and lvl == 0:
        if "一等" in res:
            return (sub, "regional", "math-league", 1)
        if "二等" in res:
            return (sub, "regional", "math-league", 2)
        if "三等" in res:
            return (sub, "regional", "math-league", 3)
        return None

    # CMO ungraded historical records (1997 第一名, 2013/2014 鼓励奖)
    if sub == "math" and ser == "cmo" and stg == "national" and lvl == 0:
        if "第一名" in res:
            return (sub, "national", "cmo", 1)
        if "鼓励" in res:
            return (sub, "national", "cmo", 0)
        return None

    # Ungraded biology regional stray row
    if sub == "biology" and ser == "chsbo" and stg == "regional" and lvl == 0:
        return None

    # National Training Team (selection)
    if stg == "selection":
        return (sub, "selection", WORLD_CANON[sub], 0)

    return (sub, stg, ser, lvl)


def contest_dedup_key(year: int | None, ev: EventKey) -> tuple[str, int | None, str, str]:
    """Deduplication key for duplicate notices of the exact same contest instance.

    Merges provisional/published/reprint notices and treats NOI D-class as same
    contest slot as formal NOI in the same year.
    """
    sub, stg, ser, _ = ev
    canon_ser = "noi" if ser == "noi-d" else ser
    return (sub, year, canon_ser, stg)


def contest_repeat_key(ev: EventKey) -> tuple[str, str, str]:
    """Contest-series key for symmetric cross-year harmonic repeat accumulation (W / k)."""
    sub, stg, ser, _ = ev
    canon_ser = "noi" if ser == "noi-d" else ser
    return (sub, stg, canon_ser)


def _weighted_pava_decreasing(items: list[tuple[int, float, int]]) -> dict[int, float]:
    """Weighted Pool-Adjacent-Violators Algorithm (isotonic regression) for non-increasing order.

    Input: list of (level, value, weight) ordered from highest to lowest tier (e.g. 1, 2, 3, 0).
    If adjacent noisy buckets pool together, applies a mild 0.95 step decay within the pooled
    block to preserve strict Gold > Silver > Bronze ordering.
    """
    if not items:
        return {}
    blocks: list[list] = [[val, max(1, w), [lvl]] for lvl, val, w in items]
    i = 0
    while i < len(blocks) - 1:
        if blocks[i][0] < blocks[i + 1][0]:
            w_sum = blocks[i][1] + blocks[i + 1][1]
            v_new = (blocks[i][0] * blocks[i][1] + blocks[i + 1][0] * blocks[i + 1][1]) / w_sum
            blocks[i] = [v_new, w_sum, blocks[i][2] + blocks[i + 1][2]]
            blocks.pop(i + 1)
            if i > 0:
                i -= 1
        else:
            i += 1
    out: dict[int, float] = {}
    for b_val, _, lvls in blocks:
        for idx, lvl in enumerate(lvls):
            out[lvl] = b_val * (0.95 ** idx)
    return out


@dataclass
class ScoringModel:
    event_points: dict[EventKey, float]
    event_k_eff: dict[EventKey, float]
    event_method: dict[EventKey, str]
    event_details: list[dict]
    canonical_world_team: float
    canonical_selection_size: float
    beta: float = POWER_LAW_BETA
    world_gold_base: float = W_WORLD_GOLD

    def export_rules_dict(self) -> dict:
        return {
            "version": 2,
            "refYear": REF_YEAR,
            "defaultDecay": DEFAULT_DECAY,
            "beta": self.beta,
            "repeatRule": "harmonic",
            "worldGoldBase": self.world_gold_base,
            "canonicalWorldTeam": round(self.canonical_world_team, 2),
            "canonicalSelectionSize": round(self.canonical_selection_size, 1),
            "worldOlympiads": sorted(WORLD_OLYMPIADS),
            "continentalOlympiads": sorted(CONTINENTAL_OLYMPIADS),
            "specialSeries": sorted(SPECIAL_SERIES),
            "eventPoints": {
                event_key_str(ev): round(pts, 1)
                for ev, pts in sorted(self.event_points.items())
                if pts > 0.0
            },
            "eventDetails": self.event_details,
        }


def build_scoring_model(
    records: Iterable[tuple[int, int, str, str | None, str | None, str | None, int | None, str | None, str | None, str | None]],
) -> ScoringModel:
    """Build the Mainline-Anchored Power-Law Accumulation scoring model from database records.

    Each tuple in `records` is:
        (person_id, year, subject, series, stage, record_type, award_level, result, region, school)
    """
    main_yr_pids: dict[EventKey, dict[int, set[int]]] = defaultdict(lambda: defaultdict(set))
    reg_yr_lv_reg_pids: dict[tuple[str, int, int], dict[str, set[int]]] = defaultdict(lambda: defaultdict(set))
    ev_instances: dict[EventKey, set[tuple[int, int]]] = defaultdict(set)
    ev_yr_pids: dict[EventKey, dict[int, set[int]]] = defaultdict(lambda: defaultdict(set))
    ev_school_presence: dict[EventKey, list[int]] = defaultdict(lambda: [0, 0])

    for pid, yr, sub, ser, stg, rt, lvl, res, reg, school in records:
        ev = normalize_effective_event(sub, ser, stg, rt, lvl, res)
        if ev is None:
            continue
        ev_sub, ev_stg, ev_ser, ev_lvl = ev
        ev_instances[ev].add((pid, yr))
        ev_yr_pids[ev][yr].add(pid)
        ev_school_presence[ev][1] += 1
        if (school or "").strip():
            ev_school_presence[ev][0] += 1

        if ev_stg == "regional" and ev_ser == MAINLINE_REGIONAL[ev_sub] and ev_lvl in (1, 2, 3):
            main_yr_pids[ev][yr].add(pid)
            reg_clean = (reg or "").strip()
            if reg_clean:
                reg_yr_lv_reg_pids[(ev_sub, yr, ev_lvl)][reg_clean].add(pid)
        elif ev_stg == "national" and ev_ser == MAINLINE_NATIONAL[ev_sub] and ev_lvl in (1, 2, 3):
            main_yr_pids[ev][yr].add(pid)
        elif ev_stg == "selection" and ev_ser == WORLD_CANON[ev_sub]:
            main_yr_pids[ev][yr].add(pid)
        elif ev_stg == "international" and ev_ser in WORLD_OLYMPIADS:
            main_yr_pids[(ev_sub, "international", WORLD_CANON[ev_sub], ev_lvl)][yr].add(pid)

    # 1. Empirical canonical World Olympiad team size (2016-2025) & Selection size (2020-2025)
    world_team_sizes: list[float] = []
    sel_sizes: list[float] = []
    for sub in SUBJECTS:
        wser = WORLD_CANON[sub]
        yr_totals: dict[int, set[int]] = defaultdict(set)
        for lv in (0, 1, 2, 3):
            for y, pids in main_yr_pids[(sub, "international", wser, lv)].items():
                if 2016 <= y <= 2025:
                    yr_totals[y].update(pids)
        if not yr_totals:
            for lv in (0, 1, 2, 3):
                for y, pids in main_yr_pids[(sub, "international", wser, lv)].items():
                    yr_totals[y].update(pids)
        if yr_totals:
            world_team_sizes.append(float(statistics.median(len(s) for s in yr_totals.values())))

        sv = [len(s) for y, s in main_yr_pids[(sub, "selection", wser, 0)].items() if 2020 <= y <= 2025]
        if not sv:
            sv = [len(s) for s in main_yr_pids[(sub, "selection", wser, 0)].values()]
        if sv:
            sel_sizes.append(float(statistics.median(sv)))

    k_world_gold = statistics.mean(world_team_sizes) if world_team_sizes else 4.6
    k_selection = statistics.mean(sel_sizes) if sel_sizes else 52.0

    # 2. Compute objective cumulative annual scale K_eff for Mainline Pyramid
    main_k_cum: dict[EventKey, float] = {}
    ev_method: dict[EventKey, str] = {}

    for sub in SUBJECTS:
        wser = WORLD_CANON[sub]
        for lv in (1, 2, 3, 0):
            ev = (sub, "international", wser, lv)
            main_k_cum[ev] = k_world_gold * math.sqrt(CHARTER_REL_TO_GOLD[lv])
            ev_method[ev] = "world_charter"
        if sub == "physics":
            for lv in (1, 2, 3, 0):
                ev = ("physics", "international", "idpho", lv)
                main_k_cum[ev] = main_k_cum[("physics", "international", "ipho", lv)]
                ev_method[ev] = "world_charter"

        sel_ev = (sub, "selection", wser, 0)
        main_k_cum[sel_ev] = k_selection
        ev_method[sel_ev] = "selection_canonical"

        # National Finals: recent 2020-2025 median unique-person cumulative count
        cum_nat = 0.0
        for lv in (1, 2, 3):
            ev = (sub, "national", MAINLINE_NATIONAL[sub], lv)
            ym = main_yr_pids[ev]
            recent = [len(s) for y, s in ym.items() if 2020 <= y <= 2025]
            vals = recent if len(recent) >= 2 else [len(s) for s in ym.values()]
            k_lv = float(statistics.median(vals)) if vals else (150.0 * lv)
            cum_nat += max(1.0, k_lv)
            main_k_cum[ev] = cum_nat
            ev_method[ev] = "mainline_national"

        # Provincial Leagues: Horvitz-Thompson province-ratio estimator (2020-2025)
        cum_reg = 0.0
        for lv in (1, 2, 3):
            ev = (sub, "regional", MAINLINE_REGIONAL[sub], lv)
            ests: list[float] = []
            for y in range(2020, 2026):
                tot1_all = len(main_yr_pids[(sub, "regional", MAINLINE_REGIONAL[sub], 1)].get(y, ()))
                m1 = reg_yr_lv_reg_pids[(sub, y, 1)]
                ml = reg_yr_lv_reg_pids[(sub, y, lv)]
                if not m1 or not ml:
                    continue
                tot1_reg = sum(len(s) for s in m1.values())
                if lv == 1:
                    if len(m1) >= 28:
                        ests.append(float(tot1_all))
                else:
                    shared = set(m1.keys()) & set(ml.keys())
                    cov1 = sum(len(m1[r]) for r in shared)
                    if tot1_reg > 0 and cov1 >= 0.30 * tot1_reg and len(shared) >= 8:
                        obs = sum(len(ml[r]) for r in shared)
                        ests.append(obs * (tot1_all / cov1))
            if not ests:
                ym = main_yr_pids[ev]
                recent = [len(s) for y, s in ym.items() if 2020 <= y <= 2025]
                vals = recent if recent else [len(s) for s in ym.values()]
                k_lv = float(statistics.median(vals)) if vals else (2000.0 * lv)
            else:
                k_lv = float(statistics.median(ests))
            cum_reg += max(1.0, k_lv)
            main_k_cum[ev] = cum_reg
            ev_method[ev] = "mainline_regional_ht"

    ev_pts: dict[EventKey, float] = {
        ev: W_WORLD_GOLD * ((k_world_gold / k) ** POWER_LAW_BETA)
        for ev, k in main_k_cum.items()
    }

    # 3. Determine mainline coverage windows & build domestic anchor curves
    covered_full: dict[str, set[int]] = {}
    covered_base: dict[str, set[int]] = {}
    for sub in SUBJECTS:
        wser = WORLD_CANON[sub]
        nat_yrs = {y for y, s in main_yr_pids[(sub, "national", MAINLINE_NATIONAL[sub], 1)].items() if len(s) >= 20}
        reg_yrs = {y for y, s in main_yr_pids[(sub, "regional", MAINLINE_REGIONAL[sub], 1)].items() if len(s) >= 500}
        sel_yrs = {y for y, s in main_yr_pids[(sub, "selection", wser, 0)].items() if len(s) >= 30}
        covered_base[sub] = nat_yrs & reg_yrs
        covered_full[sub] = nat_yrs & reg_yrs & sel_yrs

    # Person's best domestic mainline score per (subject, person_id, year)
    # Excludes World Olympiads so extreme 1000-pt international outliers do not distort domestic equating.
    person_dom_full: dict[tuple[str, int], dict[int, float]] = defaultdict(lambda: defaultdict(float))
    person_dom_base: dict[tuple[str, int], dict[int, float]] = defaultdict(lambda: defaultdict(float))
    for ev, w in ev_pts.items():
        if ev[1] == "international":
            continue
        sub = ev[0]
        for pid, yr in ev_instances.get(ev, ()):
            if w > person_dom_full[(sub, pid)][yr]:
                person_dom_full[(sub, pid)][yr] = w
            if ev[1] != "selection" and w > person_dom_base[(sub, pid)][yr]:
                person_dom_base[(sub, pid)][yr] = w

    def lme_domestic(
        person_map: dict[tuple[str, int], dict[int, float]],
        sub: str,
        pairs: Iterable[tuple[int, int]],
        yr_filter: set[int] | None = None,
        only_linked: bool = False,
    ) -> tuple[float, int]:
        """Zero-anchored Shifted Geometric Mean (Log-Mean-Exp) of winners' +-1yr domestic prestige."""
        vals: list[float] = []
        for pid, yr in pairs:
            if yr_filter is not None and yr not in yr_filter:
                continue
            ym = person_map.get((sub, pid))
            best = 0.0
            if ym:
                for y2 in (yr - 1, yr, yr + 1):
                    v = ym.get(y2, 0.0)
                    if v > best:
                        best = v
            if only_linked and best <= 0.0:
                continue
            vals.append(math.log1p(best))
        if not vals:
            return 0.0, 0
        return math.expm1(statistics.mean(vals)), len(vals)

    def build_anchor_curve(
        person_map: dict[tuple[str, int], dict[int, float]],
        yr_map: dict[str, set[int]],
        include_selection: bool,
    ) -> dict[str, list[tuple[float, float]]]:
        curves: dict[str, list[tuple[float, float]]] = {}
        for sub in SUBJECTS:
            wser = WORLD_CANON[sub]
            ordered: list[EventKey] = [
                (sub, "regional", MAINLINE_REGIONAL[sub], 3),
                (sub, "regional", MAINLINE_REGIONAL[sub], 2),
                (sub, "regional", MAINLINE_REGIONAL[sub], 1),
                (sub, "national", MAINLINE_NATIONAL[sub], 3),
                (sub, "national", MAINLINE_NATIONAL[sub], 2),
                (sub, "national", MAINLINE_NATIONAL[sub], 1),
            ]
            if include_selection:
                ordered.append((sub, "selection", wser, 0))
            pts: list[tuple[float, float]] = [(0.0, 0.0)]
            for ev in ordered:
                obs, n = lme_domestic(person_map, sub, ev_instances.get(ev, ()), yr_map[sub])
                if n >= 5:
                    pts.append((obs, ev_pts[ev]))
            clean = [pts[0]]
            for obs, wt in pts[1:]:
                if obs > clean[-1][0] + 1e-4 and wt >= clean[-1][1]:
                    clean.append((obs, wt))
            curves[sub] = clean
        return curves

    curve_full = build_anchor_curve(person_dom_full, covered_full, include_selection=True)
    curve_base = build_anchor_curve(person_dom_base, covered_base, include_selection=False)

    def equate_on_curve(curves: dict[str, list[tuple[float, float]]], sub: str, obs_lme: float) -> float:
        pts = curves[sub]
        if obs_lme <= 0.0 or len(pts) < 2:
            return 0.0
        if obs_lme >= pts[-1][0]:
            return pts[-1][1]
        for i in range(len(pts) - 1):
            x0, y0 = pts[i]
            x1, y1 = pts[i + 1]
            if x0 <= obs_lme <= x1:
                return y0 + (obs_lme - x0) / (x1 - x0) * (y1 - y0)
        return pts[-1][1]

    # 4. Continental / Secondary International Olympiads (APhO, EGMO, IMChO)
    continental_specs = [
        ("physics", "apho"),
        ("math", "egmo"),
        ("chemistry", "imcho"),
    ]
    for sub, ser in continental_specs:
        all_pairs: set[tuple[int, int]] = set()
        for lv in (0, 1, 2, 3):
            all_pairs.update(ev_instances.get((sub, "international", ser, lv), ()))
        if not all_pairs:
            continue
        recent_pairs = {(p, y) for p, y in all_pairs if y in covered_full[sub] and y >= 2016}
        if len(recent_pairs) < 4:
            recent_pairs = all_pairs
        obs_team, _ = lme_domestic(person_dom_full, sub, recent_pairs, None, only_linked=True)
        w_gold = max(equate_on_curve(curve_full, sub, obs_team), obs_team)
        if w_gold <= 0.0:
            w_gold = ev_pts[(sub, "national", MAINLINE_NATIONAL[sub], 1)]
        for lv in (1, 2, 3, 0):
            ev = (sub, "international", ser, lv)
            if ev in ev_instances:
                ev_pts[ev] = w_gold * (CHARTER_REL_TO_GOLD[lv] ** (-POWER_LAW_BETA / 2.0))
                ev_method[ev] = "continental_anchored"

    # 5. All other non-mainline contests: Apples-to-Apples Psychometric Equating + PAVA
    by_contest: dict[tuple[str, str, str], list[tuple[int, float, int]]] = defaultdict(list)
    for ev in sorted(ev_instances.keys()):
        if ev in ev_pts:
            continue
        sub, stg, ser, lvl = ev
        has_sch, tot_rec = ev_school_presence[ev]
        # Notices without school names (e.g., CPhO special awards) suffer link misses rather than unplaced beginners
        lacks_school = tot_rec > 0 and (has_sch / tot_rec) < 0.2
        obs_f, nf = lme_domestic(person_dom_full, sub, ev_instances[ev], covered_full[sub], only_linked=lacks_school)
        obs_b, nb = lme_domestic(person_dom_base, sub, ev_instances[ev], covered_base[sub], only_linked=lacks_school)

        if nf >= 10 and (nb == 0 or nf >= 0.5 * nb):
            w_eq = equate_on_curve(curve_full, sub, obs_f)
            ev_pts[ev] = w_eq
            ev_method[ev] = "equated_mainline"
            by_contest[(sub, stg, ser)].append((lvl, w_eq, nf))
        elif nb >= 5:
            w_eq = equate_on_curve(curve_base, sub, obs_b)
            ev_pts[ev] = w_eq
            ev_method[ev] = "equated_mainline"
            by_contest[(sub, stg, ser)].append((lvl, w_eq, nb))
        else:
            # Structural stage fallback for sparse pre-coverage historical records (e.g. 1956-1979 math-contest)
            ev_method[ev] = "structural_prior"
            if stg == "national":
                if lvl in (1, 2, 3):
                    ev_pts[ev] = ev_pts[(sub, "national", MAINLINE_NATIONAL[sub], lvl)]
                else:
                    ev_pts[ev] = 0.5 * ev_pts[(sub, "national", MAINLINE_NATIONAL[sub], 3)]
            elif stg == "regional":
                if lvl in (1, 2, 3):
                    ev_pts[ev] = ev_pts[(sub, "regional", MAINLINE_REGIONAL[sub], lvl)]
                else:
                    ev_pts[ev] = 0.5 * ev_pts[(sub, "regional", MAINLINE_REGIONAL[sub], 3)]
            else:
                ev_pts[ev] = 0.0

    # Enforce monotonicity (Gold > Silver > Bronze > Ungraded) via weighted PAVA within each contest
    for (sub, stg, ser), items in by_contest.items():
        order = [l for l in (1, 2, 3, 0) if any(x[0] == l for x in items)]
        if len(order) < 2:
            continue
        ordered_items = [next(x for x in items if x[0] == l) for l in order]
        smoothed = _weighted_pava_decreasing(ordered_items)
        for lvl, val in smoothed.items():
            ev_pts[(sub, stg, ser, lvl)] = val

    # 6. Compute effective K_eff & rich audit details for every scorable event
    ev_k_eff: dict[EventKey, float] = {}
    event_details: list[dict] = []
    for ev, pts in ev_pts.items():
        sub, stg, ser, lvl = ev
        if ev in main_k_cum:
            k_eff = main_k_cum[ev]
        elif pts > 0.0:
            k_eff = k_world_gold * ((W_WORLD_GOLD / pts) ** (1.0 / POWER_LAW_BETA))
        else:
            k_eff = 0.0
        ev_k_eff[ev] = k_eff

        yr_map = ev_yr_pids.get(ev, {})
        if not yr_map or pts <= 0.0:
            continue
        recent_cnts = [len(s) for y, s in yr_map.items() if 2020 <= y <= 2025]
        annual_cnt = float(statistics.median(recent_cnts if recent_cnts else [len(s) for s in yr_map.values()]))
        event_details.append(
            {
                "key": event_key_str(ev),
                "subject": sub,
                "stage": stg,
                "series": ser,
                "awardLevel": lvl,
                "points": round(pts, 1),
                "kEff": round(k_eff, 1),
                "method": ev_method.get(ev, "equated_mainline"),
                "annualCount": round(annual_cnt, 1),
                "yearsCount": len(yr_map),
                "totalRecords": len(ev_instances.get(ev, ())),
            }
        )

    event_details.sort(key=lambda x: (-x["points"], x["kEff"], x["subject"], x["series"]))

    return ScoringModel(
        event_points=ev_pts,
        event_k_eff=ev_k_eff,
        event_method=ev_method,
        event_details=event_details,
        canonical_world_team=k_world_gold,
        canonical_selection_size=k_selection,
    )


def award_priority_label(
    series: str | None,
    stage: str | None,
    award_level: int | None,
    result: str | None = None,
) -> tuple[int, str]:
    ser_low = (series or "").strip().lower()
    ser = ser_low.upper()
    stg = (stage or "").strip().lower()
    res = (result or "").strip()

    if ser_low in WORLD_OLYMPIADS:
        lvl = {1: "金牌", 2: "银牌", 3: "铜牌"}.get(award_level, "国家队")
        return (1000 + (4 - (award_level or 4)) * 10, f"{ser} {lvl}")
    if ser_low in CONTINENTAL_OLYMPIADS:
        lvl = {1: "金牌", 2: "银牌", 3: "铜牌"}.get(award_level, "代表队")
        return (800 + (4 - (award_level or 4)) * 10, f"{ser} {lvl}")
    if stg == "selection":
        return (750, "国家集训队")
    if stg in ("national", "national_final"):
        if ser_low == "noi-d" or (ser_low == "noi" and award_level in (None, 0) and "分数线" in res):
            lvl = {1: "金牌线", 2: "银牌线", 3: "铜牌线"}.get(award_level, res[:6] or "分数线")
            return (520 + (4 - (award_level or 4)) * 10, f"NOI D类 {lvl}")
        lvl = {1: "金牌/一等", 2: "银牌/二等", 3: "铜牌/三等"}.get(award_level, "决赛")
        return (600 + (4 - (award_level or 4)) * 10, f"{ser or '全国决赛'} {lvl}")
    if ser_low in SPECIAL_SERIES or stg == "special":
        lvl = {1: "一等/金", 2: "二等/银", 3: "三等/铜"}.get(award_level, res[:8] or "专项赛")
        return (400 + (4 - (award_level or 4)) * 10, f"{ser or '专项赛'} {lvl}")
    if stg in ("regional", "league") and ser_low not in ("csp-j-s", "csp-j", "csp-s", "noip-junior"):
        lvl = {1: "省一", 2: "省二", 3: "省三"}.get(award_level, "省级")
        return (200 + (4 - (award_level or 4)) * 10, f"{ser or '联赛'} {lvl}")
    return (100, ser or "认证")
