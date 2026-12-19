import { PluginApiError } from './errors'

export const NATIVE_PLUGIN_SCHEMA = 'futureox.native-plugin@1'
export const NATIVE_PLUGIN_PLATFORMS = ['darwin-arm64', 'darwin-x64', 'win32-x64', 'win32-arm64', 'linux-x64', 'linux-arm64'] as const
export const NATIVE_PLUGIN_PERMISSIONS = ['notify', 'document.read', 'document.write', 'storage', 'network', 'ui'] as const

export type NativePluginManifest = {
  schema: typeof NATIVE_PLUGIN_SCHEMA
  id: string
  name: string
  version: string
  protocol: number
  executables: Record<string, string>
  permissions: string[]
  networkDomains: string[]
}

const platformSet = new Set<string>(NATIVE_PLUGIN_PLATFORMS)
const permissionSet = new Set<string>(NATIVE_PLUGIN_PERMISSIONS)
const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const reservedKeys = new Set(['__proto__', 'constructor', 'prototype'])

function cleanText(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string') throw new PluginApiError('invalid_manifest', `Native plugin ${label} must be a string`)
  const text = value.trim()
  if (!text || text.length > max || /[\u0000-\u001f\u007f]/.test(text)) {
    throw new PluginApiError('invalid_manifest', `Native plugin ${label} is invalid`)
  }
  return text
}

function relativeExecutable(value: unknown): string {
  if (typeof value !== 'string') throw new PluginApiError('invalid_manifest', 'Native plugin executable must be a string')
  const file = value.trim().replaceAll('\\', '/').replace(/^\.\//, '')
  if (!file || file.length > 200 || file.startsWith('/') || file.includes(':') || /[\u0000-\u001f\u007f]/.test(file)) {
    throw new PluginApiError('invalid_manifest', 'Native plugin executable must be a portable relative path')
  }
  const parts = file.split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || part === '__MACOSX' || part.startsWith('._'))) {
    throw new PluginApiError('invalid_manifest', 'Native plugin executable cannot escape the package')
  }
  return parts.join('/')
}

export function isNativePluginManifest(raw: unknown): raw is Record<string, unknown> {
  return !!raw && typeof raw === 'object' && !Array.isArray(raw) &&
    (raw as Record<string, unknown>).schema === NATIVE_PLUGIN_SCHEMA
}

export function parseNativePluginManifest(raw: unknown): NativePluginManifest {
  if (!isNativePluginManifest(raw)) throw new PluginApiError('invalid_manifest', 'Native plugin manifest schema is unsupported')
  const id = cleanText(raw.id, 'id', 128)
  if (!idPattern.test(id) || reservedKeys.has(id) || id.startsWith('futureox.local.folder:')) {
    throw new PluginApiError('invalid_manifest', 'Native plugin id is invalid')
  }
  const name = cleanText(raw.name, 'name', 120)
  const version = raw.version === undefined ? '1.0.0' : cleanText(raw.version, 'version', 40)
  if (!raw.executables || typeof raw.executables !== 'object' || Array.isArray(raw.executables)) {
    throw new PluginApiError('invalid_manifest', 'Native plugin executables must be an object')
  }
  const entries = Object.entries(raw.executables as Record<string, unknown>)
  if (!entries.length || entries.length > 16) throw new PluginApiError('invalid_manifest', 'Native plugin must declare 1–16 executables')
  const executables: Record<string, string> = {}
  for (const [platform, file] of entries) {
    if (!platformSet.has(platform) || reservedKeys.has(platform) || Object.hasOwn(executables, platform)) {
      throw new PluginApiError('invalid_manifest', 'Native plugin platform is invalid')
    }
    executables[platform] = relativeExecutable(file)
  }
  const rawPermissions = raw.permissions === undefined ? [] : raw.permissions
  if (!Array.isArray(rawPermissions) || rawPermissions.length > 16) {
    throw new PluginApiError('invalid_manifest', 'Native plugin permissions are invalid')
  }
  const permissions: string[] = []
  for (const item of rawPermissions) {
    if (typeof item !== 'string' || !permissionSet.has(item) || permissions.includes(item)) {
      throw new PluginApiError('invalid_manifest', 'Native plugin permission is invalid')
    }
    permissions.push(item)
  }
  const protocol = raw.protocol === undefined ? 1 : raw.protocol
  if (protocol !== 1 && protocol !== 2) throw new PluginApiError('invalid_manifest', 'Native plugin protocol is unsupported')
  const rawDomains = raw.networkDomains === undefined ? [] : raw.networkDomains
  if (!Array.isArray(rawDomains) || rawDomains.length > 40 || rawDomains.some(item =>
    typeof item !== 'string' || !item.trim() || item.length > 200 || /[\u0000-\u001f\u007f]/.test(item))) {
    throw new PluginApiError('invalid_manifest', 'Native plugin network domains are invalid')
  }
  const networkDomains = [...new Set(rawDomains.map(item => item.trim()))]
  return { schema: NATIVE_PLUGIN_SCHEMA, id, name, version, protocol, executables, permissions, networkDomains }
}
