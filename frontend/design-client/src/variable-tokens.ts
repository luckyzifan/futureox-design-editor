import { resourceLimits } from './resource-budget'
import { colorSpaceName, colorSpaces, defaultColorSettings, validColor } from './color'
import { convertEncoded } from './color-field'
import {
  collectionInheritanceChain,
  listEffectiveVariablesForCollection,
  validateCollectionInheritance,
  type DesignSystem,
  type VariableCodeSyntax,
  type VariableValue,
} from './design-system'
import { defaultTextStyle, effect, paint, stroke, uid, type DesignDocument, type Effect, type Stroke } from './model'
import { cloneValue } from './draft'
import { scopesForKind, validVariableCode, validVariableDescription } from './variable-editing'
import { isPrototypeEasing } from './prototype'
import { utf8ByteLength } from './shared/encoding'

type TokenKind = 'color' | 'number' | 'boolean' | 'string' | 'timing' | 'easing'
type StoredDtcgToken = { type: string; value: unknown; stored: unknown }
type ModeToken = {
  name: string
  kind: TokenKind
  value: unknown
  description?: string
  codeSyntax?: VariableCodeSyntax
  scopes?: string[] | 'all'
  variableId?: string
  metadata?: { type: string; value: unknown }
}
type StyleToken = {
  name: string
  type: 'typography' | 'shadow' | 'border'
  value: unknown
  description?: string
  styleId?: string
}
export type ImportVariableModeOptions = {
  /** Default fails closed with an explicit gamut hint. `enable-document`
   * switches the document to Display P3 color management first, while
   * `convert-to-srgb` performs an explicit bounded conversion. */
  displayP3?: 'error' | 'enable-document' | 'convert-to-srgb'
}
const unsafe = new Set(['__proto__', 'constructor', 'prototype'])
const unsafeIds = new Set([...unsafe, ...Object.getOwnPropertyNames(Object.prototype)])
const hasControlChars = (value: string) => /[\u0000-\u001f\u007f]/.test(value)
const DTCG_TOKEN_METADATA_KEY = 'com.futureox.dtcgTokens'
const DTCG_COLLECTION_TOKEN_METADATA_KEY = 'com.futureox.dtcgCollectionTokens'
const supportedDtcgTypes = new Set([
  'color', 'number', 'boolean', 'string', 'duration', 'cubicBezier', 'dimension',
  'fontFamily', 'fontWeight', 'strokeStyle', 'transition', 'gradient',
  'typography', 'shadow', 'border',
])

type StoredDtcgTable = Record<string, Record<string, StoredDtcgToken>>
type StoredDtcgCollectionTable = Record<string, StoredDtcgTable>
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const cloneJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const sameStoredDtcgToken = (a: StoredDtcgToken | undefined, b: StoredDtcgToken | undefined): boolean =>
  a === b || (!!a && !!b && a.type === b.type && Object.is(a.stored, b.stored) && JSON.stringify(a.value) === JSON.stringify(b.value))

function parseStoredDtcgEntry(entry: unknown): StoredDtcgToken | undefined {
  if (!isRecord(entry)) return
  if (typeof entry.type !== 'string' || !entry.type || !Object.hasOwn(entry, 'value') || !Object.hasOwn(entry, 'stored')) return
  return { type: entry.type, value: entry.value, stored: entry.stored }
}

function readBaseDtcgTokenMetadata(system: DesignSystem | undefined, variableId: string, mode: string): StoredDtcgToken | undefined {
  const rawTable = system?.sketchContainers?.[DTCG_TOKEN_METADATA_KEY]
  if (!isRecord(rawTable) || !Object.hasOwn(rawTable, variableId)) return
  const byVariable = rawTable[variableId]
  if (!isRecord(byVariable) || !Object.hasOwn(byVariable, mode)) return
  return parseStoredDtcgEntry(byVariable[mode])
}

function readCollectionDtcgTokenMetadata(
  system: DesignSystem | undefined,
  collectionId: string,
  variableId: string,
  mode: string,
): StoredDtcgToken | undefined {
  const rawTable = system?.sketchContainers?.[DTCG_COLLECTION_TOKEN_METADATA_KEY]
  if (!isRecord(rawTable) || !Object.hasOwn(rawTable, collectionId)) return
  const byCollection = rawTable[collectionId]
  if (!isRecord(byCollection) || !Object.hasOwn(byCollection, variableId)) return
  const byVariable = byCollection[variableId]
  if (!isRecord(byVariable) || !Object.hasOwn(byVariable, mode)) return
  return parseStoredDtcgEntry(byVariable[mode])
}

export function readDtcgTokenMetadata(
  system: DesignSystem | undefined,
  variableId: string,
  mode: string,
  collectionId?: string,
): StoredDtcgToken | undefined {
  if (!system) return
  if (collectionId === undefined) return readBaseDtcgTokenMetadata(system, variableId, mode)
  const variable = Object.hasOwn(system.variables, variableId) ? system.variables[variableId] : undefined
  if (!variable || variable.collection === collectionId || !Object.hasOwn(system.collections, collectionId)) {
    return readBaseDtcgTokenMetadata(system, variableId, mode)
  }
  let chain: string[]
  try {
    chain = collectionInheritanceChain(system, collectionId)
  } catch {
    return readBaseDtcgTokenMetadata(system, variableId, mode)
  }
  for (let step = 0; step < chain.length; step++) {
    const cid = chain[step]
    const col = Object.hasOwn(system.collections, cid) ? system.collections[cid] : undefined
    if (!col) continue
    const lookupMode = step === 0
      ? mode
      : col.modes.includes(mode) ? mode : col.defaultMode
    if (variable.collection === cid) {
      return readBaseDtcgTokenMetadata(system, variableId, lookupMode)
    }
    const colMeta = readCollectionDtcgTokenMetadata(system, cid, variableId, lookupMode)
    if (colMeta !== undefined) return colMeta
    const overrides = col.overrides
    if (overrides && Object.hasOwn(overrides, variableId) && Object.hasOwn(overrides[variableId], lookupMode)) {
      return undefined
    }
  }
  return undefined
}

