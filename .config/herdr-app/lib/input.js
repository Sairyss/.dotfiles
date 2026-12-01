// Text editing for a field that draws itself: the state and the key handling of a text with a caret and an optional
// vim normal mode. No drawing and no host calls (the clipboard comes in as a callback); `textbox.js` draws it. A mod
// imports `./shared-input.js`, the copy that `bin/herdr-app-libs sync` puts in its folder (see lib/README.md).
// Used where a field has to see every key itself, so that the keys of the caller keep their meaning: the native
// `Input`/`Textarea` widgets keep ctrl-a and the like for editing, and take plain keys before a handler sees them.
//
//   this.ed = new LineEditor();                     // one line (a filter); TextEditor({ multiline: true }) for a box
//   const r = this.ed.handle(e, k, { paste: () => cx.read_from_clipboard() ?? "" });
//   // r: HANDLED (key used, text unchanged), CHANGED (text changed) or NONE (not ours: the caller goes on)
//   this.ed.text, this.ed.caret(), this.ed.mode     // "insert" (a bar at caret()) or "normal" (a block)
//
// `k` is the lowercase key spec as the app reports it ("left", "ctrl-w", "x"); `e` is the key event (key_char and
// modifiers are read from it). Call it after the keys of your own (list movement, bindings, esc, enter) so that those
// keep priority. enter is never ours: a line has no use for it, and in a box the caller decides between "send" and
// "new line" (shift-enter inserts one).
//
// Insert mode: left/right, up/down (box), home/end (ctrl-a/ctrl-e) of the line, ctrl/alt-left/right by word,
// backspace, delete, ctrl-w/ctrl-backspace/alt-backspace (back to the last blank), ctrl-delete/alt-d (word after),
// ctrl-u (a line: all; a box: the line before the caret), ctrl-v and shift-insert (paste; a line takes the first line
// of the text). `normalKey` (default ctrl-q: esc is for the caller, it closes the popup) toggles normal mode.
// Normal mode: h l j k 0 ^ $ w e b W E B and the arrows; i a I A o O (insert); x X s S D C; r{c}; p P; u (undo of
// normal-mode changes, not of text typed in insert mode); operators d c y with those motions, doubled (dd cc yy:
// the line, in a line the whole text), or with the text objects iw aw iW aW, quotes " ' `, and ( [ { < (i or a).
// cw acts like ce, as in vim; dj/dk/yj/... work on whole lines. No counts, no `.`. Yanks go to a register of the
// field (p uses it; with an empty one, the clipboard). Unknown printable keys are swallowed, so that they don't
// type into the field.

export const NONE = 0, HANDLED = 1, CHANGED = 2;

const WORD = /[\p{L}\p{N}_]/u;
// class of a character for word motions: 0 blank (a line break too), 1 word (or any non-blank for the big-word
// motions), 2 punctuation
const cls = (c, big) => (c === undefined || /\s/.test(c) ? 0 : big || WORD.test(c) ? 1 : 2);
const PAIRS = { "(": ["(", ")"], ")": ["(", ")"], b: ["(", ")"], "[": ["[", "]"], "]": ["[", "]"], "{": ["{", "}"], "}": ["{", "}"], B: ["{", "}"], "<": ["<", ">"], ">": ["<", ">"] };
// start and end (index of the line break, or the length) of the line that index i is in
const ls = (c, i) => { while (i > 0 && c[i - 1] !== "\n") i--; return i; };
const le = (c, i) => { while (i < c.length && c[i] !== "\n") i++; return i; };

export class TextEditor {
  constructor({ normalKey = "ctrl-q", multiline = false } = {}) {
    this.normalKey = normalKey;
    this.multiline = multiline;
    this.reset();
    this.reg = ""; // the register: what y/d/c took, for p
    this.regLine = false; // ... and whether it is whole lines
  }

  // empty field, insert mode
  reset() {
    this.text = "";
    this.cur = Infinity; // clamped by caret()
    this.mode = "insert";
    this.pending = ""; // a normal-mode command that waits for its next key ("d", "di", "r")
    this.undo = [];
  }

  // replace the text from outside (a reset of the filter); the caret goes to the end
  set(text) {
    this.text = text;
    this.cur = Infinity;
    this.pending = "";
  }

  // The caret, kept inside the text; in normal mode on a character (the last of its line), not after it
  caret() {
    const c = [...this.text], at = Math.min(this.cur, c.length);
    if (this.mode !== "normal") return at;
    const s = ls(c, at), e = le(c, at);
    return at >= e && e > s ? e - 1 : at;
  }

