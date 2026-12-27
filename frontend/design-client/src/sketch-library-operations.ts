import { detach } from './components'
import {
  installLibrary,
  librarySourceId,
  prepareDesignLibrary,
  prepareSketchLibrary,
  publishLibrary,
  remapDesignDependencies,
  uninstallLibrary,
  variableValue,
  verifyLibrary,
  type DesignDependencyMap,
  type LibraryPackage,
} from './design-system'
import type { Editor } from './engine'
import { allParents } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { exportSketchInWorker, importFileInWorker } from './import-file-worker'
import { ImportOwner, importStep, type ImportRequest } from './import-ownership'
import { commitPendingEdits } from './pending-edits'
import {
  isOverrideInteractionList,
  stripPrototypeInteractionListVariableReferences,
  stripPrototypeVariableReferences,
} from './prototype-logic'
import type { InterfaceLocale } from './interface-preference'
import { interfacePreference } from './interface-preference'
import { uid, type DesignDocument } from './model'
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
  if (editor.readOnly || editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return false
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
    if (editor.authoredDocument !== document || editor.readOnly || editor.state.busy || editor.interactionActive) {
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

function stripForeignMap(
  record: {
    bindings?: Record<string, string>
    styleRefs?: Record<string, string>
    variableModes?: Record<string, string>
    swapComponent?: string
    propertyValues?: Record<string, unknown>
    sketchLayerStyleOverridden?: boolean
    sketchTextStyleOverridden?: boolean
  } | undefined,
  foreign: (value: unknown) => boolean,
) {
  if (!record) return
  for (const key of ['bindings', 'styleRefs'] as const) {
    const table = record[key]
    if (!table) continue
    for (const [path, value] of Object.entries(table)) {
      if (!foreign(value)) continue
      delete table[path]
      if (key === 'styleRefs') {
        if (path === 'fills') delete record.sketchLayerStyleOverridden
        if (path === 'textStyle') delete record.sketchTextStyleOverridden
      }
    }
    if (!Object.keys(table).length) delete record[key]
  }
  if (record.variableModes) {
    for (const key of Object.keys(record.variableModes)) if (foreign(key)) delete record.variableModes[key]
    if (!Object.keys(record.variableModes).length) delete record.variableModes
  }
  if (foreign(record.swapComponent)) delete record.swapComponent
  if (record.propertyValues && typeof record.propertyValues === 'object' && !Array.isArray(record.propertyValues)) {
    for (const [key, value] of Object.entries(record.propertyValues)) {
      if (foreign(value)) delete record.propertyValues[key]
    }
    if (!Object.keys(record.propertyValues).length) delete record.propertyValues
  }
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
export function detachAndUninstallLibrary(
  editor: Editor,
  base: DesignDocument,
  id: string,
  locale: InterfaceLocale,
  options?: { markDocumentDisabled?: boolean; historyLabel?: string },
) {
  if (
    editor.readOnly ||
    editor.authoredDocument !== base ||
    editor.interactionActive ||
    editor.state.busy
  )
    return false
  const en = locale === 'en'
  const lockedMessage = libraryMessage(
    locale,
    '存在已锁定的组件库实例，请先解锁后再解绑并卸载组件库',
    'Unlock locked library instances before unbinding and uninstalling the library.',
  )
  const baseLibrary = base.designSystem?.libraries[id]
  if (baseLibrary) {
    const basePrefix = `${id}/`
    const baseLowerPrefix = `${id.toLowerCase()}/`
    const baseLibraryNodes = new Set([...Object.values(baseLibrary.nodeMap), ...baseLibrary.componentIds])
    const baseForeign = (value: unknown) =>
      typeof value === 'string' &&
      (baseLibraryNodes.has(value) || sameId(value, id) || value.startsWith(basePrefix) || value.toLowerCase().startsWith(baseLowerPrefix))
    const baseParents = allParents(base)
    for (const node of Object.values(base.nodes)) {
      if (baseLibraryNodes.has(node.id) || !node.instance || node.instanceOrigin) continue
      if (baseForeign(node.instance.componentId) && isEffectivelyLocked(base, node.id, baseParents)) {
        editor.notify(lockedMessage, { key: 'sketchLibraryUninstallFailed', error: lockedMessage })
        return false
      }
    }
  }
  const libraryPageId = baseLibrary?.pageId
  if (libraryPageId && libraryPageId === editor.state.page) {
    const fallback = editor.state.doc.pages.find(page => page.id !== libraryPageId)
    if (fallback) editor.switchPage(fallback.id)
  }
  let committed = false
  try {
    const result = editor.change(options?.historyLabel ?? (en ? 'Unbind and Uninstall Library' : '解绑并卸载组件库'), draft => {
      const system = draft.designSystem
      const library = system?.libraries[id]
      if (!system || !library) throw new Error(en ? 'The library does not exist.' : '组件库不存在')
      const prefix = `${id}/`
      const lowerPrefix = `${id.toLowerCase()}/`
      const libraryNodes = new Set([...Object.values(library.nodeMap), ...library.componentIds])
      const foreign = (value: unknown) =>
        typeof value === 'string' &&
        (libraryNodes.has(value) || sameId(value, id) || value.startsWith(prefix) || value.toLowerCase().startsWith(lowerPrefix))
      const initialParents = allParents(draft)
      for (const node of Object.values(draft.nodes)) {
        if (libraryNodes.has(node.id) || !node.instance || node.instanceOrigin) continue
        if (foreign(node.instance.componentId) && isEffectivelyLocked(draft, node.id, initialParents)) {
          throw new Error(lockedMessage)
        }
      }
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
      let detached = true
      let guard = 0
      while (detached && guard++ < 64) {
        detached = false
        const stepParents = allParents(draft)
        for (const node of Object.values(draft.nodes)) {
          if (libraryNodes.has(node.id) || !node.instance || node.instanceOrigin) continue
          if (foreign(node.instance.componentId)) {
            if (isEffectivelyLocked(draft, node.id, stepParents)) {
              throw new Error(lockedMessage)
            }
            detach(draft, node.id, base)
            delete node.instance
            detached = true
          }
        }
      }
      // Strip foreign prototype variable/collection references AFTER all
      // `detach()` calls complete so interactions promoted from instance
      // `overrides.$root.prototypeInteractions` (or templates) are cleaned too.
      stripPrototypeVariableReferences(draft.prototype?.interactions, foreign)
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
        if (node.instance?.overrides) {
          for (const [overrideKey, override] of Object.entries(node.instance.overrides)) {
            if (!override || typeof override !== 'object') continue
            stripForeignMap(override, foreign)
            if (isOverrideInteractionList(override.prototypeInteractions)) {
              const cleaned = stripPrototypeInteractionListVariableReferences(override.prototypeInteractions, foreign)
              if (cleaned.changed) {
                if (cleaned.events.length) override.prototypeInteractions = cleaned.events
                else delete override.prototypeInteractions
              }
            }
            if (!Object.keys(override).length) delete node.instance.overrides[overrideKey]
          }
        }
        if (node.component) {
          for (const [key, property] of Object.entries(node.component.properties)) {
            if (property.kind !== 'instance-swap') continue
            if (foreign(property.defaultValue)) {
              delete node.component.properties[key]
            } else if (property.preferredValues) {
              property.preferredValues = property.preferredValues.filter(value => !foreign(value))
              if (!property.preferredValues.length) delete property.preferredValues
            }
          }
        }
        if (node.componentSetProperties) {
          for (const [key, property] of Object.entries(node.componentSetProperties)) {
            if (property.kind !== 'instance-swap') continue
            if (foreign(property.defaultValue)) {
              delete node.componentSetProperties[key]
            } else {
              if (property.preferredValues) {
                property.preferredValues = property.preferredValues.filter(value => !foreign(value))
                if (!property.preferredValues.length) delete property.preferredValues
              }
              if (property.variantValues) {
                for (const [vid, value] of Object.entries(property.variantValues)) {
                  if (foreign(value)) delete property.variantValues[vid]
                }
                if (!Object.keys(property.variantValues).length) delete property.variantValues
              }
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
      if (options?.markDocumentDisabled) markSketchDocumentLibraryEnabled(draft, id, false)
    })
    committed = result.status === 'committed'
    if (result.status === 'rejected' && result.message) {
      editor.notify(result.message, {
        key: 'sketchLibraryUninstallFailed',
        error: result.message,
      })
    }
  } catch (error) {
    editor.notify(error instanceof Error ? error.message : String(error), {
      key: 'sketchLibraryUninstallFailed',
      error: error instanceof Error ? error.message : String(error),
    })
    committed = false
  }
  return committed
}

/** Sketch removing a library keeps components already placed in a document.
 * Convert the installed snapshot into local masters, styles and variables in
 * one transaction so existing instances stay live instead of being detached. */
export function releaseLibraryKeepingInstances(editor: Editor, base: DesignDocument, id: string, locale: InterfaceLocale) {
  if (
    editor.readOnly ||
    editor.authoredDocument !== base ||
    editor.interactionActive ||
    editor.state.busy ||
    interfacePreference.getSnapshot().uiMode !== 'sketch'
  )
    return false
  const libraryPageId = base.designSystem?.libraries[id]?.pageId
  const baseReservedPages = new Set(
    Object.entries(base.designSystem?.libraries ?? {})
      .filter(([libraryId]) => libraryId !== id)
      .flatMap(([, other]) => other.pageId ? [other.pageId] : []),
  )
  const existingLocalComponents = libraryPageId
    ? base.pages.find(page =>
        ['Components', '组件'].includes(page.name) && !baseReservedPages.has(page.id) && page.id !== libraryPageId)
    : undefined
  if (libraryPageId && libraryPageId === editor.state.page && existingLocalComponents) {
    editor.switchPage(existingLocalComponents.id)
  }
  const en = locale === 'en'
  let targetLocalPageId: string | undefined
  let committed = false
  try {
    const result = editor.change(en ? 'Uninstall Library' : '卸载组件库', draft => {
      const system = draft.designSystem
      const library = system?.libraries[id]
      if (!system || !library) throw new Error(en ? 'The library does not exist.' : '组件库不存在')
      const prefix = `${id}/`
      const lowerPrefix = `${id.toLowerCase()}/`
      const ownedKey = (key: string) => key.startsWith(prefix) || key.toLowerCase().startsWith(lowerPrefix)
      const reserved = new Set<string>([
        ...Object.keys(system.collections),
        ...Object.keys(system.variables),
        ...Object.keys(system.styles),
        ...Object.keys(system.activeModes),
      ])
      const nextLocalId = (suffix = '') => {
        let candidate = suffix && !suffix.includes('/') ? suffix : ''
        if (!candidate || reserved.has(candidate)) {
          do { candidate = uid().toUpperCase() } while (reserved.has(candidate))
        }
        reserved.add(candidate)
        return candidate
      }
      const suffixOf = (key: string) => key.slice(id.length + 1)
      const collectionMap = new Map<string, string>()
      const variableMap = new Map<string, string>()
      const styleMap = new Map<string, string>()
      for (const key of Object.keys(system.collections))
        if (ownedKey(key)) collectionMap.set(key, nextLocalId(suffixOf(key)))
      for (const key of Object.keys(system.variables))
        if (ownedKey(key)) variableMap.set(key, nextLocalId())
      for (const key of Object.keys(system.styles))
        if (ownedKey(key)) styleMap.set(key, nextLocalId())
      const dependencies: DesignDependencyMap = {
        collections: collectionMap,
        variables: variableMap,
        styles: styleMap,
      }
      const remapAlias = (value: unknown) => {
        if (value && typeof value === 'object' && 'alias' in value) {
          const alias = (value as { alias?: unknown }).alias
          if (typeof alias === 'string') return { alias: variableMap.get(alias) ?? alias }
        }
        return value
      }
      const nextCollections: typeof system.collections = {}
      for (const [oldKey, collection] of Object.entries(system.collections)) {
        const key = collectionMap.get(oldKey) ?? oldKey
        if (collection.extendsCollectionId)
          collection.extendsCollectionId = collectionMap.get(collection.extendsCollectionId) ?? collection.extendsCollectionId
        if (collection.overrides) {
          const nextOverrides: Record<string, Record<string, unknown>> = {}
          for (const [variableId, modeMap] of Object.entries(collection.overrides)) {
            const mapped: Record<string, unknown> = {}
            for (const [mode, value] of Object.entries(modeMap)) mapped[mode] = remapAlias(value)
            nextOverrides[variableMap.get(variableId) ?? variableId] = mapped
          }
          collection.overrides = nextOverrides as typeof collection.overrides
        }
        nextCollections[key] = collection
      }
      system.collections = nextCollections
      const nextActiveModes: typeof system.activeModes = {}
      for (const [oldKey, mode] of Object.entries(system.activeModes))
        nextActiveModes[collectionMap.get(oldKey) ?? oldKey] = mode
      system.activeModes = nextActiveModes
      const nextVariables: typeof system.variables = {}
      for (const [oldKey, variable] of Object.entries(system.variables)) {
        const key = variableMap.get(oldKey) ?? oldKey
        variable.collection = collectionMap.get(variable.collection) ?? variable.collection
        for (const [mode, value] of Object.entries(variable.values))
          variable.values[mode] = remapAlias(value) as typeof value
        nextVariables[key] = variable
      }
      system.variables = nextVariables
      const nextStyles: typeof system.styles = {}
      for (const [oldKey, style] of Object.entries(system.styles)) {
        const key = styleMap.get(oldKey) ?? oldKey
        if (style.bindings) {
          const bindings: Record<string, string> = {}
          for (const [path, variableId] of Object.entries(style.bindings))
            bindings[path] = variableMap.get(variableId) ?? variableId
          style.bindings = bindings
        }
        nextStyles[key] = style
      }
      system.styles = nextStyles
      for (const node of Object.values(draft.nodes)) remapDesignDependencies(node, dependencies)
      for (const page of draft.pages) {
        if (!page.variableModes) continue
        const nextModes: Record<string, string> = {}
        for (const [oldKey, mode] of Object.entries(page.variableModes))
          nextModes[collectionMap.get(oldKey) ?? oldKey] = mode
        if (Object.keys(nextModes).length) page.variableModes = nextModes
        else delete page.variableModes
      }
      const containers = system.sketchContainers
      const sameLibrary = (value: unknown) => typeof value === 'string' && sameId(value, id)
      const removeFields = [
        'sketchForeignLibraryID',
        'sketchForeignSymbolRaw',
        'sketchForeignVariantSetRaw',
        'sketchInstalledWireID',
        'sketchLibrarySource',
      ] as const
      if (containers) {
        for (const key of ['foreignLayerStyles', 'foreignTextStyles', 'foreignSymbols', 'foreignVariantSets', 'foreignSymbolsUnresolved'] as const) {
          const rows = containers[key]
          if (!Array.isArray(rows)) continue
          const remaining = (rows as Array<Record<string, unknown>>).filter(row =>
            !(row && typeof row === 'object' && sameLibrary((row as { libraryID?: unknown }).libraryID)))
          if (remaining.length) containers[key] = remaining
          else delete containers[key]
        }
        const foreignSwatches = containers.foreignSwatches
        if (Array.isArray(foreignSwatches)) {
          const remaining = (foreignSwatches as Array<Record<string, unknown>>).filter(row =>
            !(row && typeof row === 'object' && sameLibrary((row as { libraryID?: unknown }).libraryID)))
          if (remaining.length) containers.foreignSwatches = remaining
          else delete containers.foreignSwatches
        }
        const swatchWires = containers.sketchSwatchVariables as Record<string, string> | undefined
        if (swatchWires) {
          const nextWires: Record<string, string> = {}
          for (const [key, wire] of Object.entries(swatchWires))
            nextWires[variableMap.get(key) ?? key] = wire
          containers.sketchSwatchVariables = nextWires
        }
        const installedStyles = containers.sketchInstalledStyles as Record<string, string> | undefined
        if (installedStyles) {
          for (const [key, owner] of Object.entries(installedStyles))
            if (styleMap.has(key) || sameLibrary(owner)) delete installedStyles[key]
          if (!Object.keys(installedStyles).length) delete containers.sketchInstalledStyles
        }
        for (const key of ['sharedStyleFidelity', 'sharedStyleFades', 'sharedStyleContext'] as const) {
          const table = containers[key] as Record<string, unknown> | undefined
          if (!table) continue
          const nextTable: Record<string, unknown> = {}
          for (const [styleId, value] of Object.entries(table))
            nextTable[styleMap.get(styleId) ?? styleId] = value
          containers[key] = nextTable
        }
        const sharedStyleIds = containers.sharedStyleIds as Record<string, string> | undefined
        if (sharedStyleIds) {
          for (const [wire, mapped] of Object.entries(sharedStyleIds)) {
            if (styleMap.has(mapped)) {
              const target = styleMap.get(mapped)
              if (target) sharedStyleIds[wire] = target
              else delete sharedStyleIds[wire]
            }
          }
          if (!Object.keys(sharedStyleIds).length) delete containers.sharedStyleIds
        }
        const metadata = containers.nodeMetadata as Record<string, { bindings?: Record<string, unknown> }> | undefined
        if (metadata) {
          for (const [nodeId, entry] of Object.entries(metadata)) {
            const fields = entry?.bindings
            if (!fields || !sameLibrary(fields.sketchForeignLibraryID)) continue
            for (const field of removeFields) delete fields[field]
            if (!Object.keys(fields).length) delete entry.bindings
            if (!Object.keys(entry).length) delete metadata[nodeId]
          }
        }
      }
      for (const node of Object.values(draft.nodes)) {
        if (!sameLibrary(readSketchNodeBinding(draft, node, 'sketchForeignLibraryID'))) continue
        for (const field of removeFields) deleteSketchNodeBinding(draft, node, field)
      }
      const remapResourceValue = (value: unknown): unknown => {
        if (typeof value === 'string') {
          return styleMap.get(value) ?? variableMap.get(value) ?? collectionMap.get(value) ?? value
        }
        if (Array.isArray(value)) return value.map(remapResourceValue)
        if (value && typeof value === 'object') {
          const out: Record<string, unknown> = {}
          for (const [key, entry] of Object.entries(value as Record<string, unknown>))
            out[styleMap.get(key) ?? variableMap.get(key) ?? collectionMap.get(key) ?? key] = remapResourceValue(entry)
          return out
        }
        return value
      }
      if (containers) system.sketchContainers = remapResourceValue(containers) as NonNullable<typeof containers>
      if (draft.prototype) draft.prototype = remapResourceValue(draft.prototype) as NonNullable<typeof draft.prototype>
      const oldPage = draft.pages.find(page => page.id === library.pageId)
      const reservedPages = new Set(
        Object.entries(system.libraries)
          .filter(([libraryId]) => libraryId !== id)
          .flatMap(([, other]) => other.pageId ? [other.pageId] : []),
      )
      let localPage = draft.pages.find(page =>
        ['Components', '组件'].includes(page.name) && !reservedPages.has(page.id) && page.id !== library.pageId)
      if (!localPage) {
        if (oldPage) {
          oldPage.name = en ? 'Components' : '组件'
          localPage = oldPage
        } else {
          localPage = { id: uid(), name: en ? 'Components' : '组件', background: '#ffffff', children: [] }
          draft.pages.push(localPage)
        }
      }
      if (!localPage) throw new Error(en ? 'The components page is unavailable.' : '组件页面不可用')
      targetLocalPageId = localPage.id
      const roots = library.componentIds.filter(rootId => !!draft.nodes[rootId])
      for (const page of draft.pages) {
        if (page.id === localPage.id) continue
        page.children = page.children.filter(child => !roots.includes(child))
      }
      const auxiliary = system.sketchContainers?.sketchAuxiliaryPages as Record<string, string> | undefined
      for (const page of draft.pages) {
        if (page.id === localPage.id) continue
        if (page.children.length) continue
        if (page.id === oldPage?.id) {
          draft.pages = draft.pages.filter(candidate => candidate.id !== page.id)
          if (auxiliary) delete auxiliary[page.id]
        }
      }
      for (const rootId of roots)
        if (!localPage.children.includes(rootId)) localPage.children.push(rootId)
      if (auxiliary && oldPage) delete auxiliary[localPage.id]
      const activeContainers = system.sketchContainers
      if (auxiliary && activeContainers) {
        if (Object.keys(auxiliary).length) activeContainers.sketchAuxiliaryPages = auxiliary
        else delete activeContainers.sketchAuxiliaryPages
      }
      delete system.libraries[id]
    })
    committed = result.status === 'committed'
    if (committed && !editor.state.doc.pages.some(page => page.id === editor.state.page)) {
      const fallback = (targetLocalPageId && editor.state.doc.pages.find(page => page.id === targetLocalPageId))
        || editor.state.doc.pages[0]
      if (fallback) editor.switchPage(fallback.id)
    }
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
