/**
 * 内容包生成器（纯 TS 版）：content/canon/*.json → content/packs/<domain>/1.0.0/*.json
 *
 * 设计要点：
 * - **数据单一事实源**：正典数据在 `content/canon/`，本脚本只做组装，不再内嵌数据表。
 * - **幂等 + 最小写入**：目标文件与现有内容语义相等时跳过，避免整库格式化 diff。
 * - **不触碰** `seven_school`：那是人工维护的黄金基线，只生成 canon 里的 25 个副本。
 * - `--check` 只比对不写盘，有差异时以退出码 1 结束，可直接进 CI。
 *
 * 用法：
 *   node --experimental-strip-types --no-warnings scripts/build-content.ts
 *   node --experimental-strip-types --no-warnings scripts/build-content.ts --check
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const CANON_DIR = path.join(ROOT, 'content', 'canon')
const PACKS_DIR = path.join(ROOT, 'content', 'packs')

const PACK_VERSION = '1.0.0'
const ENGINE_VERSION = '>=0.3.0'
const DEEP_PACK = 'faction_archive'

type Json = Record<string, any>

function readCanon<T = Json[]>(name: string): T {
  const file = path.join(CANON_DIR, `${name}.json`)
  if (!fs.existsSync(file)) throw new Error(`缺少正典数据：${file}`)
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T
}

function deepEqual(a: any, b: any): boolean {
  if (a === b) return true
  if (typeof a !== typeof b) return false
  if (a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((item, index) => deepEqual(item, b[index]))
  }
  if (typeof a === 'object') {
    const aKeys = Object.keys(a)
    const bKeys = Object.keys(b)
    if (aKeys.length !== bKeys.length) return false
    return aKeys.every(key => Object.prototype.hasOwnProperty.call(b, key) && deepEqual(a[key], b[key]))
  }
  return false
}

type SyncState = 'same' | 'new' | 'changed'

function syncFile(file: string, data: any, write: boolean): SyncState {
  if (fs.existsSync(file)) {
    try {
      if (deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), data)) return 'same'
    } catch {
      // 坏文件按“需要重写”处理
    }
    if (write) fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
    return 'changed'
  }
  if (write) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  }
  return 'new'
}

function walkFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  const result: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) result.push(...walkFiles(full))
    else result.push(full)
  }
  return result
}

function pruneEmptyDirs(dir: string): void {
  if (!fs.existsSync(dir)) return
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const full = path.join(dir, entry.name)
    pruneEmptyDirs(full)
    if (fs.readdirSync(full).length === 0) fs.rmdirSync(full)
  }
}

function effectRefs(effects: any, key: string): string[] {
  if (!Array.isArray(effects)) return []
  return effects.filter(effect => effect && typeof effect === 'object' && key in effect).map(effect => String(effect[key]))
}

const GHOSTS = readCanon<Json[]>('ghosts')
const ITEMS = readCanon<Json[]>('items')
const DOMAINS = readCanon<Json[]>('domains')
const CHARACTERS = readCanon<Json[]>('characters')
const STORIES = readCanon<Json[]>('stories')

const GHOST_BY_ID = new Map(GHOSTS.map(ghost => [String(ghost.id), ghost]))
const ITEM_BY_ID = new Map(ITEMS.map(item => [String(item.id), item]))
const RULE_OWNER = new Map<string, string>()
for (const ghost of GHOSTS) {
  for (const rule of ghost.rules ?? []) RULE_OWNER.set(String(rule.id), String(ghost.id))
}

function nodeDict(node: any[]): Json {
  const [id, name, tags, clue, light, distance] = node
  return { id, name, tags, environment: { light, distance }, clues: [clue] }
}

function encounterDicts(domain: Json): Json[] {
  return (domain.encounters ?? []).map(([id, location, refs]: any[]) => ({
    id,
    location_ref: location,
    enemy_refs: (refs ?? []).map(([ghostRef, quantity]: any[]) => ({ ghost_ref: ghostRef, quantity }))
  }))
}

function hardEncounters(domain: Json): Json[] {
  const byId = new Map<string, any[]>()
  for (const [id, location, refs] of domain.encounters ?? []) byId.set(String(id), [location, refs])
  const result: Json[] = []
  for (const id of domain.hard_extra ?? []) {
    const found = byId.get(String(id))
    if (!found) continue
    const [location, refs] = found
    result.push({
      id: `${id}_hard`,
      location_ref: location,
      enemy_refs: (refs ?? []).map(([ghostRef, quantity]: any[]) => ({ ghost_ref: ghostRef, quantity }))
    })
  }
  return result
}

function goalDicts(domain: Json): Json[] {
  const firstEncounter = domain.encounters?.[0]
  const bossGhost = firstEncounter?.[2]?.[0]?.[0] ?? ''
  const bossName = GHOST_BY_ID.get(String(bossGhost))?.name ?? '首领'
  const lastNode = domain.nodes[domain.nodes.length - 1][0]
  return [
    {
      id: `${domain.id}_rule`,
      description: `发现${bossName}的杀人规律。`,
      conditions: [{ type: 'rule_discovered', rule_ref: domain.boss_rule }]
    },
    {
      id: `${domain.id}_clues`,
      description: '调查至少 2 条地点线索。',
      conditions: [{ type: 'counter_at_least', counter: 'clues_found', value: 2 }]
    },
    {
      id: `${domain.id}_exit`,
      description: '抵达撤离点。',
      conditions: [{ type: 'location_is', location_ref: lastNode }]
    }
  ]
}

function domainDict(domain: Json): Json {
  const lastNode = domain.nodes[domain.nodes.length - 1][0]
  const record: Json = {
    id: domain.id,
    schema_version: 1,
    name: domain.name,
    aliases: [String(domain.name).split('·').pop()],
    description: domain.description,
    chapter: domain.chapter,
    supported_modes: ['solo', 'party'],
    party_size: { min: 2, max: 4 },
    mission_kit: (domain.kit ?? []).map((item: string) => ({ item_ref: item, quantity: 1 })),
    nodes: domain.nodes.map(nodeDict),
    encounters: encounterDicts(domain),
    goals: goalDicts(domain),
    difficulty_levels: {
      normal: {
        unlocked_by_default: true,
        minimum_party_actions: Number(domain.min_party_actions ?? 2),
        rewards: [{ type: 'resource_reward', resource: 'soul_shards', amount: 2 }],
        unlocks: ['hard']
      },
      hard: {
        unlocked_by_default: false,
        minimum_party_actions: 2,
        rewards: [{ type: 'resource_reward', resource: 'soul_shards', amount: 4 }],
        unlocks: []
      }
    },
    difficulty_variants: {
      hard: {
        mission_kit_remove: [],
        extra_encounters: hardEncounters(domain),
        enemy_behavior_overrides: {}
      }
    },
    unlock: {
      optional: domain.optional,
      requires_completed: [],
      unlocks: domain.unlocks ?? [],
      requires_clues: Number(domain.requires_clues ?? 0)
    },
    extraction: { location_ref: lastNode }
  }
  if (domain.ending) record.ending = { text: domain.ending, title: '第四种存在' }
  if (Array.isArray(domain.variants) && domain.variants.length) record.variants = domain.variants
  if (Array.isArray(domain.situations) && domain.situations.length) record.situations = domain.situations
  return record
}

function characterDict(character: Json): Json {
  return {
    id: character.id,
    schema_version: 1,
    name: character.name,
    description: character.description,
    domain_ref: character.domain,
    location_ref: character.location,
    dialogue_nodes: [
      {
        id: `${character.id}_first`,
        text: character.text,
        conditions: [],
        choices: (character.choices ?? []).map((choice: any[]) => ({
          id: choice[0],
          label: choice[1],
          text: choice[2],
          effects: choice[3],
          ...(choice.length > 4 ? { conditions: choice[4] } : {})
        }))
      }
    ]
  }
}

function storyDict(story: Json): Json {
  return {
    id: story.id,
    schema_version: 1,
    name: story.name,
    description: story.description,
    domain_ref: story.domain,
    trigger: { conditions: [] },
    nodes: (story.nodes ?? []).map(([id, location, text, effects, conditions]: any[]) => ({
      id,
      location_ref: location,
      text,
      once: true,
      conditions,
      effects
    }))
  }
}

export interface BuildStats {
  packs: number
  files: number
  written: number
  unchanged: number
  removed: number
  changedPacks: string[]
}

export function buildContent(options: { write?: boolean; packsRoot?: string } = {}): BuildStats {
  const write = options.write !== false
  const packsRoot = options.packsRoot ?? PACKS_DIR
  const order = DOMAINS.filter(domain => !domain.optional).map(domain => String(domain.id))
  const stats: BuildStats = { packs: 0, files: 0, written: 0, unchanged: 0, removed: 0, changedPacks: [] }

  for (const domain of DOMAINS) {
    const domainId = String(domain.id)
    const packDir = path.join(packsRoot, domainId, PACK_VERSION)
    const domainCharacters = CHARACTERS.filter(character => character.domain === domainId)
    const domainStories = STORIES.filter(story => story.domain === domainId)

    const ghostIds: string[] = []
    for (const [, , refs] of domain.encounters ?? []) {
      for (const [ghostId] of refs ?? []) if (!ghostIds.includes(String(ghostId))) ghostIds.push(String(ghostId))
    }
    for (const ruleId of collectRefs(domainCharacters, domainStories, 'rule_ref').sort()) {
      const owner = RULE_OWNER.get(ruleId)
      if (owner && !ghostIds.includes(owner)) ghostIds.push(owner)
    }
    if (!ghostIds.length) throw new Error(`${domainId} has no encounter ghosts`)

    const itemIds: string[] = [...(domain.kit ?? [])].map(String)
    for (const ref of collectRefs(domainCharacters, domainStories, 'item_ref').sort()) {
      if (!itemIds.includes(ref)) itemIds.push(ref)
    }
    for (const ghostId of ghostIds) {
      const ghost = GHOST_BY_ID.get(ghostId)
      for (const exit of ghost?.puzzle?.exits ?? []) {
        for (const item of exit.items ?? []) if (!itemIds.includes(String(item))) itemIds.push(String(item))
      }
    }
    for (const variant of domain.variants ?? []) {
      for (const patch of Object.values(variant.puzzle_overrides ?? {}) as any[]) {
        for (const exit of patch?.exits ?? []) {
          for (const item of exit.items ?? []) if (!itemIds.includes(String(item))) itemIds.push(String(item))
        }
      }
    }
    for (const sit of domain.situations ?? []) {
      for (const opt of sit.options ?? []) {
        if (opt.item_cost && !itemIds.includes(String(opt.item_cost))) itemIds.push(String(opt.item_cost))
        if (opt.item_gain && !itemIds.includes(String(opt.item_gain))) itemIds.push(String(opt.item_gain))
      }
    }

    if (domainId === DEEP_PACK) {
      ghostIds.splice(0, ghostIds.length, ...GHOSTS.map(ghost => String(ghost.id)))
      itemIds.splice(0, itemIds.length, ...ITEMS.map(item => String(item.id)))
    }

    const missingGhosts = ghostIds.filter(id => !GHOST_BY_ID.has(id))
    if (missingGhosts.length) throw new Error(`${domainId} references unknown ghosts: ${missingGhosts.join(', ')}`)
    const missingItems = itemIds.filter(id => !ITEM_BY_ID.has(id))
    if (missingItems.length) throw new Error(`${domainId} references unknown items: ${missingItems.join(', ')}`)

    const domainRecord = domainDict(domain)
    if (!domain.optional) {
      const position = order.indexOf(domainId)
      domainRecord.unlock.requires_completed = [position === 0 ? 'seven_school' : order[position - 1]]
    }

    const manifest = {
      pack_id: domainId,
      version: PACK_VERSION,
      schema_version: 1,
      requires_engine_version: ENGINE_VERSION,
      name: domain.name,
      description: domain.description,
      chapter: domain.chapter,
      optional: domain.optional,
      starter_ghost_pool: [{ ghost_ref: ghostIds[0], weight: 1 }]
    }

    const files = new Map<string, any>()
    files.set('manifest.json', manifest)
    files.set(`domains/${domainId}.json`, domainRecord)
    for (const ghostId of ghostIds) files.set(`ghosts/${ghostId}.json`, GHOST_BY_ID.get(ghostId))
    for (const itemId of itemIds) files.set(`items/${itemId}.json`, ITEM_BY_ID.get(itemId))
    for (const character of domainCharacters) files.set(`characters/${character.id}.json`, characterDict(character))
    for (const story of domainStories) files.set(`stories/${story.id}.json`, storyDict(story))

    let packChanged = false
    for (const [relative, data] of files) {
      const state = syncFile(path.join(packDir, relative), data, write)
      stats.files += 1
      if (state === 'same') stats.unchanged += 1
      else {
        stats.written += 1
        packChanged = true
      }
    }

    for (const existing of walkFiles(packDir)) {
      const relative = path.relative(packDir, existing).split(path.sep).join('/')
      if (files.has(relative)) continue
      stats.removed += 1
      packChanged = true
      if (write) fs.rmSync(existing)
    }
    if (write) pruneEmptyDirs(packDir)

    if (packChanged) stats.changedPacks.push(domainId)
    stats.packs += 1
  }

  return stats
}

function collectRefs(characters: Json[], stories: Json[], key: string): string[] {
  const refs = new Set<string>()
  for (const character of characters) {
    for (const choice of character.choices ?? []) for (const ref of effectRefs(choice[3], key)) refs.add(ref)
  }
  for (const story of stories) {
    for (const node of story.nodes ?? []) for (const ref of effectRefs(node[3], key)) refs.add(ref)
  }
  return [...refs]
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const check = process.argv.includes('--check')
  const stats = buildContent({ write: !check })
  const mode = check ? 'check' : 'build'
  console.log(
    `[${mode}] ${stats.packs} 个副本 / ${stats.files} 个文件：` +
      `${check ? '待写入' : '写入'} ${stats.written}，未变 ${stats.unchanged}，删除 ${stats.removed}`
  )
  if (stats.changedPacks.length) {
    console.log(`  有差异的副本：${stats.changedPacks.join(', ')}`)
  } else {
    console.log('  内容包与 content/canon 完全一致。')
  }
  if (check && (stats.written || stats.removed)) process.exit(1)
}
