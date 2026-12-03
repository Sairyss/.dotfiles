// A diff view: one file's unified diff as rows (line numbers, red/green tints, word emphasis, optional syntax colours
// from delta), a cursor and a visual selection inside it, and comment cards under the lines they are about. Source in
// lib/; a mod imports its copy `./shared-diffview.js` (see lib/README.md). Defines functions only: no module state,
// no host calls at load time. It stores and sends nothing: the host keeps the model, the cursor state and the colour
// cache, and does the clipboard, the comment box and where comments go.
//
// Borrowed: the row numbering and tab stops from the app's Changes panel (mods/changes, `diffRows`, `untab`;
// Apache-2.0); the look (row tints ansi2/ansi1 + "26", word emphasis + "5c", the contrast lift of text on tinted rows,
// the cursor wash and 2px bar, cards under the last row of their range) and the range of a selection (`noteRange`)
// from herdr-gitview's diff renderer (herdr-app/mods/gitview-diff/diffview.js; MIT, Adam Chmara).
//
// Contract
//   parseDiff(text) -> model
//     `text`: the hunks of ONE file ("@@ -a,b +c,d @@" lines, then " ", "-", "+" lines; no "---/+++" headers; may be
//     cut short). model = { text, lines, rows, stops, digits, width }: `rows[i]` is diff line i (1:1), as
//     { kind: "hunk"|"ctx"|"add"|"del"|"meta", old?, new?, raw, text, emph?, heading? }: `old`/`new` line numbers
//     (ctx has both, del old, add new), `raw` the line without its marker, `text` the same with tabs expanded, `emph`
//     the changed word ranges [from, to) in `raw` of a paired del/add run. `stops`: the rows the cursor can be on.
//     `width`: the widest row in columns. Keep the model while the diff text is the same (it holds a colour memo).
//   syntaxColors(model, { path, theme, cache, syntaxTheme?, base?, done? }) -> colors | null | undefined
//     Syntax colours through delta, run on this computer. `cache`: a Map of the host's (results per diff text, file
//     path and delta theme; the 256 drawn last kept). Returns the colours when known (an array per row of runs
//     [from, to, "#rrggbb"] over `raw`, or null when delta is missing or failed: draw without), else undefined, starts
//     delta and calls `done()` once when they arrive: redraw then, and the next call returns them. A result for a diff
//     that changed meanwhile only lands under its own key. The diff goes through a temp file in <appHome>/data,
//     removed after. delta: $DIFFVIEW_DELTA, else PATH, else the usual install places. `syntaxTheme`: a delta theme
//     name, else OneHalfDark / OneHalfLight by the luminance of `base` (default theme.background).
//   newDiffCursor(model) -> state { cur, anchor, visual, count, pending }    (cur, anchor: row indices)
//   clampCursor(model, state)                  puts the cursor on a stop again (after the model changed)
//   moveCursor(model, state, row, extend?)     the cursor to a row (a click); `extend` starts / keeps a selection
//   selectedRows(state) -> [a, b]              the selection, else the cursor's row twice
//   diffKey(model, state, key, { page? }) -> { handled, moved?, exit?, copy?, comment? }
//     Keys as copy mode names them ("j", "G", "ctrl-d", "escape", "down"). j k (down up) with counts, gg G,
//     ctrl-d ctrl-u (half of `page` rows, default 20), v V (line selection), o (other end), y (copy: `copy` holds the
//     lines' text without markers; ends the selection), c (`comment`: selectionRange of the selection or line, plus
//     `after`, the row a comment box goes under; the selection stays until the host calls endVisual), Esc (ends the
//     selection; unhandled without one), h / left (`exit`: the host takes the keyboard back). Hunk headers are skipped.
//   endVisual(state)
//   selectionRange(model, a, b) -> { side, start, end, snippet, after, rows, oldStart, newStart } | null
//     Rows a..b as a range on the new side when it has lines there, else the old side (never mixed); `snippet`: the
//     lines with their markers (at most 40); `after`: its last row; `rows`: [a, b]; oldStart / newStart: the first line
//     number of each side in it (null when none).
//   diffElements(model, opts) -> { elements, rowAt, cardAt } One element per row, cards and inserted elements between
//     them, for the host's own scroll list (elements are consumed once: build them each render). rowAt[i]: the index of
//     row i in `elements` (for scroll_to_item); cardAt: comment id -> index. opts: { theme, id ("diff": prefix of
//     element ids, unique per diff on screen), state, focused (draws the cursor and selection), colors (from
//     syntaxColors), comments: [{ id, side: "new"|"old", start, end, text, kind?, color?, rows? }] (a card under the
//     last row of the range, or the nearest row before it; `rows` [a, b] pins it to those rows instead, for a diff
//     where line numbers repeat; the range's rows get a faint wash), insert: [{ after: row (-1: top), element }],
//     onRowClick(row, event, cx), cardExtra(comment) -> element | null (right of the card's title, e.g. a delete
//     button), fontFamily, fontSize (default: the terminal font of settings), rowHeight, base (the colour under the
//     rows, default theme.background), scrollX (columns hidden on the left), wrap (default false: long lines are cut;
//     true: they break every `cols` characters, so a row is ceil(length / cols) lines of rowHeight and its height is
//     known without drawing it; scrollX is ignored), cols (characters per line when wrapping, default 100: the host
//     works it out from the width it has), window ([a, b): only these rows are built, the others are one spacer of
//     their exact height each side, so a long diff costs what is near the cursor, not its length; the cards and
//     inserted elements of the hidden rows are still built; default all rows) }. Every row, hidden or not, has
//     rowAt[i]: a hidden one's is its spacer's index. `lines`: the lines all rows take (rows' count when not wrapping).
//   rowHeightFor(fontSize) -> px

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, writeTextFile, appHome, settings } from "herdr";

