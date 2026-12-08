// Review: comments on terminal text, collected and sent to an agent.
//
//   copy mode (mods/copy-mode)  --capture-->  review  --paste or send (both paste.py)-->  agent
//
// Copy mode's `c` publishes a capture (the contract is "Capture API" in mods/copy-mode/main.js) and shows
// the layout block "review" (in the right panel). This mod holds the one panel (the block, props.block) and the dialog that asks
// for the comment (the same mod opened as an overlay with props.compose), so it is one `main.js`: a mod's
// imports can't go through stow's links. Everything is in sections: shared state, pure helpers (prompt text,
// labels), agent targeting, the panel, the dialog. Nothing here knows how a capture was made.
//
// State lives in shared state (persisted by the app, so comments survive a restart):
//   review.items    [{ id, at, text, comment, kind, terminal, machine, cwd, title, program, branch }]  in the order
//                   they are sent (kind: null, or a tag, see KINDS)
//                   A comment from neovim (nvim/lua/plugins/herdr/app-review.lua) also has ref ("@path#L10-12"), path, start, end, lang: the agent
//                   gets the reference, the panel shows `text` (the code) highlighted.
//   review.sent     { items, at } the last batch that went out, for Undo (cleared by the next comment, and shown for 20 s)
//   review.archive  [{ id, at, target, items }] the last 20 batches that went out
//   review.target   the agent's address the person chose (else it is guessed, see pickTarget)
//   review.handled  id of the last capture this mod took, so one capture opens one dialog
//
// Neovim hands comments over as files in <app home>/data/review-inbox (app-review.lua in the nvim config says how); the panel takes them
// when it starts and on the "review.inbox" command, and deletes each file once it is in review.items.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, ScrollHandle, TextView } from "gpui-base";
import { keycap, iconButton, chromeIcon } from "./shared-ui.js";
import { TextEditor, NONE, CHANGED } from "./shared-input.js";
import { fieldBox, colsFor } from "./shared-textbox.js";
import { focused, settings, shared, setShared, props, run, hc, exec, home, appHome, readTextFile, writeTextFile, checking, agents, panes, spaces, nextCommand, openOverlay, closeOverlay, notify } from "herdr";
import { panelTheme as theme } from "./shared-theme.js";
import { parseDiff, syntaxColors, diffElements } from "./shared-diffview.js";

// ---- Shared state -----------------------------------------------------------------------------------------

const K = { items: "review.items", sent: "review.sent", archive: "review.archive", target: "review.target", handled: "review.handled" };
const CAPTURE = "copy-mode.capture";
const BLOCK = "review"; // the mod, and its layout block
const CONSUMER = "copy-mode.consumer"; // where copy mode finds the block to show after a capture (its "Capture API")
const ARCHIVE_KEEP = 20;
// Tags a comment may carry (none by default). `color` names a theme colour.
const KINDS = [
  { id: "bug", label: "Bug", color: "ansi1" },
  { id: "fix", label: "Must fix", color: "ansi3" },
  { id: "question", label: "Question", color: "ansi4" },
  { id: "nit", label: "Nit", color: "dim" },
];
const kindOf = (id) => KINDS.find((k) => k.id === id) ?? null;
// none -> Bug -> Must fix -> Question -> Nit -> none
const nextKind = (id) => KINDS[KINDS.findIndex((k) => k.id === id) + 1]?.id ?? (id ? null : KINDS[0].id);
// Lines of terminal text a card shows; longer text scrolls inside its editor (code: CARD_ROWS, answers: MD_MAX_H).
const CARD_LINES = 5;
const INBOX_MAX_TEXT = 60000; // characters of code kept from one neovim comment
const CARD_ROWS = 8; // code lines a card's preview shows (v opens all of it)
const MD_MAX_H = 150; // px of an agent's answer a card shows as Markdown before it scrolls
// A comment on an agent's answer (the annotate mod: `anchor.lines`, its text a part of the answer's Markdown).
const isAnswer = (item) => Boolean(item.anchor?.lines) && !item.anchor.file;

// Comments belong to a space: the panel shows (and delivers, undoes, archives) those of the shown space only, and
// switching space switches the review. One list is kept for all spaces; an item with no `space` (made before this
// existed) counts as the shown space's and is stamped on the next write.
const curSpace = () => spaces().find((sp) => sp.active)?.id ?? null;
const allItems = () => shared(K.items) ?? [];
const isMine = (i, sp) => !i.space || i.space === sp;
const getItems = () => { const sp = curSpace(); return allItems().filter((i) => isMine(i, sp)); };
const putItems = (list) => {
  const sp = curSpace();
  setShared(K.items, [...allItems().filter((i) => !isMine(i, sp)), ...list.map((i) => (i.space ? i : { ...i, space: sp }))]);
};
// The space a terminal is in (a remote or closed one: the shown space).
const spaceOf = (terminal) => {
  const tab = terminal && panes().find((p) => p.terminal === terminal)?.tab;
  return (tab && spaces().find((sp) => sp.tabs.some((tb) => tb.id === tab))?.id) ?? curSpace();
};
const archiveOf = () => { const sp = curSpace(); return (shared(K.archive) ?? []).filter((b) => isMine(b, sp)); };
// The bar with Undo after a send goes away by itself after this long (the batch stays in the history, with Restore).
const SENT_MS = 20000;
const sentOf = () => { const s = shared(K.sent); return s && isMine(s, curSpace()) && Date.now() - (s.at ?? 0) < SENT_MS ? s : null; };
// The UTF-8 size of a text: the app's runtime has no TextEncoder, and encodeURIComponent throws on a lone surrogate.
const utf8Length = (text) => { let n = 0; for (const ch of text) { const c = ch.codePointAt(0); n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4; } return n; };

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// ---- Pure helpers (no host calls) -------------------------------------------------------------------------

// A code fence that the text cannot close: one backtick longer than its longest run (at least three).
function fence(text) {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return "`".repeat(Math.max(3, longest + 1));
}

const tilde = (path) => {
  const h = home();
  return path && h && (path === h || path.startsWith(`${h}/`)) ? `~${path.slice(h.length)}` : path;
};
const baseName = (path) => (path ? path.replace(/\/+$/, "").split("/").pop() || "/" : "");

// Where a comment was made, for a person: "api · claude" (folder and program), or what is known.
function sourceLabel(item) {
  return [baseName(item.cwd), item.program && item.program !== "shell" ? item.program : null].filter(Boolean).join(" · ") || "terminal";
}

// Removes the indent every non-blank line shares (terminal text is often indented).
function dedent(text) {
  const rows = text.split("\n");
  const indents = rows.filter((r) => r.trim()).map((r) => r.match(/^[ \t]*/)[0].length);
  const cut = indents.length ? Math.min(...indents) : 0;
  return cut ? rows.map((r) => r.slice(Math.min(cut, r.match(/^[ \t]*/)[0].length))).join("\n") : text;
}

// (Comments on an agent's answer are drawn as Markdown instead: isAnswer.)
// A card's code as a diff for lib/diffview.js (line numbers, syntax colours, red and green rows), or null for plain
// text: a comment on diff lines (annotate: `anchor.file`, its text the lines with their +/- markers) as those lines
// under a hunk header at its first line; code from neovim (`ref`) as unchanged lines from `start`. Both lose the indent
// all their lines share. The file's path (for the language) comes with it.
function cardDiff(item) {
  const a = item.anchor;
  if (a?.file && Number.isInteger(a.start)) {
    const lines = String(item.text).replace(/\n$/, "").split("\n");
    if (!lines.every((l) => l === "" || " +-".includes(l[0]))) return null;
    // the indent all the lines share is dropped after their markers: deep code would show mostly blanks in a narrow card
    const body = dedent(lines.map((l) => l.slice(1)).join("\n")).split("\n");
    // each side numbered from its own first line (oldStart / newStart; older comments only have the start of theirs)
    const o = a.oldStart ?? a.start, n = a.newStart ?? a.start;
    return { path: a.file, text: [`@@ -${o} +${n} @@`, ...lines.map((l, i) => (l[0] ?? " ") + body[i])].join("\n") };
  }
  if (!item.ref) return null;
  const path = item.path ?? item.ref.slice(1).split("#")[0];
  const code = dedent(String(item.text)).replace(/\s+$/, "").split("\n");
  return { path, text: [`@@ -${item.start ?? 1} +${item.start ?? 1} @@`, ...code.map((l) => ` ${l}`)].join("\n") };
}

