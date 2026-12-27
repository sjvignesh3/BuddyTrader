// -----------------------------------------------------------------------------
// Learn portal — the progress document's home.
//
// The document lives in this browser's localStorage, so the course works with
// no sign-in and no backend. Export / import (a JSON file) is the backup. A
// subscriber can mirror it elsewhere — see setRemoteSaver — without the pages
// knowing.
// -----------------------------------------------------------------------------
import { useSyncExternalStore } from "react";
import { emptyState, normaliseState, type LearnState } from "./learnProgress";

const KEY = "plutus.learn.v1";

function read(): LearnState {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? normaliseState(JSON.parse(raw)) : emptyState();
  } catch {
    return emptyState();
  }
}

let state: LearnState = typeof localStorage === "undefined" ? emptyState() : read();
const listeners = new Set<() => void>();
let remoteSaver: ((s: LearnState) => void) | null = null;

function emit() {
  for (const fn of listeners) fn();
}

export function getLearnState(): LearnState {
  return state;
}

/** Apply a change; stamps updatedAt and persists. */
export function updateLearn(fn: (draft: LearnState) => LearnState): void {
  const next = fn(state);
  state = { ...next, updatedAt: new Date().toISOString() };
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* storage full or blocked — progress stays for this tab only */
  }
  remoteSaver?.(state);
  emit();
}

/** Replace the whole document (import, or a newer copy from the server). */
export function replaceLearn(next: LearnState, opts: { keepStamp?: boolean } = {}): void {
  state = opts.keepStamp ? next : { ...next, updatedAt: new Date().toISOString() };
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* see updateLearn */
  }
  if (!opts.keepStamp) remoteSaver?.(state);
  emit();
}

export function setRemoteSaver(fn: ((s: LearnState) => void) | null): void {
  remoteSaver = fn;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useLearn(): LearnState {
  return useSyncExternalStore(subscribe, getLearnState, getLearnState);
}

export const nowIso = () => new Date().toISOString();
export const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
