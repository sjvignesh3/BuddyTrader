"""
Learn portal — the studies behind the three deep-dive parts.

    study_breaks    Part 12: what separated the R1 / S1 breaks that held from
                    the ones that failed, and what each way of entering paid.
    study_context   Part 13: the index, sector peers, relative strength, day
                    types, the first hour and the day of the week.
    pick_extra      Real example days for both parts.

Everything is counted the same way as plutus.learn.build: a "break" is the
first 5-minute close beyond R1 or S1 after 09:30, the stop sits a buffer beyond
the break candle's far end (or the level, whichever is further), and a trade is
closed at its stop, its target or 15:10. The index is the Nifty 50, read from
the same candle cache as the stocks (NIFTY_5m.csv / NIFTY_1d.csv).
"""
from __future__ import annotations

import datetime as _dt
import math
from collections import defaultdict
from statistics import mean, median
from typing import Any, Dict, List, Optional, Tuple

from plutus.learn.build import (
    FIRST_ENTRY, LAST_ENTRY, MAX_POSITION_RS, RISK_RS, Day, _buf, _idx_at_or_before, _pct,
    r2, simulate,
)
from plutus.learn.cpr import side

INDEX_NAME = "NIFTY"
INDEX_TICKER = "^NSEI"

# Same-sector groups inside the 50 course stocks (used as a stand-in for a
# sector index, which has no free 5-minute history).
SECTORS: Dict[str, str] = {
    "Banks": "HDFCBANK ICICIBANK SBIN AXISBANK KOTAKBANK INDUSINDBK",
    "IT": "INFY TCS WIPRO HCLTECH TECHM",
    "Autos": "MARUTI M&M EICHERMOT BAJAJ-AUTO HEROMOTOCO TVSMOTOR",
    "Metals": "TATASTEEL JSWSTEEL HINDALCO VEDL",
    "Pharma": "SUNPHARMA CIPLA DRREDDY",
    "Power and energy": "NTPC POWERGRID TATAPOWER ONGC BPCL COALINDIA",
}
SECTOR_OF = {s: k for k, v in SECTORS.items() for s in v.split()}

pc = lambda a, b: f"{_pct(a, b)}%" if b else "\u2013"
rr = lambda x: f"{x:+.2f}R".replace("-", "\u2212")
signed = lambda x, nd=2: f"{x:+.{nd}f}%".replace("-", "\u2212")
at = _idx_at_or_before


def _is_trend(d: Day, med_range: float) -> bool:
    return d.trendiness >= 0.6 and d.range_pct >= med_range


def _sim(d: Day, i: int, sign: int, stop: float, target: float) -> Optional[Dict[str, Any]]:
    c = d.c[i]
    risk = (c - stop) * sign
    if risk <= 0:
        return None
    qty = min(math.floor(RISK_RS / risk), math.floor(MAX_POSITION_RS / c))
    if qty < 1:
        return None
    return simulate(d, dict(i=i, dir=sign, entry=c, stop=r2(stop), target=r2(target), qty=qty))


# ---------------------------------------------------------------------------
# Break events
# ---------------------------------------------------------------------------
def first_breaks(days: List[Day], idx: Dict[str, Day]) -> List[Dict[str, Any]]:
    """Every first 5-minute close beyond R1 or S1 after 09:30, with what could
    be known at that candle and what happened afterwards."""
    out: List[Dict[str, Any]] = []
    for d in days:
        first = at(d.t, FIRST_ENTRY)
        last_ok = at(d.t, LAST_ENTRY)
        rng = [h - l for h, l in zip(d.h, d.l)]
        n = len(d.c)
        nd = idx.get(d.date)
        for sign in (1, -1):
            lvl, tgt = (d.lv.r1, d.lv.r2) if sign > 0 else (d.lv.s1, d.lv.s2)
            edge = d.lv.tc if sign > 0 else d.lv.bc
            tol = lvl * 0.0005
            for i in range(max(first, 1), n - 6):
                if not ((d.c[i] - lvl) * sign > 0 and (d.c[i - 1] - lvl) * sign <= 0):
                    continue
                if any((d.c[j] - lvl) * sign > 0 for j in range(0, i - 1)):
                    break                    # not the first close beyond it today
                c = d.c[i]
                base = min(d.l[i], lvl) if sign > 0 else max(d.h[i], lvl)
                stop = base - _buf(c) * sign
                risk = (c - stop) * sign
                race = 0                     # +1 reached 1R first, -1 stop first, 0 neither
                for j in range(i + 1, n):
                    if (d.l[j] <= stop) if sign > 0 else (d.h[j] >= stop):
                        race = -1
                        break
                    if (d.h[j] >= c + risk) if sign > 0 else (d.l[j] <= c - risk):
                        race = 1
                        break
                back30 = next((j for j in range(i + 1, i + 7) if (d.c[j] - lvl) * sign <= 0), None)
                avg_rng = mean(rng[max(0, i - 10):i]) if i >= 3 else None
                e: Dict[str, Any] = dict(
                    d=d, i=i, sign=sign, lvl=lvl, tgt=tgt, stop=stop, race=race, back30=back30,
                    held=(d.close - lvl) * sign > 0,
                    beyond=(c - lvl) * sign / lvl * 100,
                    size=(rng[i] / avg_rng) if avg_rng else None,
                    rv=d.rv[i], time=d.t[i], gap=d.gap_pct * sign,
                    wk=side(c, d.wk) * sign, can_enter=i <= last_ok,
                )
                if nd is not None:
                    k = at(nd.t, d.t[i])
                    e["nifty"] = (nd.c[k] - nd.open) * sign > 0
                # What happened first in the next 60 minutes.
                kind, j_rt = "ran", None
                for j in range(i + 1, min(i + 13, n)):
                    if (d.c[j] - lvl) * sign <= 0:
                        kind = "failed"
                        break
                    if (d.l[j] <= lvl + tol) if sign > 0 else (d.h[j] >= lvl - tol):
                        kind, j_rt = "retest", j
                        break
                e.update(next=kind, j_rt=j_rt)
                # After a failure (closed back within 30 minutes).
                if back30 is not None:
                    rest = min(d.l[back30:]) if sign > 0 else max(d.h[back30:])
                    k_stop = next((k for k in range(i + 1, min(i + 13, n))
                                   if ((d.l[k] <= stop) if sign > 0 else (d.h[k] >= stop))), None)
                    again = next((k for k in range(back30 + 1, n - 1) if (d.c[k] - lvl) * sign > 0), None)
                    e.update(reached_edge=(rest - edge) * sign <= 0,
                             reached_pivot=(rest - d.lv.p) * sign <= 0,
                             k_stop=k_stop, again=again)
                out.append(e)
                break
    return out


