/** 单人副本：开局、探索、战斗、结算。 */

import type { ContentRegistry } from '../content/registry.ts'
import type { ActionResult, ButtonSpec, GameResponse, Identity } from '../core/models.ts'
import { response } from '../core/models.ts'
import { BattleEngine } from '../engine/battle.ts'
import {
  difficultyIsUnlocked,
  encounterRefsForDifficulty,
  extraEncountersForDifficulty,
  settleProfile,
  type Settlement
} from '../engine/campaign.ts'
import { consume as consumeAction } from '../engine/daily.ts'
import { buildSoloRunState, captureProbability, recruitOnce, type RunProfile } from '../engine/ghost-control.ts'
import {
  applyDeadlock,
  conflictStrength,
  deadlockBlockers,
  deadlockChance,
  essenceOf,
  markDeadlockFailure
} from '../engine/recovery.ts'
import { drawFloat } from '../engine/randomness.ts'
import {
  grantGhostClue,
  puzzleButtons,
  renderPuzzle,
  resolvePuzzleChoice,
  startPuzzleEncounter
} from '../engine/puzzle.ts'
import {
  effectivePuzzleSpec,
  maybeStartSituation,
  nodeCluesForRun,
  renderSituation,
  resolveSituationChoice,
  rollDomainVariant,
  variantBehaviorOverrides,
  variantIntroBanner
} from '../engine/variant.ts'
import { initPressure, isPressureOver, pressureBar, pressureLine, applyPressureCollapse, tickPressure } from '../engine/pressure.ts'
import { stateReactionLine } from '../engine/voice.ts'
import {
  applyDialogueChoice,
  dialogueView,
  missingObjectives,
  triggerLocationEvents
} from '../engine/story.ts'
import type { GameRepository } from '../storage/repository.ts'

export class SoloRunService {
  readonly engine: BattleEngine
  private readonly repository: GameRepository
  private readonly registry: ContentRegistry
  private readonly maxGhostSlots: number

  constructor(repository: GameRepository, registry: ContentRegistry, maxGhostSlots = 2) {
    this.repository = repository
    this.registry = registry
    this.maxGhostSlots = maxGhostSlots
    this.engine = new BattleEngine(registry)
  }

  recruit(identity: Identity): ActionResult {
    const domain = this.registry.findDomain('七中学校')
    if (!domain) return { ok: false, message: '七中学校内容尚未加载，暂时无法完成总部招募。' }
    const manifest = this.registry.getManifest(domain.packId, domain.version)
    if (!manifest) return { ok: false, message: '总部起始驭鬼配置缺失，请管理员检查内容包。' }

    return this.repository.transaction(db => {
      const [profile, created] = this.repository.ensureProfileIn(db, identity)
      const payload = { ...profile.payload }
      let ghostId: string | null
      try {
        ghostId = recruitOnce(payload, manifest)
      } catch (error) {
        return { ok: false, message: `总部起始驭鬼配置无效：${error instanceof Error ? error.message : error}` }
      }
      if (!ghostId || !this.registry.get('ghosts', ghostId, domain.packId, domain.version)) {
        return { ok: false, message: '起始驭鬼未注册到当前内容版本。' }
      }
      payload.starter_pack_id = domain.packId
      payload.starter_pack_version = domain.version
      payload.max_ghost_slots ??= this.maxGhostSlots
      payload.lifespan_days ??= 90
      payload.lifespan_started_at ??= Date.now() / 1000
      this.repository.saveProfilePayloadIn(db, profile.profile_id, payload)
      const name = this.ghostName(domain.packId, domain.version, ghostId)
      return created
        ? { ok: true, message: `总部档案已建立，随机配发初始驭鬼【${name}】。\n七中学校委托补给将在开局时发放。` }
        : { ok: true, message: `总部档案已保存；你的初始驭鬼是【${name}】，不会因重复招募而重抽。` }
    })
  }

