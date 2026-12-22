import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { installDom } from './test-dom'
import { ExportPanel } from './ExportPanel'
import { Editor } from './engine'
import { blank, node } from './model'
import { interfacePreference } from './interface-preference'
import { collapseDuplicateExportExtension, exportFileName, svgExportFileName } from './export-names'
import { formatLayerExportPath } from './export-metadata'

// @ts-expect-error desktop host module has no TypeScript declarations
import { normalizeSingleExportChoice, sanitizeDefaultExportName } from '../../design-desktop/src/export-save.mjs'

let dom: ReturnType<typeof installDom>
let root: Root | null = null
let editor: Editor | null = null
const globals = [
  'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement',
  'Node', 'Event', 'KeyboardEvent',
]

beforeEach(() => {
  dom = installDom(globals, '<!doctype html><html><body><div id="root"></div></body></html>', 'https://design.invalid/')
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = null
  editor?.dispose()
  editor = null
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  dom.window.close()
})

async function mount(element: React.ReactNode) {
  const { createRoot } = await import('react-dom/client')
  root = createRoot(document.getElementById('root')!)
  await act(async () => root?.render(element))
}

test('#5201 SVG/SVGZ filename normalization is case-insensitive, format-aware, and keeps multi-dot stems', () => {
  expect(svgExportFileName('run1428-figma-cover.svg')).toBe('run1428-figma-cover.svg')
  expect(svgExportFileName('run1428-figma-cover.SVG')).toBe('run1428-figma-cover.svg')
  expect(svgExportFileName('run1428-figma-cover.svgz')).toBe('run1428-figma-cover.svg')
  expect(svgExportFileName('run1428-figma-cover.svg', true)).toBe('run1428-figma-cover.svgz')
  expect(svgExportFileName('run1428-figma-cover.SVGZ', true)).toBe('run1428-figma-cover.svgz')
  expect(svgExportFileName('v1.2.run1428-cover.SVG', true)).toBe('v1.2.run1428-cover.svgz')
  expect(svgExportFileName('v1.2.run1428-cover.svg.svg', true)).toBe('v1.2.run1428-cover.svgz')
  expect(svgExportFileName('archive.svgz.backup', true)).toBe('archive.svgz.backup.svgz')
  expect(svgExportFileName('archive.svgz.backup')).toBe('archive.svgz.backup.svg')
  expect(exportFileName('run1428-figma-cover.svg', 'svgz')).toBe('run1428-figma-cover.svgz')
  expect(exportFileName('v1.2.cover.SVG', 'svg')).toBe('v1.2.cover.svg')
  expect(collapseDuplicateExportExtension('run1428-figma-cover.svg.svg')).toBe('run1428-figma-cover.svg')
  expect(collapseDuplicateExportExtension('v1.2.cover.SVG.SVG')).toBe('v1.2.cover.SVG')
  expect(collapseDuplicateExportExtension('archive.svgz.backup')).toBe('archive.svgz.backup')
  expect(formatLayerExportPath('Icons/run1428-cover.SVG', { format: 'svg', scale: 1, suffix: '' })).toBe('Icons/run1428-cover.svg')
  expect(formatLayerExportPath('v1.2.cover.svgz', { format: 'svg', scale: 1, suffix: '' })).toBe('v1.2.cover.svg')
})

