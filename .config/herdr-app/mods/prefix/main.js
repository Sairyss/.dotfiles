// ctrl-g prefix (tmux/neovim-leader style): press ctrl-g, then a key of the "mod:prefix-tree" section of keys.json.
// An entry is key -> "prefix.<action>" (the actions are ACTIONS below; "prefix.tv:<channel>" opens that
// television channel), or key -> { "_name": "Find", key: entry, ... }: a layer, like a leader group in neovim,
// that waits for the next key and lists its keys under the prefix. Layers can nest. Backspace goes one layer
// up; Escape, or a key that is not in the layer, cancels; ctrl-g again opens the fff file picker. Each action
// is [command, args]; a function gets the pane/tab/space that was focused before the popup opened.
// Only ctrl-g is bound in the app's "mod:prefix" section: every other key reaches key() below, so that the same
// key can mean different things in different layers (a key bound in keys.json arrives as a command, without
// telling which layer it was pressed in). Adapted from the "prefix-keys" mod in github.com/Dot-Fun/herdr-mods
// (Apache-2.0); the prefix key itself is bound in keys.json ("ctrl-g": "mod.open:prefix").
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { run, spaces, focused, props, closeOverlay, openOverlay, notify, home, exec, theme, hc, shared, setShared, nextCommand, checking, readTextFile, appHome, settings } from "herdr";
import { appRun } from "./shared-run.js";
import { parseKey, eventKey } from "./shared-keys.js";
import { tone } from "./shared-theme.js";

// `app(name, ...argv)`: a program run like `herdr-run` does in the TUI: typed into the focused terminal when its
// shell is idle, else in a new tab (in the focused terminal's folder) that closes when the program exits. That
// logic lives in bin/herdr-app-run (appRun, lib/run.js). While this popup has the keyboard the app reports no
// focused terminal, so the one that was focused before it opened is passed with --from. Works on remote
// machines' terminals too. (HERDR_APP_RUN_DEBUG=1 traces every run in herdr-run.log.)
// `flags`: herdr-app-run options before the command, e.g. ["--reuse"] to jump to one that already runs there.
const app = (name, ...argv) => ["run", { name, argv }];
const appWith = (flags, name, ...argv) => ["run", { name, argv, flags }];

// Runs a program in a popup over the current tab (like the old TUI's). It closes when the program exits.
// "dialog": a modal dialog over a hidden terminal: appears at once and takes the keyboard (as in the
//   lazygit mods of scarrillo/herdr-mods and kevinpita/herdr-lazygit);
// "window": a floating window (fast, but needs a click to focus);
// "peek": Herdr's peek of a sub-terminal (takes the keyboard, a bit slower to appear).
const POPUP_MODE = "dialog";
// Size of those popups: the same as the tv popup (mods/tv/mod.json: width as a fraction of the window, height in px).
const POPUP_SIZE = { width: 0.75, height: 880 };
// true: new tabs, splits and popups start in the folder you were in; false: Herdr's own default
// (the space's folder when no terminal is focused), for comparing.
const KEEP_FOLDER = true;
const popup = (name, ...argv) => ["popup", { name, argv }];

// args: parent terminal ("" for none), folder, program and its arguments. $HC_BIN and $HERDR_APP_BIN override
// where hc and herdr-app are, as in bin/herdr-app-run. The app learns about a new terminal a
// moment later and peeking too early fails, so retry the peek for up to 4 s (the app needs ~0.1 s to see it).
const POPUP_SH = `
parent=$1; cwd=$2; shift 2
# A terminal on another machine is "machine/t7": hc run takes the machine as --on and only the bare id as the
# parent (a qualified parent is refused as an unknown machine); the folder is then that machine's.
on=
case $parent in */*) on=\${parent%%/*}; parent=\${parent#*/} ;; esac
if [ -n "$parent" ]; then set -- --parent "$parent" --cwd "$cwd" -- "$@"; else set -- --no-parent --cwd "$cwd" -- "$@"; fi
[ -z "$on" ] || set -- --on "$on" "$@"
out=$("\${HC_BIN:-hc}" run --bg --json --no-notify --rm "$@") || exit 1
t=$(printf %s "$out" | sed -n 's/.*"address":"\\([^"]*\\)".*/\\1/p')
[ -n "$t" ] || exit 1
for i in $(seq 200); do "\${HERDR_APP_BIN:-herdr-app}" do terminal.peek --terminal "$t" | grep -q '"ok"' && exit 0; sleep 0.02; done
exit 1
`;

