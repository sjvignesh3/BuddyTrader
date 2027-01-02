// -----------------------------------------------------------------------------
// Intraday tools — the engine.
//
// Turns daily prices into a morning plan, and a signal candle into a verdict.
// It holds no trading rule of its own: setups, checks, grades and guards come
// from rules.ts, the price maths from learnCpr.ts and history.ts.
//
//   buildContext   daily bars (+ typed values) -> everything known before the open
//   namedLevels    every level on the chart, by name
//   evaluate       one setup + one signal candle -> stop, target, size, checks, grade
//   buildCard      one setup, before the open -> the closes that would be valid
//   stockPlan      all cards for a stock, its best grade per side, and what to note
//   openRead       where the stock opened -> which cards are in play
// -----------------------------------------------------------------------------
import {
  computeLevels, relation, roundTripCost, side, widthClass, zone, DEFAULT_RATES, TICK,
  type CostRates, type Levels, type Relation, type WidthClass, type Zone,
} from "../learnCpr";
import { adr as adrOf, atr as atrOf, before, previousPeriod, rangeFlags, type Bar, type PeriodHLC } from "./history";
import {
  CHECKS, CHECK_ORDER, GUARDS, OPEN_PLAYS, RULES, SETUPS, SETUP_ORDER, buffer, gradeOf, openZone, setupName,
  type CheckId, type Checks, type Dir, type Grade, type GradeResult, type OpenZone, type SetupId, type Tri,
} from "./rules";

const r2 = (x: number) => Math.round((x + 1e-9) * 100) / 100;

// ---- Settings -------------------------------------------------------------------

export interface IntradaySettings {
  capital: number;
  /** Rupees risked per trade. */
  riskRs: number;
  leverage: number;
  /** Scanner cut-off: CPR width below this percent of the pivot is listed. */
  narrowBelow: number;
  /** Smallest stop, percent of price (Lesson 6.3). */
  stopFloorPct: number;
  /** Smallest stop, percent of the stock's ADR (Lesson 15.4). */
  adrFloorPct: number;
  /** Lesson 7.3: most trades in one day, and the loss in R that ends the day, the week, the month. */
  maxTradesPerDay: number;
  dailyLossR: number;
  weeklyLossR: number;
  monthlyLossR: number;
  /** How many stocks the board's shortlist holds. */
  shortlist: number;
  rates: CostRates;
}

export const DEFAULT_SETTINGS: IntradaySettings = {
  capital: 30000, riskRs: 150, leverage: 5, narrowBelow: 0.1,
  stopFloorPct: 0.2, adrFloorPct: 10, maxTradesPerDay: 2, dailyLossR: 2, weeklyLossR: 5, monthlyLossR: 10, shortlist: 6,
  rates: DEFAULT_RATES,
};

// ---- Price steps ------------------------------------------------------------------

/** NSE's price step for shares, by the previous close. */
export function slabTick(prevClose: number): number {
  if (prevClose < 250) return 0.01;
  if (prevClose < 1000) return 0.05;
  if (prevClose < 5000) return 0.1;
  if (prevClose < 10000) return 0.5;
  if (prevClose < 20000) return 1;
  return 5;
}

const onTick = (x: number, t: number) => Math.abs(Math.round(x / t) * t - x) < 1e-6;

/** The slab's step, unless the day's own prices show a finer one. */
export function inferTick(prevClose: number, prices: number[]): number {
  const t = slabTick(prevClose);
  return prices.every((p) => onTick(p, t)) ? t : 0.01;
}

const floorTo = (x: number, t: number) => r2(Math.floor(x / t + 1e-7) * t);
const ceilTo = (x: number, t: number) => r2(Math.ceil(x / t - 1e-7) * t);

// ---- Context ----------------------------------------------------------------------

export interface HLC { h: number; l: number; c: number }

/** Values typed by hand. Each one overrides what the bars would give. */
export interface ManualHistory {
  wk?: HLC | null;
  mo?: HLC | null;
  prev2?: HLC | null;
  adr?: number | null;
}

export type Source = "bars" | "typed" | null;

