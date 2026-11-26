/** 难度、补给、遭遇解析与结算。 */

import { applyCompletion } from './progression.ts'
import { lifespanDays } from './recovery.ts'

export function difficultyIsUnlocked(profilePayload: Record<string, any>, domain: Record<string, any>, difficulty: string): boolean {
  const levels = domain.difficulty_levels ?? {}
  const level = levels[difficulty]
  if (!level || typeof level !== 'object') return difficulty === 'normal' && Object.keys(levels).length === 0
  if (level.unlocked_by_default) return true
  const unlocked = profilePayload.unlocked_difficulties?.[domain.id] ?? ['normal']
  return unlocked.includes(difficulty)
}

export function difficultyConfig(domain: Record<string, any>, difficulty: string): Record<string, any> {
  const config = domain.difficulty_variants?.[difficulty]
  return config && typeof config === 'object' ? config : {}
}

export function missionKitForDifficulty(domain: Record<string, any>, difficulty: string): any[] {
  const variant = difficultyConfig(domain, difficulty)
  const removed = new Set(variant.mission_kit_remove ?? [])
  const kit = (domain.mission_kit ?? []).filter((item: any) => !removed.has(item.item_ref)).map((item: any) => ({ ...item }))
  for (const item of variant.mission_kit_add ?? []) kit.push({ ...item })
  return kit
}

export function encounterRefsForDifficulty(
  domain: Record<string, any>,
  encounter: Record<string, any>,
  difficulty: string,
  mode: string
): any[] {
  const variant = difficultyConfig(domain, difficulty)
  const override = variant.encounters?.[encounter.id] ?? {}
  const modeVariant = override.mode_variants?.[mode] ?? encounter.mode_variants?.[mode] ?? {}
  const refs: any[] = modeVariant.enemy_refs ?? override.enemy_refs ?? encounter.enemy_refs ?? []
  const overrides = variant.enemy_behavior_overrides ?? {}
  return refs.map(ref => {
    const item = { ...ref }
    const behavior = { ...(item.behavior_overrides ?? {}), ...(overrides[item.ghost_ref] ?? {}) }
    if (Object.keys(behavior).length) item.behavior_overrides = behavior
    return item
  })
}

export function extraEncountersForDifficulty(domain: Record<string, any>, difficulty: string): any[] {
  return (difficultyConfig(domain, difficulty).extra_encounters ?? []).map((item: any) => ({ ...item }))
}

export interface Settlement {
  duplicate: boolean
  completed: boolean
  rewards: any[]
  captures: string[]
  unlockedDomains: string[]
  ending: any
}

