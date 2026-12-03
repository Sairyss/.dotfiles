#!/usr/bin/env node
// Claude Code hook -> mods/annotate: at the end of every turn (Stop) the final answer is added to a small file for
// the terminal Claude lives in, which the annotate mod reads (on this machine or, through `exec --on`, from another).
// Usage (stdin = the hook's JSON):  answers.mjs [prompt|step|todos|compacting|compacted|resume|end]
// With `prompt` (UserPromptSubmit) it only remembers the prompt; the next Stop stores it with the answer. With `step`
// (PostToolUse / PostToolUseFailure of Bash and the file edits) it appends the command or the diff to <terminal>.steps,
// one JSON line each (an append, so tool calls that end at once do not lose each other); the next Stop moves them into
// the answer, a prompt drops what is left. With `todos` (PostToolUse of TodoWrite) it replaces <terminal>.todos, the
// session's current task list ({ session, todos: [{ c, s, a? }] }: content, status pending / in_progress / completed,
// the "doing" form), which the mod draws as a checklist while a turn runs (and ignores when its session is not the
// answers file's). With `end` (SessionEnd) it deletes the terminal's files, so a later session on the same terminal id
// does not show these. <terminal>.ctx ({ pct, model, branch, dirty }: the context used, the model, the git branch) is not written here but by claude/statusline.sh.
// File: <runtime dir>/herdr-app-answers-<uid>/<terminal>.json = { session, next, prompt?, promptAt?, answers: [{ n, at,
// text, prompt?, steps? }] }, where a step is { t: "bash", cmd, desc?, ok, bg? } (bg: sent to the background, still running),
// { t: "text", id, text } (what Claude wrote between tool calls, from the transcript; id: its uuid),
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
const RESUME_TURNS = 5; // turns read from the transcript of a resumed conversation
const PROMPT_MAX = 4000; // characters of a prompt kept (the file is private, but stays small)
const promptMode = process.argv[2] === "prompt", endMode = process.argv[2] === "end", stepMode = process.argv[2] === "step";
const todosMode = process.argv[2] === "todos";
const resumeMode = process.argv[2] === "resume";
const compactMode = process.argv[2] === "compacting" || process.argv[2] === "compacted";
// Steps are capped so the file stays quick to rewrite and to read through `exec`: a command, a diff, and all of a turn.
const CMD_MAX = 2000, DIFF_MAX = 6000, STEPS_MAX = 30000, STEPS_COUNT = 200;
const TEXT_STEP_MAX = 8000; // characters of one in-between message kept
const TEXT_STEPS_TOTAL = 30000; // and of all of a turn's: the rest is counted in a "more" step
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
  let size = 0, texts = 0, dropped = 0;
  for (const step of list) {
    if (step.t === "more" && !step.what) { dropped += step.count ?? 0; continue; }
    if (steps.length >= STEPS_COUNT) { dropped++; continue; }
    if (step.t === "text") {
      if (texts + step.text.length > TEXT_STEPS_TOTAL) { dropped++; continue; }
      texts += step.text.length;
    }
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

// The text Claude wrote between tool calls in the running turn, as { t: "text", id, text } steps (id: the transcript
// entry's uuid, so a text is stored once, whichever hook sees it first). Read from the end of the transcript back to
// the turn's prompt; `skip` is a final answer that is stored as the answer itself, `seen` the ids already stored,
// `prev` the text of the answer stored before (a Stop hook that lets the turn go on: what came before is stored).
function textSteps(path, seen, skip = "", prev = "") {
  const out = [];
  try {
    const size = statSync(path).size, start = Math.max(0, size - TAIL);
    const buf = Buffer.alloc(size - start);
    const fd = openSync(path, "r");
    try { readSync(fd, buf, 0, buf.length, start); } finally { closeSync(fd); }
    const lines = buf.toString("utf8").split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      let entry;
      try { entry = JSON.parse(lines[i]); } catch { continue; }
      const content = entry?.message?.content;
      if (entry?.isSidechain) continue; // a sub-agent's own messages
      if (entry?.type === "user") {
        // a tool's result and Claude Code's own messages belong to the turn; anything else the user sent starts it
        const typed = typeof content === "string" ? content : (Array.isArray(content) ? content : []).map((b) => b?.text ?? "").join("");
        if (entry.isMeta || (Array.isArray(content) && content.some((b) => b?.type === "tool_result")) || SYSTEM_PROMPT.test(typed)) continue;
        break;
      }
      if (entry?.type !== "assistant" || !entry.uuid || seen.has(entry.uuid)) continue;
      const text = (Array.isArray(content) ? content : []).filter((b) => b?.type === "text").map((b) => b.text).join("\n\n").trim();
      if (prev && text === prev) break;
      if (text && text !== skip) out.push({ t: "text", id: entry.uuid, text: text.slice(0, TEXT_STEP_MAX) });
    }
  } catch { /* unreadable */ }
  return out.reverse();
}
// The ids of the text steps already in the steps file.
function seenTexts(path) {
  const seen = new Set();
  try {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (!line.includes('"text"')) continue;
      try { const x = JSON.parse(line); if (x.t === "text" && x.id) seen.add(x.id); } catch { /* cut line */ }
    }
  } catch { /* none */ }
  return seen;
}