export interface StockContext {
  sym: string;
  /** The trading day this plan is for. */
  session: string;
  /** Yesterday: the last session before `session`. */
  prev: Bar;
  lv: Levels;
  lvPrev: Levels | null;
  wk: Levels | null;
  mo: Levels | null;
  wkInfo: PeriodHLC | null;
  moInfo: PeriodHLC | null;
  adr: number | null;
  atr: number | null;
  hi20: number | null;
  lo20: number | null;
  nr4: Tri;
  nr7: Tri;
  inside: Tri;
  ratio520: number | null;
  width: WidthClass;
  relation: Relation | null;
  /** The stock's price step; stops and targets are moved onto it. Null leaves them as computed. */
  tick: number | null;
  lot: number | null;
  leaving: boolean;
  from: { wk: Source; mo: Source; adr: Source; prev2: Source };
  /** Sessions of history available before the plan's day. */
  sessions: number;
  warnings: string[];
}

export interface ContextInput {
  sym: string;
  session: string;
  bars: Bar[];
  manual?: ManualHistory | null;
  tick?: number | null;
  lot?: number | null;
  leaving?: boolean;
}

const okHLC = (x: HLC | null | undefined): x is HLC =>
  !!x && x.h >= x.l && x.l > 0 && Number.isFinite(x.c) && x.c > 0;

export function buildContext(inp: ContextInput): StockContext | null {
  const hist = before(inp.bars, inp.session);
  const prev = hist[hist.length - 1];
  if (!prev) return null;
  const lv = computeLevels(prev.h, prev.l, prev.c);
  if (!lv) return null;
  const m = inp.manual ?? {};
  const warnings: string[] = [];

  const b2 = hist[hist.length - 2];
  const prev2: HLC | null = okHLC(m.prev2) ? m.prev2 : b2 ? { h: b2.h, l: b2.l, c: b2.c } : null;
  const lvPrev = prev2 ? computeLevels(prev2.h, prev2.l, prev2.c) : null;

  const wkInfo = previousPeriod(hist, inp.session, "week");
  const moInfo = previousPeriod(hist, inp.session, "month");
  const period = (typed: HLC | null | undefined, info: PeriodHLC | null, name: string): [Levels | null, Source] => {
    if (okHLC(typed)) return [computeLevels(typed.h, typed.l, typed.c), "typed"];
    if (!info) return [null, null];
    if (!info.complete) {
      warnings.push(`The ${name} CPR is not shown: the price history does not reach back before that ${name === "weekly" ? "week" : "month"}, so its high and low may be wrong. Get history or type the values.`);
      return [null, null];
    }
    return [computeLevels(info.h, info.l, info.c), "bars"];
  };
  const [wk, wkFrom] = period(m.wk, wkInfo, "weekly");
  const [mo, moFrom] = period(m.mo, moInfo, "monthly");

  const typedAdr = m.adr != null && m.adr > 0 ? m.adr : null;
  const barAdr = adrOf(hist, inp.session);
  const flags = rangeFlags(hist, inp.session);

  return {
    sym: inp.sym, session: inp.session, prev, lv, lvPrev, wk, mo,
    wkInfo: wkFrom === "bars" ? wkInfo : null, moInfo: moFrom === "bars" ? moInfo : null,
    adr: typedAdr ?? barAdr, atr: atrOf(hist, inp.session),
    hi20: flags.hi20, lo20: flags.lo20, nr4: flags.nr4, nr7: flags.nr7, inside: flags.inside,
    ratio520: flags.ratio520,
    width: widthClass(lv.width_pct),
    relation: lvPrev ? relation(lv, lvPrev) : null,
    tick: inp.tick ?? null, lot: inp.lot ?? null, leaving: !!inp.leaving,
    from: {
      wk: wkFrom, mo: moFrom,
      adr: typedAdr != null ? "typed" : barAdr != null ? "bars" : null,
      prev2: okHLC(m.prev2) ? "typed" : b2 ? "bars" : null,
    },
    sessions: hist.length,
    warnings,
  };
}

// ---- Levels, by name --------------------------------------------------------------

export type LevelGroup = "daily" | "prev" | "weekly" | "monthly" | "range20" | "camarilla";

export interface NamedLevel {
  id: string;
  label: string;
  price: number;
  group: LevelGroup;
  /** Shown in "in the way" lists. Minor levels are listed in the ladder only. */
  major: boolean;
}

type LevelProvider = (ctx: StockContext) => NamedLevel[];

const ladder = (lv: Levels, group: LevelGroup, prefix: string, ids: (keyof Levels)[], major: boolean): NamedLevel[] =>
  ids.map((k) => ({
    id: `${group}.${k}`, label: `${prefix}${k === "p" ? "pivot" : k.toUpperCase()}`, price: lv[k], group, major,
  }));

