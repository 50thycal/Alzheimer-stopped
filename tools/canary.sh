#!/usr/bin/env bash
# canary.sh: a synthetic stranger. It joins the way join.txt tells a stranger to, as a different GitHub account
# (the machine account adx-canary): fork, clone, tools/adx.sh next, fill in the unit file, check, submit, then waits
# for the real checker workflow to judge the pull request on the real hub, asserts the result, and closes the pull
# request. Run by .github/workflows/canary.yml with GH_TOKEN = that account's classic token (scope public_repo).
#
#   GH_TOKEN=... tools/canary.sh
#
# What it proves, end to end on production: the fork flow, the handle matching the pull request author, the file
# being read from the contributor's fork, the checker comment, the lease price surviving the client's release, and
# the closed-pull-request workflow. It cannot run as the repository owner (that would test nothing).
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
UPSTREAM="${CANARY_UPSTREAM:-50thycal/Alzheimer-stopped}"
HUB="${CANARY_HUB:-https://alzheimer-stopped.vercel.app}"
CHECK_WAIT_S="${CANARY_CHECK_WAIT_S:-420}"
CLOSE_WAIT_S="${CANARY_CLOSE_WAIT_S:-240}"
REPO="${UPSTREAM#*/}"
: "${GH_TOKEN:?GH_TOKEN is required (the classic token of the canary account)}"

pass=0; fail=0; report=""
step() { echo "== $*"; }
ok()   { pass=$((pass+1)); report="$report"$'\n'"- ok: $1"; echo "  ok   $1"; }
bad()  { fail=$((fail+1)); report="$report"$'\n'"- FAILED: $1${2:+ ($2)}"; echo "  FAIL $1${2:+ ($2)}"; }
finish() {
  echo; echo "$pass passed, $fail failed"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then { echo "### Canary: $pass passed, $fail failed"; echo "$report"; } >> "$GITHUB_STEP_SUMMARY"; fi
  [ "$fail" = 0 ]; exit $?
}
die() { bad "$1" "${2:-}"; finish; }
ghj() { gh api "$@" 2>/dev/null; }                       # quiet REST helper

ME="$(gh api user --jq .login 2>/dev/null)" || die "gh is not signed in as the canary account" "the token is missing or expired"
ID="$(gh api user --jq .id)"
[ "$ME" != "${UPSTREAM%%/*}" ] || die "refusing to run as the repository owner" "$ME"
echo "canary running as $ME against $UPSTREAM and $HUB"

W="$(mktemp -d)"
# Everything git is told below (a token rewrite, an identity) lives in a throwaway HOME, never in the runner's or
# a developer's own configuration. gh still authenticates through GH_TOKEN.
export HOME="$W/home"; mkdir -p "$HOME"
PR=""; BRANCH=""
cleanup() {
  [ -z "$PR" ] || ghj -X PATCH "repos/$UPSTREAM/pulls/$PR" -f state=closed >/dev/null || true
  [ -z "$BRANCH" ] || ghj -X DELETE "repos/$ME/$REPO/git/refs/heads/$BRANCH" >/dev/null || true
  rm -rf "$W"
}
trap cleanup EXIT

# Git needs the account's token for the fork; a global rewrite keeps it out of every remote URL on disk.
git config --global url."https://x-access-token:${GH_TOKEN}@github.com/".insteadOf "https://github.com/"
git config --global user.name "$ME"; git config --global user.email "${ID}+${ME}@users.noreply.github.com"

step "fork"
ghj -X POST "repos/$UPSTREAM/forks" -f default_branch_only=true >/dev/null || true
for i in $(seq 1 30); do ghj "repos/$ME/$REPO" >/dev/null && break; sleep 2; done
ghj "repos/$ME/$REPO" >/dev/null || die "the fork does not exist" "$ME/$REPO"
ghj -X POST "repos/$ME/$REPO/merge-upstream" -f branch=main >/dev/null && ok "fork exists and main is synced" || bad "fork main could not be synced with upstream"
# Leftovers from an earlier failed run would collide with a new unit branch: close them first.
for b in $(ghj "repos/$ME/$REPO/branches?per_page=100" --jq '.[].name | select(startswith("unit/"))'); do
  n="$(ghj "repos/$UPSTREAM/pulls?head=$ME:$b&state=open" --jq '.[0].number // empty')"
  [ -z "$n" ] || ghj -X PATCH "repos/$UPSTREAM/pulls/$n" -f state=closed >/dev/null || true
  ghj -X DELETE "repos/$ME/$REPO/git/refs/heads/$b" >/dev/null || true
done

step "clone and setup, exactly as join.txt says"
git clone -q "https://github.com/$ME/$REPO.git" "$W/w" || die "could not clone the fork"
cd "$W/w" || exit 2
export ADX_MODEL=canary
unset ADX_DESK ADX_HANDLE ADX_STOP_REMOTE ADX_OFFLINE ADX_NO_PR
tools/adx.sh setup >"$W/setup.log" 2>&1 && ok "adx.sh setup" || die "adx.sh setup failed" "$(tail -2 "$W/setup.log" | tr '\n' ' ')"

