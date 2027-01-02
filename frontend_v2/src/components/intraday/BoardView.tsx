// -----------------------------------------------------------------------------
// Intraday tools — the morning board.
//
//   1. Get yesterday's NSE bhavcopy: one click fetches it through the Plutus
//      server, or download it with the link beside the button and upload it.
//      (Now and then, upload NSE's F&O list the same way.)
//   2. The F&O stocks with a narrow CPR are listed, narrowest first.
//   3. "Get history" fills in weekly and monthly CPR, ADR and the rest.
//      If it cannot, type them: the board never waits on the server.
//   4. The shortlist: the few stocks to watch, picked by a score that counts
//      plain facts about each stock's best trade card (lib/intraday/shortlist.ts).
//   5. The full table: every narrow stock with the best grade its long and its
//      short can still reach.
// -----------------------------------------------------------------------------
import { useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useSyncExternalStore } from "react";
import { getAuthSnapshot, subscribe as subscribeAuth } from "../../lib/auth";
import { BhavError, NSE_REPORTS_URL, bhavFileName, bhavFileUrl, fetchBhavcopy, lastTradingDay } from "../../lib/intraday/bhavApi";
import { parseBhavcopy, parseFnoList } from "../../lib/intraday/bhavcopy";
import { buildBoard, needsHistory, type BoardRow } from "../../lib/intraday/board";
import { clearHistoryJob, runHistoryJob, useHistoryJob } from "../../lib/intraday/historyJob";
import { isIsoDate } from "../../lib/intraday/history";
import { SCORE_FACTORS, SCORE_MAX, byScore, shortlist } from "../../lib/intraday/shortlist";
import {
  addFile, barsSaveFailedNow, dayNote, fileDates, fnoOf, removeFile, setDayNote, updateIntraday, useBars, useIntraday,
} from "../../lib/intraday/store";
import { relation } from "../../lib/learnCpr";
import { FactorChips, ScoreMeter, TradeBar } from "./meters";
import { Callout, DirTag, Field, LessonLink, Panel, StatusPill, btnGhost, btnPrimary, btnSmall, niceDate, pct, px, toNum } from "./ui";

type Msg = { tone: "good" | "bad" | "warn"; text: string };

const readText = (f: File): Promise<string> => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result ?? ""));
  r.onerror = () => rej(new Error(`${f.name} could not be read.`));
  r.readAsText(f);
});

const side = (close: number, lv: { tc: number; bc: number } | null): string =>
  !lv ? "?" : close > lv.tc ? "above" : close < lv.bc ? "below" : "inside";
const sideTone = (s: string) => (s === "above" ? "text-teal-700" : s === "below" ? "text-rose-600" : "text-brand-mute");

function useOwner(): { canEdit: boolean } {
  const a = useSyncExternalStore(subscribeAuth, getAuthSnapshot, getAuthSnapshot);
  return { canEdit: a.canEdit };
}

