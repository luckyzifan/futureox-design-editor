import { emptySystem } from './design-system'
import type { Editor } from './engine'
import type { DesignDocument } from './model'

/** Document-level metadata stored in the existing extensible Sketch container
 * map so local binary saves and history preserve it without changing the
 * authored document schema. The Rust Sketch exporter skips this private key. */
export const SKETCH_DOCUMENT_SETTINGS_KEY = 'sketchDocumentSettings'
export type SketchDocumentType = 'standard' | 'library' | 'template'
export type SketchDocumentSettings = {
  documentType?: SketchDocumentType
  documentLibraries?: Record<string, boolean>
}
export const SKETCH_DOCUMENT_TYPES: readonly SketchDocumentType[] = ['standard', 'library', 'template']

function normalizeSettings(raw: unknown): SketchDocumentSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const value = raw as SketchDocumentSettings
  const settings: SketchDocumentSettings = {}
  if (value.documentType === 'standard' || value.documentType === 'library' || value.documentType === 'template') {
    if (value.documentType !== 'standard') settings.documentType = value.documentType
  }
  if (value.documentLibraries && typeof value.documentLibraries === 'object' && !Array.isArray(value.documentLibraries)) {
    const libraries: Record<string, boolean> = {}
    for (const [id, enabled] of Object.entries(value.documentLibraries)) {
      if (typeof id !== 'string' || !id || id.length > 128 || typeof enabled !== 'boolean') continue
      libraries[id.toLowerCase()] = enabled
    }
    if (Object.keys(libraries).length) settings.documentLibraries = libraries
  }
  return settings
}

export function sketchDocumentSettings(doc: DesignDocument): SketchDocumentSettings {
  return normalizeSettings(doc.designSystem?.sketchContainers?.[SKETCH_DOCUMENT_SETTINGS_KEY])
}

export function sketchDocumentType(doc: DesignDocument): SketchDocumentType {
  return sketchDocumentSettings(doc).documentType ?? 'standard'
}

export function isSketchDocumentLibraryDisabled(doc: DesignDocument, id: string): boolean {
  return sketchDocumentSettings(doc).documentLibraries?.[id.toLowerCase()] === false
}

function writeSettings(doc: DesignDocument, settings: SketchDocumentSettings) {
  const system = doc.designSystem ?? (doc.designSystem = emptySystem())
  const containers = (system.sketchContainers ??= {})
  const next = normalizeSettings(settings)
  if (next.documentType || next.documentLibraries) containers[SKETCH_DOCUMENT_SETTINGS_KEY] = next
  else delete containers[SKETCH_DOCUMENT_SETTINGS_KEY]
  if (!Object.keys(containers).length) delete system.sketchContainers
  if (doc.schemaVersion < 4) doc.schemaVersion = 4 as DesignDocument['schemaVersion']
}

/** Mutate a draft in an existing Editor transaction. */
export function setSketchDocumentTypeInDraft(doc: DesignDocument, type: SketchDocumentType) {
  if (!SKETCH_DOCUMENT_TYPES.includes(type)) return
  const settings = sketchDocumentSettings(doc)
  if (type === 'standard') delete settings.documentType
  else settings.documentType = type
  writeSettings(doc, settings)
}

export function setSketchDocumentLibraryDisabledInDraft(doc: DesignDocument, id: string, disabled: boolean) {
  const key = id.toLowerCase()
  const settings = sketchDocumentSettings(doc)
  const libraries = { ...(settings.documentLibraries ?? {}) }
  if (disabled) libraries[key] = false
  else delete libraries[key]
  if (Object.keys(libraries).length) settings.documentLibraries = libraries
  else delete settings.documentLibraries
  writeSettings(doc, settings)
}

export function setSketchDocumentType(editor: Editor, type: SketchDocumentType): boolean {
  if (!SKETCH_DOCUMENT_TYPES.includes(type)) return false
  if (sketchDocumentType(editor.state.doc) === type) return true
  const result = editor.change('更改文档类型', draft => {
    setSketchDocumentTypeInDraft(draft, type)
  })
  return result.status === 'committed' || result.status === 'unchanged'
}

export function renameSketchDocument(editor: Editor, raw: string): boolean {
  const name = raw.trim()
  if (!name || name.length > 200) return false
  if (editor.state.doc.name === name) return true
  const result = editor.change('重命名文档', draft => {
    draft.name = name
  })
  return result.status === 'committed'
}
