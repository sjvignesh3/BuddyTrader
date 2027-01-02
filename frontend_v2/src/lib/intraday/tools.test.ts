// The parts around the engine: the journal's arithmetic, the board built from
// stored prices, the saved document, the optional server mirror and the
// history job. The engine itself is pinned in intraday.test.ts.
import { describe, expect, it } from "vitest";
import bhav0101 from "./__fixtures__/bhav_01012027.csv?raw";
import bhav3112 from "./__fixtures__/bhav_31122026.csv?raw";
import { DEFAULT_RATES, roundTripCost } from "../learnCpr";
import { parseBhavcopy } from "./bhavcopy";
import { buildBoard, byGrade, needsHistory, rowFor, sessionOf, topCard } from "./board";
import { DEFAULT_SETTINGS } from "./engine";
import { FNO_DEFAULT } from "./fnoDefault";
import { addDays, weekday } from "./history";
import { chunks, parseHistory } from "./historyApi";
import { getHistoryJob, runHistoryJob } from "./historyJob";
import {
  capitalState, chargesFor, currentStop, journalStats, limitState, normaliseTrade, tradeNumbers,
  type JournalTrade, type Leg,
} from "./journal";
import {
  emptyState, fetchedBars, fnoOf, getBars, normaliseSettings, normaliseState, pruneDays,
  type BarsState, type IntradayState, type Packed,
} from "./store";
import { decideSync, mergeStates } from "./sync";

// ---- helpers ----------------------------------------------------------------------

let seq = 0;
const leg = (kind: "in" | "out", price: number, qty: number, time = "10:00", reason: Leg["reason"] = kind === "in" ? "entry" : "manual"): Leg =>
  ({ id: `l${seq += 1}`, kind, time, price, qty, reason, note: "" });

function trade(over: Partial<JournalTrade> & { legs: Leg[] }, plan: Partial<JournalTrade["plan"]> = {}): JournalTrade {
  seq += 1;
  return {
    id: `t${seq}`, mode: "paper", date: "2027-01-04", sym: "TEST", dir: 1, setup: "cpr_break",
    plan: { entry: 100, stop: 98, target: 104, qty: 100, rr: 2, grade: "A", checks: {}, window: null, ...plan },
    stops: [], mistakes: [], followed: null, notes: "", chartUrl: "",
    createdAt: `2027-01-04T04:${String(seq % 60).padStart(2, "0")}:00.000Z`, updatedAt: "2027-01-04T05:00:00.000Z",
    ...over,
  };
}

// ---- journal ----------------------------------------------------------------------

