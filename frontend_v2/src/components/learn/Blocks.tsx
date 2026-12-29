// -----------------------------------------------------------------------------
// Renders lesson content blocks (learn/types.ts) — prose, callouts, tables,
// figures, real-data charts, inline quizzes, written answers, calculators and
// the tables computed from the course's own data build.
// -----------------------------------------------------------------------------
import { Fragment, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Block, DataTable, NoteKind, Question } from "../../learn/types";
import { useIndex } from "../../learn/data";
import { DailyChart, DayExample, FigChart, Loading, MultiChart } from "./DayChart";
import { CostCalc, CprCalc, ExpectancyCalc, RoomCalc, SizeCalc } from "./Calculators";
import { MarkExercise, ScreenSketch } from "./MarkExercise";
import { nowIso, updateLearn, useLearn } from "../../lib/learnStore";
import { recordAnswer } from "../../lib/learnProgress";

// ---- Inline markdown-lite: **bold**, *italic*, `code`, [text](url) ---------------

export function Md({ text }: { text: string }): JSX.Element {
  const parts = text.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g);
  return (
    <>
      {parts.map((s, i) => {
        if (s.startsWith("**")) return <strong key={i} className="font-semibold text-brand-text">{s.slice(2, -2)}</strong>;
        if (s.startsWith("`")) return <code key={i} className="px-1 py-px rounded bg-brand-soft ring-1 ring-brand-border text-[0.92em]">{s.slice(1, -1)}</code>;
        if (s.startsWith("*")) return <em key={i}>{s.slice(1, -1)}</em>;
        const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(s);
        if (link && link[2]!.startsWith("/")) {
          return <Link key={i} to={link[2]!} className="text-brand-accent underline underline-offset-2">{link[1]}</Link>;
        }
        if (link) {
          return <a key={i} href={link[2]} target="_blank" rel="noreferrer"
                    className="text-brand-accent underline underline-offset-2">{link[1]}</a>;
        }
        return <Fragment key={i}>{s}</Fragment>;
      })}
    </>
  );
}

const NOTE: Record<NoteKind, { label: string; cls: string }> = {
  fact: { label: "Fact", cls: "bg-teal-50 ring-teal-200 text-teal-900" },
  practice: { label: "Common trader practice", cls: "bg-amber-50 ring-amber-200 text-amber-900" },
  test: { label: "Tested on our data", cls: "bg-violet-50 ring-violet-200 text-violet-900" },
  warn: { label: "Risk", cls: "bg-rose-50 ring-rose-200 text-rose-900" },
  tip: { label: "Tip", cls: "bg-sky-50 ring-sky-200 text-sky-900" },
  key: { label: "Key idea", cls: "bg-brand-soft ring-brand-border text-brand-text" },
  example: { label: "Worked example", cls: "bg-white ring-brand-border text-brand-text" },
};

function Paragraphs({ md }: { md: string }) {
  return (
    <>
      {md.split("\n\n").map((para, i) => (
        <p key={i} className={i ? "mt-2" : ""}>
          {para.split("\n").map((line, k) => (
            <Fragment key={k}>{k > 0 && <br />}<Md text={line} /></Fragment>
          ))}
        </p>
      ))}
    </>
  );
}

export function Note({ kind, title, children }: { kind: NoteKind; title?: string; children: ReactNode }) {
  const n = NOTE[kind];
  return (
    <aside className={`my-4 rounded-xl ring-1 px-4 py-3 text-sm leading-relaxed ${n.cls}`}>
      <div className="text-[10px] font-bold uppercase tracking-widest opacity-70">{n.label}</div>
      {title && <div className="font-semibold mt-0.5">{title}</div>}
      <div className="mt-1">{children}</div>
    </aside>
  );
}

// ---- Quiz ------------------------------------------------------------------------

/**
 * One multiple-choice question with instant feedback. Every answer is stored;
 * a miss schedules the question for review (1, 3, 7 days).
 */
