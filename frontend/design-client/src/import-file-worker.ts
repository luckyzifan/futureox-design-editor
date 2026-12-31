import { assertImportInputBytes } from './import-input-policy'
import { receivePrepared, SPECULATIVE_STAGE_CANVAS_MAX_BYTES } from './prepared-node-transfer'
import { ImportStage, type ImportDiagnostic } from './import-diagnostics'
import { assertDocumentBytes, documentCapacity, exportDocumentBytes } from './document-capacity'
import { FIG_WARNING_LIMITS, FIG_WARNINGS_TRUNCATED } from './import-warnings'
import type { ImportedDesign } from './import-svg'
import { validateDocument, type DesignDocument } from './model'
import { parseFigExportAffectedLayers } from './fig-export-attribution'
import { sameDocumentPreparationRuntime, type DocumentPreparationRuntime } from './document-preparation-identity'
import type { StructuredImportFormat } from './import-design-bytes'
import { kernelModuleShareDescriptor } from './kernel/module'
import { postKernelModuleShare } from './kernel/module-sharing'
import { consumeFigImporter } from './fig-import-prime'

export type WorkerImportFormat = 'fig' | 'sketch' | 'sketch-library' | 'pdf' | 'fd'
export type PreparedImportFormat = Exclude<WorkerImportFormat, 'sketch-library'> | StructuredImportFormat
export type PreparedImportResult = ImportedDesign & { validatedJson: string; runtime: DocumentPreparationRuntime; figCacheKey?: string; figCacheHit?: boolean }

const IMPORT_WORKER_MIB = 1024 * 1024
const IMPORT_WORKER_BASE_MS = 30_000
const IMPORT_WORKER_HEAVY_BASE_MS = 120_000
const IMPORT_WORKER_SCALE_STEP_MS = 10_000
const IMPORT_WORKER_HEAVY_FORMATS = new Set(['fig', 'sketch', 'sketch-with-libraries', 'fd', 'json'])
/** Host-owned worker time policy: large encoded inputs get a bounded extra
 * allowance. Progress resets the phase deadline but never past this cap. */
export const IMPORT_WORKER_MAX_BUDGET_MS = 10 * 60_000
export function importWorkerBudgetMs(format: string, inputBytes: number) {
  const base = IMPORT_WORKER_HEAVY_FORMATS.has(format) ? IMPORT_WORKER_HEAVY_BASE_MS : IMPORT_WORKER_BASE_MS
  const wholeMiB = Number.isSafeInteger(inputBytes) && inputBytes > 0 ? Math.floor(inputBytes / IMPORT_WORKER_MIB) : 0
  return Math.min(base + wholeMiB * IMPORT_WORKER_SCALE_STEP_MS, IMPORT_WORKER_MAX_BUDGET_MS)
}

// Host-owned export worker time policy. Larger documents get a bounded extra
// allowance; the caller/document can never choose the budget or exceed the cap.
const EXPORT_WORKER_BASE_BUDGET_MS = 120_000
const EXPORT_WORKER_NODE_STEP = 1_000
const EXPORT_WORKER_NODE_STEP_MS = 30_000
const EXPORT_WORKER_PAGE_STEP = 10
const EXPORT_WORKER_PAGE_STEP_MS = 10_000
export const EXPORT_WORKER_MAX_BUDGET_MS = 10 * 60_000
export function exportWorkerBudgetMs(document: DesignDocument): number {
  const nodes = document && typeof document === 'object' && document.nodes && typeof document.nodes === 'object'
    ? Object.keys(document.nodes).length : 0
  const pages = document && Array.isArray(document.pages) ? document.pages.length : 0
  const extra = Math.floor(nodes / EXPORT_WORKER_NODE_STEP) * EXPORT_WORKER_NODE_STEP_MS +
    Math.floor(Math.max(0, pages - 1) / EXPORT_WORKER_PAGE_STEP) * EXPORT_WORKER_PAGE_STEP_MS
  return Math.min(EXPORT_WORKER_MAX_BUDGET_MS, EXPORT_WORKER_BASE_BUDGET_MS + extra)
}

