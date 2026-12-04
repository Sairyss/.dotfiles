#!/usr/bin/env bash
# Usage: herdr-app-run.sh [--update] [CASE-PATTERN]
#
# Tests for bin/herdr-app-run and bin/herdr-app-remote against fake `herdr-app` and `hc` (no app, no machine, nothing
# of the live session is touched). Each case prints what the scripts did (--dry-run output, which terminals were asked
# with `hc get`, labels set); all of it is compared with herdr-app-run.expected next to this file. --update rewrites
# that file instead: check the diff before committing it. CASE-PATTERN (a bash glob) runs only matching cases, and
# then only compares those.
#
# The fake window: space s1 (this computer): t1 zsh and t4 nvim in /l/proj. Space s2 (machine m1): m1/t2 zsh and
# m1/t3 nvim in /r/proj. Space s3 (machine m2): m2/t5 zsh in /x. FOCUS picks the app's focused pane (p1..p5).
#
# Needs bash, python3, diff. Finds the scripts in ${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-~/.config}/herdr-app}/bin.
set -euo pipefail

home="${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}"
RUN="$home/bin/herdr-app-run"
REMOTE="$home/bin/herdr-app-remote"
expected="$home/tests/herdr-app-run.expected"
update= only='*'
for a; do case $a in --update) update=1 ;; -h|--help) sed -n '2,/^set -/{/^#/s/^# \{0,1\}//p;}' "$0"; exit 0 ;; *) only=$a ;; esac; done

T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT

# ---------- the fakes ----------

cat >"$T/herdr-app" <<'EOF'
#!/usr/bin/env bash
[[ -z ${NO_APP:-} ]] || exit 1
case $1 in
  status) printf '{"focused_pane":"%s"}\n' "${FOCUS:-p9}" ;;
  ls) cat <<'J'
{"spaces":[
 {"id":"s1","tabs":[{"id":"tb1","terminals":[{"terminal":"t1","pane":"p1"}]},{"id":"tb4","terminals":[{"terminal":"t4","pane":"p4"}]}]},
 {"id":"s2","machine":"m1","tabs":[{"id":"tb2","terminals":[{"terminal":"m1/t2","pane":"p2"}]},{"id":"tb3","terminals":[{"terminal":"m1/t3","pane":"p3"}]}]},
 {"id":"s3","machine":"m2","tabs":[{"id":"tb5","terminals":[{"terminal":"m2/t5","pane":"p5"}]}]}]}
J
    ;;
  *) echo "{}" ;;
esac
EOF

# hc: ls/get from the window above; label, exec, events are logged to $T/hc.log. For the forwarding cases it also plays
# the host: `events` answers the first run.req.<id> label set (HOST=answer) or never (HOST=none). FAIL_GET=ADDRESS:
# that terminal doesn't answer `hc get` (a slow or gone machine).
cat >"$T/hc" <<'EOF'
#!/usr/bin/env bash
D=$(dirname "$0")
fg() { printf '{"argv":["zsh"],"labels":{},"foreground":{"name":"%s","cwd":"%s","argv":["%s"]}}\n' "$1" "$2" "$1"; }
case $1 in
  ls) echo '{"terminals":[{"address":"t1","agent":"zsh","cwd":"/l/proj"},{"address":"t4","agent":"zsh","cwd":"/l/proj"},
    {"address":"m1/t2","agent":"zsh","cwd":"/r/proj"},{"address":"m1/t3","agent":"zsh","cwd":"/r/proj"},
    {"address":"m2/t5","agent":"zsh","cwd":"/x"}]}' ;;
  get)
    echo "get $2" >>"$D/hc.log"
    [[ $2 != "${FAIL_GET:-}" ]] || exit 1
    case $2 in
      t1|m1/t2) fg zsh "$([[ $2 == t1 ]] && echo /l/proj || echo /r/proj)" ;;
      t4) fg nvim /l/proj ;;
      m1/t3) fg nvim /r/proj ;;
      m2/t5) fg zsh /x ;;
    esac ;;
  label)
    shift; echo "label $*" >>"$D/hc.log"
    [[ -z ${FAIL_LABEL:-} ]] ;;
  events)
    echo '{"terminals":[]}'
    [[ ${HOST:-none} == answer ]] || { sleep 5; exit 0; }
    for _ in $(seq 200); do
      k=$(grep -o 'run\.req\.[0-9.]*=' "$D/hc.log" 2>/dev/null | tail -n1) && [[ -n $k ]] && break
      sleep 0.01
    done
    id=${k#run.req.} id=${id%=}
    # a stale answer for another request first: it must be ignored
    printf '{"params":{"type":"labels","data":{"labels":{"run.res.9.9":"{\\"id\\":\\"9.9\\",\\"code\\":5,\\"out\\":\\"WRONG\\"}"}}}}\n'
    printf '{"params":{"type":"labels","data":{"labels":{"run.ack.%s":"1"}}}}\n' "$id"
    printf '{"params":{"type":"labels","data":{"labels":{"run.res.%s":"{\\"id\\":\\"%s\\",\\"code\\":3,\\"out\\":\\"host ran it\\"}"}}}}\n' "$id" "$id"
    sleep 5 ;;
  *) echo "$*" >>"$D/hc.log" ;;
