// Learn portal — the arithmetic and bookkeeping the lessons rely on.
import { describe, expect, it } from "vitest";
import { checkPlan, computeLevels, expectancy, relation, roomCheck, roundTripCost, side, sizePosition, tradeResult,
         widthClass, zone } from "./learnCpr";
import { DEFAULT_SETTINGS, addDays, attemptVerdict, dueReviewIds, emptyState, gradeCheckpoint, journalStats,
         lessonsToRevisit, markScenario, normaliseState, recordAnswer, type PaperTrade } from "./learnProgress";
import { entryWarnings, stepTrade, tightenProblem, type OpenTrade } from "./learnReplay";
import { decideSync, mergeStates } from "../learn/sync";
import type { Question } from "../learn/types";

describe("CPR levels", () => {
  // Hand-worked: H 936, L 918, C 930 (the final test's example).
  const lv = computeLevels(936, 918, 930)!;

  it("matches the formulas", () => {
    expect(lv).toMatchObject({ p: 928, bc: 927, tc: 929, r1: 938, s1: 920, r2: 946, s2: 910,
                               r3: 956, s3: 902, r4: 964, s4: 892, h3: 934.95, l3: 925.05, width: 2 });
    expect(lv.width_pct).toBeCloseTo(0.2155, 4);
  });

  it("swaps TC and BC when the close is below the midpoint", () => {
    const x = computeLevels(512, 499, 500)!;
    expect(x.tc).toBeGreaterThan(x.bc);
    expect(x.tc).toBe(505.5);
    expect(x.bc).toBe(501.83);
  });

  it("width is two-thirds of the close-to-midpoint distance", () => {
    const x = computeLevels(512, 499, 511.5)!;
    expect(x.width).toBeCloseTo((2 / 3) * Math.abs(511.5 - 505.5), 2);
  });

  it("rejects impossible inputs", () => {
    expect(computeLevels(100, 101, 100)).toBeNull();
    expect(computeLevels(100, 0, 50)).toBeNull();
    expect(computeLevels(100, 90, Number.NaN)).toBeNull();
  });

  it("classifies width, zone and side", () => {
    expect([widthClass(0.05), widthClass(0.15), widthClass(0.25)]).toEqual(["narrow", "medium", "wide"]);
    expect([zone(965, lv), zone(960, lv), zone(950, lv), zone(940, lv), zone(930, lv), zone(928, lv),
            zone(925, lv), zone(915, lv), zone(905, lv), zone(895, lv), zone(880, lv)])
      .toEqual(["above_r4", "r3_r4", "r2_r3", "r1_r2", "tc_r1", "inside", "bc_s1", "s1_s2", "s2_s3", "s3_s4", "below_s4"]);
    expect([side(929.05, lv), side(929, lv), side(927, lv), side(926.95, lv)]).toEqual([1, 0, 0, -1]);
  });

  it("names the two-day relationship", () => {
    const at = (bc: number, tc: number) => ({ ...lv, bc, tc, p: (bc + tc) / 2 });
    const prev = at(100, 102);
    expect(relation(at(103, 104), prev)).toBe("ascending");
    expect(relation(at(97, 99), prev)).toBe("descending");
    expect(relation(at(100.5, 101.5), prev)).toBe("inside");
    expect(relation(at(99, 103), prev)).toBe("outside");
    expect(relation(at(101, 103), prev)).toBe("overlap_up");
    expect(relation(at(99, 101), prev)).toBe("overlap_down");
  });
});

