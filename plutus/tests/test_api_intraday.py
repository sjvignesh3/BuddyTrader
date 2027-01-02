"""Intraday tools API — /api/journal/intraday (migration 033)."""
from __future__ import annotations

import pytest

from plutus.api import intraday
from plutus.api.intraday import MAX_DOC_BYTES, MAX_SYMBOLS, clean_doc, clean_symbols, frame_to_bars
from plutus.tests.test_api_ipo import FakeDB

URL = "/api/journal/intraday"
HISTORY = f"{URL}/history"


def _doc(stamp: str = "2027-01-02T10:00:00.000Z", **over):
    doc = {"v": 1, "updatedAt": stamp, "mode": "paper", "fno": None,
           "settings": {"capital": 30000, "riskRs": 150, "leverage": 5},
           "manual": {"TCS": {"at": stamp, "adr": 42.5}}, "day": {}, "sessionFor": {},
           "journal": [], "cash": []}
    doc.update(over)
    return doc


class TestCleanDoc:
    def test_whitelists_top_level_keys(self):
        out = clean_doc({**_doc(), "junk": 1, "token": "x"})
        assert set(out) == {"v", "updatedAt", "mode", "fno", "settings", "manual", "day",
                            "sessionFor", "journal", "cash"}
        assert out["manual"]["TCS"]["adr"] == 42.5

    def test_missing_sections_default_to_empty(self):
        out = clean_doc({"v": 1, "updatedAt": "2027-01-02T10:00:00.000Z"})
        assert out["journal"] == [] and out["settings"] == {} and out["fno"] is None
        assert out["mode"] == "paper"

    def test_mode_is_one_of_two(self):
        assert clean_doc(_doc(mode="real"))["mode"] == "real"
        assert clean_doc(_doc(mode="anything"))["mode"] == "paper"

    @pytest.mark.parametrize("doc, needle", [
        (None, "doc must be an object"),
        ({"v": 2, "updatedAt": "x"}, "doc.v must be 1"),
        ({"v": 1}, "updatedAt"),
        ({"v": 1, "updatedAt": "x" * 41}, "updatedAt"),
        (_doc(settings=[]), "doc.settings must be an object"),
        (_doc(journal={}), "doc.journal must be a list"),
        (_doc(fno=[]), "doc.fno must be an object or null"),
    ])
    def test_bad_documents(self, doc, needle):
        with pytest.raises(ValueError, match=needle):
            clean_doc(doc)

    def test_size_cap(self):
        with pytest.raises(ValueError, match="too large"):
            clean_doc(_doc(journal=[{"notes": "x" * (MAX_DOC_BYTES + 1)}]))


class TestCleanSymbols:
    def test_nse_names_with_ampersand_and_hyphen(self):
        assert clean_symbols(["m&m", " BAJAJ-AUTO ", "GVT&D", "360ONE", "M&M"]) == [
            "M&M", "BAJAJ-AUTO", "GVT&D", "360ONE"]

    @pytest.mark.parametrize("raw", [None, [], "TCS", ["TCS.NS"], ["TCS;DROP"], [""], [1],
                                     ["A" * 21], ["TCS/../x"]])
    def test_rejects(self, raw):
        with pytest.raises(ValueError):
            clean_symbols(raw)

    def test_cap(self):
        with pytest.raises(ValueError, match="at most"):
            clean_symbols([f"S{i}" for i in range(MAX_SYMBOLS + 1)])


class TestFrameToBars:
    def test_rounds_sorts_and_drops_bad_rows(self):
        pd = pytest.importorskip("pandas")
        idx = pd.to_datetime(["2027-01-01", "2026-12-31", "2026-12-30", "2026-12-29", "2026-12-28"]
                             ).tz_localize("Asia/Kolkata")
        df = pd.DataFrame({
            "Open": [100.004, 99.0, float("nan"), 98.0, 97.0],
            "High": [101.126, 100.0, 99.0, 97.0, 99.0],     # 29th: high below low
            "Low": [99.5, 98.5, 98.0, 98.5, 96.0],
            "Close": [100.5, 99.5, 98.5, 98.0, 0.0],        # 28th: zero close
            "Volume": [1000.0, float("nan"), 5.0, 6.0, 7.0],
        }, index=idx)
        assert frame_to_bars(df) == [
            ["2026-12-31", 99.0, 100.0, 98.5, 99.5, 0],
            ["2027-01-01", 100.0, 101.13, 99.5, 100.5, 1000],
        ]


@pytest.fixture
def db():
    return FakeDB()


