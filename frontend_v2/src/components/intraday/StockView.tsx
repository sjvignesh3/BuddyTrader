// -----------------------------------------------------------------------------
// Intraday tools — one stock's plan for the day.
//
// Top to bottom, in the order you use it:
//   what to note      width, relation, weekly and monthly side, ADR, NR7 …
//   the levels        every level on the chart, highest first
//   after the open    type the open (and the first 15 minutes) to see what is in play
//   the trade cards   one per setup and side: trigger, valid closes, stop, target,
//                     what stands in the way, and the checks left for the chart
//   at the candle     type the signal candle into a card to get the final verdict
//
// Everything is computed here, in the browser, from lib/intraday/engine.ts.
// -----------------------------------------------------------------------------
import { useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useIndex } from "../../learn/data";
import type { DataStatus } from "../../lib/intraday/board";
import {
  evaluate, first15Read, namedLevels, openRead, type Card, type Evaluation, type HLC, type IntradaySettings,
  type StockContext, type StockPlan,
} from "../../lib/intraday/engine";
import { newId, type JournalTrade } from "../../lib/intraday/journal";
import {
  CHECKS, CHECK_ORDER, OPEN_ZONE_LABEL, RULES, SETUPS, type CheckId, type Checks, type Tri,
} from "../../lib/intraday/rules";
import {
  EMPTY_SIGNAL, dayNote, nowIso, setDayNote, updateIntraday, useIntraday, type SignalDraft, type TypedHistory,
} from "../../lib/intraday/store";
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

