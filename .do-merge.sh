#!/usr/bin/env bash
# Apply the union resolver to a conflicted merge, then report what still needs
# hand attention. Run AFTER `git merge --no-edit <ref>` reports conflicts.
set -uo pipefail
cd /home/thor/repos/cobrain-os/.worktrees/integration

GEN_RE='generated/api-(client|types)|openapi/openapi.json'

mapfile -t CONFLICTS < <(git diff --name-only --diff-filter=U)
if [ "${#CONFLICTS[@]}" -eq 0 ]; then
  echo "NO CONFLICTS"; exit 0
fi

for f in "${CONFLICTS[@]}"; do
  if [[ "$f" =~ $GEN_RE ]]; then
    git checkout --ours -- "$f"   # generated artifact: keep ours, regen later
    continue
  fi
  python3 .merge-resolve.py "$f"
done

echo "=== files still containing markers (HAND-RESOLVE) ==="
HAND=0
for f in "${CONFLICTS[@]}"; do
  [[ "$f" =~ $GEN_RE ]] && continue
  m=$(grep -c '^<<<<<<<\|^=======\|^>>>>>>>' "$f" 2>/dev/null || echo 0)
  if [ "$m" != "0" ]; then echo "  $f ($((m/3)) conflict-ish blocks)"; HAND=1; fi
done
[ "$HAND" = "0" ] && echo "  (none)"
