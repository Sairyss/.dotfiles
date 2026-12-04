// Tab history: a back/forward list of the tabs you visited, like neovim's jumplist (ctrl-o / ctrl-i).
//   tab-history.back / .forward   (keys.json: alt-o / alt-i) go to the previous / next tab of the history
//   tab-history.toggle   the most recent other tab: press again to come back (keys.json: prefix v)
//   tab-history.close   close the focused tab and go to the latest tab of the history in its space (prefix shift-x)
//   tab-history.enter-<kind>   "get into a group": from a tab that is not of that kind (agent, terminal: the kinds of
//     lib/tab-kind.js) go to the latest tab of that kind in the history, in the shown space; from one that is, run
//     the group's own cycling (ENTER below), so the key starts where you were and goes on in the group's order
// When the focused tab is closed, focus goes back to the last tab you were in in the same space instead of the app's
// choice (the neighbour); when its space closes with it, to the previous tab of any space. Works across spaces, and
// for every way a tab can go away (key, click, program exit).
// Needs a copy running: the layout has a block for it (id "tab-history", draws nothing).
// Optional panel: a second block with props { view: "panel", block: "<its id>" } lists the history in the sidebar
// (collapsible, click a row to go there). The history is one object at module level (Core) that both copies use, so
// nothing goes through shared state, which the app saves to disk; only the panel's fold state does. Saving the mod's
// files makes a new module and the history starts empty; a layout switch may keep it (it is not in a copy).
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, panes, focused, run, nextCommand, checking, props, shared, setShared } from "herdr";
import { panelHeader } from "./shared-ui.js";
import { appRun } from "./shared-run.js";
import { agentColorOfTab, tabContext, classifyTab, kindSig, tabIcon } from "./shared-tab-kind.js";
import { panelTheme as theme, PANEL_HEAD as HEAD, IDLE_HEAD, LIST_ROW, LIST_GAP, ROW_RADIUS } from "./shared-theme.js";

// What `enter-<kind>` does when the focused tab is already of that kind (or the history has none), called with the
// focus (the focused terminal is `f.terminal`). A new kind is one more entry. Terminals are cycled by
// herdr-app-run --shell, which is not a herdr command (the prefix mod starts programs the same way).
const ENTER = {
  agent: () => run("tab-groups.agent-next"),
  terminal: (f) => appRun(["--from", f?.terminal ?? "", "--shell"], { failTitle: "terminal cycling failed" }),
};

const MAX = 20; // entries kept; the oldest go first
// A tab counts as visited once focus has stayed on it this long (ms). Commands that go somewhere in several steps
// (herdr-app-run's space.select, tab.select, pane.focus) pass through tabs on the way that were never meant.
const SETTLE = 1000;
// The focused tab closed, and focus moved this recently (ms): the move was the app's, not yours (see observe()).
const FALL_MS = 250;
// the panel: ROW px per entry, at most SHOWN entries, IDLE_H tall when the history is empty
const ROW = LIST_ROW + 1, PAD = 6, SHOWN = 5, IDLE_H = IDLE_HEAD;

// The state of the history. Module level on purpose: every copy of the mod (the tracker, the panel) shares it, so
// there is no shared-state traffic between them (the app writes shared state to disk). A reload of the mod makes a
// new one, empty. The panel copy reads it and asks it to go somewhere; only the tracker's render follows the focus
// (observe()).
class Core {
  constructor() {
    this.hist = []; // tab ids, oldest first
    this.cur = -1; // index of the tab being shown
    this.version = 0; // grows when hist or cur change, so a copy can tell it has to redraw
    this.sig = "";
    this.expectUntil = 0;
    this.expect = null; // the tab a jump of ours is going to; seeing it is not a new visit
    this.spaceOf = new Map(); // tab id -> space id, kept for closed tabs too (their space is needed after they go)
    this.last = null; // { tab, terminal }: the focus as observe() last saw it (nothing is focused while a popup closes)
    this.goingTo = null; // { id, until }: the tab toggle() just selected; focus may not have moved there yet
    this.pending = null; // a tab focus moved to that is not in the history yet
    this.timed = false; // a commit() timer runs for the pending tab
    this.pendingAt = 0;
    this.leftTab = null; // the tab focus last moved away from, and when (see observe())
    this.leftAt = 0;
    this.seen = { tracker: [], panel: [] }; // key commands run, to pair duplicates (see command())
  }

