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

/** A daily chart as it stood the evening before `date` (plutus/learn/extra3.py). */
export interface DailyData {
  key: string;
  sym: string;
  /** The session this chart was the background for; the last candle is the day before it. */
  date: string;
  /** +1 last close above a rising 20-day average, −1 below a falling one, 0 neither. */
  trend: number;
  /** +1 the last two swing highs and lows are both higher, −1 both lower, 0 mixed. */
  struct: number;
  /** [date "YYYY-MM-DD", open, high, low, close, volume] */
  c: RawCandle[];
  sma: (number | null)[];
  /** ATR(14) on each shown day, Wilder's smoothing (Lesson 15.5 examples only). */
  atr?: (number | null)[];
  hi20: number;
  lo20: number;
  /** The two most recent confirmed swing highs and swing lows. */
  marks: { i: number; text: string; pos: "above" | "below" }[];
  lines: { price: number; label: string; tone?: "note" | "stop" | "entry" | "target" }[];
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
  /** Wording for the exit marker when the default ("Stopped out −1R") does not fit, e.g. a trade closed by hand. */
  label?: string;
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
  /** +1 an upside break, −1 a downside break (break-anatomy examples). */
  dir?: number;
  /** Named price bands [low, high] for the chart-marking exercises. */
  zones?: Record<string, [number, number]>;
  /** Extra labelled price lines drawn with the trade (mistake-clinic examples). */
  lines?: { price: number; label: string; tone?: "note" | "stop" | "entry" | "target" }[];
  /** What the course's own rules would have done on the same signal (mistake-clinic examples). */
  plan?: RuleTrade;
  /** Gross R of the same trade under each way of managing it (Lesson 7.5 examples). */
  ways?: Record<string, number>;
  /** What waiting for the 15-minute close cost, in R (Part 18). */
  cost?: number;
  /** Room at entry, in units of the stock's average daily range (Part 15 examples). */
  room?: { adr: number; used: number; proj: number; stop: number };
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
  /** Keys of the daily-chart files under /learn/daily. */
  daily?: string[];
  study: { stock_days: number; stocks: number; fixed: StudyRow[]; own: StudyRow[] };
  /** Base-rate tables, ready to draw (plutus/learn/build.py study_claims). */
  tables: Record<string, { head: string[]; rows: (string | number)[][]; n: number;
                           virgin_days?: number; first15_share?: number }>;
  backtest: {
    all: TradeBlock; by_grade: Record<string, TradeBlock>; by_kind: Record<string, TradeBlock>;
    ab_tight_stop: TradeBlock; ab_wider_stop: TradeBlock; ab_long: TradeBlock; ab_short: TradeBlock;
  };
  patterns: PatternRow[];
  /**
   * The practice pool: other F&O stocks that supply extra scenarios and replay
   * sessions only (plutus/learn/practice.py). Nothing a lesson quotes is computed from it.
   */
  practice?: {
    stocks: number; stock_days: number; first: string; last: string; dropped_days: number;
    scenarios: number; replays: number;
    backtest: { all: TradeBlock; by_grade: Record<string, TradeBlock>; by_kind: Record<string, TradeBlock> };
  };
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
  /** Draw the session in 15-minute candles (three 5-minute candles each). */
  tf?: 15;
  /** Once the whole day is shown, list what each way of managing the trade returned. */
  ways?: boolean;
}

/** What a daily chart draws on top of its candles. */
export type DailyLayer = "sma" | "swings" | "range20" | "levels" | "atr";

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