export function writeDtcgTokenMetadata(
  system: DesignSystem,
  variableId: string,
  mode: string,
  entry: StoredDtcgToken | undefined,
  collectionId?: string,
) {
  const assign = (target: Record<string, unknown>, key: string, value: unknown) => {
    if (unsafe.has(key)) throw new Error('令牌元数据无效')
    target[key] = value
  }
  const variable = Object.hasOwn(system.variables, variableId) ? system.variables[variableId] : undefined
  if (collectionId !== undefined && variable && variable.collection !== collectionId) {
    const rawTable = system.sketchContainers?.[DTCG_COLLECTION_TOKEN_METADATA_KEY]
    if (rawTable !== undefined && !isRecord(rawTable)) throw new Error('令牌元数据无效')
    if (entry === undefined) {
      if (!isRecord(rawTable) || !Object.hasOwn(rawTable, collectionId)) return
      const byCollection = rawTable[collectionId]
      if (!isRecord(byCollection)) throw new Error('令牌元数据无效')
      if (!Object.hasOwn(byCollection, variableId)) return
      const byVariable = byCollection[variableId]
      if (!isRecord(byVariable)) throw new Error('令牌元数据无效')
      if (!Object.hasOwn(byVariable, mode)) return
      delete byVariable[mode]
      if (!Object.keys(byVariable).length) delete byCollection[variableId]
      if (!Object.keys(byCollection).length) delete rawTable[collectionId]
      if (!Object.keys(rawTable).length) {
        const containers = system.sketchContainers
        if (!containers) return
        delete containers[DTCG_COLLECTION_TOKEN_METADATA_KEY]
        if (!Object.keys(containers).length) delete system.sketchContainers
      }
      return
    }
    const existing = readCollectionDtcgTokenMetadata(system, collectionId, variableId, mode)
    if (sameStoredDtcgToken(existing, entry)) return
    const containers = system.sketchContainers ??= {}
    const table: StoredDtcgCollectionTable = isRecord(rawTable) ? rawTable as StoredDtcgCollectionTable : {}
    let byCollection: StoredDtcgTable | undefined = Object.hasOwn(table, collectionId) ? table[collectionId] : undefined
    if (byCollection !== undefined && !isRecord(byCollection)) throw new Error('令牌元数据无效')
    if (!byCollection) {
      byCollection = Object.create(null) as StoredDtcgTable
      assign(table, collectionId, byCollection)
    }
    let byVariable: Record<string, StoredDtcgToken> | undefined = Object.hasOwn(byCollection, variableId) ? byCollection[variableId] : undefined
    if (byVariable !== undefined && !isRecord(byVariable)) throw new Error('令牌元数据无效')
    if (!byVariable) {
      byVariable = Object.create(null) as Record<string, StoredDtcgToken>
      assign(byCollection, variableId, byVariable)
    }
    assign(byVariable, mode, entry)
    containers[DTCG_COLLECTION_TOKEN_METADATA_KEY] = table
    return
  }
  const rawTable = system.sketchContainers?.[DTCG_TOKEN_METADATA_KEY]
  if (rawTable !== undefined && !isRecord(rawTable)) throw new Error('令牌元数据无效')
  if (entry === undefined) {
    if (!isRecord(rawTable) || !Object.hasOwn(rawTable, variableId)) return
    const byVariable = rawTable[variableId]
    if (!isRecord(byVariable)) throw new Error('令牌元数据无效')
    if (!Object.hasOwn(byVariable, mode)) return
    delete byVariable[mode]
    if (!Object.keys(byVariable).length) delete rawTable[variableId]
    if (!Object.keys(rawTable).length) {
      const containers = system.sketchContainers
      if (!containers) return
      delete containers[DTCG_TOKEN_METADATA_KEY]
      if (!Object.keys(containers).length) delete system.sketchContainers
    }
    return
  }
  const existing = readBaseDtcgTokenMetadata(system, variableId, mode)
  if (sameStoredDtcgToken(existing, entry)) return
  const containers = system.sketchContainers ??= {}
  const table: StoredDtcgTable = isRecord(rawTable) ? rawTable as StoredDtcgTable : {}
  let byVariable: Record<string, StoredDtcgToken> | undefined = Object.hasOwn(table, variableId) ? table[variableId] : undefined
  if (byVariable !== undefined && !isRecord(byVariable)) throw new Error('令牌元数据无效')
  if (!byVariable) {
    byVariable = Object.create(null) as Record<string, StoredDtcgToken>
    assign(table, variableId, byVariable)
  }
  assign(byVariable, mode, entry)
  containers[DTCG_TOKEN_METADATA_KEY] = table
}