function Uploads({ onMsg }: { onMsg: (m: Msg[]) => void }) {
  const state = useIntraday();
  const bars = useBars();
  const input = useRef<HTMLInputElement>(null);
  const fno = fnoOf(state);
  const dates = fileDates(bars);
  const [day, setDay] = useState(() => lastTradingDay());
  const [busy, setBusy] = useState(false);
  const dayOk = isIsoDate(day);

  const take = async (files: FileList | null) => {
    if (!files?.length) return;
    const out: Msg[] = [];
    const texts: { name: string; text: string }[] = [];
    for (const f of Array.from(files)) {
      try { texts.push({ name: f.name, text: await readText(f) }); }
      catch (e) { out.push({ tone: "bad", text: e instanceof Error ? e.message : `${f.name} could not be read.` }); }
    }
    ingest(texts, out);
    if (input.current) input.current.value = "";
  };

  const fromNse = async () => {
    if (!dayOk || busy) return;
    setBusy(true);
    try {
      const file = await fetchBhavcopy(day);
      ingest([file], [{ tone: "good", text: `Fetched ${file.name} from NSE.` }]);
    } catch (e) {
      const why = e instanceof BhavError ? e.message : "The file could not be fetched.";
      const missing = e instanceof BhavError && (e.kind === "missing" || e.kind === "date");
      onMsg([{ tone: missing ? "warn" : "bad", text: missing
        ? `${niceDate(day)}: ${why} Pick another day.`
        : `${why} Nothing is lost: use the link "${bhavFileName(day)}" beside the button to download the file from NSE yourself, then press Upload file.` }]);
    } finally {
      setBusy(false);
    }
  };

  /** Read files into the board, whether they were uploaded or fetched. */
  const ingest = (texts: { name: string; text: string }[], out: Msg[]) => {
    let list = fnoOf(state).list;
    // F&O lists first, so price files in the same drop are filtered by the new list.
    for (const t of texts.filter((x) => /Derivatives on Individual Securities/i.test(x.text))) {
      try {
        const parsed = parseFnoList(t.text);
        list = parsed;
        const asOf = parsed.months[0] ?? "";
        updateIntraday((s) => ({ ...s, fno: { list: parsed, asOf } }));
        const leaving = Object.entries(parsed.stocks).filter(([, v]) => v.leaving).map(([k]) => k);
        out.push({ tone: "good", text: `${t.name}: F&O list replaced, ${Object.keys(parsed.stocks).length} stocks (${asOf}).${leaving.length ? ` Leaving F&O: ${leaving.join(", ")}.` : ""}` });
      } catch (e) {
        out.push({ tone: "bad", text: `${t.name}: ${e instanceof Error ? e.message : "not an F&O list."}` });
      }
    }
    for (const t of texts.filter((x) => !/Derivatives on Individual Securities/i.test(x.text))) {
      try {
        const file = parseBhavcopy(t.text);
        const n = addFile(file, (sym) => sym in list.stocks);
        const lost = Object.keys(list.stocks).filter((s) => !file.rows.some((r) => r.sym === s && r.series === "EQ"));
        out.push({ tone: n > 0 ? "good" : "bad", text: `${t.name}: ${niceDate(file.date)}, ${n} of ${Object.keys(list.stocks).length} F&O stocks read.${lost.length && lost.length <= 12 ? ` Not in the file: ${lost.join(", ")}.` : lost.length ? ` ${lost.length} F&O stocks are not in the file.` : ""}${file.skipped ? ` ${file.skipped} rows with unusable prices were left out.` : ""}` });
        if (barsSaveFailedNow()) out.push({ tone: "warn", text: "This browser's storage is full or blocked, so the file is held for this tab only. Remove older files below to make room." });
      } catch (e) {
        out.push({ tone: "bad", text: `${t.name}: ${e instanceof Error ? e.message : "not a bhavcopy file."}` });
      }
    }
    onMsg(out);
  };

  return (
    <Panel kicker="Step 1" title="Yesterday's NSE file"
           right={<button type="button" className={btnPrimary} onClick={() => input.current?.click()}>Upload file</button>}>
      <input ref={input} type="file" accept=".csv,text/csv" multiple className="hidden" onChange={(e) => void take(e.target.files)} />
      <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
        <label className="block text-xs">
          <span className="text-brand-mute font-medium">Day</span>
          <input type="date" value={day} onChange={(e) => setDay(e.target.value)}
                 className="mt-1 block rounded-lg ring-1 ring-brand-border bg-brand-soft px-2.5 py-1.5 text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-teal-600/50" />
        </label>
        <button type="button" className={btnGhost} disabled={!dayOk || busy} onClick={() => void fromNse()}>
          {busy ? "Fetching…" : dayOk && dates.includes(day) ? "Fetch it again from NSE" : "Get it from NSE"}
        </button>
        {dayOk && (
          <div className="text-xs leading-relaxed pb-1">
            <div className="text-brand-mute">or download it yourself, then press Upload file:</div>
            <a href={bhavFileUrl(day)} target="_blank" rel="noreferrer" className="font-mono text-teal-800 underline underline-offset-2">{bhavFileName(day)}</a>
            <span className="text-brand-mute"> · </span>
            <a href={NSE_REPORTS_URL} target="_blank" rel="noreferrer" className="text-teal-800 underline underline-offset-2">NSE's All Reports page</a>
          </div>
        )}
      </div>
      <p className="mt-3 text-sm text-brand-text/85">
        The file is NSE's "Full Bhavcopy and Security Deliverable data", <span className="font-mono text-xs">sec_bhavdata_full_DDMMYYYY.csv</span>.
        "Get it from NSE" asks the Plutus server to read that day's file from NSE's archive. The first link opens the same file straight from NSE in your browser;
        on the All Reports page it is under Equities &amp; SME. An uploaded file is read in this browser and never sent anywhere.
        Adding the earlier days too helps: every file adds one day of NSE's own prices to check the fetched history against.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs">
        <span className="text-brand-mute">Files held:</span>
        {dates.length === 0 && <span className="text-brand-mute">none yet</span>}
        {dates.slice(-8).map((d) => (
          <span key={d} className="inline-flex items-center gap-1 rounded-full bg-brand-soft ring-1 ring-brand-border pl-2 pr-1 py-0.5 tabular-nums">
            {d}
            <button type="button" aria-label={`Remove the file for ${d}`} className="rounded-full px-1 text-brand-mute hover:text-rose-600" onClick={() => removeFile(d)}>×</button>
          </span>
        ))}
        {dates.length > 8 && <span className="text-brand-mute">and {dates.length - 8} older</span>}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-brand-mute">
        <span>F&O list: {Object.keys(fno.list.stocks).length} stocks, {fno.asOf} {fno.bundled ? "(the copy that ships with Plutus)" : "(uploaded by you)"}.</span>
        <span>To refresh it, upload NSE's <span className="font-mono">fo_mktlots.csv</span> with the same button.</span>
        {!fno.bundled && <button type="button" className={btnSmall} onClick={() => updateIntraday((s) => ({ ...s, fno: null }))}>Use the built-in list</button>}
      </div>
    </Panel>
  );
}

