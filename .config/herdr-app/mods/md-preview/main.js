// Markdown preview: a pane that renders the Markdown an editor is showing and follows its cursor.
//
//   editor  --writes <session>.md and <session>.json-->  <app home>/data/md-preview/  --watchFolder-->  this pane
//
// Opened as a pane beside the editor: `pane.split {direction: "right", mod: "md-preview", props: {session}}`.
// Neovim's side is nvim/lua/plugins/herdr/app-md-preview.lua; any editor can write the same two files:
//   <session>.md    the text, written whole and renamed into place (so a reader never sees half a file)
//   <session>.json  { file, rev, line, row, height }, also renamed into place, written after the text:
//                   file    the path shown in the header
//                   rev     changes whenever <session>.md does; the text is read again only then
//                   line    the cursor's line (1-based)
//                   row     the cursor's row in the editor window (1-based), height: that window's rows.
//                           The cursor's line is drawn at the same share of the pane's height (row / height),
//                           so scrolling the editor scrolls the preview with it.
// The session's files belong to the editor: it removes them when it closes the preview.
//
// The text is cut into blocks at blank lines (never inside a code fence) and each block is its own TextView, so a
// source line maps to a place on screen: the block holding it, and how far into the block it is. Block heights come
// from on_size_change. A ScrollHandle can only reveal a child, so the scroll area has one more child, an invisible
// anchor as tall as the viewport placed at the wanted offset: revealing it scrolls exactly there.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, TextView } from "gpui-base";
import { props, theme, settings, window, appHome, readTextFile, watchFolder, checking } from "herdr";

const PAD = 16; // padding around the rendered text, px
const BAR = 2; // the cursor block's mark at its left, px
const POLL_MS = 400; // when the folder can't be watched

