"""
CPR / floor-pivot / Camarilla maths and the trading-cost model for the Learn
portal. Pure functions on floats — this is teaching material, not the metrics
engine, so no Decimal. The TypeScript twin is frontend_v2/src/lib/learnCpr.ts;
tests pin both to the same worked example.

Formulas (the same ones cprbykgs.com's calculator lists):
    Pivot = (H + L + C) / 3          BC = (H + L) / 2       TC = 2*Pivot - BC
    R1 = 2P - L   S1 = 2P - H        R2 = P + (H-L)         S2 = P - (H-L)
    R3 = H + 2(P-L)   S3 = L - 2(H-P)
    R4 = R3 + (R2-R1) S4 = S3 - (S1-S2)
TC and BC are swapped when the close sits below the range midpoint, so TC is
always the upper edge.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Dict, Optional

TICK = 0.05

# Width classes used by the site's calculator (percent of pivot).
NARROW_BELOW = 0.10
WIDE_ABOVE = 0.20

ZONES = ("above_r4", "r3_r4", "r2_r3", "r1_r2", "tc_r1", "inside",
         "bc_s1", "s1_s2", "s2_s3", "s3_s4", "below_s4")


def r2(x: float) -> float:
    return round(float(x) + 1e-9, 2)


@dataclass(frozen=True)
class Levels:
    p: float
    tc: float
    bc: float
    r1: float
    r2: float
    r3: float
    r4: float
    s1: float
    s2: float
    s3: float
    s4: float
    h3: float      # Camarilla R3
    l3: float      # Camarilla S3
    width: float
    width_pct: float

    def as_dict(self) -> Dict[str, float]:
        return asdict(self)


def compute_levels(h: float, l: float, c: float) -> Levels:
    if not (h >= l and h > 0):
        raise ValueError(f"bad HLC: {h}, {l}, {c}")
    p = (h + l + c) / 3.0
    bc = (h + l) / 2.0
    tc = 2.0 * p - bc
    if tc < bc:
        tc, bc = bc, tc
    rng = h - l
    r1, s1 = 2 * p - l, 2 * p - h
    r2_, s2 = p + rng, p - rng
    r3, s3 = h + 2 * (p - l), l - 2 * (h - p)
    r4, s4 = r3 + (r2_ - r1), s3 - (s1 - s2)
    width = tc - bc
    return Levels(
        p=r2(p), tc=r2(tc), bc=r2(bc),
        r1=r2(r1), r2=r2(r2_), r3=r2(r3), r4=r2(r4),
        s1=r2(s1), s2=r2(s2), s3=r2(s3), s4=r2(s4),
        h3=r2(c + rng * 1.1 / 4), l3=r2(c - rng * 1.1 / 4),
        width=r2(width), width_pct=round(width / p * 100, 4),
    )


def width_class(width_pct: float) -> str:
    if width_pct < NARROW_BELOW:
        return "narrow"
    if width_pct > WIDE_ABOVE:
        return "wide"
    return "medium"


def relation(cur: Levels, prev: Levels) -> str:
    """Where today's CPR sits against yesterday's (two-day relationship)."""
    if cur.bc > prev.tc:
        return "ascending"
    if cur.tc < prev.bc:
        return "descending"
    if cur.tc <= prev.tc and cur.bc >= prev.bc:
        return "inside"
    if cur.tc >= prev.tc and cur.bc <= prev.bc:
        return "outside"
    return "overlap_up" if cur.p > prev.p else "overlap_down"


def zone(price: float, lv: Levels) -> str:
    edges = (lv.r4, lv.r3, lv.r2, lv.r1, lv.tc)
    for name, edge in zip(ZONES[:5], edges):
        if price > edge:
            return name
    if price >= lv.bc:
        return "inside"
    for name, edge in zip(ZONES[6:10], (lv.s1, lv.s2, lv.s3, lv.s4)):
        if price >= edge:
            return name
    return "below_s4"


def side(price: float, lv: Levels) -> int:
    """+1 above the CPR, -1 below it, 0 inside."""
    return 1 if price > lv.tc else (-1 if price < lv.bc else 0)


def camarilla_inside(lv: Levels) -> Optional[str]:
    if lv.bc <= lv.h3 <= lv.tc:
        return "R3"
    if lv.bc <= lv.l3 <= lv.tc:
        return "S3"
    return None


# ---------------------------------------------------------------------------
# Cost model — equity intraday on NSE through a discount broker.
# Rates as listed on zerodha.com/charges (checked Dec 2026). They change;
# the frontend calculator keeps every rate editable.
# ---------------------------------------------------------------------------
BROKERAGE_PCT = 0.03      # per order, % of order value ...
BROKERAGE_CAP = 20.0      # ... capped at Rs 20
STT_SELL_PCT = 0.025
TXN_PCT = 0.00297         # NSE transaction charge, both sides
SEBI_PCT = 0.0001         # Rs 10 per crore, both sides
STAMP_BUY_PCT = 0.003
GST_PCT = 18.0            # on brokerage + transaction + SEBI charges


def round_trip_cost(buy_value: float, sell_value: float) -> float:
    brokerage = (min(BROKERAGE_CAP, buy_value * BROKERAGE_PCT / 100)
                 + min(BROKERAGE_CAP, sell_value * BROKERAGE_PCT / 100))
    turnover = buy_value + sell_value
    txn = turnover * TXN_PCT / 100
    sebi = turnover * SEBI_PCT / 100
    stt = sell_value * STT_SELL_PCT / 100
    stamp = buy_value * STAMP_BUY_PCT / 100
    gst = (brokerage + txn + sebi) * GST_PCT / 100
    return round(brokerage + txn + sebi + stt + stamp + gst, 2)
