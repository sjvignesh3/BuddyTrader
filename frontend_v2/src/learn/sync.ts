// -----------------------------------------------------------------------------
// Learn portal — optional mirror of the progress document to the Plutus API.
//
// The browser's localStorage stays the home of the document (lib/learnStore),
// so the course works signed out and offline. When the OWNER is signed in
// (or the API gate is off, as in local dev) the same document is mirrored to
// /api/journal/learn (migration 032) so it follows them across devices and
// lands in the personal backup. Viewers and signed-out visitors never sync.
//
// Rules, kept deliberately small:
//   * One request when the portal opens, then a debounced save after changes.
//   * The last stamp this browser saw from the server is remembered. If only
//     one side changed since then, that side wins. If BOTH changed (two
//     devices used in between, or first sign-in on a browser that already has
//     progress) the two documents are merged, so nothing is lost.
//   * Every failure leaves the local copy untouched and says so.
// -----------------------------------------------------------------------------
import { useEffect, useSyncExternalStore } from "react";
import { API_BASE, authHeaders, getAuthSnapshot, handleUnauthorized, subscribe as subscribeAuth } from "../lib/auth";
import { normaliseState, type LearnState, type PaperTrade } from "../lib/learnProgress";
import { getLearnState, replaceLearn, setRemoteSaver } from "../lib/learnStore";

const URL_PATH = "/api/journal/learn";
const MARK_KEY = "plutus.learn.sync.v1";
const SAVE_DELAY_MS = 1500;

export type SyncPhase = "local" | "loading" | "synced" | "saving" | "offline";
export interface SyncStatus { phase: SyncPhase; message: string }
export type SyncAction = "pull" | "push" | "merge" | "same";

const hasContent = (s: LearnState) => s.updatedAt !== "";

/** What to do with the local and server copies, given the last server stamp this browser saw. */
export function decideSync(local: LearnState, remote: LearnState | null, seen: string): SyncAction {
  if (!remote) return hasContent(local) ? "push" : "same";
  if (!hasContent(local)) return "pull";
  if (local.updatedAt === remote.updatedAt) return "same";
  const localChanged = local.updatedAt !== seen;
  const remoteChanged = remote.updatedAt !== seen;
  if (localChanged && remoteChanged) return "merge";
  return remoteChanged ? "pull" : "push";
}

const later = <T extends { at: string }>(a: T | undefined, b: T | undefined): T | undefined =>
  !a ? b : !b ? a : b.at > a.at ? b : a;

function mergeByAt<T extends { at: string }>(a: Record<string, T>, b: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = later(out[k], v) ?? v;
  return out;
}

/** Union of two progress documents. Nothing is dropped; for the same item the later record wins. */
export function mergeStates(a: LearnState, b: LearnState): LearnState {
  const newer = b.updatedAt > a.updatedAt ? b : a;
  const lessons: Record<string, string> = { ...a.lessons };
  for (const [id, at] of Object.entries(b.lessons)) {
    const mine = lessons[id];
    lessons[id] = mine && mine <= at ? mine : at;          // first completion
  }
  const checkpoints: LearnState["checkpoints"] = {};
  for (const part of new Set([...Object.keys(a.checkpoints), ...Object.keys(b.checkpoints)])) {
    const seen = new Set<string>();
    checkpoints[part] = [...(a.checkpoints[part] ?? []), ...(b.checkpoints[part] ?? [])]
      .filter((x) => (seen.has(x.at) ? false : (seen.add(x.at), true)))
      .sort((x, y) => (x.at < y.at ? -1 : 1));
  }
  const paper = new Map<string, PaperTrade>();
  for (const t of [...a.paper, ...b.paper]) {
    const have = paper.get(t.id);
    // The same trade on both sides: keep the copy that has been closed.
    if (!have || (have.exit === null && t.exit !== null)) paper.set(t.id, t);
  }
  return {
    v: 1,
    updatedAt: newer.updatedAt,
    lessons,
    quiz: mergeByAt(a.quiz, b.quiz),
    checkpoints,
    explain: mergeByAt(a.explain, b.explain),
    scenarios: mergeByAt(a.scenarios, b.scenarios),
    replays: mergeByAt(a.replays, b.replays),
    paper: [...paper.values()].sort((x, y) => (x.createdAt < y.createdAt ? -1 : 1)),
    settings: { ...newer.settings },
  };
}

// ---- status store ---------------------------------------------------------------

const MESSAGES: Record<SyncPhase, string> = {
  local: "Download a backup now and then, or to move your progress to another device. "
    + "When you are signed in to Plutus as the owner, a copy is also kept on the Plutus server.",
  loading: "Checking the copy on the Plutus server…",
  synced: "You are signed in, so a copy is also kept on the Plutus server and follows you to other devices.",
  saving: "Saving to the Plutus server…",
  offline: "The copy on the Plutus server could not be reached just now. Nothing is lost: your progress is "
    + "saved in this browser and will be sent again after your next change.",
};

let status: SyncStatus = { phase: "local", message: MESSAGES.local };
const listeners = new Set<() => void>();

function setPhase(phase: SyncPhase): void {
  if (status.phase === phase) return;
  status = { phase, message: MESSAGES[phase] };
  for (const fn of listeners) fn();
}

// ---- engine -----------------------------------------------------------------------

let active = false;      // an owner session is present
let ready = false;       // the opening comparison with the server has finished
let timer: ReturnType<typeof setTimeout> | null = null;
// Set after a merge: the merged copy already contains the server's, so it must
// be accepted even if this device's clock is behind the one that saved last.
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

const remoteDoc = (json: Record<string, unknown>): LearnState | null =>
  json.doc && typeof json.doc === "object" ? normaliseState(json.doc) : null;

async function push(): Promise<void> {
  if (!active || !ready) return;
  const doc = getLearnState();
  if (!hasContent(doc)) return;
  setPhase("saving");
  try {
    const force = forceNext;
    forceNext = false;
    const { code, json } = await call("PUT", force ? { doc, force: true } : { doc });
    if (!active) return;
    if (code === 200) {
      writeMark(doc.updatedAt);
      // A change made while the request was in flight is already queued by the saver.
      setPhase("synced");
    } else if (code === 409) {
      // Another device saved in between: fold its copy in and send the result.
      const remote = remoteDoc(json);
      if (remote) {
        writeMark(remote.updatedAt);
        forceNext = true;
        replaceLearn(mergeStates(getLearnState(), remote));
      } else setPhase("offline");
    } else if (code === 401) {
      handleUnauthorized();
    } else setPhase("offline");
  } catch {
    if (active) setPhase("offline");
  }
}

function queueSave(): void {
  if (!active || !ready) return;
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
    const local = getLearnState();
    const action = decideSync(local, remote, readMark());
    ready = true;
    if (action === "pull" && remote) {
      replaceLearn(remote, { keepStamp: true });
      writeMark(remote.updatedAt);
      setPhase("synced");
    } else if (action === "merge" && remote) {
      writeMark(remote.updatedAt);
      forceNext = true;
      replaceLearn(mergeStates(local, remote));       // stamps now and queues a save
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
  // Leaving the tab with a save still queued: send it now rather than lose the debounce.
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

/** Starts the mirror (once) and reports where the progress is being kept. */
export function useLearnSync(): SyncStatus {
  useEffect(start, []);
  return useSyncExternalStore(subscribe, () => status, () => status);
}
