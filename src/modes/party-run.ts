/** 团队副本：大厅、轮换探索、共享战斗、逐人结算。 */

import type { ContentRegistry } from '../content/registry.ts'
import type { ActionResult, ButtonSpec, GameResponse, Identity } from '../core/models.ts'
import { response } from '../core/models.ts'
import { BattleEngine } from '../engine/battle.ts'
import { difficultyIsUnlocked, encounterRefsForDifficulty, extraEncountersForDifficulty, settleProfile } from '../engine/campaign.ts'
import { consume as consumeAction } from '../engine/daily.ts'
import { buildPartyRunState, completeExplorationAction, currentExplorer, eligibleSettlementProfiles } from '../engine/party.ts'
import type { RunProfile } from '../engine/ghost-control.ts'
import { applyDialogueChoice, dialogueView, missingObjectives, triggerLocationEvents } from '../engine/story.ts'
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
import { applyPressureCollapse, initPressure, isPressureOver, pressureBar, pressureLine, tickPressure } from '../engine/pressure.ts'
import { stateReactionLine } from '../engine/voice.ts'
import type { GameRepository } from '../storage/repository.ts'

export class PartyRunService {
  readonly engine: BattleEngine
  private readonly repository: GameRepository
  private readonly registry: ContentRegistry

  constructor(repository: GameRepository, registry: ContentRegistry) {
    this.repository = repository
    this.registry = registry
    this.engine = new BattleEngine(registry)
  }

  create(identity: Identity, domainId: string, packId: string, version: string, difficulty = 'normal'): ActionResult {
    return this.repository.transaction(db => {
      if (this.repository.activeRunIn(db, identity)) return { ok: false, message: '你已有进行中的副本；请先结束当前副本。' }
      const [profile] = this.repository.ensureProfileIn(db, identity)
      const domain = this.registry.get('domains', domainId, packId, version)
      if (!domain || !difficultyIsUnlocked(profile.payload, domain.data, difficulty)) return { ok: false, message: `团队委托难度 \`${difficulty}\` 尚未解锁或内容不存在。` }
      const run = this.repository.createRunIn(db, identity, profile.profile_id, 'party', domainId, packId, version, 'lobby', { difficulty, selected_ghosts: {} })
      return { ok: true, message: `团队大厅已建立，邀请码 ${run.invite_code}。队员在本群发送 \`/鬼域 加入 ${run.invite_code}\`，每人准备后由队长开始。`, payload: { run } }
    })
  }

  join(identity: Identity, inviteCode = ''): ActionResult {
    if (!this.repository.getProfile(identity)) return { ok: false, message: '请先发送 `/鬼域 开始` 完成总部建档，再加入团队副本。' }
    const lobbies = this.repository.findGroupLobbies(identity.groupId, identity.botId, inviteCode)
    if (!lobbies.length) return { ok: false, message: '本群没有匹配的邀请码的待组队大厅。' }
    if (!inviteCode && lobbies.length > 1) {
      return { ok: false, message: `本群有多个大厅，请指定邀请码：\`/鬼域 加入 <邀请码>\`（${lobbies.map(run => run.invite_code).join(', ')}）。` }
    }
    const run = lobbies[0]!
    return this.repository.transaction(db => {
      const current = this.repository.runSnapshotIn(db, run.run_id)
      const profile = this.repository.profileIn(db, identity)
      if (!current || !profile) return { ok: false, message: '团队大厅或个人档案不存在。' }
      if (current.adapter_id !== identity.botId || current.group_id !== identity.groupId) return { ok: false, message: '只能加入同一适配器、同一群聊中的团队大厅。' }
      if (current.version !== run.version || current.status !== 'lobby') return { ok: false, message: '团队大厅已变化或已开始，请重新查看。' }
      if (this.repository.activeRunIn(db, identity)) return { ok: false, message: '你已有进行中的副本，不能同时加入另一局。' }
      if (current.member_count >= 4) return { ok: false, message: '团队已满（最多 4 人）。' }
      db.prepare("INSERT INTO run_members(run_id, profile_id, adapter_id, user_id, role, is_ready, is_active, joined_at) VALUES (?, ?, ?, ?, 'member', 0, 1, ?)").run(current.run_id, profile.profile_id, identity.botId, identity.userId, Date.now() / 1000)
      db.prepare('UPDATE runs SET version = version + 1, updated_at = ? WHERE run_id = ?').run(Date.now() / 1000, current.run_id)
      const snapshot = this.repository.runSnapshotIn(db, current.run_id)
      if (!snapshot) return { ok: false, message: '团队大厅状态已变化，请重新查看。' }
      return { ok: true, message: `已加入团队（${snapshot.member_count}/4）。准备后发送 \`/鬼域 准备\`。`, payload: { run: snapshot } }
    })
  }

