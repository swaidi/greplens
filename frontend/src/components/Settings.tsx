import { useEffect, useState } from "react";
import { api, appVersion, Profile } from "../api";
import { Key, useI18n } from "../i18n";
import { IconBack, IconTrash } from "../icons";
import type { View } from "../App";
import type { Existing } from "./Setup";
import PenTest from "./PenTest";
import { openFeedback } from "./Feedback";
import { HelpButton } from "./Tour";
import { applyTheme, Theme } from "../theme";
import { Update, UpdateOffer } from "./Home";
import { OnlineSettings } from "./OnlineAI";

type Hardware = { cpu: string; cores: number; ram_gb: number; dedicated_gpu: string | null; gpus: string[]; measured: Record<string, number> };
type ModelsInfo = { installed: Record<string, { name: string; path: string; source: string; id?: string }>; existing: Existing[];
  updates: { role: string; new: string; size_gb: number; id: string }[]; engine: Record<string, boolean>;
  manifest: { id: string; role: string; name: string; size_gb: number }[]; default_folder: string;
  unfinished: { model_id: string; name: string; folder: string; done_gb: number }[] };
type DlProgress = { items: Record<string, { status: string; done_bytes: number; total: number; message: string }> };
type Settings = { theme?: Theme; view?: "split" | "margin" | "page"; language: string; update_check: boolean; author: string; models_dir: string; engine: string };
type Term = { id: string; en: string; ar: string };
const SECTIONS: Key[] = ["aiService", "deviceModels", "appearance", "language", "reviewCategories", "glossary", "penTest", "updates", "about"];
const roleOf = (e: Existing) => (e as Existing & { role?: string }).role ?? "";
const ROLE: Record<string, Key> = { fast: "feat_qa", review: "feat_review", embed: "feat_search" };

