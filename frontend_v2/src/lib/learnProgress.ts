// -----------------------------------------------------------------------------
// Learn portal — progress rules (pure, no storage, no UI).
//
// One JSON document holds everything the learner does: lessons read, every
// quiz answer, checkpoint attempts, written explanations, scenario decisions,
// replay sessions and the paper journal. lib/learnStore.ts persists it.
//
// The rules that decide "pass" or "revisit" live here so they are testable:
//   * a checkpoint passes at 80% with no critical question missed
//   * 60–79% → revisit the weak lessons, below 60% → redo the part
//   * a missed question comes back after 1, then 3, then 7 days
// -----------------------------------------------------------------------------
import { tradeResult, type CostRates, DEFAULT_RATES, type Direction } from "./learnCpr";
import type { Grade, Question, Scenario } from "../learn/types";

export const PASS_PCT = 80;
export const REVISIT_PCT = 60;
export const REVIEW_DAYS = [1, 3, 7] as const;

export interface QuizRecord {
  ok: boolean;
  tries: number;
  at: string;
  /** Leitner box: 0 = missed, grows with each correct review. */
  box: number;
  /** ISO date the question is next due for review, or "" when retired. */
  due: string;
}

export interface CheckpointAttempt {
  at: string;
  score: number;
  total: number;
  pct: number;
  criticalMissed: string[];
  missed: string[];
  passed: boolean;
}

export type ScenarioAnswer = "long" | "short" | "out";

export interface ScenarioRecord {
  answer: ScenarioAnswer;
  credit: number;
  critical: boolean;
  at: string;
}

export interface PaperTrade {
  id: string;
  source: "replay" | "manual";
  date: string;
  symbol: string;
  direction: Direction;
  entry: number;
  stop: number;
  target: number;
  qty: number;
  exit: number | null;
  entryTime: string;
  exitTime: string;
  exitHow: string;
  setup: string;
  grade: Grade | "";
  notes: string;
  mistakes: string[];
  dayId?: string;
  createdAt: string;
}

export interface LearnSettings {
  capital: number;
  /** Risk per trade, percent of capital. */
  riskPct: number;
  leverage: number;
  maxTradesPerDay: number;
  /** Stop for the day after losing this many R. */
  dailyLossR: number;
}

export interface LearnState {
  v: 1;
  updatedAt: string;
  lessons: Record<string, string>;
  quiz: Record<string, QuizRecord>;
  checkpoints: Record<string, CheckpointAttempt[]>;
  explain: Record<string, { text: string; rating?: 1 | 2 | 3; at: string }>;
  scenarios: Record<string, ScenarioRecord>;
  replays: Record<string, { at: string; trades: number; netR: number }>;
  paper: PaperTrade[];
  settings: LearnSettings;
}

export const DEFAULT_SETTINGS: LearnSettings = {
  capital: 30000, riskPct: 0.5, leverage: 5, maxTradesPerDay: 2, dailyLossR: 2,
};

export function emptyState(now = ""): LearnState {
  return { v: 1, updatedAt: now, lessons: {}, quiz: {}, checkpoints: {}, explain: {},
           scenarios: {}, replays: {}, paper: [], settings: { ...DEFAULT_SETTINGS } };
}

/** Accept anything parsed from storage / an import file; never throw. */
export function normaliseState(raw: unknown): LearnState {
  const base = emptyState();
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Partial<LearnState>;
  const obj = <T,>(v: unknown, d: T): T => (v && typeof v === "object" && !Array.isArray(v) ? (v as T) : d);
  return {
    v: 1,
    updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : "",
    lessons: obj(r.lessons, base.lessons),
    quiz: obj(r.quiz, base.quiz),
    checkpoints: obj(r.checkpoints, base.checkpoints),
    explain: obj(r.explain, base.explain),
    scenarios: obj(r.scenarios, base.scenarios),
    replays: obj(r.replays, base.replays),
    paper: Array.isArray(r.paper) ? r.paper : [],
    settings: { ...DEFAULT_SETTINGS, ...obj(r.settings, {}) },
  };
}

/** Whole-document last-write-wins. */
export function newerState(a: LearnState, b: LearnState): LearnState {
  return (b.updatedAt || "") > (a.updatedAt || "") ? b : a;
}

// ---- Dates ----------------------------------------------------------------------

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// ---- Quiz + spaced review ---------------------------------------------------------

