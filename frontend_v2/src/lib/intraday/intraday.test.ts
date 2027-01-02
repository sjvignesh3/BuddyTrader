// The intraday engine, pinned three ways:
//   1. against 516 real triggers graded by the course's Python engine
//      (plutus/learn/build.py: find_trigger + evaluate, on the course's 5-minute data);
//   2. against NSE's own files for 31 Dec 2026 and 1 Jan 2027, and the narrow
//      list cprbykgs.com's scanner produced from the same 1 Jan file;
//   3. by properties the morning cards must always have.
import { describe, expect, it } from "vitest";
import fixtureSource from "./__fixtures__/courseTrades.json?raw";
import bhav0101 from "./__fixtures__/bhav_01012027.csv?raw";
import bhav3112 from "./__fixtures__/bhav_31122026.csv?raw";
import fnoSource from "./__fixtures__/fo_mktlots.csv?raw";
import type { Levels } from "../learnCpr";
import { parseBhavcopy, parseFnoList, parseNseDate } from "./bhavcopy";
import {
  DEFAULT_SETTINGS, buildCard, buildContext, evaluate, inferTick, namedLevels, openRead, slabTick, stockPlan,
  type Signal, type StockContext,
} from "./engine";
import { FNO_DEFAULT } from "./fnoDefault";
import {
  adr, atr, corporateActionBreak, crossCheck, mergeBars, nextWeekday, previousPeriod, rangeFlags, weekKey,
  type Bar,
} from "./history";
import { CHECKS, GRADE_RULES, SETUPS, buffer, gradeOf, type Checks, type Dir, type SetupId } from "./rules";
import { narrowRows, scanFile } from "./scan";

interface CourseTrade {
  sym: string; date: string; k: SetupId; d: Dir;
  lv: Record<string, number>; wk: [number, number]; mo: [number, number];
  sig: { t: string; o: number; h: number; l: number; c: number; vwap: number; ema: number; rv: number | null };
  exp: { stop: number; target: number; rr: number; risk: number; grade: "A" | "B" | "C"; qty: number; zone: string;
         checks: Record<string, boolean | number> };
}
const COURSE = (JSON.parse(fixtureSource) as { trades: CourseTrade[] }).trades;

const ctxOf = (t: CourseTrade): StockContext => ({
  sym: t.sym, session: t.date, prev: { d: "", o: 0, h: 0, l: 0, c: 0 },
  lv: t.lv as unknown as Levels,
  lvPrev: null, wk: { tc: t.wk[0], bc: t.wk[1] } as Levels, mo: { tc: t.mo[0], bc: t.mo[1] } as Levels,
  wkInfo: null, moInfo: null, adr: null, atr: null, hi20: null, lo20: null, nr4: null, nr7: null, inside: null,
  ratio520: null, width: "medium", relation: null, tick: null, lot: null, leaving: false,
  from: { wk: "bars", mo: "bars", adr: null, prev2: null }, sessions: 0, warnings: [],
});

const signalOf = (t: CourseTrade): Signal => ({
  time: t.sig.t, close: t.sig.c, low: t.sig.l, high: t.sig.h,
  vwapOk: (t.sig.c - t.sig.vwap) * t.d > 0,
  emaOk: (t.sig.c - t.sig.ema) * t.d > 0,
  volOk: t.sig.rv != null && t.sig.rv >= SETUPS[t.k].volMin,
});

