import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, InkStroke, Note, TextStyle } from "../api";
import { useI18n } from "../i18n";
import { notesApi } from "../undo";
import AiAssist from "./AiAssist";
import { HandwritingPad } from "./Handwriting";

import { ActionButton } from "./ActionButton";
/** Text box notes: a transparent box on its page, typed or handwritten, moved and resized on that page only. */
export const TEXTBOX_STYLE: Required<TextStyle> = {
  fs: 12 / 595, font: "sans", bold: false, italic: false, underline: false, strike: false, color: "#1D4F91",
};
export const FONTS: Record<NonNullable<TextStyle["font"]>, string> = {
  sans: "system-ui, 'Segoe UI', 'Noto Sans', 'Noto Sans Arabic', Arial, sans-serif",
  serif: "'Times New Roman', 'Noto Serif', 'Noto Naskh Arabic', Georgia, serif",
  mono: "'Cascadia Mono', 'DejaVu Sans Mono', Consolas, monospace",
};
const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 40, 48];
const COLORS = ["#1D4F91", "#D92D20", "#17202B", "#1F6B3A", "#B54708"];
const A4 = 595; // font sizes are shown in points for an A4-wide page

export const textStyle = (s: TextStyle | undefined) => ({ ...TEXTBOX_STYLE, ...(s ?? {}) });

export function cssFor(style: TextStyle | undefined, pageW: number): React.CSSProperties {
  const s = textStyle(style);
  const deco = [s.underline && "underline", s.strike && "line-through"].filter(Boolean).join(" ");
  return { fontFamily: FONTS[s.font], fontSize: s.fs * pageW, lineHeight: 1.3, fontWeight: s.bold ? 700 : 400,
    fontStyle: s.italic ? "italic" : "normal", textDecoration: deco || "none", color: s.color };
}

function strokesPath(points: number[][], w: number) {
  return points.map((p, i) => `${i ? "L" : "M"}${(p[0] * w).toFixed(1)} ${(p[1] * w).toFixed(1)}`).join(" ");
}

type Props = {
  note: Note; pageW: number; pageH: number; active: boolean; penOn: boolean;
  onActive: (on: boolean) => void; reload: () => void; startEditing?: boolean;
};

