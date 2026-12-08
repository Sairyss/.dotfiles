// file-tree: the folder of the focused terminal as a tree in the sidebar. A trimmed copy of
// cybertron288/herdr-mods `filetree` (MIT), itself a port of claude-code-filetree (MIT, Kurt Buhler).
// Changes: no branch summary above the tree, no Recent tab, no preview, no menu, Material
// icons kept (icons/, icons.json), sidebar colours (the `chrome` background of the other sidebar panels),
// and a file opens in neovim through herdr-app-run --edit (the same way the picker and the prefix keys do),
// not in a panel.
// Kept: git colours and status letters on rows, a filter that searches folders you haven't opened, dotfile
// toggle, keyboard navigation. Needs: git, find, stat (GNU or BSD) on the machine of the folder.
// Keys (list focused): j/k or arrows, ctrl-u/ctrl-d half a page, PgUp/PgDn, Home/End, l/h open or close a folder, Enter or double-click
// opens a file in nvim (a folder toggles), Space toggles a folder, y copies the relative path, Y the absolute
// one, d deletes the row after a y/n question, c creates a file in the row's folder (a name ending in / makes a
// folder, a/b.txt makes the folders on the way), O opens the row's folder in the desktop's file manager (xdg-open,
// local folders only), ]/[ next/previous git-changed file (opens folders, wraps round), g (or the ± button) shows
// only the files git sees as changed, staged, new or deleted and the folders above them (again: the whole tree), .
// dotfiles, / filter (Enter moves to the matches, Enter again opens one), Esc clears, ? shows this list in a popup
// (mods/keys-help).
// Claude: `a` (or the @ button) types "@path " into the agent of the shown tab and gives it the keyboard.
// With the hook (bridge.mjs, in the Claude Code plugin claude/hooks/hooks.json) the files Claude reads light up purple, writes
// orange, commits green, and the tree opens to them (follow); an @path in a prompt selects that file.
// Neovim: the tree selects the file of the nvim you are in (its terminal's nvim.file label, published by the nvim
// config, see nvim/lua/plugins/herdr/app-labels.lua), else of an nvim in the shown tab, opening its folders. It
// moves when that file (or the nvim) changes (seen as soon as the app reports the label), so the tree stays free
// to browse in between. For a folder on a connected machine it follows that machine's nvims, and Enter hands the
// file to one of them.
// Focus: `prefix e` (mods/prefix) gives the tree the keyboard; Esc (with nothing to clear) gives it back to the
// terminal that had it, like the review panel does.
// config.json (next to this file, read at start): { "highlights": true | false, "colors": { ... } }.
// highlights: the Claude highlights (default off; off, the activity file is not read at all, the hook may still
// write it, and sending a file to Claude (a) is not affected). colors: recolors names and git status, see COLORS.
// Props (on the layout block): none.
import { View, div, svg, image } from "gpui-kit";
import { Keymap } from "./shared-keys.js";
import { alpha } from "./shared-ui.js";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { spaces, panes, agents, terminals, focused, exec, nextCommand, readTextFile, watchFolder, settings, appHome, notify, run, home, shared, openOverlay, window as appWindow } from "herdr";
import { panelTheme as theme } from "./shared-theme.js";
import { appRun } from "./shared-run.js";
import { dirOf, baseName as baseOf, qualify } from "./shared-util.js";
import { PANEL_HEAD as HEAD, tone } from "./shared-theme.js";

const NAME = "file-tree";
const ICON = (name) => `mods/${NAME}/${name}.svg`;
const ROW = 22, INDENT = 13;
const PER_FOLDER = 2000, FIND_LIMIT = 200;
const PRUNE = [".git", "node_modules", "target", ".venv", "__pycache__", "dist", ".next"];
const RANK = { "?": 1, A: 2, C: 2, R: 3, T: 3, M: 3, D: 4, U: 5 };
// Reads write nothing under .git (no index refresh or lock): the folder watch would see it and every
// refresh would start the next one.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const FLASH_MS = 2700, TINT_MS = 45000, REVEAL = 12;

// Natural order, case-insensitive ("file2" before "file10"); this runtime has no Intl.
const collator = {
  compare(a, b) {
    const x = a.toLowerCase().match(/\d+|\D+/g) ?? [], y = b.toLowerCase().match(/\d+|\D+/g) ?? [];
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      if (x[i] === y[i]) continue;
      const nx = /^\d/.test(x[i]), ny = /^\d/.test(y[i]);
      if (nx && ny) return Number(x[i]) - Number(y[i]) || x[i].length - y[i].length;
      return x[i] < y[i] ? -1 : 1;
    }
    return x.length - y.length || (a < b ? -1 : a > b ? 1 : 0);
  },
};

// Keys of the list, in the "mod:file-tree-keys" section of keys.json, which the app doesn't bind: this mod matches them
// in key(), so that the filter field gets every letter (a key the app binds never reaches it, see lib/keys.js, "A text
// field in a mod"). Only Esc (back) is in "mod:file-tree" and comes as the command "file-tree.back", so that it works
// while the field has the keyboard. The defaults here only apply when the section is missing.
const ACTIONS = {
  down: { keys: ["j", "down"], desc: "next row", group: "MOVE" },
  up: { keys: ["k", "up"], desc: "previous row", group: "MOVE" },
  "half-down": { keys: ["ctrl-d"], desc: "half a page down", group: "MOVE" },
  "half-up": { keys: ["ctrl-u"], desc: "half a page up", group: "MOVE" },
  "page-down": { keys: ["pagedown"], desc: "ten rows down", group: "MOVE" },
  "page-up": { keys: ["pageup"], desc: "ten rows up", group: "MOVE" },
  "next-change": { keys: ["]"], desc: "next changed or new file", group: "MOVE" },
  "prev-change": { keys: ["["], desc: "previous changed or new file", group: "MOVE" },
  first: { keys: ["home"], desc: "first row", group: "MOVE" },
  last: { keys: ["end"], desc: "last row", group: "MOVE" },
  open: { keys: ["l", "right"], desc: "open a folder", group: "MOVE" },
  close: { keys: ["h", "left"], desc: "close a folder, or go to its parent", group: "MOVE" },
  enter: { keys: ["enter"], desc: "open a file in nvim, toggle a folder", group: "ON THE ROW" },
  toggle: { keys: ["space"], desc: "toggle a folder", group: "ON THE ROW" },
  "copy-rel": { keys: ["y"], desc: "copy the relative path", group: "ON THE ROW" },
  "copy-abs": { keys: ["shift-y"], desc: "copy the absolute path", group: "ON THE ROW" },
  delete: { keys: ["d"], desc: "delete the file or folder (asks first)", group: "ON THE ROW" },
  create: { keys: ["c"], desc: "new file in the row's folder (name/ for a folder)", group: "ON THE ROW" },
  reveal: { keys: ["shift-o"], desc: "open the row's folder in the file manager", group: "ON THE ROW" },
  send: { keys: ["a"], desc: "send @path to the agent of the shown tab", group: "ON THE ROW" },
  filter: { keys: ["/"], desc: "filter (also finds files in closed folders); Enter moves to the matches", group: "VIEW" },
  dotfiles: { keys: ["."], desc: "show or hide dotfiles", group: "VIEW" },
  changes: { keys: ["g"], desc: "only changed files, or the whole tree again", group: "VIEW" },
  back: { keys: ["escape"], desc: "clear the filter, then back to the terminal", group: "VIEW" },
  leave: { keys: ["ctrl-l", "alt-l"], desc: "back to the terminal at once (Esc first clears the filter)", group: "VIEW" },
  help: { keys: ["?"], desc: "this help", group: "VIEW" },
};