/** One collection mode as a DTCG document with Figma's mode extension. */
export function exportVariableModeTokens(doc: DesignDocument, collectionId: string, mode: string) {
  const system = doc.designSystem
  const collection = system && Object.hasOwn(system.collections, collectionId) ? system.collections[collectionId] : undefined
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
    const metadata = !(raw && typeof raw === 'object')
      ? readDtcgTokenMetadata(system, id, mode, collectionId)
      : undefined
    const metadataApplied = metadata && Object.is(metadata.stored, raw) && supportedDtcgTypes.has(metadata.type)
      ? metadata
      : undefined
    // Native motion variables roundtrip as DTCG duration/cubicBezier tokens
    // instead of aborting the whole mode export.
    const motion = variable.kind === 'timing' || variable.kind === 'easing'
    const dtcgType = metadataApplied ? metadataApplied.type
      : variable.kind === 'timing' ? 'duration'
        : variable.kind === 'easing' ? 'cubicBezier'
          : variable.kind
    if (!metadataApplied && !['color', 'number', 'boolean', 'string', 'duration', 'cubicBezier'].includes(dtcgType))
      throw new Error(`变量「${variable.name}」不能写入模式文件`)
    let dtcgValue: unknown = metadataApplied ? cloneJson(metadataApplied.value) : value
    if (!metadataApplied && variable.kind === 'timing' && typeof value === 'number') dtcgValue = { value, unit: 'ms' }
    if (!metadataApplied && variable.kind === 'easing' && typeof value === 'string') dtcgValue = cubicBezierValue(value) ?? value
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
export function importVariableModeTokens(
  doc: DesignDocument,
  collectionId: string,
  json: string,
  options: ImportVariableModeOptions = {},
) {
  const system = doc.designSystem
  const collection = system && Object.hasOwn(system.collections, collectionId) ? system.collections[collectionId] : undefined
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
  if (unsafe.has(mode) || hasControlChars(mode)) throw new Error('变量模式名称无效')
  const tokens: ModeToken[] = []
  const styleTokens: StyleToken[] = []
  walkTokens(root, [], tokens, styleTokens)
  if (tokens.length + styleTokens.length > 4096) throw new Error('模式文件中的变量过多')
  const seen = new Set<string>()
  for (const token of tokens) {
    if (seen.has(token.name)) throw new Error(`模式文件中的变量名称「${token.name}」重复`)
    seen.add(token.name)
  }
  const seenStyles = new Set<string>()
  for (const token of styleTokens) {
    if (seenStyles.has(token.name)) throw new Error(`模式文件中的变量名称「${token.name}」重复`)
    seenStyles.add(token.name)
  }
  const snapshot = {
    collections: cloneValue(system.collections),
    variables: cloneValue(system.variables),
    styles: cloneValue(system.styles),
    fontSources: cloneValue(system.fontSources),
    sketchContainers: cloneValue(system.sketchContainers),
    colorManagement: cloneValue(doc.colorManagement),
    schemaVersion: doc.schemaVersion,
    rasterProfile: doc.rasterProfile,
  }
  const restore = () => {
    system.collections = snapshot.collections
    system.variables = snapshot.variables
    system.styles = snapshot.styles
    if (snapshot.fontSources === undefined) delete system.fontSources
    else system.fontSources = snapshot.fontSources
    if (snapshot.sketchContainers === undefined) delete system.sketchContainers
    else system.sketchContainers = snapshot.sketchContainers
    if (snapshot.colorManagement === undefined) delete doc.colorManagement
    else doc.colorManagement = snapshot.colorManagement
    doc.schemaVersion = snapshot.schemaVersion
    if (snapshot.rasterProfile === undefined) delete doc.rasterProfile
    else doc.rasterProfile = snapshot.rasterProfile
  }
  try {
    const plannedStyles = planImportedStyles(doc, system, styleTokens, options)
    const addedMode = !collection.modes.includes(mode)
    if (addedMode) {
      const limit = resourceLimits().maxVariableModes
      if (collection.modes.length >= limit) throw new Error('变量集合已达到当前设备的模式上限')
      const descendants = collectionSubtreeIds(system, collectionId).slice(1)
      for (const childId of descendants) {
        const child = Object.hasOwn(system.collections, childId) ? system.collections[childId] : undefined
        if (child && !child.modes.includes(mode) && child.modes.length >= limit) {
          throw new Error('变量集合已达到当前设备的模式上限')
        }
      }
      // Importing a new mode must carry every existing variable, override, and
      // extending child collection into the new column, mirroring addVariableMode
      // so descendants stay in sync and prior overrides never silently drop (#7347).
      const rootOldModes = [...collection.modes]
      const rootSourceMode = rootOldModes.includes(collection.defaultMode) ? collection.defaultMode : rootOldModes[0]
      const seedCollectionMode = (targetId: string, preferredSourceMode: string) => {
        const target = Object.hasOwn(system.collections, targetId) ? system.collections[targetId] : undefined
        if (!target || target.modes.includes(mode)) return
        const oldModes = [...target.modes]
        const sourceMode = oldModes.includes(preferredSourceMode)
          ? preferredSourceMode
          : oldModes.includes(target.defaultMode)
            ? target.defaultMode
            : oldModes[0]
        target.modes.push(mode)
        for (const [variableId, variable] of Object.entries(system.variables)) {
          if (variable.collection !== targetId) continue
          const seed = variable.values[sourceMode]
          variable.values[mode] = typeof seed === 'object' && seed !== null ? { ...seed } : seed
          const sourceMetadata = readBaseDtcgTokenMetadata(system, variableId, sourceMode)
          if (sourceMetadata) {
            writeDtcgTokenMetadata(system, variableId, mode, {
              type: sourceMetadata.type,
              value: cloneJson(sourceMetadata.value),
              stored: sourceMetadata.stored,
            })
          }
        }
        if (target.overrides) {
          for (const [variableId, modeMap] of Object.entries(target.overrides)) {
            if (!modeMap || typeof modeMap !== 'object' || !Object.hasOwn(modeMap, sourceMode)) continue
            const seed = modeMap[sourceMode]
            modeMap[mode] = typeof seed === 'object' && seed !== null ? { ...seed } : seed
            const sourceColMeta = readCollectionDtcgTokenMetadata(system, targetId, variableId, sourceMode)
            if (sourceColMeta) {
              writeDtcgTokenMetadata(
                system,
                variableId,
                mode,
                {
                  type: sourceColMeta.type,
                  value: cloneJson(sourceColMeta.value),
                  stored: sourceColMeta.stored,
                },
                targetId,
              )
            }
          }
        }
      }
      seedCollectionMode(collectionId, rootSourceMode)
      for (const childId of descendants) {
        seedCollectionMode(childId, rootSourceMode)
      }
    }
    const reserved = new Set(Object.keys(system.variables))
    const index = variableNameIndex(system)
    const ancestorChain = collection.extendsCollectionId
      ? collectionInheritanceChain(system, collectionId).slice(1)
      : []
    const ancestorSet = new Set(ancestorChain)
    const findInheritedByName = (name: string): string | undefined => {
      for (const ancestorId of ancestorChain) {
        const hit = findByName(system, ancestorId, name, index)
        if (hit) return hit
      }
      return undefined
    }
    const planned = tokens.map(token => {
      const existingLocal = token.variableId && Object.hasOwn(system.variables, token.variableId) && system.variables[token.variableId]?.collection === collectionId
        ? token.variableId : findByName(system, collectionId, token.name, index)
      if (existingLocal) return { token, id: existingLocal, created: false, inherited: false }
      if (ancestorChain.length) {
        const existingInherited = token.variableId && Object.hasOwn(system.variables, token.variableId) &&
          ancestorSet.has(system.variables[token.variableId].collection)
          ? token.variableId
          : findInheritedByName(token.name)
        if (existingInherited) return { token, id: existingInherited, created: false, inherited: true }
      }
      let id = token.variableId && !reserved.has(token.variableId) ? token.variableId : ''
      if (!id) {
        do { id = uid() } while (reserved.has(id) || unsafeIds.has(id))
      }
      reserved.add(id)
      return { token, id, created: true, inherited: false }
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
    let updatedOverrides = false
    for (const item of planned) {
      const variable = system.variables[item.id]
      if (item.inherited) {
        if (variable.kind !== item.token.kind)
          throw new Error(`变量「${item.token.name}」的类型与模式文件不一致`)
        const nextValue = tokenValue(doc, system, collectionId, item.token, options, index)
        const parentValue = inheritedParentValue(system, ancestorChain, item.id, variable, mode)
        const nextMeta: StoredDtcgToken | undefined =
          item.token.metadata && !(nextValue && typeof nextValue === 'object')
            ? {
                type: item.token.metadata.type,
                value: cloneJson(item.token.metadata.value),
                stored: nextValue,
              }
            : undefined
        if (sameVariableValue(nextValue, parentValue)) {
          if (collection.overrides?.[item.id] && Object.hasOwn(collection.overrides[item.id], mode)) {
            delete collection.overrides[item.id][mode]
            if (!Object.keys(collection.overrides[item.id]).length) delete collection.overrides[item.id]
            if (!Object.keys(collection.overrides).length) delete collection.overrides
            updatedOverrides = true
          }
          const parentId = ancestorChain[0]
          const parentCol = parentId && Object.hasOwn(system.collections, parentId) ? system.collections[parentId] : undefined
          const parentLookupMode = parentCol && parentCol.modes.includes(mode)
            ? mode
            : (parentCol?.defaultMode ?? mode)
          const parentMeta = parentId
            ? readDtcgTokenMetadata(system, item.id, parentLookupMode, parentId)
            : undefined
          if (nextMeta && !sameStoredDtcgToken(nextMeta, parentMeta)) {
            writeDtcgTokenMetadata(system, item.id, mode, nextMeta, collectionId)
          } else {
            writeDtcgTokenMetadata(system, item.id, mode, undefined, collectionId)
          }
        } else {
          if (typeof nextValue === 'object' && nextValue.alias === item.id) {
            throw new Error(`别名「${item.token.name}」不能引用自身`)
          }
          collection.overrides ??= {}
          collection.overrides[item.id] = {
            ...(collection.overrides[item.id] ?? {}),
            [mode]: typeof nextValue === 'object' ? { alias: nextValue.alias } : nextValue,
          }
          writeDtcgTokenMetadata(system, item.id, mode, nextMeta, collectionId)
          updatedOverrides = true
        }
        continue
      }
      if (variable.kind !== item.token.kind || variable.collection !== collectionId)
        throw new Error(`变量「${item.token.name}」的类型与模式文件不一致`)
      variable.values[mode] = tokenValue(doc, system, collectionId, item.token, options, index)
      const stored = variable.values[mode]
      if (item.token.metadata && !(stored && typeof stored === 'object'))
        writeDtcgTokenMetadata(system, item.id, mode, {
          type: item.token.metadata.type,
          value: cloneJson(item.token.metadata.value),
          stored,
        })
      else
        writeDtcgTokenMetadata(system, item.id, mode, undefined)
      if (item.token.description !== undefined) {
        if (item.token.description) variable.description = item.token.description
        else delete variable.description
      }
      if (item.token.codeSyntax) {
        if (item.token.codeSyntax.WEB || item.token.codeSyntax.ANDROID || item.token.codeSyntax.iOS)
          variable.codeSyntax = item.token.codeSyntax
        else delete variable.codeSyntax
      }
      if (item.token.scopes === 'all') {
        delete variable.scopes
      } else if (item.token.scopes !== undefined) {
        variable.scopes = [...item.token.scopes]
      }
    }
    validateCollectionInheritance(system)
    applyImportedStyles(doc, system, plannedStyles)
  } catch (error) {
    restore()
    throw error
  }
}

function collectionSubtreeIds(system: DesignSystem, rootId: string): string[] {
  const targets = [rootId]
  const visited = new Set<string>([rootId])
  for (let i = 0; i < targets.length; i++) {
    const parentId = targets[i]
    for (const [childId, col] of Object.entries(system.collections)) {
      if (col.extendsCollectionId === parentId && !visited.has(childId)) {
        visited.add(childId)
        targets.push(childId)
      }
    }
  }
  return targets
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
  const target = Object.hasOwn(system.variables, id) ? system.variables[id] : undefined
  if (!target) throw new Error('别名目标不存在')
  const path = tokenParts(target.name).join('.')
  if (target.collection === collectionId || chainSet?.has(target.collection)) return `{${path}}`
  const collection = Object.hasOwn(system.collections, target.collection) ? system.collections[target.collection]?.name : undefined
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

type DtcgMapping = {
  kind: TokenKind
  style?: 'text' | 'effect' | 'paint'
  metadata?: boolean
}
type WalkedType = { rawType: string; mapped: DtcgMapping }

/** DTCG standard token types mapped onto the document's variable kinds and
 * structured shared styles. Composite tokens keep their DTCG source in the
 * document's token metadata so export restores the authored structure. */
function dtcgTokenKind(type: unknown): DtcgMapping | null {
  if (type === 'color') return { kind: 'color' }
  if (type === 'number' || type === 'fontWeight') return { kind: 'number' }
  if (type === 'boolean') return { kind: 'boolean' }
  if (type === 'string' || type === 'fontFamily' || type === 'cubicBezier') return { kind: 'string' }
  if (type === 'duration') return { kind: 'number' }
  if (type === 'dimension') return { kind: 'number', metadata: true }
  if (type === 'typography') return { kind: 'string', style: 'text', metadata: true }
  if (type === 'shadow') return { kind: 'string', style: 'effect', metadata: true }
  if (type === 'border') return { kind: 'string', style: 'paint', metadata: true }
  if (type === 'strokeStyle' || type === 'transition' || type === 'gradient') return { kind: 'string', metadata: true }
  return null
}

function parseDtcgDimension(value: unknown, name: string): { value: number; unit: string; explicitUnit: boolean } {
  if (typeof value === 'number' && Number.isFinite(value)) return { value, unit: 'px', explicitUnit: false }
  if (typeof value === 'string') {
    const match = /^\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*([a-z%]*)\s*$/i.exec(value)
    if (match) return { value: Number(match[1]), unit: match[2] || 'px', explicitUnit: match[2].length > 0 }
  }
  if (isRecord(value) && typeof value.value === 'number' && Number.isFinite(value.value) &&
      typeof value.unit === 'string' && value.unit.trim())
    return { value: value.value, unit: value.unit.trim(), explicitUnit: true }
  throw new Error(`变量「${name}」的尺寸值无效`)
}

const dimensionFactors: Record<string, number> = {
  px: 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6, pt: 96 / 72, pc: 16,
  rem: 16, em: 16, '%': 1,
}

const FONT_WEIGHT_ALIASES: Readonly<Record<string, number>> = {
  thin: 100,
  hairline: 100,
  extralight: 200,
  ultralight: 200,
  light: 300,
  normal: 400,
  regular: 400,
  book: 400,
  medium: 500,
  semibold: 600,
  demibold: 600,
  bold: 700,
  extrabold: 800,
  ultrabold: 800,
  black: 900,
  heavy: 900,
  extrablack: 950,
  ultrablack: 950,
}

function roundTokenNumber(value: number): number {
  const rounded = Math.round(value * 1e6) / 1e6
  return Object.is(rounded, -0) ? 0 : rounded
}

function parseDtcgFontWeight(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 1 && value <= 1000 ? value : undefined
  }
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed)) {
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) && parsed >= 1 && parsed <= 1000 ? parsed : undefined
  }
  const normalized = trimmed.toLowerCase().replace(/[\s_-]+/g, '')
  return Object.hasOwn(FONT_WEIGHT_ALIASES, normalized) ? FONT_WEIGHT_ALIASES[normalized] : undefined
}

