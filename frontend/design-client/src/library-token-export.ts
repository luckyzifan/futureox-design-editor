import { validColor } from './color'
import {
  collectionInheritanceChain,
  listEffectiveVariablesForCollection,
  variableValue as resolveVariableValue,
  type DesignSystem,
  type VariableCollection,
} from './design-system'
import type { InterfaceLocale } from './interface-preference'
import { validMeshGradient } from './mesh-gradient'
import { TEXT_LIST_NUMBER_STYLES, validListAffix, validListBullet, validListStart } from './list-options'
import {
  TEXT_CASES,
  blendModes,
  defaultTextStyle,
  validColorControls,
  validListStartOffset,
  validZoomBlur,
  type DesignDocument,
  type Stroke,
} from './model'
import { shaderError, type ShaderDefinition } from './shader-model'
import { isPrototypeEasing, parseBezierEasing } from './prototype'
import { readDtcgTokenMetadata } from './variable-tokens'
import { utf8ByteLength } from './shared/encoding'
import { validSharedCorners } from './sketch-shared-corners'
import { readSharedStyleFade, validSketchFade } from './sketch-shared-fade'
import { sourceFace } from './sketch-shared-style'
import { validStroke } from './stroke-profile'
import { validVariableCode, validVariableDescription } from './variable-editing'

export const LIBRARY_TOKEN_FORMAT = 'forma-library-tokens'
export const LIBRARY_TOKEN_SCHEMA_VERSION = 1
export const LIBRARY_TOKEN_EXTENSION = 'com.futureox.libraryTokens'
export const MAX_LIBRARY_TOKEN_MODES = 512
export const MAX_LIBRARY_TOKEN_VARIABLES = 4096
export const MAX_LIBRARY_TOKEN_STYLES = 4096
export const MAX_LIBRARY_TOKEN_BYTES = 16 * 1024 * 1024

export type LibraryTokenExportFile = { fileName: string; json: string }

export type LibraryTokenExportErrorCode =
  | 'collection-missing'
  | 'collection-invalid'
  | 'mode-name-invalid'
  | 'library-missing'
  | 'library-invalid'
  | 'library-version-invalid'
  | 'library-ambiguous'
  | 'style-owner-invalid'
  | 'variable-limit'
  | 'variable-name-invalid'
  | 'token-path-conflict'
  | 'variable-value-invalid'
  | 'variable-mode-missing'
  | 'variable-alias-missing'
  | 'variable-alias-invalid'
  | 'variable-alias-kind-mismatch'
  | 'mode-limit'
  | 'style-limit'
  | 'style-invalid'
  | 'style-name-invalid'
  | 'style-collision'
  | 'style-value-invalid'
  | 'style-binding-invalid'
  | 'output-too-large'

type LocalizedText = { 'zh-CN': string; en: string }

const errorText: Record<LibraryTokenExportErrorCode, LocalizedText> = {
  'collection-missing': { 'zh-CN': '变量集合不存在', en: 'The variable collection could not be found.' },
  'collection-invalid': { 'zh-CN': '变量集合数据无效', en: 'The variable collection data is invalid.' },
  'mode-name-invalid': { 'zh-CN': '变量模式名称不能写入令牌文件', en: 'A variable mode name cannot be written to the token file.' },
  'library-missing': { 'zh-CN': '组件库不存在或未安装', en: 'The library could not be found or is not installed.' },
  'library-invalid': { 'zh-CN': '组件库记录无效', en: 'The library record is invalid.' },
  'library-version-invalid': { 'zh-CN': '组件库版本或摘要无效', en: 'The library version or digest could not be resolved.' },
  'library-ambiguous': { 'zh-CN': '无法确定所选集合所属的组件库版本', en: 'The library version for the selected collection is ambiguous.' },
  'style-owner-invalid': { 'zh-CN': '共享样式归属信息无效', en: 'The shared style ownership metadata is invalid.' },
  'variable-limit': { 'zh-CN': '导出的变量数量超出上限', en: 'The collection has too many variables to export.' },
  'variable-name-invalid': { 'zh-CN': '变量名称不能作为令牌路径', en: 'A variable name cannot be represented as a token path.' },
  'token-path-conflict': { 'zh-CN': '令牌路径与分组冲突或重复', en: 'A token path conflicts with a group or another token.' },
  'variable-value-invalid': { 'zh-CN': '变量值无效或不支持', en: 'A variable value is invalid or unsupported.' },
  'variable-mode-missing': { 'zh-CN': '变量缺少模式值', en: 'A variable is missing a value for a collection mode.' },
  'variable-alias-missing': { 'zh-CN': '变量别名目标不存在', en: 'A variable alias target does not exist.' },
  'variable-alias-invalid': { 'zh-CN': '变量别名不能写入令牌文件', en: 'A variable alias cannot be written to the token file.' },
  'variable-alias-kind-mismatch': { 'zh-CN': '变量别名类型不匹配', en: 'A variable alias points to a different variable kind.' },
  'mode-limit': { 'zh-CN': '导出的模式数量超出上限', en: 'The collection has too many modes to export.' },
  'style-limit': { 'zh-CN': '导出的共享样式数量超出上限', en: 'The collection has too many shared styles to export.' },
  'style-invalid': { 'zh-CN': '共享样式数据无效', en: 'A shared style is invalid.' },
  'style-name-invalid': { 'zh-CN': '样式名称不能作为令牌路径', en: 'A style name cannot be represented as a token path.' },
  'style-collision': { 'zh-CN': '共享样式令牌路径冲突', en: 'Two shared styles resolve to the same token path.' },
  'style-value-invalid': { 'zh-CN': '共享样式包含不支持或无效的值', en: 'A shared style contains an invalid or unsupported value.' },
  'style-binding-invalid': { 'zh-CN': '共享样式变量绑定无效', en: 'A shared style variable binding is invalid.' },
  'output-too-large': { 'zh-CN': '令牌文件超出大小上限', en: 'The token file exceeds the size limit.' },
}

const localeIndex: Record<InterfaceLocale, 'zh-CN' | 'en'> = { 'zh-CN': 'zh-CN', en: 'en' }

export class LibraryTokenExportError extends Error {
  readonly code: LibraryTokenExportErrorCode

  constructor(code: LibraryTokenExportErrorCode, detail?: string) {
    const base = errorText[code]['zh-CN']
    super(detail ? `${base}：${detail}` : base)
    this.name = 'LibraryTokenExportError'
    this.code = code
  }
}

export function libraryTokenExportErrorMessage(error: unknown, locale: InterfaceLocale): string {
  if (error instanceof LibraryTokenExportError) {
    return errorText[error.code][localeIndex[locale] ?? 'zh-CN']
  }
  return error instanceof Error ? error.message : String(error)
}

function fail(code: LibraryTokenExportErrorCode, detail?: string): never {
  throw new LibraryTokenExportError(code, detail)
}

const unsafeKeys = new Set(['__proto__', 'constructor', 'prototype'])
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const colorInterpolationModes = new Set(['rgb', 'oklab', 'oklch'])
const spreadMethods = new Set(['pad', 'repeat', 'reflect'])
const paintKinds = new Set(['solid', 'linear', 'radial', 'image', 'angular', 'diamond', 'mesh', 'pattern', 'shader'])
const paintFits = new Set(['cover', 'contain', 'stretch'])
const strokeAligns = new Set(['inside', 'center', 'outside'])
const strokeSides = new Set(['top', 'right', 'bottom', 'left'])
const strokeCaps = new Set(['butt', 'round', 'square'])
const strokeJoins = new Set(['miter', 'round', 'bevel'])
const strokeMarkers = new Set(['none', 'arrow', 'triangle', 'reversed-triangle', 'circle', 'open-circle', 'diamond', 'square', 'open-square', 'bar'])
const blendModeSet = new Set<string>(blendModes)
const effectKinds = new Set([
  'shadow', 'inner-shadow', 'blur', 'background-blur', 'glass', 'noise', 'texture',
  'color-controls', 'gaussian-blur', 'motion-blur', 'zoom-blur', 'shader',
])
const gridAxes = new Set(['column', 'row', 'uniform'])
const gridAlignments = new Set(['start', 'end', 'center', 'stretch'])
const textAligns = new Set(['start', 'center', 'end', 'justify'])
const textDirections = new Set(['auto', 'ltr', 'rtl'])
const textVerticalAligns = new Set(['top', 'center', 'bottom'])
const lineBoxBaselines = new Set(['', 'nearest-point', 'sketch-font-leading', 'sketch-fixed-advance', 'figma-pixel-leading', 'figma-font-metrics'])
const wrapStyles = new Set(['auto', 'balance', 'pretty'])
const truncations = new Set(['none', 'ending'])
const writingModes = new Set(['horizontal', 'vertical'])
const leadingTrims = new Set(['standard', 'cap-height'])
const textLists = new Set(['bullet', 'ordered', 'checklist'])
const noiseKinds = new Set(['figma', 'gabor', 'perlin'])
const glassMaterials = new Set(['clear', 'tinted', 'custom'])

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

const stableCompare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const rounded = (value: number) => {
  const next = Math.round(value * 1e6) / 1e6
  return next === 0 ? 0 : next
}

function checkKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>, code: LibraryTokenExportErrorCode, label: string) {
  for (const key of Object.keys(record)) {
    if (record[key] === undefined) continue
    if (!allowed.has(key)) fail(code, `${label}.${key}`)
  }
}

function finite(value: unknown, code: LibraryTokenExportErrorCode, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(code, label)
  return value === 0 ? 0 : value
}

function requiredString(value: unknown, code: LibraryTokenExportErrorCode, label: string): string {
  if (typeof value !== 'string') fail(code, label)
  return value
}

function optionalBoolean(value: unknown, code: LibraryTokenExportErrorCode, label: string): boolean {
  if (typeof value !== 'boolean') fail(code, label)
  return value
}

function dimension(value: number, unit: 'px' = 'px') {
  return { value, unit }
}

function tokenParts(name: string, code: LibraryTokenExportErrorCode): string[] {
  if (typeof name !== 'string' || !name || utf8ByteLength(name) > 512 || /[\u0000-\u001f\u007f]/.test(name))
    fail(code, 'name')
  const parts = name.split('/')
  if (!parts.length) fail(code, 'name')
  for (const part of parts) {
    if (!part || part.startsWith('$') || part.includes('.') || part.includes('{') || part.includes('}') || unsafeKeys.has(part))
      fail(code, name)
  }
  return parts
}

function dottedPath(name: string, code: LibraryTokenExportErrorCode): string {
  return tokenParts(name, code).join('.')
}

function insertToken(root: Record<string, unknown>, parts: string[], token: Record<string, unknown>, code: LibraryTokenExportErrorCode) {
  let cursor = root
  for (let index = 0; index < parts.length - 1; index++) {
    const key = parts[index]
    const existing = Object.hasOwn(cursor, key) ? cursor[key] : undefined
    if (existing === undefined) {
      const child: Record<string, unknown> = Object.create(null)
      Object.defineProperty(cursor, key, { value: child, enumerable: true, writable: true, configurable: true })
      cursor = child
      continue
    }
    if (!isRecord(existing) || Object.hasOwn(existing, '$value') || Object.hasOwn(existing, '$type')) fail(code, parts.join('/'))
    cursor = existing
  }
  const leaf = parts[parts.length - 1]
  if (Object.hasOwn(cursor, leaf)) fail(code, parts.join('/'))
  Object.defineProperty(cursor, leaf, { value: token, enumerable: true, writable: true, configurable: true })
}

type EncodedColor = { colorSpace: string; components: [number, number, number]; alpha: number }

function encodeColor(value: unknown, managed: boolean, code: LibraryTokenExportErrorCode, label: string): EncodedColor {
  if (typeof value !== 'string') fail(code, label)
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value)
  if (hex) {
    const digits = hex[1]
    if (digits.length === 3 || digits.length === 4) {
      const expand = (index: number) => rounded(parseInt(digits[index] + digits[index], 16) / 255)
      return {
        colorSpace: 'srgb',
        components: [expand(0), expand(1), expand(2)],
        alpha: digits.length === 4 ? expand(3) : 1,
      }
    }
    const channel = (offset: number) => rounded(parseInt(digits.slice(offset, offset + 2), 16) / 255)
    return {
      colorSpace: 'srgb',
      components: [channel(0), channel(2), channel(4)],
      alpha: digits.length === 8 ? channel(6) : 1,
    }
  }
  if (!validColor(value, managed)) fail(code, label)
  const parts = value.slice(6, -1).replaceAll('/', ' / ').trim().split(/\s+/)
  const alpha = parts.length === 6 ? rounded(Number(parts[5])) : 1
  return {
    colorSpace: parts[0],
    components: [rounded(Number(parts[1])), rounded(Number(parts[2])), rounded(Number(parts[3]))],
    alpha,
  }
}

function validateModeName(mode: unknown): string {
  if (typeof mode !== 'string' || !mode || utf8ByteLength(mode) > 512 || unsafeKeys.has(mode) ||
      mode.startsWith('$') || /[./{}]/.test(mode) || /[\u0000-\u001f\u007f]/.test(mode))
    fail('mode-name-invalid')
  return mode
}

