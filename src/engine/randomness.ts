/** 确定性 RNG：sha256(seed:counter)。 */

import { createHash, randomBytes } from 'node:crypto'

export interface RngState {
  seed: string
  counter: number
}

export function newRngState(seed?: string): RngState {
  return { seed: seed ?? randomBytes(16).toString('hex'), counter: 0 }
}

export function drawFloat(state: RngState): number {
  if (!state.seed) throw new Error('RNG state requires a non-empty seed')
  if (!Number.isInteger(state.counter) || state.counter < 0) throw new Error('RNG counter must be a non-negative integer')
  const digest = createHash('sha256').update(`${state.seed}:${state.counter}`).digest()
  state.counter += 1
  return Number(digest.readBigUInt64BE(0)) / 2 ** 64
}

export function weightedChoice(state: RngState, choices: Array<[string, number]>): string {
  const weighted = choices.filter(([, weight]) => weight > 0)
  if (!weighted.length) throw new Error('weighted choice requires at least one positive weight')
  const total = weighted.reduce((sum, [, weight]) => sum + weight, 0)
  const threshold = drawFloat(state) * total
  let cumulative = 0
  for (const [key, weight] of weighted) {
    cumulative += weight
    if (threshold < cumulative) return key
  }
  return weighted[weighted.length - 1]![0]
}