esac
EOF
chmod +x "$T/herdr-app" "$T/hc"

# ---------- running a case ----------

out="$T/actual"
: >"$out"
# norm: stable output (the argv JSON of a new tab, request ids, the temp dir)
norm() { sed -E -e 's/--argv (\\.|[^ \\])+/--argv <argv>/' -e 's/[0-9]+\.[0-9]{10,}/<id>/g' -e "s#$T#<tmp>#g" -e "s#${T##*/}#<tmp-name>#g"; }

# case NAME [VAR=value...] -- ARGS...: herdr-app-run in a clean environment
case_() {
  local name=$1; shift
  [[ $name == $only ]] || return 0
  local vars=()
  while [[ $1 != -- ]]; do vars+=("$1"); shift; done
  shift
  : >"$T/hc.log"
  {
    echo "### $name: ${vars[*]} herdr-app-run $*"
    local rc=0
    (cd "$T" && env -i PATH=/usr/bin:/bin HOME="$T" XDG_STATE_HOME="$T/state" HERDR_APP_BIN="$T/herdr-app" HC_BIN="$T/hc" \
      HERDR_APP_RUN_ACK_TIMEOUT=0.5 "${vars[@]}" bash "$RUN" "$@") >"$T/run.out" 2>&1 || rc=$?
    grep -v '^hc label \\<terminal\\>' "$T/run.out" || true
    echo "rc=$rc"
    echo "asked: $(sed -n 's/^get //p' "$T/hc.log" | sort | tr '\n' ' ')"
    grep -v '^get ' "$T/hc.log" | sed 's/^/hc: /' || true
    echo
  } | norm >>"$out"
}

# ---------- herdr-app-run on this computer ----------

case_ local-tab            FOCUS=p1 -- --dry-run --tab -- true
case_ local-default-idle   FOCUS=p1 -- --dry-run -- make
case_ local-reuse          FOCUS=p1 -- --dry-run --reuse --tab -- nvim .
case_ local-idle           FOCUS=p4 -- --dry-run --idle -- make
case_ local-shell          FOCUS=p1 -- --dry-run --shell
case_ local-workspace-same FOCUS=p1 -- --dry-run --workspace -- make
case_ local-workdir-new    FOCUS=p1 -- --dry-run --work-dir /l/other

# ---------- the focused terminal is on a machine (prefix keys, tv: --from) ----------

case_ remote-tab           -- --dry-run --from m1/t2 --tab -- true
case_ remote-default       -- --dry-run --from m1/t2 -- true
case_ remote-split         -- --dry-run --from m1/t2 --split -- true
case_ remote-reuse-hit     -- --dry-run --from m1/t2 --reuse --tab -- nvim .
case_ remote-reuse-focus   FOCUS=p2 -- --dry-run --reuse -- nvim .
case_ remote-reuse-miss    -- --dry-run --from m1/t2 --reuse --tab -- btop
case_ remote-shell         -- --dry-run --from m1/t2 --shell
case_ remote-workspace     -- --dry-run --from m1/t2 --workspace
case_ remote-workdir-other -- --dry-run --from m1/t2 --work-dir /r/new
case_ remote-idle          -- --dry-run --from m1/t2 --idle -- make

# ---------- HERDR_MACHINE: a machine's request, or a caller that names the machine (empty: this computer) ----------

case_ mach-reuse           HERDR_MACHINE=m1 HERDR_APP_RUN_CWD=/r/proj -- --dry-run --reuse --tab -- nvim .
case_ mach-reuse-other-foc HERDR_MACHINE=m1 HERDR_APP_RUN_CWD=/r/proj FOCUS=p5 -- --dry-run --reuse -- nvim .
case_ mach-tab             HERDR_MACHINE=m1 HERDR_APP_RUN_CWD=/r/proj FOCUS=p1 -- --dry-run --tab -- true
case_ mach-workdir         HERDR_MACHINE=m1 FOCUS=p1 -- --dry-run --work-dir /r/proj
case_ mach-workdir-cmd     HERDR_MACHINE=m1 FOCUS=p1 -- --dry-run --work-dir /r/proj -- make
case_ mach-empty-reuse     HERDR_MACHINE= -- --dry-run --from m1/t2 --reuse --tab -- nvim .
case_ mach-empty-workdir   HERDR_MACHINE= -- --dry-run --from m1/t2 --work-dir /l/proj
case_ mach-empty-workspace HERDR_MACHINE= -- --dry-run --from m1/t2 --workspace
case_ mach-empty-workdir-pwd HERDR_MACHINE= -- --dry-run --from m1/t2 --work-dir .
case_ nofocus-workdir-pwd  -- --dry-run --work-dir . -- make
case_ mach-get-fails       HERDR_MACHINE=m1 FAIL_GET=m1/t2 FOCUS=p1 -- --dry-run --work-dir /r/proj -- make

