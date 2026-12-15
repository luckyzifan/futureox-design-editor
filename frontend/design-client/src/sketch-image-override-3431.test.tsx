// #3431 — Sketch instance image-source override renders a thumbnail preview and
// readable label instead of the raw data URI, and can still replace the image.
// jsdom only; real Editor + test WASM admission, no Electron/GPU claim.
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { ComponentPanel } from './ComponentPanel'
import * as imageImport from './image-import'

// Distinct valid 1x1 PNG data URIs; only bytes/identities matter for this UI test.
const SOURCE_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const OVERRIDE_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

/** Build a valid classic uncompressed little-endian TIFF in pure JS. */
function buildTiff(pages: Array<{ width: number; height: number; rgb: [number, number, number] }>): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array<ArrayBuffer>[] = []
  const u16 = (v: number) => new Uint8Array([v & 0xff, (v >> 8) & 0xff])
  const u32 = (v: number) => new Uint8Array([v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff])
  const entry = (tag: number, type: number, count: number, val: number) => {
    const out = new Uint8Array(12)
    out.set(u16(tag), 0)
    out.set(u16(type), 2)
    out.set(u32(count), 4)
    out.set(type === 3 && count === 1 ? u16(val) : u32(val), 8)
    return out
  }
  parts.push(new Uint8Array([0x49, 0x49, 42, 0, 8, 0, 0, 0]))
  let offset = 8
  for (let i = 0; i < pages.length; i++) {
    const { width, height, rgb } = pages[i]
    const numEntries = 10
    const ifdSize = 2 + numEntries * 12 + 4
    const bpsOffset = offset + ifdSize
    const pixelOffset = bpsOffset + 6
    const pixelBytes = width * height * 3
    const nextIfdOffset = i + 1 < pages.length ? pixelOffset + pixelBytes : 0
    const ifd = new Uint8Array(ifdSize)
    ifd.set(u16(numEntries), 0)
    const tags = [
      entry(256, 4, 1, width), entry(257, 4, 1, height), entry(258, 3, 3, bpsOffset),
      entry(259, 3, 1, 1), entry(262, 3, 1, 2), entry(273, 4, 1, pixelOffset),
      entry(274, 3, 1, 1), entry(277, 3, 1, 3), entry(278, 4, 1, height),
      entry(279, 4, 1, pixelBytes),
    ]
    tags.forEach((t, idx) => ifd.set(t, 2 + idx * 12))
    ifd.set(u32(nextIfdOffset), 2 + numEntries * 12)
    const bps = new Uint8Array([8, 0, 8, 0, 8, 0])
    const pixels = new Uint8Array(pixelBytes)
    for (let p = 0; p < width * height; p++) {
      pixels[p * 3] = rgb[0]
      pixels[p * 3 + 1] = rgb[1]
      pixels[p * 3 + 2] = rgb[2]
    }
    parts.push(ifd, bps, pixels)
    offset = pixelOffset + pixelBytes
  }
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let cursor = 0
  for (const part of parts) {
    out.set(part, cursor)
    cursor += part.length
  }
  return out
}

let mount: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.reset()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

function imageOverrideFixture() {
  const doc = blank('Image override')
  const main = node('frame', 0, 0, 120, 80)
  main.name = 'Header'
  const logo = node('rectangle', 0, 0, 40, 40)
  logo.name = 'Logo'
  logo.fills = [{ ...paint('#ffffff'), kind: 'image', image: SOURCE_PNG, fit: 'cover' }]
  main.children = [logo.id]
  doc.nodes[main.id] = main
  doc.nodes[logo.id] = logo
  doc.pages[0].children = [main.id]
  const editor = new Editor(doc)
  editor.select([main.id])
  editor.createComponent()
  const compId = editor.state.selection[0]
  editor.insertComponent(compId)
  const instId = editor.state.selection[0]
  const child = Object.values(editor.state.doc.nodes)
    .find(candidate => candidate.instanceOrigin?.owner === instId && candidate.kind === 'rectangle')!
  editor.updateProperties([child.id], candidate => {
    const fill = candidate.fills.find(item => item.kind === 'image')!
    fill.image = OVERRIDE_PNG
  }, '覆盖实例图片')
  return { editor, instId, childId: child.id }
}

async function renderPanel(editor: Editor, instId: string) {
  await act(async () => {
    root.render(
      <PendingEditContext.Provider value={editor}>
        <ComponentPanel editor={editor} node={editor.state.doc.nodes[instId]} ids={[instId]} />
      </PendingEditContext.Provider>,
    )
  })
}

function imageOf(editor: Editor, childId: string) {
  return editor.state.doc.nodes[childId].fills.find(fill => fill.kind === 'image')
}

