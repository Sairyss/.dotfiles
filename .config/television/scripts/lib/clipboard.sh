# Source this file (it only defines functions, it doesn't run anything):
#   source "${TELEVISION_CONFIG:-${XDG_CONFIG_HOME:-$HOME/.config}/television}/scripts/lib/clipboard.sh"
# Needs base64; wl-copy (Wayland), xclip (X11) or pbcopy (macOS) where there is a desktop.
#
# copy_text TEXT   puts TEXT on the clipboard of the computer you sit at, with the first of these that works:
#   - TV_CLIPBOARD=stdout (set by a consumer that copies itself, such as herdr-app's tv mod, whose actions may run on
#     another machine and have no terminal): an OSC 52 sequence on stdout, for the consumer to take
#   - over SSH: OSC 52 to the terminal, which copies on your computer (herdr-app's terminals do, remote ones too)
#   - wl-copy, xclip or pbcopy
#   - OSC 52 to the terminal (a machine without a desktop, e.g. a remote herdr machine)
# Else prints "<script>: no clipboard (...)" on stderr and returns 1.

# osc52 TEXT: the OSC 52 sequence that sets the system clipboard to TEXT (base64, one line)
osc52() {
  printf '\033]52;c;%s\a' "$(printf %s "$1" | base64 | tr -d '\n')"
}

# a terminal to write to: /dev/tty when this process has one
has_tty() { { : >/dev/tty; } 2>/dev/null; }

copy_text() {
  if [[ ${TV_CLIPBOARD:-} == stdout ]]; then osc52 "$1"; return 0; fi
  if [[ -n ${SSH_TTY:-}${SSH_CONNECTION:-} ]] && has_tty; then osc52 "$1" >/dev/tty; return 0; fi
  printf %s "$1" | { wl-copy || xclip -selection clipboard || pbcopy; } >/dev/null 2>&1 && return 0
  if has_tty; then osc52 "$1" >/dev/tty; return 0; fi
  echo "${0##*/}: no clipboard (wl-copy, xclip, pbcopy, or a terminal for OSC 52)" >&2
  return 1
}