export function preparedImportFormat(name: string): PreparedImportFormat | undefined {
  const ext = /\.(fig|jam|deck|sketch|pdf|fd|json|svg|svgz)$/i.exec(name)?.[1].toLowerCase()
  if (ext === 'jam' || ext === 'deck') return 'fig'
  return ext as PreparedImportFormat | undefined
}

function checkImportWarnings(result: ImportedDesign, fig: boolean) {
  if (!Array.isArray(result.warnings) || result.warnings.some((warning) => typeof warning !== 'string'))
    throw new Error('文件导入兼容报告无效')
  if (!fig) return
  if (result.warnings.length > FIG_WARNING_LIMITS.count ||
      result.warnings.some(warning => warning.length > FIG_WARNING_LIMITS.messageBytes))
    throw new Error('FIG 兼容报告超限')
  const encoder = new TextEncoder()
  const sizes = result.warnings.map(warning => encoder.encode(warning).length)
  if (sizes.some(size => size > FIG_WARNING_LIMITS.messageBytes) ||
      sizes.reduce((sum, size) => sum + size, 0) > FIG_WARNING_LIMITS.totalBytes ||
      (result.droppedOccurrences !== undefined && (!Number.isSafeInteger(result.droppedOccurrences) || result.droppedOccurrences < 1)) ||
      (result.droppedOccurrences !== undefined) !== result.warnings.includes(FIG_WARNINGS_TRUNCATED))
    throw new Error('FIG 兼容报告超限或截断元数据无效')
}

/** One owned worker per import, reclaimed on completion, failure or cancellation. */
export function importFileInWorker(
  input: ArrayBuffer | File,
  name: string,
  format: WorkerImportFormat,
  signal?: AbortSignal,
  diagnostic?: ImportDiagnostic,
): Promise<ImportedDesign> {
  const isBuffer = 'byteLength' in input
  const inputBytes = isBuffer ? input.byteLength : input.size
  assertImportInputBytes(inputBytes)
  // A selected File is structured-cloned as a Blob, not eagerly read in the UI.
  // The owned worker's termination also cancels adoption after a pending read.
  // This does not promise zero-copy browser internals or streaming decoding.
  const payload = isBuffer ? { bytes: input, name, format } : { file: input, name, format }
  return runFileWorker(payload, isBuffer ? [input] : [], format.toUpperCase(), (message) => {
    const result = message.result as ImportedDesign
    diagnostic?.stage(ImportStage.validate)
    validateDocument(result.document)
    checkImportWarnings(result, format === 'fig')
    return result
  }, signal, diagnostic, importWorkerBudgetMs(format, inputBytes))
}

/** The same owned worker imports and prepares the complete design. Only the
 * final graph and its canonical validated JSON cross into the UI realm. */
export function importPreparedDesignInWorker(file: File, format: PreparedImportFormat, runtime: DocumentPreparationRuntime, signal: AbortSignal,
  diagnostic?: ImportDiagnostic, stageCanvas?: (wire: string, pageId: string) => void): Promise<PreparedImportResult> {
  diagnostic?.stage(ImportStage.admission)
  assertImportInputBytes(file.size)
  if (format === 'fd' || format === 'json') assertDocumentBytes(file.size)
  return runFileWorker({ file, name: file.name.replace(/\.[^.]+$/, ''), format, prepareRuntime: runtime },
    [], format.toUpperCase(), message => {
      diagnostic?.stage(ImportStage.validate)
      const result = message.prepared as PreparedImportResult | undefined
      if (!result?.document || typeof result.document.id !== 'string' || typeof result.validatedJson !== 'string' ||
          !sameDocumentPreparationRuntime(runtime, result.runtime) ||
          (result.figCacheKey !== undefined && (format !== 'fig' || !/^[0-9a-f]{64}$/.test(result.figCacheKey))))
        throw new Error(`${format.toUpperCase()} 文档准备响应无效`)
      checkImportWarnings(result, format === 'fig')
      const page = result.document.pages?.[0]
      if (stageCanvas && !signal.aborted && result.document.rasterProfile === 'analytic' &&
          !result.document.colorManagement && result.validatedJson.length > 0 &&
          result.validatedJson.length <= SPECULATIVE_STAGE_CANVAS_MAX_BYTES &&
          typeof page?.id === 'string' && page.id)
        stageCanvas(result.validatedJson, page.id)
      return result
    }, signal, diagnostic, importWorkerBudgetMs(format, file.size))
}