  ready(identity: Identity): ActionResult {
    return this.repository.transaction(db => {
      const run = this.repository.activeRunIn(db, identity)
      if (!run || run.kind !== 'party' || run.status !== 'lobby') return { ok: false, message: '你当前没有待准备的团队大厅。' }
      db.prepare('UPDATE run_members SET is_ready = 1 WHERE run_id = ? AND adapter_id = ? AND user_id = ? AND is_active = 1').run(run.run_id, identity.botId, identity.userId)
      db.prepare('UPDATE runs SET version = version + 1, updated_at = ? WHERE run_id = ?').run(Date.now() / 1000, run.run_id)
      const snapshot = this.repository.runSnapshotIn(db, run.run_id)
      if (!snapshot) return { ok: false, message: '团队大厅状态已变化，请重新查看。' }
      return { ok: true, message: `已准备（${snapshot.ready_count}/${snapshot.member_count}）。队长在全员准备后发送 \`/鬼域 开始任务\`。` }
    })
  }

  selectGhost(identity: Identity, ghostName: string): ActionResult {
    const run = this.repository.getActiveRun(identity)
    const profile = this.repository.getProfile(identity)
    if (!run || run.kind !== 'party' || run.status !== 'lobby' || !profile) return { ok: false, message: '只有待组队大厅中的队员可以选择出战驭鬼。' }
    const entry = this.registry.findEntry('ghosts', ghostName, run.pack_id, run.pack_version)
    if (!entry || !(profile.payload.owned_ghost_ids ?? []).includes(entry.data.id)) return { ok: false, message: '只能选择个人档案中已拥有、且属于当前内容版本的驭鬼。' }
    return this.repository.transaction(db => {
      const current = this.repository.runSnapshotIn(db, run.run_id)
      if (!current || current.status !== 'lobby') return { ok: false, message: '团队大厅已开始或已结束。' }
      const state = current.state ?? {}
      state.selected_ghosts ??= {}
      state.selected_ghosts[profile.profile_id] = entry.data.id
      db.prepare('UPDATE run_members SET is_ready = 0 WHERE run_id = ? AND profile_id = ?').run(current.run_id, profile.profile_id)
      this.repository.saveRunStateIn(db, current.run_id, current.version, state)
      return { ok: true, message: `已选择【${entry.data.name}】出战。准备后由队长开始。` }
    })
  }

