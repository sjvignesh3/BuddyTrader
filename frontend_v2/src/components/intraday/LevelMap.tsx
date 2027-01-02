// -----------------------------------------------------------------------------
// Intraday tools — the level map.
//
// A price ladder drawn to scale. Names and prices on the left; on the right,
// six narrow lanes that share the same price axis:
//
//   D  W  M     the daily, weekly and monthly CPR as bars (bottom = BC, top = TC)
//   Yday        yesterday's candle
//   Today       the open and the first 15 minutes, once you type them
//   Trade       the selected trade: red = what is risked, green = what is aimed
//               for, the dark band = where the entry candle may close
//
// Because every lane uses one scale, "is the weekly CPR in the way of this
// target?" is answered by looking across, not by comparing numbers.
// -----------------------------------------------------------------------------
import { useMemo, useState, type CSSProperties, type MouseEvent } from "react";
import type { Levels } from "../../lib/learnCpr";
import { namedLevels, type Card, type LevelGroup, type StockContext } from "../../lib/intraday/engine";
import { ZOOMS, mapRange, placeLevels, priceAt, yOf, type Placed, type Zoom } from "../../lib/intraday/levelMap";
import type { First15 } from "../../lib/intraday/store";
import { DirTag, Panel, btnSmall, px } from "./ui";

const H = 440;
/** Room kept clear at the top for the lane headings, and a little at the bottom. */
const TOP = 20, BOTTOM = 8, INNER = H - TOP - BOTTOM;

const LANES = [
  { id: "d", head: "D", title: "Daily CPR", w: 1 },
  { id: "w", head: "W", title: "Weekly CPR", w: 1 },
  { id: "m", head: "M", title: "Monthly CPR", w: 1 },
  { id: "y", head: "Yday", title: "Yesterday's candle", w: 1.35 },
  { id: "t", head: "Today", title: "Today's open and first 15 minutes", w: 1.35 },
  { id: "x", head: "Trade", title: "The selected trade", w: 2.7 },
] as const;
type LaneId = (typeof LANES)[number]["id"];
const TOTAL = LANES.reduce((s, l) => s + l.w, 0);
const LANE: Record<LaneId, { left: number; width: number }> = (() => {
  let x = 0;
  const out = {} as Record<LaneId, { left: number; width: number }>;
  for (const l of LANES) { out[l.id] = { left: (x / TOTAL) * 100, width: (l.w / TOTAL) * 100 }; x += l.w; }
  return out;
})();

/** A box inside a lane, inset from its edges by `inset` of the lane's width. */
const inLane = (lane: LaneId, inset = 0.18): CSSProperties => {
  const l = LANE[lane];
  return { left: `${l.left + l.width * inset}%`, width: `${l.width * (1 - 2 * inset)}%` };
};

const GROUP: Record<LevelGroup, { line: string; text: string; name: string }> = {
  daily: { line: "border-slate-500/60", text: "text-brand-text", name: "Daily pivots" },
  weekly: { line: "border-amber-500 border-dashed", text: "text-amber-700", name: "Weekly" },
  monthly: { line: "border-violet-500 border-dashed", text: "text-violet-700", name: "Monthly" },
  prev: { line: "border-slate-400 border-dotted", text: "text-brand-mute", name: "Yesterday" },
  range20: { line: "border-sky-500 border-dotted", text: "text-sky-700", name: "20-day range" },
  camarilla: { line: "border-slate-300 border-dotted", text: "text-brand-mute", name: "Camarilla" },
};
const CPR_IDS = new Set(["daily.tc", "daily.p", "daily.bc"]);
const styleOf = (p: Placed) => {
  if (p.ids.some((id) => CPR_IDS.has(id))) return { line: "border-indigo-500", text: "text-indigo-700 font-semibold" };
  return GROUP[p.groups[0] ?? "daily"];
};

function Band({ lv, lane, range, cls, name }: { lv: Levels | null; lane: LaneId; range: { lo: number; hi: number }; cls: string; name: string }) {
  if (!lv) return <span className="absolute top-1/2 -translate-y-1/2 text-[10px] text-brand-mute text-center" style={inLane(lane, 0)} title={`${name} is not known yet`}>?</span>;
  const top = TOP + yOf(Math.max(lv.tc, lv.bc), range, INNER), bottom = TOP + yOf(Math.min(lv.tc, lv.bc), range, INNER);
  const title = `${name}: ${px(Math.min(lv.tc, lv.bc))} to ${px(Math.max(lv.tc, lv.bc))}`;
  if (bottom < TOP) return <span className="absolute top-4 text-[10px] text-center leading-none" style={inLane(lane, 0)} title={`${title} — above this view`}>▲</span>;
  if (top > H - BOTTOM) return <span className="absolute bottom-0.5 text-[10px] text-center leading-none" style={inLane(lane, 0)} title={`${title} — below this view`}>▼</span>;
  return <span className={`absolute rounded-[3px] ${cls}`} title={title} style={{ ...inLane(lane), top, height: Math.max(3, bottom - top) }} />;
}

