// The built practice data (public/learn): every scenario and replay session
// points at a real day file, the numbers inside agree with each other, and the
// figures the lessons quote about the set are the ones the data holds.
import { describe, expect, it } from "vitest";
import indexSource from "../../public/learn/index.json?raw";
import { LESSONS } from "./content";
import type { DayData, LearnIndex } from "./types";

const INDEX = JSON.parse(indexSource) as LearnIndex;
const RAW = import.meta.glob("../../public/learn/days/*.json", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const DAYS: Record<string, DayData> = Object.fromEntries(
  Object.entries(RAW).map(([path, text]) => [path.replace(/^.*\/(d\d+)\.json$/, "$1"), JSON.parse(text) as DayData]));

const COURSE_SCENARIOS = 72, COURSE_REPLAYS = 120, TOTAL = 300;
const noTrade = (kind: string) => kind === "inside_cpr" || kind === "extended";
const lessonText = (id: string) => {
  const l = LESSONS.find((x) => x.id === id)!;
  return l.summary + "\n" + l.blocks.map((b) => JSON.stringify(b)).join("\n");
};

describe("practice data: the scenario bank", () => {
  const sc = INDEX.scenarios;

  it("holds 300 scenarios, numbered in order, each on its own day", () => {
    expect(sc).toHaveLength(TOTAL);
    expect(sc.map((s) => s.id)).toEqual(sc.map((_, k) => `s${String(k + 1).padStart(3, "0")}`));
    expect(new Set(sc.map((s) => s.day)).size).toBe(TOTAL);
    expect(INDEX.practice!.scenarios).toBe(TOTAL - COURSE_SCENARIOS);
  });

  it("freezes each one at a real candle of a day file that exists", () => {
    for (const s of sc) {
      const d = DAYS[s.day];
      expect(d, `${s.id} -> ${s.day}`).toBeDefined();
      const candle = d!.c[s.i];
      expect(candle, s.id).toBeDefined();
      expect(candle![0]).toBe(s.time);
      expect(s.time >= "09:30" && s.time <= "14:30", `${s.id} at ${s.time}`).toBe(true);
      // The rule-based entry is the close of the decision candle.
      if (s.entry !== undefined) expect(s.entry).toBeCloseTo(candle![4], 2);
      if (s.out) expect(s.out.exit_i).toBeGreaterThan(s.i);
    }
  });

  it("has a plan that makes sense wherever it has one", () => {
    for (const s of sc) {
      if (s.entry === undefined || s.stop === undefined || s.target === undefined) continue;
      expect([1, -1]).toContain(s.dir);
      expect((s.entry - s.stop) * s.dir, s.id).toBeGreaterThan(0);
      expect((s.target - s.entry) * s.dir, s.id).toBeGreaterThan(0);
      const rr = ((s.target - s.entry) * s.dir) / ((s.entry - s.stop) * s.dir);
      if (s.rr !== undefined) expect(Math.abs(rr - s.rr), s.id).toBeLessThan(0.02);
      // A or B always means reward of at least 1.5 times the risk.
      if (s.grade !== "C") expect(rr, s.id).toBeGreaterThanOrEqual(1.5 - 0.01);
      if (noTrade(s.kind)) expect(s.grade).toBe("C");
    }
  });

  it("keeps the mix the lesson states", () => {
    const count = (f: (s: (typeof sc)[number]) => boolean) => sc.filter(f).length;
    const a = count((s) => s.grade === "A"), b = count((s) => s.grade === "B");
    const c = count((s) => s.grade === "C" && !noTrade(s.kind)), none = count((s) => noTrade(s.kind));
    expect([a, b, c, none]).toEqual([99, 75, 75, 51]);
    const text = lessonText("10.2");
    expect(text).toContain(`**${a} A-grade, ${b} B-grade and ${c} C-grade triggers, and ${none} no-trade situations**`);
    expect(text).toContain(`${TOTAL} real moments`);
    const extraStocks = new Set(sc.slice(COURSE_SCENARIOS).map((s) => DAYS[s.day]!.sym)).size;
    expect(text).toContain(`from ${extraStocks} other stocks`);
    // Spread over many stocks: no stock supplies more than two of the scenarios added in one round.
    for (const [from, to] of [[COURSE_SCENARIOS, 200], [200, TOTAL]] as const) {
      const per = new Map<string, number>();
      for (const s of sc.slice(from, to)) per.set(DAYS[s.day]!.sym, (per.get(DAYS[s.day]!.sym) ?? 0) + 1);
      expect(Math.max(...per.values())).toBeLessThanOrEqual(2);
    }
  });

  it("quotes the practice pool's own results as the data has them", () => {
    const p = INDEX.practice!, bt = p.backtest.by_grade, course = INDEX.backtest.by_grade;
    const signed = (x: number) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(2)}R`;
    const text = lessonText("10.2");
    expect(text).toContain(`the ${p.stocks} other F&O stocks`);
    expect(text).toContain(`**${bt.A!.trades} A-grade trades averaging ${signed(bt.A!.avg_r_net!)} after costs** (${signed(course.A!.avg_r_net!)} in the course sample)`);
    expect(text).toContain(`**${bt.B!.trades} B-grade trades averaging ${signed(bt.B!.avg_r_net!)}** (${signed(course.B!.avg_r_net!)} in the course sample)`);
  });
});

describe("practice data: the replay sessions", () => {
  const rp = INDEX.replays;
  const grade = (r: (typeof rp)[number]) => r.rule?.grade ?? "none";

  it("holds 300 sessions, each a different stock-day, none shared with a scenario", () => {
    expect(rp).toHaveLength(TOTAL);
    expect(new Set(rp.map((r) => r.id)).size).toBe(TOTAL);
    const scenarioDays = new Set(INDEX.scenarios.map((s) => s.day));
    expect(rp.filter((r) => scenarioDays.has(r.id))).toEqual([]);
    const stockDays = [...INDEX.scenarios.map((s) => s.day), ...rp.map((r) => r.id)].map((id) => `${DAYS[id]!.sym}|${DAYS[id]!.date}`);
    expect(new Set(stockDays).size).toBe(2 * TOTAL);
    expect(INDEX.practice!.replays).toBe(TOTAL - COURSE_REPLAYS);
  });

  it("has a full session behind every one", () => {
    for (const r of rp) {
      const d = DAYS[r.id];
      expect(d, r.id).toBeDefined();
      expect(d!.c.length).toBeGreaterThanOrEqual(70);
      expect(d!.c[0]![0]).toBe("09:15");
      expect(d!.p.length).toBeGreaterThan(0);
      expect(d!.meta.width).toBe(r.width);
      if (r.rule) {
        expect(d!.c[r.rule.i]).toBeDefined();
        expect(r.rule.entry).toBeCloseTo(d!.c[r.rule.i]![4], 2);
      }
    }
  });

  it("keeps the mix the lesson states", () => {
    const ab = rp.filter((r) => grade(r) === "A" || grade(r) === "B");
    const cOnly = rp.filter((r) => grade(r) === "C"), none = rp.filter((r) => grade(r) === "none");
    expect([ab.length, cOnly.length, none.length]).toEqual([120, 125, 55]);
    const text = lessonText("10.3");
    expect(text).toContain(`**${ab.length} of the ${TOTAL} sessions contain an A or B setup by the course's rules, ${cOnly.length} contain only a C-grade trigger and ${none.length} have no trigger at all**`);
    const avg = ab.reduce((s, r) => s + r.rule!.out!.r_net!, 0) / ab.length;
    expect(avg.toFixed(2)).toBe("-0.07");
    expect(text).toContain(`the ${ab.length} qualifying setups in this set averaged about −0.07R each after costs`);
    // Four in ten hold an A or B setup: what the trainer's own page says.
    expect(ab.length / rp.length).toBeCloseTo(0.4, 2);
    const extra = rp.slice(COURSE_REPLAYS).map((r) => DAYS[r.id]!.sym);
    const per = new Map<string, number>();
    for (const sym of extra) per.set(sym, (per.get(sym) ?? 0) + 1);
    expect(Math.max(...per.values())).toBe(2);
    expect(text).toContain(`**${extra.length}** from ${per.size} other F&O stocks, at most two sessions each`);
  });
});