  start(identity: Identity): ActionResult {
    return this.repository.transaction(db => {
      const run = this.repository.activeRunIn(db, identity)
      if (!run || run.kind !== 'party') return { ok: false, message: '你当前没有可开始的团队大厅。' }
      const profile = this.repository.profileIn(db, identity)
      if (!profile) return { ok: false, message: '个人档案不存在。' }
      if (run.status !== 'lobby') return { ok: false, message: '团队大厅已开始或已结束。' }
      if (run.leader_profile_id !== profile.profile_id) return { ok: false, message: '只有队长可以开始团队副本。' }
      if (run.member_count < 2 || run.member_count > 4) return { ok: false, message: '团队需要 2–4 名队员才能开始。' }
      if (run.ready_count !== run.member_count) return { ok: false, message: '请等待所有队员准备后再开始。' }
      const rows: any[] = db.prepare('SELECT p.* FROM run_members m JOIN profiles p ON p.profile_id = m.profile_id WHERE m.run_id = ? AND m.is_active = 1 ORDER BY m.joined_at, m.user_id').all(run.run_id)
      const profiles: RunProfile[] = []
      for (const row of rows) {
        const member = this.repository.profileIn(db, { botId: row.adapter_id, userId: row.user_id } as Identity)
        if (!member) return { ok: false, message: '有队员的个人档案不存在，无法开始副本。' }
        profiles.push({
          profile_id: member.profile_id,
          user_id: member.user_id,
          pack_id: run.pack_id,
          pack_version: run.pack_version,
          payload: member.payload
        })
      }
      const domain = this.registry.get('domains', run.domain_id, run.pack_id, run.pack_version)
      if (!domain) return { ok: false, message: '团队副本内容版本无法读取。' }
      const difficulty = String(run.state?.difficulty ?? 'normal')
      if (profiles.some(member => !difficultyIsUnlocked(member.payload, domain.data, difficulty))) return { ok: false, message: `所有队员都必须先解锁 \`${difficulty}\` 难度才能开始。` }
      let state: Record<string, any>
      try {
        state = buildPartyRunState(profiles, domain.data, this.registry, run.leader_profile_id, run.state?.selected_ghosts ?? {}, difficulty)
        initPressure(state)
        rollDomainVariant(domain.data, state)
      } catch (error) {
        return { ok: false, message: `团队副本无法启动：${error instanceof Error ? error.message : error}` }
      }
      this.repository.saveRunStateIn(db, run.run_id, run.version, state, 'active')
      const banner = variantIntroBanner(state)
      const intro = [
        '队员名单已锁定，团队副本启动。共享地点、现场线索与敌鬼状态，个人 HP、SAN、补给和驭鬼归各自队员。',
        banner,
        pressureBar(state)
      ].filter(Boolean).join('\n')
      return { ok: true, message: intro }
    })
  }

  performTextAction(identity: Identity, action: Record<string, any>): GameResponse {
    const run = this.repository.getActiveRun(identity)
    if (!run) return response('你当前没有进行中的团队副本。')
    if (run.kind !== 'party') return response('当前不是团队副本。')
    if (run.adapter_id !== identity.botId || run.group_id !== identity.groupId) return response(`请回副本发起群继续：群号 ${run.group_id}。`)
    const actionId = hash(`${identity.botId}:${identity.userId}:${identity.groupId}:${identity.messageId || crypto.randomUUID()}`)
    this.repository.issueAction(identity, 'party_action', { run_id: run.run_id, expected_version: run.version, action }, 900, actionId)
    return this.performAction(identity, actionId)
  }

  performAction(identity: Identity, actionId: string): GameResponse {
    const result = this.repository.performAction(identity, actionId, 'party_action', (db, payload) => this.applyAction(db, identity, payload))
    return this.responseAfterAction(identity, result.message + (result.replayed ? '（此操作已处理，未重复结算。）' : ''))
  }

