// ctrl-g prefix (tmux/neovim-leader style): press ctrl-g, then one key from KEYS. Any other key,
// or Escape, cancels; ctrl-g again opens the fff file picker. Each entry is [command, args]; a function gets
// the pane/tab/space that was focused before the popup opened. Adapted from the "prefix-keys" mod in github.com/Dot-Fun/herdr-mods
// (Apache-2.0); the prefix key itself is bound in keys.json ("ctrl-g": "mod.open:prefix").
import { View } from "gpui-kit";
import { h_flex } from "gpui-base";
import { run, focused, props, closeOverlay, openOverlay, notify, home, exec, theme, hc, setShared, nextCommand, checking } from "herdr";

// Runs a program like `herdr-run` does in the TUI: typed into the focused terminal when its shell is idle,
// else in a new tab (in the focused terminal's folder) that closes when the program exits. That logic lives in
// bin/herdr-app-run. While this popup has the keyboard the app reports no focused terminal, so the one that was
// focused before it opened is passed with --from. Works on remote machines' terminals too.
// (HERDR_APP_RUN_DEBUG=1 in this command traces every run in herdr-run.log.)
const RUN_SH = 'exec "${HERDR_APP_RUN:-${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}/bin/herdr-app-run}" --from "$@"';
const app = (name, ...argv) => ["run", { name, argv }];

// Runs a program in a popup over the current tab (like the old TUI's). It closes when the program exits.
// "dialog": a modal dialog over a hidden terminal: appears at once and takes the keyboard (as in the
//   lazygit mods of scarrillo/herdr-mods and kevinpita/herdr-lazygit);
// "window": a floating window (fast, but needs a click to focus);
// "peek": Herdr's peek of a sub-terminal (takes the keyboard, a bit slower to appear).
const POPUP_MODE = "dialog";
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

const KEYS = {
  // panes
  "|": ["pane.split", { direction: "right" }],
  "-": ["pane.split", { direction: "down" }],
  z: ["pane.zoom"],
  // copy mode (mods/copy-mode): it waits for the terminal that was focused before this popup
  "[": ["mod.open", { name: "copy-mode" }],
  y: ["mod.open", { name: "copy-mode" }],
  // the review panel (comments made in copy mode with c)
  P: ["layout.toggle", { id: "review" }],
  // review comments to the agent: R pastes them into its prompt (you press Enter), E sends them
  R: ["review.paste"],
  // p: show the review panel if hidden and give it the keyboard (then j k e t d ... work, see README)
  p: ["review.focus"],
  E: ["review.send"],
  // V: the selected review comment (else the newest) in a popup with an editor, from anywhere
  V: ["review.view"],
  // e: show the sidebar if hidden and give the file tree (mods/file-tree) the keyboard; Esc there goes back
  e: ["file-tree.focus"],
  x: ["pane.close"],
  // tabs, spaces, app
  c: ["tab.new"],
  X: ["tab.close", (f) => ({ id: f.tab })],
  T: ["tab.rename", (f) => ({ id: f.tab })],
  N: ["space.new"],
  W: ["space.rename", (f) => ({ id: f.space })],
  b: ["layout.toggle", { id: "sidebar" }],
  g: ["mod.open", { name: "picker" }],
  S: ["app.settings"],
  "?": ["app.help"],
  // programs (were herdr-run / tv popups in the TUI config)
  f: app("yazi", "yazi"),
  n: app("nvim", "nvim", "."),
  // The regular Claude Code CLI in a new tab (a terminal also works on remote machines).
  i: app("claude", "claude", "--permission-mode", "auto"),
  m: app("btop", "btop"),
  l: popup("lazygit", "env", "LAZYGIT_POPUP=1", "lazygit"),
  // television channels, natively (mods/tv): t lists them, s starts in one channel
  t: ["tv", {}],
  s: ["tv", { channel: "herdr-zoxide" }],
  // G: send the prefix key itself (ctrl-g) to the program in the terminal. Pressing the prefix twice opens the
  // fff file picker (below), so this is the way to type ctrl-g, e.g. for nvim.
  G: ["send-prefix"],
};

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
    if (checking()) return;
    // The prefix key is bound globally to mod.open, which toggles: pressed again with this popup open it would
    // just close it, and key() never sees it. keys.json binds ctrl-g in "mod:prefix" to "prefix.fff" instead,
    // delivered here.
    cx.spawn(async () => {
      for (;;) {
        const command = await nextCommand();
        // the loop of a popup that is gone may be asked first: pass the command on to a live one
        if (this.closed) return void run(`prefix.${command}`);
        if (command === "fff") this.openFff();
      }
    });
  }

  close() {
    this.closed = true;
  }

  // the fff file picker of the current project: the tv mod on the fff-files channel
  openFff() {
    closeOverlay(props().overlay);
    setShared("tv.channel", "fff-files");
    run("mod.open", { name: "tv" });
  }

  key(e, cx) {
    cx.stop_propagation();
    // `key` is the key as printed (Shift+i is "i" with shift), `key_char` what it types ("I", "|", "?").
    const k = e.key_char?.length === 1 && !e.modifiers.control && !e.modifiers.alt && !e.modifiers.platform ? e.key_char : e.key;
    if (["shift", "control", "alt", "meta", "cmd", "platform"].includes(k)) return;
    const f = this.was;
    const overlay = props().overlay;
    // prefix twice: the fff file picker of the current project (tv mod, channel fff-files)
    if (e.modifiers.control && k === "g") return this.openFff();
    const hit = Object.hasOwn(KEYS, k) ? KEYS[k] : undefined;
    if (e.modifiers.control || e.modifiers.alt || e.modifiers.platform || !hit) {
      closeOverlay(overlay);
      return;
    }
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
            ? { kind: "window", key: `popup-${extra.name}`, width: 0.9, height: 0.9, layout: { type: "block", content: { terminal } } }
            : { kind: "dialog", modal: true, width: 0.9, height: 0.9, layout: { type: "block", content: { terminal } } });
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
    if (name === "run") {
      closeOverlay(overlay);
      exec("sh", ["-c", RUN_SH, "sh", f.terminal ?? "", "--", ...extra.argv])
        .then((r) => r.code && notify({ title: `${extra.name} failed to start`, body: r.stderr.slice(0, 200), level: "error" }))
        .catch(() => {});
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
    if (PANE_COMMANDS.has(name) && f.pane) args.pane = f.pane;
    if (KEEP_FOLDER && FOLDER_COMMANDS.has(name) && f.cwd && args.folder === undefined && !args.mod) args.folder = f.cwd;
    run(name, args);
  }

  render() {
    const t = theme();
    return h_flex().id("prefix").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .px(12).py(6).rounded(8).border_1().border_color(t.border).bg(t.popover)
      .text_size(12).text_color(t.dim).child("prefix…");
  }
}
