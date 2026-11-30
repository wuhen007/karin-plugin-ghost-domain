/** 不可抵消的世界压力（鬼域侵蚀倒计时）：防止无限磨回合。 */

export const PRESSURE_CAP = 100
export const INITIAL_PRESSURE = 10

const PRESSURE_FLAVOR: Array<[number, string]> = [
  [90, '鬼域已经彻底闭合。它不急，它在等你把最后几步走完。'],
  [75, '你已经能听见很近的地方有东西在对齐你的影子。'],
  [55, '走廊的灯灭了两盏，没人来修。你走的那条路越来越暗。'],
  [35, '空气里的铁锈味比刚进来时浓了一倍，皮肤像贴着井里的冷石。'],
  [0, '四周的阴冷还在可控范围内，但时间并不站在活人这边。']
]

export function currentPressure(state: Record<string, any>): number {
  const counters = state.shared?.counters ?? {}
  if (typeof counters.pressure === 'number') return counters.pressure
  return INITIAL_PRESSURE
}

export function initPressure(state: Record<string, any>, initial = INITIAL_PRESSURE): void {
  const shared = (state.shared ??= {})
  const counters = (shared.counters ??= {})
  if (typeof counters.pressure !== 'number') {
    counters.pressure = Math.max(0, Math.min(PRESSURE_CAP, Math.round(initial)))
  }
}

export function tickPressure(state: Record<string, any>, amount: number, reason = ''): number {
  if (amount <= 0) return currentPressure(state)
  const shared = (state.shared ??= {})
  const counters = (shared.counters ??= {})
  const base = typeof counters.pressure === 'number' ? counters.pressure : INITIAL_PRESSURE
  const next = Math.min(PRESSURE_CAP, base + Math.round(amount))
  counters.pressure = next
  if (reason) {
    const history: Array<{ delta: number; reason: string }> = (shared.pressure_log ??= [])
    if (history.length < 64) history.push({ delta: Math.round(amount), reason })
  }
  return next
}

export function isPressureOver(state: Record<string, any>): boolean {
  return currentPressure(state) >= PRESSURE_CAP
}

export function pressureBar(state: Record<string, any>): string {
  const value = currentPressure(state)
  const stepsLeft = Math.max(0, Math.ceil((PRESSURE_CAP - value) / 6))
  return `鬼域侵蚀压力：${value}/${PRESSURE_CAP}${stepsLeft > 0 ? `（约剩 ${stepsLeft} 步窗口）` : '（已临界）'}`
}

export function pressureLine(state: Record<string, any>): string {
  const value = currentPressure(state)
  for (const [threshold, line] of PRESSURE_FLAVOR) {
    if (value >= threshold) return line
  }
  return ''
}

export function applyPressureCollapse(state: Record<string, any>): string {
  for (const player of Object.values(state.players ?? {}) as Record<string, any>[]) {
    player.hp = 0
    player.alive = false
  }
  state.phase = 'dead'
  return '【鬼域彻底失控】你在原地拖延得太久，封闭空间里的杀人规律已无差别覆盖全场，退路被彻底抹去。'
}
