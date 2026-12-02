// nvim: every open neovim of the app in the sidebar, below the agents, whatever tab, space or connected machine it is in.
// Nothing is watched here: the nvim config (nvim/lua/plugins/herdr/app-labels.lua) publishes labels on its terminal
// (`hc label`), and this lists the terminals that carry them:
//   nvim (the directory's name) · nvim.cwd · nvim.file · nvim.mod (buffers with unsaved changes) · nvim.claude (idle | working | blocked: the claude in
// its claudecode.nvim terminal, which the app cannot see) · nvim.seen
// Labels of an nvim that stopped without clearing them (a crash) are ignored once nvim.seen has not changed for
// STALE seconds (compared by change, on this computer's clock: a connected machine's clock may differ).
// When claude stops working the dot turns to the done colour until you look at that terminal (as the agents do).
// The button in the header groups the list by machine (this computer is "local"), by space, or not at all.
// Click a row to go to its terminal; the row of the focused terminal is highlighted (as in the agents list). Keys: "<key>": "nvim.next" / "nvim.prev" (keys.json) go to the next / previous nvim in the list,
// wrapping around; from a terminal that is no nvim, next goes to the first and prev to the last.
// Props (on the layout block): block, the block's id, so it grows and shrinks with its list.
import { panelHeader } from "./shared-ui.js";
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, terminals, focused, run, shared, setShared, nextCommand, openOverlay, closeOverlay, spaces, window as appWindow } from "herdr";
import { panelTheme as theme } from "./shared-theme.js";
import { qualify, baseName as base, nowSec as now } from "./shared-util.js";
import { PANEL_HEAD as HEAD, IDLE_HEAD, LIST_ROW, LIST_GAP } from "./shared-theme.js";

const ROW = LIST_ROW, GROUP_H = LIST_ROW, PAD = 6, IDLE_H = IDLE_HEAD;
// The block never grows past this many rows; more editors scroll inside it.
const MAX_ROWS = 5;
const MAX_H = PAD + HEAD + MAX_ROWS * ROW + 8 + 2 * GROUP_H;
// Grouping (the button in the header, remembered in shared "nvim.group"): by machine, by space, or none. The list is
// sorted by the group, so neighbours share one. A single group gets no header (nothing to tell apart).
const GROUPS = [
  { id: "machine", label: "Group by machine", icon: "server" },
  { id: "space", label: "Group by space", icon: "layers" },
  { id: "none", label: "No groups", icon: "minus" },
];
const groupMode = () => GROUPS.find((g) => g.id === shared("nvim.group")) ?? GROUPS[0];
// The group an editor belongs to: a key (to compare) and the header's text ("" is this computer).
const groupKey = (e, mode) => (mode === "machine" ? e.machine : mode === "space" ? e.space : "");
const groupLabel = (e, mode) => (mode === "machine" ? e.machine || "local" : spaces().find((sp) => sp.id === e.space)?.name || e.space || "(no space)");
const groupCount = (list, mode) => (mode === "none" ? 0 : (n => (n > 1 ? n : 0))(new Set(list.map((e) => groupKey(e, mode))).size));
// Header row: panelHeader in lib/ui.js (the same in every sidebar mod).
const header = panelHeader;

const STALE = 100; // seconds; nvim refreshes nvim.seen every 30


const seenAt = new Map(); // address -> { seen, at }: when nvim.seen last changed, locally

function editors() {
  const out = [];
  const all = terminals();
  // forget closed terminals, so the map doesn't grow for the life of the app
  const addrs = new Set(all.map((t) => t.address));
  for (const a of seenAt.keys()) if (!addrs.has(a)) seenAt.delete(a);
  for (const t of all) {
    const l = t.labels ?? {};
    if (!l.nvim || t.state !== "live") continue;
    const seen = l["nvim.seen"] ?? "";
    const was = seenAt.get(t.address);
    if (!was || was.seen !== seen) seenAt.set(t.address, { seen, at: now() });
    if (now() - seenAt.get(t.address).at > STALE) continue;
    const cwd = l["nvim.cwd"] ?? "";
    const file = l["nvim.file"] ?? "";
    out.push({ address: t.address, dir: l.nvim, cwd, file: file ? base(file) : "", mod: Number(l["nvim.mod"]) || 0, claude: l["nvim.claude"] ?? "",
      machine: t.address.includes("/") ? t.address.split("/")[0] : "", program: t.program,
      space: qualify(t.address, l["herdr.space"]), tab: qualify(t.address, l["herdr.tab"]) });
  }
  const mode = groupMode().id;
  const order = new Map(spaces().map((sp, i) => [sp.id, i]));
  const rank = (e) => (mode === "space" ? order.get(e.space) ?? 1e9 : 0);
  return out.sort((a, b) => rank(a) - rank(b) || a.machine.localeCompare(b.machine) || a.dir.localeCompare(b.dir) || a.address.localeCompare(b.address));
}

