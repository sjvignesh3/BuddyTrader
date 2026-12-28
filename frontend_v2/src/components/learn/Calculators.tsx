// -----------------------------------------------------------------------------
// Learn portal calculators — CPR levels, trading costs, position size and
// expectancy. All arithmetic is in lib/learnCpr.ts; these are just the forms.
// They appear inside lessons and together on the Tools page.
// -----------------------------------------------------------------------------
import { useState, type ReactNode } from "react";
import {
  DEFAULT_RATES, ZONE_LABEL, checkPlan, computeLevels, expectancy, roomCheck, roundTripCost,
  sizePosition, tradeResult, widthClass, zone, type CostRates, type Direction,
} from "../../lib/learnCpr";
import { useLearn } from "../../lib/learnStore";
import { fmtPx } from "./CandleChart";

const num = (s: string) => {
  const n = Number(s);
  return s.trim() !== "" && Number.isFinite(n) ? n : NaN;
};
const inr = (x: number, d = 2) =>
  "₹" + x.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });

export function CalcCard({ title, children, hint }: { title: string; children: ReactNode; hint?: string }) {
  return (
    <section className="my-4 rounded-2xl bg-brand-panel ring-1 ring-brand-border shadow-card p-4">
      <div className="text-[10px] font-bold uppercase tracking-widest text-brand-mute">Try it</div>
      <h4 className="font-display font-semibold text-lg">{title}</h4>
      {hint && <p className="text-xs text-brand-mute mt-0.5">{hint}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

export function Num({ label, value, onChange, suffix, step = "any" }: {
  label: string; value: string; onChange: (v: string) => void; suffix?: string; step?: string;
}) {
  return (
    <label className="block text-xs">
      <span className="text-brand-mute font-medium">{label}</span>
      <span className="mt-1 flex items-center rounded-lg ring-1 ring-brand-border bg-brand-soft
                       focus-within:ring-2 focus-within:ring-teal-600/50">
        <input type="number" inputMode="decimal" step={step} value={value}
               onChange={(e) => onChange(e.target.value)}
               className="w-full bg-transparent px-2.5 py-1.5 text-sm tabular-nums focus:outline-none" />
        {suffix && <span className="pr-2 text-brand-mute">{suffix}</span>}
      </span>
    </label>
  );
}

export function Stat({ label, value, tone = "" }: { label: string; value: ReactNode; tone?: string }) {
  return (
    <div className="rounded-xl bg-brand-soft ring-1 ring-brand-border px-3 py-2 min-w-0">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-brand-mute">{label}</div>
      <div className={`mt-0.5 text-base font-semibold tabular-nums ${tone}`}>{value}</div>
    </div>
  );
}

export function DirToggle({ value, onChange }: { value: Direction; onChange: (d: Direction) => void }) {
  return (
    <div className="inline-flex rounded-lg ring-1 ring-brand-border overflow-hidden text-xs font-semibold">
      {([[1, "Long (buy first)"], [-1, "Short (sell first)"]] as const).map(([d, label]) => (
        <button key={d} type="button" onClick={() => onChange(d)}
                className={`px-3 py-1.5 ${value === d
                  ? d > 0 ? "bg-teal-700 text-white" : "bg-rose-600 text-white"
                  : "bg-brand-soft text-brand-mute"}`}>
          {label}
        </button>
      ))}
    </div>
  );
}

// ---- CPR -----------------------------------------------------------------------------

export function CprCalc() {
  const [h, setH] = useState("1248.50");
  const [l, setL] = useState("1226.00");
  const [c, setC] = useState("1241.20");
  const [px, setPx] = useState("");
  const lv = computeLevels(num(h), num(l), num(c));
  const price = num(px);
  return (
    <CalcCard title="CPR and pivot calculator"
              hint="Type the previous session's high, low and close (previous week's for a weekly CPR, previous month's for a monthly one).">
      <div className="grid gap-3 grid-cols-2 sm:grid-cols-4">
        <Num label="Previous high" value={h} onChange={setH} />
        <Num label="Previous low" value={l} onChange={setL} />
        <Num label="Previous close" value={c} onChange={setC} />
        <Num label="Price now (optional)" value={px} onChange={setPx} />
      </div>
      {!lv ? (
        <p className="mt-3 text-xs text-rose-700">Enter a high that is not below the low, and a close above zero.</p>
      ) : (
        <>
          <div className="mt-3 grid gap-2 grid-cols-2 sm:grid-cols-4">
            <Stat label="TC" value={fmtPx(lv.tc)} tone="text-indigo-700" />
            <Stat label="Pivot" value={fmtPx(lv.p)} tone="text-indigo-700" />
            <Stat label="BC" value={fmtPx(lv.bc)} tone="text-indigo-700" />
            <Stat label="Width" value={`${lv.width_pct.toFixed(2)}% · ${widthClass(lv.width_pct)}`} />
          </div>
          <div className="mt-2 grid gap-2 grid-cols-4">
            {(["r1", "r2", "r3", "r4"] as const).map((k) =>
              <Stat key={k} label={k.toUpperCase()} value={fmtPx(lv[k])} tone="text-rose-700" />)}
            {(["s1", "s2", "s3", "s4"] as const).map((k) =>
              <Stat key={k} label={k.toUpperCase()} value={fmtPx(lv[k])} tone="text-teal-700" />)}
          </div>
          <div className="mt-2 grid gap-2 grid-cols-2 sm:grid-cols-3">
            <Stat label="Camarilla R3" value={fmtPx(lv.h3)} />
            <Stat label="Camarilla S3" value={fmtPx(lv.l3)} />
            {Number.isFinite(price) && price > 0 && (
              <Stat label="Price zone" value={ZONE_LABEL[zone(price, lv)]} />
            )}
          </div>
          <p className="mt-2 text-xs text-brand-mute">
            Narrow / medium / wide uses the fixed 0.10% and 0.20% cut-offs from cprbykgs.com. Lesson 3.2 shows why a
            fixed cut-off suits an index better than a stock.
          </p>
        </>
      )}
    </CalcCard>
  );
}

// ---- Costs ---------------------------------------------------------------------------

export function CostCalc() {
  const [dir, setDir] = useState<Direction>(1);
  const [entry, setEntry] = useState("500");
  const [exit, setExit] = useState("503");
  const [qty, setQty] = useState("30");
  const [rates, setRates] = useState<CostRates>(DEFAULT_RATES);
  const [showRates, setShowRates] = useState(false);
  const e = num(entry), x = num(exit), q = num(qty);
  const ok = e > 0 && x > 0 && q > 0;
  const [buy, sell] = dir > 0 ? [e, x] : [x, e];
  const cost = ok ? roundTripCost(buy * q, sell * q, rates) : null;
  const gross = ok ? (x - e) * dir * q : 0;
  const setRate = (k: keyof CostRates) => (v: string) =>
    setRates((r) => ({ ...r, [k]: Number.isFinite(num(v)) ? num(v) : r[k] }));
  return (
    <CalcCard title="What a round trip costs"
              hint="Equity intraday on NSE through a discount broker. Check the rates against your own broker's charges page.">
      <DirToggle value={dir} onChange={setDir} />
      <div className="mt-3 grid gap-3 grid-cols-3">
        <Num label={dir > 0 ? "Buy price (entry)" : "Sell price (entry)"} value={entry} onChange={setEntry} />
        <Num label={dir > 0 ? "Sell price (exit)" : "Buy price (exit)"} value={exit} onChange={setExit} />
        <Num label="Quantity" value={qty} onChange={setQty} step="1" />
      </div>
      {cost && (
        <>
          <div className="mt-3 grid gap-2 grid-cols-2 sm:grid-cols-4">
            <Stat label="Profit before costs" value={inr(gross)} tone={gross >= 0 ? "text-teal-700" : "text-rose-700"} />
            <Stat label="Total costs" value={inr(cost.total)} tone="text-rose-700" />
            <Stat label="Profit after costs" value={inr(gross - cost.total)}
                  tone={gross - cost.total >= 0 ? "text-teal-700" : "text-rose-700"} />
            <Stat label="Move needed to break even"
                  value={`${((cost.total / (e * q)) * 100).toFixed(3)}% · ${inr(cost.total / q)} a share`} />
          </div>
          <div className="mt-2 text-xs text-brand-mute tabular-nums flex flex-wrap gap-x-4 gap-y-0.5">
            <span>Brokerage {inr(cost.brokerage)}</span><span>STT {inr(cost.stt)}</span>
            <span>Exchange charge {inr(cost.txn)}</span><span>Stamp duty {inr(cost.stamp)}</span>
            <span>SEBI {inr(cost.sebi)}</span><span>GST {inr(cost.gst)}</span>
          </div>
        </>
      )}
      <button type="button" onClick={() => setShowRates((v) => !v)}
              className="mt-3 text-xs font-semibold text-brand-accent">
        {showRates ? "Hide the rates" : "Edit the rates"}
      </button>
      {showRates && (
        <div className="mt-2 grid gap-3 grid-cols-2 sm:grid-cols-4">
          <Num label="Brokerage per order" value={String(rates.brokeragePct)} onChange={setRate("brokeragePct")} suffix="%" />
          <Num label="Brokerage cap per order" value={String(rates.brokerageCap)} onChange={setRate("brokerageCap")} suffix="₹" />
          <Num label="STT on the sell side" value={String(rates.sttSellPct)} onChange={setRate("sttSellPct")} suffix="%" />
          <Num label="Exchange charge" value={String(rates.txnPct)} onChange={setRate("txnPct")} suffix="%" />
          <Num label="Stamp duty on the buy side" value={String(rates.stampBuyPct)} onChange={setRate("stampBuyPct")} suffix="%" />
          <Num label="SEBI charge" value={String(rates.sebiPct)} onChange={setRate("sebiPct")} suffix="%" />
          <Num label="GST" value={String(rates.gstPct)} onChange={setRate("gstPct")} suffix="%" />
        </div>
      )}
    </CalcCard>
  );
}

// ---- Position size -------------------------------------------------------------------

export function SizeCalc() {
  const settings = useLearn().settings;
  const [dir, setDir] = useState<Direction>(1);
  const [capital, setCapital] = useState(String(settings.capital));
  const [riskPct, setRiskPct] = useState(String(settings.riskPct));
  const [leverage, setLeverage] = useState("1");
  const [entry, setEntry] = useState("500");
  const [stop, setStop] = useState("497");
  const [target, setTarget] = useState("506");
  const cap = num(capital), rp = num(riskPct), lev = num(leverage) || 1;
  const plan = { direction: dir, entry: num(entry), stop: num(stop), target: num(target) };
  const chk = checkPlan(plan);
  const riskRs = (cap * rp) / 100;
  const size = chk.valid ? sizePosition(plan.entry, plan.stop, riskRs, cap, lev) : null;
  const atTarget = size && size.qty > 0 ? tradeResult(dir, plan.entry, plan.target, plan.stop, size.qty) : null;
  const atStop = size && size.qty > 0 ? tradeResult(dir, plan.entry, plan.stop, plan.stop, size.qty) : null;
  return (
    <CalcCard title="Position size from risk"
              hint="Quantity = rupees you accept losing ÷ distance from entry to stop. The quantity is the last thing you decide, never the first.">
      <DirToggle value={dir} onChange={setDir} />
      <div className="mt-3 grid gap-3 grid-cols-2 sm:grid-cols-3">
        <Num label="Capital" value={capital} onChange={setCapital} suffix="₹" />
        <Num label="Risk per trade" value={riskPct} onChange={setRiskPct} suffix="%" />
        <Num label="Leverage used (1 = none)" value={leverage} onChange={setLeverage} suffix="×" />
        <Num label="Entry" value={entry} onChange={setEntry} />
        <Num label="Stop" value={stop} onChange={setStop} />
        <Num label="Target" value={target} onChange={setTarget} />
      </div>
      {!chk.valid ? (
        <p className="mt-3 text-xs text-rose-700">{chk.problem}</p>
      ) : size && (
        <>
          <div className="mt-3 grid gap-2 grid-cols-2 sm:grid-cols-4">
            <Stat label="Quantity" value={size.qty} />
            <Stat label="Position value" value={inr(size.positionValue, 0)} />
            <Stat label="Risk if stopped" value={inr(size.riskRs, 0)} tone="text-rose-700" />
            <Stat label="Reward : risk" value={`${chk.rr.toFixed(2)} : 1`}
                  tone={chk.rr >= 1.5 ? "text-teal-700" : "text-rose-700"} />
          </div>
          {atTarget && atStop && (
            <div className="mt-2 grid gap-2 grid-cols-2 sm:grid-cols-4">
              <Stat label="At target, after costs" value={`${inr(atTarget.netPnl, 0)} (${atTarget.rNet.toFixed(2)}R)`} tone="text-teal-700" />
              <Stat label="At stop, after costs" value={`${inr(atStop.netPnl, 0)} (${atStop.rNet.toFixed(2)}R)`} tone="text-rose-700" />
              <Stat label="Costs as a share of risk" value={`${(atTarget.costR * 100).toFixed(0)}%`}
                    tone={atTarget.costR > 0.25 ? "text-rose-700" : "text-teal-700"} />
              <Stat label="Stop distance" value={`${chk.riskPct.toFixed(2)}%`} />
            </div>
          )}
          <p className="mt-2 text-xs text-brand-mute">
            {size.limitedBy === "margin"
              ? "Capital, not risk, capped the quantity here — the full risk amount would need a bigger position than this capital allows."
              : "The risk rule set the quantity."}
            {atTarget && atTarget.costR > 0.25 &&
              " Costs take more than a quarter of the risk on this trade — the stop is very close to the entry."}
            {chk.rr < 1.5 && " Reward is under 1.5 times the risk — the course rule is to skip this."}
          </p>
        </>
      )}
    </CalcCard>
  );
}

// ---- Room against the average daily range ----------------------------------------------

export function RoomCalc() {
  const [ranges, setRanges] = useState("11, 9, 12, 10, 11, 8.5, 13, 10, 9, 11.5");
  const [high, setHigh] = useState("506");
  const [low, setLow] = useState("501");
  const [entry, setEntry] = useState("505");
  const [stop, setStop] = useState("503.5");
  const [target, setTarget] = useState("509.5");
  const list = ranges.split(/[\s,;]+/).map((x) => Number(x)).filter((x) => Number.isFinite(x) && x > 0);
  const adr = list.length ? list.reduce((a, b) => a + b, 0) / list.length : NaN;
  const rm = roomCheck(adr, num(high), num(low), num(entry), num(stop), num(target));
  const pctOf = (x: number) => `${Math.round(x * 100)}%`;
  return (
    <CalcCard title="Room — the trade against the stock's average daily range"
              hint="Type the high-to-low range of the last ten daily candles (in rupees), then today's high and low so far and your plan.">
      <label className="block text-xs text-brand-mute">
        Last ten daily ranges, in rupees
        <input value={ranges} onChange={(e) => setRanges(e.target.value)} inputMode="decimal"
               className="mt-1 w-full rounded-lg border border-brand-border bg-white px-3 py-2 text-sm text-brand-text tabular-nums" />
      </label>
      <div className="mt-3 grid gap-3 grid-cols-2 sm:grid-cols-5">
        <Num label="Today's high so far" value={high} onChange={setHigh} />
        <Num label="Today's low so far" value={low} onChange={setLow} />
        <Num label="Entry" value={entry} onChange={setEntry} />
        <Num label="Stop" value={stop} onChange={setStop} />
        <Num label="Target" value={target} onChange={setTarget} />
      </div>
      {Number.isFinite(adr) && (
        <div className="mt-3 grid gap-2 grid-cols-2 sm:grid-cols-4">
          <Stat label={`ADR (${list.length} day${list.length === 1 ? "" : "s"})`} value={inr(adr)} />
          {rm.valid && <Stat label="ADR already used today" value={pctOf(rm.used)} />}
          {rm.valid && <Stat label="Day's range if the target is hit" value={`${rm.needed.toFixed(2)} × ADR`}
                             tone={rm.needed > 1 ? "text-rose-700" : ""} />}
          {rm.valid && <Stat label="Stop, as a share of ADR" value={`${(rm.stopShare * 100).toFixed(1)}%`}
                             tone={rm.stopShare < 0.1 ? "text-rose-700" : ""} />}
        </div>
      )}
      {Number.isFinite(adr) && !rm.valid && (
        <p className="mt-2 text-xs text-rose-700">Check the plan: the stop and the target must be on opposite sides of the entry.</p>
      )}
      {rm.valid && (
        <p className="mt-2 text-xs text-brand-mute">
          Reward-to-risk {rm.rr.toFixed(2)}.
          {rm.stopShare < 0.1 && " The stop is under a tenth of the ADR: in the course's data such stops were hit about three times in four, and charges took about half the risk."}
          {rm.needed > 1 && " The target needs a day larger than the stock's usual range: in the course's data such targets were reached about one time in four, against more than one in three for nearer ones."}
          {rm.stopShare >= 0.1 && rm.needed <= 1 && " Nothing here argues against the trade. This is a check on room, not a reason to take it."}
        </p>
      )}
    </CalcCard>
  );
}

// ---- Expectancy ----------------------------------------------------------------------

export function ExpectancyCalc() {
  const [win, setWin] = useState("40");
  const [avgWin, setAvgWin] = useState("2");
  const [avgLoss, setAvgLoss] = useState("1");
  const [cost, setCost] = useState("0.25");
  const [n, setN] = useState("50");
  const w = num(win) / 100;
  const e = expectancy(w, num(avgWin), num(avgLoss));
  const net = Math.round((e - num(cost)) * 100) / 100;
  const breakeven = (num(avgLoss) + num(cost)) / (num(avgWin) + num(avgLoss));
  const ok = [w, e, net, breakeven].every(Number.isFinite);
  // Chance of a run of k losses somewhere in n trades is high; show the simple streak odds.
  const streak5 = ok ? Math.pow(1 - w, 5) * 100 : 0;
  return (
    <CalcCard title="Expectancy — what a method earns per trade"
              hint="R is one unit of planned risk. A method is its win rate, its average win and loss, and its costs — together.">
      <div className="grid gap-3 grid-cols-2 sm:grid-cols-5">
        <Num label="Win rate" value={win} onChange={setWin} suffix="%" />
        <Num label="Average win" value={avgWin} onChange={setAvgWin} suffix="R" />
        <Num label="Average loss" value={avgLoss} onChange={setAvgLoss} suffix="R" />
        <Num label="Costs per trade" value={cost} onChange={setCost} suffix="R" />
        <Num label="Number of trades" value={n} onChange={setN} step="1" />
      </div>
      {ok && (
        <div className="mt-3 grid gap-2 grid-cols-2 sm:grid-cols-4">
          <Stat label="Per trade, before costs" value={`${e > 0 ? "+" : ""}${e.toFixed(2)}R`}
                tone={e > 0 ? "text-teal-700" : "text-rose-700"} />
          <Stat label="Per trade, after costs" value={`${net > 0 ? "+" : ""}${net.toFixed(2)}R`}
                tone={net > 0 ? "text-teal-700" : "text-rose-700"} />
          <Stat label={`Over ${num(n) || 0} trades`} value={`${(net * (num(n) || 0)).toFixed(1)}R`}
                tone={net > 0 ? "text-teal-700" : "text-rose-700"} />
          <Stat label="Win rate needed to break even" value={`${(breakeven * 100).toFixed(0)}%`} />
        </div>
      )}
      {ok && (
        <p className="mt-2 text-xs text-brand-mute">
          At this win rate, any given five trades in a row are all losers {streak5.toFixed(1)}% of the time — over a few
          hundred trades a streak like that is expected, not a sign the method broke.
        </p>
      )}
    </CalcCard>
  );
}
