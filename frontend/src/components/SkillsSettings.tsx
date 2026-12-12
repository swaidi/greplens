// Settings > Skills: the built-in and added skills, Find me a skill, add from a file, and the security check
// shown before any skill is added. Skills are text only: GrepLens never runs code from a skill.
import { useEffect, useRef, useState } from "react";
import { api, Profile, Workspace } from "../api";
import { DropMessage, DropOverlay, useFileDrop } from "../filedrop";
import { Key, useI18n } from "../i18n";
import { IconSearch, IconTrash } from "../icons";
import { openPage } from "./OnlineAI";

import { ActionButton } from "./ActionButton";
type Finding = { level: "block" | "warn" | "tool"; what: string; where: string };
type Check = { verdict: "ok" | "warn" | "blocked"; label: "works" | "partly" | "not_usable"; findings: Finding[]; long: boolean };
type Draft = { draft_id: string; name: string; description: string; source: { kind: string; repo?: string; page?: string; name?: string };
  files: string[]; scripts: string[]; preview: string; check: Check };
type Result = { source: "official" | "community"; name: string; description: string; repo: string; path: string; page: string;
  installs?: number; label: Check["label"]; verdict: Check["verdict"] };
type Search = { results: Result[]; problems: { source: string; message: string; browse: string }[] };
type Skill = Profile & { description?: string; body?: string; label?: string; skipped?: string[]; source?: { kind: string; repo?: string; page?: string } };

const LABEL: Record<Check["label"], Key> = { works: "skWorks", partly: "skPartly", not_usable: "skNotUsable" };
const LABEL_CLASS: Record<Check["label"], string> = { works: "ok", partly: "warn", not_usable: "bad" };

export function LabelPill({ label }: { label: Check["label"] }) {
  const { t } = useI18n();
  return <span className={`pill sk-${LABEL_CLASS[label]}`}>{t(LABEL[label])}</span>;
}

