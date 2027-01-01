import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { TipsButton } from "./Tips";
import { BookmarkRibbon, Bookmark, BookmarksPanel, PdfMark } from "./Bookmarks";
import { api, Doc, download, InkStroke, normalize, Note, Segment, Workspace } from "../api";
import { useI18n } from "../i18n";
import { DropMessage, DropOverlay, useFileDrop } from "../filedrop";
import { IconChevron, IconClose, IconDoc, IconDownload, IconGear, IconHighlight, IconPlus, IconSearch, IconShare, IconUnderline, Logo } from "../icons";
import type { View } from "../App";
import PdfView, { colorOf, PenMode } from "./PdfView";
import { StickyNote, stickyAnchor } from "./Sticky";
import TextView from "./TextView";
import NotesPanel, { NoteCard, NoteChip } from "./NotesPanel";
import { MarginRail } from "./Margin";
import { history, notesApi } from "../undo";
import { useTapGestures } from "../gestures";
import { NeedsSearchModel } from "./ModelPrompt";
import { onlineStatus, OnlineProblem, OnlineStatus } from "./OnlineAI";
import AssistantPanel from "./AssistantPanel";
import InstructionsDialog from "./InstructionsDialog";
import { MindMapView, MindNode, Question, QuizView } from "./Tools";
import { HelpButton } from "./Tour";
import { ExportDialog } from "./PackageExport";
import { showError, showNotice } from "./Feedback";
import { NetBadge, openRequest } from "./Notify";
import { TEXTBOX_STYLE, TextBox, textBoxRect } from "./TextBox";

import { ActionButton } from "./ActionButton";
export type Selection = { page: number; rects: number[][]; quote: string; segment_id: string | null; start: number | null;
  end: number | null; x: number; y: number };
export type NotesView = "split" | "margin" | "page";
export type Jump = { page?: number; box?: number[]; segment_id?: string; ts: number };
type OutlineItem = { level: number; label: string; title: string; page: number; segment_ids: string[]; approx?: boolean };
type Translation = { text: string; translation: string; glossary: boolean; note: string; source: string; target: string };

const COLORS = ["yellow", "green", "blue", "pink", "orange"];

/** Document types GrepLens can read (file browser and drag and drop). */
const DOC_TYPES = ".pdf,.docx,.xlsx,.xlsm,.pptx,.txt,.md,.csv";

