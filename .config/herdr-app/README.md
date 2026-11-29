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
| `keys.json` | Key bindings, including `ctrl-g` for the prefix mod |
| `settings.json` | Theme and other personal settings |
| `themes/tokyo-night.json` | The Tokyo Night theme |
| `layouts/main-copy.json` | Our layout (copy of `main`) with our mod blocks |
| `mods/prefix/` | Prefix key mod; program keys use herdr-app-run |
| `mods/status-bar/` | Status bar, hidden in the layout, code kept |
| `mods/sidebar-footer/` | Footer: no "Add machine", has date and time |
| `mods/spaces-tree/` | Spaces with their tabs nested below, tab count |
| `mods/agents-tree/` | Agents with sub-agents and background commands below |
| `mods/nvim/` | Open neovims (all tabs, machines) in the sidebar |
| `mods/jobs/` | Long-running commands in the sidebar, below the agents |
| `zsh/jobs.zsh` | zsh hook that publishes slow commands for `mods/jobs/` |
| `mods/slack-unread/` | New Slack messages in the sidebar, read-only |
| `mods/over9k-prompts/` | Timeline panel, ✕ hides it, `alt-t` shows it (herdr-over9k fork) |
| `mods/bitbucket-pipelines/` | Your last 3 Bitbucket pipelines in the sidebar |
| `mods/tv/` | Television channels as a native picker, see below |
| `bin/herdr-app-run` | `herdr-run` for the app, see below |
| `bin/tv-channels` | Prints the television channels as JSON (for `mods/tv/`) |
| `TODO.md` | Things to retry when upstream fixes land |

## Modified copies of shipped mods

The app rewrites its own mods on every start, so they can't be edited. These
are copies we changed and run instead (the layout points at them). They don't
get upstream fixes: now and then diff each one against the shipped mod in
`~/.config/herdr-app/mods/<upstream>/` and bring over what is worth having.
The first lines of each file say what was changed.

| Our mod | Shipped mod | What we changed |
| --- | --- | --- |
| `mods/spaces-tree/` | `spaces` | Tabs and panes as a tree, icons, running text, git row |
| `mods/agents-tree/` | `agents` | Sub-agents and background commands below, row sizes |
| `mods/sidebar-footer/` | `workspace-chrome` (footer) | No "Add machine", date and time |
| `mods/status-bar/` | `workspace-status` | Date and time at the right edge |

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

## Third-party mods

The app has no install command or lock file for mods, so this list is the
record. Add a line here whenever you copy a mod into
`~/.config/herdr-app/mods/`. Mods the app ships itself (`agents`, `tabs`,
`spaces`, ...) are not listed; they are the ones in
`~/.config/herdr-app/installed.json`.

| Mod | Source | Tracked here | Notes |
| --- | --- | --- | --- |
| `prefix` | Dot-Fun/herdr-mods | yes | Adapted, see `mods/prefix/` |
| `over9k-switcher` | herunan/herdr-over9k | no | Steps below |
| `over9k-usage` | herunan/herdr-over9k? | no | Source not noted |

To restore on a new machine: stow the tracked mods, then copy each untracked
one from its source into `~/.config/herdr-app/mods/<name>/`.

`over9k-usage` offers to turn on its Claude status line. Decline: it replaces
our `statusLine` (`~/.claude/statusline-command.sh`) in
`~/.claude/settings.json`. To undo it, run `setup.sh status off` in the mod's
directory.

## herdr-run in the app

`herdr-run` (from `~/.config/herdr/local-plugins/herdr-task-runner`) hands over
to `~/.config/herdr-app/bin/herdr-app-run` when it runs in an app terminal, so
television channels and bindings keep calling `herdr-run`. In the TUI nothing
changes. `HERDR_RUN_TARGET=tui|app` forces one side. `herdr-app-run --help`
lists the options; `--dry-run` prints the exact `herdr-app do` and `hc` calls.
It needs bash, python3, `herdr-app` and `hc`.

Supported, with the TUI's meaning: default (idle shell, else new tab), `--tab`,
`--job`, `--split`, `--here`, `--workspace`, `--work-dir`, `--cwd`,
`--background`, `--reuse`, `--keep`, `--linger`, `--ask`, `--ask-if`, `--edit`.
Differences:

- `--reuse` compares the program and directory, not the arguments (`hc` doesn't
  report the command line).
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
  `hc send`. Half-typed text at the prompt gets the command appended.
- A focused terminal on a connected machine is never typed into (its program is
  not visible from here), so the command opens in a new tab there.
- `--from TERMINAL` takes that terminal as the focused one. The prefix mod uses
  it (`f`, `n`, `i`, `m`): the app reports no focused terminal while the popup
  has the keyboard, so the mod passes the one focused before it opened.

## Panes and tabs on one key

`alt-h` / `alt-l` (`agents-tree.left` / `.right` in `keys.json`, handled by
`mods/agents-tree/`) go to the pane on the left / right. From the pane at the
edge they go to the previous / next tab. The app does not say whether
`pane.go` moved, so the mod looks at the focused pane a moment later. Like
`alt-y`, it needs the `agents-tree` mod to be running (sidebar shown).
`alt-[` and `alt-]` still move between tabs only.

