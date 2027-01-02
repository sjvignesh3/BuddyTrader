// -----------------------------------------------------------------------------
// Intraday tools — the rule book, as data.
//
// Everything the tools decide comes from the lists in this file:
//
//   SETUPS       the course's entry patterns (where the trigger, stop and target sit)
//   CHECKS       one entry per checklist item (what it asks, when it can be known)
//   GRADE_RULES  which checks make an A and which make a B
//   GUARDS       course rules that veto a trade whatever its grade (stop floors)
//   OPEN_PLAYS   which setups are in play for each place the stock can open
//
// To change the checklist, edit GRADE_RULES. To add a check, add it to CHECKS
// and name it in a rule. To add a setup, add it to SETUPS and OPEN_PLAYS.
// engine.ts reads these lists and contains no rule of its own.
//
// The rules are the ones the course teaches and tested (plutus/learn/build.py:
// find_trigger, plan_levels, evaluate). rules.test.ts replays 516 of the
// course's real graded trades through this file and requires the same stop,
// target, reward-to-risk, quantity, checks and grade for every one.
// -----------------------------------------------------------------------------
import { side, zone, widthClass, TICK, type Levels } from "../learnCpr";

export type Dir = 1 | -1;
/** true / false, or null when it cannot be known yet. */
export type Tri = boolean | null;
export type Grade = "A" | "B" | "C";
export type SetupId = "cpr_break" | "tc_retest" | "r1_break" | "r1_reject";
export type OpenZone = "above_r1" | "tc_r1" | "inside" | "bc_s1" | "below_s1";

export const RULES = {
  firstEntry: "09:30",
  lastEntry: "14:30",
  timeExit: "15:10",
  minRR: 1.5,
  /** Stop buffer beyond the level, as a fraction of price (0.05%). */
  bufferFrac: 0.0005,
} as const;

const r2 = (x: number) => Math.round((x + 1e-9) * 100) / 100;

/** Round half to even, as the course's Python engine does. */
function roundHalfEven(x: number): number {
  const f = Math.floor(x);
  // An exact tie only: Python's round() works on the float as it is stored.
  if (x - f === 0.5) return f % 2 === 0 ? f : f + 1;
  return Math.round(x);
}

/** The gap left between a level and the stop: 0.05% of price, in ticks, at least one tick. */
export function buffer(price: number): number {
  return Math.max(TICK, r2(roundHalfEven((price * RULES.bufferFrac) / TICK) * TICK));
}

// ---- Setups ---------------------------------------------------------------------

export interface CandleEnds { low: number | null; high: number | null }

export interface SetupDef {
  id: SetupId;
  name: string;
  lesson: string;
  /** False for the counter-trend fade, which the checklist never grades above C. */
  withTrend: boolean;
  /** Relative volume the signal candle needs for the volume check. */
  volMin: number;
  /** True when the stop depends on the signal candle's own low or high. */
  stopNeedsCandle: boolean;
  /** The level the signal candle must close beyond. */
  level(lv: Levels, dir: Dir): number;
  target(lv: Levels, dir: Dir): number;
  /** Where the stop sits before the buffer is added. */
  stopBase(lv: Levels, dir: Dir, c: CandleEnds): number;
  /** What has to happen on the chart, in one sentence. */
  trigger(dir: Dir): string;
  /** What must be true before the signal candle. */
  before(dir: Dir): string;
  stopText(dir: Dir): string;
  targetText(dir: Dir): string;
}

const up = (dir: Dir) => dir > 0;