describe("journal: one trade", () => {
  it("works out a partial exit, leg by leg", () => {
    const t = trade({ legs: [leg("in", 100, 100, "09:45"), leg("out", 102, 50, "10:40", "partial"), leg("out", 104, 50, "11:55", "target")] });
    const n = tradeNumbers(t);
    expect(n.status).toBe("closed");
    expect([n.inQty, n.outQty, n.openQty]).toEqual([100, 100, 0]);
    expect([n.avgIn, n.avgOut]).toEqual([100, 103]);
    expect(n.riskRs).toBe(200);
    expect(n.exits.map((e) => [e.gross, e.r, e.share])).toEqual([[100, 1, 0.5], [200, 2, 0.5]]);
    expect(n.gross).toBe(300);
    expect(n.grossR).toBe(1.5);
    expect(n.allAtTargetR).toBe(2);
    // Three orders: brokerage 3.00 + 1.53 + 1.56, turnover 20,300, STT on 10,300 sold, stamp on 10,000 bought.
    expect(n.charges).toEqual({ brokerage: 6.09, stt: 2.58, txn: 0.6, sebi: 0.02, stamp: 0.3, gst: 1.21, total: 10.8 });
    expect(n.net).toBe(289.2);
    expect(n.netR).toBe(1.45);
    expect(n.minutes).toBe(130);
    expect(n.problems).toEqual([]);
  });

  it("charges for one entry and one exit equal the course's cost model", () => {
    for (const [dir, entry, exit, qty] of [[1, 1088.1, 1096.7, 45], [-1, 519.1, 514.3, 96], [1, 30220, 30100, 4]] as const) {
      const legs = [leg("in", entry, qty), leg("out", exit, qty)];
      const [buy, sell] = dir > 0 ? [entry * qty, exit * qty] : [exit * qty, entry * qty];
      expect(chargesFor(legs, dir, DEFAULT_RATES)).toEqual(roundTripCost(buy, sell, DEFAULT_RATES));
    }
  });

  it("a short: profit when price falls, STT on the entry side", () => {
    const t = trade({ dir: -1, legs: [leg("in", 200, 10), leg("out", 196, 10)] }, { entry: 200, stop: 202, target: 196 });
    const n = tradeNumbers(t);
    expect([n.gross, n.grossR, n.riskRs]).toEqual([40, 2, 20]);
    expect(n.charges.stt).toBe(0.5);      // 0.025% of the 2,000 sold
    expect(n.charges.stamp).toBe(0.06);   // 0.003% of the 1,960 bought
  });

  it("several entries: average price, and R stays against the first stop after the stop is moved", () => {
    const t = trade({
      legs: [leg("in", 100, 60), leg("in", 101, 40, "10:10", "add"), leg("out", 99.4, 100, "11:00", "trail")],
      stops: [{ time: "10:30", stop: 99.4, note: "moved up" }],
    });
    const n = tradeNumbers(t);
    expect(n.avgIn).toBe(100.4);
    expect(n.riskPerShare).toBe(2.4);
    expect(n.riskRs).toBe(240);
    expect(n.gross).toBe(-100);
    expect(n.grossR).toBe(-0.42);
    expect(n.slippageR).toBe(0.17);      // filled 0.40 worse than planned, on 2.40 of risk
    expect(currentStop(t)).toBe(99.4);
  });

  it("an open trade keeps what is booked and what is still held apart", () => {
    const n = tradeNumbers(trade({ legs: [leg("in", 100, 100), leg("out", 102, 40, "10:30", "partial")] }));
    expect(n.status).toBe("open");
    expect([n.openQty, n.gross]).toEqual([60, 80]);
    expect(n.minutes).toBe(30);
    expect(tradeNumbers(trade({ legs: [] })).status).toBe("planned");
  });

  it("flags legs that cannot be right instead of guessing", () => {
    const over = tradeNumbers(trade({ legs: [leg("in", 100, 10), leg("out", 101, 15)] }));
    expect(over.problems[0]).toMatch(/15 shares but only 10/);
    const wrong = tradeNumbers(trade({ legs: [leg("in", 100, 10)] }, { stop: 103 }));
    expect(wrong.problems[0]).toMatch(/wrong side/);
    expect([wrong.riskRs, wrong.netR]).toEqual([0, null]);
    // Blank rows being typed are ignored, not counted as orders.
    const blank = tradeNumbers(trade({ legs: [leg("in", 100, 10), leg("out", 0, 10), leg("out", 101, 0)] }));
    expect([blank.outQty, blank.status]).toEqual([0, "open"]);
  });

  it("reads back anything that was once saved", () => {
    expect(normaliseTrade(null)).toBeNull();
    expect(normaliseTrade({ id: "x" })).toBeNull();
    const t = normaliseTrade({ id: "x", sym: "tcs", dir: -1, setup: "nonsense", legs: [{ kind: "out", price: "12", qty: 3 }, "junk"], plan: { stop: 5 } });
    expect(t).toMatchObject({ sym: "TCS", dir: -1, setup: "other", mode: "paper", followed: null, mistakes: [] });
    expect(t!.legs).toHaveLength(1);
    expect(t!.legs[0]).toMatchObject({ kind: "out", price: 0, qty: 3, reason: "manual" });
    expect(t!.plan).toMatchObject({ stop: 5, entry: 0, grade: "", window: null });
  });
});

