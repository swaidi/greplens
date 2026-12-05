import { useState } from "react";
import { download } from "../api";
import { Key, useI18n } from "../i18n";

/** What a shared package can contain. "workspace" is the part GrepLens opens; the rest are ordinary files
 * anyone can open without GrepLens. */
export const PACKAGE_PARTS: { id: string; label: Key; hint: Key }[] = [
  { id: "workspace", label: "pkgWorkspace", hint: "pkgWorkspaceHint" },
  { id: "original", label: "pkgOriginal", hint: "pkgOriginalHint" },
  { id: "mindmap", label: "pkgMindmap", hint: "pkgMindmapHint" },
  { id: "annotated", label: "pkgAnnotated", hint: "pkgAnnotatedHint" },
  { id: "notes", label: "pkgNotes", hint: "pkgNotesHint" },
  { id: "report", label: "pkgReport", hint: "pkgReportHint" },
  { id: "skills", label: "pkgSkills", hint: "pkgSkillsHint" },
  { id: "readme", label: "pkgReadme", hint: "pkgReadmeHint" },
];

/** Choose what to include, then download one ZIP (one workspace) or a ZIP of packages (several). */
export function ExportDialog({ ids, names, onClose }: { ids: string[]; names: string[]; onClose: () => void }) {
  const { t } = useI18n();
  const [parts, setParts] = useState<string[]>(PACKAGE_PARTS.map((p) => p.id));
  const toggle = (id: string) => setParts(parts.includes(id) ? parts.filter((x) => x !== id) : [...parts, id]);
  const go = () => {
    const include = encodeURIComponent(parts.join(","));
    download(ids.length === 1 ? `/api/workspaces/${ids[0]}/package?include=${include}`
      : `/api/packages/export?ids=${encodeURIComponent(ids.join(","))}&include=${include}`);
    onClose();
  };
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 560 }} role="dialog" aria-label={t("exportTitle")} onClick={(e) => e.stopPropagation()}>
        <h2 style={{ fontSize: 19 }}>{t("exportTitle")}</h2>
        <p className="muted small" style={{ margin: 0 }}>{names.join(", ")}</p>
        <p className="small" style={{ margin: 0 }}>{t("exportHint")}</p>
        <div className="col" style={{ gap: 8 }}>
          {PACKAGE_PARTS.map((p) => (
            <label key={p.id} className="row" style={{ gap: 8, alignItems: "flex-start" }}>
              <input type="checkbox" checked={parts.includes(p.id)} onChange={() => toggle(p.id)} style={{ marginTop: 3 }} />
              <span className="col" style={{ gap: 0 }}><span>{t(p.label)}</span><span className="muted small">{t(p.hint)}</span></span>
            </label>
          ))}
        </div>
        <p className="muted small" style={{ margin: 0 }}>{t("exportPrivacy")}</p>
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button className="btn" onClick={onClose}>{t("cancel")}</button>
          <button className="btn primary" disabled={!parts.length} onClick={go}>{t("exportBtn")}</button>
        </div>
      </div>
    </div>
  );
}
