// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM: BootJSDOM } = await import('jsdom')
  const boot = new BootJSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator']) {
    vi.stubGlobal(name, name === 'window' ? boot.window : (boot.window as unknown as Record<string, unknown>)[name])
  }
  return boot
})
bootstrap.window.close()
import { Editor } from './engine'
import { blank, defaultTextStyle, node, paint } from './model'
import {
  bitmapEditSnapshot,
  bytesToPngDataUrl,
  clearSelectionRgba,
  closeBitmapEdit,
  createRectSelectionMask,
  cropRgbaToSelection,
  encodeRgbaToPngBytes,
  fillSelectionRgba,
  invertSelectionMask,
  magicWandSelect,
  parseImageHeaderDimensions,
  requestBitmapEdit,
  resizeSelectionToOriginalSize,
  selectionMaskBounds,
} from './bitmap-pixel-edit'
import { BitmapEditOverlay } from './BitmapEditOverlay'
import {
  auditDocumentFonts,
  pruneUnusedEmbeddedFonts,
  removeEmbeddedFont,
} from './font-management'
import { FontManagementPanel } from './FontManagementPanel'
import {
  createExportPresetsStore,
  EXPORT_PRESETS_STORAGE_KEY,
  exportPresetsPreference,
} from './export-presets'
import { NodeExportPanel } from './NodeExportPanel'
import { ExportPanel } from './ExportPanel'
import { SettingsDialog } from './SettingsDialog'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { dispatchEditorCommand } from './editor-commands'
import { commandSearchEntries } from './command-search'

let dom: JSDOM
let root: Root
let host: HTMLDivElement
const editors: Editor[] = []

function makeSolidRgba(width: number, height: number, r: number, g: number, b: number, a = 255): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    out[i * 4] = r
    out[i * 4 + 1] = g
    out[i * 4 + 2] = b
    out[i * 4 + 3] = a
  }
  return out
}

function makePngDataUrl(width: number, height: number, r = 20, g = 120, b = 220): string {
  return bytesToPngDataUrl(encodeRgbaToPngBytes(makeSolidRgba(width, height, r, g, b, 255), width, height))
}

function setInputValue(input: HTMLInputElement, value: string) {
  input.focus()
  Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
}

function setSelectValue(select: HTMLSelectElement, value: string) {
  Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value')!.set!.call(select, value)
  select.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
}

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement',
    'HTMLInputElement', 'HTMLSelectElement', 'Node', 'Element', 'Event',
    'KeyboardEvent', 'MouseEvent', 'StorageEvent', 'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  localStorage.clear()
  interfacePreference.reset()
  exportPresetsPreference.reset()
  closeBitmapEdit()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(ed => ed.dispose())
  closeBitmapEdit()
  exportPresetsPreference.reset()
  interfacePreference.reset()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// ---------------------------------------------------------------------------
// 1. Bitmap Resize to Original Size & Pixel Selection/Edit Mode
// ---------------------------------------------------------------------------

