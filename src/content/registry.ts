/** 内容包加载与校验：对应 Python 版 content_registry.py。 */

import fs from 'node:fs'
import path from 'node:path'
import type { ContentEntry, ValidationIssue } from '../core/models.ts'
import { allCluesOfGhost, validatePuzzleSpec } from '../engine/puzzle.ts'

const CONTENT_TYPES: Record<string, Record<string, string>> = {
  domains: { chapter: 'int', supported_modes: 'list', party_size: 'dict', mission_kit: 'list', nodes: 'list', goals: 'list', encounters: 'list' },
  ghosts: { stats: 'dict', capture_threshold: 'number', capture_difficulty: 'number', base_loyalty: 'number', starter_weight: 'number', skills: 'list', rules: 'list', behavior: 'dict' },
  items: { target_types: 'list', uses: 'int', effects: 'list' },
  characters: { domain_ref: 'string', location_ref: 'string', dialogue_nodes: 'list' },
  stories: { domain_ref: 'string', trigger: 'dict', nodes: 'list' }
}

const COMMON_FIELDS = ['id', 'schema_version', 'name', 'description']

const REFERENCE_FIELDS: Record<string, string> = {
  domain_ref: 'domains',
  ghost_ref: 'ghosts',
  entity_ref: 'ghosts',
  item_ref: 'items',
  character_ref: 'characters',
  story_ref: 'stories'
}

const OPAQUE_REF_FIELDS = new Set(['ability_ref'])

const EFFECT_TYPES = new Set([
  'damage', 'heal', 'san_change', 'item_add', 'item_remove', 'reveal_rule', 'loyalty_change',
  'set_story_flag', 'increment_counter', 'move_location', 'start_battle', 'capture_bonus',
  'resource_reward', 'unlock_domain', 'unlock_difficulty', 'add_ghost_slot', 'unlock_ability',
  'illuminate', 'stun', 'apply_status', 'infection'
])

const CONDITION_TYPES = new Set([
  'owns_item', 'hp_below', 'rule_discovered', 'story_flag_matches', 'difficulty_at_least',
  'counter_at_least', 'location_is', 'rule_countered'
])

const EFFECT_REQUIRED: Record<string, string[]> = {
  owns_item: ['item_ref'], hp_below: ['ratio'], rule_discovered: ['rule_ref'],
  rule_countered: ['rule_ref'], story_flag_matches: ['flag', 'value'], difficulty_at_least: ['difficulty'],
  counter_at_least: ['counter', 'value'], location_is: ['location_ref'],
  damage: ['amount'], heal: ['amount'], san_change: ['amount'], item_add: ['item_ref'],
  item_remove: ['item_ref'], reveal_rule: ['rule_ref'], loyalty_change: ['amount'],
  set_story_flag: ['flag'], increment_counter: ['counter'], move_location: ['location_ref'],
  capture_bonus: ['amount'], resource_reward: ['resource', 'amount'], unlock_domain: ['domain_ref'],
  unlock_difficulty: ['difficulty'], add_ghost_slot: ['amount'], unlock_ability: ['ability_ref']
}

type PackObjects = Record<string, Array<{ file: string; data: Record<string, any> }>>

export class ContentRegistry {
  readonly packsRoot: string
  entries = new Map<string, ContentEntry>()
  manifests = new Map<string, Record<string, any>>()
  issues: ValidationIssue[] = []

  constructor(packsRoot: string) {
    this.packsRoot = packsRoot
  }

  load(): ValidationIssue[] {
    this.entries.clear()
    this.manifests.clear()
    this.issues = []
    if (!fs.existsSync(this.packsRoot) || !fs.statSync(this.packsRoot).isDirectory()) {
      this.issue(this.packsRoot, '$', 'content pack directory does not exist')
      return this.issues
    }
    const seen = new Set<string>()
    for (const packDir of fs.readdirSync(this.packsRoot).sort()) {
      const packPath = path.join(this.packsRoot, packDir)
      if (!fs.statSync(packPath).isDirectory()) continue
      for (const version of fs.readdirSync(packPath).sort()) {
        const versionPath = path.join(packPath, version)
        if (!fs.statSync(versionPath).isDirectory()) continue
        this.loadPack(packPath, versionPath, seen)
      }
    }
    return this.issues
  }

