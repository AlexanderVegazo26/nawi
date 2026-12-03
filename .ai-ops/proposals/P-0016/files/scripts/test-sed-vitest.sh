#!/usr/bin/env bash
# test-sed-vitest: sed -i <STR> <PATH.ts> && vitest run <PATH.ts> 2>&1 && grep 
# generated-from: P-0016   last-verified: 2026-12-03   class: D2
# Exit codes: 0 ok | 1 check failed | 2 usage error | 3 precondition missing / draft not authored
set -euo pipefail

usage() { cat <<'USAGE'
Usage: test-sed-vitest [--dry-run] [--json] [--arg1 V] [--arg2 V] [--arg3 V]
Runs the recorded procedure P-0016 and prints a compact result.
  --dry-run   print the commands, run nothing
  --json      one-line JSON summary for agents
  --arg1 V      varying slot (seen: s/['apply', '--unidiff-zero', , s|'https://app.example/app.js?, s|3 more not kept (past the ru)
  --arg2 V      varying slot (seen: src/main/heal/diff.test.ts, src/main/replay/evidence.test., src/main/run-report.test.ts)
  --arg3 V      varying slot (seen: src/main/heal/diff.test.ts, src/main/replay/evidence.test., src/main/run-report.test.ts)
Exit codes: 0 ok, 1 check failed, 2 usage error, 3 precondition missing
USAGE
}

DRY=0; JSON=0
ARG1='s/['\''apply'\'', '\''--unidiff-zero'\'', '\''p.diff'\'']/['\''apply'\'', '\''p.diff'\'']/'
ARG2='src/main/heal/diff.test.ts'
ARG3='src/main/heal/diff.test.ts'
while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0;;
    --dry-run) DRY=1;;
    --json) JSON=1;;
    --arg1) shift; ARG1="${1:?--arg1 needs a value}";;
    --arg2) shift; ARG2="${1:?--arg2 needs a value}";;
    --arg3) shift; ARG3="${1:?--arg3 needs a value}";;
    *) echo "unknown argument: $1" >&2; usage >&2; exit 2;;
  esac; shift
done

cd "$(git rev-parse --show-toplevel)"
LOG_DIR=".ai-ops/data/logs"; mkdir -p "$LOG_DIR"; LOG="$LOG_DIR/test-sed-vitest-$(date +%Y%m%dT%H%M%S).log"


STEPS=(
  'sed -i "s/\['\''apply'\'', '\''--unidiff-zero'\'', '\''p.diff'\''\]/['\''apply'\'', '\''p.diff'\'']/" ${ARG2} && npx vitest run ${ARG2} 2>&1 | grep -E '\''Tests|FAIL|✗|×'\'''
)

if [ "$DRY" = 1 ]; then printf "%s\n" "${STEPS[@]}"; exit 0; fi
i=0; for s in "${STEPS[@]}"; do
  i=$((i+1))
  if ! bash -c "$s" >>"$LOG" 2>&1; then
    if [ "$JSON" = 1 ]; then printf '{"ok":false,"failed_step":%d,"log":"%s"}\n' "$i" "$LOG";
    else echo "FAILED step $i: $s"; tail -n 20 "$LOG"; echo "full log: $LOG"; fi
    exit 1
  fi
done
if [ "$JSON" = 1 ]; then printf '{"ok":true,"steps":%d,"log":"%s"}\n' "$i" "$LOG"; else echo "ok: $i steps (log: $LOG)"; fi
