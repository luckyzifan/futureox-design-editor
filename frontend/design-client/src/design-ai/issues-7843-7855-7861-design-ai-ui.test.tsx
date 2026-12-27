// @vitest-environment jsdom
// Focused jsdom/React regression suite for Design-AI UI issues #7843, #7855, and #7861.
// Covers PermissionCard / AiCheckpointViews / ToolTimeline / MarkdownView (#7843),
// MakeKitsSection / LocalCodebaseVisualEditor (#7855), and DesignImageAssistant /
// image-ai-actions / import-layers / image-operations / usePromptAttachments (#7861).
// No real-GPU Electron acceptance claim.
import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from '../engine'
import { blank, node, paint, uid } from '../model'
import { emptySystem } from '../design-system'
import type { DesktopBridge } from '../desktop'
import { interfacePreference } from '../interface-preference'
import { resetFigmaDevMode } from '../figma-dev-mode'
import { saveCodeConnectMapping } from '../code-connect'
import { PermissionCard } from './PermissionCard'
import { AiCheckpointCard, AiCheckpointThumbnail } from './AiCheckpointViews'
import type { AiCheckpoint } from './ai-checkpoints'
import { ReasoningBlock, ToolTimeline } from './ToolTimeline'
import type { AgentToolRecord } from './agent-loop'
import { MarkdownView, tokenizeInlineMarkdown } from './MarkdownView'
import { MakeKitsSection } from './MakeKitsSection'
import { LocalCodebaseVisualEditor } from './LocalCodebaseVisualEditor'
import { addDesignKnowledge } from './local-ai-store'
import { makeKitStorageKey } from './make-kits-store'
import { DesignImageAssistant } from './DesignImageAssistant'
import {
  ImageAiQuickActions,
  imageAiMenuReason,
  imageAiReason,
  runDesignImageAi,
  runDesignImageIsolate,
} from './image-ai-actions'
import { captureDesignAiOwner, selectedDesignAiImage } from './import-layers'
import {
  commitExpandedImage,
  commitExpandedImageContent,
  selectedImageNode,
} from './image-operations'
import type { DesignAiBridge, DesignAiRequest } from './types'
import { usePromptAttachments, type PromptAttachmentsController } from './usePromptAttachments'
import { MAX_PROMPT_ATTACHMENTS, type PromptAttachment } from './prompt-attachments'

let root: Root | undefined
const editors: Editor[] = []

function makePngDataUrl(width: number, height: number): string {
  const bytes = new Uint8Array(33)
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0)
  bytes[11] = 13
  bytes.set([73, 72, 68, 82], 12)
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width, false)
  view.setUint32(20, height, false)
  bytes[24] = 8
  bytes[25] = 6
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i])
  return `data:image/png;base64,${btoa(binary)}`
}

function setFieldValue(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(field, value)
  field.dispatchEvent(new Event('input', { bubbles: true }))
  field.dispatchEvent(new Event('change', { bubbles: true }))
}

async function mount(element: React.ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root?.render(element) })
  return host
}

async function flush(ms = 20) {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.scrollTo = () => {}
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as typeof ResizeObserver
  }
  window.localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  resetFigmaDevMode()
})

afterEach(async () => {
  vi.useRealTimers()
  if (root) await act(async () => root?.unmount())
  root = undefined
  document.body.innerHTML = ''
  Reflect.deleteProperty(window, 'coreDesktop')
  window.localStorage.clear()
  resetFigmaDevMode()
  interfacePreference.reset()
  editors.splice(0).forEach(editor => editor.dispose())
  vi.restoreAllMocks()
})

