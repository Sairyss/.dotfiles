# Jobs for the herdr desktop app: a command you type that runs longer than a threshold is published as labels on
# the app terminal (`hc label`), which the `jobs` mod shows in the sidebar below the agents. Source it from your
# zshrc, inside the app only (it does nothing elsewhere and in the herdr TUI):
#   [[ -r ${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}/zsh/jobs.zsh ]] &&
#     source "${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}/zsh/jobs.zsh"
#
# Labels it sets on $HC_TERMINAL_ID (the same ones herdr-app-run's tabs set):
#   job        program name (first real word of the line)       job.cmd    the whole line (up to 4000 characters,
#                                                               new lines kept: the popup can run it again)
#   job.start  epoch seconds when it started                    job.end    epoch seconds when it ended
#   job.state  working | done | failed (non-zero, except Ctrl-C)
#   job.exit   its exit status, once it is over
#   job.cwd    the folder it started in (the terminal's folder may change while it runs)
#   job.src    shell (who ran it: the mod shows it as a tag)
# The mod removes them when you look at the terminal; a new command in it replaces them. The "working" label sets no
# job.end on purpose: lib/jobs.js reads a job that has one as finished, so a "working" label that arrives late (a watcher
# that was labelling just as the command ended) cannot bring it back.
#
# Settings (environment, set before sourcing): HERDR_APP_JOBS_THRESHOLD seconds before a command counts as a
# job (5); HERDR_APP_JOBS_IGNORE programs that never do (interactive ones); HC_BIN the hc program.
# Needs zsh and hc.

[[ -n ${HC_TERMINAL_ID:-} && -z ${HERDR_PANE_ID:-}${HERDR_SOCKET_PATH:-} ]] || return 0

zmodload zsh/datetime
zmodload -F zsh/files b:zf_rm # rm without a fork on every prompt
autoload -Uz add-zsh-hook

typeset -g _hj_hc=${HC_BIN:-hc}
typeset -gi _hj_threshold=${HERDR_APP_JOBS_THRESHOLD:-5}
# default list: keep in step with JOBS_IGNORE in bin/herdr-app-run
typeset -ga _hj_ignore=(${=HERDR_APP_JOBS_IGNORE:-nvim vim vi emacs nano less more man ssh mosh tmux screen zellij htop top btop lazygit lazydocker tig fzf yazi ranger broot k9s herdr claude zsh bash sh fish dash su python python3 node psql mysql sqlite3 codex gemini opencode amp copilot crush pi cursor goose helix hx bottom btm nnn lf gitui lnav})
typeset -ga _hj_wrappers=(sudo doas command builtin exec nohup time nice env caffeinate)
typeset -g _hj_cmd= _hj_label= _hj_cwd= _hj_flag=${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}/herdr-app-job-$$
typeset -gF _hj_start=0
typeset -gi _hj_watcher=0 _hj_marked=0

# a hook must never break the prompt because hc went away
_hj_label_set() { "$_hj_hc" label "$HC_TERMINAL_ID" "$@" >/dev/null 2>&1; return 0 }

# _hj_program LINE: REPLY = the first real word (no env assignments, options or wrappers), as a label hc accepts
_hj_program() {
  local -a w=(${(z)1})
  while (( $#w )); do
    if [[ $w[1] == *=* || $w[1] == -* || ${_hj_wrappers[(Ie)$w[1]]} -gt 0 ]]; then w=("${(@)w[2,-1]}"); else break; fi
  done
  REPLY=${${w[1]:-shell}:t}
  REPLY=${${(L)REPLY}//[^a-z0-9_-]/-}
  [[ $REPLY == [a-z]* ]] || REPLY=shell
  REPLY=${REPLY[1,32]}
}

_hj_clear() { _hj_label_set job= job.cmd= job.start= job.end= job.state= job.until= job.src= job.cwd= job.exit= job.tail=; _hj_marked=0 }

_hj_preexec() {
  _hj_cmd= _hj_watcher=0
  # the flag only exists after a command that ran
  [[ ! -e $_hj_flag ]] || zf_rm -f $_hj_flag
  (( _hj_marked )) && _hj_clear
  # `..`, `...` (autocd) are no jobs, like cd
  local -a words=(${(z)1})
  [[ ${words[1]} =~ '^\.{2,}/?$' ]] && return 0
  _hj_program "$1"
  [[ ${_hj_ignore[(Ie)$REPLY]} -eq 0 ]] || return 0
  # without leading spaces (herdr-app-run types its commands with one, to keep them out of the history)
  local line=$1
  while [[ $line == ' '* ]]; do line=${line# }; done
  _hj_label=$REPLY _hj_cmd=${line[1,4000]} _hj_cwd=$PWD _hj_start=$EPOCHREALTIME
  local start=${_hj_start%.*}
  # after the threshold, in the background; precmd kills it for commands that end sooner
  # (the flag file is there once the command is over: a watcher that wakes up late sets nothing)
  { sleep $_hj_threshold; [[ -e $_hj_flag ]] || _hj_label_set job=$_hj_label "job.cmd=$_hj_cmd" job.start=$start job.state=working job.src=shell "job.cwd=$_hj_cwd" } &!
  _hj_watcher=$!
}

_hj_precmd() {
  local rc=$?
  [[ -n $_hj_cmd ]] || return 0
  : >| $_hj_flag
  (( _hj_watcher )) && kill $_hj_watcher >/dev/null 2>&1
  _hj_watcher=0
  if (( rc == 148 )); then
    # Ctrl-Z: stopped, not finished
    _hj_clear
  elif (( EPOCHREALTIME - _hj_start >= _hj_threshold )); then
    local state=done
    (( rc != 0 && rc != 130 )) && state=failed
    _hj_label_set job=$_hj_label "job.cmd=$_hj_cmd" job.start=${_hj_start%.*} job.state=$state job.end=${EPOCHSECONDS} job.exit=$rc job.src=shell "job.cwd=$_hj_cwd"
    _hj_marked=1
  fi
  _hj_cmd=
}

# the shell goes away while a command is pending (exec, exit in a nested shell): nothing may finish it later
_hj_zshexit() {
  if [[ -n $_hj_cmd ]]; then
    : >| $_hj_flag
    (( _hj_watcher )) && kill $_hj_watcher >/dev/null 2>&1
    _hj_clear
  fi
  # the flag of the last finished command would otherwise stay in the runtime dir
  [[ ! -e $_hj_flag ]] || zf_rm -f $_hj_flag
}

add-zsh-hook preexec _hj_preexec
add-zsh-hook zshexit _hj_zshexit
# first in the list, so that $? is still the command's when it runs
(( ${precmd_functions[(Ie)_hj_precmd]} )) || precmd_functions=(_hj_precmd $precmd_functions)
