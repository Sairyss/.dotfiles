# herdr-app mods

Details of the mods in this folder that are too long for the main
`../README.md` (layout, shipped-mod copies, third-party list, `herdr-run`).
Repo-wide rules are in `AGENTS.md`.

## Panes and tabs on one key

`agents-tree.left` / `.right` (handled by `mods/agents-tree/`, not bound at the
moment) go to the pane on the left / right.
From the pane at the edge they go to the previous / next tab. The app does not
say whether `pane.go` moved, so the mod looks at the focused pane a moment
later. It needs the `agents-tree` mod to be running (sidebar shown). `alt-[` and
`alt-]` (and `ctrl-pageup` / `ctrl-pagedown`, `ctrl-shift-tab` and the wheel
over the tab bar) move between tabs only. All of them go in the order the tab
bar draws, terminals, then agents, then apps, and wrap around (`tab-groups.next`
/ `.prev`, `mods/tab-groups/`), not in the order the tabs were made.
`agents-tree` calls the same commands from the pane at the edge, so it needs the
`tab-groups` mod in the tab bar too.

## Sidebar panels from neovim

At the edge of neovim, `ctrl-h` / `ctrl-l`
(`nvim/lua/plugins/herdr/app-navigation.lua`) send `file-tree.focus` /
`review.focus` with `herdr-app do`. The panel takes the keyboard at once and
remembers the terminal that had it. Going back: `ctrl-l` / `alt-l` in the file
tree (`file-tree.leave`), `ctrl-h` / `alt-h` in the review panel
(`review.leave`), or Esc as before. The `alt` keys are bound in `keys.json`
(`mod:file-tree`, `mod:review`), so while one of these panels has the keyboard
they replace the app's `alt-h` / `alt-l` (`agent.prev` / `.next`). A panel that
is hidden has no mod running and refuses the command.

## Tab bar groups (`mods/tab-groups/`)

The tab bar sorts the tabs of the shown space by how you reach them:

- **Terminals** (`prefix k`): plain shells, tabs `herdr-run` opened for a
  job (bolt icon) and for a program with no key of its own (`ssh`). Named
  after the tab, else the job's command, else the folder. No numbers.
- **Agents** (`prefix j`): tabs with an agent in them, numbered `1`-`9`;
  `ctrl-1`..`ctrl-9` and `prefix 1`..`9` (`tab-groups.agent-N`,
  `prefix.agent-N` in `keys.json`) jump to them.
  `prefix j` (`prefix.agent-cycle`) and `tab-groups.agent-next` / `.agent-prev`
  step through the agents of the space (`.agent-prev` is not bound).
- **Apps**: one icon each at the right edge, hover for the name and folder.
  Their own keys (`prefix n`, `b`, ...) go to them.

Every agent has its own colour, in every space, to tell the chats apart at a
glance. The tab bar gives each agent tab a slot when it first sees it (the
least used of six theme hues, the lowest on a tie), keeps it for as long as the
tab lives and saves the map in shared state (`tab-groups.agent-colors`). The
colour is on the agent's number badge, its tab (border and tint when shown)
and its chat's header (`mods/pane-header/`: a mark, a tint and the name).
Red is the last slot, since it is also "blocked". With more agents than hues,
colours repeat.

The same header also shows, after the folder: the repo and branch (the repo is
looked up with git once per folder, on the pane's machine), a badge with the
machine's name for a pane on a connected machine, an agent's state with how
long it has been so (a spinner and its run time while it works, `Needs you
40s`, `done 3m ago`, `idle 1h`; from the tab's own clocks) and, as the last
item, `↓ N lines` when the terminal is scrolled up: click it to go back to the
bottom.

A job (typed in a shell or run by `herdr-run`) shows a spinner and its run
time while it runs, then a dot (done, or failed), as agents do. The app sees
only the `bash` wrapper `herdr-run` starts a program in, so `herdr-app-run`
labels the terminal `app=<name>` the moment the app creates it (the wrapper
repeats it once zsh has started, which also covers connected machines) and
the bar reads that (also the `nvim`
label of the neovim config). The table of known apps and their icons is
`APPS` in `../lib/tab-kind.js`. A tab started before the label existed stays
among the terminals until it is reopened (neovim excepted).

## Tab history (`mods/tab-history/`)

`alt-o` goes back and `alt-i` forward through the tabs you visited, like
neovim's `ctrl-o` / `ctrl-i` (`tab-history.back` / `.forward` in `keys.json`).
It works across spaces. A new visit drops what was ahead of the cursor, and a
tab appears once in the list (its older entry goes). Closing the focused tab,
by any means, returns to the last tab you were in in the same space instead
of its neighbour (when the space closes with it, to the previous tab of any
space).
A tab counts as visited once focus stays on it for 1 second, so tabs passed on
the way by a multi-step jump (`herdr-app-run` selects the space, then the tab)
are not recorded. The list holds 20 tabs and is kept in memory (not on disk),
so saving the mod's files empties it.

Keep that wait for every key that moves you on: a space key followed at once by
`prefix j` must leave the tab the space key landed on out of the history, or
going back stops at a tab you only skimmed. Only `alt-o` / `alt-i` and a click
on the panel record the tab you are on before they leave it (`flush()` in
`mods/tab-history/main.js`); `toggle` and `enter-*` must not call it.

`prefix v` (`prefix.tab-toggle`, `tab-history.toggle`) toggles between the
last two tabs: the same key again comes back (1, 3, `v`: 1, `v`: 3). It goes
by recency, so right after `alt-o` it may go to a tab ahead of the cursor.
Nothing is focused while the prefix popup closes, so it uses the last focus
the mod saw.

`prefix X` (`prefix.tab-close`, `tab-history.close`) closes the focused tab
after going to the latest tab of the history in the same space; when it was
the space's last tab, to the latest tab of any space. It selects first and
closes second, so it does not depend on observe() guessing after the close.

`prefix j` / `prefix k` (`tab-history.enter-agent` / `.enter-terminal`) use
the history to get into a group: from a tab that is not an agent (not a
terminal), `prefix j` (`prefix k`) goes to the latest agent (terminal) tab of
the shown space from the history, as a normal visit. From one that is, or with
none in the history, it cycles in the group's order (`tab-groups.agent-next`,
`herdr-app-run --shell`). A new group is one more entry in `ENTER` in
`mods/tab-history/main.js`.

Each row shows the icon of what runs in the tab (agent, app or shell,
`lib/tab-kind.js`).

Optional panel: the `tab-history-panel` block of the layout (hidden; show it
with the command palette entry "Toggle Tab history panel") lists the history
in the sidebar, newest first (at most 5; further back only when `alt-o` has
taken you past them), with the current tab highlighted and the entries
`alt-i` would go to dimmed. The header folds it to one line, a click on a row
goes there and moves the cursor to it. It is the same mod with the props
`view: "panel"` and `block`. Both copies use one history object kept at
module level in `main.js`, so nothing is sent through shared state (the app
saves that to disk); only the panel's fold state is saved. The panel looks
every 400 ms whether the history changed (a number compare). It uses the
shared panel header (`shared-ui.js`, copied by `herdr-app-libs sync`).

The tracking copy draws nothing; it needs a running copy, which the layout
provides with a zero-size block (`tab-history` in `layouts/main-copy.json`).
It follows the focused tab in `render()`, which the app calls on every focus
or tab change, so there is no polling. A key command may be handed to the
panel copy when that is shown, or to both copies; it runs once either way.
`alt-i` used to be `agent.next`; `alt-up` / `alt-down` do that now.

## Spaces on keys (`prefix r` `t` `y` `u`)

Like neovim's harpoon, for four spaces: `prefix M` then one of `r t y u` marks
the current space on that key, and `prefix r` (and so on) goes to the space
marked on it. A space has one key and a key one space: marking moves an older
mark away. A key with no space only shows a short notice. The marks are the
shared state `space.marks` (`{ key: space id }`, `prefix.space-<key>` and
`prefix.space-mark-<key>` in `keys.json`), so they survive a restart as long as
the space does; a mark of a closed space is simply ignored. Only the prefix keys
go to a marked space (there are no alt keys for them). `alt-j` / `alt-k` go to
the next / previous space by position (`space.next` / `space.prev`), `alt-l` /
`alt-h` (and `alt-down` / `alt-up`) to the next / previous agent in any space
(`agent.next` / `agent.prev`).

The spaces list (`mods/spaces-tree/`) shows the key in the square before a
space's name (it replaces the first letter or emoji; a worktree row shows it
after its branch icon); a space with no key has a dot in the square. The
collapsed rail shows the key in place of the number. The prefix popup lists the
keys as a group of their own and shows the name of the space on each (and, in
the `M` layer, whose mark a key would replace).