// ── paths ──────────────────────────────────────────────────────────────────────────────
const join = (root, rel) => (rel ? (root.endsWith("/") ? root + rel : `${root}/${rel}`) : root);
function ancestors(rel) {
  const out = [];
  for (let d = dirOf(rel); d; d = dirOf(d)) out.push(d);
  return out;
}
const stronger = (a, b) => (!a ? b : (RANK[b] ?? 0) > (RANK[a] ?? 0) ? b : a);
function relTo(root, abs) {
  if (!root || !abs) return null;
  const r = root.replace(/\/+$/, "");
  if (abs === r) return "";
  return abs.startsWith(r + "/") ? abs.slice(r.length + 1) : null;
}
// File and folder icons: Material Icon Theme, matched the way VS Code does. Names are compared in lower case; a
// path rule (".github/workflows") beats a name, a name beats an extension, the longest extension wins ("spec.ts"
// over "ts"). Light themes check the light table first.
// The table is icons.json (Material Icon Theme 5.40.0, MIT; the app refuses to import a linked .js module), read once
// at start; until then rows show the plain folder or file icon. The SVGs are in icons/.
let ICONS = null;
const ICON_DIR = `mods/${NAME}/icons`;
const bare = (name) => name.replace(/^__(.+)__$/, "$1").replace(/^[._-]/, "");
const opened = (id) => (id.endsWith("_light") ? `${id.slice(0, -6)}-open_light` : `${id}-open`);
const lookup = (table, key, dark) => (dark ? undefined : ICONS.light[table][key]) ?? ICONS[table][key];
function fileIcon(path, dir, open, dark) {
  if (!ICONS) return `${ICON_DIR}/${dir ? (open ? "folder-open" : "folder") : "file"}.svg`;
  const parts = path.toLowerCase().split("/"), name = parts[parts.length - 1];
  const table = dir ? "folderNames" : "fileNames", find = (key) => lookup(table, key, dark) ?? (dir ? lookup(table, bare(key), dark) : undefined);
  let id;
  for (let i = 0; !id && i < parts.length - 1; i++) id = find(parts.slice(i).join("/"));
  if (dir) {
    id ??= find(name) ?? ICONS.folder;
    return `${ICON_DIR}/${open ? opened(id) : id}.svg`;
  }
  id ??= lookup(table, name, dark);
  for (let dot = name.indexOf("."); !id && dot !== -1; dot = name.indexOf(".", dot + 1)) id = lookup("fileExtensions", name.slice(dot + 1), dark);
  return `${ICON_DIR}/${id ?? ICONS.file}.svg`;
}
// Colors of the tree, in the roles of neovim's neo-tree (tokyonight): a theme token name (`ansi4`, `muted`, ...) or
// #rrggbb (directory is tokyonight moon's blue, which neo-tree uses; the terminal theme's ansi4 is a shade off). config.json's "colors" overrides any of them. directory/file: names; hidden: dotfiles; ignored: git-ignored.
const COLORS = { directory: "#82aaff", file: "muted", hidden: "dim", ignored: "dim", modified: "ansi3", staged: "ansi6", untracked: "ansi5", deleted: "ansi1", renamed: "ansi4" };
const ROLE = { D: "deleted", U: "deleted", "?": "untracked", A: "staged", C: "staged", R: "renamed" };
// A role's color: its #rrggbb, or its theme token; a bad value in config.json falls back to the default, then to white.
const paint = (t, colors, role) => {
  for (const c of [colors[role], COLORS[role]]) {
    if (typeof c === "string" && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(c)) return c;
    if (typeof c === "string" && t[c]) return t[c];
  }
  return t.foreground;
};
const gitColor = (t, colors, s) => (!s ? null : paint(t, colors, ROLE[s] ?? "modified"));

// ── where to look ──────────────────────────────────────────────────────────────────────
// The focused pane's folder; when the focused pane is a mod, the first terminal beside it.
function location() {
  const space = spaces().find((s) => s.active), f = focused();
  let pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  if (pane && !pane.terminal) pane = panes().find((p) => p.tab === pane.tab && p.terminal && p.cwd) ?? null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder || null, on, terminal: pane?.terminal ?? f?.terminal ?? null };
}

async function listDir(path, on) {
  // One stat call for the folder: GNU's -c, else BSD's -f. "/" can't be in a name, so it splits.
  const script = `cd "$1" 2>/dev/null || exit 3; set --; for p in * .[!.]* ..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; [ "$p" = .git ] && continue; set -- "$@" "$p"; [ $# -gt ${PER_FOLDER} ] && break; done; [ $# -eq 0 ] && exit 0; if stat -c %s . >/dev/null 2>&1; then stat -c '%F/%n' -- "$@"; else stat -f '%HT/%N' -- "$@"; fi; exit 0`;
  const r = await exec("sh", ["-c", script, NAME, path], { on });
  if (r.code === 3) throw new Error("Cannot open this folder");
  const list = [];
  for (const line of r.stdout.split("\n")) {
    const at = line.indexOf("/");
    if (at < 1) continue;
    const kind = line.slice(0, at).toLowerCase();
    list.push({ name: line.slice(at + 1), dir: kind === "directory", link: kind.includes("link") });
  }
  list.sort((a, b) => Number(b.dir) - Number(a.dir) || collator.compare(a.name, b.name));
  return { entries: list.slice(0, PER_FOLDER), more: list.length > PER_FOLDER };
}

async function buildIndex(root, on) {
  const depth = root === "/" ? 5 : 12;
  const names = PRUNE.map((n) => `-name '${n}'`).join(" -o ");
  const script = `cd "$1" || exit 3; find . -maxdepth ${depth} \\( ${names} \\) -prune -o -type d -print 2>/dev/null | head -n 20000; echo //; find . -maxdepth ${depth} \\( ${names} \\) -prune -o ! -type d -print 2>/dev/null | head -n 40000`;
  const r = await exec("sh", ["-c", script, NAME, root], { on });
  const dirs = new Set(), all = [];
  let inDirs = true;
  for (const line of r.stdout.split("\n")) {
    if (line === "//") { inDirs = false; continue; }
    if (!line.startsWith("./")) continue;
    const rel = line.slice(2);
    all.push(rel);
    if (inDirs) dirs.add(rel);
  }
  return { dirs, all };
}

// ── git ────────────────────────────────────────────────────────────────────────────────
const emptyGit = () => ({ top: "", prefix: "", status: new Map(), ignored: new Set(), untracked: new Set() });

function parseStatus(stdout, git) {
  const map = (p) => (p.startsWith(git.prefix) ? p.slice(git.prefix.length).replace(/\/$/, "") : null);
  for (const rec of stdout.split("\0")) {
    if (rec.length < 4 || rec.startsWith("## ")) continue;
    const xy = rec.slice(0, 2), raw = rec.slice(3), rel = map(raw);
    if (!rel) continue;
    if (xy === "!!") { if (git.ignored.size < 5000) git.ignored.add(rel); continue; }
    if (xy === "??" && raw.endsWith("/")) git.untracked.add(rel);
    const letter = xy === "??" ? "?" : /U/.test(xy) || xy === "AA" || xy === "DD" ? "U" : ["D", "M", "R", "C", "A", "T"].find((c) => xy.includes(c)) ?? "";
    if (!letter) continue;
    git.status.set(rel, stronger(git.status.get(rel), letter));
    for (const d of ancestors(rel)) git.status.set(d, stronger(git.status.get(d), letter));
  }
}