// The message the agent gets. Comments are in the order they were made. A comment on terminal output quotes it in a
// code block with the comment as a blockquote; one on an agent's answer quotes it as a blockquote, the comment plain. ESC is removed: it would end a paste.
function buildPrompt(list) {
  const n = list.length;
  const out = [`# Review comments on terminal output (${n})`];
  // Where the comments were made (machine, folder, branch): said once when it is the same for all, else per comment.
  const whereOf = (item) => [item.machine, tilde(item.cwd), item.branch ? `branch ${item.branch}` : null].filter(Boolean).join(", ");
  const same = list.every((item) => whereOf(item) === whereOf(list[0])) && whereOf(list[0]);
  if (same) out.push("", `Context: ${same}.`);
  list.forEach((item, i) => {
    const where = same ? "" : whereOf(item);
    const tag = kindOf(item.kind);
    out.push("", `## ${i + 1}.${tag ? ` [${tag.label}]` : ""}${where ? ` (${where})` : ""}`, "");
    if (item.ref && item.anchor?.file) {
      // lines of a diff (the annotate mod): the reference and the lines themselves, which may be gone from the file
      const f = fence(item.text);
      out.push(item.ref, "", `${f}diff`, String(item.text).replace(/\s+$/, ""), f, "");
    } else if (item.ref) out.push(item.ref, "");
    else if (isAnswer(item)) {
      // an agent's answer is Markdown already: quoted as such (a code block would show its source), the comment below it
      const quote = String(item.text).replace(/^(?:[ \t]*\n)+/, "").replace(/\s+$/, "");
      for (const line of quote.split(/\r?\n/)) out.push(line ? `> ${line}` : ">");
      out.push("");
      out.push(...item.comment.split(/\r?\n/));
      return;
    } else {
      const text = dedent(item.text).replace(/^(?:[ \t]*\n)+/, "").replace(/\s+$/, "");
      const f = fence(text);
      out.push(f, text, f, "");
    }
    for (const line of item.comment.split(/\r?\n/)) out.push(`> ${line}`);
  });
  // Control characters other than newline and tab are dropped (ESC would end a paste), as paste.py does.
  return out.join("\n").replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
}

const when = (ms) => {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  const hm = `${d.getHours()}:${pad(d.getMinutes())}`;
  return new Date().toDateString() === d.toDateString() ? hm : `${d.getDate()}/${d.getMonth() + 1} ${hm}`;
};

// A quote for a card: every line (cut very long ones and very long quotes; the card scrolls).
function clipQuote(text, lines = 300, width = 400) {
  const rows = text.split("\n").map((l) => (l.length > width ? `${l.slice(0, width - 1)}…` : l));
  return (rows.length > lines ? [...rows.slice(0, lines), `… ${rows.length - lines} more lines`] : rows).join("\n");
}

// Neovim's comment as a review item, or null when the file is not one. Everything is checked: it is a file anyone
// could have dropped there.
function inboxItem(raw) {
  const str = (v) => (typeof v === "string" ? v : null);
  const num = (v) => (Number.isInteger(v) && v > 0 ? v : null);
  if (!raw || typeof raw !== "object") return null;
  const id = str(raw.id), ref = str(raw.ref), comment = str(raw.comment)?.trim(), text = str(raw.text);
  if (!id || !/^[0-9a-z]{1,40}$/i.test(id) || !ref?.startsWith("@") || !comment || text === null) return null;
  const start = num(raw.start), end = num(raw.end);
  return {
    id, at: Number.isFinite(raw.at) ? raw.at : Date.now(), ref: ref.replace(/[\r\n\x1b]/g, " ").slice(0, 500),
    path: str(raw.path), start, end, lang: str(raw.lang),
    text: text.length > INBOX_MAX_TEXT ? `${text.slice(0, INBOX_MAX_TEXT)}\n…` : text,
    kind: kindOf(raw.kind)?.id ?? null, comment: comment.slice(0, 4000), terminal: str(raw.terminal), machine: null, cwd: str(raw.cwd), title: null,
    program: str(raw.program) ?? "nvim", branch: str(raw.branch),
  };
}

// The editor's name for a language: the file's extension (as the files mod does), else neovim's filetype.
const EDITOR_LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
function editorLang(item) {
  const name = item.path ? item.path.split("/").pop() : "";
  const ext = name.lastIndexOf(".") > 0 ? name.split(".").pop().toLowerCase() : item.lang || "txt";
  return EDITOR_LANG[ext] ?? ext;
}

// ---- Agents: where the review goes --------------------------------------------------------------------------

const agentLabel = (a) => `${a.program?.name ?? a.app ?? "agent"} · ${a.pane_name ?? a.tab_name}`;
const statusColor = (t, status) => ({ working: t.working, blocked: t.blocked, done: t.done, idle: t.idle })[status] ?? t.unknown;

// The agent chosen by hand, else one beside the newest comment (same tab, then same space), else the focused one,
// else the first.
function pickTarget(list) {
  const all = agents();
  const chosen = shared(K.target);
  const byAddress = (address) => all.find((a) => a.address === address);
  if (chosen && byAddress(chosen)) return byAddress(chosen);
  const last = list.at(-1);
  const tab = last && panes().find((p) => p.terminal === last.terminal)?.tab;
  const space = tab && spaces().find((sp) => sp.tabs.some((tb) => tb.id === tab))?.id;
  const other = (a) => !last || a.address !== last.terminal;
  return all.find((a) => tab && a.tab === tab && other(a))
    ?? all.find((a) => space && a.space === space && other(a))
    ?? all.find((a) => a.focused) ?? all[0] ?? null;
}

// ---- Look: small pieces shared by the panel and the dialog --------------------------------------------------------

const STATUS_WORD = { working: "working", blocked: "needs input", done: "done", idle: "idle" };

const glyph = chromeIcon;
// The agent's own icon from the app's program table (a one-colour glyph or a picture), else a terminal glyph.
const agentIcon = (a, size, color) => {
  const p = a?.program;
  if (!p?.icon) return glyph("terminal", size, color);
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
};

// The quote of a comment: an accent bar and monospace text, one child per line (the layout keeps no line breaks).
// `scroll: { id, rows }`: a card's quote is at most `rows` rows high, wrapped lines included (a fixed line height and a
// height cap), and scrolls when longer, like the code editor of a neovim comment. Built like the dialog's quote: the
// scroll area is a plain element around the whole block.
const QUOTE_LINE = 15;
function quoteBlock(t, lines, scroll = null) {
  const block = h_flex().rounded(6).bg(t.background).overflow_hidden()
    .child(div().w(2).bg(t.accent).flex_none())
    .child(v_flex().flex_1().min_w(0).px(8).py(4).text_size(11).text_color(t.muted).font_family(settings().font_family)
      .when(Boolean(scroll), (el) => el.line_height(`${QUOTE_LINE}px`))
      .children(lines.map((line) => div().child(line || " "))));
  return scroll
    ? div().id(scroll.id).max_h(scroll.rows * QUOTE_LINE + 8).overflow_y_scrollbar().rounded(6).child(block)
    : block;
}

