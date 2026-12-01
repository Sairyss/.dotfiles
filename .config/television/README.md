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
- `scripts/lib/clipboard.sh`: `copy_text`, the clipboard with wl-copy, xclip
  or pbcopy.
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
  a text-search channel and its query language (pattern, `ext:`, `path:`,
  `type:`, `-w`/`-F`/`-i`/`-s`).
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
  `display` template (the raw codes show up), so a row can't have a bold or
  coloured part. Alignment with spaces is what is possible.
- **Keys are not listed in the status bar.** The bar at the bottom only shows
  television's own keys and can't be extended. A channel's own keys go in the
  preview panel footer (`[ui.preview_panel] footer`), which is only visible
  while the preview is shown. The action picker (`ctrl-x` by default) lists
  every action with its description.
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