  create(identity: Identity, domainId: string, packId: string, version: string, difficulty = 'normal'): ActionResult {
    return this.repository.transaction(db => {
      const active = this.repository.activeRunIn(db, identity)
      if (active) return { ok: false, message: '你已有进行中的副本；请回原群继续或先结束当前副本。' }
      const [profile] = this.repository.ensureProfileIn(db, identity)
      const payload = { ...profile.payload }
      if (!(payload.owned_ghost_ids ?? []).length) return { ok: false, message: '请先发送 `/鬼域 开始` 接受总部招募并获得初始驭鬼。' }
      const domainEntry = this.registry.get('domains', domainId, packId, version)
      if (!domainEntry) return { ok: false, message: '副本内容版本不存在。' }
      const starterId = String(payload.starter_ghost_id ?? payload.owned_ghost_ids[0])
      if (!this.registry.get('ghosts', starterId, packId, version)) return { ok: false, message: '你的初始驭鬼不在当前内容版本，无法开启该委托。' }
      payload.starter_ghost_id = starterId
      payload.max_ghost_slots ??= this.maxGhostSlots
      payload.lifespan_days ??= 90
      payload.lifespan_started_at ??= Date.now() / 1000
      this.repository.saveProfilePayloadIn(db, profile.profile_id, payload)
      if (!difficultyIsUnlocked(payload, domainEntry.data, difficulty)) return { ok: false, message: `委托难度 \`${difficulty}\` 尚未解锁。` }
      let state: Record<string, any>
      try {
        const runProfile: RunProfile = {
          profile_id: profile.profile_id,
          user_id: profile.user_id,
          pack_id: packId,
          pack_version: version,
          payload
        }
        state = buildSoloRunState(
          runProfile,
          domainEntry.data,
          this.registry,
          difficulty
        )
        initPressure(state)
        rollDomainVariant(domainEntry.data, state)
      } catch (error) {
        return { ok: false, message: `无法建立副本：${error instanceof Error ? error.message : error}` }
      }
      const run = this.repository.createRunIn(db, identity, profile.profile_id, 'solo', domainId, packId, version, 'active', state)
      const banner = variantIntroBanner(state)
      const opening = [
        `副本已建立（编号 ${run.invite_code}｜${domainEntry.data.name ?? domainId}）。`,
        banner,
        pressureBar(state),
        '你从入口踏入现场，发送 `/鬼域 调查` 搜集规律线索，或 `/鬼域 前进` 向深处推进。'
      ].filter(Boolean).join('\n')
      return { ok: true, message: opening, payload: { run_id: run.run_id } }
    })
  }

  performTextAction(identity: Identity, action: Record<string, any>): GameResponse {
    const run = this.repository.getActiveRun(identity)
    if (!run) return response('你当前没有进行中的单人副本。')
    if (run.adapter_id !== identity.botId || run.group_id !== identity.groupId) return response(`请回副本发起群继续：群号 ${run.group_id}。`)
    if (run.kind !== 'solo') return response('当前不是单人副本。')
    const key = `${identity.botId}:${identity.userId}:${identity.groupId}:${identity.messageId || crypto.randomUUID()}`
    const actionId = hash(key)
    this.repository.issueAction(identity, 'solo_action', { run_id: run.run_id, expected_version: run.version, action }, 900, actionId)
    return this.performAction(identity, actionId)
  }

  performAction(identity: Identity, actionId: string): GameResponse {
    const result = this.repository.performAction(identity, actionId, 'solo_action', (db, payload) => this.applyAction(db, identity, payload))
    const suffix = result.replayed ? '（此操作已处理，未重复结算。）' : ''
    return this.responseAfterAction(identity, result.message + suffix)
  }