  private applyAction(db: any, identity: Identity, payload: Record<string, any>): ActionResult {
    const run = this.repository.runSnapshotIn(db, String(payload.run_id ?? ''))
    const profile = this.repository.profileIn(db, identity)
    if (!run || !profile) return { ok: false, message: '团队副本或个人档案不存在。' }
    if (run.kind !== 'party' || run.adapter_id !== identity.botId || run.group_id !== identity.groupId) return { ok: false, message: '只能在发起副本的群操作。' }
    if (run.status !== 'active' || run.version !== payload.expected_version) return { ok: false, message: '团队副本状态已变化或已结束，请重新查看。' }
    if (!run.members.some((member: any) => member.profile_id === profile.profile_id)) return { ok: false, message: '你不是当前团队副本的有效成员。' }

    const state = run.state
    const action = { ...(payload.action ?? {}) }
    const kind = action.type
    const isFreeSituation = state.phase === 'situation' && kind === 'choice_card'
    if (!isFreeSituation) {
      const campaignPayload = { ...profile.payload }
      const owned = (state.ghost_units ?? []).filter((unit: any) => unit.side === 'friendly' && unit.owner_profile_id === profile.profile_id && !unit.rebelled)
      const allDeadlocked = owned.length > 0 && owned.every((unit: any) => unit.deadlocked)
      const [allowed, dailyMessage] = consumeAction(campaignPayload, owned.length, allDeadlocked)
      if (!allowed) return { ok: false, message: dailyMessage }
      this.repository.saveProfilePayloadIn(db, profile.profile_id, campaignPayload)
    }

    const player = state.players?.[profile.profile_id]
    if (!player) return { ok: false, message: '你的个人战斗状态不在当前团队 Run 中。' }
    if (player.alive === false || Number(player.hp ?? 0) <= 0) return { ok: false, message: '你已死亡，不能继续操作；队伍中的其他成员仍可继续。' }

    const captainId = this.captainId(state, run)
    let terminal: string | null = null
    let ok = false
    let message = ''

    if (kind === 'retreat') {
      if (state.phase === 'battle' && String(state.battle?.current_actor_id ?? '').startsWith('player:')) {
        ;[ok, message, terminal] = this.engine.act(state, profile.profile_id, action)
        if (!ok) return { ok: false, message }
        if (state.phase === 'dead') terminal = 'defeat'
        else if (state.phase === 'retreated') terminal = 'retreated'
      } else if (state.phase === 'puzzle') {
        return { ok: false, message: '已陷入灵异规律遭遇，无法直接撤退——请由当前探索者发送 `/鬼域 抉择 <序号>` 破局。' }
      } else {
        if (profile.profile_id !== captainId) return { ok: false, message: '只有队长（或队长失能后的接任者）可以发起团队撤退。' }
        state.phase = 'retreated'
        player.actions_taken = Number(player.actions_taken ?? 0) + 1
        if (state.battle) state.battle.status = 'retreated'
        message = '队长已带领队伍撤退；存活且符合条件的个人成果将分别结算。'
        terminal = 'retreated'
        ok = true
      }
    } else if (kind === 'extract') {
      if (profile.profile_id !== captainId) return { ok: false, message: '只有队长（或队长失能后的接任者）可以发起团队撤离。' }
      if (state.phase !== 'extraction') return { ok: false, message: '只有到达出口后才能安全撤离。' }
      const domain = this.registry.get('domains', run.domain_id, run.pack_id, run.pack_version)
      if (!domain) return { ok: false, message: '当前副本内容版本无法读取。' }
      const missing = missingObjectives(domain.data, state, profile.profile_id)
      if (missing.length) {
        const names = new Map((domain.data.goals ?? []).map((goal: any) => [goal.id, goal.description ?? goal.id]))
        return { ok: false, message: `撤离条件尚未完成：${missing.map(id => names.get(id) ?? id).join('；')}` }
      }
      state.phase = 'extracted'
      player.actions_taken = Number(player.actions_taken ?? 0) + 1
      message = '团队成功撤离，正在按队员资格结算个人成果。'
      terminal = 'completed'
      ok = true
    } else if (state.phase === 'situation') {
      if (currentExplorer(state) !== profile.profile_id) {
        return { ok: false, message: `当前突发异象由发起探索的 ${this.memberName(state, currentExplorer(state))} 抉择。` }
      }
      if (kind !== 'choice_card') {
        return { ok: false, message: '请发送 `/鬼域 抉择 <序号>` 处理当前突发异象。' }
      }
      ;[ok, message] = resolveSituationChoice(
        state,
        profile.profile_id,
        String(action.choice ?? ''),
        () => grantGhostClue(this.primaryDomainGhost(run, state), state),
        id => this.itemName(run.pack_id, run.pack_version, id)
      )
      if (!ok) return { ok: false, message }
      if (player.alive === false) {
        player.actions_taken = Number(player.actions_taken ?? 0) + 1
        this.repository.saveRunStateIn(db, run.run_id, run.version, state)
        return { ok: true, message: `${message}\n\n💀 你已因伤势死亡；队伍仍可继续任务。` }
      }
      completeExplorationAction(state, profile.profile_id)
    } else if (state.phase === 'puzzle') {
      if (currentExplorer(state) !== profile.profile_id) {
        return { ok: false, message: `当前灵异遭遇由 ${this.memberName(state, currentExplorer(state))} 做出抉择（其他队员可提供推理建议）。` }
      }
      if (kind === 'choice_card') {
        ;[ok, message, terminal] = this.handlePuzzleChoice(state, run, profile.profile_id, String(action.choice ?? ''))
      } else if (['attack', 'skill', 'observe', 'capture', 'guard', 'skip', 'escort_retreat'].includes(kind)) {
        ;[ok, message, terminal] = this.handlePuzzleChoice(state, run, profile.profile_id, '强攻')
      } else {
        return { ok: false, message: '请由当前探索者发送 `/鬼域 抉择 <序号>` 或 `/鬼域 抉择 强攻`。' }
      }
      if (!ok) return { ok: false, message }
      if (state.phase === 'explore' || state.phase === 'extraction') {
        completeExplorationAction(state, profile.profile_id)
      } else {
        player.actions_taken = Number(player.actions_taken ?? 0) + 1
      }
    } else if (state.phase === 'battle') {
      ;[ok, message, terminal] = this.engine.act(state, profile.profile_id, action)
      if (!ok) return { ok: false, message }
      if (state.phase === 'dead') terminal = 'defeat'
      else if (state.phase === 'retreated') terminal = 'retreated'
    } else {
      if (currentExplorer(state) !== profile.profile_id) return { ok: false, message: `当前由 ${this.memberName(state, currentExplorer(state))} 探索；请等待你的探索行动。` }
      if (kind === 'forward') [ok, message] = this.forward(state, run, profile.profile_id)
      else if (kind === 'investigate') [ok, message] = this.investigate(state)
      else if (kind === 'story_choice') {
        const character = this.registry.get('characters', String(action.character_id ?? ''), run.pack_id, run.pack_version)
        if (!character || character.data.location_ref !== this.currentLocation(state)) return { ok: false, message: '剧情人物当前不在此地点。' }
        ;[ok, message] = applyDialogueChoice(character.data, state, profile.profile_id, String(action.choice_id ?? ''))
      } else return { ok: false, message: '探索阶段可以前进、调查当前地点或选择对话。' }
      if (!ok) return { ok: false, message }
      // 若前进触发了需本人当场抉择的 puzzle 或 situation，暂缓轮换，待其抉择后再轮换
      if (state.phase === 'explore' || state.phase === 'extraction') {
        completeExplorationAction(state, profile.profile_id)
      } else {
        player.actions_taken = Number(player.actions_taken ?? 0) + 1
      }
    }

    if (state.phase !== 'dead' && state.phase !== 'extracted' && state.phase !== 'retreated' && isPressureOver(state)) {
      message = `${message}\n\n${applyPressureCollapse(state)}`
      terminal = 'defeat'
    }

    if (terminal) this.settle(db, run, state, terminal)
    else this.repository.saveRunStateIn(db, run.run_id, run.version, state)
    return { ok: true, message, payload: { run_id: run.run_id, terminal: terminal ?? '' } }
  }

