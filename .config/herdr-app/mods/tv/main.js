// tv: television's channels as a native picker. It reads the channel files of ~/.config/television/cable (through
// bin/tv-channels, which also lets `custom` override the defaults) and does what tv does with them: run the source
// command(s), fuzzy-filter the entries as you type, show the preview command's output (with its ANSI colors) and run
// an action when its key is pressed. What it adds: a channel list that marks channels whose tools are missing,
// clickable source tabs and key chips (tv can't list a channel's own keys), match highlighting, real scrolling.
//
// A channel may add `[source] live_command` (tv ignores it): a command that does the ranking itself. It is run
// on every keystroke with {} = the query (also for the first list, with an empty query: the plain source
// command is for tv alone) and its output order is kept: the filter only highlights. Meant for a ranking the
// channel's own tool does (the fff-files channel: fff's). `live_highlight = false` stops the rows being marked
// with the filter's terms, for a command whose query language is its own (the grep channel: ripgrep's).
//
// Without a live_command the filter itself speaks fzf's language (see "The filter language" below); `[ui] filter_help`
// (tv ignores it) replaces the line of hints always shown under the input.
//
// Row decoration, all optional `[source]` keys that tv ignores (templates as in `display`):
//   color  a status word: a bar in front of the row and the text take the colour and shape that `states` gives it
//   states the rules turning a status word into a colour and a bar shape; the first whose regex finds the word wins:
//            states = [ { match = "^fail", color = "red", shape = "solid" }, { match = ".", color = "amber" } ]
//          match  a case-insensitive regex; color  a palette name (red, green, amber, blue, purple, cyan, dim, or none);
//          shape  solid (default), dots, hollow or under (a low line). No rule found, or an empty word: no bar.
//          The mod knows no status words itself: every channel brings its own rules.
//   title_max  optional (a number, px): the widest the title gets (default 420); longer is cut with "…"
//   title  the bold part of the row, and detail: the dim part after it. They replace `display` on screen only:
//          filtering and highlighting still use `display`, whose characters are mapped onto the two parts. With no `display`
//   filter the text the filter matches and highlights, when there is no `display` (tv ignores it): else title and detail
//   program a program's name or key (an agent's `app`, e.g. the one a terminal reports): the row starts with that
//          program's icon from the app's program table, as the agents list draws it. Only programs of agents the app lists
//          right now have one: unknown or not running: no icon, no gap.
//   badges a list of small pills at the right edge, in this order. Each is a table whose values are templates:
//            badges = [ { text = "{split:\t:3}", color = "{split:\t:3}", icon = "clock" } ]
//          text   what it says (empty: the pill is left out)
//          color  a palette name or a status word (run through `states`)
//          icon   optional: the name of an icon (see ICONS), else literal text shown before it
//          max    optional: widest the pill gets, in px (default BADGE_MAX); a longer text is cut with "…"
//
// Machines: with a terminal of another machine focused, a channel's commands run on that machine (hc exec --on),
// unless its `[metadata] machine` says "host": then they run on this computer, with HERDR_APP_RUN_FROM still
// naming the focused terminal. For a channel whose secrets are only here, or one that reaches other machines
// itself (herdr-zoxide lists them all). The default is "focused".
//
// A channel may set `[preview] format = "markdown"` (tv ignores it; the default is "ansi"): what its preview `command`
// prints. The command is run with TV_PREVIEW_FORMAT=<format> and its output is drawn by the app's own view for that
// format (TEXT_FORMATS: Markdown in a TextView, selectable, links open, no wrapping to work out) instead of being parsed
// as ANSI text. Without the variable the same command prints text for a terminal. A new format is one entry there.
// `[preview] group = "{split:\t:0}"` (tv ignores it): rows with the same group value have the same kind of preview
// (the matches of one file, each showing the file with its own line marked). Going from one to the next keeps the
// preview on screen, undimmed, until the new one is drawn, so stepping through the matches of a file doesn't flash.
// A channel with `[preview] query = true` has its preview command run with TV_PREVIEW_QUERY=<the filter text>
// and the preview is made again when the filter changes: for a preview that marks what matched (scripts/bat-line
// shows what the filter, as a ripgrep regex, matches in the line). Others never see it.
// A preview command of a channel without `format` gets TV_PREVIEW_COLS: the columns the preview pane holds, to wrap text at.
// The preview of the next row (in the direction you move) is made ahead, so stepping shows it at once:
// `[preview] prefetch = false` (tv ignores it) turns that off, for a preview that costs an API call.
// alt-m, the icon next to Esc and the footer chip toggle full screen (see toggleMax).
// ctrl-k / ctrl-j (or ctrl-up / ctrl-down) step through the filters used before in this channel (or the channel list): see "Filter history".
// Open it with mod.open:tv (a channel list) or openOverlay({ mod: "tv", kind: "dialog", props: { channel: "name" } })
// to start in one channel. Actions run here get HERDR_RUN_TARGET=app and HERDR_APP_RUN_FROM=<terminal that was focused>
// (not on another machine: see `sh` below), so `herdr-run` in a channel's scripts places the command like it does
// from a terminal. Not supported (yet):
// multi-select, tv's remote-control/mode keys, `become`, actions that need a tty of their own.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { exec, hc, appHome, agents, focused, theme, settings, props, closeOverlay, openOverlay, run as runCommand, notify, shared, setShared, checking } from "herdr";
import { alpha } from "./shared-ui.js";
import { tone, popupTheme, focusBg, focusBorder } from "./shared-theme.js";
import { LineEditor, NONE, CHANGED } from "./shared-input.js";
import { fieldLine } from "./shared-textbox.js";

// ---- Pure helpers (no host calls): template expansion, fuzzy matching, ANSI parsing ----

