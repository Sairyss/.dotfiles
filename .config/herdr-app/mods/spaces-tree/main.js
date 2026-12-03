// Copy of the shipped `spaces` mod (replaced on every start, so it can't be
// edited; the layout's spaces block must use this one). Added: every space lists
// its tabs below it like a tree (with guide lines), and a tab with several panes
// lists them under it. The row shows how many tabs it has. Click the count to
// fold or unfold the tree; a click on a tab or pane switches to it.
// Workspace spaces: stable colored squares (with the key the space is marked on, a dot without one; see
// mods/prefix), worktrees under their checkout,
// grouped by machine when more than one is known. After a space's name, from its second tab on:
// the repo its first terminal is in (a folder icon on master/main, else the branch with a git
// icon), then what runs there, then ~changed +untracked and ahead/behind on the right. A space,
// tab or pane shows its agents' state as a dot (blocked, done) and a spinner while an agent or a job
// (lib/jobs.js) works there. A space whose tabs aren't listed sums up its tabs, panes and jobs in one mark:
// spinner, else blocked (a failed job counts), else done. Click to switch, right-click for its menu, drag to reorder.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { spaces, machines, panes, terminals, run, openOverlay, exec, hc, shared, setShared, watchFolder, window, layout } from "herdr";
import { panelTheme as theme } from "./shared-theme.js";
import { isNarrow, collapsiblePanel } from "./shared-sidebar.js";
import { baseName as base, spaceFolder as place } from "./shared-util.js";
import { PANEL_HEAD as HEAD, LIST_ROW, LIST_SUB_ROW, LIST_GAP, ROW_RADIUS } from "./shared-theme.js";
import { listJobs, jobStatusBy, topStatus } from "./shared-jobs.js";


// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => isNarrow("sidebar");

const rowHeight = ({ tree }) => (tree ? LIST_ROW : LIST_ROW + 2);
const RAIL_CELL = 32;
// Tab and pane rows of the tree, and the width of one level's guide lines.
const TREE_ROW = LIST_SUB_ROW;
const GUIDE_W = 11;
// Program icons on tab and pane rows (the agents list draws them at 16).
const ICON = 12;
// A space's name takes its own width up to this, so a longish one ("my_project") stays whole,
// a short one leaves the room to its git text, and a very long one is cut here. That text's own
// parts are capped, so a long branch reads "PROJ-123…" and not "PROJ-123/feature…".
const NAME_MAX = 88;
const BRANCH_MAX = 56;
const REPO_MAX = 64;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
// A repo's name from its git folder: the folder holding .git, a bare repo's own
// name, or the folder holding a hidden bare repo (<project>/.bare).
const repoName = (common) => {
  if (common.endsWith("/.git")) return base(common.slice(0, -5));
  const own = base(common);
  return own === ".bare" ? base(common.slice(0, -own.length - 1)) : own.replace(/\.git$/, "");
};
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;
// Places looked at together (up to three git runs each). All at once, a few hundred spaces
// run out of the app's open files (256 when started from the Dock on macOS) or
// past a machine core's 16 running execs, and those spaces wait for FALLBACK.
const AT_ONCE = 4;

