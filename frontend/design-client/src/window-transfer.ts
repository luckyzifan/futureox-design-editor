import type { WindowSourceBinding, WindowSourceReference } from './desktop'
export type WorkspaceMergeDocument = { id: string; name: string; source?: WindowSourceReference }
export const MAX_WINDOW_MERGE_DOCUMENTS = 64
const TRANSFER_HANDLE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

export function normalizeWindowSourceBinding(value: unknown): WindowSourceBinding | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const source = value as Record<string, unknown>
  if (Object.keys(source).some(key => !['handle', 'displayName', 'sourceKey', 'readonly', 'externalLock', 'dirty', 'externalChanged'].includes(key))) return undefined
  if (typeof source.handle !== 'string' || !TRANSFER_HANDLE.test(source.handle)) return undefined
  if (typeof source.displayName !== 'string' || !source.displayName.trim()) return undefined
  if (source.sourceKey !== undefined && (typeof source.sourceKey !== 'string' || source.sourceKey.length > 128)) return undefined
  for (const key of ['readonly', 'externalLock', 'dirty', 'externalChanged']) {
    if (source[key] !== undefined && typeof source[key] !== 'boolean') return undefined
  }
  return {
    handle: source.handle, displayName: source.displayName.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200),
    ...(source.sourceKey ? { sourceKey: source.sourceKey } : {}),
    ...(source.readonly ? { readonly: true } : {}),
    ...(source.externalLock ? { externalLock: true } : {}),
    ...(source.dirty ? { dirty: true } : {}),
    ...(source.externalChanged ? { externalChanged: true } : {}),
  }
}
