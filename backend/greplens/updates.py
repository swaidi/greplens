"""App updates from the public GitHub releases.

- check(): at most once a day on startup (or on demand from Settings > Updates > Check now)
- start_install(): downloads the installer in the background with progress, stops the AI engine,
  then starts the installer, which closes GrepLens and replaces it.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import os
import re
import subprocess
import sys
import threading
import time
from pathlib import Path
from urllib.parse import urlsplit

import httpx

from . import __version__
from .config import REPO, data_dir, load_settings, save_settings, system_env

HEADERS = {"Accept": "application/vnd.github+json", "User-Agent": f"GrepLens/{__version__}"}
_install: dict = {"status": "idle", "done": 0, "total": 0, "message": ""}


def _log(message: str) -> None:
    with open(data_dir() / "logs" / "updates.log", "a", encoding="utf-8") as fh:
        fh.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')}  {message}\n")


def _ver(text: str) -> tuple:
    return tuple(int(p) for p in text.lstrip("v").split("-")[0].split(".") if p.isdigit())


_digests: dict[str, str] = {}  # asset url -> "sha256:..." digest from the release, for verifying the download


def check(force: bool = False) -> dict:
    settings = load_settings()
    today = dt.date.today().isoformat()
    if not force and (not settings.get("update_check") or settings.get("last_update_check") == today
                      or settings.get("remind_update_after", "") > today):
        return {"checked": False, "current": __version__}
    save_settings({"last_update_check": today})
    try:
        resp = httpx.get(f"https://api.github.com/repos/{REPO}/releases/latest", timeout=15, headers=HEADERS,
                         follow_redirects=True)
        if resp.status_code == 404:
            _log("check: no published release yet")
            return {"checked": True, "current": __version__, "available": False}
        resp.raise_for_status()
        rel = resp.json()
    except Exception as exc:
        _log(f"check failed: {exc!r}")
        return {"checked": False, "current": __version__,
                "error": f"Could not reach GitHub to check for updates ({exc.__class__.__name__})."}
    latest = rel.get("tag_name", "")
    if sys.platform == "win32":
        suffixes = ("-setup.exe", ".msi")
    elif os.environ.get("APPIMAGE"):  # running from an AppImage: it can replace itself
        suffixes = (".appimage",)
    else:  # installed from the .deb package
        suffixes = (".deb",)
    assets = rel.get("assets", [])
    asset = next((a for s in suffixes for a in assets if a["name"].lower().endswith(s)), None)
    if asset and asset.get("digest"):  # GitHub gives a "sha256:..." digest for the asset; keep it to verify the download
        _digests[asset["browser_download_url"]] = asset["digest"]
    result = {"checked": True, "current": __version__, "latest": latest.lstrip("v"),
              "available": bool(latest) and _ver(latest) > _ver(__version__),
              "notes": (rel.get("body") or "")[:2000], "url": rel.get("html_url"),
              "asset": asset["browser_download_url"] if asset else None,
              "size": asset["size"] if asset else 0}
    _log(f"check: current {__version__}, latest {latest}, available {result['available']}, asset {bool(asset)}")
    return result


def remind_later() -> None:
    save_settings({"remind_update_after": (dt.date.today() + dt.timedelta(days=1)).isoformat()})


def progress() -> dict:
    return dict(_install)


_ASSET = re.compile(r"/releases/download/(?!\.+/)[A-Za-z0-9._+-]+/(?!\.+$)[A-Za-z0-9._+-]+")


def is_release_asset(url: str) -> bool:
    """Only an installer from this project's own GitHub releases may be downloaded and opened: exactly
    /releases/download/<version>/<file>, in plain characters, so an encoded or odd address is refused."""
    parts = urlsplit(url)
    prefix = f"/{REPO}".lower()
    return (parts.scheme == "https" and parts.netloc.lower() == "github.com" and not parts.query and not parts.fragment
            and parts.path.lower().startswith(prefix) and bool(_ASSET.fullmatch(parts.path[len(prefix):])))


def start_install(asset_url: str) -> dict:
    if not is_release_asset(asset_url):
        raise ValueError("This update is not from GrepLens's own releases. Check for updates again.")
    if _install["status"] in ("downloading", "starting"):
        return progress()
    _install.update(status="downloading", done=0, total=0, message="Downloading the update")
    threading.Thread(target=_download_and_run, args=(asset_url,), daemon=True).start()
    return progress()


def _download_folder() -> Path:
    """Where the downloaded installer is saved: the user's Downloads folder, where it can be seen and run again."""
    downloads = Path.home() / "Downloads"
    folder = downloads if downloads.is_dir() else data_dir() / "updates"
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def _download_and_run(asset_url: str) -> None:
    target = _download_folder() / asset_url.rsplit("/", 1)[-1]
    part = target.with_name(target.name + ".part")  # download here first, then move into place only when complete
    try:
        _log(f"install: downloading {asset_url}")
        digest = hashlib.sha256()
        with httpx.stream("GET", asset_url, follow_redirects=True, headers={"User-Agent": HEADERS["User-Agent"]},
                          timeout=httpx.Timeout(60, connect=20)) as resp:
            resp.raise_for_status()
            _install["total"] = int(resp.headers.get("content-length") or 0)
            with open(part, "wb") as fh:
                for chunk in resp.iter_bytes(256 * 1024):
                    fh.write(chunk)
                    digest.update(chunk)
                    _install["done"] += len(chunk)
        expected = _digests.get(asset_url, "")
        if expected.startswith("sha256:") and digest.hexdigest() != expected.split(":", 1)[1]:
            part.unlink(missing_ok=True)
            raise ValueError("The downloaded update was incomplete or altered, so it was not installed.")
        os.replace(part, target)  # atomic: no half-written installer is ever left in Downloads
        from . import activity
        activity.log("file", "Saved the update installer", file=str(target))
        if sys.platform == "win32":
            _open_installer(target)
            _install.update(status="opened-win", message="The installer opened. Follow its steps to update (if GrepLens is "
                            "installed for all users, Windows asks for permission); it closes GrepLens while it "
                            "installs, and you can reopen GrepLens from its last page.")
            return
        if not os.environ.get("APPIMAGE"):
            # a .deb needs the system's installer, which asks for the password: hand the file to it
            subprocess.Popen(["xdg-open", str(target)], start_new_session=True, env=system_env())
            from . import activity, events
            activity.log("program", "Opened the downloaded package with the system installer", file=str(target))
            events.push("Update downloaded", "The package opened in the Software installer.", panel="updates")
            _install.update(status="opened", message="The new package opened in the Software installer. Choose Install, "
                            "enter your password, then reopen GrepLens.")
            _log(f"install: opened {target} with the system installer")
            return
        _install.update(status="starting", message="Starting the update. GrepLens will close and restart.")
        from . import engine
        engine.stop()  # release the engine files before the new version replaces them
        _log(f"install: replacing the AppImage with {target}")
        _replace_appimage(target)
        _install["status"] = "started"
    except Exception as exc:
        part.unlink(missing_ok=True)
        _log(f"install failed: {exc!r}")
        _install.update(status="error", message=f"The update could not be downloaded: {exc}")
        from . import events, problems
        problems.record("GL-UPD-01", str(exc))
        events.push("Update failed (GL-UPD-01)", str(exc)[:120], ok=False, panel="updates")


