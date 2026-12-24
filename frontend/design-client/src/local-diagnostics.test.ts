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

test('startup and background reporters stay silent by default and record only classified diagnostics', async () => {
  await localDiagnostics.ready
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const before = localDiagnostics.snapshot().records.length
    reportStartupPreviewReadError(new Error('read failed\n/Volumes/alice/private.fd token=secret'))
    reportStartupPreviewSaveError(new Error('save failed /home/bob/file.fd'))
    reportAutomationBootstrapFailure(new Error('bootstrap unavailable'))
    reportEditingHistoryWarmFailure(new Error('warm failed'))
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    const records = localDiagnostics.snapshot().records.slice(before)
    expect(records.map(row => row.component)).toEqual(['storage', 'storage', 'automation', 'workspace'])
    expect(records.map(row => row.code)).toEqual(['STORAGE_ERROR', 'STORAGE_ERROR', 'OPERATION_FAILED', 'OPERATION_FAILED'])
    expect(JSON.stringify(records)).not.toContain('secret')
    expect(JSON.stringify(records)).not.toContain('/Volumes/')
    reportStartupPreviewReadError(new Error('again'))
    expect(localDiagnostics.snapshot().records.length).toBe(before + 4)
  } finally {
    warn.mockRestore()
    error.mockRestore()
  }
})