// The keys that spaces can be marked on (keys.json binds prefix <key> to go there).
const SPACE_KEYS = "rtyu";
// The live space marked on a key (shared "space.marks"), or null.
const markedSpace = (key) => {
  const id = (shared("space.marks") ?? {})[key];
  return id && spaces().some((sp) => sp.id === id) ? id : null;
};

// What each action of the "mod:prefix-tree" section of keys.json (key -> "prefix.<action>") does: [command, args]; a
// function gets the pane/tab/space that was focused before the popup opened.
const ACTIONS = {
  // panes
  "split-right": ["pane.split", { direction: "right" }],
  "split-down": ["pane.split", { direction: "down" }],
  zoom: ["pane.zoom"],
  "pane-close": ["pane.close"],
  // copy mode (mods/copy-mode): it waits for the terminal that was focused before this popup
  "copy-mode": ["mod.open", { name: "copy-mode" }],
  // the focused agent's last answer as Markdown with a cursor, to comment on for review (mods/annotate)
  annotate: ["mod.open", { name: "annotate" }],
  // the review panel (comments made in copy mode)
  "review-toggle": ["layout.toggle", { id: "review" }],
  // review comments to the agent: paste puts them into its prompt (you press Enter), send sends them
  "review-paste": ["review.paste"],
  // show the review panel if hidden and give it the keyboard
  "review-focus": ["review.focus"],
  "review-send": ["review.send"],
  // the selected review comment (else the newest) in a popup with an editor, from anywhere
  "review-view": ["review.view"],
  // show the sidebar if hidden and give the file tree (mods/file-tree) the keyboard; Esc there goes back
  "file-tree-focus": ["file-tree.focus"],
  // the latest agent or job that is done or waiting for input (mods/agents-tree)
  waiting: ["agents-tree.waiting"],
  // tabs, spaces, app
  "tab-new": ["tab.new"],
  // the latest agent tab from the history when the focused tab is no agent, else the next agent tab of the space,
  // wrapping around (mods/tab-history, mods/tab-groups)
  "agent-cycle": ["tab-history.enter-agent"],
  // the same for terminals: the latest one from the history, else the next shell-like terminal (herdr-app-run --shell)
  "terminal-cycle": ["tab-history.enter-terminal"],
  // the next neovim of the app, in any tab, space or machine, wrapping around (mods/nvim)
  "nvim-next": ["nvim.next"],
  // the Nth agent tab of the space, like ctrl-N (mods/tab-groups)
  ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [`agent-${n}`, [`tab-groups.agent-${n}`]])),
  // Spaces on keys, like harpoon: "space-<key>" goes to the space marked on that key (`prefix M <key>` marks the
  // current one, see "space-mark" in do()); the marks are in shared state "space.marks" ({ key: space id }), which
  // mods/spaces-tree reads for its letters. A key with no space does nothing but say so.
  ...Object.fromEntries([...SPACE_KEYS].map((k) => [`space-${k}`, ["space.select", () => {
    const id = markedSpace(k);
    if (!id) notify({ title: `No space on ${k.toUpperCase()}`, body: "prefix M, then the key, marks the current space", level: "info", timeout: 3000 });
    return id ? { id } : null;
  }]])),
  ...Object.fromEntries([...SPACE_KEYS].map((k) => [`space-mark-${k}`, ["space-mark", k]])),
  // toggle between the last two tabs (mods/tab-history): the same key again comes back
  "tab-toggle": ["tab-history.toggle"],
  // closes the tab and goes back to the last tab of the history in the same space (mods/tab-history)
  "tab-close": ["tab-history.close"],
  "tab-rename": ["tab.rename", (f) => ({ id: f.tab })],
  "space-new": ["space.new"],
  "space-rename": ["space.rename", (f) => ({ id: f.space })],
  picker: ["mod.open", { name: "picker" }],
  // the jobs popup, on its Commands tab (mods/jobs-popup)
  jobs: ["mod.open", { name: "jobs-popup" }],
  settings: ["app.settings"],
  help: ["app.help"],
  // programs (were herdr-run / tv popups in the TUI config)
  // --reuse: one already open in this directory (of the focused space) is shown instead of starting another;
  // --tab: else a new tab, even when the focused shell is idle (a program gets a tab of its own)
  yazi: appWith(["--reuse", "--tab"], "yazi", "yazi"),
  nvim: appWith(["--reuse", "--tab"], "nvim", "nvim", "."),
  // The regular Claude Code CLI, always in a new tab (--tab), even when the focused shell is idle.
  claude: appWith(["--tab"], "claude", "claude", "--permission-mode", "auto"),
  btop: appWith(["--reuse", "--tab"], "btop", "btop"),
  lazygit: popup("lazygit", "env", "LAZYGIT_POPUP=1", "lazygit"),
  // television channels, natively (mods/tv): tv lists them; "prefix.tv:<channel>" starts in one channel
  tv: ["tv", {}],
  // send the prefix key itself (ctrl-g) to the program in the terminal. Pressing the prefix twice opens the
  // fff file picker, so this is the way to type ctrl-g, e.g. for nvim (keys.json: `prefix G`).
  "send-prefix": ["send-prefix"],
};