  findDomain(nameOrId: string): ContentEntry | null {
    const needle = nameOrId.trim().toLowerCase()
    const matches: ContentEntry[] = []
    for (const entry of this.entries.values()) {
      if (entry.contentType !== 'domains') continue
      const aliases: string[] = Array.isArray(entry.data.aliases) ? entry.data.aliases : []
      const candidates = [entry.data.id ?? '', entry.data.name ?? '', ...aliases]
      if (candidates.some(candidate => String(candidate).toLowerCase() === needle)) matches.push(entry)
    }
    return matches.sort((a, b) => this.versionKey(b.version) - this.versionKey(a.version))[0] ?? null
  }

  get(contentType: string, objectId: string, packId: string, version: string): ContentEntry | null {
    return this.entries.get(`${contentType}::${packId}::${version}::${objectId}`) ?? null
  }

  getManifest(packId: string, version: string): Record<string, any> | null {
    return this.manifests.get(`${packId}::${version}`) ?? null
  }

  listEntries(contentType: string, packId: string, version: string): ContentEntry[] {
    return [...this.entries.values()].filter(entry => entry.contentType === contentType && entry.packId === packId && entry.version === version)
  }

  findEntry(contentType: string, nameOrId: string, packId: string, version: string): ContentEntry | null {
    const needle = nameOrId.trim().toLowerCase()
    for (const entry of this.entries.values()) {
      if (entry.contentType !== contentType || entry.packId !== packId || entry.version !== version) continue
      if (String(entry.data.id ?? '').toLowerCase() === needle || String(entry.data.name ?? '').toLowerCase() === needle) return entry
    }
    return null
  }

  latestDomains(): Record<string, any>[] {
    const latest = new Map<string, { key: number; data: Record<string, any> }>()
    for (const entry of this.entries.values()) {
      if (entry.contentType !== 'domains') continue
      const key = this.versionKey(entry.version)
      const current = latest.get(entry.data.id)
      if (!current || key > current.key) latest.set(entry.data.id, { key, data: entry.data })
    }
    return [...latest.values()].map(item => item.data)
  }

  private versionKey(version: string): number {
    return version.replace(/^v/, '').split('.').reduce((acc, part) => acc * 1000 + (Number(part) || 0), 0)
  }

