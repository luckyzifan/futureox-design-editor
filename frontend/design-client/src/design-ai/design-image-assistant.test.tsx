// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from '../engine'
import { blank, node } from '../model'
import type { DesktopBridge } from '../desktop'
import { DesignImageAssistant } from './DesignImageAssistant'
import DesignAgentPanel from './DesignAgentPanel'
import { DesignMcpBridge, DesignToolGate } from './mcp-tool-bridge'
import type { DesignAiBridge, DesignAiRequest, DesignAiVariant } from './types'

let root: Root | undefined
const editors: Editor[] = []

function makePngDataUrl(width: number, height: number): string {
  const bytes = new Uint8Array(33)
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0)
  bytes[11] = 13
  bytes.set([73, 72, 68, 82], 12) // IHDR
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width, false)
  view.setUint32(20, height, false)
  bytes[24] = 8
  bytes[25] = 6
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i])
  return `data:image/png;base64,${btoa(binary)}`
}

function makeVariant(index: number, width = 120, height = 80): DesignAiVariant {
  return {
    width,
    height,
    layers: [
      {
        name: `方案 ${index + 1}`,
        zIndex: 0,
        x: 0,
        y: 0,
        width,
        height,
        imageWidth: width,
        imageHeight: height,
        uri: makePngDataUrl(width, height),
      },
    ],
  }
}

function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

async function flush() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}

// Image assistant options are in-app AppSelect listboxes (#3437).
async function openAppSelect(label: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)
  expect(trigger, `Missing combobox ${label}`).not.toBeNull()
  await act(async () => { trigger!.click() })
  return trigger!
}
async function chooseAppSelect(label: string, value: string) {
  const trigger = await openAppSelect(label)
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
    .find(item => item.dataset.value === value)
  expect(option, `Missing option ${value} in ${label}`).toBeTruthy()
  await act(async () => { option!.click() })
}
async function appSelectValues(label: string) {
  const trigger = await openAppSelect(label)
  const values = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
    .map(item => item.dataset.value)
  await act(async () => { trigger.click() })
  return values
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Element.prototype.scrollTo = () => {}
  window.localStorage?.clear()
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as typeof ResizeObserver
  }
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  document.body.innerHTML = ''
  Reflect.deleteProperty(window, 'coreDesktop')
  editors.splice(0).forEach(editor => editor.dispose())
  vi.unstubAllGlobals()
})

test('DesignImageAssistant generates 4 variants and inserts picked or all variants in one atomic undo step', async () => {
  const editor = new Editor(blank('Multi-Image QA'))
  editors.push(editor)
  const runCalls: DesignAiRequest[] = []
  const bridge: DesignAiBridge = {
    async status() {
      return { status: 'ok', configured: true, busy: false, maxVariants: 4 }
    },
    async configure() {
      return { status: 'ok', configured: true, busy: false, maxVariants: 4 }
    },
    async run(req) {
      runCalls.push(req)
      const count = req.count ?? 1
      const variants = Array.from({ length: count }, (_, idx) => makeVariant(idx, 120 + idx * 10, 80))
      return { status: 'ok', result: { ...variants[0], variants } }
    },
    async cancel() {
      return { status: 'ok' }
    },
  }

  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<DesignImageAssistant editor={editor} bridge={bridge} />)
  })
  await flush()

  expect(await appSelectValues('生成张数')).toEqual(['1', '2', '4'])
  await chooseAppSelect('生成张数', '4')

  const promptInput = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="设计描述"]')!
  await act(async () => setFieldValue(promptInput, '秋日咖啡品牌海报'))

  const startBtn = [...document.querySelectorAll('button')].find(b => b.textContent === '开始生成')!
  await act(async () => startBtn.click())
  await flush()

  expect(runCalls).toHaveLength(1)
  expect(runCalls[0].count).toBe(4)
  expect(document.querySelectorAll('[data-variant-index]')).toHaveLength(4)

  // Uncheck variants 2 and 4 so only 2 variants are picked, then insert selected atomically.
  const box2 = document.querySelector<HTMLInputElement>('input[aria-label="选择方案 2"]')!
  const box4 = document.querySelector<HTMLInputElement>('input[aria-label="选择方案 4"]')!
  await act(async () => {
    box2.click()
    box4.click()
  })
  const insertPickedBtn = [...document.querySelectorAll('button')].find(b => b.textContent === '添加已选 (2 张)')!
  await act(async () => insertPickedBtn.click())
  await flush()

  const page = () => editor.state.doc.pages.find(p => p.id === editor.state.page)!
  expect(page().children).toHaveLength(2)
  expect(editor.canUndo).toBe(true)
  act(() => { editor.undo() })
  expect(page().children).toHaveLength(0)

  // Insert all 4 variants in one atomic undo step.
  const insertAllBtn = [...document.querySelectorAll('button')].find(b => b.textContent === '全部添加到画布 (4 张)')!
  await act(async () => insertAllBtn.click())
  await flush()

  expect(page().children).toHaveLength(4)
  act(() => { editor.undo() })
  expect(page().children).toHaveLength(0)
})

