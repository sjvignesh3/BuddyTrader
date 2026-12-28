// -----------------------------------------------------------------------------
// Learn portal — CPR / pivot maths, trading costs and position sizing.
//
// Pure functions, no UI. The Python twin (plutus/learn/cpr.py) builds the
// course's real-data files with the same formulas; learnCpr.test.ts pins both
// to the same worked example so the lessons, the calculator and the data agree.
// -----------------------------------------------------------------------------

export interface Levels {
  p: number; tc: number; bc: number;
  r1: number; r2: number; r3: number; r4: number;
  s1: number; s2: number; s3: number; s4: number;
  /** Camarilla R3 / S3. */
  h3: number; l3: number;
  width: number;
  /** CPR width as a percent of the pivot. */
  width_pct: number;
}

export type WidthClass = "narrow" | "medium" | "wide";
export type Relation =
  | "ascending" | "descending" | "inside" | "outside" | "overlap_up" | "overlap_down";
export type Zone =
  | "above_r4" | "r3_r4" | "r2_r3" | "r1_r2" | "tc_r1" | "inside"
  | "bc_s1" | "s1_s2" | "s2_s3" | "s3_s4" | "below_s4";

export const TICK = 0.05;
/** The site calculator's fixed cut-offs, percent of pivot. */
export const NARROW_BELOW = 0.1;
export const WIDE_ABOVE = 0.2;

const r2 = (x: number) => Math.round((x + 1e-9) * 100) / 100;

export function computeLevels(h: number, l: number, c: number): Levels | null {
  if (!(h >= l) || !(l > 0) || !Number.isFinite(c) || c <= 0) return null;
  const p = (h + l + c) / 3;
  let bc = (h + l) / 2;
  let tc = 2 * p - bc;
  if (tc < bc) [tc, bc] = [bc, tc];
  const rng = h - l;
  const r1 = 2 * p - l, s1 = 2 * p - h;
  const rr2 = p + rng, s2 = p - rng;
  const r3 = h + 2 * (p - l), s3 = l - 2 * (h - p);
  const width = tc - bc;
  return {
    p: r2(p), tc: r2(tc), bc: r2(bc),
    r1: r2(r1), r2: r2(rr2), r3: r2(r3), r4: r2(r3 + (rr2 - r1)),
    s1: r2(s1), s2: r2(s2), s3: r2(s3), s4: r2(s3 - (s1 - s2)),
    h3: r2(c + (rng * 1.1) / 4), l3: r2(c - (rng * 1.1) / 4),
    width: r2(width), width_pct: Math.round((width / p) * 1e6) / 1e4,
  };
}

export function widthClass(widthPct: number): WidthClass {
  return widthPct < NARROW_BELOW ? "narrow" : widthPct > WIDE_ABOVE ? "wide" : "medium";
}

export function relation(cur: Levels, prev: Levels): Relation {
  if (cur.bc > prev.tc) return "ascending";
  if (cur.tc < prev.bc) return "descending";
  if (cur.tc <= prev.tc && cur.bc >= prev.bc) return "inside";
  if (cur.tc >= prev.tc && cur.bc <= prev.bc) return "outside";
  return cur.p > prev.p ? "overlap_up" : "overlap_down";
}

export function zone(price: number, lv: Levels): Zone {
  if (price > lv.r4) return "above_r4";
  if (price > lv.r3) return "r3_r4";
  if (price > lv.r2) return "r2_r3";
  if (price > lv.r1) return "r1_r2";
  if (price > lv.tc) return "tc_r1";
  if (price >= lv.bc) return "inside";
  if (price >= lv.s1) return "bc_s1";
  if (price >= lv.s2) return "s1_s2";
  if (price >= lv.s3) return "s2_s3";
  if (price >= lv.s4) return "s3_s4";
  return "below_s4";
}

/** +1 above the CPR, −1 below it, 0 inside. */
export function side(price: number, lv: Pick<Levels, "tc" | "bc">): -1 | 0 | 1 {
  return price > lv.tc ? 1 : price < lv.bc ? -1 : 0;
}

