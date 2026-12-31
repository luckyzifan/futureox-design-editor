import { assertImportInputBytes } from './import-input-policy'
import { postPrepared } from './prepared-node-transfer'
import { injectFigDevMeasures } from './fig-dev-measures'
import { assertDocumentBytes, assertDocumentJson, pinDocumentCapacity } from './document-capacity'
import { detachArrayBuffer, replaceRootDocumentId } from './replace-root-document-id'
import { applyBundledFigFonts, applyBundledSketchFonts } from './bundled-import-fonts'
import { initializeKernelModule, offerKernelModuleShare, validateKernelDocument } from './kernel/module'
import { KERNEL_MODULE_SHARE_COMMAND } from './kernel/module-sharing'
import { readKernelAsset } from './kernel/initialization'
import type { DocumentPreparationRuntime } from './document-preparation-identity'
import type { PreparedImportFormat, PreparedImportResult } from './import-file-worker'
import type { ImportedDesign } from './import-svg'
import { figConversionKey, readFigConversion } from './fig-conversion-cache'
import { uid, validateDocument, type DesignDocument } from './model'
import { hydrateDocumentValue, parseDocumentJson, serializeDocumentJson } from './document-compact-json'
import { nodeFromKernel } from './document-patch'
import { prepareSketchLayers } from './sketch-import-ids'
type FileJob = { name: string; format: PreparedImportFormat | 'sketch-library'; prepareRuntime?: DocumentPreparationRuntime } & ({ bytes: ArrayBuffer } | { file: File })
  | { document: DesignDocument; format: 'sketch-export' }
  | { document: DesignDocument; format: 'sketch-export-report'; meshRasterSize?: number; discardProprietary?: boolean }
  | { document: DesignDocument; format: 'sketch-export-baked'; meshRasterSize?: number }
  | { document: DesignDocument; format: 'sketch-export-image-appearance'; resolveFontConflicts?: boolean; meshRasterSize?: number }
  | { document: DesignDocument; format: 'fig-export'; pageId?: string; cancellation?: SharedArrayBuffer }
  | { document: DesignDocument; format: 'fig-export-relaxed'; pageId?: string; cancellation?: SharedArrayBuffer }
  | { format: 'editable-files'; job: import('./automation/design-files').DesignFilesJob }
  | { document: DesignDocument; format: 'fd-export' }
  | { name: string; format: 'sketch-with-libraries'; project: ArrayBuffer | File; libraries: Array<ArrayBuffer | File> }

const SKETCH_LIBRARY_COUNT_MESSAGE = '打开前请附上 1 到 8 个本地 .sketch 库'
// Keep aligned with Rust `fig::export::archive::page_thumbnail` (100_000 nodes, #5054 / #5143).
const FIG_PREVIEW_BYTE_LIMIT = 32 * 1024 * 1024
const FIG_PREVIEW_NODE_LIMIT = 100_000

async function resolveFigPreviewFont(doc: DesignDocument, sourceLength: number): Promise<Uint8Array | undefined> {
  if (sourceLength > FIG_PREVIEW_BYTE_LIMIT || Object.keys(doc.nodes).length > FIG_PREVIEW_NODE_LIMIT ||
      (doc.colorManagement && doc.colorManagement.documentSpace !== 'srgb')) {
    return undefined
  }
  // A thumbnail may use the same local fallback as the editor.
  // No preview resource is required for the actual FIG document.
  return Object.values(doc.nodes).some(n => n.kind === 'text')
    ? readKernelAsset('/fonts/NotoSansSC.ttf', FIG_PREVIEW_BYTE_LIMIT, AbortSignal.timeout(5000)).catch(() => undefined)
    : new Uint8Array()
}

function ownedArrayBuffer(view: Uint8Array): ArrayBuffer {
  return view.byteOffset === 0 && view.byteLength === view.buffer.byteLength && view.buffer instanceof ArrayBuffer
    ? view.buffer
    : new Uint8Array(view).buffer
}

