// -----------------------------------------------------------------------------
// Intraday tools — the one call that needs the backend.
//
// "Get history" asks the Plutus API for a few months of daily candles for the
// listed stocks (it reads them from Yahoo). Nothing else in the Intraday
// section depends on it: when it fails, the tools carry on with the uploaded
// NSE files and whatever you type in.
// -----------------------------------------------------------------------------
import { API_BASE, authHeaders, handleUnauthorized } from "../auth";
import type { Bar } from "./history";

export const HISTORY_PATH = "/api/journal/intraday/history";
export const CHUNK = 8;
const TIMEOUT_MS = 90_000;

export interface HistoryResult {
  bars: Record<string, Bar[]>;
  errors: Record<string, string>;
}

type Wire = { bars?: Record<string, unknown>; errors?: Record<string, unknown> };

export function parseHistory(json: unknown): HistoryResult {
  const out: HistoryResult = { bars: {}, errors: {} };
  const w = (json && typeof json === "object" ? json : {}) as Wire;
  for (const [sym, list] of Object.entries(w.bars ?? {})) {
    if (!Array.isArray(list)) continue;
    const bars: Bar[] = [];
    for (const row of list) {
      if (!Array.isArray(row) || typeof row[0] !== "string") continue;
      const [d, o, h, l, c, v] = row as [string, number, number, number, number, number];
      if (![o, h, l, c].every((x) => typeof x === "number" && Number.isFinite(x) && x > 0) || h < l) continue;
      bars.push({ d, o, h, l, c, v: typeof v === "number" ? v : 0, src: "yahoo" });
    }
    if (bars.length) out.bars[sym] = bars.sort((a, b) => (a.d < b.d ? -1 : 1));
    else out.errors[sym] = "No usable candles came back.";
  }
  for (const [sym, msg] of Object.entries(w.errors ?? {})) out.errors[sym] = String(msg);
  return out;
}

/** One request for up to CHUNK symbols. Throws a plain-language Error when the call itself fails. */
export async function fetchHistoryChunk(symbols: string[]): Promise<HistoryResult> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${API_BASE}${HISTORY_PATH}`, {
      method: "POST", signal: ctl.signal,
      headers: { Accept: "application/json", "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify({ symbols }),
    });
    if (res.status === 401) {
      handleUnauthorized();
      throw new Error("You are signed out. Sign in as the owner to fetch history, or type the values.");
    }
    if (res.status === 403) throw new Error("Only the owner can fetch history. You can still type the values.");
    if (!res.ok) throw new Error(`The Plutus server answered ${res.status}. You can still type the values.`);
    return parseHistory(await res.json());
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") {
      throw new Error("The Plutus server took too long to answer. Try again in a minute, or type the values.");
    }
    if (e instanceof TypeError) {
      throw new Error("The Plutus server could not be reached. The rest of this page still works: type the values, or try again later.");
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export function chunks<T>(xs: T[], n = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}
