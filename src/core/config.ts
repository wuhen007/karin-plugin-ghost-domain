/** 配置读取：config/config.json，缺失时回退默认值。 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export type KeyboardMode = 'auto' | 'on' | 'off'

export interface AppConfig {
  render: { maxButtons: number; buttonsPerRow: number; keyboard: KeyboardMode }
  game: { maxGhostSlots: number }
  content: { strict: boolean; activePacks: string[] }
  admin: { users: string[]; groups: string[]; allowGroupOwner: boolean }
}

const DEFAULTS: AppConfig = {
  render: { maxButtons: 5, buttonsPerRow: 3, keyboard: 'auto' },
  game: { maxGhostSlots: 2 },
  content: { strict: true, activePacks: [] },
  admin: { users: [], groups: [], allowGroupOwner: true }
}

const pluginDir = fileURLToPath(new URL('../../', import.meta.url))

function merge(base: AppConfig, patch: Partial<AppConfig>): AppConfig {
  return {
    render: { ...base.render, ...(patch.render ?? {}) },
    game: { ...base.game, ...(patch.game ?? {}) },
    content: { ...base.content, ...(patch.content ?? {}) },
    admin: {
      users: [...(patch.admin?.users ?? base.admin.users)].map(String),
      groups: [...(patch.admin?.groups ?? base.admin.groups)].map(String),
      allowGroupOwner: patch.admin?.allowGroupOwner ?? base.admin.allowGroupOwner
    }
  }
}

export function loadConfig(): AppConfig {
  const file = path.join(pluginDir, 'config', 'config.json')
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<AppConfig>
    return merge(DEFAULTS, raw)
  } catch {
    return DEFAULTS
  }
}

export const PLUGIN_DIR = pluginDir
export const CONTENT_DIR = path.join(pluginDir, 'content', 'packs')
export const DATA_DIR = path.join(pluginDir, 'data')
