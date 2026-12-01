// The look shared by the mods, in one place. Source in lib/; a mod imports its copy `./shared-theme.js` (see
// lib/README.md). Only defines values and functions.
//
// Colors: a mod never writes a color code. It takes a token of `theme()` (`t.foreground`, `t.muted`, `t.hover`,
// `t.selected`, `t.accent`, `t.chrome`, `t.ansi1`, ...), and the tokens themselves are set in the theme file
// (themes/<name>.json: the 16 ansi colors, and `colors` for any other token by name). Change a color there, not
// in a mod. What is here is what the theme has no token for: names for the hues, and the sizes of the sidebar.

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
