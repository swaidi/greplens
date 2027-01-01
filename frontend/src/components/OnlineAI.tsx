import { ReactNode, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { IconCheck } from "../icons";
import { Key, useI18n } from "../i18n";

import { ActionButton } from "./ActionButton";
/** A provider the user connected with a key. One of them is active: the one that questions and reviews go to. */
export type Connection = { id: string; name: string; address: string; tested: boolean; active: boolean; key_hint: string; key_locked: boolean;
  models: { fast?: string; review?: string }; available_models: string[] };
export type OnlineStatus = {
  source: "local" | "online"; provider: string | null; provider_name: string | null; connections: Connection[];
  key_storage: "windows" | "keyring" | "file";
  usage: { input: number; output: number; cost: number; requests: number; unpriced?: number };
  last_error: { message: string; can_use_local: boolean } | null;
  providers: Record<string, { name: string; company: string; key_url: string; steps: string[]; free_tier: boolean; tested: boolean; own_address: boolean; key_prefixes: string[] }>;
};

/** Where the key is kept decides what the privacy note may promise. */
const STORAGE_TEXT = { windows: "onlinePrivacy", keyring: "onlinePrivacyKeyring", file: "onlinePrivacyFile" } as const;

let statusCall: Promise<OnlineStatus> | null = null;
export const onlineStatus = (fresh = false) => {
  if (fresh || !statusCall) statusCall = api.get<OnlineStatus>("/api/ai/online");
  return statusCall;
};
export const openPage = (url: string) => api.post("/api/open-url", { url }).catch(() => window.open(url, "_blank"));

/** The two choices: AI on this computer, or an online service with the user's own key. */
export function AiSourcePicker({ status, onChange, recommendOnline, showConnected = true }: { status: OnlineStatus | null;
  onChange: (s: OnlineStatus) => void; recommendOnline?: boolean; showConnected?: boolean }) {
  const { t } = useI18n();
  const [wantOnline, setWantOnline] = useState(false);
  const [error, setError] = useState("");
  const online = status?.source === "online";
  const choose = async (source: "local" | "online") => {
    setError("");
    if (source === "online" && !status?.provider) { setWantOnline(true); return; }
    try { onChange(await api.post<OnlineStatus>("/api/ai/source", { source })); statusCall = null; setWantOnline(false); }
    catch (e) { setError(String(e).replace(/^Error: /, "")); }
  };
  return (
    <div className="col" style={{ gap: 10 }}>
      <div className="source-cards">
        <ActionButton className={`mode-card ${!online && !wantOnline ? "on" : ""}`} aria-pressed={!online && !wantOnline} onClick={() => choose("local")}>
          <span className="radio" /><span className="col" style={{ gap: 2 }}>
            <strong>{t("sourceLocal")}</strong><span className="muted small">{t("sourceLocalHint")}</span></span>
        </ActionButton>
        <ActionButton className={`mode-card ${online || wantOnline ? "on" : ""}`} aria-pressed={online || wantOnline} onClick={() => choose("online")}>
          <span className="radio" /><span className="col" style={{ gap: 2 }}>
            <strong>{t("sourceOnline")} {recommendOnline && <span className="pill ok" style={{ marginInlineStart: 6 }}>{t("recommendedHere")}</span>}</strong>
            <span className="muted small">{t("sourceOnlineHint")}</span></span>
        </ActionButton>
      </div>
      {error && <div className="error-box small">{error}</div>}
      {showConnected && online && status?.provider && !wantOnline && (
        <div className="card row" style={{ background: "var(--ok-bg)", borderColor: "var(--ok-line)" }}>
          <span style={{ color: "var(--ok-text)" }}><IconCheck size={20} /></span>
          <strong style={{ color: "var(--ok-text)" }}>{t("connectedReady", { s: status.provider_name ?? "" })}</strong>
        </div>
      )}
      {(wantOnline || (online && !status?.provider)) && status && (
        <ChooseConnected status={status} onChange={(s) => { statusCall = null; setWantOnline(false); onChange(s); }} />
      )}
      {(wantOnline || (online && !status?.provider)) && status && !status.connections.length && (
        <OnlineConnect status={status} onConnected={(s) => { statusCall = null; setWantOnline(false); onChange(s); }} />
      )}
    </div>
  );
}

/** Nothing is in use, but some services are connected: pick one of them instead of pasting a key again. */
function ChooseConnected({ status, onChange }: { status: OnlineStatus; onChange: (s: OnlineStatus) => void }) {
  const { t } = useI18n();
  if (!status.connections.length) return null;
  return (
    <div className="card col" style={{ gap: 8 }}>
      <strong>{t("chooseConnected")}</strong>
      <div className="provider-grid">
        {status.connections.map((c) => (
          <ActionButton key={c.id} className="provider" onClick={async () => onChange(await api.post<OnlineStatus>("/api/ai/online/use", { provider: c.id }))}>
            <ProviderMark id={c.id} /><strong>{c.name}</strong></ActionButton>
        ))}
      </div>
    </div>
  );
}

/** Choose a service, open its key page, paste the key: GrepLens recognizes and checks it. */
export function OnlineConnect({ status, onConnected, initial }: { status: OnlineStatus; onConnected: (s: OnlineStatus) => void; initial?: string }) {
  const { t } = useI18n();
  const [provider, setProvider] = useState<string | null>(initial ?? null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<string | null>(null);  // the text to show once connected
  const keyBox = useRef<HTMLInputElement>(null);
  const p = provider ? status.providers[provider] : null;

  const connectedText = (s: OnlineStatus, id: string | null) => {
    const added = s.connections.find((c) => c.id === id) ?? s.connections.find((c) => c.active);
    return t(added?.active ? "connectedReady" : "connectedNotUsed", { s: added?.name ?? "" });
  };
  const connect = async (value = key, prov = provider) => {
    if (!value.trim() || busy) return;
    setBusy(true); setError("");
    try {
      // pass the provider explicitly: after a paste, the provider state has not re-rendered yet
      const s = await api.post<OnlineStatus>("/api/ai/online/connect", { key: value, provider: prov });
      setDone(connectedText(s, prov ?? detect(value))); setKey("");
      onConnected(s);
    } catch (e) { setError(String(e).replace(/^Error: /, "")); }
    setBusy(false);
  };
  const detect = (value: string) => {
    const v = value.trim();
    const matches = Object.entries(status.providers).flatMap(([id, x]) => x.key_prefixes.filter((k) => v.startsWith(k)).map((k) => ({ id, size: k.length })));
    const longest = Math.max(0, ...matches.map((m) => m.size));
    const best = matches.filter((m) => m.size === longest);
    return best.length === 1 ? best[0].id : null;  // DeepSeek's and older ChatGPT keys look alike: the user chooses
  };

  if (done) {
    return (
      <div className="card row" style={{ background: "var(--ok-bg)", borderColor: "var(--ok-line)" }}>
        <span style={{ color: "var(--ok-text)" }}><IconCheck size={20} /></span>
        <strong style={{ color: "var(--ok-text)" }}>{done}</strong>
      </div>
    );
  }
  return (
    <div className="card col online-connect" style={{ gap: 14 }}>
      <strong>{t("chooseService")}</strong>
      <div className="provider-grid">
        {Object.keys(status.providers).map((k) => (
          <button key={k} className={`provider ${provider === k ? "on" : ""}`} aria-pressed={provider === k}
            onClick={() => { setProvider(k); setError(""); setTimeout(() => keyBox.current?.focus(), 50); }}>
            <ProviderMark id={k} />
            <span className="col" style={{ gap: 0, textAlign: "start" }}><strong>{status.providers[k].own_address ? t("customAddress") : status.providers[k].name}</strong>
              <span className="muted small">{status.providers[k].own_address ? t("customHint") : status.providers[k].company}</span></span>
            {status.connections.some((c) => c.id === k) && <span className="pill ok" style={{ marginInlineStart: "auto" }}>{t("connected")}</span>}
          </button>
        ))}
      </div>
      {p?.own_address ? <CustomConnect onConnected={(s) => { onConnected(s); setDone(connectedText(s, provider)); }} /> : <>
      {p && (
        <>
          <ol className="key-steps">
            {p.steps.map((s, i) => (
              <li key={s}><StepPicture kind={s} /><span>
                <strong>{i + 1}.</strong> {t(`step_${s}` as Key, { c: p.company, s: p.name })}</span></li>
            ))}
          </ol>
          <div className="col" style={{ gap: 4 }}>
            <div><ActionButton className="btn primary big" onClick={() => openPage(p.key_url)}>{t("getMyKey", { s: p.name })}</ActionButton></div>
            <span className="muted small">{t("ifBrowserDoesNotOpen")} <span dir="ltr" style={{ userSelect: "all", fontWeight: 600 }}>{p.key_url}</span></span>
          </div>
          {p.free_tier && <div className="note-box small">{t("geminiFreeNote")}</div>}
          {!p.tested && <div className="note-box small">{t("notTestedNote", { s: p.name })}</div>}
        </>
      )}
      <label className="col" style={{ gap: 6 }}>
        <strong>{p ? t("pasteKeyHere") : t("alreadyHaveKey")}</strong>
        <div className="row">
          <input ref={keyBox} className="input grow" dir="ltr" type="password" autoComplete="off" spellCheck={false}
            placeholder={t("pasteKeyPlaceholder")} value={key} aria-label={t("pasteKeyHere")}
            onChange={(e) => { setKey(e.target.value); const d = detect(e.target.value); if (d && !provider) setProvider(d); }}
            onPaste={(e) => {
              const v = e.clipboardData.getData("text");
              if (v.trim().length > 20) { e.preventDefault(); setKey(v); const d = detect(v); if (d && (!provider || d !== provider)) setProvider(d); void connect(v, d ?? provider); }
            }}
            onKeyDown={(e) => e.key === "Enter" && connect()} />
          <ActionButton className="btn big" disabled={busy} onClick={async () => {
            try { const v = await navigator.clipboard.readText(); setKey(v); const d = detect(v); if (d) setProvider(d); void connect(v, d ?? provider); }
            catch { keyBox.current?.focus(); }
          }}>{t("paste")}</ActionButton>
          <ActionButton className="btn big primary" disabled={!key.trim() || busy} onClick={() => connect()}>{busy ? t("checking") : t("connect")}</ActionButton>
        </div>
      </label>
      {error && <div className="error-box">{error}</div>}
      </>}
      <span className="muted small">{t(STORAGE_TEXT[status.key_storage])}</span>
    </div>
  );
}

/** An address of the user's own: checked and shown exactly, and contacted only after the user confirms it. */
function CustomConnect({ onConnected }: { onConnected: (s: OnlineStatus) => void }) {
  const { t } = useI18n();
  const [form, setForm] = useState({ address: "", key: "", model: "" });
  const [checked, setChecked] = useState<{ address: string; network: "this" | "private" | "internet" } | null>(null);
  const [error, setError] = useState("");
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => { setForm({ ...form, [k]: e.target.value }); setChecked(null); setError(""); };
  const attempt = async (work: () => Promise<void>) => {
    setError("");
    try { await work(); } catch (e) { setError(String(e).replace(/^Error: /, "")); }
  };
  const check = () => attempt(async () => setChecked(await api.post("/api/ai/online/check-address", { address: form.address })));
  const connect = () => attempt(async () => onConnected(await api.post<OnlineStatus>("/api/ai/online/connect",
    { provider: "custom", address: form.address, confirmed: checked?.address, key: form.key, model: form.model })));
  const field = (k: keyof typeof form, label: Key, placeholder: string, type = "text") => (
    <label className="col" style={{ gap: 4 }}><strong className="small">{t(label)}</strong>
      <input className="input" dir={form[k] ? "ltr" : undefined} type={type} autoComplete="off" spellCheck={false} placeholder={placeholder} value={form[k]} onChange={set(k)} /></label>
  );
  return (
    <div className="col custom-connect" style={{ gap: 12 }}>
      <span className="muted small">{t("customIntro")}</span>
      {field("address", "customAddress", "https://ai.example.com/v1")}
      {field("key", "customKey", t("customKeyHint"), "password")}
      {field("model", "customModel", t("customModelHint"))}
      {!checked && <div><ActionButton className="btn primary" disabled={!form.address.trim()} onClick={check}>{t("next")}</ActionButton></div>}
      {checked && (
        <div className="card col" role="alert" style={{ gap: 8, borderColor: "var(--accent)" }}>
          <strong>{t("customConfirm")}</strong>
          <span dir="ltr" style={{ fontWeight: 700, wordBreak: "break-all", textAlign: "start" }}>{checked.address}</span>
          <span className="small">{t(({ this: "customThis", private: "customPrivate", internet: "customInternet" } as const)[checked.network])}
            {checked.address.startsWith("http:") && checked.network === "private" ? ` ${t("customHttp")}` : ""}</span>
          <div className="row"><ActionButton className="btn primary" onClick={connect}>{t("customYes")}</ActionButton>
            <button className="btn" onClick={() => setChecked(null)}>{t("cancel")}</button></div>
        </div>
      )}
      {error && <div className="error-box">{error}</div>}
    </div>
  );
}

/** Settings > AI service: where the AI runs, the connected services and the one in use, and this month's use. */
export function OnlineSettings() {
  const { t } = useI18n();
  const [status, setStatus] = useState<OnlineStatus | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null);  // "" = a new service, or the one whose key changes
  useEffect(() => { onlineStatus(true).then(setStatus).catch(() => {}); }, []);
  if (!status) return null;
  const update = (s: OnlineStatus) => { statusCall = null; setStatus(s); };
  const u = status.usage;
  return (
    <div className="col" style={{ gap: 14 }}>
      <h2 style={{ fontSize: 20 }}>{t("aiService")}</h2>
      <p className="muted" style={{ margin: 0 }}>{t("aiServiceHint")}</p>
      <AiSourcePicker status={status} onChange={update} showConnected={false} />
      {status.connections.length > 0 && (
        <>
          <h3 style={{ fontSize: 15, margin: 0 }}>{t("connectedServices")}</h3>
          {status.connections.map((c) => (
            <ConnectionCard key={c.id} c={c} online={status.source === "online"} onChange={update} onChangeKey={() => setConnecting(connecting === c.id ? null : c.id)}>
              {connecting === c.id && <OnlineConnect status={status} initial={c.id} onConnected={(s) => { update(s); setConnecting(null); }} />}
            </ConnectionCard>
          ))}
          <div><button className="btn" onClick={() => setConnecting(connecting === "" ? null : "")}>+ {t("connectAnother")}</button></div>
          {connecting === "" && <OnlineConnect status={status} onConnected={update} />}
          <div className="card col" style={{ gap: 10 }}>
            <div className="row wrap" style={{ gap: 18 }}>
              <span><span className="muted small">{t("thisMonth")}</span><br /><strong>{u.cost > 0 || !u.unpriced ? t("aboutCost", { c: u.cost < 0.01 && u.requests ? "<0.01" : u.cost.toFixed(2) }) : "—"}</strong></span>
              <span><span className="muted small">{t("requests")}</span><br /><strong>{u.requests}</strong></span>
              <span><span className="muted small">{t("textSent")}</span><br /><strong>{((u.input + u.output) / 1000).toFixed(0)}k {t("tokens")}</strong></span>
            </div>
            <span className="muted small">{t("costNote")}</span>
          </div>
        </>
      )}
    </div>
  );
}

/** One connected service: use it, change its key, disconnect it, and choose its models (advanced). */
function ConnectionCard({ c, online, onChange, onChangeKey, children }: { c: Connection; online: boolean;
  onChange: (s: OnlineStatus) => void; onChangeKey: () => void; children?: ReactNode }) {
  const { t } = useI18n();
  const [error, setError] = useState("");
  const send = async (call: Promise<OnlineStatus>) => {
    setError("");
    try { onChange(await call); } catch (e) { setError(String(e).replace(/^Error: /, "")); }
  };
  const inUse = c.active && online;
  return (
    <div className="card col connection" style={{ gap: 10, borderColor: inUse ? "var(--accent)" : undefined }}>
      <div className="row wrap" style={{ justifyContent: "space-between" }}>
        <span className="row"><ProviderMark id={c.id} /><span className="col" style={{ gap: 0 }}>
          <span className="row" style={{ gap: 6 }}><strong>{c.id === "custom" ? t("customAddress") : c.name}</strong>
            {inUse && <span className="pill ok">{t("inUse")}</span>}
            {!c.tested && <span className="pill">{t("notTested")}</span>}</span>
          {c.key_locked ? <span className="muted small">{t("keyLocked")}</span> : <span className="muted small" dir="ltr">{c.address || c.key_hint}</span>}</span></span>
        <span className="row">
          {!inUse && <ActionButton className="btn primary" onClick={() => send(api.post<OnlineStatus>("/api/ai/online/use", { provider: c.id }))}>{t("useThis")}</ActionButton>}
          <button className="btn" onClick={onChangeKey}>{t(c.id === "custom" ? "changeAddress" : "changeKey")}</button>
          <ActionButton className="btn" onClick={() => send(api.post<OnlineStatus>("/api/ai/online/disconnect", { provider: c.id }))}>{t("disconnect")}</ActionButton>
        </span>
      </div>
      {error && <div className="error-box small">{error}</div>}
      {children}
      <details>
        <summary className="small">{t("advanced")}</summary>
        <div className="col" style={{ gap: 8, marginTop: 8 }}>
          {(["fast", "review"] as const).map((role) => (
            <label key={role} className="row small" style={{ justifyContent: "space-between" }}>
              <span>{t(role === "fast" ? "modelForQuestions" : "modelForReview")}</span>
              <select className="input" style={{ width: "auto", minHeight: 34 }} dir="ltr" value={c.models[role] ?? ""}
                onChange={(e) => send(api.patch<OnlineStatus>("/api/ai/online/models", { provider: c.id, [role]: e.target.value }))}>
                {c.available_models.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </label>
          ))}
        </div>
      </details>
    </div>
  );
}

/** When the online service fails: a plain message, and a way back to this computer's AI when it is installed. */
export function OnlineProblem() {
  const { t } = useI18n();
  const [status, setStatus] = useState<OnlineStatus | null>(null);
  const [hidden, setHidden] = useState("");
  useEffect(() => {
    let live = true;
    const load = () => onlineStatus(true).then((s) => live && setStatus(s)).catch(() => {});
    void load();
    const timer = setInterval(load, 15000);
    return () => { live = false; clearInterval(timer); };
  }, []);
  const err = status?.source === "online" ? status.last_error : null;
  if (!err || hidden === err.message) return null;
  return (
    <div className="online-problem" role="alert">
      <span className="grow">{err.message}</span>
      {err.can_use_local && <ActionButton className="btn small" onClick={async () => { setStatus(await api.post<OnlineStatus>("/api/ai/source", { source: "local" })); }}>
        {t("useLocalInstead")}</ActionButton>}
      <button className="btn small" onClick={() => setHidden(err.message)}>{t("dismiss")}</button>
    </div>
  );
}

function ProviderMark({ id }: { id: string }) {
  const color = { anthropic: "#C96442", openai: "#10A37F", gemini: "#4285F4", openrouter: "#6467F2",
    deepseek: "#4D6BFE", groq: "#D9480F", xai: "#1F2328", mistral: "#E8590C", custom: "#5C6B73" }[id] ?? "#888";
  const letter = { anthropic: "C", openai: "G", gemini: "G", openrouter: "O", deepseek: "D", groq: "Gq", xai: "x", mistral: "M", custom: "+" }[id] ?? "?";
  return <span className="provider-mark" style={{ background: color }} aria-hidden="true">{letter}</span>;
}

function StepPicture({ kind }: { kind: string }) {
  const common = { width: 44, height: 44, viewBox: "0 0 48 48", fill: "none", stroke: "currentColor", strokeWidth: 2.2,
    strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true, className: "step-pic" };
  if (kind === "addCredit") return <svg {...common}><rect x="6" y="12" width="36" height="24" rx="4" /><path d="M6 20h36M12 30h8" /></svg>;
  if (kind === "createKey") return <svg {...common}><circle cx="16" cy="24" r="7" /><path d="M23 24h19M36 24v6M41 24v4" /></svg>;
  if (kind === "copyKey") return <svg {...common}><rect x="16" y="14" width="22" height="26" rx="3" /><path d="M10 34V10a2 2 0 0 1 2-2h18" /></svg>;
  return <svg {...common}><circle cx="24" cy="18" r="7" /><path d="M10 40c2-8 8-11 14-11s12 3 14 11" /></svg>;
}

/** Home page switch: AI on this computer, or the connected online service. Choosing Online without a
 * connected service opens the short connect step. */
export function HomeAiSwitch() {
  const { t } = useI18n();
  const [status, setStatus] = useState<OnlineStatus | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { onlineStatus(true).then(setStatus).catch(() => {}); }, []);
  if (!status) return null;
  const online = status.source === "online";
  const choose = async (source: "local" | "online") => {
    setError("");
    if (source === "online" && !status.provider) { setConnecting(true); return; }
    try { setStatus(await api.post<OnlineStatus>("/api/ai/source", { source })); statusCall = null; }
    catch (e) { setError(String(e).replace(/^Error: /, "")); }
  };
  return (
    <div className="row wrap ai-switch" data-tour="ai-switch" role="group" aria-label={t("aiService")}>
      <span className="muted small">{t("aiLabel")}</span>
      <div className="seg">
        <ActionButton className={!online ? "on" : ""} aria-pressed={!online} onClick={() => choose("local")}>{t("sourceLocal")}</ActionButton>
        <ActionButton className={online ? "on" : ""} aria-pressed={online} onClick={() => choose("online")}>
          {t("sourceOnline")}{status.provider_name ? ` · ${status.provider_name}` : ""}</ActionButton>
      </div>
      {error && <span className="small" style={{ color: "var(--danger-text)" }}>{error}</span>}
      {connecting && (
        <div className="modal-back" onClick={() => setConnecting(false)}>
          <div className="modal" style={{ maxWidth: 560 }} role="dialog" aria-label={t("aiService")} onClick={(e) => e.stopPropagation()}>
            <h2 style={{ fontSize: 19 }}>{t("aiService")}</h2>
            {status.connections.length
              ? <ChooseConnected status={status} onChange={(s) => { statusCall = null; setStatus(s); setConnecting(false); }} />
              : <OnlineConnect status={status} onConnected={(s) => { statusCall = null; setStatus(s); setConnecting(false); }} />}
            <div className="row" style={{ justifyContent: "flex-end" }}><button className="btn" onClick={() => setConnecting(false)}>{t("cancel")}</button></div>
          </div>
        </div>
      )}
    </div>
  );
}