function cancellationProbe(value: unknown): (() => boolean) | undefined {
  if (typeof SharedArrayBuffer === 'undefined' || !(value instanceof SharedArrayBuffer) || value.byteLength !== 4) return undefined
  const flag = new Int32Array(value)
  return () => Atomics.load(flag, 0) !== 0
}

function sketchByteSource(value: unknown): { size: number; read?: () => Promise<ArrayBuffer>; buffer?: ArrayBuffer } {
  if (value instanceof ArrayBuffer) return { size: value.byteLength, buffer: value }
  if (value && typeof value === 'object' && typeof (value as File).arrayBuffer === 'function' && typeof (value as File).size === 'number') {
    const file = value as File
    return { size: file.size, read: () => file.arrayBuffer() }
  }
  throw new Error('Sketch 库必须是未读取的文件或已校验的字节')
}

self.onmessage = async (event: MessageEvent<FileJob & { memoryBytes?: number; command?: string }>) => {
  // The host offers its committed module before the job. An unproven module is
  // ignored and every kernel entry point below keeps the byte path.
  if (event.data?.command === KERNEL_MODULE_SHARE_COMMAND) { offerKernelModuleShare(event.data); return }
  if (event.data?.command === 'warm-fig-runtime') {
    // Only prepare bundled resources. The actual request checks the runtime
    // and reads the file after its owner has installed the same font.
    if (event.data.memoryBytes === undefined) return
    pinDocumentCapacity(event.data.memoryBytes, 'trusted-worker-bootstrap')
    void import('./kernel/picking').then(m => m.ensureKernelLayoutEngine()).catch(() => undefined)
    void import('./import-fig').catch(() => undefined)
    return
  }
  let importStage = 238 // initialize
  try {
    if (event.data.memoryBytes !== undefined) pinDocumentCapacity(event.data.memoryBytes, 'trusted-worker-bootstrap')
    if (event.data.format === 'sketch-with-libraries') {
      const libraries = event.data.libraries
      if (!Array.isArray(libraries) || libraries.length < 1 || libraries.length > 8) throw new Error(SKETCH_LIBRARY_COUNT_MESSAGE)
      const parts = [sketchByteSource(event.data.project), ...libraries.map(sketchByteSource)]
      for (const part of parts) assertImportInputBytes(part.size)
      importStage = 231 // read
      self.postMessage({ kind: 'import-stage', importStage })
      const buffers: ArrayBuffer[] = []
      for (const part of parts) {
        const read = part.buffer ?? await part.read!()
        assertImportInputBytes(read.byteLength)
        buffers.push(read)
      }
      await initializeKernelModule()
      const kernel = await import('./generated/design-kernel/design_kernel') as {
        import_sketch_with_libraries_json?: (bytes: Uint8Array, libraries: Uint8Array[]) => string
      }
      if (typeof kernel.import_sketch_with_libraries_json !== 'function') {
        throw new Error('当前内核不能在打开前附上 Sketch 库')
      }
      importStage = 233 // decode
      const [project, ...attached] = buffers
      const decodedJson = kernel.import_sketch_with_libraries_json(new Uint8Array(project), attached.map(buffer => new Uint8Array(buffer)))
      for (const buffer of buffers) detachArrayBuffer(buffer)
      buffers.length = 0
      const result = parseDocumentJson<{ document: DesignDocument }>(decodedJson)
      prepareSketchLayers(result.document)
      result.document.id = uid()
      result.document.name = event.data.name || result.document.name
      await applyBundledSketchFonts(result.document)
      self.postMessage({ result })
      return
    }
    if (event.data.format === 'sketch-export') {
      await initializeKernelModule()
      const { export_sketch_json } = await import('./generated/design-kernel/design_kernel')
      const bytes = ownedArrayBuffer(export_sketch_json(serializeDocumentJson(event.data.document)))
      self.postMessage({ bytes }, { transfer: [bytes] })
      return
    }
    if (event.data.format === 'sketch-export-report') {
      await initializeKernelModule()
      const kernel = await import('./generated/design-kernel/design_kernel') as typeof import('./generated/design-kernel/design_kernel') & {
        export_sketch_report_options_json?: (json: string, options: string) => [Uint8Array, string[], unknown]
      }
      const source = serializeDocumentJson(event.data.document)
      const meshRasterSize = event.data.meshRasterSize
      const options = JSON.stringify({
        ...(meshRasterSize === undefined ? {} : { meshRasterSize }),
        ...(event.data.discardProprietary ? { discardProprietary: true } : {}),
      })
      const [archive, notices, affectedLayers] = typeof kernel.export_sketch_report_options_json === 'function'
        ? kernel.export_sketch_report_options_json(source, options)
        : kernel.export_sketch_report_json(source)
      const bytes = archive.buffer
      self.postMessage({ bytes, notices, affectedLayers }, { transfer: [bytes] })
      return
    }
    if (event.data.format === 'sketch-export-baked') {
      await initializeKernelModule()
      const kernel = await import('./generated/design-kernel/design_kernel') as typeof import('./generated/design-kernel/design_kernel') & {
        export_sketch_baked_report_json?: (json: string, options: string) => [Uint8Array, number, string[]]
      }
      const source = serializeDocumentJson(event.data.document)
      const meshRasterSize = event.data.meshRasterSize
      const options = JSON.stringify(meshRasterSize === undefined ? {} : { meshRasterSize })
      const report = typeof kernel.export_sketch_baked_report_json === 'function'
        ? kernel.export_sketch_baked_report_json(source, options)
        : ([...kernel.export_sketch_baked_json(source), []] as unknown as [Uint8Array, number, string[]])
      const [archive, baked, notices] = report
      const bytes = archive.buffer
      self.postMessage({ bytes, baked, notices }, { transfer: [bytes] })
      return
    }
    if (event.data.format === 'sketch-export-image-appearance') {
      await initializeKernelModule()
      const kernel = await import('./generated/design-kernel/design_kernel') as typeof import('./generated/design-kernel/design_kernel') & {
        export_sketch_image_appearance_report_json?: (json: string, options: string) => [Uint8Array, string, string[]]
      }
      const source = serializeDocumentJson(event.data.document)
      const options = JSON.stringify(event.data.meshRasterSize === undefined ? {} : { meshRasterSize: event.data.meshRasterSize })
      const [archive, diagnostics, notices] = event.data.resolveFontConflicts
        ? kernel.export_sketch_image_appearance_compatible_json(source, options)
        : typeof kernel.export_sketch_image_appearance_report_json === 'function'
          ? kernel.export_sketch_image_appearance_report_json(source, options)
          : kernel.export_sketch_image_appearance_json(source)
      const bytes = ownedArrayBuffer(archive)
      const affectedLayers = JSON.parse(diagnostics)
      self.postMessage({ bytes, affectedLayers, notices: Array.isArray(notices) ? notices : [] }, { transfer: [bytes] })
      return
    }
    if (event.data.format === 'editable-files') {
      const { document, params, context } = event.data.job
      await initializeKernelModule()
      const { exportDesignFiles } = await import('./automation/design-files')
      const { AutomationError } = await import('./automation/types')
      try {
        self.postMessage({ result: exportDesignFiles(document, params, context) })
      } catch (error) {
        if (!(error instanceof AutomationError)) throw error
        self.postMessage({ failure: { code: error.code, message: error.message } })
      }
      return
    }
    if (event.data.format === 'fd-export') {
      await initializeKernelModule()
      const { forma_encode_json } = await import('./generated/design-kernel/design_kernel')
      const bytes = ownedArrayBuffer(forma_encode_json(serializeDocumentJson(event.data.document)))
      self.postMessage({ bytes }, { transfer: [bytes] })
      return
    }
    if (event.data.format === 'fig-export') {
      await initializeKernelModule()
      const kernel = await import('./generated/design-kernel/design_kernel')
      const doc = event.data.document
      const source = serializeDocumentJson(doc)
      const font = await resolveFigPreviewFont(doc, source.length)
      const probe = cancellationProbe(event.data.cancellation)
      const cancellable = kernel as typeof kernel & {
        export_fig_report_json_cancellable?: (json: string, pageId: string | undefined, font: Uint8Array | undefined, probe: () => boolean) => [Uint8Array, string[], string[], unknown]
      }
      const [archive, omittedPresetFormats, fidelityNotes, affectedLayers] = probe && typeof cancellable.export_fig_report_json_cancellable === 'function'
        ? cancellable.export_fig_report_json_cancellable(source, event.data.pageId, font, probe)
        : kernel.export_fig_report_json(source, event.data.pageId, font)
      const injected = injectFigDevMeasures(new Uint8Array(archive.buffer, archive.byteOffset, archive.byteLength), doc)
      const bytes = injected.byteOffset === 0 && injected.byteLength === injected.buffer.byteLength
        ? injected.buffer : injected.slice().buffer
      self.postMessage({ bytes, omittedPresetFormats, fidelityNotes, affectedLayers }, { transfer: [bytes] })
      return
    }
    if (event.data.format === 'fig-export-relaxed') {
      await initializeKernelModule()
      const kernel = await import('./generated/design-kernel/design_kernel')
      const doc = event.data.document
      const source = serializeDocumentJson(doc)
      const font = await resolveFigPreviewFont(doc, source.length)
      const probe = cancellationProbe(event.data.cancellation)
      const cancellable = kernel as typeof kernel & {
        export_fig_relaxed_report_json_cancellable?: (json: string, pageId: string | undefined, font: Uint8Array | undefined, probe: () => boolean) => [Uint8Array, string[], string[], string[], unknown]
      }
      const [archive, omittedPresetFormats, fidelityNotes, discardedFeatures, affectedLayers] =
        probe && typeof cancellable.export_fig_relaxed_report_json_cancellable === 'function'
          ? cancellable.export_fig_relaxed_report_json_cancellable(source, event.data.pageId, font, probe)
          : kernel.export_fig_relaxed_report_json(source, event.data.pageId, font)
      const injected = injectFigDevMeasures(new Uint8Array(archive.buffer, archive.byteOffset, archive.byteLength), doc)
      const bytes = injected.byteOffset === 0 && injected.byteLength === injected.buffer.byteLength
        ? injected.buffer : injected.slice().buffer
      self.postMessage({ bytes, omittedPresetFormats, fidelityNotes, discardedFeatures, affectedLayers }, { transfer: [bytes] })
      return
    }
    let source: ArrayBuffer | undefined
    const { format, name, prepareRuntime } = event.data
    if ('file' in event.data) {
      // Recheck in this realm before allocating. File/Blob is not transferable;
      // only the eventual ArrayBuffer exists as a JS-owned buffer in this worker.
      assertImportInputBytes(event.data.file.size)
      if (format === 'fd' || format === 'json') assertDocumentBytes(event.data.file.size)
      importStage = 231 // read
      self.postMessage({ kind: 'import-stage', importStage })
      source = await event.data.file.arrayBuffer()
      importStage = 238 // initialize
      self.postMessage({ kind: 'import-stage', importStage })
    } else source = event.data.bytes
    assertImportInputBytes(source.byteLength)
    const releaseSource = () => {
      detachArrayBuffer(source)
      source = undefined
    }
    let bytes: Uint8Array | undefined = new Uint8Array(source)
    let result: ImportedDesign | undefined
    let cacheKey: string | undefined
    if (format === 'sketch' || format === 'sketch-library') {
      await initializeKernelModule()
      const { import_sketch_document, import_sketch_library_json } = await import('./generated/design-kernel/design_kernel')
      importStage = 233 // decode
      const sketchResult: ImportedDesign = format === 'sketch-library'
        ? parseDocumentJson(import_sketch_library_json(bytes))
        : hydrateDocumentValue(import_sketch_document(bytes))
      bytes = undefined
      releaseSource()
      prepareSketchLayers(sketchResult.document)
      if (format !== 'sketch-library') sketchResult.document.id = uid()
      sketchResult.document.name = name || sketchResult.document.name
      await applyBundledSketchFonts(sketchResult.document)
      result = sketchResult
    } else if (format === 'pdf') {
      await initializeKernelModule()
      const { import_pdf_report_json } = await import('./generated/design-kernel/design_kernel')
      importStage = 233 // decode
      const pdfJson = import_pdf_report_json(bytes)
      bytes = undefined
      releaseSource()
      const {document, warnings} = parseDocumentJson(pdfJson) as { document: DesignDocument; warnings: string[] }
      document.id = uid()
      // The PDF codec uses local sequential identifiers. Give the imported
      // tree host-independent UUIDs before shared document admission.
      const ids = new Map<string, string>(Object.keys(document.nodes).map(id => [id, uid()]))
      document.nodes = Object.fromEntries(Object.entries(document.nodes).map(([id, value]) => {
        const node = nodeFromKernel(value as DesignDocument['nodes'][string])
        const next = { ...node, id: ids.get(id)!, children: node.children.map(child => ids.get(child)!) }
        return [next.id, next]
      }))
      document.pages = document.pages.map((page: DesignDocument['pages'][number]) => ({
        ...page, id: uid(), children: page.children.map(child => ids.get(child)!),
      }))
      const containers = document.designSystem?.sketchContainers
      if (containers?.nodeMetadata && typeof containers.nodeMetadata === 'object') {
        containers.nodeMetadata = Object.fromEntries(
          Object.entries(containers.nodeMetadata).map(([id, metadata]) => [ids.get(id)!, metadata]),
        )
      }
      document.name = name || document.name
      result = { document, warnings }
    } else if (format === 'fig') {
      const [key] = await Promise.all([prepareRuntime ? figConversionKey(bytes, name, prepareRuntime) : undefined, initializeKernelModule()])
      cacheKey = key
      importStage = 233 // decode
      const cached = key ? await readFigConversion(key) : undefined
      if (cached && prepareRuntime) {
        try {
          const cachedDoc = parseDocumentJson<DesignDocument>(cached.json)
          const cachedResult: ImportedDesign = { document: cachedDoc, warnings: cached.warnings, droppedOccurrences: cached.droppedOccurrences }
          const prepared = await prepareResult(cachedResult, prepareRuntime, true)
          bytes = undefined
          releaseSource()
          postPrepared({ ...prepared, figCacheHit: true } satisfies PreparedImportResult, value => ({ prepared: value }))
          return
        } catch { /* A stale or damaged cache falls through to the source. */ }
      }
      const { importFig, retainFigTextBoxes } = await import('./import-fig')
      const { instanceTextLayouts, ...fig } = importFig(bytes ?? new Uint8Array(0), name)
      bytes = undefined
      releaseSource()
      result = await applyBundledFigFonts(fig, instanceTextLayouts, retainFigTextBoxes)
    } else if (format === 'fd' && prepareRuntime) {
      await initializeKernelModule()
      importStage = 233 // decode
      assertDocumentBytes(bytes.byteLength)
      const binary = bytes[0] === 70 && bytes[1] === 88 && bytes[2] === 68 && bytes[3] === 75
      let json: string
      if (binary) {
        const { forma_decode_json } = await import('./generated/design-kernel/design_kernel')
        json = forma_decode_json(bytes)
      } else {
        json = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      }
      bytes = undefined
      releaseSource()
      assertDocumentJson(json)
      const rewritten = replaceRootDocumentId(json, undefined, uid())
      if (rewritten !== undefined) {
        json = ''
        importStage = 234 // validate
        const prepared = await prepareJsonResult(rewritten, prepareRuntime)
        postPrepared(prepared, value => ({ prepared: value }))
        return
      }
      const parsed = parseDocumentJson(json)
      json = ''
      result = { document: validateDocument(parsed), warnings: [] }
    } else if (format === 'fd' || format === 'json' || format === 'svg' || format === 'svgz') {
      await initializeKernelModule()
      importStage = 233 // decode
      const { importDesignBytes } = await import('./import-design-bytes')
      result = await importDesignBytes(bytes, format, name, 'file' in event.data ? event.data.file.type : '')
      bytes = undefined
      releaseSource()
    } else throw new Error('不支持的导入格式')
    if (prepareRuntime) {
      if (!result) throw new Error('不支持的导入格式')
      const toPrepare = result
      result = undefined
      importStage = 234 // validate
      const prepared = await prepareResult(toPrepare, prepareRuntime, false, format === 'fig')
      postPrepared({ ...prepared, ...(cacheKey ? { figCacheKey: cacheKey, figCacheHit: false } : {}) } satisfies PreparedImportResult, value => ({ prepared: value }))
    } else self.postMessage({ result })
  } catch (error) {
    const errorName = error instanceof Error ? error.name : undefined
    self.postMessage({
      importStage,
      ...(errorName ? { errorName } : {}),
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

async function prepareJsonResult(source: string, requested: DocumentPreparationRuntime): Promise<PreparedImportResult> {
  const { documentPreparationBuild, documentPreparationRuntime, sameDocumentPreparationBuild,
    sameDocumentPreparationRuntime } = await import('./document-preparation-identity')
  if (!sameDocumentPreparationBuild(documentPreparationBuild(), requested.build)) throw new Error('文档准备构建身份不匹配')
  const { ensureKernelLayoutEngine, prepareDocumentJsonForEditing } = await import('./kernel/picking')
  await ensureKernelLayoutEngine()
  const runtime = documentPreparationRuntime()
  if (!runtime || !sameDocumentPreparationRuntime(runtime, requested)) throw new Error('文档准备内核资源身份不匹配')
  let validatedJson: string | undefined
  const document = prepareDocumentJsonForEditing(source, json => { validatedJson = json })
  if (validatedJson === undefined) throw new Error('文档准备缺少校验证书')
  return { document, warnings: [], validatedJson, runtime }
}

async function prepareResult(result: ImportedDesign, requested: DocumentPreparationRuntime, discArtifact = false, coldFig = false): Promise<PreparedImportResult> {
  const { documentPreparationBuild, documentPreparationRuntime, sameDocumentPreparationBuild,
    sameDocumentPreparationRuntime } = await import('./document-preparation-identity')
  if (!sameDocumentPreparationBuild(documentPreparationBuild(), requested.build)) throw new Error('文档准备构建身份不匹配')
  const { ensureKernelLayoutEngine, prepareDocumentForEditing, prepareFigForEditing } = await import('./kernel/picking')
  await ensureKernelLayoutEngine()
  const runtime = documentPreparationRuntime()
  if (!runtime || !sameDocumentPreparationRuntime(runtime, requested)) throw new Error('文档准备内核资源身份不匹配')
  const { createImportedCopy } = await import('./import-identity')
  const { warnings, droppedOccurrences } = result
  let copy: DesignDocument | undefined = createImportedCopy(result.document)
  if (discArtifact) {
    // The cache contains the exact post-layout JSON from this producer.
    // A new document ID still requires fresh TS and kernel admission.
    validateDocument(copy)
    const validatedJson = serializeDocumentJson(copy)
    validateKernelDocument(validatedJson)
    return { document: copy, warnings, ...(droppedOccurrences !== undefined ? { droppedOccurrences } : {}), validatedJson, runtime }
  }
  let validatedJson: string | undefined
  const capture = (json: string) => { validatedJson = json }
  const input = copy
  copy = undefined
  const document = coldFig ? await prepareFigForEditing(input, capture) : prepareDocumentForEditing(input, capture)
  if (validatedJson === undefined) throw new Error('文档准备缺少校验证书')
  return { document, warnings, ...(droppedOccurrences !== undefined ? { droppedOccurrences } : {}), validatedJson, runtime }
}
