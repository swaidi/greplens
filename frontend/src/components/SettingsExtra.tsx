import { useEffect, useState } from "react";
import { api, download } from "../api";
import { Key, useI18n } from "../i18n";

import { ActionButton } from "./ActionButton";
type S = { notify?: boolean; notify_system?: boolean; notify_sound?: boolean; block_on_ethernet?: boolean; engine_idle_minutes?: number };

function useSettings() {
  const [s, setS] = useState<S | null>(null);
  useEffect(() => { api.get<S>("/api/settings").then(setS).catch(() => {}); }, []);
  const patch = async (body: S) => setS(await api.patch<S>("/api/settings", body));
  return [s, patch] as const;
}

function Toggle({ on, title, hint, onClick, disabled }: { on: boolean; title: string; hint?: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button className="mode-card" style={{ justifyContent: "space-between" }} aria-pressed={on} disabled={disabled} onClick={onClick}>
      <span className="col" style={{ gap: 0 }}><strong>{title}</strong>{hint && <span className="muted small">{hint}</span>}</span>
      <span className={`toggle ${on ? "on" : ""}`} />
    </button>
  );
}

/** Settings > Notifications. */
export function NotificationSettings() {
  const { t } = useI18n();
  const [s, patch] = useSettings();
  if (!s) return null;
  const on = s.notify !== false;
  return (
    <div className="col">
      <Toggle on={on} title={t("ntOn")} hint={t("ntOnHint")} onClick={() => patch({ notify: !on })} />
      <Toggle on={on && s.notify_system !== false} disabled={!on} title={t("ntSystem")} hint={t("ntSystemHint")}
        onClick={() => patch({ notify_system: s.notify_system === false })} />
      <Toggle on={on && !!s.notify_sound} disabled={!on} title={t("ntSound")} onClick={() => patch({ notify_sound: !s.notify_sound })} />
    </div>
  );
}

/** Settings > Privacy & network: the Ethernet block. */
export function NetworkSettings() {
  const { t } = useI18n();
  const [s, patch] = useSettings();
  const [net, setNet] = useState<{ ethernet: boolean; adapters: string[]; blocked: boolean } | null>(null);
  useEffect(() => {
    const load = () => api.get<typeof net>("/api/network").then(setNet).catch(() => {});
    void load();
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [s?.block_on_ethernet]);
  if (!s) return null;
  return (
    <div className="col">
      <Toggle on={!!s.block_on_ethernet} title={t("netBlock")} hint={t("netBlockHint")} onClick={() => patch({ block_on_ethernet: !s.block_on_ethernet })} />
      <div className="card col small" style={{ gap: 4 }}>
        <span><b>{t("netEthernet")}:</b> {net ? (net.ethernet ? `${t("netConnected")} (${net.adapters.join(", ")})` : t("netNotConnected")) : "…"}</span>
        <span><b>{t("netInternet")}:</b> {net?.blocked ? t("netBlockedNow") : t("netAllowed")}</span>
      </div>
      <span className="muted small">{t("netLocalAi")}</span>
    </div>
  );
}

const IDLE = [10, 20, 60];

/** Device & Models: stop AI engines that have not been used for a while. */
export function IdleEngineSetting() {
  const { t } = useI18n();
  const [s, patch] = useSettings();
  const [custom, setCustom] = useState("");
  const [error, setError] = useState("");
  if (!s) return null;
  const value = s.engine_idle_minutes ?? 10;
  const choice = value === 0 ? "never" : IDLE.includes(value) ? String(value) : "custom";
  return (
    <div className="col" style={{ gap: 6 }}>
      <h3 style={{ fontSize: 15, margin: 0 }}>{t("idleTitle")}</h3>
      <span className="muted small">{t("idleHint")}</span>
      <div className="row wrap" style={{ gap: 6, alignItems: "center" }}>
        {IDLE.map((m) => <ActionButton key={m} className={`chip ${choice === String(m) ? "on" : ""}`} aria-pressed={choice === String(m)}
          onClick={() => patch({ engine_idle_minutes: m })}>{m} {t("minutes")}</ActionButton>)}
        <button className={`chip ${choice === "custom" ? "on" : ""}`} aria-pressed={choice === "custom"}
          onClick={() => setCustom(choice === "custom" ? String(value) : "30")}>{t("idleCustom")}{choice === "custom" ? `: ${value} ${t("minutes")}` : ""}</button>
        <ActionButton className={`chip ${choice === "never" ? "on" : ""}`} aria-pressed={choice === "never"}
          onClick={() => patch({ engine_idle_minutes: 0 })}>{t("idleNever")}</ActionButton>
      </div>
      {custom !== "" && (
        <div className="row" style={{ gap: 6, alignItems: "center" }}>
          <input className="input" style={{ width: 110 }} type="number" min={1} max={1440} value={custom} onChange={(e) => setCustom(e.target.value)} />
          <span className="muted">{t("minutes")}</span>
          <ActionButton className="btn small primary" onClick={async () => {
            const n = Math.round(Number(custom));
            if (!n || n < 1 || n > 1440) { setError(t("idleRange")); return; }
            setError(""); await patch({ engine_idle_minutes: n }); setCustom("");
          }}>{t("save")}</ActionButton>
          <button className="btn small" onClick={() => { setCustom(""); setError(""); }}>{t("cancel")}</button>
        </div>
      )}
      {error && <span className="err-text small">{error}</span>}
    </div>
  );
}

type Entry = { t: string; kind: string; text: string; detail?: Record<string, unknown> };
const KINDS = ["", "internet", "program", "engine", "file", "settings"];

/** Settings > Activity log. */
export function ActivityLog() {
  const { t } = useI18n();
  const [kind, setKind] = useState("");
  const [days, setDays] = useState(7);
  const [items, setItems] = useState<Entry[] | null>(null);
  useEffect(() => {
    api.get<{ entries: Entry[] }>(`/api/activity?days=${days}&kind=${kind}`).then((r) => setItems(r.entries)).catch(() => setItems([]));
  }, [kind, days]);
  return (
    <div className="col" style={{ gap: 10 }}>
      <span className="muted small">{t("actHint")}</span>
      <div className="row wrap" style={{ gap: 6, alignItems: "center" }}>
        {KINDS.map((k) => <button key={k || "all"} className={`chip ${kind === k ? "on" : ""}`} aria-pressed={kind === k}
          onClick={() => setKind(k)}>{t((k ? `act_${k}` : "actAll") as Key)}</button>)}
        <select className="input" style={{ width: "auto" }} value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label={t("actPeriod")}>
          {[1, 7, 30].map((d) => <option key={d} value={d}>{t(d === 1 ? "actToday" : d === 7 ? "act7" : "act30")}</option>)}
        </select>
        <span className="grow" />
        <button className="btn" onClick={() => download(`/api/activity/export?days=${days}`)}>{t("actExport")}</button>
      </div>
      {items === null ? <span className="muted">…</span> : !items.length ? <span className="muted">{t("actEmpty")}</span> : (
        <div className="act-list">
          {items.slice(0, 500).map((e, i) => (
            <div key={i} className={`act-row act-${e.kind}`}>
              <span className="muted small act-time">{e.t.replace("T", " ")}</span>
              <span className={`pill act-kind`}>{t(`act_${e.kind}` as Key)}</span>
              <span className="act-text">{e.text}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
