import { Component, ErrorInfo, ReactNode } from "react";
import { I18n } from "../i18n";

type Props = { children: ReactNode };
type State = { crashed: boolean; detail: string };

// A render error in one screen should not blank the whole window. This catches it,
// keeps the app running and offers a reload; workspaces and notes are on disk, untouched.
export default class ErrorBoundary extends Component<Props, State> {
  static contextType = I18n;
  declare context: React.ContextType<typeof I18n>;
  state: State = { crashed: false, detail: "" };

  static getDerivedStateFromError(err: unknown): State {
    return { crashed: true, detail: err instanceof Error ? err.message : String(err) };
  }

  componentDidCatch(err: Error, info: ErrorInfo) {
    // Left for the diagnostics bundle and the console; no network call, no data leaves the device.
    console.error("GrepLens screen error:", err, info.componentStack);
  }

  render() {
    if (!this.state.crashed) return this.props.children;
    const t = this.context.t;
    return (
      <div className="page">
        <div className="error-box col" style={{ gap: 10, maxWidth: 520 }}>
          <strong>{t("crashTitle")}</strong>
          <span>{t("crashHint")}</span>
          {this.state.detail && <code style={{ opacity: 0.7, fontSize: 12 }}>{this.state.detail}</code>}
          <button className="btn primary" onClick={() => window.location.reload()}>{t("crashReload")}</button>
        </div>
      </div>
    );
  }
}