describe("costs and trade maths", () => {
  it("a 15,000 round trip costs about 16 rupees (0.11%)", () => {
    const c = roundTripCost(15000, 15000);
    expect(c).toMatchObject({ brokerage: 9, stt: 3.75, stamp: 0.45 });
    expect(c.total).toBeCloseTo(15.91, 2);
  });

  it("caps brokerage at 20 per order", () => {
    expect(roundTripCost(200000, 200000).brokerage).toBe(40);
  });

  it("checks a plan's sides and reward-to-risk", () => {
    expect(checkPlan({ direction: 1, entry: 517, stop: 513.74, target: 522 })).toMatchObject({ valid: true, rr: 1.53 });
    expect(checkPlan({ direction: -1, entry: 318.75, stop: 319.95, target: 316.23 })).toMatchObject({ valid: true, rr: 2.1 });
    expect(checkPlan({ direction: 1, entry: 100, stop: 101, target: 105 }).valid).toBe(false);
    expect(checkPlan({ direction: -1, entry: 100, stop: 101, target: 105 }).valid).toBe(false);
  });

  it("sizes from the stop and caps by capital", () => {
    expect(sizePosition(760, 757.5, 150, 30000, 5)).toMatchObject({ qty: 60, limitedBy: "risk", riskRs: 150 });
    expect(sizePosition(760, 759.5, 150, 30000, 1)).toMatchObject({ qty: 39, limitedBy: "margin" });
    expect(sizePosition(760, 760, 150, 30000).qty).toBe(0);
  });

  it("measures results in R, before and after costs", () => {
    const short = tradeResult(-1, 1400, 1390, 1404, 37);
    expect(short.r).toBe(2.5);
    expect(short.rNet).toBeLessThan(short.r);
    const stopped = tradeResult(1, 500, 497, 497, 50);
    expect(stopped.r).toBe(-1);
    expect(stopped.rNet).toBeLessThan(-1);
    expect(stopped.costR).toBeGreaterThan(0);
  });

  it("expectancy", () => {
    expect(expectancy(0.36, 2.8, 1)).toBe(0.37);
    expect(expectancy(0.6, 0.5, 1.2)).toBe(-0.18);
  });

  it("room against the average daily range", () => {
    // ADR 20, day so far 506 to 498 (8 = 40% used); long 505 → 512 would make the day 14 wide (0.7 ADR).
    expect(roomCheck(20, 506, 498, 505, 503, 512)).toEqual({ valid: true, used: 0.4, needed: 0.7, stopShare: 0.1, rr: 3.5 });
    // A short whose target is below the day's low stretches the range downward.
    expect(roomCheck(10, 300, 292, 293, 294.5, 288)).toMatchObject({ used: 0.8, needed: 1.2, stopShare: 0.15 });
    // An entry outside the day's range so far widens it.
    expect(roomCheck(10, 100, 96, 101, 100, 103).used).toBe(0.5);
    // Nonsense in, "not valid" out: no ADR, a target on the stop's side, a zero stop.
    expect(roomCheck(0, 506, 498, 505, 503, 512).valid).toBe(false);
    expect(roomCheck(20, 506, 498, 505, 503, 500).valid).toBe(false);
    expect(roomCheck(20, 506, 498, 505, 505, 512).valid).toBe(false);
  });
});

describe("quiz review schedule", () => {
  const now = "2026-12-27T10:00:00.000Z";

  it("retires a question answered right first time", () => {
    expect(recordAnswer(undefined, true, now)).toMatchObject({ ok: true, tries: 1, due: "" });
  });

  it("brings a missed question back after 1, 3 and 7 days, then retires it", () => {
    let r = recordAnswer(undefined, false, now);
    expect(r).toMatchObject({ ok: false, box: 0, due: "2026-12-28" });
    r = recordAnswer(r, true, "2026-12-28T09:00:00.000Z");
    expect(r).toMatchObject({ ok: true, box: 1, due: addDays("2026-12-28", 3) });
    r = recordAnswer(r, true, "2026-12-31T09:00:00.000Z");
    expect(r).toMatchObject({ box: 2, due: "2027-01-07" });
    r = recordAnswer(r, true, "2027-01-07T09:00:00.000Z");
    expect(r.due).toBe("");
    expect(recordAnswer(r, false, "2027-01-08T09:00:00.000Z")).toMatchObject({ box: 0, due: "2027-01-09" });
  });

  it("lists what is due, oldest first", () => {
    const s = emptyState();
    s.quiz = { a: { ok: false, tries: 1, at: now, box: 0, due: "2026-12-28" },
               b: { ok: false, tries: 1, at: now, box: 0, due: "2026-12-26" },
               c: { ok: true, tries: 1, at: now, box: 0, due: "" },
               d: { ok: false, tries: 1, at: now, box: 0, due: "2026-12-30" } };
    expect(dueReviewIds(s, "2026-12-28")).toEqual(["b", "a"]);
  });
});

