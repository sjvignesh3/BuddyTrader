// -----------------------------------------------------------------------------
// Two lesson blocks that are not prose:
//   MarkExercise  click the price where something sits on a chart (a real
//                 example day or a drawn figure); graded against a price band.
//   ScreenSketch  a numbered sketch of a charting screen, explained underneath.
// -----------------------------------------------------------------------------
import { useState } from "react";
import CandleChart, { fmtPx, type ChartBand, type ChartCandle, type ChartLine, type ChartMark } from "./CandleChart";
import { ChartFrame, DayChart, DayFacts, Legend, Loading, StepBtn, DEFAULT_LAYERS } from "./DayChart";
import { Md } from "./Blocks";
import { useDay, useIndex } from "../../learn/data";
import type { FigSpec, MarkOpts, MarkTask, ScreenSpec } from "../../learn/types";

type Band = [number, number];
interface Answer { price: number; ok: boolean }

/** A click counts if it lands in the band, or within a quarter of its height either side. */
export function inZone(price: number, [lo, hi]: Band): boolean {
  const slack = (hi - lo) * 0.25;
  return price >= lo - slack && price <= hi + slack;
}

function resolve(task: MarkTask, zones?: Record<string, Band>): Band | null {
  const z = typeof task.zone === "string" ? zones?.[task.zone] : task.zone;
  return z ? [Math.min(z[0], z[1]), Math.max(z[0], z[1])] : null;
}

