import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { writeFileAtomic } from './atomic-replace.mjs'
import { canonicalBase64DecodedLength } from './canonical-base64.mjs'
import { createHostErrorReporter } from './host-error-log.mjs'
import { record } from './security.mjs'

const LIMIT = 8 * 1024 * 1024
export const MAX_PLUGIN_STORAGE_SCOPES = 64
const SCOPE_RE = /^[a-f0-9]{64}$/
const digest = value => createHash('sha256').update(value).digest('hex')
const reportDefaultStorageError = createHostErrorReporter()

export function createPluginStorageHost({
  folderScope,
  request,
  registryPath,
  maxScopes = MAX_PLUGIN_STORAGE_SCOPES,
  reportError = reportDefaultStorageError,
}) {
  let active
  let registryLoad
  let registryLoaded = false
  let loadedTarget
  let registryWrites = Promise.resolve()
  let reconciles = Promise.resolve()
  const knownScopes = new Set()
  const declaredScopes = new Set()
  const pendingCleanups = new Map()
  const currentRegistryPath = () => typeof registryPath === 'function' ? registryPath() : registryPath
  const reportStorageError = operation => {
    try { reportError(operation) } catch (failure) { void failure }
  }
  const touchKnownScope = scope => {
    knownScopes.delete(scope)
    knownScopes.add(scope)
  }
  const evictableScope = () => {
    for (const candidate of knownScopes) {
      if (candidate !== active?.scope && !declaredScopes.has(candidate)) return candidate
    }
    return undefined
  }
  const enforceScopeCeiling = () => {
    while (knownScopes.size > maxScopes) {
      const evicted = evictableScope()
      if (!evicted) break
      knownScopes.delete(evicted)
      void scheduleScopeCleanup(evicted)
    }
  }
  const ingestRegistryRaw = raw => {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed?.declared)) {
      for (const item of parsed.declared) if (typeof item === 'string' && SCOPE_RE.test(item)) declaredScopes.add(item)
    }
    if (Array.isArray(parsed?.known)) {
      for (const item of parsed.known) if (typeof item === 'string' && SCOPE_RE.test(item)) knownScopes.add(item)
    }
    enforceScopeCeiling()
  }
  const deleteScopeKeys = async scope => {
    const assertNoop = () => {}
    const keys = await request('plugin.storage.read', { scope, operation: { kind: 'keys' } }, 256, assertNoop)
    if (Array.isArray(keys)) {
      for (const key of keys) {
        if (typeof key !== 'string') continue
        await request('plugin.storage.write', { scope, operation: { kind: 'delete', key } }, 256, assertNoop)
      }
    }
    return Array.isArray(keys) ? keys.length : 0
  }
  const scheduleScopeCleanup = scope => {
    const previous = pendingCleanups.get(scope) ?? Promise.resolve()
    const next = previous
      .then(() => deleteScopeKeys(scope))
      .catch(() => { reportStorageError('plugin-storage-evict') })
      .finally(() => {
        if (pendingCleanups.get(scope) === next) pendingCleanups.delete(scope)
      })
    pendingCleanups.set(scope, next)
    return next
  }

  function leaseError() {
    return Object.assign(new Error('The plugin storage session ended'), { code: 'PLUGIN_STORAGE_SESSION' })
  }
  function limitError() {
    return Object.assign(new Error('Plugin storage scope limit reached'), { code: 'PLUGIN_STORAGE_LIMIT' })
  }

  function loadRegistrySync() {
    const target = currentRegistryPath()
    if (registryLoaded && loadedTarget === target) return
    registryLoaded = true
    loadedTarget = target
    registryLoad = Promise.resolve()
    if (!target) return
    try {
      ingestRegistryRaw(readFileSync(target, 'utf8'))
    } catch (error) {
      if (error?.code !== 'ENOENT') reportStorageError('plugin-storage-registry')
    }
  }

  function ensureRegistryLoaded() {
    const target = currentRegistryPath()
    if (registryLoaded && loadedTarget === target) return Promise.resolve()
    if (!registryLoad || loadedTarget !== target) {
      const expectedTarget = target
      loadedTarget = target
      registryLoad = (async () => {
        if (!expectedTarget) {
          registryLoaded = true
          return
        }
        try {
          const raw = await readFile(expectedTarget, 'utf8')
          if (registryLoaded && loadedTarget === expectedTarget) return
          ingestRegistryRaw(raw)
        } catch (error) {
          if (error?.code !== 'ENOENT') reportStorageError('plugin-storage-registry')
        } finally {
          if (loadedTarget === expectedTarget) registryLoaded = true
        }
      })()
    }
    return registryLoad
  }

  async function persistRegistry() {
    const write = registryWrites.then(async () => {
      await ensureRegistryLoaded()
      enforceScopeCeiling()
      const target = currentRegistryPath()
      if (!target) return
      await writeFileAtomic(target, JSON.stringify({
        known: [...knownScopes],
        declared: [...declaredScopes],
      }), { mode: 0o600 })
    })
    registryWrites = write.then(() => undefined, () => { reportStorageError('plugin-storage-registry') })
    await registryWrites
  }

  async function purgeScope(scope) {
    if (typeof scope !== 'string' || !SCOPE_RE.test(scope)) throw new Error('Invalid plugin storage scope')
    if (active?.scope === scope) active = undefined
    const pending = pendingCleanups.get(scope)
    if (pending) await pending
    const purgedKeys = await deleteScopeKeys(scope)
    knownScopes.delete(scope)
    declaredScopes.delete(scope)
    await persistRegistry()
    return { purgedKeys }
  }

  async function reconcileScopes(current) {
    await ensureRegistryLoaded()
    const removed = [...declaredScopes].filter(scope => !current.has(scope))
    const purged = []
    for (const scope of removed) {
      try {
        await purgeScope(scope)
        purged.push(scope)
      } catch {
        // Retry on the next catalog reconciliation if the backend is unavailable.
        reportStorageError('plugin-storage-reconcile')
      }
    }
    for (const scope of current) {
      declaredScopes.add(scope)
      while (!knownScopes.has(scope) && knownScopes.size >= maxScopes) {
        const evicted = evictableScope()
        if (!evicted) break
        knownScopes.delete(evicted)
        await scheduleScopeCleanup(evicted)
      }
      if (knownScopes.size < maxScopes) knownScopes.add(scope)
    }
    await persistRegistry()
    return purged
  }

  return {
    begin(source) {
      // Strictly host-owned origins only. Caller-supplied archiveDigest is never trusted.
      record(source, ['folderGrant', 'sample'])
      if (Object.keys(source).length !== 1) throw new Error('Invalid plugin storage origin')
      let scope
      if (Object.hasOwn(source, 'folderGrant')) scope = folderScope(source.folderGrant)
      else if (source.sample === true) scope = digest('bundled-plugin\0labeled-rectangles')
      else throw new Error('Invalid plugin storage origin')
      if (typeof scope !== 'string' || !SCOPE_RE.test(scope)) throw new Error('Invalid plugin storage scope')
      loadRegistrySync()
      while (!knownScopes.has(scope) && knownScopes.size >= maxScopes) {
        const evicted = evictableScope()
        if (!evicted) throw limitError()
        knownScopes.delete(evicted)
        void scheduleScopeCleanup(evicted)
      }
      touchKnownScope(scope)
      void persistRegistry()
      active = { scope, token: randomUUID(), ...(Object.hasOwn(source, 'folderGrant') ? { folderGrant: source.folderGrant } : {}) }
      return active.token
    },
    async call(token, operation) {
      const owner = active
      if (!owner || owner.token !== token) throw leaseError()
      record(operation, ['kind', 'key', 'value'])
      let bytes = 0
      if (operation.kind === 'keys') record(operation, ['kind'])
      else if (operation.kind === 'get' || operation.kind === 'delete') record(operation, ['kind', 'key'])
      else if (operation.kind === 'set') {
        const value = record(operation.value, ['kind', 'json', 'rawBytes', 'parts'])
        if (value.kind === 'json') {
          record(value, ['kind', 'json'])
          if (typeof value.json !== 'string') throw new Error('Invalid plugin storage JSON')
          bytes = Buffer.byteLength(value.json, 'utf8')
        } else if (value.kind === 'bytes') {
          record(value, ['kind', 'rawBytes', 'parts'])
          if (!Number.isInteger(value.rawBytes) || value.rawBytes < 0 || value.rawBytes > 5 * 1024 * 1024 ||
              !Array.isArray(value.parts) || value.parts.length < 1 || value.parts.length > 48)
            throw new Error('Invalid plugin storage bytes')
          let decodedTotal = 0
          for (const part of value.parts) {
            if (typeof part !== 'string') throw new Error('Invalid plugin storage bytes')
            const partUtf8Bytes = Buffer.byteLength(part, 'utf8')
            if (partUtf8Bytes > 200_000) throw new Error('Invalid plugin storage bytes')
            if (part.length > 0) {
              const decoded = canonicalBase64DecodedLength(part)
              if (decoded < 0) throw new Error('Invalid plugin storage bytes')
              decodedTotal += decoded
            } else if (value.parts.length !== 1 || value.rawBytes !== 0) {
              throw new Error('Invalid plugin storage bytes')
            }
            bytes += partUtf8Bytes
          }
          if (decodedTotal !== value.rawBytes) throw new Error('Invalid plugin storage bytes')
        } else if (value.kind === 'undefined') record(value, ['kind'])
        else throw new Error('Invalid plugin storage value')
      } else throw new Error('Invalid plugin storage operation')
      if (operation.kind !== 'keys' && (typeof operation.key !== 'string' ||
          !/^(?:[a-f0-9]{4}){1,200}$/.test(operation.key))) throw new Error('Invalid plugin storage key')
      if (bytes > LIMIT) throw new Error('Plugin storage value exceeds the data limit')
      const method = operation.kind === 'set' || operation.kind === 'delete' ? 'plugin.storage.write' : 'plugin.storage.read'
      const assertCurrent = () => { if (active !== owner) throw leaseError() }
      const pending = pendingCleanups.get(owner.scope)
      if (pending) {
        await pending
        assertCurrent()
      }
      if (knownScopes.has(owner.scope)) touchKnownScope(owner.scope)
      const result = await request(method, { scope: owner.scope, operation }, bytes, assertCurrent)
      assertCurrent()
      return result
    },
    purgeScope,
    async reconcileDeclaredScopes(activeDeclaredScopes) {
      const current = new Set(
        [...(activeDeclaredScopes ?? [])].filter(scope => typeof scope === 'string' && SCOPE_RE.test(scope)),
      )
      // The scan result is a snapshot. Keep async cleanup and registry mutation
      // in scan order, not merely the final writes to disk.
      const next = reconciles.then(() => reconcileScopes(current))
      reconciles = next.then(() => undefined, () => undefined)
      return next
    },
    isScopeActive(scope) {
      return typeof scope === 'string' && active?.scope === scope
    },
    activeGrant() {
      return active?.folderGrant ?? null
    },
    end(token) { if (active?.token === token) active = undefined },
    clear() { active = undefined },
    async flush() {
      await reconciles
      await Promise.all(pendingCleanups.values())
      await registryWrites
    },
  }
}