// ---------------------------------------------------------------------------------------------------------------
// Templates: {} (the entry), {split:SEP:IDX} (IDX: N, -N, N..M, N.., ..M) and the operations after a `|`
// ({split:\t:1|trim}, {strip_ansi|split:\\::1}). Anything else in braces (shell's ${VAR:-x}, awk programs, ...) is left alone.
// ---------------------------------------------------------------------------------------------------------------
const ANSI_RE = /\x1b\[[0-9;:?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const stripAnsi = (s) => (s.includes("\x1b") ? s.replace(ANSI_RE, "") : s);

const OPS = {
  trim: (s) => s.trim(),
  upper: (s) => s.toUpperCase(),
  lower: (s) => s.toLowerCase(),
  strip_ansi: stripAnsi,
};
// a stage of a `|` chain starts after a `|` that is followed by an operation or by `split:`
const OP_SPLIT = new RegExp(`\\|(?=(?:${Object.keys(OPS).join("|")})(?:\\||$)|split:)`);

// "\\:" is a colon (the separator is written between colons), "\\t" a tab
const unescapeSep = (s) => s.replace(/\\(t|n|r|\\|:)/g, (_m, c) => ({ t: "\t", n: "\n", r: "\r", "\\": "\\", ":": ":" })[c]);

// the index part of a split (N, -N, N..M, N.., ..M) read once: the regex match
const IDX_RE = /^(-?\d+)?(\.\.)?(-?\d+)?$/;
function pick(parts, m, sep) {
  if (!m) return "";
  const n = parts.length;
  const at = (i) => (i < 0 ? n + i : i);
  if (!m[2]) return m[1] === undefined ? "" : (parts[at(Number(m[1]))] ?? "");
  const a = m[1] === undefined ? 0 : at(Number(m[1]));
  const b = m[3] === undefined ? n : at(Number(m[3]));
  return parts.slice(a, b).join(sep);
}

// A template read once (a channel's templates are expanded for every row, 20k of them): its literal pieces and,
// for each {...}, the chain of stages; a piece that is not a template (`${VAR}`, an unknown stage) stays text.
const tplCache = new Map();
function compileTemplate(tpl) {
  let parts = tplCache.get(tpl);
  if (parts) return parts;
  parts = [];
  let last = 0;
  for (const m of tpl.matchAll(/\{([^{}]*)\}/g)) {
    parts.push(tpl.slice(last, m.index));
    last = m.index + m[0].length;
    if (tpl[m.index - 1] === "$") { parts.push(m[0]); continue; }
    // a chain of stages, each an operation or a split, in any order: {strip_ansi|split:\\::1|trim}
    const [head, ...more] = m[1].split(OP_SPLIT);
    const stages = [];
    let bad = false;
    for (const stage of head === "" ? more : [head, ...more]) {
      if (stage.startsWith("split:")) {
        const rest = stage.slice(6), cut = rest.lastIndexOf(":");
        if (cut < 0) { bad = true; break; }
        stages.push({ sep: unescapeSep(rest.slice(0, cut)), idx: IDX_RE.exec(rest.slice(cut + 1)) });
      } else if (OPS[stage]) stages.push({ op: OPS[stage] });
      else { bad = true; break; }
    }
    parts.push(bad ? m[0] : stages);
  }
  parts.push(tpl.slice(last));
  tplCache.set(tpl, parts);
  return parts;
}

/** `s` as one single-quoted shell word. */
const shq = (s) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Expands the templates of `tpl` for `entry`. Single quotes in the value are escaped for a '...' context, which is
 *  how every channel quotes its fields. `memo` (a Map the caller keeps for one entry) shares the split of the entry
 *  between its templates: a row's title, detail and colour all cut the same line at the same tab. */
function expand(tpl, entry, { quote = true, memo = null } = {}) {
  let out = "";
  for (const p of compileTemplate(tpl)) {
    if (typeof p === "string") { out += p; continue; }
    let value = entry, first = true;
    for (const st of p) {
      if (st.op) value = st.op(value);
      else {
        let parts = first && memo ? memo.get(st.sep) : undefined;
        if (!parts) {
          parts = value.split(st.sep);
          if (first && memo) memo.set(st.sep, parts);
        }
        value = pick(parts, st.idx, st.sep);
      }
      first = false;
    }
    out += quote ? value.replaceAll("'", "'\\''") : value;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The filter language, fzf's extended search plus a regex term. Terms are separated by spaces and must all match
// (AND); `a | b` makes a group of which one must match (OR). Smart case: a capital makes a term case sensitive.
//   foo        fuzzy: the letters in order, not next to each other      'foo     exact substring
//   ^foo       starts with     foo$       ends with     ^foo$  the whole text      'foo'  a whole word
//   /a.b+/     a regular expression (JavaScript; case from the same smart case rule)
//   !foo       does not contain foo; the same for the other forms: !^foo  !foo$  !'foo'  !/re/
//   a\ b       a space inside a term
// matchQuery returns the score and the matched character positions (for highlighting), or null.
// ---------------------------------------------------------------------------------------------------------------
const FILTER_HELP = "foo fuzzy   'foo exact   ^foo start   foo$ end   !foo not   a | b or   /regex/";

function parseTerm(raw) {
  let neg = false, kind = "fuzzy";
  if (raw.length > 1 && raw[0] === "!") (neg = true), (raw = raw.slice(1));
  let re = null;
  if (raw.length > 2 && raw[0] === "/" && raw.endsWith("/")) {
    kind = "regex";
    raw = raw.slice(1, -1);
    // smart case from the letters typed, not escapes (\W, \S, \D, \B, \uXXXX are not upper case)
    const letters = raw.replace(/\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|c[A-Za-z]|.)/g, "");
    try { re = new RegExp(raw, letters !== letters.toLowerCase() ? "g" : "gi"); } catch { return null; } // half typed: ignored
  } else if (raw.length > 2 && raw[0] === "'" && raw.endsWith("'")) (kind = "word"), (raw = raw.slice(1, -1));
  else if (raw.length > 1 && raw[0] === "'") (kind = "exact"), (raw = raw.slice(1));
  else {
    const pre = raw.length > 1 && raw[0] === "^", suf = raw.length > 1 && raw.endsWith("$");
    if (pre && suf && raw.length > 2) (kind = "equal"), (raw = raw.slice(1, -1));
    else if (pre) (kind = "prefix"), (raw = raw.slice(1));
    else if (suf) (kind = "suffix"), (raw = raw.slice(0, -1));
    else if (neg) kind = "exact"; // `!foo` has always been a plain substring
  }
  if (!raw) return null;
  return { kind, neg, s: raw, cs: raw !== raw.toLowerCase(), re };
}

/** The query as AND-ed groups of OR-ed terms: [[term, term], [term]]. */
function parseQuery(q) {
  const groups = [];
  let or = false;
  for (const w of q.split(/(?<!\\)\s+/)) {
    if (!w) continue;
    if (w === "|") { or = groups.length > 0; continue; }
    const t = parseTerm(w.replace(/\\ /g, " "));
    if (!t) continue;
    if (or && groups.length) groups[groups.length - 1].push(t);
    else groups.push([t]);
    or = false;
  }
  return groups;
}

const SEP = new Set(["/", "_", "-", ".", " ", ":", "\\", "[", "(", "\t"]);

function fuzzy(term, text, lower) {
  const hay = term.cs ? text : lower;
  const needle = term.cs ? term.s : term.s.toLowerCase();
  // forward scan to the first place the whole needle fits, then back to tighten the start
  let j = 0, end = -1;
  for (let i = 0; i < hay.length && j < needle.length; i++) if (hay[i] === needle[j]) (j++, (end = i));
  if (j < needle.length) return null;
  const pos = new Array(needle.length);
  j = needle.length - 1;
  for (let i = end; i >= 0 && j >= 0; i--) if (hay[i] === needle[j]) pos[j--] = i;
  let score = 0;
  for (let k = 0; k < pos.length; k++) {
    const p = pos[k], prev = text[p - 1];
    score += 16;
    if (p === 0 || SEP.has(prev)) score += 10;
    else if (prev === prev?.toLowerCase() && text[p] !== text[p].toLowerCase()) score += 8; // camelCase hump
    if (k > 0) score += pos[k - 1] === p - 1 ? 8 : -Math.min(6, p - pos[k - 1] - 1);
  }
  score -= Math.min(pos[0], 12) * 0.5;
  score -= (text.length - needle.length) * 0.05;
  return { score, pos };
}

const isWordCh = (c) => c !== undefined && /[\p{L}\p{N}_]/u.test(c);

/** One term against `text`: { score, pos } (pos: the matched characters) or null. A negated term never has pos. */
function matchTerm(t, text, lower) {
  let m = null;
  if (t.kind === "fuzzy") m = fuzzy(t, text, lower);
  else if (t.kind === "regex") {
    t.re.lastIndex = 0;
    const pos = [];
    for (let r; (r = t.re.exec(text)) && pos.length < 400; ) {
      if (r[0] === "") { t.re.lastIndex++; continue; }
      for (let i = 0; i < r[0].length; i++) pos.push(r.index + i);
    }
    if (pos.length) m = { score: 20 * pos.length + 10, pos };
  } else {
    const hay = t.cs ? text : lower, needle = t.cs ? t.s : t.s.toLowerCase();
    let at = -1;
    if (t.kind === "prefix") at = hay.startsWith(needle) ? 0 : -1;
    else if (t.kind === "suffix") at = hay.endsWith(needle) ? hay.length - needle.length : -1;
    else if (t.kind === "equal") at = hay === needle ? 0 : -1;
    else if (t.kind === "word") {
      for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1))
        if (!isWordCh(hay[i - 1]) && !isWordCh(hay[i + needle.length])) { at = i; break; }
    } else at = hay.indexOf(needle);
    if (at >= 0) m = { score: 20 * needle.length + (at === 0 ? 10 : 0), pos: Array.from({ length: needle.length }, (_, i) => at + i) };
  }
  if (t.neg) return m ? null : { score: 0, pos: [] };
  return m;
}

function matchQuery(groups, text, lower = text.toLowerCase()) {
  let score = 0;
  const pos = [];
  for (const g of groups) {
    let best = null;
    for (const t of g) {
      const m = matchTerm(t, text, lower);
      if (m && (!best || m.score > best.score)) best = m;
    }
    if (!best) return null;
    score += best.score;
    pos.push(...best.pos);
  }
  return { score, pos };
}

/** Splits `text` into [{ text, hit }] runs for the (unsorted) match positions. */
function segments(text, pos) {
  if (!pos?.length) return [{ text, hit: false }];
  const hit = new Set(pos);
  const out = [];
  for (let i = 0; i < text.length; i++) {
    const h = hit.has(i);
    if (out.length && out[out.length - 1].hit === h) out[out.length - 1].text += text[i];
    else out.push({ text: text[i], hit: h });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// ANSI text -> lines of [{ text, fg?, bg?, bold?, dim?, italic?, underline? }]. `fg` / `bg` are `{ ansi: 0..15 }`
// (the theme's colors) or `{ rgb: "#rrggbb" }`. Cursor movement and other escapes are dropped.
// ---------------------------------------------------------------------------------------------------------------
const CUBE = [0, 95, 135, 175, 215, 255];
const hex2 = (n) => n.toString(16).padStart(2, "0");
function color256(n) {
  if (n < 16) return { ansi: n };
  if (n < 232) {
    const i = n - 16;
    return { rgb: "#" + [CUBE[Math.floor(i / 36)], CUBE[Math.floor(i / 6) % 6], CUBE[i % 6]].map(hex2).join("") };
  }
  const g = 8 + (n - 232) * 10;
  return { rgb: "#" + hex2(g) + hex2(g) + hex2(g) };
}

function parseAnsi(text, maxLines = 500) {
  const lines = [];
  let st = {};
  const parts = text.split("\n");
  for (const raw of parts) {
    if (lines.length >= maxLines) break;
    const spans = [];
    let last = 0;
    const re = /\x1b\[([0-9;:]*)m|\x1b\[[0-9;:?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
    const push = (s) => {
      s = s.replace(/\r/g, "").replace(/\t/g, "    ");
      if (s) spans.push({ text: s, ...st });
    };
    for (let m; (m = re.exec(raw)); ) {
      push(raw.slice(last, m.index));
      last = re.lastIndex;
      if (m[1] === undefined) continue; // not an SGR sequence
      const c = m[1] === "" ? [0] : m[1].split(/[;:]/).map(Number);
      for (let i = 0; i < c.length; i++) {
        const v = c[i];
        if (v === 0) st = {};
        else if (v === 1) st = { ...st, bold: true };
        else if (v === 2) st = { ...st, dim: true };
        else if (v === 3) st = { ...st, italic: true };
        else if (v === 4) st = { ...st, underline: true };
        else if (v === 22) st = { ...st, bold: false, dim: false };
        else if (v === 23) st = { ...st, italic: false };
        else if (v === 24) st = { ...st, underline: false };
        else if (v >= 30 && v <= 37) st = { ...st, fg: { ansi: v - 30 } };
        else if (v >= 90 && v <= 97) st = { ...st, fg: { ansi: v - 90 + 8 } };
        else if (v >= 40 && v <= 47) st = { ...st, bg: { ansi: v - 40 } };
        else if (v >= 100 && v <= 107) st = { ...st, bg: { ansi: v - 100 + 8 } };
        else if (v === 39) st = { ...st, fg: undefined };
        else if (v === 49) st = { ...st, bg: undefined };
        else if (v === 38 || v === 48) {
          const key = v === 38 ? "fg" : "bg";
          if (c[i + 1] === 5) (st = { ...st, [key]: color256(c[i + 2] ?? 0) }), (i += 2);
          else if (c[i + 1] === 2) (st = { ...st, [key]: { rgb: "#" + [c[i + 2], c[i + 3], c[i + 4]].map((n) => hex2((n ?? 0) & 255)).join("") } }), (i += 4);
        }
      }
    }
    push(raw.slice(last));
    lines.push(spans);
  }
  while (lines.length > 1 && lines[lines.length - 1].length === 0) lines.pop();
  return lines;
}

// ---- Frecency: shared "tv.frecency" = { channel: { entry: [uses, last used ms] } } ----
// The channel list has its own table under CHANNELS. A use counts for half after two weeks.
const CHANNELS = "~channels", FREC_KEEP = 200;
const frecencyOf = ([uses, last]) => uses * Math.pow(0.5, (Date.now() - last) / (14 * 86400000));
const frecTable = (channel) => {
  const t = (shared("tv.frecency") ?? {})[channel];
  return t && typeof t === "object" ? t : {};
};
// own keys only: an entry called "constructor" must not find Object's
const frecOf = (table, key) => (Object.hasOwn(table, key) && Array.isArray(table[key]) ? frecencyOf(table[key]) : 0);
function bump(channel, key) {
  if (key.length > 400) return; // a long line is not worth remembering (the store is rewritten on every use)
  const all = { ...(shared("tv.frecency") ?? {}) };
  delete all[""]; // left by an earlier version whose channel-list key was cut short by the store
  const table = { ...frecTable(channel) };
  table[key] = [(Object.hasOwn(table, key) ? table[key][0] ?? 0 : 0) + 1, Date.now()];
  const keys = Object.keys(table);
  if (keys.length > FREC_KEEP) keys.sort((a, b) => frecencyOf(table[b]) - frecencyOf(table[a])).slice(FREC_KEEP).forEach((k) => delete table[k]);
  all[channel] = table;
  setShared("tv.frecency", all);
}
// what a well used entry adds to a fuzzy score (about one good character match per doubling)
const frecBonus = (f) => Math.min(60, Math.log2(1 + f) * 16);

// ---- Filter history: shared "tv.history" = { channel: [query, ...] }, newest first, HISTORY_KEEP per channel ----
// (the channel list's under CHANNELS). A filter is remembered when you leave it: a channel opened, back to the list, or
// the popup closed (also by an action). ctrl-k / ctrl-j step to older / newer ones (see HISTORY_KEYS).
const HISTORY_KEEP = 20;
// ctrl-up / ctrl-down too: a channel's own key wins (procs and jira-issues bind ctrl-k), and history must stay reachable
const HISTORY_KEYS = { "ctrl-k": 1, "ctrl-j": -1, "ctrl-up": 1, "ctrl-down": -1 };
const historyOf = (channel) => {
  const l = (shared("tv.history") ?? {})[channel];
  return Array.isArray(l) ? l.filter((q) => typeof q === "string") : [];
};
function remember(channel, query) {
  const q = query.trim();
  if (!q || q.length > 400) return;
  const list = historyOf(channel);
  if (list[0] === q) return; // the store is rewritten on every change: not for the same filter again
  setShared("tv.history", { ...(shared("tv.history") ?? {}), [channel]: [q, ...list.filter((x) => x !== q)].slice(0, HISTORY_KEEP) });
}

// ---- Look: the app's neutral popup greys are swapped for the colors of the terminal palette (the theme's
// background, chrome, selection, accent and ansi colors), so the dialog sits in the same blue-tinted family as the
// terminals and sidebars. Everything is read from theme(), so it follows any theme. ----
const skin = popupTheme; // lib/theme.js

// One row of a channel's list. What the filter needs (`raw`, `text`, `lower`) is there at once; what only the row's
// drawing needs (the status colour, the title and detail parts, the badges: see `[source]` "row decoration") is worked
// out the first time it is read, so a list of 20k rows costs the few dozen that are on screen, not all of them.
class Entry {
  constructor(raw, text, src) {
    this.raw = raw;
    this.text = text;
    this.src = src;
    this.dec = null;
    this.low = null;
  }
  get lower() { return (this.low ??= this.text.toLowerCase()); }
  get d() { return (this.dec ??= decorate(this.raw, this.text, this.src)); }
  get status() { return this.d.status; }
  get badges() { return this.d.badges; }
  get program() { return this.d.program; }
  get title() { return this.d.title; }
  get detail() { return this.d.detail; }
  get tAt() { return this.d.tAt; }
  get dAt() { return this.d.dAt; }
}

function decorate(clean, text, src) {
  const memo = new Map(); // the row split once, for all its templates
  const field = (tpl) => (tpl ? stripAnsi(expand(tpl, clean, { quote: false, memo })).replace(/\s+/g, " ").trim() : "");
  const title = field(src.title), detail = field(src.detail);
  // where the two parts sit in `text`, to move match positions onto them: the detail first, then the
  // title at its first occurrence outside the detail (a name often reappears inside a path)
  const dAt = detail ? text.indexOf(detail) : -1;
  let tAt = -1;
  for (let i = title ? text.indexOf(title) : -1; i >= 0; i = text.indexOf(title, i + 1)) {
    if (dAt < 0 || i >= dAt + detail.length || i + title.length <= dAt) {
      tAt = i;
      break;
    }
  }
  const badges = (Array.isArray(src.badges) ? src.badges : [])
    .map((b) => ({ text: field(b.text).replace(/_/g, " "), color: field(b.color), icon: b.icon ?? "", max: Number(b.max) || 0 }))
    .filter((b) => b.text);
  return { status: field(src.color).toLowerCase(), program: field(src.program).toLowerCase(), badges, title, detail, tAt, dAt };
}

// ---- The mod ----
// a live_command still running this long (ms) no longer makes a new query wait for it (runSource())
const LIVE_WAIT = 1000;
const SCROLL_GUTTER = 10; // px kept free at the right of a list for its scrollbar thumb (4px wide, 2px from the edge)
const POPUP_H = 880, GAP = 10, ROW = 30, PREVIEW_FONT = 13, LINE = 17, MAX_ENTRIES = 100000, MAX_SHOWN = 2000, PREVIEW_LINES = 600;
// preview timing (ms): moves closer than PREVIEW_HOLD are a held key (wait for it to stop); a preview not there
// after PREVIEW_DIM dims the old one, so a slow command shows that it is working
const PREVIEW_HOLD = 60, PREVIEW_DIM = 150;
// false: no channel makes the next row's preview ahead (see prefetch()), whatever its `[preview] prefetch`
const PREFETCH = true;
// alt-m: full screen and back (a channel that binds alt-m keeps it). The overlay can't be resized, so the
// popup is closed and opened again at the other size, carrying the channel, source, filter and selection over
// (shared "tv.carry"); the app reports no focused terminal then, so the one that was focused goes along.
const MAX_KEYS = ["alt-m"];
const NAV = { up: -1, down: 1, "ctrl-p": -1, "ctrl-n": 1, pageup: -10, pagedown: 10 };

// Everything a channel runs (source, preview, actions) knows it runs for the app: its scripts then talk to the app's
// spaces (herdr-app) instead of the terminal UI's, and herdr-run places commands from the terminal that was focused.
const appEnv = (was) => ["HERDR_RUN_TARGET=app", ...(was?.terminal ? [`HERDR_APP_RUN_FROM=${was.terminal}`] : [])];
// A focused terminal on another machine is "machine/t7": the channel's commands then run on that machine (hc exec
// --on, which needs the channel's scripts and tools there too; the machine's herdr-run hands its requests to this app
// through a label on that terminal, see "herdr-run on connected machines" in the README), in the folder of that terminal. A channel with `[metadata] machine = "host"`
// (its secrets are only on this computer, or it reaches other machines itself) is run here instead.
const machineOf = (was) => (was?.terminal?.includes("/") ? was.terminal.split("/")[0] : null);
const sh = (cmd, cwd, timeout = 60000, was = null, host = false) => {
  const on = machineOf(was);
  if (!on || host) {
    return exec("env", [...appEnv(was), "sh", "-c", cmd], { cwd: (on ? undefined : cwd) ?? undefined, timeout });
  }
  const secs = Math.min(600, Math.max(1, Math.ceil(timeout / 1000)));
  // `hc exec` has no terminal and none of the app's variables: the machine's herdr-run would take the non-herdr path
  // (an $EDITOR with no tty). So it learns it runs for the app, which terminal was focused (it places commands from
  // it) and that this terminal may carry its requests to the host (HERDR_APP_RUN_VIA, see "herdr-run on connected
  // machines" in the README): the bare id, as the machine knows it.
  const bare = was.terminal.slice(was.terminal.indexOf("/") + 1);
  return hc(["exec", "--on", on, ...(cwd ? ["--cwd", cwd] : []), "--timeout", String(secs),
    "env", "HERDR_RUN_TARGET=app", `HERDR_APP_RUN_FROM=${bare}`, `HERDR_APP_RUN_VIA=${bare}`, "sh", "-c", cmd]);
};

// The palette channels pick colours from by name (`color` of a state rule or a badge): theme colours, nothing channel-specific.

// A status word -> { color, shape } by the channel's own `[source] states` (first rule whose `match` regex, case-insensitive,
// finds the word). An empty word, a word no rule matches or a colour "none" gives {}: no colour, no bar.
const rxCache = new Map();
function stateOf(t, rules, word) {
  if (!word || !Array.isArray(rules)) return {};
  for (const r of rules) {
    if (!r || typeof r !== "object") continue;
    let rx = rxCache.get(r.match);
    if (!rx) {
      // a bad pattern in a channel must not break the render: it just never matches
      try { rx = new RegExp(r.match ?? ".", "i"); } catch { rx = /(?!)/; }
      rxCache.set(r.match, rx);
    }
    if (rx.test(word)) return { color: tone(t, r.color), shape: r.shape ?? "solid" };
  }
  return {};
}

// the widest a badge gets (px) unless its `max` says otherwise; longer text is cut
const BADGE_MAX = 140;

// icons a badge can name (svg files of the app's workspace-chrome mod)
const ICONS = Object.fromEntries(["server", "clock", "layers", "folder", "git-branch", "monitor", "check", "files", "file-text", "archive", "pin", "settings"].map((n) => [n, `mods/workspace-chrome/${n}.svg`]));

// "ctrl-d" -> "^d", "enter" -> "⏎", for the key chips
const pretty = (k) =>
  k.split("-").map((p) => ({ ctrl: "^", alt: "⌥", shift: "⇧", enter: "⏎", escape: "esc", space: "␣" })[p] ?? p).join("");

function sourcesOf(ch) {
  const c = ch.source?.command;
  const list = Array.isArray(c) ? c : c ? [c] : [];
  return list.map((s) => (typeof s === "string" ? { name: "", run: s } : { name: s.name ?? "", run: s.run ?? s.command ?? "" })).filter((s) => s.run);
}

// How the output of a preview command is drawn, by `[preview] format`. draw(view, theme, text, height) returns the
// element for the pane's body; failed(message) turns an error of the command into text of that format.
const TEXT_FORMATS = {
  // Drawn by the app's own TextView (selectable, scrolls itself). Raw HTML in it is shown as text, not rendered:
  // descriptions are written by other people and must not load pictures or markup.
  markdown: {
    draw: (v, t, text, height) => div().w_full().h(height).px(14).py(8).when(v.preview.busy, (x) => x.opacity(0.45))
      .child(TextView.markdown(`tv-fmt-${v.preview.seq}`, text).raw_html(false).selectable(true).scrollable(true).size_full()
        .text_size(12.5).text_color(t.foreground).on_link_click((url) => v.openLink(url))),
    // a fence longer than any run of backticks in the message (an HTTP error body may hold some), no control characters
    failed: (message) => {
      const text = message.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ");
      const fence = "`".repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map((m) => m.length + 1)));
      return `${fence}\n${text}\n${fence}`;
    },
  },
};

export default class Tv extends View {
  init(p, cx) {
    this.opts = props() ?? p ?? {};
    // the prefix mod can't pass props to a mod.json popup: it leaves the channel in shared "tv.channel"
    this.opts.channel ??= shared("tv.channel") ?? undefined;
    if (shared("tv.channel")) setShared("tv.channel", null);
    this.maximized = !!props()?.maximized;
    // left by toggleMax() for the popup that replaces this one
    this.carry = shared("tv.carry") ?? null;
    if (this.carry) setShared("tv.carry", null);
    if (this.carry?.channel) this.opts.channel = this.carry.channel;
    // taken before the dialog has the keyboard, so commands act on what was focused
    this.was = this.carry?.was ?? focused() ?? {};
    this.channels = null; // [{ name, def, missing, ... }] once loaded
    this.error = "";
    this.ch = null; // the open channel
    this.srcIdx = 0;
    this.entries = []; // [{ raw, text }]
    this.view = []; // [{ i, pos }] after filtering
    this.loading = false;
    this.sel = 0;
    this.hint = "";
    this.bodyH = 400; // the list area's height in px, measured by render()
    this.bodyW = 0; // and its width (0 until measured)
    this.fmtSeq = 0; // numbers the previews drawn by a TEXT_FORMATS view: a new id per entry, so each starts at the top
    this.preview = { key: null, lines: null, busy: false };
    this.cache = new Map();
    this.token = 0; // source runs
    this.ptoken = 0; // preview runs
    // Lists are drawn by hand (only the rows in view): scroll positions in px. A virtual list's own scroll handle
    // ignored our scroll_to_item requests, and this way following the selection is plain arithmetic.
    this.listPx = 400; // the list's height in px, set by render()
    this.scrollPx = 0; // the list's scroll position
    this.previewPx = 0; // the preview's scroll position
    // The filter is drawn here, not an Input widget: that one keeps ctrl-a, ctrl-e and the like for editing, so a
    // channel's own keys would never reach us. Every key arrives in key() instead.
    this.ed = new LineEditor(); // the filter: text, caret and vim normal mode (lib/input.js); this.query is its text
    this.hist = null; // stepping through the filter history: { list, i, draft } (draft: what was typed before)
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.timer.after(400, () => this.handle.focus());
    if (checking()) return;
    cx.spawn(async (cx) => {
      await this.loadChannels();
      if (this.opts.channel && this.channels) {
        const c = this.channels.find((x) => x.name === this.opts.channel);
        if (c) this.openChannel(c, cx);
        else this.error = `No channel named ${this.opts.channel}`;
      }
      // back in the channel list (or the channel is gone): at least the filter is the same
      if (this.carry && !this.ch && this.carry.query) this.query = this.carry.query;
      this.carry = null;
      cx.notify();
    });
  }

  // Closes this popup and opens it again full screen, or the usual size when it is full screen now.
  toggleMax() {
    setShared("tv.carry", {
      channel: this.ch?.name ?? null,
      srcIdx: this.srcIdx,
      query: this.query,
      sel: this.entries[this.view[this.sel]?.i]?.raw ?? null,
      was: this.was,
    });
    const maximize = !this.maximized;
    this.resizing = true; // the filter goes along to the new popup: not left yet, so not remembered
    this.dismiss();
    if (maximize) openOverlay({ mod: "tv", kind: "dialog", modal: true, width: 1, height: 1, props: { maximized: true } });
    else runCommand("mod.open", { name: "tv" }); // the size of mods/tv/mod.json
  }

  // Leaves the picker: closes its dialog.
  dismiss() {
    this.close();
    closeOverlay(props().overlay);
  }

  // Also the app's cleanup hook (the dialog is going, by Esc or by dismiss()): nothing that is still running may
  // touch the dialog or start more commands.
  async close() {
    if (!this.closed && !this.resizing) this.remember();
    this.closed = true;
    this.token++;
    this.ptoken++;
  }

  // ------------------------------------------------------------------------------------------------ channels
  async loadChannels() {
    try {
      const r = await exec("python3", [`${appHome()}/bin/tv-channels`], { timeout: 15000 });
      if (r.code !== 0) throw new Error(r.stderr.trim() || `tv-channels exited ${r.code}`);
      const defs = JSON.parse(r.stdout);
      const list = Object.entries(defs)
        .filter(([name]) => name !== "channels") // tv's own channel switcher, this mod is that
        .map(([name, def]) => ({ name, def, desc: def.metadata?.description ?? "", reqs: def.metadata?.requirements ?? [], custom: !!def._custom, group: String(def._group ?? ""), missing: [] }));
      const reqs = [...new Set(list.flatMap((c) => c.reqs.map((r) => (typeof r === "string" ? r : r.bin ?? r.name ?? ""))))].filter((r) => /^[\w.+-]+$/.test(r));
      if (reqs.length) {
        const r = await exec("sh", ["-c", 'for b; do command -v "$b" >/dev/null 2>&1 || printf "%s\\n" "$b"; done', "sh", ...reqs]);
        const gone = new Set(r.stdout.split("\n").filter(Boolean));
        for (const c of list) c.missing = c.reqs.filter((q) => gone.has(typeof q === "string" ? q : q.bin ?? q.name));
      }
      this.channels = list;
    } catch (err) {
      this.error = `Could not read the television channels: ${err.message ?? err}`;
      this.channels = [];
    }
  }

  channelRows() {
    const frec = frecTable(CHANNELS);
    const hot = (c) => frecOf(frec, c.name);
    const terms = parseQuery(this.query);
    const out = [];
    for (const c of this.channels ?? []) {
      const m = terms.length ? matchQuery(terms, `${c.name} ${c.desc}`) : { score: 0, pos: [] };
      if (m) out.push({ c, score: m.score + frecBonus(hot(c)), hot: hot(c), pos: m.pos.filter((i) => i < c.name.length) });
    }
    out.sort((a, b) => b.score - a.score || b.hot - a.hot || Number(b.c.custom) - Number(a.c.custom) || a.c.name.localeCompare(b.c.name));
    return out;
  }

  openChannel(c, cx) {
    this.remember();
    this.hist = null;
    this.ch = c;
    this.srcIdx = 0;
    this.entries = [];
    this.view = [];
    this.sel = 0;
    this.cache.clear();
    this.preview = { key: null, lines: null, busy: false };
    this.ed.reset();
    // coming from toggleMax(): the source, filter and selection it left (the entry is picked again once they load)
    const k = this.carry?.channel === c.name ? this.carry : null;
    if (k) {
      this.srcIdx = Math.min(k.srcIdx ?? 0, Math.max(0, sourcesOf(c.def).length - 1));
      if (k.query) this.query = k.query;
      this.restoreRaw = k.sel;
    }
    this.toTop();
    this.handle.focus();
    if (!k) bump(CHANNELS, c.name); // a reopen at another size (alt-m) is not another use
    this.runSource(cx);
  }

  back(cx) {
    this.remember();
    this.hist = null;
    this.ch = null;
    this.token++;
    this.ptoken++;
    this.loading = false;
    this.error = "";
    this.sel = 0;
    this.ed.reset();
    this.toTop();
    this.handle.focus();
    cx.notify();
  }

  // ------------------------------------------------------------------------------------------------ source
  // the open channel runs on this computer whatever machine is focused (`[metadata] machine = "host"`, see sh)
  hostOnly() {
    return this.ch?.def.metadata?.machine === "host";
  }

  cwd() {
    return this.was.cwd ?? undefined;
  }

  // another source of the channel: its list replaces the old one, which is emptied at once so that "loading" shows
  switchSource(i, cx) {
    this.srcIdx = i;
    this.entries = [];
    this.view = [];
    this.sel = 0;
    this.cache.clear();
    this.preview = { key: null, lines: null, busy: false };
    this.toTop();
    this.runSource(cx);
  }

  runSource(cx, keepSel = false) {
    if (this.closed) return;
    const src = sourcesOf(this.ch.def)[this.srcIdx];
    const mine = ++this.token;
    this.loading = true;
    this.error = "";
    if (!src) {
      this.loading = false;
      this.error = "This channel has no source command";
      return;
    }
    // a reload (ctrl-r, after a fork action) keeps the selected entry, found by its text (the order may change), and
    // reads the previews again: what they show (a terminal's screen) may have changed while the entry didn't
    const prevSel = keepSel ? this.view[this.sel]?.i : null;
    const prevRaw = prevSel != null ? this.entries[prevSel]?.raw : null;
    if (keepSel) {
      this.cache.clear();
      this.pvGen = (this.pvGen ?? 0) + 1;
    }
    const live = this.liveCommand();
    const run = live ? expand(live, this.query) : src.run;
    // one live_command at a time (exec can't stop one): typing meanwhile only notes the newest query (edited()), for
    // LIVE_WAIT; a run that takes longer (a hung command, a slow machine) no longer holds new queries back
    this.liveAgain = false;
    if (live) (this.liveRun = mine), (this.liveAt = Date.now());
    cx.spawn(async (cx) => {
      const delim = this.ch.def.source?.entry_delimiter ?? "\n";
      let r;
      try {
        r = await sh(run, this.cwd(), 120000, this.was, this.hostOnly());
      } catch (err) {
        r = { code: 1, stdout: "", stderr: String(err) };
      }
      if (this.liveRun === mine) this.liveRun = null;
      // (a new query: the list starts at its top, as typing does)
      if (mine === this.token && this.liveAgain && !this.closed) return this.runSource(cx);
      if (mine !== this.token) return;
      this.loading = false;
      if (r.code !== 0 && !r.stdout) this.error = r.stderr.trim().split("\n").slice(-12).join("\n") || `The source exited with ${r.code}`;
      const display = this.ch.def.source?.display;
      const src2 = this.ch.def.source ?? {};
      this.entries = r.stdout
        .split(delim)
        .map((l) => l.replace(/\r$/, ""))
        .filter((l) => l !== "")
        .slice(0, MAX_ENTRIES)
        .map((raw) => {
          const clean = stripAnsi(raw);
          // no `display` (tv needs none for rows it colours itself): the match text is `filter`, else the title and the
          // detail, else the row
          const part = (tpl) => (tpl ? stripAnsi(expand(tpl, clean, { quote: false })).replace(/\s+/g, " ").trim() : "");
          const tpl = display || src2.filter;
          const own = tpl ? "" : [part(src2.title), part(src2.detail)].filter(Boolean).join("  ");
          const text = (tpl ? stripAnsi(expand(tpl, clean, { quote: false })) : own || clean).replace(/\t/g, "    ");
          return new Entry(clean, text, src2);
        });
      this.refilter(!keepSel);
      const byRaw = (raw) => this.view.findIndex((v) => this.entries[v.i].raw === raw);
      if (prevSel != null) {
        // gone: the row that took its place, else the last one
        let at = byRaw(prevRaw);
        if (at < 0) at = this.view.findIndex((v) => v.i >= prevSel);
        this.sel = Math.max(0, at >= 0 ? at : this.view.length - 1);
      }
      if (this.restoreRaw != null) {
        this.sel = Math.max(0, byRaw(this.restoreRaw));
        this.restoreRaw = null;
        this.reveal();
      }
      if (prevSel != null) this.reveal();
      cx.notify();
      this.schedulePreview(cx);
    });
  }

  // the open channel's live_command, if it has one (the first source only: it replaces filtering the list)
  liveCommand() {
    const c = this.ch?.def.source?.live_command;
    return typeof c === "string" && c && this.srcIdx === 0 ? c : "";
  }

  refilter(resetSel) {
    const terms = parseQuery(this.query);
    if (this.liveCommand()) {
      // the command ranked and filtered already: keep its order, highlight what the query matches
      // (`live_highlight = false`: the command has its own query language, which the filter's terms don't describe)
      const mark = terms.length && this.ch.def.source?.live_highlight !== false;
      this.view = this.entries.slice(0, MAX_SHOWN * 50).map((e, i) => ({ i, pos: mark ? matchQuery(terms, e.text, e.lower)?.pos ?? null : null }));
      if (resetSel) (this.sel = 0), this.toTop();
      else this.sel = Math.min(this.sel, Math.max(0, this.view.length - 1));
      return;
    }
    const noSort = !!this.ch.def.source?.no_sort;
    // like tv: what you used most comes first, before you type anything (frecency = false or no_sort turn it off)
    const table = this.ch.def.source?.frecency === false || noSort ? {} : frecTable(this.ch.name);
    const hot = (i) => frecOf(table, this.entries[i].raw);
    if (!terms.length) {
      const all = this.entries.slice(0, MAX_SHOWN * 50).map((_e, i) => ({ i, pos: null, f: hot(i) }));
      this.view = Object.keys(table).length ? [...all.filter((v) => v.f > 0).sort((a, b) => b.f - a.f), ...all.filter((v) => v.f === 0)] : all;
    } else {
      const hits = [];
      for (let i = 0; i < this.entries.length; i++) {
        const m = matchQuery(terms, this.entries[i].text, this.entries[i].lower);
        if (m) hits.push({ i, pos: m.pos, score: m.score + frecBonus(hot(i)) });
      }
      if (!noSort) hits.sort((a, b) => b.score - a.score || a.i - b.i);
      this.view = hits;
    }
    if (resetSel) {
      this.sel = 0;
      this.toTop();
    } else this.sel = Math.min(this.sel, Math.max(0, this.view.length - 1));
  }

  current() {
    const v = this.view[this.sel];
    return v ? this.entries[v.i] : null;
  }

  // A single step (up/down, ctrl-n/p, j/k) wraps past the first/last row; page jumps, home and end stop at the ends.
  move(by, cx) {
    const n = this.ch ? this.view.length : this.channelRows().length;
    if (!n) return;
    const to = this.sel + by;
    this.sel = Math.abs(by) === 1 ? (to + n) % n : Math.max(0, Math.min(n - 1, to));
    this.dir = Math.sign(by) || this.dir; // which neighbour prefetch() makes ahead
    this.reveal();
    cx.notify();
    this.schedulePreview(cx);
  }

  // keep the selected row in view
  reveal() {
    if (this.sel * ROW < this.scrollPx) this.scrollPx = this.sel * ROW;
    else if ((this.sel + 1) * ROW > this.scrollPx + this.listPx) this.scrollPx = (this.sel + 1) * ROW - this.listPx;
  }

  // the list shows its first row again
  toTop() {
    this.scrollPx = 0;
  }

  // ------------------------------------------------------------------------------------------------ preview
  // What previewing `entry` takes: its cache key, its group and `run()`, which asks the command and caches what it
  // shows. Null when the channel has no preview or there is no entry.
  previewJob(entry) {
    // With `[preview] format = "markdown"` (tv ignores it) `command` is asked for that format (TEXT_FORMATS draws it
    // here); else it prints ANSI text. A format that is not known is ANSI.
    const pv = this.ch?.def.preview;
    const cmd = pv?.command;
    if (!cmd || !entry) return null;
    const format = Object.hasOwn(TEXT_FORMATS, pv?.format) ? pv.format : null;
    const cols = format ? 0 : this.previewCols();
    const words = pv?.query === true ? this.query : "";
    // the channel is part of the key: a run still going when another channel opens (a prefetch) caches its result
    // after the switch, and a file path is often a row of several channels with different preview commands. A reload
    // starts a new generation (`pvGen`): a preview still being made for the old list doesn't land under the new keys.
    const key = `${this.pvGen ?? 0}\u0000${this.ch.name}\u0000${this.srcIdx}\u0000${cols}\u0000${words}\u0000${entry.raw}`;
    // the lines kept: the first PREVIEW_LINES, or more when the preview has to reach a line further down
    const want = pv?.offset ? Number(expand(pv.offset, entry.raw, { quote: false })) || 0 : 0;
    const cap = Math.min(20000, Math.max(PREVIEW_LINES, want + 400));
    // `[preview] group`: rows with the same value show the same thing (the matches of one file)
    const group = pv?.group ? expand(pv.group, entry.raw, { quote: false }) : null;
    const line = `${format ? `export TV_PREVIEW_FORMAT=${format}; ` : ""}${cols ? `export TV_PREVIEW_COLS=${cols}; ` : ""}${words ? `export TV_PREVIEW_QUERY=${shq(words)}; ` : ""}${expand(Array.isArray(cmd) ? cmd[0] : cmd, entry.raw)}`;
    // a preview already being made (by prefetch) is waited for, not asked again
    const inflight = (this.inflight ??= new Map());
    const run = () => {
      // made meanwhile (a prefetch that finished while a held key was waited for): not asked again
      if (this.cache.has(key)) return Promise.resolve(this.cache.get(key));
      let p = inflight.get(key);
      if (!p) inflight.set(key, (p = ask().finally(() => inflight.delete(key))));
      return p;
    };
    const ask = async () => {
      let r;
      try {
        r = await sh(line, this.cwd(), 15000, this.was, this.hostOnly());
      } catch (err) {
        r = { code: 1, stdout: "", stderr: String(err) };
      }
      // a failed command shows its error as a code block
      const shown = format
        ? { lines: [], format, text: r.stdout.trim() ? r.stdout : TEXT_FORMATS[format].failed((r.stderr || `exited with ${r.code}`).trim()), seq: ++this.fmtSeq }
        : { lines: parseAnsi(r.stdout || r.stderr, cap), format: null, text: null };
      if (this.cache.size > 200) this.cache.clear();
      // a failed command (a network or login error) is shown, but asked again next time
      if (r.code === 0 || r.stdout.trim()) this.cache.set(key, shown);
      return shown;
    };
    return { key, group, run };
  }

  // Shows the preview of the selected row. The old preview stays on screen, undimmed, while the new one is made:
  // most commands answer within a few dozen ms, before a change would be seen, so dimming at once only made it
  // flash. It is dimmed when the command takes longer (PREVIEW_DIM ms). Only while an arrow key is held (moves
  // closer than PREVIEW_HOLD ms) does it wait for the moves to stop, so the rows in between aren't all run.
  schedulePreview(cx) {
    if (this.closed) return;
    const entry = this.current();
    const mine = ++this.ptoken;
    const job = this.previewJob(entry);
    if (!job) {
      this.preview = { key: null, lines: null, busy: false };
      return;
    }
    // within one group, the text only scrolls as far as needed (previewTo)
    const same = job.group !== null && this.preview.group === job.group && this.preview.lines !== null;
    const now = Date.now(), held = now - (this.pvAt ?? 0) < PREVIEW_HOLD;
    this.pvAt = now;
    if (this.cache.has(job.key)) {
      this.preview = { key: job.key, ...this.cache.get(job.key), busy: false, group: job.group };
      this.previewTo(entry, same);
      cx.notify();
      this.prefetch(cx);
      return;
    }
    cx.spawn(async (cx) => {
      if (held) {
        await cx.sleep(PREVIEW_HOLD);
        if (mine !== this.ptoken) return;
      }
      cx.spawn(async (cx) => {
        await cx.sleep(PREVIEW_DIM);
        if (mine === this.ptoken && this.preview.key !== job.key) (this.preview = { ...this.preview, busy: true }), cx.notify();
      });
      const shown = await job.run();
      if (mine !== this.ptoken) return;
      this.preview = { key: job.key, ...shown, busy: false, group: job.group };
      this.previewTo(entry, same);
      cx.notify();
      this.prefetch(cx);
    });
  }

  // The preview of the row the next key press most likely shows (the next one in the direction you last moved) is
  // made ahead, into the cache, so stepping through a list shows each one at once. One at a time, only once the
  // current preview is there. `[preview] prefetch = false` turns it off (a preview that costs an API call).
  prefetch(cx) {
    if (!PREFETCH || this.closed || this.prefetching || this.ch?.def.preview?.prefetch === false) return;
    const v = this.view[this.sel + (this.dir < 0 ? -1 : 1)];
    const job = v ? this.previewJob(this.entries[v.i]) : null;
    if (!job || this.cache.has(job.key)) return;
    this.prefetching = true;
    cx.spawn(async () => {
      try {
        await job.run();
      } finally {
        this.prefetching = false;
      }
    });
  }

  // How many monospace columns the preview pane holds (0: not measured yet), for TV_PREVIEW_COLS: a preview that
  // wraps its text (markdown) fits the pane, whose lines are not wrapped. A character is taken as 8px wide at the
  // preview's 13px, a little more than usual, so a line is never cut at the edge.
  previewCols() {
    if (!this.bodyW) return 0;
    const pct = this.ch?.def.ui?.preview_panel?.size ?? 50;
    const w = this.ch?.def.ui?.layout === "portrait" ? this.bodyW : (this.bodyW * pct) / 100 - GAP / 2;
    return Math.max(30, Math.floor((w - 30) / 8));
  }

  // scrolls the preview to the line of preview.offset (a template giving a 1-based line), else to the top. With
  // `keep` (the same group as the preview before) the text only moves when the line is not comfortably in view,
  // and then just far enough: stepping through the matches of a file doesn't make the whole text jump.
  previewTo(entry, keep = false) {
    const tpl = this.ch.def.preview?.offset;
    const line = tpl ? Number(expand(tpl, entry.raw, { quote: false })) : 0;
    if (keep && line > 0 && this.previewH) {
      const top = Math.floor(this.previewPx / LINE) + 1, rows = Math.floor(this.previewH / LINE);
      if (line < top + 3) this.previewPx = Math.max(0, (line - 4) * LINE);
      else if (line > top + rows - 5) this.previewPx = Math.max(0, (line + 4 - rows) * LINE);
      return;
    }
    this.previewPx = line > 3 ? (line - 4) * LINE : 0;
  }

  // ------------------------------------------------------------------------------------------------ keys, actions
  bindings() {
    const kb = this.ch?.def.keybindings ?? {};
    const out = {};
    for (const [k, v] of Object.entries(kb)) if (typeof v === "string" && v.startsWith("actions:")) out[k.toLowerCase()] = v.slice(8);
    return out;
  }

  press(key, cx) {
    if (!this.ch) {
      if (key === "enter") {
        const r = this.channelRows()[this.sel];
        if (r) this.openChannel(r.c, cx);
      }
      return true;
    }
    const name = this.bindings()[key];
    if (name) return this.act(name, cx), true;
    if (key === "enter") return this.select(cx), true;
    return false;
  }

  // tv without an action on enter prints the entry for the shell to use: here it goes to the clipboard
  select(cx) {
    const e = this.current();
    if (!e) return;
    const out = expand(this.ch.def.source?.output ?? "{}", e.raw, { quote: false });
    bump(this.ch.name, e.raw);
    // the app's own clipboard: no tool (wl-copy, xclip, pbcopy) needed
    let ok = true;
    try { cx.write_to_clipboard(out); } catch { ok = false; }
    this.dismiss();
    notify({ title: ok ? "Copied" : "Could not copy", body: out.slice(0, 120), level: ok ? "info" : "warning", timeout: 2500 });
  }

  act(name, cx) {
    const a = this.ch.def.actions?.[name];
    const e = this.current();
    if (!a || !a.command || !e) return;
    const cmd = expand(a.command, e.raw);
    const run = () => sh(cmd, this.cwd(), 600000, this.was, this.hostOnly());
    const channel = this.ch.name;
    // the full error also goes to the clipboard: a toast can't be selected
    const failed = (r) => {
      if (!r.code) return;
      const full = (r.stderr || r.stdout).trim();
      try { cx.write_to_clipboard(`${channel}: ${name} failed\n${full}`); } catch {}
      notify({ title: `${channel}: ${name} failed (copied)`, body: full.slice(-200), level: "error" });
    };
    if ((a.mode ?? "execute") === "fork") {
      // stays open: the list is read again afterwards (an action like "close" or "remove" changes it)
      cx.spawn(async (cx) => {
        try {
          failed(await run());
        } catch {}
        if (this.ch?.name === channel) this.runSource(cx, true);
      });
      return;
    }
    bump(channel, e.raw); // not for "fork" actions: those manage entries (close, remove), they aren't uses
    this.dismiss();
    run().then(failed).catch(() => {});
  }

  // the filter text changed
  edited(cx) {
    if (this.ch && this.liveCommand()) {
      // ask the command again once typing pauses; the list stays as it is meanwhile
      const q = this.query;
      cx.spawn(async (cx) => {
        await cx.sleep(50);
        if (this.closed || q !== this.query) return;
        if (this.liveRun === this.token && Date.now() - this.liveAt < LIVE_WAIT) this.liveAgain = true; // after it
        else this.runSource(cx);
      });
      return cx.notify();
    }
    if (this.ch) this.refilter(true);
    else (this.sel = 0), this.toTop(); // the channel list filters in render()
    cx.notify();
    this.schedulePreview(cx);
  }

  get query() { return this.ed.text; }
  set query(v) { this.ed.set(v); }

  // the filter is being left: keep it in the history of the channel (or of the channel list)
  remember() {
    remember(this.ch?.name ?? CHANNELS, this.query);
  }

  // by 1: an older filter from the history, -1: a newer one, and past the newest what was typed before. Typing ends
  // the stepping (key()), so the next step starts again from the newest.
  stepHistory(by, cx) {
    // without the filter that is typed now, so the first step always shows another one
    if (!this.hist) this.hist = { list: historyOf(this.ch?.name ?? CHANNELS).filter((q) => q !== this.query.trim()), i: -1, draft: this.query };
    const h = this.hist;
    const i = Math.max(-1, Math.min(h.list.length - 1, h.i + by));
    if (i === h.i) return;
    h.i = i;
    this.query = i < 0 ? h.draft : h.list[i];
    this.edited(cx);
  }

  key(e, cx) {
    const k = (e.keystroke ?? e.key ?? "").toLowerCase();
    const stop = () => (cx.stop_propagation(), cx.notify());
    if (k === "escape") return this.dismiss(), cx.stop_propagation();
    if (this.ch && k !== "enter" && this.bindings()[k]) return this.act(this.bindings()[k], cx), cx.stop_propagation();
    if (MAX_KEYS.includes(k)) return this.toggleMax(), cx.stop_propagation();
    if (k in NAV) return this.move(NAV[k], cx), cx.stop_propagation();
    // like neovim: half the visible rows (a channel's own ctrl-d, such as "delete", was taken above)
    if (k === "ctrl-d" || k === "ctrl-u") return this.move((k === "ctrl-d" ? 1 : -1) * Math.max(2, Math.floor(this.listPx / ROW / 2)), cx), cx.stop_propagation();
    if (k in HISTORY_KEYS) return this.stepHistory(HISTORY_KEYS[k], cx), cx.stop_propagation();
    if (k === "ctrl-t" && this.ch) return this.back(cx), cx.stop_propagation();
    if (k === "ctrl-s" && this.ch && sourcesOf(this.ch.def).length > 1) {
      this.switchSource((this.srcIdx + 1) % sourcesOf(this.ch.def).length, cx);
      return stop();
    }
    if ((k === "ctrl-y" || k === "ctrl-c") && this.copyError(cx)) return cx.stop_propagation();
    if (k === "ctrl-r" && this.ch) return this.runSource(cx, true), stop();
    if (k === "home" && !this.query) return this.move(-1e9, cx), cx.stop_propagation();
    if (k === "end" && !this.query) return this.move(1e9, cx), cx.stop_propagation();
    if (k === "enter") return this.press("enter", cx), cx.stop_propagation();
    // Editing the filter (lib/input.js). A key a channel binds, and the list keys above, were handled before this
    // point, so the caret and normal-mode keys never take anything from a channel. In normal mode j/k move the
    // list, as in the pickers of neovim.
    if (this.ed.mode === "normal" && !this.ed.pending && (e.key_char === "j" || e.key_char === "k") && !(e.modifiers?.control || e.modifiers?.alt)) {
      return this.move(e.key_char === "j" ? 1 : -1, cx), cx.stop_propagation();
    }
    const r = this.ed.handle(e, k, { paste: () => cx.read_from_clipboard() ?? "" });
    if (r === NONE) return;
    if (r === CHANGED) (this.hist = null), this.edited(cx);
    else cx.notify();
    cx.stop_propagation();
  }

  // ------------------------------------------------------------------------------------------------ rendering
  color(t, c, fallback) {
    if (!c) return fallback;
    return c.rgb ?? t[`ansi${c.ansi}`] ?? fallback;
  }

  segs(t, text, pos, color) {
    return segments(text, pos).map((s) => div().flex_none().whitespace_nowrap().when(!!color && !s.hit, (d) => d.text_color(color)).when(s.hit, (d) => d.text_color(t.match).font_semibold()).child(s.text));
  }

  // The status bar in front of a row (always 5px wide, so the text lines up whatever the shape)
  signBar(c, shape, on) {
    const h = on ? 20 : 16;
    if (!c) return div().flex_none().w(5).h(h);
    const col = v_flex().flex_none().w(5).h(20).items_center();
    switch (shape) {
      case "dots":
        return col.justify_center().gap(2).children([0, 1, 2].map(() => div().w(3).h(3).rounded(1).bg(c)));
      case "under":
        return col.child(div().flex_1()).child(div().w(5).h(3).rounded(1).bg(c));
      case "hollow":
        return col.justify_center().child(div().w(4).h(h).rounded(2).border_1().border_color(c));
      default:
        return col.justify_center().child(div().w(3).h(h).rounded(2).bg(c));
    }
  }

  // A badge (see `badges` at the top): a small pill, in the colour of a palette name or of a status word.
  pill(t, b) {
    const c = tone(t, b.color) ?? stateOf(t, this.ch.def.source?.states, b.color).color ?? t.dim;
    const icon = ICONS[b.icon];
    // a long text (a person's name) is cut with "…" at `max` px (default BADGE_MAX), so the pills after it stay in view
    return h_flex().flex_none().max_w(b.max || BADGE_MAX).gap(4).items_center().px(7).py(1).rounded(5).text_size(10).border_1().border_color(alpha(c, 0.45)).bg(alpha(c, 0.12)).text_color(c)
      .when(!!icon, (d) => d.child(svg(icon).size(11).text_color(c)))
      .when(!icon && !!b.icon, (d) => d.child(b.icon))
      .child(div().min_w(0).truncate().child(b.text));
  }

  // The icon of a program named by a row's `program` key, from the program table through the agents the app lists
  // (the same one its agents list draws); null when no agent runs it or the table has no icon for it.
  programIcon(t, name) {
    if (!name) return null;
    // the table is read once a second, not for every row of every redraw
    const now = Date.now();
    if (!this.progs || now - this.progsAt > 1000) {
      this.progsAt = now;
      this.progs = new Map();
      try {
        for (const a of agents()) for (const k of [a.app?.toLowerCase(), a.program?.key?.toLowerCase()]) if (k && !this.progs.has(k)) this.progs.set(k, a.program);
      } catch { /* no table: no icons */ }
    }
    const p = this.progs.get(name);
    if (!p?.icon) return null;
    return p.tint ? svg(p.icon).size(14).flex_none().text_color(t.muted ?? t.dim) : image(p.icon).w(14).h(14).flex_none();
  }

  // One row of an entry list: [status bar] [program icon] title/text [dim detail] ... [badges]. See "Row decoration" at the top.
  rowBody(t, e, pos, on) {
    const src = this.ch.def.source ?? {}, st = stateOf(t, src.states, e.status), c = st.color;
    const bar = src.color ? this.signBar(c, st.shape, on) : null;
    const slice = (from, len) => (pos ?? []).filter((p) => p >= from && p < from + len).map((p) => p - from);
    const parts = e.title
      ? [
          h_flex().flex_none().max_w(Number(src.title_max) || 420).truncate().font_semibold().children(this.segs(t, e.title, e.tAt >= 0 ? slice(e.tAt, e.title.length) : null, c)),
          ...(e.detail ? [h_flex().flex_1().min_w(0).overflow_hidden().ml(10).text_size(12).text_color(t.dim).children(this.segs(t, e.detail, e.dAt >= 0 ? slice(e.dAt, e.detail.length) : null))] : []),
        ]
      : [h_flex().flex_1().min_w(0).overflow_hidden().children(this.segs(t, e.text, pos, c))];
    const pills = e.badges.map((b) => this.pill(t, b));
    const logo = src.program ? this.programIcon(t, e.program) : null;
    return h_flex().flex_1().min_w(0).gap(6).items_center().when(!!bar, (d) => d.child(bar)).when(!!logo, (d) => d.child(logo)).children(parts).when(pills.length > 0 && !!e.title && !e.detail, (d) => d.child(div().flex_1().min_w(0))).children(pills);
  }

  channelPane(t, rows) {
    const r = rows[this.sel]?.c;
    const kb = r ? Object.entries(r.def.keybindings ?? {}) : [];
    const srcs = r ? sourcesOf(r.def) : [];
    const field = (label, body) => v_flex().gap(2).child(div().text_size(10.5).text_color(t.dim).child(label)).child(div().text_size(12).text_color(t.muted).child(body));
    return v_flex().w(300).flex_none().h(this.bodyH).p(14).gap(12).rounded(9).border_1().border_color(t.border).bg(t.background)
      .child(div().text_size(14).font_semibold().text_color(t.foreground).child(r?.name ?? ""))
      .when(!!r?.desc, (e) => e.child(div().text_size(12).text_color(t.muted).child(r.desc)))
      .when(!!r?.missing.length, (e) => e.child(div().text_size(12).text_color(t.blocked).child(`Needs ${r.missing.map((m) => (typeof m === "string" ? m : m.bin ?? m.name)).join(", ")} (not found)`)))
      .when(srcs.length > 1, (e) => e.child(field("Sources", srcs.map((s, i) => s.name || `source ${i + 1}`).join("  ·  "))))
      .when(kb.length > 0, (e) => e.child(field("Keys", kb.map(([k, v]) => `${pretty(k)}  ${String(v).replace(/^actions:/, "")}`).join("\n"))));
  }

  // Rows drawn by hand: only those in view, shifted by the scroll position (px) kept in this[key]; the wheel moves it.
  windowed(t, id, key, count, height, rowH, renderRow) {
    const total = count * rowH, maxPx = Math.max(0, total - height);
    this[key] = Math.max(0, Math.min(this[key], maxPx));
    const px = this[key], first = Math.floor(px / rowH), last = Math.min(count, first + Math.ceil(height / rowH) + 1);
    const rows = [];
    for (let i = first; i < last; i++) rows.push(renderRow(i));
    const thumb = maxPx > 0 ? Math.max(24, (height * height) / total) : 0;
    return v_flex().id(id).relative().w_full().h(height).flex_none().overflow_hidden()
      .on_scroll_wheel((e, cx) => {
        this[key] = Math.max(0, Math.min(this[key] - e.delta.y, maxPx));
        cx.notify();
      })
      // the rows stop short of the thumb (SCROLL_GUTTER), so a chosen row's tint and border never run under it
      .child(v_flex().absolute().left(0).right(SCROLL_GUTTER).top(first * rowH - px).children(rows))
      .when(thumb > 0, (d) => d.child(div().absolute().right(2).top(((height - thumb) * px) / maxPx).w(4).h(thumb).rounded(2).bg(t.border)));
  }

  channelList(t, rows) {
    this.sel = Math.min(this.sel, Math.max(0, rows.length - 1));
    if (!rows.length) return v_flex().flex_1().min_w(0).child(this.error ? this.errorBox(t) : div().p(16).text_size(12).text_color(t.dim).child(this.channels ? "No channel matches" : "Loading…"));
    return v_flex().flex_1().min_w(0).h(this.bodyH).child(this.windowed(t, "tv-channels", "scrollPx", rows.length, this.bodyH, ROW, (i) => {
      const r = rows[i], on = i === this.sel;
      return h_flex().id(`tvc-${r.c.name}`).h(ROW).flex_none().px(10).gap(10).items_center().rounded(7).overflow_hidden().cursor_pointer()
        .border_1().border_color(focusBorder(t, on)).when(on, (e) => e.bg(focusBg(t))).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => (this.sel = i, this.openChannel(r.c, cx)))
        .child(h_flex().flex_none().w(170).overflow_hidden().text_size(13).text_color(r.c.missing.length ? t.dim : t.foreground).children(this.segs(t, r.c.name, r.pos)))
        .child(h_flex().flex_1().min_w(0).h(ROW).items_center().overflow_hidden().child(div().flex_none().whitespace_nowrap().text_size(11.5).text_color(t.dim).child(String(r.c.desc).replace(/\s+/g, " ").slice(0, 160))))
        .when(r.c.custom, (e) => e.child(div().flex_none().px(6).py(1).rounded(4).text_size(10).border_1().border_color(t.border).text_color(t.dim).child(r.c.group || "custom")))
        .when(r.c.missing.length > 0, (e) => e.child(div().flex_none().px(6).py(1).rounded(4).text_size(10).text_color(t.blocked).child("missing tool")));
    }));
  }

  // heights of the list and the preview panes inside the body (GAP between them when stacked)
  split(preview, portrait) {
    const H = this.bodyH, pct = this.ch.def.ui?.preview_panel?.size ?? 50;
    if (!preview || !portrait) return { list: H, preview: H };
    const p = Math.max(0, Math.min(H - GAP, Math.round((H - GAP) * pct / 100)));
    return { list: Math.max(0, H - GAP - p), preview: p };
  }

  // The error text: click it (or press ctrl-y / ctrl-c) to copy it, as a toast or a dialog can't be selected.
  errorBox(t) {
    return v_flex().id("tv-error").p(16).gap(6).cursor_pointer().on_click((_e, cx) => this.copyError(cx))
      .child(div().text_size(12).text_color(t.blocked).child(this.error))
      .child(div().text_size(11).text_color(t.dim).child("click or ctrl-y to copy"));
  }

  copyError(cx) {
    if (!this.error) return false;
    cx.write_to_clipboard(this.error);
    notify({ title: "Error copied", body: "", level: "info", timeout: 1500 });
    return true;
  }

  // Shown whenever a source or the channel list is being read, whatever the channel: a turning arc.
  spinner(t, size = 13) {
    return svg("mods/workspace-chrome/spinner.svg").size(size).flex_none().text_color(t.dim).spin(900);
  }

  entryList(t, height) {
    const n = this.view.length;
    const mono = settings().font_family; // channels pad their columns with spaces
    return v_flex().flex_1().min_w(0).h(height).when(this.loading && n > 0 && !this.liveCommand(), (d) => d.opacity(0.55)) // not while typing in a live search: it would flicker
      .when(n === 0, (e) => e.child(this.error ? this.errorBox(t) : (this.loading ? h_flex().p(16).gap(8).items_center().text_size(12).text_color(t.dim).child(this.spinner(t)).child("Loading…") : div().p(16).text_size(12).text_color(t.dim).child(this.query ? "No match" : "Nothing to show"))))
      .when(n > 0, (e) => e.child(this.windowed(t, "tv-entries", "scrollPx", n, height, ROW, (i) => {
        const v = this.view[i], on = i === this.sel;
        return h_flex().id(`tve-${v.i}`).h(ROW).flex_none().px(10).gap(8).items_center().rounded(7).cursor_pointer().text_size(13).text_color(t.foreground).when(!!mono, (d) => d.font_family(mono))
          .border_1().border_color(focusBorder(t, on)).when(on, (d) => d.bg(focusBg(t))).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => (this.sel = i, this.press("enter", cx), cx.notify(), this.schedulePreview(cx)))
          .child(this.rowBody(t, this.entries[v.i], v.pos, on));
      })));
  }

  // A link in a preview (see TEXT_FORMATS): only web addresses, in the browser of this computer
  openLink(url) {
    if (!/^https?:\/\//i.test(url)) return;
    exec("sh", ["-c", 'if command -v xdg-open >/dev/null 2>&1; then nohup xdg-open "$1" >/dev/null 2>&1 & elif command -v open >/dev/null 2>&1; then open "$1" >/dev/null 2>&1 & fi', "sh", url]).catch(() => {});
  }

  previewPane(t, height, portrait) {
    const def = this.ch.def, e = this.current();
    const pct = def.ui?.preview_panel?.size ?? 50;
    const lines = this.preview.lines ?? [];
    const header = def.ui?.preview_panel?.header && e ? stripAnsi(expand(def.ui.preview_panel.header, e.raw, { quote: false })) : "";
    const mono = settings().font_family;
    const HEAD = 32;
    // the panel has a 1px border all round; the header is a fixed height so the lines below it can be exact
    const bodyH = Math.max(0, height - 2 - (header ? HEAD : 0));
    this.previewH = bodyH; // for previewTo
    const format = this.preview.format ?? null;
    const body = format !== null
      ? TEXT_FORMATS[format].draw(this, t, this.preview.text, bodyH)
      : this.preview.lines === null
      ? div().p(14).text_size(12).text_color(t.dim).child(this.preview.busy ? "Loading…" : "")
      : div().w_full().h(bodyH).when(this.preview.busy, (x) => x.opacity(0.45)).child(this.windowed(t, "tv-preview", "previewPx", lines.length, bodyH, LINE, (i) =>
        h_flex().h(LINE).flex_none().px(14).overflow_hidden().whitespace_nowrap()
          .children(lines[i].map((s) => div().flex_none().text_color(this.color(t, s.fg, t.foreground)).when(!!s.bg, (x) => x.bg(this.color(t, s.bg))).when(s.bold, (x) => x.font_bold()).when(s.dim, (x) => x.opacity(0.6)).child(s.text)))));
    return (portrait ? v_flex().w_full() : v_flex().w(`${pct}%`)).h(height).flex_none().min_w(0).rounded(9).border_1().border_color(t.border).bg(t.background).overflow_hidden()
      .when(!!header, (d) => d.child(h_flex().h(HEAD).flex_none().px(14).items_center().text_size(11.5).font_semibold().text_color(t.muted).truncate().border_b(1).border_color(t.border).child(header)))
      .child(div().w_full().when(!!mono && format === null, (d) => d.font_family(mono)).text_size(PREVIEW_FONT).child(body));
  }

  chip(t, label, key, hint, onClick) {
    return h_flex().id(`tvk-${label}-${key}`).flex_none().gap(6).pl(3).pr(8).py(3).rounded(6).items_center().cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_hover((over, cx) => {
        this.hint = over ? hint : "";
        cx.notify();
      })
      .on_click((_e, cx) => (this.handle.focus(), onClick(cx)))
      .child(div().min_w(20).px(5).py(1).rounded(4).bg(t.raised).text_size(11).text_color(t.accent).child(key))
      .child(div().text_size(11.5).text_color(t.muted).child(label));
  }

  footer(t) {
    const chips = [];
    if (!this.ch) {
      chips.push(this.chip(t, "open", "⏎", "Open the channel", (cx) => this.press("enter", cx)));
    } else {
      const b = this.bindings(), seen = new Set();
      const desc = (n) => this.ch.def.actions?.[n]?.description ?? n;
      const order = Object.keys(b).sort((x, y) => (x === "enter" ? -1 : y === "enter" ? 1 : 0));
      if (!b.enter) chips.push(this.chip(t, "copy", "⏎", "Copy the selected entry to the clipboard", (cx) => this.select(cx)));
      for (const k of order) {
        if (seen.has(`${k}`)) continue;
        seen.add(k);
        chips.push(this.chip(t, b[k], pretty(k), desc(b[k]), (cx) => this.act(b[k], cx)));
      }
      if (sourcesOf(this.ch.def).length > 1) chips.push(this.chip(t, "source", "^s", "Next source", (cx) => (this.switchSource((this.srcIdx + 1) % sourcesOf(this.ch.def).length, cx), cx.notify())));
      chips.push(this.chip(t, "channels", "^t", "Back to the channel list", (cx) => this.back(cx)));
    }
    chips.push(this.chip(t, this.maximized ? "restore size" : "full screen", "⌥m", "Full screen, and back to the usual size (the filter and selection stay)", () => this.toggleMax()));
    return v_flex().flex_none().gap(2)
      .child(h_flex().gap(4).flex_wrap().children(chips))
      .child(div().px(4).h(14).text_size(11).text_color(t.dim).truncate().child(this.hint));
  }

  render() {
    const t = skin(theme());
    const inChannel = !!this.ch;
    const rows = inChannel ? null : this.channelRows();
    const srcs = inChannel ? sourcesOf(this.ch.def) : [];
    const count = inChannel ? `${this.view.length}${this.view.length === this.entries.length ? "" : ` / ${this.entries.length}`}` : `${rows.length}`;
    const hasPreview = inChannel && !!this.ch.def.preview?.command;
    this.listPx = inChannel ? this.split(hasPreview, this.ch.def.ui?.layout === "portrait").list : this.bodyH;
    const portrait = this.ch?.def.ui?.layout === "portrait";

    const crumbs = h_flex().gap(8).items_center().flex_1().min_w(0)
      .child(div().id("tv-root").text_size(15).font_semibold().text_color(inChannel ? t.dim : t.foreground).when(inChannel, (d) => d.cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => this.back(cx))).child("Channels"))
      .when(inChannel, (d) => d.child(div().text_size(15).text_color(t.dim).child("›")).child(div().text_size(15).font_semibold().text_color(t.foreground).child(this.ch.name)))
      .when(inChannel && !!this.ch.desc, (d) => d.child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(this.ch.desc)));

    const tabs = srcs.length > 1 ? h_flex().gap(2).p(2).rounded(7).bg(t.raised).children(srcs.map((s, i) =>
      div().id(`tv-src-${i}`).px(10).py(3).rounded(5).text_size(11.5).cursor_pointer()
        .when(i === this.srcIdx, (d) => d.bg(t.selected).text_color(t.foreground).font_semibold()).when(i !== this.srcIdx, (d) => d.text_color(t.dim))
        .on_click((_e, cx) => { this.switchSource(i, cx); this.handle.focus(); cx.notify(); })
        .child(s.name || `${i + 1}`))) : null;

    const body = !inChannel
      ? h_flex().gap(10).flex_1().min_h(0).child(this.channelList(t, rows)).child(this.channelPane(t, rows))
      : (portrait ? v_flex() : h_flex()).gap(GAP).flex_1().min_h(0).child(this.entryList(t, this.split(hasPreview, portrait).list)).when(hasPreview, (d) => d.child(this.previewPane(t, this.split(true, portrait).preview, portrait)));

    return v_flex().id("tv").track_focus(this.handle).w_full().when(this.maximized, (d) => d.h_full()).when(!this.maximized, (d) => d.h(POPUP_H)).bg(t.popover).text_size(13).px(18).pt(18).pb(8).gap(10)
      .on_key_down((e, cx) => this.key(e, cx))
      .child(h_flex().flex_none().gap(10).items_center().child(crumbs).child(tabs ?? div())
        // a fixed slot, so the spinner replacing the count doesn't move the source tabs next to it
        .child(h_flex().flex_none().min_w(84).justify_end().whitespace_nowrap().gap(6).items_center().text_size(11).text_color(t.dim)
          .children(this.loading && (!this.liveCommand() || !this.entries.length) ? [this.spinner(t, 12), div().child("loading…")] : [div().child(count)]))
        .child(div().id("tv-max").flex_none().p(4).rounded(5).cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => this.toggleMax())
          .child(svg(this.maximized ? "mods/tv/minimize.svg" : "mods/tv/maximize.svg").size(14).text_color(t.dim)))
        .child(div().id("tv-esc").flex_none().px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.dismiss()).child("Esc")))
      // the filter, its hint and the list close together (a smaller gap than between the other rows)
      .child(v_flex().flex_1().min_h(0).gap(4)
      .child(h_flex().flex_none().h(36).px(10).gap(8).items_center().rounded(9).border_1().border_color(t.accent).bg(t.background)
        .child(svg("mods/workspace-chrome/search.svg").size(15).text_color(t.dim))
        .child(h_flex().flex_1().min_w(0).h_full().items_center().overflow_hidden().whitespace_nowrap().text_size(12.8)
          .children(fieldLine(t, this.ed, { placeholder: "Type to filter…" }))))
      // always visible, under the input: what the filter understands (`[ui] filter_help` of a channel replaces it)
      .child(h_flex().flex_none().h(16).px(10).items_start().overflow_hidden().whitespace_nowrap().text_size(11).text_color(t.dim).child(this.ch?.def.ui?.filter_help ?? FILTER_HELP))
      .child(div().id("tv-body").flex_1().min_h(0).w_full()
        .on_size_change((size, cx) => {
          const h = Math.round(size.height / settings().zoom), w = Math.round(size.width / settings().zoom);
          this.bodyW = w;
          if (h !== this.bodyH) (this.bodyH = h), cx.notify();
        })
        .child(body.size_full())))
      .child(this.footer(t));
  }
}
