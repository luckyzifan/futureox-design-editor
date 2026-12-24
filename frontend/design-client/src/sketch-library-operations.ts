import { detach } from './components'
import {
  installLibrary,
  librarySourceId,
  prepareDesignLibrary,
  prepareSketchLibrary,
  publishLibrary,
  uninstallLibrary,
  variableValue,
  verifyLibrary,
  type LibraryPackage,
} from './design-system'
import type { Editor } from './engine'
import { exportSketchInWorker, importFileInWorker } from './import-file-worker'
import { ImportOwner, importStep, type ImportRequest } from './import-ownership'
import { commitPendingEdits } from './pending-edits'
import { stripPrototypeVariableReferences } from './prototype-logic'
import type { InterfaceLocale } from './interface-preference'
import { interfacePreference } from './interface-preference'
import { validateDocument, type DesignDocument } from './model'
import { deleteSketchNodeBinding, readSketchNodeBinding } from './sketch-node-bindings'
import { registerLibrarySource } from './sketch-library-links'
import {
  registerSketchLibrary,
  sketchLibraryRecord,
  type SketchLibraryRecord,
} from './sketch-library-registry'
import { setSketchDocumentLibraryDisabledInDraft, setSketchDocumentTypeInDraft, sketchDocumentType } from './sketch-document-settings'

export const SKETCH_LIBRARY_MAX_BYTES = 32 * 1024 * 1024

export function libraryMessage(locale: InterfaceLocale, zh: string, en: string) {
  if (locale === 'en') return en
  return zh
}

/** Open the host file picker for a local library file. Used by command search
 * and workspace entries that are not tied to one rendered input element. */
export function openSketchLibraryFilePicker(editor: Editor, locale: InterfaceLocale) {
  if (typeof document === 'undefined') return false
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.sketch,.fdlib,.fig,.fd'
  input.addEventListener('change', () => {
    const file = input.files?.[0]
    if (!file) return
    void importSketchLibraryFile(editor, file, locale)
      .then(result => {
        editor.notify(
          libraryMessage(locale, result.updated ? '组件库已更新' : '组件库已导入', result.updated ? 'Library updated' : 'Library imported'),
          { key: result.updated ? 'sketchLibraryUpdated' : 'sketchLibraryImported' },
        )
      })
      .catch(reason => {
        editor.notify(
          reason instanceof Error ? reason.message : String(reason),
          { key: 'sketchLibraryImportFailed', error: reason instanceof Error ? reason.message : String(reason) },
        )
      })
  })
  input.click()
  return true
}

export type SketchLibraryImportResult = {
  package: LibraryPackage
  warnings: string[]
  updated: boolean
}

function sameId(a: string, b: string) {
  return a.toLowerCase() === b.toLowerCase()
}

function mergeRegistryVersion(pkg: LibraryPackage): LibraryPackage {
  const previous = sketchLibraryRecord(pkg.id)
  if (!previous) return pkg
  if (previous.digest === pkg.digest) return { ...pkg, version: Math.max(pkg.version, previous.version) }
  if (pkg.version <= previous.version) return { ...pkg, version: previous.version + 1 }
  return pkg
}

export type PreparedSketchLibraryFile = {
  package: LibraryPackage
  warnings: string[]
  updated: boolean
  sourceFormat?: 'fig' | 'fd'
}

/** Per-document library selection is explicit in the document settings so a
 * globally enabled library can still stay disabled in one document. */
export function markSketchDocumentLibraryEnabled(doc: DesignDocument, id: string, enabled = true) {
  setSketchDocumentLibraryDisabledInDraft(doc, id, !enabled)
}

/** Turn the current local document into a Library (File > Add as Library) or
 * register a document already marked as a Library (File > Enable Library).
 * The document body is published as a local package and the saved library type
 * is committed through the normal Editor history before registration. */