export default function SkillsSettings() {
  const { t, lang } = useI18n();
  const [skills, setSkills] = useState<Skill[]>([]);
  const [editing, setEditing] = useState<Partial<Skill> | null>(null);
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<"all" | "official" | "community">("all");
  const [labelFilter, setLabelFilter] = useState<"all" | Check["label"]>("all");
  const [found, setFound] = useState<Search | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const load = () => api.get<Skill[]>("/api/profiles").then(setSkills);
  useEffect(() => { load(); }, []);

  const find = async () => {
    setError(""); setSearching(true); setFound(null);
    try { setFound(await api.get<Search>(`/api/skills/search?q=${encodeURIComponent(query)}&source=${source}`)); }
    catch (e) { setError(String(e).replace(/^Error: /, "")); }
    finally { setSearching(false); }
  };
  const checkFile = async (file: File) => {
    setError(""); setBusy(file.name);
    try { setDraft(await api.upload<Draft>("/api/skills/check-file", file)); }
    catch (e) { setError(String(e).replace(/^Error: /, "")); }
    finally { setBusy(""); }
  };
  const checkRemote = async (r: Result) => {
    setError(""); setBusy(r.name);
    try { setDraft(await api.post<Draft>("/api/skills/check-remote", { repo: r.repo, path: r.path, source: r.source, page: r.page })); }
    catch (e) { setError(String(e).replace(/^Error: /, "")); }
    finally { setBusy(""); }
  };
  const drop = useFileDrop(".md,.txt,.markdown,.zip", ([f]) => checkFile(f));
  const shown = (found?.results ?? []).filter((r) => labelFilter === "all" || r.label === labelFilter);

  return (
    <div className="col" style={{ gap: 14, position: "relative" }} {...drop.props}>
      <DropOverlay active={drop.active} label={t("skDropHere")} />
      <DropMessage message={drop.message} />
      <h2 style={{ fontSize: 20 }}>{t("reviewCategories")}</h2>
      <p className="muted" style={{ margin: 0 }}>{t("categoriesHint")}</p>

      <div className="card col" style={{ gap: 10 }}>
        <strong>{t("skFind")}</strong>
        <textarea className="input" rows={2} dir="auto" placeholder={t("skFindPlaceholder")} value={query}
          onChange={(e) => setQuery(e.target.value)} />
        <div className="row wrap" style={{ gap: 8 }}>
          <div className="seg" role="group" aria-label={t("skSource")}>
            {(["all", "official", "community"] as const).map((s) => (
              <button key={s} className={source === s ? "on" : ""} aria-pressed={source === s} onClick={() => setSource(s)}>
                {t(s === "all" ? "skAllSources" : s === "official" ? "skOfficial" : "skCommunity")}</button>
            ))}
          </div>
          <ActionButton className="btn primary" disabled={query.trim().length < 2 || searching} onClick={find}>
            <IconSearch />{searching ? t("skSearching") : t("skFindBtn")}</ActionButton>
          <span className="grow" />
          <input ref={fileRef} type="file" hidden accept=".md,.txt,.markdown,.zip"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) checkFile(f); e.target.value = ""; }} />
          <button className="btn" onClick={() => fileRef.current?.click()} title={t("skDropHere")}>{t("skFromFile")}</button>
          <button className="btn" onClick={() => setEditing({ name: "", name_ar: "", focus: [], body: "" })}>{t("newCategory")}</button>
        </div>
        <span className="muted small">{t("skSourcesNote")}</span>
        {error && <div className="error-box small">{error}</div>}
        {busy && <span className="small">{t("skChecking", { s: busy })}</span>}
        {found && (
          <div className="col" style={{ gap: 8 }}>
            <div className="row wrap" style={{ gap: 6 }}>
              <span className="muted small">{t("skFilter")}</span>
              {(["all", "works", "partly", "not_usable"] as const).map((l) => (
                <button key={l} className={`chip ${labelFilter === l ? "on" : ""}`} aria-pressed={labelFilter === l}
                  onClick={() => setLabelFilter(l)}>{l === "all" ? t("skAllLabels") : t(LABEL[l])}</button>
              ))}
            </div>
            {found.problems.map((p) => (
              <div key={p.source} className="card row wrap small" style={{ background: "var(--soft2)" }}>
                <span className="grow">{t(p.source === "official" ? "skOfficial" : "skCommunity")}: {p.message}</span>
                <ActionButton className="btn small" onClick={() => openPage(p.browse)}>{t("skOpenBrowser")}</ActionButton>
              </div>
            ))}
            {shown.length === 0 && <span className="muted small">{t("skNoResults")}</span>}
            {shown.map((r) => (
              <div key={`${r.repo}/${r.path}`} className="card col" style={{ gap: 6 }}>
                <div className="row wrap" style={{ gap: 6 }}>
                  <strong className="grow">{r.name}</strong>
                  <span className="pill">{t(r.source === "official" ? "skOfficial" : "skCommunity")}</span>
                  <LabelPill label={r.label} />
                  {r.verdict === "blocked" && <span className="pill sk-bad">{t("skBlocked")}</span>}
                </div>
                {r.description && <span className="small" dir="auto">{r.description}</span>}
                <div className="row wrap muted small" style={{ gap: 12 }}>
                  <span dir="ltr">{r.repo}</span>
                  {!!r.installs && <span>{t("skInstalls", { n: r.installs.toLocaleString() })}</span>}
                  <span className="grow" />
                  <ActionButton className="btn small" onClick={() => openPage(r.page)}>{t("skView")}</ActionButton>
                  <ActionButton className="btn small primary" disabled={r.verdict === "blocked" || !!busy} onClick={() => checkRemote(r)}>{t("skCheckAdd")}</ActionButton>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {editing && (
        <div className="card col" style={{ background: "var(--soft2)" }}>
          <div className="grid2">
            <label className="col"><span>{t("name")} (EN)</span><input className="input" value={editing.name ?? ""} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></label>
            <label className="col"><span>{t("name")} (AR)</span><input className="input" dir="rtl" value={editing.name_ar ?? ""} onChange={(e) => setEditing({ ...editing, name_ar: e.target.value })} /></label>
          </div>
          <label className="col"><span>{t("focusAreas")}</span>
            <textarea className="input" rows={5} dir="auto" value={(editing.focus ?? []).join("\n")}
              onChange={(e) => setEditing({ ...editing, focus: e.target.value.split("\n") })} /></label>
          <label className="col"><span>{t("skInstructions")}</span>
            <textarea className="input" rows={6} dir="auto" value={editing.body ?? ""} onChange={(e) => setEditing({ ...editing, body: e.target.value })} /></label>
          <div className="row"><button className="btn" onClick={() => setEditing(null)}>{t("cancel")}</button>
            <ActionButton className="btn primary" disabled={!editing.name?.trim()} onClick={async () => {
              await api.post("/api/profiles", editing); setEditing(null); load(); }}>{t("save")}</ActionButton></div>
        </div>
      )}

      {skills.map((p) => (
        <div key={p.id} className="card row wrap">
          <span className="grow col" style={{ gap: 2, flexBasis: 260 }}>
            <span className="row wrap" style={{ gap: 6 }}><strong>{lang === "ar" ? p.name_ar : p.name}</strong>
              {p.label && p.label !== "works" && <LabelPill label={p.label as Check["label"]} />}</span>
            <span className="muted small" dir="auto">{p.description || p.focus.join(" · ")}</span>
            {p.source?.repo && <span className="muted small" dir="ltr">{p.source.repo}</span>}
          </span>
          <span className="muted small">{p.builtin ? t("builtin") : t("custom")}</span>
          {!p.source && <button className="btn small" onClick={() => setEditing({ ...p, id: p.builtin ? undefined : p.id,
            name: p.builtin ? `${p.name} (custom)` : p.name })}>{t("edit")}</button>}
          {!p.builtin && <ActionButton className="icon-btn" aria-label={t("delete")} onClick={async () => {
            await api.del(`/api/profiles/${p.id}`); load(); }}><IconTrash /></ActionButton>}
        </div>
      ))}

      {draft && <SkillApproval draft={draft} onClose={() => setDraft(null)} onAdded={() => { setDraft(null); load(); }} />}
    </div>
  );
}

/** The security report for a skill, the approval, and choosing the workspaces that use it. */
function SkillApproval({ draft, onClose, onAdded }: { draft: Draft; onClose: () => void; onAdded: () => void }) {
  const { t } = useI18n();
  const c = draft.check;
  const [summary, setSummary] = useState("");
  const [summaryErr, setSummaryErr] = useState("");
  const [agree, setAgree] = useState(false);
  const [added, setAdded] = useState<Skill | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    if (c.verdict === "blocked") return;
    api.post<{ summary: string }>("/api/skills/summary", { draft_id: draft.draft_id })
      .then((r) => setSummary(r.summary)).catch((e) => setSummaryErr(String(e).replace(/^Error: /, "")));
  }, [draft.draft_id]); // eslint-disable-line
  const add = async () => {
    setError("");
    try {
      setAdded(await api.post<Skill>("/api/skills/install", { draft_id: draft.draft_id, approve_warning: agree }));
      setWorkspaces(await api.get<Workspace[]>("/api/workspaces"));
    } catch (e) { setError(String(e).replace(/^Error: /, "")); }
  };
  const assign = async () => {
    if (!added) return;
    for (const ws of workspaces.filter((w) => picked.includes(w.id))) {
      const cats = [...ws.categories.filter((x) => x !== added.id), added.id].slice(-3);
      await api.patch(`/api/workspaces/${ws.id}`, { categories: cats });
    }
    onAdded();
  };
  const levelText: Record<Finding["level"], Key> = { block: "skFindingBlock", warn: "skFindingWarn", tool: "skFindingTool" };
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal col" style={{ maxWidth: 640, maxHeight: "90vh", overflow: "auto", gap: 12 }} role="dialog"
        aria-label={t("skCheckTitle")} onClick={(e) => e.stopPropagation()}>
        <h2 style={{ fontSize: 19 }}>{added ? t("skAddedTitle", { s: added.name }) : t("skCheckTitle")}</h2>
        {!added && (<>
          <div className="row wrap" style={{ gap: 6 }}><strong className="grow" dir="auto">{draft.name}</strong><LabelPill label={c.label} /></div>
          {draft.description && <span className="small" dir="auto">{draft.description}</span>}
          {c.verdict === "blocked" && <div className="error-box">{t("skBlockedMsg")}</div>}
          {c.verdict === "warn" && c.label === "not_usable" && <div className="warn-box">{t("skNotUsableMsg")}</div>}
          {c.verdict === "warn" && c.label === "partly" && <div className="warn-box">{t("skPartlyMsg")}</div>}
          {c.verdict === "warn" && c.label === "works" && <div className="warn-box">{t("skHiddenMsg")}</div>}
          {c.verdict === "ok" && <div className="card small" style={{ background: "var(--ok-bg)", borderColor: "var(--ok-line)", color: "var(--ok-text)" }}>{t("skOkMsg")}</div>}
          {c.long && <span className="muted small">{t("skLongNote")}</span>}
          {c.findings.length > 0 && (
            <div className="col" style={{ gap: 4 }}>
              <strong className="small">{t("skFindings")}</strong>
              {c.findings.map((f, i) => (
                <div key={i} className="small"><span className={`pill sk-${f.level === "block" ? "bad" : "warn"}`}>{t(levelText[f.level])}</span> {f.what}
                  {f.where && <div className="muted" dir="auto" style={{ marginInlineStart: 8 }}>“{f.where}”</div>}</div>
              ))}
            </div>
          )}
          {draft.scripts.length > 0 && <span className="muted small">{t("skScriptsSkipped", { n: String(draft.scripts.length) })}</span>}
          {c.verdict !== "blocked" && (
            <div className="col" style={{ gap: 4 }}>
              <strong className="small">{t("skAiSummary")}</strong>
              {summary ? <div className="small" dir="auto" style={{ whiteSpace: "pre-wrap" }}>{summary}</div>
                : summaryErr ? <span className="muted small">{summaryErr}</span> : <span className="muted small">{t("skSummarizing")}</span>}
            </div>
          )}
          <details><summary className="small">{t("skPreview")}</summary>
            <pre className="small" dir="auto" style={{ whiteSpace: "pre-wrap", maxHeight: 240, overflow: "auto" }}>{draft.preview}</pre></details>
          {c.verdict === "warn" && (
            <label className="row small" style={{ gap: 8, alignItems: "flex-start" }}>
              <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} style={{ marginTop: 3 }} />
              <span>{t("skApprove")}</span></label>
          )}
          {error && <div className="error-box small">{error}</div>}
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <button className="btn" onClick={onClose}>{c.verdict === "blocked" ? t("close") : t("cancel")}</button>
            {c.verdict !== "blocked" && <ActionButton className="btn primary" disabled={c.verdict === "warn" && !agree} onClick={add}>{t("skAdd")}</ActionButton>}
          </div>
        </>)}
        {added && (<>
          <span className="small">{t("skAssign")}</span>
          <div className="col" style={{ gap: 6 }}>
            {workspaces.map((w) => (
              <label key={w.id} className="row small" style={{ gap: 8 }}>
                <input type="checkbox" checked={picked.includes(w.id)}
                  onChange={() => setPicked(picked.includes(w.id) ? picked.filter((x) => x !== w.id) : [...picked, w.id])} />
                <span>{w.name}{w.categories.length >= 3 ? ` · ${t("skReplacesOldest")}` : ""}</span></label>
            ))}
            {workspaces.length === 0 && <span className="muted small">{t("noWorkspaces")}</span>}
          </div>
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <button className="btn" onClick={onAdded}>{t("skLater")}</button>
            <ActionButton className="btn primary" disabled={!picked.length} onClick={assign}>{t("skUseInWorkspaces")}</ActionButton>
          </div>
        </>)}
      </div>
    </div>
  );
}
