// Tab history: a back/forward list of the tabs you visited, like neovim's jumplist (ctrl-o / ctrl-i).
//   tab-history.back / .forward   (keys.json: alt-o / alt-i) go to the previous / next tab of the history
// When the focused tab is closed, focus goes back to the tab you were in before instead of the app's choice (the
// neighbour). Works across spaces, and for every way a tab can go away (key, click, program exit).
// Needs a copy running: the layout has a block for it (id "tab-history", draws nothing).
// The list lives in this copy, so a reload of the mod (saving a file, switching layout) starts it empty.
import { View, div } from "gpui-kit";
import { spaces, focused, run, nextCommand, checking } from "herdr";

const MAX = 20; // entries kept; the oldest go first
// A tab counts as visited once focus has stayed on it this long (ms). Commands that go somewhere in several steps
// (herdr-app-run's space.select, tab.select, pane.focus) pass through tabs on the way that were never meant.
const SETTLE = 300;

export default class TabHistory extends View {
  init(_props, cx) {
    this.hist = []; // tab ids, oldest first
    this.cur = -1; // index of the tab being shown
    this.expectUntil = 0;
    this.expect = null; // the tab a jump of ours is going to; seeing it is not a new visit
    if (checking()) return;
    this.pending = null; // a tab focus moved to that is not in the history yet
    this.observe(cx);
    cx.spawn(async (cx) => {
      try {
        for (;;) {
          const c = await nextCommand();
          if (c === "back") this.step(-1);
          else if (c === "forward") this.step(1);
          cx.notify();
        }
      } catch {
        // the view was torn down: stop listening
      }
    });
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
    const now = focused()?.tab ?? null;
    if (!now || !live.has(now)) return;
    // a render between our jump and the focus actually moving still shows the old tab: wait (briefly) for it
    if (this.expect && now !== this.expect && Date.now() < this.expectUntil) return;
    const here = this.hist[this.cur];
    const expected = this.expect;
    this.expect = null;
    if (now === here) {
      this.pending = null;
      return this.prune(live);
    }

    // The tab we were on is gone and focus fell to some neighbour: go back to the one before it instead, and
    // don't record the neighbour as a visit. Not when we jumped there ourselves.
    if (here && !live.has(here) && now !== expected) {
      this.prune(live);
      const back = this.hist[Math.min(this.cur, this.hist.length - 1)];
      if (back && back !== now) return this.jump(back);
    }
    this.prune(live);
    if (now === this.hist[this.cur]) return;
    // a new visit, once focus stays: see commit(). Without a cx (a key press) step() flushes it itself.
    if (this.pending !== now) {
      this.pending = now;
      cx?.timer.after(SETTLE, () => this.commit(now));
    }
  }

  commit(id) {
    if (this.pending !== id || focused()?.tab !== id) return; // focus moved on, or already recorded
    this.flush();
  }

  // Record the pending tab as a visit: drop what was ahead of the cursor, and an older entry for the same tab.
  flush() {
    const id = this.pending;
    this.pending = null;
    if (!id || focused()?.tab !== id || !this.liveTabs().has(id) || id === this.hist[this.cur]) return;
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

  render(cx) {
    this.observe(cx);
    return div().id("tab-history");
  }
}