  private loadPack(packDir: string, versionDir: string, seen: Set<string>): void {
    const firstIssue = this.issues.length
    const manifestPath = path.join(versionDir, 'manifest.json')
    const manifest = this.readJson(manifestPath)
    if (manifest === null) return
    if (typeof manifest !== 'object' || Array.isArray(manifest)) {
      this.issue(manifestPath, '$', 'manifest must be a JSON object')
      return
    }
    for (const field of ['pack_id', 'version', 'requires_engine_version']) {
      if (typeof manifest[field] !== 'string' || !manifest[field].trim()) {
        this.issue(manifestPath, `$.${field}`, 'required non-empty string')
      }
    }
    if (manifest.pack_id !== path.basename(packDir)) this.issue(manifestPath, '$.pack_id', 'must match the pack directory name')
    if (manifest.version !== path.basename(versionDir)) this.issue(manifestPath, '$.version', 'must match the version directory name')
    const packId = String(manifest.pack_id)
    const version = String(manifest.version)
    const key = `${packId}::${version}`
    if (seen.has(key)) this.issue(manifestPath, '$', `duplicate pack version ${key}`)
    seen.add(key)

    const pools: any[] = Array.isArray(manifest.starter_ghost_pool) ? manifest.starter_ghost_pool : []
    if (!Array.isArray(manifest.starter_ghost_pool)) this.issue(manifestPath, '$.starter_ghost_pool', 'expected array')

    const objects: PackObjects = {}
    const ids: Record<string, Set<string>> = {}
    for (const contentType of Object.keys(CONTENT_TYPES)) {
      objects[contentType] = []
      ids[contentType] = new Set()
      const typeDir = path.join(versionDir, contentType)
      if (!fs.existsSync(typeDir)) continue
      if (!fs.statSync(typeDir).isDirectory()) {
        this.issue(typeDir, '$', 'content type path must be a directory')
        continue
      }
      for (const file of fs.readdirSync(typeDir).filter(name => name.endsWith('.json')).sort()) {
        const filePath = path.join(typeDir, file)
        const data = this.readJson(filePath)
        if (data === null) continue
        if (typeof data !== 'object' || Array.isArray(data)) {
          this.issue(filePath, '$', 'content object must be a JSON object')
          continue
        }
        this.validateObject(contentType, data, filePath)
        if (typeof data.id === 'string' && data.id) {
          if (ids[contentType]!.has(data.id)) this.issue(filePath, '$.id', `duplicate ${contentType} id ${data.id}`)
          ids[contentType]!.add(data.id)
        }
        objects[contentType]!.push({ file: filePath, data })
      }
    }

    pools.forEach((starter, index) => {
      if (starter && typeof starter.ghost_ref === 'string' && !ids.ghosts!.has(starter.ghost_ref)) {
        this.issue(manifestPath, `$.starter_ghost_pool[${index}].ghost_ref`, `reference ${starter.ghost_ref} does not exist`)
      }
    })

    const nested = this.collectNestedIds(objects)
    for (const { file, data } of objects.domains ?? []) this.validatePuzzleItemRefs(data, file, ids.items ?? new Set())
    for (const { file, data } of objects.ghosts ?? []) this.validatePuzzleItemRefs(data.puzzle, file, ids.items ?? new Set(), '$.puzzle')
    this.validateReferences(objects, ids, nested)
    if (this.issues.length !== firstIssue) return

    this.manifests.set(key, manifest)
    for (const [contentType, list] of Object.entries(objects)) {
      for (const { data } of list) {
        const entry: ContentEntry = { contentType, packId, version, data }
        this.entries.set(`${contentType}::${packId}::${version}::${data.id}`, entry)
      }
    }
  }

