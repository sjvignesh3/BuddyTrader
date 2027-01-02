// -----------------------------------------------------------------------------
// Intraday tools — one stock's plan for the day.
//
// Top to bottom, in the order you use it:
//   what to note      width, relation, weekly and monthly side, ADR, NR7 …
//   look at first     the best card of each side, with its shortlist score
//   after the open    type the open (and the first 15 minutes) to see what is in play
//   the trade cards   one per setup and side. Closed, a card shows its numbers,
//                     a stop-to-target bar and how many checks pass. Open, it
//                     has tabs: the plan, the path, the checks, the track
//                     record, and the signal candle (the final verdict).
//   the level map     every level to scale, with the selected trade drawn on it
//
// Nothing here decides anything: it only shows what lib/intraday works out.
// Everything is computed here, in the browser, from lib/intraday/engine.ts.
// -----------------------------------------------------------------------------
import { useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useIndex } from "../../learn/data";
import type { DataStatus } from "../../lib/intraday/board";
import {
  evaluate, first15Read, openRead, type Card, type Evaluation, type HLC, type IntradaySettings,
  type StockContext, type StockPlan,
} from "../../lib/intraday/engine";
import { newId, type JournalTrade } from "../../lib/intraday/journal";
import {
  CHECKS, CHECK_ORDER, OPEN_ZONES, OPEN_ZONE_LABEL, RULES, SETUPS, type CheckId, type Checks, type OpenZone, type Tri,
} from "../../lib/intraday/rules";
import { scoreCard, type CardScore } from "../../lib/intraday/shortlist";
import {
  EMPTY_SIGNAL, dayNote, first15Of, nowIso, setDayNote, updateIntraday, useIntraday, type SignalDraft, type TypedHistory,
} from "../../lib/intraday/store";
import { LevelMap, type LiveMark } from "./LevelMap";
import { CheckCount, FactorList, GradeProgress, ScoreMeter, TradeBar } from "./meters";
import {
  Callout, DirTag, Field, GradePill, LessonLink, Panel, Row, Stat, StatusPill, TriMark, TriToggle,
  btnGhost, btnPrimary, btnSmall, inr, niceDate, pct, px, signedR, toNum,
} from "./ui";

// ---- course track record ----------------------------------------------------------

interface TrackRow { trades: number; win_pct: number; avg_r: number; avg_r_net: number; target_pct: number; stop_pct: number }
interface Track { by_kind?: Record<string, TrackRow>; by_grade?: Record<string, TrackRow> }

function useTrack(): Track | null {
  const { data } = useIndex();
  return ((data as unknown as { backtest?: Track } | null)?.backtest) ?? null;
}

