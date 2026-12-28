"""
Learn portal — the studies behind Parts 14 to 17.

    study_room       Part 15: the average daily range (ADR), how much of it is
                     used by the clock, and trades sorted by the room and the
                     stop size measured against it.
    study_mistakes   Part 14: what each mistake tag in the paper journal cost
                     when it was applied mechanically to the course's trades.
    study_execution  Part 16: stops that are jumped, limit entries that miss,
                     the last minutes before square-off, ex-dividend days.
    tax_example      Part 17: the course's A and B trades turned into the
                     figures a return asks for (turnover is not value traded).
    pick_clinic      Real sessions with one planted error each (Part 14) and
                     three room examples (Part 15).

Everything is counted the same way as plutus.learn.build. ADR here is the mean
high-to-low range of the previous ten daily candles, in rupees.
"""
from __future__ import annotations

import math
from collections import defaultdict
from pathlib import Path
from statistics import mean, median
from typing import Any, Callable, Dict, List, Optional, Tuple

from plutus.learn.build import (
    LAST_ENTRY, MAX_POSITION_RS, RISK_RS, Day, _buf, _idx_at_or_before, _pct, _read,
    evaluate, find_trigger, r2, simulate,
)

ADR_DAYS = 10
pc = lambda a, b: f"{_pct(a, b)}%" if b else "\u2013"
rr = lambda x: f"{x:+.2f}R".replace("-", "\u2212")
at = _idx_at_or_before
MANDATORY = ("with_trend", "daily_side", "zone_ok", "rr", "time", "vwap")


def _q(xs: List[float], q: float) -> float:
    s = sorted(xs)
    return s[min(len(s) - 1, int(q * len(s)))] if s else 0.0


def _qty(risk: float, price: float) -> int:
    return min(math.floor(RISK_RS / risk), math.floor(MAX_POSITION_RS / price)) if risk > 0 else 0


def _bucket(x: float, edges: List[float]) -> int:
    for k, e in enumerate(edges):
        if x < e:
            return k
    return len(edges)


# ---------------------------------------------------------------------------
# Daily data: ADR and ex-dividend dates
# ---------------------------------------------------------------------------
def daily_facts(raw: Path, symbols: List[str]) -> Tuple[Dict[str, float], List[Tuple[str, str, float]]]:
    """({sym|date: ADR in rupees}, [(sym, date, dividend as % of price)])."""
    adr: Dict[str, float] = {}
    exdiv: List[Tuple[str, str, float]] = []
    for sym in symbols:
        _, d1 = _read(raw, sym)
        if d1 is None:
            continue
        rng = (d1.High - d1.Low).rolling(ADR_DAYS).mean().shift(1)
        for ts, v in rng.items():
            if v == v:      # not NaN
                adr[f"{sym}|{ts.date().isoformat()}"] = float(v)
        if "Adj Close" in d1.columns:
            ratio = d1["Adj Close"] / d1.Close
            prev = ratio.shift(1)
            for ts, (a, b) in zip(ratio.index, zip(prev, ratio)):
                if a == a and b > 0 and 1 - a / b > 0.0005:
                    exdiv.append((sym, ts.date().isoformat(), round((1 - a / b) * 100, 2)))
    return adr, exdiv


def _used(d: Day, i: int, adr: float) -> float:
    return (max(d.h[:i + 1]) - min(d.l[:i + 1])) / adr


def _stat(rows: List[Dict[str, Any]]) -> Tuple[int, str, str, str]:
    """(n, win rate, per trade before costs, per trade after costs) for outcome dicts with r / r_net."""
    n = len(rows)
    if not n:
        return 0, "\u2013", "\u2013", "\u2013"
    return (n, pc(sum(1 for o in rows if o["r"] > 0), n), rr(mean(o["r"] for o in rows)),
            rr(mean(o["r_net"] for o in rows)))


