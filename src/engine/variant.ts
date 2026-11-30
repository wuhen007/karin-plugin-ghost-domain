/** 副本情境变体：开局抽取本局实况，并处理地点线索、异象卡与遭遇覆写。 */

import { weightedChoice, type RngState } from './randomness.ts'
import { tickPressure } from './pressure.ts'

export interface VariantClue {
  text: string
  ghost_ref?: string
  rule_ref?: string
}

export interface VariantOption {
  id: string
  label: string
  weight?: number
  briefing: string
  story_flags?: Record<string, any>
  environment_overrides?: Record<string, Record<string, any>>
  node_clues?: Record<string, Array<string | VariantClue>>
  encounter_overrides?: Record<string, Record<string, any>>
  puzzle_overrides?: Record<string, Record<string, any>>
  enemy_behavior_overrides?: Record<string, Record<string, any>>
  pressure_delta?: number
}

export interface VariantAxis {
  id: string
  name: string
  options: VariantOption[]
}

export interface VariantSelection {
  axis_id: string
  axis_name: string
  option_id: string
  label: string
  briefing: string
}

export interface RolledVariants {
  selections: VariantSelection[]
  story_flags: Record<string, any>
  environment_overrides: Record<string, Record<string, any>>
  node_clues: Record<string, Array<string | VariantClue>>
  encounter_overrides: Record<string, Record<string, any>>
  enemy_behavior_overrides: Record<string, Record<string, any>>
  pressure_delta: number
}

export function rollDomainVariants(domain: Record<string, any>, rng: RngState): RolledVariants {
  const result: RolledVariants = {
    selections: [],
    story_flags: {},
    environment_overrides: {},
    node_clues: {},
    encounter_overrides: {},
    enemy_behavior_overrides: {},
    pressure_delta: 0
  }
  const axes: VariantAxis[] = Array.isArray(domain.variants) ? domain.variants : []
  for (const axis of axes) {
    if (!axis || typeof axis !== 'object' || !Array.isArray(axis.options) || !axis.options.length) continue
    const choices: Array<[string, number]> = axis.options
      .filter(opt => opt && typeof opt.id === 'string' && opt.id)
      .map(opt => [String(opt.id), Math.max(0.01, Number(opt.weight ?? 1))])
    if (!choices.length) continue
    const pickedId = weightedChoice(rng, choices)
    const picked = axis.options.find(opt => String(opt.id) === pickedId) ?? axis.options[0]!
    result.selections.push({
      axis_id: String(axis.id),
      axis_name: String(axis.name ?? axis.id),
      option_id: String(picked.id),
      label: String(picked.label ?? picked.id),
      briefing: String(picked.briefing ?? '')
    })
    result.story_flags[`variant_${axis.id}`] = String(picked.id)
    if (picked.story_flags && typeof picked.story_flags === 'object') {
      Object.assign(result.story_flags, picked.story_flags)
    }
    if (picked.environment_overrides && typeof picked.environment_overrides === 'object') {
      for (const [nodeId, env] of Object.entries(picked.environment_overrides)) {
        if (!env || typeof env !== 'object') continue
        result.environment_overrides[nodeId] = { ...(result.environment_overrides[nodeId] ?? {}), ...env }
      }
    }
    if (picked.node_clues && typeof picked.node_clues === 'object') {
      for (const [nodeId, clues] of Object.entries(picked.node_clues)) {
        if (!Array.isArray(clues) || !clues.length) continue
        ;(result.node_clues[nodeId] ??= []).push(...clues.map(item => (typeof item === 'string' ? item : { ...item })))
      }
    }
    if (picked.encounter_overrides && typeof picked.encounter_overrides === 'object') {
      for (const [encId, override] of Object.entries(picked.encounter_overrides)) {
        if (!override || typeof override !== 'object') continue
        result.encounter_overrides[encId] = mergeEncounterOverride(result.encounter_overrides[encId] ?? {}, override)
      }
    }
    if (picked.enemy_behavior_overrides && typeof picked.enemy_behavior_overrides === 'object') {
      for (const [ghostId, behavior] of Object.entries(picked.enemy_behavior_overrides)) {
        if (!behavior || typeof behavior !== 'object') continue
        result.enemy_behavior_overrides[ghostId] = { ...(result.enemy_behavior_overrides[ghostId] ?? {}), ...behavior }
      }
    }
    if (typeof picked.pressure_delta === 'number' && Number.isFinite(picked.pressure_delta)) {
      result.pressure_delta += Math.round(picked.pressure_delta)
    }
  }
  return result
}

