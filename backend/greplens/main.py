"""GrepLens local API (FastAPI). Serves the interface and listens on 127.0.0.1 only."""
from __future__ import annotations

import json
import mimetypes
import os
import re
import shutil
import subprocess
import sys
import tempfile
import webbrowser
import zipfile
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import quote

import httpx
import uvicorn
from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import activity, bookmarks, events, network
from . import __version__, create, db, engine, instructions, jobs, tools, export_docx, handwriting, hardware, online, ingest, models, package, penlog, profiles, problems, qa, skills, review, translate, updates
from .config import API_PORT, load_settings, save_settings

@asynccontextmanager
async def lifespan(_app):
    db.init()
    jobs.init()
    try:
        models.fix_saved_paths()  # "~/..." paths saved before 0.2.1 become full paths
    except Exception:  # noqa: BLE001 - never block start-up
        pass
    try:
        models.auto_register()  # files already on the computer, e.g. when the setup models step was skipped
    except Exception:  # noqa: BLE001 - never block start-up
        pass
    instructions.init()
    bookmarks.init()
    engine.watch_idle()  # stop AI engines not used for the time set in Settings
    for doc in db.query("SELECT id FROM documents WHERE status NOT IN ('ready', 'error')"):
        ingest.enqueue(doc["id"])  # finish imports interrupted by closing the app
    review.resume_interrupted()
    yield
    engine.stop()


activity.install()  # every internet connection is logged, and refused while the Ethernet block is on
mimetypes.add_type("text/javascript", ".mjs")  # pdf.js worker must be served as JavaScript

app = FastAPI(title="GrepLens", version=__version__, lifespan=lifespan)


_LOCAL_HOSTS = {"127.0.0.1", "localhost"} | ({"testserver"} if os.environ.get("GREPLENS_TEST") else set())
_LOCAL_ORIGIN = re.compile(r"(https?://(127\.0\.0\.1|localhost)(:\d+)?|tauri://localhost|https?://tauri\.localhost)")


@app.middleware("http")
async def _local_only(request, call_next):
    """Only GrepLens's own window may use this server. Another site open in a browser is refused, both directly
    (its Origin) and through DNS rebinding (a site name pointed at 127.0.0.1 arrives with that name as Host)."""
    host = (request.headers.get("host") or "").split(":")[0]  # the server listens on 127.0.0.1 (IPv4) only
    origin = request.headers.get("origin")
    if host not in _LOCAL_HOSTS or (origin is not None and not _LOCAL_ORIGIN.fullmatch(origin)):
        return JSONResponse({"detail": "Not allowed"}, status_code=403)
    return await call_next(request)


@app.exception_handler(engine.EngineError)
def _engine_error(_req, exc):
    return JSONResponse({"detail": str(exc), "code": "engine"}, status_code=503)


@app.exception_handler(online.OnlineError)
def _online_error(_req, exc):
    return JSONResponse({"detail": str(exc), "code": "online"}, status_code=503)


def _must(table: str, row_id: str) -> dict:
    row = db.get(table, row_id)
    if not row:
        raise HTTPException(404, f"{table[:-1]} not found")
    return row


def _download(data: bytes, filename: str, media: str) -> Response:
    return Response(data, media_type=media,
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}"})


# ------------------------------------------------------------------ app, setup, models
@app.get("/api/health")
def health():
    return {"ok": True, "version": __version__}


@app.post("/api/shutdown")
def shutdown(x_greplens: str | None = Header(default=None)):
    """Close the back end normally (used by the desktop shell when the window closes).

    The custom header means a web page cannot trigger this: browsers do not send such a header to another site
    without an approval step that this server never gives.
    """
    if x_greplens != "shutdown":
        raise HTTPException(403, "Not allowed")
    import threading

    def _stop():
        try:
            engine.stop()  # the AI engine processes end first, so nothing is left running or locking files
        finally:
            os._exit(0)
    threading.Timer(0.3, _stop).start()
    return {"ok": True}


@app.get("/api/settings")
def get_settings():
    return load_settings()


@app.patch("/api/settings")
def patch_settings(body: dict):
    allowed = {"language", "engine", "threads", "update_check", "author", "setup_complete", "models_dir", "theme", "view", "pen_mode",
               "tour_seen", "pen_as_touch", "pen_log", "pen_calibration", "notify", "notify_system", "notify_sound",
               "block_on_ethernet", "engine_idle_minutes", "tips"}
    values = {k: v for k, v in body.items() if k in allowed}
    if "engine_idle_minutes" in values:
        try:
            values["engine_idle_minutes"] = max(0, min(24 * 60, int(float(values["engine_idle_minutes"]))))
        except (TypeError, ValueError):
            raise HTTPException(400, "Enter the minutes as a number.") from None
    for key, words in (("block_on_ethernet", "Ethernet block"), ("engine_idle_minutes", "Stop idle AI engines after (minutes)"),
                       ("update_check", "Automatic update check")):
        if key in values and values[key] != load_settings().get(key):
            activity.log("settings", f"{words} set to {values[key]}")
    if isinstance(values.get("models_dir"), str) and values["models_dir"].strip():
        values["models_dir"] = models.resolve_path(values["models_dir"].strip())
    return save_settings(values)


