// jobs-popup: every job with all its details, opened by `ctrl-g o` (`mod.open:jobs-popup`). The list is the one of
// the sidebar's jobs mod (lib/jobs.js): what publishes a job, and the tag of who ran it, are described there.
// A card shows the end of the job's output: the last line when compact, the last lines when open, with the exit status
// (lib/jobs.js says where it is read from).
// Two tabs, commands first (H and L move between them). The jobs: the running ones on top (newest first), then
// everything that finished, newest first: the
// jobs whose terminals still show them, and the history of earlier ones (lib/jobs.js says which sources), each once;
// those of the focused space (spaceOf), or of every space (A).
// The commands: what was typed in the focused space's folder, from atuin (lib/shell-history.js): today's, or all (A).
// A card is one compact block; Space or a click on its chevron opens it to show the whole command and every detail.
// On a running job of this computer: SIGTERM asks it to end, SIGKILL ends it. bin/herdr-app-jobs finds the process
// behind the job (the terminal's foreground process, or for Claude's own command a child of Claude) and signals it and
// everything it started. Jobs of a connected machine can't be signalled from here.
// On a finished one: Restart types the command into its own terminal again (a history entry or a command runs as
// `herdr-run --idle` does: in the focused terminal if it is idle, else the first idle one of the space, else a new
// tab), and Shift-D dismisses it and closes the tab it ran in (only what you ran in a terminal: not
// Claude's commands; a tab that has other panes only loses that pane).
// Keys are in keys.json, "mod:jobs-popup-keys", matched here (see init); Esc ("mod:jobs-popup") leaves the search,
// then clears it, then closes.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, TextView, InputState, Input } from "gpui-base";
import { hc, run, props, closeOverlay, nextCommand, notify, focused, panes, spaces, settings, home } from "herdr";
import { popupTheme, tone, alpha, focusBg, focusBorder, TILE_RADIUS, ROW_RADIUS } from "./shared-theme.js";
import { listJobs, jobClock, jobKey, canRestart, history, refreshHistory, readOutput, outputTail, appJobs, terminalIdle, processArgs, SRC, JOB_KEYS } from "./shared-jobs.js";
import { Keymap } from "./shared-keys.js";
import { appRun, toastError } from "./shared-run.js";
import { nowSec as now, dur, ago, spaceFolder } from "./shared-util.js";
import { shellHistory } from "./shared-shell-history.js";

