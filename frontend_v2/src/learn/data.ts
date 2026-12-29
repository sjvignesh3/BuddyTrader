// -----------------------------------------------------------------------------
// Learn portal — loads the static real-data files under /learn (public/learn).
// One in-memory promise per file; nothing here touches the Plutus API.
// -----------------------------------------------------------------------------
import { useEffect, useState } from "react";
import type { DailyData, DayData, LearnIndex, MultiData } from "./types";

const cache = new Map<string, Promise<unknown>>();

function load<T>(path: string): Promise<T> {
  let p = cache.get(path) as Promise<T> | undefined;
  if (!p) {
    p = fetch(`${import.meta.env.BASE_URL}learn/${path}`).then((res) => {
      if (!res.ok) throw new Error(`Could not load ${path} (${res.status})`);
      return res.json() as Promise<T>;
    });
    p.catch(() => cache.delete(path));
    cache.set(path, p);
  }
  return p;
}

export const loadIndex = () => load<LearnIndex>("index.json");
export const loadDay = (id: string) => load<DayData>(`days/${id}.json`);
export const loadMulti = (key: string) => load<MultiData>(`multi/${key}.json`);
export const loadDaily = (key: string) => load<DailyData>(`daily/${key}.json`);

export interface Loaded<T> { data: T | null; error: string | null }

function useLoad<T>(key: string | null, fn: () => Promise<T>): Loaded<T> {
  const [st, setSt] = useState<Loaded<T> & { key: string | null }>({ data: null, error: null, key: null });
  useEffect(() => {
    if (key === null) return;
    let alive = true;
    fn().then(
      (data) => alive && setSt({ data, error: null, key }),
      (e: unknown) => alive && setSt({ data: null, error: e instanceof Error ? e.message : String(e), key }),
    );
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return st.key === key ? { data: st.data, error: st.error } : { data: null, error: null };
}

export const useIndex = () => useLoad("index", loadIndex);
export const useDay = (id: string | null) => useLoad(id, () => loadDay(id as string));
export const useMulti = (key: string | null) => useLoad(key ? `m:${key}` : null, () => loadMulti(key as string));
export const useDaily = (key: string | null) => useLoad(key ? `d:${key}` : null, () => loadDaily(key as string));