def _wick_rejections(days: List[Day]) -> List[Tuple[bool, bool]]:
    """First candle of the day to trade beyond R1 / S1 that closed back inside:
    (closed beyond within 30 minutes, day closed beyond)."""
    res = []
    for d in days:
        first = at(d.t, FIRST_ENTRY)
        for sign in (1, -1):
            lvl = d.lv.r1 if sign > 0 else d.lv.s1
            ext = d.h if sign > 0 else d.l
            for i in range(max(first, 1), len(d.c) - 7):
                if (ext[i] - lvl) * sign > 0:
                    if any((ext[j] - lvl) * sign > 0 for j in range(0, i)):
                        break
                    if (d.c[i] - lvl) * sign <= 0:
                        res.append((any((d.c[j] - lvl) * sign > 0 for j in range(i + 1, i + 7)),
                                    (d.close - lvl) * sign > 0))
                    break
    return res


def study_breaks(days: List[Day], idx: Dict[str, Day]) -> Dict[str, Dict[str, Any]]:
    ev = first_breaks(days, idx)
    out: Dict[str, Dict[str, Any]] = {}
    cols = ["Times seen", "Closed back within 30 minutes", "Still beyond at the day's close",
            "Reached +1R before the stop"]

    def row(label: str, xs: List[Dict[str, Any]]) -> List[Any]:
        n = len(xs)
        return [label, n, pc(sum(e["back30"] is not None for e in xs), n),
                pc(sum(e["held"] for e in xs), n), pc(sum(e["race"] > 0 for e in xs), n)]

    def bucket(key: str, bands) -> List[List[Any]]:
        return [row(label, [e for e in ev if e.get(key) is not None and a <= e[key] < b])
                for label, a, b in bands]

    out["brk_depth"] = dict(head=["How far the break candle closed beyond the level"] + cols, n=len(ev),
                            rows=[row("Every first break of R1 or S1", ev)] + bucket("beyond", (
        ("Less than 0.05% of price", -1, 0.05), ("0.05% to 0.15%", 0.05, 0.15),
        ("0.15% to 0.30%", 0.15, 0.30), ("0.30% or more", 0.30, 99))))
    out["brk_size"] = dict(head=["Break candle's range vs the 10 candles before it"] + cols, n=len(ev),
                           rows=bucket("size", (
        ("Smaller than their average", 0, 1), ("1 to 2 times their average", 1, 2),
        ("2 to 3 times", 2, 3), ("3 times or more", 3, 999))))
    out["brk_volume"] = dict(head=["Break candle's volume vs normal for that time of day"] + cols, n=len(ev),
                             rows=bucket("rv", (
        ("Below normal (under 1\u00d7)", 0, 1), ("1\u00d7 to 1.5\u00d7", 1, 1.5),
        ("1.5\u00d7 to 2.5\u00d7", 1.5, 2.5), ("2.5\u00d7 or more", 2.5, 9999))))

    tm = lambda a, b: [e for e in ev if a <= e["time"] < b]
    out["brk_backdrop"] = dict(head=["What was around the break"] + cols, n=len(ev), rows=[
        row("Nifty on the break's side of its own open", [e for e in ev if e.get("nifty") is True]),
        row("Nifty on the other side of its open", [e for e in ev if e.get("nifty") is False]),
        row("Price on the break's side of the weekly CPR", [e for e in ev if e["wk"] > 0]),
        row("Price inside the weekly CPR", [e for e in ev if e["wk"] == 0]),
        row("Price on the wrong side of the weekly CPR", [e for e in ev if e["wk"] < 0]),
        row("Break between 09:30 and 10:00", tm("09:30", "10:00")),
        row("Between 10:00 and 11:00", tm("10:00", "11:00")),
        row("Between 11:00 and 12:30", tm("11:00", "12:30")),
        row("Between 12:30 and 14:30", tm("12:30", "14:31")),
    ])

    # -- the next 60 minutes, and what each way of entering paid
    can = [e for e in ev if e["can_enter"]]
    out["brk_next"] = dict(head=["What happened first in the next 60 minutes", "Breaks", "Share"], n=len(can), rows=[
        [label, sum(e["next"] == k for e in can), pc(sum(e["next"] == k for e in can), len(can))]
        for label, k in (("Price came back to touch the level and did not close through it (a retest)", "retest"),
                         ("Price closed back through the level (the break failed)", "failed"),
                         ("Price never came back to the level (the break ran)", "ran"))])

    def trade_row(label: str, outs: List[Optional[Dict[str, Any]]]) -> List[Any]:
        ts = [o for o in outs if o]
        if not ts:
            return [label, 0, "\u2013", "\u2013", "\u2013", "\u2013", "\u2013"]
        return [label, len(ts), pc(sum(o["r"] > 0 for o in ts), len(ts)),
                pc(sum(o["how"] == "stop" for o in ts), len(ts)), rr(mean(o["r"] for o in ts)),
                f"{mean(o['cost_r'] for o in ts):.2f}R", rr(mean(o["r_net"] for o in ts))]

    on_close, rt_tight, rt_keep, rt_green, second, ran = [], [], [], [], [], []
    for e in can:
        d, i, s, lvl, tgt = e["d"], e["i"], e["sign"], e["lvl"], e["tgt"]
        last_ok = at(d.t, LAST_ENTRY)
        o = _sim(d, i, s, e["stop"], tgt)
        on_close.append(o)
        if e["next"] == "ran":
            ran.append(o)
        j = e["j_rt"]
        if j is not None and j <= last_ok:
            tight = (min(d.l[j], lvl) if s > 0 else max(d.h[j], lvl)) - _buf(d.c[j]) * s
            rt_tight.append(_sim(d, j, s, tight, tgt))
            rt_keep.append(_sim(d, j, s, e["stop"] if (d.c[j] - e["stop"]) * s > 0 else tight, tgt))
            if (d.c[j] - d.o[j]) * s > 0:
                rt_green.append(_sim(d, j, s, tight, tgt))
        k = e.get("again")
        if e["next"] == "failed" and k is None:
            # failed after the 30-minute window: look for the second close beyond
            jf = next((j for j in range(i + 1, min(i + 13, len(d.c))) if (d.c[j] - lvl) * s <= 0), None)
            k = next((k for k in range(jf + 1, len(d.c) - 1) if (d.c[k] - lvl) * s > 0), None) if jf else None
        if e["next"] == "failed" and k is not None and k <= last_ok:
            st = (min(d.l[k], lvl) if s > 0 else max(d.h[k], lvl)) - _buf(d.c[k]) * s
            second.append(_sim(d, k, s, st, tgt))
    out["brk_entry"] = dict(head=["Way of entering an R1 or S1 break (target R2 or S2)", "Trades", "Win rate",
                                  "Hit the stop", "Per trade, before costs", "Costs", "Per trade, after costs"],
                            n=len(can), rows=[
        trade_row("Enter on the break candle's close", on_close),
        trade_row("Wait for the retest; stop under the retest candle", rt_tight),
        trade_row("\u2026 only if the retest candle closed in the break's direction", rt_green),
        trade_row("Wait for the retest; stop stays under the break candle", rt_keep),
        trade_row("Enter the second break, after the first one failed", second),
        trade_row("Hindsight only: breaks that never came back", ran),
    ])

    # -- after a failure
    failed = [e for e in ev if e["back30"] is not None]
    nf = len(failed)
    out["brk_after"] = dict(head=["After a break failed (closed back within 30 minutes)", "Share of failed breaks"],
                            n=nf, rows=[
        ["Price traded through the stop under the break candle within the hour",
         pc(sum(e["k_stop"] is not None for e in failed), nf)],
        ["Price closed beyond the level again later the same day", pc(sum(e["again"] is not None for e in failed), nf)],
        ["The day still closed beyond the level", pc(sum(e["held"] for e in failed), nf)],
        ["Price went on to reach the near edge of the CPR", pc(sum(e["reached_edge"] for e in failed), nf)],
        ["Price went on to reach the pivot", pc(sum(e["reached_pivot"] for e in failed), nf)],
    ])

    # -- do the stops under a failed break add fuel?
    run_rv, run_size, later = [], [], []
    for e in failed:
        k = e["k_stop"]
        if k is None:
            continue
        d, s = e["d"], e["sign"]
        if d.rv[k] is not None:
            run_rv.append(d.rv[k])
        if k >= 3:
            avg = mean(h - l for h, l in zip(d.h[max(0, k - 10):k], d.l[max(0, k - 10):k]))
            if avg > 0:
                run_size.append((d.h[k] - d.l[k]) / avg)
        if k + 6 < len(d.c):
            later.append((d.c[k + 6] - e["stop"]) * -s > 0)
    all_rv = [x for d in days for x in d.rv[3:] if x is not None]
    out["brk_fuel"] = dict(head=["Candle", "Candles", "Median volume vs normal for that time",
                                 "Share with 1.5\u00d7 normal volume or more"], n=len(run_rv),
                           later_pct=_pct(sum(later), len(later)), later_n=len(later),
                           size_median=round(median(run_size), 2), rows=[
        ["The candle that first traded through the stop under a failed break", len(run_rv),
         f"{median(run_rv):.2f}\u00d7", pc(sum(x >= 1.5 for x in run_rv), len(run_rv))],
        ["Every candle in the sample (after 09:30)", len(all_rv),
         f"{median(all_rv):.2f}\u00d7", pc(sum(x >= 1.5 for x in all_rv), len(all_rv))],
    ])

    wr = _wick_rejections(days)
    out["brk_wick"] = dict(head=["After the first touch of R1 or S1 that closed back inside (a rejection wick)",
                                 "Share"], n=len(wr), rows=[
        ["Price closed beyond the level within the next 30 minutes", pc(sum(a for a, _ in wr), len(wr))],
        ["The day closed beyond the level", pc(sum(b for _, b in wr), len(wr))],
    ])
    return out