/** The course's results for a setup and a grade, as a small table. */
function TrackTable({ rows }: { rows: { label: string; row: TrackRow | undefined }[] }) {
  const have = rows.filter((r): r is { label: string; row: TrackRow } => !!r.row);
  if (!have.length) return <p className="text-sm text-brand-mute">The course's results could not be loaded.</p>;
  const bar = (v: number, cls: string) => (
    <span className="inline-flex items-center gap-1.5">
      <span className="inline-block w-12 h-1.5 rounded-full bg-brand-border overflow-hidden align-middle"><span className={`block h-full ${cls}`} style={{ width: `${Math.min(100, v)}%` }} /></span>
      {v.toFixed(0)}%
    </span>
  );
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px] tabular-nums min-w-[30rem]">
        <thead>
          <tr className="text-left text-[10px] uppercase tracking-wide text-brand-mute">
            <th className="py-1 pr-3 font-semibold" />
            <th className="py-1 pr-3 font-semibold text-right">Trades</th>
            <th className="py-1 pr-3 font-semibold">Winners</th>
            <th className="py-1 pr-3 font-semibold">Target reached</th>
            <th className="py-1 pr-3 font-semibold">Stopped</th>
            <th className="py-1 pr-3 font-semibold text-right">Before costs</th>
            <th className="py-1 font-semibold text-right">After costs</th>
          </tr>
        </thead>
        <tbody>
          {have.map(({ label, row }) => (
            <tr key={label} className="border-t border-brand-border/60">
              <td className="py-1.5 pr-3 font-medium">{label}</td>
              <td className="py-1.5 pr-3 text-right">{row.trades}</td>
              <td className="py-1.5 pr-3">{bar(row.win_pct, "bg-teal-600")}</td>
              <td className="py-1.5 pr-3">{bar(row.target_pct, "bg-teal-600")}</td>
              <td className="py-1.5 pr-3">{bar(row.stop_pct, "bg-rose-500")}</td>
              <td className={`py-1.5 pr-3 text-right ${row.avg_r >= 0 ? "text-teal-700" : "text-rose-600"}`}>{signedR(row.avg_r)}</td>
              <td className={`py-1.5 text-right font-semibold ${row.avg_r_net >= 0 ? "text-teal-700" : "text-rose-600"}`}>{signedR(row.avg_r_net)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---- pieces -----------------------------------------------------------------------

function Refs({ items, empty }: { items: { label: string; price: number; distPct: number }[]; empty: string }) {
  if (!items.length) return <span className="text-brand-mute">{empty}</span>;
  return (
    <ul className="space-y-0.5">
      {items.map((l) => (
        <li key={`${l.label}${l.price}`} className="tabular-nums">
          <span className="font-medium">{l.label}</span> {px(l.price)} <span className="text-brand-mute">({pct(l.distPct)} away)</span>
        </li>
      ))}
    </ul>
  );
}

function CheckList({ checks, ids, ctxHow }: { checks: Checks; ids: CheckId[]; ctxHow?: (id: CheckId) => string | null }) {
  return (
    <ul className="divide-y divide-brand-border/60">
      {ids.map((id) => (
        <li key={id} className="flex items-start gap-2 py-1.5 text-[13px]">
          <span className="w-4 text-center shrink-0"><TriMark value={checks[id]} /></span>
          <span className="min-w-0 flex-1">
            {CHECKS[id].label}
            {checks[id] == null && ctxHow?.(id) && <span className="block text-[11px] text-brand-mute">{ctxHow(id)}</span>}
          </span>
          <LessonLink id={CHECKS[id].lesson} />
        </li>
      ))}
    </ul>
  );
}

function howFor(card: Card, ctx: StockContext) {
  return (id: CheckId): string | null => {
    const def = CHECKS[id];
    if (def.how) {
      return def.how({ setup: SETUPS[card.setup], dir: card.dir, lv: ctx.lv, wk: ctx.wk, mo: ctx.mo, close: card.level,
                       rr: 0, time: null, vwapOk: null, emaOk: null, volOk: null });
    }
    if (id === "weekly_with" || id === "weekly_ok") return ctx.wk ? "Depends on which side of the weekly CPR the candle closes." : "Weekly CPR is not known yet.";
    if (id === "monthly_ok") return ctx.mo ? "Depends on which side of the monthly CPR the candle closes." : "Monthly CPR is not known yet.";
    return null;
  };
}

// ---- the live part of a card ----------------------------------------------------------

/** The plan worked out from a typed signal candle. Null until a close is typed. */
function evalDraft(ctx: StockContext, card: Card, draft: SignalDraft, settings: IntradaySettings): Evaluation | null {
  const close = toNum(draft.close);
  if (!(Number.isFinite(close) && close > 0)) return null;
  return evaluate(ctx, card.setup, card.dir, {
    time: /^\d{2}:\d{2}$/.test(draft.time) ? draft.time : null, close,
    low: Number.isFinite(toNum(draft.low)) ? toNum(draft.low) : null,
    high: Number.isFinite(toNum(draft.high)) ? toNum(draft.high) : null,
    vwapOk: draft.vwapOk, emaOk: draft.emaOk, volOk: draft.volOk,
  }, settings);
}

function Verdict({ ev, card }: { ev: Evaluation; card: Card }) {
  const outside = card.window && ((ev.entry - card.window.near) * card.dir < -1e-9 || (card.window.far - ev.entry) * card.dir < -1e-9);
  const look = ev.verdict === "take" ? { box: "bg-teal-700/10 ring-teal-700/40", word: "text-teal-800", text: "Take it" }
    : ev.verdict === "wait" ? { box: "bg-amber-500/10 ring-amber-500/40", word: "text-amber-700", text: "Not yet" }
      : { box: "bg-rose-600/5 ring-rose-600/30", word: "text-rose-700", text: "Pass" };
  const open = ev.grade.pending.length;
  return (
    <div className={`rounded-xl ring-1 px-3 py-2.5 ${look.box}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className={`font-display text-xl font-bold ${look.word}`}>{look.text}</span>
        {ev.verdict === "take" && <GradePill grade={ev.grade.confirmed} />}
        {ev.verdict === "wait" && <span className="text-sm">{ev.grade.possible} is possible · {open} check{open === 1 ? "" : "s"} still open</span>}
        <span className="sm:ml-auto"><CheckCount checks={ev.checks} /></span>
      </div>
      <div className="mt-1 text-[13px] leading-relaxed text-brand-text/85">
        {ev.reasons.map((r) => <div key={r}>{r}</div>)}
        {ev.verdict === "pass" && ev.grade.possible === "C" && (
          <div>Failed: {CHECK_ORDER.filter((id) => ev.checks[id] === false).map((id) => CHECKS[id].label.toLowerCase()).join("; ")}.</div>
        )}
        {outside && card.window && (
          <div>This close is outside the valid closes the morning card gave ({px(card.window.near)} to {px(card.window.far)}).</div>
        )}
      </div>
    </div>
  );
}

function LiveCheck({ card, ctx, session, settings, draft }: {
  card: Card; ctx: StockContext; session: string; settings: IntradaySettings; draft: SignalDraft;
}) {
  const nav = useNavigate();
  const state = useIntraday();
  const set = (patch: Partial<SignalDraft>) =>
    setDayNote(session, ctx.sym, (n) => ({ ...n, signals: { ...n.signals, [card.key]: { ...draft, ...patch } } }));
  const close = toNum(draft.close);
  const ev = useMemo(() => evalDraft(ctx, card, draft, settings), [ctx, card, draft, settings]);
  const setup = SETUPS[card.setup];
  const needEnd = setup.stopNeedsCandle;
  const wrongSide = Number.isFinite(close) && (close - card.level) * card.dir <= 0;

  const log = () => {
    if (!ev) return;
    const now = nowIso();
    const t: JournalTrade = {
      id: newId("t"), mode: state.mode, date: session, sym: ctx.sym, dir: card.dir, setup: card.setup,
      plan: { entry: ev.entry, stop: ev.stop, target: ev.target, qty: ev.sizing.qty, rr: ev.rr,
              grade: ev.grade.confirmed, checks: ev.checks, window: card.window },
      legs: [{ id: newId("l"), kind: "in", time: draft.time, price: ev.entry, qty: ev.sizing.qty, reason: "entry", note: "" }],
      stops: [], mistakes: [], followed: null, notes: "", chartUrl: "", createdAt: now, updatedAt: now,
    };
    updateIntraday((s) => ({ ...s, journal: [...s.journal, t] }));
    nav(`/intraday/journal?open=${t.id}`);
  };

  return (
    <div>
      <p className="text-xs text-brand-mute">When the trigger happens, type the closed candle here. The plan is then worked out from its real close.</p>
      <div className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-2">
        <Field label="Candle time" type="time" value={draft.time} onChange={(v) => set({ time: v })} />
        <Field label="Close" value={draft.close} onChange={(v) => set({ close: v })} placeholder={px(card.window?.near ?? card.level)} />
        {needEnd && (card.dir > 0
          ? <Field label="Candle low" value={draft.low} onChange={(v) => set({ low: v })} />
          : <Field label="Candle high" value={draft.high} onChange={(v) => set({ high: v })} />)}
      </div>
      <div className="mt-2 grid sm:grid-cols-3 gap-2 text-xs">
        {([["vwapOk", `Closed ${card.dir > 0 ? "above" : "below"} VWAP?`], ["emaOk", `Closed ${card.dir > 0 ? "above" : "below"} the 20 EMA?`],
           ["volOk", `Relative volume ${setup.volMin.toFixed(1)}× or more?`]] as const).map(([k, label]) => (
          <div key={k} className="flex items-center justify-between gap-2 rounded-lg bg-brand-soft ring-1 ring-brand-border px-2.5 py-1.5">
            <span className="text-brand-mute">{label}</span>
            <TriToggle value={draft[k]} onChange={(v: Tri) => set({ [k]: v })} />
          </div>
        ))}
      </div>
      {wrongSide && (
        <div className="mt-2"><Callout tone="bad" title="That close has not crossed the level.">
          The candle must close {card.dir > 0 ? "above" : "below"} {card.levelName} ({px(card.level)}) for this setup.
        </Callout></div>
      )}
      {!ev && !wrongSide && <p className="mt-3 text-xs text-brand-mute">Type the close to see the verdict, the real stop and the quantity.</p>}
      {ev && !wrongSide && (
        <div className="mt-3 space-y-3">
          <Verdict ev={ev} card={card} />
          <TradeBar card={card} mark={ev.entry} />
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <Stat label="Entry" value={px(ev.entry)} />
            <Stat label="Stop" value={px(ev.stop)} tone="text-rose-600" sub={`${px(ev.risk)} a share · ${pct(ev.riskPct)}`} />
            <Stat label="Target" value={px(ev.target)} tone="text-teal-700" sub={`${px(ev.reward)} a share`} />
            <Stat label="Reward-to-risk" value={ev.rr.toFixed(2)} tone={ev.rr >= RULES.minRR ? "text-teal-700" : "text-rose-600"} />
            <Stat label="Quantity" value={ev.sizing.qty} sub={ev.sizing.limitedBy === "capital" ? "capped by your position limit" : `for ${inr(settings.riskRs)} risk`} />
            <Stat label="At risk" value={inr(ev.sizing.riskRs)} sub={`position ${inr(ev.sizing.positionValue)}`} />
            <Stat label="Charges" value={inr(ev.sizing.costTarget, 2)} sub={`${ev.sizing.costR.toFixed(2)}R of the risk`} />
            <Stat label="After charges" value={signedR(ev.sizing.netTargetR)} sub={`${signedR(ev.sizing.netStopR)} if stopped`} />
          </div>
          <div className="grid md:grid-cols-2 gap-4">
            <div>
              <div className="text-xs font-semibold mb-1 flex items-center gap-2">Checklist {ev.grade.pending.length > 0
                ? <span className="text-brand-mute font-normal">{ev.grade.possible} still possible, {ev.grade.pending.length} open</span>
                : <GradePill grade={ev.grade.confirmed} />}</div>
              <div className="mb-2"><GradeProgress checks={ev.checks} /></div>
              <CheckList checks={ev.checks} ids={CHECK_ORDER} />
            </div>
            <div>
              <div className="text-xs font-semibold mb-1">Stop floors</div>
              <ul className="divide-y divide-brand-border/60">
                {ev.guards.map((g) => (
                  <li key={g.id} className="flex items-start gap-2 py-1.5 text-[13px]">
                    <span className="w-4 text-center shrink-0"><TriMark value={g.ok} /></span>
                    <span className="flex-1">{g.label}{g.need != null && <span className="text-brand-mute"> (needs {px(g.need)}, has {px(ev.risk)})</span>}
                      {g.need == null && <span className="block text-[11px] text-brand-mute">ADR is not known, so this floor is not checked.</span>}</span>
                    <LessonLink id={g.lesson} />
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-[11px] text-brand-mute">The course takes only the first signal of the day in a stock. After a trade here, leave this stock alone.</p>
              <button type="button" className={`${ev.verdict === "take" ? btnPrimary : btnGhost} mt-3`} disabled={ev.sizing.qty < 1} onClick={log}>
                Log this entry in the {state.mode} journal
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ---- one trade card -------------------------------------------------------------------

export type CardTab = "plan" | "path" | "checks" | "record" | "candle";
const CARD_TABS: { id: CardTab; label: string }[] = [
  { id: "plan", label: "Plan" }, { id: "path", label: "Path" }, { id: "checks", label: "Checks" },
  { id: "record", label: "Track record" }, { id: "candle", label: "Signal candle" },
];

/** Short names for the checks that wait for the chart. A check without one falls back to its full label. */
const CHART_SHORT: Partial<Record<CheckId, string>> = { time: "the time", vwap: "VWAP", ema: "20 EMA", volume: "volume" };

/** One line: what is left to confirm at the candle. */
function toConfirm(card: Card): string {
  const chart = card.grade.pending.filter((id) => CHECKS[id].stage === "chart");
  const either = card.status === "A" && chart.includes("ema") && chart.includes("volume");
  const names = chart.filter((id) => !(either && (id === "ema" || id === "volume"))).map((id) => CHART_SHORT[id] ?? CHECKS[id].label.toLowerCase());
  if (either) names.push("the 20 EMA or volume");
  if (!names.length) return "Nothing left for the chart: only where the candle closes.";
  return `At the candle confirm ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0]}.`;
}

function Num({ label, value, sub, tone = "" }: { label: string; value: ReactNode; sub?: ReactNode; tone?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-brand-mute">{label}</div>
      <div className={`text-sm font-semibold tabular-nums leading-tight ${tone}`}>{value}</div>
      {sub && <div className="text-[11px] text-brand-mute leading-tight truncate">{sub}</div>}
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3 py-2 border-t border-brand-border/60 first:border-t-0">
      <span className="shrink-0 w-6 h-6 rounded-full bg-slate-800 text-white text-xs font-bold grid place-items-center">{n}</span>
      <div className="min-w-0 flex-1 text-sm">
        <div className="text-[10px] font-bold uppercase tracking-widest text-brand-mute">{title}</div>
        {children}
      </div>
    </li>
  );
}

function TradeCard({ card, ctx, session, settings, track, rank, score, open, tab, onToggle, onTab }: {
  card: Card; ctx: StockContext; session: string; settings: IntradaySettings; track: Track | null; rank?: "first" | "later";
  score: CardScore; open: boolean; tab: CardTab; onToggle: () => void; onTab: (t: CardTab) => void;
}) {
  const state = useIntraday();
  const draft = dayNote(state, session, ctx.sym).signals[card.key] ?? EMPTY_SIGNAL;
  const setup = SETUPS[card.setup];
  const w = card.window, near = card.atNear, far = card.atFar;
  const skip = card.status === "skip";
  const border = card.status === "A" ? "ring-teal-700/40" : card.status === "B" ? "ring-amber-500/50" : "ring-brand-border";
  const chartIds = card.grade.pending.filter((id) => CHECKS[id].stage === "chart");
  const priceIds = card.grade.pending.filter((id) => CHECKS[id].stage !== "chart");
  const typed = evalDraft(ctx, card, draft, settings);
  const range = (a: number, b: number, f: (x: number) => string) => (a === b ? f(a) : `${f(Math.min(a, b))} – ${f(Math.max(a, b))}`);

  return (
    <article id={`card-${card.key}`} className={`rounded-2xl bg-brand-panel shadow-card scroll-mt-3 ${open ? "ring-2" : "ring-1"} ${border}`}>
      <div onClick={onToggle} className="px-4 py-3 cursor-pointer">
        <div className="flex flex-wrap items-center gap-2">
          <DirTag dir={card.dir} />
          <button type="button" aria-expanded={open} className="font-display font-semibold text-left">{card.name}</button>
          <StatusPill status={card.status} />
          {rank === "first" && <span className="rounded-full bg-slate-800 text-white px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide">In play</span>}
          {rank === "later" && <span className="text-[11px] text-brand-mute">needs price to move there first</span>}
          {typed && !skip && (
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${typed.verdict === "take" ? "bg-teal-700 text-white" : typed.verdict === "wait" ? "bg-amber-500 text-white" : "bg-rose-600 text-white"}`}>
              Candle typed: {typed.verdict === "take" ? `take · ${typed.grade.confirmed}` : typed.verdict === "wait" ? "not yet" : "pass"}
            </span>
          )}
          <span className="ml-auto flex items-center gap-2">
            {!skip && <ScoreMeter score={score.score} max={score.max} />}
            <span className="text-brand-mute text-sm" aria-hidden>{open ? "▾" : "▸"}</span>
          </span>
        </div>

        {skip && card.reasons[0] && <p className="mt-1 text-xs text-brand-mute">{card.reasons[0]}</p>}

        {!skip && w && near && far && (
          <>
            <div className="mt-2.5 grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-2">
              <Num label="Trigger" value={<>Close {card.dir > 0 ? "above" : "below"} {px(card.level)}</>} sub={`${card.levelName} · a ${card.dir > 0 ? "green" : "red"} 5-minute candle`} />
              <Num label="Enter between" value={range(w.near, w.far, (x) => px(x))} sub={`${pct((Math.abs(w.far - w.near) / w.near) * 100)} of price wide`} />
              <Num label="Stop" tone="text-rose-600" value={px(card.stop)} sub={`${card.stopDependsOnCandle ? "at best · " : ""}risk ${range(near.risk, far.risk, (x) => px(x))}`} />
              <Num label="Target" tone="text-teal-700" value={px(card.target)} sub={card.targetName} />
              <Num label="Reward : risk" value={range(near.rr, far.rr, (x) => x.toFixed(2))} sub={`needs ${RULES.minRR} or more`} />
              <Num label="Shares" value={range(near.sizing.qty, far.sizing.qty, (x) => String(x))} sub={`up to ${inr(Math.max(near.sizing.riskRs, far.sizing.riskRs))} at risk`} />
              <Num label="After charges" value={range(near.sizing.netTargetR, far.sizing.netTargetR, (x) => signedR(x))} sub={`a stop costs ${signedR(Math.min(near.sizing.netStopR, far.sizing.netStopR))}`} />
              <Num label="Path to target" tone={card.inTheWay.length === 0 ? "text-teal-700" : "text-amber-700"}
                   value={card.inTheWay.length === 0 ? "Clear" : `${card.inTheWay.length} level${card.inTheWay.length === 1 ? "" : "s"} in the way`}
                   sub={card.inTheWay[0] ? `first: ${card.inTheWay[0].label} ${px(card.inTheWay[0].price)}` : card.targetAdrPct != null ? `target ${card.targetAdrPct}% of ADR away` : undefined} />
            </div>
            <div className="mt-3"><TradeBar card={card} mark={typed?.entry} /></div>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
              <CheckCount checks={card.checks} />
              <span className="text-xs text-brand-mute">{toConfirm(card)}</span>
            </div>
          </>
        )}
        {!skip && !w && <p className="mt-1 text-xs text-rose-600">No close satisfies the rules today.</p>}
      </div>

      {open && (
        <div className="border-t border-brand-border/70">
          <div className="flex gap-1 overflow-x-auto no-scrollbar px-3 pt-2" role="tablist">
            {CARD_TABS.filter((t) => !skip || t.id !== "candle").map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => onTab(t.id)}
                      className={`px-3 py-1.5 rounded-t-lg text-xs font-semibold whitespace-nowrap border-b-2 ${tab === t.id ? "border-teal-700 text-teal-800 bg-teal-700/5"
                        : t.id === "candle" ? "border-transparent text-slate-900 hover:bg-brand-soft" : "border-transparent text-brand-mute hover:text-brand-text"}`}>
                {t.id === "candle" ? "✎ " : ""}{t.label}
                {t.id === "path" && card.inTheWay.length > 0 ? ` (${card.inTheWay.length})` : ""}
              </button>
            ))}
          </div>
          <div className="px-4 pb-4 pt-3">
            {tab === "plan" && (
              <>
                {card.reasons.length > 0 && (
                  <div className="mb-3"><Callout tone={skip ? "bad" : "warn"}>{card.reasons.map((r) => <div key={r}>{r}</div>)}</Callout></div>
                )}
                <ol>
                  <Step n={1} title="Before">{setup.before(card.dir)}</Step>
                  <Step n={2} title="Trigger"><span className="font-medium">{setup.trigger(card.dir)}</span> {card.levelName} is at <span className="tabular-nums font-semibold">{px(card.level)}</span>. Enter at that candle's close.</Step>
                  <Step n={3} title="Valid closes">
                    {w ? (
                      <>
                        <span className="tabular-nums font-semibold">{px(w.near)} to {px(w.far)}</span>
                        <span className="text-brand-mute"> ({pct((Math.abs(w.far - w.near) / w.near) * 100)} wide)</span>
                        <div className="text-xs text-brand-mute mt-0.5">
                          {card.nearBecause === "stop_floor" ? `A close nearer the level than ${px(w.near)} leaves a stop under the floor. ` : ""}
                          A close beyond {px(w.far)} drops the reward-to-risk under {RULES.minRR}: pass.
                        </div>
                      </>
                    ) : <span className="text-rose-600">None. No close satisfies the rules.</span>}
                  </Step>
                  <Step n={4} title="Stop">
                    <span className="tabular-nums font-semibold text-rose-600">{px(card.stop)}</span>{card.stopDependsOnCandle ? " at best. " : ". "}
                    {setup.stopText(card.dir)}
                    {near && far && <div className="text-xs text-brand-mute mt-0.5">Risk {px(near.risk)} to {px(far.risk)} a share ({pct(near.riskPct)} to {pct(far.riskPct)} of price).</div>}
                  </Step>
                  <Step n={5} title="Target">
                    <span className="tabular-nums font-semibold text-teal-700">{px(card.target)}</span> ({card.targetName}).
                    {near && far && <span className="text-brand-mute"> Reward-to-risk {near.rr.toFixed(2)} at the near close, {far.rr.toFixed(2)} at the far one.</span>}
                    {card.targetAdrPct != null && <div className="text-xs text-brand-mute mt-0.5">From the nearest valid close the target is {card.targetAdrPct}% of an average day's range away. <LessonLink id="15.1" /></div>}
                  </Step>
                  {near && far && (
                    <Step n={6} title="Size">
                      <span className="tabular-nums font-semibold">{near.sizing.qty === far.sizing.qty ? near.sizing.qty : `${far.sizing.qty} to ${near.sizing.qty}`} shares</span>,
                      risking {inr(Math.min(near.sizing.riskRs, far.sizing.riskRs))} to {inr(Math.max(near.sizing.riskRs, far.sizing.riskRs))}.
                      <div className="text-xs text-brand-mute mt-0.5">
                        {near.sizing.limitedBy === "capital" ? `Capped by your position limit of ${inr(settings.capital * settings.leverage)}, so less than ${inr(settings.riskRs)} is at risk. ` : ""}
                        Charges take {Math.min(near.sizing.costR, far.sizing.costR).toFixed(2)}R to {Math.max(near.sizing.costR, far.sizing.costR).toFixed(2)}R.
                        After charges the target pays {signedR(far.sizing.netTargetR)} to {signedR(near.sizing.netTargetR)}, a stop costs {signedR(far.sizing.netStopR)} to {signedR(near.sizing.netStopR)}.
                      </div>
                    </Step>
                  )}
                </ol>
                {card.notes.length > 0 && (
                  <div className="mt-2"><Callout tone="info" title="Note"><ul className="space-y-1">{card.notes.map((n) => <li key={n}>{n}</li>)}</ul></Callout></div>
                )}
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  {!skip && <button type="button" className={btnPrimary} onClick={() => onTab("candle")}>The trigger happened: type the candle</button>}
                  <LessonLink id={card.lesson} />
                </div>
              </>
            )}

            {tab === "path" && (
              <dl>
                <Row label="In the way">
                  <Refs items={card.inTheWay} empty="Nothing between the entry and the target." />
                  {card.inTheWay.length > 0 && (
                    <div className="text-xs text-brand-mute mt-0.5">
                      {card.inTheWay.some((l) => l.group === "prev")
                        ? "In the course's sample, a target behind yesterday's high or low was reached about 23% of the time, against 44% with a clear path. "
                        : "Price often stalls at a level like this. "}
                      Treat the first one as the place to expect a pause: a partial exit there is reasonable. <LessonLink id="18.2" />
                    </div>
                  )}
                </Row>
                <Row label="Coincides">
                  {card.atLevel.length === 0 && card.atTarget.length === 0 && <span className="text-brand-mute">No other major level sits at the trigger or at the target.</span>}
                  {card.atLevel.length > 0 && <div>At the trigger level: {card.atLevel.map((l) => `${l.label} ${px(l.price)}`).join(", ")}.</div>}
                  {card.atTarget.length > 0 && <div>At the target: {card.atTarget.map((l) => `${l.label} ${px(l.price)}`).join(", ")}.</div>}
                </Row>
                {card.targetAdrPct != null && (
                  <Row label="How far">From the nearest valid close the target is {card.targetAdrPct}% of an average day's range away. <LessonLink id="15.1" /></Row>
                )}
                <Row label="On the map">The level map shows this trade to scale: levels marked <span className="text-rose-600">●</span> lie between the entry and the target.</Row>
              </dl>
            )}

            {tab === "checks" && (
              <div className="grid md:grid-cols-2 gap-5">
                <div>
                  <GradeProgress checks={card.checks} />
                  {!skip && (
                    <div className="mt-3">
                      <div className="text-xs font-semibold mb-1">Still to confirm</div>
                      {chartIds.length > 0 && (
                        <ul className="list-disc pl-4 space-y-0.5 text-[13px]">
                          {chartIds.map((id) => <li key={id}>{howFor(card, ctx)(id) ?? CHECKS[id].label}</li>)}
                        </ul>
                      )}
                      {card.status === "A" && chartIds.includes("ema") && chartIds.includes("volume") && (
                        <div className="text-xs text-brand-mute mt-0.5">For an A, either the 20 EMA or the volume is enough. Without both it is a B.</div>
                      )}
                      {priceIds.length > 0 && <div className="text-xs text-brand-mute mt-0.5">Also decided by where the candle closes: {priceIds.map((id) => CHECKS[id].label.toLowerCase()).join("; ")}.</div>}
                    </div>
                  )}
                  <div className="mt-3 text-xs font-semibold mb-1">The checklist now</div>
                  <CheckList checks={card.checks} ids={CHECK_ORDER} ctxHow={howFor(card, ctx)} />
                </div>
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-xs font-semibold">Shortlist score</span>
                    <ScoreMeter score={score.score} max={score.max} />
                  </div>
                  <FactorList score={score} />
                  <p className="mt-2 text-[11px] text-brand-mute">
                    The score only orders the stocks to look at. It counts facts about this card; it is not a chance of winning.
                    "Practical" points are about whether the trade can be placed inside the rules, and were not tested by the course.
                  </p>
                </div>
              </div>
            )}

            {tab === "record" && (
              <>
                <TrackTable rows={[
                  { label: "This setup, all grades", row: track?.by_kind?.[card.setup] },
                  ...(skip ? [] : [{ label: `All ${card.status}-grade trades`, row: track?.by_grade?.[card.status] }]),
                ]} />
                <p className="text-[11px] text-brand-mute mt-2">The course's sample: 50 large stocks, 58 sessions. How often it worked there, not a probability for this stock today. <LessonLink id="4.5" /></p>
              </>
            )}

            {tab === "candle" && !skip && <LiveCheck card={card} ctx={ctx} session={session} settings={settings} draft={draft} />}
          </div>
        </div>
      )}
    </article>
  );
}