export function QuizCard({ q, number, onAnswered }: {
  q: Question; number?: number; onAnswered?: (ok: boolean) => void;
}) {
  const [picked, setPicked] = useState<number | null>(null);
  const done = picked !== null;
  const choose = (i: number) => {
    if (done) return;
    setPicked(i);
    const ok = i === q.answer;
    const now = nowIso();
    updateLearn((s) => ({ ...s, quiz: { ...s.quiz, [q.id]: recordAnswer(s.quiz[q.id], ok, now) } }));
    onAnswered?.(ok);
  };
  return (
    <div className="my-4 rounded-2xl bg-brand-panel ring-1 ring-brand-border shadow-card p-4">
      <div className="text-[10px] font-bold uppercase tracking-widest text-brand-mute">
        {number ? `Question ${number}` : "Quick check"}{q.critical ? " · must-know" : ""}
      </div>
      <div className="mt-1 font-medium text-sm leading-relaxed"><Md text={q.q} /></div>
      {q.fig && <FigChart spec={q.fig} />}
      <div className="mt-3 grid gap-2">
        {q.options.map((opt, i) => {
          const isAns = i === q.answer;
          const cls = !done
            ? "bg-brand-soft ring-brand-border hover:ring-teal-600 hover:bg-white"
            : isAns ? "bg-teal-50 ring-teal-500 text-teal-900"
            : i === picked ? "bg-rose-50 ring-rose-400 text-rose-900"
            : "bg-brand-soft ring-brand-border opacity-60";
          return (
            <button key={i} type="button" onClick={() => choose(i)} disabled={done}
                    className={`text-left px-3 py-2 rounded-xl ring-1 text-sm transition-colors ${cls}`}>
              <span className="font-semibold mr-2">{String.fromCharCode(65 + i)}.</span>
              <Md text={opt} />
              {done && isAns && <span className="ml-2 text-xs font-semibold">✓ correct</span>}
              {done && i === picked && !isAns && <span className="ml-2 text-xs font-semibold">✗ your answer</span>}
            </button>
          );
        })}
      </div>
      {done && (
        <div className={`mt-3 text-sm leading-relaxed rounded-xl px-3 py-2 ring-1 ${
          picked === q.answer ? "bg-teal-50 ring-teal-200" : "bg-amber-50 ring-amber-200"}`}>
          <span className="font-semibold">{picked === q.answer ? "Right. " : "Not quite. "}</span>
          <Md text={q.why} />
          {picked !== q.answer && (
            <div className="mt-1 text-xs text-brand-mute">This one will come back in your review queue tomorrow.</div>
          )}
        </div>
      )}
    </div>
  );
}

// ---- Written answer with a model answer ---------------------------------------------