  // The live tabs, id -> space id.
  liveTabs() {
    const m = new Map();
    for (const s of spaces()) for (const t of s.tabs ?? []) m.set(t.id, s.id);
    return m;
  }

  // Follows the focused tab. It runs on every render, which the app triggers whenever spaces or focus change, so
  // there is no polling. It only changes state when the focused tab differs from the history's current entry.
  observe(cx) {
    const live = this.liveTabs();
    for (const [id, space] of live) this.spaceOf.set(id, space);
    const now = focused()?.tab ?? null;
    if (!now || !live.has(now)) return;
    const before = this.last?.tab ?? null;
    this.last = { tab: now, terminal: focused()?.terminal ?? null };
    // the tab focus just left: the one before this render, or one left FALL_MS ago (the app may report the focus move a
    // render before the tab is gone)
    const left = before !== now ? before : Date.now() - this.leftAt < FALL_MS ? this.leftTab : null;
    if (before && before !== now) {
      this.leftTab = before;
      this.leftAt = Date.now();
    }
    // a render between our jump and the focus actually moving still shows the old tab: wait (briefly) for it
    if (this.expect && now !== this.expect && Date.now() < this.expectUntil) return;
    const here = this.hist[this.cur];
    const expected = this.expect;
    this.expect = null;
    if (now === here) {
      this.pending = null;
      return this.prune(live);
    }

    // The tab we were on is gone and focus fell to some neighbour: go back to the last tab of the same space
    // instead, and don't record the neighbour as a visit. Not when we jumped there ourselves, nor when focus had
    // already left it (you clicked another tab, then it closed by itself). The app may report the focus move a render
    // before the tab is gone: a move that recent (FALL_MS) still counts as the fall. When the whole space
    // went with it (its last tab), the previous tab of any space.
    // A tab you were on for less than SETTLE is only pending, not in the history: when it closes, go back to the
    // history's current entry, the tab you were on before it, if it is in the same space (or that space went too).
    const leftSpace = left ? this.spaceOf.get(left) : undefined;
    const sameSpace = live.get(here) === leftSpace || ![...live.values()].includes(leftSpace);
    if (left && left !== here && !live.has(left) && now !== expected && here && live.has(here) && sameSpace) {
      this.pending = null;
      this.prune(live);
      return this.jump(here);
    }
    const fell = before === here || (this.pending === now && Date.now() - this.pendingAt < FALL_MS);
    if (here && !live.has(here) && now !== expected && fell) {
      const space = this.spaceOf.get(here);
      this.prune(live);
      const spaceLives = [...live.values()].includes(space);
      let back;
      for (let i = Math.min(this.cur, this.hist.length - 1); i >= 0; i--) {
        if (!spaceLives || live.get(this.hist[i]) === space) {
          back = this.hist[i];
          break;
        }
      }
      if (back && back !== now) return this.jump(back);
    }
    this.prune(live);
    if (now === this.hist[this.cur]) return;
    // a new visit, once focus stays: see commit(). Without a cx (a key press) there is no timer: step() and goto()
    // flush it themselves, and the next render (with a cx) starts the timer if none runs for it (`timed`), so a tab
    // that a key press found pending, and that you then stay on, is recorded too.
    // (also when it has been pending for long: its timer died with a copy that was reloaded or closed)
    if (this.pending !== now || Date.now() - this.pendingAt > 2 * SETTLE) {
      this.pending = now;
      this.pendingAt = Date.now();
      this.timed = false;
    }
    if (cx && !this.timed) {
      this.timed = true;
      cx.timer.after(SETTLE, () => this.commit(now));
    }
  }

  commit(id) {
    // focus moved on, or already recorded, or it left and came back and this timer is an older one (30 ms of slack)
    if (this.pending !== id || focused()?.tab !== id || Date.now() - this.pendingAt < SETTLE - 30) return;
    this.flush();
    this.touch();
  }

