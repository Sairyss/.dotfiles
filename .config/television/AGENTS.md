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
- Don't change what an existing key does (Enter above all) unless asked.
- A channel whose `live_command` has a query language of its own sets
  `[ui] filter_help`, so the hint under the filter describes that language.

## Previews

- A preview that calls a network API sets `[preview] prefetch = false`: the
  tv mod otherwise makes the next row's preview ahead, one more call per step.
