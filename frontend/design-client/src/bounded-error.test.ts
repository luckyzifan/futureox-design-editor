import { describe, expect, test, vi } from 'vitest'
import { boundedErrorSummary, createBoundedFailureReporter } from './bounded-error'

describe('bounded client error diagnostics', () => {
  test('summaries stay single-line, strip control/bidi/path text and never split surrogates', () => {
    const error = new Error('failed /Users/alice/private/project.fd\nstack\tat secret\u202e')
    expect(boundedErrorSummary(error)).toBe('failed <path> stack at secret')
    const long = boundedErrorSummary(new Error('x'.repeat(400)), 'fallback', 32)
    expect(long.length).toBeLessThanOrEqual(32)
    expect(long.endsWith('…')).toBe(true)
    const summary = boundedErrorSummary(new Error('a\uD83D\uDE00'.repeat(20)), 'fallback', 12)
    const last = summary.charCodeAt(summary.length - 2)
    expect(last >= 0xd800 && last <= 0xdbff).toBe(false)
    const throwing = {}
    Object.defineProperty(throwing, 'message', { get() { throw new Error('hostile') } })
    expect(boundedErrorSummary(throwing, 'fallback')).toBe('fallback')
    expect(boundedErrorSummary('   ', 'fallback')).toBe('fallback')
  })

  test('reporter emits one bounded line and records once per window with suppression count', () => {
    let time = 10
    const record = vi.fn()
    const lines: string[] = []
    const report = createBoundedFailureReporter({ label: 'Local automation', record, sink: line => lines.push(line), now: () => time })
    const first = new Error('first /home/bob/file.fd')
    report(first)
    report(new Error('second\nline'))
    report(new Error('third'))
    expect(lines).toEqual(['Local automation: first <path>'])
    expect(record).toHaveBeenCalledTimes(1)
    expect(record).toHaveBeenCalledWith(first)
    time = 5010
    report(new Error('fourth'))
    expect(lines).toEqual(['Local automation: first <path>', 'Local automation: fourth (+2)'])
    expect(record).toHaveBeenCalledTimes(2)
    expect(lines.every(line => !/[\r\n]/.test(line))).toBe(true)
    time = 1
    report(new Error('clock reset'))
    expect(lines.at(-1)).toBe('Local automation: clock reset')
  })

  test('reporter includes only a valid local diagnostic request ID', () => {
    const requestId = 'diag-0123456789abcdef-7'
    const lines: string[] = []
    const report = createBoundedFailureReporter({ label: 'Worker', record: () => requestId, sink: line => lines.push(line) })
    report(new Error('failure'))
    expect(lines).toEqual([`Worker: failure [${requestId}]`])
    const uncorrelated = createBoundedFailureReporter({ label: 'Worker', record: () => '/Users/alice/private.fd', sink: line => lines.push(line) })
    uncorrelated(new Error('other'))
    expect(lines.at(-1)).toBe('Worker: other')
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
