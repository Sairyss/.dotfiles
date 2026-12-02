// Vim-style copy mode (tmux-like) driven by the app's native terminal selection: the cursor is a one-cell
// selection and a range is the pane's own highlight, so fonts, colours and wide characters stay right and
// copying is the app's `terminal.copy` (no clipboard tool). Opened with `mod.open:copy-mode` (prefix
// shift-y, keys.json). One file, as upstream (it shares nothing with the other mods): the screen text model, the key
// table, then the mod. `c` publishes a capture for other mods: the contract is "Capture API", above the mod.
// Adapted from github.com/willfish/herdr-copy-mode (MIT, Copyright (c) 2026 William Fish). Changes: key table
// written by hand (no Rust step), `y` with nothing selected copies the row, and the mod waits for the focused
// terminal when it is opened from the prefix popup (the app reports no focus while a popup has the keyboard).
import { View, div } from "gpui-kit";
import { closeOverlay, focused, hc, nextCommand, notify, panes, props, run, shared, setShared, terminals } from "herdr";

// ---- screen text model (from willfish/herdr-copy-mode, MIT) ----
// Adapted from github.com/willfish/herdr-copy-mode (MIT, Copyright (c) 2026 William Fish): the
// rendered-text model (cells, words, URLs, agent resume commands, indent blocks, braces). Unchanged.
// hc's plain-text read joins soft wraps and drops trailing empty rows.
const separators = "!\"#$%&'()*+,-./:;<=>?@[\\]^`{|}~";
const space = /^\p{White_Space}$/u;
const mark = /^\p{Mark}$/u;
const emoji = /^\p{Emoji_Presentation}$/u;
const sessionArg = String.raw`(?!-)[A-Za-z0-9_./~-]{8,}`;
// The command can have any row prefix/label; only its own span is selected.
const agentCommand = new RegExp(
  String.raw`(?:claude\s+--resume\s+|agy\s+--conversation=|pi\s+--session\s+|opencode\s+-s\s+|codex\s+resume\s+|omp\s+--resume\s+)` +
  String.raw`(?:${sessionArg}|<${sessionArg}>|"${sessionArg}"|'${sessionArg}')(?!\S)`,
  "gu",
);
function* resumeCommands(line) {
  for (const match of line.matchAll(agentCommand)) {
    if (match.index > 0 && /[\p{L}\p{N}_]/u.test(line[match.index - 1])) continue;
    yield { index: match.index, length: match[0].length };
  }
}

