#!/usr/bin/env node
// Claude Code hook -> mods/annotate: at the end of every turn (Stop) the final answer is added to a small file for
// the terminal Claude lives in, which the annotate mod reads (on this machine or, through `exec --on`, from another).
// Usage (stdin = the hook's JSON):  answers.mjs [prompt|step|end]
// With `prompt` (UserPromptSubmit) it only remembers the prompt; the next Stop stores it with the answer. With `step`
// (PostToolUse / PostToolUseFailure of Bash and the file edits) it appends the command or the diff to <terminal>.steps,
// one JSON line each (an append, so tool calls that end at once do not lose each other); the next Stop moves them into
// the answer, a prompt drops what is left. With `end` (SessionEnd) it deletes the terminal's files, so a later session
// on the same terminal id does not show these.
// File: <runtime dir>/herdr-app-answers-<uid>/<terminal>.json = { session, next, prompt?, promptAt?, answers: [{ n, at,
// text, prompt?, steps? }] }, where a step is { t: "bash", cmd, desc?, ok, bg? } (bg: sent to the background, still running),
// { t: "edit", path, add, del, diff?, created?, cut? } (also for the files a command changed; diff: the unified hunks,
// "@@ ... @@" and " ", "-", "+" lines) or { t: "more", count, what? } (steps, or with `what` changed files, not kept).
// `prompt` + `promptAt` (ms) exist while a turn runs (set by `prompt`, removed by the Stop that ends it); with the
// <terminal>.steps lines so far they are what the mod draws as the live turn. No command output is kept. Answers are
// oldest first, the last KEEP kept, reset when the session changes. The runtime dir is $XDG_RUNTIME_DIR, else /run/user/<uid>, when that is a folder (both are in RAM), else $TMPDIR or /tmp (which may be a
// disk: the file is private, 0600 in a 0700 folder, but holds your prompts, answers, commands and diffs); mods/annotate
// builds the same path.
// The text is the hook's `last_assistant_message`, else the last assistant message with text in the transcript.
// Does nothing outside the app (no HC_TERMINAL_ID: hooks.json also checks it). Needs node.
import { appendFileSync, closeSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, chmodSync, statSync, unlinkSync, writeFileSync } from "fs";

const KEEP = 20;
const PROMPT_MAX = 4000; // characters of a prompt kept (the file is private, but stays small)
const promptMode = process.argv[2] === "prompt", endMode = process.argv[2] === "end", stepMode = process.argv[2] === "step";
// Steps are capped so the file stays quick to rewrite and to read through `exec`: a command, a diff, and all of a turn.
const CMD_MAX = 2000, DIFF_MAX = 6000, STEPS_MAX = 30000, STEPS_COUNT = 200;
const TEXT_MAX = 200000; // characters of one answer kept: all of them are re-read and written on every turn
const TAIL = 2 * 1024 * 1024; // how much of the transcript's end is searched when the hook has no message
const term = process.env.HC_TERMINAL_ID;
if (!term) process.exit(0);

let input = {};
try { input = JSON.parse(readFileSync(0, "utf8")); } catch { /* no JSON: the transcript may still help */ }

// A file's hunks as an edit step (see the file shape above): `lines` are unified-diff lines, hunk headers included.
function editStep(file, cwd, lines, created = false) {
  const path = cwd && file.startsWith(`${cwd}/`) ? file.slice(cwd.length + 1) : file;
  const step = { t: "edit", path, add: 0, del: 0, ...(created ? { created } : {}) };
  for (const l of lines) { if (l[0] === "+") step.add++; else if (l[0] === "-") step.del++; }
  let diff = lines.join("\n");
  if (diff.length > DIFF_MAX) { const at = diff.lastIndexOf("\n", DIFF_MAX); diff = diff.slice(0, at > 0 ? at : DIFF_MAX); step.cut = true; }
  if (diff) step.diff = diff;
  return step;
}
// Edit / MultiEdit / Write's structuredPatch and Bash's bashEditDiff hunks have the same shape.
const hunkLines = (hunks) => (Array.isArray(hunks) ? hunks : []).flatMap((h) =>
  [`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`, ...(Array.isArray(h.lines) ? h.lines : [])]);