export const SETUPS: Record<SetupId, SetupDef> = {
  cpr_break: {
    id: "cpr_break", name: "Break out of the CPR", lesson: "6.3", withTrend: true, volMin: 1.5,
    stopNeedsCandle: false,
    level: (lv, d) => (up(d) ? lv.tc : lv.bc),
    target: (lv, d) => (up(d) ? lv.r1 : lv.s1),
    stopBase: (lv, d) => (up(d) ? lv.bc : lv.tc),
    trigger: (d) => up(d)
      ? "A green 5-minute candle closes above the top of the CPR (TC)."
      : "A red 5-minute candle closes below the bottom of the CPR (BC).",
    before: (d) => `At least three of the six candles before it closed inside the CPR, and the candle just before it had not closed ${up(d) ? "above TC" : "below BC"}.`,
    stopText: (d) => up(d) ? "Just under the bottom of the CPR (BC)." : "Just over the top of the CPR (TC).",
    targetText: (d) => (up(d) ? "R1" : "S1"),
  },
  tc_retest: {
    id: "tc_retest", name: "Retest of the CPR edge", lesson: "6.1", withTrend: true, volMin: 1.0,
    stopNeedsCandle: false,
    level: (lv, d) => (up(d) ? lv.tc : lv.bc),
    target: (lv, d) => (up(d) ? lv.r1 : lv.s1),
    stopBase: (lv, d) => (up(d) ? lv.bc : lv.tc),
    trigger: (d) => up(d)
      ? "Price dips back to the top of the CPR (TC), and a green 5-minute candle whose low touched TC closes above it."
      : "Price rises back to the bottom of the CPR (BC), and a red 5-minute candle whose high touched BC closes below it.",
    before: (d) => up(d)
      ? "Price has already traded clearly above TC today and no candle has closed below BC."
      : "Price has already traded clearly below BC today and no candle has closed above TC.",
    stopText: (d) => up(d) ? "Just under the bottom of the CPR (BC)." : "Just over the top of the CPR (TC).",
    targetText: (d) => (up(d) ? "R1" : "S1"),
  },
  r1_break: {
    id: "r1_break", name: "Breakout through R1 / S1", lesson: "6.2", withTrend: true, volMin: 1.5,
    stopNeedsCandle: true,
    level: (lv, d) => (up(d) ? lv.r1 : lv.s1),
    target: (lv, d) => (up(d) ? lv.r2 : lv.s2),
    stopBase: (lv, d, c) => up(d)
      ? Math.min(c.low ?? lv.r1, lv.r1)
      : Math.max(c.high ?? lv.s1, lv.s1),
    trigger: (d) => up(d)
      ? "A green 5-minute candle closes above R1 for the first time today."
      : "A red 5-minute candle closes below S1 for the first time today.",
    before: (d) => up(d)
      ? "The stock opened below R1 and no candle has closed above R1 yet."
      : "The stock opened above S1 and no candle has closed below S1 yet.",
    stopText: (d) => up(d)
      ? "Just under the signal candle's low, or under R1 if that is lower."
      : "Just over the signal candle's high, or over S1 if that is higher.",
    targetText: (d) => (up(d) ? "R2" : "S2"),
  },
  r1_reject: {
    id: "r1_reject", name: "Rejection at R1 / S1 (counter-trend)", lesson: "6.4", withTrend: false, volMin: 1.0,
    stopNeedsCandle: true,
    level: (lv, d) => (up(d) ? lv.s1 : lv.r1),
    target: (lv, d) => (up(d) ? lv.bc : lv.tc),
    stopBase: (lv, d, c) => up(d)
      ? Math.min(c.low ?? lv.s1, lv.s1)
      : Math.max(c.high ?? lv.r1, lv.r1),
    trigger: (d) => up(d)
      ? "A green 5-minute candle dips to S1 for the first time today and closes back above it."
      : "A red 5-minute candle reaches R1 for the first time today and closes back below it.",
    before: (d) => up(d) ? "Price is still below the CPR." : "Price is still above the CPR.",
    stopText: (d) => up(d) ? "Just under the signal candle's low." : "Just over the signal candle's high.",
    targetText: (d) => (up(d) ? "the bottom of the CPR (BC)" : "the top of the CPR (TC)"),
  },
};

export const SETUP_ORDER: SetupId[] = ["cpr_break", "tc_retest", "r1_break", "r1_reject"];

export function setupName(id: SetupId, dir: Dir): string {
  if (id === "r1_break") return up(dir) ? "Breakout above R1" : "Breakdown below S1";
  if (id === "r1_reject") return up(dir) ? "Bounce off S1 (counter-trend)" : "Rejection at R1 (counter-trend)";
  if (id === "cpr_break") return up(dir) ? "Break above the CPR" : "Break below the CPR";
  return up(dir) ? "Retest of TC from above" : "Retest of BC from below";
}

// ---- Checks ---------------------------------------------------------------------