describe("checkpoints", () => {
  const q = (id: string, critical = false, lesson?: string): Question =>
    ({ id, q: "?", options: ["a", "b"], answer: 0, why: "because it is", critical, lesson });
  const qs = [q("3.1-q1"), q("3.2-q1"), q("3.cp-1", true), q("3.cp-2"), q("3.cp-3", false, "2.5")];

  it("passes at 80% with no must-know question missed", () => {
    const a = gradeCheckpoint(qs, { "3.1-q1": 0, "3.2-q1": 0, "3.cp-1": 0, "3.cp-2": 0, "3.cp-3": 1 }, "t");
    expect(a).toMatchObject({ score: 4, pct: 80, passed: true });
    expect(attemptVerdict(a)).toBe("pass");
  });

  it("fails on a missed must-know question whatever the score", () => {
    const a = gradeCheckpoint(qs, { "3.1-q1": 0, "3.2-q1": 0, "3.cp-1": 1, "3.cp-2": 0, "3.cp-3": 0 }, "t");
    expect(a).toMatchObject({ pct: 80, passed: false, criticalMissed: ["3.cp-1"] });
    expect(attemptVerdict(a)).toBe("critical");
  });

  it("separates revisit from redo, and counts unanswered as missed", () => {
    expect(attemptVerdict(gradeCheckpoint(qs, { "3.1-q1": 0, "3.2-q1": 0, "3.cp-1": 0 }, "t"))).toBe("revisit");
    expect(attemptVerdict(gradeCheckpoint(qs, {}, "t"))).toBe("redo");
  });

  it("maps misses back to lessons, using a question's own lesson when set", () => {
    expect(lessonsToRevisit(["3.2-q1", "3.1-q4", "3.cp-2", "10.1-q1"])).toEqual(["3.1", "3.2", "10.1"]);
    expect(lessonsToRevisit(["10.cp-5", "3.2-q1"], { "10.cp-5": "2.5" })).toEqual(["2.5", "3.2"]);
  });
});

describe("scenario marking", () => {
  it("rewards the setup's direction, tolerates skipping a B, punishes the wrong side", () => {
    expect(markScenario({ grade: "A", dir: 1, kind: "r1_break" }, "long")).toMatchObject({ credit: 1, critical: false });
    expect(markScenario({ grade: "A", dir: 1, kind: "r1_break" }, "out").credit).toBe(0.5);
    expect(markScenario({ grade: "B", dir: -1, kind: "cpr_break" }, "out").credit).toBe(1);
    expect(markScenario({ grade: "A", dir: 1, kind: "r1_break" }, "short")).toMatchObject({ credit: 0, critical: true });
  });

  it("wants no trade on a C, and treats no-trade zones as critical", () => {
    expect(markScenario({ grade: "C", dir: 1, kind: "tc_retest" }, "out").credit).toBe(1);
    expect(markScenario({ grade: "C", dir: 1, kind: "tc_retest" }, "long")).toMatchObject({ credit: 0, critical: false });
    expect(markScenario({ grade: "C", dir: 1, kind: "inside_cpr" }, "long").critical).toBe(true);
    expect(markScenario({ grade: "C", dir: 1, kind: "extended" }, "short").critical).toBe(true);
  });
});

const trade = (over: Partial<PaperTrade>): PaperTrade => ({
  id: "t", source: "manual", date: "2026-12-01", symbol: "X", direction: 1, entry: 500, stop: 497, target: 506,
  qty: 50, exit: null, entryTime: "09:45", exitTime: "", exitHow: "", setup: "CPR retest", grade: "B",
  notes: "", mistakes: [], createdAt: "2026-12-01T04:15:00.000Z", ...over,
});

