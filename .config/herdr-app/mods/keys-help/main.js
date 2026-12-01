// keys-help: a key list popup for any mod. A mod opens it with
//   openOverlay({ mod: "keys-help", kind: "dialog", width: 460, modal: true,
//                 props: { title, groups, footer? } })
// groups: [[group title, [[keys[], description], ...]], ...] (Keymap.groups() in lib/keys.js makes them).
// The filter field has the keyboard from the start: typing keeps the rows whose keys or description contain the
// text. Esc clears the filter, or closes the popup when it is empty; Enter closes it.
// Why a mod of its own: a key a mod binds in its keys.json section (j, k, /, Esc ...) goes to that mod's copies as a
// command, never to a popup of the same mod as a key event, so the popup couldn't take those letters as text.
// This mod has no section in keys.json, so every key reaches it as a key event.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, closeOverlay } from "herdr";
import { keycap } from "./shared-ui.js";
import { panelTheme as theme } from "./shared-theme.js";

const close = () => closeOverlay(props().overlay);

export default class KeysHelp extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Filter keys" });
    this.input.on("change", (_e, cx) => cx.notify());
    this.input.on("submit", () => close());
    this.input.focus();
    // as in the host's help mod: the overlay may take the focus back while it opens
    cx.timer.after(150, () => this.input.focus());
  }

  render() {
    const t = theme(), p = props() ?? {};
    const text = this.input.value(), q = text.trim().toLowerCase();
    const match = ([keys, desc]) => `${keys.join(" ")} ${desc}`.toLowerCase().includes(q);
    const groups = (p.groups ?? []).map(([name, rows]) => [name, q ? rows.filter(match) : rows]).filter(([, rows]) => rows.length);
    const row = ([keys, desc]) => h_flex().items_center().gap(10)
      .child(h_flex().w(110).gap(3).flex_none().children(keys.map((k) => keycap(t, k))))
      .child(div().flex_1().text_size(12).text_color(t.muted).child(desc));
    const group = ([name, rows]) => v_flex().gap(7)
      .child(div().px(2).text_size(10.5).font_medium().text_color(t.dim).child(name))
      .children(rows.map(row));
    return v_flex().id("keys-help").track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        if (text) this.input.set_value(""); else close();
        cx.stop_propagation(); cx.notify();
      })
      .w_full().p(20).gap(16).bg(t.popover).text_color(t.foreground)
      .child(div().text_size(15).font_semibold().child(p.title ?? "Keys"))
      .child(h_flex().flex_none().h(24).px(8).items_center().rounded(6).bg(t.background).border_1().border_color(t.accent)
        .child(Input.new(this.input).flex_1().h_full().text_size(12).text_color(t.foreground)))
      .children(groups.map(group))
      .when(!groups.length, (el) => el.child(div().text_size(12).text_color(t.dim).child("No key matches")))
      .child(div().text_size(10.5).text_color(t.dim).child(p.footer ?? "Type to filter. Esc clears the filter, then closes."));
  }
}
