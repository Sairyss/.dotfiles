// Drawing for the text fields of `input.js`. This is the source; a mod imports `./shared-textbox.js`, the copy that
// `bin/herdr-app-libs sync` puts in its folder (see lib/README.md). Only defines functions.
//
//   fieldLine(t, ed, { placeholder })   the children of a one-line field: the text with its caret (a bar in insert
//                                       mode, a block over the character in normal mode); put them in a row that
//                                       clips (the caller draws the border, the icon, the size)
//   fieldBox(t, ed, { cols, ... })      a box of several rows for a multi-line editor: wrapped at `cols`, between
//                                       minRows and maxRows high, scrolled to keep the caret in view
//   colsFor(width, size)                how many columns of monospace text of `size` px fit in `width` px
//
// Text is drawn in the terminal's monospace font so that the columns are exact and the wrapping can be computed
// here (the layout can't be asked where a wrapped line breaks). Spaces are drawn as no-break spaces, which the
// layout keeps, where it would drop a trailing one.

import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { settings } from "herdr";

const nb = (s) => s.replace(/ /g, " ");
const CELL = 0.62; // width of a monospace cell, in em: a little over the usual 0.6, so that a line never overflows

export const colsFor = (width, size = 13) => Math.max(8, Math.floor(width / (size * CELL)));

function caretView(t, ed, c, from, to, at, rowH) {
  const txt = (s) => div().flex_none().whitespace_nowrap().text_color(t.foreground).child(nb(s));
  if (ed.mode === "normal") {
    // the block takes the colors of the field, swapped; an empty line shows a one-cell block
    return [txt(c.slice(from, at).join("")), div().flex_none().whitespace_nowrap().bg(t.accent).text_color(t.background).child(nb(c[at] && at < to ? c[at] : " ")), txt(c.slice(at + 1, to).join(""))];
  }
  return [txt(c.slice(from, at).join("")), div().flex_none().w(1.5).h(rowH - 4).bg(t.accent).loop("opacity", { from: 0.15, to: 1, period: 1100 }), txt(c.slice(at, to).join(""))];
}

// One line of text with its caret (the children of the caller's row)
export function fieldLine(t, ed, { placeholder = "" } = {}) {
  const c = [...ed.text], at = ed.caret();
  const out = [];
  if (!c.length && placeholder) out.push(div().flex_none().text_color(t.dim).child(placeholder));
  out.push(...caretView(t, ed, c, 0, c.length, at, 20));
  return out;
}

// Rows of the text for a width of `cols` characters: [{ from, to, last }] (code point offsets, `to` excluded). A
// logical line breaks after the last space that fits, else hard; `last` marks the final row of a logical line, the
// only one where the caret may sit after the last character.
export function wrapRows(c, cols) {
  const rows = [];
  let s = 0;
  for (;;) {
    let e = s;
    while (e < c.length && c[e] !== "\n") e++;
    let from = s;
    while (e - from > cols) {
      let cut = from + cols;
      for (let i = from + cols; i > from; i--) if (c[i - 1] === " ") { cut = i; break; }
      rows.push({ from, to: cut, last: false });
      from = cut;
    }
    rows.push({ from, to: e, last: true });
    if (e >= c.length) break;
    s = e + 1;
  }
  return rows;
}

// A box of text. `ed.top` (the first visible row) is kept on the editor, so that the scroll position survives a draw.
export function fieldBox(t, ed, { cols, size = 13, rowH = 20, minRows = 3, maxRows = 8, placeholder = "" } = {}) {
  const c = [...ed.text], at = ed.caret();
  const rows = wrapRows(c, cols);
  let cr = rows.findIndex((r) => at >= r.from && (at < r.to || (r.last && at === r.to)));
  if (cr < 0) cr = rows.length - 1;
  const shown = Math.max(minRows, Math.min(maxRows, rows.length));
  let top = Math.min(ed.top ?? 0, Math.max(0, rows.length - shown));
  if (cr < top) top = cr;
  if (cr >= top + shown) top = cr - shown + 1;
  ed.top = top;
  const mono = settings().font_family;
  const body = [];
  for (let i = top; i < Math.min(rows.length, top + shown); i++) {
    const r = rows[i];
    const row = div().h(rowH).flex_none().flex().items_center().overflow_hidden().whitespace_nowrap().text_size(size).when(!!mono, (d) => d.font_family(mono));
    if (i === cr) {
      row.children(caretView(t, ed, c, r.from, r.to, at, rowH));
      if (!c.length && placeholder) row.child(div().flex_none().text_color(t.dim).child(nb(placeholder)));
    } else row.child(div().flex_none().text_color(t.foreground).child(nb(c.slice(r.from, r.to).join(""))));
    body.push(row);
  }
  return v_flex().w_full().h(shown * rowH).overflow_hidden().children(body);
}
