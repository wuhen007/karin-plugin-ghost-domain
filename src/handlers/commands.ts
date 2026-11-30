/** 指令分发与文案：对应 Python 版 handlers/commands.py。 */

import type { ContentRegistry } from '../content/registry.ts'
import type { ButtonSpec, GameResponse, Identity } from '../core/models.ts'
import { response } from '../core/models.ts'
import { reloadGame } from '../core/game.ts'
import { difficultyIsUnlocked } from '../engine/campaign.ts'
import { summary as dailySummary } from '../engine/daily.ts'
import { LEGACY_NAMES, domainAvailable, rankFor, unlockRequirements } from '../engine/progression.ts'
import { lifespanLabel } from '../engine/recovery.ts'
import type { PartyRunService } from '../modes/party-run.ts'
import type { SoloRunService } from '../modes/solo-run.ts'
import type { GameRepository } from '../storage/repository.ts'

const GROUP_ONLY = new Set(['加入', '出战', '准备', '开始任务', '离队'])

export interface DispatchContext {
  /** 是否管理员（由平台层的 isMaster / isAdmin / 白名单得出） */
  isAdmin?: boolean
}

const HELP = [
  '鬼域求生',
  '/鬼域 开始 — 接受总部招募并永久获得一只随机初始驭鬼',
  '/鬼域 章节 — 查看主线章节、解锁状态与可选势力副本',
  '/鬼域 存档 — 查看档案、代号评定、通关进度与结局',
  '/鬼域 委托 — 查看普通/困难委托解锁',
  '/鬼域 开局 七中学校 [单人|团队] [普通|困难] — 私聊默认单人',
  '/鬼域 前进 / 调查 / 交谈 / 选择 — 探索与剧情',
  '/鬼域 抉择 <序号|强攻> — 灵异规律遭遇与突发异象抉择（陷阱必死，生路需线索）',
  '/鬼域 观察 / 指挥 / 使用 / 捕获 / 护主 / 跳过 — 战斗',
  '/鬼域 死机 <鬼名> — 复苏 ≥70 且存在规则冲突时赌一次厉鬼死机',
  '/鬼域 撤退 / 撤离 / 放弃 — 结束本局',
  '/鬼域 图鉴 / 背包 / 状态 — 查询',
  '/鬼域 加入 / 出战 / 准备 / 开始任务 / 离队 — 团队大厅',
  '/鬼域 管理 状态|列表|重载|强退|清理 — 管理员'
].join('\n')

const ADMIN_HELP = [
  '鬼域求生 · 管理指令（仅管理员）',
  '/鬼域 管理 状态 — 内容包/档案/副本/按钮队列统计',
  '/鬼域 管理 列表 [数量] — 进行中的副本与卡住的玩家',
  '/鬼域 管理 重载 — 重新读取 content/packs（校验失败保留旧内容）',
  '/鬼域 管理 强退 <副本号前缀|全部 确认> — 强制结束并释放成员',
  '/鬼域 管理 清理 [天数] — 清过期按钮与旧回执（默认 7 天）',
  '',
  '权限来源：Karin 主人/机器人管理员、config.admin.users、config.admin.groups，',
  '以及群主/群管理（config.admin.allowGroupOwner，默认开启）。'
].join('\n')

export class CommandHandler {
  private readonly repository: GameRepository
  private readonly registry: ContentRegistry
  private readonly solo: SoloRunService
  private readonly party: PartyRunService

  constructor(repository: GameRepository, registry: ContentRegistry, solo: SoloRunService, party: PartyRunService) {
    this.repository = repository
    this.registry = registry
    this.solo = solo
    this.party = party
  }

