// -----------------------------------------------------------------------------
// Intraday tools — optional mirror of the document to the Plutus API.
//
// Same rules as the Learn mirror (src/learn/sync.ts). The browser's copy is
// the one the tools read and write; when the OWNER is signed in, the document
// is also kept at /api/journal/intraday (migration 033) so the journal and
// the settings follow them across devices and land in the personal backup.
//
//   * One request when the section opens, then a debounced save after changes.
//   * If only one side changed since this browser last saw the server, that
//     side wins. If both changed, the two are merged: no trade is dropped.
//   * Every failure leaves the local copy untouched and says so in one line.
//     Nothing on any Intraday page waits for, or depends on, this mirror.
// -----------------------------------------------------------------------------
import { useEffect, useSyncExternalStore } from "react";
import { API_BASE, authHeaders, getAuthSnapshot, handleUnauthorized, subscribe as subscribeAuth } from "../auth";
import type { CashFlow, JournalTrade } from "./journal";
import {
  getIntraday, normaliseState, pruneDays, replaceIntraday, setRemoteSaver, type IntradayState,
} from "./store";

const URL_PATH = "/api/journal/intraday";
const MARK_KEY = "plutus.intraday.sync.v1";
const SAVE_DELAY_MS = 1500;

export type SyncPhase = "local" | "loading" | "synced" | "saving" | "offline";
export interface SyncStatus { phase: SyncPhase; message: string }
export type SyncAction = "pull" | "push" | "merge" | "same";

const hasContent = (s: IntradayState) => s.updatedAt !== "";

/** What to do with the local and server copies, given the last server stamp this browser saw. */
export function decideSync(local: IntradayState, remote: IntradayState | null, seen: string): SyncAction {
  if (!remote) return hasContent(local) ? "push" : "same";
  if (!hasContent(local)) return "pull";
  if (local.updatedAt === remote.updatedAt) return "same";
  const localChanged = local.updatedAt !== seen;
  const remoteChanged = remote.updatedAt !== seen;
  if (localChanged && remoteChanged) return "merge";
  return remoteChanged ? "pull" : "push";
}

/** Union of two documents. For the same trade the copy edited later wins; nothing is dropped. */
export function mergeStates(a: IntradayState, b: IntradayState): IntradayState {
  const newer = b.updatedAt > a.updatedAt ? b : a;
  const older = newer === a ? b : a;
  const trades = new Map<string, JournalTrade>();
  for (const t of [...older.journal, ...newer.journal]) {
    const have = trades.get(t.id);
    if (!have || t.updatedAt >= have.updatedAt) trades.set(t.id, t);
  }
  const cash = new Map<string, CashFlow>();
  for (const c of [...older.cash, ...newer.cash]) cash.set(c.id, c);
  const manual = { ...older.manual };
  for (const [sym, v] of Object.entries(newer.manual)) {
    const have = manual[sym];
    if (!have || v.at >= have.at) manual[sym] = v;
  }
  const day: IntradayState["day"] = {};
  for (const session of new Set([...Object.keys(older.day), ...Object.keys(newer.day)])) {
    day[session] = { ...(older.day[session] ?? {}), ...(newer.day[session] ?? {}) };
  }
  return {
    v: 1, updatedAt: newer.updatedAt, mode: newer.mode, settings: newer.settings,
    fno: newer.fno ?? older.fno,
    manual, day: pruneDays(day),
    journal: [...trades.values()].sort((x, y) => (x.date + x.createdAt < y.date + y.createdAt ? -1 : 1)),
    cash: [...cash.values()].sort((x, y) => (x.at < y.at ? -1 : 1)),
    sessionFor: { ...older.sessionFor, ...newer.sessionFor },
  };
}

// ---- status store ---------------------------------------------------------------

const MESSAGES: Record<SyncPhase, string> = {
  local: "Kept in this browser only. Sign in to Plutus as the owner to also keep a copy on the Plutus server. "
    + "Download a backup now and then.",
  loading: "Checking the copy on the Plutus server…",
  synced: "Saved in this browser, and a copy is kept on the Plutus server.",
  saving: "Saving a copy to the Plutus server…",
  offline: "Saved in this browser. The copy on the Plutus server could not be reached just now; "
    + "it will be sent again after your next change. Nothing is lost.",
};

