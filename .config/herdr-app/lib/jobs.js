// The jobs of the app: what the sidebar's jobs mod and the jobs popup both list. Source in lib/; a mod imports its
// copy `./shared-jobs.js` (see mods/README.md, "Shared code"). Unlike the other libs it keeps module state (jobSeen,
// the history's cache and write queue): each mod's copy has its own, and only the sidebar's jobs mod records.
//
// Nothing is watched: zsh/jobs.zsh, herdr-app-run's tabs and claude/jobs-plugin/jobs.mjs publish a job as labels on its
// terminal (`hc label`), and jobs() lists the terminals that carry them:
//   job (program) · job.cmd · job.start and job.end (epoch seconds) · job.state (working | done | failed)
//   job.until (epoch seconds when a linger closes the tab)
//   job.cwd (optional) the folder it started in; without it the terminal's folder now
//   job.exit (optional) its exit status, once it is over
//   job.tail (optional) the end of its output, for a job whose terminal does not show it (claude/jobs-plugin/jobs.mjs); the others
//   are read from the terminal (readOutput). An agent job never has its output read from the terminal.
//   job.src (optional) who ran it: shell (zsh/jobs.zsh), run (herdr-app-run), claude (claude/jobs-plugin/jobs.mjs). Shown as a
//   tag; SRC is the table (an unknown value shows as it is). One with agent: true is the agent's own command,
//   listed although its terminal is an agent.
// A terminal whose program reports a status is an agent and never a job (except those).
import { terminals, shared, setShared, hc, exec, readTextFile, writeTextFile, checking } from "herdr";
import { qualify, dur, nowSec } from "./shared-util.js";

export const JOB_KEYS = ["job", "job.cmd", "job.start", "job.end", "job.state", "job.until", "job.src", "job.cwd", "job.exit", "job.tail"];
// job.src -> tag text, a longer name and a hue (a name of lib/theme.js tone()); agent: true = a command of the agent
// whose terminal it is on; notify: a finished job is announced; restart: it can be run again by typing its command
// into its own terminal, which is a shell prompt once the job is over (and the command goes to the history);
// history: a finished job's command is kept in the history; ownsTab: the terminal it ran in is one you opened
// for it, so the popup may close that tab; wrapper: a wrapper runs the command and writes the job's final labels
// itself (a herdr-run tab), so signalling goes to the command, not the wrapper; comm: the agent's program name
export const SRC = {
  shell: { tag: "zsh", name: "typed in a shell", hue: "blue", notify: true, restart: true, history: true, ownsTab: true },
  run: { tag: "run", name: "herdr-run", hue: "purple", notify: true, restart: true, history: true, ownsTab: true, wrapper: true },
  claude: { tag: "claude", name: "run by Claude", hue: "amber", agent: true, comm: "claude", history: true },
};
// Claude's own commands as jobs (claude/jobs-plugin/jobs.mjs): with false a job labelled job.src=claude is ignored
// (the hook, installed by default, still sends them; see bin/herdr-app-claude). True needs the hook, installed with
// herdr-app-claude install (on by default; HERDR_APP_CLAUDE_JOBS=0 opts out). The hook stays installed with this false:
// mods/annotate shows the command that is running from the same labels.
export const CLAUDE_JOBS = false;
export const RANK = { working: 0, failed: 1, done: 2 };

// Timers move in steps of this many seconds, counted from the job's own start, so they read 5s, 10s, 15s...
export const STEP = 5;

// First sight of a job that has no start label, so its timer advances.
const jobSeen = {};
// the extra arguments of bin/herdr-app-jobs for a job: how to find its process (see SRC: wrapper, comm) and which run
export const processArgs = (j) => [
  ...(SRC[j.src]?.agent ? ["--agent", SRC[j.src].comm ?? j.src] : SRC[j.src]?.wrapper ? ["--wrapper"] : []),
  "--start", String(Math.floor(j.start)),
];

// A finished job is dropped this many seconds after it ended, unless you looked at its terminal before.
export const DISPOSE_AFTER = 300;
// A finished command of an agent (Claude's) stays visible this many seconds, then it is hidden: it is in the history.
export const AGENT_LINGER = 10;
export const isFinished = (j) => j.state !== "working";
// The job a terminal's labels describe has this identity for as long as it is the same run.
export const jobKey = (j) => `${j.address}:${j.start}`;
// A command on one line, for a row: new lines shown as a mark.
export const oneLine = (cmd) => cmd.replace(/\s*\n\s*/g, " ↵ ");

