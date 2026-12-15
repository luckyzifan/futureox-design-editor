// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from '../engine'
import { blank, node, paint, uid, type DesignDocument } from '../model'
import type { DesktopBridge } from '../desktop'
import DesignAgentPanel from './DesignAgentPanel'
import { DesignAgentDock } from './DesignAgentDock'
import { getAgentDock, openAgentDock, resetAgentDockForTests, setAgentDockOpen } from './design-agent-dock'
import { listenForAgentTargets } from './agent-target-listener'
import { AGENT_TARGET_EVENT } from './target-event'
import { dispatchEditorShortcut } from '../editor-shortcuts'
import { DesignImageAssistant } from './DesignImageAssistant'
import { requestImageAssistant, resetImageAssistantRequestForTests } from './image-assistant-session'
import { commandSearchEntries } from '../command-search'

let root: Root | undefined
const editors: Editor[] = []

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  window.localStorage.clear()
  Element.prototype.scrollTo = () => {}
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
})
afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  document.body.innerHTML = ''
  resetAgentDockForTests()
  resetImageAssistantRequestForTests()
  editors.splice(0).forEach(editor => editor.dispose())
  vi.unstubAllGlobals()
})

type TurnBody = Record<string, unknown>
function host(turn: (body: TurnBody) => Promise<unknown> | unknown, cancel: (sessionId: string) => void = () => {}) {
  return {
    designAgent: {
      async status() {
        return {
          status: 'ok' as const,
          providers: [{ id: 'local', name: '本机模式', kind: 'local', model: '本机规则', base_url: '', active: true, has_secret: false }],
        }
      },
      async turn(body: unknown) { return { status: 'ok' as const, turn: await turn(body as TurnBody) } },
      async upsert() { return { status: 'ok' as const } },
      async activate() { return { status: 'ok' as const } },
      async remove() { return { status: 'ok' as const } },
      async cancel(body: { sessionId: string }) { cancel(body.sessionId); return { status: 'ok' as const } },
    },
  } as unknown as DesktopBridge
}

function replyTurn(body: TurnBody, text?: string) {
  const message = text ?? String(body.message ?? '')
  const context = body.context as { target_page_id?: string }
  return {
    sessionId: body.session_id,
    skills: ['critique'],
    assistant: 'local-rules',
    summary: message,
    mutationId: `mutation-${crypto.randomUUID()}`,
    targetPageId: context.target_page_id,
    operations: [],
    items: [
      { type: 'UserMessage', id: `user-${crypto.randomUUID()}`, text: message },
      { type: 'AgentMessage', id: `agent-${crypto.randomUUID()}`, text: `回复：${message}`, phase: 'Final' },
    ],
  }
}

async function typeInto(value: string) {
  const field = document.querySelector('textarea[aria-label="设计对话"]') as HTMLTextAreaElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  return field
}

async function click(label: string) {
  const button = [...document.querySelectorAll('button')].find(item => item.textContent === label) as HTMLButtonElement | undefined
  expect(button, `button ${label}`).toBeTruthy()
  await act(async () => { button!.click() })
}

async function submit(text: string) {
  await typeInto(text)
  await click('发送')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

function frameDoc(name = 'QA'): { doc: DesignDocument; frameId: string; editor: Editor } {
  const doc = blank(name)
  doc.pages[0].name = 'Overview'
  const secondary = { id: uid(), name: 'Secondary', children: [] as string[], background: '#ffffff' }
  doc.pages.push(secondary)
  const frame = node('frame', 0, 0, 160, 100)
  frame.name = 'Alpha QA'
  frame.fills = [{ ...paint('#299BC0'), opacity: 1 }]
  doc.nodes[frame.id] = frame
  doc.pages[0].children.push(frame.id)
  const editor = new Editor(doc)
  editors.push(editor)
  return { doc, frameId: frame.id, editor }
}

function mount(children: ReactNode) {
  const element = document.createElement('div')
  document.body.append(element)
  root = createRoot(element)
  return act(async () => { root!.render(children) })
}

const dock = () => document.getElementById('design-agent-dock')!

test('#2566 ⌘↵ opens the assistant with the current page and never adds undo history', async () => {
  const { editor, frameId } = frameDoc()
  editor.select([frameId])
  const canvas = document.createElement('div')
  canvas.tabIndex = 0
  canvas.dataset.testid = 'canvas'
  document.body.append(canvas)
  canvas.focus()
  const preventDefault = vi.fn()
  const opened = await dispatchEditorShortcut(editor, {
    key: 'Enter', code: 'Enter', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false,
    repeat: false, isComposing: false, defaultPrevented: false, target: canvas, preventDefault,
  }, { profile: 'figma-like', platform: 'mac', uiMode: 'figma' })
  expect(opened).toBe(true)
  expect(preventDefault).toHaveBeenCalled()
  expect(getAgentDock().open).toBe(true)
  expect(getAgentDock().initial?.pageId).toBe(editor.state.page)
  expect(editor.canUndo).toBe(false)

  await mount(<DesignAgentDock editor={editor} />)
  expect(document.querySelector('.design-agent-context')?.textContent).toContain('Alpha QA')
  const field = document.querySelector('textarea[aria-label="设计对话"]') as HTMLTextAreaElement
  field.focus()
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await Promise.resolve()
  })
  expect(getAgentDock().open).toBe(false)
  expect(document.activeElement).toBe(canvas)
  expect(editor.canUndo).toBe(false)
})

