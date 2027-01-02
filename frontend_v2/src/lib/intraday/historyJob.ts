// -----------------------------------------------------------------------------
// Intraday tools — the "Get history" job.
//
// Lives outside any screen so it keeps running while you open a stock, and so
// its result (which stocks came back, which did not, and why) stays on screen
// until the next run. A failed stock or a failed call never blocks the board.
// -----------------------------------------------------------------------------
import { useSyncExternalStore } from "react";
import { chunks, fetchHistoryChunk } from "./historyApi";
import { setFetched } from "./store";

export interface HistoryJob {
  running: boolean;
  total: number;
  done: number;
  ok: string[];
  failed: Record<string, string>;
  /** The call itself failed (server down, signed out): why, in plain words. */
  error: string | null;
  finishedAt: string | null;
}

const idle: HistoryJob = { running: false, total: 0, done: 0, ok: [], failed: {}, error: null, finishedAt: null };
let job: HistoryJob = idle;
const listeners = new Set<() => void>();
const set = (next: HistoryJob) => { job = next; for (const fn of listeners) fn(); };

export const getHistoryJob = (): HistoryJob => job;

export function useHistoryJob(): HistoryJob {
  return useSyncExternalStore((fn) => { listeners.add(fn); return () => listeners.delete(fn); }, getHistoryJob, getHistoryJob);
}

export async function runHistoryJob(symbols: string[], fetcher = fetchHistoryChunk): Promise<HistoryJob> {
  if (job.running || symbols.length === 0) return job;
  set({ ...idle, running: true, total: symbols.length });
  let callFailures = 0;
  for (const group of chunks(symbols)) {
    try {
      const res = await fetcher(group);
      const failed = { ...job.failed };
      const ok = [...job.ok];
      for (const sym of group) {
        const bars = res.bars[sym];
        if (bars?.length) { setFetched(sym, bars); ok.push(sym); }
        else failed[sym] = res.errors[sym] ?? "Nothing came back for this stock.";
      }
      set({ ...job, ok, failed, done: job.done + group.length });
    } catch (e) {
      callFailures += 1;
      const msg = e instanceof Error ? e.message : "The request failed.";
      const failed = { ...job.failed };
      for (const sym of group) failed[sym] = msg;
      set({ ...job, failed, done: job.done + group.length, error: msg });
      // Two calls in a row that never reached the server: stop asking.
      if (callFailures >= 2 && job.ok.length === 0) {
        const rest = { ...job.failed };
        for (const sym of symbols) if (!job.ok.includes(sym) && !rest[sym]) rest[sym] = msg;
        set({ ...job, failed: rest, done: symbols.length });
        break;
      }
    }
  }
  set({ ...job, running: false, finishedAt: new Date().toISOString() });
  return job;
}

export function clearHistoryJob(): void {
  if (!job.running) set(idle);
}
