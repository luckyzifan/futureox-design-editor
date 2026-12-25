// Local-only Make Kit persistent store (`design-make-kits.json`).
// Strictly validates bounded kit fields, writes atomically mode 0o600, and
// fails closed on corrupt files without overwriting existing data.
import { randomUUID } from 'node:crypto'
import { createAtomicJsonStore, createHostErrorFormatter } from './atomic-json-store.mjs'

const MAX_KITS = 24
const MAX_FILE_BYTES = 4 * 1024 * 1024
const KIT_ID = /^kit-[A-Za-z0-9_-]{4,80}$/
const fail = createHostErrorFormatter('MAKE_KITS', 'Make Kit 操作失败')
const CORRUPT_CODE = 'MAKE_KITS_CORRUPT'
const CORRUPT_MESSAGE = '本机 Make Kits 文件已损坏，未覆盖现有内容。'
const INVALID_MESSAGE = '本机 Make Kits 文件格式无效，未覆盖现有内容。'
const KIT_KEYS = new Set(['version', 'id', 'name', 'description', 'enabled', 'createdAt', 'updatedAt', 'library', 'specs', 'codebase'])

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key)
const text = (value, max, allowEmpty = true) => typeof value === 'string' && value.length <= max && (allowEmpty || value.trim().length > 0)
const stringList = (value, maxItems, maxChars) => Array.isArray(value) && value.length <= maxItems && value.every(item => text(item, maxChars))
const finiteNumber = value => typeof value === 'number' && Number.isFinite(value)
const nonNegativeInt = value => Number.isSafeInteger(value) && value >= 0

function validLibrary(raw) {
  if (!plain(raw)) return false
  if (!text(raw.sourceDocumentName, 160) || !finiteNumber(raw.extractedAt)) return false
  if (!Array.isArray(raw.colors) || raw.colors.length > 60) return false
  for (const color of raw.colors) {
    if (!plain(color) || !text(color.name, 160) || !text(color.value, 80)) return false
    if (color.count !== undefined && !nonNegativeInt(color.count)) return false
  }
  if (!Array.isArray(raw.variables) || raw.variables.length > 120) return false
  for (const variable of raw.variables) {
    if (!plain(variable) || !text(variable.name, 160) || !text(variable.collection, 80) || !text(variable.kind, 40) || !text(variable.value, 180)) return false
  }
  if (!Array.isArray(raw.styles) || raw.styles.length > 80) return false
  for (const style of raw.styles) {
    if (!plain(style) || !text(style.name, 160) || !text(style.kind, 40)) return false
  }
  if (!plain(raw.typography) || !stringList(raw.typography.fonts, 12, 120) || !Array.isArray(raw.typography.sizes)) return false
  if (!raw.typography.sizes.every(size => finiteNumber(size) && size > 0 && size < 2000)) return false
  if (!Array.isArray(raw.components) || raw.components.length > 160) return false
  for (const component of raw.components) {
    if (!plain(component) || !text(component.id, 128) || !text(component.name, 160) || !text(component.kind, 40)) return false
    if (!['component', 'component-set', 'instance'].includes(component.role)) return false
  }
  return true
}

function validSpecs(raw) {
  if (!Array.isArray(raw) || raw.length > 12) return false
  let total = 0
  for (const spec of raw) {
    if (!plain(spec) || !text(spec.id, 80, false) || !text(spec.title, 160, false) || !text(spec.content, 120_000) || !stringList(spec.tags, 12, 40)) return false
    total += spec.content.length
    if (total > 240_000) return false
  }
  return true
}

function validCodebase(raw) {
  if (raw === null || raw === undefined) return true
  if (!plain(raw)) return false
  if (!text(raw.rootName, 120, false) || !text(raw.packageName, 120) || !text(raw.packageVersion, 60)) return false
  const rows = (value, maxItems) => Array.isArray(value) && value.length <= maxItems &&
    value.every(row => plain(row) && text(row.name, 120, false) && text(row.version, 120))
  if (!rows(raw.dependencies, 100) || !rows(raw.devDependencies, 100)) return false
  if (!Array.isArray(raw.scripts) || raw.scripts.length > 40 || !raw.scripts.every(row => plain(row) && text(row.name, 80, false) && text(row.command, 240))) return false
  if (!Array.isArray(raw.components) || raw.components.length > 120) return false
  for (const component of raw.components) {
    if (!plain(component) || !text(component.name, 120, false) || !text(component.path, 240, false) || !text(component.kind, 40)) return false
    if (!stringList(component.exports, 24, 120) || !stringList(component.props, 32, 120)) return false
    if (component.source !== undefined && !text(component.source, 4000)) return false
  }
  if (!Array.isArray(raw.tokens) || raw.tokens.length > 160) return false
  for (const token of raw.tokens) {
    if (!plain(token) || !text(token.name, 120, false) || !text(token.value, 160) || !['color', 'length', 'font', 'other'].includes(token.kind) || !stringList(token.files, 8, 240)) return false
  }
  if (!Array.isArray(raw.codeConnect) || raw.codeConnect.length > 200) return false
  for (const link of raw.codeConnect) {
    if (!plain(link) || !text(link.componentName, 120, false) || !text(link.path, 240, false) || !text(link.nodeId, 128, false) || !text(link.label, 128) || !text(link.source, 2048)) return false
    if (link.snippet !== undefined && !text(link.snippet, 2000)) return false
  }
  if (!nonNegativeInt(raw.filesScanned) || !nonNegativeInt(raw.bytesScanned) || !nonNegativeInt(raw.skipped) || typeof raw.truncated !== 'boolean') return false
  return true
}

export function normalizeStoredMakeKit(raw) {
  if (!plain(raw) || raw.version !== 1) return null
  for (const key of Object.keys(raw)) if (!KIT_KEYS.has(key)) return null
  if (!KIT_ID.test(raw.id) || !text(raw.name, 120, false) || !text(raw.description, 500)) return null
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
          const normalized = normalizeStoredMakeKit(incoming)
          if (!normalized) return fail(Object.assign(new Error('Make Kit 字段无效或超过本地上限。'), { code: 'MAKE_KITS_INVALID' }))
          const kit = normalized.id ? normalized : { ...normalized, id: `kit-${makeId()}` }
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