# ------------------------------------------------------------------ notifications, activity log, network (0.3.2)
@app.get("/api/events")
def get_events(after: int = 0):
    return events.after(after)


@app.get("/api/activity")
def get_activity(days: int = 30, kind: str = ""):
    return {"entries": activity.entries(days, kind), "keep_days": activity.KEEP_DAYS}


@app.get("/api/activity/export")
def export_activity(days: int = 30):
    import datetime
    data = activity.as_text(activity.entries(days)).encode("utf-8")
    return _download(data, f"greplens-activity-{datetime.date.today():%Y-%m-%d}.txt", "text/plain; charset=utf-8")


@app.get("/api/network")
def network_status():
    return network.status()


# ------------------------------------------------------------------ bookmarks (0.3.2)
@app.get("/api/documents/{doc_id}/bookmarks")
def list_bookmarks(doc_id: str):
    doc = _must("documents", doc_id)
    return {"mine": bookmarks.of_document(doc_id), "pdf": bookmarks.pdf_outline(doc)}


@app.post("/api/bookmarks")
def add_bookmark(body: dict):
    doc = _must("documents", str(body.get("document_id", "")))
    page = int(body.get("page") or 1)
    if page < 1 or (doc.get("pages") and page > int(doc["pages"])):
        raise HTTPException(400, "That page is not in the document.")
    return bookmarks.add(doc["id"], page, body.get("y") or 0, str(body.get("title") or ""), str(body.get("color") or ""),
                         str(body.get("label") or ""), body.get("id"))


@app.patch("/api/bookmarks/{bookmark_id}")
def edit_bookmark(bookmark_id: str, body: dict):
    _must("bookmarks", bookmark_id)
    values = {k: v for k, v in body.items() if k in ("title", "color", "label", "y")}
    db.update("bookmarks", bookmark_id, values | {"updated": db.now()})
    return db.get("bookmarks", bookmark_id)


@app.delete("/api/bookmarks/{bookmark_id}")
def delete_bookmark(bookmark_id: str):
    row = _must("bookmarks", bookmark_id)
    db.execute("DELETE FROM bookmarks WHERE id = ?", (bookmark_id,))
    return row


@app.post("/api/pen-log")
def post_pen_log(body: dict):
    """Pen strokes from the interface; written only when the pen log is turned on."""
    return {"written": penlog.write(body.get("entries") or [])}


@app.get("/api/hardware")
def get_hardware():
    info = hardware.summary()
    return {**info, "recommendation": hardware.recommend(info["ram_gb"]),
            "measured": load_settings().get("speeds", {})}


@app.get("/api/models")
def get_models():
    models.auto_register()
    return {"manifest": models.manifest(), "installed": models.installed(), "existing": models.detect_existing(),
            "unfinished": models.unfinished(), "default_folder": str(models.default_folder()),
            "engine": engine.status(), "updates": models.updates_available()}


@app.post("/api/models/download-search-model")
def download_search_model():
    """The one-click "Download it" for documents waiting for the search model."""
    embed = next(m for m in models.manifest() if m["role"] == "embed")
    return models.start_downloads([embed["id"]], str(models.default_folder()))


class DownloadBody(BaseModel):
    ids: list[str]
    folder: str


@app.post("/api/models/download")
def download_models(body: DownloadBody):
    return models.start_downloads(body.ids, body.folder)


@app.get("/api/models/progress")
def model_progress():
    return models.progress()


@app.post("/api/models/pause")
def pause_models(body: dict):
    return models.pause(bool(body.get("paused", True)))


class ScanBody(BaseModel):
    folder: str


@app.post("/api/models/scan")
def scan_models(body: ScanBody):
    try:
        return {"existing": models.scan_folder(body.folder.strip().strip('"')), "folder": body.folder}
    except FileNotFoundError as exc:
        raise HTTPException(400, str(exc)) from exc


class ReuseBody(BaseModel):
    model_id: str
    path: str
    source: str = "existing"
    ollama_name: str | None = None


@app.post("/api/models/reuse")
def reuse_model(body: ReuseBody):
    if not os.path.isfile(body.path):
        raise HTTPException(400, "File not found")
    return models.use_model(body.model_id, body.path, body.source, body.ollama_name)


@app.get("/api/updates")
def check_updates(force: bool = False):
    return updates.check(force)


@app.post("/api/updates/later")
def update_later():
    updates.remind_later()
    return {"ok": True}


