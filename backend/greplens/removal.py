"""What removing a document or a workspace takes with it. The one place that knows every table that refers to them,
so removing, and counting what a removal would take, cannot drift apart when a table is added."""
from __future__ import annotations

import shutil

from . import activity, db, ingest
from .config import data_dir

# tables whose rows belong to one document
DOCUMENT_TABLES = ("segments", "notes", "findings", "reviews", "chats", "bookmarks", "jobs")


def counts(doc_id: str) -> dict:
    """What removing a document takes with it, for the confirmation."""
    count = lambda sql: db.query(sql, (doc_id,))[0]["n"]  # noqa: E731
    return {"notes": count("SELECT COUNT(*) AS n FROM notes WHERE document_id = ? AND mark IS NOT 'textbox'"),
            "textboxes": count("SELECT COUNT(*) AS n FROM notes WHERE document_id = ? AND mark = 'textbox'"),
            "findings": count("SELECT COUNT(*) AS n FROM findings WHERE document_id = ?"),
            "bookmarks": count("SELECT COUNT(*) AS n FROM bookmarks WHERE document_id = ?"),
            "chats": count("SELECT COUNT(*) AS n FROM chats WHERE document_id = ?"),
            "results": count("SELECT COUNT(*) AS n FROM jobs WHERE document_id = ? AND status = 'done'")}


def delete_document(doc: dict) -> None:
    from . import index
    doc_id = doc["id"]
    index.delete_document(doc["workspace_id"], doc_id)
    for table in DOCUMENT_TABLES:
        db.execute(f"DELETE FROM {table} WHERE document_id = ?", (doc_id,))
    db.execute("UPDATE documents SET revision_of = NULL WHERE revision_of = ?", (doc_id,))  # a newer revision stays
    db.execute("DELETE FROM documents WHERE id = ?", (doc_id,))
    shutil.rmtree(ingest.doc_folder(doc_id), ignore_errors=True)
    activity.log("file", f"Removed a document from a workspace: {doc['filename']} (GrepLens's own copy; the original file is not touched)")


def delete_workspace(ws_id: str) -> None:
    for doc in db.query("SELECT * FROM documents WHERE workspace_id = ?", (ws_id,)):
        delete_document(doc)
    db.execute("DELETE FROM notes WHERE workspace_id = ?", (ws_id,))
    db.execute("DELETE FROM instructions WHERE workspace_id = ?", (ws_id,))
    db.execute("DELETE FROM jobs WHERE workspace_id = ?", (ws_id,))  # Create panel results (no document)
    outputs = (data_dir() / "workspaces" / ws_id).resolve()
    if outputs.parent == (data_dir() / "workspaces").resolve():  # the id names one folder, never a path
        shutil.rmtree(outputs, ignore_errors=True)  # their output files
    db.execute("DELETE FROM workspaces WHERE id = ?", (ws_id,))