// A job as an agent's status, so a panel can show both with one set of marks: working stays, failed needs you
// (blocked), finished is done.
export const jobStatus = (j) => (j.state === "working" ? "working" : j.state === "failed" ? "blocked" : "done");
const STATUS_RANK = { working: 3, blocked: 2, done: 1 };
// The most urgent of some statuses (agent or job ones): working, then blocked, then done; null when none counts.
export const topStatus = (list) =>
  list.reduce((top, s) => ((STATUS_RANK[s] ?? 0) > (STATUS_RANK[top] ?? 0) ? s : top), null);
// One status per place: a Map from the job's `space` or `tab` id to topStatus of its jobs (listJobs() unless given).
export function jobStatusBy(key, list = listJobs()) {
  const by = new Map();
  for (const j of list) if (j[key]) by.set(j[key], topStatus([by.get(j[key]) ?? null, jobStatus(j)]));
  return by;
}

// Every job, running first, then failed, then done; oldest first within a state. A finished one older than
// DISPOSE_AFTER, and a finished command of an agent (Claude's: it shows while it runs and AGENT_LINGER seconds longer,
// then it is in the history), are only in the list with { all: true } (the sidebar mod, which records and removes them).
export function listJobs({ all = false } = {}) {
  const out = [];
  for (const t of terminals()) {
    const l = t.labels ?? {};
    if (!l.job || t.state !== "live") continue;
    if (!CLAUDE_JOBS && l["job.src"] === "claude") continue;
    if ((t.reported || t.status) && !SRC[l["job.src"]]?.agent) continue; // an agent (claude, codex, ...) is in the agents panel, not a job
    const start = Number(l["job.start"]) || (jobSeen[t.address] ??= nowSec());
    let end = Number(l["job.end"]) || null;
    let exit = l["job.exit"] === undefined || l["job.exit"] === "" ? null : Number(l["job.exit"]);
    let until = Number(l["job.until"]) || null, tail = l["job.tail"] ?? "";
    // An end before the start is a previous run's (a kept run tab, then a command typed there: the working labels do
    // not clear it), and so are its exit status, tail and linger: this run has none of them yet.
    if (end !== null && end < start) { end = exit = until = null; tail = ""; }
    let state = RANK[l["job.state"]] !== undefined ? l["job.state"] : "working";
    // A "working" label that arrives after the final one (a watcher that was just labelling when the command ended)
    // cannot bring a finished job back: the final labels carry job.end, the working ones do not set it.
    if (state === "working" && end !== null) state = exit !== null && exit !== 0 ? "failed" : "done";
    const expired = state !== "working" && end !== null && nowSec() - end > DISPOSE_AFTER;
    const hidden = state !== "working" && Boolean(SRC[l["job.src"]]?.agent) && (end === null || nowSec() - end >= AGENT_LINGER);
    if ((expired || hidden) && !all) continue;
    const cmd = l["job.cmd"] ?? "";
    out.push({
      address: t.address, src: l["job.src"] ?? "", name: l.job, cmd, line: oneLine(cmd), state, expired, hidden,
      start, end, until,
      space: qualify(t.address, l["herdr.space"]), tab: qualify(t.address, l["herdr.tab"]),
      where: l.where ?? "", cwd: l["job.cwd"] || t.cwd || "",
      exit, tail, agentStatus: typeof t.status === "string" ? t.status : "",
    });
  }
  for (const a of Object.keys(jobSeen)) if (!out.some((j) => j.address === a)) delete jobSeen[a]; // a new job gets its own first sight
  return out.sort((a, b) => RANK[a.state] - RANK[b.state] || a.start - b.start);
}

// working: the time so far; done/failed: how long it took; a linger: the time left before the tab closes
export function jobClock(j) {
  const now = nowSec();
  if (j.state === "working") return `🕐${dur(Math.floor((now - j.start) / STEP) * STEP)}`;
  if (j.until && j.until > now) return `⏳${dur(Math.ceil((j.until - now) / STEP) * STEP)}`;
  return `${j.state === "failed" ? "✗" : "✓"} ${dur((j.end ?? now) - j.start)}`;
}