@app.post("/api/updates/install")
def update_install(body: dict):
    if not body.get("asset"):
        raise HTTPException(400, "This release has no installer for this system.")
    try:
        return updates.start_install(str(body["asset"]))
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@app.get("/api/updates/progress")
def update_progress():
    return updates.progress()


# ------------------------------------------------------------------ workspaces and documents
class WorkspaceBody(BaseModel):
    name: str
    categories: list[str] = []   # skill ids (named "categories" before 0.3.0)
    local_only: bool = False


@app.get("/api/workspaces")
def list_workspaces():
    rows = db.query("SELECT * FROM workspaces ORDER BY updated DESC")
    for ws in rows:
        ws["documents"] = db.query("SELECT COUNT(*) AS n FROM documents WHERE workspace_id = ?", (ws["id"],))[0]["n"]
        ws["notes"] = db.query("SELECT COUNT(*) AS n FROM notes WHERE workspace_id = ?", (ws["id"],))[0]["n"]
        ws["findings"] = db.query("SELECT COUNT(*) AS n FROM findings f JOIN documents d ON d.id = f.document_id "
                                  "WHERE d.workspace_id = ?", (ws["id"],))[0]["n"]
        ws["authors"] = db.query("SELECT COUNT(DISTINCT author) AS n FROM notes WHERE workspace_id = ?", (ws["id"],))[0]["n"]
    return rows


@app.post("/api/workspaces")
def create_workspace(body: WorkspaceBody):
    return db.insert("workspaces", {"name": body.name.strip() or "Untitled", "categories": body.categories[:3],
                                    "local_only": 1 if body.local_only else 0, "created": db.now(), "updated": db.now()})


class DeleteMany(BaseModel):
    ids: list[str]


@app.post("/api/workspaces/delete")
def delete_workspaces(body: DeleteMany):
    """Delete several workspaces at once (their documents, notes and instruction files)."""
    for ws_id in body.ids:
        if db.get("workspaces", ws_id):
            delete_workspace(ws_id)
    return {"ok": True, "deleted": len(body.ids)}


@app.patch("/api/workspaces/{ws_id}")
def update_workspace(ws_id: str, body: dict):
    _must("workspaces", ws_id)
    db.update("workspaces", ws_id, {k: v for k, v in body.items() if k in ("name", "categories", "local_only")} | {"updated": db.now()})
    return db.get("workspaces", ws_id)


@app.delete("/api/workspaces/{ws_id}")
def delete_workspace(ws_id: str):
    for doc in db.query("SELECT id FROM documents WHERE workspace_id = ?", (ws_id,)):
        delete_document(doc["id"])
    db.execute("DELETE FROM notes WHERE workspace_id = ?", (ws_id,))
    db.execute("DELETE FROM instructions WHERE workspace_id = ?", (ws_id,))
    db.execute("DELETE FROM workspaces WHERE id = ?", (ws_id,))
    return {"ok": True}


@app.get("/api/workspaces/{ws_id}")
def get_workspace(ws_id: str):
    ws = _must("workspaces", ws_id)
    ws["documents"] = db.query("SELECT * FROM documents WHERE workspace_id = ? ORDER BY created", (ws_id,))
    db.update("workspaces", ws_id, {"updated": db.now()})
    return ws


@app.post("/api/workspaces/{ws_id}/documents")
async def upload(ws_id: str, file: UploadFile = File(...), revision_of: str | None = Form(None)):
    _must("workspaces", ws_id)
    with tempfile.NamedTemporaryFile(delete=False, suffix=Path(file.filename).suffix) as tmp:
        shutil.copyfileobj(file.file, tmp)
    try:
        return ingest.add_document(ws_id, file.filename, Path(tmp.name), revision_of or None)
    except problems.Notice as notice:
        problems.record(notice.code, file.filename)
        raise HTTPException(422, notice.detail()) from notice
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    finally:
        os.unlink(tmp.name)


@app.get("/api/documents/{doc_id}")
def get_document(doc_id: str):
    return _must("documents", doc_id)


@app.delete("/api/documents/{doc_id}")
def delete_document(doc_id: str):
    doc = _must("documents", doc_id)
    from . import index
    index.delete_document(doc["workspace_id"], doc_id)
    for table in ("segments", "notes", "findings", "reviews", "chats", "bookmarks", "jobs"):
        db.execute(f"DELETE FROM {table} WHERE document_id = ?", (doc_id,))
    db.execute("UPDATE documents SET revision_of = NULL WHERE revision_of = ?", (doc_id,))  # a newer revision stays
    db.execute("DELETE FROM documents WHERE id = ?", (doc_id,))
    shutil.rmtree(ingest.doc_folder(doc_id), ignore_errors=True)
    activity.log("file", f"Removed a document from a workspace: {doc['filename']} (GrepLens's own copy; the original file is not touched)")
    return {"ok": True}


