// -----------------------------------------------------------------------------
// Intraday tools — where things sit on the level map.
//
// The map is a price ladder drawn to scale: every level at its real height, so
// the gap between two lines on the screen is the gap between them in price.
// This file only does the arithmetic (which prices are in view, how high each
// one sits, where its label goes so that labels do not overlap). The drawing
// is in components/intraday/LevelMap.tsx.
// -----------------------------------------------------------------------------
import type { Levels } from "../learnCpr";
import type { LevelGroup, NamedLevel } from "./engine";

export type Zoom = "near" | "wide" | "all";

export const ZOOMS: { id: Zoom; label: string }[] = [
  { id: "near", label: "S1 to R1" },
  { id: "wide", label: "S2 to R2" },
  { id: "all", label: "All levels" },
];

export interface Range { lo: number; hi: number }

/** The prices in view. `must` are prices that have to be visible whatever the zoom (a stop, a target, the open). */
export function mapRange(lv: Levels, levels: NamedLevel[], zoom: Zoom, must: number[] = []): Range {
  let lo: number, hi: number;
  if (zoom === "near") { lo = lv.s1; hi = lv.r1; }
  else if (zoom === "wide") { lo = lv.s2; hi = lv.r2; }
  else {
    const all = levels.map((l) => l.price);
    lo = Math.min(lv.s1, ...all); hi = Math.max(lv.r1, ...all);
  }
  for (const m of must) {
    if (Number.isFinite(m) && m > 0) { lo = Math.min(lo, m); hi = Math.max(hi, m); }
  }
  const pad = (hi - lo) * 0.06 || hi * 0.001;
  return { lo: lo - pad, hi: hi + pad };
}

/** Pixels from the top for a price. */
export const yOf = (price: number, range: Range, height: number): number =>
  ((range.hi - price) / (range.hi - range.lo)) * height;

/** The price at a height: the inverse of yOf. */
export const priceAt = (y: number, range: Range, height: number): number =>
  range.hi - (y / height) * (range.hi - range.lo);

/**
 * Move label positions apart so that no two are closer than `gap`, keeping
 * their order and staying inside [min, max] when there is room.
 */
export function spread(ys: number[], gap: number, min: number, max: number): number[] {
  const out = ys.slice();
  for (let i = 0; i < out.length; i += 1) {
    const floor = i === 0 ? min : out[i - 1]! + gap;
    if (out[i]! < floor) out[i] = floor;
  }
  const last = out.length - 1;
  if (last >= 0 && out[last]! > max) {
    out[last] = max;
    for (let i = last - 1; i >= 0; i -= 1) {
      if (out[i]! > out[i + 1]! - gap) out[i] = out[i + 1]! - gap;
    }
  }
  return out;
}

export interface Placed {
  key: string;
  ids: string[];
  /** Names of every level at this price, joined. */
  label: string;
  price: number;
  groups: LevelGroup[];
  major: boolean;
  /** Where the line is. */
  y: number;
  /** Where its label is, after labels were moved apart. */
  labelY: number;
}

export interface Placement { shown: Placed[]; above: NamedLevel[]; below: NamedLevel[] }

/** Levels in view, highest first, with levels at the same price merged into one label. */
export function placeLevels(levels: NamedLevel[], range: Range, height: number, gap = 15): Placement {
  const sorted = [...levels].sort((a, b) => b.price - a.price);
  const above = sorted.filter((l) => l.price > range.hi);
  const below = sorted.filter((l) => l.price < range.lo);
  const merged: Placed[] = [];
  for (const l of sorted) {
    if (l.price > range.hi || l.price < range.lo) continue;
    const prev = merged[merged.length - 1];
    if (prev && Math.abs(prev.price - l.price) < 0.005) {
      prev.ids.push(l.id);
      prev.label = `${prev.label} · ${l.label}`;
      if (!prev.groups.includes(l.group)) prev.groups.push(l.group);
      prev.major = prev.major || l.major;
      continue;
    }
    const y = yOf(l.price, range, height);
    merged.push({ key: l.id, ids: [l.id], label: l.label, price: l.price, groups: [l.group], major: l.major, y, labelY: y });
  }
  const ys = spread(merged.map((m) => m.y), gap, gap / 2, height - gap / 2);
  merged.forEach((m, i) => { m.labelY = ys[i]!; });
  return { shown: merged, above, below };
}
