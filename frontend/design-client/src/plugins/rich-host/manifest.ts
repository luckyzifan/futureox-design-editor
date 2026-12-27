import { PluginApiError, textReviewUnavailable } from './errors'
import { utf8ByteLength } from '../../shared/encoding'
import { PLUGIN_LIMITS } from './limits'
import { boolean } from './value-guards'
import type { SketchCommandIndex, SketchManifestSubsetInfo } from '../../../../design-desktop/src/sketch-manifest-admission.mjs'

export type PluginCommand = { name: string; command: string; parameters?: PluginParameter[]; parameterOnly?: boolean }
export type PluginRelaunchButton = { command: string; name: string; multipleSelection?: boolean }
/** Figma launch contexts this host can provide. `codegen` renders the code section. */
export type PluginLaunchMode = 'default' | 'inspect' | 'codegen'
export type PluginEditorType = 'figma' | 'figjam' | 'dev' | 'slides' | 'buzz'

const EDITOR_TYPES: readonly PluginEditorType[] = ['figma', 'figjam', 'dev', 'slides', 'buzz']
const CAPABILITIES = new Set(['textreview', 'codegen', 'inspect', 'vscode'])
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const UNSAFE_TEXT_RE = /[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) i += 1
      else return true
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

function hasUnsafeText(value: string): boolean {
  return UNSAFE_TEXT_RE.test(value) || hasLoneSurrogate(value)
}

export function pluginEditorType(mode: PluginLaunchMode): PluginEditorType {
  return mode === 'inspect' || mode === 'codegen' ? 'dev' : 'figma'
}
const LOCAL_FOLDER_ID_PREFIX = 'futureox.local.folder:'
const LOCAL_ARCHIVE_ID_PREFIX = 'local.plugin:'

export type PluginCodegenLanguage = { label: string; value: string }
type PluginCodegenNamedPreference = { propertyName: string; label: string }
export type PluginCodegenUnitPreference = {
  itemType: 'unit'
  scaledUnit: string
  defaultScaleFactor: number
  default?: boolean
}
export type PluginCodegenPreference = (
  | PluginCodegenUnitPreference
  | (PluginCodegenNamedPreference & { itemType: 'action' })
  | (PluginCodegenNamedPreference & {
      itemType: 'select'
      options: { label: string; value: string; isDefault?: boolean }[]
    })
) & { includedLanguages?: string[] }
/** One quick-action parameter declared by the manifest. The host has no prompt; values may come from a launcher. */
export type PluginParameter = {
  name: string; key: string; description?: string; type: 'string' | 'boolean'
  optional?: boolean; allowFreeform?: boolean
}
export type PluginManifest = {
  name: string
  id: string
  api: '1.0.0'
  main: string
  ui: string | null
  uiFiles?: Readonly<Record<string, string>>
  editorType: PluginEditorType[]
  /** Capabilities from the manifest. `codegen` and `inspect` choose the Dev context. */
  capabilities: string[]
  /** Codegen languages from the manifest. The first value is the event language. */
  codegenLanguages: PluginCodegenLanguage[]
  /** Codegen preference entries from the manifest, validated but not edited here. */
  codegenPreferences?: PluginCodegenPreference[]
  /** Quick-action parameters from the manifest, validated but not prompted. */
  parameters: PluginParameter[]
  parameterOnly?: boolean
  relaunchButtons?: PluginRelaunchButton[]
  commands: PluginCommand[]
  /** True when the manifest asked for domains other than none. Fetch is limited to these origins. */
  networkIgnored: boolean
  networkDomains: string[]
  uiNetworkDomains?: string[]
  devNetworkDomains?: string[]
  /** Declared permissions are recorded and not granted. */
  permissionsIgnored: string[]
}

export type PluginBundle = {
  /** Set only by the host Sketch bundle builder. */
  sketchAdapter?: true
  /** One supported, declared local action; never a menu command. */
  sketchSelectionFinished?: readonly string[]
  /** True when a local Sketch package declares only a SelectionChanged.finish action (#5137). */
  sketchSelectionActionOnly?: true
  /** Bytes admitted by the selected Sketch plugin package loader. */
  sketchResources?: ReadonlyMap<string, Uint8Array>
  /** Explicitly confirmed case-only script path repairs applied in memory. */
  sketchScriptCaseRepairs?: readonly { declared: string; resolved: string }[]
  /** Read-only in-memory Contents/Sketch bundle files (manifest + audited scripts/JSON) (#5053). */
  sketchBundleFiles?: ReadonlyMap<string, Uint8Array>
  /** Bounded runnable command index for large Sketch manifests (#5534). */
  sketchCommandIndex?: SketchCommandIndex
  /** Explicit bounded manifest page counters when a Sketch package uses a subset manifest. */
  sketchCommandSubset?: SketchManifestSubsetInfo
  manifest: PluginManifest
  main: string
  ui: string | null
  uiFiles?: Readonly<Record<string, string>>
  /** Host-derived isolated storage namespace. Never raw untrusted manifest.id alone. */
  storageScope?: string
}