test('#5201 host single-save normalization avoids duplicate SVG suffixes and keeps displayed names aligned with disk names', () => {
  const dir = '/home/box'
  expect(sanitizeDefaultExportName('run1428-figma-cover.svg.svg')).toEqual({
    name: 'run1428-figma-cover.svg', ext: 'svg',
  })
  expect(sanitizeDefaultExportName('v1.2.cover.SVGZ.SVGZ')).toEqual({
    name: 'v1.2.cover.SVGZ', ext: 'svgz',
  })
  const duplicate = normalizeSingleExportChoice(`${dir}/run1428-figma-cover.svg.svg`, new Set(['svg']), 'svg')
  expect(duplicate.basename).toBe('run1428-figma-cover.svg')
  expect(duplicate.ext).toBe('svg')
  expect(duplicate.appended).toBe(false)
  const formatAware = normalizeSingleExportChoice(`${dir}/run1428-figma-cover.svg`, new Set(['svgz']), 'svgz')
  expect(formatAware.basename).toBe('run1428-figma-cover.svgz')
  expect(formatAware.ext).toBe('svgz')
  const multiDot = normalizeSingleExportChoice(`${dir}/v1.2.cover.SVG`, new Set(['svg']), 'svg')
  expect(multiDot.basename).toBe('v1.2.cover.SVG')
  expect(multiDot.ext).toBe('svg')
})

test('#5201 saveSingleExport normalizes duplicate SVG suffixes before the host dialog', async () => {
  const saveExportFile = vi.fn(async (request: { defaultName: string }) => ({
    status: 'ok' as const,
    saved: true as const,
    displayName: request.defaultName,
    revealToken: 'tok-single',
  }))
  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = { version: 1, saveExportFile }
  const { saveSingleExport } = await import('./export-delivery')
  const saved = await saveSingleExport(
    'nested/run1428-figma-cover.svg.svg',
    new Blob(['<svg/>'], { type: 'image/svg+xml' }),
  )
  expect(saveExportFile).toHaveBeenCalledTimes(1)
  expect(saveExportFile.mock.calls[0][0].defaultName).toBe('run1428-figma-cover.svg')
  expect(saved).toMatchObject({
    status: 'ok', saved: true, displayName: 'run1428-figma-cover.svg',
  })
})

test.each([
  ['figma', 'none', 'run1428-figma-cover.SVG', 'run1428-figma-cover.svg'],
  ['figma', 'gzip', 'run1428-figma-cover.svg', 'run1428-figma-cover.svgz'],
  ['sketch', 'none', 'v1.2.run1428-sketch-cover.svgz', 'v1.2.run1428-sketch-cover.svg'],
  ['sketch', 'gzip', 'v1.2.run1428-sketch-cover.SVGZ', 'v1.2.run1428-sketch-cover.svgz'],
] as const)('#5201 %s %s SVG export saves and displays one normalized filename', async (uiMode, compression, documentName, expectedName) => {
  interfacePreference.set({ uiMode, locale: 'zh-CN' })
  const saveExportFile = vi.fn(async (request: { defaultName: string; filters?: unknown }) => ({
    status: 'ok' as const,
    saved: true as const,
    displayName: request.defaultName,
    revealToken: 'tok-svg',
  }))
  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = { version: 1, saveExportFile }
  const doc = blank(documentName)
  const shape = node('rectangle', 0, 0, 80, 60)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  editor.select([shape.id])
  await mount(<ExportPanel editor={editor} onClose={() => {}} />)
  async function select(label: string, value: string) {
    await act(async () => { document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="${label}"] [role="option"][data-value="${value}"]`)!.click()
    })
  }
  await select('导出图像格式', 'svg')
  if (compression === 'gzip') await select('SVG 压缩', 'gzip')
  const exportButton = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent === '导出并保存 SVG…')!
  await act(async () => { exportButton.click() })
  await vi.waitFor(() => expect(saveExportFile).toHaveBeenCalledTimes(1))
  const request = saveExportFile.mock.calls[0][0]
  expect(request.defaultName).toBe(expectedName)
  expect(request.defaultName.toLowerCase()).not.toContain('.svg.svg')
  expect(request.defaultName.toLowerCase()).not.toContain('.svgz.svgz')
  expect(request.filters).toEqual([{
    name: compression === 'gzip' ? 'SVGZ 压缩矢量图' : 'SVG 矢量图',
    extensions: [compression === 'gzip' ? 'svgz' : 'svg'],
  }])
  await vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toContain(`已保存 ${expectedName}`))
})
