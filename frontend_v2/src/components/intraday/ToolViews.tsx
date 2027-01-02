// -----------------------------------------------------------------------------
// Intraday tools — the single-purpose tools.
//
//   PlannerView     one stock typed by hand: same plan page as the board gives
//   SizerView       quantity, charges, and what a partial exit does to the result
//   ChecklistView   the course's checklist, ticked by hand before a trade
//   CalculatorsView the course's small calculators
//
// None of them needs an uploaded file or the server.
// -----------------------------------------------------------------------------
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { CostCalc, CprCalc, ExpectancyCalc, RoomCalc } from "../learn/Calculators";
import { buildContext, inferTick, sizeFor, stockPlan } from "../../lib/intraday/engine";
import { addDays, isIsoDate, nextWeekday, weekday, type Bar } from "../../lib/intraday/history";
import { chargesFor, limitState, type Leg } from "../../lib/intraday/journal";
import {
  CHECKS, CHECK_ORDER, GUARDS, RULES, gradeOf, type CheckId, type Checks, type Dir, type Tri,
} from "../../lib/intraday/rules";
import { fileDates, todayIso, useBars, useIntraday } from "../../lib/intraday/store";
import { StockView } from "./StockView";
import {
  Callout, Field, GradePill, LessonLink, Panel, Stat, TriToggle, btnGhost, btnSmall, inr, pct, px, signedInr, signedR, toNum,
} from "./ui";

// ---- Planner --------------------------------------------------------------------

const PLANNER_KEY = "plutus.intraday.planner.v1";
interface PlannerDraft { sym: string; date: string; o: string; h: string; l: string; c: string; session: string }

function lastWeekdayBefore(iso: string): string {
  let d = addDays(iso, -1);
  while (weekday(d) === 0 || weekday(d) === 6) d = addDays(d, -1);
  return d;
}

function loadDraft(): PlannerDraft {
  const today = todayIso();
  const base: PlannerDraft = { sym: "", date: lastWeekdayBefore(today), o: "", h: "", l: "", c: "", session: "" };
  try {
    const raw = localStorage.getItem(PLANNER_KEY);
    return raw ? { ...base, ...(JSON.parse(raw) as Partial<PlannerDraft>) } : base;
  } catch {
    return base;
  }
}

export function PlannerView() {
  const state = useIntraday();
  const bars = useBars();
  const [d, setD] = useState<PlannerDraft>(loadDraft);
  useEffect(() => { try { localStorage.setItem(PLANNER_KEY, JSON.stringify(d)); } catch { /* storage blocked */ } }, [d]);
  const set = (patch: Partial<PlannerDraft>) => setD((x) => ({ ...x, ...patch }));

  const sym = d.sym.trim().toUpperCase();
  const h = toNum(d.h), l = toNum(d.l), c = toNum(d.c), o = toNum(d.o);
  const dateOk = isIsoDate(d.date);
  const session = isIsoDate(d.session) && d.session > d.date ? d.session : dateOk ? nextWeekday(d.date) : "";
  const problems: string[] = [];
  if ([d.h, d.l, d.c].some((x) => x.trim() !== "")) {
    if (![h, l, c].every((x) => Number.isFinite(x) && x > 0)) problems.push("High, low and close must all be numbers above zero.");
    else if (h < l) problems.push("The high is below the low.");
    else if (c > h || c < l) problems.push("The close is outside the day's high and low. Check the three numbers.");
  }
  const latest = fileDates(bars).slice(-1)[0];
  const inFile = latest && sym ? bars.files[latest]?.[sym] : undefined;

  const plan = useMemo(() => {
    if (!sym || !dateOk || !session || problems.length || ![h, l, c].every(Number.isFinite)) return null;
    const bar: Bar = { d: d.date, o: Number.isFinite(o) ? o : c, h, l, c, src: "manual" };
    const ctx = buildContext({
      sym, session, bars: [bar], manual: state.manual[sym] ?? null, tick: inferTick(c, [h, l]),
      lot: null, leaving: false,
    });
    return ctx ? stockPlan(ctx, state.settings) : null;
  }, [sym, d.date, session, h, l, c, o, state.manual, state.settings, problems.length, dateOk]);

  return (
    <div className="space-y-4">
      <Panel kicker="One stock, typed by hand" title="Trade planner">
        <p className="text-sm text-brand-text/85 mb-3">
          Type yesterday's high, low and close for any stock. You get the same plan page the board gives: levels, trade cards, stops, targets and the checks left for the chart.
          Nothing is fetched. Weekly CPR, monthly CPR and ADR can be typed on the plan below.
        </p>
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
          <Field label="Stock" type="text" value={d.sym} onChange={(v) => set({ sym: v.toUpperCase() })} placeholder="TCS" />
          <Field label="Yesterday's date" type="date" value={d.date} onChange={(v) => set({ date: v, session: "" })} />
          <Field label="High" value={d.h} onChange={(v) => set({ h: v })} />
          <Field label="Low" value={d.l} onChange={(v) => set({ l: v })} />
          <Field label="Close" value={d.c} onChange={(v) => set({ c: v })} />
          <Field label="Open (optional)" value={d.o} onChange={(v) => set({ o: v })} />
          <Field label="Trading day" type="date" value={session} onChange={(v) => set({ session: v })} />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          {inFile && latest && (
            <button type="button" className={btnSmall}
                    onClick={() => set({ date: latest, o: String(inFile[0]), h: String(inFile[1]), l: String(inFile[2]), c: String(inFile[3]), session: "" })}>
              Fill from the uploaded file of {latest}
            </button>
          )}
          {inFile && <Link className="underline underline-offset-2 text-brand-mute" to={`/intraday/s/${encodeURIComponent(sym)}`}>Open {sym} from the board instead (it has the fetched history)</Link>}
          <span className="text-brand-mute">Use NSE's close, not the last traded price, so the levels match your chart.</span>
        </div>
        {problems.map((p) => <div key={p} className="mt-2"><Callout tone="bad">{p}</Callout></div>)}
      </Panel>
      {plan ? <StockView key={`${sym}${d.date}`} plan={plan} session={session} />
        : !problems.length && <Callout tone="info">Fill in the stock, the date, and the high, low and close to see the plan.</Callout>}
    </div>
  );
}