// "prefix.<action>" of keys.json -> an entry of ACTIONS; "prefix.tv:<channel>" is the tv mod on that channel.
function resolve(spec) {
  const name = String(spec).replace(/^prefix\./, "");
  if (name.startsWith("tv:")) return ["tv", { channel: name.slice(3) }];
  return Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : null;
}

// The groups of the root layer, shown as blocks above the other keys, in this order (a key the layer doesn't have is
// skipped): the space keys. They are here and not in keys.json: a `_groups` entry there made the app drop the whole
// file (keys.error: unknown action), so only `_name` is safe as metadata. They only change how the list looks, not
// which key does what.
const ROOT_GROUPS = [[...SPACE_KEYS]];

// The "mod:prefix-tree" section of keys.json as nodes: { name, groups, entries: [{ spec, key, action | layer }] },
// with the keys parsed once. `groups`: ROOT_GROUPS for the root, none for a layer.
function buildNode(obj, name, groups = []) {
  const entries = [];
  for (const [spec, v] of Object.entries(obj)) {
    if (spec === "_name") continue;
    if (v && typeof v === "object") entries.push({ spec, key: parseKey(spec), layer: buildNode(v, v._name ?? spec) });
    else entries.push({ spec, key: parseKey(spec), action: String(v) });
  }
  return { name, groups, entries };
}

// What a key spec shows in the list: "shift-p" -> "P", "ctrl-g" -> "C-g", the rest as written.
const label = (spec) => (/^shift-[a-z]$/.test(spec) ? spec.slice(6).toUpperCase() : spec.replace(/^ctrl-/, "C-").replace(/^alt-/, "M-"));
// What an entry shows next to its key, which-key style: a layer as its name, an action in words ("tab-new" ->
// "tab new", "tv:fff-files" -> "fff files").
const describe = (en) => (en.layer ? en.layer.name : en.action.replace(/^prefix\./, "").replace(/^tv:/, "").replace(/[-_]/g, " "));
// The text of a space key: the name of the space on it ("prefix.space-r"), or what marking it would replace
// ("prefix.space-mark-r"); null for any other entry.
const spaceLabel = (en) => {
  const m = /^prefix\.space-(mark-)?([a-z])$/.exec(en.action ?? "");
  if (!m) return null;
  const name = spaces().find((sp) => sp.id === markedSpace(m[2]))?.name;
  return m[1] ? `mark here${name ? ` (now ${name})` : ""}` : name ?? "(no space)";
};
// Alphabetical by key, a lower case key before its capital, like which-key's default order.
const byKey = (a, b) => label(a.spec).toLowerCase().localeCompare(label(b.spec).toLowerCase()) || (label(a.spec) < label(b.spec) ? 1 : label(a.spec) > label(b.spec) ? -1 : a.spec.localeCompare(b.spec));