// What one tool call did, as steps (see the file shape above): a command, then the files it changed (Claude Code
// reports the ones it saw in `bashEditDiff`); or the one file an edit changed. Empty when there is nothing to show.
function stepsOf(inp) {
  const tool = inp.tool_name, ti = inp.tool_input ?? {}, tr = inp.tool_response;
  const failed = inp.hook_event_name === "PostToolUseFailure";
  const cwd = typeof inp.cwd === "string" ? inp.cwd.replace(/\/$/, "") : "";
  if (tool === "Bash") {
    if (typeof ti.command !== "string") return [];
    const step = { t: "bash", cmd: ti.command.slice(0, CMD_MAX), ok: !failed && !tr?.interrupted };
    if (typeof ti.description === "string" && ti.description) step.desc = ti.description.slice(0, 200);
    if (tr?.backgroundTaskId) step.bg = true; // still running: its end is not known here
    const changed = tr?.bashEditDiff;
    const files = (Array.isArray(changed?.files) ? changed.files : []).filter((f) => typeof f?.filePath === "string")
      .map((f) => editStep(f.filePath, cwd, hunkLines(f.hunks)));
    if (changed?.moreFiles > 0) files.push({ t: "more", count: changed.moreFiles, what: "changed file" });
    return [step, ...files];
  }
  if (failed) return []; // an edit that failed changed nothing
  const file = ti.file_path ?? ti.notebook_path ?? tr?.filePath;
  if (typeof file !== "string") return [];
  if (tool === "Write" && tr?.type === "create" && typeof ti.content === "string") {
    const body = ti.content === "" ? [] : ti.content.replace(/\n$/, "").split("\n");
    return [editStep(file, cwd, body.length ? [`@@ -0,0 +1,${body.length} @@`, ...body.map((l) => `+${l}`)] : [], true)];
  }
  return [editStep(file, cwd, hunkLines(tr?.structuredPatch))];
}

// Keeps a turn's steps within the caps: the first STEPS_COUNT, the rest counted in a "more" step at the end; their
// diffs while they fit in STEPS_MAX, later ones keep their title (marked cut). A "more" step in `list` is carried over.
function capSteps(list) {
  const steps = [];
  let size = 0, dropped = 0;
  for (const step of list) {
    if (step.t === "more" && !step.what) { dropped += step.count ?? 0; continue; }
    if (steps.length >= STEPS_COUNT) { dropped++; continue; }
    if (step.diff) {
      if (size + step.diff.length > STEPS_MAX) { delete step.diff; step.cut = true; }
      else size += step.diff.length;
    }
    steps.push(step);
  }
  if (dropped) steps.push({ t: "more", count: dropped });
  return steps;
}

// The steps a turn left in the steps file, in order and within the caps.
function readSteps(path) {
  let raw = "";
  try { raw = readFileSync(path, "utf8"); } catch { return []; }
  const list = [];
  for (const line of raw.split("\n")) {
    if (!line) continue;
    try { list.push(JSON.parse(line)); } catch { /* a line cut by a crash */ }
  }
  return capSteps(list);
}

// The final text of the transcript: the last assistant message that has text blocks.
function fromTranscript(path) {
  try {
    const size = statSync(path).size, start = Math.max(0, size - TAIL);
    const buf = Buffer.alloc(size - start);
    const fd = openSync(path, "r");
    try { readSync(fd, buf, 0, buf.length, start); } finally { closeSync(fd); }
    const lines = buf.toString("utf8").split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      let entry;
      try { entry = JSON.parse(lines[i]); } catch { continue; } // also a line cut by the tail
      if (entry?.type !== "assistant") continue;
      const content = entry.message?.content;
      const text = (Array.isArray(content) ? content : []).filter((b) => b?.type === "text").map((b) => b.text).join("\n\n").trim();
      if (text) return text;
    }
  } catch { /* unreadable */ }
  return "";
}

