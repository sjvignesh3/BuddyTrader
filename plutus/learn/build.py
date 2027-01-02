"""
Build the Learn portal's real-data files from cached yfinance candles.

Input  : <raw>/<SYMBOL>_5m.csv (60 trading days) and <SYMBOL>_1d.csv (2 years),
         as written by ``plutus.scripts.build_learn_data --fetch``.
         <raw>/practice/<SYMBOL>_*.csv, optional: other F&O stocks, used only
         for extra practice scenarios and replay sessions (plutus/learn/practice.py).
Output : <out>/index.json            scenarios, replay list, examples, study tables
         <out>/days/<id>.json        one trading day of 5-minute candles + levels
         <out>/multi/<key>.json      four-day 15-minute windows (CPR sequences)

What is computed, and how honest it is
--------------------------------------
* Levels come from the DAILY bar (the official close), exactly like a CPR
  indicator on a chart. The 5-minute candles are only what is drawn on top.
* ``find_trigger`` looks for the course's entry events on a day and
  ``evaluate`` runs the course checklist on it. The grade (A / B / C) is the
  checklist result, never the outcome.
* ``simulate`` then walks the remaining candles: stop first when a candle
  touches both stop and target, time exit at 15:10. Net results subtract the
  cost model in plutus.learn.cpr for a Rs 150 risk position.
* The summary tables (``study``, ``backtest``, ``patterns``) are a 60-day,
  50-stock sample of one market period. They are evidence to learn from, not
  proof — the lessons say so wherever they quote them.
"""
from __future__ import annotations

import json
import math
import random
from collections import defaultdict, deque
from dataclasses import dataclass, field
from pathlib import Path
from statistics import mean, median
from typing import Any, Dict, List, Optional, Tuple

from plutus.learn.cpr import (
    Levels, TICK, camarilla_inside, compute_levels, r2, relation,
    round_trip_cost, side, width_class, zone,
)

MIN_CANDLES = 70
RISK_RS = 150.0            # 0.5% of the course's Rs 30,000 paper capital
MAX_POSITION_RS = 150000.0  # 5x intraday leverage on that capital
FIRST_ENTRY = "09:30"
LAST_ENTRY = "14:30"
TIME_EXIT = "15:10"
MIN_RR = 1.5
# Replay sessions added on top of the random draw (see build()).
EXTRA_REPLAYS_GOOD = 44
EXTRA_REPLAYS_PLAIN = 28
SEED = 20261227


# ---------------------------------------------------------------------------
# Loading
# ---------------------------------------------------------------------------
@dataclass
class Day:
    sym: str
    date: str
    prev_date: str
    t: List[str]
    o: List[float]
    h: List[float]
    l: List[float]
    c: List[float]
    v: List[int]
    rv: List[Optional[float]]
    pt: List[str]
    po: List[float]
    ph: List[float]
    pl: List[float]
    pc: List[float]
    pv: List[int]
    lv: Levels
    lv_prev: Levels
    wk: Levels
    mo: Levels
    prev_close: float
    prev_high: float
    prev_low: float
    vwap: List[float] = field(default_factory=list)
    ema: List[float] = field(default_factory=list)
    seq: int = 0          # position in the symbol's day list

    # -- derived --------------------------------------------------------
    @property
    def key(self) -> str:
        return f"{self.sym}|{self.date}"

    @property
    def open(self) -> float:
        return self.o[0]

    @property
    def high(self) -> float:
        return max(self.h)

    @property
    def low(self) -> float:
        return min(self.l)

    @property
    def close(self) -> float:
        return self.c[-1]

    @property
    def range_pct(self) -> float:
        return (self.high - self.low) / self.open * 100

    @property
    def trendiness(self) -> float:
        rng = self.high - self.low
        return abs(self.close - self.open) / rng if rng > 0 else 0.0

    @property
    def gap_pct(self) -> float:
        return (self.open - self.prev_close) / self.prev_close * 100

    @property
    def wclass(self) -> str:
        return width_class(self.lv.width_pct)

    @property
    def rel(self) -> str:
        return relation(self.lv, self.lv_prev)


def _read(raw: Path, sym: str):
    import pandas as pd

    def one(kind: str):
        f = raw / f"{sym}_{kind}.csv"
        if not f.exists():
            return None
        df = pd.read_csv(f, index_col=0)
        df.index = pd.to_datetime(df.index, utc=True).tz_convert("Asia/Kolkata")
        df = df.dropna(subset=["Open", "High", "Low", "Close"])
        return df[(df.High >= df.Low) & (df.Low > 0)].sort_index()

    return one("5m"), one("1d")


def _period_levels(d1, freq: str) -> List[Tuple[Any, Levels]]:
    """[(period, levels built from that period's H/L/C)] in time order."""
    per = d1.index.tz_localize(None).to_period(freq)
    g = d1.groupby(per).agg(H=("High", "max"), L=("Low", "min"), C=("Close", "last"))
    return [(p, compute_levels(r.H, r.L, r.C)) for p, r in g.iterrows()]


def load_days(raw: Path, sym: str) -> List[Day]:
    m5, d1 = _read(raw, sym)
    if m5 is None or d1 is None or len(d1) < 60:
        return []
    d1_dates = [ts.date() for ts in d1.index]
    d1_pos = {d: i for i, d in enumerate(d1_dates)}
    weeks = _period_levels(d1, "W-SUN")
    months = _period_levels(d1, "M")

    def prev_period(levels, period):
        last = None
        for p, lv in levels:
            if p >= period:
                break
            last = lv
        return last

    import pandas as pd

    groups = [(d, g) for d, g in m5.groupby(m5.index.date) if len(g) >= MIN_CANDLES]
    slot_hist: Dict[str, deque] = defaultdict(lambda: deque(maxlen=10))
    out: List[Day] = []
    prev = None
    ema_val: Optional[float] = None
    for d, g in groups:
        t = [ts.strftime("%H:%M") for ts in g.index]
        o, h, l, c = ([r2(x) for x in g[col]] for col in ("Open", "High", "Low", "Close"))
        v = [int(x) for x in g["Volume"].fillna(0)]
        rv: List[Optional[float]] = []
        for slot, vol in zip(t, v):
            hist = slot_hist[slot]
            rv.append(round(vol / mean(hist), 2) if vol > 0 and len(hist) >= 5 and mean(hist) > 0 else None)
        for slot, vol in zip(t, v):
            if vol > 0:
                slot_hist[slot].append(vol)
        # EMA(20) of 5-minute closes, carried across days like a chart does.
        ema: List[float] = []
        k = 2 / 21
        for x in c:
            ema_val = x if ema_val is None else ema_val + k * (x - ema_val)
            ema.append(r2(ema_val))
        # Session VWAP on typical price; the first bar often has no volume.
        vwap: List[float] = []
        pv_sum = v_sum = 0.0
        for hh, ll, cc, vol in zip(h, l, c, v):
            pv_sum += (hh + ll + cc) / 3 * vol
            v_sum += vol
            vwap.append(r2(pv_sum / v_sum) if v_sum > 0 else r2((hh + ll + cc) / 3))

        cur = dict(date=d, t=t, o=o, h=h, l=l, c=c, v=v, rv=rv, ema=ema, vwap=vwap)
        pos = d1_pos.get(d)
        if prev is not None and pos is not None and pos >= 2 and d1_dates[pos - 1] == prev["date"]:
            b1, b2 = d1.iloc[pos - 1], d1.iloc[pos - 2]
            ts = pd.Timestamp(d)
            wk = prev_period(weeks, ts.to_period("W-SUN"))
            mo = prev_period(months, ts.to_period("M"))
            if wk is not None and mo is not None:
                out.append(Day(
                    sym=sym, date=d.isoformat(), prev_date=prev["date"].isoformat(),
                    t=t, o=o, h=h, l=l, c=c, v=v, rv=rv,
                    pt=prev["t"], po=prev["o"], ph=prev["h"], pl=prev["l"],
                    pc=prev["c"], pv=prev["v"],
                    lv=compute_levels(b1.High, b1.Low, b1.Close),
                    lv_prev=compute_levels(b2.High, b2.Low, b2.Close),
                    wk=wk, mo=mo,
                    prev_close=r2(b1.Close), prev_high=r2(b1.High), prev_low=r2(b1.Low),
                    vwap=vwap, ema=ema, seq=len(out),
                ))
        prev = cur
    return out


# ---------------------------------------------------------------------------
# Triggers, checklist, simulation
# ---------------------------------------------------------------------------
def _buf(price: float) -> float:
    return max(TICK, round(price * 0.0005 / TICK) * TICK)


def _idx_at_or_before(t: List[str], hhmm: str) -> int:
    last = 0
    for i, x in enumerate(t):
        if x <= hhmm:
            last = i
    return last