@pytest.fixture
def client(db):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient
    from plutus.api import create_app
    return TestClient(create_app(supabase_client=db))


class TestDocRoutes:
    def test_empty_until_first_save(self, client):
        r = client.get(URL)
        assert r.status_code == 200 and r.json() == {"doc": None, "doc_updated_at": None}

    def test_save_then_read_back(self, client, db):
        r = client.put(URL, json={"doc": {**_doc(), "junk": 1}})
        assert r.status_code == 200, r.text
        got = client.get(URL).json()
        assert got["doc"]["settings"]["riskRs"] == 150 and "junk" not in got["doc"]
        assert got["doc_updated_at"] == "2027-01-02T10:00:00.000Z"
        assert len(db.tables["intraday_doc"]) == 1 and db.tables["intraday_doc"][0]["id"] == 1

    def test_stale_save_is_refused_with_the_stored_copy(self, client):
        client.put(URL, json={"doc": _doc("2027-01-03T08:00:00.000Z", journal=[{"id": "t1"}])})
        r = client.put(URL, json={"doc": _doc("2027-01-02T10:00:00.000Z")})
        assert r.status_code == 409
        assert r.json()["doc"]["journal"] == [{"id": "t1"}]
        assert client.get(URL).json()["doc_updated_at"] == "2027-01-03T08:00:00.000Z"

    def test_force_overrides_a_newer_copy(self, client):
        client.put(URL, json={"doc": _doc("2027-01-03T08:00:00.000Z")})
        r = client.put(URL, json={"doc": _doc("2027-01-02T10:00:00.000Z"), "force": True})
        assert r.status_code == 200
        assert client.get(URL).json()["doc_updated_at"] == "2027-01-02T10:00:00.000Z"

    @pytest.mark.parametrize("payload", [{}, {"doc": None}, {"doc": _doc(cash={})}])
    def test_bad_payload_is_a_400(self, client, payload):
        assert client.put(URL, json=payload).status_code == 400


class TestHistoryRoute:
    def test_one_failure_does_not_fail_the_call(self, client, monkeypatch):
        seen = []

        def fake(sym):
            seen.append(sym)
            if sym == "BADONE":
                return None, "empty history for BADONE.NS (6mo/1d)"
            if sym == "BOOM":
                raise RuntimeError("yahoo fell over")
            return [["2026-12-31", 1.0, 2.0, 0.5, 1.5, 10], ["2027-01-01", 1.5, 2.5, 1.0, 2.0, 20]], None

        monkeypatch.setattr(intraday, "fetch_bars", fake)
        r = client.post(HISTORY, json={"symbols": ["TCS", "BADONE", "M&M", "BOOM"]})
        assert r.status_code == 200, r.text
        body = r.json()
        assert seen == ["TCS", "BADONE", "M&M", "BOOM"]
        assert set(body["bars"]) == {"TCS", "M&M"}
        assert body["bars"]["M&M"][-1] == ["2027-01-01", 1.5, 2.5, 1.0, 2.0, 20]
        assert body["errors"] == {"BADONE": "empty history for BADONE.NS (6mo/1d)", "BOOM": "yahoo fell over"}
        assert body["source"] == "yahoo"

    @pytest.mark.parametrize("payload", [{}, {"symbols": []}, {"symbols": ["TCS.NS"]},
                                         {"symbols": [f"S{i}" for i in range(MAX_SYMBOLS + 1)]}])
    def test_bad_request_is_a_400_and_nothing_is_fetched(self, client, monkeypatch, payload):
        monkeypatch.setattr(intraday, "fetch_bars", lambda sym: pytest.fail("must not fetch"))
        assert client.post(HISTORY, json=payload).status_code == 400

    def test_yahoo_symbol_and_a_failed_result(self, monkeypatch):
        from plutus.adapters import yf_client
        from plutus.adapters.result import Result
        asked = []

        def fake_history(symbol, *, period, interval):
            asked.append((symbol, period, interval))
            return Result.failure("throttled", symbol=symbol, attempts=3)

        monkeypatch.setattr(yf_client, "fetch_history", fake_history)
        bars, err = intraday.fetch_bars("BAJAJ-AUTO")
        assert asked == [("BAJAJ-AUTO.NS", "6mo", "1d")]
        assert bars is None and "throttled" in err


BHAV = "/api/journal/intraday/bhavcopy"
BHAV_TEXT = ("SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE\n"
             "TCS, EQ, 01-Jan-2027, 3900.00, 3905.00, 3950.00, 3890.00, 3940.00, 3941.50\n")


