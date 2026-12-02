// jobs: long-running commands in the sidebar, below the agents (the app's version of the TUI plugin's jobs).
// Nothing is watched here: what publishes a job, the labels and the tag table (SRC) are in lib/jobs.js.
// A done or failed job stays until you look at its terminal (it is dropped as soon as that terminal is focused), you
// right-click its row, or DISPOSE_AFTER seconds have passed. Claude's commands show while they run and for a few
// seconds after (AGENT_LINGER); then they are hidden, and their labels removed once they are in the history. This mod is also what announces a job that finished (a
// notification of the app, for the sources that say so in SRC), and what records it in the history of the popup (a file in the runtime folder, see lib/jobs.js). Click a row to go to its terminal. The popup with all the details is mods/jobs-popup.
// Props (on the layout block): block, the block's id, so it grows and shrinks with its list.
import { panelHeader } from "./shared-ui.js";
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, focused, hc, run, shared, setShared, notify, checking, window as appWindow } from "herdr";
import { panelTheme as theme } from "./shared-theme.js";
import { nowSec as now, dur } from "./shared-util.js";
import { PANEL_HEAD as HEAD, IDLE_HEAD, LIST_ROW, LIST_GAP, ROW_RADIUS } from "./shared-theme.js";
import { listJobs as jobs, jobClock, jobKey, SRC, JOB_KEYS as KEYS, JobTracker, initHistory, recordHistory, historySettled, jobGone } from "./shared-jobs.js";

// How often a "running" job is checked for being one that nothing runs for any more, and how many idle answers in a row
// clear it: a transient idle moment between two commands of a line must not.
const IDLE_CHECK_EVERY = 10, IDLE_CLEARS_AFTER = 2;
const ROW = LIST_ROW, PAD = 6, MAX_H = 260, IDLE_H = IDLE_HEAD; // ROW: one line per job
// Header row: panelHeader in lib/ui.js (the same in every sidebar mod).
const header = panelHeader;

export default class Jobs extends View {
  init(p, cx) {
    this.opts = props() ?? p ?? {};
    this.px = null;
    this.open = shared("jobs.open") !== false; // list shown or only the header; remembered
    this.sig = null; // not "": the first tick must size the block even when there is nothing to list
    this.clearing = new Set();
    this.tracker = new JobTracker();
    this.idle = {}; // job key -> { at, n, busy }: the idle checks of a running job
    // the history: read now, and written to its file when a job has finished (lib/jobs.js)
    if (!checking()) initHistory().catch(() => {});
    // Cheap: a tick only redraws when something shown changed (a state, or a timer reaching its next step).
    cx.timer.every(1000, (cx) => this.tick(cx));
    this.tick(cx);
  }

  clear(address) {
    if (this.clearing.has(address)) return;
    this.clearing.add(address);
    hc(["label", address, ...KEYS.map((k) => `${k}=`)]).catch(() => {}).finally(() => this.clearing.delete(address));
  }

  tick(cx) {
    const all = jobs({ all: true });
    for (const j of all) if (j.expired) this.clear(j.address);
    const alive = all.filter((j) => !j.expired);
    const list = alive.filter((j) => !j.hidden); // what is shown: not a finished command of an agent
    // looking at a finished job's terminal is what dismisses it
    // (only when the window is on screen: a job finishing in the pane you last used isn't seen yet otherwise).
    // An agent's own command (Claude's) is hidden AGENT_LINGER seconds after it ends and then removed once it is in
    // the history, which keeps its output and exit status: its terminal shows the agent, not what the command
    // printed, so looking at it says nothing.
    const here = appWindow()?.visible !== false ? focused()?.terminal : null;
    for (const j of alive) {
      if (j.state === "working") continue;
      if (SRC[j.src]?.agent ? j.hidden && historySettled(j) : j.address === here) this.clear(j.address);
    }
    // told once, and not about a job whose terminal you are looking at
    for (const j of this.tracker.update(alive)) if (SRC[j.src]?.notify && j.address !== here) this.announce(j);
    recordHistory(alive);
    this.dropStale(alive);
    const sig = list.map((j) => `${j.address}:${j.state}:${j.cmd}:${this.clock(j)}`).join("|");
    if (sig !== this.sig) {
      this.sig = sig;
      this.sync(list);
      cx.notify();
    }
  }

