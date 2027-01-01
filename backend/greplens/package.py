"""Shared workspace packages: one ZIP file for colleagues with or without GrepLens.

Layout of a package (one top folder per workspace):
    <Workspace>/Read me first.html             what is inside, in English and Arabic
    <Workspace>/Documents/                     the original files, unchanged
    <Workspace>/Documents with mind map/       PDF copies with a clickable mind map at the start
    <Workspace>/Annotated/                     PDFs with highlights, pen marks and notes as PDF comments
                                               (other documents: a Word copy with comments)
    <Workspace>/Notes.docx                     every note with page and paragraph; handwriting as images
    <Workspace>/Findings and outputs.docx      review findings and the Create outputs in one report
    <Workspace>/Skills/*.md                    the skills used in the workspace
    <Workspace>/GrepLens data/manifest.json    the full workspace, for opening in GrepLens

Import merges into an existing copy of the same workspace: new notes and documents are added, nothing
already present is overwritten, and every note keeps its author. Packages from GrepLens 0.2 (manifest.json
at the top, files under documents/) still open, and a ZIP holding several packages imports them all.
"""
from __future__ import annotations

import html
import io
import json
import posixpath
import re
import tempfile
import zipfile
from pathlib import Path

from . import __version__, db, ingest, jobs  # jobs: job results are stored as JSON

FORMAT = "greplens-package"
PARTS = ("workspace", "original", "mindmap", "annotated", "notes", "report", "skills", "readme")
DATA = "GrepLens data"


def _safe(name: str) -> str:
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "-", name).strip(" .")
    return name[:80] or "Workspace"


class _Names:
    """Unique file names inside one folder of the ZIP."""

    def __init__(self):
        self.used: set[str] = set()

    def __call__(self, folder: str, filename: str) -> str:
        stem, ext = posixpath.splitext(_safe(filename))
        path, n = f"{folder}/{stem}{ext}", 2
        while path.lower() in self.used:
            path, n = f"{folder}/{stem} ({n}){ext}", n + 1
        self.used.add(path.lower())
        return path


# ------------------------------------------------------------------ export
def _data(workspace_id: str) -> dict:
    ws = db.get("workspaces", workspace_id)
    if not ws:
        raise KeyError(workspace_id)
    docs = db.query("SELECT * FROM documents WHERE workspace_id = ? ORDER BY created", (workspace_id,))
    reviews, findings = [], []
    for d in docs:
        reviews += db.query("SELECT * FROM reviews WHERE document_id = ?", (d["id"],))
        findings += db.query("SELECT * FROM findings WHERE document_id = ?", (d["id"],))
    from . import bookmarks
    marks = [b for d in docs for b in bookmarks.of_document(d["id"])]
    return {"ws": ws, "docs": docs, "reviews": reviews, "findings": findings, "bookmarks": marks,
            "notes": db.query("SELECT * FROM notes WHERE workspace_id = ? ORDER BY page, created", (workspace_id,)),
            "instructions": db.query("SELECT * FROM instructions WHERE workspace_id = ?", (workspace_id,))}


def _skills(ws: dict) -> list[dict]:
    from . import profiles
    known = {p["id"]: p for p in profiles.list_profiles()}
    return [known[i] for i in ws.get("skills") or [] if i in known]


def _skill_md(skill: dict) -> str:
    lines = ["---", f"name: {skill['name']}", f"description: {(skill.get('description') or '').replace(chr(10), ' ')}"]
    if skill.get("source"):
        src = skill["source"]
        lines.append(f"source: {src.get('url') or src.get('repo') or src if isinstance(src, dict) else src}")
    lines += ["---", ""]
    if skill.get("body"):
        lines.append(skill["body"].strip())
    else:  # a built-in skill: its focus points
        lines.append(f"Review the document as {skill.get('persona', 'a reviewer')}. Check:")
        lines += [f"- {f}" for f in skill.get("focus") or []]
    return "\n".join(lines) + "\n"