  dispatch(identity: Identity, command: string, argument = '', context: DispatchContext = {}): GameResponse {
    const table: Record<string, () => GameResponse> = {
      帮助: () => response(HELP),
      管理: () => this.admin(identity, argument, Boolean(context.isAdmin)),
      开始: () => this.recruit(identity),
      开局: () => this.openRun(identity, argument),
      委托: () => this.contracts(identity),
      状态: () => this.status(identity),
      章节: () => this.chapters(identity),
      存档: () => this.save(identity),
      加入: () => this.join(identity, argument),
      准备: () => this.ready(identity),
      开始任务: () => this.startParty(identity),
      离队: () => this.leave(identity),
      放弃: () => this.abandon(identity),
      前进: () => this.adventure(identity, { type: 'forward' }),
      调查: () => this.adventure(identity, { type: 'investigate' }),
      交谈: () => this.talk(identity, argument),
      选择: () => this.choose(identity, argument),
      抉择: () => this.decide(identity, argument),
      选: () => this.decide(identity, argument),
      强攻: () => this.decide(identity, '强攻'),
      图鉴: () => this.journal(identity),
      出战: () => this.selectGhost(identity, argument),
      观察: () => this.adventure(identity, { type: 'observe', target: argument }),
      指挥: () => this.commandGhost(identity, argument),
      使用: () => this.useItem(identity, argument),
      捕获: () => this.capture(identity, argument),
      护主: () => this.adventure(identity, { type: 'guard' }),
      跳过: () => this.adventure(identity, { type: 'skip' }),
      死机: () => this.deadlock(identity, argument),
      撤退: () => this.adventure(identity, { type: 'retreat' }),
      撤离: () => this.adventure(identity, { type: 'extract' }),
      背包: () => this.inventory(identity)
    }
    if (!command) return response('发送 `/鬼域 帮助` 查看可用指令。')
    if (GROUP_ONLY.has(command) && !identity.groupId) return response('组队指令仅支持群聊；私聊可以使用总部、委托和单人副本指令。')
    const handler = table[command]
    return handler ? handler() : response('未识别的指令。发送 `/鬼域 帮助` 查看可用指令。')
  }

  // ==================== 管理指令 ====================

  admin(identity: Identity, argument: string, isAdmin: boolean): GameResponse {
    if (!isAdmin) {
      return response('❌ 管理指令仅限管理员使用。\n可在 `config/config.json` 的 `admin.users` 里加入你的 QQ 号，或由 Karin 主人直接执行。')
    }
    const parts = argument.trim().split(/\s+/).filter(Boolean)
    const sub = parts.shift() ?? ''
    if (!sub || sub === '帮助') return response(ADMIN_HELP)
    switch (sub) {
      case '状态':
        return this.adminStatus()
      case '列表':
        return this.adminList(parts[0])
      case '重载':
        return this.adminReload()
      case '强退':
        return this.adminForceEnd(parts)
      case '清理':
        return this.adminPrune(parts[0])
      default:
        return response(`未识别的管理子指令 \`${sub}\`。\n\n${ADMIN_HELP}`)
    }
  }

  private adminStatus(): GameResponse {
    const stats = this.repository.stats()
    const packs = this.registry.manifests.size
    const objects = this.registry.entries.size
    const domains = new Set(
      [...this.registry.entries.values()].filter(entry => entry.contentType === 'domains').map(entry => entry.data.id)
    ).size
    return response(
      [
        '🛠 运行状态',
        '━━━━━━━━━━━━',
        `内容包：${packs} 个包版本 / ${objects} 个对象 / ${domains} 个副本`,
        `档案：${stats.profiles} 份`,
        `副本：${stats.runs} 个（进行中 ${stats.activeRuns}）`,
        `按钮队列：${stats.pending} 待处理 / ${stats.receipts} 回执`,
        `数据库：${this.repository.databasePath}`
      ].join('\n')
    )
  }

  private adminList(limitArgument = ''): GameResponse {
    const limit = Math.max(1, Math.min(30, Number.parseInt(limitArgument, 10) || 10))
    const runs = this.repository.listActiveRuns(limit)
    if (!runs.length) return response('当前没有进行中的副本。')
    const lines = [`📋 进行中的副本（${runs.length}/${limit}）`, '━━━━━━━━━━━━']
    for (const run of runs) {
      const state = run.state ?? {}
      const route = state.route ?? {}
      const total = Array.isArray(route.node_ids) ? route.node_ids.length : 0
      const step = total ? Math.min(total, Number(route.node_index ?? 0) + 1) : 0
      const kind = run.kind === 'party' ? '团队' : '单人'
      const phase = run.status === 'lobby' ? '大厅' : total ? `进度 ${step}/${total}` : '进行中'
      lines.push(
        `${run.run_id.slice(0, 8)}｜${kind}｜${this.domainName(run.domain_id)}｜${phase}｜` +
          `${run.member_count} 人｜${this.relativeTime(Number(run.updated_at ?? 0)) || '刚刚'}`
      )
    }
    lines.push('', '强退：`/鬼域 管理 强退 <前 8 位>`；全部清掉用 `/鬼域 管理 强退 全部 确认`')
    return response(lines.join('\n'))
  }

