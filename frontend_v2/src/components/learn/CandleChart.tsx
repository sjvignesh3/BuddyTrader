// -----------------------------------------------------------------------------
// Candlestick chart for the Learn portal — plain SVG, no chart library.
//
// One component draws everything the course needs: made-up teaching figures,
// real 5-minute days with CPR / pivot levels, VWAP and EMA lines, volume,
// trade markers, a partly revealed day (replay) and click-to-pick-a-price for
// the marking exercises. Levels that fall outside the visible price range are
// listed as chips above / below the plot instead of squashing the candles.
// -----------------------------------------------------------------------------
import { useMemo, useRef, useState } from "react";
import type { Tone } from "../../learn/types";
import { toTick } from "../../lib/learnCpr";

export interface ChartCandle { t?: string; o: number; h: number; l: number; c: number; v?: number }
export interface ChartLine {
  price: number; label: string; tone: Tone; dash?: boolean;
  /** Always keep this line inside the visible range (entry / stop / target). */
  pin?: boolean;
  /** Limit the line to a candle-index span (multi-day charts). */
  x0?: number; x1?: number;
}
export interface ChartBand { from: number; to: number; tone: Tone; label?: string; x0?: number; x1?: number }
export interface ChartSeries { values: (number | null)[]; tone: Tone; label: string }
export interface ChartMark { i: number; text: string; pos?: "above" | "below"; tone?: Tone }
export interface ChartSplit { at: number; label: string }

export const TONE: Record<Tone, string> = {
  cpr: "#4f46e5", res: "#be123c", sup: "#0f766e", wk: "#b45309", mo: "#7c3aed",
  entry: "#181c26", stop: "#dc2626", target: "#059669", prev: "#8b8574", note: "#8b8574",
  vwap: "#ea580c", ema: "#0284c7",
};
const UP = "#0d9488";
const DOWN = "#e11d48";

export const fmtPx = (x: number) =>
  x.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const W = 700;   // close to the lesson column's width, so text renders near its stated size
const PAD_L = 8;
const PAD_R = 92;
const PAD_T = 16;
const PAD_B = 22;
const VOL_H = 52;
const PANEL_H = 60;

