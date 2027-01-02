// -----------------------------------------------------------------------------
// Intraday tools — the journal's arithmetic (pure, no storage, no UI).
//
// A trade is a plan plus a list of legs. Any number of entries and any number
// of exits, each with its own time, price, quantity and reason, so "half out
// after an hour, the rest at the target" is one trade with a result per leg
// and a total.
//
// Rules used everywhere:
//   * the average entry price is the quantity-weighted price of all entries
//   * R is measured against the FIRST stop (the plan's), never a moved one
//   * charges are worked out per order, as a broker bills them
//   * a trade is "open" while any quantity is still held
// -----------------------------------------------------------------------------
import { DEFAULT_RATES, type CostRates } from "../learnCpr";
import type { IntradaySettings } from "./engine";
import { monthKey, weekKey } from "./history";
import type { Checks, Dir, Grade, SetupId, Tri } from "./rules";

export type Mode = "paper" | "real";
export type LegKind = "in" | "out";
export type LegReason =
  | "entry" | "add" | "target" | "partial" | "stop" | "trail" | "time" | "invalid" | "manual";

export const EXIT_REASONS: { id: LegReason; label: string }[] = [
  { id: "partial", label: "Partial profit" },
  { id: "target", label: "Target" },
  { id: "stop", label: "Stop hit" },
  { id: "trail", label: "Trailed stop hit" },
  { id: "time", label: "Time exit (15:10)" },
  { id: "invalid", label: "Setup failed, closed early" },
  { id: "manual", label: "Own decision" },
];

export interface Leg {
  id: string;
  kind: LegKind;
  /** HH:MM. */
  time: string;
  price: number;
  qty: number;
  reason: LegReason;
  note: string;
}

export interface StopMove {
  time: string;
  stop: number;
  note: string;
}

export interface PlanSnapshot {
  entry: number;
  stop: number;
  target: number;
  qty: number;
  rr: number;
  grade: Grade | "";
  /** The checklist as it stood at the entry. */
  checks: Partial<Checks>;
  /** The valid closes the morning card gave, when the trade came from one. */
  window: { near: number; far: number } | null;
}

export interface JournalTrade {
  id: string;
  mode: Mode;
  /** ISO date of the session. */
  date: string;
  sym: string;
  dir: Dir;
  setup: SetupId | "other";
  plan: PlanSnapshot;
  legs: Leg[];
  stops: StopMove[];
  mistakes: string[];
  /** Did you follow the plan? */
  followed: Tri;
  notes: string;
  chartUrl: string;
  createdAt: string;
  updatedAt: string;
  /** A deleted trade stays as a marker so another device does not bring it back. */
  deleted?: boolean;
}

export interface CashFlow {
  id: string;
  mode: Mode;
  date: string;
  /** Positive for money added, negative for money taken out. */
  amount: number;
  note: string;
  at: string;
}

export const MISTAKES = [
  "No stop placed", "Moved the stop away", "Entered before the candle closed", "Chased the move",
  "Entered outside the valid closes", "Against the daily CPR", "Against the weekly CPR",
  "Traded before 09:30", "Entered after 14:30", "Reward under 1.5× risk", "Stop under the floor",
  "Oversized", "Revenge trade", "Broke the daily limit", "Exited early out of fear", "Held past the time exit",
] as const;

const r2 = (x: number) => Math.round((x + 1e-9) * 100) / 100;
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const num = (x: unknown, d = 0) => (typeof x === "number" && Number.isFinite(x) ? x : d);
const str = (x: unknown, d = "") => (typeof x === "string" ? x : d);