  private applyAction(db: any, identity: Identity, payload: Record<string, any>): ActionResult {
    const run = this.repository.runSnapshotIn(db, String(payload.run_id ?? ''))
    const profile = this.repository.profileIn(db, identity)
    if (!run || !profile) return { ok: false, message: '副本或个人档案不存在。' }
    if (run.adapter_id !== identity.botId || run.group_id !== identity.groupId) return { ok: false, message: '只能在副本发起群操作。' }
    if (run.version !== payload.expected_version) return { ok: false, message: '副本状态已变化，请重新查看后再操作。' }
    if (run.kind !== 'solo' || run.leader_profile_id !== profile.profile_id) return { ok: false, message: '只有本局单人副本所有者可以操作。' }
    if (run.status !== 'active') return { ok: false, message: '副本已经结束。' }

    const state = run.state
    const campaignPayload = { ...profile.payload }
    const action = this.resolveAction(state, profile.profile_id, { ...(payload.action ?? {}) })
    const kind = action.type

    // 突发异象卡（situation）不消耗每日行动配额
    const isFreeSituation = state.phase === 'situation' && kind === 'choice_card'
    if (!isFreeSituation) {
      const owned = (state.ghost_units ?? []).filter((unit: any) => unit.side === 'friendly' && unit.owner_profile_id === profile.profile_id && !unit.rebelled)
      const allDeadlocked = owned.length > 0 && owned.every((unit: any) => unit.deadlocked)
      const [allowed, dailyMessage] = consumeAction(campaignPayload, owned.length, allDeadlocked)
      if (!allowed) return { ok: false, message: dailyMessage }
    }

    let ok = false
    let message = ''
    let terminal: string | null = null

    if (state.phase === 'situation') {
      if (kind !== 'choice_card') {
        return { ok: false, message: `当前正处于突发异象抉择中，请先发送 \`/鬼域 抉择 <序号>\` 处理眼前状况。\n${renderSituation(state, id => this.itemName(run.pack_id, run.pack_version, id))}` }
      }
      ;[ok, message] = resolveSituationChoice(
        state,
        profile.profile_id,
        String(action.choice ?? ''),
        () => grantGhostClue(this.primaryDomainGhost(run, state), state),
        id => this.itemName(run.pack_id, run.pack_version, id)
      )
      if (ok && state.players?.[profile.profile_id]?.alive === false) {
        state.phase = 'dead'
        terminal = 'dead'
        message += '\n\n💀 你的伤势已致命，本局结束。'
      }
    } else if (state.phase === 'puzzle') {
      if (kind === 'choice_card') {
        ;[ok, message, terminal] = this.handlePuzzleChoice(state, run, profile.profile_id, String(action.choice ?? ''))
        if (ok) this.countSoloAction(state, profile.profile_id)
      } else if (['attack', 'skill', 'observe', 'capture', 'guard', 'skip', 'escort_retreat'].includes(kind)) {
        // 直接发送战斗指令自动转入正面强攻
        ;[ok, message, terminal] = this.handlePuzzleChoice(state, run, profile.profile_id, '强攻')
        if (ok) this.countSoloAction(state, profile.profile_id)
      } else {
        return { ok: false, message: '当前正处于灵异规律遭遇中，请发送 `/鬼域 抉择 <序号>` 破局，或 `/鬼域 抉择 强攻` 正面交战。' }
      }
    } else if (kind === 'choice_card') {
      return { ok: false, message: '当前没有待抉择的灵异遭遇或突发异象。' }
    } else if (kind === 'deadlock') {
      ;[ok, message] = this.deadlock(state, run, profile.profile_id, String(action.target ?? ''))
    } else if (kind === 'forward') {
      ;[ok, message] = this.forward(state, run)
    } else if (kind === 'extract') {
      ;[ok, message, terminal] = this.extract(state, profile.profile_id)
    } else if (kind === 'investigate' && state.phase === 'explore') {
      ;[ok, message] = this.investigate(state)
      if (ok) this.countSoloAction(state, profile.profile_id)
    } else if (kind === 'story_choice' && state.phase === 'explore') {
      const character = this.registry.get('characters', String(action.character_id ?? ''), run.pack_id, run.pack_version)
      if (!character) return { ok: false, message: '剧情人物不存在于本局固定内容版本。' }
      if (character.data.location_ref !== this.currentLocation(state)) return { ok: false, message: '该人物当前不在此地点。' }
      ;[ok, message] = applyDialogueChoice(character.data, state, profile.profile_id, String(action.choice_id ?? ''))
      if (ok) this.countSoloAction(state, profile.profile_id)
    } else if (kind === 'retreat' && state.phase !== 'battle') {
      state.phase = 'retreated'
      ok = true
      message = '你选择从当前地点撤离；成功撤离会保留本局捕获。'
      terminal = 'ended'
    } else {
      ;[ok, message, terminal] = this.engine.act(state, profile.profile_id, action)
    }
    if (!ok) return { ok: false, message }

    // 不可抵消的世界压力到顶判定
    if (state.phase !== 'dead' && state.phase !== 'extracted' && state.phase !== 'retreated' && isPressureOver(state)) {
      const collapseText = applyPressureCollapse(state)
      message = `${message}\n\n${collapseText}`
      terminal = 'dead'
    }

    const outcome = this.outcome(state, terminal)
    let settlement: Settlement | null = null
    if (outcome) {
      const domain = this.registry.get('domains', run.domain_id, run.pack_id, run.pack_version)
      if (domain) {
        settlement = settleProfile(campaignPayload, state, profile.profile_id, domain.data, outcome, run.run_id, true)
        message += this.progressText(settlement)
      }
    } else {
      const playerState = state.players?.[profile.profile_id] ?? {}
      const journal: string[] = (campaignPayload.discovered_rules ??= [])
      for (const ruleId of playerState.discovered_rules ?? []) if (!journal.includes(ruleId)) journal.push(ruleId)
    }
    this.repository.saveProfilePayloadIn(db, profile.profile_id, campaignPayload)
    const ended = outcome !== null
    this.repository.saveRunStateIn(db, run.run_id, run.version, state, ended ? 'ended' : undefined)
    if (ended) db.prepare('UPDATE run_members SET is_active = 0 WHERE run_id = ?').run(run.run_id)
    return { ok: true, message, payload: { terminal: outcome ?? '' } }
  }

