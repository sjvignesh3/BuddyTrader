// -----------------------------------------------------------------------------
// Real-data charts for the Learn portal: one trading day with its CPR levels
// (DayChart), a four-day CPR sequence (MultiChart), sixty daily candles
// (DailyChart), a drawn teaching figure (FigChart) and the lesson block that
// loads a named example (DayExample).
// -----------------------------------------------------------------------------
import { useEffect, useMemo, useState } from "react";
import CandleChart, {
  fmtPx, type ChartBand, type ChartCandle, type ChartLine, type ChartMark, type ChartSeries,
} from "./CandleChart";
import { useDaily, useDay, useIndex, useMulti } from "../../learn/data";
import type { DailyLayer, DayBlockOpts, DayData, FigSpec, Layer, RawCandle, RuleTrade } from "../../learn/types";
import { RELATION_LABEL, ZONE_LABEL, side, zone } from "../../lib/learnCpr";

const toCandle = (r: RawCandle): ChartCandle => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] });

export const DEFAULT_LAYERS: Layer[] = ["cpr", "pivots", "volume"];

export interface TradeOverlay {
  dir: number; entry: number; stop: number; target: number;
  /** Today's candle index of the entry. */
  i: number;
  exit?: { i: number; price: number; label: string };
}

export function ruleOverlay(t: RuleTrade, showExit: boolean): TradeOverlay {
  const o = t.out;
  return {
    dir: t.dir, entry: t.entry, stop: t.stop, target: t.target, i: t.i,
    exit: showExit && o ? {
      i: o.exit_i, price: o.exit,
      label: o.label ?? `${o.how === "target" ? "Target hit" : o.how === "stop" ? "Stopped out" : "Time exit"} ${o.r > 0 ? "+" : ""}${o.r}R`,
    } : undefined,
  };
}

