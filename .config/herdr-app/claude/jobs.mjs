#!/usr/bin/env node
// Claude Code hook -> jobs mod: a Bash command Claude runs for longer than a threshold is published as `job.*`
// labels on the terminal Claude lives in (`hc label`), the same ones zsh/jobs.zsh and herdr-app-run set, plus
// `job.src=claude`: the mod shows it as a tag and, because it is an agent's own command, lists it although that
// terminal is an agent.
// Usage (stdin = the hook's JSON):  jobs.mjs pre | post | end
//   PreToolUse (Bash)                          -> pre   (after the threshold, in a detached watcher: state working)
//   PostToolUse / PostToolUseFailure (Bash)    -> post  (state done / failed, if it got that far)
//   PermissionDenied (Bash)                    -> post  (state failed: auto mode refused it after `pre` ran. A denial
//                                                        at a permission prompt sends nothing: mods/jobs drops that job
//                                                        once no process of Claude runs it, see lib/jobs.js jobGone)
//   SessionEnd (optional)                      -> end   (removes the job labels: Claude is gone, nothing runs for it)
// Settings (environment): HERDR_APP_JOBS_THRESHOLD seconds before a command counts as a job (5);
// HERDR_APP_JOBS_IGNORE programs that never do; HC_BIN the hc program. Needs node and hc; does nothing outside
// the app (no HC_TERMINAL_ID, or the herdr TUI: HERDR_PANE_ID / HERDR_SOCKET_PATH, as in zsh/jobs.zsh). Commands
// started with run_in_background are skipped: PostToolUse fires at launch.
// Besides the labels of zsh/jobs.zsh it sets `job.tail`, the last part of the command's output (the terminal shows
// Claude's own screen, so the popup cannot read it there), and `job.exit` when the result says it.
// One label set per terminal: with parallel commands the latest one to pass the threshold wins.
import { readFileSync, writeFileSync, rmSync, existsSync, mkdirSync, readdirSync, statSync, lstatSync, chmodSync } from "fs";
import { spawn, spawnSync } from "child_process";

const mode = process.argv[2];
const term = process.env.HC_TERMINAL_ID;
const HC = process.env.HC_BIN || "hc";
const THRESHOLD = Number(process.env.HERDR_APP_JOBS_THRESHOLD) || 5;
const IGNORE = new Set((process.env.HERDR_APP_JOBS_IGNORE ?? "").split(/\s+/).filter(Boolean));
const WRAPPERS = new Set(["sudo", "doas", "command", "builtin", "exec", "nohup", "time", "nice", "env", "caffeinate"]);
const uid = process.getuid?.() ?? 0;
// the state files hold commands and output: a folder of the user's own, private (a shared $TMPDIR only without a runtime dir)
const DIR = process.env.XDG_RUNTIME_DIR ? `${process.env.XDG_RUNTIME_DIR}/herdr-app-claude-jobs` : `${process.env.TMPDIR || "/tmp"}/herdr-app-claude-jobs-${uid}`;
function privateDir() {
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const st = lstatSync(DIR);
  if (!st.isDirectory() || st.uid !== uid) process.exit(0); // not ours (or a link): write nothing there
  chmodSync(DIR, 0o700);
}
// Whether hc set the labels. (spawnSync throws on an argument it cannot pass, a NUL byte for one.)
const label = (...kv) => { try { return spawnSync(HC, ["label", term, ...kv], { stdio: "ignore" }).status === 0; } catch { return false; } };
// Terminal escapes and control characters (all but new line and tab) do not belong in a label.
const clean = (s) => String(s).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\x1b./g, "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
// A command that looks like it prints or carries a secret: its output is not published. Keep in step with SECRET in
// lib/jobs.js (this file cannot import it: it runs in node, not in the app).
const SECRET = /(pass(word|wd)?|secret|token|api[_-]?key|auth(orization)?|bearer|credential|private[_-]?key|\.env\b|\bprintenv\b|^\s*env\s*$|id_(rsa|ed25519)|\.pem\b|\.npmrc|\.netrc|aws_)/i;
const now = () => Math.floor(Date.now() / 1000);

// What the tool result says about the command: the end of its output (TAIL characters) and its exit status.
// PostToolUse has tool_response { stdout, stderr, interrupted }; PostToolUseFailure has `error`, which starts
// "Exit code N" (only there is it an exit status: output that happens to start so is not).
const TAIL = 1500;
function output(input) {
  const r = input.tool_response;
  // a denied command never ran: the reason is all there is to show
  const err = input.hook_event_name === "PermissionDenied" ? `Denied: ${input.reason ?? ""}` : String(input.error ?? "");
  const text = typeof r === "string" ? r : [r?.stdout, r?.stderr].filter(Boolean).join("\n") || err;
  const m = /^Exit code (\d+)/.exec(err);
  const exit = m ? Number(m[1]) : input.hook_event_name === "PostToolUse" && r?.interrupted !== true ? 0 : null;
  return { tail: clean(text).replace(/\s+$/, "").slice(-TAIL), exit };
}