// The list as columns, filled top to bottom: at most ROWS entries to a column.
const ROWS = 9, CELL = 230;
// a group shown above the list (see ROOT_GROUPS) is this many columns wide, its entries spread evenly
const GROUP_COLS = 3;
// the height of the invisible strip the card is in: the card of ROWS rows with its header and padding, and some room
const STRIP_H = 540;
// The first list (the root, or a layer's) shows only after this long without a key press, so a quick `prefix` +
// keys doesn't flash a big popup; after that the lists of the other layers follow at once.
const LIST_DELAY = 350;

// The tree of the last open: the next open has it at once, so a quick second key is not lost while keys.json is
// read again (that read still happens on every open, to pick up edits).
let cachedTree = null;

const PANE_COMMANDS = new Set(["pane.zoom", "pane.close", "pane.split"]);
// These start a terminal in "the focused terminal's folder" by default, but while this popup has the
// keyboard no terminal is focused, so they fell back to the home folder: pass the folder that was taken
// before the popup opened.
const FOLDER_COMMANDS = new Set(["tab.new", "space.new", "terminal.open"]);

export default class Prefix extends View {
  init(_props, cx) {
    // Taken before the popup grabs the keyboard, so commands act on what was focused.
    this.was = focused() ?? {};
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.timer.after(300, () => this.handle.focus());
    // The layer that is waiting for a key (root first) and the path to it, for Backspace.
    this.tree = cachedTree;
    this.path = [];
    // Keys that came before the tree was there (the very first open): replayed once it is.
    this.pending = [];
    // true while keys.json is read for a popup that has no tree yet; done: an action ran or the popup was
    // cancelled, so queued keys must not run after it
    this.loading = !this.tree;
    this.done = false;
    // the list waits a moment after the popup opens and after every key that opens or leaves a layer
    this.listShown = false;
    this.listSeen = false; // the list has been shown in this popup
    this.listTimer = 0;
    if (checking()) return;
    this.armList(cx);
    cx.spawn(async (cx2) => {
      try {
        const text = await readTextFile(`${appHome()}/keys.json`);
        const section = JSON.parse(text)?.["mod:prefix-tree"];
        // a section that is gone (or no object) must not leave the tree of an earlier open in force
        cachedTree = section && typeof section === "object" && !Array.isArray(section) ? buildNode(section, "prefix", ROOT_GROUPS) : null;
      } catch (e) {
        notify({ title: "prefix: keys.json can't be read", body: String(e).slice(0, 160), level: "warning", timeout: 4000 });
      }
      // a layer already entered keeps the nodes it holds; only a popup without a tree takes the fresh one
      this.tree ??= cachedTree;
      this.loading = false;
      const queued = this.pending.splice(0);
      if (!this.tree && !this.done && !this.closed) {
        // no usable tree: say so and leave, instead of swallowing keys in a popup that can't be used
        notify({ title: "prefix: no keys", body: 'keys.json has no "mod:prefix-tree" section', level: "warning", timeout: 4000 });
        return void this.finish();
      }
      // the keys' own contexts are from events that are over: replay them with this task's
      try {
        for (const [e] of queued) {
          if (this.done || this.closed) break;
          this.key(e, cx2);
        }
      } catch (err) {
        notify({ title: "prefix: a key failed", body: String(err).slice(0, 160), level: "warning", timeout: 4000 });
      }
      if (!this.closed) cx2.notify();
    });
    // The prefix key is bound globally to mod.open, which toggles: pressed again with this popup open it would
    // just close it, and key() never sees it. keys.json binds ctrl-g in "mod:prefix" to "prefix.fff" instead,
    // delivered here.
    cx.spawn(async (cx2) => {
      for (;;) {
        const command = await nextCommand();
        // the loop of a popup that is gone may be asked first: pass the command on to a live one
        if (this.closed) return void run(`prefix.${command}`);
        if (command === "fff") this.openFff();
        else if (Object.hasOwn(ACTIONS, command)) this.do(ACTIONS[command], cx2);
      }
    });
  }