step "take a unit"
tools/adx.sh next --kind evidence >"$W/next.log" 2>&1; rc=$?
if [ "$rc" = 120 ]; then echo "STOP notice is up: skipping, which is the correct behaviour"; cat "$W/next.log"; ok "STOP notice honoured (canary skipped)"; finish; fi
if grep -q 'no unit free right now' "$W/next.log"; then echo "every unit is taken or in review right now: nothing to test, not a failure"; ok "desk answered correctly (no unit free); canary skipped"; finish; fi
UNIT="$(sed -n 's/^UNIT  *\(C-[a-z]*-[0-9]*\).*/\1/p' "$W/next.log" | head -1)"
[ "$rc" = 0 ] && [ -n "$UNIT" ] || die "adx.sh next did not hand out a unit" "$(tail -3 "$W/next.log" | tr '\n' ' ')"
PRICE="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).lease.price' ".adx/$UNIT.json")"
ok "took $UNIT at $PRICE points"
BRANCH="unit/$UNIT"

step "fill in the unit file with a minimal, valid answer and check it"
node "$HERE/canary-fill.mjs" "units/$UNIT.json" || die "could not fill in the unit file"
tools/adx.sh check "$UNIT" >"$W/check.log" 2>&1 && ok "local checker says PASSED" || { tools/adx.sh release "$UNIT" other >/dev/null 2>&1; die "the local checker did not pass" "$(head -3 "$W/check.log" | tr '\n' ' ')"; }

step "submit (opens the pull request from the fork, then releases the lease)"
tools/adx.sh submit "$UNIT" >"$W/submit.log" 2>&1 || die "adx.sh submit failed" "$(tail -3 "$W/submit.log" | tr '\n' ' ')"
for i in 1 2 3 4 5; do PR="$(ghj "repos/$UPSTREAM/pulls?head=$ME:$BRANCH&state=open" --jq '.[0].number // empty')"; [ -n "$PR" ] && break; sleep 3; done
[ -n "$PR" ] || die "the pull request was not opened" "$(tail -3 "$W/submit.log" | tr '\n' ' ')"
ok "pull request #$PR opened from $ME:$BRANCH"
AUTHOR="$(ghj "repos/$UPSTREAM/pulls/$PR" --jq .user.login)"
[ "$AUTHOR" = "$ME" ] && ok "the pull request author is the stranger, not the owner" || bad "unexpected pull request author" "$AUTHOR"

step "wait for the real checker workflow (up to ${CHECK_WAIT_S}s)"
body=""; waited=0
while [ "$waited" -lt "$CHECK_WAIT_S" ]; do
  body="$(ghj "repos/$UPSTREAM/issues/$PR/comments?per_page=100" --jq '[.[] | select(.body | contains("<!-- adx-checker -->")) | .body] | last // ""')"
  case "$body" in *"Checker: "*) break;; esac
  sleep 10; waited=$((waited+10))
done
case "$body" in
  *"Checker: PASSED"*) ok "the checker workflow ran on the fork pull request and passed it (${waited}s)";;
  "") bad "no checker comment appeared" "waited ${CHECK_WAIT_S}s; check the check-unit run on PR #$PR";;
  *) bad "the checker did not pass the pull request" "$(printf '%s' "$body" | tr '\n' ' ' | cut -c1-300)";;
esac
case "$body" in *"Worth **$PRICE** points"*) ok "the comment shows the lease price ($PRICE) although the lease was already released";; *) bad "the comment does not show the lease price" "expected Worth **$PRICE** points";; esac
ghj "repos/$UPSTREAM/issues/$PR/labels" --jq '.[].name' | grep -qx 'checks-passed' && ok "labelled checks-passed" || bad "no checks-passed label"

step "the hub's record"
prof="$(curl -fsS -m 20 "$HUB/api/contributors?handle=$ME" 2>/dev/null || true)"
st="$(printf '%s' "$prof" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const o=JSON.parse(s);const x=(o.submissions||[]).find(x=>x.pr===Number(process.argv[1]));process.stdout.write(x?x.state+" "+x.points:"")}catch{}})' "$PR")"
[ "$st" = "passed $PRICE" ] && ok "hub holds PR #$PR as passed at $PRICE points" || bad "hub record is wrong" "got '${st:-nothing}', expected 'passed $PRICE'"

step "close the pull request (the unit-closed workflow should record it)"
ghj -X PATCH "repos/$UPSTREAM/pulls/$PR" -f state=closed >/dev/null && ok "pull request closed" || bad "could not close the pull request"
waited=0; closed_ok=""
while [ "$waited" -lt "$CLOSE_WAIT_S" ]; do
  ghj "repos/$UPSTREAM/issues/$PR/comments?per_page=100" --jq '.[].body' | grep -q 'Closed without merging' && { closed_ok=1; break; }
  sleep 10; waited=$((waited+10))
done
[ -n "$closed_ok" ] && ok "unit-closed workflow recorded the closure (${waited}s)" || bad "no closure comment from unit-closed" "waited ${CLOSE_WAIT_S}s"
PR=""   # already closed; keep cleanup from patching it again

finish