  // Record the pending tab as a visit: drop what was ahead of the cursor, and an older entry for the same tab.
  // This skips the SETTLE wait, so only a command that works from the tab you are on on purpose (back / forward, a
  // click on the panel) may call it. A key that moves on right away (toggle, enter) must not: skimming through
  // tabs would put every one of them in the history (see "Tab history" in mods/README.md).
  flush() {
    const id = this.pending;
    this.pending = null;
    // (from a popup nothing is focused: the last focus observe() saw counts)
    if (!id || (focused()?.tab ?? this.last?.tab) !== id || !this.liveTabs().has(id) || id === this.hist[this.cur]) return;
    this.hist.length = this.cur + 1;
    const dup = this.hist.indexOf(id);
    if (dup >= 0) this.hist.splice(dup, 1);
    this.hist.push(id);
    if (this.hist.length > MAX) this.hist.shift();
    this.cur = this.hist.length - 1;
  }

  // Forget closed tabs, keeping the cursor on the entry it pointed at (or the one before when that one is gone).
  prune(live) {
    let cur = this.cur;
    const kept = [];
    this.hist.forEach((id, i) => {
      if (live.has(id)) kept.push(id);
      else if (i <= this.cur) cur--;
    });
    this.hist = kept;
    for (const id of this.spaceOf.keys()) if (!live.has(id) && !kept.includes(id)) this.spaceOf.delete(id);
    this.cur = Math.max(Math.min(cur, kept.length - 1), kept.length ? 0 : -1);
  }

  step(dir) {
    this.observe(); // be current first: the focus may have changed since the last render
    this.flush();
    const to = this.cur + dir;
    if (to < 0 || to >= this.hist.length) return;
    this.cur = to;
    this.jump(this.hist[to]);
  }

  jump(id) {
    const space = this.liveTabs().get(id);
    if (!space) return;
    this.expect = id;
    this.expectUntil = Date.now() + 500;
    // tab.select may not change the shown space by itself, so do it first
    if (!spaces().find((s) => s.id === space)?.active) run("space.select", { id: space });
    run("tab.select", { id });
    const i = this.hist.indexOf(id);
    if (i >= 0) this.cur = i;
  }

  // The focus now. Run from a popup (the prefix key), nothing may be focused yet: the last one observe() saw is it.
  focusNow() {
    const f = focused();
    return f?.tab ? f : this.last;
  }

  // `toggle`: the most recent tab other than this one, in any space, as a normal visit: it becomes the newest entry,
  // so the next press comes back (tab 1, 3, toggle: 1, toggle: 3, ...), unlike back(), which goes on further. It goes
  // by recency, so after back() it may go to a tab ahead of the cursor.
  toggle() {
    this.observe(); // no flush(): a tab you only passed through (under SETTLE ms) must not become a visit
    // a second press right after the first: focus may still be on the old tab, but we are on our target
    const here = this.goingTo && Date.now() < this.goingTo.until ? this.goingTo.id : this.focusNow()?.tab;
    const live = this.liveTabs();
    const to = [...this.hist].reverse().find((id) => id !== here && live.has(id));
    if (!to) return;
    if (!spaces().find((s) => s.id === live.get(to))?.active) run("space.select", { id: live.get(to) });
    run("tab.select", { id: to });
    this.goingTo = { id: to, until: Date.now() + SETTLE + 200 };
  }

  // `close`: close the focused tab, going first to the latest tab of the history in its space (the app would pick the
  // neighbour). When it is the last tab of its space, the latest tab of any space. Selecting before closing is exact
  // where observe() has to guess afterwards, which matters from the prefix popup (nothing is focused there).
  close() {
    this.observe();
    const id = this.focusNow()?.tab;
    if (!id) return;
    const live = this.liveTabs();
    const space = live.get(id);
    const others = [...this.hist].reverse().filter((t) => t !== id && live.has(t));
    const to = others.find((t) => live.get(t) === space) ?? others[0];
    if (to) this.jump(to);
    run("tab.close", { id });
  }

  // `enter-<kind>`: see the top of the file. The history is walked newest first; going there is a normal visit (focus
  // stays, the history records it), not a move of the cursor.
  enter(kind) {
    const fallback = ENTER[kind];
    if (!fallback) return;
    this.observe(); // be current first: the focus may have changed since the last render
    // no flush() here (nor in toggle()): a tab you only passed through, e.g. the one a space key lands on just before
    // this key moves on, stays out of the history; only back() / forward() count the tab you are on
    const f = this.focusNow();
    const space = spaces().find((s) => s.active);
    const here = f?.tab;
    const all = panes(), ctx = tabContext();
    const kindOf = new Map((space?.tabs ?? []).map((tab) => [tab.id, classifyTab(tab, all, ctx).kind]));
    if (kindOf.get(here) !== kind) {
      const to = [...this.hist].reverse().find((id) => id !== here && kindOf.get(id) === kind);
      if (to) return void run("tab.select", { id: to });
    }
    fallback(f);
  }

