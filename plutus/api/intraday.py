"""
Intraday tools routes — /api/journal/intraday (migration 033).

The Intraday tools (/intraday) compute everything in the browser and keep
their data there, so they work signed out and with this API down. Three
things are offered here, all optional:

  GET/PUT /api/journal/intraday
      Mirror of the browser's document (settings, typed values, the day's
      notes and the intraday journal) for the signed-in owner, so it
      follows them across devices and lands in the personal backup.
      Same contract as the Learn mirror (plutus/api/learn.py): one row,
      whitelisted top-level keys, a size cap, last write wins by the
      document's own ``updatedAt`` stamp, 409 with the stored copy when
      the incoming one is older.

  POST /api/journal/intraday/history   {"symbols": ["TCS", "M&M", ...]}
      Daily candles for a few NSE stocks, read from Yahoo on request. No
      scheduler, nothing stored: the browser keeps what comes back. One
      stock failing never fails the call; each failure is reported by name
      so the page can ask the user to type that stock's values instead.
      POST, so the shared-credential gate makes it owner-only.

  GET /api/journal/intraday/bhavcopy?date=YYYY-MM-DD
      NSE's "Full Bhavcopy and Security Deliverable data" file for one day
      (sec_bhavdata_full_DDMMYYYY.csv), read from NSE's public archive on
      request and handed back as text. A browser cannot read that archive
      itself (NSE sends no cross-origin header), so this route is the
      button's only way; the page always keeps the upload button and a
      direct link beside it. Nothing is stored. The date is the only input
      and the host is fixed, so the route cannot be pointed anywhere else.
      404 when NSE has no file for the day (weekend, holiday, not out yet).

Prices are returned as Yahoo gives them with ``auto_adjust=False``: split
adjusted, not dividend adjusted, which is what a chart shows. The browser
checks them against NSE's own bhavcopy on every day it holds both.
"""
from __future__ import annotations

import json
import logging
import math
import re
from typing import Any, Callable, Dict, List, Optional, Tuple

logger = logging.getLogger(__name__)

TABLE = "intraday_doc"
DOC_VERSION = 1
MAX_DOC_BYTES = 3_000_000

DICT_KEYS = ("settings", "manual", "day", "sessionFor")
LIST_KEYS = ("journal", "cash")

MAX_SYMBOLS = 10
HISTORY_PERIOD = "6mo"
_SYMBOL_RE = re.compile(r"^[A-Z0-9][A-Z0-9&\-]{0,19}$")

Bar = List[Any]  # [date, open, high, low, close, volume]

# NSE's archive of daily reports. The same file the "All Reports" page links to.
NSE_BHAV_URL = "https://nsearchives.nseindia.com/products/content/{name}"
NSE_REPORTS_PAGE = "https://www.nseindia.com/all-reports"
# NSE drops requests that do not look like a browser.
NSE_HEADERS = {
    "User-Agent": ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                   "(KHTML, like Gecko) Chrome/126.0 Safari/537.36"),
    "Accept": "text/csv,text/plain,*/*",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": NSE_REPORTS_PAGE,
}
NSE_TIMEOUT_S = 25
MAX_BHAV_BYTES = 5_000_000
_DATE_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})$")


def _rows(res: Any) -> List[Dict[str, Any]]:
    return list(getattr(res, "data", None) or [])


def clean_doc(doc: Any) -> Dict[str, Any]:
    """Validate and whitelist an intraday document. Raises ValueError."""
    if not isinstance(doc, dict):
        raise ValueError("doc must be an object")
    if doc.get("v") != DOC_VERSION:
        raise ValueError(f"doc.v must be {DOC_VERSION}")
    stamp = doc.get("updatedAt")
    if not isinstance(stamp, str) or not stamp.strip() or len(stamp) > 40:
        raise ValueError("doc.updatedAt must be an ISO timestamp")
    out: Dict[str, Any] = {"v": DOC_VERSION, "updatedAt": stamp.strip()}
    out["mode"] = "real" if doc.get("mode") == "real" else "paper"
    fno = doc.get("fno")
    if fno is not None and not isinstance(fno, dict):
        raise ValueError("doc.fno must be an object or null")
    out["fno"] = fno
    for key in DICT_KEYS:
        value = doc.get(key, {})
        if not isinstance(value, dict):
            raise ValueError(f"doc.{key} must be an object")
        out[key] = value
    for key in LIST_KEYS:
        value = doc.get(key, [])
        if not isinstance(value, list):
            raise ValueError(f"doc.{key} must be a list")
        out[key] = value
    size = len(json.dumps(out, separators=(",", ":")).encode("utf-8"))
    if size > MAX_DOC_BYTES:
        raise ValueError(f"doc is too large ({size} bytes; limit {MAX_DOC_BYTES})")
    return out