test('#4860 DesignImageAssistant clears its generated result when the document switches', async () => {
  const editor = new Editor(blank('Image Doc A'))
  editors.push(editor)
  const bridge: DesignAiBridge = {
    async status() { return { status: 'ok', configured: true, busy: false, maxVariants: 4 } },
    async configure() { return { status: 'ok', configured: true, busy: false, maxVariants: 4 } },
    async run() {
      const variants = [makeVariant(0), makeVariant(1)]
      return { status: 'ok', result: { ...variants[0], variants } }
    },
    async cancel() { return { status: 'ok' } },
  }
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<DesignImageAssistant editor={editor} bridge={bridge} />) })
  await flush()
  await act(async () => setFieldValue(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="描述"]') ?? document.querySelector<HTMLTextAreaElement>('textarea[aria-label="设计描述"]')!, 'poster'))
  await act(async () => { [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '开始生成')!.click() })
  await flush()
  expect(document.querySelectorAll('[data-variant-index]').length).toBeGreaterThan(0)
  await act(async () => { editor.load(blank('Image Doc B')) })
  await flush()
  expect(document.querySelectorAll('[data-variant-index]')).toHaveLength(0)
})

test('DesignImageAssistant fails closed with structured unsupported_feature diagnostic for object-select inpaint', async () => {
  const editor = new Editor(blank('Object Edit Scope'))
  editors.push(editor)
  let runs = 0
  const bridge: DesignAiBridge = {
    async status() {
      return { status: 'ok', configured: true, busy: false }
    },
    async configure() {
      return { status: 'ok', configured: true, busy: false }
    },
    async run() {
      runs += 1
      return { status: 'ok', result: makeVariant(0) }
    },
    async cancel() {
      return { status: 'ok' }
    },
  }

  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<DesignImageAssistant editor={editor} bridge={bridge} />)
  })
  await flush()

  await chooseAppSelect('操作', 'object-edit')

  const alert = document.querySelector<HTMLElement>('[data-unsupported-feature="ai_object_select_inpaint"]')!
  expect(alert).not.toBeNull()
  expect(alert.getAttribute('role')).toBe('alert')
  expect(alert.getAttribute('data-error-code')).toBe('unsupported_feature')
  const startBtn = [...document.querySelectorAll('button')].find(b => b.textContent === '开始生成') as HTMLButtonElement
  expect(startBtn.disabled).toBe(true)
  expect(runs).toBe(0)
})

