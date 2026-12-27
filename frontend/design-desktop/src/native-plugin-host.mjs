import { constants, closeSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash, createPublicKey, randomUUID, timingSafeEqual, verify } from 'node:crypto'
import { renameWithRetrySync } from './atomic-replace.mjs'
import { nativeChildSpawnOptions, terminateNativeProcessTree } from './native-plugin-process.mjs'
import { validateNativePluginPolicy, validNativeDomains } from './native-plugin-policy.mjs'

export const NATIVE_PLUGIN_SCHEMA = 'futureox.native-plugin@1'
export const NATIVE_PLUGIN_PROTOCOL = 1
export const NATIVE_PLUGIN_PROTOCOL_V2 = 2
export const NATIVE_PLUGIN_RPC_BYTES = 4 * 1024 * 1024
export const NATIVE_PLUGIN_RPC_TOTAL_BYTES = 32 * 1024 * 1024
export const NATIVE_PLUGIN_STORAGE_FILE_BYTES = 4 * 1024 * 1024
export const NATIVE_PLUGIN_STORAGE_SCOPE_BYTES = 1024 * 1024
export const NATIVE_PLUGIN_MAX_HOST_REQUESTS = 256
export const NATIVE_PLUGIN_EXECUTABLE_BYTES = 64 * 1024 * 1024
export const NATIVE_PLUGIN_POLICY_BYTES = 128 * 1024
export const NATIVE_PLUGIN_INPUT_BYTES = 64 * 1024
export const NATIVE_PLUGIN_OUTPUT_BYTES = 1024 * 1024
export const NATIVE_PLUGIN_TIMEOUT_MS = 30_000
export const NATIVE_PLUGIN_PERMISSIONS = Object.freeze(['notify', 'document.read', 'document.write', 'storage', 'network', 'ui'])
export const NATIVE_PLUGIN_PLATFORMS = Object.freeze([
  'darwin-arm64', 'darwin-x64', 'win32-x64', 'win32-arm64', 'linux-x64', 'linux-arm64',
])
const platformSet = new Set(NATIVE_PLUGIN_PLATFORMS)
const permissionSet = new Set(NATIVE_PLUGIN_PERMISSIONS)
const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const reservedKeys = new Set(['__proto__', 'constructor', 'prototype'])

export function nativePluginError(code, message) {
  return Object.assign(new Error(message), { code })
}

export function nativePlatformKey(platform = process.platform, arch = process.arch) {
  const key = `${platform}-${arch}`
  return platformSet.has(key) ? key : null
}

function requiredText(value, max, label) {
  if (typeof value !== 'string') throw new Error(`Invalid native plugin ${label}`)
  const text = value.trim()
  if (!text || text.length > max || /[\u0000-\u001f\u007f]/.test(text)) throw new Error(`Invalid native plugin ${label}`)
  return text
}

function relativeExecutable(value) {
  if (typeof value !== 'string') throw new Error('Invalid native plugin executable')
  const file = value.trim().replaceAll('\\', '/').replace(/^\.\//, '')
  if (!file || file.length > 200 || file.startsWith('/') || file.includes(':') || /[\u0000-\u001f\u007f]/.test(file)) {
    throw new Error('Invalid native plugin executable')
  }
  const parts = file.split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || part === '__MACOSX' || part.startsWith('._'))) {
    throw new Error('Invalid native plugin executable')
  }
  return parts.join('/')
}

export function isNativePluginManifestObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value) && value.schema === NATIVE_PLUGIN_SCHEMA
}

export function parseNativePluginManifestValue(value) {
  if (!isNativePluginManifestObject(value)) throw new Error('Invalid native plugin manifest')
  const id = requiredText(value.id, 128, 'id')
  if (!idPattern.test(id) || reservedKeys.has(id) || /^(?:futureox\.local\.folder|local-folder):/i.test(id)) {
    throw new Error('Invalid native plugin id')
  }
  const name = requiredText(value.name, 120, 'name')
  const version = value.version === undefined ? '1.0.0' : requiredText(value.version, 40, 'version')
  if (!value.executables || typeof value.executables !== 'object' || Array.isArray(value.executables)) {
    throw new Error('Invalid native plugin executables')
  }
  const entries = Object.entries(value.executables)
  if (!entries.length || entries.length > 16) throw new Error('Invalid native plugin executables')
  const executables = {}
  for (const [platform, file] of entries) {
    if (!platformSet.has(platform) || reservedKeys.has(platform)) throw new Error('Invalid native plugin platform')
    if (Object.hasOwn(executables, platform)) throw new Error('Invalid native plugin platform')
    executables[platform] = relativeExecutable(file)
  }
  const rawPermissions = value.permissions === undefined ? [] : value.permissions
  if (!Array.isArray(rawPermissions) || rawPermissions.length > 16) throw new Error('Invalid native plugin permissions')
  const permissions = []
  for (const item of rawPermissions) {
    if (typeof item !== 'string' || !permissionSet.has(item) || permissions.includes(item)) {
      throw new Error('Invalid native plugin permission')
    }
    permissions.push(item)
  }
  const protocol = value.protocol === undefined ? NATIVE_PLUGIN_PROTOCOL : value.protocol
  if (protocol !== NATIVE_PLUGIN_PROTOCOL && protocol !== NATIVE_PLUGIN_PROTOCOL_V2) throw new Error('Invalid native plugin protocol')
  const rawNetworkDomains = value.networkDomains === undefined ? [] : value.networkDomains
  if (!validNativeDomains(rawNetworkDomains)) {
    throw new Error('Invalid native plugin network domains')
  }
  const networkDomains = [...new Set(rawNetworkDomains.map(item => item.trim()))]
  return { id, name, version, native: true, protocol, executables, permissions, networkDomains, allowedDomains: [] }
}

