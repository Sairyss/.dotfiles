# Source this file (it defines a function, it doesn't run anything):
#   source "${TELEVISION_CONFIG:-${XDG_CONFIG_HOME:-$HOME/.config}/television}/scripts/lib/herdr-run.sh"
#
# herdr_run_bin
#   Prints the path of herdr-run: $HERDR_RUN if set, else the one on PATH, else the herdr-task-runner plugin's
#   copy under the herdr config directory ($XDG_CONFIG_HOME/herdr) (a popup or key binding may not have it on PATH).
# herdr_target
#   Prints "app" when running for the herdr desktop app, else "tui" (the terminal UI). Same rule as herdr-run:
#   $HERDR_RUN_TARGET (tui|app) wins, then the TUI's $HERDR_PANE_ID/$HERDR_SOCKET_PATH, then the app's
#   $HC_TERMINAL_ID. The app's tv mod sets HERDR_RUN_TARGET=app for everything it runs.
herdr_target() {
  case ${HERDR_RUN_TARGET:-} in app|tui) printf '%s\n' "$HERDR_RUN_TARGET"; return ;; esac
  if [[ -n ${HERDR_PANE_ID:-}${HERDR_SOCKET_PATH:-} ]]; then echo tui
  elif [[ -n ${HC_TERMINAL_ID:-} ]]; then echo app
  else echo tui; fi
}

herdr_run_bin() {
  if [[ -n ${HERDR_RUN:-} ]]; then printf '%s\n' "$HERDR_RUN"; return; fi
  command -v herdr-run 2>/dev/null ||
    printf '%s\n' "${XDG_CONFIG_HOME:-$HOME/.config}/herdr/local-plugins/herdr-task-runner/bin/herdr-run"
}
