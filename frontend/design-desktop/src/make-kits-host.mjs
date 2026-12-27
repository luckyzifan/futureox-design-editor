// Local-only Make Kit persistent store (`design-make-kits.json`).
// Strictly validates bounded kit fields, writes atomically mode 0o600, and
// fails closed on corrupt files without overwriting existing data.
import { randomUUID } from 'node:crypto'
import { createAtomicJsonStore, createHostErrorFormatter } from './atomic-json-store.mjs'

const MAX_KITS = 24
const MAX_FILE_BYTES = 4 * 1024 * 1024
const MAX_TYPOGRAPHY_SIZES = 40
const KIT_ID = /^kit-[A-Za-z0-9_-]{4,80}$/
const CONTROL_RE = /[\u0000-\u001f\u007f]/
const MULTILINE_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
const fail = createHostErrorFormatter('MAKE_KITS', 'Make Kit 操作失败')
const CORRUPT_CODE = 'MAKE_KITS_CORRUPT'
const CORRUPT_MESSAGE = '本机 Make Kits 文件已损坏，未覆盖现有内容。'
const INVALID_MESSAGE = '本机 Make Kits 文件格式无效，未覆盖现有内容。'
const KIT_KEYS = new Set(['version', 'id', 'name', 'description', 'enabled', 'createdAt', 'updatedAt', 'library', 'specs', 'codebase'])
const LIBRARY_KEYS = new Set(['sourceDocumentName', 'extractedAt', 'colors', 'variables', 'styles', 'typography', 'components'])
const LIBRARY_COLOR_KEYS = new Set(['name', 'value', 'count'])
const LIBRARY_VARIABLE_KEYS = new Set(['name', 'collection', 'kind', 'value'])
const LIBRARY_STYLE_KEYS = new Set(['name', 'kind'])
const LIBRARY_TYPOGRAPHY_KEYS = new Set(['fonts', 'sizes'])
const LIBRARY_COMPONENT_KEYS = new Set(['id', 'name', 'kind', 'role'])
const SPEC_KEYS = new Set(['id', 'title', 'content', 'tags'])
const CODEBASE_KEYS = new Set(['rootName', 'packageName', 'packageVersion', 'dependencies', 'devDependencies', 'scripts', 'components', 'tokens', 'codeConnect', 'filesScanned', 'bytesScanned', 'skipped', 'truncated'])
const CODEBASE_DEP_KEYS = new Set(['name', 'version'])
const CODEBASE_SCRIPT_KEYS = new Set(['name', 'command'])
const CODEBASE_COMPONENT_KEYS = new Set(['name', 'path', 'kind', 'exports', 'props', 'source'])
const CODEBASE_TOKEN_KEYS = new Set(['name', 'value', 'kind', 'files'])
const CODEBASE_CONNECT_KEYS = new Set(['componentName', 'path', 'nodeId', 'label', 'source', 'snippet'])

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key)
const hasOnlyKeys = (value, allowed) => plain(value) && Object.keys(value).every(key => allowed.has(key))
const text = (value, max, allowEmpty = true) =>
  typeof value === 'string' && value.length <= max && !CONTROL_RE.test(value) && (allowEmpty || value.trim().length > 0)
const multilineText = (value, max, allowEmpty = true) =>
  typeof value === 'string' && value.length <= max && !MULTILINE_CONTROL_RE.test(value) && (allowEmpty || value.trim().length > 0)
const stringList = (value, maxItems, maxChars) => Array.isArray(value) && value.length <= maxItems && value.every(item => text(item, maxChars))
const safeRelativePath = (value, max) => {
  if (!text(value, max, false)) return false
  if (value.startsWith('/') || value.startsWith('\\') || /^[A-Za-z]:/.test(value)) return false
  return value.split(/[\\/]/).every(segment => segment !== '' && segment !== '.' && segment !== '..')
}
const finiteNumber = value => typeof value === 'number' && Number.isFinite(value)
const nonNegativeInt = value => Number.isSafeInteger(value) && value >= 0