export function parseNativePluginManifest(text, { manifestPath = 'manifest.json' } = {}) {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > 64 * 1024) throw new Error('Invalid native plugin manifest')
  if (!String(manifestPath).replaceAll('\\', '/').endsWith('manifest.json')) throw new Error('Invalid native plugin manifest')
  let value
  try { value = JSON.parse(text) } catch { throw new Error('Invalid native plugin manifest') }
  return parseNativePluginManifestValue(value)
}

function assertNoSymlinkPath(root, target) {
  const rel = path.relative(root, target)
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw nativePluginError('NATIVE_EXECUTABLE_DENIED', 'Native plugin executable escapes its package')
  }
  let current = root
  for (const part of rel.split(path.sep)) {
    current = path.join(current, part)
    let stat
    try { stat = lstatSync(current) } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') throw nativePluginError('NATIVE_EXECUTABLE_MISSING', 'Native plugin executable is missing')
      throw nativePluginError('NATIVE_EXECUTABLE_DENIED', 'Native plugin executable cannot be inspected')
    }
    if (stat.isSymbolicLink()) throw nativePluginError('NATIVE_EXECUTABLE_DENIED', 'Native plugin executable cannot be a symlink')
  }
}

function readBoundedBytes(filePath, limit, { missingCode = 'NATIVE_EXECUTABLE_MISSING', sizeCode = 'NATIVE_EXECUTABLE_DENIED', validateAdmitted = null } = {}) {
  let stat
  try { stat = lstatSync(filePath) } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') throw nativePluginError(missingCode, 'Native plugin executable is missing')
    throw nativePluginError('NATIVE_EXECUTABLE_DENIED', 'Native plugin executable cannot be inspected')
  }
  if (!stat.isFile() || stat.isSymbolicLink()) throw nativePluginError('NATIVE_EXECUTABLE_DENIED', 'Native plugin executable is not a regular file')
  if (stat.size <= 0 || stat.size > limit) throw nativePluginError(sizeCode, 'Native plugin executable has an invalid size')
  const fd = openSync(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const admitted = fstatSync(fd)
    if (!admitted.isFile() || admitted.dev !== stat.dev || admitted.ino !== stat.ino || admitted.size !== stat.size || admitted.size > limit) {
      throw nativePluginError('NATIVE_EXECUTABLE_DENIED', 'Native plugin executable changed while being read')
    }
    validateAdmitted?.(admitted)
    const data = Buffer.allocUnsafe(admitted.size + 1)
    let size = 0
    while (size < data.length) {
      const read = readSync(fd, data, size, data.length - size, size)
      if (!read) break
      size += read
    }
    if (size !== admitted.size) throw nativePluginError('NATIVE_EXECUTABLE_DENIED', 'Native plugin executable changed while being read')
    return Buffer.from(data.subarray(0, size))
  } finally { closeSync(fd) }
}

export function resolveNativeFolderExecutable(root, manifest, platformKey = nativePlatformKey(), { readBytes = true } = {}) {
  if (!platformKey) throw nativePluginError('NATIVE_PLATFORM_UNSUPPORTED', 'Native plugins are unsupported on this platform')
  const relative = manifest.executables[platformKey]
  if (!relative) throw nativePluginError('NATIVE_PLATFORM_UNSUPPORTED', `Native plugin has no executable for ${platformKey}`)
  const rootReal = realpathSync(root)
  if (!statSync(rootReal).isDirectory()) throw nativePluginError('NATIVE_EXECUTABLE_DENIED', 'Native plugin package is not a directory')
  const candidate = path.resolve(rootReal, ...relative.split('/'))
  assertNoSymlinkPath(rootReal, candidate)
  if (process.platform === 'win32' && path.extname(candidate).toLowerCase() !== '.exe') {
    throw nativePluginError('NATIVE_EXECUTABLE_DENIED', 'Windows native plugins must provide an .exe executable')
  }
  let stat
  try { stat = lstatSync(candidate) } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') throw nativePluginError('NATIVE_EXECUTABLE_MISSING', 'Native plugin executable is missing')
    throw nativePluginError('NATIVE_EXECUTABLE_DENIED', 'Native plugin executable cannot be inspected')
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 || stat.size > NATIVE_PLUGIN_EXECUTABLE_BYTES) {
    throw nativePluginError('NATIVE_EXECUTABLE_DENIED', 'Native plugin executable is invalid')
  }
  if (process.platform !== 'win32' && (stat.mode & 0o111) === 0) {
    throw nativePluginError('NATIVE_EXECUTABLE_DENIED', 'Native plugin executable is not executable')
  }
  const bytes = readBytes ? readBoundedBytes(candidate, NATIVE_PLUGIN_EXECUTABLE_BYTES) : undefined
  return { relative, ...(bytes ? { bytes } : {}), basename: path.basename(relative), absolute: candidate }
}

function assertSafePolicyMode(stat) {
  if (process.platform !== 'win32' && (stat.mode & 0o022) !== 0) {
    throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin host policy is invalid')
  }
}