describe('issue #7843: PermissionCard, AiCheckpointViews, ToolTimeline, MarkdownView', () => {
  test('PermissionCard enforces single decision, denies expired prompts fail-closed, never resets timeout on parent callback churn, and handles circular/BigInt arguments', async () => {
    vi.useFakeTimers()
    const now = Date.now()
    const circular: Record<string, unknown> = { count: 42n }
    circular.self = circular

    // 1. Circular + BigInt arguments render without throwing, and double-click decides only once.
    const decisions1: string[] = []
    await mount(
      <PermissionCard
        prompt={{
          id: 'perm-1',
          toolName: 'design_batch_apply',
          server: 'local',
          reason: 'Apply edits',
          arguments: circular,
          expiresAt: now + 5000,
        }}
        onDecide={decision => decisions1.push(decision)}
      />,
    )
    expect(document.querySelector('.nomi-perm-summary')?.textContent).toContain('[Circular]')
    expect(document.querySelector('.nomi-perm-summary')?.textContent).toContain('42')
    const allowBtn = document.querySelector<HTMLButtonElement>('.nomi-perm-allow')
    await act(async () => {
      allowBtn?.click()
      allowBtn?.click()
    })
    expect(decisions1).toEqual(['allow'])

    // 2. Expired prompt immediately auto-denies and clicking Allow never grants 'allow'.
    const decisions2: string[] = []
    await act(async () => {
      root?.render(
        <PermissionCard
          prompt={{
            id: 'perm-expired',
            toolName: 'design_batch_apply',
            server: 'local',
            reason: 'Expired write',
            arguments: {},
            expiresAt: Date.now() - 100,
          }}
          onDecide={decision => decisions2.push(decision)}
        />,
      )
    })
    await act(async () => { document.querySelector<HTMLButtonElement>('.nomi-perm-allow')?.click() })
    expect(decisions2).toEqual(['deny'])

    // 3. Frequent parent re-renders with fresh inline onDecide callbacks still auto-deny on schedule.
    const decisions3: string[] = []
    const expiresAt = Date.now() + 1000
    for (let round = 0; round < 6; round += 1) {
      await act(async () => {
        root?.render(
          <PermissionCard
            prompt={{
              id: 'perm-timeout',
              toolName: 'design_batch_apply',
              server: 'local',
              reason: 'Timed write',
              arguments: {},
              expiresAt,
            }}
            onDecide={decision => decisions3.push(decision)}
          />,
        )
      })
      await act(async () => { vi.advanceTimersByTime(300) })
    }
    expect(decisions3).toEqual(['deny'])
  })

  test('AiCheckpointCard subscribes reactively to editor.readOnly and protected pages, guards unmount, and Thumbnail guards zero bounds', async () => {
    const doc = blank('Checkpoint QA')
    doc.schemaVersion = 42
    const libPageId = uid()
    doc.pages.push({ id: libPageId, name: 'External Library', children: [], background: '#ffffff' })
    doc.designSystem = {
      ...emptySystem(),
      libraries: {
        extLib: {
          name: 'External Library',
          version: 1,
          digest: 'lib-digest',
          componentIds: [],
          nodeMap: {},
          pageId: libPageId,
        },
      },
    }
    const editor = new Editor(doc)
    editors.push(editor)

    const checkpoint: AiCheckpoint = {
      id: 'chk-1',
      documentId: doc.id,
      sessionId: 's1',
      turnId: 't1',
      prompt: 'Polish hero',
      createdAt: Date.now(),
      favorite: false,
      summary: { added: 0, modified: 1, deleted: 0, total: 1 },
      changes: [],
      preview: [{ nodeId: 'n1', name: 'Zero', nodeKind: 'rectangle', changeType: 'modified', x: 0, y: 0, width: 0, height: 0, fill: '#ff0000' }],
    }

    // Zero-size thumbnail renders valid finite SVG coordinates.
    await mount(<AiCheckpointThumbnail checkpoint={checkpoint} />)
    const thumbRects = [...document.querySelectorAll('svg.nomi-checkpoint-thumb rect')]
    expect(thumbRects.every(rect => !String(rect.getAttribute('width')).includes('NaN'))).toBe(true)

    // Mounting card then enabling file-readonly disables the rollback button reactively.
    await act(async () => {
      root?.render(<AiCheckpointCard checkpoint={checkpoint} editor={editor} />)
    })
    const rollbackBtn = () => document.querySelector<HTMLButtonElement>('[data-checkpoint-rollback-btn]')
    expect(rollbackBtn()?.disabled).toBe(false)

    await act(async () => { editor.setMutationRestriction('Read-only', 'file-readonly') })
    expect(rollbackBtn()?.disabled).toBe(true)

    // Clearing read-only and switching to protected external library page keeps rollback disabled.
    await act(async () => {
      editor.setMutationRestriction(undefined, 'file-readonly')
      editor.switchPage(libPageId)
    })
    expect(rollbackBtn()?.disabled).toBe(true)
  })

  test('ToolTimeline ReadGroup marks denied reads as error and localizes External MCP and ReasoningBlock characters in en', async () => {
    const tools: AgentToolRecord[] = [
      { id: 't1', name: 'get_selection', server: 'local', arguments: {}, readOnly: true, status: 'completed', startedAt: 1, durationMs: 10 },
      { id: 't2', name: 'mcp__acme__fetch_tokens', server: 'acme', arguments: {}, readOnly: true, status: 'denied', startedAt: 2, durationMs: 5 },
    ]

    await mount(
      <>
        <ToolTimeline tools={tools} locale="en" />
        <ReasoningBlock text="Checking design tokens" locale="en" />
      </>,
    )

    const group = document.querySelector<HTMLElement>('.nomi-tool-group')
    expect(group?.dataset.status).toBe('error')
    await act(async () => { group?.querySelector<HTMLButtonElement>('.nomi-tool-head')?.click() })
    expect(document.body.textContent).toContain('External MCP')
    expect(document.body.textContent).toContain('22 characters')
    expect(document.body.textContent || '').not.toMatch(/[\u4e00-\u9fff]/)
  })

  test('MarkdownView parses bold spans containing single asterisks and cleans up CodeBlock copy timer on unmount', async () => {
    expect(tokenizeInlineMarkdown('**2 * 3 = 6**')).toEqual([{ kind: 'bold', value: '2 * 3 = 6' }])
    expect(tokenizeInlineMarkdown('**foo*bar** and *ital*')).toEqual([
      { kind: 'bold', value: 'foo*bar' },
      ' and ',
      { kind: 'italic', value: 'ital' },
    ])

    vi.useFakeTimers()
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    await mount(<MarkdownView text={'```ts\nconst x = 1\n```'} locale="en" />)
    const copyBtn = document.querySelector<HTMLButtonElement>('.nomi-md-copy')
    await act(async () => { copyBtn?.click() })
    await act(async () => { await Promise.resolve() })
    expect(copyBtn?.textContent).toContain('Copied')

    // Unmounting before the 1500ms timer fires cleans up without warning or error.
    await act(async () => { root?.unmount() })
    root = undefined
    await act(async () => { vi.advanceTimersByTime(2000) })
  })
})