  close() {
    this.closed = true;
  }

  // Hides the list and shows it again after LIST_DELAY, unless another key comes first (that re-arms it).
  // Once the list has shown in this popup, the next layer shows its list at once (as which-key does).
  armList(cx) {
    const mine = ++this.listTimer;
    if (this.listSeen) {
      this.listShown = true;
      return;
    }
    this.listShown = false;
    cx.timer.after(LIST_DELAY, (cx) => {
      if (mine !== this.listTimer || this.closed || this.done) return;
      this.listShown = true;
      this.listSeen = true;
      cx.notify();
    });
  }

  // Leaves the popup without running anything more from it (queued keys included).
  finish() {
    this.done = true;
    closeOverlay(props().overlay);
  }

  // the fff file picker of the current project: the tv mod on the fff-files channel
  openFff() {
    closeOverlay(props().overlay);
    setShared("tv.channel", "fff-files");
    run("mod.open", { name: "tv" });
  }

  // The layer that is waiting for a key.
  get node() {
    return this.path.length ? this.path[this.path.length - 1] : this.tree;
  }

  // Every key except the prefix key itself arrives here (see the top of the file). In a layer the key picks an
  // entry of that layer; an action runs, a layer opens, anything else cancels.
  key(e, cx) {
    cx.stop_propagation();
    if (["shift", "control", "alt", "meta", "cmd", "platform"].includes(e.key)) return;
    if (this.done) return;
    const node = this.node;
    if (!node) {
      // keys.json is still being read (first open only): keep the key for when it is there
      if (this.loading && !this.closed) this.pending.push([e, cx]);
      else this.finish();
      return;
    }
    if (e.key === "backspace" && this.path.length) {
      this.path.pop();
      this.armList(cx);
      cx.notify();
      return;
    }
    const ev = eventKey(e);
    // Ctrl and alt must match; shift too, except for symbols ("?", "|") that shift themselves.
    const sym = ev.key.length === 1 && ev.key.toLowerCase() === ev.key.toUpperCase();
    const hit = node.entries.find((n) => n.key.key === ev.key && n.key.ctrl === ev.ctrl && n.key.alt === ev.alt && (sym || n.key.shift === ev.shift));
    if (!hit) return void this.finish();
    if (hit.layer) {
      this.path.push(hit.layer);
      this.armList(cx);
      cx.notify();
      return;
    }
    const action = resolve(hit.action);
    if (!action) {
      this.finish();
      notify({ title: `prefix: unknown action ${hit.action}`, body: `key ${hit.spec} in keys.json`, level: "warning", timeout: 4000 });
      return;
    }
    this.do(action, cx);
  }

