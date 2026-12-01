// jobs-popup: every job with all its details, opened by `ctrl-g o` (`mod.open:jobs-popup`). The list is the one of
// the sidebar's jobs mod (lib/jobs.js): what publishes a job, and the tag of who ran it, are described there.
// A card shows the end of the job's output: the last line when compact, the last lines when open, with the exit status
// (lib/jobs.js says where it is read from).
// Two views (H): the jobs, and the history of commands that finished (lib/jobs.js says which sources).
// A card is one compact block; Space or a click on its chevron opens it to show the whole command and every detail.
// On a running job of this computer: SIGTERM asks it to end, SIGKILL ends it. bin/herdr-app-jobs finds the process
// behind the job (the terminal's foreground process, or for Claude's own command a child of Claude) and signals it and
// everything it started. Jobs of a connected machine can't be signalled from here.
// On a finished one: Restart types the command into its own terminal again (a history entry runs in a new tab, as
// `herdr-run --job` does), and Shift-D dismisses it and closes the tab it ran in (only what you ran in a terminal: not
// Claude's commands; a tab that has other panes only loses that pane).
// Keys are in keys.json ("mod:jobs-popup"); Esc closes.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, TextView } from "gpui-base";
import { hc, run, props, closeOverlay, nextCommand, notify, focused, panes, spaces, settings } from "herdr";
import { popupTheme, tone, alpha, focusBg, focusBorder, TILE_RADIUS, ROW_RADIUS } from "./shared-theme.js";
import { listJobs, jobClock, jobKey, canRestart, history, refreshHistory, readOutput, outputTail, appJobs, terminalIdle, processArgs, SRC, JOB_KEYS } from "./shared-jobs.js";
import { Keymap } from "./shared-keys.js";
import { appRun, toastError } from "./shared-run.js";
import { nowSec as now, dur } from "./shared-util.js";

const NAME = "jobs-popup";
const ACTIONS = {
  down: { keys: ["j", "down"], desc: "next", group: "MOVE" },
  up: { keys: ["k", "up"], desc: "previous", group: "MOVE" },
  view: { keys: ["h"], desc: "jobs / history", group: "MOVE" },
  filter: { keys: ["f"], desc: "history: show only what one source ran, then the next, then all", group: "MOVE" },
  expand: { keys: ["space"], desc: "show the whole command and all details", group: "MOVE" },
  term: { keys: ["x"], desc: "SIGTERM: ask the job to end", group: "STOP" },
  kill: { keys: ["shift-x"], desc: "SIGKILL: end the job at once", group: "STOP" },
  restart: { keys: ["r"], desc: "run the command again", group: "ACT" },
  copy: { keys: ["y"], desc: "copy the command to the clipboard", group: "ACT" },
  "copy-output": { keys: ["shift-y"], desc: "copy the shown end of the output to the clipboard", group: "ACT" },
  go: { keys: ["enter"], desc: "go to its terminal", group: "ACT" },
  dismiss: { keys: ["d"], desc: "dismiss a finished job", group: "ACT" },
  discard: { keys: ["shift-d"], desc: "dismiss it and close the tab it ran in", group: "ACT" },
  close: { keys: ["q"], desc: "close", group: "ACT" },
};
// The popup's height in px: the same as "height" in mod.json. An overlay is not sized by its content, so the list
// needs a definite height to get any space.
const POPUP_H = 820;
// Seconds between looks for the process behind a running job: soon while there is none yet, rarely once there is one
// (the signal checks again that it is still the job's process, so an old answer cannot hit another one).
const TARGET_EVERY = 3, TARGET_KNOWN_EVERY = 15;
const HISTORY_READ_EVERY = 3; // seconds between reads of the history file (a file in RAM)
const COMMAND_MAX_H = 240, OUTPUT_MAX_H = 260; // px: a longer command or output scrolls inside its block

