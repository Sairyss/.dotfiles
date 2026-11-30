// jobs: long-running commands in the sidebar, below the agents (the app's version of the TUI plugin's jobs).
// Nothing is watched here: zsh (zsh/jobs.zsh) and herdr-app-run's tabs publish a command that runs longer than a
// threshold as labels on its terminal (`hc label`), and this lists the terminals that carry them:
//   job (program) · job.cmd · job.start and job.end (epoch seconds) · job.state (working | done | failed)
//   job.until (epoch seconds when a linger closes the tab)
// A terminal whose program reports a status is an agent and never a job.
// A done or failed job stays until you look at its terminal (it is dropped as soon as that terminal is focused) or
// you right-click its row. Click a row to go to its terminal.
// Props (on the layout block): block, the block's id, so it grows and shrinks with its list.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, props, terminals, focused, hc, run, shared, setShared, window as appWindow } from "herdr";

// Timers move in steps of this many seconds, counted from the job's own start, so they read 5s, 10s, 15s...
const STEP = 5;
const ROW = 42, HEAD = 28, PAD = 6, MAX_H = 260, IDLE_H = 28;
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

const KEYS = ["job", "job.cmd", "job.start", "job.end", "job.state", "job.until"];
const RANK = { working: 0, failed: 1, done: 2 };

const now = () => Date.now() / 1000;
const dur = (s) => {
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : m ? `${m}m ${String(r).padStart(2, "0")}s` : `${r}s`;
};

// A connected machine's labels omit the machine: its terminal is "machine/t1" but its space is labelled "sp…", while
// the app's id for it is "machine/sp…".
const qualify = (address, id) => (id && address.includes("/") && !id.includes("/") ? `${address.split("/")[0]}/${id}` : id);

// First sight of a job that has no start label, so its timer advances.
const jobSeen = {};
function jobs() {
  const out = [];
  for (const t of terminals()) {
    const l = t.labels ?? {};
    if (!l.job || t.state !== "live") continue;
    if (t.reported || t.status) continue; // an agent (claude, codex, ...) is in the agents panel, not a job
    const state = RANK[l["job.state"]] !== undefined ? l["job.state"] : "working";
    out.push({ address: t.address, name: l.job, cmd: l["job.cmd"] ?? "", state, start: Number(l["job.start"]) || (jobSeen[t.address] ??= now()),
      end: Number(l["job.end"]) || null, until: Number(l["job.until"]) || null, space: qualify(t.address, l["herdr.space"]), tab: qualify(t.address, l["herdr.tab"]) });
  }
  return out.sort((a, b) => RANK[a.state] - RANK[b.state] || a.start - b.start);
}

export default class Jobs extends View {
  init(p, cx) {
    this.opts = props() ?? p ?? {};
    this.px = null;
    this.open = shared("jobs.open") !== false; // list shown or only the header; remembered
    this.sig = null; // not "": the first tick must size the block even when there is nothing to list
    this.clearing = new Set();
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
    const list = jobs();
    // looking at a finished job's terminal is what dismisses it
    // (only when the window is on screen: a job finishing in the pane you last used isn't seen yet otherwise)
    const here = appWindow()?.visible !== false ? focused()?.terminal : null;
    for (const j of list) if (j.state !== "working" && j.address === here) this.clear(j.address);
    const sig = list.map((j) => `${j.address}:${j.state}:${j.cmd}:${this.clock(j)}`).join("|");
    if (sig !== this.sig) {
      this.sig = sig;
      this.sync(list);
      cx.notify();
    }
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

  // working: the time so far; done/failed: how long it took; a linger: the time left before the tab closes
  clock(j) {
    if (j.state === "working") return `🕐${dur(Math.floor((now() - j.start) / STEP) * STEP)}`;
    if (j.until && j.until > now()) return `⏳${dur(Math.ceil((j.until - now()) / STEP) * STEP)}`;
    return `${j.state === "failed" ? "✗" : "✓"} ${dur((j.end ?? now()) - j.start)}`;
  }

  render() {
    const t = theme();
    const list = jobs();
    const frame = (el) => el.size_full().min_h(0).bg(t.chrome).border_t(1).border_color(t.border);
    if (!list.length) {
      return frame(h_flex()).px(16).items_center().text_size(11.5).text_color(t.dim).child("Jobs: nothing running");
    }
    const running = list.filter((j) => j.state === "working").length;
    const row = (j) => h_flex().id(`job-${j.address}`).px(8).py(5).gap(8).flex_none().items_center().rounded(8).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      // a running job can't be dismissed: its shell sets the labels again when it ends
      .tooltip(`${j.cmd}\nClick: go to it${j.state === "working" ? "" : " · Right-click: dismiss"}`)
      .on_click(() => this.go(j))
      .on_mouse_down("right", () => { if (j.state !== "working") this.clear(j.address); })
      .child(this.icon(j, t))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(13).font_medium().text_color(t.foreground).child(j.name))
        .child(div().truncate().text_size(11.5).text_color(t.dim).child(j.cmd)))
      .child(div().flex_none().text_size(11).text_color(j.state === "failed" ? t.blocked : t.dim).child(this.clock(j)));
    return frame(v_flex()).pt(3).text_size(13)
      .child(header(t, "jobs-head", this.open, (_e, cx) => this.toggle(cx), "Jobs", div().text_size(11).text_color(t.dim).child(running ? `${running} running` : String(list.length))))
      .when(this.open, (el) => el.child(v_flex().id("jobs-list").flex_1().min_h(0).px(8).overflow_y_scrollbar().children(list.map(row))));
  }
}