/** Add a provider here to put a new kind of level on every ladder and card. */
export const LEVEL_PROVIDERS: LevelProvider[] = [
  (c) => ladder(c.lv, "daily", "", ["r4", "r3", "r2", "r1", "tc", "p", "bc", "s1", "s2", "s3", "s4"], true),
  (c) => [
    { id: "prev.high", label: "Yesterday's high", price: c.prev.h, group: "prev", major: true },
    { id: "prev.low", label: "Yesterday's low", price: c.prev.l, group: "prev", major: true },
    { id: "prev.close", label: "Yesterday's close", price: c.prev.c, group: "prev", major: false },
  ],
  (c) => (c.wk ? ladder(c.wk, "weekly", "Weekly ", ["r1", "tc", "p", "bc", "s1"], true) : []),
  (c) => (c.mo ? ladder(c.mo, "monthly", "Monthly ", ["r1", "tc", "p", "bc", "s1"], true) : []),
  (c) => [
    ...(c.hi20 != null ? [{ id: "range20.high", label: "20-day high", price: r2(c.hi20), group: "range20" as const, major: true }] : []),
    ...(c.lo20 != null ? [{ id: "range20.low", label: "20-day low", price: r2(c.lo20), group: "range20" as const, major: true }] : []),
  ],
  (c) => [
    { id: "camarilla.h3", label: "Camarilla H3", price: c.lv.h3, group: "camarilla", major: false },
    { id: "camarilla.l3", label: "Camarilla L3", price: c.lv.l3, group: "camarilla", major: false },
  ],
];

export function namedLevels(ctx: StockContext): NamedLevel[] {
  return LEVEL_PROVIDERS.flatMap((p) => p(ctx)).sort((a, b) => b.price - a.price);
}

// ---- One setup, one signal candle -------------------------------------------------

export interface Signal {
  /** HH:MM of the signal candle. */
  time: string | null;
  /** Its close: the entry. */
  close: number;
  low: number | null;
  high: number | null;
  vwapOk: Tri;
  emaOk: Tri;
  volOk: Tri;
}

export interface GuardResult {
  id: string;
  label: string;
  lesson: string;
  ok: Tri;
  /** Smallest risk per share that passes. */
  need: number | null;
}

export interface Sizing {
  qty: number;
  limitedBy: "risk" | "capital";
  positionValue: number;
  /** Rupees lost if the stop is hit, before charges. */
  riskRs: number;
  costTarget: number;
  costStop: number;
  /** Charges as a share of the rupees at risk. */
  costR: number;
  netTargetR: number;
  netStopR: number;
}

export type Verdict = "take" | "wait" | "pass";

export interface Evaluation {
  setup: SetupId;
  dir: Dir;
  entry: number;
  stop: number;
  target: number;
  risk: number;
  riskPct: number;
  reward: number;
  rr: number;
  zone: Zone;
  checks: Checks;
  grade: GradeResult;
  guards: GuardResult[];
  sizing: Sizing;
  verdict: Verdict;
  reasons: string[];
}

export function sizeFor(entry: number, stop: number, target: number, dir: Dir, st: IntradaySettings): Sizing {
  const risk = (entry - stop) * dir;
  const byRisk = Math.floor(st.riskRs / risk);
  const byCapital = Math.floor((st.capital * st.leverage) / entry);
  const qty = Math.max(0, Math.min(byRisk, byCapital));
  const cost = (exit: number) => {
    const [buy, sell] = dir > 0 ? [entry, exit] : [exit, entry];
    return qty >= 1 ? roundTripCost(buy * qty, sell * qty, st.rates).total : 0;
  };
  const riskRs = r2(qty * risk);
  const costTarget = cost(target), costStop = cost(stop);
  const atRisk = qty * risk;
  return {
    qty, limitedBy: byCapital < byRisk ? "capital" : "risk",
    positionValue: r2(qty * entry), riskRs, costTarget, costStop,
    costR: atRisk > 0 ? Math.round((costTarget / atRisk) * 100) / 100 : 0,
    netTargetR: atRisk > 0 ? Math.round((((target - entry) * dir * qty - costTarget) / atRisk) * 100) / 100 : 0,
    netStopR: atRisk > 0 ? Math.round(((-atRisk - costStop) / atRisk) * 100) / 100 : 0,
  };
}

