import { useSyncExternalStore } from 'react'
import type { InterfaceLocale } from './interface-preference'
import {
  clearSketchExportFormatFields,
  setSketchExportAffixMode,
  type ExportAffixMode,
} from './export-metadata'
import {
  exportSuffixHasForbiddenCharacters,
  uid,
  type DesignDocument,
  type DesignNode,
  type ExportSetting,
} from './model'
import { resourceLimits } from './resource-budget'
import { utf8ByteLength } from './shared/encoding'

const FORBIDDEN_PRESET_IDS = new Set(['__proto__', 'prototype', 'constructor'])

function normalizePresetId(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length > 64 || /[\x00-\x1f\x7f]/.test(raw)) return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 64 || FORBIDDEN_PRESET_IDS.has(trimmed)) return undefined
  return trimmed
}

export const EXPORT_PRESETS_STORAGE_KEY = 'forma.custom-export-presets.v1'
export const EXPORT_DEFAULT_PRESET_STORAGE_KEY = 'forma.default-export-preset.v1'
const presetLimits = resourceLimits()
export const MAX_EXPORT_PRESETS = presetLimits.maxExportPresets
export const MAX_ITEMS_PER_PRESET = presetLimits.maxExportPresetItems
export const MAX_EXPORT_PRESETS_BYTES = presetLimits.maxExportPresetsBytes

export const EXPORT_PRESET_FORMATS = [
  'png',
  'jpeg',
  'webp',
  'avif',
  'svg',
  'eps',
  'pdf',
  'pdf-vector',
  'tiff',
  'heic',
] as const

export type ExportPresetFormat = (typeof EXPORT_PRESET_FORMATS)[number]

export type ExportPresetItem = {
  scale: number
  suffix: string
  format: ExportPresetFormat
  mode?: ExportAffixMode
}

export type ExportPreset = {
  id: string
  name: string
  builtin?: boolean
  items: readonly ExportPresetItem[]
}

export const DEFAULT_EXPORT_PRESETS: readonly ExportPreset[] = Object.freeze([
  Object.freeze({
    id: 'ios',
    name: 'iOS (@1x/@2x/@3x)',
    builtin: true,
    items: Object.freeze([
      Object.freeze({ scale: 1, suffix: '', format: 'png' as const, mode: 'suffix' as const }),
      Object.freeze({ scale: 2, suffix: '@2x', format: 'png' as const, mode: 'suffix' as const }),
      Object.freeze({ scale: 3, suffix: '@3x', format: 'png' as const, mode: 'suffix' as const }),
    ]),
  }),
  Object.freeze({
    id: 'android',
    name: 'Android (mdpi–xxxhdpi)',
    builtin: true,
    items: Object.freeze([
      Object.freeze({ scale: 1, suffix: 'mdpi/', format: 'png' as const, mode: 'prefix' as const }),
      Object.freeze({ scale: 1.5, suffix: 'hdpi/', format: 'png' as const, mode: 'prefix' as const }),
      Object.freeze({ scale: 2, suffix: 'xhdpi/', format: 'png' as const, mode: 'prefix' as const }),
      Object.freeze({ scale: 3, suffix: 'xxhdpi/', format: 'png' as const, mode: 'prefix' as const }),
      Object.freeze({ scale: 4, suffix: 'xxxhdpi/', format: 'png' as const, mode: 'prefix' as const }),
    ]),
  }),
  Object.freeze({
    id: 'web',
    name: 'Web (1x/2x WebP+PNG)',
    builtin: true,
    items: Object.freeze([
      Object.freeze({ scale: 1, suffix: '', format: 'png' as const, mode: 'suffix' as const }),
      Object.freeze({ scale: 2, suffix: '@2x', format: 'png' as const, mode: 'suffix' as const }),
      Object.freeze({ scale: 1, suffix: '', format: 'webp' as const, mode: 'suffix' as const }),
      Object.freeze({ scale: 2, suffix: '@2x', format: 'webp' as const, mode: 'suffix' as const }),
    ]),
  }),
])

type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export type ExportPresetErrorCode =
  | 'invalid-name'
  | 'invalid-item'
  | 'invalid-scale'
  | 'invalid-suffix'
  | 'invalid-format'
  | 'max-presets'
  | 'max-items'
  | 'storage-limit'
  | 'not-found'
  | 'import-size'
  | 'import-empty'
  | 'import-invalid'