const text = promptMode || endMode || stepMode ? "" : (typeof input.last_assistant_message === "string" && input.last_assistant_message.trim()
  ? input.last_assistant_message
  : input.transcript_path ? fromTranscript(input.transcript_path) : "").trim();
// Claude Code also sends its own messages as prompts (a finished background task's <task-notification>, reminders):
// they are not what the user typed, so they are not shown as "YOU". (mods/annotate filters the same, for old files.)
const SYSTEM_PROMPT = /^\s*<(task-notification|system-reminder|local-command-[\w-]+)[\s>]/;
const promptText = promptMode && typeof input.prompt === "string" && !SYSTEM_PROMPT.test(input.prompt) ? input.prompt.trim().slice(0, PROMPT_MAX) : "";
const newSteps = stepMode ? stepsOf(input) : [];
if (stepMode && newSteps.length === 0) process.exit(0);

const uid = process.getuid?.() ?? 0;
// The same rule as mods/annotate (its readAnswers): $XDG_RUNTIME_DIR, else /run/user/<uid>, when that is a folder;
// else $TMPDIR or /tmp.
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const runtime = process.env.XDG_RUNTIME_DIR || `/run/user/${uid}`;
const run = isDir(runtime) ? runtime : process.env.TMPDIR || "/tmp";
const dir = `${run}/herdr-app-answers-${uid}`;
mkdirSync(dir, { recursive: true, mode: 0o700 });
const st = lstatSync(dir);
if (!st.isDirectory() || st.uid !== uid) process.exit(0); // not ours (or a link): write nothing there
chmodSync(dir, 0o700);

const path = `${dir}/${term.replace(/[^\w.-]/g, "_")}.json`;
const stepsPath = path.replace(/\.json$/, ".steps");
const drop = (p) => { try { unlinkSync(p); } catch { /* none */ } };
if (endMode) { drop(path); drop(stepsPath); process.exit(0); }
// One write for all of a call's steps, so another call's steps can't land between them.
if (stepMode) { appendFileSync(stepsPath, newSteps.map((x) => `${JSON.stringify(x)}\n`).join(""), { mode: 0o600 }); process.exit(0); }
// A prompt that is not the user's (see SYSTEM_PROMPT) is no new turn: leave the running turn, and its steps, alone.
if (promptMode && !promptText) process.exit(0);
// A prompt starts a turn: steps left over (a turn cut short with no Stop) belong to none.
if (promptMode) drop(stepsPath);
const steps = promptMode ? [] : readSteps(stepsPath);
if (!promptMode) drop(stepsPath);
if (promptMode ? !promptText : !text) process.exit(0);
let file = { session: input.session_id ?? null, next: 1, answers: [] };
try {
  const old = JSON.parse(readFileSync(path, "utf8"));
  if (old && Array.isArray(old.answers) && Number.isInteger(old.next) && old.session === file.session) file = old;
} catch { /* first answer, or a new session: start again */ }

const save = () => {
  const tmp = `${path}.${process.pid}.tmp`; // two hooks of one terminal at once must not share it
  writeFileSync(tmp, JSON.stringify(file), { mode: 0o600 });
  renameSync(tmp, path);
};
if (promptMode) {
  file.prompt = promptText;
  file.promptAt = Date.now(); // a turn is running: the mod shows it live (prompt set, no answer yet)
  save();
} else if (file.answers.at(-1)?.text === text.slice(0, TEXT_MAX)) {
  // The same answer again (a Stop hook let the turn go on, and it wrote no new text): its prompt must not go to the
  // next one, and what it did since belongs to this answer.
  const last = file.answers.at(-1);
  if (steps.length) last.steps = capSteps([...(last.steps ?? []), ...steps]);
  if (file.prompt || steps.length) { delete file.prompt; delete file.promptAt; save(); }
} else {
  file.answers.push({ n: file.next++, at: Date.now(), text: text.slice(0, TEXT_MAX), ...(file.prompt ? { prompt: file.prompt } : {}),
    ...(steps.length ? { steps } : {}) });
  delete file.prompt; delete file.promptAt;
  file.answers = file.answers.slice(-KEEP);
  save();
}
