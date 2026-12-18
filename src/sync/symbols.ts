import type { SymbolInput } from "../db/repository";

export type SupportedLanguage = "typescript" | "javascript" | "rust" | "python";

export function languageForPath(path: string): SupportedLanguage | null {
  const lower = path.toLowerCase();
  if (
    lower.endsWith(".ts") ||
    lower.endsWith(".tsx") ||
    lower.endsWith(".mts") ||
    lower.endsWith(".cts")
  ) {
    return "typescript";
  }
  if (
    lower.endsWith(".js") ||
    lower.endsWith(".jsx") ||
    lower.endsWith(".mjs") ||
    lower.endsWith(".cjs")
  ) {
    return "javascript";
  }
  if (lower.endsWith(".rs")) {
    return "rust";
  }
  if (lower.endsWith(".py")) {
    return "python";
  }
  return null;
}

function stripStringsAndComments(line: string): string {
  return line
    .replace(/\/\/.*$/g, "")
    .replace(/'(?:\\.|[^'\\])*'/g, "''")
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/`(?:\\.|[^`\\])*`/g, "``");
}

function braceDelta(line: string): number {
  const clean = stripStringsAndComments(line);
  let delta = 0;
  for (const char of clean) {
    if (char === "{") {
      delta += 1;
    } else if (char === "}") {
      delta -= 1;
    }
  }
  return delta;
}

function findBraceSymbolEnd(lines: string[], startIndex: number): number {
  let depth = 0;
  let opened = false;
  for (let index = startIndex; index < lines.length; index += 1) {
    const delta = braceDelta(lines[index] ?? "");
    depth += delta;
    if (delta > 0) {
      opened = true;
    }
    if (opened && depth <= 0) {
      return index + 1;
    }
  }
  return opened ? lines.length : startIndex + 1;
}

function matchBraceLanguageSymbol(line: string, language: SupportedLanguage) {
  const trimmed = line.trim();
  if (language === "rust") {
    return (
      matchSymbol(
        trimmed,
        /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)/,
        "function",
      ) ??
      matchSymbol(
        trimmed,
        /^(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_][A-Za-z0-9_]*)/,
        "struct",
      ) ??
      matchSymbol(trimmed, /^(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_][A-Za-z0-9_]*)/, "enum") ??
      matchSymbol(trimmed, /^(?:pub(?:\([^)]*\))?\s+)?trait\s+([A-Za-z_][A-Za-z0-9_]*)/, "trait") ??
      matchSymbol(trimmed, /^impl(?:<[^>]+>)?\s+([A-Za-z_][A-Za-z0-9_]*)/, "impl")
    );
  }

  return (
    matchSymbol(
      trimmed,
      /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/,
      "function",
    ) ??
    matchSymbol(
      trimmed,
      /^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
      "class",
    ) ??
    matchSymbol(trimmed, /^(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/, "interface") ??
    matchSymbol(trimmed, /^(?:export\s+)?type\s+([A-Za-z_$][\w$]*)/, "type") ??
    matchSymbol(trimmed, /^(?:export\s+)?enum\s+([A-Za-z_$][\w$]*)/, "enum") ??
    matchSymbol(trimmed, /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/, "variable")
  );
}

function matchSymbol(
  line: string,
  pattern: RegExp,
  kind: string,
): { name: string; kind: string } | null {
  const match = pattern.exec(line);
  return match?.[1] ? { name: match[1], kind } : null;
}

function extractBraceLanguageSymbols(lines: string[], language: SupportedLanguage): SymbolInput[] {
  const symbols: SymbolInput[] = [];
  let depth = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const atTopLevel = depth === 0;
    if (atTopLevel) {
      const match = matchBraceLanguageSymbol(line, language);
      if (match) {
        symbols.push({
          name: match.name,
          kind: match.kind,
          lineStart: index + 1,
          lineEnd: findBraceSymbolEnd(lines, index),
        });
      }
    }
    depth = Math.max(0, depth + braceDelta(line));
  }
  return symbols;
}

function extractPythonSymbols(lines: string[]): SymbolInput[] {
  const symbols: SymbolInput[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (/^\s/.test(line)) {
      continue;
    }
    const match =
      matchSymbol(line, /^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/, "function") ??
      matchSymbol(line, /^class\s+([A-Za-z_][A-Za-z0-9_]*)\s*[(:]/, "class");
    if (!match) {
      continue;
    }

    let end = index + 1;
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      const candidate = lines[cursor] ?? "";
      if (candidate.trim() && !/^\s/.test(candidate) && !candidate.startsWith("@")) {
        break;
      }
      if (candidate.trim()) {
        end = cursor + 1;
      }
    }
    symbols.push({ name: match.name, kind: match.kind, lineStart: index + 1, lineEnd: end });
  }
  return symbols;
}

export function extractSymbols(
  path: string,
  content: string,
  language: SupportedLanguage | null = languageForPath(path),
): SymbolInput[] {
  if (!language) {
    return [];
  }
  const lines = content.split(/\r?\n/);
  if (language === "python") {
    return extractPythonSymbols(lines);
  }
  return extractBraceLanguageSymbols(lines, language);
}