function parseDtcgDurationMs(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string') {
    const match = /^\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*(ms|s)\s*$/i.exec(value)
    if (!match) return undefined
    const amount = Number(match[1])
    if (!Number.isFinite(amount)) return undefined
    return roundTokenNumber(match[2].toLowerCase() === 's' ? amount * 1000 : amount)
  }
  if (isRecord(value)) {
    const amount = Number(value.value)
    const unit = typeof value.unit === 'string' ? value.unit.trim().toLowerCase() : ''
    if (!Number.isFinite(amount) || (unit !== 'ms' && unit !== 's')) return undefined
    return roundTokenNumber(unit === 's' ? amount * 1000 : amount)
  }
  return undefined
}

function dimensionToPx(value: unknown, name: string, predicate?: (number: number) => boolean): number {
  const parsed = parseDtcgDimension(value, name)
  const unit = parsed.unit.toLowerCase()
  if (!Object.hasOwn(dimensionFactors, unit)) throw new Error(`变量「${name}」的尺寸单位「${parsed.unit}」无效`)
  const number = parsed.value * dimensionFactors[unit]
  if (!Number.isFinite(number) || Math.abs(number) > 1e7 || (predicate && !predicate(number)))
    throw new Error(`变量「${name}」的尺寸值无效`)
  return number === 0 ? 0 : number
}

function typographyDimensionToPx(
  value: unknown,
  fontSize: number,
  name: string,
  predicate?: (number: number) => boolean,
): number {
  const parsed = parseDtcgDimension(value, name)
  const unit = parsed.unit.toLowerCase()
  let number: number
  if (unit === '%') number = roundTokenNumber((fontSize * parsed.value) / 100)
  else if (unit === 'em') number = roundTokenNumber(fontSize * parsed.value)
  else number = dimensionToPx(value, name)
  if (!Number.isFinite(number) || Math.abs(number) > 1e7 || (predicate && !predicate(number)))
    throw new Error(`变量「${name}」的尺寸值无效`)
  return number === 0 ? 0 : number
}

function normalizeDtcgValue(type: string, value: unknown, name: string): unknown {
  if (type === 'duration') {
    if (aliasBody(value)) return value
    const duration = parseDtcgDurationMs(value)
    if (duration !== undefined) return duration
    return value
  }
  if (type === 'cubicBezier' && Array.isArray(value) && value.length === 4 && value.every(item => typeof item === 'number'))
    return `cubic-bezier(${value.join(', ')})`
  if (type === 'dimension') {
    if (aliasBody(value)) return value
    return dimensionToPx(value, name)
  }
  if (type === 'fontFamily' && Array.isArray(value)) return value.map(String).join(', ')
  if (type === 'fontWeight') {
    if (aliasBody(value)) return value
    const weight = parseDtcgFontWeight(value)
    if (weight !== undefined) return weight
    return value
  }
  if (type === 'typography' || type === 'shadow' || type === 'border' ||
      type === 'strokeStyle' || type === 'transition' || type === 'gradient') {
    if (typeof value === 'string') return value
    if (value !== null && typeof value === 'object') {
      const encoded = JSON.stringify(value)
      if (utf8ByteLength(encoded) > 100000) throw new Error(`变量「${name}」的值无效`)
      return encoded
    }
    return value
  }
  return value
}