const TAB = 4; // tab stops, as the Changes panel
const SNIPPET_LINES = 40;
const CACHE_MAX = 256; // diffs whose colours are kept (least recently drawn dropped): more than a screen ever shows
const MIN_CONTRAST = 3.5;
const EMPH_MAX_DISTANCE = 0.6; // delta's max-line-distance: lines that changed more than this get no word emphasis
const LCS_MAX = 40000; // token pairs; longer line pairs fall back to trimming the common start and end
const LINE_KINDS = new Set(["ctx", "add", "del"]);

// ---- model ----------------------------------------------------------------------------------------------------

// Text draws a tab as nothing: pad it to the next stop. `col`: the column the text starts at.
function untab(text, col = 0) {
  if (!text.includes("\t")) return text;
  let out = "";
  for (const ch of text) {
    if (ch === "\t") { const n = TAB - ((col + out.length) % TAB); out += " ".repeat(n); }
    else out += ch;
  }
  return out;
}

export function parseDiff(text) {
  const lines = String(text ?? "").replace(/\r?\n$/, "").split(/\r?\n/);
  if (lines.length === 1 && lines[0] === "") lines.length = 0;
  // Lines before any hunk header (a producer that sends none) count from 1.
  let old = 1, next = 1, max = 0;
  const rows = lines.map((line) => {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(line);
    if (h) { old = +h[1]; next = +h[2]; return { kind: "hunk", raw: line, text: untab(line), heading: h[3] }; }
    const c = line[0], raw = line.slice(1);
    let row;
    if (c === "-") row = { kind: "del", old: old++ };
    else if (c === "+") row = { kind: "add", new: next++ };
    else if (c === " " || line === "") row = { kind: "ctx", old: old++, new: next++ };
    else return { kind: "meta", raw: line, text: untab(line) }; // "\ No newline at end of file"
    max = Math.max(max, row.old ?? 0, row.new ?? 0);
    return { ...row, raw, text: untab(raw) };
  });
  emphasize(rows);
  const stops = [];
  rows.forEach((r, i) => { if (LINE_KINDS.has(r.kind)) stops.push(i); });
  return { text: String(text ?? ""), lines, rows, stops, digits: Math.max(2, String(max).length),
    width: rows.reduce((w, r) => Math.max(w, r.text.length), 0), legible: new Map() };
}

// ---- word emphasis --------------------------------------------------------------------------------------------

const TOKEN = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu;
const tokens = (s) => [...s.matchAll(TOKEN)].map((m) => ({ s: m[0], at: m.index }));