  private validateObject(contentType: string, data: Record<string, any>, filePath: string): void {
    const required: Record<string, string> = {}
    for (const field of COMMON_FIELDS) required[field] = field === 'schema_version' ? 'int' : 'string'
    Object.assign(required, CONTENT_TYPES[contentType])
    for (const [field, kind] of Object.entries(required)) {
      if (!(field in data)) this.issue(filePath, `$.${field}`, 'required field is missing')
      else if (!this.matches(data[field], kind)) this.issue(filePath, `$.${field}`, `expected ${kind}`)
    }
    if (typeof data.schema_version === 'number' && data.schema_version < 1) this.issue(filePath, '$.schema_version', 'must be a positive integer')

    if (contentType === 'characters') {
      for (const [index, node] of (data.dialogue_nodes ?? []).entries()) {
        if (!node || typeof node !== 'object') continue
        if (typeof node.text !== 'string' || !node.text) this.issue(filePath, `$.dialogue_nodes[${index}].text`, 'required non-empty string')
        const seen = new Set<string>()
        for (const [choiceIndex, choice] of (node.choices ?? []).entries()) {
          if (!choice || typeof choice !== 'object') continue
          if (typeof choice.id !== 'string' || !choice.id) this.issue(filePath, `$.dialogue_nodes[${index}].choices[${choiceIndex}].id`, 'required non-empty string')
          else if (seen.has(choice.id)) this.issue(filePath, `$.dialogue_nodes[${index}].choices[${choiceIndex}].id`, `duplicate choice id ${choice.id}`)
          else seen.add(choice.id)
          if (typeof choice.label !== 'string' || !choice.label) this.issue(filePath, `$.dialogue_nodes[${index}].choices[${choiceIndex}].label`, 'required non-empty string')
        }
      }
    }

    if (contentType === 'stories') {
      const trigger = data.trigger ?? {}
      if (!trigger || typeof trigger !== 'object' || !Array.isArray(trigger.conditions)) this.issue(filePath, '$.trigger.conditions', 'expected array')
      for (const [index, node] of (data.nodes ?? []).entries()) {
        if (!node || typeof node !== 'object') continue
        if ('location_ref' in node && (typeof node.location_ref !== 'string' || !node.location_ref)) this.issue(filePath, `$.nodes[${index}].location_ref`, 'expected non-empty location reference')
        if (typeof node.text !== 'string' || !node.text) this.issue(filePath, `$.nodes[${index}].text`, 'required non-empty string')
      }
    }

    if (contentType === 'ghosts' && 'puzzle' in data && data.puzzle !== null) {
      for (const err of validatePuzzleSpec(data.puzzle, allCluesOfGhost(data).length)) {
        this.issue(filePath, '$.puzzle', err)
      }
    }

    if (contentType === 'domains') {
      if ('variants' in data && !Array.isArray(data.variants)) {
        this.issue(filePath, '$.variants', 'expected array')
      } else if (Array.isArray(data.variants)) {
        const seenVar = new Set<string>()
        data.variants.forEach((variant: any, index: number) => {
          if (!variant || typeof variant !== 'object') {
            this.issue(filePath, `$.variants[${index}]`, 'expected object')
            return
          }
          if (typeof variant.id !== 'string' || !variant.id) this.issue(filePath, `$.variants[${index}].id`, 'required non-empty string')
          else if (seenVar.has(variant.id)) this.issue(filePath, `$.variants[${index}].id`, `duplicate variant id ${variant.id}`)
          else seenVar.add(variant.id)
          if (typeof variant.intro !== 'string' || !variant.intro) this.issue(filePath, `$.variants[${index}].intro`, 'required non-empty string')
        })
      }
      if ('situations' in data && !Array.isArray(data.situations)) {
        this.issue(filePath, '$.situations', 'expected array')
      } else if (Array.isArray(data.situations)) {
        const seenSit = new Set<string>()
        data.situations.forEach((sit: any, index: number) => {
          if (!sit || typeof sit !== 'object') {
            this.issue(filePath, `$.situations[${index}]`, 'expected object')
            return
          }
          if (typeof sit.id !== 'string' || !sit.id) this.issue(filePath, `$.situations[${index}].id`, 'required non-empty string')
          else if (seenSit.has(sit.id)) this.issue(filePath, `$.situations[${index}].id`, `duplicate situation id ${sit.id}`)
          else seenSit.add(sit.id)
          if (!Array.isArray(sit.options) || sit.options.length < 2) {
            this.issue(filePath, `$.situations[${index}].options`, 'requires at least 2 options')
          }
        })
      }
      if (Array.isArray(data.supported_modes)) {
        data.supported_modes.forEach((mode: string, index: number) => {
          if (!['solo', 'party'].includes(mode)) this.issue(filePath, `$.supported_modes[${index}]`, "expected 'solo' or 'party'")
        })
      }
      if (data.difficulty_levels && typeof data.difficulty_levels === 'object') {
        for (const [difficulty, config] of Object.entries(data.difficulty_levels)) {
          if (!config || typeof config !== 'object') {
            this.issue(filePath, `$.difficulty_levels.${difficulty}`, 'expected object')
            continue
          }
          const c = config as Record<string, any>
          if ('unlocked_by_default' in c && typeof c.unlocked_by_default !== 'boolean') this.issue(filePath, `$.difficulty_levels.${difficulty}.unlocked_by_default`, 'expected boolean')
          if ('minimum_party_actions' in c && (!Number.isInteger(c.minimum_party_actions) || c.minimum_party_actions < 0)) this.issue(filePath, `$.difficulty_levels.${difficulty}.minimum_party_actions`, 'expected non-negative integer')
          if ('rewards' in c && !Array.isArray(c.rewards)) this.issue(filePath, `$.difficulty_levels.${difficulty}.rewards`, 'expected array')
        }
      }
    }

    for (const field of ['nodes', 'encounters', 'skills', 'rules', 'dialogue_nodes']) {
      const list = data[field]
      if (!Array.isArray(list)) continue
      const seen = new Set<string>()
      list.forEach((item: any, index: number) => {
        if (!item || typeof item !== 'object') {
          this.issue(filePath, `$.${field}[${index}]`, 'expected object')
          return
        }
        if (typeof item.id !== 'string' || !item.id) this.issue(filePath, `$.${field}[${index}].id`, 'required non-empty string')
        else if (seen.has(item.id)) this.issue(filePath, `$.${field}[${index}].id`, `duplicate id ${item.id}`)
        else seen.add(item.id)
      })
    }
  }