function readHostPolicy(policyPath) {
  if (typeof policyPath !== 'string' || !policyPath) {
    throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin host policy is not configured')
  }
  let stat
  try { stat = lstatSync(policyPath) } catch {
    throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin host policy is missing')
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 || stat.size > NATIVE_PLUGIN_POLICY_BYTES) {
    throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin host policy is invalid')
  }
  assertSafePolicyMode(stat)
  let bytes
  try {
    bytes = readBoundedBytes(policyPath, NATIVE_PLUGIN_POLICY_BYTES, {
      missingCode: 'NATIVE_POLICY_DENIED',
      sizeCode: 'NATIVE_POLICY_DENIED',
      validateAdmitted: assertSafePolicyMode,
    })
  } catch { throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin host policy is invalid') }
  let policy
  try { policy = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')) } catch {
    throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin host policy is invalid')
  }
  try {
    validateNativePluginPolicy(policy, {
      permissions: NATIVE_PLUGIN_PERMISSIONS,
      platforms: NATIVE_PLUGIN_PLATFORMS,
      maxTimeoutMs: NATIVE_PLUGIN_TIMEOUT_MS,
      maxOutputBytes: NATIVE_PLUGIN_OUTPUT_BYTES,
    })
  } catch {
    throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin host policy is invalid')
  }
  return policy
}

function boundedInteger(value, fallback, min, max) {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || value < min || value > max) {
    throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin host policy is invalid')
  }
  return value
}

function resolvePolicyGrant(policy, manifest, platformKey, bytes) {
  const plugins = policy.plugins
  const plugin = Object.hasOwn(plugins, manifest.id) ? plugins[manifest.id] : null
  if (!plugin || typeof plugin !== 'object' || Array.isArray(plugin) || plugin.enabled !== true) {
    throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin is not authorized by host policy')
  }
  const platforms = plugin.platforms
  if (!platforms || typeof platforms !== 'object' || Array.isArray(platforms)) {
    throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin is not authorized by host policy')
  }
  const entry = Object.hasOwn(platforms, platformKey) ? platforms[platformKey] : null
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin is not authorized on this platform')
  }
  if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(entry.sha256)) {
    throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin host policy is invalid')
  }
  const digest = createHash('sha256').update(bytes).digest()
  const expected = Buffer.from(entry.sha256, 'hex')
  if (digest.length !== expected.length || !timingSafeEqual(digest, expected)) {
    throw nativePluginError('NATIVE_DIGEST_MISMATCH', 'Native plugin executable does not match host policy')
  }
  if (entry.signature !== undefined) {
    const signature = entry.signature
    if (!signature || typeof signature !== 'object' || Array.isArray(signature) || signature.algorithm !== 'ed25519' ||
        typeof signature.publicKeySpkiBase64 !== 'string' || signature.publicKeySpkiBase64.length > 4096 ||
        typeof signature.signatureBase64 !== 'string' || signature.signatureBase64.length > 4096) {
      throw nativePluginError('NATIVE_SIGNATURE_DENIED', 'Native plugin signature policy is invalid')
    }
    try {
      const key = createPublicKey({ key: Buffer.from(signature.publicKeySpkiBase64, 'base64'), format: 'der', type: 'spki' })
      const sig = Buffer.from(signature.signatureBase64, 'base64')
      if (key.asymmetricKeyType !== 'ed25519' || sig.length !== 64 || !verify(null, bytes, key, sig)) {
        throw nativePluginError('NATIVE_SIGNATURE_DENIED', 'Native plugin signature is invalid')
      }
    } catch (error) {
      if (error?.code === 'NATIVE_SIGNATURE_DENIED') throw error
      throw nativePluginError('NATIVE_SIGNATURE_DENIED', 'Native plugin signature is invalid')
    }
  }
  const rawPermissions = entry.permissions === undefined ? [] : entry.permissions
  if (!Array.isArray(rawPermissions) || rawPermissions.length > 16) {
    throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin host policy is invalid')
  }
  const permissions = new Set()
  for (const permission of rawPermissions) {
    if (typeof permission !== 'string' || !permissionSet.has(permission)) {
      throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin host policy is invalid')
    }
    if (manifest.permissions.includes(permission)) permissions.add(permission)
  }
  const rawDomains = entry.networkDomains === undefined ? [] : entry.networkDomains
  if (!validNativeDomains(rawDomains)) {
    throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin host policy is invalid')
  }
  const declaredDomains = new Set(manifest.networkDomains ?? [])
  const networkDomains = [...new Set(rawDomains.map(item => item.trim()).filter(item => declaredDomains.has(item)))]
  let sandbox = null
  if (entry.sandbox !== undefined && entry.sandbox !== 'none') {
    if (!plainRecord(entry.sandbox) || !Array.isArray(entry.sandbox.command) ||
        entry.sandbox.command.length < 1 || entry.sandbox.command.length > 32 ||
        entry.sandbox.command.some(item => typeof item !== 'string' || !item || item.length > 4000 || /[\u0000-\u001f\u007f]/.test(item)) ||
        !path.isAbsolute(entry.sandbox.command[0])) {
      throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin sandbox policy is invalid')
    }
    let stat
    let resolved
    try {
      resolved = realpathSync(entry.sandbox.command[0])
      stat = statSync(resolved)
    } catch {
      throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin sandbox command is unavailable')
    }
    if (!stat.isFile() || (process.platform !== 'win32' && (stat.mode & 0o111) === 0)) {
      throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin sandbox command is invalid')
    }
    sandbox = {
      command: [resolved, ...entry.sandbox.command.slice(1)],
      identity: { resolved, dev: stat.dev, ino: stat.ino, size: stat.size, mode: stat.mode },
    }
  }
  return {
    permissions,
    networkDomains,
    sandbox,
    timeoutMs: boundedInteger(entry.timeoutMs, 5000, 100, NATIVE_PLUGIN_TIMEOUT_MS),
    maxOutputBytes: boundedInteger(entry.maxOutputBytes, 65_536, 256, NATIVE_PLUGIN_OUTPUT_BYTES),
  }
}

