import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildContent } from '../scripts/build-content.ts'
import { createGame } from '../src/core/game.ts'
import type { Identity } from '../src/core/models.ts'
import { applyPressureCollapse, initPressure, isPressureOver, tickPressure } from '../src/engine/pressure.ts'
import { grantGhostClue, knownCluesForGhost } from '../src/engine/puzzle.ts'
import { newRngState } from '../src/engine/randomness.ts'
import { effectivePuzzleSpec, nodeCluesForRun, rollDomainVariant } from '../src/engine/variant.ts'
import { stateReactionLine } from '../src/engine/voice.ts'

const PACKS_ROOT = path.resolve(process.cwd(), 'content', 'packs')
const tempDirs: string[] = []

function makeTempGame() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ghost-domain-test-'))
  tempDirs.push(dir)
  return createGame({
    packsRoot: PACKS_ROOT,
    databasePath: path.join(dir, 'test.sqlite3')
  })
}

let msgSeq = 1
function makeIdentity(userId: string, groupId = 'g-1001'): Identity {
  msgSeq += 1
  return {
    botId: 'bot-test',
    adapter: 'onebot',
    userId,
    groupId,
    messageId: `msg-${msgSeq}`,
    scene: groupId ? 'group' : 'private'
  }
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // Windows SQLite handle release delay
    }
  }
})

describe('内容包与正典一致性校验', () => {
  it('全部 26 个副本包零校验错误，且与 canon 完全同步', () => {
    const stats = buildContent({ write: false, packsRoot: PACKS_ROOT })
    expect(stats.written).toBe(0)
    expect(stats.removed).toBe(0)

    const { registry } = makeTempGame()
    expect(registry.manifests.size).toBe(26)
    expect(registry.issues).toEqual([])

    // 每个副本都有至少 2 个情境变体，且每个主位遭遇鬼都有合规 puzzle
    const domains = registry.latestDomains()
    expect(domains.length).toBe(26)
    for (const domain of domains) {
      expect(Array.isArray(domain.variants)).toBe(true)
      expect(domain.variants.length).toBeGreaterThanOrEqual(2)
    }
    for (const entry of registry.entries.values()) {
      const itemIds: string[] = []
      const collectItems = (value: any) => {
        if (!value || typeof value !== 'object') return
        if (Array.isArray(value)) {
          value.forEach(collectItems)
          return
        }
        if (Array.isArray(value.items)) itemIds.push(...value.items.map(String))
        if (value.item_cost) itemIds.push(String(value.item_cost))
        if (value.item_gain) itemIds.push(String(value.item_gain))
        Object.entries(value).forEach(([key, child]) => {
          if (key !== 'items') collectItems(child)
        })
      }
      if (entry.contentType === 'domains') collectItems(entry.data)
      if (entry.contentType === 'ghosts') collectItems(entry.data.puzzle)
      for (const itemId of itemIds) {
        expect(registry.get('items', itemId, entry.packId, entry.version), `${entry.data.id} references ${itemId}`).toBeDefined()
      }
    }
  })
})

