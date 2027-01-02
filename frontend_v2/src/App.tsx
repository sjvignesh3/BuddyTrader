import { Routes, Route, Outlet, Navigate } from "react-router-dom";
import Header from "./components/Header";
import RequireAuth, { ReadOnlyBanner } from "./components/AuthGate";
import ConsolePage from "./pages/ConsolePage";
import HomePage from "./pages/HomePage";
import JournalPage from "./pages/JournalPage";
import LearnPage from "./pages/LearnPage";
import IntradayPage from "./pages/IntradayPage";
import ExpensesPage from "./pages/ExpensesPage";
import GoldRoundupPage from "./pages/GoldRoundupPage";
import PositionSizerPage from "./pages/PositionSizerPage";
import NetWorthPage from "./pages/NetWorthPage";
import NotesPage from "./pages/NotesPage";
import PoolsPage from "./pages/PoolsPage";
import PoolDetailPage from "./pages/PoolDetailPage";
import StockDetailPage from "./pages/StockDetailPage";
import SyncStatusPage from "./pages/SyncStatusPage";
import UniversePage from "./pages/UniversePage";

/** One gate for the whole protected branch of the route tree. */
function ProtectedLayout() {
  return (
    <RequireAuth>
      {/* Rendered once here rather than per page — every tool gets the
          view-only notice without each one remembering to ask. */}
      <ReadOnlyBanner />
      <Outlet />
    </RequireAuth>
  );
}

export default function App() {
  return (
    <div className="min-h-full flex flex-col">
      <Header />
      <main className="flex-1 max-w-7xl w-full mx-auto px-3 sm:px-4 py-4 sm:py-6">
        {/* Home, Gold Round-Up and Learn are the only public routes — every other
            tool sits behind the password gate, and the API enforces the same
            token server-side. Gold Round-Up is shareable by link because it
            is pure arithmetic: it calls no API and shows no personal data. */}
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/gold-roundup" element={<GoldRoundupPage />} />
          {/* Learn is public for the same reason: static lessons and static
              example charts, progress kept in the browser, no API call. */}
          <Route path="/learn/*" element={<LearnPage />} />
          {/* Intraday tools are public for the same reason: they compute in the
              browser. Only the history button and the journal mirror use the API. */}
          <Route path="/intraday/*" element={<IntradayPage />} />
          {/* Header's "Sign in" target: shows the lock screen while locked,
              bounces Home once unlocked. */}
          <Route
            path="/unlock"
            element={
              <RequireAuth>
                <Navigate to="/" replace />
              </RequireAuth>
            }
          />
          <Route element={<ProtectedLayout />}>
            <Route path="/journal" element={<JournalPage />} />
            <Route path="/expenses" element={<ExpensesPage />} />
            <Route path="/notes" element={<NotesPage />} />
            <Route path="/position-sizer" element={<PositionSizerPage />} />
            <Route path="/net-worth" element={<NetWorthPage />} />
            <Route path="/pools" element={<PoolsPage />} />
            <Route path="/universe" element={<UniversePage />} />
            <Route path="/pools/:code" element={<PoolDetailPage />} />
            <Route path="/stocks/:symbol" element={<StockDetailPage />} />
            <Route path="/status" element={<SyncStatusPage />} />
            <Route path="/console" element={<ConsolePage />} />
          </Route>
        </Routes>
      </main>
      <footer className="py-5 text-center text-[11px] text-brand-mute select-none">
        Made for <span className="font-display font-semibold text-brand-text">Vicky</span>
        {" "}&amp; By <span className="font-display font-semibold text-brand-text">Vicky</span>
        {" "}<span className="text-rose-500">♥</span>
      </footer>
    </div>
  );
}
