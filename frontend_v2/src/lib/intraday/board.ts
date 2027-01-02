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
import { buildContext, inferTick, stockPlan, type StockContext, type StockPlan } from "./engine";
import { corporateActionBreak, crossCheck, mergeBars, nextWeekday, type Bar, type Mismatch } from "./history";
import { planPick, type Pick } from "./shortlist";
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
  /** The card to look at first, with its shortlist score. Null when nothing is tradable. */
  pick: Pick | null;
  /** Weekly CPR, monthly CPR and ADR are all known, so the score is not a guess. */
  complete: boolean;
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
  const plan = ctx ? stockPlan(ctx, state.settings) : null;
  return {
    sym, bar, lv, width: lv.width_pct, cls: widthClass(lv.width_pct), tick,
    turnoverCr: Math.round(turnover ?? 0) / 100,
    lot: fno.stocks[sym]?.lot ?? 0, leaving: fno.stocks[sym]?.leaving ?? false,
    ctx, plan, pick: plan ? planPick(plan) : null,
    complete: !!ctx && ctx.wk != null && ctx.mo != null && ctx.adr != null,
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

/** What the plan still lacks for a full morning grade. */
export function needsHistory(row: BoardRow): boolean {
  return !row.complete;
}
