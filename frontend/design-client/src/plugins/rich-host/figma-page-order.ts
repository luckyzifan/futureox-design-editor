import type { DesignDocument } from '../../model'
import { PluginApiError } from './errors'

type PageOrderCommand = { type: string; id?: string; index?: number }

/** Page order resulting from committed pages plus queued plugin page commands. */
export function queuedPageOrder(doc: DesignDocument, commands: readonly PageOrderCommand[]): string[] {
  const order = doc.pages.map(page => page.id)
  for (const command of commands) {
    if (command.type === 'createPage' && typeof command.id === 'string') {
      if (!order.includes(command.id)) order.push(command.id)
    } else if (command.type === 'reorderPage' && typeof command.id === 'string') {
      const at = order.indexOf(command.id)
      if (at < 0) continue
      order.splice(at, 1)
      const index = typeof command.index === 'number' ? Math.max(0, Math.min(command.index, order.length)) : order.length
      order.splice(index, 0, command.id)
    }
  }
  return order
}

/**
 * Resolve Figma's DocumentNode.insertChild current-list index to the final
 * zero-based position consumed by the authored `page.reorder` operation.
 */
export function resolvePageInsert(
  doc: DesignDocument,
  commands: readonly PageOrderCommand[],
  id: string,
  value: unknown,
): { current: number; index: number } {
  const order = queuedPageOrder(doc, commands)
  const current = order.indexOf(id)
  if (current < 0) throw new PluginApiError('not_found', 'Page does not exist')
  if (value === undefined) return { current, index: order.length - 1 }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new PluginApiError('invalid_value', 'index must be a non-negative integer')
  if (value > order.length)
    throw new PluginApiError('invalid_value', `index must be between 0 and ${order.length}`)
  return { current, index: value > current ? value - 1 : value }
}
