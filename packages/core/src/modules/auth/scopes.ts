import { AppError } from '../../lib/errors'
import type { ActorContext, McpScope } from './types'

export function requireScope(actor: ActorContext, scope: McpScope | 'web:full'): void {
  if (!actor.scopes.includes(scope)) {
    throw new AppError(403, 'INSUFFICIENT_SCOPE', `Missing required scope: ${scope}`)
  }
}