  private resolveAction(state: Record<string, any>, profileId: string, action: Record<string, any>): Record<string, any> {
    const player = state.players?.[profileId] ?? {}
    if (action.slot !== undefined) {
      const index = Number(action.slot) - 1
      action.unit_id = (player.ghost_unit_ids ?? [])[index] ?? 'invalid-slot'
      delete action.slot
    }
    const type = action.type
    if (['attack', 'skill', 'observe', 'capture'].includes(type) && !action.target_id) {
      const label = String(action.target ?? '')
      delete action.target
      const enemies = (state.ghost_units ?? []).filter((unit: any) => unit.side === 'enemy' && Number(unit.hp ?? 0) > 0)
      if (label) {
        const entry = this.registry.findEntry('ghosts', label, state.pack_id, state.pack_version)
        const ghostId = entry ? entry.data.id : label.toLowerCase()
        const found = enemies.find((unit: any) => String(unit.ghost_id).toLowerCase() === String(ghostId).toLowerCase() || String(unit.name).toLowerCase() === label.toLowerCase())
        action.target_id = found?.unit_id ?? ''
      } else action.target_id = enemies[0]?.unit_id ?? ''
    }
    if (['item', 'capture'].includes(type)) {
      const itemLabel = String(action.item_id ?? '')
      const itemEntry = this.registry.findEntry('items', itemLabel, state.pack_id, state.pack_version)
      if (itemEntry) action.item_id = itemEntry.data.id
      const targetLabel = type === 'item' ? String(action.target ?? '') : ''
      if (targetLabel && targetLabel.toLowerCase() !== 'player') {
        const ghost = this.registry.findEntry('ghosts', targetLabel, state.pack_id, state.pack_version)
        const wanted = ghost ? ghost.data.id : targetLabel.toLowerCase()
        const found = (state.ghost_units ?? []).find((unit: any) => Number(unit.hp ?? 0) > 0 && (String(unit.ghost_id ?? '').toLowerCase() === String(wanted).toLowerCase() || String(unit.name ?? '').toLowerCase() === targetLabel.toLowerCase()))
        action.target_id = found?.unit_id ?? 'invalid-target'
      } else if (!targetLabel) action.target_id = 'player'
    }
    if (type === 'skill' && action.unit_id) {
      const actor = this.unit(state, action.unit_id)
      const label = String(action.skill_id ?? '')
      if (actor) {
        const data = this.registry.get('ghosts', actor.ghost_id, state.pack_id, state.pack_version)
        if (data) {
          const skills: any[] = data.data.skills ?? []
          const skill = skills.find(item => String(item.id).toLowerCase() === label.toLowerCase() || String(item.name).toLowerCase() === label.toLowerCase()) ?? (!label ? skills[0] : undefined)
          if (skill) action.skill_id = skill.id
        }
      }
    }
    return action
  }

  private forward(state: Record<string, any>, run: Record<string, any>): [boolean, string] {
    if (state.phase !== 'explore') return [false, '只有探索阶段可以继续前进。']
    const domain = this.registry.get('domains', run.domain_id, run.pack_id, run.pack_version)
    if (!domain) return [false, '当前副本内容版本无法读取。']
    const nodes: any[] = domain.data.nodes ?? []
    const next = Number(state.route.node_index) + 1
    if (next >= nodes.length) return [false, '前方已无可前进地点，请选择撤离或结束副本。']
    state.route.node_index = next
    const node = nodes[next]
    state.shared.environment = { ...(node.environment ?? {}) }
    tickPressure(state, 3, `forward:${node.id}`)
    const storyText = triggerLocationEvents(this.stories(run), state, run.leader_profile_id, node.id).join('\n')
    const encounters = [...(domain.data.encounters ?? []), ...extraEncountersForDifficulty(domain.data, state.difficulty ?? 'normal')]
    for (const encounter of encounters) {
      if (encounter.location_ref !== node.id) continue
      const refs = this.withVariantRefs(domain.data, state, encounterRefsForDifficulty(domain.data, encounter, state.difficulty ?? 'normal', 'solo'))
      const primary = this.registry.get('ghosts', String(refs[0]?.ghost_ref ?? ''), run.pack_id, run.pack_version)
      const puzzleSpec = effectivePuzzleSpec(domain.data, encounter, primary?.data ?? null, state)
      if (puzzleSpec) {
        startPuzzleEncounter(state, encounter, refs, primary?.data ?? null, puzzleSpec, run.leader_profile_id)
        const header = `你来到【${node.name ?? node.id}】，灵异遭遇爆发——这一次，先别急着硬拼。`
        return [true, [storyText, header].filter(Boolean).join('\n')]
      }
      const battleText = this.engine.startEncounter(state, encounter.id, refs)
      return [true, [storyText, `你来到【${node.name ?? node.id}】，灵异事件突然爆发！`, battleText].filter(Boolean).join('\n')]
    }
    if (next === nodes.length - 1) {
      state.phase = 'extraction'
      return [true, [storyText, `你抵达【${node.name ?? node.id}】，可以发送 \`/鬼域 撤离\`。`].filter(Boolean).join('\n')]
    }
    const situationCard = maybeStartSituation(domain.data, node.id, state, run.leader_profile_id)
    if (situationCard) {
      return [true, [storyText, `你前进到【${node.name ?? node.id}】，现场出现异样——`].filter(Boolean).join('\n')]
    }
    return [true, [storyText, `你前进到【${node.name ?? node.id}】。环境：${(node.tags ?? []).join(', ') || '普通'}。`].filter(Boolean).join('\n')]
  }

