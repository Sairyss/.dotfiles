# Source this file (it only defines functions, it doesn't run anything):
#   source "${TELEVISION_CONFIG:-${XDG_CONFIG_HOME:-$HOME/.config}/television}/scripts/lib/preview.sh"
# For channels whose preview is Markdown. A channel declares `[preview] format = "markdown"`; herdr-app's tv mod then runs
# its preview command with TV_PREVIEW_FORMAT=markdown and draws the output itself. Without that variable (the terminal
# `tv`) the same command has to print text for a terminal: render_markdown does either, so a script only writes Markdown
# and ends with `| render_markdown`. Needs python3 with rich or bat (a terminal), iconv and awk (md_limit), jq (md_jq_defs).
#
# render_markdown   filter: Markdown on stdin. With TV_PREVIEW_FORMAT=markdown it is printed as it is. Else it becomes text
#                   with ANSI colours, wrapped at $TV_PREVIEW_COLS columns (set by the tv mod to the width of the preview
#                   pane; default 80), using python3 with rich, else bat, else as it is
# strip_ctl         filter: removes control characters except tab and newline from text other people wrote (escape
#                   sequences would move the cursor of the terminal that shows it)
# md_limit BYTES    filter: at most that many bytes, without a character cut in half, and a code fence left open by the cut
#                   (or by the text itself) closed, so it cannot swallow what the script prints after it
# md_jq_defs        prints jq definitions for the text of others, to put in front of a jq program: jq "$(md_jq_defs)"'...'
#                   md_c           control characters become spaces
#                   md_esc         plain text: md_c, and the characters Markdown would act on are escaped
#                   md_code        a code span (md_c, a delimiter longer than any backtick run in it)
#                   md_fence($t)   the fence for a code block holding $t (longer than any backtick run in it)
#                   md_href        a link target: no whitespace, no brackets that would end it

render_markdown() {
  [[ ${TV_PREVIEW_FORMAT:-} != markdown ]] || { cat; return; }
  local text cols=${TV_PREVIEW_COLS:-80}
  [[ $cols =~ ^[0-9]+$ ]] || cols=80
  text=$(cat)
  # python3 runs isolated (-I): it must not import a rich.py from the folder the picker was started in
  if printf '%s' "$text" | python3 -I -c '
import sys
from rich.console import Console
from rich.markdown import Markdown
Console(force_terminal=True, color_system="standard", width=int(sys.argv[1]), highlight=False).print(
    Markdown(sys.stdin.read(), code_theme="ansi_dark", hyperlinks=False))' "$cols" 2>/dev/null; then :
  elif command -v bat >/dev/null 2>&1; then printf '%s\n' "$text" | bat --language markdown --color=always --style=plain --wrap=character --terminal-width="$cols"
  else printf '%s\n' "$text"; fi
}

strip_ctl() { tr -d '\000-\010\013-\037\177'; }

md_limit() {
  head -c "$1" | { iconv -c -f UTF-8 -t UTF-8 2>/dev/null || cat; } | awk '
    { print }
    # a fence: its run of ` or ~ (longer than 3 when the code has ``` in it); only a bare run of the same character, at
    # least as long, closes it
    /^ ? ? ?(```|~~~)/ {
      s = $0; sub(/^ */, "", s); c = substr(s, 1, 1); n = 0
      while (substr(s, n + 1, 1) == c) n++
      if (!open) { open = 1; oc = c; on = n }
      else if (c == oc && n >= on && substr(s, n + 1) ~ /^[ \t]*$/) open = 0
    }
    END { if (open) { f = ""; for (i = 0; i < on; i++) f = f oc; print f } }'
}

md_jq_defs() {
  cat <<'JQ'
def md_c: gsub("[\u0001-\u001f\u007f]"; " ");
def md_esc: md_c | gsub("(?<k>[\\\\`*_\\[\\]<>#~|!&])"; "\\" + .k)
  | sub("^(?<k>[-+])"; "\\" + .k) | sub("^(?<n>[0-9]+)(?<p>[.)])"; "\(.n)\\" + .p);
def md_run($t): [$t | match("`+"; "g").string | length] | max // 0;
def md_code: md_c | . as $t | ([range(md_run($t) + 1) | "`"] | join("")) as $d
  | if ($t | startswith("`") or endswith("`")) then $d + " " + $t + " " + $d else $d + $t + $d end;
def md_fence($t): [range([md_run($t) + 1, 3] | max) | "`"] | join("");
def md_href: gsub("[\u0001- \u007f]"; "") | gsub("\\("; "%28") | gsub("\\)"; "%29") | gsub("<"; "%3C") | gsub(">"; "%3E");
JQ
}