def _location(note: dict, segs: dict) -> str:
    seg = segs.get(note.get("segment_id")) or {}
    loc = note.get("location") or seg.get("location") or ""
    if note.get("page") and f"Page {note['page']}" not in loc:
        loc = ", ".join(x for x in (loc, f"Page {note['page']}") if x)
    return loc or "Whole document"


def _notes_docx(data: dict) -> bytes | None:
    import docx
    from docx.shared import Inches, Pt, RGBColor

    from .export_docx import _ink_images, handwriting_png
    notes = [n for n in data["notes"] if n.get("mark") != "redact"]
    if not notes:
        return None
    gray = RGBColor(0x55, 0x60, 0x70)
    out = docx.Document()
    out.styles["Normal"].font.size = Pt(11)
    out.add_heading(f"Notes · {data['ws']['name']}", level=0)
    p = out.add_paragraph().add_run("Each note shows where it is: document, article or clause, paragraph and page. "
                                    "Handwritten notes and pen marks are included as images.")
    p.font.size, p.font.color.rgb = Pt(9), gray
    for d in data["docs"]:
        doc_notes = [n for n in notes if n["document_id"] == d["id"]]
        if not doc_notes:
            continue
        out.add_heading(d["filename"], level=1)
        segs = {s["id"]: s for s in ingest.segments_of(d["id"])}
        inks = {}
        if d["kind"] == "pdf":
            try:
                inks = {n["id"]: png for items in _ink_images(d).values() for png, n in items}
            except Exception:  # noqa: BLE001 - a pen mark that cannot be drawn is listed without its image
                inks = {}
        for n in doc_notes:
            head = out.add_paragraph()
            run = head.add_run(_location(n, segs))
            run.bold = True
            kind = "Text box" if n.get("mark") == "textbox" else "Pen mark" if n.get("mark") == "ink" else "Note"
            label = " · ".join(x for x in [kind if n.get("mark") in ("textbox", "ink") else (n.get("category") or kind).capitalize(),
                                            (n.get("status") or "open").capitalize(), n.get("author") or ""] if x)
            meta = head.add_run(f"   {label}")
            meta.font.size, meta.font.color.rgb = Pt(9), gray
            if n.get("quote"):
                q = out.add_paragraph(f"“{n['quote'].strip()}”")
                q.paragraph_format.left_indent = Inches(0.3)
                q.runs[0].italic = True
            if n.get("body"):
                out.add_paragraph(n["body"])
            if n.get("handwriting"):
                out.add_paragraph().add_run().add_picture(io.BytesIO(handwriting_png(n["handwriting"])), width=Inches(3))
                if n.get("handwriting_text"):
                    out.add_paragraph(f"Handwriting reads: {n['handwriting_text']}")
            if n["id"] in inks:
                out.add_paragraph().add_run().add_picture(io.BytesIO(inks[n["id"]]), width=Inches(4))
            if n.get("ai_answer"):
                r = out.add_paragraph().add_run("Saved AI answer. Check it against the document.")
                r.font.size, r.font.color.rgb = Pt(9), gray
    buf = io.BytesIO()
    out.save(buf)
    return buf.getvalue()


