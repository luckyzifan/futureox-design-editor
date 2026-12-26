// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { AppStatusFooter, FOOTER_NOTICE_LIFETIME_MS } from './app-status-chrome'
import { SketchSendControls, SEND_NOTICE_LIFETIME_MS } from './SketchSendControls'
import { Editor } from './engine'
import { blank, node, paint, uid } from './model'
import { interfacePreference } from './interface-preference'
import { requestSketchSend } from './sketch-send'
import { applyOpacityDigit } from './editor-shortcuts'
import { svgSource } from './export'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | null = null
const editors: Editor[] = []

afterEach(async () => {
  vi.useRealTimers()
  if (root) await act(async () => { root?.unmount() })
  root = null
  document.body.replaceChildren()
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  vi.restoreAllMocks()
})

async function mount(element: React.ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(element) })
  return host
}

test('#5887 structured footer notices show a live countdown and clear at 4.2s', async () => {
  vi.useFakeTimers()
  const editor = new Editor(blank('Status footer'))
  editors.push(editor)
  const host = await mount(<AppStatusFooter editor={editor} uiMode="sketch" locale="zh-CN" figmaScreenReader={false} />)
  await act(async () => {
    editor.notify('宽度已设为固定：A', { key: 'sizingSetToFixed', axis: 'width', layerName: 'A' })
  })
  const bar = () => host.querySelector<HTMLElement>('[data-testid="footer-notice-countdown"] i')
  expect(bar()?.style.width).toBe('100%')
  await act(async () => { await vi.advanceTimersByTimeAsync(FOOTER_NOTICE_LIFETIME_MS / 2) })
  expect(parseFloat(bar()!.style.width)).toBeGreaterThan(0)
  expect(parseFloat(bar()!.style.width)).toBeLessThan(100)
  await act(async () => { await vi.advanceTimersByTimeAsync(FOOTER_NOTICE_LIFETIME_MS / 2 + 50) })
  expect(editor.state.message).toBe('就绪')
  expect(host.querySelector('[data-testid="footer-notice-countdown"]')).toBeNull()

  await act(async () => {
    editor.notify('导出失败', { key: 'figExportFailed', error: 'boom' })
    await vi.advanceTimersByTimeAsync(FOOTER_NOTICE_LIFETIME_MS + 500)
  })
  expect(editor.state.messagePresentation?.status.key).toBe('figExportFailed')
  expect(host.querySelector('[data-testid="footer-notice-countdown"]')).toBeNull()
})

test('#5887 moved-layer notices expose a working jump action', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Jump')
  const other = { id: 'page-2', name: 'Target', children: [] as string[], background: '#ffffff' }
  const moved = node('rectangle', 10, 10, 40, 40)
  doc.pages.push(other)
  doc.nodes[moved.id] = moved
  other.children.push(moved.id)
  const editor = new Editor(doc)
  editors.push(editor)
  const host = await mount(<AppStatusFooter editor={editor} uiMode="sketch" locale="zh-CN" figmaScreenReader={false} />)
  await act(async () => {
    editor.notify('已将矩形移动到 Target', {
      key: 'layersMovedToPage', pageName: 'Target', layerName: '矩形', count: 1, pageId: other.id, nodeIds: [moved.id],
    })
  })
  const jump = [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '转到图层')
  expect(jump).toBeTruthy()
  await act(async () => { jump!.click() })
  expect(editor.state.page).toBe(other.id)
  expect(editor.state.selection).toEqual([moved.id])
})

test('#5887 Sketch send notice has countdown, close button and still auto-dismisses at 6s', async () => {
  vi.useFakeTimers()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Send notice')
  const target = { id: uid(), name: 'Archive', children: [] as string[], background: '#ffffff' }
  doc.pages.push(target)
  const one = node('frame', 0, 0, 80, 80)
  const two = node('frame', 120, 0, 80, 80)
  one.name = 'One'
  two.name = 'Two'
  doc.nodes[one.id] = one
  doc.nodes[two.id] = two
  doc.pages[0].children = [one.id, two.id]
  const editor = new Editor(doc)
  editors.push(editor)
  const host = await mount(<SketchSendControls editor={editor} canOpen={() => true} />)
  await act(async () => { editor.select([one.id]) })
  await act(async () => { requestSketchSend(editor, 'sketch-send-to', target.id) })
  const notice = () => host.querySelector<HTMLElement>('[data-testid="sketch-sent"]')
  expect(notice()).not.toBeNull()
  const bar = notice()!.querySelector<HTMLElement>('[data-testid="sketch-send-countdown"] i')!
  expect(bar.style.width).toBe('100%')
  await act(async () => { await vi.advanceTimersByTimeAsync(SEND_NOTICE_LIFETIME_MS / 2) })
  expect(parseFloat(bar.style.width)).toBeGreaterThan(0)
  expect(parseFloat(bar.style.width)).toBeLessThan(100)
  const close = notice()!.querySelector<HTMLButtonElement>('button[aria-label="关闭通知"]')!
  expect(close).not.toBeNull()
  await act(async () => { close.click() })
  expect(notice()).toBeNull()

  await act(async () => { editor.select([two.id]) })
  await act(async () => { requestSketchSend(editor, 'sketch-send-to', target.id) })
  expect(notice()).not.toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(SEND_NOTICE_LIFETIME_MS + 100) })
  expect(notice()).toBeNull()
})

test('#5887 fade layer number-key opacity is reflected by rendered SVG opacity', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Fade opacity')
  doc.schemaVersion = 38
  const rect = node('rectangle', 10, 10, 80, 60)
  rect.fills = [paint('#ff0000')]
  rect.opacity = 1
  rect.sketchFade = {
    enabled: true, radial: false, from: [0, 0.5], to: [1, 0.5], ellipse: 0,
    stops: [{ position: 0, alpha: 1 }, { position: 1, alpha: 0 }],
  }
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([rect.id])
  const visualOpacity = () => {
    const { source } = svgSource(editor.state.doc, editor.state.page)
    const tag = source.match(new RegExp(`<g[^>]*id="visual-${rect.id}"[^>]*>`))?.[0] ?? ''
    return /opacity="([^"]+)"/.exec(tag)?.[1]
  }
  expect(visualOpacity()).toBe('1')
  const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
  expect(applyOpacityDigit(editor, 5)).toBe(true)
  now.mockReturnValue(2000)
  expect(editor.state.doc.nodes[rect.id].opacity).toBe(0.5)
  expect(visualOpacity()).toBe('0.5')
})

test('#7723 page sending rejects control characters before creating a destination',async()=>{
  interfacePreference.set({uiMode:'sketch',locale:'en'})
  const doc=blank('Send')
  const rect=node('frame')
  doc.nodes[rect.id]=rect
  doc.pages[0].children=[rect.id]
  const editor=new Editor(doc)
  editors.push(editor)
  editor.select([rect.id])
  await mount(<SketchSendControls editor={editor} canOpen={()=>true}/>)
  await act(async()=>{requestSketchSend(editor,'sketch-send-new-page')})
  const field=document.querySelector<HTMLInputElement>('.sketch-send-dialog input')!
  await act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,'Unsafe\u0007Page')
    field.dispatchEvent(new Event('input',{bubbles:true}))
  })
  expect(document.querySelector<HTMLButtonElement>('.sketch-send-dialog [type=submit]')?.disabled).toBe(true)
  expect(document.querySelector('.sketch-send-dialog [role=alert]')).not.toBeNull()
  expect(editor.state.doc.pages).toHaveLength(1)
})
