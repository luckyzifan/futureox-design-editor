// @vitest-environment node
import { expect, test, vi } from 'vitest'
import { localDiagnostics } from '../../local-diagnostics'
import { optionalRenderFallbackMessage, reportOptionalRenderFallback } from './fallback-diagnostics'

test('optional render fallbacks log one bounded line and keep a local diagnostic record', async () => {
  await localDiagnostics.ready
  const before = localDiagnostics.snapshot().records.length
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const error = new Error('validation failed\n/secret/path stack line')
    reportOptionalRenderFallback('Canvas shader unavailable', error)
    expect(warn).toHaveBeenCalledTimes(1)
    const line = String(warn.mock.calls[0]?.[0])
    expect(line).toBe('[render-fallback] Canvas shader unavailable: validation failed')
    expect(line).not.toContain('\n')
    expect(line).not.toContain('/secret/path')
    const records = localDiagnostics.snapshot().records
    expect(records.length).toBe(before + 1)
    expect(records.at(-1)).toMatchObject({ component: 'render', code: 'OPERATION_FAILED' })
    expect(optionalRenderFallbackMessage('x'.repeat(500), { code: 'TIMEOUT' })).toBe(`[render-fallback] ${'x'.repeat(200)}`)
  } finally {
    warn.mockRestore()
  }
})