export type CheckId =
  | "with_trend" | "daily_side" | "zone_ok" | "rr" | "time" | "vwap"
  | "narrow" | "not_wide" | "weekly_with" | "weekly_ok" | "monthly_ok" | "ema" | "volume";

/** Everything a check may look at. */
export interface CheckInput {
  setup: SetupDef;
  dir: Dir;
  lv: Levels;
  wk: Pick<Levels, "tc" | "bc"> | null;
  mo: Pick<Levels, "tc" | "bc"> | null;
  /** The signal candle's close: the entry price. */
  close: number;
  rr: number;
  time: string | null;
  vwapOk: Tri;
  emaOk: Tri;
  volOk: Tri;
}

export interface CheckDef {
  id: CheckId;
  label: string;
  lesson: string;
  /**
   * "morning": known from yesterday's prices before the open.
   * "price": follows from where the signal candle closes.
   * "chart": only you can see it, on the chart at the signal candle.
   */
  stage: "morning" | "price" | "chart";
  /** What to look at, for the checks you confirm yourself. */
  how?: (i: CheckInput) => string;
  test(i: CheckInput): Tri;
}

const agree = (s: number, d: Dir) => s * d;

export const CHECKS: Record<CheckId, CheckDef> = {
  with_trend: {
    id: "with_trend", label: "The setup trades with the move, not against it", lesson: "4.5", stage: "morning",
    test: (i) => i.setup.withTrend,
  },
  daily_side: {
    id: "daily_side", label: "Entry is on the trade's side of the daily CPR", lesson: "4.5", stage: "price",
    test: (i) => side(i.close, i.lv) === i.dir,
  },
  zone_ok: {
    id: "zone_ok", label: "Entry is not stretched beyond R3 or S3", lesson: "3.5", stage: "price",
    test: (i) => !["above_r4", "r3_r4", "s3_s4", "below_s4"].includes(zone(i.close, i.lv)),
  },
  rr: {
    id: "rr", label: `Reward is at least ${RULES.minRR} times the risk`, lesson: "7.1", stage: "price",
    test: (i) => i.rr >= RULES.minRR,
  },
  time: {
    id: "time", label: `Signal candle is between ${RULES.firstEntry} and ${RULES.lastEntry}`, lesson: "5.4", stage: "chart",
    how: () => `Read the time of the signal candle. Nothing before ${RULES.firstEntry}, nothing after ${RULES.lastEntry}.`,
    test: (i) => (i.time == null ? null : RULES.firstEntry <= i.time && i.time <= RULES.lastEntry),
  },
  vwap: {
    id: "vwap", label: "Close is on the trade's side of VWAP", lesson: "4.2", stage: "chart",
    how: (i) => `The signal candle must close ${up(i.dir) ? "above" : "below"} the VWAP line.`,
    test: (i) => i.vwapOk,
  },
  narrow: {
    id: "narrow", label: "Daily CPR is narrow (under 0.10% of the pivot)", lesson: "3.2", stage: "morning",
    test: (i) => widthClass(i.lv.width_pct) === "narrow",
  },
  not_wide: {
    id: "not_wide", label: "Daily CPR is not wide (0.20% of the pivot or less)", lesson: "3.2", stage: "morning",
    test: (i) => widthClass(i.lv.width_pct) !== "wide",
  },
  weekly_with: {
    id: "weekly_with", label: "Entry is on the trade's side of the weekly CPR", lesson: "3.6", stage: "price",
    test: (i) => (i.wk ? agree(side(i.close, i.wk), i.dir) > 0 : null),
  },
  weekly_ok: {
    id: "weekly_ok", label: "Entry is not against the weekly CPR", lesson: "3.6", stage: "price",
    test: (i) => (i.wk ? agree(side(i.close, i.wk), i.dir) >= 0 : null),
  },
  monthly_ok: {
    id: "monthly_ok", label: "Entry is not against the monthly CPR", lesson: "3.6", stage: "price",
    test: (i) => (i.mo ? agree(side(i.close, i.mo), i.dir) >= 0 : null),
  },
  ema: {
    id: "ema", label: "Close is on the trade's side of the 20 EMA", lesson: "4.3", stage: "chart",
    how: (i) => `The signal candle must close ${up(i.dir) ? "above" : "below"} the 20 EMA on the 5-minute chart.`,
    test: (i) => i.emaOk,
  },
  volume: {
    id: "volume", label: "Signal candle has the volume", lesson: "4.1", stage: "chart",
    how: (i) => `Relative volume of the signal candle at least ${i.setup.volMin.toFixed(1)} times normal for that time of day.`,
    test: (i) => i.volOk,
  },
};

