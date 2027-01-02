"""
The practice pool: more scenarios and replay sessions, from other F&O stocks.

The course's lessons, study tables and worked examples are built from a fixed
sample of 50 large stocks (plutus.scripts.build_learn_data.SYMBOLS). This
module adds practice material from the REST of NSE's F&O list, and nothing
else:

* Scenarios and replay sessions picked here are appended AFTER every pick
  made from the course sample, so no earlier scenario id or day id moves and
  a learner's saved progress stays attached to the right session.
* The pool grows in rounds (PRACTICE_TIERS in the build script). Each round
  has its own random generator and only adds, so asking for more later leaves
  every scenario and session already published exactly where it was.
* No table, example or figure quoted in a lesson is computed from these
  stocks. The pool's own trade summary is written to ``index["practice"]`` so
  it can be compared with the course sample, not mixed into it.
* The picks follow the same honesty rule as the course's: chosen by the
  checklist GRADE and the setup kind, never by how the trade turned out.

Each stock's candles are checked before use (``sane``): a session whose daily
bar disagrees with its own 5-minute candles is left out, because its levels
would be drawn in the wrong place.
"""
from __future__ import annotations

import random
from collections import defaultdict
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

# A round of N scenarios holds N//3 A setups, N//4 B, N//4 C and the rest
# no-trade situations: the same shares as the course's first 72.
# The caps are per round (see build(): the pool is topped up in rounds, and a
# later round never changes what an earlier one picked).
MAX_SCENARIOS_PER_STOCK = 2
MAX_REPLAYS_PER_STOCK = 1
# Share of the extra replay sessions that hold an A or B setup. The course's
# 120 hold 48 (four in ten); the extra ones keep that.
GOOD_REPLAY_SHARE = 0.4
MAX_GAP_PCT = 8.0
LEVEL_TOLERANCE = 0.01


def sane(d: Any) -> bool:
    """True when the daily bar behind the levels agrees with the 5-minute candles of the same day."""
    if not d.ph or not d.pl or d.prev_high <= 0 or d.prev_low <= 0:
        return False
    hi, lo = max(d.ph), min(d.pl)
    if abs(d.prev_high - hi) / d.prev_high > LEVEL_TOLERANCE:
        return False
    if abs(d.prev_low - lo) / d.prev_low > LEVEL_TOLERANCE:
        return False
    # The official close is a last-half-hour average, so it only has to sit inside the day's range.
    if not (lo * (1 - LEVEL_TOLERANCE) <= d.prev_close <= hi * (1 + LEVEL_TOLERANCE)):
        return False
    return abs(d.gap_pct) <= MAX_GAP_PCT


def load(raw: Path, symbols: Sequence[str], skip: Sequence[str] = ()) -> Tuple[Dict[str, List[Any]], int]:
    """{symbol: sane days} for every practice symbol with candles on disk, and how many days were dropped."""
    from plutus.learn.build import load_days

    out: Dict[str, List[Any]] = {}
    dropped = 0
    for sym in symbols:
        if sym in skip:
            continue
        days = load_days(raw, sym)
        good = [d for d in days if sane(d)]
        dropped += len(days) - len(good)
        if good:
            out[sym] = good
    return out, dropped


def scan(days: List[Any]) -> Tuple[List[Dict[str, Any]], Dict[str, Dict[str, Any]]]:
    """The course's first trigger of each day, graded and simulated: the same engine as the course sample."""
    from plutus.learn.build import evaluate, find_trigger, simulate

    trades: List[Dict[str, Any]] = []
    by_day: Dict[str, Dict[str, Any]] = {}
    for d in days:
        trig = find_trigger(d)
        if not trig:
            continue
        ev = evaluate(d, *trig)
        if not ev or ev["qty"] < 1:
            continue
        ev["out"] = simulate(d, ev)
        ev["day"] = d.key
        trades.append(ev)
        by_day[d.key] = ev
    return trades, by_day


def _sym(key: str) -> str:
    return key.split("|", 1)[0]


