# television

Config for [television](https://github.com/alexpasmantier/television) (`tv`).
The repo-wide rules are in `AGENTS.md`; this page covers what is specific to
this directory.

## Layout

| Path | What it holds |
| --- | --- |
| `config.toml` | Global settings: theme, keybindings, UI |
| `themes/` | Our own themes (`theme` in `config.toml` picks one) |
| `cable/` | Default channels, downloaded by `tv update-channels` |
| `cable/<folder>/` | Our own channels, one folder per group (`custom/`, ...) |
| `scripts/` | One script per feature, named after the channel that uses it |
| `scripts/lib/` | Sourceable libraries (functions only) |

`tv` reads `cable/` recursively, so the folders under it need no
configuration. When two channels have the same name, the one in a folder is
used (seen in tests, not documented by television). New channels of ours go in
a folder (`custom/` or a group of their own), so an `update-channels` never
mixes with them.

## Shared code

- `scripts/lib/herdr-run.sh`: `herdr_run_bin`, the path of `herdr-run`, and
  `herdr_target`, `app` or `tui`, for scripts that list or control spaces.
- `scripts/lib/scope-dirs.sh`: `scope_dirs`, "the current project, else the top
  zoxide directories".
- `scripts/lib/align-rows.sh`: `align_rows`, aligns the columns of a `list`
  output (name padded, then a value) and adds a display field.
- `scripts/lib/clipboard.sh`: `copy_text`, the clipboard of the computer you
  sit at: OSC 52 on stdout for a consumer that sets `TV_CLIPBOARD=stdout`
  (herdr-app's tv mod), OSC 52 to the terminal over SSH, else wl-copy, xclip
  or pbcopy, else OSC 52 to the terminal (a machine without a desktop).
- `scripts/lib/preview.sh`: `render_markdown` and helpers, for previews that
  are Markdown (`[preview] format = "markdown"`).
- `scripts/lib/atlassian.sh`: settings, API calls and helpers of the Bitbucket
  and Jira channels.
- `scripts/file-rows`: turns a list of files, hits or directories into rows
  with git status, name and folder, which the tv mod colours by that status.
  Channels that list files pipe their output through it.
- `scripts/file-actions`: what the keys of those channels do with a file or
  directory (open, preview, stage, copy path, copy name, paste into the last
  terminal, hand to an agent), so every file channel behaves the same.
- `scripts/edit-file`: opens a file (at a line) in neovim through
  `herdr-run --edit` inside herdr, else in `$EDITOR`. For "edit" actions.
- `scripts/bat-line`: a file preview with one line highlighted, and what a
  search matched in it marked.
- `scripts/text-search` and `scripts/lib/text-query.sh`: the ripgrep search of
  the grep channel and its query language (pattern, `ext:`, `path:`,
  `type:`, `-w`/`-F`/`-i`/`-s`).
- `scripts/tv-fzf`: runs a channel in fzf instead of tv (`tv-fzf CHANNEL`,
  `tv-fzf` alone picks one, `--list` lists them). Same source, preview, keys
  and actions; a channel with a `live_command` is searched live (fzf's filter
  is off, the command runs on every keystroke), which tv's matcher can't do.
  A channel that sets `color`, `states`, `title`, `detail` or `badges` (the
  mod's "row decoration") gets the same rows: bar, bold title, dim detail and
  pills at the right edge, in columns (the width is worked out at start: a
  resize shows after the next reload). The filter searches the same text as
  the mod: `filter`, else `display`, else title and detail; for a channel with
  `filter` or decorated rows that text sits past the right edge, so fzf shows
  no highlights there. A channel with `frecency = true` lists
  what you used most first, and equal matches keep that order. Not supported:
  tv's themes, remote machines, program icons. The header of the script lists
  the keys and variables it reads.
- `TV_ROWS_FORMAT=plain`: asks `tv-rows`, `file-rows` and `fff-files list`
  for plain rows (no colours of tv's own) without the rest of what
  `HERDR_RUN_TARGET=app` does. A consumer that draws the rows itself sets it
  (`tv-fzf` does for a channel that decorates its rows); other values keep the
  colours.
- `scripts/git-rows`: the rows of the git channels (branches, log, reflog,
  stash, tags, worktrees, remotes, submodules, repositories, deleted files),
  tab-separated, with the fields each documents at the top. The channels lay
  them out with `color`, `title`, `detail` and `badges`; a branch switch and
  a clipboard copy are subcommands too.
- `scripts/tv-frecency`: the frecency store of the channels with
  `[source] frecency = true` (`list CHANNEL`, `bump CHANNEL KEY`), shared by
  herdr-app's tv mod and `tv-fzf`; tv keeps its own. `frecency_key` (a
  template) says what identifies an entry when the row has parts that change
  or must not be stored; without it, the row. The store is
  `${XDG_STATE_HOME:-~/.local/state}/tv-frecency.json` (`$TV_FRECENCY_FILE`).
- `scripts/dir-preview`: the preview of a directory (top-level directories as a
  tree, like yazi's). Channels pass the depth as a second argument.

The herdr desktop app shows these channels in its own picker, which reads a
few keys `tv` ignores (`[metadata] machine`, `[preview] format`, ...): see
`~/.config/herdr-app/mods/README.md`, "Television channels".

Before copying a block between scripts, check whether it belongs in a library.

## Things to be aware of

- **Entries are tab-separated.** Fields are used with `{split:\t:N}` (counted
  from 0) in the display, preview and actions. When a script adds a display
  field, the channel has to point `display` at its new index.
- **No styling in `display`.** television does not parse ANSI codes in a
  `display` template (the raw codes show up), only in a list line printed as
  it is. See "Colours in tv" below for how the channels get colours anyway.
- **Keys are not listed in the status bar.** The bar at the bottom only shows
  television's own keys and can't be extended. A channel's own keys go in the
  preview panel footer (`[ui.preview_panel] footer`), which is only visible
  while the preview is shown. The action picker (`ctrl-x` by default) lists
  every action with its description (a channel that binds `ctrl-x` hides it,
  see "Keys" below).
- **An action without a key never runs.** Bind it in `[keybindings]`.
- **Previews run on every selection change.** Keep them cheap. A directory
  preview uses `dir-preview`, whose `--git-ignore` keeps `node_modules` and
  similar out of the tree.
- **Theme overrides win over the theme.** An entry in `[ui.theme_overrides]`
  replaces the same colour of the theme, so a leftover one can look like the
  theme isn't applied. `tv` reads the theme at start, so restart a popup after
  changing it.
- **Channels that start commands use `herdr-run`** (see the
  herdr-task-runner plugin's README). `herdr-run --work-dir DIR` without a
  command only goes to the directory.
- **The `channels` channel** previews the channel's file from the
  folders under `cable` first, then from `cable` itself. Keep that order if
  the directories change again.

## Checking a change

- `bash -n` on the script, and run its subcommands from the shell with real
  data (`list`, `preview ...`).
- `tv list-channels` shows whether a channel file is found and parses; a typo
  in the TOML shows up there.
- How a channel looks (columns, footer, theme) can only be seen by opening it
  in `tv`. Say so when it wasn't.

## Colours in tv

The bar and colour of a row (the mod's `states`, `color`, `title` and `detail`)
also show in tv. A channel with `[source] ansi = true` prints each list line
coloured, and it has no `display`:

- **File channels** pipe through `file-rows --ansi CHANNEL.toml`: one line per
  file, a bar and the relative path, in the colour of the git status. A path
  is read back with `{strip_ansi|split:\t:0|split:\u00a0:-1}` (the bar and a
  no-break space come before it); `file-actions` accepts a path relative to the
  project (or `$FILE_ACTIONS_ROOT`), and `file-actions abspath` prints it
  absolute.
- **Other channels** pipe through `tv-rows CHANNEL.toml STATUS_FIELD LABEL
  [DETAIL]` and set `entry_delimiter = "\u001e"`. An entry is the coloured
  label and, on a second line, the row; tv draws the first line and keeps the
  second for templates, so fields are read with
  `{strip_ansi|split:\n:-1|split:\t:N}`.
- Both read the channel's own `[source] states` (`lib/status-ansi.sh`), so tv
  and the mod share one list of rules. Colours are the terminal's own 16, as
  the mod's palette.
- The herdr-app mod runs everything with `HERDR_RUN_TARGET=app` and gets plain
  rows (ended by U+001E for `tv-rows`), so the same templates serve both. The
  mod has no `display` for these channels: its filter matches `[source]
  filter` (else the title and detail).

What this costs in tv:

- tv's fuzzy filter matches the whole entry, hidden row included: a word that
  is only in the second line (an absolute path, a status, a URL) still matches.
- On the file channels a `^` anchor never matches, because the bar and a space
  come before the path.
- A file name with a no-break space (U+00A0) is cut by the path template.
- If the mod ever runs a source on another machine, that machine does not have
  `HERDR_RUN_TARGET`, and the file channels' rows come out coloured there.

tv has no live search: a channel's `live_command` is read only by the mod (tv
0.15.9 runs the source once and filters it itself; see television issue #973).

## Keys

`config.toml` binds `ctrl-d` and `ctrl-u` to a page down and up of the results;
`ctrl-u` no longer clears the filter, use `ctrl-w`. The mod and tv-fzf move
half a page, as neovim does.

A channel's `[keybindings]` must not take the keys reserved for navigation and
filter editing: `up`/`down`, `ctrl-d`/`ctrl-u`, page keys, `ctrl-w`, `ctrl-v`,
`alt-d`, or the other keys of `config.toml`. `ctrl-n`/`ctrl-p`,
`ctrl-j`/`ctrl-k` and `ctrl-a`/`ctrl-e` are free for a channel's actions (its
key wins in tv, the mod and tv-fzf; `procs` binds `ctrl-k`, `git-stash` binds
`ctrl-p`). Keys that work the same everywhere:

- Delete, remove, drop or close the selected entry: `ctrl-x`. In plain `tv`
  this hides the action picker (also `ctrl-x`) in that channel; the mod and
  tv-fzf have none.
- Update or upgrade it: `alt-u`.
- No `ctrl-shift-*`: fzf can't bind it, and most terminals send it as the
  plain `ctrl` key.