describe('issue #7855: MakeKitsSection and LocalCodebaseVisualEditor', () => {
  test('MakeKitsSection resets codebase after saveKit, isolates knowledge docs & locks import, requires delete confirmation, and reports HostFileInput pick errors', async () => {
    const doc = blank('MakeKits #7855')
    const editor = new Editor(doc)
    editors.push(editor)

    await addDesignKnowledge({ title: 'Button Tokens', content: '# Button Tokens\nPrimary radius is 12px for buttons.' }, null)
    await addDesignKnowledge({ title: 'Button Typography', content: '# Button Typography\nUnrelated typography body for another doc.' }, null)

    const notices: Array<{ tone: 'status' | 'error'; text: string }> = []
    const closedHandles: string[] = []
    const desktop = {
      version: 1,
      pickFiles: async () => ({ status: 'error' as const, message: 'Host picker denied' }),
      localCodebase: {
        open: async () => ({
          status: 'ok' as const,
          handle: 'handle-a',
          rootName: 'repo-a',
          truncated: false,
          files: [
            { fileId: 'f1', path: 'package.json', content: JSON.stringify({ name: '@acme/repo-a', version: '1.0.0' }) },
            { fileId: 'f2', path: 'src/theme.css', content: ':root { --color-primary: #C45425; }' },
          ],
        }),
        write: async () => ({ status: 'ok' as const, fileId: 'f2', bytes: 10 }),
        close: async (req: { handle: string }) => { closedHandles.push(req.handle); return { status: 'ok' as const } },
      },
    } as unknown as DesktopBridge
    Object.defineProperty(window, 'coreDesktop', { configurable: true, value: desktop })

    const host = await mount(<MakeKitsSection editor={editor} onNotify={(tone, text) => notices.push({ tone, text })} />)
    await flush()

    // 1. Load local codebase, save Kit 1 -> codebase state is cleared so Kit 2 is NOT polluted.
    const openCodeBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('选择本地代码目录'))
    await act(async () => { openCodeBtn?.click() })
    await flush(40)
    expect(host.querySelector('[data-testid="make-kit-codebase-summary"]')).not.toBeNull()

    const nameInput = host.querySelector<HTMLInputElement>('input[aria-label="套件名称"]')
    await act(async () => { setFieldValue(nameInput as HTMLInputElement, 'Kit One') })
    const saveKitBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent === '保存 Make Kit')
    await act(async () => { saveKitBtn?.click() })
    await flush(60)
    expect(host.querySelector('[data-testid="make-kit-codebase-summary"]')).toBeNull()
    expect(closedHandles).toEqual(['handle-a'])

    // Save Kit 2 without loading any codebase -> stored Kit 2 must have codebase === null.
    await act(async () => { setFieldValue(nameInput as HTMLInputElement, 'Kit Two') })
    await act(async () => { saveKitBtn?.click() })
    await flush(60)
    const stored = JSON.parse(window.localStorage.getItem(makeKitStorageKey()) || '[]') as Array<{ name: string; codebase: unknown }>
    expect(stored.find(kit => kit.name === 'Kit One')?.codebase).not.toBeNull()
    expect(stored.find(kit => kit.name === 'Kit Two')?.codebase).toBeNull()

    // 2. Knowledge import locks against double-click and isolates hits per docId.
    const kbBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('导入知识库启用规范'))
    await act(async () => {
      kbBtn?.click()
      kbBtn?.click()
    })
    await flush(60)
    expect(host.querySelectorAll('[data-testid="make-kit-spec-list"] li')).toHaveLength(2)

    // 3. Delete requires inline two-step confirmation (single click does not delete).
    const deleteBtn = host.querySelector<HTMLButtonElement>('button[aria-label="删除 Kit Two"]')
    await act(async () => { deleteBtn?.click() })
    expect(host.querySelectorAll('[data-testid="make-kit-row"]')).toHaveLength(2)
    expect(host.querySelector('[data-testid="make-kit-confirm-delete"]')).not.toBeNull()
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="make-kit-confirm-delete"]')?.click() })
    await flush(40)
    expect(host.querySelectorAll('[data-testid="make-kit-row"]')).toHaveLength(1)

    // 4. HostFileInput surfaces pick error via onPickError -> onNotify('error', ...).
    const importSpecBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('导入 .md / .txt'))
    await act(async () => { importSpecBtn?.click() })
    await flush(40)
    expect(notices.some(n => n.tone === 'error' && n.text.includes('Host picker denied'))).toBe(true)
  })

  test('LocalCodebaseVisualEditor locks concurrent disk writes, reports clipboard failure, and switches page + reveals canvas node', async () => {
    const doc = blank('Codebase Visual Editor #7855')
    const page2Id = uid()
    doc.pages.push({ id: page2Id, name: 'Components', children: [], background: '#ffffff' })
    const btnNode = node('frame', 200, 150, 120, 44)
    btnNode.name = 'PrimaryButton'
    btnNode.component = { variants: {}, properties: {} }
    doc.nodes[btnNode.id] = btnNode
    doc.pages[1].children = [btnNode.id]
    const editor = new Editor(doc)
    editors.push(editor)
    const revealSpy = vi.spyOn(editor, 'requestReveal')

    const savedMapping = saveCodeConnectMapping(doc, {
      nodeId: btnNode.id,
      label: 'React',
      componentName: 'Button',
      source: 'src/Button.tsx',
    })
    expect(savedMapping.ok).toBe(true)

    let resolveWrite: () => void = () => {}
    const writeSpy = vi.fn(() => new Promise<{ status: 'ok'; fileId: string; bytes: number }>(resolve => {
      resolveWrite = () => resolve({ status: 'ok', fileId: 'f2', bytes: 32 })
    }))
    const desktop = {
      version: 1,
      localCodebase: {
        open: async () => ({ status: 'cancelled' as const }),
        write: writeSpy,
        close: async () => ({ status: 'ok' as const }),
      },
      clipboard: {
        read: async () => ({ status: 'ok' as const }),
        write: async () => ({ status: 'error' as const, message: 'Clipboard denied' }),
      },
    } as unknown as DesktopBridge

    const baseline = [
      { fileId: 'f1', path: 'src/Button.tsx', content: 'export function Button() { return <button /> }' },
      { fileId: 'f2', path: 'src/theme.css', content: ':root { --color-primary: #C45425; }' },
    ]
    const dirty = [
      baseline[0],
      { fileId: 'f2', path: 'src/theme.css', content: ':root { --color-primary: #112233; }' },
    ]

    const host = await mount(
      <LocalCodebaseVisualEditor
        rootName="acme-ui"
        files={dirty}
        baselineFiles={baseline}
        hostHandle="h1"
        editor={editor}
        desktop={desktop}
        onFilesChange={() => {}}
      />,
    )
    await flush(30)

    // 1. Rapid double-click on Save triggers bridge.localCodebase.write only once.
    const saveBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('保存修改回本地文件'))
    await act(async () => {
      saveBtn?.click()
      saveBtn?.click()
    })
    expect(writeSpy).toHaveBeenCalledTimes(1)
    await act(async () => { resolveWrite() })
    await flush(20)

    // 2. Clipboard failure reports error instead of false "已复制源码".
    const copyBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('复制源码'))
    await act(async () => { copyBtn?.click() })
    await flush(20)
    const statusText = host.querySelector('[role="status"]')?.textContent || ''
    expect(statusText).toContain('Clipboard denied')
    expect(statusText).not.toContain('已复制源码')

    // 3. Locate on canvas switches page to page2, selects btnNode, and calls requestReveal.
    expect(editor.state.page).toBe(doc.pages[0].id)
    const locateBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('在画布中定位'))
    expect(locateBtn).toBeTruthy()
    await act(async () => { locateBtn?.click() })
    expect(editor.state.page).toBe(page2Id)
    expect(editor.state.selection).toEqual([btnNode.id])
    expect(revealSpy).toHaveBeenCalledWith([btnNode.id])
  })
})