// ---- typed values ---------------------------------------------------------------------

type Triple = { h: string; l: string; c: string };
const blank: Triple = { h: "", l: "", c: "" };
const toTriple = (x: HLC | null | undefined): Triple => (x ? { h: String(x.h), l: String(x.l), c: String(x.c) } : blank);
const fromTriple = (t: Triple): HLC | null => {
  const h = toNum(t.h), l = toNum(t.l), c = toNum(t.c);
  return [h, l, c].every(Number.isFinite) && h >= l && l > 0 ? { h, l, c } : null;
};
const partly = (t: Triple) => [t.h, t.l, t.c].some((x) => x.trim() !== "") && !fromTriple(t);

function HlcFields({ title, value, onChange, hint }: { title: string; value: Triple; onChange: (t: Triple) => void; hint?: string }) {
  return (
    <div>
      <div className="text-xs font-semibold">{title}</div>
      {hint && <div className="text-[11px] text-brand-mute">{hint}</div>}
      <div className="mt-1 grid grid-cols-3 gap-2">
        <Field label="High" value={value.h} onChange={(v) => onChange({ ...value, h: v })} />
        <Field label="Low" value={value.l} onChange={(v) => onChange({ ...value, l: v })} />
        <Field label="Close" value={value.c} onChange={(v) => onChange({ ...value, c: v })} />
      </div>
      {partly(value) && <div className="text-[11px] text-rose-600 mt-1">Needs all three, with the high not below the low.</div>}
    </div>
  );
}