function validLibrary(raw) {
  if (!hasOnlyKeys(raw, LIBRARY_KEYS)) return false
  if (!text(raw.sourceDocumentName, 160) || !finiteNumber(raw.extractedAt)) return false
  if (!Array.isArray(raw.colors) || raw.colors.length > 60) return false
  for (const color of raw.colors) {
    if (!hasOnlyKeys(color, LIBRARY_COLOR_KEYS) || !text(color.name, 160) || !text(color.value, 80)) return false
    if (color.count !== undefined && !nonNegativeInt(color.count)) return false
  }
  if (!Array.isArray(raw.variables) || raw.variables.length > 120) return false
  for (const variable of raw.variables) {
    if (!hasOnlyKeys(variable, LIBRARY_VARIABLE_KEYS) || !text(variable.name, 160) || !text(variable.collection, 80) || !text(variable.kind, 40) || !text(variable.value, 180)) return false
  }
  if (!Array.isArray(raw.styles) || raw.styles.length > 80) return false
  for (const style of raw.styles) {
    if (!hasOnlyKeys(style, LIBRARY_STYLE_KEYS) || !text(style.name, 160) || !text(style.kind, 40)) return false
  }
  if (!hasOnlyKeys(raw.typography, LIBRARY_TYPOGRAPHY_KEYS) || !stringList(raw.typography.fonts, 12, 120) ||
      !Array.isArray(raw.typography.sizes) || raw.typography.sizes.length > MAX_TYPOGRAPHY_SIZES) return false
  if (!raw.typography.sizes.every(size => finiteNumber(size) && size > 0 && size < 2000)) return false
  if (!Array.isArray(raw.components) || raw.components.length > 160) return false
  for (const component of raw.components) {
    if (!hasOnlyKeys(component, LIBRARY_COMPONENT_KEYS) || !text(component.id, 128) || !text(component.name, 160) || !text(component.kind, 40)) return false
    if (!['component', 'component-set', 'instance'].includes(component.role)) return false
  }
  return true
}

function validSpecs(raw) {
  if (!Array.isArray(raw) || raw.length > 12) return false
  let total = 0
  for (const spec of raw) {
    if (!hasOnlyKeys(spec, SPEC_KEYS) || !text(spec.id, 80, false) || !text(spec.title, 160, false) || !multilineText(spec.content, 120_000) || !stringList(spec.tags, 12, 40)) return false
    total += spec.content.length
    if (total > 240_000) return false
  }
  return true
}

function validCodebase(raw) {
  if (raw === null || raw === undefined) return true
  if (!hasOnlyKeys(raw, CODEBASE_KEYS)) return false
  if (!text(raw.rootName, 120, false) || !text(raw.packageName, 120) || !text(raw.packageVersion, 60)) return false
  const rows = (value, maxItems) => Array.isArray(value) && value.length <= maxItems &&
    value.every(row => hasOnlyKeys(row, CODEBASE_DEP_KEYS) && text(row.name, 120, false) && text(row.version, 120))
  if (!rows(raw.dependencies, 100) || !rows(raw.devDependencies, 100)) return false
  if (!Array.isArray(raw.scripts) || raw.scripts.length > 40 ||
      !raw.scripts.every(row => hasOnlyKeys(row, CODEBASE_SCRIPT_KEYS) && text(row.name, 80, false) && text(row.command, 240))) return false
  if (!Array.isArray(raw.components) || raw.components.length > 120) return false
  for (const component of raw.components) {
    if (!hasOnlyKeys(component, CODEBASE_COMPONENT_KEYS) || !text(component.name, 120, false) || !safeRelativePath(component.path, 240) || !text(component.kind, 40)) return false
    if (!stringList(component.exports, 24, 120) || !stringList(component.props, 32, 120)) return false
    if (component.source !== undefined && !multilineText(component.source, 4000)) return false
  }
  if (!Array.isArray(raw.tokens) || raw.tokens.length > 160) return false
  for (const token of raw.tokens) {
    if (!hasOnlyKeys(token, CODEBASE_TOKEN_KEYS) || !text(token.name, 120, false) || !text(token.value, 160) ||
        !['color', 'length', 'font', 'other'].includes(token.kind) ||
        !Array.isArray(token.files) || token.files.length > 8 || !token.files.every(file => safeRelativePath(file, 240))) return false
  }
  if (!Array.isArray(raw.codeConnect) || raw.codeConnect.length > 200) return false
  for (const link of raw.codeConnect) {
    if (!hasOnlyKeys(link, CODEBASE_CONNECT_KEYS) || !text(link.componentName, 120, false) || !safeRelativePath(link.path, 240) ||
        !text(link.nodeId, 128, false) || !text(link.label, 128) || !text(link.source, 2048)) return false
    if (link.snippet !== undefined && !multilineText(link.snippet, 2000)) return false
  }
  if (!nonNegativeInt(raw.filesScanned) || !nonNegativeInt(raw.bytesScanned) || !nonNegativeInt(raw.skipped) || typeof raw.truncated !== 'boolean') return false
  return true
}

