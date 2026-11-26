/** 章节解锁、代号、结局。 */

export const RANKS: Array<[string, number]> = [
  ['S', 13],
  ['A', 9],
  ['B', 5],
  ['C', 0]
]

export const LEGACY_NAMES: Record<string, string> = {
  legacy_erase: '抹除（张洞）',
  legacy_gate: '关门（罗文松）',
  legacy_bury: '埋葬（罗千）',
  legacy_cut: '切割（李庆之）',
  legacy_replace: '替换（孟小董）',
  legacy_copy: '复制（张幼红）',
  legacy_suppress: '压制（张伯华）'
}

export function domainAvailable(payload: Record<string, any>, domain: Record<string, any>): boolean {
  const unlock = domain.unlock ?? {}
  const requiredClues = Number(unlock.requires_clues ?? 0)
  if (requiredClues && (payload.legacy_clues ?? []).length < requiredClues) return false
  if (unlock.optional) return true
  if (Number(domain.chapter ?? 1) <= 1) return true
  if ((payload.unlocked_domains ?? []).includes(domain.id)) return true
  const required: string[] = unlock.requires_completed ?? []
  const completed: string[] = payload.completed_domains ?? []
  return required.length > 0 && required.every(item => completed.includes(item))
}

export function unlockRequirements(domain: Record<string, any>): string[] {
  return [...(domain.unlock?.requires_completed ?? [])].map(String)
}

export function applyCompletion(
  payload: Record<string, any>,
  domain: Record<string, any>,
  outcome: string
): { unlockedDomains: string[]; ending: any } {
  const unlockedDomains: string[] = []
  if (outcome !== 'completed') return { unlockedDomains, ending: null }

  const domainId = String(domain.id ?? '')
  const completed: string[] = (payload.completed_domains ??= [])
  if (domainId && !completed.includes(domainId)) completed.push(domainId)

  const opened: string[] = (payload.unlocked_domains ??= [])
  for (const next of domain.unlock?.unlocks ?? []) {
    const value = String(next)
    if (value && !opened.includes(value)) {
      opened.push(value)
      unlockedDomains.push(value)
    }
  }

  let ending: any = null
  if (domain.ending) {
    ending = { title: String(domain.ending.title ?? '结局'), text: String(domain.ending.text ?? ''), domain_id: domainId }
    payload.ending = ending
    payload.ascended = true
  }
  payload.campaign_progress = { completed: completed.length, last_domain: domainId, rank: rankFor(payload) }
  return { unlockedDomains, ending }
}

export function rankFor(payload: Record<string, any>): string {
  const completed = (payload.completed_domains ?? []).length
  for (const [name, threshold] of RANKS) if (completed >= threshold) return name
  return 'C'
}

export function nextMainDomain(payload: Record<string, any>, domains: Record<string, any>[]): Record<string, any> | null {
  const sorted = [...domains].sort((a, b) => Number(a.chapter ?? 999) - Number(b.chapter ?? 999))
  for (const domain of sorted) {
    if (domain.unlock?.optional) continue
    if ((payload.completed_domains ?? []).includes(domain.id)) continue
    if (domainAvailable(payload, domain)) return domain
  }
  return null
}

/** 兼容旧接口：按玩家聚合的复苏（新规则以单只鬼为准）。 */
export function applyRecovery(state: Record<string, any>, profileId: string, amount: number, threshold = 100): [boolean, string] {
  const player = state.players?.[profileId]
  if (!player || !player.alive) return [false, '']
  const current = Number(player.recovery ?? 0) + Math.max(0, amount)
  player.recovery = Math.min(threshold, current)
  if (current < threshold) return [false, '']
  player.recovery = threshold
  player.recovery_collapsed = true
  player.hp = 0
  player.alive = false
  for (const unit of state.ghost_units ?? []) if (unit.owner_profile_id === profileId) unit.rebelled = true
  state.phase = 'dead'
  return [true, '你的复苏值到达上限——鬼接管了这具身体，本局结束。']
}

export function recoveryStage(value: number): string {
  if (value >= 100) return '失控'
  if (value >= 70) return '濒临复苏'
  if (value >= 40) return '明显复苏'
  if (value > 0) return '轻微复苏'
  return '稳定'
}
