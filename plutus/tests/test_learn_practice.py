"""The Learn portal's practice pool: what is picked, and that it is never picked by outcome."""
from __future__ import annotations

import random
from collections import Counter
from types import SimpleNamespace

from plutus.learn import practice as P


def _lv(bc=99.9, tc=100.1, r3=106.0, s3=94.0):
    return SimpleNamespace(bc=bc, tc=tc, r3=r3, s3=s3)


def _day(sym, date, *, wclass="medium", closes=None, prev_high=101.0, prev_low=99.0,
         prev_close=100.0, ph=None, pl=None, gap=0.2):
    t = [f"{9 + (15 + 5 * k) // 60:02d}:{(15 + 5 * k) % 60:02d}" for k in range(75)]
    c = closes or [100.5] * 75
    return SimpleNamespace(sym=sym, date=date, key=f"{sym}|{date}", t=t, c=c, h=[x + 0.2 for x in c],
                           l=[x - 0.2 for x in c], lv=_lv(), wclass=wclass, prev_high=prev_high,
                           prev_low=prev_low, prev_close=prev_close,
                           ph=[100.0, prev_high] if ph is None else ph,
                           pl=[prev_low, 100.0] if pl is None else pl, gap_pct=gap)


def _trade(day, grade, kind, r):
    return dict(day=day.key, grade=grade, kind=kind, i=10, dir=1, out=dict(r=r, how="target" if r > 0 else "stop"))


def _pool(n_sym=60, per_sym=6):
    """Stocks with a mix of graded triggers, no-trade days and plain days."""
    rng = random.Random(7)
    days, trades, graded = [], [], {}
    for s in range(n_sym):
        for k in range(per_sym):
            wclass = ("narrow", "medium", "wide")[(s + k) % 3]
            roll = rng.random()
            if roll < 0.55:
                d = _day(f"S{s:02d}", f"2026-11-{k + 1:02d}", wclass=wclass)
                tr = _trade(d, rng.choice("AABBC"), rng.choice(["cpr_break", "tc_retest", "r1_break"]),
                            rng.choice([2.0, -1.0, -1.0]))
                trades.append(tr)
                graded[d.key] = tr
            elif roll < 0.75:      # price stuck inside the CPR at 10:00
                d = _day(f"S{s:02d}", f"2026-11-{k + 1:02d}", wclass="wide", closes=[100.0] * 75)
            elif roll < 0.9:       # a close beyond R3 in the morning
                d = _day(f"S{s:02d}", f"2026-11-{k + 1:02d}", wclass=wclass, closes=[100.5] * 10 + [107.0] * 65)
            else:
                d = _day(f"S{s:02d}", f"2026-11-{k + 1:02d}", wclass=wclass)
            days.append(d)
    return days, trades, graded


def test_sane_needs_the_daily_bar_to_match_the_candles():
    assert P.sane(_day("X", "2026-11-03"))
    # A daily high 3% above anything the 5-minute candles traded: levels would be in the wrong place.
    assert not P.sane(_day("X", "2026-11-03", prev_high=104.0, ph=[100.0, 101.0]))
    assert not P.sane(_day("X", "2026-11-03", prev_low=96.0, pl=[99.0, 100.0]))
    assert not P.sane(_day("X", "2026-11-03", prev_close=110.0))
    assert not P.sane(_day("X", "2026-11-03", gap=-12.0))
    assert not P.sane(_day("X", "2026-11-03", ph=[], pl=[]))
    # The official close is an average, so it may sit a little off the last candle.
    assert P.sane(_day("X", "2026-11-03", prev_close=100.4))


