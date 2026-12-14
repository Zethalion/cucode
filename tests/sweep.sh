#!/bin/bash
# Full smoke sweep: runs every smoke sequentially and reports only problems.
# Exit-code note: many older smokes are print-only (always exit 0), so a
# missing/failed ": true" check shows up via the ": false" grep instead.
cd "$(dirname "$0")/.." || exit 1
bad=0
for f in tests/*smoke*.ts; do
  out=$(timeout "${SMOKE_TIMEOUT:-90}" bun "$f" 2>&1)
  code=$?
  fl=$(printf '%s' "$out" | grep ": false")
  if [ -n "$fl" ] || [ "$code" -ne 0 ]; then
    echo "PROBLEM $(basename "$f") exit=$code"
    [ -n "$fl" ] && printf '%s\n' "$fl"
    bad=1
  fi
done
[ "$bad" -eq 0 ] && echo "ALL SMOKES GREEN" || echo "SWEEP HAS FAILURES"
exit $bad
