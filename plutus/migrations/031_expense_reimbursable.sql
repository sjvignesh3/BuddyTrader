-- =============================================================
-- 031_expense_reimbursable.sql -- reimbursable / returnable expenses
-- =============================================================
-- Some outflows are not really spending: office expenses the company pays
-- back, money fronted for friends, refundable deposits. Logging them keeps
-- the journal complete (and the reimbursement trackable), but they must not
-- inflate "true" spending in the Overview.
--
--   reimbursable  set while entering the expense: "someone owes me this back"
--   reimbursed    flipped later from the Transactions row once the money
--                 actually came back (pending = reimbursable AND NOT reimbursed)
--
-- The flags are per-expense (not per-category) because the same category —
-- Travel, Food — carries both personal and reimbursable rows. The frontend
-- derives everything (true-spend totals, pending amount) from the raw rows;
-- the API only stores the two booleans. Both default FALSE so existing rows
-- and old clients are unaffected. Idempotent.
-- =============================================================

ALTER TABLE expenses ADD COLUMN IF NOT EXISTS reimbursable BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS reimbursed   BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN expenses.reimbursable IS 'Someone owes this back (office claim, friend, deposit) — kept out of true-spend totals';
COMMENT ON COLUMN expenses.reimbursed   IS 'The reimbursement has actually been received (only meaningful when reimbursable)';

CREATE INDEX IF NOT EXISTS expenses_reimbursable_pending_idx
    ON expenses (expense_date DESC)
    WHERE reimbursable AND NOT reimbursed;