function cleanNativeEnv(manifest, platformKey, source, protocol = NATIVE_PLUGIN_PROTOCOL) {
  const env = {
    FUTUREOX_NATIVE_PROTOCOL: String(protocol),
    FUTUREOX_NATIVE_PLUGIN_ID: manifest.id,
    FUTUREOX_NATIVE_PLATFORM: platformKey,
  }
  for (const key of ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE']) {
    if (typeof source?.[key] === 'string') env[key] = source[key]
  }
  return env
}

function plainRecord(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function normalizeStorageKey(key) {
  if (typeof key !== 'string' || !key || key.length > 200 || /[\u0000-\u001f\u007f]/.test(key) || reservedKeys.has(key)) {
    throw nativePluginError('NATIVE_PROTOCOL_ERROR', 'Invalid native plugin storage key')
  }
  return key
}

function emptyNativeStorage() {
  return { version: 1, plugins: {} }
}

function loadNativeStorage(storagePath) {
  if (typeof storagePath !== 'string' || !storagePath) {
    throw nativePluginError('NATIVE_STORAGE_DENIED', 'Native plugin storage is unavailable')
  }
  let stat
  try { stat = lstatSync(storagePath) } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return emptyNativeStorage()
    throw nativePluginError('NATIVE_STORAGE_DENIED', 'Native plugin storage is unavailable')
  }
  if (!stat.isFile() || stat.isSymbolicLink()) throw nativePluginError('NATIVE_STORAGE_DENIED', 'Native plugin storage is invalid')
  let bytes
  try {
    bytes = readBoundedBytes(storagePath, NATIVE_PLUGIN_STORAGE_FILE_BYTES, { missingCode: 'NATIVE_STORAGE_DENIED', sizeCode: 'NATIVE_STORAGE_DENIED' })
  } catch { throw nativePluginError('NATIVE_STORAGE_DENIED', 'Native plugin storage is invalid') }
  let value
  try { value = JSON.parse(bytes.toString('utf8')) } catch { throw nativePluginError('NATIVE_STORAGE_DENIED', 'Native plugin storage is invalid') }
  if (!plainRecord(value) || value.version !== 1 || !plainRecord(value.plugins)) {
    throw nativePluginError('NATIVE_STORAGE_DENIED', 'Native plugin storage is invalid')
  }
  return value
}

function saveNativeStorage(storagePath, data) {
  if (typeof storagePath !== 'string' || !storagePath) throw nativePluginError('NATIVE_STORAGE_DENIED', 'Native plugin storage is unavailable')
  const text = JSON.stringify(data)
  if (Buffer.byteLength(text, 'utf8') > NATIVE_PLUGIN_STORAGE_FILE_BYTES) {
    throw nativePluginError('NATIVE_STORAGE_DENIED', 'Native plugin storage limit exceeded')
  }
  mkdirSync(path.dirname(storagePath), { recursive: true, mode: 0o700 })
  const temp = `${storagePath}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, text, { mode: 0o600 })
    renameWithRetrySync(temp, storagePath)
  } catch {
    try { rmSync(temp, { force: true }) } catch { /* best effort */ }
    throw nativePluginError('NATIVE_STORAGE_DENIED', 'Native plugin storage could not be saved')
  }
}

function purgePluginEntryFromState(filePath, pluginId, limit) {
  if (typeof filePath !== 'string' || !filePath) return false
  let stat
  try { stat = lstatSync(filePath) } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false
    throw nativePluginError('NATIVE_STORAGE_DENIED', 'Native plugin state is unavailable')
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw nativePluginError('NATIVE_STORAGE_DENIED', 'Native plugin state is invalid')
  }
  let bytes
  try {
    bytes = readBoundedBytes(filePath, limit, { missingCode: 'NATIVE_STORAGE_DENIED', sizeCode: 'NATIVE_STORAGE_DENIED' })
  } catch {
    throw nativePluginError('NATIVE_STORAGE_DENIED', 'Native plugin state is invalid')
  }
  let value
  try { value = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')) } catch {
    throw nativePluginError('NATIVE_STORAGE_DENIED', 'Native plugin state is invalid')
  }
  if (!plainRecord(value) || value.version !== 1 || !plainRecord(value.plugins)) {
    throw nativePluginError('NATIVE_STORAGE_DENIED', 'Native plugin state is invalid')
  }
  if (!Object.hasOwn(value.plugins, pluginId)) return false
  const plugins = { ...value.plugins }
  delete plugins[pluginId]
  const text = JSON.stringify({ ...value, plugins })
  if (Buffer.byteLength(text, 'utf8') > limit) {
    throw nativePluginError('NATIVE_STORAGE_DENIED', 'Native plugin state limit exceeded')
  }
  const temp = `${filePath}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, text, { mode: 0o600 })
    renameWithRetrySync(temp, filePath)
  } catch {
    try { rmSync(temp, { force: true }) } catch { /* best effort */ }
    throw nativePluginError('NATIVE_STORAGE_DENIED', 'Native plugin state could not be saved')
  }
  return true
}

/** Remove one plugin's runtime storage entry during uninstall. Host-owned
 * native-plugin-policy.json is never read or modified by renderer removals. */
export function purgeNativePluginState(pluginId, { storagePath = null } = {}) {
  if (typeof pluginId !== 'string' || !idPattern.test(pluginId)) return false
  if (!storagePath) return false
  return purgePluginEntryFromState(storagePath, pluginId, NATIVE_PLUGIN_STORAGE_FILE_BYTES)
}

function storageEntryBytes(entry) {
  return Buffer.byteLength(JSON.stringify(entry), 'utf8')
}

