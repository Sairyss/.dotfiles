// Annotate: the focused agent's last answers as rendered Markdown in a popup, with a cursor to select blocks and
// comment on them for the review panel (mods/review).
//
//   Claude Code --Stop hook (claude/answers.mjs)--> <runtime dir>/herdr-app-answers-<uid>/<terminal>.json --> this mod
//
// The hook keeps the last answers of each terminal in one small file; this mod reads it (through `exec`, on the
// machine the terminal is on, so remote terminals work the same way) and draws it. Nothing else is read.
// It reads it again by a timer (schedulePoll): every second while a turn is running (the hook's `prompt` is set until
// the Stop that ends it) and every few seconds otherwise, never while the app window is hidden. The running turn is
// drawn as a card under the answers (liveCard): the prompt, "working" and the commands and file changes so far (the
// steps file is read in the same `exec`). The final answer comes with the Stop; the text written between tool calls
// comes as `text` steps (the hook reads it from the transcript).
// The agent's sub-agents are a second card (subsCard), from the app's live terminals() list: no hook, no file.
// File: { session, next, answers: [{ n, at, text, prompt?, steps? }] } (oldest first; `n` counts up for the life of the
// file). `steps`: the commands Claude ran and the diffs of the files it changed in that turn (the step shapes are at
// the top of claude/answers.mjs), drawn folded above the answer in three groups, messages (what Claude wrote between
// tool calls), commands and files (stepsRows; edits of
// one file are joined). The cursor reaches them with k above the first block (stepCur, stepsKey): l / Enter open a
// group or an entry, h closes, y copies; S opens the files, again all of them, again closes. l on an open file goes
// into its diff (lib/diffview.js; diffIn, diffKeyed): j k v y as in the diff view, c comments on lines (to Review, with
// a file reference; again on the same lines edits that comment), d deletes the comments there, h leaves.
//
// Two views, ctrl-t switches: "chat" (the default) stacks the last 10 answers and their prompts, newest at the
// bottom; the answer the cursor is in is drawn like the "single" view below (all its keys work), j / k at its last /
// first block move to the next / previous answer, gg G go to the first / last answer, z folds one, Z all the others. "single" is one
// answer.
//
// F opens a third view, the git changes of the agent's folder (staged, unstaged and untracked, whoever made them) as
// the files list of an answer: l / Enter open a file, l again its diff (wrapped, with the diff keys and c to comment
// for Review), S opens all, r reads git again, F / Esc / ctrl-t go back to the view F came from (toggleGit, gitSteps).
//
// / searches the answers in view (n / N next / previous, matches lit), ctrl-n / ctrl-p jump between comments.
//
// M (or a click on the model's name in the bottom bar) opens the model switcher; the first message of a new conversation
// opens it too (firstMessage, pickModel).
//
// H hands the selection (else the part under the cursor, else the whole answer) and your comments on it to another
// agent, with an optional note above it: pasted into its prompt, nothing submitted; a box picks an agent of the space
// or a new Claude in a new tab (handoffBody, startHandoff, handoffTo).
//
// The answer is drawn one block at a time (a paragraph, a list, a code fence ...: the same split as
// mods/md-preview) and the cursor is a block, marked by a bar at its left. Keys:
//   j k  next/previous block   ctrl-d/u  five blocks   gg G  first/last   { }  previous/next heading   3j  counts
//   1 2 3 ...  jump to that numbered list item (digits are counts only when the answer has no numbered list)
//   v V  select blocks (o swaps the ends)   y copy them (the block when none)   Y the whole answer
//   l / h  into a block with parts (table rows, then cells; list items, then the items nested in one; code lines) / back
//          out; j k move among the parts (h l between cells)
//   c  comment under them (again on the same blocks or part: edits that comment)   D  delete all comments on this answer   d  delete the comments on the cursor's block (or the Delete button on a comment)   ctrl-h / ctrl-l  older / newer answer   r  reload   i  type to the agent (chat box)   P / E  paste / send all Review comments to it   q, Esc  close
//   a s f w e x t u  copy what the blocks under the cursor hold: code (fenced and `inline`), URLs, file paths (in the footer)
// A comment goes into Review's list (shared "review.items", the item shape is in mods/review/main.js, "State") with
// an `anchor` that lets this view draw it again: the blocks it covers are tinted and a card sits under them. Once
// Review has sent the comments to the agent they are no longer shown here.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView, ScrollHandle } from "gpui-base";
import { nextCommand, exec, hc, focused, panes, props, closeOverlay, notify, settings, shared, setShared, spaces, agents, terminals, run, appHome, writeTextFile, window as appWindow } from "herdr";
import { appRun } from "./shared-run.js";
import { TextEditor, LineEditor, NONE } from "./shared-input.js";
import { fieldBox, fieldLine, colsFor } from "./shared-textbox.js";
import { popupTheme, alpha } from "./shared-theme.js";
import { parseDiff, syntaxColors, newDiffCursor, clampCursor, moveCursor, diffKey, endVisual, diffElements, rowHeightFor } from "./shared-diffview.js";
// Must equal overlay.height in mod.json: a popup is as tall as its content, so a percentage height would be 0.
const POPUP_H = 970;
const DIFF_WINDOW = 200; // rows built each side of the cursor in a long diff
const WHEEL_STEP = 60; // rows the wheel may go from the window's centre before it is built again
const HEADER_H = 50; // the title bar has a fixed height: a longer or shorter meta text must not move the text below
const REVEAL_MS = 8; // each of the two waits (ms) while the chat view scrolls an answer's title to the top, hidden
const CHAT_MAX = 10; // answers the chat view shows
const PROMPT_MAX = 600; // characters of a prompt the chat view shows

const KEEP = 20; // answers the hook keeps per terminal (claude/answers.mjs)
// The live turn: the file is read again every POLL_LIVE_MS while Claude works and every POLL_IDLE_MS otherwise (a turn is
// found within that), and a turn with no change for LIVE_STALE_MS (cut short with Esc: no Stop ever ends it) is idle.
const POLL_LIVE_MS = 1000, POLL_IDLE_MS = 4000, LIVE_STALE_MS = 10 * 60 * 1000, LIVE_STEPS = 8;
const FOLLOW_MS = 300; // how often the popup looks which agent has the focus
const SUB_KEEP_MS = 60 * 1000; // a finished sub-agent stays in its card this long
// Tags a comment may carry: the same as mods/review (its `KINDS`), so Review shows them as its own.
const KINDS = [
  { id: "bug", label: "Bug", color: "ansi1" },
  { id: "fix", label: "Must fix", color: "ansi3" },
  { id: "question", label: "Question", color: "ansi4" },
  { id: "nit", label: "Nit", color: "dim" },
];
const nextKind = (id) => KINDS[KINDS.findIndex((k) => k.id === id) + 1]?.id ?? (id ? null : KINDS[0].id);
const STATUS_WORD = { working: "working", blocked: "needs input", done: "done", idle: "idle" };

// Pastes text into an agent's prompt, nothing submitted: through a file (any length, nothing on a command line) to
// mods/review/paste.py, which deletes it (a bracketed paste, so the agent keeps it as a draft). This computer only.
async function pasteInto(terminal, text) {
  const file = `${appHome()}/data/annotate-handoff-${newId()}.txt`;
  await writeTextFile(file, text, null);
  const r = await exec("python3", ["-I", `${appHome()}/mods/review/paste.py`, terminal, file], { timeout: 20000 })
    .catch(async (err) => { await exec("rm", ["-f", file]).catch(() => {}); throw err; });
  if (r.code !== 0) await exec("rm", ["-f", file]).catch(() => {});
  if (r.code !== 0) throw new Error(r.stderr.trim() || "the agent's prompt did not take the paste");
}

// The UTF-8 size of a text: the app's runtime has no TextEncoder, and encodeURIComponent throws on a lone surrogate.
const utf8Length = (text) => { let n = 0; for (const ch of text) { const c = ch.codePointAt(0); n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4; } return n; };

// 75 -> "1m 15s": the clock of the live card.
const clock = (sec) => { sec = Math.max(0, Math.round(sec)); return sec >= 3600 ? `${Math.floor(sec / 3600)}h ${Math.floor(sec % 3600 / 60)}m` : sec >= 60 ? `${Math.floor(sec / 60)}m ${sec % 60}s` : `${sec}s`; };

// The first line of an answer for a folded header: no Markdown marks in front or around words.
const firstLine = (text) => (text.split("\n").find((l) => l.trim() !== "") ?? "").replace(/^[\s#>*+-]+/, "").replace(/[*_`]/g, "").trim();

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
// The space an agent's terminal is in (else the shown one): Review lists the comments of one space.
const spaceOf = (terminal) => {
  const tab = terminal && panes().find((p) => p.terminal === terminal)?.tab;
  return (tab && spaces().find((sp) => sp.tabs.some((tb) => tb.id === tab))?.id) ?? spaces().find((sp) => sp.active)?.id ?? null;
};
// An address like "box/t7" is terminal t7 on machine "box" (the machine is null here).
function splitAddress(address) {
  const i = String(address ?? "").lastIndexOf("/");
  return i < 0 ? [null, address] : [address.slice(0, i), address.slice(i + 1)];
}

// The git view's changes (F): staged and unstaged edits against HEAD (an empty tree before the first commit) plus the
// untracked files (at most 200) as new-file diffs, read in the agent's folder. "#nogit" when it is not in a work tree.
// Needs sh and git on the machine the terminal is on. Output is capped so a huge file cannot stall the popup.
const GIT_SCRIPT = [
  // from the repository's top: every command then names paths from there, whichever folder the agent is in
  'top=$(cd "$1" 2>/dev/null && git rev-parse --show-toplevel 2>/dev/null) && cd "$top" || { echo "#nogit"; exit 0; }',
  // fixed prefixes: a user's diff.noprefix / diff.mnemonicPrefix would change the paths gitSteps reads
  'g="git -c core.quotepath=off"; d="--no-color --no-ext-diff --no-renames --src-prefix=a/ --dst-prefix=b/ -U3"',
  'git rev-parse -q --verify HEAD >/dev/null && b=HEAD || b=$(git hash-object -t tree /dev/null)',
  // a cap per untracked file (a huge one must not hide the files after it) and one on the whole output
  '{ $g diff $d "$b"; $g ls-files --others --exclude-standard | head -n 200 | while IFS= read -r f; do $g diff $d --no-index -- /dev/null "$f" | head -c 400000; printf "\\n"; done; } | head -c 4000000',
  // each file's state, after the diffs: "XY path" entries as `git status` puts them (not cut with the diffs)
  'printf "\\n#git-status\\n"; git --no-optional-locks -c core.quotepath=off status --porcelain=v1 -z --untracked-files=all --no-renames 2>/dev/null | tr "\\\\0" "\\\\n"',
  "exit 0",
].join("\n");

// git status's two letters as fff's word (television/scripts/file-rows: the same table), which colours a file in the list.
function statusWord(xy) {
  const x = xy[0], y = xy[1];
  if (xy === "??") return "untracked";
  if (/^(DD|AU|UD|UA|DU|AA|UU)$/.test(xy)) return "conflict";
  if (y === "M" || y === "T") return "modified";
  if (y === "D") return "deleted";
  if (x === "A") return "staged_new";
  if (x === "D") return "staged_deleted";
  if (x === "R" || x === "C") return "renamed";
  if (x === "M" || x === "T") return "staged";
  return "";
}
// A fingerprint of a file's diff text. A comment on the git view's changes keeps it: the working tree moves on (an edit,
// a commit, r), and a comment whose file's diff is no longer the same is not drawn on rows that are other lines now.
function diffSig(text) {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return `${text.length}:${h}`;
}
// The hue of a status word, as the tv channels name them (green: staged, red: deleted, purple: renamed, cyan: untracked,
// amber: modified and the rest); null: no status (a file an answer changed).
function statusHue(word, t) {
  if (!word) return null;
  if (word.startsWith("staged")) return t.ansi2 ?? t.accent;
  if (word === "deleted") return t.ansi1 ?? t.accent;
  if (word === "renamed") return t.ansi5 ?? t.accent;
  if (word === "untracked") return t.ansi6 ?? t.accent;
  return t.ansi3 ?? t.accent;
}
const GIT_DIFF_MAX = 200000; // characters of one file's diff kept; the rest is cut, as the hook does with its own cap

// `git diff` output as the edit steps of an answer (claude/answers.mjs shape): one per file, its hunks without git's
// headers; `created` for new files (untracked ones too). Binary files come with no hunks ("no diff").
function gitSteps(all) {
  const steps = [], cut = all.lastIndexOf("\n#git-status\n"), out = cut < 0 ? all : all.slice(0, cut);
  const status = new Map(); // path -> status word
  for (const l of cut < 0 ? [] : all.slice(cut + 13).split("\n")) if (l.length > 3) status.set(l.slice(3), statusWord(l.slice(0, 2)));
  for (const sec of out.split(/^diff --git /m).slice(1)) {
    const lines = sec.split("\n"), at = lines.findIndex((l) => l.startsWith("@@")), head = at < 0 ? lines : lines.slice(0, at);
    const side = (p) => head.find((l) => l.startsWith(p) && !l.endsWith("/dev/null"))?.slice(4).replace(/\t$/, "").replace(/^[ab]\//, ""); // git ends a path with spaces in it with a tab
    const path = side("+++ ") ?? side("--- ") ?? /^a\/(.+) b\//.exec(lines[0])?.[1];
    if (!path) continue;
    const body = at < 0 ? [] : lines.slice(at);
    while (body.length && body[body.length - 1] === "") body.pop();
    const step = { t: "edit", path, add: 0, del: 0, created: head.some((l) => l.startsWith("new file mode")), status: status.get(path) || undefined };
    for (const l of body) { if (l[0] === "+") step.add++; else if (l[0] === "-") step.del++; }
    let diff = body.join("\n");
    if (diff.length > GIT_DIFF_MAX) { diff = diff.slice(0, Math.max(0, diff.lastIndexOf("\n", GIT_DIFF_MAX))); step.cut = true; }
    if (diff) step.diff = diff;
    steps.push(step);
  }
  return steps;
}

// The terminal's answers and the steps of the turn running now, read where the hook wrote them (claude/answers.mjs: the
// same folder rule) in one `exec`, so a poll costs one round trip on a remote machine too: the answers file (one line),
// then a "#steps" line, then the steps file (JSON lines; a step never starts with "#"). Empty: nothing there (no
// answer yet, or no hook on that machine).
async function readRaw(address) {
  const [machine, id] = splitAddress(address);
  const name = String(id).replace(/[^\w.-]/g, "_");
  const script = 'r="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"; [ -d "$r" ] || r="${TMPDIR:-/tmp}"; d="$r/herdr-app-answers-$(id -u)"; '
    + `cat "$d/${name}.json" 2>/dev/null; echo; echo '#steps'; cat "$d/${name}.steps" 2>/dev/null; echo; echo '#todos'; cat "$d/${name}.todos" 2>/dev/null; echo; echo '#ctx'; cat "$d/${name}.ctx" 2>/dev/null; true`;
  let r;
  try { r = await exec("sh", ["-c", script], { on: machine }); }
  catch (e) { throw new Error(`could not read the answers on ${machine ?? "this machine"} (${String(e)})`); }
  return r.stdout;
}

// Messages Claude Code sends as prompts itself (a finished background task, reminders) are not the user's: no "YOU" box.
// The hook (claude/answers.mjs) drops them too; this is for files written before.
const SYSTEM_PROMPT = /^[^<]{0,100}<(task-notification|system-reminder|agent-message|teammate-message|local-command-[\w-]+)[\s>][\s\S]*<\/\1>\s*$/;

// A prompt as you see it: Claude Code wraps text you paste in <pasted_content id="...">...</pasted_content id="...">;
// the tags are dropped and the text stays.
const cleanPrompt = (p) => String(p ?? "").replace(/<\/?pasted_content(?:\s[^>]*)?>[ \t]*/g, "").trim();

// The file of readRaw's text, with `live` = { steps, todos } when a turn is running (the hook's `prompt` is set until
// its Stop): the steps file's lines, and the task list of this session (claude/answers.mjs `todos`) if it has one.
// Null: no answers file.
function parseAnswers(raw) {
  // sections: the answers file, then "#steps", "#todos" and "#ctx" lines (see readRaw); readRaw prints a newline before each
  // marker, so a file with no final newline (todos) cannot swallow it
  const cut = raw.indexOf("\n#steps\n");
  const head = cut < 0 ? raw : raw.slice(0, cut);
  let file = null;
  if (head.trim()) try { file = JSON.parse(head); } catch { /* none */ }
  const stub = !file || typeof file !== "object"; // no answers file yet (a new conversation): only the status line's data may be there
  if (stub) file = { stub: true, answers: [], next: 1 };
  if (SYSTEM_PROMPT.test(file.prompt ?? "")) delete file.prompt;
  else if (file.prompt) file.prompt = cleanPrompt(file.prompt) || undefined;
  for (const a of Array.isArray(file.answers) ? file.answers : []) {
    if (SYSTEM_PROMPT.test(a?.prompt ?? "")) delete a.prompt;
    else if (a?.prompt) a.prompt = cleanPrompt(a.prompt) || undefined;
  }
  const tcut = cut < 0 ? -1 : raw.indexOf("\n#todos\n", cut);
  const ccut = cut < 0 ? -1 : raw.indexOf("\n#ctx\n", Math.max(cut, tcut));
  const end = (...next) => next.find((x) => x >= 0) ?? raw.length;
  if (ccut >= 0) { // the context used, the model and the git branch, from claude/statusline.sh
    try {
      const c = JSON.parse(raw.slice(ccut + 6).trim());
      const str = (x) => (typeof x === "string" ? x : "");
      if (Number.isFinite(c?.pct) || str(c?.model) || str(c?.branch)) file.ctx = { pct: Number.isFinite(c.pct) ? c.pct : null, at: c.at ?? 0, model: str(c.model), branch: str(c.branch), dirty: Boolean(c.dirty) };
    } catch { /* none */ }
  }
  if (stub && !file.ctx) return null;
  if (file.prompt && cut >= 0) {
    const steps = [];
    for (const line of raw.slice(cut + 8, end(tcut, ccut)).split("\n")) {
      if (!line) continue;
      try { steps.push(JSON.parse(line)); } catch { /* a line still being written */ }
    }
    let todos = [];
    if (tcut >= 0) {
      try { const t = JSON.parse(raw.slice(tcut + 8, end(ccut)).trim()); if (t?.session === file.session && Array.isArray(t.todos)) todos = t.todos; } catch { /* none */ }
    }
    file.live = { steps, todos };
  }
  return file;
}

// ---- What a block holds that is worth copying: code, URLs and file paths, found with plain patterns ----

// Text sizes (px, they follow the app zoom): this mod only; the markdown body is BODY, chrome and cards are 1 px above
// the other mods' 10-12.
const BODY = 14;
// The models the switcher offers (`/model <id>` is sent to the agent; ids are Claude Code's full model names). `match` is
// tested against the display name the status line reports. Edit the list when models change.
const MODELS = [
  { name: "Sonnet 5.5", id: "claude-sonnet-5-5", note: "balanced, for everyday work", match: /sonnet/i },
  { name: "Haiku 5.5", id: "claude-haiku-5-5", note: "the fastest, the cheapest", match: /haiku/i },
  { name: "Opus 5.5", id: "claude-opus-5-5", note: "capable, costly", match: /opus/i },
  { name: "Fable 5.2", id: "claude-fable-5-2", note: "the most capable, the costliest", match: /fable/i },
];
// The list is in the order of the switcher (the everyday one first). A model's colour by what it costs: Fable red, Opus orange (both bold), Sonnet the regular colour, Haiku dimmer.
const modelTone = (t, name) => /fable/i.test(name ?? "") ? { hue: t.ansi1 ?? t.blocked, bold: true }
  : /opus/i.test(name ?? "") ? { hue: t.ansi3 ?? t.accent, bold: true } : /haiku/i.test(name ?? "") ? { hue: t.dim } : { hue: t.muted };
const SEND_WAIT_MS = 10000; // how long the box waits for `hc send` (a draft in the agent's prompt makes it wait) before it gives up
const DRAFT_MS = 800; // the unsent text of the chat box is stored this long after the last key
// A comment is on a whole block (yellow) or on a part of one, a row, cell, item or line (purple): the colour of its
// highlight, its bar, its card and its badge, so the two read apart at a glance.
const SCOPE = { block: "ansi3", part: "ansi5" };
// "z" and "n" are not here: in the chat view z folds, and n goes to the next search match
const ITEM_KEYS = "asfwextu";
// A code span: a run of backticks, then the code, then a run of the same length, on one line.
const INLINE_CODE_RE = /(?<!`)(`+)(?!`)([^\n]+?)(?<!`)\1(?!`)/g;
const URL_RE = /https?:\/\/[^\s<>"'`\]]+/g;
// An absolute, ./, ../ or ~/ path; or a relative one with a directory and a file extension (src/a/b.ts).
const PATH_RE = /(?:^|[\s`'"(\[=])((?:~|\.{1,2})?\/[\w.@+~-]+(?:\/[\w.@+~-]+)*\/?|[\w.@+-]+(?:\/[\w.@+-]+)+\.[A-Za-z0-9]{1,8})(?::\d+(?:[-:]\d+)?)?(?=[.,;:!?]*(?:$|[\s`'"),\]]))/g;

function extractItems(source) {
  const items = [], seen = new Set();
  const add = (kind, text, label) => {
    if (!text || seen.has(kind + text)) return;
    seen.add(kind + text);
    items.push({ kind, text, label: label ?? text });
  };
  // Fenced code first; what is outside the fences is searched for URLs and paths.
  const outside = [];
  let fence = null, body = [];
  for (const line of source.split("\n")) {
    const m = line.match(FENCE);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && line.trim() === m[1]) {
        const code = body.join("\n").replace(/\s+$/, "");
        add("code", code, `${body.length} line${body.length === 1 ? "" : "s"}: ${(body.find((l) => l.trim()) ?? "").trim()}`);
        fence = null; body = [];
      } else body.push(line);
    } else if (m && opensFence(line)) fence = m[1];
    else outside.push(line);
  }
  if (fence && body.length) add("code", body.join("\n").replace(/\s+$/, ""), `${body.length} lines`);
  let text = outside.join("\n");
  const listed = new Set();
  for (const m of text.matchAll(URL_RE)) { const url = m[0].replace(/[.,;:!?)]+$/, ""); listed.add(url); add("url", url); }
  const noUrls = text.replace(URL_RE, " ");
  for (const m of noUrls.matchAll(PATH_RE)) {
    const path = m[1].replace(/[.,;:]+$/, "");
    if (m[1].length > 1) { listed.add(path); add("path", path); }
  }
  // Inline code (`x`, ``x``) on one line, its contents as Markdown reads them (one space at both ends dropped), after the
  // URLs and paths so many code spans don't push them out; one that is a URL or path already listed (a path with
  // ":line" too) is not listed again.
  for (const m of text.matchAll(INLINE_CODE_RE)) {
    let code = m[2];
    if (/^ .*[^ ].* $/.test(code)) code = code.slice(1, -1);
    if (code.trim().length < 2 || listed.has(code) || listed.has(code.replace(/:\d+(?:[-:]\d+)?$/, ""))) continue;
    add("code", code);
  }
  return items.slice(0, ITEM_KEYS.length);
}

// ---- Splitting the answer into blocks: from mods/md-preview (same rules; a block renders on its own) ----
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
// footnote definitions ([^1]: ...) are left where they are: copied into every block they would show under each one
const REF_DEF = /^ {0,3}\[(?!\^)[^\]]+\]:\s*\S/;
const LIST_ITEM = /^ {0,3}([-*+]|\d{1,9}[.)])(\s|$)/;
const YAML_KEY = /^[\w-]+\s*:/;

