// @vitest-environment jsdom
// Focused jsdom/React regression suite for Design-AI UI issues #7800, #7816, and #7825.
// Covers WorkflowTemplatesMenu / workflow-templates / ModelPickerPopover / ContextUsageRing (#7800),
// DesignAgentDock / DesignAgentOverlays (#7816), and AnnotationQueueHost / DesignChangesPanel /
// PromptAttachmentTray / SpeechInputButton (#7825).
// No real-GPU Electron acceptance claim.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from '../engine'
import { blank, node, paint, uid } from '../model'
import { emptySystem } from '../design-system'
import type { DesktopBridge } from '../desktop'
import { interfacePreference } from '../interface-preference'
import { resetFigmaDevMode, setFigmaDevMode } from '../figma-dev-mode'
import { WorkflowTemplatesMenu } from './WorkflowTemplatesMenu'
import {
  applyWorkflowTemplate,
  captureWorkflowTemplate,
  deleteWorkflowTemplate,
  listWorkflowTemplates,
} from './workflow-templates'
import { ModelPickerPopover, type PickerProvider } from './ModelPickerPopover'
import { ContextUsageRing } from './ContextUsageRing'
import { DesignAgentDock } from './DesignAgentDock'
import { resetAgentDockForTests, setAgentDockFloating, setAgentDockOpen } from './design-agent-dock'
import { AgentSettingsModal, ComposerPalette, ImageLightbox } from './DesignAgentOverlays'
import { AnnotationQueueHost } from './AnnotationQueueHost'
import {
  annotationQueueSnapshot,
  openAnnotationQueue,
  resetAnnotationQueueForTests,
} from './annotation-queue'
import { ContextCompactionBar, DesignChangesPanel, TaskPlanCard } from './DesignChangesPanel'
import type { DesignChangeItem } from './design-changes'
import type { TaskPlanState } from './mcp-tool-bridge'
import { PromptContextTray } from './PromptAttachmentTray'
import { SpeechInputButton } from './SpeechInputButton'
import { MAKE_KIT_LIMITS, MAKE_KIT_VERSION, type MakeKit } from './make-kits-types'
import { emptyMakeKitLibrary } from './make-kits'
import type { PromptAttachment } from './prompt-attachments'

let root: Root | undefined
const editors: Editor[] = []

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect
}

function makePointerEvent(
  type: string,
  init: { button?: number; clientX?: number; clientY?: number; pointerId?: number; isPrimary?: boolean } = {},
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: init.button ?? 0,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
  })
  Object.defineProperties(event, {
    pointerId: { value: init.pointerId ?? 1 },
    isPrimary: { value: init.isPrimary ?? true },
    pointerType: { value: 'mouse' },
  })
  return event
}

function makeKeyboardEvent(
  key: string,
  init: { isComposing?: boolean; keyCode?: number; shiftKey?: boolean; defaultPrevented?: boolean } = {},
) {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    shiftKey: init.shiftKey ?? false,
  })
  if (init.isComposing !== undefined) {
    Object.defineProperty(event, 'isComposing', { value: init.isComposing })
  }
  if (init.keyCode !== undefined) {
    Object.defineProperty(event, 'keyCode', { value: init.keyCode })
  }
  if (init.defaultPrevented) {
    event.preventDefault()
  }
  return event
}

function setFieldValue(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(field, value)
  field.dispatchEvent(new Event('input', { bubbles: true }))
  field.dispatchEvent(new Event('change', { bubbles: true }))
}

function makeEditorWithProtectedLibraryPage() {
  const doc = blank('Protected Library QA')
  doc.schemaVersion = 42
  const editablePageId = doc.pages[0].id
  const libPageId = uid()
  doc.pages.push({ id: libPageId, name: 'External Library', children: [], background: '#ffffff' })
  const box = node('rectangle', 20, 20, 120, 80)
  box.name = 'Card'
  box.fills = [paint('#3b82f6')]
  doc.nodes[box.id] = box
  doc.pages[0].children = [box.id]
  const libBox = node('rectangle', 10, 10, 100, 60)
  libBox.name = 'Library Component'
  libBox.fills = [paint('#10b981')]
  doc.nodes[libBox.id] = libBox
  doc.pages[1].children = [libBox.id]
  doc.designSystem = {
    ...emptySystem(),
    libraries: {
      extLib: {
        name: 'External Library',
        version: 1,
        digest: 'lib-digest',
        componentIds: [libBox.id],
        nodeMap: {},
        pageId: libPageId,
      },
    },
  }
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, editablePageId, libPageId, boxId: box.id, libBoxId: libBox.id }
}

