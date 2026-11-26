/** 命令解析与分发。 */

import type { GameResponse } from './models.ts'
import type { Identity } from './identity.ts'
import type { DispatchContext } from '../handlers/commands.ts'
import { getGame } from './game.ts'

export interface Parsed {
  command: string
  argument: string
}

export function parse(input: string): Parsed {
  const value = input.trim()
  if (!value) return { command: '', argument: '' }
  const index = value.search(/\s/)
  if (index === -1) return { command: value, argument: '' }
  return { command: value.slice(0, index), argument: value.slice(index + 1).trim() }
}

export function dispatch(identity: Identity, input: string, context: DispatchContext = {}): GameResponse {
  const { command, argument } = parse(input)
  return getGame().handler.dispatch(identity, command, argument, context)
}