// ---- Sizer ----------------------------------------------------------------------

interface Scenario { name: string; legs: Leg[]; note: string }

export function SizerView() {
  const state = useIntraday();
  const st = state.settings;
  const [entry, setEntry] = useState("");
  const [stop, setStop] = useState("");
  const [target, setTarget] = useState("");
  const [adr, setAdr] = useState("");
  const [capital, setCapital] = useState(String(st.capital));
  const [risk, setRisk] = useState(String(st.riskRs));
  const [lev, setLev] = useState(String(st.leverage));
  const [part, setPart] = useState("50");
  const [t1, setT1] = useState("");

  const e = toNum(entry), s = toNum(stop), t = toNum(target);
  const ok = [e, s].every((x) => Number.isFinite(x) && x > 0) && e !== s;
  const dir: Dir = e > s ? 1 : -1;
  const own = {
    ...st,
    capital: Number.isFinite(toNum(capital)) && toNum(capital) > 0 ? toNum(capital) : st.capital,
    riskRs: Number.isFinite(toNum(risk)) && toNum(risk) > 0 ? toNum(risk) : st.riskRs,
    leverage: Number.isFinite(toNum(lev)) && toNum(lev) > 0 ? toNum(lev) : st.leverage,
  };
  const hasTarget = Number.isFinite(t) && t > 0 && (t - e) * dir > 0;
  const riskPer = ok ? (e - s) * dir : 0;
  const tgt = hasTarget ? t : ok ? e + dir * riskPer * RULES.minRR : 0;
  const size = ok ? sizeFor(e, s, tgt, dir, own) : null;
  const rr = ok && hasTarget ? ((t - e) * dir) / riskPer : null;
  const g = { entry: e, risk: riskPer, adr: Number.isFinite(toNum(adr)) && toNum(adr) > 0 ? toNum(adr) : null,
              stopFloorPct: st.stopFloorPct, adrFloorPct: st.adrFloorPct };

  // Partial exit: at the typed price, or at 1R when none is typed.
  const first = Number.isFinite(toNum(t1)) && (toNum(t1) - e) * dir > 0 ? toNum(t1) : ok ? e + dir * riskPer : 0;
  const share = Math.min(100, Math.max(0, Number.isFinite(toNum(part)) ? toNum(part) : 0));
  const q = size?.qty ?? 0;
  const q1 = Math.floor((q * share) / 100), q2 = q - q1;
  const leg = (kind: "in" | "out", price: number, qty: number): Leg => ({ id: `${kind}${price}${qty}`, kind, time: "", price, qty, reason: "manual", note: "" });
  const scenarios: Scenario[] = !size || q < 1 ? [] : [
    { name: "All of it reaches the target", legs: [leg("in", e, q), leg("out", tgt, q)], note: "No partial exit." },
    ...(q1 >= 1 && q2 >= 1 ? [
      { name: "Part out, the rest reaches the target", legs: [leg("in", e, q), leg("out", first, q1), leg("out", tgt, q2)], note: `${q1} out at ${px(first)}, ${q2} at the target.` },
      { name: "Part out, the rest stopped at the entry price", legs: [leg("in", e, q), leg("out", first, q1), leg("out", e, q2)], note: `${q1} out at ${px(first)}, then the stop moved to the entry and hit.` },
      { name: "Part out, the rest stopped at the first stop", legs: [leg("in", e, q), leg("out", first, q1), leg("out", s, q2)], note: `${q1} out at ${px(first)}, the stop never moved.` },
    ] : []),
    { name: "All of it stopped", legs: [leg("in", e, q), leg("out", s, q)], note: "The full planned loss." },
  ];
  const atRisk = q * riskPer;

  return (
    <div className="space-y-4">
      <Panel kicker="Before the order" title="Intraday position sizer">
        <p className="text-sm text-brand-text/85 mb-3">
          Quantity from the rupees you are willing to lose, capped by what your capital and leverage can hold. Long or short is read from where the stop sits.
        </p>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <Field label="Entry" value={entry} onChange={setEntry} />
          <Field label="Stop" value={stop} onChange={setStop} />
          <Field label="Target (optional)" value={target} onChange={setTarget} hint={!hasTarget && ok ? `Using ${px(tgt)}: ${RULES.minRR}× the risk.` : undefined} />
          <Field label="ADR in ₹ (optional)" value={adr} onChange={setAdr} hint="For the stop floor check." />
          <Field label="Capital" value={capital} onChange={setCapital} suffix="₹" />
          <Field label="Risk per trade" value={risk} onChange={setRisk} suffix="₹" />
          <Field label="Leverage" value={lev} onChange={setLev} suffix="×" />
        </div>
        <p className="mt-2 text-[11px] text-brand-mute">Capital, risk and leverage start from your settings. Changing them here affects this page only.</p>
        {ok && Number.isFinite(t) && t > 0 && !hasTarget && (
          <div className="mt-2"><Callout tone="bad">The target is on the wrong side of the entry for a {dir > 0 ? "long" : "short"}.</Callout></div>
        )}
      </Panel>

      {size && (
        <Panel kicker={dir > 0 ? "Long: buy first" : "Short: sell first"} title={q >= 1 ? `${q} shares` : "No position fits"}>
          {q < 1 && <Callout tone="bad">One share already risks more than {inr(own.riskRs)}, or costs more than your limit. Skip this trade.</Callout>}
          {q >= 1 && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <Stat label="Quantity" value={q} sub={size.limitedBy === "capital" ? "capped by capital × leverage" : "set by the risk"} />
                <Stat label="At risk" value={inr(size.riskRs)} sub={`${px(riskPer)} a share · ${pct((riskPer / e) * 100)}`} />
                <Stat label="Position value" value={inr(size.positionValue)} sub={`margin about ${inr(size.positionValue / own.leverage)}`} />
                <Stat label="Reward-to-risk" value={rr == null ? "—" : rr.toFixed(2)} tone={rr != null && rr < RULES.minRR ? "text-rose-600" : ""} sub={rr != null && rr < RULES.minRR ? `under ${RULES.minRR}: pass` : undefined} />
                <Stat label="Charges, round trip" value={inr(size.costTarget, 2)} sub={`${size.costR.toFixed(2)}R of the risk`} />
                <Stat label="Target, after charges" value={signedR(size.netTargetR)} />
                <Stat label="Stop, after charges" value={signedR(size.netStopR)} />
                <Stat label="Move to cover charges" value={px(size.costTarget / q)} sub="per share" />
              </div>
              {size.limitedBy === "capital" && (
                <div className="mt-3"><Callout tone="info">Your limit of {inr(own.capital * own.leverage)} holds only {q} shares, so the trade risks {inr(size.riskRs)} instead of {inr(own.riskRs)}. That is fine: never raise the leverage to reach the full risk.</Callout></div>
              )}
              <ul className="mt-3 divide-y divide-brand-border/60">
                {GUARDS.map((def) => {
                  const need = def.minRisk(g);
                  const pass = need == null ? null : riskPer >= need - 1e-9;
                  return (
                    <li key={def.id} className="flex items-start gap-2 py-1.5 text-[13px]">
                      <span className={`w-4 text-center font-bold ${pass === true ? "text-teal-700" : pass === false ? "text-rose-600" : "text-amber-600"}`}>{pass === true ? "✓" : pass === false ? "✗" : "?"}</span>
                      <span className="flex-1">{def.label(g)}{need != null ? <span className="text-brand-mute"> (needs {px(need)}, has {px(riskPer)})</span> : <span className="text-brand-mute"> (type the ADR to check)</span>}
                        {pass === false && <span className="block text-[11px] text-rose-600">Too tight: ordinary noise will hit it. Skip the trade rather than widen the stop.</span>}</span>
                      <LessonLink id={def.lesson} />
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </Panel>
      )}

      {size && q >= 1 && (
        <Panel kicker="Partial exits" title="What taking some off early does">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-3">
            <Field label="Share to exit early" value={part} onChange={setPart} suffix="%" />
            <Field label="Early exit price" value={t1} onChange={setT1} hint={`Empty = ${px(ok ? e + dir * riskPer : 0)}, one times the risk.`} />
          </div>
          {q1 < 1 || q2 < 1 ? <Callout tone="info">With {q} share{q === 1 ? "" : "s"} and {share}% there is nothing to split. Change the share.</Callout> : null}
          <div className="overflow-x-auto">
            <table className="w-full text-sm tabular-nums min-w-[34rem]">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wide text-brand-mute">
                  <th className="py-1.5 pr-3 font-semibold">If</th>
                  <th className="py-1.5 pr-3 font-semibold text-right">Before charges</th>
                  <th className="py-1.5 pr-3 font-semibold text-right">Charges</th>
                  <th className="py-1.5 pr-3 font-semibold text-right">You keep</th>
                  <th className="py-1.5 font-semibold text-right">In R</th>
                </tr>
              </thead>
              <tbody>
                {scenarios.map((sc) => {
                  const gross = sc.legs.filter((x) => x.kind === "out").reduce((a, x) => a + (x.price - e) * dir * x.qty, 0);
                  const ch = chargesFor(sc.legs, dir, st.rates).total;
                  const net = gross - ch;
                  return (
                    <tr key={sc.name} className="border-t border-brand-border/60">
                      <td className="py-1.5 pr-3">{sc.name}<div className="text-[11px] text-brand-mute">{sc.note}</div></td>
                      <td className="py-1.5 pr-3 text-right">{signedInr(gross)}</td>
                      <td className="py-1.5 pr-3 text-right">{inr(ch, 2)}</td>
                      <td className={`py-1.5 pr-3 text-right font-semibold ${net > 0 ? "text-teal-700" : net < 0 ? "text-rose-600" : ""}`}>{signedInr(net)}</td>
                      <td className="py-1.5 text-right">{signedR(atRisk > 0 ? net / atRisk : null)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-[11px] text-brand-mute">
            Taking some off early lowers the best result and softens the ones where price turns back. It does not change how often the trade works.
            Charges are worked out order by order, as your broker bills them. <LessonLink id="7.2" />
          </p>
        </Panel>
      )}
    </div>
  );
}

// ---- Checklist -------------------------------------------------------------------

const EXTRA: { id: string; label: string; lesson: string }[] = [
  { id: "first", label: "This is the first signal of the day in this stock", lesson: "4.5" },
  { id: "floor", label: "The stop is at least 0.2% of price, and 10% of ADR, away", lesson: "15.4" },
  { id: "order", label: "The stop order will be placed the moment the entry fills", lesson: "7.2" },
  { id: "news", label: "No fresh news on this stock today", lesson: "9.2" },
];

const blankChecks = (): Checks => Object.fromEntries(CHECK_ORDER.map((id) => [id, null])) as Checks;

export function ChecklistView() {
  const state = useIntraday();
  const [checks, setChecks] = useState<Checks>(blankChecks);
  const [extra, setExtra] = useState<Record<string, Tri>>({});
  const limits = useMemo(() => limitState(state.journal, state.mode, todayIso(), state.settings), [state.journal, state.mode, state.settings]);
  const grade = gradeOf(checks);
  const extraFail = EXTRA.some((x) => extra[x.id] === false);
  const extraOpen = EXTRA.some((x) => extra[x.id] == null);
  const set = (id: CheckId, v: Tri) => setChecks((c) => {
    const next = { ...c, [id]: v };
    // The two width checks and the two weekly checks imply each other.
    if (id === "narrow" && v === true) next.not_wide = true;
    if (id === "not_wide" && v === false) next.narrow = false;
    if (id === "weekly_with" && v === true) next.weekly_ok = true;
    if (id === "weekly_ok" && v === false) next.weekly_with = false;
    return next;
  });
  const verdict = limits.stop ? "stop" : grade.possible === "C" || extraFail ? "pass"
    : grade.pending.length || extraOpen || grade.confirmed === "C" ? "wait" : "take";

  return (
    <div className="space-y-4">
      <Panel kicker="Before every trade" title="Pre-trade checklist"
             right={<button type="button" className={btnGhost} onClick={() => { setChecks(blankChecks()); setExtra({}); }}>Start again</button>}>
        <p className="text-sm text-brand-text/85 mb-3">
          Tick each line from your chart. The grade is worked out from the ticks exactly as the course does it.
          The stock pages on the board fill most of these in for you: use this page for a stock that is not on the board.
        </p>
        {limits.stop
          ? <Callout tone="bad" title="Stop. No new trade.">{limits.stop}</Callout>
          : <Callout tone="good">Limits are fine in the {state.mode} journal: {limits.tradesToday} trade{limits.tradesToday === 1 ? "" : "s"} today ({limits.tradesLeft} left), {signedR(limits.rToday)} today, {signedR(limits.rWeek)} this week.</Callout>}
        <ul className="mt-3 divide-y divide-brand-border/60">
          {CHECK_ORDER.map((id) => (
            <li key={id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
              <span className="flex-1 min-w-[14rem]">{CHECKS[id].label}</span>
              <LessonLink id={CHECKS[id].lesson} />
              <TriToggle value={checks[id]} onChange={(v) => set(id, v)} />
            </li>
          ))}
          {EXTRA.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
              <span className="flex-1 min-w-[14rem]">{x.label}</span>
              <LessonLink id={x.lesson} />
              <TriToggle value={extra[x.id] ?? null} onChange={(v) => setExtra((e) => ({ ...e, [x.id]: v }))} />
            </li>
          ))}
        </ul>
        <div className="mt-3">
          {verdict === "take" && <Callout tone="good" title={<span className="flex items-center gap-2">Take it. <GradePill grade={grade.confirmed} /></span>}>Every line needed for this grade is ticked. Size it in the Sizer and place the stop with the entry.</Callout>}
          {verdict === "wait" && <Callout tone="warn" title={`Not yet. ${grade.possible} is still possible.`}>
            {grade.pending.length > 0 && <div>Still open: {grade.pending.map((id) => CHECKS[id].label.toLowerCase()).join("; ")}.</div>}
            {extraOpen && <div>The last four lines are not all ticked.</div>}
          </Callout>}
          {verdict === "pass" && <Callout tone="bad" title="Pass.">
            {grade.possible === "C" ? `A line the course requires is a No: ${CHECK_ORDER.filter((id) => checks[id] === false).map((id) => CHECKS[id].label.toLowerCase()).join("; ")}. That makes it a C, and C trades lost money in the course's tests.`
              : "One of the last four lines is a No."}
          </Callout>}
          {verdict === "stop" && <Callout tone="bad" title="Your limits say stop for now.">The checklist does not matter until the limit resets.</Callout>}
        </div>
        <p className="mt-3 text-[11px] text-brand-mute">
          A needs every required line, a narrow CPR, the weekly CPR on your side, the monthly not against you, and either the 20 EMA or the volume.
          B needs every required line, a CPR that is not wide, and the weekly not against you.
        </p>
      </Panel>
    </div>
  );
}

// ---- Calculators -----------------------------------------------------------------

export function CalculatorsView() {
  return (
    <div className="max-w-3xl">
      <p className="text-sm text-brand-mute">The course's calculators, here for quick use. Each one works from what you type.</p>
      <CprCalc />
      <CostCalc />
      <RoomCalc />
      <ExpectancyCalc />
    </div>
  );
}