test('#2568 a second file never shows the first file chat and keeps its own history', async () => {
  const { editor } = frameDoc('文件 A')
  const aDoc = editor.state.doc
  const aDocId = aDoc.id
  const desktop = host(body => replyTurn(body))
  await mount(<DesignAgentPanel editor={editor} desktop={desktop} onClose={() => {}} />)
  await submit('A 文件的问题')
  expect(document.body.textContent).toContain('回复：A 文件的问题')

  const b = blank('文件 B')
  b.pages[0].name = 'Review'
  await act(async () => { editor.load(b) })
  expect(editor.state.doc.id).not.toBe(aDocId)
  expect(document.querySelectorAll('.design-agent-row')).toHaveLength(0)
  expect(document.body.textContent).not.toContain('A 文件的问题')
  await submit('B 文件的问题')
  expect(document.body.textContent).toContain('回复：B 文件的问题')
  // The history bar now exposes even a single retained chat; B must show only
  // its own conversation, never A's transcript.
  expect([...document.querySelectorAll('.nomi-session-tab')].map(tab => tab.textContent)).toEqual(['B 文件的问题'])

  await act(async () => { editor.load(aDoc) })
  expect(editor.state.doc.id).toBe(aDocId)
  expect(document.body.textContent).toContain('回复：A 文件的问题')
  expect(document.body.textContent).not.toContain('B 文件的问题')
  await act(async () => { editor.load(b) })
  expect(document.body.textContent).toContain('回复：B 文件的问题')
  expect(document.body.textContent).not.toContain('A 文件的问题')
})

test('#2589 a page-AI entry keeps unsent drafts per page and only prefills an empty composer', async () => {
  const { editor } = frameDoc()
  const desktop = host(body => replyTurn(body))
  await mount(<DesignAgentDock editor={editor} desktop={desktop} />)
  await act(async () => { openAgentDock({ pageId: editor.state.page, send: false }) })
  const field = await typeInto('先比较 Overview 的两种配色')
  expect(field.value).toBe('先比较 Overview 的两种配色')
  const firstPage = editor.state.page
  const secondPage = editor.state.doc.pages[1].id
  await act(async () => {
    editor.switchPage(secondPage)
    window.dispatchEvent(new CustomEvent(AGENT_TARGET_EVENT, {
      detail: { pageId: secondPage, previousPageId: firstPage, prompt: '细节调整：修改「Secondary」', send: false },
    }))
    await Promise.resolve()
  })
  expect((document.querySelector('textarea[aria-label="设计对话"]') as HTMLTextAreaElement).value).toBe('细节调整：修改「Secondary」')
  expect(editor.state.page).toBe(secondPage)
  await act(async () => {
    editor.switchPage(firstPage)
    window.dispatchEvent(new CustomEvent(AGENT_TARGET_EVENT, {
      detail: { pageId: firstPage, previousPageId: secondPage, prompt: '细节调整：修改「Overview」', send: false },
    }))
    await Promise.resolve()
  })
  expect((document.querySelector('textarea[aria-label="设计对话"]') as HTMLTextAreaElement).value).toBe('先比较 Overview 的两种配色')
  expect(editor.canUndo).toBe(false)
})

test('#2598 the first page-row click opens the dock before its lazy module is mounted', async () => {
  const { editor } = frameDoc()
  const remove = listenForAgentTargets(editor)
  await act(async () => {
    window.dispatchEvent(new CustomEvent(AGENT_TARGET_EVENT, {
      detail: { pageId: editor.state.page, prompt: '细节调整：修改「Overview」', send: false },
    }))
  })
  remove()
  expect(getAgentDock().open).toBe(true)
  expect(getAgentDock().initial?.pageId).toBe(editor.state.page)
  expect(editor.canUndo).toBe(false)
})