type LibraryIdentity = { id: string; name: string; version: number; digest: string }
type DocumentIdentity = { id: string; name: string; schemaVersion: number }

type ResolvedTarget = {
  source: 'library' | 'document'
  library: LibraryIdentity | null
  document: DocumentIdentity | null
  collection: VariableCollection
  collectionId: string
  chain: string[]
  libraryIds: string[]
}

function resolveLibraryIdentity(libraryId: string, record: unknown): LibraryIdentity {
  if (!isRecord(record)) fail('library-invalid')
  const name = record.name
  if (typeof name !== 'string' || !name.trim() || utf8ByteLength(name) > 512 || /[\u0000-\u001f\u007f]/.test(name))
    fail('library-invalid')
  const version = record.version
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) fail('library-version-invalid')
  const digest = record.digest
  if (typeof digest !== 'string' || !digest || digest.length > 256 || /[\u0000-\u001f\u007f]/.test(digest))
    fail('library-version-invalid')
  return { id: libraryId, name, version, digest }
}

function resolveTarget(doc: DesignDocument, collectionId: string): ResolvedTarget {
  const system = doc.designSystem
  if (!system || typeof collectionId !== 'string' || !collectionId || !isRecord(system.collections) ||
      !Object.hasOwn(system.collections, collectionId))
    fail('collection-missing')
  const collection = system.collections[collectionId]
  if (!isRecord(collection)) fail('collection-invalid')
  const name = collection.name
  if (typeof name !== 'string' || !name.trim() || utf8ByteLength(name) > 512 || /[\u0000-\u001f\u007f]/.test(name))
    fail('collection-invalid')
  const modes = collection.modes
  if (!Array.isArray(modes) || !modes.length) fail('collection-invalid')
  if (modes.length > MAX_LIBRARY_TOKEN_MODES) fail('mode-limit')
  const seenModes = new Set<string>()
  for (const mode of modes) {
    const valid = validateModeName(mode)
    if (seenModes.has(valid)) fail('collection-invalid', 'duplicate mode')
    seenModes.add(valid)
  }
  if (typeof collection.defaultMode !== 'string' || !seenModes.has(collection.defaultMode)) fail('collection-invalid', 'defaultMode')
  if (collection.hiddenFromPublishing !== undefined && typeof collection.hiddenFromPublishing !== 'boolean')
    fail('collection-invalid', 'hiddenFromPublishing')
  if (collection.extendsCollectionId !== undefined &&
      (typeof collection.extendsCollectionId !== 'string' || !collection.extendsCollectionId))
    fail('collection-invalid', 'extendsCollectionId')
  let chain: string[]
  try {
    chain = collectionInheritanceChain(system, collectionId)
  } catch {
    fail('collection-invalid', 'inheritance')
  }
  const libraries = system.libraries
  if (libraries !== undefined && !isRecord(libraries)) fail('library-invalid')
  const libraryKeys = Object.keys(libraries ?? {})
  for (const key of libraryKeys) {
    if (!key || /[\u0000-\u001f\u007f]/.test(key)) fail('library-invalid')
  }
  const libraryIds = libraryKeys.sort((a, b) => b.length - a.length || stableCompare(a, b))
  const matches = libraryIds.filter(libraryId => collectionId.startsWith(`${libraryId}/`))
  if (matches.length > 1) fail('library-ambiguous')
  if (matches.length === 1) {
    const libraryId = matches[0]
    return {
      source: 'library',
      library: resolveLibraryIdentity(libraryId, libraries?.[libraryId]),
      document: null,
      collection: collection as VariableCollection,
      collectionId,
      chain,
      libraryIds,
    }
  }
  const slash = collectionId.indexOf('/')
  if (slash > 0 && uuidPattern.test(collectionId.slice(0, slash))) fail('library-missing')
  return {
    source: 'document',
    library: null,
    document: {
      id: typeof doc.id === 'string' ? doc.id : '',
      name: typeof doc.name === 'string' ? doc.name : '',
      schemaVersion: typeof doc.schemaVersion === 'number' ? doc.schemaVersion : 0,
    },
    collection: collection as VariableCollection,
    collectionId,
    chain,
    libraryIds,
  }
}

type StyleOwnership = {
  owners: Map<string, string>
  foreign: Set<string>
  foreignLower: Set<string>
  fidelity: Record<string, unknown>
}

function readStyleOwnership(system: DesignSystem): StyleOwnership {
  const containers = system.sketchContainers
  if (containers !== undefined && !isRecord(containers)) fail('style-owner-invalid')
  const containersRecord = isRecord(containers) ? containers : {}
  const owners = new Map<string, string>()
  const rawInstalled = containersRecord.sketchInstalledStyles
  if (rawInstalled !== undefined) {
    if (!isRecord(rawInstalled)) fail('style-owner-invalid')
    let count = 0
    for (const [styleId, libraryId] of Object.entries(rawInstalled)) {
      count += 1
      if (count > 16384) fail('style-owner-invalid')
      if (!styleId || styleId.length > 512 || typeof libraryId !== 'string' || !libraryId ||
          libraryId.length > 512 || /[\u0000-\u001f\u007f]/.test(libraryId))
        fail('style-owner-invalid')
      owners.set(styleId, libraryId)
    }
  }
  const foreign = new Set<string>()
  const foreignLower = new Set<string>()
  for (const table of ['foreignLayerStyles', 'foreignTextStyles'] as const) {
    const raw = containersRecord[table]
    if (raw === undefined) continue
    if (!Array.isArray(raw)) fail('style-owner-invalid')
    for (const row of raw) {
      if (!isRecord(row)) fail('style-owner-invalid')
      const local = row.localSharedStyle
      if (local === undefined) continue
      if (!isRecord(local)) fail('style-owner-invalid')
      const id = local.do_objectID
      if (typeof id !== 'string' || !id) fail('style-owner-invalid')
      foreign.add(id)
    }
  }
  const rawForeignSwatches = containersRecord.foreignSwatches
  if (rawForeignSwatches !== undefined) {
    if (!Array.isArray(rawForeignSwatches)) fail('style-owner-invalid')
    for (const row of rawForeignSwatches) {
      if (!isRecord(row)) fail('style-owner-invalid')
      const local = row.localSwatch
      if (local === undefined) continue
      if (!isRecord(local)) fail('style-owner-invalid')
      const id = local.do_objectID
      if (typeof id !== 'string' || !id) fail('style-owner-invalid')
      foreign.add(id)
      foreignLower.add(id.toLowerCase())
    }
  }
  const rawFidelity = containersRecord.sharedStyleFidelity
  if (rawFidelity !== undefined && !isRecord(rawFidelity)) fail('style-invalid')
  return { owners, foreign, foreignLower, fidelity: isRecord(rawFidelity) ? rawFidelity : {} }
}

function libraryNamespaceFor(styleId: string, libraryIds: readonly string[]): string | undefined {
  for (const libraryId of libraryIds) {
    if (styleId.startsWith(`${libraryId}/`)) return libraryId
  }
  const slash = styleId.indexOf('/')
  if (slash > 0) {
    const prefix = styleId.slice(0, slash)
    if (uuidPattern.test(prefix)) return prefix
  }
  return undefined
}

function styleOwnedBy(styleId: string, ownership: StyleOwnership, libraryIds: readonly string[]): string | undefined {
  const mapped = ownership.owners.get(styleId)
  const namespaced = libraryNamespaceFor(styleId, libraryIds)
  if (mapped !== undefined && namespaced !== undefined && mapped.toLowerCase() !== namespaced.toLowerCase())
    fail('style-owner-invalid', styleId)
  return mapped ?? namespaced
}

function includedStyleIds(
  system: DesignSystem,
  target: ResolvedTarget,
  ownership: StyleOwnership,
  includeHidden = false,
): Array<[string, DesignSystem['styles'][string]]> {
  if (system.styles !== undefined && !isRecord(system.styles)) fail('style-invalid')
  const entries = isRecord(system.styles) ? Object.entries(system.styles) : []
  const included: Array<[string, DesignSystem['styles'][string]]> = []
  for (const [styleId, style] of entries) {
    if (ownership.foreign.has(styleId) || ownership.foreignLower.has(styleId.toLowerCase())) continue
    if (!includeHidden && style?.hiddenFromPublishing === true) continue
    const owner = styleOwnedBy(styleId, ownership, target.libraryIds)
    if (target.source === 'library') {
      const libraryId = target.library?.id ?? ''
      if (!owner || owner.toLowerCase() !== libraryId.toLowerCase()) continue
    } else if (owner !== undefined) {
      continue
    }
    included.push([styleId, style])
  }
  return included
}

type ExportedVariable = { id: string; variable: DesignSystem['variables'][string] }

function listExportVariables(
  system: DesignSystem,
  collectionId: string,
  target: ResolvedTarget,
  includeHidden = false,
): ExportedVariable[] {
  if (system.variables !== undefined && !isRecord(system.variables)) fail('variable-value-invalid')
  let entries: ExportedVariable[]
  if (target.collection.extendsCollectionId) {
    try {
      entries = listEffectiveVariablesForCollection(system, collectionId).map(entry => ({ id: entry.id, variable: entry.variable }))
    } catch {
      fail('collection-invalid', 'effective variables')
    }
  } else {
    entries = Object.entries(system.variables ?? {})
      .filter(([, variable]) => variable && variable.collection === collectionId)
      .map(([id, variable]) => ({ id, variable }))
  }
  if (!includeHidden) entries = entries.filter(entry => entry.variable?.hiddenFromPublishing !== true)
  if (entries.length > MAX_LIBRARY_TOKEN_VARIABLES) fail('variable-limit')
  entries.sort((a, b) => stableCompare(a.variable.name, b.variable.name) || stableCompare(a.id, b.id))
  return entries
}

function effectiveRawValue(system: DesignSystem, collectionId: string, target: ResolvedTarget, id: string, variable: DesignSystem['variables'][string], mode: string) {
  if (!target.collection.extendsCollectionId) return variable.values?.[mode]
  if (target.collection.overrides && Object.hasOwn(target.collection.overrides, id)) {
    const localOverride = target.collection.overrides[id]?.[mode]
    if (localOverride !== undefined) return localOverride
  }
  let cursor: string | undefined = collectionId
  const seen = new Set<string>()
  while (cursor) {
    if (seen.has(cursor)) fail('collection-invalid', 'inheritance')
    seen.add(cursor)
    const col: VariableCollection | undefined = system.collections[cursor]
    if (!col) fail('collection-invalid', 'inheritance')
    const lookupMode = col.modes.includes(mode) ? mode : col.defaultMode
    const override = col.overrides?.[id]?.[lookupMode]
    if (override !== undefined) return override
    if (variable.collection === cursor) return variable.values?.[lookupMode]
    cursor = col.extendsCollectionId
  }
  return undefined
}

