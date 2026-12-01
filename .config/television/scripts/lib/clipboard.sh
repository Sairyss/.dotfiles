# Source this file (it only defines a function, it doesn't run anything):
#   source "${TELEVISION_CONFIG:-${XDG_CONFIG_HOME:-$HOME/.config}/television}/scripts/lib/clipboard.sh"
# Needs wl-copy (Wayland), xclip (X11) or pbcopy (macOS).
#
# copy_text TEXT   puts TEXT on the clipboard with the first of those that works; else prints
#                  "<script>: no clipboard tool (...)" on stderr and returns 1

copy_text() {
  printf %s "$1" | { wl-copy || xclip -selection clipboard || pbcopy; } >/dev/null 2>&1 && return 0
  echo "${0##*/}: no clipboard tool (wl-copy, xclip, pbcopy)" >&2
  return 1
}