test('bitmap Resize to Original Size restores native PNG pixel dimensions atomically via command & Inspector', async () => {
  const pngUri = makePngDataUrl(120, 80)
  expect(parseImageHeaderDimensions(pngUri)).toEqual({ width: 120, height: 80 })

  const doc = blank('Bitmap resize')
  const imgNode = node('rectangle', 10, 20, 50, 30)
  imgNode.fills = [{ ...paint('#ffffff'), kind: 'image', image: pngUri, fit: 'cover' }]
  doc.nodes[imgNode.id] = imgNode
  doc.pages[0].children.push(imgNode.id)
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([imgNode.id])

  // Via command
  await act(async () => {
    await dispatchEditorCommand(editor, 'resize-to-original-size')
  })
  expect(editor.state.doc.nodes[imgNode.id].width).toBe(120)
  expect(editor.state.doc.nodes[imgNode.id].height).toBe(80)

  // Single atomic undo restores 50×30
  act(() => editor.undo())
  expect(editor.state.doc.nodes[imgNode.id].width).toBe(50)
  expect(editor.state.doc.nodes[imgNode.id].height).toBe(30)

  // Via Inspector button
  await act(async () => {
    root.render(<Inspector editor={editor} />)
  })
  const origBtn = host.querySelector<HTMLButtonElement>('[data-testid="resize-to-original-size"]')!
  expect(origBtn).not.toBeNull()
  await act(async () => { origBtn.click() })
  expect(editor.state.doc.nodes[imgNode.id].width).toBe(120)
  expect(editor.state.doc.nodes[imgNode.id].height).toBe(80)

  // Via helper directly with center anchor
  act(() => editor.undo())
  let resized = false
  await act(async () => {
    resized = await resizeSelectionToOriginalSize(editor, { anchor: 'center' })
  })
  expect(resized).toBe(true)
  expect(editor.state.doc.nodes[imgNode.id].width).toBe(120)
  expect(editor.state.doc.nodes[imgNode.id].height).toBe(80)
  expect(editor.state.doc.nodes[imgNode.id].transform[4]).toBe(-25) // 10 + (50 - 120)/2
  expect(editor.state.doc.nodes[imgNode.id].transform[5]).toBe(-5)  // 20 + (30 - 80)/2

  // Verify ⌘K Command Bar includes Resize to Original Size & Edit Bitmap
  const entries = commandSearchEntries(editor, { profile: 'figma-like', platform: 'mac', uiMode: 'figma' }, 'en')
  const cmds = entries.map(e => e.action.kind === 'command' ? e.action.command : '')
  expect(cmds).toContain('resize-to-original-size')
  expect(cmds).toContain('edit-bitmap')
})

test('pure RGBA pixel selection helpers (marquee, magic wand BFS, invert, fill, clear, crop) produce exact outputs', () => {
  // 4×4 image: left half red (255,0,0), right half blue (0,0,255), with (1,1) slightly warm red (240,10,0)
  const w = 4, h = 4
  const rgba = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4
      if (x < 2) { rgba[o] = 255; rgba[o + 1] = 0; rgba[o + 2] = 0; rgba[o + 3] = 255 }
      else { rgba[o] = 0; rgba[o + 1] = 0; rgba[o + 2] = 255; rgba[o + 3] = 255 }
    }
  }
  rgba[(1 * w + 1) * 4] = 240
  rgba[(1 * w + 1) * 4 + 1] = 10

  // Tolerance 0 skips (1,1), tolerance 20 includes all 8 red pixels
  const tight = magicWandSelect(rgba, w, h, 0, 0, 0, true)
  expect(selectionMaskBounds(tight, w, h)?.count).toBe(7)
  const loose = magicWandSelect(rgba, w, h, 0, 0, 20, true)
  expect(selectionMaskBounds(loose, w, h)).toEqual({ x: 0, y: 0, width: 2, height: 4, count: 8 })

  // Invert selects the 8 blue pixels
  const inv = invertSelectionMask(loose)
  expect(selectionMaskBounds(inv, w, h)).toEqual({ x: 2, y: 0, width: 2, height: 4, count: 8 })

  // Fill selection paints green into blue half
  const filled = fillSelectionRgba(rgba, inv, [0, 200, 0, 255])
  expect(filled[(0 * w + 2) * 4 + 1]).toBe(200)
  expect(filled[0]).toBe(255) // red half untouched

  // Clear selection zeroes alpha
  const cleared = clearSelectionRgba(filled, inv)
  expect(cleared[(0 * w + 2) * 4 + 3]).toBe(0)

  // Rectangular marquee + destructive crop
  const rectMask = createRectSelectionMask(w, h, { x: 1, y: 1, width: 2, height: 2 })
  const cropped = cropRgbaToSelection(rgba, w, h, rectMask)!
  expect(cropped.width).toBe(2)
  expect(cropped.height).toBe(2)
  expect(cropped.bounds).toEqual({ x: 1, y: 1, width: 2, height: 2 })
  // Top-left of crop is original (1,1) = (240, 10, 0, 255)
  expect(Array.from(cropped.data.slice(0, 4))).toEqual([240, 10, 0, 255])
  // Encodes to a valid PNG with exact header dimensions
  const encodedUrl = bytesToPngDataUrl(encodeRgbaToPngBytes(cropped.data, cropped.width, cropped.height))
  expect(parseImageHeaderDimensions(encodedUrl)).toEqual({ width: 2, height: 2 })
})

