"""A copy of a PDF with its mind map at the start (for the shared package).

The mind map pages come first; clicking a topic or a point jumps to its page in the document. The original
pages keep their own page numbers (PDF page labels), so page references in the notes file still match, and
the document's bookmarks are kept. The original PDF itself is never changed.

The map comes from the document's mind map when one was made in GrepLens (Tools > Mind map); otherwise an
outline is built from the document's own bookmarks or its articles and pages, without AI.
"""
from __future__ import annotations

import html
import re

import pymupdf

from . import db
from .ingest import segments_of, view_path
from .review import build_sections

PAGE_W, PAGE_H = 842, 595          # A4 landscape
MARGIN = 36
TOPIC_W = 250
ROW_GAP = 10
LINE_H = 15
ACCENT = (0.043, 0.396, 0.463)     # GrepLens teal
SOFT = (0.89, 0.945, 0.953)
AR_RE = re.compile(r"[؀-ۿ]")


def _dir(text: str) -> str:
    return "rtl" if len(AR_RE.findall(text)) > len(text) * 0.3 else "ltr"


def _box(page, rect: pymupdf.Rect, text: str, size: float, bold: bool = False, color: str = "#17202B") -> None:
    weight = "bold" if bold else "normal"
    page.insert_htmlbox(rect, f'<p dir="{_dir(text)}" style="font-family:sans-serif;font-size:{size}px;font-weight:{weight};'
                              f'color:{color};margin:0">{html.escape(text)}</p>', scale_low=0.6)


def map_for(document_id: str) -> tuple[str, list[dict], bool]:
    """(title, topics, made_by_ai). Each topic: {title, page, children: [{title, page?}]}."""
    doc = db.get("documents", document_id)
    title = re.sub(r"\.[^.]+$", "", doc["filename"])
    job = db.query("SELECT result FROM jobs WHERE document_id = ? AND kind = 'mindmap' AND status = 'done' "
                   "ORDER BY created DESC LIMIT 1", (document_id,))
    if job and isinstance(job[0]["result"], dict) and job[0]["result"].get("children"):
        r = job[0]["result"]
        return r.get("title") or title, [{"title": c.get("title", ""), "page": c.get("page"),
                                          "children": [{"title": k.get("title", ""), "page": k.get("page")}
                                                       for k in c.get("children") or []]} for c in r["children"]], True
    with pymupdf.open(view_path(doc)) as pdf:
        toc = pdf.get_toc()
    if toc:  # the document's own bookmarks
        topics: list[dict] = []
        for level, text, page in toc:
            if level == 1 or not topics:
                topics.append({"title": text, "page": page, "children": []})
            elif level == 2 and len(topics[-1]["children"]) < 8:
                topics[-1]["children"].append({"title": text, "page": page})
        return title, topics[:60], False
    segs = {s["id"]: s for s in segments_of(document_id)}
    topics = []
    for sec in build_sections(list(segs.values())):
        first = segs[sec["segment_ids"][0]]
        name = sec["title"] if first.get("article") else (first["text"].split("\n")[0][:70] or sec["title"])
        if topics and topics[-1]["title"] == name:
            continue
        topics.append({"title": name, "page": first["page"], "children": []})
    return title, topics[:60], False


def _rows(topics: list[dict]) -> list[tuple[dict, float]]:
    rows = []
    for t in topics:
        lines = 1 + (len(t["title"]) + 12) // 36          # the topic box wraps long titles
        rows.append((t, max(34.0, LINE_H * max(1, len(t["children"])) + 14, lines * 14 + 16)))
    return rows


def with_mind_map(document_id: str) -> tuple[bytes, str] | None:
    """The PDF copy with the mind map at the start, or None when the document is not a PDF."""
    doc = db.get("documents", document_id)
    if doc["kind"] != "pdf":
        return None
    title, topics, by_ai = map_for(document_id)
    out = pymupdf.open()
    links: list[tuple[int, pymupdf.Rect, int]] = []   # (map page index, area, document page number)
    rows = _rows(topics)
    page = None
    y = 0.0
    for i, (topic, height) in enumerate(rows):
        if page is None or y + height > PAGE_H - MARGIN:
            page = out.new_page(width=PAGE_W, height=PAGE_H)
            _box(page, pymupdf.Rect(MARGIN, 20, PAGE_W - MARGIN, 52), f"Mind map · {title}", 18, bold=True, color="#0B6576")
            note = ("Made with GrepLens. Click a topic or point to go to its page." if by_ai else
                    "Outline from the document's structure. Click a topic to go to its page.")
            _box(page, pymupdf.Rect(MARGIN, 50, PAGE_W - MARGIN, 66), note, 9, color="#556070")
            y = 76.0
        shape = page.new_shape()
        topic_rect = pymupdf.Rect(MARGIN, y, MARGIN + TOPIC_W, y + height - ROW_GAP)
        shape.draw_rect(topic_rect, radius=0.15)
        shape.finish(color=ACCENT, fill=SOFT, width=1)
        spine_x = MARGIN + TOPIC_W + 18
        for j, _child in enumerate(topic["children"]):
            cy = y + 9 + j * LINE_H + LINE_H / 2
            shape.draw_line(pymupdf.Point(MARGIN + TOPIC_W, topic_rect.y0 + topic_rect.height / 2), pymupdf.Point(spine_x, cy))
        shape.finish(color=ACCENT, width=0.8)
        shape.commit()
        label = topic["title"] + (f"  ·  p. {topic['page']}" if topic.get("page") else "")
        _box(page, topic_rect + (8, 5, -8, -3), label, 11, bold=True)
        if topic.get("page"):
            links.append((out.page_count - 1, topic_rect, int(topic["page"])))
        for j, child in enumerate(topic["children"]):
            cy = y + 9 + j * LINE_H
            r = pymupdf.Rect(spine_x + 4, cy - 1, PAGE_W - MARGIN, cy + LINE_H + 1)
            _box(page, r, ("• " if _dir(child["title"]) == "ltr" else "") + child["title"]
                 + (f"  (p. {child['page']})" if child.get("page") else ""), 9.5)
            if child.get("page"):
                links.append((out.page_count - 1, r, int(child["page"])))
        y += height
    if out.page_count == 0:
        out.close()
        return None
    map_pages = out.page_count
    with pymupdf.open(view_path(doc)) as original:
        toc = original.get_toc(simple=False)
        out.insert_pdf(original)
        doc_pages = original.page_count
    for index, rect, target in links:
        if 1 <= target <= doc_pages:
            out[index].insert_link({"kind": pymupdf.LINK_GOTO, "from": rect, "page": map_pages + target - 1,
                                    "to": pymupdf.Point(0, 0)})
    from . import bookmarks
    new_toc = [[1, "Mind map", 1]] + [[e[0], e[1], e[2] + map_pages] + (e[3:] if len(e) > 3 else []) for e in toc] \
        + bookmarks.toc_entries(document_id, map_pages)
    try:
        out.set_toc([e[:3] for e in new_toc])
    except Exception:  # noqa: BLE001 - bookmarks are a convenience
        pass
    out.set_page_labels([{"startpage": 0, "prefix": "Map ", "style": "D", "firstpagenum": 1},
                         {"startpage": map_pages, "prefix": "", "style": "D", "firstpagenum": 1}])
    data = out.tobytes(garbage=3, deflate=True)
    out.close()
    return data, re.sub(r"\.[^.]+$", "", doc["filename"]) + " - with mind map.pdf"
