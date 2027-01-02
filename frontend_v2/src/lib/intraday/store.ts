// -----------------------------------------------------------------------------
// Intraday tools — where everything is kept.
//
// Two things live in this browser's localStorage, so every tool opens and
// works with no sign-in and no backend:
//
//   the document  (plutus.intraday.v1)       settings, the F&O list, typed
//                 values, what you noted after the open, and the journal.
//                 This is what sync.ts mirrors to the Plutus server.
//   the bars      (plutus.intraday.bars.v1)  daily prices from the bhavcopy
//                 files you uploaded and from the history button. Never synced:
//                 it can always be rebuilt from the files.
// -----------------------------------------------------------------------------
import { useSyncExternalStore } from "react";
import { DEFAULT_RATES } from "../learnCpr";
import type { BhavFile, FnoList } from "./bhavcopy";
import { DEFAULT_SETTINGS, type IntradaySettings, type ManualHistory } from "./engine";
import { FNO_DEFAULT, FNO_DEFAULT_AS_OF } from "./fnoDefault";
import type { Bar } from "./history";
import { normaliseTrade, type CashFlow, type JournalTrade, type Mode } from "./journal";
import type { Tri } from "./rules";

export const DOC_KEY = "plutus.intraday.v1";
export const BARS_KEY = "plutus.intraday.bars.v1";
/** Sessions of uploaded files kept, and days a fetched history stays fresh. */
export const KEEP_FILES = 75;
export const KEEP_DAY_NOTES = 15;

/** What you typed for one card after the open. */
export interface SignalDraft {
  time: string;
  close: string;
  low: string;
  high: string;
  vwapOk: Tri;
  emaOk: Tri;
  volOk: Tri;
}

export interface DayNote {
  open: string;
  /** Highest and lowest price of 09:15 to 09:30 (the first three 5-minute candles). */
  hi15?: string;
  lo15?: string;
  /** Older notes held the range itself. Still read when the high and low are absent. */
  range15: string;
  picked: boolean;
  signals: Record<string, SignalDraft>;
}

export interface TypedHistory extends ManualHistory { at: string }

export interface IntradayState {
  v: 1;
  updatedAt: string;
  /** Which journal is on screen and receives new trades. */
  mode: Mode;
  settings: IntradaySettings;
  /** Null means the list shipped with the app. */
  fno: { list: FnoList; asOf: string } | null;
  manual: Record<string, TypedHistory>;
  /** session date -> symbol -> notes. */
  day: Record<string, Record<string, DayNote>>;
  journal: JournalTrade[];
  cash: CashFlow[];
  /** bhavcopy date -> the trading day planned from it, when it is not simply the next weekday. */
  sessionFor: Record<string, string>;
}