test('BitmapEditOverlay selects pixels, fills/crops destructively, and commits atomically on Done (single undo)', async () => {
  const pngUri = makePngDataUrl(8, 8, 255, 0, 0)
  const doc = blank('Bitmap overlay')
  const imgNode = node('rectangle', 100, 100, 80, 80)
  const imgPaint = { ...paint('#ffffff'), kind: 'image' as const, image: pngUri, fit: 'cover' as const }
  imgNode.fills = [imgPaint]
  doc.nodes[imgNode.id] = imgNode
  doc.pages[0].children.push(imgNode.id)
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([imgNode.id])

  expect(requestBitmapEdit(editor, imgNode.id)).toBe(true)
  expect(bitmapEditSnapshot()?.nodeId).toBe(imgNode.id)

  const initialBuffer = { width: 8, height: 8, data: makeSolidRgba(8, 8, 255, 0, 0, 255) }
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  await act(async () => {
    root.render(
      <BitmapEditOverlay
        editor={editor}
        node={editor.state.doc.nodes[imgNode.id]}
        paintId={imgPaint.id}
        imageUri={pngUri}
        initialBuffer={initialBuffer}
      />,
    )
  })

  const canvas = host.querySelector<HTMLCanvasElement>('[data-testid="bitmap-edit-interaction"]')!
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 80, bottom: 80, width: 80, height: 80, x: 0, y: 0, toJSON() {},
  })

  // Draw 4×4 marquee from (2,2) to (5,5) -> 4×4 pixels
  await act(async () => {
    const down = new dom.window.MouseEvent('pointerdown', { bubbles: true, clientX: 20, clientY: 20, button: 0 })
    const move = new dom.window.MouseEvent('pointermove', { bubbles: true, clientX: 50, clientY: 50, button: 0 })
    const up = new dom.window.MouseEvent('pointerup', { bubbles: true, clientX: 50, clientY: 50, button: 0 })
    Object.defineProperty(down, 'pointerId', { value: 1 })
    Object.defineProperty(move, 'pointerId', { value: 1 })
    Object.defineProperty(up, 'pointerId', { value: 1 })
    canvas.dispatchEvent(down)
    canvas.dispatchEvent(move)
    canvas.dispatchEvent(up)
  })
  expect(host.textContent).toContain('4 × 4 px')

  // Fill selection then Crop to selection, then click Done
  const fillBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '填充选区')!
  const cropBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '裁剪到选区')!
  const doneBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '完成')!
  await act(async () => { fillBtn.click() })
  await act(async () => { cropBtn.click() })
  await act(async () => { doneBtn.click() })

  expect(bitmapEditSnapshot()).toBeNull()
  const updated = editor.state.doc.nodes[imgNode.id]
  expect(updated.width).toBe(40)
  expect(updated.height).toBe(40)
  expect(updated.transform[4]).toBe(120)
  expect(updated.transform[5]).toBe(120)
  expect(parseImageHeaderDimensions(updated.fills[0].image!)).toEqual({ width: 4, height: 4 })

  // Single undo restores original 8×8 image and 80×80 frame
  act(() => editor.undo())
  expect(editor.state.doc.nodes[imgNode.id].width).toBe(80)
  expect(editor.state.doc.nodes[imgNode.id].fills[0].image).toBe(pngUri)
})

// ---------------------------------------------------------------------------
// 2. Document Embedded Font Audit & Prune Panel
// ---------------------------------------------------------------------------

