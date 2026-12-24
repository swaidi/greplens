"""Collect a diagnostics bundle: the logs and basic system information, with the API key removed.

The same information is gathered two ways: here, for the in-app "Report a problem" button (one .zip the user can
attach to an email), and by the desktop shell itself when the back end will not start (a folder on the Desktop).
Nothing is sent anywhere automatically.
"""
from __future__ import annotations

import base64
import datetime
import io
import os
import platform
import re
import sys
import zipfile
from pathlib import Path

from . import __version__
from .config import data_dir, load_settings, resources_dir

# Anything resembling a key is blanked out before the file leaves the computer.
_SECRET = re.compile(r"((?:sk-|xai-|gsk_)[A-Za-z0-9._-]{8,}|xoxb-[A-Za-z0-9-]+|AIza[A-Za-z0-9_-]{20,})")

# Logs and small settings worth including; large per-document data and the database are never included.
_LOG_NAMES = ("backend.log", "online.log", "engine-embed.log", "engine-fast.log", "engine-review.log",
              "updates.log", "update-helper.log", "update-helper.out", "pen.log", "activity.jsonl")


def _redact(text: str) -> str:
    from . import online
    host = online.custom_host()  # the user's own server is nobody else's business
    if host and host not in ("localhost", "127.0.0.1", "::1"):
        text = re.sub(rf"(?<![\w.-]){re.escape(host)}(?![\w-])", "[custom address]", text, flags=re.I)
    return _SECRET.sub("[removed]", text)


def _tail(text: str, limit: int = 200_000) -> str:
    """Keep the end of a long log; the recent lines are the useful ones."""
    return text if len(text) <= limit else "...(earlier lines trimmed)...\n" + text[-limit:]


def _jobs() -> str:
    from . import online
    return ", ".join(f"{job}={provider}" for job, provider in online.config()["jobs"].items())


def _key_present() -> bool:
    from . import keystore, providers
    try:
        return any(bool(keystore.get(p)) for p in providers.PROVIDERS)
    except keystore.KeyringLocked:
        return True
    except Exception:
        return False


def system_info() -> str:
    lines = [f"GrepLens {__version__}"]
    try:
        s = load_settings()
    except Exception:
        s = {}
    try:
        engine = resources_dir()
    except Exception:
        engine = "?"
    lines += [
        f"when: {datetime.datetime.now():%Y-%m-%d %H:%M:%S}",
        f"platform: {platform.platform()}",
        f"machine: {platform.machine()}",
        f"python: {platform.python_version()}",
        f"frozen: {bool(getattr(sys, 'frozen', False))}",
        f"data folder: {data_dir()}",
        f"resources folder: {engine}",
        f"AI source: {s.get('ai_source', '?')}",
        f"online provider for each job: {_jobs()}",
        f"online key stored: {'yes' if _key_present() else 'no'}",
        f"engine: {s.get('engine', '?')}",
        f"models folder: {s.get('models_dir', '?')}",
        f"language: {s.get('language', '?')}",
        f"version seen in UI: {s.get('setup_complete', '?')}",
    ]
    return "\n".join(str(x) for x in lines)


def build_zip(description: str = "", screenshot_b64: str = "") -> bytes:
    """Return a .zip (as bytes) with the logs, system info, the user's note, and an optional screenshot."""
    logs = data_dir() / "logs"
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("system-info.txt", system_info())
        if description.strip():
            z.writestr("what-happened.txt", description.strip())
        for name in _LOG_NAMES:
            f = logs / name
            try:
                if f.is_file():
                    z.writestr(f"logs/{name}", _redact(_tail(f.read_text("utf-8", "replace"))))
            except Exception as err:  # noqa: BLE001
                z.writestr(f"logs/{name}.error.txt", f"could not read: {err}")
        settings = data_dir() / "settings.json"
        try:
            if settings.is_file():
                z.writestr("settings.json", _redact(settings.read_text("utf-8", "replace")))
        except Exception:
            pass
        if screenshot_b64:
            try:
                raw = base64.b64decode(screenshot_b64.split(",")[-1], validate=False)
                if len(raw) <= 8_000_000:  # keep the bundle small
                    z.writestr("screenshot.png", raw)
            except Exception:
                pass
    return buf.getvalue()