function encodeVariables(
  doc: DesignDocument,
  system: DesignSystem,
  target: ResolvedTarget,
  entries: ExportedVariable[],
  includeHidden = false,
) {
  const managed = !!doc.colorManagement
  const modes = target.collection.modes
  const exported = new Map<string, string[]>()
  const seenPaths = new Map<string, string>()
  for (const entry of entries) {
    const parts = tokenParts(entry.variable.name, 'variable-name-invalid')
    const key = parts.join('/')
    if (seenPaths.has(key)) fail('token-path-conflict', key)
    seenPaths.set(key, entry.id)
    exported.set(entry.id, parts)
  }
  const root: Record<string, unknown> = {}
  for (const mode of modes) {
    const modeRoot: Record<string, unknown> = {}
    for (const entry of entries) {
      const { id, variable } = entry
      if (!isRecord(variable) || variable.kind === undefined) fail('variable-value-invalid')
      const raw = effectiveRawValue(system, target.collectionId, target, id, variable, mode)
      if (raw === undefined) fail('variable-mode-missing', `${variable.name} · ${mode}`)
      const parts = exported.get(id)
      if (!parts) fail('variable-name-invalid', variable.name)
      const extensions: Record<string, unknown> = { 'com.figma.variableId': id }
      const motion = variable.kind === 'timing' || variable.kind === 'easing'
      if (motion) extensions['com.futureox.variableKind'] = variable.kind
      const alias = isRecord(raw) && Object.keys(raw).length === 1 && typeof raw.alias === 'string' ? raw.alias : undefined
      if (isRecord(raw) && alias === undefined) fail('variable-value-invalid', variable.name)
      let type: string
      let value: unknown
      if (alias !== undefined) {
        const targetVar = system.variables?.[alias]
        if (!targetVar) fail('variable-alias-missing', alias)
        if (targetVar.kind !== variable.kind) fail('variable-alias-kind-mismatch', alias)
        const targetParts = tokenParts(targetVar.name, 'variable-name-invalid')
        const targetCollection = system.collections?.[targetVar.collection]
        const targetHidden = !includeHidden && (
          targetVar.hiddenFromPublishing === true ||
          targetCollection?.hiddenFromPublishing === true
        )
        let resolvedAliasValue: unknown
        try {
          const activeModes = { ...system.activeModes, [target.collectionId]: mode }
          resolvedAliasValue = resolveVariableValue(system, alias, activeModes, new Set<string>([id]), target.collectionId)
        } catch {
          fail('variable-alias-invalid', alias)
        }
        if (exported.has(alias)) {
          type = dtcgTypeForVariable(variable.kind, raw, system, target, mode)
          value = `{variables.${mode}.${targetParts.join('.')}}`
          extensions['com.futureox.alias'] = { variableId: alias, collectionId: targetVar.collection }
        } else if (targetHidden) {
          const encoded = encodeVariableLiteral(variable.kind, resolvedAliasValue, managed, variable.name)
          type = encoded.type
          value = encoded.value
        } else {
          if (!targetCollection || typeof targetCollection.name !== 'string' || !targetCollection.name.trim() ||
              utf8ByteLength(targetCollection.name) > 512 ||
              targetCollection.name.startsWith('$') ||
              unsafeKeys.has(targetCollection.name) ||
              /[./{}$\u0000-\u001f\u007f]/.test(targetCollection.name))
            fail('variable-alias-invalid', alias)
          type = dtcgTypeForVariable(variable.kind, raw, system, target, mode)
          value = `{${targetCollection.name}.${targetParts.join('.')}}`
          extensions['com.futureox.alias'] = {
            variableId: alias,
            collectionId: targetVar.collection,
            collectionName: targetCollection.name,
            external: true,
          }
        }
      } else {
        const metadata = readDtcgTokenMetadata(system, id, mode, target.collectionId)
        if (metadata && Object.is(metadata.stored, raw) && (
          metadata.type === 'dimension' || metadata.type === 'duration' || metadata.type === 'cubicBezier' ||
          metadata.type === 'strokeStyle' || metadata.type === 'transition' || metadata.type === 'gradient' ||
          metadata.type === 'typography' || metadata.type === 'shadow' || metadata.type === 'border'
        )) {
          type = metadata.type
          value = JSON.parse(JSON.stringify(metadata.value))
        } else {
          const encoded = encodeVariableLiteral(variable.kind, raw, managed, variable.name)
          type = encoded.type
          value = encoded.value
        }
      }
      const codeSyntax = variable.codeSyntax
      if (codeSyntax !== undefined) {
        if (!isRecord(codeSyntax)) fail('variable-value-invalid', variable.name)
        const syntaxSource = codeSyntax as unknown as Record<string, unknown>
        const syntax: Record<string, string> = {}
        for (const platform of ['WEB', 'ANDROID', 'iOS'] as const) {
          if (!(platform in syntaxSource) || syntaxSource[platform] === undefined) continue
          const code = syntaxSource[platform]
          if (typeof code !== 'string' || !validVariableCode(code)) fail('variable-value-invalid', variable.name)
          if (code) syntax[platform] = code
        }
        for (const key of Object.keys(syntaxSource)) {
          if (!['WEB', 'ANDROID', 'iOS'].includes(key) && syntaxSource[key] !== undefined)
            fail('variable-value-invalid', variable.name)
        }
        if (Object.keys(syntax).length) extensions['com.figma.codeSyntax'] = syntax
      }
      if (variable.scopes !== undefined) {
        if (!Array.isArray(variable.scopes) || variable.scopes.length > 16 ||
            !variable.scopes.every(scope => typeof scope === 'string'))
          fail('variable-value-invalid', variable.name)
        extensions['com.figma.scopes'] = [...variable.scopes]
      }
      const token: Record<string, unknown> = { $type: type, $value: value }
      if (variable.description !== undefined) {
        if (typeof variable.description !== 'string' ||
            !validVariableDescription(variable.description.replace(/\r\n/g, '\n')))
          fail('variable-value-invalid', variable.name)
        if (variable.description) token.$description = variable.description
      }
      token.$extensions = extensions
      insertToken(modeRoot, parts, token, 'token-path-conflict')
    }
    root[mode] = modeRoot
  }
  return { root, exported }
}

function dtcgTypeForVariable(
  kind: string,
  raw: unknown,
  system?: DesignSystem,
  target?: ResolvedTarget,
  mode?: string,
) {
  if (kind === 'timing') return 'duration'
  if (kind === 'easing') {
    if (isRecord(raw) && typeof raw.alias === 'string') {
      if (!system || !target || mode === undefined) fail('variable-alias-invalid', raw.alias)
      let resolved: unknown
      try {
        const activeModes = { ...system.activeModes, [target.collectionId]: mode }
        resolved = resolveVariableValue(system, raw.alias, activeModes, new Set<string>(), target.collectionId)
      } catch {
        fail('variable-alias-invalid', raw.alias)
      }
      if (typeof resolved !== 'string' || !isPrototypeEasing(resolved)) {
        fail('variable-value-invalid', raw.alias)
      }
      return parseBezierEasing(resolved) ? 'cubicBezier' : 'com.futureox.easing'
    }
    return typeof raw === 'string' && parseBezierEasing(raw) ? 'cubicBezier' : 'com.futureox.easing'
  }
  if (kind === 'color' || kind === 'number' || kind === 'boolean' || kind === 'string') return kind
  fail('variable-value-invalid', kind)
}

function encodeVariableLiteral(kind: string, raw: unknown, managed: boolean, name: string) {
  if (kind === 'number') {
    if (typeof raw !== 'number' || !Number.isFinite(raw) || Math.abs(raw) > 1e7) fail('variable-value-invalid', name)
    return { type: 'number', value: raw === 0 ? 0 : raw }
  }
  if (kind === 'boolean') {
    if (typeof raw !== 'boolean') fail('variable-value-invalid', name)
    return { type: 'boolean', value: raw }
  }
  if (kind === 'string') {
    if (typeof raw !== 'string' || utf8ByteLength(raw) > 100000) fail('variable-value-invalid', name)
    return { type: 'string', value: raw }
  }
  if (kind === 'timing') {
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > 1e7) fail('variable-value-invalid', name)
    return { type: 'duration', value: { value: raw === 0 ? 0 : raw, unit: 'ms' } }
  }
  if (kind === 'easing') {
    if (typeof raw !== 'string' || !isPrototypeEasing(raw)) fail('variable-value-invalid', name)
    const bezier = parseBezierEasing(raw)
    if (bezier) return { type: 'cubicBezier', value: [...bezier] }
    return { type: 'com.futureox.easing', value: { easing: raw } }
  }
  if (kind === 'color') {
    return { type: 'color', value: encodeColor(raw, managed, 'variable-value-invalid', name) }
  }
  fail('variable-value-invalid', name)
}

const paintKeys = new Set([
  'id', 'kind', 'shader', 'colorInterpolation', 'spreadMethod', 'transform', 'color', 'opacity', 'visible',
  'angle', 'stops', 'image', 'video', 'videoSettings', 'fit', 'blend', 'adjust', 'tile',
  'sourceNodeId', 'mesh',
])
const stopKeys = new Set(['offset', 'color'])
const videoKeys = new Set(['autoplay', 'loop', 'muted', 'trimStart', 'trimEnd', 'posterTime'])
const adjustKeys = new Set([
  'exposure', 'contrast', 'temperature', 'tint', 'highlights', 'shadows', 'color',
  'highlightShadowThreshold', 'detail', 'vignette', 'brightness',
])
const tileKeys = new Set(['mode', 'size', 'offset', 'alignment', 'scale', 'rotation', 'spacing'])
const tileModes = new Set(['none', 'grid', 'stagger_horizontal', 'stagger_vertical'])
const tileAlignments = new Set(['start', 'center', 'end'])
const meshKeys = new Set(['rows', 'columns', 'points'])
const meshPointKeys = new Set(['x', 'y', 'color', 'opacity'])

function encodeShader(value: unknown, code: LibraryTokenExportErrorCode, label: string): Record<string, unknown> {
  if (shaderError(value)) fail(code, label)
  const shader = value as ShaderDefinition
  const out: Record<string, unknown> = {
    id: shader.id,
    name: shader.name,
    language: shader.language,
    source: shader.source,
  }
  if (shader.version !== undefined) out.version = shader.version
  if (shader.entryPoint !== undefined) out.entryPoint = shader.entryPoint
  if (shader.uniforms !== undefined) {
    out.uniforms = shader.uniforms.map(uniform => {
      const entry: Record<string, unknown> = {
        key: uniform.key,
        type: uniform.type,
        value: Array.isArray(uniform.value) ? [...uniform.value] : uniform.value,
      }
      if (uniform.label !== undefined) entry.label = uniform.label
      if (uniform.min !== undefined) entry.min = uniform.min
      if (uniform.max !== undefined) entry.max = uniform.max
      if (uniform.step !== undefined) entry.step = uniform.step
      return entry
    })
  }
  return out
}

function encodePaint(value: unknown, managed: boolean, code: LibraryTokenExportErrorCode): Record<string, unknown> {
  if (!isRecord(value)) fail(code, 'paint')
  checkKeys(value, paintKeys, code, 'paint')
  const kind = value.kind
  if (typeof kind !== 'string' || !paintKinds.has(kind)) fail(code, 'paint.kind')
  const out: Record<string, unknown> = {}
  out.kind = kind
  out.color = encodeColor(value.color, managed, code, 'paint.color')
  out.opacity = finite(value.opacity, code, 'paint.opacity')
  if ((out.opacity as number) < 0 || (out.opacity as number) > 1) fail(code, 'paint.opacity')
  out.visible = optionalBoolean(value.visible, code, 'paint.visible')
  if (value.blend !== undefined) {
    if (typeof value.blend !== 'string' || !blendModeSet.has(value.blend)) fail(code, 'paint.blend')
    out.blend = value.blend
  }
  if (value.colorInterpolation !== undefined) {
    if (typeof value.colorInterpolation !== 'string' || !colorInterpolationModes.has(value.colorInterpolation))
      fail(code, 'paint.colorInterpolation')
    out.colorInterpolation = value.colorInterpolation
  }
  if (value.spreadMethod !== undefined) {
    if (typeof value.spreadMethod !== 'string' || !spreadMethods.has(value.spreadMethod)) fail(code, 'paint.spreadMethod')
    out.spreadMethod = value.spreadMethod
  }
  if (value.angle !== undefined) out.angle = finite(value.angle, code, 'paint.angle')
  if (value.fit !== undefined) {
    if (typeof value.fit !== 'string' || !paintFits.has(value.fit)) fail(code, 'paint.fit')
    out.fit = value.fit
  }
  if (value.transform !== undefined) {
    if (!Array.isArray(value.transform) || value.transform.length !== 6) fail(code, 'paint.transform')
    out.transform = value.transform.map((item, index) => finite(item, code, `paint.transform.${index}`))
  }
  if (value.stops !== undefined) {
    if (!Array.isArray(value.stops) || value.stops.length > 1024) fail(code, 'paint.stops')
    out.stops = value.stops.map((stop, index) => {
      if (!isRecord(stop)) fail(code, `paint.stops.${index}`)
      checkKeys(stop, stopKeys, code, `paint.stops.${index}`)
      const offset = finite(stop.offset, code, `paint.stops.${index}.offset`)
      if (offset < 0 || offset > 1) fail(code, `paint.stops.${index}.offset`)
      return { offset, color: encodeColor(stop.color, managed, code, `paint.stops.${index}.color`) }
    })
  }
  if (value.image !== undefined) out.image = requiredString(value.image, code, 'paint.image')
  if (value.video !== undefined) out.video = requiredString(value.video, code, 'paint.video')
  if (value.videoSettings !== undefined) {
    if (!isRecord(value.videoSettings)) fail(code, 'paint.videoSettings')
    checkKeys(value.videoSettings, videoKeys, code, 'paint.videoSettings')
    const settings: Record<string, unknown> = {}
    for (const key of ['autoplay', 'loop', 'muted'] as const) {
      if (value.videoSettings[key] !== undefined)
        settings[key] = optionalBoolean(value.videoSettings[key], code, `paint.videoSettings.${key}`)
    }
    for (const key of ['trimStart', 'trimEnd', 'posterTime'] as const) {
      if (value.videoSettings[key] !== undefined)
        settings[key] = finite(value.videoSettings[key], code, `paint.videoSettings.${key}`)
    }
    out.videoSettings = settings
  }
  if (value.adjust !== undefined) {
    if (!isRecord(value.adjust)) fail(code, 'paint.adjust')
    checkKeys(value.adjust, adjustKeys, code, 'paint.adjust')
    const adjust: Record<string, unknown> = {}
    for (const key of [
      'exposure', 'contrast', 'temperature', 'tint', 'highlights', 'shadows', 'color',
      'highlightShadowThreshold', 'detail', 'vignette', 'brightness',
    ] as const) {
      if (value.adjust[key] !== undefined) adjust[key] = finite(value.adjust[key], code, `paint.adjust.${key}`)
    }
    out.adjust = adjust
  }
  if (value.tile !== undefined) {
    if (!isRecord(value.tile)) fail(code, 'paint.tile')
    checkKeys(value.tile, tileKeys, code, 'paint.tile')
    if (typeof value.tile.mode !== 'string' || !tileModes.has(value.tile.mode)) fail(code, 'paint.tile.mode')
    const pair = (input: unknown, label: string) => {
      if (!Array.isArray(input) || input.length !== 2) fail(code, label)
      return [finite(input[0], code, label), finite(input[1], code, label)]
    }
    const tile: Record<string, unknown> = { mode: value.tile.mode }
    tile.size = pair(value.tile.size, 'paint.tile.size')
    tile.offset = pair(value.tile.offset, 'paint.tile.offset')
    if (value.tile.alignment !== undefined) {
      if (!Array.isArray(value.tile.alignment) || value.tile.alignment.length !== 2 ||
          value.tile.alignment.some(item => typeof item !== 'string' || !tileAlignments.has(item)))
        fail(code, 'paint.tile.alignment')
      tile.alignment = [...value.tile.alignment]
    }
    if (value.tile.scale !== undefined) tile.scale = finite(value.tile.scale, code, 'paint.tile.scale')
    if (value.tile.rotation !== undefined) tile.rotation = finite(value.tile.rotation, code, 'paint.tile.rotation')
    if (value.tile.spacing !== undefined) tile.spacing = pair(value.tile.spacing, 'paint.tile.spacing')
    out.tile = tile
  }
  if (value.mesh !== undefined) {
    if (!isRecord(value.mesh) || !validMeshGradient(value.mesh, color => validColor(color, managed)))
      fail(code, 'paint.mesh')
    checkKeys(value.mesh, meshKeys, code, 'paint.mesh')
    if (!Array.isArray(value.mesh.points)) fail(code, 'paint.mesh.points')
    out.mesh = {
      rows: finite(value.mesh.rows, code, 'paint.mesh.rows'),
      columns: finite(value.mesh.columns, code, 'paint.mesh.columns'),
      points: value.mesh.points.map((point, index) => {
        if (!isRecord(point)) fail(code, `paint.mesh.points.${index}`)
        checkKeys(point, meshPointKeys, code, `paint.mesh.points.${index}`)
        return {
          x: finite(point.x, code, `paint.mesh.points.${index}.x`),
          y: finite(point.y, code, `paint.mesh.points.${index}.y`),
          color: encodeColor(point.color, managed, code, `paint.mesh.points.${index}.color`),
          opacity: point.opacity === undefined ? 1 : finite(point.opacity, code, `paint.mesh.points.${index}.opacity`),
        }
      }),
    }
  }
  if (value.shader !== undefined) out.shader = encodeShader(value.shader, code, 'paint.shader')
  else if (kind === 'shader') fail(code, 'paint.shader')
  if (value.sourceNodeId !== undefined) out.sourceNodeId = requiredString(value.sourceNodeId, code, 'paint.sourceNodeId')
  return out
}