const NAME = "jobs-popup";
const ACTIONS = {
  down: { keys: ["j", "down"], desc: "next", group: "MOVE" },
  up: { keys: ["k", "up"], desc: "previous", group: "MOVE" },
  search: { keys: ["/"], desc: "search the command and its folder (Enter: back to the list)", group: "MOVE" },
  back: { keys: ["escape"], desc: "leave the search, then clear it, then close", group: "MOVE" },
  left: { keys: ["h"], desc: "the tab to the left", group: "MOVE" },
  right: { keys: ["l"], desc: "the tab to the right", group: "MOVE" },
  range: { keys: ["a"], desc: "jobs: this space's / every space's; commands: today's / all", group: "MOVE" },
  filter: { keys: ["f"], desc: "jobs: show only what one source ran, then the next, then all", group: "MOVE" },
  expand: { keys: ["space"], desc: "show the whole command and all details", group: "MOVE" },
  term: { keys: ["x"], desc: "SIGTERM: ask the job to end", group: "STOP" },
  kill: { keys: ["shift-x"], desc: "SIGKILL: end the job at once", group: "STOP" },
  restart: { keys: ["r"], desc: "run the command again", group: "ACT" },
  "restart-bg": { keys: ["b"], desc: "run the command again in the background: nothing comes on screen, the popup stays", group: "ACT" },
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
const COMMANDS_READ_EVERY = 5; // seconds between asking atuin, while the commands are shown
// how many runs atuin returns (the newest) before the cut to the folder
const COMMANDS_LIMIT = { today: 1000, all: 5000 };
const VIEWS = ["commands", "jobs"]; // the tabs, left to right; the first opens
const COMMAND_MAX_H = 240, OUTPUT_MAX_H = 260; // px: a longer command or output scrolls inside its block

const remote = (j) => j.address.includes("/");
const clockTime = (s) => new Date(s * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
// the time, with the date in front when it is not today
const stamp = (s) => (new Date(s * 1000).toDateString() === new Date().toDateString() ? "" : `${new Date(s * 1000).toLocaleDateString()} `) + clockTime(s);
const midnight = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime() / 1000; };
// this computer's home as ~ (a connected machine's folder is shown as it is)
const tilde = (p, on) => (p && !on && (p === home() || p.startsWith(`${home()}/`)) ? `~${p.slice(home().length)}` : p);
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
    // Our keys are in `mod:jobs-popup-keys`, which the app doesn't bind, and are matched in on_key_down: a key the app
    // binds never reaches the search field (lib/keys.js, "A text field in a mod"). Only Esc is in `mod:jobs-popup`
    // and comes as a command, so that it is ours before the popup's own Esc closes it.
    this.keys = new Keymap(NAME, ACTIONS, { section: [`mod:${NAME}-keys`, `mod:${NAME}`] });
    cx.spawn(async (cx) => { await this.keys.load(); cx.notify(); });
    // taken before this popup has the keyboard: the terminal a history entry is started from
    this.was = focused() ?? {};
    this.view = VIEWS[0]; // one of VIEWS
    this.filter = null; // jobs only: a source (a key of SRC) or null for all
    this.allSpaces = false; // jobs only: every space's, not only the focused one's
    // the search: words that the command or its folder must all contain (any case), in both tabs. A native field: while
    // it has the keyboard (typing) it takes the letters, and the commands our keys.json section sends are ignored
    this.query = "";
    this.typing = false;
    this.searchOpen = false; // the field is shown (from `/` until it is left empty)
    this.input = InputState.new({ placeholder: "Search commands and folders" });
    this.input.on("change", (_e, cx) => { this.query = this.input.value(); this.top(); this.sig = null; cx.notify(); });
    this.input.on("submit", (_e, cx) => { this.handle.focus(); cx.notify(); });
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; if (!this.query) this.searchOpen = false; cx.notify(); });
    this.sel = 0; // the chosen card's position, which follows this.selKey: the list re-sorts when a job changes state
    this.selKey = null;
    this.open = new Set(); // cards shown in full (by key)
    this.scroll = ScrollHandle.new(); // follows the selection
    this.sigs = new Set(); // addresses with a signal on its way: its buttons wait
    this.blockScroll = {}; // block id -> its scroll handle (read for the size of what it scrolls); a few small objects, kept
    this.listW = 900; // the list's width in px, measured by render(): blocks guess their height from it
    this.copied = null; // the Copy button that was just pressed (shows "Copied" for a moment)
    this.histAt = 0; // when the history file was last read
    // the commands view: what atuin gave for the focused space's folder (dir, on its machine `on`), today's or all
    this.cmds = { items: [], error: null, at: 0, busy: false, dir: null, on: null, all: false };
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
  // what a tab lists (the shown one by default), cut by the search
  items(view = this.view) {
    const words = this.query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return this.listed(view);
    return this.listed(view).filter((e) => { const hay = `${e.cmd}\n${e.cwd ?? ""}`.toLowerCase(); return words.every((w) => hay.includes(w)); });
  }
  listed(view = this.view) {
    // the commands are those of the focused space's folder, so they belong to that space (spaceOf), whatever folder
    // it is at
    if (view === "commands") return this.cmds.items.map((e) => ({ ...asCard(e), machine: this.cmds.on ?? "", space: this.was.space }));
    // A finished job is a history entry under the same key once it is recorded: the live one wins while its terminal
    // shows it, and when it goes the entry takes its place (the selection, which follows the key, stays on it).
    const ps = panes(), sps = spaces();
    const here = (e) => this.allSpaces || this.spaceOf(e, ps, sps)?.id === this.was.space;
    const mine = (e) => (!this.filter || e.src === this.filter) && here(e);
    const all = this.jobs();
    const keys = new Set(all.map(jobKey)); // a live job hides its history entry even when the filter hides the job
    const live = all.filter(mine);
    // term: the terminal it ran in (a history entry's key is "<address>:<start>")
    const past = history().filter((e) => !keys.has(e.key)).map((e) => ({ ...asCard(e), term: e.key.slice(0, e.key.lastIndexOf(":")) })).filter(mine);
    const running = live.filter((j) => j.state === "working").sort((a, b) => b.start - a.start);
    const ended = (e) => e.end ?? e.start;
    const done = [...live.filter((j) => j.state !== "working"), ...past].sort((a, b) => ended(b) - ended(a));
    return [...running, ...done];
  }

  // The folder of the space that was focused when the popup opened, and its machine (null: this computer).
  spacePlace() {
    const s = spaces().find((x) => x.id === this.was.space) ?? spaces().find((x) => x.active);
    return s ? { dir: spaceFolder(s, panes()), on: s.machine ?? null } : { dir: null, on: null };
  }
  // Asks atuin again (not while a call is on its way); the list redraws when it answers.
  loadCommands(cx) {
    const c = this.cmds;
    if (c.busy) return;
    const { dir, on } = this.spacePlace();
    const all = c.all;
    c.busy = true;
    shellHistory({ dir, on, since: all ? null : midnight(), limit: COMMANDS_LIMIT[all ? "all" : "today"] })
      .then((r) => { if (all === c.all) Object.assign(c, { items: r.items, error: r.error, dir, on }); })
      .catch((e) => { c.error = String(e?.message ?? e); })
      .finally(() => {
        c.busy = false;
        this.sig = null;
        // the range was switched while atuin answered for the other one: ask again now, not after the usual wait
        if (all === c.all) c.at = now();
        else { c.at = 0; this.loadCommands(cx); }
        cx.notify();
      });
  }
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
        // only exit 3 is "nothing runs the job"; another failure (hc timed out) keeps what was known, looked at again
        if (r.code && r.code !== 3) return;
        const [pid, , ...args] = r.code ? [] : r.stdout.trim().split("\t");
        const next = pid ? { pid, args: args.join("\t") } : null;
        if (!(jobKey(j) in this.procs) || JSON.stringify(next) !== JSON.stringify(this.procs[jobKey(j)])) { this.procs[jobKey(j)] = next; this.sig = null; }
      }).catch(() => {});
    }
    if (this.view === "commands" && now() - this.cmds.at > COMMANDS_READ_EVERY) this.loadCommands(cx);
    if (now() - this.histAt > HISTORY_READ_EVERY) { this.histAt = now(); refreshHistory().then(() => { this.sig = null; }); }
    for (const j of list) this.fetchOutput(j);
    // gone jobs
    const live = new Set(list.map(jobKey));
    for (const m of [this.out, this.procs, this.looked]) for (const k of Object.keys(m)) if (!live.has(k)) delete m[k];
    const sig = `${this.view}:${this.query}:${this.filter}:${this.allSpaces}:${this.cmds.all}:${this.cmds.error}:${this.cmds.dir}#${this.sel}#${[...this.open].join(",")}#` + items.map((e) => `${this.key(e)}:${e.state}:${e.hist ? "" : jobClock(e)}:${this.procs[this.key(e)]?.pid ?? ""}:${this.sigs.has(e.address)}:${this.out[this.key(e)]?.at ?? ""}`).join("|");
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

  // An action: from on_key_down (our keys), or a command (Esc, the one key the app binds for us). `field`: the arrows,
  // which move in the list while the search field has the keyboard; nothing else acts then.
  act(name, cx, { field = false } = {}) {
    if (name === "back") {
      if (this.typing) this.handle.focus();
      else if (this.query || this.searchOpen) { this.input.set_value(""); this.query = ""; this.searchOpen = false; this.top(); }
      else return closeOverlay(props().overlay);
      this.sig = null;
      return cx.notify();
    }
    if (this.typing && !field) return;
    // the field is drawn from the next frame on, and only a drawn field can take the keyboard
    if (name === "search") {
      this.searchOpen = true;
      cx.notify();
      cx.timer.after(30, (cx) => { this.input.focus(); cx.notify(); });
      return;
    }
    const items = this.items();
    const e = this.select(items);
    // Stopping, dismissing, closing or typing again: not on the neighbour of a card that went away a moment ago (the
    // popup has not redrawn yet): the keypress meant the card that was highlighted.
    if (this.selLost && ["term", "kill", "dismiss", "discard", "restart", "restart-bg"].includes(name)) { this.sig = null; cx.notify(); return; }
    if (name === "down" || name === "up") {
      this.choose(items, this.sel + (name === "down" ? 1 : -1));
      if (items.length) this.scroll.scroll_to_item(this.sel);
    }
    else if (name === "close") return closeOverlay(props().overlay);
    else if (name === "left" || name === "right") {
      // round: past the last tab is the first again
      this.setView(VIEWS[(VIEWS.indexOf(this.view) + (name === "right" ? 1 : VIEWS.length - 1)) % VIEWS.length], cx);
    }
    else if (name === "range" && this.view === "jobs") { this.allSpaces = !this.allSpaces; this.top(); }
    else if (name === "range" && this.view === "commands") { this.cmds.all = !this.cmds.all; this.cmds.items = []; this.cmds.at = 0; this.loadCommands(cx); this.top(); }
    else if (name === "filter" && this.view === "jobs") { this.nextFilter(); this.top(); }
    else if (name === "expand" && e) this.toggle(e);
    else if (name === "go" && e && !e.hist) this.go(e);
    else if (name === "restart" && e) this.restart(e);
    else if (name === "restart-bg" && e) this.restart(e, { bg: true });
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

  setView(view, cx) {
    this.view = view;
    if (view === "commands") this.loadCommands(cx);
    this.top();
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

  // The machine a card ran on ("" for this computer): a command of the commands view says it, a terminal on a
  // connected machine is "<machine>/t3".
  machineOf(e) {
    const t = e.address ?? e.term;
    return e.machine ?? (t?.includes("/") ? t.slice(0, t.indexOf("/")) : "");
  }

  // The space a card belongs to (on its machine): a live job's own; else the space of the terminal it ran in while
  // that is open; else the one whose folder holds the folder it ran in (the deepest, the focused one on a tie; a space
  // at a home folder or / holds everything, so it doesn't count); else none (null). `ps`, `sps`: panes() and spaces(),
  // read once by the caller.
  spaceOf(e, ps = panes(), sps = spaces()) {
    if (e.space) return sps.find((s) => s.id === e.space) ?? null;
    const machine = this.machineOf(e);
    const mine = sps.filter((s) => (s.machine ?? "") === machine);
    const term = e.address ?? e.term; // a live job without a space label: its own terminal
    const p = term && ps.find((x) => x.terminal === term);
    let space = p ? mine.find((s) => s.tabs.some((tb) => tb.id === p.tab)) : null;
    if (!space && e.cwd) {
      let best = -1;
      for (const s of mine) {
        const f = (spaceFolder(s, ps) ?? "").replace(/\/+$/, "");
        if (!f || /^(\/home\/[^/]+|\/Users\/[^/]+|\/root)?$/.test(f) || !(e.cwd === f || e.cwd.startsWith(`${f}/`))) continue;
        if (f.length > best || (f.length === best && s.id === this.was.space)) { best = f.length; space = s; }
      }
    }
    return space ?? null;
  }

  // A terminal of the card's space for `herdr-app-run --from`: the focused one in the focused space, else the one it
  // ran in, else the space's first; null without a space.
  targetOf(e) {
    const ps = panes();
    const space = this.spaceOf(e, ps);
    if (!space) return null;
    if (space.id === this.was.space && this.was.terminal) return this.was.terminal;
    const inSpace = (p) => p.terminal && space.tabs.some((tb) => tb.id === p.tab);
    if (e.term && ps.some((p) => p.terminal === e.term && inSpace(p))) return e.term;
    return ps.find(inSpace)?.terminal ?? null;
  }

  // Type the command into the job's own terminal again (when it is at its prompt). A history entry or a command has
  // no terminal of its own: it runs in its space (targetOf) as `herdr-run --idle` does: in that space's focused
  // terminal if it is idle, else its first idle one (after a cd to the folder it ran in), else a new tab there that
  // lingers; the space goes on screen. Without such a space, as `herdr-run --work-dir` does: in a terminal that is
  // exactly in its folder, else in a new space there.
  // bg: the same, but nothing comes on screen (herdr-app-run --background) and the popup stays open.
  restart(e, { bg = false } = {}) {
    const started = () => { if (bg) notify({ title: "Started in the background", body: e.line.slice(0, 120), level: "info", timeout: 2000 }); };
    if (e.hist) {
      const machine = this.machineOf(e);
      const from = this.targetOf(e);
      const fail = { failTitle: "Could not run the command again" };
      if (!from && !e.cwd) return void notify({ title: "Not run again", body: "Neither its space nor its folder is known.", level: "warning", timeout: 4000 });
      if (!bg) closeOverlay(props().overlay);
      const opts = [...(bg ? ["--background"] : []), "--history", "--linger", "default", "--", e.cmd];
      const run = from ? appRun(["--from", from, ...(e.cwd ? ["--cwd", e.cwd] : []), "--idle", ...opts], fail)
        : appRun(["--work-dir", e.cwd, ...opts], { ...fail, env: { HERDR_MACHINE: machine } });
      return void run.then((ok) => { if (ok) started(); });
    }
    if (!canRestart(e)) return;
    this.idle(e).then((ok) => {
      if (!ok) return notify({ title: "Not run again", body: "The terminal is not at its shell prompt any more.", level: "warning", timeout: 4000 });
      hc(["send", e.address, e.cmd]).then((r) => { if (r.code) toastError("Could not run the command again", r.stderr); else started(); }).catch((err) => toastError("Could not run the command again", err));
      if (!bg) this.go(e);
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
  // A command of the commands view when compact: one line with its state, the command, the folder it ran in (~ for
  // home), how long it took, how long ago, a failed exit status and Run again. Open, it is a card like the others.
  commandRow(t, e, i) {
    const on = i === this.sel;
    const red = t.blocked ?? tone(t, "red");
    const meta = (text, tip, w) => div().flex_none().when(Boolean(w), (d) => d.max_w(w)).truncate().text_size(11).text_color(t.dim).tooltip(tip).child(text);
    return h_flex().id(`jobp-${this.key(e)}`).flex_none().h(30).px(10).gap(8).items_center().rounded(TILE_RADIUS).border_1()
      .border_color(focusBorder(t, on, t.border)).bg(on ? focusBg(t) : t.background)
      .on_click((_e, cx) => { this.choose(this.items(), i); this.toggle(e); cx.notify(); })
      .child(this.chevron(t, e, false))
      .child(this.statusIcon(t, e))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).font_family("monospace").child(e.line))
      .when(Boolean(e.cwd), (el) => el.child(meta(tilde(e.cwd, this.cmds.on), e.cwd, 260).font_family("monospace")))
      .when(Boolean(e.took), (el) => el.child(meta(`⏱ ${e.took}`, "How long it took")))
      .child(meta(ago(new Date(e.start * 1000).toISOString()), `started ${stamp(e.start)}`))
      .when(Boolean(e.exit), (el) => el.child(div().flex_none().px(6).py(1).rounded(4).text_size(10).text_color(red).bg(alpha(red, 0.14)).tooltip("Exit status").child(`exit ${e.exit}`)))
      .child(this.button(t, `re-${this.key(e)}`, "Run again", "Run it in its space: an idle terminal there, else a new tab (a new space when it has none)", () => this.restart(e)));
  }

  card(t, e, i) {
    const on = i === this.sel;
    const open = this.open.has(this.key(e));
    if (this.view === "commands" && !open) return this.commandRow(t, e, i);
    const working = e.state === "working";
    const proc = this.procs[this.key(e)];
    const noSig = working ? (remote(e) ? "a job of a connected machine can't be signalled from here" : proc ? "" : "no process found for the job") : "";
    const src = SRC[e.src];
    const hue = tone(t, src?.hue);
    const lines = this.outputOf(e);
    const when = e.hist ? `${e.state} · ${dur(now() - (e.end ?? e.start))} ago` : jobClock(e);
    const info = [
      src ? src.name : e.src, e.hist ? "" : e.where || e.address, e.hist ? "" : e.address, e.cwd,
      `started ${stamp(e.start)}`, e.took ? `took ${e.took}` : "", e.end ? `ended ${clockTime(e.end)}` : "", working && proc ? `pid ${proc.pid}` : "",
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
        e.hist ? "Run it in its space: an idle terminal there, else a new tab (a new space when it has none)" : "Type the command into its terminal again", () => this.restart(e))))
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
      ["from", src ? `${src.name} (${e.src})` : e.src || (this.view === "commands" ? "typed in a shell (atuin)" : "unknown")],
      ...(e.hist ? [] : [["where", e.where || e.address], ["terminal", e.address]]),
      ...(e.cwd ? [["folder", e.cwd, true]] : []),
      ["started", stamp(e.start)],
      ...(e.took ? [["took", e.took]] : []),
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
    return h_flex().id(`jobk-${id}`).flex_none().gap(4).pl(3).pr(6).py(3).rounded(ROW_RADIUS).items_center().cursor_pointer()
      .hover((s) => s.bg(t.hover)).tooltip(hint).on_click((_e, cx) => { this.handle.focus(); onClick(cx); })
      .child(div().min_w(20).px(5).py(1).rounded(4).bg(t.raised).text_size(11).text_color(t.accent).child(key))
      .child(div().text_size(11.5).text_color(t.muted).child(label));
  }

  emptyCommands() {
    const c = this.cmds;
    if (c.error) return `No commands: ${c.error}`;
    if (c.busy && !c.at) return "Reading atuin's history…";
    return c.all ? "No commands typed in this space's folder" : `No commands typed in this space's folder today: ${this.keys.keys("range")[0] ?? "a"} shows all of them`;
  }

  render() {
    const t = popupTheme();
    const jobs = this.jobs();
    const items = this.items();
    this.select(items);
    const cmds = this.view === "commands";
    const running = jobs.filter((j) => j.state === "working").length;
    const k = (a) => (this.keys.keys(a)[0] ?? "").replace("shift-", "⇧").replace("enter", "⏎").replace("space", "␣");
    // short labels, so that they fit one line (the tooltip says more)
    const chips = [
      ["down", "↑↓", "move", "Next / previous (j k)"],
      ["search", k("search"), "search", ACTIONS.search.desc],
      // a click goes to the next tab
      ["right", `${k("left")} ${k("right")}`.trim(), "tabs", "The tab to the left / right"],
      ["range", k("range"), cmds ? (this.cmds.all ? "today" : "all") : this.allSpaces ? "space" : "all", ACTIONS.range.desc],
      ...(!cmds ? [["filter", k("filter"), this.filter ? SRC[this.filter].tag : "source", ACTIONS.filter.desc]] : []),
      ["expand", k("expand"), "open", ACTIONS.expand.desc],
      ...(cmds ? [] : [["term", k("term"), "term", ACTIONS.term.desc], ["kill", k("kill"), "kill", ACTIONS.kill.desc], ["go", k("go"), "go", ACTIONS.go.desc]]),
      ["restart", k("restart"), "rerun", ACTIONS.restart.desc],
      ["restart-bg", k("restart-bg"), "bg", ACTIONS["restart-bg"].desc],
      ["copy", k("copy"), "copy", ACTIONS.copy.desc],
      ["copy-output", k("copy-output"), "tail", ACTIONS["copy-output"].desc],
      ...(cmds ? [] : [["dismiss", k("dismiss"), "dismiss", ACTIONS.dismiss.desc], ["discard", k("discard"), "close", ACTIONS.discard.desc]]),
    ].filter(([a, key]) => key && (a === "down" || this.keys.keys(a).length));
    const tab = (id, text, n, on) => div().id(`jobp-view-${id}`).px(10).py(3).rounded(5).text_size(11.5).cursor_pointer()
      .when(on, (d) => d.bg(t.selected).text_color(t.foreground).font_semibold()).when(!on, (d) => d.text_color(t.dim).hover((x) => x.text_color(t.foreground)))
      .on_click((_e, cx) => { if (!on) { this.setView(id, cx); this.sig = null; cx.notify(); } this.handle.focus(); })
      .child(`${text}${n ? ` ${n}` : ""}`);
    return v_flex().id(NAME).track_focus(this.handle).w_full().h(POPUP_H).bg(t.popover).text_size(13).px(18).pt(18).pb(8).gap(10)
      // Our keys (see init). While the search field has the keyboard, the letters are its own and only the arrows
      // move in the list.
      .on_key_down((e, cx) => {
        if (this.typing) {
          if (e.key !== "down" && e.key !== "up") return;
          try { this.act(e.key, cx, { field: true }); } catch (err) { toastError("Jobs popup", err); }
          return cx.stop_propagation();
        }
        const action = this.keys.match(e);
        if (!action) return;
        try { this.act(action, cx); } catch (err) { toastError("Jobs popup", err); }
        cx.stop_propagation();
      })
      .child(h_flex().flex_none().gap(10).items_center()
        .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Jobs"))
        .child(h_flex().gap(2).p(2).rounded(7).bg(t.raised)
          .child(tab("commands", "Commands", cmds ? items.length : this.items("commands").length, cmds))
          .child(tab("jobs", "Jobs", cmds ? this.items("jobs").length : items.length, !cmds)))
        .child(h_flex().gap(6).items_center().flex_1().min_w(0).text_size(11.5).text_color(t.dim)
          .child(div().truncate().child(cmds ? `${this.cmds.all ? "all" : "today"} · ${tilde(this.cmds.dir ?? this.spacePlace().dir, this.cmds.on) || "no folder"}`
            : this.allSpaces ? "every space" : `this space · ${spaces().find((x) => x.id === this.was.space)?.name ?? "?"}`))
          .when(running > 0, (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working ?? tone(t, "amber")).spin(900)).child(div().child(`${running} running`))))
        .child(div().id("jobp-esc").flex_none().px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer()
          .hover((x) => x.bg(t.hover).text_color(t.foreground)).on_click(() => closeOverlay(props().overlay)).child("Esc")))
      // the search, once `/` opened it (or while it holds text)
      .when(this.searchOpen || this.typing || Boolean(this.query), (el) => el.child(h_flex().flex_none().h(28).px(10).gap(8).items_center().rounded(6).bg(t.raised)
        .border_1().border_color(this.typing ? t.accent : t.border).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(svg("mods/workspace-chrome/search.svg").size(13).flex_none().text_color(t.dim))
        .child(Input.new(this.input).flex_1().h_full().text_size(12.5).text_color(t.foreground))
        .when(Boolean(this.query), (r) => r.child(div().id("jobp-search-clear").flex_none().text_size(13).text_color(t.dim).cursor_pointer()
          .hover((x) => x.text_color(t.foreground)).tooltip("Clear the search")
          .on_click((_e, cx) => { this.input.set_value(""); this.query = ""; this.searchOpen = false; this.top(); this.sig = null; this.handle.focus(); cx.notify(); }).child("×")))))
      .child(items.length
        ? v_flex().id("jobp-list").flex_1().min_h(0).gap(6).overflow_y_scrollbar().track_scroll(this.scroll)
          .on_size_change((size, cx) => { const w = Math.round(size.width / settings().zoom); if (Math.abs(w - this.listW) > 8) { this.listW = w; cx.notify(); } }).children(items.map((x, i) => this.card(t, x, i)))
        : v_flex().flex_1().items_center().justify_center().gap(8)
          .child(svg("mods/workspace-chrome/terminal.svg").size(28).text_color(t.dim))
          .child(div().text_size(12.5).text_color(t.dim).child(this.query && this.listed().length ? `Nothing matches “${this.query}”: Esc clears the search` : cmds ? this.emptyCommands() : this.filter ? `No jobs from ${SRC[this.filter].tag}: f shows another source`
            : this.allSpaces ? "No jobs: commands that run longer than 5 seconds show up here" : `No jobs in this space: ${this.keys.keys("range")[0] ?? "a"} shows every space's`)))
      .child(h_flex().flex_none().gap(4).overflow_hidden().children(chips.map(([a, key, label, hint]) => this.chip(t, a, key, label, hint, (cx) => this.act(a, cx)))));
  }
}