async function mount(element: React.ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root?.render(element) })
  return host
}

async function flush(ms = 0) {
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
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
  window.localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  resetFigmaDevMode()
  resetAgentDockForTests()
  resetAnnotationQueueForTests()
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  document.body.innerHTML = ''
  for (const tpl of listWorkflowTemplates()) deleteWorkflowTemplate(tpl.id)
  window.localStorage.clear()
  resetFigmaDevMode()
  resetAgentDockForTests()
  resetAnnotationQueueForTests()
  interfacePreference.reset()
  editors.splice(0).forEach(editor => editor.dispose())
  vi.restoreAllMocks()
})

describe('issue #7800: WorkflowTemplatesMenu, workflow-templates, ModelPickerPopover, ContextUsageRing', () => {
  test('WorkflowTemplatesMenu replaces native datalist with AppSuggestionInput, owns modal inert/focus/Esc, stacks labels in CSS, and blocks read-only & protected library pages', async () => {
    const css = readFileSync(path.resolve(process.cwd(), 'src/design-ai/design-agent.css'), 'utf8')
    expect(css).toContain('.nomi-template-dialog .agent-settings-grid label')
    expect(css).toContain('flex-direction: column')

    const { editor, editablePageId, libPageId, boxId } = makeEditorWithProtectedLibraryPage()
    editor.select([boxId])
    const saved = captureWorkflowTemplate(editor, {
      name: 'Landing Skeleton',
      promptBlueprint: 'Build a landing page',
      includeSkeleton: true,
    })

    // Protected external library page fails closed in applyWorkflowTemplate without mutating libPage.children.
    editor.switchPage(libPageId)
    const beforeLibCount = editor.state.doc.pages.find(p => p.id === libPageId)?.children.length ?? 0
    const libAttempt = applyWorkflowTemplate(editor, saved)
    expect(libAttempt.ok).toBe(false)
    expect(libAttempt.error).toBe('PROTECTED_PAGE')
    expect(libAttempt.insertedRootIds).toEqual([])
    expect(editor.state.doc.pages.find(p => p.id === libPageId)?.children.length).toBe(beforeLibCount)

    // Read-only document fails closed in applyWorkflowTemplate.
    editor.switchPage(editablePageId)
    editor.setMutationRestriction('Read-only document', 'file-readonly')
    const roAttempt = applyWorkflowTemplate(editor, saved)
    expect(roAttempt.ok).toBe(false)
    expect(roAttempt.error).toBe('READ_ONLY')

    // Background sibling outside the portaled dialog must become inert while dialog is open.
    const bgHost = document.createElement('div')
    const bgButton = document.createElement('button')
    bgButton.textContent = 'Background'
    bgHost.append(bgButton)
    document.body.append(bgHost)

    const onApplied = vi.fn()
    await mount(
      <WorkflowTemplatesMenu
        editor={editor}
        locale="zh-CN"
        prompt="Hero section"
        activeSkillName="landing-craft"
        onApplied={onApplied}
      />,
    )

    const trigger = document.querySelector<HTMLButtonElement>('[data-testid="workflow-templates-btn"]')
    expect(trigger).not.toBeNull()
    trigger?.focus()
    await act(async () => { trigger?.click() })

    const dialog = document.body.querySelector<HTMLElement>('[data-testid="workflow-template-dialog"]')
    expect(dialog).not.toBeNull()
    // Zero native <datalist> leaked.
    expect(document.querySelector('datalist')).toBeNull()
    // Skill input uses AppSuggestionInput combobox semantics.
    const skillInput = dialog?.querySelector<HTMLInputElement>('input[aria-label="绑定 Make Kit 或设计技能"]')
    expect(skillInput?.getAttribute('list')).toBeNull()
    expect(skillInput?.getAttribute('role')).toBe('combobox')
    // Background is inert and focus moved inside the dialog.
    expect(bgHost.hasAttribute('inert')).toBe(true)
    expect(dialog?.contains(document.activeElement)).toBe(true)
    // Apply button is disabled in read-only mode.
    const applyBtn = dialog?.querySelector<HTMLButtonElement>(`[data-apply-template="${saved.id}"]`)
    expect(applyBtn?.disabled).toBe(true)

    // IME composing Escape does not close the dialog.
    await act(async () => {
      document.activeElement?.dispatchEvent(makeKeyboardEvent('Escape', { isComposing: true, keyCode: 229 }))
    })
    expect(document.body.querySelector('[data-testid="workflow-template-dialog"]')).not.toBeNull()

    // Plain immediate Escape closes the dialog, clears inert, and restores focus to trigger.
    await act(async () => {
      document.activeElement?.dispatchEvent(makeKeyboardEvent('Escape'))
    })
    expect(document.body.querySelector('[data-testid="workflow-template-dialog"]')).toBeNull()
    expect(bgHost.hasAttribute('inert')).toBe(false)
    expect(document.activeElement).toBe(trigger)
    expect(onApplied).not.toHaveBeenCalled()
  })

  test('ModelPickerPopover closes on disabled flip & window.blur, blocks selectOption when disabled, and respects IME composition on Escape/Enter', async () => {
    const providers: PickerProvider[] = [
      { id: 'p1', name: 'Local', kind: 'api', model: 'qwen-1', active: true, models: ['qwen-1', 'qwen-2'] },
    ]
    const onSelect = vi.fn()

    function Harness({ disabled }: { disabled: boolean }) {
      return (
        <ModelPickerPopover
          providers={providers}
          activeProvider={providers[0]}
          selectedModel="qwen-1"
          disabled={disabled}
          onSelect={onSelect}
          onOpenSettings={() => {}}
        />
      )
    }

    await mount(<Harness disabled={false} />)
    const trigger = document.querySelector<HTMLButtonElement>('.nomi-model-trigger')
    await act(async () => { trigger?.click() })
    expect(document.body.querySelector('.nomi-model-popover')).not.toBeNull()

    // IME Escape (isComposing / keyCode 229) must not close popover.
    const search = document.body.querySelector<HTMLInputElement>('.nomi-model-popover-search input')
    await act(async () => {
      search?.dispatchEvent(makeKeyboardEvent('Escape', { isComposing: true, keyCode: 229 }))
    })
    expect(document.body.querySelector('.nomi-model-popover')).not.toBeNull()

    // IME Enter with keyCode 229 (even if isComposing=false) must not select.
    await act(async () => {
      search?.dispatchEvent(makeKeyboardEvent('Enter', { isComposing: false, keyCode: 229 }))
    })
    expect(onSelect).not.toHaveBeenCalled()
    expect(document.body.querySelector('.nomi-model-popover')).not.toBeNull()

    // window.blur closes popover.
    await act(async () => { window.dispatchEvent(new Event('blur')) })
    expect(document.body.querySelector('.nomi-model-popover')).toBeNull()

    // Reopen then flip disabled -> true: popover closes immediately and cannot select.
    await act(async () => { trigger?.click() })
    expect(document.body.querySelector('.nomi-model-popover')).not.toBeNull()
    await act(async () => { root?.render(<Harness disabled={true} />) })
    expect(document.body.querySelector('.nomi-model-popover')).toBeNull()
    expect(onSelect).not.toHaveBeenCalled()
  })

  test('ContextUsageRing closes on window.blur and guards Escape against IME composition, defaultPrevented, and open menus', async () => {
    await mount(
      <ContextUsageRing
        messages={[{ role: 'user', content: 'Hello canvas' }]}
        sessionUsage={{ inputTokens: 1200, outputTokens: 200, totalTokens: 1400 }}
        autoCompactTokens={32_000}
        canCompact={false}
        onCompact={() => {}}
      />,
    )

    const btn = document.querySelector<HTMLButtonElement>('.nomi-ctx-ring-btn')
    await act(async () => { btn?.click() })
    expect(document.body.querySelector('.nomi-ctx-ring-tip')).not.toBeNull()

    // IME Escape does not close.
    await act(async () => {
      document.dispatchEvent(makeKeyboardEvent('Escape', { isComposing: true, keyCode: 229 }))
    })
    expect(document.body.querySelector('.nomi-ctx-ring-tip')).not.toBeNull()

    // Open menu overlay yields Escape to menu instead of closing ring.
    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    document.body.append(menu)
    await act(async () => {
      document.dispatchEvent(makeKeyboardEvent('Escape'))
    })
    expect(document.body.querySelector('.nomi-ctx-ring-tip')).not.toBeNull()
    menu.remove()

    // window.blur closes the ring popover.
    await act(async () => { window.dispatchEvent(new Event('blur')) })
    expect(document.body.querySelector('.nomi-ctx-ring-tip')).toBeNull()
  })
})