// Which tokens of a and b are not common to both: an LCS on tokens when small enough, else the common start and end.
function changedTokens(a, b) {
  const n = a.length, m = b.length, da = new Array(n).fill(true), db = new Array(m).fill(true);
  if (n * m <= LCS_MAX) {
    const w = m + 1, L = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
      L[i * w + j] = a[i].s === b[j].s ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
    for (let i = 0, j = 0; i < n && j < m;) {
      if (a[i].s === b[j].s) { da[i++] = false; db[j++] = false; }
      else if (L[(i + 1) * w + j] >= L[i * w + j + 1]) i++;
      else j++;
    }
  } else {
    let s = 0;
    while (s < n && s < m && a[s].s === b[s].s) { da[s] = db[s] = false; s++; }
    for (let i = n - 1, j = m - 1; i >= s && j >= s && a[i].s === b[j].s; i--, j--) da[i] = db[j] = false;
  }
  return [da, db];
}

// Ranges [from, to) of the changed tokens; blanks between two changed tokens join them, so a phrase is one box.
function ranges(toks, changed) {
  const out = [];
  toks.forEach((t, i) => {
    const on = changed[i] && !(/^\s+$/.test(t.s) && !(changed[i - 1] && changed[i + 1]));
    if (!on) return;
    const last = out[out.length - 1];
    if (last && last[1] === t.at) last[1] = t.at + t.s.length;
    else out.push([t.at, t.at + t.s.length]);
  });
  return out;
}

const size = (rs) => rs.reduce((n, [a, b]) => n + b - a, 0);

// Pairs each run of removed lines with the added lines after it (first with first) and marks the words that differ.
function emphasize(rows) {
  for (let i = 0; i < rows.length;) {
    if (rows[i].kind !== "del") { i++; continue; }
    let d = i; while (d < rows.length && rows[d].kind === "del") d++;
    let a = d; while (a < rows.length && rows[a].kind === "add") a++;
    for (let k = 0; k < Math.min(d - i, a - d); k++) {
      const del = rows[i + k], add = rows[d + k], ta = tokens(del.raw), tb = tokens(add.raw);
      const [ca, cb] = changedTokens(ta, tb), ra = ranges(ta, ca), rb = ranges(tb, cb);
      const total = del.raw.length + add.raw.length;
      if (total === 0 || (size(ra) + size(rb)) / total > EMPH_MAX_DISTANCE) continue;
      del.emph = ra; add.emph = rb;
    }
    i = a;
  }
}

// ---- syntax colours (delta) -----------------------------------------------------------------------------------