const text = promptMode || endMode || stepMode || todosMode || compactMode || resumeMode ? "" : (typeof input.last_assistant_message === "string" && input.last_assistant_message.trim()
  ? input.last_assistant_message
  : input.transcript_path ? fromTranscript(input.transcript_path) : "").trim();
// Claude Code also sends its own messages as prompts (a finished background task's <task-notification>, reminders,
// the report of a sub-agent or another session as <agent-message>), a line of prose at most in front: they are not what
// the user typed, so they are not shown as "YOU". (mods/annotate filters the same, for old files.)
const SYSTEM_PROMPT = /^[^<]{0,100}<(task-notification|system-reminder|agent-message|teammate-message|local-command-[\w-]+)[\s>][\s\S]*<\/\1>\s*$/;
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
const todosPath = path.replace(/\.json$/, ".todos");
if (endMode) { drop(path); drop(stepsPath); drop(todosPath); drop(path.replace(/\.json$/, ".ctx")); process.exit(0); }
if (todosMode) {
  const list = Array.isArray(input.tool_input?.todos) ? input.tool_input.todos : [];
  const todos = list.slice(0, 40).filter((x) => x && typeof x.content === "string").map((x) => ({
    c: x.content.slice(0, 200), s: ["pending", "in_progress", "completed"].includes(x.status) ? x.status : "pending",
    ...(typeof x.activeForm === "string" && x.activeForm ? { a: x.activeForm.slice(0, 200) } : {}) }));
  if (todos.length) writeFileSync(todosPath, JSON.stringify({ session: input.session_id ?? null, todos }), { mode: 0o600 });
  else drop(todosPath);
  process.exit(0);
}
// Resume (SessionStart "resume"): a resumed conversation has no file yet (the answers are written at the end of a turn),
// so the mod would say "No answer yet" until the first prompt. The last RESUME_TURNS turns are read from the transcript
// instead (each: the prompt typed, and the last text the agent wrote before the next one), unless the file already
// holds this session. No steps (they are not kept in the file either once old).
if (resumeMode) {
  try { if (JSON.parse(readFileSync(path, "utf8")).session === (input.session_id ?? null)) process.exit(0); } catch { /* none */ }
  const turns = [];
  let skip = false;
  try {
    const size = statSync(input.transcript_path).size, start = Math.max(0, size - TAIL);
    const buf = Buffer.alloc(size - start);
    const fd = openSync(input.transcript_path, "r");
    try { readSync(fd, buf, 0, buf.length, start); } finally { closeSync(fd); }
    for (const line of buf.toString("utf8").split("\n")) {
      let e; try { e = JSON.parse(line); } catch { continue; }
      if (!e || e.isSidechain || e.isMeta || e.isCompactSummary) continue;
      const c = e.message?.content;
      if (e.type === "user") {
        const t = typeof c === "string" ? c : (Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => b.text).join("\n") : "");
        if (!t.trim()) continue; // tool results have no text blocks
        skip = SYSTEM_PROMPT.test(t) || /^\s*<(command-name|local-command)/.test(t); // the agent's reply to one is not an answer
        if (skip) continue;
        turns.push({ prompt: t.trim().slice(0, PROMPT_MAX), text: "", at: Date.parse(e.timestamp) || 0 });
      } else if (e.type === "assistant" && turns.length && !skip) {
        const t = (Array.isArray(c) ? c : []).filter((b) => b?.type === "text").map((b) => b.text).join("\n\n").trim();
        if (t) { turns.at(-1).text = t.slice(0, TEXT_MAX); turns.at(-1).at = Date.parse(e.timestamp) || turns.at(-1).at; }
      }
    }
  } catch { /* no transcript */ }
  const done = turns.filter((x) => x.text).slice(-RESUME_TURNS);
  if (!done.length) process.exit(0);
  const now = Date.now();
  const file = { session: input.session_id ?? null, next: done.length + 1,
    answers: done.map((x, i) => ({ n: i + 1, at: x.at || now, text: x.text, prompt: x.prompt })) };
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(file), { mode: 0o600 });
  renameSync(tmp, path);
  process.exit(0);
}
// Compaction (PreCompact -> `compacting`, SessionStart "compact" -> `compacted`): the answers file gets `compacting` =
// { at, trigger } while it runs, and `compacted` = { at } once it is over (the mod shows both). A turn that was only
// the /compact command ends with it: its prompt, and the steps, are dropped, as a Stop would.
if (compactMode) {
  let file = { session: input.session_id ?? null, next: 1, answers: [] };
  try {
    const old = JSON.parse(readFileSync(path, "utf8"));
    if (old && Array.isArray(old.answers) && Number.isInteger(old.next) && old.session === file.session) file = old;
  } catch { /* none yet */ }
  if (process.argv[2] === "compacting") file.compacting = { at: Date.now(), trigger: input.trigger === "auto" ? "auto" : "manual" };
  else {
    delete file.compacting;
    file.compacted = { at: Date.now() };
    if (/^\s*\/compact\b/.test(file.prompt ?? "")) { delete file.prompt; delete file.promptAt; drop(stepsPath); }
  }
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(file), { mode: 0o600 });
  renameSync(tmp, path);
  process.exit(0);
}
// One write for all of a call's steps, so another call's steps can't land between them.
if (stepMode) {
  const before = input.transcript_path ? textSteps(input.transcript_path, seenTexts(stepsPath)) : [];
  appendFileSync(stepsPath, [...before, ...newSteps].map((x) => `${JSON.stringify(x)}\n`).join(""), { mode: 0o600 });
  process.exit(0);
}
// A prompt that is not the user's (see SYSTEM_PROMPT) is no new turn: leave the running turn, and its steps, alone.
if (promptMode && !promptText) process.exit(0);
// A prompt starts a turn: steps left over (a turn cut short with no Stop) belong to none.
if (promptMode) { drop(stepsPath); drop(todosPath); }
let steps = promptMode ? [] : readSteps(stepsPath).filter((x) => !(x.t === "text" && x.text === text.slice(0, TEXT_STEP_MAX)));
if (!promptMode) drop(stepsPath);
if (promptMode ? !promptText : !text) process.exit(0);
let file = { session: input.session_id ?? null, next: 1, answers: [] };
try {
  const old = JSON.parse(readFileSync(path, "utf8"));
  if (old && Array.isArray(old.answers) && Number.isInteger(old.next) && old.session === file.session) file = old;
} catch { /* first answer, or a new session: start again */ }
// the messages after the last recorded tool call (the final answer is stored as the answer, not as a step); what
// came before the previous answer is stored with it
if (!promptMode && text && input.transcript_path) {
  const seen = new Set(steps.filter((x) => x.t === "text" && x.id).map((x) => x.id));
  for (const x of file.answers.at(-1)?.steps ?? []) if (x.t === "text" && x.id) seen.add(x.id);
  steps = capSteps([...steps, ...textSteps(input.transcript_path, seen, text, file.answers.at(-1)?.text ?? "")]);
}

