/** 回合制战斗引擎：对应 Python 版 engine/battle.py。 */

import type { ContentRegistry } from '../content/registry.ts'
import { MAX_GHOST_SLOTS, buildUnit, captureProbability, commandRefused } from './ghost-control.ts'
import { drawFloat } from './randomness.ts'
import { recoveryCost } from './recovery.ts'
import { tickPressure } from './pressure.ts'
import { observe, revealFromCounteraction } from './rules.ts'

export function orderTurnUnits(units: any[]): any[] {
  return units
    .filter(unit => ['friendly', 'enemy'].includes(unit.side) && Number(unit.hp ?? 0) > 0 && !unit.rebelled && !unit.captured)
    .sort((a, b) => Number(b.speed ?? 0) - Number(a.speed ?? 0) || String(a.unit_id).localeCompare(String(b.unit_id)))
}

export function calculateDamage(attack: number, defense: number, skillMultiplier = 1, fixedDamage = 0, damageMultiplier = 1): number {
  return Math.max(1, Math.floor((attack * skillMultiplier + fixedDamage - defense / 2) * damageMultiplier))
}

export function applyDamage(target: Record<string, any>, damage: number, behavior?: Record<string, any>): boolean {
  if (damage <= 0 || Number(target.hp ?? 0) <= 0) return false
  target.hp = Math.max(0, Number(target.hp) - damage)
  const counter = behavior?.damage_resets_counter
  if (typeof counter === 'string') {
    target.counters ??= {}
    if (Number(target.counters[counter] ?? 0) > 0) target.counters[counter] = 0
  }
  return true
}

export function ghostDamageMultiplier(target: Record<string, any>, behavior?: Record<string, any>): number {
  const status = target.status ?? {}
  if (Number(status.illuminated ?? 0) > 0) return Number(behavior?.light_damage_multiplier ?? status.damage_taken_multiplier ?? 1.5)
  return Number(status.damage_taken_multiplier ?? 1)
}

export class BattleEngine {
  private readonly registry: ContentRegistry

  constructor(registry: ContentRegistry) {
    this.registry = registry
  }

  startEncounter(state: Record<string, any>, encounterId: string, enemyRefs: any[]): string {
    if (state.phase !== 'explore') throw new Error('a battle can only start during exploration')
    const enemyIds: string[] = []
    for (const ref of enemyRefs) {
      const ghostId = String(ref.ghost_ref ?? '')
      const entry = this.registry.get('ghosts', ghostId, state.pack_id, state.pack_version)
      if (!entry) throw new Error(`encounter ghost ${ghostId} is missing from pinned content`)
      for (let index = 0; index < Number(ref.quantity ?? 1); index += 1) {
        const unitId = `enemy:${encounterId}:${index + 1}`
        const unit = buildUnit(entry.data, unitId, 'enemy', null)
        unit.behavior_overrides = { ...(ref.behavior_overrides ?? {}) }
        state.ghost_units.push(unit)
        enemyIds.push(unitId)
      }
    }
    if (!enemyIds.length) throw new Error('encounter has no enemies')
    state.phase = 'battle'
    state.battle = {
      encounter_id: encounterId,
      status: 'active',
      round: 1,
      turn_order: [],
      cursor: 0,
      current_actor_id: null,
      desperation_used: false,
      enemy_unit_ids: enemyIds,
      log: []
    }
    state.battle.turn_order = orderTurnUnits(this.units(state)).map(unit => unit.unit_id)
    return this.advance(state)
  }

