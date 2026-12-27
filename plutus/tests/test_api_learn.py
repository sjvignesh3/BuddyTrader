"""Learn portal API — /api/journal/learn (migration 032)."""
from __future__ import annotations

import pytest

from plutus.api.learn import MAX_DOC_BYTES, clean_doc
from plutus.tests.test_api_ipo import FakeDB

URL = "/api/journal/learn"


def _doc(stamp: str = "2026-12-27T10:00:00.000Z", **over):
    doc = {"v": 1, "updatedAt": stamp, "lessons": {"1.1": stamp}, "quiz": {}, "checkpoints": {},
           "explain": {}, "scenarios": {}, "replays": {}, "paper": [],
           "settings": {"capital": 30000, "riskPct": 0.5}}
    doc.update(over)
    return doc


class TestClean:
    def test_whitelists_top_level_keys(self):
        out = clean_doc({**_doc(), "junk": 1, "token": "x"})
        assert set(out) == {"v", "updatedAt", "lessons", "quiz", "checkpoints", "explain",
                            "scenarios", "replays", "paper", "settings"}
        assert out["lessons"] == {"1.1": "2026-12-27T10:00:00.000Z"}

    def test_missing_sections_default_to_empty(self):
        out = clean_doc({"v": 1, "updatedAt": "2026-12-27T10:00:00.000Z"})
        assert out["paper"] == [] and out["quiz"] == {} and out["settings"] == {}

    @pytest.mark.parametrize("doc, needle", [
        (None, "doc must be an object"),
        ([], "doc must be an object"),
        ({"v": 2, "updatedAt": "x"}, "doc.v must be 1"),
        ({"v": 1}, "updatedAt"),
        ({"v": 1, "updatedAt": "  "}, "updatedAt"),
        ({"v": 1, "updatedAt": "x" * 41}, "updatedAt"),
        (_doc(lessons=[]), "doc.lessons must be an object"),
        (_doc(paper={}), "doc.paper must be a list"),
    ])
    def test_bad_documents(self, doc, needle):
        with pytest.raises(ValueError, match=needle):
            clean_doc(doc)

    def test_size_cap(self):
        with pytest.raises(ValueError, match="too large"):
            clean_doc(_doc(explain={"1.1-e1": {"text": "x" * (MAX_DOC_BYTES + 1)}}))


@pytest.fixture
def db():
    return FakeDB()


@pytest.fixture
def client(db):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient
    from plutus.api import create_app
    return TestClient(create_app(supabase_client=db))


class TestRoutes:
    def test_empty_until_first_save(self, client):
        r = client.get(URL)
        assert r.status_code == 200 and r.json() == {"doc": None, "doc_updated_at": None}

    def test_save_then_read_back(self, client, db):
        r = client.put(URL, json={"doc": {**_doc(), "junk": 1}})
        assert r.status_code == 200, r.text
        assert r.json() == {"saved": True, "doc_updated_at": "2026-12-27T10:00:00.000Z"}
        got = client.get(URL).json()
        assert got["doc"]["lessons"] == {"1.1": "2026-12-27T10:00:00.000Z"}
        assert "junk" not in got["doc"]
        assert got["doc_updated_at"] == "2026-12-27T10:00:00.000Z"
        assert len(db.tables["learn_progress"]) == 1 and db.tables["learn_progress"][0]["id"] == 1

    def test_newer_save_updates_the_single_row(self, client, db):
        client.put(URL, json={"doc": _doc()})
        r = client.put(URL, json={"doc": _doc("2026-12-28T08:00:00.000Z", paper=[{"id": "p1"}])})
        assert r.status_code == 200
        assert len(db.tables["learn_progress"]) == 1
        assert client.get(URL).json()["doc"]["paper"] == [{"id": "p1"}]

    def test_stale_save_is_refused_with_the_stored_copy(self, client):
        client.put(URL, json={"doc": _doc("2026-12-28T08:00:00.000Z")})
        r = client.put(URL, json={"doc": _doc("2026-12-27T10:00:00.000Z")})
        assert r.status_code == 409
        body = r.json()
        assert body["doc"]["updatedAt"] == "2026-12-28T08:00:00.000Z"
        assert "newer copy" in body["error"]
        # Unchanged on the server.
        assert client.get(URL).json()["doc_updated_at"] == "2026-12-28T08:00:00.000Z"

    def test_force_overrides_a_newer_copy(self, client):
        client.put(URL, json={"doc": _doc("2026-12-28T08:00:00.000Z")})
        r = client.put(URL, json={"doc": _doc("2026-12-27T10:00:00.000Z"), "force": True})
        assert r.status_code == 200
        assert client.get(URL).json()["doc_updated_at"] == "2026-12-27T10:00:00.000Z"

    def test_same_stamp_is_accepted(self, client):
        client.put(URL, json={"doc": _doc()})
        assert client.put(URL, json={"doc": _doc()}).status_code == 200

    @pytest.mark.parametrize("payload", [{}, {"doc": None}, {"doc": {"v": 3, "updatedAt": "x"}},
                                         {"doc": _doc(quiz=[])}])
    def test_bad_payload_is_a_400(self, client, payload):
        r = client.put(URL, json=payload)
        assert r.status_code == 400, r.text


class TestWiring:
    def test_table_is_in_the_personal_backup(self):
        from plutus.backup import personal
        assert "learn_progress" in {t.name for t in personal.TABLES}

    def test_path_is_behind_the_credential_gate(self):
        from plutus.api import auth
        assert any(URL.startswith(p) for p in auth.PROTECTED_PREFIXES)