describe("paper journal statistics", () => {
  const trades = [
    trade({ id: "1", exit: 506, exitHow: "target" }),
    trade({ id: "2", exit: 497, exitHow: "stop", date: "2026-12-02", mistakes: ["Chased the move"] }),
    trade({ id: "3", exit: 497, exitHow: "stop", date: "2026-12-03", grade: "C", setup: "R1/S1 breakout" }),
    trade({ id: "4", date: "2026-12-04" }),                                  // still open
  ];
  const st = journalStats(trades);

  it("counts closed and open trades and the win rate", () => {
    expect(st).toMatchObject({ closed: 3, open: 1, wins: 1, worstStreak: 2 });
    expect(st.winRate).toBeCloseTo(33.3, 0);
  });

  it("reports results after costs", () => {
    expect(st.avgWinR).toBeLessThan(2);
    expect(st.avgWinR).toBeGreaterThan(1.5);
    expect(st.avgLossR).toBeGreaterThan(1);
    expect(st.totalCost).toBeGreaterThan(0);
  });

  it("scores process: rule-following and graded share", () => {
    expect(st.cleanPct).toBeCloseTo(66.7, 0);
    expect(st.gradedPct).toBeCloseTo(66.7, 0);
    expect(st.mistakes).toEqual([{ tag: "Chased the move", count: 1 }]);
    expect(st.bySetup.map((x) => x.setup).sort()).toEqual(["CPR retest", "R1/S1 breakout"]);
  });

  it("is empty-safe", () => {
    expect(journalStats([])).toMatchObject({ closed: 0, winRate: 0, cleanPct: 0, worstStreak: 0 });
  });
});

describe("stored progress", () => {
  it("normalises anything without throwing", () => {
    expect(normaliseState(null)).toEqual(emptyState());
    expect(normaliseState("x")).toEqual(emptyState());
    const s = normaliseState({ lessons: [], paper: {}, settings: { capital: 50000 }, updatedAt: 5 });
    expect(s.lessons).toEqual({});
    expect(s.paper).toEqual([]);
    expect(s.settings).toEqual({ ...DEFAULT_SETTINGS, capital: 50000 });
    expect(s.updatedAt).toBe("");
  });
});

describe("replay trades", () => {
  const long: OpenTrade = { direction: 1, entry: 500, stop: 497, stop0: 497, target: 506, qty: 50, i: 3, setup: "x", mistakes: [] };
  const short: OpenTrade = { ...long, direction: -1, stop: 503, stop0: 503, target: 494 };

  it("exits at the stop, the target or 15:10", () => {
    expect(stepTrade(long, ["10:00", 500, 503, 499, 502, 1], 4)).toBeNull();
    expect(stepTrade(long, ["10:05", 500, 501, 496.9, 500, 1], 5)).toMatchObject({ how: "stop", exit: 497, exitI: 5 });
    expect(stepTrade(long, ["10:10", 500, 506.2, 499, 505, 1], 6)).toMatchObject({ how: "target", exit: 506 });
    expect(stepTrade(long, ["15:10", 500, 502, 499, 501.5, 1], 71)).toMatchObject({ how: "time", exit: 501.5 });
    expect(stepTrade(short, ["10:10", 500, 503.1, 499, 500, 1], 6)).toMatchObject({ how: "stop", exit: 503 });
    expect(stepTrade(short, ["10:15", 500, 501, 493.5, 494, 1], 7)).toMatchObject({ how: "target", exit: 494 });
  });

  it("assumes the stop came first when one candle touches both", () => {
    expect(stepTrade(long, ["10:20", 500, 507, 496, 500, 1], 8)).toMatchObject({ how: "stop" });
  });

  it("only lets a stop be tightened", () => {
    expect(tightenProblem(long, 496, 503)).toMatch(/never further away/);
    expect(tightenProblem(long, 504, 503)).toMatch(/below the current price/);
    expect(tightenProblem(long, 500, 503)).toBeNull();
    expect(tightenProblem(short, 504, 497)).toMatch(/never further away/);
    expect(tightenProblem(short, 496, 497)).toMatch(/above the current price/);
    expect(tightenProblem(short, 500, 497)).toBeNull();
  });

  it("flags rule breaks at entry", () => {
    const lv = computeLevels(936, 918, 930)!;                       // CPR 927–929, R1 938, R3 956
    const base = { lv, time: "10:00", direction: 1 as 1 | -1, entry: 931, stop: 926.5, target: 938,
                   tradesToday: 0, netRToday: 0, settings: DEFAULT_SETTINGS };
    const tags = (over: Partial<typeof base>) => entryWarnings({ ...base, ...over }).map((w) => w.tag);
    expect(tags({})).toEqual([]);
    expect(tags({ time: "09:20" })).toContain("Traded the first 15 minutes");
    expect(tags({ time: "14:35" })).toContain("Late entry after 14:30");
    expect(tags({ entry: 928, stop: 926, target: 938 })).toContain("Traded inside CPR");
    expect(tags({ direction: -1, stop: 933, target: 925 })).toContain("Against the daily CPR");
    expect(tags({ entry: 958, stop: 955, target: 964 })).toContain("Chased the move");
    expect(tags({ target: 934 })).toContain("Reward under 1.5× risk");
    expect(tags({ tradesToday: 2 })).toContain("Broke the daily limit");
    expect(tags({ netRToday: -2.1 })).toContain("Broke the daily limit");
  });
});