# ---------------------------------------------------------------------------
# Part 15 — volatility and room
# ---------------------------------------------------------------------------
def study_room(days: List[Day], trades: List[Dict[str, Any]], day_of: Dict[int, Day],
               adr: Dict[str, float]) -> Dict[str, Dict[str, Any]]:
    out: Dict[str, Dict[str, Any]] = {}
    have = [d for d in days if d.key in adr]

    # -- how big the ADR is, by stock -----------------------------------
    by_sym: Dict[str, List[float]] = defaultdict(list)
    for d in have:
        by_sym[d.sym].append(adr[d.key] / d.prev_close * 100)
    med = sorted((median(v), s) for s, v in by_sym.items())
    allp = [x for v in by_sym.values() for x in v]
    span = lambda part: f"{part[0][0]:.1f}% to {part[-1][0]:.1f}%"
    names = lambda part: ", ".join(s for _, s in part)
    out["adr_stocks"] = dict(
        head=["Stocks", "Typical ADR, as a share of price", "On a \u20b91,000 share"],
        rows=[[f"Quietest five ({names(med[:5])})", span(med[:5]), f"\u20b9{med[0][0] * 10:.0f} to \u20b9{med[4][0] * 10:.0f}"],
              ["Middle of the fifty", f"{median(allp):.1f}%", f"\u20b9{median(allp) * 10:.0f}"],
              [f"Most volatile five ({names(med[-5:])})", span(med[-5:]), f"\u20b9{med[-5][0] * 10:.0f} to \u20b9{med[-1][0] * 10:.0f}"]],
        n=len(have), low=round(_q(allp, 0.1), 2), high=round(_q(allp, 0.9), 2))

    # -- today's range against the ADR ----------------------------------
    rel = [(d.high - d.low) / adr[d.key] for d in have]
    edges = [0.6, 0.8, 1.0, 1.25, 1.5]
    labels = ["Under 60% of ADR", "60% to 80%", "80% to 100%", "100% to 125%", "125% to 150%", "150% or more"]
    cnt = [0] * 6
    for x in rel:
        cnt[_bucket(x, edges)] += 1
    out["adr_day"] = dict(head=["The day's full range", "Stock-days", "Share"],
                          rows=[[labels[k], cnt[k], pc(cnt[k], len(rel))] for k in range(6)],
                          n=len(rel), median=round(median(rel), 2), over=_pct(sum(1 for x in rel if x >= 1), len(rel)))

    # -- how much is used by the clock ----------------------------------
    rows = []
    for hhmm, label in (("09:25", "09:30"), ("09:55", "10:00"), ("10:25", "10:30"), ("10:55", "11:00"),
                        ("11:55", "12:00"), ("12:55", "13:00"), ("13:55", "14:00"), ("14:25", "14:30")):
        used, share = [], []
        for d in have:
            i = at(d.t, hhmm)
            so_far = max(d.h[:i + 1]) - min(d.l[:i + 1])
            used.append(so_far / adr[d.key])
            share.append(so_far / (d.high - d.low) if d.high > d.low else 1.0)
        rows.append([label, f"{median(used) * 100:.0f}%", pc(sum(1 for x in used if x >= 1), len(used)),
                     f"{median(share) * 100:.0f}%"])
    out["adr_clock"] = dict(head=["By this time", "ADR already covered (typical day)", "Days that had already covered a full ADR",
                                  "Share of the day's final range already made"], rows=rows, n=len(have))

    # -- trades, by the room at entry -----------------------------------
    tr = []
    for t in trades:
        d = day_of[id(t)]
        a = adr.get(d.key)
        if not a:
            continue
        i, s = t["i"], t["dir"]
        hi, lo = max(d.h[:i + 1]), min(d.l[:i + 1])
        tgt = t["target"]
        noise = mean(d.h[k] - d.l[k] for k in range(max(0, i - 5), i + 1))
        tr.append(dict(t=t, o=t["out"], used=(hi - lo) / a, proj=(max(hi, tgt) - min(lo, tgt)) / a,
                       stop_adr=t["risk"] / a, stop_noise=t["risk"] / noise if noise > 0 else 99.0, s=s))

    def table(key: str, field: str, edges: List[float], labels: List[str], head0: str, extra: str = "") -> None:
        rws = []
        for k in range(len(labels)):
            g = [x for x in tr if _bucket(x[field], edges) == k]
            n, win, b, a2 = _stat([x["o"] for x in g])
            row = [labels[k], n, win]
            if extra == "target":
                row.append(pc(sum(1 for x in g if x["o"]["how"] == "target"), n))
            if extra == "stop":
                row.append(pc(sum(1 for x in g if x["o"]["how"] == "stop"), n))
            row += [b]
            if extra == "stop":
                row.append(f"{mean(x['o']['cost_r'] for x in g):.2f}R" if g else "\u2013")
            row.append(a2)
            rws.append(row)
        head = [head0, "Trades", "Win rate"]
        if extra == "target":
            head.append("Reached the target")
        if extra == "stop":
            head.append("Stopped out")
        head.append("Per trade, before costs")
        if extra == "stop":
            head.append("Costs")
        head.append("Per trade, after costs")
        out[key] = dict(head=head, rows=rws, n=len(tr))

    table("adr_room", "used", [0.4, 0.6, 0.8, 1.0],
          ["Under 40% of ADR used", "40% to 60%", "60% to 80%", "80% to 100%", "A full ADR or more already used"],
          "Range already covered at entry", "target")
    table("adr_target", "proj", [0.8, 1.0, 1.3, 1.6],
          ["Under 0.8 of an ADR", "0.8 to 1.0", "1.0 to 1.3", "1.3 to 1.6", "More than 1.6 ADRs"],
          "Day's range needed for the target to be hit", "target")
    table("adr_stop", "stop_adr", [0.05, 0.10, 0.15, 0.25],
          ["Under 5% of ADR", "5% to 10%", "10% to 15%", "15% to 25%", "25% of ADR or more"],
          "Stop distance", "stop")
    table("stop_noise", "stop_noise", [1.0, 1.5, 2.5, 4.0],
          ["Smaller than one recent candle", "1 to 1.5 candles", "1.5 to 2.5 candles", "2.5 to 4 candles", "4 candles or more"],
          "Stop distance against the last six candles' average range", "stop")

    # -- candle size by the clock ---------------------------------------
    slots = [("09:15", "09:15", "The 09:15 candle"), ("09:20", "09:25", "09:20 and 09:25"), ("09:30", "09:55", "09:30 to 10:00"),
             ("10:00", "10:55", "10:00 to 11:00"), ("11:00", "13:25", "11:00 to 13:30"), ("13:30", "14:55", "13:30 to 15:00"),
             ("15:00", "15:25", "15:00 to 15:30")]
    rows = []
    for lo, hi, label in slots:
        px, av = [], []
        for d in have:
            for k, tt in enumerate(d.t):
                if lo <= tt <= hi:
                    px.append((d.h[k] - d.l[k]) / d.c[k] * 100)
                    av.append((d.h[k] - d.l[k]) / adr[d.key] * 100)
        rows.append([label, f"{median(px):.2f}%", f"{median(av):.0f}%"])
    out["candle_clock"] = dict(head=["Candles", "Typical high-to-low of one candle, as a share of price", "As a share of ADR"],
                               rows=rows, n=len(have))

    # -- once a full ADR is done ----------------------------------------
    ev = []
    for d in have:
        a = adr[d.key]
        for i in range(at(d.t, "09:30"), at(d.t, LAST_ENTRY) + 1):
            if _used(d, i, a) >= 1.0:
                up = d.h[i] >= max(d.h[:i + 1])
                dn = d.l[i] <= min(d.l[:i + 1])
                if up != dn:
                    s = 1 if up else -1
                    ext0 = d.h[i] if s > 0 else d.l[i]
                    rest_ext = max(d.h[i:]) if s > 0 else min(d.l[i:])
                    ev.append(dict(t=d.t[i], on=(d.close - d.c[i]) * s > 0, mv=(d.close - d.c[i]) * s / d.c[i] * 100,
                                   more=(rest_ext - ext0) * s / a))
                break
    rows = []
    for lo, hi, label in (("09:30", "10:55", "Before 11:00"), ("11:00", "12:55", "11:00 to 13:00"), ("13:00", "14:30", "13:00 to 14:30"),
                          ("09:30", "14:30", "All of them")):
        g = [e for e in ev if lo <= e["t"] <= hi]
        rows.append([label, len(g), pc(sum(1 for e in g if e["on"]), len(g)),
                     f"{mean(e['mv'] for e in g):+.2f}%".replace("-", "\u2212") if g else "\u2013",
                     f"{median(e['more'] for e in g) * 100:.0f}%" if g else "\u2013",
                     pc(sum(1 for e in g if e["more"] >= 0.25), len(g))])
    out["adr_after"] = dict(head=["Full ADR first reached", "Stock-days", "Closed further the same way", "Average move from there to the close",
                                  "Further extension of the extreme (typical, as a share of ADR)", "Extended by a quarter of an ADR or more"],
                            rows=rows, n=len(ev), days=len(have))
    return out