def _report_docx(data: dict) -> bytes | None:
    import docx
    from docx.shared import Pt

    from .create_docx import write
    names = {d["id"]: d["filename"] for d in data["docs"]}
    latest = {}
    for r in sorted(data["reviews"], key=lambda r: r["created"] or 0):
        latest[r["document_id"]] = r["id"]
    findings = [f for f in data["findings"] if latest.get(f["document_id"]) == f["review_id"]]
    outputs = [j["result"] for kind, j in jobs.latest_for_workspace(data["ws"]["id"]).items()
               if kind.startswith("create_") and j["status"] == "done" and isinstance(j["result"], dict) and j["result"].get("kind")]
    if not findings and not outputs:
        return None
    out = docx.Document()
    out.styles["Normal"].font.size = Pt(11)
    out.add_heading(f"Findings and outputs · {data['ws']['name']}", level=0)
    out.add_paragraph("Prepared with GrepLens. Check each point against its source before relying on it.")
    if findings:
        out.add_heading("Review findings", level=1)
        order = {"high": 0, "medium": 1, "low": 2}
        for doc_id in [d["id"] for d in data["docs"]]:
            items = sorted((f for f in findings if f["document_id"] == doc_id), key=lambda f: (order.get(f["severity"], 3), f["page"] or 0))
            if not items:
                continue
            out.add_heading(names[doc_id], level=2)
            table = out.add_table(rows=1, cols=4)
            table.style = "Light Grid Accent 1"
            for cell, text in zip(table.rows[0].cells, ("Severity", "Finding", "Where", "Recommendation")):
                cell.text = text
            for f in items:
                row = table.add_row().cells
                row[0].text = (f["severity"] or "").capitalize()
                row[1].text = f"{f['title']} ({f['category']})" if f.get("category") else f["title"]
                row[2].text = f["location"] or (f"Page {f['page']}" if f["page"] else "")
                row[3].text = f["recommendation"] or ""
    if outputs:
        out.add_heading("Create outputs", level=1)
        for result in outputs:
            write(out, result, base=2)
    buf = io.BytesIO()
    out.save(buf)
    return buf.getvalue()


def _readme(ws: dict, written: dict[str, list[str]]) -> str:
    rows = [
        ("Documents", "The original files, unchanged.", "الملفات الأصلية دون أي تعديل."),
        ("Documents with mind map", "A copy of each PDF with a mind map at the start. Click a topic to go to its page. "
         "Page numbers match the original.", "نسخة من كل ملف PDF تبدأ بخريطة ذهنية. اضغط على أي عنوان للانتقال إلى صفحته. أرقام الصفحات مطابقة للأصل."),
        ("Annotated", "The documents with highlights, pen marks and notes as comments. Open them in any PDF reader "
         "(Word for non-PDF files).", "المستندات مع التظليل وعلامات القلم والملاحظات كتعليقات. تفتح بأي قارئ PDF (أو Word للملفات الأخرى)."),
        ("Notes.docx", "Every note with its document, article, paragraph and page. Handwritten notes are included as images.",
         "جميع الملاحظات مع المستند والمادة والفقرة والصفحة. الملاحظات المكتوبة بخط اليد مرفقة كصور."),
        ("Findings and outputs.docx", "The review findings and the outputs made in GrepLens, in one report.",
         "نتائج المراجعة والمخرجات المعدة في GrepLens في تقرير واحد."),
        ("Skills", "The skills (instructions) used in this workspace, as text files.", "المهارات (التعليمات) المستخدمة في مساحة العمل كملفات نصية."),
        (DATA, "For GrepLens users: open GrepLens, choose Import on the Home page, and pick this ZIP file.",
         "لمستخدمي GrepLens: افتح GrepLens واختر استيراد من الصفحة الرئيسية ثم اختر ملف ZIP هذا."),
    ]
    items = "".join(f"<tr><td><b>{html.escape(name)}</b><br><small>{len(written.get(name, []))} file(s)</small></td>"
                    f"<td>{html.escape(en)}</td><td dir='rtl'>{html.escape(ar)}</td></tr>"
                    for name, en, ar in rows if written.get(name))
    return f"""<!DOCTYPE html><html><head><meta charset="utf-8"><title>Read me first · {html.escape(ws['name'])}</title>
<style>body{{font-family:system-ui,sans-serif;max-width:900px;margin:32px auto;color:#17202B;line-height:1.5}}
h1{{color:#0B6576}}td{{border-top:1px solid #dde3e8;padding:10px;vertical-align:top}}small{{color:#556070}}
.note{{background:#E3F1F3;padding:12px 16px;border-radius:8px}}</style></head><body>
<h1>{html.escape(ws['name'])}</h1>
<p class="note">This package was shared from GrepLens {__version__}. You do not need GrepLens to read it.<br>
<span dir="rtl">تمت مشاركة هذه الحزمة من GrepLens. لا تحتاج إلى GrepLens لقراءتها.</span></p>
<table>{items}</table>
<p><small>AI-made content (mind maps, findings, outputs) can contain mistakes. Check each point against the document.<br>
<span dir="rtl">قد يحتوي المحتوى المعد بالذكاء الاصطناعي على أخطاء. تحقق من كل نقطة مقابل المستند.</span></small></p>
</body></html>"""