const strokeKeys = new Set([
  'sideWeights', 'strokeSide', 'startMarker', 'endMarker', 'id', 'paint', 'width', 'align', 'cap', 'startCap', 'endCap', 'join',
  'miterLimit', 'dash', 'dashOffset', 'centerDashes', 'widthProfile', 'visible',
])
const widthPointKeys = new Set(['position', 'left', 'right'])

function parseDashArray(dash: string, code: LibraryTokenExportErrorCode): number[] {
  if (!dash.trim()) return []
  const tokens = dash.split(/[\s,]+/).filter(Boolean)
  if (tokens.length > 1024) fail(code, 'stroke.dash')
  return tokens.map(item => {
    const number = Number(item)
    if (!Number.isFinite(number) || number < 0 || number > 1e7) fail(code, 'stroke.dash')
    return number
  })
}

function encodeStroke(value: unknown, managed: boolean, code: LibraryTokenExportErrorCode): Record<string, unknown> {
  if (!isRecord(value)) fail(code, 'stroke')
  checkKeys(value, strokeKeys, code, 'stroke')
  validateStrokeShape(value, code)
  const stroke = value as unknown as Stroke
  const out: Record<string, unknown> = {}
  out.paint = encodePaint(stroke.paint, managed, code)
  out.width = dimension(finite(stroke.width, code, 'stroke.width'))
  out.align = stroke.align
  out.lineCap = stroke.cap
  if (stroke.startCap !== undefined) {
    if (!strokeCaps.has(stroke.startCap)) fail(code, 'stroke.startCap')
    out.startCap = stroke.startCap
  }
  if (stroke.endCap !== undefined) {
    if (!strokeCaps.has(stroke.endCap)) fail(code, 'stroke.endCap')
    out.endCap = stroke.endCap
  }
  out.lineJoin = stroke.join
  out.dashArray = parseDashArray(stroke.dash, code).map(item => dimension(item))
  out.visible = optionalBoolean(stroke.visible, code, 'stroke.visible')
  if (stroke.dashOffset !== undefined) out.dashOffset = dimension(finite(stroke.dashOffset, code, 'stroke.dashOffset'))
  if (stroke.miterLimit !== undefined) out.miterLimit = finite(stroke.miterLimit, code, 'stroke.miterLimit')
  if (stroke.centerDashes !== undefined) out.centerDashes = optionalBoolean(stroke.centerDashes, code, 'stroke.centerDashes')
  if (stroke.sideWeights !== undefined) out.sideWeights = stroke.sideWeights.map(item => dimension(finite(item, code, 'stroke.sideWeights')))
  if (stroke.strokeSide !== undefined) {
    if (typeof stroke.strokeSide !== 'string' || !strokeSides.has(stroke.strokeSide)) fail(code, 'stroke.strokeSide')
    out.strokeSide = stroke.strokeSide
  }
  if (stroke.startMarker !== undefined) {
    if (!strokeMarkers.has(stroke.startMarker)) fail(code, 'stroke.startMarker')
    out.startMarker = stroke.startMarker
  }
  if (stroke.endMarker !== undefined) {
    if (!strokeMarkers.has(stroke.endMarker)) fail(code, 'stroke.endMarker')
    out.endMarker = stroke.endMarker
  }
  if (stroke.widthProfile !== undefined) {
    if (!Array.isArray(stroke.widthProfile) || stroke.widthProfile.length > 512) fail(code, 'stroke.widthProfile')
    out.widthProfile = stroke.widthProfile.map((point, index) => {
      if (!isRecord(point)) fail(code, `stroke.widthProfile.${index}`)
      checkKeys(point, widthPointKeys, code, `stroke.widthProfile.${index}`)
      return {
        position: finite(point.position, code, `stroke.widthProfile.${index}.position`),
        left: finite(point.left, code, `stroke.widthProfile.${index}.left`),
        right: finite(point.right, code, `stroke.widthProfile.${index}.right`),
      }
    })
  }
  return out
}

function validateStrokeShape(value: Record<string, unknown>, code: LibraryTokenExportErrorCode) {
  const stroke = value as unknown as Stroke
  if (typeof stroke.paint !== 'object' || stroke.paint === null ||
      typeof stroke.width !== 'number' || typeof stroke.align !== 'string' || !strokeAligns.has(stroke.align) ||
      typeof stroke.cap !== 'string' || !strokeCaps.has(stroke.cap) ||
      typeof stroke.join !== 'string' || !strokeJoins.has(stroke.join) ||
      typeof stroke.dash !== 'string' || typeof stroke.visible !== 'boolean')
    fail(code, 'stroke')
  if (!validStroke(stroke)) fail(code, 'stroke')
}

const effectKeys = new Set([
  'shadowKnockout', 'sketchShadowOffset', 'sketchBackdrop', 'zoomBlur', 'motionAngle',
  'motionZoomOrigin', 'colorControls', 'id', 'kind', 'shader', 'visible', 'radius', 'x', 'y', 'spread',
  'color', 'opacity', 'blend', 'amount', 'glass', 'texture', 'noise', 'gradientBlur',
  'inactiveGradientBlur', 'showShadowBehindNode',
])
const glassKeys = new Set(['bevelSize', 'splay', 'material', 'tintColor', 'depth', 'refraction', 'dispersion', 'lightAngle', 'lightIntensity'])
const textureKeys = new Set(['noiseSize', 'clipToShape', 'noise'])
const noiseKeys = new Set(['mode', 'density', 'noiseSize', 'secondaryColor', 'seed'])
const gradientBlurKeys = new Set(['start', 'end', 'startCount', 'endCount', 'smooth', 'sketch'])
const sketchBlurKeys = new Set(['shape', 'ellipse', 'stops'])
const blurStopKeys = new Set(['offset', 'strength'])

function encodePair(value: unknown, code: LibraryTokenExportErrorCode, label: string): [number, number] {
  if (!Array.isArray(value) || value.length !== 2) fail(code, label)
  return [finite(value[0], code, label), finite(value[1], code, label)]
}

function encodeGradientBlur(value: unknown, code: LibraryTokenExportErrorCode): Record<string, unknown> {
  if (!isRecord(value)) fail(code, 'effect.gradientBlur')
  checkKeys(value, gradientBlurKeys, code, 'effect.gradientBlur')
  const out: Record<string, unknown> = {
    start: encodePair(value.start, code, 'effect.gradientBlur.start'),
    end: encodePair(value.end, code, 'effect.gradientBlur.end'),
    startCount: finite(value.startCount, code, 'effect.gradientBlur.startCount'),
    endCount: finite(value.endCount, code, 'effect.gradientBlur.endCount'),
    smooth: optionalBoolean(value.smooth, code, 'effect.gradientBlur.smooth'),
  }
  if (value.sketch !== undefined) {
    if (!isRecord(value.sketch)) fail(code, 'effect.gradientBlur.sketch')
    checkKeys(value.sketch, sketchBlurKeys, code, 'effect.gradientBlur.sketch')
    if ((value.sketch.shape !== 'linear' && value.sketch.shape !== 'radial') ||
        !Array.isArray(value.sketch.stops) || value.sketch.stops.length < 2 || value.sketch.stops.length > 1024)
      fail(code, 'effect.gradientBlur.sketch')
    const stops = value.sketch.stops.map((stop, index) => {
      if (!isRecord(stop)) fail(code, `effect.gradientBlur.sketch.stops.${index}`)
      checkKeys(stop, blurStopKeys, code, `effect.gradientBlur.sketch.stops.${index}`)
      const offset = finite(stop.offset, code, `effect.gradientBlur.sketch.stops.${index}.offset`)
      const strength = finite(stop.strength, code, `effect.gradientBlur.sketch.stops.${index}.strength`)
      if (offset < 0 || offset > 1 || strength < 0 || strength > 1) fail(code, 'effect.gradientBlur.sketch.stops')
      return { offset, strength }
    })
    out.sketch = {
      shape: value.sketch.shape,
      ellipse: finite(value.sketch.ellipse, code, 'effect.gradientBlur.sketch.ellipse'),
      stops,
    }
  }
  return out
}