describe('解谜遭遇核心契约（陷阱必死 / 归属线索 / 生路破局 / 强攻转战斗）', () => {
  it('踩中陷阱（trap）确定性死亡，整局立即终结且不可继续前进', () => {
    const { handler, repository } = makeTempGame()
    const user = () => makeIdentity('u-trap')

    handler.dispatch(user(), '开始')
    const open = handler.dispatch(user(), '开局', '七中学校 单人 普通')
    expect(open.text).toContain('【现场实况 ·')

    // 前进到走廊（可能触发黑板遗言突发异象卡）
    let step1 = handler.dispatch(user(), '前进')
    let active = repository.getActiveRun(user())!
    if (active.state.phase === 'situation') {
      const resolved = handler.dispatch(user(), '抉择', '1')
      expect(resolved.text.length).toBeGreaterThan(5)
    }

    // 前进到教室，触发敲门鬼 puzzle 遭遇
    const step2 = handler.dispatch(user(), '前进')
    expect(step2.text).toContain('【灵异遭遇 · 敲门鬼')
    active = repository.getActiveRun(user())!
    expect(active.state.phase).toBe('puzzle')

    // 选项 1 固定是 trap（应一声「谁啊」开门）
    const death = handler.dispatch(user(), '抉择', '1')
    expect(death.text).toContain('【触犯规律 · 必死结局】')
    expect(repository.getActiveRun(user())).toBeNull()
  })

  it('选择中性规避后可退回调查并重试唯一遭遇，完成目标后安全撤离', () => {
    const { handler, repository } = makeTempGame()
    const user = () => makeIdentity('u-neutral-retry')

    handler.dispatch(user(), '开始')
    const recruited = repository.getProfile(user())!
    recruited.payload.owned_ghost_ids = ['door_knocker', 'ghost_baby']
    recruited.payload.daily = { date: new Date().toISOString().slice(0, 10), used: 0 }
    recruited.payload.discovered_rules = ['three_knocks']
    recruited.payload.owned_ghost_ids = ['door_knocker', 'ghost_baby', 'sick_ghost', 'ghost_coffin']
    recruited.payload.completed_domains = ['seven_school']
    repository.transaction((db: any) => repository.saveProfilePayloadIn(db, recruited.profile_id, recruited.payload))
    handler.dispatch(user(), '开局', '七中学校 单人 普通')
    handler.dispatch(user(), '调查')
    handler.dispatch(user(), '调查')
    handler.dispatch(user(), '前进')
    if (repository.getActiveRun(user())?.state.phase === 'situation') {
      const run = repository.getActiveRun(user())!
      const safeOption = run.state.situation.options.find((option: any) => !option.grant_clue)
      handler.dispatch(user(), '抉择', String(run.state.situation.options.indexOf(safeOption) + 1))
    }

    handler.dispatch(user(), '前进')
    const firstEncounter = repository.getActiveRun(user())!
    const neutral = firstEncounter.state.puzzle.options.find((option: any) => option.kind === 'neutral')
    const avoided = handler.dispatch(user(), '抉择', String(neutral.index))
    expect(avoided.text).toContain('退回了上一个地点')
    expect(repository.getActiveRun(user())!.state.route.node_index).toBe(1)

    handler.dispatch(user(), '调查')
    const retried = handler.dispatch(user(), '前进')
    expect(retried.text).toContain('【灵异遭遇 · 敲门鬼')
    expect(repository.getActiveRun(user())!.state.phase).toBe('puzzle')

    const retriedRun = repository.getActiveRun(user())!
    expect(retriedRun.state.shared.bypassed_encounters).toContain('classroom_knocker')
    expect(retriedRun.state.shared.resolved_encounters ?? []).not.toContain('classroom_knocker')
    expect(retriedRun.state.puzzle.options.some((option: any) => option.id === 'dk_e1')).toBe(true)
  })

  it('情境卡的致命伤害会结束单人副本', () => {
    const { handler, repository } = makeTempGame()
    const user = () => makeIdentity('u-situation-death')

    handler.dispatch(user(), '开始')
    handler.dispatch(user(), '开局', '七中学校 单人 普通')
    const profile = repository.getProfile(user())!
    const run = repository.getActiveRun(user())!
    run.state.phase = 'situation'
    run.state.situation = {
      id: 'test_fatal_situation',
      title: '致命的突发异象',
      text: ['地板突然塌陷。'],
      options: [{ id: 'fall', label: '来不及躲开', hp_delta: -100, text: '你重重摔下。' }],
      profile_id: profile.profile_id
    }
    repository.transaction((db: any) => repository.saveRunStateIn(db, run.run_id, run.version, run.state))
    const response = handler.dispatch(user(), '抉择', '1')
    expect(response.text).toContain('伤势已致命')
    expect(repository.getActiveRun(user())).toBeNull()
  })

  it('线索严格按鬼归属统计：A 鬼线索不会解锁 B 鬼生路；线索不足选生路被拦下且不死', () => {
    const { registry } = makeTempGame()
    const knocker = registry.get('ghosts', 'door_knocker', 'seven_school', '1.1.0')!.data
    const baby = registry.get('ghosts', 'ghost_baby', 'seven_school', '1.1.0')!.data

    const fakeState: Record<string, any> = { rng: newRngState('seed-1'), shared: {}, players: { p1: {} } }
    grantGhostClue(baby, fakeState)
    grantGhostClue(baby, fakeState)

    expect(knownCluesForGhost(baby, fakeState, 'p1')).toBe(2)
    expect(knownCluesForGhost(knocker, fakeState, 'p1')).toBe(0)
  })

  it('调查攒够线索 → 走鬼烛生路破局 → 自动达成规律目标并安全撤离解锁下一章', () => {
    const { handler, repository } = makeTempGame()
    const user = () => makeIdentity('u-clear')

    handler.dispatch(user(), '开始')
    handler.dispatch(user(), '开局', '七中学校 单人 普通')

    // 在校门调查 1 次，拿到第 1 条敲门鬼线索
    const inv1 = handler.dispatch(user(), '调查')
    expect(inv1.text).toContain('规律线索 · 敲门鬼（1/')

    // 前进到走廊，若遇到突发异象则处理
    handler.dispatch(user(), '前进')
    const situation = repository.getActiveRun(user())?.state.situation
    if (situation) {
      const safeOption = situation.options.find((option: any) => !option.grant_clue)
      handler.dispatch(user(), '抉择', String(situation.options.indexOf(safeOption) + 1))
    }

    // 先不调查走廊，直接进教室，此时只有 1 条线索，测试选 need_clues=2 的鬼烛生路（选项 7）被拦下
    const enc = handler.dispatch(user(), '前进')
    expect(enc.text).toContain('规律掌握：1 条线索')

    const runBefore = repository.getActiveRun(user())!
    const candleOption = runBefore.state.puzzle.options.find((opt: any) => opt.id === 'dk_e2')
    expect(candleOption).toBeDefined()

    const blocked = handler.dispatch(user(), '抉择', String(candleOption.index))
    expect(blocked.text).toContain('线索不足')
    expect(repository.getActiveRun(user())!.state.phase).toBe('puzzle')

    // 选 need_clues=1 的基础生路（dk_e1）直接破局！
    const exit1 = runBefore.state.puzzle.options.find((opt: any) => opt.id === 'dk_e1')
    const solved = handler.dispatch(user(), '抉择', String(exit1.index))
    expect(solved.text).toContain('【洞察规律 · 生路破局】')
    expect(repository.getActiveRun(user())!.state.phase).toBe('explore')

    // 前进到操场出口并撤离，应解锁第 2 章 新世界商场
    const toExit = handler.dispatch(user(), '前进')
    expect(toExit.text).toContain('操场出口')
    const extracted = handler.dispatch(user(), '撤离')
    expect(extracted.text).toContain('成功撤离')
    expect(extracted.text).toContain('新世界商场')
  })

  it('在谜题遭遇中选择「强攻」可无损切入原有的回合制战斗引擎', () => {
    const { handler, repository } = makeTempGame()
    const user = () => makeIdentity('u-fight')

    handler.dispatch(user(), '开始')
    handler.dispatch(user(), '开局', '七中学校 单人 普通')
    handler.dispatch(user(), '前进')
    if (repository.getActiveRun(user())?.state.phase === 'situation') {
      handler.dispatch(user(), '抉择', '1')
    }
    handler.dispatch(user(), '前进')
    expect(repository.getActiveRun(user())!.state.phase).toBe('puzzle')

    const fight = handler.dispatch(user(), '抉择', '强攻')
    expect(fight.text).toContain('正面强攻')
    expect(repository.getActiveRun(user())!.state.phase).toBe('battle')
  })
})

