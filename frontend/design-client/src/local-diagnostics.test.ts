// @vitest-environment node
import { expect, test, vi } from 'vitest'
import {
  localDiagnostics, recordLocalError, reportAutomationBootstrapFailure, reportEditingHistoryWarmFailure,
  reportStartupPreviewReadError, reportStartupPreviewSaveError,
} from './local-diagnostics'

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

test('startup and background reporters emit one bounded line and one local diagnostic', async () => {
  await localDiagnostics.ready
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const before = localDiagnostics.snapshot().records.length
    reportStartupPreviewReadError(new Error('read failed\n/Users/alice/private.fd'))
    reportStartupPreviewSaveError(new Error('save failed /home/bob/file.fd'))
    reportAutomationBootstrapFailure(new Error('bootstrap unavailable'))
    reportEditingHistoryWarmFailure(new Error('warm failed'))
    const lines = warn.mock.calls.map(call => String(call[0]))
    expect(lines).toHaveLength(4)
    const records = localDiagnostics.snapshot().records.slice(before)
    expect(lines[0]).toBe(`[startup-preview] 读取预览失败: read failed <path> [${records[0].requestId}]`)
    expect(lines.every((line, index) => line.endsWith(` [${records[index].requestId}]`))).toBe(true)
    expect(lines.every(line => !line.includes('\n') && !line.includes('/Users/') && !line.includes('/home/'))).toBe(true)
    expect(records.map(row => row.component)).toEqual(['storage', 'storage', 'automation', 'workspace'])
    expect(records.map(row => row.code)).toEqual(['STORAGE_ERROR', 'STORAGE_ERROR', 'OPERATION_FAILED', 'OPERATION_FAILED'])
    reportStartupPreviewReadError(new Error('again'))
    expect(warn).toHaveBeenCalledTimes(4)
  } finally {
    warn.mockRestore()
  }
})
