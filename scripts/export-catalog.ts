/**
 * 正典清单导出：content/canon/*.json → docs/正典清单.md
 *
 * 用法：
 *   node --experimental-strip-types --no-warnings scripts/export-catalog.ts
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const CANON_DIR = path.join(ROOT, 'content', 'canon')
const TARGET = path.join(ROOT, 'docs', '正典清单.md')

type Json = Record<string, any>

function readCanon(name: string): Json[] {
  const file = path.join(CANON_DIR, `${name}.json`)
  if (!fs.existsSync(file)) throw new Error(`缺少正典数据：${file}`)
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Json[]
}

const GHOSTS = readCanon('ghosts')
const ITEMS = readCanon('items')
const DOMAINS = readCanon('domains')
const CHARACTERS = readCanon('characters')
const STORIES = readCanon('stories')

const GHOST_BY_ID = new Map(GHOSTS.map(ghost => [String(ghost.id), ghost]))
const RULE_OWNER = new Map<string, string>()
for (const ghost of GHOSTS) for (const rule of ghost.rules ?? []) RULE_OWNER.set(String(rule.id), String(ghost.name))

const DOMAIN_NAME = new Map(DOMAINS.map(domain => [String(domain.id), String(domain.name)]))
DOMAIN_NAME.set('seven_school', '七中学校')

/** 人工维护的首章，不参与自动生成 */
const FIRST_CHAPTER: Json = {
  name: '七中学校',
  nodes: [['', '校门'], ['', '走廊'], ['', '教室'], ['', '操场出口']],
  encounters: [1],
  boss_rule: 'three_knocks',
  unlocks: ['mall_headswap'],
  description: '敲门鬼与七中鬼域（既有内容包 seven_school@1.1.0，不参与自动生成）。',
  optional: false
}

const EFFECT_NAMES: Record<string, string> = {
  heal: '治疗',
  san_change: 'SAN',
  loyalty_change: '忠诚',
  illuminate: '照明',
  apply_status: '状态',
  damage: '伤害',
  capture_bonus: '捕获加成'
}

function ghostDomains(): Map<string, string[]> {
  const mapping = new Map<string, string[]>()
  for (const domain of DOMAINS) {
    for (const [, , refs] of domain.encounters ?? []) {
      for (const [ghostId] of refs ?? []) {
        const key = String(ghostId)
        const names = mapping.get(key) ?? []
        if (!names.includes(domain.name)) names.push(String(domain.name))
        mapping.set(key, names)
      }
    }
  }
  return mapping
}

function effectText(effects: Json[]): string {
  return (effects ?? []).map(effect => EFFECT_NAMES[String(effect.type ?? '')] ?? String(effect.type)).join('、')
}