function TrackLine({ label, row }: { label: string; row: TrackRow | undefined }) {
  if (!row) return null;
  return (
    <li>
      <span className="font-medium">{label}:</span> {row.trades} trades, {row.win_pct.toFixed(0)}% winners,
      target reached {row.target_pct.toFixed(0)}%, {signedR(row.avg_r)} before costs, {signedR(row.avg_r_net)} after.
    </li>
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

function Verdict({ ev, card }: { ev: Evaluation; card: Card }) {
  const outside = card.window && ((ev.entry - card.window.near) * card.dir < -1e-9 || (card.window.far - ev.entry) * card.dir < -1e-9);
  const tone = ev.verdict === "take" ? "good" : ev.verdict === "wait" ? "warn" : "bad";
  const title = ev.verdict === "take"
    ? `Take it: grade ${ev.grade.confirmed}.`
    : ev.verdict === "wait" ? `Not yet: ${ev.grade.possible} is possible, ${ev.grade.pending.length} check${ev.grade.pending.length === 1 ? "" : "s"} still open.`
      : "Pass.";
  return (
    <Callout tone={tone} title={title}>
      {ev.reasons.map((r) => <div key={r}>{r}</div>)}
      {ev.verdict === "pass" && ev.grade.possible === "C" && (
        <div>Failed: {CHECK_ORDER.filter((id) => ev.checks[id] === false).map((id) => CHECKS[id].label.toLowerCase()).join("; ")}.</div>
      )}
      {outside && card.window && (
        <div>This close is outside the valid closes the morning card gave ({px(card.window.near)} to {px(card.window.far)}).</div>
      )}
    </Callout>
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
  const ev = useMemo(() => (Number.isFinite(close) && close > 0
    ? evaluate(ctx, card.setup, card.dir, {
      time: /^\d{2}:\d{2}$/.test(draft.time) ? draft.time : null, close,
      low: Number.isFinite(toNum(draft.low)) ? toNum(draft.low) : null,
      high: Number.isFinite(toNum(draft.high)) ? toNum(draft.high) : null,
      vwapOk: draft.vwapOk, emaOk: draft.emaOk, volOk: draft.volOk,
    }, settings) : null), [ctx, card, draft, close, settings]);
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
    <div className="mt-3 rounded-xl ring-1 ring-brand-border bg-brand-soft/60 p-3">
      <div className="text-[10px] font-bold uppercase tracking-widest text-brand-mute">At the signal candle</div>
      <p className="text-xs text-brand-mute mt-0.5">When the trigger happens, type the closed candle here. The plan is then worked out from its real close.</p>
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
          <div key={k} className="flex items-center justify-between gap-2 rounded-lg bg-brand-panel ring-1 ring-brand-border px-2.5 py-1.5">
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
      {ev && !wrongSide && (
        <div className="mt-3 space-y-3">
          <Verdict ev={ev} card={card} />
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <Stat label="Entry" value={px(ev.entry)} />
            <Stat label="Stop" value={px(ev.stop)} sub={`${px(ev.risk)} a share · ${pct(ev.riskPct)}`} />
            <Stat label="Target" value={px(ev.target)} sub={`${px(ev.reward)} a share`} />
            <Stat label="Reward-to-risk" value={ev.rr.toFixed(2)} tone={ev.rr >= RULES.minRR ? "text-teal-700" : "text-rose-600"} />
            <Stat label="Quantity" value={ev.sizing.qty} sub={ev.sizing.limitedBy === "capital" ? "capped by your position limit" : `for ${inr(settings.riskRs)} risk`} />
            <Stat label="At risk" value={inr(ev.sizing.riskRs)} sub={`position ${inr(ev.sizing.positionValue)}`} />
            <Stat label="Charges" value={inr(ev.sizing.costTarget, 2)} sub={`${ev.sizing.costR.toFixed(2)}R of the risk`} />
            <Stat label="After charges" value={signedR(ev.sizing.netTargetR)} sub={`${signedR(ev.sizing.netStopR)} if stopped`} />
          </div>
          <div className="grid md:grid-cols-2 gap-3">
            <div>
              <div className="text-xs font-semibold mb-1 flex items-center gap-2">Checklist {ev.grade.pending.length > 0
                ? <span className="text-brand-mute font-normal">{ev.grade.possible} still possible, {ev.grade.pending.length} open</span>
                : <GradePill grade={ev.grade.confirmed} />}</div>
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

function TradeCard({ card, ctx, session, settings, track, rank }: {
  card: Card; ctx: StockContext; session: string; settings: IntradaySettings; track: Track | null; rank?: "first" | "later";
}) {
  const state = useIntraday();
  const draft = dayNote(state, session, ctx.sym).signals[card.key] ?? EMPTY_SIGNAL;
  const [open, setOpen] = useState(card.status !== "skip");
  const setup = SETUPS[card.setup];
  const w = card.window, near = card.atNear, far = card.atFar;
  const border = card.status === "A" ? "ring-teal-700/40" : card.status === "B" ? "ring-amber-500/50" : "ring-brand-border";
  const chartIds = card.grade.pending.filter((id) => CHECKS[id].stage === "chart");
  const priceIds = card.grade.pending.filter((id) => CHECKS[id].stage !== "chart");
  return (
    <article className={`rounded-2xl bg-brand-panel ring-1 ${border} shadow-card`}>
      <button type="button" onClick={() => setOpen((o) => !o)} className="w-full flex flex-wrap items-center gap-2 px-4 py-3 text-left">
        <DirTag dir={card.dir} />
        <span className="font-display font-semibold">{card.name}</span>
        <StatusPill status={card.status} />
        {rank === "later" && <span className="text-[11px] text-brand-mute">needs price to move there first</span>}
        <span className="ml-auto text-xs text-brand-mute">{open ? "Hide" : "Show"}</span>
      </button>
      {!open && card.reasons[0] && <p className="px-4 pb-3 -mt-1 text-xs text-brand-mute">{card.reasons[0]}</p>}
      {open && (
        <div className="px-4 pb-4">
          {card.reasons.length > 0 && (
            <div className="mb-3"><Callout tone={card.status === "skip" ? "bad" : "warn"}>
              {card.reasons.map((r) => <div key={r}>{r}</div>)}
            </Callout></div>
          )}
          <dl>
            <Row label="Before">{setup.before(card.dir)}</Row>
            <Row label="Trigger"><span className="font-medium">{setup.trigger(card.dir)}</span> {card.levelName} is at <span className="tabular-nums font-semibold">{px(card.level)}</span>. Enter at that candle's close.</Row>
            <Row label="Valid closes">
              {w ? (
                <>
                  <span className="tabular-nums font-semibold">{px(w.near)} to {px(w.far)}</span>
                  <span className="text-brand-mute"> ({pct((Math.abs(w.far - w.near) / w.near) * 100)} wide)</span>
                  <div className="text-xs text-brand-mute mt-0.5">
                    {card.nearBecause === "stop_floor"
                      ? `A close nearer the level than ${px(w.near)} leaves a stop under the floor. `
                      : ""}
                    A close beyond {px(w.far)} drops the reward-to-risk under {RULES.minRR}: pass.
                  </div>
                </>
              ) : <span className="text-rose-600">None. No close satisfies the rules.</span>}
            </Row>
            <Row label="Stop">
              <span className="tabular-nums font-semibold">{px(card.stop)}</span>{card.stopDependsOnCandle ? " at best. " : ". "}
              {setup.stopText(card.dir)}
              {near && far && <div className="text-xs text-brand-mute mt-0.5">Risk {px(near.risk)} to {px(far.risk)} a share ({pct(near.riskPct)} to {pct(far.riskPct)} of price).</div>}
            </Row>
            <Row label="Target">
              <span className="tabular-nums font-semibold">{px(card.target)}</span> ({card.targetName}).
              {near && far && <span className="text-brand-mute"> Reward-to-risk {near.rr.toFixed(2)} at the near close, {far.rr.toFixed(2)} at the far one.</span>}
              {card.targetAdrPct != null && <div className="text-xs text-brand-mute mt-0.5">From the nearest valid close the target is {card.targetAdrPct}% of an average day's range away. <LessonLink id="15.1" /></div>}
            </Row>
            {near && far && (
              <Row label="Size">
                <span className="tabular-nums">{near.sizing.qty === far.sizing.qty ? near.sizing.qty : `${far.sizing.qty} to ${near.sizing.qty}`} shares</span>,
                risking {inr(Math.min(near.sizing.riskRs, far.sizing.riskRs))} to {inr(Math.max(near.sizing.riskRs, far.sizing.riskRs))}.
                <div className="text-xs text-brand-mute mt-0.5">
                  {near.sizing.limitedBy === "capital" ? `Capped by your position limit of ${inr(settings.capital * settings.leverage)}, so less than ${inr(settings.riskRs)} is at risk. ` : ""}
                  Charges take {Math.min(near.sizing.costR, far.sizing.costR).toFixed(2)}R to {Math.max(near.sizing.costR, far.sizing.costR).toFixed(2)}R.
                  After charges the target pays {signedR(far.sizing.netTargetR)} to {signedR(near.sizing.netTargetR)}, a stop costs {signedR(far.sizing.netStopR)} to {signedR(near.sizing.netStopR)}.
                </div>
              </Row>
            )}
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
            {(card.atLevel.length > 0 || card.atTarget.length > 0) && (
              <Row label="Coincides">
                {card.atLevel.length > 0 && <div>At the trigger level: {card.atLevel.map((l) => `${l.label} ${px(l.price)}`).join(", ")}.</div>}
                {card.atTarget.length > 0 && <div>At the target: {card.atTarget.map((l) => `${l.label} ${px(l.price)}`).join(", ")}.</div>}
              </Row>
            )}
            {card.status !== "skip" && (
              <Row label="Still to confirm">
                {chartIds.length > 0 && (
                  <ul className="list-disc pl-4 space-y-0.5">
                    {chartIds.map((id) => <li key={id}>{howFor(card, ctx)(id) ?? CHECKS[id].label}</li>)}
                  </ul>
                )}
                {card.status === "A" && chartIds.includes("ema") && chartIds.includes("volume") && (
                  <div className="text-xs text-brand-mute mt-0.5">For an A, either the 20 EMA or the volume is enough. Without both it is a B.</div>
                )}
                {priceIds.length > 0 && <div className="text-xs text-brand-mute mt-0.5">Also decided by where the candle closes: {priceIds.map((id) => CHECKS[id].label.toLowerCase()).join("; ")}.</div>}
              </Row>
            )}
            {card.notes.length > 0 && (
              <Row label="Note"><ul className="space-y-1 text-[13px]">{card.notes.map((n) => <li key={n}>{n}</li>)}</ul></Row>
            )}
            {track && (
              <Row label="Track record">
                <ul className="text-[13px] space-y-0.5">
                  <TrackLine label="This setup, all grades" row={track.by_kind?.[card.setup]} />
                  {card.status !== "skip" && <TrackLine label={`All ${card.status}-grade trades`} row={track.by_grade?.[card.status]} />}
                </ul>
                <div className="text-[11px] text-brand-mute mt-0.5">The course's sample: 50 large stocks, 58 sessions. How often it worked there, not a probability for this stock today. <LessonLink id="4.5" /></div>
              </Row>
            )}
            <Row label="Checklist now"><CheckList checks={card.checks} ids={CHECK_ORDER} ctxHow={howFor(card, ctx)} /></Row>
          </dl>
          {card.status !== "skip" && <LiveCheck card={card} ctx={ctx} session={session} settings={settings} draft={draft} />}
          <div className="mt-2"><LessonLink id={card.lesson} /></div>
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

// ---- the page -------------------------------------------------------------------------

export function StockView({ plan, session, data, header }: {
  plan: StockPlan; session: string; data?: DataStatus; header?: ReactNode;
}) {
  const state = useIntraday();
  const track = useTrack();
  const { ctx } = plan;
  const note = dayNote(state, session, ctx.sym);
  const open = toNum(note.open);
  const read = Number.isFinite(open) && open > 0 ? openRead(plan, open) : null;
  const f15 = first15Read(ctx, toNum(note.range15));
  const levels = useMemo(() => namedLevels(ctx), [ctx]);
  const [showTyped, setShowTyped] = useState(false);
  const [showSkips, setShowSkips] = useState(false);
  const settings = state.settings;

  const live = plan.cards.filter((c) => c.status !== "skip");
  const skips = plan.cards.filter((c) => c.status === "skip");
  const inPlay = read ? new Set([...read.first, ...read.later].map((c) => c.key)) : null;
  const card = (c: Card, rank?: "first" | "later") =>
    <TradeCard key={c.key} card={c} ctx={ctx} session={session} settings={settings} track={track} rank={rank} />;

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
        <div className="mt-3 space-y-2">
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
        <div className="grid sm:grid-cols-[10rem_12rem_minmax(0,1fr)] gap-3 items-start">
          <Field label="Open price" value={note.open} onChange={(v) => setDayNote(session, ctx.sym, (n) => ({ ...n, open: v }))} />
          <Field label="First 15 minutes: high − low" value={note.range15} onChange={(v) => setDayNote(session, ctx.sym, (n) => ({ ...n, range15: v }))} suffix="₹" />
          <div className="space-y-2 text-sm">
            {!read && <p className="text-brand-mute text-xs pt-5">Type the open to see which cards are in play. The tool cannot see the market: it works from what you type.</p>}
            {read && (
              <Callout tone="info" title={`${OPEN_ZONE_LABEL[read.zone]} · gap ${read.gapPct > 0 ? "+" : ""}${read.gapPct.toFixed(2)}%`}>{read.note}</Callout>
            )}
            {f15 && <Callout tone={f15.band === "quiet" ? "warn" : f15.band === "wide" ? "good" : "info"} title={`First 15 minutes covered ${f15.pct}% of ADR`}>{f15.text} <LessonLink id="15.6" /></Callout>}
          </div>
        </div>
      </Panel>

      <div className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-display font-semibold text-lg">Trade cards</h3>
          <span className="text-xs text-brand-mute">No entry before {RULES.firstEntry} or after {RULES.lastEntry}. Everything out by {RULES.timeExit}.</span>
        </div>
        {read ? (
          <>
            {read.first.filter((c) => c.status !== "skip").map((c) => card(c, "first"))}
            {read.later.filter((c) => c.status !== "skip").map((c) => card(c, "later"))}
            {[...read.first, ...read.later].every((c) => c.status === "skip") && (
              <Callout tone="warn" title="Nothing tradable from this open.">Every setup this open allows is a skip today. Move on to the next stock.</Callout>
            )}
            {live.filter((c) => !inPlay!.has(c.key)).length > 0 && (
              <p className="text-xs text-brand-mute">Not in play from this open: {live.filter((c) => !inPlay!.has(c.key)).map((c) => c.name).join(", ")}.</p>
            )}
          </>
        ) : (
          <>
            {live.map((c) => card(c))}
            {live.length === 0 && <Callout tone="warn" title="No tradable setup today.">Every card is a skip. The reasons are listed below.</Callout>}
          </>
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

      <Panel kicker="On the chart" title="Every level, highest first">
        <div className="overflow-x-auto">
          <table className="w-full text-sm tabular-nums">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-brand-mute">
                <th className="py-1 pr-3 font-semibold">Level</th><th className="py-1 pr-3 font-semibold text-right">Price</th>
                <th className="py-1 font-semibold text-right">From yesterday's close</th>
              </tr>
            </thead>
            <tbody>
              {levels.map((l) => {
                const d = ((l.price - ctx.prev.c) / ctx.prev.c) * 100;
                const tone = l.group === "daily" ? (["daily.tc", "daily.p", "daily.bc"].includes(l.id) ? "bg-indigo-500/10 font-semibold" : "")
                  : l.group === "weekly" ? "text-amber-700" : l.group === "monthly" ? "text-violet-700" : "text-brand-mute";
                return (
                  <tr key={l.id} className={`border-t border-brand-border/60 ${tone}`}>
                    <td className="py-1 pr-3">{l.label}</td>
                    <td className="py-1 pr-3 text-right">{px(l.price)}</td>
                    <td className="py-1 text-right">{d > 0 ? "+" : ""}{d.toFixed(2)}%</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-[11px] text-brand-mute">Daily levels in plain text, the CPR shaded, weekly in amber, monthly in violet. Draw the ones near price on your chart before the open.</p>
      </Panel>
    </div>
  );
}
