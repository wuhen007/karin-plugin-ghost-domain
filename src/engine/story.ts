/** 条件、效果、对话与地点事件。 */

import type { ContentRegistry } from '../content/registry.ts'

const DIFFICULTY_ORDER: Record<string, number> = { normal: 0, hard: 1, nightmare: 2 }

export function currentLocationId(state: Record<string, any>): string {
  const route = state.route ?? {}
  const nodes: string[] = route.node_ids ?? []
  const index = Number(route.node_index ?? -1)
  return index >= 0 && index < nodes.length ? String(nodes[index]) : ''
}

export function conditionsMet(
  conditions: any[],
  state: Record<string, any>,
  profileId: string,
  locationId = ''
): boolean {
  const player = state.players?.[profileId] ?? {}
  const shared = state.shared ?? {}
  const location = locationId || currentLocationId(state)
  for (const condition of conditions ?? []) {
    switch (condition.type) {
      case 'owns_item':
        if (Number(player.inventory?.[condition.item_ref] ?? 0) < Number(condition.quantity ?? 1)) return false
        break
      case 'hp_below': {
        const ratio = Number(player.hp ?? 0) / Math.max(1, Number(player.max_hp ?? 1))
        if (ratio >= Number(condition.ratio ?? 0.5)) return false
        break
      }
      case 'rule_discovered':
        if (!(player.discovered_rules ?? []).includes(condition.rule_ref) && !(shared.discovered_rules ?? []).includes(condition.rule_ref)) return false
        break
      case 'rule_countered':
        if (!shared.rule_counteractions?.[condition.rule_ref]) return false
        break
      case 'story_flag_matches':
        if (shared.story_flags?.[condition.flag] !== condition.value) return false
        break
      case 'difficulty_at_least':
        if ((DIFFICULTY_ORDER[String(state.difficulty ?? 'normal')] ?? -1) < (DIFFICULTY_ORDER[String(condition.difficulty ?? 'normal')] ?? 0)) return false
        break
      case 'counter_at_least':
        if (Number(shared.counters?.[condition.counter] ?? 0) < Number(condition.value ?? 1)) return false
        break
      case 'location_is':
        if ((location || currentLocationId(state)) !== condition.location_ref) return false
        break
      default:
        return false
    }
  }
  return true
}

export function applyRunEffects(effects: any[], state: Record<string, any>, profileId: string): void {
  const player = (state.players ??= {})[profileId] ??= {}
  const shared = (state.shared ??= {})
  const flags = (shared.story_flags ??= {})
  const inventory = (player.inventory ??= {})
  for (const effect of effects ?? []) {
    const amount = Number(effect.amount ?? 0)
    switch (effect.type) {
      case 'set_story_flag':
        flags[String(effect.flag)] = effect.value ?? true
        break
      case 'reveal_rule': {
        const ruleId = String(effect.rule_ref)
        const sharedRules: string[] = (shared.discovered_rules ??= [])
        const personal: string[] = (player.discovered_rules ??= [])
        if (!sharedRules.includes(ruleId) && !personal.includes(ruleId)) {
          player.san = Math.max(0, Number(player.san ?? 0) - Number(effect.san_cost ?? 5))
        }
        if (!sharedRules.includes(ruleId)) sharedRules.push(ruleId)
        if (!personal.includes(ruleId)) personal.push(ruleId)
        break
      }
      case 'item_add': {
        const itemId = String(effect.item_ref)
        inventory[itemId] = Number(inventory[itemId] ?? 0) + Number(effect.quantity ?? 1)
        break
      }
      case 'item_remove': {
        const itemId = String(effect.item_ref)
        const quantity = Number(effect.quantity ?? 1)
        if (Number(inventory[itemId] ?? 0) < quantity) throw new Error(`not enough ${itemId}`)
        inventory[itemId] -= quantity
        break
      }
      case 'resource_reward':
        (shared.pending_rewards ??= []).push({ resource: String(effect.resource), amount })
        break
      case 'unlock_domain':
      case 'unlock_difficulty':
      case 'add_ghost_slot':
      case 'unlock_ability':
        (shared.pending_profile_effects ??= []).push({ ...effect })
        break
      case 'heal':
        player.hp = Math.min(Number(player.max_hp ?? 0), Number(player.hp ?? 0) + amount)
        break
      case 'san_change':
        player.san = Math.max(0, Math.min(Number(player.max_san ?? 100), Number(player.san ?? 0) + amount))
        break
      case 'damage':
        player.hp = Math.max(0, Number(player.hp ?? 0) - amount)
        if (player.hp <= 0) player.alive = false
        break
      case 'increment_counter': {
        const counters = (shared.counters ??= {})
        counters[String(effect.counter)] = Number(counters[String(effect.counter)] ?? 0) + Number(effect.amount ?? 1)
        break
      }
      case 'move_location': {
        const nodeId = String(effect.location_ref)
        const nodes: string[] = state.route?.node_ids ?? []
        if (!nodes.includes(nodeId)) throw new Error(`location ${nodeId} is not in the pinned route`)
        state.route.node_index = nodes.indexOf(nodeId)
        break
      }
      case 'loyalty_change': {
        const ghostIds: string[] = player.ghost_unit_ids ?? []
        const target = (state.ghost_units ?? []).find((unit: any) => ghostIds.includes(unit.unit_id) && unit.owner_profile_id === profileId)
        if (target) target.loyalty = Math.max(0, Math.min(100, Number(target.loyalty ?? 0) + amount))
        break
      }
      case 'start_battle':
      case 'capture_bonus':
        throw new Error(`effect ${effect.type} is not valid for a dialogue/location event`)
      default:
        throw new Error(`unsupported story effect ${effect.type}`)
    }
  }
}

