import { PluginApiError } from './errors'

export function finite(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    throw new PluginApiError('invalid_value', `${label} must be a finite number from ${min} to ${max}`)
  return value
}
export function boolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new PluginApiError('invalid_value', `${label} must be a boolean`)
  return value
}
export function shortText(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string') throw new PluginApiError('invalid_value', `${label} must be a string`)
  if (value.length > max) throw new PluginApiError('invalid_value', `${label} must be at most ${max} characters`)
  return value
}
export function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PluginApiError('invalid_value', `${label} must be an object`)
  return value as Record<string, unknown>
}

export function hiddenPublishingFlag(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new PluginApiError('invalid_value', 'hiddenFromPublishing must be a boolean')
  return value
}
export function applyCollectionPatch(
  body: Record<string, unknown>,
  flushQueued: () => void,
  execute: (method: string, params: Record<string, unknown>, mutate: boolean) => void,
): void {
  const id = shortText(body.id, 'id', 128)
  if (body.hiddenFromPublishing === undefined) return
  flushQueued()
  execute('collection.update', { collectionId: id, hiddenFromPublishing: hiddenPublishingFlag(body.hiddenFromPublishing) }, true)
}