const remote = (j) => j.address.includes("/");
const clockTime = (s) => new Date(s * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
// Text as a Markdown code block, so that it is shown as it is: the fence is longer than any run of backticks in it.
const fenced = (text) => {
  const f = "`".repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map((r) => r.length + 1)));
  return `${f}\n${text}\n${f}`;
};
const BLOCK_PAD = 26, BLOCK_SIDES = 96; // px: what the padding of a block adds to its height, and what the card and block take of the list's width
// A history entry as a card has the shape of a job, without a terminal.
const asCard = (e) => ({ ...e, address: null, hist: true });

export default class JobsPopup extends View {
  init(_p, cx) {
    this.keys = new Keymap(NAME, ACTIONS);
    cx.spawn(async (cx) => { await this.keys.load(); cx.notify(); });
    // taken before this popup has the keyboard: the terminal a history entry is started from
    this.was = focused() ?? {};
    this.view = "jobs"; // jobs | history
    this.filter = null; // history only: a source (a key of SRC) or null for all
    this.sel = 0; // the chosen card's position, which follows this.selKey: the list re-sorts when a job changes state
    this.selKey = null;
    this.open = new Set(); // cards shown in full (by key)
    this.scroll = ScrollHandle.new(); // follows the selection
    this.sigs = new Set(); // addresses with a signal on its way: its buttons wait
    this.blockScroll = {}; // block id -> its scroll handle (read for the size of what it scrolls); a few small objects, kept
    this.listW = 900; // the list's width in px, measured by render(): blocks guess their height from it
    this.copied = null; // the Copy button that was just pressed (shows "Copied" for a moment)
    this.histAt = 0; // when the history file was last read
    this.out = {}; // job key -> { lines, at, busy }: the end of its output, read now and then
    this.procs = {}; // job key -> { pid, args } of the process behind a running job (what the buttons would signal), or null
    this.looked = {}; // job key -> when it was looked for
    this.sig = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.timer.after(400, () => this.handle.focus());
    cx.spawn(async (cx) => {
      for (;;) {
        const name = await nextCommand();
        try { this.act(name, cx); } catch (err) { toastError("Jobs popup", err); } // one failing action must not end the keys
      }
    });
    // Cheap: only redraws when something shown changed (a state, a timer step, a process).
    cx.timer.every(1000, (cx) => this.tick(cx));
    refreshHistory().then(() => { this.sig = null; cx.notify(); }); // the file the sidebar mod writes
    this.tick(cx);
  }

  jobs() { return listJobs(); }
  // what the current view lists
  items() { return this.view === "history" ? history().filter((e) => !this.filter || e.src === this.filter).map(asCard) : this.jobs(); }
  key(e) { return e.hist ? e.key : jobKey(e); }

  // The chosen card is the one with selKey, wherever it is now; if it is gone, the one at the old position (kept in
  // range). Every action acts on this, so it never lands on another job than the highlighted one.
  select(items) {
    let i = this.selKey === null ? -1 : items.findIndex((e) => this.key(e) === this.selKey);
    this.selLost = this.selKey !== null && i < 0; // the highlighted card is gone: the neighbour is not what was meant
    if (i < 0) i = Math.max(0, Math.min(this.sel, items.length - 1));
    this.sel = i;
    this.selKey = items[i] ? this.key(items[i]) : null;
    return items[i];
  }
  // pick the card at position i
  choose(items, i) {
    this.sel = Math.max(0, Math.min(i, items.length - 1));
    this.selKey = items[this.sel] ? this.key(items[this.sel]) : null;
  }

  tick(cx) {
    const list = this.jobs();
    const items = this.items();
    this.select(items);
    for (const j of list) {
      if (j.state !== "working" || remote(j) || now() - (this.looked[jobKey(j)] ?? 0) < (this.procs[jobKey(j)] ? TARGET_KNOWN_EVERY : TARGET_EVERY)) continue;
      this.looked[jobKey(j)] = now();
      appJobs(["target", j.address, ...processArgs(j)]).then((r) => {
        const [pid, , ...args] = r.code ? [] : r.stdout.trim().split("\t");
        const next = pid ? { pid, args: args.join("\t") } : null;
        if (!(jobKey(j) in this.procs) || JSON.stringify(next) !== JSON.stringify(this.procs[jobKey(j)])) { this.procs[jobKey(j)] = next; this.sig = null; }
      }).catch(() => {});
    }
    if (now() - this.histAt > HISTORY_READ_EVERY) { this.histAt = now(); refreshHistory().then(() => { this.sig = null; }); }
    for (const j of list) this.fetchOutput(j);
    // gone jobs
    const live = new Set(list.map(jobKey));
    for (const m of [this.out, this.procs, this.looked]) for (const k of Object.keys(m)) if (!live.has(k)) delete m[k];
    const sig = `${this.view}:${this.filter}#${this.sel}#${[...this.open].join(",")}#` + items.map((e) => `${this.key(e)}:${e.state}:${e.hist ? "" : jobClock(e)}:${this.procs[this.key(e)]?.pid ?? ""}:${this.sigs.has(e.address)}:${this.out[this.key(e)]?.at ?? ""}`).join("|");
    if (sig !== this.sig) { this.sig = sig; cx.notify(); }
  }

