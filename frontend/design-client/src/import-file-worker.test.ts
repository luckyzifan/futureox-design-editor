import { documentCapacity } from './document-capacity'
import { afterEach, expect, test, vi } from 'vitest'
import { blank } from './model'
import { IMPORT_WORKER_MAX_BUDGET_MS, importWorkerBudgetMs, EXPORT_WORKER_MAX_BUDGET_MS, exportFigInWorker, exportFigRelaxedInWorker, exportSketchInWorker, exportSketchReportInWorker, exportWorkerBudgetMs, importFileInWorker, importPreparedDesignInWorker, importSketchWithLibraries } from './import-file-worker'
import { figExportFailureText } from './fig-export-failure-text'
import { sketchExportFailureText } from './sketch-export-failure-text'
import { readDesignFile } from './persistence'
import { beginImportDiagnostic, ImportFailure, ImportStage } from './import-diagnostics'

class ImportWorker {
  static instances: ImportWorker[] = []
  onmessage?: (event: { data: unknown }) => void
  onerror?: (event?: { message?: string }) => void
  onmessageerror?: () => void
  postMessage = vi.fn()
  terminate = vi.fn()
  constructor() { ImportWorker.instances.push(this) }
  reply(data: unknown) { this.onmessage?.({ data }) }
}
function installWorker() {
  ImportWorker.instances = []
  vi.stubGlobal('Worker', ImportWorker)
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

test.each(['fig', 'sketch', 'pdf', 'fd'] as const)('imports %s through the same bounded worker and document contract', async (format) => {
  installWorker()
  const bytes = new ArrayBuffer(4), document = blank('shared editor')
  const result = importFileInWorker(bytes, 'shared editor', format)
  const worker = ImportWorker.instances[0]
  expect(worker.postMessage).toHaveBeenCalledWith({ bytes, name: 'shared editor', format, memoryBytes: documentCapacity().memoryBytes }, [bytes])
  worker.reply({ result: { document, warnings: ['字体需要匹配'] } })
  expect(await result).toEqual({ document, warnings: ['字体需要匹配'] })
  expect(worker.terminate).toHaveBeenCalledOnce()
  expect(worker.onmessage).toBeNull()
  expect(worker.onerror).toBeNull()
  expect(worker.onmessageerror).toBeNull()
})

test('cancelling an in-flight import reclaims the worker and ignores a late success', async () => {
  installWorker()
  const controller = new AbortController()
  const result = importFileInWorker(new ArrayBuffer(1), 'cancelled', 'sketch', controller.signal)
  const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' })
  controller.abort()
  ImportWorker.instances[0].reply({ result: { document: blank(), warnings: [] } })
  await rejected
  expect(ImportWorker.instances[0].terminate).toHaveBeenCalledOnce()
})

test.each(['fig', 'sketch', 'pdf', 'svg', 'svgz', 'json', 'fd'] as const)('a prepared %s returns from its owned worker with matching resource identity', async format => {
  installWorker()
  const file = new File([new Uint8Array([1])], `project.${format}`)
  const runtime = { build: { sourceSha256: 'a'.repeat(64), wasmInputSha256: 'b'.repeat(64) },
    wasmSha256: 'b'.repeat(64), fontSha256: 'c'.repeat(64) }
  const document = blank('prepared')
  const prepared = { document, warnings: [], validatedJson: JSON.stringify(document), runtime }
  const promise = importPreparedDesignInWorker(file, format, runtime, new AbortController().signal)
  const worker = ImportWorker.instances[0]
  expect(worker.postMessage).toHaveBeenCalledWith({ format, file, name: 'project', prepareRuntime: runtime, memoryBytes: documentCapacity().memoryBytes }, [])
  worker.reply({ prepared })
  expect(await promise).toBe(prepared)
  const mismatch = importPreparedDesignInWorker(file, format, runtime, new AbortController().signal)
  const rejected = expect(mismatch).rejects.toThrow(/响应无效/)
  ImportWorker.instances[1].reply({ prepared: { ...prepared, runtime: { ...runtime, fontSha256: 'd'.repeat(64) } } })
  await rejected
  expect(ImportWorker.instances[1].terminate).toHaveBeenCalledOnce()
})

test('an already cancelled import creates no worker', () => {
  installWorker()
  const controller = new AbortController(); controller.abort()
  expect(() => importFileInWorker(new ArrayBuffer(1), 'cancelled', 'sketch', controller.signal)).toThrow()
  expect(ImportWorker.instances).toHaveLength(0)
})

test.each([
  { error: 'ZIP contains unsupported data' },
  { result: { document: { schemaVersion: 999 }, warnings: [] } },
  { result: { document: blank(), warnings: [42] } },
])('failed or malformed imports cannot adopt a document', async (reply) => {
  installWorker()
  const result = importFileInWorker(new ArrayBuffer(1), 'invalid', 'sketch')
  const rejected = expect(result).rejects.toThrow()
  ImportWorker.instances[0].reply(reply)
  await rejected
  expect(ImportWorker.instances[0].terminate).toHaveBeenCalledOnce()
})

test('timed out import reclaims its worker without a retry', async () => {
  installWorker(); vi.useFakeTimers()
  const result = importFileInWorker(new ArrayBuffer(1), 'slow', 'sketch')
  const rejected = expect(result).rejects.toThrow('120 秒预算')
  await vi.advanceTimersByTimeAsync(120_000)
  await rejected
  expect(ImportWorker.instances).toHaveLength(1)
  expect(ImportWorker.instances[0].terminate).toHaveBeenCalledOnce()
})

test('large prepared FIG import uses its size-scaled budget and rejects without adopting a document', async () => {
  installWorker(); vi.useFakeTimers()
  const file = new File([new Uint8Array([1])], 'large.fig')
  Object.defineProperty(file, 'size', { value: 24.5 * 1024 * 1024 })
  const runtime = { build: { sourceSha256: 'a'.repeat(64), wasmInputSha256: 'b'.repeat(64) },
    wasmSha256: 'b'.repeat(64), fontSha256: 'c'.repeat(64) }
  const promise = importPreparedDesignInWorker(file, 'fig', runtime, new AbortController().signal)
  const rejected = expect(promise).rejects.toThrow('360 秒预算')
  const worker = ImportWorker.instances[0]
  await vi.advanceTimersByTimeAsync(359_999)
  expect(worker.terminate).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  await rejected
  expect(worker.terminate).toHaveBeenCalledOnce()
})

test('worker budgets scale with encoded MiB and stay bounded by the host cap', () => {
  expect(importWorkerBudgetMs('fig', 1)).toBe(120_000)
  expect(importWorkerBudgetMs('fig', 24.5 * 1024 * 1024)).toBe(360_000)
  expect(importWorkerBudgetMs('fig', 60 * 1024 * 1024)).toBe(IMPORT_WORKER_MAX_BUDGET_MS)
  expect(importWorkerBudgetMs('fig', 1024 ** 3)).toBe(IMPORT_WORKER_MAX_BUDGET_MS)
  expect(importWorkerBudgetMs('pdf', 1)).toBe(30_000)
  expect(importWorkerBudgetMs('pdf', 10 * 1024 * 1024)).toBe(130_000)
  expect(importWorkerBudgetMs('sketch-with-libraries', 60 * 1024 * 1024)).toBe(IMPORT_WORKER_MAX_BUDGET_MS)
})

test('valid worker progress resets the deadline within the bounded maximum', async () => {
  installWorker(); vi.useFakeTimers()
  const result = importFileInWorker(new ArrayBuffer(1), 'progress', 'pdf')
  const outcome = result.then(() => 'resolved', error => (error as Error).message)
  const worker = ImportWorker.instances[0]
  let settled = false
  void outcome.then(() => { settled = true })
  await vi.advanceTimersByTimeAsync(20_000)
  worker.reply({ kind: 'import-stage', importStage: ImportStage.read })
  await vi.advanceTimersByTimeAsync(29_999)
  await Promise.resolve()
  expect(settled).toBe(false)
  expect(worker.terminate).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(await outcome).toContain('50 秒预算')
  expect(worker.terminate).toHaveBeenCalledOnce()
})

test('repeated progress cannot extend a worker beyond the host maximum budget', async () => {
  installWorker(); vi.useFakeTimers()
  const result = importFileInWorker(new ArrayBuffer(1), 'unbounded-progress', 'pdf')
  const outcome = result.then(() => 'resolved', error => (error as Error).message)
  const worker = ImportWorker.instances[0]
  for (let elapsed = 20_000; elapsed < IMPORT_WORKER_MAX_BUDGET_MS; elapsed += 20_000) {
    await vi.advanceTimersByTimeAsync(20_000)
    worker.reply({ kind: 'import-stage', importStage: ImportStage.read })
  }
  await vi.advanceTimersByTimeAsync(20_000)
  expect(await outcome).toBe(`PDF 处理超过 ${IMPORT_WORKER_MAX_BUDGET_MS / 1000} 秒预算；请拆分文件`)
  expect(worker.terminate).toHaveBeenCalledOnce()
})

test('oversized Sketch input is rejected before reading or creating a worker', async () => {
  installWorker()
  const arrayBuffer = vi.fn()
  await expect(readDesignFile({ name: 'large.sketch', size: 1024 ** 3 + 1, arrayBuffer } as unknown as File))
    .rejects.toThrow('1 GiB')
  expect(arrayBuffer).not.toHaveBeenCalled()
  expect(ImportWorker.instances).toHaveLength(0)
})

test('Sketch library attach checks every file size before reading or creating a worker', async () => {
  installWorker()
  const projectRead = vi.fn()
  const libraryRead = vi.fn()
  const project = { name: 'uswds-project.sketch', size: 4, arrayBuffer: projectRead } as unknown as File
  const library = { name: 'uswds.sketch', size: 1024 ** 3 + 1, arrayBuffer: libraryRead } as unknown as File
  expect(() => importSketchWithLibraries(project, [library], 'uswds-project')).toThrow('1 GiB')
  expect(projectRead).not.toHaveBeenCalled()
  expect(libraryRead).not.toHaveBeenCalled()
  expect(ImportWorker.instances).toHaveLength(0)
})

test('Sketch library attach rejects a bad count before reading', async () => {
  installWorker()
  const read = vi.fn()
  const project = { name: 'project.sketch', size: 4, arrayBuffer: read } as unknown as File
  expect(() => importSketchWithLibraries(project, [], 'project')).toThrow('1 到 8')
  const libraries = Array.from({ length: 9 }, () => ({ name: 'lib.sketch', size: 4, arrayBuffer: read }) as unknown as File)
  expect(() => importSketchWithLibraries(project, libraries, 'project')).toThrow('1 到 8')
  expect(read).not.toHaveBeenCalled()
  expect(ImportWorker.instances).toHaveLength(0)
})

test('Sketch library attach gives the owned worker the unread files', async () => {
  installWorker()
  const project = new File([new Uint8Array([1])], 'project.sketch')
  const library = new File([new Uint8Array([2])], 'library.sketch')
  const projectRead = vi.spyOn(project, 'arrayBuffer')
  const libraryRead = vi.spyOn(library, 'arrayBuffer')
  const result = importSketchWithLibraries(project, [library], 'project')
  const worker = ImportWorker.instances[0]
  expect(projectRead).not.toHaveBeenCalled()
  expect(libraryRead).not.toHaveBeenCalled()
  expect(worker.postMessage).toHaveBeenCalledWith({ format: 'sketch-with-libraries', project, libraries: [library], name: 'project', memoryBytes: documentCapacity().memoryBytes }, [])
  worker.reply({ result: { document: blank('project'), warnings: [] } })
  expect((await result).document.name).toBe('project')
  expect(worker.terminate).toHaveBeenCalledOnce()
})

test('a library admission failure does not adopt a document', async () => {
  installWorker()
  const project = new File([new Uint8Array([1])], 'project.sketch')
  const library = new File([new Uint8Array([2])], 'library.sketch')
  const projectRead = vi.spyOn(project, 'arrayBuffer')
  const libraryRead = vi.spyOn(library, 'arrayBuffer')
  const result = importSketchWithLibraries(project, [library], 'project')
  const rejected = expect(result).rejects.toThrow('embedded symbol master')
  ImportWorker.instances[0].reply({ importStage: 233, error: 'unsupported lossless conversion: Sketch instance requires an embedded symbol master: MISSING。上游定义缺失' })
  await rejected
  expect(ImportWorker.instances[0].terminate).toHaveBeenCalledOnce()
  expect(projectRead).not.toHaveBeenCalled()
  expect(libraryRead).not.toHaveBeenCalled()
})

test('Sketch file selection reaches the shared importer and keeps its display name', async () => {
  installWorker()
  const result = readDesignFile(new File([new Uint8Array([80, 75])], '117.SKETCH'))
  await vi.waitFor(() => expect(ImportWorker.instances).toHaveLength(1))
  const worker = ImportWorker.instances[0]
  expect(worker.postMessage.mock.calls[0][0]).toMatchObject({ name: '117', format: 'sketch' })
  worker.reply({ result: { document: blank('117'), warnings: [] } })
  expect((await result).document.name).toBe('117')
})

test('Sketch compatibility export reclaims the worker and returns owned archive bytes', async () => {
  installWorker()
  const document = blank(), result = exportSketchInWorker(document)
  const worker = ImportWorker.instances[0]
  expect(worker.postMessage.mock.calls[0][0]).toEqual({ format: 'sketch-export', document, memoryBytes: documentCapacity().memoryBytes })
  worker.reply({ bytes: new Uint8Array([80, 75, 3, 4]).buffer })
  expect(await result).toEqual(new Uint8Array([80, 75, 3, 4]))
  expect(worker.terminate).toHaveBeenCalledOnce()
})

test('passes the selected FIG page to the owned export worker', async () => {
  installWorker()
  const document = blank()
  const pageId = document.pages[0].id
  const result = exportFigInWorker(document, undefined, pageId)
  const worker = ImportWorker.instances[0]
  expect(worker.postMessage.mock.calls[0][0]).toMatchObject({ format: 'fig-export', pageId })
  worker.reply({ bytes: new Uint8Array([80, 75, 3, 4]).buffer, omittedPresetFormats: ['WEBP'] })
  expect(await result).toEqual({ bytes: new Uint8Array([80, 75, 3, 4]), omittedPresetFormats: ['WEBP'] })
})

test.each(['cancel', 'timeout'] as const)('late FIG response after %s is not decoded', async reason => {
  installWorker(); vi.useFakeTimers()
  const controller = new AbortController()
  const result = importFileInWorker(new ArrayBuffer(1), 'late', 'fig', controller.signal)
  const rejected = expect(result).rejects.toThrow()
  if (reason === 'cancel') controller.abort()
  else await vi.advanceTimersByTimeAsync(120_000)
  await rejected
  const read = vi.fn(() => { throw new Error('Late payload must never be inspected') })
  ImportWorker.instances[0].reply(Object.defineProperty({}, 'error', { get: read }))
  expect(read).not.toHaveBeenCalled()
  expect(ImportWorker.instances[0].terminate).toHaveBeenCalledOnce()
})

test('FIG worker response preserves explicit dropped warning metadata', async () => {
  installWorker()
  const result = importFileInWorker(new ArrayBuffer(1), 'warnings', 'fig')
  ImportWorker.instances[0].reply({ result: { document: blank(),
    warnings: ['FIG compatibility warnings truncated; see droppedOccurrences.'], droppedOccurrences: 42 } })
  expect((await result).droppedOccurrences).toBe(42)
})

test('FIG export timeout surfaces the budget error and reclaims the worker', async () => {
  installWorker(); vi.useFakeTimers()
  const result = exportFigInWorker(blank())
  const rejected = expect(result).rejects.toThrow('FIG 导出 处理超过 120 秒预算；请拆分文件')
  await vi.advanceTimersByTimeAsync(120_000)
  await rejected
  expect(ImportWorker.instances).toHaveLength(1)
  expect(ImportWorker.instances[0].terminate).toHaveBeenCalledOnce()
})

test('FIG export worker failure surfaces the error instead of resolving', async () => {
  installWorker()
  const result = exportFigInWorker(blank())
  const rejected = expect(result).rejects.toThrow('FIG export cannot preserve board content')
  ImportWorker.instances[0].reply({ error: 'FIG export cannot preserve board content' })
  await rejected
  expect(ImportWorker.instances[0].terminate).toHaveBeenCalledOnce()
})

test.each([
  { warnings: Array.from({ length: 129 }, () => 'x') },
  { warnings: ['字'.repeat(400)] },
  { warnings: ['x'], droppedOccurrences: 1 },
  { warnings: ['FIG compatibility warnings truncated; see droppedOccurrences.'] },
  { warnings: ['FIG compatibility warnings truncated; see droppedOccurrences.'], droppedOccurrences: -1 },
])('FIG worker rejects malformed warning bounds/metadata', async report => {
  installWorker()
  const result = importFileInWorker(new ArrayBuffer(1), 'warnings', 'fig')
  const rejected = expect(result).rejects.toThrow()
  ImportWorker.instances[0].reply({ result: { document: blank(), ...report } })
  await rejected
})


test.each(['fig', 'sketch', 'pdf'] as const)('selected %s File is owned by its worker before reading', async format => {
  installWorker()
  const file = new File([new Uint8Array([1, 2, 3])], `local.${format}`)
  const read = vi.spyOn(file, 'arrayBuffer')
  const result = readDesignFile(file)
  const worker = ImportWorker.instances[0]
  expect(read).not.toHaveBeenCalled()
  expect(worker.postMessage).toHaveBeenCalledWith({ file, name: 'local', format,
    memoryBytes: documentCapacity().memoryBytes }, [])
  worker.reply({ kind: 'import-stage', importStage: 231 })
  worker.reply({ kind: 'import-stage', importStage: 238 })
  expect(worker.terminate).not.toHaveBeenCalled()
  worker.reply({ result: { document: blank('local'), warnings: [] } })
  expect((await result).document.name).toBe('local')
  expect(worker.terminate).toHaveBeenCalledOnce()
})

test.each(['cancel', 'timeout'] as const)('a selected File waiting to read is reclaimed on %s', async reason => {
  installWorker(); vi.useFakeTimers()
  const file = new File(['pending'], 'local.fig')
  const read = vi.spyOn(file, 'arrayBuffer')
  const controller = new AbortController()
  const result = readDesignFile(file, controller.signal)
  const rejected = expect(result).rejects.toThrow()
  const worker = ImportWorker.instances[0]
  worker.reply({ kind: 'import-stage', importStage: 231 })
  if (reason === 'cancel') controller.abort()
  else await vi.advanceTimersByTimeAsync(120_000)
  await rejected
  worker.reply({ result: { document: blank('late'), warnings: [] } })
  expect(read).not.toHaveBeenCalled()
  expect(worker.terminate).toHaveBeenCalledOnce()
})

test('worker file-read failure retains read-stage attribution and rejects without adoption', async () => {
  installWorker()
  const file = new File(['x'], 'local.fig')
  const diagnostic = beginImportDiagnostic(file, 'open', { actionId: 1, actionOwner: 1 })
  const result = readDesignFile(file, undefined, diagnostic).catch(error => error)
  ImportWorker.instances[0].reply({ importStage: ImportStage.read, error: 'cannot read file' })
  const error = await result
  expect(error).toBeInstanceOf(Error)
  expect(error.message).toBe('cannot read file')
  expect(diagnostic.fail(error)).toBe(ImportFailure.read)
  expect(ImportWorker.instances[0].terminate).toHaveBeenCalledOnce()
})


test.each(['onerror', 'onmessageerror'] as const)('generic %s during file reading stays an unknown worker failure', async callback => {
  installWorker()
  const file = new File(['x'], 'local.fig')
  const diagnostic = beginImportDiagnostic(file, 'open', { actionId: 2, actionOwner: 1 })
  const result = readDesignFile(file, undefined, diagnostic).catch(error => error)
  const worker = ImportWorker.instances[0]
  worker.reply({ kind: 'import-stage', importStage: ImportStage.read })
  if (callback === 'onerror') worker.onerror?.({ message: 'worker crashed' })
  else worker.onmessageerror?.()
  const error = await result
  expect(error).toBeInstanceOf(Error)
  expect(diagnostic.fail(error)).toBe(ImportFailure.unknown)
  expect(worker.terminate).toHaveBeenCalledOnce()
})

test('an explicit empty read-error message remains a read failure with bounded fallback text', async () => {
  installWorker()
  const file = new File(['x'], 'local.fig')
  const diagnostic = beginImportDiagnostic(file, 'open', { actionId: 3, actionOwner: 1 })
  const result = readDesignFile(file, undefined, diagnostic).catch(error => error)
  const worker = ImportWorker.instances[0]
  worker.reply({ kind: 'import-stage', importStage: ImportStage.read })
  worker.reply({ importStage: ImportStage.read, error: '' })
  const error = await result
  expect(error).toBeInstanceOf(Error)
  expect(error.message).toBe('文件导入失败')
  expect(diagnostic.fail(error)).toBe(ImportFailure.read)
  expect(worker.terminate).toHaveBeenCalledOnce()
})

test.each(['onerror', 'onmessageerror', 'read-error'] as const)('late %s cannot replace cancellation after a pending file read', async callback => {
  installWorker()
  const controller = new AbortController()
  const file = new File(['x'], 'local.fig')
  const diagnostic = beginImportDiagnostic(file, 'open', { actionId: 4, actionOwner: 1 })
  diagnostic.bindRequest({ signal: controller.signal, isCurrent: () => true })
  const result = readDesignFile(file, controller.signal, diagnostic).catch(error => error)
  const worker = ImportWorker.instances[0]
  worker.reply({ kind: 'import-stage', importStage: ImportStage.read })
  controller.abort()
  if (callback === 'onerror') worker.onerror?.({ message: 'late worker crash' })
  else if (callback === 'onmessageerror') worker.onmessageerror?.()
  else worker.reply({ importStage: ImportStage.read, error: '' })
  const error = await result
  expect(error).toMatchObject({ name: 'AbortError' })
  expect(diagnostic.fail(error)).toBe(ImportFailure.cancelled)
  expect(worker.terminate).toHaveBeenCalledOnce()
})

test('FIG worker keeps compatibility notes and rejects malformed reports', async () => {
  installWorker()
  const notes = ['stack-line-group-alignment-not-expressible-in-fig']
  const first = exportFigInWorker(blank())
  ImportWorker.instances[0].reply({ bytes: new ArrayBuffer(4), omittedPresetFormats: [], fidelityNotes: notes })
  expect((await first).fidelityNotes).toEqual(notes)
  const second = exportFigInWorker(blank())
  const invalid = expect(second).rejects.toThrow('FIG 导出兼容报告无效')
  ImportWorker.instances[1].reply({ bytes: new ArrayBuffer(4), omittedPresetFormats: [], fidelityNotes: ['raw message'] })
  await invalid
})

test('FIG export timeout rejects, signals cancellation, reclaims the worker and localizes', async () => {
  installWorker(); vi.useFakeTimers()
  const pending = exportFigInWorker(blank())
  const error = pending.catch((reason: unknown) => reason)
  const worker = ImportWorker.instances[0]
  const payload = worker.postMessage.mock.calls[0][0] as { cancellation?: SharedArrayBuffer }
  const flag = payload.cancellation ? new Int32Array(payload.cancellation) : undefined
  if (flag) expect(Atomics.load(flag, 0)).toBe(0)
  await vi.advanceTimersByTimeAsync(120_000)
  const reason = await error
  expect(reason).toBeInstanceOf(Error)
  expect((reason as Error).message).toContain('FIG 导出 处理超过 120 秒预算')
  if (flag) expect(Atomics.load(flag, 0)).toBe(1)
  expect(worker.terminate).toHaveBeenCalledOnce()
  expect(figExportFailureText(reason, 'zh-CN')).toMatch(/^无法导出原生 \.fig：生成时间超过 120 秒预算/)
  expect(figExportFailureText(reason, 'en')).toMatch(/^Cannot export native \.fig: generation exceeded the 120-second budget/)
})

test('FIG export timeout still rejects when worker termination throws', async () => {
  installWorker(); vi.useFakeTimers()
  const pending = exportFigInWorker(blank())
  const error = pending.catch((reason: unknown) => reason)
  ImportWorker.instances[0].terminate.mockImplementation(() => { throw new Error('terminate failed') })
  await vi.advanceTimersByTimeAsync(120_000)
  const reason = await error
  expect(reason).toBeInstanceOf(Error)
  expect((reason as Error).message).toContain('FIG 导出 处理超过 120 秒预算')
  expect(ImportWorker.instances[0].terminate).toHaveBeenCalledOnce()
})

test.each(['onerror', 'onmessageerror'] as const)('FIG export %s without a message settles with a localized error', async kind => {
  installWorker()
  const pending = exportFigInWorker(blank())
  const error = pending.catch((reason: unknown) => reason)
  const worker = ImportWorker.instances[0]
  if (kind === 'onerror') worker.onerror?.(undefined)
  else worker.onmessageerror?.()
  const reason = await error
  expect(reason).toBeInstanceOf(Error)
  expect((reason as Error).message).toContain(kind === 'onerror' ? 'FIG 导出 工作进程失败' : 'FIG 导出 响应无法读取')
  expect(figExportFailureText(reason, 'zh-CN')).toContain('无法导出原生 .fig')
  expect(figExportFailureText(reason, 'en')).toContain('Cannot export native .fig')
  expect(worker.terminate).toHaveBeenCalledOnce()
})

function nodesDocument(count: number) {
  const document = blank()
  document.nodes = Object.fromEntries(Array.from({ length: count }, (_, index) => [`node-${index}`, { id: `node-${index}` } as never]))
  return document
}

test('export worker budgets scale with document workload and stay bounded', () => {
  expect(exportWorkerBudgetMs(blank())).toBe(120_000)
  expect(exportWorkerBudgetMs(nodesDocument(999))).toBe(120_000)
  expect(exportWorkerBudgetMs(nodesDocument(1_000))).toBe(150_000)
  const pages = nodesDocument(2_000)
  pages.pages = Array.from({ length: 11 }, (_, index) => ({ ...pages.pages[0], id: `page-${index}` }))
  expect(exportWorkerBudgetMs(pages)).toBe(190_000)
  expect(exportWorkerBudgetMs(nodesDocument(50_000))).toBe(EXPORT_WORKER_MAX_BUDGET_MS)
})

test('a large Sketch export uses its scaled timeout budget and localizes the timeout', async () => {
  installWorker(); vi.useFakeTimers()
  const pending = exportSketchReportInWorker(nodesDocument(2_000))
  const error = pending.catch((reason: unknown) => reason)
  const worker = ImportWorker.instances[0]
  await vi.advanceTimersByTimeAsync(179_999)
  expect(worker.terminate).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  const reason = await error
  expect(reason).toBeInstanceOf(Error)
  expect((reason as Error).message).toContain('Sketch 导出 处理超过 180 秒预算')
  expect(sketchExportFailureText(reason, 'zh-CN')).toContain('生成时间超过 180 秒预算')
  expect(sketchExportFailureText(reason, 'en')).toContain('exceeded the 180-second budget')
  expect(worker.terminate).toHaveBeenCalledOnce()
})

test.each(['onerror', 'onmessageerror'] as const)('Sketch export %s without a message settles with a localized error', async kind => {
  installWorker()
  const pending = exportSketchReportInWorker(blank())
  const error = pending.catch((reason: unknown) => reason)
  const worker = ImportWorker.instances[0]
  if (kind === 'onerror') worker.onerror?.(undefined)
  else worker.onmessageerror?.()
  const reason = await error
  expect(reason).toBeInstanceOf(Error)
  expect((reason as Error).message).toContain(kind === 'onerror' ? 'Sketch 导出 工作进程失败' : 'Sketch 导出 响应无法读取')
  expect(sketchExportFailureText(reason, 'zh-CN')).toContain('无法导出 Sketch')
  expect(sketchExportFailureText(reason, 'en')).toContain('Cannot export Sketch')
  expect(worker.terminate).toHaveBeenCalledOnce()
})

test('#7939 exportFigRelaxedInWorker accepts >16 fidelityNotes and discardedFeatures up to kernel cap 256', async () => {
  installWorker()
  const pending = exportFigRelaxedInWorker(blank('Many compat notes'))
  const worker = ImportWorker.instances[0]
  const notes = Array.from({ length: 24 }, (_, idx) => `note-${String.fromCharCode(97 + (idx % 26))}-loss`)
  const discarded = Array.from({ length: 24 }, (_, idx) => `discarded-${String.fromCharCode(97 + (idx % 26))}-feature`)
  worker.reply({
    bytes: new ArrayBuffer(8),
    omittedPresetFormats: [],
    fidelityNotes: notes,
    discardedFeatures: discarded,
  })
  const result = await pending
  expect(result.bytes.byteLength).toBe(8)
  expect(result.fidelityNotes).toEqual(notes)
  expect(result.discardedFeatures).toEqual(discarded)
})

test('#7734 FIG worker accepts camelCase and digit-bearing kernel report slugs and rejects malformed ones', async () => {
  installWorker()
  const strictNotes = [
    'baselineOffset-retained-for-futureox',
    'pathOffset-retained-for-futureox',
    'stackingOrder-retained-for-futureox',
    'reverseFlow-retained-for-futureox',
    'relativeSizing-retained-for-futureox',
    'display-p3-compositing-space-not-expressible-in-fig',
  ]
  const strictPending = exportFigInWorker(blank('Strict camelCase & P3 notes'))
  ImportWorker.instances[0].reply({
    bytes: new ArrayBuffer(8),
    omittedPresetFormats: ['JP2', 'PDF-VECTOR'],
    fidelityNotes: strictNotes,
  })
  expect(await strictPending).toMatchObject({
    omittedPresetFormats: ['JP2', 'PDF-VECTOR'],
    fidelityNotes: strictNotes,
  })

  const relaxedPending = exportFigRelaxedInWorker(blank('Relaxed P3 discarded'))
  ImportWorker.instances[1].reply({
    bytes: new ArrayBuffer(8),
    omittedPresetFormats: ['MP4'],
    fidelityNotes: ['baselineOffset-retained-for-futureox'],
    discardedFeatures: ['discarded-display-p3-compositing-space'],
  })
  expect(await relaxedPending).toMatchObject({
    omittedPresetFormats: ['MP4'],
    fidelityNotes: ['baselineOffset-retained-for-futureox'],
    discardedFeatures: ['discarded-display-p3-compositing-space'],
  })

  // Negative controls: spaces, control characters, lowercase format tokens, or >256 entries fail closed.
  const badNote = exportFigInWorker(blank('Bad note'))
  const badNoteExpect = expect(badNote).rejects.toThrow('FIG 导出兼容报告无效')
  ImportWorker.instances[2].reply({ bytes: new ArrayBuffer(4), omittedPresetFormats: [], fidelityNotes: ['bad note'] })
  await badNoteExpect

  const badDiscarded = exportFigRelaxedInWorker(blank('Bad discarded'))
  const badDiscardedExpect = expect(badDiscarded).rejects.toThrow('FIG 导出丢弃报告无效')
  ImportWorker.instances[3].reply({ bytes: new ArrayBuffer(4), omittedPresetFormats: [], discardedFeatures: ['bad\ndiscarded'] })
  await badDiscardedExpect

  const badFormat = exportFigInWorker(blank('Bad format'))
  const badFormatExpect = expect(badFormat).rejects.toThrow('FIG 导出兼容报告无效')
  ImportWorker.instances[4].reply({ bytes: new ArrayBuffer(4), omittedPresetFormats: ['bad fmt'] })
  await badFormatExpect
})
