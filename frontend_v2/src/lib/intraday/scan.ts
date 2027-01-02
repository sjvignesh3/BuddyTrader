// -----------------------------------------------------------------------------
// Intraday tools — the narrow-CPR scan.
//
// One bhavcopy + the F&O list -> tomorrow's CPR for every F&O share, narrowest
// first. Only the EQ series is read: ETFs, bonds and trade-for-trade series are
// left out, and so is any F&O symbol the file does not carry.
// -----------------------------------------------------------------------------
import { computeLevels, widthClass, type Levels, type WidthClass } from "../learnCpr";
import type { BhavFile, FnoList } from "./bhavcopy";
import { inferTick } from "./engine";
import type { Bar } from "./history";

export interface ScanRow {
  sym: string;
  bar: Bar;
  lv: Levels;
  /** CPR width, percent of the pivot. */
  width: number;
  cls: WidthClass;
  tick: number;
  /** Turnover in crore rupees. */
  turnoverCr: number;
  lot: number;
  leaving: boolean;
}

export interface ScanResult {
  date: string;
  rows: ScanRow[];
  /** F&O symbols with no EQ row in the file. */
  missing: string[];
}

export function scanFile(file: BhavFile, fno: FnoList): ScanResult {
  const rows: ScanRow[] = [];
  const seen = new Set<string>();
  for (const r of file.rows) {
    const f = fno.stocks[r.sym];
    if (!f || r.series !== "EQ") continue;
    const lv = computeLevels(r.h, r.l, r.c);
    if (!lv) continue;
    seen.add(r.sym);
    rows.push({
      sym: r.sym,
      bar: { d: file.date, o: r.o, h: r.h, l: r.l, c: r.c, v: r.vol, pc: r.pc, src: "nse" },
      lv, width: lv.width_pct, cls: widthClass(lv.width_pct),
      tick: inferTick(r.pc, [r.o, r.h, r.l, r.last]),
      turnoverCr: Math.round(r.turnover) / 100, lot: f.lot, leaving: f.leaving,
    });
  }
  rows.sort((a, b) => a.width - b.width || (a.sym < b.sym ? -1 : 1));
  return { date: file.date, rows, missing: Object.keys(fno.stocks).filter((s) => !seen.has(s)).sort() };
}

/** Rows whose CPR width is below the cut-off (percent of the pivot). */
export function narrowRows(rows: ScanRow[], below: number): ScanRow[] {
  return rows.filter((r) => r.width < below);
}