// The fence a line opens, or null. A backtick fence's info string has no backtick (```x``` is inline code).
function opensFence(line) {
  const m = line.match(FENCE);
  if (!m || (m[1][0] === "`" && line.slice(line.indexOf(m[1]) + m[1].length).includes("`"))) return null;
  return m[1];
}

// Blocks of the text: { start, end } (1-based lines, inclusive) and `source`, the Markdown each one renders.
// A block whose first line is indented continues the one before (a list item's second paragraph, its nested code),
// so those are merged, and so are the items of a loose list (blank lines between items), which would otherwise each
// be a list of their own, every one numbered from its own start. Link reference definitions are added to every block, since each one is rendered alone.
// YAML front matter (a first line `---`, then `key:` lines) shows as a yaml code block; a leading `---` followed by
// anything else is a thematic break.
function splitBlocks(text) {
  const lines = text.split("\n");
  const spans = [];
  let cur = null;
  let fence = null;
  let i = 0;
  if (lines[0] === "---" && YAML_KEY.test(lines[1] ?? "")) {
    const close = lines.findIndex((l, n) => n > 0 && (l === "---" || l === "..."));
    if (close > 0 && !lines.slice(1, close).some((l) => l.trim() === "")) {
      spans.push({ start: 1, end: close + 1, front: true });
      i = close + 1;
    }
  }
  const refs = [];
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (fence) {
      cur.end = i + 1;
      const m = line.match(FENCE);
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && line.trim() === m[1]) fence = null;
      continue;
    }
    if (line.trim() === "") {
      if (cur) spans.push(cur);
      cur = null;
      continue;
    }
    if (!cur) cur = { start: i + 1, end: i + 1, indented: /^[ \t]/.test(line), item: LIST_ITEM.test(line) };
    cur.end = i + 1;
    const opened = opensFence(line);
    if (opened) fence = opened;
    else if (REF_DEF.test(line)) refs.push(line);
  }
  if (cur) spans.push(cur);

  const merged = [];
  for (const s of spans) {
    const prev = merged[merged.length - 1];
    if (prev && !prev.front && (s.indented || (s.item && prev.item))) prev.end = s.end;
    else merged.push({ start: s.start, end: s.end, front: s.front, item: s.item });
  }
  const tail = refs.length ? "\n\n" + refs.join("\n") : "";
  return merged.map((b) => {
    const body = lines.slice(b.start - 1, b.end).join("\n");
    const source = b.front ? "```yaml\n" + lines.slice(b.start, b.end - 1).join("\n") + "\n```" : body + tail;
    return { start: b.start, end: b.end, source };
  });
}


// ---- Inside a block: the rows of a table (and their cells), the items of a list, the lines of a code block ----
// `l` goes into a block that has them, `h` comes out. Offsets are into the block's source, which is what
// TextView.highlight_range takes, so the cursor inside a block is drawn as a highlight on the rendered text.

// A list item at any indent, for the items nested inside an item.
const NESTED = /^\s*([-*+]|\d{1,9}[.)])(\s|$)/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

// The cells of a table row: the text between unescaped pipes, trimmed. `base` is the row's offset in the source.
function cellsOf(line, base) {
  const pipes = [];
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\") i++;
    else if (line[i] === "|") pipes.push(i);
  }
  const edges = [-1, ...pipes, line.length];
  let segs = edges.slice(0, -1).map((e, k) => [e + 1, edges[k + 1]]);
  const blank = ([f, t]) => line.slice(f, t).trim() === "";
  if (pipes.length && blank(segs[0])) segs = segs.slice(1); // a pipe at the start of the row only borders it
  if (pipes.length && segs.length && blank(segs.at(-1))) segs = segs.slice(0, -1); // so does one at its end
  return segs.map(([f, t]) => {
    const raw = line.slice(f, t), lead = raw.length - raw.trimStart().length, text = raw.trim();
    return { start: base + f + lead, end: base + f + lead + text.length, text };
  });
}

// { kind, items: [{ start, end, a, b, text, cells? }] } for a block that has inner parts, else null. `a`..`b` are
// the 1-based source lines of an item.
function kidsOf(blk, all) {
  if (blk.front) return null;
  const ls = all.slice(blk.start - 1, blk.end);
  const offs = [];
  let o = 0;
  for (const l of ls) { offs.push(o); o += l.length + 1; }
  const item = (i, j) => ({ start: offs[i], end: offs[j] + ls[j].length, a: blk.start + i, b: blk.start + j, text: ls.slice(i, j + 1).join("\n") });
  if (ls.length >= 3 && ls[0].includes("|") && ls[1].includes("-") && TABLE_RULE.test(ls[1])) {
    const rows = [0, ...ls.map((_, i) => i).slice(2)].map((i) => ({ ...item(i, i), cells: cellsOf(ls[i], offs[i]).map((c) => ({ ...c, a: blk.start + i })) }));
    return { kind: "row", items: rows };
  }
  // A paragraph may lead into a list or a code block with no blank line between ("Steps:" then "- a"); it is the
  // first part, the lead, and the rest is found after it.
  const lead = (n) => (n === 0 ? [] : [{ ...item(0, n - 1), cells: [], row: { start: offs[0], end: offs[n - 1] + ls[n - 1].length, src: ls.slice(0, n).join("\n"), depth: 0 } }]);
  const open = ls.findIndex((l) => opensFence(l));
  if (open >= 0 && ls.length - open >= 4 && !ls.slice(0, open).some((l) => LIST_ITEM.test(l))) {
    const fence = ls[open].match(FENCE);
    const closed = ls.at(-1).trim() === fence[1];
    const last = closed ? ls.length - 2 : ls.length - 1;
    return last - open >= 2 ? { kind: "line", items: [...lead(open), ...Array.from({ length: last - open }, (_, k) => item(open + k + 1, open + k + 1))] } : null;
  }
  const first = ls.findIndex((l) => LIST_ITEM.test(l));
  if (first >= 0 && !ls.slice(0, first).some((l) => FENCE.test(l))) {
    const indent = ls[first].match(/^ */)[0].length;
    let open = null; // a code fence in an item hides what looks like items inside it
    const starts = [];
    ls.forEach((l, i) => {
      const f = l.match(FENCE);
      if (open) { if (f && f[1][0] === open[0] && l.trim() === f[1]) open = null; return; }
      if (f && opensFence(l)) { open = f[1]; return; }
      if (LIST_ITEM.test(l) && l.match(/^ */)[0].length === indent) starts.push(i);
    });
    const items = starts.map((st, k) => {
      const last = (starts[k + 1] ?? ls.length) - 1, it = item(st, last);
      // The items nested under it, at any depth, in order (outside code fences): `cells`, as a table row has.
      const marks = [];
      let fence = null;
      for (let i = st + 1; i <= last; i++) {
        const f = ls[i].match(FENCE);
        if (fence) { if (f && f[1][0] === fence[0] && ls[i].trim() === f[1]) fence = null; continue; }
        if (f && opensFence(ls[i])) { fence = f[1]; continue; }
        if (NESTED.test(ls[i])) marks.push(i);
      }
      // Rows for drawing (renderRows): the item's own text, then each nested item's, dedented so that Markdown does
      // not take an indented line for code.
      const own = (a, z) => {
        const first = ls[a].match(/^ */)[0].length;
        return ls.slice(a, z + 1).map((l) => l.slice(Math.min(first, l.match(/^ */)[0].length))).join("\n");
      };
      const ownLast = (marks[0] ?? last + 1) - 1;
      it.row = { start: offs[st], end: offs[ownLast] + ls[ownLast].length, src: own(st, ownLast), depth: 0 };
      const stack = [];
      it.cells = marks.map((m, n) => {
        const ind = ls[m].match(/^ */)[0].length;
        while (stack.length && stack.at(-1) >= ind) stack.pop();
        const depth = stack.length + 1;
        stack.push(ind);
        const c = item(m, (marks[n + 1] ?? last + 1) - 1);
        return { ...c, row: { start: c.start, end: c.end, src: own(m, (marks[n + 1] ?? last + 1) - 1), depth } };
      });
      return it;
    });
    return { kind: "item", items: [...lead(first), ...items] };
  }
  return null;
}

// The items of numbered lists, by the number written in the source: [{ num, block, sub }] (`sub`: the item inside the
// block's own list, null when the block is a one-item list or the number belongs to the block as a whole). Only the
// top level of each list; a list a code block cut in two is two blocks, so each is found on its own.
const NUMBERED = /^ {0,3}(\d{1,3})[.)]\s/;
function numberedItems(blocks, lines) {
  const out = [];
  blocks.forEach((blk, block) => {
    if (blk.front) return;
    if (blk.kids?.kind === "item") {
      blk.kids.items.forEach((it, sub) => { const m = NUMBERED.exec(it.text); if (m) out.push({ num: Number(m[1]), block, sub }); });
    } else {
      const m = NUMBERED.exec(lines[blk.start - 1] ?? "");
      if (m) out.push({ num: Number(m[1]), block, sub: null });
    }
  });
  return out;
}

// Key names as copy mode writes them: "j", "G" (shift), "ctrl-d", "escape", "left". Null for alt and the platform key.
const SHIFTED = { "4": "$", "6": "^", "[": "{", "]": "}" };
function frameKeyName({ key, key_char, modifiers }) {
  if (modifiers?.alt || modifiers?.platform) return null;
  if (modifiers?.control) return modifiers.shift ? null : `ctrl-${key}`;
  const ch = key_char || key;
  return modifiers?.shift && ch.length === 1 ? SHIFTED[ch] ?? ch.toUpperCase() : ch;
}

export default class Annotate extends View {
  init(_props, cx) {
    this.overlay = props()?.overlay;
    this.handle = cx.focus_handle();
    this.address = props()?.terminal ?? null;
    this.file = null; // what the hook wrote: { answers: [...], prompt?, promptAt?, live?: { steps, todos } } (live: a turn is running)
    this.raw = null; // the text it was parsed from: a poll that reads the same changes nothing
    this.changedAt = 0; // when a poll last saw the file change (a turn that stays quiet for a while is no longer live)
    this.liveReveal = false; // scroll the live card into view on the next render
    this.idx = -1; // the shown answer, an index into file.answers
    this.error = null;
    this.text = "";
    this.blocks = []; // the answer cut into blocks (see splitBlocks); the cursor is a block
    this.lines = [];
    this.numbers = []; this.sub = null; this.cell = null; this.itemsKey = null; // what syncText sets for a non-empty answer
    this.view = "chat"; // "chat" (the last CHAT_MAX answers, stacked) | "single" (one answer, block cursor) | "git" (F)
    this.prevView = "chat"; // the view F goes back to
    this.git = null; // the git view's changes: { answer (a steps-only answer, see gitSteps), loading, error, at }
    this.wheelRef = null; this.wheelRows = 0; this.diffLines = 0; this.widthAsked = false; // see onWheel, diffCols
    this.search = null; // the search field being typed in: { ed }
    this.chat = { ed: new TextEditor({ multiline: true }), on: false, busy: false, sel: 0 }; // the box at the bottom (i): what is typed goes to the agent
    this.freshAnswers = new Set(); // turn keys of the answers that came in live: their blocks fade in one after another
    this.known = new Set(); // keys of the cards and rows already drawn: a new one fades in (appear)
    this.fadeOn = false; // set a moment after the first load: what is there when the popup opens does not fade
    this.seenSteps = 0; // the live card's steps when the list was last at its end (the "new" chip counts from there)
    this.subs = new Map(); // the agent's sub-agents seen while the popup is open: key -> { name, state, since, late, end?, failed? }
    this.queues = new Map(Object.entries(shared("annotate.queue") ?? {})); // agent address -> messages waiting for it to be idle (see "The queue"); kept in the app's shared state, so a closed popup does not lose them
    this.drafts = new Map(Object.entries(shared("annotate.drafts") ?? {})); // agent address -> unsent text of the box; kept in the shared state too, so a closed popup keeps it
    if (this.address && this.drafts.has(this.address)) this.chat.ed.set(this.drafts.get(this.address));
    this.picker = null; // the model switcher: { sel, text } (text: a first message that waits for the choice, else null)
    this.modelAsked = new Set(); // agents whose first message already got the switcher
    this.waiting = []; // sends given up on after 10 s that the app may still deliver: { address, text, at }
    this.lastSend = new Map(); // agent address -> when a message last went to it (a future time: hold off)
    this.idleSince = new Map(); // agent address -> when it was first seen idle with a queue
    this.sendingTo = new Set(); // agents with an `hc send` of this mod in flight
    this.sentAt = 0; // when the box last sent something: the next polls are quick, so the new turn shows at once
    this.query = ""; // the applied search: its matches are lit, n / N go to the next / previous one
    this.handoff = null; // the list of agents H asks about: { targets, canStart, sel, busy }
    this.collapsed = new Set(); // chat view: turn keys of the answers folded to a few lines (z)
    this.stepsOpen = new Set(); // `${turn key}:C` / `:F`: the answers whose commands / files list is open
    this.stepOpen = new Set(); // `${turn key}:C<i>` / `:F<j>`: the commands and files drawn whole (command, diff)
    this.stepCur = null; // the cursor on the steps instead of a block: a stop of stepStops ("C", "C2", "F", "F0")
    this.diffIn = false; // the keys go to the diff of the file the cursor is on (l on an open file, h leaves)
    this.diffs = new Map(); // `${turn key}:F<j>` -> { text, model, state }: each file diff's parsed rows and its cursor
    this.diffColors = new Map(); // syntax colours from delta, per diff (lib/diffview.js syntaxColors)
    this.chatReveal = true; // scroll the chat cursor into view on the next render
    this.mode = "move"; // "move" | "visual"
    this.cur = 0;
    this.anchor = 0;
    this.count = 0;
    this.pending = null;
    this.scroll = ScrollHandle.new();
    this.comp = null; // the comment being written: { from, to, pick, kind }, under block `to`
    this.ed = null;
    this.cols = 60;
    this.childAt = [];
    this.handle.focus();
    cx.timer.after(120, () => this.handle.focus());
    // A redraw asked for from outside a handler (delta's colours arrived): this task's context outlives any render.
    cx.spawn(async (cx) => { for (;;) { await new Promise((r) => { this.wake = r; }); cx.notify(); } });
    // Esc is a command (keys.json, "mod:annotate"), not a key press: the app closes a popup on Esc itself unless a mod
    // binds it, like jobs-popup. So every Esc comes here, and the popup closes only when there is nothing to undo.
    cx.spawn(async (cx) => {
      for (;;) {
        const name = await nextCommand();
        try { if (name === "back") this.back(cx); } catch (err) { notify({ title: "Annotate", body: String(err.message ?? err).slice(0, 200), level: "error", timeout: 4000 }); }
      }
    });
    this.start(cx);
    cx.timer.every(FOLLOW_MS, (cx) => this.followFocus(cx));
  }

  // The popup follows you: when another agent gets the focus (alt-h / alt-l, the prefix keys, a click) it shows that one.
  // The agents' list and the focus are the app's live data, so this is cheap enough for a short timer. Not while a box
  // (comment, search, handoff, chat) is open: what you are writing stays with the agent it was about, and the header
  // names the agent shown. A focus that is no agent (a shell, a panel of a mod) changes nothing.
  followFocus(cx) {
    if (!this.address || this.busyBox() || appWindow()?.visible === false) return;
    const f = focused(), next = [f?.terminal, f?.agent].find((x) => x && agents().some((a) => a.address === x));
    if (next && next !== this.address) this.switchTo(next, cx);
  }

  switchTo(address, cx) {
    if (this.chat.ed.text.trim()) this.saveDraft(); // an unsent message stays with the agent it was for (an empty box never wipes one)
    this.address = address;
    this.picker = null;
    this.chat.ed.set(this.drafts.get(address) ?? ""); this.chat.err = null;
    this.file = null; this.raw = null; this.error = null; this.idx = -1; this.text = ""; this.textIdx = null;
    this.subs = new Map(); this.subsSeen = false; this.changedAt = 0; this.seenSteps = 0; this.toEnd = false; this.liveReveal = false;
    this.stepCur = null; this.diffIn = false; this.query = ""; this.pendingMsg = null; this.pendingEnd = false;
    if (this.view === "git") this.view = this.prevView; // another agent has another working tree
    this.git = null;
    this.switching = true; // blank until the new agent's file is read (no "No answer yet" flash), and nothing fades in
    this.known.clear(); this.freshAnswers.clear(); this.fadeOn = false; // load() turns it on again once it has drawn
    this.syncText();
    cx.notify();
    this.load(cx);
  }

  // ---- P / E: all the comments of Review, to the agent shown ---------------------------------------------------------
  // Review (mods/review) owns the comments and the message (its quotes, context lines, archive and Undo); this only picks
  // the agent and asks it to deliver: it makes the agent shown the one Review delivers to ("review.target", the one you
  // choose in its panel, which stays so) and runs its command (review.paste: into the prompt, nothing submitted, this
  // computer only; review.send: typed and submitted, also on other machines). Review's panel must be alive (show it once
  // after a start, ctrl-g P); when the comments are still there a moment later, it was not.
  // The comments of the shown space, as Review lists them (its isMine: no space, or this one).
  reviewCount() { const sp = spaces().find((x) => x.active)?.id ?? null; return (shared("review.items") ?? []).filter((i) => !i.space || i.space === sp).length; }

  deliverReview(mode, cx) {
    const address = this.address, count = this.reviewCount();
    if (this.busyBox() || !address) return true;
    if (!count) { notify({ title: "No comments", body: "Review has no comments to deliver.", level: "info", timeout: 3000 }); return true; }
    if (mode === "paste" && address.includes("/")) {
      notify({ title: "Can't paste there", body: "Pasting works for agents on this computer. Use E (send) for that one.", level: "warning", timeout: 5000 });
      return true;
    }
    if (this.isBlocked()) { notify({ title: "Agent is waiting for you", body: "It needs an answer first. Nothing was sent.", level: "warning", timeout: 5000 }); return true; }
    setShared("review.target", address);
    run(mode === "paste" ? "review.paste" : "review.send");
    // Review removes the comments only once delivered, and a send waits while the agent's prompt holds a draft: so this
    // only says that nothing has happened yet, after a while.
    cx.timer.after(6000, () => {
      if (this.reviewCount() >= count) notify({ title: "Nothing delivered yet", body: "Is Review's panel shown (ctrl-g P)? A send also waits while the agent's prompt has a draft.", level: "warning", timeout: 6000 });
    });
    return true;
  }