export async function registerCurrentDocumentAsLibrary(editor: Editor, locale: InterfaceLocale, options?: { markAsLibrary?: boolean }): Promise<boolean> {
  const en = locale === 'en'
  if (!commitPendingEdits(editor)) return false
  if (options?.markAsLibrary) {
    const result = editor.change(en ? 'Add as Library' : '添加为组件库', draft => {
      setSketchDocumentTypeInDraft(draft, 'library')
    })
    if (result.status === 'rejected') {
      const message = result.message || (en ? 'Could not set the document as a library.' : '无法将文档设为组件库。')
      editor.notify(message, { key: 'sketchLibraryImportFailed', error: message })
      return false
    }
  }
  if (sketchDocumentType(editor.authoredDocument) !== 'library') {
    const message = en ? 'Set this document as a Library in Document Settings first.' : '请先在文档设置中将此文档设为组件库。'
    editor.notify(message, { key: 'sketchLibraryImportFailed', error: message })
    return false
  }
  const document = editor.authoredDocument
  try {
    const previous = sketchLibraryRecord(document.id)
    const probe = await publishLibrary(document, previous?.version ?? 1, true)
    const version = previous
      ? previous.digest === probe.digest
        ? previous.version
        : previous.version + 1
      : 1
    const pkg = { ...probe, version }
    if (editor.authoredDocument !== document) {
      const message = libraryMessage(locale, '文档已更改，请重试', 'The document changed. Try again.')
      editor.notify(message, { key: 'sketchLibraryImportFailed', error: message })
      return false
    }
    registerSketchLibrary({
      id: pkg.id,
      name: pkg.name,
      version: pkg.version,
      digest: pkg.digest,
      package: pkg,
      enabled: true,
    })
    editor.notify(
      options?.markAsLibrary
        ? libraryMessage(locale, '已将文档设为组件库', 'Added the document as a Library')
        : libraryMessage(locale, '已启用组件库', 'Library enabled'),
      { key: options?.markAsLibrary ? 'sketchLibraryImported' : 'sketchLibraryUpdated' },
    )
    return true
  } catch (reason) {
    const message = reason instanceof Error ? reason.message : String(reason)
    editor.notify(message, { key: 'sketchLibraryImportFailed', error: message })
    return false
  }
}

export function addCurrentDocumentAsLibrary(editor: Editor, locale: InterfaceLocale) {
  return registerCurrentDocumentAsLibrary(editor, locale, { markAsLibrary: true })
}

export function enableCurrentDocumentLibrary(editor: Editor, locale: InterfaceLocale) {
  return registerCurrentDocumentAsLibrary(editor, locale)
}

async function beginLibraryImport(editor: Editor, request?: ImportRequest) {
  if (request) return { activeRequest: request, owner: undefined as ImportOwner | undefined }
  const owner = new ImportOwner()
  owner.activate()
  return { activeRequest: owner.begin(editor), owner }
}

async function readAndPrepareLibrary(
  editor: Editor,
  file: File,
  locale: InterfaceLocale,
  activeRequest: ImportRequest,
  options?: { expectedId?: string },
): Promise<PreparedSketchLibraryFile> {
  if (file.size > SKETCH_LIBRARY_MAX_BYTES) {
    throw new Error(libraryMessage(locale, '组件库超过 32 MB', 'The library exceeds 32 MB'))
  }
  const target = editor.state.doc
  let warnings: string[] = []
  const sourceFormat = /\.(fig|fd)$/i.exec(file.name)?.[1]?.toLowerCase() as 'fig' | 'fd' | undefined
  let pkg: LibraryPackage
  if (file.name.toLowerCase().endsWith('.sketch')) {
    pkg = await importStep(activeRequest, async () => {
      const imported = await importFileInWorker(
        file,
        file.name.replace(/\.sketch$/i, ''),
        'sketch-library',
        activeRequest.signal,
      )
      warnings = imported.warnings
      return prepareSketchLibrary(imported.document, target)
    })
  } else if (sourceFormat === 'fig' || sourceFormat === 'fd') {
    pkg = await importStep(activeRequest, async () => {
      const bytes = await file.arrayBuffer()
      const id = await librarySourceId(file.name)
      const imported = await importFileInWorker(
        bytes,
        file.name.replace(/\.(fig|fd)$/i, ''),
        sourceFormat,
        activeRequest.signal,
      )
      warnings = imported.warnings
      return prepareDesignLibrary({ ...imported.document, id }, target)
    })
  } else {
    const source = await importStep(activeRequest, () => file.text())
    pkg = await importStep(activeRequest, () => verifyLibrary(JSON.parse(source)))
  }
  pkg = mergeRegistryVersion(pkg)
  activeRequest.assertCurrent()
  if (options?.expectedId && !sameId(pkg.id, options.expectedId)) {
    throw new Error(libraryMessage(locale, '与当前组件库标识不匹配', 'This is a different library'))
  }
  const previous = sketchLibraryRecord(pkg.id)
  return {
    package: pkg,
    warnings,
    updated: !!previous && previous.digest !== pkg.digest,
    ...(sourceFormat === 'fig' || sourceFormat === 'fd' ? { sourceFormat } : {}),
  }
}