@app.get("/api/documents/{doc_id}/removal")
def document_removal(doc_id: str):
    """What removing a document takes with it, for the confirmation."""
    _must("documents", doc_id)
    count = lambda sql: db.query(sql, (doc_id,))[0]["n"]  # noqa: E731
    return {"notes": count("SELECT COUNT(*) AS n FROM notes WHERE document_id = ? AND mark IS NOT 'textbox'"),
            "textboxes": count("SELECT COUNT(*) AS n FROM notes WHERE document_id = ? AND mark = 'textbox'"),
            "findings": count("SELECT COUNT(*) AS n FROM findings WHERE document_id = ?"),
            "bookmarks": count("SELECT COUNT(*) AS n FROM bookmarks WHERE document_id = ?"),
            "chats": count("SELECT COUNT(*) AS n FROM chats WHERE document_id = ?"),
            "results": count("SELECT COUNT(*) AS n FROM jobs WHERE document_id = ? AND status = 'done'")}


@app.get("/api/documents/{doc_id}/file")
def document_file(doc_id: str):
    doc = _must("documents", doc_id)
    return FileResponse(ingest.view_path(doc), filename=doc["filename"])


@app.get("/api/documents/{doc_id}/segments")
def document_segments(doc_id: str):
    return ingest.segments_of(doc_id)


# ------------------------------------------------------------------ notes
class NoteBody(BaseModel):
    document_id: str
    mark: str | None = None          # highlight | underline | None (plain note)
    color: str | None = None
    page: int | None = None
    rects: list = []
    segment_id: str | None = None
    start_offset: int | None = None
    end_offset: int | None = None
    quote: str = ""
    body: str = ""
    category: str | None = None      # risk | query | clarification | ...
    status: str = "open"
    tags: list[str] = []
    ai_answer: bool = False
    location: str | None = None
    handwriting: list = []           # handwritten note: strokes on the note pad, x 0..1, y 0..pad height/width
    handwriting_text: str = ""       # the handwriting read as text by Windows (searchable, editable)
    handwriting_lang: str = ""       # en | ar: the language the handwriting is read in
    sticky: dict | None = None       # sticky note on the page: {"x", "y" (page fractions), "open": bool}
    style: dict = {}                 # text box (mark "textbox"): {"size", "font", "bold", "italic", "underline", "strike", "color"}
    ink: list = []                   # freehand strokes: [{"color", "width", "points": [[x, y], ...]}] (page-relative 0..1)


@app.get("/api/documents/{doc_id}/notes")
def list_notes(doc_id: str):
    return db.query("SELECT * FROM notes WHERE document_id = ? ORDER BY page, created", (doc_id,))


@app.post("/api/notes")
def create_note(body: NoteBody):
    doc = _must("documents", body.document_id)
    values = body.model_dump()
    if not values.get("location") and values.get("segment_id"):
        seg = db.get("segments", values["segment_id"])
        values["location"] = seg["location"] if seg else ""
    values.update(workspace_id=doc["workspace_id"], author=load_settings().get("author", "You"),
                  ai_answer=int(body.ai_answer), created=db.now(), updated=db.now())
    error = ""
    if values.get("handwriting") and not values.get("handwriting_text"):
        values["handwriting_lang"] = values.get("handwriting_lang") or _hw_lang()
        values["handwriting_text"], error = _read_handwriting(values["handwriting"], values["handwriting_lang"],
                                                              (db.get("documents", values.get("document_id")) or {}).get("workspace_id"))
    return db.insert("notes", values) | ({"handwriting_error": error} if error else {})


def _hw_lang() -> str:
    return "ar" if load_settings().get("language") == "ar" else "en"


def _read_handwriting(strokes: list, lang: str, workspace_id: str | None = None) -> tuple[str, str]:
    """Read handwriting as text: with Windows' own reader, or on Linux with the online AI when it is switched on
    (never for a workspace kept on this computer). A failure never blocks saving the note."""
    try:
        return handwriting.recognize(strokes, lang), ""
    except Exception as exc:  # noqa: BLE001
        error = str(exc) or exc.__class__.__name__
    if sys.platform != "win32" and strokes:
        try:
            text = handwriting.recognize_online(strokes, lang, workspace_id)
            if text is not None:
                return text, ""
        except Exception as exc:  # noqa: BLE001
            return "", f"The online AI could not read the handwriting: {exc}"
        error = ("Handwriting is read by Windows. On Linux it can be read by the online AI: switch the AI to online "
                 "on the Home page (not available for workspaces kept on this computer).")
    return "", error


