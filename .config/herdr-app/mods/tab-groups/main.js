// Tab bar grouped by how you reach a tab (our own copy of the shipped `tabs` mod, which is replaced on every start;
// the layout's `tabs` block must use this one). Changed from upstream: the tabs of the shown space are sorted into
//   terminals  shells you cycle with `prefix k`, and tabs herdr-run opened for a job (a bolt icon): no number
//   agents     terminals whose program reports a status; numbered 1-9, `ctrl-1`..`ctrl-9` jump to them
//   apps       one per space, each has a key of its own (nvim, btop, yazi, ...): only an icon at the right edge
// A job (lib/jobs.js, also one typed in a shell) shows a spinner while it runs, then a dot (done, or failed), and
// its command and run time on a tab that nobody named. Everything else (+ menu, Files button, window buttons,
// per-space panel memory, wheel switching, drag to reorder) is the shipped behaviour.
//
// Key commands (keys.json, `mod:tab-groups` is not needed: global keys are enough):
//   tab-groups.agent-1 .. agent-9   go to the Nth agent tab of the shown space
//   tab-groups.agent-next / .agent-prev   the next / previous agent tab of the shown space, wrapping around
//   tab-groups.next / .prev   the next / previous tab in the order of the bar (terminals, agents, apps), wrapping
//   around; the keys and the wheel use them, so going through the tabs follows what is drawn, not the tab order
// What counts as an app, and the icons: lib/tab-kind.js (the tab history panel uses it too). Requirements: the shared
// libs
// (`herdr-app-libs sync`).

import { View, div, svg } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, run, openOverlay, window, shared, layout, settings, nextCommand, checking } from "herdr";
import { panelTheme as theme, alpha } from "./shared-theme.js";
import { baseName, dur, nowSec } from "./shared-util.js";
import { listJobs, jobStatus, STEP } from "./shared-jobs.js";
import { agentColorOfTab, classifyTab, kindSig, syncAgentColors, tabContext, tabIcon } from "./shared-tab-kind.js";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// The auto-title service numbers tabs ("2 · fix login"); the bar shows no numbers, agents get their key's.
const unnumber = (s) => (s ?? "").replace(/^\d+\s*[·.:)-]\s+/, "");