  act(state: Record<string, any>, profileId: string, action: Record<string, any>): [boolean, string, string | null] {
    const battle = state.battle
    const player = state.players?.[profileId]
    if (state.phase !== 'battle' || !battle || battle.status !== 'active') return [false, '当前没有进行中的战斗。', null]
    if (!player || player.alive === false || Number(player.hp ?? 0) <= 0) return [false, '你已无法参与当前战斗。', null]
    const actorId = battle.current_actor_id
    if (!actorId) return [false, '当前没有等待指令的行动单位。', null]
    const kind = String(action.type ?? '')

    if (String(actorId).startsWith('player:')) {
      const actingProfile = String(actorId).split(':')[1]
      if (actingProfile !== profileId) return [false, '只有当前绝境选择的队长可以提交指令。', null]
      if (kind === 'retreat') {
        const success = drawFloat(state.rng) < Number(player.escape_chance ?? 0.5)
        this.countAction(state, profileId)
        if (success) {
          battle.status = 'retreated'
          state.phase = 'retreated'
          return [true, '队长成功带领队伍撤离；仅存活成员的合格成果会写入档案。', 'ended']
        }
        battle.desperation_used = true
        if (state.party) state.party.desperation_used = true
        player.escape_chance = 0
        battle.cursor += 1
        return [true, `绝境撤离失败，机会不会再次出现。\n${this.advance(state)}`, this.terminal(state)]
      }
      if (kind === 'item') {
        const invalid = this.prevalidate(state, profileId, {}, action)
        if (invalid) return [false, invalid, null]
        const [ok, text] = this.useItem(state, profileId, player, action, null)
        if (!ok) return [false, text, null]
        this.countAction(state, profileId)
        battle.desperation_used = true
        if (state.party) state.party.desperation_used = true
        battle.cursor += 1
        return [true, `${text}\n${this.advance(state)}`, this.terminal(state)]
      }
      return [false, '绝境中只能使用道具或尝试撤退。', null]
    }

    const actor = this.unit(state, String(actorId))
    if (!actor || actor.side !== 'friendly' || actor.owner_profile_id !== profileId) return [false, '当前行动驭鬼不属于你。', null]
    if (action.unit_id && action.unit_id !== actorId) return [false, '现在不是这只鬼的行动回合。', null]
    const invalid = this.prevalidate(state, profileId, actor, action)
    if (invalid) return [false, invalid, null]
    if (Number(actor.loyalty ?? 0) < 30 && commandRefused(Number(actor.loyalty), drawFloat(state.rng))) {
      this.countAction(state, profileId)
      battle.cursor += 1
      return [true, `${actor.name} 忠诚度过低，拒绝了命令；本次行动已消耗。\n${this.advance(state)}`, this.terminal(state)]
    }

    let ok = false
    let text = ''
    if (kind === 'attack') [ok, text] = this.attack(state, actor, action)
    else if (kind === 'skill') [ok, text] = this.skill(state, actor, action)
    else if (kind === 'observe') [ok, text] = this.observeAction(state, profileId, actor, action)
    else if (kind === 'item') [ok, text] = this.useItem(state, profileId, player, action, actor)
    else if (kind === 'capture') [ok, text] = this.capture(state, profileId, actor, action)
    else if (kind === 'guard') {
      player.guard_multiplier = 0.5
      ok = true
      text = `${actor.name} 护在你身前，下一次对你的攻击伤害降低。`
    } else if (kind === 'escort_retreat') {
      state.shared.environment ??= {}
      state.shared.environment.distance = 'far'
      this.discoverCounteraction(state, profileId, 'set_distance_far')
      ok = true
      text = `${actor.name} 护送你退到远距。`
    } else if (kind === 'skip') {
      ok = true
      text = `${actor.name} 暂时防守，等待下一次行动。`
    } else if (kind === 'retreat') {
      if (state.party) return [false, '团队战斗撤退由队长发起。', null]
      battle.status = 'retreated'
      state.phase = 'retreated'
      return [true, '你下令全身撤退；本局临时捕获尚未写入永久档案。', 'ended']
    } else return [false, '未知战斗动作。', null]

    if (!ok) return [false, text, null]
    this.countAction(state, profileId)
    battle.cursor += 1
    const next = battle.status === 'active' ? `\n${this.advance(state)}` : ''
    return [true, `${text}${next}`, this.terminal(state)]
  }

  countAction(state: Record<string, any>, profileId: string): void {
    if (state.party) {
      const player = state.players?.[profileId]
      if (player) player.actions_taken = Number(player.actions_taken ?? 0) + 1
    } else {
      const player = state.players?.[profileId]
      if (player) player.actions_taken = Number(player.actions_taken ?? 0) + 1
    }
    // 每次有效战斗指令都让鬼域侵蚀压力上升：战斗越拖，全局越危险
    tickPressure(state, 2, `battle:${state.battle?.encounter_id ?? 'turn'}`)
  }

  attack(state: Record<string, any>, actor: Record<string, any>, action: Record<string, any>, power = 1): [boolean, string] {
    const target = this.target(state, String(action.target_id ?? ''), 'enemy')
    if (!target) return [false, '攻击目标无效或已不在战斗中。']
    const data = this.ghostData(state, target)
    const behavior = data.behavior ?? {}
    const before = { ...(target.counters ?? {}) }
    const damage = calculateDamage(
      Number(actor.attack), Number(target.defense), power, 0, ghostDamageMultiplier(target, behavior)
    )
    applyDamage(target, damage, behavior)
    this.counterDiscovery(state, actor, target, data, before)
    return [true, `${actor.name} 对 ${target.name} 造成 ${damage} 点伤害（${target.hp}/${target.max_hp} HP）。`]
  }