  private settle(db: any, run: Record<string, any>, state: Record<string, any>, outcome: string): void {
    state.settlement_id = run.run_id
    const domain = this.registry.get('domains', run.domain_id, run.pack_id, run.pack_version)
    if (!domain) throw new Error('pinned domain content is missing during settlement')
    const difficulty = String(state.difficulty ?? 'normal')
    const minimum = Number(domain.data.difficulty_levels?.[difficulty]?.minimum_party_actions ?? 2)
    const qualified = new Set(eligibleSettlementProfiles(state, minimum))
    const rows: any[] = db.prepare('SELECT p.* FROM run_members m JOIN profiles p ON p.profile_id = m.profile_id WHERE m.run_id = ?').all(run.run_id)
    for (const row of rows) {
      const payload = JSON.parse(row.payload_json)
      settleProfile(payload, state, row.profile_id, domain.data, outcome, run.run_id, qualified.has(row.profile_id))
      this.repository.saveProfilePayloadIn(db, row.profile_id, payload)
    }
    this.repository.saveRunStateIn(db, run.run_id, run.version, state, 'ended')
    db.prepare('UPDATE run_members SET is_active = 0 WHERE run_id = ?').run(run.run_id)
  }

  private forward(state: Record<string, any>, run: Record<string, any>, explorerId: string): [boolean, string] {
    if (state.phase !== 'explore') return [false, '只有探索阶段可以继续前进。']
    const domain = this.registry.get('domains', run.domain_id, run.pack_id, run.pack_version)
    if (!domain) return [false, '当前副本内容版本无法读取。']
    const nodes: any[] = domain.data.nodes ?? []
    const next = Number(state.route.node_index ?? 0) + 1
    if (next >= nodes.length) return [false, '前方已无可前进地点，请由队长发起撤离。']
    state.route.node_index = next
    const node = nodes[next]
    state.shared.environment = { ...(node.environment ?? {}) }
    tickPressure(state, 3, `forward:${node.id}`)
    const story = triggerLocationEvents(this.stories(run), state, explorerId, node.id).join('\n')
    const encounters = [...(domain.data.encounters ?? []), ...extraEncountersForDifficulty(domain.data, state.difficulty ?? 'normal')]
    for (const encounter of encounters) {
      if (encounter.location_ref !== node.id) continue
      const refs = this.withVariantRefs(domain.data, state, encounterRefsForDifficulty(domain.data, encounter, state.difficulty ?? 'normal', 'party'))
      const primary = this.registry.get('ghosts', String(refs[0]?.ghost_ref ?? ''), run.pack_id, run.pack_version)
      const puzzleSpec = effectivePuzzleSpec(domain.data, encounter, primary?.data ?? null, state)
      if (puzzleSpec) {
        startPuzzleEncounter(state, encounter, refs, primary?.data ?? null, puzzleSpec, explorerId)
        return [true, [story, `队伍抵达【${node.name ?? node.id}】，共享灵异遭遇爆发！由 ${this.memberName(state, explorerId)} 做出规律抉择：`].filter(Boolean).join('\n')]
      }
      return [true, [story, `队伍抵达【${node.name ?? node.id}】，共享遭遇开始！`, this.engine.startEncounter(state, encounter.id, refs)].filter(Boolean).join('\n')]
    }
    if (next === nodes.length - 1) {
      state.phase = 'extraction'
      return [true, [story, `队伍抵达【${node.name ?? node.id}】，队长可发起 \`/鬼域 撤离\`。`].filter(Boolean).join('\n')]
    }
    if (maybeStartSituation(domain.data, node.id, state, explorerId)) {
      return [true, [story, `队伍前进到【${node.name ?? node.id}】，现场出现突发异样——`].filter(Boolean).join('\n')]
    }
    return [true, [story, `队伍前进到【${node.name ?? node.id}】。地点线索由全队共享。`].filter(Boolean).join('\n')]
  }