export type CalcKind = "cpr" | "cost" | "size" | "expectancy" | "room";
export type DataTable = "study_fixed" | "study_own" | "backtest_grade" | "backtest_kind"
  | "backtest_stop" | "patterns"
  | "bias" | "relation" | "reach" | "follow" | "align" | "virgin" | "gaps" | "clock" | "camarilla"
  | "checks" | "rvol" | "volclock" | "vwap" | "vwap_cross" | "rsi"
  | "fakeout" | "afterstop" | "entrytime" | "stopsize" | "gaptrades" | "setups" | "setups_dir" | "setups_grade"
  | "opening" | "failedbreak" | "manage" | "fifty"
  // Break anatomy (plutus/learn/extra.py study_breaks)
  | "brk_depth" | "brk_size" | "brk_volume" | "brk_backdrop" | "brk_next" | "brk_entry" | "brk_after"
  | "brk_fuel" | "brk_wick"
  // Market context (study_context)
  | "idx_follow" | "idx_trades" | "idx_cpr" | "idx_bias" | "rs" | "rs_trades" | "sector" | "daytype"
  | "idx_daytype" | "idx_firsthour" | "firsthour" | "firsthour_pos" | "firsthour_break" | "opentype" | "weekday" | "expiry"
  | "adr_stocks" | "adr_day" | "adr_clock" | "adr_room" | "adr_target" | "adr_stop" | "stop_noise" | "candle_clock" | "adr_after"
  | "mis_chase" | "mis_stop" | "mis_time" | "mis_cost"
  | "exec_stop" | "exec_limit" | "exec_open" | "exec_last" | "exec_exdiv" | "tax_example"
  // Higher timeframes and managed trades (plutus/learn/extra3.py)
  | "htf_trend_days" | "htf_trend_trades" | "htf_pdh" | "htf_break" | "htf_obstacle" | "htf_nearer"
  | "htf_15m" | "htf_15close" | "htf_15pos" | "htf_agree" | "manage_path" | "manage_be" | "manage_inval" | "manage_inval_detail"
  // ATR, contraction and expansion, range as confirmation (plutus/learn/extra4.py)
  | "atr_basics" | "atr_persist" | "atr_contract" | "atr_next3" | "atr_dir" | "atr_trades" | "or_width"
  | "rng_signal" | "rng_combo" | "rng_busy" | "rng_squeeze";

/** One thing to find on a chart by clicking a price. */
export interface MarkTask {
  prompt: string;
  /** The right answer: a [low, high] price band, or the name of one of the example's `zones`. */
  zone: string | [number, number];
  /** Name drawn on the band once it is revealed. */
  label: string;
  why: string;
}

export interface MarkOpts {
  caption: string;
  tasks: MarkTask[];
  /** Real example: show candles up to and including this one of the example's marks (default: the last). */
  uptoMark?: number;
  /** Labels for the example's marked candles, in order. */
  markLabels?: string[];
  layers?: Layer[];
  /** One line on what the rest of the day shows, given after "Show what happened next". */
  after?: string;
}

export type Block =
  | { t: "p"; md: string }
  | { t: "h"; text: string }
  | { t: "ul" | "ol"; items: string[] }
  | { t: "note"; kind: NoteKind; title?: string; md: string }
  | { t: "table"; head: string[]; rows: string[][] }
  | { t: "fig"; spec: FigSpec }
  | { t: "day"; ex: string; opts: DayBlockOpts }
  | { t: "multi"; ex: string; caption: string }
  | { t: "daily"; ex: string; caption: string; show?: DailyLayer[] }
  | { t: "quiz"; q: Question }
  | { t: "reveal"; title: string; md: string }
  | { t: "explain"; id: string; prompt: string; model: string }
  | { t: "calc"; kind: CalcKind }
  | { t: "data"; table: DataTable; caption: string }
  | { t: "mark"; ex?: string; fig?: FigSpec; opts: MarkOpts }
  | { t: "screen"; spec: ScreenSpec }
  | { t: "cite"; items: { label: string; url: string }[] };

/** A labelled sketch of a charting screen: numbered regions, explained underneath. */
export interface ScreenSpec {
  caption: string;
  /** What each numbered region is and what it is for. */
  parts: { n: number; name: string; what: string }[];
}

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
  /** Shown before the number for parts that sit outside the core ten ("Toolkit", "Deep dive", "Clinic"). */
  tag?: string;
  /** Where it fits, for parts read out of numeric order. */
  after?: string;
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
export const daily = (ex: string, caption: string, show?: DailyLayer[]): Block => ({ t: "daily", ex, caption, show });
export const quiz = (q: Question): Block => ({ t: "quiz", q });
export const reveal = (title: string, md: string): Block => ({ t: "reveal", title, md });
export const explain = (id: string, prompt: string, model: string): Block =>
  ({ t: "explain", id, prompt, model });
export const calc = (kind: CalcKind): Block => ({ t: "calc", kind });
export const data = (tbl: DataTable, caption: string): Block => ({ t: "data", table: tbl, caption });
/** Click-the-price exercise on a real example day. */
export const markDay = (ex: string, opts: MarkOpts): Block => ({ t: "mark", ex, opts });
/** Click-the-price exercise on a drawn figure. */
export const markFig = (spec: FigSpec, opts: MarkOpts): Block => ({ t: "mark", fig: spec, opts });
export const screen = (spec: ScreenSpec): Block => ({ t: "screen", spec });
export const partName = (part: Pick<Part, "id" | "tag">): string =>
  part.tag ? `${part.tag} · Part ${part.id}` : `Part ${part.id}`;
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