describe("engine against the course's graded trades", () => {
  it("has a useful sample", () => {
    expect(COURSE.length).toBeGreaterThan(500);
    expect(COURSE.filter((t) => t.exp.grade === "A").length).toBeGreaterThanOrEqual(40);
    expect(new Set(COURSE.map((t) => t.k)).size).toBe(4);
  });

  it("gives the same stop, target, reward-to-risk, quantity, checks and grade", () => {
    const bad: string[] = [];
    for (const t of COURSE) {
      const ev = evaluate(ctxOf(t), t.k, t.d, signalOf(t), DEFAULT_SETTINGS);
      const id = `${t.sym} ${t.date} ${t.k} ${t.d}`;
      if (!ev) { bad.push(`${id}: no evaluation`); continue; }
      const e = t.exp, c = e.checks;
      const want: Record<string, unknown> = {
        stop: e.stop, target: e.target, rr: e.rr, risk: e.risk, qty: e.qty, zone: e.zone, grade: e.grade,
        with_trend: c.with_trend, daily_side: c.daily_side, zone_ok: c.zone_ok, rrOk: c.rr, time: c.time,
        vwap: c.vwap, narrow: c.narrow, not_wide: c.not_wide, ema: c.ema, volume: c.volume,
        weekly_with: (c.weekly as number) > 0, weekly_ok: (c.weekly as number) >= 0,
        monthly_ok: (c.monthly as number) >= 0,
      };
      const k = ev.checks;
      const got: Record<string, unknown> = {
        stop: ev.stop, target: ev.target, rr: ev.rr, risk: ev.risk, qty: ev.sizing.qty, zone: ev.zone,
        grade: ev.grade.confirmed,
        with_trend: k.with_trend, daily_side: k.daily_side, zone_ok: k.zone_ok, rrOk: k.rr, time: k.time,
        vwap: k.vwap, narrow: k.narrow, not_wide: k.not_wide, ema: k.ema, volume: k.volume,
        weekly_with: k.weekly_with, weekly_ok: k.weekly_ok, monthly_ok: k.monthly_ok,
      };
      for (const key of Object.keys(want)) {
        if (want[key] !== got[key]) bad.push(`${id}: ${key} course ${String(want[key])} engine ${String(got[key])}`);
      }
      if (ev.grade.possible !== ev.grade.confirmed) bad.push(`${id}: grade left open with every check known`);
    }
    expect(bad.slice(0, 12)).toEqual([]);
  });
});

const PY_BUF = [0.1, 0.2, 0.2, 5.15, 0.05];

describe("rule book", () => {
  const all = (v: boolean | null): Checks =>
    Object.fromEntries(Object.keys(CHECKS).map((id) => [id, v])) as Checks;

  it("grades A, B and C from the rules", () => {
    expect(gradeOf(all(true))).toMatchObject({ confirmed: "A", possible: "A", pending: [] });
    expect(gradeOf({ ...all(true), narrow: false })).toMatchObject({ confirmed: "B", possible: "B" });
    expect(gradeOf({ ...all(true), ema: false, volume: false }).confirmed).toBe("B");
    expect(gradeOf({ ...all(true), ema: false, volume: true }).confirmed).toBe("A");
    expect(gradeOf({ ...all(true), vwap: false })).toMatchObject({ confirmed: "C", possible: "C" });
    expect(gradeOf({ ...all(true), not_wide: false, narrow: false }).confirmed).toBe("C");
    expect(gradeOf({ ...all(true), weekly_ok: false, weekly_with: false }).confirmed).toBe("C");
  });

  it("keeps a grade open while checks are unknown, and names them", () => {
    const g = gradeOf({ ...all(true), time: null, vwap: null, ema: null, volume: null });
    expect(g).toMatchObject({ confirmed: "C", possible: "A" });
    expect(g.pending).toEqual(["time", "vwap", "ema", "volume"]);
    const b = gradeOf({ ...all(true), narrow: false, time: null, vwap: null });
    expect(b).toMatchObject({ confirmed: "C", possible: "B", pending: ["time", "vwap"] });
    // A is still open, B is already certain.
    expect(gradeOf({ ...all(true), ema: null, volume: null })).toMatchObject({ confirmed: "B", possible: "A" });
  });

  it("names only checks that exist", () => {
    for (const r of GRADE_RULES) {
      for (const id of [...r.all, ...r.any.flat()]) expect(CHECKS[id]).toBeDefined();
    }
  });

  it("sizes the stop buffer as the course does", () => {
    expect(buffer(100)).toBe(0.05);
    expect(buffer(1000)).toBe(0.5);
    expect(buffer(2571)).toBeCloseTo(1.3, 9);
    // Values printed by plutus.learn.build._buf for the same prices.
    expect([250, 350, 450, 10350, 50].map(buffer)).toEqual(PY_BUF);
  });
});