export function DayChart({
  day, upto, layers = DEFAULT_LAYERS, noPrev = false, marks = [], trade, extraLines = [], extraBands = [],
  height = 360, onPick, pickLabel, room, group = 1,
}: {
  day: DayData;
  /** Reveal only the first N candles of the day. */
  upto?: number;
  layers?: Layer[];
  noPrev?: boolean;
  /** Marks on TODAY's candle indexes. */
  marks?: ChartMark[];
  trade?: TradeOverlay;
  extraLines?: ChartLine[];
  extraBands?: ChartBand[];
  height?: number;
  onPick?: (price: number, todayIndex: number) => void;
  pickLabel?: string;
  room?: number;
  /** 5-minute candles per drawn candle: 3 draws the session in 15-minute candles. */
  group?: number;
}) {
  const built = useMemo(() => {
    const g = Math.max(1, group);
    // Several 5-minute candles into one; the last one may still be forming.
    const agg = (rows: ChartCandle[]): ChartCandle[] => {
      if (g === 1) return rows;
      const out: ChartCandle[] = [];
      for (let k = 0; k < rows.length; k += g) {
        const part = rows.slice(k, k + g);
        out.push({
          t: part[0]!.t, o: part[0]!.o, c: part[part.length - 1]!.c,
          h: Math.max(...part.map((r) => r.h)), l: Math.min(...part.map((r) => r.l)),
          v: part.reduce((a, r) => a + (r.v ?? 0), 0),
        });
      }
      return out;
    };
    const at = (i: number) => Math.floor(i / g);
    const count = Math.min(upto ?? day.c.length, day.c.length);
    const prev = noPrev ? [] : agg(day.p.map(toCandle));
    const shown = agg(day.c.slice(0, count).map(toCandle));
    const off = prev.length;
    const has = (l: Layer) => layers.includes(l);
    const lv = day.lv;
    const lines: ChartLine[] = [];
    const bands: ChartBand[] = [];
    if (has("cpr")) {
      bands.push({ from: lv.bc, to: lv.tc, tone: "cpr", x0: off });
      lines.push({ price: lv.tc, label: "TC", tone: "cpr", x0: off },
                 { price: lv.p, label: "P", tone: "cpr", dash: true, x0: off },
                 { price: lv.bc, label: "BC", tone: "cpr", x0: off });
    }
    if (has("pivots")) {
      (["r1", "r2", "r3", "r4"] as const).forEach((k) =>
        lines.push({ price: lv[k], label: k.toUpperCase(), tone: "res", dash: true, x0: off }));
      (["s1", "s2", "s3", "s4"] as const).forEach((k) =>
        lines.push({ price: lv[k], label: k.toUpperCase(), tone: "sup", dash: true, x0: off }));
    }
    if (has("weekly")) {
      bands.push({ from: day.wk.bc, to: day.wk.tc, tone: "wk" });
      lines.push({ price: day.wk.tc, label: "Wk TC", tone: "wk" }, { price: day.wk.bc, label: "Wk BC", tone: "wk" });
    }
    if (has("monthly")) {
      bands.push({ from: day.mo.bc, to: day.mo.tc, tone: "mo" });
      lines.push({ price: day.mo.tc, label: "Mo TC", tone: "mo" }, { price: day.mo.bc, label: "Mo BC", tone: "mo" });
    }
    if (has("prevhl")) {
      lines.push({ price: day.prev.high, label: "PDH", tone: "prev", dash: true },
                 { price: day.prev.low, label: "PDL", tone: "prev", dash: true });
    }
    if (has("prevcpr")) {
      bands.push({ from: day.lvPrev.bc, to: day.lvPrev.tc, tone: "prev" });
      lines.push({ price: day.lvPrev.tc, label: "yTC", tone: "prev" },
                 { price: day.lvPrev.bc, label: "yBC", tone: "prev" });
    }
    if (has("camarilla")) {
      lines.push({ price: lv.h3, label: "Cam R3", tone: "note", dash: true, x0: off },
                 { price: lv.l3, label: "Cam S3", tone: "note", dash: true, x0: off });
    }
    // A running value (VWAP, EMA) is read at the last 5-minute candle of each drawn candle.
    const pad = (xs: number[]): (number | null)[] => [
      ...Array(off).fill(null),
      ...shown.map((_, k) => xs[Math.min(k * g + g - 1, count - 1)] ?? null),
    ];
    const series: ChartSeries[] = [];
    if (has("vwap")) series.push({ values: pad(day.vwap), tone: "vwap", label: "VWAP" });
    if (has("ema")) series.push({ values: pad(day.ema), tone: "ema", label: "20 EMA" });

    const allMarks: ChartMark[] = marks.map((m) => ({ ...m, i: at(m.i) + off }));
    if (trade) {
      lines.push({ price: trade.entry, label: "Entry", tone: "entry", pin: true, x0: off + at(trade.i) },
                 { price: trade.stop, label: "Stop", tone: "stop", pin: true, x0: off + at(trade.i) },
                 { price: trade.target, label: "Target", tone: "target", pin: true, x0: off + at(trade.i) });
      allMarks.push({ i: off + at(trade.i), text: trade.dir > 0 ? "Long entry" : "Short entry",
                      pos: trade.dir > 0 ? "below" : "above", tone: "entry" });
      if (trade.exit) {
        allMarks.push({ i: off + at(trade.exit.i), text: trade.exit.label,
                        pos: trade.dir > 0 ? "above" : "below",
                        tone: trade.exit.label.startsWith("Stopped") ? "stop" : "target" });
      }
    }
    lines.push(...extraLines);
    bands.push(...extraBands);

    const xLabels = [] as { i: number; text: string }[];
    for (const want of ["11:00", "13:00", "15:00"]) {
      const k = day.c.findIndex((r) => r[0] === want);
      if (k >= 0) xLabels.push({ i: off + at(k), text: want });
    }
    return { candles: [...prev, ...shown], off, lines, bands, series, marks: allMarks, xLabels,
             slots: off + Math.ceil(day.c.length / g) };
  }, [day, upto, layers, noPrev, marks, trade, extraLines, extraBands, group]);

  return (
    <CandleChart
      candles={built.candles} total={built.slots}
      lines={built.lines} bands={built.bands} series={built.series} marks={built.marks}
      splits={built.off ? [{ at: built.off, label: "09:15 today" }] : []}
      dimBefore={built.off} volume={layers.includes("volume")} height={height}
      xLabels={built.xLabels}
      onPick={onPick ? (price, i) => onPick(price, (i - built.off) * Math.max(1, group)) : undefined}
      pickLabel={pickLabel} room={room}
    />
  );
}

