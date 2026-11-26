/** 领域模型：与 Python 版 engine/models.py 对齐。 */

export interface Identity {
  botId: string
  adapter: string
  userId: string
  groupId: string
  messageId: string
  scene: string
}

export interface ButtonSpec {
  label: string
  /** 按钮点击后发送的命令 */
  command: string
}

export interface GameResponse {
  text: string
  buttons?: ButtonSpec[]
}

export interface ActionResult {
  ok: boolean
  message: string
  payload?: Record<string, any>
  replayed?: boolean
}

export interface ContentEntry {
  contentType: string
  packId: string
  version: string
  data: Record<string, any>
}

export interface ValidationIssue {
  file: string
  path: string
  message: string
}

export type State = Record<string, any>
export type Profile = Record<string, any>

export function text(value: string): GameResponse {
  return { text: value }
}

export function response(value: string, buttons: ButtonSpec[] = []): GameResponse {
  return buttons.length ? { text: value, buttons } : { text: value }
}