export function evaluate(ctx: StockContext, setupId: SetupId, dir: Dir, sig: Signal,
                         st: IntradaySettings = DEFAULT_SETTINGS): Evaluation | null {
  const setup = SETUPS[setupId];
  const c = sig.close;
  if (!(c > 0)) return null;
  const b = buffer(c);
  let stop = r2(setup.stopBase(ctx.lv, dir, { low: sig.low, high: sig.high }) - dir * b);
  let target = r2(setup.target(ctx.lv, dir));
  if (ctx.tick) {
    // Onto the stock's price step: the stop a step further away, the target a step nearer.
    stop = dir > 0 ? floorTo(stop, ctx.tick) : ceilTo(stop, ctx.tick);
    target = dir > 0 ? floorTo(target, ctx.tick) : ceilTo(target, ctx.tick);
  }
  const risk = (c - stop) * dir;
  const reward = (target - c) * dir;
  if (risk <= 0) return null;
  const rr = reward / risk;

  const input = {
    setup, dir, lv: ctx.lv, wk: ctx.wk, mo: ctx.mo, close: c, rr,
    time: sig.time, vwapOk: sig.vwapOk, emaOk: sig.emaOk, volOk: sig.volOk,
  };
  const checks = Object.fromEntries(CHECK_ORDER.map((id) => [id, CHECKS[id].test(input)])) as Checks;
  const grade = gradeOf(checks);

  const g = { entry: c, risk, adr: ctx.adr, stopFloorPct: st.stopFloorPct, adrFloorPct: st.adrFloorPct };
  const guards: GuardResult[] = GUARDS.map((def) => {
    const need = def.minRisk(g);
    return { id: def.id, label: def.label(g), lesson: def.lesson, need: need == null ? null : r2(need),
             ok: need == null ? null : risk >= need - 1e-9 };
  });
  const sizing = sizeFor(c, stop, target, dir, st);

  const reasons: string[] = [];
  let verdict: Verdict;
  const failedGuard = guards.find((x) => x.ok === false);
  if (grade.possible === "C") {
    verdict = "pass";
    reasons.push("The checklist grades this a C: no trade.");
  } else if (failedGuard) {
    verdict = "pass";
    reasons.push(`${failedGuard.label}: it is not. The stop is inside the noise (Lesson ${failedGuard.lesson}).`);
  } else if (sizing.qty < 1) {
    verdict = "pass";
    reasons.push("The position limit does not cover even one share.");
  } else if (grade.confirmed !== "C" && grade.confirmed === grade.possible) {
    verdict = "take";
  } else if (grade.confirmed !== "C") {
    verdict = "take";
    reasons.push(`Already a ${grade.confirmed}. The open checks could lift it to ${grade.possible}.`);
  } else {
    verdict = "wait";
    reasons.push("Checks are still open. Confirm them on the chart before entering.");
  }
  return {
    setup: setupId, dir, entry: c, stop, target, risk: r2(risk), riskPct: Math.round((risk / c) * 1e5) / 1e3,
    reward: r2(reward), rr: Math.round(rr * 100) / 100, zone: zone(c, ctx.lv),
    checks, grade, guards, sizing, verdict, reasons,
  };
}

// ---- One setup, before the open ---------------------------------------------------

export interface LevelRef { label: string; price: number; group: LevelGroup; distPct: number }

export type CardStatus = "A" | "B" | "skip";

export interface Card {
  key: string;
  setup: SetupId;
  dir: Dir;
  name: string;
  lesson: string;
  /** The level the signal candle must close beyond. */
  level: number;
  levelName: string;
  target: number;
  targetName: string;
  /** Stop if the signal candle adds nothing: the best case for setups that depend on the candle. */
  stop: number;
  stopDependsOnCandle: boolean;
  /**
   * Closes for which reward-to-risk and the stop floors all hold. `near` is the
   * close nearest the level, `far` the furthest. Null when no close qualifies.
   */
  window: { near: number; far: number } | null;
  /** What sets the near edge. */
  nearBecause: "level" | "stop_floor";
  atNear: Evaluation | null;
  atFar: Evaluation | null;
  /** Best grade this card can reach today. */
  status: CardStatus;
  grade: GradeResult;
  /** Checks as far as the morning can tell; chart checks are null. */
  checks: Checks;
  /** Why it is a skip, or why it cannot be an A. */
  reasons: string[];
  /** Things to note that do not change the grade. */
  notes: string[];
  /** Distance from the nearest valid close to the target, as a percent of an average day's range. Null without ADR. */
  targetAdrPct: number | null;
  /** Major levels between the entry and the target. */
  inTheWay: LevelRef[];
  /** Other levels sitting at the trigger level, and at the target. */
  atLevel: LevelRef[];
  atTarget: LevelRef[];
}

