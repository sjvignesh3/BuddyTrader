// -----------------------------------------------------------------------------
// Transactions — grouped history (Today / Yesterday / dates) with search,
// category / intent filters and per-row edit · duplicate · delete. Scoped to
// the selected month by default; "All history" widens the net for searches.
// -----------------------------------------------------------------------------
import { useEffect, useMemo, useState } from "react";
import type { CategoryMaps, SpendView } from "../../lib/expenses";
import { monthKey, monthLabel, num, todayIso } from "../../lib/expenses";
import { fmtMoney } from "../../lib/money";
import type { Expense, Intent } from "../../lib/expensesApi";
import { EmptyState, GhostBtn, RowBtn, Segmented } from "../journal/ui";
import { CategoryChip, IntentDot } from "./ui";

interface Props {
  expenses: Expense[];             // all history, date desc
  maps: CategoryMaps;
  monthSel: string;
  /** Root category filter pushed from the Overview drill-down (0 = uncategorised). */
  rootFilter: number | null;
  onRootFilter: (id: number | null) => void;
  /** Page-level spending view — seeds the reimbursable filter below. */
  spendView: SpendView;
  onEdit: (e: Expense) => void;
  onDuplicate: (e: Expense) => void;
  onDelete: (e: Expense) => void;
  /** Flip pending ⇄ received on a reimbursable row. */
  onToggleReimbursed: (e: Expense) => void;
}

/** all = every row · true = hide reimbursable · reimbursable = only those. */
type ReimbFilter = "all" | "true" | "reimbursable";