test('DesignAgentPanel mounts DesignImageAssistant from toolbar and rejects MP4 video reference fail-closed', async () => {
  const editor = new Editor(blank('Agent Mount & Video Scope'))
  editors.push(editor)
  const desktop = {
    version: 1,
    renderPolicy: { cpuOnly: true },
    designAgent: {
      async status() {
        return {
          status: 'ok' as const,
          mode: 'local' as const,
          label: '本机模式',
          providers: [{ id: 'local', name: '本机模式', kind: 'local', model: '本机规则', base_url: '', active: true, has_secret: false }],
        }
      },
      async turn() { return { status: 'ok' as const, turn: {} } },
      async upsert() { return { status: 'ok' as const } },
      async activate() { return { status: 'ok' as const } },
      async remove() { return { status: 'ok' as const } },
      async cancel() { return { status: 'ok' as const } },
    },
    designAi: {
      async status() { return { status: 'ok' as const, configured: false, busy: false, maxVariants: 4 } },
      async configure() { return { status: 'ok' as const, configured: true, busy: false, maxVariants: 4 } },
      async run() { return { status: 'ok' as const, result: makeVariant(0) } },
      async cancel() { return { status: 'ok' as const } },
    },
  } as unknown as DesktopBridge
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: desktop })

  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<DesignAgentPanel editor={editor} desktop={desktop} onClose={() => {}} />)
  })
  await flush()

  // Attaching an MP4 video triggers structured unsupported_feature diagnostic instead of silent ignore.
  const fileInput = document.querySelector<HTMLInputElement>('input[type="file"][accept*="image/png"]')!
  const mp4 = new File([new Uint8Array([0, 0, 0, 24])], 'reference.mp4', { type: 'video/mp4' })
  Object.defineProperty(fileInput, 'files', { configurable: true, value: [mp4] })
  await act(async () => {
    fileInput.dispatchEvent(new Event('change', { bubbles: true }))
  })
  const videoAlert = document.querySelector<HTMLElement>('[data-unsupported-feature="ai_video_reference"]')!
  expect(videoAlert).not.toBeNull()
  expect(videoAlert.getAttribute('role')).toBe('alert')
  expect(videoAlert.getAttribute('data-error-code')).toBe('unsupported_feature')
  expect(document.querySelectorAll('.nomi-attach-item')).toHaveLength(0)

  // Oversized image attachments are rejected before FileReader reads them.
  const oversized = new File(['x'], 'huge.png', { type: 'image/png' })
  Object.defineProperty(oversized, 'size', { value: 11 * 1024 * 1024 })
  Object.defineProperty(fileInput, 'files', { configurable: true, value: [oversized] })
  await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(document.querySelectorAll('.nomi-attach-item')).toHaveLength(0)
  expect(document.querySelector('.design-agent-failure')?.textContent).toContain('MiB')

  // Adding more than four images reports the excess instead of silently dropping old ones.
  const small = Array.from({ length: 5 }, (_, index) => new File(['x'], `img-${index}.png`, { type: 'image/png' }))
  Object.defineProperty(fileInput, 'files', { configurable: true, value: small })
  const read = vi.spyOn(FileReader.prototype, 'readAsDataURL')
  await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })) })
  const readers = read.mock.contexts as FileReader[]
  expect(readers).toHaveLength(4)
  await act(async () => {
    await Promise.all(readers.map(reader => reader.readyState === FileReader.LOADING
      ? new Promise<void>(resolve => reader.addEventListener('loadend', () => resolve(), { once: true }))
      : Promise.resolve()))
  })
  read.mockRestore()
  expect(document.querySelectorAll('.nomi-attach-item')).toHaveLength(4)
  expect(document.querySelector('.design-agent-failure')?.textContent).toContain('最多可附带 4')

  // Clicking the Image AI button mounts DesignImageAssistant directly in the settings modal.
  const openImageBtn = document.querySelector<HTMLButtonElement>('button[aria-label="打开图像生成助手"]')!
  await act(async () => openImageBtn.click())
  await flush()
  expect(document.querySelector('.design-ai-image-panel')).not.toBeNull()
  expect(document.querySelector('button[role="combobox"][aria-label="生成张数"]')).not.toBeNull()
})

