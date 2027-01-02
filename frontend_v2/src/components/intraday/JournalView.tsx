// -----------------------------------------------------------------------------
// Intraday tools — the journal.
//
// One journal, two books: a switch at the top moves between paper trades and
// real trades, and each book has its own capital, limits and statistics.
//
// A trade is a plan plus a list of orders. Add as many entries and exits as
// really happened ("half out at 10:40, the rest at the target"); the page
// works out the result of each exit and of the whole trade, in rupees and in
// R, after charges. Saved in this browser the moment you type.
// -----------------------------------------------------------------------------
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  EXIT_REASONS, MISTAKES, capitalState, currentStop, journalStats, limitState, newId, tradeNumbers,
  type Bucket, type CashFlow, type JournalTrade, type Leg, type LegReason, type Mode, type TradeNumbers,
} from "../../lib/intraday/journal";
import { CHECKS, CHECK_ORDER, SETUPS, SETUP_ORDER, setupName, type Dir, type SetupId } from "../../lib/intraday/rules";
import { nowIso, todayIso, updateIntraday, useIntraday } from "../../lib/intraday/store";
import type { SyncStatus } from "../../lib/intraday/sync";
import {
  Callout, DirTag, Field, LessonLink, Panel, Stat, TriMark, TriToggle, btnGhost, btnPrimary, btnSmall, inr, niceDate, pct, px,
  signedInr, signedR, toNum,
} from "./ui";

const patchTrade = (id: string, fn: (t: JournalTrade) => JournalTrade) =>
  updateIntraday((s) => ({ ...s, journal: s.journal.map((t) => (t.id === id ? { ...fn(t), updatedAt: nowIso() } : t)) }));

/** The clock time, but only while the market is open on the trade's own day: otherwise leave the time to be typed. */
const clock = (tradeDate: string): string => {
  const d = new Date();
  const hhmm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return tradeDate === todayIso() && hhmm >= "09:15" && hhmm <= "15:30" ? hhmm : "";
};

/** A number box that lets you type freely and saves whenever the text is a number. */
function NumCell({ value, onChange, className = "", placeholder }: {
  value: number; onChange: (n: number) => void; className?: string; placeholder?: string;
}) {
  const [text, setText] = useState(value ? String(value) : "");
  useEffect(() => { if (toNum(text) !== value && !(text.trim() === "" && value === 0)) setText(value ? String(value) : ""); },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [value]);
  return (
    <input type="number" inputMode="decimal" step="any" value={text} placeholder={placeholder}
           onChange={(e) => { setText(e.target.value); const n = toNum(e.target.value); onChange(Number.isFinite(n) ? n : 0); }}
           className={`w-full min-w-0 rounded-lg ring-1 ring-brand-border bg-brand-soft px-2 py-1.5 text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-teal-600/50 ${className}`} />
  );
}

const cell = "w-full min-w-0 rounded-lg ring-1 ring-brand-border bg-brand-soft px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600/50";
const tone = (x: number) => (x > 0 ? "text-teal-700" : x < 0 ? "text-rose-600" : "");

// ---- one trade --------------------------------------------------------------------