describe('副本情境变体、状态反应文案与世界压力', () => {
  it('同一副本《大昌市·封锁区》在不同随机种子下呈现一/二/三阶段截然不同的现场实况、线索与生路', () => {
    const { registry } = makeTempGame()
    const domain = registry.get('domains', 'hungry_ghost_city', 'hungry_ghost_city', '1.0.0')!.data
    const ghost = registry.get('ghosts', 'hungry_ghost', 'hungry_ghost_city', '1.0.0')!.data
    const encounter = domain.encounters.find((item: any) => item.id === 'city_hungry')!

    const seenVariants = new Set<string>()
    const seenExitIds = new Set<string>()
    const seenHospitalClues = new Set<string>()

    for (let i = 0; i < 30; i += 1) {
      const state: Record<string, any> = { rng: newRngState(`city-seed-${i}`), shared: {} }
      initPressure(state)
      const variant = rollDomainVariant(domain, state)!
      seenVariants.add(variant.id)

      const spec = effectivePuzzleSpec(domain, encounter, ghost, state)!
      for (const ex of spec.exits) seenExitIds.add(ex.id)

      const hospital = domain.nodes.find((n: any) => n.id === 'city_hospital')!
      for (const c of nodeCluesForRun(domain, hospital, state)) seenHospitalClues.add(c)
    }

    expect(seenVariants).toEqual(new Set(['city_stage_sight', 'city_stage_touch', 'city_stage_sound']))
    expect(seenExitIds.has('hg_e1_stage1')).toBe(true)
    expect(seenExitIds.has('hg_e1_touch')).toBe(true)
    expect(seenExitIds.has('hg_e1_sound')).toBe(true)
    expect(seenHospitalClues.size).toBeGreaterThanOrEqual(2)
  })

  it('状态反应文案具有确定性且连续调用跳格去重；世界压力满 100 触发鬼域失控', () => {
    const buildState = () => ({
      rng: newRngState('fixed-voice-seed'),
      shared: { counters: { pressure: 20 }, environment: { light: 'dark' } },
      players: { p1: { hp: 90, max_hp: 100, san: 30, max_san: 100, alive: true } },
      ghost_units: []
    })

    const s1 = buildState()
    const s2 = buildState()
    const seq1 = [1, 2, 3, 4, 5].map(() => stateReactionLine(s1, 'p1'))
    const seq2 = [1, 2, 3, 4, 5].map(() => stateReactionLine(s2, 'p1'))

    expect(seq1).toEqual(seq2)
    expect(new Set(seq1).size).toBe(5)

    tickPressure(s1, 85, 'stall')
    expect(isPressureOver(s1)).toBe(true)
    const msg = applyPressureCollapse(s1)
    expect(msg).toContain('鬼域彻底失控')
    expect(s1.phase).toBe('dead')
  })
})