  skill(state: Record<string, any>, actor: Record<string, any>, action: Record<string, any>): [boolean, string] {
    const data = this.ghostData(state, actor)
    const skillId = String(action.skill_id ?? '')
    const skill = (data.skills ?? []).find((item: any) => item.id === skillId)
    if (!skill) return [false, '这只鬼没有该技能。']
    if (Number(actor.cooldowns?.[skillId] ?? 0) > 0) return [false, '技能仍在冷却中。']
    if ((skill.type ?? 'attack') !== 'attack') return [false, '该技能类型尚未配置处理器。']
    const [ok, damageText] = this.attack(state, actor, action, Number(skill.power ?? 1))
    if (!ok) return [ok, damageText]
    actor.cooldowns ??= {}
    actor.cooldowns[skillId] = Number(skill.cooldown_turns ?? 0)
    let text = `${actor.name} 使用【${skill.name}】。\n${damageText}`
    const ownerId = String(actor.owner_profile_id ?? '')
    const owned = this.units(state, 'friendly').filter(unit => unit.owner_profile_id === ownerId && !unit.rebelled)
    const deadlocked = owned.filter(unit => unit.deadlocked).length
    if (actor.deadlocked) {
      text += `\n（${actor.name} 已死机，本次行动不产生复苏。）`
    } else {
      const gain = recoveryCost(Number(skill.recovery_cost ?? 2), owned.length, deadlocked)
      actor.recovery = Math.min(100, Number(actor.recovery ?? 0) + gain)
      text += `\n复苏 +${gain}（${actor.name} ${actor.recovery}/100）。`
      if (actor.recovery >= 100) {
        const player = state.players?.[ownerId]
        if (player) {
          player.hp = 0
          player.alive = false
          player.recovery_collapsed = true
        }
        for (const unit of owned) unit.rebelled = true
        state.phase = 'dead'
        text += `\n复苏失控——${actor.name} 接管了这具身体，本局结束。`
      }
    }
    return [ok, text]
  }

  observeAction(state: Record<string, any>, profileId: string, actor: Record<string, any>, action: Record<string, any>): [boolean, string] {
    const target = this.target(state, String(action.target_id ?? ''), 'enemy')
    if (!target) return [false, '观察目标无效。']
    const rules = this.ghostData(state, target).rules ?? []
    const rule = rules.find((item: any) => !action.rule_id || item.id === action.rule_id)
    if (!rule) return [false, '目标没有可观察的规律。']
    const key = `${target.unit_id}:${rule.id}`
    state.shared.rule_evidence ??= {}
    const evidence = (state.shared.rule_evidence[key] ??= { clue_index: 0, discovered: false })
    const player = state.players[profileId]
    const known = (player.discovered_rules ?? []).includes(rule.id)
    const [clue, discovered, san] = observe(rule, evidence, Number(player.san ?? 0), known)
    player.san = san
    if (discovered && !known) {
      ;(player.discovered_rules ??= []).push(rule.id)
      state.shared.discovered_rules ??= []
      if (!state.shared.discovered_rules.includes(rule.id)) state.shared.discovered_rules.push(rule.id)
      return [true, `${actor.name} 观察到：${clue}\n发现规律【${rule.description}】，SAN -5（当前 ${san}）。`]
    }
    return [true, `${actor.name} 观察到：${clue}`]
  }

  capture(state: Record<string, any>, profileId: string, actor: Record<string, any>, action: Record<string, any>): [boolean, string] {
    const target = this.target(state, String(action.target_id ?? ''), 'enemy')
    if (!target) return [false, '捕获目标无效。']
    const player = state.players[profileId]
    const itemId = String(action.item_id ?? '')
    let bonus = 0
    if (itemId) {
      if (Number(player.inventory?.[itemId] ?? 0) <= 0) return [false, `背包中没有 ${itemId}。`]
      const item = this.registry.get('items', itemId, state.pack_id, state.pack_version)
      const effect = item?.data.effects?.find((entry: any) => entry.type === 'capture_bonus')
      if (!effect) return [false, '该道具不能用于捕获。']
      bonus = Number(effect.amount ?? 0)
    }
    const controlled = (player.ghost_unit_ids ?? []).filter((unitId: string) => {
      const unit = this.unit(state, unitId)
      return unit && unit.side === 'friendly' && !unit.rebelled
    }).length
    const data = this.ghostData(state, target)
    const rate = captureProbability(data, Number(target.hp), Number(target.max_hp), bonus, controlled, Number(state.max_ghost_slots ?? MAX_GHOST_SLOTS))
    if (rate === null) {
      if (controlled >= MAX_GHOST_SLOTS) return [false, '驭鬼槽已满，未消耗行动或封印道具。']
      const threshold = Math.trunc(Number(data.capture_threshold ?? 0) * 100)
      return [false, `目标必须存活且 HP 不高于 ${threshold}%，未消耗行动或道具。`]
    }
    if (itemId) player.inventory[itemId] -= 1
    if (drawFloat(state.rng) < rate) {
      target.side = 'friendly'
      target.owner_profile_id = profileId
      target.loyalty = Number(data.base_loyalty ?? 50)
      target.captured_round = Number(state.battle.round)
      ;(player.ghost_unit_ids ??= []).push(target.unit_id)
      ;(state.captured_ghost_ids ??= []).push(target.ghost_id)
      state.captured_by_profile ??= {}
      ;(state.captured_by_profile[profileId] ??= []).push(target.ghost_id)
      return [true, `成功捕获【${target.name}】！本局暂时驭使，成功撤离后再写入永久档案。`]
    }
    target.status ??= {}
    target.status.stunned_actions = 1
    return [true, `捕获失败（成功率 ${Math.round(rate * 100)}%），${target.name} 停顿一次行动。`]
  }