  // Runs one action of ACTIONS. The popup closes first (or in the command), then the command acts on what was
  // focused before the popup.
  do(hit, cx) {
    this.done = true;
    const f = this.was;
    const overlay = props().overlay;
    const [name, extra] = hit;
    if (name === "popup" && POPUP_MODE !== "peek") {
      cx.spawn(async () => {
        try {
          // A focused terminal on another machine is "machine/t7": start the program on that machine (its
          // folder is then that machine's), otherwise hc runs it locally and the popup is empty.
          const on = f.terminal?.includes("/") ? f.terminal.split("/")[0] : null;
          const r = await hc(["run", "--bg", "--json", "--no-parent", "--rm", ...(on ? ["--on", on] : []), "--cwd", f.cwd ?? home(), "--", ...extra.argv]);
          const terminal = JSON.parse(r.stdout).address;
          // Closed before the dialog opens: closing it afterwards hands the keyboard back to the pane behind.
          closeOverlay(overlay);
          openOverlay(POPUP_MODE === "window"
            ? { kind: "window", key: `popup-${extra.name}`, ...POPUP_SIZE, layout: { type: "block", content: { terminal } } }
            : { kind: "dialog", modal: true, ...POPUP_SIZE, layout: { type: "block", content: { terminal } } });
        } catch (err) {
          closeOverlay(overlay);
          notify({ title: `${extra.name} failed to start`, body: String(err), level: "error" });
        }
      });
      return;
    }
    if (name === "popup") {
      // Close the prefix popup first: closing it afterwards hands the keyboard back to the pane under it and
      // steals it from the peek. The shell script outlives the closed popup (an exec keeps running).
      closeOverlay(overlay);
      exec("sh", ["-c", POPUP_SH, "sh", f.terminal ?? "", f.cwd ?? home(), ...extra.argv])
        .then((r) => r.code && notify({ title: `${extra.name} failed to start`, body: r.stderr.slice(0, 200), level: "error" }))
        .catch(() => {});
      return;
    }
    if (name === "tv") {
      // a popup of mod.json can't be given props: the channel goes through shared state
      closeOverlay(overlay);
      setShared("tv.channel", extra.channel ?? null);
      run("mod.open", { name: "tv" });
      return;
    }
    if (name === "send-prefix") {
      closeOverlay(overlay);
      if (f.terminal) hc(["keys", f.terminal, "ctrl+g"]).catch(() => {});
      return;
    }
    if (name === "space-mark") {
      // the focused space gets the key; a space has one key, and a key one space (the older mark goes)
      closeOverlay(overlay);
      if (!f.space) return;
      const marks = Object.fromEntries(Object.entries(shared("space.marks") ?? {}).filter(([k, id]) => id !== f.space && k !== extra));
      marks[extra] = f.space;
      setShared("space.marks", marks);
      notify({ title: `Space marked on ${extra.toUpperCase()}`, body: spaces().find((sp) => sp.id === f.space)?.name ?? "", level: "info", timeout: 2500 });
      return;
    }
    if (name === "run") {
      closeOverlay(overlay);
      appRun(["--from", f.terminal ?? "", ...(extra.flags ?? []), "--", ...extra.argv], { failTitle: `${extra.name} failed to start` });
      return;
    }
    if (name === "file-tree.focus") {
      closeOverlay(overlay);
      // like review.focus: the tree takes the keyboard when it sees this, and remembers the terminal to go back to
      setShared("file-tree.focus", { at: Date.now(), terminal: f.terminal ?? null });
      run("layout.show", { id: "sidebar" });
      return;
    }
    if (name === "review.focus") {
      closeOverlay(overlay);
      // The panel takes the keyboard when it sees this (a panel that was hidden starts after the show; it
      // honours a request of the last few seconds). A timer here would die with this popup.
      setShared("review.focus", { at: Date.now(), terminal: f.terminal ?? null });
      run("layout.show", { id: "review" });
      return;
    }
    closeOverlay(overlay);
    const args = typeof extra === "function" ? extra(f) : { ...extra };
    if (!args) return; // the action found nothing to do (a function returns null)
    if (PANE_COMMANDS.has(name) && f.pane) args.pane = f.pane;
    if (KEEP_FOLDER && FOLDER_COMMANDS.has(name) && f.cwd && args.folder === undefined && !args.mod) args.folder = f.cwd;
    run(name, args);
  }

