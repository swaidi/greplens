import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { api } from "./api";
import { I18n, Lang, translator } from "./i18n";
import { applyTheme, Theme } from "./theme";
import Home from "./components/Home";
import ErrorBoundary from "./components/ErrorBoundary";
import Tour from "./components/Tour";
import { FeedbackHost } from "./components/Feedback";
import { NotifyHost } from "./components/Notify";
import { TipHost } from "./components/Tips";
// loaded when first opened, so the start screen appears sooner
const Setup = lazy(() => import("./components/Setup"));
const Settings = lazy(() => import("./components/Settings"));
const WorkspaceView = lazy(() => import("./components/Workspace"));

export type View = { name: "home" } | { name: "setup" } | { name: "settings"; back?: View } | { name: "workspace"; id: string };

export default function App() {
  const [lang, setLangState] = useState<Lang>("en");
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState("");
  const [tourSeen, setTourSeen] = useState(true);

  useEffect(() => {
    applyTheme("system");
    api.get<{ language: Lang; setup_complete: boolean; theme: Theme; tour_seen?: boolean }>("/api/settings")
      .then((s) => { applyTheme(s.theme); setTourSeen(!!s.tour_seen); setLangState(s.language === "ar" ? "ar" : "en"); setView(s.setup_complete ? { name: "home" } : { name: "setup" }); })
      .catch((e) => setError(String(e)));
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  }, [lang]);

  const i18n = useMemo(() => ({
    lang, t: translator(lang),
    setLang: (l: Lang) => { setLangState(l); api.patch("/api/settings", { language: l }).catch(() => {}); },
  }), [lang]);

  if (error) return <div className="page"><div className="error-box">GrepLens could not start: {error}</div></div>;
  if (!view) return null;
  return (
    <I18n.Provider value={i18n}>
      <ErrorBoundary>
      <Suspense fallback={null}>
      {view.name === "setup" && <Setup onDone={() => setView({ name: "home" })} />}
      {view.name === "home" && <Home go={setView} />}
      {view.name === "settings" && <Settings go={setView} back={view.back ?? { name: "home" }} />}
      {view.name === "workspace" && <WorkspaceView id={view.id} go={setView} />}
      </Suspense>
      </ErrorBoundary>
      <Tour firstRun={!tourSeen && view.name === "home"} onSeen={() => setTourSeen(true)} />
      <FeedbackHost />
      {view.name !== "setup" && <NotifyHost go={setView} />}
      <TipHost />
    </I18n.Provider>
  );
}