describe("journal: the book", () => {
  const win = trade({ legs: [leg("in", 100, 100, "09:45"), leg("out", 104, 100, "11:00", "target")] });
  const loss = trade({ setup: "r1_break", mistakes: ["Chased the move"], followed: false,
                       legs: [leg("in", 100, 100, "10:20"), leg("out", 98, 100, "10:50", "stop")] }, { grade: "B" });
  const loss2 = trade({ date: "2027-01-05", followed: true, legs: [leg("in", 100, 100, "13:05"), leg("out", 98, 100, "13:30", "stop")] });
  const open = trade({ date: "2027-01-05", legs: [leg("in", 500, 30, "09:50")] }, { entry: 500, stop: 495, target: 510 });
  const real = trade({ mode: "real", legs: [leg("in", 100, 100), leg("out", 90, 100)] });
  const gone = trade({ deleted: true, legs: [leg("in", 100, 100), leg("out", 50, 100)] });
  const all = [win, loss, loss2, open, real, gone];

  it("counts only the chosen book and never a deleted trade", () => {
    const s = journalStats(all, "paper");
    expect([s.trades, s.closed, s.open, s.wins, s.losses]).toEqual([4, 3, 1, 1, 2]);
    expect(s.winPct).toBe(33.3);
    expect(s.netR).toBe(Math.round(((tradeNumbers(win).netR ?? 0) + (tradeNumbers(loss).netR ?? 0) + (tradeNumbers(loss2).netR ?? 0)) * 100) / 100);
    expect(s.curve.map((p) => p.r)).toEqual([1.95, 0.9, -0.15]);
    expect(s.maxDrawdownR).toBe(2.1);
    expect(s.bySetup.map((b) => [b.key, b.trades, b.wins])).toEqual([["cpr_break", 2, 1], ["r1_break", 1, 0]]);
    expect(s.byGrade.map((b) => [b.key, b.trades])).toEqual([["A", 2], ["B", 1]]);
    expect(s.byMistake.map((b) => [b.key, b.trades])).toEqual([["No mistake tagged", 2], ["Chased the move", 1]]);
    expect(s.byHour.map((b) => b.key).sort()).toEqual(["09:00", "10:00", "13:00"]);
    expect(s.followedPct).toBe(50);
    expect(journalStats(all, "real").closed).toBe(1);
  });

  it("capital: start, result, margin held by open trades", () => {
    const c = capitalState(all, [{ id: "c1", mode: "paper", date: "2027-01-04", amount: 5000, note: "", at: "x" },
                                 { id: "c2", mode: "real", date: "2027-01-04", amount: 20000, note: "", at: "y" }], "paper", DEFAULT_SETTINGS);
    const net = tradeNumbers(win).net + tradeNumbers(loss).net + tradeNumbers(loss2).net + tradeNumbers(open).net;
    expect(c.start).toBe(30000);
    expect(c.added).toBe(5000);
    expect(c.net).toBeCloseTo(net, 2);
    expect(c.now).toBeCloseTo(35000 + net, 2);
    expect(c.inUse).toBe(3000);                        // 30 × 500 at 5×
    expect(c.free).toBeCloseTo(32000 + net, 2);
    const r = capitalState(all, [{ id: "c2", mode: "real", date: "2027-01-04", amount: 20000, note: "", at: "y" }], "real", DEFAULT_SETTINGS);
    expect([r.start, r.added]).toEqual([0, 20000]);    // the real book starts from the money recorded
    expect(r.now).toBeCloseTo(20000 + tradeNumbers(real).net, 2);
  });

  it("limits from Lesson 7.3: two trades, or −2R, ends the day", () => {
    expect([DEFAULT_SETTINGS.maxTradesPerDay, DEFAULT_SETTINGS.dailyLossR, DEFAULT_SETTINGS.weeklyLossR, DEFAULT_SETTINGS.monthlyLossR]).toEqual([2, 2, 5, 10]);
    const day1 = limitState(all, "paper", "2027-01-04", DEFAULT_SETTINGS);
    expect(day1.tradesToday).toBe(2);
    expect(day1.stop).toMatch(/2 trades taken today/);
    const none = limitState(all, "paper", "2027-01-06", DEFAULT_SETTINGS);
    expect([none.tradesToday, none.stop, none.tradesLeft]).toEqual([0, null, 2]);
    // The week so far: +1.95, −1.05, −1.05, and −0.04 for the entry charges already paid on the open trade.
    expect(none.rWeek).toBe(-0.19);
    expect(none.openRiskRs).toBe(150);                 // 30 shares × 5 to the stop
    const bad = trade({ date: "2027-01-06", legs: [leg("in", 100, 100), leg("out", 95.5, 100)] });
    expect(limitState([...all, bad], "paper", "2027-01-06", DEFAULT_SETTINGS).stop).toMatch(/daily limit of 2R/);
    const loose = { ...DEFAULT_SETTINGS, dailyLossR: 9, weeklyLossR: 2 };
    expect(limitState([...all, bad], "paper", "2027-01-06", loose).stop).toMatch(/weekly limit of 2R/);
    // A planned trade with no entry yet is not a trade taken.
    expect(limitState([trade({ date: "2027-01-06", legs: [] })], "paper", "2027-01-06", DEFAULT_SETTINGS).tradesToday).toBe(0);
  });
});

