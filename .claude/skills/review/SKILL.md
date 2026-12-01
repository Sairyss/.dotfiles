---
name: review
description: Review changes (uncommitted files, a branch, or named files) for bugs, races, performance issues, stale READMEs and comments, UX regressions and AGENTS.md violations. Spawns a read-only reviewer agent; the main agent verifies its findings and decides what to fix. Use when asked to review, audit or check changes.
---

# Review

A review has two roles:

- **Reviewer**: a sub-agent that can't modify files. It reads, runs
  experiments in temp directories and reports findings.
- **Main agent** (you): briefs the reviewer, checks each finding, decides
  what to fix, fixes it and reports to the user.

## 1. Spawn the reviewer

Spawn the `reviewer` agent (`.claude/agents/reviewer.md`, no edit tools).
Never give the review to an agent that can edit files.

Brief it like a peer who knows nothing of the session:

- the scope: which files or diff (`git status --short`, `git diff`, untracked
  files read whole), and what to skip (e.g. a file the user excluded);
- the path of this skill file, so it reads the checklist and report format
  below;
- the code to look at, **not your conclusions**. Don't tell it what you
  think is wrong or what you already fixed: a reviewer handed a hypothesis
  tends to confirm it and miss the rest.

Run it in the background and keep working on other things; don't redo its
review yourself meanwhile.

## 2. What the reviewer checks

### Bugs

- **Exit status of pipelines.** Without `pipefail` a pipeline's status is
  its last command's: in `a | sed || fallback` the fallback never runs when
  `a` fails. Check every `||` and `&&` after a pipe.
- **Parameter expansion.** `${w/pat/rep}` replaces the first match anywhere;
  a prefix needs `${w/#pat/rep}`, a suffix `${w/%pat/rep}`.
- **Paths.** Logical vs physical (`pwd` vs `pwd -P`, `cd -P`, git's
  toplevel is resolved): two lists that must match on path break when one
  side goes through a symlink. Also `..` and `.` parts, trailing slashes,
  relative vs absolute, files outside the root.
- **Quoting and odd names.** File names with spaces, quotes, colons,
  newlines, leading dashes (`--` before paths). Template fields expanded
  inside single quotes. Values passed to awk with `-v` lose backslashes
  (pass them through the environment).
- **Parsing other tools' output.** Byte vs character counts (mawk vs gawk),
  gutters and line numbers in front of text, colour codes, tabs expanded to
  spaces, `-z` output and rename entries in `git status`.
- **Edge cases.** Empty input, no git repository, a repo without commits or
  with fewer than N commits, a missing optional tool, a huge file or list.

### Async code, caches, state

- A result that arrives late must not show for the wrong row, source or
  view: every async path checks its token after each `await`.
- A cache key must contain every input of the value (the channel or view,
  the source, the query, the size): two views listing the same item with
  different commands must not share an entry.
- A result written to a cache after the cache was reset (view switched,
  popup closed) must not land under the new view's keys.
- Work started twice for the same key (a prefetch and the real request)
  should be shared or skipped, not run twice.
- Timers (debounce, dim, hold) must not fire for a state that has moved on.

### Performance

- Measure before guessing: time the commands themselves, then compare with
  what the UI adds (fixed sleeps, debounces, dimming). A slow-feeling UI is
  often its own delays, not the command.
- Work per row or per keystroke on long lists: a process spawned per
  keystroke, a template parsed per row, a split repeated per field, a git
  call per file instead of one per repo.
- Anything that reads all input before printing (sort, ranking) needs a
  cap; check what happens on a large repo.
- Caches that are rebuilt by every concurrent caller when they expire.

### UX and behaviour

- Regressions: a key that used to do something (open with the default app)
  now does something else (open in an editor) without the user asking.
- Flashes: content dimmed, cleared or scrolled before its replacement is
  ready.
- Key conflicts: `ctrl-m` is Enter and `ctrl-i` is Tab in most terminals; a
  key bound twice; an action with no key bound to it.
- Help text and hints that describe a different query language or keys than
  the view actually uses.

### Docs and descriptions

- READMEs, header comments and usage lines that no longer match the code
  (renamed scripts, new options, changed defaults).
- Descriptions, footers and hints that promise what the code doesn't do
  ("recent files" from an unsorted list).
- New keys, variables or contracts documented where they are defined and in
  the consumer's README.
- Markdown wrapped at 80 columns; comment density like the surrounding code.

### Repo rules

Everything in `AGENTS.md`: no private data in a public repo, no
machine-specific paths, paths from environment variables with defaults,
script style, generic interfaces instead of one-off flags, declared
requirements.

### How to verify

- Run script pieces with real data in `mktemp -d` directories (temp git
  repos, symlinked folders), under `bash`, not an interactive shell with
  aliases.
- Syntax checks: `bash -n`, `node --check`, parse TOML/JSON with a real
  parser.
- Never touch the live session; use dry-run flags; clean up caches the
  scripts write.

## 3. Report format (reviewer)

Most severe first. For each finding:

- `file:line` and the problem in one sentence;
- a concrete failure scenario (inputs or state, then the wrong result);
- a suggested fix;
- CONFIRMED (shown by running something) or PLAUSIBLE (by reading).

Then what was reviewed and found fine, briefly, and one line listing what
was run. No style nits.

## 4. Main agent: decide and fix

- Check each finding yourself before acting: reproduce the CONFIRMED ones
  cheaply, read the code for the PLAUSIBLE ones. Reviewers are confident
  even when wrong.
- Decide per finding: fix, leave (say why), or ask the user when it changes
  behaviour they may want (a key, a default).
- Fix the real defects; don't restyle or refactor beyond them.
- Re-run the checks that cover each fix (the reproduction, syntax checks).
- Report to the user: what was fixed, what was left and why, and what was
  and wasn't run (e.g. "tested in temp repos, not opened in the app").
