import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { record } from './security.mjs'

const LIMIT = 8 * 1024 * 1024
export const MAX_PLUGIN_STORAGE_SCOPES = 32
const SCOPE_RE = /^[a-f0-9]{64}$/
const digest = value => createHash('sha256').update(value).digest('hex')

export function createPluginStorageHost({
  folderScope,
  request,
  registryPath,
  maxScopes = MAX_PLUGIN_STORAGE_SCOPES,
}) {
  let active
  let registryLoaded = false
  const knownScopes = new Set()
  const declaredScopes = new Set()

  function leaseError() {
    return Object.assign(new Error('The plugin storage session ended'), { code: 'PLUGIN_STORAGE_SESSION' })
  }
  function limitError() {
    return Object.assign(new Error('Plugin storage scope limit reached'), { code: 'PLUGIN_STORAGE_LIMIT' })
  }

  async function ensureRegistryLoaded() {
    if (registryLoaded) return
    registryLoaded = true
    const target = typeof registryPath === 'function' ? registryPath() : registryPath
    if (!target) return
    try {
      const raw = await readFile(target, 'utf8')
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed?.known)) {
        for (const item of parsed.known) if (typeof item === 'string' && SCOPE_RE.test(item)) knownScopes.add(item)
      }
      if (Array.isArray(parsed?.declared)) {
        for (const item of parsed.declared) if (typeof item === 'string' && SCOPE_RE.test(item)) declaredScopes.add(item)
      }
    } catch { /* First run or unreadable registry starts empty without blocking. */ }
  }

  async function persistRegistry() {
    const target = typeof registryPath === 'function' ? registryPath() : registryPath
    if (!target) return
    try {
      await writeFile(target, JSON.stringify({
        known: [...knownScopes],
        declared: [...declaredScopes],
      }), 'utf8')
    } catch { /* Best-effort registry persistence. */ }
  }

  async function purgeScope(scope) {
    if (typeof scope !== 'string' || !SCOPE_RE.test(scope)) throw new Error('Invalid plugin storage scope')
    if (active?.scope === scope) active = undefined
    const assertNoop = () => {}
    const keys = await request('plugin.storage.read', { scope, operation: { kind: 'keys' } }, 256, assertNoop)
    if (Array.isArray(keys)) {
      for (const key of keys) {
        if (typeof key !== 'string') continue
        await request('plugin.storage.write', { scope, operation: { kind: 'delete', key } }, 256, assertNoop)
      }
    }
    knownScopes.delete(scope)
    declaredScopes.delete(scope)
    await persistRegistry()
    return { purgedKeys: Array.isArray(keys) ? keys.length : 0 }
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
      if (!knownScopes.has(scope) && knownScopes.size >= maxScopes) {
        throw limitError()
      }
      knownScopes.add(scope)
      void persistRegistry()
      active = { scope, token: randomUUID() }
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
              !Array.isArray(value.parts) || value.parts.length < 1 || value.parts.length > 48 ||
              value.parts.some(part => typeof part !== 'string' || part.length > 200_000))
            throw new Error('Invalid plugin storage bytes')
          bytes = value.parts.reduce((sum, part) => sum + part.length, 0)
        } else if (value.kind === 'undefined') record(value, ['kind'])
        else throw new Error('Invalid plugin storage value')
      } else throw new Error('Invalid plugin storage operation')
      if (operation.kind !== 'keys' && (typeof operation.key !== 'string' ||
          !/^(?:[a-f0-9]{4}){1,200}$/.test(operation.key))) throw new Error('Invalid plugin storage key')
      if (bytes > LIMIT) throw new Error('Plugin storage value exceeds the data limit')
      const method = operation.kind === 'set' || operation.kind === 'delete' ? 'plugin.storage.write' : 'plugin.storage.read'
      const assertCurrent = () => { if (active !== owner) throw leaseError() }
      const result = await request(method, { scope: owner.scope, operation }, bytes, assertCurrent)
      assertCurrent()
      return result
    },
    purgeScope,
    async reconcileDeclaredScopes(activeDeclaredScopes) {
      await ensureRegistryLoaded()
      const current = new Set(
        [...(activeDeclaredScopes ?? [])].filter(scope => typeof scope === 'string' && SCOPE_RE.test(scope)),
      )
      const removed = [...declaredScopes].filter(scope => !current.has(scope))
      const purged = []
      for (const scope of removed) {
        try {
          await purgeScope(scope)
          purged.push(scope)
        } catch { /* Retry on next catalog reconciliation if backend is unavailable. */ }
      }
      for (const scope of current) {
        declaredScopes.add(scope)
        if (knownScopes.size < maxScopes) knownScopes.add(scope)
      }
      await persistRegistry()
      return purged
    },
    end(token) { if (active?.token === token) active = undefined },
    clear() { active = undefined },
  }
}