# ---------------------------------------------------------------------------
# Part 14 — what each mistake cost
# ---------------------------------------------------------------------------
def _rupee(d: Day, i: int, s: int, entry: float, stop: float, target: float, qty: int, unit: float,
           ) -> Optional[Dict[str, Any]]:
    """Simulate with a fixed quantity; r and r_net are in units of `unit` rupees per share (the planned risk)."""
    if qty < 1 or (entry - stop) * s <= 0:
        return None
    o = simulate(d, dict(i=i, dir=s, entry=entry, stop=r2(stop), target=r2(target), qty=qty))
    o["r"] = round(o["pnl"] / (qty * unit), 2)
    o["r_net"] = round(o["net"] / (qty * unit), 2)
    return o


def chase_entry(d: Day, t: Dict[str, Any], k: int, tight: bool = False,
                ) -> Optional[Tuple[Dict[str, Any], float, float]]:
    """The same trade entered k candles late, sized afresh on the new risk: (outcome, rr, run in R).
    `tight` pulls the stop up under (or down over) the late candle instead of keeping the planned one."""
    i, s, j = t["i"], t["dir"], t["i"] + k
    if j >= len(d.t) or d.t[j] > LAST_ENTRY or t["out"]["exit_i"] <= j:
        return None
    c = d.c[j]
    stop = t["stop"]
    if tight:
        stop = r2((d.l[j] - _buf(c)) if s > 0 else (d.h[j] + _buf(c)))
    risk, reward = (c - stop) * s, (t["target"] - c) * s
    if risk <= 0 or reward <= 0:
        return None
    qty = _qty(risk, c)
    if qty < 1:
        return None
    o = simulate(d, dict(i=j, dir=s, entry=c, stop=stop, target=t["target"], qty=qty))
    return o, reward / risk, (c - t["entry"]) * s / t["risk"]


