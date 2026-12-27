// -----------------------------------------------------------------------------
// Learn portal — replay trainer rules (pure).
//
// A replay walks a real session one 5-minute candle at a time. These helpers
// decide what a newly revealed candle does to an open paper trade, and which
// course rules an entry breaks. Same conventions as the Python backtest
// (plutus/learn/build.py): the stop wins when one candle touches both stop and
// target, and anything still open is closed at the 15:10 candle.
// -----------------------------------------------------------------------------
import { checkPlan, side, zone, type Direction, type Levels } from "./learnCpr";
import type { LearnSettings } from "./learnProgress";
import type { RawCandle } from "../learn/types";

export const FIRST_ENTRY = "09:30";
export const LAST_ENTRY = "14:30";
export const TIME_EXIT = "15:10";

export interface OpenTrade {
  direction: Direction;
  entry: number;
  /** The live stop. It may be tightened during the trade, never loosened. */
  stop: number;
  /** The stop at entry — the planned risk that R is measured against. */
  stop0: number;
  target: number;
  qty: number;
  /** Candle index the trade was entered on (at its close). */
  i: number;
  setup: string;
  /** The trader's own grade, chosen before entry ("" = not graded). */
  grade?: "A" | "B" | "C" | "";
  /** Rule-break tags recorded at entry. */
  mistakes: string[];
}

export type ExitHow = "target" | "stop" | "time" | "manual";

export interface ClosedTrade extends OpenTrade {
  exitI: number;
  exit: number;
  how: ExitHow;
}

/** What candle `i` does to an open trade; null while it stays open. */
export function stepTrade(t: OpenTrade, candle: RawCandle, i: number): ClosedTrade | null {
  const [time, , high, low, close] = candle;
  const stopHit = t.direction > 0 ? low <= t.stop : high >= t.stop;
  const targetHit = t.direction > 0 ? high >= t.target : low <= t.target;
  if (stopHit) return { ...t, exitI: i, exit: t.stop, how: "stop" };
  if (targetHit) return { ...t, exitI: i, exit: t.target, how: "target" };
  if (time >= TIME_EXIT) return { ...t, exitI: i, exit: close, how: "time" };
  return null;
}

/**
 * Can the stop be moved to `next`? Only towards the trade (tighter), and only
 * to a price the market has not already passed. Returns the reason if not.
 */
export function tightenProblem(t: OpenTrade, next: number, price: number): string | null {
  if (!(next > 0)) return "Enter a stop price.";
  if (t.direction > 0) {
    if (next <= t.stop) return "A stop may only be moved up on a long — never further away.";
    if (next >= price) return "The stop must stay below the current price.";
  } else {
    if (next >= t.stop) return "A stop may only be moved down on a short — never further away.";
    if (next <= price) return "The stop must stay above the current price.";
  }
  return null;
}

export interface EntryWarning { tag: string; text: string }

export function entryWarnings(args: {
  lv: Levels; time: string; direction: Direction; entry: number; stop: number; target: number;
  tradesToday: number; netRToday: number; settings: LearnSettings;
}): EntryWarning[] {
  const { lv, time, direction, entry, stop, target, tradesToday, netRToday, settings } = args;
  const out: EntryWarning[] = [];
  const z = zone(entry, lv);
  const s = side(entry, lv);
  if (time < FIRST_ENTRY) {
    out.push({ tag: "Traded the first 15 minutes", text: "It is before 9:30. The first 15 minutes are the noisiest of the day." });
  }
  if (time > LAST_ENTRY) {
    out.push({ tag: "Late entry after 14:30", text: "It is after 14:30. There is little time left before the 15:10 exit." });
  }
  if (s === 0) {
    out.push({ tag: "Traded inside CPR", text: "Price is inside the daily CPR — the course's no-trade zone." });
  } else if (s !== direction) {
    out.push({ tag: "Against the daily CPR",
               text: `Price is ${s > 0 ? "above" : "below"} the daily CPR and this trade goes the other way.` });
  }
  if ((direction > 0 && (z === "r3_r4" || z === "above_r4")) || (direction < 0 && (z === "s3_s4" || z === "below_s4"))) {
    out.push({ tag: "Chased the move", text: `Price is already beyond ${direction > 0 ? "R3" : "S3"} — no fresh entries out here.` });
  }
  const chk = checkPlan({ direction, entry, stop, target });
  if (chk.valid && chk.rr < 1.5) {
    out.push({ tag: "Reward under 1.5× risk", text: `Reward is only ${chk.rr.toFixed(2)} times the risk. The rule is at least 1.5.` });
  }
  if (tradesToday >= settings.maxTradesPerDay) {
    out.push({ tag: "Broke the daily limit", text: `You have already taken ${tradesToday} trades today; your limit is ${settings.maxTradesPerDay}.` });
  } else if (netRToday <= -settings.dailyLossR) {
    out.push({ tag: "Broke the daily limit", text: `You are down ${Math.abs(netRToday).toFixed(2)}R today; your stop-for-the-day is ${settings.dailyLossR}R.` });
  }
  return out;
}
