/**
 * Karin 入口：/鬼域 ...
 *
 * 框架依赖只出现在这一行，包名已定为 `node-karin`（实测 1.18.0）。
 * 若日后官方改为 `karin`，只需改这里与 package.json 的 peerDependencies。
 */

import { karin, segment } from 'node-karin'
import type { AdapterLike, EventLike } from '../core/platform.ts'
import { isGameAdmin, supportsKeyboard } from '../core/platform.ts'
import { toIdentity, type KarinMessageLike } from '../core/identity.ts'
import { dispatch } from '../core/router.ts'
import { keyboardRows, plan } from '../core/render.ts'
import { loadConfig } from '../core/config.ts'

const config = loadConfig()

type ReplyEvent = KarinMessageLike &
  EventLike & {
    bot?: { adapter?: AdapterLike }
    // 与 Karin 的 Reply 签名兼容（SendMessage | 选项），这里放宽以避免与框架类型耦合
    reply: (msg: any, opts?: any) => any
  }

/** 给最后一条消息挂键盘；平台不支持时自动退回纯文本 */
async function replyWithKeyboard(e: ReplyEvent, text: string, rows: ReturnType<typeof keyboardRows>): Promise<void> {
  try {
    await e.reply([text, segment.keyboard(rows)], { at: false, reply: true })
  } catch {
    await e.reply(text, { at: false, reply: true })
  }
}

export const ghostDomain = karin.command(
  /^[\/#]?鬼域(?:\s+([\s\S]*))?$/,
  async (e: ReplyEvent) => {
    const matched = String(e.msg ?? '').match(/^[\/#]?鬼域(?:\s+([\s\S]*))?$/)
    const input = (matched?.[1] ?? '').trim()
    const identity = toIdentity(e)

    const keyboardEnabled =
      config.render.keyboard === 'on' || (config.render.keyboard === 'auto' && supportsKeyboard(e.bot?.adapter))
    const result = dispatch(identity, input, { isAdmin: isGameAdmin(e, config.admin, identity.groupId) })
    const renderPlan = plan(result, {
      maxButtons: config.render.maxButtons,
      hints: !keyboardEnabled
    })

    const rows = keyboardEnabled ? keyboardRows(renderPlan.buttons, config.render.buttonsPerRow) : []
    const lastIndex = renderPlan.chunks.length - 1
    for (let index = 0; index <= lastIndex; index += 1) {
      const chunk = renderPlan.chunks[index]!
      if (index === lastIndex && rows.length) await replyWithKeyboard(e, chunk, rows)
      else await e.reply(chunk, { at: false, reply: true })
    }
    return true
  },
  {
    name: '鬼域求生',
    event: 'message',
    perm: 'all',
    at: false,
    reply: true,
    log: true,
    rank: 5000
  }
)
