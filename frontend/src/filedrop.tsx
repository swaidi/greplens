// Drag and drop for every place that takes a file, alongside the file browser.
//
// useFileDrop(accept, onFiles) returns props to spread on the drop area, whether a file is being dragged over
// it, and a short message when a dropped file is not a type that area accepts (the same `accept` list as the
// area's <input type="file">). An inner drop area (e.g. "Add revised version") handles its own drops, so the
// outer one (the whole workspace) does not also receive them.
import { useEffect, useRef, useState } from "react";
import { useI18n } from "./i18n";

/** True when the file matches an <input accept> list such as ".pdf,.docx" or "image/*". */
export function accepts(file: File, accept: string): boolean {
  if (!accept.trim()) return true;
  const name = file.name.toLowerCase(), type = (file.type || "").toLowerCase();
  return accept.split(",").map((a) => a.trim().toLowerCase()).some((a) =>
    a.startsWith(".") ? name.endsWith(a) : a.endsWith("/*") ? type.startsWith(a.slice(0, -1)) : type === a);
}

const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

export function useFileDrop(accept: string, onFiles: (files: File[]) => void, options: { multiple?: boolean; disabled?: boolean } = {}) {
  const { t } = useI18n();
  const [active, setActive] = useState(false);
  const [message, setMessage] = useState("");
  const depth = useRef(0); // dragenter/dragleave also fire for child elements
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(""), 5000);
    return () => window.clearTimeout(timer);
  }, [message]);
  const off = options.disabled;
  const props = {
    onDragEnter: (e: React.DragEvent) => {
      if (off || !hasFiles(e)) return;
      e.preventDefault(); e.stopPropagation();
      depth.current += 1; setActive(true);
    },
    onDragOver: (e: React.DragEvent) => {
      if (off || !hasFiles(e)) return;
      e.preventDefault(); e.stopPropagation();
      e.dataTransfer.dropEffect = "copy";
    },
    onDragLeave: (e: React.DragEvent) => {
      if (off || !hasFiles(e)) return;
      e.stopPropagation();
      depth.current = Math.max(0, depth.current - 1);
      if (!depth.current) setActive(false);
    },
    onDrop: (e: React.DragEvent) => {
      if (off || !hasFiles(e)) return;
      e.preventDefault(); e.stopPropagation();
      depth.current = 0; setActive(false);
      const files = Array.from(e.dataTransfer.files);
      const ok = files.filter((f) => accepts(f, accept));
      const rejected = files.filter((f) => !accepts(f, accept));
      if (rejected.length) setMessage(t("dropNotAccepted", { n: rejected.map((f) => f.name).join(", "), types: accept.replace(/,/g, ", ") }));
      if (ok.length) onFiles(options.multiple ? ok : ok.slice(0, 1));
    },
  };
  return { props, active, message };
}

/** The highlight shown over a large drop area (a page or a dialog) while a file is dragged over it. */
export function DropOverlay({ active, label, full }: { active: boolean; label: string; full?: boolean }) {
  if (!active) return null;
  return <div className={`drop-overlay ${full ? "full" : ""}`} aria-hidden="true"><span>{label}</span></div>;
}

/** A short notice for files that were dropped but not accepted. */
export function DropMessage({ message }: { message: string }) {
  return message ? <div className="drop-toast" role="status">{message}</div> : null;
}

/** Stop the window from opening a file dropped outside any drop area (it would replace the app). */
export function blockStrayDrops() {
  const stop = (e: DragEvent) => {
    if (Array.from(e.dataTransfer?.types ?? []).includes("Files")) e.preventDefault();
  };
  window.addEventListener("dragover", stop);
  window.addEventListener("drop", stop);
}