@app.patch("/api/notes/{note_id}")
def update_note(note_id: str, body: dict):
    note = _must("notes", note_id)
    allowed = {"body", "category", "status", "tags", "color", "mark", "ink", "handwriting", "handwriting_text", "handwriting_lang",
               "sticky", "style", "rects", "page"}
    if "page" in body and body["page"] != note["page"]:
        raise HTTPException(400, "A text box stays on its own page.")
    values = {k: v for k, v in body.items() if k in allowed}
    error = ""
    if "handwriting" in values and "handwriting_text" not in values:  # new or changed handwriting: read it again
        lang = values.get("handwriting_lang") or note.get("handwriting_lang") or _hw_lang()
        values["handwriting_lang"] = lang
        values["handwriting_text"], error = _read_handwriting(values["handwriting"], lang, note.get("workspace_id"))
    db.update("notes", note_id, values | {"updated": db.now()})
    return db.get("notes", note_id) | ({"handwriting_error": error} if error else {})


@app.post("/api/notes/ai")
def note_ai(body: dict):
    """Correct, rewrite, shorten or translate a note's text. Returns a suggestion; nothing is saved."""
    from . import note_ai as nai
    text = str(body.get("text") or "")
    workspace_id = body.get("workspace_id")
    if not workspace_id and body.get("document_id"):
        workspace_id = (db.get("documents", body["document_id"]) or {}).get("workspace_id")
    try:
        return nai.run(text, str(body.get("action") or "correct"), workspace_id)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:  # noqa: BLE001 - the AI service: say what went wrong in plain words
        problems.record("GL-AI-01", str(exc))
        raise HTTPException(503, {"code": "GL-AI-01", "title": problems.CATALOG["GL-AI-01"],
                                  "message": f"The AI could not answer: {exc}", "notice": False}) from exc


@app.post("/api/notes/restore")
def restore_note(body: dict):
    """Put a note back exactly as it was (undo of a delete, redo of a create)."""
    if not body.get("id") or not body.get("document_id"):
        raise HTTPException(400, "A note id and document are needed.")
    doc = _must("documents", body["document_id"])
    columns = {r["name"] for r in db.query("PRAGMA table_info(notes)")}
    values = {k: v for k, v in body.items() if k in columns} | {"workspace_id": doc["workspace_id"], "updated": db.now()}
    db.execute("DELETE FROM notes WHERE id = ?", (values["id"],))
    db.insert("notes", values)
    return db.get("notes", values["id"])


@app.post("/api/notes/{note_id}/read-handwriting")
def read_handwriting(note_id: str, body: dict):
    """Read a note's handwriting again, for example in the other language."""
    note = _must("notes", note_id)
    lang = str(body.get("lang") or note.get("handwriting_lang") or _hw_lang())
    text, error = _read_handwriting(note.get("handwriting") or [], lang, note.get("workspace_id"))
    if error:
        raise HTTPException(422, error)
    db.update("notes", note_id, {"handwriting_text": text, "handwriting_lang": lang, "updated": db.now()})
    return db.get("notes", note_id)


@app.get("/api/ai/online")
def online_status():
    return online.status()


@app.post("/api/ai/online/connect")
def online_connect(body: dict):
    try:
        return online.connect(str(body.get("key", "")), body.get("provider"))
    except online.OnlineError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.post("/api/ai/online/disconnect")
def online_disconnect():
    return online.disconnect()


@app.patch("/api/ai/online/models")
def online_models(body: dict):
    return online.set_models(body)


@app.post("/api/ai/source")
def ai_source(body: dict):
    """Where the AI runs: "local" (this computer) or "online" (needs a connected key)."""
    source = body.get("source")
    if source not in ("local", "online"):
        raise HTTPException(400, "source must be local or online")
    if source == "online" and not online.status()["provider"]:
        raise HTTPException(409, "Connect an online service first.")
    save_settings({"ai_source": source})
    online.last_error.clear()
    return online.status()