  // Which-key style: a card with the path and the keys of the current layer in columns, each as `key  ➜  what`.
  // A layer is in purple with a "+"; Backspace and Esc are hinted at the top right. The list waits a moment
  // (LIST_DELAY) the first time.
  render() {
    const t = theme();
    const root = !this.path.length;
    const mono = settings().font_family;
    const card = v_flex().id("prefix").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .flex_none().px(14).py(10).gap(8).rounded(10).border_1().border_color(t.border).bg(t.popover).text_size(12.5).text_color(t.muted);
    // The overlay (mod.json) is as wide as the window and invisible, pushed into the window's bottom right corner
    // (its `at` is far outside, which the app clamps). The card sits in the bottom right corner of that, so it
    // grows up and to the left. The strip has the height of the biggest card, so the corner is the same whatever
    // the card holds (a popup is only as high as its content).
    const corner = (el) => h_flex().w_full().h(STRIP_H).items_end().justify_end().pr(16).child(el);
    const node = this.node;
    // before the list shows: just the path, small ("prefix…", "prefix › Find…")
    if (!node || !this.listShown) {
      const here = ["prefix", ...this.path.map((n) => n.name)].join(" › ");
      return corner(card.py(6).px(12).text_size(12).text_color(t.dim).child(`${here}…`));
    }

    // Not listed: a space key with no space on it, and the agent keys, which are one entry "1-9" (they still work).
    const agentKey = (en) => /^prefix\.agent-\d$/.test(en.action ?? "");
    const unmarked = (en) => /^prefix\.space-[a-z]$/.test(en.action ?? "") && !markedSpace(en.action.slice(-1));
    const entries = node.entries.filter((en) => !agentKey(en) && !unmarked(en));
    entries.sort(byKey);
    if (node.entries.some(agentKey)) entries.unshift({ spec: "1-9", text: "agents 1-9" }); // first, before the punctuation keys
    // the groups of the layer first (each its own block, in the order of ROOT_GROUPS), then the other keys
    const grouped = node.groups.map((specs) => specs.map((sp) => entries.find((en) => en.spec === sp)).filter(Boolean))
      .filter((g) => g.length);
    const taken = new Set(grouped.flat());
    const blocks = [...grouped.map((g) => [g, Math.ceil(g.length / GROUP_COLS)]), [entries.filter((en) => !taken.has(en)), ROWS]];
    const group = tone(t, "purple") ?? t.accent;
    const cell = (en) => h_flex().w(CELL).flex_none().gap(8).items_center()
      .child(div().min_w(24).px(6).py(1).rounded(5).flex_none().flex().justify_center().bg(t.raised).text_color(t.accent).font_semibold()
        .when(!!mono, (d) => d.font_family(mono)).child(label(en.spec)))
      .child(div().flex_none().text_color(t.dim).child("➜"))
      .child(div().flex_none().whitespace_nowrap().text_color(en.layer ? group : t.foreground).when(!!en.layer, (d) => d.font_semibold())
        .child(en.layer ? `+${describe(en)}` : en.text ?? spaceLabel(en) ?? describe(en)));
    const crumbs = ["prefix", ...this.path.map((n) => n.name)];
    const title = h_flex().gap(6).items_center().text_size(12).font_semibold()
      .children(crumbs.flatMap((c, i) => [
        ...(i ? [div().text_color(t.dim).child("›")] : []),
        div().text_color(i === crumbs.length - 1 ? group : t.dim).child(c),
      ]));
    const hint = h_flex().gap(14).text_size(11).text_color(t.dim)
      .when(!root, (d) => d.child("⌫ back"))
      .child("esc close");
    return corner(card
      .child(h_flex().items_center().justify_between().child(title).child(hint))
      .children(blocks.flatMap(([list, rows], i) => {
        const cols = [];
        for (let j = 0; j < list.length; j += rows) cols.push(list.slice(j, j + rows));
        return [
          ...(i ? [div().w_full().h(1).flex_none().bg(t.border)] : []),
          h_flex().gap(14).items_start().children(cols.map((c) => v_flex().gap(4).children(c.map(cell)))),
        ];
      })));
  }
}
