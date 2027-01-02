-- =============================================================
-- 033_intraday.sql -- Intraday tools: the owner's document
-- =============================================================
-- The Intraday tools (/intraday) are public and keep their data in the
-- browser's localStorage, so they work with no sign-in and with the API
-- down. When the OWNER is signed in, the same document is mirrored here
-- so it follows them across devices and is included in the personal
-- backup.
--
-- One row (id = 1), one JSONB document: the settings (capital, risk per
-- trade, leverage, limits, charges), an uploaded F&O list if any, weekly
-- / monthly / ADR values typed by hand, the notes of recent sessions
-- (open price, signal candles) and the intraday journal, paper and real
-- trades with every entry and exit. The shape is owned by the frontend
-- (lib/intraday/store.ts, IntradayState v1); the API
-- (plutus/api/intraday.py) whitelists the top-level keys and caps the
-- size. Daily price bars are NOT stored here: they stay in the browser
-- and can always be rebuilt from the NSE files.
--
-- `doc_updated_at` repeats the document's own `updatedAt` stamp so a
-- stale device cannot overwrite a newer copy (last write wins, by that
-- stamp).
-- Written ONLY through the FastAPI journal endpoints (service_role);
-- anon has no access.
-- =============================================================

CREATE TABLE IF NOT EXISTS intraday_doc (
    id              SMALLINT     PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    doc             JSONB        NOT NULL DEFAULT '{}'::jsonb,
    doc_updated_at  VARCHAR(40)  NOT NULL DEFAULT '',
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- updated_at touch trigger (function defined in 001).
DROP TRIGGER IF EXISTS trg_intraday_doc_touch ON intraday_doc;
CREATE TRIGGER trg_intraday_doc_touch
    BEFORE UPDATE ON intraday_doc
    FOR EACH ROW EXECUTE FUNCTION plutus_touch_updated_at();

-- RLS: service_role only (the FastAPI backend). anon: no policy = deny.
ALTER TABLE intraday_doc ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS intraday_doc_service_write ON intraday_doc;
CREATE POLICY intraday_doc_service_write ON intraday_doc
    FOR ALL TO service_role USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE, DELETE ON intraday_doc TO service_role;
