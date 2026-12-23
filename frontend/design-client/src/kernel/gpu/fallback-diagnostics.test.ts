// @vitest-environment node
import { afterEach, expect, test, vi } from 'vitest'
import { localDiagnostics } from '../../local-diagnostics'
import { optionalRenderFallbackMessage, reportOptionalRenderFallback } from './fallback-diagnostics'

const globalEnv = globalThis as typeof globalThis & { coreDesktop?: { renderDiagnostics?: boolean } }
afterEach(() => {
  delete globalEnv.coreDesktop
  vi.restoreAllMocks()
})

test('optional render fallbacks are silent by default and keep only a classified local diagnostic record', async () => {
  await localDiagnostics.ready
  const before = localDiagnostics.snapshot().records.length
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  reportOptionalRenderFallback('Canvas shader unavailable', new Error('validation failed\n/secret/path stack line'))
  expect(warn).not.toHaveBeenCalled()
  const records = localDiagnostics.snapshot().records
  expect(records.length).toBe(before + 1)
  expect(records.at(-1)).toMatchObject({ component: 'render', code: 'OPERATION_FAILED' })
})

test('opt-in render diagnostics log one bounded content-free line without raw error text', async () => {
  await localDiagnostics.ready
  globalEnv.coreDesktop = { renderDiagnostics: true }
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const error = new Error('validation failed\n/secret/path stack line')
  reportOptionalRenderFallback('Canvas shader unavailable', error)
  expect(warn).toHaveBeenCalledTimes(1)
  const line = String(warn.mock.calls[0]?.[0])
  expect(line).toBe('[render-fallback] Canvas shader unavailable')
  expect(line).not.toContain('validation failed')
  expect(line).not.toContain('\n')
  expect(line).not.toContain('/secret/path')
  expect(line.length).toBeLessThanOrEqual(240)
  expect(optionalRenderFallbackMessage('x'.repeat(500), error)).toBe(`[render-fallback] ${'x'.repeat(200)}`)
  expect(optionalRenderFallbackMessage('Canvas fallback', { code: 'TIMEOUT', message: '/private/path' }))
    .not.toContain('/private/path')
})