def flip_trade(d: Day, t: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """The revenge flip: reverse at the close of the candle that hit the stop, stop beyond that candle, 2R target."""
    o = t["out"]
    j, s = o["exit_i"], -t["dir"]
    if o["how"] != "stop" or d.t[j] > LAST_ENTRY:
        return None
    c = d.c[j]
    stop = (d.h[j] + _buf(c)) if s < 0 else (d.l[j] - _buf(c))
    risk = (c - stop) * s
    qty = _qty(risk, c)
    if risk <= 0 or qty < 1:
        return None
    ev = dict(i=j, dir=s, entry=c, stop=r2(stop), target=r2(c + 2 * risk * s), qty=qty, risk=r2(risk), rr=2.0)
    ev["out"] = simulate(d, ev)
    return ev


def window_trades(days: List[Day], first: str, last: str) -> List[Tuple[Day, Dict[str, Any]]]:
    out = []
    for d in days:
        trig = find_trigger(d, first, last)
        if not trig:
            continue
        ev = evaluate(d, *trig)
        if not ev or ev["qty"] < 1:
            continue
        ev["out"] = simulate(d, ev)
        out.append((d, ev))
    return out


def study_mistakes(days: List[Day], trades: List[Dict[str, Any]], day_of: Dict[int, Day]) -> Dict[str, Dict[str, Any]]:
    out: Dict[str, Dict[str, Any]] = {}
    base = [t["out"] for t in trades]
    n0, win0, b0, a0 = _stat(base)

    # -- chasing --------------------------------------------------------
    rows = [["On the signal candle's close (the rule)", n0, f"{median(t['rr'] for t in trades):.1f}", win0, b0, a0, "\u2013"]]
    chased: List[Dict[str, Any]] = []
    chased_rr: List[float] = []
    chased_base: List[Dict[str, Any]] = []
    chased_base_rr: List[float] = []
    tight: List[Dict[str, Any]] = []
    tight_rr: List[float] = []
    for k, label in ((1, "One candle late"), (2, "Two candles late"), (3, "Three candles late"), (6, "Half an hour late")):
        got, rrs, same = [], [], []
        for t in trades:
            r = chase_entry(day_of[id(t)], t, k)
            if not r:
                continue
            got.append(r[0])
            rrs.append(r[1])
            same.append(t["out"])
            if k in (2, 3) and r[2] >= 0.5:
                chased.append(r[0])
                chased_rr.append(r[1])
                chased_base.append(t["out"])
                chased_base_rr.append(t["rr"])
                tr = chase_entry(day_of[id(t)], t, k, tight=True)
                if tr:
                    tight.append(tr[0])
                    tight_rr.append(tr[1])
        n, win, b, a = _stat(got)
        rows.append([label, n, f"{median(rrs):.1f}", win, pc(sum(1 for o in got if o["how"] == "stop"), n), b, a])
    rows[0].insert(4, pc(sum(1 for o in base if o["how"] == "stop"), n0))
    rows[0].pop()
    n, win, b, a = _stat(chased)
    rows.append(["Chased: two or three candles late, after a run of half the risk or more, planned stop kept", n,
                 f"{median(chased_rr):.1f}", win, pc(sum(1 for o in chased if o["how"] == "stop"), n), b, a])
    chase_row = (n, win, a)
    n, win, b, a = _stat(tight)
    on_time = _stat(chased_base)
    rows.append(["The same chase, with the stop pulled up behind the latest candle", n, f"{median(tight_rr):.1f}", win,
                 pc(sum(1 for o in tight if o["how"] == "stop"), n), b, a])
    rows.append(["Those same signals, taken on the signal candle's close", on_time[0], f"{median(chased_base_rr):.1f}",
                 on_time[1], pc(sum(1 for o in chased_base if o["how"] == "stop"), on_time[0]), on_time[2], on_time[3]])
    out["mis_chase"] = dict(head=["Entry", "Trades", "Typical reward-to-risk", "Win rate", "Stopped out",
                                  "Per trade, before costs", "Per trade, after costs"], rows=rows)

    # -- the stop -------------------------------------------------------
    def policy(mult: Optional[float], half: bool = False) -> List[Dict[str, Any]]:
        res = []
        for t in trades:
            d, s = day_of[id(t)], t["dir"]
            if half:        # take the profit at +0.5R
                o = _rupee(d, t["i"], s, t["entry"], t["stop"], t["entry"] + 0.5 * t["risk"] * s, t["qty"], t["risk"])
            else:
                stop = t["entry"] - (mult if mult else 500) * t["risk"] * s
                o = _rupee(d, t["i"], s, t["entry"], max(stop, 0.05) if s > 0 else stop, t["target"], t["qty"], t["risk"])
            if o:
                res.append(o)
        return res

    def stop_row(label: str, res: List[Dict[str, Any]]) -> List[Any]:
        n, win, b, a = _stat(res)
        worst = min(o["r"] for o in res)
        return [label, win, b, a, rr(worst), pc(sum(1 for o in res if o["r"] <= -1.5), n)]

    wide, none, early = policy(2.0), policy(None), policy(None, half=True)
    out["mis_stop"] = dict(
        head=["What was done with the stop", "Win rate", "Per trade, before costs", "Per trade, after costs", "Worst single trade",
              "Trades that lost 1.5R or more"],
        rows=[stop_row("Left where it was planned (the rule)", [dict(o) for o in base]),
              stop_row("Moved twice as far away", wide),
              stop_row("Removed: held to the target or 15:10", none)], n=n0)

    # -- time of day ----------------------------------------------------
    def trow(label: str, got: List[Dict[str, Any]]) -> List[Any]:
        n, win, b, a = _stat(got)
        return [label, n, win, pc(sum(1 for o in got if o["how"] == "stop"), n), b,
                f"{mean(o['cost_r'] for o in got):.2f}R" if got else "\u2013", a]

    early_w = [e["out"] for _, e in window_trades(days, "09:20", "09:25")]
    late_w = [e["out"] for _, e in window_trades(days, "14:35", "15:00")]
    out["mis_time"] = dict(head=["First trigger of the day came at", "Trades", "Win rate", "Stopped out", "Per trade, before costs",
                                 "Costs", "Per trade, after costs"],
                           rows=[trow("09:20 or 09:25 (before the course allows)", early_w),
                                 trow("09:30 to 14:30 (the course's window)", base),
                                 trow("14:35 to 15:00 (after the last entry time)", late_w)])

    # -- the revenge flip -----------------------------------------------
    flips = [f["out"] for f in (flip_trade(day_of[id(t)], t) for t in trades) if f]

    # -- one table: every tag that can be measured ----------------------
    def split(test: Callable[[Dict[str, Any]], bool]) -> Tuple[List[Any], str]:
        bad = [t["out"] for t in trades if test(t)]
        good = [t["out"] for t in trades if not test(t)]
        n, win, _, a = _stat(bad)
        return [n, win, a], _stat(good)[3]

    rows = []

    def add(tag: str, how: str, bad: List[Any], good: str, what: str) -> None:
        rows.append([tag, how, *bad, f"{good} {what}"])

    add("Entered without confirmation", "Entry on the wrong side of VWAP", *split(lambda t: not t["checks"]["vwap"]),
        "with VWAP on the trade's side")
    add("Against the daily CPR", "Long below the CPR or short above it", *split(lambda t: not t["checks"]["daily_side"]),
        "on the CPR's side")
    add("Against the higher timeframe", "Against the weekly CPR", *split(lambda t: t["checks"]["weekly"] < 0),
        "with the weekly CPR, or inside it")
    add("Reward under 1.5\u00d7 risk", "Next level less than 1.5 times the stop distance away",
        *split(lambda t: not t["checks"]["rr"]), "with 1.5 times or more")
    n, win, _, a = _stat(early_w)
    add("Traded the first 15 minutes", "Trigger at 09:20 or 09:25", [n, win, a], a0, "from 09:30 to 14:30")
    n, win, _, a = _stat(late_w)
    add("Late entry after 14:30", "Trigger between 14:35 and 15:00", [n, win, a], a0, "from 09:30 to 14:30")
    add("Chased the move", "Two or three candles late after a run of half the risk, stop pulled up behind the latest candle",
        [len(tight), _stat(tight)[1], _stat(tight)[3]], on_time[3], "for the same signals taken on time")
    n, win, _, a = _stat(wide)
    add("Moved the stop", "Stop moved twice as far away", [n, win, a], a0, "with the stop left alone")
    n, win, _, a = _stat(none)
    add("No stop planned", "No stop: held to the target or 15:10", [n, win, a], a0, "with the planned stop")
    n, win, _, a = _stat(early)
    add("Exited early out of fear", "Whole position closed at +0.5R", [n, win, a], a0, "held to the stop or the target")
    n, win, _, a = _stat(flips)
    add("Revenge trade", "Reversed at once after a stop, 2R target", [n, win, a], "0R", "for standing aside")
    out["mis_cost"] = dict(head=["Journal tag", "Measured as", "Trades", "Win rate", "Per trade, after costs",
                                 "Compared with"], rows=rows, n=n0)
    return out


# ---------------------------------------------------------------------------
# Part 16 — execution
# ---------------------------------------------------------------------------
def study_execution(days: List[Day], trades: List[Dict[str, Any]], day_of: Dict[int, Day],
                    exdiv: List[Tuple[str, str, float]]) -> Dict[str, Dict[str, Any]]:
    out: Dict[str, Dict[str, Any]] = {}

    # -- the candle that hit the stop -----------------------------------
    gap, past_r, past_pct = 0, [], []
    stopped = [t for t in trades if t["out"]["how"] == "stop"]
    for t in stopped:
        d, s, j = day_of[id(t)], t["dir"], t["out"]["exit_i"]
        if (d.o[j] - t["stop"]) * s < 0:
            gap += 1
        ext = d.l[j] if s > 0 else d.h[j]
        past = (t["stop"] - ext) * s
        past_r.append(past / t["risk"])
        past_pct.append(past / t["stop"] * 100)
    n = len(stopped)
    out["exec_stop"] = dict(
        head=["In the 5-minute candle that hit the stop", "Result"],
        rows=[["Stopped trades looked at", n],
              ["The candle opened already beyond the stop price", pc(gap, n)],
              ["How far past the stop that candle traded, typical", f"{median(past_r):.2f}R ({median(past_pct):.2f}% of price)"],
              ["One stopped trade in four traded at least this far past", f"{_q(past_r, 0.75):.2f}R"],
              ["One in ten traded at least this far past", f"{_q(past_r, 0.9):.2f}R"]], n=n)

    # -- a limit order at the signal close ------------------------------
    def limit(k: int) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
        hit, miss = [], []
        for t in trades:
            d, s, i = day_of[id(t)], t["dir"], t["i"]
            tick = 0.05
            back = any(((d.l[j] <= t["entry"] - tick) if s > 0 else (d.h[j] >= t["entry"] + tick))
                       for j in range(i + 1, min(len(d.t), i + 1 + k)))
            (hit if back else miss).append(t["out"])
        return hit, miss

    rows = []
    for k, label in ((1, "the next candle"), (3, "the next three candles")):
        hit, miss = limit(k)
        nh, wh, bh, _ = _stat(hit)
        nm, wm, bm, _ = _stat(miss)
        rows.append([f"Filled within {label}", nh, pc(nh, nh + nm), wh, bh])
        rows.append([f"Not filled within {label}", nm, pc(nm, nh + nm), wm, bm])
    out["exec_limit"] = dict(head=["A limit order left at the signal candle's closing price", "Trades", "Share", "Win rate of those trades",
                                   "Per trade, before costs"], rows=rows, n=len(trades))

    # -- entering at the next candle's open -----------------------------
    slip_r, slip_pct, worse = [], [], 0
    for t in trades:
        d, s, i = day_of[id(t)], t["dir"], t["i"]
        if i + 1 >= len(d.t):
            continue
        x = (d.o[i + 1] - t["entry"]) * s
        slip_r.append(x / t["risk"])
        slip_pct.append(abs(x) / t["entry"] * 100)
        worse += x > 0
    out["exec_open"] = dict(
        head=["Next candle's open against the signal candle's close", "Result"],
        rows=[["Typical gap between the two prices", f"{median(slip_pct):.3f}% of price"],
              ["Opened at a worse price for the trade", pc(worse, len(slip_r))],
              ["Average effect on the entry", rr(-mean(slip_r))],
              ["One trade in ten: entry worse by at least", f"{_q(slip_r, 0.9):.2f}R"]], n=len(slip_r))

    # -- the last minutes -----------------------------------------------
    diffs = []
    for t in trades:
        if t["out"]["how"] != "time":
            continue
        d, s = day_of[id(t)], t["dir"]
        j = at(d.t, "15:15")
        if d.t[j] != "15:15":
            continue
        diffs.append((d.c[j] - t["out"]["exit"]) * s / t["risk"])
    out["exec_last"] = dict(
        head=["Open trades held from 15:10 to 15:20", "Result"],
        rows=[["Trades still open at 15:10", len(diffs)],
              ["Average change over those ten minutes", rr(mean(diffs))],
              ["Got worse", pc(sum(1 for x in diffs if x < 0), len(diffs))],
              ["Typical size of the change, either way", f"{median(abs(x) for x in diffs):.2f}R"],
              ["One in ten moved by at least", f"{_q([abs(x) for x in diffs], 0.9):.2f}R"]], n=len(diffs))

    # -- ex-dividend days -----------------------------------------------
    keys = {d.key: d for d in days}
    found = [(s, dt, p) for s, dt, p in exdiv if f"{s}|{dt}" in keys]
    risks = [t["risk_pct"] for t in trades]
    if found:
        ps = [p for _, _, p in found]
        out["exec_exdiv"] = dict(
            head=["Ex-dividend days in the sample", "Result"],
            rows=[["Stock-days that were ex-dividend", f"{len(found)} of {len(days)}"],
                  ["Typical dividend, as a share of price", f"{median(ps):.2f}%"],
                  ["Largest", f"{max(ps):.2f}%"],
                  ["Dividends larger than the course's typical stop distance", pc(sum(1 for p in ps if p > median(risks)), len(ps))],
                  ["The course's typical stop distance, for comparison", f"{median(risks):.2f}%"]],
            n=len(found), top=sorted(found, key=lambda x: -x[2])[:6])
    return out


# ---------------------------------------------------------------------------
# Part 17 — a worked set of figures
# ---------------------------------------------------------------------------
def tax_example(trades: List[Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
    ab = [t for t in trades if t["grade"] in ("A", "B")]
    def inr(x: float) -> str:
        """Rupees with Indian digit grouping: 1,86,75,539."""
        digits = f"{abs(x):.0f}"
        head, tail = digits[:-3], digits[-3:]
        parts = []
        while len(head) > 2:
            parts.insert(0, head[-2:])
            head = head[:-2]
        if head:
            parts.insert(0, head)
        return ("\u2212" if x < 0 else "") + "\u20b9" + ",".join(parts + [tail])

    wins = sum(t["out"]["pnl"] for t in ab if t["out"]["pnl"] > 0)
    losses = sum(t["out"]["pnl"] for t in ab if t["out"]["pnl"] < 0)
    cost = sum(t["out"]["cost"] for t in ab)
    value = sum(t["qty"] * (t["entry"] + t["out"]["exit"]) for t in ab)
    return {"tax_example": dict(
        head=["The course's A and B trades, as one set of accounts", "Amount"],
        rows=[["Trades", len(ab)],
              ["Value of all buys and sells added together", inr(value)],
              ["Total of the profitable trades", inr(wins)],
              ["Total of the losing trades", inr(losses)],
              ["Profit or loss before charges", inr(wins + losses)],
              ["Turnover as counted for intraday trades: profits and losses added without their signs", inr(wins - losses)],
              ["Charges: brokerage, STT, exchange, SEBI, stamp duty and GST", inr(cost)],
              ["Profit or loss after charges", inr(wins + losses - cost)]],
        n=len(ab), value=round(value), turnover=round(wins - losses), net=round(wins + losses - cost), cost=round(cost))}


# ---------------------------------------------------------------------------
# Example days
# ---------------------------------------------------------------------------
def pick_clinic(days: List[Day], trades: List[Dict[str, Any]], day_of: Dict[int, Day], adr: Dict[str, float],
                avoid: set) -> Dict[str, Dict[str, Any]]:
    """Real sessions for the mistake clinic and the room lessons. Each clinic
    example carries the trade as it was (wrongly) taken, so the page can draw it."""
    used = set(avoid)
    ex: Dict[str, Dict[str, Any]] = {}

    def take(key: str, cands: List[Tuple[float, Day, Dict[str, Any]]]) -> None:
        for _, d, extra in sorted(cands, key=lambda x: -x[0]):
            if d.key not in used:
                used.add(d.key)
                ex[key] = dict(day=d.key, **extra)
                return

    def shape(t: Dict[str, Any], **over: Any) -> Dict[str, Any]:
        keep = {k: t[k] for k in ("i", "kind", "dir", "entry", "stop", "target", "rr", "grade", "risk_pct", "qty") if k in t}
        keep.update(over)
        return keep

    def line(price: float, label: str, tone: str = "note") -> Dict[str, Any]:
        return dict(price=r2(price), label=label, tone=tone)

    calm = [t for t in trades if abs(day_of[id(t)].gap_pct) < 1.0 and "09:45" <= day_of[id(t)].t[t["i"]] <= "13:00"]
    # Clinic cases must show one planted error and nothing else, so the plan itself has to be sound:
    # an A or B grade and a stop no closer than the course's 0.2% floor.
    good = [t for t in calm if t["grade"] in ("A", "B") and t["risk_pct"] >= 0.2]

    # 1. Chased: the signal was passed up, then bought two to four candles later with a stop under that candle.
    cands = []
    for t in good:
        d, s, i, o = day_of[id(t)], t["dir"], t["i"], t["out"]
        if o["how"] != "target":
            continue
        for k in (2, 3, 4):
            j = i + k
            if j >= o["exit_i"]:
                break
            c = d.c[j]
            run = (c - t["entry"]) * s / t["risk"]
            if run < 0.8 or (t["target"] - c) * s <= 0:
                continue
            stop = (d.l[j] - _buf(c)) if s > 0 else (d.h[j] + _buf(c))
            risk = (c - stop) * s
            if risk <= 0 or risk > 0.8 * t["risk"]:
                continue
            hit = next((m for m in range(j + 1, o["exit_i"] + 1)
                        if ((d.l[m] <= stop) if s > 0 else (d.h[m] >= stop))), None)
            if hit is None or hit >= o["exit_i"]:
                continue
            tr = shape(t, i=j, entry=c, stop=r2(stop), rr=round((t["target"] - c) * s / risk, 2), grade="C",
                       risk_pct=round(risk / c * 100, 3), qty=_qty(risk, c),
                       out=dict(exit_i=hit, exit=r2(stop), how="stop", r=-1.0))
            cands.append((run, d, dict(marks=[i, j, hit, o["exit_i"]], dir=s, trade=tr,
                                       lines=[line(t["entry"], "Signal"), line(t["stop"], "Plan", "stop")],
                                       plan=shape(t, out=o))))
            break
    take("clinic_chase", cands)

    # 2. Moved the stop: the planned stop was hit, the stop was pushed twice as far, and that was hit too.
    cands = []
    for t in good:
        d, s, i, o = day_of[id(t)], t["dir"], t["i"], t["out"]
        if o["how"] != "stop":
            continue
        wide = r2(t["entry"] - 2 * t["risk"] * s)
        w = simulate(d, dict(i=i, dir=s, entry=t["entry"], stop=wide, target=t["target"], qty=t["qty"]))
        if w["how"] != "stop" or not 2 <= w["exit_i"] - o["exit_i"] <= 24:
            continue
        tr = shape(t, stop=wide, out=dict(exit_i=w["exit_i"], exit=wide, how="stop", r=-2.0, label="Stopped out \u22122R"))
        cands.append((-abs(w["exit_i"] - o["exit_i"] - 8), d,
                      dict(marks=[i, o["exit_i"], w["exit_i"]], dir=s, trade=tr,
                           lines=[line(t["stop"], "Plan", "stop")], plan=shape(t, out=o))))
    take("clinic_moved", cands)

    # 3. Too early: a break in the first fifteen minutes, stopped within half an hour.
    cands = []
    for d, e in window_trades(days, "09:20", "09:25"):
        o = e["out"]
        if e["kind"] != "r1_break" or o["how"] != "stop" or o["exit_i"] - e["i"] > 6 or abs(d.gap_pct) > 1.2:
            continue
        if not (e["checks"]["vwap"] and e["checks"]["daily_side"] and e["checks"]["rr"]):
            continue
        back = (d.close - e["entry"]) * e["dir"] / e["entry"] * 100
        cands.append((-back, d, dict(marks=[e["i"], o["exit_i"]], dir=e["dir"], trade=shape(e, out=o))))
    take("clinic_early", cands)

    # 4. No room: every other check passed, but the next level was closer than the stop.
    cands = []
    for t in calm:
        ch, o = t["checks"], t["out"]
        if ch["rr"] or t["rr"] > 0.9 or t["rr"] < 0.3 or o["how"] != "stop":
            continue
        if not (ch["vwap"] and ch["daily_side"] and ch["zone_ok"] and ch["with_trend"]):
            continue
        d = day_of[id(t)]
        cands.append((-t["rr"], d, dict(marks=[t["i"], o["exit_i"]], dir=t["dir"], trade=shape(t, out=o))))
    take("clinic_rr", cands)

    # 5. No confirmation: entry on the wrong side of VWAP, everything else in order.
    cands = []
    for t in calm:
        ch, o = t["checks"], t["out"]
        if ch["vwap"] or not (ch["rr"] and ch["daily_side"] and ch["zone_ok"] and ch["with_trend"]) or o["how"] != "stop":
            continue
        if t["kind"] not in ("r1_break", "cpr_break") or t["risk_pct"] < 0.2 or not 2 <= o["exit_i"] - t["i"] <= 30:
            continue
        d = day_of[id(t)]
        gapv = abs(t["entry"] - d.vwap[t["i"]]) / t["entry"] * 100
        cands.append((gapv, d, dict(marks=[t["i"], o["exit_i"]], dir=t["dir"], trade=shape(t, out=o))))
    take("clinic_vwap", cands)

    # 6. Cut short: a trade that reached its target, closed by hand on the first candle against it.
    cands = []
    for t in good:
        d, s, i, o = day_of[id(t)], t["dir"], t["i"], t["out"]
        if o["how"] != "target" or o["r"] < 1.8:
            continue
        for j in range(i + 1, o["exit_i"]):
            gain = (d.c[j] - t["entry"]) * s / t["risk"]
            against = (d.c[j] - d.o[j]) * s < 0
            if against and 0.3 <= gain <= 0.9:
                tr = shape(t, out=dict(exit_i=j, exit=d.c[j], how="time", r=round(gain, 2),
                                       label=f"Closed by hand {gain:+.1f}R"))
                cands.append((o["r"] - gain, d, dict(marks=[i, j, o["exit_i"]], dir=s, trade=tr, plan=shape(t, out=o))))
                break
            if gain > 0.9:
                break
    take("clinic_cut", cands)

    # 7. A clean loss: an A-grade trade, everything by the rules, stopped.
    take("clinic_clean", [(1.0 if t["grade"] == "A" else 0.0, day_of[id(t)],
                           dict(marks=[t["i"], t["out"]["exit_i"]], dir=t["dir"], trade=shape(t, out=t["out"])))
                          for t in good if t["out"]["how"] == "stop" and t["rr"] >= 2
                          and 3 <= t["out"]["exit_i"] - t["i"] <= 18])

    # 8. Revenge: stopped, reversed at once, stopped again.
    cands = []
    for t in good:
        d, o = day_of[id(t)], t["out"]
        f = flip_trade(d, t)
        if not f or f["out"]["how"] != "stop" or not 2 <= f["out"]["exit_i"] - f["i"] <= 12:
            continue
        tr = dict(i=f["i"], kind=t["kind"], dir=f["dir"], entry=f["entry"], stop=f["stop"], target=f["target"], rr=2.0,
                  grade="C", qty=f["qty"], out=f["out"])
        cands.append((-(f["out"]["exit_i"] - f["i"]), d,
                      dict(marks=[t["i"], f["i"], f["out"]["exit_i"]], dir=f["dir"], trade=tr,
                           lines=[line(t["entry"], "Entry 1", "entry"), line(t["stop"], "Stop 1", "stop")],
                           plan=shape(t, out=o))))
    take("clinic_revenge", cands)

    # 9. A lucky win: against VWAP and the weekly CPR, and it reached the target anyway.
    cands = []
    for t in calm:
        ch, o = t["checks"], t["out"]
        if ch["vwap"] or ch["weekly"] >= 0 or o["how"] != "target" or not ch["rr"]:
            continue
        if t["kind"] not in ("r1_break", "cpr_break") or t["risk_pct"] < 0.2:
            continue
        cands.append((o["r"], day_of[id(t)], dict(marks=[t["i"], o["exit_i"]], dir=t["dir"], trade=shape(t, out=o))))
    take("clinic_lucky", cands)

    # -- room examples for Part 15 --------------------------------------
    def room(t: Dict[str, Any]) -> Optional[Tuple[float, float, float]]:
        d = day_of[id(t)]
        a = adr.get(d.key)
        if not a:
            return None
        i = t["i"]
        hi, lo = max(d.h[:i + 1]), min(d.l[:i + 1])
        return (hi - lo) / a, (max(hi, t["target"]) - min(lo, t["target"])) / a, t["risk"] / a

    spent, fresh, tight = [], [], []
    for t in trades:
        d, o = day_of[id(t)], t["out"]
        rm = room(t)
        if not rm or abs(d.gap_pct) > 1.0 or t["kind"] not in ("r1_break", "cpr_break", "tc_retest"):
            continue
        if not (t["checks"]["vwap"] and t["checks"]["daily_side"] and t["checks"]["rr"]):
            continue
        extra = dict(marks=[t["i"]], dir=t["dir"], trade=shape(t, out=o),
                     room=dict(adr=r2(adr[d.key]), used=round(rm[0], 2), proj=round(rm[1], 2), stop=round(rm[2], 3)))
        if rm[0] >= 1.05 and rm[1] >= 1.5 and o["how"] != "target" and o["r"] <= 0 and d.t[t["i"]] >= "10:30":
            spent.append((rm[1], d, extra))
        if rm[0] <= 0.45 and rm[1] <= 1.0 and o["how"] == "target" and d.t[t["i"]] <= "10:30":
            fresh.append((-rm[0], d, extra))
        if rm[2] < 0.05 and o["how"] == "stop" and o["exit_i"] - t["i"] <= 3:
            later = (max(d.h[o["exit_i"]:]) >= t["target"]) if t["dir"] > 0 else (min(d.l[o["exit_i"]:]) <= t["target"])
            if later:
                tight.append((-rm[2], d, extra))
    take("adr_spent", spent)
    take("adr_fresh", fresh)
    take("adr_tight", tight)
    return ex