  // The model, the context the agent has used and its git branch, from claude/statusline.sh (what Claude Code reports to
  // its status line, and the branch of the agent's folder): at the left of the bottom bar, a pill with the model's name,
  // a bar and "ctx 42%" (green below 60 %, amber from 60 %, red from 85 %; the name is bold red for Fable, bold orange for Opus, dimmer for Haiku), and next to it the branch ("*" when it has
  // changes). Nothing when there is no status line of ours (or no reading yet); a part that is not known is left out.
  ctxPill(t) {
    const c = this.file?.ctx;
    if (!c) return div();
    const has = c.pct !== null && c.pct !== undefined;
    const hue = !has ? t.dim : c.pct >= 85 ? (t.ansi1 ?? t.blocked) : c.pct >= 60 ? (t.ansi3 ?? t.blocked) : (t.ansi2 ?? t.accent);
    const bar = has ? Math.max(2, Math.round(30 * Math.min(100, c.pct) / 100)) : 0;
    const pill = (hue2) => h_flex().flex_none().gap(6).items_center().h(20).px(8).rounded(10).bg(alpha(hue2, 0.13));
    const branchHue = t.ansi5 ?? t.accent;
    const model = modelTone(t, c.model);
    return h_flex().flex_none().gap(6).items_center().mr(6)
      .when(Boolean(c.model) || has, (el) => el.child(pill(hue)
        .when(Boolean(c.model), (e2) => e2.child(div().id("a-model").cursor_pointer().on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => this.openPicker(null, cx)).flex_none().max_w(170).truncate().text_size(10.5).font_medium().when(Boolean(model.bold), (e3) => e3.font_bold()).text_color(model.hue).child(c.model)))
        .when(has, (e2) => e2
          .child(div().flex_none().w(30).h(4).rounded(2).bg(alpha(hue, 0.27)).child(div().h(4).rounded(2).bg(hue).w(bar)))
          .child(div().flex_none().text_size(10.5).font_medium().text_color(hue).child(`ctx ${Math.round(c.pct)}%`)))))
      .when(Boolean(c.branch), (el) => el.child(pill(branchHue)
        .child(div().flex_none().max_w(200).truncate().text_size(10.5).font_medium().text_color(branchHue).child(`⎇ ${c.branch}${c.dirty ? "*" : ""}`))));
  }

  // The name of the agent shown, for the header.
  agentName() {
    const a = agents().find((x) => x.address === this.address);
    return a ? a.pane_name || a.tab_name || a.program?.name || a.app || null : null;
  }

  // Esc: leave the search box, the handoff box or the comment box; else clear the search, leave the selection, go a level
  // out of a block; else close the popup.
  back(cx) {
    if (this.picker) this.picker = null;
    else if (this.chat.on) this.chatEscape();
    else if (this.search) this.search = null;
    else if (this.handoff) this.handoff = null;
    else if (this.comp) this.commentEscape();
    else if (!this.frameKey("escape", cx)) return closeOverlay(this.overlay);
    cx.notify();
  }

  // From the prefix popup the app reports no focused terminal yet: look again for up to 0.6 s, as copy mode does.
  start(cx, tries = 0) {
    if (!this.address) {
      this.address = focused()?.terminal ?? null;
      // the address is only known now (the popup is given none): bring back what was left unsent in the box for it
      if (this.address && this.drafts.has(this.address) && !this.chat.ed.text) this.chat.ed.set(this.drafts.get(this.address));
    }
    if (this.address) return this.load(cx);
    if (tries > 20) return cx.notify();
    cx.timer.after(30, (cx) => this.start(cx, tries + 1));
  }

  load(cx) {
    const address = this.address;
    cx.spawn(async (cx) => {
      let raw = null, file = null, error = null;
      try { raw = await readRaw(address); file = parseAnswers(raw); }
      catch (e) { raw = null; file = null; error = String(e.message ?? e); }
      if (address !== this.address) return; // you went to another agent meanwhile: its own load is on its way
      this.raw = raw; this.file = file; this.error = error; this.switching = false;
      const list = this.file?.answers ?? [];
      this.idx = list.length - 1;
      this.chatReveal = true;
      this.syncText();
      cx.notify();
      this.trackSubs();
      // what the first render drew (known) does not fade; whatever comes in after that does
      cx.timer.after(400, () => { if (address === this.address) this.fadeOn = true; });
      if (!this.polling) { this.polling = true; this.schedulePoll(cx); }
    });
  }

  // The message just sent from the box, as a live turn (prompt, "Thinking…") until the hook's record of the turn shows
  // it (same prompt), the turn is over (a new answer), or 20 s have passed (no hook: nothing would ever replace it).
  echoTurn() {
    const m = this.pendingMsg;
    if (!m) return null;
    if (Date.now() - m.at > 20000 || this.liveTurn()?.prompt === m.text.slice(0, 4000)) { this.pendingMsg = null; return null; }
    return { prompt: m.text, at: m.at, steps: [], todos: [] };
  }

  // The turn Claude is running, or null: { prompt, at, steps }. It ends with the hook's Stop (which removes the prompt)
  // or, when that never comes, by going quiet for LIVE_STALE_MS.
  liveTurn() {
    const f = this.file;
    if (!f?.prompt || !f.live) return null;
    if (Date.now() - Math.max(f.promptAt ?? 0, this.changedAt) > LIVE_STALE_MS) return null;
    return { prompt: f.prompt, at: f.promptAt ?? null, steps: f.live.steps };
  }

  // ---- Sub-agents: the helpers the agent runs, live ----------------------------------------------------------------
  // The agents sidebar's source, with no hook and no file: `terminals()` is the app's live list, where the agent's own
  // terminal carries `records` (one per Claude Code sub-agent or background command its program reports; state working /
  // blocked / error / done / idle) and terminals started from it name it as `parent`. Remote agents are in it too. The
  // mod remembers what it saw while the popup is open, so a sub-agent that ends is shown as done (and how long it ran,
  // when it was seen start) for SUB_KEEP_MS, then dropped.

  subRecords() {
    const addr = this.address, all = addr ? terminals() : [];
    const own = all.find((k) => k.address === addr);
    const out = Object.entries(own?.records ?? {}).filter(([, v]) => v?.state)
      .map(([id, v]) => ({ key: `r:${id}`, name: v.title || id, state: v.state }));
    for (const k of all) if (k.parent === addr && k.state === "live") out.push({ key: `t:${k.address}`, name: k.name || k.template || k.program?.name || k.address, state: k.status ?? "working" });
    return out;
  }

  // One look: updates this.subs; true when something a card shows changed.
  trackSubs() {
    if (!terminals().length) return false; // the list is empty for a moment (a machine reconnecting): nothing ended
    const now = Date.now(), first = this.subsSeen !== true;
    this.subsSeen = true;
    let changed = false;
    const seen = new Set();
    for (const r of this.subRecords()) {
      const running = r.state === "working" || r.state === "blocked";
      const old = this.subs.get(r.key);
      if (running) {
        seen.add(r.key);
        if (!old || old.end) { this.subs.set(r.key, { name: r.name, state: r.state, since: now, late: first }); changed = true; }
        else if (old.state !== r.state || old.name !== r.name) { old.state = r.state; old.name = r.name; changed = true; }
      } else if (old && !old.end) { old.end = now; old.failed = r.state === "error"; changed = true; }
    }
    for (const [key, v] of this.subs) {
      if (!v.end && !seen.has(key)) { v.end = now; v.failed = false; changed = true; } // gone: finished
      else if (v.end && now - v.end > SUB_KEEP_MS) { this.subs.delete(key); changed = true; }
    }
    return changed;
  }

  // The agent waits for you (a permission prompt, a question): the app's own status of it.
  isBlocked() { return agents().find((a) => a.address === this.address)?.status === "blocked"; }

  // The command Claude runs now, when the jobs hook is on (claude/jobs-plugin): its labels on the agent's terminal, which
  // appear once a command has run for a few seconds. Only while the agent works: a label left by a crash is not shown.
  jobNow() {
    if (!this.address || !(this.liveTurn() || agents().find((a) => a.address === this.address)?.status === "working")) return null;
    const l = terminals().find((k) => k.address === this.address)?.labels ?? {};
    if (l["job.src"] !== "claude" || l["job.state"] !== "working" || !l["job.cmd"]) return null;
    return { cmd: l["job.cmd"], start: Number(l["job.start"]) || null };
  }

  // Whether the list is scrolled to its end (the geometry of the last frame); true when it cannot be read.
  atEnd() {
    try {
      const { height: view } = this.scroll.viewport_size(), { height: all } = this.scroll.content_size();
      return all <= view || this.scroll.offset().y + view >= all - 8;
    } catch { return true; }
  }

  // A card or row that fades in the first time it is drawn: drawn invisible, and the next frame (flushFade) brings the
  // opacity to 1, which the element's own transition animates natively.
  appear(el, key, delay = 0, duration = 260) {
    let v = 1;
    if (!this.known.has(key)) {
      if (this.known.size > 3000) this.known.clear();
      this.known.add(key);
      if (this.fadeOn) { v = 0; this.pendingFade = true; }
    }
    return el.opacity(v).transition("opacity", { duration, delay, easing: "ease-out" });
  }
  flushFade(cx) {
    if (!this.pendingFade || this.fadeTimer) return;
    this.fadeTimer = true;
    cx.timer.after(40, (cx) => { this.fadeTimer = false; this.pendingFade = false; cx.notify(); });
  }

  subsRunning() { return [...this.subs.values()].some((v) => !v.end); }

  // The card of the sub-agents: running ones first with a spinner, then the finished ones with a check (or a cross) and
  // the time they ran. Not interactive; the answer that follows says what they found.
  subsCard(t) {
    const list = [...this.subs.values()].sort((a, b) => Number(Boolean(a.end)) - Number(Boolean(b.end)) || a.since - b.since);
    const running = list.filter((v) => !v.end).length, green = t.ansi2 ?? t.accent, red = t.ansi1 ?? t.blocked, hue = t.working ?? t.accent;
    const dur = (ms) => { const sec = Math.round(ms / 1000); return sec >= 60 ? `${Math.floor(sec / 60)}m ${sec % 60}s` : `${sec}s`; };
    return div().id("subs").pl(18).pr(22).pt(8).pb(10).border_l(3).border_color(running ? hue : "#00000000")
      .child(div().text_size(11).font_medium().text_color(t.dim).mb(4).child(`SUB-AGENTS · ${running ? `${running} running` : "finished"}`))
      .children(list.map((v, i) => this.appear(h_flex().id(`sub${i}`).gap(8).items_center().min_w(0).px(6).py(2)
        .child(v.end
          ? div().flex_none().w(12).text_size(12).text_color(v.failed ? red : green).child(v.failed ? "✗" : "✓")
          : v.state === "blocked"
            ? div().flex_none().w(12).text_size(12).font_bold().text_color(t.blocked ?? red).child("!")
            : svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(hue).spin(900))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(v.end ? t.muted : t.foreground).child(v.name))
        .child(div().flex_none().text_size(11).text_color(v.failed ? red : t.dim)
          .child(v.end ? `${v.failed ? "failed" : "done"}${v.late ? "" : ` · ${dur(v.end - v.since)}`}` : v.state === "blocked" ? "needs you" : "running")), `sub:${v.name}:${v.since}`)));
  }

  // Reads the file again by a timer, fast while a turn is live and slowly otherwise, and not at all while the app window
  // is hidden or the last read is still running; a quiet terminal costs one small `exec` every POLL_IDLE_MS.
  schedulePoll(cx) {
    const busy = this.liveTurn() || this.compacting() || this.subsRunning() || this.blockedSeen || this.queueCount() > 0 || Date.now() - this.sentAt < 15000;
    cx.timer.after(busy ? POLL_LIVE_MS : POLL_IDLE_MS, (cx) => {
      if (appWindow()?.visible !== false) {
        // in-app data: no read, so every tick. The live card's clock redraws it every second while a turn runs.
        let changed = this.trackSubs();
        const blocked = this.isBlocked();
        if (blocked !== this.blockedSeen) { this.blockedSeen = blocked; changed = true; }
        if (this.liveTurn() || this.compacting()) changed = true; // the clocks
        const note = this.compactedNote();
        if (note !== this.noteSeen) { this.noteSeen = note; changed = true; } // the "compacted" note comes and goes
        this.drainQueues(cx);
        if (changed) cx.notify();
      }
      if (this.loading || appWindow()?.visible === false) return this.schedulePoll(cx);
      this.loading = true;
      cx.spawn(async (cx) => {
        try { await this.refresh(cx); } finally { this.loading = false; this.schedulePoll(cx); }
      });
    });
  }

  // One poll. Unlike load() it keeps the cursor: the shown answer stays (by its number), and the view follows only when
  // it was on the newest answer and nothing is being typed.
  async refresh(cx) {
    if (!this.address) return;
    const wasLive = Boolean(this.liveTurn()), address = this.address;
    let raw;
    try { raw = await readRaw(address); } catch { return; } // keep what is shown; the next tick tries again
    if (address !== this.address) return; // another agent is shown now
    if (raw === this.raw) { if (wasLive !== Boolean(this.liveTurn())) cx.notify(); return; } // a stale turn ended
    this.raw = raw;
    this.changedAt = Date.now();
    const old = this.file?.answers ?? [], keep = this.current()?.n, session = this.file?.session;
    const wasLast = this.idx === old.length - 1, idle = !this.comp && !this.handoff;
    this.file = parseAnswers(raw);
    this.error = null;
    const list = this.file?.answers ?? [];
    if (list.length > old.length) this.pendingMsg = null; // the turn you started is answered
    // An answer that arrives while the popup is open appears block by block (answerRows), not all at once.
    if (this.fadeOn && this.file?.session === session) for (const a of list) if (!old.some((o) => o.n === a.n)) this.freshAnswers.add(this.turnKeyOf(a));
    if (!this.file || this.file.session !== session) this.idx = list.length - 1;
    else if (wasLast && idle && list.length > old.length) { this.idx = list.length - 1; this.chatReveal = true; }
    else { const at = list.findIndex((a) => a.n === keep); this.idx = at >= 0 ? at : Math.min(this.idx, list.length - 1); }
    this.syncText();
    if (this.liveTurn() && wasLast) this.liveReveal = true;
    cx.notify();
  }

  // The answers the chat view shows, oldest first, and the index in file.answers of the first one.
  chatList() { return (this.file?.answers ?? []).slice(-CHAT_MAX); }
  chatBase() { return (this.file?.answers?.length ?? 0) - this.chatList().length; }

  // ctrl-t: between the chat view and the one-answer view, on the same answer.
  toggleView(cx) {
    if (this.busyBox()) return true;
    if (this.view === "git") return this.toggleGit(cx); // back to the view F came from
    if (this.view === "chat") this.view = "single";
    else {
      this.view = "chat";
      if (this.idx < this.chatBase()) { this.idx = this.chatBase(); this.syncText(); } // older than the chat shows
      this.chatReveal = true;
    }
    cx.notify();
    return true;
  }

  // ---- F: the git view ---------------------------------------------------------------------------------------------
  // The working tree's uncommitted changes (staged, unstaged and untracked files) of the agent's folder, whoever made
  // them: Claude's tools, a command, you. They are drawn by the code of an answer's files (stepsRows: a file list, each
  // file's diff with wrapping, line cursor and comments for Review), on a steps-only answer (`git: true`) that stands
  // in for the answer while the view is on (current). Read again on entering and with r; nothing polls it.

  // F: in, or back to the view it came from.
  toggleGit(cx) {
    if (this.busyBox()) return true;
    if (this.view === "git") {
      this.view = this.prevView; this.diffIn = false; this.stepCur = null;
      this.syncText(); // the answers may have changed meanwhile
      this.chatReveal = true;
      cx.notify();
      return true;
    }
    this.prevView = this.view; this.view = "git";
    this.diffIn = false;
    this.stepsOpen.add("git:F");
    this.stepCur = this.git?.answer?.steps?.length ? "F" : null; // a reload below moves it to the first file
    this.loadGit(cx);
    cx.notify();
    return true;
  }

  // Runs git where the agent's terminal is (on its machine too) and replaces the changes when it answers.
  loadGit(cx) {
    const address = this.address;
    if (!address) return;
    const g = this.git ??= { answer: null, loading: false, error: null, at: 0 };
    if (g.loading) return;
    g.loading = true; g.error = null;
    const cwd = terminals().find((k) => k.address === address)?.cwd ?? "";
    const [machine] = splitAddress(address);
    cx.spawn(async (cx) => {
      try {
        const r = await exec("sh", ["-c", GIT_SCRIPT, "sh", cwd], { on: machine, timeout: 20000 });
        if (this.address !== address || this.git !== g) return; // another agent was picked meanwhile
        if (r.stdout.startsWith("#nogit")) { g.answer = null; g.error = "Not a git folder"; }
        else {
          const steps = gitSteps(r.stdout);
          g.answer = { git: true, n: "git", at: Date.now(), text: "", steps };
          if (this.view === "git" && this.stepCur == null && steps.length) this.stepCur = "F";
        }
        g.at = Date.now();
      } catch (e) {
        if (this.git === g) g.error = `could not read the changes (${String(e).slice(0, 120)})`;
      }
      if (this.git === g) { g.loading = false; this.revealStep = true; cx.notify(); }
    });
  }

  // Keys of the git view (frameKey sends them here): the diff's own keys inside a file, j k l h y S on the list, r reads
  // again, q closes the popup, Esc or ctrl-t leave the view (F too, before this). Everything else does nothing.
  gitKeyed(key, cx) {
    if (this.diffIn) { this.diffKeyed(key, cx); return true; }
    if (key === "q") { closeOverlay(this.overlay); return true; }
    if (key === "r") { this.loadGit(cx); cx.notify(); return true; }
    if (key === "escape" || key === "ctrl-t") return this.toggleGit(cx);
    if (key === "S") return this.cycleSteps(cx);
    if (this.stepCur == null) { if (this.stepStops().length) this.focusSteps("F", cx); return true; }
    if (["j", "k", "l", "h", "up", "down", "left", "right", "y", "enter", "\r", "\n", " ", "space"].includes(key)) this.stepsKey(key, cx);
    return true;
  }

  renderGit(root, t) {
    const g = this.git, answer = this.current(), files = answer ? this.stepGroups(answer).files : [];
    const add = files.reduce((x, f) => x + f.add, 0), del = files.reduce((x, f) => x + f.del, 0);
    const meta = [this.agentName(), g?.loading ? "reading…" : null, answer ? `${files.length} file${files.length === 1 ? "" : "s"} +${add} −${del}` : null,
      files.length && this.stepCur ? this.stepWhere() : null].filter(Boolean).join(" · ");
    const children = [];
    if (answer && files.length) { this.stepsRows(children, answer, this.idx, t, "git"); this.showStep(); }
    else {
      const text = g?.error ?? (g?.loading || !answer ? "Reading the changes…" : "No uncommitted changes.");
      children.push(div().px(20).py(14).text_color(g?.error ? t.blocked : t.dim).child(text));
    }
    return root
      .child(h_flex().flex_none().h(HEADER_H).px(20).gap(8).items_center().border_b_1().border_color(t.border)
        .child(div().text_size(16).font_semibold().child("Changes"))
        .child(div().flex_1())
        .child(div().min_w(0).truncate().text_size(12).text_color(t.dim).child(meta)))
      .child(v_flex().id("annotate-body").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).py(10).children(children))
      .child(h_flex().flex_none().h(34).px(12).gap(2).items_center().border_t_1().border_color(t.border)
        .when(this.reviewCount() > 0, (el) => el
          .child(this.keyButton("g-review", "P", `Paste comments (${this.reviewCount()})`, t, (cx) => this.deliverReview("paste", cx)))
          .child(this.keyButton("g-review-send", "E", "Send", t, (cx) => this.deliverReview("send", cx))))
        .child(div().flex_1())
        .child(this.keyButton("g-reload", "r", "Reload", t, (cx) => { this.loadGit(cx); cx.notify(); }))
        .child(this.keyButton("g-back", "F", "Answers", t, (cx) => this.toggleGit(cx)))
        .child(this.button("g-close", "Esc", t, () => closeOverlay(this.overlay))));
  }

  // Chat view only, before the usual keys: the cursor walks from one answer to the next (j past the last block, k
  // before the first, gg / G to the first / last answer), z folds the answer into its
  // header (its first line shows there); j / k step over a folded answer.
  chatNav(key, cx) {
    const base = this.chatBase(), last = base + this.chatList().length - 1, count = this.count;
    const end = this.visibleBlocks() - 1;
    const hop = (i, where) => {
      this.pending = null; this.count = 0;
      if (i < base || i > last) return true;
      this.idx = i; this.syncText();
      this.mode = "move";
      this.go(where === "last" ? this.blocks.length - 1 : 0);
      if (where === "first" && this.stepStops().length) { this.stepCur = this.stepStops()[0]; this.revealStep = true; } // steps come first
      // keeps the cursor in sight; the title-at-top reveal (hidden, two steps) would flash on every hop
      this.chatReveal = "cursor";
      this.toEnd = where === "last" && i === last; // the live and sub-agent cards are below the last answer: G shows them
      cx.notify();
      return true;
    };
    if (this.pending === "g" && key === "g") return hop(base, "first");
    if (key === "G" && !count) return hop(last, "last");
    const plain = this.sub == null && this.mode === "move";
    // past the last block of the last answer: the live card, sub-agents, queue and "waiting" card are below it
    const tail = this.idx === last && (this.liveTurn() || this.echoTurn() || this.subs.size || this.queued().length || this.isBlocked());
    if (tail && plain && this.cur >= end && !count && ["j", "down", "ctrl-d", "ctrl-f"].includes(key)) { this.toEnd = true; cx.notify(); return true; }
    if ((key === "j" || key === "down") && !count && plain && this.cur >= end) return hop(this.idx + 1, "first");
    if ((key === "k" || key === "up") && !count && plain && this.cur <= 0) return hop(this.idx - 1, "last");
    // ctrl-d / ctrl-u at the end / start of an answer go on into the next / previous one, as j / k do
    if ((key === "ctrl-d" || key === "ctrl-f") && plain && this.cur >= end) return hop(this.idx + 1, "first");
    if ((key === "ctrl-u" || key === "ctrl-b") && plain && this.cur <= 0) return hop(this.idx - 1, "last");
    if (key === "z") { this.toggleFold(this.idx, cx); return true; }
    if (key === "Z") { this.foldOthers(cx); return true; }
    // a folded answer has no blocks to act on: only what makes sense for the whole answer works
    if (this.collapsed.has(this.turnKey())) {
      if (key === "y") { this.copy(this.text, "copied answer", cx); return true; }
      return ["escape", "q", "ctrl-t", "Y", "H", "/", "n", "N", "ctrl-n", "ctrl-p", "ctrl-h", "ctrl-l", "r", "ctrl-d", "ctrl-f", "ctrl-u", "ctrl-b", "g"].includes(key) ? undefined : true;
    }
    return undefined;
  }

  // In the git view the "answer" is the working tree's changes (a steps-only answer), so the steps and diff code serves it.
  current() { return this.view === "git" ? this.git?.answer ?? null : this.file?.answers?.[this.idx] ?? null; }

  // Names the answer a comment belongs to: the hook's numbers restart in a new session, so the session is part of it.
  turnKey() { return this.turnKeyOf(this.current()); }
  turnKeyOf(answer) { return answer?.git ? "git" : answer?.n == null ? null : `${this.file?.session ?? ""}:${answer.n}`; }

  syncText() {
    if (this.view === "git") return; // the answer under the git view is kept as it was; toggleGit leaves it as it was
    const text = this.current()?.text ?? "";
    if (text === this.text && this.idx === this.textIdx) return; // the same text under another index is another answer
    this.textIdx = this.idx;
    this.text = text;
    this.lines = text.split("\n");
    this.blocks = splitBlocks(text);
    for (const blk of this.blocks) blk.kids = kidsOf(blk, this.lines);
    this.numbers = numberedItems(this.blocks, this.lines); // the numbered list items, for the digit keys
    this.itemsKey = null; // the copy hints belong to the old text
    this.scroll.scroll_to_item(0);
    this.numBuf = ""; this.numAt = 0;
    this.sub = null; this.cell = null; // the cursor inside the block: an item of kids.items, and a cell of a row
    this.mode = "move"; this.cur = 0; this.anchor = 0; this.count = 0; this.pending = null; this.comp = null; this.stepCur = null; this.diffIn = false;
  }

  // ctrl-h / ctrl-l
  step(direction, cx) {
    if (this.busyBox()) return;
    const next = this.idx + direction;
    if (this.view === "chat") this.chatReveal = true;
    if (next < (this.view === "chat" ? this.chatBase() : 0) || next >= (this.file?.answers?.length ?? 0)) return;
    this.idx = next;
    this.comp = null;
    this.syncText();
    cx.notify();
  }

  // The blocks the cursor covers: just its own, or the selection.
  covered() {
    if (this.mode === "move") return [this.cur, this.cur];
    return [Math.min(this.anchor, this.cur), Math.max(this.anchor, this.cur)];
  }

  // What the covered blocks hold: see extractItems. Computed per answer and cursor, cached by both.
  items() {
    const [a, b] = this.covered(), key = `${this.current()?.n}:${a}:${b}:${this.sub}:${this.cell}`;
    if (this.itemsKey !== key) {
      this.itemsKey = key;
      const inn = this.inner();
      this.itemsList = extractItems(inn ? (inn.cell ?? inn.item).text : this.blocks.slice(a, b + 1).map((blk) => blk.source).join("\n\n"));
    }
    return this.itemsList;
  }

  // The comments drawn on the cursor's block.
  commentsAtCursor() {
    const blk = this.blocks[this.cur];
    return blk ? this.comments().filter((c) => c.anchor.lines[0] <= blk.end && c.anchor.lines[1] >= blk.start) : [];
  }

  deleteAtCursor(cx) {
    let here = this.commentsAtCursor();
    const inn = this.inner();
    if (inn) {
      const x = inn.cell ?? inn.item;
      here = here.filter((c) => c.anchor.span && c.anchor.span[0] < x.end && c.anchor.span[1] > x.start);
    }
    if (here.length === 0) return;
    const ids = new Set(here.map((c) => c.id));
    setShared("review.items", (shared("review.items") ?? []).filter((i) => !ids.has(i.id)));
    notify({ title: "Annotate", body: here.length === 1 ? "comment deleted" : `${here.length} comments deleted`, timeout: 1500 });
    cx.notify();
  }

  // D: every comment on this answer, its diffs' too (the ones still in Review's list; no undo).
  deleteAll(cx) {
    const all = this.allCommentsFor(this.current());
    if (all.length === 0) return;
    const ids = new Set(all.map((c) => c.id));
    setShared("review.items", (shared("review.items") ?? []).filter((i) => !ids.has(i.id)));
    notify({ title: "Annotate", body: all.length === 1 ? "comment deleted" : `${all.length} comments deleted`, timeout: 1500 });
    cx.notify();
  }

  copyItem(item, cx) { this.copy(item.text, `copied ${item.kind}`, cx); }

  // How many blocks of the current answer are drawn: all, none for an answer folded into its header (chat view).
  visibleBlocks() {
    if (this.view === "git") return 0; // changes only: no blocks to go on to
    return this.view === "chat" && this.collapsed.has(this.turnKey()) ? 0 : this.blocks.length;
  }

  // Z: fold every answer but the one under the cursor; again, when they already are, to open them all. Folding the
  // others moves the answer, so its title is brought to the top (one jump, like opening the popup).
  foldOthers(cx) {
    if (this.busyBox()) return;
    const keep = this.turnKey();
    const others = this.chatList().map((a) => this.turnKeyOf(a)).filter((k) => k !== keep);
    if (others.every((k) => this.collapsed.has(k))) others.forEach((k) => this.collapsed.delete(k));
    else others.forEach((k) => this.collapsed.add(k));
    this.collapsed.delete(keep);
    this.chatReveal = true;
    cx.notify();
  }

  // z, or the chevron of an answer's header: fold it into its header, or open it. Nothing scrolls.
  toggleFold(n, cx) {
    if (this.busyBox()) return;
    if (n !== this.idx) { this.idx = n; this.syncText(); }
    const turn = this.turnKey();
    if (!turn) return;
    this.collapsed.has(turn) ? this.collapsed.delete(turn) : this.collapsed.add(turn);
    this.go(this.cur); this.mode = "move"; // the cursor may have been in the part that is hidden now
    cx.notify();
  }

  go(index) { this.cur = Math.max(0, Math.min(this.visibleBlocks() - 1, index)); this.sub = null; this.cell = null; this.stepCur = null; this.diffIn = false; }

  // What the cursor is on inside its block: { kids, item, cell } or null (on the whole block).
  inner() {
    const kids = this.blocks[this.cur]?.kids;
    if (!kids || this.sub == null) return null;
    const item = kids.items[this.sub];
    return { kids, item, cell: this.cell == null ? null : item.cells?.[this.cell] ?? null };
  }

  // A digit key: the numbered list item with that number, the first one at or after the cursor, else the first.
  jumpNumber(n) {
    const hits = this.numbers.filter((x) => x.num === n);
    if (hits.length === 0) return false;
    const at = hits.find((x) => x.block >= this.cur) ?? hits[0];
    this.mode = "move";
    this.go(at.block);
    this.sub = at.sub;
    return true;
  }

  // l: into the block, then into the row's cells (a table) or the items nested in the item (a list); h: back out.
  // In a table's cells l goes right and h left (the first cell's h leaves); in a list's nested items j / k walk them.
  enter(cx) {
    const kids = this.blocks[this.cur]?.kids;
    if (!kids || this.mode !== "move") return false;
    const cells = this.sub == null ? null : kids.items[this.sub].cells;
    if (this.sub == null) this.sub = 0;
    else if (this.cell == null) { if (cells?.length) this.cell = 0; }
    else if (kids.kind === "row") this.cell = Math.min(this.cell + 1, cells.length - 1);
    return this.shown(cx);
  }

  leave(cx) {
    const kids = this.blocks[this.cur]?.kids;
    if (this.cell != null) this.cell = kids?.kind === "row" && this.cell > 0 ? this.cell - 1 : null;
    else if (this.sub != null) this.sub = null;
    else return false;
    return this.shown(cx);
  }

  // Esc: all the way out of the block.
  leaveAll(cx) {
    if (this.sub == null) return false;
    this.sub = null; this.cell = null;
    return this.shown(cx);
  }

  // j / k inside a block: the next item (a table: the same cell of the next row; in a list's nested items: the next
  // nested item). Stops at the ends.
  move(delta) {
    const kids = this.blocks[this.cur].kids, clamp = (v, n) => Math.max(0, Math.min(n - 1, v));
    if (this.cell != null && kids.kind === "item") { this.cell = clamp(this.cell + delta, kids.items[this.sub].cells.length); return; }
    this.sub = clamp(this.sub + delta, kids.items.length);
    if (this.cell != null) this.cell = Math.min(this.cell, Math.max(0, (kids.items[this.sub].cells?.length ?? 1) - 1));
  }

  // Where the cursor is, for the header: "row 2/5 · cell 1/3".
  where() {
    if (this.stepCur != null) return this.stepWhere();
    const inn = this.inner();
    if (!inn) return null;
    const n = inn.kids.items.length;
    return `${inn.kids.kind} ${this.sub + 1}/${n}` + (inn.cell ? ` · ${inn.kids.kind === "item" ? "sub-item" : "cell"} ${this.cell + 1}/${inn.item.cells.length}` : "");
  }


  heading(dir, times) {
    let i = this.cur;
    for (let r = 0; r < times; r++) {
      let n = i + dir;
      while (n >= 0 && n < this.blocks.length && !/^ {0,3}#{1,6}\s/.test(this.lines[this.blocks[n].start - 1])) n += dir;
      if (n < 0 || n >= this.blocks.length) break;
      i = n;
    }
    this.go(i);
  }

  // What y and c carry: the covered blocks' source, with the blank lines between them.
  picked() {
    const inn = this.inner();
    if (inn) {
      const x = inn.cell ?? inn.item, a = inn.cell ? inn.cell.a : inn.item.a, b = inn.cell ? inn.cell.a : inn.item.b;
      const row = (n) => n - 1;
      return {
        text: x.text, kind: "lines", lines: [a, b], span: [x.start, x.end], block: this.blocks[this.cur].start,
        part: inn.cell ? (inn.kids.kind === "item" ? "subitem" : "cell") : inn.kids.kind,
        range: { start: { row: row(a), col: 0 }, end: { row: row(b), col: Math.max(0, this.lines[b - 1].length - 1) } },
      };
    }
    const [from, to] = this.covered();
    const first = this.blocks[from], last = this.blocks[to];
    if (!first) return { text: "", kind: "lines", range: null };
    const text = this.lines.slice(first.start - 1, last.end).join("\n");
    const row = (n) => n - 1;
    return { text, kind: "lines", lines: [first.start, last.end], range: { start: { row: row(first.start), col: 0 }, end: { row: row(last.end), col: Math.max(0, this.lines[last.end - 1].length - 1) } } };
  }

  // c: a comment box under the covered blocks. The frame stays open; Enter saves, Esc drops it.
  startComment(cx) {
    if (this.busyBox()) return;
    const pick = this.picked();
    if (pick.text.trim() === "") return notify({ title: "Annotate", body: "Nothing to comment on", level: "warning" });
    const [from, to] = this.covered();
    const same = (a) => a.lines?.[0] === pick.lines[0] && a.lines[1] === pick.lines[1]
      && (pick.span ? a.span?.[0] === pick.span[0] && a.span[1] === pick.span[1] && a.block === pick.block : !a.span);
    this.openComposer({ from, to, pick, kind: null }, this.existing(same));
    this.mode = "move";
    cx.notify();
  }

  // The last comment of this answer in Review's list whose anchor `same` accepts: c on exactly what it is on edits it.
  existing(same) {
    const turn = this.turnKey();
    return (shared("review.items") ?? []).filter((i) => i.anchor?.terminal === this.address && i.anchor.turn === turn && same(i.anchor)).pop() ?? null;
  }

  // The comment box for `comp`, filled with `old` (a comment to edit: its card is hidden while the box is open, Enter
  // writes over it) or empty.
  openComposer(comp, old) {
    this.comp = { ...comp, kind: old?.kind ?? comp.kind, edit: old?.id ?? null };
    this.ed = new TextEditor({ multiline: true });
    this.ed.set(old?.comment ?? "");
    this.reveal = true;
  }

  // Enter on an edited comment: its text and tag change in place (same id, place in Review's list). False when Review
  // no longer has it (sent meanwhile): the caller adds it as a new one.
  updateComment(comment, kind) {
    const items = shared("review.items") ?? [];
    if (!this.comp.edit || !items.some((i) => i.id === this.comp.edit)) return false;
    setShared("review.items", items.map((i) => (i.id === this.comp.edit ? { ...i, comment, kind } : i)));
    return true;
  }

  // Esc in the comment box: insert mode -> vim normal mode; from normal mode it closes the box (as in the chat box)
  commentEscape() {
    const ed = this.ed;
    if (ed.mode !== "normal") ed.handle({ key: ed.normalKey, modifiers: {} }, ed.normalKey);
    else if (ed.pending) ed.pending = "";
    else this.comp = null;
  }

  commentKey(e, cx) {
    const c = this.comp;
    const k = (e.keystroke ?? e.key ?? "").toLowerCase();
    if (e.key === "escape") { this.commentEscape(); cx.notify(); }
    else if (e.key === "enter" && !e.modifiers?.shift) { this.saveComment(); cx.notify(); }
    // ctrl-t, not Tab: the app takes Tab (focus) before a mod sees it
    else if (k === "ctrl-t") { c.kind = nextKind(c.kind); cx.notify(); }
    else if (this.ed.handle(e, k, { paste: () => cx.read_from_clipboard() ?? "" }) !== NONE) cx.notify();
    cx.stop_propagation();
  }

  // Review's own item shape (mods/review, "State"), plus `anchor` for the frame to find it again.
  saveComment() {
    const comment = this.ed.text.trim();
    if (!comment) return;
    const { pick, kind } = this.comp;
    const pane = panes().find((p) => p.terminal === this.address);
    if (this.comp.diff) return this.saveDiffComment(comment, kind, pane);
    if (this.updateComment(comment, kind)) { this.comp = null; return; }
    setShared("review.sent", null); // a new comment ends the Undo of the last batch (an edit does not, as in Review)
    setShared("review.items", [...(shared("review.items") ?? []), {
      id: newId(), at: Date.now(), space: spaceOf(this.address), text: pick.text, comment, kind,
      terminal: this.address, machine: splitAddress(this.address)[0], cwd: pane?.cwd ?? null,
      title: pane?.title ?? null, program: pane?.program?.name ?? null, branch: pane?.branch ?? null,
      anchor: { terminal: this.address, turn: this.turnKey(), lines: pick.lines, ...(pick.span ? { span: pick.span, block: pick.block, part: pick.part } : {}) },
    }]);
    this.comp = null;
  }

  removeComment(id, cx, ids = null) {
    setShared("review.items", (shared("review.items") ?? []).filter((i) => (ids ? !ids.has(i.id) : i.id !== id)));
    cx.notify();
  }

  // The comments Review still holds for this answer.
  comments() { return this.commentsFor(this.current()); }
  // All of an answer's comments in Review: on its blocks, and on the diffs of its files (anchor.file). What D deletes and
  // the counts show; commentsFor (blocks only) is what the answer's rows draw.
  allCommentsFor(answer) {
    const turn = this.turnKeyOf(answer);
    return (shared("review.items") ?? []).filter((i) => i.anchor?.terminal === this.address && i.anchor.turn === turn && (i.anchor.lines || i.anchor.file));
  }
  commentsFor(answer) {
    const turn = this.turnKeyOf(answer);
    return (shared("review.items") ?? []).filter((i) => i.anchor?.terminal === this.address && i.anchor.turn === turn && i.anchor.lines);
  }

  // A click puts the cursor on that block; the keys stay with this view.
  clickBlock(i, cx) {
    if (this.busyBox()) return;
    this.mode = "move"; this.go(i);
    this.handle.focus();
    cx.notify();
  }

  // Returns true when the key was ours.
  frameKey(key, cx) {
    this.wheelRef = null; this.wheelRows = 0; // the window goes back to the cursor, which a key reveals
    if (key === "F") return this.toggleGit(cx);
    if (this.view === "git" && !["P", "E", "ctrl-t"].includes(key)) return this.gitKeyed(key, cx);
    if (key === "ctrl-t") return this.toggleView(cx);
    if (key === "H") return this.startHandoff(cx);
    if (key === "/") return this.startSearch(cx);
    if (key === "i") return this.startChat(cx);
    if (key === "M") return this.openPicker(null, cx);
    if (key === "P" || key === "E") return this.deliverReview(key === "P" ? "paste" : "send", cx);
    if (key === "S") return this.cycleSteps(cx);
    if ((key === "n" || key === "N") && this.query) return this.findNext(key === "n" ? 1 : -1, cx);
    if (key === "ctrl-n" || key === "ctrl-p") return this.nextComment(key === "ctrl-n" ? 1 : -1, cx);
    if (this.diffIn) { const r = this.diffKeyed(key, cx); if (r !== undefined) return r; }
    if (this.stepCur != null) { const r = this.stepsKey(key, cx); if (r !== undefined) return r; }
    else if ((key === "k" || key === "up") && this.cur === 0 && this.sub == null && this.mode === "move" && !this.count && this.stepStops().length) {
      return this.focusSteps(this.stepStops().at(-1), cx); // above the first block: the steps (the last open one)
    }
    if (this.view === "chat") { const r = this.chatNav(key, cx); if (r !== undefined) return r; }
    const count = this.count;
    const times = Math.max(1, count || 1);
    if (this.numbers.length > 0 && /^[0-9]$/.test(key)) {
      // With numbered lists the digits jump to them (12: two digits within 0.7 s); counts are for answers without any.
      const now = Date.now();
      this.numBuf = (now - this.numAt < 700 ? this.numBuf : "") + key;
      this.numAt = now;
      if (this.jumpNumber(Number(this.numBuf))) return this.shown(cx);
      this.numBuf = key;
      return this.jumpNumber(Number(key)) ? this.shown(cx) : true;
    }
    if (/^[1-9]$/.test(key) || (key === "0" && count > 0)) { this.count = count * 10 + Number(key); return true; }
    this.count = 0;
    if (this.pending === "g") {
      this.pending = null;
      if (key === "g") { this.go(count ? count - 1 : 0); return this.shown(cx); }
    }
    switch (key) {
      case "escape":
        if (this.query) { this.query = ""; cx.notify(); return true; }
        if (this.mode !== "move") { this.mode = "move"; return this.shown(cx); }
        return this.leaveAll(cx);
      case "l": case "right": return this.enter(cx) || true;
      case "h": case "left": return this.leave(cx) || true;
      case "j": case "down": if (this.sub != null) this.move(times); else this.go(this.cur + times); return this.shown(cx);
      case "k": case "up": if (this.sub != null) this.move(-times); else this.go(this.cur - times); return this.shown(cx);
      case "ctrl-d": case "ctrl-f": this.go(this.cur + 5 * times); return this.shown(cx);
      case "ctrl-u": case "ctrl-b": this.go(this.cur - 5 * times); return this.shown(cx);
      case "ctrl-h": this.step(-1, cx); return true;
      case "ctrl-l": this.step(1, cx); return true;
      case "g": this.pending = "g"; this.count = count; return true;
      case "G": this.go(count ? count - 1 : this.blocks.length - 1); return this.shown(cx);
      case "{": this.heading(-1, times); return this.shown(cx);
      case "}": this.heading(1, times); return this.shown(cx);
      case "v": case "V": if (this.sub != null) return true; this.anchor = this.cur; this.mode = this.mode === "visual" ? "move" : "visual"; return this.shown(cx);
      case "o":
        if (this.mode === "move") return false;
        [this.anchor, this.cur] = [this.cur, this.anchor]; return this.shown(cx);
      case "y": this.copy(this.picked().text, "copied", cx); this.mode = "move"; return this.shown(cx);
      case "Y": this.copy(this.text, "copied answer", cx); return true;
      case "c": this.startComment(cx); return true;
      case "d": this.deleteAtCursor(cx); return true;
      case "D": this.deleteAll(cx); return true;
      case "r": this.load(cx); return true;
      case "q": closeOverlay(this.overlay); return true;
      default: {
        const item = this.items()[ITEM_KEYS.indexOf(key)];
        if (item && key.length === 1) { this.copyItem(item, cx); return true; }
        return false;
      }
    }
  }

  copy(text, what, cx) {
    if (text.trim() === "") return;
    cx.write_to_clipboard(text);
    notify({ title: "Annotate", body: what, level: "success", timeout: 1500 });
  }

  // Redraw and bring the cursor's block into view.
  shown(cx) {
    this.scroll.scroll_to_item(this.childAt[this.cur] ?? this.cur);
    cx.notify();
    return true;
  }

  onKey(e, cx) {
    if (this.picker) return this.pickerKey(e, cx);
    if (this.chat.on) return this.chatKey(e, cx);
    if (this.search) return this.searchKey(e, cx);
    if (this.handoff) return this.handoffKey(e, cx);
    if (this.comp) return this.commentKey(e, cx);
    const name = frameKeyName(e);
    if (name && this.frameKey(name, cx)) {
      // The app closes a popup on Esc unless the key is stopped here: Esc that only clears a search, a selection or a
      // level of a block must not close it (frameKey closes it itself when there is nothing left to clear).
      if (e.key === "escape") cx.stop_propagation();
      return;
    }
    if (e.key === "escape") closeOverlay(this.overlay);
  }


  // A list is drawn one row per item, and per nested item, each its own Markdown (so each can be tinted: a highlight on
  // the text of one big rendering is not reliable for list items). The row under the cursor is lit, rows with a
  // comment on them are tinted purple.
  listRows(blk, n, answer, here, inn, t, pt, comp) {
    const rows = [];
    blk.kids.items.forEach((it, i) => {
      for (const [j, r] of [[null, it.row], ...it.cells.map((c, k) => [k, c.row])]) {
        const on = inn && this.sub === i && this.cell === j;
        const noted = here.some((c) => c.anchor.span && c.anchor.block === blk.start && c.anchor.span[0] < r.end && c.anchor.span[1] > r.start);
        rows.push({ r, el: div().id(`lr-${answer.n}-${n}-${i}-${j ?? "x"}`).ml(r.depth * 18).pl(6).pr(4).py(1).rounded(4).border_l(2)
          .border_color(on ? t.accent : noted ? pt[SCOPE.part] + "aa" : "#00000000")
          .when(on, (el) => el.bg(alpha(t.accent, 0.22)))
          .when(!on && noted, (el) => el.bg(pt[SCOPE.part] + "26"))
          .child(TextView.markdown(`annotate-md-${answer.n}-${n}-${i}-${j ?? "x"}`, r.src).selectable(true)) });
      }
    });
    // A comment on a part goes right under its item (under the item's nested items when it covers them), the box for
    // a new one too; the rest of the list is not pushed apart. Comments on the whole block stay under the block.
    const after = rows.map(() => []);
    const lastRow = (span) => rows.reduce((at, { r }, k) => (span[0] < r.end && span[1] > r.start ? k : at), -1);
    for (const c of here) {
      if (!c.anchor.span || c.anchor.block !== blk.start) continue;
      const k = lastRow(c.anchor.span);
      if (k >= 0) after[k].push(this.commentCard(c, pt, pt[KINDS.find((x) => x.id === c.kind)?.color] ?? pt.ansi3, rows[k].r.depth * 18 + 10));
    }
    if (comp?.pick.span && comp.pick.block === blk.start) {
      const k = lastRow(comp.pick.span);
      if (k >= 0) { after[k].push(this.composer(pt, rows[k].r.depth * 18 + 10)); }
    }
    return v_flex().gap(1).children(rows.flatMap(({ el }, k) => [el, ...after[k]]));
  }

  // The badge that says what a comment is on: BLOCK, or the part (ROW, CELL, ITEM, LINE).
  scopePill(pt, part, label) {
    const hue = pt[part ? SCOPE.part : SCOPE.block];
    return div().h(18).px(7).flex().items_center().rounded(9).bg(hue + "26").text_size(10.5).font_semibold().text_color(hue)
      .child((part ? "↳ " : "") + label.toUpperCase());
  }

  // One line: the badges, the comment (it wraps in its own column) and Delete; a part also quotes its text below.
  commentCard(c, pt, color, indent = null) {
    const kind = KINDS.find((x) => x.id === c.kind);
    const part = Boolean(c.anchor?.span);
    const hue = pt[part ? SCOPE.part : SCOPE.block];
    return h_flex().id(`fc-${c.id}`).ml(indent ?? (part ? 38 : 18)).mr(indent == null ? 22 : 0).my(3).rounded(8).overflow_hidden().bg(pt.background).border_1().border_color(pt.border)
      .child(div().w(4).flex_none().bg(hue))
      .child(v_flex().flex_1().min_w(0).px(9).py(5).gap(3)
        .child(h_flex().gap(7).items_start()
          .child(h_flex().flex_none().gap(5).items_center().h(20)
            .child(this.scopePill(pt, part, part ? c.anchor.part ?? "part" : "block"))
            .when(Boolean(kind), (el) => el.child(h_flex().gap(4).items_center().h(18).px(6).rounded(9).border_1().border_color(color)
              .child(div().w(6).h(6).rounded(3).bg(color).flex_none())
              .child(div().text_size(10.5).font_medium().text_color(color).child(kind.label)))))
          .child(div().flex_1().min_w(0).pt(1).text_size(13).text_color(pt.foreground).child(c.comment))
          .child(div().id(`fc-x-${c.id}`).flex_none().px(6).h(20).flex().items_center().rounded(5).text_size(11).text_color(pt.dim)
            .cursor_pointer().hover((s) => s.bg(pt.ansi1 + "22").text_color(pt.ansi1))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => this.removeComment(c.id, cx))
            .child("Delete")))
        .when(part, (el) => el.child(div().px(6).py(1).rounded(4).bg(pt.popover).text_size(11).text_color(pt.dim).truncate()
          .child(String(c.text).split("\n")[0]))));
  }

  composer(pt, indent = null) {
    const chip = (k) => {
      const on = this.comp.kind === k.id;
      return div().id(`fk-${k.id}`).h(22).px(9).flex().items_center().rounded(11).border_1().cursor_pointer().text_size(12)
        .border_color(on ? pt[k.color] : pt.border).bg(on ? pt.selected : pt.popover).text_color(on ? pt[k.color] : pt.muted)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { this.comp.kind = on ? null : k.id; cx.notify(); })
        .child(k.label);
    };
    const pick = this.comp.pick, part = Boolean(pick.span || this.comp.diff);
    const hue = pt[part ? SCOPE.part : SCOPE.block];
    const d = this.comp.diff;
    const label = d ? `${d.side === "old" ? "old " : ""}${d.start === d.end ? `line ${d.start}` : `lines ${d.start}–${d.end}`}`
      : part ? pick.part ?? "part" : pick.lines && pick.lines[1] > pick.lines[0] && this.comp.to > this.comp.from ? "blocks" : "block";
    return h_flex().id("annotate-compose").ml(indent ?? (part ? 38 : 18)).mr(indent == null ? 22 : 0).my(4).rounded(10).overflow_hidden().bg(pt.background).border_1().border_color(hue)
      .child(div().w(4).flex_none().bg(hue))
      .child(v_flex().flex_1().min_w(0).p(10).gap(8)
        .child(h_flex().gap(6).items_center().flex_wrap()
          .child(div().text_size(11.5).font_medium().text_color(pt.dim).child(this.comp.edit ? "EDIT COMMENT ON" : "COMMENT ON"))
          .child(this.scopePill(pt, part, label))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(pt.dim).child(String(pick.text).split("\n")[0])))
        .child(h_flex().gap(6).items_center().flex_wrap()
          .child(div().text_size(11.5).font_medium().text_color(pt.dim).child("TAG"))
          .children(KINDS.map(chip)))
        .child(div().id("fc-field").w_full().px(10).py(8).rounded(8).bg(pt.popover).border_1().border_color(hue + "88")
          .on_size_change((size, cx) => {
            const cols = colsFor(size.width / settings().zoom - 22, 14);
            if (cols !== this.cols) (this.cols = cols), cx.notify();
          })
          .child(fieldBox(pt, this.ed, { cols: this.cols, size: 14, placeholder: "What should change?" })))
        .child(div().text_size(11.5).text_color(pt.dim).child("↵ save · ⇧↵ new line · ctrl-t tag · esc cancel")));
  }

  button(id, label, t, handler) {
    return div().id(id).px(6).h(22).flex().items_center().rounded(6).text_size(11).text_color(t.muted)
      .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => handler(cx))
      .child(label);
  }

  // A button that shows its key in the accent color: `y Copy`, `Newer ]`.
  keyButton(id, key, label, t, handler, after = false) {
    const k = div().text_color(t.accent).font_medium().child(key);
    return h_flex().id(id).px(6).h(22).gap(3).items_center().rounded(6).text_size(11).text_color(t.muted)
      .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => handler(cx))
      .when(!after, (el) => el.child(k))
      .child(div().child(label))
      .when(after, (el) => el.child(k));
  }

  message(root, t, text) {
    return root.bg(t.chrome).p(14).child(div().text_color(this.error ? t.blocked : t.dim).child(text));
  }

  // The running turn as one card under the answers: the prompt, a "working" line and the latest commands and file
  // changes as they arrive (the hook's steps so far; the answer's text only comes with its Stop, which replaces the card
  // with the answer). Not interactive: the cursor reaches the turn once it is an answer.
  liveCard(live, t) {
    const g = this.stepGroups(live), mono = (el) => el.font_family("monospace").text_size(12);
    const green = t.ansi2 ?? t.accent, red = t.ansi1 ?? t.blocked, hue = t.working ?? t.accent;
    const count = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
    const summary = [g.notes.length ? count(g.notes.length, "message") : null, g.commands.length ? count(g.commands.length, "command") : null, g.files.length ? count(g.files.length, "file") : null]
      .filter(Boolean).join(" · ");
    const spin = (n) => svg("mods/workspace-chrome/spinner.svg").size(n).flex_none().text_color(hue).spin(900);
    const now = Date.now(), job = this.jobNow();
    const elapsed = live.at ? clock((now - live.at) / 1000) : null;
    // the newest steps, a command by its first line, a file by its path and size of change; each keeps its index in the
    // turn's steps, so a step that was drawn once does not fade again when the list slides
    const recent = live.steps.map((s, n) => ({ s, n })).filter(({ s }) => s.t === "bash" || s.t === "edit" || s.t === "text").slice(-LIVE_STEPS);
    // what it is doing now: the command that has run for a while (jobs hook), else thinking or working
    const label = div().flex_none().text_size(12).font_medium().text_color(hue).child(job ? "Running" : live.steps.length ? "Working…" : "Thinking…")
      .when(!job && !live.steps.length, (el) => el.loop("opacity", { from: 0.45, to: 1, period: 1400 }));
    // what it runs now, after the label and the clock of the turn: the command with how long it has run
    const jobRow = job
      ? h_flex().flex_1().min_w(0).gap(6).items_center()
        .child(mono(div().flex_1().min_w(0).truncate().text_color(t.muted)).child(String(job.cmd).split("\n")[0]))
        .when(Boolean(job.start), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(clock(now / 1000 - job.start))))
      : div().flex_1();
    const todos = live.todos ?? [], done = todos.filter((x) => x.s === "completed").length;
    const first = Math.max(0, todos.findIndex((x) => x.s !== "completed")); // the current one, else the first not done
    const from = todos.length > 10 ? Math.min(Math.max(0, first - 2), todos.length - 10) : 0, shown = todos.slice(from, from + 10);
    const plan = todos.length && done < todos.length ? v_flex().mt(6).px(8).py(6).rounded(8).bg(t.background).border_1().border_color(t.border)
      .child(h_flex().gap(8).items_center().mb(3)
        .child(div().flex_none().text_size(10.5).font_medium().text_color(t.dim).child("TASKS"))
        .child(div().flex_none().text_size(11).text_color(t.muted).child(`${done}/${todos.length}`))
        .child(div().flex_none().w(56).h(4).rounded(2).bg(t.border).child(div().h(4).rounded(2).bg(done === todos.length ? green : hue).w(Math.round(56 * done / todos.length)).transition("width", { duration: 300, easing: "ease-out" }))))
      .when(from > 0, (el) => el.child(div().text_size(11).text_color(t.dim).pl(20).child(`${from} earlier`)))
      .children(shown.map((x, i) => this.appear(h_flex().id(`td${from + i}`).gap(8).items_center().min_w(0).py(1)
        .child(x.s === "in_progress" ? spin(12)
          : div().flex_none().w(12).text_size(12).text_color(x.s === "completed" ? green : t.dim).child(x.s === "completed" ? "✓" : "○"))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(x.s === "in_progress" ? t.foreground : x.s === "completed" ? t.dim : t.muted)
          .child(x.s === "in_progress" ? x.a || x.c : x.c)), `td:${x.c}`)))
      .when(from + 10 < todos.length, (el) => el.child(div().text_size(11).text_color(t.dim).pl(20).child(`${todos.length - from - 10} more`))) : null;
    return this.appear(div().id("live").pl(18).pr(22).pt(12).pb(12).border_l(3).border_color(t.accent), "live")
      .child(div().mb(8).px(10).py(6).rounded(8).bg(t.background).border_1().border_color(t.border)
        .child(div().text_size(10.5).font_medium().text_color(t.dim).mb(2).child("YOU"))
        .child(this.promptBody(`live-${live.prompt.length}`, live.prompt, t)))
      .child(h_flex().gap(8).items_center().min_w(0).mb(4)
        .child(spin(13))
        .child(label)
        .when(Boolean(elapsed), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(elapsed)))
        .child(jobRow)
        .when(Boolean(summary), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(`· ${summary}`))))
      .children(recent.map(({ s, n }) => this.appear(s.t === "text"
        ? h_flex().id(`lv${n}`).gap(8).items_center().min_w(0).px(6).py(1)
          .child(div().flex_none().w(12).text_size(11.5).text_color(t.dim).child("¶"))
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(s.text.split("\n").find((l) => l.trim()) ?? ""))
        : s.t === "bash"
        ? h_flex().id(`lv${n}`).gap(8).items_center().min_w(0).px(6).py(1)
          .child(div().flex_none().w(12).text_size(11.5).text_color(s.ok ? green : red).child(s.ok ? "✓" : "✗"))
          .child(mono(div().flex_1().min_w(0).truncate().text_color(t.muted)).child(String(s.desc || s.cmd).split("\n")[0]))
        : h_flex().id(`lv${n}`).gap(8).items_center().min_w(0).px(6).py(1)
          .child(div().flex_none().w(12).text_size(11.5).text_color(green).child("✎"))
          .child(mono(div().flex_1().min_w(0).truncate().text_color(t.muted)).child(s.path))
          .child(div().flex_none().text_size(11.5).text_color(green).child(`+${s.add ?? 0}`))
          .child(div().flex_none().text_size(11.5).text_color(red).child(`−${s.del ?? 0}`)), `lv:${live.at}:${n}`)))
      .when(Boolean(plan), (el) => el.child(plan));
  }

  // Compaction of the conversation (claude/answers.mjs `compacting` / `compacted`, from Claude Code's PreCompact and
  // SessionStart "compact" hooks): while it runs { at, trigger }, a quarter of an hour at most (a missed end), and for a
  // minute after it a note that it is done.
  compacting() { const c = this.file?.compacting; return c && Date.now() - c.at < 15 * 60 * 1000 ? c : null; }
  compactedNote() { const c = this.file?.compacted; return Boolean(c && !this.file?.compacting && Date.now() - c.at < 60 * 1000); }

  compactCard(t) {
    const run = this.compacting(), hue = t.working ?? t.accent, green = t.ansi2 ?? t.accent;
    if (run) {
      return this.appear(div().id("compacting").pl(18).pr(22).py(10).border_l(3).border_color(hue), "compacting")
        .child(h_flex().gap(8).items_center().min_w(0)
          .child(svg("mods/workspace-chrome/spinner.svg").size(13).flex_none().text_color(hue).spin(900))
          .child(div().flex_none().text_size(12).font_medium().text_color(hue).child(run.trigger === "auto" ? "Auto-compacting the conversation…" : "Compacting the conversation…"))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(clock((Date.now() - run.at) / 1000)))
          .child(div().flex_1()));
    }
    if (!this.compactedNote()) return null;
    return this.appear(div().id("compacted").pl(18).pr(22).py(8), `compacted:${this.file.compacted.at}`)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_none().w(13).text_size(12).text_color(green).child("✓"))
        .child(div().flex_none().text_size(12).text_color(t.muted).child("Context compacted")));
  }

  // The agent waits for you: a card in the colour of "needs you", its dot pulsing. No key: you go to its pane yourself.
  blockedCard(t) {
    const hue = t.blocked ?? t.ansi3;
    return this.appear(div().id("blocked").mx(18).mr(22).my(8).px(12).py(8).rounded(8).bg(alpha(hue, 0.13)).border_1().border_color(alpha(hue, 0.4)), "blocked")
      .child(h_flex().gap(8).items_center()
        .child(div().flex_none().size(8).rounded(4).bg(hue).loop("opacity", { from: 0.3, to: 1, period: 1200 }))
        .child(div().flex_none().text_size(12.5).font_semibold().text_color(hue).child("Waiting for you"))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child("it needs an approval or an answer in its terminal")));
  }

  // No answer yet and no turn running (a new conversation): the message, and the chat box to start it (its first message
  // asks for the model, see firstMessage).
  renderEmpty(root, t, text) {
    return root
      .child(h_flex().flex_none().h(HEADER_H).px(20).gap(8).items_center().border_b_1().border_color(t.border)
        .child(div().text_size(16).font_semibold().child("Annotate"))
        .child(div().flex_1())
        .child(div().min_w(0).truncate().text_size(12).text_color(t.dim).child(this.agentName() ?? "")))
      .child(div().flex_1().min_h(0).p(20).text_color(t.dim).child(text))
      .child(this.chatBar(t))
      .child(h_flex().flex_none().h(34).px(12).gap(2).items_center().border_t_1().border_color(t.border)
        .child(this.ctxPill(t))
        .child(div().flex_1())
        .child(this.button("a-close", "Esc", t, () => closeOverlay(this.overlay))));
  }

  // No answer yet but a turn is running (the first one of a session): just the card.
  renderLiveOnly(root, t, live) {
    return root
      .child(h_flex().flex_none().h(HEADER_H).px(20).gap(8).items_center().border_b_1().border_color(t.border)
        .child(div().text_size(16).font_semibold().child("Annotate"))
        .child(div().flex_1())
        .child(div().min_w(0).truncate().text_size(12).text_color(t.dim).child([this.agentName(), "working"].filter(Boolean).join(" · "))))
      .child(v_flex().id("annotate-body").flex_1().min_h(0).overflow_y_scrollbar().child(this.liveCard(live, t)).when(this.subs.size > 0, (el) => el.child(this.subsCard(t))).when(this.queued().length > 0, (el) => el.child(this.queueCard(this.queued(), t))).when(this.isBlocked(), (el) => el.child(this.blockedCard(t))))
      .child(this.chatBar(t))
      .child(h_flex().flex_none().h(34).px(12).gap(2).items_center().border_t_1().border_color(t.border)
        .child(this.ctxPill(t))
        .child(div().flex_1())
        .child(this.button("a-close", "Esc", t, () => closeOverlay(this.overlay))));
  }

  // The chat view: the last answers one under the other, newest at the bottom, each with the prompt that led to it. The
  // answer the cursor is in is drawn block by block like the single view (so h / l, selections and comments work the
  // same); the others are plain Markdown, with their comments under them. Click one to move the cursor into it.
  renderChat(root, t, cx) {
    const list = this.chatList(), base = this.chatBase(), pad = (n) => String(n).padStart(2, "0");
    const rows = [];
    this.childAt = [];
    let activeAt = 0;
    list.forEach((a, i) => {
      const n = base + i, on = n === this.idx, at = new Date(a.at), folded = this.collapsed.has(this.turnKeyOf(a));
      const pick = (_e, cx) => { if (n !== this.idx && !this.busyBox()) { this.idx = n; this.syncText(); cx.notify(); } };
      if (on) activeAt = rows.length;
      const lit = on && !this.chat.on; // the accent of the answer the cursor is in: off while you type in the chat box
      // A folded answer is only this header: the chevron, "answer N", and the first line of the answer.
      // the count of comments on a folded answer, in the colour of the comment cards (block scope, or part scope when all are)
      const notes = folded ? this.allCommentsFor(a) : [], noteHue = t[notes.length && notes.every((c) => c.anchor.span || c.anchor.file) ? SCOPE.part : SCOPE.block];
      const chevron = div().id(`afc${i}`).flex_none().w(16).h(18).flex().items_center().justify_center().rounded(4).cursor_pointer()
        .text_color(lit ? t.accent : t.dim).hover((s) => s.bg(t.hover))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => this.toggleFold(n, cx))
        .child(folded ? "▸" : "▾");
      rows.push(div().id(`ah${i}`).pl(18).pr(22).pt(12).pb(folded ? 10 : 4).border_l(3).border_color(lit ? t.accent : "#00000000")
        .on_mouse_down("left", pick)
        .when(Boolean(a.prompt) && !folded, (el) => el.child(div().mb(8).px(10).py(6).rounded(8).bg(t.background).border_1().border_color(t.border)
          .child(div().text_size(10.5).font_medium().text_color(t.dim).mb(2).child("YOU"))
          .child(this.promptBody(`a${a.n}`, a.prompt, t))))
        .child(h_flex().gap(6).items_center().min_w(0)
          .child(chevron)
          .child(div().flex_none().text_size(11).text_color(lit ? t.accent : t.dim).child(`answer ${n + 1} · ${pad(at.getHours())}:${pad(at.getMinutes())}`))
          .when(folded, (el) => el.child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.muted).child(firstLine(a.text))))
          .when(folded && notes.length > 0, (el) => el.child(div().flex_none().h(18).px(7).flex().items_center().rounded(9)
            .bg(noteHue + "26").text_size(10.5).font_semibold().text_color(noteHue).child(String(notes.length))))));
      if (!folded) this.stepsRows(rows, a, n, t, `ast${i}`);
      if (!folded) this.answerRows(rows, a, t, on ? null : pick);
      rows.push(div().id(`as${i}`).h(1).bg(t.border));
    });
    const live = this.liveTurn() ?? this.echoTurn();
    if (live) rows.push(this.liveCard(live, t));
    const compact = this.compactCard(t);
    if (compact) rows.push(compact);
    if (this.subs.size) rows.push(this.subsCard(t));
    const queued = this.queued();
    if (queued.length) rows.push(this.queueCard(queued, t));
    const waiting = this.isBlocked();
    if (waiting) rows.push(this.blockedCard(t));
    // new steps arrived while the view followed the newest answer: keep the card in sight (the bottom of the list)
    if (live && this.liveReveal && !this.chatReveal) this.scroll.scroll_to_item(rows.length - 1);
    this.liveReveal = false;
    if (this.revealStep || this.revealDiff) this.chatReveal = false; // the cursor is on the steps: they are what to show
    if (this.chatReveal && !this.comp) {
      // true: the answer's title at the top of the view, so the answer itself is in sight. A scroll area only reveals
      // "with the least scroll", which would leave the title at the bottom edge when it is below the view; so go to the end
      // first, and then reveal the title from below, which puts it at the top. "cursor": just keep the cursor in sight.
      const reveal = this.chatReveal;
      this.chatReveal = false;
      if (reveal === "cursor") this.scroll.scroll_to_item(this.childAt[this.cur] ?? activeAt);
      else {
        // The list is invisible while it moves, so the two steps are not seen (a frame or two).
        this.hideBody = true;
        this.scroll.scroll_to_item(rows.length - 1);
        cx.timer.after(REVEAL_MS, (cx) => {
          this.scroll.scroll_to_item(activeAt);
          cx.notify();
          cx.timer.after(REVEAL_MS, (cx) => { this.hideBody = false; cx.notify(); });
        });
      }
    }
    // G goes to the end of the list, where the live card, the sub-agents and the "waiting" card are; after the cursor's
    // own scroll above, so this one wins
    if (this.pendingEnd && live) { this.pendingEnd = false; this.toEnd = true; } // you just sent a message: show it
    if (this.toEnd) {
      this.toEnd = false;
      if (live || compact || this.subs.size || waiting || queued.length) this.scroll.scroll_to_item(rows.length - 1);
    }
    // The chip: something is going on below the view. Counted from the last time the list was at its end.
    const active = Boolean(live) || Boolean(this.compacting()) || this.subsRunning() || waiting || queued.length > 0, atEnd = this.atEnd();
    if (atEnd || !live) this.seenSteps = live?.steps.length ?? 0;
    const fresh = live ? Math.max(0, live.steps.length - this.seenSteps) : 0;
    const chipEl = active && !atEnd ? this.appear(div().id("a-newchip").absolute().bottom(104).right(28).h(26).px(11).flex().items_center().gap(6).rounded(13)
      .bg(waiting ? (t.blocked ?? t.accent) : t.accent).text_size(11.5).font_semibold().text_color(t.popover).cursor_pointer()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { this.toEnd = true; cx.notify(); })
      .child(`↓ ${waiting ? "needs you" : live ? "working" : this.compacting() ? "compacting" : queued.length ? "queued" : "sub-agents"}${fresh ? ` · ${fresh} new` : ""}`), "chip") : null;
    this.flushFade(cx);
    this.showStep();
    const items = this.comp || this.stepCur != null || this.collapsed.has(this.turnKey()) ? [] : this.items();
    const notes = this.allCommentsFor(this.current()); // for D
    const meta = [this.agentName(), this.mode === "visual" ? "VISUAL" : null, this.where(), `chat · last ${list.length} answers`, waiting ? "needs you" : live ? "working" : null, this.subsRunning() ? "sub-agents" : null].filter(Boolean).join(" · ");
    return root
      .child(h_flex().flex_none().h(HEADER_H).px(20).gap(8).items_center().border_b_1().border_color(t.border)
        .child(div().text_size(16).font_semibold().child("Annotate"))
        .child(div().flex_1())
        .child(div().min_w(0).truncate().text_size(12).text_color(t.dim).child(meta)))
      .child(v_flex().id("annotate-body").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).opacity(this.hideBody ? 0 : 1).children(rows))
      .when(Boolean(this.search), (el) => el.child(this.searchBar(t)))
      .when(Boolean(this.handoff), (el) => el.child(this.handoffPanel(t)))
      .child(this.chatBar(t))
      .child(h_flex().flex_none().h(34).px(12).gap(2).items_center().border_t_1().border_color(t.border)
        .child(this.ctxPill(t))
        .child(this.keyButton("a-copy", "Y", "Copy", t, (cx) => this.copy(this.text, "copied answer", cx)))
        .when(this.stepCur == null, (el) => el.child(this.keyButton("a-comment", "c", "Comment", t, (cx) => this.startComment(cx))))
        .child(this.keyButton("a-fold", "z", "Fold", t, (cx) => this.toggleFold(this.idx, cx)))
        .child(this.keyButton("a-fold-rest", "Z", "Fold rest", t, (cx) => this.foldOthers(cx)))
        .when(Boolean(this.current()?.steps?.length), (el) => el.child(this.keyButton("a-steps", "S", "Steps", t, (cx) => this.cycleSteps(cx))))
        .child(this.keyButton("a-git", "F", "Changes", t, (cx) => this.toggleGit(cx)))
        .child(this.keyButton("a-handoff", "H", "Hand off", t, (cx) => this.startHandoff(cx)))
        .when(this.reviewCount() > 0, (el) => el
          .child(this.keyButton("a-review", "P", `Paste comments (${this.reviewCount()})`, t, (cx) => this.deliverReview("paste", cx)))
          .child(this.keyButton("a-review-send", "E", "Send", t, (cx) => this.deliverReview("send", cx))))
        .when(this.stepCur == null && this.commentsAtCursor().length > 0, (el) => el.child(this.keyButton("a-delete", "d", "Delete comment", t, (cx) => this.deleteAtCursor(cx))))
        .when(notes.length > 0, (el) => el.child(this.keyButton("a-delete-all", "D", `Delete all (${notes.length})`, t, (cx) => this.deleteAll(cx))))
        .child(items.length > 0 ? this.itemsBar(items, t) : div().flex_1())
        .child(this.keyButton("a-view", "^t", "Single answer", t, (cx) => this.toggleView(cx), true))
        .child(this.searchHint(t))
        .child(this.button("a-close", "Esc", t, () => closeOverlay(this.overlay))))
      // Scrolled up while something goes on below: a chip, click (or G) goes to the end. It floats over the list, above
      // the chat box (which is 1 to 5 rows high, so roughly).
      .when(Boolean(chipEl), (el) => el.child(chipEl));
  }

  // ---- Steps: the commands and file changes of an answer's turn, folded above it --------------------------------
  // Two groups, each a title row that opens into a list: the commands Claude ran, and the files it changed (every edit
  // of one file, by a tool or by a command, joined into one entry). The cursor walks onto them like onto blocks: k
  // above the first block (or j from the answer before, in the chat view) reaches them; stepCur is then a stop ("C" the
  // commands' title, "C<i>" a command, "F" the files' title, "F<j>" a file) and no block is lit.

  // An answer's steps as the groups: notes [{ i, s }] (what Claude wrote between tool calls), commands [{ i, s }] (i:
  // index in steps) and files [{ path, diffs, add, del, created, cut }] in the order they were first changed; `more`: steps not kept, `moreFiles`: changed files not listed.
  stepGroups(answer) {
    this.groupCache ??= new WeakMap();
    let g = this.groupCache.get(answer);
    if (g) return g;
    const steps = answer?.steps ?? [], files = new Map();
    g = { notes: [], commands: [], files: [], more: 0, moreFiles: 0 };
    steps.forEach((s, i) => {
      if (s.t === "text") g.notes.push({ i, s });
      else if (s.t === "bash") g.commands.push({ i, s });
      else if (s.t === "more") { if (s.what) g.moreFiles += s.count ?? 0; else g.more += s.count ?? 0; }
      else if (s.t === "edit") {
        let f = files.get(s.path);
        if (!f) files.set(s.path, f = { path: s.path, diffs: [], add: 0, del: 0, created: Boolean(s.created), cut: false, status: s.status });
        if (s.diff) f.diffs.push(s.diff);
        f.add += s.add ?? 0; f.del += s.del ?? 0; f.cut ||= Boolean(s.cut);
      }
    });
    g.files = [...files.values()];
    this.groupCache.set(answer, g);
    return g;
  }

  // Where the cursor can be among an answer's steps, in order (see above). Empty when it has none, or is folded in the
  // chat view.
  stepStops(answer = this.current()) {
    const turn = this.turnKeyOf(answer);
    if (!turn || (this.view === "chat" && this.collapsed.has(turn))) return [];
    const g = this.stepGroups(answer), stops = [];
    if (g.notes.length) { stops.push("N"); if (this.stepsOpen.has(`${turn}:N`)) g.notes.forEach((_c, i) => stops.push(`N${i}`)); }
    if (g.commands.length) { stops.push("C"); if (this.stepsOpen.has(`${turn}:C`)) g.commands.forEach((_c, i) => stops.push(`C${i}`)); }
    if (g.files.length) { stops.push("F"); if (this.stepsOpen.has(`${turn}:F`)) g.files.forEach((_f, j) => stops.push(`F${j}`)); }
    return stops;
  }

  // The open set and key of a stop: a title opens its list (stepsOpen), an entry its whole command or diff (stepOpen).
  stopSet(stop) { return stop.length === 1 ? this.stepsOpen : this.stepOpen; }
  stopKey(stop, answer = this.current()) { return `${this.turnKeyOf(answer)}:${stop}`; }

  // The header's "where": commands, command 2/5, files, file 1/3.
  stepWhere() {
    const g = this.stepGroups(this.current()), stop = this.stepCur;
    if (stop === "N") return "messages";
    if (stop === "C") return "commands";
    if (stop === "F") return "files";
    if (stop[0] === "N") return `message ${+stop.slice(1) + 1}/${g.notes.length}`;
    return stop[0] === "C" ? `command ${+stop.slice(1) + 1}/${g.commands.length}` : `file ${+stop.slice(1) + 1}/${g.files.length}`;
  }

  // What y copies on a stop: a command, a file's diffs, or all of a group.
  stopText(stop) {
    const g = this.stepGroups(this.current());
    const fileText = (f) => [f.path, ...f.diffs].join("\n");
    if (stop === "N") return g.notes.map((n) => n.s.text).join("\n\n");
    if (stop[0] === "N") return g.notes[+stop.slice(1)]?.s.text ?? "";
    if (stop === "C") return g.commands.map((c) => `$ ${c.s.cmd}`).join("\n");
    if (stop === "F") return g.files.map(fileText).join("\n\n");
    return stop[0] === "C" ? g.commands[+stop.slice(1)]?.s.cmd ?? "" : fileText(g.files[+stop.slice(1)] ?? { path: "", diffs: [] });
  }

  focusSteps(stop, cx) {
    this.stepCur = stop; this.diffIn = false; this.mode = "move"; this.sub = null; this.cell = null; this.count = 0; this.pending = null;
    this.revealStep = true; // render scrolls its row into view once the rows are built
    cx.notify();
    return true;
  }

  // Off the steps, onto the answer's first block.
  leaveSteps(cx) { this.go(0); return this.shown(cx); }

  // Keys with the cursor on the steps. j k move (past the ends onto the answer, or the answer before in the chat view),
  // l / Enter / Space open, h closes (on a closed entry: back to its group's title), y copies the entry or the group.
  // Keys that move elsewhere leave the steps (undefined: frameKey goes on); the ones about blocks do nothing.
  stepsKey(key, cx) {
    const stops = this.stepStops(), at = stops.indexOf(this.stepCur);
    if (at < 0) { this.stepCur = null; return undefined; } // the list was closed under it, or the answer folded
    const stop = this.stepCur, title = stop.length === 1, set = this.stopSet(stop), k = this.stopKey(stop), open = set.has(k);
    switch (key) {
      case "j": case "down":
        if (at < stops.length - 1) return this.focusSteps(stops[at + 1], cx);
        if (this.visibleBlocks() > 0) return this.leaveSteps(cx);
        return true;
      case "k": case "up":
        if (at > 0) return this.focusSteps(stops[at - 1], cx);
        if (this.view === "chat") { this.go(0); return undefined; } // chatNav: k on the first block goes to the answer before
        return true;
      case "l": case "right":
        if (!open) { set.add(k); return this.focusSteps(stop, cx); }
        if (stop[0] === "F" && !title) return this.enterDiff(stop, cx);
        return title && stops[at + 1]?.[0] === stop ? this.focusSteps(stops[at + 1], cx) : true;
      case "h": case "left":
        if (open) { set.delete(k); return this.focusSteps(stop, cx); }
        return title ? true : this.focusSteps(stop[0], cx);
      case "enter": case "\r": case "\n": case " ": case "space":
        open ? set.delete(k) : set.add(k);
        return this.focusSteps(stop, cx);
      case "y": {
        const what = stop === "N" ? "messages" : stop[0] === "N" ? "message" : stop === "C" ? "commands" : stop === "F" ? "diffs" : stop[0] === "C" ? "command" : "diff";
        this.copy(this.stopText(stop), `copied ${what}`, cx);
        return true;
      }
      case "escape":
        if (this.query) return undefined;
        return this.leaveSteps(cx);
    }
    if (["z", "Z", "g", "G", "Y", "D", "r", "q", "ctrl-h", "ctrl-l", "ctrl-d", "ctrl-u", "ctrl-f", "ctrl-b"].includes(key)) { this.stepCur = null; return undefined; }
    return true;
  }

  // S: the cursor's answer's files (its commands when it changed none) go closed -> listed -> every one open -> closed,
  // to read all its changes in a row; the cursor goes to their title. Opens a folded answer.
  cycleSteps(cx) {
    if (this.busyBox()) return true;
    const a = this.current(), turn = this.turnKey(), g = this.stepGroups(a);
    const group = g.files.length ? "F" : g.commands.length ? "C" : g.notes.length ? "N" : null;
    if (!turn || !group) { notify({ title: "Annotate", body: "No messages, commands or edits in this answer", level: "warning", timeout: 2000 }); return true; }
    const keys = (group === "F" ? g.files : group === "N" ? g.notes : g.commands).map((_x, i) => `${turn}:${group}${i}`);
    if (!this.stepsOpen.has(`${turn}:${group}`)) this.stepsOpen.add(`${turn}:${group}`);
    else if (!keys.every((k) => this.stepOpen.has(k))) keys.forEach((k) => this.stepOpen.add(k));
    else { this.stepsOpen.delete(`${turn}:${group}`); keys.forEach((k) => this.stepOpen.delete(k)); }
    if (this.view === "chat" && this.collapsed.delete(turn)) this.go(this.cur);
    return this.focusSteps(group, cx);
  }

  // A click on a group's title or an entry of answer n: the cursor goes there and it opens or closes.
  clickStep(n, stop, cx) {
    if (this.busyBox()) return;
    if (n !== this.idx) { this.idx = n; this.syncText(); }
    if (!this.turnKey()) return;
    const set = this.stopSet(stop), k = this.stopKey(stop);
    set.has(k) ? set.delete(k) : set.add(k);
    this.handle.focus();
    this.focusSteps(stop, cx);
    this.revealStep = false; // it was clicked: it is in sight, and scrolling would move it under the mouse
  }

  // The steps of answer n (an index into file.answers) as rows of the scroll area, pushed onto `children`: per group a
  // title ("4 commands", "2 files +12 −3"), and while open one row per entry; an open entry is followed by its whole
  // command, or its diff. Rows the cursor can be on carry its bar; for the cursor's answer stepRowAt maps a stop to its
  // index in `children`.
  stepsRows(children, answer, n, t, id) {
    const active = n === this.idx;
    if (active) this.stepRowAt = {};
    const g = this.stepGroups(answer);
    if (!g.notes.length && !g.commands.length && !g.files.length) return;
    const turn = this.turnKeyOf(answer);
    const plural = (x, w) => `${x} ${w}${x === 1 ? "" : "s"}`;
    const green = t.ansi2 ?? t.accent, red = t.ansi1 ?? t.blocked;
    const mono = (el) => el.font_family("monospace").text_size(12);
    const small = (color, text) => div().flex_none().text_size(11.5).text_color(color).child(text);
    // a row of the steps: the cursor's bar at its left, like a block's
    const row = (key, stop) => {
      const on = active && this.stepCur === stop && !this.diffIn && !this.chat.on;
      if (active && stop) this.stepRowAt[stop] = children.length;
      return div().id(key).pl(18).pr(22).border_l(3).border_color(on ? t.accent : "#00000000");
    };
    const click = (stop) => (_e, cx) => { cx.stop_propagation(); this.clickStep(n, stop, cx); };
    const line = (key, stop) => h_flex().id(key).gap(8).items_center().min_w(0).px(6).py(1).rounded(4).cursor_pointer()
      .hover((el) => el.bg(t.hover)).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(click(stop));
    const copyButton = (key, text, what) => div().id(key).flex_none().px(6).rounded(4).text_size(11).text_color(t.dim).hover((x) => x.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); this.copy(text, `copied ${what}`, cx); })
      .child("copy");
    const title = (stop, label, extra) => {
      const open = this.stepsOpen.has(`${turn}:${stop}`);
      children.push(row(`${id}-${stop}`, stop).pt(2).pb(open ? 0 : 2).child(line(`${id}-${stop}t`, stop).px(4)
        .child(div().flex_none().w(12).text_color(t.dim).child(open ? "▾" : "▸"))
        .child(div().text_size(11.5).text_color(t.dim).child(label))
        .children(extra)));
      return open;
    };
    if (g.notes.length && title("N", plural(g.notes.length, "message"), [])) {
      g.notes.forEach(({ s }, i) => {
        const stop = `N${i}`, on = this.stepOpen.has(`${turn}:${stop}`);
        const label = s.text.split("\n").find((l) => l.trim()) ?? "";
        children.push(row(`${id}-${stop}`, stop).child(line(`${id}-${stop}h`, stop).ml(16).when(on, (el) => el.bg(t.background))
          .child(div().flex_none().w(10).text_color(t.dim).child(on ? "▾" : "¶"))
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.muted).child(label))
          .when(on, (el) => el.child(copyButton(`${id}-${stop}c`, s.text, "message")))));
        if (on) children.push(row(`${id}-${stop}b`, null).child(div().ml(34).mr(4).mb(4).child(this.promptBody(`${id}-${stop}-${s.id ?? i}`, s.text, t))));
      });
    }
    const failed = g.commands.filter((c) => !c.s.ok).length;
    if (g.commands.length && title("C", plural(g.commands.length, "command"), failed ? [small(red, `${failed} failed`)] : [])) {
      g.commands.forEach(({ s }, i) => {
        const stop = `C${i}`, on = this.stepOpen.has(`${turn}:${stop}`);
        const label = s.cmd.split("\n")[0] + (s.cmd.includes("\n") ? " …" : "");
        children.push(row(`${id}-${stop}`, stop).child(line(`${id}-${stop}h`, stop).ml(16).when(on, (el) => el.bg(t.background))
          .child(div().flex_none().w(10).text_color(s.ok ? t.dim : red).child(on ? "▾" : "$"))
          .child(mono(div().flex_1().min_w(0).truncate().text_color(s.ok ? t.foreground : red).child(label)))
          .when(Boolean(s.bg), (el) => el.child(small(t.dim, "background")))
          .when(Boolean(s.desc), (el) => el.child(small(t.dim, s.desc).max_w(260).truncate()))
          .when(on, (el) => el.child(copyButton(`${id}-${stop}c`, s.cmd, "command")))));
        if (on) children.push(row(`${id}-${stop}b`, null).child(mono(v_flex().ml(34).mr(4).mb(4).px(8).py(4).rounded(6).bg(t.background)
          .border_1().border_color(t.border)).children(s.cmd.split("\n").map((l) => div().child(l || " ")))));
      });
      if (g.more) children.push(row(`${id}-Cm`, null).child(div().ml(16).px(6).text_size(11.5).text_color(t.dim)
        .child(`${plural(g.more, "more step")} not kept (the turn's limit)`)));
    }
    const add = g.files.reduce((x, f) => x + f.add, 0), del = g.files.reduce((x, f) => x + f.del, 0);
    // comments on a file's diff, counted on its folded row and on the folded files line, as a folded answer counts its own
    const noted = new Map(g.files.map((f) => [f.path, this.diffComments(answer, f.path, t, f.diffs.join("\n")).length]));
    const notedAll = [...noted.values()].reduce((x, y) => x + y, 0);
    const badge = (count) => div().flex_none().h(18).px(7).flex().items_center().rounded(9).bg(t[SCOPE.part] + "26")
      .text_size(10.5).font_semibold().text_color(t[SCOPE.part]).child(String(count));
    const filesOpen = this.stepsOpen.has(`${turn}:F`);
    if (g.files.length && title("F", plural(g.files.length, "file"), [add > 0 && small(green, `+${add}`), del > 0 && small(red, `−${del}`),
      !filesOpen && notedAll > 0 && badge(notedAll)].filter(Boolean))) {
      g.files.forEach((f, j) => {
        const stop = `F${j}`, on = this.stepOpen.has(`${turn}:${stop}`);
        // a file of the git view is coloured by its state (fff's way: staged green, deleted red, renamed purple, untracked
        // cyan, modified amber), with the state's word after the name; the counts follow the name, the buttons are at the right
        const hue = statusHue(f.status, t);
        children.push(row(`${id}-${stop}`, stop).child(line(`${id}-${stop}h`, stop).ml(16).when(on, (el) => el.bg(t.background))
          .child(div().flex_none().w(10).text_color(hue ?? t.dim).child(on ? "▾" : f.created ? "+" : "~"))
          .child(mono(div().min_w(0).truncate().text_color(hue ?? t.foreground).child(f.path)))
          .when(Boolean(hue), (el) => el.child(small(hue, f.status.replace("_", " "))))
          .when(!hue && f.created, (el) => el.child(small(t.dim, "new")))
          .when(f.add > 0, (el) => el.child(small(green, `+${f.add}`)))
          .when(f.del > 0, (el) => el.child(small(red, `−${f.del}`)))
          .when(!on && noted.get(f.path) > 0, (el) => el.child(badge(noted.get(f.path))))
          .child(div().flex_1())
          .when(on, (el) => el.child(copyButton(`${id}-${stop}c`, f.diffs.join("\n"), "diff")))));
        if (on) this.fileDiffRows(children, answer, n, f, stop, `${id}-${stop}`, t);
      });
      if (g.moreFiles) children.push(row(`${id}-Fm`, null).child(div().ml(16).px(6).text_size(11.5).text_color(t.dim)
        .child(`${plural(g.moreFiles, "more changed file")} not listed`)));
    }
    children.push(div().id(`${id}-end`).h(4));
  }

  // ---- A file's diff (lib/diffview.js): rows of the scroll area, a line cursor inside, comments for Review ---------

  // The parsed diff of file stop `stop` of an answer, and its cursor: kept per answer and file, parsed again only when
  // its text changes.
  diffOf(answer, f, stop) {
    const key = this.stopKey(stop, answer), text = f.diffs.join("\n");
    let d = this.diffs.get(key);
    if (!d || d.text !== text) {
      const model = parseDiff(text);
      this.diffs.set(key, d = { text, model, state: newDiffCursor(model) });
    }
    return d;
  }

  // The file the cursor is on, as { f, d } (d: its diff), or null.
  cursorDiff() {
    const stop = this.stepCur;
    if (!stop || stop[0] !== "F" || stop.length === 1) return null;
    const f = this.stepGroups(this.current()).files[+stop.slice(1)];
    return f && f.diffs.length ? { f, d: this.diffOf(this.current(), f, stop) } : null;
  }

  // l on an open file: the keys go to its diff, the cursor on its first line.
  enterDiff(stop, cx) {
    const cd = this.cursorDiff();
    if (!cd || cd.d.model.stops.length === 0) return true;
    clampCursor(cd.d.model, cd.d.state);
    this.diffIn = true; this.revealDiff = true;
    cx.notify();
    return true;
  }

  // Keys while in a diff: lib/diffview.js diffKey moves, selects (v), copies (y) and asks for a comment (c); h, or Esc
  // with no selection, gives the keys back to the file's row. Keys it doesn't know do nothing here.
  diffKeyed(key, cx) {
    const cd = this.cursorDiff();
    if (!cd) { this.diffIn = false; return true; }
    const page = Math.max(4, Math.floor((POPUP_H - HEADER_H - 80) / rowHeightFor(settings().font_size ?? 13)));
    if (key === "q") { closeOverlay(this.overlay); return true; }
    if (key === "d") return this.deleteDiffComments(cd, cx);
    const r = diffKey(cd.d.model, cd.d.state, key, { page });
    if (r.exit || (!r.handled && key === "escape")) { endVisual(cd.d.state); return this.focusSteps(this.stepCur, cx); }
    // keys about the answers (another answer, reload, fold, copy it, delete all, the next comment) leave the diff and go on
    if (!r.handled && ["ctrl-h", "ctrl-l", "r", "z", "Z", "Y", "D", "ctrl-n", "ctrl-p"].includes(key)) {
      endVisual(cd.d.state); this.diffIn = false;
      return undefined;
    }
    if (r.copy != null) this.copy(r.copy, "copied lines", cx);
    if (r.comment) this.startDiffComment(cd.f, r.comment, cx);
    if (r.moved) this.revealDiff = true;
    if (r.handled) cx.notify();
    return true;
  }

  // A click on a diff row (answer n, file stop): the cursor goes into that diff, on that row; shift extends a selection.
  clickDiffRow(n, stop, row, e, cx) {
    if (this.busyBox()) return;
    this.wheelRef = null; this.wheelRows = 0; // the cursor is where it was clicked, and so is the window
    if (n !== this.idx) { this.idx = n; this.syncText(); }
    const f = this.stepGroups(this.current()).files[+stop.slice(1)];
    if (!f) return;
    const d = this.diffOf(this.current(), f, stop);
    this.focusSteps(stop, cx);
    this.revealStep = false;
    moveCursor(d.model, d.state, row, Boolean(e?.modifiers?.shift));
    this.diffIn = true;
    this.handle.focus();
    cx.notify();
  }

  // c in a diff: the comment box under the range's last line; it goes to Review with a file reference (saveDiffComment).
  startDiffComment(f, range, cx) {
    if (this.busyBox()) return;
    // the same lines: the same side and numbers, and the same diff rows (a line number repeats when a file was edited
    // more than once in the turn); comments made before `rows` was kept match on the numbers only
    const sig = diffSig(f.diffs.join("\n"));
    const same = (a) => a.file === f.path && (!a.sig || a.sig === sig) && a.side === range.side && a.start === range.start && a.end === range.end
      && (!a.rows || (a.rows[0] === range.rows[0] && a.rows[1] === range.rows[1]));
    this.openComposer({ diff: { stop: this.stepCur, path: f.path, ...range }, pick: { text: range.snippet }, from: -1, to: -1, kind: null }, this.existing(same));
    cx.notify();
  }

  // Review's item for a comment on diff lines: the lines (with their markers) as its text, and a reference
  // "@path#L10-12" (on the old side: "(removed lines)" after it) for the agent. `anchor.file` finds it again here.
  saveDiffComment(comment, kind, pane) {
    const cd0 = this.cursorDiff(), sig = this.current()?.git && cd0 ? diffSig(cd0.f.diffs.join("\n")) : undefined; // see diffSig
    const d = this.comp.diff, lines = d.start === d.end ? `${d.start}` : `${d.start}-${d.end}`;
    const ext = d.path.includes(".") ? d.path.split(".").pop().toLowerCase() : "txt";
    if (!this.updateComment(comment, kind)) setShared("review.sent", null), setShared("review.items", [...(shared("review.items") ?? []), {
      id: newId(), at: Date.now(), space: spaceOf(this.address), text: d.snippet, comment, kind,
      ref: `@${d.path}#L${lines}${d.side === "old" ? " (removed lines)" : ""}`, lang: ext,
      terminal: this.address, machine: splitAddress(this.address)[0], cwd: pane?.cwd ?? null,
      title: pane?.title ?? null, program: pane?.program?.name ?? null, branch: pane?.branch ?? null,
      // rows: the diff rows it is on (line numbers repeat when one file was edited more than once in the turn); oldStart /
      // newStart: the first line of each side, for a hunk header over the lines (mods/review cardDiff)
      anchor: { terminal: this.address, turn: this.turnKey(), file: d.path, side: d.side, start: d.start, end: d.end,
        rows: d.rows, oldStart: d.oldStart, newStart: d.newStart, sig },
    }]);
    const cd = this.cursorDiff();
    if (cd) endVisual(cd.d.state);
    this.comp = null;
  }

  // d in a diff: the comments on the cursor's line (or the selected lines) of this file, on the side each was made on.
  deleteDiffComments(cd, cx) {
    const { model, state } = cd.d, [a, b] = state.visual ? [Math.min(state.anchor, state.cur), Math.max(state.anchor, state.cur)] : [state.cur, state.cur];
    const rows = model.rows.slice(a, b + 1), turn = this.turnKey(), sig = diffSig(cd.f.diffs.join("\n"));
    const hits = (shared("review.items") ?? []).filter((i) => i.anchor?.terminal === this.address && i.anchor.turn === turn && i.anchor.file === cd.f.path
      && (!i.anchor.sig || i.anchor.sig === sig)
      && (i.anchor.rows ? i.anchor.rows[0] <= b && i.anchor.rows[1] >= a
        : rows.some((r) => { const x = i.anchor.side === "old" ? r.old : r.new; return x !== undefined && x >= i.anchor.start && x <= i.anchor.end; })));
    if (hits.length === 0) return true;
    this.removeComment(null, cx, new Set(hits.map((i) => i.id)));
    endVisual(state);
    notify({ title: "Annotate", body: hits.length === 1 ? "comment deleted" : `${hits.length} comments deleted`, timeout: 1500 });
    return true;
  }

  // The comments Review still holds on a file of an answer, as lib/diffview.js draws them.
  // `text`: the file's diff, to tell the git view's comments made on another state of it (diffSig) from these.
  diffComments(answer, path, t, text) {
    const turn = this.turnKeyOf(answer), sig = text == null ? null : diffSig(text);
    return (shared("review.items") ?? []).filter((i) => i.anchor?.terminal === this.address && i.anchor.turn === turn && i.anchor.file === path
      && (!i.anchor.sig || i.anchor.sig === sig) && i.id !== this.comp?.edit) // the comment being edited is drawn as the box
      .map((i) => ({ id: i.id, side: i.anchor.side, start: i.anchor.start, end: i.anchor.end, rows: i.anchor.rows, text: i.comment,
        kind: KINDS.find((k) => k.id === i.kind)?.label, color: t[KINDS.find((k) => k.id === i.kind)?.color] ?? t[SCOPE.part] }));
  }

  // An open file's diff under its row (all its edits, one after the other): one scroll row per diff line, its comment
  // cards, and the comment box while one is written. For the file the cursor is in, diffRowAt maps a diff row to its
  // index in `children`.
  fileDiffRows(children, answer, n, f, stop, id, t) {
    // indented like the steps' entries: the row padding and its bar (18 + 3), then the entry's own indent
    const pad = (el) => div().pl(21).pr(22).child(div().ml(34).mr(4).child(el));
    if (!f.diffs.length) {
      children.push(pad(div().px(6).text_size(11.5).text_color(t.dim).child(f.cut ? "diff not kept (the turn's limit)" : "no diff")));
      return;
    }
    const d = this.diffOf(answer, f, stop), active = n === this.idx && this.stepCur === stop;
    const colors = syntaxColors(d.model, { path: f.path, theme: t, cache: this.diffColors, base: t.popover, done: () => this.wake?.() });
    const comp = this.comp?.diff && active && this.comp.diff.stop === stop ? this.comp : null;
    // A long diff is built only around the cursor (diffElements `window`; spacers stand for the rest), so a key press costs
    // what is near it, not the file's length. The window follows the mouse wheel too (onWheel). Other open files show their
    // first rows only.
    const total = d.model.rows.length, half = DIFF_WINDOW;
    let win = null;
    if (total > 2 * half + 100) {
      const centre = active ? Math.max(0, Math.min(total - 1, d.state.cur + this.wheelRows)) : half;
      win = [Math.max(0, centre - half), centre + half];
    }
    const { elements, rowAt, lines } = diffElements(d.model, {
      theme: t, id: `${id}-dv`, state: d.state, focused: active && this.diffIn, wrap: true, cols: this.diffCols(d.model), window: win,
      colors: colors ?? null, base: t.popover,
      comments: this.diffComments(answer, f.path, t, f.diffs.join("\n")),
      insert: comp ? [{ after: comp.diff.after, element: this.composer(t, 0) }] : [],
      onRowClick: (i, e, cx) => this.clickDiffRow(n, stop, i, e, cx),
      cardExtra: (c) => div().id(`${id}-x-${c.id}`).flex_none().px(6).rounded(5).text_size(11).text_color(t.dim).cursor_pointer()
        .hover((x) => x.bg(t.ansi1 + "22").text_color(t.ansi1))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => this.removeComment(c.id, cx))
        .child("Delete"),
    });
    if (active && win) this.diffLines = lines / Math.max(1, total); // lines per row, for the wheel (0: nothing windowed)
    const base = children.length;
    for (const el of elements) children.push(pad(el));
    if (f.cut) children.push(pad(div().px(6).py(2).text_size(11.5).text_color(t.dim).child("… cut (the rest of the diff is not kept)")));
    children.push(div().id(`${id}-dvend`).h(6));
    if (active) {
      this.diffRowAt = rowAt.map((x) => x + base);
      if (comp && this.reveal) {
        this.reveal = false;
        const at = rowAt[comp.diff.after + 1] ?? elements.length; // the box sits right after the range's last row
        this.scroll.scroll_to_item(base + Math.max(0, at - 1));
      }
    }
  }

  // How many characters of code fit on a diff line: the room the scroll area has, less what is around the text (the
  // steps' padding and bar, the diff's indent, the scrollbar and the line numbers), in the terminal font's cells (0.6 of
  // its size, one less to be safe). The width is only known after the first layout: until then 100, and one more
  // redraw asks again.
  diffCols(model) {
    let vw = 0;
    try { vw = this.scroll.viewport_size().width; } catch { /* not laid out yet */ }
    if (!(vw > 0)) { if (!this.widthAsked) { this.widthAsked = true; this.wake?.(); } return undefined; }
    const fs = settings()?.font_size ?? 12, cell = fs * 0.6;
    const around = 21 + 22 + 34 + 4 + 12 + 16 + (model.digits + 1) * cell;
    return Math.max(20, Math.floor((vw - around) / cell) - 1);
  }

  // The mouse wheel over an open long diff: scrolling itself is the area's, nothing is drawn again for it, but the rows
  // built are the ones around the cursor, so once the view has gone far enough from them (WHEEL_STEP rows) the window
  // moves to where it is. How far it went comes from the scroll offset since the first wheel event after a key.
  onWheel(_e, cx) {
    if (!this.diffLines || this.busyBox()) return;
    const lineH = rowHeightFor(settings()?.font_size ?? 12), y = this.scroll.offset().y;
    if (this.wheelRef == null) { this.wheelRef = y; return; }
    const rows = Math.round((y - this.wheelRef) / (lineH * this.diffLines));
    if (Math.abs(rows - this.wheelRows) >= WHEEL_STEP) { this.wheelRows = rows; cx.notify(); }
  }

  // After the rows are built: bring the step the cursor is on into view (S, j / k on the steps).
  showStep() {
    if (this.revealDiff) {
      this.revealDiff = false;
      const cd = this.diffIn ? this.cursorDiff() : null, at = cd && this.diffRowAt?.[cd.d.state.cur];
      if (at != null) { this.scroll.scroll_to_item(at); this.revealStep = false; return; }
    }
    if (!this.revealStep) return;
    this.revealStep = false;
    const at = this.stepRowAt?.[this.stepCur];
    if (at != null) this.scroll.scroll_to_item(at);
  }

  // A box (search, handoff, comment) has the keyboard: clicks and footer buttons must not move or change what it is about.
  busyBox() { return Boolean(this.search || this.handoff || this.comp || this.chat.on || this.picker); }

  // ---- Search (/) and the jump between comments (ctrl-n / ctrl-p) ---------------------------------------------------
  // Both look at the same places: every block of the answers in view (the chat's answers, or the one answer of the single
  // view) and move the cursor to the next / previous block that matches, opening a folded answer on the way.

  scopeAnswers() {
    const list = this.file?.answers ?? [];
    return this.view === "chat" ? list.map((a, i) => [a, i]).slice(this.chatBase()) : [[this.current(), this.idx]];
  }

  // The blocks for which match(answer, block) holds, in reading order: [{ i: index in file.answers, b: block }].
  spots(match) {
    const out = [];
    for (const [a, i] of this.scopeAnswers()) this.docOf(a.text).blocks.forEach((blk, b) => { if (match(a, blk)) out.push({ i, b }); });
    return out;
  }

  searchMatch() {
    const q = this.query.toLowerCase();
    return (_a, blk) => blk.source.toLowerCase().includes(q);
  }

  commentMatch() {
    return (a, blk) => this.commentsFor(a).some((c) => c.anchor.lines[0] >= blk.start && c.anchor.lines[0] <= blk.end);
  }

  // The next (dir 1) or previous (-1) spot after the cursor, wrapping; null when there is none.
  spotFrom(spots, dir) {
    if (!spots.length) return null;
    const after = (p) => p.i > this.idx || (p.i === this.idx && p.b > this.cur), before = (p) => p.i < this.idx || (p.i === this.idx && p.b < this.cur);
    return dir > 0 ? spots.find(after) ?? spots[0] : [...spots].reverse().find(before) ?? spots.at(-1);
  }

  jumpTo(spot, cx) {
    if (spot.i !== this.idx) { this.idx = spot.i; this.syncText(); }
    this.collapsed.delete(this.turnKey());
    this.mode = "move";
    this.go(spot.b);
    if (this.view === "chat") { this.chatReveal = "cursor"; cx.notify(); return true; }
    return this.shown(cx);
  }

  findNext(dir, cx) {
    const spot = this.spotFrom(this.spots(this.searchMatch()), dir);
    if (!spot) { notify({ title: "Annotate", body: `No match for "${this.query}"`, level: "warning", timeout: 2000 }); return true; }
    return this.jumpTo(spot, cx);
  }

  nextComment(dir, cx) {
    const spot = this.spotFrom(this.spots(this.commentMatch()), dir);
    if (!spot) { notify({ title: "Annotate", body: this.view === "chat" ? "No comments" : "No comments on this answer", level: "warning", timeout: 2000 }); return true; }
    return this.jumpTo(spot, cx);
  }

  startSearch(cx) {
    if (this.search || this.comp || this.handoff || this.chat.on) return true;
    this.search = { ed: new LineEditor() };
    this.search.ed.set(this.query);
    cx.notify();
    return true;
  }

  searchKey(e, cx) {
    const k = (e.keystroke ?? e.key ?? "").toLowerCase();
    if (e.key === "escape") this.search = null;
    else if (e.key === "enter") {
      this.query = this.search.ed.text.trim();
      this.search = null;
      if (this.query) this.findNext(1, cx);
    } else this.search.ed.handle(e, k, { paste: () => cx.read_from_clipboard() ?? "" });
    cx.notify();
    cx.stop_propagation();
  }

  searchBar(t) {
    return h_flex().flex_none().h(34).px(12).gap(8).items_center().border_t_1().border_color(t.border).bg(t.chrome)
      .child(div().text_color(t.accent).font_medium().child("/"))
      .child(h_flex().flex_1().min_w(0).overflow_hidden().children(fieldLine(t, this.search.ed, { placeholder: "search the answers" })))
      .child(div().text_size(11).text_color(t.dim).child("↵ find · n / N next / previous · esc cancel"));
  }

  // The search's part of the footer's right side: where the cursor is among the matches of the applied search, then the key.
  searchHint(t) {
    let count = null;
    if (this.query) {
      const spots = this.spots(this.searchMatch());
      const at = spots.findIndex((p) => p.i === this.idx && p.b === this.cur);
      count = `/${this.query} ${at >= 0 ? at + 1 : "–"}/${spots.length}`;
    }
    if (count) return div().id("a-search-count").max_w(220).truncate().px(6).text_size(10.5).font_medium().text_color(t.ansi3).child(count);
    return this.keyButton("a-search", "/", "Search", t, (cx) => this.startSearch(cx));
  }

  // ---- Chat: a box at the bottom whose text goes to the agent this popup shows --------------------------------------
  // i (or a click) starts typing, Enter sends it as a prompt (`hc send`, typed and submitted, so it also works for an
  // agent on another machine; while the agent works it is queued first, see "The queue"), Shift-Enter is a new line, Esc leaves the box (the text stays) and the next Esc closes
  // the popup. The turn it starts appears as the live card (the polls are quick for a while after a send). An agent that
  // waits for an answer (a permission prompt) is not written to, and a draft someone left in its prompt makes the send
  // wait: it gives up after 10 seconds and the text stays here.

  startChat(cx) {
    if (this.comp || this.handoff || this.search) return true;
    this.chat.on = true;
    this.loadCommands(cx);
    cx.notify();
    return true;
  }

  // ---- Slash commands: typing "/" at the start of the box lists the commands and skills of the agent -----------------
  // claude/commands.mjs (run on the agent's machine, in its folder, when the box opens; kept for a minute) lists what
  // Claude Code offers there: skills, your commands, plugins' ones and a few built-ins. The list under the box filters
  // as you type the name; Up / Down (ctrl-p / ctrl-n) pick, Enter completes the name (and sends it when it is already
  // typed in full). Tab is not usable: the app takes it before a mod sees it.

  loadCommands(cx) {
    const address = this.address;
    if (!address) return;
    const cwd = terminals().find((k) => k.address === address)?.cwd ?? "";
    const key = `${address}|${cwd}`;
    if (this.cmdsKey === key && (this.cmdsLoading || (this.cmds && Date.now() - this.cmdsAt < 60000))) return;
    if (this.cmdsKey !== key) this.cmds = null; // the last agent's list is not this one's
    this.cmdsKey = key; this.cmdsLoading = true; this.cmdsAt = Date.now();
    const [machine] = splitAddress(address);
    const script = 'f="${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}/claude/commands.mjs"; [ -f "$f" ] && exec node "$f" "$1"';
    cx.spawn(async (cx) => {
      let list = null;
      try {
        const r = await exec("sh", ["-c", script, "sh", cwd], { on: machine, timeout: 15000 });
        const got = JSON.parse(r.stdout);
        if (Array.isArray(got)) list = got.filter((x) => x && typeof x.n === "string");
      } catch { /* no node, no script on that machine: no list */ }
      if (this.cmdsKey !== key) return; // another agent's list was asked for meanwhile
      this.cmds = list ?? []; this.cmdsLoading = false;
      cx.notify();
    });
  }

  // The matches for what is typed after the "/" (the first word only): exact, then by prefix, then by the part after a
  // "plugin:", then anywhere; at most 8, in the order the script lists them within each.
  slashItems() {
    const c = this.chat, m = c.on && this.cmds ? /^\/([^\s]*)$/.exec(c.ed.text) : null;
    if (!m) return [];
    const q = m[1].toLowerCase(), scored = [];
    this.cmds.forEach((x, i) => {
      const n = x.n.toLowerCase(), at = n.indexOf(q);
      if (q && at < 0) return;
      scored.push({ x, i, s: n === q ? 0 : n.startsWith(q) ? 1 : n.split(":").pop().startsWith(q) ? 2 : 3 });
    });
    scored.sort((a, b) => a.s - b.s || a.i - b.i);
    const items = scored.slice(0, 8).map((e) => e.x);
    if (this.slashQ !== q) { this.slashQ = q; c.sel = 0; }
    c.sel = Math.min(c.sel ?? 0, Math.max(0, items.length - 1));
    return items;
  }

  completeSlash(item, cx) {
    this.chat.ed.set(`/${item.n} `);
    this.chat.sel = 0;
    this.slashQ = null;
    cx.notify();
  }

  // Esc in the box: insert mode -> normal mode (as in vim); only from normal mode does it leave the box. (The host may
  // deliver Esc through back() instead of onKey, so both come here.)
  chatEscape() {
    const ed = this.chat.ed;
    if (ed.mode !== "normal") ed.handle({ key: ed.normalKey, modifiers: {} }, ed.normalKey);
    else if (ed.pending) ed.pending = "";
    else this.chat.on = false;
  }

  chatKey(e, cx) {
    const c = this.chat, k = (e.keystroke ?? e.key ?? "").toLowerCase();
    c.err = null;
    if (c.busy) { // a message is on its way: the box is greyed out and takes no keys (Esc still leaves it)
      if (e.key === "escape") this.chatEscape();
      cx.notify();
      cx.stop_propagation();
      return;
    }
    try {
      const items = this.slashItems(), mod = e.modifiers ?? {};
      if (items.length && (e.key === "down" || (e.key === "n" && mod.control))) c.sel = (c.sel + 1) % items.length;
      else if (items.length && (e.key === "up" || (e.key === "p" && mod.control))) c.sel = (c.sel + items.length - 1) % items.length;
      else if (items.length && e.key === "enter" && !mod.shift && c.ed.text.trim() !== `/${items[c.sel].n}`) this.completeSlash(items[c.sel], cx);
      else if (e.key === "escape") this.chatEscape();
      else if (e.key === "enter" && !e.modifiers?.shift) this.submitChat(cx, false);
      else if (e.key === "s" && e.modifiers?.control) this.submitChat(cx, true); // send now, queued or not
      else if (e.key === "up" && c.ed.text === "" && this.queued().length) this.editQueued(); // as Claude Code does
      else c.ed.handle(e, k, { paste: () => cx.read_from_clipboard() ?? "" });
    } catch (err) { // shown, not swallowed: a key that does nothing is the worst way to fail
      c.err = `Error: ${String(err?.stack ?? err).slice(0, 300)}`;
      notify({ title: "Annotate chat", body: c.err, level: "error", timeout: 8000 });
    }
    this.draftSoon(cx);
    cx.notify();
    cx.stop_propagation();
  }

  // ---- The queue: a message sent while the agent works waits here, editable, and goes when it is idle -------------------
  // Enter while the agent works puts the message in this agent's queue (a card under the answers, "QUEUED") instead of
  // typing it into the agent's prompt at once; Up in the empty box takes the last queued message back into the box to
  // edit (it is queued again with Enter). The queue is drained from the poll tick: when the agent has been idle (not
  // working, not blocked) for a moment, the first message goes with `hc send`, then the next once that turn is over.
  // ctrl-s sends at once, which Claude Code then queues by itself. Queues are kept per agent, and an agent you have
  // switched away from is drained too. They are kept in the app's shared state ("annotate.queue"), so closing the popup
  // does not lose them, but they are only sent while it is open.

  queued(address = this.address) { return this.queues.get(address) ?? []; }
  // The draft is stored a moment after the last key (not on every one); close() and a switch store it at once.
  draftSoon(cx) {
    const tick = (this.draftTick = (this.draftTick ?? 0) + 1);
    cx.timer.after(DRAFT_MS, () => { if (this.draftTick === tick) this.saveDraft(); });
  }
  async close() { this.draftTick = -1; this.saveDraft(); }

  // the box's text, kept per agent in the app's shared state (an empty box removes the entry)
  saveDraft() {
    if (!this.address || this.chat.busy) return; // what is being sent is not a draft (a failed send stores it again)
    const t = this.chat.ed.text;
    if (t.trim()) this.drafts.set(this.address, t); else this.drafts.delete(this.address);
    // only this agent's entry changes, on what is stored now (another popup, or this one before a close, may have
    // stored other agents' drafts since this map was read)
    const now = { ...(shared("annotate.drafts") ?? {}) };
    if (t.trim()) now[this.address] = t; else delete now[this.address];
    if (JSON.stringify(now) !== JSON.stringify(shared("annotate.drafts") ?? {})) setShared("annotate.drafts", now);
  }
  // A sent message leaves the stored drafts (read again from the shared state: the popup it was typed in may be closed).
  dropDraft(address, text) {
    const all = { ...(shared("annotate.drafts") ?? {}) };
    if (String(all[address] ?? "").trim() === text) { delete all[address]; setShared("annotate.drafts", all); }
    if (this.drafts?.get(address)?.trim() === text) this.drafts.delete(address);
  }
  saveQueues() { setShared("annotate.queue", Object.fromEntries([...this.queues].filter(([, q]) => q.length))); }
  queueCount() { let n = 0; for (const q of this.queues.values()) n += q.length; return n; }

  // Works at the moment: the turn the hook reports (the agent shown), else its status; and for a moment after a send,
  // whose status has not caught up yet.
  agentBusy(address) {
    if (Date.now() < (this.lastSend.get(address) ?? 0) + 2500) return true;
    // The agent shown, with the hook's file read: the hook knows when a turn starts and ends. The app's status is read
    // off the screen and can stay "working" after a command that opens a dialog in Claude Code (/model, /resume ...).
    if (address === this.address && this.file && !this.file.stub) return Boolean(this.liveTurn() || this.echoTurn());
    const st = agents().find((a) => a.address === address)?.status;
    if (st) return st === "working";
    return address === this.address && Boolean(this.liveTurn() || this.echoTurn());
  }

  submitChat(cx, now) {
    const c = this.chat, text = c.ed.text.trim(), address = this.address;
    if (!text) { c.err = "Nothing to send: the box is empty."; return; }
    if (!address) { c.err = "No agent is focused."; return; }
    // first of all: while the last message is still on its way (it stays in the box until it is sent), Enter again must
    // not queue or send it a second time
    if (c.busy) { c.err = "Still sending the last message… (hc send waits while the agent's prompt holds an unfinished draft)"; return; }
    if (agents().find((a) => a.address === address)?.status === "blocked") {
      c.err = "The agent is waiting for an answer: nothing was sent.";
      return notify({ title: "Agent is waiting for you", body: "It needs an answer first. Nothing was sent.", level: "warning", timeout: 5000 });
    }
    if (utf8Length(text) > 100000) return notify({ title: "Too long", body: "The message is over 100 KB.", level: "warning", timeout: 4000 });
    if (this.firstMessage(address)) { // a new conversation: pick the model first (the text waits in the box)
      this.openPicker(text, cx);
      if (this.picker) this.modelAsked.add(address);
      return;
    }
    if (!now && this.agentBusy(address)) {
      if (!this.queues.has(address)) this.queues.set(address, []);
      this.queues.get(address).push(text);
      this.saveQueues();
      c.ed.set("");
      this.toEnd = true; // the queue card is at the end of the list
      return;
    }
    this.waiting = this.waiting.filter((w) => Date.now() - w.at < 600000);
    if (this.waiting.some((w) => w.address === address && w.text === text)) {
      c.err = "This message is already waiting for the agent's prompt to be free: it is sent then, not twice.";
      return;
    }
    this.transmit(address, text, cx, true);
  }

  // ---- The model switcher: M (or a click on the model's name) lists the models; Enter sends `/model <id>` --------------
  // Also shown by the first message of a new conversation (no answers yet): the message waits, and goes after the model
  // command once you have chosen (Enter on the model already in use just sends). Esc cancels and keeps your text.
  firstMessage(address) {
    return address === this.address && !this.modelAsked.has(address) && agents().find((a) => a.address === address)?.app === "claude-code"
      && !this.file?.answers?.length && !this.liveTurn() && !this.echoTurn() && !this.agentBusy(address) && this.queued(address).length === 0;
  }
  // The index of the model in use, matched by family and version ("Opus 4.1" is not "Opus 5.5"); -1 when unknown or not listed.
  currentModel() {
    const name = this.file?.ctx?.model ?? "";
    return MODELS.findIndex((m) => m.match.test(name) && name.includes(m.name.split(" ")[1]));
  }
  openPicker(text, cx) {
    if (this.comp || this.handoff || this.search) return true;
    if (agents().find((a) => a.address === this.address)?.app !== "claude-code") {
      notify({ title: "Model", body: "The model switcher is for Claude Code agents.", level: "warning", timeout: 3000 });
      return true;
    }
    this.picker = { sel: Math.max(0, this.currentModel()), text };
    cx.notify();
    return true;
  }
  pickerKey(e, cx) {
    const p = this.picker, k = (e.keystroke ?? e.key ?? "").toLowerCase(), n = MODELS.length;
    if (e.key === "down" || k === "j" || k === "ctrl-n") p.sel = (p.sel + 1) % n;
    else if (e.key === "up" || k === "k" || k === "ctrl-p") p.sel = (p.sel + n - 1) % n;
    else if (/^[1-9]$/.test(e.key ?? "") && Number(e.key) <= n) { p.sel = Number(e.key) - 1; this.pickModel(cx); }
    else if (e.key === "enter") this.pickModel(cx);
    else if (e.key === "escape" || k === "q") this.picker = null;
    cx.notify();
    cx.stop_propagation();
  }
  pickModel(cx) {
    const p = this.picker, m = MODELS[p.sel], address = this.address, same = this.currentModel() === p.sel;
    this.picker = null;
    if (p.text !== null) {
      if (this.agentBusy(address) || this.isBlocked() || this.sendingTo.has(address)) { // it changed while the list was open
        this.chat.err = "The agent is busy now: your text is still in the box, press Enter when it is idle.";
        return;
      }
      return this.transmit(address, p.text, cx, true, same ? null : `/model ${m.id}`);
    }
    if (same) return;
    if (this.agentBusy(address) || this.isBlocked()) return notify({ title: "Model not changed", body: "The agent is busy: switch the model when it is idle.", level: "warning", timeout: 4000 });
    if (this.sendingTo.has(address)) return;
    this.sendingTo.add(address);
    this.lastSend.set(address, Date.now());
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["send", address, `/model ${m.id}`]);
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || "").trim() || `hc send exited with ${r.code}`);
        notify({ title: "Model", body: `Switched to ${m.name}. The bar shows it after Claude's next status line refresh.`, level: "success", timeout: 3000 });
      } catch (err) {
        notify({ title: "Model not changed", body: String(err.message ?? err).slice(0, 200), level: "error", timeout: 6000 });
      } finally { this.sendingTo.delete(address); cx.notify(); }
    });
  }

  // The last queued message back into the box.
  editQueued() {
    const q = this.queues.get(this.address), text = q?.pop();
    if (q && !q.length) this.queues.delete(this.address);
    this.saveQueues();
    if (text !== undefined) this.chat.ed.set(text);
  }

  // Types the text into the agent's prompt and submits it (`hc send`). fromBox: it is what the box holds (cleared on
  // success, kept with an error line on failure); else a queued message (put back at the front on failure, and not tried
  // again for half a minute).
  transmit(address, text, cx, fromBox, pre = null) {
    const c = this.chat;
    if (this.sendingTo.has(address)) return;
    this.sendingTo.add(address);
    this.lastSend.set(address, Date.now());
    if (fromBox) {
      c.busy = true; c.stage = null;
      this.dropDraft(address, text); // on its way: it must not come back from the stored drafts if the popup is closed now
      // shown at once as the live card (the send itself takes seconds to return); taken back if it fails
      this.pendingMsg = { text, at: Date.now() };
      this.pendingEnd = true;
    }
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const stage = (m) => { c.stage = m; cx.notify(); };
        let started = false; // the message's own `hc send` has begun (from then on it may still be delivered late)
        let dead = false; // set when the wait below ends: go() sends nothing more
        const go = async () => { // `pre`: a command first (the model switch), then the message once Claude has taken it
          if (pre) {
            // `hc send` of the command takes a few seconds to return, but Claude has taken it after a moment: the screen
            // is watched meanwhile (its "Set model to ..." line; an error line stops the send), and the message goes
            // as soon as it shows, else it would be typed while Claude still runs the command and be lost
            stage("Switching the model");
            const OK = /set model to|model set|switched to/gi, BAD = /(?:unknown|invalid|not found|unavailable)[^\n]*model|model[^\n]*(?:unknown|invalid|not found|unavailable)/gi;
            const screen = async () => ((await hc(["read", address])).stdout ?? "").split("\n").slice(-14).join("\n");
            const count = (re, str) => (str.match(re) ?? []).length;
            const before = await screen(); // what is on the screen already (an earlier /model) does not count
            const [ok0, bad0] = [count(OK, before), count(BAD, before)];
            let failed = null;
            const first = hc(["send", address, pre]).then((r0) => { if (r0.code !== 0) failed = new Error((r0.stderr || r0.stdout || "").trim() || `hc send exited with ${r0.code}`); }, (err) => { failed = err; });
            let seen = false;
            for (let i = 0; i < 40 && !seen && !failed; i++) {
              await new Promise((done) => cx.timer.after(300, done));
              if (dead) throw new Error("gave up waiting");
              const tail = await screen();
              if (count(OK, tail) > ok0) seen = true;
              else if (count(BAD, tail) > bad0) throw new Error(`Claude did not accept ${pre}: your message was not sent.`);
            }
            if (failed) throw failed;
            if (!seen) await first; // no confirmation on the screen: wait for the command's own send to end
            if (failed) throw failed;
            await new Promise((done) => cx.timer.after(300, done));
            stage("Sending");
          }
          if (dead) throw new Error("gave up waiting"); // the minute is over: the message is not sent behind the user's back
          started = true;
          return hc(["send", address, text]);
        };
        const r = await Promise.race([go(), new Promise((_, no) => cx.timer.after(SEND_WAIT_MS, () => { dead = true; no(Object.assign(new Error(started ? "the agent's prompt has an unfinished draft; it may still be sent once the draft is cleared" : "the model switch took too long: nothing was sent"), { late: started })); }))]);
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || "").trim() || `hc send exited with ${r.code}`);
        this.sentAt = Date.now();
        this.lastSend.set(address, Date.now());
        if (fromBox) this.dropDraft(address, text); // sent: it is no longer an unsent draft
        if (address !== this.address) return; // switched meanwhile
        if (fromBox && c.ed.text.trim() === text) c.ed.set(""); // not when you went on typing meanwhile
        // Your message shows at once as the live card (echoTurn) and the list goes down to it; the hook's own record of
        // the turn takes over a moment later.
        this.pendingMsg = { text, at: Date.now() };
        this.pendingEnd = true;
      } catch (err) {
        const why = String(err.message ?? err).slice(0, 200);
        // the give-up only ends the wait here: `hc send` goes on waiting in the app, and sends once the draft is gone
        if (err.late) this.waiting.push({ address, text, at: Date.now() });
        if (fromBox) { c.err = `Not sent: ${why.slice(0, 160)}`; if (this.pendingMsg?.text === text) this.pendingMsg = null; }
        else if (!err.late) { if (!this.queues.has(address)) this.queues.set(address, []); this.queues.get(address).unshift(text); this.saveQueues(); this.lastSend.set(address, Date.now() + 30000); }
        notify({ title: "Message not sent", body: `${why} ${err.late ? "Do not send it again." : fromBox ? "Your text is kept." : "It stays in the queue."}`, level: "error", timeout: 6000 });
      } finally {
        this.sendingTo.delete(address);
        if (fromBox) { c.busy = false; this.saveDraft(); } // text kept after a failure is a draft again; a sent one is gone
        cx.notify();
      }
    });
  }

  // From the poll tick: sends the first queued message of each agent that has been idle for a moment (not a flicker
  // between two steps of a turn).
  drainQueues(cx) {
    for (const [address, q] of this.queues) {
      if (!q.length) { this.queues.delete(address); continue; }
      const st = agents().find((a) => a.address === address)?.status;
      if (!st || st === "blocked" || this.agentBusy(address) || this.sendingTo.has(address)) { this.idleSince.delete(address); continue; }
      const since = this.idleSince.get(address) ?? Date.now();
      this.idleSince.set(address, since);
      if (Date.now() - since < 1200) continue;
      this.idleSince.delete(address);
      const text = q.shift();
      this.saveQueues();
      this.transmit(address, text, cx, false);
    }
  }

  // The card of the queued messages of the agent shown: the first line of each.
  // What you typed, as Markdown (the same renderer as the answers, a little smaller and dimmer than them)
  promptBody(key, text, t) {
    const src = text.length > PROMPT_MAX ? `${text.slice(0, PROMPT_MAX)}…` : text;
    return div().text_size(13).text_color(t.muted).child(TextView.markdown(`annotate-pm-${key}`, src));
  }

  queueCard(list, t) {
    return this.appear(div().id("queued").pl(18).pr(22).pt(8).pb(8).border_l(3).border_color(t.border), "queued")
      .child(div().text_size(11).font_medium().text_color(t.dim).mb(4).child(`QUEUED · ${list.length} · sent when it is idle · ↑ in the box edits the last`))
      .children(list.map((m, i) => h_flex().id(`qd${i}`).gap(8).items_center().min_w(0).px(6).py(2)
        .child(div().flex_none().w(12).text_size(12).text_color(t.dim).child("↳"))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.muted).child(String(m).split("\n")[0]))
        .when(m.includes("\n"), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(`+${m.split("\n").length - 1} lines`)))));
  }

  // The box under the answers: a one-line prompt until you start typing, then the editor (up to 5 rows).
  chatBar(t) {
    const c = this.chat, open = c.on || c.ed.text !== "", items = this.slashItems();
    const loadingList = c.on && this.cmdsLoading && /^\/[^\s]*$/.test(c.ed.text);
    const pk = this.picker;
    return v_flex().flex_none().px(12).py(8).border_t_1().border_color(t.border).bg(t.chrome)
      .when(Boolean(pk), (el) => el.child(v_flex().mb(6).py(3).rounded(8).bg(t.popover).border_1().border_color(t.border)
        .child(div().px(10).py(2).text_size(11).font_medium().text_color(t.dim).child(pk.text !== null ? "Which model for this conversation?" : "Switch the model"))
        .children(MODELS.map((m, i) => { const tone = modelTone(t, m.name); return h_flex().id(`md${i}`).gap(8).items_center().min_w(0).h(24).px(10).cursor_pointer()
          .when(i === pk.sel, (e2) => e2.bg(t.selected))
          .hover((e2) => e2.bg(t.hover))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { pk.sel = i; this.pickModel(cx); })
          .child(div().flex_none().w(14).text_size(11).text_color(t.dim).child(String(i + 1)))
          .child(div().flex_none().w(90).text_size(12.5).font_medium().text_color(tone.hue).child(m.name))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(m.note))
          .when(this.currentModel() === i, (e2) => e2.child(div().flex_none().text_size(11).text_color(t.dim).child("in use"))); }))))
      .when(items.length > 0, (el) => el.child(v_flex().mb(6).py(3).rounded(8).bg(t.popover).border_1().border_color(t.border)
        .children(items.map((x, i) => h_flex().id(`sl${i}`).gap(8).items_center().min_w(0).h(22).px(10).cursor_pointer()
          .when(i === c.sel, (e2) => e2.bg(t.selected))
          .hover((e2) => e2.bg(t.hover))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => this.completeSlash(x, cx))
          .child(div().flex_none().max_w(260).truncate().text_size(12).font_medium().font_family("monospace").text_color(t.accent).child(`/${x.n}`))
          .child(div().flex_none().text_size(10).text_color(t.dim).child(x.k))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(x.d || ""))))))
      .when(loadingList && items.length === 0, (el) => el.child(div().text_size(11).text_color(t.dim).mb(4).child("loading commands…")))
      .child(div().id("a-chat").w_full().px(10).py(6).rounded(8).bg(t.popover).border_1().border_color(c.on && !c.busy ? t.accent : t.border)
        .when(c.busy, (el) => el.opacity(0.5))
        .when(!c.on, (el) => el.cursor_pointer().on_click((_e, cx) => this.startChat(cx)))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_size_change((size, cx) => {
          const cols = colsFor(size.width / settings().zoom - 22, 13);
          if (cols !== this.cols) (this.cols = cols), cx.notify();
        })
        .child(open
          ? fieldBox(t, c.ed, { cols: this.cols, size: 13, minRows: 1, maxRows: 5, placeholder: "Message the agent" })
          : div().text_size(13).text_color(t.dim).child("Message the agent (i)")))
      .when(Boolean(pk), (el) => el.child(div().text_size(11).text_color(t.dim).mt(4)
        .child(`↑ ↓ or 1-${MODELS.length} pick · ↵ ${pk.text !== null ? "choose and send your message" : "switch"} · esc cancel`)))
      .when(!pk && (c.on || c.busy || c.err), (el) => el.child(div().text_size(11).text_color(c.err && !c.busy ? (t.ansi1 ?? t.blocked) : t.dim).mt(4)
        .child(c.busy ? `${c.stage ?? "Sending"}…` : c.err ?? (c.ed.mode === "normal"
          ? "NORMAL · i a o insert · ↵ send · esc leave"
          : items.length ? "↑ ↓ pick · ↵ complete (send when typed in full) · esc leave"
          : "↵ send (queued while it works) · ctrl-s now · ⇧↵ new line · / commands · ↑ edit queued · esc vim normal mode (again: leave)"))));
  }

  // ---- Handoff: H sends what you are looking at to another agent -------------------------------------------------
  // The text (the selection or the part under the cursor, else the whole answer; plus your comments on the answer) is
  // pasted into the other agent's prompt, nothing submitted: you read it, edit it, press Enter (the way mods/review
  // pastes, with its paste.py). With no other agent in the space a new Claude starts in a new tab (as `prefix i`);
  // with others a list asks which one. Agents on other machines are not offered: pasting works on this computer only.

  handoffBody() {
    const inn = this.inner();
    const body = this.mode === "visual" || inn ? this.picked().text : this.text;
    const notes = this.comments();
    const note = this.handoff?.note.text.trim();
    const lines = [...(note ? [note, ""] : []), "Another agent's answer, handed off to you:", "", "<answer>", body.trim(), "</answer>"];
    if (notes.length) {
      lines.push("", "My comments on it:");
      notes.forEach((c, i) => {
        lines.push(`${i + 1}. ${c.kind ? `[${c.kind}] ` : ""}${c.comment}`);
        if (c.text) lines.push(`   (on: ${String(c.text).split("\n")[0].slice(0, 120)})`);
      });
    }
    return lines.join("\n");
  }

  startHandoff(cx) {
    if (this.handoff || this.comp || !this.current()) return true;
    const mine = agents().find((a) => a.address === this.address);
    const space = mine?.space ?? spaces().find((sp) => sp.active)?.id;
    const targets = agents().filter((a) => a.address !== this.address && a.space === space && !a.address.includes("/"));
    const canStart = !this.address.includes("/");
    if (!targets.length && !canStart) { notify({ title: "Handoff", body: "No agent on this computer in this space to hand off to.", level: "warning", timeout: 4000 }); return true; }
    this.handoff = { targets, canStart, sel: 0, busy: null, note: new TextEditor({ multiline: true }) };
    cx.notify();
    return true;
  }

  // The keys of the box: you type a note (optional, goes above the answer); the arrows or ctrl-n / ctrl-p pick the
  // agent, Enter hands off, Shift-Enter is a new line in the note, Esc cancels.
  handoffKey(e, cx) {
    const ho = this.handoff, key = frameKeyName(e) ?? e.key, k = (e.keystroke ?? e.key ?? "").toLowerCase();
    const rows = ho.targets.length + (ho.canStart ? 1 : 0);
    if (e.key === "escape") { this.handoff = null; cx.notify(); }
    else if (ho.busy) { /* waiting for the agent */ }
    else if (key === "down" || key === "ctrl-n") { ho.sel = (ho.sel + 1) % rows; cx.notify(); }
    else if (key === "up" || key === "ctrl-p") { ho.sel = (ho.sel + rows - 1) % rows; cx.notify(); }
    else if (e.key === "enter" && !e.modifiers?.shift) this.handoffTo(ho.targets[ho.sel] ?? null, cx);
    else if (ho.note.handle(e, k, { paste: () => cx.read_from_clipboard() ?? "" }) !== NONE) cx.notify();
    cx.stop_propagation();
  }

  // target null: start a new agent first. Closes the popup and goes to the agent once the text is in its prompt.
  handoffTo(target, cx) {
    const ho = this.handoff;
    const live = target && agents().find((a) => a.address === target.address); // its state now, not when H was pressed
    if (target && !live) { notify({ title: "Handoff", body: "That agent is gone.", level: "warning", timeout: 4000 }); return; }
    if (live?.status === "blocked") { notify({ title: "Agent is waiting for you", body: "It needs an answer first. Nothing was pasted.", level: "warning", timeout: 5000 }); return; }
    const text = this.handoffBody();
    ho.busy = target ? "Pasting…" : "Starting a new agent…";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const address = target ? target.address : await this.startAgent(cx, ho);
        if (!address || this.handoff !== ho) return; // cancelled with Esc
        await pasteInto(address, text);
        if (this.handoff !== ho) { notify({ title: "Handed off", body: "Pasted before the cancel took effect.", level: "info", timeout: 3000 }); return; }
        this.handoff = null;
        closeOverlay(this.overlay);
        run("pane.focus", { terminal: address });
        notify({ title: "Handed off", body: "Pasted into the agent's prompt. Edit it and press Enter.", level: "success", timeout: 2500 });
      } catch (err) {
        if (this.handoff === ho) this.handoff = null;
        notify({ title: "Handoff failed", body: String(err.message ?? err).slice(0, 200), level: "error", timeout: 6000 });
        cx.notify();
      }
    });
  }

  // A new Claude in a new tab of this space, started in the background like `prefix i` does (herdr-app-run --tab, from
  // this terminal, so it starts where this one is); waits until it shows up as an agent, so its prompt is ready.
  async startAgent(cx, ho) {
    const before = new Set(agents().map((a) => a.address));
    const ok = await appRun(["--from", this.address, "--tab", "--background", "--", "claude", "--permission-mode", "auto"], { failTitle: "Could not start an agent" });
    if (!ok) { if (this.handoff === ho) this.handoff = null; cx.notify(); return null; }
    for (let i = 0; i < 150 && this.handoff === ho; i++) {
      await new Promise((done) => cx.timer.after(200, done));
      const space = agents().find((x) => x.address === this.address)?.space;
      const a = agents().find((x) => !before.has(x.address) && !x.address.includes("/") && (!space || x.space === space));
      if (a) { await new Promise((done) => cx.timer.after(700, done)); return a.address; }
    }
    if (this.handoff !== ho) return null; // cancelled
    throw new Error("the new agent did not start in time");
  }

  // The box above the footer: the note, then the agents of this space and "new agent".
  handoffPanel(t) {
    const ho = this.handoff;
    const row = (id, on, label, sub, click) => h_flex().id(id).gap(8).items_center().h(26).px(8).rounded(6).cursor_pointer()
      .when(on, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { if (!ho.busy) click(cx); })
      .child(div().w(10).text_color(t.accent).child(on ? "›" : ""))
      .child(div().flex_1().min_w(0).truncate().child(label))
      .child(div().text_size(11).text_color(t.dim).child(sub));
    return v_flex().flex_none().px(12).py(8).gap(2).border_t_1().border_color(t.border).bg(t.chrome)
      .child(div().text_size(11.5).font_medium().text_color(t.dim).mb(2).child(ho.busy ? ho.busy.toUpperCase() : "HAND OFF TO"))
      .when(!ho.busy, (el) => el
        .child(div().id("ho-note").w_full().px(10).py(6).mb(4).rounded(8).bg(t.popover).border_1().border_color(t.border)
          .on_size_change((size, cx) => {
            const cols = colsFor(size.width / settings().zoom - 22, 13);
            if (cols !== this.cols) (this.cols = cols), cx.notify();
          })
          .child(fieldBox(t, ho.note, { cols: this.cols, size: 13, minRows: 2, maxRows: 4, placeholder: "A note for the agent, above the answer (optional)" })))
        .children(ho.targets.map((a, i) => row(`ho-${i}`, ho.sel === i, `${a.program?.name ?? a.app ?? "agent"} · ${a.pane_name ?? a.tab_name}`, STATUS_WORD[a.status] ?? "", (cx) => this.handoffTo(a, cx))))
        .when(ho.canStart, (e2) => e2.child(row("ho-new", ho.sel === ho.targets.length, "New agent (claude)", "new tab", (cx) => this.handoffTo(null, cx))))
        .child(div().text_size(11).text_color(t.dim).mt(2).child("↵ hand off · ↑/↓ pick the agent · ⇧↵ new line · esc cancel")));
  }

  // The copy hints in the footer, between the buttons: what the covered blocks hold (code, URLs, paths), one key each.
  // In the footer, not a bar of their own: a bar that comes and goes as the cursor moves resized the text area, and the
  // text moved when it was scrolled to the end.
  itemsBar(items, t) {
    return h_flex().flex_1().min_w(0).overflow_hidden().gap(2).items_center().px(6).mx(4).border_l_1().border_color(t.border)
        .children(items.map((item, n) => h_flex().id(`ai-${n}`).flex_none().gap(4).items_center().h(22).px(6).rounded(6).cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => this.copyItem(item, cx))
          .child(div().text_color(t.accent).font_medium().child(ITEM_KEYS[n]))
          .child(div().text_size(10).text_color(t.dim).child(item.kind))
          .child(div().max_w(180).truncate().text_size(11).text_color(t.muted).when(item.kind === "code", (el) => el.font_family("monospace")).child(item.label))));
  }

  // An answer's blocks with their parts (kids), cut once per text: the chat view draws the answers the cursor is not in
  // from these.
  docOf(text) {
    this.blockCache ??= new Map();
    let doc = this.blockCache.get(text);
    if (!doc) {
      const lines = text.split("\n"), blocks = splitBlocks(text);
      for (const blk of blocks) blk.kids = kidsOf(blk, lines);
      doc = { blocks };
      this.blockCache.set(text, doc);
    }
    return doc;
  }

  // The rows of one answer drawn block by block (cursor, selection, comments, the comment box) pushed onto `children`,
  // the rows of the scroll area. childAt holds absolute indexes into it, so the chat view can put an answer among others.
  answerRows(children, answer, t, pick = null) {
    // `pick`: an answer the cursor is not in (chat view): the same rows (so comments sit where they do in the answer
    // the cursor is in, and the height does not change when it moves), without cursor, selection or comment box.
    const passive = Boolean(pick), pt = t;
    const blocks = passive ? this.docOf(answer.text).blocks : this.blocks.slice(0, this.view === "chat" ? this.visibleBlocks() : undefined);
    // No block is lit while the cursor is on the steps above, or while you are typing in the chat box (it comes back
    // when you leave the box).
    const onSteps = !passive && (this.stepCur != null || this.chat.on);
    const [from, to] = passive || onSteps ? [-1, -1] : this.covered();
    const cur = passive || onSteps ? -1 : this.cur, comp = passive ? null : this.comp;
    const notes = passive ? this.commentsFor(answer) : this.comments().filter((c) => c.id !== this.comp?.edit); // the edited one is the box
    const query = this.query.toLowerCase();
    const fresh = this.freshAnswers.has(this.turnKeyOf(answer));
    const covers = (blk, c) => c.anchor.lines[0] <= blk.end && c.anchor.lines[1] >= blk.start;
    const kindColor = (id) => pt[KINDS.find((x) => x.id === id)?.color] ?? pt.ansi3;
    if (!passive) this.childAt = [];
    let compAt = null;
    blocks.forEach((blk, n) => {
      const inside = n >= from && n <= to && !(n === cur && this.sub != null);
      const here = notes.filter((c) => covers(blk, c));
      const mine = here.filter((c) => !c.anchor.span); // on the whole block: tint and bar
      const parts = here.filter((c) => c.anchor.span); // on a part: shown on that part, and a thinner bar here
      if (!passive) this.childAt[n] = children.length;
      const inn = n === cur ? this.inner() : null;
      let text;
      const low = query ? blk.source.toLowerCase() : "";
      // A list is drawn one row per item only when something needs it (the cursor inside, a comment on a part, the box
      // open); otherwise as one Markdown like in the other answers, so focusing an answer does not change its height.
      const inlineList = blk.kids?.kind === "item" && (Boolean(inn) || parts.length > 0 || comp?.to === n);
      if (inlineList) text = this.listRows(blk, n, answer, here, inn, t, pt, comp);
      else {
        text = TextView.markdown(`annotate-md-${answer.n}-${n}`, blk.source).selectable(true);
        for (const c of here) if (c.anchor.span && c.anchor.block === blk.start) text = text.highlight_range(c.anchor.span[0], c.anchor.span[1], pt[SCOPE.part] + "55");
        if (query) for (let at = low.indexOf(query), k = 0; at >= 0 && k < 50; at = low.indexOf(query, at + query.length), k++) text = text.highlight_range(at, at + query.length, pt.ansi3 + "66");
        if (inn) { const x = inn.cell ?? inn.item; if (x.end > x.start) text = text.highlight_range(x.start, x.end, t.accent + "66"); }
      }
      // A fresh answer's rows get ids of their own: with the id of the previous answer's row (ab0, ab1...) the element is
      // the same one, already at opacity 1, and the fade would run backwards first.
      const row = div().id(fresh ? `abf-${this.turnKeyOf(answer)}-${n}` : `ab${passive ? `${answer.n}-` : ""}${n}`).pl(18).pr(22).py(3).border_l(3).text_size(BODY)
        .border_color(n === cur ? t.accent : inside ? t.accent + "88" : mine.length ? pt[SCOPE.block] + "cc" : parts.length ? pt[SCOPE.part] + "99" : "#00000000")
        .when(inside, (el) => el.bg(alpha(t.selected, 0.35)))
        .when(!inside && mine.length > 0, (el) => el.bg(pt[SCOPE.block] + "1a"))
        .on_mouse_down("left", passive ? pick : (_e, cx) => this.clickBlock(n, cx))
        .child(text);
      // a fresh answer: each block fades in a little after the one before (the transition's own delay, native)
      children.push(fresh ? this.appear(row, `ans:${this.turnKeyOf(answer)}:${n}`, Math.min(n, 12) * 90, 380) : row);
      // A comment sits under the last block it covers.
      const inlineOf = (c) => inlineList && c.anchor.span && c.anchor.block === blk.start; // drawn inside the list
      for (const c of notes.filter((c) => covers(blk, c) && !inlineOf(c) && !(blocks[n + 1] && covers(blocks[n + 1], c)))) {
        children.push(this.commentCard(c, pt, kindColor(c.kind)));
      }
      if (comp && comp.to === n && !(inlineList && comp.pick.span && comp.pick.block === blk.start)) { compAt = children.length; children.push(this.composer(pt)); }
    });
    if (passive) return;
    if (compAt !== null && this.reveal) { this.reveal = false; this.scroll.scroll_to_item(compAt); }
    else if (this.comp && !this.comp.diff && this.reveal) { this.reveal = false; this.scroll.scroll_to_item(this.childAt[this.comp.to] ?? 0); } // the box is inside a list block
  }

  render(cx) {
    const t = popupTheme(); // as the other popups (tv, jobs): the content area's surface, darker wells, the terminal's text
    const root = v_flex().id("annotate").track_focus(this.handle)
      .on_key_down((e, cx) => this.onKey(e, cx))
      .on_mouse_down("left", () => this.handle.focus())
      .on_scroll_wheel((e, cx) => this.onWheel(e, cx))
      .relative().w_full().h(POPUP_H).min_h(0).text_size(13).text_color(t.foreground).bg(t.popover).rounded(10).overflow_hidden();
    const answer = this.current();
    this.diffLines = 0; // set again by a long diff of the cursor's file (fileDiffRows)
    if (!this.address) return this.message(root, t, "No agent is focused.");
    if (this.switching) return root.child(div().h(HEADER_H).px(20).flex().items_center().text_size(16).font_semibold().child("Annotate"));
    if (this.view === "git") return this.renderGit(root, t);
    if (this.error) return this.message(root, t, this.error);
    if (!this.file) { const live = this.liveTurn() ?? this.echoTurn(); return live ? this.renderLiveOnly(root, t, live) : this.renderEmpty(root, t, "No answer yet."); }
    if (!answer) { const live = this.liveTurn() ?? this.echoTurn(); this.flushFade(cx); return live ? this.renderLiveOnly(root, t, live) : this.renderEmpty(root, t, "No answer yet."); }

    if (this.view === "chat") return this.renderChat(root, t, cx);

    const total = this.file.answers.length;
    const at = new Date(answer.at), pad = (n) => String(n).padStart(2, "0");
    const when = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
    const meta = [this.agentName(), this.mode === "visual" ? "VISUAL" : null, this.where(), `answer ${this.idx + 1}/${total}`, when, this.liveTurn() ? "working (ctrl-t: chat)" : null, this.subsRunning() ? "sub-agents running (ctrl-t: chat)" : null, this.compacting() ? "compacting" : null].filter(Boolean).join(" · ");
    const items = this.comp || this.stepCur != null ? [] : this.items();
    const notes = this.allCommentsFor(answer); // for D
    const children = [];
    this.stepsRows(children, answer, this.idx, t, "ast");
    this.answerRows(children, answer, t);
    this.flushFade(cx);
    this.showStep();

    return root
      .child(h_flex().flex_none().h(HEADER_H).px(20).gap(8).items_center().border_b_1().border_color(t.border)
        .child(div().text_size(16).font_semibold().child("Annotate"))
        .child(div().flex_1())
        .child(div().min_w(0).truncate().text_size(12).text_color(t.dim).child(meta)))
      .child(v_flex().id("annotate-body").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).py(10).children(children))
      .when(Boolean(this.search), (el) => el.child(this.searchBar(t)))
      .when(Boolean(this.handoff), (el) => el.child(this.handoffPanel(t)))
      .child(this.chatBar(t))
      .child(h_flex().flex_none().h(34).px(12).gap(2).items_center().border_t_1().border_color(t.border)
        .child(this.ctxPill(t))
        .child(this.keyButton("a-copy", "Y", "Copy", t, (cx) => this.copy(this.text, "copied answer", cx)))
        .when(this.stepCur == null, (el) => el.child(this.keyButton("a-comment", "c", "Comment", t, (cx) => this.startComment(cx))))
        .child(this.keyButton("a-handoff", "H", "Hand off", t, (cx) => this.startHandoff(cx)))
        .when(this.reviewCount() > 0, (el) => el
          .child(this.keyButton("a-review", "P", `Paste comments (${this.reviewCount()})`, t, (cx) => this.deliverReview("paste", cx)))
          .child(this.keyButton("a-review-send", "E", "Send", t, (cx) => this.deliverReview("send", cx))))
        .when(Boolean(answer.steps?.length), (el) => el.child(this.keyButton("a-steps", "S", "Steps", t, (cx) => this.cycleSteps(cx))))
        .child(this.keyButton("a-git", "F", "Changes", t, (cx) => this.toggleGit(cx)))
        .when(this.stepCur == null && this.commentsAtCursor().length > 0, (el) => el.child(this.keyButton("a-delete", "d", "Delete comment", t, (cx) => this.deleteAtCursor(cx))))
        .when(notes.length > 0, (el) => el.child(this.keyButton("a-delete-all", "D", `Delete all (${notes.length})`, t, (cx) => this.deleteAll(cx))))
        .when(this.numbers.length > 0, (el) => el.child(div().px(8).text_size(11.5).text_color(t.dim)
          .child(`${Math.min(...this.numbers.map((x) => x.num))}–${Math.max(...this.numbers.map((x) => x.num))} jump to list item`)))
        .child(items.length > 0 ? this.itemsBar(items, t) : div().flex_1())
        .child(this.keyButton("a-view", "^t", "Chat", t, (cx) => this.toggleView(cx)))
        .child(this.keyButton("a-older", "^h", "Older", t, (cx) => this.step(-1, cx)))
        .child(this.keyButton("a-newer", "^l", "Newer", t, (cx) => this.step(1, cx), true))
        .child(this.searchHint(t))
        .child(this.button("a-close", "Esc", t, () => closeOverlay(this.overlay))));
  }
}