def find_trigger(d: Day, first: str = FIRST_ENTRY, last: str = LAST_ENTRY) -> Optional[Tuple[int, str, int]]:
    """First course entry event of the day: (candle index, kind, direction).
    `first` and `last` bound the candles searched; the course's own window is the default."""
    lv = d.lv
    tol = d.open * 0.0005
    for i in range(1, len(d.t)):
        if d.t[i] < first:
            continue
        if d.t[i] > last:
            break
        o, h, l, c = d.o[i], d.h[i], d.l[i], d.c[i]
        before = d.c[:i]
        green, red = c > o, c < o
        # R1 / S1 breakout: first close beyond the level.
        if green and c > lv.r1 and max(before) <= lv.r1 and d.open < lv.r1:
            return i, "r1_break", 1
        if red and c < lv.s1 and min(before) >= lv.s1 and d.open > lv.s1:
            return i, "r1_break", -1
        # TC / BC retest: price was outside, dips back to the edge and holds.
        if (green and l <= lv.tc + tol and c > lv.tc and max(before) > lv.tc + 2 * tol
                and min(before) >= lv.bc):
            return i, "tc_retest", 1
        if (red and h >= lv.bc - tol and c < lv.bc and min(before) < lv.bc - 2 * tol
                and max(before) <= lv.tc):
            return i, "tc_retest", -1
        # Break out of the CPR after sitting inside it.
        inside_recent = sum(1 for x in before[-6:] if lv.bc <= x <= lv.tc)
        if green and c > lv.tc and before[-1] <= lv.tc and inside_recent >= 3:
            return i, "cpr_break", 1
        if red and c < lv.bc and before[-1] >= lv.bc and inside_recent >= 3:
            return i, "cpr_break", -1
        # First rejection at R1 / S1 (a counter-trend fade).
        if red and h >= lv.r1 and c < lv.r1 and max(before) < lv.r1 and c > lv.tc:
            return i, "r1_reject", -1
        if green and l <= lv.s1 and c > lv.s1 and min(before) > lv.s1 and c < lv.bc:
            return i, "r1_reject", 1
    return None


def plan_levels(d: Day, i: int, kind: str, direction: int) -> Tuple[float, float]:
    lv, c = d.lv, d.c[i]
    b = _buf(c)
    if kind in ("tc_retest", "cpr_break"):
        return (lv.bc - b, lv.r1) if direction > 0 else (lv.tc + b, lv.s1)
    if kind == "r1_break":
        return ((min(d.l[i], lv.r1) - b, lv.r2) if direction > 0
                else (max(d.h[i], lv.s1) + b, lv.s2))
    # r1_reject — fade back to the CPR edge
    return ((max(d.h[i], lv.r1) + b, lv.tc) if direction < 0
            else (min(d.l[i], lv.s1) - b, lv.bc))


def evaluate(d: Day, i: int, kind: str, direction: int) -> Optional[Dict[str, Any]]:
    c = d.c[i]
    stop, target = plan_levels(d, i, kind, direction)
    stop, target = r2(stop), r2(target)
    risk = (c - stop) * direction
    reward = (target - c) * direction
    if risk <= 0:
        return None
    rr = reward / risk
    z = zone(c, d.lv)
    wk_side = side(c, d.wk) * direction
    mo_side = side(c, d.mo) * direction
    rv = d.rv[i]
    checks = {
        "with_trend": kind != "r1_reject",
        "daily_side": side(c, d.lv) == direction,
        "zone_ok": z not in ("above_r4", "r3_r4", "s3_s4", "below_s4"),
        "rr": rr >= MIN_RR,
        "time": FIRST_ENTRY <= d.t[i] <= LAST_ENTRY,
        "vwap": (c - d.vwap[i]) * direction > 0,
        "narrow": d.wclass == "narrow",
        "not_wide": d.wclass != "wide",
        "weekly": wk_side,          # +1 agrees, 0 inside weekly CPR, -1 opposes
        "monthly": mo_side,
        "ema": (c - d.ema[i]) * direction > 0,
        "volume": rv is not None and rv >= (1.5 if kind in ("r1_break", "cpr_break") else 1.0),
    }
    mandatory = all(checks[k] for k in ("with_trend", "daily_side", "zone_ok", "rr", "time", "vwap"))
    if (mandatory and checks["narrow"] and wk_side > 0 and mo_side >= 0
            and (checks["ema"] or checks["volume"])):
        grade = "A"
    elif mandatory and checks["not_wide"] and wk_side >= 0:
        grade = "B"
    else:
        grade = "C"
    qty = min(math.floor(RISK_RS / risk), math.floor(MAX_POSITION_RS / c))
    return dict(i=i, kind=kind, dir=direction, entry=c, stop=stop, target=target,
                risk=r2(risk), risk_pct=round(risk / c * 100, 3), rr=round(rr, 2),
                zone=z, grade=grade, checks=checks, rvol=rv, qty=qty)


def simulate(d: Day, ev: Dict[str, Any]) -> Dict[str, Any]:
    i, direction = ev["i"], ev["dir"]
    entry, stop, target = ev["entry"], ev["stop"], ev["target"]
    last = _idx_at_or_before(d.t, TIME_EXIT)
    exit_i, exit_px, how = last, d.c[last], "time"
    for j in range(i + 1, last + 1):
        hit_stop = d.l[j] <= stop if direction > 0 else d.h[j] >= stop
        hit_tgt = d.h[j] >= target if direction > 0 else d.l[j] <= target
        if hit_stop:            # stop first when one candle touches both
            exit_i, exit_px, how = j, stop, "stop"
            break
        if hit_tgt:
            exit_i, exit_px, how = j, target, "target"
            break
    risk = (entry - stop) * direction
    gross_r = (exit_px - entry) * direction / risk
    qty = ev["qty"]
    out = dict(exit_i=exit_i, exit=r2(exit_px), how=how, r=round(gross_r, 2))
    if qty >= 1:
        buy, sell = (entry, exit_px) if direction > 0 else (exit_px, entry)
        cost = round_trip_cost(buy * qty, sell * qty)
        pnl = (exit_px - entry) * direction * qty
        out.update(cost=cost, pnl=r2(pnl), net=r2(pnl - cost),
                   r_net=round((pnl - cost) / (qty * risk), 2),
                   cost_r=round(cost / (qty * risk), 2))
    return out


# ---------------------------------------------------------------------------
# Study tables
# ---------------------------------------------------------------------------
def _pct(n: int, d: int) -> float:
    return round(100 * n / d, 1) if d else 0.0