test('#2590 plan is read-only and ask requires an explicit confirmation before writing', async () => {
  const { editor, frameId } = frameDoc()
  editor.select([frameId])
  const color = () => editor.state.doc.nodes[frameId].fills[0].color
  const before = color()
  const desktop = host(body => {
    const context = body.context as { target_page_id?: string }
    return {
      ...replyTurn(body, String(body.message)),
      operations: [{ method: 'style.set', params: { ids: [frameId], fills: [{ ...paint('#D6452B'), opacity: 1 }] } }],
      targetPageId: context.target_page_id,
      summary: 'Alpha QA 填充改为 #D6452B',
    }
  })
  await mount(<DesignAgentPanel editor={editor} desktop={desktop} onClose={() => {}} />)
  const mode = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.nomi-composer-left button')]
    .find(button => button.textContent?.includes(label))!
  await act(async () => { mode('自动').click() })
  expect(mode('确认')).toBeTruthy()
  await act(async () => { mode('确认').click() })
  expect(mode('规划')).toBeTruthy()
  await submit('把 Alpha QA 的填充改成 #D6452B')
  expect(color()).toBe(before)
  expect(editor.canUndo).toBe(false)
  expect(document.body.textContent).toContain('规划模式（只读，画布没有写入）')

  // Ask mode: cancel first, then allow.
  await click('新对话')
  await act(async () => { mode('规划').click() })
  expect(mode('自动')).toBeTruthy()
  await act(async () => { mode('自动').click() })
  expect(mode('确认')).toBeTruthy()
  await typeInto('把 Alpha QA 的填充改成 #D6452B')
  await click('发送')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  const confirm = document.querySelector('.nomi-write-confirm')
  expect(confirm).not.toBeNull()
  expect(confirm!.textContent).toContain('Alpha QA')
  expect(confirm!.textContent).toContain('#D6452B')
  expect(color()).toBe(before)
  await click('取消，不写入')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(color()).toBe(before)
  expect(editor.canUndo).toBe(false)
  expect(document.body.textContent).toContain('已取消写入，画布保持不变。')

  await submit('把 Alpha QA 的填充改成 #D6452B')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  await click('允许并写入')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(color()).toBe('#D6452B')
  expect(editor.canUndo).toBe(true)
  editor.undo()
  expect(color()).toBe(before)
})

test('#2592 finished conversations in the same file remain available after New conversation and remount', async () => {
  const { editor } = frameDoc()
  const desktop = host(body => replyTurn(body))
  await mount(<DesignAgentPanel editor={editor} desktop={desktop} onClose={() => {}} />)
  await submit('会话 A：Alpha QA 当前填充色？')
  await click('新对话')
  expect(document.querySelectorAll('.design-agent-row')).toHaveLength(0)
  await submit('会话 B：Beta QA 当前填充色？')
  const tabs = [...document.querySelectorAll<HTMLButtonElement>('.nomi-session-tab')]
  expect(tabs.length).toBe(2)
  await act(async () => { tabs.find(tab => tab.textContent?.includes('会话 A'))!.click() })
  expect(document.body.textContent).toContain('回复：会话 A：Alpha QA 当前填充色？')
  expect(document.querySelector('.design-agent-log')!.textContent).not.toContain('会话 B：Beta QA')

  await act(async () => { root!.unmount() })
  root = undefined
  document.body.innerHTML = ''
  await mount(<DesignAgentPanel editor={editor} desktop={desktop} onClose={() => {}} />)
  expect(document.querySelectorAll('.nomi-session-tab')).toHaveLength(2)
  await act(async () => {
    ;[...document.querySelectorAll<HTMLButtonElement>('.nomi-session-tab')]
      .find(tab => tab.textContent?.includes('会话 A'))!.click()
  })
  expect(document.body.textContent).toContain('回复：会话 A：Alpha QA 当前填充色？')
})

test('#2593 edit-resend keeps both turns until submission and cancels losslessly with Escape', async () => {
  const { editor } = frameDoc()
  const desktop = host(body => replyTurn(body))
  await mount(<DesignAgentPanel editor={editor} desktop={desktop} onClose={() => {}} />)
  await submit('第一问')
  await submit('第二问')
  expect(document.querySelectorAll('.design-agent-row')).toHaveLength(4)
  const edit = document.querySelector<HTMLButtonElement>('button[aria-label="编辑重发"]')!
  await act(async () => { edit.click() })
  expect(document.querySelectorAll('.design-agent-row')).toHaveLength(4)
  expect(document.querySelector('.nomi-edit-banner')).not.toBeNull()
  let field = document.querySelector('textarea[aria-label="设计对话"]') as HTMLTextAreaElement
  expect(field.value).toBe('第一问')
  expect(document.activeElement).toBe(field)
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await Promise.resolve()
  })
  expect(document.querySelectorAll('.design-agent-row')).toHaveLength(4)
  expect(document.querySelector('.nomi-edit-banner')).toBeNull()
  field = document.querySelector('textarea[aria-label="设计对话"]') as HTMLTextAreaElement
  expect(field.value).toBe('')
  expect(document.body.textContent).toContain('第二问')

  await act(async () => {
    document.querySelector<HTMLButtonElement>('button[aria-label="编辑重发"]')!.click()
    await Promise.resolve()
  })
  await submit('第一问（改写）')
  expect(document.querySelectorAll('.design-agent-row')).toHaveLength(2)
  expect(document.body.textContent).toContain('回复：第一问（改写）')
  expect(document.body.textContent).not.toContain('第二问')
})

