// -----------------------------------------------------------------------------
// Intraday tools — from stored prices to the morning board (pure).
//
// For each F&O stock in the latest uploaded bhavcopy: gather its history from
// every source, check the sources against each other, build the context and
// the plan. Source order, most trusted first:
//   1. NSE bhavcopy files uploaded on this device
//   2. values typed by hand (they override what the bars give)
//   3. history fetched from Yahoo through the Plutus backend
// -----------------------------------------------------------------------------
import { computeLevels, widthClass, type Levels, type WidthClass } from "../learnCpr";
import type { FnoList } from "./bhavcopy";
import { buildContext, inferTick, stockPlan, type Card, type CardStatus, type StockContext, type StockPlan } from "./engine";
import { corporateActionBreak, crossCheck, mergeBars, nextWeekday, type Bar, type Mismatch } from "./history";
import { fetchedBars, fileDates, nseBars, type BarsState, type IntradayState } from "./store";

export interface DataStatus {
  /** Sessions held from uploaded NSE files. */
  nseDays: number;
  fetchedAt: string | null;
  fetchedDays: number;
  typed: boolean;
  /** Days where the fetched history disagrees with NSE's own file. */
  mismatches: Mismatch[];
  /** Days both sources have, for scale. */
  shared: number;
  /** A split or bonus seen in the NSE files; earlier NSE bars are left out. */
  breakAt: string | null;
  /** The fetched history stops well before yesterday. */
  stale: boolean;
}

export interface BoardRow {
  sym: string;
  bar: Bar;
  lv: Levels;
  width: number;
  cls: WidthClass;
  tick: number;
  turnoverCr: number;
  lot: number;
  leaving: boolean;
  ctx: StockContext | null;
  plan: StockPlan | null;
  data: DataStatus;
}

export interface Board {
  /** Date of the bhavcopy the board is built from; null when none is stored. */
  fileDate: string | null;
  session: string;
  rows: BoardRow[];
  /** F&O symbols the file does not carry. */
  missing: string[];
}

export function sessionOf(fileDate: string, state: IntradayState): string {
  const typed = state.sessionFor[fileDate];
  return typed && typed > fileDate ? typed : nextWeekday(fileDate);
}

export function rowFor(sym: string, fileDate: string, session: string, bars: BarsState, state: IntradayState,
                       fno: FnoList): BoardRow | null {
  const p = bars.files[fileDate]?.[sym];
  if (!p) return null;
  const [o, h, l, c, pc, vol, turnover] = p;
  const lv = computeLevels(h, l, c);
  if (!lv) return null;
  const bar: Bar = { d: fileDate, o, h, l, c, pc, v: vol, src: "nse" };
  let nse = nseBars(sym, bars).filter((b) => b.d <= fileDate);
  const breakAt = corporateActionBreak(nse);
  if (breakAt) nse = nse.filter((b) => b.d >= breakAt);
  const f = fetchedBars(sym, bars);
  const other = (f?.bars ?? []).filter((b) => b.d <= fileDate);
  const nseDates = new Set(nse.map((b) => b.d));
  const lastOther = other[other.length - 1]?.d ?? "";
  const typed = state.manual[sym];
  const tick = inferTick(pc, [o, h, l]);
  const ctx = buildContext({
    sym, session, bars: mergeBars(other, nse), manual: typed ?? null, tick,
    lot: fno.stocks[sym]?.lot ?? null, leaving: fno.stocks[sym]?.leaving ?? false,
  });
  return {
    sym, bar, lv, width: lv.width_pct, cls: widthClass(lv.width_pct), tick,
    turnoverCr: Math.round(turnover ?? 0) / 100,
    lot: fno.stocks[sym]?.lot ?? 0, leaving: fno.stocks[sym]?.leaving ?? false,
    ctx, plan: ctx ? stockPlan(ctx, state.settings) : null,
    data: {
      nseDays: nse.length, fetchedAt: f?.at ?? null, fetchedDays: other.length,
      typed: !!typed && (!!typed.wk || !!typed.mo || typed.adr != null || !!typed.prev2),
      mismatches: crossCheck(nse, other), shared: other.filter((b) => nseDates.has(b.d)).length,
      breakAt,
      // More than a week short of the file: holidays do not explain that.
      stale: other.length > 0 && lastOther < fileDate && daysBetween(lastOther, fileDate) > 7,
    },
  };
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

export function buildBoard(bars: BarsState, state: IntradayState, fno: FnoList, fileDate?: string | null): Board {
  const dates = fileDates(bars);
  const date = fileDate && bars.files[fileDate] ? fileDate : dates[dates.length - 1] ?? null;
  if (!date) return { fileDate: null, session: "", rows: [], missing: [] };
  const session = sessionOf(date, state);
  const rows: BoardRow[] = [];
  const missing: string[] = [];
  for (const sym of Object.keys(fno.stocks)) {
    const row = rowFor(sym, date, session, bars, state, fno);
    if (row) rows.push(row); else missing.push(sym);
  }
  rows.sort((a, b) => a.width - b.width || (a.sym < b.sym ? -1 : 1));
  return { fileDate: date, session, rows, missing: missing.sort() };
}

const RANK: Record<CardStatus, number> = { A: 2, B: 1, skip: 0 };

/**
 * The card to look at first: the best grade, then a clear path to the target,
 * then the most reward for the risk at the nearest valid close. These are
 * facts about the levels, not a forecast.
 */
export function topCard(plan: StockPlan): Card | null {
  const live = plan.cards.filter((c) => c.status !== "skip" && c.atNear);
  if (!live.length) return null;
  return [...live].sort((a, b) =>
    RANK[b.status] - RANK[a.status]
    || a.inTheWay.length - b.inTheWay.length
    || (b.atNear?.rr ?? 0) - (a.atNear?.rr ?? 0))[0] ?? null;
}

/** Best grade first; then a clear path to the target; then more reward for the risk; then the narrower CPR. */
export function byGrade(a: BoardRow, b: BoardRow): number {
  const ra = a.plan ? RANK[a.plan.best] : -1, rb = b.plan ? RANK[b.plan.best] : -1;
  if (ra !== rb) return rb - ra;
  const ta = a.plan ? topCard(a.plan) : null, tb = b.plan ? topCard(b.plan) : null;
  const clear = (t: Card | null) => (t && t.inTheWay.length === 0 ? 1 : 0);
  return clear(tb) - clear(ta) || (tb?.atNear?.rr ?? 0) - (ta?.atNear?.rr ?? 0) || a.width - b.width;
}

/** What the plan still lacks for a full morning grade. */
export function needsHistory(row: BoardRow): boolean {
  return !row.ctx || row.ctx.wk == null || row.ctx.mo == null || row.ctx.adr == null;
}
