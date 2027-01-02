// -----------------------------------------------------------------------------
// Intraday tools — what daily candles tell you before the open.
//
// Pure functions over a list of daily bars, oldest first. The definitions are
// the course's own (plutus/learn/build.py, extra2.py, extra4.py):
//   * previous week  = the last Monday-to-Sunday week before the session's week
//   * previous month = the last calendar month before the session's month
//   * ADR            = average high-minus-low of the last 10 sessions
//   * ATR            = Wilder's average true range, length 14, as TradingView draws it
//   * NR4 / NR7      = yesterday's range is the smallest of the last 4 / 7
//   * inside day     = yesterday's high and low are within the day before's
// -----------------------------------------------------------------------------

export interface Bar {
  /** ISO date, YYYY-MM-DD. */
  d: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v?: number;
  /** The exchange's previous close for this session, when the source gives one. */
  pc?: number;
  src?: "nse" | "yahoo" | "manual";
}

export const ADR_DAYS = 10;
export const ATR_DAYS = 14;

const pad = (n: number) => String(n).padStart(2, "0");

function parse(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
}

function fmt(dt: Date): string {
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

export function addDays(iso: string, days: number): string {
  const dt = parse(iso);
  dt.setUTCDate(dt.getUTCDate() + days);
  return fmt(dt);
}

/** 1 = Monday … 7 = Sunday. */
export function weekday(iso: string): number {
  return parse(iso).getUTCDay() || 7;
}

/** The Monday of the date's week. */
export function weekKey(iso: string): string {
  return addDays(iso, 1 - weekday(iso));
}

export function monthKey(iso: string): string {
  return iso.slice(0, 7);
}

/** The next Monday-to-Friday date after `iso`. Exchange holidays are not known here. */
export function nextWeekday(iso: string): string {
  let d = addDays(iso, 1);
  while (weekday(d) > 5) d = addDays(d, 1);
  return d;
}

export function isIsoDate(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && fmt(parse(s)) === s;
}

/** Bars strictly before the session, oldest first, one per date (later entries win). */
export function before(bars: Bar[], session: string): Bar[] {
  const by = new Map<string, Bar>();
  for (const b of bars) if (b.d < session) by.set(b.d, b);
  return [...by.values()].sort((a, b) => (a.d < b.d ? -1 : 1));
}

export interface PeriodHLC {
  h: number;
  l: number;
  c: number;
  /** First and last session found in the period. */
  from: string;
  to: string;
  sessions: number;
  /** True when the data starts before the period, so its first days cannot be missing. */
  complete: boolean;
  /** Monday-to-Friday dates inside the period with no bar: holidays or missing data. */
  missing: string[];
}

function weekdaysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (weekday(d) <= 5) out.push(d);
  return out;
}

function lastOfMonth(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return fmt(new Date(Date.UTC(y ?? 1970, m ?? 1, 0)));
}

/** High, low and close of the last whole week or month before the session's own. */
export function previousPeriod(bars: Bar[], session: string, kind: "week" | "month"): PeriodHLC | null {
  const keyOf = kind === "week" ? weekKey : monthKey;
  const cur = keyOf(session);
  const hist = before(bars, session).filter((b) => keyOf(b.d) < cur);
  const last = hist[hist.length - 1];
  if (!last) return null;
  const key = keyOf(last.d);
  const inPeriod = hist.filter((b) => keyOf(b.d) === key);
  const first = inPeriod[0];
  if (!first) return null;
  const start = kind === "week" ? key : `${key}-01`;
  const end = kind === "week" ? addDays(key, 6) : lastOfMonth(key);
  const have = new Set(inPeriod.map((b) => b.d));
  const earliest = hist[0];
  return {
    h: Math.max(...inPeriod.map((b) => b.h)),
    l: Math.min(...inPeriod.map((b) => b.l)),
    c: last.c,
    from: first.d,
    to: last.d,
    sessions: inPeriod.length,
    complete: !!earliest && earliest.d < start,
    missing: weekdaysBetween(start, end).filter((d) => !have.has(d)),
  };
}

/** Average high-minus-low of the last `n` sessions before the session; null with fewer. */
export function adr(bars: Bar[], session: string, n = ADR_DAYS): number | null {
  const hist = before(bars, session);
  if (hist.length < n) return null;
  const last = hist.slice(-n);
  return last.reduce((s, b) => s + (b.h - b.l), 0) / n;
}

