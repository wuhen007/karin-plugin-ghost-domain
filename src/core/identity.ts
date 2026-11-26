/**
 * 事件 → 领域身份。
 *
 * Karin 的 Message 事件字段：
 * - e.msg            文本
 * - e.messageId      消息 ID
 * - e.sender.userId  发送者
 * - e.contact.scene  group / friend / guild / direct / groupTemp
 * - e.contact.peer   群号或好友号
 * - e.selfId         机器人自身 ID
 *
 * 这里只依赖最小字段集，避免绑定 node-karin 的具体类型版本。
 */

export interface Identity {
  /** 机器人账号（同 AstrBot 的 adapter_id） */
  botId: string
  /** 适配器名：qqbot / onebot / icqq ... */
  adapter: string
  /** 发送者 */
  userId: string
  /** 群号；私聊为空 */
  groupId: string
  /** 消息 ID，用于幂等 */
  messageId: string
  /** 场景：group / friend / guild / direct / groupTemp */
  scene: string
}

export interface KarinMessageLike {
  msg?: string
  messageId?: string
  selfId?: string
  sender?: { userId?: string }
  contact?: { scene?: string; peer?: string }
  bot?: { adapter?: { name?: string } }
}

export function toIdentity(e: KarinMessageLike): Identity {
  const scene = String(e.contact?.scene ?? 'friend')
  const peer = String(e.contact?.peer ?? '')
  return {
    botId: String(e.selfId ?? ''),
    adapter: String(e.bot?.adapter?.name ?? scene),
    userId: String(e.sender?.userId ?? ''),
    groupId: scene === 'group' ? peer : '',
    messageId: String(e.messageId ?? ''),
    scene
  }
}

export function isGroup(identity: Identity): boolean {
  return identity.groupId !== ''
}