export default function CandleChart({
  candles, total, lines = [], bands = [], series = [], marks = [], splits = [],
  highlight = [], dimBefore = 0, volume = false, height = 340, onPick, pickLabel,
  xLabels, inset = 0, room = 0, panel,
}: {
  /** A second line drawn in its own strip under the chart, one value per candle (ATR). */
  panel?: { values: (number | null)[]; label: string; tone?: Tone };
  candles: ChartCandle[];
  /** Empty slots on each side — centres a short drawn figure. */
  inset?: number;
  /** Number of x slots; more than candles.length leaves room for the unrevealed part. */
  total?: number;
  lines?: ChartLine[];
  bands?: ChartBand[];
  series?: ChartSeries[];
  marks?: ChartMark[];
  /** Vertical separators with a label drawn to their right. */
  splits?: ChartSplit[];
  /** Candle indexes to ring. */
  highlight?: number[];
  /** Candles before this index are drawn faded (the previous session). */
  dimBefore?: number;
  volume?: boolean;
  height?: number;
  /** Click-to-pick: called with the price under the pointer and the candle index. */
  onPick?: (price: number, i: number) => void;
  pickLabel?: string;
  xLabels?: { i: number; text: string }[];
  /** Extra empty price space above and below, as a fraction of the range (click exercises). */
  room?: number;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<{ i: number; price: number } | null>(null);
  const slots = Math.max(total ?? candles.length, candles.length, 1) + 2 * inset;
  const plotW = W - PAD_L - PAD_R;
  const volH = volume ? VOL_H : 0;
  const plotH = height - PAD_T - PAD_B - (volume ? volH + 8 : 0) - (panel ? PANEL_H + 8 : 0);
  const cw = plotW / slots;

  const geo = useMemo(() => {
    let lo = Infinity, hi = -Infinity;
    for (const c of candles) { lo = Math.min(lo, c.l); hi = Math.max(hi, c.h); }
    if (!Number.isFinite(lo)) {
      const ps = [...lines.map((l) => l.price), ...bands.flatMap((b) => [b.from, b.to])];
      lo = ps.length ? Math.min(...ps) : 0;
      hi = ps.length ? Math.max(...ps) : 1;
    }
    const span = Math.max(hi - lo, hi * 0.0008, 1e-6);
    const near = (x: number) => x >= lo - span * 0.3 && x <= hi + span * 0.3;
    let yMin = lo, yMax = hi;
    for (const l of lines) if (l.pin || near(l.price)) { yMin = Math.min(yMin, l.price); yMax = Math.max(yMax, l.price); }
    for (const b of bands) {
      if (near(b.from) || near(b.to) || (b.from < lo && b.to > hi)) {
        if (near(b.from)) { yMin = Math.min(yMin, b.from); yMax = Math.max(yMax, b.from); }
        if (near(b.to)) { yMin = Math.min(yMin, b.to); yMax = Math.max(yMax, b.to); }
      }
    }
    const pad = (yMax - yMin) * (0.07 + room) || span * (0.07 + room);
    yMin -= pad; yMax += pad;
    const y = (price: number) => PAD_T + ((yMax - price) / (yMax - yMin)) * plotH;
    const priceAt = (py: number) => yMax - ((py - PAD_T) / plotH) * (yMax - yMin);
    return { yMin, yMax, y, priceAt };
  }, [candles, lines, bands, plotH, room]);

  const { y, yMin, yMax } = geo;
  const x = (i: number) => PAD_L + (i + inset + 0.5) * cw;
  const bodyW = Math.min(34, Math.max(1.4, cw * 0.62));
  const maxVol = volume ? Math.max(1, ...candles.map((c) => c.v ?? 0)) : 1;
  const volTop = PAD_T + plotH + 8;
  const panelTop = volTop + (volume ? volH + 8 : 0);
  const panelNums = (panel?.values ?? []).filter((v): v is number => v != null);
  const panelLo = panelNums.length ? Math.min(...panelNums) : 0;
  const panelHi = panelNums.length ? Math.max(...panelNums) : 1;
  const panelY = (v: number) => panelTop + 6 + ((panelHi - v) / Math.max(panelHi - panelLo, 1e-9)) * (PANEL_H - 12);

  const visibleLines = lines.filter((l) => l.price >= yMin && l.price <= yMax);
  const above = lines.filter((l) => l.price > yMax).sort((a, b) => a.price - b.price);
  const below = lines.filter((l) => l.price < yMin).sort((a, b) => b.price - a.price);

  // Right-axis labels, nudged apart so they never overlap.
  const axis = useMemo(() => {
    const items = visibleLines
      .filter((l) => l.x1 === undefined || l.x1 >= slots - 1)
      .map((l) => ({ l, ly: y(l.price) }))
      .sort((a, b) => a.ly - b.ly);
    for (let k = 1; k < items.length; k++) {
      const cur = items[k]!, before = items[k - 1]!;
      if (cur.ly - before.ly < 11) cur.ly = before.ly + 11;
    }
    return items;
  }, [visibleLines, y, slots]);

  function locate(e: React.MouseEvent<SVGSVGElement>) {
    const svg = svgRef.current;
    if (!svg) return null;
    const box = svg.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    const py = ((e.clientY - box.top) / box.height) * height;
    if (px < PAD_L || px > PAD_L + plotW || py < PAD_T || py > PAD_T + plotH) return null;
    const i = Math.min(slots - 1, Math.max(0, Math.floor((px - PAD_L) / cw - inset)));
    return { i, price: toTick(geo.priceAt(py)) };
  }

  const hc = hover && hover.i < candles.length ? candles[hover.i] : null;

  return (
    <div className="select-none">
      <div className="h-5 text-[11px] tabular-nums text-brand-mute flex flex-wrap gap-x-3 overflow-hidden">
        {hc ? (
          <>
            {hc.t && <span className="font-semibold text-brand-text">{hc.t}</span>}
            <span>O {fmtPx(hc.o)}</span><span>H {fmtPx(hc.h)}</span>
            <span>L {fmtPx(hc.l)}</span>
            <span className={hc.c >= hc.o ? "text-teal-700" : "text-rose-600"}>C {fmtPx(hc.c)}</span>
            {volume && hc.v !== undefined && <span>Vol {hc.v.toLocaleString("en-IN")}</span>}
            {onPick && hover && <span className="text-indigo-600">Pointer {fmtPx(hover.price)}</span>}
          </>
        ) : onPick ? (
          <span className="text-indigo-600 font-medium">{pickLabel ?? "Click the chart to pick a price"}</span>
        ) : (
          <>
            <span className="hidden sm:inline">Hover a candle for its open, high, low and close</span>
            <span className="sm:hidden">Swipe the chart sideways to see all of it · tap a candle for its prices</span>
          </>
        )}
      </div>
      {above.length > 0 && <OffChips items={above} dir="up" />}
      <div className="overflow-x-auto">
      <svg ref={svgRef} viewBox={`0 0 ${W} ${height}`} className="w-full block"
           style={{ cursor: onPick ? "crosshair" : "default", minWidth: 520 }}
           role="img" aria-label="Candlestick chart"
           onMouseMove={(e) => setHover(locate(e))}
           onMouseLeave={() => setHover(null)}
           onClick={(e) => { const at = locate(e); if (at && onPick) onPick(at.price, at.i); }}>
        <rect x={PAD_L} y={PAD_T} width={plotW} height={plotH} fill="#fdfcf9" stroke="#e5e0d4" />

        {bands.map((b, k) => {
          const top = Math.max(PAD_T, y(Math.max(b.from, b.to)));
          const bot = Math.min(PAD_T + plotH, y(Math.min(b.from, b.to)));
          if (bot <= top) return null;
          const bx0 = b.x0 !== undefined ? PAD_L + b.x0 * cw : PAD_L;
          const bx1 = b.x1 !== undefined ? PAD_L + (b.x1 + 1) * cw : PAD_L + plotW;
          return (
            <g key={`b${k}`}>
              <rect x={bx0} y={top} width={bx1 - bx0} height={Math.max(1.5, bot - top)}
                    fill={TONE[b.tone]} opacity={0.13} />
              {b.label && (
                <text x={bx0 + 4} y={top - 3} fontSize="10" fill={TONE[b.tone]} fontWeight="600">{b.label}</text>
              )}
            </g>
          );
        })}

        {splits.map((s) => (
          <g key={`s${s.at}`}>
            <line x1={PAD_L + s.at * cw} x2={PAD_L + s.at * cw} y1={PAD_T} y2={PAD_T + plotH + (volume ? volH + 8 : 0)}
                  stroke="#b9b2a0" strokeDasharray="3 3" />
            <text x={PAD_L + s.at * cw + 4} y={height - 7} fontSize="10" fill="#8b8574">{s.label}</text>
          </g>
        ))}

        {visibleLines.map((l, k) => {
          const lx0 = l.x0 !== undefined ? PAD_L + l.x0 * cw : PAD_L;
          const lx1 = l.x1 !== undefined ? PAD_L + (l.x1 + 1) * cw : PAD_L + plotW;
          return (
            <line key={`l${k}`} x1={lx0} x2={lx1} y1={y(l.price)} y2={y(l.price)}
                  stroke={TONE[l.tone]} strokeWidth={l.pin ? 1.6 : 1.1}
                  strokeDasharray={l.dash ? "5 4" : undefined} opacity={0.9} />
          );
        })}
        {axis.map(({ l, ly }, k) => (
          <text key={`a${k}`} x={PAD_L + plotW + 5} y={ly + 3.5} fontSize="10.5" fill={TONE[l.tone]}
                fontWeight={l.pin ? 700 : 500}>
            {l.label} {fmtPx(l.price)}
          </text>
        ))}

        {series.map((s, k) => {
          let d = "";
          let pen = false;
          s.values.forEach((v, i) => {
            if (v === null || i >= candles.length) { pen = false; return; }
            d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
            pen = true;
          });
          return <path key={`p${k}`} d={d} fill="none" stroke={TONE[s.tone]} strokeWidth="1.4" opacity={0.9} />;
        })}

        {candles.map((c, i) => {
          const up = c.c >= c.o;
          const col = up ? UP : DOWN;
          const top = y(Math.max(c.o, c.c));
          const hgt = Math.max(1, Math.abs(y(c.o) - y(c.c)));
          return (
            <g key={i} opacity={i < dimBefore ? 0.42 : 1}>
              <line x1={x(i)} x2={x(i)} y1={y(c.h)} y2={y(c.l)} stroke={col} strokeWidth="1" />
              <rect x={x(i) - bodyW / 2} y={top} width={bodyW} height={hgt} fill={col} />
              {volume && c.v !== undefined && (
                <rect x={x(i) - bodyW / 2} y={volTop + volH - (c.v / maxVol) * volH}
                      width={bodyW} height={(c.v / maxVol) * volH} fill={col} opacity={0.45} />
              )}
            </g>
          );
        })}

        {highlight.map((i) => {
          const c = candles[i];
          if (!c) return null;
          return (
            <rect key={`h${i}`} x={x(i) - Math.max(bodyW, 6) / 2 - 3} y={y(c.h) - 4}
                  width={Math.max(bodyW, 6) + 6} height={y(c.l) - y(c.h) + 8}
                  fill="none" stroke="#f59e0b" strokeWidth="1.6" rx="3" />
          );
        })}

        {marks.map((m, k) => {
          const c = candles[m.i];
          if (!c) return null;
          const below = m.pos === "below";
          const ty = below ? Math.min(PAD_T + plotH - 4, y(c.l) + 22) : Math.max(PAD_T + 10, y(c.h) - 12);
          const col = TONE[m.tone ?? "entry"];
          const tx = Math.min(PAD_L + plotW - 4, Math.max(PAD_L + 4, x(m.i)));
          const anchor = tx > PAD_L + plotW * 0.85 ? "end" : tx < PAD_L + plotW * 0.15 ? "start" : "middle";
          return (
            <g key={`m${k}`}>
              <path d={below
                ? `M${x(m.i)},${y(c.l) + 4} l-4,7 h8 z`
                : `M${x(m.i)},${y(c.h) - 4} l-4,-7 h8 z`} fill={col} />
              <text x={tx} y={ty + (below ? 0 : -2)} fontSize="10.5" fontWeight="700" fill={col}
                    textAnchor={anchor} stroke="#fdfcf9" strokeWidth="3" paintOrder="stroke">{m.text}</text>
            </g>
          );
        })}

        {panel && panelNums.length > 1 && (
          <g>
            <rect x={PAD_L} y={panelTop} width={plotW} height={PANEL_H} fill="#8b8574" opacity="0.06" />
            <path fill="none" stroke={TONE[panel.tone ?? "ema"]} strokeWidth="1.6"
                  d={panel.values.map((v, i) => (v == null ? "" : `${panel.values[i - 1] == null ? "M" : "L"}${x(i).toFixed(1)},${panelY(v).toFixed(1)}`)).join(" ")} />
            <text x={PAD_L + 5} y={panelTop + 12} fontSize="10" fontWeight="600" fill={TONE[panel.tone ?? "ema"]}>{panel.label}</text>
            <text x={W - PAD_R + 6} y={panelTop + 10} fontSize="10" fill="#8b8574">{fmtPx(panelHi)}</text>
            <text x={W - PAD_R + 6} y={panelTop + PANEL_H - 2} fontSize="10" fill="#8b8574">{fmtPx(panelLo)}</text>
          </g>
        )}
        {xLabels?.map((l) => (
          <text key={`x${l.i}`} x={x(l.i)} y={height - 7} fontSize="10" fill="#8b8574" textAnchor="middle">{l.text}</text>
        ))}

        {hover && (
          <g pointerEvents="none">
            <line x1={x(hover.i)} x2={x(hover.i)} y1={PAD_T} y2={PAD_T + plotH} stroke="#181c26" opacity={0.18} />
            {onPick && (
              <line x1={PAD_L} x2={PAD_L + plotW} y1={y(hover.price)} y2={y(hover.price)}
                    stroke="#4f46e5" strokeDasharray="2 3" />
            )}
          </g>
        )}
      </svg>
      </div>
      {below.length > 0 && <OffChips items={below} dir="down" />}
    </div>
  );
}

function OffChips({ items, dir }: { items: ChartLine[]; dir: "up" | "down" }) {
  return (
    <div className="flex flex-wrap gap-1 py-0.5 text-[10px] tabular-nums">
      <span className="text-brand-mute">{dir === "up" ? "Above the chart ↑" : "Below the chart ↓"}</span>
      {items.map((l, k) => (
        <span key={k} className="px-1.5 py-px rounded bg-brand-soft ring-1 ring-brand-border"
              style={{ color: TONE[l.tone] }}>
          {l.label} {fmtPx(l.price)}
        </span>
      ))}
    </div>
  );
}