  useItem(state: Record<string, any>, profileId: string, player: Record<string, any>, action: Record<string, any>, actor: Record<string, any> | null): [boolean, string] {
    const itemId = String(action.item_id ?? '')
    if (Number(player.inventory?.[itemId] ?? 0) <= 0) return [false, `背包中没有 ${itemId}。`]
    const entry = this.registry.get('items', itemId, state.pack_id, state.pack_version)
    if (!entry) return [false, '道具内容不存在。']
    const effects: any[] = entry.data.effects ?? []
    if (effects.some(effect => effect.type === 'capture_bonus')) return [false, '封印道具请用 `/鬼域 捕获 <目标> <道具>`。']
    const targetId = String(action.target_id ?? 'player')
    const target = ['', 'player'].includes(targetId) ? player : this.unit(state, targetId)
    if (!target) return [false, '道具目标无效。']
    const targetTypes: string[] = entry.data.target_types ?? []
    if (target === player && !targetTypes.includes('player')) return [false, '该道具不能用于玩家本体。']
    if (target !== player) {
      const required = target.side === 'friendly' ? 'controlled_ghost' : 'ghost'
      if (!targetTypes.includes(required)) return [false, '该道具不能用于这个目标。']
    }
    if (!effects.length) return [false, '该道具没有可执行效果。']
    const lines: string[] = []
    for (const effect of effects) {
      const kind = effect.type
      const amount = Number(effect.amount ?? 0)
      if (kind === 'heal') {
        target.hp = Math.min(Number(target.max_hp ?? target.hp ?? 0), Number(target.hp ?? 0) + Math.trunc(amount))
        lines.push(`恢复 ${Math.trunc(amount)} HP`)
      } else if (kind === 'san_change') {
        player.san = Math.max(0, Math.min(Number(player.max_san ?? 100), Number(player.san ?? 0) + Math.trunc(amount)))
        lines.push(`SAN ${amount >= 0 ? '+' : ''}${amount}`)
      } else if (kind === 'loyalty_change' && target !== player) {
        target.loyalty = Math.max(0, Math.min(100, Number(target.loyalty ?? 0) + amount))
        lines.push(`忠诚度恢复 ${Math.trunc(amount)}`)
      } else if (kind === 'illuminate' && target !== player) {
        target.status ??= {}
        target.status.illuminated = Number(effect.turns ?? 2)
        target.status.stunned_actions = Math.max(Number(target.status.stunned_actions ?? 0), Number(effect.skip_actions ?? 1))
        target.status.damage_taken_multiplier = Number(effect.damage_multiplier ?? 1.5)
        this.discoverCounteraction(state, profileId, 'illuminate')
        lines.push('照明持续两轮，目标停顿一次且受击伤害提高 50%')
      } else if (kind === 'apply_status') {
        target.status ??= {}
        target.status[String(effect.status ?? 'effect')] = Number(effect.turns ?? 1)
        lines.push('施加状态')
      } else if (kind === 'damage' && target !== player) {
        const behavior = this.ghostData(state, target).behavior ?? {}
        const damage = calculateDamage(Number(actor?.attack ?? 1), Number(target.defense ?? 0), 1, amount)
        applyDamage(target, damage, behavior)
        lines.push(`造成 ${damage} 点伤害`)
      } else {
        return [false, `尚不支持道具效果 ${kind}。`]
      }
    }
    player.inventory[itemId] -= 1
    return [true, `使用【${entry.data.name}】：${lines.join('；')}。`]
  }

  counterDiscovery(state: Record<string, any>, actor: Record<string, any>, target: Record<string, any>, data: Record<string, any>, countersBefore: Record<string, any>): void {
    const counter = data.behavior?.damage_resets_counter
    if (!counter || Number(countersBefore[counter] ?? 0) <= 0) return
    const profileId = String(actor.owner_profile_id ?? '')
    const player = state.players?.[profileId]
    if (!player) return
    for (const rule of data.rules ?? []) {
      if (!(rule.counteractions ?? []).includes('damage_resets_counter')) continue
      const key = `${target.unit_id}:${rule.id}`
      state.shared.rule_evidence ??= {}
      const progress = (state.shared.rule_evidence[key] ??= { clue_index: 0, discovered: false })
      const known = (player.discovered_rules ?? []).includes(rule.id)
      let found = false
      let san = Number(player.san ?? 0)
      if (known) progress.discovered = true
      else [found, san] = revealFromCounteraction(rule, progress, san)
      player.san = san
      if (rule.story_flag_on_counteraction) {
        state.shared.story_flags ??= {}
        state.shared.story_flags[String(rule.story_flag_on_counteraction)] = true
      }
      state.shared.rule_counteractions ??= {}
      state.shared.rule_counteractions[String(rule.id)] = true
      if (found) {
        ;(player.discovered_rules ??= []).push(rule.id)
        state.shared.discovered_rules ??= []
        if (!state.shared.discovered_rules.includes(rule.id)) state.shared.discovered_rules.push(rule.id)
      }
    }
  }

