// -----------------------------------------------------------------------------
// Scenario practice — "long, short or stay out?" on real sessions.
//
// Each scenario freezes a real day at a decision candle. The learner decides,
// is marked against the course checklist (lib/learnProgress.markScenario —
// never against the outcome), and only then sees how the day played out.
// -----------------------------------------------------------------------------
import { useMemo, useState } from "react";
import { useDay, useIndex } from "../../learn/data";
import type { Checks, Scenario } from "../../learn/types";
import { ChartFrame, DayChart, DayFacts, Legend, Loading, StepBtn, type TradeOverlay } from "./DayChart";
import { fmtPx } from "./CandleChart";
import { Note } from "./Blocks";
import { markScenario, type ScenarioAnswer } from "../../lib/learnProgress";
import { nowIso, updateLearn, useLearn } from "../../lib/learnStore";
import type { Layer } from "../../learn/types";

const LAYERS: Layer[] = ["cpr", "pivots", "weekly", "monthly", "vwap", "ema", "volume", "prevhl"];

export const KIND_LABEL: Record<string, string> = {
  tc_retest: "TC / BC retest", cpr_break: "Break out of the CPR", r1_break: "R1 / S1 breakout",
  r1_reject: "R1 / S1 rejection (counter-trend)", inside_cpr: "Price inside the CPR",
  extended: "Extended beyond R3 / S3",
};

const tf = (v: number, word: string) =>
  v > 0 ? `${word} CPR agrees with the trade` : v < 0 ? `${word} CPR is against the trade` : `Price is inside the ${word.toLowerCase()} CPR (neutral)`;

export function checklistRows(s: Pick<Scenario, "checks" | "rr" | "rvol" | "kind">): { ok: boolean | null; text: string; must: boolean }[] {
  const c = s.checks as Checks | undefined;
  if (!c) return [];
  return [
    { must: true, ok: c.with_trend, text: "Trades with the day's CPR bias, not a counter-trend fade" },
    { must: true, ok: c.daily_side, text: "Price is on the correct side of the daily CPR" },
    { must: true, ok: c.zone_ok, text: "Not overextended — still inside R3 / S3" },
    { must: true, ok: c.rr, text: `Reward is at least 1.5 times the risk (here ${s.rr?.toFixed(2)} : 1)` },
    { must: true, ok: c.time, text: "Between 9:30 and 14:30" },
    { must: true, ok: c.vwap, text: "Price is on the correct side of VWAP" },
    { must: false, ok: c.narrow, text: c.narrow ? "Daily CPR is narrow" : c.not_wide ? "Daily CPR is medium, not narrow" : "Daily CPR is wide" },
    { must: false, ok: c.weekly > 0 ? true : c.weekly < 0 ? false : null, text: tf(c.weekly, "Weekly") },
    { must: false, ok: c.monthly > 0 ? true : c.monthly < 0 ? false : null, text: tf(c.monthly, "Monthly") },
    { must: false, ok: c.ema, text: "Price is on the correct side of the 20 EMA" },
    { must: false, ok: c.volume,
      text: `Volume confirms — relative volume ${s.rvol == null ? "unknown" : `${s.rvol.toFixed(2)}×`} (needs ${s.kind === "tc_retest" ? "1.0" : "1.5"}×)` },
  ];
}

export function Checklist({ s }: { s: Pick<Scenario, "checks" | "rr" | "rvol" | "kind"> }) {
  const rows = checklistRows(s);
  if (!rows.length) return null;
  return (
    <ul className="grid gap-1 sm:grid-cols-2 text-xs">
      {rows.map((r, i) => (
        <li key={i} className="flex gap-2 items-start">
          <span className={`shrink-0 w-4 text-center font-bold ${r.ok === true ? "text-teal-600" : r.ok === false ? "text-rose-600" : "text-amber-600"}`}>
            {r.ok === true ? "✓" : r.ok === false ? "✗" : "–"}
          </span>
          <span>{r.text}{r.must && <span className="text-brand-mute"> · must</span>}</span>
        </li>
      ))}
    </ul>
  );
}

