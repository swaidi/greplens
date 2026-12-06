"""The activity log: what GrepLens does on this computer, in plain words, kept for 30 days.

Recorded: programs GrepLens starts or stops (the AI engines, an installer, the email app, File Explorer),
every internet connection with its address and purpose (or that it was blocked), and files GrepLens writes
outside its own data folder. Never recorded: document text, notes or keys.

The internet record and the Ethernet block share one checkpoint: every connection made through httpx passes
through guard(), so nothing can leave the computer without being logged, and nothing leaves while the block is on.
"""
from __future__ import annotations

import datetime
import json
import threading
import time
from pathlib import Path

from .config import data_dir, load_settings

KEEP_DAYS = 30
KINDS = ("program", "internet", "file", "engine")
_lock = threading.Lock()
_pruned = 0.0


def _file() -> Path:
    folder = data_dir() / "logs"
    folder.mkdir(parents=True, exist_ok=True)
    return folder / "activity.jsonl"


def log(kind: str, text: str, **detail) -> None:
    entry = {"t": datetime.datetime.now().isoformat(timespec="seconds"), "kind": kind, "text": text}
    if detail:
        entry["detail"] = {k: v for k, v in detail.items() if v not in (None, "")}
    try:
        with _lock, open(_file(), "a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
    except OSError:
        pass
    _maybe_prune()


def _maybe_prune() -> None:
    global _pruned
    if time.time() - _pruned < 3600:
        return
    _pruned = time.time()
    cutoff = (datetime.datetime.now() - datetime.timedelta(days=KEEP_DAYS)).isoformat()
    try:
        with _lock:
            lines = _file().read_text("utf-8").splitlines()
            kept = [line for line in lines if line[7:26] >= cutoff[:19]]  # '{"t": "' is 7 characters
            if len(kept) != len(lines):
                _file().write_text("\n".join(kept) + ("\n" if kept else ""), "utf-8")
    except OSError:
        pass


def entries(days: int = KEEP_DAYS, kind: str = "") -> list[dict]:
    cutoff = (datetime.datetime.now() - datetime.timedelta(days=days)).isoformat(timespec="seconds")
    out = []
    try:
        for line in _file().read_text("utf-8").splitlines():
            try:
                e = json.loads(line)
            except ValueError:
                continue
            if e.get("t", "") >= cutoff and (not kind or e.get("kind") == kind):
                out.append(e)
    except OSError:
        pass
    return out[::-1]


def as_text(items: list[dict]) -> str:
    rows = ["GrepLens activity log", "Time\tType\tWhat happened\tDetails"]
    for e in reversed(items):
        detail = "; ".join(f"{k}={v}" for k, v in (e.get("detail") or {}).items())
        rows.append(f"{e['t']}\t{e['kind']}\t{e['text']}\t{detail}")
    return "\n".join(rows) + "\n"


# ------------------------------------------------------------------ the internet checkpoint
LOCAL = {"127.0.0.1", "localhost", "::1", "testserver"}


def purpose(host: str, path: str) -> str:
    h = host.lower()
    if path.endswith("/models.json"):
        return "Model list"
    if "swaidi/greplens" in path or h.endswith("release-assets.githubusercontent.com") or h == "objects.githubusercontent.com":
        return "Update"
    if h in ("skills.sh", "raw.githubusercontent.com") or (h == "api.github.com" and "/skills" in path):
        return "Skill search"
    if h.endswith("huggingface.co") or h.endswith("hf.co"):
        return "Model download"
    if h in ("api.anthropic.com", "api.openai.com", "openrouter.ai", "generativelanguage.googleapis.com"):
        return "Online AI"
    if h.endswith("github.com"):
        return "GitHub"
    return "Internet"


class Blocked(Exception):
    pass


def blocked() -> bool:
    if not load_settings().get("block_on_ethernet"):
        return False
    from .network import ethernet_connected
    return ethernet_connected()


def guard(method: str, host: str, path: str) -> None:
    """Called before every connection: log it, or refuse it while the Ethernet block is on."""
    if host in LOCAL:
        return
    why = purpose(host, path)
    if blocked():
        log("internet", f"Blocked: {why} ({host}). Ethernet is connected and the block is on.", host=host)
        raise Blocked("GrepLens is not connecting to the internet while Ethernet is connected "
                      "(Settings > Privacy & network).")
    log("internet", f"{why}: {method} {host}", host=host, path=path[:120])


def install() -> None:
    """Route every httpx connection (redirects included) through guard(), at the transport level."""
    import httpx
    if getattr(httpx.HTTPTransport.handle_request, "_greplens", False):
        return
    sync_handle, async_handle = httpx.HTTPTransport.handle_request, httpx.AsyncHTTPTransport.handle_async_request

    def handle(self, request):
        try:
            guard(request.method, request.url.host, request.url.path)
        except Blocked as exc:
            raise httpx.ConnectError(str(exc), request=request) from None
        return sync_handle(self, request)

    async def ahandle(self, request):
        try:
            guard(request.method, request.url.host, request.url.path)
        except Blocked as exc:
            raise httpx.ConnectError(str(exc), request=request) from None
        return await async_handle(self, request)

    handle._greplens = True  # type: ignore[attr-defined]
    httpx.HTTPTransport.handle_request, httpx.AsyncHTTPTransport.handle_async_request = handle, ahandle
