import { describe, expect, test } from "bun:test";
import { extractSymbols, languageForPath } from "../../src/sync/symbols";

describe("symbol extraction", () => {
  test("extracts top-level TypeScript symbols", () => {
    const symbols = extractSymbols(
      "src/example.ts",
      `import { x } from "./x";
export function alpha() {
  return 1;
}
export class Beta {
  method() {
    function nested() {}
    return nested;
  }
}
export interface Gamma {
  value: string;
}
export type Delta = string;
export const epsilon = 1;
`,
    );

    expect(symbols.map((symbol) => [symbol.name, symbol.kind])).toEqual([
      ["alpha", "function"],
      ["Beta", "class"],
      ["Gamma", "interface"],
      ["Delta", "type"],
      ["epsilon", "variable"],
    ]);
    expect(symbols.some((symbol) => symbol.name === "nested")).toBe(false);
    expect(symbols[0]?.lineStart).toBe(2);
  });

  test("extracts Rust symbols without nested impl methods", () => {
    const symbols = extractSymbols(
      "src/lib.rs",
      `pub struct Brain {
  field: u8,
}
impl Brain {
  pub fn method(&self) {}
}
pub fn top_level() {}
pub enum Mode {
  On,
}
`,
    );

    expect(symbols.map((symbol) => [symbol.name, symbol.kind])).toEqual([
      ["Brain", "struct"],
      ["Brain", "impl"],
      ["top_level", "function"],
      ["Mode", "enum"],
    ]);
    expect(symbols.some((symbol) => symbol.name === "method")).toBe(false);
  });

  test("extracts top-level Python functions and classes", () => {
    const symbols = extractSymbols(
      "brain.py",
      `def alpha():
    return 1

class Beta:
    def method(self):
        pass

async def gamma():
    pass
`,
    );

    expect(symbols.map((symbol) => [symbol.name, symbol.kind])).toEqual([
      ["alpha", "function"],
      ["Beta", "class"],
      ["gamma", "function"],
    ]);
    expect(symbols[0]?.lineEnd).toBe(2);
  });

  test("detects supported languages and ignores unsupported files", () => {
    expect(languageForPath("src/a.ts")).toBe("typescript");
    expect(languageForPath("src/a.js")).toBe("javascript");
    expect(languageForPath("src/lib.rs")).toBe("rust");
    expect(languageForPath("brain.py")).toBe("python");
    expect(extractSymbols("README.md", "# Title")).toEqual([]);
  });
});