export const SKETCH_LIBRARY_COUNT_MESSAGE = '打开前请附上 1 到 8 个本地 .sketch 库'

/** Retry Sketch admission with local libraries. Size and count are checked before any byte is read. */
export function importSketchWithLibraries(
  project: ArrayBuffer | File,
  libraries: Array<ArrayBuffer | File>,
  name: string,
  signal?: AbortSignal,
  diagnostic?: ImportDiagnostic,
): Promise<ImportedDesign> {
  if (libraries.length < 1 || libraries.length > 8) throw new Error(SKETCH_LIBRARY_COUNT_MESSAGE)
  const inputs = [project, ...libraries]
  let totalBytes = 0
  for (const input of inputs) {
    const bytes = input instanceof ArrayBuffer ? input.byteLength : input.size
    assertImportInputBytes(bytes)
    totalBytes += bytes
  }
  const transfer = inputs.filter((input): input is ArrayBuffer => input instanceof ArrayBuffer)
  return runFileWorker({ format: 'sketch-with-libraries', project, libraries, name }, transfer, 'SKETCH', (message) => {
    const result = message.result as ImportedDesign
    diagnostic?.stage(ImportStage.validate)
    validateDocument(result.document)
    if (!Array.isArray(result.warnings) || result.warnings.some(warning => typeof warning !== 'string'))
      throw new Error('文件导入兼容报告无效')
    return result
  }, signal, diagnostic, importWorkerBudgetMs('sketch-with-libraries', totalBytes))
}

function exportByteLimit() {
  return Math.max(64 * 1024 * 1024, exportDocumentBytes())
}

function exportBytes(message: Record<string, unknown>, maxBytes: number, label: string) {
  if (!(message.bytes instanceof ArrayBuffer) || message.bytes.byteLength > maxBytes)
    throw new Error(`${label} 导出结果无效或超过 ${Math.floor(maxBytes / (1024 * 1024))} MB`)
  return new Uint8Array(message.bytes)
}

function figCompatibilityReport(message: Record<string, unknown>) {
  const omittedPresetFormats = message.omittedPresetFormats
  if (!Array.isArray(omittedPresetFormats) || omittedPresetFormats.length > 16 ||
      omittedPresetFormats.some(format => typeof format !== 'string' || !/^[A-Z-]{2,12}$/.test(format)))
    throw new Error('FIG 导出兼容报告无效')
  const notes = message.fidelityNotes
  if (notes !== undefined && (!Array.isArray(notes) || notes.length > 256 ||
      !notes.every(note => typeof note === 'string' && /^[a-z-]{1,96}$/.test(note))))
    throw new Error('FIG 导出兼容报告无效')
  const affected = message.affectedLayers === undefined ? undefined : parseFigExportAffectedLayers(message.affectedLayers)
  return {
    omittedPresetFormats: omittedPresetFormats as string[],
    ...(notes !== undefined && { fidelityNotes: notes as string[] }),
    ...(affected !== undefined && { affectedLayers: affected }),
  }
}

/** Compatibility export shares the same WASM codec in both application hosts. */
export function exportSketchInWorker(document: DesignDocument, signal?: AbortSignal): Promise<Uint8Array> {
  const maxBytes = exportByteLimit()
  return runFileWorker({ format: 'sketch-export', document }, [], 'Sketch 导出', message =>
    exportBytes(message, maxBytes, 'Sketch'), signal, undefined, exportWorkerBudgetMs(document))
}

/** Compatibility export that also returns the per-layer lossy notices the
 * encoder recorded (`Sketch: fill-diamond->radial`), so the desktop export
 * worker reports the same specific loss the MCP path re-derives on re-import. */