type CodedPresetError = Error & { code?: ExportPresetErrorCode }

function presetError(
  ErrorCtor: typeof TypeError | typeof RangeError | typeof Error,
  code: ExportPresetErrorCode,
  message: string,
): CodedPresetError {
  const err = new ErrorCtor(message) as CodedPresetError
  err.code = code
  return err
}

const EXPORT_PRESET_ERROR_MESSAGES: Readonly<Record<InterfaceLocale, Readonly<Record<ExportPresetErrorCode, string>>>> = {
  'zh-CN': {
    'invalid-name': '预设名称须为 1–64 个可见字符',
    'invalid-item': '导出规则格式无效',
    'invalid-scale': '导出倍率须在 0.001–128 之间',
    'invalid-suffix': '导出后缀包含不允许的字符或长度超限',
    'invalid-format': '不支持的导出预设格式',
    'max-presets': `最多保存 ${MAX_EXPORT_PRESETS} 个导出预设`,
    'max-items': `每个预设需包含 1–${MAX_ITEMS_PER_PRESET} 条导出规则`,
    'storage-limit': '导出预设超出存储大小限制',
    'not-found': '未找到该导出预设',
    'import-size': '导入的预设 JSON 超出大小限制',
    'import-empty': '预设 JSON 必须为非空数组',
    'import-invalid': '未找到有效的导出预设条目',
  },
  en: {
    'invalid-name': 'Preset name must be 1–64 printable characters',
    'invalid-item': 'Export preset item is invalid',
    'invalid-scale': 'Preset scale must be between 0.001 and 128',
    'invalid-suffix': 'Preset suffix contains invalid characters or is too long',
    'invalid-format': 'Unsupported export preset format',
    'max-presets': `At most ${MAX_EXPORT_PRESETS} export presets are allowed`,
    'max-items': `Each preset must contain 1–${MAX_ITEMS_PER_PRESET} export items`,
    'storage-limit': 'Export presets exceed storage size limit',
    'not-found': 'Export preset not found',
    'import-size': 'Imported preset JSON exceeds storage size limit',
    'import-empty': 'Preset JSON must be a non-empty array',
    'import-invalid': 'No valid export presets found',
  },
}

export function formatExportPresetError(error: unknown, locale: InterfaceLocale): string {
  const code = error && typeof error === 'object' ? (error as CodedPresetError).code : undefined
  if (code && Object.prototype.hasOwnProperty.call(EXPORT_PRESET_ERROR_MESSAGES[locale], code)) {
    return EXPORT_PRESET_ERROR_MESSAGES[locale][code]
  }
  return error instanceof Error ? error.message : String(error)
}

export function normalizePresetName(raw: unknown): string {
  if (typeof raw !== 'string') throw presetError(TypeError, 'invalid-name', 'Preset name must be a string')
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 64 || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw presetError(TypeError, 'invalid-name', 'Preset name must be 1–64 printable characters')
  }
  return trimmed
}

export function normalizePresetItem(raw: unknown): ExportPresetItem {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw presetError(TypeError, 'invalid-item', 'Preset item must be an object')
  }
  const obj = raw as Record<string, unknown>
  const scale = Number(obj.scale)
  if (!Number.isFinite(scale) || scale < 0.001 || scale > 128) {
    throw presetError(TypeError, 'invalid-scale', 'Preset scale must be between 0.001 and 128')
  }
  const suffix = obj.suffix === undefined ? '' : String(obj.suffix)
  if (suffix.length > 40 || exportSuffixHasForbiddenCharacters(suffix)) {
    throw presetError(TypeError, 'invalid-suffix', 'Preset suffix is invalid')
  }
  const rawFormat = obj.format === 'jpg' ? 'jpeg' : obj.format
  if (typeof rawFormat !== 'string' || !EXPORT_PRESET_FORMATS.includes(rawFormat as ExportPresetFormat)) {
    throw presetError(TypeError, 'invalid-format', 'Unsupported export preset format')
  }
  const mode: ExportAffixMode = obj.mode === 'prefix' ? 'prefix' : 'suffix'
  return {
    scale: Number(scale.toFixed(4)),
    suffix,
    format: rawFormat as ExportPresetFormat,
    mode,
  }
}