export default class Nvim extends View {
  init(p, cx) {
    if (props()?.groupMenu) return;
    this.opts = props() ?? p ?? {};
    this.px = null;
    this.open = shared("nvim.open") !== false; // list shown or only the header; remembered
    this.sig = null; // not "": the first tick must size the block even when there is nothing to list
    this.prev = new Map(); // address -> claude's last state
    this.done = new Set(); // addresses whose claude finished since you last looked
    // Cheap: a tick only redraws when something shown changed.
    cx.timer.every(1000, (cx) => this.tick(cx));
    this.tick(cx);
    cx.spawn(async () => {
      try {
        for (;;) {
          const c = await nextCommand();
          if (c === "next" || c === "prev") this.jump(c === "next" ? 1 : -1);
        }
      } catch {
        // the view was torn down: stop listening
      }
    });
  }

  // Go to the neighbour of the focused terminal in the sidebar's order.
  jump(by) {
    const list = this.entries(false);
    if (!list.length) return;
    // (run from the prefix popup, nothing may be focused yet: the terminal tick() last saw counts)
    const here = focused()?.terminal ?? this.lastTerminal;
    const at = list.findIndex((e) => e.address === here);
    const to = at < 0 ? (by > 0 ? 0 : list.length - 1) : (at + by + list.length) % list.length;
    this.go(list[to]);
  }

  // The editors, with the done marks brought up to date. Only the tick changes them; render just reads.
  entries(update) {
    const list = editors();
    if (update) {
      // (only when the window is on screen: a finish in the pane you last used isn't seen yet otherwise)
      const here = appWindow()?.visible !== false ? focused()?.terminal : null;
      const live = new Set(list.map((e) => e.address));
      for (const a of [...this.prev.keys()]) if (!live.has(a)) { this.prev.delete(a); this.done.delete(a); }
      for (const e of list) {
        if (this.prev.get(e.address) === "working" && e.claude === "idle") this.done.add(e.address);
        if (e.claude === "working" || e.address === here) this.done.delete(e.address);
        this.prev.set(e.address, e.claude);
      }
    }
    for (const e of list) e.done = this.done.has(e.address);
    return list;
  }

  tick(cx) {
    if (focused()?.terminal) this.lastTerminal = focused().terminal;
    const list = this.entries(true);
    const sig = (focused()?.terminal ?? "") + "#" + groupMode().id + "#" + spaces().map((sp) => sp.name).join(",") + "#" + list.map((e) => `${e.address}:${e.dir}:${e.file}:${e.mod}:${e.claude}:${e.done}:${e.space}:${e.tab}:${e.cwd}:${e.machine}:${e.program?.key ?? ""}`).join("|");
    if (sig !== this.sig) {
      this.sig = sig;
      this.sync(list);
      cx.notify();
    }
  }

  // Done where the list changes, not in render(), which may not call commands. Nothing to show is a slim line, not 0:
  // a copy only starts once its block is shown.
  sync(list) {
    const px = list.length ? (this.open ? Math.min(PAD + HEAD + list.length * ROW + groupCount(list, groupMode().id) * GROUP_H + 8, MAX_H) : PAD + HEAD) : IDLE_H;
    if (!this.opts.block || px === this.px) return;
    this.px = px;
    run("layout.resize", { id: this.opts.block, px });
  }

  toggle(cx) {
    this.open = !this.open;
    setShared("nvim.open", this.open);
    this.sync(this.entries(true));
    cx.notify();
  }

  go(e) {
    if (e.space) run("space.select", { id: e.space });
    if (e.tab) run("tab.select", { id: e.tab });
    run("pane.focus", { terminal: e.address });
  }

