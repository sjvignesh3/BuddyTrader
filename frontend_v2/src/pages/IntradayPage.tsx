// -----------------------------------------------------------------------------
// Intraday tools — the CPR course's rules as working tools.
//
// Public, like Learn: every tool computes in the browser and keeps its data
// in this browser, so nothing here can be "down". Two things use the Plutus
// server when the owner is signed in, and both are optional: the "Get history"
// button on the board, and a mirror of the journal and settings.
// -----------------------------------------------------------------------------
import { useMemo } from "react";
import { Link, NavLink, Navigate, Route, Routes, useParams } from "react-router-dom";
import { BoardView } from "../components/intraday/BoardView";
import { RiskView, SettingsView } from "../components/intraday/DeskViews";
import { JournalView } from "../components/intraday/JournalView";
import { StockView } from "../components/intraday/StockView";
import { CalculatorsView, ChecklistView, PlannerView, SizerView } from "../components/intraday/ToolViews";
import { useIntradaySync } from "../lib/intraday/sync";
import { Callout, btnGhost } from "../components/intraday/ui";
import { buildBoard, rowFor, sessionOf } from "../lib/intraday/board";
import { fileDates, fnoOf, saveFailed, useBars, useIntraday } from "../lib/intraday/store";
import { TypedValues } from "../components/intraday/StockView";

const TABS: { to: string; label: string; end?: boolean }[] = [
  { to: "/intraday", label: "Morning board", end: true },
  { to: "/intraday/planner", label: "Planner" },
  { to: "/intraday/sizer", label: "Sizer" },
  { to: "/intraday/checklist", label: "Checklist" },
  { to: "/intraday/journal", label: "Journal" },
  { to: "/intraday/risk", label: "Risk desk" },
  { to: "/intraday/calculators", label: "Calculators" },
  { to: "/intraday/settings", label: "Settings" },
];

function StockRoute() {
  const { sym = "" } = useParams();
  const state = useIntraday();
  const bars = useBars();
  const fno = fnoOf(state);
  const dates = fileDates(bars);
  const fileDate = dates[dates.length - 1] ?? null;
  const row = useMemo(
    () => (fileDate ? rowFor(sym, fileDate, sessionOf(fileDate, state), bars, state, fno.list) : null),
    [sym, fileDate, bars, state, fno.list]);
  const order = useMemo(() => {
    if (!fileDate) return [] as string[];
    return buildBoard(bars, state, fno.list).rows.filter((r) => r.width < state.settings.narrowBelow).map((r) => r.sym);
  }, [fileDate, bars, state, fno.list]);
  const at = order.indexOf(sym);
  const nav = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Link to="/intraday" className={btnGhost}>← Board</Link>
      {at >= 0 && (
        <div className="flex items-center gap-2 text-xs text-brand-mute">
          <span>{at + 1} of {order.length} narrow stocks</span>
          {order[at - 1] && <Link className={btnGhost} to={`/intraday/s/${encodeURIComponent(order[at - 1]!)}`}>‹ {order[at - 1]}</Link>}
          {order[at + 1] && <Link className={btnGhost} to={`/intraday/s/${encodeURIComponent(order[at + 1]!)}`}>{order[at + 1]} ›</Link>}
        </div>
      )}
    </div>
  );
  if (!row) {
    return (
      <div className="space-y-4">
        {nav}
        <Callout tone="warn" title={`${sym} is not in the uploaded file.`}>
          Upload a bhavcopy that carries it, or plan it by hand in the Planner tab.
        </Callout>
      </div>
    );
  }
  if (!row.plan) {
    return (
      <div className="space-y-4">
        {nav}
        <Callout tone="warn" title={`No plan could be built for ${sym}.`}>Its prices in the file could not be used.</Callout>
        <TypedValues sym={sym} ctx={null} />
      </div>
    );
  }
  return <StockView key={sym} plan={row.plan} session={row.plan.ctx.session} data={row.data} header={nav} />;
}

export default function IntradayPage() {
  const sync = useIntradaySync();   // keeps the optional server copy going on every tab
  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
        <div>
          <h1 className="font-display text-2xl font-semibold">Intraday tools</h1>
          <p className="text-sm text-brand-mute">The CPR course's rules, worked out for today's stocks. Cash segment, in and out the same day.</p>
        </div>
        <Link to="/learn" className="text-xs text-brand-mute underline underline-offset-2">Open the course</Link>
      </div>
      <nav className="mb-4 flex gap-1 overflow-x-auto no-scrollbar border-b border-brand-border print:hidden">
        {TABS.map((t) => (
          <NavLink key={t.to} to={t.to} end={t.end}
                   className={({ isActive }) => `px-3 py-2 text-sm font-semibold whitespace-nowrap border-b-2 -mb-px ${isActive ? "border-teal-700 text-teal-800" : "border-transparent text-brand-mute hover:text-brand-text"}`}>
            {t.label}
          </NavLink>
        ))}
      </nav>
      {saveFailed() && (
        <div className="mb-4"><Callout tone="warn" title="This browser refused to save.">Its storage is full or blocked. What you type stays until you close this tab.</Callout></div>
      )}
      <Routes>
        <Route index element={<BoardView />} />
        <Route path="s/:sym" element={<StockRoute />} />
        <Route path="planner" element={<PlannerView />} />
        <Route path="sizer" element={<SizerView />} />
        <Route path="checklist" element={<ChecklistView />} />
        <Route path="journal" element={<JournalView sync={sync} />} />
        <Route path="risk" element={<RiskView />} />
        <Route path="calculators" element={<CalculatorsView />} />
        <Route path="settings" element={<SettingsView sync={sync} />} />
        <Route path="*" element={<Navigate to="/intraday" replace />} />
      </Routes>
    </div>
  );
}