  private investigate(state: Record<string, any>): [boolean, string] {
    const domain = this.registry.get('domains', state.domain_id, state.pack_id, state.pack_version)
    if (!domain) return [false, '当前副本内容版本无法读取。']
    const nodes: any[] = domain.data.nodes ?? []
    const node = nodes[Number(state.route.node_index ?? 0)]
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
    const ghost = this.primaryDomainGhost({ domain_id: state.domain_id, pack_id: state.pack_id, pack_version: state.pack_version }, state)
    const ghostClue = ghost ? grantGhostClue(ghost, state) : null
    if (ghostClue) parts.push(ghostClue)
    if (parts.length === 1) return [false, '这个地点暂时没有新的线索。']
    return [true, `${parts.join('：')}（线索与队伍共享）。`]
  }

  private stories(run: Record<string, any>): any[] {
    return this.registry.listEntries('stories', run.pack_id, run.pack_version).map(entry => entry.data)
  }

  private currentLocation(state: Record<string, any>): string {
    const nodes: string[] = state.route?.node_ids ?? []
    const index = Number(state.route?.node_index ?? -1)
    return index >= 0 && index < nodes.length ? String(nodes[index]) : ''
  }

  private captainId(state: Record<string, any>, run: Record<string, any>): string {
    const leaderId = String(run.leader_profile_id ?? '')
    const leader = state.players?.[leaderId] ?? {}
    if (leader.alive !== false && Number(leader.hp ?? 0) > 0) return leaderId
    for (const [profileId, player] of Object.entries(state.players ?? {}) as [string, any][]) {
      if (player.alive !== false && Number(player.hp ?? 0) > 0) return profileId
    }
    return leaderId
  }

