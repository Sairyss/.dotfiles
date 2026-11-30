// nvim: every open neovim of the app in the sidebar, below the agents, whatever tab, space or connected machine it is in.
// Nothing is watched here: the nvim config (nvim/lua/plugins/herdr/app-labels.lua) publishes labels on its terminal
// (`hc label`), and this lists the terminals that carry them:
//   nvim (the directory's name) · nvim.cwd · nvim.file · nvim.mod (buffers with unsaved changes) · nvim.claude (idle | working | blocked: the claude in
// its claudecode.nvim terminal, which the app cannot see) · nvim.seen
// Labels of an nvim that stopped without clearing them (a crash) are ignored once nvim.seen has not changed for
// STALE seconds (compared by change, on this computer's clock: a connected machine's clock may differ).
// When claude stops working the dot turns to the done colour until you look at that terminal (as the agents do).
// Click a row to go to its terminal. Keys: "<key>": "nvim.next" / "nvim.prev" (keys.json) go to the next / previous nvim in the list,
// wrapping around; from a terminal that is no nvim, next goes to the first and prev to the last.
// Props (on the layout block): block, the block's id, so it grows and shrinks with its list.
import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, props, terminals, focused, run, shared, setShared, nextCommand, window as appWindow } from "herdr";

const ROW = 26, HEAD = 28, PAD = 6, IDLE_H = 28;
// The block never grows past this many rows; more editors scroll inside it.
const MAX_ROWS = 5;
const MAX_H = PAD + HEAD + MAX_ROWS * ROW + 8;
// Header row in the look of the usage panel (over9k-usage): name and summary toggle the list, `extra` (a button) keeps
// its own click, and a chevron closes the row on the right. Kept the same in every sidebar mod.
function header(t, id, open, toggle, name, summary, extra) {
  return h_flex().id(id).h(HEAD).mx(10).px(4).gap(6).items_center().rounded(6).flex_none().hover((x) => x.bg(t.hover))
    .child(h_flex().id(`${id}-toggle`).flex_1().min_w(0).h_full().gap(6).items_center().cursor_pointer()
      .tooltip(open ? "Collapse" : "Expand").on_click(toggle)
      .child(div().flex_none().text_size(12.5).text_color(t.muted).child(name)).child(summary))
    .when(Boolean(extra), (el) => el.child(extra))
    .child(div().id(`${id}-chevron`).h_full().flex_none().flex().items_center().cursor_pointer().on_click(toggle)
      .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(8).flex_none().text_color(t.dim)));
}

const STALE = 100; // seconds; nvim refreshes nvim.seen every 30
const now = () => Date.now() / 1000;
const base = (p) => (p.match(/([^/]+)\/*$/) ?? [, p])[1];

// A connected machine's labels omit the machine: its terminal is "machine/t1" but its space is labelled "sp…", while
// the app's id for it is "machine/sp…".
const qualify = (address, id) => (id && address.includes("/") && !id.includes("/") ? `${address.split("/")[0]}/${id}` : id);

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
  return out.sort((a, b) => a.machine.localeCompare(b.machine) || a.dir.localeCompare(b.dir) || a.address.localeCompare(b.address));
}

export default class Nvim extends View {
  init(p, cx) {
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
    const at = list.findIndex((e) => e.address === focused()?.terminal);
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
    const list = this.entries(true);
    const sig = list.map((e) => `${e.address}:${e.dir}:${e.file}:${e.mod}:${e.claude}:${e.done}:${e.space}:${e.tab}:${e.cwd}:${e.machine}:${e.program?.key ?? ""}`).join("|");
    if (sig !== this.sig) {
      this.sig = sig;
      this.sync(list);
      cx.notify();
    }
  }

  // Done where the list changes, not in render(), which may not call commands. Nothing to show is a slim line, not 0:
  // a copy only starts once its block is shown.
  sync(list) {
    const px = list.length ? (this.open ? Math.min(PAD + HEAD + list.length * ROW + 8, MAX_H) : PAD + HEAD) : IDLE_H;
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

  // The program's own icon from the app's table (the tab bar and agents list draw the same), small beside the dot.
  logo(e, t) {
    const p = e.program;
    if (!p?.icon) return null;
    return p.tint ? svg(p.icon).size(13).flex_none().text_color(t.muted) : image(p.icon).w(13).h(13).flex_none();
  }

  render() {
    const t = theme();
    const list = this.entries(false);
    const frame = (el) => el.size_full().min_h(0).bg(t.chrome).border_t(1).border_color(t.border);
    if (!list.length) {
      return frame(h_flex()).px(16).items_center().text_size(11.5).text_color(t.dim).child("Neovim: none open");
    }
    const row = (e) => { const logo = this.logo(e, t); return h_flex().id(`nvim-${e.address}`).px(8).h(ROW).gap(8).flex_none().items_center().rounded(6).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(`${e.cwd}${e.file ? `\n${e.file}` : ""}\nClick: go to it`)
      .on_click(() => this.go(e))
      .child(this.icon(e, t))
      .when(Boolean(logo), (el) => el.child(logo))
      .child(h_flex().flex_1().min_w(0).gap(6).items_center()
        .child(div().flex_none().max_w(120).truncate().text_size(12.5).font_medium().text_color(t.foreground).child(e.dir))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(e.file || "(no file)")))
      .child(div().flex_none().text_size(11).text_color(t.dim).child([e.done ? "claude done" : e.claude ? `claude ${e.claude}` : "", e.machine, e.mod ? `● ${e.mod}` : ""].filter(Boolean).join(" · "))); };
    return frame(v_flex()).pt(3).text_size(13)
      .child(header(t, "nvim-head", this.open, (_e, cx) => this.toggle(cx), "Neovim", div().text_size(11).text_color(t.dim).child(String(list.length))))
      .when(this.open, (el) => el.child(v_flex().id("nvim-list").flex_1().min_h(0).px(8).overflow_y_scrollbar().children(list.map(row))));
  }
}