function handleNativeStorage(method, storagePath, pluginId, params) {
  const data = loadNativeStorage(storagePath)
  const existing = Object.hasOwn(data.plugins, pluginId) && plainRecord(data.plugins[pluginId]) ? data.plugins[pluginId] : null
  const entries = Array.isArray(existing?.entries) ? existing.entries.filter(entry => plainRecord(entry) && typeof entry.key === 'string') : []
  if (method === 'storage.keys') {
    if (!plainRecord(params)) throw nativePluginError('NATIVE_PROTOCOL_ERROR', 'Invalid native plugin storage parameters')
    return { keys: entries.map(entry => entry.key).sort((left, right) => left.localeCompare(right, 'en')).slice(0, 512) }
  }
  if (!plainRecord(params)) throw nativePluginError('NATIVE_PROTOCOL_ERROR', 'Invalid native plugin storage parameters')
  const key = normalizeStorageKey(params.key)
  const index = entries.findIndex(entry => entry.key === key)
  if (method === 'storage.get') {
    return index < 0 ? { found: false, value: null } : { found: true, value: entries[index].value ?? null }
  }
  if (method === 'storage.delete') {
    if (index >= 0) entries.splice(index, 1)
    data.plugins[pluginId] = { entries }
    saveNativeStorage(storagePath, data)
    return { deleted: index >= 0 }
  }
  if (method === 'storage.set') {
    if (!Object.hasOwn(params, 'value')) throw nativePluginError('NATIVE_PROTOCOL_ERROR', 'Native plugin storage set requires a value')
    let serialized
    try { serialized = JSON.stringify(params.value) } catch { throw nativePluginError('NATIVE_PROTOCOL_ERROR', 'Native plugin storage value must be JSON serializable') }
    if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > 128 * 1024) {
      throw nativePluginError('NATIVE_STORAGE_DENIED', 'Native plugin storage value is too large')
    }
    const next = index >= 0 ? { key, value: JSON.parse(serialized) } : { key, value: JSON.parse(serialized) }
    if (index >= 0) entries[index] = next
    else {
      if (entries.length >= 512) throw nativePluginError('NATIVE_STORAGE_DENIED', 'Native plugin storage key limit exceeded')
      entries.push(next)
    }
    if (entries.reduce((sum, entry) => sum + storageEntryBytes(entry), 0) > NATIVE_PLUGIN_STORAGE_SCOPE_BYTES) {
      throw nativePluginError('NATIVE_STORAGE_DENIED', 'Native plugin storage scope limit exceeded')
    }
    data.plugins[pluginId] = { entries }
    saveNativeStorage(storagePath, data)
    return { saved: true }
  }
  throw nativePluginError('NATIVE_PROTOCOL_ERROR', 'Unsupported native plugin storage method')
}

const HOST_METHOD_PERMISSIONS = Object.freeze({
  'document.read': 'document.read',
  'document.write': 'document.write',
  'storage.get': 'storage',
  'storage.set': 'storage',
  'storage.delete': 'storage',
  'storage.keys': 'storage',
  'network.fetch': 'network',
  'ui.open': 'ui',
  'ui.post': 'ui',
  'ui.close': 'ui',
})

async function invokeHostRequest(method, params, { manifest, grant, services }) {
  const permission = Object.hasOwn(HOST_METHOD_PERMISSIONS, method) ? HOST_METHOD_PERMISSIONS[method] : null
  if (!permission) throw nativePluginError('NATIVE_PROTOCOL_ERROR', 'Unsupported native plugin host method')
  if (!grant.permissions.has(permission)) {
    throw nativePluginError('NATIVE_PERMISSION_DENIED', `Native plugin permission ${permission} was not granted by host policy`)
  }
  services.assertEnabled?.()
  if (method.startsWith('storage.')) return handleNativeStorage(method, services.storagePath, manifest.id, params)
  if (method === 'network.fetch') {
    if (!grant.networkDomains.length) throw nativePluginError('NATIVE_NETWORK_DENIED', 'Native plugin network access is not authorized')
    if (typeof services.networkFetch !== 'function') throw nativePluginError('NATIVE_NETWORK_DENIED', 'Native plugin network bridge is unavailable')
    if (!plainRecord(params)) throw nativePluginError('NATIVE_PROTOCOL_ERROR', 'Invalid native plugin network parameters')
    try { return await services.networkFetch(params, grant.networkDomains) }
    catch { throw nativePluginError('NATIVE_NETWORK_DENIED', 'Native plugin network request is not authorized') }
  }
  if (typeof services.hostRequest !== 'function') throw nativePluginError('NATIVE_HOST_ERROR', 'Native plugin host bridge is unavailable')
  try { return await services.hostRequest(method, params ?? null) }
  catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 300) : 'Native plugin host request failed'
    const code = typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code) ? error.code : 'NATIVE_HOST_ERROR'
    throw nativePluginError(code, message)
  }
}

function validateResponse(response, protocol, grant) {
  if (!plainRecord(response) || response.protocol !== protocol || typeof response.ok !== 'boolean') {
    throw nativePluginError('NATIVE_PROTOCOL_ERROR', `Native plugin response does not match protocol ${protocol}`)
  }
  if (!response.ok) {
    const message = typeof response.error === 'string' && response.error.trim()
      ? response.error.trim().slice(0, 500)
      : 'Native plugin reported failure'
    throw nativePluginError('NATIVE_PLUGIN_FAILED', message)
  }
  const rawMessages = response.messages === undefined ? [] : response.messages
  if (!Array.isArray(rawMessages) || rawMessages.length > 32) {
    throw nativePluginError('NATIVE_PROTOCOL_ERROR', 'Native plugin response has invalid messages')
  }
  const messages = []
  for (const item of rawMessages) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || item.type !== 'notify' ||
        typeof item.text !== 'string' || !item.text || item.text.length > 500 ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Bidi_Control}]/u.test(item.text)) {
      throw nativePluginError('NATIVE_PROTOCOL_ERROR', 'Native plugin response has invalid messages')
    }
    messages.push({ type: 'notify', text: item.text })
  }
  if (messages.length && !grant.permissions.has('notify')) {
    throw nativePluginError('NATIVE_PERMISSION_DENIED', 'Native plugin permission "notify" was not granted by host policy')
  }
  return { messages, result: response.result === undefined ? null : response.result }
}