function walkTokens(
  node: unknown,
  prefix: string[],
  out: ModeToken[],
  styleOut: StyleToken[],
  inherited?: WalkedType,
  depth = 0,
) {
  if (depth > 64) throw new Error('模式文件嵌套层级过深')
  if (!isRecord(node)) throw new Error('模式文件格式无效')
  const record = node
  // W3C DTCG §5.2: a group-level `$type` is inherited by descendant tokens.
  const declared = record.$type
  let effective = inherited
  if (declared !== undefined) {
    const mapped = dtcgTokenKind(declared)
    if (!mapped) throw new Error('模式文件包含不支持的变量类型')
    effective = { rawType: String(declared), mapped }
  }
  if ('$value' in record) {
    if (!prefix.length) throw new Error('模式文件格式无效')
    if (!effective) throw new Error('模式文件中的变量缺少类型')
    const extensions = record.$extensions
    let nativeKind: 'timing' | 'easing' | undefined
    let styleId: string | undefined
    if (extensions !== undefined) {
      if (!isRecord(extensions)) throw new Error('模式文件格式无效')
      if (extensions['com.futureox.variableKind'] === 'timing' || extensions['com.futureox.variableKind'] === 'easing')
        nativeKind = extensions['com.futureox.variableKind'] as 'timing' | 'easing'
      styleId = safeId(extensions['com.futureox.styleId'])
    }
    const kind = nativeKind ?? effective.mapped.kind
    if (kind !== 'color' && kind !== 'number' && kind !== 'boolean' && kind !== 'string' && kind !== 'timing' && kind !== 'easing')
      throw new Error('模式文件包含不支持的变量类型')
    const name = prefix.join('/')
    const value = normalizeDtcgValue(effective.rawType, record.$value, name)
    if (nativeKind === 'easing' && typeof value === 'string' && !cubicBezierValue(value)) {
      // Preserve an authored easing string verbatim.
    }
    const token: ModeToken = { name, kind: kind as ModeToken['kind'], value }
    const needsDurationMetadata = effective.rawType === 'duration' && !aliasBody(value) && (
      kind !== 'timing' ||
      !(isRecord(record.$value) && record.$value.unit === 'ms' && Object.is(record.$value.value, value) && Object.keys(record.$value).length === 2)
    )
    const needsCubicBezierMetadata = effective.rawType === 'cubicBezier' && !aliasBody(value) && kind !== 'easing'
    if ((effective.mapped.metadata && !aliasBody(value)) || needsDurationMetadata || needsCubicBezierMetadata)
      token.metadata = { type: effective.rawType, value: cloneJson(record.$value) }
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
      if ('com.figma.scopes' in extra && extra['com.figma.scopes'] !== undefined) {
        token.scopes = readTokenScopes(extra['com.figma.scopes'], kind)
      }
    }
    out.push(token)
    if (effective.mapped.style && isStyleType(effective.rawType)) {
      const styleToken: StyleToken = {
        name,
        type: effective.rawType,
        value: cloneJson(record.$value),
      }
      if (token.description) styleToken.description = token.description
      if (styleId) styleToken.styleId = styleId
      styleOut.push(styleToken)
    }
    return
  }
  if ('value' in record && 'type' in record) {
    // Tokens Studio / Style Dictionary `{ value, type }` leaf form.
    if (!prefix.length) throw new Error('模式文件格式无效')
    const mapped = dtcgTokenKind(record.type)
    if (!mapped) throw new Error('模式文件包含不支持的变量类型')
    const name = prefix.join('/')
    const rawType = String(record.type)
    const value = normalizeDtcgValue(rawType, record.value, name)
    const token: ModeToken = { name, kind: mapped.kind, value }
    if ((mapped.metadata || rawType === 'duration' || rawType === 'cubicBezier') && !aliasBody(value))
      token.metadata = { type: rawType, value: cloneJson(record.value) }
    if ('description' in record && record.description !== undefined) {
      if (typeof record.description !== 'string' || !validVariableDescription(record.description.replace(/\r\n/g, '\n')))
        throw new Error('变量描述无效')
      token.description = record.description.replace(/\r\n/g, '\n')
    }
    out.push(token)
    if (mapped.style && isStyleType(rawType)) {
      const styleToken: StyleToken = {
        name,
        type: rawType,
        value: cloneJson(record.value),
      }
      if (token.description) styleToken.description = token.description
      styleOut.push(styleToken)
    }
    return
  }
  for (const [key, child] of Object.entries(record)) {
    if (key.startsWith('$')) {
      // A group's `$root` default token takes the group's own name.
      if (key === '$root' && prefix.length) walkTokens(child, prefix, out, styleOut, effective, depth + 1)
      continue
    }
    if (!key || unsafe.has(key) || key.includes('/') || key.includes('{') || key.includes('}') || hasControlChars(key))
      throw new Error('模式文件格式无效')
    walkTokens(child, [...prefix, key], out, styleOut, effective, depth + 1)
  }
}

function isStyleType(type: string): type is StyleToken['type'] {
  return type === 'typography' || type === 'shadow' || type === 'border'
}

function readTokenScopes(value: unknown, kind: TokenKind): string[] | 'all' {
  if (!Array.isArray(value) || value.length > 64 || !value.every(item => typeof item === 'string'))
    throw new Error('变量范围无效')
  const allowed = scopesForKind(kind)
  if (value.some(scope => scope !== 'ALL_SCOPES' && !allowed.includes(scope)))
    throw new Error('变量范围无效')
  if (value.includes('ALL_SCOPES')) return 'all'
  if (!allowed.length && value.length > 0) throw new Error('变量范围无效')
  const picked = new Set(value)
  return allowed.filter(scope => picked.has(scope))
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
  if (typeof value !== 'string' || !value || value.length > 128 || unsafeIds.has(value) || hasControlChars(value)) return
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

function colorSpaceOf(color: string) {
  const match = /^color\(\s*([a-z0-9-]+)\s/i.exec(color.trim())
  return match?.[1].toLowerCase()
}

function enableDocumentDisplayP3(doc: DesignDocument) {
  if (doc.colorManagement?.documentSpace === 'display-p3') return
  if (doc.schemaVersion < 3) doc.schemaVersion = 3
  if (!doc.rasterProfile || doc.rasterProfile === 'analytic') doc.rasterProfile = 'figma'
  if (!doc.colorManagement) {
    doc.colorManagement = {
      ...defaultColorSettings(),
      documentSpace: 'display-p3',
      compositingSpace: 'display-p3',
    }
  } else {
    doc.colorManagement = {
      ...doc.colorManagement,
      documentSpace: 'display-p3',
      compositingSpace: 'display-p3',
    }
  }
}

function convertDisplayP3ToSrgb(color: string): string | undefined {
  const match = /^color\(\s*(?:display-p3|p3)\s+([^\s/]+)\s+([^\s/]+)\s+([^\s/]+)(?:\s*\/\s*([^\s)]+))?\s*\)$/i.exec(color.trim())
  if (!match) return undefined
  const rawChannels = [Number(match[1]), Number(match[2]), Number(match[3])]
  if (rawChannels.some(v => !Number.isFinite(v) || Math.abs(v) > 65504)) return undefined
  const rawAlpha = match[4] === undefined ? 1 : Number(match[4])
  if (!Number.isFinite(rawAlpha) || rawAlpha < 0 || rawAlpha > 1) return undefined
  const rgb = convertEncoded([rawChannels[0], rawChannels[1], rawChannels[2]], 'display-p3', 'srgb')
    .map(value => Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0)))
  const alpha = Math.max(0, Math.min(1, rawAlpha))
  if (alpha === 1) return `#${rgb.map(value => Math.round(value * 255).toString(16).padStart(2, '0')).join('')}`
  return `color(srgb ${rgb.map(value => Math.round(value * 1e6) / 1e6).join(' ')} / ${Math.round(alpha * 1e6) / 1e6})`
}

function inheritedParentValue(
  system: DesignSystem,
  ancestorChain: readonly string[],
  variableId: string,
  variable: DesignSystem['variables'][string],
  mode: string,
): VariableValue | undefined {
  for (const cid of ancestorChain) {
    const col = Object.hasOwn(system.collections, cid) ? system.collections[cid] : undefined
    if (!col) continue
    const lookupMode = col.modes.includes(mode) ? mode : col.defaultMode
    const ov = col.overrides && Object.hasOwn(col.overrides, variableId) && Object.hasOwn(col.overrides[variableId], lookupMode)
      ? col.overrides[variableId][lookupMode]
      : undefined
    if (ov !== undefined) return ov
    if (variable.collection === cid) return Object.hasOwn(variable.values, lookupMode) ? variable.values[lookupMode] : undefined
  }
  return undefined
}

function sameVariableValue(a: VariableValue | undefined, b: VariableValue | undefined): boolean {
  if (a === b) return true
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    return a.alias === b.alias
  }
  return Object.is(a, b)
}

