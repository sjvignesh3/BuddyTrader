"""
Learn portal — the studies behind Part 18 (higher timeframes) and Lesson 7.5
(trades followed from entry to exit).

    daily_context   What the DAILY chart showed the evening before each session:
                    the 20-day average and its slope, the last confirmed swing
                    high and low, the 20-day high and low.
    study_htf       Part 18: days and trades sorted by the daily trend, by what
                    yesterday's high / low and the 20-day extremes did to the
                    path, by the 15-minute chart, and by how many timeframes agreed.
    study_manage    Lesson 7.5: what trades did between entry and exit, and the
                    course's one permitted early exit put to the test.
    pick_htf        Daily-chart examples and sessions for Part 18.
    pick_managed    Real A and B trades that show each way of managing a trade.

Nothing here looks ahead: every daily figure for a session uses candles up to
the previous close only. Counted the same way as plutus.learn.build.
"""
from __future__ import annotations

from collections import defaultdict
from pathlib import Path
from statistics import mean, median
from typing import Any, Dict, List, Optional, Tuple

from plutus.learn.build import (
    FIRST_ENTRY, LAST_ENTRY, TIME_EXIT, Day, _buf, _idx_at_or_before, _managed_r, _pct, _read, r2, simulate,
)
from plutus.learn.extra2 import _qty, pc, rr

SMA_DAYS = 20
DAILY_SHOWN = 60          # daily candles drawn in a daily-chart example
pct = lambda x: f"{x:+.2f}%".replace("-", "\u2212")
MODES = ("plan", "be", "half", "trail", "run")


# ---------------------------------------------------------------------------
# The daily chart, as it stood the evening before
# ---------------------------------------------------------------------------
def daily_context(raw: Path, symbols: List[str]) -> Tuple[Dict[str, Dict[str, Any]], Dict[str, Dict[str, Any]]]:
    """({sym|date: context}, {sym: daily arrays}).

    trend   +1 last close above a rising 20-day average, -1 below a falling one, 0 otherwise.
    struct  +1 last two swing highs AND lows both higher, -1 both lower, 0 otherwise.
    A swing high is a daily high above the two days before it and not below the two days after."""
    ctx: Dict[str, Dict[str, Any]] = {}
    frames: Dict[str, Dict[str, Any]] = {}
    for sym in symbols:
        _, d1 = _read(raw, sym)
        if d1 is None:
            continue
        O, H, L, C = ([float(x) for x in d1[col]] for col in ("Open", "High", "Low", "Close"))
        V = [int(x) for x in d1["Volume"].fillna(0)]
        dates = [ts.date().isoformat() for ts in d1.index]
        sh: List[Tuple[int, float]] = []
        sl: List[Tuple[int, float]] = []
        for k in range(2, len(H) - 2):
            if H[k] > max(H[k - 2:k]) and H[k] >= max(H[k + 1:k + 3]):
                sh.append((k, H[k]))
            if L[k] < min(L[k - 2:k]) and L[k] <= min(L[k + 1:k + 3]):
                sl.append((k, L[k]))
        sma = [None if p < SMA_DAYS else mean(C[p - SMA_DAYS:p]) for p in range(len(C) + 1)]  # sma[p]: closes before day p
        frames[sym] = dict(dates=dates, o=O, h=H, l=L, c=C, v=V, sma=sma, sh=sh, sl=sl)
        for p in range(SMA_DAYS + 10, len(H)):
            a, a5, last = sma[p], sma[p - 5], C[p - 1]
            trend = 1 if last > a and a > a5 else -1 if last < a and a < a5 else 0
            # confirmed by yesterday's close, and not older than forty sessions
            hs = [x for x in sh if p - 40 <= x[0] <= p - 3][-2:]
            ls = [x for x in sl if p - 40 <= x[0] <= p - 3][-2:]
            struct = 0
            if len(hs) == 2 and len(ls) == 2:
                if hs[1][1] > hs[0][1] and ls[1][1] > ls[0][1]:
                    struct = 1
                elif hs[1][1] < hs[0][1] and ls[1][1] < ls[0][1]:
                    struct = -1
            ctx[f"{sym}|{dates[p]}"] = dict(
                p=p, sma=a, trend=trend, struct=struct, hi20=max(H[p - 20:p]), lo20=min(L[p - 20:p]),
                sw_hi=hs[-1] if hs else None, sw_lo=ls[-1] if ls else None, hs=hs, ls=ls)
    return ctx, frames


# ---------------------------------------------------------------------------
# 15-minute candles of one session
# ---------------------------------------------------------------------------
def groups15(d: Day) -> List[Tuple[float, float, float, float]]:
    return [(d.o[k], max(d.h[k:k + 3]), min(d.l[k:k + 3]), d.c[min(k + 2, len(d.c) - 1)])
            for k in range(0, len(d.t), 3)]


def struct15(d: Day, i: int, s: int) -> Optional[int]:
    """The last two 15-minute candles completed BEFORE the one that holds candle i:
    +1 stepping with the trade (higher high and higher low for a long), -1 against, 0 mixed.
    None before 09:45, when only one 15-minute candle is complete."""
    g = i // 3
    if g < 2:
        return None
    a, b = (d.h[3 * g - 6:3 * g - 3], d.l[3 * g - 6:3 * g - 3]), (d.h[3 * g - 3:3 * g], d.l[3 * g - 3:3 * g])
    up = max(b[0]) > max(a[0]) and min(b[1]) > min(a[1])
    dn = max(b[0]) < max(a[0]) and min(b[1]) < min(a[1])
    return s * (1 if up else -1 if dn else 0)