  discoverCounteraction(state: Record<string, any>, profileId: string, actionId: string): void {
    const player = state.players[profileId]
    for (const enemy of this.units(state, 'enemy')) {
      for (const rule of this.ghostData(state, enemy).rules ?? []) {
        if (!(rule.counteractions ?? []).includes(actionId)) continue
        const key = `${enemy.unit_id}:${rule.id}`
        state.shared.rule_evidence ??= {}
        const progress = (state.shared.rule_evidence[key] ??= { clue_index: 0, discovered: false })
        const [found, san] = revealFromCounteraction(rule, progress, Number(player.san ?? 0))
        player.san = san
        if (rule.story_flag_on_counteraction) {
          state.shared.story_flags ??= {}
          state.shared.story_flags[String(rule.story_flag_on_counteraction)] = true
        }
        state.shared.rule_counteractions ??= {}
        state.shared.rule_counteractions[String(rule.id)] = true
        if (found && !(player.discovered_rules ?? []).includes(rule.id)) {
          ;(player.discovered_rules ??= []).push(rule.id)
          state.shared.discovered_rules ??= []
          if (!state.shared.discovered_rules.includes(rule.id)) state.shared.discovered_rules.push(rule.id)
        }
      }
    }
  }

  advance(state: Record<string, any>): string {
    const battle = state.battle
    const leaderId = state.party?.leader_profile_id ?? Object.keys(state.players ?? {})[0]
    const lines: string[] = []
    while (battle.status === 'active') {
      const living = Object.entries(state.players ?? {}).filter(([, player]: [string, any]) => Number(player.hp ?? 0) > 0 && player.alive !== false)
      if (!living.length) {
        battle.status = 'defeat'
        state.phase = 'dead'
        lines.push(state.party ? '所有队员均已失去战斗能力，团队副本团灭。' : '你倒在鬼域中，本局结束。')
        break
      }
      const enemies = this.units(state, 'enemy').filter(unit => Number(unit.hp ?? 0) > 0)
      if (!enemies.length) {
        battle.status = 'victory'
        state.phase = 'explore'
        for (const unit of this.units(state, 'friendly')) if (!unit.rebelled) unit.loyalty = Math.min(100, Number(unit.loyalty ?? 0) + 5)
        lines.push('敌鬼已被制服，战斗胜利；己方鬼忠诚度恢复 5。')
        break
      }
      const allies = this.units(state, 'friendly').filter(unit => {
        const owner = state.players?.[unit.owner_profile_id] ?? {}
        return Number(unit.hp ?? 0) > 0 && !unit.rebelled && Number(owner.hp ?? 0) > 0 && owner.alive !== false
      })
      const desperationUsed = Boolean(battle.desperation_used || state.party?.desperation_used)
      if (!allies.length && !desperationUsed) {
        const captain = leaderId && living.some(([pid]) => pid === leaderId) ? leaderId : living[0]![0]
        battle.current_actor_id = `player:${captain}`
        lines.push(state.party ? '所有驭鬼暂时无法行动，队长进入一次绝境选择：使用道具或尝试撤离。' : '驭鬼暂时无法行动，进入一次绝境选择：使用道具或尝试撤退。')
        break
      }
      if (battle.cursor >= battle.turn_order.length) {
        if (!allies.length && desperationUsed) {
          battle.status = 'defeat'
          state.phase = 'dead'
          lines.push(state.party ? '绝境撤离失败，队伍已团灭。' : '绝境选择失败，敌鬼完成反击，本局结束。')
          break
        }
        this.finishRound(state)
        battle.round += 1
        battle.cursor = 0
        battle.turn_order = orderTurnUnits(this.units(state)).map(unit => unit.unit_id)
        continue
      }
      const unitId = battle.turn_order[battle.cursor]
      const unit = this.unit(state, unitId)
      if (!unit || !this.unitCanAct(unit, battle, state)) {
        battle.cursor += 1
        continue
      }
      battle.current_actor_id = unitId
      if (unit.side === 'friendly') {
        const owner = state.players?.[unit.owner_profile_id] ?? {}
        lines.push(this.playerPrompt(state, unit, owner))
        break
      }
      lines.push(...this.enemyTurn(state, unit, String(leaderId)))
      battle.cursor += 1
    }
    battle.log.push(...lines)
    return lines.join('\n')
  }

