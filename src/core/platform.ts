/**
 * 平台能力探测（纯函数，不依赖 node-karin）。
 *
 * - 键盘：只有 QQ 官方（qqbot）适配器支持 keyboard 段；
 *   OneBot 系（napcat / lagrange / LLOneBot）、icqq、console、sandbox 一律降级为文本。
 * - 管理权限：Karin 主人/机器人管理员 > 配置白名单 > 群主/群管理（可关）。
 */

export interface AdapterLike {
  name?: string
  platform?: string
  standard?: string
  protocol?: string
}

export interface EventLike {
  isMaster?: boolean
  isAdmin?: boolean
  sender?: { userId?: string; role?: string }
}

export interface AdminConfig {
  users: string[]
  groups: string[]
  allowGroupOwner: boolean
}

/** 明确不支持键盘的适配器关键字 */
const NO_KEYBOARD = ['onebot', 'napcat', 'lagrange', 'llonebot', 'icqq', 'console', 'sandbox']

export function supportsKeyboard(adapter?: AdapterLike): boolean {
  if (!adapter) return false
  const text = [adapter.name, adapter.protocol, adapter.standard].filter(Boolean).join(' ').toLowerCase()
  if (!text && !adapter.platform) return false
  if (NO_KEYBOARD.some(token => text.includes(token))) return false
  return adapter.platform === 'qq'
}

export function isGameAdmin(event: EventLike, config: AdminConfig, groupId = ''): boolean {
  if (event.isMaster || event.isAdmin) return true
  const userId = String(event.sender?.userId ?? '')
  if (userId && config.users.includes(userId)) return true
  if (groupId && config.groups.includes(groupId)) return true
  const role = String(event.sender?.role ?? '')
  if (config.allowGroupOwner && (role === 'owner' || role === 'admin')) return true
  return false
}