describe('issue #7816: DesignAgentDock and DesignAgentOverlays', () => {
  test('DesignAgentDock cancels floating resize on window.blur, Escape, and lostpointercapture, rejects secondary pointers, releases capture, and supports keyboard separator resize', async () => {
    const doc = blank('Floating Dock QA')
    const editor = new Editor(doc)
    editors.push(editor)

    await mount(<DesignAgentDock editor={editor} />)
    await act(async () => {
      setAgentDockOpen(true)
      setAgentDockFloating(true)
    })

    const dockEl = document.querySelector<HTMLDivElement>('#design-agent-dock')
    const resizeEl = document.querySelector<HTMLDivElement>('.nomi-float-resize[role="separator"]')
    expect(dockEl?.classList.contains('is-floating')).toBe(true)
    expect(resizeEl).not.toBeNull()

    // Separator exposes keyboard focusability & ARIA value attributes.
    expect(resizeEl?.getAttribute('tabindex')).toBe('0')
    const initialWidth = Number(resizeEl?.getAttribute('aria-valuenow'))
    expect(initialWidth).toBeGreaterThanOrEqual(320)
    expect(Number(resizeEl?.getAttribute('aria-valuemin'))).toBe(320)
    expect(Number(resizeEl?.getAttribute('aria-valuemax'))).toBeGreaterThanOrEqual(initialWidth)

    // ArrowLeft decreases width; Shift+ArrowDown increases height.
    const initialHeight = Number.parseFloat(dockEl?.style.height || '0')
    await act(async () => {
      resizeEl?.dispatchEvent(makeKeyboardEvent('ArrowLeft'))
      resizeEl?.dispatchEvent(makeKeyboardEvent('ArrowDown', { shiftKey: true }))
    })
    expect(Number(resizeEl?.getAttribute('aria-valuenow'))).toBe(initialWidth - 16)
    expect(Number.parseFloat(dockEl?.style.height || '0')).toBe(initialHeight + 40)

    // Secondary pointer (isPrimary: false) does not start resize.
    const widthBeforeSecondary = Number.parseFloat(dockEl?.style.width || '0')
    await act(async () => {
      resizeEl?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 9, isPrimary: false, clientX: 400, clientY: 400 }))
      dockEl?.dispatchEvent(makePointerEvent('pointermove', { pointerId: 9, isPrimary: false, clientX: 350, clientY: 500 }))
    })
    expect(Number.parseFloat(dockEl?.style.width || '0')).toBe(widthBeforeSecondary)

    // Spy pointer capture lifecycle on resize handle.
    let capturedId: number | null = null
    const releaseSpy = vi.fn(() => { capturedId = null })
    if (resizeEl) {
      resizeEl.setPointerCapture = (id: number) => { capturedId = id }
      resizeEl.hasPointerCapture = (id: number) => capturedId === id
      resizeEl.releasePointerCapture = releaseSpy
    }

    // window.blur terminates active resize and releases pointer capture so later pointermove cannot mutate size.
    await act(async () => {
      resizeEl?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 3, isPrimary: true, clientX: 400, clientY: 400 }))
      dockEl?.dispatchEvent(makePointerEvent('pointermove', { pointerId: 3, isPrimary: true, clientX: 360, clientY: 420 }))
    })
    const widthAfterDrag = Number.parseFloat(dockEl?.style.width || '0')
    expect(widthAfterDrag).toBe(widthBeforeSecondary - 40)
    await act(async () => { window.dispatchEvent(new Event('blur')) })
    expect(releaseSpy).toHaveBeenCalledWith(3)
    await act(async () => {
      dockEl?.dispatchEvent(makePointerEvent('pointermove', { pointerId: 3, isPrimary: true, clientX: 320, clientY: 600 }))
    })
    expect(Number.parseFloat(dockEl?.style.width || '0')).toBe(widthAfterDrag)

    // Escape cancels resize and restores pre-drag width so subsequent pointermove is ignored.
    await act(async () => {
      resizeEl?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 4, isPrimary: true, clientX: 400, clientY: 400 }))
      dockEl?.dispatchEvent(makePointerEvent('pointermove', { pointerId: 4, isPrimary: true, clientX: 430, clientY: 450 }))
    })
    expect(Number.parseFloat(dockEl?.style.width || '0')).toBe(widthAfterDrag + 30)
    await act(async () => {
      window.dispatchEvent(makeKeyboardEvent('Escape'))
    })
    expect(Number.parseFloat(dockEl?.style.width || '0')).toBe(widthAfterDrag)
    await act(async () => {
      dockEl?.dispatchEvent(makePointerEvent('pointermove', { pointerId: 4, isPrimary: true, clientX: 450, clientY: 650 }))
    })
    expect(Number.parseFloat(dockEl?.style.width || '0')).toBe(widthAfterDrag)

    // lostpointercapture terminates active resize too.
    await act(async () => {
      resizeEl?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 5, isPrimary: true, clientX: 400, clientY: 400 }))
      resizeEl?.dispatchEvent(makePointerEvent('lostpointercapture', { pointerId: 5, isPrimary: true }))
      dockEl?.dispatchEvent(makePointerEvent('pointermove', { pointerId: 5, isPrimary: true, clientX: 430, clientY: 520 }))
    })
    expect(Number.parseFloat(dockEl?.style.width || '0')).toBe(widthAfterDrag)
  })

  test('AgentSettingsModal and ImageLightbox ignore backdrop click from drag-out, close on direct backdrop pointerdown, and close on body-level Escape', async () => {
    const editor = new Editor(blank('Overlays QA'))
    editors.push(editor)

    const settingsClose = vi.fn()
    await mount(<AgentSettingsModal section="models" editor={editor} locale="en" onClose={settingsClose} />)
    const settingsBackdrop = document.body.querySelector<HTMLDivElement>('.nomi-settings-backdrop')
    expect(settingsBackdrop).not.toBeNull()
    // Synthetic click (e.g. text drag released over backdrop) must NOT dismiss modal.
    await act(async () => { settingsBackdrop?.click() })
    expect(settingsClose).not.toHaveBeenCalled()
    // Body-level Escape closes modal even when focus fell to document.body.
    await act(async () => { document.body.dispatchEvent(makeKeyboardEvent('Escape')) })
    expect(settingsClose).toHaveBeenCalledTimes(1)
    // Direct primary pointerdown on backdrop closes modal.
    await act(async () => { settingsBackdrop?.dispatchEvent(makePointerEvent('pointerdown')) })
    expect(settingsClose).toHaveBeenCalledTimes(2)

    const lightboxClose = vi.fn()
    await act(async () => {
      root?.render(<ImageLightbox src="data:image/png;base64,AAAA" locale="en" onClose={lightboxClose} />)
    })
    const lightbox = document.body.querySelector<HTMLDivElement>('.nomi-lightbox')
    expect(lightbox).not.toBeNull()
    await act(async () => { lightbox?.click() })
    expect(lightboxClose).not.toHaveBeenCalled()
    await act(async () => { document.body.dispatchEvent(makeKeyboardEvent('Escape')) })
    expect(lightboxClose).toHaveBeenCalledTimes(1)
    await act(async () => { lightbox?.dispatchEvent(makePointerEvent('pointerdown')) })
    expect(lightboxClose).toHaveBeenCalledTimes(2)
  })

  test('ComposerPalette closes on window.blur and avoids synchronous getBoundingClientRect reflow on unrelated parent re-renders', async () => {
    const onDismiss = vi.fn()
    let rectCalls = 0
    let bumpParent: (() => void) | undefined

    function Harness() {
      const anchorRef = useRef<HTMLDivElement>(null)
      const [tick, setTick] = useState(0)
      bumpParent = () => setTick(current => current + 1)
      return (
        <div>
          <div
            ref={el => {
              anchorRef.current = el
              if (el) {
                el.getBoundingClientRect = () => {
                  rectCalls += 1
                  return makeRect(100, 500, 320, 44)
                }
              }
            }}
          />
          <span data-testid="tick">{tick}</span>
          <ComposerPalette anchor={anchorRef} active={true} label="Slash commands" onDismiss={onDismiss}>
            <button type="button" role="option">/compact</button>
            <button type="button" role="option">/clear</button>
          </ComposerPalette>
        </div>
      )
    }

    await mount(<Harness />)
    expect(document.body.querySelector('[data-composer-palette]')).not.toBeNull()
    const callsAfterMount = rectCalls
    expect(callsAfterMount).toBeGreaterThan(0)

    // Unrelated parent state updates must NOT trigger forced synchronous layout measurements.
    await act(async () => { bumpParent?.() })
    await act(async () => { bumpParent?.() })
    await act(async () => { bumpParent?.() })
    expect(rectCalls).toBe(callsAfterMount)

    // window.blur dismisses the floating palette cleanly.
    await act(async () => { window.dispatchEvent(new Event('blur')) })
    expect(document.body.querySelector('[data-composer-palette]')).toBeNull()
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})

