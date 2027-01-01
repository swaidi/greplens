import { useState } from "react";
import { api } from "../api";
import { useI18n } from "../i18n";

import { ActionButton } from "./ActionButton";
export type Bookmark = { id: string; document_id: string; page: number; y: number; title: string; color: string; label: string };
export type PdfMark = { level: number; title: string; page: number };
export const BM_COLORS = ["#0B6576", "#D92D20", "#B54708", "#1F6B3A", "#6941C6"];
export const BM_LABELS = ["bmToDiscuss", "bmPayment", "bmLegal", "bmCheck"] as const;

/** The Bookmarks tab of the outline drawer: the user's bookmarks, then the PDF's own. */
export function BookmarksPanel({ docId, page, mine, pdf, reload, jump }: {
  docId: string; page: number; mine: Bookmark[]; pdf: PdfMark[]; reload: () => void; jump: (page: number) => void;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState<string | null>(null);
  const add = async () => {
    const b = await api.post<Bookmark>("/api/bookmarks", { document_id: docId, page, title: `${t("page")} ${page}` });
    await reload();
    setEditing(b.id);
  };
  const patch = async (b: Bookmark, body: Partial<Bookmark>) => { await api.patch(`/api/bookmarks/${b.id}`, body); reload(); };
  return (
    <div className="col" style={{ gap: 8 }}>
      <ActionButton className="btn" onClick={add}>{t("bmAddPage", { n: page })}</ActionButton>
      {!mine.length && <span className="muted small">{t("bmNone")}</span>}
      {mine.map((b) => (
        <div key={b.id} className="bm-item col" style={{ borderInlineStartColor: b.color }}>
          {editing === b.id ? (
            <div className="col" style={{ gap: 6 }}>
              <input className="input" dir="auto" autoFocus defaultValue={b.title} aria-label={t("bmName")}
                onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== b.title) void patch(b, { title: v }); }} />
              <div className="row wrap" style={{ gap: 4 }}>
                {BM_COLORS.map((c) => <button key={c} className={`pen-dot ${b.color === c ? "on" : ""}`} style={{ background: c, width: 20, height: 20 }}
                  aria-label={`${t("penColor")} ${c}`} aria-pressed={b.color === c} onClick={() => patch(b, { color: c })} />)}
              </div>
              <div className="row wrap" style={{ gap: 4 }}>
                {BM_LABELS.map((k) => <ActionButton key={k} className={`chip ${b.label === t(k) ? "on" : ""}`} style={{ minHeight: 26 }}
                  onClick={() => patch(b, { label: b.label === t(k) ? "" : t(k) })}>{t(k)}</ActionButton>)}
              </div>
              <div className="row" style={{ gap: 6, justifyContent: "flex-end" }}>
                <ActionButton className="btn small" onClick={async () => { await api.del(`/api/bookmarks/${b.id}`); setEditing(null); reload(); }}>{t("delete")}</ActionButton>
                <button className="btn small primary" onClick={() => setEditing(null)}>{t("penDone")}</button>
              </div>
            </div>
          ) : (
            <div className="row" style={{ gap: 6, alignItems: "center" }}>
              <button className="outline-link grow" dir="auto" onClick={() => jump(b.page)}>
                <span>{b.label && <span className="pill bm-label">{b.label}</span>} {b.title}</span>
                <span className="muted small">{b.page}</span></button>
              <button className="icon-btn" aria-label={t("edit")} title={t("edit")} onClick={() => setEditing(b.id)}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>
              </button>
            </div>
          )}
        </div>
      ))}
      {pdf.length > 0 && <strong className="small" style={{ marginTop: 8 }}>{t("bmInPdf")}</strong>}
      {pdf.map((m, i) => (
        <div key={i} className="outline-item" style={{ paddingInlineStart: (m.level - 1) * 14 }}>
          <button className="outline-link" dir="auto" onClick={() => jump(m.page)}><span>{m.title}</span><span className="muted small">{m.page}</span></button>
        </div>
      ))}
    </div>
  );
}

/** A small ribbon at the top corner of a bookmarked page. */
export function BookmarkRibbon({ marks, onOpen }: { marks: Bookmark[]; onOpen: () => void }) {
  if (!marks.length) return null;
  return (
    <button className="bm-ribbon" style={{ background: marks[0].color }} title={marks.map((m) => m.title).join("\n")} aria-label={marks[0].title}
      onClick={(e) => { e.stopPropagation(); onOpen(); }} />
  );
}