const CONFLUENCE_PCT = 0.15;
/** A target this share of ADR away from the entry gets a note on the card (Lesson 15.1). */
export const FAR_TARGET_ADR_PCT = 50;

function refs(from: number): (l: NamedLevel) => LevelRef {
  return (l) => ({ label: l.label, price: l.price, group: l.group,
                   distPct: Math.round((Math.abs(l.price - from) / from) * 1e4) / 100 });
}

const blankSignal = (close: number): Signal =>
  ({ time: null, close, low: null, high: null, vwapOk: null, emaOk: null, volOk: null });

export function buildCard(ctx: StockContext, setupId: SetupId, dir: Dir,
                          st: IntradaySettings = DEFAULT_SETTINGS): Card {
  const setup = SETUPS[setupId];
  const lv = ctx.lv;
  const level = setup.level(lv, dir);
  const t = ctx.tick ?? TICK;
  const levelKey = (Object.keys(lv) as (keyof Levels)[]).find((k) => ["tc", "bc", "r1", "s1"].includes(k) && lv[k] === level);
  const evalAt = (close: number) => evaluate(ctx, setupId, dir, blankSignal(close), st);
  const feasible = (close: number) => {
    const ev = evalAt(close);
    return !!ev && (close - level) * dir > 0 && ev.checks.rr === true && ev.checks.daily_side !== false &&
      ev.checks.zone_ok === true && ev.guards.every((g) => g.ok !== false);
  };

  // First price step beyond the level, then outward until the stop floors hold.
  const first = dir > 0 ? r2(floorTo(level, t) + t) : r2(ceilTo(level, t) - t);
  const atFirst = evalAt(first);
  const stop = atFirst?.stop ?? r2(setup.stopBase(lv, dir, { low: null, high: null }) - dir * buffer(level));
  const target = atFirst?.target ?? r2(setup.target(lv, dir));

  let near = first, far = first, window: Card["window"] = null;
  let nearBecause: Card["nearBecause"] = "level";
  const reasons: string[] = [];
  const notes: string[] = [];

  if (atFirst) {
    const rrEdge = (target + RULES.minRR * stop) / (1 + RULES.minRR);
    far = dir > 0 ? floorTo(rrEdge, t) : ceilTo(rrEdge, t);
    const need = Math.max(...atFirst.guards.map((g) => g.need ?? 0));
    const floorEdge = stop + dir * need;
    const nf = dir > 0 ? ceilTo(floorEdge, t) : floorTo(floorEdge, t);
    if ((nf - near) * dir > 0) { near = nf; nearBecause = "stop_floor"; }
    // The two edges above are estimates. Settle each on the exact price step:
    // inward while it fails, then outward while the next step still passes.
    const step = (x: number, by: number) => r2(x + by * dir * t);
    for (let k = 0; k < 400 && (far - near) * dir >= 0 && !feasible(far); k += 1) far = step(far, -1);
    for (let k = 0; k < 400 && (far - near) * dir >= 0 && !feasible(near); k += 1) near = step(near, 1);
    if ((far - near) * dir >= -1e-9 && feasible(near) && feasible(far)) {
      for (let k = 0; k < 400 && feasible(step(far, 1)); k += 1) far = step(far, 1);
      for (let k = 0; k < 400 && (step(near, -1) - first) * dir >= 0 && feasible(step(near, -1)); k += 1) near = step(near, -1);
      if ((near - first) * dir <= 1e-9) nearBecause = "level";
      window = { near, far };
    }
  }

  const atNear = window ? evalAt(window.near) : null;
  const atFar = window ? evalAt(window.far) : null;

  // Checks over the whole window: where the two ends disagree, it depends on the close.
  const a = atNear?.checks, b = atFar?.checks;
  const probe = atFirst?.checks;
  const checks = Object.fromEntries(CHECK_ORDER.map((id) => {
    if (a && b) return [id, a[id] === b[id] ? a[id] : null];
    return [id, probe ? probe[id] : null];
  })) as Checks;
  const grade = gradeOf(checks);

  let status: CardStatus;
  if (!setup.withTrend) {
    status = "skip";
    reasons.push("Counter-trend: the checklist grades every fade a C. The course keeps it for paper trading only.");
  } else if (!window) {
    status = "skip";
    if (!atFirst || atFirst.checks.rr === false) {
      reasons.push(`Reward-to-risk is under ${RULES.minRR} even for a close right at the level: ${setup.targetText(dir)} is too near.`);
    } else {
      reasons.push(`No close works: near the level the stop is smaller than the floor (${st.stopFloorPct}% of price${ctx.adr != null ? `, ${st.adrFloorPct}% of ADR` : ""}), and further out the reward-to-risk drops under ${RULES.minRR}.`);
    }
  } else if (grade.possible === "C") {
    status = "skip";
    for (const id of CHECK_ORDER) {
      if (checks[id] === false && CHECKS[id].stage !== "chart") reasons.push(`${CHECKS[id].label}: no.`);
    }
  } else {
    status = grade.possible;
    if (status === "B") {
      for (const id of grade.failed) {
        if (CHECKS[id].stage !== "chart") reasons.push(`Not an A: ${CHECKS[id].label.toLowerCase()} — no.`);
      }
    }
  }

  if (window && a && b) {
    const flips: [CheckId, Levels | null, string][] = [
      ["weekly_with", ctx.wk, "weekly"], ["weekly_ok", ctx.wk, "weekly"], ["monthly_ok", ctx.mo, "monthly"],
    ];
    const seen = new Set<string>();
    for (const [id, plv, name] of flips) {
      if (a[id] === b[id] || !plv || seen.has(name)) continue;
      seen.add(name);
      const edge = [plv.tc, plv.bc].find((p) => (p - window!.near) * dir >= 0 && (window!.far - p) * dir >= 0);
      if (edge != null) {
        notes.push(`The ${name} CPR edge at ${edge.toFixed(2)} is inside the entry window: the grade depends on which side of it the candle closes.`);
      }
    }
  }
  if (ctx.wk == null) notes.push("Weekly CPR is missing, so the weekly check is open. Get history or type last week's high, low and close.");
  if (ctx.mo == null) notes.push("Monthly CPR is missing, so the monthly check is open. Get history or type last month's high, low and close.");
  if (setup.stopNeedsCandle) {
    notes.push(`The stop shown is the best case. If the signal candle's ${dir > 0 ? "low is lower" : "high is higher"}, the stop moves there and the latest valid close comes nearer. Type the candle in below to get the real numbers.`);
  }

  const all = namedLevels(ctx);
  const own = new Set([level, target]);
  const entryRef = window ? window.near : first;
  const targetAdrPct = ctx.adr != null && ctx.adr > 0 ? Math.round((Math.abs(target - entryRef) / ctx.adr) * 100) : null;
  if (targetAdrPct != null && targetAdrPct >= FAR_TARGET_ADR_PCT && window) {
    notes.push(`The target is ${targetAdrPct}% of an average day's range away from the nearest valid close. That is a long way for one session: the reward-to-risk is large because the target is far, not because the trade is safer. Decide before the entry what you will do if price stalls part of the way.`);
  }
  const toRef = refs(entryRef);
  const inTheWay = all
    .filter((l) => l.major && l.group !== "daily" && !own.has(l.price) &&
      (l.price - entryRef) * dir > 0 && (target - l.price) * dir > 0)
    .sort((x, y) => (x.price - y.price) * dir)
    .map(toRef);
  const nearTo = (p: number) => (l: NamedLevel) =>
    l.group !== "daily" && l.major && (Math.abs(l.price - p) / p) * 100 <= CONFLUENCE_PCT;
  const atLevel = all.filter(nearTo(level)).map(refs(level));
  const atTarget = all.filter(nearTo(target)).map(refs(target));

  return {
    key: `${setupId}:${dir}`, setup: setupId, dir, name: setupName(setupId, dir), lesson: setup.lesson,
    level, levelName: levelKey ? levelKey.toUpperCase() : "level",
    target, targetName: setup.targetText(dir), stop, stopDependsOnCandle: setup.stopNeedsCandle,
    window, nearBecause, atNear, atFar, status, grade, checks, reasons, notes,
    targetAdrPct, inTheWay, atLevel, atTarget,
  };
}