  // A "running" job that nothing runs for any more (a killed herdr-run wrapper, a Claude that ended, a label that came
  // late, a Claude command that was denied or stopped) would be listed for ever: it is checked now and then, and its
  // labels are cleared once nothing has run it twice in a row (jobGone: its shell is at the prompt, or for Claude's
  // command, Claude has no process started since the job did).
  dropStale(alive) {
    const keys = new Set();
    for (const j of alive) {
      if (j.state !== "working") continue; // a connected machine's too: `idle` works there (bin/herdr-app-jobs)
      const k = jobKey(j);
      keys.add(k);
      const rec = (this.idle[k] ??= { at: 0, n: 0, busy: false });
      if (rec.busy || now() - rec.at < IDLE_CHECK_EVERY || now() - j.start < IDLE_CHECK_EVERY) continue;
      rec.busy = true;
      rec.at = now();
      jobGone(j)
        .then((gone) => { rec.n = gone === true ? rec.n + 1 : 0; if (rec.n >= IDLE_CLEARS_AFTER) this.clear(j.address); })
        .finally(() => { rec.busy = false; });
    }
    for (const k of Object.keys(this.idle)) if (!keys.has(k)) delete this.idle[k];
  }

  // A notification of the app; clicking it goes to the terminal.
  announce(j) {
    const failed = j.state === "failed";
    notify({
      title: `${j.name} ${failed ? "failed" : "finished"}`,
      body: `${j.line.slice(0, 140)} · ${dur((j.end ?? now()) - j.start)}`,
      level: failed ? "error" : "success", timeout: failed ? 8000 : 5000,
      action: { name: "pane.focus", args: { terminal: j.address } },
    });
  }

  // Done where the state changes, not in render(), which may not call commands. Nothing to show is a slim line, not
  // 0: a copy only starts once its block is shown.
  sync(list) {
    const px = list.length ? (this.open ? Math.min(PAD + HEAD + list.length * ROW + 8, MAX_H) : PAD + HEAD) : IDLE_H;
    if (!this.opts.block || px === this.px) return;
    this.px = px;
    run("layout.resize", { id: this.opts.block, px });
  }

  toggle(cx) {
    this.open = !this.open;
    setShared("jobs.open", this.open);
    this.sync(jobs());
    cx.notify();
  }

  go(j) {
    if (j.space) run("space.select", { id: j.space });
    if (j.tab) run("tab.select", { id: j.tab });
    run("pane.focus", { terminal: j.address });
  }

  icon(j, t) {
    if (j.state === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    return div().size(7).mx(3).flex_none().rounded(4).bg(j.state === "failed" ? t.blocked : (t.done ?? t.accent));
  }

  clock(j) { return jobClock(j); }

  render() {
    const t = theme();
    const list = jobs();
    const frame = (el) => el.size_full().min_h(0).bg(t.chrome).border_t(1).border_color(t.border);
    if (!list.length) {
      return frame(h_flex()).px(14).items_center().text_size(10.5).text_color(t.dim).child("Jobs: nothing running");
    }
    const running = list.filter((j) => j.state === "working").length;
    const row = (j) => h_flex().id(`job-${j.address}`).h(ROW).px(8).gap(LIST_GAP).flex_none().items_center().rounded(ROW_RADIUS).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      // a running job can't be dismissed: its shell sets the labels again when it ends
      .tooltip(`${j.cmd}\nClick: go to it${j.state === "working" ? "" : " · Right-click: dismiss"}`)
      .on_click(() => this.go(j))
      .on_mouse_down("right", () => { if (j.state !== "working") this.clear(j.address); })
      .child(this.icon(j, t))
      // one line: name, who ran it, then the command in what is left of the width
      .child(div().flex_none().max_w(120).truncate().text_size(12.5).font_medium().text_color(t.foreground).child(j.name))
      .when(j.src, (el) => el.child(div().flex_none().px(5).h(14).flex().items_center().rounded(4).bg(t.hover).text_size(10).text_color(t.dim).child(SRC[j.src]?.tag ?? j.src)))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(j.line))
      .child(div().flex_none().text_size(11).text_color(j.state === "failed" ? t.blocked : t.dim).child(this.clock(j)));
    return frame(v_flex()).pt(3).text_size(13)
      .child(header(t, "jobs-head", this.open, (_e, cx) => this.toggle(cx), "Jobs", div().text_size(11).text_color(t.dim).child(running ? `${running} running` : String(list.length))))
      .when(this.open, (el) => el.child(v_flex().id("jobs-list").flex_1().min_h(0).px(8).overflow_y_scrollbar().children(list.map(row))));
  }
}