def ema15_by_day(days: List[Day]) -> Dict[str, List[float]]:
    """20-period EMA of 15-minute closes, carried across sessions per stock.
    out[day.key][g] is the value after 15-minute candle g of that day has closed."""
    out: Dict[str, List[float]] = {}
    by_sym: Dict[str, List[Day]] = defaultdict(list)
    for d in days:
        by_sym[d.sym].append(d)
    k = 2 / 21
    for ds in by_sym.values():
        val: Optional[float] = None
        for d in sorted(ds, key=lambda x: x.date):
            row = []
            for _, _, _, c in groups15(d):
                val = c if val is None else val + k * (c - val)
                row.append(val)
            out[d.key] = row
    return out


# ---------------------------------------------------------------------------
# Part 18 — higher timeframes
# ---------------------------------------------------------------------------
def _trow(label: str, ts: List[Dict[str, Any]]) -> List[Any]:
    n = len(ts)
    if not n:
        return [label, 0, "\u2013", "\u2013", "\u2013", "\u2013"]
    return [label, n, pc(sum(t["out"]["r"] > 0 for t in ts), n),
            pc(sum(t["out"]["how"] == "target" for t in ts), n),
            rr(mean(t["out"]["r"] for t in ts)), rr(mean(t["out"]["r_net"] for t in ts))]


TCOLS = ["Trades", "Win rate", "Target reached", "Per trade, before costs", "Per trade, after costs"]


def first_close_beyond(d: Day, up: float, dn: float) -> Optional[Tuple[int, int]]:
    """(candle, direction) of the first 5-minute close outside [dn, up] between 09:30 and 14:30,
    on a day that opened inside and had not closed outside before."""
    if not dn <= d.open <= up:
        return None
    for i in range(len(d.t)):
        c = d.c[i]
        if dn <= c <= up:
            continue
        if not FIRST_ENTRY <= d.t[i] <= LAST_ENTRY:
            return None
        return i, (1 if c > up else -1)
    return None