// ---- The whole stock --------------------------------------------------------------

export interface Read {
  id: string;
  tone: "good" | "warn" | "info";
  title: string;
  text: string;
  lesson?: string;
}

export interface StockPlan {
  ctx: StockContext;
  cards: Card[];
  /** Best reachable grade for longs, for shorts, and overall. */
  long: CardStatus;
  short: CardStatus;
  best: CardStatus;
  reads: Read[];
}

const RANK: Record<CardStatus, number> = { A: 2, B: 1, skip: 0 };
const better = (x: CardStatus, y: CardStatus) => (RANK[x] >= RANK[y] ? x : y);

const pct = (x: number, of: number) => `${((x / of) * 100).toFixed(2)}%`;

const RELATION_TEXT: Record<Relation, string> = {
  ascending: "Today's CPR is above yesterday's (ascending).",
  descending: "Today's CPR is below yesterday's (descending).",
  inside: "Today's CPR is inside yesterday's.",
  outside: "Today's CPR engulfs yesterday's (outside).",
  overlap_up: "Today's CPR overlaps yesterday's, with a higher pivot.",
  overlap_down: "Today's CPR overlaps yesterday's, with a lower pivot.",
};

function sideWord(s: number): string {
  return s > 0 ? "above" : s < 0 ? "below" : "inside";
}

