// Copy of the shipped `agents` mod (replaced on every start, so it can't be edited; the layout's
// agents block must use this one). Added: under an agent, the sub-agents and background commands
// its program reports on the terminal (`records` of `hc get`, one per Claude Code Task sub-agent or
// background Bash command) are listed like hc-started sub-agents; rows are tighter. Key commands
// (keys.json): agents-tree.waiting jumps to the latest agent or job waiting for you (else a working one), .left /
// .right go to the next pane, or the next tab from the edge pane.
// Agents in grouped or priority views; parents take their most urgent sub-agent's place.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, terminals, panes, focused, spaces, run, shared, setShared, setAgentOrder, nextCommand, openOverlay, closeOverlay, props, window, layout } from "herdr";
import { panelTheme as theme } from "./shared-theme.js";
import { agentColorOfTab } from "./shared-tab-kind.js";
import { findBlock as find, isNarrow, collapsiblePanel } from "./shared-sidebar.js";
import { PANEL_HEAD as HEAD, LIST_ROW, LIST_SUB_ROW, LIST_GAP, ROW_RADIUS } from "./shared-theme.js";
import { listJobs } from "./shared-jobs.js";


// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => isNarrow("sidebar");

// To the rail (on macOS wide enough for the traffic lights), or back to the width it had.
function toggleSidebar() {
  const width = find(layout(), "sidebar")?.size?.px;
  if (!narrow()) setShared("sidebar.width", width);
  // Mods edited before the rail went by width still read the flag.
  setShared("sidebar.collapsed", !narrow());
  run("layout.resize", { id: "sidebar", px: narrow() ? (shared("sidebar.width") ?? 268) : window()?.platform === "macos" ? 76 : 44 });
}

// The whole panel folds to its header, like the nvim and jobs panels: the block shrinks to the header's
// height and grows back to its layout weight. Kept in shared("agents.open") so it survives a restart.
const { isOpen, setOpen } = collapsiblePanel("agents", "agents", 2);

// Drops what an agent puts before its title: a status glyph or spinner and the separator
// after it ("✦  Working", "⠋ - Thinking"), and Codex's blinking "[ ! ] " / "[ . ] " mark.
// Stops at an opening bracket or quote, so a title that starts with one ("[web] login") keeps it,
// and at an emoji ("🔴 login", "❤️ deploy"), except for known status marks.
const clean = (s) => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

function leadPanes(all) {
  const leads = new Map();
  for (const p of all) {
    if (!p.terminal) continue;
    const current = leads.get(p.tab);
    // First agent, else first focused terminal, else first terminal in the tab.
    if (!current || (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused)))) leads.set(p.tab, p);
  }
  return leads;
}

function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((l?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== (l?.terminal ?? l?.address) && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
  return (tab.name === prog || !tab.named) && telling ? live : tab.name;
}
// An automatic tab name reads "1 \u00b7 folder \u203a program \u203a title": the row wants only the title (the
// part after the last \u203a), else the name without its leading "N \u00b7 ".
const tail = (name) => {
  const last = (name ?? "").split("\u203a").pop().trim();
  return last.replace(/^\d+ \u00b7 /, "") || name;
};
// Row heights: LIST_ROW and LIST_SUB_ROW of lib/theme.js, the same in every list panel.
// The elbow of a sub-agent row ends at the row's middle.
const ROW_H = LIST_ROW;
const SUB_H = LIST_SUB_ROW;
// A sub-agent's guide lines start this far from the list's edge and take this much per level, as
// the tabs under a space do in the spaces mod (its trunk at 8, GUIDE_W 11).
const SUB_PAD = 8;
const SUB_LEVEL = 11;
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
// A sub-agent without a pane isn't in agents(): its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is the news.
// A kept sub-agent (one with a pane) is in agents() too: it keeps its own status, done included.
const kidStatus = (k, listed) => {
  if (listed.has(k.address)) return listed.get(k.address);
  const s = k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};
const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
];
const sortOf = () => SORTS.find((s) => s.id === shared("agents.sort")) ?? SORTS[0];
const SECTION = { 4: "Needs you", 3: "Done", 2: "Working", 1: "Idle" };
const SECTION_STATUS = { 4: "blocked", 3: "done", 2: "working" };

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// The agent's icon from the app's program table: a one-color glyph or a picture.
function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

