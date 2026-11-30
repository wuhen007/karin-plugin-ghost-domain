/**
 * 解谜遭遇引擎（规则博弈层）：
 * - 陷阱（trap）：违反厉鬼杀人规律，确定性死亡（无随机数），整局终结。
 * - 中性（neutral）：暂时规避规律脱身，不进战斗但侵蚀压力上升。
 * - 生路（exit）：按该鬼归属线索（及可选灵异物品）破解规律，直接化解本次遭遇并记入规律发现。
 * - 正面强攻（fight）：保留完整回合制驭鬼战斗，玩家可随时选择硬碰。
 */

import type { ButtonSpec } from '../core/models.ts'
import { tickPressure } from './pressure.ts'

export interface PuzzleOptionView {
  index: number
  id: string
  kind: 'trap' | 'neutral' | 'exit'
  label: string
  need_clues?: number
  items?: string[]
  san_cost?: number
  hp_cost?: number
  pressure_cost?: number
  death_text?: string
  lines?: string[]
}

const CLUE_MOOD = [
  '你对这只鬼的杀人规律一无所知——盲目试探大概率会直接触发必死条件。',
  '你手里只有零星一条线索，隐约能排除最明显的死路。',
  '两条现场线索已经在脑海里咬合，它的触发边界渐渐清晰。',
  '你已经彻底看穿了它的运行规律——鬼像程序，只要不按下开机键，它就杀不了你。'
]

export function allCluesOfGhost(ghost: Record<string, any> | null): string[] {
  if (!ghost) return []
  const puzzleClues: string[] = Array.isArray(ghost.puzzle?.clues) ? ghost.puzzle.clues.map(String) : []
  if (puzzleClues.length) return puzzleClues
  const fromRules: string[] = []
  for (const rule of ghost.rules ?? []) {
    for (const clue of rule.clues ?? []) fromRules.push(String(clue))
  }
  return fromRules
}

/**
 * 严格按实体归属计数玩家已掌握的该鬼线索（绝不用全局 clues_found 混充）。
 */
export function knownCluesForGhost(
  ghost: Record<string, any> | null,
  state: Record<string, any>,
  profileId?: string
): number {
  if (!ghost) return 0
  const ghostId = String(ghost.id ?? '')
  const total = Math.max(2, allCluesOfGhost(ghost).length)
  const shared = state.shared ?? {}
  const player = profileId ? state.players?.[profileId] ?? {} : {}

  // 若本局已经完整揭示该鬼任一核心规律，则视为掌握全部线索（注意：跨局永久图鉴不直接白给生路，本局仍需现场印证，防止重开局直接跳过所有调查）
  const sharedDiscovered = new Set<string>(shared.discovered_rules ?? [])
  const runDiscovered = new Set<string>(shared.run_discovered_rules ?? [])
  for (const rule of ghost.rules ?? []) {
    const ruleId = String(rule.id ?? '')
    if (ruleId && (sharedDiscovered.has(ruleId) || runDiscovered.has(ruleId))) {
      return total
    }
  }
  // 若老存档已有永久图鉴规律，给予 1 条先验线索保底（知道大概方向，但高阶生路仍需现场调查核实变体实况）
  const archiveBonus = (player.discovered_rules ?? []).some((ruleId: string) =>
    (ghost.rules ?? []).some((rule: any) => String(rule.id) === String(ruleId))
  )
    ? 1
    : 0

  const byGhost = Number(shared.ghost_clues?.[ghostId]?.length ?? 0)
  let byRuleEvidence = 0
  for (const rule of ghost.rules ?? []) {
    const progress = shared.rule_evidence?.[String(rule.id ?? '')]
    if (progress) byRuleEvidence = Math.max(byRuleEvidence, Number(progress.clue_index ?? 0))
  }
  return Math.min(total, Math.max(byGhost, byRuleEvidence) + archiveBonus)
}

/**
 * 在探索调查时为目标厉鬼积累一条专属观察线索。
 */
export function grantGhostClue(
  ghost: Record<string, any> | null,
  state: Record<string, any>
): string | null {
  if (!ghost) return null
  const ghostId = String(ghost.id ?? '')
  const pool = allCluesOfGhost(ghost)
  if (!pool.length) return null

  const shared = (state.shared ??= {})
  const bucketMap: Record<string, string[]> = (shared.ghost_clues ??= {})
  const found = (bucketMap[ghostId] ??= [])
  if (found.length >= pool.length) return null

  const nextClue = pool[found.length]!
  found.push(nextClue)

  // 同步推进首条 rule_evidence，令战斗内观察与探索调查互通
  const firstRule = ghost.rules?.[0]
  if (firstRule?.id) {
    const evidenceMap = (shared.rule_evidence ??= {})
    const progress = (evidenceMap[String(firstRule.id)] ??= { clue_index: 0, discovered: false })
    progress.clue_index = Math.max(Number(progress.clue_index ?? 0), found.length)
  }

  return `【规律线索 · ${ghost.name}（${found.length}/${pool.length}）】${nextClue}`
}

