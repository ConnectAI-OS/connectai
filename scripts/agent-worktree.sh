#!/usr/bin/env bash
#
# agent-worktree.sh: issue-scoped isolated git worktrees for concurrent engineering agents.
#
# Why this exists (CON-23): two engineering runs used to share the single
# ~/repos/connectai checkout. When both ran concurrently they raced on HEAD, and
# one agent's commit briefly landed on another agent's branch (CON-10). A shared
# working directory keeps racing whenever two engineering agents run at once: a
# silent wrong-branch-commit / data-loss risk.
#
# The fix is git-native isolation. Each run gets its own worktree under
# .worktrees/<key> (already the blessed, gitignored location for the epic-branch
# workflow). A worktree has its own HEAD, index, and working tree but shares the
# repo's object store, so it is cheap (no re-clone, no re-fetch) and two runs can
# never share HEAD. The isolation key defaults to the Paperclip issue/task id, so
# every heartbeat for the same issue reuses the same mutable checkout while sibling
# issues still land in different directories.
#
# Usage:
#   scripts/agent-worktree.sh ensure <branch> [--base <ref>] [--key <key>]
#       Create-or-reuse this run's isolated worktree and check out <branch> in it.
#       Prints the absolute worktree path as the only stdout line, so callers do:
#           cd "$(scripts/agent-worktree.sh ensure my-feature-branch)"
#       --base defaults to origin/main (then main, then current HEAD).
#
#   scripts/agent-worktree.sh path   [--key <key>]      Print the path for the key (no creation).
#   scripts/agent-worktree.sh remove [<branch>|--key <key>] [--keep-branch]
#                                                        Remove this run's worktree and prune.
#   scripts/agent-worktree.sh list                       List managed worktrees + branches.
#   scripts/agent-worktree.sh current                    Print this run's worktree path if it exists.
#
# Environment:
#   PAPERCLIP_TASK_ID / PAPERCLIP_RUN_ID  Default isolation key source (issue-scoped).
#   CONNECTAI_WORKTREE_ROOT               Override the worktree root (default: <repo>/.worktrees).
#
# Portability: bash + git only. No flock (macOS has none); the rare same-key
# critical section uses a portable mkdir mutex. Works on macOS and Linux.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
WORKTREE_ROOT="${CONNECTAI_WORKTREE_ROOT:-$REPO_ROOT/.worktrees}"

log() { printf '%s\n' "[agent-worktree] $*" >&2; }
die() { printf '%s\n' "[agent-worktree] ERROR: $*" >&2; exit 1; }

# Reduce an arbitrary string to a filesystem- and git-safe slug.
slugify() {
  printf '%s' "$1" \
    | tr '[:upper:]' '[:lower:]' \
    | sed -e 's#[^a-z0-9._-]#-#g' -e 's#^[-.]*##' -e 's#[-.]*$##' \
    | cut -c1-100
}

# Resolve the isolation key: explicit --key wins, else the issue/task id, else the
# run id, else the branch name, else a pid-scoped fallback so manual invocations
# stay unique.
resolve_key() {
  local explicit_key="$1" branch="${2:-}"
  if [ -n "$explicit_key" ]; then printf '%s' "$(slugify "$explicit_key")"; return; fi
  if [ -n "${PAPERCLIP_TASK_ID:-}" ]; then printf 'task-%s' "$(slugify "$PAPERCLIP_TASK_ID")"; return; fi
  if [ -n "${PAPERCLIP_RUN_ID:-}" ]; then printf 'run-%s' "$(slugify "$PAPERCLIP_RUN_ID")"; return; fi
  if [ -n "$branch" ]; then printf 'branch-%s' "$(slugify "$branch")"; return; fi
  printf 'manual-%s' "$$"
}

default_base() {
  if git -C "$REPO_ROOT" rev-parse --verify --quiet origin/main >/dev/null; then echo "origin/main"; return; fi
  if git -C "$REPO_ROOT" rev-parse --verify --quiet main >/dev/null; then echo "main"; return; fi
  echo "HEAD"
}

# Portable mutex (mkdir is atomic on POSIX). Scoped per key so different keys
# never contend; same-key concurrent callers serialize the check-then-create.
acquire_lock() {
  local lock="$1" waited=0
  mkdir -p "$WORKTREE_ROOT"
  while ! mkdir "$lock" 2>/dev/null; do
    waited=$((waited + 1))
    [ "$waited" -gt 300 ] && die "timed out acquiring lock $lock (held > 30s)"
    sleep 0.1
  done
  # shellcheck disable=SC2064
  trap "rmdir '$lock' 2>/dev/null || true" EXIT
}
release_lock() { local lock="$1"; rmdir "$lock" 2>/dev/null || true; trap - EXIT; }