describe("practice data: every day file", () => {
  it("draws the levels from the day before, and that day's bar agrees with its own candles", () => {
    const used = new Set([...INDEX.scenarios.map((s) => s.day), ...INDEX.replays.map((r) => r.id)]);
    for (const id of used) {
      const d = DAYS[id]!;
      const { high, low, close } = d.prev;
      expect(high).toBeGreaterThanOrEqual(low);
      expect(d.lv.p, id).toBeCloseTo((high + low + close) / 3, 1);
      expect(d.lv.bc, id).toBeCloseTo(Math.min((high + low) / 2, 2 * d.lv.p - (high + low) / 2), 1);
      const hi = Math.max(...d.p.map((c) => c[2])), lo = Math.min(...d.p.map((c) => c[3]));
      // The daily bar and the 5-minute candles come from separate downloads: they must tell the same story.
      expect(Math.abs(high - hi) / high, `${id} ${d.sym} ${d.date} high`).toBeLessThan(0.012);
      expect(Math.abs(low - lo) / low, `${id} ${d.sym} ${d.date} low`).toBeLessThan(0.012);
      for (const c of d.c) {
        expect(c[2], id).toBeGreaterThanOrEqual(Math.max(c[1], c[4]) - 0.011);
        expect(c[3], id).toBeLessThanOrEqual(Math.min(c[1], c[4]) + 0.011);
      }
    }
  });

  it("keeps the course's own sample out of the practice pool", () => {
    expect(INDEX.source.stocks).toBe(50);
    expect(INDEX.practice!.stocks).toBe(172);
    const courseStocks = new Set(INDEX.scenarios.slice(0, COURSE_SCENARIOS).map((s) => DAYS[s.day]!.sym));
    const extraStocks = new Set([...INDEX.scenarios.slice(COURSE_SCENARIOS).map((s) => DAYS[s.day]!.sym),
                                 ...INDEX.replays.slice(COURSE_REPLAYS).map((r) => DAYS[r.id]!.sym)]);
    expect([...extraStocks].filter((s) => courseStocks.has(s))).toEqual([]);
    expect(extraStocks.size).toBe(162);
  });
});