export function exportSketchReportInWorker(document: DesignDocument, signal?: AbortSignal, options?: { meshRasterSize?: number; discardProprietary?: boolean }):
  Promise<{ bytes: Uint8Array; notices: string[]; affectedLayers?: ReturnType<typeof parseFigExportAffectedLayers> }> {
  const maxBytes = exportByteLimit()
  const meshRasterSize = options?.meshRasterSize
  const discardProprietary = options?.discardProprietary
  return runFileWorker({ format: 'sketch-export-report', document, ...(meshRasterSize === undefined ? {} : { meshRasterSize }), ...(discardProprietary ? { discardProprietary: true } : {}) }, [], 'Sketch 导出', (message) => {
    const bytes = exportBytes(message, maxBytes, 'Sketch')
    const notices = message.notices
    if (!Array.isArray(notices) || notices.length > 64 ||
        notices.some(notice => typeof notice !== 'string' || notice.length > 256))
      throw new Error('Sketch 导出损失提示无效')
    const affected = message.affectedLayers === undefined ? undefined : parseFigExportAffectedLayers(message.affectedLayers)
    return { bytes, notices: notices as string[], ...(affected !== undefined && { affectedLayers: affected }) }
  }, signal, undefined, exportWorkerBudgetMs(document))
}

/** Explicit vector-baking export; the default export keeps refusing and the
 * source document is never mutated. */
export function exportSketchBakedInWorker(document: DesignDocument, signal?: AbortSignal, options?: { meshRasterSize?: number }):
  Promise<{ bytes: Uint8Array; baked: number; notices: string[] }> {
  const maxBytes = exportByteLimit()
  const meshRasterSize = options?.meshRasterSize
  return runFileWorker({ format: 'sketch-export-baked', document, ...(meshRasterSize === undefined ? {} : { meshRasterSize }) }, [], 'Sketch 烘焙导出', (message) => {
    const bytes = exportBytes(message, maxBytes, 'Sketch')
    const baked = message.baked
    if (typeof baked !== 'number' || !Number.isSafeInteger(baked) || baked < 0)
      throw new Error('Sketch 烘焙导出诊断无效')
    const notices = message.notices ?? []
    if (!Array.isArray(notices) || notices.length > 64 ||
        notices.some(notice => typeof notice !== 'string' || notice.length > 256))
      throw new Error('Sketch 导出损失提示无效')
    return { bytes, baked, notices: notices as string[] }
  }, signal, undefined, exportWorkerBudgetMs(document))
}

export type SketchImageAppearanceDiagnostic = Readonly<{
  layerId: string
  layerName: string
  paintId: string
  size: [number, number]
}>

/** Explicit rasterizing compatibility export; the source document is never mutated. */
export function exportSketchImageAppearanceInWorker(document: DesignDocument, signal?: AbortSignal, resolveFontConflicts = false, meshRasterSize?: number):
  Promise<{ bytes: Uint8Array; affectedLayers: SketchImageAppearanceDiagnostic[]; notices?: string[] }> {
  const maxBytes = exportByteLimit()
  return runFileWorker({
    format: 'sketch-export-image-appearance',
    document,
    ...(resolveFontConflicts ? { resolveFontConflicts } : {}),
    ...(meshRasterSize === undefined ? {} : { meshRasterSize }),
  }, [], 'Sketch 保留外观导出', message => {
    const bytes = exportBytes(message, maxBytes, 'Sketch')
    const affectedLayers = message.affectedLayers
    if (!Array.isArray(affectedLayers) || affectedLayers.length > 1024 || affectedLayers.some(item =>
        !item || typeof item.layerId !== 'string' || item.layerId.length > 256 ||
        typeof item.layerName !== 'string' || item.layerName.length > 1024 ||
        typeof item.paintId !== 'string' || item.paintId.length > 256 ||
        !Array.isArray(item.size) || item.size.length !== 2 ||
        item.size.some((value: unknown) => typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 8192)))
      throw new Error('Sketch 保留外观导出诊断无效')
    const notices = message.notices
    if ((resolveFontConflicts || notices !== undefined) && (!Array.isArray(notices) || notices.length > 64 ||
        notices.some(notice => typeof notice !== 'string' || notice.length > 256)))
      throw new Error('Sketch 导出损失提示无效')
    return {
      bytes,
      affectedLayers: affectedLayers as SketchImageAppearanceDiagnostic[],
      ...(notices !== undefined ? { notices: notices as string[] } : {}),
    }
  }, signal, undefined, exportWorkerBudgetMs(document))
}