def _open_installer(installer: Path) -> None:
    """Windows: open the downloaded installer the same way as double-clicking it in File Explorer.

    The installer runs visibly, asks Windows for permission, and closes GrepLens itself before it replaces
    the files. It is opened through File Explorer so that it is not part of GrepLens's own process tree:
    closing GrepLens must not close the installer. No script, hidden window or PowerShell is involved.
    """
    subprocess.Popen(["explorer.exe", str(installer)], close_fds=True)
    _log(f"install: opened {installer} for the user to run")
    from . import activity, events
    activity.log("program", "Opened the downloaded installer through File Explorer", file=str(installer))
    events.push("Update downloaded", "The installer opened. Follow its steps.", panel="updates")


def _replace_appimage(new_file: Path) -> None:
    """AppImage: put the new file in place of the running one, then close GrepLens and open the new version."""
    current = Path(os.environ["APPIMAGE"])
    staged = current.with_name(current.name + ".new")
    import shutil
    shutil.copyfile(new_file, staged)
    os.chmod(staged, 0o755)
    os.replace(staged, current)  # the running copy keeps working until it closes
    shell_pid = os.getppid()
    # Pass the path as an argument ("$1") rather than quoting it into the script, so a path with any
    # character (including a quote) is handled safely.
    script = (f"sleep 1; kill {shell_pid} {os.getpid()} 2>/dev/null; sleep 2; "
              'nohup "$1" >/dev/null 2>&1 &')
    subprocess.Popen(["sh", "-c", script, "_", str(current)], start_new_session=True, stdin=subprocess.DEVNULL,
                     env=system_env(), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    _log(f"install: replaced {current}, reopening")