export interface LiveMark { entry: number; stop: number; target: number }

export function LevelMap({ ctx, cards, active, onPick, open, first15, live }: {
  ctx: StockContext; cards: Card[]; active: string | null; onPick: (key: string | null) => void;
  open: number | null; first15: First15 | null; live?: LiveMark | null;
}) {
  const [zoom, setZoom] = useState<Zoom>("near");
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [asList, setAsList] = useState(false);
  const levels = useMemo(() => namedLevels(ctx), [ctx]);
  const card = cards.find((c) => c.key === active) ?? null;
  const w = card?.window ?? null;

  const must = [
    ...(card && w ? [card.stop, card.target, w.near, w.far] : []),
    ...(open != null ? [open] : []),
    ...(first15?.hi != null && first15.lo != null ? [first15.hi, first15.lo] : []),
    ...(live ? [live.entry, live.stop] : []),
  ];
  const range = mapRange(ctx.lv, levels, zoom, must);
  const placed = placeLevels(levels, range, INNER);
  const shown = placed.shown.map((p) => ({ ...p, y: p.y + TOP, labelY: p.labelY + TOP }));
  const { above, below } = placed;
  const y = (p: number) => TOP + yOf(p, range, INNER);
  const blocked = new Set(card ? card.inTheWay.map((l) => l.label) : []);
  const isBlocked = (p: Placed) => p.label.split(" · ").some((l) => blocked.has(l));
  const fromClose = (p: number) => `${p >= ctx.prev.c ? "+" : "−"}${Math.abs(((p - ctx.prev.c) / ctx.prev.c) * 100).toFixed(2)}%`;
  const inR = (p: number): string | null => {
    if (!card || !w || !card.atNear) return null;
    const r = ((p - w.near) * card.dir) / card.atNear.risk;
    return `${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(1)}R from the nearest entry`;
  };
  const onMove = (e: MouseEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const at = e.clientY - box.top;
    setCursor(at >= TOP && at <= H - BOTTOM ? at : null);
  };
  const hovered = shown.find((p) => p.key === hoverKey) ?? null;
  const readPrice = cursor != null ? priceAt(cursor - TOP, range, INNER) : hovered ? hovered.price : null;

  const prev = ctx.prev;
  const bodyTop = y(Math.max(prev.o > 0 ? prev.o : prev.c, prev.c)), bodyBottom = y(Math.min(prev.o > 0 ? prev.o : prev.c, prev.c));
  const up = !(prev.o > 0) || prev.c >= prev.o;
  const edge = (list: typeof above, word: string) => list.length > 0 && (
    <div className="text-[11px] text-brand-mute">
      {word} this view: {(word === "Above" ? list.slice(-3).reverse() : list.slice(0, 3)).map((l) => `${l.label} ${px(l.price)}`).join(", ")}
      {list.length > 3 ? ` and ${list.length - 3} more` : ""}.
    </div>
  );

  return (
    <Panel kicker="On the chart" title="Level map"
           right={
             <div className="flex flex-wrap items-center gap-1">
               {ZOOMS.map((z) => (
                 <button key={z.id} type="button" onClick={() => setZoom(z.id)} aria-pressed={zoom === z.id}
                         className={`${btnSmall} ${zoom === z.id ? "!bg-teal-700 !text-white !ring-teal-700" : ""}`}>{z.label}</button>
               ))}
             </div>}>
      {cards.length > 0 && (
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-brand-mute">Trade shown:</span>
          {cards.map((c) => (
            <button key={c.key} type="button" onClick={() => onPick(c.key === active ? null : c.key)} aria-pressed={c.key === active}
                    className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold ring-1 ${c.key === active ? "bg-teal-700/10 ring-2 ring-teal-700 text-teal-900" : "bg-brand-panel ring-brand-border hover:bg-brand-soft"}`}>
              <DirTag dir={c.dir} /> {c.name}
            </button>
          ))}
        </div>
      )}

      <div className="flex">
        {/* names and prices */}
        <div className="relative shrink-0 w-[9.25rem] sm:w-[12.5rem]" style={{ height: H }}>
          {shown.map((p) => {
            const st = styleOf(p), hot = p.key === hoverKey, stop = isBlocked(p);
            return (
              <div key={p.key} onMouseEnter={() => setHoverKey(p.key)} onMouseLeave={() => setHoverKey(null)}
                   title={`${p.label} ${px(p.price)} · ${fromClose(p.price)} from yesterday's close${stop ? " · between the entry and the target" : ""}`}
                   className={`absolute left-0 right-0 flex items-center justify-between gap-1 text-[11px] leading-[15px] h-[15px] cursor-default ${st.text} ${hot ? "font-bold" : ""}`}
                   style={{ top: p.labelY - 7.5 }}>
                <span className="truncate">{stop && <span className="text-rose-600" aria-label="in the way">● </span>}{p.label}</span>
                <span className="tabular-nums shrink-0">{px(p.price)}</span>
              </div>
            );
          })}
        </div>
        {/* leaders from each label to its line */}
        <svg width="16" height={H} className="shrink-0" aria-hidden>
          {shown.map((p) => <line key={p.key} x1="2" y1={p.labelY} x2="16" y2={p.y} stroke="currentColor" className="text-brand-border" strokeWidth={p.key === hoverKey ? 1.5 : 1} />)}
        </svg>
        {/* the ladder */}
        <div className="relative flex-1 min-w-0 rounded-lg ring-1 ring-brand-border bg-brand-soft/50 overflow-hidden" style={{ height: H }}
             onMouseMove={onMove} onMouseLeave={() => setCursor(null)}>
          {LANES.map((l, i) => (
            <div key={l.id} className={`absolute inset-y-0 ${i % 2 ? "bg-brand-panel/60" : ""} ${i > 0 ? "border-l border-brand-border/60" : ""}`}
                 style={{ left: `${LANE[l.id].left}%`, width: `${LANE[l.id].width}%` }} title={l.title}>
              <div className="text-center text-[9px] font-bold uppercase tracking-wide text-brand-mute leading-4">{l.head}</div>
            </div>
          ))}

          {shown.map((p) => (
            <div key={p.key} className={`absolute left-0 right-0 border-t ${styleOf(p).line} ${p.key === hoverKey ? "border-t-2" : ""} ${p.major ? "" : "opacity-60"}`} style={{ top: p.y }} />
          ))}

          <Band lv={ctx.lv} lane="d" range={range} cls="bg-indigo-500/80" name="Daily CPR" />
          <Band lv={ctx.wk} lane="w" range={range} cls="bg-amber-500/80" name="Weekly CPR" />
          <Band lv={ctx.mo} lane="m" range={range} cls="bg-violet-500/80" name="Monthly CPR" />

          {/* yesterday's candle */}
          <span className="absolute w-px bg-slate-700" title={`Yesterday: high ${px(prev.h)}, low ${px(prev.l)}, close ${px(prev.c)}`}
                style={{ left: `${LANE.y.left + LANE.y.width / 2}%`, top: y(prev.h), height: Math.max(1, y(prev.l) - y(prev.h)) }} />
          <span className={`absolute rounded-[2px] ${up ? "bg-teal-600" : "bg-rose-500"}`} title={`Yesterday: high ${px(prev.h)}, low ${px(prev.l)}, close ${px(prev.c)}`}
                style={{ ...inLane("y", 0.27), top: bodyTop, height: Math.max(2, bodyBottom - bodyTop) }} />

          {/* today: first 15 minutes and the open */}
          {first15?.hi != null && first15.lo != null && (
            <span className="absolute rounded-[3px] bg-sky-500/35 ring-1 ring-sky-600" title={`First 15 minutes: ${px(first15.lo)} to ${px(first15.hi)}`}
                  style={{ ...inLane("t", 0.27), top: y(first15.hi), height: Math.max(3, y(first15.lo) - y(first15.hi)) }} />
          )}
          {open != null && (
            <>
              <span className="absolute border-t-2 border-slate-900" style={{ ...inLane("t", 0.08), top: y(open) - 1 }} title={`Open ${px(open)}`} />
              <span className="absolute text-[9px] font-bold text-slate-900 text-center leading-none" style={{ ...inLane("t", 0), top: y(open) - 12 }}>open</span>
            </>
          )}

          {/* the trade */}
          {card && w && (
            <>
              <div className="absolute left-0 right-0 border-t border-dashed border-rose-500/80" style={{ top: y(card.stop) }} />
              <div className="absolute left-0 right-0 border-t border-dashed border-teal-600/80" style={{ top: y(card.target) }} />
              <span className="absolute bg-rose-400/45" title={`Risk: entry down to the stop at ${px(card.stop)}`}
                    style={{ ...inLane("x", 0.1), top: Math.min(y(card.stop), y(w.near)), height: Math.abs(y(card.stop) - y(w.near)) }} />
              <span className="absolute bg-teal-500/40" title={`Reward: entry to the target at ${px(card.target)}`}
                    style={{ ...inLane("x", 0.1), top: Math.min(y(card.target), y(w.near)), height: Math.abs(y(card.target) - y(w.near)) }} />
              <span className="absolute bg-slate-900/85 rounded-[2px]" title={`Valid closes: ${px(w.near)} to ${px(w.far)}`}
                    style={{ ...inLane("x", 0.1), top: Math.min(y(w.near), y(w.far)), height: Math.max(3, Math.abs(y(w.far) - y(w.near))) }} />
              <span className="absolute text-[9px] font-bold text-teal-800 text-center leading-none" style={{ ...inLane("x", 0), top: y(card.target) + (card.dir > 0 ? -11 : 3) }}>target</span>
              <span className="absolute text-[9px] font-bold text-rose-700 text-center leading-none" style={{ ...inLane("x", 0), top: y(card.stop) + (card.dir > 0 ? 3 : -11) }}>stop</span>
            </>
          )}
          {live && (
            <>
              <span className="absolute h-2.5 w-2.5 -mt-[5px] -ml-[5px] rounded-full bg-white ring-2 ring-slate-900" title={`Your entry ${px(live.entry)}`}
                    style={{ left: `${LANE.x.left + LANE.x.width / 2}%`, top: y(live.entry) }} />
              <span className="absolute border-t-2 border-rose-600" title={`Your stop ${px(live.stop)}`} style={{ ...inLane("x", 0.1), top: y(live.stop) - 1 }} />
            </>
          )}

          {cursor != null && <div className="absolute left-0 right-0 border-t border-slate-900/50 pointer-events-none" style={{ top: cursor }} />}
        </div>
      </div>

      <div className="mt-2 min-h-[1.25rem] text-xs tabular-nums">
        {readPrice != null ? (
          <span>
            <span className="font-semibold">{hovered && cursor == null ? `${hovered.label} ` : ""}{px(readPrice)}</span>
            <span className="text-brand-mute"> · {fromClose(readPrice)} from yesterday's close{inR(readPrice) ? ` · ${inR(readPrice)}` : ""}</span>
          </span>
        ) : <span className="text-brand-mute">Drawn to scale: equal gaps are equal moves in price. Point at the map to read a price.</span>}
      </div>
      {edge(above, "Above")}
      {edge(below, "Below")}

      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-brand-mute">
        <span><i className="inline-block w-2.5 h-2.5 rounded-[2px] bg-indigo-500/80 align-[-1px]" /> daily CPR</span>
        <span><i className="inline-block w-2.5 h-2.5 rounded-[2px] bg-amber-500/80 align-[-1px]" /> weekly CPR</span>
        <span><i className="inline-block w-2.5 h-2.5 rounded-[2px] bg-violet-500/80 align-[-1px]" /> monthly CPR</span>
        <span><i className="inline-block w-2.5 h-2.5 rounded-[2px] bg-sky-500/40 ring-1 ring-sky-600 align-[-1px]" /> first 15 minutes</span>
        <span><i className="inline-block w-2.5 h-2.5 rounded-[2px] bg-slate-900/85 align-[-1px]" /> valid closes</span>
        <span><i className="inline-block w-2.5 h-2.5 rounded-[2px] bg-rose-400/60 align-[-1px]" /> risk</span>
        <span><i className="inline-block w-2.5 h-2.5 rounded-[2px] bg-teal-500/50 align-[-1px]" /> reward</span>
        <span><span className="text-rose-600">●</span> between the entry and the target</span>
      </div>

      <div className="mt-3">
        <button type="button" className={btnSmall} onClick={() => setAsList((o) => !o)}>{asList ? "Hide the list" : "Show every level as a list"}</button>
        {asList && (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-sm tabular-nums">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wide text-brand-mute">
                  <th className="py-1 pr-3 font-semibold">Level</th><th className="py-1 pr-3 font-semibold text-right">Price</th>
                  <th className="py-1 font-semibold text-right">From yesterday's close</th>
                </tr>
              </thead>
              <tbody>
                {levels.map((l) => {
                  const tone = l.group === "daily" ? (CPR_IDS.has(l.id) ? "bg-indigo-500/10 font-semibold" : "") : GROUP[l.group].text;
                  return (
                    <tr key={l.id} className={`border-t border-brand-border/60 ${tone}`}>
                      <td className="py-1 pr-3">{l.label}</td>
                      <td className="py-1 pr-3 text-right">{px(l.price)}</td>
                      <td className="py-1 text-right">{fromClose(l.price)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="mt-2 text-[11px] text-brand-mute">Highest first. Daily levels in plain text, the CPR shaded, weekly in amber, monthly in violet. Draw the ones near price on your chart before the open.</p>
          </div>
        )}
      </div>
    </Panel>
  );
}