// ---- Output. A job's terminal shows its output (zsh and herdr-run: `hc read` gives the screen and the history above
// it); the end of it is what a card shows. A job that carries `job.tail` has no output on its terminal (Claude's
// commands: the terminal shows Claude), so the label is used.
const OUTPUT_LINES = 15; // what a card shows
const READ_LINES = 300; // history read above the screen, to find where the command started
// A line that looks like a shell prompt: a prompt character of its own at the end ("~/src ❯", "❯", "$"), or a
// "user@host:~/dir$" / "~/dir#" with a path-like word in front. Not "Total 100%": the character sticks to a number.
const PROMPT_LINE = /(^|\s)[$%#>❯»➜λ]\s*$|[@:\/~]\S*[$#]\s*$/;
const looksPrompt = (l) => PROMPT_LINE.test(l) && !/\d\s+%\s*$/.test(l); // "CPU 45 %" is output
// a line that is a prompt followed by the command: the command at its end, with a space or a prompt character before it
const echoesCommand = (l, cmd) => l.endsWith(cmd) && (l.length === cmd.length || /[\s$%#>❯»➜λ]$/.test(l.slice(0, l.length - cmd.length)));
const OUTPUT_LINE_MAX = 2000; // a longer line (minified JSON, a progress bar's whole history) is cut

// The output of a command out of the text of its terminal (or a tail label): from the line after the last one that ends
// with the command's first line (a prompt followed by the command; else, for a command of 12 characters or more, that
// shows it), without blank lines at the ends and, for a finished job, without the prompt that follows it. A line a
// program rewrote with carriage returns (a progress bar) keeps its last state. A guess: a prompt that takes several
// lines leaves its first lines in, and a terminal that was cleared has no start (all of it is output then).
export function outputTail(text, cmd, finished, max = OUTPUT_LINES) {
  const lines = String(text).split("\n").map((l) => {
    const last = l.replace(/\r+$/, "").split("\r").pop().replace(/\s+$/, "");
    return last.length > OUTPUT_LINE_MAX ? `${last.slice(0, OUTPUT_LINE_MAX)}…` : last;
  });
  const first = (cmd ?? "").split("\n")[0].trim();
  let from = 0;
  if (first) {
    let at = -1;
    for (let i = lines.length - 1; i >= 0 && at < 0; i--) if (echoesCommand(lines[i], first)) at = i;
    if (at < 0 && first.length >= 12) for (let i = lines.length - 1; i >= 0 && at < 0; i--) if (lines[i].includes(first)) at = i;
    if (at >= 0) from = at + 1;
  }
  const out = lines.slice(from);
  const trim = () => { while (out.length && !out[out.length - 1].trim()) out.pop(); };
  trim();
  if (finished && out.length && looksPrompt(out[out.length - 1])) out.pop();
  trim();
  while (out.length && !out[0].trim()) out.shift();
  return out.slice(-max);
}

// The output of a job, as lines: from its label, else read from its terminal (a promise; null when it can't be read).
export async function readOutput(j, max = OUTPUT_LINES) {
  // an agent's command: the label has it, even when it is empty; the terminal shows the agent, not the command
  if (SRC[j.src]?.agent) return outputTail(j.tail, "", false, max);
  const r = await hc(["read", j.address, "--lines", String(READ_LINES)]).catch(() => null);
  return r && !r.code ? outputTail(r.stdout, j.cmd, isFinished(j), max) : null;
}

// Is the terminal at its shell prompt, nothing running in it (bin/herdr-app-jobs idle)? null when that can't be told
// (a failure of the script, not "busy"). Typing into it, closing its tab, or keeping a job "running" there only
// makes sense when it is busy.
const JOBS_SH = 'exec "${HERDR_APP_JOBS:-${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}/bin/herdr-app-jobs}" "$@"';
export const appJobs = (args) => exec("sh", ["-c", JOBS_SH, "sh", ...args], { timeout: 8000 });
export async function terminalIdle(address) {
  try {
    const r = await appJobs(["idle", address]);
    return r.code === 0 ? true : r.code === 1 && !r.stderr ? false : null;
  } catch { return null; }
}

// Does nothing run the job any more? null when that can't be told. An agent's command (Claude's) on this computer: no
// process of the agent started since the job did (bin/herdr-app-jobs target exits 3), as its terminal never goes back
// to a shell prompt; a command the agent was denied, or one it stopped, never reports its end. Any other job (and an
// agent's on a connected machine, whose pids are not ours): its terminal is at its shell prompt. An agent that waits
// for you (blocked: its permission prompt) has not started the command yet, so it can't be told then.
export async function jobGone(j) {
  if (!SRC[j.src]?.agent || j.address.includes("/")) return terminalIdle(j.address);
  if (j.agentStatus === "blocked") return null;
  try {
    const r = await appJobs(["target", j.address, ...processArgs(j)]);
    return r.code === 0 ? false : r.code === 3 ? true : null;
  } catch { return null; }
}

// Whether a job can be run again from here: its source allows it, it is over and its terminal is not counting down
// to closing (a key typed then would close it).
export const canRestart = (j) => Boolean(SRC[j.src]?.restart) && isFinished(j) && !(j.until && j.until > nowSec());

// Finds the jobs that finished since the last call. The first call finds none: what is already finished then did
// so before this mod started, and nobody needs to hear about it.
export class JobTracker {
  constructor() { this.seen = null; }
  update(list) {
    const done = list.filter(isFinished);
    const fresh = this.seen ? done.filter((j) => !this.seen.has(jobKey(j))) : [];
    this.seen = new Set(done.map(jobKey));
    return fresh;
  }
}

// ---- History: the commands of finished jobs (of every source that says `history` in SRC), newest first, with their exit
// status and the end of their output; a history entry can be run again in a new tab.
// It lives in a file of its own, never in the app's folder (which can end up in the dotfiles repo): the user's runtime
// folder ($XDG_RUNTIME_DIR, a RAM disk, private to the user; else a private folder in $TMPDIR), so it is gone after a
// reboot and costs the SSD nothing. One mod records (the sidebar's), writing the file when a job has finished that is
// not in it yet (a few times an hour); the others only read it (refreshHistory). A write is guarded by the text that
// was read, so two writers cannot overwrite each other.
const HISTORY_KEEP = 60; // runs kept in the file
export const HISTORY_SHOWN = 30; // commands shown (a command once per folder)
// both folders are made private and must be ours and no links (a shared $TMPDIR is the risk when there is no runtime dir)
const HISTORY_DIR_SH = 'b="${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}/herdr-app-$(id -u)}"; d="$b/herdr-app"; [ ! -L "$b" ] && mkdir -p -m 700 "$b" && [ -O "$b" ] && [ ! -L "$d" ] && mkdir -p -m 700 "$d" && ' +
  '[ -O "$d" ] && chmod 700 "$b" "$d" && printf %s "$d/jobs-history.json"';
let histFile = null; // the file's path, once known
let fileEntries = []; // the entries as last read from, or written to, the file
let loaded = false;
let writes = Promise.resolve(); // writes go one after the other

async function historyPath() {
  if (!histFile) {
    const r = await exec("sh", ["-c", HISTORY_DIR_SH]);
    if (r.code || !r.stdout.trim()) throw new Error(`no folder for the history: ${r.stderr.slice(0, 120)}`);
    histFile = r.stdout.trim();
  }
  return histFile;
}
// the file's text and its entries (null text: there is no file; a broken file counts as empty)
async function readHistory() {
  const text = await readTextFile(await historyPath());
  let entries = [];
  try {
    const j = text ? JSON.parse(text) : [];
    if (Array.isArray(j)) {
      entries = j.filter((e) => e && typeof e === "object" && typeof e.key === "string" && typeof e.cmd === "string")
        .map((e) => (Array.isArray(e.out) && e.out.every((x) => typeof x === "string") ? e : { ...e, out: [] })); // out: lines of text, or none
    }
  } catch {}
  return { text, entries };
}

// Reads the file (any mod that shows the history calls this now and then).
export async function refreshHistory() {
  if (checking()) return;
  try { fileEntries = (await readHistory()).entries; loaded = true; } catch {}
}

// The recording mod calls this once: reads the file, and moves what an earlier version kept in the app's shared state
// (saved in the app's folder, where it does not belong) into the file.
export async function initHistory() {
  await refreshHistory();
  const old = shared("jobs.history");
  if (Array.isArray(old) && loaded) {
    if (await addHistory(old.filter((e) => e && typeof e.key === "string" && typeof e.cmd === "string"))) setShared("jobs.history", null);
  }
}

// Adds entries (newest first) to the file: reads it, puts the new ones in front, writes it back. If another writer got
// in between, the guarded write is refused and this is tried once more. Resolves to whether it was written.
function addHistory(entries) {
  writes = writes.then(async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { text, entries: now } = await readHistory();
        const have = new Set(now.map((e) => e.key));
        const merged = [...entries.filter((e) => !have.has(e.key)), ...now].slice(0, HISTORY_KEEP);
        await writeTextFile(await historyPath(), JSON.stringify(merged), text);
        fileEntries = merged;
        return true;
      } catch {}
    }
    return false;
  });
  return writes;
}