describe('#3431 Sketch image-source override shows a readable preview instead of a data URI', () => {
  test('zh-CN Sketch instance shows a thumbnail and readable label, not raw data:image text', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const { editor, instId, childId } = imageOverrideFixture()
    await renderPanel(editor, instId)

    const region = mount.querySelector<HTMLElement>(`[data-testid="sketch-image-override-${childId}"]`)!
    expect(region).not.toBeNull()
    expect(region.textContent).not.toContain('data:image')
    for (const input of region.querySelectorAll<HTMLInputElement>('input')) {
      expect(input.value).not.toContain('data:image')
    }
    expect(region.querySelector('input[aria-label^="图片源覆写"]')).toBeNull()
    const preview = region.querySelector<HTMLImageElement>(`[data-testid="sketch-image-override-preview-${childId}"]`)!
    expect(preview).not.toBeNull()
    expect(preview.getAttribute('src')).toBe(OVERRIDE_PNG)
    expect(preview.getAttribute('alt')).toBe('图片预览')
    expect(region.querySelector('.sketch-image-source-name')?.textContent).toBe('图片')
    const replace = region.querySelector<HTMLButtonElement>(`[data-testid="sketch-image-override-replace-${childId}"]`)!
    expect(replace.textContent).toContain('替换图片')
    expect(region.textContent).toContain('图片源')
    editor.dispose()
  })

  test('English Sketch instance shows Image / Replace image and replaces the override through the file input', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const { editor, instId, childId } = imageOverrideFixture()
    await renderPanel(editor, instId)

    const region = mount.querySelector<HTMLElement>(`[data-testid="sketch-image-override-${childId}"]`)!
    expect(region.textContent).not.toContain('data:image')
    expect(region.querySelector('.sketch-image-source-name')?.textContent).toBe('Image')
    const preview = region.querySelector<HTMLImageElement>(`[data-testid="sketch-image-override-preview-${childId}"]`)!
    expect(preview.getAttribute('src')).toBe(OVERRIDE_PNG)
    expect(preview.getAttribute('alt')).toBe('Image preview')
    const replace = region.querySelector<HTMLButtonElement>(`[data-testid="sketch-image-override-replace-${childId}"]`)!
    expect(replace.textContent).toContain('Replace image')

    const input = region.querySelector<HTMLInputElement>(`[data-testid="sketch-image-override-input-${childId}"]`)!
    expect(input.type).toBe('file')
    expect(input.accept).toContain('image/tiff')
    const replacement = new File([buildTiff([{ width: 11, height: 13, rgb: [229, 33, 57] }])], 'replacement.tiff', { type: 'image/tiff' })
    Object.defineProperty(input, 'files', { configurable: true, value: [replacement] })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    for (let i = 0; i < 200 && !imageOf(editor, childId)?.image?.startsWith('data:image/tiff;base64,'); i++) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
    }
    const replaced = imageOf(editor, childId)?.image ?? ''
    expect(replaced.startsWith('data:image/tiff;base64,')).toBe(true)
    expect(editor.canUndo).toBe(true)

    // Re-render reflects the new override thumbnail; undo restores the previous image.
    await renderPanel(editor, instId)
    expect(mount.querySelector<HTMLImageElement>(`[data-testid="sketch-image-override-preview-${childId}"]`)!.getAttribute('src')).toBe(replaced)
    expect(mount.querySelector<HTMLElement>(`[data-testid="sketch-image-override-${childId}"]`)!.textContent).not.toContain('data:image')
    await act(async () => { editor.undo() })
    await renderPanel(editor, instId)
    expect(imageOf(editor, childId)?.image).toBe(OVERRIDE_PNG)
    expect(mount.querySelector<HTMLImageElement>(`[data-testid="sketch-image-override-preview-${childId}"]`)!.getAttribute('src')).toBe(OVERRIDE_PNG)
    editor.dispose()
  })
})

test.each(['reload', 'newer override'])('a delayed image decode cannot overwrite a %s', async reason => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const { editor, instId, childId } = imageOverrideFixture()
  try {
    await renderPanel(editor, instId)
    let finish!: () => void
    const delayed = new Promise<void>(resolve => { finish = resolve })
    const decode = vi.spyOn(imageImport, 'imageData').mockImplementation(async () => {
      await delayed
      return { data: SOURCE_PNG, width: 1, height: 1 }
    })
    const input = mount.querySelector<HTMLInputElement>(`[data-testid="sketch-image-override-input-${childId}"]`)!
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['test'], 'image.png')] })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(decode).toHaveBeenCalledOnce()
    const session = editor.sessionGeneration
    await act(async () => {
      if (reason === 'reload') {
        editor.load(JSON.parse(JSON.stringify(editor.state.doc)))
        expect(editor.sessionGeneration).not.toBe(session)
      } else {
        editor.updateProperties([childId], node => {
          node.fills[0].fit = 'contain'
        }, 'Change image fit')
      }
    })
    const current = editor.state.doc
    await act(async () => { finish(); await delayed })
    expect(imageOf(editor, childId)?.image).toBe(OVERRIDE_PNG)
    expect(editor.state.doc).toBe(current)
  } finally {
    editor.dispose()
  }
})