export function normalizeStoredMakeKit(raw) {
  if (!hasOnlyKeys(raw, KIT_KEYS) || raw.version !== 1) return null
  if (typeof raw.id !== 'string' || !KIT_ID.test(raw.id) || !text(raw.name, 120, false) || !multilineText(raw.description, 500)) return null
  if (typeof raw.enabled !== 'boolean' || !finiteNumber(raw.createdAt) || !finiteNumber(raw.updatedAt)) return null
  if (!validLibrary(raw.library) || !validSpecs(raw.specs) || !validCodebase(raw.codebase)) return null
  return { ...raw, codebase: raw.codebase ?? null }
}

export function createMakeKitsHost({ storePath, makeId = randomUUID } = {}) {
  const { load, persist, enqueue } = createAtomicJsonStore({
    storePath,
    emptyState: () => ({ version: 1, kits: [] }),
    normalize: parsed => {
      if (!plain(parsed) || parsed.version !== 1 || !Array.isArray(parsed.kits) || parsed.kits.length > MAX_KITS) {
        throw Object.assign(new Error(INVALID_MESSAGE), { code: CORRUPT_CODE })
      }
      const kits = []
      const ids = new Set()
      for (const entry of parsed.kits) {
        const kit = normalizeStoredMakeKit(entry)
        if (!kit || ids.has(kit.id)) throw Object.assign(new Error(CORRUPT_MESSAGE), { code: CORRUPT_CODE })
        ids.add(kit.id)
        kits.push(kit)
      }
      if (Buffer.byteLength(JSON.stringify({ version: 1, kits }), 'utf8') > MAX_FILE_BYTES) {
        throw Object.assign(new Error(CORRUPT_MESSAGE), { code: CORRUPT_CODE })
      }
      return { version: 1, kits }
    },
    corruptCode: CORRUPT_CODE,
    corruptMessage: CORRUPT_MESSAGE,
    invalidMessage: INVALID_MESSAGE,
  })

  return {
    async list() {
      try {
        const state = await load()
        return { status: 'ok', kits: state.kits }
      } catch (error) {
        return fail(error)
      }
    },
    async save(value) {
      return enqueue(async () => {
        try {
          if (!plain(value) || Object.keys(value).length !== 1 || !own(value, 'kit')) {
            return fail(Object.assign(new Error('Make Kit 参数无效。'), { code: 'MAKE_KITS_INVALID' }))
          }
          const incoming = value.kit
          const candidate = plain(incoming) && (incoming.id === undefined || incoming.id === '')
            ? { ...incoming, id: `kit-${makeId()}` }
            : incoming
          const kit = normalizeStoredMakeKit(candidate)
          if (!kit) return fail(Object.assign(new Error('Make Kit 字段无效或超过本地上限。'), { code: 'MAKE_KITS_INVALID' }))
          const state = await load()
          const existingIndex = state.kits.findIndex(item => item.id === kit.id)
          if (existingIndex < 0 && state.kits.length >= MAX_KITS) {
            return fail(Object.assign(new Error(`本地最多保存 ${MAX_KITS} 个 Make Kit。`), { code: 'MAKE_KITS_LIMIT' }))
          }
          const kits = existingIndex >= 0
            ? state.kits.map(item => item.id === kit.id ? { ...kit, createdAt: item.createdAt } : item)
            : [kit, ...state.kits]
          const next = { version: 1, kits }
          if (Buffer.byteLength(JSON.stringify(next), 'utf8') > MAX_FILE_BYTES) {
            return fail(Object.assign(new Error('本地 Make Kits 存储超过大小上限。'), { code: 'MAKE_KITS_LIMIT' }))
          }
          await persist(next)
          return { status: 'ok', kit }
        } catch (error) {
          return fail(error)
        }
      })
    },
    async remove(value) {
      return enqueue(async () => {
        try {
          if (!plain(value) || Object.keys(value).length !== 1 || !own(value, 'id') || typeof value.id !== 'string' || !KIT_ID.test(value.id)) {
            return fail(Object.assign(new Error('Make Kit 标识无效。'), { code: 'MAKE_KITS_INVALID' }))
          }
          const state = await load()
          const kits = state.kits.filter(item => item.id !== value.id)
          if (kits.length !== state.kits.length) await persist({ version: 1, kits })
          return { status: 'ok' }
        } catch (error) {
          return fail(error)
        }
      })
    },
  }
}
