import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { View } from "../App";
import { useI18n } from "../i18n";

/** A finished or failed task, as the back end reports it. */
type Event = { seq: number; title: string; body: string; ok: boolean; workspace_id?: string | null; document_id?: string | null; panel?: string };
type Reply = { seq: number; events: Event[]; enabled: boolean; sound: boolean };

/** The document a notification asked to open; the workspace view picks it up when it loads. */
export const openRequest: { doc: string | null } = { doc: null };

function beep() {
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.frequency.value = 880; gain.gain.value = 0.05;
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(); osc.stop(ctx.currentTime + 0.15);
    osc.onended = () => ctx.close();
  } catch { /* no sound available */ }
}

/** In-app task notifications (bottom corner). Windows and Linux notifications come from the app shell. */
export function NotifyHost({ go }: { go: (v: View) => void }) {
  const { t } = useI18n();
  const [toasts, setToasts] = useState<Event[]>([]);
  const seq = useRef<number | null>(null);

  useEffect(() => {
    let stop = false;
    const poll = async () => {
      try {
        const r = await api.get<Reply>(`/api/events?after=${seq.current ?? 0}`);
        const first = seq.current === null;
        seq.current = r.seq;
        if (!first && r.enabled && r.events.length) {
          setToasts((cur) => [...cur, ...r.events].slice(-4));
          if (r.sound) beep();
          r.events.forEach((e) => window.setTimeout(() => setToasts((cur) => cur.filter((x) => x.seq !== e.seq)), 12000));
        }
      } catch { /* the back end is restarting */ }
      if (!stop) window.setTimeout(poll, 3000);
    };
    void poll();
    return () => { stop = true; };
  }, []);

  const open = (e: Event) => {
    setToasts((cur) => cur.filter((x) => x.seq !== e.seq));
    if (e.panel === "updates") { go({ name: "settings" }); return; }
    if (!e.workspace_id) return;
    openRequest.doc = e.document_id ?? null;
    go({ name: "workspace", id: e.workspace_id });
    window.dispatchEvent(new CustomEvent("gl-open-doc", { detail: e.document_id }));
  };

  if (!toasts.length) return null;
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((e) => (
        <div key={e.seq} className={`toast ${e.ok ? "ok" : "bad"}`}>
          <div className="col" style={{ gap: 2, minWidth: 0 }}>
            <strong>{e.title}</strong>
            {e.body && <span className="muted small toast-body">{e.body}</span>}
          </div>
          <div className="row" style={{ gap: 4 }}>
            {(e.workspace_id || e.panel === "updates") && <button className="btn small" onClick={() => open(e)}>{t("open")}</button>}
            <button className="link-btn" aria-label={t("close")} onClick={() => setToasts((cur) => cur.filter((x) => x.seq !== e.seq))}>×</button>
          </div>
        </div>
      ))}
    </div>
  );
}

/** A badge in the top bar while the Ethernet block is stopping internet connections. */
export function NetBadge() {
  const { t } = useI18n();
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    let stop = false;
    const poll = async () => {
      try { setBlocked((await api.get<{ blocked: boolean }>("/api/network")).blocked); } catch { /* restarting */ }
      if (!stop) window.setTimeout(poll, 5000);
    };
    void poll();
    return () => { stop = true; };
  }, []);
  if (!blocked) return null;
  return <span className="pill net-badge" title={t("netBlockHint")}>{t("netBadge")}</span>;
}