  private adminReload(): GameResponse {
    const result = reloadGame()
    if (!result.ok) {
      return response(`❌ 内容包校验失败，已保留旧内容（${result.issues.length} 项）：\n${result.issues.join('\n')}`)
    }
    return response(`✅ 内容包已重载：${result.packs} 个包版本、${result.objects} 个对象。进行中的副本不受影响。`)
  }

  private adminForceEnd(parts: string[]): GameResponse {
    const target = (parts[0] ?? '').trim()
    if (!target) {
      return response('用法：`/鬼域 管理 强退 <副本号前 8 位>`，或 `/鬼域 管理 强退 全部 确认`。先用 `/鬼域 管理 列表` 查编号。')
    }
    if (target === '全部') {
      if (parts[1] !== '确认') {
        return response('这会结束本机器人上**所有**进行中的副本，请确认后发送 `/鬼域 管理 强退 全部 确认`。')
      }
      const runs = this.repository.listActiveRuns(200)
      let closed = 0
      for (const run of runs) {
        try {
          this.repository.forceEndRun(run.run_id)
          closed += 1
        } catch {
          // 已被并发结束的副本直接跳过
        }
      }
      return response(`已强制结束 ${closed} 个副本，相关玩家可以重新开局。`)
    }
    const matches = this.repository.findActiveRunsByPrefix(target)
    if (!matches.length) return response(`没有找到以 \`${target}\` 开头的进行中副本。`)
    if (matches.length > 1) {
      const preview = matches.slice(0, 5).map(run => run.run_id.slice(0, 12)).join('、')
      return response(`匹配到 ${matches.length} 个副本，请多输入几位：${preview}`)
    }
    const run = matches[0]!
    try {
      this.repository.forceEndRun(run.run_id)
    } catch (error) {
      return response(`❌ ${error instanceof Error ? error.message : '强制结束失败。'}`)
    }
    return response(
      `已强制结束副本 ${run.run_id.slice(0, 8)}（${run.kind === 'party' ? '团队' : '单人'}·${this.domainName(run.domain_id)}），` +
        `${run.member_count} 名成员已释放。`
    )
  }

  private adminPrune(daysArgument = ''): GameResponse {
    const days = Math.max(1, Math.min(90, Number.parseInt(daysArgument, 10) || 7))
    const removed = this.repository.pruneActions(days)
    return response(`已清理过期按钮 ${removed.pending} 条、${days} 天前的回执 ${removed.receipts} 条。`)
  }

  private relativeTime(timestamp: number): string {
    if (!timestamp) return ''
    const seconds = Math.max(0, Math.floor(Date.now() / 1000 - timestamp))
    if (seconds < 60) return `${seconds} 秒前`
    if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`
    if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`
    return `${Math.floor(seconds / 86400)} 天前`
  }

  recruit(identity: Identity): GameResponse {
    const result = this.solo.recruit(identity)
    if (!result.ok) return response(`❌ ${result.message}`)
    const lines = [`✅ ${result.message}`]
    if (identity.groupId) lines.push('➡️ 下一步：发送 `/鬼域 委托` 查看难度，或 `/鬼域 开局 七中学校 单人 普通` 直接开始。')
    else lines.push('➡️ 下一步：私聊发送 `/鬼域 委托`，或直接 `/鬼域 开局 七中学校` 开始普通单人副本。')
    return response(lines.join('\n'))
  }