  enemyTurn(state: Record<string, any>, attacker: Record<string, any>, leaderProfileId: string): string[] {
    const data = this.ghostData(state, attacker)
    const behavior = data.behavior ?? {}
    attacker.status ??= {}
    if (Number(attacker.status.stunned_actions ?? 0) > 0) {
      attacker.status.stunned_actions -= 1
      this.tickStatus(attacker)
      return [`${attacker.name} 受到影响，停顿了一次行动。`]
    }
    const lines: string[] = []
    let multiplier = Number(behavior.attack_multiplier ?? 1)
    if (behavior.kind === 'knock_counter') {
      const name = String(behavior.counter_name ?? 'knocks')
      attacker.counters ??= {}
      const count = Number(attacker.counters[name] ?? 0) + 1
      attacker.counters[name] = count
      lines.push(`${attacker.name} 敲门第 ${count} 次。`)
      if (count >= Number(behavior.knocks_before_attack ?? 3)) {
        multiplier *= Number(behavior.strong_attack_multiplier ?? 1.8)
        attacker.counters[name] = 0
        lines.push('强攻袭来！')
      }
    } else if (behavior.kind === 'dark_stalker') {
      const env = state.shared.environment ?? {}
      if (env.light === 'dark' && Number(attacker.status.illuminated ?? 0) <= 0) {
        multiplier = Number(behavior.attack_multiplier_in_dark ?? multiplier)
        lines.push(`${attacker.name} 借黑暗迅速逼近！`)
      }
    } else if (behavior.kind === 'infection_hunter') {
      lines.push(`${attacker.name} 咳嗽蓄势，感染袭击即将发动。`)
    }

    const [targetType, target, targetProfileId] = this.selectTarget(state, behavior)
    if (!target) {
      this.tickStatus(attacker)
      return [...lines, `${attacker.name} 找不到攻击目标。`]
    }
    const discoveryOwner = targetProfileId ?? leaderProfileId
    if (behavior.kind === 'infection_hunter') {
      const distance = state.shared.environment?.distance ?? 'close'
      if (distance !== (behavior.required_distance ?? 'close')) {
        this.discoverCounteraction(state, discoveryOwner, 'set_distance_far')
        this.tickStatus(attacker)
        return [...lines, `你们处于${distance}距离，${attacker.name} 的感染袭击落空。`]
      }
    }

    const defense = targetType === 'ghost' ? Number(target.defense ?? 0) : 0
    const vulnerability = targetType === 'ghost' ? ghostDamageMultiplier(target, behavior) : 1
    let damage = calculateDamage(Number(attacker.attack), defense, multiplier, 0, vulnerability)
    if (targetType === 'player') {
      if (behavior.supernatural !== false && Number(target.san ?? 0) <= 0) damage = Math.floor(damage * 1.25)
      damage = Math.max(1, Math.floor(damage * Number(target.guard_multiplier ?? 1)))
      target.guard_multiplier = 1
      target.hp = Math.max(0, Number(target.hp) - damage)
      if (target.hp <= 0) target.alive = false
      lines.push(`${attacker.name} 攻击队员 ${target.user_id ?? targetProfileId}，造成 ${damage} 点伤害（${target.hp}/${target.max_hp} HP）。`)
      const sanDamage = behavior.kind === 'infection_hunter' ? Number(behavior.infection_san_damage ?? 0) : 0
      if (sanDamage) {
        target.san = Math.max(0, Number(target.san) - sanDamage)
        lines.push(`精神受到冲击，SAN -${sanDamage}（当前 ${target.san}）。`)
      }
      if (behavior.kind === 'infection_hunter') {
        target.status ??= {}
        target.status.infection = { damage: Number(behavior.infection_damage ?? 5), rounds: Number(behavior.infection_rounds ?? 2) }
        lines.push('感染已附着，将在后续行动轮持续造成伤害。')
      }
    } else {
      applyDamage(target, damage, this.ghostData(state, target).behavior ?? {})
      lines.push(`${attacker.name} 攻击 ${target.name}，造成 ${damage} 点伤害（${target.hp}/${target.max_hp} HP）。`)
    }
    this.tickStatus(attacker)
    return lines
  }

  selectTarget(state: Record<string, any>, behavior: Record<string, any>): [string, any, string | null] {
    const party = state.party ?? {}
    const order: string[] = party.exploration_order ?? Object.keys(state.players ?? {})
    const candidates: Array<[string, any, string | null]> = []
    for (const profileId of order) {
      const player = state.players?.[profileId]
      if (player && player.alive !== false && Number(player.hp ?? 0) > 0) candidates.push(['player', player, profileId])
    }
    for (const unit of this.units(state, 'friendly')) {
      const owner = state.players?.[unit.owner_profile_id] ?? {}
      if (Number(unit.hp ?? 0) > 0 && !unit.rebelled && Number(owner.hp ?? 0) > 0 && owner.alive !== false) {
        candidates.push(['ghost', unit, String(unit.owner_profile_id ?? '')])
      }
    }
    if (!candidates.length) return ['', null, null]
    const strategy = behavior.target_strategy ?? 'weakest'
    if (strategy === 'player_first') return candidates.find(item => item[0] === 'player') ?? candidates[0]!
    if (strategy === 'ghost_first') return candidates.find(item => item[0] === 'ghost') ?? candidates[0]!
    if (strategy === 'random') return candidates[Math.min(Math.floor(drawFloat(state.rng) * candidates.length), candidates.length - 1)]!
    return [...candidates].sort((a, b) => {
      const ra = Number(a[1].hp ?? 0) / Math.max(1, Number(a[1].max_hp ?? 1))
      const rb = Number(b[1].hp ?? 0) / Math.max(1, Number(b[1].max_hp ?? 1))
      return ra - rb || String(a[1].unit_id ?? a[2] ?? '').localeCompare(String(b[1].unit_id ?? b[2] ?? ''))
    })[0]!
  }