export function dialogueView(
  character: Record<string, any>,
  state: Record<string, any>,
  profileId: string,
  locationId: string
): [string, any[]] {
  if (character.location_ref !== locationId) return ['这个人物当前不在此地点。', []]
  const chosen = state.shared?.dialogue_choices ?? {}
  for (const node of character.dialogue_nodes ?? []) {
    if (!conditionsMet(node.conditions ?? [], state, profileId, locationId)) continue
    const key = `${character.id}:${node.id}`
    if (key in chosen) return [String(node.followup ?? '你们已经谈过这件事。'), []]
    const choices = (node.choices ?? []).filter((choice: any) => conditionsMet(choice.conditions ?? [], state, profileId, locationId))
    return [String(node.text ?? ''), choices]
  }
  return ['目前没有可继续的对话。', []]
}

export function applyDialogueChoice(
  character: Record<string, any>,
  state: Record<string, any>,
  profileId: string,
  choiceId: string
): [boolean, string] {
  const shared = (state.shared ??= {})
  const chosen = (shared.dialogue_choices ??= {})
  for (const node of character.dialogue_nodes ?? []) {
    const key = `${character.id}:${node.id}`
    if (key in chosen) continue
    if (!conditionsMet(node.conditions ?? [], state, profileId)) continue
    for (const choice of node.choices ?? []) {
      if (choice.id !== choiceId) continue
      if (!conditionsMet(choice.conditions ?? [], state, profileId)) return [false, '当前条件不满足，无法选择该对话选项。']
      applyRunEffects(choice.effects ?? [], state, profileId)
      chosen[key] = choiceId
      return [true, String(choice.text ?? choice.label ?? '对话已记录。')]
    }
  }
  return [false, '对话选项不存在、条件不满足或已经选择过。']
}

export function triggerLocationEvents(
  stories: any[],
  state: Record<string, any>,
  profileId: string,
  locationId: string
): string[] {
  const shared = (state.shared ??= {})
  const triggered: string[] = (shared.triggered_events ??= [])
  const messages: string[] = []
  for (const story of stories) {
    if (!conditionsMet(story.trigger?.conditions ?? [], state, profileId, locationId)) continue
    for (const node of story.nodes ?? []) {
      const key = `${story.id}:${node.id}`
      if (triggered.includes(key)) continue
      if (node.location_ref && node.location_ref !== locationId) continue
      const conditions = [...(story.trigger?.conditions ?? []), ...(node.conditions ?? [])]
      if (!conditionsMet(conditions, state, profileId, locationId)) continue
      applyRunEffects(node.effects ?? [], state, profileId)
      if (node.once ?? true) triggered.push(key)
      messages.push(String(node.text ?? ''))
    }
  }
  return messages
}

export function missingObjectives(domain: Record<string, any>, state: Record<string, any>, profileId: string): string[] {
  const current = currentLocationId(state)
  return (domain.goals ?? [])
    .filter((goal: any) => goal.required !== false && !conditionsMet(goal.conditions ?? [], state, profileId, current))
    .map((goal: any) => String(goal.id ?? 'unknown'))
}