export const newId = (prefix: string) =>
  `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/** Accept a saved trade of any earlier shape; null when it cannot be one. */
export function normaliseTrade(raw: unknown): JournalTrade | null {
  if (!isObj(raw) || typeof raw.id !== "string" || typeof raw.sym !== "string") return null;
  const p = isObj(raw.plan) ? raw.plan : {};
  const legs = Array.isArray(raw.legs) ? raw.legs.filter(isObj) : [];
  const w = isObj(p.window) ? p.window : null;
  return {
    id: raw.id, mode: raw.mode === "real" ? "real" : "paper", date: str(raw.date), sym: raw.sym.toUpperCase(),
    dir: raw.dir === -1 ? -1 : 1,
    setup: (["cpr_break", "tc_retest", "r1_break", "r1_reject"] as const).find((k) => k === raw.setup) ?? "other",
    plan: {
      entry: num(p.entry), stop: num(p.stop), target: num(p.target), qty: num(p.qty), rr: num(p.rr),
      grade: p.grade === "A" || p.grade === "B" || p.grade === "C" ? p.grade : "",
      checks: isObj(p.checks) ? (p.checks as Partial<Checks>) : {},
      window: w ? { near: num(w.near), far: num(w.far) } : null,
    },
    legs: legs.map((l) => ({
      id: str(l.id) || newId("l"), kind: l.kind === "out" ? "out" : "in", time: str(l.time),
      price: num(l.price), qty: num(l.qty), reason: str(l.reason, l.kind === "out" ? "manual" : "entry") as LegReason,
      note: str(l.note),
    })),
    stops: Array.isArray(raw.stops)
      ? raw.stops.filter(isObj).map((s) => ({ time: str(s.time), stop: num(s.stop), note: str(s.note) })) : [],
    mistakes: Array.isArray(raw.mistakes) ? raw.mistakes.filter((m): m is string => typeof m === "string") : [],
    followed: raw.followed === true ? true : raw.followed === false ? false : null,
    notes: str(raw.notes), chartUrl: str(raw.chartUrl),
    createdAt: str(raw.createdAt), updatedAt: str(raw.updatedAt) || str(raw.createdAt),
    deleted: raw.deleted === true ? true : undefined,
  };
}

// ---- One trade ------------------------------------------------------------------

export interface Charges { brokerage: number; stt: number; txn: number; sebi: number; stamp: number; gst: number; total: number }

/** Charges for a set of executed orders: brokerage is capped per order. */
export function chargesFor(legs: Leg[], dir: Dir, rates: CostRates = DEFAULT_RATES): Charges {
  let brokerage = 0, buy = 0, sell = 0;
  for (const l of legs) {
    const value = l.price * l.qty;
    if (!(value > 0)) continue;
    brokerage += Math.min(rates.brokerageCap, (value * rates.brokeragePct) / 100);
    const isBuy = (l.kind === "in") === (dir > 0);
    if (isBuy) buy += value; else sell += value;
  }
  const turnover = buy + sell;
  const txn = (turnover * rates.txnPct) / 100;
  const sebi = (turnover * rates.sebiPct) / 100;
  const stt = (sell * rates.sttSellPct) / 100;
  const stamp = (buy * rates.stampBuyPct) / 100;
  const gst = ((brokerage + txn + sebi) * rates.gstPct) / 100;
  return { brokerage: r2(brokerage), stt: r2(stt), txn: r2(txn), sebi: r2(sebi), stamp: r2(stamp), gst: r2(gst),
           total: r2(brokerage + txn + sebi + stt + stamp + gst) };
}

export type TradeStatus = "planned" | "open" | "closed";

export interface LegResult {
  leg: Leg;
  /** Profit or loss of this exit before charges. */
  gross: number;
  /** In R, against the first stop. */
  r: number | null;
  /** Share of the position this exit closed. */
  share: number;
}

export interface TradeNumbers {
  status: TradeStatus;
  inQty: number;
  outQty: number;
  openQty: number;
  avgIn: number;
  avgOut: number;
  /** Rupees risked at the first stop on everything bought. */
  riskRs: number;
  riskPerShare: number;
  gross: number;
  charges: Charges;
  net: number;
  grossR: number | null;
  netR: number | null;
  exits: LegResult[];
  /** What the same quantity would have made if all of it went to the target, in R before charges. */
  allAtTargetR: number | null;
  /** Entry price against the planned one, in R. Positive is a worse fill. */
  slippageR: number | null;
  firstIn: string;
  lastOut: string;
  /** Minutes between the first entry and the last exit. */
  minutes: number | null;
  /** Problems with the legs as typed. */
  problems: string[];
}

const mins = (hhmm: string): number | null => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

export function tradeNumbers(t: JournalTrade, rates: CostRates = DEFAULT_RATES): TradeNumbers {
  const ins = t.legs.filter((l) => l.kind === "in" && l.qty > 0 && l.price > 0);
  const outs = t.legs.filter((l) => l.kind === "out" && l.qty > 0 && l.price > 0);
  const inQty = ins.reduce((s, l) => s + l.qty, 0);
  const outQty = outs.reduce((s, l) => s + l.qty, 0);
  const avgIn = inQty > 0 ? ins.reduce((s, l) => s + l.price * l.qty, 0) / inQty : 0;
  const avgOut = outQty > 0 ? outs.reduce((s, l) => s + l.price * l.qty, 0) / outQty : 0;
  const problems: string[] = [];
  if (outQty > inQty) problems.push(`Exits add up to ${outQty} shares but only ${inQty} were entered.`);
  const firstStop = t.plan.stop;
  const riskPerShare = inQty > 0 && firstStop > 0 ? (avgIn - firstStop) * t.dir : 0;
  if (inQty > 0 && firstStop > 0 && riskPerShare <= 0) {
    problems.push(`The first stop is on the wrong side of the entry for a ${t.dir > 0 ? "long" : "short"}.`);
  }
  const riskRs = riskPerShare > 0 ? riskPerShare * inQty : 0;
  const exits: LegResult[] = outs.map((leg) => ({
    leg, gross: r2((leg.price - avgIn) * t.dir * leg.qty),
    r: riskPerShare > 0 ? Math.round((((leg.price - avgIn) * t.dir) / riskPerShare) * 100) / 100 : null,
    share: inQty > 0 ? leg.qty / inQty : 0,
  }));
  const gross = r2(exits.reduce((s, e) => s + e.gross, 0));
  const charges = chargesFor([...ins, ...outs], t.dir, rates);
  const net = r2(gross - charges.total);
  const a = mins(ins[0]?.time ?? ""), b = mins(outs[outs.length - 1]?.time ?? "");
  const openQty = Math.max(0, inQty - outQty);
  return {
    status: inQty === 0 ? "planned" : openQty > 0 ? "open" : "closed",
    inQty, outQty, openQty, avgIn: r2(avgIn), avgOut: r2(avgOut),
    riskRs: r2(riskRs), riskPerShare: r2(riskPerShare), gross, charges, net,
    grossR: riskRs > 0 ? Math.round((gross / riskRs) * 100) / 100 : null,
    netR: riskRs > 0 ? Math.round((net / riskRs) * 100) / 100 : null,
    exits,
    allAtTargetR: riskPerShare > 0 && t.plan.target > 0
      ? Math.round((((t.plan.target - avgIn) * t.dir) / riskPerShare) * 100) / 100 : null,
    slippageR: riskPerShare > 0 && t.plan.entry > 0
      ? Math.round((((avgIn - t.plan.entry) * t.dir) / riskPerShare) * 100) / 100 : null,
    firstIn: ins[0]?.time ?? "", lastOut: outs[outs.length - 1]?.time ?? "",
    minutes: a != null && b != null && b >= a ? b - a : null,
    problems,
  };
}

/** The stop in force now: the last move, or the plan's. */
export function currentStop(t: JournalTrade): number {
  return t.stops.length ? t.stops[t.stops.length - 1]!.stop : t.plan.stop;
}

// ---- Many trades ------------------------------------------------------------------

export interface Bucket { key: string; trades: number; wins: number; netR: number; net: number }

export interface JournalStats {
  trades: number;
  closed: number;
  open: number;
  wins: number;
  losses: number;
  winPct: number | null;
  net: number;
  gross: number;
  charges: number;
  netR: number;
  /** Average net R per closed trade. */
  expectancyR: number | null;
  avgWinR: number | null;
  avgLossR: number | null;
  /** Largest fall from a peak of the running net R. */
  maxDrawdownR: number;
  /** Running net R after each closed trade, in order. */
  curve: { date: string; r: number; net: number }[];
  bySetup: Bucket[];
  byGrade: Bucket[];
  byMistake: Bucket[];
  byHour: Bucket[];
  /** Sum of what every closed trade would have made held whole to the target or the stop, less what it made. */
  followedPct: number | null;
}

const live = (trades: JournalTrade[], mode: Mode) =>
  trades.filter((t) => !t.deleted && t.mode === mode)
    .sort((a, b) => (a.date + a.createdAt < b.date + b.createdAt ? -1 : 1));

export function journalStats(all: JournalTrade[], mode: Mode, rates: CostRates = DEFAULT_RATES): JournalStats {
  const trades = live(all, mode);
  const rows = trades.map((t) => ({ t, n: tradeNumbers(t, rates) }));
  const closed = rows.filter((x) => x.n.status === "closed");
  const wins = closed.filter((x) => x.n.net > 0), losses = closed.filter((x) => x.n.net <= 0);
  const sumR = (xs: typeof closed) => xs.reduce((s, x) => s + (x.n.netR ?? 0), 0);
  const bucket = (keyOf: (x: (typeof closed)[number]) => string[]): Bucket[] => {
    const m = new Map<string, Bucket>();
    for (const x of closed) {
      for (const key of keyOf(x)) {
        const b = m.get(key) ?? { key, trades: 0, wins: 0, netR: 0, net: 0 };
        b.trades += 1; b.wins += x.n.net > 0 ? 1 : 0; b.netR += x.n.netR ?? 0; b.net += x.n.net;
        m.set(key, b);
      }
    }
    return [...m.values()].map((b) => ({ ...b, netR: Math.round(b.netR * 100) / 100, net: r2(b.net) }))
      .sort((a, b) => b.trades - a.trades || (a.key < b.key ? -1 : 1));
  };
  let run = 0, peak = 0, dd = 0, runNet = 0;
  const curve = closed.map((x) => {
    run += x.n.netR ?? 0; runNet += x.n.net;
    peak = Math.max(peak, run); dd = Math.max(dd, peak - run);
    return { date: x.t.date, r: Math.round(run * 100) / 100, net: r2(runNet) };
  });
  const judged = closed.filter((x) => x.t.followed != null);
  return {
    trades: rows.filter((x) => x.n.status !== "planned").length, closed: closed.length,
    open: rows.filter((x) => x.n.status === "open").length,
    wins: wins.length, losses: losses.length,
    winPct: closed.length ? Math.round((wins.length / closed.length) * 1000) / 10 : null,
    net: r2(rows.reduce((s, x) => s + x.n.net, 0)), gross: r2(rows.reduce((s, x) => s + x.n.gross, 0)),
    charges: r2(rows.reduce((s, x) => s + x.n.charges.total, 0)),
    netR: Math.round(sumR(closed) * 100) / 100,
    expectancyR: closed.length ? Math.round((sumR(closed) / closed.length) * 100) / 100 : null,
    avgWinR: wins.length ? Math.round((sumR(wins) / wins.length) * 100) / 100 : null,
    avgLossR: losses.length ? Math.round((sumR(losses) / losses.length) * 100) / 100 : null,
    maxDrawdownR: Math.round(dd * 100) / 100, curve,
    bySetup: bucket((x) => [x.t.setup]), byGrade: bucket((x) => [x.t.plan.grade || "none"]),
    byMistake: bucket((x) => (x.t.mistakes.length ? x.t.mistakes : ["No mistake tagged"])),
    byHour: bucket((x) => [x.n.firstIn ? `${x.n.firstIn.slice(0, 2)}:00` : "no time"]),
    followedPct: judged.length ? Math.round((judged.filter((x) => x.t.followed).length / judged.length) * 100) : null,
  };
}

// ---- Capital ----------------------------------------------------------------------

export interface CapitalState {
  /** Starting capital: the setting for paper trades, the money added for real ones. */
  start: number;
  added: number;
  net: number;
  now: number;
  /** Margin held by open positions at the set leverage. */
  inUse: number;
  free: number;
}

export function capitalState(all: JournalTrade[], cash: CashFlow[], mode: Mode, st: IntradaySettings): CapitalState {
  const rows = live(all, mode).map((t) => ({ t, n: tradeNumbers(t, st.rates) }));
  const flows = cash.filter((c) => c.mode === mode).reduce((s, c) => s + c.amount, 0);
  const start = mode === "paper" ? st.capital : 0;
  const net = rows.reduce((s, x) => s + x.n.net, 0);
  const inUse = rows.reduce((s, x) => s + (x.n.openQty * x.n.avgIn) / st.leverage, 0);
  const now = start + flows + net;
  return { start, added: r2(flows), net: r2(net), now: r2(now), inUse: r2(inUse), free: r2(now - inUse) };
}

// ---- Limits (Lesson 7.3) ------------------------------------------------------------

export interface LimitState {
  tradesToday: number;
  rToday: number;
  rWeek: number;
  rMonth: number;
  openRiskRs: number;
  /** Why trading should stop now, or null. */
  stop: string | null;
  tradesLeft: number;
}

export function limitState(all: JournalTrade[], mode: Mode, today: string, st: IntradaySettings): LimitState {
  const rows = live(all, mode).map((t) => ({ t, n: tradeNumbers(t, st.rates) })).filter((x) => x.n.status !== "planned");
  const sum = (xs: typeof rows) => Math.round(xs.reduce((s, x) => s + (x.n.netR ?? 0), 0) * 100) / 100;
  const day = rows.filter((x) => x.t.date === today);
  const week = rows.filter((x) => weekKey(x.t.date) === weekKey(today));
  const month = rows.filter((x) => monthKey(x.t.date) === monthKey(today));
  const rToday = sum(day), rWeek = sum(week), rMonth = sum(month);
  const openRisk = rows.filter((x) => x.n.status === "open")
    .reduce((s, x) => s + Math.max(0, (x.n.avgIn - currentStop(x.t)) * x.t.dir) * x.n.openQty, 0);
  let stop: string | null = null;
  if (rMonth <= -st.monthlyLossR) stop = `Down ${Math.abs(rMonth).toFixed(2)}R this month: the monthly limit of ${st.monthlyLossR}R is reached. Stop and review before trading again.`;
  else if (rWeek <= -st.weeklyLossR) stop = `Down ${Math.abs(rWeek).toFixed(2)}R this week: the weekly limit of ${st.weeklyLossR}R is reached. Resume next Monday.`;
  else if (rToday <= -st.dailyLossR) stop = `Down ${Math.abs(rToday).toFixed(2)}R today: the daily limit of ${st.dailyLossR}R is reached. Stop for the day.`;
  else if (day.length >= st.maxTradesPerDay) stop = `${day.length} trades taken today: the limit of ${st.maxTradesPerDay} is reached. Stop for the day.`;
  return { tradesToday: day.length, rToday, rWeek, rMonth, openRiskRs: r2(openRisk), stop,
           tradesLeft: Math.max(0, st.maxTradesPerDay - day.length) };
}