  private investigate(state: Record<string, any>): [boolean, string] {
    const domain = this.registry.get('domains', state.domain_id, state.pack_id, state.pack_version)
    if (!domain) return [false, '当前副本内容版本无法读取。']
    const nodes: any[] = domain.data.nodes ?? []
    const index = Number(state.route.node_index ?? 0)
    const node = nodes[index]
    if (!node) return [false, '当前地点不存在。']
    const clues: string[] = nodeCluesForRun(domain.data, node, state)
    state.shared.exploration_evidence ??= {}
    const evidence = (state.shared.exploration_evidence[node.id] ??= { clue_index: 0 })
    const cursor = Number(evidence.clue_index ?? 0)
    const parts: string[] = [`调查【${node.name ?? node.id}】`]
    if (cursor < clues.length) {
      const clue = clues[cursor]!
      evidence.clue_index = cursor + 1
      ;(state.shared.clues_found ??= []).push({ node_id: node.id, text: clue })
      state.shared.counters ??= {}
      state.shared.counters.clues_found = Number(state.shared.counters.clues_found ?? 0) + 1
      parts.push(clue)
    }
    // 每次调查同时推进遭遇鬼的专属规律线索（线索不足时也被生路卡住的反馈闭环）
    const ghost = this.primaryDomainGhost({ domain_id: state.domain_id, pack_id: state.pack_id, pack_version: state.pack_version }, state)
    const ghostClue = ghost ? grantGhostClue(ghost, state) : null
    if (ghostClue) parts.push(ghostClue)
    if (parts.length === 1) return [false, '这个地点暂时没有新的线索。']
    return [true, parts.join('：')]
  }

  private extract(state: Record<string, any>, profileId: string): [boolean, string, string | null] {
    if (state.phase !== 'extraction') return [false, '只有到达出口后才能安全撤离。', null]
    const domain = this.registry.get('domains', state.domain_id, state.pack_id, state.pack_version)
    if (!domain) return [false, '当前副本内容版本无法读取。', null]
    const missing = missingObjectives(domain.data, state, profileId)
    if (missing.length) {
      const names = new Map((domain.data.goals ?? []).map((goal: any) => [goal.id, goal.description ?? goal.id]))
      return [false, `撤离条件尚未完成：${missing.map(id => names.get(id) ?? id).join('；')}`, null]
    }
    state.phase = 'extracted'
    return [true, `你成功撤离。本局捕获 ${(state.captured_ghost_ids ?? []).length} 只鬼将按结算规则入档。`, 'extracted']
  }

  private stories(run: Record<string, any>): any[] {
    return this.registry.listEntries('stories', run.pack_id, run.pack_version).map(entry => entry.data)
  }

  private currentLocation(state: Record<string, any>): string {
    const nodes: string[] = state.route?.node_ids ?? []
    const index = Number(state.route?.node_index ?? -1)
    return index >= 0 && index < nodes.length ? String(nodes[index]) : ''
  }

  dialogueResponse(identity: Identity, characterName: string): GameResponse {
    const run = this.repository.getActiveRun(identity)
    const profile = this.repository.getProfile(identity)
    if (!run || !profile || run.kind !== 'solo') return response('当前没有可交谈的单人副本。')
    if (run.adapter_id !== identity.botId || run.group_id !== identity.groupId) return response(`请回副本发起群继续：群号 ${run.group_id}。`)
    if (run.state.phase !== 'explore') return response('只有探索阶段可以与剧情人物交谈。')
    const character = this.registry.findEntry('characters', characterName, run.pack_id, run.pack_version)
    if (!character) return response('当前地点没有这个剧情人物。')
    const [text, choices] = dialogueView(character.data, run.state, profile.profile_id, this.currentLocation(run.state))
    const buttons = choices.slice(0, 5).map((choice: any) => ({
      label: String(choice.label),
      command: `/鬼域 选择 ${character.data.id} ${choice.id}`
    }))
    const fallback = choices.length ? `\n文字指令：\`/鬼域 选择 ${character.data.id} <选项ID>\`。` : ''
    return response(text + fallback, buttons)
  }