// delta's 24-bit SGR output as plain lines with their foreground runs [from, to, "#rrggbb"]. Other attributes and
// backgrounds are dropped: the tints and emphasis are ours, from the theme, the same with or without delta.
export function parseSgr(out) {
  let fg = null;
  return String(out).replace(/\n$/, "").split("\n").map((line) => {
    let text = "", runs = [];
    const add = (s) => {
      if (!s) return;
      const last = runs[runs.length - 1];
      if (fg && last && last[2] === fg && last[1] === text.length) last[1] += s.length;
      else if (fg) runs.push([text.length, text.length + s.length, fg]);
      text += s;
    };
    const re = /\x1b\[([0-9;:]*)([A-Za-z])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b./g;
    let at = 0, m;
    while ((m = re.exec(line))) {
      add(line.slice(at, m.index));
      at = re.lastIndex;
      if (m[2] !== "m") continue;
      const p = (m[1] || "0").split(/[;:]/).map(Number);
      for (let i = 0; i < p.length; i++) {
        if (p[i] === 0 || p[i] === 39) fg = null;
        else if (p[i] === 38 && p[i + 1] === 2) { fg = "#" + p.slice(i + 2, i + 5).map((x) => (x | 0).toString(16).padStart(2, "0")).join(""); i += 4; }
        else if (p[i] === 38 && p[i + 1] === 5) { fg = null; i += 2; }
        else if (p[i] === 48 && p[i + 1] === 2) i += 4;
        else if (p[i] === 48 && p[i + 1] === 5) i += 2;
      }
    }
    add(line.slice(at).replace(/\r$/, ""));
    return { text, runs };
  });
}

// delta's lines to the model's rows. delta prints one line per diff line (a hunk header as an empty one, being
// omitted), but match on the text anyway and look a few lines ahead, so a line it drops or adds costs that row's
// colours only, never shifts the rest.
export function alignColors(model, lines) {
  let j = 0;
  return model.rows.map((row) => {
    if (row.kind === "hunk") { if (lines[j]?.text === "" || lines[j]?.text === row.raw) j++; return null; }
    for (let k = j; k < Math.min(lines.length, j + 4); k++) {
      if (lines[k].text !== row.raw) continue;
      j = k + 1;
      return row.kind === "meta" || !lines[k].runs.length ? null : lines[k].runs;
    }
    return null;
  });
}

// Every style is "syntax" (foreground only), decorations and line numbers off, tabs kept (we expand them), lines
// not cut. delta colours the first 400 characters of a line (its default); the rest draws in the text colour.
const DELTA_ARGS = ["--no-gitconfig", "--paging=never", "--true-color=always", "--line-numbers=false",
  "--file-style=omit", "--file-decoration-style=none", "--hunk-header-style=omit", "--hunk-header-decoration-style=none",
  "--zero-style=syntax", "--minus-style=syntax", "--minus-emph-style=syntax", "--minus-non-emph-style=syntax",
  "--plus-style=syntax", "--plus-emph-style=syntax", "--plus-non-emph-style=syntax", "--whitespace-error-style=syntax",
  "--max-line-length=0", "--tabs=0", "--width=100000"];
// $1: the diff file (removed on exit), the rest: delta's arguments. 127 when there is no delta.
const DELTA_SH = `f=$1; shift; trap 'rm -f "$f"' EXIT
for d in "\${DIFFVIEW_DELTA:-}" "$(command -v delta 2>/dev/null)" /usr/bin/delta /usr/local/bin/delta /opt/homebrew/bin/delta "$HOME/.cargo/bin/delta"; do
  if [ -n "$d" ] && [ -x "$d" ]; then DELTA_FEATURES= "$d" "$@" < "$f"; exit $?; fi
done
exit 127`;

async function runDelta(model, path, syntaxTheme) {
  const name = String(path || "file").replace(/[\r\n]/g, " ");
  const file = `${appHome()}/data/diffview-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.diff`;
  const body = `--- a/${name}\n+++ b/${name}\n${model.lines.join("\n")}\n`;
  try {
    await writeTextFile(file, body, null);
    const r = await exec("sh", ["-c", DELTA_SH, "sh", file, ...DELTA_ARGS, `--syntax-theme=${syntaxTheme}`], { timeout: 15000 });
    if (r.code !== 0) await exec("rm", ["-f", file]).catch(() => {}); // a timeout kills sh before its trap runs
    return r.code === 0 ? alignColors(model, parseSgr(r.stdout)) : null;
  } catch {
    await exec("rm", ["-f", file]).catch(() => {});
    return null;
  }
}

const lum = (hex) => { const c = rgba(hex); return c ? luminance(c) : 0; };
export const deltaTheme = (base) => (lum(base) < 0.2 ? "OneHalfDark" : "OneHalfLight");

export function syntaxColors(model, { path, theme: t, cache, syntaxTheme, base, done }) {
  const dt = syntaxTheme || deltaTheme(base ?? t.background);
  const key = `${dt}\0${path}\0${model.text}`;
  let entry = cache.get(key);
  // least recently used goes first: a read moves the entry to the end, so the diffs on screen stay
  if (entry) { cache.delete(key); cache.set(key, entry); }
  if (entry && entry.colors !== undefined) return entry.colors;
  if (!entry) {
    entry = { colors: undefined, waiting: [] };
    cache.set(key, entry);
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    runDelta(model, path, dt).then((colors) => {
      entry.colors = colors;
      for (const f of entry.waiting.splice(0)) try { f(); } catch { /* the host's redraw */ }
    });
  }
  if (done) entry.waiting.push(done);
  return undefined;
}

// ---- cursor and selection -------------------------------------------------------------------------------------

export function newDiffCursor(model) {
  const at = model.stops[0] ?? 0;
  return { cur: at, anchor: at, visual: false, count: "", pending: "" };
}

// The stop nearest to row i (the next one, else the one before).
function snap(model, i) {
  const s = model.stops;
  if (!s.length) return 0;
  const k = s.findIndex((x) => x >= i);
  return k < 0 ? s[s.length - 1] : s[k];
}

export function clampCursor(model, state) {
  state.cur = snap(model, state.cur);
  state.anchor = snap(model, state.anchor);
}

export function moveCursor(model, state, row, extend = false) {
  if (extend && !state.visual) { state.visual = true; state.anchor = state.cur; }
  else if (!extend) state.visual = false;
  state.cur = snap(model, row);
  if (!state.visual) state.anchor = state.cur;
}

export const selectedRows = (s) => (s.visual ? [Math.min(s.anchor, s.cur), Math.max(s.anchor, s.cur)] : [s.cur, s.cur]);
export function endVisual(state) { state.visual = false; state.anchor = state.cur; }

// The lines' text without markers, hunk headers left out.
const copyText = (model, a, b) => model.rows.slice(a, b + 1).filter((r) => LINE_KINDS.has(r.kind)).map((r) => r.raw).join("\n");

export function diffKey(model, state, key, { page = 20 } = {}) {
  const s = model.stops;
  if (/^[0-9]$/.test(key) && (key !== "0" || state.count)) { state.count += key; return { handled: true }; }
  const n = Math.max(1, parseInt(state.count || "1", 10)), g = state.pending === "g";
  state.count = ""; state.pending = "";
  const pos = Math.max(0, s.indexOf(snap(model, state.cur)));
  const go = (k) => {
    if (!s.length) return { handled: true };
    state.cur = s[Math.max(0, Math.min(s.length - 1, k))];
    if (!state.visual) state.anchor = state.cur;
    return { handled: true, moved: true };
  };
  if (g && key === "g") return go(0);
  switch (key) {
    case "j": case "down": return go(pos + n);
    case "k": case "up": return go(pos - n);
    case "g": state.pending = "g"; return { handled: true };
    case "G": return go(s.length - 1);
    case "ctrl-d": return go(pos + n * Math.max(1, Math.floor(page / 2)));
    case "ctrl-u": return go(pos - n * Math.max(1, Math.floor(page / 2)));
    case "v": case "V":
      if (state.visual) endVisual(state);
      else { state.visual = true; state.anchor = state.cur; }
      return { handled: true };
    case "o":
      if (state.visual) { [state.cur, state.anchor] = [state.anchor, state.cur]; return { handled: true, moved: true }; }
      return { handled: false };
    case "y": {
      const [a, b] = selectedRows(state);
      endVisual(state);
      return { handled: true, copy: copyText(model, a, b) };
    }
    case "c": {
      const [a, b] = selectedRows(state), range = selectionRange(model, a, b);
      return range ? { handled: true, comment: range } : { handled: true };
    }
    case "escape":
      if (state.visual) { endVisual(state); return { handled: true }; }
      return { handled: false };
    case "h": case "left": return { handled: true, exit: true };
    default: return { handled: false };
  }
}

// gitview's noteRange: anchor on the new side when the rows have lines there, else the old side.
export function selectionRange(model, a, b) {
  const nums = { new: [], old: [] }, snippet = [];
  let after = -1;
  for (let i = Math.max(0, a); i <= Math.min(model.rows.length - 1, b); i++) {
    const r = model.rows[i];
    if (!LINE_KINDS.has(r.kind)) continue;
    after = i;
    if (r.new) nums.new.push(r.new);
    if (r.old) nums.old.push(r.old);
    if (snippet.length < SNIPPET_LINES) snippet.push((r.kind === "add" ? "+" : r.kind === "del" ? "-" : " ") + r.raw);
  }
  const side = nums.new.length ? "new" : "old", real = nums[side];
  if (!real.length) return null;
  return { side, start: Math.min(...real), end: Math.max(...real), snippet: snippet.join("\n"), after, rows: [a, b],
    oldStart: nums.old.length ? Math.min(...nums.old) : null, newStart: nums.new.length ? Math.min(...nums.new) : null };
}

// ---- legible text on tinted rows (gitview's `readable`) ------------------------------------------------------

function rgba(hex) {
  const h = String(hex ?? "").replace("#", "");
  if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(h)) return null;
  const n = (i) => parseInt(h.slice(i, i + 2), 16);
  return [n(0), n(2), n(4), h.length === 8 ? n(6) / 255 : 1];
}
const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
function luminance(c) {
  const f = (x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
const hex = (c) => `#${c.slice(0, 3).map((x) => Math.round(x).toString(16).padStart(2, "0")).join("")}`;

// `fg` as drawn on the layers in `behind` (bottom first, over `base`): lifted toward `ink` just enough to read.
export function readable(fg, behind, base, ink, memo) {
  const key = `${fg}|${behind.join(",")}|${base}|${ink}`;
  if (memo?.has(key)) return memo.get(key);
  let out = fg;
  const f = rgba(fg), b0 = rgba(base), k = rgba(ink);
  if (f && b0 && k) {
    const bg = behind.map(rgba).filter(Boolean).reduce((under, top) => over(top, under), b0);
    let c = f;
    for (let step = 1; step <= 20 && contrast(c, bg) < MIN_CONTRAST; step++) c = [0, 1, 2].map((i) => f[i] + (k[i] - f[i]) * step / 20).concat(1);
    out = c === f ? fg : hex(c);
  }
  memo?.set(key, out);
  return out;
}

// ---- rendering ------------------------------------------------------------------------------------------------

export const rowHeightFor = (fontSize) => Math.ceil(fontSize * 1.6);
const tint = (c, a) => (/^#[0-9a-f]{6}/i.test(c ?? "") ? c.slice(0, 7) + a : null);
const NBSP = (s) => s.replace(/ /g, " ");

// A row's text as pieces of one colour and emphasis, tabs expanded, `skip` columns cut on the left, at most `max`.
export function pieces(row, runs, skip = 0, max = 1000) {
  const raw = row.raw, emph = row.emph ?? [], cuts = new Set([0, raw.length]);
  for (const [a, b] of emph) { cuts.add(a); cuts.add(b); }
  for (const [a, b] of runs ?? []) { cuts.add(Math.min(a, raw.length)); cuts.add(Math.min(b, raw.length)); }
  const pts = [...cuts].sort((x, y) => x - y), out = [];
  let ri = 0, ei = 0, col = 0;
  for (let i = 0; i + 1 < pts.length && col < skip + max; i++) {
    const a = pts[i], b = pts[i + 1];
    while (runs && ri < runs.length && runs[ri][1] <= a) ri++;
    while (ei < emph.length && emph[ei][1] <= a) ei++;
    const fg = runs && ri < runs.length && runs[ri][0] <= a ? runs[ri][2] : null;
    const on = ei < emph.length && emph[ei][0] <= a;
    let text = untab(raw.slice(a, b), col);
    const from = col;
    col += text.length;
    if (col <= skip) continue;
    text = text.slice(Math.max(0, skip - from), skip + max - from);
    const last = out[out.length - 1];
    if (last && last.fg === fg && last.emph === on) last.text += text;
    else out.push({ text, fg, emph: on });
  }
  return out;
}

const WRAP_MAX = 4000; // characters of a line kept when wrapping (1000 when cut: pieces' default)

// A row's pieces cut into lines of at most `cols` characters: a hard wrap, so the number of lines, and the row's
// height, is ceil(length / cols) whatever the text. At least one line.
function splitLines(ps, cols) {
  const out = [[]];
  let used = 0;
  for (const p of ps) {
    for (let rest = p.text; rest.length;) {
      if (used >= cols) { out.push([]); used = 0; }
      const part = rest.slice(0, cols - used);
      out[out.length - 1].push(part.length === p.text.length ? p : { ...p, text: part });
      used += part.length; rest = rest.slice(part.length);
    }
  }
  return out;
}

const MARK = { add: "+", del: "-", ctx: " " };

export function diffElements(model, opts) {
  const t = opts.theme, id = opts.id ?? "diff", state = opts.state, focused = Boolean(opts.focused && state);
  const s = settings() ?? {};
  const fontSize = opts.fontSize ?? s.font_size ?? 12, font = opts.fontFamily ?? s.font_family ?? "monospace";
  const H = opts.rowHeight ?? rowHeightFor(fontSize), base = opts.base ?? t.background, ink = t.foreground;
  const memo = model.legible, colors = opts.colors ?? null, wrap = Boolean(opts.wrap), skip = wrap ? 0 : Math.max(0, opts.scrollX ?? 0);
  const cols = Math.max(10, Math.floor(opts.cols ?? 100)), win = opts.window ?? null;
  // lines a row takes: one, unless it wraps (its length is kept on the row: untab is not free)
  const lineCount = (row) => {
    if (!wrap || row.kind === "hunk") return 1;
    row.len ??= Math.min(untab(row.raw).length, WRAP_MAX);
    return Math.max(1, Math.ceil(row.len / cols));
  };
  let hidden = 0; // height of the rows left out since the last element, drawn as one spacer (flush)
  const green = t.ansi2 ?? t.accent, red = t.ansi1 ?? t.accent;
  const rowTint = { add: tint(green, "26"), del: tint(red, "26") }, emphTint = { add: tint(green, "5c"), del: tint(red, "5c") };
  const wash = focused ? tint(ink, "1a") : null, selTint = t.selection ?? t.selected;
  const [sa, sb] = focused && state.visual ? selectedRows(state) : [-1, -2];
  const comments = opts.comments ?? [];
  const num = (r, side) => (side === "old" ? r.old : r.new);
  // `rows` [a, b] (row indices) pins a comment to those rows when line numbers repeat (several edits of one file in
  // one diff); else its lines on its side
  const covers = (c, r, i) => {
    if (c.rows) return i >= c.rows[0] && i <= c.rows[1];
    const x = num(r, c.side); return x !== undefined && x >= c.start && x <= c.end;
  };

  // where each card goes: the last row of its range on its side, else the nearest row before it, else the top
  const cardsAfter = new Map();
  for (const c of comments) {
    if (c.rows && c.rows[1] < model.rows.length) {
      let k = c.rows[1];
      while (k > 0 && !LINE_KINDS.has(model.rows[k].kind)) k--;
      if (!cardsAfter.has(k)) cardsAfter.set(k, []);
      cardsAfter.get(k).push(c);
      continue;
    }
    let at = -1, best = -1;
    model.rows.forEach((r, i) => {
      const x = num(r, c.side);
      if (x === undefined || x > c.end) return;
      if (x === c.end) at = i;
      else if (at < 0) best = i;
    });
    const k = at >= 0 ? at : best;
    if (!cardsAfter.has(k)) cardsAfter.set(k, []);
    cardsAfter.get(k).push(c);
  }
  const inserts = new Map();
  for (const x of opts.insert ?? []) { if (!inserts.has(x.after)) inserts.set(x.after, []); inserts.get(x.after).push(x.element); }

  const gutterPad = (model.digits + 3) * fontSize * 0.6 + 8;
  const elements = [], rowAt = [], cardAt = {};
  const flush = () => {
    if (hidden > 0) elements.push(div().id(`${id}-sp${elements.length}`).w_full().flex_none().h(hidden));
    hidden = 0;
  };
  const after = (i) => {
    for (const c of cardsAfter.get(i) ?? []) { flush(); cardAt[c.id] = elements.length; elements.push(card(c)); }
    for (const el of inserts.get(i) ?? []) { flush(); elements.push(el); }
  };

  function card(c) {
    const color = c.color ?? t.accent, lines = c.start === c.end ? `line ${c.end}` : `lines ${c.start}–${c.end}`;
    const label = [c.kind, c.side === "old" ? `old ${lines}` : lines].filter(Boolean).join(" · ");
    const extra = opts.cardExtra?.(c) ?? null;
    return v_flex().id(`${id}-card-${c.id}`).w_full().flex_none().py(3).pl(gutterPad).pr(10)
      .child(v_flex().rounded(6).border_1().border_color(color).bg(t.raised ?? base).px(10).py(4).gap(2)
        .child(h_flex().gap(6).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(color).child(label))
          .when(Boolean(extra), (e) => e.child(extra)))
        .children(String(c.text ?? "").split("\n").map((l) => div().text_size(12).text_color(t.foreground).child(l || " "))));
  }

  after(-1);
  let rowLines = 0; // lines of all rows, hidden ones too (the host turns pixels of scrolling into rows with it)
  model.rows.forEach((row, i) => {
    rowLines += lineCount(row);
    if (win && (i < win[0] || i >= win[1])) { rowAt[i] = elements.length; hidden += H * lineCount(row); after(i); return; }
    flush();
    rowAt[i] = elements.length;
    const line = LINE_KINDS.has(row.kind), sel = i >= sa && i <= sb, cur = focused && i === state.cur;
    const marks = line ? comments.filter((c) => covers(c, row, i)) : [];
    const under = [sel ? selTint : rowTint[row.kind], ...marks.map((c) => tint(c.color ?? t.accent, "14")), cur ? wash : null].filter(Boolean);
    // the row is a column of lines (one, unless it wraps), each of them rowHeight high
    let el = v_flex().id(`${id}-r${i}`).relative().w_full().flex_none().overflow_hidden()
      .font_family(font).text_size(fontSize).whitespace_nowrap()
      .when(Boolean(sel ? selTint : rowTint[row.kind]), (e) => e.bg(sel ? selTint : rowTint[row.kind]));
    // comment washes and the cursor are laid over the row before the text, so the text stays on top and nothing moves
    for (const c of marks) el = el.child(div().absolute().inset_0().bg(tint(c.color ?? t.accent, "14")));
    if (cur) el = el.child(div().absolute().inset_0().bg(wash)).child(div().absolute().top_0().bottom_0().left_0().w(2).bg(t.accent));
    if (opts.onRowClick) el = el.cursor_pointer().on_click((e, cx) => opts.onRowClick(i, e, cx));
    const dim = readable(t.dim ?? t.muted, under, base, ink, memo);
    if (row.kind === "hunk") {
      const label = row.heading ? `${row.raw.slice(0, row.raw.length - row.heading.length).trim()}  ${row.heading}` : row.raw;
      // exactly rowHeight with its border inside, as hidden rows are counted
      el = el.h(H).when(i > 0, (e) => e.border_t(1).border_color(t.border))
        .child(h_flex().w_full().flex_1().min_h(0).items_center()
          .child(div().flex_none().pl(8).text_color(dim).child(NBSP("⋯".padStart(model.digits + 2))))
          .child(div().flex_1().min_w(0).truncate().text_color(dim).child(NBSP(label))));
    } else {
      const n = row.kind === "del" ? row.old : row.new;
      const markColor = row.kind === "add" ? green : row.kind === "del" ? red : dim;
      const numColor = cur ? readable(t.foreground, under, base, ink, memo) : dim, markFg = readable(markColor, under, base, ink, memo);
      const numText = n === undefined ? " ".repeat(model.digits) : String(n).padStart(model.digits);
      const parts = wrap ? splitLines(pieces(row, colors?.[i], 0, WRAP_MAX), cols) : [pieces(row, colors?.[i], skip)];
      parts.forEach((ps, k) => {
        // a continuation line has the gutter's room, empty
        el = el.child(h_flex().w_full().h(H).flex_none().items_center()
          .child(div().flex_none().pl(8).text_color(numColor).child(NBSP(k === 0 ? numText : " ".repeat(model.digits))))
          .child(div().flex_none().px(4).text_color(markFg).child(NBSP(k === 0 ? MARK[row.kind] ?? " " : " ")))
          .child(h_flex().flex_none().children(ps.map((p) => {
            const behind = p.emph && !sel ? [...under, emphTint[row.kind]].filter(Boolean) : under;
            const fg = row.kind === "meta" ? dim : readable(p.fg ?? t.foreground, behind, base, ink, memo);
            return div().flex_none().text_color(fg).when(p.emph && !sel && Boolean(emphTint[row.kind]), (e) => e.bg(emphTint[row.kind])).child(NBSP(p.text));
          }))));
      });
    }
    elements.push(el);
    after(i);
  });
  flush();
  return { elements, rowAt, cardAt, lines: rowLines };
}
