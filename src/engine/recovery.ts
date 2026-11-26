/** 复苏 · 死机 · 行动 · 寿命。 */

export interface RecoveryConfig {
  baseActions: number
  unlimitedActions: number
  unlimitedFromGhosts: number
  baseSkillCost: number
  pressurePerExtraGhost: number
  deadlockRelief: number
  dailyTickFromGhosts: number
  collapseThreshold: number
  criticalThreshold: number
  deadlockThreshold: number
  deadlockSanCost: number
  deadlockFailRecovery: number
  deadlockFailLoyalty: number
  deadlockMinConflict: number
  deadlockMinChance: number
  deadlockMaxChance: number
  lifespanOneGhost: number
  lifespanTwoGhostsMin: number
  lifespanTwoGhostsBonus: number
  lifespanGraceThreePlus: number
  lifespanPerDeadlockPair: number
  lifespanUnlimited: number
}

export const DEFAULT_CONFIG: RecoveryConfig = {
  baseActions: 6,
  unlimitedActions: 999,
  unlimitedFromGhosts: 6,
  baseSkillCost: 2,
  pressurePerExtraGhost: 0.35,
  deadlockRelief: 0.5,
  dailyTickFromGhosts: 3,
  collapseThreshold: 100,
  criticalThreshold: 80,
  deadlockThreshold: 70,
  deadlockSanCost: 20,
  deadlockFailRecovery: 15,
  deadlockFailLoyalty: 10,
  deadlockMinConflict: 0.5,
  deadlockMinChance: 0.05,
  deadlockMaxChance: 0.95,
  lifespanOneGhost: 90,
  lifespanTwoGhostsMin: 365,
  lifespanTwoGhostsBonus: 730,
  lifespanGraceThreePlus: 90,
  lifespanPerDeadlockPair: 365,
  lifespanUnlimited: 9999
}

export const ESSENCE: Record<string, string> = {
  door_knocker: 'door',
  door_opener: 'door',
  ghost_official: 'seal',
  ghost_coffin: 'seal',
  post_office: 'door',
  ghost_lake: 'water',
  ghost_rain: 'water',
  ghost_fire: 'fire',
  ghost_baby: 'dark',
  headless_shadow: 'shadow',
  ghost_shadow_full: 'shadow',
  ghost_shadow_head: 'shadow',
  ghost_painting: 'image',
  ghost_camera: 'image',
  room_301: 'time',
  pendulum_clock: 'time',
  meng_clone: 'time',
  nightmare: 'dream',
  ghost_phase: 'memory',
  ghost_newspaper: 'memory',
  ghost_liar: 'memory',
  puppet_master: 'copy',
  ghost_makeup: 'copy',
  grave_field: 'bury',
  hungry_ghost: 'grow',
  ghost_child: 'grow',
  spirit_child: 'foresee',
  substitute_ghost: 'replace',
  sick_ghost: 'plague',
  ghost_blood: 'suppress',
  ghost_shroud: 'isolate',
  gold_box: 'isolate'
}

const BEHAVIOR_ESSENCE: Record<string, string> = {
  knock_counter: 'door',
  dark_stalker: 'dark',
  infection_hunter: 'plague',
  brute: 'force'
}

export const OPPOSITES: Record<string, number> = {
  'door|seal': 0.85,
  'bury|grow': 0.9,
  'copy|unique': 0.8,
  'time|now': 0.85,
  'memory|blank': 0.9,
  'plague|heal': 0.7,
  'force|evade': 0.6,
  'space|anchor': 0.7,
  'fire|water': 0.75,
  'shadow|light': 0.85,
  'mirror|unique': 0.75,
  'image|blank': 0.8,
  'light|dark': 0.9
}

export function essenceOf(ghostId: string, behaviorKind = 'brute'): string {
  return ESSENCE[ghostId] ?? BEHAVIOR_ESSENCE[behaviorKind] ?? 'force'
}

export function conflictStrength(a: string, b: string): number {
  if (!a || !b || a === b) return 0
  return OPPOSITES[[a, b].sort().join('|')] ?? 0
}

export function actionCap(ghostCount: number, allDeadlocked = false, config = DEFAULT_CONFIG): number {
  if (allDeadlocked) return config.unlimitedActions
  if (ghostCount >= config.unlimitedFromGhosts) return config.unlimitedActions
  const n = Math.max(0, Math.trunc(ghostCount))
  return config.baseActions + n * (n + 1)
}