# ---------- forwarding: on a machine, no app; hc carries the request to the host ----------

case_ fwd-answered         NO_APP=1 HOST=answer HERDR_APP_RUN_VIA=t2 -- --tab -- echo hi
case_ fwd-nohost-terminal  NO_APP=1 HC_TERMINAL_ID=t2 -- --dry-run --tab -- echo hi
case_ fwd-nohost-borrowed  NO_APP=1 HERDR_APP_RUN_VIA=t2 -- --tab -- echo hi
case_ fwd-label-fails      NO_APP=1 FAIL_LABEL=1 HERDR_APP_RUN_VIA=t2 -- --tab -- echo hi
case_ fwd-refused-here     NO_APP=1 HC_TERMINAL_ID=t2 -- --dry-run --idle -- echo hi
case_ fwd-refused-borrowed NO_APP=1 HERDR_APP_RUN_VIA=t2 -- --idle -- echo hi
case_ fwd-workdir          NO_APP=1 HOST=answer HERDR_APP_RUN_VIA=t2 -- --work-dir /tmp --track-dir
case_ fwd-ask-nomatch      NO_APP=1 HOST=answer HERDR_APP_RUN_VIA=t2 -- --ask-if '^x' --tab -- echo hi
case_ fwd-ask-match        NO_APP=1 HERDR_APP_RUN_VIA=t2 -- --ask-if '^echo' --tab -- echo hi
case_ fwd-idle-askif       NO_APP=1 HERDR_APP_RUN_VIA=t2 -- --idle --ask-if '^x' -- echo hi

# ---------- herdr-app-remote: the host's filter, check and handler ----------

# its pieces are defined as top-level variables and functions; they are taken out of the script and run alone
host() {
  local name=$1; shift
  [[ $name == $only ]] || return 0
  { echo "### $name"; "$@" 2>&1 | tr '\0' '|'; echo; } >>"$out"
}
get_def() { sed -n "/^$1=/,/^'\$/p; /^$1() {/,/^}/p" "$REMOTE"; }
ev() { printf '{"params":{"type":"labels","terminal":"%s","data":{"labels":%s}}}\n' "$1" "$2"; }

filter_events() {
  eval "$(get_def FILTER)"
  { echo '{"terminals":[{"address":"m1/t2","labels":{"run.req.0.1":"OLD"}}]}' # the snapshot: never run
    ev m1/t2 '{"run.req.0.1":"OLD","job.state":"working"}'  # ... not even when a later event still carries it
    ev m1/t2 '{"run.req.1.1":"A"}'
    ev m1/t2 '{"run.req.1.1":"A","run.req.2.2":"B"}'      # a second request on the same terminal
    ev m1/t2 '{"run.req.2.2":"B","job.state":"x"}'         # A answered; B seen once only
    ev m1/t2 '{}'
    ev m1/t2 '{"run.req.x\nm2/t5":"7.7\t{}"}'              # an id that isn't digits and dots: skipped
    ev t5 '{"run.req.3.3":"L"}'; } | python3 -I -c "$FILTER"  # this computer's terminal: ignored
}
check() { eval "$(get_def CHECK)"; python3 -I -c "$CHECK" m1 "$@"; }
host host-filter filter_events
host host-check-ok          check 7.7 '{"id":"7.7","cwd":"/r","from":"t2","args":["--reuse","--tab","--","nvim","."]}'
host host-check-other-from  check 7.7 '{"id":"7.7","cwd":"/r","args":["--from","m2/t9","x"]}'
host host-check-id-mismatch check 7.7 '{"id":"8.8","cwd":"/r","args":["x"]}'
host host-check-bad-id      check '7 x=y' '{"id":"7 x=y","cwd":"/r","args":["x"]}'
host host-check-relative    check 7.7 '{"id":"7.7","cwd":"r","args":["x"]}'
host host-check-flag        check 7.7 '{"id":"7.7","cwd":"/r","args":["--here","x"]}'
host host-check-workdir     check 7.7 '{"id":"7.7","cwd":"/r","args":["--work-dir","/r/p","--track-dir"]}'
host host-check-not-json    check 7.7 'not json'