/** Wilder's ATR as of the last session before `session`; null with fewer than `n` bars. */
export function atr(bars: Bar[], session: string, n = ATR_DAYS): number | null {
  const hist = before(bars, session);
  if (hist.length < n) return null;
  const tr = hist.map((b, k) => {
    const prev = k > 0 ? hist[k - 1]!.c : b.pc;
    return prev == null ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - prev), Math.abs(b.l - prev));
  });
  let a = tr.slice(0, n).reduce((s, x) => s + x, 0) / n;
  for (let k = n; k < tr.length; k += 1) a = (a * (n - 1) + tr[k]!) / n;
  return a;
}

export interface RangeFlags {
  nr4: boolean | null;
  nr7: boolean | null;
  inside: boolean | null;
  /** Average range of the last 5 sessions over the last 20; null with fewer than 20. */
  ratio520: number | null;
  hi20: number | null;
  lo20: number | null;
}

export function rangeFlags(bars: Bar[], session: string): RangeFlags {
  const hist = before(bars, session);
  const rng = hist.map((b) => b.h - b.l);
  const n = hist.length;
  const y = rng[n - 1];
  const smallest = (k: number) => (n >= k && y != null ? y <= Math.min(...rng.slice(n - k)) : null);
  const a = hist[n - 1], b = hist[n - 2];
  const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
  const last20 = hist.slice(-20);
  return {
    nr4: smallest(4),
    nr7: smallest(7),
    inside: a && b ? a.h <= b.h && a.l >= b.l : null,
    ratio520: n >= 20 ? mean(rng.slice(n - 5)) / mean(rng.slice(n - 20)) : null,
    hi20: n >= 20 ? Math.max(...last20.map((x) => x.h)) : null,
    lo20: n >= 20 ? Math.min(...last20.map((x) => x.l)) : null,
  };
}

/**
 * A price jump the exchange itself does not recognise: the bar's own previous
 * close (as NSE reports it) differs from the close of the bar before. That is
 * a split, bonus or other corporate action, and bars before it cannot be mixed
 * with bars after it. Returns the date of the latest such break, or null.
 */
export function corporateActionBreak(bars: Bar[], tolerancePct = 0.5): string | null {
  const hist = [...bars].sort((a, b) => (a.d < b.d ? -1 : 1));
  let at: string | null = null;
  for (let k = 1; k < hist.length; k += 1) {
    const cur = hist[k]!, prev = hist[k - 1]!;
    if (cur.pc == null || !(prev.c > 0)) continue;
    if ((Math.abs(cur.pc - prev.c) / prev.c) * 100 > tolerancePct) at = cur.d;
  }
  return at;
}

export interface Mismatch { d: string; field: "h" | "l" | "c"; nse: number; other: number; pct: number }

/**
 * Compare another source with NSE's own bars on the dates both have. Highs and
 * lows should agree to the paisa; the close may differ slightly because NSE's
 * close is an average of the last half hour.
 */
export function crossCheck(nse: Bar[], other: Bar[], tolPct = { hl: 0.15, c: 0.5 }): Mismatch[] {
  const by = new Map(nse.map((b) => [b.d, b]));
  const out: Mismatch[] = [];
  for (const o of other) {
    const n = by.get(o.d);
    if (!n) continue;
    for (const field of ["h", "l", "c"] as const) {
      const pct = (Math.abs(o[field] - n[field]) / n[field]) * 100;
      if (pct > (field === "c" ? tolPct.c : tolPct.hl)) {
        out.push({ d: o.d, field, nse: n[field], other: o[field], pct: Math.round(pct * 100) / 100 });
      }
    }
  }
  return out;
}

/** Merge sources into one series: on a shared date the NSE bar wins. */
export function mergeBars(...sources: Bar[][]): Bar[] {
  const rank = { nse: 3, manual: 2, yahoo: 1 } as const;
  const by = new Map<string, Bar>();
  for (const src of sources) {
    for (const b of src) {
      const have = by.get(b.d);
      if (!have || rank[b.src ?? "yahoo"] >= rank[have.src ?? "yahoo"]) by.set(b.d, b);
    }
  }
  return [...by.values()].sort((a, b) => (a.d < b.d ? -1 : 1));
}
