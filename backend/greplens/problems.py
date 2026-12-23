"""Problem numbers, used in notices and in the subject of a problem report.

GrepLens records the last problems it met (in memory, and in the log) so the Report a problem window can
suggest the number and type, e.g. "GL-PDF-02 · Copy-protected PDF".
"""
from __future__ import annotations

import re
import time
from pathlib import Path

CATALOG = {
    "GL-PDF-01": "Password-protected PDF",
    "GL-PDF-02": "Copy-protected PDF",
    "GL-PDF-03": "Damaged or unreadable PDF",
    "GL-DOC-01": "Document could not be read",
    "GL-DOC-02": "Password-protected Office file",
    "GL-JOB-01": "A tool or review stopped with an error",
    "GL-AI-01": "AI did not answer",
    "GL-PKG-01": "Package could not be imported",
    "GL-UPD-01": "Update failed",
    "GL-APP-00": "General problem",
}

_recent: list[dict] = []


class Notice(ValueError):
    """A known situation to explain to the user (not a fault in GrepLens)."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code, self.message = code, message

    def detail(self) -> dict:
        return {"code": self.code, "title": CATALOG.get(self.code, ""), "message": self.message, "notice": True}


def record(code: str, detail: str = "") -> None:
    _recent.append({"code": code, "type": CATALOG.get(code, CATALOG["GL-APP-00"]), "detail": detail[:300], "time": time.time()})
    del _recent[:-20]
    print(f"[problem] {code} {CATALOG.get(code, '')}: {detail[:300]}", flush=True)


def latest(within: float = 3 * 3600) -> dict | None:
    """The most recent problem in the last few hours: recorded ones first, then failed documents and jobs."""
    now = time.time()
    found = [p for p in _recent if now - p["time"] < within]
    from . import db
    for d in db.query("SELECT filename, message, created FROM documents WHERE status = 'error' ORDER BY created DESC LIMIT 1"):
        if now - (d["created"] or 0) < within:
            code = classify(d["message"] or "")
            found.append({"code": code, "type": CATALOG[code], "detail": f"{d['filename']}: {d['message']}"[:300], "time": d["created"]})
    for j in db.query("SELECT kind, message, updated FROM jobs WHERE status = 'error' ORDER BY updated DESC LIMIT 1"):
        if now - (j["updated"] or 0) < within:
            code = "GL-AI-01" if re.search(r"model|provider|api|engine|answer", j["message"] or "", re.I) else "GL-JOB-01"
            found.append({"code": code, "type": CATALOG[code], "detail": f"{j['kind']}: {j['message']}"[:300], "time": j["updated"]})
    return max(found, key=lambda p: p["time"]) if found else None


def classify(message: str) -> str:
    text = message.lower()
    if "copy-protected" in text or "encryption handler" in text:
        return "GL-PDF-02"
    if "password" in text:
        return "GL-PDF-01"
    if "failed to open" in text or "cannot open" in text or "damaged" in text:
        return "GL-PDF-03"
    return "GL-DOC-01"


PROTECTED = ("This PDF is copy-protected by its publisher (for example with FileOpen), so it can only be opened in "
             "Adobe Reader with the publisher's plugin. GrepLens cannot read it. Ask the publisher for an unprotected copy.")
PASSWORD = ("This PDF is protected with a password. Open it in your PDF reader, save a copy without the password "
            "(if you are allowed to), and add that copy.")
OFFICE_PASSWORD = ("This Word file is protected with a password. Open it in Word, remove the password "
                   "(File > Info > Protect Document), save it, and add it again.")
DAMAGED = "This PDF could not be opened. It may be damaged or not a real PDF. Try opening it in your PDF reader and saving a new copy."


def check_file(path: Path, kind: str) -> None:
    """Raise Notice when a file is protected or cannot be opened, before it is added to a workspace."""
    if kind == "pdf":
        import pymupdf
        locked, failure = False, ""
        try:
            with pymupdf.open(path) as pdf:
                locked = pdf.needs_pass
        except Exception as exc:  # noqa: BLE001
            failure = f"{exc} {exc.__cause__ or ''}".lower() or "unreadable"
        # Raised out here, not from exc: the kept error would hold the file open, and Windows could not remove the upload.
        if failure:
            head = path.read_bytes()[:4_000_000]
            if "encrypt" in failure or re.search(rb"/Encrypt\b", head) or b"/FOPN_" in head:
                raise Notice("GL-PDF-02", PROTECTED)
            raise Notice("GL-PDF-03", DAMAGED)
        if locked:
            raise Notice("GL-PDF-01", PASSWORD)
    elif kind == "docx":
        with open(path, "rb") as fh:
            if fh.read(8) == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1":  # an encrypted Office file is stored in the old format
                raise Notice("GL-DOC-02", OFFICE_PASSWORD)