export function MarkExercise({ ex, fig, opts }: { ex?: string; fig?: FigSpec; opts: MarkOpts }) {
  const index = useIndex();
  const ref = ex ? index.data?.examples[ex] ?? null : null;
  const day = useDay(ref?.day ?? null);
  const [answers, setAnswers] = useState<Answer[]>([]);
  const [showRest, setShowRest] = useState(false);

  if (ex) {
    if (index.error || day.error) return <Loading error={index.error ?? day.error} />;
    if (index.data && !ref) return <Loading error={`example "${ex}" is missing from the data build`} />;
    if (!day.data || !ref) return <Loading error={null} />;
  }

  const tasks = opts.tasks;
  const zones = tasks.map((t) => resolve(t, ref?.zones));
  const current = answers.length < tasks.length ? answers.length : -1;
  const done = current < 0;
  const score = answers.filter((a) => a.ok).length;

  const pick = (price: number) => {
    if (done) return;
    const z = zones[current];
    if (!z) return;
    setAnswers((a) => [...a, { price, ok: inZone(price, z) }]);
  };

  // Bands and lines for everything already answered.
  const bands: ChartBand[] = [];
  const lines: ChartLine[] = [];
  answers.forEach((a, k) => {
    const z = zones[k];
    if (z) bands.push({ from: z[0], to: z[1], tone: k % 2 ? "target" : "stop", label: tasks[k]!.label });
    lines.push({ price: a.price, label: `Click ${k + 1}`, tone: "note", dash: true, pin: true });
  });

  let chart: JSX.Element;
  if (ex && day.data && ref) {
    const all = ref.marks ?? [];
    const last = all[Math.min(opts.uptoMark ?? all.length - 1, all.length - 1)] ?? day.data.c.length - 1;
    const upto = showRest ? day.data.c.length : Math.min(day.data.c.length, last + 1);
    // Marked candles are often next to each other, so the chart carries numbers (alternating sides when crowded)
    // and the wording sits in a key under it.
    const shown = all.filter((i) => i < upto);
    const base: "above" | "below" = (ref.dir ?? 1) > 0 ? "above" : "below";
    const flip = { above: "below", below: "above" } as const;
    const sides: ("above" | "below")[] = [];
    shown.forEach((i, k) => {
      const prev = sides[k - 1];
      sides.push(prev && i - shown[k - 1]! <= 3 ? flip[prev] : base);
    });
    const marks: ChartMark[] = shown.map((i, k) => ({ i, text: String(k + 1), pos: sides[k]!, tone: "note" }));
    const key = shown.map((i, k) => `**${k + 1}** ${day.data!.c[i]?.[0] ?? ""} ${opts.markLabels?.[k] ?? "marked candle"}`).join("  ·  ");
    const layers = opts.layers ?? DEFAULT_LAYERS;
    chart = (
      <>
        <Legend layers={layers} />
        <DayChart day={day.data} upto={upto} layers={layers} noPrev marks={marks} extraLines={lines} extraBands={bands}
                  onPick={done ? undefined : (price) => pick(price)} pickLabel="Click the price" room={0.3} />
        {key && <p className="mt-1 text-xs text-brand-muted"><Md text={key} /></p>}
        <div className="mt-2"><DayFacts day={day.data} at={day.data.c[Math.max(0, upto - 1)]?.[4]} /></div>
      </>
    );
  } else if (fig) {
    const candles: ChartCandle[] = fig.candles.map(([o, hh, l, c], i) => ({ o, h: hh, l, c, v: fig.volume?.[i] }));
    chart = (
      <div className="max-w-2xl mx-auto">
        <CandleChart
          candles={candles} inset={candles.length <= 8 ? 1 : 0.5} height={fig.height ?? 300} volume={!!fig.volume}
          lines={[...(fig.lines ?? []).map((l) => ({ price: l.price, label: l.label, tone: l.tone ?? ("note" as const), pin: true })), ...lines]}
          bands={[...(fig.bands ?? []).map((b) => ({ from: b.from, to: b.to, label: b.label, tone: b.tone ?? ("cpr" as const) })), ...bands]}
          marks={(fig.marks ?? []).map((mk) => ({ ...mk }))}
          xLabels={Object.entries(fig.labels ?? {}).map(([i, text]) => ({ i: Number(i), text }))}
          onPick={done ? undefined : (price) => pick(price)} pickLabel="Click the price" room={0.3}
        />
      </div>
    );
  } else {
    return <Loading error="this exercise has no chart" />;
  }

  return (
    <ChartFrame caption={<><span className="font-semibold text-brand-text">
      {ex ? "Real data · exercise." : "Drawn example (made-up prices) · exercise."}</span> {opts.caption}</>}>
      <div className="mb-2 rounded-xl bg-indigo-50 ring-1 ring-indigo-200 text-indigo-950 px-3 py-2 text-sm">
        {done ? (
          <span className="font-semibold">Done: {score} of {tasks.length} inside the zone.</span>
        ) : (
          <>
            <span className="font-semibold">Task {current + 1} of {tasks.length}. </span>
            <Md text={tasks[current]!.prompt} />
            <span className="block mt-0.5 text-xs opacity-80">Click (or tap) the chart at that price. Your first click is the one that counts.</span>
          </>
        )}
      </div>
      {chart}
      {answers.length > 0 && (
        <ol className="mt-3 space-y-2 text-sm">
          {answers.map((a, k) => {
            const z = zones[k];
            return (
              <li key={k} className={`rounded-xl px-3 py-2 ring-1 ${a.ok ? "bg-teal-50 ring-teal-200 text-teal-950" : "bg-amber-50 ring-amber-200 text-amber-950"}`}>
                <div className="font-semibold">
                  {a.ok ? "Inside the zone." : "Outside the zone."} You clicked {fmtPx(a.price)}
                  {z && <>; {tasks[k]!.label.toLowerCase()}: {fmtPx(z[0])} to {fmtPx(z[1])}</>}.
                </div>
                <div className="mt-0.5 leading-relaxed"><Md text={tasks[k]!.why} /></div>
              </li>
            );
          })}
        </ol>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
        {done && ex && !showRest && <StepBtn primary onClick={() => setShowRest(true)}>Show what happened next</StepBtn>}
        {answers.length > 0 && (
          <StepBtn onClick={() => { setAnswers([]); setShowRest(false); }}>Start again</StepBtn>
        )}
      </div>
      {showRest && opts.after && <p className="mt-2 text-sm leading-relaxed"><Md text={opts.after} /></p>}
    </ChartFrame>
  );
}

// ---- Screen sketch ----------------------------------------------------------------

/** Where each numbered region sits in the sketch (viewBox 720 × 400). */
const SPOT: Record<number, [number, number]> = {
  1: [54, 20], 2: [176, 20], 3: [252, 20], 4: [366, 20], 5: [452, 20],
  6: [18, 150], 7: [52, 62], 8: [535, 204], 9: [484, 301], 10: [24, 358], 11: [640, 150],
};

export function ScreenSketch({ spec }: { spec: ScreenSpec }) {
  const box = "fill-white stroke-[#cfc9b8]";
  const txt = "fill-[#6b6658] text-[11px]";
  const candles: [number, number, number, number][] = [
    [215, 232, 205, 222], [222, 226, 196, 200], [200, 214, 188, 192], [192, 204, 170, 176], [176, 198, 172, 194],
    [194, 196, 160, 164], [164, 172, 142, 148], [148, 166, 144, 162], [162, 164, 128, 132], [132, 140, 112, 118],
    [118, 136, 114, 130], [130, 134, 104, 108],
  ];
  return (
    <ChartFrame caption={<><span className="font-semibold text-brand-text">A sketch, not a screenshot.</span> {spec.caption}</>}>
      <div className="overflow-x-auto">
        <svg viewBox="0 0 720 400" className="w-full" style={{ minWidth: 520 }} role="img" aria-label="Sketch of a charting screen with numbered regions">
          <rect x="1" y="1" width="718" height="398" rx="10" className="fill-[#f7f4ec] stroke-[#cfc9b8]" />
          {/* top toolbar */}
          <rect x="1" y="1" width="718" height="38" rx="10" className={box} />
          {[[40, 112, "RELIANCE"], [162, 66, "5m"], [238, 104, "Indicators"], [352, 76, "Alert"], [438, 84, "Replay"]].map(([x, w, t]) => (
            <g key={String(t)}>
              <rect x={Number(x)} y="9" width={Number(w)} height="22" rx="5" className="fill-[#f1eee4] stroke-[#cfc9b8]" />
              <text x={Number(x) + 30} y="24" className={txt}>{t}</text>
            </g>
          ))}
          {/* left drawing toolbar */}
          <rect x="1" y="39" width="36" height="300" className={box} />
          {[62, 92, 122, 182, 212, 242].map((y) => <rect key={y} x="10" y={y} width="18" height="18" rx="4" className="fill-[#f1eee4] stroke-[#cfc9b8]" />)}
          {/* chart area */}
          <rect x="37" y="39" width="470" height="250" className="fill-white stroke-[#cfc9b8]" />
          <text x="70" y="58" className={txt}>RELIANCE · 5 · NSE   O 1,412.0  H 1,415.5  L 1,410.2  C 1,414.8  +2.8 (+0.20%)</text>
          <text x="70" y="74" className={txt}>Vol 182K    VWAP 1,409.6    EMA 20 1,411.3</text>
          <rect x="37" y="176" width="470" height="14" className="fill-indigo-100" />
          <line x1="37" x2="507" y1="120" y2="120" stroke="#be123c" strokeDasharray="4 3" />
          <line x1="37" x2="507" y1="236" y2="236" stroke="#0f766e" strokeDasharray="4 3" />
          {candles.map(([o, h, l, c], i) => {
            const x = 70 + i * 34;
            const up = c < o;
            return (
              <g key={i} stroke={up ? "#0f766e" : "#be123c"} fill={up ? "#0f766e" : "#be123c"}>
                <line x1={x} x2={x} y1={h < l ? h : l} y2={h < l ? l : h} />
                <rect x={x - 6} y={Math.min(o, c)} width="12" height={Math.max(2, Math.abs(o - c))} />
              </g>
            );
          })}
          {candles.map((_, i) => (
            <rect key={i} x={64 + i * 34} y={280 - 6 - (i * 7) % 22} width="12" height={6 + (i * 7) % 22} className="fill-[#d9d4c4]" />
          ))}
          {/* price scale */}
          <rect x="507" y="39" width="56" height="250" className={box} />
          {[70, 120, 170, 236].map((y, i) => <text key={y} x="535" y={y + 4} textAnchor="middle" className={txt}>{["1,420", "1,415", "1,410", "1,405"][i]}</text>)}
          <rect x="509" y="129" width="52" height="16" rx="3" className="fill-teal-700" />
          <text x="535" y="141" textAnchor="middle" className="fill-white text-[11px] font-semibold">1,414.8</text>
          {/* time axis */}
          <rect x="37" y="289" width="526" height="24" className={box} />
          {["09:15", "10:00", "11:00", "12:00"].map((t, i) => <text key={t} x={72 + i * 120} y="305" className={txt}>{t}</text>)}
          <text x="556" y="305" textAnchor="end" className={txt}>UTC+5:30</text>
          {/* bottom panel */}
          <rect x="1" y="339" width="562" height="60" className={box} />
          <text x="48" y="362" className={txt}>Bottom panel   ·   trading   ·   positions   ·   orders</text>
          {/* right sidebar */}
          <rect x="563" y="39" width="156" height="360" className={box} />
          {["RELIANCE", "HDFCBANK", "INFY", "NIFTY"].map((t, i) => <text key={t} x="575" y={66 + i * 20} className={txt}>{t}</text>)}
          {/* numbered pins */}
          {spec.parts.map((pt) => {
            const at = SPOT[pt.n];
            if (!at) return null;
            return (
              <g key={pt.n}>
                <circle cx={at[0]} cy={at[1]} r="10" className="fill-indigo-600" />
                <text x={at[0]} y={at[1] + 4} textAnchor="middle" className="fill-white text-[11px] font-bold">{pt.n}</text>
              </g>
            );
          })}
        </svg>
      </div>
      <ol className="mt-3 grid gap-x-6 gap-y-1.5 sm:grid-cols-2 text-sm">
        {spec.parts.map((pt) => (
          <li key={pt.n} className="flex gap-2">
            <span className="shrink-0 w-5 h-5 rounded-full bg-indigo-600 text-white text-[11px] font-bold grid place-items-center mt-0.5">{pt.n}</span>
            <span><span className="font-semibold text-brand-text">{pt.name}.</span> <Md text={pt.what} /></span>
          </li>
        ))}
      </ol>
    </ChartFrame>
  );
}