// ---- Splitting the text -------------------------------------------------------------------------------------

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
export function splitBlocks(text) {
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

// The block a line belongs to: the one holding it, else the next one (a blank line between blocks), else the last.
function blockOf(blocks, line) {
  for (let b = 0; b < blocks.length; b++) if (line <= blocks[b].end) return b;
  return blocks.length - 1;
}

// ---- The pane -----------------------------------------------------------------------------------------------

export default class MdPreview extends View {
  init(_props, cx) {
    this.session = String(props()?.session ?? "").replace(/[^\w.-]/g, "_");
    this.dir = appHome() + "/data/md-preview";
    this.scroll = ScrollHandle.new();
    this.state = null; // the session's json
    this.rev = null; // rev of the text in `blocks`
    this.blocks = [];
    this.heights = []; // measured, script px
    this.contentHeight = 0;
    this.target = 0; // the anchor's offset
    this.missing = false; // the session's files are gone
    this.unreadable = false; // the text can't be read (too large, not UTF-8)
    this.loading = false; // a poll's read is running
    if (!this.session || checking()) return;
    cx.spawn(async (cx) => this.follow(cx));
  }

  // Reads the session's files whenever its folder changes; polls when it can't be watched.
  async follow(cx) {
    for (;;) {
      let watch = null;
      try {
        watch = watchFolder(this.dir);
      } catch {
        watch = null;
      }
      // started before reading, so a change made while reading still wakes the next turn
      try {
        await this.load(cx);
      } catch (e) {
        console.log(`md-preview: ${e}`);
      }
      if (!watch) return this.poll(cx);
      let paths;
      try {
        paths = await watch;
      } catch {
        return this.poll(cx);
      }
      // [] is a cancelled watch (the copy closed)
      if (paths.length === 0) return;
    }
  }

  // Skips ticks while the window is hidden or the last read is still running.
  poll(cx) {
    cx.timer.every(POLL_MS, (cx) => {
      if (this.loading || window()?.visible === false) return;
      this.loading = true;
      cx.spawn(async (cx) => {
        try {
          await this.load(cx);
        } finally {
          this.loading = false;
        }
      });
    });
  }

  async load(cx) {
    const base = `${this.dir}/${this.session}`;
    let st = null;
    try {
      st = JSON.parse((await readTextFile(base + ".json")) ?? "null");
    } catch {
      return; // half written can't happen (renamed into place); a broken file waits for the next write
    }
    if (!st) {
      if (!this.missing) {
        this.missing = true;
        cx.notify();
      }
      return;
    }
    this.missing = false;
    let changed = false;
    if (st.rev !== this.rev) {
      let text;
      try {
        text = await readTextFile(base + ".md");
      } catch {
        text = undefined;
      }
      if (text === null) return;
      this.unreadable = text === undefined;
      if (this.unreadable) {
        // over 1 MiB, or not UTF-8: say so and keep watching, a later write may fix it
        this.rev = st.rev;
        this.state = st;
        cx.notify();
        return;
      }
      this.rev = st.rev;
      this.blocks = splitBlocks(text);
      this.heights.length = Math.min(this.heights.length, this.blocks.length);
      changed = true;
    }
    if (changed || !this.state || ["file", "line", "row", "height"].some((k) => st[k] !== this.state[k])) {
      this.state = st;
      this.sync();
      cx.notify();
    }
  }

  // Where the cursor's line is in the rendered text, script px from the top of the content.
  lineY(line) {
    const b = blockOf(this.blocks, line);
    if (b < 0) return 0;
    let y = PAD;
    for (let i = 0; i < b; i++) y += this.heights[i] ?? 0;
    const blk = this.blocks[b];
    const into = Math.max(0, Math.min(1, (line - blk.start) / (blk.end - blk.start + 1)));
    return y + into * (this.heights[b] ?? 0);
  }

  // Moves the anchor so the cursor's line sits at the same share of the pane's height as in the editor.
  sync() {
    const st = this.state;
    const view = this.scroll.viewport_size().height;
    if (!st || !view || !this.blocks.length) return;
    const share = st.height > 1 ? Math.max(0, Math.min(1, (st.row - 1) / (st.height - 1))) : 0;
    const max = Math.max(0, this.contentHeight - view);
    const target = Math.round(Math.max(0, Math.min(max, this.lineY(st.line) - share * view)));
    this.target = target;
    if (Math.abs(this.scroll.offset().y - target) >= 1) this.scroll.scroll_to_item(1);
  }

  measured(cx, apply) {
    const zoom = settings()?.zoom || 1;
    if (apply(zoom)) {
      this.sync();
      cx.notify();
    }
  }

  render() {
    const t = theme();
    const st = this.state;
    const active = st ? blockOf(this.blocks, st.line) : -1;
    const name = st?.file ? st.file.split("/").pop() : "";

    const header = h_flex().h(26).px(PAD).items_center().gap(6).text_size(12).border_b(1).border_color(t.border)
      .child(div().text_color(t.foreground).truncate().child(name || "Markdown preview"))
      .child(div().text_color(t.dim).truncate().child(st?.file ?? ""));

    const note = (text) => div().p(PAD).text_color(t.muted).text_size(13).child(text);
    let body;
    if (!this.session) body = note("No session: open it from neovim (see mods/md-preview/main.js).");
    else if (this.missing) body = note("The editor closed this preview.");
    else if (!st) body = note("Waiting for the editor…");
    else if (this.unreadable) body = note("This text can't be shown: over 1 MiB, or not UTF-8.");
    else {
      const blocks = this.blocks.map((blk, i) =>
        div().id(`b${i}`).pl(PAD - BAR).pr(PAD).border_l(BAR)
          .border_color(i === active ? t.accent : "#00000000")
          .on_size_change((size, cx) => this.measured(cx, (zoom) => {
            const h = size.height / zoom;
            if (Math.abs((this.heights[i] ?? -1) - h) < 0.5) return false;
            this.heights[i] = h;
            return true;
          }))
          .child(TextView.markdown(`md${i}`, blk.source).selectable(true)));
      body = div().id("scroll").relative().flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll)
        .on_size_change((_size, cx) => this.measured(cx, () => true))
        .child(v_flex().id("content").w_full().py(PAD)
          .on_size_change((size, cx) => this.measured(cx, (zoom) => {
            const h = size.height / zoom;
            if (Math.abs(this.contentHeight - h) < 0.5) return false;
            this.contentHeight = h;
            return true;
          }))
          .children(blocks))
        // the anchor (child 1): as tall as the viewport, so revealing it scrolls exactly to `target`
        .child(div().absolute().left(0).w(1).top(this.target).h(Math.max(1, this.scroll.viewport_size().height)));
    }

    return v_flex().id("root").size_full().bg(t.background).text_color(t.foreground).text_size(14)
      .child(header)
      .child(body);
  }
}