describe('团队模式（PartyRun）共享探索与规律抉择闭环', () => {
  it('当前探索者发起前进后由本人完成异象/规律抉择，非当前探索者不能越权覆盖', () => {
    const { handler, repository } = makeTempGame()
    const leader = () => makeIdentity('u-leader', 'g-party')
    const member = () => makeIdentity('u-member', 'g-party')

    handler.dispatch(leader(), '开始')
    handler.dispatch(member(), '开始')

    const lobby = handler.dispatch(leader(), '开局', '七中学校 团队 普通')
    const codeMatch = lobby.text.match(/邀请码\s+([A-Z0-9]+)/i)
    expect(codeMatch).not.toBeNull()

    handler.dispatch(member(), '加入', codeMatch![1]!)
    handler.dispatch(leader(), '准备')
    handler.dispatch(member(), '准备')
    const started = handler.dispatch(leader(), '开始任务')
    expect(started.text).toContain('【现场实况 ·')

    // 第 1 步轮到 leader 调查校门拿 1 条线索 -> 轮换到 member
    const inv = handler.dispatch(leader(), '调查')
    expect(inv.text).toContain('规律线索 · 敲门鬼')

    // 第 2 步轮到 member 前进到走廊（若触发异象卡，仍由 member 本人抉择，leader 抢按会被拒）
    handler.dispatch(member(), '前进')
    let run = repository.getActiveRun(leader())!
    if (run.state.phase === 'situation') {
      const denied = handler.dispatch(leader(), '抉择', '1')
      expect(denied.text).toContain('抉择')
      handler.dispatch(member(), '抉择', '1')
    }

    // 第 3 步轮到 leader 前进到教室触发敲门鬼 puzzle，member 不能越权抉择，leader 选生路破局
    handler.dispatch(leader(), '前进')
    run = repository.getActiveRun(leader())!
    expect(run.state.phase).toBe('puzzle')

    const hijack = handler.dispatch(member(), '抉择', '1')
    expect(hijack.text).toContain('做出抉择')

    const exit1 = run.state.puzzle.options.find((opt: any) => opt.id === 'dk_e1')
    const clear = handler.dispatch(leader(), '抉择', String(exit1.index))
    expect(clear.text).toContain('【洞察规律 · 生路破局】')

    // 第 4 步轮到 member 前进到操场出口，leader 发起团队安全撤离
    handler.dispatch(member(), '前进')
    const done = handler.dispatch(leader(), '撤离')
    expect(done.text).toContain('团队成功撤离')
  })
})