def test_scenarios_keep_the_course_mix_and_spread_over_stocks():
    days, trades, graded = _pool(n_sym=90)
    picked = P.pick_scenarios(days, trades, graded, random.Random(1), 128)
    assert len(picked) == 128
    assert len({s["day"] for s in picked}) == 128
    grades = Counter(s["grade"] for s in picked if s["kind"] not in ("inside_cpr", "extended"))
    assert grades == {"A": 128 // 3, "B": 128 // 4, "C": 128 // 4}
    specials = Counter(s["kind"] for s in picked if s["kind"] in ("inside_cpr", "extended"))
    assert specials["inside_cpr"] + specials["extended"] == 128 - 42 - 32 - 32
    assert specials["inside_cpr"] == 11 and specials["extended"] == 11
    per_stock = Counter(s["day"].split("|")[0] for s in picked)
    assert max(per_stock.values()) <= P.MAX_SCENARIOS_PER_STOCK
    # No setup kind is left out of a grade that has it.
    assert {s["kind"] for s in picked if s["grade"] == "A"} == {"cpr_break", "tc_retest", "r1_break"}


def test_scenarios_are_not_chosen_by_outcome():
    """Turning every result round must not change which moments are picked."""
    days, trades, graded = _pool()
    a = [s["day"] for s in P.pick_scenarios(days, [dict(t) for t in trades], graded, random.Random(3), 90)]
    flipped = [dict(t, out=dict(r=-t["out"]["r"], how="stop" if t["out"]["r"] > 0 else "target")) for t in trades]
    b = [s["day"] for s in P.pick_scenarios(days, flipped, graded, random.Random(3), 90)]
    assert a == b


def test_scenarios_ask_for_nothing_when_the_bank_is_full():
    days, trades, graded = _pool()
    assert P.pick_scenarios(days, trades, graded, random.Random(1), 0) == []
    assert P.pick_scenarios(days, trades, graded, random.Random(1), -5) == []


def test_replays_keep_four_in_ten_with_a_setup_and_one_session_a_stock():
    days, trades, graded = _pool()
    used = {trades[0]["day"], trades[1]["day"]}
    start = set(used)
    picked = P.pick_replays(days, graded, used, random.Random(2), 50)
    assert len(picked) == 50
    assert len({d.key for d in picked}) == 50
    assert not ({d.key for d in picked} & start)
    good = [d for d in picked if graded.get(d.key, {}).get("grade") in ("A", "B")]
    assert len(good) == round(50 * P.GOOD_REPLAY_SHARE)
    assert max(Counter(d.sym for d in picked).values()) <= P.MAX_REPLAYS_PER_STOCK
    plain = Counter(d.wclass for d in picked if d not in good)
    assert sum(plain.values()) == 30 and min(plain.values()) >= 8
    assert used >= {d.key for d in picked}


def test_replays_are_not_chosen_by_outcome():
    days, trades, graded = _pool()
    a = [d.key for d in P.pick_replays(days, graded, set(), random.Random(5), 40)]
    flipped = {k: dict(t, out=dict(r=-t["out"]["r"], how="x")) for k, t in graded.items()}
    b = [d.key for d in P.pick_replays(days, flipped, set(), random.Random(5), 40)]
    assert a == b


def test_replays_stop_when_stocks_run_out():
    days, trades, graded = _pool(n_sym=5)
    picked = P.pick_replays(days, graded, set(), random.Random(2), 40)
    assert len(picked) == 5
    assert P.pick_replays(days, graded, set(), random.Random(2), 0) == []


def test_a_second_round_only_adds():
    """Topping up later must leave the first round's picks alone and never reuse a stock-day."""
    days, trades, graded = _pool(n_sym=90)
    first = P.pick_scenarios(days, trades, graded, random.Random(11), 60)
    again = P.pick_scenarios(days, trades, graded, random.Random(11), 60, set())
    assert [s["day"] for s in first] == [s["day"] for s in again]

    used = {s["day"] for s in first}
    replays1 = P.pick_replays(days, graded, used, random.Random(11), 30)
    second = P.pick_scenarios(days, trades, graded, random.Random(12), 40, used)
    assert len(second) == 40
    assert not ({s["day"] for s in second} & used)
    used |= {s["day"] for s in second}
    replays2 = P.pick_replays(days, graded, used, random.Random(12), 30)
    keys = [s["day"] for s in first + second] + [d.key for d in replays1 + replays2]
    assert len(keys) == len(set(keys)) == 160
    # The cap is per round: a stock may appear in both rounds, never more than twice in one.
    for batch in (first, second):
        assert max(Counter(s["day"].split("|")[0] for s in batch).values()) <= P.MAX_SCENARIOS_PER_STOCK
