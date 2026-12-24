import { afterEach, expect, test, vi } from 'vitest'
import { installTestGlobals } from './test-dom'
import { exportFiltersForFilename, saveSingleExport } from './export-delivery'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('#5941 single-file export filters label MP4 and WebM as explicit video formats', () => {
  expect(exportFiltersForFilename('clip-once.mp4', 'zh-CN')).toEqual([{ name: 'MP4 视频', extensions: ['mp4'] }])
  expect(exportFiltersForFilename('clip-once.mp4', 'en')).toEqual([{ name: 'MP4 Video', extensions: ['mp4'] }])
  expect(exportFiltersForFilename('clip-once.webm', 'zh-CN')).toEqual([{ name: 'WebM 视频', extensions: ['webm'] }])
  expect(exportFiltersForFilename('clip-once.webm', 'en')).toEqual([{ name: 'WebM Video', extensions: ['webm'] }])
})

test('#5941 ExportPanel motion-preview single save forwards MP4/WebM bytes and filters to the host', async () => {
  const requests: Array<{ defaultName: string; bytes: Uint8Array; filters?: Array<{ name: string; extensions: string[] }> }> = []
  const saveExportFile = vi.fn(async (request: { defaultName: string; bytes: Uint8Array; filters?: Array<{ name: string; extensions: string[] }> }) => {
    requests.push(request)
    return {
      status: 'ok' as const,
      saved: true as const,
      displayName: request.defaultName,
      revealToken: 'token-video',
    }
  })
  installTestGlobals({ window: { coreDesktop: { version: 1, saveExportFile } } })

  const mp4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])
  const savedMp4 = await saveSingleExport('clip-once.mp4', new Blob([mp4], { type: 'video/mp4' }))
  expect(savedMp4).toMatchObject({ status: 'ok', saved: true, displayName: 'clip-once.mp4', usedNativeDialog: true })
  expect(requests[0].defaultName).toBe('clip-once.mp4')
  expect(requests[0].bytes).toEqual(mp4)
  expect(requests[0].filters).toEqual([{ name: 'MP4 视频', extensions: ['mp4'] }])

  const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f])
  const savedWebm = await saveSingleExport('clip-once.webm', new Blob([webm], { type: 'video/webm' }), { locale: 'en' })
  expect(savedWebm).toMatchObject({ status: 'ok', saved: true, displayName: 'clip-once.webm', usedNativeDialog: true })
  expect(requests[1].defaultName).toBe('clip-once.webm')
  expect(requests[1].bytes).toEqual(webm)
  expect(requests[1].filters).toEqual([{ name: 'WebM Video', extensions: ['webm'] }])
})
