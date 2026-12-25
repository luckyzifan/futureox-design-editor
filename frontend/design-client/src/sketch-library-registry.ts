import { installLibrary, type LibraryPackage } from './design-system'
import type { Editor } from './engine'
import { validateDocument, type DesignDocument } from './model'
import { isSketchDocumentLibraryDisabled } from './sketch-document-settings'
import {
  builtinSketchLibrary,
  builtinSketchLibraryPackage,
  builtinSketchLibraryRecord,
  builtinSketchLibraryRecords,
} from './sketch-builtin-libraries'
import { pickedFileSourceToken } from './host-picked-files'

export {
  applyBuiltinSketchLibraries,
  BUILTIN_SKETCH_LIBRARIES,
  builtinSketchLibraries,
  builtinSketchLibrary,
  builtinSketchLibraryName,
  builtinSketchLibraryPackage,
  builtinSketchLibraryRecords,
  installBuiltinSketchLibrariesIntoDocument,
} from './sketch-builtin-libraries'

export const SKETCH_LIBRARY_REGISTRY_KEY = 'forma.sketch-libraries.v1'
const MAX_RETAINED_FILES = 32
const MAX_RETAINED_BYTES = 64 * 1024 * 1024

export type SketchLibraryRecord = {
  id: string
  name: string
  version: number
  digest: string
  enabled: boolean
  sourceName?: string
  sourceSize?: number
  sourceModified?: number
  sourceHash?: string
  sourceToken?: string
  workingId?: string
  updatedAt: number
  packageJson?: string
}

export type SketchLibrarySource = {
  file?: File
  workingId?: string
  packageJson?: string
}

type Persisted = { version: 1; libraries: SketchLibraryRecord[] }

type RegistryStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const files = new Map<string, SketchLibrarySource>()
const retainedPackages = new Map<string, string>()
const MAX_RETAINED_PACKAGES = 8
let records: SketchLibraryRecord[] = []
let snapshot: readonly SketchLibraryRecord[] = []
let loaded = false
let revision = 0
let lastStoredRaw: string | null | undefined
const listeners = new Set<() => void>()

function storage(): RegistryStorage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined
  }
}

export function sketchLibraryKey(id: string, digest: string) {
  return `${id.toLowerCase()}:${digest}`
}

function normalizeStoredRecord(raw: unknown): SketchLibraryRecord | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const value = raw as Partial<SketchLibraryRecord>
  if (
    typeof value.id !== 'string' ||
    !value.id ||
    typeof value.name !== 'string' ||
    typeof value.digest !== 'string' ||
    !Number.isSafeInteger(value.version) ||
    (value.version as number) < 1
  ) {
    return undefined
  }
  const record: SketchLibraryRecord = {
    id: value.id,
    name: value.name,
    version: value.version as number,
    digest: value.digest,
    enabled: value.enabled !== false,
    updatedAt: typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt) ? value.updatedAt : Date.now(),
  }
  if (typeof value.sourceName === 'string') record.sourceName = value.sourceName
  if (typeof value.sourceSize === 'number' && Number.isFinite(value.sourceSize)) record.sourceSize = value.sourceSize
  if (typeof value.sourceModified === 'number' && Number.isFinite(value.sourceModified)) record.sourceModified = value.sourceModified
  if (typeof value.sourceHash === 'string') record.sourceHash = value.sourceHash
  if (typeof value.sourceToken === 'string' && /^[0-9a-f-]{36}$/i.test(value.sourceToken)) record.sourceToken = value.sourceToken
  if (typeof value.workingId === 'string' && value.workingId) record.workingId = value.workingId
  if (typeof value.packageJson === 'string' && value.packageJson.length <= 32 * 1024 * 1024) {
    try {
      const pkg = JSON.parse(value.packageJson) as LibraryPackage
      if (
        pkg?.format === 'forma-library' &&
        pkg.id === record.id &&
        pkg.digest === record.digest &&
        pkg.version === record.version &&
        typeof pkg.name === 'string'
      ) {
        validateDocument(pkg.document)
        record.packageJson = value.packageJson
      }
    } catch {
      record.packageJson = undefined
    }
  }
  return record
}

function parseStored(raw: string | null) {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as Partial<Persisted>
    const seen = new Set<string>()
    const next: SketchLibraryRecord[] = []
    for (const entry of Array.isArray(parsed.libraries) ? parsed.libraries : []) {
      const record = normalizeStoredRecord(entry)
      if (!record) continue
      const key = record.id.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      next.push(record)
    }
    return next
  } catch {
    return []
  }
}

