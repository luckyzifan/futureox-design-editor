// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { launchLayoutTestBrowser } from './browser-test-launch'
import { rotateNode } from './canvas-view'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { PendingEditContext } from './pending-edit-context'
import { installTestGlobals } from './test-dom'

async function inspectorMarkup(degrees: number) {
  const doc = blank('Rotation readout')
  const frame = node('frame', 0, 0, 300, 200)
  const group = node('group', 10, 10, 200, 100)
  const vector = node('vector', 0, 0, 10, 10)
  vector.transform = [-1, 0, 0, 1, 50, 50]
  group.children = [vector.id]
  frame.children = [group.id]
  doc.nodes = { [frame.id]: frame, [group.id]: group, [vector.id]: vector }
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  const mount = document.createElement('div')
  const root = createRoot(mount)
  try {
    editor.select([vector.id])
    editor.updateProperties([vector.id], layer => rotateNode(layer, degrees))
    await act(async () => root.render(<PendingEditContext.Provider value={editor}>
      <Inspector editor={editor} />
    </PendingEditContext.Provider>))
    return mount.innerHTML
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
  }
}

test('#8231 Sketch rotation shows signed decimal angles alongside usable actions', async () => {
  const browser = await launchLayoutTestBrowser()
  try {
    installTestGlobals({
      IS_REACT_ACT_ENVIRONMENT: true,
      ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    })
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    const page = await browser.newPage({ viewport: { width: 1440, height: 940 } })
    const css = ['styles', 'chrome-polish', 'figma-editor-workspace', 'sketch-workspace',
      'modal-system', 'windows-chrome', 'desktop-titlebar']
      .map(name => readFileSync(new FileURL(`./${name}.css`, import.meta.url), 'utf8')).join('\n')
    for (const degrees of [153.67170689482953, -179.99]) {
      await page.setContent(`<!doctype html><html lang="zh-CN"><style>${css}</style>
        <div class="editor-shell" data-ui-mode="sketch" data-side-panels-docked="true">
          <div class="properties-workspace"><div class="properties-content">
            ${await inspectorMarkup(degrees)}
          </div></div>
        </div></html>`)
      const row = page.locator('.sketch-position-fields .geometry-rotation')
      for (const width of [240, 262, 320, 384, 400]) {
        const metrics = await row.evaluate((el, width) => {
          el.closest<HTMLElement>('.editor-shell')!.style.setProperty('--workspace-inspector-width', width + 'px')
          const input = el.querySelector('input')!
          const buttons = Array.from(el.querySelectorAll('button'), b => b.getBoundingClientRect())
          return {
            value: input.value,
            panel: el.closest('.properties-workspace')!.getBoundingClientRect().width,
            visible: input.clientWidth,
            required: input.scrollWidth,
            buttons: buttons.map(b => b.width),
            overflow: el.scrollWidth - el.clientWidth,
            sameRow: buttons[0].top < input.getBoundingClientRect().bottom,
          }
        }, width)
        expect(metrics.value).toBe(degrees.toFixed(2))
        expect(metrics.panel).toBe(width)
        expect(metrics.visible).toBeGreaterThan(0)
        expect(metrics.visible, `angle at ${width}px`).toBeGreaterThanOrEqual(metrics.required)
        expect(metrics.buttons).toHaveLength(5)
        expect(Math.min(...metrics.buttons)).toBeGreaterThanOrEqual(16)
        expect(metrics.overflow).toBeLessThanOrEqual(1)
        if (width === 400) expect(metrics.sameRow).toBe(true)
      }
    }
  } finally {
    interfacePreference.reset()
    vi.unstubAllGlobals()
    await browser.close()
  }
})
