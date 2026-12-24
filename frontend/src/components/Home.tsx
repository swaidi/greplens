import { useEffect, useRef, useState } from "react";
import { TipsButton } from "./Tips";
import { NetBadge } from "./Notify";
import { api, appVersion, Profile, Workspace } from "../api";
import { useI18n } from "../i18n";
import { DropMessage, DropOverlay, useFileDrop } from "../filedrop";
import { IconDownload, IconGear, IconShare, IconTrash, Logo } from "../icons";
import { HomeAiSwitch, OnlineProblem } from "./OnlineAI";
import { ExportDialog } from "./PackageExport";
import PenTest from "./PenTest";
import type { View } from "../App";
import { HelpButton } from "./Tour";

import { ActionButton } from "./ActionButton";
export type Update = { checked?: boolean; available?: boolean; latest?: string; asset?: string | null; error?: string; current?: string };
type Install = { status: string; done: number; total: number; message: string };

/** Shows an available update with Update now / Remind me later, and the download progress. */
export function UpdateOffer({ update, onDismiss, inline = false }: { update: Update; onDismiss?: () => void; inline?: boolean }) {
  const { t } = useI18n();
  const [inst, setInst] = useState<Install | null>(null);
  useEffect(() => {
    if (!inst || !["downloading", "starting"].includes(inst.status)) return;
    const timer = setInterval(() => api.get<Install>("/api/updates/progress").then(setInst), 700);
    return () => clearInterval(timer);
  }, [inst?.status]); // eslint-disable-line
  const start = async () => {
    try { setInst(await api.post<Install>("/api/updates/install", { asset: update.asset })); }
    catch (e) { setInst({ status: "error", done: 0, total: 0, message: String(e).replace(/^Error: /, "") }); }
  };
  const pct = inst?.total ? Math.round((inst.done / inst.total) * 100) : 0;
  return (
    <div className={inline ? "card col" : "banner"} role="status" style={inline ? { borderColor: "var(--accent-line)" } : undefined}>
      <span className="grow"><strong>{t("updateAvailable", { v: update.latest ?? "" })}</strong></span>
      {!inst && (
        <div className="row">
          <ActionButton className="btn primary" disabled={!update.asset} onClick={start}>{t("updateNow")}</ActionButton>
          <button className="btn" onClick={() => { api.post("/api/updates/later"); onDismiss?.(); }}>{t("remindLater")}</button>
        </div>
      )}
      {inst && inst.status === "downloading" && (
        <div className="col" style={{ minWidth: 240 }}>
          <span className="small">{t("updDownloading")} {pct}%</span>
          <div className="bar"><div style={{ width: `${pct}%` }} /></div>
        </div>
      )}
      {inst && ["starting", "started"].includes(inst.status) && <span className="small">{t("updStarting")}</span>}
      {inst && inst.status === "opened" && <span className="small">{t("updOpenedDeb")}</span>}
      {inst && inst.status === "opened-win" && <span className="small">{t("updOpenedWin")}</span>}
      {inst && inst.status === "error" && (
        <span className="small" style={{ color: "var(--danger-text)" }}>{inst.message}
          <ActionButton className="btn small" style={{ marginInlineStart: 8 }} onClick={start}>{t("retry")}</ActionButton></span>
      )}
    </div>
  );
}

export function UpdateBanner() {
  const [update, setUpdate] = useState<Update | null>(null);
  useEffect(() => { api.get<Update>("/api/updates").then(setUpdate).catch(() => {}); }, []);
  if (!update?.available) return null;
  return <UpdateOffer update={update} onDismiss={() => setUpdate(null)} />;
}

export function SkillPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const { lang } = useI18n();
  const [profiles, setProfiles] = useState<Profile[]>([]);
  useEffect(() => { api.get<Profile[]>("/api/profiles").then(setProfiles); }, []);
  const toggle = (id: string) => {
    if (value.includes(id)) onChange(value.filter((x) => x !== id));
    else onChange(value.length < 3 ? [...value, id] : [...value.slice(1), id]);
  };
  return (
    <div className="row wrap">
      {profiles.map((p) => (
        <button key={p.id} className={`chip ${value.includes(p.id) ? "on" : ""}`} aria-pressed={value.includes(p.id)}
          onClick={() => toggle(p.id)}>{lang === "ar" ? p.name_ar : p.name}</button>
      ))}
    </div>
  );
}

