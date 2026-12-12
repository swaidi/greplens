import { useEffect, useRef, useState } from "react";
import { api, AppError } from "../api";
import { useI18n } from "../i18n";
import { DropMessage, DropOverlay, useFileDrop } from "../filedrop";

import { ActionButton } from "./ActionButton";
/** Open the Report a problem window from anywhere (the ? menu, Settings, a notice). */
export const openFeedback = () => window.dispatchEvent(new CustomEvent("gl-feedback"));

/** Show a notice (a known situation, e.g. a protected file) or an error, with its problem number. */
export type NoticeInfo = { title?: string; message: string; code?: string; notice?: boolean };
export const showNotice = (info: NoticeInfo) => window.dispatchEvent(new CustomEvent("gl-notice", { detail: info }));
export const showError = (e: unknown) => {
  const err = e as AppError;
  showNotice({ message: err?.message || String(e), code: err?.code, title: err?.title, notice: err?.notice });
};

/** Mounted once at the top level; shows the report window and notices when asked. */
export function FeedbackHost() {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<NoticeInfo | null>(null);
  useEffect(() => {
    const show = () => { setNotice(null); setOpen(true); };
    const note = (e: Event) => setNotice((e as CustomEvent<NoticeInfo>).detail);
    window.addEventListener("gl-feedback", show);
    window.addEventListener("gl-notice", note);
    return () => { window.removeEventListener("gl-feedback", show); window.removeEventListener("gl-notice", note); };
  }, []);
  return <>
    {notice && <Notice info={notice} onClose={() => setNotice(null)} />}
    {open && <Feedback onClose={() => setOpen(false)} />}
  </>;
}

function Notice({ info, onClose }: { info: NoticeInfo; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <div className="tour-back" onClick={onClose}>
      <div className={`modal col notice-box ${info.notice ? "is-notice" : "is-error"}`} style={{ maxWidth: 480, gap: 12 }}
        role="alertdialog" aria-label={info.title || t("noticeTitle")} onClick={(e) => e.stopPropagation()}>
        <h2 style={{ fontSize: 18, margin: 0 }}>{info.title || (info.notice ? t("noticeTitle") : t("error"))}</h2>
        <p style={{ margin: 0 }}>{info.message}</p>
        {info.code && <span className="muted small">{t("problemNumber")}: {info.code}</span>}
        <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
          <button className="btn" onClick={() => { onClose(); openFeedback(); }}>{t("reportTitle")}</button>
          <button className="btn primary" onClick={onClose}>{t("ok")}</button>
        </div>
      </div>
    </div>
  );
}

type Draft = { to: string; system: string; code: string; type: string; detail: string; catalog: { code: string; type: string }[] };
type Sent = { name: string; path: string; to: string; subject: string; body: string; email_opened: boolean; folder_opened: boolean };

/**
 * Report a problem: a short email form. GrepLens saves the report file (logs and system details, keys removed),
 * opens the email app with the email filled in, and opens the folder with the file to drag into the email.
 * Nothing is sent by GrepLens itself.
 */