export default function SettingsView({ go, back }: { go: (v: View) => void; back: View }) {
  const { t, lang, setLang } = useI18n();
  const [section, setSection] = useState<Key>("aiService");
  const [dl, setDl] = useState<DlProgress | null>(null);
  const downloading = !!dl && Object.values(dl.items).some((x) => ["queued", "downloading", "verifying"].includes(x.status));
  useEffect(() => {
    if (!downloading) return;
    const timer = setInterval(async () => {
      const p = await api.get<DlProgress>("/api/models/progress");
      setDl(p);
      if (!Object.values(p.items).some((x) => ["queued", "downloading", "verifying"].includes(x.status))) api.get<ModelsInfo>("/api/models").then(setModels);
    }, 1000);
    return () => clearInterval(timer);
  }, [downloading]);
  const download = async (id: string, folder?: string) => {
    setDl(await api.post<DlProgress>("/api/models/download", { ids: [id], folder: folder ?? models?.default_folder ?? "" }));
  };
  const dlLabel = (id: string) => {
    const st = dl?.items[id];
    if (!st) return null;
    if (st.status === "downloading" && st.total) return `${Math.floor((st.done_bytes / st.total) * 100)}%`;
    if (st.status === "error") return st.message;
    return t((({ done: "verified", queued: "queued", verifying: "verifying", paused: "paused" } as Record<string, Key>)[st.status]) ?? "queued");
  };
  const [settings, setSettings] = useState<Settings | null>(null);
  const [hw, setHw] = useState<Hardware | null>(null);
  const [models, setModels] = useState<ModelsInfo | null>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [terms, setTerms] = useState<Term[]>([]);
  const [editing, setEditing] = useState<Partial<Profile> | null>(null);
  const [term, setTerm] = useState({ en: "", ar: "" });
  const [updateMsg, setUpdateMsg] = useState("");
  const [update, setUpdate] = useState<Update | null>(null);
  const [checking, setChecking] = useState(false);
  const [scanFolder, setScanFolder] = useState("");
  const [scanMsg, setScanMsg] = useState("");
  const [version, setVersion] = useState("");
  useEffect(() => { appVersion().then(setVersion); }, []);

  const load = () => {
    api.get<Settings>("/api/settings").then(setSettings);
    api.get<Hardware>("/api/hardware").then(setHw);
    api.get<ModelsInfo>("/api/models").then(setModels);
    api.get<Profile[]>("/api/profiles").then(setProfiles);
    api.get<Term[]>("/api/glossary").then(setTerms);
  };
  useEffect(load, []);
  const patch = async (body: Partial<Settings>) => setSettings(await api.patch<Settings>("/api/settings", body));

  return (
    <div>
      <header className="topbar">
        <button className="btn" onClick={() => go(back)}><IconBack />{t("back")}</button>
        <h1 style={{ fontSize: 18 }}>{t("settings")}</h1>
        <span className="grow" />
        <HelpButton />
      </header>
      <div className="page" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", gap: 24 }}>
        <nav className="settings-nav" aria-label={t("settings")}>
          {SECTIONS.map((s) => <button key={s} data-tour={`set-${s}`} className={section === s ? "on" : ""} onClick={() => setSection(s)}>{t(s)}</button>)}
        </nav>
        <section className="card col" style={{ flex: "999 1 560px", minWidth: 0, padding: "24px 26px", gap: 16 }}>
          {section !== "aiService" && <h2 style={{ fontSize: 20 }}>{t(section)}</h2>}
          {section === "aiService" && <OnlineSettings />}

          {section === "deviceModels" && hw && models && (
            <>
              <div className="grid3">
                <div className="card"><div className="muted small">{t("processor")}</div><strong>{hw.cpu}</strong>
                  {models.engine.native_arm64 && <div className="muted small">{t("armNative")}</div>}</div>
                <div className="card"><div className="muted small">{t("memory")}</div><strong>{hw.ram_gb} GB</strong></div>
                <div className="card"><div className="muted small">{t("graphics")}</div><strong>{hw.dedicated_gpu ?? t("noneDetected")}</strong></div>
              </div>
              {(["fast", "review", "embed"] as const).map((role) => {
                const m = models.installed[role];
                return (
                  <div key={role} className="card row wrap" style={{ justifyContent: "space-between" }}>
                    <span className="col" style={{ gap: 0 }}><strong>{m?.name ?? "—"}</strong>
                      <span className="muted small">{t(ROLE[role])} {m ? `· ${m.source}` : ""}</span>
                      {m && <span className="muted small" dir="ltr">{m.path}</span>}</span>
                    <span className="small">{hw.measured[role] ? `${t("measured")}: ${hw.measured[role]} ${t("wordsPerSec")}` : ""}</span>
                    <span className="row">
                      <span className={`pill ${m ? "ok" : "warn"}`}>{m ? t("installed") : t("notInstalled")}</span>
                      {!m && (() => {
                        const rec = models.manifest.find((x) => x.role === role);
                        if (!rec) return null;
                        const label = dlLabel(rec.id);
                        return label ? <span className="small">{rec.name}: {label}</span>
                          : <button className="btn small primary" onClick={() => download(rec.id)}>{t("downloadModel", { n: rec.name, g: rec.size_gb })}</button>;
                      })()}
                    </span>
                  </div>
                );
              })}
              {models.unfinished.map((u) => (
                <div key={u.model_id} className="card row wrap" style={{ justifyContent: "space-between", background: "var(--warn-bg, var(--soft2))" }}>
                  <span className="col" style={{ gap: 0 }}><strong>{t("unfinishedDownload", { n: u.name })}</strong>
                    <span className="muted small" dir="ltr">{u.folder} · {u.done_gb} GB</span></span>
                  {dlLabel(u.model_id) ? <span className="small">{dlLabel(u.model_id)}</span>
                    : <button className="btn primary" onClick={() => download(u.model_id, u.folder)}>{t("continueDownload")}</button>}
                </div>
              ))}
              <div className="card col" style={{ background: "var(--soft2)" }}>
                <strong>{t("haveFiles")}</strong>
                <span className="muted small">{t("modelFilesHint")} {t("haveFilesHint")}</span>
                <div className="row">
                  <input className="input grow" dir="ltr" placeholder={settings?.models_dir || "D:\\dev\\GrepLens\\Models"} value={scanFolder}
                    onChange={(e) => setScanFolder(e.target.value)} />
                  <button className="btn" disabled={!scanFolder.trim()} onClick={async () => {
                    try {
                      const r = await api.post<{ existing: Existing[] }>("/api/models/scan", { folder: scanFolder });
                      setModels({ ...models, existing: r.existing }); setScanMsg(t("scanResult", { n: r.existing.length }));
                      api.get<Settings>("/api/settings").then(setSettings);
                    } catch (e) { setScanMsg(String(e).replace(/^Error: /, "")); }
                  }}>{t("scanFolder")}</button>
                </div>
                {scanMsg && <span className="small">{scanMsg}</span>}
                {models.existing.filter((e) => models.installed[roleOf(e)]?.path !== e.path).map((e) => (
                  <div key={e.path} className="row wrap" style={{ justifyContent: "space-between", background: "var(--panel)", padding: "8px 10px", borderRadius: 8 }}>
                    <span className="col" style={{ gap: 0 }}><strong>{e.label}</strong><span className="muted small" dir="ltr">{e.source} · {e.path}</span></span>
                    <button className="btn small primary" onClick={async () => {
                      await api.post("/api/models/reuse", { model_id: e.model_id, path: e.path, source: e.source, ollama_name: e.ollama_name });
                      api.get<ModelsInfo>("/api/models").then(setModels);
                    }}>{t("useFile")}</button>
                  </div>
                ))}
              </div>
              {models.updates.map((u) => <div key={u.role} className="banner" style={{ borderRadius: 10 }}>{t("modelUpdate", { n: u.new, g: u.size_gb })}</div>)}
              <div className="row wrap"><button className="btn primary" onClick={async () => { await api.patch("/api/settings", { setup_complete: false }); window.location.reload(); }}>{t("runSetup")}</button></div>
            </>
          )}

          {section === "appearance" && settings && (
            <div className="col">
              {(["system", "light", "dark"] as const).map((th) => (
                <button key={th} className={`mode-card ${(settings.theme ?? "system") === th ? "on" : ""}`}
                  aria-pressed={(settings.theme ?? "system") === th}
                  onClick={() => { applyTheme(th); patch({ theme: th }); }}>
                  <span className="radio" /><span className="col" style={{ gap: 0 }}>
                    <strong>{t(th === "system" ? "themeSystem" : th === "light" ? "themeLight" : "themeDark")}</strong>
                    <span className="muted small">{t(th === "system" ? "themeSystemHint" : th === "light" ? "themeLightHint" : "themeDarkHint")}</span></span>
                </button>
              ))}
              <h3 style={{ fontSize: 15, marginTop: 10 }}>{t("notesView")}</h3>
              {(["split", "margin", "page"] as const).map((v) => (
                <button key={v} className={`mode-card ${(settings.view ?? "split") === v ? "on" : ""}`} aria-pressed={(settings.view ?? "split") === v}
                  onClick={() => patch({ view: v })}>
                  <span className="radio" /><span className="col" style={{ gap: 0 }}>
                    <strong>{t(v === "split" ? "viewSplit" : v === "margin" ? "viewMargin" : "viewPage")}</strong>
                    <span className="muted small">{t(v === "split" ? "viewSplitHint" : v === "margin" ? "viewMarginHint" : "viewPageHint")}</span></span>
                </button>
              ))}
              <span className="muted small">{t("gesturesHint")}</span>
            </div>
          )}

          {section === "language" && (
            <div className="col">
              {(["en", "ar"] as const).map((l) => (
                <button key={l} className={`mode-card ${lang === l ? "on" : ""}`} onClick={() => setLang(l)}>
                  <span className="radio" /><span className="col" style={{ gap: 0 }}><strong>{l === "en" ? "English" : "العربية · Arabic"}</strong>
                    <span className="muted small">{l === "en" ? "Default" : "Full right-to-left layout"}</span></span>
                </button>
              ))}
            </div>
          )}

          {section === "reviewCategories" && (
            <>
              <p className="muted" style={{ margin: 0 }}>{t("categoriesHint")}</p>
              <div><button className="btn primary" onClick={() => setEditing({ name: "", name_ar: "", focus: [] })}>+ {t("newCategory")}</button></div>
              {editing && (
                <div className="card col" style={{ background: "var(--soft2)" }}>
                  <div className="grid2">
                    <label className="col"><span>{t("name")} (EN)</span><input className="input" value={editing.name ?? ""} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></label>
                    <label className="col"><span>{t("name")} (AR)</span><input className="input" dir="rtl" value={editing.name_ar ?? ""} onChange={(e) => setEditing({ ...editing, name_ar: e.target.value })} /></label>
                  </div>
                  <label className="col"><span>{t("focusAreas")}</span>
                    <textarea className="input" rows={6} dir="auto" value={(editing.focus ?? []).join("\n")}
                      onChange={(e) => setEditing({ ...editing, focus: e.target.value.split("\n") })} /></label>
                  <div className="row"><button className="btn" onClick={() => setEditing(null)}>{t("cancel")}</button>
                    <button className="btn primary" disabled={!editing.name?.trim()} onClick={async () => {
                      await api.post("/api/profiles", editing); setEditing(null); api.get<Profile[]>("/api/profiles").then(setProfiles); }}>{t("save")}</button></div>
                </div>
              )}
              {profiles.map((p) => (
                <div key={p.id} className="card row wrap">
                  <span className="grow col" style={{ gap: 0, flexBasis: 260 }}><strong>{lang === "ar" ? p.name_ar : p.name}</strong>
                    <span className="muted small">{p.focus.join(" · ")}</span></span>
                  <span className="muted small">{p.builtin ? t("builtin") : t("custom")}</span>
                  <button className="btn small" onClick={() => setEditing({ ...p, id: p.builtin ? undefined : p.id, name: p.builtin ? `${p.name} (custom)` : p.name })}>{t("edit")}</button>
                  {!p.builtin && <button className="icon-btn" aria-label={t("delete")} onClick={async () => {
                    await api.del(`/api/profiles/${p.id}`); api.get<Profile[]>("/api/profiles").then(setProfiles); }}><IconTrash /></button>}
                </div>
              ))}
            </>
          )}

          {section === "glossary" && (
            <>
              <p className="muted" style={{ margin: 0 }}>{t("glossaryHint")}</p>
              <div className="row wrap">
                <input className="input" style={{ flex: "1 1 200px" }} placeholder={t("english")} value={term.en} onChange={(e) => setTerm({ ...term, en: e.target.value })} />
                <input className="input" style={{ flex: "1 1 200px" }} dir="rtl" placeholder={t("arabic")} value={term.ar} onChange={(e) => setTerm({ ...term, ar: e.target.value })} />
                <button className="btn primary" disabled={!term.en.trim() || !term.ar.trim()} onClick={async () => {
                  await api.post("/api/glossary", term); setTerm({ en: "", ar: "" }); api.get<Term[]>("/api/glossary").then(setTerms); }}>{t("addTerm")}</button>
              </div>
              <div className="card" style={{ padding: 0 }}>
                {terms.map((g) => (
                  <div key={g.id} className="row" style={{ padding: "10px 14px", borderBottom: "1px solid var(--line2)" }}>
                    <span className="grow" dir="ltr">{g.en}</span><span className="grow" dir="rtl" style={{ fontWeight: 600 }}>{g.ar}</span>
                    <button className="icon-btn" aria-label={t("delete")} onClick={async () => { await api.del(`/api/glossary/${g.id}`); setTerms(terms.filter((x) => x.id !== g.id)); }}><IconTrash /></button>
                  </div>
                ))}
              </div>
            </>
          )}

          {section === "updates" && settings && (
            <>
              <button className="mode-card" style={{ justifyContent: "space-between" }} aria-pressed={settings.update_check}
                onClick={() => patch({ update_check: !settings.update_check })}>
                <span className="col" style={{ gap: 0 }}><strong>{t("checkUpdates")}</strong><span className="muted small">{t("checkUpdatesHint")}</span></span>
                <span className={`toggle ${settings.update_check ? "on" : ""}`} />
              </button>
              <div className="row wrap">
                <button className="btn" disabled={checking} onClick={async () => {
                  setChecking(true); setUpdateMsg(""); setUpdate(null);
                  try {
                    const r = await api.get<Update>("/api/updates?force=true");
                    if (r.error) setUpdateMsg(r.error);
                    else if (r.available) setUpdate(r);
                    else setUpdateMsg(t("upToDate"));
                  } catch (e) { setUpdateMsg(String(e).replace(/^Error: /, "")); }
                  setChecking(false);
                }}>{checking ? t("checking") : t("checkNow")}</button>
                <span className="muted">{updateMsg}</span>
              </div>
              {update && <UpdateOffer update={update} inline onDismiss={() => setUpdate(null)} />}
              <span className="muted small">{t("version")}: {version || update?.current || "—"}</span>
            </>
          )}

          {section === "penTest" && <PenTest />}

          {section === "about" && settings && (
            <>
              <label className="col" style={{ maxWidth: 360 }}><span>{t("yourName")}</span>
                <input className="input" defaultValue={settings.author} onBlur={(e) => patch({ author: e.target.value.trim() || "You" })} /></label>
              <div className="row" style={{ gap: 10 }}>
                <button className="btn" onClick={openFeedback}>{t("reportTitle")}</button>
              </div>
              <div className="muted">GrepLens {version} · AGPL-3.0 · github.com/swaidi/greplens</div>
              <div className="muted small">OCR by GrepAll · llama.cpp · LlamaIndex · LangGraph · Chroma · PyMuPDF · pdf.js</div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