function HistoryPanel({ rows }: { rows: BoardRow[] }) {
  const job = useHistoryJob();
  const { canEdit } = useOwner();
  const need = rows.filter(needsHistory).map((r) => r.sym);
  const all = rows.map((r) => r.sym);
  const failed = Object.entries(job.failed);
  return (
    <Panel kicker="Step 2" title="Weekly and monthly CPR, ADR, yesterday against the day before"
           right={
             <div className="flex flex-wrap gap-2">
               <button type="button" className={btnPrimary} disabled={job.running || need.length === 0} onClick={() => void runHistoryJob(need)}>
                 {job.running ? `Fetching ${job.done} of ${job.total}…` : need.length ? `Get history for ${need.length} stock${need.length === 1 ? "" : "s"}` : "History is complete"}
               </button>
               {need.length === 0 && all.length > 0 && (
                 <button type="button" className={btnGhost} disabled={job.running} onClick={() => void runHistoryJob(all)}>Fetch again</button>
               )}
             </div>}>
      <p className="text-sm text-brand-text/85">
        One click asks the Plutus server for six months of daily candles for the stocks listed below. Nothing runs on a timer.
        {!canEdit && " The server answers only the signed-in owner. If it refuses, sign in, or type the values on each stock's page."}
      </p>
      {job.running && (
        <div className="mt-3 h-2 rounded-full bg-brand-soft overflow-hidden">
          <div className="h-full bg-teal-700 transition-all" style={{ width: `${job.total ? (job.done / job.total) * 100 : 0}%` }} />
        </div>
      )}
      {!job.running && job.finishedAt && (
        <div className="mt-3 space-y-2">
          {job.ok.length > 0 && <Callout tone="good">History received for {job.ok.length} stock{job.ok.length === 1 ? "" : "s"}.</Callout>}
          {failed.length > 0 && (
            <Callout tone="warn" title={`Nothing new came back for ${failed.length} stock${failed.length === 1 ? "" : "s"}. The board still works with what it has.`}>
              {job.error && <div>{job.error}</div>}
              <div>Open the stock and use "Type weekly, monthly and ADR by hand", or try again later.</div>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {failed.slice(0, 40).map(([sym, why]) => (
                  <Link key={sym} to={`/intraday/s/${encodeURIComponent(sym)}`} title={why}
                        className="rounded-full bg-brand-panel ring-1 ring-brand-border px-2 py-0.5 text-xs font-semibold hover:bg-brand-soft">{sym}</Link>
                ))}
              </div>
              <div className="mt-2 flex gap-2">
                <button type="button" className={btnSmall} onClick={() => void runHistoryJob(failed.map(([s]) => s))}>Try these again</button>
                <button type="button" className={btnSmall} onClick={clearHistoryJob}>Dismiss</button>
              </div>
            </Callout>
          )}
        </div>
      )}
    </Panel>
  );
}