// All runs, finished: a place isn't done while one of its runs still holds a slot.
async function both(...runs) {
  const done = await Promise.allSettled(runs);
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

// A leading emoji of a name (kept whole: a space named after it is compared without it).
// Newer pictographs such as 🖥 may be drawn as emoji without VS16. A trailing
// selector, modifier or joiner can signal that we matched only part of a glyph.
const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;

// The key a space is marked on (`prefix M <key>`, mods/prefix; shared "space.marks" is { key: space id }), or
// undefined.
const markKey = (id) => Object.entries(shared("space.marks") ?? {}).find(([, v]) => v === id)?.[0];

// A space speaks up only when something in it needs you.
export function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

export function tone(t, status) {
  return t[status] ?? t.unknown;
}

// Drops what an agent puts before its title: a status glyph or spinner and the separator
// after it ("✦  Working", "⠋ - Thinking"), and Codex's blinking "[ ! ] " / "[ . ] " mark.
// Stops at an opening bracket or quote, and at an emoji, except for known status marks
// (same rule as the agents list).
const clean = (s) => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

// A terminal's live title when it says something: not its address, program, a
// path or user@host (a plain shell's prompt title).
function liveTitle(p) {
  if (!p?.terminal) return "";
  const live = clean(p.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((p.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== p.terminal && live !== p.program?.name && !path && !live.includes("@") && live.toLowerCase() !== p.program?.key;
  return telling ? live : "";
}

// A tab's name is shown as it is: the auto-title service names tabs now.
const tabLabel = (tab, lead) => tab.name || lead?.program?.name || "Tab";

// A program's icon from the app's program table (a one-color glyph or a picture),
// as the agents list and the tab bar draw it, only smaller. Null when it has none.
function programIcon(p, size, color) {
  const prog = p?.program;
  if (!prog?.icon) return null;
  return prog.tint ? svg(prog.icon).size(size).flex_none().text_color(color) : image(prog.icon).w(size).h(size).flex_none();
}

// A pane's name as the tree shows it: what someone called it, else its live
// title, else its program (a mod pane: the mod's name).
// An agent's icon already says which agent it is, so with no title it gets no
// text; any other pane falls back to its program's name (as a tab does).
const paneLabel = (p) => p.name || liveTitle(p) || (p.program?.agent ? "" : p.terminal ? (p.program?.name ?? "Terminal") : (p.mod ?? p.title));

// What the jobs mod lists, as one status per space and per tab (lib/jobs.js; labels set by zsh/jobs.zsh,
// herdr-app-run and claude/jobs-plugin/jobs.mjs).
const jobStatuses = () => { const list = listJobs(); return { space: jobStatusBy("space", list), tab: jobStatusBy("tab", list) }; };

// One status for a whole space, from its agents (own, tabs', panes') and jobs.
function spaceStatus(w, panes, jobs) {
  const tabIds = new Set((w.tabs ?? []).map((tab) => tab.id));
  return topStatus([
    w.status, jobs.space.get(w.id) ?? null,
    ...(w.tabs ?? []).map((tab) => tab.status),
    ...panes.filter((p) => tabIds.has(p.tab)).map((p) => p.status),
  ]);
}
const spinner = (t) => svg("mods/workspace-chrome/spinner.svg").size(11).mx(1).flex_none().text_color(t.working).spin(900);

// The panel folds to its header, like the nvim and jobs panels: the block shrinks to the header's height and
// grows back to its layout weight. Kept in shared("spaces.open") so it survives a restart.
const { isOpen, setOpen } = collapsiblePanel("spaces", "spaces", 3);

export default class Spaces extends View {
  init(_props, cx) {
    // The block starts at its layout weight; a folded panel is shrunk again here.
    if (!isOpen()) run("layout.resize", { id: "spaces", px: HEAD });
    this.git = {}; // where() -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // where() -> when it was last looked at
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away)
    this.pending = new Set(); // where()s to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its where() at the last look
    this.watching = new Map(); // local repos' pending folder watches
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.scroll = ScrollHandle.new(); // the list's position: the active space is brought into view through it
    this.activeAt = -1; // the active space's place among the list's children (headers and rows), -1 when not drawn
    this.machines = [];
    this.jobs = { space: new Map(), tab: new Map() }; // read once per render
    try { this.unlisted = new Set(JSON.parse(localStorage.getItem("spaces.tabs.folded") ?? "[]")); } catch { this.unlisted = new Set(); }
    try {
      this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
      if (!this.reconnecting || typeof this.reconnecting !== "object" || Array.isArray(this.reconnecting)) this.reconnecting = {};
      for (const state of Object.values(this.reconnecting)) state.busy = false;
    } catch { this.reconnecting = {}; }
    try { this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]")); } catch { this.folded = new Set(); }
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => this.refreshMachines(cx));
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(250, (cx) => this.checkNew(cx));
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes());
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now)) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps) {
    // Moved there: what it knew of that place may be old.
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    for (const k of Object.keys(this.git)) if (!keys.has(k)) {
      delete this.git[k];
      delete this.checked[k];
      this.unsure.delete(k);
    }
    const repos = new Set(Object.values(this.git).filter(Boolean).map((g) => g.repo));
    for (const [repo, pending] of this.watching) if (!repos.has(JSON.stringify([null, repo]))) {
      this.watching.delete(repo);
      pending.cancel();
    }
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window().active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (asks && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try { const r = await hc(["machine", "ls", "--json"]); if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary); } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(AT_ONCE, keys.length) }, async () => {
          while (next < keys.length) await this.check(keys[next++], cx);
        }));
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // Ref-only reads avoid scanning the worktree or waking its index watch.
      // Two reads: a folder name may itself contain a newline.
      const [r, common] = await both(
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      );
      if (r.code !== 0 || common.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) {
          this.unsure.add(key);
          this.git[key] ??= null;
        } else this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = r.stdout.replace(/\n$/, ""), repo = common.stdout.replace(/\n$/, "");
      // --no-optional-locks: status must not rewrite the index, or the repo watch would fire on our own look.
      const [branch, counts, status] = await both(
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        exec("git", ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], { cwd, on }),
        exec("git", ["--no-optional-locks", "status", "--porcelain=v1", "-z"], { cwd, on }),
      );
      // Changed tracked files and untracked ones, counted apart (-z: one NUL-ended entry each; a rename has a second path).
      let changed = 0, untracked = 0;
      if (status.code === 0) {
        const parts = status.stdout.split("\0").filter(Boolean);
        for (let i = 0; i < parts.length; i++) {
          if (parts[i].startsWith("??")) untracked++;
          else { changed++; if (/^[RC]|^.[RC]/.test(parts[i])) i++; }
        }
      }
      const name = repoName(repo);
      let [ahead, behind] = counts.code === 0 ? counts.stdout.trim().split(/\s+/).map(Number) : [0, 0];
      // No upstream: unpushed is whatever no remote branch has.
      // With no remote branches at all that would be every commit: say nothing then.
      if (counts.code !== 0) {
        const remotes = await exec("git", ["for-each-ref", "--count=1", "refs/remotes"], { cwd, on });
        if (remotes.code === 0 && remotes.stdout.trim()) {
          const lone = await exec("git", ["rev-list", "--count", "HEAD", "--not", "--remotes"], { cwd, on });
          if (lone.code === 0) ahead = Number(lone.stdout.trim()) || 0;
        }
      }
      const info = { name, branch: branch.code === 0 ? branch.stdout.trim().replace(/^refs\/heads\//, "") : "(detached)", ahead, behind, changed, untracked, repo: JSON.stringify([on, repo]), linked: repo !== `${top}/.git` };
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const pending = watchFolder(repo);
    this.watching.set(repo, pending);
    cx.spawn(async (cx) => {
      let current = pending;
      try {
        for (;;) {
          await current;
          if (this.watching.get(repo) !== current) return;
          const mine = JSON.stringify([null, repo]);
          const keys = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
          if (!keys.length) break;
          this.refreshGit(keys, cx);
          current = watchFolder(repo);
          this.watching.set(repo, current);
        }
      } catch {}
      if (this.watching.get(repo) === current) this.watching.delete(repo);
    });
  }

  menu(w) {
    // A popup is as tall as its items; height is only the most.
    openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: w.id } } });
  }

  orderingDue(now) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => machines().some(m => m.name === name && m.layout === "ready"));
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered() {
    const sp = spaces(), ps = this.snapshot = panes(); // rows read the same snapshot
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => ({ w, i, g: this.git[where(w, ps)] ?? null }));
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: null });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      const kids = list.filter((k) => nested(k) && k.g.repo === r.g.repo);
      kids.forEach((k, n) => out.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    const key = JSON.stringify([order, target, machines()]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(Date.now())) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    return out.filter(r => this.shown.has(r.w.id));
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed) {
    const rows = this.ordered();
    const draw = (r) => (collapsed ? this.compact(r, t) : this.row(r, t));
    // Where the active space's row lands among the children this returns: the list scrolls by its direct
    // children, and machine headers, login notes and loading rows count too.
    this.activeAt = -1;
    let before = 0;
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const layout = machines().find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || spaces().some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).items_center().when(collapsed, el => el.justify_center()).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");
    if (!remote.length) {
      if (loading(null) && !rows.length) return [loadingRow(null)];
      this.activeAt = rows.findIndex(r => r.w.active);
      return rows.map(draw);
    }
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const login = machine?.state === "needs_login" ? `hc machine login ${m}` : null;
      const folded = this.folded.has(m);
      const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(collapsed ? 13 : 11).flex_none();
      const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(connected ? t.ansi2 : t.dim);
      // a slim divider like the agents list's: smaller text and icon, the name, a hairline
      const head = h_flex().id(`machine-${m ?? "local"}`).h(collapsed ? 26 : 18).flex_none().px(collapsed ? 0 : 8).gap(collapsed ? 7 : 5).items_center().text_size(collapsed ? 11 : 10).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${m} needs a login: run ${login}. Click for Copy.` : m ? `${m} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : "This computer"))
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (collapsed && login) { run("app.settings", { section: "machines" }); return; }
          folded ? this.folded.delete(m) : this.folded.add(m);
          localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
          cx.notify();
        })
        .when(machine?.keeps_running_after_logout === false, el => el.child(div().id(`machine-logout-${m}`)
          .flex_none().text_color(t.blocked).tooltip("Agents stop when you disconnect. Click for the fix.")
          .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "machine-add", kind: "dialog", width: 560 }); }).child("⚠")))
        .when(!collapsed, el => el.child(icon))
        .when(collapsed, el => el.child(div().relative().flex_none().child(icon).when(Boolean(m), el => el.child(badge))))
        .when(!collapsed, el => el.child(div().min_w(0).max_w(150).truncate().font_medium().child(m ?? "This computer"))
          .child(div().flex_1().h(1).bg(t.border))
          .when(!connected && !rebuilt && !login, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
          .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
            .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
            .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.blocked : t.muted)
              .hover(s => s.text_color(t.foreground))
              .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
              .child(repair?.busy ? "Connecting…" : "Connect"))))
          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))
          .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(10).flex_none()));
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().rounded(7)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new", { machine: m ?? "" }))
        .when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${m ?? "this computer"}`)
          .child(h_flex().size(18).rounded(5).border_1().border_color(t.dim).items_center().justify_center()
            .child(svg("mods/workspace-chrome/plus.svg").size(10))))
        .when(!collapsed, el => el.child(svg("mods/workspace-chrome/plus.svg").size(12)).child("New space there"));
      if (!collapsed && rebuilt) { before += 1; return [head]; }
      const cell = collapsed ? railCell : (el) => el;
      const guidance = !collapsed && login ? [v_flex().px(8).pb(6).gap(3).flex_none()
        .child(div().text_size(11).text_color(t.blocked).child("needs a login: run"))
        .child(h_flex().gap(5).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(login).text_size(11).text_color(t.muted).child(login))
          .child(div().id(`machine-login-copy-${m}`).flex_none().px(5).py(2).rounded(4)
            .text_size(11).text_color(t.foreground).bg(t.raised).cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(login); this.copiedLogin = login; cx.notify(); })
            .child(this.copiedLogin === login ? "Copied" : "Copy")))] : [];
      const items = [cell(head), ...guidance, ...(folded ? [] : mine.length ? mine.map(draw) : [loading(m) ? loadingRow(m) : cell(empty)])];
      const first = folded ? -1 : mine.findIndex(r => r.w.active);
      if (first >= 0) this.activeAt = before + 1 + guidance.length + first;
      before += items.length;
      return items;
    });
  }

  // After the name, once the space has two tabs. On a branch that says something: the repo when
  // it isn't what the name says, then the branch with a git icon. On master or main (nearly every
  // space) the folder (repo) name with a folder icon, so there is always something to read. A
  // branch the name already says (a worktree is named after its branch) is left out. When the row
  // is full, it gives way before the name does (the name is capped at NAME_MAX, not shrunk).
  gitTail(g, tree, name, t, bare) {
    const raw = g.branch ?? "detached";
    const fullName = name.toLowerCase();
    const emoji = EMOJI.exec(name)?.[0];
    const label = emoji ? name.slice(emoji.length).trim().toLowerCase() : fullName;
    const same = (a) => {
      const text = a.toLowerCase();
      return text === fullName || text === label;
    };
    // "feature/login" reads "login": the prefix is noise in a narrow row.
    const short = raw.replace(/^feature\//, "");
    const usual = raw === "master" || raw === "main";
    // `bare`: a lone tab already says what runs here; the repo and branch wait for a second tab.
    const branch = bare || usual || same(raw) || same(short) ? "" : short;
    const repo = bare || tree ? "" : usual || !same(g.name) ? g.name : "";
    const icon = (file) => svg(`mods/workspace-chrome/${file}.svg`).size(11).flex_none().text_color(t.dim);
    if (!repo && !branch) return null;
    return h_flex()
      .flex_initial()
      .min_w(0)
      .gap(5)
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      // A repo name next to a branch is plain text; alone (master/main) it gets the folder icon.
      .when(Boolean(repo) && !branch, (el) => el.child(icon("folder")))
      .when(Boolean(repo), (el) => el.child(div().min_w(0).max_w(REPO_MAX).truncate().child(branch ? `${repo} \u00b7` : repo)))
      .when(Boolean(branch), (el) => el.child(icon("git-branch")).child(div().min_w(0).max_w(BRANCH_MAX).truncate().child(branch)));
  }

  // Git state as counts, after whatever runs in the space: ~changed +untracked ↑ahead ↓behind.
  gitCounts(g, t) {
    if (!(g.changed > 0 || g.untracked > 0 || g.ahead > 0 || g.behind > 0)) return null;
    return h_flex().flex_none().gap(5).items_center().text_size(11.5)
      .when(g.changed > 0, (el) => el.child(div().flex_none().text_color(t.ansi3).tooltip(`${g.changed} changed files`).child(`~${g.changed}`)))
      .when(g.untracked > 0, (el) => el.child(div().flex_none().text_color(t.ansi4).tooltip(`${g.untracked} untracked (files or folders)`).child(`+${g.untracked}`)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().text_color(t.ansi2).child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`\u2193${g.behind}`)));
  }

  // Whether the space has anything to list: several tabs, or a tab with several panes.
  listable(w) {
    const tabs = w.tabs ?? [], ps = this.snapshot ?? [];
    return tabs.length > 1 || tabs.some((tab) => ps.filter((p) => p.tab === tab.id).length > 1);
  }

  // Whether the space's tabs (and panes) are drawn under it. When they aren't (a lone tab, or
  // the tree folded) what runs in the space is shown on its own row instead.
  treeShown(w) {
    return this.listable(w) && !this.unlisted.has(w.id);
  }

  // What runs in a space whose tabs aren't drawn: the program icon and the name of its
  // active tab (the only one, normally), without the tab's position number.
  running(w, t) {
    const tabs = w.tabs ?? [];
    const tab = tabs.find((c) => c.active) ?? tabs[0];
    if (!tab || this.treeShown(w)) return null;
    const ps = (this.snapshot ?? []).filter((p) => p.tab === tab.id);
    const lead = ps.find((p) => p.program?.agent) ?? ps[0];
    const icon = programIcon(lead, ICON, w.active ? t.foreground : t.muted);
    const text = tabLabel(tab, lead).replace(/^\d+ \u00b7 /, "");
    if (!icon && !text) return null;
    // Shrinks (and cuts its text) before the counts or the name would overflow the row.
    return h_flex().flex_auto().min_w(0).overflow_hidden().gap(5).items_center().text_size(11).text_color(t.dim)
      .when(Boolean(icon), (el) => el.child(icon))
      .child(div().min_w(0).truncate().child(text));
  }

  // One cell of a tree guide: "├" and "└" draw a rounded elbow into the row, "│"
  // a line passing by, "" nothing. `off` is where the line sits in the cell.
  guide(kind, off, t) {
    const line = t.input;
    return div().relative().flex_none().w(GUIDE_W).h(TREE_ROW)
      .when(kind === "│" || kind === "├", (el) => el.child(div().absolute().left(off).top(kind === "│" ? 0 : TREE_ROW / 2).bottom(0).w(1.5).bg(line)))
      .when(kind === "├" || kind === "└", (el) => el.child(div().absolute().left(off).top(0).w(GUIDE_W - off - 3).h(TREE_ROW / 2 + 1).border_l(1.5).border_b(1.5).border_color(line).rounded_bl(5)));
  }

  // The space's row with its tabs below it, and the panes of a tab that has
  // several, as one list child (the list scrolls by its direct children).
  row(r, t) {
    const { w, tree } = r;
    const tabs = w.tabs ?? [];
    const ps = this.snapshot ?? [];
    const panesOf = (tab) => ps.filter((p) => p.tab === tab.id);
    // A lone tab with a lone pane says nothing the space row doesn't: no tree, no count.
    const open = this.treeShown(w);
    // Guide lines start left of the avatar (or a worktree's branch icon), to save width.
    const trunk = tree ? 26 : 8;
    const rows = [];
    tabs.forEach((tab, ti) => {
      const lastTab = ti === tabs.length - 1;
      const kids = panesOf(tab).length > 1 ? panesOf(tab) : [];
      const here = w.active && tab.active;
      // As in the tab bar: the tab's first agent, else its first pane (a shell, an editor).
      const lead = panesOf(tab).find((p) => p.program?.agent) ?? panesOf(tab)[0];
      const tabIcon = programIcon(lead, ICON, here ? t.foreground : t.muted);
      // With panes listed, the focused pane carries the highlight, not its tab.
      const tabOn = here && !kids.length;
      rows.push(h_flex().id(`space-tab-${tab.id}`).h(TREE_ROW).flex_none().pl(trunk).pr(8).gap(5).items_center().rounded(5)
        .text_size(11.5).text_color(here ? t.foreground : t.muted).cursor_pointer()
        .when(tabOn, (el) => el.bg(t.selected))
        .when(!tabOn, (el) => el.hover((s) => s.bg(t.hover)))
        .when(tab.settled, (el) => el.opacity(0.6))
        .on_click(() => { run("space.select", { id: w.id }); run("tab.select", { id: tab.id }); })
        .child(h_flex().flex_none().child(this.guide(lastTab ? "└" : "├", 0, t)))
        .when(Boolean(tabIcon), (el) => el.child(tabIcon))
        .child(this.tabName(tabLabel(tab, lead)))
        .when(tab.status === "working" || this.jobs.tab.get(tab.id) === "working", (el) => el.child(spinner(t)))
        .when(tab.status === "blocked" || tab.status === "done", (el) => el.child(div().flex_none().text_size(9).text_color(tone(t, tab.status)).child("\u25cf"))));
      kids.forEach((p, pi) => {
        const on = here && p.focused;
        const paneIcon = programIcon(p, ICON, on ? t.foreground : t.dim);
        rows.push(h_flex().id(`space-pane-${p.pane}`).h(TREE_ROW).flex_none().pl(trunk).pr(8).gap(5).items_center().rounded(5)
          .text_size(11).text_color(on ? t.foreground : t.dim).cursor_pointer()
          .when(on, (el) => el.bg(t.selected))
          .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
          .on_click(() => { run("space.select", { id: w.id }); run("tab.select", { id: tab.id }); run("pane.focus", { pane: p.pane }); })
          .child(h_flex().flex_none().child(this.guide(lastTab ? "" : "│", 0, t)).child(this.guide(pi === kids.length - 1 ? "└" : "├", 4, t)))
          .when(Boolean(paneIcon), (el) => el.child(paneIcon))
          .child(div().flex_1().min_w(0).truncate().child(paneLabel(p)))
          .when(p.status === "working", (el) => el.child(spinner(t)))
          .when(p.status === "blocked" || p.status === "done", (el) => el.child(div().flex_none().text_size(9).text_color(tone(t, p.status)).child("\u25cf"))));
      });
    });
    return v_flex().flex_none().child(this.head(r, t)).children(open ? rows : []);
  }

  // A leading number ("1 cloud", "2 cloud") goes in a fixed-width box with the digits
  // centred: the font's digits differ in width, which pushed the rest of the name
  // sideways from one tab to the next.
  tabName(name) {
    const m = /^(\d{1,2})(\s+)(\S.*)$/.exec(name);
    if (!m) return div().flex_1().min_w(0).truncate().child(name);
    return h_flex().flex_1().min_w(0).child(h_flex().flex_none().w(m[1].length * 7).justify_center().child(m[1]))
      .child(div().flex_1().min_w(0).truncate().child(`\u2009${m[3]}`));
  }

  head({ w, i, g, tree }, t) {
    const on = w.active;
    const fromIndex = this.pressed === null ? -1 : spaces().findIndex(s => s.id === this.pressed);
    const colors = shared("space.colors") ?? {};
    const color = colors[w.id] ?? "ansi6";
    const running = this.running(w, t);
    const counts = g ? this.gitCounts(g, t) : null;
    const tail = g ? this.gitTail(g, tree, w.name, t, (w.tabs ?? []).length < 2) : null;
    // With the tree shown each tab and pane carries its own mark; folded (or lone), the space row sums them up.
    const shown = this.treeShown(w);
    const sum = shown ? (w.status === "working" || this.jobs.space.get(w.id) === "working" ? "working" : null) : spaceStatus(w, this.snapshot ?? [], this.jobs);
    const hasFixed = Boolean(counts) || this.listable(w) || Boolean(sum);
    const fill = color.startsWith("#") ? color : t[color];
    const mk = markKey(w.id);
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(8)
      .h(rowHeight({ tree }))
      .flex_none()
      .justify_center()
      .rounded(ROW_RADIUS)
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(fromIndex < i, line => line.bottom(0))
          .when(fromIndex > i, line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((_e, cx) => {
        const source = spaces().find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.pressed !== null && this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex(s => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) run("space.select", { id: w.id });
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu(w))
      .child(
        h_flex()
          .gap(LIST_GAP)
          .items_center()
          .when(Boolean(tree), el => el.pl(22).child(svg("mods/workspace-chrome/branch.svg").size(11).flex_none().text_color(t.dim)))
          .when(!tree, el => el.child(h_flex().size(16).flex_none().rounded(5).when(Boolean(mk), (b) => b.bg(fill + "2e")).border_1().border_color(fill + "66").items_center().justify_center().text_size(10).font_bold().text_color(fill)
            .tooltip(mk ? `prefix ${mk}` : "No key: prefix M, then a key, marks this space")
            // no key: a small dot in the space's color, so the square isn't an empty outline
            .child(mk ? mk.toUpperCase() : div().size(6).rounded(3).bg(fill + "99"))))
          // a worktree row has no square: its key comes after the branch icon
          .when(Boolean(tree && mk), el => el.child(div().flex_none().text_size(10).font_bold().text_color(fill).child(mk.toUpperCase())))
          .child(div().flex_none().max_w(NAME_MAX).truncate().text_color(t.foreground).child(w.name))
          // Left to right: the git text and what runs here, both right after the name (so the
          // counts' width never moves them). The running text takes the free room itself, so no
          // gap is wasted before the counts; with none, a spacer pushes the counts to the right.
          .when(Boolean(tail), (el) => el.child(tail))
          .when(Boolean(running), (el) => el.child(running))
          .when(hasFixed && !running, (el) => el.child(div().flex_1().min_w(0)))
          // The counts, button and spinner sit in one fixed group at the right, so a gap is paid
          // once for them and none of them can spill into the name (the running text gives way
          // first: it can shrink to nothing).
          .when(hasFixed, (el) => el.child(h_flex().flex_none().gap(6).items_center()
          .when(Boolean(counts), (el) => el.child(counts))
          .when(this.listable(w), (el) => el.child(h_flex().id(`space-count-${w.id}`).flex_none().w(18).justify_center().items_center().rounded(3).text_size(10.5).text_color(t.dim)
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .tooltip(this.unlisted.has(w.id) ? "Show tabs and panes" : "Hide tabs and panes")
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_mouse_up("left", (_e, cx) => {
              cx.stop_propagation();
              this.pressed = null;
              this.over = null;
              this.unlisted.has(w.id) ? this.unlisted.delete(w.id) : this.unlisted.add(w.id);
              try { localStorage.setItem("spaces.tabs.folded", JSON.stringify([...this.unlisted])); } catch {}
              cx.notify();
            })
            .child(String((w.tabs ?? []).length > 1 ? w.tabs.length : (this.snapshot ?? []).filter((p) => p.tab === w.tabs?.[0]?.id).length))))
          .when(sum === "working", (el) => el.child(spinner(t)))
          .when(sum === "blocked" || sum === "done", (el) => el.child(div().flex_none().text_size(9).text_color(tone(t, sum)).child("\u25cf"))))),
      );
  }

  compact({ w, i }, t) {
    return railCell(h_flex()
      .id(`space-${w.id}`)
      .relative()
      .w(RAIL_CELL)
      .h(26)
      .rounded(6)
      .justify_center()
      .items_center()
      .when(w.active, (el) => el.bg(t.selected))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => run("space.select", { id: w.id }))
      .child(div().text_color(w.active ? t.foreground : t.muted).child(markKey(w.id)?.toUpperCase() ?? String(i + 1)))
      .child(div().absolute().right(5).text_color(tone(t, w.status)).child(glyph(w.status))));
  }

  render() {
    const t = theme();
    const collapsed = narrow();
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const sp = spaces();
    const ids = new Set(sp.map(p => p.id));
    const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
    let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = c => Object.values(kept).filter(v => v === c).length;
      kept[p.id] = palette.reduce((best, c) => uses(c) < uses(best) ? c : best);
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    this.jobs = jobStatuses();
    const list = this.grouped(t, collapsed);
    // Bring the active space into view when it, or its place in the list, changes; a row already in view stays put.
    const active = sp.find(p => p.active)?.id;
    if (active !== this.revealed || this.activeAt !== this.revealedAt) {
      this.revealed = active;
      this.revealedAt = this.activeAt;
      if (this.activeAt >= 0) this.scroll.scroll_to_item(this.activeAt);
    }
    const open = collapsed || isOpen();
    return v_flex().size_full().min_h(0).bg(t.chrome).border_t(1).border_color(t.border).text_size(13)
      // Header in the look of the nvim, jobs and pipelines panels: name toggles, the button keeps its click, chevron on the right.
      .child(h_flex().id("space-head").h(HEAD).mx(collapsed ? 0 : 10).px(collapsed ? 0 : 4).gap(6).items_center().rounded(6).flex_none().hover(x => x.bg(t.hover))
        .when(collapsed, el => el.justify_center())
        .when(!collapsed, el => el
          .child(h_flex().id("space-toggle").flex_1().min_w(0).h_full().gap(6).items_center().cursor_pointer()
            .tooltip(open ? "Collapse" : "Expand")
            .on_click((_e, cx) => { setOpen(!open); cx.notify(); })
            .child(div().flex_none().text_size(11.5).text_color(t.muted).child("Spaces"))))
        .when(!collapsed && sp.some(w => this.listable(w)), el => {
          // One button for every space: hide all trees, or show them all once every one is hidden.
          const all = sp.filter(w => this.listable(w));
          const allHidden = all.every(w => this.unlisted.has(w.id));
          return el.child(div().id("space-fold-all").size(20).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
            .tooltip(allHidden ? "Show tabs and panes in all spaces" : "Hide tabs and panes in all spaces")
            .on_click((_e, cx) => {
              // Every space is changed, not only the listable ones: a lone-tab space left out would show its
              // tree as soon as a second tab or pane opens in it.
              if (allHidden) for (const w of sp) this.unlisted.delete(w.id);
              else for (const w of sp) this.unlisted.add(w.id);
              try { localStorage.setItem("spaces.tabs.folded", JSON.stringify([...this.unlisted])); } catch {}
              cx.notify();
            })
            .child(svg(`mods/spaces-tree/${allHidden ? "unfold-all" : "fold-all"}.svg`).size(14).flex_none().text_color(t.dim)));
        })
        .child(div().id("space-new").size(20).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => run("space.new")).child(svg("mods/workspace-chrome/plus.svg").size(14)))
        .when(!collapsed, el => el.child(div().id("space-chevron").h_full().flex_none().flex().items_center().cursor_pointer()
          .on_click((_e, cx) => { setOpen(!open); cx.notify(); })
          .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(8).flex_none().text_color(t.dim)))))
      .when(open, el => el.child(v_flex().flex_1().min_h(0).px(collapsed ? 0 : 8).pb(14).overflow_y_scrollbar().mode("always").track_scroll(this.scroll)
        // A block above (another mod's) growing, or the window resizing, shrinks this list and can push the active space out.
        .on_size_change((_size, cx) => { if (this.activeAt >= 0) { this.scroll.scroll_to_item(this.activeAt); cx.notify(); } })
        .on_mouse_up("left", (_e, cx) => { this.pressed = null; cx.notify(); })
        .children(list)));
  }
}
