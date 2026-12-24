import { describe, expect, test, vi } from 'vitest'
import { boundedErrorCode, boundedErrorSummary, createBoundedFailureReporter } from './bounded-error'

describe('bounded client error diagnostics', () => {
  test('summaries are content-free allowlisted error codes', () => {
    const error = new Error('failed /Volumes/alice/private/project.fd token=secret\u202e')
    expect(boundedErrorSummary(error)).toBe('OPERATION_FAILED')
    expect(boundedErrorSummary({ code: 'TIMEOUT', message: '/Applications/Secret.app' })).toBe('TIMEOUT')
    expect(boundedErrorSummary(error, 'FALLBACK_CODE')).toBe('OPERATION_FAILED')
    expect(boundedErrorCode({ code: 'private-token', message: 'secret' })).toBe('OPERATION_FAILED')
    const longCode = boundedErrorSummary(new Error('x'.repeat(400)), 'OPERATION_FAILED', 4)
    expect(longCode).toBe('OPE…')
    const hostile = {}
    Object.defineProperty(hostile, 'code', { get() { throw new Error('hostile') } })
    expect(boundedErrorSummary(hostile, 'fallback')).toBe('OPERATION_FAILED')
    expect(boundedErrorSummary('   ', 'fallback')).toBe('OPERATION_FAILED')
  })

  test('reporter is silent by default and only emits content-free codes through an explicit sink', () => {
    const quietRecord = vi.fn()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errorWarn = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const quiet = createBoundedFailureReporter({ label: 'Quiet', record: quietRecord })
      quiet(new Error('secret /Volumes/private/file.fd'))
      expect(quietRecord).toHaveBeenCalledTimes(1)
      expect(warn).not.toHaveBeenCalled()
      expect(errorWarn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
      errorWarn.mockRestore()
    }

    let time = 10
    const record = vi.fn()
    const lines: string[] = []
    const report = createBoundedFailureReporter({ label: 'Local automation', record, sink: line => lines.push(line), now: () => time })
    const first = new Error('first /Volumes/bob/file.fd token=secret')
    report(first)
    report(new Error('second\nline'))
    report(new Error('third'))
    expect(lines).toEqual(['Local automation: OPERATION_FAILED'])
    expect(record).toHaveBeenCalledTimes(1)
    expect(record).toHaveBeenCalledWith(first)
    time = 5010
    report(Object.assign(new Error('fourth'), { code: 'TIMEOUT' }))
    expect(lines).toEqual(['Local automation: OPERATION_FAILED', 'Local automation: TIMEOUT (+2)'])
    expect(record).toHaveBeenCalledTimes(2)
    expect(lines.every(line => !/[\r\n]/.test(line) && !line.includes('secret') && !line.includes('/Volumes/'))).toBe(true)
    time = 1
    report(Object.assign(new Error('clock reset'), { name: 'AbortError' }))
    expect(lines.at(-1)).toBe('Local automation: ABORTED')
  })

  test('reporter includes only a valid local diagnostic request ID', () => {
    const requestId = 'diag-0123456789abcdef-7'
    const lines: string[] = []
    const report = createBoundedFailureReporter({ label: 'Worker', record: () => requestId, sink: line => lines.push(line) })
    report(new Error('/Users/alice/private.fd secret'))
    expect(lines).toEqual([`Worker: OPERATION_FAILED [${requestId}]`])
    const uncorrelated = createBoundedFailureReporter({ label: 'Worker', record: () => '/Users/alice/private.fd', sink: line => lines.push(line) })
    uncorrelated(new Error('other'))
    expect(lines.at(-1)).toBe('Worker: OPERATION_FAILED')
  })

  test('reporter survives throwing sinks and records', () => {
    const report = createBoundedFailureReporter({
      label: 'Worker',
      record: () => { throw new Error('record failed') },
      sink: () => { throw new Error('sink failed') },
    })
    expect(() => report(new Error('failure'))).not.toThrow()
  })
})