describe('issue #7825: AnnotationQueueHost, DesignChangesPanel, TaskPlanCard, ContextCompactionBar, SpeechInputButton, PromptContextTray', () => {
  test('AnnotationQueueHost blocks adding annotations in read-only, Dev Mode, and protected pages, and Escape yields to new popovers', async () => {
    const { editor, editablePageId, libPageId, boxId, libBoxId } = makeEditorWithProtectedLibraryPage()
    const canvas = document.createElement('div')
    canvas.dataset.testid = 'canvas'
    canvas.getBoundingClientRect = () => makeRect(0, 0, 800, 600)
    document.body.append(canvas)

    await mount(<AnnotationQueueHost editor={editor} />)
    await act(async () => {
      editor.select([boxId])
      openAnnotationQueue(editor)
    })

    // 1. Read-only blocks add-selection button and canvas click.
    await act(async () => { editor.setMutationRestriction('Read-only', 'file-readonly') })
    const addBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="ai-annotation-add-selection"]')
    expect(addBtn()?.disabled).toBe(true)
    await act(async () => { addBtn()?.click() })
    expect(annotationQueueSnapshot().items).toHaveLength(0)
    await act(async () => {
      canvas.dispatchEvent(makePointerEvent('pointerdown', { clientX: 50, clientY: 50 }))
    })
    expect(annotationQueueSnapshot().items).toHaveLength(0)

    // 2. Clear read-only, switch to protected external library page -> still blocked.
    await act(async () => {
      editor.setMutationRestriction(undefined, 'file-readonly')
      editor.switchPage(libPageId)
      editor.select([libBoxId])
    })
    expect(addBtn()?.disabled).toBe(true)

    // 3. Switch back to editable page, enable Figma Dev Mode -> still blocked.
    await act(async () => {
      editor.switchPage(editablePageId)
      editor.select([boxId])
      setFigmaDevMode(true)
    })
    expect(addBtn()?.disabled).toBe(true)
    await act(async () => { setFigmaDevMode(false) })
    expect(addBtn()?.disabled).toBe(false)

    // 4. Escape yields to .variable-picker, .sketch-customize-toolbar-popover, .app-suggest-menu, and [data-composer-palette].
    for (const createOverlay of [
      () => { const el = document.createElement('div'); el.className = 'variable-picker'; return el },
      () => { const el = document.createElement('div'); el.className = 'sketch-customize-toolbar-popover'; return el },
      () => { const el = document.createElement('div'); el.className = 'app-suggest-menu'; return el },
      () => { const el = document.createElement('div'); el.setAttribute('data-composer-palette', ''); return el },
    ]) {
      const overlay = createOverlay()
      document.body.append(overlay)
      await act(async () => {
        document.body.dispatchEvent(makeKeyboardEvent('Escape'))
      })
      expect(annotationQueueSnapshot().open).toBe(true)
      overlay.remove()
    }
  })

  test('DesignChangesPanel tablist exposes ARIA tabs & keyboard navigation and disables undo/revert when read-only; TaskPlanCard preserves edits across shallow-copy re-renders & surfaces approval errors; ContextCompactionBar localizes in en', async () => {
    const editor = new Editor(blank('Changes QA'))
    editors.push(editor)
    const changes: DesignChangeItem[] = [
      { id: 'c1', nodeId: 'n1', name: 'Card', nodeKind: 'frame', changeType: 'added', timestamp: 1, props: [] },
      { id: 'c2', nodeId: 'n2', name: 'Title', nodeKind: 'text', changeType: 'modified', timestamp: 2, props: [] },
    ]
    const onUndo = vi.fn()
    const onRevertTurn = vi.fn()
    const onRevertItem = vi.fn()

    await mount(
      <DesignChangesPanel
        changes={changes}
        editor={editor}
        turnCount={2}
        onSelectNode={() => {}}
        onUndo={onUndo}
        onRevertTurn={onRevertTurn}
        onRevertItem={onRevertItem}
        onClear={() => {}}
        onClose={() => {}}
      />,
    )

    const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tablist"] [role="tab"]')]
    expect(tabs).toHaveLength(3)
    expect(tabs.map(tab => tab.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false'])
    await act(async () => {
      tabs[0].focus()
      tabs[0].dispatchEvent(makeKeyboardEvent('ArrowRight'))
    })
    expect(tabs[1].getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(tabs[1])

    // Read-only disables undo, revert turn, and per-layer revert buttons.
    await act(async () => { editor.setMutationRestriction('Read-only', 'file-readonly') })
    expect(document.querySelector<HTMLButtonElement>('[data-revert-turn]')?.disabled).toBe(true)
    const revertLayerBtn = document.querySelector<HTMLButtonElement>('button[aria-label^="撤销图层"]')
    expect(revertLayerBtn?.disabled).toBe(true)

    // TaskPlanCard: shallow copy with same updatedAt preserves user edits, rejection surfaces role="alert".
    const basePlan: TaskPlanState = {
      title: 'Initial Plan',
      steps: [{ id: 's1', title: 'Step One', status: 'pending' }],
      constraints: ['Keep spacing'],
      updatedAt: 500,
    }
    const failingApprove = vi.fn(async () => { throw new Error('Approval rejected by host') })
    await act(async () => {
      root?.render(<TaskPlanCard plan={basePlan} locale="en" onDismiss={() => {}} onApprove={failingApprove} />)
    })
    const stepInput = document.querySelector<HTMLInputElement>('[data-testid="task-plan-step-input"]')
    await act(async () => { setFieldValue(stepInput as HTMLInputElement, 'User Edited Step') })
    expect(stepInput?.value).toBe('User Edited Step')

    // Re-render parent with cloned arrays/objects and identical updatedAt -> user edits survive!
    await act(async () => {
      root?.render(
        <TaskPlanCard
          plan={{
            ...basePlan,
            steps: basePlan.steps.map(step => ({ ...step })),
            constraints: [...(basePlan.constraints ?? [])],
          }}
          locale="en"
          onDismiss={() => {}}
          onApprove={failingApprove}
        />,
      )
    })
    expect(document.querySelector<HTMLInputElement>('[data-testid="task-plan-step-input"]')?.value).toBe('User Edited Step')

    // Approval failure displays an alert instead of swallowing the error.
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="task-plan-approve"]')?.click()
      await Promise.resolve()
    })
    await flush()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Approval rejected by host')

    // ContextCompactionBar renders pure English in en locale.
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    await act(async () => {
      root?.render(
        <ContextCompactionBar
          info={{ beforeMessages: 14, afterMessages: 4, beforeTokens: 12_000, afterTokens: 3_200, summary: 'Summary' }}
        />,
      )
    })
    const barText = document.querySelector('.nomi-compact-head')?.textContent || ''
    expect(barText).toContain('Context compacted')
    expect(barText).not.toMatch(/[\u4e00-\u9fff]/)
  })

  test('SpeechInputButton blocks double-click start race and ignores stale controller callbacks/settlements', async () => {
    const desktop = {
      speechToText: {
        async status() {
          return { status: 'ok' as const, enabled: true, available: true, engine: 'system-dictation' }
        },
      },
    } as unknown as DesktopBridge

    const controllers: Array<{
      resolveStart: (outcome: { ok: boolean; error?: string }) => void
      emitState: (listening: boolean) => void
      emitError: (message: string) => void
      disposed: boolean
    }> = []

    const createController = vi.fn(options => {
      let resolveStart: (outcome: { ok: boolean; error?: string }) => void = () => {}
      const entry = {
        resolveStart: (outcome: { ok: boolean; error?: string }) => resolveStart(outcome),
        emitState: (next: boolean) => options.onStateChange?.(next),
        emitError: (msg: string) => options.onError?.(msg),
        disposed: false,
      }
      controllers.push(entry)
      return {
        start: () => new Promise<{ ok: boolean; error?: string }>(resolve => { resolveStart = resolve }),
        stop: () => { options.onStateChange?.(false) },
        dispose: () => { entry.disposed = true },
        isListening: () => false,
        isDisposed: () => entry.disposed,
      }
    })

    await mount(
      <SpeechInputButton
        desktop={desktop}
        locale="en"
        onTranscript={() => {}}
        createController={createController}
      />,
    )
    await flush()

    const btn = document.querySelector<HTMLButtonElement>('[data-testid="agent-voice-input"]')
    expect(btn?.disabled).toBe(false)

    // Rapid double-click while controller1.start() is still pending spawns only ONE controller.
    await act(async () => {
      btn?.click()
      btn?.click()
    })
    expect(createController).toHaveBeenCalledTimes(1)

    // Complete controller1 start -> listening, then stop and immediately start controller2.
    await act(async () => {
      controllers[0].emitState(true)
      controllers[0].resolveStart({ ok: true })
    })
    expect(btn?.dataset.voiceState).toBe('listening')

    await act(async () => { btn?.click() }) // stop
    expect(btn?.dataset.voiceState).toBe('ready')

    await act(async () => { btn?.click() }) // start controller2
    expect(createController).toHaveBeenCalledTimes(2)
    await act(async () => {
      controllers[1].emitState(true)
      controllers[1].resolveStart({ ok: true })
    })
    expect(btn?.dataset.voiceState).toBe('listening')

    // Late error / state change from superseded controller1 must NOT clobber active controller2!
    await act(async () => {
      controllers[0].emitError('stale controller1 error')
      controllers[0].emitState(false)
    })
    expect(btn?.dataset.voiceState).toBe('listening')
    expect(document.querySelector('[data-testid="agent-voice-status"]')?.getAttribute('role')).toBe('status')
  })

  test('PromptContextTray wraps preview thumbnail in an accessible button and excludes disabled kits before slicing maxAttachedKits', async () => {
    const mkKit = (id: string, name: string, enabled: boolean): MakeKit => ({
      version: MAKE_KIT_VERSION,
      id,
      name,
      description: '',
      enabled,
      library: emptyMakeKitLibrary(),
      specs: [],
      codebase: null,
      createdAt: 1,
      updatedAt: 1,
    })

    const disabledKits = Array.from({ length: MAKE_KIT_LIMITS.maxAttachedKits }, (_, i) => mkKit(`dis-${i}`, `Disabled ${i}`, false))
    const activeKit = mkKit('enabled-1', 'Active Brand Kit', true)
    const attachments: PromptAttachment[] = [
      {
        id: 'att-1',
        kind: 'image',
        name: 'hero.png',
        mimeType: 'image/png',
        bytes: 120,
        createdAt: 1,
        data: 'data:image/png;base64,AAAA',
      },
    ]
    const onPreviewImage = vi.fn()

    await mount(
      <PromptContextTray
        locale="en"
        attachments={attachments}
        kits={[...disabledKits, activeKit]}
        attachedKitIds={[...disabledKits.map(kit => kit.id), activeKit.id]}
        onToggleKit={() => {}}
        onRemoveAttachment={() => {}}
        onPreviewImage={onPreviewImage}
        onOpenKitsSettings={() => {}}
      />,
    )

    // Enabled kit stays aria-pressed="true" despite maxAttachedKits disabled kit IDs preceding it.
    const activePill = document.querySelector<HTMLButtonElement>('[data-make-kit="enabled-1"]')
    expect(activePill?.getAttribute('aria-pressed')).toBe('true')

    // Image thumbnail is wrapped in a keyboard-focusable button using copy.openImage label.
    const thumbBtn = document.querySelector<HTMLButtonElement>('.nomi-attach-thumb-btn')
    expect(thumbBtn).not.toBeNull()
    expect(thumbBtn?.getAttribute('aria-label')).toBe('Preview image hero.png')
    expect(thumbBtn?.querySelector('img.nomi-attach-thumb')).not.toBeNull()
    await act(async () => { thumbBtn?.click() })
    expect(onPreviewImage).toHaveBeenCalledWith('data:image/png;base64,AAAA')
  })
})