function text(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string') throw new PluginApiError('invalid_manifest', `${label} must be a string`)
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > max || hasUnsafeText(trimmed))
    throw new PluginApiError('invalid_manifest', `${label} must be 1–${max} characters without control characters`)
  return trimmed
}

/** Relative file inside the plugin folder. `..`, absolute paths, and empty segments reject. */
function pluginRelativeFile(value: unknown): string {
  const path = text(value, 'path', 180)
  if (path.includes('\\') || path.startsWith('/') || path.includes(':'))
    throw new PluginApiError('invalid_manifest', 'Plugin files must be relative paths inside the plugin folder')
  // Figma manifests normally write `./dist/code.js`; `.` segments are inert and
  // are normalized away instead of rejected.
  const parts = path.split('/').filter(part => part !== '.')
  if (!parts.length || parts.some(part => !part || part === '..'))
    throw new PluginApiError('invalid_manifest', 'Plugin files cannot climb out of the plugin folder')
  return parts.join('/')
}
export function pluginRelativePath(value: unknown, extension: string): string {
  const path = pluginRelativeFile(value)
  if (!path.endsWith(extension))
    throw new PluginApiError('invalid_manifest', `Plugin file must end with ${extension}`)
  return path
}
/**
 * A single Figma UI asset is text passed as __html__. Build tools such as
 * create-figma-plugin emit a .js payload that their controller wraps in HTML.
 * Importing it as text does not execute it or change the panel sandbox.
 */
function defaultUiAssetPath(value: unknown): string {
  const path = pluginRelativeFile(value)
  if (!path.endsWith('.html') && !path.endsWith('.js'))
    throw new PluginApiError('invalid_manifest', 'Plugin UI file must end with .html or .js')
  return path
}

/** A manifest main entry: built JavaScript, or TypeScript the desktop host can strip. */
export function pluginEntryPath(value: unknown): string {
  const path = pluginRelativeFile(value)
  if (!/\.(?:[cm]?js|tsx?)$/.test(path))
    throw new PluginApiError('invalid_manifest', 'Plugin main must end with .js, .mjs, .ts, or .tsx (or .cjs)')
  return path
}