export function buildPuzzleOptions(puzzleSpec: Record<string, any>): PuzzleOptionView[] {
  const result: PuzzleOptionView[] = []
  let idx = 1

  for (const trap of puzzleSpec.traps ?? []) {
    result.push({
      index: idx++,
      id: String(trap.id ?? `trap_${idx}`),
      kind: 'trap',
      label: String(trap.label),
      death_text: String(trap.death_text ?? puzzleSpec.death_text ?? '你触犯了它的杀人规律。没有惨叫的时间，意识当场陷入死寂。')
    })
  }

  for (const neutral of puzzleSpec.neutral ?? []) {
    result.push({
      index: idx++,
      id: String(neutral.id ?? `neutral_${idx}`),
      kind: 'neutral',
      label: String(neutral.label),
      san_cost: Number(neutral.san_cost ?? 4),
      pressure_cost: Number(neutral.pressure_cost ?? 8),
      lines: Array.isArray(neutral.lines) ? neutral.lines.map(String) : [String(neutral.text ?? '你屏住呼吸退回死角，勉强避开了正面接触。')]
    })
  }

  for (const exit of puzzleSpec.exits ?? []) {
    result.push({
      index: idx++,
      id: String(exit.id ?? `exit_${idx}`),
      kind: 'exit',
      label: String(exit.label),
      need_clues: Math.max(1, Number(exit.need_clues ?? 1)),
      items: Array.isArray(exit.items) ? exit.items.map(String) : [],
      san_cost: Number(exit.san_cost ?? 6),
      hp_cost: Number(exit.hp_cost ?? 0),
      lines: Array.isArray(exit.lines)
        ? exit.lines.map(String)
        : [String(exit.text ?? puzzleSpec.exit_text ?? '你卡住了它的触发规律。阴冷的气息在四周停滞片刻，悄然褪去。')]
    })
  }

  return result
}

export function startPuzzleEncounter(
  state: Record<string, any>,
  encounter: Record<string, any>,
  enemyRefs: any[],
  primaryGhost: Record<string, any> | null,
  puzzleSpec: Record<string, any>,
  profileId: string
): void {
  const entityId = String(puzzleSpec.entity_ref ?? primaryGhost?.id ?? enemyRefs[0]?.ghost_ref ?? '')
  const options = buildPuzzleOptions(puzzleSpec)
  const known = knownCluesForGhost(primaryGhost, state, profileId)

  state.phase = 'puzzle'
  state.puzzle = {
    encounter_id: String(encounter.id),
    entity_ref: entityId,
    entity_name: String(primaryGhost?.name ?? puzzleSpec.title ?? '未知厉鬼'),
    mechanism: String(puzzleSpec.mechanism ?? '规律博弈'),
    enemy_refs: enemyRefs,
    text: Array.isArray(puzzleSpec.text) ? puzzleSpec.text.map(String) : [String(puzzleSpec.text ?? '')],
    known_clues: known,
    options
  }
}

export function renderPuzzle(
  state: Record<string, any>,
  profileId: string,
  ghost: Record<string, any> | null,
  itemNameLookup?: (itemId: string) => string
): string {
  const puzzle = state.puzzle
  if (!puzzle) return ''
  const known = ghost ? knownCluesForGhost(ghost, state, profileId) : Number(puzzle.known_clues ?? 0)
  puzzle.known_clues = known
  const mood = CLUE_MOOD[Math.min(CLUE_MOOD.length - 1, known)]!

  const lines: string[] = [
    `【灵异遭遇 · ${puzzle.entity_name}｜${puzzle.mechanism}】`,
    ...(puzzle.text ?? []),
    '',
    `🔎 规律掌握：${known} 条线索 — ${mood}`,
    ''
  ]

  for (const opt of (puzzle.options ?? []) as PuzzleOptionView[]) {
    if (opt.kind === 'exit') {
      const need = Number(opt.need_clues ?? 1)
      const tags: string[] = [`生路｜需线索 ${need}，已掌握 ${known}`]
      if (opt.items?.length) {
        const names = opt.items.map(id => (itemNameLookup ? itemNameLookup(id) : id)).join('、')
        tags.push(`媒介/道具：${names}`)
      }
      lines.push(`${opt.index}. ${opt.label}（${tags.join('；')}）`)
    } else {
      lines.push(`${opt.index}. ${opt.label}`)
    }
  }

  lines.push(
    '',
    '➡️ 发送 `/鬼域 抉择 <序号>` 做出生死判断，或发送 `/鬼域 抉择 强攻` 指挥驭鬼正面交战。'
  )
  return lines.join('\n')
}