  // Read the end of a job's output from its terminal: often while it runs (a chosen or open card sooner), once when it
  // is over (again while its card is open). A job with a tail label has it already.
  fetchOutput(j) {
    if (SRC[j.src]?.agent) return; // its output is in its label, not on its terminal
    const k = jobKey(j);
    const rec = (this.out[k] ??= { lines: null, at: 0, busy: false, state: null });
    const wanted = k === this.selKey || this.open.has(k);
    const every = j.state === "working" ? (wanted ? 2 : 6) : wanted ? 5 : Infinity;
    // once more when the job has ended since the last read: the end of its output, and no prompt of the shell
    if (rec.busy || (rec.at && rec.state === j.state && now() - rec.at < every)) return;
    rec.busy = true;
    rec.state = j.state;
    readOutput(j).then((lines) => { rec.lines = lines; }).catch(() => {}).finally(() => { rec.busy = false; rec.at = now(); this.sig = null; });
  }

  // The lines of a card's output, or null when there is none to show (yet, or it can't be read).
  outputOf(e) {
    if (e.hist) return e.out ?? null; // what the entry kept when the job finished
    return SRC[e.src]?.agent ? outputTail(e.tail, "", false) : this.out[jobKey(e)]?.lines ?? null;
  }

  act(name, cx) {
    const items = this.items();
    const e = this.select(items);
    // Stopping, dismissing, closing or typing again: not on the neighbour of a card that went away a moment ago (the
    // popup has not redrawn yet): the keypress meant the card that was highlighted.
    if (this.selLost && ["term", "kill", "dismiss", "discard", "restart"].includes(name)) { this.sig = null; cx.notify(); return; }
    if (name === "down" || name === "up") {
      this.choose(items, this.sel + (name === "down" ? 1 : -1));
      if (items.length) this.scroll.scroll_to_item(this.sel);
    }
    else if (name === "close") return closeOverlay(props().overlay);
    else if (name === "view") { this.view = this.view === "jobs" ? "history" : "jobs"; this.top(); }
    else if (name === "filter" && this.view === "history") { this.nextFilter(); this.top(); }
    else if (name === "expand" && e) this.toggle(e);
    else if (name === "go" && e && !e.hist) this.go(e);
    else if (name === "restart" && e) this.restart(e);
    else if (name === "copy" && e) { this.copy(`${this.key(e)}:cmd`, e.cmd, cx); notify({ title: "Command copied", level: "info", timeout: 1200 }); }
    else if (name === "copy-output" && e) {
      const l = this.outputOf(e);
      if (l?.length) { this.copy(`${this.key(e)}:out`, l.join("\n"), cx); notify({ title: "Output tail copied", level: "info", timeout: 1200 }); }
    }
    else if (name === "term" && e && !e.hist) this.signal(e, "TERM", cx);
    else if (name === "kill" && e && !e.hist) this.signal(e, "KILL", cx);
    else if (name === "dismiss" && e && !e.hist) this.dismiss(e);
    else if (name === "discard" && e && !e.hist) this.discard(e);
    this.sig = null;
    cx.notify();
  }

  // the first card chosen, and the list scrolled to it
  top() {
    this.sel = 0;
    this.selKey = null;
    if (this.items().length) this.scroll.scroll_to_item(0);
  }