export const CHECK_ORDER: CheckId[] = [
  "with_trend", "narrow", "not_wide", "weekly_with", "weekly_ok", "monthly_ok",
  "daily_side", "zone_ok", "rr", "time", "vwap", "ema", "volume",
];

// ---- Grades ---------------------------------------------------------------------

export interface GradeRule {
  grade: Exclude<Grade, "C">;
  /** Every one of these must pass. */
  all: CheckId[];
  /** And, from each of these groups, at least one. */
  any: CheckId[][];
}

const MUST: CheckId[] = ["with_trend", "daily_side", "zone_ok", "rr", "time", "vwap"];

/** Best grade first. A trade that satisfies neither rule is a C: no trade. */
export const GRADE_RULES: GradeRule[] = [
  { grade: "A", all: [...MUST, "narrow", "weekly_with", "monthly_ok"], any: [["ema", "volume"]] },
  { grade: "B", all: [...MUST, "not_wide", "weekly_ok"], any: [] },
];

export type Checks = Record<CheckId, Tri>;

export interface GradeResult {
  /** The grade already certain from what is known. */
  confirmed: Grade;
  /** The best grade still reachable if every open check passes. */
  possible: Grade;
  /** Open checks that stand between `confirmed` and `possible`. */
  pending: CheckId[];
  /** Checks that have failed for the best rule that is out of reach. */
  failed: CheckId[];
}

type RuleState = "pass" | "fail" | "open";

export function ruleState(rule: GradeRule, checks: Checks): RuleState {
  let open = false;
  for (const id of rule.all) {
    if (checks[id] === false) return "fail";
    if (checks[id] == null) open = true;
  }
  for (const group of rule.any) {
    if (group.some((id) => checks[id] === true)) continue;
    if (group.every((id) => checks[id] === false)) return "fail";
    open = true;
  }
  return open ? "open" : "pass";
}

export interface Requirement {
  /** One check, or a group where any one is enough. */
  ids: CheckId[];
  state: Tri;
}

export interface RuleProgress {
  grade: Grade;
  state: RuleState;
  total: number;
  pass: number;
  open: number;
  fail: number;
  items: Requirement[];
}

/** How far a set of checks is towards one grade: what has passed, what is open, what has failed. */
export function ruleProgress(rule: GradeRule, checks: Checks): RuleProgress {
  const items: Requirement[] = [
    ...rule.all.map((id) => ({ ids: [id], state: checks[id] })),
    ...rule.any.map((group) => ({
      ids: group,
      state: group.some((id) => checks[id] === true) ? true : group.every((id) => checks[id] === false) ? false : null,
    })),
  ];
  return {
    grade: rule.grade, state: ruleState(rule, checks), total: items.length,
    pass: items.filter((i) => i.state === true).length,
    open: items.filter((i) => i.state == null).length,
    fail: items.filter((i) => i.state === false).length,
    items,
  };
}

export function gradeOf(checks: Checks): GradeResult {
  let confirmed: Grade = "C";
  let possible: Grade = "C";
  let pending: CheckId[] = [];
  let sawPossible = false;
  for (const rule of GRADE_RULES) {
    const st = ruleState(rule, checks);
    if (st === "pass") {
      confirmed = rule.grade;
      if (!sawPossible) { possible = rule.grade; sawPossible = true; }
      break;
    }
    if (st === "open" && !sawPossible) {
      possible = rule.grade;
      sawPossible = true;
      pending = [
        ...rule.all.filter((id) => checks[id] == null),
        ...rule.any.filter((g) => !g.some((id) => checks[id] === true)).flat().filter((id) => checks[id] == null),
      ];
    }
  }
  const top = GRADE_RULES[0];
  const failed = top
    ? [...top.all.filter((id) => checks[id] === false),
       ...top.any.filter((g) => g.every((id) => checks[id] === false)).flat()]
    : [];
  return { confirmed, possible, pending, failed };
}

