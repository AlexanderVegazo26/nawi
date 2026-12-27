import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

// Instrumented code runs several times slower: longer timeouts, and tests with a wall-clock budget read this.
const coverage = process.argv.includes('--coverage')

/**
 * Unit tests only — the Playwright E2E suite drives the packaged app and stays
 * where it is. Aliases mirror electron.vite.config.ts so a module under test
 * resolves `@shared`/`@` the same way it does in the real build.
 */
export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve(import.meta.dirname, 'src/shared'),
      '@': resolve(import.meta.dirname, 'src/renderer')
    }
  },
  test: {
    environment: 'node',
    testTimeout: coverage ? 60_000 : 5_000,
    env: coverage ? { NAWI_COVERAGE: '1' } : {},
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx,js}'],
      exclude: ['**/*.test.*', '**/__fixtures__/**', '**/fixtures/**', '**/test-support/**', '**/*.d.ts'],
      reporter: ['text-summary', 'text', 'json-summary'],
      reportsDirectory: '.test-report/coverage'
    },
    // `.tsx` too: some PRD-002 state requirements ("this surface renders a
    // skeleton, never a spinner") are claims about rendered output, and the
    // only honest way to check them without a browser is to render the
    // component. `react-dom/server` does that in a node environment with no new
    // dependency. Interaction tests (clicks, IPC replies, broadcasts) opt into a
    // DOM per file with `// @vitest-environment jsdom` + Testing Library, e.g.
    // src/renderer/components/agent-access-toggle.test.tsx.
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'scripts/**/*.test.ts'],
    // e2e/ is Playwright's; running it under Vitest would load a different runner's globals.
    exclude: ['e2e/**', 'node_modules/**', 'out/**', 'release/**']
  }
})