  responseAfterAction(identity: Identity, message: string): GameResponse {
    const run = this.repository.getActiveRun(identity)
    if (!run || run.adapter_id !== identity.botId || run.group_id !== identity.groupId || run.kind !== 'solo') return response(message)
    const state = run.state
    if (state.phase === 'battle') return this.battleResponse(identity, run, message)
    if (state.phase === 'puzzle') {
      const ghost = this.registry.get('ghosts', String(state.puzzle?.entity_ref ?? ''), run.pack_id, run.pack_version)
      return response(
        `${message}\n\n${renderPuzzle(state, run.leader_profile_id, ghost?.data ?? null, id => this.itemName(run.pack_id, run.pack_version, id))}`,
        puzzleButtons(state)
      )
    }
    if (state.phase === 'situation') {
      return response(
        `${message}\n\n${renderSituation(state, id => this.itemName(run.pack_id, run.pack_version, id))}`,
        (state.situation?.options ?? []).slice(0, 5).map((opt: any, idx: number) => ({
          label: `${idx + 1}. ${String(opt.label).slice(0, 10)}`,
          command: `/鬼域 抉择 ${idx + 1}`
        }))
      )
    }
    if (state.phase === 'extraction') {
      return response(message + '\n撤离会将本局成功捕获的鬼写入个人队伍。', [{ label: '安全撤离', command: '/鬼域 撤离' }])
    }
    if (state.phase === 'explore' || state.phase === 'dead' || state.phase === 'extracted' || state.phase === 'retreated') {
      if (state.phase === 'explore') {
        const reaction = stateReactionLine(state, run.leader_profile_id)
        const atmosphere = pressureLine(state)
        const suffix = [reaction, atmosphere, pressureBar(state)].filter(Boolean).join('\n')
        if (suffix) {
          const buttons: ButtonSpec[] = [
            { label: '继续前进', command: '/鬼域 前进' },
            { label: '调查地点', command: '/鬼域 调查' }
          ]
          return response(`${message}\n${suffix}`, buttons)
        }
      }
      return response(message)
    }
    return response(message)
  }

  private handlePuzzleChoice(
    state: Record<string, any>,
    run: Record<string, any>,
    profileId: string,
    choice: string
  ): [boolean, string, string | null] {
    const ghost = this.registry.get('ghosts', String(state.puzzle?.entity_ref ?? ''), run.pack_id, run.pack_version)
    const nodes: any[] = this.registry.get('domains', run.domain_id, run.pack_id, run.pack_version)?.data.nodes ?? []
    const isFinalNode = Number(state.route.node_index ?? 0) === nodes.length - 1
    const result = resolvePuzzleChoice(
      state,
      profileId,
      choice,
      ghost?.data ?? null,
      isFinalNode,
      id => this.itemName(run.pack_id, run.pack_version, id)
    )
    if (result.fight) {
      // 正面强攻：清空谜题状态,回落到 explore 再启动原版回合制战斗
      const puzzle = state.puzzle
      state.puzzle = null
      state.phase = 'explore'
      const domain = this.registry.get('domains', run.domain_id, run.pack_id, run.pack_version)
      const encounters = domain ? [...(domain.data.encounters ?? []), ...extraEncountersForDifficulty(domain.data, state.difficulty ?? 'normal')] : []
      const encounter = encounters.find((item: any) => item.id === puzzle?.encounter_id) ?? encounters.find((item: any) => item.location_ref === this.currentLocation(state))
      if (!encounter) return [false, '找不到该遭遇的战斗配置。', null]
      const refs = encounterRefsForDifficulty(domain!.data, encounter, state.difficulty ?? 'normal', 'solo')
      const battleText = this.engine.startEncounter(state, encounter.id, refs)
      return [true, `你选择正面强攻。\n${battleText}`, null]
    }
    return [result.ok, result.message, result.terminal]
  }

  primaryDomainGhost(run: Record<string, any>, state?: Record<string, any>): Record<string, any> | null {
    const domain = this.registry.get('domains', String(run.domain_id ?? ''), String(run.pack_id ?? ''), String(run.pack_version ?? ''))
    if (!domain) return null
    const runState = state ?? (run as any).state
    const encounters: any[] = domain.data.encounters ?? []
    const resolved: string[] = runState?.shared?.resolved_encounters ?? []
    for (const encounter of encounters) {
      if (resolved.includes(String(encounter.id))) continue
      const ghost = this.registry.get('ghosts', String(encounter.enemy_refs?.[0]?.ghost_ref ?? ''), run.pack_id, run.pack_version)
      if (ghost && ghost.data.puzzle) return ghost.data
    }
    return null
  }

  private withVariantRefs(domain: Record<string, any>, state: Record<string, any>, refs: any[]): any[] {
    return refs.map(ref => {
      const override = variantBehaviorOverrides(domain, String(ref.ghost_ref ?? ''), state)
      if (!Object.keys(override).length) return ref
      return { ...ref, behavior_overrides: { ...(ref.behavior_overrides ?? {}), ...override } }
    })
  }

  private itemName(packId: string, version: string, itemId: string): string {
    const entry = this.registry.get('items', itemId, packId, version)
    return String(entry?.data.name ?? itemId)
  }