function assertSandboxIdentity(sandbox) {
  const identity = sandbox?.identity
  if (!identity) return
  let currentReal
  let current
  try {
    currentReal = realpathSync(identity.resolved)
    current = statSync(currentReal)
  } catch {
    throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin sandbox command is unavailable')
  }
  if (currentReal !== identity.resolved || !current.isFile() ||
      current.dev !== identity.dev || current.ino !== identity.ino ||
      current.size !== identity.size || current.mode !== identity.mode ||
      (process.platform !== 'win32' && (current.mode & 0o111) === 0)) {
    throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin sandbox command is invalid')
  }
}

function runChild(executable, cwd, env, request, timeoutMs, maxOutputBytes, spawnImpl, sandbox = null, signal = null) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(nativePluginError('NATIVE_CANCELLED', 'Native plugin was stopped'))
      return
    }
    let child
    try {
      if (sandbox) assertSandboxIdentity(sandbox)
      child = spawnImpl(sandbox ? sandbox.command[0] : executable, sandbox ? [...sandbox.command.slice(1), executable] : [], {
        cwd, env, ...nativeChildSpawnOptions(),
      })
    } catch (error) {
      reject(typeof error?.code === 'string' && error.code.startsWith('NATIVE_')
        ? error
        : nativePluginError('NATIVE_PLUGIN_FAILED', 'Native plugin could not be started'))
      return
    }
    let settled = false
    let outBytes = 0
    let errBytes = 0
    const stdout = []
    const stderr = []
    let onAbort = null
    const finish = (fn) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (onAbort) signal?.removeEventListener('abort', onAbort)
      fn()
    }
    const fail = (code, message) => {
      if (settled) return
      finish(() => {
        const report = () => reject(nativePluginError(code, message))
        void terminateNativeProcessTree(child).then(report, report)
      })
    }
    const timer = setTimeout(() => fail('NATIVE_TIMEOUT', 'Native plugin timed out'), timeoutMs)
    timer.unref?.()
    onAbort = () => fail('NATIVE_CANCELLED', 'Native plugin was stopped')
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) { onAbort(); return }
    child.on('error', () => fail('NATIVE_PLUGIN_FAILED', 'Native plugin could not be started'))
    child.stdout.on('data', chunk => {
      outBytes += chunk.length
      if (outBytes > maxOutputBytes) { fail('NATIVE_OUTPUT_LIMIT', 'Native plugin output exceeded the host limit'); return }
      stdout.push(chunk)
    })
    child.stderr.on('data', chunk => {
      errBytes += chunk.length
      if (errBytes > maxOutputBytes) fail('NATIVE_OUTPUT_LIMIT', 'Native plugin output exceeded the host limit')
      else stderr.push(chunk)
    })
    child.on('close', (code, signal) => {
      finish(() => resolve({ code, signal, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) }))
    })
    child.stdin.on('error', () => {})
    child.stdin.end(request, 'utf8')
  })
}