function DataBadge({ row }: { row: BoardRow }) {
  const d = row.data;
  const hl = d.mismatches.some((m) => m.field !== "c");
  if (!row.ctx) return <span className="text-rose-600">no data</span>;
  if (needsHistory(row)) return <span className="text-amber-600" title="Weekly CPR, monthly CPR or ADR is missing">needs history</span>;
  if (hl) return <span className="text-amber-600" title="Fetched highs or lows differ from NSE's file on some days">check</span>;
  if (d.stale) return <span className="text-amber-600" title="Fetched history is more than a week old">stale</span>;
  if (d.typed) return <span className="text-brand-mute" title="Values typed by you are in use">typed</span>;
  return <span className="text-teal-700" title={`${d.shared} day(s) checked against NSE's own file`}>ok</span>;
}

// ---- the shortlist ----------------------------------------------------------------------

function Shortlist({ rows, session, size }: { rows: BoardRow[]; session: string; size: number }) {
  const state = useIntraday();
  const [how, setHow] = useState(false);
  const ranked = rows.filter((r) => r.pick && r.complete).sort(byScore);
  const list = shortlist(rows, size);
  const waiting = rows.filter((r) => !r.complete).length;
  const last = list[list.length - 1];
  const tied = last ? ranked.slice(list.length).filter((r) => r.pick!.score.score === last.pick!.score.score).length : 0;
  const setSize = (n: number) => updateIntraday((s) => ({ ...s, settings: { ...s.settings, shortlist: Math.min(15, Math.max(3, n)) } }));
  const allStarred = list.length > 0 && list.every((r) => dayNote(state, session, r.sym).picked);
  const starAll = () => list.forEach((r) => setDayNote(session, r.sym, (n) => ({ ...n, picked: !allStarred })));

  return (
    <Panel kicker="Step 3" title={`Today's shortlist: the ${list.length || size} to watch`}
           right={
             <div className="flex flex-wrap items-center gap-2 text-xs">
               <span className="text-brand-mute">How many</span>
               <span className="inline-flex items-center rounded-lg ring-1 ring-brand-border overflow-hidden">
                 <button type="button" aria-label="One fewer" className="px-2 py-1 bg-brand-panel hover:bg-brand-soft font-bold" onClick={() => setSize(size - 1)}>−</button>
                 <span className="px-2.5 py-1 tabular-nums font-semibold bg-brand-soft">{size}</span>
                 <button type="button" aria-label="One more" className="px-2 py-1 bg-brand-panel hover:bg-brand-soft font-bold" onClick={() => setSize(size + 1)}>+</button>
               </span>
               {list.length > 0 && <button type="button" className={btnSmall} onClick={starAll}>{allStarred ? "Unstar these" : "★ Star these"}</button>}
               <button type="button" className={btnSmall} onClick={() => setHow((o) => !o)}>{how ? "Hide" : "How is it chosen?"}</button>
             </div>}>
      <p className="text-xs text-brand-mute mb-3">
        You cannot watch {rows.length} charts at 09:15. These are the narrow stocks whose best trade scores highest on a count of plain facts: the grade it can
        reach, whether the month agrees, a clear path to the target, an entry a real candle can hit, and charges that do not eat the trade.
        The score says where to look first. It does not say which stock will move.
      </p>

      {how && (
        <div className="mb-3 rounded-xl ring-1 ring-brand-border bg-brand-soft/60 p-3">
          <div className="text-xs font-semibold mb-1">The score, out of {SCORE_MAX}</div>
          <ul className="divide-y divide-brand-border/60">
            {SCORE_FACTORS.map((f) => (
              <li key={f.id} className="flex items-start gap-2 py-1.5 text-[13px]">
                <span className={`w-7 shrink-0 tabular-nums font-bold ${f.points > 0 ? "text-teal-700" : "text-rose-600"}`}>{f.points > 0 ? `+${f.points}` : `−${Math.abs(f.points)}`}</span>
                <span className="flex-1 min-w-0">{f.label}
                  <span className="ml-1.5 text-[10px] uppercase tracking-wide text-brand-mute">{f.basis === "course" ? "course-tested" : "practical"}</span></span>
                <LessonLink id={f.lesson} />
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] text-brand-mute leading-relaxed">
            "Course-tested" points rest on something the course measured. "Practical" points are about whether the trade can be placed inside the rules
            (an entry only a few paise wide is rarely hit by a 5-minute close); the course did not test them. Ties are broken by the wider entry, then the narrower CPR.
            Each stock is scored on its best card, so a stock with one good side ranks the same as one with two.
            The list is built from the table in lib/intraday/shortlist.ts: a factor can be added or re-weighted there.
          </p>
        </div>
      )}

      {list.length === 0 && (
        <Callout tone={waiting > 0 ? "warn" : "info"} title={waiting > 0 ? "Get history first." : "Nothing to shortlist today."}>
          {waiting > 0
            ? `${waiting} narrow stock${waiting === 1 ? " is" : "s are"} missing the weekly CPR, monthly CPR or ADR. Without them the score would be a guess, so no stock is shortlisted yet. Use Step 2, or type the values on a stock's page.`
            : "No narrow stock has a tradable setup. No trade is a valid day."}
        </Callout>
      )}

      <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">
        {list.map((r, i) => {
          const { card, score } = r.pick!;
          const w = card.window!, near = card.atNear!, far = card.atFar!;
          const star = dayNote(state, session, r.sym).picked;
          const other = card.dir > 0 ? r.plan!.short : r.plan!.long;
          const to = `/intraday/s/${encodeURIComponent(r.sym)}`;
          return (
            <div key={r.sym} className={`rounded-2xl bg-brand-panel ring-1 p-3 flex flex-col gap-2.5 ${card.status === "A" ? "ring-teal-700/40" : "ring-amber-500/50"}`}>
              <div className="flex items-center gap-2">
                <span className="w-6 h-6 shrink-0 rounded-full bg-slate-800 text-white text-xs font-bold grid place-items-center">{i + 1}</span>
                <Link to={to} className="font-display font-semibold text-base underline-offset-2 hover:underline truncate">{r.sym}</Link>
                <button type="button" aria-label={star ? `Stop watching ${r.sym}` : `Watch ${r.sym} today`} aria-pressed={star}
                        className={`text-base leading-none ${star ? "text-amber-500" : "text-brand-border hover:text-amber-500"}`}
                        onClick={() => setDayNote(session, r.sym, (n) => ({ ...n, picked: !n.picked }))}>★</button>
                <span className="ml-auto"><ScoreMeter score={score.score} max={score.max} /></span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-sm">
                <DirTag dir={card.dir} /><span className="font-semibold">{card.name}</span><StatusPill status={card.status} />
              </div>
              <div className="grid grid-cols-3 gap-2 text-xs tabular-nums">
                <div><div className="text-[10px] uppercase tracking-wide text-brand-mute font-semibold">Enter</div><div className="font-semibold">{px(w.near)}{w.far !== w.near ? <> – {px(w.far)}</> : null}</div></div>
                <div><div className="text-[10px] uppercase tracking-wide text-brand-mute font-semibold">Reward : risk</div><div className="font-semibold">{far.rr.toFixed(2)} – {near.rr.toFixed(2)}</div></div>
                <div><div className="text-[10px] uppercase tracking-wide text-brand-mute font-semibold">Shares</div><div className="font-semibold">{near.sizing.qty === far.sizing.qty ? near.sizing.qty : `${Math.min(near.sizing.qty, far.sizing.qty)} – ${Math.max(near.sizing.qty, far.sizing.qty)}`}</div></div>
              </div>
              <TradeBar card={card} />
              <FactorChips score={score} />
              <div className="text-[11px] text-brand-mute">
                Other side: {other === "A" ? "A possible" : other === "B" ? "B at best" : "skip"}
                {r.ctx?.adr ? ` · ADR ${pct((r.ctx.adr / r.bar.c) * 100)}` : ""} · CPR {r.width.toFixed(3)}%
                {r.ctx?.inside ? " · inside day" : ""}
              </div>
              <Link to={to} className={`${btnGhost} mt-auto`}>Open the plan →</Link>
            </div>
          );
        })}
      </div>

      {list.length > 0 && (
        <p className="mt-3 text-[11px] text-brand-mute">
          Picked from {ranked.length} narrow stock{ranked.length === 1 ? "" : "s"} with a tradable setup.
          {tied > 0 ? ` ${tied} more ${tied === 1 ? "has" : "have"} the same score as number ${list.length}: the cut between them is a tie-break, so glance at the table below.` : ""}
          {waiting > 0 ? ` ${waiting} left out because their history is missing.` : ""}
          {" "}After 09:15, type each one's open on its page: the open decides which card is in play.
        </p>
      )}
    </Panel>
  );
}

export function BoardView() {
  const state = useIntraday();
  const bars = useBars();
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [showSkips, setShowSkips] = useState(false);
  const [starred, setStarred] = useState(false);
  const [sort, setSort] = useState<"width" | "score">("score");
  const [q, setQ] = useState("");
  const [below, setBelow] = useState(String(state.settings.narrowBelow));
  const fno = fnoOf(state);
  const board = useMemo(() => buildBoard(bars, state, fno.list), [bars, state, fno.list]);

  const limit = Number.isFinite(toNum(below)) && toNum(below) > 0 ? toNum(below) : state.settings.narrowBelow;
  const setLimit = (v: string) => {
    setBelow(v);
    const n = toNum(v);
    if (Number.isFinite(n) && n > 0 && n <= 5) updateIntraday((s) => ({ ...s, settings: { ...s.settings, narrowBelow: n } }));
  };
  const narrow = board.rows.filter((r) => r.width < limit);
  const pool = showAll ? board.rows : narrow;
  const tradable = (r: BoardRow) => !!r.plan && r.plan.best !== "skip";
  const needle = q.trim().toUpperCase();
  const isStar = (r: BoardRow) => dayNote(state, board.session, r.sym).picked;
  const stars = board.rows.filter(isStar).length;
  const shown = (starred ? board.rows.filter(isStar) : pool.filter((r) => showSkips || !r.plan || tradable(r) || needsHistory(r)))
    .filter((r) => !needle || r.sym.includes(needle))
    .sort(sort === "score" ? byScore : (a, b) => a.width - b.width);
  const hidden = pool.length - pool.filter((r) => showSkips || !r.plan || tradable(r) || needsHistory(r)).length;
  const count = (g: "A" | "B") => narrow.filter((r) => r.plan?.best === g).length;
  const short = shortlist(narrow, state.settings.shortlist);
  const rankOf = new Map(short.map((r, i) => [r.sym, i + 1]));

  if (!board.fileDate) {
    return (
      <div className="space-y-4">
        <Uploads onMsg={setMsgs} />
        {msgs.map((m) => <Callout key={m.text} tone={m.tone}>{m.text}</Callout>)}
        <Callout tone="info" title="Nothing to show yet.">
          Upload yesterday's bhavcopy to build the board. Or use the Planner tab to work on one stock by typing its high, low and close.
        </Callout>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <Uploads onMsg={setMsgs} />
      {msgs.map((m) => <Callout key={m.text} tone={m.tone}>{m.text}</Callout>)}

      <Panel kicker={`Prices of ${niceDate(board.fileDate)}`} title={`Plan for ${niceDate(board.session)}`}>
        <div className="grid sm:grid-cols-[11rem_11rem_minmax(0,1fr)] gap-3 items-start">
          <Field label="Narrow CPR: width below" value={below} onChange={setLimit} suffix="% of pivot"
                 hint="0.10 is the course's line. Raise it to 0.2 on a day with nothing." />
          <Field label="Trading day" type="date" value={board.session}
                 onChange={(v) => { if (isIsoDate(v) && v > board.fileDate!) updateIntraday((s) => ({ ...s, sessionFor: { ...s.sessionFor, [board.fileDate!]: v } })); }}
                 hint="Change it when the next weekday is a holiday." />
          <div className="text-sm pt-5 space-y-1">
            <div><span className="font-semibold tabular-nums">{narrow.length}</span> of {board.rows.length} F&O stocks have a CPR under {limit}% wide.</div>
            <div className="text-brand-mute text-xs">
              Of those: {count("A")} could still make an A, {count("B")} a B at best, {narrow.filter((r) => r.plan?.best === "skip").length} have no tradable setup
              {narrow.some(needsHistory) ? `. ${narrow.filter(needsHistory).length} still need history, so their grade is a guess` : ""}.
            </div>
            {board.missing.length > 0 && <div className="text-xs text-amber-600">Not in the file: {board.missing.slice(0, 10).join(", ")}{board.missing.length > 10 ? ` and ${board.missing.length - 10} more` : ""}.</div>}
          </div>
        </div>
      </Panel>

      <HistoryPanel rows={narrow} />

      {narrow.length > 0 && <Shortlist rows={narrow} session={board.session} size={state.settings.shortlist} />}

      <Panel kicker="Step 4" title="Every narrow stock"
             right={
               <div className="flex flex-wrap items-center gap-2 text-xs">
                 <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a stock"
                        className="w-32 rounded-lg ring-1 ring-brand-border bg-brand-soft px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600/50" />
                 <button type="button" className={`${btnSmall} ${starred ? "!bg-amber-500 !text-white !ring-amber-500" : ""}`} disabled={stars === 0 && !starred} onClick={() => setStarred((o) => !o)}>★ Watching {stars}</button>
                 <button type="button" className={btnSmall} onClick={() => setSort((s) => (s === "score" ? "width" : "score"))}>Sorted by {sort === "score" ? "score" : "width"}</button>
                 <button type="button" className={btnSmall} onClick={() => setShowSkips((o) => !o)}>{showSkips ? "Hide" : "Show"} skips{hidden > 0 && !showSkips ? ` (${hidden})` : ""}</button>
                 <button type="button" className={btnSmall} onClick={() => setShowAll((o) => !o)}>{showAll ? "Narrow only" : "All F&O stocks"}</button>
               </div>}>
        <p className="text-xs text-brand-mute mb-2">
          The grade shown is the best each side can still reach. Six checks can only be made at the signal candle, so a morning "A possible" is a ceiling, not a promise.
          The score is the shortlist score of the stock's best card. A number badge marks the stocks in today's shortlist. Star the few you will watch.
        </p>
        <div className="overflow-x-auto -mx-1 px-1">
          <table className="w-full text-sm tabular-nums min-w-[66rem]">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-brand-mute">
                <th className="py-1.5 w-7" />
                <th className="py-1.5 pr-3 font-semibold">Stock</th>
                <th className="py-1.5 pr-3 font-semibold">Score</th>
                <th className="py-1.5 pr-3 font-semibold text-right">Close</th>
                <th className="py-1.5 pr-3 font-semibold text-right">Width</th>
                <th className="py-1.5 pr-3 font-semibold">CPR vs day before</th>
                <th className="py-1.5 pr-3 font-semibold">Weekly</th>
                <th className="py-1.5 pr-3 font-semibold">Monthly</th>
                <th className="py-1.5 pr-3 font-semibold text-right">ADR</th>
                <th className="py-1.5 pr-3 font-semibold">Long</th>
                <th className="py-1.5 pr-3 font-semibold">Short</th>
                <th className="py-1.5 pr-3 font-semibold">Look at first</th>
                <th className="py-1.5 font-semibold">Data</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const c = r.ctx;
                const wk = side(r.bar.c, c?.wk ?? null), mo = side(r.bar.c, c?.mo ?? null);
                const rel = c?.lvPrev ? relation(r.lv, c.lvPrev) : null;
                const top = r.pick?.card ?? null;
                const rank = rankOf.get(r.sym);
                const star = isStar(r);
                return (
                  <tr key={r.sym} className="border-t border-brand-border/60 hover:bg-brand-soft/60">
                    <td className="py-1.5">
                      <button type="button" aria-label={star ? `Stop watching ${r.sym}` : `Watch ${r.sym} today`} aria-pressed={star}
                              className={`px-1 text-base leading-none ${star ? "text-amber-500" : "text-brand-border hover:text-amber-500"}`}
                              onClick={() => setDayNote(board.session, r.sym, (n) => ({ ...n, picked: !n.picked }))}>★</button>
                    </td>
                    <td className="py-1.5 pr-3">
                      {rank && <span className="mr-1 inline-grid place-items-center w-4 h-4 rounded-full bg-slate-800 text-white text-[10px] font-bold align-[1px]" title={`Number ${rank} in today's shortlist`}>{rank}</span>}
                      <Link to={`/intraday/s/${encodeURIComponent(r.sym)}`} className="font-semibold text-teal-800 underline-offset-2 hover:underline">{r.sym}</Link>
                      {r.leaving && <span className="ml-1 text-[10px] text-amber-600" title="Leaving F&O">leaving</span>}
                      {c?.nr7 && <span className="ml-1 text-[10px] text-brand-mute" title="Yesterday was the narrowest range of seven days">NR7</span>}
                      {c?.inside && <span className="ml-1 text-[10px] text-brand-mute" title="Yesterday was an inside day">inside day</span>}
                    </td>
                    <td className="py-1.5 pr-3">{r.pick ? <span className={r.complete ? "" : "opacity-50"} title={r.complete ? undefined : "History is missing, so this score is a guess"}><ScoreMeter score={r.pick.score.score} max={r.pick.score.max} compact /></span> : <span className="text-brand-mute text-xs">—</span>}</td>
                    <td className="py-1.5 pr-3 text-right">{px(r.bar.c)}</td>
                    <td className={`py-1.5 pr-3 text-right ${r.width < limit ? "font-semibold" : ""}`}>{r.width.toFixed(3)}%</td>
                    <td className="py-1.5 pr-3 text-xs">{rel ? rel.replace(/_/g, " ") : <span className="text-brand-mute">?</span>}</td>
                    <td className={`py-1.5 pr-3 text-xs ${sideTone(wk)}`}>{wk}</td>
                    <td className={`py-1.5 pr-3 text-xs ${sideTone(mo)}`}>{mo}</td>
                    <td className="py-1.5 pr-3 text-right text-xs">{c?.adr ? pct((c.adr / r.bar.c) * 100) : "?"}</td>
                    <td className="py-1.5 pr-3">{r.plan ? <StatusPill status={r.plan.long} /> : "—"}</td>
                    <td className="py-1.5 pr-3">{r.plan ? <StatusPill status={r.plan.short} /> : "—"}</td>
                    <td className="py-1.5 pr-3 text-xs">
                      {top ? (
                        <>
                          <span className={top.dir > 0 ? "text-teal-700 font-semibold" : "text-rose-600 font-semibold"}>{top.dir > 0 ? "Long" : "Short"}</span> {top.name.toLowerCase()}
                          <div className="text-brand-mute">{top.atNear!.rr.toFixed(2)} to 1{top.targetAdrPct != null ? ` · target ${top.targetAdrPct}% of ADR away` : ""} · {top.inTheWay.length === 0 ? "clear path" : `${top.inTheWay.length} level${top.inTheWay.length === 1 ? "" : "s"} in the way`}</div>
                        </>
                      ) : <span className="text-brand-mute">—</span>}
                    </td>
                    <td className="py-1.5 text-xs"><DataBadge row={r} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {shown.length === 0 && (
          <p className="py-6 text-sm text-brand-mute text-center">
            {pool.length === 0 ? `No F&O stock has a CPR under ${limit}% today. Raise the width above, or stay out: no trade is a valid day.`
              : hidden > 0 && !needle ? `All ${hidden} narrow stocks are skips today. Use "Show skips" to see why.` : "No stock matches."}
          </p>
        )}
        <p className="mt-3 text-[11px] text-brand-mute">
          Weekly and monthly: where yesterday's close sits against that CPR. Width is (TC − BC) as a percent of the pivot, the way the course measures it.
        </p>
      </Panel>
    </div>
  );
}
