// The commands you typed in a folder, from atuin's history (every command, however short, unlike the jobs of
// lib/jobs.js). Source in lib/; a mod imports its copy `./shared-shell-history.js` (see mods/README.md, "Shared
// code"). Only defines functions.
//
// shellHistory({ dir, since, limit, max, on }) -> { items, error }
//   dir    the folder: commands that ran there or below it. atuin's "workspace" filter is run in it (the git repo
//          around it, else that folder and below), then cut to `dir` and below
//   since  epoch seconds: only commands that started at or after it (null: all)
//   limit  how many runs atuin returns before the cut (the newest, every run: atuin's own dedup works on the whole
//          workspace, so a command run later in another folder of the repo would hide the run in `dir`)
//   max    how many commands are kept after the cut; `on` a machine (exec's), null for this one
//   items  newest first, each command once (its newest run in `dir`): { key, name, cmd, line, cwd, exit, state,
//          start, took }
//          state is done or failed (non-zero, except 130 for Ctrl-C), as for a job; exit is null (and state done)
//          when atuin has none yet; took is atuin's text ("1s")
//   error  why there is no list (atuin missing or failing), else null
// atuin: $ATUIN_BIN, else PATH, else ~/.atuin/bin/atuin. It refuses to run without $ATUIN_SESSION, which only its
// shell hook sets, so a placeholder is given (no session filter is used). Commands its `history_filter` drops are
// not there; commands made only of SKIP programs (moving around, listing) and commands that look secret
// (lib/jobs.js) are left out.
// One call takes ~25 ms for 5000 runs of 40k entries: fine when a popup opens or every few seconds, not on every frame.
import { exec } from "herdr";
import { looksSecret, oneLine } from "./shared-jobs.js";

const ATUIN_SH = 'a=${ATUIN_BIN:-}; [ -n "$a" ] || a=$(command -v atuin 2>/dev/null) || a="$HOME/.atuin/bin/atuin"; ' +
  '[ -x "$a" ] || { echo "atuin not found (set ATUIN_BIN)" >&2; exit 127; }; ' +
  'ATUIN_SESSION=${ATUIN_SESSION:-herdr-app} exec "$a" search --filter-mode workspace --include-duplicates --print0 ' +
  '--format "{time}\t{exit}\t{duration}\t{directory}\t{command}" "$@"';

// first words that are no command worth running again
export const SKIP = new Set(["cd", "z", "zi", "pushd", "popd", "ls", "ll", "la", "l", "eza", "pwd", "clear", "exit", "history"]);
// Interactive programs (the list of JOBS_IGNORE in bin/herdr-app-run: keep in step). Not worth running again when
// started bare (`lazygit`, `btop`); `python manage.py migrate` or `ssh host cmd` are commands, so they stay.
const INTERACTIVE = new Set((
  "nvim vim vi emacs nano less more man ssh mosh tmux screen zellij htop top btop lazygit lazydocker " +
  "tig fzf yazi ranger broot k9s herdr claude zsh bash sh fish dash su python python3 node psql mysql " +
  "sqlite3 codex gemini opencode amp copilot crush pi cursor goose helix hx bottom btm nnn lf gitui " +
  "lnav"
).split(" "));
// `..`, `...`, `../` and so on: autocd, as little a command as `cd`
const isDots = (p) => /^\.{2,}\/?$/.test(p);
const WRAPPERS = new Set(["sudo", "doas", "command", "builtin", "exec", "nohup", "time", "nice", "env"]);

// The program of a command line: its first word that is no assignment, option or wrapper ("sudo -E make" -> make).
export function programOf(cmd) {
  for (const w of cmd.trim().split(/\s+/)) {
    if (isDots(w)) return w;
    if (w.includes("=") || w.startsWith("-") || WRAPPERS.has(w)) continue;
    return w.split("/").pop() || "shell";
  }
  return "shell";
}

// "2026-12-02 11:30:10" in local time (atuin's default) -> epoch seconds
const pad = (n) => String(n).padStart(2, "0");
const parseTime = (s) => {
  const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)/.exec(s);
  return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() / 1000 : NaN;
};
const formatTime = (sec) => {
  const d = new Date(sec * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};
// a/b is inside a, a/bc is not
const within = (path, dir) => path === dir || path.startsWith(dir.endsWith("/") ? dir : `${dir}/`);

export async function shellHistory({ dir, since = null, limit = 2000, max = 300, on = null } = {}) {
  if (!dir) return { items: [], error: "no folder" };
  const args = ["--limit", String(limit), ...(since ? ["--after", formatTime(since)] : [])];
  let r;
  try { r = await exec("sh", ["-c", ATUIN_SH, "sh", ...args], { cwd: dir, on, timeout: 8000 }); }
  catch (e) { return { items: [], error: String(e?.message ?? e).slice(0, 200) }; }
  // atuin exits 1 without a word when nothing matches
  if (r.code && (r.stderr.trim() || r.stdout.trim())) return { items: [], error: (r.stderr.trim() || `atuin exited ${r.code}`).slice(0, 200) };
  const items = [];
  const seen = new Set();
  // atuin prints the newest `limit` runs oldest first: the newest run of each command is the last one
  for (const rec of r.stdout.split("\0").reverse()) {
    const [time, exit, took, cwd, ...rest] = rec.replace(/^\n/, "").split("\t");
    const cmd = rest.join("\t").replace(/\n$/, "");
    const start = parseTime(time ?? "");
    if (!cmd.trim() || !cwd || Number.isNaN(start) || !within(cwd, dir) || seen.has(cmd)) continue;
    seen.add(cmd);
    // `cd app && make` is worth running again, `cd a; ls` is not: kept when one of its parts is no SKIP program,
    // and named after the first such part
    const name = cmd.split(/&&|\|\||[;|]/).filter((p) => p.trim()).map((part) => {
      const p = programOf(part);
      const bare = part.trim().split(/\s+/).length === 1;
      return SKIP.has(p) || isDots(p) || (INTERACTIVE.has(p) && bare) ? null : p;
    }).find(Boolean);
    if (!name || looksSecret(cmd)) continue;
    // -1: not over yet, or its shell went away first (atuin writes the exit at the next prompt)
    const code = exit === "" || exit === "-1" ? null : Number(exit);
    items.push({
      key: `atuin:${start}:${cwd}:${cmd}`, name, cmd, line: oneLine(cmd), cwd, start, took: code === null ? "" : took ?? "",
      exit: Number.isFinite(code) ? code : null, state: code && code !== 130 ? "failed" : "done",
    });
  }
  return { items: items.sort((a, b) => b.start - a.start).slice(0, max), error: null };
}