def study_htf(days: List[Day], trades: List[Dict[str, Any]], day_of: Dict[int, Day],
              ctx: Dict[str, Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
    out: Dict[str, Dict[str, Any]] = {}
    have = [d for d in days if d.key in ctx]
    tt = [t for t in trades if day_of[id(t)].key in ctx]
    cx = lambda t: ctx[day_of[id(t)].key]

    # -- what the daily trend said about the next session ----------------
    rows = []
    for cls, label in ((1, "Up: last close above a rising 20-day average"),
                       (-1, "Down: last close below a falling 20-day average"),
                       (0, "Neither (sideways or turning)")):
        ds = [d for d in have if ctx[d.key]["trend"] == cls]
        rows.append([label, len(ds), pc(len(ds), len(have)),
                     pc(sum(d.close > d.prev_close for d in ds), len(ds)),
                     pc(sum(d.close > d.open for d in ds), len(ds)),
                     pct(mean((d.close - d.prev_close) / d.prev_close * 100 for d in ds))])
    out["htf_trend_days"] = dict(
        head=["The daily chart, the evening before", "Stock-days", "Share of all days",
              "Next session closed above the previous close", "Next session closed above its own open",
              "Average change that session"], rows=rows, n=len(have))

    # -- the course's trades, with and against the daily chart -----------
    rel = lambda t, key: cx(t)[key] * t["dir"]
    out["htf_trend_trades"] = dict(head=["The trade, against the daily chart"] + TCOLS, n=len(tt), rows=[
        _trow("With the 20-day average trend", [t for t in tt if rel(t, "trend") > 0]),
        _trow("Against the 20-day average trend", [t for t in tt if rel(t, "trend") < 0]),
        _trow("Daily chart sideways or turning", [t for t in tt if rel(t, "trend") == 0]),
        _trow("With the swing structure (higher highs and lows for a long)", [t for t in tt if rel(t, "struct") > 0]),
        _trow("Against the swing structure", [t for t in tt if rel(t, "struct") < 0]),
        _trow("Swing structure mixed", [t for t in tt if rel(t, "struct") == 0]),
        _trow("With both", [t for t in tt if rel(t, "trend") > 0 and rel(t, "struct") > 0]),
        _trow("Against both", [t for t in tt if rel(t, "trend") < 0 and rel(t, "struct") < 0])])

    # -- yesterday's high and low: how often, and what happened ----------
    n = len(days)
    hi = [d for d in days if d.high > d.prev_high]
    lo = [d for d in days if d.low < d.prev_low]
    both = [d for d in hi if d.low < d.prev_low]
    inside_open = [d for d in days if d.prev_low <= d.open <= d.prev_high]
    one = [d for d in inside_open if (d.high > d.prev_high) != (d.low < d.prev_low)]
    one_held = [d for d in one if (d.close > d.prev_high) or (d.close < d.prev_low)]
    gapped = [d for d in days if not d.prev_low <= d.open <= d.prev_high]
    gap_held = [d for d in gapped if (d.open > d.prev_high and d.close > d.prev_high)
                or (d.open < d.prev_low and d.close < d.prev_low)]
    out["htf_pdh"] = dict(head=["Yesterday's high and low, across the whole sample", "Stock-days", "Share"], n=n, rows=[
        ["Traded above yesterday's high at some point", len(hi), pc(len(hi), n)],
        ["Traded below yesterday's low at some point", len(lo), pc(len(lo), n)],
        ["Did both in one session", len(both), pc(len(both), n)],
        ["Stayed inside yesterday's range all day", n - len(hi) - len(lo) + len(both),
         pc(n - len(hi) - len(lo) + len(both), n)],
        ["Opened inside yesterday's range and went outside on one side only", len(one), pc(len(one), n)],
        ["\u2026and of those, closed outside it", len(one_held), pc(len(one_held), len(one))],
        ["Opened outside yesterday's range (a gap beyond it)", len(gapped), pc(len(gapped), n)],
        ["\u2026and of those, closed still beyond it", len(gap_held), pc(len(gap_held), len(gapped))]])

    # -- the first close beyond yesterday's high / low, against R1 / S1 ---
    def events(level) -> List[Dict[str, Any]]:
        ev = []
        for d in days:
            up, dn = level(d)
            hit = first_close_beyond(d, up, dn)
            if not hit:
                continue
            i, s = hit
            lv = up if s > 0 else dn
            last = _idx_at_or_before(d.t, TIME_EXIT)
            back = any((d.c[j] - lv) * s < 0 for j in range(i + 1, min(i + 7, last + 1)))
            ev.append(dict(d=d, i=i, s=s, back=back, held=(d.c[last] - lv) * s > 0,
                           move=(d.c[last] - d.c[i]) * s / d.c[i] * 100,
                           trend=ctx[d.key]["trend"] * s if d.key in ctx else None))
        return ev

    def brow(label: str, ev: List[Dict[str, Any]]) -> List[Any]:
        m = len(ev)
        return [label, m, pc(sum(e["back"] for e in ev), m), pc(sum(e["held"] for e in ev), m),
                pct(mean(e["move"] for e in ev)) if m else "\u2013"]

    pd_ev = events(lambda d: (d.prev_high, d.prev_low))
    r1_ev = events(lambda d: (d.lv.r1, d.lv.s1))
    out["htf_break"] = dict(
        head=["First 5-minute close beyond\u2026", "Times seen", "Closed back inside within 30 minutes",
              "Still beyond at 15:10", "Average move from that close to 15:10"], n=len(pd_ev), rows=[
            brow("Yesterday's high or low", pd_ev),
            brow("\u2026with the daily trend", [e for e in pd_ev if e["trend"] == 1]),
            brow("\u2026against the daily trend", [e for e in pd_ev if e["trend"] == -1]),
            brow("\u2026before 10:30", [e for e in pd_ev if e["d"].t[e["i"]] < "10:30"]),
            brow("\u2026from 10:30 onward", [e for e in pd_ev if e["d"].t[e["i"]] >= "10:30"]),
            brow("R1 or S1, for comparison", r1_ev)])

    # -- daily levels standing between the entry and the target ----------
    def where(t: Dict[str, Any], level: Optional[float]) -> Optional[str]:
        if level is None:
            return None
        s, e, g = t["dir"], t["entry"], t["target"]
        b = _buf(e)
        if (level - e) * s <= b:
            return "behind"         # the entry is already at or beyond it
        if (g - level) * s > b:
            return "between"
        return "beyond"             # further away than the target

    pdl = lambda t: day_of[id(t)].prev_high if t["dir"] > 0 else day_of[id(t)].prev_low
    ext = lambda t: cx(t)["hi20"] if t["dir"] > 0 else cx(t)["lo20"]
    sw = lambda t: (cx(t)["sw_hi"] or (0, None))[1] if t["dir"] > 0 else (cx(t)["sw_lo"] or (0, None))[1]
    rows = []
    for name, fn in (("Yesterday's high (long) or low (short)", pdl), ("The 20-day high or low", ext),
                     ("The last daily swing high or low", sw)):
        for tag, label in (("between", "stands between the entry and the target"),
                           ("behind", "is already behind the entry"),
                           ("beyond", "is further away than the target")):
            rows.append(_trow(f"{name} {label}", [t for t in tt if where(t, fn(t)) == tag]))
    clear = [t for t in tt if all(where(t, fn(t)) != "between" for fn in (pdl, ext, sw))]
    rows.append(_trow("None of the three stands between the entry and the target", clear))
    rows.append(_trow("At least one of the three stands in the way",
                      [t for t in tt if any(where(t, fn(t)) == "between" for fn in (pdl, ext, sw))]))
    out["htf_obstacle"] = dict(head=["Where the daily level is"] + TCOLS, n=len(tt), rows=rows)

    # -- would the nearer daily level have been the better target? ------
    blocked, near, near_ok = [], [], []
    for t in tt:
        s, e = t["dir"], t["entry"]
        lvls = [x for x in (fn(t) for fn in (pdl, ext, sw)) if where(t, x) == "between"]
        if not lvls:
            continue
        tgt = min(lvls, key=lambda x: (x - e) * s)
        o = simulate(day_of[id(t)], dict(i=t["i"], dir=s, entry=e, stop=t["stop"], target=r2(tgt), qty=t["qty"]))
        row = dict(out=o, rr=(tgt - e) * s / t["risk"])
        blocked.append(t)
        near.append(row)
        if row["rr"] >= 1.5:
            near_ok.append(row)

    def nrow(label: str, ts: List[Dict[str, Any]], rrs: List[float]) -> List[Any]:
        base = _trow(label, ts)
        return [base[0], base[1], f"{median(rrs):.1f}" if rrs else "\u2013"] + base[2:]

    out["htf_nearer"] = dict(
        head=["Trades with a daily level between the entry and the target", "Trades", "Typical reward-to-risk"] + TCOLS[1:],
        n=len(blocked), rows=[
            nrow("Target as planned (the pivot level beyond it)", blocked, [t["rr"] for t in blocked]),
            nrow("Target moved in to the nearest daily level", near, [x["rr"] for x in near]),
            nrow("\u2026only where that still paid 1.5 times the risk", near_ok, [x["rr"] for x in near_ok])])

    # -- the 15-minute chart at the moment of entry ----------------------
    e15 = ema15_by_day(days)

    def side15(t: Dict[str, Any]) -> Optional[bool]:
        d, g = day_of[id(t)], t["i"] // 3
        if g < 1:
            return None
        return (t["entry"] - e15[d.key][g - 1]) * t["dir"] > 0

    st = lambda t: struct15(day_of[id(t)], t["i"], t["dir"])
    out["htf_15m"] = dict(head=["The 15-minute chart when the 5-minute signal came"] + TCOLS, n=len(trades), rows=[
        _trow("Last two 15-minute candles stepping with the trade", [t for t in trades if st(t) == 1]),
        _trow("Stepping against the trade", [t for t in trades if st(t) == -1]),
        _trow("Mixed (one inside or outside the other)", [t for t in trades if st(t) == 0]),
        _trow("Too early: entry before 09:45, only one 15-minute candle complete", [t for t in trades if st(t) is None]),
        _trow("Price on the trade's side of the 15-minute 20 EMA", [t for t in trades if side15(t) is True]),
        _trow("Price on the wrong side of the 15-minute 20 EMA", [t for t in trades if side15(t) is False])])

    # -- waiting for the 15-minute candle to close beyond the level ------
    brk = [t for t in trades if t["kind"] in ("r1_break", "cpr_break")]
    held5, held15, skipped, missed = [], [], [], 0
    for t in brk:
        d, s, i = day_of[id(t)], t["dir"], t["i"]
        lvl = (d.lv.r1 if s > 0 else d.lv.s1) if t["kind"] == "r1_break" else (d.lv.tc if s > 0 else d.lv.bc)
        e = min(3 * (i // 3) + 2, len(d.t) - 1)
        if (d.c[e] - lvl) * s <= 0:
            skipped.append(t)
            continue
        c = d.c[e]
        risk = (c - t["stop"]) * s
        if (t["target"] - c) * s <= 0 or risk <= 0 or any(
                ((d.l[j] <= t["stop"]) if s > 0 else (d.h[j] >= t["stop"])) for j in range(i + 1, e + 1)):
            missed += 1         # target already passed, or the stop was touched while waiting
            continue
        qty = _qty(risk, c)
        if qty < 1:
            continue
        o = simulate(d, dict(i=e, dir=s, entry=c, stop=t["stop"], target=t["target"], qty=qty))
        held5.append(t)
        held15.append(dict(out=o, rr=(t["target"] - c) * s / risk))

    def crow(label: str, ts: List[Dict[str, Any]], rrs: List[float]) -> List[Any]:
        base = _trow(label, ts)
        return [base[0], base[1], f"{median(rrs):.1f}" if rrs else "\u2013", base[2], base[4], base[5]]

    out["htf_15close"] = dict(
        head=["Breakout triggers (R1, S1 and CPR breaks)", "Trades", "Typical reward-to-risk", "Win rate",
              "Per trade, before costs", "Per trade, after costs"], n=len(brk), missed=missed, rows=[
            crow("Entered on the 5-minute close: all of them", brk, [t["rr"] for t in brk]),
            crow("The 15-minute candle also closed beyond the level: 5-minute entry", held5, [t["rr"] for t in held5]),
            crow("The same trades entered at the 15-minute close", held15, [x["rr"] for x in held15]),
            crow("The 15-minute candle closed back: trades a 15-minute rule skips", skipped, [t["rr"] for t in skipped])])

    # -- does it matter where in the 15-minute candle the 5-minute signal falls?
    pos = lambda t: t["i"] % 3
    out["htf_15pos"] = dict(head=["The 5-minute signal candle is\u2026"] + TCOLS, n=len(brk), rows=[
        _trow("The first third of its 15-minute candle (starts at :00, :15, :30, :45)", [t for t in brk if pos(t) == 0]),
        _trow("The middle third (starts at :05, :20, :35, :50)", [t for t in brk if pos(t) == 1]),
        _trow("The last third: its close is also the 15-minute close (starts at :10, :25, :40, :55)",
              [t for t in brk if pos(t) == 2])])

    # -- how many timeframes agreed --------------------------------------
    def agree(t: Dict[str, Any]) -> int:
        ch = t["checks"]
        return (ch["monthly"] > 0) + (ch["weekly"] > 0) + (rel(t, "trend") > 0) + (st(t) == 1)

    out["htf_agree"] = dict(
        head=["Timeframes agreeing with the trade (monthly CPR, weekly CPR, daily trend, 15-minute steps)"] + TCOLS,
        n=len(tt), rows=[_trow(label, [t for t in tt if agree(t) in ks]) for label, ks in (
            ("None or one", (0, 1)), ("Two", (2,)), ("Three", (3,)), ("All four", (4,)))])
    return out


# ---------------------------------------------------------------------------
# Lesson 7.5 — between entry and exit
# ---------------------------------------------------------------------------
def trade_path(d: Day, t: Dict[str, Any]) -> Dict[str, Any]:
    """What one planned trade did on the way: first candle at +1R, first candle back at the
    entry after that, the worst and best excursion in R, minutes held."""
    s, i, o = t["dir"], t["i"], t["out"]
    entry, risk = t["entry"], t["risk"]
    one = entry + risk * s
    at_1r = back = None
    mae = mfe = 0.0
    for j in range(i + 1, o["exit_i"] + 1):
        fav = ((d.h[j] if s > 0 else d.l[j]) - entry) * s / risk
        adv = ((d.l[j] if s > 0 else d.h[j]) - entry) * s / risk
        # the exit candle counts only up to the exit price
        if j == o["exit_i"]:
            end = (o["exit"] - entry) * s / risk
            fav, adv = (min(fav, end), adv) if o["how"] == "target" else (fav, max(adv, end))
        if at_1r is not None and back is None and j > at_1r and adv <= 0:
            back = j
        mfe, mae = max(mfe, fav), min(mae, adv)
        if at_1r is None and ((d.h[j] >= one) if s > 0 else (d.l[j] <= one)):
            at_1r = j
    return dict(at_1r=at_1r, back=back, mae=mae, mfe=mfe, minutes=(o["exit_i"] - i) * 5)


def inval_level(d: Day, t: Dict[str, Any]) -> float:
    s = t["dir"]
    if t["kind"] in ("cpr_break", "tc_retest"):
        return d.lv.tc if s > 0 else d.lv.bc
    if t["kind"] == "r1_break":
        return d.lv.r1 if s > 0 else d.lv.s1
    return d.lv.r1 if s < 0 else d.lv.s1          # a fade: wrong once price closes beyond the level


def inval_exit(d: Day, t: Dict[str, Any]) -> Tuple[float, Optional[int]]:
    """Gross R with the course's one early exit: out at the close of the first 5-minute candle
    that closes back through the setup's level. Returns (R, candle of the early exit or None)."""
    s, i = t["dir"], t["i"]
    entry, stop, target, risk = t["entry"], t["stop"], t["target"], t["risk"]
    lvl = inval_level(d, t)
    last = _idx_at_or_before(d.t, TIME_EXIT)
    for j in range(i + 1, last + 1):
        if (d.l[j] <= stop) if s > 0 else (d.h[j] >= stop):
            return -1.0, None
        if (d.h[j] >= target) if s > 0 else (d.l[j] <= target):
            return (target - entry) * s / risk, None
        if (d.c[j] - lvl) * s < 0:
            return (d.c[j] - entry) * s / risk, j
    return (d.c[last] - entry) * s / risk, None


def study_manage(trades: List[Dict[str, Any]], day_of: Dict[int, Day]) -> Dict[str, Dict[str, Any]]:
    out: Dict[str, Dict[str, Any]] = {}
    ab = [t for t in trades if t["grade"] in "AB"]
    groups = (ab, trades)
    paths = {id(t): trade_path(day_of[id(t)], t) for t in trades}
    P = lambda t: paths[id(t)]

    def col(fn) -> List[str]:
        return [fn(ts) for ts in groups]

    share = lambda sel, base: lambda ts: pc(sum(1 for t in base(ts) if sel(t)), len(base(ts)))
    everyone = lambda ts: ts
    far = lambda ts: [t for t in ts if t["rr"] > 1 and P(t)["at_1r"] is not None]   # reached +1R, target further out
    wins = lambda ts: [t for t in ts if t["out"]["how"] == "target"]
    stops = lambda ts: [t for t in ts if t["out"]["how"] == "stop"]
    timed = lambda ts: [t for t in ts if t["out"]["how"] == "time"]
    mins = lambda base: lambda ts: f"{median(P(t)['minutes'] for t in base(ts)):.0f} minutes" if base(ts) else "\u2013"
    rows = [
        ["Reached +1R at some point (trades whose target was further than 1R)"] + col(
            lambda ts: pc(len(far(ts)), sum(1 for t in ts if t["rr"] > 1))),
        ["\u2026of those: went on to the target without coming back to the entry price"] + col(
            share(lambda t: t["out"]["how"] == "target" and P(t)["back"] is None, far)),
        ["\u2026of those: came back to the entry price and still reached the target"] + col(
            share(lambda t: t["out"]["how"] == "target" and P(t)["back"] is not None, far)),
        ["\u2026of those: came back to the entry price and ended at the stop"] + col(
            share(lambda t: t["out"]["how"] == "stop", far)),
        ["\u2026of those: still open at 15:10"] + col(share(lambda t: t["out"]["how"] == "time", far)),
        ["Winning trades that were at least half way to the stop at some point"] + col(
            share(lambda t: P(t)["mae"] <= -0.5, wins)),
        ["Winning trades that never went against the entry by more than 0.2R"] + col(
            share(lambda t: P(t)["mae"] > -0.2, wins)),
        ["Typical time from entry to a stop"] + col(mins(stops)),
        ["Typical time from entry to a target"] + col(mins(wins)),
        ["Closed by the clock at 15:10"] + col(lambda ts: pc(len(timed(ts)), len(ts))),
        ["\u2026average result of those"] + col(
            lambda ts: rr(mean(t["out"]["r"] for t in timed(ts))) if timed(ts) else "\u2013"),
    ]
    out["manage_path"] = dict(head=["Between entry and exit", f"A and B setups ({len(ab)})",
                                    f"All triggers ({len(trades)})"], n=len(trades), rows=rows)

    # -- the invalidation exit ------------------------------------------
    res = {id(t): inval_exit(day_of[id(t)], t) for t in trades}
    rows = []
    for label, fn in (("As planned: stop, target or 15:10", lambda t: t["out"]["r"]),
                      ("With the early exit: out on a 5-minute close back through the level", lambda t: res[id(t)][0])):
        cells: List[Any] = [label]
        for ts in groups:
            rs = [fn(t) for t in ts]
            cells += [pc(sum(r > 0 for r in rs), len(rs)), rr(mean(rs))]
        rows.append(cells)
    out["manage_inval"] = dict(head=["How the trade is closed", f"A and B setups ({len(ab)}): win rate",
                                     "A and B: per trade, before costs", f"All triggers ({len(trades)}): win rate",
                                     "All triggers: per trade, before costs"], n=len(trades), rows=rows)

    early = lambda ts: [t for t in ts if res[id(t)][1] is not None]
    rows = [
        ["Trades the rule closed early"] + col(lambda ts: f"{len(early(ts))} ({pc(len(early(ts)), len(ts))})"),
        ["\u2026that the plan would have stopped out anyway"] + col(share(lambda t: t["out"]["how"] == "stop", early)),
        ["\u2026that the plan would have taken to the target"] + col(share(lambda t: t["out"]["how"] == "target", early)),
        ["\u2026that the plan would have closed at 15:10"] + col(share(lambda t: t["out"]["how"] == "time", early)),
        ["Average result of the early exits themselves"] + col(
            lambda ts: rr(mean(res[id(t)][0] for t in early(ts))) if early(ts) else "\u2013"),
        ["Average result of the same trades left to the plan"] + col(
            lambda ts: rr(mean(t["out"]["r"] for t in early(ts))) if early(ts) else "\u2013"),
    ]
    out["manage_inval_detail"] = dict(head=["The early exit, looked at closely", f"A and B setups ({len(ab)})",
                                            f"All triggers ({len(trades)})"], n=len(trades), rows=rows)

    # -- the breakeven stop, trade by trade ------------------------------
    # Both sides come from the same walk, so a difference is a real one and not rounding.
    be = {id(t): managed(day_of[id(t)], t, "be") for t in trades}
    pl = {id(t): managed(day_of[id(t)], t, "plan") for t in trades}
    diff = lambda t: be[id(t)]["r"] - pl[id(t)]["r"]
    moved = lambda ts: [t for t in ts if abs(diff(t)) > 1e-6]
    kind = lambda how: lambda ts: [t for t in moved(ts) if pl[id(t)]["how"] == how]

    def tally(base):
        def cell(ts):
            sel = base(ts)
            return f"{len(sel)} trades, {rr(sum(diff(t) for t in sel))} in all" if sel else "\u2013"
        return cell

    rows = [
        ["Trades whose result the breakeven stop changed"] + col(lambda ts: f"{len(moved(ts))} ({pc(len(moved(ts)), len(ts))})"),
        ["A full loss turned into zero"] + col(tally(kind("stop"))),
        ["A target turned into zero"] + col(tally(kind("target"))),
        ["\u2026the average target given up"] + col(
            lambda ts: rr(mean(pl[id(t)]["r"] for t in kind("target")(ts))) if kind("target")(ts) else "\u2013"),
        ["A 15:10 close turned into zero"] + col(tally(kind("time"))),
        ["Net effect, per trade taken"] + col(lambda ts: rr(mean(diff(t) for t in ts))),
    ]
    out["manage_be"] = dict(head=["What moving the stop to the entry price changed", f"A and B setups ({len(ab)})",
                                  f"All triggers ({len(trades)})"], n=len(trades), rows=rows)
    return out


# ---------------------------------------------------------------------------
# Examples
# ---------------------------------------------------------------------------
def managed(d: Day, ev: Dict[str, Any], mode: str) -> Dict[str, Any]:
    """The same walk as build._managed_r, also saying where and how it ended."""
    i, sgn = ev["i"], ev["dir"]
    entry, stop, target = ev["entry"], ev["stop"], ev["target"]
    risk = (entry - stop) * sgn
    last = _idx_at_or_before(d.t, TIME_EXIT)
    one_r = entry + risk * sgn
    cur, armed, banked, size = stop, None, 0.0, 1.0
    for j in range(i + 1, last + 1):
        hi, lo = d.h[j], d.l[j]
        if (lo <= cur) if sgn > 0 else (hi >= cur):
            return dict(r=banked + size * (cur - entry) * sgn / risk, j=j, px=cur, how="stop", armed=armed)
        if mode in ("plan", "be", "half") and ((hi >= target) if sgn > 0 else (lo <= target)):
            return dict(r=banked + size * (target - entry) * sgn / risk, j=j, px=target, how="target", armed=armed)
        if armed is None and ((hi >= one_r) if sgn > 0 else (lo <= one_r)) and mode in ("be", "half", "trail"):
            armed = j
            if mode == "half":
                banked, size = 0.5, 0.5
            cur = entry
        if armed is not None and mode == "trail":
            cur = max(cur, lo) if sgn > 0 else min(cur, hi)
    return dict(r=banked + size * (d.c[last] - entry) * sgn / risk, j=last, px=d.c[last], how="time", armed=armed)


def _shape(t: Dict[str, Any], **over: Any) -> Dict[str, Any]:
    keep = {k: t[k] for k in ("i", "kind", "dir", "entry", "stop", "target", "rr", "grade", "risk_pct", "qty") if k in t}
    keep.update(over)
    return keep


def _line(price: float, label: str, tone: str = "note") -> Dict[str, Any]:
    return dict(price=r2(price), label=label, tone=tone)


class _Taker:
    def __init__(self, avoid: set):
        self.used = set(avoid)
        self.ex: Dict[str, Dict[str, Any]] = {}

    def take(self, key: str, cands: List[Tuple[float, Day, Dict[str, Any]]]) -> Optional[Day]:
        for _, d, extra in sorted(cands, key=lambda x: (-x[0], x[1].key)):
            if d.key not in self.used:
                self.used.add(d.key)
                self.ex[key] = dict(day=d.key, **extra)
                return d
        return None


def pick_managed(trades: List[Dict[str, Any]], day_of: Dict[int, Day], avoid: set) -> Dict[str, Dict[str, Any]]:
    """Six real A and B trades for Lesson 7.5. Each is chosen by what happened on the way, and
    carries the result of every way of managing it, so the page can show them side by side."""
    tk = _Taker(avoid)
    calm = [t for t in trades if t["risk_pct"] >= 0.2 and abs(day_of[id(t)].gap_pct) < 1.0
            and all(t["checks"][k] for k in ("with_trend", "daily_side", "zone_ok", "rr", "time", "vwap"))]
    good = [t for t in calm if t["grade"] in ("A", "B")]

    def pack(d: Day, t: Dict[str, Any], marks: List[int], lines: List[Dict[str, Any]], **more: float) -> Dict[str, Any]:
        ways = {m: round(managed(d, t, m)["r"], 2) for m in MODES}
        for m in MODES:
            assert abs(ways[m] - round(_managed_r(d, t, m), 2)) < 1e-9
        ways.update({k: round(v, 2) for k, v in more.items()})
        return dict(marks=marks, dir=t["dir"], trade=_shape(t, out=t["out"]), lines=lines, ways=ways)

    one_r = lambda t: t["entry"] + t["risk"] * t["dir"]
    be, give, trail, run, timed, inval = [], [], [], [], [], []
    for t in calm:
        rank = 10.0 if t["grade"] in ("A", "B") else 0.0     # A and B first; a C-grade only if nothing else fits
        d, s, i, o = day_of[id(t)], t["dir"], t["i"], t["out"]
        P = trade_path(d, t)
        risk = t["risk"]
        plus1 = _line(one_r(t), "+1R")
        if o["how"] == "target" and P["at_1r"] is not None:
            adv = lambda j: ((d.l[j] if s > 0 else d.h[j]) - t["entry"]) * s / risk
            if P["back"] is not None and 1.5 <= t["rr"] <= 4.0 and o["exit_i"] > P["at_1r"] + 1:
                dip = min(adv(j) for j in range(P["at_1r"] + 1, o["exit_i"]))
                if -0.9 <= dip <= -0.02 and P["back"] - P["at_1r"] >= 1:
                    be.append((rank - abs(dip + 0.4), d, pack(d, t, [P["at_1r"], P["back"]], [plus1])))
            tr = managed(d, t, "trail")
            if (P["back"] is None and 2.5 <= t["rr"] <= 4.0 and tr["how"] == "stop" and 0.3 <= tr["r"] <= 0.5 * t["rr"]
                    and tr["j"] - tr["armed"] >= 2):
                trail.append((rank - abs(tr["r"] - 1.0), d, pack(d, t, [tr["armed"], tr["j"]], [plus1])))
            rn = managed(d, t, "run")
            if rn["how"] == "time" and rn["r"] >= t["rr"] + 1.5 and t["rr"] <= 3.0:
                run.append((rank - abs(rn["r"] - t["rr"] - 2.5), d, pack(d, t, [], [])))
            ir, ij = inval_exit(d, t)
            if ij is not None and -0.8 <= ir <= -0.05 and 1.5 <= t["rr"] <= 5.0:
                inval.append((rank - abs(ir + 0.35), d, pack(d, t, [ij], [], inval=ir)))
        if (o["how"] == "stop" and P["at_1r"] is not None and 1.0 <= P["mfe"] <= 1.8 and P["mfe"] <= t["rr"] - 0.3
                and 1.5 <= t["rr"] <= 3.5):
            give.append((rank - abs(P["mfe"] - 1.3), d, pack(d, t, [P["at_1r"]], [plus1])))
        if o["how"] == "time" and 0.2 <= o["r"] <= 3.0 and 1.5 <= t["rr"] <= 6.0:
            timed.append((rank - abs(o["r"] - 1.0), d, pack(d, t, [], [])))
    for key, cands in (("mg_be", be), ("mg_giveback", give), ("mg_trail", trail), ("mg_run", run),
                       ("mg_time", timed), ("mg_inval", inval)):
        tk.take(key, cands)
    return tk.ex


def daily_json(key: str, sym: str, date: str, c: Dict[str, Any], f: Dict[str, Any],
               lines: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    """The daily chart as it stood the evening before `date`: sixty candles, the 20-day average,
    the confirmed swing highs and lows."""
    p = c["p"]
    a = max(0, p - DAILY_SHOWN)
    marks = ([dict(i=k - a, text="Swing high", pos="above") for k, _ in c["hs"] if k >= a]
             + [dict(i=k - a, text="Swing low", pos="below") for k, _ in c["ls"] if k >= a])
    return dict(key=key, sym=sym, date=date, trend=c["trend"], struct=c["struct"],
                c=[[f["dates"][k], r2(f["o"][k]), r2(f["h"][k]), r2(f["l"][k]), r2(f["c"][k]), f["v"][k]]
                   for k in range(a, p)],
                sma=[r2(f["sma"][k + 1]) if f["sma"][k + 1] is not None else None for k in range(a, p)],
                hi20=r2(c["hi20"]), lo20=r2(c["lo20"]), marks=sorted(marks, key=lambda m: m["i"]), lines=lines or [])


def pick_htf(days: List[Day], trades: List[Dict[str, Any]], day_of: Dict[int, Day], ctx: Dict[str, Dict[str, Any]],
             frames: Dict[str, Dict[str, Any]], avoid: set) -> Tuple[Dict[str, Dict[str, Any]], Dict[str, Dict[str, Any]]]:
    """(session examples, daily-chart files) for Part 18."""
    tk = _Taker(avoid)
    daily: Dict[str, Dict[str, Any]] = {}

    # -- three daily charts: a clean uptrend, a clean downtrend, a sideways stock
    seen_sym: set = set()
    for key, want in (("htf_d_up", 1), ("htf_d_down", -1), ("htf_d_side", 0)):
        best = None
        for d in days:
            c = ctx.get(d.key)
            if not c or d.sym in seen_sym or c["trend"] != want or c["struct"] != want:
                continue
            f, p = frames[d.sym], c["p"]
            if max(abs(f["c"][k] / f["c"][k - 1] - 1) for k in range(p - 30, p)) > 0.045:
                continue        # one outsized day would dominate the picture
            ret = f["c"][p - 1] / f["c"][p - 21] - 1
            if want:
                same = sum((f["c"][k] - f["sma"][k + 1]) * want > 0 for k in range(p - 20, p))
                score = same + ret * want * 10
            else:
                score = -(abs(ret) + (c["hi20"] - c["lo20"]) / f["c"][p - 1])
            if best is None or (score, d.key) > (best[0], best[1].key):
                best = (score, d)
        if best:
            d = best[1]
            seen_sym.add(d.sym)
            daily[key] = daily_json(key, d.sym, d.date, ctx[d.key], frames[d.sym])

    calm = [t for t in trades if day_of[id(t)].key in ctx and abs(day_of[id(t)].gap_pct) < 1.0
            and t["risk_pct"] >= 0.2 and "09:45" <= day_of[id(t)].t[t["i"]] <= "13:00"]
    good = [t for t in calm if t["grade"] in ("A", "B")]

    def with_daily(key: str, d: Optional[Day]) -> None:
        if d is not None:
            daily[key] = daily_json(key, d.sym, d.date, ctx[d.key], frames[d.sym],
                                    [_line(d.prev_high, "PDH", "note"), _line(d.prev_low, "PDL", "note")])

    def pd_between(t: Dict[str, Any]) -> Optional[float]:
        d, s = day_of[id(t)], t["dir"]
        lvl = d.prev_high if s > 0 else d.prev_low
        b = _buf(t["entry"])
        return lvl if (lvl - t["entry"]) * s > b and (t["target"] - lvl) * s > b else None

    # -- yesterday's high or low stops the trade short of its target
    rank = lambda t: 10.0 if t["grade"] in ("A", "B") else 0.0     # A and B first
    cands = []
    for t in calm:
        d, s, i, o = day_of[id(t)], t["dir"], t["i"], t["out"]
        lvl = pd_between(t)
        if lvl is None or o["how"] == "target" or o["exit_i"] - i < 3:
            continue
        js = range(i + 1, o["exit_i"] + 1)
        pj = max(js, key=lambda j: d.h[j]) if s > 0 else min(js, key=lambda j: d.l[j])
        peak = d.h[pj] if s > 0 else d.l[pj]
        miss = abs(peak - lvl) / lvl
        if miss <= 0.0015 and pj - i >= 2 and (lvl - t["entry"]) * s >= 0.5 * t["risk"]:
            cands.append((rank(t) - miss * 1000, d, dict(marks=[pj], dir=s, trade=_shape(t, out=o),
                                                         lines=[_line(lvl, "PDH" if s > 0 else "PDL")])))
    with_daily("htf_wall", tk.take("htf_wall", cands))

    # -- yesterday's high or low is broken, retested and the target is reached
    cands = []
    for t in calm:
        d, s, i, o = day_of[id(t)], t["dir"], t["i"], t["out"]
        lvl = pd_between(t)
        if lvl is None or o["how"] != "target":
            continue
        k = next((j for j in range(i + 1, o["exit_i"]) if (d.c[j] - lvl) * s > 0), None)
        if k is None or o["exit_i"] - k < 3:
            continue
        dips = [abs((d.l[j] if s > 0 else d.h[j]) - lvl) / lvl for j in range(k + 1, o["exit_i"])]
        if dips and min(dips) <= 0.0015 and (lvl - t["entry"]) * s >= 0.5 * t["risk"]:
            cands.append((rank(t) - min(dips) * 1000 - (o["exit_i"] - k) / 1000, d,
                          dict(marks=[k], dir=s, trade=_shape(t, out=o), lines=[_line(lvl, "PDH" if s > 0 else "PDL")])))
    with_daily("htf_through", tk.take("htf_through", cands))

    # -- the 15-minute candle that closes back, and the price of waiting for it
    def lvl_of(t: Dict[str, Any]) -> float:
        d, s = day_of[id(t)], t["dir"]
        return (d.lv.r1 if s > 0 else d.lv.s1) if t["kind"] == "r1_break" else (d.lv.tc if s > 0 else d.lv.bc)

    brk = [t for t in calm if t["kind"] in ("r1_break", "cpr_break") and t["i"] % 3 == 0]
    skip, wait = [], []
    for t in brk:
        d, s, i, o = day_of[id(t)], t["dir"], t["i"], t["out"]
        e = i + 2
        if e >= len(d.t):
            continue
        back = (d.c[e] - lvl_of(t)) * s <= 0
        rk = 1.0 if t["grade"] in ("A", "B") else 0.0
        last = _idx_at_or_before(d.t, TIME_EXIT)
        if back and o["how"] == "stop" and o["exit_i"] - i <= 12 and (d.c[last] - lvl_of(t)) * s < 0:
            skip.append((rk - (o["exit_i"] - i) / 100, d, dict(marks=[i, e], dir=s, trade=_shape(t, out=o))))
        cost = (d.c[e] - t["entry"]) * s / t["risk"]
        if not back and o["how"] == "target" and o["exit_i"] > e + 2 and 0.4 <= cost <= 1.0:
            wait.append((rk - abs(cost - 0.6), d, dict(marks=[i, e], dir=s, trade=_shape(t, out=o),
                                                         lines=[_line(d.c[e], "15m", "entry")],
                                                         cost=round(cost, 2))))
    tk.take("htf_15skip", skip)
    tk.take("htf_15wait", wait)
    return tk.ex, daily