def clean_symbols(raw: Any) -> List[str]:
    """NSE symbols as the bhavcopy writes them, de-duplicated. Raises ValueError."""
    if not isinstance(raw, list) or not raw:
        raise ValueError("symbols must be a non-empty list")
    if len(raw) > MAX_SYMBOLS:
        raise ValueError(f"at most {MAX_SYMBOLS} symbols per request")
    out: List[str] = []
    for item in raw:
        if not isinstance(item, str) or not _SYMBOL_RE.match(item.strip().upper()):
            raise ValueError(f"not an NSE symbol: {item!r}")
        sym = item.strip().upper()
        if sym not in out:
            out.append(sym)
    return out


def bhav_name(date_iso: Any) -> str:
    """'2027-01-01' -> 'sec_bhavdata_full_01012027.csv'. ValueError on anything but a real past or present date."""
    import datetime as dt

    m = _DATE_RE.match(date_iso) if isinstance(date_iso, str) else None
    if not m:
        raise ValueError("date must be YYYY-MM-DD")
    try:
        day = dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    except ValueError:
        raise ValueError("date is not a real day")
    # A day ahead is allowed for servers running behind India's clock.
    if day > dt.date.today() + dt.timedelta(days=1):
        raise ValueError("date is in the future")
    if day.year < 2010:
        raise ValueError("date is too old")
    return f"sec_bhavdata_full_{day:%d%m%Y}.csv"


def fetch_bhavcopy(date_iso: str, session: Any = None) -> Tuple[Optional[str], Optional[str], int]:
    """NSE's full bhavcopy for one day as text.

    Returns (text, error, status): status is 200 with the text, 404 when NSE
    has no file for the day, 502 for anything else. Never raises for a
    network failure; a bad date raises ValueError (from ``bhav_name``).
    """
    name = bhav_name(date_iso)
    url = NSE_BHAV_URL.format(name=name)
    try:
        if session is None:
            import requests  # lazy, tests inject a fake
            session = requests
        res = session.get(url, headers=NSE_HEADERS, timeout=NSE_TIMEOUT_S)
    except Exception as exc:  # noqa: BLE001 - the page falls back to the upload button
        logger.warning("bhavcopy fetch failed for %s: %s", date_iso, exc)
        return None, f"NSE could not be reached ({type(exc).__name__})", 502
    if res.status_code == 404:
        return None, "NSE has no file for that day", 404
    if res.status_code != 200:
        return None, f"NSE answered {res.status_code}", 502
    body = res.content or b""
    if len(body) > MAX_BHAV_BYTES:
        return None, "NSE's answer is too large to be the bhavcopy", 502
    text = body.decode("utf-8-sig", errors="replace")
    head = text[:400].upper()
    if "SYMBOL" not in head or "SERIES" not in head or "CLOSE_PRICE" not in head:
        return None, "NSE answered, but not with the bhavcopy file", 502
    return text, None, 200


def frame_to_bars(df: Any) -> List[Bar]:
    """A yfinance daily frame -> [[date, o, h, l, c, volume], ...], oldest first.

    Rows with a missing, non-positive or inconsistent price are dropped, so
    a half-written candle never reaches the browser.
    """
    bars: List[Bar] = []
    for stamp, row in df.iterrows():
        try:
            o, h, l, c = (float(row[k]) for k in ("Open", "High", "Low", "Close"))
        except (KeyError, TypeError, ValueError):
            continue
        if not all(math.isfinite(x) and x > 0 for x in (o, h, l, c)):
            continue
        if h < l or h < max(o, c) - 1e-6 or l > min(o, c) + 1e-6:
            continue
        try:
            vol = float(row["Volume"])
            vol = int(vol) if math.isfinite(vol) and vol >= 0 else 0
        except (KeyError, TypeError, ValueError):
            vol = 0
        day = stamp.date().isoformat() if hasattr(stamp, "date") else str(stamp)[:10]
        bars.append([day, round(o, 2), round(h, 2), round(l, 2), round(c, 2), vol])
    bars.sort(key=lambda b: b[0])
    return bars