export function normalizePresetList(raw: unknown): ExportPreset[] {
  if (!Array.isArray(raw)) return cloneDefaultPresets()
  if (raw.length === 0) return []
  const out: ExportPreset[] = []
  const seen = new Set<string>()
  for (const entry of raw) {
    if (out.length >= MAX_EXPORT_PRESETS) break
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const obj = entry as Record<string, unknown>
    try {
      const normalizedId = normalizePresetId(obj.id)
      const id = normalizedId && !seen.has(normalizedId) ? normalizedId : uid()
      const name = normalizePresetName(obj.name)
      if (!Array.isArray(obj.items) || obj.items.length === 0 || obj.items.length > MAX_ITEMS_PER_PRESET) continue
      const items = obj.items.map(normalizePresetItem)
      seen.add(id)
      out.push({
        id,
        name,
        ...(obj.builtin === true ? { builtin: true } : {}),
        items,
      })
    } catch {
      // Skip malformed entry safely.
    }
  }
  return out.length > 0 ? out : cloneDefaultPresets()
}

function cloneDefaultPresets(): ExportPreset[] {
  return DEFAULT_EXPORT_PRESETS.map(preset => ({
    id: preset.id,
    name: preset.name,
    builtin: preset.builtin,
    items: preset.items.map(item => ({ ...item })),
  }))
}

function freezePresets(list: readonly ExportPreset[]): readonly ExportPreset[] {
  return Object.freeze(
    list.map(preset =>
      Object.freeze({
        ...preset,
        items: Object.freeze(preset.items.map(item => Object.freeze({ ...item }))),
      }),
    ),
  )
}