  // ---- helpers
  snapshot() {
    this.undo.push({ text: this.text, cur: this.caret() });
    if (this.undo.length > 100) this.undo.shift();
  }

  splice(from, to, ins = "") {
    const c = [...this.text];
    this.text = [...c.slice(0, from), ...ins, ...c.slice(to)].join("");
    this.cur = from + [...ins].length;
  }

  // bounds [s, e) of what a word step may cross: the line for a text object, anything for a motion
  wordStart(c, at, big, s = 0) {
    let i = at;
    while (i > s && cls(c[i - 1], big) === 0) i--;
    const k = cls(c[i - 1], big);
    while (i > s && k && cls(c[i - 1], big) === k) i--;
    return i;
  }

  wordEnd(c, at, big, e = c.length) {
    let i = at;
    while (i < e && cls(c[i], big) === 0) i++;
    const k = cls(c[i], big);
    while (i < e && k && cls(c[i], big) === k) i++;
    return i;
  }

  // index of the last character of the word the caret is in, else of the next word
  endOfWord(c, at, big) {
    let i = at + 1;
    while (i < c.length && cls(c[i], big) === 0) i++;
    const k = cls(c[i], big);
    while (i + 1 < c.length && k && cls(c[i + 1], big) === k) i++;
    return Math.min(i, Math.max(0, c.length - 1));
  }

  // the index on the line `dir` away from the caret's, in the same column; null when there is no such line
  vertical(c, at, dir) {
    // the column the caret was sent to by the last vertical move, while it is still where that left it
    const s = ls(c, at), col = this.wantAt === Math.min(this.cur, c.length) ? this.want : at - s;
    let to = null;
    if (dir < 0) {
      if (s === 0) return null;
      const ps = ls(c, s - 1);
      to = ps + Math.min(col, s - 1 - ps);
    } else {
      const e = le(c, at);
      if (e >= c.length) return null;
      const ne = le(c, e + 1);
      to = e + 1 + Math.min(col, ne - e - 1);
    }
    this.want = col;
    this.wantAt = to;
    return to;
  }

  // vim's motions: { to, incl, line } (incl: the character at `to` is part of an operator's range; line: an
  // operator takes whole lines), or null
  motion(ch, op) {
    const c = [...this.text], at = this.caret(), s = ls(c, at), e = le(c, at);
    const big = ch === "W" || ch === "E" || ch === "B";
    switch (ch) {
      case "h": case "left": case "backspace": return { to: Math.max(s, at - 1) };
      case "l": case "right": return { to: Math.min(e, at + 1) };
      case "0": case "home": return { to: s };
      case "^": { let i = s; while (i < e && /\s/.test(c[i])) i++; return { to: i }; }
      case "$": case "end": return { to: Math.max(s, e - 1), incl: true };
      case "j": case "down": case "k": case "up": {
        if (!this.multiline) return null;
        const to = this.vertical(c, at, ch === "j" || ch === "down" ? 1 : -1);
        return to === null ? null : { to, line: true };
      }
      case "w": case "W": {
        if (op && at >= e) return { to: at }; // on an empty line: nothing, it doesn't join the next one
        if (op === "c" && cls(c[at], big) !== 0) return { to: this.wordEnd(c, at, big) - 1, incl: true }; // cw = ce
        let i = at;
        const k = cls(c[i], big);
        while (i < c.length && k && cls(c[i], big) === k) i++;
        while (i < c.length && cls(c[i], big) === 0) i++;
        // an operator stops at the end of the line, it doesn't join the next one
        return { to: op ? (i > e && at < e ? e : i) : Math.min(i, Math.max(0, c.length - 1)) };
      }
      case "e": case "E": return { to: this.endOfWord(c, at, big), incl: true };
      case "b": case "B": return { to: this.wordStart(c, at, big) };
    }
    return null;
  }

