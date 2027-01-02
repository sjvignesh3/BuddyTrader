// -----------------------------------------------------------------------------
// Replay trainer — paper trading for people who cannot watch the live market.
//
// A real session is revealed one 5-minute candle at a time, stock and date
// hidden. The learner plans a trade (direction, stop, target — typed or picked
// on the chart), enters at the close of the current candle, and the next
// candles decide the exit (lib/learnReplay.ts). Rule breaks are tagged at
// entry. When the day ends the trades go into the paper journal, with costs.
// -----------------------------------------------------------------------------
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useDay, useIndex } from "../../learn/data";
import type { DayData, Layer, ReplayRef } from "../../learn/types";
import { ChartFrame, DayChart, DayFacts, Legend, Loading, StepBtn, ruleOverlay, type TradeOverlay } from "./DayChart";
import { fmtPx, type ChartLine, type ChartMark } from "./CandleChart";
import { DirToggle, Num, Stat } from "./Calculators";
import { Note } from "./Blocks";
import { Checklist, KIND_LABEL } from "./ScenarioTrainer";
import { checkPlan, sizePosition, tradeResult, type Direction } from "../../lib/learnCpr";
import { TIME_EXIT, entryWarnings, stepTrade, tightenProblem, type ClosedTrade, type OpenTrade } from "../../lib/learnReplay";
import type { PaperTrade } from "../../lib/learnProgress";
import { nowIso, updateLearn, useLearn } from "../../lib/learnStore";

const LAYERS: Layer[] = ["cpr", "pivots", "weekly", "monthly", "vwap", "ema", "volume", "prevhl"];
const SETUPS = ["TC / BC retest", "Break out of the CPR", "R1 / S1 breakout", "Trend continuation", "Range trade", "Other"];
const START = 3;   // the first 15 minutes are shown before the first decision

