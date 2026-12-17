import { afterEach, expect, test, vi } from 'vitest'
import { figExportFailureNotice, figExportFailureText } from './fig-export-failure-text'
import { exportFigInWorker } from './import-file-worker'
import { blank } from './model'

class ExportWorker {
  static instances: ExportWorker[] = []
  onmessage?: (event: { data: unknown }) => void
  onerror?: (event?: { message?: string }) => void
  onmessageerror?: () => void
  postMessage = vi.fn()
  terminate = vi.fn()
  constructor() { ExportWorker.instances.push(this) }
}
function installWorker() {
  ExportWorker.instances = []
  vi.stubGlobal('Worker', ExportWorker)
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

test('a FIG export timeout rejects inside the budget and surfaces localized feedback', async () => {
  installWorker()
  vi.useFakeTimers()
  const pending = exportFigInWorker(blank())
  const error = pending.catch((reason: unknown) => reason)
  await vi.advanceTimersByTimeAsync(120_000)
  const reason = await error
  expect(reason).toBeInstanceOf(Error)
  expect((reason as Error).message).toContain('FIG 导出 处理超过 120 秒预算')
  expect(figExportFailureText(reason, 'zh-CN')).toContain('120 秒预算')
  expect(figExportFailureText(reason, 'en')).toMatch(/^Cannot export native \.fig/)
  expect(ExportWorker.instances[0].terminate).toHaveBeenCalledOnce()
})

test('a worker error event without a message settles promptly instead of hanging silently', async () => {
  installWorker()
  vi.useFakeTimers()
  const pending = exportFigInWorker(blank())
  const error = pending.catch((reason: unknown) => reason)
  ExportWorker.instances[0].onerror?.(undefined)
  const reason = await error
  expect(reason).toBeInstanceOf(Error)
  expect((reason as Error).message).toContain('FIG 导出 工作进程失败')
  expect(figExportFailureText(reason, 'zh-CN')).toContain('无法导出原生 .fig')
  expect(ExportWorker.instances[0].terminate).toHaveBeenCalledOnce()
})

test('aborting a FIG export rejects with an AbortError and reclaims the worker', async () => {
  installWorker()
  const controller = new AbortController()
  const pending = exportFigInWorker(blank(), controller.signal)
  const error = pending.catch((reason: unknown) => reason)
  controller.abort()
  const reason = await error
  expect(reason).toMatchObject({ name: 'AbortError' })
  expect(ExportWorker.instances[0].terminate).toHaveBeenCalledOnce()
})

test('an unrelated transport failure still gets a clear localized/spoken FIG notice', () => {
  const error = new Error('unexpected transport failure')
  expect(figExportFailureNotice(error, 'zh-CN')).toContain('无法导出原生 .fig')
  expect(figExportFailureNotice(error, 'zh-CN')).toContain('unexpected transport failure')
  expect(figExportFailureNotice(error, 'en')).toContain('Cannot export native .fig')
})
