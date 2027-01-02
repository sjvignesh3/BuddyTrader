// -----------------------------------------------------------------------------
// Intraday tools — the risk desk and the settings.
//
//   RiskView      today's limits from the journal: may I take another trade?
//   SettingsView  capital, risk, leverage, the narrow line, limits, charges,
//                 and a backup file of everything kept in this browser
// -----------------------------------------------------------------------------
import { useMemo, useRef, useState } from "react";
import { DEFAULT_SETTINGS, type IntradaySettings } from "../../lib/intraday/engine";
import { capitalState, journalStats, limitState, tradeNumbers } from "../../lib/intraday/journal";
import {
  clearFetched, fileDates, getIntraday, normaliseState, replaceIntraday, todayIso, updateIntraday, useBars, useIntraday,
} from "../../lib/intraday/store";
import type { SyncStatus } from "../../lib/intraday/sync";
import { DEFAULT_RATES } from "../../lib/learnCpr";
import { Callout, Field, LessonLink, Panel, Stat, btnGhost, btnSmall, inr, px, signedInr, signedR, toNum } from "./ui";

function Meter({ label, used, limit, text }: { label: string; used: number; limit: number; text: string }) {
  const share = limit > 0 ? Math.min(1, Math.max(0, used / limit)) : 0;
  return (
    <div>
      <div className="flex justify-between text-xs"><span className="font-medium">{label}</span><span className="tabular-nums text-brand-mute">{text}</span></div>
      <div className="mt-1 h-2 rounded-full bg-brand-soft ring-1 ring-brand-border overflow-hidden">
        <div className={`h-full ${share >= 1 ? "bg-rose-600" : share >= 0.5 ? "bg-amber-500" : "bg-teal-700"}`} style={{ width: `${share * 100}%` }} />
      </div>
    </div>
  );
}

export function RiskView() {
  const state = useIntraday();
  const st = state.settings;
  const mode = state.mode;
  const today = todayIso();
  const limits = useMemo(() => limitState(state.journal, mode, today, st), [state.journal, mode, today, st]);
  const cap = useMemo(() => capitalState(state.journal, state.cash, mode, st), [state.journal, state.cash, mode, st]);
  const stats = useMemo(() => journalStats(state.journal, mode, st.rates), [state.journal, mode, st.rates]);
  const recent = useMemo(() => state.journal.filter((t) => !t.deleted && t.mode === mode)
    .map((t) => ({ t, n: tradeNumbers(t, st.rates) })).filter((x) => x.n.status === "closed")
    .sort((a, b) => (a.t.date + a.t.createdAt < b.t.date + b.t.createdAt ? 1 : -1)).slice(0, 12), [state.journal, mode, st.rates]);
  let streak = 0;
  for (const x of recent) { if (x.n.net <= 0) streak += 1; else break; }
  const lossR = (r: number) => Math.max(0, -r);
  const riskPctOfCapital = cap.now > 0 ? (st.riskRs / cap.now) * 100 : null;

  return (
    <div className="space-y-4">
      <Panel kicker={`${mode === "paper" ? "Paper" : "Real"} book · today`} title="May I take another trade?">
        {limits.stop
          ? <Callout tone="bad" title="No. Stop here.">{limits.stop}</Callout>
          : <Callout tone="good" title={`Yes: ${limits.tradesLeft} trade${limits.tradesLeft === 1 ? "" : "s"} left today.`}>
              You can lose {signedR(-(st.dailyLossR - lossR(limits.rToday))).replace("−", "")} more today before the daily limit. Each trade still has to pass the checklist.
            </Callout>}
        <div className="mt-4 grid md:grid-cols-2 gap-x-8 gap-y-3">
          <Meter label="Trades today" used={limits.tradesToday} limit={st.maxTradesPerDay} text={`${limits.tradesToday} of ${st.maxTradesPerDay}`} />
          <Meter label="Loss today" used={lossR(limits.rToday)} limit={st.dailyLossR} text={`${signedR(limits.rToday)} · limit −${st.dailyLossR}R (${inr(st.dailyLossR * st.riskRs)})`} />
          <Meter label="Loss this week" used={lossR(limits.rWeek)} limit={st.weeklyLossR} text={`${signedR(limits.rWeek)} · limit −${st.weeklyLossR}R (${inr(st.weeklyLossR * st.riskRs)})`} />
          <Meter label="Loss this month" used={lossR(limits.rMonth)} limit={st.monthlyLossR} text={`${signedR(limits.rMonth)} · limit −${st.monthlyLossR}R (${inr(st.monthlyLossR * st.riskRs)})`} />
        </div>
        <p className="mt-3 text-[11px] text-brand-mute">
          The limits come from the course and can be changed in Settings. What matters is that they are set before the day starts and obeyed. <LessonLink id="7.3" />
          {" "}Results here are after charges, so a full stop counts a little more than 1R.
        </p>
      </Panel>

      <Panel kicker="Right now" title="Money and exposure">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <Stat label="Capital now" value={inr(cap.now)} sub={signedInr(cap.net) + " so far"} />
          <Stat label="Risk per trade" value={inr(st.riskRs)} sub={riskPctOfCapital == null ? undefined : `${riskPctOfCapital.toFixed(2)}% of capital now`}
                tone={riskPctOfCapital != null && riskPctOfCapital > 1 ? "text-rose-600" : ""} />
          <Stat label="At risk in open trades" value={inr(limits.openRiskRs)} sub={stats.open ? `${stats.open} open` : "nothing open"} />
          <Stat label="Largest position" value={inr(st.capital * st.leverage)} sub={`${inr(st.capital)} × ${st.leverage}`} />
          <Stat label="Held as margin" value={inr(cap.inUse)} />
          <Stat label="Free to use" value={inr(cap.free)} tone={cap.free < 0 ? "text-rose-600" : ""} />
          <Stat label="Losses in a row" value={streak} sub={recent.length ? `from the last ${recent.length} closed trade${recent.length === 1 ? "" : "s"}` : "no closed trades yet"} />
          <Stat label="Deepest fall so far" value={`${stats.maxDrawdownR.toFixed(2)}R`} />
        </div>
        {riskPctOfCapital != null && riskPctOfCapital > 1 && (
          <div className="mt-3"><Callout tone="warn">Your risk per trade is now {riskPctOfCapital.toFixed(2)}% of your capital. That is more than double the course's 0.5%: lower the rupee risk in Settings as the capital falls. <LessonLink id="7.1" /></Callout></div>
        )}
        {streak >= 3 && (
          <div className="mt-3"><Callout tone="info">{streak} losses in a row. The course's numbers say five in a row is normal in any 50 trades, so this alone does not mean the method broke. Check the journal for broken rules instead. <LessonLink id="7.3" /></Callout></div>
        )}
        {recent.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1">
            {[...recent].reverse().map(({ t, n }) => (
              <span key={t.id} title={`${t.date} ${t.sym} ${signedR(n.netR)}`}
                    className={`w-7 h-7 grid place-items-center rounded-md text-[10px] font-bold text-white ${n.net > 0 ? "bg-teal-700" : "bg-rose-600"}`}>{n.net > 0 ? "W" : "L"}</span>
            ))}
            <span className="text-[11px] text-brand-mute self-center ml-1">oldest to newest</span>
          </div>
        )}
      </Panel>
    </div>
  );
}

