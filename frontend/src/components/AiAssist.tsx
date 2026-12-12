import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { Key, useI18n } from "../i18n";
import { showError } from "./Feedback";

import { ActionButton } from "./ActionButton";
type Action = "correct" | "rewrite" | "shorter" | "translate";
const ACTIONS: Action[] = ["correct", "rewrite", "shorter", "translate"];

/** Word-level differences between the old and the new text: [kind, text] with kind "same" | "add" | "del". */
function diff(a: string, b: string): [string, string][] {
  const x = a.split(/(\s+)/), y = b.split(/(\s+)/);
  if (x.length * y.length > 400_000) return [["add", b]];
  const dp = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: [string, string][] = [];
  const push = (kind: string, text: string) => {
    const last = out[out.length - 1];
    if (last && last[0] === kind) last[1] += text; else out.push([kind, text]);
  };
  let i = 0, j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) { push("same", x[i]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) push("del", x[i++]);
    else push("add", y[j++]);
  }
  while (i < x.length) push("del", x[i++]);
  while (j < y.length) push("add", y[j++]);
  return out;
}

/**
 * The AI button beside a note's text: Correct, Rewrite, Shorter, Translate. The suggestion is shown with the
 * changes marked; nothing changes until the user chooses "Use it" (Ctrl+Z undoes it like any other edit).
 */
export default function AiAssist({ text, documentId, onApply, compact }: {
  text: string; documentId?: string; onApply: (text: string) => void; compact?: boolean;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<Action | null>(null);
  const [result, setResult] = useState<{ action: Action; text: string; warning: string; from: string } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!menuRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  const run = async (action: Action) => {
    setOpen(false);
    if (!text.trim()) return;
    setBusy(action);
    try {
      const r = await api.post<{ text: string; warning: string }>("/api/notes/ai", { text, action, document_id: documentId });
      setResult({ action, text: r.text, warning: r.warning, from: text });
    } catch (e) {
      showError(e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="ai-assist" onPointerDown={(e) => e.stopPropagation()}>
      <div className="ai-menu-wrap" ref={menuRef}>
        <button type="button" className={`btn small ${compact ? "icon-only" : ""}`} disabled={!text.trim() || !!busy}
          aria-haspopup="menu" aria-expanded={open} title={t("aiNoteHint")} onMouseDown={(e) => e.preventDefault()}
          onClick={() => setOpen(!open)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6" /></svg>
          {!compact && (busy ? t("aiWorking") : t("aiNote"))}
        </button>
        {open && (
          <div className="ai-menu" role="menu">
            {ACTIONS.map((a) => (
              <ActionButton key={a} role="menuitem" onMouseDown={(e) => e.preventDefault()} onClick={() => run(a)}>
                <strong>{t(`ai_${a}` as Key)}</strong><span className="muted small">{t(`ai_${a}_hint` as Key)}</span>
              </ActionButton>
            ))}
          </div>
        )}
      </div>
      {result && (
        <div className="ai-result card col small" dir="auto">
          <span className="muted">{t("aiSuggestion")} · {t(`ai_${result.action}` as Key)}</span>
          <div className="ai-diff">
            {diff(result.from, result.text).map(([kind, part], i) =>
              kind === "same" ? <span key={i}>{part}</span>
                : kind === "add" ? <ins key={i}>{part}</ins> : <del key={i}>{part}</del>)}
          </div>
          {result.warning && <span className="err-text">{result.warning}</span>}
          <div className="row wrap" style={{ gap: 6, justifyContent: "flex-end" }}>
            <button className="btn small" onClick={() => setResult(null)}>{t("aiKeepMine")}</button>
            <ActionButton className="btn small" disabled={!!busy} onClick={() => run(result.action)}>{busy ? t("aiWorking") : t("aiTryAgain")}</ActionButton>
            <button className="btn small primary" onClick={() => { onApply(result.text); setResult(null); }}>{t("aiUseIt")}</button>
          </div>
        </div>
      )}
    </div>
  );
}
