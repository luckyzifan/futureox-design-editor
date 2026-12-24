import { resourceLimits } from './resource-budget'
import { validColor } from './color'
import { collectionInheritanceChain, listEffectiveVariablesForCollection, type DesignSystem, type VariableCodeSyntax, type VariableValue } from './design-system'
import { uid, type DesignDocument } from './model'
import { validVariableCode, validVariableDescription } from './variable-editing'
import { isPrototypeEasing } from './prototype'
import { utf8ByteLength } from './shared/encoding'

type TokenKind = 'color' | 'number' | 'boolean' | 'string' | 'timing' | 'easing'
type ModeToken = {
  name: string
  kind: TokenKind
  value: unknown
  description?: string
  codeSyntax?: VariableCodeSyntax
  scopes?: string[]
  variableId?: string
}
const unsafe = new Set(['__proto__', 'constructor', 'prototype'])

/** One collection mode as a DTCG document with Figma's mode extension. */
export function exportVariableModeTokens(doc: DesignDocument, collectionId: string, mode: string) {
  const system = doc.designSystem
  const collection = system?.collections[collectionId]
  if (!system || !collection) throw new Error('变量集合不存在')
  if (!collection.modes.includes(mode)) throw new Error('变量模式不存在')
  const root: Record<string, unknown> = {}
  const chainSet = collection.extendsCollectionId
    ? new Set(collectionInheritanceChain(system, collectionId))
    : undefined
  const entries = collection.extendsCollectionId
    ? listEffectiveVariablesForCollection(system, collectionId).map(entry => ({
        id: entry.id,
        variable: entry.variable,
        raw: entry.effectiveValues[mode],
      }))
    : Object.entries(system.variables)
        .filter(([, variable]) => variable.collection === collectionId)
        .sort((a, b) => a[1].name.localeCompare(b[1].name) || a[0].localeCompare(b[0]))
        .map(([id, variable]) => ({ id, variable, raw: variable.values[mode] }))
  for (const { id, variable, raw } of entries) {
    if (raw === undefined) continue
    const value = raw && typeof raw === 'object'
      ? referenceFor(system, raw.alias, collectionId, chainSet)
      : raw
    // Native motion variables roundtrip as DTCG duration/cubicBezier tokens
    // instead of aborting the whole mode export.
    const motion = variable.kind === 'timing' || variable.kind === 'easing'
    const dtcgType = variable.kind === 'timing' ? 'duration'
      : variable.kind === 'easing' ? 'cubicBezier'
      : variable.kind
    if (!['color', 'number', 'boolean', 'string', 'duration', 'cubicBezier'].includes(dtcgType))
      throw new Error(`变量「${variable.name}」不能写入模式文件`)
    let dtcgValue: unknown = value
    if (variable.kind === 'timing' && typeof value === 'number') dtcgValue = { value, unit: 'ms' }
    if (variable.kind === 'easing' && typeof value === 'string') dtcgValue = cubicBezierValue(value) ?? value
    const token: Record<string, unknown> = { $type: dtcgType, $value: dtcgValue }
    if (variable.description) token.$description = variable.description
    const extensions: Record<string, unknown> = { 'com.figma.variableId': id }
    if (motion) extensions['com.futureox.variableKind'] = variable.kind
    const syntax = codeSyntaxRecord(variable.codeSyntax)
    if (syntax) extensions['com.figma.codeSyntax'] = syntax
    if (variable.scopes !== undefined) extensions['com.figma.scopes'] = [...variable.scopes]
    token.$extensions = extensions
    insertToken(root, tokenParts(variable.name), token)
  }
  root.$extensions = { 'com.figma.modeName': mode }
  return { fileName: variableModeFileName(mode), json: `${JSON.stringify(root, null, 2)}\n` }
}

export function variableModeFileName(mode: string) {
  const cleaned = mode.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim() || 'mode'
  return `${cleaned}.tokens.json`
}