let status: SyncStatus = { phase: "local", message: MESSAGES.local };
const listeners = new Set<() => void>();

function setPhase(phase: SyncPhase): void {
  if (status.phase === phase) return;
  status = { phase, message: MESSAGES[phase] };
  for (const fn of listeners) fn();
}

// ---- engine -----------------------------------------------------------------------

let active = false;
let ready = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let forceNext = false;

function readMark(): string {
  try { return localStorage.getItem(MARK_KEY) ?? ""; } catch { return ""; }
}
function writeMark(stamp: string): void {
  try { localStorage.setItem(MARK_KEY, stamp); } catch { /* storage blocked */ }
}

async function call(method: "GET" | "PUT", body?: unknown): Promise<{ code: number; json: Record<string, unknown> }> {
  const res = await fetch(`${API_BASE}${URL_PATH}`, {
    method,
    headers: { Accept: "application/json", "Content-Type": "application/json", ...authHeaders() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json: Record<string, unknown> = {};
  try { json = (await res.json()) as Record<string, unknown>; } catch { /* empty body */ }
  return { code: res.status, json };
}

const remoteDoc = (json: Record<string, unknown>): IntradayState | null =>
  json.doc && typeof json.doc === "object" ? normaliseState(json.doc) : null;

async function push(): Promise<void> {
  if (!active) return;
  // The opening check never finished (server was down): try it again first.
  if (!ready) { await open(); return; }
  const doc = getIntraday();
  if (!hasContent(doc)) return;
  setPhase("saving");
  try {
    const force = forceNext;
    forceNext = false;
    const { code, json } = await call("PUT", force ? { doc, force: true } : { doc });
    if (!active) return;
    if (code === 200) {
      writeMark(doc.updatedAt);
      setPhase("synced");
    } else if (code === 409) {
      const remote = remoteDoc(json);
      if (remote) {
        writeMark(remote.updatedAt);
        forceNext = true;
        replaceIntraday(mergeStates(getIntraday(), remote));
      } else setPhase("offline");
    } else if (code === 401) {
      handleUnauthorized();
    } else setPhase("offline");
  } catch {
    if (active) setPhase("offline");
  }
}

function queueSave(): void {
  if (!active) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; void push(); }, SAVE_DELAY_MS);
}

async function open(): Promise<void> {
  setPhase("loading");
  try {
    const { code, json } = await call("GET");
    if (!active) return;
    if (code === 401) { handleUnauthorized(); return; }
    if (code !== 200) { setPhase("offline"); return; }
    const remote = remoteDoc(json);
    const local = getIntraday();
    const action = decideSync(local, remote, readMark());
    ready = true;
    if (action === "pull" && remote) {
      replaceIntraday(remote, { keepStamp: true });
      writeMark(remote.updatedAt);
      setPhase("synced");
    } else if (action === "merge" && remote) {
      writeMark(remote.updatedAt);
      forceNext = true;
      replaceIntraday(mergeStates(local, remote));
    } else if (action === "push") {
      await push();
    } else {
      if (remote) writeMark(remote.updatedAt);
      setPhase("synced");
    }
  } catch {
    if (active) setPhase("offline");
  }
}

function evaluate(): void {
  const owner = getAuthSnapshot().canEdit;
  if (owner && !active) {
    active = true;
    ready = false;
    setRemoteSaver(queueSave);
    void open();
  } else if (!owner && active) {
    active = false;
    ready = false;
    if (timer) { clearTimeout(timer); timer = null; }
    setRemoteSaver(null);
    setPhase("local");
  }
}

let started = false;
function start(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  subscribeAuth(evaluate);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && timer) {
      clearTimeout(timer);
      timer = null;
      void push();
    }
  });
  evaluate();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Starts the mirror (once) and reports where the document is being kept. */
export function useIntradaySync(): SyncStatus {
  useEffect(start, []);
  return useSyncExternalStore(subscribe, () => status, () => status);
}