  private battleResponse(identity: Identity, run: Record<string, any>, message: string): GameResponse {
    const state = run.state
    const battle = state.battle ?? {}
    const actorId = String(battle.current_actor_id ?? '')
    const buttons: ButtonSpec[] = []
    if (actorId === `player:${run.leader_profile_id}`) {
      const player = state.players[run.leader_profile_id]
      for (const [itemId, count] of Object.entries(player.inventory ?? {})) {
        if (Number(count) <= 0) continue
        const item = this.registry.get('items', itemId, run.pack_id, run.pack_version)
        if (item && (item.data.effects ?? []).some((effect: any) => effect.type === 'heal')) {
          buttons.push({ label: `使用${item.data.name}`, command: `/鬼域 使用 ${itemId}` })
          break
        }
      }
      buttons.push({ label: '尝试撤退', command: '/鬼域 撤退' })
      return response(message + '\n请选择一次绝境行动。', buttons)
    }
    const actor = this.unit(state, actorId)
    const enemies = (state.ghost_units ?? []).filter((unit: any) => unit.side === 'enemy' && Number(unit.hp ?? 0) > 0)
    if (!actor || !enemies.length) return response(message)
    const target = enemies[0]
    buttons.push({ label: `攻击${target.name}`, command: `/鬼域 指挥 1 攻击 ${target.name}` })
    const data = this.registry.get('ghosts', actor.ghost_id, run.pack_id, run.pack_version)
    const skills: any[] = data?.data.skills ?? []
    if (skills.length) buttons.push({ label: `技能：${skills[0].name}`, command: `/鬼域 指挥 1 技能 ${skills[0].id} ${target.name}` })
    buttons.push({ label: '观察规律', command: `/鬼域 观察 ${target.name}` })
    const player = state.players[run.leader_profile_id]
    if (data && captureProbability(data.data, Number(target.hp), Number(target.max_hp), 0, (player.ghost_unit_ids ?? []).length) !== null) {
      buttons.push({ label: '尝试捕获', command: `/鬼域 捕获 ${target.name}` })
    }
    buttons.push({ label: '防守并跳过', command: '/鬼域 跳过' })
    return response(message + '\n也可使用 `/鬼域 指挥 1 攻击 <鬼名>`、`观察`、`使用` 或 `捕获`。', buttons.slice(0, 5))
  }

  progressText(settlement: Settlement | null): string {
    if (!settlement || settlement.duplicate) return ''
    const lines: string[] = []
    for (const domainId of settlement.unlockedDomains) {
      const domain = this.registry.latestDomains().find(item => item.id === domainId)
      lines.push(`🔓 解锁新章节：【${domain?.name ?? domainId}】`)
    }
    if (settlement.ending) lines.push(`\n【${settlement.ending.title}】\n${settlement.ending.text}`)
    return lines.length ? `\n${lines.join('\n')}` : ''
  }

  abandonButton(identity: Identity): string {
    return '/鬼域 放弃 确认'
  }

  confirmAbandon(identity: Identity): ActionResult {
    return this.repository.transaction(db => {
      const run = this.repository.activeRunIn(db, identity)
      const profile = this.repository.profileIn(db, identity)
      if (!run || !profile) return { ok: false, message: '副本或个人档案不存在。' }
      if (run.adapter_id !== identity.botId || run.group_id !== identity.groupId) return { ok: false, message: '只能在发起副本的群聊中操作。' }
      if (run.kind !== 'solo' || run.leader_profile_id !== profile.profile_id) return { ok: false, message: '只有本局单人副本的所有者可以放弃。' }
      const campaignPayload = { ...profile.payload }
      const domain = this.registry.get('domains', run.domain_id, run.pack_id, run.pack_version)
      if (domain) {
        settleProfile(campaignPayload, run.state, profile.profile_id, domain.data, 'abandoned', run.run_id, true)
        this.repository.saveProfilePayloadIn(db, profile.profile_id, campaignPayload)
      }
      db.prepare("UPDATE runs SET status = 'abandoned', version = version + 1, updated_at = ? WHERE run_id = ?").run(Date.now() / 1000, run.run_id)
      db.prepare('UPDATE run_members SET is_active = 0 WHERE run_id = ?').run(run.run_id)
      return { ok: true, message: '已放弃本局；已发现规律写入图鉴，临时捕获与通关奖励不转入档案。' }
    })
  }