  finishRound(state: Record<string, any>): void {
    for (const unit of this.units(state, 'friendly')) {
      const owner = state.players?.[unit.owner_profile_id] ?? {}
      if (Number(unit.hp ?? 0) <= 0 || unit.rebelled || unit.deadlocked || Number(owner.hp ?? 0) <= 0 || owner.alive === false) continue
      unit.loyalty = Math.max(0, Number(unit.loyalty ?? 0) - 2)
      for (const [skillId, cooldown] of Object.entries(unit.cooldowns ?? {})) {
        unit.cooldowns[skillId] = Math.max(0, Number(cooldown) - 1)
      }
      if (Number(unit.loyalty) <= 0) {
        unit.rebelled = true
        owner.ghost_unit_ids = (owner.ghost_unit_ids ?? []).filter((id: string) => id !== unit.unit_id)
      }
    }
    for (const player of Object.values(state.players ?? {}) as any[]) {
      const infection = player.status?.infection
      if (infection && infection.rounds > 0 && Number(player.hp ?? 0) > 0) {
        player.hp = Math.max(0, Number(player.hp) - Number(infection.damage))
        infection.rounds -= 1
        if (player.hp <= 0) player.alive = false
        if (infection.rounds <= 0) delete player.status.infection
      }
    }
  }

  playerPrompt(state: Record<string, any>, actor: Record<string, any>, player: Record<string, any>): string {
    const enemies = this.units(state, 'enemy').filter(unit => Number(unit.hp ?? 0) > 0)
    const enemyText = enemies.map(unit => `${unit.name} ${unit.hp}/${unit.max_hp} HP`).join('；') || '无'
    const clues: string[] = []
    for (const enemy of enemies) {
      for (const rule of this.ghostData(state, enemy).rules ?? []) {
        const evidence = state.shared.rule_evidence?.[`${enemy.unit_id}:${rule.id}`] ?? {}
        if (evidence.discovered || (player.discovered_rules ?? []).includes(rule.id)) clues.push(`已知规律：${rule.description}`)
        else {
          const clueList: string[] = rule.clues ?? []
          const index = Number(evidence.clue_index ?? 0)
          if (index < clueList.length) clues.push(`待调查线索：${clueList[index]}`)
        }
      }
    }
    const clueText = clues.length ? clues.join('\n') : '尚无规律线索。'
    const recoveryText = actor.deadlocked ? '已死机' : `${Number(actor.recovery ?? 0)}/100`
    return `轮到【${actor.name}】（忠诚度 ${Math.round(Number(actor.loyalty ?? 0))}，复苏 ${recoveryText}）。你 HP ${player.hp}/${player.max_hp}、SAN ${player.san}/${player.max_san}；敌方：${enemyText}。\n${clueText}\n可攻击、使用技能、观察、用道具、捕获、护主或跳过；复苏 ≥70 可尝试 \`/鬼域 死机 <鬼名>\`。`
  }

  unitCanAct(unit: any, battle: Record<string, any>, state?: Record<string, any>): boolean {
    if (!unit || Number(unit.hp ?? 0) <= 0 || unit.captured || unit.rebelled) return false
    if (unit.side === 'friendly' && state) {
      const owner = state.players?.[unit.owner_profile_id] ?? {}
      if (Number(owner.hp ?? 0) <= 0 || owner.alive === false) return false
    }
    return !(unit.side === 'friendly' && Number(unit.captured_round ?? 0) === Number(battle.round))
  }

  tickStatus(unit: Record<string, any>): void {
    const status = (unit.status ??= {})
    if (Number(status.illuminated ?? 0) > 0) {
      status.illuminated -= 1
      if (status.illuminated <= 0) {
        delete status.illuminated
        delete status.damage_taken_multiplier
      }
    }
  }

  target(state: Record<string, any>, targetId: string, side: string): Record<string, any> | null {
    return (state.ghost_units ?? []).find((unit: any) => unit.unit_id === targetId && unit.side === side && Number(unit.hp ?? 0) > 0) ?? null
  }

