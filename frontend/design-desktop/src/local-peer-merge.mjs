import { extname, isAbsolute, basename } from 'node:path'
import { mergePeerWindows, sanitizeHostSourceTransfer, sanitizeRendererSourceReference } from './local-peer-lifecycle.mjs'

export const MAX_SOURCE_GRANTS = 256

export function resolveRendererSourceTransfer(source, lookup) {
  const reference = sanitizeRendererSourceReference(source)
  if (!reference) return null
  const target = lookup(reference.handle)
  // readOnly denies transferring the grant itself. The separate readonly
  // flag on a portable file must survive the handoff, including on re-merge.
  if (!target || target.accepted !== true || target.readOnly || typeof target.path !== 'string' ||
      !isAbsolute(target.path) || extname(target.path).toLowerCase() !== '.fd') return null
  return sanitizeHostSourceTransfer({
    path: target.path, hash: target.hash ?? null,
    readonly: target.readonly, immutable: target.immutable, externalLock: target.externalLock,
    dirty: reference.dirty, externalChanged: reference.externalChanged,
  })
}

export function resolveRendererMergeDocuments(documents, lookup) {
  if (!Array.isArray(documents)) return null
  const resolved = []
  for (const document of documents) {
    if (!document || typeof document !== 'object' || typeof document.id !== 'string' || typeof document.name !== 'string') return null
    if (!document.source) { resolved.push({ id: document.id, name: document.name }); continue }
    const source = resolveRendererSourceTransfer(document.source, lookup)
    if (!source) return null
    resolved.push({ id: document.id, name: document.name, source })
  }
  return resolved
}

export function encodeInitialSourceBinding(source) {
  return Buffer.from(JSON.stringify(source), 'utf8').toString('base64url')
}

export function rendererSourceTransfer(handle, source, sourceKey, displayName = basename(source.path)) {
  return {
    handle, displayName, ...(sourceKey ? { sourceKey } : {}),
    ...(source.readonly ? { readonly: true } : {}),
    ...(source.immutable ? { immutable: true } : {}),
    ...(source.externalLock ? { externalLock: true } : {}),
    ...(source.dirty ? { dirty: true } : {}),
    ...(source.externalChanged ? { externalChanged: true } : {}),
  }
}

export function attachTransferredSourceDocuments(documents, install) {
  return documents.map(document => {
    if (!document.source) return { id: document.id, name: document.name }
    const source = install(document.source)
    if (!source?.handle || (document.source.readonly && !source.readonly) ||
        (document.source.immutable && !source.immutable) ||
        (document.source.externalLock && !source.externalLock))
      throw Object.assign(new Error('Source file binding unavailable'), { code: 'SOURCE_UNAVAILABLE' })
    return { id: document.id, name: document.name, source }
  })
}

// Reserve capacity before staging, so a failed handoff cannot evict existing
// open documents. The parent rolls back on either install or commit failure.
export async function mergePeerSourceDocuments(children, { grants, grant, releaseGrant, portableSourceKey }) {
  const staged = []
  let committed = false
  try {
    const result = await mergePeerWindows(children, {
      timeoutMs: 30_000,
      prepareDocuments(documents) {
        if (grants.size + documents.filter(doc => doc.source).length > MAX_SOURCE_GRANTS)
          throw new Error('Insufficient source grants')
        return attachTransferredSourceDocuments(documents, source => {
          const { path, hash, readonly, immutable, externalLock } = source
          const handle = grant(path, hash, undefined, undefined, path, { readonly, immutable, externalLock })
          const binding = grants.get(handle)
          if (!binding) return null
          staged.push(handle)
          binding.accepted = true
          return rendererSourceTransfer(handle, source, portableSourceKey(path))
        })
      },
    })
    committed = result.ok
    return result
  } finally {
    if (!committed) await Promise.all(staged.map(handle => releaseGrant(handle)))
  }
}