/** Read and prepare a library file without mutating the document. */
export async function prepareSketchLibraryFile(
  editor: Editor,
  file: File,
  locale: InterfaceLocale,
  request?: ImportRequest,
  options?: { expectedId?: string },
): Promise<PreparedSketchLibraryFile> {
  const { activeRequest, owner } = await beginLibraryImport(editor, request)
  try {
    return await readAndPrepareLibrary(editor, file, locale, activeRequest, options)
  } finally {
    activeRequest.finish()
    owner?.dispose()
  }
}

/** Import or update a local library file and register its persistent identity.
 * All validation and installation runs through one Editor.change transaction. */
export async function importSketchLibraryFile(
  editor: Editor,
  file: File,
  locale: InterfaceLocale,
  request?: ImportRequest,
  options?: { expectedId?: string },
): Promise<SketchLibraryImportResult> {
  const { activeRequest, owner } = await beginLibraryImport(editor, request)
  try {
    const prepared = await readAndPrepareLibrary(editor, file, locale, activeRequest, options)
    const pkg = prepared.package
    activeRequest.assertCurrent()
    const result = editor.change('安装组件库', draft => {
      markSketchDocumentLibraryEnabled(draft, pkg.id)
      installLibrary(draft, pkg, prepared.sourceFormat === 'fig' || prepared.sourceFormat === 'fd')
    })
    if (result.status === 'rejected') {
      throw new Error(editor.state.message || libraryMessage(locale, '无法安装组件库', 'The library could not be installed'))
    }
    activeRequest.assertCurrent()
    if (file.name.toLowerCase().endsWith('.sketch')) {
      const installed = editor.authoredDocument.designSystem?.libraries[pkg.id]
      if (!installed || installed.digest !== pkg.digest) {
        throw new Error(libraryMessage(locale, '组件库安装未完成', 'The library was not installed'))
      }
    }
    registerSketchLibrary({
      id: pkg.id,
      name: pkg.name,
      version: pkg.version,
      digest: pkg.digest,
      file,
      package: pkg,
      enabled: true,
    })
    if (file.name.toLowerCase().endsWith('.sketch') && activeRequest.isCurrent() &&
        editor.authoredDocument.designSystem?.libraries[pkg.id]?.digest === pkg.digest) {
      registerLibrarySource(editor, pkg.id, file, undefined, pkg)
    }
    return { package: pkg, warnings: prepared.warnings, updated: prepared.updated }
  } finally {
    activeRequest.finish()
    owner?.dispose()
  }
}

/** Export the current document as a standard `.sketch` library archive (or the
 * private `.fdlib` JSON format outside Sketch layout). */
