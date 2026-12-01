// The look shared by the mods, in one place. Source in lib/; a mod imports its copy `./shared-theme.js` (see
// lib/README.md). Only defines values and functions.
//
// Colors: a mod never writes a color code. It takes a token of `theme()` (`t.foreground`, `t.muted`, `t.hover`,
// `t.selected`, `t.accent`, `t.chrome`, `t.ansi1`, ...), and the tokens themselves are set in the theme file
// (themes/<name>.json: the 16 ansi colors, and `colors` for any other token by name). Change a color there, not
// in a mod. What is here is what the theme has no token for: names for the hues, and the sizes of the sidebar.

import { theme, settings } from "herdr";

// The height of a panel's header row, and of a one-line block folded to its header.
export const PANEL_HEAD = 28;
// Corner radius of a list row, and of a larger tile (a space, a card).
export const ROW_RADIUS = 6;
export const TILE_RADIUS = 8;

// Names for the hues, as the ansi colors of the theme (a channel's badge says "amber", a file is "purple").
const TONES = { red: "ansi1", green: "ansi2", amber: "ansi3", orange: "ansi3", blue: "ansi4", purple: "ansi5", cyan: "ansi6" };
// `name`: a hue (above) or "dim" (the readable grey; `t.dim` is too faint for text). Anything else gives `fallback`.
export function tone(t, name, fallback = null) {
  if (name === "dim") return t.muted;
  return Object.hasOwn(TONES, name) ? t[TONES[name]] : fallback;
}

// The text color of panels: not the pure foreground (white-ish) but this token of the theme, a muted tone (in
// tokyo-night, ansi7 is tokyonight's own "fg_dark", ansi15 the foreground itself). A token name or #rrggbb.
// Dark themes only (judged by the theme's own background, not the system appearance, which can differ from the
// theme); a light theme keeps its foreground. One knob: change it here, or "foreground" to turn it off.
export const TEXT_TOKEN = "#bac3ea";

// theme() with `foreground` as the panel text color. A mod that imports it as `theme` needs no other change:
//   import { panelTheme as theme } from "./shared-theme.js";
// Hover states that brighten a dim text to t.foreground then brighten it to this color too.
// Whether the theme's panels are dark: the luminance of its background (the appearance setting is only a fallback).
function isDark(t) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(t.chrome ?? t.background ?? "");
  if (!m) return settings().dark !== false;
  const [r, g, b] = m.slice(1).map((h) => parseInt(h, 16));
  return 0.299 * r + 0.587 * g + 0.114 * b < 128;
}

export function panelTheme() {
  const t = theme();
  if (!isDark(t)) return t;
  return { ...t, foreground: TEXT_TOKEN.startsWith("#") ? TEXT_TOKEN : t[TEXT_TOKEN] ?? t.foreground };
}