// ---- the board ----------------------------------------------------------------------

const pack = (text: string): [string, Record<string, Packed>] => {
  const f = parseBhavcopy(text);
  const day: Record<string, Packed> = {};
  for (const r of f.rows) if (r.series === "EQ" && r.sym in FNO_DEFAULT.stocks) day[r.sym] = [r.o, r.h, r.l, r.c, r.pc, r.vol, r.turnover];
  return [f.date, day];
};
const [D1, DAY1] = pack(bhav3112);
const [D2, DAY2] = pack(bhav0101);
const twoFiles = (): BarsState => ({ files: { [D1]: DAY1, [D2]: DAY2 }, fetched: {} });

/** A made-up but consistent daily history that ends on the two NSE days. */
function history(sym: string, days = 90, tweak?: (d: string, b: number[]) => number[]): BarsState["fetched"][string] {
  const out: [string, number, number, number, number, number][] = [];
  let d = D1;
  for (let k = 0; k < days; k += 1) {
    d = addDays(d, -1);
    while (weekday(d) === 0 || weekday(d) === 6) d = addDays(d, -1);
    const base = DAY1[sym]![3] * (1 + 0.001 * ((k * 7) % 11 - 5));
    out.unshift([d, base, base * 1.01, base * 0.99, base * 1.002, 1000]);
  }
  for (const [date, day] of [[D1, DAY1], [D2, DAY2]] as const) {
    const p = day[sym]!;
    const row = [p[0], p[1], p[2], p[3]];
    const [o, h, l, c] = tweak ? tweak(date, row) : row;
    out.push([date, o!, h!, l!, c!, p[5]]);
  }
  return { at: "2027-01-02T03:00:00.000Z", bars: out };
}

