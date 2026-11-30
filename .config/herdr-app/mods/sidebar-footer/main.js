// Copy of the footer of the shipped `workspace-chrome` mod without the
// "Add machine" row. The shipped mod is replaced on every start, so it can't
// be edited; the layout's sidebar-footer block (in `rightbar`) must use this one.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, run, updates, layout, window } from "herdr";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n) => String(n).padStart(2, "0");

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The footer lives in the right panel (`rightbar`); its rail is decided by that panel's width.
const narrow = () => (find(layout(), "rightbar")?.size?.px ?? Infinity) < 160;

export default class SidebarFooter extends View {
  init(_props, cx) {
    // Minute resolution is enough and every redraw repaints the whole window:
    // poll cheaply, redraw only when the shown minute changed (and the window
    // is visible).
    this.shown = this.clock();
    cx.timer.every(15000, (cx) => {
      const c = this.clock();
      if (c !== this.shown && window()?.visible !== false) { this.shown = c; cx.notify(); }
    });
  }

  clock() {
    const d = new Date();
    return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}  ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  render() {
    const t = theme();
    const collapsed = narrow();
    const ready = div().size(6).rounded_full().bg(t.accent);
    return v_flex().size_full().bg(t.chrome).border_t(1).border_color(t.border).px(8).pt(4).pb(8).text_size(13)
      .when(collapsed, el => el.px(0).items_center())
      .child(h_flex().id("settings").h(28).px(8).gap(9).items_center().rounded(8)
        .when(collapsed, el => el.relative().w(32).px(0).justify_center().tooltip("Settings"))
        .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .on_click(() => run("app.settings")).child(svg("mods/workspace-chrome/settings.svg").size(14))
        .when(!collapsed, el => el.child("Settings"))
        .when(Boolean(updates().app.ready), el => el.child(collapsed ? ready.absolute().top(5).right(6) : ready))
        // Date and time at the right edge; the narrow rail has no room for it.
        .when(!collapsed, el => el.child(div().flex_1()).child(div().text_size(11.8).text_color(t.muted).child(this.shown = this.clock()))));
  }
}
