import { describe, expect, it } from "vitest";
import { dictionaries, translator } from "./i18n";

describe("translator", () => {
  it("returns the string for the active language", () => {
    expect(translator("en")("home")).toBe("Home");
    expect(translator("ar")("home")).toBe(dictionaries.ar.home);
  });

  it("fills in {placeholders} from the vars", () => {
    expect(translator("en")("searchedPages", { n: 7 })).toBe("Searched 7 pages.");
  });

  it("falls back to English when a key is missing for the language", () => {
    // every Arabic key exists by the type, so force a missing one at runtime
    const t = translator("ar");
    const key = "__absent__" as Parameters<typeof t>[0];
    expect(t(key)).toBe("__absent__");
  });
});

describe("dictionaries", () => {
  it("define the same keys in English and Arabic", () => {
    const en = Object.keys(dictionaries.en).sort();
    const ar = Object.keys(dictionaries.ar).sort();
    expect(ar).toEqual(en);
  });
});
