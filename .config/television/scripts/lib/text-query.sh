# Library, source it; it only defines functions. Needs bash 4+ (arrays).
# The query language of a ripgrep-backed channel (text-search, bat-line). A query is words; these words are
# options, every other word is the pattern (a ripgrep regex, smart case, the words joined by one space):
#   ext:js,ts   only files with this extension        !ext:min.js   not these
#   path:src    only paths containing this (* and ** work: path:src/**/*.test.*; path:src,lib: either)   !path:vendor   not these
#   type:py     only ripgrep's file type (rg --type-list)   !type:py   not this type
#   -w          whole words only     -F  the pattern is plain text, no regex     -i  ignore case     -s  match case
# A backslash in front of an option word makes it the pattern: \ext:js searches for the text "ext:js".
# Several path:/ext: words must all hold (a file is in src AND is .js); the values of one word are alternatives.
#
# text_query_parse QUERY sets:
#   TQ_PATTERN   the pattern ("" when there is none)
#   TQ_FLAGS     array of rg flags for the pattern (-w -F -i -s)
#   TQ_TYPES     array of rg flags for file types (-t js -T md)
#   TQ_FILTERS   one line per ext:/path: option, "+ext:js" or "-path:vendor", for text_query_filter

text_query_parse() {
  TQ_PATTERN= TQ_FLAGS=() TQ_TYPES=() TQ_FILTERS=
  local -a words=() pat=()
  local w neg not
  # no globbing of the words (path:*.js): the shell must not expand them
  set -f
  read -ra words <<< "${1:-}" || true
  set +f
  for w in ${words[@]+"${words[@]}"}; do # (an empty array is an error with set -u before bash 4.4)
    neg=+ not=
    if [[ $w == !* ]]; then neg=- not=! w=${w:1}; fi
    case $w in
      -w | -F | -i | -s) if [[ $neg == + ]]; then TQ_FLAGS+=("$w"); else pat+=("!$w"); fi ;;
      ext:?* | path:?* | file:?*) TQ_FILTERS+="$neg${w/#file:/path:}"$'\n' ;;
      type:?*) if [[ $neg == + ]]; then TQ_TYPES+=(-t "${w#type:}"); else TQ_TYPES+=(-T "${w#type:}"); fi ;;
      # only the option words lose the backslash: \bfoo\b and \d+ are regexes
      \\ext:?* | \\path:?* | \\file:?* | \\type:?* | \\-[wFis]) pat+=("$not${w:1}") ;;
      *) pat+=("$not$w") ;;
    esac
  done
  TQ_PATTERN="${pat[*]:-}"
}

# text_query_filter FILTERS: stdin "path:line:text" lines (rg --no-heading --line-number) -> those whose path passes
# every filter of text_query_parse. Needs awk.
text_query_filter() {
  local filters=${1:-}
  [[ -n $filters ]] || { cat; return; }
  # through the environment: -v would read backslash escapes in the values
  TQ_FILTERS=$filters awk '
    # a glob (* any run inside a name, ** across folders, ? one character) or plain text as an awk regex
    function rx(g,   out, i, c) {
      out = ""
      for (i = 1; i <= length(g); i++) {
        c = substr(g, i, 1)
        if (c == "*") { if (substr(g, i + 1, 1) == "*") { out = out ".*"; i++ } else out = out "[^/]*" }
        else if (c == "?") out = out "[^/]"
        else if (index("\\.[]()+{}|^$", c)) out = out "\\" c
        else out = out c
      }
      return out
    }
    BEGIN {
      n = split(ENVIRON["TQ_FILTERS"], lines, "\n")
      for (i = 1; i <= n; i++) {
        if (lines[i] == "") continue
        sign[++m] = substr(lines[i], 1, 1)
        kind = substr(lines[i], 2, index(lines[i], ":") - 2); val = substr(lines[i], index(lines[i], ":") + 1)
        cs[m] = (val != tolower(val))
        # comma separated values are alternatives, for both kinds
        k = split(val, ex, ","); alt = ""
        for (j = 1; j <= k; j++) alt = alt (j > 1 ? "|" : "") rx(ex[j])
        re[m] = (kind == "ext") ? "\\.(" alt ")$" : "(" alt ")"
      }
    }
    {
      path = $0; sub(/:[0-9]+:.*/, "", path); low = tolower(path)
      for (i = 1; i <= m; i++) if (((cs[i] ? path : low) ~ re[i]) != (sign[i] == "+")) next
      print
    }'
}
