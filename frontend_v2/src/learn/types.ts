// -----------------------------------------------------------------------------
// Learn portal — content model and real-data shapes.
//
// Lessons are plain data (learn/content/part*.ts): a list of blocks the
// renderer in components/learn/Blocks.tsx knows how to draw. Keeping the
// course as data, not JSX, is what lets quizzes, checkpoints and the spaced
// review all read the same questions.
// -----------------------------------------------------------------------------
import type { Levels, Relation, WidthClass, Zone } from "../lib/learnCpr";

// ---- Real data (frontend_v2/public/learn, built by plutus.scripts.build_learn_data)

/** [time "HH:MM", open, high, low, close, volume] */
export type RawCandle = [string, number, number, number, number, number];

export interface DayData {
  id: string;
  sym: string;
  date: string;
  prevDate: string;
  /** Today's 5-minute candles. */
  c: RawCandle[];
  /** The previous session's 5-minute candles. */
  p: RawCandle[];
  /** Relative volume per candle (vs the same time slot on prior days). */
  rv: (number | null)[];
  vwap: number[];
  ema: number[];
  lv: Levels;
  lvPrev: Levels;
  wk: Levels;
  mo: Levels;
  prev: { close: number; high: number; low: number };
  meta: {
    width: WidthClass; relation: Relation; gapPct: number; rangePct: number;
    trendiness: number; camarilla: "R3" | "S3" | null;
  };
}

export interface MultiData {
  key: string;
  sym: string;
  days: { date: string; lv: Levels; relation: Relation; width: WidthClass; c: RawCandle[] }[];
}

export type SetupKind =
  | "tc_retest" | "cpr_break" | "r1_break" | "r1_reject" | "inside_cpr" | "extended";
export type Grade = "A" | "B" | "C";

export interface Checks {
  with_trend: boolean; daily_side: boolean; zone_ok: boolean; rr: boolean; time: boolean;
  vwap: boolean; narrow: boolean; not_wide: boolean;
  /** +1 agrees with the trade, 0 price inside that CPR, −1 opposes. */
  weekly: number; monthly: number;
  ema: boolean; volume: boolean;
}

export interface Outcome {
  exit_i: number; exit: number; how: "target" | "stop" | "time";
  r: number; cost?: number; pnl?: number; net?: number; r_net?: number; cost_r?: number;
}

export interface RuleTrade {
  i: number; kind: SetupKind; dir: number; entry: number; stop: number; target: number;
  rr: number; grade: Grade; risk_pct?: number; qty?: number; checks?: Checks; out?: Outcome;
}

export interface Scenario {
  id: string;
  day: string;
  /** Index of the decision candle in the day's candles. */
  i: number;
  time: string;
  kind: SetupKind;
  dir: number;
  grade: Grade;
  zone: Zone;
  width: WidthClass;
  relation: Relation;
  weekly: number;
  monthly: number;
  entry?: number; stop?: number; target?: number; rr?: number;
  risk?: number; risk_pct?: number; qty?: number; rvol?: number | null;
  checks?: Checks;
  out?: Outcome;
}

export interface ReplayRef {
  id: string; width: WidthClass; relation: Relation; gapPct: number;
  /** What the course rules would have done that day, if anything. */
  rule?: RuleTrade;
}

export interface ExampleRef {
  day: string;
  marks?: number[];
  level?: string;
  side?: string;
  trade?: RuleTrade;
}

export interface StudyRow {
  group: string; days: number; rel_range: number; trendiness: number;
  trend_days: number; closed_beyond_r1s1: number; touched_pivot: number;
}

export interface TradeBlock {
  trades: number; win_pct?: number; avg_r?: number; avg_r_net?: number; avg_cost_r?: number;
  target_pct?: number; stop_pct?: number; median_risk_pct?: number;
}

export interface PatternRow {
  pattern: string; at_level: boolean; count: number; worked: number; failed: number; neither: number;
}

export interface LearnIndex {
  generated: string;
  source: { provider: string; stocks: number; first: string; last: string;
            stock_days: number; risk_rs: number; min_rr: number };
  scenarios: Scenario[];
  replays: ReplayRef[];
  examples: Record<string, ExampleRef>;
  multi: string[];
  study: { stock_days: number; stocks: number; fixed: StudyRow[]; own: StudyRow[] };
  /** Base-rate tables, ready to draw (plutus/learn/build.py study_claims). */
  tables: Record<string, { head: string[]; rows: (string | number)[][]; n: number;
                           virgin_days?: number; first15_share?: number }>;
  backtest: {
    all: TradeBlock; by_grade: Record<string, TradeBlock>; by_kind: Record<string, TradeBlock>;
    ab_tight_stop: TradeBlock; ab_wider_stop: TradeBlock; ab_long: TradeBlock; ab_short: TradeBlock;
  };
  patterns: PatternRow[];
}

// ---- Content -------------------------------------------------------------------

/** How sure a statement is — every strong claim in the course carries one. */
export type NoteKind = "fact" | "practice" | "test" | "warn" | "tip" | "key" | "example";

/** A drawn (made-up) candle figure. Candles are [open, high, low, close]. */
export interface FigSpec {
  candles: [number, number, number, number][];
  /** Text under a candle, by index. */
  labels?: Record<number, string>;
  lines?: { price: number; label: string; tone?: Tone }[];
  bands?: { from: number; to: number; label?: string; tone?: Tone }[];
  marks?: { i: number; text: string; pos?: "above" | "below"; tone?: Tone }[];
  volume?: number[];
  caption?: string;
  height?: number;
}