describe("the board", () => {
  const state = emptyState();

  it("reads the latest file and plans the next weekday", () => {
    const b = buildBoard(twoFiles(), state, FNO_DEFAULT);
    expect([b.fileDate, b.session]).toEqual(["2027-01-01", "2027-01-04"]);
    expect(b.rows).toHaveLength(224);
    expect(b.missing).toEqual([]);
    expect(b.rows.filter((r) => r.width < 0.1)).toHaveLength(39);
    expect(b.rows[0]!.width).toBeLessThanOrEqual(b.rows[1]!.width);
    expect(buildBoard({ files: {}, fetched: {} }, state, FNO_DEFAULT).fileDate).toBeNull();
    // An older file can be asked for by date.
    expect(buildBoard(twoFiles(), state, FNO_DEFAULT, D1).session).toBe("2027-01-01");
  });

  it("the trading day can be moved past a holiday, never backwards", () => {
    expect(sessionOf(D2, { ...state, sessionFor: { [D2]: "2027-01-05" } })).toBe("2027-01-05");
    expect(sessionOf(D2, { ...state, sessionFor: { [D2]: "2026-12-30" } })).toBe("2027-01-04");
  });

  it("with NSE files only: levels and yesterday-vs-day-before are known, weekly and monthly are not guessed", () => {
    const row = rowFor("KOTAKBANK", D2, "2027-01-04", twoFiles(), state, FNO_DEFAULT)!;
    expect(row.bar.c).toBe(519.1);
    expect(row.ctx!.lvPrev).not.toBeNull();
    expect([row.ctx!.wk, row.ctx!.mo, row.ctx!.adr]).toEqual([null, null, null]);
    expect(needsHistory(row)).toBe(true);
    expect(row.data).toMatchObject({ nseDays: 2, fetchedDays: 0, typed: false, mismatches: [], breakAt: null, stale: false });
    expect(row.plan!.cards).toHaveLength(8);
  });

  it("fetched history fills the rest, and NSE's own numbers win on the days both have", () => {
    const bars = { ...twoFiles(), fetched: { KOTAKBANK: history("KOTAKBANK") } };
    const row = rowFor("KOTAKBANK", D2, "2027-01-04", bars, state, FNO_DEFAULT)!;
    expect(needsHistory(row)).toBe(false);
    expect(row.ctx!.from).toMatchObject({ wk: "bars", mo: "bars", adr: "bars" });
    expect(row.data).toMatchObject({ shared: 2, mismatches: [], stale: false });
    // The week before the session is 28 Dec to 1 Jan; its last two days are NSE's.
    expect(row.ctx!.wkInfo!.to).toBe("2027-01-01");
    expect(row.ctx!.wkInfo!.h).toBeGreaterThanOrEqual(Math.max(DAY1.KOTAKBANK![1], DAY2.KOTAKBANK![1]));
  });

  it("a fetched high that disagrees with NSE is reported, and NSE's high is the one used", () => {
    const bad = history("KOTAKBANK", 90, (d, b) => (d === D2 ? [b[0]!, b[1]! * 1.02, b[2]!, b[3]!] : b));
    const row = rowFor("KOTAKBANK", D2, "2027-01-04", { ...twoFiles(), fetched: { KOTAKBANK: bad } }, state, FNO_DEFAULT)!;
    expect(row.data.mismatches).toHaveLength(1);
    expect(row.data.mismatches[0]).toMatchObject({ d: D2, field: "h", nse: DAY2.KOTAKBANK![1] });
    expect(row.ctx!.prev.h).toBe(DAY2.KOTAKBANK![1]);
  });

  it("history that stops short of the file is called stale; a fetch newer than the file is ignored", () => {
    const old = history("KOTAKBANK");
    old.bars = old.bars.filter((b) => b[0] < "2026-12-20");
    const row = rowFor("KOTAKBANK", D2, "2027-01-04", { ...twoFiles(), fetched: { KOTAKBANK: old } }, state, FNO_DEFAULT)!;
    expect(row.data.stale).toBe(true);
    const future = history("KOTAKBANK");
    future.bars.push(["2027-01-04", 1, 2, 0.5, 1, 0]);      // today's half-made candle
    const r2 = rowFor("KOTAKBANK", D2, "2027-01-04", { ...twoFiles(), fetched: { KOTAKBANK: future } }, state, FNO_DEFAULT)!;
    expect(r2.data.fetchedDays).toBe(92);
    expect(r2.ctx!.prev.d).toBe(D2);
  });

  it("typed values overrule the history and are marked as typed", () => {
    const typed: IntradayState = { ...state, manual: { KOTAKBANK: { at: "x", wk: { h: 530, l: 500, c: 520 }, adr: 9.5 } } };
    const row = rowFor("KOTAKBANK", D2, "2027-01-04", { ...twoFiles(), fetched: { KOTAKBANK: history("KOTAKBANK") } }, typed, FNO_DEFAULT)!;
    expect(row.ctx!.from).toMatchObject({ wk: "typed", adr: "typed", mo: "bars" });
    expect(row.ctx!.adr).toBe(9.5);
    expect(row.data.typed).toBe(true);
    // Typed values alone are enough: no fetch needed.
    const only: IntradayState = { ...state, manual: { KOTAKBANK: { at: "x", wk: { h: 530, l: 500, c: 520 }, mo: { h: 540, l: 480, c: 521 }, adr: 9.5 } } };
    expect(needsHistory(rowFor("KOTAKBANK", D2, "2027-01-04", twoFiles(), only, FNO_DEFAULT)!)).toBe(false);
  });

  it("a split between two NSE files drops the older file for that stock", () => {
    const bars = twoFiles();
    const p = bars.files[D2]!.KOTAKBANK!;
    bars.files[D2] = { ...bars.files[D2]!, KOTAKBANK: [p[0], p[1], p[2], p[3], p[4] / 2, p[5], p[6]] };   // previous close halved
    const row = rowFor("KOTAKBANK", D2, "2027-01-04", bars, state, FNO_DEFAULT)!;
    expect(row.data.breakAt).toBe(D2);
    expect(row.data.nseDays).toBe(1);
    expect(row.ctx!.lvPrev).toBeNull();
  });

  it("a stock missing from the file, or not in F&O, gives no row", () => {
    expect(rowFor("NOSUCH", D2, "2027-01-04", twoFiles(), state, FNO_DEFAULT)).toBeNull();
    const b = buildBoard({ files: { [D2]: { KOTAKBANK: DAY2.KOTAKBANK! } }, fetched: {} }, state, FNO_DEFAULT);
    expect(b.rows.map((r) => r.sym)).toEqual(["KOTAKBANK"]);
    expect(b.missing).toHaveLength(223);
  });

  it("sorting by grade: best grade, then a clear path to the target, then reward-to-risk", () => {
    const bars = twoFiles();
    for (const sym of Object.keys(DAY2)) bars.fetched[sym] = history(sym);
    const rows = buildBoard(bars, state, FNO_DEFAULT).rows.filter((r) => r.width < 0.1).sort(byGrade);
    const rank = { A: 2, B: 1, skip: 0 } as const;
    const key = (r: (typeof rows)[number]) => {
      const t = topCard(r.plan!);
      return [rank[r.plan!.best], t && t.inTheWay.length === 0 ? 1 : 0, t?.atNear?.rr ?? 0] as const;
    };
    expect(rows.length).toBe(39);
    for (let k = 1; k < rows.length; k += 1) {
      const a = key(rows[k - 1]!), b = key(rows[k]!);
      const order = a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
      expect(order).toBeGreaterThanOrEqual(0);
    }
    for (const r of rows) {
      const t = topCard(r.plan!);
      if (r.plan!.best === "skip") expect(t).toBeNull();
      else {
        expect(t!.status).toBe(r.plan!.best);
        expect(t!.atNear!.rr).toBeGreaterThanOrEqual(1.5);
      }
    }
  });
});

