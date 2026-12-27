-- =============================================================
-- 032_learn.sql -- Learn portal: the owner's course progress document
-- =============================================================
-- The Learn portal (/learn) is public and keeps its progress in the
-- browser's localStorage, so it works with no sign-in. When the OWNER is
-- signed in, the same document is mirrored here so progress follows them
-- across devices and is included in the personal backup.
--
-- One row (id = 1), one JSONB document: lessons read, quiz history,
-- checkpoint attempts, written answers, scenario decisions, replay
-- sessions, the paper journal and the practice settings. The shape is
-- owned by the frontend (lib/learnProgress.ts, LearnState v1); the API
-- (plutus/api/learn.py) whitelists the top-level keys and caps the size.
--
-- `doc_updated_at` repeats the document's own `updatedAt` stamp so a
-- stale device cannot overwrite a newer copy (last write wins, by that
-- stamp). Nothing here is priced or derived, and nothing is real money:
-- the paper journal is practice only.
-- Written ONLY through the FastAPI journal endpoints (service_role);
-- anon has no access.
-- =============================================================

CREATE TABLE IF NOT EXISTS learn_progress (
    id              SMALLINT     PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    doc             JSONB        NOT NULL DEFAULT '{}'::jsonb,
    doc_updated_at  VARCHAR(40)  NOT NULL DEFAULT '',
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- updated_at touch trigger (function defined in 001).
DROP TRIGGER IF EXISTS trg_learn_progress_touch ON learn_progress;
CREATE TRIGGER trg_learn_progress_touch
    BEFORE UPDATE ON learn_progress
    FOR EACH ROW EXECUTE FUNCTION plutus_touch_updated_at();

-- RLS: service_role only (the FastAPI backend). anon: no policy = deny.
ALTER TABLE learn_progress ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS learn_progress_service_write ON learn_progress;
CREATE POLICY learn_progress_service_write ON learn_progress
    FOR ALL TO service_role USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE, DELETE ON learn_progress TO service_role;