## Jump to what is waiting

`prefix h` (`prefix.waiting` in `keys.json`, which runs
`agents-tree.waiting`, handled by `mods/agents-tree/`) goes to the newest agent
that is done or needs input, or job that finished or failed. The
focused terminal is skipped. Each press takes one it has not gone to yet,
newest first, and starts over when all were visited. Ones in the focused space
come before those in other spaces (each group newest first). When nothing is
waiting it goes the same way through the agents and jobs that are working
(newest start first); waiting ones always come first. It only works with a
layout that uses the `agents-tree` mod (ours, not the shipped ones).

## Neovim panel

Every open neovim shows in the left panel (`sidebar`), below the tab history
(`mods/nvim/`, a block of the layout): the directory's name, the current file
and, on the right, the machine (for a connected one) and the number of buffers
with unsaved changes. Click a row to go to its terminal.

The button in the header (as the agents' sort button) groups the list by
machine, by space or not at all; the choice is remembered. A single group gets
no header.

Keys: `prefix l` (`prefix.nvim-next`, which runs `nvim.next`) goes to the next
neovim in the list, wrapping around. `nvim.next` / `nvim.prev` can be bound in
`keys.json` too (no key has `nvim.prev` now). `alt-up` / `alt-down` and `alt-l`
/ `alt-h` go through the agents.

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
(`$TELEVISION_CONFIG` if set). `ctrl-g s s` opens it (`mod.open:tv` also works);
`ctrl-g d` starts in the `herdr-zoxide` channel,
`ctrl-g ctrl-g` (or `ctrl-g f f`) in the `fff-files` one (see below). It
lists the channels, the ones you used most first, then `custom` ones; a
channel whose tools (`requirements`) are missing is marked. Enter opens a
channel:
type to filter, up/down to move (a single step wraps
around at the first and last row), `ctrl-d`/`ctrl-u` half a page (channels
must not bind them), `pageup`/`pagedown` scroll the
preview by half its height (as in tv and tv-fzf) and `shift-up`/`shift-down`
by a line (as in tv-fzf); without a preview the page keys move 10 rows, and a
markdown preview ignores them (it scrolls with the wheel only), enter or a click to run the enter action, `esc`
to close.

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
scripts pipe their Markdown through `render_markdown` (`lib/preview.sh`),
which does either.

What it reads from a channel: `source.command` (one command, a list, or
`{ name, run }` entries; `ctrl-s` or the tabs switch between them),
`source.display`, `source.output`, `source.filter_order`,
`source.frecency` and `source.frecency_key` (see "Frecency" below),
`source.entry_delimiter`,
`preview.command` (ANSI colours are kept; for a channel without `format` it
gets `TV_PREVIEW_COLS`, the columns the preview pane holds, to wrap text at),
`preview.format`, `preview.query = true` (the command gets `TV_PREVIEW_QUERY`,
the filter text, and runs again when the filter changes: `bat-line` marks its
ripgrep matches), `preview.group` (a template: rows with the same value, such
as the matches of one file, keep the preview on screen, undimmed, until the
next one is drawn, so stepping through them doesn't flash),
`preview.prefetch = false` (the next row's preview is otherwise made ahead,
in the direction you move, so stepping shows it at once; turn it off for a
preview that costs an API call), `preview.offset` (a template giving the
1-based line the preview scrolls to), `ui.layout`,
`ui.filter_help` (the hint line under the filter),
`ui.preview_panel.size` and `.header`, `[keybindings]` and `[actions.*]` with
`mode = "execute"` (closes, then runs) or `"fork"` (runs, then reloads the
list; a failure shows as a toast with the command's error). The footer lists
the channel's keys as chips; hover one for the action's description.
Templates are `{}`, `{split:SEP:N}` (`N`, `-N`, `N..M`, with `|trim`,
`|upper`, `|lower`, `|strip_ansi`) and `{N}` alone, tv's shorthand for
`{split: :N}` (`git show '{0}'` runs on the entry's first word).
A `live_command` only gets `{}`: its `{1}` stays an argument of its script.

The filter speaks fzf's extended search in every channel
without a `live_command` (with one, the query goes to that command and the
filter's words only mark the rows). Words must all match; a capital makes a
word case sensitive.

The words are matched and ranked by fzf itself: the mod writes the rows of the
list once to files in a private folder (`mktemp -d` in `$XDG_RUNTIME_DIR`,
which is memory only, else `/tmp`; never under `~/.config`), because the
host's `exec` can't feed a command's stdin. The rows go in parts of 300,000
characters, as the host writes at most 1 MiB a file. It runs `fzf --filter` on
them for every query, after a short pause in typing. fzf searches every row,
but only its best 1,000 matches come back and are drawn, in fzf's order; the
count then says so: `1000 of 6444 / 19859` (shown, matches, rows). The folder
is removed when the picker closes. If the files can't be written or fzf fails,
the mod's own matcher filters that query instead, and a toast says why (once
per picker); after three failures in a row it filters for the rest of the
picker. That needs
`fzf` on this computer (`$TV_FZF_BIN`, else `PATH`, else `~/.local/bin`,
`~/.fzf/bin`, `/opt/homebrew/bin` or `/usr/local/bin`). `FZF_DEFAULT_OPTS` is
cleared for it, so the query language stays the one below. A channel with a
`live_command`, and a computer without fzf, use the mod's own matcher, a port of
fzf's scoring:
the best alignment of the letters wins, more points for the start of a word and
for runs of letters, a cost for gaps. `filter_order = "source"` in a channel's
`[source]` keeps the order of the list among the matches instead (a list that
is newest first, like the git branches, stays newest first while you type).
`no_sort = true` in a channel is for the `tv` CLI, whose own sorting is worse
than this: the mod ranks every channel with its filter.

| Word | Matches |
| --- | --- |
| `foo` | the letters in order (fuzzy) |
| `'foo` | the text `foo` (exact) |
| `'foo'` | `foo` as a whole word |
| `^foo` / `foo$` / `^foo$` | starts with / ends with / is exactly |
| `!foo` | does not contain `foo`; also `!^foo`, `!foo$`, `!'foo'` |
| `a \| b` | `a` or `b` (an OR group; the others are AND) |
| `a\ b` | a space inside a word |

A channel with `live_command` may have its command's own language: a search
channel can pass the words to ripgrep, as a regex plus `ext:js`, `path:src`,
`type:py`, `!` forms and `-w -F -i -s` (see `scripts/lib/text-query.sh`).

`source.live_command` (not a tv key, tv ignores it) makes the channel ask a
command when typing pauses, with `{}` as the query, and keep its order instead
of filtering the list with the mod's matcher (`source.live_highlight = false`
stops it marking the rows with the filter's words). One runs at a time: a
query typed meanwhile waits for it, up to a second, then starts anyway. The
first list is that command with an empty query; the plain `source.command` is
only for tv. Some channels use it for a ranking their own tool does, e.g.
files ranked by [fff](https://github.com/dmtrKovalenko/fff) through its C
library (`~/.config/television/scripts/fff-search`, which needs `libfff_c.so`:
set `$FFF_LIB`, or it finds the neovim plugin's build or one in
`~/.local/share/fff`; `~/.config/television/scripts/fff-install` downloads the
prebuilt one there, or builds it with `--build`). In plain `tv` such a channel lists the entries in the
tool's order, but tv's matcher filters and sorts them.

Machines: with a terminal of another machine focused, a channel's commands run
on that machine. A channel can set `[metadata] machine = "host"` to always run
on this computer instead (its secrets are only there, or it reaches other
machines itself); the default is `"focused"`.

Row decoration: some channels use these optional `[source]` keys, templates
like `display`, that tv ignores. A channel sets only the ones it wants; without
them a row is its match text: `filter`, else `display`, else the title and the
detail.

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
  template); a longer one is cut with "…". Only used until the list is
  measured: then the title gets all the room the badges leave and is cut only
  when it does not fit.
- `detail`: the dim part after the title. It gets the room the title leaves:
  a long title hides it rather than being cut for it (tv-fzf does the same).
- `program`: a program's name or key, e.g. the `app` an agent reports. The
  row then starts with that program's icon from the app's program table, as
  the agents list draws it. Only programs of agents the app lists right now
  have one; unknown or not running: no icon.
- `badges`: a list of small pills at the right edge, in this order. Each is a
  table of templates: `text` (empty: no pill), `color` (a palette name, or a
  status word run through `states`), an optional `icon` (a name from `ICONS` in
  `mods/tv/main.js`, else literal text) and an optional `max` width in px
  (default 140; longer text is cut with "…"). For example
  `badges = [{ text = "{split:\t:3}", color = "{split:\t:3}" }]`. An optional
  `format` (not a template) shortens the text on the pill, the colour still
  comes from the full word: `"age"` turns git's relative dates into `3d`,
  `2w`, `4mo`, `1y` (`now` for seconds), `"short"` turns `ahead 2, behind 1`
  into `↑2 ↓1`, `gone` into `✗` and file status words into lazygit's letters
  (`M`, `A`, `D`, `R`, `?`, `U`, `!`). Other values: the text as it is.
  tv-fzf draws pills with the same table.
  Channels never hard-code a pill: they only describe it here. A badge is a
  column: every row gives it the same width (the widest text of the first 200
  rows, at most `max`), so the pills line up, and a row without the badge
  leaves its place empty. Together the columns take at most half of the row,
  or what the longest title leaves; when they don't fit, the widest shrinks
  first and the last ones are dropped.

`title` and `detail` replace the text on screen only: filtering and
highlighting use the match text, and the match positions are moved onto the
two parts (the detail is found in it first, then the title outside it).
`filter` is a template for the text the filter matches and highlights; it
comes before `display` (which a channel that colours its list for television's
own picker doesn't have). Without either, it is the title and the detail. fzf's
`^` and `$` anchor to its start and end, so the file channels put the file
name first: `^foo` is a name that starts with foo. tv ignores `filter`;
tv-fzf searches the same text (past the right edge of its rows, so it shows no
highlights there).

Such channels end their rows with U+001E (`entry_delimiter`) and the mod gets
them from `scripts/tv-rows` or `file-rows --ansi` as plain rows, because
everything the mod runs has `HERDR_RUN_TARGET=app`; see television's README.

Actions that type text into terminals (such as a channel's "paste the path"
keys) paste without Enter through `mods/review/paste.py`, so the text waits in
the prompt for you to finish.

Frecency: in the channel list, what you open comes first before you type and
gets a bonus while filtering (kept in the app's shared state, `shared.json`,
not tracked). In a channel, only with `frecency = true` in its `[source]`
(missing or false: off). Its store is
`~/.config/television/scripts/tv-frecency`, shared with `tv-fzf`; tv keeps its
own. The list is ordered most used first, as `tv-fzf` orders it; while
typing, fzf ranks the matches and equal ones keep that order. The mod ranks
nothing itself. An entry is known by its row without colours, or by the
`frecency_key` template when parts of the row change or must not be stored
(a line number, a value). Enter and `execute` actions count as a use; `fork`
actions (close, remove, ...) don't. A use halves in weight every two weeks;
200 entries are kept per channel.

Copying: actions run with `TV_CLIPBOARD=stdout`. A script that copies
(`copy_text` of `~/.config/television/scripts/lib/clipboard.sh`) then prints
the standard OSC 52 sequence on stdout instead, and the mod puts its text on
the app's clipboard, so a copy works when the action ran on another machine
too. Outside the mod `copy_text` uses wl-copy, xclip or pbcopy, and OSC 52 to
the terminal over SSH or where there is none (herdr-app's terminals take it).

Other keys: `ctrl-t` back to the channel list, `ctrl-r` reload the source,
`ctrl-k`/`ctrl-j` (or `ctrl-up`/`ctrl-down`) the previous/next filter from
the history. Each channel, and the channel list, keeps its last 20 filters in
shared state (`tv.history`). A filter is saved when you leave it: when a
channel opens, you go back to the list, or the popup closes (also by an
action). Stepping past the newest one gives back what you typed, and typing
ends the stepping. A channel that binds one of these keys keeps its own
action; the other pair still steps through the history.
Without an action on enter the entry goes to the clipboard (tv would print it
for the shell).

Sources, previews and actions that run on this computer get
`HERDR_RUN_TARGET=app` and `HERDR_APP_RUN_FROM` set to the terminal that was
focused (on another machine, through `hc exec --on`, they get neither: that
machine's own herdr places commands, and `file-actions paste` and `agent` can't
work there). So `herdr-run` in a
channel's script places the command the way it does from a terminal, and a
script can ask `herdr_target` (`lib/herdr-run.sh`) whether it runs for the app
or the TUI: `herdr-zoxide` uses it to list and close the app's spaces instead
of the TUI's workspaces. They have no terminal of their own, so a script that
needs a tty has to go through `herdr-run` (an editor: `scripts/edit-file`).
Not supported: multi-select, tv's mode and remote-control keys, `become`.

The channels are read by `bin/tv-channels` (python3 >= 3.11); the mod finds it
in `~/.config/herdr-app/bin`, which stow links file by file, so a new file
there needs `stow` again.

## Copy mode (`mods/copy-mode/`)

A tmux-style copy mode. `ctrl-g Y` (`prefix.copy-mode`) opens it in the
focused pane. It draws nothing: the cursor is a one-cell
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

It is one file, as upstream: nothing in it is shared with other mods (if
that changes, move it to `lib/`, see "Shared code"). The text model is
willfish's; the key table and the entry from the prefix popup
are ours. The first word motion (`w`, `b`, `e`) in a session flashes the
selection once: it measures where the buffer ends with the native selection
(willfish's way, done once here instead of on every motion).

## Review (`mods/review/`)

Comments on terminal text, collected and sent to an agent in one message.
In copy mode press `c` on a selection (or a row): a dialog shows the quote and
asks for the comment (Enter saves, Shift+Enter is a new line, Esc cancels).
The comment lands in the Review panel in the right panel (half of it)
(`ctrl-g P` shows and hides it; it opens by itself on the first comment).
`ctrl-g R` and `ctrl-g E` deliver them (`review.paste`, `review.send`); they
need the panel's block alive, so show it once after a start. Each card has
the quote, the comment, where it came from (click to go to that terminal; for
a neovim comment also to open the file at that line in that neovim), a tag,
and buttons to move it up or down, paste or send just that comment, edit and
delete.

Comments belong to a space: the panel (and `ctrl-g R` / `E`, history, Undo)
works on the shown space's comments, and switching space shows that space's
review. The space's name is in the panel header. A card has a stripe in its
tag's colour, one header (a fold arrow, its number, the file and line or the
folder, and the tag), the comment, and what it is about. Code (from neovim, or
diff lines from the annotate mod) is drawn by `lib/diffview.js`: line numbers,
syntax colours from `delta` when installed, red and green rows for diff lines,
up to 8 lines, without the indent all its lines share; a part of an agent's
answer (commented in the annotate mod) is rendered as Markdown, scrolling past
about 150 px; terminal text shows up to 5 lines. Space folds the selected card
to its header and the comment's first line (shift-Space: all of them, or opens
them all), as does the arrow.

Tags are optional: none, Bug, Must fix, Question or Nit. Set one in the
comment dialog or click the tag on a card (it cycles); the message names it
(`## 1. [Bug]`). The order of the cards is the order of the message. "History"
in the header lists the last 20 batches that went out, with Restore.

Keys when the panel has the keyboard (`ctrl-g p` shows the panel and focuses it;
clicking it or `pane.go` onto it work too): `j` `k` select a card, `J` `K` move
it, Space fold it, `e` edit, `v` view its code or text in a popup (the arrows
button on a card does the same; `ctrl-g V` opens the selected, else the newest,
from anywhere), `t` tag, `d` delete, `p` / `s` paste / send all (`P` / `S`: the
selected one only), `h` history, `?` a help dialog with all keys (the "Help ?"
link does the same; the actions carry no key hints). `esc` goes back from the
history, else drops the selection, else returns the keyboard to the terminal you
came from.

"Deliver to" picks the agent: the one you chose, else an agent in the tab of the
newest comment, else one in its space, else the focused one. Two actions (text
links under the cards):

- **Paste to chat** (`ctrl-g R`, the default): puts one Markdown message into
  the agent's prompt as a paste, without pressing Enter, and focuses it, so you
  read it, add to it and send it yourself. Use it for agents that are running; a
  program that never asked for bracketed paste would run each line. It goes
  through `paste.py`, a short `hc attach` that pastes like a person (`hc` has no
  paste-only command), so it works for agents on other machines too (their
  attach takes a little longer). Nothing touches the clipboard.
- **Send** (`ctrl-g E`): the same message, pasted the same way and then Enter.
  `hc send` is not used for it any more: it waits for about 3 seconds of
  quiet in the terminal, which an agent that keeps redrawing rarely gives, so a
  send hung. Only when the attach can't be made does it fall back to `hc send`
  (which also waits while a draft is in the prompt, up to a minute). Sent this
  way, text already in the prompt is not set aside: it goes out with the
  message.

The message has every comment with its quote (in a fence the text can't close,
without the indent the lines share), or for neovim the file and lines. The
folder and branch are said once on a "Context" line, and per comment only when
they differ; ESC characters are removed. A blocked agent is refused
("nothing was sent"), and the comments are kept if delivery fails. After
either, the comments move to an archive and an Undo bar brings the batch back;
the bar goes away by itself after 20 seconds (the history still has Restore).
"Copy as Markdown" is the only thing that uses the clipboard; "Clear" asks
twice.

It is a layout block (`review`, in `rightbar` of `layouts/main-copy.json`, half
of it) and the same mod opens as the dialog. State is in the app's shared
state, so comments survive a restart: `review.items`, `review.archive` (last
20 batches), `review.target`. A quote is what the native selection held (what
`y` would copy), so it is the text as the terminal shows it.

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

Not done: going to a file in a neovim on another machine.

## Annotate (`mods/annotate/`)

`prefix m` (or `alt-shift-f`) opens the focused agent's recent answers as
rendered Markdown in a popup under the pane header, with a cursor to select
parts and comment on them for Review. The popup does not dim the window; its
height and offset (`mod.json`, `POPUP_H` in `main.js`) are in pixels, tuned to
a maximized 1080p window. Bold needs a `ui_font` with real bold faces (a
variable font such as Adwaita Sans shows none).

The answer comes from a Claude Code hook (the final answer is the hook's own
`last_assistant_message`; only the in-between messages are read from the
transcript):
`claude/answers.mjs` (`Stop` and, with `prompt`, `UserPromptSubmit`, in the
Claude plugin, see "Claude Code hooks" in the README) adds each turn's final
answer, and the prompt that led to it, to a small file per terminal, the last
20, in `$XDG_RUNTIME_DIR/herdr-app-answers-<uid>/<terminal>.json` (RAM;
`/run/user/<uid>`, or `$TMPDIR` or `/tmp`, which may be a disk, when there is
no runtime dir; private to you either way, and it holds your prompts and
answers). The mod reads it with `exec`, on the machine the terminal is on, so
terminals on other machines work the same way as long as the plugin is
installed there too. Only Claude Code, and only answers finished after the hook
was installed (update the plugin as the main README says, then start a new
Claude session). The file is deleted when the session ends (`SessionEnd`).

It opens in the chat view: the last 10 answers one under the other, newest at
the bottom, each with your prompt above it. The answer the cursor is in is
drawn block by block, and every key of the single view below works on it
(`h`/`l` into lists and tables, `v`, `y`, `c`, ...); `j` past its last block
(or `k` before the first) moves into the next (previous) answer, `gg`/`G` go to
the first/last answer, a click moves the cursor into an answer. The other
answers are plain Markdown, with their comments under them. `z` (or the arrow
in an answer's title) folds the answer under the cursor into its title, which
then shows the answer's first line (and the number of comments on it); press it
again to open it. `Z` folds every answer but the current one (again, to open
them all). Nothing is folded by default, and folding scrolls nothing. `j`/`k`
step over a folded answer, and `y` copies it whole. `ctrl-t` switches between
the chat and the single view (on the same answer). `F` opens a third view,
the git changes of the agent's folder (staged, unstaged and untracked files,
whoever made them: Claude's tools, a command or you). It is the files list of
an answer, each file coloured by its state as in the `tv` file channels (staged
green, deleted red, renamed purple, untracked cyan, modified amber) with the
state's word and the `+`/`−` counts right after its name (as in the files of
every answer). `l` or `Enter` opens a file, `l` again its diff (long lines
wrap; a diff of over about 500 lines is built only around the cursor and
where the mouse wheel has gone, so keys stay quick; dragging the scrollbar
far can show a gap until the next key or wheel tick). The diff keys and `c`
to comment for Review work as below. A comment on the changes is kept with
the file's diff as it was: when the file changes it is no longer drawn
(Review still holds it). `S` opens all files, `r` reads git again, and `F`,
`Esc` or `ctrl-t` go back to the view you came from. Git runs from the top
of the agent's repository (on its machine too) when you open the view and
on `r`, so paths are relative to it; nothing polls it. The rest of this
section is about the single view.

Above each answer (in both views) two folded lines sum up its turn: the commands
Claude ran (`4 commands`, and how many failed) and the files it changed (`3
files +12 −3`; every edit of one file, by a tool or by a command such as `sed
-i`, joined into one entry). The cursor reaches them like a block: `k` above the
answer's first block (in the chat view also `j` from the answer before) lands on
them, and `j`/`k` walk the entries of an open group. `l` (or Enter, Space) opens
the group or the entry under the cursor: a command shows whole, a file shows its
diff. `h` closes it (on a closed entry it goes back to the group's line); `y`
copies the entry, or on a group's line all of it. `S` opens the cursor's
answer's files and moves the cursor there; again, every file opens, to read all
the changes in a row; again, they close. A click opens a group or an entry, and
`copy` on an open one copies its command or diff.  The diff is
`lib/diffview.js`: line numbers, red and green rows, the changed words in a
stronger tint, and syntax colours from `delta` when it is installed (without it,
the rest stays). `l` on an open file goes into its diff, with a line cursor:
`j`/`k`, `gg`/`G`, `ctrl-d`/`ctrl-u`, `v` to select lines, `y` to copy them
(without the `+`/`-` markers), `c` to comment on them, `d` to delete the
comments on them (or on the cursor's line), and `h` (or Esc) to leave; a click
on a line goes there too, shift-click selects. A comment on diff lines goes to
Review like the others, with the lines as its code and a reference
(`@path#L10-12`, "(removed lines)" for lines only the old file had) for the
agent; it is drawn under its lines until Review sends it. Search and handoff see
only the answer, not its steps.  Only the commands are kept, not their output (a
failed one is red, one sent to the background is marked so). A turn keeps up to
200 steps, and diffs of up to 6,000 characters each and 30,000 in all: past that
a file keeps its line without its diff. The hook collects them from
`PostToolUse` (Bash, Write, Edit, MultiEdit, NotebookEdit) into
`<terminal>.steps` next to the answers file, and `Stop` moves them into the
answer. What Claude wrote between tool calls is a third group, "messages"
(`{ t: "text" }` steps, up to 8,000 characters each and 30,000 per turn, the
rest counted in a "more" step): the hook reads the end of the transcript back to
the turn's prompt at each of those `PostToolUse` calls and at `Stop`, and stores
each message once (by its uuid; the final answer stays the answer). The cursor
reaches the group like the others (`k` above the first block, `l`, Enter, `y`);
`S` cycles the files, else the commands, else the messages.

While Claude works the popup shows the turn live: a card under the answers with
your prompt, a spinner ("Thinking…", then "Working…" once there are steps; the
spinner is the app's own, drawn by the GPU, so it costs no redraws) and the
latest messages, commands and file changes as they arrive. The final answer's
text only comes with `Stop`, and then replaces the card. This needs no extra hook data: `UserPromptSubmit` also
stores `promptAt` in the answers file, and the mod reads the answers file and
the `.steps` file in one `exec`, so it costs one round trip on a remote machine.
The mod polls every second while a turn runs and every 4 seconds otherwise (to
notice the next turn), and skips the read while the app window is hidden. A turn
that goes quiet for 10 minutes (cut short with Esc, which has no `Stop`) is
treated as finished. The view keeps your cursor on a poll; it follows the newest
answer only when the cursor was on it and no comment or handoff box is open. The
timings are `POLL_LIVE_MS`, `POLL_IDLE_MS` and `LIVE_STALE_MS` in `main.js`.

The live card also shows what the turn is doing and where it is. Its header has
a clock (time since you sent the prompt, redrawn every second while a turn runs)
and, when the jobs hook is on (`claude/jobs-plugin`, see "Jobs" below),
"Running" with the command Claude has been running for more than a few seconds
and how long, read from the job labels on its terminal; otherwise "Thinking…"
(pulsing) before the first step and "Working…" after. Claude's task list
(TodoWrite, stored by `answers.mjs todos` in `<terminal>.todos`) is drawn as a
TASKS strip: done/total, a bar, a check per finished item, a spinner on the one
in progress (its "doing" wording) and a ring for the rest, ten rows at most
around the current one. When the agent waits for you (the app's own `blocked`
status: a permission prompt or a question) a "Waiting for you" card with a
pulsing dot comes under the cards, and the header says "needs you"; there is no
key to jump to the agent, use your own. New cards and rows (steps, tasks,
sub-agents) fade in; what is already there when the popup opens does not. An
answer that arrives while the popup is open fades in block by block (each block
starts 90 ms after the one before, up to the twelfth), since its text only
exists once the turn ends and so cannot stream. When you have scrolled up and
something goes on below, a chip "↓ working · 3 new" floats at the bottom right;
click it, or press `G`, to go to the end; `j` (or `ctrl-d`) past the last block
of the last answer goes there too.

Sub-agents the agent runs (Claude Code's Task agents and background commands,
the same ones the agents sidebar lists under it) show in a "SUB-AGENTS" card
under the answers: a spinner and the name while one runs ("needs you" when it is
blocked), then a check and "done" with how long it ran, or a cross and "failed",
for a minute before it is dropped. They come from the app's live `terminals()`
list (the agent's `records` and the terminals it started), so no hook or file is
involved and agents on other machines work the same. The mod only knows what it
saw while the popup was open: one already running when it opened shows "done"
without a duration. The list is looked at on every poll tick (every second while
anything runs).

The popup follows you: when another agent gets the focus (`alt-h` / `alt-l`, the
prefix keys, a click) it switches to that agent within a third of a second, and
the header names the agent shown. A focus on something that is no agent (a
shell, a panel) changes nothing. It does not switch while a comment, search,
handoff or chat box is open, so what you are writing stays with the agent it was
about; an unsent chat message is kept per agent. This relies on the app
reporting the focus while the popup is open (`focused()`); `FOLLOW_MS` in
`main.js` is the check interval.

`P` pastes all of Review's comments into the agent shown (into its prompt,
nothing submitted) and `E` sends them (pasted and submitted), both also for
agents on other machines; the footer shows both buttons
(`P` with the count) when there are comments. The annotate mod does not build
the message: it makes the agent shown the one Review delivers to (the same
`review.target` as choosing it in Review's panel, which then stays chosen) and
runs Review's `review.paste` or `review.send`, so the message, the archive and
Undo are Review's. Review's panel must be alive (show it once after a start with
`ctrl-g P`); if the comments are still there 2.5 seconds later the popup says
so. A blocked agent is refused. In that message a comment on an answer quotes
the answer's Markdown as a blockquote with your comment below it as plain text;
a comment on terminal output keeps its code block.

The bottom bar shows, at its left, the agent's model and how much of its context
it has used (the model's name, a small bar and "ctx 42%", green below 60%, amber
from 60% and red from 85%; the model's name is bold red for Fable and bold
orange for Opus, dimmer for Haiku, the regular colour for Sonnet) and, next to that, the git branch of its folder (`⎇
main`, with a `*` when there are changes). Claude Code gives these to its status
line only, so `claude/statusline.sh` (the status line `bin/herdr-app-claude
install` sets when you have none) saves them next to the answers file as
`<terminal>.ctx`, and the mod reads them in the same `exec` as the rest. The
branch is the one the status line already finds, on the agent's own machine.
With a status line of your own, or on a machine where ours is not set, nothing
is shown. The reading is the one of the agent's last status line refresh, and
`SessionEnd` deletes it.

While the conversation is being compacted (`/compact`, or Claude Code's own when
the context fills) a "Compacting the conversation…" card with a spinner and a
clock sits under the answers ("Auto-compacting…" for the automatic one), and a
"Context compacted" note takes its place for a minute. It is driven by two more
hooks of `claude/answers.mjs`: `PreCompact` (`compacting`) and `SessionStart`
with the `compact` matcher (`compacted`), which set `compacting` and `compacted`
in the answers file; a `/compact` that was the whole turn ends with it. Claude
Code does not report what the compaction says, so only its start and end are
shown. A compaction whose end is never reported is dropped from the screen after
15 minutes.

A resumed conversation (`claude --resume`, `/resume`) has no answers yet, since
they are written at the end of a turn. `SessionStart` with the `resume` matcher
(`answers.mjs resume`) reads the last five turns (your prompt and the agent's
last text of each) from the transcript into the answers file, so the popup
shows them at once; it does nothing when the file already holds the session.
Steps and diffs of those turns are not restored.

`M` (or a click on the model's name in the bottom bar) opens the model switcher:
Sonnet, Haiku, Opus and Fable (the everyday one first) with a note on each, `Up`
/ `Down` or `1`-`4` to pick, `Enter` to switch, `Esc` to cancel. It sends
`/model <id>` to the agent (idle agents only), and the bar shows the new name
after Claude's next status line refresh. It is for Claude Code agents, and a
model counts as in use only when family and version match ("Opus 4.1" is not
"Opus 5.5"). The list is `MODELS` at the top of `mods/annotate/main.js` (the ids
are Claude Code's full model names). In a new conversation (no answer yet,
Claude Code only) the popup still shows the chat box, and the first message you
send opens the same list first: it asks which model to use, `Enter` on the model
already in use just sends, any other sends `/model`, waits for Claude to confirm
it (a new "Set model to" line on the screen, up to 12 s), and then your message,
and `Esc` keeps your text in the box. A conversation the hook has no answers for
(the hook missing) asks once per popup too.

While a message is on its way ("Sending…", or "Switching the model…") the box is
greyed out and takes no keys except `Esc`, so a second `Enter` cannot send it
twice.

Typing `/` at the start of the chat box lists the slash commands and skills of
the agent, filtered as you type the name: `Up` / `Down` (or `ctrl-p` / `ctrl-n`)
pick one and `Enter` completes it (and sends it when it is already typed in
full; `Tab` is taken by the app before a mod sees it). The list comes from
`claude/commands.mjs`, run by `exec` on the agent's machine in the agent's
folder when the box opens (kept for a minute): the skills and commands of
`~/.claude` (or `$CLAUDE_CONFIG_DIR`) and of `.claude/` in that folder and its
parents, those of the installed and synced plugins (named `plugin:name`), and
the few of Claude Code's own commands that need no dialog (`/compact`, `/clear`,
`/init`; the ones that open a menu or print into the terminal, like `/model` or
`/resume`, are left out). It needs node and the script on that machine; without
them the list stays empty. Synced skills show without their namespace, so one
that Claude Code names `group:skill` may need that full name.

A box at the bottom is a chat with the agent: `i` (or a click) starts typing,
`Enter` sends what you typed as a prompt, `Shift-Enter` is a new line and `Esc`
leaves the box (the text stays; the next `Esc` closes the popup). It sends with
`hc send` (the Review panel's "Send" pastes through `paste.py` instead, as
`hc send` can hang), so it works for agents on other machines too, and the
turn it starts shows at once as the live card (the polls are quick for 15
seconds after a send). While the agent works,
`Enter` queues the message instead: a "QUEUED" card under the answers lists the
waiting messages, `Up` in the empty box takes the last one back into the box to
edit (`Enter` queues it again), and when the agent has been idle for about a
second (not working, not blocked) the first one is sent, then the next once that
turn is over. "Working" is what the hooks report for the agent shown (a turn
started and not yet ended), not the app's status, which can stay "working" after
a dialog command such as `/model`; for other agents the app's status is used.
`ctrl-s` sends at once whatever the agent is doing, and Claude Code then queues
it itself. Queues are kept per agent in the app's shared state
(`annotate.queue`): an agent you have switched away from is drained too, and
closing the popup keeps them, but they are only sent while the popup is open.
The text typed in the box is kept per agent too (`annotate.drafts`, stored 0.8 s
after the last key and when the popup closes), so reopening the popup brings it
back; a sent message is removed from it. An agent that waits for an answer (a
permission prompt) is not written to. A draft left in its prompt makes `hc send`
wait; after 10 seconds the mod gives up and says so, and your text stays in the
box, but the message may still be sent once the draft is cleared. The box is the
shared editor of `lib/input.js`, so it has its vim normal mode: `Esc` (or
`ctrl-q`) switches to it from insert mode, and `Esc` in normal mode leaves the
box (`ctrl-q` toggles back), with motions, `i a o` and the operators `d c y`
(see the top of that file), and the hint line says NORMAL while it is on.
Nothing is sent without `Enter`.

Your own messages (the YOU box over an answer and over the live card) are drawn
as Markdown too, with the renderer of the answers.

Messages Claude Code sends as prompts itself (a finished background task's
`<task-notification>`, reminders, the report of a sub-agent or another session
as `<agent-message>`, with a line of prose in front at most) are not shown as
"YOU": the hook skips them, leaving the running turn and its steps alone (a turn
that such a message starts alone has no live card), and the mod hides them in
files written before.

The answer is drawn one block at a time (a paragraph, a list, a code fence...,
the same split as `mods/md-preview`), and the cursor is a block, marked by a bar
at its left. `j`/`k` move by block, `ctrl-d/u` by five, `gg`/`G` to the ends,
`{` `}` to the previous or next heading, and a click moves the cursor. `v` or
`V` selects over blocks (`o` swaps the ends, Esc leaves). Counts work (`3j`) in
answers without a numbered list; with one, the digit keys jump to the numbered
item with that number (`1`, `2`, ... and `1` `2` within 0.7 s for 12), the first
one at or after the cursor, else the first, and the footer says which numbers
exist.

`l` goes inside a block that has parts: the rows of a table (`l` again for its
cells, then `h`/`l` between cells), the items of a list, ordered or not (`l`
again for the items nested in the current one, which `j`/`k` walk), the lines of
a code block. `j`/`k` move among the parts, `h` goes one level out (Esc all the
way), and the whole block stays a unit of its own when you are not inside. The
part under the cursor is lit: in a table or code block by highlighting the
rendered text (`TextView.highlight_range`), in a list by drawing the list one
row per item (and per nested item, indented) and tinting the row. The header
says where you are ("row 2/5 · cell 1/3"). Selections (`v`) work on whole blocks
only. A paragraph that leads into a list or a code block with no blank line is
the first part of that block.

`H` hands off what you are looking at to another agent, in both views: the
selection or the part under the cursor, else the whole answer, with your
comments on the answer below it, in `<answer>` tags. A box asks for an optional
note (typed first, it goes above the answer, e.g. "review this"), and lists the
agents of the space and "New agent": `↑`/`↓` (`ctrl-n`/`ctrl-p`) pick,
`Enter` hands off, `Shift-Enter` is a new line in the note, `Esc` cancels. The
text is pasted into the agent's prompt and nothing is submitted (you read it,
edit it, press Enter), the way Review pastes (`mods/review/paste.py`), and you
land in that agent's tab. "New agent" starts a Claude (`claude
--permission-mode auto`, as `prefix i`) in a new tab through `herdr-app-run
--from <terminal> --tab --background`, and the text is pasted once it shows up
as an agent (always on this computer). Agents that need an answer are refused.
Agents on other machines are listed too.

`/` searches the answers in view (all of the chat's, or the one answer): type,
`Enter` moves the cursor to the first block with the text and lights every
match; `n`/`N` go to the next/previous one (a folded answer opens on the way,
`n` copies a hint as before when no search is applied), `Esc` clears it.
`ctrl-n`/`ctrl-p` jump to the next/previous block that has a comment, across
the answers in the chat view.

`y` copies the selected blocks' Markdown (the block, or the part you are on,
when none), `Y` the whole answer, `ctrl-h` / `ctrl-l` go to the older or newer
answer, `r` reloads, `q` closes, and so does Esc once there is nothing left for
it to undo (the search, a selection, a level inside a block, the comment,
search or handoff box). Esc reaches the mod as a command (`mod:annotate` in
`keys.json`): the app closes a popup on it itself otherwise.

`c` opens a comment box under the selected blocks (under the item, in a list),
inside the dialog: `Enter` saves, `Shift-Enter` is a new line, `ctrl-t` picks a
tag (not `Tab`: the app takes it for the keyboard focus), `Esc` goes to vim normal
mode and, pressed again there, drops it. `c`
on exactly what a comment is on (the same blocks or part, the same diff lines)
opens that comment in the box to edit it instead. The comment goes into
Review's list (`review.items`, see `mods/review`) like any other, with an
`anchor` (terminal, session and answer number, lines, and for a part its span)
that lets the dialog show it again. Comments on a whole block are yellow
(tinted block, yellow bar, a BLOCK badge), with the card under the block.
Comments on a part (a row, cell, item or line) are purple: the part is
highlighted, the card carries a ↳ ROW / CELL / ITEM / SUBITEM / LINE badge and
a quote of the part, and it sits under its list item, or under the table or
code block. A Delete button on the card removes it; `d` removes the comments on
the cursor's block (or on the part you are in), `D` all the comments on this
answer and on the diffs of its files, nothing else in Review; neither can be
undone. Once Review has sent the comments to the agent they are no longer
shown.

The footer lists, between its buttons, what the blocks under the cursor (or the
selection, or the part) hold, found with plain patterns: fenced code blocks,
inline code (between backticks), URLs and file paths (up to eight; a URL or path
that is a whole inline code is listed once). The keys `a s f w e x t u` copy
them, as do clicks. They are in the footer, not a row of their own, so the text
does not move when they come and go; on a narrow popup the last ones are cut
off, but their keys still work. A path on a remote machine is copied as written.
There is no cursor inside a paragraph; the mouse can still select text in a
block. The comment box uses `lib/input.js`, `textbox.js` and `theme.js`: run
`herdr-app-libs sync` after a pull.

## Markdown preview (`mods/md-preview/`)

`<leader>cP` in neovim opens a pane to the right of neovim's that renders the
current Markdown buffer, and closes it again (`<leader>cp` stays LazyVim's
browser preview). It shows the buffer as typed, not as saved, and follows the
cursor: the cursor's line is drawn at the same height in the preview as in the
neovim window, so moving or scrolling in neovim scrolls the preview. The block
holding the cursor is marked at its left. Going to another Markdown buffer
switches the preview to it; other buffers leave it as it is. Closing the pane
in the app counts as closing it, and the key opens a new one. Neovim closes it
when it exits.

The hand-over is two files in `~/.config/herdr-app/data/md-preview/`, written
whole and renamed into place: `<session>.md` (the text) and `<session>.json`
(file, cursor line and row, window height, a revision of the text). The pane
gets `{session}` as its props and watches that folder. The contract is at the
top of `mods/md-preview/main.js`, so another editor can feed the pane too; the
neovim side is `nvim/lua/plugins/herdr/app-md-preview.lua` (loaded only inside
the app, by `config/options.lua`).

The text is cut into blocks at blank lines (not inside code fences or loose
lists) and each is rendered on its own, which is how a source line maps to a
place on screen. So HTML blocks with blank lines inside them render as separate
pieces, footnotes stay as written (`[^1]`), and relative image paths are not
resolved. A text over 1 MiB or not in UTF-8 shows a note instead. Sessions left
by a neovim that was killed are removed by the next preview. Works for a neovim
running in the app on this computer.

## Jobs panel

Commands that run longer than 5 seconds show at the bottom of the sidebar
(`mods/jobs/`, a block of the layout): spinner and elapsed time while they run,
then done or failed with their duration, until you look at that terminal. Click
a row to go to its terminal, right-click it to dismiss it.

Nothing is watched by the mod. These publish a job as labels on its
terminal (`hc label`: `job`, `job.cmd`, `job.start`, `job.end`, `job.state`,
`job.until`, `job.src`, who ran it, and `job.cwd`, the folder it started in):

- `zsh/jobs.zsh` for what you type. Source it from your zshrc (it does nothing
  outside the app). `.zsh/config.sh` sources it. Settings are environment
  variables, see the top of the file. Interactive programs (nvim,
  ssh, lazygit, claude, ...) are never jobs.
- the tabs `herdr-app-run` opens, which also show the time left of a
  `--linger`.
  `HERDR_APP_JOBS_THRESHOLD` applies to them too.
- `claude/jobs-plugin/jobs.mjs`, a Claude Code hook for the Bash commands
  Claude runs. On by default (see below).
  `HERDR_APP_JOBS_THRESHOLD` applies to it too.

### Tracking Claude's commands

`herdr-app-claude install` installs the hook (the plugin `herdr-app-jobs`),
but `CLAUDE_JOBS` in `lib/jobs.js` is `false`, so the mod does not list jobs
with `job.src=claude`. Set it to `true` to list them. To remove the hook run
`HERDR_APP_CLAUDE_JOBS=0 herdr-app-claude install`. The annotate mod's
"Running" line reads the same labels, whatever `CLAUDE_JOBS` says.

The hook sets the same labels plus `job.src=claude`, which makes the mod list
a job of an agent's terminal. How to hook it into Claude Code (the
settings are not in this repo, so once per machine) is in the main README,
"Claude Code hooks". It runs only for a Claude started inside the app.
Background commands are skipped, and with parallel commands the latest slow
one is shown.

On a connected machine the jobs show too, from labels that machine's own `hc`
sets: it needs `hc` and `zsh/jobs.zsh` (sourced by `.zsh/config.sh`) there. A
tab that `herdr-app-run` opens on it runs the wrapper there. Typing
`herdr-run` in a remote terminal only runs the command in place, because the
window and `herdr-app` live on this computer.

Agents (any terminal whose program reports a status) are never jobs, however
they were started, unless a job is the agent's own command (`job.src=claude`,
see above).

Timers move in steps of 5 seconds from the job's own start (5s, 10s, 15s, ...).

A finished job that nobody looked at is dropped after 300 seconds
(`DISPOSE_AFTER` in `lib/jobs.js`). One of Claude's commands shows while it
runs and for 10 seconds after (`AGENT_LINGER`); then it is hidden, and its exit
status and output are in the history. When a job you typed or started with
`herdr-run` finishes or fails, the app shows a notification (not for Claude's
commands, and not when you are looking at that terminal); clicking it goes to
the terminal. Which sources are announced is the `notify` flag of the `SRC`
table in `lib/jobs.js`. The notification is posted by this mod, so it needs
the panel to be shown.

Differences from the TUI: no desktop notification (the app's own only), and a
job that finishes in the terminal you are looking at is dropped at once. With
no job the block is a slim line, not hidden: a mod copy only starts once its
block is shown.

The whole command is kept in the `job.cmd` label (up to 4000 characters, new
lines included); the rows cut it for display.

### Jobs popup (`mods/jobs-popup/`)

`ctrl-g o` (`prefix.jobs` in `keys.json`, `mod.open:jobs-popup` also works)
opens a popup with every job and all that is known about it: the full command,
who ran it (zsh, herdr-run or Claude), where (space, tab, terminal, folder),
when it started and ended, and for a running one the process behind it. It
lists the same jobs as the sidebar (`lib/jobs.js`).

Output: a compact card shows the last line of the job's output, and the card's
exit status (`job.exit`, set by zsh and herdr-run, parsed from the result for
Claude); `space` shows the last 15 lines. For what you typed or ran with
`herdr-run` it is read from the terminal (`hc read`: found by the line that
echoes the command, without the prompt that follows; a guess, as a prompt of
several lines leaves its first lines in, and a cleared terminal has no start).
It is read while the job runs, once when it is over, and again while its card is
open; only the history keeps a short tail (below). Claude's terminal shows
Claude, so its hook (`claude/jobs-plugin/jobs.mjs`) puts the last 1500 characters of the
command's output in `job.tail` (control characters and terminal escapes
removed). The terminal of an agent job is never read, even when its tail is
empty.

Two tabs, `h` and `l` go to the one on the left and on the right, round from the
last to the first (not `tab`: the app uses it to move the keyboard focus, which
takes it out of the popup): the commands, which open first, and the jobs. The
jobs are one list: the running ones on top, newest first, then everything that
finished, newest first, whether its terminal still shows it (it has Go, Dismiss
and Close tab) or it is only in the history (below). A finished job is listed
once: its history entry has the same key and takes its place when the job leaves
its terminal. Only the focused space's jobs are listed; `a` shows every space's.
A job belongs to the space of its terminal; a history entry whose terminal is
closed belongs to the space whose folder holds the folder it ran in (the
deepest; a space at a home folder doesn't count). A card is compact (state,
name, who ran it, timer, buttons; the command and details cut to one line each);
`space`, its chevron or a click on the card opens it to show the whole command
and every detail. The command and the output are blocks you can select with the
pointer (a click inside one is for selecting, it does not close the card) that
scroll on their own when they are long (the list around them waits), each with a
Copy button.

Keys (`mod:jobs-popup-keys` in `keys.json`, matched by the popup itself so that
the search field gets every letter; only Esc is in `mod:jobs-popup`, see
`lib/README.md`): `j`/`k` move, `/` searches (words that the command or its
folder all contain, any case, in both tabs; while you type, the arrows still
move, Enter goes back to the list with the search kept, Esc leaves the field,
then clears the search, then closes the popup), `h`/`l` switch tabs, `x` sends
SIGTERM, `shift-x` SIGKILL, `a` switches the jobs between this space's and every
space's, and the commands between today's and all, `y` copies the command and
`shift-y` the output to the clipboard, `r` runs a finished job's command again
(it is typed into the job's own terminal, which goes on screen; not for Claude's
commands, nor while a herdr-run tab counts down to closing), `b` does the same
in the background (nothing comes on screen and the popup stays open), `enter`
goes to the terminal, `d` dismisses a finished job, `shift-d` dismisses it and
closes the tab it ran in (only for what you ran in a terminal, not Claude's
commands; a tab with other panes only loses that pane, and the last tab of a
space is never closed), `q` closes. Each card has the same as buttons.

Restart and `shift-d` only act when the terminal is back at its shell prompt
(`bin/herdr-app-jobs idle`): a job's labels stay until you look at it, and
the terminal may be running nvim or an agent by then. The selection follows
the job, not its position, as the list re-sorts when a job changes state.
A "running" job whose process is gone (a killed wrapper, a Claude that ended)
gets a Dismiss button.

History: the commands of finished jobs, whoever ran them (typed, `herdr-run`
or Claude), a command once per folder, at most 30, listed with the jobs. `f`
shows only what one source ran (zsh, run, claude, then all again).

Commands: everything typed in a shell in the focused space's folder or below it,
however short, from atuin's history (`lib/shell-history.js`). Today's by
default, `a` shows all of them (the newest 5000 of the git repo around the
folder, cut to the folder). One line per command, newest first (state, the
command, the folder it ran in, how long it took, how long ago, a failed exit
status, Run again); `space` opens it as a card. No output is kept. Moving around
and listing (`cd`, `z`, `ls`, ...: `SKIP` in the lib), what atuin's
`history_filter` drops, and commands that look secret are not listed. atuin is
asked when the view opens and every 5 seconds while it shows (about 25 ms a
call). atuin is `$ATUIN_BIN`, else on `PATH`, else `~/.atuin/bin/atuin`; on a
connected machine's space it runs there.

`r` (or Run again) on a history entry or a command runs it in its space: the
space of the terminal it ran in while that is open, else the space whose
folder holds the folder it ran in (the deepest; a space at a home folder
doesn't count). There it goes like `herdr-app-run --idle`: that space comes on
screen, and the command is typed into its focused terminal (the one it ran in,
for another space) if it is at its prompt, else into its first idle terminal,
after a `cd` to the folder it ran in when that terminal is elsewhere; with no
idle terminal, a new tab in that folder that lingers like `herdr-run --job`.
Without such a space it goes like `herdr-run --work-dir`: a terminal exactly
in that folder, else a new space there.

It is a file of its own, `jobs-history.json` in `$XDG_RUNTIME_DIR/herdr-app`
(a RAM disk, private to the user; without it, a private folder in `$TMPDIR`),
never in the app's folder, which can end up in the repo. So it is gone after a
reboot, and it costs the SSD nothing. The last 60 runs are kept. The sidebar
mod writes it when a job has finished that is not in it yet (a few times an
hour), so it is only filled while the panel is shown; the popup reads it. A
write is guarded by the text that was read, so two writers cannot overwrite
each other. An earlier version kept the history in the app's shared state
(`shared.json`): the sidebar mod moves those entries into the file once and
empties the key.

An entry keeps the exit status and the end of the output (at most 10 lines and
1000 characters, read when the job finished), which can hold anything the
command printed. A command that looks like it carries a secret (password,
token, key, authorization, `.env`, `printenv`, key files, ...) is not kept, and
the Claude hook publishes no tail for it: a guess (`looksSecret` in
`lib/jobs.js`), not a guarantee. The live labels (`job.cmd` with the whole
command, and for Claude's commands `job.tail`) are the app's terminal state,
which `hc get` shows; whether the app saves labels to disk is not known. The
history file is private (mode 700 folder) but not encrypted, and it keeps the
output of any command that does not look secret (`cat config` too).

The signal goes to the job's process and everything it started
(`bin/herdr-app-jobs signal`; needs `hc`, python3, awk and Linux procps' ps).
The process is the terminal's foreground one: what you typed. For a herdr-run
tab only the command is signalled, not its wrapper (`wrapper` in `SRC`), which
then writes the final labels itself. For Claude's own command it is a child of
Claude (Claude itself is never signalled; `comm` in `SRC` is its program name),
found by the time the job started, so with parallel commands it may be another
one than the label shows. Before sending, the script checks that the terminal
still shows that job (its start label, the process the popup saw, and that
the process's program is named in the job's command), so an old popup cannot
signal what you ran next, nvim for one. A process that leads its own group
takes the rest of its group with it (a pipeline). Jobs of
a connected machine can be seen but not signalled.

A job that nothing runs for any more (a herdr-run wrapper that was killed
with SIGKILL, a Claude that ended mid-command, a label that arrived late) would
stay "running". Two things prevent it. A "running" label that arrives after the
final one is ignored: the final labels carry `job.end`, and a job that has one
is read as finished (`listJobs`). And the sidebar mod asks the terminal every
10 seconds (`bin/herdr-app-jobs idle`) and clears the labels of a running job
whose terminal was at its shell prompt twice in a row. A popup card of a
running job whose process is gone also gets a Dismiss button.

### Long text in a mod: scroll it, and scroll only one thing

A command, a log or any text of unknown length must not just make its card or
popup taller: it does not fit then. Put it in a block with a height limit that
scrolls inside. Learned in `block()` of `mods/jobs-popup/main.js`, the working
example:

- Show the text as `TextView.markdown(id, fence).raw_html(false)
  .selectable(true)`, in a code fence longer than any run of backticks in it
  (`fenced()`), so it is literal and can be selected with the pointer.
- Do not use `.scrollable(true)` on a `TextView` that sits in another scroll
  area (a list of cards). It does not keep the mouse wheel to itself: the
  block scrolls and the list around it scrolls too (the double scroll).
- Instead the `TextView` goes into a plain scroll area (`overflow_y_scrollbar()`
  with `track_scroll(handle)`), and a parent element guards the wheel:
  `on_scroll_wheel` calls `cx.stop_propagation()` when the block has something
  to scroll (`handle.content_size().height > handle.viewport_size().height`).
  A block with nothing to scroll lets the wheel through to the list. Do not
  decide that from a guess at the number of lines: one long line wraps.
- The scroll area needs a definite height. Estimate it from the text's lines
  (counting the wrapped ones, from the list's width measured with
  `on_size_change`, in px divided by `settings().zoom`) and cap it.
- `ScrollHandle.new()` cannot run while rendering ("This view could not be
  re-rendered"). Create the handles in `init()` or in an event (here: when the
  card is opened) and only read them in `render()`.
- A click inside the block is for selecting: stop it (`on_click` with
  `cx.stop_propagation()`), or it reaches the card around it.

## Slack unread (`mods/slack-unread/`)

**Layout block.** `layouts/main-copy.json`
has it; another layout needs this in the `children` of `rightbar-lists`,
before `bitbucket-pipelines`:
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
mentions. Up to 40 conversations (with the first 200 characters of the last
message) and the names looked up are kept in memory only, never on disk, so a
restart empties the list; "Clear" does too.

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

## Sizes of the sidebar lists

Every list panel (agents, spaces, jobs, neovim, tab history) takes its sizes
from `lib/theme.js`, so the lists keep the same rhythm. A new panel with rows
of this kind uses them too and does not pick its own:

| Constant | Value | Used for |
| --- | --- | --- |
| `PANEL_HEAD` | 20 | A panel's header row, and a block folded to it |
| `IDLE_HEAD` | 16 | A panel with nothing to show: one dim line (`Jobs: nothing running`) |
| `LIST_ROW` | 20 | A row (an agent, a job, a neovim, a tab-history entry, a group header); a space row is `LIST_ROW + 2` |
| `LIST_SUB_ROW` | 16 | A row nested under another (a tab or pane of a space, a sub-agent) |
| `LIST_GAP` | 6 | Space between the parts of a row |
| `ROW_RADIUS` | 6 | Corner radius of a row |

To change them for all lists, edit the values in `lib/theme.js` and run
`bin/herdr-app-libs sync`. The layout's one-line blocks (`jobs`, `nvim`,
`tab-history-panel`, ...) start at `PANEL_HEAD` px in
`layouts/main-copy.json`; the panels resize their blocks themselves, so keep
that number in step with the constant.

## Shared code

Code several mods need is in `../lib/`, not copied into each mod. A mod can't
import it directly (stow links), so `bin/herdr-app-libs sync` puts real copies
next to the mod's `main.js`. How, and what is there: `../lib/README.md`. The
keys of a mod are in `keys.json`, see the main README.