export function settleProfile(
  profilePayload: Record<string, any>,
  state: Record<string, any>,
  profileId: string,
  domain: Record<string, any>,
  outcome: string,
  settlementId: string,
  eligible: boolean
): Settlement {
  const settled: string[] = (profilePayload.settled_runs ??= [])
  if (settled.includes(settlementId)) {
    return { duplicate: true, completed: outcome === 'completed', rewards: [], captures: [], unlockedDomains: [], ending: null }
  }

  const player = state.players?.[profileId] ?? {}
  const alive = Number(player.hp ?? 0) > 0 && player.alive !== false

  if (eligible) {
    const journal: string[] = (profilePayload.discovered_rules ??= [])
    for (const ruleId of player.discovered_rules ?? []) if (!journal.includes(ruleId)) journal.push(ruleId)
    for (const ruleId of state.shared?.discovered_rules ?? []) if (!journal.includes(ruleId)) journal.push(ruleId)
    const clues: string[] = (profilePayload.legacy_clues ??= [])
    for (const [flag, value] of Object.entries(state.shared?.story_flags ?? {})) {
      if (value && String(flag).startsWith('clue_') && !clues.includes(flag)) clues.push(String(flag))
    }
  }

  const newCaptures: string[] = []
  if (['completed', 'retreated'].includes(outcome) && alive) {
    newCaptures.push(...(state.captured_by_profile?.[profileId] ?? []))
    if (!newCaptures.length && !state.party) newCaptures.push(...(state.captured_ghost_ids ?? []))
    const owned: string[] = (profilePayload.owned_ghost_ids ??= [])
    for (const ghostId of newCaptures) if (!owned.includes(ghostId)) owned.push(ghostId)
  }

  const rewards: any[] = []
  const difficulty = String(state.difficulty ?? 'normal')
  const levels = domain.difficulty_levels ?? {}
  let level: Record<string, any> = levels[difficulty] ?? {}
  if (!Object.keys(levels).length && difficulty === 'normal') {
    level = { rewards: [{ type: 'resource_reward', resource: 'soul_shards', amount: 1 }], unlocks: ['hard'] }
  }
  if (outcome === 'completed' && eligible) {
    rewards.push(...(level.rewards ?? []), ...(state.shared?.pending_rewards ?? []))
    const resources = (profilePayload.campaign_resources ??= {})
    const unlocked = (profilePayload.unlocked_difficulties ??= {})[domain.id] ?? ['normal']
    profilePayload.unlocked_difficulties[domain.id] = unlocked
    for (const reward of rewards) {
      if (reward.type === 'resource_reward') {
        const key = String(reward.resource ?? 'soul_shards')
        resources[key] = Number(resources[key] ?? 0) + Number(reward.amount ?? 0)
      } else if (reward.type === 'unlock_difficulty') {
        const next = String(reward.difficulty ?? '')
        if (next && !unlocked.includes(next)) unlocked.push(next)
      }
    }
    for (const next of level.unlocks ?? []) if (!unlocked.includes(next)) unlocked.push(next)
  }

  for (const effect of state.shared?.pending_profile_effects ?? []) {
    if (outcome !== 'completed' || !eligible) continue
    if (effect.type === 'unlock_difficulty') {
      const unlocked = (profilePayload.unlocked_difficulties ??= {})[domain.id] ?? ['normal']
      profilePayload.unlocked_difficulties[domain.id] = unlocked
      const value = String(effect.difficulty ?? '')
      if (value && !unlocked.includes(value)) unlocked.push(value)
    } else if (effect.type === 'unlock_domain') {
      const values: string[] = (profilePayload.unlocked_domains ??= [])
      const value = String(effect.domain_ref ?? '')
      if (value && !values.includes(value)) values.push(value)
    } else if (effect.type === 'add_ghost_slot') {
      profilePayload.max_ghost_slots = Number(profilePayload.max_ghost_slots ?? 2) + Number(effect.amount ?? 1)
    } else if (effect.type === 'unlock_ability') {
      const values: string[] = (profilePayload.unlocked_abilities ??= [])
      const value = String(effect.ability_ref ?? '')
      if (value && !values.includes(value)) values.push(value)
    }
  }

  profilePayload.deadlock_pairs = Math.max(Number(profilePayload.deadlock_pairs ?? 0), Number(state.deadlock_pairs ?? 0))
  const owned: string[] = profilePayload.owned_ghost_ids ?? []
  if (owned.length) {
    profilePayload.lifespan_days = lifespanDays(owned.length, 0.5, Number(profilePayload.deadlock_pairs ?? 0))
  }

  settled.push(settlementId)
  const progress = applyCompletion(profilePayload, domain, outcome)
  profilePayload.last_run_result = {
    settlement_id: settlementId,
    outcome,
    difficulty,
    eligible,
    captured_ghost_ids: newCaptures,
    rewards: eligible && outcome === 'completed' ? [...rewards] : [],
    unlocked_domains: progress.unlockedDomains
  }
  return {
    duplicate: false,
    completed: outcome === 'completed',
    rewards,
    captures: newCaptures,
    unlockedDomains: progress.unlockedDomains,
    ending: progress.ending
  }
}