def _write(zf: zipfile.ZipFile, workspace_id: str, include: set[str], top: str) -> None:
    from . import export_docx, mindmap_pdf, tools
    data = _data(workspace_id)
    ws, docs = data["ws"], data["docs"]
    names = _Names()
    written: dict[str, list[str]] = {}

    def put(folder: str, filename: str, content: bytes | str, key: str | None = None) -> str:
        path = names(f"{top}/{folder}" if folder else top, filename)
        zf.writestr(path, content)
        written.setdefault(key or folder or filename, []).append(path)
        return path

    files: dict[str, str] = {}
    if "original" in include:
        for d in docs:
            src = ingest.original_path(d)
            files[d["id"]] = put("Documents", d["filename"], src.read_bytes())[len(top) + 1:]
    if "mindmap" in include:
        for d in docs:
            made = mindmap_pdf.with_mind_map(d["id"])
            if made:
                put("Documents with mind map", made[1], made[0])
    if "annotated" in include:
        for d in docs:
            if not any(n["document_id"] == d["id"] for n in data["notes"]) and \
                    not any(f["document_id"] == d["id"] for f in data["findings"]):
                continue
            content, name = tools.annotated_pdf(d["id"]) if d["kind"] == "pdf" else export_docx.export(d["id"])
            put("Annotated", name, content)
    if "notes" in include and (content := _notes_docx(data)):
        put("", "Notes.docx", content)
    if "report" in include and (content := _report_docx(data)):
        put("", "Findings and outputs.docx", content)
    skills = _skills(ws)
    if "skills" in include:
        for s in skills:
            put("Skills", f"{s['name']}.md", _skill_md(s))
    if "workspace" in include:
        for d in docs:
            if d["id"] not in files:  # the documents travel once: in Documents/ when included, else here
                src = ingest.original_path(d)
                files[d["id"]] = put(f"{DATA}/documents/{d['id']}", src.name, src.read_bytes(), DATA)[len(top) + 1:]
        manifest = {"format": FORMAT, "version": 2, "app": __version__, "workspace": db.to_stored(ws),
                    "documents": [{k: d[k] for k in ("id", "filename", "kind", "sha256", "revision_of", "created")} for d in docs],
                    "files": files, "notes": data["notes"], "reviews": data["reviews"], "findings": data["findings"],
                    "instructions": data["instructions"], "bookmarks": data["bookmarks"],
                    "skills": [{k: v for k, v in s.items() if k != "builtin"} for s in skills if not s.get("builtin")]}
        put(DATA, "manifest.json", json.dumps(manifest, ensure_ascii=False, indent=1))
    if "readme" in include:
        put("", "Read me first.html", _readme(ws, written))


def _parts(include) -> set[str]:
    chosen = {p.strip() for p in (include.split(",") if isinstance(include, str) else include or PARTS) if p.strip()}
    chosen &= set(PARTS)
    if not chosen:
        raise ValueError("Choose at least one part to include.")
    return chosen


def export(workspace_id: str, include=None) -> tuple[bytes, str]:
    parts = _parts(include)
    top = _safe(db.get("workspaces", workspace_id)["name"]) if db.get("workspaces", workspace_id) else None
    if not top:
        raise KeyError(workspace_id)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        _write(zf, workspace_id, parts, top)
    return buf.getvalue(), f"{top}.zip"