test('DesignMcpBridge supports multi-image design_image_generate atomically and rejects unsupported features fail-closed', async () => {
  const editor = new Editor(blank('MCP Image Bridge'))
  editors.push(editor)
  const calls: DesignAiRequest[] = []
  const desktop = {
    version: 1,
    renderPolicy: { cpuOnly: true },
    designAi: {
      async status() { return { status: 'ok' as const, configured: true, busy: false, maxVariants: 4 } },
      async configure() { return { status: 'ok' as const, configured: true, busy: false, maxVariants: 4 } },
      async run(req: DesignAiRequest) {
        calls.push(req)
        const count = req.count ?? 1
        const variants = Array.from({ length: count }, (_, idx) => makeVariant(idx, 100, 80))
        return { status: 'ok' as const, result: { ...variants[0], variants } }
      },
      async cancel() { return { status: 'ok' as const } },
    },
  } as unknown as DesktopBridge

  const bridge = new DesignMcpBridge(editor, desktop)
  const gate = new DesignToolGate()
  gate.unlockGroup('image')

  // Invalid count and bad size fail closed with zero bridge calls.
  const badCount = await bridge.executeTool('design_image_generate', { prompt: 'poster', count: 5 }, gate)
  expect(badCount.ok).toBe(false)
  expect(JSON.parse(badCount.output)).toMatchObject({ ok: false, error: { code: 'DESIGN_AI_INVALID' } })

  const badSize = await bridge.executeTool('design_image_generate', { prompt: 'poster', size: '1024x1024' }, gate)
  expect(badSize.ok).toBe(false)
  expect(JSON.parse(badSize.output)).toMatchObject({ ok: false, error: { code: 'DESIGN_AI_INVALID' } })

  // Video reference and object-select local inpaint fail closed with structured unsupported_feature.
  const videoRes = await bridge.executeTool('design_image_generate', { prompt: 'poster', video: 'clip.mp4' }, gate)
  expect(videoRes.ok).toBe(false)
  expect(JSON.parse(videoRes.output)).toMatchObject({
    ok: false,
    error: { code: 'unsupported_feature', feature: 'ai_video_reference' },
  })

  const maskRes = await bridge.executeTool('design_image_generate', { prompt: 'replace mug', mask: 'data:image/png;base64,AAAA' }, gate)
  expect(maskRes.ok).toBe(false)
  expect(JSON.parse(maskRes.output)).toMatchObject({
    ok: false,
    error: { code: 'unsupported_feature', feature: 'ai_object_select_inpaint' },
  })

  const objectEditRes = await bridge.executeTool('design_image_object_edit', { prompt: 'replace mug' }, gate)
  expect(objectEditRes.ok).toBe(false)
  expect(JSON.parse(objectEditRes.output)).toMatchObject({
    ok: false,
    error: { code: 'unsupported_feature', feature: 'ai_object_select_inpaint' },
  })

  // Unsupported document branching/merge fails closed with structured unsupported_feature.
  const branchRes = await bridge.executeTool('design_branch_merge', { sourceBranch: 'feat' }, gate)
  expect(branchRes.ok).toBe(false)
  expect(JSON.parse(branchRes.output)).toMatchObject({
    ok: false,
    error: { code: 'unsupported_feature', feature: 'document_branching_merge' },
  })
  expect(calls).toHaveLength(0)

  // Valid multi-image generation (count: 3) commits all 3 frames in one atomic undo step with no base64 leaked.
  const okRes = await bridge.executeTool('design_image_generate', { prompt: 'minimal poster', count: 3, size: '1.5K', model: 'flash' }, gate)
  expect(okRes.ok).toBe(true)
  expect(okRes.mutated).toBe(true)
  expect(calls).toHaveLength(1)
  expect(calls[0]).toMatchObject({ mode: 'generate', count: 3, size: '1.5K', model: 'flash' })
  expect(okRes.output).not.toContain('data:image/png;base64,')
  const parsed = JSON.parse(okRes.output)
  expect(parsed.variantCount).toBe(3)
  expect(parsed.frameIds).toHaveLength(3)
  expect(editor.state.doc.pages[0].children).toHaveLength(3)

  editor.undo()
  expect(editor.state.doc.pages[0].children).toHaveLength(0)
})

