import { constants, closeSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash, createPublicKey, timingSafeEqual, verify } from 'node:crypto'

export const NATIVE_PLUGIN_SCHEMA = 'futureox.native-plugin@1'
export const NATIVE_PLUGIN_PROTOCOL = 1
export const NATIVE_PLUGIN_EXECUTABLE_BYTES = 64 * 1024 * 1024
export const NATIVE_PLUGIN_POLICY_BYTES = 128 * 1024
export const NATIVE_PLUGIN_INPUT_BYTES = 64 * 1024
export const NATIVE_PLUGIN_OUTPUT_BYTES = 1024 * 1024
export const NATIVE_PLUGIN_TIMEOUT_MS = 30_000
export const NATIVE_PLUGIN_PERMISSIONS = Object.freeze(['notify'])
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
  if (!idPattern.test(id) || reservedKeys.has(id) || id.startsWith('futureox.local.folder:')) {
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
  if (!Array.isArray(rawPermissions) || rawPermissions.length > 8) throw new Error('Invalid native plugin permissions')
  const permissions = []
  for (const item of rawPermissions) {
    if (typeof item !== 'string' || !permissionSet.has(item) || permissions.includes(item)) {
      throw new Error('Invalid native plugin permission')
    }
    permissions.push(item)
  }
  return { id, name, version, native: true, executables, permissions, allowedDomains: [] }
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

function readBoundedBytes(filePath, limit, { missingCode = 'NATIVE_EXECUTABLE_MISSING', sizeCode = 'NATIVE_EXECUTABLE_DENIED' } = {}) {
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
  let bytes
  try { bytes = readBoundedBytes(policyPath, NATIVE_PLUGIN_POLICY_BYTES, { missingCode: 'NATIVE_POLICY_DENIED', sizeCode: 'NATIVE_POLICY_DENIED' }) }
  catch { throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin host policy is invalid') }
  let policy
  try { policy = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')) } catch {
    throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin host policy is invalid')
  }
  if (!policy || typeof policy !== 'object' || Array.isArray(policy) || policy.version !== 1 ||
      !policy.plugins || typeof policy.plugins !== 'object' || Array.isArray(policy.plugins)) {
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
  if (!Array.isArray(rawPermissions) || rawPermissions.length > 8) {
    throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin host policy is invalid')
  }
  const permissions = new Set()
  for (const permission of rawPermissions) {
    if (typeof permission !== 'string' || !permissionSet.has(permission)) {
      throw nativePluginError('NATIVE_POLICY_DENIED', 'Native plugin host policy is invalid')
    }
    if (manifest.permissions.includes(permission)) permissions.add(permission)
  }
  return {
    permissions,
    timeoutMs: boundedInteger(entry.timeoutMs, 5000, 100, NATIVE_PLUGIN_TIMEOUT_MS),
    maxOutputBytes: boundedInteger(entry.maxOutputBytes, 65_536, 256, NATIVE_PLUGIN_OUTPUT_BYTES),
  }
}

function cleanNativeEnv(manifest, platformKey, source) {
  const env = {
    FUTUREOX_NATIVE_PROTOCOL: String(NATIVE_PLUGIN_PROTOCOL),
    FUTUREOX_NATIVE_PLUGIN_ID: manifest.id,
    FUTUREOX_NATIVE_PLATFORM: platformKey,
  }
  for (const key of ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE']) {
    if (typeof source?.[key] === 'string') env[key] = source[key]
  }
  return env
}

function runChild(executable, cwd, env, request, timeoutMs, maxOutputBytes, spawnImpl) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawnImpl(executable, [], {
        cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: false,
      })
    } catch {
      reject(nativePluginError('NATIVE_PLUGIN_FAILED', 'Native plugin could not be started'))
      return
    }
    let settled = false
    let outBytes = 0
    let errBytes = 0
    const stdout = []
    const stderr = []
    const finish = (fn) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn()
    }
    const fail = (code, message) => {
      try { child.kill('SIGKILL') } catch { /* already gone */ }
      finish(() => reject(nativePluginError(code, message)))
    }
    const timer = setTimeout(() => fail('NATIVE_TIMEOUT', 'Native plugin timed out'), timeoutMs)
    timer.unref?.()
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
}) {
  if (!platformKey) throw nativePluginError('NATIVE_PLATFORM_UNSUPPORTED', 'Native plugins are unsupported on this platform')
  if (!executableBytes || typeof executableBytes.byteLength !== 'number' || executableBytes.byteLength <= 0 ||
      executableBytes.byteLength > NATIVE_PLUGIN_EXECUTABLE_BYTES) {
    throw nativePluginError('NATIVE_EXECUTABLE_DENIED', 'Native plugin executable has an invalid size')
  }
  const bytes = Buffer.from(executableBytes)
  if (typeof executableName !== 'string' || !executableName || executableName !== path.basename(executableName) ||
      executableName.includes('..') || /[\\/\u0000-\u001f\u007f]/.test(executableName)) {
    throw nativePluginError('NATIVE_EXECUTABLE_DENIED', 'Native plugin executable name is invalid')
  }
  if (process.platform === 'win32' && path.extname(executableName).toLowerCase() !== '.exe') {
    throw nativePluginError('NATIVE_EXECUTABLE_DENIED', 'Windows native plugins must provide an .exe executable')
  }
  const policy = readHostPolicy(policyPath)
  const grant = resolvePolicyGrant(policy, manifest, platformKey, bytes)
  let request
  try {
    request = JSON.stringify({
      protocol: NATIVE_PLUGIN_PROTOCOL,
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
  const directory = mkdtempSync(path.join(tmpdir(), 'futureox-native-plugin-'))
  try {
    const workDir = path.join(directory, 'work')
    mkdirSync(workDir, { mode: 0o700 })
    const executable = path.join(directory, executableName)
    writeFileSync(executable, bytes, { mode: 0o700 })
    const result = await runChild(executable, workDir, cleanNativeEnv(manifest, platformKey, env), request, grant.timeoutMs, grant.maxOutputBytes, spawnImpl)
    if (result.code !== 0) {
      throw nativePluginError('NATIVE_PLUGIN_FAILED', `Native plugin exited with code ${result.code ?? 'unknown'}`)
    }
    let response
    try { response = JSON.parse(result.stdout.toString('utf8')) } catch {
      throw nativePluginError('NATIVE_PROTOCOL_ERROR', 'Native plugin returned invalid JSON')
    }
    if (!response || typeof response !== 'object' || Array.isArray(response) ||
        response.protocol !== NATIVE_PLUGIN_PROTOCOL || typeof response.ok !== 'boolean') {
      throw nativePluginError('NATIVE_PROTOCOL_ERROR', 'Native plugin response does not match protocol 1')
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
          /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(item.text)) {
        throw nativePluginError('NATIVE_PROTOCOL_ERROR', 'Native plugin response has invalid messages')
      }
      messages.push({ type: 'notify', text: item.text })
    }
    if (messages.length && !grant.permissions.has('notify')) {
      throw nativePluginError('NATIVE_PERMISSION_DENIED', 'Native plugin permission "notify" was not granted by host policy')
    }
    return { messages, result: response.result === undefined ? null : response.result }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}