  // range [from, to) of a text object around the caret (inside its line for words and quotes), or null
  object(kind, ch) {
    const c = [...this.text], at = this.caret(), around = kind === "a";
    const s = ls(c, at), e = le(c, at);
    if (ch === "w" || ch === "W") {
      const big = ch === "W";
      if (at >= e) return null;
      let from = at, to = at;
      const k = cls(c[at], big);
      while (from > s && cls(c[from - 1], big) === k) from--;
      while (to < e && cls(c[to], big) === k) to++;
      if (around) {
        // `aw`: the trailing blanks, else the ones before it (for a blank under the caret: the next word too)
        if (k === 0) to = this.wordEnd(c, to, big, e);
        else if (to < e && cls(c[to], big) === 0) while (to < e && cls(c[to], big) === 0) to++;
        else while (from > s && cls(c[from - 1], big) === 0) from--;
      }
      return [from, to];
    }
    let open = ch, close = ch;
    if (PAIRS[ch]) [open, close] = PAIRS[ch];
    else if (!`"'\``.includes(ch)) return null;
    let a = -1, b = -1;
    if (open === close) {
      // quotes: the pair of the line that the caret is in or before
      const marks = [];
      for (let i = s; i < e; i++) if (c[i] === open) marks.push(i);
      for (let i = 0; i + 1 < marks.length; i += 2) if (at <= marks[i + 1]) { a = marks[i]; b = marks[i + 1]; break; }
    } else {
      let depth = 0;
      for (let i = at; i >= 0; i--) {
        if (c[i] === close && i !== at) depth++;
        else if (c[i] === open) { if (depth === 0) { a = i; break; } depth--; }
      }
      if (a >= 0) {
        depth = 0;
        for (let i = a + 1; i < c.length; i++) {
          if (c[i] === open) depth++;
          else if (c[i] === close) { if (depth === 0) { b = i; break; } depth--; }
        }
      }
    }
    if (a < 0 || b < 0) return null;
    return around ? [a, b + 1] : [a + 1, b];
  }

  // Run operator `op` (d, c, y) on [from, to). `lines`: whole lines, from the one `from` is in to the one `to` is in
  // (a line field has one: the whole text).
  apply(op, from, to, lines = false) {
    const c = [...this.text];
    from = Math.max(0, Math.min(from, to));
    to = Math.min(c.length, Math.max(from, to));
    this.pending = "";
    if (lines) {
      from = ls(c, from);
      to = le(c, to);
      this.reg = c.slice(from, to).join("");
      this.regLine = this.multiline;
      if (op === "y") return HANDLED; // the caret stays
      this.snapshot();
      if (op === "c" || !this.multiline) this.splice(from, to); // cc: the line stays, empty
      else if (to < c.length) this.splice(from, to + 1); // dd: the line and its break
      else this.splice(Math.max(0, from - 1), to); // the last line: the break before it
      if (op === "d") this.cur = ls([...this.text], Math.min(this.cur, [...this.text].length)); // to the start of the line
      if (op === "c") this.mode = "insert";
      return CHANGED;
    }
    if (to > from) (this.reg = c.slice(from, to).join("")), (this.regLine = false); // an empty range keeps the last yank
    if (op === "y") {
      this.cur = from;
      return HANDLED;
    }
    this.snapshot();
    this.splice(from, to);
    if (op === "c") this.mode = "insert";
    return CHANGED;
  }

  enterInsert(at) {
    this.snapshot();
    this.cur = at;
    this.mode = "insert";
    this.pending = "";
    return HANDLED;
  }

  // text for a paste from the clipboard: a line takes the first line, a box all of it
  clip(io) {
    const text = (io.paste?.() ?? "").replace(/\r\n?/g, "\n");
    return this.multiline ? text.replace(/\n+$/, "") : text.split("\n")[0].replace(/\s+$/, "");
  }

  // ---- keys
  // io.paste(): the clipboard's text. Returns NONE, HANDLED or CHANGED.
  handle(e, k, io = {}) {
    const m = e.modifiers ?? {};
    const plain = !m.control && !m.alt && !m.platform;
    const ch = plain && e.key_char?.length >= 1 && e.key_char >= " " ? e.key_char : "";
    if (k === this.normalKey) {
      this.pending = "";
      if (this.mode === "normal") return this.enterInsert(this.caret()); // the key toggles
      const at = this.caret();
      this.mode = "normal";
      this.cur = at > ls([...this.text], at) ? at - 1 : at; // stays on its line
      return HANDLED;
    }
    return this.mode === "normal" ? this.normal(k, ch, io) : this.insert(k, ch, m, io);
  }