function load() {
  if (loaded) return
  loaded = true
  const target = storage()
  if (!target) {
    records = []
    snapshot = []
    lastStoredRaw = null
    return
  }
  let raw: string | null = null
  try {
    raw = target.getItem(SKETCH_LIBRARY_REGISTRY_KEY)
  } catch {
    raw = null
  }
  lastStoredRaw = raw
  records = parseStored(raw)
  snapshot = Object.freeze(records.map(record => ({ ...record })))
}

/** Keep the in-memory snapshot honest when a test or another surface clears or
 * rewrites localStorage without going through this registry. */
function refreshFromStorage() {
  if (!loaded) return
  const target = storage()
  if (!target) return
  let raw: string | null
  try {
    raw = target.getItem(SKETCH_LIBRARY_REGISTRY_KEY)
  } catch {
    return
  }
  if (raw === lastStoredRaw) return
  lastStoredRaw = raw
  records = parseStored(raw)
  revision += 1
  snapshot = Object.freeze(records.map(record => ({ ...record })))
}

function persist() {
  const target = storage()
  if (!target) return false
  const payload: Persisted = { version: 1, libraries: records.map(record => ({ ...record })) }
  try {
    const raw = JSON.stringify(payload)
    target.setItem(SKETCH_LIBRARY_REGISTRY_KEY, raw)
    lastStoredRaw = raw
    return true
  } catch {
    try {
      const raw = JSON.stringify({
        version: 1,
        libraries: records.map(({ packageJson: _packageJson, ...record }) => record),
      })
      target.setItem(SKETCH_LIBRARY_REGISTRY_KEY, raw)
      lastStoredRaw = raw
      return false
    } catch {
      try {
        lastStoredRaw = target.getItem(SKETCH_LIBRARY_REGISTRY_KEY)
      } catch {
        lastStoredRaw = null
      }
      return false
    }
  }
}

function commit() {
  revision += 1
  snapshot = Object.freeze(records.map(record => ({ ...record })))
  persist()
  for (const listener of listeners) listener()
}

function updateFileMap(id: string, digest: string, source: SketchLibrarySource) {
  const key = sketchLibraryKey(id, digest)
  files.delete(key)
  if (source.file || source.workingId) files.set(key, { ...source })
  let retained = 0
  for (const value of files.values()) retained += value.file?.size ?? 0
  while (files.size > MAX_RETAINED_FILES || (files.size > 1 && retained > MAX_RETAINED_BYTES)) {
    const first = files.keys().next().value
    if (first === undefined) break
    const removed = files.get(first)
    retained -= removed?.file?.size ?? 0
    files.delete(first)
  }
}

export function sketchLibrarySourceFile(id: string, digest: string): SketchLibrarySource | undefined {
  const value = files.get(sketchLibraryKey(id, digest))
  if (value) return value
  load()
  refreshFromStorage()
  const record = records.find(item => item.id.toLowerCase() === id.toLowerCase() && item.digest === digest)
  if (record?.workingId || record?.packageJson)
    return {
      ...(record.workingId ? { workingId: record.workingId } : {}),
      ...(record.packageJson ? { packageJson: record.packageJson } : {}),
    }
  return undefined
}

export function sketchLibraryRecords(): readonly SketchLibraryRecord[] {
  load()
  refreshFromStorage()
  return snapshot
}