  unit(state: Record<string, any>, unitId: string): Record<string, any> | null {
    return (state.ghost_units ?? []).find((unit: any) => unit.unit_id === unitId) ?? null
  }

  units(state: Record<string, any>, side?: string): any[] {
    return (state.ghost_units ?? []).filter((unit: any) => !side || unit.side === side)
  }

  ghostData(state: Record<string, any>, unit: Record<string, any>): Record<string, any> {
    const entry = this.registry.get('ghosts', unit.ghost_id, state.pack_id, state.pack_version)
    if (!entry) throw new Error(`ghost ${unit.ghost_id} is missing from pinned content`)
    const overrides = unit.behavior_overrides ?? {}
    if (!Object.keys(overrides).length) return entry.data
    return { ...entry.data, behavior: { ...(entry.data.behavior ?? {}), ...overrides } }
  }

  terminal(state: Record<string, any>): string | null {
    return ['dead', 'retreated'].includes(state.phase) ? 'ended' : null
  }

  prevalidate(state: Record<string, any>, profileId: string, actor: Record<string, any>, action: Record<string, any>): string {
    const kind = String(action.type ?? '')
    if (['guard', 'escort_retreat', 'skip', 'retreat'].includes(kind)) return ''
    if (['attack', 'skill', 'capture'].includes(kind) && !this.target(state, String(action.target_id ?? ''), 'enemy')) return '目标无效或已不在战斗中。'
    if (kind === 'skill') {
      const data = this.ghostData(state, actor)
      const skill = (data.skills ?? []).find((item: any) => item.id === action.skill_id)
      if (!skill) return '这只鬼没有该技能。'
      if ((skill.type ?? 'attack') !== 'attack') return '该技能类型尚未配置处理器。'
      if (Number(actor.cooldowns?.[skill.id] ?? 0) > 0) return '技能仍在冷却中。'
    }
    if (kind === 'observe') {
      const target = this.target(state, String(action.target_id ?? ''), 'enemy')
      if (!target) return '观察目标无效。'
      const rules = this.ghostData(state, target).rules ?? []
      if (!rules.some((rule: any) => !action.rule_id || rule.id === action.rule_id)) return '目标没有可观察的规律。'
    }
    if (kind === 'capture') {
      const player = state.players[profileId]
      const target = this.target(state, String(action.target_id ?? ''), 'enemy')
      if (!target) return '捕获目标无效。'
      const data = this.ghostData(state, target)
      const itemId = String(action.item_id ?? '')
      let bonus = 0
      if (itemId) {
        if (Number(player.inventory?.[itemId] ?? 0) <= 0) return `背包中没有 ${itemId}。`
        const item = this.registry.get('items', itemId, state.pack_id, state.pack_version)
        const effect = item?.data.effects?.find((entry: any) => entry.type === 'capture_bonus')
        if (!effect) return '该道具不能用于捕获。'
        bonus = Number(effect.amount ?? 0)
      }
      const count = (player.ghost_unit_ids ?? []).filter((unitId: string) => {
        const unit = this.unit(state, unitId)
        return unit && unit.side === 'friendly' && !unit.rebelled
      }).length
      if (count >= MAX_GHOST_SLOTS) return '驭鬼槽已满；未消耗行动或封印道具。'
      if (captureProbability(data, Number(target.hp), Number(target.max_hp), bonus, count, MAX_GHOST_SLOTS) === null) return '目标尚未达到可捕获 HP 门槛；未消耗行动或封印道具。'
    }
    if (kind === 'item') {
      const player = state.players[profileId]
      const itemId = String(action.item_id ?? '')
      if (Number(player.inventory?.[itemId] ?? 0) <= 0) return `背包中没有 ${itemId}。`
      const entry = this.registry.get('items', itemId, state.pack_id, state.pack_version)
      if (!entry) return '道具内容不存在。'
      if ((entry.data.effects ?? []).some((effect: any) => effect.type === 'capture_bonus')) return '封印道具请用 `/鬼域 捕获 <目标> <道具>`。'
      const targetId = String(action.target_id ?? 'player')
      const target = ['', 'player'].includes(targetId) ? player : this.unit(state, targetId)
      if (!target) return '道具目标无效。'
      const required = target === player ? 'player' : target.side === 'friendly' ? 'controlled_ghost' : 'ghost'
      if (!(entry.data.target_types ?? []).includes(required)) return '该道具不能用于这个目标。'
      const supported = new Set(['heal', 'san_change', 'loyalty_change', 'illuminate', 'apply_status', 'damage'])
      if ((entry.data.effects ?? []).some((effect: any) => !supported.has(effect.type))) return '道具包含尚未支持的效果；未消耗行动或道具。'
    }
    if (!['attack', 'skill', 'observe', 'item', 'capture', 'guard', 'escort_retreat', 'skip', 'retreat'].includes(kind)) return '未知战斗动作。'
    return ''
  }
}
