// -----------------------------------------------------------------------------
// Intraday tools — getting NSE's bhavcopy without leaving the page.
//
// NSE publishes one file per trading day, "Full Bhavcopy and Security
// Deliverable data", at a fixed address in its archive. A browser is not
// allowed to read that address from another site (NSE sends no cross-origin
// header), so the button asks the Plutus API to read it and hand it back.
//
// The button is a convenience, never a dependency. Whatever happens to it,
// the page keeps two other ways that need no server: a direct link to the
// day's file (your browser downloads it from NSE itself) and the Upload
// button.
// -----------------------------------------------------------------------------
import { API_BASE, authHeaders, handleUnauthorized } from "../auth";
import { addDays, isIsoDate, weekday } from "./history";

export const BHAV_PATH = "/api/journal/intraday/bhavcopy";
/** NSE's page that lists every daily report. */
export const NSE_REPORTS_URL = "https://www.nseindia.com/all-reports";
const ARCHIVE = "https://nsearchives.nseindia.com/products/content/";
/** After this hour in India the day's own file is looked for; before it, the previous weekday's. */
export const PUBLISHED_BY_HOUR_IST = 19;
const TIMEOUT_MS = 40_000;

/** "2027-01-01" -> "sec_bhavdata_full_01012027.csv". */
export function bhavFileName(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `sec_bhavdata_full_${d}${m}${y}.csv`;
}

/** Where NSE keeps that day's file. Opening it in a browser downloads the file. */
export const bhavFileUrl = (iso: string): string => `${ARCHIVE}${bhavFileName(iso)}`;

/**
 * The day whose file you most likely want: today once the market day is over
 * and NSE has had time to publish (evening in India), otherwise the weekday
 * before. Weekends fall back to Friday. Holidays are not known here: NSE
 * simply has no file for them, and the page says so.
 */
export function lastTradingDay(now: Date = new Date()): string {
  const ist = new Date(now.getTime() + 5.5 * 3600 * 1000);
  const today = ist.toISOString().slice(0, 10);
  let d = weekday(today) <= 5 && ist.getUTCHours() >= PUBLISHED_BY_HOUR_IST ? today : addDays(today, -1);
  while (weekday(d) > 5) d = addDays(d, -1);
  return d;
}

export type BhavFailure = "missing" | "signin" | "server" | "offline" | "date";

export class BhavError extends Error {
  kind: BhavFailure;
  constructor(kind: BhavFailure, message: string) {
    super(message);
    this.name = "BhavError";
    this.kind = kind;
  }
}

export interface BhavFile { name: string; text: string }

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

/** NSE's file for one day, through the Plutus API. Throws a BhavError that says what to do next. */
export async function fetchBhavcopy(date: string, fetcher: Fetcher = (u, i) => fetch(u, i)): Promise<BhavFile> {
  if (!isIsoDate(date)) throw new BhavError("date", "Pick a day first.");
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetcher(`${API_BASE}${BHAV_PATH}?date=${date}`, {
      method: "GET", signal: ctl.signal, headers: { Accept: "application/json", ...authHeaders() },
    });
    if (res.status === 404) {
      throw new BhavError("missing", "NSE has no file for that day. It is a weekend or a market holiday, or the file is not out yet: NSE publishes it in the evening.");
    }
    if (res.status === 401) {
      handleUnauthorized();
      throw new BhavError("signin", "The Plutus server fetches the file only for someone signed in.");
    }
    if (res.status === 403) throw new BhavError("signin", "The Plutus server refused. Sign in first.");
    if (res.status === 400) throw new BhavError("date", "That day is not one NSE can have a file for.");
    if (!res.ok) throw new BhavError("server", `The Plutus server could not get the file from NSE (it answered ${res.status}).`);
    const json = (await res.json()) as { name?: unknown; text?: unknown };
    if (typeof json.text !== "string" || json.text.length < 100) throw new BhavError("server", "The Plutus server answered, but without the file.");
    return { name: typeof json.name === "string" ? json.name : bhavFileName(date), text: json.text };
  } catch (e) {
    if (e instanceof BhavError) throw e;
    if (e instanceof Error && e.name === "AbortError") throw new BhavError("offline", "The Plutus server took too long to answer.");
    throw new BhavError("offline", "The Plutus server could not be reached.");
  } finally {
    clearTimeout(timer);
  }
}
