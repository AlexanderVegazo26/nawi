# Proposal P-0016: script `scripts/test-sed-vitest.sh`

Recommended action: **script**.

## Evidence

- Pattern: `P-0016` (hot)
- Steps: `bash:sed -i <STR> <PATH.ts> && vitest run <PATH.ts> 2>&1 && grep -E <STR>`
- Occurrences: 7 in 6 sessions; success rate 100%
- Class: **D2**; risk: **low**; est. tokens saved/30d: 9843 (estimate; median 3125 tokens per occurrence)
- Sessions: `086dbfd6`, `58d2ef78`, `599f9f9f`, `7509d2b1`, `af8c98ae`, `f69346bf`
- Varying slots: {"0.0": ["s/['apply', '--unidiff-zero', 'p.diff']/['apply', 'p.diff']/", "s|'https://app.example/app.js?v=%5Bsecret%5D:10:3'|'https://app.example/app.js?v=[secret]:10:3'|", "s|3 more not kept (past the run&#39;s console cap)|3 more not kept (past the run's console cap)|", "s/    bad\\[40\\] ^= 0xff/    bad[45] ^= 0xff \\/\\/ inside the IDAT data (33..36 length, 37..40 type)/"], "0.1": ["src/main/h

### Example trajectories (redacted)

Session `086dbfd6`:
    sed -i "s/\['apply', '--unidiff-zero', 'p.diff'\]/['apply', 'p.diff']/" src/main/heal/diff.test.ts && npx vitest run src/main/heal/diff.test.ts 2>&1 | grep -E 'Tests|FAIL|✗|×'

Session `599f9f9f`:
    cd ~/Documents/repos/personal/.repo-loop/wt/nawi; sed -i "s|'https://app.example/app.js?v=%5Bsecret%5D:10:3'|'https://app.example/app.js?v=[secret]:10:3'|" src/main/replay/evidence.test.ts && npx vitest run src/main/replay/evidence.test.ts 

Session `599f9f9f`:
    cd ~/Documents/repos/personal/.repo-loop/wt/nawi; sed -i "s|3 more not kept (past the run&#39;s console cap)|3 more not kept (past the run's console cap)|" src/main/run-report.test.ts; npx vitest run src/main/run-report.test.ts 2>&1 | grep 

## On approval (`ai-ops promote P-0016`)

- creates `.ai-ops/tests/scripts/test_test_sed_vitest.sh`
- creates `scripts/test-sed-vitest.sh`
- registers it in `.ai-ops/registry/scripts.json`, rebuilds `index.json`, regenerates the CLAUDE.md block