// ---- the saved document ---------------------------------------------------------------

describe("the saved document", () => {
  it("fills anything missing with the defaults and never throws", () => {
    for (const raw of [null, 7, "x", [], {}, { settings: "no", journal: {}, day: [], fno: { list: 3 } }]) {
      const s = normaliseState(raw);
      expect(s.settings).toEqual(DEFAULT_SETTINGS);
      expect([s.journal, s.cash, s.fno, s.mode]).toEqual([[], [], null, "paper"]);
    }
    expect(fnoOf(emptyState()).bundled).toBe(true);
    expect(Object.keys(fnoOf(emptyState()).list.stocks)).toHaveLength(224);
  });

  it("keeps good settings, replaces bad ones one by one", () => {
    const s = normaliseSettings({ capital: 50000, riskRs: -5, leverage: "4", narrowBelow: 0.2, stopFloorPct: 0, rates: { gstPct: 0, brokerageCap: "x" } });
    expect(s).toMatchObject({ capital: 50000, riskRs: 150, leverage: 5, narrowBelow: 0.2, stopFloorPct: 0, weeklyLossR: 5 });
    expect(s.rates).toEqual({ ...DEFAULT_RATES, gstPct: 0 });
  });

  it("drops trades that cannot be read and keeps the rest", () => {
    const s = normaliseState({ mode: "real", journal: [{ id: "a", sym: "TCS" }, "junk", { sym: "no id" }] });
    expect(s.mode).toBe("real");
    expect(s.journal.map((t) => t.id)).toEqual(["a"]);
  });

  it("keeps the notes of the most recent sessions only", () => {
    const day: IntradayState["day"] = {};
    for (let k = 1; k <= 20; k += 1) day[`2027-01-${String(k).padStart(2, "0")}`] = {};
    const kept = Object.keys(pruneDays(day));
    expect(kept).toHaveLength(15);
    expect(kept[0]).toBe("2027-01-06");
  });
});