const GRADE_CLS: Record<string, string> = {
  A: "bg-teal-700 text-white", B: "bg-amber-500 text-white", C: "bg-rose-600 text-white",
};

function outcomeText(s: Scenario): string {
  const o = s.out;
  if (!o) return "";
  const how = o.how === "target" ? "reached the target" : o.how === "stop" ? "was stopped out" : "was closed at 15:10";
  const net = o.r_net === undefined ? "" : `, ${o.r_net > 0 ? "+" : ""}${o.r_net.toFixed(2)}R after costs`;
  return `${s.dir > 0 ? "A long" : "A short"} taken here ${how}: ${o.r > 0 ? "+" : ""}${o.r.toFixed(2)}R before costs${net}.`;
}

export default function ScenarioTrainer() {
  const ix = useIndex();
  const state = useLearn();
  const [filter, setFilter] = useState<"todo" | "all" | "missed">("todo");
  const [pos, setPos] = useState(0);
  const [phase, setPhase] = useState<"decide" | "marked" | "revealed">("decide");
  const [fresh, setFresh] = useState<ScenarioAnswer | null>(null);
  const [gen, setGen] = useState(0);

  // The list is fixed when the filter changes, so a decided scenario does not
  // vanish from under the reader while they are still looking at it.
  const list = useMemo(() => {
    const all = ix.data?.scenarios ?? [];
    if (filter === "all") return all;
    if (filter === "missed") return all.filter((s) => (state.scenarios[s.id]?.credit ?? 1) < 1);
    return all.filter((s) => !state.scenarios[s.id]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ix.data, filter, gen]);
  const s: Scenario | undefined = list[pos];
  const day = useDay(s?.day ?? null);

  if (!ix.data) return <Loading error={ix.error} what="scenario list" />;
  const all = ix.data.scenarios;
  const decided = all.filter((x) => state.scenarios[x.id]);
  const creditOf = (id: string) => state.scenarios[id]?.credit ?? 0;
  const credit = decided.reduce((sum, x) => sum + creditOf(x.id), 0);
  const criticals = decided.filter((x) => state.scenarios[x.id]?.critical).length;
  const byGrade = (g: string) => {
    const xs = decided.filter((x) => x.grade === g);
    return xs.length ? `${Math.round((xs.reduce((a, x) => a + creditOf(x.id), 0) / xs.length) * 100)}% of ${xs.length}` : "–";
  };

  const go = (to: number) => { setPos(to); setPhase("decide"); setFresh(null); window.scrollTo(0, 0); };
  const answer = (a: ScenarioAnswer) => {
    if (!s) return;
    const m = markScenario(s, a);
    updateLearn((st) => ({ ...st, scenarios: { ...st.scenarios, [s.id]: { answer: a, credit: m.credit, critical: m.critical, at: nowIso() } } }));
    setFresh(a);
    setPhase("marked");
  };

  const header = (
    <>
      <h1 className="font-display text-3xl font-bold tracking-tight">Scenario practice</h1>
      <p className="mt-2 text-brand-mute leading-relaxed">
        A real session, stopped at one candle. Read the levels, decide — long, short or stay out — and only then see
        what happened. You are marked on the decision, not on the outcome: a correct decision can lose and a bad one can win.
      </p>
      {ix.data.practice && (
        <p className="mt-1 text-xs text-brand-mute">
          {all.length} scenarios: {all.length - ix.data.practice.scenarios} from the course's {ix.data.source.stocks} stocks
          and {ix.data.practice.scenarios} from other F&O stocks, all marked by the same rules and chosen by grade, never by outcome.
        </p>
      )}
      <div className="mt-4 grid grid-cols-2 sm:grid-cols-5 gap-2 text-sm">
        {([["Decided", `${decided.length} / ${all.length}`],
           ["Decision score", decided.length ? `${Math.round((credit / decided.length) * 100)}%` : "–"],
           ["A-grade setups", byGrade("A")], ["B-grade setups", byGrade("B")],
           ["No-trade situations", byGrade("C")]] as const).map(([k, v]) => (
          <div key={k} className="rounded-xl bg-brand-soft ring-1 ring-brand-border px-3 py-2">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-brand-mute">{k}</div>
            <div className="mt-0.5 font-semibold tabular-nums">{v}</div>
          </div>
        ))}
      </div>
      {criticals > 0 && (
        <p className="mt-2 text-xs text-rose-700 font-medium">
          {criticals} critical mistake{criticals === 1 ? "" : "s"} so far — trading a no-trade situation or against the setup.
        </p>
      )}
      <div className="mt-4 flex flex-wrap gap-2 text-xs">
        {([["todo", "Not decided yet"], ["missed", "Ones I got wrong"], ["all", "All"]] as const).map(([k, label]) => (
          <button key={k} type="button" onClick={() => { setFilter(k); setGen((g) => g + 1); go(0); }}
                  className={`px-3 py-1.5 rounded-lg font-semibold ring-1 ${filter === k
                    ? "bg-teal-700 text-white ring-teal-700" : "bg-brand-panel ring-brand-border"}`}>
            {label}
          </button>
        ))}
      </div>
    </>
  );

  if (!s) {
    return (
      <div>
        {header}
        <Note kind="key" title={list.length ? "That is the end of this list." : filter === "todo" ? "You have decided every scenario." : "Nothing in this list."}>
          Pick a filter above to go through them again, or move to the replay trainer for full sessions.
        </Note>
      </div>
    );
  }
  if (!day.data) return <div>{header}<Loading error={day.error} /></div>;

  const d = day.data;
  const price = d.c[s.i]?.[4] ?? d.prev.close;
  const rec = state.scenarios[s.id];
  const shownAnswer = fresh ?? rec?.answer ?? null;
  const mark = shownAnswer ? markScenario(s, shownAnswer) : null;
  const hasPlan = s.entry !== undefined && s.stop !== undefined && s.target !== undefined;
  const trade: TradeOverlay | undefined = phase !== "decide" && hasPlan
    ? {
        dir: s.dir, entry: s.entry as number, stop: s.stop as number, target: s.target as number, i: s.i,
        exit: phase === "revealed" && s.out
          ? { i: s.out.exit_i, price: s.out.exit,
              label: `${s.out.how === "target" ? "Target hit" : s.out.how === "stop" ? "Stopped out" : "Time exit"} ${s.out.r > 0 ? "+" : ""}${s.out.r}R` }
          : undefined,
      }
    : undefined;

  return (
    <div>
      {header}
      <ChartFrame caption={
        phase === "revealed"
          ? <><span className="font-semibold text-brand-text">{d.sym} · {d.date}.</span> The full session, with the rule-based plan drawn in.</>
          : <>Scenario {pos + 1} of {list.length} · frozen at the <span className="font-semibold text-brand-text">{s.time}</span> candle (it has just closed at {fmtPx(price)}). The faded candles are the previous session.</>
      }>
        <Legend layers={LAYERS} />
        <DayChart day={d} upto={phase === "revealed" ? undefined : s.i + 1} layers={LAYERS} trade={trade}
                  marks={phase === "decide" ? [{ i: s.i, text: "Decide here", pos: "above", tone: "note" }] : []} />
        <div className="mt-2"><DayFacts day={d} at={price} hideIdentity={phase !== "revealed"} /></div>
        <div className="mt-1 text-xs text-brand-mute">
          Relative volume on this candle: {s.rvol == null ? (d.rv[s.i] == null ? "not available" : `${d.rv[s.i]}×`) : `${s.rvol}×`} ·
          VWAP {fmtPx(d.vwap[s.i] ?? price)} · 20 EMA {fmtPx(d.ema[s.i] ?? price)}
        </div>
      </ChartFrame>

      {phase === "decide" && (
        <div className="rounded-2xl bg-brand-panel ring-1 ring-brand-border shadow-card p-4">
          <div className="font-medium text-sm">What do you do at the close of this candle?</div>
          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            <button type="button" onClick={() => answer("long")}
                    className="px-4 py-3 rounded-xl bg-teal-700 text-white font-semibold hover:bg-teal-800">Go long</button>
            <button type="button" onClick={() => answer("short")}
                    className="px-4 py-3 rounded-xl bg-rose-600 text-white font-semibold hover:bg-rose-700">Go short</button>
            <button type="button" onClick={() => answer("out")}
                    className="px-4 py-3 rounded-xl bg-brand-soft ring-1 ring-brand-border font-semibold hover:bg-white">Stay out</button>
          </div>
          {rec && <p className="mt-2 text-xs text-brand-mute">You decided this one before; a new answer replaces it.</p>}
        </div>
      )}

      {phase !== "decide" && mark && (
        <div className="rounded-2xl bg-brand-panel ring-1 ring-brand-border shadow-card p-4 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`px-2 py-0.5 rounded-md text-xs font-bold ${GRADE_CLS[s.grade]}`}>Grade {s.grade}</span>
            <span className="text-sm font-semibold">{KIND_LABEL[s.kind]}{s.dir ? (s.dir > 0 ? " · long side" : " · short side") : ""}</span>
            <span className={`ml-auto text-sm font-semibold ${mark.credit === 1 ? "text-teal-700" : mark.credit > 0 ? "text-amber-700" : "text-rose-700"}`}>
              {mark.credit === 1 ? "Full marks" : mark.credit > 0 ? "Half marks" : "No marks"}
            </span>
          </div>
          <div className="text-sm leading-relaxed">
            You chose <span className="font-semibold">{shownAnswer === "out" ? "stay out" : `go ${shownAnswer}`}</span>. {mark.headline}
          </div>
          {s.kind === "inside_cpr" && (
            <p className="text-sm leading-relaxed">
              Price has been closing inside the daily CPR. Inside the range there is no bias, the stop has nowhere logical
              to go and both sides are close. The rule is to wait for a 5-minute close outside it.
            </p>
          )}
          {s.kind === "extended" && (
            <p className="text-sm leading-relaxed">
              Price has already closed beyond {s.dir > 0 ? "R3" : "S3"}. Most of a normal day's travel is used up, so a
              fresh entry here buys the move late: the stop is far and the remaining room is small. The rule is no fresh
              entries past R3 / S3.
            </p>
          )}
          <Checklist s={s} />
          {hasPlan && (
            <div className="text-xs text-brand-mute tabular-nums">
              Rule-based plan: entry {fmtPx(s.entry as number)}, stop {fmtPx(s.stop as number)}, target {fmtPx(s.target as number)}
              {s.rr !== undefined && ` · reward : risk ${s.rr.toFixed(2)}`}
              {s.risk_pct !== undefined && ` · stop ${s.risk_pct}% away`}
              {s.qty !== undefined && ` · ${s.qty} shares for ₹150 risk`}
              {s.out?.cost_r !== undefined && ` · costs ≈ ${s.out.cost_r.toFixed(2)}R`}
            </div>
          )}
          {phase === "marked" ? (
            <StepBtn primary onClick={() => setPhase("revealed")}>Show what happened</StepBtn>
          ) : (
            <>
              <div className="rounded-xl bg-brand-soft ring-1 ring-brand-border px-3 py-2 text-sm leading-relaxed">
                <span className="font-semibold">What happened: </span>
                {s.out ? outcomeText(s) : "No rule-based trade to follow here — look at how price behaved around the CPR for the rest of the day."}
                {s.out && s.grade === "C" && s.out.r > 0 && " It worked this time — that does not make it a good decision. Over many such trades, the ones that fail the checklist lost money in our sample."}
                {s.out && s.grade !== "C" && s.out.r <= 0 && " It lost — that does not make it a bad decision. Even A-grade setups lose more often than they win; the plan is for the wins to be larger."}
              </div>
              <div className="flex flex-wrap gap-2">
                <StepBtn primary onClick={() => go(pos + 1)}>
                  {pos >= list.length - 1 ? "Finish this list" : "Next scenario"}
                </StepBtn>
                {pos > 0 && <StepBtn onClick={() => go(pos - 1)}>Previous</StepBtn>}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