@app.post("/api/open-url")
def open_url(body: dict):
    """Open a service's key or billing page in the user's browser."""
    url = str(body.get("url", ""))
    if url not in online.ALLOWED_URLS:
        raise HTTPException(400, "This address can't be opened from GrepLens.")
    try:
        if sys.platform.startswith("linux"):
            from .config import system_env
            subprocess.Popen(["xdg-open", url], env=system_env(), start_new_session=True,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            import webbrowser
            if not webbrowser.open(url):
                return {"ok": False}
    except OSError:
        return {"ok": False}
    return {"ok": True}


@app.get("/api/handwriting/status")
def handwriting_status():
    return handwriting.status()


@app.get("/api/workspaces/{ws_id}/notes/search")
def search_notes(ws_id: str, q: str, document_id: str | None = None):
    """Find notes by their text, quote, tags, location or handwriting read as text (Arabic letter forms ignored)."""
    words = review.normalize(q).split()
    if not words:
        return []
    sql = ("SELECT n.*, d.filename AS document_name FROM notes n JOIN documents d ON d.id = n.document_id "
           "WHERE n.workspace_id = ? AND (n.mark IS NULL OR n.mark != 'redact')")
    args: list = [ws_id]
    if document_id:
        sql += " AND n.document_id = ?"
        args.append(document_id)
    found = []
    for n in db.query(sql + " ORDER BY d.created, n.page, n.created", tuple(args)):
        hay = review.normalize(" ".join(str(x or "") for x in (n["body"], n["quote"], n["handwriting_text"], n["location"],
                                                                 n["category"], " ".join(n["tags"] or []))))
        if all(w in hay for w in words):
            found.append(n)
    return found[:200]


@app.delete("/api/notes/{note_id}")
def delete_note(note_id: str):
    db.execute("DELETE FROM notes WHERE id = ?", (note_id,))
    return {"ok": True}


# ------------------------------------------------------------------ AI: ask, review, translate
class AskBody(BaseModel):
    question: str
    mode: str = "category"
    categories: list[str] = []


@app.post("/api/documents/{doc_id}/ask")
def ask(doc_id: str, body: AskBody):
    doc = _must("documents", doc_id)
    if doc["status"] != "ready":
        raise HTTPException(409, "The document is still being prepared.")
    return qa.ask(doc_id, body.question, body.mode, body.categories)


@app.get("/api/documents/{doc_id}/chat")
def chat_history(doc_id: str):
    return qa.history(doc_id)


@app.delete("/api/documents/{doc_id}/chat")
def clear_chat(doc_id: str):
    qa.clear(doc_id)
    return {"ok": True}


class ReviewBody(BaseModel):
    categories: list[str] = []
    mode: str = "open"              # open | checklist | checklist_items | instruction | compare
    checklist: list[str] = []
    instruction: str = ""
    compare_with: str = ""          # reference document (compare mode)
    structure: bool = True          # Word formatting checks


@app.post("/api/documents/{doc_id}/reviews")
def start_review(doc_id: str, body: ReviewBody):
    doc = _must("documents", doc_id)
    if doc["status"] != "ready":
        raise HTTPException(409, "The document is still being prepared.")
    if body.mode == "compare":
        ref = db.get("documents", body.compare_with) if body.compare_with else None
        if not ref or ref["workspace_id"] != doc["workspace_id"] or ref["id"] == doc_id:
            raise HTTPException(400, "Choose another document in this workspace as the reference.")
        if ref["status"] != "ready":
            raise HTTPException(409, "The reference document is still being prepared.")
    return review.start(doc_id, body.model_dump())


@app.get("/api/documents/{doc_id}/reviews/latest")
def latest_review(doc_id: str):
    return review.latest(doc_id) or {}


@app.get("/api/reviews/{review_id}")
def get_review(review_id: str):
    return review.get(review_id) or {}


@app.post("/api/reviews/{review_id}/pause")
def pause_review(review_id: str):
    review.pause(review_id)
    return {"ok": True}


@app.post("/api/reviews/{review_id}/resume")
def resume_review(review_id: str):
    review.resume(review_id)
    return {"ok": True}


class TranslateBody(BaseModel):
    text: str
    context: str = ""
    document_id: str | None = None


@app.post("/api/translate")
def do_translate(body: TranslateBody):
    doc = db.get("documents", body.document_id) if body.document_id else None
    online.set_workspace(doc["workspace_id"] if doc else None)
    return translate.translate(body.text[:500], body.context)


@app.get("/api/glossary")
def get_glossary():
    return translate.glossary()


@app.post("/api/glossary")
def add_term(body: dict):
    return db.insert("glossary", {"en": body["en"].strip(), "ar": body["ar"].strip()})


@app.delete("/api/glossary/{term_id}")
def delete_term(term_id: str):
    db.execute("DELETE FROM glossary WHERE id = ?", (term_id,))
    return {"ok": True}


@app.get("/api/checklists")
def get_checklists():
    return json.loads((Path(profiles.__file__).with_name("checklists.json")).read_text(encoding="utf-8"))


# ------------------------------------------------------------------ workspace instruction files
@app.get("/api/workspaces/{ws_id}/instructions")
def list_instructions(ws_id: str):
    _must("workspaces", ws_id)
    return instructions.list_for(ws_id)


@app.post("/api/workspaces/{ws_id}/instructions")
async def add_instructions(ws_id: str, file: UploadFile | None = File(None), name: str = Form(""), text: str = Form("")):
    _must("workspaces", ws_id)
    try:
        if file is not None:
            text = instructions.read_upload(file.filename, await file.read())
            name = name or Path(file.filename).stem
        return instructions.add(ws_id, name, text)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@app.patch("/api/instructions/{iid}")
def update_instructions(iid: str, body: dict):
    _must("instructions", iid)
    db.update("instructions", iid, {k: (int(v) if k == "enabled" else v) for k, v in body.items() if k in ("name", "enabled", "text")})
    return db.get("instructions", iid)


@app.delete("/api/instructions/{iid}")
def delete_instructions(iid: str):
    db.execute("DELETE FROM instructions WHERE id = ?", (iid,))
    return {"ok": True}


@app.get("/api/profiles")
def get_profiles():
    return profiles.list_profiles()


@app.post("/api/profiles")
def save_profile(body: dict):
    """A skill the user writes or edits here (imported skills come through /api/skills/install)."""
    return profiles.save({k: v for k, v in body.items() if k not in ("source", "label", "verdict", "skipped", "builtin")})


@app.delete("/api/profiles/{pid}")
def delete_profile(pid: str):
    profiles.delete(pid)
    return {"ok": True}


# ------------------------------------------------------------------ skills (find, check, add)
@app.get("/api/skills/search")
def skills_search(q: str, source: str = "all"):
    if len(q.strip()) < 2:
        raise HTTPException(400, "Describe the skill in a few words.")
    return skills.search(q.strip()[:300], source if source in ("all", "official", "community") else "all")


@app.post("/api/skills/check-file")
async def skills_check_file(file: UploadFile = File(...)):
    data = await file.read()
    if len(data) > 5_000_000:
        raise HTTPException(400, "This file is too large for a skill.")
    try:
        skill = skills.from_upload(file.filename or "skill.md", data)
    except (ValueError, zipfile.BadZipFile) as exc:
        raise HTTPException(400, str(exc)) from exc
    return skills.draft(skill, {"kind": "file", "name": file.filename})


class RemoteSkill(BaseModel):
    repo: str
    path: str = ""
    source: str = "community"
    page: str = ""


@app.post("/api/skills/check-remote")
def skills_check_remote(body: RemoteSkill):
    try:
        return skills.fetch(body.repo, body.path, body.source, body.page)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(502, skills._net(exc)) from exc


class DraftBody(BaseModel):
    draft_id: str
    approve_warning: bool = False


@app.post("/api/skills/summary")
def skills_summary(body: DraftBody):
    try:
        return {"summary": skills.summarize(body.draft_id)}
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:  # noqa: BLE001 - the AI may be unavailable; the check itself still stands
        raise HTTPException(503, f"The AI summary is not available right now ({exc}).") from exc


@app.post("/api/skills/install")
def skills_install(body: DraftBody):
    try:
        return skills.install(body.draft_id, body.approve_warning)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except PermissionError as exc:
        raise HTTPException(403, str(exc)) from exc


# ------------------------------------------------------------------ export and sharing
@app.get("/api/documents/{doc_id}/export.docx")
def export_word(doc_id: str):
    _must("documents", doc_id)
    data, name = export_docx.export(doc_id)
    return _download(data, name, "application/vnd.openxmlformats-officedocument.wordprocessingml.document")


@app.get("/api/workspaces/{ws_id}/package")
def export_package(ws_id: str, include: str = ""):
    _must("workspaces", ws_id)
    try:
        data, name = package.export(ws_id, include or None)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return _download(data, name, "application/zip")


@app.get("/api/packages/export")
def export_packages(ids: str, include: str = ""):
    wanted = [i for i in ids.split(",") if i]
    if not wanted:
        raise HTTPException(400, "Choose at least one workspace.")
    for i in wanted:
        _must("workspaces", i)
    try:
        data, name = package.export_many(wanted, include or None)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return _download(data, name, "application/zip")


@app.post("/api/packages/import")
async def import_package(file: UploadFile = File(...)):
    try:
        return package.import_package(await file.read())
    except (ValueError, KeyError) as exc:
        problems.record("GL-PKG-01", str(exc))
        raise HTTPException(400, str(exc)) from exc


# ------------------------------------------------------------------ document tools
class JobBody(BaseModel):
    kind: str          # summary | translate | mindmap | quiz | contract_details | tables
    params: dict = {}


def _ready(doc_id: str) -> dict:
    doc = _must("documents", doc_id)
    if doc["status"] != "ready":
        raise HTTPException(409, "The document is still being prepared.")
    return doc


@app.post("/api/documents/{doc_id}/jobs")
def start_job(doc_id: str, body: JobBody):
    _ready(doc_id)
    try:
        return jobs.start(doc_id, body.kind, body.params)
    except KeyError as exc:
        raise HTTPException(400, str(exc)) from exc


@app.post("/api/workspaces/{ws_id}/create")
def start_create(ws_id: str, body: JobBody):
    _must("workspaces", ws_id)
    if body.kind not in create.KINDS:
        raise HTTPException(400, f"Unknown output: {body.kind}")
    return jobs.start(None, f"create_{body.kind}", body.params, workspace_id=ws_id)


@app.get("/api/workspaces/{ws_id}/create")
def workspace_creations(ws_id: str):
    return {k.removeprefix("create_"): v for k, v in jobs.latest_for_workspace(ws_id).items()}


@app.get("/api/documents/{doc_id}/jobs")
def document_jobs(doc_id: str):
    return jobs.latest(doc_id)


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str):
    return _must("jobs", job_id)