function runChildV2(executable, cwd, env, request, timeoutMs, maxOutputBytes, spawnImpl, { manifest, grant, services, sandbox = null, signal = null }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(nativePluginError('NATIVE_CANCELLED', 'Native plugin was stopped'))
      return
    }
    let child
    try {
      if (sandbox) assertSandboxIdentity(sandbox)
      child = spawnImpl(sandbox ? sandbox.command[0] : executable, sandbox ? [...sandbox.command.slice(1), executable] : [], {
        cwd, env, ...nativeChildSpawnOptions(),
      })
    } catch (error) {
      reject(typeof error?.code === 'string' && error.code.startsWith('NATIVE_')
        ? error
        : nativePluginError('NATIVE_PLUGIN_FAILED', 'Native plugin could not be started'))
      return
    }
    let settled = false
    let totalOutBytes = 0
    let finalBytes = 0
    let errBytes = 0
    let pendingLine = Buffer.alloc(0)
    let finalResponse = null
    let requestCount = 0
    const seenIds = new Set()
    const inFlightRequests = new Set()
    let onAbort = null
    const finish = (fn) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (onAbort) signal?.removeEventListener('abort', onAbort)
      fn()
    }
    const fail = (code, message) => {
      if (settled) return
      finish(() => {
        const report = () => reject(nativePluginError(code, message))
        void terminateNativeProcessTree(child).then(report, report)
      })
    }
    const timer = setTimeout(() => fail('NATIVE_TIMEOUT', 'Native plugin timed out'), timeoutMs)
    timer.unref?.()
    onAbort = () => fail('NATIVE_CANCELLED', 'Native plugin was stopped')
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) { onAbort(); return }
    const writeLine = (value) => {
      if (settled || !child.stdin?.writable) return false
      let text
      try { text = JSON.stringify(value) } catch { return false }
      if (Buffer.byteLength(text, 'utf8') > NATIVE_PLUGIN_RPC_BYTES) return false
      try { child.stdin.write(text + '\n', 'utf8'); return true } catch { return false }
    }
    const sendEvent = (event, payload) => {
      if (typeof event !== 'string' || !event || event.length > 80 || /[\u0000-\u001f\u007f]/.test(event)) {
        throw nativePluginError('NATIVE_PROTOCOL_ERROR', 'Invalid native plugin event')
      }
      return writeLine({ type: 'host-event', event, payload: payload ?? null })
    }
    if (typeof services.onEventWriter === 'function') {
      try { services.onEventWriter(sendEvent) } catch { /* the run still fails closed on its own */ }
    }
    const handleHostRequest = async (message) => {
      const rawId = message.id
      const id = typeof rawId === 'string' || typeof rawId === 'number' ? String(rawId) : ''
      if (!id || id.length > 80 || seenIds.has(id) || typeof message.method !== 'string' || message.method.length > 80) {
        fail('NATIVE_PROTOCOL_ERROR', 'Native plugin sent an invalid host request')
        return
      }
      seenIds.add(id)
      requestCount += 1
      if (requestCount > NATIVE_PLUGIN_MAX_HOST_REQUESTS) {
        fail('NATIVE_PLUGIN_FAILED', 'Native plugin exceeded the host request limit')
        return
      }
      try {
        const result = await invokeHostRequest(message.method, message.params, { manifest, grant, services })
        let response
        try { response = JSON.stringify({ type: 'host-response', id: rawId, ok: true, result: result === undefined ? null : result }) }
        catch { throw nativePluginError('NATIVE_HOST_ERROR', 'Native plugin host response is not JSON serializable') }
        if (Buffer.byteLength(response, 'utf8') > NATIVE_PLUGIN_RPC_BYTES) {
          throw nativePluginError('NATIVE_OUTPUT_LIMIT', 'Native plugin host response is too large')
        }
        if (!settled && child.stdin?.writable) {
          try { child.stdin.write(response + '\n', 'utf8') } catch { /* the run fails closed on its own */ }
        }
      } catch (error) {
        const code = typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code) ? error.code : 'NATIVE_HOST_ERROR'
        const messageText = error instanceof Error ? error.message.slice(0, 300) : 'Native plugin host request failed'
        writeLine({ type: 'host-response', id: rawId, ok: false, code, error: messageText })
      }
    }
    const trackHostRequest = (message) => {
      const task = handleHostRequest(message).finally(() => {
        inFlightRequests.delete(task)
      })
      inFlightRequests.add(task)
    }
    const handleLine = (raw) => {
      if (settled) return
      if (!raw.trim()) return
      if (Buffer.byteLength(raw, 'utf8') > NATIVE_PLUGIN_RPC_BYTES) { fail('NATIVE_PROTOCOL_ERROR', 'Native plugin response line is too large'); return }
      let message
      try { message = JSON.parse(raw) } catch { fail('NATIVE_PROTOCOL_ERROR', 'Native plugin returned invalid JSON'); return }
      if (!plainRecord(message) || typeof message.type !== 'string') {
        fail('NATIVE_PROTOCOL_ERROR', 'Native plugin response does not match protocol 2')
        return
      }
      if (message.type === 'host-request') {
        if (finalResponse) { fail('NATIVE_PROTOCOL_ERROR', 'Native plugin sent a host request after result'); return }
        trackHostRequest(message)
        return
      }
      if (message.type === 'result') {
        if (finalResponse) { fail('NATIVE_PROTOCOL_ERROR', 'Native plugin returned more than one result'); return }
        finalBytes += Buffer.byteLength(raw, 'utf8')
        if (finalBytes > maxOutputBytes) { fail('NATIVE_OUTPUT_LIMIT', 'Native plugin output exceeded the host limit'); return }
        finalResponse = message
        try { child.stdin.end() } catch { /* already closed */ }
        return
      }
      fail('NATIVE_PROTOCOL_ERROR', 'Native plugin response does not match protocol 2')
    }
    child.on('error', () => fail('NATIVE_PLUGIN_FAILED', 'Native plugin could not be started'))
    child.stdout.on('data', chunk => {
      if (settled) return
      totalOutBytes += chunk.length
      if (totalOutBytes > NATIVE_PLUGIN_RPC_TOTAL_BYTES) { fail('NATIVE_OUTPUT_LIMIT', 'Native plugin output exceeded the host limit'); return }
      pendingLine = pendingLine.length ? Buffer.concat([pendingLine, chunk]) : Buffer.from(chunk)
      while (!settled) {
        const index = pendingLine.indexOf(0x0a)
        if (index < 0) break
        if (index > NATIVE_PLUGIN_RPC_BYTES) { fail('NATIVE_PROTOCOL_ERROR', 'Native plugin response line is too large'); return }
        const line = pendingLine.subarray(0, index).toString('utf8')
        pendingLine = pendingLine.subarray(index + 1)
        handleLine(line)
      }
      if (!settled && pendingLine.length > NATIVE_PLUGIN_RPC_BYTES) fail('NATIVE_PROTOCOL_ERROR', 'Native plugin response line is too large')
    })
    child.stderr.on('data', chunk => {
      if (settled) return
      errBytes += chunk.length
      if (errBytes > maxOutputBytes) fail('NATIVE_OUTPUT_LIMIT', 'Native plugin output exceeded the host limit')
    })
    child.on('close', (code) => {
      if (settled) return
      if (pendingLine.length) {
        const tail = pendingLine.toString('utf8')
        pendingLine = Buffer.alloc(0)
        handleLine(tail)
      }
      if (settled) return
      if (code !== 0) { fail('NATIVE_PLUGIN_FAILED', `Native plugin exited with code ${code ?? 'unknown'}`); return }
      if (!finalResponse) { fail('NATIVE_PROTOCOL_ERROR', 'Native plugin exited without a result'); return }
      const complete = () => {
        if (settled) return
        finish(() => resolve({ code, response: finalResponse }))
      }
      if (inFlightRequests.size > 0) {
        void Promise.allSettled([...inFlightRequests]).then(complete)
        return
      }
      complete()
    })
    child.stdin.on('error', () => {})
    try { child.stdin.write(request + '\n', 'utf8') } catch { fail('NATIVE_PLUGIN_FAILED', 'Native plugin input could not be written') }
  })
}

