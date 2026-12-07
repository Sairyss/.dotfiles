# AGENTS.md: television

Rules for the television channels and their scripts, on top of the
repository's `AGENTS.md`. herdr-app's tv mod (`~/.config/herdr-app/mods/tv`)
shows these channels in the app and reads extra keys that tv ignores; they
are documented in `~/.config/herdr-app/mods/README.md`.

## Channels (`cable/custom`)

- Our own channels live in `cable/custom`, apart from the defaults that
  `tv update-channels` downloads into `cable`. tv reads `cable` recursively, and
  when two channels have the same name the one in `custom` is used.
- An action only runs when a key is bound to it: add
  `[keybindings] enter = "actions:<name>"`.
- `no_sort = true` (with `frecency = false`) is for the `tv` CLI, whose own
  sorting is worse than ours: use it where the source has an order that
  matters (newest first). The mod and tv-fzf ignore it and rank the matches
  with their own matcher. Where the order should win over the match (newest
  first, like lazygit's branch search), set `[source] filter_order = "source"`
  as well: they then keep the list's order among the matches. `tv` ignores it.
- An action that manages the list (delete, remove, drop, fetch, restore) uses
  `mode = "fork"`: the mod and tv-fzf stay open, reload the list and show the
  command's error when it fails (git refusing an unmerged branch). Only
  actions that go somewhere (open, switch, run, copy) or need a terminal (a
  `read` prompt) use `"execute"`.
- Frecency in the mod and tv-fzf is off unless a channel sets
  `[source] frecency = true`: use it for lists you go back to (scripts, tests,
  config files), not for lists ordered by time. Set `frecency_key` when the row
  has a part that changes (a status, a line number) or a value that must not
  be stored (a secret).
- Pass fields between source, preview and actions with tab-separated entries
  and `{split:\t:N}`. Don't set `output` when an action needs other fields of
  the entry.
- Use TOML literal strings (`'''...'''`) for commands that contain quotes or
  backslashes.
- Give every action a description that says what it really does, and check
  them after copying a channel.
- Don't write a list of specific channels in docs. They change; say "some
  channels".

## Reuse what exists

- Keep channels generic where a pattern repeats. For example, "the current
  project, else the top zoxide directories" is `scope_dirs` in
  `scripts/lib/scope-dirs.sh`; reuse it instead of copying it.
- A channel that lists files pipes them through `scripts/file-rows` (the row
  format: path, git status, name, folder) and does what its keys do through
  `scripts/file-actions`, so every file channel looks and behaves the same.

## Keys and hints

- Every key a channel binds is in its footer, including `ctrl-s` when it has
  several sources.
- Don't bind `ctrl-m` or `ctrl-i`: most terminals send them as Enter and Tab.
- Don't bind a reserved navigation or filter key (`ctrl-d`, `ctrl-u`,
  `ctrl-w`, ...): delete is `ctrl-x`, update `alt-u`. See "Keys" in `README.md`.
- Don't change what an existing key does (Enter above all) unless asked.
- A channel whose `live_command` has a query language of its own sets
  `[ui] filter_help`, so the hint under the filter describes that language.

## Previews

- A preview that calls a network API sets `[preview] prefetch = false`: the
  tv mod otherwise makes the next row's preview ahead, one more call per step.