export function downloadVariableModeTokens(file: { fileName: string; json: string }) {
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

/** Apply one exported mode onto the selected collection. Other modes stay. */
export function importVariableModeTokens(doc: DesignDocument, collectionId: string, json: string) {
  const system = doc.designSystem
  const collection = system?.collections[collectionId]
  if (!system || !collection) throw new Error('变量集合不存在')
  let parsed: unknown
  try { parsed = JSON.parse(json.replace(/^\uFEFF/, '')) } catch { throw new Error('模式文件不是 JSON') }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('模式文件格式无效')
  const root = parsed as Record<string, unknown>
  const extensions = root.$extensions
  const fileMode = extensions && typeof extensions === 'object' && !Array.isArray(extensions)
    ? (extensions as Record<string, unknown>)['com.figma.modeName'] : undefined
  // Standard W3C DTCG / Style Dictionary files have no Figma mode extension.
  // Import into the collection's default mode, or create the named mode.
  const mode = typeof fileMode === 'string' && fileMode
    ? fileMode
    : collection.defaultMode
  if (!mode) throw new Error('变量集合没有默认模式')
  if (unsafe.has(mode)) throw new Error('变量模式名称无效')
  const tokens: ModeToken[] = []
  walkTokens(root, [], tokens)
  if (tokens.length > 4096) throw new Error('模式文件中的变量过多')
  const seen = new Set<string>()
  for (const token of tokens) {
    if (seen.has(token.name)) throw new Error(`模式文件中的变量名称「${token.name}」重复`)
    seen.add(token.name)
  }
  const addedMode = !collection.modes.includes(mode)
  if (addedMode && collection.modes.length >= resourceLimits().maxVariableModes) throw new Error('变量集合已达到当前设备的模式上限')
  if (addedMode) {
    // Importing a new mode must carry every existing variable into the new
    // column, otherwise the collection has a mode gap that fails validation.
    const oldModes = [...collection.modes]
    const sourceMode = oldModes.includes(collection.defaultMode) ? collection.defaultMode : oldModes[0]
    collection.modes.push(mode)
    for (const variable of Object.values(system.variables)) {
      if (variable.collection !== collectionId) continue
      const seed = variable.values[sourceMode]
      variable.values[mode] = typeof seed === 'object' && seed !== null ? { ...seed } : seed
    }
  }
  const reserved = new Set(Object.keys(system.variables))
  const index = variableNameIndex(system)
  const planned = tokens.map(token => {
    const existing = token.variableId && system.variables[token.variableId]?.collection === collectionId
      ? token.variableId : findByName(system, collectionId, token.name, index)
    if (existing) return { token, id: existing, created: false }
    let id = token.variableId && !reserved.has(token.variableId) ? token.variableId : ''
    if (!id) {
      do { id = uid() } while (reserved.has(id))
    }
    reserved.add(id)
    return { token, id, created: true }
  })
  for (const item of planned) {
    if (!item.created) continue
    const fallback = fallbackValue(item.token.kind)
    system.variables[item.id] = {
      name: item.token.name, collection: collectionId, kind: item.token.kind,
      values: Object.fromEntries(collection.modes.map(name => [name, fallback])),
    }
    addToNameIndex(index, item.id, system.variables[item.id])
  }
  for (const item of planned) {
    const variable = system.variables[item.id]
    if (variable.kind !== item.token.kind || variable.collection !== collectionId)
      throw new Error(`变量「${item.token.name}」的类型与模式文件不一致`)
    variable.values[mode] = tokenValue(system, collectionId, item.token, !!doc.colorManagement, index)
    if (item.token.description !== undefined) {
      if (item.token.description) variable.description = item.token.description
      else delete variable.description
    }
    if (item.token.codeSyntax) {
      if (item.token.codeSyntax.WEB || item.token.codeSyntax.ANDROID || item.token.codeSyntax.iOS)
        variable.codeSyntax = item.token.codeSyntax
      else delete variable.codeSyntax
    }
    const scopes = (item.token as { scopes?: unknown }).scopes
    if (Array.isArray(scopes) && scopes.every(scope => typeof scope === 'string'))
      variable.scopes = scopes.slice(0, 16) as typeof variable.scopes
    else if (scopes === undefined) delete variable.scopes
  }
}

function tokenParts(name: string) {
  const parts = name.split('/')
  if (!parts.length || parts.some(part => !part || unsafe.has(part) || part.startsWith('$') || part.includes('{') || part.includes('}')))
    throw new Error(`变量名称「${name}」不能作为令牌路径`)
  return parts
}

function insertToken(root: Record<string, unknown>, parts: string[], token: Record<string, unknown>) {
  let cursor = root
  for (let index = 0; index < parts.length - 1; index++) {
    const key = parts[index]
    const next = Object.hasOwn(cursor, key) ? cursor[key] : undefined
    if (next === undefined) {
      const child: Record<string, unknown> = Object.create(null)
      Object.defineProperty(cursor, key, { value: child, enumerable: true, writable: true, configurable: true })
      cursor = child
      continue
    }
    if (!next || typeof next !== 'object' || Array.isArray(next) ||
        Object.hasOwn(next, '$value') || Object.hasOwn(next, '$type'))
      throw new Error(`变量名称「${parts.join('/')}」与分组冲突`)
    cursor = next as Record<string, unknown>
  }
  const leaf = parts[parts.length - 1]
  if (Object.hasOwn(cursor, leaf)) throw new Error(`变量名称「${parts.join('/')}」重复或与分组冲突`)
  Object.defineProperty(cursor, leaf, { value: token, enumerable: true, writable: true, configurable: true })
}

function referenceFor(system: DesignSystem, id: string, collectionId: string, chainSet?: ReadonlySet<string>) {
  const target = system.variables[id]
  if (!target) throw new Error('别名目标不存在')
  const path = tokenParts(target.name).join('.')
  if (target.collection === collectionId || chainSet?.has(target.collection)) return `{${path}}`
  const collection = system.collections[target.collection]?.name
  if (!collection || /[.{}$]/.test(collection)) throw new Error(`变量「${target.name}」的集合名称不能写入别名`)
  return `{${collection}.${path}}`
}

function codeSyntaxRecord(syntax: VariableCodeSyntax | undefined) {
  if (!syntax) return
  const record: Record<string, string> = {}
  if (syntax.WEB) record.WEB = syntax.WEB
  if (syntax.ANDROID) record.ANDROID = syntax.ANDROID
  if (syntax.iOS) record.iOS = syntax.iOS
  return Object.keys(record).length ? record : undefined
}

function cubicBezierValue(value: string) {
  const match = /^cubic-bezier\(\s*([-+0-9.eE]+)\s*,\s*([-+0-9.eE]+)\s*,\s*([-+0-9.eE]+)\s*,\s*([-+0-9.eE]+)\s*\)$/.exec(value.trim())
  if (!match) return
  const points = match.slice(1).map(Number)
  if (!points.every(Number.isFinite) || points[0] < 0 || points[0] > 1 || points[2] < 0 || points[2] > 1) return
  return points
}

/** DTCG standard token types mapped onto the document's variable kinds. */
function dtcgTokenKind(type: unknown): { kind: ModeToken['kind']; native?: 'timing' | 'easing' } | null {
  if (type === 'color') return { kind: 'color' }
  if (type === 'number' || type === 'fontWeight') return { kind: 'number' }
  if (type === 'boolean') return { kind: 'boolean' }
  if (type === 'string' || type === 'fontFamily' || type === 'dimension') return { kind: 'string' }
  if (type === 'duration') return { kind: 'number' }
  if (type === 'cubicBezier') return { kind: 'string' }
  if (type === 'shadow' || type === 'border' || type === 'strokeStyle' || type === 'transition') return { kind: 'string' }
  return null
}

function normalizeDtcgValue(type: unknown, value: unknown): unknown {
  if (type === 'duration') {
    if (typeof value === 'number') return value
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const entry = value as Record<string, unknown>
      const amount = Number(entry.value)
      if (!Number.isFinite(amount)) return value
      return entry.unit === 's' ? amount * 1000 : amount
    }
  }
  if (type === 'cubicBezier' && Array.isArray(value) && value.length === 4 && value.every(item => typeof item === 'number'))
    return `cubic-bezier(${value.join(', ')})`
  if (type === 'dimension' && value && typeof value === 'object' && !Array.isArray(value)) {
    const entry = value as Record<string, unknown>
    if (entry.value !== undefined && typeof entry.unit === 'string') return `${entry.value}${entry.unit}`
  }
  if (type === 'fontFamily' && Array.isArray(value)) return value.map(String).join(', ')
  if ((type === 'shadow' || type === 'border' || type === 'strokeStyle' || type === 'transition') && typeof value === 'object')
    return JSON.stringify(value)
  return value
}

