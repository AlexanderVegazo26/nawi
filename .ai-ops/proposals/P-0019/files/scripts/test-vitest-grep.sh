#!/usr/bin/env bash
# test-vitest-grep: vitest run <PATH.ts> 2>&1 && grep -E <STR> && head <N>
# generated-from: P-0019   last-verified: 2026-12-03   class: D1
# Exit codes: 0 ok | 1 check failed | 2 usage error | 3 precondition missing / draft not authored
set -euo pipefail

usage() { cat <<'USAGE'
Usage: test-vitest-grep [--dry-run] [--json] [--arg1 V] [--arg2 V] [--arg3 V]
Runs the recorded procedure P-0019 and prints a compact result.
  --dry-run   print the commands, run nothing
  --json      one-line JSON summary for agents
  --arg1 V      varying slot (seen: src/main/replay/trace.test.ts, src/main/replay/dom-mutations., src/main/mobile/png.test.ts)
  --arg2 V      varying slot (seen: ✓|×|Tests|Error|expected, ✓|×|FAIL|Expected|Received|Ass, FAIL|×|Tests|Expected|Received)
  --arg3 V      varying slot (seen: -30, -50, -40)
Exit codes: 0 ok, 1 check failed, 2 usage error, 3 precondition missing
USAGE
}

DRY=0; JSON=0
ARG1='src/main/replay/trace.test.ts'
ARG2='✓|×|Tests|Error|expected'
ARG3='-30'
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
LOG_DIR=".ai-ops/data/logs"; mkdir -p "$LOG_DIR"; LOG="$LOG_DIR/test-vitest-grep-$(date +%Y%m%dT%H%M%S).log"


STEPS=(
  'source ~/Documents/repos/personal/.repo-loop/bin/common.sh >/dev/null 2>&1; cd ~/Documents/repos/personal/.repo-loop/wt/nawi && npx vitest run ${ARG1} 2>&1 | grep -E '\''✓|×|FAIL|Expected|Received|AssertionError|Tests|Error'\'' | head -50'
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