def export_many(workspace_ids: list[str], include=None) -> tuple[bytes, str]:
    if len(workspace_ids) == 1:
        return export(workspace_ids[0], include)
    parts = _parts(include)
    buf = io.BytesIO()
    tops: set[str] = set()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for wid in workspace_ids:
            ws = db.get("workspaces", wid)
            if not ws:
                raise KeyError(wid)
            top, n = _safe(ws["name"]), 2
            while top.lower() in tops:
                top, n = f"{_safe(ws['name'])} ({n})", n + 1
            tops.add(top.lower())
            _write(zf, wid, parts, top)
    return buf.getvalue(), f"GrepLens workspaces ({len(workspace_ids)}).zip"


# ------------------------------------------------------------------ import
def _import_skills(manifest: dict, report: dict) -> dict[str, str]:
    """Add the package's skills that pass the security check. Returns old id -> new id."""
    from . import profiles, skills
    known = {p["id"]: p for p in profiles.list_profiles()}
    mapping: dict[str, str] = {}
    for s in manifest.get("skills") or []:
        if not s.get("name"):
            continue
        same = known.get(s.get("id"))
        if same and (same.get("body") or "") == (s.get("body") or "") and same.get("focus") == s.get("focus"):
            mapping[s["id"]] = s["id"]
            continue
        verdict = skills.check(s)
        if verdict["verdict"] != "ok":
            report["skipped_skills"].append({"name": s["name"], "verdict": verdict["verdict"],
                                             "reason": "; ".join(f.get("what", "") for f in verdict.get("findings", [])[:3])})
            continue
        item = {k: v for k, v in s.items() if k not in ("builtin", "added")}
        if same or not profiles.valid_id(item.get("id", "")):
            item.pop("id", None)  # same id as another skill, or an unsafe id: add it under a fresh one
        saved = profiles.save({**item, "label": verdict["label"], "verdict": "ok"})
        mapping[s["id"]] = saved["id"]
        report["skills"] += 1
    return mapping


_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")


def _known(table: str, row: dict) -> dict:
    """Only the table's own columns: a package is outside data, and a newer version may carry fields this one lacks."""
    known = db.columns(table)
    return {k: v for k, v in row.items() if k in known}