/**
 * Record one answer. A miss resets the question to box 0 (due tomorrow); a
 * correct answer on a question that was once missed moves it up a box until
 * it has survived the 1 / 3 / 7 day reviews. A question never missed is
 * retired straight away — there is nothing to review.
 */
export function recordAnswer(prev: QuizRecord | undefined, ok: boolean, now: string): QuizRecord {
  const today = now.slice(0, 10);
  const tries = (prev?.tries ?? 0) + 1;
  if (!ok) return { ok: false, tries, at: now, box: 0, due: addDays(today, REVIEW_DAYS[0]) };
  if (!prev || (prev.ok && prev.due === "")) return { ok: true, tries, at: now, box: 0, due: "" };
  const box = prev.ok ? prev.box + 1 : 1;
  const gap = REVIEW_DAYS[box];
  const due = gap !== undefined ? addDays(today, gap) : "";
  return { ok: true, tries, at: now, box, due };
}

export function dueReviewIds(state: LearnState, today: string): string[] {
  return Object.entries(state.quiz)
    .filter(([, r]) => r.due !== "" && r.due <= today.slice(0, 10))
    .sort((a, b) => (a[1].due < b[1].due ? -1 : 1))
    .map(([id]) => id);
}

// ---- Checkpoints ------------------------------------------------------------------

export function gradeCheckpoint(questions: Question[], answers: Record<string, number>,
                                now: string): CheckpointAttempt {
  const missed = questions.filter((q) => answers[q.id] !== q.answer);
  const criticalMissed = missed.filter((q) => q.critical).map((q) => q.id);
  const score = questions.length - missed.length;
  const pct = questions.length ? Math.round((score / questions.length) * 100) : 0;
  return {
    at: now, score, total: questions.length, pct, criticalMissed,
    missed: missed.map((q) => q.id),
    passed: pct >= PASS_PCT && criticalMissed.length === 0,
  };
}

export type Verdict = "pass" | "revisit" | "redo" | "critical";

export function attemptVerdict(a: CheckpointAttempt): Verdict {
  if (a.passed) return "pass";
  if (a.criticalMissed.length > 0 && a.pct >= PASS_PCT) return "critical";
  return a.pct >= REVISIT_PCT ? "revisit" : "redo";
}

export function checkpointPassed(state: LearnState, partId: number): boolean {
  return (state.checkpoints[String(partId)] ?? []).some((a) => a.passed);
}

export function bestAttempt(state: LearnState, partId: number): CheckpointAttempt | null {
  const list = state.checkpoints[String(partId)] ?? [];
  return list.reduce<CheckpointAttempt | null>((b, a) => (!b || a.pct > b.pct ? a : b), null);
}

/** Lesson ids ("3.2") behind a list of question ids ("3.2-q1"); `refs` maps other ids to a lesson. */
export function lessonsToRevisit(missedIds: string[], refs: Record<string, string | undefined> = {}): string[] {
  const out = new Set<string>();
  for (const id of missedIds) {
    const m = /^(\d+\.\d+)-/.exec(id);
    const lesson = m?.[1] ?? refs[id];
    if (lesson) out.add(lesson);
  }
  return [...out].sort((a, b) => parseFloat(a) - parseFloat(b));
}

// ---- Scenarios --------------------------------------------------------------------

export interface ScenarioMark {
  credit: number;
  critical: boolean;
  headline: string;
}

/**
 * Mark a long / short / stay-out decision against the checklist grade — never
 * against what the price did next.
 *   A: taking it in the right direction is correct; staying out is half credit
 *   B: taking it (smaller size) and staying out are both acceptable
 *   C: staying out is the only correct answer; trading inside the CPR or
 *      chasing an extended move is a critical mistake
 */
export function markScenario(s: Pick<Scenario, "grade" | "dir" | "kind">,
                             answer: ScenarioAnswer): ScenarioMark {
  const want: ScenarioAnswer = s.dir > 0 ? "long" : "short";
  if (s.grade === "C") {
    if (answer === "out") return { credit: 1, critical: false, headline: "Correct — this one fails the checklist." };
    const critical = s.kind === "inside_cpr" || s.kind === "extended";
    return { credit: 0, critical,
             headline: critical ? "Critical mistake — this is a no-trade situation."
                                : "This setup fails the checklist — the right call was to stay out." };
  }
  if (answer === want) {
    return { credit: 1, critical: false,
             headline: s.grade === "A" ? "Correct — an A-grade setup in this direction."
                                       : "Acceptable — a B-grade setup, smaller size." };
  }
  if (answer === "out") {
    return s.grade === "A"
      ? { credit: 0.5, critical: false, headline: "Safe, but this was an A-grade setup you could have taken." }
      : { credit: 1, critical: false, headline: "Acceptable — skipping a B-grade setup is a fine choice." };
  }
  return { credit: 0, critical: true, headline: "Wrong direction — this trades against the setup." };
}