// A read-only editor for a card (or for its popup, `big`): neovim code with its language, copy-mode text plain and wrapped.
function makeEditor(item, big = false) {
  const t = theme(), font = settings();
  return EditorState.new({
    language: item.ref ? editorLang(item) : "txt", readonly: true, value: dedent(item.text).replace(/\s+$/, ""),
    line_numbers: false, folding: false, soft_wrap: !item.ref,
    font_family: font.font_family, font_size: big ? font.font_size : Math.max(11, font.font_size - 2),
    syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 },
  });
}

// The keys of the panel and of the prefix popup, for the keys-help popup (`?` in the panel or its Help link). The
// prefix keys are bound in mods/prefix/main.js (p, P, R, E): keep this list in step.
const HELP = [
  ["ANYWHERE (PREFIX = CTRL-G)", [
    [["prefix", "P"], "show or hide this panel"],
    [["prefix", "p"], "focus this panel"],
    [["prefix", "R"], "paste the comments into the agent's prompt"],
    [["prefix", "E"], "send the comments to the agent"],
    [["prefix", "V"], "view the selected comment (else the newest) in a popup"],
  ]],
  ["IN THE PANEL", [
    [["j", "k"], "select a comment"],
    [["J", "K"], "move it down or up"],
    [["space"], "fold or open it (⇧: all of them)"],
    [["e"], "edit"],
    [["v"], "view the code or text in a popup"],
    [["t"], "tag"],
    [["d"], "delete"],
    [["p"], "paste (⇧: only the selected one)"],
    [["s"], "send (⇧: only the selected one)"],
    [["h"], "history of sent batches"],
    [["?"], "this help"],
    [["esc"], "back (last: to the terminal)"],
    [["ctrl-h", "alt-h"], "back to the terminal at once"],
  ]],
];

// ---- The mod: the panel, or the dialog when props().compose is set --------------------------------------------

export default class Review extends View {
  init(_props, cx) {
    if (!checking() && !props()?.overlay && shared(CONSUMER) !== BLOCK) setShared(CONSUMER, BLOCK);
    this.compose = props()?.compose ?? null;
    const snippetId = props()?.snippet ?? null;
    if (snippetId) {
      // the popup with one card's code or text in a big editor
      this.snippet = allItems().find((i) => i.id === snippetId) ?? null;
      this.handle = cx.focus_handle();
      this.handle.focus();
      cx.timer.after(150, () => this.handle.focus());
      if (this.snippet) this.snippetState = makeEditor(this.snippet, true);
      else closeOverlay(props().overlay);
    } else if (this.compose) this.initCompose(cx);
    else {
      this.picking = false;
      this.view = "list"; // or "archive"
      this.sel = 0; // the card the keys act on
      this.scroll = ScrollHandle.new(); // the list's position: the selected card is scrolled into view through it
      this.handle = cx.focus_handle();
      this.noEditor = new Set(); // items an editor could not be made for (not retried)
      this.editors = new Map(); // item id -> read-only code editor state (made in handlers, never in render)
      this.folded = new Set(); // ids of the cards folded to their header (Space, shift-Space, or the arrow)
      this.diffs = new Map(); // item id -> { text, model }: a card's code parsed for lib/diffview.js
      this.diffColors = new Map(); // syntax colours from delta (lib/diffview.js syntaxColors)
      // A redraw asked for from outside a handler (delta's colours arrived): this task's context outlives any render.
      cx.spawn(async (cx2) => { for (;;) { await new Promise((r) => { this.wake = r; }); cx2.notify(); } });
      cx.spawn(async (cx2) => { await this.takeInbox(cx2); });
      // Key commands (review.paste, review.send: keys.json or the prefix popup, see README), delivered to the shown panel.
      cx.spawn(async (cx2) => {
        for (;;) {
          const command = await nextCommand();
          if (command === "send" || command === "paste") await this.deliver(command, cx2);
          else if (command === "inbox") await this.takeInbox(cx2);
          else if (command === "view") { const list = getItems(); const item = list[this.keyed ? this.sel : list.length - 1]; if (item) this.openSnippet(item); }
          // from outside (`herdr-app do review.focus`, neovim at its right edge): the panel takes the keyboard now and
          // Esc / review.leave go back to the terminal that had it (prefix p does this through shared state instead)
          else if (command === "focus") { const f = focused(); if (f?.terminal) this.back = f.terminal; this.handle.focus(); cx2.notify(); }
          // alt-h (keys.json "mod:review"; ctrl-h is matched in key()): back to the terminal at once
          else if (command === "leave") this.leave();
        }
      });
    }
  }

  render(cx) {
    return props()?.snippet ? this.renderSnippet() : this.compose ? this.renderCompose(cx) : this.renderPanel(cx);
  }

  openHelp() {
    openOverlay({ mod: "keys-help", kind: "dialog", width: 460, modal: true, props: { title: "Review keys", groups: HELP } });
  }

  // `fromPanel`: opened from the panel (its button or `v`), so closing gives the keyboard back to the panel, not to the
  // terminal that had it before. Opened by the prefix key from a terminal, closing leaves the keyboard where it goes.
  openSnippet(item, fromPanel = false) {
    openOverlay({ mod: BLOCK, kind: "dialog", width: 0.7, height: 0.7, modal: true, props: { snippet: item.id, fromPanel } });
  }

  closeSnippet() {
    closeOverlay(props().overlay); // the keyboard goes back to the panel in close(), whichever way the popup was closed
  }