export function contextReads(ctx: StockContext, st: IntradaySettings = DEFAULT_SETTINGS): Read[] {
  const out: Read[] = [];
  const { lv, prev } = ctx;
  out.push({
    id: "width", tone: ctx.width === "narrow" ? "good" : ctx.width === "wide" ? "warn" : "info", lesson: "3.2",
    title: `${ctx.width[0]!.toUpperCase()}${ctx.width.slice(1)} CPR: ${lv.width_pct.toFixed(3)}% of the pivot`,
    text: ctx.width === "narrow"
      ? "Narrow is needed for an A. In the course's tests it meant nearby levels and a small stop, not a bigger day."
      : ctx.width === "wide"
        ? "A wide CPR is a C for every setup: no trade by the checklist."
        : "Medium width: B is the best this stock can be today.",
  });
  if (ctx.relation) {
    out.push({ id: `relation.${ctx.relation}`, tone: "info", lesson: "3.3", title: RELATION_TEXT[ctx.relation],
               text: "This is context, not a check. It does not change the grade." });
  }
  for (const [name, plv, lesson] of [["weekly", ctx.wk, "3.6"], ["monthly", ctx.mo, "3.6"]] as const) {
    if (!plv) continue;
    const s = side(prev.c, plv);
    const where = sideWord(s);
    out.push({
      id: `${name}.side`, tone: "info", lesson,
      title: `Yesterday closed ${where} the ${name} CPR (${plv.bc.toFixed(2)} to ${plv.tc.toFixed(2)})`,
      text: name === "weekly"
        ? (s > 0 ? "Longs taken above it agree with the week. Shorts taken above it are against it: a C."
          : s < 0 ? "Shorts taken below it agree with the week. Longs taken below it are against it: a C."
            : "Inside the weekly CPR neither side has the week behind it: B at best until price leaves it.")
        : (s > 0 ? "Shorts taken above it are against the month and cannot be an A."
          : s < 0 ? "Longs taken below it are against the month and cannot be an A."
            : "Inside the monthly CPR: the month is not against either side."),
    });
  }
  if (ctx.nr7) {
    out.push({ id: "nr7", tone: "warn", lesson: "15.6", title: "Yesterday was an NR7: its narrowest range in seven days",
               text: "Expect a quieter day, not a breakout. The course's setups did worse on the day after an NR7. It does not change the grade; it is a reason to be choosy." });
  } else if (ctx.inside) {
    out.push({ id: "inside", tone: "info", lesson: "15.6", title: "Yesterday was an inside day",
               text: "In the course's tests the next day was slightly quieter than usual. It does not change the grade." });
  }
  if (ctx.ratio520 != null && (ctx.ratio520 < 0.75 || ctx.ratio520 > 1.25)) {
    const shrinking = ctx.ratio520 < 0.75;
    out.push({ id: shrinking ? "contracting" : "expanding", tone: shrinking ? "warn" : "info", lesson: "15.6",
               title: `Daily ranges are ${shrinking ? "contracting" : "expanding"}: the last five days average ${(ctx.ratio520 * 100).toFixed(0)}% of the last twenty`,
               text: shrinking ? "Quiet tends to follow quiet. Far targets are less likely." : "Wide tends to follow wide. The day is more likely to have room." });
  }
  if (ctx.adr != null) {
    const span = lv.r1 - lv.s1;
    out.push({
      id: "adr", tone: "info", lesson: "15.1",
      title: `ADR ${ctx.adr.toFixed(2)} (${pct(ctx.adr, prev.c)} of price)${ctx.atr != null ? ` · ATR(14) ${ctx.atr.toFixed(2)}` : ""}`,
      text: `R1 to S1 spans ${((span / ctx.adr) * 100).toFixed(0)}% of an average day. The CPR to R1 is ${(((lv.r1 - lv.tc) / ctx.adr) * 100).toFixed(0)}% of it, and the CPR to S1 is ${(((lv.bc - lv.s1) / ctx.adr) * 100).toFixed(0)}%.`,
    });
  } else {
    out.push({ id: "adr.missing", tone: "warn", lesson: "15.4", title: "ADR is not known",
               text: "The stop is checked against 0.2% of price only. Get history or type the ADR to add the second stop check." });
  }
  const maxShares = Math.floor((st.capital * st.leverage) / prev.c);
  if (maxShares < 1) {
    out.push({ id: "afford", tone: "warn", title: "One share costs more than your position limit",
               text: `Capital ${st.capital.toLocaleString("en-IN")} at ${st.leverage}× covers ${(st.capital * st.leverage).toLocaleString("en-IN")}. This stock cannot be traded at that size.` });
  }
  if (ctx.leaving) {
    out.push({ id: "leaving", tone: "warn", title: "Leaving F&O",
               text: "NSE lists no contracts for this stock beyond the near months. Liquidity may thin out." });
  }
  for (const w of ctx.warnings) out.push({ id: "data", tone: "warn", title: "Data", text: w });
  return out;
}

