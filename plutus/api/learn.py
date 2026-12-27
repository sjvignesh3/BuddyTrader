"""
Learn portal routes — /api/journal/learn (migration 032).

The Learn portal keeps its progress document in the browser. These two
routes mirror that document for the signed-in owner so it follows them
across devices and lands in the personal backup.

Design contract:
  * One row (id = 1), one JSON document. The frontend owns the shape
    (LearnState v1 in frontend_v2/src/lib/learnProgress.ts); this module
    whitelists the top-level keys, checks their container types and caps
    the size, and stores the rest as-is.
  * The paths sit under /api/journal/*, so the shared-credential gate
    applies: viewers can read, only the owner can write.
  * Last write wins by the document's own ``updatedAt`` stamp (an ISO-8601
    UTC string, so plain string comparison orders it). A PUT carrying an
    older stamp than the stored copy is refused with 409 and the stored
    copy, so a stale device pulls instead of overwriting. ``force`` skips
    that check (used after an explicit import).
  * Nothing here is priced, derived or real money.
"""
from __future__ import annotations

import json
import logging
from typing import Any, Dict, List, Optional

logger = logging.getLogger(__name__)

TABLE = "learn_progress"
DOC_VERSION = 1
MAX_DOC_BYTES = 2_000_000

# Top-level keys of LearnState and the container type each must have.
DICT_KEYS = ("lessons", "quiz", "checkpoints", "explain", "scenarios", "replays", "settings")
LIST_KEYS = ("paper",)


def _rows(res: Any) -> List[Dict[str, Any]]:
    return list(getattr(res, "data", None) or [])


def clean_doc(doc: Any) -> Dict[str, Any]:
    """Validate and whitelist a progress document. Raises ValueError."""
    if not isinstance(doc, dict):
        raise ValueError("doc must be an object")
    if doc.get("v") != DOC_VERSION:
        raise ValueError(f"doc.v must be {DOC_VERSION}")
    stamp = doc.get("updatedAt")
    if not isinstance(stamp, str) or not stamp.strip() or len(stamp) > 40:
        raise ValueError("doc.updatedAt must be an ISO timestamp")
    out: Dict[str, Any] = {"v": DOC_VERSION, "updatedAt": stamp.strip()}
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


def register_learn_routes(app: Any, cli: Any) -> None:
    """Mount /api/journal/learn on the given FastAPI app.

    Args:
        app: FastAPI instance.
        cli: zero-arg callable returning the (injectable) supabase client.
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
                logger.exception("learn route failed: %s", fn.__name__)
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

    @app.get("/api/journal/learn")
    @guard
    def get_learn() -> dict:
        return wire(stored())

    @app.put("/api/journal/learn")
    @guard
    def put_learn(payload: dict = Body(...)):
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