export function TextBox({ note, pageW, pageH, active, penOn, onActive, reload, startEditing }: Props) {
  const { t } = useI18n();
  const [r, setR] = useState<number[]>(note.rects?.[0] ?? [0.1, 0.1, 0.3, 0.06]);
  useEffect(() => { if (note.rects?.[0]) setR(note.rects[0]); }, [note.rects]);
  const [editing, setEditing] = useState(!!startEditing);
  const [text, setText] = useState(note.body ?? "");
  useEffect(() => setText(note.body ?? ""), [note.body]);
  const [writing, setWriting] = useState(false);
  const [converting, setConverting] = useState<{ text: string; hint: string } | null>(null);
  const drag = useRef<{ mode: "move" | "size"; x0: number; y0: number; r0: number[]; moved: boolean } | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const style = textStyle(note.style);
  const hasInk = !!note.handwriting?.length && !(note.body ?? "").trim();

  useEffect(() => { if (!active) { setEditing(false); setConverting(null); } }, [active]);
  useEffect(() => { // a tap anywhere else lets go of the box
    if (!active) return;
    const away = (e: PointerEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest(`[data-note="${note.id}"], .tour-back, .ai-menu, .modal`)) return;
      onActive(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [active, note.id, onActive]);
  useLayoutEffect(() => { // the text area grows with the text
    const el = area.current;
    if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; }
  }, [text, editing, style.fs, pageW]);

  const save = (changes: Partial<Note>) => notesApi.patch(note, changes).then(reload);
  const setStyle = (changes: TextStyle) => save({ style: { ...style, ...changes } });
  const commitText = () => { setEditing(false); if (text !== (note.body ?? "")) void save({ body: text }); };

  const down = (mode: "move" | "size") => (e: React.PointerEvent) => {
    if (editing && mode === "move") return;
    e.stopPropagation();
    if (!active) { onActive(true); if (mode === "move") return; }
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { mode, x0: e.clientX, y0: e.clientY, r0: [...r], moved: false };
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = (e.clientX - d.x0) / pageW, dy = (e.clientY - d.y0) / pageH;
    if (Math.abs(e.clientX - d.x0) + Math.abs(e.clientY - d.y0) > 3) d.moved = true;
    if (d.mode === "move") {  // stays inside its own page
      setR([Math.min(1 - d.r0[2], Math.max(0, d.r0[0] + dx)), Math.min(1 - Math.min(d.r0[3], 0.05), Math.max(0, d.r0[1] + dy)), d.r0[2], d.r0[3]]);
    } else {
      setR([d.r0[0], d.r0[1], Math.min(1 - d.r0[0], Math.max(0.05, d.r0[2] + dx)), Math.min(1 - d.r0[1], Math.max(0.02, d.r0[3] + dy))]);
    }
  };
  const up = () => {
    const d = drag.current;
    drag.current = null;
    if (d?.moved) void save({ rects: [r.map((v) => Math.round(v * 10000) / 10000)] });
  };

  const convert = async () => {
    if (note.handwriting_text?.trim()) { setConverting({ text: note.handwriting_text, hint: "" }); return; }
    try {
      const n = await api.post<Note>(`/api/notes/${note.id}/read-handwriting`, { lang: note.handwriting_lang || "" });
      setConverting({ text: n.handwriting_text ?? "", hint: n.handwriting_text ? "" : t("tbNotRead") });
    } catch {
      setConverting({ text: "", hint: t("tbNotRead") });
    }
  };

  const box: React.CSSProperties = { left: r[0] * pageW, top: r[1] * pageH, width: r[2] * pageW, minHeight: r[3] * pageH,
    pointerEvents: penOn ? "none" : "auto" };
  return (
    <div className={`textbox ${active ? "active" : ""} ${editing ? "editing" : ""}`} style={box} data-note={note.id}
      onPointerDown={down("move")} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { drag.current = null; }}
      onDoubleClick={(e) => { e.stopPropagation(); if (!hasInk) setEditing(true); else setWriting(true); }}
      onClick={(e) => e.stopPropagation()}>
      {editing ? (
        <textarea ref={area} dir="auto" className="textbox-input" style={cssFor(style, pageW)} value={text} autoFocus
          placeholder={t("tbPlaceholder")} rows={1} onPointerDown={(e) => e.stopPropagation()}
          onChange={(e) => setText(e.target.value)} onBlur={commitText}
          onKeyDown={(e) => { if (e.key === "Escape") { setText(note.body ?? ""); setEditing(false); } }} />
      ) : hasInk ? (
        <svg className="textbox-ink" width="100%" viewBox={`0 0 ${r[2] * pageW} ${Math.max(...note.handwriting!.flatMap((s) => s.points.map((p) => p[1]))) * r[2] * pageW + 8}`}
          aria-label={note.handwriting_text || t("handwriting")}>
          {note.handwriting!.map((s, i) => <path key={i} d={strokesPath(s.points, r[2] * pageW)} stroke={s.color} strokeWidth={s.width * (r[2] * pageW) / 600 * 1.6}
            fill="none" strokeLinecap="round" strokeLinejoin="round" />)}
        </svg>
      ) : (
        <div dir="auto" className="textbox-text" style={cssFor(style, pageW)}>{note.body || (active ? t("tbPlaceholder") : "")}</div>
      )}
      {active && <span className="textbox-size" aria-label={t("tbResize")} title={t("tbResize")} onPointerDown={down("size")} />}
      {active && (
        <div className={`textbox-bar col ${r[1] < 0.3 ? "below" : ""}`} onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
          <div className="row" style={{ gap: 4, flexWrap: "wrap", alignItems: "center" }}>
            <select className="input tb-select" value={style.font} aria-label={t("tbFont")} title={t("tbFont")}
              onChange={(e) => setStyle({ font: e.target.value as TextStyle["font"] })}>
              <option value="sans">{t("tbSans")}</option><option value="serif">{t("tbSerif")}</option><option value="mono">{t("tbMono")}</option>
            </select>
            <select className="input tb-select" value={Math.round(style.fs * A4)} aria-label={t("tbSize")} title={t("tbSize")}
              onChange={(e) => setStyle({ fs: Number(e.target.value) / A4 })}>
              {SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            {([["bold", "B", t("tbBold")], ["italic", "I", t("tbItalic")], ["underline", "U", t("tbUnderline")], ["strike", "S", t("tbStrike")]] as const).map(([k, label, name]) => (
              <ActionButton key={k} className={`btn small tb-toggle tb-${k} ${style[k] ? "soft" : ""}`} aria-pressed={!!style[k]} aria-label={name} title={name}
                onMouseDown={(e) => e.preventDefault()} onClick={() => setStyle({ [k]: !style[k] })}>{label}</ActionButton>
            ))}
            {COLORS.map((c) => (
              <button key={c} className={`pen-dot ${style.color === c ? "on" : ""}`} style={{ background: c, width: 20, height: 20 }}
                aria-label={`${t("penColor")} ${c}`} aria-pressed={style.color === c} onMouseDown={(e) => e.preventDefault()} onClick={() => setStyle({ color: c })} />
            ))}
          </div>
          <div className="row" style={{ gap: 4, flexWrap: "wrap", alignItems: "center" }}>
            {!hasInk && !editing && <button className="btn small" onClick={() => setEditing(true)}>{t("tbType")}</button>}
            <button className="btn small" onClick={() => setWriting(true)}>{hasInk ? t("tbEditHandwriting") : t("tbWrite")}</button>
            {hasInk && <ActionButton className="btn small" onClick={convert}>{t("tbConvert")}</ActionButton>}
            <ActionButton className="btn small" onClick={async () => { await notesApi.remove(note); onActive(false); reload(); }}>{t("delete")}</ActionButton>
          </div>
          {!hasInk && (text || note.body) && <AiAssist text={editing ? text : note.body ?? ""} documentId={note.document_id}
            onApply={(v) => { setText(v); void save({ body: v }); }} />}
          {converting && (
            <div className="col small" style={{ gap: 4 }}>
              {converting.hint && <span className="muted">{converting.hint}</span>}
              <textarea className="input" dir="auto" rows={2} value={converting.text} autoFocus
                onChange={(e) => setConverting({ ...converting, text: e.target.value })} />
              <div className="row" style={{ gap: 6, justifyContent: "flex-end" }}>
                <button className="btn small" onClick={() => setConverting(null)}>{t("cancel")}</button>
                <ActionButton className="btn small primary" disabled={!converting.text.trim()} onClick={async () => {
                  await save({ body: converting.text.trim(), handwriting: [], handwriting_text: "" });
                  setConverting(null);
                }}>{t("tbUseText")}</ActionButton>
              </div>
            </div>
          )}
        </div>
      )}
      {writing && createPortal(
        <div className="tour-back" onClick={() => setWriting(false)}>
          <div className="modal col" style={{ maxWidth: 560, gap: 10 }} onClick={(e) => e.stopPropagation()}>
            <strong>{t("tbWriteTitle")}</strong>
            <HandwritingPad initial={note.handwriting ?? []} initialLang={note.handwriting_lang} onCancel={() => setWriting(false)}
              onSave={async (strokes: InkStroke[], lang: string) => {
                setWriting(false);
                await save({ handwriting: strokes, handwriting_lang: lang, ...(strokes.length ? { body: "" } : {}) });
              }} />
          </div>
        </div>, document.body)}
    </div>
  );
}

/** Where a note turned into a text box goes: beside its highlight, ink or sticky, on the same page. */
export function textBoxRect(n: Note): number[] {
  const at = n.rects?.[0] ? [n.rects[0][0], n.rects[0][1] + n.rects[0][3] + 0.01]
    : n.ink?.length ? [Math.min(...n.ink.flatMap((s) => s.points.map((p) => p[0]))), Math.max(...n.ink.flatMap((s) => s.points.map((p) => p[1]))) + 0.01]
    : n.sticky ? [n.sticky.x, n.sticky.y] : [0.1, 0.1];
  const w = 0.35, h = n.handwriting?.length ? 0.1 : 0.05;
  return [Math.min(1 - w, Math.max(0, at[0])), Math.min(1 - h, Math.max(0, at[1])), w, h].map((v) => Math.round(v * 10000) / 10000);
}
