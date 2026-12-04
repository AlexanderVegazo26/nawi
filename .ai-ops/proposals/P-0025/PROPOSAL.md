# Proposal P-0025: skill `how-test-vitest-tail`

Class J (judgment): the steps depend on content, so this is captured as guidance, not a script.

## Evidence

- Pattern: `P-0025` (sequence)
- Steps: `write:src/main/*.ts` → `bash:vitest run <PATH.ts> 2>&1 && tail <N>`
- Occurrences: 4 in 4 sessions; success rate 100%
- Class: **J**; risk: **low**; est. tokens saved/30d: 21236 (estimate; median 11798 tokens per occurrence)
- Sessions: `2d76219c`, `36c57333`, `5dd86ddb`, `c854e0bd`
- Varying slots: {"0.0": ["src/main/heal/apply.test.ts", "src/main/replay/visual-anchor.test.ts", "src/main/mobile/doctor.test.ts", "src/main/mcp/projection.read-error.test.ts"], "1.0": ["src/main/heal/apply.test.ts", "src/main/replay/visual-anchor.test.ts", "src/main/mobile/doctor.test.ts", "src/main/mcp/projection.read-error.test.ts"], "1.1": ["-40", "-60", "-15"]}

### Example trajectories (redacted)

Session `2d76219c`:
    write:src/main/heal/apply.test.ts
    source ~/Documents/repos/personal/.repo-loop/bin/common.sh >/dev/null 2>&1; cd ~/Documents/repos/personal/.repo-loop/wt/nawi && npx vitest run src/main/heal/apply.test.ts 2>&1 | tail -40

Session `36c57333`:
    write:src/main/replay/visual-anchor.test.ts
    source ~/Documents/repos/personal/.repo-loop/bin/common.sh >/dev/null 2>&1; cd ~/Documents/repos/personal/.repo-loop/wt/nawi && timeout 300 npx vitest run src/main/replay/visual-anchor.test.ts 2>&1 | tail -40

Session `5dd86ddb`:
    write:src/main/mobile/doctor.test.ts
    npx vitest run src/main/mobile/doctor.test.ts 2>&1 | tail -60

## On approval

- creates `.claude/skills/how-test-vitest-tail/SKILL.md`