function encodeEffect(value: unknown, managed: boolean, code: LibraryTokenExportErrorCode): Record<string, unknown> {
  if (!isRecord(value)) fail(code, 'effect')
  checkKeys(value, effectKeys, code, 'effect')
  if (typeof value.kind !== 'string' || !effectKinds.has(value.kind)) fail(code, 'effect.kind')
  if (typeof value.visible !== 'boolean') fail(code, 'effect.visible')
  const out: Record<string, unknown> = {}
  out.kind = value.kind
  if (value.kind === 'inner-shadow') out.inset = true
  out.visible = value.visible
  out.color = encodeColor(value.color, managed, code, 'effect.color')
  const effectOpacity = finite(value.opacity, code, 'effect.opacity')
  if (effectOpacity < 0 || effectOpacity > 1) fail(code, 'effect.opacity')
  out.opacity = effectOpacity
  const effectRadius = finite(value.radius, code, 'effect.radius')
  if (effectRadius < 0 || effectRadius > 1e7) fail(code, 'effect.radius')
  out.blur = dimension(effectRadius)
  out.offsetX = dimension(finite(value.x, code, 'effect.x'))
  out.offsetY = dimension(finite(value.y, code, 'effect.y'))
  out.spread = dimension(finite(value.spread, code, 'effect.spread'))
  out.amount = finite(value.amount, code, 'effect.amount')
  if (value.blend !== undefined) {
    if (typeof value.blend !== 'string' || !blendModeSet.has(value.blend)) fail(code, 'effect.blend')
    out.blend = value.blend
  }
  for (const key of ['shadowKnockout', 'sketchShadowOffset', 'sketchBackdrop', 'showShadowBehindNode'] as const) {
    if (value[key] !== undefined) out[key] = optionalBoolean(value[key], code, `effect.${key}`)
  }
  if (value.zoomBlur !== undefined) {
    if (!validZoomBlur(value.zoomBlur)) fail(code, 'effect.zoomBlur')
    const zoom = value.zoomBlur as { amount: number; center: [number, number] }
    out.zoomBlur = { amount: finite(zoom.amount, code, 'effect.zoomBlur.amount'), center: encodePair(zoom.center, code, 'effect.zoomBlur.center') }
  }
  if (value.motionAngle !== undefined) out.motionAngle = finite(value.motionAngle, code, 'effect.motionAngle')
  if (value.motionZoomOrigin !== undefined)
    out.motionZoomOrigin = encodePair(value.motionZoomOrigin, code, 'effect.motionZoomOrigin')
  if (value.colorControls !== undefined) {
    if (!validColorControls(value.colorControls)) fail(code, 'effect.colorControls')
    const controls: Record<string, unknown> = {}
    if (value.colorControls.space !== undefined) controls.space = value.colorControls.space
    controls.brightness = finite(value.colorControls.brightness, code, 'effect.colorControls.brightness')
    controls.contrast = finite(value.colorControls.contrast, code, 'effect.colorControls.contrast')
    controls.saturation = finite(value.colorControls.saturation, code, 'effect.colorControls.saturation')
    controls.hue = finite(value.colorControls.hue, code, 'effect.colorControls.hue')
    out.colorControls = controls
  }
  if (value.glass !== undefined) {
    if (!isRecord(value.glass)) fail(code, 'effect.glass')
    checkKeys(value.glass, glassKeys, code, 'effect.glass')
    if (value.glass.material !== undefined && (typeof value.glass.material !== 'string' || !glassMaterials.has(value.glass.material)))
      fail(code, 'effect.glass.material')
    const glass: Record<string, unknown> = {}
    if (value.glass.bevelSize !== undefined) glass.bevelSize = finite(value.glass.bevelSize, code, 'effect.glass.bevelSize')
    if (value.glass.splay !== undefined) glass.splay = finite(value.glass.splay, code, 'effect.glass.splay')
    if (value.glass.material !== undefined) glass.material = value.glass.material
    if (value.glass.tintColor !== undefined) glass.tintColor = encodeColor(value.glass.tintColor, managed, code, 'effect.glass.tintColor')
    for (const key of ['depth', 'refraction', 'dispersion', 'lightAngle', 'lightIntensity'] as const) {
      if (value.glass[key] !== undefined) glass[key] = finite(value.glass[key], code, `effect.glass.${key}`)
    }
    out.glass = glass
  }
  if (value.texture !== undefined) {
    if (!isRecord(value.texture)) fail(code, 'effect.texture')
    checkKeys(value.texture, textureKeys, code, 'effect.texture')
    const texture: Record<string, unknown> = {
      noiseSize: encodePair(value.texture.noiseSize, code, 'effect.texture.noiseSize'),
      clipToShape: optionalBoolean(value.texture.clipToShape, code, 'effect.texture.clipToShape'),
    }
    if (value.texture.noise !== undefined) {
      if (typeof value.texture.noise !== 'string' || !noiseKinds.has(value.texture.noise)) fail(code, 'effect.texture.noise')
      texture.noise = value.texture.noise
    }
    out.texture = texture
  }
  if (value.noise !== undefined) {
    if (!isRecord(value.noise)) fail(code, 'effect.noise')
    checkKeys(value.noise, noiseKeys, code, 'effect.noise')
    if (!['monotone', 'duotone', 'multitone'].includes(String(value.noise.mode))) fail(code, 'effect.noise.mode')
    const noise: Record<string, unknown> = {
      mode: value.noise.mode,
      density: finite(value.noise.density, code, 'effect.noise.density'),
      noiseSize: encodePair(value.noise.noiseSize, code, 'effect.noise.noiseSize'),
    }
    if (value.noise.secondaryColor !== undefined)
      noise.secondaryColor = encodeColor(value.noise.secondaryColor, managed, code, 'effect.noise.secondaryColor')
    if (value.noise.seed !== undefined) noise.seed = finite(value.noise.seed, code, 'effect.noise.seed')
    out.noise = noise
  }
  if (value.gradientBlur !== undefined) out.gradientBlur = encodeGradientBlur(value.gradientBlur, code)
  if (value.inactiveGradientBlur !== undefined) {
    if (!isRecord(value.inactiveGradientBlur)) fail(code, 'effect.inactiveGradientBlur')
    checkKeys(value.inactiveGradientBlur, new Set(['baseRadius', 'parameters']), code, 'effect.inactiveGradientBlur')
    const baseRadius = finite(value.inactiveGradientBlur.baseRadius, code, 'effect.inactiveGradientBlur.baseRadius')
    if (baseRadius < 0 || baseRadius > 1e7) fail(code, 'effect.inactiveGradientBlur.baseRadius')
    out.inactiveGradientBlur = {
      baseRadius,
      parameters: encodeGradientBlur(value.inactiveGradientBlur.parameters, code),
    }
  }
  if (value.shader !== undefined) out.shader = encodeShader(value.shader, code, 'effect.shader')
  else if (value.kind === 'shader') fail(code, 'effect.shader')
  return out
}

const gridKeys = new Set(['axis', 'count', 'gutter', 'margin', 'color', 'visible', 'opacity', 'alignment', 'sectionSize'])

function encodeGrid(value: unknown, managed: boolean, code: LibraryTokenExportErrorCode): Record<string, unknown> {
  if (!isRecord(value)) fail(code, 'grid')
  checkKeys(value, gridKeys, code, 'grid')
  if (typeof value.axis !== 'string' || !gridAxes.has(value.axis)) fail(code, 'grid.axis')
  if (!Number.isInteger(value.count) || (value.count as number) < 0) fail(code, 'grid.count')
  if (typeof value.visible !== 'boolean') fail(code, 'grid.visible')
  if (value.alignment !== undefined && (typeof value.alignment !== 'string' || !gridAlignments.has(value.alignment)))
    fail(code, 'grid.alignment')
  const gutter = finite(value.gutter, code, 'grid.gutter')
  if (gutter < 0 || gutter > 1e7) fail(code, 'grid.gutter')
  const margin = finite(value.margin, code, 'grid.margin')
  if (margin < 0 || margin > 1e7) fail(code, 'grid.margin')
  const gridOpacity = finite(value.opacity, code, 'grid.opacity')
  if (gridOpacity < 0 || gridOpacity > 1) fail(code, 'grid.opacity')
  const out: Record<string, unknown> = {
    axis: value.axis,
    count: finite(value.count, code, 'grid.count'),
    gutter: dimension(gutter),
    margin: dimension(margin),
    color: encodeColor(value.color, managed, code, 'grid.color'),
    visible: value.visible,
    opacity: gridOpacity,
  }
  if (value.alignment !== undefined) out.alignment = value.alignment
  if (value.sectionSize !== undefined) {
    const sectionSize = finite(value.sectionSize, code, 'grid.sectionSize')
    if (sectionSize < 0.01 || sectionSize > 1e7) fail(code, 'grid.sectionSize')
    out.sectionSize = dimension(sectionSize)
  }
  return out
}

const textStyleKeys = new Set([
  'verticalAlign', 'textCase', 'paragraphSpacing', 'paragraphIndent', 'list', 'listLevel',
  'listStartOffset', 'isFirstLineOfList', 'checklistChecked',
  'listSpacing', 'listStart', 'listPrefix', 'listSuffix', 'listBullet', 'listNumberStyle',
  'fontId', 'fallbacks', 'weight', 'italic', 'lineHeight', 'lineHeightPixels',
  'lineBoxBaseline', 'lineHeightAuto', 'letterSpacing', 'wrap', 'wrapStyle', 'truncation',
  'maxLines', 'align', 'direction', 'features', 'variations', 'writingMode', 'leadingTrim',
  'hangingPunctuation', 'hangingList', 'fontSize', 'color', 'underline', 'strikethrough',
  'includeColor', 'includeAlignment',
])
const variationKeys = new Set(['tag', 'value'])

function encodeTextStyle(
  doc: DesignDocument,
  styleId: string,
  value: unknown,
  managed: boolean,
  fidelity: Record<string, unknown>,
  code: LibraryTokenExportErrorCode,
) {
  if (!isRecord(value)) fail(code, 'textStyle')
  checkKeys(value, textStyleKeys, code, 'textStyle')
  const defaults = defaultTextStyle()
  const fontId = value.fontId === undefined ? defaults.fontId : requiredString(value.fontId, code, 'textStyle.fontId')
  if (!fontId) fail(code, 'textStyle.fontId')
  const fallbacks = value.fallbacks === undefined ? [...defaults.fallbacks]
    : Array.isArray(value.fallbacks) && value.fallbacks.every(item => typeof item === 'string' && item)
      ? [...value.fallbacks] : fail(code, 'textStyle.fallbacks')
  const weight = value.weight === undefined ? defaults.weight : finite(value.weight, code, 'textStyle.weight')
  if (weight < 1 || weight > 1000) fail(code, 'textStyle.weight')
  const lineHeight = value.lineHeight === undefined ? defaults.lineHeight : finite(value.lineHeight, code, 'textStyle.lineHeight')
  if (lineHeight < 0) fail(code, 'textStyle.lineHeight')
  const letterSpacing = value.letterSpacing === undefined ? defaults.letterSpacing : finite(value.letterSpacing, code, 'textStyle.letterSpacing')
  const fontSize = value.fontSize === undefined ? 16 : finite(value.fontSize, code, 'textStyle.fontSize')
  if (fontSize < 1 || fontSize > 4096) fail(code, 'textStyle.fontSize')
  const typography: Record<string, unknown> = {
    fontFamily: [fontId, ...fallbacks],
    fontSize: dimension(fontSize),
    fontWeight: weight,
    letterSpacing: dimension(letterSpacing),
    lineHeight,
  }
  if (value.paragraphSpacing !== undefined) {
    const spacing = finite(value.paragraphSpacing, code, 'textStyle.paragraphSpacing')
    typography.paragraphSpacing = dimension(spacing)
  }
  if (value.paragraphIndent !== undefined) {
    const indent = finite(value.paragraphIndent, code, 'textStyle.paragraphIndent')
    typography.paragraphIndent = dimension(indent)
  }
  const extras: Record<string, unknown> = {}
  if (value.lineHeightPixels !== undefined) {
    const pixels = finite(value.lineHeightPixels, code, 'textStyle.lineHeightPixels')
    if (pixels <= 0) fail(code, 'textStyle.lineHeightPixels')
    extras.lineHeightPixels = dimension(pixels)
  }
  if (value.lineHeightAuto !== undefined) extras.lineHeightAuto = optionalBoolean(value.lineHeightAuto, code, 'textStyle.lineHeightAuto')
  const lineHeightMode = value.lineHeightAuto === true ? 'auto' : value.lineHeightPixels !== undefined ? 'pixel' : 'multiplier'
  if (value.color !== undefined) extras.color = encodeColor(value.color, managed, code, 'textStyle.color')
  if (value.underline !== undefined) extras.underline = optionalBoolean(value.underline, code, 'textStyle.underline')
  if (value.strikethrough !== undefined) extras.strikethrough = optionalBoolean(value.strikethrough, code, 'textStyle.strikethrough')
  if (value.includeColor !== undefined) extras.includeColor = optionalBoolean(value.includeColor, code, 'textStyle.includeColor')
  if (value.includeAlignment !== undefined) extras.includeAlignment = optionalBoolean(value.includeAlignment, code, 'textStyle.includeAlignment')
  if (value.verticalAlign !== undefined) {
    if (typeof value.verticalAlign !== 'string' || !textVerticalAligns.has(value.verticalAlign)) fail(code, 'textStyle.verticalAlign')
    extras.verticalAlign = value.verticalAlign
  }
  if (value.textCase !== undefined) {
    if (typeof value.textCase !== 'string' || !(TEXT_CASES as readonly string[]).includes(value.textCase)) fail(code, 'textStyle.textCase')
    extras.textCase = value.textCase
  }
  if (value.list !== undefined) {
    if (typeof value.list !== 'string' || !textLists.has(value.list)) fail(code, 'textStyle.list')
    extras.list = value.list
  }
  if (value.listLevel !== undefined) {
    if (!Number.isInteger(value.listLevel) || (value.listLevel as number) < 0 || (value.listLevel as number) > 4)
      fail(code, 'textStyle.listLevel')
    extras.listLevel = value.listLevel
  }
  if (value.listStartOffset !== undefined) {
    if (!validListStartOffset(value.listStartOffset)) fail(code, 'textStyle.listStartOffset')
    extras.listStartOffset = value.listStartOffset
  }
  if (value.isFirstLineOfList !== undefined) {
    extras.isFirstLineOfList = optionalBoolean(value.isFirstLineOfList, code, 'textStyle.isFirstLineOfList')
  }
  if (value.checklistChecked !== undefined) {
    extras.checklistChecked = optionalBoolean(value.checklistChecked, code, 'textStyle.checklistChecked')
  }
  if (value.listSpacing !== undefined) extras.listSpacing = finite(value.listSpacing, code, 'textStyle.listSpacing')
  if (value.listStart !== undefined) {
    if (value.list !== 'ordered' || !validListStart(value.listStart)) fail(code, 'textStyle.listStart')
    extras.listStart = value.listStart
  }
  if (value.listNumberStyle !== undefined) {
    if (value.list !== 'ordered' || typeof value.listNumberStyle !== 'string' ||
      !(TEXT_LIST_NUMBER_STYLES as readonly string[]).includes(value.listNumberStyle)) fail(code, 'textStyle.listNumberStyle')
    extras.listNumberStyle = value.listNumberStyle
  }
  if (value.listBullet !== undefined) {
    if (value.list !== 'bullet' || !validListBullet(value.listBullet)) fail(code, 'textStyle.listBullet')
    extras.listBullet = value.listBullet
  }
  if (value.listPrefix !== undefined) {
    if ((value.list !== 'bullet' && value.list !== 'ordered' && value.list !== 'checklist') || !validListAffix(value.listPrefix)) fail(code, 'textStyle.listPrefix')
    extras.listPrefix = value.listPrefix
  }
  if (value.listSuffix !== undefined) {
    if ((value.list !== 'bullet' && value.list !== 'ordered' && value.list !== 'checklist') || !validListAffix(value.listSuffix)) fail(code, 'textStyle.listSuffix')
    extras.listSuffix = value.listSuffix
  }
  if (value.italic !== undefined) extras.italic = optionalBoolean(value.italic, code, 'textStyle.italic')
  if (value.lineBoxBaseline !== undefined) {
    if (typeof value.lineBoxBaseline !== 'string' || !lineBoxBaselines.has(value.lineBoxBaseline)) fail(code, 'textStyle.lineBoxBaseline')
    extras.lineBoxBaseline = value.lineBoxBaseline
  }
  if (value.wrap !== undefined) extras.wrap = optionalBoolean(value.wrap, code, 'textStyle.wrap')
  if (value.wrapStyle !== undefined) {
    if (typeof value.wrapStyle !== 'string' || !wrapStyles.has(value.wrapStyle)) fail(code, 'textStyle.wrapStyle')
    extras.wrapStyle = value.wrapStyle
  }
  if (value.truncation !== undefined) {
    if (typeof value.truncation !== 'string' || !truncations.has(value.truncation)) fail(code, 'textStyle.truncation')
    extras.truncation = value.truncation
  }
  if (value.maxLines !== undefined) {
    if (!Number.isInteger(value.maxLines) || (value.maxLines as number) < 1 || (value.maxLines as number) > 10000)
      fail(code, 'textStyle.maxLines')
    extras.maxLines = value.maxLines
  }
  if (value.align !== undefined) {
    if (typeof value.align !== 'string' || !textAligns.has(value.align)) fail(code, 'textStyle.align')
    extras.align = value.align
  }
  if (value.direction !== undefined) {
    if (typeof value.direction !== 'string' || !textDirections.has(value.direction)) fail(code, 'textStyle.direction')
    extras.direction = value.direction
  }
  if (value.features !== undefined) {
    if (!Array.isArray(value.features) || !value.features.every(item => typeof item === 'string')) fail(code, 'textStyle.features')
    extras.features = [...value.features]
  }
  if (value.variations !== undefined) {
    if (!Array.isArray(value.variations) || value.variations.length > 16) fail(code, 'textStyle.variations')
    extras.variations = value.variations.map((variant, index) => {
      if (!isRecord(variant)) fail(code, `textStyle.variations.${index}`)
      checkKeys(variant, variationKeys, code, `textStyle.variations.${index}`)
      return {
        tag: requiredString(variant.tag, code, `textStyle.variations.${index}.tag`),
        value: finite(variant.value, code, `textStyle.variations.${index}.value`),
      }
    })
  }
  if (value.writingMode !== undefined) {
    if (typeof value.writingMode !== 'string' || !writingModes.has(value.writingMode)) fail(code, 'textStyle.writingMode')
    extras.writingMode = value.writingMode
  }
  if (value.leadingTrim !== undefined) {
    if (typeof value.leadingTrim !== 'string' || !leadingTrims.has(value.leadingTrim)) fail(code, 'textStyle.leadingTrim')
    extras.leadingTrim = value.leadingTrim
  }
  if (value.hangingPunctuation !== undefined)
    extras.hangingPunctuation = optionalBoolean(value.hangingPunctuation, code, 'textStyle.hangingPunctuation')
  if (value.hangingList !== undefined) extras.hangingList = optionalBoolean(value.hangingList, code, 'textStyle.hangingList')
  extras.lineHeightMode = lineHeightMode
  const face = sourceFace(doc, styleId)
  if (face) extras.sketchFontFace = face
  return { typography, extras }
}