function normalizeAlphaHexColor(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (/^#[0-9a-f]{8}$/i.test(trimmed)) {
    const r = parseInt(trimmed.slice(1, 3), 16)
    const g = parseInt(trimmed.slice(3, 5), 16)
    const b = parseInt(trimmed.slice(5, 7), 16)
    const a = parseInt(trimmed.slice(7, 9), 16)
    if (a === 255) return `#${trimmed.slice(1, 7).toLowerCase()}`
    return `color(srgb ${roundTokenNumber(r / 255)} ${roundTokenNumber(g / 255)} ${roundTokenNumber(b / 255)} / ${roundTokenNumber(a / 255)})`
  }
  if (/^#[0-9a-f]{4}$/i.test(trimmed)) {
    const expand = (ch: string) => parseInt(ch + ch, 16)
    const r = expand(trimmed[1]), g = expand(trimmed[2]), b = expand(trimmed[3]), a = expand(trimmed[4])
    if (a === 255) return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`.toLowerCase()
    return `color(srgb ${roundTokenNumber(r / 255)} ${roundTokenNumber(g / 255)} ${roundTokenNumber(b / 255)} / ${roundTokenNumber(a / 255)})`
  }
  return undefined
}

function parseCssAlphaToken(token: string): number | undefined {
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(%)?$/i.exec(token.trim())
  if (!match) return undefined
  const value = Number(match[1])
  if (!Number.isFinite(value)) return undefined
  const alpha = match[2] ? value / 100 : value
  return alpha >= 0 && alpha <= 1 ? alpha : undefined
}

function parseRgbFunctionColor(raw: string): { hex: string; rgb: [number, number, number]; alpha: number } | undefined {
  const match = /^rgba?\(\s*([^)]+)\s*\)$/i.exec(raw.trim())
  if (!match) return undefined
  const body = match[1].trim()
  const slash = body.indexOf('/')
  let alpha = 1
  if (slash >= 0) {
    if (body.indexOf('/', slash + 1) >= 0) return undefined
    const parsedAlpha = parseCssAlphaToken(body.slice(slash + 1))
    if (parsedAlpha === undefined) return undefined
    alpha = parsedAlpha
  }
  const main = (slash >= 0 ? body.slice(0, slash) : body).trim()
  const tokens = main.split(/[\s,]+/).filter(Boolean)
  if (slash >= 0 ? tokens.length !== 3 : (tokens.length !== 3 && tokens.length !== 4)) return undefined
  if (tokens.length === 4) {
    const parsedAlpha = parseCssAlphaToken(tokens[3])
    if (parsedAlpha === undefined) return undefined
    alpha = parsedAlpha
  }
  const channels: number[] = []
  for (const token of tokens.slice(0, 3)) {
    const part = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(%)?$/i.exec(token)
    if (!part) return undefined
    const amount = Number(part[1])
    if (!Number.isFinite(amount)) return undefined
    const scaled = part[2] ? amount * 2.55 : amount
    if (scaled < 0 || scaled > 255) return undefined
    channels.push(scaled)
  }
  const hex = `#${channels.map(v => Math.round(v).toString(16).padStart(2, '0')).join('')}`
  return {
    hex,
    rgb: [channels[0] / 255, channels[1] / 255, channels[2] / 255],
    alpha,
  }
}

function normalizeCssColorString(raw: string): string | undefined {
  const alphaHex = normalizeAlphaHexColor(raw)
  if (alphaHex) return alphaHex
  const trimmed = raw.trim()
  const cssColor = /^(color\(\s*[a-z0-9-]+\s+[^/)]+?)\s*\/\s*([^)\s]+)\s*\)$/i.exec(trimmed)
  if (cssColor) {
    const alpha = parseCssAlphaToken(cssColor[2])
    if (alpha === undefined) return undefined
    return `${cssColor[1].trim()} / ${roundTokenNumber(alpha)})`
  }
  const rgbFn = parseRgbFunctionColor(trimmed)
  if (rgbFn) {
    if (rgbFn.alpha === 1) return rgbFn.hex
    return `color(srgb ${rgbFn.rgb.map(roundTokenNumber).join(' ')} / ${roundTokenNumber(rgbFn.alpha)})`
  }
  return undefined
}

function resolveColorString(doc: DesignDocument, name: string, raw: unknown, options: ImportVariableModeOptions): string {
  const decoded = dtcgColor(raw)
  const trimmedRaw = typeof raw === 'string' ? raw.trim() : undefined
  const color = decoded ?? (trimmedRaw ? (normalizeCssColorString(trimmedRaw) ?? trimmedRaw) : undefined)
  if (!color) throw new Error(`变量「${name}」的值无效`)
  const space = colorSpaceOf(color)
  if (space === 'display-p3' || space === 'p3') {
    if (doc.colorManagement?.documentSpace !== 'display-p3') {
      const mode = options.displayP3 ?? 'error'
      if (mode === 'enable-document') {
        if (!validColor(color, true)) throw new Error(`变量「${name}」的值无效`)
        enableDocumentDisplayP3(doc)
        return color
      }
      if (mode === 'convert-to-srgb') {
        if (!validColor(color, true)) throw new Error(`变量「${name}」的值无效`)
        const converted = convertDisplayP3ToSrgb(color)
        if (!converted || !validColor(converted, !!doc.colorManagement)) throw new Error(`变量「${name}」的值无效`)
        return converted
      }
      if (!validColor(color, true)) throw new Error(`变量「${name}」的值无效`)
      throw new Error(
        `变量「${name}」使用 Display P3 广色域颜色，但当前文档为 sRGB；` +
        '请先在文档设置中启用 Display P3 色彩管理，或使用受控的 Display P3 导入选项后再导入',
      )
    }
  }
  if (validColor(color, !!doc.colorManagement)) return color
  if (space && (colorSpaces as readonly string[]).includes(space) && validColor(color, true)) {
    throw new Error(
      `变量「${name}」使用 ${colorSpaceName(space)} 色彩空间（${space}），当前文档色彩管理不支持该色域；` +
      '请先在文档设置中启用相应色彩管理后再导入',
    )
  }
  throw new Error(`变量「${name}」的值无效`)
}

function tokenValue(
  doc: DesignDocument,
  system: DesignSystem,
  collectionId: string,
  token: ModeToken,
  options: ImportVariableModeOptions,
  index?: VariableNameIndex,
): VariableValue {
  const body = aliasBody(token.value)
  if (body) {
    const target = resolveAlias(system, collectionId, body, index)
    if (target) {
      const targetVar = Object.hasOwn(system.variables, target) ? system.variables[target] : undefined
      if (targetVar?.kind !== token.kind) throw new Error(`别名「${token.name}」的类型不一致`)
      return { alias: target }
    }
    if (token.kind !== 'string') throw new Error(`找不到别名目标 {${body}}`)
  }
  if (token.kind === 'number' && typeof token.value === 'number' && Number.isFinite(token.value) && Math.abs(token.value) <= 1e7) return token.value
  if (token.kind === 'boolean' && typeof token.value === 'boolean') return token.value
  if (token.kind === 'timing' && typeof token.value === 'number' && Number.isFinite(token.value) && token.value >= 0 && token.value <= 600000) return token.value
  if (token.kind === 'easing' && typeof token.value === 'string') {
    const easing = token.value.trim()
    if (isPrototypeEasing(easing)) return easing
  }
  if (token.kind === 'color') return resolveColorString(doc, token.name, token.value, options)
  if (token.kind === 'string' && typeof token.value === 'string' && utf8ByteLength(token.value) <= 100000) return token.value
  throw new Error(`变量「${token.name}」的值无效`)
}

function extractColorAlpha(raw: unknown): number {
  if (isRecord(raw) && typeof raw.alpha === 'number' && Number.isFinite(raw.alpha))
    return Math.max(0, Math.min(1, raw.alpha))
  if (isRecord(raw) && typeof raw.hex === 'string' && /^#[0-9a-f]{8}$/i.test(raw.hex))
    return parseInt(raw.hex.slice(7, 9), 16) / 255
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (/^#[0-9a-f]{8}$/i.test(trimmed)) return parseInt(trimmed.slice(7, 9), 16) / 255
    if (/^#[0-9a-f]{4}$/i.test(trimmed)) return parseInt(trimmed[4] + trimmed[4], 16) / 255
    const match = /^color\([^/)]+\/\s*([^)\s]+)\s*\)$/i.exec(trimmed)
    if (match) {
      const alpha = parseCssAlphaToken(match[1])
      if (alpha !== undefined) return alpha
    }
    const rgbFn = parseRgbFunctionColor(trimmed)
    if (rgbFn) return rgbFn.alpha
  }
  return 1
}

function opaqueColorInput(raw: unknown): unknown {
  if (isRecord(raw)) {
    const copy = { ...raw }
    delete copy.alpha
    if (typeof copy.hex === 'string' && copy.hex.length === 9) copy.hex = copy.hex.slice(0, 7)
    return copy
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (/^#[0-9a-f]{8}$/i.test(trimmed)) return trimmed.slice(0, 7)
    if (/^#[0-9a-f]{4}$/i.test(trimmed)) return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`
    const css = /^(color\(\s*[a-z0-9-]+\s+[^/)]+?)\s*\/\s*([^)\s]+)\s*\)$/i.exec(trimmed)
    if (css && parseCssAlphaToken(css[2]) !== undefined) return `${css[1].trim()})`
    const rgbFn = parseRgbFunctionColor(trimmed)
    if (rgbFn) return rgbFn.hex
  }
  return raw
}

