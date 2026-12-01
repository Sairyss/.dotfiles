// Shared UI pieces for the herdr-app mods. This is the source; a mod imports its copy, `./shared-ui.js`, which
// `bin/herdr-app-libs sync` writes into the mod's folder (the app can't import through stow's links; see
// mods/README.md, "Shared code"). Edit here, then run the sync. Only defines functions: no state, no host calls
// at load time.

import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { settings } from "herdr";
import { PANEL_HEAD, ROW_RADIUS, panelTheme as theme, alpha } from "./shared-theme.js";
export { alpha }; // kept here too: mods import it from the ui pieces

// A key as a small cap. `onSolid`: on a primary button, where the colours come from the button.
export function keycap(t, label, { onSolid = false } = {}) {
  return div().h(16).px(5).flex().items_center().rounded(4).border_1().flex_none()
    .border_color(onSolid ? t.solid_foreground : t.input).bg(onSolid ? t.solid : t.background)
    .text_color(onSolid ? t.solid_foreground : t.muted).opacity(onSolid ? 0.75 : 1)
    .text_size(10).font_family(settings().font_family).child(label);
}

// One of the app's chrome icons (mods/workspace-chrome/<name>.svg) in a colour.
export const chromeIcon = (name, size, color) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none().text_color(color);

// A flat 20px icon button with an optional tooltip.
export function iconButton(t, id, name, onClick, tip) {
  const el = div().id(id).w(20).h(20).flex().items_center().justify_center().rounded(6).flex_none().cursor_pointer()
    .hover((s) => s.bg(t.hover)).on_click(onClick).child(chromeIcon(name, 13, t.dim));
  return tip ? el.tooltip(tip) : el;
}

// Header row of a sidebar panel, in the look of the usage panel: `name` and `summary` toggle the panel, `extra`
// (a button) keeps its own click, and a chevron on the right toggles it too. `toggle` is the click handler.
export function panelHeader(t, id, open, toggle, name, summary, extra) {
  return h_flex().id(id).h(PANEL_HEAD).mx(10).px(4).gap(6).items_center().rounded(ROW_RADIUS).flex_none().hover((x) => x.bg(t.hover))
    .child(h_flex().id(`${id}-toggle`).flex_1().min_w(0).h_full().gap(6).items_center().cursor_pointer()
      .tooltip(open ? "Collapse" : "Expand").on_click(toggle)
      .child(div().flex_none().text_size(12.5).text_color(t.muted).child(name)).child(summary))
    .when(Boolean(extra), (el) => el.child(extra))
    .child(div().id(`${id}-chevron`).h_full().flex_none().flex().items_center().cursor_pointer().on_click(toggle)
      .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(8).flex_none().text_color(t.dim)));
}
