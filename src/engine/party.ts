/** 团队：轮换、资格与开局构建。 */

import type { ContentRegistry } from '../content/registry.ts'
import { missionKitForDifficulty } from './campaign.ts'
import { buildUnit, DEFAULT_PLAYER_HP, DEFAULT_PLAYER_SAN, MAX_GHOST_SLOTS, type RunProfile } from './ghost-control.ts'
import { newRngState } from './randomness.ts'

export function livingProfileIds(state: Record<string, any>): string[] {
  return Object.entries(state.players ?? {})
    .filter(([, player]: [string, any]) => player.alive !== false && Number(player.hp ?? 0) > 0)
    .map(([profileId]) => profileId)
}

export function currentExplorer(state: Record<string, any>): string | null {
  const order: string[] = state.party?.exploration_order ?? []
  if (!order.length) return null
  const cursor = Number(state.party?.exploration_cursor ?? 0) % order.length
  for (let offset = 0; offset < order.length; offset += 1) {
    const profileId = order[(cursor + offset) % order.length]!
    const player = state.players?.[profileId] ?? {}
    if (player.alive !== false && Number(player.hp ?? 0) > 0) return profileId
  }
  return null
}

export function completeExplorationAction(state: Record<string, any>, profileId: string): boolean {
  if (currentExplorer(state) !== profileId) return false
  const order: string[] = state.party.exploration_order
  const player = state.players[profileId]
  player.actions_taken = Number(player.actions_taken ?? 0) + 1
  state.party.exploration_cursor = (Number(state.party.exploration_cursor ?? 0) + 1) % order.length
  return true
}

export function recordEffectiveAction(state: Record<string, any>, profileId: string): void {
  const player = state.players?.[profileId]
  if (player) player.actions_taken = Number(player.actions_taken ?? 0) + 1
}

export function partyDefeated(state: Record<string, any>): boolean {
  if (!livingProfileIds(state).length) return true
  if (!state.party) return false
  const aliveGhosts = (state.ghost_units ?? []).filter((unit: any) => {
    const owner = state.players?.[unit.owner_profile_id] ?? {}
    return unit.side === 'friendly' && Number(unit.hp ?? 0) > 0 && !unit.rebelled && Number(owner.hp ?? 0) > 0 && owner.alive !== false
  })
  return !aliveGhosts.length && Boolean(state.party.desperation_used)
}

export function eligibleSettlementProfiles(state: Record<string, any>, minimumActions = 2): string[] {
  return Object.entries(state.players ?? {})
    .filter(([, player]: [string, any]) => Number(player.actions_taken ?? 0) >= minimumActions)
    .map(([profileId]) => profileId)
}

export function persistableCaptures(state: Record<string, any>): Record<string, string[]> {
  const result: Record<string, string[]> = {}
  for (const [profileId, ghostIds] of Object.entries(state.captured_by_profile ?? {})) {
    const player = state.players?.[profileId] ?? {}
    if (player.alive !== false && Number(player.hp ?? 0) > 0) result[profileId] = [...new Set(ghostIds as string[])]
  }
  return result
}

export function buildPartyRunState(
  profiles: RunProfile[],
  domain: Record<string, any>,
  registry: ContentRegistry,
  leaderProfileId: string,
  selectedGhostIds: Record<string, string> = {},
  difficulty = 'normal'
): Record<string, any> {
  if (profiles.length < 2 || profiles.length > 4) throw new Error('party run requires 2 to 4 locked profiles')
  const ids = new Set(profiles.map(profile => String(profile.profile_id)))
  if (!ids.has(leaderProfileId)) throw new Error('party leader must be a locked member')

  const first = profiles[0]!
  const packId = String(first.pack_id)
  const version = String(first.pack_version)
  const domainEntry = registry.get('domains', String(domain.id), packId, version)
  if (!domainEntry) throw new Error('domain is not in the pinned party content version')
  const nodes: any[] = domainEntry.data.nodes ?? []
  if (!nodes.length) throw new Error('party domain needs at least one route node')

  const players: Record<string, any> = {}
  const ghostUnits: any[] = []
  const order: string[] = []

  for (const profile of profiles) {
    const profileId = String(profile.profile_id)
    if (String(profile.pack_id) !== packId || String(profile.pack_version) !== version) {
      throw new Error('all party members must use the same immutable content version')
    }
    const payload = profile.payload ?? {}
    const owned: string[] = payload.owned_ghost_ids ?? []
    if (!owned.length) throw new Error(`member ${profileId} has no recruited ghost`)
    const ghostId = String(selectedGhostIds[profileId] ?? owned[0])
    if (!owned.includes(ghostId)) throw new Error(`member ${profileId} does not own selected ghost ${ghostId}`)
    const ghostEntry = registry.get('ghosts', ghostId, packId, version)
    if (!ghostEntry) throw new Error(`member ghost ${ghostId} is missing`)
    const unitId = `friendly:${profileId}:1`
    ghostUnits.push(buildUnit(ghostEntry.data, unitId, 'friendly', profileId))

    const inventory: Record<string, number> = {}
    for (const item of missionKitForDifficulty(domainEntry.data, difficulty)) {
      const itemId = item.item_ref
      const quantity = Number(item.quantity ?? 1)
      if (typeof itemId !== 'string' || !Number.isInteger(quantity) || quantity <= 0) continue
      if (!registry.get('items', itemId, packId, version)) throw new Error(`mission item ${itemId} is missing`)
      inventory[itemId] = (inventory[itemId] ?? 0) + quantity
    }

    players[profileId] = {
      user_id: String(profile.user_id ?? profileId),
      hp: DEFAULT_PLAYER_HP,
      max_hp: DEFAULT_PLAYER_HP,
      san: DEFAULT_PLAYER_SAN,
      max_san: DEFAULT_PLAYER_SAN,
      alive: true,
      recovery: 0,
      recovery_threshold: 100,
      inventory,
      ghost_unit_ids: [unitId],
      discovered_rules: [...(payload.discovered_rules ?? [])],
      actions_taken: 0,
      guard_multiplier: 1,
      status: {}
    }
    order.push(profileId)
  }

  return {
    schema_version: 2,
    max_ghost_slots: Math.max(...profiles.map(profile => Number(profile.payload?.max_ghost_slots ?? MAX_GHOST_SLOTS))),
    mode: 'party',
    phase: 'explore',
    pack_id: packId,
    pack_version: version,
    domain_id: String(domainEntry.data.id),
    difficulty,
    route: { node_ids: nodes.map(node => String(node.id)), node_index: 0 },
    rng: newRngState(),
    players,
    ghost_units: ghostUnits,
    shared: {
      discovered_rules: [],
      rule_evidence: {},
      story_flags: { survivor_helped: false, survivor_warned: false },
      environment: { ...(nodes[0].environment ?? {}) }
    },
    party: { leader_profile_id: leaderProfileId, exploration_order: order, exploration_cursor: 0, desperation_used: false },
    battle: null,
    captured_ghost_ids: [],
    captured_by_profile: {},
    settlement_id: null
  }
}
