"""Bookmarks: the user's own (page, place on the page, name, color, label) and the PDF's built-in ones."""
from __future__ import annotations

import uuid

from . import db

COLORS = ("#0B6576", "#D92D20", "#B54708", "#1F6B3A", "#6941C6")


def init() -> None:
    with db.connect() as conn:
        conn.execute("""CREATE TABLE IF NOT EXISTS bookmarks (
            id TEXT PRIMARY KEY, document_id TEXT NOT NULL, page INTEGER NOT NULL, y REAL DEFAULT 0,
            title TEXT DEFAULT '', color TEXT DEFAULT '#0B6576', label TEXT DEFAULT '', created REAL, updated REAL)""")
        conn.execute("CREATE INDEX IF NOT EXISTS bookmarks_doc ON bookmarks(document_id)")


def of_document(document_id: str) -> list[dict]:
    return db.query("SELECT * FROM bookmarks WHERE document_id = ? ORDER BY page, y, created", (document_id,))


def pdf_outline(doc: dict) -> list[dict]:
    """The bookmarks built into the PDF file: [{level, title, page}]."""
    if doc.get("kind") != "pdf":
        return []
    import pymupdf

    from .ingest import view_path
    try:
        with pymupdf.open(view_path(doc)) as pdf:
            return [{"level": lvl, "title": title, "page": page} for lvl, title, page in pdf.get_toc() if page >= 1][:500]
    except Exception:  # noqa: BLE001 - a damaged outline is simply not shown
        return []


def add(document_id: str, page: int, y: float = 0, title: str = "", color: str = COLORS[0], label: str = "",
        bookmark_id: str | None = None) -> dict:
    now = db.now()
    row = {"id": bookmark_id or uuid.uuid4().hex, "document_id": document_id, "page": int(page), "y": max(0.0, min(1.0, float(y or 0))),
           "title": (title or f"Page {page}")[:200], "color": color or COLORS[0], "label": (label or "")[:60],
           "created": now, "updated": now}
    db.insert("bookmarks", row)
    return row


def toc_entries(document_id: str, page_offset: int = 0) -> list[list]:
    """The user's bookmarks as PDF outline entries, under a "GrepLens bookmarks" heading."""
    rows = of_document(document_id)
    if not rows:
        return []
    first = rows[0]["page"] + page_offset
    return [[1, "GrepLens bookmarks", first]] + [[2, (f"[{b['label']}] " if b["label"] else "") + b["title"], b["page"] + page_offset]
                                                 for b in rows]