test('#2596 pop-out and dock keep the same mounted chat and unsent draft', async () => {
  const { editor } = frameDoc()
  await mount(<DesignAgentDock editor={editor} />)
  await act(async () => { openAgentDock({ pageId: editor.state.page, send: false }) })
  await typeInto('未发送的弹出草稿')
  const popout = document.querySelector<HTMLButtonElement>('button[aria-label="将设计助手弹出为浮动窗口"]')!
  await act(async () => { popout.click(); await Promise.resolve() })
  expect(dock().classList.contains('is-floating')).toBe(true)
  expect(dock().style.left).not.toBe('')
  expect((document.querySelector('textarea[aria-label="设计对话"]') as HTMLTextAreaElement).value).toBe('未发送的弹出草稿')
  await act(async () => {
    document.querySelector<HTMLButtonElement>('button[aria-label="将设计助手停靠回侧栏"]')!.click()
    await Promise.resolve()
  })
  expect(dock().classList.contains('is-floating')).toBe(false)
  expect((document.querySelector('textarea[aria-label="设计对话"]') as HTMLTextAreaElement).value).toBe('未发送的弹出草稿')
  expect(editor.canUndo).toBe(false)
})

test('#2591 screenshot tool captures through the shared exporter instead of an unknown backend tool', async () => {
  const { editor, frameId } = frameDoc()
  const calls: Array<Record<string, unknown>> = []
  const preview = async (_doc: unknown, options: Record<string, unknown>) => {
    calls.push(options)
    return { mimeType: 'image/png', dataUrl: 'data:image/png;base64,AAAA', width: 160, height: 100 }
  }
  const { DesignMcpBridge, DesignToolGate } = await import('./mcp-tool-bridge')
  const bridge = new DesignMcpBridge(editor, null, preview as never)
  const gate = new DesignToolGate()
  editor.select([frameId])
  const selected = await bridge.executeTool('get_screenshot', { scale: 1 }, gate)
  expect(selected.ok).toBe(true)
  expect(selected.images?.[0].data).toMatch(/^data:image\/png;base64,/)
  expect(calls[0]).toMatchObject({ pageId: editor.state.page, nodeIds: [frameId], format: 'png' })
  editor.select([])
  await bridge.executeTool('get_screenshot', {}, gate)
  expect(calls[1]).toMatchObject({ pageId: editor.state.page, format: 'png' })
  expect(calls[1].nodeIds).toBeUndefined()

  const failing = new DesignMcpBridge(editor, null, (async () => { throw new Error('renderer_unavailable') }) as never)
  const failed = await failing.executeTool('get_screenshot', {}, gate)
  expect(failed.ok).toBe(false)
  expect(failed.error).toContain('截图渲染失败')
  expect(failed.error).not.toContain('Unknown design tool')
})

test('#2597 image expand and vectorize entries open the local image operations', async () => {
  const doc = blank('Image operations')
  const image = node('rectangle', 10, 10, 160, 100)
  image.name = 'Traced poster'
  image.fills = [{ ...paint('#ffffff'), kind: 'image', image: 'data:image/png;base64,AAAA', fit: 'cover' }]
  doc.nodes[image.id] = image
  doc.pages[0].children = [image.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([image.id])
  const entries = commandSearchEntries(editor, { profile: 'figma-like', platform: 'mac', uiMode: 'figma' }, 'zh-CN')
  const expand = entries.find(entry => entry.id === 'image-expand')
  const vectorize = entries.find(entry => entry.id === 'image-vectorize')
  expect(expand?.disabled).toBe(false)
  expect(vectorize?.disabled).toBe(false)
  expect(expand?.label).toContain('扩图')
  expect(vectorize?.label).toContain('矢量')

  await mount(<DesignImageAssistant editor={editor} />)
  await act(async () => { requestImageAssistant(editor, 'vectorize') })
  expect(document.querySelector('button[role="combobox"][aria-label="操作"] .app-select-label')!.textContent).toBe('位图转可编辑矢量（本机）')
  expect(document.body.textContent).toContain('位图转可编辑矢量')
  await act(async () => { requestImageAssistant(editor, 'expand') })
  expect(document.querySelector('button[role="combobox"][aria-label="操作"] .app-select-label')!.textContent).toBe('按比例扩图（本机）')
  expect(document.body.textContent).toContain('扩展后')
})
