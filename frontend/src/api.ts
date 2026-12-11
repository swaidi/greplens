export type Workspace = {
  id: string; name: string; categories: string[]; created: number; updated: number; local_only?: number;
  documents?: number | Doc[]; notes?: number; findings?: number; authors?: number;
};
export type Doc = {
  id: string; workspace_id: string; filename: string; kind: string; pages: number; ocr_pages: number;
  status: string; progress: number; message: string; revision_of?: string | null;
};
export type Segment = {
  id: string; seq: number; page: number; approx_page: number; article: string; clause: string;
  paragraph: number; location: string; text: string; bbox: number[];
};
export type InkStroke = { color: string; width: number; points: number[][] };
/** A text box's look: fs = font size as a fraction of the page width (so it scales with zoom). */
export type TextStyle = { fs?: number; font?: "sans" | "serif" | "mono"; bold?: boolean; italic?: boolean; underline?: boolean;
  strike?: boolean; color?: string };
export type Note = {
  id: string; document_id: string; mark: "highlight" | "underline" | "ink" | "redact" | "textbox" | null; style?: TextStyle; ink?: InkStroke[]; handwriting?: InkStroke[]; handwriting_text?: string; handwriting_lang?: string;
  handwriting_error?: string; document_name?: string;
  sticky?: { x: number; y: number; open: boolean } | null; color: string | null; page: number | null;
  rects: number[][]; segment_id: string | null; start_offset: number | null; end_offset: number | null;
  quote: string; body: string; category: string | null; status: string; tags: string[]; author: string;
  ai_answer: number; location: string | null; created: number;
};
export type Citation = { n: number; location: string; page: number; segment_id: string };
export type Answer = {
  id?: string; found: boolean; from_document: string; general_knowledge: string; citations: Citation[];
  mode: string; categories: string[]; searched_pages: number;
};
export type ChatRow = { id: string; role: "user" | "assistant"; content: string; meta: Answer | Record<string, never> };
export type Finding = {
  id: string; severity: string; category: string; title: string; location: string; quote: string;
  recommendation: string; page: number; segment_id: string | null;
};
export type Review = {
  id: string; status: string; position: number; total: number; message: string; findings: Finding[];
  config: { categories: string[]; mode: string };
};
export type Profile = { id: string; name: string; name_ar: string; persona: string; focus: string[]; builtin: boolean };

/** An error from GrepLens with a problem number; notice = a known situation to explain, not a fault. */
export type AppError = Error & { code?: string; title?: string; notice?: boolean };

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, headers: {} };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)["Content-Type"] = "application/json";
  }
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    // the back end stopped; GrepLens starts it again by itself within a few seconds
    throw new Error("GrepLens's background service stopped unexpectedly and is restarting. Wait a few seconds and try again.");
  }
  if (!res.ok) {
    let detail: unknown = res.statusText;
    try { detail = (await res.json()).detail ?? detail; } catch { /* not JSON */ }
    if (detail && typeof detail === "object" && "message" in detail) {
      const d = detail as { code?: string; title?: string; message: string; notice?: boolean };
      throw Object.assign(new Error(d.message), { code: d.code, title: d.title, notice: !!d.notice }) as AppError;
    }
    throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
  }
  return res.json() as Promise<T>;
}

export const api = {
  get: <T>(url: string) => call<T>("GET", url),
  post: <T>(url: string, body?: unknown) => call<T>("POST", url, body ?? {}),
  patch: <T>(url: string, body: unknown) => call<T>("PATCH", url, body),
  del: <T>(url: string) => call<T>("DELETE", url),
  upload: <T>(url: string, file: File, extra: Record<string, string> = {}) => {
    const form = new FormData();
    form.append("file", file);
    Object.entries(extra).forEach(([k, v]) => form.append(k, v));
    return call<T>("POST", url, form);
  },
};

let versionCall: Promise<string> | null = null;
/** The running GrepLens version, as the back end reports it. */
export const appVersion = () => (versionCall ??= call<{ version: string }>("GET", "/api/health").then((h) => h.version).catch(() => ""));

export function download(url: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = "";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

const LETTERS: Record<string, string> = { "أ": "ا", "إ": "ا", "آ": "ا", "ى": "ي", "ة": "ه", "ـ": "" };
/** Must match normalize() in backend/greplens/review/__init__.py: note search runs here for one document and
 * there for the whole workspace, and both scopes must find the same notes. */
export function normalize(text: string) {
  return text.replace(/[أإآىةـ]/g, (c) => LETTERS[c] ?? c).replace(/[ً-ْ]/g, "")
    .replace(/[“”]/g, '"').replace(/’/g, "'").replace(/\s+/g, " ").trim().toLowerCase();
}