export function TypedValues({ sym, ctx }: { sym: string; ctx: StockContext | null }) {
  const state = useIntraday();
  const saved = state.manual[sym];
  const [wk, setWk] = useState<Triple>(toTriple(saved?.wk));
  const [mo, setMo] = useState<Triple>(toTriple(saved?.mo));
  const [p2, setP2] = useState<Triple>(toTriple(saved?.prev2));
  const [adr, setAdr] = useState(saved?.adr != null ? String(saved.adr) : "");
  const save = () => {
    const next: TypedHistory = { at: nowIso(), wk: fromTriple(wk), mo: fromTriple(mo), prev2: fromTriple(p2),
                                 adr: Number.isFinite(toNum(adr)) && toNum(adr) > 0 ? toNum(adr) : null };
    updateIntraday((s) => ({ ...s, manual: { ...s.manual, [sym]: next } }));
  };
  const clear = () => {
    setWk(blank); setMo(blank); setP2(blank); setAdr("");
    updateIntraday((s) => { const m = { ...s.manual }; delete m[sym]; return { ...s, manual: m }; });
  };
  const src = (x: "bars" | "typed" | null | undefined) => (x === "typed" ? "typed by you" : x === "bars" ? "from price history" : "not known");
  return (
    <div className="space-y-3">
      <p className="text-xs text-brand-mute">
        Use this when history cannot be fetched, or to overrule it. Read the values from the weekly and monthly candles on TradingView.
        Anything typed here wins over fetched history. Leave a group empty to keep using the history.
      </p>
      <div className="grid md:grid-cols-2 gap-4">
        <HlcFields title="Last week" hint={`Weekly CPR now: ${src(ctx?.from.wk)}`} value={wk} onChange={setWk} />
        <HlcFields title="Last month" hint={`Monthly CPR now: ${src(ctx?.from.mo)}`} value={mo} onChange={setMo} />
        <HlcFields title="The day before yesterday" hint={`Used for ascending / descending: ${src(ctx?.from.prev2)}`} value={p2} onChange={setP2} />
        <div>
          <div className="text-xs font-semibold">Average daily range</div>
          <div className="text-[11px] text-brand-mute">ADR now: {src(ctx?.from.adr)}. In rupees: the ATR(14) on TradingView's daily chart is close enough.</div>
          <div className="mt-1 max-w-[10rem]"><Field label="ADR" value={adr} onChange={setAdr} suffix="₹" /></div>
        </div>
      </div>
      <div className="flex gap-2">
        <button type="button" className={btnPrimary} onClick={save}>Use these values</button>
        {saved && <button type="button" className={btnGhost} onClick={clear}>Clear typed values</button>}
      </div>
    </div>
  );
}