  battleStatusText(run: Record<string, any>): string {
    const state = run.state
    const battle = state.battle ?? {}
    const actorId = battle.current_actor_id
    const actor = actorId && !String(actorId).startsWith('player:') ? this.unit(state, String(actorId)) : null
    const player = state.players?.[run.leader_profile_id] ?? {}
    const enemies = (state.ghost_units ?? []).filter((unit: any) => unit.side === 'enemy' && Number(unit.hp ?? 0) > 0)
    const enemyText = enemies.map((unit: any) => `${unit.name} ${unit.hp}/${unit.max_hp} HP`).join('、') || '无'
    const turn = String(actorId).startsWith('player:') ? '绝境选择' : actor ? `轮到【${actor.name}】（忠诚度 ${Math.round(Number(actor.loyalty ?? 0))}）` : '战斗正在结算'
    const owned = (state.ghost_units ?? []).filter((unit: any) => unit.side === 'friendly' && unit.owner_profile_id === run.leader_profile_id)
    const top = owned.sort((a: any, b: any) => Number(b.recovery ?? 0) - Number(a.recovery ?? 0))[0]
    const recovery = top?.deadlocked ? '已死机' : `${Number(top?.recovery ?? 0)}/100`
    return `\n${turn}。你 HP ${player.hp ?? 0}/${player.max_hp ?? 0}、SAN ${player.san ?? 0}/${player.max_san ?? 0}、最高复苏 ${recovery}；敌方：${enemyText}。`
  }

  deadlock(state: Record<string, any>, run: Record<string, any>, profileId: string, target: string): [boolean, string] {
    const player = state.players[profileId]
    const owned = (state.ghost_units ?? []).filter((unit: any) => unit.side === 'friendly' && unit.owner_profile_id === profileId && !unit.rebelled && Number(unit.hp ?? 0) > 0)
    const needle = target.trim().toLowerCase()
    const unit = owned.find((item: any) => needle && (String(item.name).toLowerCase().includes(needle) || needle === String(item.ghost_id).toLowerCase()))
    if (!unit) return [false, '格式：`/鬼域 死机 <已驾驭的鬼名>`；必须先拥有这只鬼。']
    const enemies = (state.ghost_units ?? []).filter((item: any) => item.side === 'enemy' && Number(item.hp ?? 0) > 0)
    const candidates = [...owned.filter((item: any) => item !== unit), ...enemies]
    const behavior = this.ghostBehavior(state, unit)
    const scored = candidates.map((item: any) => [conflictStrength(essenceOf(String(unit.ghost_id), behavior), essenceOf(String(item.ghost_id), this.ghostBehavior(state, item))), item] as [number, any])
    scored.sort((a, b) => b[0] - a[0])
    const [conflict, partner] = scored[0] ?? [0, null]
    const reason = deadlockBlockers(unit, partner, conflict)
    if (reason) return [false, reason]
    if (Number(player.san ?? 0) < 20) return [false, 'SAN 不足 20，无法支撑一次死机尝试。']
    player.san = Number(player.san) - 20
    const chance = deadlockChance(Number(unit.recovery ?? 0), conflict, Number(player.san ?? 0))
    if (drawFloat(state.rng) < chance) {
      applyDeadlock(unit)
      let partnerText = ''
      if (partner.side === 'friendly') {
        applyDeadlock(partner)
        partnerText = `，${partner.name} 同时死机`
      } else {
        partner.hp = 0
        partner.deadlocked = true
        partnerText = `，${partner.name} 被死锁拖入沉寂`
      }
      state.deadlock_pairs = Number(state.deadlock_pairs ?? 0) + 1
      return [true, `【死机成功】${unit.name} 与 ${partner.name} 的规则互相咬死，双双停在原地${partnerText}。（成功率 ${Math.round(chance * 100)}%）从此刻起，它不再产生复苏。`]
    }
    markDeadlockFailure(unit)
    if (Number(unit.recovery ?? 0) >= 100) {
      player.hp = 0
      player.alive = false
      state.phase = 'dead'
      return [true, `死机失败，${unit.name} 彻底复苏并接管了你的身体。`]
    }
    return [true, `死机失败（成功率 ${Math.round(chance * 100)}%）。${unit.name} 的复苏升至 ${Number(unit.recovery ?? 0)}/100，忠诚度下降。`]
  }

  private ghostBehavior(state: Record<string, any>, unit: Record<string, any>): string {
    const entry = this.registry.get('ghosts', String(unit.ghost_id ?? ''), state.pack_id, state.pack_version)
    return String(entry?.data.behavior?.kind ?? 'brute')
  }

  private outcome(state: Record<string, any>, terminal: string | null): string | null {
    if (state.phase === 'extracted') return 'completed'
    if (state.phase === 'retreated') return 'retreated'
    if (state.phase === 'dead') return 'dead'
    return terminal === 'abandoned' ? 'abandoned' : null
  }

  private unit(state: Record<string, any>, unitId: string): Record<string, any> | null {
    return (state.ghost_units ?? []).find((unit: any) => unit.unit_id === unitId) ?? null
  }

  private countSoloAction(state: Record<string, any>, profileId: string): void {
    const player = state.players?.[profileId]
    if (player) player.actions_taken = Number(player.actions_taken ?? 0) + 1
  }

  private ghostName(packId: string, version: string, ghostId: string): string {
    const entry = this.registry.get('ghosts', ghostId, packId, version)
    return String(entry?.data.name ?? ghostId)
  }
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

import { createHash } from 'node:crypto'