export function stockPlan(ctx: StockContext, st: IntradaySettings = DEFAULT_SETTINGS): StockPlan {
  const cards: Card[] = [];
  for (const id of SETUP_ORDER) for (const dir of [1, -1] as Dir[]) cards.push(buildCard(ctx, id, dir, st));
  const bestOf = (dir: Dir) => cards.filter((c) => c.dir === dir).reduce<CardStatus>((acc, c) => better(acc, c.status), "skip");
  const long = bestOf(1), short = bestOf(-1);
  return { ctx, cards, long, short, best: better(long, short), reads: contextReads(ctx, st) };
}

// ---- After the open ---------------------------------------------------------------

export interface OpenRead {
  zone: OpenZone;
  gapPct: number;
  note: string;
  first: Card[];
  later: Card[];
}

export function openRead(plan: StockPlan, open: number): OpenRead {
  const z = openZone(open, plan.ctx.lv);
  const def = OPEN_PLAYS[z];
  const pick = (rank: "first" | "later") => def.plays.filter((p) => p.rank === rank)
    .map((p) => plan.cards.find((c) => c.setup === p.setup && c.dir === p.dir))
    .filter((c): c is Card => !!c);
  return {
    zone: z, gapPct: Math.round(((open - plan.ctx.prev.c) / plan.ctx.prev.c) * 1e4) / 100,
    note: def.note, first: pick("first"), later: pick("later"),
  };
}

export interface First15Read { pct: number; band: "quiet" | "normal" | "wide"; text: string }

/** The first 15 minutes' range against ADR (Lesson 15.6). */
export function first15Read(ctx: StockContext, range15: number): First15Read | null {
  if (ctx.adr == null || !(ctx.adr > 0) || !(range15 > 0)) return null;
  const p = (range15 / ctx.adr) * 100;
  const band = p < 30 ? "quiet" : p >= 45 ? "wide" : "normal";
  return {
    pct: Math.round(p), band,
    text: band === "quiet" ? "A quiet open. In the course's sample such days rarely covered a full ADR: a far target is unlikely."
      : band === "wide" ? "A wide open. About half of such days covered a full ADR in the course's sample: the day has room."
        : "An ordinary open. It says little either way.",
  };
}

export type { Grade };