function walkTokens(node: unknown, prefix: string[], out: ModeToken[], inheritedKind?: { kind: ModeToken['kind']; native?: 'timing' | 'easing' }, depth = 0) {
  if (depth > 64) throw new Error('模式文件嵌套层级过深')
  if (!node || typeof node !== 'object' || Array.isArray(node)) throw new Error('模式文件格式无效')
  const record = node as Record<string, unknown>
  // W3C DTCG §5.2: a group-level `$type` is inherited by descendant tokens.
  const declared = record.$type
  let groupKind = inheritedKind
  if (declared !== undefined) {
    const mapped = dtcgTokenKind(declared)
    if (!mapped) throw new Error('模式文件包含不支持的变量类型')
    groupKind = mapped
  }
  if ('$value' in record) {
    if (!prefix.length) throw new Error('模式文件格式无效')
    if (!groupKind) throw new Error('模式文件中的变量缺少类型')
    const extensions = record.$extensions
    let nativeKind: 'timing' | 'easing' | undefined
    if (extensions !== undefined) {
      if (!extensions || typeof extensions !== 'object' || Array.isArray(extensions)) throw new Error('模式文件格式无效')
      const extra = extensions as Record<string, unknown>
      if (extra['com.futureox.variableKind'] === 'timing' || extra['com.futureox.variableKind'] === 'easing')
        nativeKind = extra['com.futureox.variableKind'] as 'timing' | 'easing'
    }
    const kind = nativeKind ?? groupKind.native ?? groupKind.kind
    if (kind !== 'color' && kind !== 'number' && kind !== 'boolean' && kind !== 'string' && kind !== 'timing' && kind !== 'easing')
      throw new Error('模式文件包含不支持的变量类型')
    let value = normalizeDtcgValue(declared, record.$value)
    if (nativeKind === 'easing' && typeof value === 'string' && !cubicBezierValue(value)) {
      // Preserve an authored easing string verbatim.
    }
    const token: ModeToken = { name: prefix.join('/'), kind: kind as ModeToken['kind'], value }
    if ('$description' in record) {
      if (typeof record.$description !== 'string' || !validVariableDescription(record.$description.replace(/\r\n/g, '\n')))
        throw new Error('变量描述无效')
      token.description = record.$description.replace(/\r\n/g, '\n')
    }
    if (extensions !== undefined) {
      const extra = extensions as Record<string, unknown>
      const variableId = safeId(extra['com.figma.variableId'])
      if (variableId) token.variableId = variableId
      if ('com.figma.codeSyntax' in extra) token.codeSyntax = readCodeSyntax(extra['com.figma.codeSyntax'])
      const scopes = extra['com.figma.scopes']
      if (Array.isArray(scopes) && scopes.every(scope => typeof scope === 'string'))
        token.scopes = scopes.slice(0, 16) as string[]
    }
    out.push(token)
    return
  }
  if ('value' in record && 'type' in record) {
    // Tokens Studio / Style Dictionary `{ value, type }` leaf form.
    if (!prefix.length) throw new Error('模式文件格式无效')
    const mapped = dtcgTokenKind(record.type)
    if (!mapped) throw new Error('模式文件包含不支持的变量类型')
    const token: ModeToken = { name: prefix.join('/'), kind: mapped.kind, value: normalizeDtcgValue(record.type, record.value) }
    if (typeof record.description === 'string') token.description = record.description.replace(/\r\n/g, '\n')
    out.push(token)
    return
  }
  for (const [key, child] of Object.entries(record)) {
    if (key.startsWith('$')) {
      // A group's `$root` default token takes the group's own name.
      if (key === '$root' && prefix.length) walkTokens(child, prefix, out, groupKind, depth + 1)
      continue
    }
    if (!key || key.includes('{') || key.includes('}')) throw new Error('模式文件格式无效')
    walkTokens(child, [...prefix, key], out, groupKind, depth + 1)
  }
}

