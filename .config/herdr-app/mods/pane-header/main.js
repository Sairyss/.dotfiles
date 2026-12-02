// Copy of the shipped `pane` mod (replaced on every start, so it can't be edited; the layout's pane header must use
// this one). Added: an agent's pane is drawn in that agent's colour (a stripe at the left, a faint tint, its name in
// the colour), the colour the tab bar gives its tab (mods/tab-groups, in every space), so you can tell which chat you
// are typing into at a glance. Other panes look as before. Also added, left to right after the folder: the repo and
// branch (git, looked up once per folder), a badge for a pane on a connected machine, an agent's state with how long
// (working 2m 14s, needs you 40s, done 3m ago), and, last, "N lines" when the terminal is scrolled up: click to go back
// to the bottom.
// A pane's header, for layouts that frame their panes:
//   { "tab": "active", "pane": { "header": { "content": { "mod": "pane-header" } } } }
// Shows the program's icon (the app's program table), the agent's name or
// the terminal's title, the folder, and the agent's status; buttons split, zoom and close
// this pane. Props from the app: { pane, terminal }. Click: focus the pane.

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, spaces, props, run, theme, home, layout, exec, checking } from "herdr";
import { alpha } from "./shared-theme.js";
import { baseName, dur } from "./shared-util.js";
import { agentColorOfTab } from "./shared-tab-kind.js";

// Match the first visible tab frame, including the active child of a stack.
function paneFrame(node) {
  if (!node || node.hidden) return null;
  if (node.content?.tab && node.content.pane) return node.content.pane;
  let children = node.children ?? [];
  if (node.type === "stack") {
    const visible = children.filter(child => !child.hidden);
    children = [visible.find(child => child.id === node.active) ?? visible[0]];
  }
  for (const child of children) {
    const frame = paneFrame(child);
    if (frame) return frame;
  }
  return null;
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

// The repo a folder is in: its name, from git's common dir (a worktree is named after its main checkout). Asked once
// per machine and folder; null for no repo (also while it is being asked, and when the machine can't be reached).
// A folder with no answer (not a repo yet, the machine away) is asked again after RETRY ms.
const repos = new Map(), RETRY = 30000;
function repoOf(cwd, on, cx) {
  if (!cwd) return null;
  const key = JSON.stringify([on, cwd]);
  const known = repos.get(key);
  if (!known || (known.name === null && !known.asking && Date.now() - known.at > RETRY)) {
    const entry = { name: null, asking: true, at: Date.now() };
    repos.set(key, entry);
    const done = () => { entry.asking = false; entry.at = Date.now(); };
    exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on })
      .then((r) => {
        done();
        if (r.code !== 0) return;
        const common = r.stdout.trim().replace(/\/+$/, "");
        const own = baseName(common);
        entry.name = (common.endsWith("/.git") ? baseName(common.slice(0, -5)) : own === ".bare" ? baseName(common.slice(0, -6)) : own.replace(/\.git$/, ""));
        cx.notify();
      })
      .catch(done);
  }
  return repos.get(key)?.name ?? null;
}

// An agent's state and for how long it has been so (the tab's own clocks), as a short text; "" when not known.
function stateText(status, tab) {
  const since = status === "working" ? tab?.working_since : tab?.changed_at;
  if (!since) return "";
  const s = (Date.now() - since) / 1000;
  return status === "done" ? (s < 60 ? "done just now" : `done ${dur(s)} ago`) : dur(s);
}

const spinner = (t) => svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900);

export default class Pane extends View {
  init(_props, cx) {
    this.hovered = false;
    if (checking()) return;
    // The app redraws a mod when the scroll state flips (bottom, history, alternate screen), not when the number of
    // lines changes, so the distance is looked at here, often: a number compare, drawn only when it changed.
    this.back = 0;
    cx.timer.every(150, (cx) => {
      const p = this.me(), back = p?.scroll?.from_bottom ?? 0;
      if (back !== this.back) { this.back = back; cx.notify(); }
    });
    // the times tick: redraw each second, only for an agent that works or waits
    cx.timer.every(1000, (cx) => { const p = this.me(); if (p?.program?.agent && (p.status === "working" || p.status === "blocked" || p.status === "done")) cx.notify(); });
  }

  me() {
    return panes().find((p) => p.pane === props()?.pane);
  }