export function subscribeSketchLibraryRegistry(listener: () => void) {
  load()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function sketchLibraryRegistryRevision() {
  load()
  refreshFromStorage()
  return revision
}

export function sketchLibraryRecord(id: string): SketchLibraryRecord | undefined {
  load()
  refreshFromStorage()
  return records.find(record => record.id.toLowerCase() === id.toLowerCase()) ?? builtinSketchLibraryRecord(id)
}

/** Disabled application-level libraries stay installed but disappear from
 * insert/replace/assets surfaces until re-enabled. Unknown embedded libraries
 * without a registry record stay available. */
export function isSketchLibraryEnabled(id: string): boolean {
  const record = sketchLibraryRecord(id)
  return !record || record.enabled !== false
}

function updateRecord(next: SketchLibraryRecord) {
  const index = records.findIndex(record => record.id.toLowerCase() === next.id.toLowerCase())
  if (index === -1) records = [...records, next]
  else {
    const replacement = [...records]
    replacement[index] = next
    records = replacement
  }
  commit()
}

export type SketchLibraryRegistration = {
  id: string
  name: string
  version: number
  digest: string
  file?: File
  workingId?: string
  package?: LibraryPackage
  enabled?: boolean
  sourceToken?: string
}

function rememberRetainedPackage(id: string, digest: string, packageJson: string | undefined) {
  if (!packageJson) return
  retainedPackages.set(sketchLibraryKey(id, digest), packageJson)
  while (retainedPackages.size > MAX_RETAINED_PACKAGES) {
    const oldest = retainedPackages.keys().next().value
    if (oldest === undefined) break
    retainedPackages.delete(oldest)
  }
}

export function registerSketchLibrary(input: SketchLibraryRegistration): SketchLibraryRecord {
  load()
  refreshFromStorage()
  const existing = records.find(record => record.id.toLowerCase() === input.id.toLowerCase())
  const sameRelease = existing?.digest === input.digest && existing.version === input.version
  const packageJson = input.package ? JSON.stringify(input.package) : sameRelease ? existing?.packageJson : undefined
  const keepExistingVersion = !sameRelease && existing && existing.version > input.version
  if (keepExistingVersion && existing) {
    const updated: SketchLibraryRecord = {
      ...existing,
      enabled: input.enabled ?? existing.enabled,
      ...(input.workingId ? { workingId: input.workingId } : {}),
      updatedAt: Date.now(),
    }
    updateRecord(updated)
    return updated
  }
  if (existing && !sameRelease) rememberRetainedPackage(existing.id, existing.digest, existing.packageJson)
  if (input.package) rememberRetainedPackage(input.id, input.digest, JSON.stringify(input.package))
  if (input.file) {
    updateFileMap(input.id, input.digest, { file: input.file, workingId: input.workingId })
  } else if (input.workingId) {
    updateFileMap(input.id, input.digest, { workingId: input.workingId })
  }
  const sourceToken = input.sourceToken ?? pickedFileSourceToken(input.file) ?? (sameRelease ? existing?.sourceToken : undefined)
  const record: SketchLibraryRecord = {
    id: input.id,
    name: input.name,
    version: input.version,
    digest: input.digest,
    enabled: input.enabled ?? (sameRelease ? existing?.enabled ?? true : true),
    ...(sourceToken ? { sourceToken } : {}),
    ...(input.file
      ? {
          sourceName: input.file.name,
          sourceSize: input.file.size,
          sourceModified: input.file.lastModified,
          sourceHash: input.digest,
        }
      : sameRelease && existing
        ? {
            sourceName: existing.sourceName,
            sourceSize: existing.sourceSize,
            sourceModified: existing.sourceModified,
            sourceHash: existing.sourceHash,
          }
        : {}),
    ...(input.workingId
      ? { workingId: input.workingId }
      : sameRelease && existing?.workingId && !input.file
        ? { workingId: existing.workingId }
        : {}),
    updatedAt: Date.now(),
    ...(packageJson ? { packageJson } : {}),
  }
  updateRecord(record)
  return record
}

export function setSketchLibraryWorkingId(id: string, digest: string, workingId: string) {
  load()
  refreshFromStorage()
  const existing = files.get(sketchLibraryKey(id, digest))
  if (existing) files.set(sketchLibraryKey(id, digest), { ...existing, workingId })
  else updateFileMap(id, digest, { workingId })
  const record = records.find(item => item.id.toLowerCase() === id.toLowerCase() && item.digest === digest)
  if (!record) return
  updateRecord({ ...record, workingId, updatedAt: Date.now() })
}

export function clearSketchLibraryWorkingId(id: string, digest: string) {
  load()
  refreshFromStorage()
  const key = sketchLibraryKey(id, digest)
  const existing = files.get(key)
  if (existing) {
    if (existing.file) files.set(key, { file: existing.file })
    else files.delete(key)
  }
  const record = records.find(item => item.id.toLowerCase() === id.toLowerCase() && item.digest === digest)
  if (!record?.workingId) return
  const { workingId: _workingId, ...rest } = record
  updateRecord({ ...rest, updatedAt: Date.now() })
}

export function setSketchLibraryEnabled(id: string, enabled: boolean) {
  load()
  refreshFromStorage()
  const record = records.find(item => item.id.toLowerCase() === id.toLowerCase())
  if (!record) return false
  updateRecord({ ...record, enabled, updatedAt: Date.now() })
  return true
}

export function removeSketchLibrary(id: string) {
  load()
  refreshFromStorage()
  const target = id.toLowerCase()
  const before = records.length
  records = records.filter(record => record.id.toLowerCase() !== target)
  for (const key of [...files.keys()]) {
    if (key.startsWith(target + ':')) files.delete(key)
  }
  if (records.length !== before) commit()
}

export function sketchLibraryHasUpdate(record: SketchLibraryRecord, source: { size?: number; lastModified?: number; digest?: string }) {
  if (!record) return false
  if (source.digest && source.digest !== record.digest) return true
  if (source.size !== undefined && record.sourceSize !== undefined && source.size !== record.sourceSize) return true
  if (
    source.lastModified !== undefined &&
    record.sourceModified !== undefined &&
    source.lastModified !== record.sourceModified
  ) {
    return true
  }
  return false
}

export function sketchLibraryUpdates(
  installed?: Readonly<Record<string, { digest?: string; version?: number } | undefined>>,
): SketchLibraryRecord[] {
  const records = sketchLibraryRecords()
  const current = installed ?? {}
  return records.filter(record => {
    const key = Object.keys(current).find(id => id.toLowerCase() === record.id.toLowerCase())
    const library = key ? current[key] : undefined
    if (library && (library.digest !== record.digest || (library.version ?? 0) < record.version)) return true
    const file = sketchLibrarySourceFile(record.id, record.digest)?.file
    return !!file && sketchLibraryHasUpdate(record, { size: file.size, lastModified: file.lastModified })
  })
}

function parseRetainedPackage(id: string, digest: string, packageJson: string | undefined): LibraryPackage | undefined {
  if (!packageJson) return undefined
  try {
    const pkg = JSON.parse(packageJson) as LibraryPackage
    if (pkg?.format !== 'forma-library' || pkg.id.toLowerCase() !== id.toLowerCase() || pkg.digest !== digest) return undefined
    validateDocument(pkg.document)
    return pkg
  } catch {
    return undefined
  }
}

function recordPackage(record: SketchLibraryRecord): LibraryPackage | undefined {
  return parseRetainedPackage(record.id, record.digest, record.packageJson)
}

export function sketchLibraryPackage(id: string, digest?: string): LibraryPackage | undefined {
  load()
  refreshFromStorage()
  const record = records.find(
    item => item.id.toLowerCase() === id.toLowerCase() && (digest === undefined || item.digest === digest),
  )
  if (record) return recordPackage(record)
  if (digest) return parseRetainedPackage(id, digest, retainedPackages.get(sketchLibraryKey(id, digest))) ?? builtinSketchLibraryPackage(id, digest)
  return builtinSketchLibraryPackage(id)
}

/** Make enabled application-level libraries available in a local document.
 * Returns the number of libraries installed into this document. */
export function applyRegisteredSketchLibraries(editor: Editor) {
  load()
  refreshFromStorage()
  if (!records.some(record => record.enabled && record.packageJson)) return 0
  let installed = 0
  for (const record of records) {
    if (!record.enabled) continue
    if (isSketchDocumentLibraryDisabled(editor.authoredDocument, record.id)) continue
    const pkg = recordPackage(record)
    if (!pkg) continue
    const doc = editor.authoredDocument
    const current = doc.designSystem?.libraries[record.id]
    if (current?.digest === pkg.digest) continue
    const release = current && current.version >= pkg.version ? { ...pkg, version: current.version + 1 } : pkg
    const isDesignSnapshot = /\.(fig|fd)$/i.test(record.sourceName ?? '')
    try {
      const result = editor.change('同步组件库', draft => {
        installLibrary(draft, release, isDesignSnapshot)
      })
      if (result.status === 'committed') installed += 1
    } catch {
      continue
    }
  }
  return installed
}

export function resetSketchLibraryRegistry() {
  load()
  records = []
  files.clear()
  retainedPackages.clear()
  const target = storage()
  let cleared = false
  if (target) {
    try {
      target.removeItem(SKETCH_LIBRARY_REGISTRY_KEY)
      cleared = true
    } catch {
      cleared = false
    }
  }
  if (cleared) {
    lastStoredRaw = null
    revision += 1
    snapshot = Object.freeze([])
    for (const listener of listeners) listener()
  } else {
    commit()
  }
}

/** Test seam mirroring a fresh renderer process with persisted metadata only. */
export function reloadSketchLibraryRegistryFromStorage() {
  files.clear()
  loaded = false
  load()
  commit()
}

export function resetSketchLibraryRegistryForTests() {
  files.clear()
  retainedPackages.clear()
  loaded = false
  lastStoredRaw = undefined
  records = []
  snapshot = []
  revision += 1
}

export function sketchLibraryDocumentLibraries(doc: DesignDocument) {
  return Object.values(doc.designSystem?.libraries ?? {})
}