export type Tone =
  | "cpr" | "res" | "sup" | "wk" | "mo" | "entry" | "stop" | "target" | "prev" | "note"
  | "vwap" | "ema";

export type Layer = "cpr" | "pivots" | "weekly" | "monthly" | "vwap" | "ema" | "volume" | "prevhl" | "camarilla"
  | "prevcpr";

export interface DayBlockOpts {
  caption: string;
  /** Show only the first N candles of the day. */
  upto?: number;
  layers?: Layer[];
  /** Hide the previous session (gives today's candles more room). */
  noPrev?: boolean;
  /** Labels for the example's marked candles, in order. */
  markLabels?: string[];
  /** Draw the example's rule trade (entry / stop / target / exit). */
  showTrade?: boolean;
  /** Let the reader step through the rest of the day. */
  replay?: boolean;
}

export interface Question {
  id: string;
  q: string;
  options: string[];
  /** Index of the correct option. */
  answer: number;
  why: string;
  /** Getting this wrong fails a checkpoint whatever the score. */
  critical?: boolean;
  fig?: FigSpec;
  /** Lesson to revisit when missed; set for checkpoint questions that test an earlier lesson. */
  lesson?: string;
}

export type CalcKind = "cpr" | "cost" | "size" | "expectancy";
export type DataTable = "study_fixed" | "study_own" | "backtest_grade" | "backtest_kind"
  | "backtest_stop" | "patterns"
  | "bias" | "relation" | "reach" | "follow" | "align" | "virgin" | "gaps" | "clock" | "camarilla"
  | "checks" | "rvol" | "volclock" | "vwap" | "vwap_cross" | "rsi"
  | "fakeout" | "afterstop" | "entrytime" | "stopsize" | "gaptrades" | "setups" | "setups_dir" | "setups_grade"
  | "opening" | "failedbreak" | "manage" | "fifty";

export type Block =
  | { t: "p"; md: string }
  | { t: "h"; text: string }
  | { t: "ul" | "ol"; items: string[] }
  | { t: "note"; kind: NoteKind; title?: string; md: string }
  | { t: "table"; head: string[]; rows: string[][] }
  | { t: "fig"; spec: FigSpec }
  | { t: "day"; ex: string; opts: DayBlockOpts }
  | { t: "multi"; ex: string; caption: string }
  | { t: "quiz"; q: Question }
  | { t: "reveal"; title: string; md: string }
  | { t: "explain"; id: string; prompt: string; model: string }
  | { t: "calc"; kind: CalcKind }
  | { t: "data"; table: DataTable; caption: string }
  | { t: "cite"; items: { label: string; url: string }[] };

export interface Lesson {
  id: string;            // "1.2"
  title: string;
  minutes: number;
  summary: string;
  blocks: Block[];
  /** End-of-lesson questions. */
  quiz: Question[];
  /** Things to do on TradingView / your broker's chart after this lesson. */
  homework?: string[];
}

export interface Part {
  id: number;
  title: string;
  goal: string;
  lessons: Lesson[];
  checkpoint: {
    intro: string;
    /** Questions only asked in the checkpoint. */
    questions: Question[];
    /** A marked-up chart to send for review in chat (Parts 2+). */
    chartTask?: string[];
  };
}

// ---- Authoring helpers (keep the content files short) -----------------------------

export const p = (md: string): Block => ({ t: "p", md });
export const h = (text: string): Block => ({ t: "h", text });
export const ul = (...items: string[]): Block => ({ t: "ul", items });
export const ol = (...items: string[]): Block => ({ t: "ol", items });
export const note = (kind: NoteKind, title: string, md: string): Block =>
  ({ t: "note", kind, title, md });
export const table = (head: string[], ...rows: string[][]): Block => ({ t: "table", head, rows });
export const fig = (spec: FigSpec): Block => ({ t: "fig", spec });
export const day = (ex: string, opts: DayBlockOpts): Block => ({ t: "day", ex, opts });
export const multi = (ex: string, caption: string): Block => ({ t: "multi", ex, caption });
export const quiz = (q: Question): Block => ({ t: "quiz", q });
export const reveal = (title: string, md: string): Block => ({ t: "reveal", title, md });
export const explain = (id: string, prompt: string, model: string): Block =>
  ({ t: "explain", id, prompt, model });
export const calc = (kind: CalcKind): Block => ({ t: "calc", kind });
export const data = (tbl: DataTable, caption: string): Block => ({ t: "data", table: tbl, caption });
export const cite = (...items: [string, string][]): Block =>
  ({ t: "cite", items: items.map(([label, url]) => ({ label, url })) });

/** Options whose wording depends on their position ("None of these", "Both") stay as written. */
const POSITIONAL = /^(none|all|both|neither|either|any)\b/i;

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * A multiple-choice question. Authors write the options in whatever order is
 * natural and give the index of the right one; the order shown is then fixed
 * per question id, so the right answer is not usually in the same slot.
 */
export const ask = (id: string, q: string, options: string[], answer: number, why: string,
                    extra: Partial<Pick<Question, "critical" | "fig">> & { keepOrder?: boolean } = {}): Question => {
  const { keepOrder, ...rest } = extra;
  if (keepOrder || options.some((o) => POSITIONAL.test(o))) return { id, q, options, answer, why, ...rest };
  const order = options.map((_, i) => i);
  let seed = hash(id);
  for (let i = order.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return { id, q, options: order.map((i) => options[i]!), answer: order.indexOf(answer), why, ...rest };
};