// ---- Settings ---------------------------------------------------------------------

type NumKey = Exclude<keyof IntradaySettings, "rates">;

const FIELDS: { key: NumKey; label: string; suffix?: string; hint: string; max?: number }[] = [
  { key: "capital", label: "Capital", suffix: "₹", hint: "Your own money for intraday. Also the paper book's starting capital." },
  { key: "riskRs", label: "Risk per trade", suffix: "₹", hint: "What one stopped trade may lose. The course uses 0.5% of capital." },
  { key: "leverage", label: "Leverage", suffix: "×", hint: "Your broker's intraday multiple for cash stocks. Capital × this caps the position." },
  { key: "narrowBelow", label: "Narrow CPR below", suffix: "% of pivot", hint: "The board's default line. 0.10 in the course.", max: 5 },
  { key: "stopFloorPct", label: "Smallest stop", suffix: "% of price", hint: "A stop tighter than this is skipped. 0.2 in the course." },
  { key: "adrFloorPct", label: "Smallest stop", suffix: "% of ADR", hint: "A stop tighter than this share of an average day is skipped. 10 in the course." },
  { key: "maxTradesPerDay", label: "Most trades in a day", hint: "2 in the course." },
  { key: "dailyLossR", label: "Daily loss limit", suffix: "R", hint: "2 in the course." },
  { key: "weeklyLossR", label: "Weekly loss limit", suffix: "R", hint: "5 in the course." },
  { key: "monthlyLossR", label: "Monthly loss limit", suffix: "R", hint: "10 in the course." },
];

const RATE_FIELDS: { key: keyof typeof DEFAULT_RATES; label: string; suffix: string }[] = [
  { key: "brokeragePct", label: "Brokerage", suffix: "% per order" },
  { key: "brokerageCap", label: "Brokerage cap", suffix: "₹ per order" },
  { key: "sttSellPct", label: "STT on the sell side", suffix: "%" },
  { key: "txnPct", label: "Exchange charge", suffix: "%" },
  { key: "sebiPct", label: "SEBI fee", suffix: "%" },
  { key: "stampBuyPct", label: "Stamp duty on the buy side", suffix: "%" },
  { key: "gstPct", label: "GST", suffix: "%" },
];