  dialogueResponse(identity: Identity, characterName: string): GameResponse {
    const run = this.repository.getActiveRun(identity)
    const profile = this.repository.getProfile(identity)
    if (!run || !profile || run.kind !== 'party') return response('当前没有可交谈的团队副本。')
    if (run.state.phase !== 'explore') return response('只有探索阶段可以与剧情人物交谈。')
    if (currentExplorer(run.state) !== profile.profile_id) return response(`当前轮到 ${this.memberName(run.state, currentExplorer(run.state))} 探索。`)
    const character = this.registry.findEntry('characters', characterName, run.pack_id, run.pack_version)
    if (!character) return response('当前地点没有这个剧情人物。')
    const [text, choices] = dialogueView(character.data, run.state, profile.profile_id, this.currentLocation(run.state))
    return response(text, choices.slice(0, 5).map((choice: any) => ({ label: String(choice.label), command: `/鬼域 选择 ${character.data.id} ${choice.id}` })))
  }

  responseAfterAction(identity: Identity, message: string): GameResponse {
    const run = this.repository.getActiveRun(identity)
    if (!run || run.kind !== 'party' || run.adapter_id !== identity.botId || run.group_id !== identity.groupId) return response(message)
    const state = run.state
    if (state.phase === 'extraction') return response(message + '\n已到达出口，请队长确认团队撤离。', [{ label: '团队安全撤离', command: '/鬼域 撤离' }])
    if (state.phase === 'battle') return this.battleResponse(run, state, message)
    if (state.phase === 'puzzle') {
      const explorerId = currentExplorer(state) ?? run.leader_profile_id
      const ghost = this.registry.get('ghosts', String(state.puzzle?.entity_ref ?? ''), run.pack_id, run.pack_version)
      return response(
        `${message}\n\n${renderPuzzle(state, explorerId, ghost?.data ?? null, id => this.itemName(run.pack_id, run.pack_version, id))}\n（当前由探索者 ${this.memberName(state, explorerId)} 提交抉择）`,
        puzzleButtons(state)
      )
    }
    if (state.phase === 'situation') {
      const explorerId = currentExplorer(state) ?? run.leader_profile_id
      return response(
        `${message}\n\n${renderSituation(state, id => this.itemName(run.pack_id, run.pack_version, id))}\n（当前由探索者 ${this.memberName(state, explorerId)} 提交抉择）`,
        (state.situation?.options ?? []).slice(0, 5).map((opt: any, idx: number) => ({
          label: `${idx + 1}. ${String(opt.label).slice(0, 10)}`,
          command: `/鬼域 抉择 ${idx + 1}`
        }))
      )
    }
    if (state.phase !== 'explore') return response(message)
    const profileId = currentExplorer(state)
    if (!profileId) return response(message + '\n没有存活队员可以继续探索。')
    const domain = this.registry.get('domains', run.domain_id, run.pack_id, run.pack_version)
    const nodes: any[] = domain?.data.nodes ?? []
    const index = Number(state.route?.node_index ?? 0)
    const location = nodes[index]?.name ?? '未知地点'
    const player = state.players[profileId]
    const reaction = stateReactionLine(state, profileId)
    const atmosphere = pressureLine(state)
    const flavor = [reaction, atmosphere, pressureBar(state)].filter(Boolean).join('\n')
    return response(
      `${message}${flavor ? `\n${flavor}` : ''}\n当前地点：${location}\n轮到 ${this.memberName(state, profileId)} 探索。（HP ${player.hp}/${player.max_hp}，SAN ${player.san}/${player.max_san}；线索全队共享。）`,
      [{ label: '继续前进', command: '/鬼域 前进' }, { label: '调查地点', command: '/鬼域 调查' }]
    )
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
      const puzzle = state.puzzle
      state.puzzle = null
      state.phase = 'explore'
      const domain = this.registry.get('domains', run.domain_id, run.pack_id, run.pack_version)
      const encounters = domain ? [...(domain.data.encounters ?? []), ...extraEncountersForDifficulty(domain.data, state.difficulty ?? 'normal')] : []
      const encounter = encounters.find((item: any) => item.id === puzzle?.encounter_id) ?? encounters.find((item: any) => item.location_ref === this.currentLocation(state))
      if (!encounter) return [false, '找不到该遭遇的战斗配置。', null]
      const refs = this.withVariantRefs(domain!.data, state, encounterRefsForDifficulty(domain!.data, encounter, state.difficulty ?? 'normal', 'party'))
      return [true, `${this.memberName(state, profileId)} 选择带领全队正面强攻！\n${this.engine.startEncounter(state, encounter.id, refs)}`, null]
    }
    const terminal = result.terminal === 'dead' ? 'defeat' : null
    return [result.ok, result.message, terminal]
  }

  private primaryDomainGhost(run: Record<string, any>, state: Record<string, any>): Record<string, any> | null {
    const domain = this.registry.get('domains', String(run.domain_id ?? ''), String(run.pack_id ?? ''), String(run.pack_version ?? ''))
    if (!domain) return null
    const resolved: string[] = state?.shared?.resolved_encounters ?? []
    for (const encounter of domain.data.encounters ?? []) {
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

  statusResponse(identity: Identity): GameResponse {
    const run = this.repository.getActiveRun(identity)
    if (!run || run.kind !== 'party' || run.adapter_id !== identity.botId || run.group_id !== identity.groupId) return response('当前群没有你的进行中团队副本。')
    const players = Object.entries(run.state.players ?? {}).map(([profileId, player]: [string, any]) => `${this.memberName(run.state, profileId)} HP ${player.hp}/${player.max_hp} SAN ${player.san}/${player.max_san}`)
    return this.responseAfterAction(identity, `团队状态\n${players.join('、')}`)
  }

  private battleResponse(run: Record<string, any>, state: Record<string, any>, message: string): GameResponse {
    const battle = state.battle ?? {}
    const actorId = String(battle.current_actor_id ?? '')
    if (!actorId) return response(message)
    const enemies = (state.ghost_units ?? []).filter((unit: any) => unit.side === 'enemy' && Number(unit.hp ?? 0) > 0)
    const enemyText = enemies.map((unit: any) => `${unit.name} ${unit.hp}/${unit.max_hp} HP`).join('、') || '无'
    if (actorId.startsWith('player:')) {
      const profileId = actorId.split(':')[1] ?? ''
      return response(`${message}\n绝境选择队员 ${this.memberName(state, profileId)}；敌方：${enemyText}。只能使用道具或尝试撤离。`, [
        { label: '尝试绝境撤离', command: '/鬼域 撤退' }
      ])
    }
    const actor = (state.ghost_units ?? []).find((unit: any) => unit.unit_id === actorId)
    if (!actor) return response(message)
    const ownerId = String(actor.owner_profile_id ?? '')
    const owner = state.players[ownerId] ?? {}
    const target = enemies[0]
    const buttons: ButtonSpec[] = []
    if (target) {
      buttons.push({ label: `攻击${target.name}`, command: `/鬼域 指挥 1 攻击 ${target.name}` })
      const ghost = this.registry.get('ghosts', actor.ghost_id, run.pack_id, run.pack_version)
      const skills: any[] = ghost?.data.skills ?? []
      if (skills.length) buttons.push({ label: `技能：${skills[0].name}`, command: `/鬼域 指挥 1 技能 ${skills[0].id} ${target.name}` })
      buttons.push({ label: '观察规律', command: `/鬼域 观察 ${target.name}` })
    }
    buttons.push({ label: '防守并跳过', command: '/鬼域 跳过' })
    return response(
      `${message}\n轮到 ${this.memberName(state, ownerId)} 指挥【${actor.name}】（忠诚度 ${Math.round(Number(actor.loyalty ?? 0))}）。本人 HP ${owner.hp}/${owner.max_hp}、SAN ${owner.san}/${owner.max_san}；共享敌方：${enemyText}。`,
      buttons.slice(0, 5)
    )
  }

  private memberName(state: Record<string, any>, profileId: string | null): string {
    if (!profileId) return '无人'
    return String(state.players?.[profileId]?.user_id ?? profileId)
  }
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

import { createHash } from 'node:crypto'