  // all -> each source in the order of SRC -> all
  nextFilter() {
    const order = [null, ...Object.keys(SRC)];
    this.filter = order[(order.indexOf(this.filter) + 1) % order.length];
  }

  toggle(e) {
    const k = this.key(e);
    if (!this.open.delete(k)) {
      this.open.add(k);
      // the scroll handles of the card's two blocks: created here, in an event, never in render()
      for (const id of [`jobc-${k}`, `jobo-${k}`]) this.blockScroll[id] ??= ScrollHandle.new();
      // bring the whole opened card into view: the request runs after the next layout, so it sees the card's new height
      // (by key, not this.sel: the chevron opens a card without choosing it)
      const i = this.items().findIndex((x) => this.key(x) === k);
      if (i >= 0) this.scroll.scroll_to_item(i);
    }
    this.sig = null;
  }

  go(j) {
    closeOverlay(props().overlay);
    if (j.space) run("space.select", { id: j.space });
    if (j.tab) run("tab.select", { id: j.tab });
    run("pane.focus", { terminal: j.address });
  }

  // A finished job; or a "running" one whose process is gone (its labels were left behind: a killed wrapper, a
  // Claude that ended). `procs[key] === null` is "looked, and there is none".
  staleRunning(j) { return j.state === "working" && !remote(j) && this.procs[jobKey(j)] === null; }
  dismiss(j) {
    if (j.state === "working" && !this.staleRunning(j)) return;
    // only if the terminal still shows this run: a newer job there has the same address
    if (!listJobs({ all: true }).some((x) => jobKey(x) === jobKey(j))) return;
    hc(["label", j.address, ...JOB_KEYS.map((k) => `${k}=`)]).catch(() => {});
  }

  // Is the job's terminal back at its shell prompt? (bin/herdr-app-jobs idle): typing a command into it, or closing it,
  // is only right then, not when nvim or an agent has taken it over since the job ended.
  idle(j) { return terminalIdle(j.address).then((v) => v === true); }

  // Dismiss it and close the tab it ran in: only a finished job of a terminal you opened (SRC ownsTab), that is back
  // at its prompt. A tab with other panes keeps them: only this pane closes. The last tab of a space is never closed.
  discard(j) {
    if (j.state === "working" || !SRC[j.src]?.ownsTab) return;
    const p = panes().find((x) => x.terminal === j.address);
    if (!p) return this.dismiss(j);
    const space = spaces().find((sp) => sp.tabs.some((tb) => tb.id === p.tab));
    const tab = space?.tabs.find((tb) => tb.id === p.tab);
    const onlyPane = (tab?.panes ?? 2) <= 1;
    if (onlyPane && (space?.tabs.length ?? 1) <= 1) {
      this.dismiss(j);
      return void notify({ title: "Tab not closed", body: "It is the last tab of its space; the job was dismissed.", level: "info", timeout: 3000 });
    }
    this.idle(j).then((ok) => {
      if (!ok) return notify({ title: "Tab not closed", body: "The terminal is not at its shell prompt any more.", level: "warning", timeout: 4000 });
      if (!onlyPane) run("pane.close", { pane: p.pane });
      else run("tab.close", { id: p.tab });
    });
  }

  // Type the command into the job's own terminal again (when it is at its prompt); a history entry has no terminal of
  // its own, so it starts in a new tab (the way herdr-run --job does) in the folder it ran in.
  restart(e) {
    if (e.hist) {
      // A --job tab opens in the focused space, on its machine; the folder is the machine the entry ran on (its key is
      // "<address>:<start>", an address on a connected machine "<machine>/t3"), so both must be the same.
      const machineOf = (addr) => (addr?.includes("/") ? addr.slice(0, addr.indexOf("/")) : "");
      const machine = machineOf(e.key.slice(0, e.key.lastIndexOf(":")));
      if (machine !== machineOf(this.was.terminal)) {
        return void notify({ title: "Not run again", body: `It ran on ${machine || "this computer"}: focus a terminal there first.`, level: "warning", timeout: 4000 });
      }
      closeOverlay(props().overlay);
      return void appRun(["--from", this.was.terminal ?? "", ...(e.cwd ? ["--cwd", e.cwd] : []), "--job", "--", e.cmd], { failTitle: "Could not run the command again" });
    }
    if (!canRestart(e)) return;
    this.idle(e).then((ok) => {
      if (!ok) return notify({ title: "Not run again", body: "The terminal is not at its shell prompt any more.", level: "warning", timeout: 4000 });
      hc(["send", e.address, e.cmd]).then((r) => { if (r.code) toastError("Could not run the command again", r.stderr); }).catch((err) => toastError("Could not run the command again", err));
      this.go(e);
    });
  }

