import { useEffect, useRef, useState } from "react";
import { api, download } from "../api";
import { useI18n } from "../i18n";
import { DropMessage, DropOverlay, useFileDrop } from "../filedrop";

/** Open the Report a problem dialog from anywhere (the ? menu, Settings, a toolbar). */
export const openFeedback = () => window.dispatchEvent(new CustomEvent("gl-feedback"));

/** Mounted once at the top level; shows the dialog whenever openFeedback() is called. */
export function FeedbackHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener("gl-feedback", show);
    return () => window.removeEventListener("gl-feedback", show);
  }, []);
  return open ? <Feedback onClose={() => setOpen(false)} /> : null;
}

/**
 * Report a problem: gathers the logs and system info into one file (the API key removed), lets the user add a
 * note and an optional screenshot, saves the file, and opens a prefilled email to the developer to attach it to.
 */
function Feedback({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const [description, setDescription] = useState("");
  const [shot, setShot] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string>("");
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const pickShot = (f: File | undefined) => {
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => setShot(String(reader.result || ""));
    reader.readAsDataURL(f);
  };

  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      const { name } = await api.post<{ name: string }>("/api/diagnostics", { description, screenshot: shot });
      download(`/api/diagnostics/${encodeURIComponent(name)}`);
      const { email } = await api.get<{ email: string }>("/api/feedback-email");
      const subject = encodeURIComponent("GrepLens problem report");
      const body = encodeURIComponent(
        `${description}\n\n--\nPlease attach the diagnostics file that was just saved: ${name}`,
      );
      window.location.href = `mailto:${email}?subject=${subject}&body=${body}`;
      setDone(name);
    } catch {
      setError(t("reportFailed"));
    } finally {
      setBusy(false);
    }
  };

  const shotDrop = useFileDrop("image/*", ([f]) => pickShot(f));
  return (
    <div className="tour-back" onClick={onClose}>
      <div className="modal col" style={{ maxWidth: 520, gap: 14, position: "relative" }} role="dialog" aria-label={t("reportTitle")}
        onClick={(e) => e.stopPropagation()} {...shotDrop.props}>
        <DropOverlay active={shotDrop.active} label={t("dropScreenshot")} />
        <DropMessage message={shotDrop.message} />
        <h2 style={{ fontSize: 19, margin: 0 }}>{t("reportTitle")}</h2>
        {done ? (
          <>
            <p className="ok" style={{ margin: 0 }}>{t("reportDone")}</p>
            <p className="muted small" style={{ margin: 0 }}>{t("reportFile")}: {done}</p>
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <button className="btn primary" onClick={onClose}>{t("close")}</button>
            </div>
          </>
        ) : (
          <>
            <p className="muted" style={{ margin: 0 }}>{t("reportHint")}</p>
            <label className="col"><span>{t("reportWhat")}</span>
              <textarea className="input" rows={4} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t("reportPlaceholder")} /></label>
            <div className="row" style={{ gap: 10, alignItems: "center" }}>
              <button className="btn" onClick={() => fileRef.current?.click()}>{t("reportScreenshot")}</button>
              {shot && <span className="muted small">{t("reportScreenshotAdded")}</span>}
              <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => pickShot(e.target.files?.[0] ?? undefined)} />
            </div>
            {error && <p className="err-text" style={{ margin: 0 }}>{error}</p>}
            <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
              <span className="muted small">{t("reportPrivacy")}</span>
              <div className="row" style={{ gap: 8 }}>
                <button className="btn" onClick={onClose}>{t("close")}</button>
                <button className="btn primary" onClick={submit} disabled={busy}>{busy ? t("reportWorking") : t("reportSend")}</button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
