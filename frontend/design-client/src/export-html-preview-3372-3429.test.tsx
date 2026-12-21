// @ts-expect-error jsdom is a test-only dependency
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'
import React, { act } from 'react'
import { strFromU8, unzipSync } from 'fflate'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { ExportPanel } from './ExportPanel'
import { exportDesignCode } from './automation/export'
import { fitHtmlPreview } from './html-handoff'
import { interfacePreference } from './interface-preference'

let activeDom: JSDOM

function setupDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'https://design.invalid/' })
  activeDom = dom
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement', 'Node', 'Event', 'KeyboardEvent']) {
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  return dom
}

afterEach(() => {
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function buttonByText(text: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === text)
  expect(button, `button "${text}"`).toBeTruthy()
  return button!
}

function targetRadio(label: string) {
  const radio = [...document.querySelectorAll<HTMLInputElement>('input[name="export-target"]')]
    .find(input => input.parentElement?.textContent?.includes(label))
  expect(radio, `target radio "${label}"`).toBeTruthy()
  return radio!
}

async function renderPanel(element: React.ReactElement) {
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.getElementById('root')!)
  await act(async () => root.render(element))
  return root
}

async function changeSelect(element: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(activeDom.window.HTMLSelectElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(element, value)
    element.dispatchEvent(new activeDom.window.Event('change', { bubbles: true }))
  })
}

async function changeInput(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(activeDom.window.HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(element, value)
    element.dispatchEvent(new activeDom.window.Event('input', { bubbles: true }))
    element.dispatchEvent(new activeDom.window.Event('change', { bubbles: true }))
  })
}

function headerDocument() {
  const doc = blank('Meher Admin Dashboard Ui Kit Light')
  const screen = node('frame', 0, 0, 1440, 900)
  screen.name = 'Welcome screen'
  screen.fills = [paint('#f5f5f5')]
  const header = node('frame', 240, 0, 1200, 80)
  header.name = 'Header'
  header.fills = [paint('#ffffff')]
  const welcome = node('text', 32, 26, 345, 21)
  welcome.name = 'Welcome text'
  welcome.text = 'Welcome to Meher Admin Dashboard Ui Kit'
  welcome.fills = [paint('#828fa9')]
  const search = node('frame', 680, 22, 280, 40)
  search.name = 'Search Bar'
  search.fills = [paint('#eef2ff')]
  const searchText = node('text', 24, 10, 220, 20)
  searchText.name = 'Search placeholder'
  searchText.text = 'Search for something...'
  search.children = [searchText.id]
  const profile = node('rectangle', 1124, 20, 41, 38)
  profile.name = 'Profile'
  profile.fills = [paint('#64748b')]
  const outside = node('text', 100, 320, 520, 40)
  outside.name = 'Outside headline'
  outside.text = 'OUTSIDE_PAGE_CONTENT_824'
  header.children = [welcome.id, search.id, profile.id]
  screen.children = [header.id, outside.id]
  doc.nodes = {
    [screen.id]: screen,
    [header.id]: header,
    [welcome.id]: welcome,
    [search.id]: search,
    [searchText.id]: searchText,
    [profile.id]: profile,
    [outside.id]: outside,
  }
  doc.pages[0].children = [screen.id]
  return { doc, screen, header, welcome, search, searchText, profile, outside }
}

test('#3372 the color and format note keeps Chinese words together across line breaks', () => {
  const stylesCss = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
  const exportPanel = readFileSync(new URL('./ExportPanel.tsx', import.meta.url), 'utf8')
  expect(stylesCss).toMatch(/\.export-color-note\s*\{[^}]*word-break:\s*keep-all;[^}]*overflow-wrap:\s*anywhere;/)
  expect(exportPanel).toContain('className="export-color-note"')
  expect(exportPanel).toContain('这不改画布合成')
  expect(exportPanel).toContain('没有这个二进制时')
})

test('#3374 dialog details keep their full height inside the scrolling export panel body', () => {
  const modalCss = readFileSync(new URL('./modal-system.css', import.meta.url), 'utf8')
  const detailsRule = /\.dialog-details\s*\{([^}]*)\}/.exec(modalCss)?.[1] ?? ''
  expect(detailsRule).toMatch(/flex:\s*none;/)
  expect(detailsRule).toMatch(/overflow:\s*hidden;/)
  expect(modalCss).toMatch(/\.export-panel-body\s*\{[^}]*flex:\s*1 1 auto;[^}]*min-height:\s*0;[^}]*overflow:\s*auto;/)
})

