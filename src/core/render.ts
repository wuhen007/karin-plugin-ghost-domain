/**
 * 渲染：把 GameResponse 变成 Karin 消息段。
 *
 * 平台差异：
 * - qqbot（QQ 官方）：支持 keyboard 多维按钮，正文不再附「按钮：命令」提示
 * - OneBot 系 / console：不支持键盘，降级为文本提示
 */

import type { ButtonSpec } from './models.ts'
import type { GameResponse } from './response.ts'

/** 单条消息建议上限，超长自动分页 */
export const CHUNK_SIZE = 1800

export function chunkText(value: string, size = CHUNK_SIZE): string[] {
  if (value.length <= size) return [value]
  const chunks: string[] = []
  let rest = value
  while (rest.length > size) {
    const cut = Math.max(rest.lastIndexOf('\n', size), rest.lastIndexOf('。', size), size)
    chunks.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  if (rest) chunks.push(rest)
  return chunks
}

export interface RenderPlan {
  chunks: string[]
  /** 供键盘渲染使用的按钮（已按上限截断） */
  buttons: ButtonSpec[]
}

export interface PlanOptions {
  maxButtons?: number
  /** 是否把按钮降级为文本提示；默认 true（非键盘平台） */
  hints?: boolean
}

/**
 * @param options 传数字等价于 `{ maxButtons }`（兼容旧调用）
 */
export function plan(response: GameResponse, options: number | PlanOptions = {}): RenderPlan {
  const resolved: PlanOptions = typeof options === 'number' ? { maxButtons: options } : options
  const max = Math.max(0, resolved.maxButtons ?? 5)
  const buttons = (response.buttons ?? []).slice(0, max)
  const withHints = resolved.hints !== false && buttons.length > 0
  const body = withHints ? `${response.text}\n\n${buttons.map(button => `${button.label}：${button.command}`).join('\n')}` : response.text
  return { chunks: chunkText(body), buttons }
}

/** KarinButton 结构的最小子集，避免 core 层依赖 node-karin 类型 */
export interface KeyboardButton {
  text: string
  data: string
  enter?: boolean
  reply?: boolean
  style?: number
  admin?: boolean
}

/**
 * 把按钮切成多行键盘。
 * QQ 官方单条键盘最多 5 行、每行最多 5 个；这里默认每行 3 个，最多 2 行。
 */
export function keyboardRows(buttons: ButtonSpec[], perRow = 3, maxRows = 2): KeyboardButton[][] {
  const size = Math.max(1, Math.min(5, perRow))
  const rows: KeyboardButton[][] = []
  for (let index = 0; index < buttons.length; index += size) {
    if (rows.length >= maxRows) break
    rows.push(
      buttons.slice(index, index + size).map(button => ({
        text: button.label,
        data: button.command,
        enter: true,
        reply: false,
        style: 1
      }))
    )
  }
  return rows
}