// ---- data status ----------------------------------------------------------------------

function DataLine({ data }: { data: DataStatus }) {
  const bits = [`${data.nseDays} NSE file${data.nseDays === 1 ? "" : "s"}`];
  if (data.fetchedAt) bits.push(`${data.fetchedDays} days fetched ${new Date(data.fetchedAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`);
  if (data.typed) bits.push("typed values in use");
  const hl = data.mismatches.filter((m) => m.field !== "c");
  return (
    <div className="space-y-2">
      <div className="text-xs text-brand-mute">Price data: {bits.join(" · ")}.</div>
      {data.shared > 0 && data.mismatches.length === 0 && (
        <Callout tone="good">Fetched history matches NSE's own file on all {data.shared} day{data.shared === 1 ? "" : "s"} both have.</Callout>
      )}
      {data.mismatches.length > 0 && (
        <Callout tone="warn" title={`Fetched history disagrees with NSE on ${new Set(data.mismatches.map((m) => m.d)).size} of ${data.shared} shared day${data.shared === 1 ? "" : "s"}.`}>
          NSE's numbers are used on those days.{hl.length > 0 ? " Highs or lows differ, so check the weekly and monthly CPR against your chart before relying on them:" : " Only the close differs, which is normal: NSE's close is a last-half-hour average."}
          {hl.slice(0, 4).map((m) => <div key={m.d + m.field} className="tabular-nums">{m.d} {m.field === "h" ? "high" : "low"}: NSE {px(m.nse)}, fetched {px(m.other)} ({pct(m.pct)})</div>)}
        </Callout>
      )}
      {data.stale && <Callout tone="warn">The fetched history stops more than a week before this session. Fetch it again.</Callout>}
      {data.breakAt && <Callout tone="warn">A split or bonus shows in the NSE files on {data.breakAt}. NSE files before that date are left out for this stock.</Callout>}
    </div>
  );
}