def write_zip(folder: Path | None = None, description: str = "", screenshot_b64: str = "") -> Path:
    folder = folder or (data_dir() / "diagnostics")
    folder.mkdir(parents=True, exist_ok=True)
    name = f"greplens-diagnostics-{datetime.datetime.now():%Y%m%d-%H%M%S}.zip"
    path = folder / name
    path.write_bytes(build_zip(description, screenshot_b64))
    return path


def main() -> None:
    """Standalone entry: write the bundle to the Desktop (or home) and print its path."""
    desktop = Path.home() / "Desktop"
    target = desktop if desktop.is_dir() else Path.home()
    path = write_zip(folder=target)
    print(str(path))


if __name__ == "__main__":
    main()


# ------------------------------------------------------------------ Report a problem (0.3.1)
SUPPORT_EMAIL = "dev.oasis006@passmail.net"


def short_system() -> str:
    return f"GrepLens {__version__} · {platform.system()} {platform.release()} ({platform.machine()})"


def draft() -> dict:
    """What the report window starts with: the address, a suggested subject, and the system line."""
    from . import problems
    last = problems.latest()
    return {"to": SUPPORT_EMAIL, "system": short_system(),
            "code": last["code"] if last else "GL-APP-00",
            "type": last["type"] if last else problems.CATALOG["GL-APP-00"],
            "detail": last["detail"] if last else "",
            "catalog": [{"code": k, "type": v} for k, v in problems.CATALOG.items()]}


def _report_folder() -> Path:
    downloads = Path.home() / "Downloads"
    folder = downloads if downloads.is_dir() and not os.environ.get("GREPLENS_TEST") else data_dir() / "diagnostics"
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def _open(target: str) -> bool:
    """Open a mailto: link or a folder with the system, outside the GrepLens window."""
    import subprocess
    try:
        if sys.platform == "win32":
            os.startfile(target)  # type: ignore[attr-defined]
        elif sys.platform == "darwin":
            subprocess.Popen(["open", target], start_new_session=True)
        else:
            from .config import system_env
            subprocess.Popen(["xdg-open", target], env=system_env(), start_new_session=True,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return True
    except OSError:
        return False


def show_file(path: Path) -> bool:
    """Open the folder holding the file (selected, where the system allows it)."""
    import subprocess
    if sys.platform == "win32":
        try:
            subprocess.Popen(["explorer", f"/select,{path}"])
            return True
        except OSError:
            return False
    if sys.platform == "darwin":
        try:
            subprocess.Popen(["open", "-R", str(path)], start_new_session=True)
            return True
        except OSError:
            return False
    return _open(str(path.parent))


def email_text(sender: str, subject: str, body: str, filename: str) -> str:
    lines = [body.strip() or "(no description)", "", "--", short_system()]
    if sender.strip():
        lines.append(f"Reply to: {sender.strip()}")
    lines.append(f"Attached: {filename}")
    return "\n".join(lines)


def send_report(sender: str, subject: str, body: str, screenshot_b64: str = "", open_apps: bool = True) -> dict:
    """Save the report file, then open the email app (filled in) and the folder holding the file.

    Nothing is sent by GrepLens: the user attaches the file and sends the email from their own email app.
    """
    from urllib.parse import quote
    name = f"greplens-report-{datetime.datetime.now():%Y%m%d-%H%M%S}.zip"
    text = email_text(sender, subject, body, name)
    data = build_zip(f"Subject: {subject}\nFrom: {sender or '-'}\n\n{text}", screenshot_b64)
    path = _report_folder() / name
    path.write_bytes(data)
    from . import activity
    activity.log("file", "Saved a problem report", file=str(path))
    mailto = f"mailto:{SUPPORT_EMAIL}?subject={quote(subject)}&body={quote(text[:1800])}"
    opened = folder = False
    if open_apps:
        opened = _open(mailto)
        folder = show_file(path)
        activity.log("program", "Opened the email app and the folder with the report file")
    return {"name": name, "path": str(path), "to": SUPPORT_EMAIL, "subject": subject, "body": text,
            "email_opened": opened, "folder_opened": folder}