function Feedback({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [sender, setSender] = useState("");
  const [code, setCode] = useState("GL-APP-00");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [shot, setShot] = useState("");
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<Sent | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api.get<Draft>("/api/report/draft").then((d) => {
      setDraft(d);
      setCode(d.code);
      if (d.detail) setBody(`${t("reportBodyStart")}\n\n${t("reportLastProblem")}: ${d.detail}`);
    }).catch(() => setDraft({ to: "", system: "", code: "GL-APP-00", type: "", detail: "", catalog: [] }));
  }, [t]);

  const typeOf = (c: string) => draft?.catalog.find((x) => x.code === c)?.type ?? "";
  const fullSubject = [code, typeOf(code), subject.trim()].filter(Boolean).join(" · ");
  const emailOk = !sender.trim() || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(sender.trim());

  const pickShot = (f: File | undefined) => {
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => setShot(String(reader.result || ""));
    reader.readAsDataURL(f);
  };
  const shotDrop = useFileDrop("image/*", ([f]) => pickShot(f));

  const send = async () => {
    setBusy(true);
    setError("");
    try {
      setSent(await api.post<Sent>("/api/report", { sender, subject: fullSubject, body, screenshot: shot }));
    } catch (e) {
      setError((e as Error).message || t("reportFailed"));
    } finally {
      setBusy(false);
    }
  };

  const copyAll = async () => {
    if (!sent) return;
    try {
      await navigator.clipboard.writeText(`To: ${sent.to}\nSubject: ${sent.subject}\n\n${sent.body}`);
      setCopied(true);
    } catch { /* clipboard not allowed */ }
  };

  return (
    <div className="tour-back" onClick={onClose}>
      <div className="modal col report-form" style={{ maxWidth: 560, gap: 12, position: "relative" }} role="dialog" aria-label={t("reportTitle")}
        onClick={(e) => e.stopPropagation()} {...shotDrop.props}>
        <DropOverlay active={shotDrop.active} label={t("dropScreenshot")} />
        <DropMessage message={shotDrop.message} />
        <h2 style={{ fontSize: 19, margin: 0 }}>{t("reportTitle")}</h2>
        {sent ? (
          <>
            <p className="ok" style={{ margin: 0 }}>{sent.email_opened ? t("reportOpened") : t("reportNotOpened")}</p>
            <ol className="small" style={{ margin: 0, paddingInlineStart: 20 }}>
              <li>{t("reportStepAttach")}</li>
              <li>{t("reportStepSend")}</li>
            </ol>
            <div className="card col small" style={{ gap: 4 }}>
              <span><b>{t("reportTo")}:</b> {sent.to}</span>
              <span><b>{t("reportFile")}:</b> {sent.path}</span>
            </div>
            <div className="row" style={{ justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
              <ActionButton className="btn" onClick={() => api.post("/api/report/show", { name: sent.name })}>{t("reportShowFile")}</ActionButton>
              <ActionButton className="btn" onClick={copyAll}>{copied ? t("copied") : t("reportCopy")}</ActionButton>
              <button className="btn primary" onClick={onClose}>{t("close")}</button>
            </div>
          </>
        ) : preview ? (
          <>
            <div className="card col small" style={{ gap: 6, whiteSpace: "pre-wrap" }}>
              <span><b>{t("reportTo")}:</b> {draft?.to}</span>
              {sender.trim() && <span><b>{t("reportFrom")}:</b> {sender.trim()}</span>}
              <span><b>{t("reportSubject")}:</b> {fullSubject}</span>
              <hr style={{ width: "100%" }} />
              <span>{body.trim() || t("reportNoDescription")}</span>
              <span className="muted">--{"\n"}{draft?.system}</span>
              <span><b>{t("reportAttachments")}:</b> {t("reportLogFile")}{shot ? `, ${t("reportScreenshotFile")}` : ""}</span>
            </div>
            <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
              <button className="btn" onClick={() => setPreview(false)}>{t("back")}</button>
              <ActionButton className="btn primary" onClick={send} disabled={busy}>{busy ? t("reportWorking") : t("reportSend")}</ActionButton>
            </div>
          </>
        ) : (
          <>
            <label className="col"><span>{t("reportTo")}</span>
              <input className="input" value={draft?.to ?? ""} readOnly /></label>
            <label className="col"><span>{t("reportFrom")} <span className="muted small">({t("optional")})</span></span>
              <input className="input" type="email" value={sender} onChange={(e) => setSender(e.target.value)} placeholder="name@example.com" />
              {!emailOk && <span className="err-text small">{t("reportBadEmail")}</span>}</label>
            <label className="col"><span>{t("reportSubject")}</span>
              <div className="col" style={{ gap: 6 }}>
                <select className="input" value={code} onChange={(e) => setCode(e.target.value)}>
                  {(draft?.catalog ?? []).map((c) => <option key={c.code} value={c.code}>{c.code} · {c.type}</option>)}
                </select>
                <input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder={t("reportSubjectMore")} />
              </div></label>
            <label className="col"><span>{t("reportWhat")}</span>
              <textarea className="input" rows={5} value={body} onChange={(e) => setBody(e.target.value)} placeholder={t("reportPlaceholder")} /></label>
            <div className="col small" style={{ gap: 4 }}>
              <span><b>{t("reportAttachments")}:</b> {t("reportLogFile")}{shot ? `, ${t("reportScreenshotFile")}` : ""}</span>
              <div className="row" style={{ gap: 8, alignItems: "center" }}>
                <button className="btn" onClick={() => fileRef.current?.click()}>{shot ? t("reportScreenshotChange") : t("reportScreenshot")}</button>
                {shot && <button className="link-btn" onClick={() => setShot("")}>{t("remove")}</button>}
                <span className="muted">{t("reportDropHint")}</span>
              </div>
              <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => pickShot(e.target.files?.[0] ?? undefined)} />
            </div>
            {error && <p className="err-text" style={{ margin: 0 }}>{error}</p>}
            <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <span className="muted small">{t("reportPrivacy")}</span>
              <div className="row" style={{ gap: 8 }}>
                <button className="btn" onClick={onClose}>{t("close")}</button>
                <button className="btn primary" disabled={!emailOk || !draft} onClick={() => setPreview(true)}>{t("reportPreview")}</button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