  renderSnippet() {
    const t = theme();
    const item = this.snippet;
    if (!item || !this.snippetState) return div();
    const label = item.ref ? item.ref.slice(1).replace("#L", ":") : sourceLabel(item);
    return v_flex().id("review-snippet").track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.key === "escape" || e.key === "q") { this.closeSnippet(); cx.stop_propagation(); } })
      .size_full().p(14).gap(10).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center().gap(8)
        .child(glyph(item.ref ? "file-text" : "terminal", 14, t.dim))
        .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().child(label))
        .child(iconButton(t, "rv-snippet-x", "x", () => this.closeSnippet(), "Close (Esc)")))
      .child(div().flex_1().min_h(0).rounded(8).bg(t.background).overflow_hidden().child(Editor.new(this.snippetState).size_full()));
  }

  // ---- Panel ----------------------------------------------------------------------------------------------

  // Read-only editor states for the cards: the text selected in copy mode (plain,
  // wrapped). An editor scrolls and selects like the code blocks do. Safe to run any time.
  ensureEditors(cx) {
    // Forget the editors of comments that are gone for good (not those a pending Undo brings back).
    const keep = new Set([...allItems(), ...(shared(K.sent)?.items ?? [])].map((i) => i.id));
    for (const [id, state] of this.editors) if (!keep.has(id)) { state.release(); this.editors.delete(id); }
    for (const item of allItems()) {
      if (this.editors.has(item.id) || this.noEditor.has(item.id)) continue;
      // drawn as a diff or as Markdown (codePreview): no editor needed
      if (cardDiff(item) || isAnswer(item)) { this.noEditor.add(item.id); continue; }
      try {
        this.editors.set(item.id, makeEditor(item));
      } catch { this.noEditor.add(item.id); /* no preview: the card falls back to plain text */ }
    }
    cx?.notify();
  }

  // Moves comments dropped by neovim (nvim/lua/plugins/herdr/app-review.lua) from the inbox folder into the review, oldest first.
  async takeInbox(cx) {
    if (checking()) return;
    if (this.taking) { this.again = true; return; } // a file may have landed after the folder was listed
    this.taking = true;
    try {
      const dir = `${appHome()}/data/review-inbox`;
      const found = await exec("find", [dir, "-maxdepth", "1", "-name", "*.json", "-type", "f"], { timeout: 5000 });
      const files = found.code === 0 ? found.stdout.split("\n").filter(Boolean).sort() : [];
      const found2 = [];
      for (const file of files) {
        let item = null;
        try { item = inboxItem(JSON.parse((await readTextFile(file)) ?? "null")); } catch { /* not ours: dropped below */ }
        if (item) found2.push(item);
        await exec("rm", ["-f", file], { timeout: 5000 });
      }
      // oldest first (the file names do not sort by time within a second)
      const added = found2.sort((a, b) => a.at - b.at).filter((item) => !allItems().some((i) => i.id === item.id));
      if (added.length) putItems([...getItems(), ...added.map((item) => ({ ...item, space: spaceOf(item.terminal) }))]);
      if (added.length) setShared(K.sent, null);
    } catch { /* no folder yet, or no find: nothing to take */ } finally {
      this.taking = false;
      this.ensureEditors(cx);
      if (this.again) { this.again = false; await this.takeInbox(cx); }
    }
  }

  // Takes a new capture from copy mode: opens the dialog for its comment. Safe to run on every render.
  takeCapture() {
    const c = shared(CAPTURE);
    if (!c || c.id === shared(K.handled)) return;
    setShared(K.handled, c.id);
    setShared(CAPTURE, null); // taken: the terminal text is in the dialog's props now, not in the saved state
    // modal: a click beside the dialog must not throw the capture away (it is handled already)
    openOverlay({ mod: BLOCK, kind: "dialog", width: 580, modal: true, props: { compose: { capture: c } } });
  }

  edit(item) {
    openOverlay({ mod: BLOCK, kind: "dialog", width: 580, modal: true, props: { compose: { edit: item.id } } });
  }

  remove(item) {
    putItems(getItems().filter((i) => i.id !== item.id));
  }

  // mode "paste": into the agent's prompt as a paste, nothing submitted (you read it, edit it, press Enter).
  // mode "send": typed and submitted. Either way the comments are archived only once delivered.
  // `only`: the id of the one comment to deliver (the rest stay), else all of them.
  async deliver(mode, cx, only = null) {
    if (this.sending) return;
    const all = getItems();
    const list = only ? all.filter((i) => i.id === only) : all;
    const target = pickTarget(all);
    if (!list.length) return;
    if (!target) return notify({ title: "No agent to send to", body: "Start an agent, or use Copy.", level: "warning", timeout: 4000 });
    if (target.status === "blocked") {
      return notify({ title: "Agent is waiting for you", body: `${agentLabel(target)} needs an answer first. Nothing was sent.`, level: "warning", timeout: 5000 });
    }
    this.sending = mode;
    cx.notify();
    try {
      const text = buildPrompt(list);
      if (mode === "paste") await this.paste(target.address, text);
      else {
        if (utf8Length(text) > 100000) throw new Error("the message is over 100 KB: send fewer comments at a time");
        // Like a paste, then Enter: `hc send` waits for ~3 s of quiet in the terminal, which an agent that keeps redrawing
        // (or one on another machine) rarely gives. Only when the attach can't be made (exit 1: nothing was typed) it
        // falls back to `hc send`, which also waits while a person's unfinished draft is in the prompt: stop waiting after
        // a while (the draft is left alone).
        try { await this.paste(target.address, text, true); }
        catch (err) {
          if (err.code !== 1) throw err;
          const r = await Promise.race([hc(["send", target.address, text]), new Promise((_, no) => cx.timer.after(60000, () => no(new Error("the agent's prompt has an unfinished draft (the message may still be sent once it is cleared); clear it or use Paste to chat"))))]);
          if (r.code !== 0) throw new Error(r.stderr.trim() || `hc send exited with ${r.code}`);
        }
      }
      setShared(K.archive, [{ id: newId(), at: Date.now(), space: curSpace(), mode, target: target.address, items: list }, ...(shared(K.archive) ?? [])].slice(0, ARCHIVE_KEEP));
      const at = Date.now();
      setShared(K.sent, { space: curSpace(), items: list, to: agentLabel(target), verb: mode === "paste" ? "Pasted" : "Sent", at });
      cx.timer.after(SENT_MS + 200, () => { if (shared(K.sent)?.at === at) setShared(K.sent, null); });
      // from the list as it is now (comments may have come in or changed while this was being delivered)
      const gone = new Set(list.map((i) => i.id));
      putItems(getItems().filter((i) => !gone.has(i.id)));
      this.sel = Math.min(this.sel, Math.max(0, getItems().length - 1));
      // A paste waits for you in the prompt: go there.
      if (mode === "paste" && panes().some((p) => p.terminal === target.address)) run("pane.focus", { terminal: target.address });
    } catch (err) {
      notify({ title: mode === "paste" ? "Review not pasted" : "Review not sent", body: `${String(err.message ?? err).slice(0, 200)} Your comments are kept.`, level: "error", timeout: 6000 });
    } finally {
      this.sending = null;
      cx.notify();
    }
  }

  // The text goes through a file (any length, nothing on a command line) to paste.py, which deletes it. submit: Enter too.
  // A failure has `code` (paste.py's exit code: 1 means nothing was typed; 4 part of it may have been; 5 not submitted).
  async paste(terminal, text, submit = false) {
    const file = `${appHome()}/data/review-paste-${newId()}.txt`;
    await writeTextFile(file, text, null);
    // paste.py deletes the file itself; if it never ran, the comments must not stay on disk
    const r = await exec("python3", ["-I", `${appHome()}/mods/review/paste.py`, ...(submit ? ["--submit"] : []), terminal, file], { timeout: terminal.includes("/") ? 70000 : 30000 })
      .catch(async (err) => { await exec("rm", ["-f", file]).catch(() => {}); throw err; });
    if (r.code !== 0) await exec("rm", ["-f", file]).catch(() => {});
    if (r.code !== 0) throw Object.assign(new Error(r.stderr.trim() || "the agent's prompt did not take the paste"), { code: r.code });
  }

  copy(cx) {
    const list = getItems();
    if (!list.length) return;
    cx.write_to_clipboard(buildPrompt(list));
    notify({ title: "Copied", body: `${list.length} comment${list.length > 1 ? "s" : ""} as Markdown.`, level: "success", timeout: 2500 });
  }

  undo(cx) {
    const sent = sentOf();
    if (!sent) return;
    putItems([...sent.items, ...getItems()]);
    this.ensureEditors(cx);
    setShared(K.sent, null);
    const newest = archiveOf()[0]; // the batch of this space that is being undone
    setShared(K.archive, (shared(K.archive) ?? []).filter((b) => b.id !== newest?.id));
  }

  setKind(item) {
    putItems(getItems().map((i) => (i.id === item.id ? { ...i, kind: nextKind(i.kind) } : i)));
  }

  // Moves a comment up (-1) or down (1) in the list, which is the order it is sent in.
  move(item, by) {
    const list = [...getItems()];
    const from = list.findIndex((i) => i.id === item.id), to = from + by;
    if (from < 0 || to < 0 || to >= list.length) return;
    [list[from], list[to]] = [list[to], list[from]];
    putItems(list);
    this.sel = to;
  }

  // Back to the comments of a batch that went out (not those already there).
  restore(batch, cx) {
    const have = new Set(getItems().map((i) => i.id));
    putItems([...getItems(), ...batch.items.filter((i) => !have.has(i.id))]);
    setShared(K.sent, null);
    this.view = "list";
    this.ensureEditors(cx);
  }

  dropBatch(batch) {
    setShared(K.archive, (shared(K.archive) ?? []).filter((b) => b.id !== batch.id));
  }

  // $HERDR_RUN_NVIM (as herdr-run), else nvim from PATH (the app's PATH may differ from the shell's)
  async nvimBin() {
    const r = await exec("sh", ["-c", 'printf %s "${HERDR_RUN_NVIM:-nvim}"'], { timeout: 5000 });
    return r.stdout || "nvim";
  }

  // Goes to where a comment was made: its terminal, and for neovim's comments the file and line in that neovim.
  async jump(item) {
    this.leaving = Date.now(); // the panel's own click handler must not take the keyboard back (see renderPanel)
    if (item.terminal) run("pane.focus", { terminal: item.terminal });
    if (!item.ref || !item.path || !item.terminal || item.terminal.includes("/")) return;
    try {
      if (!item.path.startsWith("/") && !item.cwd) throw new Error("the folder of this comment is not known");
      const abs = item.path.startsWith("/") ? item.path : `${item.cwd}/${item.path}`;
      // nvim's socket for a terminal: the convention of nvim/lua/plugins/herdr/server.lua
      const dir = (await exec("sh", ["-c", 'printf %s "${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}"'], { timeout: 5000 })).stdout;
      const sock = `${dir}/herdr-nvim-${item.terminal.replace(/[^A-Za-z0-9]/g, "_")}.sock`;
      const expr = `luaeval("require('plugins.herdr.app-review').open(_A[1], _A[2])", ${JSON.stringify([abs, item.start ?? 1])})`;
      const r = await exec(await this.nvimBin(), ["--server", sock, "--remote-expr", expr], { timeout: 5000 });
      if (r.code !== 0) throw new Error(r.stderr.trim() || "that neovim did not answer");
    } catch (err) {
      notify({ title: "Could not open the file", body: String(err.message ?? err).slice(0, 160), level: "warning", timeout: 4000 });
    }
  }

  // Gives the keyboard back to the terminal that had it before the panel took it (else the pane to the left).
  leave() {
    if (this.back && panes().some((p) => p.terminal === this.back)) run("pane.focus", { terminal: this.back });
    else run("pane.go", { direction: "left" });
  }

  // Keys when the panel has the keyboard (click it, or pane.go onto it).
  key(e, cx) {
    // ctrl-h: back to the terminal (alt-h is bound in keys.json "mod:review", to beat the app's own alt-h). Matched here,
    // not bound, so that the compose and snippet popups (the same mod) keep ctrl-h (backspace) in their editors.
    if (e.modifiers.control && !e.modifiers.alt && !e.modifiers.platform && e.key === "h") { this.leave(); cx.stop_propagation(); return; }
    if (e.modifiers.control || e.modifiers.alt || e.modifiers.platform) return;
    const list = getItems();
    const item = list[this.sel];
    const raw = e.key;
    const shift = Boolean(e.modifiers.shift) || (raw.length === 1 && raw !== raw.toLowerCase());
    const k = raw.length === 1 ? raw.toLowerCase() : raw;
    // Esc: back from the history, else drop the selection (nothing selected: the key is not ours)
    if (k === "escape") {
      if (this.view !== "list") this.view = "list";
      else if (this.keyed && list.length) this.keyed = false; // a selection is only there to drop if a card shows it
      else { this.leave(); cx.stop_propagation(); return; }
      cx.stop_propagation();
      cx.notify();
      return;
    }
    // The selection is shown only once keys are used: the first key (not a move) shows it instead of acting on
    // a card you cannot see yet.
    if (!this.keyed && list.length && !["j", "k", "down", "up", "h", "?"].includes(k)) {
      this.keyed = true;
      cx.stop_propagation();
      cx.notify();
      return;
    }
    this.keyed = true;
    const at = (n) => { this.sel = Math.max(0, Math.min(list.length - 1, n)); };
    if (k === "?") this.openHelp();
    else if (k === "h") this.view = this.view === "list" ? "archive" : "list";
    else if (this.view !== "list") return;
    else if ((k === "j" || k === "down") && !shift) at(this.sel + 1);
    else if ((k === "k" || k === "up") && !shift) at(this.sel - 1);
    else if ((k === "j" || k === "down") && item) this.move(item, 1);
    else if ((k === "k" || k === "up") && item) this.move(item, -1);
    else if ((k === "e" || k === "enter") && item) this.edit(item);
    else if ((k === "space" || k === " ") && !shift && item) this.toggleFold(item);
    else if ((k === "space" || k === " ") && shift) this.foldAll(list);
    else if ((k === "d" || k === "x" || k === "backspace" || k === "delete") && item) { this.remove(item); at(this.sel); if (list.length < 2) this.keyed = false; }
    else if (k === "v" && item) this.openSnippet(item, true);
    else if (k === "t" && item) this.setKind(item);
    else if (k === "p") this.deliver("paste", cx, shift && item ? item.id : null);
    else if (k === "s") this.deliver("send", cx, shift && item ? item.id : null);
    else return;
    // The selection follows the viewport: a card moved to by j/k/J/K (or left behind by a delete) is always in view.
    if (this.view === "list" && list.length) this.scroll.scroll_to_item(Math.max(0, Math.min(getItems().length - 1, this.sel)));
    cx.stop_propagation();
    cx.notify();
  }

  // Space / the arrow: fold one card to its header, or open it; shift-Space: fold them all, or open them all when they all are.
  toggleFold(item) { this.folded.has(item.id) ? this.folded.delete(item.id) : this.folded.add(item.id); }
  foldAll(list) {
    if (list.every((i) => this.folded.has(i.id))) this.folded.clear();
    else list.forEach((i) => this.folded.add(i.id));
  }

  // A card's code: as a diff (lib/diffview.js; cardDiff says which cards have one), its first CARD_ROWS lines; else the
  // neovim code in a small read-only editor, or the quoted terminal text.
  codePreview(t, item) {
    const cd = cardDiff(item);
    if (cd) {
      let d = this.diffs.get(item.id);
      if (!d || d.text !== cd.text) this.diffs.set(item.id, d = { text: cd.text, model: parseDiff(cd.text) });
      const colors = syntaxColors(d.model, { path: cd.path, theme: t, cache: this.diffColors, done: () => this.wake?.() });
      const size = Math.max(11, (settings().font_size ?? 13) - 2);
      // the hunk header (row 0) is left out: the card's header already says where the lines are
      const rows = diffElements(d.model, { theme: t, id: `rv-d-${item.id}`, colors: colors ?? null, fontSize: size }).elements.slice(1);
      const more = rows.length - CARD_ROWS;
      return v_flex().rounded(6).bg(t.background).overflow_hidden().py(2)
        .children(rows.slice(0, CARD_ROWS))
        .when(more > 0, (el) => el.child(div().px(8).py(1).text_size(10.5).text_color(t.dim).child(`+ ${more} more line${more === 1 ? "" : "s"} · v to view`)));
    }
    // a part of an agent's answer: rendered as the answer was, in a quote with an accent bar, scrolling when long
    if (isAnswer(item)) {
      return h_flex().rounded(6).bg(t.background).overflow_hidden()
        .child(div().w(2).bg(t.accent).flex_none())
        .child(div().id(`rv-md-${item.id}`).flex_1().min_w(0).max_h(MD_MAX_H).overflow_y_scrollbar().px(10).py(6).text_size(12.5).text_color(t.muted)
          .child(TextView.markdown(`rv-mdt-${item.id}`, dedent(String(item.text)).trim()).selectable(true)));
    }
    const state = this.editors.get(item.id);
    // A quote may wrap, which the count of its lines doesn't show: at least two rows, so a long line is not one.
    const rows = Math.max(2, dedent(item.text).replace(/\s+$/, "").split("\n").length);
    const lineH = Math.round(Math.max(11, settings().font_size - 2) * 1.5);
    return v_flex().rounded(8).bg(t.background).overflow_hidden()
      .child(state
        ? div().h(Math.min(rows, CARD_LINES) * lineH + 10).child(Editor.new(state).size_full())
        : quoteBlock(t, clipQuote(item.text).split("\n"), { id: `rv-q-${item.id}`, rows: CARD_LINES }));
  }

  renderPanel(cx) {
    this.takeCapture();
    // `prefix p` asks for the keyboard through shared state (the popup it comes from cannot wait for us)
    const asked = shared("review.focus");
    if (asked?.at && asked.at !== this.askedAt && Date.now() - asked.at < 4000) {
      this.askedAt = asked.at;
      if (asked.terminal) this.back = asked.terminal;
      cx?.timer.after(150, () => this.handle.focus());
    }
    // where Esc goes back to: the terminal that had the keyboard last
    const was = focused();
    if (was?.terminal) this.back = was.terminal;
    const t = theme();
    const list = getItems();
    // another space: its own comments; the selection starts over
    const space = curSpace();
    if (space !== this.space) { this.space = space; this.sel = 0; this.keyed = false; this.view = "list"; this.picking = false; }
    // Comments made in the dialog (another instance of this mod) have no editor yet: make them outside the render.
    if (!this.ensuring && list.some((i) => !this.editors.has(i.id) && !this.noEditor.has(i.id))) {
      this.ensuring = true;
      cx?.timer.after(0, (c) => { this.ensuring = false; this.ensureEditors(c); });
    }
    const sent = sentOf();
    const target = pickTarget(list);
    const busy = Boolean(this.sending);
    const archiveView = this.view === "archive";
    this.sel = Math.max(0, Math.min(this.sel, list.length - 1));

    const meta = (item) =>
      h_flex().items_center().gap(6).min_w(0)
        .child(glyph(item.ref ? "file-text" : "terminal", 12, t.dim))
        .child(div().truncate().text_size(11.5).text_color(t.muted).child(item.ref ? item.ref.slice(1).replace("#L", ":") : (baseName(item.cwd) || sourceLabel(item))));

    const mini = (name) => (id, onClick, off, tip) =>
      div().id(id).w(20).h(20).flex().items_center().justify_center().rounded(5).flex_none().opacity(off ? 0.3 : 1)
        .when(!off, (el) => el.cursor_pointer().hover((st) => st.bg(t.hover)).on_click(onClick)).tooltip(tip).child(svg(name).size(13).flex_none().text_color(t.dim));
    const upBtn = mini("mods/review/chevron-up.svg"), downBtn = mini("mods/workspace-chrome/chevron-down.svg");
    const expandBtn = mini("mods/review/expand.svg");
    const pasteBtn = mini("mods/review/paste.svg"), sendBtn = mini("mods/review/send.svg");

    const kindPill = (item) => {
      const k = kindOf(item.kind);
      const c = k ? t[k.color] : t.dim;
      return div().id(`rv-kind-${item.id}`).h(18).px(6).flex().items_center().rounded(10).flex_none().cursor_pointer().text_size(10.5).font_medium()
        .border_1().border_color(k ? c : t.border).text_color(c).when(Boolean(k), (el) => el.bg(t.selected))
        .hover((st) => st.bg(t.hover)).on_click((_e, cx2) => { this.setKind(item); cx2.notify(); }).tooltip(k ? `Tag: ${k.label}. Click to change it (Bug, Must fix, Question, Nit, none)` : "Add a tag (Bug, Must fix, Question, Nit)").child(k ? k.label : "Tag");
    };

    // A card: a stripe in its tag's colour, a header (fold arrow, number, where it is from, tag), the comment, the code or
    // text it is about, and its buttons. Folded: the header with the comment's first line in place of where it is from.
    const card = (item, i) => {
      const folded = this.folded.has(item.id), on = this.keyed && i === this.sel, k = kindOf(item.kind);
      const hue = k ? t[k.color] : t.border;
      const arrow = div().id(`rv-f-${item.id}`).w(16).h(18).flex().items_center().justify_center().rounded(4).flex_none().cursor_pointer()
        .text_size(11).text_color(on ? t.accent : t.dim).hover((st) => st.bg(t.hover))
        .on_click((_e, cx2) => { this.sel = i; this.toggleFold(item); cx2.notify(); })
        .tooltip(folded ? "Open (space)" : "Fold (space)").child(folded ? "▸" : "▾");
      return h_flex().id(`rv-${item.id}`).items_stretch().rounded(8).overflow_hidden().bg(t.surface).border_1()
        .border_color(on ? t.accent : t.border)
        .on_click(() => { this.sel = i; })
        .child(div().w(3).flex_none().bg(hue))
        .child(v_flex().flex_1().min_w(0).gap(6).pl(6).pr(8).py(6)
          .child(h_flex().items_center().gap(6).min_w(0)
            .child(arrow)
            .child(div().h(18).min_w(18).px(4).flex().items_center().justify_center().rounded(5).bg(t.selected).flex_none().text_size(10).font_medium().text_color(t.muted).child(String(i + 1)))
            .child(folded
              ? div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(item.comment.split("\n")[0])
              : div().id(`rv-src-${item.id}`).flex_1().min_w(0).cursor_pointer().on_click(() => this.jump(item))
                .tooltip(item.ref && item.path ? "Open this file at this line in neovim" : "Go to the terminal this came from").child(meta(item)))
            .when(!folded, (el) => el.child(expandBtn(`rv-x-${item.id}`, () => this.openSnippet(item, true), false, "View the code or text in a popup")))
            .child(kindPill(item)))
          .when(!folded, (el) => el
            .child(v_flex().px(2).text_size(13).line_height("18px").text_color(t.foreground).children(item.comment.split("\n").map((line) => div().child(line || " "))))
            .child(this.codePreview(t, item))
            .child(h_flex().items_center().gap(2).opacity(on ? 1 : 0.7)
              .child(upBtn(`rv-up-${item.id}`, () => this.move(item, -1), i === 0, "Move up (sent earlier)"))
              .child(downBtn(`rv-dn-${item.id}`, () => this.move(item, 1), i === list.length - 1, "Move down (sent later)"))
              .child(div().flex_1())
              .child(pasteBtn(`rv-p1-${item.id}`, (_e, cx2) => this.deliver("paste", cx2, item.id), !target || busy, "Paste only this comment into the agent's prompt (no Enter)"))
              .child(sendBtn(`rv-s1-${item.id}`, (_e, cx2) => this.deliver("send", cx2, item.id), !target || busy, "Send only this comment to the agent"))
              .child(iconButton(t, `rv-ed-${item.id}`, "square-pen", () => this.edit(item), "Edit the comment and its tag"))
              .child(iconButton(t, `rv-rm-${item.id}`, "x", () => this.remove(item), "Delete this comment")))));
    };

    const archive = archiveOf();
    const batchRow = (b) =>
      v_flex().id(`rv-b-${b.id}`).gap(5).px(8).py(6).rounded(8).bg(t.surface).border_1().border_color(t.border)
        .child(h_flex().items_center().gap(8)
          .child(div().flex_1().min_w(0).truncate().text_size(12).font_medium().child(`${b.mode === "paste" ? "Pasted" : "Sent"} ${b.items.length} comment${b.items.length > 1 ? "s" : ""}`))
          .child(div().text_size(11).text_color(t.dim).flex_none().child(when(b.at)))
          .child(div().id(`rv-rs-${b.id}`).px(8).h(22).flex().items_center().rounded(6).text_size(11.5).font_medium().text_color(t.accent).cursor_pointer()
            .hover((st) => st.bg(t.hover)).on_click((_e, cx2) => { this.restore(b, cx2); cx2.notify(); }).child("Restore"))
          .child(iconButton(t, `rv-bx-${b.id}`, "x", () => this.dropBatch(b), "Remove from the history")))
        .child(v_flex().gap(3).children(b.items.slice(0, 3).map((it) =>
          h_flex().gap(6).min_w(0)
            .when(Boolean(kindOf(it.kind)), (el) => el.child(div().text_size(11.5).font_medium().flex_none().text_color(t[kindOf(it.kind).color]).child(kindOf(it.kind).label)))
            .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(it.comment)))))
        .when(b.items.length > 3, (el) => el.child(div().text_size(11).text_color(t.dim).child(`+ ${b.items.length - 3} more`)));

    const agentRow = (a, { current = false, onClick = null } = {}) =>
      h_flex().gap(8).items_center().min_w(0)
        .child(div().w(22).h(22).flex().items_center().justify_center().rounded(6).bg(t.raised).border_1().border_color(t.border).flex_none().child(agentIcon(a, 13, t.foreground)))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().truncate().text_size(12.5).font_medium().text_color(t.foreground).child(a ? agentLabel(a) : "No agent running"))
          .child(a
            ? h_flex().items_center().gap(5).child(div().w(6).h(6).rounded(3).bg(statusColor(t, a.status)).flex_none())
                .child(div().truncate().text_size(11).text_color(t.dim).child(`${a.space_name} · ${STATUS_WORD[a.status] ?? a.status}`))
            : div().text_size(11).text_color(t.dim).child("Start one to deliver the review")))
        .when(current, (el) => el.child(glyph("check", 14, t.accent)));

    const targetPicker = () =>
      v_flex().gap(4)
        .child(h_flex().id("rv-target").px(8).py(4).items_center().gap(6).rounded(8).bg(t.surface).border_1().border_color(t.border)
          .cursor_pointer().hover((s) => s.bg(t.raised)).on_click((_e, cx2) => { this.picking = !this.picking; cx2.notify(); })
          .child(div().flex_1().min_w(0).child(agentRow(target)))
          .child(glyph("chevron-down", 14, t.dim)))
        .when(this.picking, (el) => el.child(v_flex().p(4).rounded(10).bg(t.popover).border_1().border_color(t.border)
          .children(agents().map((a) =>
            div().id(`rv-pick-${a.address}`).px(8).py(6).rounded(8).cursor_pointer().hover((s) => s.bg(t.hover))
              .on_click((_e, cx2) => { setShared(K.target, a.address); this.picking = false; cx2.notify(); })
              .child(agentRow(a, { current: a.address === target?.address }))))));

    const empty = () =>
      v_flex().flex_1().items_center().justify_center().gap(14).px(28)
        .child(div().w(46).h(46).flex().items_center().justify_center().rounded(14).bg(t.surface).border_1().border_color(t.border).child(glyph("file-text", 20, t.dim)))
        .child(v_flex().items_center().gap(4)
          .child(div().text_size(14).font_semibold().text_color(t.foreground).child("No comments yet"))
          .child(div().text_size(12).text_color(t.dim).child("Comment on terminal text, then hand it all to an agent.")))
        .child(v_flex().gap(8).pt(6)
          .children([["Open copy mode", ["prefix", "Y"]], ["Select text", ["v"]], ["Comment on it", ["c"]]].map(([label, keys], i) =>
            h_flex().items_center().gap(8)
              .child(div().w(18).h(18).flex().items_center().justify_center().rounded(9).bg(t.selected).text_size(10.5).text_color(t.muted).child(String(i + 1)))
              .child(div().text_size(12).text_color(t.muted).child(label))
              .child(div().flex_1())
              .children(keys.map((k) => keycap(t, k))))));

    const undoBar = () =>
      h_flex().mx(8).mb(6).pl(10).pr(4).h(28).items_center().gap(8).rounded(10).bg(t.raised).border_1().border_color(t.border)
        .child(glyph("circle-check", 14, t.done))
        .child(div().flex_1().truncate().text_size(12).text_color(t.muted).child(`${sent.verb ?? "Sent"} ${sent.items.length} ${sent.verb === "Pasted" ? "into" : "to"} ${sent.to}`))
        .child(div().id("rv-undo").px(8).h(24).flex().items_center().rounded(6).text_size(12).font_medium().text_color(t.accent).cursor_pointer()
          .hover((s) => s.bg(t.hover)).on_click((_e, cx2) => this.undo(cx2)).child("Undo"))
        .child(iconButton(t, "rv-undo-x", "x", () => setShared(K.sent, null), "Dismiss"));

    const link = (id, label, onClick) =>
      div().id(id).text_size(11.5).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click(onClick).child(label);

    // A delivery action: a link in the accent colour; dimmed and dead when there is nobody to deliver to.
    const action = (id, label, disabled, onClick) =>
      div().id(id).text_size(11.5).font_medium().text_color(t.accent).opacity(disabled ? 0.45 : 1)
        .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.8)).on_click(onClick)).child(label);

    return v_flex().id("review").size_full().bg(t.chrome ?? t.surface).text_color(t.foreground)
      .track_focus(this.handle)
      .on_key_down((e, cx2) => this.key(e, cx2))
      // a click gives the panel the keyboard, unless it was a click that moved to a terminal
      .on_click(() => { if (!this.leaving || Date.now() - this.leaving > 400) this.handle.focus(); })
      .child(h_flex().h(28).px(10).items_center().gap(8)
        .child(div().text_size(12.5).font_semibold().child("Review"))
        .child(div().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(spaces().find((sp) => sp.active)?.name ?? ""))
        .when(list.length > 0, (el) => el.child(div().px(8).h(18).flex().items_center().rounded(9).bg(t.selected).text_size(11).font_medium().text_color(t.muted).child(String(list.length))))
        .child(div().flex_1())
        .when(archive.length > 0 || archiveView, (el) => el.child(div().id("rv-hist").h(24).px(8).flex().items_center().gap(5).rounded(7).flex_none().cursor_pointer()
          .bg(archiveView ? t.selected : t.chrome ?? t.surface).hover((st) => st.bg(t.hover))
          .tooltip(archiveView ? "Back to the comments" : "Batches already sent, with Restore")
          .on_click((_e, cx2) => { this.view = archiveView ? "list" : "archive"; cx2.notify(); })
          .child(glyph("clock", 12, t.dim)).child(div().text_size(11.5).text_color(t.muted).child(archiveView ? "Back" : "History"))))
        .child(iconButton(t, "rv-close", "x", () => run("layout.hide", { id: BLOCK }), "Hide the panel")))
      .when(!archiveView && list.length > 0, (el) => el.child(v_flex().px(8).pb(6).child(targetPicker())))
      .child(archiveView
        ? (archive.length
          ? v_flex().id("rv-archive").flex_1().min_h(0).overflow_y_scrollbar().px(8).pb(8).gap(6).children(archive.map(batchRow))
          : v_flex().flex_1().items_center().justify_center().child(div().text_size(12).text_color(t.dim).child("Nothing has been sent yet.")))
        : list.length
        ? v_flex().id("rv-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).px(8).pb(8).gap(6).children(list.map(card))
        : empty())
      .when(Boolean(sent) && !archiveView, (el) => el.child(undoBar()))
      // One slim row of text actions (no buttons: they took too much room in the half-height panel); keys are in Help (?).
      .when(!archiveView && list.length > 0, (el) => el.child(h_flex().px(12).py(6).gap(12).flex_wrap().justify_center().border_t(1).border_color(t.border)
        .child(action("rv-paste", this.sending === "paste" ? "Pasting…" : "Paste to chat", !target || busy, (_e, cx2) => this.deliver("paste", cx2)))
        .child(action("rv-send", this.sending === "send" ? "Sending…" : "Send", !target || busy, (_e, cx2) => this.deliver("send", cx2)))
        .child(link("rv-copy", "Copy as Markdown", (_e, cx2) => this.copy(cx2)))
        .child(link("rv-clear", this.confirmClear ? "Really clear?" : "Clear all", (_e, cx2) => {
          if (this.confirmClear) { putItems([]); this.confirmClear = false; } else { this.confirmClear = true; cx2.timer.after(2500, (c3) => { this.confirmClear = false; c3.notify(); }); }
          cx2.notify();
        }))
        .child(link("rv-help", "Help ?", () => this.openHelp()))));
  }

  // ---- Dialog: the comment on a capture, or an existing comment being edited ---------------------------------

  initCompose(cx) {
    const { capture, edit } = this.compose;
    this.item = edit ? getItems().find((i) => i.id === edit) : null;
    this.capture = capture ?? this.item;
    if (!this.capture) {
      closeOverlay(props().overlay);
      return;
    }
    this.handle = cx.focus_handle();
    this.kind = this.item?.kind ?? null;
    // The comment is drawn by us (lib/textbox.js) and edited by lib/input.js, not by the native Textarea: that one
    // takes the keys before we see them, so it can't have a vim normal mode (ctrl-q).
    this.ed = new TextEditor({ multiline: true });
    this.ed.set(this.item?.comment ?? "");
    this.cols = 60; // columns that fit the box, measured by renderCompose()
    this.handle.focus();
    cx.timer.after(150, () => { if (!this.closed) this.handle.focus(); });
    // Release the keyboard text state with the dialog.
    this.closed = false;
  }

  async close() {
    // Esc is also handled by the app itself (it closes a modal popup before our key handler runs), so the hand-back
    // lives here, where every way of closing ends. The panel takes the keyboard when it sees this request (the one
    // `prefix p` makes), 150 ms later, after the app has returned it to the terminal.
    if (this.snippetState && props()?.fromPanel) setShared("review.focus", { at: Date.now(), terminal: null });
    this.snippetState?.release();
    this.snippetState = null;
    for (const state of this.editors?.values() ?? []) state.release();
    this.editors?.clear();
    this.closed = true;
  }

  save() {
    const comment = this.ed.text.trim();
    if (!comment) return;
    const c = this.capture;
    if (this.item) {
      putItems(getItems().map((i) => (i.id === this.item.id ? { ...i, comment, kind: this.kind } : i)));
    } else {
      setShared(K.sent, null); // a new comment ends the Undo of the last batch
      putItems([...getItems(), {
        id: newId(), at: c.at ?? Date.now(), space: spaceOf(c.terminal), text: c.text, comment, kind: this.kind,
        terminal: c.terminal, machine: c.machine ?? null, cwd: c.cwd ?? null,
        title: c.title ?? null, program: c.program ?? null, branch: c.branch ?? null,
      }]);
    }
    closeOverlay(props().overlay);
  }

  renderCompose() {
    const t = theme();
    if (!this.capture) return div();
    const c = this.capture;
    const has = this.ed.text.trim().length > 0;
    const lines = dedent(c.text).split("\n");
    const chip = (name, text) =>
      h_flex().items_center().gap(5).px(8).h(22).rounded(11).bg(t.raised).border_1().border_color(t.border).flex_none()
        .child(glyph(name, 12, t.dim)).child(div().text_size(11).text_color(t.muted).child(text));
    const button = (id, label, primary, onClick) =>
      h_flex().id(id).h(34).px(16).items_center().rounded(9).text_size(12.5).font_medium().cursor_pointer()
        .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
        .text_color(primary ? t.solid_foreground : t.foreground).opacity(primary && !has ? 0.45 : 1)
        .hover((s) => s.opacity(0.9)).on_click(onClick).child(label);
    const kindChip = (k) => {
      const on = this.kind === k.id;
      return div().id(`rc-kind-${k.id}`).h(24).px(10).flex().items_center().rounded(12).border_1().cursor_pointer().text_size(11.5).font_medium()
        .border_color(on ? t[k.color] : t.border).bg(on ? t.selected : t.raised).text_color(on ? t[k.color] : t.muted)
        .hover((st) => st.bg(t.hover)).on_click((_e, cx2) => { this.kind = on ? null : k.id; cx2.notify(); }).child(k.label);
    };
    const hint = (keys, text) => h_flex().items_center().gap(5).children(keys.map((k) => keycap(t, k))).child(div().text_size(11).text_color(t.dim).child(text));
    return v_flex().id("review-compose").track_focus(this.handle)
      .on_key_down((e, cx) => {
        const k = (e.keystroke ?? e.key ?? "").toLowerCase();
        if (e.key === "escape") { // insert mode -> vim normal mode; from normal mode it closes the box
          const ed = this.ed;
          if (ed.mode !== "normal") ed.handle({ key: ed.normalKey, modifiers: {} }, ed.normalKey), cx.notify();
          else if (ed.pending) ed.pending = "", cx.notify();
          else closeOverlay(props().overlay);
          cx.stop_propagation();
        } else if (e.key === "enter" && !e.modifiers.shift) { this.save(); cx.stop_propagation(); } // ctrl-enter too
        else {
          const r = this.ed.handle(e, k, { paste: () => cx.read_from_clipboard() ?? "" });
          if (r !== NONE) { cx.stop_propagation(); cx.notify(); }
        }
      })
      .w_full().min_h(0).p(20).gap(14).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center().gap(8)
        .child(div().text_size(15).font_semibold().child(this.item ? "Edit comment" : "Add comment"))
        .child(div().flex_1())
        .when(Boolean(c.cwd), (el) => el.child(chip("folder", baseName(c.cwd))))
        .when(Boolean(c.branch), (el) => el.child(chip("git-branch", c.branch))))
      .child(v_flex().gap(6)
        .child(h_flex().px(2).items_center()
          .child(div().flex_1().text_size(10.5).font_medium().text_color(t.dim).child("SELECTED TEXT"))
          .child(div().text_size(10.5).text_color(t.dim).child(`${lines.length} line${lines.length > 1 ? "s" : ""}`)))
        .child(div().id("rc-quote").max_h(170).overflow_y_scrollbar().rounded(8).child(quoteBlock(t, lines))))
      .child(v_flex().gap(6)
        .child(div().px(2).text_size(10.5).font_medium().text_color(t.dim).child("TAG (OPTIONAL)"))
        .child(h_flex().gap(6).flex_wrap().children(KINDS.map(kindChip))))
      .child(v_flex().gap(6)
        .child(div().px(2).text_size(10.5).font_medium().text_color(t.dim).child("YOUR COMMENT"))
        .child(div().id("rc-comment").w_full().px(12).py(10).rounded(10).border_1().border_color(t.accent).bg(t.background)
          .on_size_change((size, cx) => {
            const cols = colsFor(size.width / settings().zoom - 26, 13);
            if (cols !== this.cols) (this.cols = cols), cx.notify();
          })
          .child(fieldBox(t, this.ed, { cols: this.cols, size: 13, placeholder: "What should change?" }))))
      .child(h_flex().items_center().gap(8)
        .child(h_flex().flex_1().items_center().gap(14)
          .child(hint(["↵"], "save")).child(hint(["⇧", "↵"], "new line")).child(hint(["esc"], "normal mode, again: cancel")).child(hint(["^q"], "vim mode")))
        .child(button("rc-cancel", "Cancel", false, () => closeOverlay(props().overlay)))
        .child(button("rc-save", this.item ? "Save" : "Add comment", true, () => this.save())));
  }
}