function readCodeSyntax(value: unknown): VariableCodeSyntax {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('变量代码名无效')
  const source = value as Record<string, unknown>
  const syntax: VariableCodeSyntax = {}
  for (const platform of ['WEB', 'ANDROID', 'iOS'] as const) {
    if (!(platform in source)) continue
    if (typeof source[platform] !== 'string' || !validVariableCode(source[platform])) throw new Error('变量代码名无效')
    if (source[platform]) syntax[platform] = source[platform]
  }
  return syntax
}

function safeId(value: unknown) {
  if (typeof value !== 'string' || !value || value.length > 128 || unsafe.has(value) || /[\u0000-\u001f\u007f]/.test(value)) return
  return value
}

/** collectionId -> variable name -> ids in `Object.entries` order, so `hits[0]`
 * matches the linear scan it replaces. Dotted paths and collection names are
 * indexed lazily on first lookup so a mode without aliases never validates
 * unrelated variable names. */
type VariableNameIndex = {
  names: Map<string, Map<string, string[]>>
  dotted: Map<string, Map<string, string[]>>
  collections?: Map<string, string>
}

function addToNameIndex(index: VariableNameIndex, id: string, variable: DesignSystem['variables'][string]) {
  let names = index.names.get(variable.collection)
  if (!names) index.names.set(variable.collection, (names = new Map()))
  const ids = names.get(variable.name)
  if (ids) ids.push(id)
  else names.set(variable.name, [id])
  const paths = index.dotted.get(variable.collection)
  if (paths) addDottedId(paths, tokenParts(variable.name).join('.'), id)
}