cmd_ensure() {
  local branch="" base="" key=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --base) base="${2:-}"; shift 2;;
      --key)  key="${2:-}"; shift 2;;
      --*)    die "unknown flag: $1";;
      *)      [ -z "$branch" ] && branch="$1" || die "unexpected argument: $1"; shift;;
    esac
  done
  [ -n "$branch" ] || die "ensure requires a <branch> argument"
  [ -n "$base" ] || base="$(default_base)"
  git -C "$REPO_ROOT" rev-parse --verify --quiet "$base^{commit}" >/dev/null \
    || die "base ref '$base' does not resolve to a commit"

  local resolved_key dir lock
  resolved_key="$(resolve_key "$key" "$branch")"
  dir="$WORKTREE_ROOT/$resolved_key"
  lock="$WORKTREE_ROOT/.lock-$resolved_key"

  acquire_lock "$lock"

  # Reuse an existing worktree for this key (idempotent across heartbeats).
  if [ -d "$dir" ] && git -C "$dir" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    local cur; cur="$(git -C "$dir" rev-parse --abbrev-ref HEAD 2>/dev/null || echo '')"
    if [ "$cur" != "$branch" ]; then
      if git -C "$REPO_ROOT" show-ref --verify --quiet "refs/heads/$branch"; then
        git -C "$dir" checkout "$branch" >/dev/null 2>&1 \
          || die "worktree $dir exists but cannot switch to '$branch' (checked out elsewhere?)"
      else
        git -C "$dir" checkout -b "$branch" "$base" >/dev/null 2>&1 \
          || die "worktree $dir exists but cannot create '$branch'"
      fi
      log "reused worktree, switched to $branch: $dir"
    else
      log "reused worktree on $branch: $dir"
    fi
    release_lock "$lock"; printf '%s\n' "$dir"; return
  fi

  # Fresh worktree. git refuses to check a branch out in two worktrees at once,
  # which is exactly the cross-contamination guard we want.
  if git -C "$REPO_ROOT" show-ref --verify --quiet "refs/heads/$branch"; then
    git -C "$REPO_ROOT" worktree add "$dir" "$branch" >/dev/null \
      || die "could not add worktree for existing branch '$branch' (checked out in another worktree?)"
    log "created worktree on existing branch $branch: $dir"
  else
    git -C "$REPO_ROOT" worktree add -b "$branch" "$dir" "$base" >/dev/null \
      || die "could not add worktree with new branch '$branch' from $base"
    log "created worktree, new branch $branch from $base: $dir"
  fi

  release_lock "$lock"
  printf '%s\n' "$dir"
}

cmd_path() {
  local key=""
  while [ $# -gt 0 ]; do case "$1" in --key) key="${2:-}"; shift 2;; *) die "unexpected argument: $1";; esac; done
  printf '%s\n' "$WORKTREE_ROOT/$(resolve_key "$key" "")"
}

cmd_current() {
  local dir; dir="$WORKTREE_ROOT/$(resolve_key "" "")"
  if [ -d "$dir" ] && git -C "$dir" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    printf '%s\n' "$dir"
  else
    log "no worktree for this run (key: $(resolve_key "" ""))"; return 1
  fi
}

cmd_remove() {
  local branch="" key="" keep_branch=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --key) key="${2:-}"; shift 2;;
      --keep-branch) keep_branch=1; shift;;
      --*) die "unknown flag: $1";;
      *) [ -z "$branch" ] && branch="$1" || die "unexpected argument: $1"; shift;;
    esac
  done
  local resolved_key dir; resolved_key="$(resolve_key "$key" "$branch")"; dir="$WORKTREE_ROOT/$resolved_key"
  local wt_branch=""
  if [ -d "$dir" ] && git -C "$dir" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    wt_branch="$(git -C "$dir" rev-parse --abbrev-ref HEAD 2>/dev/null || echo '')"
  fi
  git -C "$REPO_ROOT" worktree remove --force "$dir" 2>/dev/null \
    && log "removed worktree: $dir" || log "no worktree to remove at $dir"
  git -C "$REPO_ROOT" worktree prune
  if [ "$keep_branch" -eq 0 ] && [ -n "${branch:-$wt_branch}" ]; then
    local b="${branch:-$wt_branch}"
    if git -C "$REPO_ROOT" show-ref --verify --quiet "refs/heads/$b"; then
      git -C "$REPO_ROOT" branch -D "$b" >/dev/null 2>&1 && log "deleted branch: $b" || true
    fi
  fi
}

cmd_list() {
  git -C "$REPO_ROOT" worktree list
}

main() {
  local cmd="${1:-}"; shift || true
  case "$cmd" in
    ensure)  cmd_ensure "$@";;
    path)    cmd_path "$@";;
    current) cmd_current "$@";;
    remove)  cmd_remove "$@";;
    list)    cmd_list "$@";;
    ""|-h|--help|help)
      sed -n '3,40p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//';;
    *) die "unknown command: $cmd (try: ensure, path, current, remove, list)";;
  esac
}

main "$@"
