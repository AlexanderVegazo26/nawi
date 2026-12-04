# Proposal P-0001: script `scripts/repo-context.sh`

Recommended action: **script** (authored from the evidence; ready to promote).

Agents (mostly the repo-loop ticks) type a variant of the same read-only orientation one-liner at the
start of a task: `git status --short | head -N; git log --oneline -5; git rev-parse --abbrev-ref @{upstream}`.
41 runs across this pattern and the folded P-0008. In detached-HEAD worktrees `@{upstream}` fails
(`fatal: HEAD does not point to a branch`, KE-001), so the call exits 128 and the agent
re-reads an error. `repo-context.sh` prints the same facts in one call, says "detached" instead of failing,
and has `--json` for agents.

Root cause outside this repo: the loop's orientation instructions. Fixing them there (ladder step 1) removes
the failure for every repo; this script is step 2 (guard in a script).

## Evidence


- Pattern: `P-0001` (hot)
- Steps: `bash:git status --short && head <N> && git log --oneline <N> && git rev-parse --abbrev-ref @{upstrea`
- Occurrences: 37 in 37 sessions; success rate 54%
- Class: **D2**; risk: **low**; est. tokens saved/30d: 419097 (estimate; median 25171 tokens per occurrence)
- Sessions: `5dd86ddb`, `70baa819`, `7509d2b1`, `767c7248`, `7887e008`, `8184b819`, `846dfeb5`, `a61d0b36`, `af8c98ae`, `b058e9e3`
- Varying slots: {"0.0": ["-50", "-30"]}
- Repeated errors inside this procedure: 4d64839c19ba

### Example trajectories (redacted)

Session `086dbfd6`:
    git status --short | head -30; git log --oneline -5; git rev-parse --abbrev-ref @{upstream} 2>&1

Session `1a4d63d9`:
    git status --short | head -50; git log --oneline -5; git rev-parse --abbrev-ref @{upstream} 2>&1

Session `241c5219`:
    git status --short | head -50; git log --oneline -5; git rev-parse --abbrev-ref @{upstream} 2>&1


Folded into this proposal (same snippet, other variants): P-0008.

## On approval (`ai-ops promote P-0001`)

- creates `scripts/repo-context.sh` and `.ai-ops/tests/scripts/test_repo_context.sh` (runs first; promotion aborts if it fails)
- registers it in `.ai-ops/registry/scripts.json`; `pre_tool.py` then points agents at it when they start typing the one-liner
- regenerates the CLAUDE.md block with one pointer line