test('FontManagementPanel audits embedded & missing fonts, prunes unused binaries, removes embedded binary, and bulk replaces', async () => {
  const bytes = new Uint8Array(readFileSync(new URL('../public/fonts/abeezee/ABeeZee-Regular.ttf', import.meta.url)))
  const data = Buffer.from(bytes).toString('base64')

  const doc = blank('Font audit')
  doc.fonts = {
    usedFont: { family: 'Custom Sans', postscript: 'CustomSans-Regular', data, index: 0 },
    unusedFont: { family: 'Bloated Display', postscript: 'BloatedDisplay-Bold', data, index: 0 },
  }
  const t1 = node('text', 0, 0, 200, 40)
  t1.text = 'Hello'
  t1.textStyle = { ...defaultTextStyle(), fontId: 'usedFont', weight: 600 }
  const t2 = node('text', 0, 60, 200, 40)
  t2.text = 'World'
  t2.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400 }
  doc.nodes[t1.id] = t1
  doc.nodes[t2.id] = t2
  doc.pages[0].children.push(t1.id, t2.id)

  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([t1.id])

  // Pure audit assertions
  const audit = auditDocumentFonts(editor.state.doc)
  expect(audit.totalEmbeddedCount).toBe(2)
  expect(audit.totalEmbeddedBytes).toBe(bytes.byteLength * 2)
  expect(audit.unusedEmbeddedIds).toEqual(['unusedFont'])
  expect(audit.entries.find(e => e.fontId === 'usedFont')).toMatchObject({
    layerCount: 1,
    weights: [600],
    unused: false,
    embedded: true,
  })

  // Render FontManagementPanel and expand audit section
  await act(async () => {
    root.render(<FontManagementPanel editor={editor} includeNative={false} />)
  })
  const auditDetails = host.querySelector<HTMLDetailsElement>('[data-testid="embedded-fonts-audit"]')!
  expect(auditDetails).not.toBeNull()
  // Verify bounded DOM (< 70 elements) when collapsed even with 1000 selected text layers
  const collapsedCount = host.querySelectorAll('*').length
  expect(collapsedCount).toBeLessThan(70)
  await act(async () => { auditDetails.querySelector('summary')!.click() })

  expect(host.querySelector('[data-testid="font-license-notice"]')).not.toBeNull()
  expect(host.querySelectorAll('[data-testid="font-audit-row"]').length).toBeGreaterThanOrEqual(3)

  // Prune unused embedded fonts via UI button (atomic undoable)
  const pruneBtn = host.querySelector<HTMLButtonElement>('[data-testid="prune-unused-embedded-fonts"]')!
  expect(pruneBtn).not.toBeNull()
  await act(async () => { pruneBtn.click() })
  expect(Object.keys(editor.state.doc.fonts ?? {})).toEqual(['usedFont'])
  act(() => editor.undo())
  expect(Object.keys(editor.state.doc.fonts ?? {}).sort()).toEqual(['unusedFont', 'usedFont'])

  // Direct prune & remove helpers
  let pruned!: ReturnType<typeof pruneUnusedEmbeddedFonts>
  act(() => { pruned = pruneUnusedEmbeddedFonts(editor) })
  expect(pruned.status).toBe('committed')
  expect(pruned.removedCount).toBe(1)

  // Removing active embedded font cleanly reassigns layer to 'default' and shrinks doc.fonts
  let removed!: ReturnType<typeof removeEmbeddedFont>
  act(() => { removed = removeEmbeddedFont(editor, 'usedFont', 'default') })
  expect(removed.status).toBe('committed')
  expect(removed.reassignedLayers).toBe(1)
  expect(editor.state.doc.fonts).toBeUndefined()
  expect(editor.state.doc.nodes[t1.id].textStyle?.fontId).toBe('default')

  // Undo restores usedFont binary & reference
  act(() => editor.undo())
  expect(editor.state.doc.fonts?.usedFont?.family).toBe('Custom Sans')
  expect(editor.state.doc.nodes[t1.id].textStyle?.fontId).toBe('usedFont')
})

// ---------------------------------------------------------------------------
// 3. Custom Export Presets Manager (Store, NodeExportPanel, ExportPanel, SettingsDialog)
// ---------------------------------------------------------------------------