const rTxt = (x: number) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(2)}R`;
const inr = (x: number) => `${x < 0 ? "−" : ""}₹${Math.abs(Math.round(x)).toLocaleString("en-IN")}`;

export default function ReplayTrainer() {
  const ix = useIndex();
  const state = useLearn();
  const [ref, setRef] = useState<ReplayRef | null>(null);

  if (!ix.data) return <Loading error={ix.error} what="replay list" />;
  const all = ix.data.replays;
  const played = all.filter((r) => state.replays[r.id]);
  const start = () => {
    const pool = all.filter((r) => !state.replays[r.id]);
    const from = pool.length ? pool : all;
    setRef(from[Math.floor(Math.random() * from.length)] ?? null);
    window.scrollTo(0, 0);
  };
  const totalR = played.reduce((s, r) => s + (state.replays[r.id]?.netR ?? 0), 0);
  const trades = played.reduce((s, r) => s + (state.replays[r.id]?.trades ?? 0), 0);

  return (
    <div>
      <h1 className="font-display text-3xl font-bold tracking-tight">Replay trainer</h1>
      <p className="mt-2 text-brand-mute leading-relaxed">
        Paper trading without market hours. A real session plays one 5-minute candle at a time with the stock and date
        hidden. Plan, enter, manage and exit as if it were live — every trade lands in your paper journal, costs included.
      </p>
      {!ref && ix.data.practice && (
        <p className="mt-1 text-xs text-brand-mute">
          {all.length} sessions: {all.length - ix.data.practice.replays} from the course's {ix.data.source.stocks} stocks
          and {ix.data.practice.replays} from other F&O stocks. Four in ten hold an A or B setup; you are not told which.
        </p>
      )}
      {!ref ? (
        <>
          <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-2">
            <Stat label="Sessions played" value={`${played.length} / ${all.length}`} />
            <Stat label="Trades taken" value={trades} />
            <Stat label="Result after costs" value={played.length ? rTxt(totalR) : "–"}
                  tone={totalR > 0 ? "text-teal-700" : totalR < 0 ? "text-rose-700" : ""} />
            <Stat label="Sessions with no trade" value={played.filter((r) => state.replays[r.id]?.trades === 0).length} />
          </div>
          <Note kind="key" title="Your rules for every session">
            Risk per trade: ₹{Math.round((state.settings.capital * state.settings.riskPct) / 100)} ({state.settings.riskPct}% of
            ₹{state.settings.capital.toLocaleString("en-IN")}). At most {state.settings.maxTradesPerDay} trades a day. Stop for
            the day at −{state.settings.dailyLossR}R. No entries before 9:30 or after 14:30; everything is closed at {TIME_EXIT}.
            Taking no trade is a valid session — in our sample most days gave no A or B setup.
          </Note>
          <div className="mt-4 flex flex-wrap gap-2">
            <StepBtn primary onClick={start}>{played.length ? "Start the next session" : "Start a session"}</StepBtn>
            <Link to="/learn/journal" className="px-3 py-1.5 rounded-lg text-xs font-semibold ring-1 ring-brand-border bg-brand-panel">
              Open the paper journal
            </Link>
          </div>
          {played.length >= all.length && (
            <p className="mt-3 text-xs text-brand-mute">You have played every saved session; new starts repeat them at random.</p>
          )}
        </>
      ) : (
        <Session key={ref.id} replay={ref} onDone={() => setRef(null)} />
      )}
    </div>
  );
}

function Session({ replay, onDone }: { replay: ReplayRef; onDone: () => void }) {
  const day = useDay(replay.id);
  if (!day.data) return <Loading error={day.error} />;
  return <Play day={day.data} replay={replay} onDone={onDone} />;
}

function Play({ day, replay, onDone }: { day: DayData; replay: ReplayRef; onDone: () => void }) {
  const settings = useLearn().settings;
  const full = day.c.length;
  const [n, setN] = useState(START);
  const [open, setOpen] = useState<OpenTrade | null>(null);
  const [closed, setClosed] = useState<ClosedTrade[]>([]);
  const [finished, setFinished] = useState(false);
  const [saved, setSaved] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [showRule, setShowRule] = useState(false);

  // Ticket
  const [dir, setDir] = useState<Direction>(1);
  const [stop, setStop] = useState("");
  const [target, setTarget] = useState("");
  const [setup, setSetup] = useState<string>(SETUPS[0] ?? "Other");
  const [grade, setGrade] = useState<PaperTrade["grade"]>("");
  const [pick, setPick] = useState<"stop" | "target" | null>(null);
  const [newStop, setNewStop] = useState("");

  const at = (i: number) => day.c[Math.min(Math.max(i, 0), full - 1)]!;
  const last = at(n - 1);
  const price = last[4];
  const time = last[0];
  const riskRs = Math.round((settings.capital * settings.riskPct) / 100);
  const results = useMemo(
    () => closed.map((t) => tradeResult(t.direction, t.entry, t.exit, t.stop0, t.qty)), [closed]);
  const netR = results.reduce((s, r) => s + r.rNet, 0);

  const plan = { direction: dir, entry: price, stop: Number(stop), target: Number(target) };
  const chk = stop && target ? checkPlan(plan) : null;
  const size = chk?.valid ? sizePosition(price, plan.stop, riskRs, settings.capital, settings.leverage) : null;
  const warnings = chk?.valid
    ? entryWarnings({ lv: day.lv, time, direction: dir, entry: price, stop: plan.stop, target: plan.target,
                      tradesToday: closed.length, netRToday: netR, settings })
    : [];

  /** Reveal up to `to`, letting each new candle act on the open trade. */
  const advance = (to: number) => {
    let cur = open;
    let k = n;
    const done: ClosedTrade[] = [];
    while (k < Math.min(to, full)) {
      if (cur) {
        const res = stepTrade(cur, at(k), k);
        if (res) { done.push(res); cur = null; k += 1; break; }   // stop on the exit candle
      }
      k += 1;
    }
    if (k >= full && cur) {
      // A short session that ends before the time exit: close at the last candle.
      done.push({ ...cur, exitI: full - 1, exit: at(full - 1)[4], how: "time" });
      cur = null;
    }
    if (done.length) { setClosed((c) => [...c, ...done]); setPlaying(false); }
    setOpen(cur);
    setN(k);
    if (k >= full) { setPlaying(false); setFinished(true); }
  };

  useEffect(() => {
    if (!playing || finished) return;
    const id = setTimeout(() => advance(n + 1), 450);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, n, finished]);

  const moveProblem = open && newStop ? tightenProblem(open, Number(newStop), price) : null;
  const moveStop = () => {
    if (!open || moveProblem) return;
    setOpen({ ...open, stop: Number(newStop) });
    setNewStop("");
  };

  const enter = () => {
    if (!chk?.valid || !size || size.qty < 1) return;
    setOpen({ direction: dir, entry: price, stop: plan.stop, stop0: plan.stop, target: plan.target, qty: size.qty,
              i: n - 1, setup, grade, mistakes: warnings.map((w) => w.tag) });
    setStop(""); setTarget(""); setPick(null); setGrade("");
  };
  const exitNow = () => {
    if (!open) return;
    setClosed((c) => [...c, { ...open, exitI: n - 1, exit: price, how: "manual" }]);
    setOpen(null);
  };
  const finish = () => {
    if (open) {
      setClosed((c) => [...c, { ...open, exitI: n - 1, exit: price, how: "manual" }]);
      setOpen(null);
    }
    setPlaying(false);
    setFinished(true);
  };

  // Save once, when the session is finished and no trade is left open.
  useEffect(() => {
    if (!finished || saved || open) return;
    const stamp = nowIso();
    const rows: PaperTrade[] = closed.map((t, k) => ({
      id: `${day.id}-${stamp}-${k}`, source: "replay", date: day.date, symbol: day.sym,
      direction: t.direction, entry: t.entry, stop: t.stop0, target: t.target, qty: t.qty, exit: t.exit,
      entryTime: day.c[t.i]?.[0] ?? "", exitTime: day.c[t.exitI]?.[0] ?? "",
      exitHow: t.how === "manual" ? "Manual exit" : t.how === "time" ? `Time exit ${TIME_EXIT}` : t.how === "stop" ? "Stop" : "Target",
      setup: t.setup, grade: t.grade ?? "", notes: "", mistakes: t.mistakes, dayId: day.id, createdAt: stamp,
    }));
    const total = closed.reduce((s, t) => s + tradeResult(t.direction, t.entry, t.exit, t.stop0, t.qty).rNet, 0);
    updateLearn((st) => ({
      ...st, paper: [...st.paper, ...rows],
      replays: { ...st.replays, [day.id]: { at: stamp, trades: rows.length, netR: Math.round(total * 100) / 100 } },
    }));
    setSaved(true);
  }, [finished, saved, open, closed, day]);

  // ---- Chart overlays ----
  const marks: ChartMark[] = [];
  const extraLines: ChartLine[] = [];
  closed.forEach((t, k) => {
    marks.push({ i: t.i, text: `${t.direction > 0 ? "Long" : "Short"} ${k + 1}`, pos: t.direction > 0 ? "below" : "above", tone: "entry" });
    marks.push({ i: t.exitI, text: `Exit ${k + 1} ${rTxt(results[k]?.r ?? 0)}`, pos: t.direction > 0 ? "above" : "below",
                 tone: (results[k]?.r ?? 0) > 0 ? "target" : "stop" });
  });
  let overlay: TradeOverlay | undefined;
  if (open) {
    overlay = { dir: open.direction, entry: open.entry, stop: open.stop, target: open.target, i: open.i };
  } else if (finished && showRule && replay.rule) {
    overlay = ruleOverlay(replay.rule, true);
  } else if (!finished) {
    if (stop) extraLines.push({ price: Number(stop), label: "Stop", tone: "stop", pin: true, dash: true });
    if (target) extraLines.push({ price: Number(target), label: "Target", tone: "target", pin: true, dash: true });
  }

  return (
    <div className="mt-4">
      <ChartFrame caption={finished
        ? <><span className="font-semibold text-brand-text">{day.sym} · {day.date}.</span> The session you just traded.</>
        : <>Stock and date hidden. Last candle: <span className="font-semibold text-brand-text">{time}</span>, closed at {fmtPx(price)}. The faded candles are the previous session.</>}>
        <Legend layers={LAYERS} />
        <DayChart day={day} upto={n} layers={LAYERS} marks={marks} trade={overlay} extraLines={extraLines}
                  onPick={!finished && !open && pick ? (p) => { (pick === "stop" ? setStop : setTarget)(String(p)); setPick(null); } : undefined}
                  pickLabel={pick ? `Click the chart to set the ${pick}` : undefined} />
        <div className="mt-2"><DayFacts day={day} at={price} hideIdentity={!finished} /></div>
        <div className="mt-1 text-xs text-brand-mute tabular-nums">
          Relative volume on the last candle: {day.rv[n - 1] == null ? "not available" : `${day.rv[n - 1]}×`} · VWAP {fmtPx(day.vwap[n - 1] ?? price)} ·
          20 EMA {fmtPx(day.ema[n - 1] ?? price)}
        </div>
        {!finished && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <StepBtn primary onClick={() => advance(n + 1)}>Next candle</StepBtn>
            <StepBtn onClick={() => advance(n + 6)}>+30 min</StepBtn>
            <StepBtn onClick={() => setPlaying((v) => !v)}>{playing ? "Pause" : "Play"}</StepBtn>
            <StepBtn onClick={() => advance(full)}>{open ? "Run until the trade exits" : "Run to the close"}</StepBtn>
            <StepBtn onClick={finish}>End the session</StepBtn>
            <span className="text-xs text-brand-mute tabular-nums">{n} of {full} candles</span>
          </div>
        )}
      </ChartFrame>

      {!finished && !open && (
        <div className="rounded-2xl bg-brand-panel ring-1 ring-brand-border shadow-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-display font-semibold text-lg">Trade ticket</h3>
            <span className="text-xs text-brand-mute">Entry is the close of the {time} candle: {fmtPx(price)}</span>
          </div>
          <div className="mt-3"><DirToggle value={dir} onChange={setDir} /></div>
          <div className="mt-3 grid gap-3 grid-cols-2 sm:grid-cols-3 items-start">
            <div>
              <Num label="Stop" value={stop} onChange={setStop} />
              <button type="button" onClick={() => setPick(pick === "stop" ? null : "stop")}
                      className={`mt-1 text-xs font-semibold ${pick === "stop" ? "text-indigo-600" : "text-brand-accent"}`}>
                {pick === "stop" ? "Click on the chart…" : "Pick on chart"}
              </button>
            </div>
            <div>
              <Num label="Target" value={target} onChange={setTarget} />
              <button type="button" onClick={() => setPick(pick === "target" ? null : "target")}
                      className={`mt-1 text-xs font-semibold ${pick === "target" ? "text-indigo-600" : "text-brand-accent"}`}>
                {pick === "target" ? "Click on the chart…" : "Pick on chart"}
              </button>
            </div>
            <label className="block text-xs col-span-2 sm:col-span-1">
              <span className="text-brand-mute font-medium">Setup</span>
              <select value={setup} onChange={(e) => setSetup(e.target.value)}
                      className="mt-1 w-full rounded-lg ring-1 ring-brand-border bg-brand-soft px-2.5 py-1.5 text-sm">
                {SETUPS.map((x) => <option key={x}>{x}</option>)}
              </select>
            </label>
            <label className="block text-xs col-span-2 sm:col-span-1">
              <span className="text-brand-mute font-medium">Your grade, before you enter</span>
              <select value={grade} onChange={(e) => setGrade(e.target.value as PaperTrade["grade"])}
                      className="mt-1 w-full rounded-lg ring-1 ring-brand-border bg-brand-soft px-2.5 py-1.5 text-sm">
                {["", "A", "B", "C"].map((x) => <option key={x} value={x}>{x || "Not graded"}</option>)}
              </select>
            </label>
          </div>
          {chk && !chk.valid && <p className="mt-2 text-xs text-rose-700">{chk.problem}</p>}
          {chk?.valid && size && (
            <>
              <div className="mt-3 grid gap-2 grid-cols-2 sm:grid-cols-4">
                <Stat label="Quantity" value={size.qty} />
                <Stat label="Risk if stopped" value={`₹${Math.round(size.riskRs)}`} tone="text-rose-700" />
                <Stat label="Reward : risk" value={`${chk.rr.toFixed(2)} : 1`} tone={chk.rr >= 1.5 ? "text-teal-700" : "text-rose-700"} />
                <Stat label="Stop distance" value={`${chk.riskPct.toFixed(2)}%`} />
              </div>
              {warnings.length > 0 && (
                <ul className="mt-3 rounded-xl bg-rose-50 ring-1 ring-rose-200 px-3 py-2 text-xs text-rose-900 space-y-0.5">
                  {warnings.map((w) => <li key={w.tag + w.text}>⚠ {w.text}</li>)}
                  <li className="text-rose-700/80">You can still enter — each warning is logged on the trade as a rule break.</li>
                </ul>
              )}
              {size.qty < 1 && <p className="mt-2 text-xs text-rose-700">The stop is too far for even one share at this risk.</p>}
            </>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <StepBtn primary onClick={enter} disabled={!chk?.valid || !size || size.qty < 1}>
              Enter {dir > 0 ? "long" : "short"} at {fmtPx(price)}
            </StepBtn>
            <span className="text-xs text-brand-mute">
              {closed.length} trade{closed.length === 1 ? "" : "s"} today{closed.length ? ` · ${rTxt(netR)} after costs` : ""}
            </span>
          </div>
        </div>
      )}

      {!finished && open && (
        <div className="rounded-2xl bg-brand-panel ring-1 ring-brand-border shadow-card p-4">
          <h3 className="font-display font-semibold text-lg">
            Open {open.direction > 0 ? "long" : "short"} · {open.qty} shares from {fmtPx(open.entry)}
          </h3>
          <div className="mt-3 grid gap-2 grid-cols-2 sm:grid-cols-4">
            <Stat label="Now" value={rTxt(((price - open.entry) * open.direction) / Math.abs(open.entry - open.stop0))}
                  tone={(price - open.entry) * open.direction >= 0 ? "text-teal-700" : "text-rose-700"} />
            <Stat label="Stop" value={fmtPx(open.stop)} tone="text-rose-700" />
            <Stat label="Target" value={fmtPx(open.target)} tone="text-teal-700" />
            <Stat label="Setup" value={<span className="text-sm">{open.setup}</span>} />
          </div>
          <p className="mt-2 text-xs text-brand-mute">
            Press Next candle; the trade exits by itself at the stop, the target or {TIME_EXIT}. You may tighten the
            stop as the trade works — never move it further away. R is always measured against the stop you entered with
            ({fmtPx(open.stop0)}).
          </p>
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <div className="w-32"><Num label="Move stop to" value={newStop} onChange={setNewStop} /></div>
            <StepBtn disabled={!newStop || moveProblem !== null} onClick={moveStop}>Tighten stop</StepBtn>
            <StepBtn onClick={() => setNewStop(String(open.entry))}>Use entry price</StepBtn>
            <StepBtn onClick={exitNow}>Exit now at {fmtPx(price)}</StepBtn>
          </div>
          {newStop && moveProblem && <p className="mt-2 text-xs text-rose-700">{moveProblem}</p>}
        </div>
      )}

      {finished && (
        <div className="rounded-2xl bg-brand-panel ring-1 ring-brand-border shadow-card p-4 space-y-3">
          <h3 className="font-display font-semibold text-lg">Session review</h3>
          {closed.length === 0 ? (
            <p className="text-sm">You took no trade. {replay.rule && replay.rule.grade !== "C"
              ? "The course rules did find a setup today — open it below and see whether you would have recognised it."
              : "By the course rules that was the right call: no A or B setup appeared."}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[11px] uppercase tracking-wide text-brand-mute">
                    {["#", "Side", "In", "Out", "Exit", "Before costs", "After costs", "Rule breaks"].map((x) =>
                      <th key={x} className="px-2 py-1 font-semibold whitespace-nowrap">{x}</th>)}
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {closed.map((t, k) => {
                    const res = results[k];
                    if (!res) return null;
                    return (
                    <tr key={k} className="border-t border-brand-border align-top">
                      <td className="px-2 py-1.5">{k + 1}</td>
                      <td className="px-2 py-1.5">{t.direction > 0 ? "Long" : "Short"}</td>
                      <td className="px-2 py-1.5">{at(t.i)[0]} · {fmtPx(t.entry)}</td>
                      <td className="px-2 py-1.5">{at(t.exitI)[0]} · {fmtPx(t.exit)}</td>
                      <td className="px-2 py-1.5 capitalize">{t.how}</td>
                      <td className={`px-2 py-1.5 ${res.r > 0 ? "text-teal-700" : "text-rose-700"}`}>{rTxt(res.r)}</td>
                      <td className={`px-2 py-1.5 font-semibold ${res.rNet > 0 ? "text-teal-700" : "text-rose-700"}`}>
                        {rTxt(res.rNet)} · {inr(res.netPnl)}
                      </td>
                      <td className="px-2 py-1.5 text-xs text-rose-700">{t.mistakes.join(", ") || <span className="text-teal-700">None</span>}</td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <div className="rounded-xl bg-brand-soft ring-1 ring-brand-border px-3 py-2 text-sm leading-relaxed">
            <div className="font-semibold">What the course rules saw</div>
            {replay.rule ? (
              <>
                <p className="mt-1">
                  First trigger: {KIND_LABEL[replay.rule.kind]}, {replay.rule.dir > 0 ? "long" : "short"} at {at(replay.rule.i)[0]} —{" "}
                  <span className="font-semibold">grade {replay.rule.grade}</span>
                  {replay.rule.grade === "C" ? " (fails the checklist, so the rule is to stay out)" : ""}.
                  {replay.rule.out && ` Taken anyway, it ${replay.rule.out.how === "target" ? "reached the target" : replay.rule.out.how === "stop" ? "was stopped out" : "was closed at 15:10"} for ${rTxt(replay.rule.out.r)} before costs.`}
                </p>
                <div className="mt-2"><Checklist s={{ checks: replay.rule.checks, rr: replay.rule.rr, rvol: day.rv[replay.rule.i] ?? null, kind: replay.rule.kind }} /></div>
                <div className="mt-2">
                  <StepBtn onClick={() => setShowRule((v) => !v)}>{showRule ? "Hide it on the chart" : "Show it on the chart"}</StepBtn>
                </div>
              </>
            ) : (
              <p className="mt-1">None of the course's entry triggers fired between 9:30 and 14:30. A no-trade day.</p>
            )}
          </div>
          <p className="text-xs text-brand-mute">
            {saved ? "Saved to your paper journal. Open a trade there to add notes while the session is fresh." : "Saving…"}
          </p>
          <div className="flex flex-wrap gap-2">
            <StepBtn primary onClick={onDone}>Back to the session list</StepBtn>
            <Link to="/learn/journal" className="px-3 py-1.5 rounded-lg text-xs font-semibold ring-1 ring-brand-border bg-brand-panel">
              Open the paper journal
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
