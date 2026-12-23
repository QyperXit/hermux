/** @typedef {"system" | "light" | "dark"} Theme */

export const THEME_KEY = "agents.theme";
/** @type {readonly Theme[]} */
const THEMES = ["system", "light", "dark"];
/** @type {Record<Theme, string>} */
const NAMES = { system: "System", light: "Light", dark: "Dark" };

/**
 * @param {string | null} value
 * @returns {value is Theme}
 */
const isTheme = (value) => THEMES.some((theme) => theme === value);

/** @param {{ getItem(key: string): string | null }} storage */
export const storedTheme = (storage) => {
  const theme = storage.getItem(THEME_KEY);
  return isTheme(theme) ? theme : "system";
};

/** @param {Theme} theme */
export const nextTheme = (theme) => THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];

/** @param {Theme} theme */
export const themeLabel = (theme) => `Theme: ${NAMES[theme]}. Switch to ${NAMES[nextTheme(theme)]}`;

/**
 * @typedef {{ content: string, media: string, dataset: DOMStringMap }} MetaTag
 */

/**
 * @typedef {object} ThemeDocument
 * @property {{ dataset: DOMStringMap }} documentElement
 * @property {(selector: string) => Iterable<MetaTag>} querySelectorAll
 * @property {(selector: string) => { content: string } | null} querySelector
 */

/**
 * @param {ThemeDocument} doc
 * @param {Theme} theme
 * @param {boolean} [asking] an agent that needs you is at the top of the screen, behind the status bar
 */
export function applyTheme(doc, theme, asking = false) {
  if (theme === "system") delete doc.documentElement.dataset.theme;
  else doc.documentElement.dataset.theme = theme;
  for (const meta of doc.querySelectorAll('meta[name="theme-color"]')) {
    const shade = theme === "system" ? (meta.media.includes("dark") ? "dark" : "light") : theme;
    meta.content = meta.dataset[asking ? `${shade}Asking` : shade] ?? "";
  }
  const scheme = doc.querySelector('meta[name="color-scheme"]');
  if (scheme) scheme.content = theme === "system" ? "light dark" : theme;
}