export const ZONE_LABEL: Record<Zone, string> = {
  above_r4: "Above R4", r3_r4: "R3 – R4", r2_r3: "R2 – R3", r1_r2: "R1 – R2",
  tc_r1: "TC – R1", inside: "Inside CPR", bc_s1: "BC – S1", s1_s2: "S1 – S2",
  s2_s3: "S2 – S3", s3_s4: "S3 – S4", below_s4: "Below S4",
};

export const RELATION_LABEL: Record<Relation, string> = {
  ascending: "Ascending (above yesterday's CPR)",
  descending: "Descending (below yesterday's CPR)",
  inside: "Inside yesterday's CPR",
  outside: "Outside (engulfs yesterday's CPR)",
  overlap_up: "Overlapping, pivot higher",
  overlap_down: "Overlapping, pivot lower",
};

// ---- Costs --------------------------------------------------------------------
//
// Equity intraday on NSE through a discount broker. Defaults are the rates on
// zerodha.com/charges (checked December 2026). Rates change and brokers differ,
// so the calculator lets every one of them be edited.

export interface CostRates {
  /** Brokerage per order, percent of order value … */
  brokeragePct: number;
  /** … capped at this many rupees per order. */
  brokerageCap: number;
  /** STT, percent of the SELL value. */
  sttSellPct: number;
  /** Exchange transaction charge, percent of turnover. */
  txnPct: number;
  /** SEBI charge, percent of turnover (₹10 per crore). */
  sebiPct: number;
  /** Stamp duty, percent of the BUY value. */
  stampBuyPct: number;
  /** GST on brokerage + transaction + SEBI charges. */
  gstPct: number;
}

export const DEFAULT_RATES: CostRates = {
  brokeragePct: 0.03, brokerageCap: 20, sttSellPct: 0.025, txnPct: 0.00297,
  sebiPct: 0.0001, stampBuyPct: 0.003, gstPct: 18,
};

export interface CostBreakdown {
  brokerage: number; stt: number; txn: number; sebi: number; stamp: number; gst: number;
  total: number;
}

export function roundTripCost(buyValue: number, sellValue: number,
                              rates: CostRates = DEFAULT_RATES): CostBreakdown {
  const brokerage =
    Math.min(rates.brokerageCap, (buyValue * rates.brokeragePct) / 100) +
    Math.min(rates.brokerageCap, (sellValue * rates.brokeragePct) / 100);
  const turnover = buyValue + sellValue;
  const txn = (turnover * rates.txnPct) / 100;
  const sebi = (turnover * rates.sebiPct) / 100;
  const stt = (sellValue * rates.sttSellPct) / 100;
  const stamp = (buyValue * rates.stampBuyPct) / 100;
  const gst = ((brokerage + txn + sebi) * rates.gstPct) / 100;
  const total = brokerage + txn + sebi + stt + stamp + gst;
  return { brokerage: r2(brokerage), stt: r2(stt), txn: r2(txn), sebi: r2(sebi),
           stamp: r2(stamp), gst: r2(gst), total: r2(total) };
}

// ---- Trade maths ----------------------------------------------------------------

export type Direction = 1 | -1;

export interface TradePlan {
  direction: Direction;
  entry: number;
  stop: number;
  target: number;
}

export interface PlanCheck {
  /** Stop and target are on the correct sides of the entry. */
  valid: boolean;
  problem?: string;
  riskPerShare: number;
  rewardPerShare: number;
  riskPct: number;
  rr: number;
}

export function checkPlan(plan: TradePlan): PlanCheck {
  const { direction, entry, stop, target } = plan;
  const riskPerShare = (entry - stop) * direction;
  const rewardPerShare = (target - entry) * direction;
  const base = {
    riskPerShare: r2(riskPerShare), rewardPerShare: r2(rewardPerShare),
    riskPct: entry > 0 ? Math.round((riskPerShare / entry) * 1e5) / 1e3 : 0,
    rr: riskPerShare > 0 ? Math.round((rewardPerShare / riskPerShare) * 100) / 100 : 0,
  };
  const word = direction > 0 ? "long" : "short";
  if (!(entry > 0)) return { ...base, valid: false, problem: "Enter an entry price." };
  if (riskPerShare <= 0) {
    return { ...base, valid: false,
             problem: `For a ${word} the stop must be ${direction > 0 ? "below" : "above"} the entry.` };
  }
  if (rewardPerShare <= 0) {
    return { ...base, valid: false,
             problem: `For a ${word} the target must be ${direction > 0 ? "above" : "below"} the entry.` };
  }
  return { ...base, valid: true };
}

