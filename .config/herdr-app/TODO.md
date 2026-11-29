# TODO

## Popup terminals: switch back from peek to window

`l`, `t` and `s` in the prefix mod (`mods/prefix/main.js`) open lazygit and tv
in a popup. `POPUP_MODE` there picks how:

- `"peek"` (current): `terminal.peek` of a hidden sub-terminal. It takes the
  keyboard, but appears a little later (the app needs ~0.1 s to see the new
  terminal).
- `"window"`: a floating window over a hidden terminal. It appears at once,
  but the terminal does not get the keyboard until it is clicked.

Nothing gives the keyboard to a terminal in an overlay window or dialog:
`pane.focus` with a terminal address or block id answers "no such pane".

Upstream (herdrdev/herdr-app on GitHub), check status before retrying:

- issue #781: no command gives the keyboard to a terminal shown in an overlay
  (open when checked)
- PR #995: target floating terminals and restore their focus (open when
  checked; may be the fix)
- PRs #388 and #877: closed without a recorded merge
- issue #677: no floating terminal for a shell command, like tmux
  `display-popup` (open)

When a fix is released:

1. Update the app, then run `herdr-app commands` and `herdr.d.ts` and look for
   a `focus` option on `openOverlay` or a changed `pane.focus`.
2. In the `"window"` branch of `mods/prefix/main.js`, focus the terminal after
   `openOverlay` (for example `run("pane.focus", { terminal })`, started before
   the prefix popup closes, or the new option).
3. Open lazygit with `ctrl-g l` and check that keys work without a click, then
   set `POPUP_MODE` to `"window"`.

## Prefix mod

- Show the available keys in the prefix popup (which-key style); it only shows
  `prefix…`.
- No equivalents yet for the old `copy_mode` and `edit_scrollback` keys.
- `alt-h/l` go between panes, and between tabs from the edge pane: not yet
  tried in the app (check the 60 ms wait in `goPaneOrTab`).
  CLI. Check that it works with the app.