  openRun(identity: Identity, request: string): GameResponse {
    const active = this.repository.getActiveRun(identity)
    if (active) {
      if (active.adapter_id !== identity.botId || active.group_id !== identity.groupId) return response(`你已有进行中的副本，请回发起群继续：群号 ${active.group_id}。`)
      return this.runStatus(identity, active)
    }
    const profile = this.repository.getProfile(identity)
    if (!profile || !(profile.payload.owned_ghost_ids ?? []).length) return response('请先发送 `/鬼域 开始` 接受总部招募并获得初始驭鬼。')

    const parts = request.trim().split(/\s+/).filter(Boolean)
    const difficultyNames: Record<string, string> = { 普通: 'normal', normal: 'normal', 困难: 'hard', hard: 'hard' }
    const modeNames: Record<string, string> = { 单人: 'solo', solo: 'solo', 团队: 'party', party: 'party' }
    let difficulty: string | undefined
    let mode: string | undefined
    for (let i = 0; i < 2 && parts.length; i += 1) {
      const last = parts[parts.length - 1]!.toLowerCase()
      if (!difficulty && difficultyNames[last]) difficulty = difficultyNames[last]
      else if (!mode && modeNames[last]) mode = modeNames[last]
      else break
      parts.pop()
    }
    const domainName = parts.join(' ') || '七中学校'
    const domain = this.registry.findDomain(domainName)
    if (!domain) return response(`暂未找到副本 \`${domainName}\`。发送 \`/鬼域 委托\` 查看可用委托。`)
    if (!domainAvailable(profile.payload, domain.data)) {
      const required = unlockRequirements(domain.data).map(id => this.domainName(id))
      return response(`\`${domain.data.name ?? domainName}\` 尚未解锁。请先通关：${required.join('、') || '前置章节'}。发送 \`/鬼域 章节\` 查看进度。`)
    }
    const levels = domain.data.difficulty_levels ?? { normal: { unlocked_by_default: true } }
    const selected = difficulty ? [difficulty] : Object.keys(levels)
    const unlocked = selected.filter(level => level in levels && difficultyIsUnlocked(profile.payload, domain.data, level))
    if (difficulty && !unlocked.includes(difficulty)) return response(`\`${difficulty}\` 难度尚未解锁。发送 \`/鬼域 委托\` 查看解锁进度。`)

    if (!identity.groupId && mode === 'party') return response('团队副本需要在群中开局；私聊仅支持单人副本。')
    if (!identity.groupId && !mode) mode = 'solo'

    if (mode === 'solo' && (domain.data.supported_modes ?? []).includes('solo')) {
      const result = this.solo.create(identity, domain.data.id, domain.packId, domain.version, unlocked[0]!)
      return response(result.message)
    }
    if (mode === 'party' && (domain.data.supported_modes ?? []).includes('party')) {
      const result = this.party.create(identity, domain.data.id, domain.packId, domain.version, unlocked[0]!)
      return response(result.message)
    }
    const buttons: ButtonSpec[] = []
    for (const level of unlocked) {
      const label = level === 'hard' ? '困难' : '普通'
      buttons.push({ label: `${label}·单人`, command: `/鬼域 开局 ${domain.data.name} 单人 ${label}` })
      if (identity.groupId) buttons.push({ label: `${label}·团队`, command: `/鬼域 开局 ${domain.data.name} 团队 ${label}` })
    }
    return response(`选择委托的处理方式与难度。\n文字开局：\`/鬼域 开局 ${domain.data.name} 单人 普通\`。`, buttons.slice(0, 5))
  }

  contracts(identity: Identity): GameResponse {
    const profile = this.repository.getProfile(identity)
    if (!profile) return response('尚未建立总部档案。先发送 `/鬼域 开始` 招募初始驭鬼。')
    const domain = this.registry.findDomain('七中学校')
    if (!domain) return response('总部当前没有可用委托。')
    const resources = profile.payload.campaign_resources ?? {}
    const lines = ['📋 总部委托｜七中学校', '━━━━━━━━━━━━', `💠 魂晶：${Number(resources.soul_shards ?? 0)}`, '']
    const buttons: ButtonSpec[] = []
    for (const level of Object.keys(domain.data.difficulty_levels ?? {})) {
      const unlocked = difficultyIsUnlocked(profile.payload, domain.data, level)
      const label = level === 'hard' ? '困难' : '普通'
      lines.push(`${unlocked ? '✅' : '🔒'} ${label}｜${unlocked ? '已解锁' : '未解锁'}`)
      if (unlocked) {
        buttons.push({ label: `${label}·单人`, command: `/鬼域 开局 ${domain.data.name} 单人 ${label}` })
        if (identity.groupId) buttons.push({ label: `${label}·团队`, command: `/鬼域 开局 ${domain.data.name} 团队 ${label}` })
      }
    }
    lines.push('', '➡️ 发送 `/鬼域 章节` 查看 15 章主线与可选副本。')
    return response(lines.join('\n'), buttons.slice(0, 5))
  }