export function applyDomainVariants(state: Record<string, any>, domain: Record<string, any>): string {
  const rolled = rollDomainVariants(domain, state.rng)
  state.shared ??= {}
  state.shared.variants = rolled
  state.shared.story_flags = { ...(state.shared.story_flags ?? {}), ...rolled.story_flags }
  const firstNodeId = String(state.route?.node_ids?.[0] ?? '')
  if (firstNodeId) {
    state.shared.environment = variantEnvironmentForNode(state, firstNodeId, state.shared.environment ?? {})
  }
  if (rolled.pressure_delta) {
    state.shared.counters ??= {}
    const base = Number(state.shared.counters.pressure ?? 10)
    state.shared.counters.pressure = Math.max(0, Math.min(100, base + rolled.pressure_delta))
  }
  return variantBriefingText(state)
}

/** Select one flat canon variant and pin it to this run. */
export function rollDomainVariant(domain: Record<string, any>, state: Record<string, any>): Record<string, any> | null {
  const variants: any[] = Array.isArray(domain.variants) ? domain.variants : []
  if (!variants.length) return null
  const choices = variants
    .filter(item => item && typeof item.id === 'string' && item.id)
    .map(item => [String(item.id), Math.max(0.01, Number(item.weight ?? 1))] as [string, number])
  if (!choices.length) return null
  const selectedId = weightedChoice(state.rng, choices)
  const selected = variants.find(item => String(item.id) === selectedId)
  if (!selected) return null

  const shared = (state.shared ??= {})
  const variant = { ...selected }
  shared.variant = variant
  shared.variants = {
    selections: [{
      axis_id: String(domain.id ?? 'scene'),
      axis_name: '现场实况',
      option_id: String(variant.id),
      label: String(variant.name ?? variant.id),
      briefing: String(variant.intro ?? '')
    }],
    story_flags: {},
    environment_overrides: variant.environment_overrides ?? {},
    node_clues: variant.node_clues ?? {},
    encounter_overrides: variant.encounter_overrides ?? {},
    enemy_behavior_overrides: variant.enemy_behavior_overrides ?? {},
    pressure_delta: Number(variant.pressure_delta ?? 0)
  }
  shared.story_flags = { ...(shared.story_flags ?? {}) }
  if (variant.flag) shared.story_flags[String(variant.flag)] = true
  shared.story_flags[`variant_${String(domain.id ?? 'domain')}`] = String(variant.id)

  const pressureDelta = Number(variant.pressure_delta ?? 0)
  if (Number.isFinite(pressureDelta) && pressureDelta > 0) tickPressure(state, pressureDelta, `variant:${variant.id}`)
  else if (Number.isFinite(pressureDelta) && pressureDelta < 0) {
    shared.counters ??= {}
    const pressure = Number(shared.counters.pressure ?? 10)
    shared.counters.pressure = Math.max(0, pressure + Math.round(pressureDelta))
  }
  const firstNodeId = String(state.route?.node_ids?.[0] ?? '')
  if (firstNodeId) shared.environment = variantEnvironmentForNode(state, firstNodeId, shared.environment ?? {})
  return variant
}

export function variantCluesForNode(state: Record<string, any>, nodeId: string): Array<string | VariantClue> {
  const list = state.shared?.variants?.node_clues?.[nodeId]
  return Array.isArray(list) ? list : []
}