// A command that looks like it carries a secret is not kept in the history. A guess, not a guarantee: it catches the
// usual words and `NAME=value` assignments of names that sound secret.
const SECRET = /(pass(word|wd)?|secret|token|api[_-]?key|auth(orization)?|bearer|credential|private[_-]?key|\.env\b|\bprintenv\b|^\s*env\s*$|id_(rsa|ed25519)|\.pem\b|\.npmrc|\.netrc|aws_)/i;
export const looksSecret = (cmd) => SECRET.test(cmd);

// What an entry keeps of the output: the last lines, cut short (output can hold anything).
const HISTORY_OUT_LINES = 10, HISTORY_OUT_LINE = 200, HISTORY_OUT_CHARS = 1000;
function packOutput(lines) {
  const out = [];
  let size = 0;
  for (const l of (lines ?? []).slice(-HISTORY_OUT_LINES).reverse()) {
    const cut = l.length > HISTORY_OUT_LINE ? `${l.slice(0, HISTORY_OUT_LINE)}…` : l;
    if (size + cut.length > HISTORY_OUT_CHARS) break;
    size += cut.length;
    out.unshift(cut);
  }
  return out;
}

// Adds the finished jobs of `list` that are not in the history yet, with the end of their output and exit status, read
// once now (a no-op, and no read or write, when there is none). One write for all the jobs of a call.
const recording = new Set(); // jobs whose output is being read or whose entry is being written
const failedAt = new Map(); // job key -> when its entry could not be written: tried again after RETRY_AFTER seconds
const RETRY_AFTER = 30;
// Does a finished job go into the history? (its source says so, it has a command, and the command is no secret)
const wantsHistory = (j) => isFinished(j) && Boolean(SRC[j.src]?.history) && Boolean(j.cmd.trim()) && !looksSecret(j.cmd);
// Is a finished job's history business over: it is in the file, or it never will be (a source without history, a
// secret). The sidebar mod drops a finished agent job only then, so the job cannot vanish before it is recorded.
export const historySettled = (j) => loaded && (!wantsHistory(j) || fileEntries.some((e) => e.key === jobKey(j))) && !recording.has(jobKey(j));
export function recordHistory(list) {
  if (!loaded) return; // the file has not been read yet: the next call does it
  for (const k of failedAt.keys()) if (!list.some((j) => jobKey(j) === k)) failedAt.delete(k); // gone from the list
  const known = new Set(fileEntries.map((e) => e.key));
  const add = list.filter((j) => wantsHistory(j) && !known.has(jobKey(j)) && !recording.has(jobKey(j)) && !(failedAt.get(jobKey(j)) > nowSec() - RETRY_AFTER));
  if (!add.length) return;
  for (const j of add) recording.add(jobKey(j));
  Promise.all(add.map(async (j) => ({ j, out: await readOutput(j, HISTORY_OUT_LINES).catch(() => null) })))
    .then(async (got) => {
      const ok = await addHistory(got.sort((a, b) => (b.j.end ?? b.j.start) - (a.j.end ?? a.j.start))
        .map(({ j, out }) => ({ key: jobKey(j), name: j.name, cmd: j.cmd, src: j.src, state: j.state, exit: j.exit, start: j.start, end: j.end, cwd: j.cwd, out: packOutput(out) })));
      if (!ok) for (const j of add) failedAt.set(jobKey(j), nowSec()); // not every tick: the file may be unwritable
    })
    .finally(() => { for (const j of add) recording.delete(jobKey(j)); });
}

// The history for display: newest first, a command that ran in the same folder several times only once.
export function history() {
  const seen = new Set();
  const out = [];
  for (const e of fileEntries) {
    const id = `${e.cwd}\0${e.cmd}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ ...e, line: oneLine(e.cmd) });
    if (out.length >= HISTORY_SHOWN) break;
  }
  return out;
}