  chapters(identity: Identity): GameResponse {
    const profile = this.repository.getProfile(identity)
    if (!profile) return response('尚未建立总部档案。先发送 `/鬼域 开始` 接受招募。')
    const payload = profile.payload
    const completed: string[] = payload.completed_domains ?? []
    const domains = this.registry.latestDomains()
    const main = domains.filter(domain => !domain.unlock?.optional).sort((a, b) => Number(a.chapter ?? 999) - Number(b.chapter ?? 999))
    const side = domains.filter(domain => domain.unlock?.optional)
    const lines = ['📖 主线章节', '━━━━━━━━━━━━']
    main.forEach((domain, index) => {
      const marker = completed.includes(domain.id) ? '✅' : domainAvailable(payload, domain) ? '🔓' : '🔒'
      lines.push(`${marker} ${index + 1}. ${domain.name}`)
      if (marker === '🔒') lines.push(`　需通关：${unlockRequirements(domain).map(id => this.domainName(id)).join('、') || '前置章节'}`)
    })
    if (side.length) {
      lines.push('', '🗂 可选副本（势力与组织，随时可进）', '━━━━━━━━━━━━')
      for (const domain of side) lines.push(`· ${domain.name}`)
    }
    lines.push('', `当前代号：${rankFor(payload)}｜已通关 ${completed.length}/${main.length}`, '➡️ `/鬼域 开局 <章节名> 单人 普通`')
    return response(lines.join('\n'))
  }

  save(identity: Identity): GameResponse {
    const profile = this.repository.getProfile(identity)
    if (!profile) return response('尚未建立总部档案。先发送 `/鬼域 开始` 接受招募。')
    const payload = profile.payload
    const resources = payload.campaign_resources ?? {}
    const owned: string[] = payload.owned_ghost_ids ?? []
    const main = this.registry.latestDomains().filter(domain => !domain.unlock?.optional)
    const lines = [
      '🗂 个人存档', '━━━━━━━━━━━━',
      `档案号：${String(profile.profile_id).slice(0, 8)}（${profile.adapter_name}）`,
      `代号评定：${rankFor(payload)}`,
      `魂晶：${Number(resources.soul_shards ?? 0)}`,
      `永久驭鬼：${owned.map(id => this.ghostName(id)).join('、') || '无'}`,
      `规律图鉴：${(payload.discovered_rules ?? []).length} 条`,
      `已通关：${(payload.completed_domains ?? []).length}/${main.length}`
    ]
    const started = Number(payload.lifespan_started_at ?? profile.created_at ?? Date.now() / 1000)
    const total = Number(payload.lifespan_days ?? 90)
    const remaining = Math.max(0, Math.trunc(total - Math.max(0, (Date.now() / 1000 - started) / 86400)))
    lines.push(`剩余寿命：${lifespanLabel(remaining)}（上限 ${lifespanLabel(total)}）`)
    lines.push(`今日行动：${dailySummary(payload, owned.length, false)}`)
    const abilities: string[] = payload.unlocked_abilities ?? []
    if (abilities.length) lines.push(`七老传承：${abilities.map(id => LEGACY_NAMES[id] ?? id).join('、')}`)
    if (payload.ending) lines.push(`结局：${payload.ending.title}（已达成）`)
    lines.push('', `数据库：${this.repository.databasePath}`)
    return response(lines.join('\n'))
  }

  status(identity: Identity): GameResponse {
    const run = this.repository.getActiveRun(identity)
    if (run) return this.runStatus(identity, run)
    const profile = this.repository.getProfile(identity)
    if (!profile) return response('尚未建立总部档案。发送 `/鬼域 开始` 开始招募。')
    return response(`总部个人档案\n永久驭鬼：${(profile.payload.owned_ghost_ids ?? []).length} 只\n已发现规律：${(profile.payload.discovered_rules ?? []).length} 条\n当前没有进行中的副本。`)
  }

  join(identity: Identity, inviteCode: string): GameResponse {
    return response(this.party.join(identity, inviteCode).message)
  }

  ready(identity: Identity): GameResponse {
    return response(this.party.ready(identity).message)
  }

  startParty(identity: Identity): GameResponse {
    const result = this.party.start(identity)
    return result.ok ? this.party.responseAfterAction(identity, result.message) : response(result.message)
  }