# ---------------------------------------------------------------------------
# Market context
# ---------------------------------------------------------------------------
def study_context(days: List[Day], trades: List[Dict[str, Any]], day_of: Dict[int, Day],
                  idx: Dict[str, Day]) -> Dict[str, Dict[str, Any]]:
    out: Dict[str, Dict[str, Any]] = {}
    by_sym: Dict[str, List[Day]] = defaultdict(list)
    for d in days:
        by_sym[d.sym].append(d)
    med = {s: median(x.range_pct for x in ds) for s, ds in by_sym.items()}
    nmed = median(nd.range_pct for nd in idx.values())
    both = [d for d in days if d.date in idx]
    head_t = ["Trades", "Win rate", "Per trade, before costs", "Per trade, after costs"]

    def trow(label: str, ts: List[Dict[str, Any]]) -> List[Any]:
        if not ts:
            return [label, 0, "\u2013", "\u2013", "\u2013"]
        return [label, len(ts), pc(sum(t["out"]["r"] > 0 for t in ts), len(ts)),
                rr(mean(t["out"]["r"] for t in ts)), rr(mean(t["out"]["r_net"] for t in ts))]

    # -- how closely do stocks follow the index?
    rows = []
    for label, a, b in (("Less than 0.25%", 0, 0.25), ("0.25% to 0.5%", 0.25, 0.5),
                        ("0.5% to 1%", 0.5, 1.0), ("1% or more", 1.0, 99)):
        g = [(d, idx[d.date]) for d in both
             if a <= abs(idx[d.date].close - idx[d.date].open) / idx[d.date].open * 100 < b]
        if not g:
            continue
        same = sum((d.close - d.open) * (nd.close - nd.open) > 0 for d, nd in g)
        mv = mean((d.close - d.open) / d.open * 100 * (1 if nd.close > nd.open else -1) for d, nd in g)
        rows.append([label, len({d.date for d, _ in g}), len(g), pc(same, len(g)), signed(mv)])
    all_same = sum((d.close - d.open) * (idx[d.date].close - idx[d.date].open) > 0 for d in both)
    out["idx_follow"] = dict(head=["Nifty's move that day, open to close", "Days", "Stock-days",
                                   "Stocks that closed the same way as Nifty",
                                   "Average stock move in Nifty's direction"],
                             n=len(both), same_pct=_pct(all_same, len(both)), rows=rows)

    # -- trades with and against the index
    def nctx(t: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        d = day_of[id(t)]
        nd = idx.get(d.date)
        if nd is None:
            return None
        k = at(nd.t, d.t[t["i"]])
        return dict(with_=(nd.c[k] - nd.open) * t["dir"] > 0,
                    moved=abs(nd.c[k] - nd.open) / nd.open * 100,
                    cpr=side(nd.c[k], nd.lv) * t["dir"])

    ctx = {id(t): nctx(t) for t in trades}
    tt = [t for t in trades if ctx[id(t)]]
    w = lambda t: ctx[id(t)]["with_"]
    big = lambda t: ctx[id(t)]["moved"] >= 0.3
    ab = lambda t: t["grade"] in "AB"
    out["idx_trades"] = dict(head=["Nifty at the entry candle"] + head_t, n=len(tt), rows=[
        trow("With Nifty: Nifty on the trade's side of its own open", [t for t in tt if w(t)]),
        trow("Against Nifty", [t for t in tt if not w(t)]),
        trow("With Nifty, and Nifty already 0.3% or more from its open", [t for t in tt if w(t) and big(t)]),
        trow("Against Nifty, and Nifty already 0.3% or more from its open", [t for t in tt if not w(t) and big(t)]),
        trow("R1 or S1 breakout \u2014 with Nifty", [t for t in tt if t["kind"] == "r1_break" and w(t)]),
        trow("R1 or S1 breakout \u2014 against Nifty", [t for t in tt if t["kind"] == "r1_break" and not w(t)]),
        trow("Grade A and B \u2014 with Nifty", [t for t in tt if ab(t) and w(t)]),
        trow("Grade A and B \u2014 against Nifty", [t for t in tt if ab(t) and not w(t)]),
    ])
    out["idx_cpr"] = dict(head=["Nifty against its own daily CPR at the entry candle"] + head_t, n=len(tt), rows=[
        trow("Nifty on the trade's side of its CPR", [t for t in tt if ctx[id(t)]["cpr"] > 0]),
        trow("Nifty inside its CPR", [t for t in tt if ctx[id(t)]["cpr"] == 0]),
        trow("Nifty on the other side of its CPR", [t for t in tt if ctx[id(t)]["cpr"] < 0]),
    ])

    # -- the 10:00 bias, with and without the index agreeing
    grp: Dict[str, List[Tuple[float, bool]]] = defaultdict(list)
    for d in both:
        nd = idx[d.date]
        i, k = at(d.t, "10:00"), at(nd.t, "10:00")
        s, n_side = side(d.c[i], d.lv), side(nd.c[k], nd.lv)
        if s == 0:
            continue
        key = "same" if n_side == s else "inside" if n_side == 0 else "opposite"
        grp[key].append(((d.close - d.c[i]) * s / d.c[i] * 100, side(d.close, d.lv) == s))
    out["idx_bias"] = dict(head=["At 10:00", "Stock-days", "Stock moved further that way by the close",
                                 "Average further move that way", "Closed on the same side of its CPR"],
                           n=sum(len(g) for g in grp.values()), rows=[
        [label, len(grp[k]), pc(sum(m > 0 for m, _ in grp[k]), len(grp[k])),
         signed(mean(m for m, _ in grp[k])), pc(sum(c for _, c in grp[k]), len(grp[k]))]
        for label, k in (("Stock and Nifty on the same side of their own CPRs", "same"),
                         ("Nifty inside its CPR", "inside"),
                         ("Stock on one side, Nifty on the other", "opposite")) if grp[k]])

    # -- relative strength at 10:00: does it last?
    rs = []
    for d in both:
        nd = idx[d.date]
        i, k = at(d.t, "10:00"), at(nd.t, "10:00")
        s_mv = (d.c[i] - d.prev_close) / d.prev_close * 100
        n_mv = (nd.c[k] - nd.prev_close) / nd.prev_close * 100
        rest = (d.close - d.c[i]) / d.c[i] * 100
        n_rest = (nd.close - nd.c[k]) / nd.c[k] * 100
        rs.append((s_mv - n_mv, rest, rest - n_rest))
    rs.sort()
    q = len(rs) // 5
    rows = []
    for label, g in (("Weakest fifth", rs[:q]), ("Second fifth", rs[q:2 * q]), ("Middle fifth", rs[2 * q:3 * q]),
                     ("Fourth fifth", rs[3 * q:4 * q]), ("Strongest fifth", rs[4 * q:])):
        rows.append([f"{label} ({signed(g[0][0])} to {signed(g[-1][0])} against Nifty)", len(g),
                     pc(sum(x[1] > 0 for x in g), len(g)), signed(mean(x[1] for x in g)),
                     pc(sum(x[2] > 0 for x in g), len(g))])
    out["rs"] = dict(head=["Stock against Nifty at 10:00 (both measured from yesterday's close)", "Stock-days",
                           "Rose from 10:00 to the close", "Average move, 10:00 to close",
                           "Beat Nifty over those hours"], n=len(rs), rows=rows)

    def rs_ok(t: Dict[str, Any]) -> Optional[bool]:
        d = day_of[id(t)]
        nd = idx.get(d.date)
        if nd is None:
            return None
        k = at(nd.t, d.t[t["i"]])
        gap = ((t["entry"] - d.prev_close) / d.prev_close - (nd.c[k] - nd.prev_close) / nd.prev_close) * 100
        return gap * t["dir"] > 0
    out["rs_trades"] = dict(head=["Stock against Nifty at the entry candle"] + head_t, n=len(tt), rows=[
        trow("Long in a stock ahead of Nifty, or short in one behind it", [t for t in tt if rs_ok(t)]),
        trow("Long in a stock behind Nifty, or short in one ahead of it", [t for t in tt if rs_ok(t) is False]),
    ])

    # -- same-sector stocks
    day_by = {(d.sym, d.date): d for d in days}
    with_, mixed, against = [], [], []
    for t in trades:
        d = day_of[id(t)]
        sec = SECTOR_OF.get(d.sym)
        if not sec:
            continue
        peers = [day_by.get((p, d.date)) for p in SECTORS[sec].split() if p != d.sym]
        peers = [p for p in peers if p]
        if len(peers) < 2:
            continue
        hhmm = d.t[t["i"]]
        share = sum((p.c[at(p.t, hhmm)] - p.open) * t["dir"] > 0 for p in peers) / len(peers)
        (with_ if share >= 0.67 else against if share <= 0.33 else mixed).append(t)
    out["sector"] = dict(head=["Same-sector stocks at the entry candle (each against its own open)"] + head_t,
                         n=len(with_) + len(mixed) + len(against), rows=[
        trow("Two-thirds or more moving the trade's way", with_),
        trow("Mixed", mixed),
        trow("Two-thirds or more moving against the trade", against)])

    # -- kinds of day
    kinds: Dict[str, int] = defaultdict(int)
    for d in days:
        m = med[d.sym]
        k = at(d.t, "11:00")
        early = (d.c[k] - d.open) / d.open * 100
        full = (d.close - d.open) / d.open * 100
        if _is_trend(d, m):
            kinds["trend"] += 1
        elif abs(early) >= 0.4 * m and early * full < 0:
            kinds["reversal"] += 1
        elif d.range_pct < 0.8 * m:
            kinds["quiet"] += 1
        else:
            kinds["two"] += 1
    out["daytype"] = dict(head=["Kind of day (judged after the close)", "Stock-days", "Share"], n=len(days), rows=[
        [label, kinds[k], pc(kinds[k], len(days))] for label, k in (
            ("Trend day: closed far from the open, range at least the stock's usual", "trend"),
            ("Two-sided day: a normal or large range that ended near the open", "two"),
            ("Quiet day: range under 80% of the stock's usual", "quiet"),
            ("Reversal day: a clear move by 11:00, then a close on the other side of the open", "reversal"))])

    rows = []
    for label, want in (("Nifty had a trend day", True), ("Every other day", False)):
        g = [d for d in both if _is_trend(idx[d.date], nmed) == want]
        if not g:
            continue
        rows.append([label, len({d.date for d in g}), pc(sum(_is_trend(d, med[d.sym]) for d in g), len(g)),
                     pc(sum((d.close - d.open) * (idx[d.date].close - idx[d.date].open) > 0 for d in g), len(g)),
                     f"{mean(d.range_pct / med[d.sym] for d in g):.2f}\u00d7"])
    out["idx_daytype"] = dict(head=["The index that day", "Days", "Stocks that had a trend day",
                                    "Stocks that closed the same way as Nifty", "Stock range vs its usual"],
                              n=len(both), rows=rows)

    rows = []
    fh = []
    for nd in idx.values():
        k = at(nd.t, "10:10")
        mv = (nd.c[k] - nd.open) / nd.open * 100
        rest = (nd.close - nd.c[k]) / nd.c[k] * 100 * (1 if mv > 0 else -1)
        fh.append((abs(mv), rest, _is_trend(nd, nmed)))
    for label, a, b in (("Moved less than 0.2%", 0, 0.2), ("Moved 0.2% to 0.4%", 0.2, 0.4),
                        ("Moved 0.4% or more", 0.4, 99)):
        g = [x for x in fh if a <= x[0] < b]
        if g:
            rows.append([label, len(g), pc(sum(x[1] > 0 for x in g), len(g)), signed(mean(x[1] for x in g)),
                         pc(sum(x[2] for x in g), len(g))])
    out["idx_firsthour"] = dict(head=["Nifty's first hour (09:15 to 10:15)", "Days",
                                      "Rest of the day went further that way", "Average further move",
                                      "Became a Nifty trend day"], n=len(fh), rows=rows)

    # -- the stock's own first hour
    ib = []
    for d in days:
        k = at(d.t, "10:10")
        hi, lo = max(d.h[:k + 1]), min(d.l[:k + 1])
        ib.append(dict(d=d, k=k, hi=hi, lo=lo, pct=(hi - lo) / d.open * 100,
                       up=d.high > hi, dn=d.low < lo,
                       pos=(d.c[k] - lo) / (hi - lo) if hi > lo else 0.5))
    med_ib = {s: median(x["pct"] for x in ib if x["d"].sym == s) for s in by_sym}
    rows = []
    for label, a, b in (("Narrow: under 0.7 times the stock's usual first hour", 0, 0.7),
                        ("Normal: 0.7 to 1.3 times", 0.7, 1.3), ("Wide: 1.3 times or more", 1.3, 999)):
        g = [x for x in ib if a <= x["pct"] / med_ib[x["d"].sym] < b]
        rows.append([label, len(g), pc(sum(_is_trend(x["d"], med[x["d"].sym]) for x in g), len(g)),
                     pc(sum(x["up"] != x["dn"] for x in g), len(g)),
                     pc(sum(x["up"] and x["dn"] for x in g), len(g)),
                     pc(sum(not x["up"] and not x["dn"] for x in g), len(g))])
    out["firsthour"] = dict(head=["First hour's range (09:15 to 10:15)", "Stock-days", "Trend days",
                                  "Later broke one side only", "Later broke both sides",
                                  "Stayed inside it all day"],
                            n=len(ib), share=round(median((x["hi"] - x["lo"]) / (x["d"].high - x["d"].low)
                                                          for x in ib if x["d"].high > x["d"].low) * 100), rows=rows)
    rows = []
    for label, a, b in (("Top quarter of the first hour's range", 0.75, 1.01),
                        ("Middle half", 0.25, 0.75), ("Bottom quarter", -0.01, 0.25)):
        g = [x for x in ib if a <= x["pos"] < b]
        rows.append([label, len(g), pc(sum(x["up"] for x in g), len(g)), pc(sum(x["dn"] for x in g), len(g)),
                     pc(sum(x["d"].close > x["d"].c[x["k"]] for x in g), len(g)),
                     signed(mean((x["d"].close - x["d"].c[x["k"]]) / x["d"].c[x["k"]] * 100 for x in g))])
    out["firsthour_pos"] = dict(head=["Where price sat at 10:15", "Stock-days", "Later traded above the first hour's high",
                                      "Later traded below its low", "Closed higher than at 10:15",
                                      "Average move, 10:15 to close"], n=len(ib), rows=rows)
    brk = []
    for x in ib:
        d = x["d"]
        for i in range(x["k"] + 1, len(d.c) - 1):
            if d.t[i] > LAST_ENTRY:
                break
            s = 1 if d.c[i] > x["hi"] else -1 if d.c[i] < x["lo"] else 0
            if s:
                edge = x["hi"] if s > 0 else x["lo"]
                brk.append(((d.close - d.c[i]) * s / d.c[i] * 100,
                            any((d.c[j] - edge) * s <= 0 for j in range(i + 1, min(i + 7, len(d.c))))))
                break
    out["firsthour_break"] = dict(head=["First 5-minute close outside the first hour's range (up to 14:30)",
                                        "Times seen", "Closed back inside within 30 minutes",
                                        "Day closed further that way", "Average further move that way"],
                                  n=len(ib), rows=[["Either side", len(brk), pc(sum(b for _, b in brk), len(brk)),
                                                    pc(sum(m > 0 for m, _ in brk), len(brk)),
                                                    signed(mean(m for m, _ in brk))]])

    # -- the open
    grp2: Dict[str, List[Tuple[float, bool]]] = defaultdict(list)
    for d in days:
        k = at(d.t, "09:25")
        mv = (d.c[k] - d.open) / d.open * 100
        if mv == 0:
            continue
        s = 1 if mv > 0 else -1
        other = (d.open - min(d.l[:k + 1])) if s > 0 else (max(d.h[:k + 1]) - d.open)
        drive = abs(mv) >= 0.5 and other / d.open * 100 <= 0.1
        key = "drive" if drive else "push" if abs(mv) >= 0.5 else "other"
        grp2[key].append(((d.close - d.c[k]) * s / d.c[k] * 100,
                          _is_trend(d, med[d.sym]) and (d.close - d.open) * s > 0))
    out["opentype"] = dict(head=["First 15 minutes", "Stock-days", "Rest of the day went further that way",
                                 "Average further move that way", "Became a trend day that way"],
                           n=sum(len(g) for g in grp2.values()), rows=[
        [label, len(grp2[k]), pc(sum(m > 0 for m, _ in grp2[k]), len(grp2[k])),
         signed(mean(m for m, _ in grp2[k])), pc(sum(t for _, t in grp2[k]), len(grp2[k]))]
        for label, k in (("Open drive: moved 0.5% or more and barely traded the other side of the open", "drive"),
                         ("Moved 0.5% or more, but traded both sides of the open first", "push"),
                         ("Moved less than 0.5%", "other")) if grp2[k]])

    # -- day of the week
    wd_days: Dict[int, List[Day]] = defaultdict(list)
    wd_trades: Dict[int, List[Dict[str, Any]]] = defaultdict(list)
    wd_idx: Dict[int, List[float]] = defaultdict(list)
    for d in days:
        wd_days[_dt.date.fromisoformat(d.date).weekday()].append(d)
    for t in trades:
        wd_trades[_dt.date.fromisoformat(day_of[id(t)].date).weekday()].append(t)
    for nd in idx.values():
        wd_idx[_dt.date.fromisoformat(nd.date).weekday()].append(nd.range_pct)
    rows = []
    for k, name in enumerate(("Monday", "Tuesday", "Wednesday", "Thursday", "Friday")):
        g, ts = wd_days[k], wd_trades[k]
        if not g:
            continue
        rows.append([name, len({d.date for d in g}),
                     f"{mean(wd_idx[k]):.2f}%" if wd_idx[k] else "\u2013",
                     f"{mean(d.range_pct / med[d.sym] for d in g):.2f}\u00d7",
                     pc(sum(_is_trend(d, med[d.sym]) for d in g), len(g)), len(ts),
                     pc(sum(t["out"]["r"] > 0 for t in ts), len(ts)) if ts else "\u2013",
                     rr(mean(t["out"]["r_net"] for t in ts)) if ts else "\u2013"])
    out["weekday"] = dict(head=["Day of the week", "Days", "Nifty's average range", "Stock range vs its usual",
                                "Stock trend days", "Trades", "Win rate", "Per trade, after costs"],
                          n=len(days), rows=rows)
    # -- Nifty weekly-expiry days: Tuesday, or the trading day before it when
    #    Tuesday is a holiday (NSE contract specifications, 2026).
    dates = sorted({d.date for d in days})
    have = set(dates)
    expiry: set = set()
    cur = _dt.date.fromisoformat(dates[0])
    end = _dt.date.fromisoformat(dates[-1])
    while cur <= end:
        if cur.weekday() == 1:
            x = cur
            while x.isoformat() not in have and (cur - x).days < 5:
                x -= _dt.timedelta(days=1)
            if x.isoformat() in have:
                expiry.add(x.isoformat())
        cur += _dt.timedelta(days=1)
    rows = []
    for label, want in (("Nifty weekly-expiry days", True), ("Every other day", False)):
        g = [d for d in days if (d.date in expiry) == want]
        ts = [t for t in trades if (day_of[id(t)].date in expiry) == want]
        nr = [nd.range_pct for nd in idx.values() if (nd.date in expiry) == want]
        rows.append([label, len({d.date for d in g}), f"{mean(nr):.2f}%" if nr else "\u2013",
                     f"{mean(d.range_pct / med[d.sym] for d in g):.2f}\u00d7",
                     pc(sum(_is_trend(d, med[d.sym]) for d in g), len(g)), len(ts),
                     pc(sum(t["out"]["r"] > 0 for t in ts), len(ts)), rr(mean(t["out"]["r_net"] for t in ts))])
    out["expiry"] = dict(head=["Kind of day", "Days", "Nifty's average range", "Stock range vs its usual",
                               "Stock trend days", "Trades", "Win rate", "Per trade, after costs"],
                         n=len(days), dates=sorted(expiry), rows=rows)
    return out


# ---------------------------------------------------------------------------
# Example days
# ---------------------------------------------------------------------------
def pick_extra(days: List[Day], idx: Dict[str, Day], avoid: set) -> Dict[str, Dict[str, Any]]:
    """Real days for Parts 12 and 13. `avoid` holds day keys already used as
    scenarios, replays or examples, so nothing here spoils a practice session."""
    used = set(avoid)
    ex: Dict[str, Dict[str, Any]] = {}
    ev = [e for e in first_breaks(days, idx) if "10:00" <= e["time"] <= "13:00" and abs(e["d"].gap_pct) < 0.8]

    def take(key: str, cands: List[Tuple[float, Day, Dict[str, Any]]]) -> None:
        for _, d, extra in sorted(cands, key=lambda x: -x[0]):
            if d.key not in used:
                used.add(d.key)
                ex[key] = dict(day=d.key, **extra)
                return

    def zones(e: Dict[str, Any], upto: int) -> Dict[str, List[float]]:
        """Where the two trapped groups' stops sit, as price bands."""
        d, s, i = e["d"], e["sign"], e["i"]
        px = d.c[i]
        base = min(d.l[i], e["lvl"]) if s > 0 else max(d.h[i], e["lvl"])
        ext = max(d.h[i:upto + 1]) if s > 0 else min(d.l[i:upto + 1])
        pad = px * 0.003
        breakers = sorted([base - pad * s, base])
        faders = sorted([ext, ext + pad * s])
        return dict(breakers=[r2(x) for x in breakers], faders=[r2(x) for x in faders])

    def clean(e: Dict[str, Any]) -> float:
        """Prefer a break that is easy to see: a real body, some distance beyond."""
        return min(e["beyond"], 0.3) + min(e["size"] or 0, 3) / 10

    for key, sgn in (("trap_long", 1), ("trap_short", -1)):
        cands = []
        for e in ev:
            if e["sign"] != sgn or e["back30"] is None or e["k_stop"] is None or not e["reached_edge"]:
                continue
            if e["again"] is not None or not e["back30"] <= e["k_stop"] <= e["i"] + 8 or e["race"] >= 0:
                continue
            d, i, j = e["d"], e["i"], e["back30"]
            best = max(d.h[i:j + 1]) if sgn > 0 else min(d.l[i:j + 1])
            if (best - d.c[i]) * sgn > 0.6 * (d.c[i] - e["stop"]) * sgn:
                continue                     # it nearly worked first: not a clean trap
            cands.append((clean(e), e["d"], dict(marks=[e["i"], e["back30"], e["k_stop"]],
                                                 zones=zones(e, e["back30"]), dir=sgn)))
        take(key, cands)

    def rr_at(e: Dict[str, Any]) -> float:
        c = e["d"].c[e["i"]]
        return (e["tgt"] - c) / (c - e["stop"])

    def retest_trade(e: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        d, j, s2, lvl = e["d"], e["j_rt"], e["sign"], e["lvl"]
        tight = (min(d.l[j], lvl) if s2 > 0 else max(d.h[j], lvl)) - _buf(d.c[j]) * s2
        return _sim(d, j, s2, tight, e["tgt"])

    take("break_held", [(clean(e) + (e["rv"] or 0) / 10, e["d"], dict(marks=[e["i"]], dir=e["sign"]))
                        for e in ev if e["next"] == "ran" and e["held"] and e["race"] > 0
                        and e["d"].trendiness > 0.5 and rr_at(e) >= 1.5])
    rts = [(e, retest_trade(e)) for e in ev if e["next"] == "retest" and 2 <= e["j_rt"] - e["i"] <= 8]
    take("break_retest", [(clean(e), e["d"], dict(marks=[e["i"], e["j_rt"]], dir=e["sign"]))
                          for e, o in rts if o and o["how"] == "target" and e["held"] and rr_at(e) >= 1.5])
    take("break_retest_fail", [(clean(e), e["d"], dict(marks=[e["i"], e["j_rt"]], dir=e["sign"]))
                               for e, o in rts if o and o["how"] == "stop" and not e["held"] and rr_at(e) >= 1.5])
    take("second_break", [(clean(e), e["d"], dict(marks=[e["i"], e["back30"], e["again"]],
                                                  zones=zones(e, e["again"]), dir=e["sign"]))
                          for e in ev if e["back30"] is not None and e.get("again") is not None and e["held"]
                          and 3 <= e["again"] - e["back30"] <= 18
                          and (e["d"].close - e["lvl"]) * e["sign"] / e["lvl"] * 100 > 0.4])
    # A big, eager break candle that closed almost on top of the next level.
    take("break_no_room", [(e["beyond"] + (e["size"] or 0) / 10, e["d"], dict(marks=[e["i"]], dir=e["sign"]))
                           for e in ev if (e["size"] or 0) >= 3 and e["beyond"] >= 0.3 and 0 < rr_at(e) < 0.5
                           and not e["held"]])
    return ex


def pick_index_examples(days: List[Day], idx: Dict[str, Day], avoid: set) -> Dict[str, Dict[str, Any]]:
    """The index on a trend day and a flat day, each with one stock from the
    same date: (index day, stock day) pairs for Part 13."""
    if not idx:
        return {}
    ex: Dict[str, Dict[str, Any]] = {}
    by_date: Dict[str, List[Day]] = defaultdict(list)
    for d in days:
        if d.key not in avoid:
            by_date[d.date].append(d)
    nmed = median(nd.range_pct for nd in idx.values())
    trend = sorted((nd for nd in idx.values() if _is_trend(nd, nmed) and nd.date in by_date),
                   key=lambda nd: -nd.trendiness * nd.range_pct)
    if trend:
        nd = trend[0]
        s = 1 if nd.close > nd.open else -1
        ex["idx_trend"] = dict(day=nd.key)
        pool = by_date[nd.date]
        calm = [d for d in pool if abs(d.gap_pct) < 1.0] or pool
        with_ = max(calm, key=lambda d: (d.close - d.open) / d.open * s * d.trendiness)
        against = min(pool, key=lambda d: (d.close - d.open) / d.open * s)
        ex["idx_trend_with"] = dict(day=with_.key)
        ex["idx_trend_against"] = dict(day=against.key)
    flat = sorted((nd for nd in idx.values() if nd.date in by_date), key=lambda nd: nd.range_pct)
    if flat:
        nd = flat[0]
        ex["idx_flat"] = dict(day=nd.key)
        ex["idx_flat_stock"] = dict(day=max(by_date[nd.date], key=lambda d: d.range_pct).key)
    return ex
