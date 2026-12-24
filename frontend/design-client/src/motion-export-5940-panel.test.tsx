// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const { mockRender } = vi.hoisted(() => ({ mockRender: vi.fn() }))

vi.mock('./kernel/client', () => ({
  KernelClient: class {
    render = mockRender
    dispose = vi.fn()
  },
}))

vi.mock('./kernel/Surface', () => ({
  KernelSurface: () => null,
}))

import { AnimationPanel } from './AnimationPanel'
import { createClip } from './animation'
import { encodePngFromRgba } from './animation-export'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { interfacePreference } from './interface-preference'

const roots: Root[] = []
const editors: Editor[] = []

function parseGifGces(bytes: Uint8Array): Array<{ packed: number; delayCs: number; transparentIndex: number }> {
  const packed = bytes[10]
  const gctSize = 3 * (1 << ((packed & 0x07) + 1))
  let pos = 13 + gctSize
  const out: Array<{ packed: number; delayCs: number; transparentIndex: number }> = []
  const skipSubBlocks = () => {
    while (pos < bytes.length) {
      const size = bytes[pos++]
      if (size === 0) break
      pos += size
    }
  }
  while (pos < bytes.length) {
    const marker = bytes[pos++]
    if (marker === 0x3b) break
    if (marker === 0x21) {
      const label = bytes[pos++]
      if (label === 0xf9) {
        const size = bytes[pos++]
        const packedGce = bytes[pos]
        const delayCs = bytes[pos + 1] | (bytes[pos + 2] << 8)
        const transparentIndex = bytes[pos + 3]
        out.push({ packed: packedGce, delayCs, transparentIndex })
        pos += size
        if (bytes[pos] === 0) pos++
      } else {
        skipSubBlocks()
      }
    } else if (marker === 0x2c) {
      const imagePacked = bytes[pos + 8]
      pos += 9
      if (imagePacked & 0x80) pos += 3 * (1 << ((imagePacked & 0x07) + 1))
      pos++
      skipSubBlocks()
    } else {
      break
    }
  }
  return out
}

function fixture() {
  const doc = blank('5940 panel')
  const rect = node('rectangle', 20, 40, 80, 80)
  rect.name = 'SpringBox'
  rect.fills = [paint('#2563eb')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const clip = createClip(doc, doc.pages[0].id, [rect.id], false)
  clip.name = 'Clip 5940'
  clip.durationMs = 1000
  clip.delayMs = 200
  clip.repeat = 'loop'
  doc.animations = [clip]
  const editor = new Editor(doc)
  editor.select([rect.id])
  editors.push(editor)
  return { doc, rect, clip, editor }
}

async function mountPanel(editor: Editor) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  roots.push(root)
  await act(async () => {
    root.render(<AnimationPanel editor={editor} onClose={() => {}} />)
  })
  return host
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  if (typeof globalThis.ResizeObserver === 'undefined') {
    class TestResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    ;(globalThis as unknown as { ResizeObserver: typeof TestResizeObserver }).ResizeObserver = TestResizeObserver
  }
  interfacePreference.set({ locale: 'en' })
  mockRender.mockReset()
  mockRender.mockImplementation(async (_document: unknown, options?: { transparent?: boolean }) => {
    const rgba = new Uint8Array(4 * 4 * 4)
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = 32
      rgba[i + 1] = 64
      rgba[i + 2] = 96
      rgba[i + 3] = options?.transparent ? 0 : 255
    }
    return { bytes: encodePngFromRgba(rgba, 4, 4), width: 4, height: 4 }
  })
})

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount())
  for (const editor of editors.splice(0)) editor.dispose()
  document.body.innerHTML = ''
  interfacePreference.reset()
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  vi.restoreAllMocks()
})

describe('#5940 AnimationPanel export wiring', () => {
  test('GIF loop exports one transparent 24fps cycle with error-diffused centisecond delays', async () => {
    const { editor } = fixture()
    const saved: Array<{ kind: string; filename: string; bytes: Uint8Array }> = []
    ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
      version: 1,
      exportProductFile: vi.fn(async (request: { kind: string; filename: string; bytes: Uint8Array }) => {
        saved.push(request)
        return { status: 'cancelled' as const }
      }),
    }
    const host = await mountPanel(editor)
    const gifButton = host.querySelector<HTMLButtonElement>('[data-testid="export-animation-gif"]')
    expect(gifButton).not.toBeNull()
    await act(async () => { gifButton!.click() })
    await vi.waitFor(() => expect(saved).toHaveLength(1), { timeout: 5000 })

    const bytes = saved[0].bytes
    expect(saved[0].kind).toBe('motion-gif')
    expect(new TextDecoder().decode(bytes.slice(0, 6))).toBe('GIF89a')
    expect(Buffer.from(bytes).includes(Buffer.from('NETSCAPE2.0'))).toBe(true)
    const gces = parseGifGces(bytes)
    expect(gces).toHaveLength(29)
    expect(gces.every((gce) => (gce.packed & 0x01) === 1 && gce.transparentIndex === 255)).toBe(true)
    const delays = gces.map((gce) => gce.delayCs)
    expect(delays.every((delay) => delay === 4 || delay === 5)).toBe(true)
    expect(delays.slice(0, 24).reduce((sum, delay) => sum + delay, 0)).toBe(100)
    expect(mockRender.mock.calls.every((call) => (call[1] as { transparent?: boolean }).transparent === true)).toBe(true)
  })

  test('Lottie export uses the panel-selected fps and encodes delayMs', async () => {
    const { editor } = fixture()
    const host = await mountPanel(editor)
    const fpsSelect = host.querySelector<HTMLButtonElement>('[data-testid="panel-export-fps"]')!
    expect(fpsSelect.dataset.value).toBe('24')
    await act(async () => { fpsSelect.click() })
    await act(async () => {
      const option = document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="12"]')!
      expect(option).not.toBeNull()
      option.click()
    })
    expect(fpsSelect.dataset.value).toBe('12')
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="export-animation-lottie"]')!.click()
    })
    const code = host.querySelector('.animation-export-code code')?.textContent ?? ''
    expect(code).not.toBe('')
    const lottie = JSON.parse(code)
    expect(lottie.fr).toBe(12)
    expect(lottie.ip).toBe(0)
    expect(lottie.op).toBe(14) // (200 + 1000)ms * 12fps = 14.4 -> 14 frames
  })
})