export function emptyState(): IntradayState {
  return { v: 1, updatedAt: "", mode: "paper", settings: { ...DEFAULT_SETTINGS }, fno: null, manual: {}, day: {}, journal: [], cash: [],
           sessionFor: {} };
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const posNum = (x: unknown, fallback: number, min = 0) =>
  typeof x === "number" && Number.isFinite(x) && x > min ? x : fallback;

export function normaliseSettings(raw: unknown): IntradaySettings {
  const r = isObj(raw) ? raw : {};
  const d = DEFAULT_SETTINGS;
  const rates = isObj(r.rates) ? r.rates : {};
  return {
    capital: posNum(r.capital, d.capital), riskRs: posNum(r.riskRs, d.riskRs),
    leverage: posNum(r.leverage, d.leverage), narrowBelow: posNum(r.narrowBelow, d.narrowBelow),
    stopFloorPct: posNum(r.stopFloorPct, d.stopFloorPct, -1), adrFloorPct: posNum(r.adrFloorPct, d.adrFloorPct, -1),
    maxTradesPerDay: posNum(r.maxTradesPerDay, d.maxTradesPerDay), dailyLossR: posNum(r.dailyLossR, d.dailyLossR),
    weeklyLossR: posNum(r.weeklyLossR, d.weeklyLossR), monthlyLossR: posNum(r.monthlyLossR, d.monthlyLossR),
    shortlist: Math.min(15, Math.max(3, Math.round(posNum(r.shortlist, d.shortlist)))),
    rates: Object.fromEntries(Object.entries(DEFAULT_RATES).map(([k, v]) => [k, posNum(rates[k], v, -1)])) as unknown as IntradaySettings["rates"],
  };
}

/** Accept anything that was once saved; never throw. */
export function normaliseState(raw: unknown): IntradayState {
  const r = isObj(raw) ? raw : {};
  const base = emptyState();
  const fno = isObj(r.fno) && isObj(r.fno.list) && isObj((r.fno.list as Record<string, unknown>).stocks)
    ? (r.fno as IntradayState["fno"]) : null;
  return {
    v: 1,
    updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : "",
    mode: r.mode === "real" ? "real" : "paper",
    settings: normaliseSettings(r.settings),
    fno,
    manual: isObj(r.manual) ? (r.manual as IntradayState["manual"]) : base.manual,
    day: isObj(r.day) ? (r.day as IntradayState["day"]) : base.day,
    journal: Array.isArray(r.journal) ? r.journal.map(normaliseTrade).filter((t): t is JournalTrade => !!t) : [],
    cash: Array.isArray(r.cash) ? (r.cash.filter(isObj) as unknown as CashFlow[]) : [],
    sessionFor: isObj(r.sessionFor) ? (r.sessionFor as Record<string, string>) : {},
  };
}

export function fnoOf(s: IntradayState): { list: FnoList; asOf: string; bundled: boolean } {
  return s.fno ? { ...s.fno, bundled: false } : { list: FNO_DEFAULT, asOf: FNO_DEFAULT_AS_OF, bundled: true };
}

export const EMPTY_NOTE: DayNote = { open: "", range15: "", picked: false, signals: {} };
export const EMPTY_SIGNAL: SignalDraft = { time: "", close: "", low: "", high: "", vwapOk: null, emaOk: null, volOk: null };

export interface First15 { hi: number | null; lo: number | null; range: number }

const num = (s: string | undefined): number => (s != null && s.trim() !== "" && Number.isFinite(Number(s)) ? Number(s) : NaN);

/**
 * The first 15 minutes (09:15 to 09:30) from a day note: the highest price minus
 * the lowest. Null until both are typed, the high is not below the low, and the
 * two differ. An older note that held the range itself is still read.
 */
export function first15Of(note: DayNote): First15 | null {
  const hi = num(note.hi15), lo = num(note.lo15);
  if (hi > 0 && lo > 0) return hi > lo ? { hi, lo, range: Math.round((hi - lo) * 100) / 100 } : null;
  const r = num(note.range15);
  return r > 0 && !(hi > 0) && !(lo > 0) ? { hi: null, lo: null, range: r } : null;
}

export function dayNote(s: IntradayState, session: string, sym: string): DayNote {
  return s.day[session]?.[sym] ?? EMPTY_NOTE;
}

/** Keep only the most recent sessions' notes. */
export function pruneDays(day: IntradayState["day"]): IntradayState["day"] {
  const keys = Object.keys(day).sort();
  return Object.fromEntries(keys.slice(-KEEP_DAY_NOTES).map((k) => [k, day[k]!]));
}

// ---- the document store ---------------------------------------------------------

function storage(): Storage | null {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}

function readDoc(): IntradayState {
  try {
    const raw = storage()?.getItem(DOC_KEY);
    return raw ? normaliseState(JSON.parse(raw)) : emptyState();
  } catch {
    return emptyState();
  }
}

let state: IntradayState = readDoc();
const listeners = new Set<() => void>();
let remoteSaver: ((s: IntradayState) => void) | null = null;
let lastSaveFailed = false;

const emit = () => { for (const fn of listeners) fn(); };

function persist(): void {
  try {
    storage()?.setItem(DOC_KEY, JSON.stringify(state));
    lastSaveFailed = false;
  } catch {
    lastSaveFailed = true;   // storage full or blocked: the change lives in this tab only
  }
}

export const getIntraday = (): IntradayState => state;
export const saveFailed = (): boolean => lastSaveFailed;

export function updateIntraday(fn: (s: IntradayState) => IntradayState): void {
  state = { ...fn(state), updatedAt: new Date().toISOString() };
  persist();
  remoteSaver?.(state);
  emit();
}

export function replaceIntraday(next: IntradayState, opts: { keepStamp?: boolean } = {}): void {
  state = opts.keepStamp ? next : { ...next, updatedAt: new Date().toISOString() };
  persist();
  if (!opts.keepStamp) remoteSaver?.(state);
  emit();
}

export function setRemoteSaver(fn: ((s: IntradayState) => void) | null): void {
  remoteSaver = fn;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useIntraday(): IntradayState {
  return useSyncExternalStore(subscribe, getIntraday, getIntraday);
}

export function setDayNote(session: string, sym: string, fn: (n: DayNote) => DayNote): void {
  updateIntraday((s) => {
    const cur = s.day[session] ?? {};
    return { ...s, day: pruneDays({ ...s.day, [session]: { ...cur, [sym]: fn(cur[sym] ?? EMPTY_NOTE) } }) };
  });
}

// ---- the bars store ---------------------------------------------------------------

/** [open, high, low, close, NSE previous close, volume, turnover in lakh]. */
export type Packed = [number, number, number, number, number, number, number];

export interface BarsState {
  /** date -> symbol -> packed bar, from uploaded bhavcopy files. */
  files: Record<string, Record<string, Packed>>;
  /** symbol -> history from the history button. */
  fetched: Record<string, { at: string; bars: [string, number, number, number, number, number][] }>;
}

const emptyBars = (): BarsState => ({ files: {}, fetched: {} });

function readBars(): BarsState {
  try {
    const raw = storage()?.getItem(BARS_KEY);
    const r = raw ? (JSON.parse(raw) as unknown) : null;
    if (!isObj(r)) return emptyBars();
    return { files: isObj(r.files) ? (r.files as BarsState["files"]) : {},
             fetched: isObj(r.fetched) ? (r.fetched as BarsState["fetched"]) : {} };
  } catch {
    return emptyBars();
  }
}

let bars: BarsState = readBars();
const barListeners = new Set<() => void>();
let barsSaveFailed = false;

function persistBars(): void {
  try {
    storage()?.setItem(BARS_KEY, JSON.stringify(bars));
    barsSaveFailed = false;
  } catch {
    barsSaveFailed = true;
  }
  for (const fn of barListeners) fn();
}

export const getBars = (): BarsState => bars;
export const barsSaveFailedNow = (): boolean => barsSaveFailed;

export function useBars(): BarsState {
  return useSyncExternalStore((fn) => { barListeners.add(fn); return () => barListeners.delete(fn); }, getBars, getBars);
}

/** Store one bhavcopy's rows for the listed symbols. Returns how many were stored. */
export function addFile(file: BhavFile, keep: (sym: string) => boolean): number {
  const day: Record<string, Packed> = {};
  for (const r of file.rows) {
    if (r.series !== "EQ" || !keep(r.sym)) continue;
    day[r.sym] = [r.o, r.h, r.l, r.c, r.pc, r.vol, r.turnover];
  }
  const files = { ...bars.files, [file.date]: day };
  const dates = Object.keys(files).sort();
  for (const d of dates.slice(0, Math.max(0, dates.length - KEEP_FILES))) delete files[d];
  bars = { ...bars, files };
  persistBars();
  return Object.keys(day).length;
}

export function removeFile(date: string): void {
  const files = { ...bars.files };
  delete files[date];
  bars = { ...bars, files };
  persistBars();
}

export function setFetched(sym: string, list: Bar[]): void {
  bars = { ...bars, fetched: { ...bars.fetched, [sym]: {
    at: new Date().toISOString(),
    bars: list.map((b) => [b.d, b.o, b.h, b.l, b.c, b.v ?? 0]),
  } } };
  persistBars();
}

export function clearFetched(): void {
  bars = { ...bars, fetched: {} };
  persistBars();
}

export function fileDates(b: BarsState = bars): string[] {
  return Object.keys(b.files).sort();
}

/** NSE bars for one symbol, from every stored file, oldest first. */
export function nseBars(sym: string, b: BarsState = bars): Bar[] {
  const out: Bar[] = [];
  for (const d of fileDates(b)) {
    const p = b.files[d]?.[sym];
    if (p) out.push({ d, o: p[0], h: p[1], l: p[2], c: p[3], pc: p[4], v: p[5], src: "nse" });
  }
  return out;
}

export function fetchedBars(sym: string, b: BarsState = bars): { at: string; bars: Bar[] } | null {
  const f = b.fetched[sym];
  if (!f) return null;
  return { at: f.at, bars: f.bars.map(([d, o, h, l, c, v]) => ({ d, o, h, l, c, v, src: "yahoo" as const })) };
}

export const nowIso = () => new Date().toISOString();
export const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
