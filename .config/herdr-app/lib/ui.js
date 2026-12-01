// Shared UI pieces for the herdr-app mods. This is the source; a mod imports its copy, `./shared-ui.js`, which
// `bin/herdr-app-libs sync` writes into the mod's folder (the app can't import through stow's links; see
// mods/README.md, "Shared code"). Edit here, then run the sync. Only defines functions: no state, no host calls
// at load time.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { settings, props, closeOverlay } from "herdr";
import { PANEL_HEAD, ROW_RADIUS, panelTheme as theme } from "./shared-theme.js";

// A theme color (#rrggbb) at some opacity, for a tint behind a row.
export const alpha = (c, a) => (/^#[0-9a-f]{6}/i.test(c ?? "") ? c.slice(0, 7) + Math.round(a * 255).toString(16).padStart(2, "0") : c);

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

// The key help popup, for a mod opened as a modal dialog overlay:
//   openOverlay({ mod: NAME, kind: "dialog", width: 460, modal: true, props: { help: true } })
// In init the overlay's copy focuses a handle; its render returns helpDialog({ id, handle, title, groups }).
// groups: [[title, [[keys[], text], ...]], ...] (Keymap.groups() in keys.js makes them). Esc, ?, Enter, q or a
// click closes it.
export function helpDialog({ id, handle, title, groups, footer }) {
  const t = theme();
  const close = (cx) => { closeOverlay(props().overlay); cx?.stop_propagation(); };
  const row = (keys, text) => h_flex().items_center().gap(10)
    .child(h_flex().w(110).gap(3).flex_none().children(keys.map((k) => keycap(t, k))))
    .child(div().flex_1().text_size(12).text_color(t.muted).child(text));
  const group = ([name, rows]) => v_flex().gap(7)
    .child(div().px(2).text_size(10.5).font_medium().text_color(t.dim).child(name))
    .children(rows.map(([keys, text]) => row(keys, text)));
  return v_flex().id(id).track_focus(handle)
    .on_key_down((e, cx) => { if (["escape", "?", "enter", "q"].includes(e.key)) close(cx); })
    .on_click(() => close())
    .w_full().p(20).gap(16).bg(t.popover).text_color(t.foreground)
    .child(div().text_size(15).font_semibold().child(title))
    .children(groups.map(group))
    .child(div().text_size(10.5).text_color(t.dim).child(footer ?? "Esc or ? closes this help."));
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