/** Run a host-authorized native plugin executable. Execution policy, digest
 * pinning, optional Ed25519 verification, permissions, timeout and output caps
 * all come only from the host-owned policy file. */
export async function runNativePlugin({
  manifest,
  platformKey = nativePlatformKey(),
  executableBytes,
  executableName,
  policyPath,
  input,
  spawnImpl = spawn,
  env = process.env,
  services = {},
  signal = null,
}) {
  if (signal?.aborted) throw nativePluginError('NATIVE_CANCELLED', 'Native plugin was stopped')
  if (!platformKey) throw nativePluginError('NATIVE_PLATFORM_UNSUPPORTED', 'Native plugins are unsupported on this platform')
  if (!executableBytes || typeof executableBytes.byteLength !== 'number' || executableBytes.byteLength <= 0 ||
      executableBytes.byteLength > NATIVE_PLUGIN_EXECUTABLE_BYTES) {
    throw nativePluginError('NATIVE_EXECUTABLE_DENIED', 'Native plugin executable has an invalid size')
  }
  const bytes = Buffer.from(executableBytes)
  if (typeof executableName !== 'string' || !executableName || executableName === '.' ||
      executableName !== path.basename(executableName) ||
      executableName.includes('..') || /[\\/\u0000-\u001f\u007f]/.test(executableName)) {
    throw nativePluginError('NATIVE_EXECUTABLE_DENIED', 'Native plugin executable name is invalid')
  }
  if (process.platform === 'win32' && path.extname(executableName).toLowerCase() !== '.exe') {
    throw nativePluginError('NATIVE_EXECUTABLE_DENIED', 'Windows native plugins must provide an .exe executable')
  }
  if (!Array.isArray(manifest?.permissions) || manifest.permissions.length > 16 ||
      manifest.permissions.some(permission => !NATIVE_PLUGIN_PERMISSIONS.includes(permission)) ||
      (manifest.networkDomains !== undefined && !validNativeDomains(manifest.networkDomains))) {
    throw nativePluginError('NATIVE_PERMISSION_DENIED', 'Invalid native plugin permissions')
  }
  const policy = readHostPolicy(policyPath)
  const grant = resolvePolicyGrant(policy, manifest, platformKey, bytes)
  const protocol = manifest.protocol === NATIVE_PLUGIN_PROTOCOL_V2 ? NATIVE_PLUGIN_PROTOCOL_V2 : NATIVE_PLUGIN_PROTOCOL
  let request
  try {
    request = JSON.stringify({
      protocol,
      plugin: { id: manifest.id, name: manifest.name, version: manifest.version },
      host: { platform: process.platform, arch: process.arch },
      input: input === undefined ? null : input,
    })
  } catch {
    throw nativePluginError('INVALID_VALUE', 'Native plugin input must be JSON serializable')
  }
  if (Buffer.byteLength(request, 'utf8') > NATIVE_PLUGIN_INPUT_BYTES) {
    throw nativePluginError('NATIVE_INPUT_LIMIT', 'Native plugin input exceeds the host limit')
  }
  let directory
  try {
    directory = mkdtempSync(path.join(tmpdir(), 'futureox-native-plugin-'))
  } catch {
    throw nativePluginError('NATIVE_PLUGIN_FAILED', 'Native plugin staging directory could not be created')
  }
  try {
    const workDir = path.join(directory, 'work')
    const binDir = path.join(directory, 'bin')
    const executable = path.join(binDir, executableName)
    try {
      mkdirSync(workDir, { mode: 0o700 })
      mkdirSync(binDir, { mode: 0o700 })
      writeFileSync(executable, bytes, { mode: 0o700, flag: 'wx' })
      const written = lstatSync(executable)
      if (!written.isFile() || written.isSymbolicLink() || written.size !== bytes.length ||
          (process.platform !== 'win32' && (written.mode & 0o111) === 0)) {
        throw nativePluginError('NATIVE_EXECUTABLE_DENIED', 'Native plugin executable is invalid')
      }
    } catch (error) {
      if (typeof error?.code === 'string' && error.code.startsWith('NATIVE_')) throw error
      throw nativePluginError('NATIVE_EXECUTABLE_DENIED', 'Native plugin executable could not be staged')
    }
    const environment = cleanNativeEnv(manifest, platformKey, env, protocol)
    if (protocol === NATIVE_PLUGIN_PROTOCOL_V2) {
      const result = await runChildV2(executable, workDir, environment, request, grant.timeoutMs, grant.maxOutputBytes, spawnImpl, { manifest, grant, services, sandbox: grant.sandbox, signal })
      if (result.code !== 0) throw nativePluginError('NATIVE_PLUGIN_FAILED', `Native plugin exited with code ${result.code ?? 'unknown'}`)
      services.assertEnabled?.()
      return validateResponse(result.response, protocol, grant)
    }
    const result = await runChild(executable, workDir, environment, request, grant.timeoutMs, grant.maxOutputBytes, spawnImpl, grant.sandbox, signal)
    if (result.code !== 0) throw nativePluginError('NATIVE_PLUGIN_FAILED', `Native plugin exited with code ${result.code ?? 'unknown'}`)
    let response
    try { response = JSON.parse(result.stdout.toString('utf8')) } catch {
      throw nativePluginError('NATIVE_PROTOCOL_ERROR', 'Native plugin returned invalid JSON')
    }
    services.assertEnabled?.()
    return validateResponse(response, protocol, grant)
  } finally {
    if (process.platform === 'win32') {
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } else rmSync(directory, { recursive: true, force: true })
  }
}
