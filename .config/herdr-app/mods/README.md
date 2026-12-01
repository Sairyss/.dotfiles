# herdr-app mods

Details of the mods in this folder that are too long for the main
`../README.md` (layout, shipped-mod copies, third-party list, `herdr-run`).
Repo-wide rules are in `AGENTS.md`.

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

Every open neovim shows in the right panel (`rightbar`), at the top
(`mods/nvim/`, a block of the layout): the directory's name, the current file
and, on the right, the machine (for a connected one) and the number of buffers
with unsaved changes. Click a row to go to its terminal.

The button in the header (as the agents' sort button) groups the list by
machine, by space or not at all; the choice is remembered. A single group gets
no header.

Keys: `alt-,` / `alt-m` go to the next / previous neovim in the list
(`nvim.next`, `nvim.prev` in `keys.json`), wrapping around; `alt-i` / `alt-u`
do the same for agents.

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
`ctrl-g s` starts in the `herdr-zoxide` channel, `ctrl-g ctrl-g` in the
`fff-files` one (see below). It lists the channels,
the ones you used most first, then `custom` ones; a channel whose tools
(`requirements`) are missing is marked. Enter opens a channel:
type to filter, up/down (or `ctrl-n`/`ctrl-p`) to move, enter or a click to
run the enter action, `esc` to close.

`alt-m`, the icon next to Esc or the footer chip makes it full screen
and back to the usual size (`width` in `mods/tv/mod.json`). An overlay can't be
resized, so the popup is closed and opened again; the channel, source, filter
and selected entry are kept, so the results are the same. A channel that binds
`alt-m` keeps its own action.

`[preview] format = "markdown"` is ours, `tv` ignores it (the default is
`"ansi"`): what the channel's preview `command` prints. The command is run with
`TV_PREVIEW_FORMAT=<format>` and the app draws the output with its own view for
that format instead of parsing ANSI text: Markdown goes to a `TextView`
(selectable, links open in the browser, scrolls by itself; raw HTML is shown as
text). Another format is one entry of `TEXT_FORMATS` in `mods/tv/main.js`.
Without the variable the same command prints text for the terminal `tv`:
scripts pipe their Markdown through `render_markdown` (`lib/atlassian.sh`),
which does either.

What it reads from a channel: `source.command` (one command, a list, or
`{ name, run }` entries; `ctrl-s` or the tabs switch between them),
`source.display`, `source.output`, `source.no_sort`, `source.entry_delimiter`,
`preview.command` (ANSI colours are kept; for a channel without `format` it
gets `TV_PREVIEW_COLS`, the columns the preview pane holds, to wrap text at), `preview.format`,
`ui.layout`,
`ui.preview_panel.size` and `.header`, `[keybindings]` and `[actions.*]` with
`mode = "execute"` (closes, then runs) or `"fork"` (runs, then reloads the
list). The footer lists the channel's keys as chips; hover one for the
action's description. Templates are `{}` and `{split:SEP:N}` (`N`, `-N`,
`N..M`, with `|trim`, `|upper`, `|lower`, `|strip_ansi`). The filter takes
fzf's terms: `'exact`, `^prefix`, `suffix$`, `!not`.

`source.live_command` (not a tv key, tv ignores it) makes the channel ask a
command on every keystroke, with `{}` as the query, and keep its order instead
of filtering the list with the mod's matcher. The first list is that command
with an empty query; the plain `source.command` is only for tv. Some channels
use it for a ranking their own tool does, e.g. files ranked by
[fff](https://github.com/dmtrKovalenko/fff) through its C library
(`~/.config/television/scripts/fff-search`, which needs `libfff_c.so`: set
`$FFF_LIB`, or it finds the neovim plugin's build or one in
`~/.local/share/fff`). In plain `tv` such a channel lists the entries in the
tool's order, but tv's matcher filters and sorts them.

Machines: with a terminal of another machine focused, a channel's commands run
on that machine. A channel can set `[metadata] machine = "host"` to always run
on this computer instead (its secrets are only there, or it reaches other
machines itself); the default is `"focused"`.

Row decoration: some channels use these optional `[source]` keys, templates
like `display`, that tv ignores. A channel sets only the ones it wants; without
them a row is its `display` text.

- `color`: a status word. A bar in front of the row and the text take the
  colour and bar shape that `states` gives it. Empty: no bar.
- `states`: the rules that turn a status word into a colour and a shape, for
  `color` and for badge colours. The first rule whose `match` (a
  case-insensitive regex) finds the word wins. `color` is a palette name (red,
  green, amber, blue, purple, cyan, dim, or `none`), `shape` is `solid`
  (default), `dots`, `hollow` or `under` (a low line). The mod knows no status
  words: each channel brings its own rules, for example
  `states = [{ match = "^fail", color = "red" }]`.
- `title`: the bold part of the row.
- `title_max`: the widest the title gets in px (default 420, a number, not a
  template); a longer one is cut with "…".
- `detail`: the dim part after the title.
- `badges`: a list of small pills at the right edge, in this order. Each is a
  table of templates: `text` (empty: no pill), `color` (a palette name, or a
  status word run through `states`), an optional `icon` (a name from `ICONS` in
  `mods/tv/main.js`, else literal text) and an optional `max` width in px
  (default 140; longer text is cut with "…"). For example
  `badges = [{ text = "{split:\t:3}", color = "{split:\t:3}" }]`.
  Channels never hard-code a pill: they only describe it here.

`title` and `detail` replace `display` on screen only: filtering and
highlighting still use `display`, and the match positions are moved onto the
two parts (the detail is found in `display` first, then the title outside it).

Actions that type text into terminals (such as a channel's "paste the path"
keys) paste without Enter through `mods/review/paste.py`, so the text waits in
the prompt for you to finish.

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

## Copy mode (`mods/copy-mode/`)

A tmux-style copy mode. `ctrl-g y`, `ctrl-g [` or `ctrl-shift-y` (terminal)
opens it in the focused pane. It draws nothing: the cursor is a one-cell
native selection and a range is the pane's own highlight, so colours and fonts
stay right and `y` is the app's `terminal.copy` (no clipboard tool, works on
Wayland).

Keys: `hjkl` and arrows, `w b e` / `W B E`, `0 ^ $`, `{ }`, `g` / `G`,
`ctrl-u/d` (40% of a screen: the cursor jumps and the view scrolls only when the
cursor reaches its edge), `ctrl-b/f` and page keys (the view scrolls with the
cursor). `v` or `space` selects characters, `V` rows, and in visual mode
these objects: `il`/`al` (line), `au` (URL), `aa` (agent
resume command), `ii` (indent block), `i{`/`a{` (braces). `y` or `enter`
copies and leaves; with nothing selected `y` copies the row under the cursor.
`q` or `esc` leaves and restores the scroll position. `/` hands over to the
app's find bar (no `n`/`N`: the app has no next-match command for a mod).

Limits (from the app, not the mod): it reads at most 1000 history rows, only
the screen in full-screen programs, may be a cell off on complex Unicode, and
does not work in peeks or layout terminal blocks. A resize cancels it. Needs
app 0.1.16 or later (selection commands).

`c` comments on the selection (the row, with none, or the rows in `V` mode):
it leaves copy mode and hands the text to `mods/review/` through the capture
API ("Capture API" in `mods/copy-mode/main.js`). Copy mode knows nothing about
comments, agents or storage. To read the selection's text `c` briefly puts a
marker on the clipboard, copies, and puts the previous text back (an image in
the clipboard would be lost); `y` and the review panel's other buttons do not
touch it, except "Copy as Markdown".

It is one file because a mod's imports can't go through stow's links. The
text model is willfish's; the key table and the entry from the prefix popup
are ours. The first word motion (`w`, `b`, `e`) in a session flashes the
selection once: it measures where the buffer ends with the native selection
(willfish's way, done once here instead of on every motion).

## Review (`mods/review/`)

Comments on terminal text, collected and sent to an agent in one message.
In copy mode press `c` on a selection (or a row): a dialog shows the quote and
asks for the comment (Enter saves, Shift+Enter is a new line, Esc cancels).
The comment lands in the Review panel in the right panel (half of it) (`ctrl-g P` shows and
hides it; it opens by itself on the first comment).
`ctrl-g R` and `ctrl-g E` deliver them (`review.paste`, `review.send`); they
need the panel's block alive, so show it once after a start. Each card has
the quote, the comment, where it came from (click to go to that terminal; for
a neovim comment also to open the file at that line in that neovim), a tag,
and buttons to move it up or down, paste or send just that comment, edit and
delete.

Comments belong to a space: the panel (and `ctrl-g R` / `E`, history, Undo)
works on the shown space's comments, and switching space shows that space's
review. The space's name is in the panel header. A card has one header (its
number, the file and line or the folder, and the tag) and shows up to 5 lines
of code or text.

Tags are optional: none, Bug, Must fix, Question or Nit. Set one in the
comment dialog or click the tag on a card (it cycles); the message names it
(`## 1. [Bug]`). The order of the cards is the order of the message. "History"
in the header lists the last 20 batches that went out, with Restore.

Keys when the panel has the keyboard (`ctrl-g p` shows the panel and focuses
it; clicking it or `pane.go` onto it work too): `j` `k`
select a card, `J` `K` move it, `e` edit, `v` view its code or text in a popup
(the arrows button on a card does the same; `ctrl-g V` opens the selected, else
the newest, from anywhere), `t` tag, `d` delete, `p` / `s` paste
/ send all (`P` / `S`: the selected one only), `h` history, `?` a help
dialog with all keys (the "Help ?" link does the same; the actions carry no
key hints). `esc` goes back
from the history, else drops the selection, else returns the keyboard to the
terminal you came from.

"Deliver to" picks the agent: the one you chose, else an agent in the tab of the
newest comment, else one in its space, else the focused one. Two actions (text links under the cards):

- **Paste to chat** (`ctrl-g R`, the default): puts one Markdown message into
  the agent's prompt as a paste, without pressing Enter, and focuses it, so you
  read it, add to it and send it yourself. Use it for agents that are running; a
  program that never asked for bracketed paste would run each line. It goes
  through `paste.py`, a short `hc attach` that pastes like a person (`hc` has no
  paste-only command), so it works for agents on this computer only. Nothing
  touches the clipboard.
- **Send** (`ctrl-g E`): the same message, typed and submitted with `hc send`.

The message has every comment with its quote (in a fence the text can't close,
without the indent the lines share), or for neovim the file and lines. The
folder and branch are said once on a "Context" line, and per comment only when
they differ; ESC characters are removed. A blocked agent is refused
("nothing was sent"), and the comments are kept if delivery fails. After
either, the comments move to an archive and an Undo bar brings the batch back.
"Copy as Markdown" is the only thing that uses the clipboard; "Clear" asks
twice.

It is a layout block (`review`, in `rightbar` of `layouts/main-copy.json`, half of it) and the
same mod opens as the dialog. State is in the app's shared state, so comments
survive a restart: `review.items`, `review.archive` (last 20 batches),
`review.target`. A quote is what the native selection held (what `y` would
copy), so it is the text as the terminal shows it.

### From neovim

`<leader>ac` (normal or visual mode) opens a small floating window for a comment
(several lines: Enter is a new line, `Ctrl-s` adds, `Esc` cancels) on the
selected lines or the cursor's line; `<leader>as` does the same but pastes the
comment (its reference, then the comment after `>`) straight into an agent's
prompt, without the panel and without pressing Enter, then goes to that agent
(the agent in neovim's tab, else the only agent in its space, else the one you
pick from a list of the space's agents; on failure you get the error and the
comment is not kept); `<leader>ao` shows and hides the panel. The agent gets a
reference, not the code: `@herdr-app/README.md#L10-12`, relative to neovim's
working directory when the file is inside it. The panel card shows the code
instead, highlighted and read-only, under the file and lines. The keys and the
code are in `nvim/lua/plugins/herdr/app-review.lua` (loaded only inside the app,
by `config/options.lua`).

The hand-over is a file in `~/.config/herdr-app/data/review-inbox/`, then
`herdr-app do review.inbox` (after `layout.show` for the panel). The panel reads
that folder when it starts too, so a comment made while it was hidden is not
lost. Works for a neovim running in the app on this computer. The code in the
card is the buffer as it was when you commented; the agent reads the file as it
is on disk. The panel's language comes from the file's extension.

Not done: paste to agents on other machines; going to a file in a neovim on
another machine.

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

## Slack unread (`mods/slack-unread/`)

**Layout block.** `layouts/main-copy.json`
has it; another layout needs this in the `children` of `rightbar-lists`,
after `bitbucket-pipelines`:
`{"id": "slack-unread", "type": "block", "size": {"px": 28}, "min": 0,
"content": {"mod": "slack-unread", "props": {"block": "slack-unread"}}}`.
The block resizes itself (`layout.resize`) to fit its list, but a copy only
starts once its block is shown, so keep the starting size above zero. Props:
`channels` (`"mentions"` by default, `"all"`, `"none"`). Rows open the
conversation in the Slack desktop app when one is registered for `slack://`
links (`xdg-mime` and `xdg-open` needed), else in Slack's web client.

**Tokens come from the environment or the keyring, never a form.**
Store `SLACK_APP_TOKEN` (`xapp-`) and `SLACK_USER_TOKEN` (`xoxp-`) with
`secret-tool store --label=NAME Title NAME` rather than exporting them from
shell startup files. The mod reads them as the app sees them, else with
`secret-get NAME` (environment, then the keyring), else by asking your
login shell (`$SHELL -ic`), once per run. The `app_env` and `user_env`
props rename the variables. Without tokens, the block shows how to store
them, a button that links to a read-only Slack app manifest, and a Retry
button that looks again without restarting Herdr.

**List behaviour.** Slack has no "mark as read" for a user
token, so a message stays listed until you click or right-click its row, or
write in that conversation. `@here`, `@channel` and `@everyone` count as
mentions. Up to 40 conversations and the names looked up are kept in memory
only (never the message text), so a restart empties the list; "Clear" does
too. A token in the environment wins over one saved by the setup form.

## Bitbucket pipelines (`mods/bitbucket-pipelines/`)

**Settings come from the environment, else from the keyring.**
Missing values are looked up with
`secret-get NAME` (`~/.config/.zsh/scripts/secret-get`: environment, then
`secret-tool lookup Title NAME`; so shells don't have to export them on
every start), and only then by asking the login shell. Set `ATLASSIAN_EMAIL`
and `BITBUCKET_TOKEN`, with the scopes `read:pipeline:bitbucket` and
`read:user:bitbucket`, plus `BITBUCKET_REPO` (`workspace/repo`, as in the
repository's Bitbucket URL; no checkout is read, so the code can be on
another machine). Optional:
`BITBUCKET_PIPELINE_USERS` (comma-separated account ids; default is the
token's user). Git's SSH keys
can't be used, the REST API doesn't take them. Rows open the pipeline in the
browser. It refreshes every 10 minutes while the window is visible; the
refresh icon in the header refreshes now. It needs the same layout block as
Slack (`bitbucket-pipelines`).

## Shared code

Code several mods need is in `../lib/`, not copied into each mod. A mod can't
import it directly (stow links), so `bin/herdr-app-libs sync` puts real copies
next to the mod's `main.js`. How, and what is there: `../lib/README.md`. The
keys of a mod are in `keys.json`, see the main README.