handle_case() { # LABEL-VALUE REQUEST: handle REQUEST while the terminal's label holds LABEL-VALUE
  local hc="$T/hhc" app="$T/herdr-app" run="$T/hrun"
  cat >"$hc" <<EOF
#!/usr/bin/env bash
case \$1 in
  get) python3 -I -c 'import json,sys; print(json.dumps({"labels":{"run.req.7.7":sys.argv[1]}}))' '$1' ;;
  label) shift; echo "label \$*" >>"$T/hhc.log" ;;
esac
EOF
  printf '#!/usr/bin/env bash\necho "ran: MACHINE=$HERDR_MACHINE FROM=$HERDR_APP_RUN_FROM CWD=$HERDR_APP_RUN_CWD $*"; exit 4\n' >"$run"
  chmod +x "$hc" "$run"
  dbg() { :; }
  eval "$(get_def CHECK)"; eval "$(get_def handle)"; eval "$(get_def answer)"
  : >"$T/hhc.log"
  handle m1/t2 7.7 "$2"
  cat "$T/hhc.log"
}
req='{"id":"7.7","cwd":"/r","from":"t2","args":["--tab","--","nvim","."]}'
host host-handle-live      handle_case "$req" "$req"
host host-handle-withdrawn handle_case "${req/nvim/vim}" "$req"
refused='{"id":"7.7","cwd":"/r","args":["--idle","x"]}'
host host-handle-refused   handle_case "$refused" "$refused"
host host-handle-refused-withdrawn handle_case "$req" "$refused" # nobody waits for it: not even a refusal is written

# the listener: `start` keeps one that runs this version and replaces an older one (it keeps the code it started with,
# and an old one doesn't understand a new client's requests). A copy of the script under its own lock directory.
listener_case() {
  local d="$T/listener" r rc=0
  mkdir -p "$d/run" "$d/bin"
  cp "$REMOTE" "$d/bin/herdr-app-remote"
  printf '#!/usr/bin/env bash\n[[ $1 == events ]] && exec sleep 60\nexit 0\n' >"$d/hc"
  chmod +x "$d/hc"
  r=$d/bin/herdr-app-remote
  (
    export XDG_RUNTIME_DIR="$d/run" HERDR_APP_REMOTE="$r" HC_BIN="$d/hc" HERDR_APP_BIN="$T/herdr-app" \
      XDG_STATE_HOME="$d/st"
    pid() { cat "$d/run/herdr-app-remote-$(id -u).lock/pid" 2>/dev/null; }
    wait_pid() { local n; for n in $(seq 20); do [[ -n $(pid) && $(pid) != "$1" ]] && return; sleep 0.1; done; }
    "$r" start; wait_pid ""; a=$(pid)
    "$r" start; sleep 0.3
    [[ $(pid) == "$a" ]] && echo "same version: kept" || echo "same version: REPLACED"
    echo "# a newer version" >>"$r"
    "$r" start; wait_pid "$a"
    [[ $(pid) != "$a" ]] && echo "newer script: replaced" || echo "newer script: KEPT"
    kill -0 "$a" 2>/dev/null && echo "the old one is STILL RUNNING" || echo "the old one is gone"
    "$r" stop
    # one run by hand (no setsid: it shares the group of its shell): stop ends its whole pipeline too
    ("$r" watch >/dev/null 2>&1 &)
    sleep 0.5
    "$r" stop
    sleep 0.3
    [[ -z $(pgrep -f "^sleep 60$" -P "$(pgrep -d, -f "[/]listener/bin/herdr-app-remote" || echo 1)") ]] &&
      [[ -z $(pgrep -f "[/]listener/bin/herdr-app-remote watch") ]] && echo "by hand: nothing left" ||
      echo "by hand: PROCESSES LEFT"
  ) || rc=$?
  echo "rc=$rc"
}
host host-listener-version listener_case

# ---------- compare ----------

if [[ -n $update ]]; then
  [[ $only == '*' ]] || { echo "--update needs all cases (no pattern)" >&2; exit 2; }
  cp "$out" "$expected"
  echo "wrote $expected"
  exit 0
fi
want=$expected
if [[ $only != '*' ]]; then # only the cases that ran
  want="$T/expected"
  awk -v names="$(grep '^### ' "$out" | cut -d: -f1)" 'BEGIN { n = split(names, a, "\n"); for (i = 1; i <= n; i++) keep[a[i]] }
    /^### / { split($0, h, ":"); on = (h[1] in keep) } on' "$expected" >"$want"
fi
if diff -u "$want" "$out"; then
  echo "ok: $(grep -c '^### ' "$out") cases"
else
  echo "FAILED (expected: $expected)" >&2
  exit 1
fi