// ---- the server mirror ------------------------------------------------------------------

describe("the server mirror", () => {
  const at = (stamp: string, over: Partial<IntradayState> = {}): IntradayState => ({ ...emptyState(), updatedAt: stamp, ...over });

  it("decides who wins from the last stamp this browser saw", () => {
    expect(decideSync(at(""), null, "")).toBe("same");
    expect(decideSync(at("b"), null, "")).toBe("push");
    expect(decideSync(at(""), at("b"), "")).toBe("pull");
    expect(decideSync(at("b"), at("b"), "a")).toBe("same");
    expect(decideSync(at("c"), at("b"), "b")).toBe("push");
    expect(decideSync(at("b"), at("c"), "b")).toBe("pull");
    expect(decideSync(at("c"), at("d"), "b")).toBe("merge");
  });

  it("merging never drops a trade, and the copy edited later wins", () => {
    const t1 = trade({ id: "same", notes: "older", updatedAt: "2027-01-04T05:00:00.000Z", legs: [leg("in", 100, 10)] });
    const t1b = { ...t1, notes: "newer", updatedAt: "2027-01-04T09:00:00.000Z", legs: [...t1.legs, leg("out", 103, 10)] };
    const mine = trade({ id: "mine", legs: [] });
    const theirs = trade({ id: "theirs", legs: [] });
    const removed = trade({ id: "gone", legs: [], updatedAt: "2027-01-04T06:00:00.000Z" });
    const a = at("2027-01-04T10:00:00.000Z", { journal: [t1b, mine, { ...removed, deleted: true, updatedAt: "2027-01-04T08:00:00.000Z" }],
                                               settings: { ...DEFAULT_SETTINGS, capital: 40000 },
                                               manual: { TCS: { at: "2", adr: 50 } }, day: { "2027-01-04": { TCS: { open: "10", range15: "", picked: false, signals: {} } } } });
    const b = at("2027-01-04T11:00:00.000Z", { journal: [t1, theirs, removed], mode: "real",
                                               manual: { TCS: { at: "1", adr: 40 }, INFY: { at: "1", adr: 20 } },
                                               cash: [{ id: "c", mode: "real", date: "2027-01-04", amount: 1, note: "", at: "z" }],
                                               day: { "2027-01-04": { INFY: { open: "5", range15: "", picked: false, signals: {} } } } });
    for (const m of [mergeStates(a, b), mergeStates(b, a)]) {
      expect(m.journal.map((t) => t.id).sort()).toEqual(["gone", "mine", "same", "theirs"]);
      expect(m.journal.find((t) => t.id === "same")!.notes).toBe("newer");
      expect(m.journal.find((t) => t.id === "gone")!.deleted).toBe(true);      // a delete is not undone by the other device
      expect(m.updatedAt).toBe("2027-01-04T11:00:00.000Z");
      expect(m.mode).toBe("real");                                              // settings and mode follow the newer document
      expect(m.settings.capital).toBe(30000);
      expect(m.manual.TCS!.adr).toBe(50);
      expect(Object.keys(m.manual).sort()).toEqual(["INFY", "TCS"]);
      expect(Object.keys(m.day["2027-01-04"]!).sort()).toEqual(["INFY", "TCS"]);
      expect(m.cash).toHaveLength(1);
    }
  });
});