function workerCancellationFlag() {
  if (typeof SharedArrayBuffer === 'undefined') return undefined
  try { return new SharedArrayBuffer(4) } catch { return undefined }
}

/** Native `.fig` archive export shares the same WASM codec in both application hosts. */
export function exportFigInWorker(document: DesignDocument, signal?: AbortSignal, pageId?: string) {
  const maxBytes = exportByteLimit()
  const cancellation = workerCancellationFlag()
  return runFileWorker({ format: 'fig-export', document, pageId, ...(cancellation ? { cancellation } : {}) }, [], 'FIG 导出', message =>
    ({ bytes: exportBytes(message, maxBytes, 'FIG'), ...figCompatibilityReport(message) }),
  signal, undefined, exportWorkerBudgetMs(document))
}

/** Explicit compatibility `.fig` export: the documented unrepresentable
 * features are discarded from the copy and reported; the source is unchanged. */
export function exportFigRelaxedInWorker(document: DesignDocument, signal?: AbortSignal, pageId?: string) {
  const maxBytes = exportByteLimit()
  const cancellation = workerCancellationFlag()
  return runFileWorker({ format: 'fig-export-relaxed', document, pageId, ...(cancellation ? { cancellation } : {}) }, [], 'FIG 兼容导出', (message) => {
    const bytes = exportBytes(message, maxBytes, 'FIG')
    const report = figCompatibilityReport(message)
    const discarded = message.discardedFeatures
    if (!Array.isArray(discarded) || discarded.length > 256 ||
        discarded.some(note => typeof note !== 'string' || !/^[a-z-]{1,96}$/.test(note)))
      throw new Error('FIG 导出丢弃报告无效')
    return { bytes, ...report, discardedFeatures: discarded as string[] }
  }, signal, undefined, exportWorkerBudgetMs(document))
}

/** Native `.fd` binary export runs off the UI thread with host-owned capacity. */
export function exportFdInWorker(document: DesignDocument, signal?: AbortSignal): Promise<Uint8Array> {
  const maxBytes = exportByteLimit()
  return runFileWorker({ format: 'fd-export', document }, [], 'FD 导出', message =>
    exportBytes(message, maxBytes, 'FD'), signal, undefined, exportWorkerBudgetMs(document))
}

/** The shared registry has already admitted this immutable snapshot. One
 * worker owns all formats and is terminated as a unit on timeout or cancel. */
export function exportDesignFilesInWorker(job: import('./automation/design-files').DesignFilesJob, signal: AbortSignal) {
  return runFileWorker({ format: 'editable-files', job }, [], 'Design export', message => {
    const failure = message.failure as { code?: string; message?: string } | undefined
    if (failure && typeof failure.code === 'string' && typeof failure.message === 'string')
      throw Object.assign(new Error(failure.message), { code: failure.code })
    const result = message.result as ReturnType<typeof import('./automation/design-files').exportDesignFiles>
    const formats = job.params.formats as string[]
    if (result?.format !== 'futureox.design-files.v1' || result.sourceDocumentId !== job.document.id ||
        result.revision !== job.context.revision || result.session !== job.context.session ||
        !Array.isArray(result.files) || result.files.length !== formats.length ||
        formats.some((format, i) => result.files[i]?.format !== format))
      throw new Error('Editable export did not match the requested document snapshot')
    return result
  }, signal, undefined, exportWorkerBudgetMs(job.document))
}

