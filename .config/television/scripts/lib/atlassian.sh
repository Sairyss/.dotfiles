# Source this file (it only defines functions, it doesn't run anything):
#   source "${TELEVISION_CONFIG:-${XDG_CONFIG_HOME:-$HOME/.config}/television}/scripts/lib/atlassian.sh"
# Shared by the Bitbucket and Jira channels. Needs curl and jq; open_url needs xdg-open or open, copy_text wl-copy,
# xclip or pbcopy.
#
# die MESSAGE              prints "<script>: MESSAGE" on stderr and exits 1
# keyring NAME             prints the value of NAME from secret-get ($SECRET_GET, else PATH, else
#                          ~/.config/.zsh/scripts/secret-get), nothing when there is none
# setting NAME             prints the value of NAME: the environment first, else the keyring
# bb_load_settings         sets bb_user, bb_repo and bb_token (ATLASSIAN_EMAIL, BITBUCKET_REPO, BITBUCKET_TOKEN) and checks
#                          them. One token for everything, with the scopes read:pipeline:bitbucket,
#                          read:pullrequest:bitbucket, read:user:bitbucket and read:repository:bitbucket
# bb_api URL               prints the body of a successful Bitbucket answer, dies with the error of a failed one
# bb_ago_def               prints the jq source of `ago` (an ISO time, with any offset, to "5m ago"), to put in front of a
#                          jq program: jq "$(bb_ago_def)"'.. | ago'
# bb_base                  prints the Bitbucket API base URL
# curl_auth USER TOKEN URL [ACCEPT]
#                          GET with basic authentication over https only; prints the body, then the status code on a last line
# strip_ctl                filter: removes control characters except tab and newline from text other people wrote (escape
#                          sequences would move the cursor of the terminal that shows it)
# open_url URL, copy_text TEXT
#                          start a browser / put the text on the clipboard
# Tokens go to curl on stdin (-K -), never on a command line.

bb_base() { printf '%s\n' https://api.bitbucket.org/2.0; }

die() { echo "${0##*/}: $*" >&2; exit 1; }

keyring() {
  local sg=${SECRET_GET:-}
  [[ -n $sg ]] || sg=$(command -v secret-get || echo "${XDG_CONFIG_HOME:-$HOME/.config}/.zsh/scripts/secret-get")
  [[ -x $sg ]] && "$sg" -q "$1" 2>/dev/null || true
}
setting() { local v=${!1:-}; [[ -n $v ]] || v=$(keyring "$1"); printf '%s' "$v"; }

# curl_auth USER TOKEN URL [ACCEPT]: GET with basic authentication; prints the body, then the status code on a line
curl_auth() {
  local cred="$1:$2"
  cred=${cred//\\/\\\\}; cred=${cred//\"/\\\"}
  printf 'user = "%s"\n' "$cred" | curl -sSL -g --max-time 20 --proto =https --proto-redir =https -K - -H "Accept: ${4:-application/json}" -w '\n%{http_code}' "$3"
}

bb_load_settings() {
  [[ -z ${bb_token:-} ]] || return 0
  bb_user=$(setting ATLASSIAN_EMAIL)
  bb_repo=$(setting BITBUCKET_REPO)
  bb_token=$(setting BITBUCKET_TOKEN)
  [[ -n $bb_user && -n $bb_token ]] || die "set ATLASSIAN_EMAIL and BITBUCKET_TOKEN"
  [[ $bb_repo =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || die "set BITBUCKET_REPO (workspace/repo)"
}

bb_api() {
  local out code
  out=$(curl_auth "$bb_user" "$bb_token" "$1" "${ACCEPT:-}") || die "cannot reach Bitbucket"
  code=${out##*$'\n'}
  case $code in
    2??) printf '%s' "${out%$'\n'*}" ;;
    401) die "Bitbucket rejected the credentials" ;;
    403) die "the token lacks a scope (read:pipeline, read:pullrequest, read:user and read:repository, all :bitbucket) or access" ;;
    404) die "repository or item not found" ;;
    *)   die "Bitbucket answered $code" ;;
  esac
}

bb_ago_def() { printf '%s' 'def epoch: if test("Z$") then sub("\\.[0-9]+"; "") | fromdateiso8601
    else capture("^(?<t>[^+Z]+?)(?:\\.[0-9]+)?(?<sg>[+-])(?<h>[0-9]{2}):?(?<m>[0-9]{2})$") as $c
      | (($c.t + "Z") | fromdateiso8601) - (if $c.sg == "+" then 1 else -1 end) * (($c.h | tonumber) * 3600 + ($c.m | tonumber) * 60) end;
  def ago: try ((now - epoch) as $s
  | if $s < 90 then "just now" elif $s < 5400 then "\(($s / 60) | round)m ago"
    elif $s < 129600 then "\(($s / 3600) | round)h ago" else "\(($s / 86400) | round)d ago" end) catch "";'; }

strip_ctl() { tr -d '\000-\010\013-\037\177'; }

open_url() {
  if command -v xdg-open >/dev/null 2>&1; then nohup xdg-open "$1" >/dev/null 2>&1 &
  elif command -v open >/dev/null 2>&1; then open "$1" >/dev/null 2>&1 &
  else die "no xdg-open or open to start a browser"; fi
}

copy_text() {
  printf %s "$1" | { wl-copy || xclip -selection clipboard || pbcopy; } >/dev/null 2>&1 \
    || die "no clipboard tool (wl-copy, xclip, pbcopy)"
}
