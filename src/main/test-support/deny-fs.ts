import { promises as fs } from 'node:fs'
import { vi } from 'vitest'

/**
 * Test-only: makes `fs.promises.<op>` fail with EACCES for exactly these paths, the way the OS answers a normal user
 * for a file it may not read or write. chmod can't stand in for it: root ignores permission bits, and the local CI
 * gate (act) runs the suite as root. Every other path goes to the real call. Returns the restore function.
 */
export function denyAccess(op: 'access' | 'open', paths: string[]): () => void {
  const real = fs[op] as (...args: unknown[]) => Promise<unknown>
  const spy = vi.spyOn(fs, op).mockImplementation((async (path: unknown, ...rest: unknown[]) => {
    if (typeof path === 'string' && paths.includes(path)) {
      throw Object.assign(new Error(`EACCES: permission denied, ${op} '${path}'`), { code: 'EACCES', errno: -13, syscall: op, path })
    }
    return real.call(fs, path, ...rest)
  }) as never)
  return () => spy.mockRestore()
}