export function createExportPresetsStore(storage: () => PreferenceStorage | undefined) {
  let initialized = false
  let snapshot: readonly ExportPreset[] = DEFAULT_EXPORT_PRESETS
  let defaultPresetId: string | null = null
  let persistence: 'available' | 'session-only' = 'available'
  const listeners = new Set<() => void>()
  let eventWindow: Window | undefined

  const notify = () => {
    for (const listener of [...listeners]) listener()
  }

  const readDefault = (target: PreferenceStorage | undefined) => {
    if (!target) { defaultPresetId = null; return }
    try {
      const raw = normalizePresetId(target.getItem(EXPORT_DEFAULT_PRESET_STORAGE_KEY))
      defaultPresetId = raw && snapshot.some(preset => preset.id === raw) ? raw : null
    } catch {
      defaultPresetId = null
    }
  }

  const read = () => {
    initialized = true
    let raw: string | null = null
    let target: PreferenceStorage | undefined
    try {
      target = storage()
      if (!target) { persistence = 'session-only'; defaultPresetId = null; return }
      raw = target.getItem(EXPORT_PRESETS_STORAGE_KEY)
      persistence = 'available'
    } catch {
      persistence = 'session-only'
      defaultPresetId = null
      return
    }
    if (raw === null) {
      snapshot = DEFAULT_EXPORT_PRESETS
    } else if (utf8ByteLength(raw) > MAX_EXPORT_PRESETS_BYTES) {
      snapshot = DEFAULT_EXPORT_PRESETS
    } else {
      try {
        snapshot = freezePresets(normalizePresetList(JSON.parse(raw)))
      } catch {
        snapshot = DEFAULT_EXPORT_PRESETS
      }
    }
    readDefault(target)
  }

  const commit = (next: readonly ExportPreset[]): boolean => {
    if (next.length > MAX_EXPORT_PRESETS) {
      throw presetError(RangeError, 'max-presets', `At most ${MAX_EXPORT_PRESETS} export presets are allowed`)
    }
    const serialized = JSON.stringify(next)
    if (utf8ByteLength(serialized) > MAX_EXPORT_PRESETS_BYTES) {
      throw presetError(RangeError, 'storage-limit', 'Export presets exceed storage size limit')
    }
    snapshot = freezePresets(next)
    let persisted = false
    try {
      const target = storage()
      target?.setItem(EXPORT_PRESETS_STORAGE_KEY, serialized)
      persisted = !!target
    } catch {
      // Storage denial keeps session presets usable.
    }
    persistence = persisted ? 'available' : 'session-only'
    notify()
    return persisted
  }

  const onStorage = (event: StorageEvent) => {
    if (event.key !== EXPORT_PRESETS_STORAGE_KEY && event.key !== EXPORT_DEFAULT_PRESET_STORAGE_KEY && event.key !== null) return
    if (event.storageArea) {
      try { if (event.storageArea !== storage()) return } catch { return }
    }
    read()
    notify()
  }

  const getSnapshot = () => {
    if (!initialized) read()
    return snapshot
  }

  return {
    getSnapshot,
    getPersistenceSnapshot: () => {
      if (!initialized) read()
      return persistence
    },
    getDefaultPresetId(): string | null {
      if (!initialized) read()
      return defaultPresetId
    },
    getDefaultPreset(): ExportPreset | undefined {
      if (!initialized) read()
      return defaultPresetId ? snapshot.find(preset => preset.id === defaultPresetId) : undefined
    },
    setDefaultPreset(id: string | null): boolean {
      const current = getSnapshot()
      if (id !== null) {
        const cleanId = normalizePresetId(id)
        if (!cleanId || cleanId !== id || !current.some(preset => preset.id === id)) {
          throw presetError(Error, 'not-found', '未找到该导出预设')
        }
      }
      defaultPresetId = id
      let persisted = false
      try {
        const target = storage()
        if (target) {
          if (id === null) target.removeItem(EXPORT_DEFAULT_PRESET_STORAGE_KEY)
          else target.setItem(EXPORT_DEFAULT_PRESET_STORAGE_KEY, id)
          persisted = true
        }
      } catch {
        persisted = false
      }
      persistence = persisted ? 'available' : 'session-only'
      notify()
      return persisted
    },
    createPreset(name: string, items: readonly ExportPresetItem[]): ExportPreset {
      const current = getSnapshot()
      if (current.length >= MAX_EXPORT_PRESETS) {
        throw presetError(RangeError, 'max-presets', `最多保存 ${MAX_EXPORT_PRESETS} 个导出预设`)
      }
      const cleanName = normalizePresetName(name)
      if (!Array.isArray(items) || items.length === 0 || items.length > MAX_ITEMS_PER_PRESET) {
        throw presetError(RangeError, 'max-items', `每个预设需包含 1–${MAX_ITEMS_PER_PRESET} 条导出规则`)
      }
      const cleanItems = items.map(normalizePresetItem)
      const preset: ExportPreset = { id: uid(), name: cleanName, items: cleanItems }
      commit([...current, preset])
      return preset
    },
    updatePreset(id: string, patch: { name?: string; items?: readonly ExportPresetItem[] }): ExportPreset {
      const current = getSnapshot()
      const index = current.findIndex(item => item.id === id)
      if (index < 0) throw presetError(Error, 'not-found', '未找到该导出预设')
      const prev = current[index]
      const cleanName = patch.name !== undefined ? normalizePresetName(patch.name) : prev.name
      const cleanItems =
        patch.items !== undefined
          ? (() => {
              if (!Array.isArray(patch.items) || patch.items.length === 0 || patch.items.length > MAX_ITEMS_PER_PRESET) {
                throw presetError(RangeError, 'max-items', `每个预设需包含 1–${MAX_ITEMS_PER_PRESET} 条导出规则`)
              }
              return patch.items.map(normalizePresetItem)
            })()
          : prev.items
      const updated: ExportPreset = { ...prev, name: cleanName, items: cleanItems }
      const next = [...current]
      next[index] = updated
      commit(next)
      return updated
    },
    renamePreset(id: string, name: string): ExportPreset {
      return this.updatePreset(id, { name })
    },
    deletePreset(id: string): boolean {
      const current = getSnapshot()
      const next = current.filter(item => item.id !== id)
      if (next.length === current.length) return false
      if (defaultPresetId === id) defaultPresetId = null
      commit(next)
      if (!defaultPresetId) {
        try { storage()?.removeItem(EXPORT_DEFAULT_PRESET_STORAGE_KEY) } catch (error) { void error }
      }
      return true
    },
    reset(): boolean {
      snapshot = DEFAULT_EXPORT_PRESETS
      defaultPresetId = null
      let persisted = false
      try {
        const target = storage()
        target?.removeItem(EXPORT_PRESETS_STORAGE_KEY)
        target?.removeItem(EXPORT_DEFAULT_PRESET_STORAGE_KEY)
        persisted = !!target
      } catch {
        // Session fallback.
      }
      persistence = persisted ? 'available' : 'session-only'
      notify()
      return persisted
    },
    exportJson(): string {
      return JSON.stringify(getSnapshot(), null, 2)
    },
    importJson(raw: string): { imported: number; total: number } {
      if (typeof raw !== 'string' || raw.length > MAX_EXPORT_PRESETS_BYTES || utf8ByteLength(raw) > MAX_EXPORT_PRESETS_BYTES) {
        throw presetError(RangeError, 'import-size', '导入的预设 JSON 超出大小限制')
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(raw) as unknown
      } catch {
        throw presetError(TypeError, 'import-invalid', '未找到有效的导出预设条目')
      }
      if (!Array.isArray(parsed) || parsed.length === 0) {
        throw presetError(TypeError, 'import-empty', '预设 JSON 必须为非空数组')
      }
      const current = [...getSnapshot()]
      if (parsed.length > MAX_EXPORT_PRESETS - current.length) {
        throw presetError(RangeError, 'max-presets', `最多保存 ${MAX_EXPORT_PRESETS} 个导出预设`)
      }
      const existingIds = new Set(current.map(p => p.id))
      // Unlike recovery from old storage, an explicit import must succeed in full.
      for (const entry of parsed) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          throw presetError(TypeError, 'invalid-item', '导出规则格式无效')
        }
        const obj = entry as Record<string, unknown>
        const name = normalizePresetName(obj.name)
        if (!Array.isArray(obj.items) || obj.items.length === 0 || obj.items.length > MAX_ITEMS_PER_PRESET) {
          throw presetError(RangeError, 'max-items', `每个预设需包含 1–${MAX_ITEMS_PER_PRESET} 条导出规则`)
        }
        const items = obj.items.map(normalizePresetItem)
        const normalizedId = normalizePresetId(obj.id)
        const id = normalizedId && !existingIds.has(normalizedId) ? normalizedId : uid()
        existingIds.add(id)
        current.push({ id, name, items })
      }
      commit(current)
      return { imported: parsed.length, total: current.length }
    },
    subscribe(listener: () => void) {
      getSnapshot()
      listeners.add(listener)
      if (listeners.size === 1 && typeof window !== 'undefined') {
        eventWindow = window
        eventWindow.addEventListener('storage', onStorage)
      }
      return () => {
        listeners.delete(listener)
        if (!listeners.size) {
          eventWindow?.removeEventListener('storage', onStorage)
          eventWindow = undefined
        }
      }
    },
  }
}

