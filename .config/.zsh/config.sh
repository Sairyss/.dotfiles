CONFIG_DIR="$(dirname $0)"

source $CONFIG_DIR/antidote/antidote.zsh

antidote load

export EDITOR=nvim
export VISUAL=nvim

# bat theme: --theme in bat/config (not BAT_THEME: the herdr app and the television previews run without this file)

# herdr-task-runner plugin: `herdr-run`, `herdr-run-hold` on PATH (see the file for details)
# (HERDR_TASK_RUNNER_DIR overrides where the plugin is; nothing happens when it isn't there)
_task_runner="${HERDR_TASK_RUNNER_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr/local-plugins/herdr-task-runner}"
[ -r "$_task_runner/shell.sh" ] && source "$_task_runner/shell.sh"
unset _task_runner

# herdr desktop app: slow commands show in its jobs panel (does nothing outside the app or when the file is missing)
_herdr_app_jobs="${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}/zsh/jobs.zsh"
[ -r "$_herdr_app_jobs" ] && source "$_herdr_app_jobs"
unset _herdr_app_jobs

# our scripts (secret-get, ...) on PATH
_zsh_scripts="${XDG_CONFIG_HOME:-$HOME/.config}/.zsh/scripts"
[ -d "$_zsh_scripts" ] && export PATH="$_zsh_scripts:$PATH"
unset _zsh_scripts

# user-level tools (pipx, uv, claude, ...)
[ -d "$HOME/.local/bin" ] && export PATH="$HOME/.local/bin:$PATH"

# LM Studio CLI (lms), only on machines that have it
[ -d "$HOME/.lmstudio/bin" ] && export PATH="$PATH:$HOME/.lmstudio/bin"

source $CONFIG_DIR/functions.sh
source $CONFIG_DIR/aliases.sh

# do not enable SCM breeze within claude code sessions
if [[ -z "$CLAUDECODE" ]]; then
  [ -s "$HOME/.scm_breeze/scm_breeze.sh" ] && source "$HOME/.scm_breeze/scm_breeze.sh"
fi

# Atuin
zvm_after_init_commands+=('eval "$(atuin init zsh --disable-up-arrow)"') # https://github.com/atuinsh/atuin/issues/977

# Aichat
# source $CONFIG_DIR/plugins/aichat/aichat_autocomplete.sh
# zvm_after_init_commands+=("source $CONFIG_DIR/plugins/aichat/aichat_integration.zsh")

# Bind up/down (and j/k in vim mode) to substring search history
zvm_after_init_commands+=("bindkey \"${terminfo[kcuu1]}\" history-substring-search-up")
zvm_after_init_commands+=("bindkey \"${terminfo[kcud1]}\" history-substring-search-down")
zvm_after_init_commands+=("bindkey '^[[A' history-substring-search-up")
zvm_after_init_commands+=("bindkey '^[[B' history-substring-search-down")
bindkey -M vicmd 'k' history-substring-search-up
bindkey -M vicmd 'j' history-substring-search-down

eval "$(starship init zsh)"
eval "$(zoxide init zsh)"