export default class FileTree extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.keys = new Keymap(NAME, ACTIONS, { section: [`mod:${NAME}-keys`, `mod:${NAME}`] });
    this.colors = COLORS;
    cx.spawn(async (cx) => { await this.keys.load(); cx.notify(); });
    this.scroll = VirtualListScrollHandle.new();
    let prefs = {};
    try { prefs = JSON.parse(localStorage.getItem("prefs") ?? "{}"); } catch {}
    this.showHidden = prefs.showHidden ?? true;
    this.follow = true; this.pinned = null; this.pinnedOn = null;
    this.saved = new Map();
    this.flashes = new Map(); this.seenAt = Date.now() - 2000;
    this.width = 240; this.query = ""; this.hits = null; this.searchSeq = 0;
    this.input = InputState.new({ placeholder: "Filter files" });
    this.input.on("change", (_e, cx) => this.search(this.input.value(), cx));
    // Enter in the filter hands the keyboard to the list, which keeps the matches: j/k pick one, Enter opens it
    this.input.on("submit", (_e, cx) => { this.submittedAt = Date.now(); this.handle.focus(); cx.notify(); });
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    // `c`: the name of a new file, in a field of its own under the filter; Enter creates, Esc or a click away cancels
    this.changesOnly = false;
    this.nameInput = InputState.new({ placeholder: "name, or name/ for a folder" });
    this.nameInput.on("submit", (_e, cx) => { this.submittedAt = Date.now(); this.doCreate(cx); });
    this.nameInput.on("focus", (_e, cx) => { this.naming = true; cx.notify(); });
    this.nameInput.on("blur", (_e, cx) => { this.naming = false; this.creating = null; cx.notify(); });
    this.reset(null, null);
    cx.spawn(async (cx) => {
      try { ICONS ??= JSON.parse(await readTextFile(`${appHome()}/mods/${NAME}/icons.json`)); } catch (e) { notify({ title: "file-tree: icons.json is not readable", body: String(e).slice(0, 160), level: "warning", timeout: 4000 }); }
      cx.notify();
    });
    cx.spawn(async (cx) => { for (;;) { this.act(await nextCommand(), cx); } });
    // Remote folders have no watch, and the watch skips .git (a commit changes only the git colours).
    cx.timer.every(10000, (cx) => { if (appWindow()?.visible !== false) this.refresh(cx); });
    cx.timer.every(1000, (cx) => this.tick(cx));
    cx.spawn(async (cx) => {
      try {
        const cfg = JSON.parse((await readTextFile(`${appHome()}/mods/${NAME}/config.json`)) ?? "{}");
        if (cfg.highlights === true) this.watchActivity(cx);
        if (cfg.colors && typeof cfg.colors === "object") { this.colors = { ...COLORS, ...cfg.colors }; cx.notify(); }
      } catch (e) { notify({ title: "file-tree: config.json is invalid", body: String(e).slice(0, 160), level: "warning", timeout: 4000 }); }
    });
  }

  savePrefs() {
    try { localStorage.setItem("prefs", JSON.stringify({ showHidden: this.showHidden })); } catch {}
  }

  // Gives the keyboard back to the terminal that had it before the tree took it (else the pane to the right).
  leave() {
    if (this.back && panes().some((p) => p.terminal === this.back)) run("pane.focus", { terminal: this.back });
    else run("pane.go", { direction: "right" });
  }

  // ── the folder shown ─────────────────────────────────────────────────────────────────
  wanted() {
    const loc = location();
    if (!this.follow && this.pinned) return { root: this.pinned, on: this.pinnedOn, terminal: loc.terminal };
    return loc;
  }

  reset(root, on) {
    // the old folder's watch would otherwise hold one of the app's 64 watch slots until something changes there
    this.watchHandle?.cancel(); this.watchHandle = null;
    if (this.ctx?.root) this.saved.set(this.ctx.key, { folders: this.folders, cursor: this.cursor });
    const key = JSON.stringify([root, on]), s = this.saved.get(key);
    this.ctx = { key, root, on }; this.root = root; this.on = on;
    this.entries = new Map(); this.folders = new Set(s?.folders); this.pending = new Set();
    this.cursor = s?.cursor ?? ""; this.git = emptyGit(); this.index = null; this.hits = null;
    this.error = null; this.limited = false; this.confirm = null; this.shut = new Set();
    // a folder switch drops an open name field: the keyboard goes back to the list (its blur may not come)
    if (this.creating) { this.creating = null; this.naming = false; this.handle?.focus(); }
    this.loading = false; this.again = false; this.watched = null; this.scrollTo = this.cursor || null;
    this.query = "";
  }

  current(ctx) { return this.ctx === ctx; }

  sync(cx) {
    // An overlay (the prefix popup, tv, ...) holds the keyboard: focused() names no pane and no folder, and the
    // fallback (the space's folder, which differs from the pane's folder when that is a subfolder) would reset
    // the tree to another root and back. Keep what is shown. A popup terminal has a folder, so it still follows.
    const f = focused();
    if (this.root && !f?.pane && !f?.cwd) return;
    const w = this.wanted();
    this.terminal = w.terminal;
    if (w.cwd === undefined && w.root === undefined) return;
    const root = w.root ?? w.cwd ?? null, on = w.on ?? null;
    if (root === this.root && on === this.on) return;
    const had = this.query;
    this.reset(root, on);
    // set_value fires the input's change event (search -> notify), which must not happen while rendering
    if (had) cx.timer.after(0, () => this.input.set_value(""));
    this.refresh(cx);
  }

  refresh(cx) {
    if (!this.root) return;
    if (this.loading) { this.again = true; return; }
    const ctx = this.ctx;
    this.loading = true; this.limited = false;
    cx.spawn(async (cx) => {
      try {
        for (const path of ["", ...this.folders]) {
          if (!this.current(ctx)) return;
          try { await this.loadFolder(path, ctx); }
          catch (e) { if (!path) throw e; this.folders.delete(path); this.entries.delete(path); }
        }
        await this.readGit(ctx);
        if (!this.current(ctx)) return;
        this.error = null;
        this.watch(cx);
      } catch (e) { if (this.current(ctx)) this.error = String(e?.message ?? e); }
      finally {
        if (this.current(ctx)) {
          this.loading = false;
          if (this.again) { this.again = false; this.refresh(cx); }
        }
        cx.notify();
      }
    });
  }

  async loadFolder(path, ctx) {
    const { entries, more } = await listDir(join(ctx.root, path), ctx.on);
    if (!this.current(ctx) || (path && !this.folders.has(path))) return;
    this.entries.set(path, entries);
    if (more) this.limited = true;
  }

  async readGit(ctx) {
    const g = (args) => exec("git", [...READ, ...args], { cwd: ctx.root, on: ctx.on });
    const git = emptyGit();
    const top = await g(["rev-parse", "--show-toplevel", "--show-prefix"]).catch(() => null);
    if (top?.code === 0) {
      const [dir, prefix = ""] = top.stdout.split("\n");
      git.top = dir.trim(); git.prefix = prefix.trim();
      const status = await g(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=normal", "--ignored=traditional", "--", "."]);
      if (status.code === 0) parseStatus(status.stdout, git);
    }
    if (this.current(ctx)) this.git = git;
  }

  // The folder watch is local only; a remote folder refreshes by the timer.
  watch(cx) {
    if (this.on || this.watched === this.root) return;
    const ctx = this.ctx, root = this.root;
    this.watched = root;
    cx.spawn(async (cx) => {
      try {
        while (this.current(ctx)) {
          const paths = await (this.watchHandle = watchFolder(root));
          if (!this.current(ctx)) return;
          const base = root.replace(/\/+$/, "") + "/";
          // .git itself changes on every status read of another tool: not worth a refresh
          if (paths.every((p) => p.startsWith(base + ".git/") || p === base + ".git")) continue;
          if (!this.query) this.index = null;
          this.refresh(cx);
        }
      } catch { if (this.current(ctx)) this.watched = null; }
    });
  }

  toggle(path, cx) {
    if (this.changesOnly && this.changeDirs?.has(path)) {
      if (!this.shut.delete(path)) this.shut.add(path);
    } else if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) { this.folders.delete(folder); this.entries.delete(folder); }
    } else this.open([path], cx);
    cx.notify();
  }

  // Opens folders (and their parents) and loads what they hold.
  open(paths, cx, then) {
    const ctx = this.ctx, todo = [];
    for (const p of paths) for (const d of [...ancestors(p).reverse(), p]) if (d && !this.folders.has(d)) { this.folders.add(d); todo.push(d); }
    cx.spawn(async (cx) => {
      for (const d of todo) {
        if (!this.current(ctx)) return;
        if (this.entries.has(d) || this.pending.has(d)) continue;
        this.pending.add(d);
        try { await this.loadFolder(d, ctx); }
        catch { this.folders.delete(d); }
        finally { this.pending.delete(d); }
      }
      if (this.current(ctx)) then?.();
      cx.notify();
    });
  }

  collapseAll(cx) {
    if (this.changesOnly) for (const d of this.changeDirs ?? []) if (d) this.shut.add(d);
    this.folders = new Set(); for (const k of [...this.entries.keys()]) if (k) this.entries.delete(k);
    cx.notify();
  }

  // ── search ───────────────────────────────────────────────────────────────────────────
  search(query, cx) {
    this.query = query;
    const q = query.trim().toLowerCase();
    if (!q) { this.hits = null; cx.notify(); return; }
    const seq = ++this.searchSeq, ctx = this.ctx;
    this.searching = true;
    cx.spawn(async (cx) => {
      try {
        if (!this.index) {
          const index = await buildIndex(ctx.root, ctx.on);
          if (!this.current(ctx)) return;
          this.index = index;
        }
        if (seq !== this.searchSeq) return;
        const changed = (rel) => this.git.status.has(rel) || this.inSet(this.git.untracked, rel);
        const matches = this.index.all.filter((rel) => rel.toLowerCase().includes(q) && (this.showHidden || !rel.split("/").some((s) => s.startsWith(".")))
          && (!this.changesOnly || changed(rel)));
        const named = matches.filter((rel) => baseOf(rel).toLowerCase().includes(q));
        this.hits = [...new Set([...named, ...matches])].slice(0, FIND_LIMIT);
        this.cursor = this.hits[0] ?? "";
        this.scrollTo = this.cursor;
      } catch (e) { if (seq === this.searchSeq) this.hits = []; this.error = String(e?.message ?? e); }
      finally { if (seq === this.searchSeq) this.searching = false; cx.notify(); }
    });
  }

  clearSearch(cx) {
    this.query = ""; this.hits = null; this.searchSeq++;
    this.input.set_value("");
    cx.notify();
  }

  // Enter on a match (the list has the keyboard): show the chosen match in the tree; a file is also opened.
  jump(cx) {
    const target = this.hits?.includes(this.cursor) ? this.cursor : this.hits?.[0];
    const isDir = target ? this.index?.dirs.has(target) : false;
    this.clearSearch(cx);
    if (!target) return;
    this.cursor = target;
    this.handle.focus();
    this.open(ancestors(target), cx, () => { this.scrollTo = target; });
    if (!isDir) this.edit(target);
  }

  // ── rows ─────────────────────────────────────────────────────────────────────────────
  rows() {
    const out = [];
    if (this.hits) {
      const keep = new Set(), kids = new Map(), dirs = this.index?.dirs ?? new Set();
      for (const h of this.hits) { keep.add(h); for (const a of ancestors(h)) keep.add(a); }
      for (const rel of keep) { const p = dirOf(rel); if (!kids.has(p)) kids.set(p, []); kids.get(p).push(rel); }
      const walk = (p, depth) => {
        const list = (kids.get(p) ?? []).sort((a, b) => Number(dirs.has(b)) - Number(dirs.has(a)) || collator.compare(baseOf(a), baseOf(b)));
        for (const rel of list) {
          const e = this.entries.get(dirOf(rel))?.find((x) => x.name === baseOf(rel)) ?? { name: baseOf(rel), dir: dirs.has(rel) };
          out.push({ rel, e, depth, open: kids.has(rel) });
          if (kids.has(rel)) walk(rel, depth + 1);
        }
      };
      walk("", 0);
      return out;
    }
    const walk = (prefix, depth) => {
      for (const e of this.entries.get(prefix) ?? []) {
        if (!this.showHidden && e.name.startsWith(".")) continue;
        const rel = prefix ? `${prefix}/${e.name}` : e.name, open = e.dir && this.folders.has(rel);
        out.push({ rel, e, depth, open });
        if (open && depth < 40) walk(rel, depth + 1);
      }
    };
    if (this.changesOnly) this.changedRows(out, walk);
    else walk("", 0);
    return out;
  }

  // The changes view: the paths of git status (they include the folders above each change, see parseStatus) as a
  // tree, every folder open unless closed here (this.shut). An untracked folder is one entry of git status: it opens
  // like a folder of the full tree (walk). Deleted files have no entry on disk: they show crossed out.
  changedRows(out, walk) {
    const g = this.git, kids = new Map();
    this.changeDirs = new Set();
    for (const rel of g.status.keys()) {
      if (!this.showHidden && rel.split("/").some((x) => x.startsWith("."))) continue;
      const p = dirOf(rel);
      if (!kids.has(p)) kids.set(p, []);
      kids.get(p).push(rel);
      this.changeDirs.add(p);
    }
    // a Map per listing and one lookup per path: rows() runs a few times per key press, change sets can be large
    const byName = new Map(), dirs = new Map();
    const entry = (rel) => {
      const p = dirOf(rel);
      if (!byName.has(p)) byName.set(p, new Map((this.entries.get(p) ?? []).map((x) => [x.name, x])));
      return byName.get(p).get(baseOf(rel));
    };
    const isDir = (rel) => {
      if (!dirs.has(rel)) dirs.set(rel, kids.has(rel) || g.untracked.has(rel) || Boolean(entry(rel)?.dir));
      return dirs.get(rel);
    };
    const tree = (p, depth) => {
      const list = (kids.get(p) ?? []).sort((a, b) => Number(isDir(b)) - Number(isDir(a)) || collator.compare(baseOf(a), baseOf(b)));
      for (const rel of list) {
        const e = entry(rel) ?? { name: baseOf(rel), dir: isDir(rel) };
        const open = kids.has(rel) ? !this.shut.has(rel) : e.dir && this.folders.has(rel);
        out.push({ rel, e, depth, open });
        if (open && depth < 40) (kids.has(rel) ? tree : walk)(rel, depth + 1);
      }
    };
    tree("", 0);
  }

  // `g` and the ± button. The filter shows its matches in either view; in the changes view only changed paths match,
  // so an active filter runs again.
  toggleChanges(cx) {
    this.changesOnly = !this.changesOnly;
    this.shut = new Set();
    this.scrollTo = this.cursor || null;
    if (this.query) this.search(this.query, cx);
    cx.notify();
  }

  inSet(set, rel) {
    if (!set.size) return false;
    for (let r = rel; r; r = dirOf(r)) if (set.has(r)) return true;
    return false;
  }

  // ── opening in neovim ────────────────────────────────────────────────────────────────
  // herdr-app-run --edit: a running nvim whose directory contains the file (any space), else one of this space,
  // else a new tab with nvim in the file's git root. For a folder on a connected machine HERDR_MACHINE makes it ask
  // that machine's nvims (their sockets, see "herdr-run on connected machines" in the README) the same way.
  edit(rel) {
    const abs = join(this.root, rel), from = this.terminal ?? "";
    const env = this.on ? { HERDR_MACHINE: this.on } : {};
    appRun(["--from", from, "--edit", abs], { env, failTitle: "Could not open the file in nvim" });
  }

  // Types "@path " into the agent of the shown tab through the clipboard (hc send would press Enter), then
  // puts the clipboard back. The agent's pane takes the keyboard so the question can follow.
  sendToAgent(cx, rel) {
    const abs = join(this.root, rel), f = focused(), fp = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
    const inTab = agents().filter((a) => a.tab === f?.tab);
    const address = (fp?.status && fp.terminal) || (inTab.find((a) => a.focused) ?? inTab[0])?.address || agents().find((a) => a.focused)?.address;
    if (!address) { notify({ title: "No agent in this tab", body: "Start one, then send the file again", level: "warning", timeout: 3000 }); return; }
    const cwd = panes().find((p) => p.terminal === address)?.cwd;
    const inside = relTo(cwd, abs) || abs;
    const before = cx.read_from_clipboard();
    cx.write_to_clipboard(`@${/\s/.test(inside) ? `"${inside}"` : inside} `);
    run("pane.focus", { terminal: address });
    run("terminal.paste");
    cx.timer.after(600, (cx) => { if (before !== undefined) cx.write_to_clipboard(before); });
  }

  // ── neovim's current file ────────────────────────────────────────────────────────────
  followNvim(cx) {
    if (!this.root || this.hits || this.typing) return;
    // The nvims of the machine shown (this computer: addresses without a machine); their labels and file are
    // that machine's, like the root.
    const mine = (t) => (this.on ? t.address.startsWith(`${this.on}/`) : !t.address.includes("/"));
    const f = focused(), all = terminals().filter((t) => t.labels?.nvim && t.state === "live" && mine(t));
    const nvim = all.find((t) => t.address === f?.terminal) ?? all.find((t) => f?.tab && qualify(t.address, t.labels["herdr.tab"]) === f.tab);
    const file = nvim?.labels["nvim.file"];
    if (!nvim || !file) return;
    const key = `${nvim.address}|${file}`;
    if (key === this.nvimKey) return;
    const rel = relTo(this.root, file);
    if (!rel) return; // not in the folder shown: try again when it changes
    this.nvimKey = key;
    this.reveal([file], cx);
  }

  // ── Claude's activity, from the hook (bridge.mjs) ────────────────────────────────────
  watchActivity(cx) {
    const dir = `${home()}/.local/state/herdr-file-tree`;
    cx.spawn(async (cx) => {
      try { await exec("mkdir", ["-p", dir]); } catch {}
      try {
        for (;;) {
          await watchFolder(dir);
          await this.readActivity(`${dir}/activity.jsonl`, cx);
        }
      } catch {}
    });
  }

  async readActivity(file, cx) {
    const text = await readTextFile(file).catch(() => null);
    if (!text) return;
    const fresh = [];
    for (const line of text.split("\n")) {
      if (!line) continue;
      try { const e = JSON.parse(line); if (e.at > this.seenAt) fresh.push(e); } catch {}
    }
    if (!fresh.length) return;
    this.seenAt = Math.max(...fresh.map((e) => e.at));
    for (const e of fresh) {
      if (this.on) break; // paths of the hook are this computer's
      if (e.kind === "read") this.flash(e.paths ?? [], "purple", cx);
      else if (e.kind === "write") this.flash(e.paths ?? [], "orange", cx);
      else if (e.kind === "git" && e.state === "done" && e.paths?.length) this.flash(e.paths, "green", cx);
      else if (e.kind === "mention") this.reveal(e.paths ?? [], cx);
    }
    cx.notify();
  }

  flash(paths, tone, cx) {
    const now = Date.now(), inside = [];
    for (const abs of paths) {
      this.flashes.set(abs, { tone, at: now });
      const rel = relTo(this.root, abs);
      if (rel) inside.push(rel);
    }
    if (!inside.length || this.hits) { cx.notify(); return; }
    const shown = inside.slice(0, REVEAL), last = shown[shown.length - 1];
    this.open(shown.flatMap((rel) => ancestors(rel)), cx, () => { this.scrollTo = last; });
  }

  reveal(paths, cx) {
    const rels = paths.map((p) => relTo(this.root, p)).filter(Boolean);
    if (!rels.length) return;
    const last = rels[rels.length - 1];
    this.cursor = last;
    this.open(rels.flatMap((rel) => ancestors(rel)), cx, () => { this.scrollTo = last; });
  }

  flashOf(rel, open, now) {
    const abs = join(this.root, rel), f = this.flashes.get(abs);
    if (f && now - f.at < TINT_MS) return { tone: f.tone, bright: now - f.at < FLASH_MS };
    // a folder that is closed over something lit glows faintly
    if (!open && this.flashes.size) {
      const prefix = abs + "/";
      let best = null;
      for (const [p, v] of this.flashes) if (now - v.at < FLASH_MS && p.startsWith(prefix) && (!best || v.at > best.at)) best = v;
      if (best) return { tone: best.tone, bright: false };
    }
    return null;
  }

  // Redraws only when a highlight changes state (bright, tinted, gone), not every second.
  tick(cx) {
    const now = Date.now();
    let dirty = false;
    for (const [p, v] of this.flashes) {
      const a = now - v.at;
      if (a >= TINT_MS) { this.flashes.delete(p); dirty = true; }
      else if (a >= FLASH_MS && a < FLASH_MS + 1000) dirty = true;
    }
    if (dirty) cx.notify();
  }

  // A virtual list's rows can't hold handlers, so the list reports the row and a second press on the same row
  // within 450 ms is the double-click.
  press(rel, cx) {
    const r = this.rows().find((x) => x.rel === rel);
    if (!r) return;
    const now = Date.now(), double = this.lastPress?.rel === rel && now - this.lastPress.at < 450;
    this.lastPress = double ? null : { rel, at: now };
    this.handle.focus();
    this.cursor = rel;
    if (r.e.dir) { if (this.hits) this.jump(cx); else if (!double) this.toggle(rel, cx); }
    else if (double) this.edit(rel);
    cx.notify();
  }

  // ── git changes ──────────────────────────────────────────────────────────────────────
  // Jumps to the next/previous changed file (modified, staged or new; an untracked folder counts as one) in tree
  // order, wrapping round, and opens the folders above it. Deleted files and hidden dotfiles have no row: skipped.
  jumpChange(cx, delta) {
    if (this.hits) return;
    const g = this.git, parents = new Set();
    for (const rel of g.status.keys()) for (const d of ancestors(rel)) parents.add(d);
    const leaves = [...g.status].filter(([rel, st]) => !parents.has(rel) && st !== "D"
      && (this.showHidden || !rel.split("/").some((s) => s.startsWith(".")))).map(([rel]) => rel);
    if (!leaves.length) { notify({ title: "No changed files to show", body: "", level: "info", timeout: 2000 }); return; }
    // tree order per path segment: folders first, then natural order; a folder comes before its contents
    const curDir = Boolean(this.rows().find((r) => r.rel === this.cursor)?.e.dir);
    // an untracked folder, or a changed submodule / nested repo (a folder in its parent's listing)
    const isDir = (rel) => (rel === this.cursor ? curDir
      : g.untracked.has(rel) || Boolean(this.entries.get(dirOf(rel))?.find((x) => x.name === baseOf(rel))?.dir));
    const cmp = (a, b) => {
      const x = a.split("/"), y = b.split("/");
      for (let i = 0; i < Math.min(x.length, y.length); i++) {
        if (x[i] === y[i]) continue;
        const dx = i < x.length - 1 || isDir(a), dy = i < y.length - 1 || isDir(b);
        return dx !== dy ? Number(dy) - Number(dx) : collator.compare(x[i], y[i]);
      }
      return x.length - y.length;
    };
    leaves.sort(cmp);
    const cur = this.cursor;
    const target = !cur ? (delta > 0 ? leaves[0] : leaves.at(-1))
      : delta > 0 ? leaves.find((l) => cmp(l, cur) > 0) ?? leaves[0] : leaves.findLast((l) => cmp(l, cur) < 0) ?? leaves.at(-1);
    this.cursor = target;
    for (const d of ancestors(target)) this.shut.delete(d);
    this.open(ancestors(target), cx, () => { this.scrollTo = target; });
  }

  // ── new files ────────────────────────────────────────────────────────────────────────
  // `c`: the folder of the row (a folder row: inside it; a file: beside it; no row: the root).
  askCreate(cx, row) {
    const dir = !row ? "" : row.e.dir ? row.rel : dirOf(row.rel);
    this.confirm = null;
    this.creating = { dir, ctx: this.ctx };
    this.nameInput.set_value("");
    this.focusName = true; // render focuses the field once it is in the tree
    cx.notify();
  }

  // Creates the file (or the folder, for a name ending in /) and the folders on the way. Never overwrites: noclobber
  // (set -C) makes `: >` fail on a file that is there, and a folder that is there is refused before mkdir.
  doCreate(cx) {
    const c = this.creating, name = this.nameInput.value().trim();
    this.creating = null;
    this.handle.focus();
    cx.notify();
    if (c && name && this.current(c.ctx)) cx.spawn((cx) => this.createPath(c, name, cx));
  }

  async createPath(c, name, cx) {
    const parts = name.replace(/\/+$/, "").split("/");
    if (name.startsWith("/") || parts.some((x) => !x || x === "." || x === "..")) {
      notify({ title: "Not a name for a new file", body: name, level: "warning", timeout: 3000 });
      return;
    }
    const rel = c.dir ? `${c.dir}/${parts.join("/")}` : parts.join("/"), folder = name.endsWith("/");
    const script = 'set -C; [ -e "$1" ] || [ -L "$1" ] && { echo "$1 already exists" >&2; exit 1; }; '
      + 'if [ "$2" = 1 ]; then mkdir -p -- "$1"; else mkdir -p -- "$(dirname -- "$1")" && : > "$1"; fi';
    try {
      const r = await exec("sh", ["-c", script, NAME, join(c.ctx.root, rel), folder ? "1" : "0"], { on: c.ctx.on });
      if (r.code !== 0) throw new Error((r.stderr || `sh exited with ${r.code}`).trim());
    } catch (e) {
      notify({ title: "Could not create it", body: String(e?.message ?? e), level: "error", timeout: 4000 });
      return;
    }
    if (!this.current(c.ctx)) return;
    if (this.query) this.clearSearch(cx);
    this.index = null;
    this.cursor = rel;
    for (const d of ancestors(rel)) this.shut.delete(d);
    this.open(ancestors(rel), cx, () => { this.scrollTo = rel; });
    this.refresh(cx);
  }

  // `O`: the row's folder (a file: the folder it is in) in the desktop's file manager. xdg-open runs on this
  // computer, so a folder on another machine can't be shown.
  revealInFiles(row) {
    if (!this.root) return;
    if (this.on) { notify({ title: "Only for folders on this computer", body: "", level: "info", timeout: 2500 }); return; }
    const dir = join(this.root, !row ? "" : row.e.dir ? row.rel : dirOf(row.rel));
    // a deleted folder (crossed out in the changes view): its nearest parent that is there. `open` is the opener on
    // macOS only (on Linux it can be openvt).
    const script = 'd=$1; while [ ! -d "$d" ] && [ "$d" != / ]; do d=$(dirname -- "$d"); done; '
      + 'if command -v xdg-open >/dev/null 2>&1; then nohup xdg-open "$d" >/dev/null 2>&1 & '
      + 'elif [ "$(uname)" = Darwin ]; then open "$d" >/dev/null 2>&1 & else exit 9; fi';
    exec("sh", ["-c", script, NAME, dir])
      .then((r) => { if (r.code === 9) notify({ title: "No xdg-open or open on this computer", body: "", level: "warning", timeout: 3000 }); })
      .catch(() => {});
  }

  // ── keyboard ─────────────────────────────────────────────────────────────────────────
  move(rows, delta) {
    if (!rows.length) return;
    const at = rows.findIndex((r) => r.rel === this.cursor);
    const next = Math.max(0, Math.min(rows.length - 1, at < 0 ? (delta > 0 ? 0 : rows.length - 1) : at + delta));
    this.cursor = rows[next].rel;
    this.scroll.scroll_to_item(next);
  }

  copy(cx, text) {
    cx.write_to_clipboard(text);
    notify({ title: "Copied", body: text, level: "info", timeout: 2000 });
  }

  // Deleting: `d` only asks (this.confirm); y deletes, any other key cancels. Folders go with everything in
  // them (rm -rf), so the banner says so. Nothing else is bound while the question is open.
  askDelete(cx, row) {
    this.confirm = { rel: row.rel, dir: row.e.dir, ctx: this.ctx };
    cx.notify();
  }

  // The key handler's cx dies with the call: everything after the await runs in a task, whose cx lives on.
  doDelete(cx) {
    const { rel, ctx } = this.confirm;
    this.confirm = null; cx.notify();
    if (this.current(ctx)) cx.spawn((cx) => this.deleteRow(rel, ctx, cx));
  }

  async deleteRow(rel, ctx, cx) {
    try {
      const r = await exec("rm", ["-rf", "--", join(ctx.root, rel)], { on: ctx.on });
      if (r.code !== 0) throw new Error((r.stderr || `rm exited with ${r.code}`).trim());
      notify({ title: "Deleted", body: rel, level: "info", timeout: 2000 });
    } catch (e) {
      notify({ title: "Could not delete", body: String(e?.message ?? e), level: "error", timeout: 4000 });
    }
    if (!this.current(ctx)) return;
    // keep the cursor near where it was: the next row, else the previous one
    const rows = this.rows(), at = rows.findIndex((x) => x.rel === rel);
    const near = rows.slice(at + 1).find((x) => !x.rel.startsWith(`${rel}/`)) ?? rows[at - 1];
    if (near) this.cursor = near.rel;
    this.folders.delete(rel); this.index = null;
    if (this.hits) this.hits = this.hits.filter((h) => h !== rel && !h.startsWith(`${rel}/`));
    this.refresh(cx);
  }

  key(e, cx) {
    const k = e.key, rows = this.rows(), cur = rows.find((r) => r.rel === this.cursor);
    // the same Enter that submitted the filter bubbles up here once the list has the keyboard: it must not open a match
    if (k === "enter" && Date.now() - (this.submittedAt ?? 0) < 200) { cx.stop_propagation(); return; }
    if (this.confirm) {
      if (k === "y") this.doDelete(cx); else this.confirm = null;
      cx.stop_propagation(); cx.notify(); return;
    }
    if (this.naming && this.creating) return;
    if (this.typing) {
      if (k === "escape") this.escape(cx);
      else if (k === "down" || k === "up") this.move(rows, k === "down" ? 1 : -1);
      else return;
      cx.stop_propagation(); cx.notify(); return;
    }
    const action = this.keys.match(e);
    if (action) this.act(action, cx); // it stops the event when it acts
  }

  // Esc: clear the filter, else give the keyboard back to the terminal
  escape(cx) { if (this.query) this.clearSearch(cx); else { this.handle.focus(); this.leave(); } }

  // An action: from key() (the keys of "mod:file-tree-keys"), or a command (Esc from "mod:file-tree", or another mod's
  // "file-tree.<action>"). While the filter field has the keyboard only Esc (back) is ours.
  act(act, cx) {
    // "file-tree.focus" from outside (`herdr-app do file-tree.focus`, e.g. neovim at its left edge): the tree takes the
    // keyboard and Esc goes back to the terminal that had it. Not a key action, so it is not in ACTIONS or the help.
    // (prefix e does the same through shared state, because its popup can't wait for a tree that is still hidden.)
    if (act === "focus") {
      const f = focused();
      if (f?.terminal) this.back = f.terminal;
      this.handle.focus(); // no popup is closing, so no wait (prefix e needs one)
      cx.notify();
      return;
    }
    if (!Object.hasOwn(ACTIONS, act)) return;
    // Esc is a bound key, so it comes here (not to key()) even while the filter has the keyboard
    if (act === "back" && this.confirm) { this.confirm = null; cx.stop_propagation(); cx.notify(); return; }
    if (act === "back" && this.creating) { this.creating = null; this.naming = false; this.handle.focus(); cx.stop_propagation(); cx.notify(); return; }
    // ctrl-l / alt-l: out of the tree whatever it is doing (a filter, a name being typed), like Esc without its rules
    if (act === "leave") { this.creating = null; this.naming = false; this.confirm = null; this.handle.focus(); this.leave(); cx.stop_propagation(); cx.notify(); return; }
    if (this.naming && this.creating) return;
    if (act === "back") { this.escape(cx); cx.stop_propagation(); cx.notify(); return; }
    if (this.typing) return;
    const rows = this.rows(), cur = rows.find((r) => r.rel === this.cursor);
    const half = () => Math.max(1, Math.floor((this.scroll.viewport_size()?.height || 10 * ROW) / ROW / 2));
    if (act === "up") this.move(rows, -1);
    else if (act === "down") this.move(rows, 1);
    else if (act === "half-up") this.move(rows, -half());
    else if (act === "half-down") this.move(rows, half());
    else if (act === "page-up") this.move(rows, -10);
    else if (act === "page-down") this.move(rows, 10);
    else if (act === "next-change") this.jumpChange(cx, 1);
    else if (act === "prev-change") this.jumpChange(cx, -1);
    else if (act === "first") this.move(rows, -rows.length);
    else if (act === "last") this.move(rows, rows.length);
    else if (act === "help") this.openHelp();
    else if (act === "filter") this.input.focus();
    else if (act === "dotfiles") { this.showHidden = !this.showHidden; this.savePrefs(); }
    else if (act === "changes") this.toggleChanges(cx);
    else if (act === "create") { if (this.root) this.askCreate(cx, cur); }
    else if (act === "reveal") this.revealInFiles(cur);
    else if (!cur) return;
    else if (act === "open" && cur.e.dir && !cur.open) this.toggle(cur.rel, cx);
    else if (act === "close") { if (cur.e.dir && cur.open && !this.hits) this.toggle(cur.rel, cx); else if (dirOf(cur.rel) || cur.depth) { this.cursor = dirOf(cur.rel); this.scrollTo = this.cursor; } }
    else if (act === "enter") { if (this.hits) this.jump(cx); else if (cur.e.dir) this.toggle(cur.rel, cx); else this.edit(cur.rel); }
    else if (act === "toggle") { if (cur.e.dir) this.toggle(cur.rel, cx); }
    else if (act === "delete") this.askDelete(cx, cur);
    else if (act === "send") this.sendToAgent(cx, cur.rel);
    else if (act === "copy-rel") this.copy(cx, cur.rel);
    else if (act === "copy-abs") this.copy(cx, join(this.root, cur.rel));
    else return;
    cx.stop_propagation(); cx.notify();
  }

  // ── help ─────────────────────────────────────────────────────────────────────────────
  // The popup is the generic keys-help mod (mods/keys-help): a popup of its own, which takes every key as filter text
  // (see lib/keys.js, "A text field in a mod").
  openHelp() {
    openOverlay({ mod: "keys-help", kind: "dialog", width: 460, modal: true, props: { title: "File tree keys", groups: this.keys.groups(),
      footer: "Type to filter; Esc clears it, then closes. Prefix e focuses the tree. Keys are in keys.json." } });
  }

  // ── drawing ──────────────────────────────────────────────────────────────────────────
  button(id, label, tip, on, onClick, t) {
    return div().id(id).h(18).min_w(18).px(4).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
      .text_size(12).text_color(on ? t.foreground : t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { onClick(cx); cx.notify(); })
      .child(label);
  }

  row(r, t) {
    const { rel, e, depth, open } = r, g = this.git;
    const status = g.status.get(rel) ?? (this.inSet(g.untracked, rel) ? "?" : null);
    const ignored = !status && this.inSet(g.ignored, rel);
    const gc = gitColor(t, this.colors, status), hidden = e.name.startsWith(".");
    const fl = this.flashOf(rel, open, Date.now()), lit = fl ? tone(t, fl.tone) : null;
    const pulse = (el) => el.loop("opacity", { from: 0.35, to: 1, period: 900 });
    const nameColor = lit ?? (ignored ? paint(t, this.colors, "ignored") : gc ?? paint(t, this.colors, hidden ? "hidden" : e.dir ? "directory" : "file"));
    const selected = rel === this.cursor;
    return h_flex().id(`ft-${rel}`).h(ROW).flex_none().relative().pl(4 + depth * INDENT).pr(8).gap(4).items_center().rounded(5).cursor_pointer()
      .when(selected, (el) => el.bg(t.selected).child(div().absolute().left(0).top(4).bottom(4).w(2).rounded(1).bg(t.accent))).when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
      .when(Boolean(fl?.bright), (el) => el.bg(alpha(lit, 0.13)))
      .child(e.dir ? svg(ICON(`chevron-${open ? "down" : "right"}`)).size(10).flex_none().text_color(open ? t.muted : t.dim) : div().w(10).flex_none())
      .child(image(fileIcon(rel, e.dir, open, settings().dark !== false)).size(15).flex_none().when(Boolean(fl?.bright), pulse))
      .child(div().flex_1().min_w(0).truncate().text_color(nameColor).when(selected, (el) => el.font_medium())
        .when(status === "D" && !e.dir, (el) => el.line_through()).when(Boolean(fl?.bright), pulse).child(e.name + (e.link ? " ↪" : "")))
      .when(Boolean(status) && !e.dir, (el) => el.child(div().flex_none().w(10).text_size(10).font_semibold().text_color(gc).child(status)))
      .when(Boolean(status) && e.dir, (el) => el.child(div().flex_none().size(5).rounded(3).bg(gc)))
      .when(!status && ignored && !e.dir, (el) => el.child(div().flex_none().w(10).text_size(11).text_color(t.dim).child("⊘")));
  }

  render(cx) {
    this.sync(cx);
    // The app redraws when a terminal's labels change, so neovim's file is seen the moment it is published
    // (state changes only here, as for the focus request below; the folders load in a task).
    this.followNvim(cx);
    // `prefix e` asks for the keyboard through shared state (the popup it comes from cannot wait for us)
    const asked = shared("file-tree.focus");
    if (asked?.at && asked.at !== this.askedAt && Date.now() - asked.at < 4000) {
      this.askedAt = asked.at;
      if (asked.terminal) this.back = asked.terminal;
      cx.timer.after(150, () => this.handle.focus());
    } else {
      // where Esc goes back to: the terminal that had the keyboard last
      const was = focused();
      if (was?.terminal) this.back = was.terminal;
    }
    if (this.focusName && this.creating) { this.focusName = false; cx.timer.after(0, () => { if (this.creating) this.nameInput.focus(); }); }
    const t = theme(), rows = this.rows();
    if (this.scrollTo !== null && this.scrollTo !== undefined) {
      const at = rows.findIndex((r) => r.rel === this.scrollTo);
      if (at >= 0) { this.scroll.scroll_to_item(at, "center"); this.scrollTo = null; }
      else if (!this.pending.size && !this.loading) this.scrollTo = null;
    }
    const btn = (id, label, tip, on, fn) => this.button(id, label, tip, on, fn, t);
    const note = this.error || (!this.root ? "No folder"
      : this.searching && !rows.length ? "Searching…" : this.hits ? (rows.length ? null : "No matches")
      : this.changesOnly && !rows.length ? (this.loading ? "Loading changes…" : this.git.top ? "No changes" : "Not in a git repository")
      : this.loading && !rows.length ? "Loading files…" : !rows.length ? "Empty folder" : null);
    // The same frame as the other sidebar panels (mods/nvim): the sidebar's own background, a line above.
    return v_flex().id(NAME).size_full().min_h(0).overflow_hidden().bg(t.chrome).border_t(1).border_color(t.border).text_color(t.foreground).text_size(13)
      .track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .on_size_change((size, cx) => { if (Math.abs(size.width - this.width) > 4) { this.width = size.width; cx.notify(); } })
      .child(h_flex().h(HEAD).flex_none().px(14).gap(4).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).font_medium().text_color(t.dim).tooltip(this.root ?? "").child(this.root ? baseOf(this.root) : "Files"))
        .child(h_flex().flex_none().gap(2).items_center().children([
          btn("ft-up", "↑", "Up a folder", false, () => { if (!this.root) return; this.follow = false; this.pinned = this.root.replace(/\/[^/]+\/?$/, "") || "/"; this.pinnedOn = this.on; }),
          btn("ft-home", "⌂", this.follow ? "Following the focused pane" : "Back to the focused pane's folder", this.follow, () => { this.follow = true; this.pinned = null; }),
          btn("ft-changes", "±", this.changesOnly ? "Show the whole tree (g)" : "Only changed files (g)", this.changesOnly, (cx) => this.toggleChanges(cx)),
          btn("ft-hidden", this.showHidden ? "◉" : "○", this.showHidden ? "Hide dotfiles (.)" : "Show dotfiles (.)", this.showHidden, () => { this.showHidden = !this.showHidden; this.savePrefs(); }),
          btn("ft-send", "@", "Send the selected file to Claude (a)", false, (cx) => { const r = this.rows().find((x) => x.rel === this.cursor); if (r && !r.e.dir) this.sendToAgent(cx, r.rel); else notify({ title: "Select a file first", body: "", level: "info", timeout: 2000 }); }),
          btn("ft-collapse", "⊟", "Collapse all", false, (cx) => this.collapseAll(cx)),
          btn("ft-help", "?", "Keys (?)", false, () => this.openHelp()),
        ])))
      .child(h_flex().flex_none().mx(8).mb(4).h(22).px(8).gap(6).items_center().rounded(6).bg(t.raised ?? t.canvas ?? t.background).border_1().border_color(this.typing ? t.accent : t.input ?? t.border).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(svg(ICON("search")).size(12).flex_none().text_color(t.dim))
        .child(Input.new(this.input).flex_1().h_full().text_size(11.5).text_color(t.foreground))
        .when(Boolean(this.query), (el) => el.child(div().id("ft-clear").flex_none().text_size(12).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => this.clearSearch(cx)).child("×"))))
      .when(Boolean(this.creating), (el) => el.child(h_flex().flex_none().mx(8).mb(4).h(22).px(8).gap(6).items_center().rounded(6).bg(t.raised ?? t.canvas ?? t.background).border_1().border_color(t.accent).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(div().flex_none().max_w(this.width * 0.45).truncate().text_size(11.5).text_color(t.dim).child(`+ ${this.creating.dir ? `${this.creating.dir}/` : "./"}`))
        .child(Input.new(this.nameInput).flex_1().h_full().text_size(11.5).text_color(t.foreground))))
      .child(div().flex_1().min_h(0).relative().px(8)
        .child(v_virtual_list("ft-rows", rows.length, ROW, (i) => rows[i]?.rel ?? String(i), (range) => rows.slice(range.start, range.end).map((r) => this.row(r, t)))
          .track_scroll(this.scroll).size_full()
          .on_item_click((rel, cx) => this.press(rel, cx)))
        .child(Scrollbar.vertical("ft-rows").viewport_from_layout().absolute().inset_0())
        .when(Boolean(note), (el) => el.child(div().absolute().top(4).left(0).right(0).px(10).text_size(12).text_color(t.dim).child(note))))
      .when(Boolean(this.confirm), (el) => el.child(div().flex_none().mx(8).mb(6).px(8).py(4).rounded(6).text_size(11.5)
        .bg(alpha(gitColor(t, this.colors, "D"), 0.13)).text_color(gitColor(t, this.colors, "D"))
        .child(`Delete ${this.confirm.dir ? "folder and its contents" : "file"} ${baseOf(this.confirm.rel)}? y = yes, any other key = no`)))
      .when(this.limited, (el) => el.child(div().px(16).py(3).text_size(11).text_color(t.dim).child(`Folders show their first ${PER_FOLDER} entries`)))
      .when(Boolean(this.hits?.length >= FIND_LIMIT), (el) => el.child(div().px(16).py(3).text_size(11).text_color(t.dim).child(`First ${FIND_LIMIT} matches`)));
  }
}
