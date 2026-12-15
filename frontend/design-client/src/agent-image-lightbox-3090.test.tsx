// @vitest-environment jsdom
// Issue #3090 ([AI assistant / image preview], floating assistant window):
// `.nomi-lightbox` was declared `position: fixed; inset: 0`, but a later
// `.nomi-lightbox { position: relative; }` rule in the same stylesheet won the
// cascade. The overlay became an in-flow box inside the assistant panel, and
// because `.design-agent-dock` (and the floating window in particular) clips its
// descendants with `overflow: hidden`, the full-size image was cropped by the
// floating window instead of filling the viewport.
//
// Contract pinned here: the effective lightbox rule stays viewport-fixed and the
// overlay is portaled to <body> so no ancestor overflow/scroll container can clip
// it. jsdom cannot render the image: the geometry claim is the CSS cascade and
// portal ancestry, not measured pixels.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import postcss from 'postcss'
import { Editor } from './engine'
import { blank, node } from './model'
import type { DesktopBridge } from './desktop'
import { DesignAgentDock } from './design-ai/DesignAgentDock'
import { openAgentDock, resetAgentDockForTests, setAgentDockOpen } from './design-ai/design-agent-dock'

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

const sheet = postcss.parse(readFileSync(new FileURL('./design-ai/design-agent.css', import.meta.url), 'utf8'))
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()

/** Every top-level declaration in source order, so the last one wins like the browser. */
function cascade(selector: string) {
  const declarations: Array<Record<string, string>> = []
  for (const node of sheet.nodes) {
    if (node.type !== 'rule') continue
    const rule = node as postcss.Rule
    if (normalize(rule.selector) !== selector) continue
    const merged: Record<string, string> = {}
    for (const item of rule.nodes) if (item.type === 'decl') merged[item.prop] = item.value
    declarations.push(merged)
  }
  expect(declarations.length, selector).toBeGreaterThan(0)
  return declarations
}

function effective(selector: string) {
  return Object.assign({}, ...cascade(selector))
}

function stubHost(): DesktopBridge {
  return {
    designAgent: {
      async status() {
        return {
          status: 'ok' as const,
          providers: [{ id: 'local', name: '本机模式', kind: 'local', model: '本机规则', base_url: '', active: true, has_secret: false }],
        }
      },
      async turn() { return { status: 'ok' as const, turn: {} } },
      async upsert() { return { status: 'ok' as const } },
      async activate() { return { status: 'ok' as const } },
      async remove() { return { status: 'ok' as const } },
      async cancel() { return { status: 'ok' as const } },
    },
  } as unknown as DesktopBridge
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  window.localStorage.clear()
  Element.prototype.scrollTo = () => {}
  const doc = blank('Lightbox')
  const hero = node('frame', 0, 0, 160, 100)
  hero.name = 'Hero Frame'
  doc.nodes[hero.id] = hero
  doc.pages[0].children = [hero.id]
  editor = new Editor(doc)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  document.body.innerHTML = ''
  resetAgentDockForTests()
  editor?.dispose()
  editor = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function mount(children: ReactNode) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(children) })
  await act(async () => { await Promise.resolve() })
}

async function openLightbox() {
  const input = document.querySelector<HTMLInputElement>('.nomi-composer-box input[type="file"]')!
  const file = new File(['preview-bytes'], 'preview.png', { type: 'image/png' })
  Object.defineProperty(input, 'files', { configurable: true, value: [file] })
  // A timer tick can precede the FileReader callback on a busy host.
  const read = vi.spyOn(FileReader.prototype, 'readAsDataURL')
  try {
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }))
      const reader = read.mock.contexts[0] as FileReader
      if (reader.readyState === FileReader.LOADING) {
        await new Promise<void>(resolve => reader.addEventListener('loadend', () => resolve(), { once: true }))
      }
    })
  } finally {
    read.mockRestore()
  }
  const thumb = document.querySelector<HTMLImageElement>('.nomi-attach-thumb')!
  expect(thumb).not.toBeNull()
  await act(async () => { thumb.click() })
  return document.querySelector<HTMLDivElement>('.nomi-lightbox')!
}

test('#3090 the effective lightbox rule stays viewport-fixed above other chrome', () => {
  const rules = cascade('.nomi-lightbox')
  // The later `position: relative` override that clipped large images is gone;
  // the only positioning declaration left is the viewport-fixed overlay.
  expect(rules.map(rule => rule.position).filter(Boolean)).toEqual(['fixed'])
  const lightbox = effective('.nomi-lightbox')
  expect(lightbox.position).toBe('fixed')
  expect(lightbox.inset).toBe('0')
  const z = Number(lightbox['z-index'])
  expect(z).toBe(1260)
  expect(z).toBeGreaterThan(80) // `.design-agent-dock.is-floating`
  expect(z).toBeGreaterThan(1220) // `.nomi-settings-backdrop`

  // The image is scaled to the viewport, not to the panel.
  const image = effective('.nomi-lightbox img')
  expect(image['max-width']).toBe('90vw')
  expect(image['max-height']).toBe('88vh')
})

test('#3090 the lightbox is portaled out of the clipped floating window', async () => {
  await mount(<DesignAgentDock editor={editor!} desktop={stubHost()} />)
  await act(async () => { openAgentDock({ pageId: editor!.state.page, send: false }) })
  const popout = document.querySelector<HTMLButtonElement>('button[aria-label="将设计助手弹出为浮动窗口"]')!
  await act(async () => { popout.click(); await Promise.resolve() })
  const dock = document.getElementById('design-agent-dock')!
  expect(dock.classList.contains('is-floating')).toBe(true)

  const lightbox = await openLightbox()
  expect(lightbox).not.toBeNull()
  expect(lightbox.parentElement).toBe(document.body)
  expect(lightbox.closest('.design-agent-dock')).toBeNull()
  expect(dock.contains(lightbox)).toBe(false)
  expect(lightbox.querySelector<HTMLImageElement>('img')?.getAttribute('src')).toMatch(/^data:image\/png;base64,/)

  // Escape still closes the portaled overlay.
  await act(async () => {
    lightbox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await Promise.resolve()
  })
  expect(document.querySelector('.nomi-lightbox')).toBeNull()
})

test('#3090 the image preview overlay is inert-free and closes from the backdrop', async () => {
  await mount(<DesignAgentDock editor={editor!} desktop={stubHost()} />)
  await act(async () => { openAgentDock({ pageId: editor!.state.page, send: false }) })
  const lightbox = await openLightbox()
  expect(lightbox.getAttribute('role')).toBe('dialog')
  expect(lightbox.getAttribute('aria-modal')).toBe('true')

  // Backdrop click (only the overlay itself, not the image) closes the preview.
  const image = lightbox.querySelector('img')!
  await act(async () => { image.click() })
  expect(document.querySelector('.nomi-lightbox')).not.toBeNull()
  await act(async () => { lightbox.click() })
  expect(document.querySelector('.nomi-lightbox')).toBeNull()
})

test('#3090 hiding the assistant dock closes any portaled image lightbox and keeps it closed on reopen', async () => {
  await mount(<DesignAgentDock editor={editor!} desktop={stubHost()} />)
  await act(async () => { openAgentDock({ pageId: editor!.state.page, send: false }) })
  const lightbox = await openLightbox()
  expect(lightbox).not.toBeNull()

  await act(async () => { setAgentDockOpen(false); await Promise.resolve() })
  expect(document.querySelector('.nomi-lightbox')).toBeNull()

  await act(async () => { setAgentDockOpen(true); await Promise.resolve() })
  expect(document.querySelector('.nomi-lightbox')).toBeNull()
})