export async function exportPublishedLibrary(
  doc: DesignDocument,
  version: number,
  locale: InterfaceLocale,
  signal?: AbortSignal,
) {
  const sketchMode = interfacePreference.getSnapshot().uiMode === 'sketch'
  const pkg = await publishLibrary(doc, version, sketchMode)
  if (!sketchMode) {
    const text = JSON.stringify(pkg)
    return {
      package: pkg,
      filename: `${pkg.name}-v${pkg.version}.fdlib`,
      blob: new Blob([text], { type: 'application/json' }),
    }
  }
  const bytes = await exportSketchInWorker(pkg.document, signal)
  if (bytes.byteLength > SKETCH_LIBRARY_MAX_BYTES) {
    throw new Error(libraryMessage(locale, '组件库超过 32 MB', 'The library exceeds 32 MB'))
  }
  return {
    package: pkg,
    filename: `${pkg.name}-v${pkg.version}.sketch`,
    blob: new Blob([new Uint8Array(bytes).buffer], { type: 'application/zip' }),
  }
}

function fallbackValue(kind: string) {
  if (kind === 'color') return '#000000'
  if (kind === 'number' || kind === 'timing') return 0
  if (kind === 'boolean') return false
  if (kind === 'easing') return 'linear'
  return ''
}

function stripForeignMap(record: { bindings?: Record<string, string>; styleRefs?: Record<string, string>; variableModes?: Record<string, string>; swapComponent?: string } | undefined, foreign: (value: unknown) => boolean) {
  if (!record) return
  for (const key of ['bindings', 'styleRefs'] as const) {
    const table = record[key]
    if (!table) continue
    for (const [path, value] of Object.entries(table)) if (foreign(value)) delete table[path]
    if (!Object.keys(table).length) delete record[key]
  }
  if (record.variableModes) {
    for (const key of Object.keys(record.variableModes)) if (foreign(key)) delete record.variableModes[key]
    if (!Object.keys(record.variableModes).length) delete record.variableModes
  }
  if (foreign(record.swapComponent)) delete record.swapComponent
}

/** Read a local library file (.sketch, .fig, .fd, or .fdlib) for opening its
 * source document into an editable library workspace copy. */
export async function loadLibraryDocumentForEdit(
  file: File,
  fallbackName: string,
  target: DesignDocument,
  signal: AbortSignal,
): Promise<{ document: DesignDocument; package: LibraryPackage; format: 'sketch' | 'fig' | 'fd' | 'fdlib' }> {
  const lower = file.name.toLowerCase()
  if (lower.endsWith('.sketch')) {
    const imported = await importFileInWorker(file, fallbackName || file.name.replace(/\.sketch$/i, ''), 'sketch-library', signal)
    const pkg = await prepareSketchLibrary(imported.document, target)
    return { document: imported.document, package: pkg, format: 'sketch' }
  }
  const sourceFormat = /\.(fig|fd)$/i.exec(file.name)?.[1]?.toLowerCase() as 'fig' | 'fd' | undefined
  if (sourceFormat === 'fig' || sourceFormat === 'fd') {
    const bytes = await file.arrayBuffer()
    const id = await librarySourceId(file.name)
    const imported = await importFileInWorker(bytes, fallbackName || file.name.replace(/\.(fig|fd)$/i, ''), sourceFormat, signal)
    const pkg = await prepareDesignLibrary({ ...imported.document, id }, target)
    return { document: pkg.document, package: pkg, format: sourceFormat }
  }
  const source = await file.text()
  const pkg = await verifyLibrary(JSON.parse(source))
  return { document: pkg.document, package: pkg, format: 'fdlib' }
}

/** Unbind every reference to an installed library and remove it atomically.
 * Useful when a document still links instances, styles or color variables. */