## Jump to what is waiting

`alt-y` (`agents-tree.waiting` in `keys.json`, handled by `mods/agents-tree/`)
goes to the most recent agent that is done or needs input, or job that
finished or failed. The focused terminal is skipped. Each press takes one it
has not gone to yet, newest first, and starts over when all were visited. It
only works with a layout that uses the `agents-tree` mod (ours, not the
shipped ones).

## Neovim panel

Every open neovim shows in the sidebar between the agents and the jobs
(`mods/nvim/`, a block of the layout): the directory's name, the current file
and, on the right, the machine (for a connected one) and the number of buffers
with unsaved changes. Click a row to go to its terminal.

Keys: `alt-u` / `alt-shift-u` go to the next / previous neovim in the list
(`nvim.next`, `nvim.prev` in `keys.json`), wrapping around; `alt-i` /
`alt-shift-i` do the same for agents.

The app cannot see inside an nvim terminal buffer, so the claude running in
claudecode.nvim is reported through the same labels (`nvim.claude`, the state
that `claude.lua` reports to the TUI): the row's dot lights up while it works,
shows `!` when it needs you and turns to the done colour when it finishes,
until you look at that terminal.

The same claude is also an agent of the app, like one started in its own
terminal: `nvim/lua/plugins/herdr/app-agent.lua` writes its state to the
terminal as an OSC 7501 record (`state=working:app=claude-code`, the way agents
report to the app; `state=clear` when there is no claude), so it shows in the
Agents panel and counts in the tab's and space's status. It needs no `hc`,
so it works on connected machines too (plain `ssh` doesn't pass
`HC_TERMINAL_ID` on, so there it does nothing).

As with jobs, the mod watches nothing. The nvim config
(`nvim/lua/plugins/herdr/app-labels.lua`, loaded by `config/options.lua` inside
the app) publishes labels on its terminal: `nvim`, `nvim.cwd`, `nvim.file`,
`nvim.mod`, `nvim.claude` and `nvim.seen`. It refreshes `nvim.seen` every 30
seconds and the mod ignores labels whose `nvim.seen` has not changed for 100
seconds, so a crashed nvim disappears from the list by itself. A connected
machine needs `hc` and the same nvim config. An nvim started inside another
nvim's terminal is not listed.

## Television channels (`mods/tv/`)

A native version of `tv` for the channels in `~/.config/television/cable`
(`$TELEVISION_CONFIG` if set). `ctrl-g t` opens it (`mod.open:tv` also works);
`ctrl-g s` starts in the `herdr-zoxide` channel. It lists the channels,
the ones you used most first, then `custom` ones; a channel whose tools
(`requirements`) are missing is marked. Enter opens a channel:
type to filter, up/down (or `ctrl-n`/`ctrl-p`) to move, enter or a click to
run the enter action, `esc` to close.