test('issue #4489: WebP layers enable local expand but keep host PNG/JPEG-only edit, split, and cutout disabled', async () => {
  const editor = new Editor(blank('WebP Assistant QA'))
  editors.push(editor)
  const image = node('rectangle', 10, 10, 120, 90)
  image.name = 'WebP Layer'
  image.fills = [{ ...image.fills[0], kind: 'image', image: 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=', fit: 'cover' }]
  editor.change('add webp', draft => {
    draft.nodes[image.id] = image
    draft.pages[0].children.push(image.id)
  })
  editor.select([image.id])
  const bridge: DesignAiBridge = {
    async status() { return { status: 'ok', configured: true, busy: false, maxVariants: 4, localRemoveBackground: true } },
    async configure() { return { status: 'ok', configured: true, busy: false, maxVariants: 4 } },
    async run() { return { status: 'cancelled' } },
    async cancel() { return { status: 'ok' } },
  }
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<DesignImageAssistant editor={editor} bridge={bridge} />) })
  await flush()

  await chooseAppSelect('操作', 'edit')
  expect(([...document.querySelectorAll('button')].find(b => b.textContent === '开始生成') as HTMLButtonElement).disabled).toBe(true)
  await chooseAppSelect('操作', 'decompose')
  expect(([...document.querySelectorAll('button')].find(b => b.textContent === '开始分层') as HTMLButtonElement).disabled).toBe(true)
  await chooseAppSelect('操作', 'remove-background')
  expect(document.querySelector<HTMLButtonElement>('[data-local-action="remove-background"]')!.disabled).toBe(true)
  expect(document.querySelector('[data-local-op="expand"]')).toBeNull()
  await chooseAppSelect('操作', 'expand')
  expect(document.querySelector('[data-local-op="expand"]')).not.toBeNull()
  const submit = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '提交扩图')!
  expect(submit.disabled).toBe(false)
})

test('issue #4489: locked PNG layers do not report ready local operations or render controls', async () => {
  const editor = new Editor(blank('Locked Assistant QA'))
  editors.push(editor)
  const image = node('rectangle', 10, 10, 120, 90)
  image.name = 'Locked PNG'
  image.locked = true
  image.fills = [{ ...image.fills[0], kind: 'image', image: makePngDataUrl(16, 16), fit: 'cover' }]
  editor.change('add locked png', draft => {
    draft.nodes[image.id] = image
    draft.pages[0].children.push(image.id)
  })
  editor.select([image.id])
  const bridge: DesignAiBridge = {
    async status() { return { status: 'ok', configured: true, busy: false, maxVariants: 4, localRemoveBackground: true } },
    async configure() { return { status: 'ok', configured: true, busy: false, maxVariants: 4 } },
    async run() { return { status: 'cancelled' } },
    async cancel() { return { status: 'ok' } },
  }
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<DesignImageAssistant editor={editor} bridge={bridge} />) })
  await flush()

  await chooseAppSelect('操作', 'expand')
  expect(document.querySelector('[data-local-op="expand"]')).toBeNull()
  const panelText = document.querySelector('.design-ai-image-panel')!.textContent || ''
  expect(panelText).toContain('先关闭面板')
  expect(panelText).not.toContain('本机操作：不调用图片生成服务')
  await chooseAppSelect('操作', 'vectorize')
  expect(document.querySelector('[data-local-op="vectorize"]')).toBeNull()
  await chooseAppSelect('操作', 'remove-background')
  expect(document.querySelector<HTMLButtonElement>('[data-local-action="remove-background"]')!.disabled).toBe(true)
  expect(document.querySelector('.design-ai-image-panel')!.textContent).not.toContain('已就绪')
  await chooseAppSelect('操作', 'edit')
  expect(([...document.querySelectorAll('button')].find(b => b.textContent === '开始生成') as HTMLButtonElement).disabled).toBe(true)
})
