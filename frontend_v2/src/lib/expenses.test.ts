import { describe, expect, it } from "vitest";
import { buildCategoryMaps, buildMonthlyStats, countsAsSpend } from "./expenses";
import type { Category, Expense } from "./expensesApi";

const exp = (over: Partial<Expense>): Expense => ({
  id: 1, expense_date: "2026-12-05", name: "x", amount: "100", category_id: null,
  intent: null, payment_method: null, merchant: null, notes: null, tags: null,
  recurring_id: null, reimbursable: false, reimbursed: false, ...over,
});

const transfers: Category = {
  id: 9, name: "Transfers", parent_id: null, icon: null, default_intent: null,
  exclude_from_spending: true, sort_order: 1, archived: false,
};

describe("buildMonthlyStats — reimbursable rows", () => {
  const maps = buildCategoryMaps([transfers]);
  const rows = [
    exp({ id: 1, amount: "100" }),
    exp({ id: 2, amount: "450", reimbursable: true }),                    // owed
    exp({ id: 3, amount: "200", reimbursable: true, reimbursed: true }),  // paid back
    exp({ id: 4, amount: "5000", category_id: 9 }),                       // transfer
  ];

  it("keeps reimbursable rows out of true spend but still tracks them", () => {
    const s = buildMonthlyStats(rows, maps, { excludeReimbursable: true }).get("2026-12")!;
    expect(s.total).toBe(100);
    expect(s.txCount).toBe(1);
    expect(s.byDay.get("2026-12-05")).toBe(100);
    expect(s.reimbursableTotal).toBe(650);
    expect(s.reimbursablePending).toBe(450);
    expect(s.excludedTotal).toBe(5000);
  });

  it("counts them as outflow when asked, with the same tracking figures", () => {
    const s = buildMonthlyStats(rows, maps).get("2026-12")!;
    expect(s.total).toBe(750);
    expect(s.txCount).toBe(3);
    expect(s.reimbursableTotal).toBe(650);
    expect(s.reimbursablePending).toBe(450);
  });

  it("countsAsSpend follows the view and never counts excluded categories", () => {
    const owed = rows[1]!;
    expect(countsAsSpend(owed, maps, "true")).toBe(false);
    expect(countsAsSpend(owed, maps, "all")).toBe(true);
    expect(countsAsSpend(rows[3]!, maps, "all")).toBe(false);
    expect(countsAsSpend(rows[0]!, maps, "true")).toBe(true);
  });
});