// An agent tab Herdr named (unnamed, or after its program) follows its agent's live title, as the agents list does;
// a name the person gave (or the auto-title service) stays.
function agentLabel(tab, lead, agentName) {
  const prog = agentName ?? lead?.program?.name;
  const base = tab.named ? unnumber(tab.name) : prog ?? "Agent";
  const live = clean(lead?.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

// A terminal tab's name: what someone (or auto-title) called it, else the command of its job, else its folder.
function terminalLabel(tab, lead, job) {
  if (tab.named) return unnumber(tab.name);
  if (job?.line) return job.line;
  return lead?.cwd ? baseName(lead.cwd) : lead?.program?.name ?? "Terminal";
}

// The tabs of a space in their three groups: { terminals, agents, apps }, each a list of classifyTab() results.
function classify(space) {
  const out = { terminals: [], agents: [], apps: [] };
  const all = panes(), ctx = tabContext();
  for (const tab of space?.tabs ?? []) {
    const it = classifyTab(tab, all, ctx);
    out[it.kind === "agent" ? "agents" : it.kind === "app" ? "apps" : "terminals"].push(it);
  }
  return out;
}

// A tab whose group is not known yet stays out of the bar for this long (ms): herdr-app-run labels the terminal it
// makes a moment after the tab exists, and until then an agent or an app looks like a plain shell and would show
// among the terminals before moving. Only a tab seen as a terminal waits; agents and apps show at once.
const GRACE = 500;

export default class TabGroups extends View {
  // classify() without the terminals that are still new. Tabs present when the mod starts, and every tab already
  // there when a space is first looked at, count as old (all spaces are noted on each call, not only the shown one).
  groups(space) {
    const now = Date.now(), first = !this.firstSeen;
    this.firstSeen ??= new Map();
    for (const sp of spaces()) for (const tab of sp.tabs ?? []) if (!this.firstSeen.has(tab.id)) this.firstSeen.set(tab.id, first ? 0 : now);
    const out = classify(space);
    out.terminals = out.terminals.filter((it) => now - this.firstSeen.get(it.tab.id) >= GRACE);
    return out;
  }

  init(_props, cx) {
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    try { this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}"); } catch { this.panels = {}; }
    if (!this.panels || typeof this.panels !== "object" || Array.isArray(this.panels)) this.panels = {};
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    if (checking()) return;
    // Redraw when a tab changes group (its labels are not reactive, see kindSig) or a job's state or run time step
    // changes (STEP seconds). Cheap: a few lookups, and nothing is drawn unless the text changed.
    this.sig = "";
    cx.timer.every(250, (cx) => {
      const t = nowSec();
      const { terminals, agents, apps } = this.groups(spaces().find((s) => s.active));
      const sig = [...terminals, ...agents, ...apps].map(kindSig).join("|") + "#"
        + listJobs().map((j) => `${j.address}:${j.state}:${j.state === "working" ? Math.floor((t - j.start) / STEP) : ""}`).join("|");
      if (sig !== this.sig) { this.sig = sig; cx.notify(); }
      // The one place that assigns the agents' colours (lib/tab-kind.js), and it looks at every space: right away when
      // a tab of the shown space has none yet, else every 2 s (an agent of another space may be new).
      const t0 = Date.now();
      if (agents.some((it) => agentColorOfTab(theme(), it.tab.id) === null) || t0 - (this.syncedAt ?? 0) > 2000) {
        this.syncedAt = t0;
        syncAgentColors();
      }
    });
    cx.spawn(async (cx) => {
      try {
        for (;;) {
          this.command(await nextCommand());
          cx.notify();
        }
      } catch {
        // the view was torn down: stop listening
      }
    });
  }

  // "agent-N" goes to the Nth agent tab; "agent-next" / "agent-prev" step through them, wrapping around.
  // The tab after / before the shown one in the order the bar draws (terminals, agents, apps), wrapping around.
  step(step) {
    const space = spaces().find((s) => s.active);
    const { terminals, agents, apps } = this.groups(space); // what the bar draws
    let order = [...terminals, ...agents, ...apps];
    // the shown tab is a terminal still in its GRACE: step from where it will be drawn, not from the start
    if (!order.some((it) => it.tab.active)) {
      const all = classify(space);
      order = [...all.terminals, ...all.agents, ...all.apps];
    }
    if (!order.length) return;
    const at = order.findIndex((it) => it.tab.active);
    const to = at < 0 ? (step > 0 ? 0 : order.length - 1) : (at + step + order.length) % order.length;
    if (to !== at) run("tab.select", { id: order[to].tab.id });
  }

  command(c) {
    if (c === "next" || c === "prev") return this.step(c === "next" ? 1 : -1);
    const { agents } = classify(spaces().find((s) => s.active));
    if (!agents.length) return;
    const n = /^agent-(\d)$/.exec(c);
    if (n) { const it = agents[Number(n[1]) - 1]; if (it) run("tab.select", { id: it.tab.id }); return; }
    if (c !== "agent-next" && c !== "agent-prev") return;
    const at = agents.findIndex((it) => it.tab.active), step = c === "agent-next" ? 1 : -1;
    const to = at < 0 ? (step > 0 ? 0 : agents.length - 1) : (at + step + agents.length) % agents.length;
    run("tab.select", { id: agents[to].tab.id });
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) this.step(e.delta_lines.y > 0 ? -1 : 1);
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    this.step(e.delta.y > 0 ? -1 : 1);
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  render() {
    const t = theme();
    const space = spaces().find(p => p.active);
    const groups = this.groups(space);
    const shown = space?.tabs ?? [];
    const stop = (_e, cx) => cx.stop_propagation();
    const tint = (c, a) => alpha(c, a);
    const spinner = (size = 12) => svg("mods/workspace-chrome/spinner.svg").size(size).flex_none().text_color(t.working).spin(900);

    // Behaviour every tab shares, a pill or an app icon: click, double-click to rename, drag to reorder, right-click
    // menu.
    const behave = (el, c) => el
      .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = c.id; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
      .on_mouse_up("left", () => {
        const from = this.pressed; this.pressed = null;
        if (from && from !== c.id) run("tab.move", { id: from, index: shown.findIndex(x => x.id === c.id) + 1 });
        else run("tab.select", { id: c.id });
      })
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); });

    // Order of the scrolling part, flat so scroll_to_item can find the active tab's index.
    const flat = [];
    let activeAt = -1;

    const pill = (it, kind, n) => {
      const { tab: c, lead, job } = it;
      const on = c.active;
      const hue = kind === "agent" ? agentColorOfTab(t, c.id) : null; // this agent's colour, in every space
      const jobState = job ? jobStatus(job) : null;
      const status = kind === "agent" ? c.status : jobState;
      const name = kind === "agent" ? agentLabel(c, lead, it.agentName) : terminalLabel(c, lead, job);
      const icon = tabIcon(it, t, { size: 14, color: on ? t.foreground : kind === "agent" ? t.muted : t.dim });
      const index = flat.length;
      if (on) activeAt = index;
      const el = h_flex().id(`tab-${c.id}`).h(28).px(9).gap(6).rounded(7).items_center().flex_none().text_size(12.8)
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(activeAt < 0 || index <= activeAt, el => el.on_size_change((_size, cx) => { if (activeAt >= 0) this.scroll.scroll_to_item(activeAt); cx.notify(); }))
        .border(1).border_color(on ? hue ?? t.border : "#00000000").bg(on ? (hue ? tint(hue, 0.13) : t.raised) : "#00000000").text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(on ? (hue ? tint(hue, 0.13) : t.raised) : t.hover))
        .when(kind === "agent" && n < 9, el => el.tooltip(`ctrl-${n + 1}`))
        .when(kind === "agent" && n < 9, el => el.child(div().flex_none().w(14).h(14).rounded(4).flex().items_center().justify_center().text_size(10).font_semibold().bg(hue ? (on ? hue : tint(hue, 0.25)) : tint(t.foreground, 0.08)).text_color(hue ? (on ? t.background : hue) : t.dim).child(String(n + 1))))
        .when(Boolean(icon), el => el.child(icon))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(job?.state === "working", el => el.child(div().text_size(11).text_color(t.dim).flex_none().child(dur(Math.floor((nowSec() - job.start) / STEP) * STEP))))
        .when(status === "working", el => el.child(spinner()))
        .when(status === "blocked" || status === "done", el => el.child(div().size(6).flex_none().rounded(3).bg(t[status])))
        .when(on, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
      return behave(el, c);
    };

    // Start of a group: its glyph and how many tabs it holds.
    const chip = (icon, count, tip) => h_flex().flex_none().h(22).px(6).gap(4).rounded(6).items_center().text_size(10.5)
      .bg(tint(t.foreground, 0.05)).text_color(t.dim).tooltip(tip)
      .child(svg(icon).size(12)).child(String(count));
    const divider = () => div().flex_none().w(1).h(16).mx(6).bg(t.border);

    const addGroup = (items, kind, icon, tip) => {
      if (!items.length) return;
      if (flat.length) flat.push(divider());
      flat.push(chip(icon, items.length, tip));
      items.forEach((it, n) => flat.push(pill(it, kind, n)));
    };
    addGroup(groups.terminals, "terminal", "mods/tab-groups/terminal.svg", "Terminals: prefix k");
    addGroup(groups.agents, "agent", "mods/tab-groups/sparkle.svg", "Agents: ctrl-1 to ctrl-9");

    // Apps: an icon each at the right; the active one is lit.
    const appButton = (it) => {
      const { tab: c, lead, app } = it, on = c.active;
      const name = app && app !== "mod" ? app : lead?.program?.name ?? unnumber(c.name);
      const where = lead?.cwd ? baseName(lead.cwd) : "";
      const el = h_flex().id(`tab-${c.id}`).size(26).flex_none().items_center().justify_center().rounded(7)
        .border(1).border_color(on ? t.border : "#00000000").bg(on ? t.raised : "#00000000").text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(on ? t.raised : t.hover))
        .tooltip(where ? `${name} · ${where}` : name)
        .child(tabIcon(it, t, { size: 15, color: on ? t.accent : t.muted })); // the active app lights up blue
      return behave(el, c);
    };

    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);

    if (activeAt >= 0 && (activeAt !== this.activeAt || space?.id !== this.activeSpace)) this.scroll.scroll_to_item(activeAt);
    this.activeAt = activeAt;
    this.activeSpace = space?.id;

    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const enabled = shared("workspace.panels") ?? ["files", "changes"];
    this.syncPanel(space, panel, body, enabled);
    const panelButton = (id, label, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => {
          if (on) run("layout.hide", { id: "panel" });
          else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
        }).child(svg(icon).size(14)).child(label);
    };
    return h_flex().size_full().min_w(0).px(10).pl(lightsPadding).gap(4).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => this.wheel(e))
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar().track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (activeAt >= 0) { this.scroll.scroll_to_item(activeAt); cx.notify(); } })
        .children(flat))
      .when(groups.apps.length > 0, el => el.child(h_flex().flex_none().gap(2).p(2).rounded(9).items_center().bg(tint(t.foreground, 0.05)).children(groups.apps.map(appButton))))
      .child(button("tab-new", "+", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })))
      .when(enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
}