function Legs({ t, n }: { t: JournalTrade; n: TradeNumbers }) {
  const add = (leg: Omit<Leg, "id" | "note">) => patchTrade(t.id, (x) => ({ ...x, legs: [...x.legs, { ...leg, id: newId("l"), note: "" }] }));
  const edit = (id: string, patch: Partial<Leg>) => patchTrade(t.id, (x) => ({ ...x, legs: x.legs.map((l) => (l.id === id ? { ...l, ...patch } : l)) }));
  const drop = (id: string) => patchTrade(t.id, (x) => ({ ...x, legs: x.legs.filter((l) => l.id !== id) }));
  const open = n.openQty;
  const half = Math.floor(open / 2);
  return (
    <div>
      <div className="text-xs font-semibold mb-1">Orders, in the order they filled</div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm min-w-[40rem]">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wide text-brand-mute">
              <th className="py-1 pr-2 font-semibold w-20">Order</th><th className="py-1 pr-2 font-semibold w-24">Time</th>
              <th className="py-1 pr-2 font-semibold w-28">Price</th><th className="py-1 pr-2 font-semibold w-20">Qty</th>
              <th className="py-1 pr-2 font-semibold w-40">Why</th><th className="py-1 pr-2 font-semibold">Note</th>
              <th className="py-1 pr-2 font-semibold text-right w-24">Result</th><th className="w-6" />
            </tr>
          </thead>
          <tbody>
            {t.legs.map((l) => {
              const res = n.exits.find((e) => e.leg.id === l.id);
              return (
                <tr key={l.id} className="border-t border-brand-border/60 align-top">
                  <td className="py-1.5 pr-2 text-xs font-semibold pt-3">{l.kind === "in" ? "Entry" : "Exit"}</td>
                  <td className="py-1.5 pr-2"><input type="time" value={l.time} onChange={(e) => edit(l.id, { time: e.target.value })} className={cell} /></td>
                  <td className="py-1.5 pr-2"><NumCell value={l.price} onChange={(v) => edit(l.id, { price: v })} /></td>
                  <td className="py-1.5 pr-2"><NumCell value={l.qty} onChange={(v) => edit(l.id, { qty: Math.max(0, Math.floor(v)) })} /></td>
                  <td className="py-1.5 pr-2">
                    {l.kind === "out" ? (
                      <select value={l.reason} onChange={(e) => edit(l.id, { reason: e.target.value as LegReason })} className={cell}>
                        {EXIT_REASONS.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
                      </select>
                    ) : (
                      <select value={l.reason === "add" ? "add" : "entry"} onChange={(e) => edit(l.id, { reason: e.target.value as LegReason })} className={cell}>
                        <option value="entry">Entry</option><option value="add">Added to the position</option>
                      </select>
                    )}
                  </td>
                  <td className="py-1.5 pr-2"><input value={l.note} onChange={(e) => edit(l.id, { note: e.target.value })} className={cell} /></td>
                  <td className={`py-1.5 pr-2 text-right tabular-nums text-xs pt-3 ${res ? tone(res.gross) : ""}`}>
                    {res ? <>{signedInr(res.gross)}<div className="text-brand-mute">{signedR(res.r)} · {Math.round(res.share * 100)}%</div></> : ""}
                  </td>
                  <td className="py-1.5 pt-2.5"><button type="button" aria-label="Remove this order" className="text-brand-mute hover:text-rose-600 px-1" onClick={() => drop(l.id)}>×</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <button type="button" className={btnSmall} onClick={() => add({ kind: "in", time: clock(t.date), price: t.plan.entry, qty: n.inQty ? 0 : t.plan.qty, reason: n.inQty ? "add" : "entry" })}>+ Entry</button>
        <button type="button" className={btnSmall} disabled={open < 1} onClick={() => add({ kind: "out", time: clock(t.date), price: 0, qty: open, reason: "manual" })}>+ Exit</button>
        {open >= 2 && <button type="button" className={btnSmall} onClick={() => add({ kind: "out", time: clock(t.date), price: 0, qty: half, reason: "partial" })}>+ Exit half ({half})</button>}
        {open >= 1 && t.plan.target > 0 && <button type="button" className={btnSmall} onClick={() => add({ kind: "out", time: clock(t.date), price: t.plan.target, qty: open, reason: "target" })}>Rest out at the target</button>}
        {open >= 1 && currentStop(t) > 0 && <button type="button" className={btnSmall} onClick={() => add({ kind: "out", time: clock(t.date), price: currentStop(t), qty: open, reason: t.stops.length ? "trail" : "stop" })}>Rest out at the stop</button>}
      </div>
      {n.problems.map((p) => <div key={p} className="mt-2"><Callout tone="bad">{p}</Callout></div>)}
    </div>
  );
}

function TradeEditor({ t, n, onClose }: { t: JournalTrade; n: TradeNumbers; onClose: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const setPlan = (patch: Partial<JournalTrade["plan"]>) => patchTrade(t.id, (x) => ({ ...x, plan: { ...x.plan, ...patch } }));
  const planRisk = (t.plan.entry - t.plan.stop) * t.dir;
  const planRR = planRisk > 0 && t.plan.target > 0 ? ((t.plan.target - t.plan.entry) * t.dir) / planRisk : null;
  const ticked = CHECK_ORDER.filter((id) => t.plan.checks[id] != null);
  return (
    <div className="px-4 pb-4 pt-1 space-y-4 border-t border-brand-border/60">
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2">
        <Field label="Date" type="date" value={t.date} onChange={(v) => patchTrade(t.id, (x) => ({ ...x, date: v }))} />
        <Field label="Stock" type="text" value={t.sym} onChange={(v) => patchTrade(t.id, (x) => ({ ...x, sym: v.toUpperCase() }))} />
        <label className="block text-xs"><span className="text-brand-mute font-medium">Side</span>
          <select value={t.dir} onChange={(e) => patchTrade(t.id, (x) => ({ ...x, dir: (Number(e.target.value) === -1 ? -1 : 1) as Dir }))} className={`${cell} mt-1`}>
            <option value={1}>Long (buy first)</option><option value={-1}>Short (sell first)</option>
          </select></label>
        <label className="block text-xs col-span-2 sm:col-span-1"><span className="text-brand-mute font-medium">Setup</span>
          <select value={t.setup} onChange={(e) => patchTrade(t.id, (x) => ({ ...x, setup: e.target.value as SetupId | "other" }))} className={`${cell} mt-1`}>
            {SETUP_ORDER.map((id) => <option key={id} value={id}>{setupName(id, t.dir)}</option>)}
            <option value="other">Something else</option>
          </select></label>
        <label className="block text-xs"><span className="text-brand-mute font-medium">Grade at entry</span>
          <select value={t.plan.grade} onChange={(e) => setPlan({ grade: e.target.value as JournalTrade["plan"]["grade"] })} className={`${cell} mt-1`}>
            <option value="">not graded</option><option value="A">A</option><option value="B">B</option><option value="C">C</option>
          </select></label>
      </div>

      <div>
        <div className="text-xs font-semibold mb-1">The plan, as it stood before the entry</div>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 items-end">
          <label className="block text-xs"><span className="text-brand-mute font-medium">Planned entry</span><NumCell className="mt-1" value={t.plan.entry} onChange={(v) => setPlan({ entry: v })} /></label>
          <label className="block text-xs"><span className="text-brand-mute font-medium">First stop</span><NumCell className="mt-1" value={t.plan.stop} onChange={(v) => setPlan({ stop: v })} /></label>
          <label className="block text-xs"><span className="text-brand-mute font-medium">Target</span><NumCell className="mt-1" value={t.plan.target} onChange={(v) => setPlan({ target: v })} /></label>
          <label className="block text-xs"><span className="text-brand-mute font-medium">Planned quantity</span><NumCell className="mt-1" value={t.plan.qty} onChange={(v) => setPlan({ qty: Math.max(0, Math.floor(v)) })} /></label>
          <div className="text-xs text-brand-mute pb-2">Reward-to-risk {planRR == null ? "—" : planRR.toFixed(2)}{planRisk > 0 && t.plan.entry > 0 ? ` · stop ${pct((planRisk / t.plan.entry) * 100)} away` : ""}</div>
        </div>
        <p className="mt-1 text-[11px] text-brand-mute">R is always measured against this first stop, even if you move the stop later. That keeps a moved stop from hiding a bigger loss.</p>
      </div>

      <Legs t={t} n={n} />

      <div>
        <div className="text-xs font-semibold mb-1">Stop moves</div>
        {t.stops.length === 0 && <div className="text-xs text-brand-mute">The stop has not been moved. It is at {px(t.plan.stop)}.</div>}
        {t.stops.map((s, i) => (
          <div key={i} className="grid grid-cols-[6rem_7rem_minmax(0,1fr)_1.5rem] gap-2 mt-1 items-center">
            <input type="time" value={s.time} className={cell} onChange={(e) => patchTrade(t.id, (x) => ({ ...x, stops: x.stops.map((y, j) => (j === i ? { ...y, time: e.target.value } : y)) }))} />
            <NumCell value={s.stop} onChange={(v) => patchTrade(t.id, (x) => ({ ...x, stops: x.stops.map((y, j) => (j === i ? { ...y, stop: v } : y)) }))} />
            <input value={s.note} placeholder="why" className={cell} onChange={(e) => patchTrade(t.id, (x) => ({ ...x, stops: x.stops.map((y, j) => (j === i ? { ...y, note: e.target.value } : y)) }))} />
            <button type="button" aria-label="Remove this stop move" className="text-brand-mute hover:text-rose-600" onClick={() => patchTrade(t.id, (x) => ({ ...x, stops: x.stops.filter((_, j) => j !== i) }))}>×</button>
          </div>
        ))}
        <button type="button" className={`${btnSmall} mt-2`} onClick={() => patchTrade(t.id, (x) => ({ ...x, stops: [...x.stops, { time: clock(x.date), stop: n.avgIn || x.plan.entry, note: "" }] }))}>+ Stop moved</button>
        {t.stops.some((s) => (s.stop - t.plan.stop) * t.dir < 0) && (
          <div className="mt-2"><Callout tone="bad">A stop was moved further away from the entry. That is the one move the course rules out: it turns a planned loss into a bigger one.</Callout></div>
        )}
      </div>

      {n.inQty > 0 && (
        <div>
          <div className="text-xs font-semibold mb-1">Result</div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <Stat label="Position" value={n.status === "open" ? `${n.openQty} of ${n.inQty} still open` : `${n.inQty} shares, closed`} sub={`average entry ${px(n.avgIn)}${n.outQty ? ` · average exit ${px(n.avgOut)}` : ""}`} />
            <Stat label="Risk taken" value={inr(n.riskRs)} sub={n.riskPerShare > 0 ? `${px(n.riskPerShare)} a share` : "needs the first stop"} />
            <Stat label={n.status === "open" ? "Booked so far" : "Before charges"} value={signedInr(n.gross)} tone={tone(n.gross)} sub={signedR(n.grossR)} />
            <Stat label="After charges" value={signedInr(n.net)} tone={tone(n.net)} sub={`${signedR(n.netR)} · charges ${inr(n.charges.total, 2)}`} />
          </div>
          <div className="mt-2 text-xs text-brand-mute space-y-0.5">
            {n.status === "closed" && n.allAtTargetR != null && n.grossR != null && (
              <div>Held whole to the target it would have made {signedR(n.allAtTargetR)} before charges. You made {signedR(n.grossR)}. The gap is what the exits you chose cost or saved.</div>
            )}
            {n.slippageR != null && Math.abs(n.slippageR) >= 0.05 && (
              <div>Your average entry was {Math.abs(n.slippageR).toFixed(2)}R {n.slippageR > 0 ? "worse" : "better"} than the planned one.</div>
            )}
            {n.minutes != null && <div>Held for {n.minutes} minutes{n.firstIn ? `, from ${n.firstIn} to ${n.lastOut}` : ""}.</div>}
            {n.status === "open" && currentStop(t) > 0 && (
              <div>If the rest is stopped at {px(currentStop(t))}: {signedInr((currentStop(t) - n.avgIn) * t.dir * n.openQty)} more.</div>
            )}
          </div>
        </div>
      )}

      <div className="grid md:grid-cols-2 gap-4">
        <div>
          <div className="text-xs font-semibold mb-1 flex items-center gap-3">Did you follow the plan? <TriToggle value={t.followed} onChange={(v) => patchTrade(t.id, (x) => ({ ...x, followed: v }))} /></div>
          <div className="text-xs font-semibold mt-3 mb-1">Mistakes, if any</div>
          <div className="flex flex-wrap gap-1.5">
            {MISTAKES.map((m) => {
              const on = t.mistakes.includes(m);
              return (
                <button key={m} type="button" onClick={() => patchTrade(t.id, (x) => ({ ...x, mistakes: on ? x.mistakes.filter((y) => y !== m) : [...x.mistakes, m] }))}
                        className={`rounded-full px-2.5 py-1 text-xs ring-1 ${on ? "bg-rose-600 text-white ring-rose-600" : "bg-brand-soft ring-brand-border text-brand-mute hover:text-brand-text"}`}>{m}</button>
              );
            })}
          </div>
        </div>
        <div className="space-y-2">
          <label className="block text-xs"><span className="text-brand-mute font-medium">Notes: what you saw, what you felt, what you would do again</span>
            <textarea value={t.notes} rows={4} onChange={(e) => patchTrade(t.id, (x) => ({ ...x, notes: e.target.value }))} className={`${cell} mt-1`} /></label>
          <Field label="Chart link (a TradingView snapshot link, for the review)" type="text" value={t.chartUrl} onChange={(v) => patchTrade(t.id, (x) => ({ ...x, chartUrl: v }))} />
        </div>
      </div>

      {ticked.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-brand-mute">The checklist as it stood at the entry{t.plan.window ? ` · valid closes were ${px(t.plan.window.near)} to ${px(t.plan.window.far)}` : ""}</summary>
          <ul className="mt-1 grid sm:grid-cols-2 gap-x-6">
            {ticked.map((id) => <li key={id} className="flex gap-2 py-0.5"><TriMark value={t.plan.checks[id] ?? null} /> {CHECKS[id].label}</li>)}
          </ul>
        </details>
      )}

      <div className="flex flex-wrap justify-between gap-2">
        <button type="button" className={btnGhost} onClick={onClose}>Close</button>
        {confirm ? (
          <span className="flex items-center gap-2 text-xs">Delete this trade for good?
            <button type="button" className={`${btnSmall} !bg-rose-600 !text-white !ring-rose-600`} onClick={() => patchTrade(t.id, (x) => ({ ...x, deleted: true }))}>Yes, delete</button>
            <button type="button" className={btnSmall} onClick={() => setConfirm(false)}>Keep it</button></span>
        ) : <button type="button" className={btnSmall} onClick={() => setConfirm(true)}>Delete trade</button>}
      </div>
    </div>
  );
}

// ---- statistics -------------------------------------------------------------------

function BucketTable({ title, rows, label }: { title: string; rows: Bucket[]; label?: (k: string) => string }) {
  if (!rows.length) return null;
  return (
    <div>
      <div className="text-xs font-semibold mb-1">{title}</div>
      <table className="w-full text-sm tabular-nums">
        <thead><tr className="text-left text-[11px] uppercase tracking-wide text-brand-mute">
          <th className="py-1 font-semibold" /><th className="py-1 font-semibold text-right">Trades</th><th className="py-1 font-semibold text-right">Won</th>
          <th className="py-1 font-semibold text-right">Net R</th><th className="py-1 font-semibold text-right">Net ₹</th></tr></thead>
        <tbody>
          {rows.map((b) => (
            <tr key={b.key} className="border-t border-brand-border/60">
              <td className="py-1 pr-2">{label ? label(b.key) : b.key}</td><td className="py-1 text-right">{b.trades}</td>
              <td className="py-1 text-right">{b.wins}</td><td className={`py-1 text-right ${tone(b.netR)}`}>{signedR(b.netR)}</td>
              <td className={`py-1 text-right ${tone(b.net)}`}>{signedInr(b.net)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Curve({ points }: { points: { r: number }[] }) {
  if (points.length < 2) return null;
  const ys = [0, ...points.map((p) => p.r)];
  const lo = Math.min(...ys), hi = Math.max(...ys), span = hi - lo || 1;
  const W = 600, H = 120, x = (i: number) => (i / (ys.length - 1)) * W, y = (v: number) => H - 6 - ((v - lo) / span) * (H - 12);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-28" role="img" aria-label="Running result in R, trade by trade">
      <line x1={0} x2={W} y1={y(0)} y2={y(0)} stroke="currentColor" className="text-brand-border" strokeDasharray="4 4" />
      <polyline fill="none" strokeWidth={2} className={ys[ys.length - 1]! >= 0 ? "stroke-teal-700" : "stroke-rose-600"} points={ys.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ")} />
    </svg>
  );
}

// ---- the page -------------------------------------------------------------------------

export function JournalView({ sync }: { sync: SyncStatus }) {
  const state = useIntraday();
  const [params, setParams] = useSearchParams();
  const [openId, setOpenId] = useState<string | null>(params.get("open"));
  const [filter, setFilter] = useState<"all" | "open" | "closed">("all");
  const [cashAmt, setCashAmt] = useState("");
  const [cashNote, setCashNote] = useState("");
  const [showCash, setShowCash] = useState(false);
  const mode = state.mode;
  const st = state.settings;
  useEffect(() => { if (params.get("open")) setParams({}, { replace: true }); }, [params, setParams]);

  const rows = useMemo(() => state.journal.filter((t) => !t.deleted && t.mode === mode)
    .map((t) => ({ t, n: tradeNumbers(t, st.rates) }))
    .sort((a, b) => (a.t.date + a.t.createdAt < b.t.date + b.t.createdAt ? 1 : -1)), [state.journal, mode, st.rates]);
  const stats = useMemo(() => journalStats(state.journal, mode, st.rates), [state.journal, mode, st.rates]);
  const cap = useMemo(() => capitalState(state.journal, state.cash, mode, st), [state.journal, state.cash, mode, st]);
  const limits = useMemo(() => limitState(state.journal, mode, todayIso(), st), [state.journal, mode, st]);
  const shown = rows.filter((r) => filter === "all" || (filter === "open" ? r.n.status !== "closed" : r.n.status === "closed"));
  const flows = state.cash.filter((c) => c.mode === mode);

  const setMode = (m: Mode) => updateIntraday((s) => ({ ...s, mode: m }));
  const addTrade = () => {
    const now = nowIso();
    const t: JournalTrade = {
      id: newId("t"), mode, date: todayIso(), sym: "", dir: 1, setup: "cpr_break",
      plan: { entry: 0, stop: 0, target: 0, qty: 0, rr: 0, grade: "", checks: {}, window: null },
      legs: [], stops: [], mistakes: [], followed: null, notes: "", chartUrl: "", createdAt: now, updatedAt: now,
    };
    updateIntraday((s) => ({ ...s, journal: [...s.journal, t] }));
    setOpenId(t.id);
    setFilter("all");
  };
  const addCash = (sign: 1 | -1) => {
    const amt = toNum(cashAmt);
    if (!Number.isFinite(amt) || amt <= 0) return;
    const c: CashFlow = { id: newId("c"), mode, date: todayIso(), amount: sign * amt, note: cashNote.trim(), at: nowIso() };
    updateIntraday((s) => ({ ...s, cash: [...s.cash, c] }));
    setCashAmt(""); setCashNote("");
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl ring-1 ring-brand-border overflow-hidden text-sm font-semibold">
          {(["paper", "real"] as const).map((m) => (
            <button key={m} type="button" onClick={() => setMode(m)}
                    className={`px-4 py-2 ${mode === m ? (m === "real" ? "bg-amber-500 text-white" : "bg-teal-700 text-white") : "bg-brand-panel text-brand-mute hover:text-brand-text"}`}>
              {m === "paper" ? "Paper trades" : "Real trades"}
            </button>
          ))}
        </div>
        <button type="button" className={btnPrimary} onClick={addTrade}>New {mode} trade</button>
      </div>
      <p className="text-xs text-brand-mute -mt-2">{sync.message}</p>

      {limits.stop && <Callout tone="bad" title="Stop. No new trade.">{limits.stop}</Callout>}

      <Panel kicker={mode === "paper" ? "Paper book" : "Real book"} title="Capital"
             right={<button type="button" className={btnSmall} onClick={() => setShowCash((o) => !o)}>{showCash ? "Hide" : "Add or take out money"}</button>}>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          <Stat label={mode === "paper" ? "Starting capital" : "Money put in"} value={inr(cap.start + cap.added)} sub={mode === "paper" ? "from Settings" + (cap.added ? `, ${signedInr(cap.added)} moved` : "") : flows.length ? `${flows.length} movement${flows.length === 1 ? "" : "s"}` : "none recorded yet"} />
          <Stat label="Result so far" value={signedInr(cap.net)} tone={tone(cap.net)} sub="after charges" />
          <Stat label="Capital now" value={inr(cap.now)} sub={cap.start + cap.added > 0 ? `${cap.net >= 0 ? "+" : "−"}${pct(Math.abs(cap.net / (cap.start + cap.added)) * 100)}` : undefined} />
          <Stat label="Held as margin" value={inr(cap.inUse)} sub={`open positions at ${st.leverage}×`} />
          <Stat label="Free to use" value={inr(cap.free)} tone={cap.free < 0 ? "text-rose-600" : ""} sub={`buys up to ${inr(Math.max(0, cap.free) * st.leverage)}`} />
        </div>
        {mode === "real" && flows.length === 0 && (
          <div className="mt-3"><Callout tone="info">Record the money you moved into your trading account, so "capital now" means something.</Callout></div>
        )}
        {showCash && (
          <div className="mt-3">
            <div className="grid grid-cols-2 sm:grid-cols-[10rem_minmax(0,1fr)_auto_auto] gap-2 items-end">
              <Field label="Amount" value={cashAmt} onChange={setCashAmt} suffix="₹" />
              <Field label="Note" type="text" value={cashNote} onChange={setCashNote} />
              <button type="button" className={btnGhost} onClick={() => addCash(1)}>Add</button>
              <button type="button" className={btnGhost} onClick={() => addCash(-1)}>Take out</button>
            </div>
            {flows.length > 0 && (
              <ul className="mt-2 text-xs divide-y divide-brand-border/60">
                {flows.map((c) => (
                  <li key={c.id} className="flex items-center gap-3 py-1 tabular-nums">
                    <span className="text-brand-mute">{c.date}</span><span className={tone(c.amount)}>{signedInr(c.amount)}</span><span className="flex-1">{c.note}</span>
                    <button type="button" className="text-brand-mute hover:text-rose-600" aria-label="Remove this movement" onClick={() => updateIntraday((s) => ({ ...s, cash: s.cash.filter((x) => x.id !== c.id) }))}>×</button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Panel>

      <Panel kicker={`${rows.length} trade${rows.length === 1 ? "" : "s"} in this book`} title="Trades"
             right={
               <div className="inline-flex rounded-lg ring-1 ring-brand-border overflow-hidden text-xs font-semibold">
                 {(["all", "open", "closed"] as const).map((f) => (
                   <button key={f} type="button" onClick={() => setFilter(f)} className={`px-3 py-1.5 capitalize ${filter === f ? "bg-teal-700 text-white" : "bg-brand-soft text-brand-mute"}`}>{f}</button>
                 ))}
               </div>}>
        {shown.length === 0 && (
          <p className="py-4 text-sm text-brand-mute">
            {rows.length === 0 ? `No ${mode} trades yet. Log one from a trade card on a stock's page, or with "New ${mode} trade" above.` : "Nothing matches this filter."}
          </p>
        )}
        <div className="divide-y divide-brand-border/60 -mx-4">
          {shown.map(({ t, n }) => (
            <div key={t.id}>
              <button type="button" onClick={() => setOpenId((id) => (id === t.id ? null : t.id))}
                      className="w-full px-4 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-left text-sm hover:bg-brand-soft/60">
                <span className="text-xs text-brand-mute tabular-nums w-20">{t.date}</span>
                <span className="font-semibold w-28 truncate">{t.sym || "(no stock yet)"}</span>
                <DirTag dir={t.dir} />
                <span className="text-xs text-brand-mute flex-1 min-w-[8rem] truncate">{t.setup === "other" ? "Other setup" : SETUPS[t.setup].name}{t.plan.grade ? ` · ${t.plan.grade}` : ""}{t.mistakes.length ? ` · ${t.mistakes.length} mistake${t.mistakes.length === 1 ? "" : "s"}` : ""}</span>
                <span className={`text-[11px] font-bold rounded-full px-2 py-0.5 ${n.status === "open" ? "bg-amber-500 text-white" : n.status === "planned" ? "bg-brand-soft text-brand-mute ring-1 ring-brand-border" : "bg-brand-soft text-brand-text ring-1 ring-brand-border"}`}>
                  {n.status === "open" ? `open ${n.openQty}/${n.inQty}` : n.status === "planned" ? "no entry yet" : "closed"}
                </span>
                <span className={`tabular-nums w-20 text-right font-semibold ${tone(n.net)}`}>{n.inQty ? signedInr(n.net) : ""}</span>
                <span className={`tabular-nums w-16 text-right text-xs ${tone(n.netR ?? 0)}`}>{n.inQty ? signedR(n.netR) : ""}</span>
              </button>
              {openId === t.id && <TradeEditor t={t} n={n} onClose={() => setOpenId(null)} />}
            </div>
          ))}
        </div>
      </Panel>

      {stats.closed > 0 && (
        <Panel kicker={`${stats.closed} closed trade${stats.closed === 1 ? "" : "s"}`} title="What the book says">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <Stat label="Winners" value={stats.winPct == null ? "—" : `${stats.winPct}%`} sub={`${stats.wins} won · ${stats.losses} lost`} />
            <Stat label="Average per trade" value={signedR(stats.expectancyR)} tone={tone(stats.expectancyR ?? 0)} sub="after charges" />
            <Stat label="Average win / loss" value={`${signedR(stats.avgWinR)} / ${signedR(stats.avgLossR)}`} />
            <Stat label="Deepest fall" value={`${stats.maxDrawdownR.toFixed(2)}R`} sub="from a peak of the running total" />
            <Stat label="Total" value={signedR(stats.netR)} tone={tone(stats.netR)} sub={signedInr(stats.net)} />
            <Stat label="Charges paid" value={inr(stats.charges, 2)} sub={stats.gross ? `against ${signedInr(stats.gross)} before charges` : undefined} />
            <Stat label="Followed the plan" value={stats.followedPct == null ? "—" : `${stats.followedPct}%`} sub="of the trades you marked" />
            <Stat label="Still open" value={stats.open} />
          </div>
          <div className="mt-3"><Curve points={stats.curve} /></div>
          {stats.closed < 50 && (
            <div className="mt-2"><Callout tone="info">With {stats.closed} trade{stats.closed === 1 ? "" : "s"} these numbers are mostly luck. The course shows that even 50 trades cannot prove a method works, and that five losses in a row are normal. Judge yourself on whether you followed the plan. <LessonLink id="7.3" /></Callout></div>
          )}
          <div className="mt-4 grid md:grid-cols-2 gap-6">
            <BucketTable title="By setup" rows={stats.bySetup} label={(k) => (k === "other" ? "Other" : SETUPS[k as SetupId]?.name ?? k)} />
            <BucketTable title="By grade" rows={stats.byGrade} label={(k) => (k === "none" ? "Not graded" : `Grade ${k}`)} />
            <BucketTable title="By mistake" rows={stats.byMistake} />
            <BucketTable title="By hour of entry" rows={stats.byHour} />
          </div>
        </Panel>
      )}
      <p className="text-[11px] text-brand-mute">Showing {niceDate(todayIso())}. Dates and times are the ones you type.</p>
    </div>
  );
}