function addDottedId(paths: Map<string, string[]>, path: string, id: string) {
  const ids = paths.get(path)
  if (ids) ids.push(id)
  else paths.set(path, [id])
}

function variableNameIndex(system: DesignSystem): VariableNameIndex {
  const index: VariableNameIndex = { names: new Map(), dotted: new Map() }
  for (const [id, variable] of Object.entries(system.variables)) addToNameIndex(index, id, variable)
  return index
}

function findByName(system: DesignSystem, collectionId: string, name: string, index?: VariableNameIndex) {
  const hits = index
    ? index.names.get(collectionId)?.get(name) ?? []
    : Object.entries(system.variables)
      .filter(([, variable]) => variable.collection === collectionId && variable.name === name)
      .map(([id]) => id)
  if (hits.length > 1) throw new Error(`集合内有多个名为「${name}」的变量`)
  return hits[0]
}

function fallbackValue(kind: TokenKind): VariableValue {
  if (kind === 'boolean') return false
  if (kind === 'number' || kind === 'timing') return 0
  if (kind === 'easing') return 'ease-in'
  if (kind === 'color') return '#000000'
  return ''
}

function aliasBody(value: unknown) {
  if (typeof value !== 'string' || value.length < 3 || !value.startsWith('{') || !value.endsWith('}')) return
  const body = value.slice(1, -1)
  if (!body || /[{}]/.test(body)) return
  return body
}

function tokenValue(system: DesignSystem, collectionId: string, token: ModeToken, managed = false, index?: VariableNameIndex): VariableValue {
  const body = aliasBody(token.value)
  if (body) {
    const target = resolveAlias(system, collectionId, body, index)
    if (target) {
      if (system.variables[target]?.kind !== token.kind) throw new Error(`别名「${token.name}」的类型不一致`)
      return { alias: target }
    }
    if (token.kind !== 'string') throw new Error(`找不到别名目标 {${body}}`)
  }
  if (token.kind === 'number' && typeof token.value === 'number' && Number.isFinite(token.value) && Math.abs(token.value) <= 1e7) return token.value
  if (token.kind === 'boolean' && typeof token.value === 'boolean') return token.value
  if (token.kind === 'timing' && typeof token.value === 'number' && Number.isFinite(token.value) && token.value >= 0 && token.value <= 600000) return token.value
  if (token.kind === 'easing' && typeof token.value === 'string') {
    const easing = token.value.trim()
    if (isPrototypeEasing(easing) && !['gentle-spring', 'custom-spring'].includes(easing)) return easing
  }
  if (token.kind === 'color') {
    const color = dtcgColor(token.value) ?? token.value
    if (typeof color === 'string' && validColor(color, !!managed)) return color
  }
  if (token.kind === 'string' && typeof token.value === 'string' && utf8ByteLength(token.value) <= 100000) return token.value
  throw new Error(`变量「${token.name}」的值无效`)
}