describe("server mirror", () => {
  const doc = (stamp: string) => ({ ...emptyState(), updatedAt: stamp });

  it("decides between pull, push, merge and nothing", () => {
    expect(decideSync(emptyState(), null, "")).toBe("same");
    expect(decideSync(doc("b"), null, "")).toBe("push");
    expect(decideSync(emptyState(), doc("b"), "")).toBe("pull");
    expect(decideSync(doc("b"), doc("b"), "a")).toBe("same");
    expect(decideSync(doc("a"), doc("b"), "a")).toBe("pull");         // only the server moved on
    expect(decideSync(doc("c"), doc("b"), "b")).toBe("push");         // only this browser moved on
    expect(decideSync(doc("c"), doc("d"), "b")).toBe("merge");        // both moved on
    expect(decideSync(doc("c"), doc("b"), "")).toBe("merge");         // first sign-in with local progress
  });

  it("merges without dropping anything", () => {
    const a = doc("2026-12-02");
    const b = doc("2026-12-03");
    a.lessons = { "1.1": "2026-12-01", "1.2": "2026-12-02" };
    b.lessons = { "1.1": "2026-12-03", "2.1": "2026-12-03" };
    a.quiz = { q1: { ok: false, tries: 1, at: "2026-12-01", box: 0, due: "2026-12-02" } };
    b.quiz = { q1: { ok: true, tries: 2, at: "2026-12-03", box: 1, due: "2026-12-06" } };
    const attempt = (at: string) => ({ at, score: 1, total: 2, pct: 50, criticalMissed: [], missed: [], passed: false });
    a.checkpoints = { "1": [attempt("x1"), attempt("x2")] };
    b.checkpoints = { "1": [attempt("x2"), attempt("x3")], "2": [attempt("y1")] };
    a.paper = [trade({ id: "p1", exit: null }), trade({ id: "p2", createdAt: "2026-12-02T00:00:00.000Z" })];
    b.paper = [trade({ id: "p1", exit: 506 }), trade({ id: "p3", createdAt: "2026-12-03T00:00:00.000Z" })];
    b.settings = { ...DEFAULT_SETTINGS, capital: 50000 };
    const m = mergeStates(a, b);
    expect(m.lessons).toEqual({ "1.1": "2026-12-01", "1.2": "2026-12-02", "2.1": "2026-12-03" });
    expect(m.quiz.q1).toMatchObject({ ok: true, tries: 2 });
    expect(m.checkpoints["1"]!.map((x) => x.at)).toEqual(["x1", "x2", "x3"]);
    expect(m.checkpoints["2"]).toHaveLength(1);
    expect(m.paper.map((t) => t.id)).toEqual(["p1", "p2", "p3"]);
    expect(m.paper[0]!.exit).toBe(506);
    expect(m.settings.capital).toBe(50000);
    expect(mergeStates(b, a)).toEqual(m);
  });
});