  selectGhost(identity: Identity, ghostName: string): GameResponse {
    if (!ghostName) return response('格式：`/鬼域 出战 <个人档案中已拥有的鬼名>`。')
    return response(this.party.selectGhost(identity, ghostName).message)
  }

  leave(identity: Identity): GameResponse {
    const run = this.repository.getActiveRun(identity)
    if (!run) return response('你当前没有进行中的副本。')
    if (run.kind === 'solo') return response('单人副本请使用 `/鬼域 撤退` 或 `/鬼域 放弃`。')
    if (run.status !== 'lobby') return response('团队副本开始后不能离队。')
    return response('确认离开待组队大厅？', [{ label: '确认离队', command: '/鬼域 离队 确认' }])
  }

  abandon(identity: Identity): GameResponse {
    const run = this.repository.getActiveRun(identity)
    if (!run) return response('你当前没有进行中的副本。')
    if (!identity.messageId || run.kind === 'solo') {
      const result = this.solo.confirmAbandon(identity)
      return response(result.message)
    }
    return response('放弃副本会结束当前 Run；个人档案不会删除。', [{ label: '确认放弃', command: '/鬼域 放弃 确认' }])
  }

  forward(identity: Identity): GameResponse {
    return this.adventure(identity, { type: 'forward' })
  }

  investigate(identity: Identity): GameResponse {
    return this.adventure(identity, { type: 'investigate' })
  }

  talk(identity: Identity, name: string): GameResponse {
    if (!name) return response('格式：`/鬼域 交谈 <人物名>`。')
    const run = this.repository.getActiveRun(identity)
    if (!run) return response('当前没有进行中的副本。')
    return run.kind === 'party' ? this.party.dialogueResponse(identity, name) : this.solo.dialogueResponse(identity, name)
  }

  choose(identity: Identity, argument: string): GameResponse {
    const parts = argument.trim().split(/\s+/).filter(Boolean)
    if (parts.length === 1) {
      const run = this.repository.getActiveRun(identity)
      if (run && ['puzzle', 'situation'].includes(String(run.state?.phase ?? ''))) {
        return this.decide(identity, parts[0]!)
      }
    }
    if (parts.length !== 2) return response('格式：`/鬼域 选择 <人物ID> <选项ID>`（若处于灵异遭遇抉择中，请用 `/鬼域 抉择 <序号>`）。')
    return this.adventure(identity, { type: 'story_choice', character_id: parts[0], choice_id: parts[1] })
  }

  decide(identity: Identity, argument: string): GameResponse {
    const choice = argument.trim()
    if (!choice) return response('格式：`/鬼域 抉择 <序号>`，或 `/鬼域 抉择 强攻` 正面交战。')
    return this.adventure(identity, { type: 'choice_card', choice })
  }

  commandGhost(identity: Identity, argument: string): GameResponse {
    const parts = argument.split(/\s+/, 4)
    if (parts.length < 2) return response('格式：`/鬼域 指挥 <槽位> <攻击|技能|护主|护送后撤|跳过> [目标或技能名]`。')
    const slot = Number(parts[0])
    if (!Number.isInteger(slot)) return response('驭鬼槽位请填写数字，例如 `/鬼域 指挥 1 攻击 敲门鬼`。')
    const verb = parts[1]!
    const rest = parts.slice(2)
    const action: Record<string, any> = { slot }
    if (['攻击', 'attack'].includes(verb)) Object.assign(action, { type: 'attack', target: rest[0] ?? '' })
    else if (['技能', 'skill'].includes(verb)) {
      Object.assign(action, { type: 'skill', skill_id: rest[0] ?? '' })
      if (rest.length > 1) action.target = rest[1]
    } else if (['护主', 'guard'].includes(verb)) action.type = 'guard'
    else if (['护送后撤', '后撤', 'escort'].includes(verb)) action.type = 'escort_retreat'
    else if (['跳过', '防守', 'skip'].includes(verb)) action.type = 'skip'
    else return response('未知驭鬼指令；可用：攻击、技能、护主、护送后撤、跳过。')
    return this.adventure(identity, action)
  }

  useItem(identity: Identity, argument: string): GameResponse {
    const parts = argument.split(/\s+/, 2)
    if (!parts.length || !parts[0]) return response('格式：`/鬼域 使用 <道具名> [玩家|鬼名]`。')
    const action: Record<string, any> = { type: 'item', item_id: parts[0] }
    if (parts.length > 1) action.target = parts[1]
    return this.adventure(identity, action)
  }

