/** 装配：注册表 + 存档 + 服务 + 指令。 */

import path from 'node:path'
import { ContentRegistry } from '../content/registry.ts'
import { CommandHandler } from '../handlers/commands.ts'
import { PartyRunService } from '../modes/party-run.ts'
import { SoloRunService } from '../modes/solo-run.ts'
import { GameRepository } from '../storage/repository.ts'
import { CONTENT_DIR, DATA_DIR, loadConfig, PLUGIN_DIR } from './config.ts'

export interface Game {
  registry: ContentRegistry
  repository: GameRepository
  handler: CommandHandler
}

let cached: Game | null = null

export function createGame(options: { packsRoot?: string; databasePath?: string; maxSlots?: number } = {}): Game {
  const config = loadConfig()
  const registry = new ContentRegistry(options.packsRoot ?? CONTENT_DIR)
  const issues = registry.load()
  if (issues.length) {
    const preview = issues.slice(0, 5).map(issue => `${issue.file}: ${issue.path}: ${issue.message}`).join('\n')
    throw new Error(`鬼域内容包校验失败（${issues.length} 项）：\n${preview}`)
  }
  const databasePath = options.databasePath ?? path.join(DATA_DIR, 'campaign.sqlite3')
  const repository = new GameRepository(databasePath)
  const solo = new SoloRunService(repository, registry, options.maxSlots ?? config.game.maxGhostSlots)
  const party = new PartyRunService(repository, registry)
  const handler = new CommandHandler(repository, registry, solo, party)
  cached = { registry, repository, handler }
  return cached
}

export function getGame(): Game {
  cached ??= createGame()
  return cached
}

export interface ReloadResult {
  ok: boolean
  packs: number
  objects: number
  issues: string[]
}

/**
 * 热重载内容包：重读 content/packs，校验通过后重建服务，复用同一个数据库连接。
 * 校验失败时保留旧注册表，避免把线上玩到一半的副本弄崩。
 */
export function reloadGame(): ReloadResult {
  const registry = new ContentRegistry(CONTENT_DIR)
  const issues = registry.load()
  if (issues.length) {
    return {
      ok: false,
      packs: 0,
      objects: 0,
      issues: issues.slice(0, 5).map(issue => `${issue.file} ${issue.path}: ${issue.message}`)
    }
  }
  const config = loadConfig()
  const repository = cached?.repository ?? new GameRepository(path.join(DATA_DIR, 'campaign.sqlite3'))
  const solo = new SoloRunService(repository, registry, config.game.maxGhostSlots)
  const party = new PartyRunService(repository, registry)
  const handler = new CommandHandler(repository, registry, solo, party)
  cached = { registry, repository, handler }
  return { ok: true, packs: registry.manifests.size, objects: registry.entries.size, issues: [] }
}

export function resetGame(): void {
  cached = null
}

export { CONTENT_DIR, DATA_DIR, PLUGIN_DIR }
