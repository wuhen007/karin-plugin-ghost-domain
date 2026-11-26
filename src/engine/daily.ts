/** 每日行动预算。 */

import { actionCap, DEFAULT_CONFIG, type RecoveryConfig } from './recovery.ts'

export function today(): string {
  const now = new Date()
  const offset = now.getTimezoneOffset() * 60000
  return new Date(now.getTime() - offset).toISOString().slice(0, 10)
}

interface DailyState {
  date: string
  used: number
}

export function budget(payload: Record<string, any>): DailyState {
  const raw = payload.daily
  if (!raw || typeof raw !== 'object') return { date: today(), used: 0 }
  return { date: String(raw.date ?? ''), used: Number(raw.used ?? 0) || 0 }
}

export function usedToday(payload: Record<string, any>): number {
  const state = budget(payload)
  return state.date === today() ? state.used : 0
}

export function remaining(
  payload: Record<string, any>,
  ghostCount: number,
  allDeadlocked = false,
  config: RecoveryConfig = DEFAULT_CONFIG
): number {
  const state = budget(payload)
  const cap = actionCap(ghostCount, allDeadlocked, config)
  const used = state.date === today() ? state.used : 0
  return Math.max(0, cap - used)
}

export function consume(
  payload: Record<string, any>,
  ghostCount: number,
  allDeadlocked = false,
  amount = 1,
  config: RecoveryConfig = DEFAULT_CONFIG
): [boolean, string] {
  const state = budget(payload)
  const current = state.date === today() ? state : { date: today(), used: 0 }
  const cap = actionCap(ghostCount, allDeadlocked, config)
  const need = Math.max(1, Math.trunc(amount))
  if (current.used + need > cap) {
    const limit = cap >= config.unlimitedActions ? '无限制' : String(cap)
    return [false, `今日行动已用尽（${current.used}/${limit}，剩余 ${Math.max(0, cap - current.used)}）。等明天，或先完成一局副本结算。`]
  }
  current.used += need
  payload.daily = current
  return [true, '']
}

export function summary(payload: Record<string, any>, ghostCount: number, allDeadlocked = false): string {
  const cap = actionCap(ghostCount, allDeadlocked)
  const limit = cap >= DEFAULT_CONFIG.unlimitedActions ? '无限制' : String(cap)
  return `行动 ${usedToday(payload)}/${limit}`
}