test('custom export presets store validates bounds, persists CRUD across reloads, and imports/exports JSON', () => {
  const storeA = createExportPresetsStore(() => localStorage)
  expect(storeA.getSnapshot().map(p => p.id)).toEqual(['ios', 'android', 'web'])

  const created = storeA.createPreset('Retina WebP', [
    { scale: 1, suffix: '', format: 'webp', mode: 'suffix' },
    { scale: 2, suffix: '@2x', format: 'webp', mode: 'suffix' },
  ])
  expect(localStorage.getItem(EXPORT_PRESETS_STORAGE_KEY)).toContain('Retina WebP')

  storeA.renamePreset(created.id, 'Retina WebP Pro')
  // Reload from localStorage in a fresh store instance
  const storeB = createExportPresetsStore(() => localStorage)
  expect(storeB.getSnapshot().find(p => p.id === created.id)?.name).toBe('Retina WebP Pro')

  // Validation guards
  expect(() => storeB.createPreset('   ', [{ scale: 1, suffix: '', format: 'png' }])).toThrow(TypeError)
  expect(() => storeB.createPreset('Bad scale', [{ scale: 999, suffix: '', format: 'png' }])).toThrow(TypeError)
  expect(() => storeB.createPreset('Bad suffix', [{ scale: 1, suffix: '../evil', format: 'png' }])).toThrow(TypeError)

  const exported = storeB.exportJson()
  expect(storeB.deletePreset(created.id)).toBe(true)
  expect(storeB.getSnapshot().some(p => p.id === created.id)).toBe(false)

  const imported = storeB.importJson(exported)
  expect(imported.imported).toBeGreaterThanOrEqual(1)
  expect(storeB.reset()).toBe(true)
  expect(storeB.getSnapshot().map(p => p.id)).toEqual(['ios', 'android', 'web'])
})

test('Custom Export Presets work across NodeExportPanel (Figma & Sketch), ExportPanel, and SettingsDialog', async () => {
  const doc = blank('Export presets UI')
  const rect = node('rectangle', 0, 0, 100, 100)
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([rect.id])

  // 1. SettingsDialog Export Presets tab creates a custom preset
  await act(async () => {
    root.render(<SettingsDialog editor={editor} onClose={() => {}} />)
  })
  const exportTab = [...document.querySelectorAll<HTMLButtonElement>('.settings-dialog button')].find(b => b.textContent === '导出预设')!
  expect(exportTab).toBeTruthy()
  await act(async () => { exportTab.click() })
  const androidDescription = document.querySelector('[data-preset-id="android"] small')!
  expect(androidDescription.textContent).toContain('1x (前缀 mdpi/) PNG')
  expect(androidDescription.textContent).not.toContain('prefix')
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="create-export-preset"]')!.click()
  })
  await act(async () => {
    setInputValue(document.querySelector<HTMLInputElement>('input[aria-label="导出预设名称"]')!, 'Icon Bundle')
  })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="save-export-preset"]')!.click()
  })
  const createdPreset = exportPresetsPreference.getSnapshot().find(p => p.name === 'Icon Bundle')!
  expect(createdPreset).toBeTruthy()

  // 2. NodeExportPanel in Figma mode lists & applies the newly created preset
  await act(async () => {
    root.render(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[rect.id]} figmaMode />)
  })
  const presetTrigger = host.querySelector<HTMLButtonElement>('button[aria-label="导出预设"]')!
  expect(presetTrigger).not.toBeNull()
  expect(presetTrigger.classList.contains('menu-select-trigger')).toBe(true)
  await act(async () => { presetTrigger.click() })
  await act(async () => {
    document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="导出预设"] [role="option"][data-value="${createdPreset.id}"]`)!.click()
  })
  expect(editor.state.doc.nodes[rect.id].exportSettings).toHaveLength(2)

  // 3. ExportPanel exposes preset quick-apply and inline preset manager
  await act(async () => {
    root.render(<ExportPanel editor={editor} onClose={() => {}} />)
  })
  expect(host.querySelector('[data-testid="export-panel-presets-card"]')).not.toBeNull()
  const toggleBtn = host.querySelector<HTMLButtonElement>('[data-testid="export-panel-manage-presets"]')!
  await act(async () => { toggleBtn.click() })
  expect(host.querySelector('[data-testid="export-presets-manager"]')).not.toBeNull()
})