function Explain({ id, prompt, model }: { id: string; prompt: string; model: string }) {
  const saved = useLearn().explain[id];
  const [text, setText] = useState(saved?.text ?? "");
  const [open, setOpen] = useState(!!saved?.rating);
  const save = (rating?: 1 | 2 | 3) =>
    updateLearn((s) => ({ ...s, explain: { ...s.explain, [id]: { text, rating: rating ?? s.explain[id]?.rating, at: nowIso() } } }));
  return (
    <div className="my-4 rounded-2xl bg-brand-panel ring-1 ring-brand-border shadow-card p-4">
      <div className="text-[10px] font-bold uppercase tracking-widest text-brand-mute">Explain it in your own words</div>
      <div className="mt-1 font-medium text-sm leading-relaxed"><Md text={prompt} /></div>
      <textarea value={text} onChange={(e) => setText(e.target.value)} onBlur={() => save()}
                rows={4} placeholder="Write your answer before opening the model answer…"
                className="mt-3 w-full rounded-xl ring-1 ring-brand-border bg-brand-soft px-3 py-2 text-sm
                           focus:outline-none focus:ring-2 focus:ring-teal-600/50" />
      {!open ? (
        <button type="button" disabled={text.trim().length < 15}
                onClick={() => { save(); setOpen(true); }}
                className="mt-2 px-3 py-1.5 rounded-lg text-xs font-semibold bg-teal-700 text-white
                           disabled:opacity-40 disabled:cursor-not-allowed">
          Compare with the model answer
        </button>
      ) : (
        <>
          <div className="mt-3 rounded-xl bg-teal-50 ring-1 ring-teal-200 px-3 py-2 text-sm leading-relaxed">
            <div className="text-[10px] font-bold uppercase tracking-widest text-teal-800/70">Model answer</div>
            <Paragraphs md={model} />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
            <span className="text-brand-mute">How close were you?</span>
            {([[1, "Missed it"], [2, "Partly"], [3, "Got it"]] as const).map(([r, label]) => (
              <button key={r} type="button" onClick={() => save(r)}
                      className={`px-2.5 py-1 rounded-lg ring-1 font-semibold ${saved?.rating === r
                        ? "bg-teal-700 text-white ring-teal-700" : "bg-brand-soft ring-brand-border"}`}>
                {label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function Reveal({ title, md }: { title: string; md: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="my-4 rounded-xl ring-1 ring-brand-border bg-brand-soft">
      <button type="button" onClick={() => setOpen((o) => !o)}
              className="w-full text-left px-4 py-2.5 text-sm font-semibold flex justify-between gap-3">
        <span><Md text={title} /></span>
        <span className="text-brand-mute shrink-0">{open ? "Hide" : "Think first, then open"}</span>
      </button>
      {open && <div className="px-4 pb-3 text-sm leading-relaxed"><Paragraphs md={md} /></div>}
    </div>
  );
}

// ---- Tables ---------------------------------------------------------------------------

export function SimpleTable({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return (
    <div className="my-4 overflow-x-auto rounded-xl ring-1 ring-brand-border bg-brand-panel">
      <table className="w-full text-sm">
        <thead>
          <tr className="bg-brand-soft text-left text-[11px] uppercase tracking-wide text-brand-mute">
            {head.map((x, hi) => <th key={hi} className="px-3 py-2 font-semibold align-bottom leading-snug">{x}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-brand-border align-top">
              {r.map((c, k) => (
                <td key={k} className={`px-3 py-2 leading-relaxed ${k === 0 ? "font-medium" : ""} ${typeof c === "number" ? "tabular-nums" : ""}`}>
                  {typeof c === "number" ? c.toLocaleString("en-IN") : <Md text={c} />}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const KIND_NAME: Record<string, string> = {
  tc_retest: "TC / BC retest", cpr_break: "Break out of the CPR", r1_break: "R1 / S1 breakout",
  r1_reject: "R1 / S1 rejection (counter-trend)",
};
const PATTERN_NAME: Record<string, string> = {
  hammer: "Hammer", shooting_star: "Shooting star", bull_engulfing: "Bullish engulfing",
  bear_engulfing: "Bearish engulfing",
};

function DataBlock({ table, caption }: { table: DataTable; caption: string }) {
  const ix = useIndex();
  if (!ix.data) return <Loading error={ix.error} what="table" />;
  const d = ix.data;
  const signed = (x?: number) => (x === undefined ? "–" : `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(2)}R`);
  const pct = (x?: number) => (x === undefined ? "–" : `${x}%`);
  let head: string[] = [];
  let rows: (string | number)[][] = [];
  const ready = d.tables?.[table];
  if (ready) {
    head = ready.head;
    rows = ready.rows;
  } else if (table === "study_fixed" || table === "study_own") {
    head = ["CPR width", "Stock-days", "Day's range vs normal", "Trend days", "Closed beyond R1 or S1", "Touched the pivot"];
    rows = (table === "study_fixed" ? d.study.fixed : d.study.own).map((r) => [
      cap(r.group), r.days, `${r.rel_range.toFixed(2)}×`, pct(r.trend_days), pct(r.closed_beyond_r1s1), pct(r.touched_pivot),
    ]);
  } else if (table === "patterns") {
    head = ["Pattern", "Where", "Count", "Reached +1R first", "Stopped out first", "Neither in an hour"];
    rows = d.patterns.map((r) => [PATTERN_NAME[r.pattern] ?? r.pattern,
      r.at_level ? "At a level" : "Mid-air", r.count, pct(r.worked), pct(r.failed), pct(r.neither)]);
  } else {
    head = ["Group", "Trades", "Win rate", "Per trade, before costs", "Costs", "Per trade, after costs", "Typical stop"];
    const none = { trades: 0 };
    const line = (name: string, b: (typeof d.backtest)["all"] = none): (string | number)[] => [
      name, b.trades, pct(b.win_pct), signed(b.avg_r),
      b.avg_cost_r === undefined ? "–" : `${b.avg_cost_r.toFixed(2)}R`, signed(b.avg_r_net),
      b.median_risk_pct === undefined ? "–" : `${b.median_risk_pct}%`,
    ];
    if (table === "backtest_grade") {
      rows = [
        line("A — everything lines up", d.backtest.by_grade.A),
        line("B — rules met, not ideal", d.backtest.by_grade.B),
        line("C — fails the checklist", d.backtest.by_grade.C),
        line("Every trigger", d.backtest.all),
      ];
    } else if (table === "backtest_kind") {
      rows = Object.entries(d.backtest.by_kind).map(([k, b]) => line(KIND_NAME[k] ?? k, b));
    } else {
      rows = [
        line("A and B, stop closer than 0.4%", d.backtest.ab_tight_stop),
        line("A and B, stop 0.4% or wider", d.backtest.ab_wider_stop),
        line("A and B, longs", d.backtest.ab_long),
        line("A and B, shorts", d.backtest.ab_short),
      ];
    }
  }
  return (
    <figure className="my-4">
      <SimpleTable head={head} rows={rows} />
      <figcaption className="text-xs text-brand-mute leading-relaxed">
        <span className="font-semibold text-brand-text">Our data: </span>
        {d.source.stocks} large NSE stocks, {d.source.first} to {d.source.last} ({d.source.stock_days.toLocaleString("en-IN")} stock-days,
        5-minute candles from Yahoo Finance). {caption}
      </figcaption>
    </figure>
  );
}

// ---- Renderer -------------------------------------------------------------------------

export function Blocks({ blocks }: { blocks: Block[] }) {
  return (
    <div className="text-[15px] leading-7 text-brand-text/90">
      {blocks.map((b, i) => <BlockView key={i} b={b} />)}
    </div>
  );
}

function BlockView({ b }: { b: Block }) {
  switch (b.t) {
    case "p": return <p className="my-3"><Md text={b.md} /></p>;
    case "h": return <h3 className="font-display font-semibold text-xl mt-8 mb-2 text-brand-text">{b.text}</h3>;
    case "ul": return <ul className="my-3 ml-5 list-disc space-y-1.5">{b.items.map((x, i) => <li key={i}><Md text={x} /></li>)}</ul>;
    case "ol": return <ol className="my-3 ml-5 list-decimal space-y-1.5">{b.items.map((x, i) => <li key={i}><Md text={x} /></li>)}</ol>;
    case "note": return <Note kind={b.kind} title={b.title}><Paragraphs md={b.md} /></Note>;
    case "table": return <SimpleTable head={b.head} rows={b.rows} />;
    case "fig": return <FigChart spec={b.spec} />;
    case "day": return <DayExample ex={b.ex} opts={b.opts} />;
    case "multi": return <MultiChart ex={b.ex} caption={b.caption} />;
    case "daily": return <DailyChart ex={b.ex} caption={b.caption} show={b.show} />;
    case "quiz": return <QuizCard q={b.q} />;
    case "reveal": return <Reveal title={b.title} md={b.md} />;
    case "explain": return <Explain id={b.id} prompt={b.prompt} model={b.model} />;
    case "calc":
      return b.kind === "cpr" ? <CprCalc /> : b.kind === "cost" ? <CostCalc />
        : b.kind === "size" ? <SizeCalc /> : b.kind === "room" ? <RoomCalc /> : <ExpectancyCalc />;
    case "data": return <DataBlock table={b.table} caption={b.caption} />;
    case "mark": return <MarkExercise ex={b.ex} fig={b.fig} opts={b.opts} />;
    case "screen": return <ScreenSketch spec={b.spec} />;
    case "cite":
      return (
        <div className="my-4 text-xs text-brand-mute">
          <span className="font-semibold">Sources: </span>
          {b.items.map((c, i) => (
            <Fragment key={c.url}>
              {i > 0 && " · "}
              <a href={c.url} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-brand-accent">{c.label}</a>
            </Fragment>
          ))}
        </div>
      );
  }
}
