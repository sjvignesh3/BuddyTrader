"""
Intraday tools routes — /api/journal/intraday (migration 033).

The Intraday tools (/intraday) compute everything in the browser and keep
their data there, so they work signed out and with this API down. Two
things are offered here, both optional:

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