function encodePaintStyle(
  doc: DesignDocument,
  style: DesignSystem['styles'][string],
  styleId: string,
  managed: boolean,
  code: LibraryTokenExportErrorCode,
) {
  if (!Array.isArray(style.value)) fail('style-value-invalid', 'paint.value')
  if (style.value.length > 512) fail('style-value-invalid', 'paint.value')
  const fills = style.value.map(item => encodePaint(item, managed, code))
  if (style.strokes !== undefined && (!Array.isArray(style.strokes) || style.strokes.length > 512))
    fail('style-value-invalid', 'paint.strokes')
  if (style.effects !== undefined && (!Array.isArray(style.effects) || style.effects.length > 512))
    fail('style-value-invalid', 'paint.effects')
  const strokes = (style.strokes ?? []).map(item => encodeStroke(item, managed, code))
  const effects = (style.effects ?? []).map(item => encodeEffect(item, managed, code))
  const value: Record<string, unknown> = { fills, strokes, effects }
  if (style.sketchCorners !== undefined) {
    if (!validSharedCorners(style.sketchCorners)) fail(code, 'paint.sketchCorners')
    value.corners = {
      enabled: style.sketchCorners.enabled,
      radii: [...style.sketchCorners.radii],
      style: style.sketchCorners.style,
      smoothing: style.sketchCorners.smoothing,
      prefersConcentric: style.sketchCorners.prefersConcentric,
    }
  }
  const rawFades = doc.designSystem?.sketchContainers?.sharedStyleFades
  if (rawFades !== undefined) {
    if (!isRecord(rawFades)) fail(code, 'paint.fade')
    if (Object.hasOwn(rawFades, styleId) && rawFades[styleId] !== undefined && !validSketchFade(rawFades[styleId]))
      fail(code, 'paint.fade')
  }
  const fade = readSharedStyleFade(doc, styleId)
  if (fade !== undefined) {
    if (!validSketchFade(fade)) fail(code, 'paint.fade')
    value.fade = {
      enabled: fade.enabled,
      radial: fade.radial,
      from: [...fade.from],
      to: [...fade.to],
      ellipse: fade.ellipse,
      stops: fade.stops.map(stop => ({ position: stop.position, alpha: stop.alpha })),
    }
  }
  return { type: 'com.futureox.paintStyle', value }
}

function encodeEffectStyle(
  style: DesignSystem['styles'][string],
  managed: boolean,
  code: LibraryTokenExportErrorCode,
) {
  if (!Array.isArray(style.value)) fail('style-value-invalid', 'effect.value')
  if (style.value.length > 512) fail('style-value-invalid', 'effect.value')
  const effects = style.value.map(item => encodeEffect(item, managed, code))
  const onlyShadows = style.value.length > 0 && style.value.every(item => isRecord(item) && (item.kind === 'shadow' || item.kind === 'inner-shadow'))
  if (onlyShadows) {
    return { type: 'shadow', value: effects.length === 1 ? effects[0] : effects }
  }
  return { type: 'com.futureox.effectStyle', value: { effects } }
}

function encodeGridStyle(style: DesignSystem['styles'][string], managed: boolean, code: LibraryTokenExportErrorCode) {
  if (!Array.isArray(style.value)) fail('style-value-invalid', 'grid.value')
  if (style.value.length > 512) fail('style-value-invalid', 'grid.value')
  return {
    type: 'com.futureox.gridStyle',
    value: { grids: style.value.map(item => encodeGrid(item, managed, code)) },
  }
}

function encodeStyleBindings(
  bindings: Record<string, unknown> | undefined,
  system: DesignSystem,
  target: ResolvedTarget,
  exported: ReadonlyMap<string, string[]>,
  code: LibraryTokenExportErrorCode,
  targetForVariable?: (variableId: string) => ResolvedTarget | undefined,
  includeHidden = false,
  collectionIndexForTarget?: (collectionId: string) => number | undefined,
) {
  if (bindings === undefined) return undefined
  if (!isRecord(bindings)) fail(code, 'bindings')
  const entries = Object.entries(bindings)
  if (entries.length > 64) fail(code, 'bindings')
  if (!entries.length) return undefined
  entries.sort((a, b) => stableCompare(a[0], b[0]))
  const out: Record<string, unknown> = {}
  for (const [path, variableId] of entries) {
    if (!path || path.length > 256 || /[\u0000-\u001f\u007f]/.test(path)) fail(code, path)
    if (typeof variableId !== 'string' || !variableId) fail(code, path)
    const variable = system.variables?.[variableId]
    if (!variable) fail(code, `${path} → ${variableId}`)
    const targetCollection = system.collections?.[variable.collection]
    if (!targetCollection) fail(code, `${path} → ${variableId}`)
    if (!includeHidden && (variable.hiddenFromPublishing === true || targetCollection.hiddenFromPublishing === true)) {
      continue
    }
    const parts = exported.get(variableId)
    const entry: Record<string, unknown> = {
      variableId,
      collectionId: variable.collection,
      name: variable.name,
    }
    if (parts) {
      const referenceTarget = targetForVariable?.(variableId) ?? target
      const colIndex = collectionIndexForTarget?.(referenceTarget.collectionId)
      const refPrefix = colIndex !== undefined ? `collections.${colIndex}.variables` : 'variables'
      const references: Record<string, string> = {}
      for (const mode of referenceTarget.collection.modes) references[mode] = `{${refPrefix}.${mode}.${parts.join('.')}}`
      entry.references = references
    } else {
      entry.collectionName = targetCollection.name
      entry.external = true
    }
    out[path] = entry
  }
  return Object.keys(out).length ? out : undefined
}

const styleKeys = new Set(['name', 'kind', 'value', 'strokes', 'effects', 'sketchCorners', 'bindings', 'hiddenFromPublishing'])
const styleKinds = new Set(['paint', 'text', 'effect', 'grid'])

function encodeStyles(
  doc: DesignDocument,
  system: DesignSystem,
  target: ResolvedTarget,
  entries: Array<[string, DesignSystem['styles'][string]]>,
  exported: ReadonlyMap<string, string[]>,
  ownership: StyleOwnership,
  targetForVariable?: (variableId: string) => ResolvedTarget | undefined,
  includeHidden = false,
  collectionIndexForTarget?: (collectionId: string) => number | undefined,
) {
  if (entries.length > MAX_LIBRARY_TOKEN_STYLES) fail('style-limit')
  const managed = !!doc.colorManagement
  const fidelity = ownership.fidelity
  const categories: Record<'text' | 'paint' | 'effect' | 'grid', Array<{ id: string; style: DesignSystem['styles'][string]; parts: string[]; path: string }>> = {
    text: [], paint: [], effect: [], grid: [],
  }
  for (const [styleId, style] of entries) {
    if (!isRecord(style)) fail('style-invalid', styleId)
    checkKeys(style, styleKeys, 'style-invalid', `style.${styleId}`)
    if (typeof style.kind !== 'string' || !styleKinds.has(style.kind)) fail('style-invalid', styleId)
    if (style.kind !== 'paint' && (style.strokes !== undefined || style.effects !== undefined))
      fail('style-invalid', styleId)
    if (typeof style.name !== 'string') fail('style-name-invalid', styleId)
    const parts = tokenParts(style.name, 'style-name-invalid')
    const path = parts.join('/')
    const bucket = categories[style.kind as keyof typeof categories]
    bucket.push({ id: styleId, style, parts, path })
  }
  const root: Record<string, unknown> = {}
  const counts = { text: 0, paint: 0, effect: 0, grid: 0 }
  for (const kind of ['text', 'paint', 'effect', 'grid'] as const) {
    const bucket = categories[kind]
    if (!bucket.length) continue
    bucket.sort((a, b) => stableCompare(a.path, b.path) || stableCompare(a.id, b.id))
    const group: Record<string, unknown> = {}
    const seen = new Set<string>()
    for (const item of bucket) {
      if (seen.has(item.path)) fail('style-collision', item.path)
      seen.add(item.path)
      const { style } = item
      const index = fidelity[item.id]
      if (index !== undefined && !isRecord(index)) fail('style-invalid', item.id)
      let description: string | undefined
      if (isRecord(index) && index.userDescription !== undefined) {
        if (typeof index.userDescription !== 'string' ||
            !validVariableDescription(index.userDescription.replace(/\r\n/g, '\n')))
          fail('style-invalid', item.id)
        if (index.userDescription) description = index.userDescription
      }
      let encoded: { type: string; value: unknown }
      let extraExtensions: Record<string, unknown> | undefined
      if (kind === 'text') {
        const text = encodeTextStyle(doc, item.id, style.value, managed, fidelity, 'style-value-invalid')
        encoded = { type: 'typography', value: text.typography }
        extraExtensions = { 'com.futureox.typography': text.extras }
      } else if (kind === 'paint') {
        encoded = encodePaintStyle(doc, style, item.id, managed, 'style-value-invalid')
      } else if (kind === 'effect') {
        encoded = encodeEffectStyle(style, managed, 'style-value-invalid')
      } else {
        encoded = encodeGridStyle(style, managed, 'style-value-invalid')
      }
      const token: Record<string, unknown> = { $type: encoded.type, $value: encoded.value }
      if (description) token.$description = description
      const extensions: Record<string, unknown> = {
        'com.futureox.styleId': item.id,
        'com.futureox.styleKind': kind,
      }
      if (extraExtensions) Object.assign(extensions, extraExtensions)
      const bindings = encodeStyleBindings(
        style.bindings as Record<string, unknown> | undefined,
        system,
        target,
        exported,
        'style-binding-invalid',
        targetForVariable,
        includeHidden,
        collectionIndexForTarget,
      )
      if (bindings) extensions['com.futureox.variableBindings'] = bindings
      token.$extensions = extensions
      insertToken(group, item.parts, token, 'style-collision')
      counts[kind] += 1
    }
    root[kind] = group
  }
  return { root, counts }
}