  // A key command (alt-o / alt-i), `how`: "tracker" or "panel", the copy the app gave it to. The app may give a key to
  // one shown copy or to all of them; if to all, the same press arrives once each way. So a command is skipped when it
  // pairs with one of the other copy that ran in the last second (each pairs once: two quick presses still make two
  // steps); otherwise it runs and waits to be paired.
  command(c, how) {
    const now = Date.now();
    const other = how === "tracker" ? "panel" : "tracker";
    for (const k of ["tracker", "panel"]) this.seen[k] = this.seen[k].filter((x) => now - x.at < 1000);
    const i = this.seen[other].findIndex((x) => x.c === c);
    if (i >= 0) {
      this.seen[other].splice(i, 1);
      return;
    }
    this.seen[how].push({ c, at: now });
    try {
      if (c === "back") this.step(-1);
      else if (c === "forward") this.step(1);
      else if (c === "toggle") this.toggle();
      else if (c === "close") this.close();
      else if (c.startsWith("enter-")) this.enter(c.slice(6));
    } catch (e) {
      console.log("tab-history:", e); // a failed command must not end the listener
    }
  }

  touch() {
    const sig = JSON.stringify([this.hist, this.cur]);
    if (sig === this.sig) return;
    this.sig = sig;
    this.version++;
  }

  // A click on a row of the panel: go to that entry of the history, moving the cursor there (not a new visit).
  goto(id) {
    try {
      this.observe();
      this.flush(); // a tab you just arrived on counts before you leave it
      const i = this.hist.indexOf(id);
      if (i < 0) return;
      this.cur = i;
      this.jump(id);
      this.touch();
    } catch (e) {
      console.log("tab-history:", e);
    }
  }
}

const core = new Core();

export default class TabHistory extends View {
  init(p, cx) {
    this.opts = props() ?? p ?? {};
    if (this.opts.view === "panel") return this.initPanel(cx);
    if (checking()) return;
    core.observe(cx);
    cx.spawn(async (cx) => {
      try {
        for (;;) {
          core.command(await nextCommand(), "tracker");
          cx.notify();
        }
      } catch {
        // the view was torn down: stop listening
      }
    });
  }

  // ---- the panel copy ----

  initPanel(cx) {
    this.panel = true;
    this.px = null;
    this.seen = null;
    this.open = shared("tab-history.open") !== false; // list shown or only the header; remembered (the one thing saved)
    // The tracker changes the history, not this copy, and a copy redraws only when told to: look whether it changed.
    // Cheap (a number); the height is a command, so it is set here and not in render().
    cx.timer.every(400, (cx) => {
      core.touch(); // step, jump and prune change the history without it
      // the rows also shrink when a tab closes, and a row's icon changes when its tab turns out to be an agent or app
      const rows = this.panelRows(), ps = panes(), ctx = tabContext();
      const kinds = rows.map((r) => {
        const tab = spaces().flatMap((sp) => sp.tabs ?? []).find((x) => x.id === r.id);
        return tab ? kindSig(classifyTab(tab, ps, ctx)) + (agentColorOfTab(theme(), tab.id) ?? "") : "";
      }).join("|");
      const seen = `${core.version}:${rows.length}:${kinds}`;
      if (seen === this.seen) return;
      this.seen = seen;
      this.sizePanel();
      cx.notify();
    });
    if (checking()) return;
    this.sizePanel();
    // the app may hand the keys to this copy instead of the tracker (or to both: Core.command() pairs them)
    cx.spawn(async (cx) => {
      try {
        for (;;) {
          core.command(await nextCommand(), "panel");
          cx.notify();
        }
      } catch {
        // the view was torn down: stop listening
      }
    });
  }