  insert(k, ch, m, io) {
    const c = [...this.text], at = this.caret(), s = ls(c, at), e = le(c, at);
    const put = (ins, from = at, to = at) => (this.splice(from, to, ins), CHANGED);
    const go = (n) => ((this.cur = Math.max(0, Math.min(c.length, n))), HANDLED);
    switch (k) {
      case "left": return go(at - 1);
      case "right": return go(at + 1);
      case "up": case "down": {
        const to = this.multiline ? this.vertical(c, at, k === "up" ? -1 : 1) : null;
        return to === null ? NONE : go(to);
      }
      case "home": case "ctrl-a": return go(s);
      case "end": case "ctrl-e": return go(e);
      case "ctrl-left": case "alt-left": return go(this.wordStart(c, at));
      case "ctrl-right": case "alt-right": return go(this.wordEnd(c, at));
      case "backspace": return at ? put("", at - 1, at) : HANDLED;
      case "delete": return at < c.length ? put("", at, at + 1) : HANDLED;
      case "ctrl-backspace": case "ctrl-w": case "alt-backspace": return put("", this.wordStart(c, at, true), at); // by blanks, as in a shell
      case "ctrl-delete": case "alt-d": return put("", at, this.wordEnd(c, at));
      case "ctrl-u": return this.multiline ? (at > s ? put("", s, at) : HANDLED) : this.text ? (this.text = "", this.cur = 0, CHANGED) : HANDLED;
      case "shift-enter": return this.multiline ? put("\n") : NONE;
      case "ctrl-v": case "shift-insert": case "ctrl-shift-v": {
        const text = this.clip(io);
        return text ? put(text) : HANDLED;
      }
    }
    if (k === "enter" && m.shift && this.multiline) return put("\n");
    return ch ? put(ch) : NONE;
  }

  normal(k, ch, io) {
    const c = [...this.text], at = this.caret(), p = this.pending, s = ls(c, at), e = le(c, at);
    const key = ch || k;
    if (k === "ctrl-u" && !this.multiline) return this.text ? (this.snapshot(), this.text = "", this.cur = 0, CHANGED) : HANDLED;
    if (p === "r") {
      this.pending = "";
      if (!ch || at >= e) return HANDLED;
      this.snapshot();
      this.splice(at, at + 1, ch);
      this.cur = at;
      return CHANGED;
    }
    if (p) {
      const op = p[0];
      if (p.length === 2) {
        this.pending = "";
        const r = ch && this.object(p[1], ch);
        return r ? this.apply(op, r[0], r[1]) : HANDLED;
      }
      if (ch === op) return this.apply(op, at, at, true); // dd cc yy
      if (ch === "i" || ch === "a") return (this.pending = op + ch, HANDLED);
      const mo = this.motion(key, op);
      this.pending = "";
      if (!mo) return HANDLED;
      if (mo.line) return this.apply(op, Math.min(at, mo.to), Math.max(at, mo.to), true);
      return mo.to < at ? this.apply(op, mo.to, at) : this.apply(op, at, mo.to + (mo.incl ? 1 : 0));
    }
    const mo = this.motion(key);
    if (mo) return ((this.cur = mo.to), HANDLED);
    switch (key) {
      case "d": case "c": case "y": return (this.pending = key, HANDLED);
      case "r": return (this.pending = "r", HANDLED);
      case "i": return this.enterInsert(at);
      case "a": return this.enterInsert(Math.min(e, at + 1));
      case "I": { let i = s; while (i < e && /\s/.test(c[i])) i++; return this.enterInsert(i); }
      case "A": return this.enterInsert(e);
      case "o": case "O": {
        if (!this.multiline) return this.enterInsert(c.length);
        this.snapshot();
        const pos = key === "o" ? e : s;
        this.splice(pos, pos, "\n");
        this.cur = key === "o" ? pos + 1 : pos;
        this.mode = "insert";
        return CHANGED;
      }
      case "x": case "delete": return at < e ? this.apply("d", at, at + 1) : HANDLED;
      case "X": return at > s ? this.apply("d", at - 1, at) : HANDLED;
      case "s": return at < e ? this.apply("c", at, at + 1) : this.enterInsert(at);
      case "S": return this.apply("c", at, at, true);
      case "D": return this.apply("d", at, e);
      case "C": return this.apply("c", at, e);
      case "p": case "P": {
        let text = this.reg, lines = this.regLine;
        if (!text && !lines) {
          text = this.clip(io);
          lines = this.multiline && text.includes("\n");
        }
        if (!text && !lines) return HANDLED; // (an empty line yanked is a register too)
        this.snapshot();
        if (lines) {
          // whole lines go below (p) or above (P) the caret's line
          if (key === "p") (this.splice(e, e, "\n" + text), (this.cur = e + 1));
          else (this.splice(s, s, text + "\n"), (this.cur = s));
          return CHANGED;
        }
        const pos = key === "p" && at < e ? at + 1 : at;
        this.splice(pos, pos, text);
        this.cur = pos + [...text].length - 1;
        return CHANGED;
      }
      case "u": {
        const u = this.undo.pop();
        if (!u) return HANDLED;
        this.text = u.text;
        this.cur = u.cur;
        return CHANGED;
      }
    }
    return ch ? HANDLED : NONE; // a printable key without a meaning here: swallowed
  }
}

// One line: a filter field
export class LineEditor extends TextEditor {
  constructor(opts = {}) {
    super({ ...opts, multiline: false });
  }
}
