import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../web/app.css", import.meta.url), "utf8");

const COLOUR_LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\(|\b(?:white|black|red|orange|yellow|green|blue|purple|pink|brown|gray|grey|silver)\b/i;

// Every innermost rule of the stylesheet, comments removed: its selector and its declarations.
function rulesOf(text: string) {
  const plain = text.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...plain.matchAll(/([^{}]*)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
    selector: selector.trim(),
    declarations: body
      .split(";")
      .map((declaration) => declaration.trim())
      .filter(Boolean)
      .map((declaration) => ({ property: declaration.slice(0, declaration.indexOf(":")).trim(), value: declaration.slice(declaration.indexOf(":") + 1).trim() })),
  }));
}

const colourLiteralsOutsideTokens = (text: string) =>
  rulesOf(text)
    .filter((rule) => !rule.selector.startsWith(":root"))
    .flatMap((rule) => rule.declarations.filter((declaration) => COLOUR_LITERAL.test(declaration.value)).map((declaration) => `${rule.selector} { ${declaration.property}: ${declaration.value} }`));

test("app.css names no colour outside the :root tokens: every rule takes its colours from a token", () => {
  expect(colourLiteralsOutsideTokens(css)).toEqual([]);
  expect(rulesOf(css).filter((rule) => rule.selector.startsWith(":root")).flatMap((rule) => rule.declarations).some((declaration) => COLOUR_LITERAL.test(declaration.value))).toBe(true);
  expect(colourLiteralsOutsideTokens(".row {\n  color: var(--ink);\n}\n.x { border-color: #fff }\n.y { box-shadow: 0 1px 3px rgb(226 86 15 / 0.45); }")).toEqual([
    ".x { border-color: #fff }",
    ".y { box-shadow: 0 1px 3px rgb(226 86 15 / 0.45) }",
  ]);
});

test("a question dialog's options use ink tokens only, never the orange signal", () => {
  const optionRules = rulesOf(css).filter((rule) => /\.opt\b|\.opt-/.test(rule.selector));
  expect(optionRules.length).toBeGreaterThan(0);
  expect(optionRules.flatMap((rule) => rule.declarations.filter((declaration) => declaration.value.includes("--signal")).map((declaration) => `${rule.selector} { ${declaration.property}: ${declaration.value} }`))).toEqual([]);
});

test("a question's words read at 4.5:1 or better on its ground and on its answers, in both themes", () => {
  const token = (name: string) => {
    const [, light, dark] = new RegExp(`${name}: light-dark\\((#[0-9a-f]{6}), (#[0-9a-f]{6})\\)`).exec(css)!;
    return { light, dark };
  };
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const groundOf = (selector: string) => /^var\((--[\w-]+)\)$/.exec(rulesOf(css).filter((rule) => rule.selector === selector).flatMap((rule) => rule.declarations).find(({ property }) => property === "background")?.value ?? "")?.[1];
  const grounds = [".ask", ".ask-opt", ".ask-opt:active"].map(groundOf);
  expect(grounds[0]).toBe("--asking");
  for (const ground of grounds) {
    for (const ink of ["--ink", "--ink-soft"]) {
      for (const theme of ["light", "dark"] as const) {
        const [high, low] = [luminance(token(ink)[theme]), luminance(token(ground!)[theme])].sort((a, b) => b - a);
        expect([ground, ink, theme, (high + 0.05) / (low + 0.05) >= 4.5]).toEqual([ground, ink, theme, true]);
      }
    }
  }
});
