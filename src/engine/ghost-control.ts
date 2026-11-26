/** 驭鬼、捕获与开局构建。 */

import type { ContentRegistry } from '../content/registry.ts'
import { newRngState, weightedChoice } from './randomness.ts'
import { missionKitForDifficulty } from './campaign.ts'

export const MAX_GHOST_SLOTS = 2
export const DEFAULT_PLAYER_HP = 100
export const DEFAULT_PLAYER_SAN = 100

export interface RunProfile {
  profile_id: string
  user_id: string
  pack_id: string
  pack_version: string
  payload: Record<string, any>
}

export function recruitOnce(payload: Record<string, any>, manifest: Record<string, any>): string | null {
  if (typeof payload.starter_ghost_id === 'string' && payload.starter_ghost_id) return payload.starter_ghost_id
  const owned: string[] = (payload.owned_ghost_ids ??= [])
  if (owned.length) {
    payload.starter_ghost_id = owned[0]
    payload.recruitment_status = 'recruited'
    return owned[0]!
  }
  const pool: any[] = Array.isArray(manifest.starter_ghost_pool) ? manifest.starter_ghost_pool : []
  const state = newRngState()
  const choice = weightedChoice(
    state,
    pool
      .filter(item => item && typeof item.ghost_ref === 'string' && Number(item.weight ?? 1) > 0)
      .map(item => [String(item.ghost_ref), Number(item.weight ?? 1)] as [string, number])
  )
  payload.starter_roll_seed = state.seed
  payload.starter_roll_counter = state.counter
  payload.starter_ghost_id = choice
  payload.owned_ghost_ids = [choice]
  payload.recruitment_status = 'recruited'
  return choice
}

export function captureProbability(
  ghost: Record<string, any>,
  currentHp: number,
  maxHp: number,
  itemBonus: number,
  controlledCount: number,
  maxSlots = MAX_GHOST_SLOTS
): number | null {
  if (maxHp <= 0 || currentHp <= 0 || currentHp > maxHp) return null
  if (controlledCount >= maxSlots) return null
  const ratio = currentHp / maxHp
  const threshold = Number(ghost.capture_threshold ?? 0)
  if (ratio > threshold) return null
  const difficulty = Number(ghost.capture_difficulty ?? 0.5)
  const chance = (1 - difficulty) * 0.5 + (threshold - ratio) * 0.5 + itemBonus
  return Math.max(0, Math.min(0.95, chance))
}

export function commandRefused(loyalty: number, roll: number, threshold = 30, chance = 0.3): boolean {
  return loyalty < threshold && roll < chance
}

export function buildUnit(ghostData: Record<string, any>, unitId: string, side: string, ownerProfileId: string | null): Record<string, any> {
  const stats = ghostData.stats ?? {}
  return {
    unit_id: unitId,
    ghost_id: String(ghostData.id),
    name: String(ghostData.name),
    side,
    owner_profile_id: ownerProfileId,
    hp: Number(stats.hp ?? stats.max_hp ?? 1),
    max_hp: Number(stats.hp ?? stats.max_hp ?? 1),
    attack: Number(stats.attack ?? 1),
    defense: Number(stats.defense ?? 0),
    speed: Number(stats.speed ?? 1),
    loyalty: side === 'friendly' ? Number(ghostData.base_loyalty ?? 50) : 0,
    cooldowns: {},
    counters: {},
    status: {},
    captured: false,
    rebelled: false,
    recovery: 0,
    deadlocked: false,
    recovery_frozen: false
  }
}

export function buildSoloRunState(
  profile: RunProfile,
  domain: Record<string, any>,
  registry: ContentRegistry,
  difficulty = 'normal'
): Record<string, any> {
  const profileId = String(profile.profile_id)
  const packId = String(profile.pack_id)
  const version = String(profile.pack_version)
  const payload = profile.payload ?? {}
  const owned: string[] = payload.owned_ghost_ids ?? []
  if (!owned.length) throw new Error('player has no permanently owned ghost; complete recruitment first')

  const ghostId = String(owned[0])
  const ghostEntry = registry.get('ghosts', ghostId, packId, version)
  if (!ghostEntry) throw new Error(`starter ghost ${ghostId} is missing from ${packId}@${version}`)
  const ghost = buildUnit(ghostEntry.data, `friendly:${profileId}:1`, 'friendly', profileId)

  const nodes: any[] = domain.nodes ?? []
  if (!nodes.length) throw new Error('domain requires at least one node')

  const inventory: Record<string, number> = {}
  for (const item of missionKitForDifficulty(domain, difficulty)) {
    const itemId = item.item_ref
    const quantity = Number(item.quantity ?? 1)
    if (typeof itemId === 'string' && Number.isInteger(quantity) && quantity > 0) {
      if (!registry.get('items', itemId, packId, version)) throw new Error(`mission item ${itemId} is missing from ${packId}@${version}`)
      inventory[itemId] = (inventory[itemId] ?? 0) + quantity
    }
  }

  return {
    schema_version: 2,
    max_ghost_slots: Number(payload.max_ghost_slots ?? MAX_GHOST_SLOTS),
    phase: 'explore',
    pack_id: packId,
    pack_version: version,
    domain_id: String(domain.id),
    difficulty,
    route: { node_ids: nodes.map(node => String(node.id)), node_index: 0 },
    rng: newRngState(),
    players: {
      [profileId]: {
        user_id: String(profile.user_id),
        hp: DEFAULT_PLAYER_HP,
        max_hp: DEFAULT_PLAYER_HP,
        san: DEFAULT_PLAYER_SAN,
        max_san: DEFAULT_PLAYER_SAN,
        alive: true,
        recovery: 0,
        recovery_threshold: 100,
        inventory,
        ghost_unit_ids: [ghost.unit_id],
        discovered_rules: [...(payload.discovered_rules ?? [])],
        actions_taken: 0,
        guard_multiplier: 1,
        status: {}
      }
    },
    ghost_units: [ghost],
    shared: {
      discovered_rules: [],
      rule_evidence: {},
      story_flags: { survivor_helped: false, survivor_warned: false },
      environment: { ...(nodes[0].environment ?? {}) }
    },
    battle: null,
    captured_ghost_ids: []
  }
}