// ---- after the open: small pictures ---------------------------------------------------

const ZONE_SHORT: Record<OpenZone, string> = {
  below_s1: "Below S1", bc_s1: "S1 to CPR", inside: "Inside CPR", tc_r1: "CPR to R1", above_r1: "Above R1",
};

/** The five places a stock can open, low to high, with the one it opened in lit. */
function ZoneStrip({ ctx, zone }: { ctx: StockContext; zone: OpenZone | null }) {
  const order = [...OPEN_ZONES].reverse();
  const edges: [string, number][] = [["S1", ctx.lv.s1], ["BC", ctx.lv.bc], ["TC", ctx.lv.tc], ["R1", ctx.lv.r1]];
  return (
    <div>
      <div className="grid grid-cols-5 gap-[3px]">
        {order.map((z) => (
          <div key={z} className={`rounded-md px-1 py-1.5 text-center text-[11px] font-semibold leading-tight ${z === zone ? "bg-slate-800 text-white" : "bg-brand-soft text-brand-mute ring-1 ring-brand-border"}`}>
            {ZONE_SHORT[z]}
          </div>
        ))}
      </div>
      <div className="relative h-4 mt-0.5 text-[10px] tabular-nums text-brand-mute">
        {edges.map(([name, p], i) => (
          <span key={name} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${(i + 1) * 20}%` }} title={`${name} ${px(p)}`}>{px(p)}</span>
        ))}
      </div>
    </div>
  );
}

/** The first 15 minutes as a share of an average day, against the course's two lines. */
function AdrMeter({ value, band }: { value: number; band: "quiet" | "normal" | "wide" }) {
  const at = Math.min(100, Math.max(0, value));
  return (
    <div>
      <div className="relative h-2.5 rounded-full overflow-hidden flex">
        <span className="bg-amber-300" style={{ width: "30%" }} /><span className="bg-slate-300" style={{ width: "15%" }} /><span className="bg-teal-300 flex-1" />
      </div>
      <div className="relative h-0">
        <span className="absolute -top-[15px] h-5 w-[3px] -ml-[1.5px] rounded bg-slate-900" style={{ left: `${at}%` }} />
      </div>
      <div className="mt-1.5 flex justify-between text-[10px] text-brand-mute tabular-nums">
        <span className={band === "quiet" ? "font-bold text-amber-700" : ""}>quiet: under 30%</span>
        <span className={band === "normal" ? "font-bold text-brand-text" : ""}>ordinary</span>
        <span className={band === "wide" ? "font-bold text-teal-700" : ""}>wide: 45% or more of ADR</span>
      </div>
    </div>
  );
}

// ---- the page -------------------------------------------------------------------------

export function StockView({ plan, session, data, header }: {
  plan: StockPlan; session: string; data?: DataStatus; header?: ReactNode;
}) {
  const state = useIntraday();
  const track = useTrack();
  const { ctx } = plan;
  const settings = state.settings;
  const note = dayNote(state, session, ctx.sym);
  const open = toNum(note.open);
  const openOk = Number.isFinite(open) && open > 0;
  const read = openOk ? openRead(plan, open) : null;
  const f15 = first15Of(note);
  const f15read = f15 ? first15Read(ctx, f15.range) : null;
  const hi15 = toNum(note.hi15 ?? ""), lo15 = toNum(note.lo15 ?? "");
  const f15bad = Number.isFinite(hi15) && Number.isFinite(lo15) && !(hi15 > lo15);
  const openOutside = openOk && f15?.hi != null && f15.lo != null && (open > f15.hi || open < f15.lo);
  const [showTyped, setShowTyped] = useState(false);
  const [showSkips, setShowSkips] = useState(false);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [tab, setTab] = useState<CardTab>("plan");
  /** undefined: the map follows the open card. null: the map shows no trade. */
  const [mapKey, setMapKey] = useState<string | null | undefined>(undefined);

  const scores = useMemo(() => new Map(plan.cards.map((c) => [c.key, scoreCard(c, ctx)])), [plan, ctx]);
  const scoreOf = (c: Card) => scores.get(c.key)!;
  const live = plan.cards.filter((c) => c.status !== "skip");
  const skips = plan.cards.filter((c) => c.status === "skip");
  const byScoreDesc = (a: Card, b: Card) => scoreOf(b).score - scoreOf(a).score;
  const inPlay = read ? new Set([...read.first, ...read.later].map((c) => c.key)) : null;

  // The one or two cards to look at first: before the open, the best of each side;
  // after it, the best of what this open puts in play.
  const firstLook: Card[] = (() => {
    if (read) {
      const first = read.first.filter((c) => c.status !== "skip" && c.window).sort(byScoreDesc);
      const later = read.later.filter((c) => c.status !== "skip" && c.window).sort(byScoreDesc);
      return [...first, ...later].slice(0, 2);
    }
    const ranked = live.filter((c) => c.window).sort(byScoreDesc);
    const top = ranked[0];
    if (!top) return [];
    const other = ranked.find((c) => c.dir !== top.dir);
    return other ? [top, other] : [top];
  })();

  const activeKey = mapKey === undefined ? (openKey ?? firstLook[0]?.key ?? null) : mapKey;
  const activeCard = plan.cards.find((c) => c.key === activeKey) ?? null;
  const liveMark: LiveMark | null = (() => {
    if (!activeCard) return null;
    const draft = note.signals[activeCard.key];
    if (!draft) return null;
    const ev = evalDraft(ctx, activeCard, draft, settings);
    return ev && (ev.entry - activeCard.level) * activeCard.dir > 0 ? { entry: ev.entry, stop: ev.stop, target: ev.target } : null;
  })();

  const toggle = (key: string) => {
    setOpenKey((cur) => (cur === key ? null : key));
    setTab("plan");
    setMapKey(undefined);
  };
  const jump = (key: string, to: CardTab = "plan") => {
    if (plan.cards.find((c) => c.key === key)?.status === "skip") setShowSkips(true);
    setOpenKey(key); setTab(to); setMapKey(undefined);
    window.setTimeout(() => document.getElementById(`card-${key}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }), 30);
  };
  const card = (c: Card, rank?: "first" | "later") => (
    <TradeCard key={c.key} card={c} ctx={ctx} session={session} settings={settings} track={track} rank={rank} score={scoreOf(c)}
               open={openKey === c.key} tab={tab} onToggle={() => toggle(c.key)} onTab={setTab} />
  );
  const setNote = (patch: Partial<typeof note>) => setDayNote(session, ctx.sym, (n) => ({ ...n, ...patch }));

  return (
    <div className="space-y-4">
      {header}
      <Panel kicker={`Plan for ${niceDate(session)}`} title={
        <span className="flex flex-wrap items-center gap-2">
          {ctx.sym} <span className="text-brand-mute font-normal text-base tabular-nums">closed {px(ctx.prev.c)} on {niceDate(ctx.prev.d)}</span>
        </span>}
        right={
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" aria-pressed={note.picked} onClick={() => setDayNote(session, ctx.sym, (n) => ({ ...n, picked: !n.picked }))}
                    className={`${btnSmall} ${note.picked ? "!bg-amber-500 !text-white !ring-amber-500" : ""}`}>★ {note.picked ? "Watching" : "Watch today"}</button>
            <StatusPill status={plan.long} prefix="Long: " /><StatusPill status={plan.short} prefix="Short: " />
          </div>}>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <Stat label="CPR" value={`${px(ctx.lv.bc)} – ${px(ctx.lv.tc)}`} sub={`pivot ${px(ctx.lv.p)} · ${ctx.lv.width_pct.toFixed(3)}%`} />
          <Stat label="R1 / S1" value={`${px(ctx.lv.r1)} / ${px(ctx.lv.s1)}`} sub={`R2 ${px(ctx.lv.r2)} · S2 ${px(ctx.lv.s2)}`} />
          <Stat label="Weekly CPR" value={ctx.wk ? `${px(ctx.wk.bc)} – ${px(ctx.wk.tc)}` : "not known"} sub={ctx.wkInfo ? `${ctx.wkInfo.from} to ${ctx.wkInfo.to}` : ctx.from.wk === "typed" ? "typed by you" : "get history or type it"} />
          <Stat label="Monthly CPR" value={ctx.mo ? `${px(ctx.mo.bc)} – ${px(ctx.mo.tc)}` : "not known"} sub={ctx.moInfo ? `${ctx.moInfo.from} to ${ctx.moInfo.to}` : ctx.from.mo === "typed" ? "typed by you" : "get history or type it"} />
        </div>

        {firstLook.length > 0 && (
          <div className="mt-3 grid sm:grid-cols-2 gap-2">
            {firstLook.map((c, i) => {
              const w = c.window!;
              return (
                <button key={c.key} type="button" onClick={() => jump(c.key)}
                        className={`text-left rounded-xl px-3 py-2.5 ring-1 transition-colors ${i === 0 ? "bg-teal-700/5 ring-teal-700/30 hover:bg-teal-700/10" : "bg-brand-soft ring-brand-border hover:bg-brand-panel"}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[10px] font-bold uppercase tracking-widest text-brand-mute">{i === 0 ? (read ? "In play first" : "Look at first") : read ? "Then" : "Other side"}</span>
                    <span className="ml-auto"><ScoreMeter score={scoreOf(c).score} max={scoreOf(c).max} compact /></span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <DirTag dir={c.dir} /><span className="font-display font-semibold">{c.name}</span><StatusPill status={c.status} />
                  </div>
                  <div className="mt-1 text-xs tabular-nums text-brand-mute">
                    Enter {px(w.near)}{w.far !== w.near ? ` – ${px(w.far)}` : ""} · <span className="text-rose-600">stop {px(c.stop)}</span> · <span className="text-teal-700">target {px(c.target)}</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
        {live.length === 0 && <div className="mt-3"><Callout tone="warn" title="No tradable setup today.">Every card is a skip. The reasons are in the skipped cards below.</Callout></div>}

        <div className="mt-3 grid md:grid-cols-2 gap-2">
          {plan.reads.map((r) => (
            <Callout key={r.id + r.title} tone={r.tone} title={<span className="flex flex-wrap items-baseline gap-x-2">{r.title}{r.lesson && <LessonLink id={r.lesson} />}</span>}>
              {r.text}
            </Callout>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" className={btnSmall} onClick={() => setShowTyped((o) => !o)}>{showTyped ? "Hide" : "Type weekly, monthly and ADR by hand"}</button>
        </div>
        {showTyped && <div className="mt-3"><TypedValues sym={ctx.sym} ctx={ctx} /></div>}
        {data && <div className="mt-3"><DataLine data={data} /></div>}
      </Panel>

      <Panel kicker="After 09:15" title="Where did it open?">
        <div className="grid lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] gap-4 items-start">
          <div>
            <div className="grid grid-cols-3 gap-2">
              <Field label="Open price" value={note.open} onChange={(v) => setNote({ open: v })} />
              <Field label="First 15 min: high" value={note.hi15 ?? ""} onChange={(v) => setNote({ hi15: v })} />
              <Field label="First 15 min: low" value={note.lo15 ?? ""} onChange={(v) => setNote({ lo15: v })} />
            </div>
            <p className="mt-2 text-[11px] text-brand-mute leading-relaxed">
              <span className="font-semibold text-brand-text">Open</span>: the open of the 09:15 candle.{" "}
              <span className="font-semibold text-brand-text">First 15 minutes</span>: the highest and the lowest price between 09:15 and 09:30.
              That is the first three 5-minute candles taken together (or the single first candle on a 15-minute chart), not the third candle alone.
              Type them after 09:30. The tool subtracts them for you.
            </p>
            {f15bad && <p className="mt-1 text-[11px] text-rose-600">The high must be above the low.</p>}
            {openOutside && <p className="mt-1 text-[11px] text-rose-600">The open should lie between that low and high. Check the three numbers.</p>}
            {!f15 && !f15bad && toNum(note.range15) > 0 && <p className="mt-1 text-[11px] text-brand-mute">Earlier you typed a range of {px(toNum(note.range15))}. Type the high and low to replace it and to see it on the map.</p>}
          </div>
          <div className="space-y-3 text-sm min-w-0">
            <ZoneStrip ctx={ctx} zone={read ? read.zone : null} />
            {!read && <p className="text-brand-mute text-xs">Type the open to see which cards are in play. The tool cannot see the market: it works from what you type.</p>}
            {read && (
              <Callout tone="info" title={`${OPEN_ZONE_LABEL[read.zone]} · gap ${read.gapPct > 0 ? "+" : ""}${read.gapPct.toFixed(2)}%`}>{read.note}</Callout>
            )}
            {f15 && !f15read && <p className="text-xs text-brand-mute">First 15 minutes covered {px(f15.range)}. ADR is not known, so it cannot be compared with an average day.</p>}
            {f15 && f15read && (
              <Callout tone={f15read.band === "quiet" ? "warn" : f15read.band === "wide" ? "good" : "info"}
                       title={<span className="flex flex-wrap items-baseline gap-x-2">First 15 minutes covered {px(f15.range)}: {f15read.pct}% of ADR <LessonLink id="15.6" /></span>}>
                <div className="mt-1.5 mb-1"><AdrMeter value={f15read.pct} band={f15read.band} /></div>
                {f15read.text}
              </Callout>
            )}
          </div>
        </div>
      </Panel>

      <div className="grid lg:grid-cols-[minmax(0,1fr)_minmax(0,27rem)] gap-4 items-start">
        <div className="space-y-3 min-w-0">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="font-display font-semibold text-lg">Trade cards</h3>
            <span className="text-xs text-brand-mute">No entry before {RULES.firstEntry} or after {RULES.lastEntry}. Everything out by {RULES.timeExit}.</span>
          </div>
          <p className="text-xs text-brand-mute -mt-1">Each card shows its numbers closed. Tap one for the full plan, the path, the checks and the signal candle.</p>
          {read ? (
            <>
              {read.first.filter((c) => c.status !== "skip").sort(byScoreDesc).map((c) => card(c, "first"))}
              {read.later.filter((c) => c.status !== "skip").sort(byScoreDesc).map((c) => card(c, "later"))}
              {[...read.first, ...read.later].every((c) => c.status === "skip") && (
                <Callout tone="warn" title="Nothing tradable from this open.">Every setup this open allows is a skip today. Move on to the next stock.</Callout>
              )}
              {live.filter((c) => !inPlay!.has(c.key)).length > 0 && (
                <p className="text-xs text-brand-mute">Not in play from this open: {live.filter((c) => !inPlay!.has(c.key)).map((c) => `${c.dir > 0 ? "Long" : "Short"} ${c.name.toLowerCase()}`).join(", ")}.</p>
              )}
            </>
          ) : (
            <>{[...live].sort(byScoreDesc).map((c) => card(c))}</>
          )}
          {skips.length > 0 && (
            <div>
              <button type="button" className={btnSmall} onClick={() => setShowSkips((o) => !o)}>
                {showSkips ? "Hide" : "Show"} the {skips.length} skipped card{skips.length === 1 ? "" : "s"} and why
              </button>
              {showSkips && <div className="mt-3 space-y-3">{skips.map((c) => card(c))}</div>}
            </div>
          )}
        </div>
        <div className="lg:sticky lg:top-3 min-w-0">
          <LevelMap ctx={ctx} cards={live.filter((c) => c.window)} active={activeKey} onPick={(k) => setMapKey(k)}
                    open={openOk ? open : null} first15={f15} live={liveMark} />
        </div>
      </div>
    </div>
  );
}