def _import_one(zf: zipfile.ZipFile, manifest_path: str, report: dict) -> None:
    from . import profiles
    manifest = json.loads(zf.read(manifest_path))
    if manifest.get("format") != FORMAT:
        raise ValueError("This file is not a GrepLens workspace package.")
    parent = posixpath.dirname(manifest_path)
    root = posixpath.dirname(parent) if posixpath.basename(parent) == DATA else parent
    members = zf.namelist()

    def member_for(doc_id: str) -> str:
        if manifest.get("files", {}).get(doc_id):
            path = posixpath.join(root, manifest["files"][doc_id]) if root else manifest["files"][doc_id]
            if path in members:
                return path
        prefix = posixpath.join(root, f"documents/{doc_id}/") if root else f"documents/{doc_id}/"
        return next(n for n in members if n.startswith(prefix) and not n.endswith("/"))

    skill_map = _import_skills(manifest, report)
    ws = db.from_stored(manifest["workspace"])
    if not all(_ID.fullmatch(str(i)) for i in [ws.get("id"), *(d.get("id") for d in manifest["documents"])]):
        raise ValueError("This file is not a GrepLens workspace package.")  # ids name folders: never a path
    known = {p["id"] for p in profiles.list_profiles()}
    chosen = [skill_map.get(s, s) for s in ws.get("skills") or []]
    ws["skills"] = [s for s in chosen if s in known] or ["general"]
    added = {"documents": 0, "notes": 0, "findings": 0}
    if not db.get("workspaces", ws["id"]):
        db.insert("workspaces", _known("workspaces", {**ws, "updated": db.now()}))
    doc_map: dict[str, str] = {}
    for d in manifest["documents"]:
        existing = db.query("SELECT id FROM documents WHERE workspace_id = ? AND sha256 = ?", (ws["id"], d["sha256"]))
        if existing:
            doc_map[d["id"]] = existing[0]["id"]
            continue
        member = member_for(d["id"])
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / Path(member).name
            src.write_bytes(zf.read(member))
            # revision_of is the sender's id for the previous version; map it to this computer's id.
            rev_of = d.get("revision_of")
            new = ingest.add_document(ws["id"], d["filename"], src, doc_map.get(rev_of, rev_of),
                                      document_id=None if db.get("documents", d["id"]) else d["id"])
        doc_map[d["id"]] = new["id"]
        added["documents"] += 1
    # The sender's segment ids mean nothing here (the documents are re-segmented on import), so drop them and
    # re-anchor each note/finding on its quoted text once the new segments exist (see ingest.anchor_imported).
    for n in manifest["notes"]:
        if not db.get("notes", n["id"]):
            db.insert("notes", _known("notes", {**n, "workspace_id": ws["id"], "segment_id": None,
                                                "document_id": doc_map.get(n["document_id"], n["document_id"])}))
            added["notes"] += 1
    for r in manifest.get("reviews", []):
        if not db.get("reviews", r["id"]):
            db.insert("reviews", _known("reviews", {**r, "document_id": doc_map.get(r["document_id"], r["document_id"]),
                                                    "status": "done" if r["status"] == "done" else "paused"}))
    for f in manifest.get("findings", []):
        if not db.get("findings", f["id"]):
            db.insert("findings", _known("findings", {**f, "segment_id": None,
                                                      "document_id": doc_map.get(f["document_id"], f["document_id"])}))
            added["findings"] += 1
    # Documents that already existed are not re-ingested, so anchor their imported notes/findings now.
    for new_id in set(doc_map.values()):
        ingest.anchor_imported(new_id)
    for b in manifest.get("bookmarks", []):
        if not db.get("bookmarks", b["id"]):
            db.insert("bookmarks", _known("bookmarks", {**b, "document_id": doc_map.get(b["document_id"], b["document_id"])}))
    for ins in manifest.get("instructions", []):
        if not db.get("instructions", ins["id"]):
            db.insert("instructions", _known("instructions", {**ins, "workspace_id": ws["id"]}))
    report["workspaces"].append({"workspace_id": ws["id"], "name": ws["name"], **added})


# A package is documents plus small notes, so even a large one unpacks to well under this. The cap stops a
# crafted archive from unpacking to far more than it claims (a "zip bomb") and exhausting memory or disk.
_MAX_UNCOMPRESSED = 4 * 1024 * 1024 * 1024  # 4 GB across the whole archive


def _walk(data: bytes, report: dict, depth: int = 0) -> None:
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        if sum(info.file_size for info in zf.infolist()) > _MAX_UNCOMPRESSED:
            raise ValueError("This package is too large to import safely.")
        manifests = sorted(n for n in zf.namelist() if posixpath.basename(n) == "manifest.json"
                           and (posixpath.dirname(n) == "" or posixpath.basename(posixpath.dirname(n)) == DATA))
        for m in manifests:
            _import_one(zf, m, report)
        if depth < 2:  # a ZIP that holds packages
            for n in zf.namelist():
                if n.lower().endswith((".zip", ".greplens")):
                    try:
                        _walk(zf.read(n), report, depth + 1)
                    except zipfile.BadZipFile:
                        continue


def import_package(data: bytes) -> dict:
    report: dict = {"workspaces": [], "skills": 0, "skipped_skills": []}
    try:
        _walk(data, report)
    except zipfile.BadZipFile as exc:
        raise ValueError("This file is not a GrepLens workspace package.") from exc
    if not report["workspaces"]:
        raise ValueError("No GrepLens workspace was found in this file. A package made without the "
                         "'GrepLens workspace' part can be read, but not imported.")
    first = report["workspaces"][0]
    totals = {k: sum(w[k] for w in report["workspaces"]) for k in ("documents", "notes", "findings")}
    return {**first, **totals, **report}