function resolveStyleColor(doc: DesignDocument, name: string, raw: unknown, options: ImportVariableModeOptions) {
  const opacity = extractColorAlpha(raw)
  const color = resolveColorString(doc, name, opaqueColorInput(raw), options)
  return { color, opacity }
}

const normalizeFontKey = (value: string) => value.normalize('NFKC').replace(/[\s_-]/g, '').toLowerCase()

function matchEmbeddedFontId(doc: DesignDocument, name: string): string | undefined {
  if (name === 'default') return 'default'
  const fonts = doc.fonts
  if (!fonts) return undefined
  if (Object.hasOwn(fonts, name)) return name
  const key = normalizeFontKey(name)
  if (!key) return undefined
  const entries = Object.entries(fonts)
  const byPostscript = entries.filter(([, font]) => font.postscript && normalizeFontKey(font.postscript) === key)
  if (byPostscript.length === 1) return byPostscript[0][0]
  const byFamily = entries.filter(([, font]) => normalizeFontKey(font.family) === key)
  if (byFamily.length === 1) return byFamily[0][0]
  const regular = byFamily.find(([, font]) => /^(regular|normal|roman)$/i.test(font.style ?? ''))
  return regular?.[0] ?? byFamily[0]?.[0]
}

function textStyleFromTypography(doc: DesignDocument, raw: unknown, name: string): { value: Record<string, unknown>; fontSource?: string } {
  if (!isRecord(raw)) throw new Error(`样式「${name}」的排版值无效`)
  const defaults = defaultTextStyle()
  const families = typeof raw.fontFamily === 'string'
    ? raw.fontFamily.split(',').map(item => item.trim()).filter(Boolean)
    : Array.isArray(raw.fontFamily) && raw.fontFamily.every(item => typeof item === 'string')
      ? raw.fontFamily.map(item => item.trim()).filter(Boolean)
      : []
  if (!families.length) throw new Error(`样式「${name}」缺少有效字体`)
  const fontSize = raw.fontSize === undefined ? 16 : typographyDimensionToPx(raw.fontSize, 16, name, value => value >= 1 && value <= 4096)
  const weight = raw.fontWeight === undefined ? defaults.weight : (parseDtcgFontWeight(raw.fontWeight) ?? NaN)
  if (!Number.isFinite(weight) || weight < 1 || weight > 1000) throw new Error(`样式「${name}」的字重无效`)
  const letterSpacing = raw.letterSpacing === undefined ? defaults.letterSpacing
    : typeof raw.letterSpacing === 'number' ? raw.letterSpacing
      : typographyDimensionToPx(raw.letterSpacing, fontSize, name)
  if (!Number.isFinite(letterSpacing)) throw new Error(`样式「${name}」的字距无效`)
  const matchedPrimary = matchEmbeddedFontId(doc, families[0])
  const fontId = matchedPrimary ?? 'default'
  const fontSource = matchedPrimary === undefined ? families[0].slice(0, 512) : undefined
  const fallbacks: string[] = []
  for (const fallbackName of families.slice(1)) {
    const matched = matchEmbeddedFontId(doc, fallbackName)
    if (matched && matched !== fontId && !fallbacks.includes(matched)) fallbacks.push(matched)
  }
  const style: Record<string, unknown> = {
    ...defaults,
    fontId,
    fallbacks,
    weight,
    letterSpacing,
    fontSize,
  }
  if (raw.lineHeight !== undefined) {
    if (typeof raw.lineHeight === 'number') {
      if (!Number.isFinite(raw.lineHeight) || raw.lineHeight <= 0) throw new Error(`样式「${name}」的行高无效`)
      style.lineHeight = raw.lineHeight
    } else {
      const parsed = parseDtcgDimension(raw.lineHeight, name)
      const unit = parsed.unit.toLowerCase()
      if (!parsed.explicitUnit || unit === '%' || unit === 'em') {
        const ratio = unit === '%' ? roundTokenNumber(parsed.value / 100) : roundTokenNumber(parsed.value)
        if (!Number.isFinite(ratio) || ratio <= 0) throw new Error(`样式「${name}」的行高无效`)
        style.lineHeight = ratio
      } else {
        const pixels = dimensionToPx(raw.lineHeight, name, value => value > 0)
        style.lineHeightPixels = pixels
        style.lineHeight = pixels / fontSize
      }
    }
  }
  if (raw.paragraphSpacing !== undefined)
    style.paragraphSpacing = typographyDimensionToPx(raw.paragraphSpacing, fontSize, name, value => value >= 0)
  if (raw.paragraphIndent !== undefined)
    style.paragraphIndent = typographyDimensionToPx(raw.paragraphIndent, fontSize, name)
  if (typeof raw.fontStyle === 'string' && /italic|oblique/i.test(raw.fontStyle)) style.italic = true
  return { value: style, ...(fontSource ? { fontSource } : {}) }
}

function effectsFromShadow(doc: DesignDocument, raw: unknown, name: string, options: ImportVariableModeOptions): Effect[] {
  const list = Array.isArray(raw) ? raw : [raw]
  if (!list.length || list.length > 512) throw new Error(`样式「${name}」的阴影值无效`)
  return list.map((item, index) => {
    if (!isRecord(item)) throw new Error(`样式「${name}」的阴影值无效`)
    if (item.inset !== undefined && typeof item.inset !== 'boolean') throw new Error(`样式「${name}」的阴影值无效`)
    if (!('color' in item)) throw new Error(`样式「${name}」的阴影值无效`)
    const label = index ? `${name} ${index + 1}` : name
    const { color, opacity } = resolveStyleColor(doc, label, item.color, options)
    const radius = item.blur === undefined ? 0 : dimensionToPx(item.blur, label, value => value >= 0)
    const x = item.offsetX === undefined ? 0 : dimensionToPx(item.offsetX, label)
    const y = item.offsetY === undefined ? 0 : dimensionToPx(item.offsetY, label)
    const spread = item.spread === undefined ? 0 : dimensionToPx(item.spread, label)
    const base = effect(item.inset === true ? 'inner-shadow' : 'shadow')
    return { ...base, color, opacity, radius, x, y, spread, visible: true }
  })
}

function parseBorderStyle(raw: unknown, width: number, name: string): { dash: string; cap?: Stroke['cap']; join?: Stroke['join'] } {
  const dashed = (pattern = 3) => {
    const dash = Math.max(1, width) * pattern
    const gap = Math.max(1, width) * (pattern === 1 ? 1 : 2)
    return `${Number(dash.toFixed(6))} ${Number(gap.toFixed(6))}`
  }
  if (raw === undefined || raw === 'solid') return { dash: '' }
  if (raw === 'dashed') return { dash: dashed(3) }
  if (raw === 'dotted') return { dash: dashed(1) }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (/^[0-9.,\s]+$/.test(trimmed)) {
      const dash = trimmed.split(/[\s,]+/).filter(Boolean).map(Number)
      if (!dash.length || dash.some(item => !Number.isFinite(item) || item < 0 || item > 1e7))
        throw new Error(`样式「${name}」的描边样式无效`)
      return { dash: dash.join(' ') }
    }
    throw new Error(`样式「${name}」的描边样式无效`)
  }
  if (!isRecord(raw)) throw new Error(`样式「${name}」的描边样式无效`)
  const cap = typeof raw.lineCap === 'string' && ['butt', 'round', 'square'].includes(raw.lineCap)
    ? raw.lineCap as Stroke['cap'] : undefined
  const join = typeof raw.lineJoin === 'string' && ['miter', 'round', 'bevel'].includes(raw.lineJoin)
    ? raw.lineJoin as Stroke['join'] : undefined
  let dash = ''
  if (raw.dashArray !== undefined) {
    const entries = Array.isArray(raw.dashArray) ? raw.dashArray : [raw.dashArray]
    if (!entries.length || entries.length > 1024) throw new Error(`样式「${name}」的描边样式无效`)
    const numbers = entries.map((entry, index) => {
      if (typeof entry === 'number' && Number.isFinite(entry) && entry >= 0 && entry <= 1e7) return entry
      return dimensionToPx(entry, `${name} ${index + 1}`, value => value >= 0)
    })
    dash = numbers.join(' ')
  }
  return { dash, cap, join }
}