What it reads from a channel: `source.command` (one command, a list, or
`{ name, run }` entries; `ctrl-s` or the tabs switch between them),
`source.display`, `source.output`, `source.no_sort`, `source.entry_delimiter`,
`preview.command` (ANSI colours are kept), `ui.layout`,
`ui.preview_panel.size` and `.header`, `[keybindings]` and `[actions.*]` with
`mode = "execute"` (closes, then runs) or `"fork"` (runs, then reloads the
list). The footer lists the channel's keys as chips; hover one for the
action's description. Templates are `{}` and `{split:SEP:N}` (`N`, `-N`,
`N..M`, with `|trim`, `|upper`, `|lower`, `|strip_ansi`). The filter takes
fzf's terms: `'exact`, `^prefix`, `suffix$`, `!not`.

Frecency: what you pick comes first before you type, in the channel list and
in each channel, and gets a bonus while filtering. Enter and `execute` actions
count as a use; `fork` actions (close, remove, ...) don't. A use halves in
weight every two weeks; 200 entries are kept per channel, in the app's shared
state (`shared.json`, not tracked). `frecency = false` or `no_sort` in a
channel's `[source]` turns it off for that channel.

Other keys: `ctrl-t` back to the channel list, `ctrl-r` reload the source.
Without an action on enter the entry goes to the clipboard (tv would print it
for the shell).

Sources, previews and actions run with `HERDR_RUN_TARGET=app` and
`HERDR_APP_RUN_FROM` set to the terminal that was focused. So `herdr-run` in a
channel's script places the command the way it does from a terminal, and a
script can ask `herdr_target` (`lib/herdr-run.sh`) whether it runs for the app
or the TUI: `herdr-zoxide` uses it to list and close the app's spaces instead
of the TUI's workspaces. They have no terminal of their own, so a script that
needs a tty has to go through `herdr-run`. Not supported:
multi-select, tv's mode and remote-control keys, `become`.

The channels are read by `bin/tv-channels` (python3 >= 3.11); the mod finds it
in `~/.config/herdr-app/bin`, which stow links file by file, so a new file
there needs `stow` again.

## Jobs panel

Commands that run longer than 5 seconds show in the sidebar below the agents
(`mods/jobs/`, a block of the layout): spinner and elapsed time while they run,
then done or failed with their duration, until you look at that terminal. Click
a row to go to its terminal, right-click it to dismiss it.

Nothing is watched by the mod. Two things publish a job as labels on its
terminal (`hc label`: `job`, `job.cmd`, `job.start`, `job.end`, `job.state`,
`job.until`):

- `zsh/jobs.zsh` for what you type. Source it from your zshrc (it does nothing
  outside the app). `.zsh/config.sh` sources it. Settings are environment
  variables, see the top of the file. Interactive programs (nvim,
  ssh, lazygit, claude, ...) are never jobs.
- the tabs `herdr-app-run` opens, which also show the time left of a
  `--linger`.
  `HERDR_APP_JOBS_THRESHOLD` applies to them too.

On a connected machine the jobs show too, from labels that machine's own `hc`
sets: it needs `hc` and `zsh/jobs.zsh` (sourced by `.zsh/config.sh`) there. A
tab that `herdr-app-run` opens on it runs the wrapper there. Typing
`herdr-run` in a remote terminal only runs the command in place, because the
window and `herdr-app` live on this computer.

Agents (any terminal whose program reports a status) are never jobs, however
they were started.

Timers move in steps of 5 seconds from the job's own start (5s, 10s, 15s, ...).

Differences from the TUI: no desktop notification of its own (the app's agent
notifications don't cover jobs), and a job that finishes in the terminal you
are looking at is dropped at once. With no job the block is a slim line, not
hidden: a mod copy only starts once its block is shown.

## Things to be aware of

- **Do not edit `mods/spaces-tree/`.** It is left as it is on purpose: neither
  people nor AI assistants should change its code, not even for a small
  cosmetic tweak such as an icon. If you need something different in the
  spaces list, ask first.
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
- **`mods/slack-unread/` needs a layout block.** `layouts/main-copy.json`
  has it; another layout needs this in the `children` of `sidebar-lists`,
  after `agents`:
  `{"id": "slack-unread", "type": "block", "size": {"px": 28}, "min": 0,
  "content": {"mod": "slack-unread", "props": {"block": "slack-unread"}}}`.
  The block resizes itself (`layout.resize`) to fit its list, but a copy only
  starts once its block is shown, so keep the starting size above zero. Props:
  `channels` (`"mentions"` by default, `"all"`, `"none"`). Rows open Slack's
  web client, which hands over to the desktop app when it is installed.
- **Slack tokens come from the environment or the keyring, never a form.**
  Store `SLACK_APP_TOKEN` (`xapp-`) and `SLACK_USER_TOKEN` (`xoxp-`) with
  `secret-tool store --label=NAME Title NAME` rather than exporting them from
  shell startup files. The mod reads them as the app sees them, else with
  `secret-get NAME` (environment, then the keyring), else by asking your
  login shell (`$SHELL -ic`), once per run. The `app_env` and `user_env`
  props rename the variables. Without tokens, the block shows how to store
  them, a button that links to a read-only Slack app manifest, and a Retry
  button that looks again without restarting Herdr.
- **`mods/bitbucket-pipelines/` reads everything from the environment,
  else from the keyring.** Missing values are looked up with
  `secret-get NAME` (`~/.config/.zsh/scripts/secret-get`: environment, then
  `secret-tool lookup Title NAME`; so shells don't have to export them on
  every start), and only then by asking the login shell. Set `BITBUCKET_USER`
  and `BITBUCKET_TOKEN` (or `BITBUCKET_PIPELINES_TOKEN`
  to leave the other alone), with the scopes `read:pipeline:bitbucket` and
  `read:user:bitbucket`, plus `BITBUCKET_REPO` (`workspace/repo`, as in the
  repository's Bitbucket URL; no checkout is read, so the code can be on
  another machine). Optional:
  `BITBUCKET_PIPELINE_USERS` (comma-separated account ids; default is the
  token's user). Git's SSH keys
  can't be used, the REST API doesn't take them. Rows open the pipeline in the
  browser. It refreshes every 10 minutes while the window is visible; the
  refresh icon in the header refreshes now. It needs the same layout block as
  Slack (`bitbucket-pipelines`).
- **How the Slack list behaves.** Slack has no "mark as read" for a user
  token, so a message stays listed until you click or right-click its row, or
  write in that conversation. `@here`, `@channel` and `@everyone` count as
  mentions. Up to 40 conversations and the names looked up are kept in memory
  only (never the message text), so a restart empties the list; "Clear" does
  too. A token in the environment wins over one saved by the setup form.
- **Linked mod files reload only when the link is replaced.** The app watches
  `~/.config/herdr-app/mods/<name>/main.js`, not the file in this repo. After
  editing `mods/slack-unread/main.js`, run in that folder:
  `ln -s "$(readlink main.js)" .m && mv -T .m main.js`.
- **`mods/prefix/main.js` has a `POPUP_MODE` switch.** See `TODO.md` for why
  it is not `"window"`.
