// @vitest-environment node
import { expect, test } from 'vitest'
import { localDiagnostics, recordLocalError } from './local-diagnostics'

test('local diagnostics dedupe one Error instance and ignore cancelled previews', async () => {
  await localDiagnostics.ready
  const before = localDiagnostics.snapshot().records.length
  const error = new Error('single failure')
  const requestId = recordLocalError('react', error, 'REACT_ERROR')
  expect(typeof requestId).toBe('string')
  expect(recordLocalError('react', error, 'REACT_ERROR')).toBeUndefined()
  expect(recordLocalError('render', 'PREVIEW_CANCELLED')).toBeUndefined()
  expect(recordLocalError('render', Object.assign(new Error('PREVIEW_CANCELLED: superseded'), { code: 'PREVIEW_CANCELLED' }))).toBeUndefined()
  let records = localDiagnostics.snapshot().records
  expect(records.length).toBe(before + 1)
  expect(records.at(-1)?.code).toBe('REACT_ERROR')
  expect(records.at(-1)?.requestId).toBe(requestId)
  expect(typeof recordLocalError('runtime', new Error('chunk load failed'), 'PANEL_MODULE_LOAD_FAILED')).toBe('string')
  records = localDiagnostics.snapshot().records
  expect(records.at(-1)?.code).toBe('PANEL_MODULE_LOAD_FAILED')
})
