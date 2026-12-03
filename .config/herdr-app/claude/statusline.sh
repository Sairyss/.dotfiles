#!/usr/bin/env bash
# Usage: statusline.sh < status-JSON   (Claude Code runs it as the `statusLine` command of ~/.claude/settings.json)
# Claude Code status line: context, 5h / 7d limits, cost, model, git branch, folder. It also saves the rate limits for
# the over9k-usage mod, and the context, model and git branch for the annotate mod. No `set -e`: a status line has to
# print what it can when one part fails.
# Needs: bash, jq, git, awk, coreutils stat (GNU -c).

input=$(cat)

# Save rate limits for herdr-app's over9k-usage mod (it reads this file; Claude
# Code gives limits only to the status line). Same merge as the mod's own
# claude-statusline.sh: a limit is only replaced by one further on, so an idle
# session's old values don't overwrite newer ones. Failures are ignored.
save_usage() {
  local u="$HOME/.cache/over9k/usage" lock old
  lock="$u/claude.json.lock"
  mkdir -p "$u"
  find "$lock" -maxdepth 0 -mmin +1 -exec rmdir {} + 2>/dev/null
  mkdir "$lock" 2>/dev/null || return 0
  old=$(jq -c 'select(type == "object")' "$u/claude.json" 2>/dev/null) || old=
  [ -n "$old" ] || old=null
  # Same window: the reading from the session active last wins, even with less
  # used (a reset inside the window). An idle session redraws its old values, so
  # its transcript's mtime orders readings, not the percentage.
  tp=$(printf '%s' "$input" | jq -r '.transcript_path // empty' 2>/dev/null)
  ts=$(stat -c %Y "$tp" 2>/dev/null || date +%s)
  printf '%s' "$input" | jq -ce --argjson old "$old" --argjson ts "$ts" '
    def further($new; $was):
      if ($was | type) != "object" or ($was.resets_at // 0) <= now then $new + {ts: $ts}
      elif ($new | type) != "object" then $was
      elif ($new.resets_at // 0) > ($was.resets_at // 0) + 60 then $new + {ts: $ts}
      elif ($new.resets_at // 0) < ($was.resets_at // 0) - 60 then $was
      elif $ts >= ($was.ts // 0) then $new + {ts: $ts}
      else $was end;
    select(.rate_limits != null)
    | {at: (now | floor), five_hour: further(.rate_limits.five_hour; $old.five_hour), seven_day: further(.rate_limits.seven_day; $old.seven_day)}' \
    > "$u/claude.json.$$" 2>/dev/null && mv "$u/claude.json.$$" "$u/claude.json" || rm -f "$u/claude.json.$$"
  rmdir "$lock" 2>/dev/null
  return 0
}
save_usage

cwd=$(echo "$input" | jq -r '.workspace.current_dir // .cwd // empty')
model=$(echo "$input" | jq -r '.model.display_name // empty')
context_used=$(echo "$input" | jq -r '.context_window.used_percentage // empty')
five_hour_pct=$(echo "$input" | jq -r '.rate_limits.five_hour.used_percentage // empty')
seven_day_pct=$(echo "$input" | jq -r '.rate_limits.seven_day.used_percentage // empty')
total_cost=$(echo "$input" | jq -r '.cost.total_cost_usd // empty')

# Save the context, the model and the git branch for herdr-app's annotate mod, next to the files claude/answers.mjs keeps
# for this terminal (its bottom bar shows them). Called once the branch is known (below). Only inside the app and when
# that folder exists and is ours (answers.mjs makes it on the first prompt); nothing is created here. Failures are
# ignored.
save_context() {
  [ -n "$HC_TERMINAL_ID" ] && [ -z "$HERDR_PANE_ID$HERDR_SOCKET_PATH" ] || return 0
  local uid=$UID dir tmp new file pct=null
  case $context_used in ''|*[!0-9.]*) ;; *) pct=$context_used ;; esac
  [ "$pct" != null ] || [ -n "$model" ] || [ -n "$branch" ] || return 0
  dir=${XDG_RUNTIME_DIR:-/run/user/$uid}
  [ -d "$dir" ] || dir=${TMPDIR:-/tmp}
  dir=$dir/herdr-app-answers-$uid
  [ -d "$dir" ] && [ ! -L "$dir" ] && [ -O "$dir" ] || return 0
  new=$(jq -nc --argjson p "$pct" --arg m "$model" --arg b "$branch" --arg d "$dirty" \
    '{pct: $p, model: $m, branch: $b, dirty: ($d != "")}' 2>/dev/null) || return 0
  file=$dir/${HC_TERMINAL_ID//[^A-Za-z0-9_.-]/_}.ctx
  # the status line refreshes often and mostly says the same: write only a change
  [ "$new" = "$(cat "$file" 2>/dev/null)" ] && return 0
  tmp=$dir/.ctx.$$
  (umask 077; printf '%s\n' "$new" > "$tmp") 2>/dev/null && mv -f "$tmp" "$file" 2>/dev/null || rm -f "$tmp" 2>/dev/null
  return 0
}

# Real ESC bytes via ANSI-C quoting — NOT double-quoted strings
RESET=$'\033[0m'
BLUE=$'\033[0;34m'
PURPLE=$'\033[0;35m'
RED=$'\033[0;31m'
YELLOW=$'\033[0;33m'
GREEN=$'\033[0;32m'
DIM=$'\033[38;5;250m'

# Grey pipe separator used between all segments
SEP="${DIM} │ ${RESET}"

# Pick a color for a usage bar based on used% (green < 50, yellow 50-79, red 80+)
bar_color() {
  local pct=$1
  if [ "$pct" -ge 80 ]; then
    printf "%s" "$RED"
  elif [ "$pct" -ge 50 ]; then
    printf "%s" "$YELLOW"
  else
    printf "%s" "$GREEN"
  fi
}

# Shorten home directory to ~
if [ -n "$cwd" ]; then
  # (the ~ quoted: unquoted, bash expands it back to $HOME; and $HOME quoted so it is matched as text)
  [[ $cwd == "$HOME" || $cwd == "$HOME"/* ]] && cwd="~${cwd#"$HOME"}"
fi

# Build git branch segment
git_segment=""
if [ -n "$cwd" ]; then
  expanded_cwd="${cwd/#\~/$HOME}"
  branch=$(git -C "$expanded_cwd" rev-parse --abbrev-ref HEAD 2>/dev/null)
  if [ -n "$branch" ]; then
    if git -C "$expanded_cwd" diff --quiet 2>/dev/null && git -C "$expanded_cwd" diff --cached --quiet 2>/dev/null; then
      dirty=""
    else
      dirty="*"
    fi
    git_segment="${SEP}${PURPLE}${branch}${dirty}${RESET}"
  fi
fi
save_context

# Helper: render a compact 5-char dot bar with half-step resolution (0-100)
# ● (U+25CF) full, ◉ (U+25C9) half-step, ○ (U+25CB) empty — all in bar color.
# Uses integer arithmetic only — safe under any locale.
# E.g. 50% at color GREEN → green ●● + green ◉ + ○○
# make_bar <used_pct_int> <color_escape>
make_bar() {
  local used_int=$1
  local bar_color_esc=$2
  local bar_width=5
  # halves = round(pct * width * 2 / 100), integer rounding via +50 before divide
  local halves=$(( (used_int * bar_width * 2 + 50) / 100 ))
  local full_dots=$(( halves / 2 ))
  local has_half=$(( halves % 2 ))
  local empty_dots=$(( bar_width - full_dots - has_half ))
  local bar=""
  local i
  for (( i=0; i<full_dots;  i++ )); do bar="${bar}${bar_color_esc}●${RESET}"; done
  (( has_half )) && bar="${bar}${bar_color_esc}◉${RESET}"
  for (( i=0; i<empty_dots; i++ )); do bar="${bar}○"; done
  printf "%s" "$bar"
}

# Build context window bar segment (no leading SEP — always first)
ctx_segment=""
if [ -n "$context_used" ]; then
  ctx_int=$(LC_NUMERIC=C printf '%.0f' "$context_used")
  color=$(bar_color "$ctx_int")
  bar=$(make_bar "$ctx_int" "$color")
  ctx_segment="${DIM}ctx ${RESET}${bar}${DIM} ${ctx_int}%${RESET}"
fi

# Build rate-limit bar segments (no leading SEP — append helper adds it)
rate_segment=""
if [ -n "$five_hour_pct" ]; then
  rate_int=$(LC_NUMERIC=C printf '%.0f' "$five_hour_pct")
  color=$(bar_color "$rate_int")
  bar=$(make_bar "$rate_int" "$color")
  rate_segment="${DIM}5h ${RESET}${bar}${DIM} ${rate_int}%${RESET}"
  if [ -n "$seven_day_pct" ]; then
    week_int=$(LC_NUMERIC=C printf '%.0f' "$seven_day_pct")
    week_color=$(bar_color "$week_int")
    week_bar=$(make_bar "$week_int" "$week_color")
    rate_segment="${rate_segment}${SEP}${DIM}7d ${RESET}${week_bar}${DIM} ${week_int}%${RESET}"
  fi
elif [ -n "$seven_day_pct" ]; then
  week_int=$(LC_NUMERIC=C printf '%.0f' "$seven_day_pct")
  color=$(bar_color "$week_int")
  bar=$(make_bar "$week_int" "$color")
  rate_segment="${DIM}7d ${RESET}${bar}${DIM} ${week_int}%${RESET}"
fi

# Build cost segment (no leading SEP — append helper adds it)
cost_segment=""
if [ -n "$total_cost" ]; then
  # Format with 2 decimal places; flag sub-cent values
  cost_fmt=$(LC_NUMERIC=C printf '%.2f' "$total_cost" 2>/dev/null)
  if [ -n "$cost_fmt" ]; then
    cost_cents=$(echo "$total_cost" | awk '{printf "%d", $1 * 100}')
    if [ "$cost_cents" -eq 0 ] && [ "$total_cost" != "0" ] && [ "$total_cost" != "0.0" ] && [ "$total_cost" != "0.00" ]; then
      cost_display='<$0.01'
    else
      cost_display="\$${cost_fmt}"
    fi
    cost_segment="${DIM}${cost_display}${RESET}"
  fi
fi

# Build model segment (no leading SEP — append helper adds it)
model_segment=""
if [ -n "$model" ]; then
  model_segment="${DIM}${model}${RESET}"
fi

# Build git branch without leading SEP — append helper adds it
if [ -n "$git_segment" ]; then
  git_segment="${PURPLE}${branch}${dirty}${RESET}"
fi

# Order: ctx │ 5h │ 7d │ model │ branch │ dir
# append() adds SEP between segments and handles the no-leading-separator case
out=""
append() {
  if [ -z "$out" ]; then
    out="$1"
  else
    out="${out}${SEP}$1"
  fi
}

[ -n "$ctx_segment" ]   && append "$ctx_segment"
[ -n "$rate_segment" ]  && append "$rate_segment"
[ -n "$cost_segment" ]  && append "$cost_segment"
[ -n "$model_segment" ] && append "$model_segment"
[ -n "$git_segment" ]   && append "$git_segment"
[ -n "$cwd" ]           && append "${BLUE}${cwd}${RESET}"

printf "%s" "$out"
