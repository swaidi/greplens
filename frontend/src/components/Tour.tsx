import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { api } from "../api";
import { openFeedback } from "./Feedback";
import { useI18n } from "../i18n";

/**
 * A short guided tour, one topic at a time. Each step points at a real control on screen
 * (marked with data-tour="…"); when that control is not on the current screen the step
 * says where to find it instead.
 */
type Step = { target?: string; text: string; where?: string };
type Topic = { id: string; steps: Step[] };

const TOPICS: Topic[] = [
  { id: "tStart", steps: [
    { target: "new-ws", text: "tStart1", where: "wHome" },
    { target: "import", text: "tStart2", where: "wHome" },
    { target: "help", text: "tStart3" },
  ] },
  { id: "tDocs", steps: [
    { target: "add-doc", text: "tDocs1", where: "wWorkspace" },
    { target: "doc-pick", text: "tDocs2", where: "wWorkspace" },
    { target: "add-rev", text: "tDocs3", where: "wWorkspace" },
    { target: "export", text: "tDocs4", where: "wWorkspace" },
  ] },
  { id: "tAsk", steps: [
    { target: "ask", text: "tAsk1", where: "wWorkspace" },
    { text: "tAsk2" },
  ] },
  { id: "tNotes", steps: [
    { text: "tNotes1" },
    { target: "notes", text: "tNotes2", where: "wWorkspace" },
    { target: "view", text: "tNotes3", where: "wWorkspace" },
  ] },
  { id: "tPen", steps: [
    { target: "pen", text: "tPen1", where: "wPdf" },
    { target: "pen-mode", text: "tPen2", where: "wPdf" },
    { text: "tPen3" },
    { target: "undo", text: "tPen4", where: "wPdf" },
  ] },
  { id: "tOnline", steps: [
    { target: "set-aiService", text: "tOnline1", where: "wSettings" },
    { target: "lock", text: "tOnline2", where: "wWorkspaceOnline" },
  ] },
  { id: "tUpdates", steps: [
    { target: "set-updates", text: "tUpdates1", where: "wSettings" },
    { target: "set-penTest", text: "tUpdates2", where: "wSettings" },
  ] },
];

/** Open the tour from anywhere: the topic list, or one topic. */
export const openTour = (topic?: string) => window.dispatchEvent(new CustomEvent("gl-tour", { detail: topic ?? "" }));

export function HelpButton() {
  const { t } = useI18n();
  return (
    <button className="icon-btn help-btn" data-tour="help" aria-label={t("tourHelp")} title={t("tourHelp")} onClick={() => openTour()}>?</button>
  );
}

function findTarget(name?: string): HTMLElement | null {
  if (!name) return null;
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(`[data-tour="${name}"]`))) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return el;
  }
  return null;
}

export default function Tour({ firstRun, onSeen }: { firstRun: boolean; onSeen: () => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [welcome, setWelcome] = useState(false);
  const [topic, setTopic] = useState<Topic | null>(null);
  const [index, setIndex] = useState(0);
  const [box, setBox] = useState<DOMRect | null>(null);

  useEffect(() => {
    const show = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      const found = TOPICS.find((x) => x.id === id) ?? null;
      setWelcome(false); setTopic(found); setIndex(0); setOpen(true);
    };
    window.addEventListener("gl-tour", show);
    return () => window.removeEventListener("gl-tour", show);
  }, []);
  useEffect(() => {
    if (firstRun) { setWelcome(true); setOpen(true); }
  }, [firstRun]);

  const step = topic?.steps[index];
  const measure = useCallback(() => {
    const el = findTarget(step?.target);
    setBox(el ? el.getBoundingClientRect() : null);
  }, [step]);
  useLayoutEffect(() => {
    const el = findTarget(step?.target);
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => { window.removeEventListener("resize", measure); window.removeEventListener("scroll", measure, true); };
  }, [measure, step]);

  const close = () => {
    setOpen(false); setTopic(null);
    if (welcome || firstRun) { api.patch("/api/settings", { tour_seen: true }).catch(() => {}); onSeen(); }
    setWelcome(false);
  };
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;

  if (!topic) {
    return (
      <div className="tour-back" onClick={close}>
        <div className="modal tour-list" role="dialog" aria-label={t("tourTitle")} onClick={(e) => e.stopPropagation()}>
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h2 style={{ fontSize: 19 }}>{welcome ? t("tourWelcome") : t("tourTitle")}</h2>
            <button className="icon-btn" aria-label={t("close")} onClick={close}>✕</button>
          </div>
          <p className="muted" style={{ margin: 0 }}>{welcome ? t("tourWelcomeHint") : t("tourPick")}</p>
          <div className="col" style={{ gap: 8 }}>
            {TOPICS.map((x) => (
              <button key={x.id} className="mode-card" onClick={() => { setTopic(x); setIndex(0); }}>
                <span className="col" style={{ gap: 0 }}><strong>{t(x.id as never)}</strong>
                  <span className="muted small">{t(`${x.id}Hint` as never)}</span></span>
              </button>
            ))}
          </div>
          <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
            <button className="link-btn" onClick={() => { close(); openFeedback(); }}>{t("reportTitle")}</button>
            <span className="muted small">{t("tourLater")}</span>
          </div>
        </div>
      </div>
    );
  }

  const last = index === topic.steps.length - 1;
  const pad = 6;
  const cardW = Math.min(340, window.innerWidth - 24);
  const below = box ? box.bottom + 170 < window.innerHeight : true;
  const cardStyle: React.CSSProperties = box
    ? { position: "fixed", width: cardW, left: Math.max(12, Math.min(window.innerWidth - cardW - 12, box.left + box.width / 2 - cardW / 2)),
        ...(below ? { top: box.bottom + pad + 10 } : { bottom: window.innerHeight - box.top + pad + 10 }) }
    : { position: "fixed", width: cardW, left: "50%", top: "50%", transform: "translate(-50%, -50%)" };
  return (
    <div className="tour-layer" role="dialog" aria-label={t(topic.id as never)}>
      <div className="tour-click" onClick={close} />
      {box
        ? <div className="tour-spot" style={{ left: box.left - pad, top: box.top - pad, width: box.width + pad * 2, height: box.height + pad * 2 }} />
        : <div className="tour-dim" />}
      <div className="card col tour-card" style={cardStyle}>
        <span className="muted small">{t(topic.id as never)} · {index + 1}/{topic.steps.length}</span>
        <span>{t(step!.text as never)}</span>
        {!box && step!.where && <span className="muted small">{t("tourWhere", { w: t(step!.where as never) })}</span>}
        <div className="row" style={{ justifyContent: "space-between" }}>
          <button className="btn" onClick={() => (index ? setIndex(index - 1) : setTopic(null))}>{t("tourBack")}</button>
          <button className="btn primary" onClick={() => (last ? setTopic(null) : setIndex(index + 1))}>{last ? t("tourDone") : t("tourNext")}</button>
        </div>
      </div>
    </div>
  );
}
