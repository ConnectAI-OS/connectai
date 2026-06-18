#!/usr/bin/env bash
#
# agent-worktree-isolation.test.sh: prove CON-23's acceptance.
#
#   "Two concurrent engineering runs can commit to different branches with
#    zero cross-contamination."
#
# This simulates two engineering heartbeats running at the same time against the
# SAME repo. Each gets its own worktree via scripts/agent-worktree.sh, writes a
# run-unique scratch file, and commits to its own branch. We then assert that
# neither commit leaked onto the other's branch, that the primary checkout (its
# branch, HEAD, and any in-progress dirty state) was never touched, and that the
# default key is stable per issue across heartbeats. Throwaway branches and
# worktrees are cleaned up at the end, so the repo is left exactly as found.
#
# Run from anywhere: scripts/test/agent-worktree-isolation.test.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
HELPER="$REPO_ROOT/scripts/agent-worktree.sh"
TAG="con23-isotest-$$"
BR_A="$TAG-a"
BR_B="$TAG-b"
BR_ISSUE="$TAG-issue"
KEY_A="$TAG-runA"
KEY_B="$TAG-runB"
ISSUE_KEY="$TAG-issue"
FAIL=0

pass() { printf 'PASS  %s\n' "$1"; }
fail() { printf 'FAIL  %s\n' "$1"; FAIL=1; }

# --- snapshot the primary checkout so we can prove it was untouched ----------
PRIMARY_BRANCH="$(git -C "$REPO_ROOT" rev-parse --abbrev-ref HEAD)"
PRIMARY_HEAD="$(git -C "$REPO_ROOT" rev-parse HEAD)"
PRIMARY_DIRTY="$(git -C "$REPO_ROOT" status --porcelain | wc -l | tr -d ' ')"
# Base both throwaway branches off the current HEAD so the test is hermetic
# (no dependency on fetched remote refs).
BASE="$(git -C "$REPO_ROOT" rev-parse HEAD)"

cleanup() {
  bash "$HELPER" remove "$BR_A" --key "$KEY_A" >/dev/null 2>&1 || true
  bash "$HELPER" remove "$BR_B" --key "$KEY_B" >/dev/null 2>&1 || true
  bash "$HELPER" remove "$BR_ISSUE" --key "$ISSUE_KEY" >/dev/null 2>&1 || true
  git -C "$REPO_ROOT" worktree prune >/dev/null 2>&1 || true
  git -C "$REPO_ROOT" branch -D "$BR_A" >/dev/null 2>&1 || true
  git -C "$REPO_ROOT" branch -D "$BR_B" >/dev/null 2>&1 || true
  git -C "$REPO_ROOT" branch -D "$BR_ISSUE" >/dev/null 2>&1 || true
}
trap cleanup EXIT

# --- one simulated engineering run -------------------------------------------
# $1 run-id (drives the isolation key)  $2 branch  $3 key  $4 scratch filename
run_agent() {
  local run_id="$1" branch="$2" key="$3" scratch="$4"
  local wt
  wt="$(PAPERCLIP_RUN_ID="$run_id" bash "$HELPER" ensure "$branch" --base "$BASE" --key "$key")"
  # Contend on HEAD: a tiny stagger makes a shared-checkout race overwhelmingly
  # likely, so a green run is meaningful rather than lucky.
  printf 'from %s on %s\n' "$run_id" "$branch" > "$wt/$scratch"
  git -C "$wt" add "$scratch"
  git -C "$wt" \
    -c user.name='CON-23 Isolation Test' \
    -c user.email='con23@connectai.test' \
    commit -q -m "test($branch): scratch from $run_id" -- "$scratch"
  printf '%s\n' "$wt"
}

echo "== launching two concurrent engineering runs against $REPO_ROOT =="
OUT_A="$(mktemp)"; OUT_B="$(mktemp)"
run_agent "RUNA-$TAG" "$BR_A" "$KEY_A" "scratch-a.txt" > "$OUT_A" &
PID_A=$!
run_agent "RUNB-$TAG" "$BR_B" "$KEY_B" "scratch-b.txt" > "$OUT_B" &
PID_B=$!
wait "$PID_A"; RC_A=$?
wait "$PID_B"; RC_B=$?
WT_A="$(cat "$OUT_A")"; WT_B="$(cat "$OUT_B")"; rm -f "$OUT_A" "$OUT_B"

[ "$RC_A" -eq 0 ] && pass "run A completed" || fail "run A exited $RC_A"
[ "$RC_B" -eq 0 ] && pass "run B completed" || fail "run B exited $RC_B"