export function SettingsView({ sync }: { sync: SyncStatus }) {
  const state = useIntraday();
  const bars = useBars();
  const st = state.settings;
  const file = useRef<HTMLInputElement>(null);
  const [msg, setMsg] = useState<{ tone: "good" | "bad"; text: string } | null>(null);
  const [text, setText] = useState<Record<string, string>>({});
  const val = (k: string, n: number) => text[k] ?? String(n);
  const setNum = (key: NumKey, v: string, max?: number) => {
    setText((t) => ({ ...t, [key]: v }));
    const n = toNum(v);
    const zeroOk = key === "stopFloorPct" || key === "adrFloorPct";
    if (Number.isFinite(n) && (zeroOk ? n >= 0 : n > 0) && (max == null || n <= max)) updateIntraday((s) => ({ ...s, settings: { ...s.settings, [key]: n } }));
  };
  const setRate = (key: keyof typeof DEFAULT_RATES, v: string) => {
    setText((t) => ({ ...t, [`r.${key}`]: v }));
    const n = toNum(v);
    if (Number.isFinite(n) && n >= 0) updateIntraday((s) => ({ ...s, settings: { ...s.settings, rates: { ...s.settings.rates, [key]: n } } }));
  };
  const reset = () => { setText({}); updateIntraday((s) => ({ ...s, settings: { ...DEFAULT_SETTINGS } })); };

  const download = () => {
    const blob = new Blob([JSON.stringify(getIntraday(), null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `plutus-intraday-${todayIso()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const restore = async (f: File | undefined) => {
    if (!f) return;
    try {
      const raw = JSON.parse(await f.text()) as unknown;
      if (!raw || typeof raw !== "object" || (raw as { v?: unknown }).v !== 1 || !("settings" in raw)) throw new Error("not a Plutus intraday backup");
      const next = normaliseState(raw);
      replaceIntraday(next);
      setText({});
      setMsg({ tone: "good", text: `Restored: ${next.journal.filter((t) => !t.deleted).length} trades and your settings.` });
    } catch (e) {
      setMsg({ tone: "bad", text: `That file could not be used: ${e instanceof Error ? e.message : "it is not a backup"}. Nothing was changed.` });
    }
    if (file.current) file.current.value = "";
  };
  const dates = fileDates(bars);

  return (
    <div className="space-y-4">
      <Panel kicker="Used by every tool here" title="Your numbers" right={<button type="button" className={btnSmall} onClick={reset}>Back to the course's defaults</button>}>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          {FIELDS.map((f) => <Field key={f.key} label={f.label} suffix={f.suffix} hint={f.hint} value={val(f.key, st[f.key])} onChange={(v) => setNum(f.key, v, f.max)} />)}
        </div>
        <p className="mt-3 text-xs text-brand-mute">
          With these numbers: one stopped trade loses about {inr(st.riskRs)} ({st.capital > 0 ? ((st.riskRs / st.capital) * 100).toFixed(2) : "—"}% of capital),
          the largest position is {inr(st.capital * st.leverage)}, and the day ends at −{inr(st.dailyLossR * st.riskRs)}. Changes are saved as you type.
        </p>
      </Panel>

      <Panel kicker="Round-trip costs" title="Charges">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {RATE_FIELDS.map((f) => <Field key={f.key} label={f.label} suffix={f.suffix} value={val(`r.${f.key}`, st.rates[f.key])} onChange={(v) => setRate(f.key, v)} />)}
        </div>
        <p className="mt-3 text-xs text-brand-mute">The defaults are the course's rates for a discount broker in the cash segment. Check them against one of your own contract notes and correct them here. <LessonLink id="1.3" /></p>
      </Panel>

      <Panel kicker="Where things are kept" title="Data and backup">
        <Callout tone={sync.phase === "offline" ? "warn" : "info"}>{sync.message}</Callout>
        <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2">
          <Stat label="Trades in the journal" value={state.journal.filter((t) => !t.deleted).length} />
          <Stat label="NSE files held" value={dates.length} sub={dates.length ? `${dates[0]} to ${dates[dates.length - 1]}` : "none"} />
          <Stat label="Stocks with fetched history" value={Object.keys(bars.fetched).length} />
          <Stat label="Stocks with typed values" value={Object.keys(state.manual).length} />
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={btnGhost} onClick={download}>Download a backup file</button>
          <button type="button" className={btnGhost} onClick={() => file.current?.click()}>Restore from a backup file</button>
          <button type="button" className={btnGhost} disabled={!Object.keys(bars.fetched).length} onClick={() => { clearFetched(); setMsg({ tone: "good", text: "Fetched history cleared. Uploaded NSE files are untouched." }); }}>Clear fetched history</button>
          <input ref={file} type="file" accept="application/json,.json" className="hidden" onChange={(e) => void restore(e.target.files?.[0])} />
        </div>
        {msg && <div className="mt-3"><Callout tone={msg.tone}>{msg.text}</Callout></div>}
        <p className="mt-3 text-[11px] text-brand-mute">
          The backup holds your settings, typed values, the recent days' notes and the whole journal. Price files are not in it: upload them again when needed.
          Restoring replaces what is in this browser with the file.
        </p>
      </Panel>
      <p className="text-[11px] text-brand-mute">Tick size used for price steps is read from each stock's price: {px(0.01)} under ₹250, {px(0.05)} under ₹1,000, {px(0.1)} under ₹5,000, {px(0.5)} under ₹10,000, {px(1)} under ₹20,000, {px(5)} above.</p>
    </div>
  );
}