const dateHeading = (iso: string): string => {
  const today = todayIso();
  if (iso === today) return "Today";
  const y = new Date(`${today}T00:00:00`);
  y.setDate(y.getDate() - 1);
  const yIso = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, "0")}-${String(y.getDate()).padStart(2, "0")}`;
  if (iso === yIso) return "Yesterday";
  return new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", {
    weekday: "short", day: "2-digit", month: "short", year: "numeric",
  });
};

export default function TransactionsTab({
  expenses, maps, monthSel, rootFilter, onRootFilter, spendView,
  onEdit, onDuplicate, onDelete, onToggleReimbursed,
}: Props) {
  const [q, setQ] = useState("");
  const [intent, setIntent] = useState<Intent | "all">("all");
  const [scope, setScope] = useState<"month" | "all">("month");
  const [reimb, setReimb] = useState<ReimbFilter>(spendView === "true" ? "true" : "all");
  // Follow the page-level toggle when it changes; the local "reimbursable only"
  // view is still reachable from the filter bar.
  useEffect(() => { setReimb(spendView === "true" ? "true" : "all"); }, [spendView]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return expenses.filter((e) => {
      if (scope === "month" && monthKey(e.expense_date) !== monthSel) return false;
      if (reimb === "true" && e.reimbursable) return false;
      if (reimb === "reimbursable" && !e.reimbursable) return false;
      if (rootFilter !== null &&
          (maps.rootOf(e.category_id)?.id ?? 0) !== rootFilter) return false;
      if (intent !== "all" && maps.intentOf(e) !== intent) return false;
      if (needle) {
        const hay = `${e.name} ${e.merchant ?? ""} ${e.notes ?? ""} ${
          maps.label(e.category_id)}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  }, [expenses, maps, monthSel, rootFilter, intent, q, scope, reimb]);

  const groups = useMemo(() => {
    const map = new Map<string, Expense[]>();
    for (const e of filtered) {
      const list = map.get(e.expense_date) ?? [];
      list.push(e);
      map.set(e.expense_date, list);
    }
    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [filtered]);

  // Split the visible rows: true spend vs reimbursable (and how much of that
  // is still owed). Excluded categories (transfers/investments) count in neither.
  const sumRows = (rows: Expense[]) => rows.reduce((acc, e) => {
    if (maps.isExcluded(e.category_id)) return acc;
    const amt = num(e.amount);
    if (e.reimbursable) {
      acc.reimb += amt;
      if (!e.reimbursed) acc.pending += amt;
    } else {
      acc.spend += amt;
    }
    return acc;
  }, { spend: 0, reimb: 0, pending: 0 });
  const sums = sumRows(filtered);
  const anyFilter = q !== "" || rootFilter !== null || intent !== "all" || reimb !== "all";

  return (
    <div>
      {/* Filter bar */}
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search name, merchant, notes…"
          className="w-56 rounded-lg ring-1 ring-brand-border bg-white px-2.5 py-1.5 text-sm
                     focus:outline-none focus:ring-2 focus:ring-teal-600/50
                     placeholder:text-brand-mute/60"
        />
        <select
          value={rootFilter === null ? "" : String(rootFilter)}
          onChange={(e) => onRootFilter(e.target.value === "" ? null : Number(e.target.value))}
          className="rounded-lg ring-1 ring-brand-border bg-white px-2 py-1.5 text-sm
                     focus:outline-none focus:ring-2 focus:ring-teal-600/50">
          <option value="">All categories</option>
          {maps.roots.map((r) => (
            <option key={r.id} value={r.id}>{r.icon} {r.name}</option>
          ))}
          <option value="0">Uncategorised</option>
        </select>
        <Segmented<Intent | "all">
          ariaLabel="Intent filter"
          options={[
            { value: "all", label: "All" },
            { value: "need", label: "Needs", activeCls: "bg-sky-700 text-white ring-sky-700" },
            { value: "want", label: "Wants", activeCls: "bg-amber-600 text-white ring-amber-600" },
          ]}
          value={intent} onChange={setIntent}
        />
        <Segmented<"month" | "all">
          ariaLabel="Scope"
          options={[
            { value: "month", label: monthLabel(monthSel, true) },
            { value: "all", label: "All history" },
          ]}
          value={scope} onChange={setScope}
        />
        <Segmented<ReimbFilter>
          ariaLabel="Reimbursable filter"
          options={[
            { value: "all", label: "All", title: "Every outflow" },
            { value: "true", label: "True spend", title: "Hide reimbursable entries" },
            { value: "reimbursable", label: "↩ Reimbursable",
              title: "Only entries someone owes you back",
              activeCls: "bg-violet-700 text-white ring-violet-700" },
          ]}
          value={reimb} onChange={setReimb}
        />
        <span className="ml-auto text-[12px] text-brand-mute tabular-nums">
          {filtered.length} entr{filtered.length === 1 ? "y" : "ies"}
          {reimb === "reimbursable" ? (
            <> · reimbursable <b className="text-brand-text">₹{fmtMoney(sums.reimb, 0)}</b>
              {" "}· pending <b className={sums.pending > 0 ? "text-violet-800" : "text-brand-text"}>
                ₹{fmtMoney(sums.pending, 0)}</b></>
          ) : (
            <> · spend <b className="text-brand-text">₹{fmtMoney(sums.spend, 0)}</b>
              {sums.reimb > 0 && (
                <span title={`₹${fmtMoney(sums.pending, 0)} still pending`}>
                  {" "}· + ₹{fmtMoney(sums.reimb, 0)} ↩ reimbursable
                </span>
              )}</>
          )}
        </span>
      </div>

      {groups.length === 0 ? (
        <EmptyState
          text={anyFilter
            ? reimb === "reimbursable" && !q && rootFilter === null && intent === "all"
              ? `No reimbursable entries in ${scope === "month" ? monthLabel(monthSel) : "your history"}.`
              : "Nothing matches these filters."
            : `No expenses in ${monthLabel(monthSel)} yet — add one above.`}
          action={anyFilter ? (
            <GhostBtn onClick={() => {
              setQ(""); onRootFilter(null); setIntent("all"); setReimb("all");
            }}>
              Clear filters
            </GhostBtn>
          ) : undefined}
        />
      ) : (
        <div className="space-y-3">
          {groups.map(([iso, rows]) => {
            const day = sumRows(rows);
            return (
              <section key={iso}
                       className="rounded-2xl bg-brand-panel ring-1 ring-brand-border
                                  shadow-card overflow-hidden">
                <header className="flex items-center justify-between px-3.5 py-2
                                   bg-brand-soft border-b border-brand-border/60">
                  <span className="text-[11px] font-bold uppercase tracking-wider
                                   text-brand-mute">
                    {dateHeading(iso)}
                  </span>
                  <span className="text-[12px] font-semibold tabular-nums">
                    {reimb === "reimbursable" ? (
                      <span className="text-violet-800">↩ ₹{fmtMoney(day.reimb, 0)}</span>
                    ) : (
                      <>
                        ₹{fmtMoney(day.spend, 0)}
                        {day.reimb > 0 && (
                          <span className="ml-1.5 font-medium text-brand-mute"
                                title="Reimbursable — not counted in the day total">
                            + ₹{fmtMoney(day.reimb, 0)} ↩
                          </span>
                        )}
                      </>
                    )}
                  </span>
                </header>
                <ul className="divide-y divide-brand-border/40">
                  {rows.map((e) => {
                    const excluded = maps.isExcluded(e.category_id);
                    return (
                      <li key={e.id}
                          className="group flex items-center gap-2.5 px-3.5 py-2 hover:bg-brand-soft/60">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-[13px] font-medium truncate">{e.name}</span>
                            <IntentDot intent={maps.intentOf(e)} />
                            {e.reimbursable && (
                              <button type="button"
                                      onClick={() => onToggleReimbursed(e)}
                                      title={e.reimbursed
                                        ? "Reimbursed — click to mark as pending again"
                                        : "Reimbursement pending — click once the money is back"}
                                      className={`inline-flex px-1.5 py-0.5 rounded text-[9px]
                                                  font-bold uppercase tracking-wide ring-1
                                                  transition-colors ${e.reimbursed
                                          ? "bg-emerald-50 text-emerald-800 ring-emerald-200 hover:bg-emerald-100"
                                          : "bg-violet-50 text-violet-800 ring-violet-200 hover:bg-violet-100"}`}>
                                {e.reimbursed ? "✓ Reimbursed" : "↩ Pending"}
                              </button>
                            )}
                            {e.recurring_id !== null && (
                              <span title="From a recurring template" aria-hidden
                                    className="text-[10px]">🔁</span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 mt-0.5 min-w-0">
                            <CategoryChip categoryId={e.category_id} maps={maps} />
                            {e.payment_method && (
                              <span className="text-[10px] text-brand-mute">{e.payment_method}</span>
                            )}
                            {(e.merchant || e.notes) && (
                              <span className="text-[10px] text-brand-mute truncate"
                                    title={[e.merchant, e.notes].filter(Boolean).join(" — ")}>
                                {[e.merchant, e.notes].filter(Boolean).join(" — ")}
                              </span>
                            )}
                          </div>
                        </div>
                        <span className={`text-[13px] font-semibold tabular-nums whitespace-nowrap ${
                          excluded ? "text-brand-mute line-through decoration-brand-mute/40"
                            : e.reimbursable ? "text-violet-800" : ""}`}
                              title={excluded ? "Excluded from spending totals"
                                : e.reimbursable ? "Reimbursable — kept out of true spending" : undefined}>
                          ₹{fmtMoney(e.amount, num(e.amount) % 1 ? 2 : 0)}
                        </span>
                        <span className="flex items-center opacity-0 group-hover:opacity-100
                                         transition-opacity">
                          <RowBtn title="Edit" onClick={() => onEdit(e)}>✎</RowBtn>
                          <RowBtn title="Repeat today (duplicate)" onClick={() => onDuplicate(e)}>⧉</RowBtn>
                          <RowBtn danger title="Delete" onClick={() => onDelete(e)}>🗑</RowBtn>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