function* urlMatches(line) {
  const host = /^(?:https?:\/\/|(?=www\.))([a-z\d]+(?:-+[a-z\d]+)*(?:\.[a-z\d]+(?:-+[a-z\d]+)*)*)(?::\d+)?(?=[/?#]|$)/i;
  for (const match of line.matchAll(/(?:^|[^\p{L}\p{N}_@./-])((?:https?:\/\/|www\.)[^\s<>"'`[\]{}]+)/giu)) {
    const raw = match[1];
    let balance = 0;
    for (const ch of raw) {
      if (ch === "(") balance++;
      if (ch === ")") balance--;
    }
    let length = raw.length;
    while (length && (/[.,;:!?]/.test(raw[length - 1]) || (raw[length - 1] === ")" && balance < 0))) {
      if (raw[--length] === ")") balance++;
    }
    const value = raw.slice(0, length);
    const authority = host.exec(value);
    if (authority && (!/^www\./i.test(value) || authority[1].includes("."))) {
      yield { index: match.index + match[0].length - raw.length, length };
    }
  }
}

function width(ch) {
  const n = ch.codePointAt(0);
  return emoji.test(ch) || (n >= 0x1100 && (
    n <= 0x115f || n === 0x2329 || n === 0x232a ||
    (n >= 0x2e80 && n <= 0xa4cf && n !== 0x303f) ||
    (n >= 0xac00 && n <= 0xd7a3) || (n >= 0xf900 && n <= 0xfaff) ||
    (n >= 0xfe10 && n <= 0xfe19) || (n >= 0xfe30 && n <= 0xfe6f) ||
    (n >= 0xff01 && n <= 0xff60) || (n >= 0xffe0 && n <= 0xffe6) ||
    (n >= 0x20000 && n <= 0x3fffd)
  )) ? 2 : 1;
}

function cells(text) {
  const result = [];
  let join = false;
  let regional = false;
  let index = 0;
  for (const ch of text) {
    const offset = index;
    index += ch.length;
    const n = ch.codePointAt(0);
    const flag = n >= 0x1f1e6 && n <= 0x1f1ff;
    const prev = result.at(-1);
    if (prev && (join || mark.test(ch) || ch === "\u200d" ||
        (n >= 0x1f3fb && n <= 0x1f3ff) || (n >= 0xe0020 && n <= 0xe007f) ||
        (regional && flag))) {
      if (join || ch === "\ufe0f" || ch === "\u20e3") prev.width = Math.max(prev.width, width(ch), 2);
      join = ch === "\u200d";
      regional = false;
      continue;
    }
    result.push({ index: offset, width: width(ch), kind: space.test(ch) ? 0 : separators.includes(ch) ? 1 : 2 });
    join = false;
    regional = flag;
  }
  return result;
}

function terminalText(text, cols, total, bounds) {
  const rows = [];
  const streams = [];
  const indents = [];
  for (const line of text.split("\n")) {
    const cellsInLine = [];
    const firstRow = rows.length;
    const indent = /^ */.exec(line)[0].length;
    let row = [];
    rows.push(row);
    indents.push(indent);
    let col = 0;
    for (const cell of cells(line)) {
      if (col + cell.width > cols) {
        row = [];
        rows.push(row);
        indents.push(indent);
        col = 0;
      }
      const point = { row: rows.length - 1, col, ...cell };
      row.push(point);
      cellsInLine.push(point);
      col += cell.width;
    }
    streams.push({ line, cells: cellsInLine, firstRow, lastRow: rows.length - 1 });
  }
  const first = bounds.first ?? bounds.last + 1 - rows.length;
  const physicalRow = (row) => row < Math.max(0, first) || row >= total ? null
    : rows[row - first] ?? [];
  const rank = (point) => point.row * cols + point.col;
  const cursorRank = (at, row) => {
    const current = row?.find(({ col, width }) => at.col >= col && at.col < col + width);
    return rank(current ? { row: at.row, col: current.col } : at);
  };
  const point = (cell) => ({ row: cell.row + first, col: cell.col });
  const wholeRows = (start, end) => ({ start: { row: start, col: 0 }, end: { row: end, col: cols - 1 } });
  const retained = ({ start, end }) => start.row >= 0 && end.row < total;

  function* ranges(key) {
    if (key === "a{" || key === "i{") {
      const stack = [];
      let previous = null;
      for (const { line, cells } of streams) {
        for (const cell of cells) {
          const top = stack.at(-1);
          if (top && !top.inner) top.inner = cell;
          const ch = line[cell.index];
          if (ch === "{") stack.push({ outer: cell, inner: null });
          if (ch === "}" && top) {
            stack.pop();
            const start = point(top.outer);
            const end = point(cell);
            const selection = key === "a{" ? { start, end }
              : top.inner === cell ? null : { start: point(top.inner), end: point(previous) };
            yield { start, end, selection };
          }
          previous = cell;
        }
      }
      return;
    }
    for (const { line, firstRow, lastRow, cells } of streams) {
      const innerFirst = cells.find(({ kind }) => kind);
      if (key === "il" && innerFirst) {
        yield { start: point(innerFirst), end: point(cells.findLast(({ kind }) => kind)) };
      } else if (key === "al" && cells.length) {
        yield wholeRows(first + firstRow, first + lastRow);
      } else if (key === "aa") {
        let i = 0;
        for (const { index, length } of resumeCommands(line)) {
          while (i < cells.length && cells[i].index < index) i++;
          if (cells[i]?.index !== index) continue;
          const start = point(cells[i]);
          const endIndex = index + length;
          while (i + 1 < cells.length && cells[i + 1].index < endIndex) i++;
          yield { start, end: point(cells[i]) };
        }
      } else if (key === "au") {
        let i = 0;
        for (const { index, length } of urlMatches(line)) {
          while (i < cells.length && cells[i].index < index) i++;
          if (cells[i]?.index !== index) continue;
          const start = point(cells[i]);
          while (i + 1 < cells.length && cells[i + 1].index < index + length) i++;
          yield { start, end: point(cells[i]) };
        }
      }
    }
  }

  function indentation(at) {
    const min = Math.max(first, 0);
    const max = Math.min(first + rows.length, total) - 1;
    const blank = (row) => rows[row - first].every(({ kind }) => !kind);
    let row = Math.max(min, at.row);
    while (row <= max && blank(row)) row++;
    if (row > max) return null;
    const level = indents[row - first];
    const belongs = (n) => blank(n) || indents[n - first] >= level;
    let start = row;
    let end = row;
    while (start > min && belongs(start - 1)) start--;
    while (end < max && belongs(end + 1)) end++;
    return wholeRows(start, end);
  }

  function spans(big) {
    const result = [];
    for (const { cells: stream } of streams) {
      let run;
      for (const cell of stream) {
        const kind = big && cell.kind ? 1 : cell.kind;
        if (!kind) {
          run = null;
          continue;
        }
        const at = point(cell);
        if (run?.kind !== kind) {
          run = { kind, start: at, end: at };
          result.push(run);
        } else {
          run.end = at;
        }
      }
    }
    return result.filter(({ start }) => start.row >= 0);
  }

  const words = spans(false);
  const bigWords = spans(true);

  return {
    row: physicalRow,
    object(at, key) {
      if (key === "ii") return indentation(at);
      if (key === "il" || key === "al") {
        // These line objects are current-line objects and never seek ahead.
        for (const range of ranges(key)) {
          if (at.row >= range.start.row && at.row <= range.end.row) return range;
        }
        return null;
      }
      const pos = cursorRank(at, physicalRow(at.row));
      let containing;
      let next;
      for (const range of ranges(key)) {
        if (!retained(range)) continue;
        const start = rank(range.start);
        if (start <= pos && rank(range.end) >= pos) {
          // Nested braces prefer the innermost enclosing pair.
          if (!containing || start > rank(containing.start)) containing = range;
        } else if (start > pos && (!next || start < rank(next.start))) {
          next = range;
        }
      }
      const found = containing ?? next;
      if (!found) return null;
      return Object.hasOwn(found, "selection") ? found.selection : found;
    },
    motion(at, key) {
      const row = physicalRow(at.row);
      if (!row) return null;
      if (key === "^") return { row: at.row, col: row.find(({ kind }) => kind)?.col ?? 0 };
      if (key === "$") return { row: at.row, col: row.at(-1)?.col ?? 0 };
      if (key === "{" || key === "}") {
        const step = key === "{" ? -1 : 1;
        for (let i = 1; i < 1000; i++) {
          const next = physicalRow(at.row + i * step);
          if (!next) break;
          if (next.every(({ kind }) => !kind)) return { row: at.row + i * step, col: 0 };
        }
        return null;
      }

      const pos = cursorRank(at, row);
      const word = key === key.toUpperCase() ? bigWords : words;
      switch (key.toLowerCase()) {
        case "w":
          return word.find(({ start }) => rank(start) > pos)?.start ?? null;
        case "b":
          return word.findLast(({ start }) => rank(start) < pos)?.start ?? null;
        case "e":
          // A wide cell ends at its lead column for motion purposes.
          return word.find(({ end }) => rank(end) > pos)?.end ?? null;
      }
    },
  };
}

// ---- key table ----
// Key table: mode -> key -> [next mode, action, argument]. Modes: move (no selection, the cursor is a
// one-cell selection), visual (characters), line (whole rows). main.js runs the action; "text" actions
// need a snapshot of the screen text (words, line ends, blank rows), "move" ones are plain cell maths.
// Add a key here, not in main.js. (The structure follows willfish/herdr-copy-mode, MIT.)

const MOTION_KEYS = {
  h: ["move", "left"], j: ["move", "down"], k: ["move", "up"], l: ["move", "right"],
  left: ["move", "left"], down: ["move", "down"], up: ["move", "up"], right: ["move", "right"],
  pageup: ["move", "page_up"], pagedown: ["move", "page_down"],
  "ctrl-b": ["move", "page_up"], "ctrl-f": ["move", "page_down"],
  "ctrl-u": ["move", "half_up"], "ctrl-d": ["move", "half_down"],
  0: ["move", "line_start"], home: ["move", "line_start"],
  $: ["text", "$"], end: ["text", "$"], "^": ["text", "^"],
  g: ["move", "home"], G: ["move", "end"],
  "{": ["text", "{"], "}": ["text", "}"],
  w: ["text", "w"], b: ["text", "b"], e: ["text", "e"],
  W: ["text", "W"], B: ["text", "B"], E: ["text", "E"],
};

const OBJECT_KEYS = ["au", "aa", "ii", "al", "il", "i{", "a{"];

/** @param {string} mode */
function table(mode) {
  /** @type {Record<string, string[]>} */
  const t = {};
  for (const [key, [action, arg]] of Object.entries(MOTION_KEYS)) t[key] = [mode, action, arg];
  Object.assign(t, {
    v: ["visual", "anchor", ""],
    space: ["visual", "anchor", ""],
    V: ["line", "anchor_line", ""],
    q: [mode, "cancel", ""],
    escape: [mode, "cancel", ""],
    "/": [mode, "search", ""],
  });
  // c: hand the selection (or, with none, the row) to whoever consumes captures: see "Capture API" at the top.
  t.c = [mode, "comment", ""];
  if (mode === "move") {
    // Nothing selected: y copies the row under the cursor, enter just leaves.
    t.y = ["move", "yank_line", ""];
    t.enter = ["move", "cancel", ""];
  } else {
    t.y = [mode, "yank", ""];
    t.enter = [mode, "yank", ""];
    t.a = [mode, "prefix", "a"];
    t.i = [mode, "prefix", "i"];
    // An object always leaves characterwise visual mode, whatever mode it was typed in.
    for (const key of OBJECT_KEYS) t[key] = ["visual", "object", key];
  }
  return t;
}

const transitions = { move: table("move"), visual: table("visual"), line: table("line") };

// ---- the mod ----

// Capture API (for mods that annotate or collect terminal text; the review mod is the one we have):
//   `c` in copy mode (a selection, whole rows in V mode, else the row under the cursor) leaves copy mode and
//   sets shared("copy-mode.capture") to { v: 1, id, at, kind: "selection" | "lines", text, range: {start, end}
//   (absolute rows/cols, inclusive), terminal, machine (null: here), cwd, title, program, branch }.
//   `id` is unique and grows; a consumer remembers the last id it handled (it must not use the value twice) and
//   sets the key to null once it has taken it, so the text does not stay in the app's saved state.
//   A consumer names its layout block in shared("copy-mode.consumer"); copy mode shows that block after a capture,
//   because a mod only starts once its block is shown. Nothing else is shared: copy mode knows nothing about
//   comments, agents or storage, nor which mod takes the capture.
const CAPTURE_KEY = "copy-mode.capture";
const CONSUMER_KEY = "copy-mode.consumer";
let captures = 0;

const MAX_HISTORY_ROWS = 1000;
const shifted = { "4": "$", "6": "^", "[": "{", "]": "}" };
let session = 0;

function keyName({ key, key_char, modifiers }) {
  if (modifiers.alt || modifiers.platform) return null;
  if (modifiers.control) return modifiers.shift ? null : `ctrl-${key}`;
  if (key === "space" || key_char === " ") return "space";
  const ch = key_char || key;
  return modifiers.shift && ch.length === 1 ? shifted[ch] ?? ch.toUpperCase() : ch;
}

function sameCell(a, b) {
  return a?.row === b.row && a.col === b.col;
}

const clamp = (n, min, max) => Math.max(min, Math.min(n, max));
const sameGeometry = (a, b) => a.cols === b.cols && a.height === b.height && a.primary === b.primary;

export default class CopyMode extends View {
  init(_props, cx) {
    const overlay = props()?.overlay;
    if (!overlay) return; // `herdr-app check` loads without an overlay.
    this.overlay = overlay;
    this.mode = "move";
    // From the prefix popup the app has no focused terminal yet: look again for up to 0.6 s.
    let tries = 0;
    const start = (cx) => {
      const { terminal, pane, shown } = focused() ?? {};
      if (terminal && pane && !shown && terminals().some((t) => t.address === terminal && t.state === "live")) {
        this.begin(terminal, pane, cx);
      } else if (++tries > 20) {
        closeOverlay(overlay);
      } else {
        cx.timer.after(30, start);
      }
    };
    this.handle = cx.focus_handle();
    this.handle.focus();
    start(cx);
  }

  begin(terminal, pane, cx) {
    this.terminal = terminal;
    this.pane = pane;
    this.queue = [];
    this.syncKey = `selection-sync-${++session}`;
    cx.spawn(async () => {
      for (;;) {
        const command = await nextCommand();
        if (this.finished) {
          // A loop of a copy mode that is over may still be the first to be asked: pass on what is not its own, so
          // the live session gets its sync (else its motions wait for ever), and stop.
          run(`copy-mode.${command}`);
          return;
        }
        if (command === this.syncKey) {
          const acknowledge = this.acknowledge;
          this.acknowledge = null;
          acknowledge?.();
        }
      }
    });
    const scroll = this.scroll();
    this.entryOffset = scroll?.from_bottom;
    // The program cursor may not be visible in an already scrolled pane.
    const at = scroll?.from_bottom ? { row: scroll.offset + scroll.len - 1, col: 0 } : "cursor";
    this.entryGrid = this.grid();
    this.select(at);
    this.ready = this.initializeCursor();
  }

  async initializeCursor() {
    await this.flush();
    this.cursor = this.selection()?.start;
  }

  flush() {
    // On Desktop 0.1.16, run() posts to the window's FIFO. A command routed
    // back to this copy arrives after earlier edits publish their endpoints.
    return new Promise((resolve) => {
      this.acknowledge = resolve;
      run(`copy-mode.${this.syncKey}`);
    });
  }

  target() {
    if (this.finished) return null;
    const current = focused();
    return current?.pane === this.pane && current.terminal === this.terminal && !current.shown
      ? current
      : null;
  }

  selection() {
    return this.target()?.selection;
  }

  scroll() {
    const pane = panes().find((p) => p.pane === this.pane);
    return pane?.terminal === this.terminal ? pane.scroll : null;
  }

  grid() {
    const terminal = terminals().find((t) => t.address === this.terminal);
    const scroll = this.scroll();
    const cols = terminal?.cols;
    const height = scroll?.len ?? terminal?.rows;
    if (!cols || !height) return null;
    return { cols, height, total: scroll?.total ?? height, offset: scroll?.offset ?? 0, primary: !!scroll };
  }

  select(at) {
    run("terminal.select", { terminal: this.terminal, at });
  }

  adjust(direction) {
    run("terminal.adjust_selection", { terminal: this.terminal, direction });
  }

  scrollTo(offset) {
    const scroll = this.scroll();
    if (scroll && scroll.offset !== offset) {
      run("terminal.scroll", { terminal: this.terminal, lines: offset - scroll.offset });
      return true;
    }
    return false;
  }

  cleanup() {
    if (!this.terminal || this.finished) return;
    this.finished = true;
    this.acknowledge?.();
    run("terminal.clear_selection", { terminal: this.terminal });
    // Restore from a known origin, even if Esc closed the popup with a native
    // edit still in flight. The desktop runs both requests after prior edits.
    if (this.entryOffset != null && this.scroll()) {
      run("terminal.scroll", { terminal: this.terminal, to: "bottom" });
      if (this.entryOffset > 0) {
        run("terminal.scroll", { terminal: this.terminal, lines: -this.entryOffset });
      }
    }
  }

  async close() {
    this.cleanup();
  }

  key(event, cx) {
    cx.stop_propagation();
    if (this.finished || !this.terminal) return; // not begun yet (see init)
    const key = keyName(event);
    if (key == null) return;
    this.queue.push(key);
    if (this.draining) return;
    this.draining = true;
    cx.spawn(async (task) => {
      this.cx = task; // the task's context, for timers and the clipboard while keys are applied
      try {
        await this.ready;
        while (!this.finished && this.queue.length) await this.apply(this.queue.shift());
      } finally {
        this.draining = false;
      }
    });
  }

  async readText(grid) {
    let adjusted = false;
    const sameGrid = () => {
      const now = this.grid();
      return this.target() && now && sameGeometry(grid, now) && now.total === grid.total;
    };
    try {
      // A repaint can change every word without changing the grid geometry.
      // A history read on the alternate screen can send scroll input to the PTY.
      const lines = grid.primary ? Math.min(MAX_HISTORY_ROWS, grid.total - grid.height) : 0;
      const { code, stdout } = await hc(["read", this.terminal, "--json", "--lines", String(lines)]);
      if (code !== 0 || !sameGrid()) return null;
      const { how, text } = JSON.parse(stdout);
      if (typeof text !== "string") return null;
      if (how === "screen") {
        // The screen read preserves leading blank rows, but drops trailing
        // whitespace-only rows even when the native grid has text cells there.
        return { text: terminalText(text, grid.cols, grid.total, { first: grid.total - grid.height }) };
      } else if (grid.primary && how === "history") {
        // History may return fewer rows than requested. Measure its bottom
        // against the live grid rather than keeping an endpoint from entry.
        // The measuring moves the native selection to the end (a visible flash), so it is done once and kept
        // while the grid is the same size (ours: willfish measures on every motion).
        const known = this.bottom;
        if (known && known.total === grid.total && known.cols === grid.cols && known.height === grid.height) {
          return { text: terminalText(text, grid.cols, grid.total, { last: text ? known.last : -1 }) };
        }
        this.adjust("end");
        adjusted = true;
        await this.flush();
        const last = this.selection()?.end.row;
        if (last != null && sameGrid()) {
          this.bottom = { total: grid.total, cols: grid.cols, height: grid.height, last };
          return { text: terminalText(text, grid.cols, grid.total, { last: text ? last : -1 }), adjusted };
        }
      }
    } catch {
      // A failed text read leaves the copy cursor where it was.
    }
    return { adjusted };
  }

  moveUp(distance, height) {
    for (; distance >= height; distance -= height) this.adjust("page_up");
    for (; distance > 0; distance--) this.adjust("up");
  }

  async renderCursor(grid, offset) {
    const cursor = this.cursor;
    if (this.mode === "move") {
      this.select(cursor);
      this.scrollTo(offset);
      await this.flush();
      return;
    }
    const anchor = this.anchor;
    const line = this.mode === "line";
    let [start, end] = anchor.row >= cursor.row ? [anchor, cursor] : [cursor, anchor];
    if (line) {
      start = { row: start.row, col: grid.cols - 1 };
      end = { row: end.row, col: 0 };
    }

    // Native `down` skips blank rows; build from the lower cell on screen.
    // A backwards native range still represents the same logical visual anchor.
    const selection = this.selection();
    const reuse = sameCell(selection?.start, start) && selection.end.row >= end.row;
    const from = reuse ? selection.end : start;
    if (!reuse) this.select(start);
    this.moveUp(from.row - end.row, grid.height);
    const edge = end.col === 0 || end.col === grid.cols - 1;
    if (edge && from.col !== end.col) this.adjust(end.col ? "line_end" : "line_start");
    await this.flush();
    if (!this.selection()) return;
    if (!edge && from.col !== end.col && !await this.seekColumn(end, start, grid) && this.target()) {
      // An unoccupied cell can only be selected directly, not reached by
      // native left/right. For a same-row range, try making it the fixed end.
      if (start.row === end.row) {
        this.select(end);
        await this.flush();
        if (!await this.seekColumn(start, end, grid) && this.target()) {
          this.select(start);
          await this.flush();
        }
      } else {
        const row = this.text?.row(end.row);
        // A trailing padded cell includes the same text as the right edge.
        // Use the last column for ranges through padding, not the next row.
        this.select(start);
        this.moveUp(start.row - end.row, grid.height);
        if (row && end.col > (row.at(-1)?.col ?? -1)) this.adjust("line_end");
        await this.flush();
      }
    }
    if (this.target() && this.scrollTo(offset)) await this.flush();
  }

  async seekColumn(target, fixed, grid) {
    if (target.col === 0 || target.col === grid.cols - 1) {
      if (this.selection()?.end.row !== target.row) return false;
      this.adjust(target.col ? "line_end" : "line_start");
      await this.flush();
      return true;
    }
    let previousDirection = 0;
    let reversed = false;
    for (let tries = 0; tries < grid.cols && this.target(); tries++) {
      const at = this.selection()?.end;
      if (sameCell(at, target)) return true;
      if (!at || at.row !== target.row) return false;
      const dir = target.col > at.col ? 1 : -1;
      if (previousDirection && dir !== previousDirection) {
        if (reversed) return false;
        reversed = true;
      }
      previousDirection = dir;
      const low = Math.min(at.col, target.col);
      const high = Math.max(at.col, target.col);
      // Count only nonblank cells for the first batch. Ghostty may skip
      // implicit blank cells but not occupied characters.
      const row = this.text?.row(target.row);
      const count = row?.filter(({ col, kind }) => kind && (dir > 0 ? col > low && col <= high : col >= low && col < high)).length ?? 0;
      for (let i = 0; i < Math.max(1, count); i++) this.adjust(dir > 0 ? "right" : "left");
      await this.flush();
      const moved = this.selection();
      if (!moved || !sameCell(moved.start, fixed) || sameCell(moved.end, at) || moved.end.row !== target.row) return false;
      if ((moved.end.col - target.col) * dir > 0 && count <= 1) return false;
    }
    return false;
  }

  async apply(key) {
    const grid = this.grid();
    if (!grid || !this.cursor || !this.selection()) {
      this.finish("cancel");
      return;
    }
    if (this.entryGrid && !sameGeometry(this.entryGrid, grid)) {
      this.finish("cancel");
      return;
    }
    const table = transitions[this.mode];
    const objectKey = this.prefix && this.prefix + key;
    this.prefix = null;
    if (objectKey && Object.hasOwn(table, objectKey) && table[objectKey][1] === "object") key = objectKey;
    if (!Object.hasOwn(table, key)) return;
    const [mode, action, direction] = table[key];
    if (action === "prefix") {
      this.prefix = direction;
      return;
    }
    if (action !== "object") this.mode = mode;
    const at = this.cursor;
    let offset = grid.offset;
    switch (action) {
      case "anchor":
      case "anchor_line":
        this.anchor = at;
        break;
      case "comment": {
        // The text is what the native selection holds (what `y` would copy), so it needs no screen text and no
        // measuring. With nothing selected the row under the cursor is selected, as `V` does.
        if (this.mode === "move") {
          run("terminal.select", { terminal: this.terminal, at, mode: "line" });
          await this.flush();
        }
        const range = this.selection();
        const text = range ? await this.copySelection() : null;
        if (!this.target()) return;
        if (text === null || !text.trim()) {
          notify({
            title: text === null && range ? "Could not read the selection" : "Nothing to comment on",
            body: text === null && range ? "The terminal did not copy it in time. Try again." : "The selection holds no text.",
            level: "warning", timeout: 3000,
          });
          return;
        }
        const kind = this.mode === "visual" ? "selection" : "lines";
        // Leave copy mode first: the consumer opens its dialog as soon as it sees the capture.
        this.finish("comment");
        this.capture({ start: range.start, end: range.end }, text, kind);
        return;
      }
      case "yank_line":
        // Nothing selected: select the row under the cursor, then copy it.
        this.anchor = at;
        this.mode = "line";
        await this.renderCursor(grid, grid.offset);
        if (this.selection()) this.finish("yank");
        return;
      case "text":
      case "object": {
        const snapshot = await this.readText(grid);
        if (!this.target()) return;
        const now = this.grid();
        if (!now || !sameGeometry(grid, now)) {
          this.finish("cancel");
          return;
        }
        this.text = snapshot?.text;
        if (action === "object") {
          const range = this.text?.object(at, direction);
          if (range && range.end.row - range.start.row < MAX_HISTORY_ROWS) {
            this.mode = mode;
            this.anchor = range.start;
            this.cursor = range.end;
          } else if (!snapshot?.adjusted) return;
        } else {
          const next = this.text?.motion(at, direction);
          if (next) this.cursor = next;
          else if (!snapshot?.adjusted) return;
        }
        // A history probe moved the native endpoint even if there was no match.
        break;
      }
      case "move": {
        let { row, col } = at;
        switch (direction) {
          case "left": col--; break;
          case "right": col++; break;
          case "up": row--; break;
          case "down": row++; break;
          case "line_start": col = 0; break;
          case "home": row = 0; offset = 0; break;
          case "end": row = grid.total - 1; offset = grid.total - grid.height; break;
          default: {
            const half = direction.startsWith("half");
            // ctrl-u / ctrl-d: a bit less than half a screen (40%)
            const size = Math.max(1, half ? Math.floor(grid.height * 0.4) : grid.height - 2);
            const step = direction.endsWith("up") ? -size : size;
            row += step;
            // ctrl-u / ctrl-d move only the cursor; the view follows when the cursor leaves it (below), as with j / k
            if (!half) offset += step;
          }
        }
        this.cursor = { row: clamp(row, 0, grid.total - 1), col: clamp(col, 0, grid.cols - 1) };
        if (sameCell(at, this.cursor) && offset === grid.offset) return;
        break;
      }
      default:
        this.finish(action);
        return;
    }
    if (this.anchor && this.mode !== "move") {
      const min = Math.max(0, this.anchor.row - MAX_HISTORY_ROWS + 1);
      const max = Math.min(grid.total - 1, this.anchor.row + MAX_HISTORY_ROWS - 1);
      this.cursor = { ...this.cursor, row: clamp(this.cursor.row, min, max) };
    }
    offset = clamp(offset, this.cursor.row - grid.height + 1, this.cursor.row);
    await this.renderCursor(grid, clamp(offset, 0, grid.total - grid.height));
  }

  // The native selection's text through the clipboard: put a marker there, copy, wait for the clipboard to change,
  // put back what was there (text only: an image in the clipboard is lost). The only way to read a selection.
  async copySelection() {
    const cx = this.cx;
    const previous = cx.read_from_clipboard();
    const marker = `copy-mode-${Date.now()}`;
    cx.write_to_clipboard(marker);
    run("terminal.copy");
    let text = null; // null: the copy never arrived
    for (let i = 0; i < 50; i++) {
      await new Promise((resolve) => cx.timer.after(30, resolve));
      const now = cx.read_from_clipboard();
      if (now !== undefined && now !== marker) {
        text = now;
        break;
      }
    }
    cx.write_to_clipboard(previous ?? "");
    return text;
  }

  // Publishes a capture for other mods and makes sure the consumer's panel is shown (it only starts once shown).
  capture(range, text, kind) {
    const pane = panes().find((p) => p.pane === this.pane);
    const cwd = pane?.cwd ?? null;
    const slash = this.terminal.indexOf("/");
    setShared(CAPTURE_KEY, {
      v: 1,
      id: `${Date.now().toString(36)}-${++captures}`,
      at: Date.now(),
      kind,
      text,
      range,
      terminal: this.terminal,
      machine: slash > 0 ? this.terminal.slice(0, slash) : null,
      cwd,
      title: pane?.title ?? null,
      program: pane?.program?.name ?? null,
      branch: pane?.branch ?? null,
    });
    const block = shared(CONSUMER_KEY);
    if (typeof block === "string" && block) run("layout.show", { id: block });
  }

  finish(action) {
    if (action === "yank") run("terminal.copy");
    this.cleanup();
    closeOverlay(this.overlay);
    if (action === "search") run("terminal.search");
  }

  render() {
    const root = div().id("copy-mode").w(0).h(0);
    return this.handle
      ? root.track_focus(this.handle).on_key_down((event, cx) => this.key(event, cx))
      : root;
  }
}
