import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { useI18n } from "../i18n";
import { tipFor } from "../tips";

let tipsOn = (() => { try { return localStorage.getItem("gl-tips") !== "0"; } catch { return true; } })();
const listeners = new Set<(on: boolean) => void>();
export function setTips(on: boolean) {
  tipsOn = on;
  try { localStorage.setItem("gl-tips", on ? "1" : "0"); } catch { /* not kept */ }
  api.patch("/api/settings", { tips: on }).catch(() => {});
  listeners.forEach((f) => f(on));
}
function useTipsOn() {
  const [on, setOn] = useState(tipsOn);
  useEffect(() => { listeners.add(setOn); return () => { listeners.delete(setOn); }; }, []);
  return on;
}

/** The Tips switch in the top bar (Home and workspaces). */
export function TipsButton() {
  const { t } = useI18n();
  const on = useTipsOn();
  return (
    <button className={`icon-btn tips-btn ${on ? "on" : ""}`} data-tip="tips" aria-pressed={on} aria-label={t("tipsLabel")}
      title={on ? "" : t("tipsLabel")} onClick={() => setTips(!on)}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill={on ? "currentColor" : "none"} fillOpacity={on ? 0.18 : 0} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z" /></svg>
    </button>
  );
}

/** Shows the guidance for the control under the mouse or hovering pen (or a long press with a finger). */
export function TipHost() {
  const { lang } = useI18n();
  const on = useTipsOn();
  const [tip, setTip] = useState<{ text: string; x: number; y: number; below: boolean } | null>(null);
  const timer = useRef(0);

  useEffect(() => {
    if (!on) { setTip(null); return; }
    const keyOf = (el: Element | null) => {
      let host = el?.closest<HTMLElement>("[data-tip], [data-tour]");
      if (host && !host.dataset.tip) { // a tour target that is a whole panel: no tip while working inside it
        const r = host.getBoundingClientRect();
        if (r.width * r.height > 60000) host = host.parentElement?.closest<HTMLElement>("[data-tip]") ?? null;
      }
      const key = host?.dataset.tip || host?.dataset.tour;
      const text = key ? tipFor(key, lang) : undefined;
      return host && text ? { host, text } : null;
    };
    const show = (host: HTMLElement, text: string) => {
      const r = host.getBoundingClientRect();
      const below = r.top < 90;
      setTip({ text, x: Math.min(Math.max(r.left + r.width / 2, 150), window.innerWidth - 150), y: below ? r.bottom + 8 : r.top - 8, below });
    };
    let current: HTMLElement | null = null;
    const restore = () => { // the browser's own tooltip is held back while ours shows, then put back
      if (current?.dataset.tipTitle !== undefined) { current.setAttribute("title", current.dataset.tipTitle); delete current.dataset.tipTitle; }
    };
    const over = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const found = keyOf(e.target as Element);
      if (found?.host === current) return;
      restore();
      current = found?.host ?? null;
      if (current?.hasAttribute("title")) { current.dataset.tipTitle = current.getAttribute("title") ?? ""; current.removeAttribute("title"); }
      window.clearTimeout(timer.current);
      setTip(null);
      if (found) timer.current = window.setTimeout(() => show(found.host, found.text), 500);
    };
    let pressed = false;
    const down = (e: PointerEvent) => {
      window.clearTimeout(timer.current);
      setTip(null);
      if (e.pointerType !== "touch") return;
      const found = keyOf(e.target as Element);  // a long press with a finger shows the tip
      if (found) timer.current = window.setTimeout(() => { pressed = true; show(found.host, found.text); }, 600);
    };
    const up = () => window.clearTimeout(timer.current);
    const click = (e: MouseEvent) => { if (pressed) { e.preventDefault(); e.stopPropagation(); pressed = false; } };
    const hide = () => { window.clearTimeout(timer.current); setTip(null); restore(); current = null; };
    document.addEventListener("pointerover", over);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("click", click, true);
    window.addEventListener("scroll", hide, true);
    document.addEventListener("pointerleave", hide);
    return () => {
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("click", click, true);
      window.removeEventListener("scroll", hide, true);
      document.removeEventListener("pointerleave", hide);
      window.clearTimeout(timer.current);
      restore();
    };
  }, [on, lang]);

  if (!tip) return null;
  return (
    <div className={`tip-box ${tip.below ? "below" : ""}`} role="tooltip" dir="auto"
      style={{ left: tip.x, top: tip.y }}>{tip.text}</div>
  );
}