def pick_scenarios(days: List[Any], trades: List[Dict[str, Any]], by_day: Dict[str, Dict[str, Any]],
                   rng: random.Random, n: int, used: Optional[set] = None) -> List[Dict[str, Any]]:
    """
    n scenario specs: graded triggers by grade and kind, then no-trade situations. Never by outcome.

    ``used`` holds the stock-days an earlier round already took; they are left out.
    """
    from plutus.learn.build import FIRST_ENTRY, _idx_at_or_before

    if n <= 0:
        return []
    used = used or set()
    trades = [t for t in trades if t["day"] not in used]
    per_sym: Dict[str, int] = defaultdict(int)

    def room(key: str) -> bool:
        return per_sym[_sym(key)] < MAX_SCENARIOS_PER_STOCK

    picked: List[Dict[str, Any]] = []
    for g, want in (("A", n // 3), ("B", n // 4), ("C", n // 4)):
        pools: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
        for t in trades:
            if t["grade"] == g:
                pools[t["kind"]].append(t)
        for kind in sorted(pools):
            rng.shuffle(pools[kind])
        got = 0
        while got < want and any(pools.values()):
            for kind in sorted(pools):
                while pools[kind] and got < want:
                    t = pools[kind].pop()
                    if room(t["day"]):
                        per_sym[_sym(t["day"])] += 1
                        picked.append(t)
                        got += 1
                        break

    inside_pool: List[Dict[str, Any]] = []
    ext_pool: List[Dict[str, Any]] = []
    for d in days:
        if d.key in by_day or d.key in used:
            continue
        i10 = _idx_at_or_before(d.t, "10:00")
        if d.wclass != "narrow" and i10 >= 2 and all(d.lv.bc <= x <= d.lv.tc for x in d.c[i10 - 2:i10 + 1]):
            inside_pool.append(dict(day=d.key, i=i10, kind="inside_cpr", dir=0, grade="C"))
        for i, x in enumerate(d.c):
            if FIRST_ENTRY <= d.t[i] <= "13:00" and (x > d.lv.r3 or x < d.lv.s3):
                ext_pool.append(dict(day=d.key, i=i, kind="extended",
                                     dir=1 if x > d.lv.r3 else -1, grade="C"))
                break
    rng.shuffle(inside_pool)
    rng.shuffle(ext_pool)
    rest = n - len(picked)
    taken = {t["day"] for t in picked}
    for pool, want in ((inside_pool, rest // 2), (ext_pool, rest - rest // 2)):
        got = 0
        for s in pool:
            if got >= want:
                break
            if s["day"] in taken or not room(s["day"]):
                continue
            per_sym[_sym(s["day"])] += 1
            taken.add(s["day"])
            picked.append(s)
            got += 1
    rng.shuffle(picked)
    return picked


def pick_replays(days: List[Any], by_day: Dict[str, Dict[str, Any]], used: set,
                 rng: random.Random, n: int) -> List[Any]:
    """n sessions: a fixed share holding an A or B setup, the rest spread over narrow, medium and wide days."""
    if n <= 0:
        return []
    per_sym: Dict[str, int] = defaultdict(int)

    def grade(d: Any) -> str:
        return (by_day.get(d.key) or {}).get("grade", "none")

    def take(pool: List[Any], want: int) -> List[Any]:
        got: List[Any] = []
        for d in pool:
            if len(got) >= want:
                break
            if d.key in used or per_sym[d.sym] >= MAX_REPLAYS_PER_STOCK:
                continue
            per_sym[d.sym] += 1
            used.add(d.key)
            got.append(d)
        return got

    good = [d for d in days if grade(d) in ("A", "B")]
    rng.shuffle(good)
    out = take(good, round(n * GOOD_REPLAY_SHARE))
    plain_want = n - len(out)
    for k, cls in enumerate(("narrow", "medium", "wide")):
        pool = [d for d in days if d.wclass == cls and grade(d) not in ("A", "B")]
        rng.shuffle(pool)
        share = plain_want // 3 + (1 if k < plain_want % 3 else 0)
        out.extend(take(pool, share))
    if len(out) < n:
        # A class ran short: fill from whatever plain sessions are left.
        pool = [d for d in days if grade(d) not in ("A", "B")]
        rng.shuffle(pool)
        out.extend(take(pool, n - len(out)))
    rng.shuffle(out)
    return out


def summary(by_sym: Dict[str, List[Any]], trades: List[Dict[str, Any]], dropped: int,
            scenarios: int, replays: int) -> Optional[Dict[str, Any]]:
    from plutus.learn.build import summarise_trades

    days = [d for ds in by_sym.values() for d in ds]
    if not days:
        return None
    dates = sorted({d.date for d in days})
    return dict(stocks=len(by_sym), stock_days=len(days), first=dates[0], last=dates[-1],
                dropped_days=dropped, scenarios=scenarios, replays=replays,
                backtest=summarise_trades(trades))