export function nodeCluesForRun(
  domain: Record<string, any>,
  node: Record<string, any>,
  state: Record<string, any>
): string[] {
  const base = Array.isArray(node.clues) ? node.clues.map(String) : []
  const nodeId = String(node.id ?? '')
  const variantClues = state.shared?.variant?.node_clues?.[nodeId] ?? variantCluesForNode(state, nodeId)
  const extra = Array.isArray(variantClues)
    ? variantClues.map((clue: any) => typeof clue === 'string' ? clue : String(clue?.text ?? '')).filter(Boolean)
    : []
  return [...base, ...extra]
}

export function variantEnvironmentForNode(
  state: Record<string, any>,
  nodeId: string,
  baseEnv: Record<string, any> = {}
): Record<string, any> {
  const overrides = state.shared?.variant?.environment_overrides ?? state.shared?.variants?.environment_overrides ?? {}
  return {
    ...baseEnv,
    ...(overrides['*'] ?? {}),
    ...(overrides[nodeId] ?? {})
  }
}

export function applyVariantToEncounter(state: Record<string, any>, encounter: Record<string, any>): Record<string, any> {
  const variants = state.shared?.variants
  if (!variants) return encounter
  const override = variants.encounter_overrides?.[String(encounter.id)] ?? null
  const merged: Record<string, any> = override ? mergeEncounterOverride(encounter, override) : { ...encounter }
  const behaviorOverrides: Record<string, Record<string, any>> = variants.enemy_behavior_overrides ?? {}
  if (Array.isArray(merged.enemy_refs) && Object.keys(behaviorOverrides).length) {
    merged.enemy_refs = merged.enemy_refs.map((ref: any) => {
      const extra = behaviorOverrides[String(ref.ghost_ref ?? '')]
      if (!extra) return ref
      return { ...ref, behavior_overrides: { ...(ref.behavior_overrides ?? {}), ...extra } }
    })
  }
  return merged
}

export function variantEnemyBehaviorOverrides(state: Record<string, any>): Record<string, Record<string, any>> {
  const overrides = state.shared?.variant?.enemy_behavior_overrides ?? state.shared?.variants?.enemy_behavior_overrides
  return overrides && typeof overrides === 'object' ? overrides : {}
}

export function variantBehaviorOverrides(
  domain: Record<string, any>,
  ghostId: string,
  state: Record<string, any>
): Record<string, any> {
  const selected = state.shared?.variant
  const variant = selected ?? (Array.isArray(domain.variants)
    ? domain.variants.find((item: any) => String(item.id) === String(state.shared?.variant_id ?? ''))
    : null)
  const overrides = variant?.enemy_behavior_overrides ?? variantEnemyBehaviorOverrides(state)
  const override = overrides?.[ghostId]
  return override && typeof override === 'object' ? override : {}
}

export function effectivePuzzleSpec(
  domain: Record<string, any>,
  encounter: Record<string, any>,
  ghost: Record<string, any> | null,
  state: Record<string, any>
): Record<string, any> | null {
  const base = encounter.puzzle ?? ghost?.puzzle
  if (!base || typeof base !== 'object') return null
  const ghostId = String(ghost?.id ?? encounter.enemy_refs?.[0]?.ghost_ref ?? '')
  const variant = state.shared?.variant
  const override = variant?.puzzle_overrides?.[ghostId]
    ?? (Array.isArray(domain.variants)
      ? domain.variants.find((item: any) => String(item.id) === String(state.shared?.variant_id ?? ''))?.puzzle_overrides?.[ghostId]
      : undefined)
  if (!override || typeof override !== 'object') return { ...base }
  return {
    ...base,
    ...override,
    text: override.text ?? base.text,
    traps: override.traps ?? base.traps,
    neutral: override.neutral ?? base.neutral,
    exits: override.exits ?? base.exits
  }
}

