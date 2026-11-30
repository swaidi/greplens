"""Optional pen log: one line per pen stroke, to trace a line that lands away from the pen tip.

- Off by default; turned on in Settings > Pen test ("Record a pen log").
- Holds only numbers (positions, sizes, zoom, scroll): no document text, file names or notes.
- Kept on this computer in logs/pen.log, capped at about 1 MB (the older half moves to pen.log.1).
- Included in the "Report a problem" diagnostics file only when the user creates one.
"""
from __future__ import annotations

import json
import threading
from datetime import datetime

from .config import data_dir, load_settings

MAX_BYTES = 1_000_000
MAX_ENTRIES = 50            # per request
_ALLOWED = {"kind", "reported", "tool", "page", "zoom", "samples", "coalesced", "ms", "dpr", "win", "vv",
            "rect", "rect_end", "first", "last", "moved", "pressure"}
_lock = threading.Lock()


def enabled() -> bool:
    return bool(load_settings().get("pen_log"))


def _clean(entry: dict) -> dict:
    """Keep the known numeric fields only, so nothing else can end up in the log."""
    out = {}
    for key, value in entry.items():
        if key not in _ALLOWED:
            continue
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            out[key] = round(value, 2)
        elif isinstance(value, list) and len(value) <= 4 and all(isinstance(v, (int, float)) for v in value):
            out[key] = [round(v, 2) for v in value]
        elif isinstance(value, str) and len(value) <= 16 and value.replace("-", "").isalnum():
            out[key] = value
    return out


def write(entries: list[dict]) -> int:
    """Append the entries when the log is on; returns how many were written."""
    if not enabled() or not isinstance(entries, list):
        return 0
    lines = []
    for entry in entries[:MAX_ENTRIES]:
        if isinstance(entry, dict):
            lines.append(json.dumps({"at": datetime.now().isoformat(timespec="seconds"), **_clean(entry)}))
    if not lines:
        return 0
    path = data_dir() / "logs" / "pen.log"
    with _lock:
        if path.exists() and path.stat().st_size > MAX_BYTES:
            path.replace(path.with_name("pen.log.1"))
        with path.open("a", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")
    return len(lines)