  // The entries the panel lists: the newest SHOWN, newest first; further back when the cursor is (after alt-o presses)
  // so the current tab always shows.
  panelRows() {
    const { hist, cur } = { hist: core.hist, cur: core.cur };
    // only tabs that exist (the tracker prunes on its next render, which may be a moment away)
    const live = new Set(spaces().flatMap((sp) => (sp.tabs ?? []).map((tab) => tab.id)));
    const all = hist.map((id, i) => ({ id, i })).filter((r) => live.has(r.id)).reverse();
    const at = all.findIndex((r) => r.i === cur);
    const start = at < SHOWN ? 0 : at - SHOWN + 1;
    return all.slice(start, start + SHOWN);
  }

  panelPx() {
    const n = this.panelRows().length;
    return n ? (this.open ? PAD + HEAD + n * ROW + 8 : PAD + HEAD) : IDLE_H;
  }

  sizePanel() {
    const px = this.panelPx();
    if (!this.opts.block || px === this.px) return;
    this.px = px;
    run("layout.resize", { id: this.opts.block, px });
  }

  togglePanel(cx) {
    this.open = !this.open;
    setShared("tab-history.open", this.open);
    this.sizePanel();
    cx.notify();
  }

  renderPanel() {
    const t = theme();
    const { hist, cur } = { hist: core.hist, cur: core.cur };
    const names = new Map();
    // The title like the spaces list: the tab's name without a leading "1 · " number; a tab nobody named (its name
    // is its position) is called after the program in it.
    const all = panes(), ctx = tabContext();
    for (const sp of spaces()) {
      for (const tab of sp.tabs ?? []) {
        const it = classifyTab(tab, all, ctx);
        const title = (tab.named ? tab.name : it.lead?.program?.name || "Tab").replace(/^\d+ \u00b7 /, "");
        names.set(tab.id, { title, space: sp.name, it, hue: it.kind === "agent" ? agentColorOfTab(t, tab.id) : null });
      }
    }
    const frame = (el) => el.size_full().min_h(0).bg(t.chrome).border_t(1).border_color(t.border);
    if (!hist.length) {
      return frame(h_flex()).px(14).items_center().text_size(10.5).text_color(t.dim).child("Tab history: empty");
    }
    // newest first, like the list of a browser's history; entries after the cursor (alt-i goes there) are dimmer
    const row = ({ id, i }) => {
      const n = names.get(id);
      const here = i === cur;
      return h_flex().id(`th-${id}`).h(LIST_ROW).px(8).gap(LIST_GAP).flex_none().items_center().rounded(ROW_RADIUS)
        .cursor_pointer()
        .when(here, (el) => el.bg(t.selected))
        .hover((s) => s.bg(here ? t.selected : t.hover))
        .tooltip(`${n?.space ?? ""} · ${n?.title ?? id}\nClick: go to it`)
        .on_click((_e, cx) => { core.goto(id); cx.notify(); })
        // an agent's mark, its colour everywhere (tab bar, chat header, agents list)
        // (the other rows get a dark grey one of the same size, so the icons line up)
        .child(div().flex_none().w(3).h(14).rounded(2).bg(n?.hue ?? t.border))
        // what runs there: the agent's, the app's or the shell's icon, lit for the current entry
        .child(n?.it ? tabIcon(n.it, t, { size: 14, color: here ? t.accent : i > cur ? t.dim : t.muted }) : div().size(14).flex_none())
        // the title takes all the room there is; the space is a small tag that gives way first
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_medium()
          .text_color(here ? t.foreground : i > cur ? t.dim : t.muted).child(n?.title ?? "?"))
        .child(div().flex_none().max_w(80).truncate().px(5).rounded(4).bg(t.hover).text_size(10).text_color(t.dim)
          .child(n?.space ?? ""));
    };
    return frame(v_flex()).pt(3).text_size(13)
      .child(panelHeader(t, "tabhist-head", this.open, (_e, cx) => this.togglePanel(cx), "Tab history",
        div().text_size(11).text_color(t.dim)
          .child(hist.length > SHOWN ? `${SHOWN} of ${hist.length}` : `${hist.length}`)))
      .when(this.open, (el) =>
        el.child(v_flex().id("tabhist-list").flex_1().min_h(0).px(8).gap(1).children(this.panelRows().map(row))));
  }

  render(cx) {
    if (this.panel) return this.renderPanel();
    core.observe(cx);
    return div().id("tab-history");
  }
}