// ---- history ------------------------------------------------------------------------------

describe("the history button", () => {
  it("keeps only usable candles from the reply", () => {
    const r = parseHistory({
      bars: { TCS: [["2027-01-01", 10, 11, 9, 10.5, 100], ["2026-12-31", 9, 10, 8, 9.5, 50], ["2026-12-30", 9, 8, 9, 9, 1], ["x", 0, 1, 1, 1], "junk", [5]],
              INFY: [["2027-01-01", 0, 0, 0, 0, 0]], WIPRO: "nope" },
      errors: { SBIN: "empty history" },
    });
    expect(r.bars.TCS!.map((b) => b.d)).toEqual(["2026-12-31", "2027-01-01"]);
    expect(r.bars.TCS![1]).toEqual({ d: "2027-01-01", o: 10, h: 11, l: 9, c: 10.5, v: 100, src: "yahoo" });
    expect(Object.keys(r.bars)).toEqual(["TCS"]);
    expect(r.errors).toEqual({ INFY: "No usable candles came back.", SBIN: "empty history" });
    expect(parseHistory(null)).toEqual({ bars: {}, errors: {} });
    expect(chunks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it("one stock failing does not stop the others, and the result is stored", async () => {
    const calls: string[][] = [];
    const job = await runHistoryJob(["AAA", "BBB", "CCC"], async (syms) => {
      calls.push(syms);
      return { bars: { AAA: [{ d: "2027-01-01", o: 1, h: 2, l: 1, c: 2, v: 5, src: "yahoo" as const }], CCC: [{ d: "2027-01-01", o: 3, h: 4, l: 3, c: 4, src: "yahoo" as const }] },
               errors: { BBB: "Yahoo returned nothing" } };
    });
    expect(calls).toEqual([["AAA", "BBB", "CCC"]]);
    expect(job).toMatchObject({ running: false, total: 3, done: 3, ok: ["AAA", "CCC"], failed: { BBB: "Yahoo returned nothing" }, error: null });
    expect(fetchedBars("AAA", getBars())!.bars).toEqual([{ d: "2027-01-01", o: 1, h: 2, l: 1, c: 2, v: 5, src: "yahoo" }]);
    expect(fetchedBars("BBB", getBars())).toBeNull();
  });

  it("a server that cannot be reached ends the job with a plain reason for every stock", async () => {
    const syms = Array.from({ length: 30 }, (_, k) => `S${k}`);
    let calls = 0;
    const job = await runHistoryJob(syms, async () => { calls += 1; throw new Error("The Plutus server could not be reached."); });
    expect(calls).toBe(2);                                   // gives up after two dead calls, not thirty
    expect(job.running).toBe(false);
    expect(job.done).toBe(30);
    expect(Object.keys(job.failed)).toHaveLength(30);
    expect(job.error).toMatch(/could not be reached/);
    expect(getHistoryJob().ok).toEqual([]);
  });

  it("a failure in the middle is reported for those stocks only", async () => {
    const syms = Array.from({ length: 20 }, (_, k) => `T${k}`);
    let n = 0;
    const job = await runHistoryJob(syms, async (group) => {
      n += 1;
      if (n === 2) throw new Error("timeout");
      return { bars: Object.fromEntries(group.map((s) => [s, [{ d: "2027-01-01", o: 1, h: 2, l: 1, c: 2, src: "yahoo" as const }]])), errors: {} };
    });
    expect(job.ok).toHaveLength(12);
    expect(Object.keys(job.failed)).toHaveLength(8);
    expect(Object.values(job.failed).every((m) => m === "timeout")).toBe(true);
  });
});