test('#3373 #3375 #3380 selected-layer HTML preview shows only the selected layer, normalized and fitted to the preview width', async () => {
  const dom = setupDom()
  const { doc, header, outside } = headerDocument()
  const editor = new Editor(doc)
  editor.select([header.id])
  await act(async () => { interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' }) })
  const root = await renderPanel(<ExportPanel editor={editor} onClose={() => {}} />)
  try {
    for (const uiMode of ['figma', 'sketch'] as const) {
      await act(async () => { interfacePreference.set({ locale: 'zh-CN', uiMode }) })
      await act(async () => { buttonByText('预览 HTML').click() })

      const iframe = document.querySelector('iframe')!
      expect(iframe, `${uiMode} iframe`).toBeTruthy()
      const srcdoc = iframe.getAttribute('srcdoc') ?? ''
      // Only the selected Header subtree is emitted, never the rest of the page.
      expect(srcdoc).toContain(`data-node-id="${header.id}"`)
      expect(srcdoc).toContain('Welcome to Meher Admin Dashboard Ui Kit')
      expect(srcdoc).toContain('Search for something...')
      expect(srcdoc).not.toContain(outside.text)
      expect(srcdoc).not.toContain(`data-node-id="${outside.id}"`)
      // Selection output is normalized to its own (0,0) origin, so an off-origin
      // layer does not open on a blank/negative scroll area.
      expect(srcdoc).toContain('.design-scene-content{left:0px;top:0px}')
      expect(srcdoc).toContain('transform:matrix(1,0,0,1,0,0)')
      expect(srcdoc).not.toContain('.design-scene-content{left:-240px')
      expect(srcdoc).toContain('.design-scene{width:1200px;height:80px;')
      // The 1200px Header is fitted inside the preview slot instead of showing
      // only its leftmost slice until the user scrolls horizontally.
      const host = document.querySelector<HTMLElement>('[data-testid="export-html-preview"]')!
      expect(host).toBeTruthy()
      expect(Number(host.dataset.previewScale)).toBeCloseTo(562 / 1200, 5)
      expect(host.style.height).toBe('220px')
      expect(iframe.style.width).toBe('1200px')
      expect(iframe.style.transform).toContain('scale(0.46833')
      expect(iframe.style.transformOrigin).toBe('top left')

      await act(async () => { buttonByText('收起 HTML 预览').click() })
      expect(document.querySelector('iframe')).toBeNull()
    }
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    dom.window.close()
  }
})

test('fitHtmlPreview scales wide scenes down but never upscales narrow ones', () => {
  const wide = fitHtmlPreview(1200, 80, 562)
  expect(wide.scale).toBeCloseTo(562 / 1200, 6)
  expect(wide.frameWidth).toBe(1200)
  expect(wide.frameHeight).toBeCloseTo(220 / wide.scale, 6)
  const narrow = fitHtmlPreview(180, 95, 562)
  expect(narrow.scale).toBe(1)
  expect(narrow.frameWidth).toBe(180)
  expect(narrow.frameHeight).toBe(220)
  const fallback = fitHtmlPreview(1200, 80, 0)
  expect(fallback.scale).toBeCloseTo(562 / 1200, 6)
})

test('#3428 explicit region scope limits HTML handoff to content inside the region', () => {
  const doc = blank('Region scope')
  const frame = node('frame', 0, 0, 900, 600)
  frame.name = 'Canvas'
  frame.fills = [paint('#ffffff')]
  const slice = node('slice', 100, 80, 180, 95)
  slice.name = 'QA Slice'
  const inside = node('text', 112, 96, 160, 24)
  inside.name = 'Inside marker'
  inside.text = 'IN_REGION_QA_718'
  const outside = node('text', 500, 400, 180, 24)
  outside.name = 'Outside marker'
  outside.text = 'OUTSIDE_REGION_QA_824'
  frame.children = [slice.id, inside.id, outside.id]
  doc.nodes = { [frame.id]: frame, [slice.id]: slice, [inside.id]: inside, [outside.id]: outside }
  doc.pages[0].children = [frame.id]
  // A real page can exceed the 500-node budget outside the region; the region
  // scope must still prune to the intersecting layers instead of rejecting.
  for (let index = 0; index < 501; index++) {
    const background = node('rectangle', 1500 + (index % 25) * 30, 700 + Math.floor(index / 25) * 30, 20, 20)
    doc.nodes[background.id] = background
    doc.pages[0].children.push(background.id)
  }

  const result = exportDesignCode(doc, {
    pageId: doc.pages[0].id,
    region: { bounds: { x: 100, y: 80, width: 180, height: 95 }, sliceId: slice.id },
  })
  expect(result.bounds).toEqual({ x: 100, y: 80, width: 180, height: 95 })
  expect(result.html).toContain(`data-export-slice="${slice.id}"`)
  expect(result.html).toContain(inside.text)
  expect(result.html).not.toContain(outside.text)
  expect(result.html).not.toContain(`data-node-id="${outside.id}"`)
  expect(result.css).toContain('.design-scene{width:180px;height:95px;')
  expect(result.css).toContain(';overflow:hidden}')
  expect(result.nodeIdMap[outside.id]).toBeUndefined()
  expect(result.warnings.map(warning => warning.code)).toContain('SLICE_EXPORT_REGION')

  // Invalid explicit regions fail closed instead of silently exporting the page.
  expect(() => exportDesignCode(doc, { pageId: doc.pages[0].id, region: { bounds: { x: 0, y: 0, width: 0, height: 10 } } })).toThrow('region')
  // A region with no intersecting content is a valid, empty bounded scene.
  const empty = exportDesignCode(doc, { pageId: doc.pages[0].id, region: { bounds: { x: 2000, y: 2000, width: 50, height: 50 } } })
  expect(empty.bounds).toEqual({ x: 2000, y: 2000, width: 50, height: 50 })
  expect(empty.html).not.toContain('data-export-slice=')
  expect(empty.html).not.toContain(outside.text)
  expect(empty.css).toContain('.design-scene{width:50px;height:50px;')
})

test('#3428 ExportPanel custom-region canvas slice constrains HTML preview, clipboard and ZIP', async () => {
  const dom = setupDom()
  const zipCalls: { filename: string; bytes: Uint8Array }[] = []
  const clipCalls: { text: string }[] = []
  ;(dom.window as unknown as { coreDesktop: unknown }).coreDesktop = {
    version: 1,
    clipboard: { write: vi.fn(async (payload: { text: string }) => { clipCalls.push(payload); return { status: 'ok' } }) },
    exportProductFile: vi.fn(async (request: { filename: string; bytes: Uint8Array }) => {
      zipCalls.push(request)
      return { status: 'ok', displayName: request.filename }
    }),
  }
  const doc = blank('Region delivery')
  const frame = node('frame', 0, 0, 900, 600)
  frame.name = 'Canvas'
  frame.fills = [paint('#ffffff')]
  const slice = node('slice', 100, 80, 180, 95)
  slice.name = 'QA Slice'
  const inside = node('text', 112, 96, 160, 24)
  inside.name = 'Inside marker'
  inside.text = 'IN_REGION_QA_718'
  const outside = node('text', 500, 400, 180, 24)
  outside.name = 'Outside marker'
  outside.text = 'OUTSIDE_REGION_QA_824'
  frame.children = [slice.id, inside.id, outside.id]
  doc.nodes = { [frame.id]: frame, [slice.id]: slice, [inside.id]: inside, [outside.id]: outside }
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  const root = await renderPanel(<ExportPanel editor={editor} onClose={() => {}} />)
  try {
    await act(async () => { targetRadio('自定义区域').click() })
    const sliceTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="选择画布切片"]')!
    expect(sliceTrigger).toBeTruthy()
    await act(async () => { sliceTrigger.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="选择画布切片"] [role="option"][data-value="${slice.id}"]`)!.click()
    })

    await act(async () => { buttonByText('预览 HTML').click() })
    const iframe = document.querySelector('iframe')!
    expect(iframe).toBeTruthy()
    const srcdoc = iframe.getAttribute('srcdoc') ?? ''
    expect(srcdoc).toContain(inside.text)
    expect(srcdoc).not.toContain(outside.text)
    expect(srcdoc).not.toContain(`data-node-id="${outside.id}"`)
    expect(srcdoc).toContain(`data-export-slice="${slice.id}"`)
    expect(srcdoc).toContain('.design-scene{width:180px;height:95px;')
    expect(srcdoc).toContain(';overflow:hidden}')

    await act(async () => { buttonByText('复制为 HTML').click() })
    await vi.waitFor(() => expect(clipCalls).toHaveLength(1))
    expect(clipCalls[0].text).toContain(inside.text)
    expect(clipCalls[0].text).not.toContain(outside.text)

    await act(async () => { buttonByText('导出 HTML 组件包 (.zip)').click() })
    await vi.waitFor(() => expect(zipCalls).toHaveLength(1))
    expect(zipCalls[0].filename).toBe('QA-Slice-html.zip')
    const files = unzipSync(zipCalls[0].bytes)
    const html = strFromU8(files['index.html'])
    const manifestRaw = strFromU8(files['design-manifest.json'])
    const manifest = JSON.parse(manifestRaw)
    expect(html).toContain(inside.text)
    expect(html).not.toContain(outside.text)
    expect(html).not.toContain(`data-node-id="${outside.id}"`)
    expect(manifestRaw).not.toContain(outside.id)
    expect(manifest.bounds).toEqual({ x: 100, y: 80, width: 180, height: 95 })
    expect(manifest.warnings.map((warning: { code: string }) => warning.code)).toContain('SLICE_EXPORT_REGION')
    expect(strFromU8(files['styles.css'])).toContain(';overflow:hidden}')
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    dom.window.close()
  }
})

test('#3428 custom coordinate region also constrains HTML and invalid regions fail closed', async () => {
  const dom = setupDom()
  const clipCalls: string[] = []
  ;(dom.window as unknown as { coreDesktop: unknown }).coreDesktop = {
    version: 1,
    clipboard: { write: vi.fn(async (payload: { text: string }) => { clipCalls.push(payload.text); return { status: 'ok' } }) },
  }
  const doc = blank('Coordinate region')
  const inside = node('text', 20, 20, 120, 24)
  inside.name = 'Inside'
  inside.text = 'IN_COORD_REGION'
  const outside = node('text', 400, 400, 120, 24)
  outside.name = 'Outside'
  outside.text = 'OUT_COORD_REGION'
  doc.nodes = { [inside.id]: inside, [outside.id]: outside }
  doc.pages[0].children = [inside.id, outside.id]
  const editor = new Editor(doc)
  const root = await renderPanel(<ExportPanel editor={editor} onClose={() => {}} />)
  try {
    await act(async () => { targetRadio('自定义区域').click() })
    const input = (label: string) => document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!
    await changeInput(input('切片 x'), '10')
    await changeInput(input('切片 y'), '10')
    await changeInput(input('切片 width'), '150')
    await changeInput(input('切片 height'), '60')
    await act(async () => { buttonByText('预览 HTML').click() })
    const srcdoc = document.querySelector('iframe')?.getAttribute('srcdoc') ?? ''
    expect(srcdoc).toContain(inside.text)
    expect(srcdoc).not.toContain(outside.text)
    expect(srcdoc).not.toContain('data-export-slice=')
    expect(srcdoc).toContain('.design-scene{width:150px;height:60px;')
    await act(async () => { buttonByText('复制为 HTML').click() })
    await vi.waitFor(() => expect(clipCalls).toHaveLength(1))
    expect(clipCalls[0]).toContain(inside.text)
    expect(clipCalls[0]).not.toContain(outside.text)

    // Clear the region: preview shows an explicit error, never the full page,
    // and copy refuses before touching the clipboard.
    await changeInput(input('切片 width'), '')
    expect(document.querySelector('iframe')).toBeNull()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('切片')
    await act(async () => { buttonByText('复制为 HTML').click() })
    expect(clipCalls).toHaveLength(1)
    expect(document.querySelector('[role="status"]')?.textContent).toContain('切片')
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    dom.window.close()
  }
})

test('#3429 an open HTML preview refreshes when the export scope changes', async () => {
  const dom = setupDom()
  const doc = blank('Scope switch')
  const first = node('frame', 0, 0, 120, 80)
  first.name = 'First'
  const firstText = node('text', 10, 10, 100, 20)
  firstText.name = 'First text'
  firstText.text = 'FIRST_SELECTED_718'
  first.children = [firstText.id]
  const second = node('frame', 200, 0, 120, 80)
  second.name = 'Second'
  const secondText = node('text', 10, 10, 100, 20)
  secondText.name = 'Second text'
  secondText.text = 'SECOND_PAGE_ONLY_824'
  second.children = [secondText.id]
  doc.nodes = { [first.id]: first, [firstText.id]: firstText, [second.id]: second, [secondText.id]: secondText }
  doc.pages[0].children = [first.id, second.id]
  const editor = new Editor(doc)
  editor.select([first.id])
  const root = await renderPanel(<ExportPanel editor={editor} onClose={() => {}} />)
  try {
    await act(async () => { targetRadio('整页').click() })
    await act(async () => { buttonByText('预览 HTML').click() })
    const before = document.querySelector('iframe')?.getAttribute('srcdoc') ?? ''
    expect(before).toContain('FIRST_SELECTED_718')
    expect(before).toContain('SECOND_PAGE_ONLY_824')

    // Keep the preview open and switch the target to Selection: the iframe
    // content must refresh with the same scope that the ZIP/clipboard use.
    await act(async () => { targetRadio('选中图层').click() })
    const after = document.querySelector('iframe')?.getAttribute('srcdoc') ?? ''
    expect(after).toContain('FIRST_SELECTED_718')
    expect(after).not.toContain('SECOND_PAGE_ONLY_824')
    expect(after).not.toContain(`data-node-id="${second.id}"`)
    expect(document.querySelector('iframe')).toBeTruthy()
    expect(buttonByText('收起 HTML 预览')).toBeTruthy()

    // Switching back to Page refreshes again without reopening the preview.
    await act(async () => { targetRadio('整页').click() })
    const back = document.querySelector('iframe')?.getAttribute('srcdoc') ?? ''
    expect(back).toContain('FIRST_SELECTED_718')
    expect(back).toContain('SECOND_PAGE_ONLY_824')
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    dom.window.close()
  }
})
