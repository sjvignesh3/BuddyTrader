// -----------------------------------------------------------------------------
// Paper journal — every paper trade, from the replay trainer or typed in after
// a live paper session. Unlike the main Journal it records the things an
// intraday review needs: direction, planned stop and target, entry and exit
// times, the setup, and which rules were broken. Results are in R and in
// rupees after costs (lib/learnProgress.journalStats).
// -----------------------------------------------------------------------------
import { useState } from "react";
import { Link } from "react-router-dom";
import { fmtPx } from "./CandleChart";
import { DirToggle, Num, Stat } from "./Calculators";
import { Note } from "./Blocks";
import { StepBtn } from "./DayChart";
import { checkPlan, type Direction } from "../../lib/learnCpr";
import { MISTAKE_TAGS, journalStats, tradeNumbers, type PaperTrade } from "../../lib/learnProgress";
import { nowIso, todayIso, updateLearn, useLearn } from "../../lib/learnStore";

const SETUPS = ["TC / BC retest", "Break out of the CPR", "R1 / S1 breakout", "Trend continuation", "Range trade", "Other"];
const TARGET_TRADES = 50;
const rTxt = (x: number) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(2)}R`;
const inr = (x: number) => `${x < 0 ? "−" : ""}₹${Math.abs(Math.round(x)).toLocaleString("en-IN")}`;

function csv(trades: PaperTrade[]): string {
  const head = ["date", "symbol", "source", "side", "setup", "grade", "entry_time", "entry", "stop", "target",
                "qty", "exit_time", "exit", "exit_how", "r_gross", "r_net", "net_rs", "cost_rs", "rule_breaks", "notes"];
  const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = trades.map((t) => {
    const n = tradeNumbers(t);
    return [t.date, t.symbol, t.source, t.direction > 0 ? "long" : "short", t.setup, t.grade, t.entryTime, t.entry,
            t.stop, t.target, t.qty, t.exitTime, t.exit ?? "", t.exitHow, n?.r ?? "", n?.rNet ?? "", n?.netPnl ?? "",
            n?.cost ?? "", t.mistakes.join("; "), t.notes].map(esc).join(",");
  });
  return [head.join(","), ...rows].join("\n");
}

export default function PaperJournal() {
  const state = useLearn();
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const trades = [...state.paper].sort((a, b) =>
    (a.date + a.entryTime + a.createdAt < b.date + b.entryTime + b.createdAt ? 1 : -1));
  const st = journalStats(state.paper);
  const patch = (id: string, change: Partial<PaperTrade>) =>
    updateLearn((s) => ({ ...s, paper: s.paper.map((t) => (t.id === id ? { ...t, ...change } : t)) }));
  const remove = (id: string) => updateLearn((s) => ({ ...s, paper: s.paper.filter((t) => t.id !== id) }));
  const download = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv(trades)], { type: "text/csv" }));
    a.download = `plutus-paper-journal-${todayIso()}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div>
      <h1 className="font-display text-3xl font-bold tracking-tight">Paper journal</h1>
      <p className="mt-2 text-brand-mute leading-relaxed">
        Every paper trade, in R and in rupees after costs. Replay sessions log here by themselves; add live paper trades
        by hand. The journal is the test of whether the method works for you — judge it at {TARGET_TRADES} trades, not at five.
      </p>

      <div className="mt-4 grid grid-cols-2 sm:grid-cols-5 gap-2">
        <Stat label="Closed trades" value={`${st.closed} / ${TARGET_TRADES}`} />
        <Stat label="Win rate" value={st.closed ? `${st.winRate}%` : "–"} />
        <Stat label="Average per trade, after costs" value={st.closed ? rTxt(st.expectancyR) : "–"}
              tone={st.expectancyR > 0 ? "text-teal-700" : st.expectancyR < 0 ? "text-rose-700" : ""} />
        <Stat label="Total after costs" value={st.closed ? `${rTxt(st.totalNetR)} · ${inr(st.totalNet)}` : "–"}
              tone={st.totalNetR > 0 ? "text-teal-700" : st.totalNetR < 0 ? "text-rose-700" : ""} />
        <Stat label="Average win" value={st.wins ? rTxt(st.avgWinR) : "–"} />
        <Stat label="Average loss" value={st.closed - st.wins ? `−${st.avgLossR.toFixed(2)}R` : "–"} />
        <Stat label="Costs paid" value={st.closed ? inr(st.totalCost) : "–"} />
        <Stat label="Longest losing run" value={st.closed ? st.worstStreak : "–"} />
        <Stat label="Followed every rule" value={st.closed ? `${st.cleanPct}%` : "–"}
              tone={st.closed && st.cleanPct >= 90 ? "text-teal-700" : st.closed ? "text-rose-700" : ""} />
        <Stat label="Graded A or B" value={st.closed ? `${st.gradedPct}%` : "–"} />
      </div>
      <div className="mt-2 h-2 rounded-full bg-brand-soft ring-1 ring-brand-border overflow-hidden">
        <div className="h-full bg-teal-600" style={{ width: `${Math.min(100, (st.closed / TARGET_TRADES) * 100)}%` }} />
      </div>

      {st.closed >= 10 && (
        <Note kind="key" title="Reading these numbers">
          {st.closed < TARGET_TRADES
            ? `With ${st.closed} trades the average per trade is still mostly luck — it can swing by half an R either way. Keep the rules fixed and keep going to ${TARGET_TRADES}.`
            : st.expectancyR > 0.1
              ? "Positive after costs over 50 trades. That is a reason to continue carefully, not proof: check that the profit is not from one or two outsized winners, and that rule-break trades are not carrying it."
              : "Not positive after costs over 50 trades. That is a real result. Before any real money, look at which setup and which rule breaks cost the most (below), fix one thing, and run another 50."}
        </Note>
      )}

      {(st.bySetup.length > 0 || st.mistakes.length > 0) && (
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div className="rounded-2xl bg-brand-panel ring-1 ring-brand-border p-4">
            <div className="font-display font-semibold">By setup</div>
            <table className="mt-2 w-full text-sm tabular-nums">
              <tbody>
                {st.bySetup.map((s) => (
                  <tr key={s.setup} className="border-t border-brand-border first:border-0">
                    <td className="py-1.5">{s.setup}</td>
                    <td className="py-1.5 text-right text-brand-mute">{s.trades} · {s.winRate}% wins</td>
                    <td className={`py-1.5 text-right font-semibold ${s.netR > 0 ? "text-teal-700" : "text-rose-700"}`}>{rTxt(s.netR)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="rounded-2xl bg-brand-panel ring-1 ring-brand-border p-4">
            <div className="font-display font-semibold">Rule breaks</div>
            {st.mistakes.length === 0 ? (
              <p className="mt-2 text-sm text-brand-mute">None logged. Keep it that way.</p>
            ) : (
              <table className="mt-2 w-full text-sm tabular-nums">
                <tbody>
                  {st.mistakes.map((m) => (
                    <tr key={m.tag} className="border-t border-brand-border first:border-0">
                      <td className="py-1.5">{m.tag}</td>
                      <td className="py-1.5 text-right font-semibold text-rose-700">{m.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      <div className="mt-5 flex flex-wrap gap-2">
        <StepBtn primary onClick={() => setAdding((v) => !v)}>{adding ? "Close the form" : "Add a paper trade"}</StepBtn>
        <Link to="/learn/replay" className="px-3 py-1.5 rounded-lg text-xs font-semibold ring-1 ring-brand-border bg-brand-panel">
          Play a replay session
        </Link>
        {trades.length > 0 && <StepBtn onClick={download}>Download as CSV</StepBtn>}
      </div>
      {adding && <AddTrade onDone={() => setAdding(false)} />}

      {trades.length === 0 ? (
        <p className="mt-6 text-sm text-brand-mute">No paper trades yet. Play a replay session, or add one by hand.</p>
      ) : (
        <div className="mt-5 space-y-2">
          {trades.map((t) => {
            const n = tradeNumbers(t);
            const isOpen = openId === t.id;
            return (
              <div key={t.id} className="rounded-2xl bg-brand-panel ring-1 ring-brand-border">
                <button type="button" onClick={() => setOpenId(isOpen ? null : t.id)}
                        className="w-full text-left px-4 py-3 grid grid-cols-[1fr_auto] gap-3 items-center">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold flex flex-wrap items-center gap-x-2">
                      <span>{t.symbol}</span>
                      <span className={t.direction > 0 ? "text-teal-700" : "text-rose-700"}>{t.direction > 0 ? "Long" : "Short"}</span>
                      <span className="text-brand-mute font-normal">{t.date} {t.entryTime}</span>
                      {t.source === "replay" && <span className="px-1.5 rounded bg-brand-soft ring-1 ring-brand-border text-[10px] font-bold uppercase tracking-wider text-brand-mute">Replay</span>}
                    </div>
                    <div className="text-xs text-brand-mute tabular-nums truncate">
                      {t.setup || "No setup"} · in {fmtPx(t.entry)} · stop {fmtPx(t.stop)} · target {fmtPx(t.target)} · {t.qty} sh
                      {t.exit !== null && ` · out ${fmtPx(t.exit)} (${t.exitHow || "exit"})`}
                      {t.mistakes.length > 0 && <span className="text-rose-700"> · {t.mistakes.length} rule break{t.mistakes.length === 1 ? "" : "s"}</span>}
                    </div>
                  </div>
                  <div className="text-right tabular-nums">
                    {n ? (
                      <>
                        <div className={`font-semibold ${n.rNet > 0 ? "text-teal-700" : "text-rose-700"}`}>{rTxt(n.rNet)}</div>
                        <div className="text-xs text-brand-mute">{inr(n.netPnl)}</div>
                      </>
                    ) : <span className="text-xs font-semibold text-amber-700">Open</span>}
                  </div>
                </button>
                {isOpen && (
                  <div className="px-4 pb-4 border-t border-brand-border pt-3 space-y-3">
                    {n && (
                      <div className="text-xs text-brand-mute tabular-nums">
                        Before costs {rTxt(n.r)} ({inr(n.grossPnl)}) · costs {inr(n.cost)} ({n.costR.toFixed(2)}R)
                      </div>
                    )}
                    {t.exit === null && <CloseTrade trade={t} onClose={(exit, time, how) => patch(t.id, { exit, exitTime: time, exitHow: how })} />}
                    <div className="flex flex-wrap gap-3 items-end">
                      <label className="block text-xs">
                        <span className="text-brand-mute font-medium">Setup</span>
                        <select value={t.setup} onChange={(e) => patch(t.id, { setup: e.target.value })}
                                className="mt-1 block rounded-lg ring-1 ring-brand-border bg-brand-soft px-2.5 py-1.5 text-sm">
                          {[...new Set([t.setup, ...SETUPS])].filter(Boolean).map((x) => <option key={x}>{x}</option>)}
                        </select>
                      </label>
                      <label className="block text-xs">
                        <span className="text-brand-mute font-medium">Grade you gave it before entry</span>
                        <select value={t.grade} onChange={(e) => patch(t.id, { grade: e.target.value as PaperTrade["grade"] })}
                                className="mt-1 block rounded-lg ring-1 ring-brand-border bg-brand-soft px-2.5 py-1.5 text-sm">
                          {["", "A", "B", "C"].map((x) => <option key={x} value={x}>{x || "Not graded"}</option>)}
                        </select>
                      </label>
                    </div>
                    <div>
                      <div className="text-xs text-brand-mute font-medium">Rule breaks on this trade</div>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {[...new Set([...MISTAKE_TAGS, ...t.mistakes])].map((tag) => {
                          const on = t.mistakes.includes(tag);
                          return (
                            <button key={tag} type="button"
                                    onClick={() => patch(t.id, { mistakes: on ? t.mistakes.filter((m) => m !== tag) : [...t.mistakes, tag] })}
                                    className={`px-2 py-1 rounded-lg text-xs ring-1 ${on
                                      ? "bg-rose-600 text-white ring-rose-600" : "bg-brand-soft ring-brand-border text-brand-mute"}`}>
                              {tag}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <label className="block text-xs">
                      <span className="text-brand-mute font-medium">Notes — why you took it, what you saw, what you would do differently</span>
                      <textarea defaultValue={t.notes} rows={3} onBlur={(e) => patch(t.id, { notes: e.target.value })}
                                className="mt-1 w-full rounded-xl ring-1 ring-brand-border bg-brand-soft px-3 py-2 text-sm
                                           focus:outline-none focus:ring-2 focus:ring-teal-600/50" />
                    </label>
                    <button type="button" onClick={() => remove(t.id)} className="text-xs font-semibold text-rose-700">
                      Delete this trade
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function CloseTrade({ trade, onClose }: {
  trade: PaperTrade; onClose: (exit: number, time: string, how: string) => void;
}) {
  const [exit, setExit] = useState("");
  const [time, setTime] = useState("");
  const [how, setHow] = useState("Target");
  const ok = Number(exit) > 0;
  return (
    <div className="rounded-xl bg-amber-50 ring-1 ring-amber-200 p-3">
      <div className="text-xs font-semibold text-amber-900">Close this trade ({trade.qty} shares)</div>
      <div className="mt-2 flex flex-wrap gap-3 items-end">
        <div className="w-28"><Num label="Exit price" value={exit} onChange={setExit} /></div>
        <label className="block text-xs">
          <span className="text-brand-mute font-medium">Exit time</span>
          <input type="time" value={time} onChange={(e) => setTime(e.target.value)}
                 className="mt-1 block rounded-lg ring-1 ring-brand-border bg-white px-2.5 py-1.5 text-sm" />
        </label>
        <label className="block text-xs">
          <span className="text-brand-mute font-medium">How</span>
          <select value={how} onChange={(e) => setHow(e.target.value)}
                  className="mt-1 block rounded-lg ring-1 ring-brand-border bg-white px-2.5 py-1.5 text-sm">
            {["Target", "Stop", "Manual exit", "Time exit"].map((x) => <option key={x}>{x}</option>)}
          </select>
        </label>
        <StepBtn primary disabled={!ok} onClick={() => onClose(Number(exit), time, how)}>Close trade</StepBtn>
      </div>
    </div>
  );
}

function AddTrade({ onDone }: { onDone: () => void }) {
  const settings = useLearn().settings;
  const [date, setDate] = useState(todayIso());
  const [symbol, setSymbol] = useState("");
  const [dir, setDir] = useState<Direction>(1);
  const [entryTime, setEntryTime] = useState("");
  const [entry, setEntry] = useState("");
  const [stop, setStop] = useState("");
  const [target, setTarget] = useState("");
  const [qty, setQty] = useState("");
  const [setup, setSetup] = useState<string>(SETUPS[0] ?? "Other");
  const [grade, setGrade] = useState<PaperTrade["grade"]>("");
  const chk = checkPlan({ direction: dir, entry: Number(entry), stop: Number(stop), target: Number(target) });
  const riskRs = Math.round((settings.capital * settings.riskPct) / 100);
  const suggested = chk.valid ? Math.floor(riskRs / chk.riskPerShare) : 0;
  const ok = chk.valid && symbol.trim() !== "" && Number(qty) >= 1;
  const save = () => {
    const stamp = nowIso();
    const t: PaperTrade = {
      id: `m-${stamp}`, source: "manual", date, symbol: symbol.trim().toUpperCase(), direction: dir,
      entry: Number(entry), stop: Number(stop), target: Number(target), qty: Math.floor(Number(qty)),
      exit: null, entryTime, exitTime: "", exitHow: "", setup, grade, notes: "", mistakes: [], createdAt: stamp,
    };
    updateLearn((s) => ({ ...s, paper: [...s.paper, t] }));
    onDone();
  };
  return (
    <div className="mt-3 rounded-2xl bg-brand-panel ring-1 ring-brand-border shadow-card p-4">
      <h3 className="font-display font-semibold text-lg">New paper trade</h3>
      <p className="text-xs text-brand-mute">Write it down before the outcome is known. The stop and target are part of the entry, not something to fill in later.</p>
      <div className="mt-3"><DirToggle value={dir} onChange={setDir} /></div>
      <div className="mt-3 grid gap-3 grid-cols-2 sm:grid-cols-4">
        <label className="block text-xs">
          <span className="text-brand-mute font-medium">Date</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)}
                 className="mt-1 w-full rounded-lg ring-1 ring-brand-border bg-brand-soft px-2.5 py-1.5 text-sm" />
        </label>
        <label className="block text-xs">
          <span className="text-brand-mute font-medium">Symbol</span>
          <input value={symbol} onChange={(e) => setSymbol(e.target.value)} placeholder="e.g. SBIN" maxLength={20}
                 className="mt-1 w-full rounded-lg ring-1 ring-brand-border bg-brand-soft px-2.5 py-1.5 text-sm uppercase" />
        </label>
        <label className="block text-xs">
          <span className="text-brand-mute font-medium">Entry time</span>
          <input type="time" value={entryTime} onChange={(e) => setEntryTime(e.target.value)}
                 className="mt-1 w-full rounded-lg ring-1 ring-brand-border bg-brand-soft px-2.5 py-1.5 text-sm" />
        </label>
        <label className="block text-xs">
          <span className="text-brand-mute font-medium">Setup</span>
          <select value={setup} onChange={(e) => setSetup(e.target.value)}
                  className="mt-1 w-full rounded-lg ring-1 ring-brand-border bg-brand-soft px-2.5 py-1.5 text-sm">
            {SETUPS.map((x) => <option key={x}>{x}</option>)}
          </select>
        </label>
        <Num label="Entry" value={entry} onChange={setEntry} />
        <Num label="Stop" value={stop} onChange={setStop} />
        <Num label="Target" value={target} onChange={setTarget} />
        <Num label={suggested ? `Quantity (₹${riskRs} risk → ${suggested})` : "Quantity"} value={qty} onChange={setQty} step="1" />
        <label className="block text-xs">
          <span className="text-brand-mute font-medium">Your grade</span>
          <select value={grade} onChange={(e) => setGrade(e.target.value as PaperTrade["grade"])}
                  className="mt-1 w-full rounded-lg ring-1 ring-brand-border bg-brand-soft px-2.5 py-1.5 text-sm">
            {["", "A", "B", "C"].map((x) => <option key={x} value={x}>{x || "Not graded"}</option>)}
          </select>
        </label>
      </div>
      {entry && stop && target && !chk.valid && <p className="mt-2 text-xs text-rose-700">{chk.problem}</p>}
      {chk.valid && (
        <p className="mt-2 text-xs text-brand-mute tabular-nums">
          Reward : risk {chk.rr.toFixed(2)} · stop {chk.riskPct.toFixed(2)}% away
          {chk.rr < 1.5 && <span className="text-rose-700"> · under the 1.5 rule</span>}
        </p>
      )}
      <div className="mt-3 flex gap-2">
        <StepBtn primary disabled={!ok} onClick={save}>Save as an open trade</StepBtn>
        <StepBtn onClick={onDone}>Cancel</StepBtn>
      </div>
    </div>
  );
}