function runFileWorker<T>(
  payload: unknown,
  transfer: Transferable[],
  label: string,
  decode: (message: Record<string, unknown>) => T,
  signal?: AbortSignal,
  diagnostic?: ImportDiagnostic,
  timeoutMs = 30_000,
): Promise<T> {
  diagnostic?.stage(ImportStage.worker)
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const warmed = consumeFigImporter(signal, payload)
    const worker = warmed ?? new Worker(new URL('./import-worker.ts', import.meta.url), { type: 'module' })
    const rawCancellation = payload && typeof payload === 'object' && 'cancellation' in payload
      ? (payload as { cancellation?: unknown }).cancellation : undefined
    const cancellation = typeof SharedArrayBuffer !== 'undefined' && rawCancellation instanceof SharedArrayBuffer &&
      rawCancellation.byteLength === 4 ? new Int32Array(rawCancellation) : undefined
    let settled = false
    let stopRows: (() => void) | undefined
    let timeout: ReturnType<typeof setTimeout> | undefined
    const startedAt = Date.now()
    const maximumDeadline = startedAt + Math.max(timeoutMs, IMPORT_WORKER_MAX_BUDGET_MS)
    let deadline = Math.min(startedAt + timeoutMs, maximumDeadline)
    const timeoutError = () => new Error(`${label} 处理超过 ${Math.max(1, Math.ceil((deadline - startedAt) / 1000))} 秒预算；请拆分文件`)
    const signalCancellation = () => {
      if (!cancellation) return
      try {
        Atomics.store(cancellation, 0, 1)
        Atomics.notify(cancellation, 0)
      } catch { /* Termination remains the fail-closed boundary. */ }
    }
    const finish = (error?: unknown, result?: T) => {
      if (settled) return
      settled = true
      stopRows?.()
      if (error) signalCancellation()
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
      worker.onmessage = null
      worker.onerror = null
      worker.onmessageerror = null
      try { worker.terminate() } catch { /* Promise settlement must not depend on terminate. */ }
      if (error) reject(error)
      else resolve(result!)
    }
    const abort = () => finish(signal?.reason || new DOMException('文件导入已取消', 'AbortError'))
    const armTimeout = () => {
      clearTimeout(timeout)
      timeout = setTimeout(() => finish(timeoutError()), Math.max(0, deadline - Date.now()))
    }
    const extendDeadline = () => {
      deadline = Math.min(Date.now() + timeoutMs, maximumDeadline)
      armTimeout()
    }
    armTimeout()
    signal?.addEventListener('abort', abort, { once: true })
    const failWorker = (error: Error) => {
      if (settled) return
      // A pending File read does not prove that a generic worker/transport
      // failure came from file I/O. Keep unknown worker failures unknown.
      diagnostic?.stage(ImportStage.worker)
      finish(error)
    }
    worker.onerror = (event) => failWorker(Object.assign(new Error(event?.message || `${label} 工作进程失败`), { importStage: ImportStage.worker }))
    worker.onmessageerror = () => failWorker(Object.assign(new Error(`${label} 响应无法读取`), { importStage: ImportStage.worker }))
    worker.onmessage = (event) => {
      if (settled) return
      try {
        if (event.data?.kind === 'import-stage') {
          if (![ImportStage.read, ImportStage.initialize].includes(event.data.importStage))
            throw new Error('文件导入阶段响应无效')
          diagnostic?.stage(event.data.importStage)
          extendDeadline()
          return
        }
        if (typeof event.data?.error === 'string') {
          const workerStage = [ImportStage.read, ImportStage.initialize, ImportStage.decode, ImportStage.validate].includes(event.data.importStage)
            ? event.data.importStage as number : undefined
          if (workerStage !== undefined) diagnostic?.stage(workerStage)
          const workerError = new Error(event.data.error || '文件导入失败')
          if (workerStage !== undefined) Object.assign(workerError, { importStage: workerStage })
          if (typeof event.data.errorName === 'string' && /^(?:RangeError|RuntimeError)$/.test(event.data.errorName)) {
            Object.assign(workerError, { importErrorName: event.data.errorName })
          }
          throw workerError
        }
        if (event.data?.kind === 'prepared-rows') {
          if (!payload || typeof payload !== 'object' || !('prepareRuntime' in payload) || !payload.prepareRuntime)
            throw new Error('文件导入响应无效')
          const result = decode(event.data.header)
          worker.onmessage = null
          stopRows = receivePrepared(event.data.stream, event.data.header.prepared,
            () => finish(undefined, result), error => finish(error))
        } else finish(undefined, decode(event.data))
      } catch (error) { finish(error) }
    }
    if (signal?.aborted) { abort(); return }
    // The owned worker may adopt this realm's committed module; delivery is
    // attempted before the job so the worker never compiles its own copy.
    if (!warmed) postKernelModuleShare(worker, kernelModuleShareDescriptor())
    try { worker.postMessage({ ...(payload as object), memoryBytes: documentCapacity().memoryBytes }, transfer) }
    catch (error) { finish(error) }
  })
}