describe("NSE files", () => {
  const f0101 = parseBhavcopy(bhav0101);
  const f3112 = parseBhavcopy(bhav3112);
  const fno = parseFnoList(fnoSource);

  it("reads the bhavcopy", () => {
    expect(f0101.date).toBe("2027-01-01");
    expect(f3112.date).toBe("2026-12-31");
    expect(parseNseDate("31-Dec-2026")).toBe("2026-12-31");
    expect(parseNseDate("2026-12-31")).toBeNull();
    const kotak = f0101.rows.find((r) => r.sym === "KOTAKBANK" && r.series === "EQ");
    expect(kotak).toMatchObject({ c: 519.1, last: 519.1 });
    expect(kotak!.h - kotak!.l).toBeCloseTo(8.5, 6);
  });

  it("refuses a file that is not a bhavcopy", () => {
    expect(() => parseBhavcopy("a,b,c\n1,2,3\n")).toThrow(/does not look like NSE's full bhavcopy/);
    expect(() => parseBhavcopy(fnoSource)).toThrow(/Missing column/);
    expect(() => parseFnoList(bhav0101)).toThrow(/lot-size file/);
  });

  it("reads the F&O list, and the bundled copy is the same list", () => {
    expect(Object.keys(fno.stocks).length).toBe(224);
    expect(fno.months).toEqual(["JAN-27", "FEB-27", "MAR-27"]);
    expect(fno.stocks["TECHM"]).toEqual({ lot: 1200, leaving: false });
    expect(fno.stocks["M&M"]).toEqual({ lot: 200, leaving: false });
    expect(Object.keys(fno.stocks).filter((s) => fno.stocks[s]!.leaving).sort()).toEqual(["GODFRYPHLP", "NBCC"]);
    expect(fno.stocks["NIFTY"]).toBeUndefined();
    expect(FNO_DEFAULT.stocks).toEqual(fno.stocks);
  });

  // The 38 stocks cprbykgs.com's scanner listed from this same file (1 Jan 2027, under 0.10%).
  const THEIRS = ("KOTAKBANK NMDC TATACONSUM MPHASIS UPL TECHM SBICARD JSWSTEEL KEI HDFCBANK JINDALSTEL ONGC " +
    "BRITANNIA VOLTAS HDFCAMC LUPIN INDUSINDBK SAIL LT SUNPHARMA HAVELLS POWERINDIA GVT&D BDL RVNL UNITDSPR " +
    "MAHABANK MAZDOCK IOC BAJAJ-AUTO ULTRACEMCO COFORGE VEDL TORNTPHARM GMRAIRPORT ITC OFSS COLPAL").split(" ");

  it("finds the same narrow list as the reference scanner", () => {
    const scan = scanFile(f0101, fno);
    expect(scan.rows.length).toBe(224);
    expect(scan.missing).toEqual([]);
    const mine = narrowRows(scan.rows, 0.1).map((r) => r.sym);
    // WOCKPHARMA is in NSE's F&O file but was not on the reference scanner's stock list.
    expect([...mine].sort()).toEqual([...THEIRS, "WOCKPHARMA"].sort());
    expect(scan.rows.every((r, i, a) => i === 0 || a[i - 1]!.width <= r.width)).toBe(true);
    expect(narrowRows(scan.rows, 0.2).length).toBeGreaterThan(mine.length);
  });

  it("gives the reference scanner's TC, pivot and BC", () => {
    const by = new Map(scanFile(f0101, fno).rows.map((r) => [r.sym, r]));
    const want: Record<string, [number, number, number]> = {
      KOTAKBANK: [519.1, 519.1, 519.1], TECHM: [914.7, 914.63, 914.57], KEI: [3697.55, 3697.03, 3696.52],
      BRITANNIA: [4601.3, 4600.53, 4599.77], COLPAL: [1590.5, 1589.73, 1588.97], OFSS: [9071.75, 9067.5, 9063.25],
      CIPLA: [1493.8, 1489.9, 1486.0], DELHIVERY: [444.6, 439.78, 434.97],
    };
    for (const [sym, [tc, p, bc]] of Object.entries(want)) {
      const lv = by.get(sym)!.lv;
      expect([sym, lv.tc, lv.p, lv.bc]).toEqual([sym, tc, p, bc]);
    }
  });

  it("reads each stock's price step from the file", () => {
    const by = new Map(scanFile(f0101, fno).rows.map((r) => [r.sym, r.tick]));
    expect([by.get("NMDC"), by.get("TECHM"), by.get("LT"), by.get("OFSS"), by.get("BAJAJ-AUTO"), by.get("POWERINDIA")])
      .toEqual([0.01, 0.05, 0.1, 0.5, 1, 5]);
    expect(slabTick(249.99)).toBe(0.01);
    expect(inferTick(650.86, [643.92, 652.57])).toBe(0.01);   // an ETF: the file's prices overrule the slab
  });

  it("chains the two sessions: NSE's previous close is the earlier file's close", () => {
    const earlier = new Map(f3112.rows.filter((r) => r.series === "EQ").map((r) => [r.sym, r.c]));
    for (const r of f0101.rows.filter((x) => x.series === "EQ" && earlier.has(x.sym))) {
      expect([r.sym, r.pc]).toEqual([r.sym, earlier.get(r.sym)]);
    }
  });
});

// ---- History ----------------------------------------------------------------------

const bar = (d: string, h: number, l: number, c: number, pc?: number): Bar => ({ d, o: c, h, l, c, pc, src: "nse" });

/** Weekday bars from `from` to `to`, a gentle zig-zag around `base`. */
function series(from: string, to: string, base = 100): Bar[] {
  const out: Bar[] = [];
  let k = 0;
  for (let d = from; d <= to; d = nextWeekday(d)) {
    const mid = base + (k % 7) - 3;
    out.push(bar(d, mid + 2 + (k % 3), mid - 2, mid + 1));
    k += 1;
  }
  return out;
}

describe("history", () => {
  it("knows the calendar", () => {
    expect(weekKey("2027-01-04")).toBe("2027-01-04");
    expect(weekKey("2027-01-03")).toBe("2026-12-28");
    expect(nextWeekday("2027-01-01")).toBe("2027-01-04");
    expect(nextWeekday("2026-12-31")).toBe("2027-01-01");
  });

  it("takes the previous week and month, and says when they are cut short", () => {
    const bars = series("2026-11-02", "2027-01-01");
    const wk = previousPeriod(bars, "2027-01-04", "week")!;
    expect([wk.from, wk.to, wk.sessions, wk.complete, wk.missing]).toEqual(["2026-12-28", "2027-01-01", 5, true, []]);
    const inWeek = bars.filter((b) => b.d >= "2026-12-28");
    expect(wk.h).toBe(Math.max(...inWeek.map((b) => b.h)));
    expect(wk.l).toBe(Math.min(...inWeek.map((b) => b.l)));
    expect(wk.c).toBe(bars[bars.length - 1]!.c);
    const mo = previousPeriod(bars, "2027-01-04", "month")!;
    expect([mo.from, mo.to, mo.complete]).toEqual(["2026-12-01", "2026-12-31", true]);
    // Mid-week: the previous week is still last week, not the days so far.
    expect(previousPeriod(bars, "2026-12-31", "week")!.to).toBe("2026-12-25");
    // History that starts inside the period cannot vouch for it.
    const short = bars.filter((b) => b.d >= "2026-12-30");
    expect(previousPeriod(short, "2027-01-04", "week")).toMatchObject({ complete: false, sessions: 3 });
    expect(previousPeriod(short, "2027-01-04", "week")!.missing).toEqual(["2026-12-28", "2026-12-29"]);
    expect(previousPeriod([], "2027-01-04", "week")).toBeNull();
  });

  it("computes ADR, ATR and the range flags as the course does", () => {
    const bars = series("2026-11-02", "2027-01-01");
    const last10 = bars.slice(-10);
    expect(adr(bars, "2027-01-04")).toBeCloseTo(last10.reduce((s, b) => s + b.h - b.l, 0) / 10, 9);
    expect(adr(bars.slice(-9), "2027-01-04")).toBeNull();
    expect(atr(bars.slice(-13), "2027-01-04")).toBeNull();
    expect(atr(bars, "2027-01-04")!).toBeGreaterThan(0);
    const quiet = [...bars.slice(0, -1), bar("2027-01-01", 100.5, 100, 100.2)];
    const f = rangeFlags(quiet, "2027-01-04");
    expect([f.nr4, f.nr7]).toEqual([true, true]);
    expect(rangeFlags(bars.slice(-3), "2027-01-04").nr4).toBeNull();
    const prev = bars[bars.length - 2]!;
    const inside = [...bars.slice(0, -1), bar("2027-01-01", prev.h - 0.1, prev.l + 0.1, prev.c)];
    expect(rangeFlags(inside, "2027-01-04").inside).toBe(true);
    expect(rangeFlags(bars, "2027-01-04").hi20).toBe(Math.max(...bars.slice(-20).map((b) => b.h)));
  });

  it("spots a corporate action and a source that disagrees with NSE", () => {
    const a = [bar("2026-12-29", 210, 200, 205), bar("2026-12-30", 212, 204, 210, 205), bar("2026-12-31", 108, 103, 106, 105)];
    expect(corporateActionBreak(a)).toBe("2026-12-31");
    expect(corporateActionBreak(a.slice(0, 2))).toBeNull();
    const yahoo: Bar[] = [{ d: "2026-12-30", o: 205, h: 212, l: 204, c: 210.4, src: "yahoo" },
                          { d: "2026-12-29", o: 201, h: 214, l: 200, c: 205, src: "yahoo" }];
    expect(crossCheck(a, yahoo)).toEqual([{ d: "2026-12-29", field: "h", nse: 210, other: 214, pct: 1.9 }]);
    const merged = mergeBars(yahoo, a.slice(0, 2));
    expect(merged.map((b) => [b.d, b.src, b.h])).toEqual([["2026-12-29", "nse", 210], ["2026-12-30", "nse", 212]]);
  });
});

// ---- Morning cards ----------------------------------------------------------------

describe("morning plan from two real sessions", () => {
  const fno = parseFnoList(fnoSource);
  const a = scanFile(parseBhavcopy(bhav3112), fno);
  const b = scanFile(parseBhavcopy(bhav0101), fno);
  const ctxFor = (sym: string, manual = {}) => {
    const r1 = a.rows.find((r) => r.sym === sym)!, r2 = b.rows.find((r) => r.sym === sym)!;
    return buildContext({ sym, session: "2027-01-04", bars: [r1.bar, r2.bar], tick: r2.tick, lot: r2.lot, manual })!;
  };

  it("builds yesterday's levels and the relation from the files alone", () => {
    const c = ctxFor("TECHM");
    expect(c.prev.d).toBe("2027-01-01");
    expect([c.lv.tc, c.lv.p, c.lv.bc]).toEqual([914.7, 914.63, 914.57]);
    expect(c.relation).not.toBeNull();
    expect(c.from.prev2).toBe("bars");
    // Two sessions cannot vouch for last week or last month.
    expect([c.wk, c.mo, c.adr]).toEqual([null, null, null]);
    expect(c.warnings.length).toBe(2);
  });

  it("accepts typed weekly and monthly values in place of history", () => {
    const c = ctxFor("TECHM", { wk: { h: 930, l: 890, c: 900 }, mo: { h: 940, l: 860, c: 880 }, adr: 18 });
    expect(c.from).toMatchObject({ wk: "typed", mo: "typed", adr: "typed" });
    expect(c.wk!.tc).toBeGreaterThan(c.wk!.bc);
    expect(c.warnings).toEqual([]);
  });

  it("every card's window is valid at both ends and invalid just outside", () => {
    let windows = 0;
    for (const row of b.rows.slice(0, 120)) {
      const ctx = ctxFor(row.sym, { wk: { h: row.bar.h * 1.02, l: row.bar.l * 0.97, c: row.bar.c * 0.99 },
                                     mo: { h: row.bar.h * 1.05, l: row.bar.l * 0.93, c: row.bar.c * 0.98 },
                                     adr: row.bar.c * 0.022 });
      const plan = stockPlan(ctx);
      expect(plan.cards.length).toBe(8);
      for (const card of plan.cards) {
        if (!card.window) { expect(card.status).toBe("skip"); continue; }
        windows += 1;
        const t = ctx.tick!;
        const ok = (close: number) => {
          const ev = evaluate(ctx, card.setup, card.dir, { time: null, close, low: null, high: null, vwapOk: null, emaOk: null, volOk: null });
          return !!ev && ev.checks.rr === true && ev.guards.every((g) => g.ok !== false) && (close - card.level) * card.dir > 0;
        };
        const id = `${row.sym} ${card.key}`;
        expect([id, ok(card.window.near), ok(card.window.far)]).toEqual([id, true, true]);
        expect([id, ok(Math.round((card.window.near - card.dir * t) * 100) / 100)]).toEqual([id, false]);
        expect([id, ok(Math.round((card.window.far + card.dir * t) * 100) / 100)]).toEqual([id, false]);
        expect((card.window.far - card.window.near) * card.dir).toBeGreaterThanOrEqual(0);
        // Stop and target sit on the stock's price step.
        for (const p of [card.atNear!.stop, card.atNear!.target]) {
          expect([id, Math.abs(Math.round(p / t) * t - p) < 1e-6]).toEqual([id, true]);
        }
        expect(card.atNear!.sizing.riskRs).toBeLessThanOrEqual(DEFAULT_SETTINGS.riskRs + 1e-6);
        expect(card.atNear!.sizing.positionValue).toBeLessThanOrEqual(DEFAULT_SETTINGS.capital * DEFAULT_SETTINGS.leverage);
      }
      expect(plan.cards.filter((c) => c.setup === "r1_reject").every((c) => c.status === "skip")).toBe(true);
    }
    expect(windows).toBeGreaterThan(100);
  });

  it("grades by the weekly and monthly side", () => {
    const row = b.rows.find((r) => r.sym === "TECHM")!;
    const c = row.bar.c;
    // Weekly and monthly CPR well below price: longs agree with both, shorts are against the week.
    const up = stockPlan(ctxFor("TECHM", { wk: { h: c * 0.97, l: c * 0.94, c: c * 0.96 }, mo: { h: c * 0.95, l: c * 0.9, c: c * 0.93 }, adr: c * 0.02 }));
    expect(up.long).toBe("A");
    expect(up.short).toBe("skip");
    // The month above price: longs are against it and stop at B.
    const capped = stockPlan(ctxFor("TECHM", { wk: { h: c * 0.97, l: c * 0.94, c: c * 0.96 }, mo: { h: c * 1.1, l: c * 1.05, c: c * 1.08 }, adr: c * 0.02 }));
    expect(capped.long).toBe("B");
    const longA = up.cards.find((k) => k.status === "A")!;
    expect(longA.grade.pending).toEqual(expect.arrayContaining(["time", "vwap"]));
    expect(longA.grade.pending.some((id) => id === "ema" || id === "volume")).toBe(true);
  });

  it("lists what stands between the entry and the target", () => {
    const row = b.rows.find((r) => r.sym === "TECHM")!;
    const base = ctxFor("TECHM");
    // A weekly CPR that is a thin band just under R1: between any entry and the target.
    const x = base.lv.r1 - 1.5;
    const wk = { h: x + 0.05, l: x - 0.05, c: x };
    const ctx = ctxFor("TECHM", { wk, mo: { h: row.bar.c * 0.9, l: row.bar.c * 0.85, c: row.bar.c * 0.88 }, adr: row.bar.c * 0.02 });
    const card = buildCard(ctx, "cpr_break", 1);
    const names = card.inTheWay.map((l) => l.label);
    expect(names.some((n) => n.startsWith("Weekly"))).toBe(true);
    for (const l of card.inTheWay) {
      expect(l.price).toBeGreaterThan(card.level);
      expect(l.price).toBeLessThan(card.target);
    }
    expect(namedLevels(ctx).map((l) => l.price)).toEqual([...namedLevels(ctx).map((l) => l.price)].sort((x, y) => y - x));
  });

  it("puts the right cards in play for each open", () => {
    const row = b.rows.find((r) => r.sym === "TECHM")!;
    const plan = stockPlan(ctxFor("TECHM", { adr: row.bar.c * 0.02 }));
    const lv = plan.ctx.lv;
    const inside = openRead(plan, lv.p);
    expect(inside.zone).toBe("inside");
    expect(inside.first.map((c) => c.key)).toEqual(["cpr_break:1", "cpr_break:-1"]);
    const above = openRead(plan, lv.tc + 1);
    expect(above.zone).toBe("tc_r1");
    expect(above.first.map((c) => c.key)).toEqual(["r1_break:1", "tc_retest:1"]);
    expect(openRead(plan, lv.r1 + 1).first).toEqual([]);
    expect(openRead(plan, lv.s1 - 1).zone).toBe("below_s1");
    expect(above.gapPct).toBeCloseTo(((lv.tc + 1 - row.bar.c) / row.bar.c) * 100, 1);
  });
});