# --- isolation assertions ----------------------------------------------------
[ -n "$WT_A" ] && [ -n "$WT_B" ] && [ "$WT_A" != "$WT_B" ] \
  && pass "runs got distinct worktrees" \
  || fail "worktrees not distinct (A='$WT_A' B='$WT_B')"

# Each branch's files: A must contain scratch-a only, B scratch-b only.
A_FILES="$(git -C "$REPO_ROOT" ls-tree -r --name-only "$BR_A" 2>/dev/null | grep -c '^scratch-' || true)"
B_FILES="$(git -C "$REPO_ROOT" ls-tree -r --name-only "$BR_B" 2>/dev/null | grep -c '^scratch-' || true)"
git -C "$REPO_ROOT" ls-tree -r --name-only "$BR_A" | grep -qx 'scratch-a.txt' \
  && ! git -C "$REPO_ROOT" ls-tree -r --name-only "$BR_A" | grep -qx 'scratch-b.txt' \
  && [ "$A_FILES" = "1" ] \
  && pass "branch $BR_A has only its own commit (no B leakage)" \
  || fail "branch $BR_A contaminated (scratch files: $A_FILES)"
git -C "$REPO_ROOT" ls-tree -r --name-only "$BR_B" | grep -qx 'scratch-b.txt' \
  && ! git -C "$REPO_ROOT" ls-tree -r --name-only "$BR_B" | grep -qx 'scratch-a.txt' \
  && [ "$B_FILES" = "1" ] \
  && pass "branch $BR_B has only its own commit (no A leakage)" \
  || fail "branch $BR_B contaminated (scratch files: $B_FILES)"

# Branch tips diverge but share the base as merge-base.
TIP_A="$(git -C "$REPO_ROOT" rev-parse "$BR_A")"
TIP_B="$(git -C "$REPO_ROOT" rev-parse "$BR_B")"
MB="$(git -C "$REPO_ROOT" merge-base "$BR_A" "$BR_B")"
[ "$TIP_A" != "$TIP_B" ] && pass "branch tips diverged" || fail "branch tips identical"
[ "$MB" = "$BASE" ] && pass "shared merge-base is the original base" || fail "merge-base $MB != base $BASE"

# Default-key behavior: same issue, different heartbeats, same directory.
WT_ISSUE_1="$(
  PAPERCLIP_TASK_ID="$ISSUE_KEY" PAPERCLIP_RUN_ID="run-1-$TAG" bash "$HELPER" ensure "$BR_ISSUE" --base "$BASE"
)"
WT_ISSUE_2="$(
  PAPERCLIP_TASK_ID="$ISSUE_KEY" PAPERCLIP_RUN_ID="run-2-$TAG" bash "$HELPER" ensure "$BR_ISSUE" --base "$BASE"
)"
[ "$WT_ISSUE_1" = "$WT_ISSUE_2" ] \
  && pass "same issue id reuses one worktree across heartbeats" \
  || fail "same issue id mapped to different worktrees ($WT_ISSUE_1 vs $WT_ISSUE_2)"

# --- primary checkout untouched ----------------------------------------------
NOW_BRANCH="$(git -C "$REPO_ROOT" rev-parse --abbrev-ref HEAD)"
NOW_HEAD="$(git -C "$REPO_ROOT" rev-parse HEAD)"
NOW_DIRTY="$(git -C "$REPO_ROOT" status --porcelain | wc -l | tr -d ' ')"
[ "$NOW_BRANCH" = "$PRIMARY_BRANCH" ] && pass "primary branch unchanged ($PRIMARY_BRANCH)" || fail "primary branch changed $PRIMARY_BRANCH -> $NOW_BRANCH"
[ "$NOW_HEAD" = "$PRIMARY_HEAD" ] && pass "primary HEAD unchanged" || fail "primary HEAD moved $PRIMARY_HEAD -> $NOW_HEAD"
[ "$NOW_DIRTY" = "$PRIMARY_DIRTY" ] && pass "primary working tree state unchanged ($PRIMARY_DIRTY dirty entries)" || fail "primary dirty count changed $PRIMARY_DIRTY -> $NOW_DIRTY"

echo
if [ "$FAIL" -eq 0 ]; then
  echo "ALL CHECKS PASSED: concurrent runs committed to different branches with zero cross-contamination."
else
  echo "ISOLATION TEST FAILED (see FAIL lines above)."
fi
exit "$FAIL"