export interface Sizing {
  qty: number;
  positionValue: number;
  riskRs: number;
  /** Which limit set the quantity. */
  limitedBy: "risk" | "margin" | "none";
  marginNeeded: number;
}

/**
 * Quantity from a fixed rupee risk: qty = risk ÷ (entry − stop), then capped
 * by what the capital can carry at the given intraday leverage.
 */
export function sizePosition(entry: number, stop: number, riskRs: number,
                             capital: number, leverage = 1): Sizing {
  const perShare = Math.abs(entry - stop);
  if (!(perShare > 0) || !(entry > 0) || !(riskRs > 0)) {
    return { qty: 0, positionValue: 0, riskRs: 0, limitedBy: "none", marginNeeded: 0 };
  }
  const byRisk = Math.floor(riskRs / perShare + 1e-9);
  const byMargin = Math.floor((capital * leverage) / entry + 1e-9);
  const qty = Math.max(0, Math.min(byRisk, byMargin));
  return {
    qty, positionValue: r2(qty * entry), riskRs: r2(qty * perShare),
    limitedBy: byMargin < byRisk ? "margin" : "risk",
    marginNeeded: r2((qty * entry) / leverage),
  };
}

export interface TradeResult {
  grossPnl: number;
  cost: number;
  netPnl: number;
  /** Gross / net result in R (multiples of the planned risk). */
  r: number;
  rNet: number;
  costR: number;
}

export function tradeResult(direction: Direction, entry: number, exit: number, stop: number,
                            qty: number, rates: CostRates = DEFAULT_RATES): TradeResult {
  const riskRs = Math.abs(entry - stop) * qty;
  const gross = (exit - entry) * direction * qty;
  const [buy, sell] = direction > 0 ? [entry, exit] : [exit, entry];
  const cost = roundTripCost(buy * qty, sell * qty, rates).total;
  const safe = riskRs > 0 ? riskRs : 1;
  return {
    grossPnl: r2(gross), cost, netPnl: r2(gross - cost),
    r: Math.round((gross / safe) * 100) / 100,
    rNet: Math.round(((gross - cost) / safe) * 100) / 100,
    costR: Math.round((cost / safe) * 100) / 100,
  };
}

/** Expectancy per trade in R: win% × average win − loss% × average loss. */
export function expectancy(winRate: number, avgWinR: number, avgLossR: number): number {
  return Math.round((winRate * avgWinR - (1 - winRate) * avgLossR) * 100) / 100;
}

export interface RoomCheck {
  valid: boolean;
  /** Share of the average daily range already covered today (1 = a full ADR). */
  used: number;
  /** The day's range, in ADRs, if the target is reached. */
  needed: number;
  /** Stop distance as a share of the ADR. */
  stopShare: number;
  /** Reward-to-risk of the plan. */
  rr: number;
}

/**
 * Room for a trade, measured against the stock's average daily range (ADR, in
 * rupees): how much of it today's high and low have already used, how large
 * the day would have to become for the target to be hit, and how big the stop
 * is against it.
 */
export function roomCheck(adr: number, dayHigh: number, dayLow: number, entry: number, stop: number, target: number): RoomCheck {
  const bad = { valid: false, used: 0, needed: 0, stopShare: 0, rr: 0 };
  if (![adr, dayHigh, dayLow, entry, stop, target].every(Number.isFinite) || adr <= 0 || dayHigh < dayLow) return bad;
  const risk = Math.abs(entry - stop);
  if (risk <= 0 || (target - entry) * (entry - stop) <= 0) return bad;
  const hi = Math.max(dayHigh, entry), lo = Math.min(dayLow, entry);
  const r = (x: number) => Math.round(x * 100) / 100;
  return {
    valid: true,
    used: r((hi - lo) / adr),
    needed: r((Math.max(hi, target) - Math.min(lo, target)) / adr),
    stopShare: Math.round((risk / adr) * 1000) / 1000,
    rr: r(Math.abs(target - entry) / risk),
  };
}

/** Round a price to the exchange tick (₹0.05). */
export function toTick(price: number): number {
  return r2(Math.round(price / TICK) * TICK);
}
