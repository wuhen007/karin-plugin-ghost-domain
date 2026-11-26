/** 与 Python 版 `engine/models.py` 对齐的响应模型。 */

export interface ButtonSpec {
  label: string
  /** 按钮点击后发送的命令，例如 `/鬼域 指挥 1 攻击 敲门鬼` */
  command: string
}

export interface GameResponse {
  text: string
  buttons?: ButtonSpec[]
}

export interface ActionResult {
  ok: boolean
  message: string
  payload?: Record<string, unknown>
  replayed?: boolean
}

export function text(value: string): GameResponse {
  return { text: value }
}

export function withButtons(value: string, buttons: ButtonSpec[]): GameResponse {
  return { text: value, buttons }
}

/** QQ 官方单条消息按钮上限 */
export const MAX_BUTTONS = 5
