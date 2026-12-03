# Shared code for the mods

Small modules that several mods use. Each file starts with a comment that says
what it holds and how to use it; read the file you need, this page only
explains how a mod gets it.

## How a mod uses it

The app imports a mod's modules only as real files next to its `main.js`, and
stow makes every tracked file a link, so a mod can't import from this folder.
Instead:

1. Write `import { ... } from "./shared-<name>.js"` in the mod, where
   `<name>` is a file of this folder (`ui`, `util`, ...).
2. Run `herdr-app-libs sync` (`bin/herdr-app-libs`). It copies each lib file
   into every mod that imports it, as a real file, and removes copies nobody
   imports any more. `herdr-app-libs list` shows who uses what.

The copies are not tracked (`.gitignore` skips `mods/*/shared-*.js`), so edit
the file here, never the copy, and run the sync again. The app reloads a mod
when one of its files is saved. A new file in this folder also needs its stow
link (see the main README). A lib file may import another
(`./shared-<name>.js`): the sync copies those too.

Libraries define functions and make no host calls at load time. Keep them
without module state; where a file needs some (`jobs.js`: the history cache,
first sight of a job), it says so at the top, and each mod's copy has its own.

## Files

| File | What it is for |
| --- | --- |
| `theme.js` | The shared look: hue names, sidebar sizes (panel header, list rows: see `mods/README.md`, "Sizes of the sidebar lists"), the popup theme and focus style, `alpha` |
| `ui.js` | Interface pieces: key caps, icon buttons, panel header (the key help popup is `mods/keys-help`) |
| `keys.js` | A mod's actions and their keys, read from `keys.json` |
| `sidebar.js` | Sidebar layout: rail detection, folding a panel to its header |
| `input.js` | Editing a text field of ours: caret, keys, vim normal mode |
| `textbox.js` | Drawing it: a one-line field, a wrapped multi-line box |
| `tab-kind.js` | What a tab holds (agent, app, terminal) and its icon; the app table `APPS` and the agent names `AGENTS`; the colour of each agent (`syncAgentColors` assigns, only the tab bar calls it; `agentColorOfTab` reads). Used by the tab bar, the tab history panel, the pane header and the agents list |
| `jobs.js` | The jobs of the app (labels on terminals): the list, the clock, the tags of who ran them, a job as an agent-like status (`jobStatus`, `jobStatusBy`, `topStatus`) |
| `shell-history.js` | Commands typed in a folder, from atuin's history |
| `util.js` | Small pure helpers: paths, durations, machine ids, a space's folder |
| `secrets.js` | Secrets on demand (environment, keyring, login shell) |
| `run.js` | Starting programs through `herdr-app-run`, error toasts |
| `diffview.js` | One file's diff as rows for the mod's own scroll list: line numbers, tints, word emphasis, syntax colours through `delta` when installed, a cursor and line selection with vim keys, comment cards (the host stores and sends the comments) |

## Theme

Mods don't write color codes. A color is a token of `theme()` (`t.muted`,
`t.hover`, `t.selected`, `t.accent`, `t.ansi1`, ...), and the tokens are set in
the theme file, `themes/<name>.json` (the 16 ansi colors; `colors` overrides
any other token by name). Change a color there. `theme.js` holds what the
theme has no token for: names for the hues (`tone(t, "amber")` is a theme
ansi color) and the sizes of the sidebar (header height, corner radii). Things
that belong to one mod, such as its row height, stay in that mod.

## Keys

A mod's keys live in `keys.json`, in its `mod:<name>` section, as key to
`<mod>.<action>` (`"j": "file-tree.down"`). The app sends each bound key to the
mod as that command, which the mod reads with `nextCommand()` (it gets
`down`). A mod lists its actions in code (`{ keys, desc, group }`) so that
`keys.js` can build its help from the section; the defaults in code only show
in the help when the section is missing. A key the app doesn't bind still
reaches the mod's `on_key_down`.

A key the app binds never reaches a text field inside the mod: the app takes it
first and sends the command, so bound letters (`j`, `k`, `h`, ...) can't be
typed into a native `Input` there, and `on_key_down` doesn't see them either. A
mod with a text field keeps its keys out of the app: either the field is a mod
of its own with no section (`mods/keys-help`, the `?` help of the file tree), or
the mod's keys go in a section that no element has as its context,
`mod:<name>-keys` (the app accepts it and binds it to nothing, like
`mod:prefix-tree`), read through the `section` option of `Keymap`, set to both
`mod:<name>-keys` and `mod:<name>` (so that its help lists Esc too), and matched
in `on_key_down` with `match(e)`, skipped while the field has the keyboard. A
key that never types text and has to beat the app (Esc, which otherwise closes a
popup) stays in `mod:<name>`. `mods/jobs-popup` and `mods/file-tree` do this;
the comment at the top of `keys.js` says the same.