export function puzzleButtons(state: Record<string, any>): ButtonSpec[] {
  const options: PuzzleOptionView[] = state.puzzle?.options ?? []
  const buttons: ButtonSpec[] = options.slice(0, 4).map(opt => ({
    label: `${opt.index}. ${opt.label.slice(0, 10)}`,
    command: `/鬼域 抉择 ${opt.index}`
  }))
  buttons.push({ label: '正面强攻', command: '/鬼域 抉择 强攻' })
  return buttons.slice(0, 5)
}

export interface PuzzleResolution {
  ok: boolean
  fight?: boolean
  terminal: 'dead' | null
  message: string
}

export function resolvePuzzleChoice(
  state: Record<string, any>,
  profileId: string,
  rawChoice: string,
  ghost: Record<string, any> | null,
  isFinalNode: boolean,
  itemNameLookup?: (itemId: string) => string
): PuzzleResolution {
  const puzzle = state.puzzle
  if (state.phase !== 'puzzle' || !puzzle) {
    return { ok: false, terminal: null, message: '当前不在灵异抉择阶段。' }
  }

  const trimmed = rawChoice.trim()
  if (['强攻', '战斗', '开战', 'fight', 'attack'].includes(trimmed.toLowerCase())) {
    return { ok: true, fight: true, terminal: null, message: '' }
  }

  const options: PuzzleOptionView[] = puzzle.options ?? []
  const numeric = Number.parseInt(trimmed, 10)
  const option = Number.isInteger(numeric) && numeric >= 1 && numeric <= options.length
    ? options[numeric - 1]
    : options.find(item => item.id === trimmed || item.label === trimmed)

  if (!option) {
    return {
      ok: false,
      terminal: null,
      message: `未找到该选项。请发送 \`/鬼域 抉择 1~${options.length}\`，或 \`/鬼域 抉择 强攻\` 进入战斗。`
    }
  }

  const player = state.players?.[profileId]
  if (!player) return { ok: false, terminal: null, message: '玩家状态不存在。' }
  const known = ghost ? knownCluesForGhost(ghost, state, profileId) : Number(puzzle.known_clues ?? 0)

  // 1. 陷阱：确定性必死，整局终结（团队模式下全员团灭）
  if (option.kind === 'trap') {
    for (const member of Object.values(state.players ?? {}) as Record<string, any>[]) {
      member.hp = 0
      member.alive = false
    }
    state.puzzle = null
    state.phase = 'dead'
    return {
      ok: true,
      terminal: 'dead',
      message: [
        `💀 【触犯规律 · 必死结局】`,
        option.death_text ?? '你正面踩中了厉鬼的杀人规律，生机当场断绝。',
        '（鬼没有情绪，只按固定程序运行——下次进入前，先在周边地点调查清楚线索再做决定。）'
      ].join('\n')
    }
  }

  // 2. 生路：校验该鬼归属线索与所需灵异道具，不够则拦下不消耗
  if (option.kind === 'exit') {
    const need = Math.max(1, Number(option.need_clues ?? 1))
    if (known < need) {
      return {
        ok: false,
        terminal: null,
        message: `⚠️ 线索不足：这条生路需要对【${puzzle.entity_name}】掌握 ${need} 条规律线索，你当前只掌握 ${known} 条。盲目模仿只会死得更快——请改选稳妥项，或发送 \`/鬼域 抉择 强攻\`。`
      }
    }
    const inventory = (player.inventory ??= {})
    for (const itemId of option.items ?? []) {
      if (Number(inventory[itemId] ?? 0) < 1) {
        const name = itemNameLookup ? itemNameLookup(itemId) : itemId
        return {
          ok: false,
          terminal: null,
          message: `⚠️ 缺少关键灵异物品：【${name}】。无法执行该破局方案，请改选其他方式。`
        }
      }
    }

    // 扣除代价
    for (const itemId of option.items ?? []) {
      inventory[itemId] -= 1
    }
    const sanCost = Math.max(0, Number(option.san_cost ?? 6))
    const hpCost = Math.max(0, Number(option.hp_cost ?? 0))
    if (sanCost > 0) player.san = Math.max(0, Number(player.san ?? 0) - sanCost)
    if (hpCost > 0) player.hp = Math.max(1, Number(player.hp ?? 0) - hpCost)

    // 走通生路 = 洞察并成功反制该鬼的核心规律，打通撤离目标闭环
    const shared = (state.shared ??= {})
    const sharedRules: string[] = (shared.discovered_rules ??= [])
    const runRules: string[] = (shared.run_discovered_rules ??= [])
    const personalRules: string[] = (player.discovered_rules ??= [])
    const counterMap: Record<string, boolean> = (shared.rule_counteractions ??= {})
    const storyFlags: Record<string, any> = (shared.story_flags ??= {})

    const revealedNames: string[] = []
    for (const rule of ghost?.rules ?? []) {
      const ruleId = String(rule.id ?? '')
      if (!ruleId) continue
      if (!sharedRules.includes(ruleId)) sharedRules.push(ruleId)
      if (!runRules.includes(ruleId)) runRules.push(ruleId)
      if (!personalRules.includes(ruleId)) personalRules.push(ruleId)
      counterMap[ruleId] = true
      if (rule.story_flag_on_counteraction) {
        storyFlags[String(rule.story_flag_on_counteraction)] = true
      }
      revealedNames.push(String(rule.description ?? ruleId))
    }
    ;(shared.resolved_encounters ??= []).push(puzzle.encounter_id)

    state.puzzle = null
    state.phase = isFinalNode ? 'extraction' : 'explore'

    const costParts: string[] = []
    if (sanCost > 0) costParts.push(`SAN -${sanCost}`)
    if (hpCost > 0) costParts.push(`HP -${hpCost}`)
    if (option.items?.length) {
      costParts.push(
        `消耗 ${option.items.map(id => (itemNameLookup ? itemNameLookup(id) : id)).join('、')}`
      )
    }

    const lines = [
      `✅ 【洞察规律 · 生路破局】`,
      ...(option.lines ?? []),
      costParts.length ? `代价：${costParts.join('，')}。` : '',
      revealedNames.length ? `📖 已完整记录规律：${revealedNames[0]}` : '',
      isFinalNode ? '你已抵达撤离点，可以发送 `/鬼域 撤离`。' : '危机暂时解除，你可以继续探索或前进。'
    ].filter(Boolean)

    return { ok: true, terminal: null, message: lines.join('\n') }
  }

  // 3. 中性：勉强脱身退回探索，但鬼域压力上升，且未完成“破除规律”目标
  const sanCost = Math.max(0, Number(option.san_cost ?? 4))
  const pressureCost = Math.max(0, Number(option.pressure_cost ?? 8))
  if (sanCost > 0) player.san = Math.max(0, Number(player.san ?? 0) - sanCost)
  const nowPressure = tickPressure(state, pressureCost, `puzzle_neutral:${puzzle.encounter_id}`)

  const shared = (state.shared ??= {})
  ;(shared.bypassed_encounters ??= []).push(puzzle.encounter_id)
  state.route ??= {}
  const nodeIndex = Number(state.route.node_index ?? 0)
  state.route.node_index = Math.max(0, nodeIndex - 1)
  state.puzzle = null
  state.phase = 'explore'

  return {
    ok: true,
    terminal: null,
    message: [
      `⏸ 【暂时规避】`,
      ...(option.lines ?? []),
      `你避开了正面冲突，但并未真正解决源头（SAN -${sanCost}，侵蚀压力 +${pressureCost} → ${nowPressure}/100）。你退回了上一个地点；调查并准备好后，可以再次进入遭遇。`
    ].join('\n')
  }
}

export function validatePuzzleSpec(
  puzzle: any,
  ghostClueCount: number
): string[] {
  const errors: string[] = []
  if (!puzzle || typeof puzzle !== 'object' || Array.isArray(puzzle)) {
    return ['puzzle must be an object']
  }
  const traps = Array.isArray(puzzle.traps) ? puzzle.traps : []
  const neutral = Array.isArray(puzzle.neutral) ? puzzle.neutral : []
  const exits = Array.isArray(puzzle.exits) ? puzzle.exits : []
  if (traps.length < 1) errors.push('puzzle requires at least 1 trap option')
  if (neutral.length < 1) errors.push('puzzle requires at least 1 neutral option')
  if (exits.length < 1) errors.push('puzzle requires at least 1 exit option')
  const maxClues = Math.max(2, ghostClueCount)
  exits.forEach((exit: any, index: number) => {
    const need = Number(exit?.need_clues ?? 1)
    if (!Number.isInteger(need) || need < 1) {
      errors.push(`puzzle.exits[${index}].need_clues must be >= 1`)
    } else if (need > maxClues) {
      errors.push(`puzzle.exits[${index}].need_clues (${need}) exceeds ghost clue count (${maxClues})`)
    }
  })
  return errors
}