@app.post("/api/jobs/{job_id}/cancel")
def cancel_job(job_id: str):
    jobs.cancel(job_id)
    return {"ok": True}


@app.get("/api/jobs/{job_id}/file")
def job_file(job_id: str):
    path = tools.output_file(_must("jobs", job_id))
    if not path or not path.exists():
        raise HTTPException(404, "No file for this task.")
    return FileResponse(path, filename=path.name.split("-", 1)[1])


@app.get("/api/documents/{doc_id}/outline")
def document_outline(doc_id: str):
    _ready(doc_id)
    return tools.outline(doc_id)


@app.post("/api/documents/{doc_id}/redact/search")
def redact_search(doc_id: str, body: dict):
    _ready(doc_id)
    return {"added": tools.redact_search(doc_id, str(body.get("term", "")))}


@app.delete("/api/documents/{doc_id}/redact")
def redact_clear(doc_id: str):
    db.execute("DELETE FROM notes WHERE document_id = ? AND mark = 'redact'", (doc_id,))
    return {"ok": True}


@app.get("/api/documents/{doc_id}/redacted.pdf")
def redacted(doc_id: str):
    _ready(doc_id)
    try:
        data, name = tools.redacted_pdf(doc_id)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return _download(data, name, "application/pdf")


@app.get("/api/documents/{doc_id}/annotated.pdf")
def annotated(doc_id: str, findings: bool = True):
    _ready(doc_id)
    try:
        data, name = tools.annotated_pdf(doc_id, findings)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return _download(data, name, "application/pdf")