  capture(identity: Identity, argument: string): GameResponse {
    const parts = argument.split(/\s+/, 2)
    if (!parts.length || !parts[0]) return response('格式：`/鬼域 捕获 <鬼名> [坟土|棺材钉]`。')
    const action: Record<string, any> = { type: 'capture', target: parts[0] }
    if (parts.length > 1) action.item_id = parts[1]
    return this.adventure(identity, action)
  }

  deadlock(identity: Identity, target: string): GameResponse {
    if (!target) return response('格式：`/鬼域 死机 <已驾驭的鬼名>`；需要该鬼复苏 ≥70% 且存在冲突对象。')
    return this.adventure(identity, { type: 'deadlock', target })
  }

  journal(identity: Identity): GameResponse {
    const profile = this.repository.getProfile(identity)
    if (!profile) return response('尚未建立个人档案。')
    const rules: string[] = profile.payload.discovered_rules ?? []
    if (!rules.length) return response('规律图鉴尚为空。')
    const lines = rules.map(ruleId => {
      for (const entry of this.registry.entries.values()) {
        if (entry.contentType !== 'ghosts') continue
        const rule = (entry.data.rules ?? []).find((item: any) => item.id === ruleId)
        if (rule) return `- ${entry.data.name}：${rule.description}`
      }
      return `- ${ruleId}`
    })
    return response(`永久规律图鉴：\n${lines.join('\n')}`)
  }

  inventory(identity: Identity): GameResponse {
    const run = this.repository.getActiveRun(identity)
    if (!run) return response('当前没有进行中的副本。')
    const profile = this.repository.getProfile(identity)
    const player = run.state.players?.[profile?.profile_id] ?? {}
    const inventory = player.inventory ?? {}
    const entries = Object.entries(inventory)
    if (!entries.length) return response('本局背包为空。')
    const lines = entries.map(([itemId, count]) => {
      const entry = this.registry.get('items', itemId, run.pack_id, run.pack_version)
      return `${entry?.data.name ?? itemId} ×${count}`
    })
    return response(`本局背包：\n${lines.join('\n')}`)
  }

  private adventure(identity: Identity, action: Record<string, any>): GameResponse {
    const run = this.repository.getActiveRun(identity)
    if (run && run.kind === 'party') return this.party.performTextAction(identity, action)
    return this.solo.performTextAction(identity, action)
  }

  private runStatus(identity: Identity, run: Record<string, any>): GameResponse {
    if (run.kind === 'solo') {
      if (run.state.phase === 'battle') return this.solo.responseAfterAction(identity, `已恢复战斗。${this.solo.battleStatusText(run)}`)
      const nodes: any[] = this.registry.get('domains', run.domain_id, run.pack_id, run.pack_version)?.data.nodes ?? []
      const location = nodes[Number(run.state.route?.node_index ?? 0)]?.name ?? '未知地点'
      if (run.state.phase === 'puzzle' || run.state.phase === 'situation') {
        return this.solo.responseAfterAction(identity, `单人副本（${run.invite_code}）｜地点：${location}`)
      }
      if (run.state.phase === 'extraction') return this.solo.responseAfterAction(identity, `你已到达【${location}】，可以安全撤离。`)
      const variantName = run.state.shared?.variant?.name ? `\n现场实况：${run.state.shared.variant.name}` : ''
      return this.solo.responseAfterAction(
        identity,
        `单人副本（${run.invite_code}）\n地点：${location}${variantName}\n发送 \`/鬼域 调查\` 搜集规律线索，\`/鬼域 前进\` 向深处推进，或 \`/鬼域 背包\` 查看补给。`
      )
    }
    if (run.status === 'active') return this.party.statusResponse(identity)
    return response(`团队副本（待组队）\n邀请码：${run.invite_code}\n队员（${run.member_count}/4）\n准备：${run.ready_count}/${run.member_count}`)
  }

  private domainName(domainId: string): string {
    return String(this.registry.latestDomains().find(item => item.id === domainId)?.name ?? domainId)
  }

  private ghostName(ghostId: string): string {
    for (const entry of this.registry.entries.values()) {
      if (entry.contentType === 'ghosts' && entry.data.id === ghostId) return String(entry.data.name ?? ghostId)
    }
    return ghostId
  }
}