const save = () => {
  const tmp = `${path}.${process.pid}.tmp`; // two hooks of one terminal at once must not share it
  writeFileSync(tmp, JSON.stringify(file), { mode: 0o600 });
  renameSync(tmp, path);
};
if (promptMode) {
  delete file.compacting; // a compaction that never reported its end is over by the next prompt
  file.prompt = promptText;
  file.promptAt = Date.now(); // a turn is running: the mod shows it live (prompt set, no answer yet)
  save();
} else if (file.answers.at(-1)?.text === text.slice(0, TEXT_MAX)) {
  // The same answer again (a Stop hook let the turn go on, and it wrote no new text): its prompt must not go to the
  // next one, and what it did since belongs to this answer.
  const last = file.answers.at(-1);
  if (steps.length) last.steps = capSteps([...(last.steps ?? []), ...steps]);
  if (file.prompt || steps.length || file.compacting) { delete file.prompt; delete file.promptAt; delete file.compacting; save(); }
} else {
  file.answers.push({ n: file.next++, at: Date.now(), text: text.slice(0, TEXT_MAX), ...(file.prompt ? { prompt: file.prompt } : {}),
    ...(steps.length ? { steps } : {}) });
  delete file.prompt; delete file.promptAt; delete file.compacting;
  file.answers = file.answers.slice(-KEEP);
  save();
}