/** Trigger one of the domain's situational cards at the first eligible location. */
export function maybeStartSituation(
  domain: Record<string, any>,
  nodeId: string,
  state: Record<string, any>,
  profileId: string
): Record<string, any> | null {
  if (state.phase !== 'explore' || state.situation || state.shared?.situation_seen) return null
  const situations: any[] = Array.isArray(domain.situations) ? domain.situations : []
  const eligible = situations.filter(item => {
    if (!item || typeof item.id !== 'string' || !item.id || !Array.isArray(item.options) || !item.options.length) return false
    const location = String(item.location_ref ?? item.node_ref ?? '')
    return !location || location === nodeId
  })
  const choices = eligible.map(item => [String(item.id), Math.max(0.01, Number(item.weight ?? 1))] as [string, number])
  if (!choices.length) return null
  const selectedId = weightedChoice(state.rng, choices)
  const selected = eligible.find(item => String(item.id) === selectedId)
  if (!selected) return null
  const card = {
    ...selected,
    text: Array.isArray(selected.text) ? selected.text.map(String) : [String(selected.text ?? '')],
    options: selected.options.map((option: any) => ({ ...option })),
    node_id: nodeId,
    profile_id: profileId
  }
  const shared = (state.shared ??= {})
  shared.situation_seen = true
  shared.situation_id = String(card.id)
  state.situation = card
  state.phase = 'situation'
  return card
}

export function renderSituation(
  state: Record<string, any>,
  itemNameLookup?: (itemId: string) => string
): string {
  const situation = state.situation
  if (!situation) return ''
  const lines = [`【突发异象 · ${String(situation.title ?? situation.id ?? '现场异样')}】`, ...(situation.text ?? []).map(String), '']
  for (const [index, option] of (situation.options ?? []).entries()) {
    const costs: string[] = []
    if (Number(option.san_delta ?? 0) < 0) costs.push(`SAN ${option.san_delta}`)
    if (Number(option.hp_delta ?? 0) < 0) costs.push(`HP ${option.hp_delta}`)
    if (Number(option.pressure_delta ?? 0) > 0) costs.push(`压力 +${option.pressure_delta}`)
    if (option.item_cost) costs.push(`消耗${itemNameLookup ? itemNameLookup(String(option.item_cost)) : option.item_cost}`)
    if (option.item_gain) costs.push(`获得${itemNameLookup ? itemNameLookup(String(option.item_gain)) : option.item_gain}`)
    lines.push(`${index + 1}. ${String(option.label ?? option.id)}${costs.length ? `（${costs.join('；')}）` : ''}`)
  }
  lines.push('', '请发送 `/鬼域 抉择 <序号>` 处理眼前状况。')
  return lines.join('\n')
}