export const exportPresetsPreference = createExportPresetsStore(() =>
  typeof localStorage === 'undefined' ? undefined : localStorage,
)

export function useExportPresets(): readonly ExportPreset[] {
  return useSyncExternalStore(
    exportPresetsPreference.subscribe,
    exportPresetsPreference.getSnapshot,
    () => DEFAULT_EXPORT_PRESETS,
  )
}

export function useDefaultExportPresetId(): string | null {
  return useSyncExternalStore(
    exportPresetsPreference.subscribe,
    exportPresetsPreference.getDefaultPresetId,
    () => null,
  )
}

/** Apply any built-in or custom ExportPreset to a DesignNode atomically inside an editor mutation. */
/** Apply the host-owned default export preset when one is selected. Returns
 * false so callers can fall back to the original 1x PNG default. */
export function applyDefaultExportPreset(doc: DesignDocument, target: DesignNode): boolean {
  const preset = exportPresetsPreference.getDefaultPreset()
  if (!preset) return false
  applyExportPresetToNode(doc, target, preset)
  return true
}

export function applyExportPresetToNode(
  doc: DesignDocument,
  target: DesignNode,
  preset: ExportPreset,
): void {
  clearSketchExportFormatFields(doc, target)
  target.exportSettings = preset.items.map(item => ({
    id: uid(),
    format: item.format as ExportSetting['format'],
    scale: item.scale,
    suffix: item.suffix,
  }))
  preset.items.forEach((item, index) => {
    setSketchExportAffixMode(doc, target, index, item.mode === 'prefix' ? 'prefix' : 'suffix')
  })
  const needsSchema10 = target.exportSettings.some(
    item => item.format !== 'png' && item.format !== 'svg',
  )
  const minSchema = needsSchema10 ? 10 : 8
  if (doc.schemaVersion < minSchema) doc.schemaVersion = minSchema
}
