"""Finished and failed tasks, for the notifications (in GrepLens and from Windows or Linux).

Each event has a number; the window and the app shell ask for the events after the last number they saw.
"""
from __future__ import annotations

import threading
import time
from collections import deque

_events: deque = deque(maxlen=100)
_seq = 0
_lock = threading.Lock()


def push(title: str, body: str = "", *, ok: bool = True, workspace_id: str | None = None, document_id: str | None = None,
         panel: str = "") -> None:
    global _seq
    with _lock:
        _seq += 1
        _events.append({"seq": _seq, "time": time.time(), "title": title, "body": body, "ok": ok,
                        "workspace_id": workspace_id, "document_id": document_id, "panel": panel})


def after(seq: int) -> dict:
    from .config import load_settings
    s = load_settings()
    with _lock:
        items = [e for e in _events if e["seq"] > seq]
        last = _seq
    return {"seq": last, "events": items, "system": s.get("notify_system", True), "sound": s.get("notify_sound", False),
            "enabled": s.get("notify", True)}


def for_document(document_id: str, title: str, body: str = "", ok: bool = True, panel: str = "") -> None:
    from . import db
    doc = db.get("documents", document_id) or {}
    push(title, f"{doc.get('filename', '')}{': ' + body if body else ''}", ok=ok, workspace_id=doc.get("workspace_id"),
         document_id=document_id, panel=panel)