type EntryKind = 'javascript' | 'typescript' | 'tsx'
function entryKind(path: string): EntryKind {
  return path.endsWith('.ts') ? 'typescript' : path.endsWith('.tsx') ? 'tsx' : 'javascript'
}
function stemOf(path: string): string {
  const base = path.slice(path.lastIndexOf('/') + 1)
  return base.replace(/\.(?:[cm]?js|tsx?)$/, '')
}
function dirOf(path: string): string {
  const index = path.lastIndexOf('/')
  return index < 0 ? '' : path.slice(0, index + 1)
}
const SOURCE_DIRS = ['src/', 'plugin-src/', 'source/']
const UI_SOURCE_DIRS = ['src/', 'ui-src/', 'plugin-src/', 'source/', 'ui/', 'src/ui/']
const BUILD_OUTPUT_DIR = /^(?:dist|build|out)\//
const GENERIC_ENTRY_STEMS = new Set(['code', 'main', 'bundle', 'index', 'app', 'plugin'])
const ENTRY_STEM_ALIASES = ['plugin', 'main', 'code', 'index', 'app', 'entry']
function logicalSourceFile(relative: string): string {
  const dir = dirOf(relative), base = relative.slice(relative.lastIndexOf('/') + 1)
  return BUILD_OUTPUT_DIR.test(dir) ? `${dir.replace(BUILD_OUTPUT_DIR, '')}${base}` : base
}
/** Bounded fallback list for an unbuilt sample whose declared main and UI are absent. */
export function pluginEntrySourcePaths(main: string): string[] {
  if (entryKind(main) !== 'javascript') return [main]
  const stem = stemOf(main), dir = dirOf(main)
  const paths = [`${dir}${stem}.ts`, `${dir}${stem}.tsx`]
  if (dir) paths.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.js`)
  const logical = BUILD_OUTPUT_DIR.test(dir) ? `${dir.replace(BUILD_OUTPUT_DIR, '')}${stem}` : stem
  const names = [logical]
  if (GENERIC_ENTRY_STEMS.has(stem.toLowerCase())) {
    const logicalDir = logical.slice(0, logical.lastIndexOf('/') + 1)
    for (const alias of ENTRY_STEM_ALIASES) {
      const name = `${logicalDir}${alias}`
      if (!names.includes(name)) names.push(name)
    }
  }
  if (logical !== stem && !names.includes(stem)) names.push(stem)
  for (const source of SOURCE_DIRS) {
    for (const name of names) {
      paths.push(`${source}${name}.ts`, `${source}${name}.tsx`, `${source}${name}.js`)
      paths.push(`${source}${name}/index.ts`, `${source}${name}/index.tsx`, `${source}${name}/index.js`)
    }
  }
  return [...new Set(paths)]
}
export function pluginUiSourcePaths(ui: string): string[] {
  const base = ui.slice(ui.lastIndexOf('/') + 1)
  const dir = dirOf(ui)
  const paths = [ui]
  if (dir) paths.push(base)
  const logical = logicalSourceFile(ui)
  const names = [logical]
  if (logical !== base) names.push(base)
  for (const source of UI_SOURCE_DIRS) {
    for (const name of names) paths.push(`${source}${name}`)
  }
  return [...new Set(paths)]
}
export function pluginEntryFlavor(path: string): EntryKind {
  return entryKind(path)
}

function domainList(value: unknown, label: string): string[] {
  if (value == null) return []
  if (!Array.isArray(value))
    throw new PluginApiError('invalid_manifest', `${label} must be an array of strings`)
  const domains: string[] = []
  for (const item of value) {
    if (typeof item !== 'string')
      throw new PluginApiError('invalid_manifest', `${label} must be an array of strings`)
    const trimmed = item.trim()
    if (!trimmed || trimmed.length > 200 || hasUnsafeText(trimmed))
      throw new PluginApiError('invalid_manifest', `${label} entries must be 1–200 characters without control characters`)
    if (trimmed.toLowerCase() !== 'none') domains.push(trimmed)
  }
  return domains
}

function menuCommands(value: unknown, into: PluginCommand[], depth: number, seen = new Set<string>()) {
  if (value === undefined) return
  if (!Array.isArray(value) || depth > 3)
    throw new PluginApiError('invalid_manifest', 'menu must be an array')
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new PluginApiError('invalid_manifest', 'menu items must be objects')
    const entry = item as Record<string, unknown>
    if (entry.separator !== undefined) {
      const isSeparator = boolean(entry.separator, 'menu separator')
      if (isSeparator) {
        if (entry.command !== undefined || entry.menu !== undefined)
          throw new PluginApiError('invalid_manifest', 'menu separator cannot declare a command or submenu')
        continue
      }
    }
    if (entry.menu !== undefined) {
      if (entry.command !== undefined)
        throw new PluginApiError('invalid_manifest', 'menu submenu cannot also declare a command')
      text(entry.name, 'menu name', 80)
      menuCommands(entry.menu, into, depth + 1, seen)
      continue
    }
    if (entry.command === undefined)
      throw new PluginApiError('invalid_manifest', 'menu items must declare a command, submenu, or separator')
    const command = text(entry.command, 'command', 80)
    if (FORBIDDEN_KEYS.has(command))
      throw new PluginApiError('invalid_manifest', 'menu command cannot be a reserved property name')
    if (seen.has(command))
      throw new PluginApiError('invalid_manifest', 'menu must not repeat a command')
    seen.add(command)
    into.push({
      name: text(entry.name, 'menu name', 80),
      command,
      ...(entry.parameters === undefined ? {} : { parameters: parameterList(entry.parameters) }),
      ...(entry.parameterOnly === undefined ? {} : { parameterOnly: boolean(entry.parameterOnly, 'menu parameterOnly') }),
    })
    if (into.length > 40) throw new PluginApiError('invalid_manifest', 'menu can list at most 40 commands')
  }
}

function editorTypeList(value: unknown): PluginEditorType[] {
  if (!Array.isArray(value) || value.length === 0 || value.some(item => typeof item !== 'string'))
    throw new PluginApiError('invalid_manifest', 'editorType must be a non-empty array of strings')
  for (const item of value) {
    if (!EDITOR_TYPES.includes(item as PluginEditorType))
      throw new PluginApiError('invalid_manifest', `editorType ${item} is not one of ${EDITOR_TYPES.join(', ')}`)
  }
  if (value.includes('figjam') && value.includes('dev'))
    throw new PluginApiError('invalid_manifest', 'Figma does not support a manifest that lists editorType figjam and dev together')
  return [...new Set(value)] as PluginEditorType[]
}

function capabilityList(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 8 || value.some(item => typeof item !== 'string'))
    throw new PluginApiError('invalid_manifest', 'capabilities must be an array of strings')
  for (const item of value) {
    if (!CAPABILITIES.has(item)) throw new PluginApiError('invalid_manifest', `capability ${item} is not a Figma capability`)
  }
  return [...new Set(value)] as string[]
}

function codegenLanguageList(value: unknown, capabilities: string[]): PluginCodegenLanguage[] {
  if (value === undefined) {
    if (capabilities.includes('codegen'))
      throw new PluginApiError('invalid_manifest', 'A codegen plugin must declare codegenLanguages')
    return []
  }
  if (!Array.isArray(value) || value.length === 0 || value.length > 16)
    throw new PluginApiError('invalid_manifest', `codegenLanguages must list 1–16 languages`)
  const seen = new Set<string>()
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new PluginApiError('invalid_manifest', 'codegenLanguages entries must be objects')
    const entry = item as Record<string, unknown>
    const label = text(entry.label, 'codegen language label', 80)
    const code = text(entry.value, 'codegen language value', 80)
    if (seen.has(code)) throw new PluginApiError('invalid_manifest', 'codegenLanguages must not repeat a value')
    seen.add(code)
    return { label, value: code }
  })
}

function codegenPreferenceList(
  value: unknown,
  codegenLanguages: PluginCodegenLanguage[],
  capabilities: string[],
): PluginCodegenPreference[] | undefined {
  if (value === undefined) return undefined
  if (!capabilities.includes('codegen'))
    throw new PluginApiError('invalid_manifest', 'codegenPreferences requires the codegen capability')
  if (!Array.isArray(value) || value.length === 0 || value.length > 16)
    throw new PluginApiError('invalid_manifest', 'codegenPreferences must list 1–16 entries')
  const languages = new Set(codegenLanguages.map(language => language.value))
  const seen = new Set<string>()
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new PluginApiError('invalid_manifest', 'codegenPreferences entries must be objects')
    const entry = item as Record<string, unknown>
    const itemType = entry.itemType
    if (itemType !== 'unit' && itemType !== 'action' && itemType !== 'select')
      throw new PluginApiError('invalid_manifest', 'codegenPreferences itemType must be unit, action, or select')
    let includedLanguages: string[] | undefined
    if (entry.includedLanguages !== undefined) {
      if (!Array.isArray(entry.includedLanguages) || entry.includedLanguages.some(item => typeof item !== 'string'))
        throw new PluginApiError('invalid_manifest', 'codegenPreferences includedLanguages must be an array of strings')
      includedLanguages = [...entry.includedLanguages].map(language => text(language, 'codegenPreferences includedLanguages', 80))
      if (includedLanguages.some(language => !languages.has(language)))
        throw new PluginApiError('invalid_manifest', 'codegenPreferences includedLanguages must match declared codegenLanguages')
    }
    if (itemType === 'unit') {
      if (seen.has('unit')) throw new PluginApiError('invalid_manifest', 'codegenPreferences may declare only one unit')
      seen.add('unit')
      const factor = entry.defaultScaleFactor
      if (typeof factor !== 'number' || !Number.isFinite(factor) || factor <= 0)
        throw new PluginApiError('invalid_manifest', 'codegenPreferences defaultScaleFactor must be positive and finite')
      const scaledUnit = text(entry.scaledUnit, 'codegenPreferences scaledUnit', 80)
      const scaledByDefault = entry.default
      return { itemType, scaledUnit, defaultScaleFactor: factor,
        ...(includedLanguages ? { includedLanguages } : {}),
        ...(scaledByDefault === undefined ? {} : { default: boolean(scaledByDefault, 'codegenPreferences unit default') }),
      }
    }
    const propertyName = text(entry.propertyName, 'codegenPreferences propertyName', 80)
    if (FORBIDDEN_KEYS.has(propertyName))
      throw new PluginApiError('invalid_manifest', 'codegenPreferences propertyName cannot be a reserved property name')
    const key = itemType + ':' + propertyName
    // A select and the action that operates on it may use the same name.
    if (seen.has(key)) throw new PluginApiError('invalid_manifest', 'codegenPreferences must not repeat a propertyName within an item type')
    seen.add(key)
    const label = text(entry.label, 'codegenPreferences label', 80)
    if (itemType === 'action') return { itemType, propertyName, label, ...(includedLanguages ? { includedLanguages } : {}) }
    const options = entry.options
    if (!Array.isArray(options) || options.length === 0 || options.length > 32)
      throw new PluginApiError('invalid_manifest', 'select codegenPreferences must list 1–32 options')
    const optionValues = new Set<string>()
    let defaultCount = 0
    return {
      itemType, propertyName, label, ...(includedLanguages ? { includedLanguages } : {}),
      options: options.map(option => {
        if (!option || typeof option !== 'object' || Array.isArray(option))
          throw new PluginApiError('invalid_manifest', 'codegenPreferences options must be objects')
        const choice = option as Record<string, unknown>
        const value = text(choice.value, 'codegenPreferences option value', 80)
        if (optionValues.has(value)) throw new PluginApiError('invalid_manifest', 'codegenPreferences options must not repeat a value')
        optionValues.add(value)
        const isDefault = choice.isDefault === undefined ? undefined : boolean(choice.isDefault, 'codegenPreferences option isDefault')
        if (isDefault === true && ++defaultCount > 1)
          throw new PluginApiError('invalid_manifest', 'select codegenPreferences may declare at most one default option')
        return {
          label: text(choice.label, 'codegenPreferences option label', 80), value,
          ...(isDefault === undefined ? {} : { isDefault }),
        }
      }),
    }
  })
}

function parameterList(value: unknown): PluginParameter[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 16)
    throw new PluginApiError('invalid_manifest', 'parameters must be an array of at most 16 entries')
  const seen = new Set<string>()
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new PluginApiError('invalid_manifest', 'parameter entries must be objects')
    const entry = item as Record<string, unknown>
    const name = text(entry.name, 'parameter name', 80)
    const key = text(entry.key, 'parameter key', 80)
    if (FORBIDDEN_KEYS.has(key)) throw new PluginApiError('invalid_manifest', 'parameter key cannot be a reserved property name')
    if (seen.has(key)) throw new PluginApiError('invalid_manifest', 'parameters must not repeat a key')
    seen.add(key)
    const description = entry.description === undefined ? undefined : text(entry.description, 'parameter description', 500)
    const type = entry.type === undefined ? 'string' : entry.type
    if (type !== 'string' && type !== 'boolean')
      throw new PluginApiError('invalid_manifest', 'parameter type must be string or boolean')
    const optional = entry.optional === undefined ? undefined : boolean(entry.optional, 'parameter optional')
    const allowFreeform = entry.allowFreeform === undefined ? undefined : boolean(entry.allowFreeform, 'parameter allowFreeform')
    return {
      name, key,
      ...(description === undefined ? {} : { description }),
      type,
      ...(optional === undefined ? {} : { optional }),
      ...(allowFreeform === undefined ? {} : { allowFreeform }),
    }
  })
}

function relaunchButtonList(value: unknown): PluginRelaunchButton[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > 64)
    throw new PluginApiError('invalid_manifest', 'relaunchButtons must be an array of at most 64 entries')
  const seen = new Set<string>()
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new PluginApiError('invalid_manifest', 'relaunchButtons entries must be objects')
    const entry = item as Record<string, unknown>
    const command = text(entry.command, 'relaunchButtons command', 80)
    if (FORBIDDEN_KEYS.has(command))
      throw new PluginApiError('invalid_manifest', 'relaunchButtons command cannot be a reserved property name')
    if (seen.has(command))
      throw new PluginApiError('invalid_manifest', 'relaunchButtons must not repeat a command')
    seen.add(command)
    const name = text(entry.name, 'relaunchButtons name', 80)
    const multipleSelection = entry.multipleSelection === undefined
      ? undefined
      : boolean(entry.multipleSelection, 'relaunchButtons multipleSelection')
    return { command, name, ...(multipleSelection === undefined ? {} : { multipleSelection }) }
  })
}

function localArchiveManifestId(record: Record<string, unknown>): string {
  const source = JSON.stringify(record)
  const hashes: string[] = []
  for (const seed of [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35]) {
    let hash = seed >>> 0
    for (let index = 0; index < source.length; index++) {
      hash ^= source.charCodeAt(index)
      hash = Math.imul(hash, 0x01000193) >>> 0
    }
    hashes.push(hash.toString(16).padStart(8, '0'))
  }
  return `local.plugin:${hashes.join('')}`
}

function namedUiFiles(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const entries = Object.entries(value)
  if (entries.length === 0 || entries.length > PLUGIN_LIMITS.uiFiles)
    throw new PluginApiError('invalid_manifest', `ui must declare 1–${PLUGIN_LIMITS.uiFiles} files`)
  return Object.fromEntries(entries.map(([name, file]) => {
    if (FORBIDDEN_KEYS.has(name))
      throw new PluginApiError('invalid_manifest', 'UI name cannot be a reserved property name')
    if (text(name, 'UI name', 80) !== name) throw new PluginApiError('invalid_manifest', 'UI names must not have surrounding whitespace')
    return [name, defaultUiAssetPath(file)]
  }))
}

/** Parse a Figma-style manifest. Network and permissions are not granted; the plugin can still load. */
export function parsePluginManifest(value: unknown, { desktopFolder = false, allowDevDomains = false } = {}): PluginManifest {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new PluginApiError('invalid_manifest', 'manifest.json must be an object')
  const record = value as Record<string, unknown>
  const name = text(record.name, 'name', 80)
  const explicitId = !(record.id === undefined || record.id === null || record.id === '')
  const id = !explicitId
    ? localArchiveManifestId(record)
    : typeof record.id === 'number' && Number.isSafeInteger(record.id) && record.id > 0
      ? String(record.id) : text(record.id, 'id', 128)
  if (FORBIDDEN_KEYS.has(id))
    throw new PluginApiError('invalid_manifest', 'id cannot be a reserved property name')
  const lowerId = id.toLowerCase()
  if (lowerId.startsWith(LOCAL_FOLDER_ID_PREFIX) && (!desktopFolder || !id.startsWith(LOCAL_FOLDER_ID_PREFIX) || !/^[0-9a-f]{64}$/.test(id.slice(LOCAL_FOLDER_ID_PREFIX.length))))
    throw new PluginApiError('invalid_manifest', 'This plugin id is reserved for an installed local folder')
  if (explicitId && lowerId.startsWith(LOCAL_ARCHIVE_ID_PREFIX))
    throw new PluginApiError('invalid_manifest', 'This plugin id is reserved for host-generated local plugins')
  if (record.api !== '1.0.0') throw new PluginApiError('invalid_manifest', 'api must be "1.0.0"')
  const main = pluginEntryPath(record.main)
  const uiFiles = namedUiFiles(record.ui)
  const ui = uiFiles ? uiFiles.main ?? null : record.ui === undefined ? null : defaultUiAssetPath(record.ui)
  const editorType = record.editorType === undefined ? ['figma'] as PluginEditorType[] : editorTypeList(record.editorType)
  const capabilities = capabilityList(record.capabilities)
  const codegenLanguages = codegenLanguageList(record.codegenLanguages, capabilities)
  const codegenPreferences = codegenPreferenceList(record.codegenPreferences, codegenLanguages, capabilities)
  const parameters = parameterList(record.parameters)
  const parameterOnly = record.parameterOnly === undefined ? undefined : boolean(record.parameterOnly, 'parameterOnly')
  const relaunchButtons = relaunchButtonList(record.relaunchButtons)
  if (record.documentAccess !== undefined && typeof record.documentAccess !== 'string')
    throw new PluginApiError('invalid_manifest', 'documentAccess must be a string. The open document is already local.')
  let networkDomains: string[] = []
  let uiNetworkDomains: string[] = []
  let devNetworkDomains: string[] = []
  const network = record.networkAccess
  if (network != null) {
    if (typeof network !== 'object' || Array.isArray(network))
      throw new PluginApiError('invalid_manifest', 'networkAccess must be an object')
    const access = network as Record<string, unknown>
    uiNetworkDomains = domainList(access.allowedDomains, 'allowedDomains')
    devNetworkDomains = domainList(access.devAllowedDomains, 'devAllowedDomains')
    if (uiNetworkDomains.length + devNetworkDomains.length > 40) throw new PluginApiError('invalid_manifest', 'networkAccess lists too many domains')
    // Production mode never merges devAllowedDomains into networkDomains.
    networkDomains = allowDevDomains ? [...uiNetworkDomains, ...devNetworkDomains] : [...uiNetworkDomains]
    if (access.reasoning !== undefined && typeof access.reasoning !== 'string')
      throw new PluginApiError('invalid_manifest', 'networkAccess.reasoning must be a string')
  }
  const networkIgnored = uiNetworkDomains.length > 0 || devNetworkDomains.length > 0
  let permissionsIgnored: string[] = []
  if (record.permissions !== undefined) {
    if (!Array.isArray(record.permissions) || record.permissions.length > 32 || record.permissions.some(item => typeof item !== 'string'))
      throw new PluginApiError('invalid_manifest', 'permissions must be an array of at most 32 strings')
    permissionsIgnored = [...new Set(record.permissions.map(item => {
      const permission = text(item, 'permissions', 80)
      if (FORBIDDEN_KEYS.has(permission))
        throw new PluginApiError('invalid_manifest', 'permissions cannot include a reserved property name')
      return permission
    }))]
  }
  const commands: PluginCommand[] = []
  menuCommands(record.menu, commands, 0)
  return {
    name, id, api: '1.0.0', main, ui, ...(uiFiles ? { uiFiles } : {}), editorType, capabilities, codegenLanguages, parameters, commands,
    ...(parameterOnly === undefined ? {} : { parameterOnly }),
    ...(relaunchButtons ? { relaunchButtons } : {}),
    ...(codegenPreferences ? { codegenPreferences } : {}),
    networkIgnored, networkDomains, permissionsIgnored,
    ...(uiNetworkDomains.length ? { uiNetworkDomains } : {}),
    ...(devNetworkDomains.length ? { devNetworkDomains } : {}),
  }
}

/** The chosen command's schema overrides the manifest defaults, even if empty. */
export function pluginParametersForCommand(manifest: PluginManifest, command?: string) {
  return manifest.commands.find(item => item.command === command)?.parameters ?? manifest.parameters
}

export type PluginLaunchContext = { editorType: PluginEditorType; mode: PluginLaunchMode }

/**
 * Pick the Figma context for a launch. The editor's current context wins when the
 * manifest declares it; a design launch falls back to a Dev-only plugin's
 * inspection or codegen context. FigJam, Slides, and Buzz have no editor here;
 * Text Review has no local mode, so those manifests load but report a
 * documented launch error.
 */
export function pluginLaunchContext(manifest: PluginManifest, preferred: PluginLaunchMode, command?: string): PluginLaunchContext {
  const hasOtherCapability = manifest.capabilities.some(cap => cap !== 'textreview')
  const hasNonTextReviewCommand = manifest.commands.some(item => item.command !== 'textreview')
  const explicitNormalCommand = typeof command === 'string' && command.length > 0 && command !== 'textreview'
  const textReviewOnly = manifest.capabilities.includes('textreview') &&
    !hasOtherCapability && !hasNonTextReviewCommand && !explicitNormalCommand
  if (command === 'textreview' || (preferred as string) === 'textreview' || textReviewOnly)
    throw textReviewUnavailable()
  if (preferred === 'codegen' && !manifest.capabilities.includes('codegen'))
    throw new PluginApiError('unsupported_codegen', 'This plugin does not declare the codegen capability')
  const wanted = pluginEditorType(preferred)
  if (manifest.editorType.includes(wanted)) {
    if (wanted === 'dev' && preferred === 'inspect') {
      if (manifest.capabilities.includes('inspect')) return { editorType: 'dev', mode: 'inspect' }
      if (manifest.capabilities.includes('codegen')) return { editorType: 'dev', mode: 'codegen' }
      throw new PluginApiError('editor_type_unavailable', 'This Dev plugin does not declare the inspect or codegen capability')
    }
    return { editorType: wanted, mode: preferred }
  }
  if (wanted === 'dev')
    throw new PluginApiError('editor_type_unavailable', 'This plugin does not declare the Dev editor type')
  if (manifest.editorType.includes('figma')) return { editorType: 'figma', mode: 'default' }
  if (manifest.editorType.includes('dev')) {
    if (manifest.capabilities.includes('inspect')) return { editorType: 'dev', mode: 'inspect' }
    if (manifest.capabilities.includes('codegen')) return { editorType: 'dev', mode: 'codegen' }
    throw new PluginApiError('editor_type_unavailable', 'This Dev plugin does not declare the inspect or codegen capability')
  }
  const missing = manifest.editorType.filter(type => type !== 'figma' && type !== 'dev')
  throw new PluginApiError(
    'editor_type_unavailable',
    `This plugin declares editorType ${JSON.stringify(manifest.editorType)}. Futureox Design does not provide a ${missing.join(' or ')} editor.`,
  )
}

/**
 * Host-owned policy: only offline-only Dev codegen plugins (`editorType: ['dev']`,
 * `capabilities: ['codegen']`, zero remote `networkAccess` domains including
 * `devAllowedDomains`) qualify for `PLUGIN_LIMITS.codegenUiBytes` (#5136).
 * Standard plugins and networked codegen plugins stay capped at `PLUGIN_LIMITS.uiBytes`.
 */
export function isOfflineCodegenPluginManifest(
  manifest: Pick<PluginManifest, 'editorType' | 'capabilities' | 'networkIgnored' | 'networkDomains' | 'uiNetworkDomains' | 'devNetworkDomains'>,
): boolean {
  const editors = [...new Set(manifest.editorType)]
  const capabilities = [...new Set(manifest.capabilities)]
  if (editors.length !== 1 || editors[0] !== 'dev') return false
  if (capabilities.length !== 1 || capabilities[0] !== 'codegen') return false
  if (manifest.networkIgnored) return false
  if (manifest.networkDomains.length > 0) return false
  if ((manifest.uiNetworkDomains?.length ?? 0) > 0) return false
  if ((manifest.devNetworkDomains?.length ?? 0) > 0) return false
  return true
}

export function pluginUiLimitBytes(
  manifest: Pick<PluginManifest, 'editorType' | 'capabilities' | 'networkIgnored' | 'networkDomains' | 'uiNetworkDomains' | 'devNetworkDomains'>,
): number {
  return isOfflineCodegenPluginManifest(manifest) ? PLUGIN_LIMITS.codegenUiBytes : PLUGIN_LIMITS.uiBytes
}

export function assertPluginSource(source: string, label: string, maxBytes: number) {
  if (typeof source !== 'string') throw new PluginApiError('invalid_plugin', `${label} must be text`)
  const bytes = utf8ByteLength(source)
  if (bytes > maxBytes) throw new PluginApiError('plugin_too_large', `${label} is ${bytes} bytes; the limit is ${maxBytes}`)
  return bytes
}

export function assertPluginBundle(bundle: PluginBundle) {
  assertPluginSource(bundle.main, bundle.manifest.main, PLUGIN_LIMITS.mainBytes)
  const uiLimit = pluginUiLimitBytes(bundle.manifest)
  const entries = Object.entries(bundle.manifest.uiFiles ?? {})
  const files = bundle.uiFiles ?? {}
  if (entries.length !== Object.keys(files).length || entries.some(([name]) => !Object.hasOwn(files, name)))
    throw new PluginApiError('invalid_plugin', 'Plugin UI files must match the manifest')
  if (entries.length === 0) {
    if (bundle.manifest.ui !== null) {
      if (bundle.ui == null)
        throw new PluginApiError('invalid_plugin', `Missing plugin UI file ${bundle.manifest.ui}`)
      assertPluginSource(bundle.ui, bundle.manifest.ui, uiLimit)
    } else if (bundle.ui != null) {
      throw new PluginApiError('invalid_plugin', 'Plugin UI source must not be provided when manifest omits ui')
    }
    return
  }
  if (bundle.ui !== (Object.hasOwn(files, 'main') ? files.main : null))
    throw new PluginApiError('invalid_plugin', 'Default plugin UI must match the manifest')
  let remaining = uiLimit
  const seenPaths = new Map<string, string>()
  for (const [name, path] of entries) {
    const seen = seenPaths.get(path)
    if (seen !== undefined) {
      if (files[name] !== seen)
        throw new PluginApiError('invalid_plugin', 'Plugin UI files sharing a path must match')
      continue
    }
    remaining -= assertPluginSource(files[name], path, remaining)
    seenPaths.set(path, files[name])
  }
}

export function pluginUiPaths(manifest: PluginManifest) {
  if (manifest.uiFiles) return [...new Set(Object.values(manifest.uiFiles))]
  return manifest.ui ? [manifest.ui] : []
}

export function missingPluginSource(manifest: PluginManifest, path: string) {
  return new PluginApiError('invalid_plugin', path === manifest.main
    ? `Missing built plugin entry ${path}. Build the plugin to generate the JavaScript named by main.`
    : `Missing plugin UI file ${path}`)
}

/** A source entry exists, but this runtime has no type stripper (or the entry uses JSX). */
export function pluginSourceUnsupported(path: string, reason: 'compiler' | 'tsx') {
  return new PluginApiError('invalid_plugin', reason === 'tsx'
    ? `${path} contains TSX/JSX or another form the bounded type stripper cannot load. Build the plugin to generate the JavaScript named by main.`
    : `${path} is an uncompiled TypeScript entry. Open the plugin folder in the desktop app, which type-strips it inside QuickJS limits, or build the JavaScript named by main.`)
}

export function pluginBundleFromSources(manifest: PluginManifest, files: ReadonlyMap<string, string>): PluginBundle {
  const source = (path: string) => {
    const content = files.get(path)
    if (content === undefined) throw missingPluginSource(manifest, path)
    return content
  }
  const uiFiles = manifest.uiFiles && Object.fromEntries(Object.entries(manifest.uiFiles).map(([name, path]) => [name, source(path)]))
  const bundle = {
    manifest,
    main: source(manifest.main),
    ui: manifest.ui ? source(manifest.ui) : null,
    ...(uiFiles ? { uiFiles } : {}),
  }
  assertPluginBundle(bundle)
  return bundle
}
