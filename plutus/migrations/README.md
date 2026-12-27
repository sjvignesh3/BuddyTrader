# Plutus SQL Migrations

Ordered, idempotent Supabase / PostgreSQL migration files.

## Rules
1. **Ordering matters.** File name prefix (`001_`, `002_`, ...) IS the order.
   Never rename or renumber a file that has already been applied to any
   environment.
2. **Idempotent DDL only.** Every file uses `CREATE TABLE IF NOT EXISTS`,
   `CREATE INDEX IF NOT EXISTS`, etc., so re-running the whole folder is
   safe on any environment.
3. **Column names MUST match `plutus/registry/fields.py`.** If a column is
   here and not in the registry (or vice versa), Stage 1 is broken.
4. **`NUMERIC(p,s)` for every money/ratio field.** `FLOAT` / `REAL` /
   `DOUBLE PRECISION` are banned.
5. **Every table has a `UNIQUE` natural key** so writes can be
   `INSERT ... ON CONFLICT DO UPDATE`.

## Apply order (dev)

Every file in ascending order — the simplest correct way is:

```bash
for f in $(ls plutus/migrations/*.sql | sort); do
  psql "$PLUTUS_SUPABASE_DB_URL" -f "$f"
done
```

Or one-by-one:

```
001_stocks.sql           -- tables + shared plutus_touch_updated_at()
002_pools.sql
003_daily_snapshots.sql
004_fundamentals.sql
005_strategy_configs.sql
006_scans_and_results.sql
007_trades.sql           -- schema only; writes gated to V2
008_sync_jobs.sql
009_views.sql
010_rls.sql              -- anon read, service write (Stage 7)
011_canary_checks.sql    -- pinned drift fixtures (Stage 8)
012_screener_ratios.sql  -- weekly Screener PE/PB/MCap store
013_journal.sql          -- Trading Journal (settings, opportunities, trades)
014_stock_notes.sql      -- per-stock dated research notes (journal)
015_expenses.sql         -- Expense Tracker (categories, items, recurring, budgets)
016_sizing_plans.sql     -- Position Sizer saved plans + journal stop_price column
017_net_worth.sql        -- Net Worth (assets, liabilities, monthly snapshots,
                         --   income, milestones, freedom settings)
018_app_access.sql       -- view-only access credential (hash of the shared
                         --   read-only password, rotated from the Console)
019_universe.sql         -- stocks.sector_group, universe_syncs, S200 criteria (Universe page)
020_watchlists.sql       -- named custom watchlists (browser extension / web app), seeds S1..S4
021_bank_fundamentals.sql -- fundamentals.gross_npa_pct / net_npa_pct / total_assets / roa (Banks & NBFC score)
022_day_change.sql       -- daily_snapshots.price_change_1d_pct (Journal "Day %" = previous-session move)
023_reset_sequences.sql  -- plutus_reset_sequences() RPC used after restore_personal (service_role only)
024_ipo_journal.sql      -- IPO applications (per account) + sell legs (Journal → IPOs tab)
025_notebook.sql         -- notebook_items: tasks, targets/limits, watch ideas, notes (Notes page)
026_markets.sql          -- pools.market (IN | US) + the US Mega Cap pool and its 17 stocks
027_journal_markets.sql  -- journal tables + sizing_plans get `market`; capital_usd; fractional qty for US rows
028_watchlist_color.sql  -- watchlists.color (extension / web app list colour)
029_fundamentals_pe_medians.sql -- fundamentals PE medians (3y/5y/10y)
030_fundamentals_leverage.sql   -- fundamentals operating_profit_ttm / depreciation_ttm / interest_ttm / borrowings
031_expense_reimbursable.sql    -- expenses.reimbursable / reimbursed (true-spend filter + reimbursement tracking)
032_learn.sql            -- learn_progress: the owner's Learn-portal progress document (one JSONB row)
```

Row-Level Security policies live in `010_rls.sql` and `011_canary_checks.sql`
for the market-data tables. The personal-tool tables (013–018: journal,
expenses, sizing plans, net worth, app access) each carry their own RLS block: RLS
enabled, a `service_role` FOR ALL policy, and NO anon policy — so anon is
denied entirely and only the FastAPI backend (service key) can read or write
them. `plutus/tests/test_personal_migrations.py` gates these conventions.

The service_role key bypasses RLS; the anon key is read-only on every
market-data table except `trades` (denied entirely until V2).