export default class Agents extends View {
  init(_props, cx) {
    if (props()?.sortMenu) return;
    this.folded = new Set();
    // The block starts at its layout weight; a folded panel is shrunk again here.
    if (!isOpen()) run("layout.resize", { id: "agents", px: HEAD });
    // Each agent's last state and when it changed (ms), kept across restarts.
    try { this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}"); } catch { this.changed = {}; }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};
    try { this.pendingPins = JSON.parse(localStorage.getItem("pins") ?? "[]"); } catch { this.pendingPins = []; }
    if (!Array.isArray(this.pendingPins)) this.pendingPins = [];
    if (!this.pendingPins.length) localStorage.removeItem("pins");
    this.migratingPins = new Set();
    cx.timer.every(30000, (cx) => cx.notify());
    // Key command "<key>": "agents-tree.waiting" (keys.json): go to the latest agent or job waiting for you.
    cx.spawn(async (cx) => {
      try {
        for (;;) {
          const c = await nextCommand();
          if (c === "waiting") this.jumpWaiting();
          else if (c === "right" || c === "left") this.goPaneOrTab(c, cx);
        }
      } catch {
        // the view was torn down: stop listening
      }
    });
  }

  // Key commands "<key>": "agents-tree.left" / ".right" (keys.json): the next pane in that direction, and from the
  // pane at the edge the previous / next tab. pane.go reports nothing, so see whether focus moved; it takes a moment.
  goPaneOrTab(direction, cx) {
    const before = focused()?.pane;
    run("pane.go", { direction });
    cx.timer.after(60, () => {
      const now = focused()?.pane;
      if (!before || now === before) run(direction === "right" ? "tab-groups.next" : "tab-groups.prev");
    });
  }

  // The most recent agent that is done or blocked, or job that finished or failed, other than the focused
  // terminal. Each press takes one not visited yet, newest first, so a blocked agent (which stays blocked
  // when looked at) doesn't bring you back and forth between two; when all were visited it starts over.
  // With nothing waiting, the same goes for the agents and jobs that are working (newest start first), so the
  // key always has somewhere to go; waiting ones always come first. Within each, the focused space's come before
  // other spaces'.
  jumpWaiting() {
    // (run from the prefix popup, nothing may be focused yet: the focus render() last saw counts)
    const now = focused(), f = now?.terminal ? now : this.lastFocus, here = f?.terminal, space = f?.space;
    const collect = (waiting) => {
      const found = [];
      for (const a of agents()) {
        const on = waiting ? a.status === "blocked" || a.status === "done" : a.status === "working";
        if (on && a.address !== here) {
          found.push({
            key: a.address, at: this.since(a), seq: a.seq, pane: a.pane, space: a.space, local: !!space && a.space === space,
          });
        }
      }
      for (const j of listJobs()) {
        if ((j.state === "working") === waiting || j.hidden || j.address === here) continue;
        const at = (waiting ? j.end ?? 0 : j.start ?? 0) * 1000;
        found.push({
          key: j.address, at, seq: 0, terminal: j.address, space: j.space, tab: j.tab, local: !!space && j.space === space,
        });
      }
      // The focused space's own ones first, then the rest, each newest first.
      return found.sort((x, y) => y.local - x.local || y.at - x.at || y.seq - x.seq);
    };
    let found = collect(true);
    if (!found.length) found = collect(false);
    // key -> the item's time when visited: news since then (it finished again) makes it unvisited
    this.visited ??= new Map();
    const seen = (x) => this.visited.has(x.key) && this.visited.get(x.key) >= x.at;
    let latest = found.find((x) => !seen(x));
    if (!latest && found.length) { this.visited.clear(); latest = found[0]; }
    if (!latest) return;
    // forget only agents and jobs that are gone (not the focused one, which `found` leaves out)
    const keys = new Set([...agents().map((a) => a.address), ...listJobs().map((j) => j.address)]);
    for (const k of this.visited.keys()) if (!keys.has(k)) this.visited.delete(k);
    this.visited.set(latest.key, latest.at);
    if (latest.pane) { run("pane.focus", { pane: latest.pane }); return; }
    if (latest.space) run("space.select", { id: latest.space });
    if (latest.tab) run("tab.select", { id: latest.tab });
    run("pane.focus", { terminal: latest.terminal });
  }