  button(t, id, icon, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/pane/${icon}.svg`).size(14));
  }

  render(cx) {
    const t = theme();
    const p = this.me();
    if (!p) return div();
    const name = p.name || ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
    const pic = icon(p.program, 14, t.dim);
    const st = p.status;
    const sp = spaces().find((x) => x.tabs?.some((tab) => tab.id === p.tab));
    const machine = sp?.machine ?? null;
    const repo = p.branch ? repoOf(p.cwd, machine, cx) : null;
    const tab = sp?.tabs?.find((x) => x.id === p.tab);
    const since = p.program?.agent ? stateText(st, tab) : "";
    const back = p.scroll?.from_bottom ?? 0;
    const pane = p.pane;
    const frame = paneFrame(layout()), bottom = frame?.header?.position === "bottom";
    // The frame's corners are round: the header's own (the stripe, the tint) follows them, inside the frame's border,
    // or its square corners show behind the frame.
    const r = Math.max(0, (frame?.radius ?? 0) - (frame?.border?.width ?? 0));
    const roundOuter = (el, left, right) => bottom ? el.rounded_bl(left ? r : 0).rounded_br(right ? r : 0) : el.rounded_tl(left ? r : 0).rounded_tr(right ? r : 0);
    const hue = p.program?.agent ? agentColorOfTab(t, p.tab) : null;
    return roundOuter(h_flex(), true, true)
      .id(`pane-head-${pane}`)
      .size_full()
      .bg(t.background)
      .overflow_hidden()
      .when(bottom, el => el.border_t(1))
      .when(!bottom, el => el.border_b(1))
      .border_color(t.border)
      .text_size(12)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      // the tint covers the whole header, rounded like the frame
      .child(roundOuter(h_flex().flex_1().min_w(0).h_full().pl(hue ? 6 : 10).pr(10).gap(8).items_center().bg(hue ? alpha(hue, 0.1) : t.background), true, true)
      // the agent's mark: a tall pill, inset from the edge so that it never meets a corner
      .when(Boolean(hue), (el) => el.child(div().flex_none().w(4).h(20).rounded(2).bg(hue)))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(hue ?? t.foreground).child(name))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(folder(p.cwd)))
      // repo and branch
      .when(Boolean(p.branch), el => el.child(h_flex().flex_none().max_w(260).gap(4).items_center().text_color(t.muted)
        .child(svg("mods/workspace-chrome/git-branch.svg").size(12).flex_none())
        .child(div().truncate().child(repo && repo !== p.branch ? `${repo} · ${p.branch}` : p.branch))))
      // a pane of a connected machine
      .when(Boolean(machine), el => el.child(h_flex().flex_none().h(18).px(6).gap(4).items_center().rounded(5).bg(alpha(t.foreground, 0.07))
        .text_size(10.5).text_color(t.muted).child(svg("mods/workspace-chrome/server.svg").size(11).flex_none()).child(machine)))
      // an agent's state, and for how long
      .when(st === "working", el => el.child(spinner(t)).child(div().flex_none().text_color(t.dim).child(since)))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(alpha(t.blocked, 0.15)).text_size(10.5).font_semibold().text_color(t.blocked).child(since ? `Needs you ${since}` : "Needs you")))
      .when(st === "done", el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)).child(div().flex_none().text_color(t.dim).child(since)))
      .when(st === "idle" && Boolean(since) && Boolean(p.program?.agent), el => el.child(div().flex_none().text_color(t.dim).child(`idle ${since}`)))
      .when(this.hovered, el => el
        .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane })))
      // scrolled up in the history: how far, and a way back to the bottom
      .when(back > 0, el => el.child(h_flex().id(`ph-b-${pane}`).flex_none().h(18).px(6).gap(3).items_center().rounded(5).cursor_pointer()
        .bg(alpha(t.accent, 0.18)).text_size(10.5).font_semibold().text_color(t.accent).hover((s) => s.bg(alpha(t.accent, 0.3)))
        .tooltip("Scrolled up: click to go to the bottom")
        .on_click((_e, cx) => { cx.stop_propagation(); run("terminal.scroll", { to: "bottom", terminal: p.terminal }); })
        .child(`↓ ${back} ${back === 1 ? "line" : "lines"}`))));
  }
}
