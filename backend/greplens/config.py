"""Paths and user settings.

All data lives in one organized folder:
  <data>/greplens.db        SQLite database (workspaces, documents, notes, findings, chats)
  <data>/documents/<id>/    original uploads and OCR copies
  <data>/index/             Chroma vector store
  <data>/profiles/          the user's own skills (never published)
  <data>/settings.json      user settings
Models are stored in a separate folder the user chooses in the setup wizard.
"""
from __future__ import annotations

import json
import os
import sys
import threading
from pathlib import Path

APP_NAME = "GrepLens"
API_PORT = int(os.environ.get("GREPLENS_PORT", "8710"))
REPO = "swaidi/greplens"
FAKE_AI = os.environ.get("GREPLENS_FAKE_AI") == "1"  # deterministic stand-in for tests and UI work


def data_dir() -> Path:
    if os.environ.get("GREPLENS_DATA"):
        base = Path(os.environ["GREPLENS_DATA"])
    elif sys.platform == "win32":
        base = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData/Local")) / APP_NAME
    else:
        base = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local/share")) / "greplens"
    for sub in ("documents", "index", "profiles", "packages", "logs"):
        (base / sub).mkdir(parents=True, exist_ok=True)
    return base


def app_dir() -> Path:
    """Folder holding bundled resources (llama-server engine, tessdata, static UI)."""
    if getattr(sys, "frozen", False):
        return Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent))
    return Path(__file__).resolve().parent


def system_env() -> dict:
    """Environment for starting other programs (browser, installer): without the packaged app's own library paths."""
    env = dict(os.environ)
    if getattr(sys, "frozen", False) and sys.platform.startswith("linux"):
        original = env.pop("LD_LIBRARY_PATH_ORIG", None)
        if original is not None:
            env["LD_LIBRARY_PATH"] = original
        else:
            env.pop("LD_LIBRARY_PATH", None)
    return env


def plain_path(path: str) -> str:
    r"""A Windows path without the \\?\ prefix the desktop shell adds. With that prefix Windows takes "/" literally,
    so programs that build file names with "/" (the OCR engine, Tesseract) cannot find their files."""
    if path.startswith("\\\\?\\UNC\\"):
        return "\\\\" + path[8:]
    if path.startswith("\\\\?\\"):
        return path[4:]
    return path


def resources_dir() -> Path:
    """Folder holding the AI engine and OCR language data (set by the desktop shell)."""
    if os.environ.get("GREPLENS_RESOURCES"):
        return Path(plain_path(os.environ["GREPLENS_RESOURCES"]))
    if getattr(sys, "frozen", False):  # the back end folder sits inside the resources: <resources>/backend/greplens-backend
        exe_dir = Path(sys.executable).resolve().parent
        if (exe_dir.parent / "engine").is_dir():
            return exe_dir.parent
    if sys.platform.startswith("linux"):  # older .deb layout: /usr/bin/greplens-backend with resources in /usr/lib/GrepLens
        exe_dir = Path(sys.executable).resolve().parent
        for candidate in (exe_dir.parent / "lib" / "GrepLens", exe_dir.parent / "lib" / "greplens"):
            if (candidate / "engine").is_dir():
                return candidate
    return app_dir()


DEFAULTS = {
    "setup_complete": False,
    "language": "en",
    "theme": "system",            # system | light | dark
    "pen_mode": "draw",           # what a pen does on a PDF page: draw | highlight | select
    "pen_as_touch": False,        # some tablets report the pen tip as a finger: draw with one touch, scroll with two
    "notify": True,               # notifications when a task finishes or fails (0.3.2)
    "notify_system": True,        # also as a Windows or Linux notification
    "notify_sound": False,
    "block_on_ethernet": False,   # no internet connections while an Ethernet cable is connected
    "engine_idle_minutes": 10,    # stop an AI engine after this many minutes without use (0 = never)
    "pen_log": False,             # record pen positions per stroke in logs/pen.log (numbers only), to trace an offset
    "view": "split",              # split | margin | page: where notes are shown beside the document
    "tour_seen": False,           # the welcome tour has been shown (it can be replayed from the ? button)
    "models_dir": "",
    "engine": "builtin",          # builtin (bundled llama.cpp) | ollama
    "ai_source": "local",         # local (this computer) | online (the user's own key, see online.py)
    "online": {},
    "models": {},                 # role -> {"path": ..., "id": ..., "source": ...}
    "threads": 0,                 # 0 = physical cores
    "update_check": True,
    "last_update_check": "",
    "remind_update_after": "",
    "author": "You",
}

# Re-entrant so the whole read-modify-write in save_settings() can be held under one lock without
# deadlocking if a helper calls back in; background threads and API handlers write settings concurrently.
_lock = threading.RLock()


def settings_path() -> Path:
    return data_dir() / "settings.json"


def _load_unlocked() -> dict:
    try:
        stored = json.loads(settings_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        stored = {}
    merged = dict(DEFAULTS)
    merged.update(stored)
    return merged


def load_settings() -> dict:
    with _lock:
        return _load_unlocked()


def save_settings(changes: dict) -> dict:
    # Read, merge and write under one lock, so two overlapping saves cannot clobber each other.
    with _lock:
        current = _load_unlocked()
        current.update(changes)
        tmp = settings_path().with_suffix(".tmp")
        tmp.write_text(json.dumps(current, indent=2, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, settings_path())
        return current