function sanitizeFilePart(value: string, fallback: string): string {
  const cleaned = value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim()
  return (cleaned || fallback).slice(0, 96)
}

/**
 * Export one collection as a deterministic, single-file library token bundle.
 *
 * Selection rules:
 * - A collection id namespaced under an installed library (`<libraryId>/...`)
 *   resolves that library's installed version (`libraries[id].version/digest`).
 *   A missing library record, version < 1, or empty digest fails closed.
 * - Any other existing collection is an unversioned document collection.
 * - A library export includes only styles owned by that library version through
 *   `sketchInstalledStyles` or the library's namespace. Document exports include
 *   only unowned local styles and exclude foreign style proxies. Styles claimed
 *   by conflicting owners fail closed.
 *
 * Shape: one DTCG-compatible JSON document with `$extensions` carrying the
 * `com.futureox.libraryTokens` manifest, `variables.<mode>.<path>` tokens, and
 * `styles.{text,paint,effect,grid}.<path>` composite tokens. Variable and style
 * roots are disjoint so style names can never collide with variable token paths.
 *
 * Stable extension types and composites:
 * - `typography`: standard typography composite (fontFamily array, fontSize /
 *   letterSpacing / paragraphSpacing / paragraphIndent px dimensions, fontWeight
 *   number, lineHeight ratio). Extra text style fields live in
 *   `$extensions['com.futureox.typography']`, including color as a DTCG color
 *   object and lineHeightPixels as a px dimension.
 * - `shadow`: shadow composite or array of composites with `color`, px
 *   offsetX/offsetY/blur/spread, and `inset: true` for inner shadows.
 * - `com.futureox.paintStyle`: `$value` holds structured `fills`, `strokes`,
 *   `effects`, optional `corners`, and optional `fade`. Paint fields stay
 *   structured (gradients use stop objects, images keep their source string);
 *   strokes map width/dash/side weights to px dimensions and dashArray.
 * - `com.futureox.effectStyle`: `$value.effects` holds structured non-shadow
 *   effects (blur parameters map radius→blur, x→offsetX, y→offsetY).
 * - `com.futureox.gridStyle`: `$value.grids` holds grid composites with gutter,
 *   margin, and sectionSize px dimensions.
 * - `com.futureox.easing`: non-cubic-bezier easing presets as `{ easing }`.
 * - Style variable bindings live in `$extensions['com.futureox.variableBindings']`
 *   with explicit `{variables.<mode>.<path>}` references for every exported
 *   mode; external bindings carry their collection and variable identity.
 */
export function exportLibraryTokens(doc: DesignDocument, collectionId?: string): LibraryTokenExportFile {
  if (collectionId === undefined) return exportDocumentTokens(doc)
  const target = resolveTarget(doc, collectionId)
  const system = doc.designSystem
  if (!system) fail('collection-missing')
  const ownership = readStyleOwnership(system)
  const entries = listExportVariables(system, collectionId, target)
  const variables = encodeVariables(doc, system, target, entries)
  const styles = encodeStyles(doc, system, target, includedStyleIds(system, target, ownership), variables.exported, ownership)
  const manifest: Record<string, unknown> = {
    format: LIBRARY_TOKEN_FORMAT,
    schemaVersion: LIBRARY_TOKEN_SCHEMA_VERSION,
    source: target.source,
    library: target.library ? {
      id: target.library.id,
      name: target.library.name,
      version: target.library.version,
      digest: target.library.digest,
    } : null,
    document: target.document ? {
      id: target.document.id,
      name: target.document.name,
      schemaVersion: target.document.schemaVersion,
    } : null,
    collection: {
      id: target.collectionId,
      name: target.collection.name,
      defaultMode: target.collection.defaultMode,
      modes: [...target.collection.modes],
      extendsCollectionId: target.collection.extendsCollectionId ?? null,
      inheritanceChain: [...target.chain],
    },
    colorSpace: doc.colorManagement?.documentSpace ?? 'srgb',
    colorManagement: doc.colorManagement ? {
      documentSpace: doc.colorManagement.documentSpace,
      referenceWhiteNits: doc.colorManagement.referenceWhiteNits,
      peakLuminanceNits: doc.colorManagement.peakLuminanceNits,
      ...(doc.colorManagement.compositingSpace !== undefined
        ? { compositingSpace: doc.colorManagement.compositingSpace }
        : {}),
    } : null,
    variables: {
      count: entries.length,
      modes: [...target.collection.modes],
    },
    styles: {
      source: target.source,
      count: styles.counts.text + styles.counts.paint + styles.counts.effect + styles.counts.grid,
      counts: {
        text: styles.counts.text,
        paint: styles.counts.paint,
        effect: styles.counts.effect,
        grid: styles.counts.grid,
      },
    },
  }
  const root: Record<string, unknown> = {
    $extensions: { [LIBRARY_TOKEN_EXTENSION]: manifest },
    variables: variables.root,
    styles: styles.root,
  }
  const json = `${JSON.stringify(root, null, 2)}\n`
  if (utf8ByteLength(json) > MAX_LIBRARY_TOKEN_BYTES) fail('output-too-large')
  const collectionPart = sanitizeFilePart(target.collection.name, 'collection')
  const fileName = target.library
    ? `${sanitizeFilePart(target.library.name, 'library')}-v${target.library.version}-${collectionPart}.tokens.json`
    : `${collectionPart}.document.tokens.json`
  return { fileName, json }
}