describe('issue #7861: Image AI admission, image-operations hidden fills, DesignImageAssistant details/i18n, and usePromptAttachments', () => {
  test('read-only, protected page, and locked ancestors fail closed before calling bridge.run() or decoding pixels', async () => {
    const doc = blank('Image Admission #7861')
    const parentFrame = node('frame', 0, 0, 200, 200)
    parentFrame.locked = true
    const childImage = node('rectangle', 10, 10, 100, 80)
    childImage.fills = [{ ...paint('#ffffff'), kind: 'image', image: makePngDataUrl(64, 64), fit: 'cover' }]
    parentFrame.children = [childImage.id]
    doc.nodes[parentFrame.id] = parentFrame
    doc.nodes[childImage.id] = childImage
    doc.pages[0].children = [parentFrame.id]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([childImage.id])

    // Ancestor lock rejects both selectedDesignAiImage and selectedImageNode.
    expect(selectedDesignAiImage(editor)).toBeUndefined()
    expect(selectedImageNode(editor)).toBeUndefined()
    await expect(commitExpandedImageContent(editor, childImage, '1:1')).rejects.toThrow(/锁定/)

    // Unlock ancestor, then enable file-readonly -> imageAiReason, imageAiMenuReason, captureDesignAiOwner, runDesignImageAi, and runDesignImageIsolate all fail closed before bridge.run().
    editor.change('Unlock parent', draft => { draft.nodes[parentFrame.id].locked = false })
    editor.setMutationRestriction('Read-only file', 'file-readonly')

    const runSpy = vi.fn(async () => ({ status: 'ok' as const, result: { width: 64, height: 64, layers: [] } }))
    const bridge: DesignAiBridge = {
      async status() { return { status: 'ok', configured: true, busy: false, localRemoveBackground: true } },
      async configure() { return { status: 'ok', configured: true, busy: false } },
      run: runSpy,
      async cancel() { return { status: 'ok' } },
    }
    const desktop = { version: 1, designAi: bridge } as unknown as DesktopBridge
    Object.defineProperty(window, 'coreDesktop', { configurable: true, value: desktop })

    expect(imageAiReason(editor, 'en', desktop)).toBeTruthy()
    expect(imageAiMenuReason(editor, 'make-image', 'en', desktop)).toBeTruthy()
    expect(() => captureDesignAiOwner(editor)()).toThrow(/只读|Read-only/)
    await expect(runDesignImageAi(editor, 'remove-background', bridge)).rejects.toThrow()
    await expect(runDesignImageIsolate(editor, bridge)).rejects.toThrow()
    expect(runSpy).toHaveBeenCalledTimes(0)

    // ImageAiQuickActions disables all buttons in read-only mode.
    await mount(<ImageAiQuickActions editor={editor} />)
    await flush()
    expect(document.querySelector<HTMLButtonElement>('[data-image-ai="make-image"]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-image-ai="remove-background"]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-image-ai="boost-resolution"]')?.disabled).toBe(true)
  })

  test('commitExpandedImage preserves hidden image fills untouched while expanding the visible fill', () => {
    const doc = blank('Hidden Fill Expand #7861')
    const layer = node('rectangle', 0, 0, 160, 100)
    const visibleFill = { ...paint('#ffffff'), kind: 'image' as const, visible: true, image: makePngDataUrl(64, 40), fit: 'cover' as const }
    const hiddenFill = {
      ...paint('#000000'),
      kind: 'image' as const,
      visible: false,
      image: makePngDataUrl(64, 40),
      fit: 'stretch' as const,
      transform: [0.5, 0, 0, 0.5, 0.25, 0.25] as [number, number, number, number, number, number],
    }
    layer.fills = [visibleFill, hiddenFill]
    doc.nodes[layer.id] = layer
    doc.pages[0].children = [layer.id]
    const editor = new Editor(doc)
    editors.push(editor)

    commitExpandedImage(editor, layer, '16:9')
    const updated = editor.state.doc.nodes[layer.id]
    expect(updated.fills[0].fit).toBe('contain')
    expect(updated.fills[0].transform).toEqual([1, 0, 0, 1, 0, 0])
    expect(updated.fills[1].visible).toBe(false)
    expect(updated.fills[1].fit).toBe('stretch')
    expect(updated.fills[1].transform).toEqual([0.5, 0, 0, 0.5, 0.25, 0.25])
  })

  test('DesignImageAssistant keeps key <details> expanded across prompt typing re-renders, blocks read-only, and renders English interpolated status copy', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const doc = blank('Image Assistant #7861')
    const editor = new Editor(doc)
    editors.push(editor)

    const runCalls: DesignAiRequest[] = []
    const bridge: DesignAiBridge = {
      async status() { return { status: 'ok', configured: true, busy: false, maxVariants: 4, localRemoveBackground: true } },
      async configure() { return { status: 'ok', configured: true, busy: false, maxVariants: 4 } },
      async run(req) {
        runCalls.push(req)
        return {
          status: 'ok',
          result: {
            width: 80,
            height: 60,
            layers: [{
              name: 'Layer 1',
              zIndex: 0,
              x: 0,
              y: 0,
              width: 80,
              height: 60,
              imageWidth: 80,
              imageHeight: 60,
              uri: makePngDataUrl(80, 60),
            }],
          },
        }
      },
      async cancel() { return { status: 'ok' } },
    }

    await mount(<DesignImageAssistant editor={editor} bridge={bridge} />)
    await flush()

    // Details collapsed once configured; user opens it, types in prompt -> details MUST stay open!
    const details = document.querySelector<HTMLDetailsElement>('.design-ai-image-panel details')
    expect(details?.open).toBe(false)
    await act(async () => { if (details) details.open = true })
    const textarea = document.querySelector<HTMLTextAreaElement>('textarea')
    await act(async () => { setFieldValue(textarea as HTMLTextAreaElement, 'Autumn coffee poster') })
    expect(details?.open).toBe(true)

    // Uncheck split and generate in en -> status message is pure English (zero Chinese).
    const splitCheck = document.querySelector<HTMLInputElement>('.design-ai-check input[type="checkbox"]')
    if (splitCheck?.checked) await act(async () => { splitCheck.click() })
    const startBtn = document.querySelector<HTMLButtonElement>('.design-ai-actions button.primary')
    await act(async () => { startBtn?.click() })
    await flush(30)
    const statusText = [...document.querySelectorAll('[role="status"]')].map(el => el.textContent || '').join(' ')
    expect(statusText).toContain('Added 1 separate layer')
    expect(statusText).not.toMatch(/[\u4e00-\u9fff]/)

    // Flipping read-only disables Generate button.
    await act(async () => { editor.setMutationRestriction('Read-only', 'file-readonly') })
    expect(startBtn?.disabled).toBe(true)
  })

  test('usePromptAttachments caps appendToolImages by MAX_PROMPT_ATTACHMENTS and cancels in-flight async addFiles on clearAttachments', async () => {
    let resolveAudio: (value: { status: 'ok'; text: string }) => void = () => {}
    const desktop = {
      version: 1,
      designAttachments: {
        status: async () => ({ status: 'ok' as const, transcriptionAvailable: true }),
        transcribeAudio: () => new Promise<{ status: 'ok'; text: string }>(resolve => { resolveAudio = resolve }),
      },
    } as unknown as DesktopBridge

    const errors: string[] = []
    let controller: PromptAttachmentsController | undefined

    function Harness() {
      const api = usePromptAttachments({
        locale: 'en',
        desktop,
        setError: value => errors.push(value),
        setUnsupportedDiagnostic: () => {},
      })
      useEffect(() => { controller = api }, [api])
      return null
    }

    await mount(<Harness />)

    // 1. Fill attachments to MAX_PROMPT_ATTACHMENTS with non-image items, then appendToolImages -> accepted: 0, overflow: 1.
    const filler: PromptAttachment[] = Array.from({ length: MAX_PROMPT_ATTACHMENTS }, (_, index) => ({
      id: `doc-${index}`,
      kind: 'text',
      name: `note-${index}.txt`,
      mimeType: 'text/plain',
      bytes: 16,
      createdAt: index + 1,
      text: 'hello',
      truncated: false,
    }))
    await act(async () => { controller?.setAttachments(filler) })
    await flush(10)

    let outcome: { accepted: number; overflow: number } | undefined
    await act(async () => {
      outcome = controller?.appendToolImages([{ mimeType: 'image/png', data: makePngDataUrl(16, 16) }])
    })
    expect(outcome).toEqual({ accepted: 0, overflow: 1 })
    expect(controller?.attachments.some(item => item.kind === 'image')).toBe(false)
    expect(errors.at(-1)).toContain(String(MAX_PROMPT_ATTACHMENTS))

    // 2. Clear, start async audio transcription, clear again before it resolves -> stale audio MUST NOT flow back in.
    await act(async () => { controller?.clearAttachments() })
    await flush(10)
    expect(controller?.attachments).toHaveLength(0)

    const voiceFile = new File([new Uint8Array([1, 2, 3, 4])], 'voice.mp3', { type: 'audio/mpeg' })
    let addPromise: Promise<void> | undefined
    await act(async () => {
      addPromise = controller?.addFiles([voiceFile])
      await new Promise(resolve => setTimeout(resolve, 20))
    })

    // User clears the conversation while transcription is still in flight.
    await act(async () => { controller?.clearAttachments() })
    await act(async () => {
      resolveAudio({ status: 'ok', text: 'stale transcript from cleared session' })
      await addPromise
    })
    await flush(20)
    expect(controller?.attachments).toHaveLength(0)
  })
})
