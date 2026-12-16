// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { decodePngRgba8 } from '../scripts/check-figma-root-references'
import { Inspector } from './Inspector'
import { dispatchEditorCommand, resolveDesktopEditorCommand } from './editor-commands'
import { export_sketch_json } from './generated/design-kernel/design_kernel'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { compositorModes } from './kernel/gpu/compositor-modes'
import type { GpuScene } from './kernel/gpu/types'

let dom: JSDOM
let root: Root
let editor: Editor | undefined

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body><div id="mount"></div></body></html>', {
    url: 'https://design.invalid/',
  })
  for (const name of [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLButtonElement',
    'HTMLSelectElement',
    'Element',
    'Node',
    'Event',
    'MouseEvent',
    'KeyboardEvent',
    'FocusEvent',
    'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name as 'document'])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  interfacePreference.reset()
  const mount = document.createElement('div')
  document.body.append(mount)
  const { createRoot } = await import('react-dom/client')
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('Sketch UI mode selects shape outline mask and alpha chain start cleanly', async () => {
  const doc = blank('Sketch Mask')
  const mask = node('rectangle', 0, 0, 40, 40)
  mask.mask = true
  mask.maskType = 'shape'
  doc.nodes[mask.id] = mask
  doc.pages[0].children = [mask.id]
  editor = new Editor(doc)
  editor.select([mask.id])

  await act(async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    root.render(
      <PendingEditContext.Provider value={editor!}>
        <Inspector editor={editor!} />
      </PendingEditContext.Provider>,
    )
  })

  expect(document.querySelector('select[aria-label="蒙版类型"]')).toBeNull()
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="蒙版类型"]')!
  expect(trigger).not.toBeNull()
  expect(trigger.getAttribute('role')).toBe('combobox')
  expect(trigger.querySelector('.app-select-label')?.textContent).toBe('轮廓')

  await act(async () => trigger.click())
  const menu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="蒙版类型"]')!
  expect(menu).not.toBeNull()
  expect([...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(o => [o.dataset.value, o.textContent]))
    .toEqual([['alpha', '透明度'], ['shape', '轮廓']])
  await act(async () => { menu.querySelector<HTMLButtonElement>('[data-value="alpha"]')!.click() })
  expect(editor.state.doc.nodes[mask.id].maskType).toBe('alpha')
  expect(editor.state.doc.nodes[mask.id].maskChain).toBe('start')
  expect(trigger.querySelector('.app-select-label')?.textContent).toBe('透明度')

  await act(async () => trigger.click())
  const reopened = document.querySelector<HTMLElement>('[role="listbox"][aria-label="蒙版类型"]')!
  await act(async () => { reopened.querySelector<HTMLButtonElement>('[data-value="shape"]')!.click() })
  expect(editor.state.doc.nodes[mask.id].maskType).toBe('shape')
})

test('native mask mode commands change the Sketch archive fields and undo together', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Menu mask modes')
  const base = node('rectangle', 0, 0, 40, 40)
  const covered = node('rectangle', 0, 0, 50, 50)
  doc.nodes = { [base.id]: base, [covered.id]: covered }
  doc.pages[0].children = [base.id, covered.id]
  editor = new Editor(doc)
  editor.select([base.id])
  await dispatchEditorCommand(editor, 'mask-selection')
  const outline = editor.authoredDocument
  const exportedMode = () => {
    const files = unzipSync(export_sketch_json(JSON.stringify(editor!.authoredDocument)))
    const page = Object.keys(files).find(path => path.startsWith('pages/') && path.endsWith('.json'))!
    const layer = JSON.parse(strFromU8(files[page])).layers[0]
    expect(layer.hasClippingMask).toBe(true)
    return layer.clippingMaskMode
  }
  expect(exportedMode()).toBe(0)
  expect(resolveDesktopEditorCommand('sketch-mask-alpha')).toBe('sketch-mask-alpha')
  await dispatchEditorCommand(editor, 'sketch-mask-alpha')
  expect(editor.state.doc.nodes[base.id]).toMatchObject({ maskType: 'alpha', maskChain: 'start' })
  expect(exportedMode()).toBe(1)
  const alpha = editor.authoredDocument
  editor.undo()
  expect(editor.authoredDocument).toEqual(outline)
  editor.redo()
  expect(editor.authoredDocument).toEqual(alpha)
  await dispatchEditorCommand(editor, 'sketch-mask-outline')
  expect(exportedMode()).toBe(0)
  editor.select([covered.id])
  const before = editor.authoredDocument
  await dispatchEditorCommand(editor, 'sketch-mask-alpha')
  expect(editor.authoredDocument).toBe(before)
  await dispatchEditorCommand(editor, 'ignore-underlying-mask')
  expect(editor.state.doc.nodes[covered.id].maskChain).toBe('break')
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
})

test.skipIf(!process.env.SKETCHTOOL)('Sketch renders the saved outline and alpha menu choices differently', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'sketch-menu-mask-'))
  try {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Mask render')
    const frame = node('frame', 0, 0, 64, 64)
    frame.name = 'Mask sample'
    frame.fills = []
    const base = node('rectangle', 4, 4, 40, 40)
    base.fills = [{ ...paint('#000000'), opacity: 0.25 }]
    const covered = node('rectangle', 0, 0, 64, 64)
    covered.fills = [paint('#ff0000')]
    frame.children = [base.id, covered.id]
    doc.pages[0].children = [frame.id]
    doc.nodes = Object.fromEntries([frame, base, covered].map(layer => [layer.id, layer]))
    editor = new Editor(doc)
    editor.select([base.id])
    await dispatchEditorCommand(editor, 'mask-selection')
    for (const mode of ['outline', 'alpha'] as const) {
      await dispatchEditorCommand(editor, `sketch-mask-${mode}`)
      const file = join(tmp, `${mode}.sketch`)
      await writeFile(file, export_sketch_json(JSON.stringify(editor.authoredDocument)))
      const output = join(tmp, mode)
      execFileSync(process.env.SKETCHTOOL!, ['export', 'artboards', file, '--formats=png', '--scales=1', `--output=${output}`], { timeout: 15_000 })
      const pixels = decodePngRgba8(await readFile(join(output, 'Mask sample.png')), { width: 64, height: 64 })
      const alphaAt = (x: number, y: number) => pixels[(y * 64 + x) * 4 + 3]
      expect(alphaAt(55, 55)).toBe(0)
      expect(alphaAt(20, 20)).toBe(mode === 'outline' ? 255 : 64)
    }
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
})

test('GPU compositorModes enables mode 67 when a group or instance tint is present', () => {
  const group = {
    blend: 'normal',
    fills: [],
    strokes: [],
    effects: [],
  } as Record<string, unknown>
  const scene = { floatCompositing: true, nodes: { group } } as unknown as GpuScene
  expect(compositorModes(scene).has(67)).toBe(false)
  group.tint = paint('#ff0000')
  expect(compositorModes(scene).has(67)).toBe(true)
})