export function downloadLibraryTokens(file: LibraryTokenExportFile) {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) return
  const url = URL.createObjectURL(new Blob([file.json], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = file.fileName
  link.rel = 'noopener'
  document.body.append(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export type DocumentTokenExportOptions = { libraryId?: string; includeHidden?: boolean }
export type LibraryTokenCssFile = { fileName: string; css: string }

type DocumentTokenScope = {
  system: DesignSystem
  targets: ResolvedTarget[]
  library: LibraryIdentity | null
  libraryIds: string[]
  styleTarget: ResolvedTarget
  includeHidden: boolean
}

function documentIdentity(doc: DesignDocument): DocumentIdentity {
  return {
    id: typeof doc.id === 'string' ? doc.id : '',
    name: typeof doc.name === 'string' ? doc.name : '',
    schemaVersion: typeof doc.schemaVersion === 'number' ? doc.schemaVersion : 0,
  }
}

function resolveDocumentScope(doc: DesignDocument, options: DocumentTokenExportOptions): DocumentTokenScope {
  const system = doc.designSystem
  if (!system) fail('collection-missing')
  const includeHidden = options.includeHidden === true
  const libraries = system.libraries
  if (libraries !== undefined && !isRecord(libraries)) fail('library-invalid')
  const libraryKeys = Object.keys(libraries ?? {})
  for (const key of libraryKeys) {
    if (!key || /[\u0000-\u001f\u007f]/.test(key)) fail('library-invalid')
  }
  const libraryIds = libraryKeys.sort((a, b) => b.length - a.length || stableCompare(a, b))
  const collections = isRecord(system.collections) ? system.collections : {}
  const targets: ResolvedTarget[] = []
  let library: LibraryIdentity | null = null
  if (options.libraryId !== undefined) {
    if (typeof options.libraryId !== 'string' || !options.libraryId) fail('library-missing')
    if (!libraries || !Object.hasOwn(libraries, options.libraryId)) fail('library-missing')
    library = resolveLibraryIdentity(options.libraryId, libraries[options.libraryId])
    const prefix = `${library.id}/`
    for (const collectionId of Object.keys(collections).sort(stableCompare)) {
      if (!collectionId.startsWith(prefix)) continue
      const target = resolveTarget(doc, collectionId)
      if (target.source !== 'library' || target.library?.id !== library.id) fail('library-missing')
      if (!includeHidden && target.collection.hiddenFromPublishing === true) continue
      targets.push(target)
    }
  } else {
    for (const collectionId of Object.keys(collections).sort(stableCompare)) {
      let target: ResolvedTarget
      try {
        target = resolveTarget(doc, collectionId)
      } catch (error) {
        if (error instanceof LibraryTokenExportError && (
          error.code === 'library-missing' || error.code === 'library-ambiguous' ||
          error.code === 'library-invalid' || error.code === 'library-version-invalid')) continue
        throw error
      }
      if (target.source === 'document' && (includeHidden || target.collection.hiddenFromPublishing !== true)) {
        targets.push(target)
      }
    }
  }
  const source = options.libraryId !== undefined ? 'library' : 'document'
  const styleTarget: ResolvedTarget = targets[0] ?? {
    source,
    library,
    document: source === 'document' ? documentIdentity(doc) : null,
    collection: {} as VariableCollection,
    collectionId: '',
    chain: [],
    libraryIds,
  }
  return { system, targets, library, libraryIds, styleTarget, includeHidden }
}

function documentFileName(doc: DesignDocument, scope: DocumentTokenScope, extension: string) {
  if (scope.library) return `${sanitizeFilePart(scope.library.name, 'library')}-v${scope.library.version}.tokens.${extension}`
  const name = typeof doc.name === 'string' && doc.name.trim() ? doc.name : 'document'
  return `${sanitizeFilePart(name, 'document')}.document.tokens.${extension}`
}

/**
 * Export every local document collection (or every collection of one installed
 * library version) together with the matching owned local/shared styles in a
 * single deterministic DTCG-compatible JSON bundle.
 */
export function exportDocumentTokens(doc: DesignDocument, options: DocumentTokenExportOptions = {}): LibraryTokenExportFile {
  const scope = resolveDocumentScope(doc, options)
  const { system, targets, library, styleTarget, includeHidden } = scope
  const ownership = readStyleOwnership(system)
  const styleEntries = includedStyleIds(system, styleTarget, ownership, includeHidden)
  if (!targets.length && !styleEntries.length) fail('collection-missing')
  const mergedExported = new Map<string, string[]>()
  const variableTargets = new Map<string, ResolvedTarget>()
  const collectionIndexById = new Map<string, number>()
  const collectionEntries: Array<Record<string, unknown>> = []
  const manifestCollections: Array<Record<string, unknown>> = []
  let totalVariables = 0
  for (const target of targets) {
    const entries = listExportVariables(system, target.collectionId, target, includeHidden)
    const variables = encodeVariables(doc, system, target, entries, includeHidden)
    const collectionIndex = collectionEntries.length
    collectionIndexById.set(target.collectionId, collectionIndex)
    for (const [id, parts] of variables.exported) {
      const isOwner = system.variables[id]?.collection === target.collectionId
      if (isOwner || !variableTargets.has(id)) {
        mergedExported.set(id, parts)
        variableTargets.set(id, target)
      }
    }
    totalVariables += entries.length
    collectionEntries.push({
      id: target.collectionId,
      name: target.collection.name,
      defaultMode: target.collection.defaultMode,
      modes: [...target.collection.modes],
      extendsCollectionId: target.collection.extendsCollectionId ?? null,
      inheritanceChain: [...target.chain],
      variables: variables.root,
    })
    manifestCollections.push({
      id: target.collectionId,
      name: target.collection.name,
      defaultMode: target.collection.defaultMode,
      modes: [...target.collection.modes],
      extendsCollectionId: target.collection.extendsCollectionId ?? null,
      inheritanceChain: [...target.chain],
      variables: { count: entries.length, modes: [...target.collection.modes] },
    })
  }
  const styles = encodeStyles(
    doc,
    system,
    styleTarget,
    styleEntries,
    mergedExported,
    ownership,
    variableId => variableTargets.get(variableId),
    includeHidden,
    collectionId => collectionIndexById.get(collectionId),
  )
  const source = library ? 'library' : 'document'
  const manifest: Record<string, unknown> = {
    format: LIBRARY_TOKEN_FORMAT,
    schemaVersion: 2,
    scope: source,
    source,
    library: library ? {
      id: library.id,
      name: library.name,
      version: library.version,
      digest: library.digest,
    } : null,
    document: source === 'document' ? documentIdentity(doc) : null,
    colorSpace: doc.colorManagement?.documentSpace ?? 'srgb',
    colorManagement: doc.colorManagement ? {
      documentSpace: doc.colorManagement.documentSpace,
      referenceWhiteNits: doc.colorManagement.referenceWhiteNits,
      peakLuminanceNits: doc.colorManagement.peakLuminanceNits,
      ...(doc.colorManagement.compositingSpace !== undefined
        ? { compositingSpace: doc.colorManagement.compositingSpace }
        : {}),
    } : null,
    collections: manifestCollections,
    variables: {
      count: totalVariables,
      collections: targets.length,
    },
    styles: {
      source,
      count: styles.counts.text + styles.counts.paint + styles.counts.effect + styles.counts.grid,
      counts: {
        text: styles.counts.text,
        paint: styles.counts.paint,
        effect: styles.counts.effect,
        grid: styles.counts.grid,
      },
    },
  }
  const root: Record<string, unknown> = {
    $extensions: { [LIBRARY_TOKEN_EXTENSION]: manifest },
    collections: collectionEntries,
    styles: styles.root,
  }
  const json = `${JSON.stringify(root, null, 2)}\n`
  if (utf8ByteLength(json) > MAX_LIBRARY_TOKEN_BYTES) fail('output-too-large')
  return { fileName: documentFileName(doc, scope, 'json'), json }
}

const CSS_HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const CSS_UNIT_RE = /^[A-Za-z%]{1,16}$/
const CSS_NUMBER_TEXT_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/

function isCssIdentCodePoint(cp: number): boolean {
  return (
    (cp >= 0x30 && cp <= 0x39) ||
    (cp >= 0x41 && cp <= 0x5a) ||
    (cp >= 0x61 && cp <= 0x7a) ||
    cp === 0x5f ||
    cp === 0x2d ||
    cp === 0xb7 ||
    (cp >= 0xc0 && cp <= 0xd6) ||
    (cp >= 0xd8 && cp <= 0xf6) ||
    (cp >= 0xf8 && cp <= 0x37d) ||
    (cp >= 0x37f && cp <= 0x1fff) ||
    (cp >= 0x200c && cp <= 0x200d) ||
    (cp >= 0x203f && cp <= 0x2040) ||
    (cp >= 0x2070 && cp <= 0x218f) ||
    (cp >= 0x2c00 && cp <= 0x2fef) ||
    (cp >= 0x3001 && cp <= 0xd7ff) ||
    (cp >= 0xf900 && cp <= 0xfdcf) ||
    (cp >= 0xfdf0 && cp <= 0xfffd) ||
    (cp >= 0x10000 && cp <= 0x10ffff)
  )
}

function cssSegment(value: string): string {
  let out = ''
  let pendingDash = false
  for (const ch of value.normalize('NFC').trim()) {
    const cp = ch.codePointAt(0) ?? 0
    if (/[\p{L}\p{M}\p{N}_-]/u.test(ch) && isCssIdentCodePoint(cp)) {
      if (pendingDash && out.length > 0 && !out.endsWith('-') && ch !== '-') out += '-'
      pendingDash = false
      out += ch
    } else {
      pendingDash = true
    }
  }
  const normalized = out.replace(/^-+|-+$/g, '')
  return normalized || 'token'
}

function cssCommentText(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
    .replace(/(?<=\*)\/|(?<=\/)\*/g, ' $&')
    .trim()
}

function cssStringContent(value: string): string {
  let out = ''
  for (const ch of value) {
    const cp = ch.codePointAt(0) ?? 0
    if (cp === 0) {
      out += '\uFFFD'
    } else if (cp <= 0x1f || cp === 0x7f || cp === 0x2028 || cp === 0x2029) {
      out += `\\${cp.toString(16)} `
    } else if (ch === '"' || ch === '\\') {
      out += `\\${ch}`
    } else {
      out += ch
    }
  }
  return out.replace(/\/\*/g, '/\\*').replace(/\*\//g, '*\\/')
}

function cssStringLiteral(value: string): string {
  return `"${cssStringContent(value)}"`
}

function cssAttr(value: string): string {
  return cssStringContent(value)
}

function cssVariableBaseName(collectionName: string, tokenName: string, multi: boolean): string {
  const path = tokenName.split('/').map(cssSegment).join('-')
  return multi ? `--${cssSegment(collectionName)}-${path}` : `--${path}`
}

function buildCssVariableNameMap(
  targets: readonly ResolvedTarget[],
  entriesByTarget: ReadonlyMap<string, readonly ExportedVariable[]>,
  multi: boolean,
): Map<string, string> {
  const items: Array<{ key: string; base: string }> = []
  const counts = new Map<string, number>()
  for (const target of targets) {
    const entries = entriesByTarget.get(target.collectionId) ?? []
    for (const { id, variable } of entries) {
      if (!isRecord(variable) || variable.kind === undefined) continue
      const base = cssVariableBaseName(target.collection.name, variable.name, multi)
      const key = `${target.collectionId}\0${id}`
      items.push({ key, base })
      counts.set(base, (counts.get(base) ?? 0) + 1)
    }
  }
  const names = new Map<string, string>()
  const used = new Set<string>()
  for (const { key, base } of items) {
    if (counts.get(base) === 1) {
      names.set(key, base)
      used.add(base)
    }
  }
  for (const { key, base } of items) {
    if (names.has(key)) continue
    let candidate = base
    if (used.has(candidate)) {
      let suffix = 2
      while (used.has(`${base}-${suffix}`)) suffix++
      candidate = `${base}-${suffix}`
    }
    names.set(key, candidate)
    used.add(candidate)
  }
  return names
}

function cssLiteral(value: unknown, kind: string, name: string): string {
  if (kind === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e7) fail('variable-value-invalid', name)
    return String(value === 0 ? 0 : value)
  }
  if (kind === 'timing') {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1e7) fail('variable-value-invalid', name)
    return `${value === 0 ? 0 : value}ms`
  }
  if (kind === 'boolean') {
    if (typeof value !== 'boolean') fail('variable-value-invalid', name)
    return value ? 'true' : 'false'
  }
  if (kind === 'string') {
    if (typeof value !== 'string' || utf8ByteLength(value) > 100000) fail('variable-value-invalid', name)
    return cssStringLiteral(value)
  }
  if (kind === 'color') {
    if (typeof value !== 'string') fail('variable-value-invalid', name)
    const trimmed = value.trim()
    if (validColor(trimmed, true) || CSS_HEX_COLOR_RE.test(trimmed)) return trimmed
    fail('variable-value-invalid', 'color')
  }
  if (kind === 'easing') {
    if (typeof value !== 'string') fail('variable-value-invalid', name)
    const trimmed = value.trim()
    if (isPrototypeEasing(trimmed)) return trimmed
    fail('variable-value-invalid', 'easing')
  }
  fail('variable-value-invalid', name)
}

function cssTokenValue(
  system: DesignSystem,
  target: ResolvedTarget,
  id: string,
  variable: DesignSystem['variables'][string],
  mode: string,
  cssNames: ReadonlyMap<string, string>,
): string {
  const raw = effectiveRawValue(system, target.collectionId, target, id, variable, mode)
  if (raw === undefined) fail('variable-mode-missing', `${variable.name} · ${mode}`)
  if (isRecord(raw)) {
    const alias = Object.keys(raw).length === 1 && typeof raw.alias === 'string' ? raw.alias : undefined
    if (alias === undefined) fail('variable-value-invalid', variable.name)
    const aliasVariable = system.variables?.[alias]
    if (!aliasVariable) fail('variable-alias-missing', alias)
    if (aliasVariable.kind !== variable.kind) fail('variable-alias-kind-mismatch', alias)
    let resolved: unknown
    try {
      const modes = { ...system.activeModes, [target.collectionId]: mode }
      resolved = resolveVariableValue(system, alias, modes, new Set<string>([id]), target.collectionId)
    } catch {
      fail('variable-alias-invalid', alias)
    }
    const resolvedCss = cssLiteral(resolved, aliasVariable.kind, variable.name)
    const aliasName =
      cssNames.get(`${target.collectionId}\0${alias}`) ??
      cssNames.get(`${aliasVariable.collection}\0${alias}`)
    if (aliasName) return `var(${aliasName})`
    return resolvedCss
  }
  const metadata = readDtcgTokenMetadata(system, id, mode, target.collectionId)
  if (metadata && Object.is(metadata.stored, raw) && metadata.type === 'dimension' && isRecord(metadata.value)) {
    const amount = metadata.value.value
    const unit = metadata.value.unit
    if (
      ((typeof amount === 'number' && Number.isFinite(amount)) ||
        (typeof amount === 'string' && CSS_NUMBER_TEXT_RE.test(amount.trim()))) &&
      typeof unit === 'string' && CSS_UNIT_RE.test(unit)
    ) {
      const numeric = typeof amount === 'number' ? (amount === 0 ? 0 : amount) : amount.trim()
      return `${numeric}${unit}`
    }
  }
  return cssLiteral(raw, variable.kind, variable.name)
}

function buildDocumentCss(doc: DesignDocument, scope: DocumentTokenScope, header: string): LibraryTokenCssFile {
  const { system, targets, includeHidden } = scope
  const multi = targets.length > 1
  const entriesByTarget = new Map<string, ExportedVariable[]>()
  for (const target of targets) {
    entriesByTarget.set(target.collectionId, listExportVariables(system, target.collectionId, target, includeHidden))
  }
  const cssNames = buildCssVariableNameMap(targets, entriesByTarget, multi)
  const blocks: string[] = []
  const multiRootDeclarations: string[] = []
  for (const target of targets) {
    const entries = entriesByTarget.get(target.collectionId) ?? []
    const modes = [target.collection.defaultMode, ...target.collection.modes.filter(mode => mode !== target.collection.defaultMode)]
    for (const mode of modes) {
      const declarations: string[] = []
      for (const { id, variable } of entries) {
        if (!isRecord(variable) || variable.kind === undefined) fail('variable-value-invalid')
        const value = cssTokenValue(system, target, id, variable, mode, cssNames)
        const name = cssNames.get(`${target.collectionId}\0${id}`)
        if (!name) fail('variable-name-invalid', variable.name)
        declarations.push(`  ${name}: ${value};`)
      }
      if (!declarations.length) continue
      if (multi && mode === target.collection.defaultMode) {
        multiRootDeclarations.push(...declarations)
      }
      const selector = !multi && mode === target.collection.defaultMode
        ? ':root'
        : multi
          ? `[data-collection="${cssAttr(target.collection.name)}"][data-mode="${cssAttr(mode)}"]`
          : `[data-mode="${cssAttr(mode)}"]`
      blocks.push(`${selector} {\n${declarations.join('\n')}\n}`)
    }
  }
  if (multi && multiRootDeclarations.length) {
    blocks.unshift(`:root {\n${multiRootDeclarations.join('\n')}\n}`)
  }
  const css = `${header}\n\n${blocks.join('\n\n')}${blocks.length ? '\n' : ''}`
  if (utf8ByteLength(css) > MAX_LIBRARY_TOKEN_BYTES) fail('output-too-large')
  const fileName = scope.targets.length === 1
    ? scope.targets[0].library
      ? `${sanitizeFilePart(scope.targets[0].library.name, 'library')}-v${scope.targets[0].library.version}-${sanitizeFilePart(scope.targets[0].collection.name, 'collection')}.tokens.css`
      : `${sanitizeFilePart(scope.targets[0].collection.name, 'collection')}.document.tokens.css`
    : documentFileName(doc, scope, 'css')
  return { fileName, css }
}

/** Multi-mode CSS custom properties for every local document collection. */
export function exportDocumentTokensCss(doc: DesignDocument, options: DocumentTokenExportOptions = {}): LibraryTokenCssFile {
  const scope = resolveDocumentScope(doc, options)
  if (!scope.targets.length) fail('collection-missing')
  const label = scope.library ? `${cssCommentText(scope.library.name)} v${scope.library.version}` : 'document'
  return buildDocumentCss(doc, scope, `/* Futureox design tokens · ${label} */`)
}

/** One collection as multi-mode CSS custom properties. */
export function exportLibraryTokensCss(doc: DesignDocument, collectionId: string): LibraryTokenCssFile {
  const target = resolveTarget(doc, collectionId)
  const system = doc.designSystem
  if (!system) fail('collection-missing')
  const scope: DocumentTokenScope = {
    system,
    targets: [target],
    library: target.library,
    libraryIds: target.libraryIds,
    styleTarget: target,
    includeHidden: false,
  }
  const owner = target.library ? `${cssCommentText(target.library.name)} v${target.library.version}` : 'document'
  const collection = cssCommentText(target.collection.name)
  return buildDocumentCss(doc, scope, `/* Futureox design tokens · ${owner} · ${collection} */`)
}

export function downloadLibraryTokensCss(file: LibraryTokenCssFile) {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) return
  const url = URL.createObjectURL(new Blob([file.css], { type: 'text/css' }))
  const link = document.createElement('a')
  link.href = url
  link.download = file.fileName
  link.rel = 'noopener'
  document.body.append(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}