def fetch_bars(symbol: str) -> Tuple[Optional[List[Bar]], Optional[str]]:
    """Daily candles for one NSE symbol from Yahoo. Never raises."""
    from plutus.adapters import yf_client

    try:
        res = yf_client.fetch_history(f"{symbol}.NS", period=HISTORY_PERIOD, interval="1d")
        if not res.ok:
            return None, str(res.error or "Yahoo returned nothing")
        bars = frame_to_bars(res.value)
    except Exception as exc:  # noqa: BLE001 - one stock must never fail the call
        logger.warning("intraday history failed for %s: %s", symbol, exc)
        return None, str(exc)
    if len(bars) < 2:
        return None, "Yahoo returned too few candles"
    return bars, None


def register_intraday_routes(app: Any, cli: Any,
                             fetcher: Optional[Callable[[str], Tuple[Optional[List[Bar]], Optional[str]]]] = None,
                             ) -> None:
    """Mount /api/journal/intraday on the given FastAPI app.

    Args:
        app: FastAPI instance.
        cli: zero-arg callable returning the (injectable) supabase client.
        fetcher: symbol -> (bars, error); defaults to Yahoo (``fetch_bars``).
    """
    import functools

    from fastapi import Body, HTTPException
    from fastapi.responses import JSONResponse

    from plutus.adapters import supabase_client as sb

    def client() -> Any:
        return cli() or sb.get_client()

    def guard(fn):
        @functools.wraps(fn)
        def inner(*args, **kwargs):
            try:
                return fn(*args, **kwargs)
            except HTTPException:
                raise
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc))
            except Exception as exc:  # noqa: BLE001
                logger.exception("intraday route failed: %s", fn.__name__)
                raise HTTPException(status_code=502, detail=str(exc))
        return inner

    def stored() -> Optional[Dict[str, Any]]:
        rows = _rows(client().table(TABLE).select("*").eq("id", 1).limit(1).execute())
        return rows[0] if rows else None

    def wire(row: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        doc = (row or {}).get("doc")
        if isinstance(doc, str):  # a driver that hands JSONB back as text
            doc = json.loads(doc)
        has_doc = isinstance(doc, dict) and doc.get("v") == DOC_VERSION
        return {"doc": doc if has_doc else None,
                "doc_updated_at": (row or {}).get("doc_updated_at") or None}

    @app.get("/api/journal/intraday")
    @guard
    def get_intraday() -> dict:
        return wire(stored())

    @app.put("/api/journal/intraday")
    @guard
    def put_intraday(payload: dict = Body(...)):
        doc = clean_doc((payload or {}).get("doc"))
        force = (payload or {}).get("force") is True
        current = stored()
        have = (current or {}).get("doc_updated_at") or ""
        if current and not force and have > doc["updatedAt"]:
            return JSONResponse(status_code=409, content={
                "error": "the server has a newer copy", **wire(current)})
        row = {"doc": doc, "doc_updated_at": doc["updatedAt"]}
        if current:
            client().table(TABLE).update(row).eq("id", 1).execute()
        else:
            client().table(TABLE).insert({"id": 1, **row}).execute()
        return {"saved": True, "doc_updated_at": doc["updatedAt"]}

    @app.post("/api/journal/intraday/history")
    @guard
    def post_history(payload: dict = Body(...)) -> dict:
        symbols = clean_symbols((payload or {}).get("symbols"))
        fetch = fetcher or fetch_bars
        bars: Dict[str, List[Bar]] = {}
        errors: Dict[str, str] = {}
        for sym in symbols:
            try:
                got, err = fetch(sym)
            except Exception as exc:  # noqa: BLE001 - an injected fetcher may raise
                got, err = None, str(exc)
            if got:
                bars[sym] = got
            else:
                errors[sym] = err or "no data"
        return {"bars": bars, "errors": errors, "source": "yahoo", "period": HISTORY_PERIOD}

    @app.get("/api/journal/intraday/bhavcopy")
    @guard
    def get_bhavcopy(date: str = "") -> dict:
        name = bhav_name(date)
        text, err, status = fetch_bhavcopy(date)
        if text is None:
            raise HTTPException(status_code=status, detail=err or "no file")
        return {"date": date, "name": name, "source": "nse", "text": text}