  signal(j, sig, cx) {
    if (j.state !== "working" || remote(j) || this.sigs.has(j.address)) return;
    this.sigs.add(j.address);
    const pid = this.procs[jobKey(j)]?.pid;
    appJobs(["signal", sig, j.address, ...processArgs(j), ...(pid ? ["--pid", String(pid)] : [])])
      .then((r) => { if (r.code) notify({ title: `SIG${sig} not sent`, body: (r.stderr || "no process found").replace(/^herdr-app-jobs: /, "").trim().slice(0, 200), level: "warning", timeout: 4000 }); })
      .catch((e) => notify({ title: `SIG${sig} not sent`, body: String(e).slice(0, 200), level: "error", timeout: 4000 }))
      .finally(() => { this.sigs.delete(j.address); this.sig = null; this.looked[jobKey(j)] = 0; cx.notify(); });
  }

  // A small action button; `hue` (a tone name of lib/theme.js) tints it, none keeps it neutral.
  button(t, id, text, tip, onClick, { hue = null, disabled = false } = {}) {
    const c = hue ? tone(t, hue) : t.muted;
    const el = div().id(id).px(8).h(20).flex().items_center().rounded(ROW_RADIUS).flex_none().text_size(11)
      .text_color(c).bg(hue ? alpha(c, 0.12) : t.raised);
    if (disabled) return el.opacity(0.4).child(text).tooltip(tip);
    return el.cursor_pointer().hover((x) => x.bg(hue ? alpha(c, 0.24) : t.hover)).tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { onClick(cx); cx.stop_propagation(); })
      .child(text);
  }

  // The state as the sidebar shows it: a spinner while it runs, then a check or a cross.
  statusIcon(t, j) {
    if (j.state === "working") return svg("mods/workspace-chrome/spinner.svg").size(14).flex_none().text_color(t.working ?? tone(t, "amber")).spin(900);
    if (j.state === "failed") return svg("mods/workspace-chrome/x.svg").size(14).flex_none().text_color(t.blocked ?? tone(t, "red"));
    return svg("mods/workspace-chrome/circle-check.svg").size(14).flex_none().text_color(t.done ?? tone(t, "green"));
  }

  // The chevron that opens a card: right when it is compact, down when it shows everything.
  chevron(t, e, open) {
    return div().id(`jobx-${this.key(e)}`).flex_none().size(18).flex().items_center().justify_center().rounded(5).cursor_pointer()
      .hover((x) => x.bg(t.hover)).tooltip(open ? "Show less" : "Show the whole command and every detail")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { this.toggle(e); cx.notify(); cx.stop_propagation(); })
      .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(12).text_color(t.dim));
  }

  copy(id, text, cx) {
    cx.write_to_clipboard(text);
    this.copied = id;
    this.sig = null;
    cx.timer.after(1500, (cx) => { if (this.copied === id) { this.copied = null; this.sig = null; cx.notify(); } });
  }

  // A label with a Copy button, for a block of text.
  blockHead(t, label, id, text) {
    return h_flex().gap(8).items_center().h(22)
      .child(div().text_size(10.5).text_color(t.dim).child(label)).child(div().flex_1())
      .child(this.button(t, `copy-${id}`, this.copied === id ? "Copied" : "Copy", "Copy it to the clipboard", (cx) => this.copy(id, text, cx)));
  }

  // The text in a block you can select with the pointer, and that scrolls when it is long. Two elements: the inner one is a
  // plain scroll area (with a handle, so that its real size is known: the content against what shows); the outer one
  // only guards the wheel: when the inner one has something to scroll, the event stops there and the list around it
  // does not move, so that only one thing scrolls at a time. A block with nothing to scroll lets the wheel through.
  // The height is the text's lines (as many as wrap in the list's measured width), up to maxH. A click in the block
  // is for selecting: it does not reach the card.
  block(t, id, text, maxH, size) {
    const per = Math.max(16, Math.floor((this.listW - BLOCK_SIDES) / (size * 0.62))); // characters that fit a line
    const rows = text.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / per)), 0);
    const h = Math.min(maxH, Math.round(rows * size * 1.5) + BLOCK_PAD);
    const handle = this.blockScroll[id]; // made when the card was opened (toggle): a handle cannot be created while rendering
    return div().id(`${id}-guard`).h(h).flex_none()
      .on_scroll_wheel((_e, cx) => { if (handle && handle.content_size().height > handle.viewport_size().height + 1) cx.stop_propagation(); })
      .child(div().id(id).size_full().rounded(6).bg(t.popover).overflow_y_scrollbar().when(Boolean(handle), (d) => d.track_scroll(handle))
        .on_click((_e, cx) => cx.stop_propagation())
        .child(TextView.markdown(`${id}-text`, fenced(text)).raw_html(false).selectable(true).text_size(size)));
  }

  // label + value of the open card
  field(t, label, value, mono = false) {
    return h_flex().gap(8).items_start()
      .child(div().w(64).flex_none().text_size(11).text_color(t.dim).child(label))
      .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.muted).when(mono, (d) => d.font_family("monospace")).child(value));
  }

  // One card of the current view. Compact: state, name, tag, timer and buttons on the first line, the command on the
  // second, the rest of what is known on a dim third line. Open: the whole command and one line per detail.
  card(t, e, i) {
    const on = i === this.sel;
    const open = this.open.has(this.key(e));
    const working = e.state === "working";
    const proc = this.procs[this.key(e)];
    const noSig = working ? (remote(e) ? "a job of a connected machine can't be signalled from here" : proc ? "" : "no process found for the job") : "";
    const src = SRC[e.src];
    const hue = tone(t, src?.hue);
    const lines = this.outputOf(e);
    const when = e.hist ? `${e.state} · ${dur(now() - (e.end ?? e.start))} ago` : jobClock(e);
    const info = [
      src ? src.name : e.src, e.hist ? "" : e.where || e.address, e.hist ? "" : e.address, e.cwd,
      `started ${clockTime(e.start)}`, e.end ? `ended ${clockTime(e.end)}` : "", working && proc ? `pid ${proc.pid}` : "",
    ].filter(Boolean);
    const stop = (id, text, label, sig, hueName) => this.button(t, `${id}-${this.key(e)}`, text, noSig || label, (cx) => this.signal(e, sig, cx),
      { hue: hueName, disabled: Boolean(noSig) || this.sigs.has(e.address) });
    const rerun = e.hist || canRestart(e);
    const closable = !e.hist && !working && SRC[e.src]?.ownsTab;
    const row = h_flex().gap(8).items_center().h(22)
      .child(this.chevron(t, e, open))
      .child(this.statusIcon(t, e))
      .child(div().text_size(13).font_semibold().text_color(t.foreground).child(e.name))
      .when(e.src, (el) => el.child(div().flex_none().px(6).py(1).rounded(4).text_size(10).text_color(hue ?? t.dim).bg(hue ? alpha(hue, 0.14) : t.raised).child(src?.tag ?? e.src)))
      .child(div().flex_1())
      .child(div().flex_none().text_size(11.5).text_color(e.state === "failed" ? (t.blocked ?? tone(t, "red")) : t.dim).child(when))
      .when(e.exit !== null && e.exit !== undefined, (el) => el.child(div().flex_none().px(6).py(1).rounded(4).text_size(10)
        .text_color(e.exit === 0 ? tone(t, "green") : (t.blocked ?? tone(t, "red"))).bg(alpha(e.exit === 0 ? tone(t, "green") : (t.blocked ?? tone(t, "red")), 0.14)).tooltip("Exit status").child(`exit ${e.exit}`)))
      .when(!e.hist, (el) => el.child(this.button(t, `go-${this.key(e)}`, "Go", "Go to its terminal", () => this.go(e))))
      .when(rerun, (el) => el.child(this.button(t, `re-${this.key(e)}`, e.hist ? "Run again" : "Restart",
        e.hist ? "Run it again in a new tab, in the folder it ran in" : "Type the command into its terminal again", () => this.restart(e))))
      .when(!e.hist && (!working || this.staleRunning(e)), (el) => el.child(this.button(t, `dm-${this.key(e)}`, "Dismiss",
        working ? "Its process is gone: remove the entry that was left behind" : "Remove it from the list", (cx) => { this.dismiss(e); cx.notify(); })))
      .when(closable, (el) => el.child(this.button(t, `dc-${this.key(e)}`, "Close tab", "Dismiss it and close the tab it ran in", () => this.discard(e), { hue: "red" })))
      .when(!e.hist && working, (el) => el.child(stop("term", "SIGTERM", "Ask the job to end (and what it started)", "TERM", "amber"))
        .child(stop("kill", "SIGKILL", "End the job at once, without letting it clean up", "KILL", "red")));
    const card = v_flex().id(`jobp-${this.key(e)}`).flex_none().px(12).py(8).gap(3).rounded(TILE_RADIUS).border_1()
      .border_color(focusBorder(t, on, t.border)).bg(on ? focusBg(t) : t.background)
      // a click chooses the card and shows or hides its details (the buttons and text blocks inside keep their clicks)
      .on_click((_e, cx) => { this.choose(this.items(), i); this.toggle(e); cx.notify(); })
      .child(row);
    if (!open) {
      return card
        .child(div().truncate().text_size(12).text_color(t.muted).font_family("monospace").child(e.line))
        // the last line of the output when there is one, else what is known about the job
        .child(lines?.length
          ? div().truncate().text_size(11).text_color(t.dim).font_family("monospace").child(lines[lines.length - 1])
          : div().truncate().text_size(10.5).text_color(t.dim).child(info.join(" · ")));
    }
    const rows = [
      ["from", src ? `${src.name} (${e.src})` : e.src || "unknown"],
      ...(e.hist ? [] : [["where", e.where || e.address], ["terminal", e.address]]),
      ...(e.cwd ? [["folder", e.cwd, true]] : []),
      ["started", clockTime(e.start)],
      ...(e.end ? [["ended", clockTime(e.end)]] : []),
      ...(working && proc ? [["process", `${proc.pid}  ${proc.args}`, true]] : []),
    ];
    return card
      .child(v_flex().gap(3).mt(2)
        .child(this.blockHead(t, "command", `${this.key(e)}:cmd`, e.cmd))
        .child(this.block(t, `jobc-${this.key(e)}`, e.cmd, COMMAND_MAX_H, 12)))
      .child(v_flex().gap(3).mt(4)
        .child(lines?.length
          ? this.blockHead(t, e.hist ? "output (the last lines, kept when it finished)" : "output (the last lines)", `${this.key(e)}:out`, lines.join("\n"))
          : div().text_size(10.5).text_color(t.dim).child(lines === null && !e.hist ? "output: reading…" : e.hist ? "output: none kept" : "output: none captured"))
        .when(lines?.length > 0, (d) => d.child(this.block(t, `jobo-${this.key(e)}`, lines.join("\n"), OUTPUT_MAX_H, 11.5))))
      .child(v_flex().gap(3).mt(3).children(rows.map(([l, v, mono]) => this.field(t, l, v, mono))));
  }

  // A key cap and what it does, clickable like the television popup's.
  chip(t, id, key, label, hint, onClick) {
    return h_flex().id(`jobk-${id}`).flex_none().gap(6).pl(3).pr(8).py(3).rounded(ROW_RADIUS).items_center().cursor_pointer()
      .hover((s) => s.bg(t.hover)).tooltip(hint).on_click((_e, cx) => { this.handle.focus(); onClick(cx); })
      .child(div().min_w(20).px(5).py(1).rounded(4).bg(t.raised).text_size(11).text_color(t.accent).child(key))
      .child(div().text_size(11.5).text_color(t.muted).child(label));
  }

  render() {
    const t = popupTheme();
    const jobs = this.jobs();
    const items = this.items();
    this.select(items);
    const hist = this.view === "history";
    const running = jobs.filter((j) => j.state === "working").length;
    const nHist = hist ? items.length : history().length;
    const k = (a) => (this.keys.keys(a)[0] ?? "").replace("shift-", "⇧").replace("enter", "⏎").replace("space", "␣");
    const chips = [
      ["down", "↑↓", "move", "Next / previous (j k)"],
      ["view", k("view"), hist ? "jobs" : "history", "Switch between the jobs and the history"],
      ...(hist ? [["filter", k("filter"), `from: ${this.filter ? SRC[this.filter].tag : "all"}`, ACTIONS.filter.desc]] : []),
      ["expand", k("expand"), "details", ACTIONS.expand.desc],
      ...(hist ? [] : [["term", k("term"), "SIGTERM", ACTIONS.term.desc], ["kill", k("kill"), "SIGKILL", ACTIONS.kill.desc], ["go", k("go"), "go to", ACTIONS.go.desc]]),
      ["restart", k("restart"), hist ? "run again" : "restart", ACTIONS.restart.desc],
      ["copy", k("copy"), "copy", ACTIONS.copy.desc],
      ["copy-output", k("copy-output"), "copy tail", ACTIONS["copy-output"].desc],
      ...(hist ? [] : [["dismiss", k("dismiss"), "dismiss", ACTIONS.dismiss.desc], ["discard", k("discard"), "close tab", ACTIONS.discard.desc]]),
    ].filter(([a, key]) => key && (a === "down" || this.keys.keys(a).length));
    const tab = (id, text, n, on) => div().id(`jobp-view-${id}`).px(10).py(3).rounded(5).text_size(11.5).cursor_pointer()
      .when(on, (d) => d.bg(t.selected).text_color(t.foreground).font_semibold()).when(!on, (d) => d.text_color(t.dim).hover((x) => x.text_color(t.foreground)))
      .on_click((_e, cx) => { if (!on) this.act("view", cx); this.handle.focus(); })
      .child(`${text}${n ? ` ${n}` : ""}`);
    return v_flex().id(NAME).track_focus(this.handle).w_full().h(POPUP_H).bg(t.popover).text_size(13).px(18).pt(18).pb(8).gap(10)
      .child(h_flex().flex_none().gap(10).items_center()
        .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Jobs"))
        .child(h_flex().gap(2).p(2).rounded(7).bg(t.raised)
          .child(tab("jobs", "Running & finished", jobs.length, !hist)).child(tab("history", "History", nHist, hist)))
        .child(h_flex().gap(6).items_center().flex_1().text_size(11.5).text_color(t.dim)
          .when(running > 0, (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working ?? tone(t, "amber")).spin(900)).child(div().child(`${running} running`))))
        .child(div().id("jobp-esc").flex_none().px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer()
          .hover((x) => x.bg(t.hover).text_color(t.foreground)).on_click(() => closeOverlay(props().overlay)).child("Esc")))
      .child(items.length
        ? v_flex().id("jobp-list").flex_1().min_h(0).gap(6).overflow_y_scrollbar().track_scroll(this.scroll)
          .on_size_change((size, cx) => { const w = Math.round(size.width / settings().zoom); if (Math.abs(w - this.listW) > 8) { this.listW = w; cx.notify(); } }).children(items.map((x, i) => this.card(t, x, i)))
        : v_flex().flex_1().items_center().justify_center().gap(8)
          .child(svg("mods/workspace-chrome/terminal.svg").size(28).text_color(t.dim))
          .child(div().text_size(12.5).text_color(t.dim).child(hist ? (this.filter ? `No history of commands from ${SRC[this.filter].tag}: f shows another source` : "No history yet: commands show up here when they finish") : "No jobs: commands that run longer than 5 seconds show up here")))
      .child(h_flex().flex_none().gap(4).flex_wrap().children(chips.map(([a, key, label, hint]) => this.chip(t, a, key, label, hint, (cx) => this.act(a, cx)))));
  }
}
