# AGENTS.md

Guidelines for working on these dotfiles. They apply to every config, script
and channel in the repo. Some folders add their own rules in an `AGENTS.md` of
their own (television: `.config/television/AGENTS.md`).

## Public repository: keep private data out

The repo and its history are public. Never write secrets, email addresses,
work-related names (employer, projects, key files, hosts, containers, internal
domains), or real IPs, subnets, MAC addresses and service lists of this
machine. Use placeholders (`example.com`, `192.0.2.0/24`) or read the value
from an environment variable or the system at run time. Don't commit, push or
open a pull request unless asked.

## Scripts must work on any machine

- No machine-specific paths (`/home/<user>`, mount points) and no real
  project, company or user names in scripts, configs or docs. Examples in
  comments must be generic.
- Don't use relative paths to reach other files in the repo (`../lib`,
  `$(dirname "$0")`). Build the full path from an environment variable with a
  default, so it keeps working when files move:
  - television: `${TELEVISION_CONFIG:-${XDG_CONFIG_HOME:-$HOME/.config}/television}`
  - herdr: `${XDG_CONFIG_HOME:-$HOME/.config}/herdr`
  - Claude Code: `${CLAUDE_CONFIG_DIR:-$HOME/.claude}`
- Let the user override a tool's location with an environment variable
  (e.g. `$HERDR_RUN`) before falling back to `PATH` and then to the default
  install location. A key binding or popup may not have your shell's `PATH`.
- In docs, write paths as `~/.config/...`, not relative ones.
- Say which tools a script needs (`requirements` in a channel, a comment in a
  script). Don't assume GNU-only behaviour when a portable form is as easy.

## Prefer clean, generic APIs

When two parts have to work together (a channel and the tv mod of the app, a
script and a mod), design a small interface that any of them can use, not a
special case for the one in front of you.

- The producer says what it is, the consumer decides what to do with it. A
  channel declares `[preview] format = "markdown"`; the mod picks the renderer.
  Neither names the other's commands, scripts or channels.
- One command, one code path. Let the same command serve every consumer (it
  learns what is wanted from a variable such as `TV_PREVIEW_FORMAT`) instead of
  a second command or subcommand per consumer.
- Unknown or missing values fall back to the old behaviour, so the plain tool
  (`tv`, a terminal) keeps working. A new case is one more entry in a table,
  not a new key. A speed-up may be on by default; anything that costs network
  calls or has side effects is off until the consumer asks for it.
- Shared logic goes in a library; document the contract (key, variable,
  default) where it is defined and in the README of the consumer.
- Before adding a one-off key, flag or subcommand, ask whether a second channel
  or mod would need the same thing. If so, make it generic first.

## Shell scripts

- `#!/usr/bin/env bash`, `set -euo pipefail`, and a usage line at the top.
- One script per feature with subcommands (`list`, `preview`, `run`, ...)
  instead of long shell one-liners inside TOML files.
- Put logic shared by several scripts in a sourceable library and document it
  at the top of the file. Libraries only define functions. Current ones are in
  `.config/television/scripts/lib/`.
- Keep the same density of comments as the surrounding code: explain why, not
  what. Comments in scripts and code wrap at about 120 columns.

## Secrets

Never export keys from shell startup files (every new shell would ask the
keyring) and never read them with `os.getenv` or `process.env` at load time.
Fetch them on demand with `secret-get NAME`
(`~/.config/.zsh/scripts/secret-get`: the environment first, then
`secret-tool lookup Title NAME`). Find it through
`$SECRET_GET`, then `PATH`, then that default path, and cache the value for the
session. In a shell, use `secret-get -x NAME... -- command`; in neovim,
`require("config.secrets").get(name)` inside a lazy `opts` function or
callback. Other tools call the script directly. The value only goes through
stdout or the environment, never a command line.

To run a program that needs a token, use
`secret-get -x NAME... -- program [args]`: it exports the secrets for that
program only, so they never reach the shell, its history or the arguments.
Store a new secret with `secret-tool store --label=NAME Title NAME` (it
prompts for the value), because the keyring entry's `Title` must equal the
variable name. A name that can't be found is skipped without an error. The
program must be a real executable, not an alias or function (use `command
program` or its full path). For one you start often, wrap it in a shell
function that calls `secret-get -x`.

## Television channels

The rules for channels and their scripts are in
`.config/television/AGENTS.md`.

## Performance

- Measure before optimising: time the command itself, then what the UI adds
  around it (sleeps, debounces, redraws). A slow-feeling picker is often its
  own delays, not the command.
- A command run on every keystroke or row must stay cheap. A cache it
  rebuilds needs a lock, so concurrent runs don't all rebuild it at once.

## Running commands in herdr

- Start commands from channels and key bindings with `herdr-run`, not by
  typing into panes yourself. How it picks the pane, tab or workspace is
  described in `.config/herdr/local-plugins/herdr-task-runner/README.md`; keep
  that file and the usage notes at the top of `bin/herdr-run` up to date when
  behaviour changes.
- Commands that have to run in a certain directory use `--work-dir DIR`.
  Long-running commands use `--job`.
- `herdr-run` depends only on bash, grep, sed, cut, head and date. Don't add
  other dependencies (such as jq) to it.
- Options that pick where a command runs conflict with each other. Reject the
  combination with an error that names both flags.

## Verifying changes

- Test script pieces from the shell with real data before wiring them in.
  Run them with `bash -c`, not in the interactive zsh, whose aliases (such as
  `cat` for `bat`) change the output. Point `XDG_CACHE_HOME` at a temp folder
  so tests don't fill the real cache.
- Use `herdr-run --dry-run` to check what would happen. Don't open workspaces
  or tabs in the user's live session just to test.
- After a rename or move, a syntax check (`bash -n`) and a grep for old
  names are enough. Don't re-run everything.
- Say what was and wasn't run, e.g. that a channel loads in `tv` but was not
  used in the popup.
- For a review, use the `review` skill (`.claude/skills/review/`): a
  read-only reviewer agent reports, and the main agent decides what to fix.

## Docs

- Markdown lines are wrapped at 80 characters (markdownlint MD013).