// ---- Paper journal ------------------------------------------------------------------

export interface JournalStats {
  closed: number;
  open: number;
  wins: number;
  winRate: number;
  avgWinR: number;
  avgLossR: number;
  /** Average net result per trade, in R. */
  expectancyR: number;
  totalNetR: number;
  totalNet: number;
  totalCost: number;
  /** Longest run of losing trades. */
  worstStreak: number;
  /** Process score: share of closed trades with no rule-break tag. */
  cleanPct: number;
  /** Share of closed trades recorded as grade A or B. */
  gradedPct: number;
  bySetup: { setup: string; trades: number; winRate: number; netR: number }[];
  mistakes: { tag: string; count: number }[];
}

export function tradeNumbers(t: PaperTrade, rates: CostRates = DEFAULT_RATES) {
  if (t.exit === null) return null;
  return tradeResult(t.direction, t.entry, t.exit, t.stop, t.qty, rates);
}

export function journalStats(trades: PaperTrade[], rates: CostRates = DEFAULT_RATES): JournalStats {
  const closed = trades.filter((t) => t.exit !== null)
    .sort((a, b) => (a.date + a.entryTime + a.createdAt < b.date + b.entryTime + b.createdAt ? -1 : 1));
  const rows = closed.map((t) => ({ t, n: tradeResult(t.direction, t.entry, t.exit as number, t.stop, t.qty, rates) }));
  const wins = rows.filter((r) => r.n.rNet > 0);
  const losses = rows.filter((r) => r.n.rNet <= 0);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
  const round = (x: number) => Math.round(x * 100) / 100;
  let streak = 0, worst = 0;
  for (const r of rows) {
    streak = r.n.rNet <= 0 ? streak + 1 : 0;
    worst = Math.max(worst, streak);
  }
  const setups = new Map<string, { trades: number; wins: number; netR: number }>();
  const tags = new Map<string, number>();
  for (const r of rows) {
    const key = r.t.setup || "Unlabelled";
    const s = setups.get(key) ?? { trades: 0, wins: 0, netR: 0 };
    s.trades += 1; s.wins += r.n.rNet > 0 ? 1 : 0; s.netR += r.n.rNet;
    setups.set(key, s);
  }
  for (const t of trades) for (const m of t.mistakes) tags.set(m, (tags.get(m) ?? 0) + 1);
  return {
    closed: rows.length, open: trades.length - rows.length, wins: wins.length,
    winRate: rows.length ? round((wins.length / rows.length) * 100) : 0,
    avgWinR: round(avg(wins.map((r) => r.n.rNet))),
    avgLossR: round(Math.abs(avg(losses.map((r) => r.n.rNet)))),
    expectancyR: round(avg(rows.map((r) => r.n.rNet))),
    totalNetR: round(rows.reduce((s, r) => s + r.n.rNet, 0)),
    totalNet: round(rows.reduce((s, r) => s + r.n.netPnl, 0)),
    totalCost: round(rows.reduce((s, r) => s + r.n.cost, 0)),
    worstStreak: worst,
    cleanPct: rows.length ? round((rows.filter((r) => r.t.mistakes.length === 0).length / rows.length) * 100) : 0,
    gradedPct: rows.length ? round((rows.filter((r) => r.t.grade === "A" || r.t.grade === "B").length / rows.length) * 100) : 0,
    bySetup: [...setups.entries()].map(([setup, s]) => ({
      setup, trades: s.trades, winRate: round((s.wins / s.trades) * 100), netR: round(s.netR),
    })).sort((a, b) => b.trades - a.trades),
    mistakes: [...tags.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count),
  };
}

export const MISTAKE_TAGS = [
  "No stop planned", "Moved the stop", "Entered without confirmation", "Chased the move",
  "Traded inside CPR", "Against the daily CPR", "Against the higher timeframe",
  "Traded the first 15 minutes", "Late entry after 14:30", "Reward under 1.5× risk",
  "Oversized", "Revenge trade", "Broke the daily limit", "Exited early out of fear",
];