const SIDE_WORD = { 1: "above", 0: "inside", [-1]: "below" } as Record<number, string>;

/** The facts a trader reads off before deciding: CPR type, zone, higher timeframes. */
export function DayFacts({ day, at, hideIdentity = false }: {
  day: DayData;
  /** Price to place against the levels (defaults to the day's open). */
  at?: number;
  hideIdentity?: boolean;
}) {
  const price = at ?? day.c[0]?.[1] ?? day.prev.close;
  const lv = day.lv;
  const items: [string, string][] = [
    ["Stock", hideIdentity ? "Hidden until you finish" : `${day.sym} · ${day.date}`],
    ["Daily CPR", `${day.meta.width} (${lv.width_pct.toFixed(2)}% of pivot) · ${RELATION_LABEL[day.meta.relation]}`],
    ["Price zone", `${ZONE_LABEL[zone(price, lv)]} at ${fmtPx(price)}`],
    ["Weekly CPR", `price ${SIDE_WORD[side(price, day.wk)]} it (${fmtPx(day.wk.bc)} – ${fmtPx(day.wk.tc)})`],
    ["Monthly CPR", `price ${SIDE_WORD[side(price, day.mo)]} it (${fmtPx(day.mo.bc)} – ${fmtPx(day.mo.tc)})`],
    ["Open vs yesterday's close", `${day.meta.gapPct > 0 ? "+" : ""}${day.meta.gapPct.toFixed(2)}%`],
  ];
  if (day.meta.camarilla) items.push(["Camarilla", `${day.meta.camarilla} sits inside the CPR`]);
  return (
    <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-2 text-xs">
      {items.map(([k, v]) => (
        <div key={k} className="flex gap-2 min-w-0">
          <dt className="text-brand-mute shrink-0 w-[9.5rem]">{k}</dt>
          <dd className="font-medium text-brand-text min-w-0">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ChartFrame({ children, caption }: { children: React.ReactNode; caption?: React.ReactNode }) {
  return (
    <figure className="my-4 rounded-2xl bg-brand-panel ring-1 ring-brand-border shadow-card p-3 sm:p-4">
      {children}
      {caption && <figcaption className="mt-2 text-xs text-brand-mute leading-relaxed">{caption}</figcaption>}
    </figure>
  );
}

export function Legend({ layers }: { layers: Layer[] }) {
  const items: [string, string][] = [];
  if (layers.includes("cpr")) items.push(["#4f46e5", "CPR (TC / Pivot / BC)"]);
  if (layers.includes("pivots")) items.push(["#be123c", "R levels"], ["#0f766e", "S levels"]);
  if (layers.includes("weekly")) items.push(["#b45309", "Weekly CPR"]);
  if (layers.includes("monthly")) items.push(["#7c3aed", "Monthly CPR"]);
  if (layers.includes("vwap")) items.push(["#ea580c", "VWAP"]);
  if (layers.includes("ema")) items.push(["#0284c7", "20 EMA"]);
  if (layers.includes("prevhl")) items.push(["#8b8574", "Previous day high / low"]);
  if (layers.includes("prevcpr")) items.push(["#8b8574", "Yesterday's CPR (yTC / yBC)"]);
  if (layers.includes("camarilla")) items.push(["#8b8574", "Camarilla R3 / S3"]);
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-brand-mute mb-1">
      {items.map(([c, t]) => (
        <span key={t} className="inline-flex items-center gap-1">
          <span className="w-3 h-0.5 rounded" style={{ background: c }} />{t}
        </span>
      ))}
    </div>
  );
}

export function Loading({ error, what = "chart" }: { error: string | null; what?: string }) {
  return (
    <div className="my-4 rounded-2xl bg-brand-soft ring-1 ring-brand-border p-6 text-center text-xs text-brand-mute">
      {error ? `Could not load this ${what}: ${error}` : `Loading ${what}…`}
    </div>
  );
}

/** Lesson block: a named real example, optionally stepped through candle by candle. */
export function DayExample({ ex, opts }: { ex: string; opts: DayBlockOpts }) {
  const index = useIndex();
  const ref = index.data?.examples[ex] ?? null;
  const day = useDay(ref?.day ?? null);
  const layers = opts.layers ?? DEFAULT_LAYERS;
  const full = day.data?.c.length ?? 0;
  // Where a step-through example opens: just after its marked candle or its
  // entry, so the reader sees the decision before the outcome.
  const lastMark = Math.max(-1, ...(ref?.marks ?? []));
  const start = Math.min(full, opts.upto
    ?? (opts.replay && lastMark >= 0 ? lastMark + 1
      : opts.replay && opts.showTrade && ref?.trade ? ref.trade.i + 1 : full));
  const rewind = start < full ? start : Math.min(full, 6);
  const [shown, setShown] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const n = shown ?? start;

  useEffect(() => {
    if (!playing) return;
    if (n >= full) { setPlaying(false); return; }
    const id = setTimeout(() => setShown(n + 1), 260);
    return () => clearTimeout(id);
  }, [playing, n, full]);

  if (index.error || day.error) return <Loading error={index.error ?? day.error} />;
  if (index.data && !ref) return <Loading error={`example "${ex}" is missing from the data build`} />;
  if (!day.data || !ref) return <Loading error={null} />;

  const lastShown = day.data.c[Math.max(0, n - 1)];
  // Marks that sit close together take alternate sides of the candles, so their labels do not overlap.
  const shownMarks = (ref.marks ?? []).filter((i) => i < n);
  const trade = opts.showTrade && ref.trade && ref.trade.i < n
    ? ruleOverlay(ref.trade, (ref.trade.out?.exit_i ?? 999) < n) : undefined;
  // The entry label sits below a long and above a short; the exit label takes the other side.
  const entrySide: "above" | "below" = (trade?.dir ?? 1) > 0 ? "below" : "above";
  const other = (s: "above" | "below") => (s === "above" ? "below" : "above");
  const sides: ("above" | "below")[] = [];
  shownMarks.forEach((i, k) => {
    const prev = sides[k - 1];
    const crowded = k > 0 && i - shownMarks[k - 1]! <= 14;
    let side: "above" | "below" = prev === "above" && crowded ? "below" : "above";
    // Just after the entry, or next to the exit, a mark keeps clear of that label, unless that would put it on its neighbour.
    const want = trade && i > trade.i && i - trade.i <= 12 ? other(entrySide)
      : trade?.exit && Math.abs(i - trade.exit.i) <= 12 ? entrySide : null;
    if (want && !(crowded && prev === want && (opts.markLabels?.[k - 1] ?? "Here") !== "")) side = want;
    sides.push(side);
  });
  const marks: ChartMark[] = shownMarks
    .map((i, k): ChartMark => ({ i, text: opts.markLabels?.[k] ?? "Here", pos: sides[k]!, tone: "note" }))
    // An empty label hides that mark (the trade overlay already shows the entry and the exit).
    .filter((m) => m.text !== "");

  return (
    <ChartFrame caption={<><span className="font-semibold text-brand-text">
      Real data{opts.tf === 15 ? " · 15-minute candles" : ""}.</span> {opts.caption}</>}>
      <Legend layers={layers} />
      <DayChart day={day.data} upto={n} layers={layers} noPrev={opts.noPrev} marks={marks} trade={trade}
                group={opts.tf === 15 ? 3 : 1}
                extraLines={trade ? (ref.lines ?? []).map((l) => ({ price: l.price, label: l.label, tone: l.tone ?? "note", dash: true, pin: true })) : []} />
      <div className="mt-2"><DayFacts day={day.data} at={lastShown?.[4]} /></div>
      {opts.ways && ref.ways && (n >= full
        ? <WaysTable ways={ref.ways} />
        : <p className="mt-2 text-xs text-brand-mute">Step to the end of the day to see what each way of managing this trade returned.</p>)}
      {(opts.replay || start < full) && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          <StepBtn onClick={() => setShown(Math.min(full, n + 1))} disabled={n >= full}>Next candle</StepBtn>
          <StepBtn onClick={() => setShown(Math.min(full, n + 6))} disabled={n >= full}>+30 min</StepBtn>
          <StepBtn onClick={() => setPlaying((v) => !v)} disabled={n >= full}>{playing ? "Pause" : "Play"}</StepBtn>
          <StepBtn onClick={() => { setPlaying(false); setShown(full); }} disabled={n >= full}>Show the whole day</StepBtn>
          <StepBtn onClick={() => { setPlaying(false); setShown(rewind); }} disabled={n === rewind}>
            {start < full ? "Reset" : "Replay from the open"}
          </StepBtn>
          <span className="text-brand-mute tabular-nums">
            Showing up to {lastShown?.[0]} · {n} of {full} candles
          </span>
        </div>
      )}
    </ChartFrame>
  );
}

export function StepBtn({ children, onClick, disabled, primary = false }: {
  children: React.ReactNode; onClick: () => void; disabled?: boolean; primary?: boolean;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold ring-1 transition-colors
                        disabled:opacity-40 disabled:cursor-not-allowed ${primary
                          ? "bg-teal-700 text-white ring-teal-700 hover:bg-teal-800"
                          : "bg-brand-panel text-brand-text ring-brand-border hover:bg-brand-soft"}`}>
      {children}
    </button>
  );
}

const WAYS: [string, string][] = [
  ["plan", "As planned: stop and target, nothing moved"],
  ["be", "Stop moved to the entry price once +1R was reached"],
  ["half", "Half sold at +1R, stop to entry on the rest"],
  ["trail", "After +1R, stop trailed behind each candle; no target"],
  ["run", "No target: original stop, held to 15:10"],
  ["inval", "Early exit on a 5-minute close back through the level"],
];

/** One real trade, and what each way of managing it would have returned (before costs). */
function WaysTable({ ways }: { ways: Record<string, number> }) {
  const fmt = (r: number) => `${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r).toFixed(2)}R`;
  return (
    <table className="mt-3 w-full text-xs">
      <thead>
        <tr className="text-left text-brand-mute">
          <th className="font-semibold py-1 pr-2">This trade, managed each way</th>
          <th className="font-semibold py-1 text-right">Result, before costs</th>
        </tr>
      </thead>
      <tbody>
        {WAYS.filter(([k]) => ways[k] !== undefined).map(([k, label]) => (
          <tr key={k} className="border-t border-brand-border">
            <td className={`py-1 pr-2 ${k === "plan" ? "font-semibold text-brand-text" : ""}`}>{label}</td>
            <td className={`py-1 text-right tabular-nums font-semibold ${ways[k]! > 0 ? "text-teal-700" : ways[k]! < 0 ? "text-rose-700" : "text-brand-mute"}`}>
              {fmt(ways[k]!)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDate = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;
const longDate = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
const TREND_WORD: Record<number, string> = {
  1: "last close above a rising 20-day average",
  0: "neither clearly up nor down",
  [-1]: "last close below a falling 20-day average",
};
const STRUCT_WORD: Record<number, string> = {
  1: "higher swing highs and higher swing lows",
  0: "mixed",
  [-1]: "lower swing highs and lower swing lows",
};

/** Sixty daily candles as they stood the evening before a session — the higher-timeframe view. */
export function DailyChart({ ex, caption, show = ["sma", "swings"] }: { ex: string; caption: string; show?: DailyLayer[] }) {
  const m = useDaily(ex);
  const built = useMemo(() => {
    if (!m.data) return null;
    const d = m.data;
    const candles: ChartCandle[] = d.c.map(toCandle);
    const n = candles.length;
    const lines: ChartLine[] = [];
    if (show.includes("range20")) {
      lines.push({ price: d.hi20, label: "20d high", tone: "res", dash: true, x0: Math.max(0, n - 20) },
                 { price: d.lo20, label: "20d low", tone: "sup", dash: true, x0: Math.max(0, n - 20) });
    }
    if (show.includes("levels")) {
      d.lines.forEach((l) => lines.push({ price: l.price, label: l.label, tone: l.tone ?? "note", dash: true, x0: Math.max(0, n - 8) }));
    }
    const series: ChartSeries[] = show.includes("sma") ? [{ values: d.sma, tone: "ema", label: "20-day average" }] : [];
    // Short labels on the chart (swings can sit a few candles apart); their prices go in the facts below.
    const marks: ChartMark[] = show.includes("swings")
      ? d.marks.map((mk) => ({ ...mk, text: mk.text === "Swing high" ? "High" : mk.text === "Swing low" ? "Low" : mk.text,
                               tone: "note" as const }))
      : [];
    const swing = (pos: "above" | "below") => d.marks.filter((mk) => mk.pos === pos && mk.text.startsWith("Swing")).map((mk) => {
      const row = d.c[mk.i];
      return row ? `${fmtPx(pos === "above" ? row[2] : row[3])} (${shortDate(row[0])})` : "";
    }).filter(Boolean).join(", then ");
    const xLabels: { i: number; text: string }[] = [];
    d.c.forEach((r, i) => {
      if (i > 0 && r[0].slice(5, 7) !== d.c[i - 1]![0].slice(5, 7)) xLabels.push({ i, text: MONTHS[Number(r[0].slice(5, 7)) - 1]! });
    });
    const atrNow = d.atr?.[n - 1] ?? null;
    return { candles, lines, series, marks, xLabels, last: d.c[n - 1]?.[0] ?? d.date, atrNow,
             lastRange: n ? candles[n - 1]!.h - candles[n - 1]!.l : 0,
             highs: swing("above"), lows: swing("below") };
  }, [m.data, show]);
  if (m.error || !m.data || !built) return <Loading error={m.error} />;
  const d = m.data;
  return (
    <ChartFrame caption={<><span className="font-semibold text-brand-text">
      Real data · {d.sym} · daily candles to {longDate(built.last)}.</span> {caption}</>}>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-brand-mute mb-1">
        {show.includes("sma") && (
          <span className="inline-flex items-center gap-1"><span className="w-3 h-0.5 rounded" style={{ background: "#0284c7" }} />20-day average of closes</span>
        )}
        {show.includes("swings") && built.highs && <span>High / Low = a confirmed swing high or swing low</span>}
        <span>One candle = one trading day</span>
      </div>
      <CandleChart candles={built.candles} lines={built.lines} series={built.series} marks={built.marks}
                   xLabels={built.xLabels} volume height={show.includes("atr") && d.atr ? 408 : 340}
                   panel={show.includes("atr") && d.atr ? { values: d.atr, label: "ATR(14)", tone: "wk" } : undefined} />
      <dl className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-2 text-xs">
        {show.includes("atr") && built.atrNow != null && (
          <>
            <div className="flex gap-2 min-w-0">
              <dt className="text-brand-mute shrink-0 w-[9.5rem]">ATR(14), last day</dt>
              <dd className="font-medium text-brand-text min-w-0">{fmtPx(built.atrNow)}</dd>
            </div>
            <div className="flex gap-2 min-w-0">
              <dt className="text-brand-mute shrink-0 w-[9.5rem]">Last day's range</dt>
              <dd className="font-medium text-brand-text min-w-0">
                {fmtPx(built.lastRange)} ({Math.round((built.lastRange / built.atrNow) * 100)}% of ATR)
              </dd>
            </div>
          </>
        )}
        {show.includes("sma") && (
          <>
        <div className="flex gap-2 min-w-0">
          <dt className="text-brand-mute shrink-0 w-[9.5rem]">20-day average rule</dt>
          <dd className="font-medium text-brand-text min-w-0">{TREND_WORD[d.trend]}</dd>
        </div>
        <div className="flex gap-2 min-w-0">
          <dt className="text-brand-mute shrink-0 w-[9.5rem]">Swing structure</dt>
          <dd className="font-medium text-brand-text min-w-0">{STRUCT_WORD[d.struct]}</dd>
        </div>
          </>
        )}
        {show.includes("swings") && built.highs && (
          <div className="flex gap-2 min-w-0">
            <dt className="text-brand-mute shrink-0 w-[9.5rem]">Last two swing highs</dt>
            <dd className="font-medium text-brand-text min-w-0">{built.highs}</dd>
          </div>
        )}
        {show.includes("swings") && built.lows && (
          <div className="flex gap-2 min-w-0">
            <dt className="text-brand-mute shrink-0 w-[9.5rem]">Last two swing lows</dt>
            <dd className="font-medium text-brand-text min-w-0">{built.lows}</dd>
          </div>
        )}
        {(show.includes("sma") || show.includes("range20")) && (
        <div className="flex gap-2 min-w-0">
          <dt className="text-brand-mute shrink-0 w-[9.5rem]">20-day high / low</dt>
          <dd className="font-medium text-brand-text min-w-0">{fmtPx(d.hi20)} / {fmtPx(d.lo20)}</dd>
        </div>
        )}
        <div className="flex gap-2 min-w-0">
          <dt className="text-brand-mute shrink-0 w-[9.5rem]">The next session</dt>
          <dd className="font-medium text-brand-text min-w-0">{longDate(d.date)}</dd>
        </div>
      </dl>
    </ChartFrame>
  );
}

/** Four consecutive days, each with its own CPR — shows how the CPR moves day to day. */
export function MultiChart({ ex, caption }: { ex: string; caption: string }) {
  const m = useMulti(ex);
  const built = useMemo(() => {
    if (!m.data) return null;
    const candles: ChartCandle[] = [];
    const bands: ChartBand[] = [];
    const lines: ChartLine[] = [];
    const splits = [] as { at: number; label: string }[];
    m.data.days.forEach((d, k) => {
      const x0 = candles.length;
      d.c.forEach((r) => candles.push(toCandle(r)));
      const x1 = candles.length - 1;
      bands.push({ from: d.lv.bc, to: d.lv.tc, tone: "cpr", x0, x1 });
      lines.push({ price: d.lv.tc, label: "TC", tone: "cpr", x0, x1 },
                 { price: d.lv.bc, label: "BC", tone: "cpr", x0, x1 },
                 { price: d.lv.r1, label: "R1", tone: "res", dash: true, x0, x1 },
                 { price: d.lv.s1, label: "S1", tone: "sup", dash: true, x0, x1 });
      splits.push({ at: x0, label: `Day ${k + 1} · ${d.date.slice(5)}` });
    });
    return { candles, bands, lines, splits };
  }, [m.data]);
  if (m.error || !m.data || !built) return <Loading error={m.error} />;
  return (
    <ChartFrame caption={<><span className="font-semibold text-brand-text">Real data · {m.data.sym} · 15-minute candles.</span> {caption}</>}>
      <CandleChart candles={built.candles} bands={built.bands} lines={built.lines} splits={built.splits} height={340} />
      <div className="mt-2 grid gap-1 sm:grid-cols-2 text-xs">
        {m.data.days.map((d, k) => (
          <div key={d.date} className="flex gap-2">
            <span className="text-brand-mute w-12 shrink-0">Day {k + 1}</span>
            <span className="font-medium">
              CPR {d.lv.width_pct.toFixed(2)}% wide{k > 0 ? ` · ${RELATION_LABEL[d.relation]}` : ""}
            </span>
          </div>
        ))}
      </div>
    </ChartFrame>
  );
}

/** A drawn, made-up figure. Always labelled as such. */
export function FigChart({ spec }: { spec: FigSpec }) {
  const candles: ChartCandle[] = spec.candles.map(([o, hh, l, c], i) => ({ o, h: hh, l, c, v: spec.volume?.[i] }));
  return (
    <ChartFrame caption={<><span className="font-semibold text-brand-text">Drawn example (made-up prices).</span> {spec.caption}</>}>
      <div className="max-w-2xl mx-auto">
        <CandleChart
          candles={candles}
          inset={candles.length <= 4 ? 1.5 : candles.length <= 8 ? 1 : 0.5}
          height={spec.height ?? 260}
          volume={!!spec.volume}
          lines={(spec.lines ?? []).map((l) => ({ price: l.price, label: l.label, tone: l.tone ?? "note", pin: true }))}
          bands={(spec.bands ?? []).map((b) => ({ from: b.from, to: b.to, label: b.label, tone: b.tone ?? "cpr" }))}
          marks={(spec.marks ?? []).map((mk) => ({ ...mk }))}
          xLabels={Object.entries(spec.labels ?? {}).map(([i, text]) => ({ i: Number(i), text }))}
        />
      </div>
    </ChartFrame>
  );
}