  private validatePuzzleItemRefs(value: any, file: string, itemIds: Set<string>, jsonPath = '$'): void {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) {
      value.forEach((item, index) => this.validatePuzzleItemRefs(item, file, itemIds, `${jsonPath}[${index}]`))
      return
    }
    if (Array.isArray(value.items)) {
      value.items.forEach((item: any, index: number) => this.checkReference(item, `${jsonPath}.items[${index}]`, file, itemIds))
    }
    if (Array.isArray(value.options)) {
      value.options.forEach((option: any, index: number) => {
        if (option?.item_cost) this.checkReference(option.item_cost, `${jsonPath}.options[${index}].item_cost`, file, itemIds)
        if (option?.item_gain) this.checkReference(option.item_gain, `${jsonPath}.options[${index}].item_gain`, file, itemIds)
      })
    }
    for (const [key, child] of Object.entries(value)) {
      if (key === 'items' || key === 'options') continue
      this.validatePuzzleItemRefs(child, file, itemIds, `${jsonPath}.${key}`)
    }
  }

  private collectNestedIds(objects: PackObjects): Record<string, Record<string, Set<string>>> {
    const indexes: Record<string, Record<string, Set<string>>> = { nodes: {}, skills: {}, rules: {}, dialogue_nodes: {} }
    for (const list of Object.values(objects)) {
      for (const { data } of list) {
        const owner = String(data.id ?? '')
        for (const field of Object.keys(indexes)) {
          if (!Array.isArray(data[field])) continue
          const bucket = (indexes[field]![owner] ??= new Set())
          for (const item of data[field]) if (item && typeof item.id === 'string') bucket.add(item.id)
        }
      }
    }
    return indexes
  }

  private validateReferences(objects: PackObjects, ids: Record<string, Set<string>>, nested: Record<string, Record<string, Set<string>>>): void {
    for (const [contentType, list] of Object.entries(objects)) {
      for (const { file, data } of list) {
        const ownerDomain = contentType === 'domains' ? data.id : data.domain_ref
        this.walkReferences(data, '$', file, ownerDomain, ids, nested)
      }
    }
  }

  private walkReferences(value: any, jsonPath: string, file: string, ownerDomain: any, ids: Record<string, Set<string>>, nested: Record<string, Record<string, Set<string>>>): void {
    if (Array.isArray(value)) {
      value.forEach((child, index) => this.walkReferences(child, `${jsonPath}[${index}]`, file, ownerDomain, ids, nested))
      return
    }
    if (!value || typeof value !== 'object') return
    for (const [key, child] of Object.entries(value)) {
      const childPath = `${jsonPath}.${key}`
      if (REFERENCE_FIELDS[key]) this.checkReference(child, childPath, file, ids[REFERENCE_FIELDS[key]!]!)
      else if (['node_ref', 'next_node_ref', 'location_ref'].includes(key)) this.checkReference(child, childPath, file, nested.nodes![String(ownerDomain)] ?? new Set())
      else if (key === 'skill_ref') this.checkReference(child, childPath, file, union(nested.skills ?? {}))
      else if (key === 'rule_ref') this.checkReference(child, childPath, file, union(nested.rules ?? {}))
      else if (OPAQUE_REF_FIELDS.has(key)) {
        if (typeof child !== 'string' || !child) this.issue(file, childPath, 'reference must be a non-empty string')
      } else if (key.endsWith('_ref')) this.issue(file, childPath, `unknown reference field ${key}`)
      if (['effects', 'conditions', 'rewards'].includes(key)) this.validateEffectsOrConditions(child, key, childPath, file)
      this.walkReferences(child, childPath, file, ownerDomain, ids, nested)
    }
  }

  private validateEffectsOrConditions(value: any, field: string, jsonPath: string, file: string): void {
    const isCondition = field === 'conditions'
    const allowed = isCondition ? CONDITION_TYPES : EFFECT_TYPES
    if (!Array.isArray(value)) {
      this.issue(file, jsonPath, 'expected array')
      return
    }
    value.forEach((item, index) => {
      const itemPath = `${jsonPath}[${index}]`
      if (!item || typeof item !== 'object') {
        this.issue(file, itemPath, 'expected object')
        return
      }
      const type = String(item.type ?? '')
      if (!allowed.has(type)) {
        this.issue(file, `${itemPath}.type`, `unsupported ${isCondition ? 'condition' : 'effect'} type ${type}`)
        return
      }
      for (const required of EFFECT_REQUIRED[type] ?? []) {
        if (!(required in item)) this.issue(file, `${itemPath}.${required}`, 'required field is missing')
      }
      for (const numeric of ['amount', 'quantity', 'ratio']) {
        if (numeric in item && (typeof item[numeric] !== 'number' || Number.isNaN(item[numeric]))) this.issue(file, `${itemPath}.${numeric}`, 'expected number')
      }
      if (type === 'counter_at_least' && typeof item.value !== 'number') this.issue(file, `${itemPath}.value`, 'expected number')
    })
  }

  private checkReference(value: any, jsonPath: string, file: string, known: Set<string>): void {
    if (typeof value !== 'string' || !value) this.issue(file, jsonPath, 'reference must be a non-empty string')
    else if (!known.has(value)) this.issue(file, jsonPath, `reference ${value} does not exist`)
  }

  private readJson(file: string): Record<string, any> | null {
    try {
      const raw = fs.readFileSync(file, 'utf-8').replace(/^\uFEFF/, '')
      return JSON.parse(raw)
    } catch (error) {
      this.issue(file, '$', error instanceof Error ? error.message : String(error))
      return null
    }
  }

  private issue(file: string, jsonPath: string, message: string): void {
    this.issues.push({ file: path.relative(path.dirname(this.packsRoot), file).split(path.sep).join('/'), path: jsonPath, message })
  }

  private matches(value: any, kind: string): boolean {
    if (kind === 'string') return typeof value === 'string'
    if (kind === 'int') return Number.isInteger(value)
    if (kind === 'number') return typeof value === 'number' && Number.isFinite(value)
    if (kind === 'list') return Array.isArray(value)
    if (kind === 'dict') return !!value && typeof value === 'object' && !Array.isArray(value)
    return false
  }
}

function union(map: Record<string, Set<string>>): Set<string> {
  const result = new Set<string>()
  for (const set of Object.values(map)) for (const item of set) result.add(item)
  return result
}