export function buildCatalog(): string {
  const lines: string[] = ['# 正典清单（自动生成）', '']
  lines.push('> 由 `scripts/export-catalog.ts` 从 `content/canon/*.json` 生成，请勿手改。')
  lines.push('')

  const main = DOMAINS.filter(domain => !domain.optional)
  const side = DOMAINS.filter(domain => domain.optional)
  const mainRows = [FIRST_CHAPTER, ...main]
  lines.push(
    `规模：主线 **${mainRows.length}** 章 · 可选副本 **${side.length}** 个 · 鬼怪 **${GHOSTS.length}** 只 · ` +
      `物品 **${ITEMS.length}** 件 · 人物 **${CHARACTERS.length}** 位 · 地点事件 **${STORIES.length}** 个`
  )
  lines.push('')

  lines.push('## 一、章节与场景', '', '| 序 | 章节 | 节点 | 遭遇 | 首领 | 前置 | 解锁下一章 |', '|---|---|---|---|---|---|---|')
  mainRows.forEach((domain, index) => {
    const boss = RULE_OWNER.get(String(domain.boss_rule)) ?? '—'
    const nodes = (domain.nodes ?? []).map((node: any[]) => node[1]).join('、')
    const previous = mainRows[index - 1]
    const require = previous ? String(previous.name) : '首个章节'
    const unlock = (domain.unlocks ?? []).map((id: string) => DOMAIN_NAME.get(String(id)) ?? id).join('、') || '—'
    lines.push(`| ${index + 1} | ${domain.name} | ${nodes} | ${(domain.encounters ?? []).length} | ${boss} | ${require} | ${unlock} |`)
  })

  lines.push('', '### 可选副本（04-势力与组织）', '', '| 副本 | 节点 | 首领 | 说明 |', '|---|---|---|---|')
  for (const domain of side) {
    const boss = RULE_OWNER.get(String(domain.boss_rule)) ?? '—'
    const nodes = (domain.nodes ?? []).map((node: any[]) => node[1]).join('、')
    lines.push(`| ${domain.name} | ${nodes} | ${boss} | ${domain.description} |`)
  }
  lines.push('')

  const mapping = ghostDomains()
  lines.push('## 二、鬼怪总表', '', '| 名称 | 等级 | HP/攻/防/速 | 规律 | 出现章节 |', '|---|---|---|---|---|')
  for (const ghost of GHOSTS) {
    const stats = ghost.stats ?? {}
    const rule = ghost.rules?.[0]?.description ?? '—'
    const where = (mapping.get(String(ghost.id)) ?? []).join('、') || '档案收录'
    lines.push(
      `| ${ghost.name} | ${ghost.grade} | ${stats.hp}/${stats.attack}/${stats.defense}/${stats.speed} | ${rule} | ${where} |`
    )
  }
  lines.push('')

  lines.push('## 三、灵异物品总表', '', '| 物品 | 可用目标 | 效果 | 说明 |', '|---|---|---|---|')
  for (const item of ITEMS) {
    lines.push(`| ${item.name} | ${(item.target_types ?? []).join('/')} | ${effectText(item.effects)} | ${item.description} |`)
  }
  lines.push('')

  lines.push('## 四、人物表', '', '| 人物 | 所在章节 | 作用 | 首次对话 |', '|---|---|---|---|')
  for (const character of CHARACTERS) {
    const domainName = DOMAIN_NAME.get(String(character.domain)) ?? character.domain
    lines.push(`| ${character.name} | ${domainName} | ${character.description} | ${character.text} |`)
  }
  lines.push('')

  const pending: Array<[string, string]> = []
  for (const ghost of GHOSTS) if (String(ghost.description).includes('待补充')) pending.push([String(ghost.name), String(ghost.description)])
  for (const item of ITEMS) if (String(item.description).includes('待补充')) pending.push([String(item.name), String(item.description)])

  lines.push('## 五、待补充清单', '', '| 条目 | 缺失内容 |', '|---|---|')
  for (const [name, description] of pending) lines.push(`| ${name} | ${description} |`)
  lines.push(
    '| 饿死鬼 | 第四阶段杀人条件（原著王小明亦未确定） |',
    '| 鬼食人 | 具体能力（原文只列代号与排行榜名次） |',
    '| 秦老 | 具体灵异强度（原文始终未正面展示） |',
    '| 曹洋 | 驾驭的鬼与能力（原著着墨极少） |',
    '| 鬼剪刀 | 剪断判定的战斗化规则 |',
    '| 鬼镜 | 复活与「以鬼换人」的数值化规则 |',
    '| 鬼钱 / 鬼街 | 交易与购买系统的定价表 |',
    '| 摆钟 | 战场回溯的回合级规则 |',
    '| 鬼门 | 开门触发与放出厉鬼的抽取表 |'
  )
  lines.push('')
  return lines.join('\n')
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  fs.mkdirSync(path.dirname(TARGET), { recursive: true })
  fs.writeFileSync(TARGET, buildCatalog(), 'utf8')
  console.log(`written ${path.relative(ROOT, TARGET)}`)
}