function borderStyleFromDtcg(doc: DesignDocument, raw: unknown, name: string, options: ImportVariableModeOptions) {
  if (!isRecord(raw)) throw new Error(`样式「${name}」的边框值无效`)
  if (!('color' in raw)) throw new Error(`样式「${name}」的边框值无效`)
  const width = raw.width === undefined ? 1 : dimensionToPx(raw.width, name, value => value >= 0)
  const { color, opacity } = resolveStyleColor(doc, name, raw.color, options)
  const parsedStyle = parseBorderStyle(raw.style, width, name)
  const baseStroke = stroke(color, width)
  const borderPaint = { ...paint(color), opacity }
  const borderStroke: Stroke = {
    ...baseStroke,
    paint: borderPaint,
    align: 'inside',
    cap: parsedStyle.cap ?? baseStroke.cap,
    join: parsedStyle.join ?? baseStroke.join,
    dash: parsedStyle.dash,
    visible: true,
  }
  return { value: [] as unknown[], strokes: [borderStroke] }
}

type PlannedStyle = {
  id: string
  name: string
  kind: 'text' | 'paint' | 'effect'
  value: unknown
  strokes?: Stroke[]
  description?: string
  fontSource?: string
}

function nextStyleId(system: DesignSystem) {
  let id = uid()
  while (Object.hasOwn(system.styles, id) || unsafeIds.has(id)) id = uid()
  return id
}

function planImportedStyles(
  doc: DesignDocument,
  system: DesignSystem,
  tokens: StyleToken[],
  options: ImportVariableModeOptions,
): PlannedStyle[] {
  return tokens.map(token => {
    let kind: PlannedStyle['kind']
    let value: unknown
    let strokes: Stroke[] | undefined
    let fontSource: string | undefined
    if (token.type === 'typography') {
      kind = 'text'
      const text = textStyleFromTypography(doc, token.value, token.name)
      value = text.value
      fontSource = text.fontSource
    } else if (token.type === 'shadow') {
      kind = 'effect'
      value = effectsFromShadow(doc, token.value, token.name, options)
    } else {
      kind = 'paint'
      const border = borderStyleFromDtcg(doc, token.value, token.name, options)
      value = border.value
      strokes = border.strokes
    }
    let existingId: string | undefined
    if (token.styleId && Object.hasOwn(system.styles, token.styleId)) {
      if (system.styles[token.styleId].kind !== kind)
        throw new Error(`样式「${token.name}」的类型与现有样式不一致`)
      existingId = token.styleId
    }
    if (!existingId) {
      existingId = Object.entries(system.styles)
        .find(([, style]) => style?.kind === kind && style?.name === token.name)?.[0]
    }
    return {
      id: existingId ?? nextStyleId(system),
      name: token.name,
      kind,
      value,
      ...(strokes ? { strokes } : {}),
      ...(token.description ? { description: token.description } : {}),
      ...(fontSource ? { fontSource } : {}),
    }
  })
}

function applyImportedStyles(doc: DesignDocument, system: DesignSystem, planned: PlannedStyle[]) {
  if (!planned.length) return
  let needsSchema12 = false
  for (const item of planned) {
    const previous = Object.hasOwn(system.styles, item.id) ? system.styles[item.id] : undefined
    const next: DesignSystem['styles'][string] = {
      ...(previous ?? {}),
      name: item.name,
      kind: item.kind,
      value: item.value,
    }
    if (item.kind === 'paint') {
      if (item.strokes?.length) {
        next.strokes = item.strokes
        delete next.effects
        needsSchema12 = true
      } else {
        delete next.strokes
      }
    } else {
      delete next.strokes
      delete next.effects
    }
    system.styles[item.id] = next
    if (item.kind === 'text') {
      if (item.fontSource) {
        ;(system.fontSources ??= {})[item.id] = { style: item.fontSource }
      } else if (system.fontSources && Object.hasOwn(system.fontSources, item.id)) {
        delete system.fontSources[item.id]
        if (!Object.keys(system.fontSources).length) delete system.fontSources
      }
    }
    if (item.description) {
      const containers = system.sketchContainers ??= {}
      const rawFidelity = containers.sharedStyleFidelity
      if (rawFidelity !== undefined && !isRecord(rawFidelity)) throw new Error('共享样式保真记录无效')
      const fidelity: Record<string, unknown> = isRecord(rawFidelity) ? rawFidelity : {}
      const prior = Object.hasOwn(fidelity, item.id) ? fidelity[item.id] : undefined
      fidelity[item.id] = { ...(isRecord(prior) ? prior : {}), userDescription: item.description }
      containers.sharedStyleFidelity = fidelity
    }
  }
  if (needsSchema12 && doc.schemaVersion < 12) doc.schemaVersion = 12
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
  const ownCollection = Object.hasOwn(system.collections, collectionId) ? system.collections[collectionId] : undefined
  if (ownCollection?.extendsCollectionId) {
    for (const ancestorId of collectionInheritanceChain(system, collectionId).slice(1)) {
      const inherited = findByName(system, ancestorId, body, index) || findDotted(system, ancestorId, body, index)
      if (inherited) return inherited
    }
  }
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
  const components = Array.isArray(record.components) ? record.components : undefined
  // Per W3C DTCG 2025.10 §4.2, colorSpace + components + alpha are authoritative;
  // optional `hex` is only an sRGB fallback when structured components are absent.
  if (components && components.length === 3) {
    const channel = (item: unknown): number | undefined => {
      const value = typeof item === 'number'
        ? item
        : (item && typeof item === 'object' && typeof (item as { value?: unknown }).value === 'number'
          ? (item as { value: number }).value
          : undefined)
      return value !== undefined && Number.isFinite(value) && Math.abs(value) <= 65504 ? value : undefined
    }
    const rgb = components.map(channel)
    if (rgb.some(item => item === undefined)) return
    const channels = rgb as number[]
    let alpha = 1
    if (record.alpha !== undefined) {
      if (typeof record.alpha !== 'number' || !Number.isFinite(record.alpha) || record.alpha < 0 || record.alpha > 1) return
      alpha = record.alpha
    }
    const space = String(record.colorSpace || 'srgb').toLowerCase()
    if (space === 'display-p3' || space === 'p3')
      return `color(display-p3 ${channels.map(roundTokenNumber).join(' ')} / ${roundTokenNumber(alpha)})`
    if (space === 'srgb' || space === 'rgb') {
      if (alpha !== 1 || channels.some(item => item < 0 || item > 1))
        return `color(srgb ${channels.map(roundTokenNumber).join(' ')} / ${roundTokenNumber(alpha)})`
      const hex = channels
        .map(item => Math.round(item * 255).toString(16).padStart(2, '0'))
        .join('')
      return `#${hex}`
    }
    if ((colorSpaces as readonly string[]).includes(space))
      return `color(${space} ${channels.map(roundTokenNumber).join(' ')} / ${roundTokenNumber(alpha)})`
    return
  }
  if (typeof record.hex === 'string' && /^#[0-9a-f]{6,8}$/i.test(record.hex)) {
    const hex = record.hex.toLowerCase()
    const hexAlpha = hex.length === 9 ? parseInt(hex.slice(7, 9), 16) / 255 : 1
    let alpha = hexAlpha
    if (record.alpha !== undefined) {
      if (typeof record.alpha !== 'number' || !Number.isFinite(record.alpha) || record.alpha < 0 || record.alpha > 1) return
      alpha = record.alpha
    }
    if (alpha !== 1) {
      const channels = [1, 3, 5].map(i => roundTokenNumber(parseInt(hex.slice(i, i + 2), 16) / 255))
      return `color(srgb ${channels.join(' ')} / ${roundTokenNumber(alpha)})`
    }
    return hex.slice(0, 7)
  }
  return
}
