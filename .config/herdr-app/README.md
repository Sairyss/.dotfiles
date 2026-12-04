# herdr-app

Personal config for the [herdr](https://herdr.dev) desktop app. The repo-wide
rules are in `AGENTS.md`; the app's own guide is `~/.config/herdr-app/AGENTS.md`
(the app rewrites it on every start). The older terminal UI is in
`~/.config/herdr`.

## Layout

Only our own files are tracked. Stow links them one by one into
`~/.config/herdr-app`, which also holds what the app writes (shipped mods and
layouts, state, sockets, `.d.ts` files). That state is not tracked;
`.gitignore` skips the generated `gpui-kit.d.ts`.

| Path | What it holds |
| --- | --- |
| `keys.json` | All key bindings: the app's, and each mod's own in a `mod:<name>` section (see "Keys") |
| `settings.json` | Theme and other personal settings |
| `themes/tokyo-night.json` | The Tokyo Night theme |
| `layouts/main-copy.json` | Our layout (copy of `main`): left `sidebar` (files, spaces, agents, tab history, neovims, jobs), right `rightbar` (review, pipelines, usage, footer; Slack is off) |
| `mods/prefix/` | Prefix key mod; program keys use herdr-app-run |
| `mods/status-bar/` | Status bar at the bottom of the layout |
| `mods/sidebar-footer/` | Footer of the right panel: no "Add machine", has date and time |
| `mods/spaces-tree/` | Spaces with their tabs nested below, tab count, the key (`prefix M`) in each square |
| `mods/agents-tree/` | Agents with sub-agents and background commands below |
| `lib/`, `bin/herdr-app-libs` | Code shared by the mods, see `lib/README.md` |
| `mods/file-tree/` | File tree of the focused folder, opens in neovim; `prefix e` (or neovim's `ctrl-h` at its left edge: `herdr-app do file-tree.focus`) focuses it, Esc, `ctrl-l` or `alt-l` goes back |
| `mods/keys-help/` | Key list popup for any mod, filtered as you type; opened with `openOverlay` and `groups` |
| `mods/nvim/` | Open neovims (all tabs, machines) in the left panel, below the tab history |
| `mods/pane-header/` | Pane header; an agent's pane is drawn in its colour (see `mods/README.md`, "Tab bar groups") |
| `mods/tab-groups/` | Tab bar grouped into terminals, agents (`ctrl-1`..`9`) and apps (icons at the right); see `mods/README.md` |
| `mods/tab-history/` | Back/forward through visited tabs (`alt-o` / `alt-i`), return on close, optional history panel |
| `mods/jobs/` | Long-running commands at the bottom of the sidebar |
| `mods/remote-run/`, `bin/herdr-app-remote` | Listener for `herdr-app-run` calls made on connected machines (see "herdr-run on connected machines") |
| `zsh/jobs.zsh` | zsh hook that publishes slow commands for `mods/jobs/` |
| `claude/`, `bin/herdr-app-claude` | Claude Code plugin with the hooks for `mods/jobs/` and `mods/file-tree/` (see "Claude Code hooks") |
| `claude/jobs-plugin/` | Claude Code hook (`jobs.mjs`, on by default; `HERDR_APP_CLAUDE_JOBS=0` skips it) that publishes Claude's slow Bash commands for `mods/jobs/` |
| `claude/statusline.sh` | Claude Code status line; also saves the rate limits for the over9k-usage mod |
| `mods/jobs-popup/`, `bin/herdr-app-jobs` | `prefix o`: every job with its details, and buttons to stop a running one |
| `mods/slack-unread/` | New Slack messages in the right panel, read-only (off: not in the layout) |
| `mods/over9k-prompts/` | Timeline panel, ✕ hides it (herdr-over9k fork) |
| `mods/bitbucket-pipelines/` | Your last 3 Bitbucket pipelines in the right panel |
| `mods/tv/` | Television channels as a native picker |
| `mods/copy-mode/` | Vim-style copy mode on the native selection |
| `mods/review/` | Comments on terminal text, sent to an agent; `prefix p` (or neovim's `ctrl-l` at its right edge) focuses it, `ctrl-h` or `alt-h` goes back |
| `mods/md-preview/` | Markdown preview pane beside neovim, follows its cursor (`<leader>cP`); see `mods/README.md` |
| `mods/annotate/` | `prefix m`: the focused agent's last answers as Markdown (chat view, or one answer with a block cursor); copy its code, URLs and paths, select blocks and comment on them for Review; needs `claude/answers.mjs` |
| `bin/herdr-app-run` | `herdr-run` for the app, see below |
| `mods/README.md` | Long descriptions of the mods |
| `bin/tv-channels` | Prints the television channels as JSON (for `mods/tv/`) |

## Modified copies of shipped mods

The app rewrites its own mods on every start, so they can't be edited. These
are copies we changed and run instead (the layout points at them). They don't
get upstream fixes: now and then diff each one against the shipped mod in
`~/.config/herdr-app/mods/<upstream>/` and bring over what is worth having.
The first lines of each file say what was changed.

| Our mod | Shipped mod | What we changed |
| --- | --- | --- |
| `mods/spaces-tree/` | `spaces` | Tabs and panes as a tree, icons, running text, git row, compact header, hide/show-all button |
| `mods/agents-tree/` | `agents` | Sub-agents and background commands below, row sizes, compact header |
| `mods/sidebar-footer/` | `workspace-chrome` (footer) | No "Add machine", date and time |
| `mods/status-bar/` | `workspace-status` | Date and time at the right edge |
| `mods/pane-header/` | `pane` | An agent's pane in that agent's colour: stripe, tint, name; repo and branch, machine badge, state time, scrolled-up button |
| `mods/tab-groups/` | `tabs` | Tabs sorted into terminals, agents and apps; job spinner and status dot; no numbers |

To check one, for example the spaces mod:

```sh
cd ~/.config/herdr-app/mods
diff spaces/main.js spaces-tree/main.js
```

Our additions show as extra lines; anything the shipped mod changed on its own
shows up among them, so read the diff, don't apply it blindly. The shipped
version each copy was based on is not recorded; note the app version here when
a diff is done:

| Our mod | Last compared with upstream |
| --- | --- |
| `mods/spaces-tree/` | not yet |
| `mods/agents-tree/` | not yet |
| `mods/sidebar-footer/` | not yet |
| `mods/status-bar/` | not yet |
| `mods/pane-header/` | not yet |
| `mods/tab-groups/` | not yet |

## Third-party mods

The app has no install command or lock file for mods, so this list is the
record. Add a line here whenever you copy a mod into
`~/.config/herdr-app/mods/`. Mods the app ships itself (`agents`, `tabs`,
`spaces`, ...) are not listed; they are the ones in
`~/.config/herdr-app/installed.json`.

| Mod | Source | Tracked here | Notes |
| --- | --- | --- | --- |
| `prefix` | Dot-Fun/herdr-mods | yes | Adapted, see `mods/prefix/` |
| `copy-mode` | willfish/herdr-copy-mode | yes | Adapted (MIT), see `mods/README.md` |
| `file-tree` | cybertron288/herdr-mods `filetree` | yes | Trimmed (MIT): tree, git colours, filter; opens in nvim (herdr-app-run --edit); hook `bridge.mjs` ported to node |
| `over9k-switcher` | herunan/herdr-over9k | no | Steps below |
| `over9k-usage` | herunan/herdr-over9k | no | `over9k/mods/over9k-usage/` |
| `auto-title` | kryptamine/herdr-auto-title | no | Installed by the project's service, not by hand |

To restore on a new machine: stow the tracked mods, then copy each untracked
one from its source into `~/.config/herdr-app/mods/<name>/`.

`over9k-usage` offers to turn on its Claude status line. Decline: it replaces
our `statusLine` (`claude/statusline.sh`) in `~/.claude/settings.json`. To
undo it, run `setup.sh status off` in the mod's directory. Ours is set there
by `bin/herdr-app-claude install` (a plugin can't set it):

```json
"statusLine": { "type": "command", "command": "bash \"${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}/claude/statusline.sh\"" }
```

## Claude Code hooks

`claude/` is a Claude Code plugin (and a marketplace holding only it). Its hooks
(`claude/hooks/hooks.json`) feed two mods: `mods/file-tree/bridge.mjs` records the files Claude reads and changes for the
file tree. `claude/answers.mjs` (`Stop`, `UserPromptSubmit`, `PostToolUse`,
`PostToolUseFailure`, `PreCompact`, `SessionStart`, `SessionEnd`) saves each
turn's final answer, its prompt, the task list (TodoWrite) and the commands and
diffs of the turn, the last 20 per terminal, for the annotate mod
(`mods/annotate/`). `claude/commands.mjs` lists the slash commands and skills of
a folder, for that mod's chat box.

Claude's slow Bash commands in the jobs panel (`claude/jobs-plugin/jobs.mjs`, a
plugin of its own, `herdr-app-jobs`) are not listed: `bin/herdr-app-claude
install` installs the hook, but `CLAUDE_JOBS` in `lib/jobs.js` is `false` (the
annotate mod's "Running" line uses the same labels). To list them, set
`CLAUDE_JOBS = true`; to drop the hook, run `HERDR_APP_CLAUDE_JOBS=0
bin/herdr-app-claude install`. With it listed, a command auto mode refuses (`PermissionDenied`)
ends its job as failed; one denied at a prompt is dropped once no process of
Claude runs it.

`install.sh` sets it up when Claude is installed; run `bin/herdr-app-claude
install` yourself after installing Claude later (safe to run again;
`herdr-app-claude status` shows what is set up). It registers this folder of the
repo as a local marketplace, installs the plugin at user scope and sets our
status line (`claude/statusline.sh`) when you have none. Stow alone can't do it:
the plugin has to be registered in `~/.claude/settings.json`, and Claude refuses
plugin files that are links to somewhere outside the plugin folder (stow's), so
it is registered from the repo, not from `~/.config`. Claude runs a copy of it
in `~/.claude/plugins/cache`, so after a change to the plugin (a new hook, say)
run `claude plugin marketplace update herdr-app` and `claude plugin update
herdr-app@herdr-app`, then start a new session. Needs node and `hc` (the app's
CLI) for the hooks to do anything. Check it in a new Claude session in an app
terminal with a command that takes more than 5 seconds, such as `sleep 8`.

The shell test at the start of each command runs the hook only for a Claude
started inside the app: in a plain terminal or the herdr TUI nothing happens,
not even node starts. Settings and limits: `mods/README.md`, "Jobs panel".

With the jobs plugin on, when Claude ends in the middle of a command,
`SessionEnd` removes its job labels.

## Keys

Every key binding is in `keys.json`, the app's own format: a section per
context (`global`, `terminal`, `mod:<name>`), key to action. A mod's keys are
in its `mod:<name>` section, bound to `<mod>.<action>`; the app sends the key
to the mod as that command. The mod's code says what each action does. Some
mods still handle part of their keys themselves. How a mod reads them:
`lib/README.md`.

A key the app binds never reaches a text field inside that mod (it arrives as
a command), so a mod with a search or filter field keeps its letters out of
`mod:<name>`: its keys are in `mod:<name>-keys`, which the app binds to
nothing and the mod matches itself (the jobs popup, the file tree), or the
field is a mod of its own (`mods/keys-help`). See `lib/README.md`, "Keys".

`"ctrl-g": "terminal"` in a popup's section (`mod:tv`, `mod:picker`,
`mod:auto-title`, `mod:over9k-switcher`) takes the prefix key back there, so
the popup gets `ctrl-g` itself (a television channel can bind it: `herdr-zoxide`
opens lazygit with it).

The prefix mod is the exception: only `ctrl-g` is in `mod:prefix`, and the keys
after it are a tree in the `mod:prefix-tree` section, because a key bound in the
app arrives as a command without the layer it was pressed in. An entry is
`"key": "prefix.<action>"` (`prefix.tv:<channel>` opens that television
channel) or `"key": { "_name": "Find", ... }`, a layer that waits for the next
key and lists its keys (nesting works). The agent keys `1`-`9` are listed as one
first entry, `1-9`, of the other keys. The space keys `r` `t` `y` `u`
(`prefix.space-<key>` goes to the space marked on it) are a block of their own
above them, listed only when a space is marked on them, with a line between
(`ROOT_GROUPS` in `mods/prefix/main.js`, not in `keys.json`: the app drops the
whole file on a value it doesn't know as an action). Backspace goes one layer
up, Esc cancels. The popup looks like neovim's which-key, in the bottom right
corner (`mods/prefix/mod.json` puts its `at` far outside the window, which the
app clamps to the corner, as `auto-title` does), growing up and to the left: the
path, then the keys of the layer in columns (`key ➜ what`, layers in purple with
a `+`). The list appears only after a short pause without a key press
(`LIST_DELAY` in `mods/prefix/main.js`), in a layer too, so a quick `prefix` `f`
`f` doesn't flash it; until then a small `prefix › Find…` shows. Once a list has
shown, the next layers show theirs at once, like which-key.

## herdr-run in the app

`herdr-run` (from `~/.config/herdr/local-plugins/herdr-task-runner`) hands over
to `~/.config/herdr-app/bin/herdr-app-run` when it runs in an app terminal, so
television channels and bindings keep calling `herdr-run`. In the TUI nothing
changes. `HERDR_RUN_TARGET=tui|app` forces one side. `herdr-app-run --help`
lists the options; `--dry-run` prints the exact `herdr-app do` and `hc` calls.
It needs bash, python3, `herdr-app` and `hc`.

Supported, with the TUI's meaning: default (idle shell, else new tab), `--tab`,
`--job`, `--split`, `--here`, `--workspace`, `--work-dir`, `--cwd`,
`--background`, `--reuse`, `--keep`, `--linger`, `--ask`, `--ask-if`, `--edit`,
`--track-dir`. Differences:

- `--track-dir` (only with `--work-dir`) runs `zoxide add` for the directory on
  the machine it is on (a connected machine's call runs in the background, so a
  slow machine doesn't delay the jump).

- `--reuse` compares the program and directory, not the arguments (`hc` doesn't
  report the command line).
- One machine counts per run, the target: `HERDR_MACHINE` when it is set (empty
  for this computer), else the machine of the focused terminal (or `--from`).
  `--reuse`, `--shell`, `--workspace` and `--work-dir` only look at the
  target's terminals. Of the machines, only the target is asked what its
  terminals run (`hc get`; this computer's always are), so a command never
  waits for another machine. A new tab or split from a
  machine's terminal opens in its directory there. An idle shell on a machine
  is typed into only by `--workspace`/`--work-dir`; elsewhere a new tab opens
  (`hc send` waits for ~3 s of quiet).
- `--edit` finds a running nvim by its socket, named after the app terminal
  (`nvim/lua/plugins/herdr/server.lua`), so an nvim started before that change
  isn't found until it is restarted. One whose directory contains the file wins
  in any space; else one in the focused space; else a new tab.
- Done/failed marks are in the jobs panel, not in the agents list; no
  "Started in background" toast.
- With `--linger`, `k` keeps the tab and any other key closes it at once.
- A terminal counts as idle when its foreground program is an interactive
  shell (not a `sh -c` wrapper, not an agent). It comes from `hc get`; `hc ls`
  only knows the terminal's own program.
- The command is typed through a short `hc attach` (under a pty, the terminal's
  own size). `hc send` and `hc keys` wait ~3 s for quiet, which made a command
  typed right after quitting a program lag. If the attach fails it falls back to
  `hc send`. Half-typed text at the prompt is dropped first with Ctrl-C (only an
  idle terminal is typed into, so nothing running is stopped; not on a connected
  machine, whose terminals get `hc send` without it). The line
  starts with a space, so atuin (and zsh with `HIST_IGNORE_SPACE`) doesn't keep
  what a key binding typed in the history. `--history` types it as it is (the
  jobs popup's Run again: the command goes to the top of the history).
- A focused terminal on a connected machine is never typed into (`hc send`
  waits ~3 s for quiet), so the command opens in a new tab there; only
  `--workspace`/`--work-dir` type into an idle shell of the machine. A machine
  terminal that doesn't answer `hc get` never counts as idle.
- `--idle` is the app's own: the focused terminal if it is idle, else the first
  idle one of the focused space (it goes on screen), else a new tab. With a
  command it is typed there, after a line `cd -- DIR` when `--cwd DIR` is given
  and that terminal is elsewhere (typed with a leading space, so it is never in
  the history); a new tab opens in DIR. With `--from` a terminal of another
  space, that space is the one and it comes on screen. The jobs popup's Run
  again uses it.
- `--shell` (`prefix k` falls back to it) goes to the next shell-like
  terminal of the focused space after the focused one, wrapping around, and
  takes no command. Two kinds count: a plain shell you opened yourself (the
  terminal started as just the shell, `hc get` argv), busy or not, so a
  program typed into it counts; and a tab this script opened for a job (a
  `--job` run, a television channel's script, `ssh`, `python`). A tab it
  opened for a program with a key of its own (the `KEYED` list in the script:
  the apps and agents of `lib/tab-kind.js`, such as nvim, btop, yazi, claude)
  is skipped. With none of these, a new tab; when the focused terminal is the
  only one, it stays.
- `--from TERMINAL` takes that terminal as the focused one. The prefix mod uses
  it for the programs it starts (nvim, Claude, yazi, btop): the app reports no
  focused terminal while the popup has the keyboard, so the mod passes the one
  focused before it opened.

## herdr-run on connected machines

The app runs only on this computer; a connected machine (an `hc machine`,
such as a VM or container) has `hc` but no `herdr-app`. A program there that
calls `herdr-run` or `herdr-app-run` (lazygit's edit command in a popup, a
television channel's script) has no window to talk to, so the call is handed to
the host:

1. On the machine, `herdr-app-run` finds no app and sets the label
   `run.req.<id>` on its own terminal (the original arguments, the directory it
   was called in, the asking terminal from `$HERDR_APP_RUN_FROM`). A label per
   request, so two requests on one terminal at once don't clash. A process with
   no terminal of its own, such as a television channel's action (the tv mod
   runs it with `hc exec --on`), names one in `$HERDR_APP_RUN_VIA`; the tv mod
   sets it to the terminal that was focused, together with
   `HERDR_RUN_TARGET=app` and `HERDR_APP_RUN_FROM`. Without it such a process
   has no way to ask: `edit-file` would start `$EDITOR` with no tty and nothing
   would happen.
2. `hc` pushes label changes to this computer as events. `bin/herdr-app-remote`
   (started by `mods/remote-run/`, a block of 0 px in the layout) waits on
   `hc events`, so it reacts at once; nothing is polled. It checks the request,
   sets `run.ack.<id>` and runs `herdr-app-run` here with `HERDR_MACHINE`
   naming the machine, then sets `run.res.<id>` (`id`, `code`, `out`). The
   listener keeps the code it started with; the mod's `start` (every minute)
   replaces one that runs an older version of the script, so an update reaches
   it within a minute without restarting the app.
3. The caller prints the output and exits with the code, so `&& kill $PPID` in
   lazygit's config works as on this computer.

When no host answers within `HERDR_APP_RUN_ACK_TIMEOUT` seconds (default 2), a
caller in a terminal runs the command there as is; one that only borrowed a
terminal (`$HERDR_APP_RUN_VIA`) fails with a message instead, since a program
with no terminal would hang. The same goes for the options the host refuses
(see below): they run in place in a terminal, and fail without one. A request
left on a terminal by a client that died never runs later. The host and the
machine need the same version of both scripts: the label names are the
protocol.

`--edit` then works as it does here: an nvim of that machine whose directory
contains the file is focused and gets the file (`:drop`), else one in the same
space, else a new tab in the file's git root, in a space of that machine. Any
other command opens a new tab in one of its spaces, in the directory it was
called in (`--workspace` and `--work-dir`: see below). With `--reuse`, a
terminal of the machine in that space that runs the same program in the same
directory is shown instead (the program and directory are asked of the machine;
the client resolves the directory there, so symlinks match what `hc` reports).
The space is the asking terminal's or the focused terminal's when it is on the
machine, else one with a terminal in the file's directory, else the machine's
first.

The machine comes from the address of the terminal that set the label, never
from the request, and a request without an absolute directory is refused. The
host runs it only while the label still holds that request (a client that gave
up has withdrawn it). Only `--tab`, `--job`, `--background` (`--bg`), `--keep`,
`--linger`, `--reuse`, `--cwd`, `--edit`, `--line`, `--from` (taken as a
terminal of that machine), `--workspace`, `--work-dir`, `--track-dir`,
`--dry-run` and a command are accepted. `--workspace` and `--work-dir` only see
the machine's terminals and spaces: they go to a terminal of the machine in the
directory (an idle shell there gets the command, typed with `hc send`), else
create a space on the machine; `--track-dir` runs `zoxide add` there. The
listener refuses every other option: `--here`, `--ask` and `--ask-if` need the
asker's own terminal (the client leaves out an `--ask-if` that doesn't match),
and `--idle`, `--shell`, `--split` and `--history` are not limited to the
machine's terminals. The client doesn't even send them: see below.

Not done for a machine's request, and the workaround:

- `--idle`, `--shell`, `--split` and `--history` are not forwarded: called
  from a terminal of the machine they run in place, as before forwarding
  existed; a process that only borrowed a terminal (`$HERDR_APP_RUN_VIA`)
  fails with a message. The listener refuses them too (exit code 2).
- The default mode never types into an idle shell of the machine (`hc send`
  waits ~3 s for quiet): it always opens a new tab.
- Workaround: a television channel that needs these runs on the host
  (`[metadata] machine = "host"`, see "Things to be aware of"). There
  `herdr-app-run` sees every machine's terminals, and the channel reaches the
  machine itself with `hc exec --on` where it has to (the `herdr-zoxide`
  channel works this way). Programs that run on the machine, such as lazygit's
  popup, use the forwarding above, which is enough for `--edit` and for opening
  tabs.
- `--here` and `--ask` run on the machine itself, as before; they are not
  forwarded.
- Races: the client waits 2 seconds for the host's ack; a host that takes
  longer than that to see the request may still run it after the client has
  started the command itself (the host checks that the request is current just
  before it acks, which makes this rare, not impossible). A host exit code of
  250 is reported as 1 (the client reads 250 as "no answer").
- A host terminal with `$HC_TERMINAL_ID` set and the app closed waits the 2
  seconds on every call before the command runs in place.

Without an answer within 2 seconds (`$HERDR_APP_RUN_ACK_TIMEOUT`: the app is
closed, or the listener is not running) the request is withdrawn and the command
runs in place. The host may take 30 seconds (`$HERDR_APP_RUN_TIMEOUT`).
`$HERDR_APP_RUN_NO_FORWARD=1` turns forwarding off. One request per terminal at
a time. The machine needs `hc` (found through `$HC_BIN`, `PATH`, then
`~/.local/bin`) and this config's `herdr-app-run`; for reuse also the nvim
config with `server.lua` (its socket). `herdr-app-remote start|stop|status`
manages the listener by hand. `--dry-run` goes through the same path, so the
plan it prints is the host's.

## Tests

`tests/herdr-app-run.sh` runs `herdr-app-run` and `herdr-app-remote` against a
fake `herdr-app` and `hc` (local and machine terminals, forwarding, the host's
checks) and compares what they did with `tests/herdr-app-run.expected`.
`--update` rewrites that file (check its diff); a pattern runs only some cases
(`tests/herdr-app-run.sh 'remote-*'`). Nothing of the live session is touched.

## Mod guides

The longer descriptions are in [`mods/README.md`](mods/README.md):

- Panes and tabs on one key, and jump to what is waiting (`agents-tree`)
- Neovim panel (`mods/nvim/`)
- Television channels (`mods/tv/`)
- Copy mode (`mods/copy-mode/`)
- Review (`mods/review/`), also from neovim
- Jobs panel (`mods/jobs/`)
- Slack unread and Bitbucket pipelines (setup, tokens, behaviour)

## Things to be aware of

- **Mods and tv channels should work on local and remote machines.** Check
  both. Most act on the machine of the focused terminal (see `hc exec --on`,
  `HERDR_MACHINE` in `bin/herdr-app-run`). A tv channel can choose with
  `[metadata] machine`: `"focused"` (the default) runs its commands on the
  focused terminal's machine; `"host"` always runs them on this computer. Use
  `"host"` for a channel whose secrets are stored only on the host, or one
  that lists every machine itself and acts on the machine of the selected row
  (it can reach them with `hc exec --on` and show the machine as a badge).
  Channels about one project's files should stay on the focused machine.
- **`mods/spaces-tree/` is our own copy** of the shipped `spaces` mod, like
  the other copies (see the table above), so it can be changed. Keep the
  "what we changed" lines at the top of its `main.js` up to date.
- **A new tracked file needs a link.** Run `stow` as `install.sh` does, or the
  app won't see it. Don't use `stow --restow` for one file: it touches every
  other link too.
- **The app may replace a linked file with a real one** when it saves it itself
  (for example after a change in Settings). If an edit in the app doesn't show
  up in git, check that `~/.config/herdr-app/<file>` is still a link.
- **`over9k-switcher` is not tracked.** It is the unmodified mod from
  `github.com/herunan/herdr-over9k` (`over9k-switcher/mods/over9k-switcher/`),
  installed by hand: copy `mod.json`, `main.js` and `agent-name.js` into
  `~/.config/herdr-app/mods/over9k-switcher/` and check it with
  `cd ~/.config/herdr-app/mods && herdr-app check over9k-switcher`. Only its
  key bindings (`ctrl-tab`) are ours, in `keys.json`. It takes `ctrl-tab` from
  tab switching (`alt-]` and `ctrl-pagedown` still work).
- **Linked mod files reload only when the link is replaced.** The app watches
  `~/.config/herdr-app/mods/<name>/main.js`, not the file in this repo. After
  editing `mods/slack-unread/main.js`, run in that folder:
  `ln -s "$(readlink main.js)" .m && mv -T .m main.js`.
- **Popups (`l`, `t`, `s`) must be a modal `dialog`, not a `window` or a
  peek.** `mods/prefix/main.js` has a `POPUP_MODE` switch, `"dialog"` by
  default. A `kind: "window"` overlay appears at once but never gets the
  keyboard (no command focuses a terminal in an overlay), and a
  `terminal.peek` takes the keyboard but appears about 0.1 s late. An
  `openOverlay({ kind: "dialog", modal: true, ... })` over a hidden terminal
  (`hc run --bg --rm --no-parent`) is fast and takes the keyboard. Close the
  prefix popup before opening the dialog: closing it afterwards hands the
  keyboard back to the pane behind. Found in the lazygit mods of
  scarrillo/herdr-mods and kevinpita/herdr-lazygit.