  // Stamps agents whose state changed. Done and idle count as one: looking at a
  // finished agent turns done into idle, and looking isn't the agent doing anything.
  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: now };
      dirty = true;
    }
    if (!dirty) return;
    // Gone and old: the list alone is empty right after a start.
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("changed", JSON.stringify(this.changed));
  }

  // Keep offline pins until their terminal returns, and keep each pending until
  // core echoes the label so a failed write doesn't erase the old pin.
  migratePins(all) {
    const listed = new Map(all.filter((t) => t.state === "live").map((t) => [t.address, t]));
    const pending = this.pendingPins.filter((address) => {
      const terminal = listed.get(address);
      if (!terminal) return true;
      if (terminal.labels?.["herdr.pinned"]) return false;
      if (!this.migratingPins.has(address)) {
        this.migratingPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length === this.pendingPins.length) return;
    this.pendingPins = pending;
    if (pending.length) localStorage.setItem("pins", JSON.stringify(pending));
    else localStorage.removeItem("pins");
  }

  since(a) {
    return this.changed[a.address]?.at ?? 0;
  }

  rank(a) {
    return RANK[a.status] ?? 0;
  }

  sortMenu(t) {
    const on = sortOf().id;
    return v_flex()
      .w_full()
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Sort agents"))
      .children(SORTS.map((s) => h_flex()
        .id(`sort-${s.id}`)
        .h(31)
        .px(8)
        .gap(9)
        .rounded(7)
        .items_center()
        .text_color(t.foreground)
        .hover((el) => el.bg(t.hover))
        .on_click(() => {
          setShared("agents.sort", s.id);
          closeOverlay(props().overlay);
        })
        .child(svg(`mods/workspace-chrome/${s.icon}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().child(s.label))
        .when(s.id === on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground)))));
  }

  peek(addr) {
    run("terminal.peek", { terminal: addr });
  }

  // Live sub-agents of `addr`, depth first, each with the tree lines in front of it.
  tree(all, addr, lead = []) {
    const kids = all.filter((k) => k.parent === addr && k.state === "live");
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(all, k.address, [...lead, last ? "" : "│"]),
      ];
    });
  }

  // `tree` plus what the agent's own program reports running (records on its terminal).
  kids(all, addr) {
    const own = all.find((k) => k.address === addr);
    const recs = Object.entries(own?.records ?? {})
      .filter(([, v]) => v && v.state && v.state !== "idle")
      .map(([id, v]) => ({ t: { address: `${addr}#${id}`, name: v.title || id, status: v.state, program: null, rec: addr }, lines: ["\u251c"] }));
    const tree = this.tree(all, addr);
    // the last row of the whole list closes the tree
    const list = [...recs, ...tree];
    if (list.length) list[list.length - 1] = { ...list[list.length - 1], lines: list[list.length - 1].lines.map((l, i, a) => (i === 0 && l === "\u251c" ? "\u2514" : l)) };
    return list;
  }

  subRow(t, s, shown, compact) {
    const k = s.t;
    const st = kidStatus(k, this.listed);
    const pic = icon(k.program, 12, t.foreground);
    const on = k.address === shown;
    return h_flex()
      .id(`sub-${k.address}`)
      .pl(SUB_PAD)
      .pr(8)
      .rounded(6)
      .h(SUB_H)
      .flex_none()
      .gap(5)
      .items_center()
      .text_size(11.5)
      .when(on, (el) => el.bg(t.raised))
      .hover((s) => s.bg(t.hover))
      .on_click(() => (k.rec ? run("pane.focus", { terminal: k.rec }) : this.listed.has(k.address) ? run("pane.focus", { terminal: k.address }) : this.peek(k.address)))
      // As in the spaces mod: a cell per level (11 wide: an 8px elbow and 3px), then the row's 5px gap.
      .child(h_flex().flex_none().children(s.lines.map(l => div().self_start().mt(SUB_H / 2 + 1 - 13).w(SUB_LEVEL - 3).h(13).mr(3).flex_none()
        .when(Boolean(l), el => el.border_l(1.5).border_color(t.input))
        .when(l === "└" || l === "├", el => el.border_b(1.5).rounded_bl(5)))))
      .when(Boolean(pic), el => el.child(pic))
      .child(div().flex_1().truncate().text_color(on ? t.foreground : t.muted).child(k.name || k.template || k.program?.name || k.address))
      .child(this.status(t, { status: st }, compact));
  }

  // compact: a ! for blocked where a header already says "Needs you".
  status(t, a, compact = false) {
    const color = t[a.status] ?? t.dim;
    if (a.status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (a.status === "blocked" && compact) return div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
    if (a.status === "blocked") return div().flex_none().px(6).h(16).rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
    // Idle: a ring; done: a dot.
    if (a.status === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
    return div().size(7).mx(3).flex_none().rounded(4).bg(a.status === "done" ? color : t.dim + "00");
  }

  render(cx) {
    const t = theme();
    if (props()?.sortMenu) return this.sortMenu(t);
    const collapsed = narrow();
    const sort = sortOf();
    let list = agents();
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    const all = terminals();
    this.migratePins(all);
    if (focused()?.terminal) this.lastFocus = focused();
    const shown = focused()?.agent;
    const now = Date.now();
    this.track(list, now);
    // A kept sub-agent (one with a pane) is in agents() too: where a tree shows
    // it, it gets no row of its own, unless it's pinned.
    const nested = new Set(collapsed ? [] : list.flatMap((a) => this.tree(all, a.address).map((s) => s.t.address)));
    list = list.filter((a) => a.pinned || !nested.has(a.address));
    const tabCounts = new Map();
    for (const a of list) tabCounts.set(a.tab, (tabCounts.get(a.tab) ?? 0) + 1);
    const byPriority = sort.id === "priority";
    // A helper's done is its own row's news: it doesn't pull a working parent out of Working.
    const kidRank = (k) => { const s = kidStatus(k, this.listed); return RANK[s === "done" ? "idle" : s] ?? 0; };
    const urgency = new Map(list.map((a) => [a.address, Math.max(this.rank(a), ...this.kids(all, a.address).map((s) => kidRank(s.t)))]));
    const rankOf = (a) => urgency.get(a.address);
    if (byPriority) list = [...list].sort((x, y) => rankOf(y) - rankOf(x) || this.since(y) - this.since(x) || y.seq - x.seq);
    const pinned = list.filter((a) => a.pinned);
    const rest = list.filter((a) => !a.pinned);
    list = [...pinned, ...rest];
    setAgentOrder(list.map((a) => a.address));

    const withKids = (a, i) => {
      const subs = collapsed ? [] : this.kids(all, a.address);
      const r = row(a, i, subs);
      if (this.folded.has(a.address)) return [r];
      return [r, ...subs.map((s) => this.subRow(t, s, shown, byPriority))];
    };

    // The fold chevron; folded, the count too, colored by the most urgent one.
    const fold = (a, subs) => {
      const sts = subs.map((s) => kidStatus(s.t, this.listed));
      const top = sts.reduce((m, s) => ((RANK[s] ?? 0) > (RANK[m] ?? 0) ? s : m), null);
      const open = !this.folded.has(a.address);
      return div()
        .id(`fold-${a.address}`)
        .h(16)
        .px(3)
        .gap(3)
        .flex()
        .items_center()
        .rounded(4)
        .text_size(11)
        .text_color(open ? t.dim : (t[top] ?? t.dim))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          open ? this.folded.add(a.address) : this.folded.delete(a.address);
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none())
        .when(!open, (el) => el.child(String(subs.length)));
    };

    // A row reads "space \u00b7 detail": the detail is a tab someone named or the
    // agent's own title, never an automatic tab number unless two rows would
    // otherwise read the same.
    // Read the pane snapshot once: every host read copies the whole list into JS.
    const leads = leadPanes(panes());
    const tabs = new Map(spaces().flatMap(s => s.tabs).map(tab => [tab.id, tab]));
    const labels = new Map(list.map(a => {
      const tab = tabs.get(a.tab);
      const many = tabCounts.get(a.tab) > 1;
      return [a.address, tab ? tail(title(many ? { ...tab, named: false } : tab, many ? a : leads.get(a.tab))) : (a.title || a.program?.name || "")];
    }));
    const label = (a) => labels.get(a.address);
    const detail = new Map(list.map(a => [a.address, /^\d+$/.test(label(a)) ? null : label(a)]));
    const seen = {};
    for (const a of list) { const k = `${a.space_name}\u0000${detail.get(a.address) ?? ""}`; seen[k] = (seen[k] ?? 0) + 1; }
    for (const a of list) {
      if (detail.get(a.address) == null && seen[`${a.space_name}\u0000`] > 1) detail.set(a.address, label(a));
    }

    const row = (a, i, subs = []) => {
      const pic = icon(a.program, 16, t.foreground);
      const hue = agentColorOfTab(t, a.tab); // the colour of this agent everywhere (tab bar, pane header)
      const more = detail.get(a.address);
      // An agent on another machine (`vps/t7`) says which.
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      if (collapsed) {
        return h_flex()
          .id(`ag-${a.address}`)
          .h(26)
          .mx(6)
          .px(2)
          .rounded(6)
          .flex_none()
          .items_center()
          .gap(4)
          .when(a.focused, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click(() => run("pane.focus", { pane: a.pane }))
          .child(div().flex_1().min_w(0).whitespace_nowrap().text_right().text_color(hue ?? (a.focused ? t.foreground : t.muted)).child(String(i + 1)))
          .child(h_flex().w(14).flex_none().items_center().justify_center().child(this.status(t, a, true)));
      }
      const when = this.since(a);
      const idle = a.status === "idle" && !a.focused;
      const isPinned = a.pinned;
      const pin = div()
        .id(`pin-${a.address}`)
        .flex_none()
        .p(2)
        .rounded(4)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(isPinned ? "Unpin" : "Pin to the top")
        .on_click((_e, cx) => {
          cx.stop_propagation();
          run("terminal.pin", { terminal: a.address, pinned: !isPinned });
          // The row moves away from under the pointer, and no hover-out comes.
          this.hovered = null;
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/${isPinned ? "pin-off" : "pin"}.svg`).size(13));
      // Under a space header the space goes without saying; an automatic tab number says nothing.
      // Without a space header above (priority, pinned) the row names its space.
      const full = byPriority || isPinned;
      const name = full ? a.space_name || label(a) : more ?? (/^\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a));
      return h_flex()
        .id(`ag-${a.address}`)
        .px(8)
        .h(ROW_H)
        .flex_none()
        .rounded(ROW_RADIUS)
        .items_center()
        .gap(LIST_GAP)
        .when(a.focused, (el) => el.bg(t.selected))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_hover((on, cx) => {
          if (on) this.hovered = a.address;
          else if (this.hovered === a.address) this.hovered = null;
          cx.notify();
        })
        .on_click(() => run("pane.focus", { pane: a.pane }))
        // the agent's mark (its colour, as in its tab and its chat's header), icon and title, closer together than the
        // rest of the row
        .child(h_flex().flex_1().min_w(0).gap(4).items_center()
        .when(Boolean(hue), el => el.child(div().flex_none().w(3).h(14).rounded(2).bg(hue)))
        .when(Boolean(pic), el => el.child(div().id(`agent-fold-${a.address}`)
          .when(subs.length > 0, el => el.on_click((_e, cx) => {
            cx.stop_propagation();
            this.folded.has(a.address) ? this.folded.delete(a.address) : this.folded.add(a.address);
            cx.notify();
          })).child(pic)))
        .child(h_flex().flex_1().min_w(0).gap(5).items_center()
          .child(div().min_w(0).max_w(full && more ? 120 : 200).truncate().text_color(idle ? t.muted : t.foreground).child(name))
          .when(full && Boolean(more), el => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`\u00b7 ${more}`)))))
        .when(Boolean(machine), el => el.child(div().text_size(10).text_color(t.dim).child(machine)))
        .when(subs.length > 0, el => el.child(fold(a, subs)))
        .when(this.hovered === a.address, el => el.child(pin))
        .when(this.hovered !== a.address && Boolean(when), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration(now - when))))
        .child(this.status(t, a, byPriority && !isPinned));
    };

    // Groups in list order: spaces (grouped) or priority sections. Agents of a
    // space are next to each other in agents(), so neighbours make a group.
    const groups = pinned.length ? [{ id: "pinned", label: "Pinned", status: null, members: pinned }] : [];
    for (const a of rest) {
      const r = rankOf(a) || RANK.idle;
      const id = byPriority ? `sec-${r}` : `sp-${a.space}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(a);
      else groups.push({ id, label: byPriority ? SECTION[r] : a.space_name || "", status: byPriority ? SECTION_STATUS[r] : null, members: [a] });
    }

    // A group's header; it folds the group. Folded, it says how many and the most urgent state.
    const header = (g) => {
      const open = !this.folded.has(g.id);
      const top = g.members.reduce((m, a) => ((RANK[a.status] ?? 0) > (RANK[m] ?? 0) ? a.status : m), null);
      // A slim separator instead of a text row, for both views: the name in a small font (the state, in its colour,
      // or the space), the count (always by priority, only when folded by space) and a hairline. Click folds the group.
      return h_flex()
        .id(g.id)
        .px(8)
        .h(16)
        .flex_none()
        .gap(5)
        .items_center()
        .text_size(10)
        .cursor_pointer()
        .tooltip(`${g.label || "Space"} · ${g.members.length}${open ? "" : " (folded)"}`)
        .on_click((_e, cx) => {
          open ? this.folded.add(g.id) : this.folded.delete(g.id);
          cx.notify();
        })
        .child(div().min_w(0).max_w(160).truncate().font_medium()
          .text_color(byPriority ? t[g.status] ?? t.dim : g.id === "pinned" ? t.dim : t.muted).child(g.label))
        .when(byPriority || !open, (el) => el.child(div().flex_none().text_color(t.dim).child(String(g.members.length))))
        .child(div().flex_1().h(1).bg(t.border))
        .when(!open && !byPriority && top && top !== "idle", (el) => el.child(this.status(t, { status: top }, true)))
        .when(!open, (el) => el.child(svg("mods/workspace-chrome/chevron-right.svg").size(10).flex_none().text_color(t.dim)));
    };
    const rows = collapsed
      ? list.flatMap(withKids)
      : groups.flatMap((g) => [header(g), ...(this.folded.has(g.id) ? [] : g.members.flatMap(withKids))]);

    const open = collapsed || isOpen();
    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(13)
      // Header in the look of the nvim, jobs and pipelines panels: name toggles, the sort button keeps its click, chevron on the right.
      .when(!collapsed, (el) =>
        el.child(
          h_flex()
            .id("ag-head")
            .h(HEAD)
            .mx(10)
            .px(4)
            .gap(6)
            .items_center()
            .rounded(6)
            .flex_none()
            .hover((x) => x.bg(t.hover))
            .child(
              h_flex()
                .id("ag-toggle")
                .flex_1()
                .min_w(0)
                .h_full()
                .gap(6)
                .items_center()
                .cursor_pointer()
                .tooltip(open ? "Collapse" : "Expand")
                .on_click((_e, cx) => { setOpen(!open); cx.notify(); })
                .child(div().flex_none().text_size(11.5).text_color(t.muted).child("Agents")),
            )
            .child(
              div()
                .id("ag-sort")
                .flex_none()
                .w(22)
                .h(20)
                .rounded(5)
                .flex()
                .items_center()
                .justify_center()
                .cursor_pointer()
                .text_size(11)
                .text_color(t.dim)
                // raised: the header around it already takes the hover colour
                .hover((s) => s.bg(t.raised).text_color(t.foreground))
                .on_click(() => openOverlay({ mod: "agents-tree", kind: "popup", width: 200, height: 140, props: { sortMenu: true } }))
                .tooltip(`Sort agents: ${sort.label}`)
                .child(svg(`mods/workspace-chrome/${sort.icon}.svg`).size(14)),
            )
            .child(
              div()
                .id("ag-chevron")
                .h_full()
                .flex_none()
                .flex()
                .items_center()
                .cursor_pointer()
                .on_click((_e, cx) => { setOpen(!open); cx.notify(); })
                .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(8).flex_none().text_color(t.dim)),
            ),
        ),
      )
      .when(list.length === 0 && !collapsed && open, (el) =>
        el.child(div().px(12).text_size(12).text_color(t.dim).child("No agent status yet. Agents show up here when they report their status. Older versions and agents inside tmux may not.")),
      )
      .when(open, (el) => el.child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 8).overflow_y_scrollbar().mode("always").children(rows)))
      .when(collapsed, (el) =>
        el.child(
          h_flex()
            .h(28)
            .items_center()
            .justify_center()
            .child(
              div()
                .id("collapse")
                .text_size(13)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(toggleSidebar)
                .child("»"),
            ),
        ),
      );
  }
}