export function recoveryCost(base = 2, ghostCount = 1, deadlockedCount = 0, config = DEFAULT_CONFIG): number {
  const n = Math.max(1, Math.trunc(ghostCount))
  const locked = Math.max(0, Math.min(n, Math.trunc(deadlockedCount)))
  const pressure = 1 + config.pressurePerExtraGhost * (n - 1)
  const relief = 1 - config.deadlockRelief * (locked / n)
  return Math.max(1, Math.round(base * pressure * relief))
}

export function dailyRecovery(ghostCount: number, deadlockedCount: number, config = DEFAULT_CONFIG): number {
  const n = Math.max(0, Math.trunc(ghostCount))
  if (n < config.dailyTickFromGhosts) return 0
  return Math.max(0, n - Math.max(0, Math.trunc(deadlockedCount)))
}

export function deadlockChance(recovery: number, conflict: number, san: number, config = DEFAULT_CONFIG): number {
  let chance = 0.2 + 0.45 * (Math.max(0, Math.min(100, recovery)) / 100) + 0.3 * Math.max(0, Math.min(1, conflict))
  if (san < 30) chance -= 0.25
  return Math.max(config.deadlockMinChance, Math.min(config.deadlockMaxChance, chance))
}

export function deadlockBlockers(
  unit: Record<string, any> | undefined,
  partner: Record<string, any> | undefined,
  conflict: number,
  config = DEFAULT_CONFIG
): string {
  if (!unit) return '目标驭鬼不存在。'
  if (unit.deadlocked) return `${unit.name ?? '该鬼'} 已经死机，无法再次死机。`
  if (Number(unit.recovery ?? 0) >= config.collapseThreshold) return `${unit.name ?? '该鬼'} 已经彻底复苏，来不及死机了。`
  if (Number(unit.recovery ?? 0) < config.deadlockThreshold) {
    return `${unit.name ?? '该鬼'} 的复苏值只有 ${Number(unit.recovery ?? 0)}/${config.deadlockThreshold}，还没到能死机的程度。`
  }
  if (!partner) return '没有可用于制造冲突的另一只鬼。'
  if (conflict < config.deadlockMinConflict) return '两只鬼之间没有足够的规则冲突，无法形成死锁。'
  return ''
}

export function applyDeadlock(unit: Record<string, any>, recoveryTarget = 0): void {
  unit.deadlocked = true
  unit.recovery = recoveryTarget
  unit.recovery_frozen = true
  unit.loyalty = Math.max(Number(unit.loyalty ?? 60), 60)
  unit.rebelled = false
  unit.status = unit.status ?? {}
  unit.status.deadlock = 1
}

export function markDeadlockFailure(unit: Record<string, any>, config = DEFAULT_CONFIG): void {
  unit.recovery = Math.min(config.collapseThreshold, Number(unit.recovery ?? 0) + config.deadlockFailRecovery)
  unit.loyalty = Math.max(0, Number(unit.loyalty ?? 50) - config.deadlockFailLoyalty)
}

export function balanceScore(essences: string[]): number {
  if (essences.length < 2) return 1
  let conflict = 0
  for (let i = 0; i < essences.length; i += 1) {
    for (let j = i + 1; j < essences.length; j += 1) {
      conflict = Math.max(conflict, conflictStrength(essences[i]!, essences[j]!))
    }
  }
  return 1 - conflict
}

export function lifespanDays(
  ghostCount: number,
  balance = 1,
  deadlockedPairs = 0,
  allDeadlocked = false,
  config = DEFAULT_CONFIG
): number {
  if (allDeadlocked) return config.lifespanUnlimited
  const n = Math.max(1, Math.trunc(ghostCount))
  if (n === 1) return config.lifespanOneGhost
  if (n === 2) return Math.trunc(config.lifespanTwoGhostsMin + config.lifespanTwoGhostsBonus * Math.max(0, Math.min(1, balance)))
  return config.lifespanGraceThreePlus + config.lifespanPerDeadlockPair * Math.max(0, Math.trunc(deadlockedPairs))
}

export function lifespanLabel(days: number, config = DEFAULT_CONFIG): string {
  if (days >= config.lifespanUnlimited) return '无限制'
  if (days >= 365) return `约 ${(days / 365).toFixed(1)} 年`
  return `约 ${days} 天`
}