class _Res:
    def __init__(self, status_code=200, content=b""):
        self.status_code = status_code
        self.content = content


class _Session:
    def __init__(self, res=None, exc=None):
        self.res, self.exc, self.calls = res, exc, []

    def get(self, url, headers=None, timeout=None):
        self.calls.append((url, headers, timeout))
        if self.exc:
            raise self.exc
        return self.res


class TestBhavcopy:
    def test_file_name_for_a_date(self):
        assert intraday.bhav_name("2027-01-01") == "sec_bhavdata_full_01012027.csv"
        assert intraday.bhav_name("2026-12-31") == "sec_bhavdata_full_31122026.csv"

    @pytest.mark.parametrize("bad", ["", None, "01-01-2027", "2027-1-1", "2027-02-30", "2999-01-01", "1999-01-01",
                                     "2027-01-01/../x", "2027-01-01?x=1", " 2027-01-01", 20270101])
    def test_only_a_real_date_is_accepted(self, bad):
        with pytest.raises(ValueError):
            intraday.bhav_name(bad)

    def test_asks_nse_archive_like_a_browser(self):
        s = _Session(_Res(200, BHAV_TEXT.encode()))
        text, err, status = intraday.fetch_bhavcopy("2027-01-01", session=s)
        assert (text, err, status) == (BHAV_TEXT, None, 200)
        url, headers, timeout = s.calls[0]
        assert url == "https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_01012027.csv"
        assert "Mozilla" in headers["User-Agent"] and timeout == intraday.NSE_TIMEOUT_S

    def test_a_byte_order_mark_is_dropped(self):
        s = _Session(_Res(200, b"\xef\xbb\xbf" + BHAV_TEXT.encode()))
        assert intraday.fetch_bhavcopy("2027-01-01", session=s)[0] == BHAV_TEXT

    @pytest.mark.parametrize("res,exc,status,needle", [
        (_Res(404, b"<html>not found</html>"), None, 404, "no file"),
        (_Res(403, b"denied"), None, 502, "403"),
        (_Res(200, b"<html>Access Denied</html>"), None, 502, "not with the bhavcopy"),
        (_Res(200, b"x" * (intraday.MAX_BHAV_BYTES + 1)), None, 502, "too large"),
        (None, TimeoutError("slow"), 502, "could not be reached"),
    ])
    def test_failures_never_raise_and_say_what_happened(self, res, exc, status, needle):
        text, err, got = intraday.fetch_bhavcopy("2027-01-01", session=_Session(res, exc))
        assert text is None and got == status and needle in err

    def test_route_hands_the_text_back(self, client, monkeypatch):
        monkeypatch.setattr(intraday, "fetch_bhavcopy", lambda d: (BHAV_TEXT, None, 200))
        r = client.get(BHAV, params={"date": "2027-01-01"})
        assert r.status_code == 200, r.text
        assert r.json() == {"date": "2027-01-01", "name": "sec_bhavdata_full_01012027.csv", "source": "nse", "text": BHAV_TEXT}

    def test_route_passes_on_a_missing_day_as_404(self, client, monkeypatch):
        monkeypatch.setattr(intraday, "fetch_bhavcopy", lambda d: (None, "NSE has no file for that day", 404))
        r = client.get(BHAV, params={"date": "2027-01-02"})
        assert r.status_code == 404 and "no file" in r.json()["error"]

    def test_route_reports_an_nse_failure_as_502(self, client, monkeypatch):
        monkeypatch.setattr(intraday, "fetch_bhavcopy", lambda d: (None, "NSE answered 403", 502))
        assert client.get(BHAV, params={"date": "2027-01-01"}).status_code == 502

    @pytest.mark.parametrize("params", [{}, {"date": "yesterday"}, {"date": "2999-01-01"}, {"date": "2027-01-01/../../etc"}])
    def test_bad_date_is_a_400_and_nse_is_not_asked(self, client, monkeypatch, params):
        monkeypatch.setattr(intraday, "fetch_bhavcopy", lambda d: pytest.fail("must not fetch"))
        assert client.get(BHAV, params=params).status_code == 400


class TestWiring:
    def test_table_is_in_the_personal_backup(self):
        from plutus.backup import personal
        assert "intraday_doc" in {t.name for t in personal.TABLES}

    def test_paths_are_behind_the_credential_gate(self):
        from plutus.api import auth
        assert any(HISTORY.startswith(p) for p in auth.PROTECTED_PREFIXES)
        assert any(BHAV.startswith(p) for p in auth.PROTECTED_PREFIXES)
        assert "POST" in auth.WRITE_METHODS    # history is owner-only