export default function Home({ go }: { go: (v: View) => void }) {
  const { t, lang } = useI18n();
  const [items, setItems] = useState<Workspace[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [skills, setSkills] = useState<string[]>(["general"]);
  const [localOnly, setLocalOnly] = useState(false);
  const [message, setMessage] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState<string[] | null>(null);
  const [exporting, setExporting] = useState<string[] | null>(null);
  const [penTest, setPenTest] = useState(false);
  const pick = (id: string) => setSelected(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  const nameOf = (id: string) => items.find((w) => w.id === id)?.name ?? id;
  const removeMany = async (ids: string[]) => {
    await api.post("/api/workspaces/delete", { ids });
    setConfirmDelete(null); setSelected([]); setSelecting(false); load();
  };
  const [version, setVersion] = useState("");
  useEffect(() => { appVersion().then(setVersion); }, []);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = () => api.get<Workspace[]>("/api/workspaces").then(setItems);
  useEffect(() => { load(); api.get<Profile[]>("/api/profiles").then(setProfiles); }, []);
  const skillName = (id: string) => { const p = profiles.find((x) => x.id === id); return p ? (lang === "ar" ? p.name_ar : p.name) : id; };

  const create = async () => {
    const ws = await api.post<Workspace>("/api/workspaces", { name, skills, local_only: localOnly });
    setCreating(false);
    go({ name: "workspace", id: ws.id });
  };
  const importPkg = async (file: File) => {
    try {
      const r = await api.upload<{ workspace_id: string; name: string; notes: number; documents: number;
        workspaces: { name: string }[]; skills: number; skipped_skills: { name: string }[] }>("/api/packages/import", file);
      const who = r.workspaces.length > 1 ? `${r.workspaces.length} ${t("workspacesCount")}` : r.name;
      setMessage(`${who}: +${r.documents} ${t("documents")}, +${r.notes} ${t("notesCount")}`
        + (r.skills ? `, +${r.skills} ${t("skillsCount")}` : "")
        + (r.skipped_skills.length ? `. ${t("pkgSkippedSkills")}: ${r.skipped_skills.map((s) => s.name).join(", ")}` : ""));
      load();
    } catch (e) { setMessage(String(e)); }
  };
  const pkgDrop = useFileDrop(".greplens,.zip", ([f]) => importPkg(f));

  return (
    <div {...pkgDrop.props} style={{ minHeight: "100vh" }}>
      <DropOverlay active={pkgDrop.active} label={t("dropPackage")} full />
      <DropMessage message={pkgDrop.message} />
      <header className="topbar">
        <span className="brand"><Logo />GrepLens{version && <span className="muted small" style={{ fontWeight: 500, marginInlineStart: 6 }}>{version}</span>}</span>
        <span className="grow" />
        <button className="btn" data-tour="pen-test" onClick={() => setPenTest(true)}>{t("penTest")}</button>
        <NetBadge />
        <TipsButton />
        <HelpButton />
        <button className="icon-btn" data-tip="settings" aria-label={t("settings")} onClick={() => go({ name: "settings" })}><IconGear /></button>
      </header>
      <OnlineProblem />
      <UpdateBanner />
      <main className="page">
        <div className="row wrap" style={{ alignItems: "flex-end", gap: 12 }}>
          <div className="grow" style={{ flexBasis: 300 }}>
            <h1 style={{ fontSize: 26, marginBottom: 4 }}>{t("workspaces")}</h1>
            <p className="muted" style={{ margin: 0 }}>{t("workspacesHint")}</p>
          </div>
          <input ref={fileRef} type="file" accept=".greplens,.zip" hidden
            onChange={(e) => { const f = e.target.files?.[0]; if (f) importPkg(f); e.target.value = ""; }} />
          <button className="btn big" data-tour="import" onClick={() => fileRef.current?.click()}><IconDownload />{t("importPackage")}</button>
          <button className="btn big primary" data-tour="new-ws" onClick={() => { setName(""); setSkills(["general"]); setLocalOnly(false); setCreating(true); }}>+ {t("newWorkspace")}</button>
        </div>
        <div className="row wrap" style={{ justifyContent: "space-between", gap: 10 }}>
          <HomeAiSwitch onSettings={() => go({ name: "settings" })} />
          {items.length > 0 && (!selecting
            ? <button className="btn" data-tip="select" onClick={() => { setSelecting(true); setSelected([]); }}>{t("selectWorkspaces")}</button>
            : <span className="row wrap">
                <span className="muted small">{t("nSelected", { n: String(selected.length) })}</span>
                <button className="btn" onClick={() => setSelected(selected.length === items.length ? [] : items.map((w) => w.id))}>
                  {selected.length === items.length ? t("selectNone") : t("selectAll")}</button>
                <button className="btn" disabled={!selected.length} onClick={() => setExporting(selected)}><IconShare />{t("exportSelected")}</button>
                <button className="btn danger" disabled={!selected.length} onClick={() => setConfirmDelete(selected)}><IconTrash />{t("deleteSelected")}</button>
                <button className="btn" onClick={() => { setSelecting(false); setSelected([]); }}>{t("cancel")}</button>
              </span>)}
        </div>
        {message && <div className="card small">{message}</div>}
        {items.length === 0 && <div className="card muted">{t("noWorkspaces")}</div>}
        <div className="grid-cards">
          {items.map((w) => (
            <div key={w.id} className={`ws-card-wrap ${selected.includes(w.id) ? "picked" : ""}`}>
            <button className="ws-card" aria-pressed={selecting ? selected.includes(w.id) : undefined}
              onClick={() => selecting ? pick(w.id) : go({ name: "workspace", id: w.id })}>
              <div className="row wrap">
                {selecting && <input type="checkbox" tabIndex={-1} readOnly checked={selected.includes(w.id)} aria-hidden="true" />}
                {w.skills.map((c) => <span key={c} className="pill">{skillName(c)}</span>)}
                {!!w.local_only && <span className="pill" title={t("keptLocalHint")}>🔒 {t("keptLocal")}</span>}</div>
              <div style={{ fontSize: 17, fontWeight: 700 }}>{w.name}</div>
              <div className="row wrap muted small" style={{ gap: "6px 16px" }}>
                <span>{String(w.documents)} {t("documents")}</span>
                <span>{w.notes} {t("notesCount")}{(w.authors ?? 0) > 1 ? ` · ${w.authors} ${t("authors")}` : ""}</span>
                <span>{w.findings} {t("findingsCount")}</span>
              </div>
              <div className="muted small" style={{ paddingTop: 10, borderTop: "1px solid var(--line2)" }}>
                {new Date(w.updated * 1000).toLocaleDateString(lang === "ar" ? "ar-SA" : "en-GB")}
              </div>
            </button>
            {!selecting && <button className="icon-btn ws-card-del" aria-label={t("deleteWorkspace")} title={t("deleteWorkspace")}
              onClick={() => setConfirmDelete([w.id])}><IconTrash /></button>}
            </div>
          ))}
        </div>
      </main>
      {creating && (
        <div className="modal-back" onClick={() => setCreating(false)}>
          <div className="modal" role="dialog" aria-label={t("newWorkspace")} onClick={(e) => e.stopPropagation()}>
            <h2 style={{ fontSize: 19 }}>{t("newWorkspace")}</h2>
            <label className="col"><span>{t("name")}</span>
              <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && name.trim() && create()} /></label>
            <div className="col"><span>{t("skillsLabel")} <span className="muted small">· {t("selectUpTo3")}</span></span>
              <SkillPicker value={skills} onChange={setSkills} /></div>
            <label className="row" style={{ gap: 8, alignItems: "flex-start" }}>
              <input type="checkbox" checked={localOnly} onChange={(e) => setLocalOnly(e.target.checked)} style={{ marginTop: 3 }} />
              <span className="col" style={{ gap: 0 }}><span>{t("keepOnComputer")}</span><span className="muted small">{t("keepOnComputerHint")}</span></span>
            </label>
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <button className="btn" onClick={() => setCreating(false)}>{t("cancel")}</button>
              <ActionButton className="btn primary" disabled={!name.trim()} onClick={create}>{t("create")}</ActionButton>
            </div>
          </div>
        </div>
      )}
      {confirmDelete && (
        <div className="modal-back" onClick={() => setConfirmDelete(null)}>
          <div className="modal" style={{ maxWidth: 480 }} role="alertdialog" aria-label={t("deleteWorkspace")} onClick={(e) => e.stopPropagation()}>
            <h2 style={{ fontSize: 19 }}>{confirmDelete.length > 1 ? t("deleteNWorkspaces", { n: String(confirmDelete.length) }) : t("deleteWorkspace")}</h2>
            <ul className="small" style={{ margin: 0, paddingInlineStart: 20 }}>{confirmDelete.map((id) => <li key={id}><strong>{nameOf(id)}</strong></li>)}</ul>
            <p className="small" style={{ margin: 0 }}>{t("deleteWorkspaceWarn")}</p>
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <button className="btn" onClick={() => setConfirmDelete(null)}>{t("cancel")}</button>
              <ActionButton className="btn danger" onClick={() => removeMany(confirmDelete)}>{t("deletePermanently")}</ActionButton>
            </div>
          </div>
        </div>
      )}
      {exporting && <ExportDialog ids={exporting} names={exporting.map(nameOf)} onClose={() => setExporting(null)} />}
      {penTest && (
        <div className="modal-back" onClick={() => setPenTest(false)}>
          <div className="modal" style={{ maxWidth: 720 }} role="dialog" aria-label={t("penTest")} onClick={(e) => e.stopPropagation()}>
            <PenTest />
            <div className="row" style={{ justifyContent: "flex-end" }}><button className="btn" onClick={() => setPenTest(false)}>{t("close")}</button></div>
          </div>
        </div>
      )}
    </div>
  );
}