export default function WorkspaceView({ id, go }: { id: string; go: (v: View) => void }) {
  const { t, lang, setLang } = useI18n();
  const [ws, setWs] = useState<Workspace | null>(null);
  const [sharing, setSharing] = useState(false);
  const [online, setOnline] = useState<OnlineStatus | null>(null);
  useEffect(() => { onlineStatus(true).then(setOnline).catch(() => {}); }, []);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [docId, setDocId] = useState<string | null>(null);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [sel, setSel] = useState<Selection | null>(null);
  const [tool, setTool] = useState<"highlight" | "underline">("highlight");
  const [color, setColor] = useState("yellow");
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [tr, setTr] = useState<{ x: number; y: number; data: Translation | null; error?: string } | null>(null);
  const [jump, setJump] = useState<Jump | null>(null);
  const [pageInfo, setPageInfo] = useState<[number, number]>([1, 0]);
  const [askPrefill, setAskPrefill] = useState<{ text: string; ts: number } | null>(null);
  const [search, setSearch] = useState("");
  const [hits, setHits] = useState<{ q: string; list: Segment[]; i: number }>({ q: "", list: [], i: 0 });
  const [docMenu, setDocMenu] = useState(false);
  const [removing, setRemoving] = useState<{ doc: Doc; counts: Record<string, number> } | null>(null);
  const [penOn, setPenOn] = useState(false);
  const [penColor, setPenColor] = useState("#D92D20");
  const [pending, setPendingRaw] = useState<Record<number, InkStroke[]>>({});
  // the strokes drawn since the Pen tool was opened can be undone and redone one by one
  const penPast = useRef<Record<number, InkStroke[]>[]>([]);
  const penFuture = useRef<Record<number, InkStroke[]>[]>([]);
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const setPending = useCallback((next: Record<number, InkStroke[]>) => {
    penPast.current.push(pendingRef.current); penFuture.current = []; setPendingRaw(next);
  }, []);
  const [view, setViewState] = useState<NotesView>("split");
  const [compact, setCompact] = useState(() => window.innerWidth < 1100);
  const [drawer, setDrawer] = useState<"notes" | "assist" | null>(null);
  const [penMode, setPenModeState] = useState<PenMode>("draw");
  const setPenMode = (m: PenMode) => { setPenModeState(m); api.patch("/api/settings", { pen_mode: m }).catch(() => {}); };
  const [penAsTouch, setPenAsTouch] = useState(false);
  const [placing, setPlacing] = useState(false); // waiting for a tap on the page to drop a new sticky note
  const [placingBox, setPlacingBox] = useState(false); // waiting for a tap on the page to place a new text box
  const [newBox, setNewBox] = useState<string | null>(null); // a text box just placed opens for typing
  const [dock, setDock] = useState(() => { try { return Number(localStorage.getItem("gl-dock")) || 0.42; } catch { return 0.42; } });
  const [, setTick] = useState(0);
  useEffect(() => history.subscribe(() => setTick((x) => x + 1)), []);
  useEffect(() => {
    api.get<{ view?: NotesView; pen_mode?: PenMode; pen_as_touch?: boolean }>("/api/settings").then((st) => {
      if (st.view) setViewState(st.view);
      if (st.pen_mode) setPenModeState(st.pen_mode);
      setPenAsTouch(!!st.pen_as_touch);
    }).catch(() => {});
  }, []);
  useEffect(() => {
    const onResize = () => setCompact(window.innerWidth < 1100);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  useEffect(() => { try { localStorage.setItem("gl-dock", String(dock)); } catch { /* storage may be unavailable */ } }, [dock]);
  const setView = (v: NotesView) => { setViewState(v); setDrawer(null); api.patch("/api/settings", { view: v }).catch(() => {}); };
  const [outline, setOutline] = useState<OutlineItem[] | null>(null);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<"outline" | "bookmarks">("outline");
  const [marks, setMarks] = useState<{ mine: Bookmark[]; pdf: PdfMark[] }>({ mine: [], pdf: [] });
  const [sectionRequest, setSectionRequest] = useState<{ segment_ids: string[]; title: string; ts: number } | null>(null);
  const [mindMap, setMindMap] = useState<MindNode | null>(null);
  const [quiz, setQuiz] = useState<Question[] | null>(null);
  const [openNote, setOpenNote] = useState<string | null>(null); // a note found by workspace search, opened once its document loads
  const [showInstructions, setShowInstructions] = useState(false);
  const [pendingJump, setPendingJump] = useState<{ doc: string; segment_id: string | null; page?: number } | null>(null);
  const handleSelect = useCallback((s: Selection | null) => { setSel(s); setMenu(null); }, []);
  const fileRef = useRef<HTMLInputElement>(null);
  const revRef = useRef<HTMLInputElement>(null);
  const doc = docs.find((d) => d.id === docId) ?? null;

  const loadWs = useCallback(() => api.get<Workspace & { documents: Doc[] }>(`/api/workspaces/${id}`).then((w) => {
    setWs(w); setDocs(w.documents);
    const asked = openRequest.doc && w.documents.some((d) => d.id === openRequest.doc) ? openRequest.doc : null;
    openRequest.doc = null; // a notification's Open: show that document
    setDocId((cur) => asked ?? (cur && w.documents.some((d) => d.id === cur) ? cur : w.documents[w.documents.length - 1]?.id ?? null));
  }), [id]);
  useEffect(() => {
    const show = (e: Event) => { const d = (e as CustomEvent<string | null>).detail; if (d && docs.some((x) => x.id === d)) { openRequest.doc = null; setDocId(d); } };
    window.addEventListener("gl-open-doc", show);
    return () => window.removeEventListener("gl-open-doc", show);
  }, [docs]);
  useEffect(() => { void loadWs(); }, [loadWs]);

  // follow import progress until the document is ready
  useEffect(() => {
    if (!docs.some((d) => d.status !== "ready" && d.status !== "error")) return;
    const timer = setInterval(loadWs, 1500);
    return () => clearInterval(timer);
  }, [docs, loadWs]);

  const loadNotes = useCallback(async () => {
    if (docId) setNotes(await api.get<Note[]>(`/api/documents/${docId}/notes`));
  }, [docId]);
  useEffect(() => {
    setSel(null); setActive(null); setSegments([]); setNotes([]); setOutline(null); setOutlineOpen(false); history.clear();
    if (doc?.status === "ready") { void api.get<Segment[]>(`/api/documents/${doc.id}/segments`).then(setSegments); void loadNotes(); }
  }, [docId, doc?.status, loadNotes]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const n = openNote ? notes.find((x) => x.id === openNote) : null;
    if (n && segments.length) { setOpenNote(null); setTimeout(() => jumpToNote(n), 300); }
  }, [notes, segments, openNote]); // eslint-disable-line react-hooks/exhaustive-deps
  // redaction marks are drawn on the page but are not notes
  const noteList = useMemo(() => notes.filter((n) => n.mark !== "redact"), [notes]);
  const redactCount = notes.length - noteList.length;
  const numbers = useMemo(() => Object.fromEntries(noteList.map((n, i) => [n.id, i + 1])), [noteList]);
  const loadMarks = useCallback(async () => {
    if (doc?.status === "ready") setMarks(await api.get<{ mine: Bookmark[]; pdf: PdfMark[] }>(`/api/documents/${doc.id}/bookmarks`));
  }, [doc?.id, doc?.status]);
  useEffect(() => { setMarks({ mine: [], pdf: [] }); void loadMarks(); }, [loadMarks]);
  const openBookmarks = () => { setDrawerTab("bookmarks"); setOutlineOpen(true); };
  const openOutline = async () => {
    setDrawerTab("outline");
    setOutlineOpen(!outlineOpen || drawerTab !== "outline");
    if (!outline && doc) setOutline(await api.get<OutlineItem[]>(`/api/documents/${doc.id}/outline`));
  };
  const clickMark = async (nid: string) => {
    const n = notes.find((x) => x.id === nid);
    if (n?.mark === "redact") { await notesApi.remove(n); void loadNotes(); } else setActive(nid);
  };

  const segmentFor = (s: Selection): Segment | undefined => {
    if (s.segment_id) return segments.find((x) => x.id === s.segment_id);
    const q = normalize(s.quote);
    const onPage = segments.filter((x) => x.page === s.page);
    return onPage.find((x) => normalize(x.text).includes(q)) ?? onPage.find((x) => q.includes(normalize(x.text).slice(0, 40)));
  };

  const createNote = async (mark: "highlight" | "underline" | "redact" | null, extra: Partial<Note> = {}, from: Selection | null = sel) => {
    const sel = from;
    if (!sel || !doc) return;
    const seg = segmentFor(sel);
    const note = await notesApi.create({
      document_id: doc.id, mark, color: mark && mark !== "redact" ? color : null, page: sel.page, rects: sel.rects, quote: sel.quote,
      segment_id: seg?.id ?? null, start_offset: sel.start, end_offset: sel.end, body: "", category: mark ? null : "query",
      location: seg?.location ?? (sel.page ? `Page ${sel.page}` : null), ...extra,
    });
    window.getSelection()?.removeAllRanges();
    setSel(null); setMenu(null);
    await loadNotes();
    if (mark !== "redact") setActive(note.id);
  };

  const addStroke = useCallback((page: number, stroke: InkStroke) => {
    const p = pendingRef.current;
    setPending({ ...p, [page]: [...(p[page] ?? []), stroke] });
  }, [setPending]);
  const undoStroke = () => {
    const prev = penPast.current.pop();
    if (prev) { penFuture.current.push(pendingRef.current); setPendingRaw(prev); }
  };
  const redoStroke = () => {
    const next = penFuture.current.pop();
    if (next) { penPast.current.push(pendingRef.current); setPendingRaw(next); }
  };
  // a scratch-out or the pen's eraser: drop the strokes it touched (each erase is one undo step)
  const eraseInk = useCallback(async (page: number, pendingHits: number[], saved: { note: Note; strokes: number[] }[]) => {
    if (pendingHits.length) {
      const p = pendingRef.current;
      setPending({ ...p, [page]: (p[page] ?? []).filter((_, i) => !pendingHits.includes(i)) });
    }
    for (const { note, strokes } of saved) {
      const keep = (note.ink ?? []).filter((_, i) => !strokes.includes(i));
      if (keep.length) await notesApi.patch(note, { ink: keep });
      else await notesApi.remove(note);
    }
    if (saved.length) void loadNotes();
  }, [setPending, loadNotes]);
  const undo = useCallback(async () => {
    if (penPast.current.length) { undoStroke(); return; }
    if (await history.undo()) void loadNotes();
  }, [penOn, loadNotes]); // eslint-disable-line react-hooks/exhaustive-deps
  const redo = useCallback(async () => {
    if (penFuture.current.length) { redoStroke(); return; }
    if (await history.redo()) void loadNotes();
  }, [penOn, loadNotes]); // eslint-disable-line react-hooks/exhaustive-deps
  // Ctrl+Z / Ctrl+Y (and Ctrl+Shift+Z); text boxes keep their own typing undo
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const el = e.target as HTMLElement;
      if (el.closest("textarea, input:not([type=checkbox]):not([type=radio]), [contenteditable=true]")) return;
      const key = e.key.toLowerCase();
      if (key === "z" && !e.shiftKey) { e.preventDefault(); void undo(); }
      else if (key === "y" || (key === "z" && e.shiftKey)) { e.preventDefault(); void redo(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);
  const docPaneRef = useRef<HTMLElement | null>(null);
  // the document toolbar slides away while scrolling down and comes back on scrolling up, at the top edge, or from its handle
  const [barHidden, setBarHidden] = useState(false);
  useEffect(() => {
    const el = docPaneRef.current;
    setBarHidden(false);
    if (!el) return;
    el.scrollTop = 0; // another document starts at its first page (the old scroll position would land on blank space)
    let last = el.scrollTop;
    const onScroll = () => {
      const top = el.scrollTop, delta = top - last;
      if (top < 80) setBarHidden(false);
      else if (delta > 8) setBarHidden(true);
      else if (delta < -8) setBarHidden(false);
      if (Math.abs(delta) > 8 || top < 80) last = top;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [docId]);
  const getDocPane = useCallback(() => docPaneRef.current, []);
  useTapGestures(getDocPane, undo, redo);
  // save the strokes drawn so far as ink notes (one per page)
  const commitInk = async () => {
    const all = pendingRef.current;
    setPendingRaw({}); penPast.current = []; penFuture.current = [];
    if (doc) {
      for (const [page, strokes] of Object.entries(all)) {
        if (!strokes.length) continue;
        const ys = strokes.flatMap((st) => st.points.map((pt) => pt[1]));
        const near = segments.filter((x) => x.page === Number(page) && x.bbox?.length)
          .sort((a, b) => Math.abs(a.bbox[1] - Math.min(...ys)) - Math.abs(b.bbox[1] - Math.min(...ys)))[0];
        await notesApi.create({ document_id: doc.id, mark: "ink", page: Number(page), ink: strokes, quote: "",
          body: "", segment_id: near?.id ?? null, location: near?.location ?? `Page ${page}` });
      }
      await loadNotes();
    }
  };
  const finishPen = async () => { await commitInk(); setPenOn(false); };
  // a pen used without the Pen tool: its ink is saved a moment after the last stroke
  useEffect(() => {
    if (penOn || !Object.values(pending).some((x) => x.length)) return;
    const timer = setTimeout(commitInk, 3000); // long enough for the second half of an X
    return () => clearTimeout(timer);
  }, [pending, penOn]); // eslint-disable-line react-hooks/exhaustive-deps

  const translate = async (s: Selection) => {
    const seg = segmentFor(s);
    setTr({ x: s.x, y: s.y, data: null });
    try {
      const data = await api.post<Translation>("/api/translate", { text: s.quote, context: seg?.text ?? "", document_id: doc?.id });
      setTr({ x: s.x, y: s.y, data });
    } catch (e) { setTr({ x: s.x, y: s.y, data: null, error: String(e) }); }
  };

  const jumpToSegment = (segmentId: string | null, page?: number) => {
    const seg = segments.find((s) => s.id === segmentId);
    if (seg) setJump({ page: seg.page, box: seg.bbox?.length ? seg.bbox : undefined, segment_id: seg.id, ts: Date.now() });
    else if (page) setJump({ page, ts: Date.now() });
  };
  // citations from the Create panel can point to another document: open it, then jump
  const jumpToDoc = (documentId: string, segmentId: string | null, page?: number) => {
    if (documentId === docId) jumpToSegment(segmentId, page);
    else { setPendingJump({ doc: documentId, segment_id: segmentId, page }); setDocId(documentId); }
  };
  useEffect(() => {
    if (pendingJump && pendingJump.doc === docId && segments.length) {
      jumpToSegment(pendingJump.segment_id, pendingJump.page);
      setPendingJump(null);
    }
  }, [pendingJump, docId, segments]); // eslint-disable-line react-hooks/exhaustive-deps
  const jumpToNote = (n: Note) => {
    setActive(n.id);
    if (n.ink?.length && n.page) {
      const xs = n.ink.flatMap((st) => st.points.map((p) => p[0])), ys = n.ink.flatMap((st) => st.points.map((p) => p[1]));
      setJump({ page: n.page, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], ts: Date.now() });
    } else if (n.rects?.length && n.page) {
      const r = n.rects[0];
      setJump({ page: n.page, box: [r[0], r[1], r[0] + r[2], r[1] + r[3]], ts: Date.now() });
    } else jumpToSegment(n.segment_id, n.page ?? undefined);
  };

  const runSearch = () => {
    const q = normalize(search);
    if (!q) return;
    const same = q === hits.q;
    const list = same ? hits.list : segments.filter((x) => normalize(x.text).includes(q));
    const i = same && list.length ? (hits.i + 1) % list.length : 0;
    setHits({ q, list, i });
    if (list[i]) jumpToSegment(list[i].id);
  };

  const upload = async (file: File, revisionOf?: string) => {
    try {
      const d = await api.upload<Doc>(`/api/workspaces/${id}/documents`, file, revisionOf ? { revision_of: revisionOf } : {});
      await loadWs();
      setDocId(d.id);
    } catch (e) {
      showError(e);  // a protected file is explained in a notice; other problems show their number
    }
  };

  // drag and drop: anywhere in the workspace adds documents; the "Add revised version" button adds a revision
  const docDrop = useFileDrop(DOC_TYPES, async (files) => { for (const f of files) await upload(f); }, { multiple: true });
  const revDrop = useFileDrop(DOC_TYPES, ([f]) => { if (doc) void upload(f, doc.id); }, { disabled: !doc });

  const onPage = useCallback((n: number, total: number) => setPageInfo([n, total]), []);
  // keep the selection toolbar fully on screen, whatever its width (language, touch sizes)
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [toolbarPos, setToolbarPos] = useState<{ left: number; top: number; visibility?: "hidden" } | null>(null);
  useLayoutEffect(() => {
    if (!sel) { setToolbarPos(null); return; }
    const w = toolbarRef.current?.offsetWidth ?? 460;
    const h = toolbarRef.current?.offsetHeight ?? 44;
    setToolbarPos({ left: Math.max(8, Math.min(window.innerWidth - w - 8, sel.x - w / 2)),
      top: sel.y - h - 12 > 8 ? sel.y - h - 12 : sel.y + 28 });
  }, [sel, lang]);

  // ---------- where notes are shown: split panels, margin beside the page, or on the page itself
  const anchorY = (n: Note) => n.rects?.length ? n.rects[0][1]
    : n.ink?.length ? Math.min(...n.ink.flatMap((st) => st.points.map((pt) => pt[1])))
    : n.sticky ? n.sticky.y
    : (segments.find((x) => x.id === n.segment_id)?.bbox?.[1] ?? 0.03);
  const fullCard = (n: Note) => <NoteCard note={n} number={numbers[n.id]} active onActive={() => {}} reload={loadNotes} onClose={() => setActive(null)} />;
  const railItem = (n: Note) => active === n.id ? fullCard(n) : <NoteChip note={n} number={numbers[n.id]} onActive={() => setActive(n.id)} />;
  const pdfMargin = view === "margin" ? (page: number, h: number) => (
    <MarginRail height={h} items={noteList.filter((n) => n.page === page).map((n) => ({ id: n.id, y: anchorY(n) * h }))}
      render={(nid: string) => { const n = noteList.find((x) => x.id === nid); return n ? railItem(n) : null; }} />) : undefined;
  const pdfOverlay = (page: number, h: number, w: number) => (
    <>
      <BookmarkRibbon marks={marks.mine.filter((b) => b.page === page)} onOpen={openBookmarks} />
      {noteList.filter((n) => n.page === page && n.mark === "textbox" && n.rects?.length).map((n) => (
        <TextBox key={n.id} note={n} pageW={w} pageH={h} active={active === n.id} penOn={penOn} startEditing={newBox === n.id}
          onActive={(on) => { setActive(on ? n.id : null); if (!on && newBox === n.id) setNewBox(null); }} reload={loadNotes} />
      ))}
      {placingBox && (
        <div className="place-layer" title={t("tbPlace")} onClick={async (e) => {
          e.stopPropagation();
          const r = e.currentTarget.getBoundingClientRect();
          const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
          setPlacingBox(false);
          if (!doc) return;
          const near = segments.filter((sg) => sg.page === page && sg.bbox?.length)
            .sort((a, b) => Math.abs(a.bbox[1] - y) - Math.abs(b.bbox[1] - y))[0];
          const rect = [Math.min(0.65, Math.max(0, x)), Math.min(0.95, Math.max(0, y)), 0.35, 0.04].map((v) => Math.round(v * 10000) / 10000);
          const n = await notesApi.create({ document_id: doc.id, page, mark: "textbox", rects: [rect], body: "", category: "info",
            style: TEXTBOX_STYLE, segment_id: near?.id ?? null, location: near?.location ?? `Page ${page}` });
          setNewBox(n.id);
          await loadNotes(); setActive(n.id);
        }} />
      )}
      {view === "page" && noteList.filter((n) => n.page === page && n.mark !== "textbox").map((n) => (
        <StickyNote key={n.id} note={n} number={numbers[n.id]} pageW={w} pageH={h} anchor={stickyAnchor(n, anchorY(n))}
          active={active === n.id} reload={loadNotes} onOpen={() => setActive(n.id)} onClose={() => setActive(null)}
          onMore={() => { setActive(n.id); setDrawer("notes"); }} />
      ))}
      {placing && (
        <div className="place-layer" title={t("placeSticky")} onClick={async (e) => {
          e.stopPropagation();
          const r = e.currentTarget.getBoundingClientRect();
          const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
          setPlacing(false);
          if (!doc) return;
          const near = segments.filter((sg) => sg.page === page && sg.bbox?.length)
            .sort((a, b) => Math.abs(a.bbox[1] - y) - Math.abs(b.bbox[1] - y))[0];
          const n = await notesApi.create({ document_id: doc.id, page, body: "", category: "info", segment_id: near?.id ?? null,
            location: near?.location ?? `Page ${page}`, sticky: { x, y, open: true } });
          await loadNotes(); setActive(n.id);
        }} />
      )}
    </>
  );
  // a note placed on its page as a text box: a standalone note becomes the box; a note on a highlight keeps its highlight
  useEffect(() => {
    const toBox = async (e: Event) => {
      const n = (e as CustomEvent<Note>).detail;
      if (docs.find((d) => d.id === n.document_id)?.kind !== "pdf" || !n.page) {
        showNotice({ message: t("tbPdfOnly"), notice: true });
        return;
      }
      const rect = textBoxRect(n);
      let id = n.id;
      if (!n.mark && !n.quote && !n.rects?.length) {
        await notesApi.patch(n, { mark: "textbox", rects: [rect], sticky: null, style: TEXTBOX_STYLE });
      } else {
        const c = await notesApi.create({ document_id: n.document_id, page: n.page, mark: "textbox", rects: [rect], body: n.body ?? "",
          handwriting: n.handwriting ?? [], handwriting_text: n.handwriting_text ?? "", handwriting_lang: n.handwriting_lang ?? "",
          style: TEXTBOX_STYLE, category: n.category, segment_id: n.segment_id, location: n.location });
        id = c.id;
      }
      setDocId(n.document_id);
      await loadNotes();
      setActive(id);
      setJump({ page: n.page, box: [rect[0], rect[1], rect[0] + rect[2], rect[1] + rect[3]], ts: Date.now() });
    };
    window.addEventListener("gl-textbox", toBox);
    return () => window.removeEventListener("gl-textbox", toBox);
  }, [docs, loadNotes, t]);
  const setAllStickies = async (open: boolean) => {
    for (const n of noteList) {
      if (!n.page || !!n.sticky?.open === open) continue;
      const a = stickyAnchor(n, anchorY(n));
      await api.patch(`/api/notes/${n.id}`, { sticky: { x: n.sticky?.x ?? Math.min(a.x + 0.02, 0.7), y: n.sticky?.y ?? a.y + 0.02, open } });
    }
    if (!open) setActive(null);
    void loadNotes();
  };
  const textMargin = view === "margin" ? (segId: string) => {
    const list = noteList.filter((n) => n.segment_id === segId);
    return <div className="margin-col">{list.map((n) => <div key={n.id}>{railItem(n)}</div>)}</div>;
  } : undefined;
  const textOverlay = view === "page" ? (segId: string) => {
    const n = noteList.find((x) => x.id === active && x.segment_id === segId);
    return n ? <div className="page-pop inline">{fullCard(n)}</div> : null;
  } : undefined;
  const notesPanel = (cls: string, inDrawer = false) => (
    <NotesPanel className={cls} workspaceId={id} documentId={docId ?? undefined}
            onOpenNote={(n) => { setOpenNote(n.id); if (n.document_id !== docId) setDocId(n.document_id); else { const x = notes.find((y) => y.id === n.id); if (x) jumpToNote(x); } }}
            notes={noteList} numbers={numbers} active={active} onActive={setActive} onJump={(n) => { if (inDrawer) setDrawer(null); jumpToNote(n); }} reload={loadNotes}
            onAdd={doc?.status === "ready" ? async () => {
              const page = doc.kind === "pdf" ? pageInfo[0] : 1;
              const near = segments.find((x) => x.page === page);
              const n = await notesApi.create({ document_id: doc.id, page, category: "info", body: "",
                segment_id: near?.id ?? null, location: near?.location ?? `Page ${page}` });
              await loadNotes(); setActive(n.id);
            } : undefined} />
  );
  const assistant = (cls: string, notesTab?: React.ReactNode) => (
    <AssistantPanel className={cls} notesTab={notesTab} doc={doc} workspace={ws} segments={segments} notes={notes} activeNote={active}
            onJump={jumpToSegment} reloadNotes={loadNotes} prefill={askPrefill}
            page={doc?.kind === "pdf" ? pageInfo[0] : 1} sectionRequest={sectionRequest} redactCount={redactCount}
            onOpenMindMap={setMindMap} onOpenQuiz={setQuiz} onJumpDoc={jumpToDoc} />
  );
  const startDockDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const main = e.currentTarget.parentElement!;
    const box = main.getBoundingClientRect();
    const y0 = e.clientY, f0 = dock;
    let moved = false;
    e.currentTarget.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      if (Math.abs(ev.clientY - y0) > 6) moved = true;
      if (moved) setDock(Math.min(0.8, Math.max(0.06, (box.bottom - ev.clientY) / box.height)));
    };
    const up = () => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up);
      if (!moved) setDock(f0 < 0.12 ? 0.42 : 0.06); // a tap folds or opens the panel
    };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
  };
  const docPane = (
        <section ref={docPaneRef} className="doc-pane" aria-label="Document">
          {doc?.status === "ready" && ( // always in place (no layout shift); active only while the toolbar is hidden
            <div className={`bar-reveal ${barHidden ? "on" : ""}`} onPointerEnter={(e) => { if (barHidden && !e.buttons) setBarHidden(false); }}>
              {barHidden && <button className="bar-handle" onClick={() => setBarHidden(false)} aria-label={t("showToolbar")} title={t("showToolbar")}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
              </button>}
            </div>
          )}
          {doc?.status === "ready" && (
            <div className={`doc-toolbar ${barHidden && !outlineOpen ? (penOn ? "mini" : "hidden") : ""}`} aria-hidden={barHidden && !penOn && !outlineOpen}>
              <ActionButton data-tip="outline" className={`btn ${outlineOpen ? "soft" : ""}`} aria-expanded={outlineOpen} onClick={openOutline}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" /></svg>
                {t("outline")}</ActionButton>
              {doc.kind === "pdf" && <span>{t("page")} <strong>{pageInfo[0]}</strong> / {pageInfo[1] || doc.pages}</span>}
              {doc.kind === "pdf" && !penOn && (
                <button data-tip="bookmarks" className={`btn ${outlineOpen && drawerTab === "bookmarks" ? "soft" : ""}`} onClick={openBookmarks} title={t("bmTitle")}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" /></svg>
                  {t("bmTitle")}{marks.mine.length ? ` (${marks.mine.length})` : ""}</button>
              )}
              {doc.kind === "pdf" && !penOn && (
                <button className="btn" data-tour="pen" onClick={() => { setPenOn(true); setSel(null); }} title={t("penHint")}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>
                  {t("penTool")}</button>
              )}
              {doc.kind === "pdf" && !penOn && (
                <button data-tip="textbox" className={`btn ${placingBox ? "soft" : ""}`} onClick={() => { setPlacingBox(!placingBox); setPlacing(false); }} title={t("tbPlace")}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 7V4h16v3M9 20h6M12 4v16" /></svg>
                  {t("tbAdd")}</button>
              )}
              {penOn && (
                <div className="pen-bar" role="group" aria-label={t("penTool")} title={t("penHint")}>
                  {["#D92D20", "#1D4F91", "#17202B", "#1F6B3A"].map((c) => (
                    <button key={c} className={`pen-dot ${penColor === c ? "on" : ""}`} style={{ background: c }}
                      aria-label={`${t("penColor")} ${c}`} aria-pressed={penColor === c} onClick={() => setPenColor(c)} />
                  ))}
                  <button className="btn small" onClick={undoStroke}>{t("penUndo")}</button>
                  <ActionButton className="btn small primary" onClick={finishPen}>{t("penDone")}</ActionButton>
                </div>
              )}
              <button className="btn icon-only" data-tour="undo" aria-label={t("undo")} title={`${t("undo")} (Ctrl+Z)`} disabled={!(penOn ? penPast.current.length : history.canUndo())}
                onClick={undo}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></svg></button>
              <button className="btn icon-only" aria-label={t("redo")} title={`${t("redo")} (Ctrl+Y)`} disabled={!(penOn ? penFuture.current.length : history.canRedo())}
                onClick={redo}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 14 5-5-5-5" /><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" /></svg></button>
              <select data-tour="view" className="input view-pick" value={view} aria-label={t("notesView")} title={t("notesView")}
                onChange={(e) => setView(e.target.value as NotesView)}>
                <option value="split">{t("viewSplit")}</option>
                <option value="margin">{t("viewMargin")}</option>
                <option value="page">{t("viewPage")}</option>
              </select>
              {doc.kind === "pdf" && !penOn && (
                <select data-tour="pen-mode" className="input view-pick" value={penMode} aria-label={t("penMode")} title={t("penModeHint")}
                  onChange={(e) => setPenMode(e.target.value as PenMode)}>
                  <option value="draw">{t("penDraws")}</option>
                  <option value="highlight">{t("penHighlights")}</option>
                  <option value="select">{t("penSelects")}</option>
                </select>)}
              {view === "page" && doc.kind === "pdf" && (
                <>
                  <button className={`btn ${placing ? "soft" : ""}`} onClick={() => setPlacing(!placing)} title={t("placeSticky")}>{t("addSticky")}</button>
                  <ActionButton className="btn" onClick={() => setAllStickies(!noteList.some((n) => n.sticky?.open))}>
                    {noteList.some((n) => n.sticky?.open) ? t("hideStickies") : t("showStickies")}</ActionButton>
                </>)}
              {view !== "split" && <button className={`btn ${drawer === "notes" ? "soft" : ""}`} onClick={() => setDrawer(drawer === "notes" ? null : "notes")}>
                {t("notes")} · {noteList.length}</button>}
              {compact && view !== "split" && <button className={`btn ${drawer === "assist" ? "soft" : ""}`} onClick={() => setDrawer(drawer === "assist" ? null : "assist")}>
                {t("assistant")}</button>}
              <span className="grow" />
              <label className="search-box"><IconSearch /><span className="sr">{t("searchDoc")}</span>
                <input placeholder={t("searchDoc")} value={search} onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && runSearch()} />
                {hits.list.length > 0 && <span className="muted small">{hits.i + 1}/{hits.list.length}</span>}
              </label>
            </div>
          )}
          {outlineOpen && doc?.status === "ready" && (
            <div className="outline-drawer" role="navigation" aria-label={t("outline")}>
              <div className="row" style={{ justifyContent: "space-between" }}>
                <div className="seg" role="tablist">
                  <button role="tab" aria-selected={drawerTab === "outline"} className={drawerTab === "outline" ? "on" : ""}
                    onClick={() => { setDrawerTab("outline"); if (!outline && doc) void api.get<OutlineItem[]>(`/api/documents/${doc.id}/outline`).then(setOutline); }}>{t("outline")}</button>
                  {doc.kind === "pdf" && <button role="tab" aria-selected={drawerTab === "bookmarks"} className={drawerTab === "bookmarks" ? "on" : ""}
                    onClick={() => setDrawerTab("bookmarks")}>{t("bmTitle")}</button>}
                </div>
                <button className="icon-btn" aria-label={t("close")} onClick={() => setOutlineOpen(false)}><IconClose /></button>
              </div>
              {drawerTab === "bookmarks" && doc.kind === "pdf" ? (
                <BookmarksPanel docId={doc.id} page={pageInfo[0] || 1} mine={marks.mine} pdf={marks.pdf} reload={loadMarks}
                  jump={(p) => jumpToSegment(null, p)} />
              ) : <>
              {!outline && <span className="muted small">…</span>}
              {outline?.length === 0 && <span className="muted small">{t("noOutline")}</span>}
              {outline?.map((o, i) => (
                <div key={i} className="outline-item" style={{ paddingInlineStart: (o.level - 1) * 14 }}>
                  <button className="outline-link" dir="auto" onClick={() => jumpToSegment(o.segment_ids[0] ?? null, o.page)}>
                    <span>{o.label}{o.title ? ` · ${o.title}` : ""}</span><span className="muted small">{o.page}</span></button>
                  {o.segment_ids.length > 0 && (
                    <button className="btn small" title={t("summarizeSection")} onClick={() =>
                      setSectionRequest({ segment_ids: o.segment_ids, title: o.title ? `${o.label} · ${o.title}` : o.label, ts: Date.now() })}>
                      {t("summarizeShort")}</button>)}
                </div>
              ))}
              </>}
            </div>
          )}
          {!doc && <div className="card muted" style={{ maxWidth: 560, marginTop: 40 }}>{t("noDocuments")}</div>}
          {doc?.status === "needs_model" && <NeedsSearchModel onReady={loadWs} />}
          {doc && doc.status !== "ready" && doc.status !== "needs_model" && (
            <div className="card col" style={{ width: "100%", maxWidth: 560, marginTop: 40 }}>
              <strong>{doc.status === "error" ? t("fileCantOpen") : t("preparing")}</strong>
              {doc.status !== "error" && <div className="bar"><div style={{ width: `${doc.progress * 100}%` }} /></div>}
              <span className="muted small">{doc.message}</span>
              {doc.status === "error" && (
                <div className="row" style={{ justifyContent: "flex-end" }}>
                  <ActionButton className="btn" onClick={async () => { await api.del(`/api/documents/${doc.id}`); await loadWs(); }}>{t("removeDoc")}</ActionButton>
                </div>
              )}
            </div>
          )}
          {doc?.status === "ready" && doc.kind === "pdf" && (
            <PdfView key={doc.id} url={`/api/documents/${doc.id}/file`} notes={notes} numbers={numbers} activeNote={active} jump={jump}
              onSelect={handleSelect} onNoteClick={clickMark} onPage={onPage}
              onContext={(s, x, y) => { setSel(s); setMenu({ x, y }); }}
              pen={{ on: penOn, color: penColor, width: 2.5, pending, add: addStroke, erase: eraseInk, mode: penMode, highlightColor: color,
                asTouch: penAsTouch, onHighlight: (s) => createNote("highlight", {}, s) }}
              reserve={view === "margin" ? 330 : 0} renderMargin={pdfMargin} renderOverlay={pdfOverlay} />
          )}
          {doc?.status === "ready" && doc.kind !== "pdf" && (
            <TextView key={doc.id} segments={segments} notes={notes} numbers={numbers} activeNote={active} jump={jump}
              onSelect={handleSelect} onNoteClick={clickMark}
              onContext={(s, x, y) => { setSel(s); setMenu({ x, y }); }} renderMargin={textMargin} renderOverlay={textOverlay} />
          )}
        </section>
  );

  return (
    <div className="app" onClick={() => setDocMenu(false)} {...docDrop.props}>
      <DropOverlay active={docDrop.active} label={t("dropDocuments")} full />
      <DropMessage message={docDrop.message || revDrop.message} />
      <header className="topbar">
        <button className="brand" onClick={() => go({ name: "home" })} aria-label={t("home")}><Logo />GrepLens</button>
        <strong title={t("workspace")} style={{ maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{ws?.name}</strong>
        {online?.source === "online" && ws && (
          <ActionButton data-tour="lock" className={`btn ${ws.local_only ? "soft" : ""} lock-btn`} aria-pressed={!!ws.local_only}
            title={ws.local_only ? t("keptLocalHint") : t("goesOnlineHint", { s: online.provider_name ?? "" })}
            onClick={async () => setWs({ ...ws, ...(await api.patch<Workspace>(`/api/workspaces/${ws.id}`, { local_only: ws.local_only ? 0 : 1 })) })}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <rect x="5" y="11" width="14" height="10" rx="2" />{ws.local_only ? <path d="M8 11V7a4 4 0 0 1 8 0v4" /> : <path d="M8 11V7a4 4 0 0 1 7.5-2" />}</svg>
            {ws.local_only ? t("keptLocal") : t("usesOnline", { s: online.provider_name ?? "" })}</ActionButton>
        )}
        <div style={{ position: "relative" }}>
          <button className="btn soft" data-tour="doc-pick" onClick={(e) => { e.stopPropagation(); setDocMenu(!docMenu); }} disabled={!docs.length}>
            <IconDoc />{doc?.filename ?? t("noDocuments").split(".")[0]}<IconChevron /></button>
          {docMenu && (
            <div className="ctx-menu" style={{ position: "absolute", top: 40, insetInlineStart: 0 }}>
              {docs.map((d) => (
                <div key={d.id} className="doc-menu-row">
                  <button className="grow" onClick={() => setDocId(d.id)}>{d.filename}{d.revision_of ? " ·  rev." : ""}</button>
                  {docs.length > 1 && (
                    <ActionButton className="doc-menu-del" aria-label={`${t("rmDoc")}: ${d.filename}`} title={t("rmDoc")}
                      onClick={async (e) => {
                        e.stopPropagation(); setDocMenu(false);
                        const counts = await api.get<Record<string, number>>(`/api/documents/${d.id}/removal`);
                        setRemoving({ doc: d, counts });
                      }}>
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" /></svg>
                    </ActionButton>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
        <input ref={fileRef} type="file" hidden accept={DOC_TYPES}
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ""; }} />
        <input ref={revRef} type="file" hidden accept={DOC_TYPES}
          onChange={(e) => { const f = e.target.files?.[0]; if (f && doc) void upload(f, doc.id); e.target.value = ""; }} />
        <button className="btn" data-tour="add-doc" title={t("dropOrPick")} onClick={() => fileRef.current?.click()}><IconPlus />{t("addDocument")}</button>
        <button className="btn" data-tip="instructions" onClick={() => setShowInstructions(true)} title={t("instructionsHint")}>{t("instructionsBtn")}</button>
        {doc && <button className={`btn ${revDrop.active ? "drop-active" : ""}`} data-tour="add-rev" title={t("dropRevision")}
          onClick={() => revRef.current?.click()} {...revDrop.props}>{t("addRevision")}</button>}
        <span className="grow" />
        {doc && <button className="btn" data-tour="export" onClick={() => download(`/api/documents/${doc.id}/export.docx`)}><IconDownload />{t("exportWord")}</button>}
        <button className="btn" data-tip="share" onClick={() => setSharing(true)}><IconShare />{t("sharePkg")}</button>
        {sharing && <ExportDialog ids={[id]} names={[ws?.name ?? ""]} onClose={() => setSharing(false)} />}
        <div className="seg" role="group" data-tip="language" aria-label={t("language")}>
          <button className={lang === "en" ? "on" : ""} onClick={() => setLang("en")}>EN</button>
          <button className={lang === "ar" ? "on" : ""} onClick={() => setLang("ar")}>عربي</button>
        </div>
        <NetBadge />
        <TipsButton />
        <HelpButton />
        <button className="icon-btn" data-tip="settings" aria-label={t("settings")} onClick={() => go({ name: "settings", back: { name: "workspace", id } })}><IconGear /></button>
      </header>
      <OnlineProblem />
      {removing && (
        <div className="tour-back" onClick={() => setRemoving(null)}>
          <div className="modal col" role="alertdialog" style={{ maxWidth: 480, gap: 10 }} onClick={(e) => e.stopPropagation()}>
            <h2 style={{ fontSize: 18, margin: 0 }}>{t("rmTitle", { name: removing.doc.filename })}</h2>
            {Object.values(removing.counts).some(Boolean)
              ? <><span>{t("rmWith")}</span><span className="muted">{t("rmCounts", removing.counts)}</span></>
              : <span className="muted">{t("rmNothing")}</span>}
            <span className="small">{t("rmKeep")}</span>
            <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
              <button className="btn" autoFocus onClick={() => setRemoving(null)}>{t("cancel")}</button>
              <ActionButton className="btn danger" onClick={async () => {
                const gone = removing.doc.id;
                setRemoving(null);
                await api.del(`/api/documents/${gone}`);
                if (docId === gone) setDocId(docs.find((d) => d.id !== gone)?.id ?? null);
                await loadWs(); await loadNotes();
              }}>{t("rmDoc")}</ActionButton>
            </div>
          </div>
        </div>
      )}

      <main className={`ws-main view-${view}${compact ? " compact" : ""}`}>
        {compact && view === "split" ? (
          <div className="stack">
            {docPane}
            <div className="dock-handle" role="separator" aria-orientation="horizontal" aria-label={t("dockHandle")} title={t("dockHandle")}
              onPointerDown={startDockDrag}><i /></div>
            <div className="dock-wrap" style={{ height: `${dock * 100}%` }}>
              {assistant("assist-pane dock", notesPanel("notes-pane in-dock"))}
            </div>
          </div>
        ) : (
          <>
            {docPane}
            {view === "split" && notesPanel("notes-pane")}
            {!compact && assistant("assist-pane")}
          </>
        )}
        {drawer && (
          <>
            <div className="drawer-back" onClick={() => setDrawer(null)} />
            <div className="drawer" role="dialog" aria-label={drawer === "notes" ? t("notes") : t("assistant")}>
              <div className="drawer-head"><strong>{drawer === "notes" ? t("notes") : t("assistant")}</strong><span className="grow" />
                <button className="icon-btn" aria-label={t("close")} onClick={() => setDrawer(null)}><IconClose /></button></div>
              {drawer === "notes" ? notesPanel("notes-pane in-drawer", true) : assistant("assist-pane in-drawer")}
            </div>
          </>
        )}
      </main>

      <footer className="statusbar">
        <span>{doc ? `${doc.filename} · ${doc.pages} ${t("page").toLowerCase()}` : ""}</span>
        {doc && doc.ocr_pages > 0 && <span>OCR: {doc.ocr_pages} · GrepAll</span>}
        <span>{noteList.length} {t("notesCount")}</span>
      </footer>

      {sel && !menu && !penOn && (
        <div ref={toolbarRef} className="sel-toolbar" style={toolbarPos ?? { left: 0, top: 0, visibility: "hidden" }} onPointerUp={(e) => e.stopPropagation()}>
          <button className={`tb icon ${tool === "highlight" ? "on" : ""}`} aria-label={t("highlight")} title={t("highlight")}
            onClick={() => { setTool("highlight"); void createNote("highlight"); }}><IconHighlight /></button>
          <button className={`tb icon ${tool === "underline" ? "on" : ""}`} aria-label={t("underline")} title={t("underline")}
            onClick={() => { setTool("underline"); void createNote("underline"); }}><IconUnderline /></button>
          <span className="sep" />
          {COLORS.map((c) => (
            <button key={c} className="dot-btn" aria-label={c} aria-pressed={color === c} onClick={() => setColor(c)}>
              <span style={tool === "underline"
                ? { width: 18, height: 0, borderBottom: `4px solid ${colorOf(c)}`, outline: color === c ? "2px solid #fff" : undefined, outlineOffset: 3 }
                : { width: 18, height: 18, borderRadius: "50%", background: colorOf(c), boxShadow: color === c ? "0 0 0 2px #17202B, 0 0 0 4px #fff" : "none" }} />
            </button>
          ))}
          <span className="sep" />
          <ActionButton className="tb" onClick={() => createNote(null)}>{t("addNote")}</ActionButton>
          <button className="tb" onClick={() => { setAskPrefill({ text: sel.quote, ts: Date.now() }); setSel(null); }}>{t("askAi")}</button>
          <button className="tb accent" onClick={() => { void translate(sel); setSel(null); }}>{t("translate")}</button>
          {doc?.kind === "pdf" && sel.rects.length > 0 && <ActionButton className="tb" title={t("redactHint")} onClick={() => createNote("redact")}>{t("redact")}</ActionButton>}
        </div>
      )}

      {menu && sel && (
        <div className="ctx-menu" style={{ left: Math.min(menu.x, window.innerWidth - 210), top: Math.min(menu.y, window.innerHeight - 220) }}
          onMouseLeave={() => setMenu(null)}>
          <button onClick={() => { void translate(sel); setMenu(null); setSel(null); }}>{t("translate")}</button>
          <ActionButton onClick={() => createNote("highlight")}>{t("highlight")}</ActionButton>
          <ActionButton onClick={() => createNote("underline")}>{t("underline")}</ActionButton>
          <ActionButton onClick={() => createNote(null)}>{t("addNote")}</ActionButton>
          <button onClick={() => { setAskPrefill({ text: sel.quote, ts: Date.now() }); setMenu(null); setSel(null); }}>{t("askAi")}</button>
          <button onClick={() => { void navigator.clipboard?.writeText(sel.quote); setMenu(null); }}>{t("copy")}</button>
          {doc?.kind === "pdf" && sel.rects.length > 0 && <ActionButton onClick={() => createNote("redact")}>{t("redact")}</ActionButton>}
        </div>
      )}

      {showInstructions && <InstructionsDialog workspaceId={id} onClose={() => setShowInstructions(false)} />}
      {mindMap && <MindMapView map={mindMap} onJump={jumpToSegment} onClose={() => setMindMap(null)} />}
      {quiz && <QuizView questions={quiz} onJump={jumpToSegment} onClose={() => setQuiz(null)} />}
      {tr && (
        <div className="popup" role="dialog" aria-label={t("translation")}
          style={{ left: Math.min(window.innerWidth - 336, Math.max(8, tr.x - 160)), top: Math.min(window.innerHeight - 260, tr.y + 16) }}>
          <div className="popup-head">
            <span>{tr.data ? (tr.data.source === "en" ? "English → العربية" : "العربية → English") : t("translation")}</span>
            <button className="icon-btn" aria-label={t("close")} onClick={() => setTr(null)}><IconClose /></button>
          </div>
          <div className="col" style={{ padding: "12px 14px" }}>
            {!tr.data && !tr.error && <span className="muted">…</span>}
            {tr.error && <span className="error-box small">{tr.error}</span>}
            {tr.data && (
              <>
                <span className="muted" dir="auto">{tr.data.text}</span>
                <span dir="auto" lang={tr.data.target} style={{ fontSize: 21, fontWeight: 600 }}>{tr.data.translation}</span>
                {tr.data.glossary && <span className="small" style={{ color: "var(--accent-dark)" }}>{t("glossaryTerm")}</span>}
                {tr.data.note && <span className="muted small" dir="auto">{tr.data.note}</span>}
                <div className="row">
                  <ActionButton className="btn primary small grow" onClick={async () => {
                    if (!doc) return;
                    await notesApi.create({ document_id: doc.id, quote: tr.data!.text, body: `${t("translation")}: ${tr.data!.translation}`,
                      category: "info", page: pageInfo[0] });
                    void loadNotes(); setTr(null);
                  }}>{t("saveAsNote")}</ActionButton>
                  <ActionButton className="btn small" onClick={() => navigator.clipboard?.writeText(tr.data!.translation)}>{t("copy")}</ActionButton>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
