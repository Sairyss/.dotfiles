#!/usr/bin/env bash
# Library (only defines functions; source it). Colours file rows for tv itself: tv draws ANSI in a row when the
# channel sets `[source] ansi = true`, but only for the line as the command prints it (not through a `display`
# template), so the line has to be just the coloured text. herdr-app's tv mod colours its rows from the same
# `[source] states` of the channel, so one list of rules serves both.
#
# status_ansi_paths CHANNEL.toml: stdin is the rows of scripts/file-rows (path, relative path, git status, name,
# directory; tab-separated), stdout is one line each: a bar for the status' shape, a no-break space (U+00A0) and the
# relative path, bar and path in the colour of the status, like the bar in front of a row in the mod. With no colour
# the bar is a plain space, so the paths stay aligned. A channel gets the path back from a line with
# `{strip_ansi|split:\t:0|split:\u00a0:-1}` (the TOML escape for U+00A0); the same template serves the mod's rows,
# which have no such space. The rules are the channel's `states = [{ match = "regex", color = "name", shape = "..." },
# ...]`, one rule per line or all on one, first match wins (the mod's rules, mods/README.md "row decoration").
# Colour names are the mod's palette on the terminal's own 16 colours, as the mod takes them, so tv's theme decides
# the shades: red, green, amber, blue, purple, cyan, dim and none. Shapes, as the mod draws them: solid "┃" (default),
# dots "⋮", hollow "║", under "▁". No rule, "none" or an empty status: no bar. A pattern is matched
# case-insensitively as an awk (POSIX ERE) regex, so keep to simple patterns. Needs awk (POSIX).

# awk code shared by the functions below: val(), bar(), sgr() and the pass over the channel file that fills
# pat[], col[] and shp[] (n rules). The program using it runs on the channel file first, then on the rows.
_STATUS_ANSI_RULES='
    # the quoted value of `key = "..."` in a rule (TOML basic string: only \\ is unescaped), empty when absent
    function val(s, key,   i, r) {
      i = index(s, key " = \"")
      if (!i) return ""
      r = substr(s, i + length(key) + 4)
      r = substr(r, 1, index(r, "\"") - 1)
      gsub(/\\\\/, "\\", r)
      return r
    }
    function bar(shape) { return (shape == "dots") ? "⋮" : (shape == "hollow") ? "║" : (shape == "under") ? "▁" : "┃" }
    function sgr(color,   c) {
      c = (color == "red") ? "31" : (color == "green") ? "32" : (color == "amber" || color == "orange") ? "33" \
        : (color == "blue") ? "34" : (color == "purple") ? "35" : (color == "cyan") ? "36" : (color == "dim") ? "2" : ""
      return c
    }
    FNR == NR {
      if ($0 ~ /^\[/) insrc = ($0 ~ /^\[source\]/)
      if (!insrc) next
      if ($0 ~ /^states[ ]*=[ ]*\[/) { instates = 1; sub(/^states[ ]*=[ ]*\[/, "") }
      if (!instates) next
      # every {...} on the line is one rule
      line = $0
      while ((i = index(line, "{")) && (j = index(line, "}"))) {
        rule = substr(line, i, j - i + 1); line = substr(line, j + 1)
        n++; pat[n] = tolower(val(rule, "match")); col[n] = sgr(val(rule, "color")); shp[n] = bar(val(rule, "shape"))
      }
      if ($0 ~ /^[ ]*\]/ || $0 ~ /\}[ ]*,?[ ]*\][ ]*$/) instates = 0
      next
    }
'

status_ansi_paths() {
  local toml=${1:?status_ansi_paths: needs the channel file}
  awk -F'\t' -v nb="$(printf '\302\240')" "$_STATUS_ANSI_RULES"'
    {
      c = ""; w = tolower($3)
      for (k = 1; k <= n; k++) if (w ~ pat[k]) { c = col[k]; b = shp[k]; break }
      print (c == "" ? " " nb $2 : "\033[" c "m" b nb $2 "\033[0m")
    }' "$toml" -
}

# status_ansi_entries CHANNEL.toml STATUS_FIELD LABEL [DETAIL]: for rows whose label is not just a path. Stdin is
# tab-separated
# rows, stdout is one entry per row, ended by U+001E (a channel sets `entry_delimiter = "\u001e"`): the LABEL in the
# colour of the status of field STATUS_FIELD (0-based, as in `{split:\t:N}`), a newline and the row itself. LABEL is
# a template: text with {N} for field N of the row. DETAIL (optional, a template too) is drawn dim after the label, as
# the mod's `detail` after its `title`. tv draws only the first line of an entry and keeps the rest for
# its templates, so a channel reads field N of either kind of line with `{strip_ansi|split:\n:-1|split:\t:N}` (the
# mod's plain rows have no newline). The bar and colours as above; a plain space and the label when no rule matches.
status_ansi_entries() {
  local toml=${1:?status_ansi_entries: needs the channel file} sf=${2:?status field} label=${3:?label} detail=${4:-}
  awk -F'\t' -v sf="$sf" -v label="$label" -v detail="$detail" "$_STATUS_ANSI_RULES"'
    # a template with every {N} replaced by field N of the row, scanned once (inserted text is never read again)
    function fill(tpl,   out, rest) {
      out = ""; rest = tpl
      while (match(rest, /\{[0-9]+\}/)) {
        out = out substr(rest, 1, RSTART - 1) $(substr(rest, RSTART + 1, RLENGTH - 2) + 1)
        rest = substr(rest, RSTART + RLENGTH)
      }
      out = out rest
      # the text is drawn on one line: control characters (an escape, a carriage return) would act as terminal commands
      gsub(/[\001-\037\177]/, " ", out)
      return out
    }
    {
      c = ""; w = tolower($(sf + 1))
      for (k = 1; k <= n; k++) if (w ~ pat[k]) { c = col[k]; b = shp[k]; break }
      t = fill(label); d = (detail == "") ? "" : "  \033[2m" fill(detail) "\033[0m"
      # (even with no colour the label has an escape: tv shows only the first line of an entry that has one)
      printf "%s%s\n%s\036", (c == "" ? "\033[0m  " t "\033[0m" : "\033[" c "m" b " " t "\033[0m"), d, $0
    }' "$toml" -
}
