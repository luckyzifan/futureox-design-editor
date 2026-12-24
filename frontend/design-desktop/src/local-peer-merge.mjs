import { extname, isAbsolute, basename } from 'node:path'
import { sanitizeHostSourceTransfer, sanitizeRendererSourceReference } from './local-peer-lifecycle.mjs'

export function resolveRendererSourceTransfer(source, lookup) {
  const reference = sanitizeRendererSourceReference(source)
  if (!reference) return null
  const target = lookup(reference.handle)
  if (!target || !target.accepted || target.readOnly || typeof target.path !== 'string' ||
      !isAbsolute(target.path) || extname(target.path).toLowerCase() !== '.fd') return null
  return sanitizeHostSourceTransfer({
    path: target.path, hash: target.hash ?? null,
    readonly: target.readonly, immutable: target.immutable, externalLock: target.externalLock,
    dirty: reference.dirty, externalChanged: reference.externalChanged,
  })
}

export function resolveRendererMergeDocuments(documents, lookup) {
  const resolved = []
  for (const document of documents) {
    if (!document.source) { resolved.push(document); continue }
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
    ...(source.externalLock ? { externalLock: true } : {}),
    ...(source.dirty ? { dirty: true } : {}),
    ...(source.externalChanged ? { externalChanged: true } : {}),
  }
}

export function attachTransferredSourceDocuments(documents, install) {
  return documents.map(document => {
    if (!document.source) return { id: document.id, name: document.name }
    const source = install(document.source)
    return source ? { id: document.id, name: document.name, source } : { id: document.id, name: document.name }
  })
}
