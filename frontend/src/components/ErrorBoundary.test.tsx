import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { I18n, translator } from "../i18n";
import ErrorBoundary from "./ErrorBoundary";

afterEach(cleanup);

function Boom(): React.ReactElement {
  throw new Error("kaboom");
}

const wrap = (node: React.ReactNode) => (
  <I18n.Provider value={{ lang: "en", t: translator("en"), setLang: () => {} }}>
    <ErrorBoundary>{node}</ErrorBoundary>
  </I18n.Provider>
);

describe("ErrorBoundary", () => {
  it("renders its children when nothing throws", () => {
    render(wrap(<p>all good</p>));
    expect(screen.getByText("all good")).toBeTruthy();
  });

  it("shows a recoverable fallback when a child throws", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(wrap(<Boom />));
    expect(screen.getByText(translator("en")("crashTitle"))).toBeTruthy();
    expect(screen.getByRole("button", { name: translator("en")("crashReload") })).toBeTruthy();
    spy.mockRestore();
  });
});