export function detachAndUninstallLibrary(editor: Editor, base: DesignDocument, id: string, locale: InterfaceLocale) {
  if (
    editor.authoredDocument !== base ||
    editor.interactionActive ||
    editor.state.busy
  )
    return false
  const libraryPageId = base.designSystem?.libraries[id]?.pageId
  if (libraryPageId && libraryPageId === editor.state.page) {
    const fallback = editor.state.doc.pages.find(page => page.id !== libraryPageId)
    if (fallback) editor.switchPage(fallback.id)
  }
  const en = locale === 'en'
  let committed = false
  try {
    const result = editor.change(en ? 'Unbind and Uninstall Library' : '解绑并卸载组件库', draft => {
      const system = draft.designSystem
      const library = system?.libraries[id]
      if (!system || !library) throw new Error(en ? 'The library does not exist.' : '组件库不存在')
      const prefix = `${id}/`
      const lowerPrefix = `${id.toLowerCase()}/`
      const libraryNodes = new Set([...Object.values(library.nodeMap), ...library.componentIds])
      const foreign = (value: unknown) =>
        typeof value === 'string' &&
        (libraryNodes.has(value) || sameId(value, id) || value.startsWith(prefix) || value.toLowerCase().startsWith(lowerPrefix))
      const beforeSystem = base.designSystem
      if (beforeSystem) {
        for (const [variableId, variable] of Object.entries(system.variables)) {
          if (variableId.startsWith(prefix)) continue
          if (sameId(variable.collection, id) || variable.collection.startsWith(prefix)) {
            const fallbackCollection = Object.keys(system.collections).find(key => !key.startsWith(prefix))
            if (fallbackCollection) variable.collection = fallbackCollection
          }
          for (const [mode, value] of Object.entries(variable.values)) {
            if (typeof value !== 'object' || value === null) continue
            if (!foreign(value.alias)) continue
            let resolved: unknown
            try {
              resolved = variableValue(beforeSystem, variableId, {
                ...beforeSystem.activeModes,
                [variable.collection]: mode,
              })
            } catch {
              resolved = undefined
            }
            const usable =
              (variable.kind === 'color' && typeof resolved === 'string') ||
              (variable.kind === 'number' || variable.kind === 'timing') && typeof resolved === 'number' ||
              variable.kind === 'boolean' && typeof resolved === 'boolean' ||
              (variable.kind === 'string' || variable.kind === 'easing') && typeof resolved === 'string'
            variable.values[mode] = (usable ? resolved : fallbackValue(variable.kind)) as typeof value
          }
        }
      }
      for (const [styleId, style] of Object.entries(system.styles)) {
        if (styleId.startsWith(prefix)) continue
        if (style.bindings) {
          for (const [path, target] of Object.entries(style.bindings)) if (foreign(target)) delete style.bindings[path]
          if (!Object.keys(style.bindings).length) delete style.bindings
        }
      }
      for (const [collectionId, collection] of Object.entries(system.collections)) {
        if (collectionId.startsWith(prefix)) continue
        if (foreign(collection.extendsCollectionId)) {
          delete collection.extendsCollectionId
          delete collection.overrides
        } else if (collection.overrides) {
          for (const [varId, modes] of Object.entries(collection.overrides)) {
            if (foreign(varId)) delete collection.overrides[varId]
            else for (const [mode, value] of Object.entries(modes)) {
              if (typeof value === 'object' && value !== null && foreign(value.alias)) delete modes[mode]
            }
          }
          if (!Object.keys(collection.overrides).length) delete collection.overrides
        }
      }
      for (const page of draft.pages) {
        if (page.variableModes) {
          for (const key of Object.keys(page.variableModes)) if (foreign(key)) delete page.variableModes[key]
          if (!Object.keys(page.variableModes).length) delete page.variableModes
        }
      }
      stripPrototypeVariableReferences(draft.prototype?.interactions, foreign)
      let detached = true
      let guard = 0
      while (detached && guard++ < 64) {
        detached = false
        for (const node of Object.values(draft.nodes)) {
          if (libraryNodes.has(node.id) || !node.instance || node.instanceOrigin) continue
          if (foreign(node.instance.componentId)) {
            detach(draft, node.id, base)
            delete node.instance
            detached = true
          }
        }
      }
      // Materialized descendants inherit a nested library instance through
      // instanceOrigin and cannot be detached independently; drop the live
      // foreign instance so the kernel rematerializes them from cleaned templates.
      for (const node of Object.values(draft.nodes)) {
        if (!node.instanceOrigin || !node.instance || !foreign(node.instance.componentId)) continue
        delete node.instance
      }
      for (const node of Object.values(draft.nodes)) {
        if (libraryNodes.has(node.id)) continue
        const libraryId = readSketchNodeBinding(draft, node, 'sketchForeignLibraryID')
        if (typeof libraryId === 'string' && sameId(libraryId, id)) {
          for (const field of [
            'sketchForeignLibraryID',
            'sketchForeignSymbolRaw',
            'sketchForeignVariantSetRaw',
            'sketchInstalledWireID',
            'sketchLibrarySource',
          ])
            deleteSketchNodeBinding(draft, node, field)
        }
        if (node.children.some(child => libraryNodes.has(child))) {
          node.children = node.children.filter(child => !libraryNodes.has(child))
        }
        stripForeignMap(node, foreign)
        for (const override of Object.values(node.instance?.overrides ?? {})) stripForeignMap(override, foreign)
        if (node.component) {
          for (const [key, property] of Object.entries(node.component.properties)) {
            if (property.kind === 'instance-swap' && foreign(property.defaultValue)) {
              delete node.component.properties[key]
            }
          }
        }
        if (node.componentSetProperties) {
          for (const [key, property] of Object.entries(node.componentSetProperties)) {
            if (property.kind === 'instance-swap' && foreign(property.defaultValue)) {
              delete node.componentSetProperties[key]
            }
          }
          if (!Object.keys(node.componentSetProperties).length) delete node.componentSetProperties
        }
        if (node.instance?.propertyValues) {
          for (const [key, value] of Object.entries(node.instance.propertyValues)) {
            if (foreign(value)) delete node.instance.propertyValues[key]
          }
        }
      }
      for (const page of draft.pages) page.children = page.children.filter(child => !libraryNodes.has(child))
      const fields = system.sketchContainers
      if (fields) {
        for (const key of ['foreignSwatches', 'foreignLayerStyles', 'foreignTextStyles'] as const) {
          const entries = fields[key]
          if (!Array.isArray(entries)) continue
          fields[key] = entries.filter(entry => {
            const libraryId = entry && typeof entry === 'object' ? (entry as { libraryID?: unknown }).libraryID : undefined
            return !(typeof libraryId === 'string' && sameId(libraryId, id))
          })
          if (!(fields[key] as unknown[]).length) delete fields[key]
        }
        const wires = fields.sketchSwatchVariables as Record<string, string> | undefined
        if (wires) {
          for (const key of Object.keys(wires)) {
            const namespace = key.split('/')[0]
            if (key.includes('/') && sameId(namespace, id)) delete wires[key]
          }
          if (!Object.keys(wires).length) delete fields.sketchSwatchVariables
        }
      }
      uninstallLibrary(draft, id)
    })
    committed = result.status === 'committed'
  } catch (error) {
    editor.notify(error instanceof Error ? error.message : String(error), {
      key: 'sketchLibraryUninstallFailed',
      error: error instanceof Error ? error.message : String(error),
    })
    committed = false
  }
  return committed
}

export function libraryIsReferenced(doc: DesignDocument, id: string) {
  try {
    uninstallLibrary(structuredClone(doc), id)
    return false
  } catch {
    return true
  }
}

export function libraryRecordFileInfo(record: SketchLibraryRecord) {
  return {
    size: record.sourceSize,
    lastModified: record.sourceModified,
    digest: record.digest,
  }
}

export function validateSketchLibraryPackage(pkg: unknown): LibraryPackage {
  const value = pkg as LibraryPackage
  if (value?.format !== 'forma-library' || typeof value.id !== 'string' || value.id !== value.document?.id) {
    throw new Error('无效组件库文件')
  }
  validateDocument(value.document)
  return value
}
