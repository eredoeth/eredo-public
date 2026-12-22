#!/usr/bin/env bash
# Checks a slither-mutate log against a reviewed list of equivalent mutants.
#
#   bash test/mutation/survivors.sh <mutation.log> <reviewed-list> <Contract>...
#
# Every surviving mutant is printed as one normalized line:
#   <Contract> | [OPERATOR] Line <n>: '<original>' ==> '<mutant>'
# Fails when a survivor is missing from the reviewed list, when a named contract did not
# finish, or when a test run hit the timeout (slither-mutate counts a timeout as a kill).
# Entries carry line numbers, so any change to a contract needs a new review of its list.
set -euo pipefail

log=$1
reviewed=$2
shift 2

survivors() {
  awk '
    /INFO:Slither-Mutate:Mutating contract / { contract = $0; sub(/.*Mutating contract /, "", contract); next }
    /INFO:Slither-Mutate:\[/ { rec = $0; open = 1 }
    open && !/INFO:Slither-Mutate:\[/ { rec = rec " " $0 }
    open && /--> UNCAUGHT/ {
      sub(/.*INFO:Slither-Mutate:/, "", rec)
      sub(/ *--> UNCAUGHT.*/, "", rec)
      gsub(/[ \t]+/, " ", rec)
      print contract " | " rec
      open = 0
    }
  ' "$1"
}

status=0
for contract in "$@"; do
  if ! grep -q "Done mutating $contract\.$" "$log"; then
    echo "::error::slither-mutate did not finish $contract"
    status=1
  fi
done
if grep -q "Tests took too long" "$log"; then
  echo "::error::a test run timed out and was counted as a kill: raise --timeout"
  status=1
fi

found=$(survivors "$log")
expected=$({ grep -v '^#' "$reviewed" || true; } | sed '/^[[:space:]]*$/d')
unexpected=$(grep -vxF -f <(printf '%s\n' "$expected") <<<"$found" || true)
stale=$(grep -vxF -f <(printf '%s\n' "$found") <<<"$expected" || true)

echo "survivors: $(grep -c . <<<"$found" || true), reviewed as equivalent: $(grep -c . <<<"$expected" || true)"
if [ -n "$stale" ]; then
  echo "reviewed entries this run no longer produced (the list can shrink):"
  sed 's/^/  /' <<<"$stale"
fi
if [ -n "$unexpected" ]; then
  echo "::error::mutants survived that are not reviewed as equivalent"
  sed 's/^/  /' <<<"$unexpected"
  status=1
fi
exit $status
