import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

const NODE = process.execPath

describe('Karin plugin entry loading', () => {
  it('imports the real Karin app entry in tsx runtime', () => {
    const result = spawnSync(
      NODE,
      ['--import', 'tsx', '--input-type=module', '-e', "await import('./src/apps/ghost.ts'); process.exit(0)"],
      { cwd: process.cwd(), encoding: 'utf8', timeout: 15000 }
    )

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
  })
})