@app.post("/api/documents/{doc_id}/contract-draft")
def contract_draft(doc_id: str, body: dict):
    _ready(doc_id)
    data, name = tools.contract_draft(doc_id, body.get("replacements", []))
    return _download(data, name, "application/vnd.openxmlformats-officedocument.wordprocessingml.document")


# ------------------------------------------------------------------ interface
class FeedbackBody(BaseModel):
    description: str = ""
    screenshot: str = ""  # optional data URL (base64 PNG)


@app.post("/api/diagnostics")
def make_diagnostics(body: FeedbackBody):
    """Build a diagnostics .zip (logs + system info, key removed) and return its name for download."""
    from . import diagnostics
    path = diagnostics.write_zip(description=body.description, screenshot_b64=body.screenshot)
    return {"name": path.name}


@app.get("/api/diagnostics/{name}")
def download_diagnostics(name: str):
    from .config import data_dir
    safe = os.path.basename(name)
    file = data_dir() / "diagnostics" / safe
    if not file.is_file() or not safe.endswith(".zip"):
        raise HTTPException(404, "Not found.")
    return FileResponse(file, filename=safe, media_type="application/zip")


class ReportBody(BaseModel):
    sender: str = ""
    subject: str = ""
    body: str = ""
    screenshot: str = ""


@app.get("/api/report/draft")
def report_draft():
    from . import diagnostics
    return diagnostics.draft()


@app.post("/api/report")
def send_report(body: ReportBody):
    """Save the report file and open the email app and the file's folder (nothing is sent by GrepLens)."""
    from . import diagnostics
    if body.sender.strip() and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", body.sender.strip()):
        raise HTTPException(400, "Check the email address, or leave it empty.")
    return diagnostics.send_report(body.sender, body.subject.strip() or "GrepLens problem report", body.body,
                                   body.screenshot, open_apps=not os.environ.get("GREPLENS_TEST"))


@app.post("/api/report/show")
def show_report(body: dict):
    from . import diagnostics
    path = diagnostics._report_folder() / os.path.basename(str(body.get("name", "")))
    if not path.is_file():
        raise HTTPException(404, "The report file was moved or deleted.")
    return {"ok": diagnostics.show_file(path)}


@app.get("/api/feedback-email")
def feedback_email():
    """The address the Report a problem button writes to."""
    return {"email": "dev.oasis006@passmail.net"}


STATIC = Path(__file__).resolve().parent / "static"
if STATIC.is_dir():
    app.mount("/assets", StaticFiles(directory=STATIC / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        file = (STATIC / path).resolve()
        if path and file.is_relative_to(STATIC) and file.is_file():  # never a file outside the interface folder
            return FileResponse(file)
        # the page itself is never cached, so an update always shows the new interface
        return FileResponse(STATIC / "index.html", headers={"Cache-Control": "no-store, max-age=0"})


def run(open_browser: bool = False) -> None:
    db.init()
    if open_browser:
        webbrowser.open(f"http://127.0.0.1:{API_PORT}/")
    uvicorn.run(app, host="127.0.0.1", port=API_PORT, log_level="warning")


if __name__ == "__main__":
    run(open_browser=os.environ.get("GREPLENS_BROWSER") == "1")