// ---- Guards: course rules outside the grade ------------------------------------------

export interface GuardInput {
  entry: number;
  risk: number;
  /** Average daily range in rupees, when known. */
  adr: number | null;
  stopFloorPct: number;
  adrFloorPct: number;
}

export interface GuardDef {
  id: "stop_floor" | "adr_floor";
  label: (g: GuardInput) => string;
  lesson: string;
  /** The smallest risk per share, in rupees, that passes; null when it cannot be known. */
  minRisk(g: Pick<GuardInput, "entry" | "adr" | "stopFloorPct" | "adrFloorPct">): number | null;
}

export const GUARDS: GuardDef[] = [
  {
    id: "stop_floor", lesson: "6.3",
    label: (g) => `Stop is at least ${g.stopFloorPct}% of price away`,
    minRisk: (g) => (g.entry * g.stopFloorPct) / 100,
  },
  {
    id: "adr_floor", lesson: "15.4",
    label: (g) => `Stop is at least ${g.adrFloorPct}% of the stock's ADR away`,
    minRisk: (g) => (g.adr != null && g.adr > 0 ? (g.adr * g.adrFloorPct) / 100 : null),
  },
];

// ---- Where the stock opens ------------------------------------------------------------

export const OPEN_ZONES: OpenZone[] = ["above_r1", "tc_r1", "inside", "bc_s1", "below_s1"];

export const OPEN_ZONE_LABEL: Record<OpenZone, string> = {
  above_r1: "Opens above R1",
  tc_r1: "Opens between the CPR and R1",
  inside: "Opens inside the CPR",
  bc_s1: "Opens between S1 and the CPR",
  below_s1: "Opens below S1",
};

export function openZone(open: number, lv: Levels): OpenZone {
  if (open >= lv.r1) return "above_r1";
  if (open > lv.tc) return "tc_r1";
  if (open >= lv.bc) return "inside";
  if (open > lv.s1) return "bc_s1";
  return "below_s1";
}

export interface Play { setup: SetupId; dir: Dir; rank: "first" | "later" }

/**
 * The setups that can trigger from each kind of open. "first" are the ones to
 * watch from the start; "later" need price to move somewhere else first.
 */
export const OPEN_PLAYS: Record<OpenZone, { plays: Play[]; note: string }> = {
  above_r1: {
    plays: [{ setup: "tc_retest", dir: 1, rank: "later" }],
    note: "The breakout above R1 is off: it needs an open below R1. The only long the rules allow is a pullback all the way to the top of the CPR, which is far away after a gap like this. Most such mornings are no trade.",
  },
  tc_r1: {
    plays: [
      { setup: "r1_break", dir: 1, rank: "first" }, { setup: "tc_retest", dir: 1, rank: "first" },
      { setup: "cpr_break", dir: -1, rank: "later" }, { setup: "cpr_break", dir: 1, rank: "later" },
    ],
    note: "Price starts above the CPR, so longs come first. The CPR breaks only come into play if price falls back and spends three candles inside the CPR.",
  },
  inside: {
    plays: [
      { setup: "cpr_break", dir: 1, rank: "first" }, { setup: "cpr_break", dir: -1, rank: "first" },
      { setup: "r1_break", dir: 1, rank: "later" }, { setup: "r1_break", dir: -1, rank: "later" },
    ],
    note: "Price starts inside the CPR with no side chosen. Wait for the close out of it; do not guess the direction.",
  },
  bc_s1: {
    plays: [
      { setup: "r1_break", dir: -1, rank: "first" }, { setup: "tc_retest", dir: -1, rank: "first" },
      { setup: "cpr_break", dir: 1, rank: "later" }, { setup: "cpr_break", dir: -1, rank: "later" },
    ],
    note: "Price starts below the CPR, so shorts come first. The CPR breaks only come into play if price climbs back and spends three candles inside the CPR.",
  },
  below_s1: {
    plays: [{ setup: "tc_retest", dir: -1, rank: "later" }],
    note: "The breakdown below S1 is off: it needs an open above S1. The only short the rules allow is a rally all the way back to the bottom of the CPR, which is far away after a gap like this. Most such mornings are no trade.",
  },
};