export function resolveSituationChoice(
  state: Record<string, any>,
  profileId: string,
  rawChoice: string,
  grantClue: () => string | null,
  itemNameLookup?: (itemId: string) => string
): [boolean, string] {
  const situation = state.situation
  if (state.phase !== 'situation' || !situation) return [false, '当前没有待处理的突发异象。']
  if (situation.profile_id && String(situation.profile_id) !== profileId) return [false, '只有触发该异象的探索者可以做出抉择。']
  const options: any[] = Array.isArray(situation.options) ? situation.options : []
  const value = rawChoice.trim()
  const numeric = Number.parseInt(value, 10)
  const option = Number.isInteger(numeric) && numeric >= 1 && numeric <= options.length
    ? options[numeric - 1]
    : options.find(item => String(item.id) === value || String(item.label) === value)
  if (!option) return [false, `未找到该选项，请选择 1~${options.length}。`]

  const player = state.players?.[profileId]
  if (!player) return [false, '玩家状态不存在。']
  const inventory: Record<string, number> = (player.inventory ??= {})
  const itemCost = option.item_cost ? String(option.item_cost) : ''
  if (itemCost && Number(inventory[itemCost] ?? 0) < 1) {
    const name = itemNameLookup ? itemNameLookup(itemCost) : itemCost
    return [false, `缺少所需道具【${name}】，无法执行该选择。`]
  }

  const parts = [String(option.text ?? option.label ?? '你做出了选择。')]
  if (itemCost) {
    inventory[itemCost] = Number(inventory[itemCost] ?? 0) - 1
    const name = itemNameLookup ? itemNameLookup(itemCost) : itemCost
    parts.push(`消耗【${name}】。`)
  }
  if (option.item_gain) {
    const itemId = String(option.item_gain)
    inventory[itemId] = Number(inventory[itemId] ?? 0) + 1
    const name = itemNameLookup ? itemNameLookup(itemId) : itemId
    parts.push(`获得【${name}】。`)
  }
  const sanDelta = Number(option.san_delta ?? 0)
  if (Number.isFinite(sanDelta) && sanDelta !== 0) {
    player.san = Math.max(0, Math.min(Number(player.max_san ?? 100), Number(player.san ?? 0) + sanDelta))
    parts.push(`SAN ${sanDelta > 0 ? '+' : ''}${sanDelta}。`)
  }
  const hpDelta = Number(option.hp_delta ?? 0)
  if (Number.isFinite(hpDelta) && hpDelta !== 0) {
    player.hp = Math.max(0, Math.min(Number(player.max_hp ?? 100), Number(player.hp ?? 0) + hpDelta))
    if (player.hp <= 0) player.alive = false
    parts.push(`HP ${hpDelta > 0 ? '+' : ''}${hpDelta}。`)
  }
  const pressureDelta = Number(option.pressure_delta ?? 0)
  if (Number.isFinite(pressureDelta) && pressureDelta > 0) {
    tickPressure(state, pressureDelta, `situation:${situation.id}:${option.id}`)
    parts.push(`鬼域压力 +${Math.round(pressureDelta)}。`)
  } else if (Number.isFinite(pressureDelta) && pressureDelta < 0) {
    state.shared ??= {}
    state.shared.counters ??= {}
    state.shared.counters.pressure = Math.max(0, Number(state.shared.counters.pressure ?? 10) + Math.round(pressureDelta))
    parts.push(`鬼域压力 ${Math.round(pressureDelta)}。`)
  }
  if (option.grant_clue) {
    const clue = grantClue()
    if (clue) parts.push(clue)
  }

  state.shared ??= {}
  const history: any[] = (state.shared.situation_history ??= [])
  history.push({ situation_id: situation.id, option_id: option.id, node_id: situation.node_id })
  state.situation = null
  state.phase = 'explore'
  return [true, parts.join('\n')]
}

export function variantBriefingText(state: Record<string, any>): string {
  const selections: VariantSelection[] = state.shared?.variants?.selections ?? []
  if (!selections.length) return ''
  const lines = ['【本局实地情形】']
  for (const item of selections) {
    const detail = item.briefing ? `：${item.briefing}` : ''
    lines.push(`· ${item.axis_name}「${item.label}」${detail}`)
  }
  return lines.join('\n')
}

export function variantIntroBanner(state: Record<string, any>): string {
  const variant = state.shared?.variant
  if (!variant) return ''
  const intro = String(variant.intro ?? '')
  return [`【现场实况 · ${String(variant.name ?? variant.id)}】`, intro].filter(Boolean).join('\n')
}

function mergeEncounterOverride(base: Record<string, any>, override: Record<string, any>): Record<string, any> {
  const result: Record<string, any> = { ...base, ...override }
  if (base.puzzle && override.puzzle && typeof base.puzzle === 'object' && typeof override.puzzle === 'object') {
    result.puzzle = {
      ...base.puzzle,
      ...override.puzzle,
      text: override.puzzle.text ?? base.puzzle.text,
      traps: override.puzzle.traps ?? base.puzzle.traps,
      neutral: override.puzzle.neutral ?? base.puzzle.neutral,
      exits: override.puzzle.exits ?? base.puzzle.exits
    }
  }
  return result
}