/** Reverse `tokenParts(name).join('.')`. Blind dot→slash replacement broke
 * authored names that already contain a decimal point (`spacing/0.5`). */
function findDotted(system: DesignSystem, collectionId: string, body: string, index?: VariableNameIndex) {
  if (index) {
    let paths = index.dotted.get(collectionId)
    if (!paths) {
      paths = new Map()
      for (const [id, variable] of Object.entries(system.variables)) {
        if (variable.collection !== collectionId) continue
        addDottedId(paths, tokenParts(variable.name).join('.'), id)
      }
      index.dotted.set(collectionId, paths)
    }
    const hits = paths.get(body) ?? []
    if (hits.length > 1) throw new Error(`集合内有多个令牌路径为「${body}」的变量`)
    return hits[0]
  }
  const hits = Object.entries(system.variables)
    .filter(([, variable]) => variable.collection === collectionId && tokenParts(variable.name).join('.') === body)
    .map(([id]) => id)
  if (hits.length > 1) throw new Error(`集合内有多个令牌路径为「${body}」的变量`)
  return hits[0]
}

function collectionIdByName(system: DesignSystem, name: string, index: VariableNameIndex) {
  if (!index.collections) {
    const collections = new Map<string, string>()
    for (const [id, value] of Object.entries(system.collections)) {
      if (!collections.has(value.name)) collections.set(value.name, id)
    }
    index.collections = collections
  }
  return index.collections.get(name)
}

function resolveAlias(system: DesignSystem, collectionId: string, body: string, index?: VariableNameIndex) {
  const direct = findByName(system, collectionId, body, index) || findDotted(system, collectionId, body, index)
  if (direct) return direct
  const dot = body.indexOf('.')
  if (dot <= 0) return
  const collectionName = body.slice(0, dot)
  const rest = body.slice(dot + 1)
  const collection = index
    ? collectionIdByName(system, collectionName, index)
    : Object.entries(system.collections).find(([, value]) => value.name === collectionName)?.[0]
  if (!collection) return
  return findByName(system, collection, rest, index) || findDotted(system, collection, rest, index)
}

/** W3C DTCG 2025.10 and Figma 126 native color values. */
function dtcgColor(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const record = value as Record<string, unknown>
  if (typeof record.hex === 'string' && /^#[0-9a-f]{6,8}$/i.test(record.hex)) return record.hex
  const components = Array.isArray(record.components) ? record.components : undefined
  if (!components || components.length !== 3) return
  const channel = (item: unknown): number | undefined => {
    if (typeof item === 'number' && Number.isFinite(item)) return item
    if (item && typeof item === 'object' && typeof (item as { value?: unknown }).value === 'number')
      return (item as { value: number }).value
    return undefined
  }
  const rgb = components.map(channel)
  if (rgb.some(item => item === undefined)) return
  const alpha = typeof record.alpha === 'number' && Number.isFinite(record.alpha) ? Math.max(0, Math.min(1, record.alpha)) : 1
  const space = String(record.colorSpace || 'srgb').toLowerCase()
  if (space === 'display-p3' || space === 'p3')
    return `color(display-p3 ${rgb.map(item => Math.round(item! * 1e6) / 1e6).join(' ')} / ${Math.round(alpha * 1e6) / 1e6})`
  if (space !== 'srgb' && space !== 'rgb') return
  const hex = rgb.map(item => Math.round(Math.max(0, Math.min(1, item!)) * 255).toString(16).padStart(2, '0')).join('')
  return alpha === 1 ? `#${hex}` : `#${hex}${Math.round(alpha * 255).toString(16).padStart(2, '0')}`
}