// first real word of the line (no env assignments, options or wrappers), as a label hc accepts
function program(line) {
  const w = line.trim().split(/\s+/);
  while (w.length && (/^\w+=/.test(w[0]) || w[0].startsWith("-") || WRAPPERS.has(w[0]))) w.shift();
  const p = (w[0] ?? "shell").split("/").pop().toLowerCase().replace(/[^a-z0-9_-]/g, "-");
  return /^[a-z]/.test(p) ? p.slice(0, 32) : "shell";
}

// watcher: started by `pre`, it only sets the labels if the command is still running after the threshold.
// `post` may run while it is labelling, or even all of it: so post leaves its final labels in `<file>.final` (before it
// labels and removes the state file) and the watcher applies them after its own and removes the file, so a finished
// job is never left as working. (A `.final` that nobody picks up is swept with the other old files.)
if (mode === "watch") { // (only ever started by `pre`, which already passed the app check below)
  const [file] = process.argv.slice(3);
  await new Promise((r) => setTimeout(r, THRESHOLD * 1000));
  const final = `${file}.final`;
  if (!existsSync(file)) { rmSync(final, { force: true }); process.exit(0); }
  let j;
  // the marker says "labelled as working" to post; a file of its own, as rewriting the state file could be read half done
  try { j = JSON.parse(readFileSync(file, "utf8")); writeFileSync(`${file}.marked`, ""); } catch { process.exit(0); }
  // job.end and job.until of an earlier job on this terminal must not show on this one
  label(`job=${j.name}`, `job.cmd=${j.cmd}`, `job.start=${j.start}`, "job.state=working", "job.src=claude", `job.cwd=${j.cwd}`, "job.end=", "job.until=", "job.exit=", "job.tail=");
  if (existsSync(final)) {
    try { label(...JSON.parse(readFileSync(final, "utf8"))); } catch {}
    rmSync(final, { force: true });
  }
  writeFileSync(`${file}.idle`, ""); // the watcher is done: post need not leave anything for it
  process.exit(0);
}

// the end of a session: what Claude left on the terminal (a command that never reported back) goes
if (mode === "end" && term && !process.env.HERDR_PANE_ID && !process.env.HERDR_SOCKET_PATH) {
  label(...["job", "job.cmd", "job.start", "job.end", "job.state", "job.until", "job.src", "job.cwd", "job.exit", "job.tail"].map((k) => `${k}=`));
  process.exit(0);
}

if (!term || process.env.HERDR_PANE_ID || process.env.HERDR_SOCKET_PATH || !["pre", "post"].includes(mode)) process.exit(0);
let input = {};
try { input = JSON.parse(readFileSync(0, "utf8")); } catch { process.exit(0); }
if (input.tool_name !== "Bash" || input.tool_input?.run_in_background || !input.tool_use_id) process.exit(0);
const cmd = clean(input.tool_input?.command ?? "");
const name = program(cmd);
if (IGNORE.has(name)) process.exit(0);
privateDir();
const file = `${DIR}/${term.replace(/[^\w-]/g, "_")}-${input.tool_use_id.replace(/[^\w-]/g, "")}`; // (a remote terminal is "machine/t1")

// state files of commands whose post hook never came (a killed session) are removed after a day
function sweep() {
  try {
    for (const f of readdirSync(DIR)) {
      const p = `${DIR}/${f}`;
      if (Date.now() - statSync(p).mtimeMs > 86400 * 1000) rmSync(p, { force: true });
    }
  } catch {}
}

if (mode === "pre") {
  sweep();
  const j = { name, cmd: cmd.slice(0, 4000), start: now(), cwd: String(input.cwd ?? process.cwd()) };
  writeFileSync(file, JSON.stringify(j), { mode: 0o600 });
  const w = spawn(process.execPath, [process.argv[1], "watch", file], { detached: true, stdio: "ignore", env: process.env });
  w.unref();
} else if (existsSync(file)) {
  let j = null;
  try { j = JSON.parse(readFileSync(file, "utf8")); } catch {} // a broken state file is only removed
  const end = now();
  // quick commands never got labels; a slow one leaves done/failed until the mod sees you look at the terminal
  if (j && (end - j.start >= THRESHOLD || existsSync(`${file}.marked`))) {
    const failed = ["PostToolUseFailure", "PermissionDenied"].includes(input.hook_event_name) || input.tool_response?.interrupted === true;
    const out = output(input);
    const tail = SECRET.test(j.cmd) ? "" : out.tail;
    const args = [`job=${j.name}`, `job.cmd=${j.cmd}`, `job.start=${j.start}`, `job.end=${end}`, `job.state=${failed ? "failed" : "done"}`, "job.src=claude", `job.cwd=${j.cwd}`, "job.until=", `job.exit=${out.exit ?? ""}`, `job.tail=${tail}`];
    if (!existsSync(`${file}.idle`)) writeFileSync(`${file}.final`, JSON.stringify(args), { mode: 0o600 }); // for a watcher still labelling (it removes it)
    // never leave the job working because of its output: without the tail, the state is still set
    if (!label(...args)) label(...args.filter((a) => !a.startsWith("job.tail=")));
  }
  rmSync(file, { force: true });
  for (const ext of ["marked", "idle"]) rmSync(`${file}.${ext}`, { force: true });
}