def study_width(days: List[Day]) -> Dict[str, Any]:
    """Do narrow-CPR days move or trend more? Ranges are measured against
    each stock's own median day, so volatile and quiet stocks can be pooled."""
    by_sym: Dict[str, List[Day]] = defaultdict(list)
    for d in days:
        by_sym[d.sym].append(d)
    rows = []
    for sym, ds in by_sym.items():
        med_rng = median(x.range_pct for x in ds)
        med_w = median(x.lv.width_pct for x in ds)
        for x in ds:
            beyond = x.close > x.lv.r1 or x.close < x.lv.s1
            touched_p = x.low <= x.lv.p <= x.high
            rows.append(dict(cls=x.wclass, rel_w=x.lv.width_pct / med_w if med_w else 1,
                             rel_rng=x.range_pct / med_rng, trend=x.trendiness,
                             trend_day=x.trendiness >= 0.6 and x.range_pct >= med_rng,
                             beyond=beyond, touched=touched_p))

    def table(groups: Dict[str, List[dict]], order: List[str]) -> List[dict]:
        out = []
        for name in order:
            g = groups.get(name, [])
            if not g:
                continue
            out.append(dict(
                group=name, days=len(g),
                rel_range=round(median(r["rel_rng"] for r in g), 2),
                trendiness=round(mean(r["trend"] for r in g), 2),
                trend_days=_pct(sum(r["trend_day"] for r in g), len(g)),
                closed_beyond_r1s1=_pct(sum(r["beyond"] for r in g), len(g)),
                touched_pivot=_pct(sum(r["touched"] for r in g), len(g)),
            ))
        return out

    fixed: Dict[str, List[dict]] = defaultdict(list)
    for r in rows:
        fixed[r["cls"]].append(r)
    ranked = sorted(rows, key=lambda r: r["rel_w"])
    n = len(ranked)
    own = {"narrowest third": ranked[: n // 3], "middle third": ranked[n // 3: 2 * n // 3],
           "widest third": ranked[2 * n // 3:]}
    return dict(
        stock_days=n, stocks=len(by_sym),
        fixed=table(fixed, ["narrow", "medium", "wide"]),
        own=table(own, list(own)),
    )


def study_claims(days: List[Day]) -> Dict[str, Dict[str, Any]]:
    """Base rates behind the popular CPR claims. Each table is ready to draw:
    {head, rows, n}. Lessons quote these, so definitions are spelled out here.

    Everything is counted per stock-day; "10:00" means the close of the
    5-minute candle that starts at 10:00 (or the last one before it)."""
    n = len(days)
    out: Dict[str, Dict[str, Any]] = {}
    signed = lambda x: f"{x:+.2f}%".replace("-", "\u2212")
    pc = lambda a, b: f"{_pct(a, b)}%"

    # -- bias: which side of the daily CPR at 10:00, and where the day ended
    rows = []
    for label, want in (("Above the CPR", 1), ("Inside the CPR", 0), ("Below the CPR", -1)):
        g = []
        for d in days:
            px = d.c[_idx_at_or_before(d.t, "10:00")]
            if side(px, d.lv) == want:
                g.append((d, px))
        if not g:
            continue
        rows.append([label, len(g),
                     pc(sum(d.close > d.lv.tc for d, _ in g), len(g)),
                     pc(sum(d.close < d.lv.bc for d, _ in g), len(g)),
                     pc(sum(d.close > px for d, px in g), len(g)),
                     signed(mean((d.close - px) / px * 100 for d, px in g))])
    out["bias"] = dict(head=["Price at 10:00", "Stock-days", "Closed above the CPR", "Closed below the CPR",
                             "Closed higher than at 10:00", "Average move, 10:00 to close"], rows=rows, n=n)

    # -- two-day relationship
    names = [("ascending", "Ascending"), ("descending", "Descending"), ("overlap_up", "Overlapping, pivot higher"),
             ("overlap_down", "Overlapping, pivot lower"), ("inside", "Inside yesterday's"), ("outside", "Outside yesterday's")]
    rows = []
    for key, label in names:
        g = [d for d in days if d.rel == key]
        if g:
            rows.append([label, len(g), pc(sum(d.close > d.lv.tc for d in g), len(g)),
                         pc(sum(d.close < d.lv.bc for d in g), len(g)),
                         pc(sum(d.close > d.open for d in g), len(g))])
    out["relation"] = dict(head=["Today's CPR vs yesterday's", "Stock-days", "Closed above today's CPR",
                                 "Closed below today's CPR", "Closed above the open"], rows=rows, n=n)

    # -- how far price travels
    rows = []
    for k in "1234":
        r, sp = f"r{k}", f"s{k}"
        rows.append([f"R{k} or S{k}",
                     pc(sum(d.high >= getattr(d.lv, r) or d.low <= getattr(d.lv, sp) for d in days), n),
                     pc(sum(d.close > getattr(d.lv, r) or d.close < getattr(d.lv, sp) for d in days), n)])
    rows.insert(0, ["The CPR band itself", pc(sum(d.low <= d.lv.tc and d.high >= d.lv.bc for d in days), n), "\u2013"])
    out["reach"] = dict(head=["Level", "Days price touched it", "Days price closed beyond it"], rows=rows, n=n)

    # -- once a level is touched
    rows = []
    for label, touched, nxt, beyond, back in (
        ("R1", lambda d: d.high >= d.lv.r1, lambda d: d.high >= d.lv.r2, lambda d: d.close > d.lv.r1, lambda d: d.close < d.lv.tc),
        ("S1", lambda d: d.low <= d.lv.s1, lambda d: d.low <= d.lv.s2, lambda d: d.close < d.lv.s1, lambda d: d.close > d.lv.bc),
        ("R3", lambda d: d.high >= d.lv.r3, lambda d: d.high >= d.lv.r4, lambda d: d.close > d.lv.r3, None),
        ("S3", lambda d: d.low <= d.lv.s3, lambda d: d.low <= d.lv.s4, lambda d: d.close < d.lv.s3, None),
    ):
        g = [d for d in days if touched(d)]
        if g:
            rows.append([label, len(g), pc(sum(nxt(d) for d in g), len(g)), pc(sum(beyond(d) for d in g), len(g)),
                         pc(sum(back(d) for d in g), len(g)) if back else "\u2013"])
    out["follow"] = dict(head=["Level touched", "Stock-days", "Went on to the next level", "Closed beyond it",
                               "Closed back on the far side of the CPR"], rows=rows, n=n)

    # -- agreement between daily, weekly and monthly CPR at 10:00
    groups: Dict[str, List[float]] = defaultdict(list)
    for d in days:
        px = d.c[_idx_at_or_before(d.t, "10:00")]
        sd, sw, sm = side(px, d.lv), side(px, d.wk), side(px, d.mo)
        if sd == 0:
            continue
        key = ("Daily, weekly and monthly agree" if sd == sw == sm
               else "Daily and weekly agree, monthly does not" if sd == sw
               else "Price is inside the weekly CPR" if sw == 0 else "Weekly is against the daily")
        groups[key].append((d.close - px) / px * 100 * sd)
    rows = [[k, len(groups[k]), pc(sum(m > 0 for m in groups[k]), len(groups[k])), signed(mean(groups[k]))]
            for k in ("Daily, weekly and monthly agree", "Daily and weekly agree, monthly does not",
                      "Price is inside the weekly CPR", "Weekly is against the daily") if groups[k]]
    out["align"] = dict(head=["At 10:00", "Stock-days", "Rest of the day went the daily CPR's way",
                              "Average move that way, 10:00 to close"], rows=rows, n=n)

    # -- virgin CPR: yesterday's CPR was never touched yesterday; today price visits it
    res: List[str] = []
    virgin_days = 0
    for d in days:
        p = d.lv_prev
        above, below = min(d.pl) > p.tc, max(d.ph) < p.bc
        virgin_days += above or below
        unit = max(p.tc - p.bc, p.tc * 0.001)
        if above and d.open > p.tc:
            i = next((k for k in range(len(d.t)) if d.l[k] <= p.tc), None)
            if i is not None:
                r = "neither"
                for j in range(i, min(len(d.t), i + 13)):
                    if d.c[j] < p.bc:
                        r = "broke"
                        break
                    if j > i and d.h[j] >= p.tc + 2 * unit:
                        r = "bounced"
                        break
                res.append(r)
        elif below and d.open < p.bc:
            i = next((k for k in range(len(d.t)) if d.h[k] >= p.bc), None)
            if i is not None:
                r = "neither"
                for j in range(i, min(len(d.t), i + 13)):
                    if d.c[j] > p.tc:
                        r = "broke"
                        break
                    if j > i and d.l[j] <= p.bc - 2 * unit:
                        r = "bounced"
                        break
                res.append(r)
    out["virgin"] = dict(
        head=["In the hour after price first touched it", "Share of visits"],
        rows=[["Bounced away by at least twice the CPR's width", pc(res.count("bounced"), len(res))],
              ["A candle closed through to the other side", pc(res.count("broke"), len(res))],
              ["Neither", pc(res.count("neither"), len(res))]],
        n=len(res), virgin_days=virgin_days)

    # -- gaps of 0.5% or more
    rows = []
    for label, sign in (("Gap up", 1), ("Gap down", -1)):
        g = [d for d in days if d.gap_pct * sign >= 0.5]
        if g:
            filled = sum((d.low <= d.prev_close) if sign > 0 else (d.high >= d.prev_close) for d in g)
            went = sum((d.close - d.open) * sign > 0 for d in g)
            rows.append([label, len(g), pc(filled, len(g)), pc(went, len(g))])
    out["gaps"] = dict(head=["Open vs yesterday's close", "Stock-days", "Traded back to yesterday's close",
                             "Closed beyond the open in the gap's direction"], rows=rows, n=n)

    # -- when the day's high and low are made
    buckets = [("09:15 \u2013 09:45", "09:45"), ("09:45 \u2013 11:00", "11:00"), ("11:00 \u2013 13:30", "13:30"),
               ("13:30 \u2013 14:30", "14:30"), ("14:30 \u2013 15:30", "99:99")]
    counts = [0] * len(buckets)
    for d in days:
        for i in (max(range(len(d.h)), key=lambda k: d.h[k]), min(range(len(d.l)), key=lambda k: d.l[k])):
            counts[next(k for k, (_, end) in enumerate(buckets) if d.t[i] < end)] += 1
    first15 = median((max(d.h[:3]) - min(d.l[:3])) / (d.high - d.low) for d in days if d.high > d.low)
    out["clock"] = dict(head=["Time of day", "Share of the day's highs and lows made then"],
                        rows=[[b[0], pc(c, 2 * n)] for b, c in zip(buckets, counts)], n=n,
                        first15_share=round(first15 * 100))

    cam = sum(1 for d in days if camarilla_inside(d.lv))
    out["camarilla"] = dict(head=["", "Stock-days", "Share"],
                            rows=[["Camarilla R3 or S3 falls inside the daily CPR", cam, pc(cam, n)]], n=n)
    return out


def _rsi(closes: List[float], n: int = 14) -> List[Optional[float]]:
    """Wilder's RSI."""
    out: List[Optional[float]] = [None] * len(closes)
    gain = loss = 0.0
    for i in range(1, len(closes)):
        ch = closes[i] - closes[i - 1]
        up, dn = max(ch, 0.0), max(-ch, 0.0)
        if i <= n:
            gain += up
            loss += dn
            if i < n:
                continue
            gain, loss = gain / n, loss / n
        else:
            gain, loss = (gain * (n - 1) + up) / n, (loss * (n - 1) + dn) / n
        out[i] = 100.0 if loss == 0 else 100 - 100 / (1 + gain / loss)
    return out


def study_confirm(days: List[Day], trades: List[Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
    """Did each confirmation tool help? Tables for Part 4, same shape as study_claims."""
    out: Dict[str, Dict[str, Any]] = {}
    n = len(days)
    pc = lambda a, b: f"{_pct(a, b)}%"
    rr = lambda x: f"{x:+.2f}R".replace("-", "\u2212")
    signed = lambda x: f"{x:+.2f}%".replace("-", "\u2212")

    def row(label: str, ts: List[Dict[str, Any]]) -> List[Any]:
        if not ts:
            return [label, 0, "\u2013", "\u2013", "\u2013"]
        return [label, len(ts), pc(sum(t["out"]["r"] > 0 for t in ts), len(ts)),
                rr(mean(t["out"]["r"] for t in ts)), rr(mean(t["out"]["r_net"] for t in ts))]

    head = ["At the entry candle", "Trades", "Win rate", "Per trade, before costs", "Per trade, after costs"]
    ck = lambda key, val=True: [t for t in trades if t["checks"][key] == val]
    out["checks"] = dict(head=head, n=len(trades), rows=[
        row("Right side of VWAP", ck("vwap")), row("Wrong side of VWAP", ck("vwap", False)),
        row("Right side of the 20 EMA", ck("ema")), row("Wrong side of the 20 EMA", ck("ema", False)),
        row("Volume threshold met", ck("volume")), row("Volume threshold not met", ck("volume", False)),
        row("Weekly CPR agrees", ck("weekly", 1)), row("Weekly CPR against", ck("weekly", -1)),
    ])

    brk = [t for t in trades if t["kind"] in ("r1_break", "cpr_break") and t["rvol"] is not None]
    out["rvol"] = dict(head=["Relative volume of the breakout candle", "Trades", "Win rate",
                             "Per trade, before costs", "Per trade, after costs"], n=len(brk), rows=[
        row(label, [t for t in brk if lo <= t["rvol"] < hi])
        for label, lo, hi in (("Below 1.0\u00d7 (quieter than usual)", 0, 1), ("1.0\u00d7 to 1.5\u00d7", 1, 1.5),
                              ("1.5\u00d7 to 2.5\u00d7", 1.5, 2.5), ("2.5\u00d7 or more", 2.5, 1e9))])

    # -- when the day's volume trades
    buckets = [("09:15 \u2013 10:00", "10:00", 45), ("10:00 \u2013 11:30", "11:30", 90), ("11:30 \u2013 13:30", "13:30", 120),
               ("13:30 \u2013 14:30", "14:30", 60), ("14:30 \u2013 15:30", "99:99", 60)]
    vol = [0.0] * len(buckets)
    for d in days:
        for t, v in zip(d.t, d.v):
            vol[next(k for k, b in enumerate(buckets) if t < b[1])] += v
    total = sum(vol)
    out["volclock"] = dict(head=["Time of day", "Share of the day's volume", "Compared with an even spread"], n=n, rows=[
        [b[0], pc(vol[k], total), f"{vol[k] / total / (b[2] / 375):.1f}\u00d7"] for k, b in enumerate(buckets)])

    # -- VWAP: side at 10:00 with / against the daily CPR, and how often price crossed it
    groups: Dict[str, List[float]] = defaultdict(list)
    crosses: List[Tuple[int, bool]] = []
    for d in days:
        i = _idx_at_or_before(d.t, "10:00")
        px = d.c[i]
        sv, sc = (1 if px > d.vwap[i] else -1), side(px, d.lv)
        if sc != 0:
            groups["agree" if sv == sc else "disagree"].append((d.close - px) / px * 100 * sc)
        k = sum(1 for j in range(4, len(d.c)) if (d.c[j] - d.vwap[j]) * (d.c[j - 1] - d.vwap[j - 1]) < 0)
        crosses.append((k, d.trendiness >= 0.6))
    out["vwap"] = dict(head=["At 10:00", "Stock-days", "Rest of the day went the daily CPR's way",
                             "Average move that way, 10:00 to close"], n=n, rows=[
        ["Price on the same side of VWAP and the daily CPR", len(groups["agree"]),
         pc(sum(m > 0 for m in groups["agree"]), len(groups["agree"])), signed(mean(groups["agree"]))],
        ["VWAP and the daily CPR disagree", len(groups["disagree"]),
         pc(sum(m > 0 for m in groups["disagree"]), len(groups["disagree"])), signed(mean(groups["disagree"]))]])
    rows = []
    for label, lo, hi in (("Fewer than 3", 0, 3), ("3 to 6", 3, 7), ("7 or more", 7, 10**6)):
        g = [t for k, t in crosses if lo <= k < hi]
        rows.append([label, len(g), pc(sum(g), len(g))])
    out["vwap_cross"] = dict(head=["Times price crossed VWAP during the day", "Stock-days",
                                   "Days that moved mostly one way"], n=n, rows=rows)

    # -- RSI(14) on 5-minute closes: does an extreme reading reverse?
    ob: List[float] = []
    osd: List[float] = []
    for d in days:
        full = d.pc + d.c
        r = _rsi(full)
        for i in range(len(d.pc) + 3, len(full) - 12):
            if r[i] is None or r[i - 1] is None:
                continue
            fwd = (full[i + 12] - full[i]) / full[i] * 100
            if r[i] >= 70 > r[i - 1]:
                ob.append(fwd)
            if r[i] <= 30 < r[i - 1]:
                osd.append(fwd)
    out["rsi"] = dict(head=["Signal", "Times seen", "Price had reversed an hour later", "Average move over that hour"],
                      n=len(ob) + len(osd), rows=[
        ["RSI rises above 70 (\u201coverbought\u201d)", len(ob), pc(sum(x < 0 for x in ob), len(ob)), signed(mean(ob))],
        ["RSI falls below 30 (\u201coversold\u201d)", len(osd), pc(sum(x > 0 for x in osd), len(osd)), signed(mean(osd))]])
    return out


def _failed_break_trades(days: List[Day]) -> List[Dict[str, Any]]:
    """Fade a failed R1/S1 breakout: first close beyond the level, then a close back
    inside within 30 minutes. Enter at that close, stop beyond the breakout's extreme,
    target the near edge of the CPR."""
    res: List[Dict[str, Any]] = []
    for d in days:
        first, last_ok = _idx_at_or_before(d.t, FIRST_ENTRY), _idx_at_or_before(d.t, LAST_ENTRY)
        for sign in (1, -1):
            lvl, edge = (d.lv.r1, d.lv.tc) if sign > 0 else (d.lv.s1, d.lv.bc)
            for i in range(max(first, 1), len(d.c) - 6):
                if not ((d.c[i] - lvl) * sign > 0 and (d.c[i - 1] - lvl) * sign <= 0):
                    continue
                if any((d.c[j] - lvl) * sign > 0 for j in range(0, i - 1)):
                    break
                j = next((j for j in range(i + 1, i + 7) if (d.c[j] - lvl) * sign <= 0), None)
                if j is not None and j <= last_ok:
                    ext = max(d.h[i:j + 1]) if sign > 0 else min(d.l[i:j + 1])
                    entry = d.c[j]
                    stop = r2(ext + _buf(entry) * sign)
                    risk, reward = (stop - entry) * sign, (entry - edge) * sign
                    if risk > 0 and reward > 0:
                        qty = min(math.floor(RISK_RS / risk), math.floor(MAX_POSITION_RS / entry))
                        if qty >= 1:
                            ev = dict(i=j, dir=-sign, entry=entry, stop=stop, target=r2(edge), qty=qty,
                                      rr=reward / risk, vwap_ok=(entry - d.vwap[j]) * -sign > 0)
                            ev["out"] = simulate(d, ev)
                            res.append(ev)
                break
    return res


def study_traps(days: List[Day], trades: List[Dict[str, Any]],
                day_of: Dict[int, Day]) -> Dict[str, Dict[str, Any]]:
    """False breakouts, stop-outs, timing and per-setup detail: tables for Parts 5 to 7."""
    out: Dict[str, Dict[str, Any]] = {}
    pc = lambda a, b: f"{_pct(a, b)}%"
    rr = lambda x: f"{x:+.2f}R".replace("-", "\u2212")

    # -- first 5-minute close beyond a level: did it hold?
    def breaks(level_of, early: Optional[bool] = None) -> List[Tuple[bool, bool, bool]]:
        res = []
        for d in days:
            first = _idx_at_or_before(d.t, FIRST_ENTRY)
            for sign in (1, -1):
                lvl = level_of(d, sign)
                for i in range(max(first, 1), len(d.c) - 6):
                    if (d.c[i] - lvl) * sign > 0 and (d.c[i - 1] - lvl) * sign <= 0:
                        if any((d.c[j] - lvl) * sign > 0 for j in range(0, i - 1)):
                            break      # not the first close beyond it today
                        if early is not None and (d.t[i] < "10:15") != early:
                            break
                        back3 = any((d.c[j] - lvl) * sign <= 0 for j in range(i + 1, i + 4))
                        back6 = any((d.c[j] - lvl) * sign <= 0 for j in range(i + 1, i + 7))
                        res.append((back3, back6, (d.close - lvl) * sign > 0))
                        break
        return res

    r1s1 = lambda d, s: d.lv.r1 if s > 0 else d.lv.s1
    pdhl = lambda d, s: d.prev_high if s > 0 else d.prev_low
    cpr = lambda d, s: d.lv.tc if s > 0 else d.lv.bc
    rows = []
    for label, fn, early in (("R1 or S1", r1s1, None), ("  \u2026 before 10:15", r1s1, True),
                             ("  \u2026 10:15 or later", r1s1, False),
                             ("Yesterday's high or low", pdhl, None), ("Out of the CPR (TC or BC)", cpr, None)):
        b = breaks(fn, early)
        rows.append([label, len(b), pc(sum(x[0] for x in b), len(b)), pc(sum(x[1] for x in b), len(b)),
                     pc(sum(x[2] for x in b), len(b))])
    out["fakeout"] = dict(head=["First 5-minute close beyond\u2026", "Times seen", "Closed back within 15 minutes",
                                "Closed back within 30 minutes", "Still beyond it at the day's close"],
                          n=len(days), rows=rows)

    # -- what happened after a stop was hit
    stopped = [t for t in trades if t["out"]["how"] == "stop"]
    hit_tgt = back_entry = 0
    for t in stopped:
        d, sgn, j = day_of[id(t)], t["dir"], t["out"]["exit_i"]
        rest_h, rest_l = d.h[j + 1:], d.l[j + 1:]
        if rest_h:
            ext = max(rest_h) if sgn > 0 else min(rest_l)
            hit_tgt += (ext - t["target"]) * sgn >= 0
            back_entry += (ext - t["entry"]) * sgn >= 0
    out["afterstop"] = dict(head=["After the stop was hit, later the same day\u2026", "Share of stopped trades"],
                            n=len(stopped), rows=[
        ["Price came back through the entry price", pc(back_entry, len(stopped))],
        ["Price went on to reach the original target", pc(hit_tgt, len(stopped))],
        ["Neither \u2014 the stop saved a larger loss or a dead trade", pc(len(stopped) - back_entry, len(stopped))]])

    def row(label: str, ts: List[Dict[str, Any]]) -> List[Any]:
        if not ts:
            return [label, 0, "\u2013", "\u2013", "\u2013"]
        return [label, len(ts), pc(sum(t["out"]["r"] > 0 for t in ts), len(ts)),
                rr(mean(t["out"]["r"] for t in ts)), rr(mean(t["out"]["r_net"] for t in ts))]
    head = ["Trades", "Win rate", "Per trade, before costs", "Per trade, after costs"]

    tm = lambda t: day_of[id(t)].t[t["i"]]
    out["entrytime"] = dict(head=["Entry time"] + head, n=len(trades), rows=[
        row(label, [t for t in trades if a <= tm(t) < b]) for label, a, b in (
            ("09:30 \u2013 10:00", "09:30", "10:00"), ("10:00 \u2013 11:00", "10:00", "11:00"),
            ("11:00 \u2013 12:30", "11:00", "12:30"), ("12:30 \u2013 14:30", "12:30", "14:31"))])

    out["stopsize"] = dict(head=["Stop distance (% of price)", "Trades", "Win rate", "Per trade, before costs",
                                 "Costs", "Per trade, after costs"], n=len(trades), rows=[
        (lambda ts: [label, len(ts), pc(sum(t["out"]["r"] > 0 for t in ts), len(ts)),
                     rr(mean(t["out"]["r"] for t in ts)), f"{mean(t['out']['cost_r'] for t in ts):.2f}R",
                     rr(mean(t["out"]["r_net"] for t in ts))])([t for t in trades if a <= t["risk_pct"] < b])
        for label, a, b in (("Under 0.20%", 0, 0.2), ("0.20% to 0.40%", 0.2, 0.4),
                            ("0.40% to 0.70%", 0.4, 0.7), ("0.70% or more", 0.7, 99))])

    gap = lambda t: day_of[id(t)].gap_pct
    out["gaptrades"] = dict(head=["Entry on a day that\u2026"] + head, n=len(trades), rows=[
        row("Opened within 0.5% of yesterday's close", [t for t in trades if abs(gap(t)) < 0.5]),
        row("Gapped 0.5% or more \u2014 trade in the gap's direction", [t for t in trades if abs(gap(t)) >= 0.5 and gap(t) * t["dir"] > 0]),
        row("Gapped 0.5% or more \u2014 trade against the gap", [t for t in trades if abs(gap(t)) >= 0.5 and gap(t) * t["dir"] < 0])])

    # -- per-setup detail
    names = (("tc_retest", "CPR retest (TC or BC)"), ("cpr_break", "Break out of the CPR"),
             ("r1_break", "R1 or S1 breakout"), ("r1_reject", "R1 or S1 rejection (counter-trend)"))
    rows = []
    for k, label in names:
        ts = [t for t in trades if t["kind"] == k]
        w = [t["out"]["r"] for t in ts if t["out"]["r"] > 0]
        l = [t["out"]["r"] for t in ts if t["out"]["r"] <= 0]
        rows.append([label, len(ts), pc(len(w), len(ts)), rr(mean(w)), rr(mean(l)),
                     pc(sum(t["out"]["how"] == "target" for t in ts), len(ts)),
                     pc(sum(t["out"]["how"] == "stop" for t in ts), len(ts)),
                     pc(sum(t["out"]["how"] == "time" for t in ts), len(ts))])
    out["setups"] = dict(head=["Setup", "Trades", "Win rate", "Average winner", "Average loser",
                               "Hit target", "Hit stop", "Closed at 15:10"], n=len(trades), rows=rows)
    rows = []
    for k, label in names:
        for dl, sg in (("long", 1), ("short", -1)):
            rows.append(row(f"{label} \u2014 {dl}", [t for t in trades if t["kind"] == k and t["dir"] == sg]))
    out["setups_dir"] = dict(head=["Setup and direction"] + head, n=len(trades), rows=rows)
    rows = []
    for k, label in names[:3]:
        for g in ("A", "B", "C"):
            rows.append(row(f"{label} \u2014 grade {g}", [t for t in trades if t["kind"] == k and t["grade"] == g]))
    out["setups_grade"] = dict(head=["Setup and grade"] + head, n=len(trades), rows=rows)

    fb = _failed_break_trades(days)
    out["failedbreak"] = dict(head=["Fading a failed R1 or S1 breakout"] + head, n=len(fb), rows=[
        row("Every failed breakout", fb),
        row("Reward at least 1.5 times the risk", [t for t in fb if t["rr"] >= MIN_RR]),
        row("\u2026 and on the fade's side of VWAP", [t for t in fb if t["rr"] >= MIN_RR and t["vwap_ok"]])])

    # -- the opening: does the first 15 minutes' direction persist?
    grp: Dict[str, List[float]] = defaultdict(list)
    for d in days:
        i = _idx_at_or_before(d.t, "09:25")
        mv = d.c[i] - d.open
        if mv == 0:
            continue
        sgn = 1 if mv > 0 else -1
        big = abs(mv) / d.open * 100 >= 0.5
        grp["big" if big else "small"].append((d.close - d.c[i]) / d.c[i] * 100 * sgn)
    out["opening"] = dict(head=["First 15 minutes", "Stock-days", "Rest of the day continued that way",
                                "Average further move that way"], n=len(days), rows=[
        [label, len(grp[k]), pc(sum(m > 0 for m in grp[k]), len(grp[k])),
         f"{mean(grp[k]):+.2f}%".replace("-", "\u2212")]
        for label, k in (("Moved 0.5% or more from the open", "big"), ("Moved less than 0.5%", "small"))])
    return out


def _managed_r(d: Day, ev: Dict[str, Any], mode: str) -> float:
    """Gross R of one trade under a management rule.
    plan: stop and target as planned.  be: stop to entry once +1R is reached.
    half: sell half at +1R, stop to entry on the rest.  trail: after +1R, trail the stop
    behind each completed candle, no target.  run: original stop, no target, exit 15:10."""
    i, sgn = ev["i"], ev["dir"]
    entry, stop, target = ev["entry"], ev["stop"], ev["target"]
    risk = (entry - stop) * sgn
    last = _idx_at_or_before(d.t, TIME_EXIT)
    one_r = entry + risk * sgn
    cur, armed, banked, size = stop, False, 0.0, 1.0
    for j in range(i + 1, last + 1):
        hi, lo = d.h[j], d.l[j]
        if (lo <= cur) if sgn > 0 else (hi >= cur):
            return banked + size * (cur - entry) * sgn / risk
        if mode in ("plan", "be", "half") and ((hi >= target) if sgn > 0 else (lo <= target)):
            return banked + size * (target - entry) * sgn / risk
        if not armed and ((hi >= one_r) if sgn > 0 else (lo <= one_r)) and mode in ("be", "half", "trail"):
            armed = True
            if mode == "half":
                banked, size = 0.5, 0.5
            cur = entry
        if armed and mode == "trail":
            cur = max(cur, lo) if sgn > 0 else min(cur, hi)
    return banked + size * (d.c[last] - entry) * sgn / risk


def study_risk(trades: List[Dict[str, Any]], day_of: Dict[int, Day]) -> Dict[str, Dict[str, Any]]:
    """Trade management variants and what a run of 50 trades can look like (Part 7)."""
    out: Dict[str, Dict[str, Any]] = {}
    rr = lambda x: f"{x:+.2f}R".replace("-", "\u2212")
    modes = (("plan", "As planned: stop and target, nothing moved"),
             ("be", "Stop moved to the entry price once +1R is reached"),
             ("half", "Half sold at +1R, stop to entry on the rest"),
             ("trail", "After +1R, stop trailed behind each candle; no target"),
             ("run", "No target: original stop, hold until 15:10"))
    ab = [t for t in trades if t["grade"] in "AB"]
    rows = []
    for key, label in modes:
        cells: List[Any] = [label]
        for ts in (ab, trades):
            rs = [_managed_r(day_of[id(t)], t, key) for t in ts]
            cells += [f"{_pct(sum(r > 0 for r in rs), len(rs))}%", rr(mean(rs))]
        rows.append(cells)
    out["manage"] = dict(head=["How the trade is managed", f"A and B setups ({len(ab)}): win rate",
                               "A and B: per trade, before costs", f"All triggers ({len(trades)}): win rate",
                               "All triggers: per trade, before costs"], n=len(trades), rows=rows)

    # -- 50 trades drawn at random, 10,000 times
    rng = random.Random(SEED)

    def fifty(label: str, rs: List[float]) -> List[Any]:
        totals, dds, streaks = [], [], []
        for _ in range(10000):
            run = [rs[rng.randrange(len(rs))] for _ in range(50)]
            eq = peak = dd = 0.0
            streak = worst = 0
            for r in run:
                eq += r
                peak = max(peak, eq)
                dd = max(dd, peak - eq)
                streak = streak + 1 if r <= 0 else 0
                worst = max(worst, streak)
            totals.append(eq)
            dds.append(dd)
            streaks.append(worst)
        totals.sort()
        dds.sort()
        streaks.sort()
        q = lambda xs, f: xs[int(f * (len(xs) - 1))]
        return [label, rr(q(totals, 0.05)), rr(q(totals, 0.5)), rr(q(totals, 0.95)),
                f"{_pct(sum(x < 0 for x in totals), len(totals))}%",
                f"{q(dds, 0.5):.1f}R", f"{q(dds, 0.95):.1f}R", q(streaks, 0.5), q(streaks, 0.95)]

    out["fifty"] = dict(head=["50 trades drawn from\u2026", "Unlucky (1 in 20)", "Typical", "Lucky (1 in 20)",
                              "Sets of 50 that lost", "Typical worst drawdown", "Bad worst drawdown (1 in 20)",
                              "Typical longest losing run", "Bad longest losing run (1 in 20)"], n=10000, rows=[
        fifty("A and B setups, before costs", [t["out"]["r"] for t in ab]),
        fifty("A and B setups, after costs", [t["out"]["r_net"] for t in ab]),
        fifty("All triggers, after costs", [t["out"]["r_net"] for t in trades])])
    return out


def summarise_trades(trades: List[Dict[str, Any]]) -> Dict[str, Any]:
    def block(ts: List[Dict[str, Any]]) -> Dict[str, Any]:
        if not ts:
            return dict(trades=0)
        wins = [t for t in ts if t["out"]["r"] > 0]
        return dict(
            trades=len(ts), win_pct=_pct(len(wins), len(ts)),
            avg_r=round(mean(t["out"]["r"] for t in ts), 2),
            avg_r_net=round(mean(t["out"]["r_net"] for t in ts), 2),
            avg_cost_r=round(mean(t["out"]["cost_r"] for t in ts), 2),
            target_pct=_pct(sum(t["out"]["how"] == "target" for t in ts), len(ts)),
            stop_pct=_pct(sum(t["out"]["how"] == "stop" for t in ts), len(ts)),
            median_risk_pct=round(median(t["risk_pct"] for t in ts), 2),
        )

    ts = [t for t in trades if t["qty"] >= 1]
    out = dict(all=block(ts))
    out["by_grade"] = {g: block([t for t in ts if t["grade"] == g]) for g in "ABC"}
    out["by_kind"] = {k: block([t for t in ts if t["kind"] == k])
                      for k in ("tc_retest", "cpr_break", "r1_break", "r1_reject")}
    ab = [t for t in ts if t["grade"] in "AB"]
    out["ab_tight_stop"] = block([t for t in ab if t["risk_pct"] < 0.4])
    out["ab_wider_stop"] = block([t for t in ab if t["risk_pct"] >= 0.4])
    out["ab_long"] = block([t for t in ab if t["dir"] > 0])
    out["ab_short"] = block([t for t in ab if t["dir"] < 0])
    return out


# ---------------------------------------------------------------------------
# Candlestick patterns
# ---------------------------------------------------------------------------
PATTERNS = ("hammer", "shooting_star", "bull_engulfing", "bear_engulfing")


def detect_patterns(d: Day) -> List[Dict[str, Any]]:
    found = []
    n = len(d.t)
    lv = d.lv
    levels = [lv.tc, lv.bc, lv.r1, lv.r2, lv.s1, lv.s2, d.prev_high, d.prev_low]
    for i in range(10, n - 13):
        o, h, l, c = d.o[i], d.h[i], d.l[i], d.c[i]
        rng = h - l
        avg = mean(d.h[j] - d.l[j] for j in range(i - 10, i))
        if rng <= 0 or avg <= 0 or rng < 0.8 * avg:
            continue
        body = abs(c - o)
        upper, lower = h - max(o, c), min(o, c) - l
        po, pc = d.o[i - 1], d.c[i - 1]
        falling = d.c[i - 4] > d.c[i - 1]
        rising = d.c[i - 4] < d.c[i - 1]
        name = None
        if falling and lower >= 2 * body and upper <= 0.25 * rng and body >= 0.05 * rng:
            name, direction = "hammer", 1
        elif rising and upper >= 2 * body and lower <= 0.25 * rng and body >= 0.05 * rng:
            name, direction = "shooting_star", -1
        elif falling and pc < po and c > o and o <= pc and c >= po and body > abs(pc - po):
            name, direction = "bull_engulfing", 1
        elif rising and pc > po and c < o and o >= pc and c <= po and body > abs(pc - po):
            name, direction = "bear_engulfing", -1
        if not name:
            continue
        tol = c * 0.0008
        if direction > 0:
            at = any(l <= x + tol and c > x for x in levels)
            stop, risk = l - TICK, c - (l - TICK)
        else:
            at = any(h >= x - tol and c < x for x in levels)
            stop, risk = h + TICK, (h + TICK) - c
        if risk <= 0:
            continue
        tgt = c + direction * risk
        res = "neither"
        for j in range(i + 1, i + 13):
            if (d.l[j] <= stop) if direction > 0 else (d.h[j] >= stop):
                res = "failed"
                break
            if (d.h[j] >= tgt) if direction > 0 else (d.l[j] <= tgt):
                res = "worked"
                break
        found.append(dict(i=i, name=name, dir=direction, at_level=at, res=res))
    return found


def pattern_stats(all_found: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    out = []
    for name in PATTERNS:
        for at in (True, False):
            g = [f for f in all_found if f["name"] == name and f["at_level"] == at]
            if not g:
                continue
            out.append(dict(pattern=name, at_level=at, count=len(g),
                            worked=_pct(sum(f["res"] == "worked" for f in g), len(g)),
                            failed=_pct(sum(f["res"] == "failed" for f in g), len(g)),
                            neither=_pct(sum(f["res"] == "neither" for f in g), len(g))))
    return out


# ---------------------------------------------------------------------------
# Showcase examples (picked BECAUSE they are clear — the lessons say so)
# ---------------------------------------------------------------------------
def pick_examples(days: List[Day], trades_by_day: Dict[str, Dict[str, Any]],
                  patterns_by_day: Dict[str, List[Dict[str, Any]]]) -> Dict[str, Dict[str, Any]]:
    used: set = set()
    ex: Dict[str, Dict[str, Any]] = {}

    def take(key: str, cands: List[Tuple[float, Day, Dict[str, Any]]]) -> None:
        for _, d, extra in sorted(cands, key=lambda x: -x[0]):
            if d.key not in used:
                used.add(d.key)
                ex[key] = dict(day=d.key, **extra)
                return

    calm = [d for d in days if abs(d.gap_pct) < 0.6]
    take("narrow_trend_up", [(d.trendiness * d.range_pct, d, {}) for d in calm
                             if d.wclass == "narrow" and d.close > d.open and d.trendiness > 0.7
                             and d.low >= d.lv.bc * 0.998])
    take("narrow_trend_down", [(d.trendiness * d.range_pct, d, {}) for d in calm
                               if d.wclass == "narrow" and d.close < d.open and d.trendiness > 0.7
                               and d.high <= d.lv.tc * 1.002])
    take("narrow_chop", [(-d.trendiness - d.range_pct / 4, d, {}) for d in calm
                         if d.wclass == "narrow" and d.trendiness < 0.15])
    take("wide_range", [(-d.trendiness, d, {}) for d in calm
                        if d.wclass == "wide" and d.trendiness < 0.2
                        and d.low >= d.lv.s1 and d.high <= d.lv.r1
                        and d.low <= d.lv.p <= d.high])
    take("wide_trend", [(d.trendiness * d.range_pct, d, {}) for d in calm
                        if d.wclass == "wide" and d.trendiness > 0.75])
    take("inside_cpr_chop", [(sum(1 for x in d.c[:36] if d.lv.bc <= x <= d.lv.tc), d, {})
                             for d in calm if d.wclass == "wide"])

    # Fake breakout: closes above R1, is back below within 4 candles, then drops.
    fb_up, fb_dn = [], []
    for d in days:
        lv = d.lv
        for i in range(4, len(d.t) - 12):
            if d.c[i] > lv.r1 and max(d.c[:i]) <= lv.r1 and d.t[i] <= "13:30":
                back = next((j for j in range(i + 1, i + 5) if d.c[j] < lv.r1), None)
                if back:
                    drop = (lv.r1 - min(d.l[back:])) / (lv.r1 - lv.tc + 1e-9)
                    fb_up.append((min(drop, 2.0) + (d.rv[i] is not None and d.rv[i] < 1.2), d,
                                  dict(marks=[i, back])))
                break
        for i in range(4, len(d.t) - 12):
            if d.c[i] < lv.s1 and min(d.c[:i]) >= lv.s1 and d.t[i] <= "13:30":
                back = next((j for j in range(i + 1, i + 5) if d.c[j] > lv.s1), None)
                if back:
                    rise = (max(d.h[back:]) - lv.s1) / (lv.bc - lv.s1 + 1e-9)
                    fb_dn.append((min(rise, 2.0) + (d.rv[i] is not None and d.rv[i] < 1.2), d,
                                  dict(marks=[i, back])))
                break
    take("fake_breakout_up", fb_up)
    take("fake_breakdown", fb_dn)

    take("gap_up_fade", [(-(d.close - d.open) / d.open * 100, d, {}) for d in days
                         if d.gap_pct >= 1.0 and d.close < d.open])
    take("gap_up_go", [((d.close - d.open) / d.open * 100, d, {}) for d in days
                       if d.gap_pct >= 1.0 and d.close > d.open and d.low >= d.prev_close])
    take("gap_down_go", [((d.open - d.close) / d.open * 100, d, {}) for d in days
                         if d.gap_pct <= -1.0 and d.close < d.open])

    # Stop hunt: long lower wick through S1 or BC, close back above, then recovery.
    hunts = []
    for d in days:
        for i in range(3, len(d.t) - 10):
            for name, level in (("S1", d.lv.s1), ("BC", d.lv.bc)):
                o, h, l, c = d.o[i], d.h[i], d.l[i], d.c[i]
                body = abs(c - o) or TICK
                wick = min(o, c) - l
                if (l < level * 0.9985 and c > level and wick >= 2 * body
                        and min(d.l[:i]) > level and min(d.l[i + 1:]) > l):
                    gain = (max(d.h[i + 1:]) - c) / c * 100
                    hunts.append((gain + wick / body / 10, d, dict(marks=[i], level=name)))
    take("stop_hunt", hunts)

    # Exhaustion: first close above R3, finishes back under R2.
    take("r3_exhaustion", [((max(d.h) - d.close) / d.close * 100, d,
                            dict(marks=[next(i for i, x in enumerate(d.c) if x > d.lv.r3)]))
                           for d in days if max(d.c) > d.lv.r3 and d.close < d.lv.r2
                           and d.open < d.lv.r2])

    # VWAP day: nearly every close on one side of VWAP.
    take("vwap_trend", [(d.trendiness, d, {}) for d in calm
                        if sum(c > v for c, v in zip(d.c[3:], d.vwap[3:])) >= 0.95 * (len(d.c) - 3)
                        and d.trendiness > 0.6])
    take("vwap_chop", [(-d.trendiness, d, {}) for d in calm
                       if 0.4 <= sum(c > v for c, v in zip(d.c[3:], d.vwap[3:])) / (len(d.c) - 3) <= 0.6
                       and d.trendiness < 0.15 and d.range_pct > 0.8])

    # Virgin CPR: yesterday's CPR was never touched yesterday; today tests it.
    virgins = []
    for d in days:
        p = d.lv_prev
        if min(d.pl) > p.tc and d.low <= p.tc * 1.001 and d.low >= p.bc * 0.997 and d.open > p.tc:
            i = min(range(len(d.l)), key=lambda k: d.l[k])
            virgins.append(((d.close - d.low) / d.low * 100, d, dict(marks=[i], side="support")))
        if max(d.ph) < p.bc and d.high >= p.bc * 0.999 and d.high <= p.tc * 1.003 and d.open < p.bc:
            i = max(range(len(d.h)), key=lambda k: d.h[k])
            virgins.append(((d.high - d.close) / d.high * 100, d, dict(marks=[i], side="resistance")))
    take("virgin_cpr", virgins)

    # Graded trades: one clean winner and one clean loser per setup.
    for kind in ("tc_retest", "r1_break", "cpr_break"):
        for res, sign in (("win", 1), ("loss", -1)):
            cands = []
            for d in days:
                tr = trades_by_day.get(d.key)
                if not tr or tr["kind"] != kind or tr["grade"] not in "AB":
                    continue
                how = tr["out"]["how"]
                if (res == "win" and how == "target") or (res == "loss" and how == "stop"):
                    cands.append((tr["rr"] if res == "win" else -tr["out"]["exit_i"], d,
                                  dict(trade=True)))
            take(f"{kind}_{res}", cands)
    take("r1_reject", [(tr["out"]["r"], d, dict(trade=True)) for d in days
                       for tr in [trades_by_day.get(d.key)]
                       if tr and tr["kind"] == "r1_reject"])

    # Patterns at a level, one that worked and one that failed.
    for name in PATTERNS:
        for res in ("worked", "failed"):
            cands = [(d.rv[f["i"]] or 0, d, dict(marks=[f["i"]]))
                     for d in days for f in patterns_by_day.get(d.key, [])
                     if f["name"] == name and f["res"] == res and f["at_level"]
                     and "10:00" <= d.t[f["i"]] <= "14:00"]
            take(f"{name}_{res}", cands)
        cands = [(d.rv[f["i"]] or 0, d, dict(marks=[f["i"]]))
                 for d in days for f in patterns_by_day.get(d.key, [])
                 if f["name"] == name and f["res"] == "failed" and not f["at_level"]
                 and "10:00" <= d.t[f["i"]] <= "14:00"]
        take(f"{name}_midair", cands)
    return ex


def pick_multi(by_sym: Dict[str, List[Day]]) -> Dict[str, List[Day]]:
    """Four consecutive days that show a CPR sequence cleanly."""
    best: Dict[str, Tuple[float, List[Day]]] = {}

    def offer(key: str, score: float, win: List[Day]) -> None:
        if key not in best or score > best[key][0]:
            best[key] = (score, win)

    for ds in by_sym.values():
        for k in range(len(ds) - 3):
            win = ds[k:k + 4]
            if any(win[j + 1].seq != win[j].seq + 1 for j in range(3)):
                continue
            rels = [d.rel for d in win[1:]]
            move = (win[-1].close - win[0].open) / win[0].open * 100
            if all(r == "ascending" for r in rels):
                offer("ascending", move, win)
            if all(r == "descending" for r in rels):
                offer("descending", -move, win)
            if rels[1] == "inside" and win[2].wclass != "wide":
                offer("inside", win[2].range_pct + win[3].range_pct, win)
            if rels[1] == "outside":
                offer("outside", -abs(win[2].close - win[2].open) / win[2].open * 100, win)
            if all(r in ("overlap_up", "overlap_down") for r in rels):
                offer("overlapping", -abs(move), win)
    return {k: v[1] for k, v in best.items()}


# ---------------------------------------------------------------------------
# Output
# ---------------------------------------------------------------------------
def _lv_out(lv: Levels) -> Dict[str, float]:
    return lv.as_dict()


def day_json(d: Day, day_id: str) -> Dict[str, Any]:
    return dict(
        id=day_id, sym=d.sym, date=d.date, prevDate=d.prev_date,
        c=[[t, o, h, l, c, v] for t, o, h, l, c, v in zip(d.t, d.o, d.h, d.l, d.c, d.v)],
        p=[[t, o, h, l, c, v] for t, o, h, l, c, v in zip(d.pt, d.po, d.ph, d.pl, d.pc, d.pv)],
        rv=d.rv, vwap=d.vwap, ema=d.ema,
        lv=_lv_out(d.lv), lvPrev=_lv_out(d.lv_prev), wk=_lv_out(d.wk), mo=_lv_out(d.mo),
        prev=dict(close=d.prev_close, high=d.prev_high, low=d.prev_low),
        meta=dict(width=d.wclass, relation=d.rel, gapPct=round(d.gap_pct, 2),
                  rangePct=round(d.range_pct, 2), trendiness=round(d.trendiness, 2),
                  camarilla=camarilla_inside(d.lv)),
    )


def _agg15(d: Day) -> List[List[Any]]:
    out = []
    for k in range(0, len(d.t), 3):
        s = slice(k, k + 3)
        out.append([d.t[k], d.o[k], max(d.h[s]), min(d.l[s]), d.c[s][-1], sum(d.v[s])])
    return out


def _finish_special(s: Dict[str, Any], d: Day) -> None:
    """Fill in a no-trade scenario: its zone and, for a chase past R3 / S3, what chasing would have done."""
    s["zone"] = zone(d.c[s["i"]], d.lv)
    if s["kind"] == "extended":
        # What chasing would have done: stop under the trigger candle, 2R target.
        i, direction = s["i"], s["dir"]
        b = _buf(d.c[i])
        stop = d.l[i] - b if direction > 0 else d.h[i] + b
        risk = (d.c[i] - stop) * direction
        if risk > 0:
            ev = dict(i=i, dir=direction, entry=d.c[i], stop=r2(stop),
                      target=r2(d.c[i] + direction * 2 * risk), risk=r2(risk),
                      qty=min(math.floor(RISK_RS / risk), math.floor(MAX_POSITION_RS / d.c[i])))
            s.update(entry=ev["entry"], stop=ev["stop"], target=ev["target"],
                     rr=2.0, out=simulate(d, ev))


def build(raw: Path, out: Path, symbols: List[str], *, scenarios: int = 72,
          replays: int = 48, practice_raw: Optional[Path] = None,
          practice_symbols: Optional[List[str]] = None,
          practice_tiers: Optional[List[Tuple[int, int]]] = None) -> Dict[str, Any]:
    rng = random.Random(SEED)
    by_sym = {s: load_days(raw, s) for s in symbols}
    by_sym = {s: ds for s, ds in by_sym.items() if ds}
    days = [d for ds in by_sym.values() for d in ds]

    trades: List[Dict[str, Any]] = []
    day_of: Dict[int, Day] = {}
    trades_by_day: Dict[str, Dict[str, Any]] = {}
    patterns_by_day: Dict[str, List[Dict[str, Any]]] = {}
    all_patterns: List[Dict[str, Any]] = []
    for d in days:
        pats = detect_patterns(d)
        patterns_by_day[d.key] = pats
        all_patterns.extend(pats)
        trig = find_trigger(d)
        if not trig:
            continue
        ev = evaluate(d, *trig)
        if not ev or ev["qty"] < 1:
            continue
        ev["out"] = simulate(d, ev)
        ev["day"] = d.key
        trades.append(ev)
        day_of[id(ev)] = d
        trades_by_day[d.key] = ev

    by_key = {d.key: d for d in days}
    ids: Dict[str, str] = {}

    def day_id(key: str) -> str:
        if key not in ids:
            ids[key] = f"d{len(ids) + 1:03d}"
        return ids[key]

    # --- practice scenarios: sampled by grade only, never by outcome --------
    want = {"A": scenarios // 3, "B": scenarios // 4, "C": scenarios // 4}
    picked: List[Dict[str, Any]] = []
    for g, n in want.items():
        # Round-robin across setup kinds so the bank is not all one setup;
        # within a kind the pick is random, so win/loss mix stays honest.
        pools: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
        for t in trades:
            if t["grade"] == g:
                pools[t["kind"]].append(t)
        for pool in pools.values():
            rng.shuffle(pool)
        got: List[Dict[str, Any]] = []
        while len(got) < n and any(pools.values()):
            for kind in sorted(pools):
                if pools[kind] and len(got) < n:
                    got.append(pools[kind].pop())
        picked.extend(got)
    # no-trade situations: price still inside the CPR at 10:00 / extended past R3-S3
    inside_pool, ext_pool = [], []
    for d in days:
        if d.key in trades_by_day:
            continue
        i10 = _idx_at_or_before(d.t, "10:00")
        if d.wclass != "narrow" and all(d.lv.bc <= x <= d.lv.tc for x in d.c[i10 - 2:i10 + 1]):
            inside_pool.append(dict(day=d.key, i=i10, kind="inside_cpr", dir=0, grade="C"))
        for i, x in enumerate(d.c):
            if FIRST_ENTRY <= d.t[i] <= "13:00" and (x > d.lv.r3 or x < d.lv.s3):
                ext_pool.append(dict(day=d.key, i=i, kind="extended",
                                     dir=1 if x > d.lv.r3 else -1, grade="C"))
                break
    rng.shuffle(inside_pool)
    rng.shuffle(ext_pool)
    rest = scenarios - len(picked)
    specials = inside_pool[: rest // 2] + ext_pool[: rest - rest // 2]
    for s in specials:
        _finish_special(s, by_key[s["day"]])
    picked.extend(specials)
    rng.shuffle(picked)

    def _scen_row(n: int, s: Dict[str, Any]) -> Dict[str, Any]:
        d = by_key[s["day"]]
        row = dict(id=f"s{n:03d}", day=day_id(d.key), i=s["i"], time=d.t[s["i"]],
                   kind=s["kind"], dir=s["dir"], grade=s["grade"],
                   zone=s.get("zone"), width=d.wclass, relation=d.rel,
                   weekly=side(d.c[s["i"]], d.wk), monthly=side(d.c[s["i"]], d.mo))
        for k in ("entry", "stop", "target", "rr", "risk", "risk_pct", "checks", "rvol", "qty", "out"):
            if k in s:
                row[k] = s[k]
        return row

    scen_out = [_scen_row(n, s) for n, s in enumerate(picked, 1)]

    # --- replay days: stratified by width class, random within ---------------
    scen_days = {s["day"] for s in picked}
    replay_out = []
    for cls in ("narrow", "medium", "wide"):
        pool = [d for d in days if d.wclass == cls and d.key not in scen_days]
        rng.shuffle(pool)
        seen_sym: Dict[str, int] = defaultdict(int)
        n = 0
        for d in pool:
            if n >= replays // 3:
                break
            if seen_sym[d.sym] >= 2:
                continue
            seen_sym[d.sym] += 1
            n += 1
            row = dict(id=day_id(d.key), width=cls, relation=d.rel, gapPct=round(d.gap_pct, 2))
            tr = trades_by_day.get(d.key)
            if tr:
                row["rule"] = {k: tr[k] for k in ("i", "kind", "dir", "entry", "stop", "target",
                                                   "rr", "grade", "risk_pct", "qty", "checks", "out")}
            replay_out.append(row)
    rng.shuffle(replay_out)

    # --- examples -------------------------------------------------------------
    examples = pick_examples(days, trades_by_day, patterns_by_day)
    ex_out = {}
    for key, e in examples.items():
        d = by_key[e.pop("day")]
        row = dict(day=day_id(d.key), **e)
        tr = trades_by_day.get(d.key)
        if e.get("trade") and tr:
            row["trade"] = {k: tr[k] for k in ("i", "kind", "dir", "entry", "stop", "target",
                                               "rr", "grade", "risk_pct", "qty", "checks", "out")}
        ex_out[key] = row

    # --- extra replay sessions ------------------------------------------------
    # A random draw gives about one A/B setup in eighteen sessions, too few to
    # build a paper record from. Add sessions chosen by GRADE only (never by
    # outcome), plus plain ones, so roughly four in ten hold an A or B setup.
    # A separate generator keeps every earlier pick unchanged.
    rng2 = random.Random(SEED + 1)
    used = scen_days | {k for k, v in ids.items() if any(r["id"] == v for r in replay_out)}

    def _replay_row(d: Day, graded: Optional[Dict[str, Dict[str, Any]]] = None) -> Dict[str, Any]:
        row = dict(id=day_id(d.key), width=d.wclass, relation=d.rel, gapPct=round(d.gap_pct, 2))
        tr = (trades_by_day if graded is None else graded).get(d.key)
        if tr:
            row["rule"] = {k: tr[k] for k in ("i", "kind", "dir", "entry", "stop", "target",
                                               "rr", "grade", "risk_pct", "qty", "checks", "out")}
        return row

    def _grade(d: Day) -> str:
        return (trades_by_day.get(d.key) or {}).get("grade", "none")

    good = [d for d in days if d.key not in used and _grade(d) in ("A", "B")]
    plain = [d for d in days if d.key not in used and _grade(d) not in ("A", "B")]
    rng2.shuffle(good)
    rng2.shuffle(plain)
    extra_good = good[:EXTRA_REPLAYS_GOOD]
    extra = extra_good + plain[:EXTRA_REPLAYS_PLAIN]
    replay_out.extend(_replay_row(d) for d in extra)
    rng2.shuffle(replay_out)

    # --- deep-dive parts: the index, break anatomy, market context -------------
    # Picked last, and never from a practice day, so every earlier id is unchanged.
    from plutus.learn import extra as X

    stock_dates = {d.date for d in days}
    idx = {d.date: d for d in load_days(raw, X.INDEX_NAME) if d.date in stock_dates}
    for d in idx.values():
        by_key[d.key] = d
    taken = set(ids)
    more = X.pick_extra(days, idx, taken)
    more.update(X.pick_index_examples(days, idx, taken | {e["day"] for e in more.values()}))
    for key, e in more.items():
        ex_out[key] = dict(e, day=day_id(e["day"]))

    # --- Parts 14 to 17: mistake clinic, room, execution, tax figures -----------
    # Again picked after everything above, so no earlier day id moves.
    from plutus.learn import extra2 as X2

    adr, exdiv = X2.daily_facts(raw, list(by_sym))
    for key, e in X2.pick_clinic(days, trades, day_of, adr, set(ids)).items():
        ex_out[key] = dict(e, day=day_id(e["day"]))

    # --- Part 18 (higher timeframes) and Lesson 7.5 (managed trades) -----------
    from plutus.learn import extra3 as X3

    dctx, dframes = X3.daily_context(raw, list(by_sym))
    hx, daily_out = X3.pick_htf(days, trades, day_of, dctx, dframes, set(ids))
    for key, e in hx.items():
        ex_out[key] = dict(e, day=day_id(e["day"]))
    for key, e in X3.pick_managed(trades, day_of, set(ids)).items():
        ex_out[key] = dict(e, day=day_id(e["day"]))
    from plutus.learn import extra4 as X4
    atr_tables, atr_ev = X4.study_atr(days, trades, day_of, dctx, dframes, adr)
    ax, atr_daily = X4.pick_atr(days, trades, day_of, dctx, dframes, atr_ev, set(ids))
    for key, e in ax.items():
        ex_out[key] = dict(e, day=day_id(e["day"]))
    daily_out.update(atr_daily)

    # --- the practice pool: more scenarios and replay sessions ------------------
    # From the other F&O stocks, and picked after everything above, so every
    # earlier scenario id and day id is unchanged. None of these days reaches a
    # study table or an example (plutus/learn/practice.py).
    practice_info = None
    if practice_raw is not None and practice_symbols:
        from plutus.learn import practice as P

        p_by_sym, p_dropped = P.load(practice_raw, practice_symbols, skip=list(by_sym))
        p_days = [d for ds in p_by_sym.values() for d in ds]
        p_trades, p_graded = P.scan(p_days)
        for d in p_days:
            by_key[d.key] = d
        # One round per tier: (scenarios in all, replay sessions in all) once that
        # round is done. Each round has its own generator and leaves out every
        # stock-day an earlier round used, so adding a tier only ever appends.
        p_used: set = set()
        n_scen = n_replay = 0
        for k, (want_scen, want_replay) in enumerate(practice_tiers or [(200, 200)]):
            rng3 = random.Random(SEED + 2 + k)
            p_scen = P.pick_scenarios(p_days, p_trades, p_graded, rng3, want_scen - len(scen_out), p_used)
            for s in p_scen:
                if "zone" not in s and s["kind"] in ("inside_cpr", "extended"):
                    _finish_special(s, by_key[s["day"]])
            first_n = len(scen_out) + 1
            scen_out.extend(_scen_row(first_n + m, s) for m, s in enumerate(p_scen))
            p_used |= {s["day"] for s in p_scen}
            p_replays = P.pick_replays(p_days, p_graded, p_used, rng3, want_replay - len(replay_out))
            replay_out.extend(_replay_row(d, p_graded) for d in p_replays)
            n_scen += len(p_scen)
            n_replay += len(p_replays)
        practice_info = P.summary(p_by_sym, p_trades, p_dropped, n_scen, n_replay)

    multi = pick_multi(by_sym)
    (out / "days").mkdir(parents=True, exist_ok=True)
    (out / "multi").mkdir(parents=True, exist_ok=True)
    (out / "daily").mkdir(parents=True, exist_ok=True)
    for f in (out / "daily").glob("*.json"):
        f.unlink()
    for key, payload in daily_out.items():
        (out / "daily" / f"{key}.json").write_text(json.dumps(payload, separators=(",", ":")))
    for f in list((out / "days").glob("*.json")) + list((out / "multi").glob("*.json")):
        f.unlink()
    for key, win in multi.items():
        payload = dict(key=key, sym=win[0].sym, days=[
            dict(date=d.date, lv=_lv_out(d.lv), relation=d.rel, width=d.wclass, c=_agg15(d))
            for d in win])
        (out / "multi" / f"{key}.json").write_text(json.dumps(payload, separators=(",", ":")))
    for key, did in ids.items():
        (out / "days" / f"{did}.json").write_text(
            json.dumps(day_json(by_key[key], did), separators=(",", ":")))

    dates = sorted({d.date for d in days})
    index = dict(
        generated=dates[-1],
        source=dict(provider="Yahoo Finance via yfinance", stocks=len(by_sym),
                    first=dates[0], last=dates[-1], stock_days=len(days),
                    risk_rs=RISK_RS, min_rr=MIN_RR),
        scenarios=scen_out, replays=replay_out, examples=ex_out, multi=sorted(multi), daily=sorted(daily_out),
        study=study_width(days), tables={**study_claims(days), **study_confirm(days, trades),
                    **study_traps(days, trades, day_of), **study_risk(trades, day_of),
                    **X.study_breaks(days, idx), **X.study_context(days, trades, day_of, idx),
                    **X2.study_room(days, trades, day_of, adr), **X2.study_mistakes(days, trades, day_of),
                    **X2.study_execution(days, trades, day_of, exdiv), **X2.tax_example(trades),
                    **X3.study_htf(days, trades, day_of, dctx), **X3.study_manage(trades, day_of),
                    **atr_tables, **X4.study_range(days, trades, day_of)},
        backtest=summarise_trades(trades),
        patterns=pattern_stats(all_patterns),
    )
    if practice_info:
        index["practice"] = practice_info
    (out / "index.json").write_text(json.dumps(index, separators=(",", ":")))
    return index
