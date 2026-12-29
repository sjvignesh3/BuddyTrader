"""Studies and examples for the ATR lessons of Part 15 (15.5 to 15.7).

  study_atr     ATR against ADR, whether a quiet day is followed by a quiet day, what follows a
                contraction (NR4, NR7, inside day, a shrinking five-day range), the opening range
  study_range   the size of the signal candle and of the candles before it as confirmation
  pick_atr      a contraction that expanded and one that did not, with their daily charts

Everything is measured the evening before or at the signal candle: nothing looks ahead.
"""
from __future__ import annotations

from statistics import mean, median
from typing import Any, Dict, List, Optional, Tuple

from plutus.learn.build import Day, r2
from plutus.learn.extra2 import pc, rr
from plutus.learn import extra3 as X3

ATR_DAYS = 14
x100 = lambda v: f"{v * 100:.0f}%"


# ---------------------------------------------------------------------------
# Daily: true range, ATR, and the state of the range the evening before
# ---------------------------------------------------------------------------
def daily_ranges(frames: Dict[str, Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
    """{sym: tr, atr (Wilder, as TradingView draws it), rng} aligned with the daily candles."""
    out: Dict[str, Dict[str, Any]] = {}
    for sym, f in frames.items():
        H, L, C = f["h"], f["l"], f["c"]
        rng = [h - l for h, l in zip(H, L)]
        tr = [rng[0]] + [max(H[k] - L[k], abs(H[k] - C[k - 1]), abs(L[k] - C[k - 1])) for k in range(1, len(H))]
        atr: List[Optional[float]] = [None] * len(tr)
        if len(tr) >= ATR_DAYS:
            a = mean(tr[:ATR_DAYS])
            atr[ATR_DAYS - 1] = a
            for k in range(ATR_DAYS, len(tr)):
                a = (a * (ATR_DAYS - 1) + tr[k]) / ATR_DAYS
                atr[k] = a
        out[sym] = dict(tr=tr, atr=atr, rng=rng)
    return out


def evening(d: Day, p: int, f: Dict[str, Any], R: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """What the daily ranges showed the evening before day `p`."""
    if p < 25 or R["atr"][p - 1] is None:
        return None
    rng, H, L = R["rng"], f["h"], f["l"]
    y = rng[p - 1]
    ratio = mean(rng[p - 5:p]) / mean(rng[p - 20:p])
    return dict(
        atr=R["atr"][p - 1], ratio=ratio,
        nr4=y <= min(rng[p - 4:p]), nr7=y <= min(rng[p - 7:p]),
        inside=H[p - 1] <= H[p - 2] and L[p - 1] >= L[p - 2],
        calm=max(abs(f["c"][k] / f["c"][k - 1] - 1) for k in range(p - 30, p)) < 0.045,
    )


def study_atr(days: List[Day], trades: List[Dict[str, Any]], day_of: Dict[int, Day], ctx: Dict[str, Dict[str, Any]],
              frames: Dict[str, Dict[str, Any]], adr: Dict[str, float]) -> Tuple[Dict[str, Dict[str, Any]], Dict[str, Dict[str, Any]]]:
    """(tables, {day key: evening state}) - the second is reused by the example picker."""
    out: Dict[str, Dict[str, Any]] = {}
    R = daily_ranges(frames)
    usual: Dict[str, float] = {}
    by_sym: Dict[str, List[Day]] = {}
    for d in days:
        by_sym.setdefault(d.sym, []).append(d)
    for sym, ds in by_sym.items():
        usual[sym] = median(x.range_pct for x in ds)

    ev: Dict[str, Dict[str, Any]] = {}
    for d in days:
        c = ctx.get(d.key)
        if not c or d.sym not in R:
            continue
        e = evening(d, c["p"], frames[d.sym], R[d.sym])
        if e:
            e["rel"] = d.range_pct / usual[d.sym]                       # today's range against the stock's usual
            e["prev_rel"] = (d.prev_high - d.prev_low) / d.prev_close * 100 / usual[d.sym]
            e["trend"] = d.trendiness >= 0.6 and d.range_pct >= usual[d.sym]
            e["up"] = d.close > d.prev_close
            e["p"] = c["p"]
            ev[d.key] = e
    have = [d for d in days if d.key in ev]
    E = lambda d: ev[d.key]

    # -- ATR against ADR --------------------------------------------------
    per_sym = {sym: median(E(d)["atr"] / d.prev_close * 100 for d in ds if d.key in ev) for sym, ds in by_sym.items()
               if any(d.key in ev for d in ds)}
    lo_sym, hi_sym = min(per_sym, key=per_sym.get), max(per_sym, key=per_sym.get)
    ratios = [E(d)["atr"] / adr[d.key] for d in have if d.key in adr]
    gaps, big = 0, 0
    for d in have:
        p, Rs = E(d)["p"], R[d.sym]
        extra = Rs["tr"][p] / Rs["rng"][p] - 1 if Rs["rng"][p] > 0 else 0.0
        gaps += extra > 0.001
        big += extra > 0.25
    out["atr_basics"] = dict(head=["ATR(14) on the daily chart", "In this sample"], n=len(have), rows=[
        ["Typical ATR as a share of price, all fifty stocks", f"{median(per_sym.values()):.2f}%"],
        [f"\u2026the quietest stock ({lo_sym})", f"{per_sym[lo_sym]:.2f}%"],
        [f"\u2026the most active stock ({hi_sym})", f"{per_sym[hi_sym]:.2f}%"],
        ["ATR(14) against the ADR(10) of Lesson 15.1, typical ratio", f"{median(ratios):.2f}"],
        ["Days whose true range was larger than their high-to-low range (the open gapped past yesterday's close)",
         pc(gaps, len(have))],
        ["\u2026larger by a quarter or more", pc(big, len(have))]])

    # -- does a quiet day follow a quiet day? ------------------------------
    def drow(label: str, ds: List[Day]) -> List[Any]:
        n = len(ds)
        if not n:
            return [label, 0, "\u2013", "\u2013", "\u2013", "\u2013", "\u2013"]
        return [label, n, x100(median(E(d)["rel"] for d in ds)), pc(sum(E(d)["rel"] >= 1 for d in ds), n),
                pc(sum(E(d)["rel"] >= 1.5 for d in ds), n), pc(sum(E(d)["trend"] for d in ds), n),
                pc(sum(E(d)["up"] for d in ds), n)]

    DCOLS = ["Stock-days", "Next session's range, against the stock's usual", "Wider than usual",
             "At least one and a half times the usual", "Trend days", "Closed above the previous close"]
    cuts = [(0, 0.7, "Under 70% of the stock's usual range"), (0.7, 0.9, "70% to 90%"), (0.9, 1.1, "About the usual (90% to 110%)"),
            (1.1, 1.5, "110% to 150%"), (1.5, 99, "One and a half times the usual, or more")]
    out["atr_persist"] = dict(head=["Yesterday's range"] + DCOLS, n=len(have), rows=[
        drow(label, [d for d in have if a <= E(d)["prev_rel"] < b]) for a, b, label in cuts])

    # -- what follows a contraction ---------------------------------------
    narrow = lambda d: d.wclass == "narrow"
    out["atr_contract"] = dict(head=["The evening before"] + DCOLS, n=len(have), rows=[
        drow("Every day in the sample", have),
        drow("NR4: yesterday's range was the smallest of the last four days", [d for d in have if E(d)["nr4"]]),
        drow("NR7: the smallest of the last seven days", [d for d in have if E(d)["nr7"]]),
        drow("Inside day: yesterday stayed within the day before's high and low", [d for d in have if E(d)["inside"]]),
        drow("Contracting: the five-day average range is under 75% of the twenty-day", [d for d in have if E(d)["ratio"] <= 0.75]),
        drow("Expanding: the five-day average range is over 125% of the twenty-day", [d for d in have if E(d)["ratio"] >= 1.25]),
        drow("Narrow CPR today (Lesson 3.2)", [d for d in have if narrow(d)]),
        drow("NR7 and a narrow CPR together", [d for d in have if E(d)["nr7"] and narrow(d)])])

    # -- does the expansion come a little later? the next three sessions ---
    pos = {d.key: k for ds in by_sym.values() for k, d in enumerate(ds)}

    def within3(ds: List[Day]) -> List[Any]:
        ok = [d for d in ds if pos[d.key] + 2 < len(by_sym[d.sym])]
        nxt = lambda d: by_sym[d.sym][pos[d.key]:pos[d.key] + 3]
        wide = sum(any(x.range_pct / usual[x.sym] >= 1.5 for x in nxt(d)) for d in ok)
        trend = sum(any(x.trendiness >= 0.6 and x.range_pct >= usual[x.sym] for x in nxt(d)) for d in ok)
        return [len(ok), pc(wide, len(ok)), pc(trend, len(ok))]

    out["atr_next3"] = dict(head=["The evening before", "Stock-days", "A day of one and a half times the usual range within three sessions",
                                  "A trend day within three sessions"], n=len(have), rows=[
        ["Every day in the sample"] + within3(have),
        ["NR7"] + within3([d for d in have if E(d)["nr7"]]),
        ["Inside day"] + within3([d for d in have if E(d)["inside"]]),
        ["Contracting: five-day range under 75% of the twenty-day"] + within3([d for d in have if E(d)["ratio"] <= 0.75]),
        ["Expanding: over 125%"] + within3([d for d in have if E(d)["ratio"] >= 1.25])])

    # -- direction: against all fifty stocks on the same dates -------------
    by_date: Dict[str, List[Day]] = {}
    for d in have:
        by_date.setdefault(d.date, []).append(d)
    mkt = {date: mean(E(x)["up"] for x in ds) for date, ds in by_date.items()}

    def dirrow(label: str, ds: List[Day]) -> List[Any]:
        return [label, len(ds), len({d.date for d in ds}), pc(sum(E(d)["up"] for d in ds), len(ds)),
                f"{mean(mkt[d.date] for d in ds) * 100:.1f}%"]

    out["atr_dir"] = dict(head=["The evening before", "Stock-days", "Different dates", "Closed above the previous close",
                                "All fifty stocks on those same dates"], n=len(have), rows=[
        dirrow("Yesterday's range under 70% of the usual", [d for d in have if E(d)["prev_rel"] < 0.7]),
        dirrow("NR7", [d for d in have if E(d)["nr7"]]),
        dirrow("Inside day", [d for d in have if E(d)["inside"]]),
        dirrow("Yesterday's range one and a half times the usual, or more", [d for d in have if E(d)["prev_rel"] >= 1.5])])

    # -- the course's trades after a contraction ---------------------------
    T = [t for t in trades if day_of[id(t)].key in ev]
    te = lambda t: ev[day_of[id(t)].key]
    out["atr_trades"] = dict(head=["The trade was taken on a day after\u2026"] + X3.TCOLS, n=len(T), rows=[
        X3._trow("A contraction (five-day range under 75% of the twenty-day)", [t for t in T if te(t)["ratio"] <= 0.75]),
        X3._trow("Neither", [t for t in T if 0.75 < te(t)["ratio"] < 1.25]),
        X3._trow("An expansion (over 125%)", [t for t in T if te(t)["ratio"] >= 1.25]),
        X3._trow("An NR7 day", [t for t in T if te(t)["nr7"]]),
        X3._trow("An inside day", [t for t in T if te(t)["inside"]]),
        X3._trow("Neither an NR7 nor an inside day", [t for t in T if not te(t)["nr7"] and not te(t)["inside"]])])

    # -- the opening range against ADR -------------------------------------
    orw = {d.key: (max(d.h[:3]) - min(d.l[:3])) / adr[d.key] for d in days if d.key in adr and len(d.h) >= 3}
    full = lambda d: (d.high - d.low) / adr[d.key]
    rows = []
    for a, b, label in [(0, 0.2, "Under 20% of ADR"), (0.2, 0.3, "20% to 30%"), (0.3, 0.45, "30% to 45%"), (0.45, 99, "45% of ADR or more")]:
        ds = [d for d in days if d.key in orw and a <= orw[d.key] < b]
        rows.append([label, len(ds), pc(len(ds), len(orw)), x100(median(full(d) for d in ds)),
                     pc(sum(full(d) >= 1 for d in ds), len(ds)),
                     pc(sum(d.trendiness >= 0.6 and d.range_pct >= usual[d.sym] for d in ds), len(ds))])
    out["or_width"] = dict(head=["Range of the first 15 minutes", "Stock-days", "Share", "The whole day's range, as a share of ADR",
                                 "Days that covered a full ADR", "Trend days"], n=len(orw), rows=rows)
    for e in ev.values():
        e["R"] = R
    return out, ev


def pick_atr(days: List[Day], trades: List[Dict[str, Any]], day_of: Dict[int, Day], ctx: Dict[str, Dict[str, Any]],
             frames: Dict[str, Dict[str, Any]], ev: Dict[str, Dict[str, Any]], avoid: set
             ) -> Tuple[Dict[str, Dict[str, Any]], Dict[str, Dict[str, Any]]]:
    """(session examples, daily-chart files): an NR7 that expanded, one that did not, and two breakouts
    told apart by the size of their signal candle."""
    tk = X3._Taker(avoid)
    daily: Dict[str, Dict[str, Any]] = {}

    def with_daily(key: str, d: Optional[Day]) -> None:
        if d is None:
            return
        c, f = ctx[d.key], frames[d.sym]
        j = X3.daily_json(key, d.sym, d.date, c, f)
        a = max(0, c["p"] - X3.DAILY_SHOWN)
        R = ev[d.key]["R"][d.sym]
        j["atr"] = [r2(R["atr"][k]) if R["atr"][k] is not None else None for k in range(a, c["p"])]
        j["marks"] = [dict(i=len(j["c"]) - 1, text="NR7", pos="above")]
        tk.ex[key].update(rel=round(ev[d.key]["rel"], 2), ratio=round(ev[d.key]["ratio"], 2), atr=r2(ev[d.key]["atr"]),
                          prev_range=r2(d.prev_high - d.prev_low), range=r2(d.high - d.low))
        daily[key] = j

    nr7 = [d for d in days if d.key in ev and ev[d.key]["nr7"] and ev[d.key]["calm"] and abs(d.gap_pct) < 0.6]
    with_daily("atr_go", tk.take("atr_go", [(-abs(ev[d.key]["rel"] - 1.9), d, {}) for d in nr7
                                            if ev[d.key]["rel"] >= 1.6 and ev[d.key]["trend"]]))
    with_daily("atr_dud", tk.take("atr_dud", [(-abs(ev[d.key]["rel"] - 0.6), d, {}) for d in nr7
                                              if ev[d.key]["rel"] <= 0.7]))

    wide, small = [], []
    for t in trades:
        d, i, o = day_of[id(t)], t["i"], t["out"]
        base = recent_range(d, i)
        if t["kind"] not in ("r1_break", "cpr_break") or not base or abs(d.gap_pct) >= 1.0 or t["risk_pct"] < 0.2 or i < 6:
            continue
        size = (d.h[i] - d.l[i]) / base
        extra = dict(dir=t["dir"], trade=X3._shape(t, out=o), size=round(size, 2), base=r2(base),
                     sig=r2(d.h[i] - d.l[i]), rvol=t.get("rvol"))
        if size >= 2.0 and o["how"] == "stop" and o["exit_i"] - i >= 2:
            wide.append((-abs(size - 2.6), d, extra))
        if size <= 1.0 and (t.get("rvol") or 0) >= 1.5 and o["how"] == "target" and 1.5 <= t["rr"] <= 4:
            small.append(((10.0 if t["grade"] in ("A", "B") else 0.0) - abs(size - 0.8), d, extra))
    tk.take("rng_wide", wide)
    tk.take("rng_small", small)
    return tk.ex, daily


# ---------------------------------------------------------------------------
# Intraday: the size of the signal candle and of the candles before it
# ---------------------------------------------------------------------------
def recent_range(d: Day, i: int, n: int = 14) -> Optional[float]:
    """Average high-to-low of up to `n` candles before candle i, today only (at least three)."""
    a = max(0, i - n)
    if i - a < 3:
        return None
    return mean(d.h[k] - d.l[k] for k in range(a, i))


def study_range(days: List[Day], trades: List[Dict[str, Any]], day_of: Dict[int, Day]) -> Dict[str, Dict[str, Any]]:
    out: Dict[str, Dict[str, Any]] = {}

    def row(label: str, ts: List[Dict[str, Any]]) -> List[Any]:
        n = len(ts)
        if not n:
            return [label, 0, "\u2013", "\u2013", "\u2013", "\u2013", "\u2013"]
        return [label, n, f"{median(t['rr'] for t in ts):.1f}", pc(sum(t["out"]["r"] > 0 for t in ts), n),
                pc(sum(t["out"]["how"] == "stop" for t in ts), n),
                rr(mean(t["out"]["r"] for t in ts)), rr(mean(t["out"]["r_net"] for t in ts))]

    COLS = ["Trades", "Typical reward-to-risk", "Win rate", "Stopped out", "Per trade, before costs", "Per trade, after costs"]

    # the signal candle against the candles before it
    size: Dict[int, float] = {}
    for t in trades:
        d, i = day_of[id(t)], t["i"]
        base = recent_range(d, i)
        if base and base > 0:
            size[id(t)] = (d.h[i] - d.l[i]) / base
    brk = [t for t in trades if t["kind"] in ("r1_break", "cpr_break") and id(t) in size]
    cuts = [(0, 0.75, "Smaller than the recent candles (under 75% of their average)"), (0.75, 1.25, "About the same"),
            (1.25, 2.0, "Wider: 1.25 to 2 times the average"), (2.0, 99, "An expansion candle: twice the average or more")]
    out["rng_signal"] = dict(head=["Breakouts: the signal candle's range, against the 14 candles before it"] + COLS,
                             n=len(brk), rows=[row(label, [t for t in brk if a <= size[id(t)] < b]) for a, b, label in cuts])

    # a wide candle with volume: the usual "confirmed breakout"
    vol = lambda t: (t.get("rvol") or 0) >= 1.5
    wide = lambda t: size[id(t)] >= 1.25
    out["rng_combo"] = dict(head=["Breakouts: range and volume of the signal candle"] + COLS, n=len(brk), rows=[
        row("Wide candle and high volume (1.5 times normal or more)", [t for t in brk if wide(t) and vol(t)]),
        row("Wide candle, ordinary volume", [t for t in brk if wide(t) and not vol(t)]),
        row("Ordinary candle, high volume", [t for t in brk if not wide(t) and vol(t)]),
        row("Neither", [t for t in brk if not wide(t) and not vol(t)])])

    # quiet or busy for the time of day: the six candles before the signal against the stock's own norm at that clock time
    def six(d: Day, i: int) -> Optional[float]:
        a = max(0, i - 6)
        return mean((d.h[k] - d.l[k]) / d.c[k] for k in range(a, i)) if i - a >= 3 else None

    norm: Dict[Tuple[str, int], float] = {}
    pool: Dict[Tuple[str, int], List[float]] = {}
    for d in days:
        for i in range(3, len(d.t)):
            v = six(d, i)
            if v:
                pool.setdefault((d.sym, i), []).append(v)
    for k, vs in pool.items():
        norm[k] = median(vs)
    busy: Dict[int, float] = {}
    for t in trades:
        d, i = day_of[id(t)], t["i"]
        v = six(d, i)
        if v and norm.get((d.sym, i)):
            busy[id(t)] = v / norm[(d.sym, i)]
    T = [t for t in trades if id(t) in busy]
    cuts = [(0, 0.75, "Quiet for the time of day (under 75% of the stock's norm)"), (0.75, 1.25, "About normal"),
            (1.25, 2.0, "Busy: 1.25 to 2 times the norm"), (2.0, 99, "Very busy: twice the norm or more")]
    out["rng_busy"] = dict(head=["All triggers: the six candles before the signal"] + COLS, n=len(T),
                           rows=[row(label, [t for t in T if a <= busy[id(t)] < b]) for a, b, label in cuts])
    B = [t for t in T if t["kind"] in ("r1_break", "cpr_break")]
    out["rng_squeeze"] = dict(head=["Breakouts only: the six candles before the signal"] + COLS, n=len(B),
                              rows=[row(label, [t for t in B if a <= busy[id(t)] < b]) for a, b, label in cuts])
    return out