  // The dot is lit while claude works (a ring around it), a "!" when it needs you, in the done colour once it finished
  // and you haven't looked, dim otherwise
  icon(e, t) {
    if (e.claude === "blocked") return div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
    if (e.claude === "working") return div().size(14).flex_none().rounded(7).bg(t.working + "40").flex().items_center().justify_center().child(div().size(8).rounded(4).bg(t.working));
    if (e.done) return div().size(14).flex_none().flex().items_center().justify_center().child(div().size(8).rounded(4).bg(t.done ?? t.accent));
    return div().size(14).flex_none().flex().items_center().justify_center().child(div().size(7).rounded(4).bg(t.dim + "80"));
  }

  // Neovim's icon, small beside the dot. Every row is a neovim, so it is not read from the terminal's program: a
  // neovim that herdr-run started in its wrapper shell reports "bash" there.
  logo(_e, t) {
    return svg("icons/nvim.svg").size(13).flex_none().text_color(t.muted);
  }

  // The popup of the group button: the same look as the agents' sort menu.
  groupMenu(t) {
    const on = groupMode().id;
    return v_flex().w_full().p(5).bg(t.popover).text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Group neovim"))
      .children(GROUPS.map((g) => h_flex().id(`group-${g.id}`).h(31).px(8).gap(9).rounded(7).items_center().text_color(t.foreground).cursor_pointer()
        .hover((el) => el.bg(t.hover))
        .on_click(() => { setShared("nvim.group", g.id); closeOverlay(props().overlay); })
        .child(svg(`mods/workspace-chrome/${g.icon}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().child(g.label))
        .when(g.id === on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground)))));
  }

  render() {
    const t = theme();
    if (props()?.groupMenu) return this.groupMenu(t);
    const list = this.entries(false);
    const frame = (el) => el.size_full().min_h(0).bg(t.chrome).border_t(1).border_color(t.border);
    if (!list.length) {
      return frame(h_flex()).px(14).items_center().text_size(10.5).text_color(t.dim).child("Neovim: none open");
    }
    const here = focused()?.terminal;
    const row = (e) => { const logo = this.logo(e, t); return h_flex().id(`nvim-${e.address}`).px(8).h(ROW).gap(LIST_GAP).flex_none().items_center().rounded(6).cursor_pointer()
      .when(e.address === here, (el) => el.bg(t.selected)) // the focused editor, highlighted like the agents list
      .hover((s) => s.bg(t.hover))
      .tooltip(`${e.cwd}${e.file ? `\n${e.file}` : ""}\nClick: go to it`)
      .on_click(() => this.go(e))
      .child(this.icon(e, t))
      .when(Boolean(logo), (el) => el.child(logo))
      .child(h_flex().flex_1().min_w(0).gap(6).items_center()
        .child(div().flex_none().max_w(120).truncate().text_size(12.5).font_medium().text_color(t.foreground).child(e.dir))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(e.file || "(no file)")))
      .child(div().flex_none().text_size(11).text_color(t.dim).child([e.done ? "claude done" : e.claude ? `claude ${e.claude}` : "", e.machine, e.mod ? `● ${e.mod}` : ""].filter(Boolean).join(" · "))); };
    // A small header where the machine changes (only when there is more than one machine).
    const mode = groupMode();
    const grouped = groupCount(list, mode.id) > 0;
    const head = (e) => h_flex().px(8).h(GROUP_H).flex_none().items_center().text_size(11).font_medium().text_color(t.dim)
      .child(div().truncate().child(groupLabel(e, mode.id)));
    const rows = list.flatMap((e, i) => (grouped && (i === 0 || groupKey(list[i - 1], mode.id) !== groupKey(e, mode.id)) ? [head(e), row(e)] : [row(e)]));
    // The group button; its own hover (raised) shows on the header's hover colour, as the agents' sort button does.
    const button = div().id("nvim-group").flex_none().w(22).h(20).rounded(5).flex().items_center().justify_center().cursor_pointer()
      .text_color(t.dim).hover((x) => x.bg(t.raised).text_color(t.foreground))
      .tooltip(`Group neovim: ${mode.label.replace(/^Group /, "")}`)
      .on_click(() => openOverlay({ mod: "nvim", kind: "popup", width: 200, height: 140, props: { groupMenu: true } }))
      .child(svg(`mods/workspace-chrome/${mode.icon}.svg`).size(14));
    return frame(v_flex()).pt(3).text_size(13)
      .child(header(t, "nvim-head", this.open, (_e, cx) => this.toggle(cx), "Neovim", div().text_size(11).text_color(t.dim).child(String(list.length)), button))
      .when(this.open, (el) => el.child(v_flex().id("nvim-list").flex_1().min_h(0).px(8).overflow_y_scrollbar().children(rows)));
  }
}
