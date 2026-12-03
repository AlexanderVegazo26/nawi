# Proposal P-0019: script `scripts/test-vitest-grep.sh`

Recommended action: **script**.

## Evidence

- Pattern: `P-0019` (hot)
- Steps: `bash:vitest run <PATH.ts> 2>&1 && grep -E <STR> && head <N>`
- Occurrences: 8 in 7 sessions; success rate 100%
- Class: **D1**; risk: **low**; est. tokens saved/30d: 8452 (estimate; median 2348 tokens per occurrence)
- Sessions: `4b67c11a`, `599f9f9f`, `7509d2b1`, `767c7248`, `af8c98ae`, `d4f79d49`, `f2d0b2b1`
- Varying slots: {"0.0": ["src/main/replay/trace.test.ts", "src/main/replay/dom-mutations.test.ts", "src/main/mobile/png.test.ts", "src/main/mobile/contrast.test.ts", "src/main/replay/evidence.integration.test.ts"], "0.1": ["✓|×|Tests|Error|expected", "✓|×|FAIL|Expected|Received|AssertionError|Tests|Error", "FAIL|×|Tests|Expected|Received|^\\s+[-+] |Error", "×|Tests |Error|expected", "^s+(+|-) |AssertionError|❯ sr

### Example trajectories (redacted)

Session `4b67c11a`:
    source ~/Documents/repos/personal/.repo-loop/bin/common.sh >/dev/null 2>&1; cd ~/Documents/repos/personal/.repo-loop/wt/nawi && npx vitest run src/main/replay/trace.test.ts 2>&1 | grep -E '✓|×|FAIL|Expected|Received|AssertionError|Tests|Err

Session `599f9f9f`:
    cd ~/Documents/repos/personal/.repo-loop/wt/nawi; npx vitest run src/main/replay/dom-mutations.test.ts 2>&1 | grep -E 'FAIL|×|Tests|Expected|Received|^\s+[-+] |Error' | head -30

Session `7509d2b1`:
    npx vitest run src/main/mobile/png.test.ts 2>&1 | grep -E '✓|×|Tests|Error|expected' | head -40

## On approval (`ai-ops promote P-0019`)

- creates `.ai-ops/tests/scripts/test_test_vitest_grep.sh`
- creates `scripts/test-vitest-grep.sh`
- registers it in `.ai-ops/registry/scripts.json`, rebuilds `index.json`, regenerates the CLAUDE.md block

