// @vitest-environment jsdom
import { parseDocumentJson } from './document-compact-json'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { blank, effect, node, paint, stroke, validateDocument, type DesignDocument } from './model'
import { pathNetwork } from './path-network'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { recordSketchCommandBar, resolveShortcut, type ShortcutContext } from './shortcut-profiles'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { dispatchEditorCommand } from './editor-commands'
import { commandSearchEntries, runCommandSearch } from './command-search'
import { bindSketchWorkspaceActions, type SketchWorkspaceAction } from './sketch-workspace-actions'
import { PendingEditContext } from './pending-edit-context'
import { Inspector } from './Inspector'
import { ViewControls } from './ViewControls'
import { SketchInsertionDialog } from './SketchInsertionDialog'
import { SketchComponentsView } from './SketchComponentsView'
import { SketchSharedStyleEditor } from './SketchSharedStyleEditor'
import { SketchWindowTools } from './SketchWindowTools'
import { DesignAgentDock } from './design-ai/DesignAgentDock'
import { getAgentDock, resetAgentDockForTests, setAgentDockOpen } from './design-ai/design-agent-dock'
import { requestAgentTarget } from './design-ai/target-event'
import {
  activeAtMention,
  buildLayerContextBlock,
  formatLayerRef,
  listMentionableLayers,
  parseLayerRefs,
} from './design-ai/layer-references'
import { captureLayerStyle, applySketchLayerStyle, updateSketchLayerStyle } from './sketch-layer-style'
import { styleSpecimen } from './sketch-shared-style'
import { defaultSketchFade, readSharedStyleFade, writeSharedStyleFade } from './sketch-shared-fade'
import { hasClosedVectorPath, readVectorFillRule, selectionFillRuleState } from './vector-fill-rule'
import { forma_decode_json, forma_encode_json } from './generated/design-kernel/design_kernel'

const sketchMac: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }
const sketchWin: ShortcutContext = { profile: 'sketch-like', platform: 'windows', desktop: true, uiMode: 'sketch' }

let root: Root | undefined
const editors: Editor[] = []

function makeEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function makeClosedVector(name: string, fillRule: 'nonzero' | 'evenodd' = 'nonzero') {
  const v = node('vector', 20, 20, 100, 100)
  v.name = name
  v.network = pathNetwork('M 0 0 L 100 0 L 100 100 L 0 100 Z')
  v.network.fillRule = fillRule
  v.fills = [paint('#0d99ff')]
  return v
}

function makeOpenVector(name: string) {
  const v = node('vector', 10, 10, 80, 40)
  v.name = name
  v.network = pathNetwork('M 0 0 L 40 40 L 80 0')
  v.strokes = [stroke()]
  return v
}

function setNativeInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  if ('setSelectionRange' in el) el.setSelectionRange(value.length, value.length)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function setNativeSelectValue(el: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function makeKeyEvent(
  key: string,
  init: KeyboardEventInit & { code?: string; keyCode?: number; target?: EventTarget | null } = {},
) {
  const code = init.code ?? (key.length === 1 && /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : key)
  const target = init.target ?? document.body
  const preventDefault = vi.fn()
  return {
    key,
    code,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    keyCode: init.keyCode ?? 0,
    target,
    preventDefault,
    ...init,
  }
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  if (!HTMLElement.prototype.scrollTo) {
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: () => {} })
  }
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  shortcutPreference.set('sketch-like')
  resetAgentDockForTests()
  document.body.innerHTML = ''
})

afterEach(async () => {
  if (root) {
    await act(async () => { root?.unmount() })
    root = undefined
  }
  editors.splice(0).forEach(ed => ed.dispose())
  resetAgentDockForTests()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Issue #2240: Sketch 2026.4.1 In-App Agents, ⌃J/⌘J, and layer:<ID> inline layer pills', () => {
  test('DesignAgentDock handles AGENT_TARGET_EVENT without DesignAgentLauncher mounted (Sketch PageList AI fix)', async () => {
    const doc = blank('Sketch Agents Page')
    const editor = makeEditor(doc)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)

    await act(async () => {
      root!.render(<DesignAgentDock editor={editor} />)
    })
    expect(getAgentDock().open).toBe(false)

    // Dispatch target event as Sketch PageList AI button does — no DesignAgentLauncher mounted.
    await act(async () => {
      requestAgentTarget({ pageId: doc.pages[0].id, prompt: '帮我优化页面排版', send: false })
    })
    expect(getAgentDock().open).toBe(true)
    expect(getAgentDock().initial?.pageId).toBe(doc.pages[0].id)
    expect(document.querySelector<HTMLElement>('#design-agent-dock')?.hidden).toBe(false)

    // When disabled is true, dock closes and ignores target events cleanly.
    await act(async () => {
      root!.render(<DesignAgentDock editor={editor} disabled />)
    })
    expect(getAgentDock().open).toBe(false)
    await act(async () => {
      requestAgentTarget({ pageId: doc.pages[0].id, prompt: 'ignored', send: false })
    })
    expect(getAgentDock().open).toBe(false)
  })

  test('layer-references helpers parse escaped labels, list selected layers first, and serialize Sketch 2026 context', () => {
    const doc = blank('Layer Refs')
    const hero = node('frame', 0, 0, 390, 844); hero.name = 'Hero [Main]'
    const badge = node('rectangle', 20, 20, 80, 32); badge.name = 'Primary CTA'
    const icon = node('frame', 120, 20, 48, 48); icon.name = 'Brand Mark'; icon.graphic = true
    hero.children = [badge.id, icon.id]
    doc.nodes[hero.id] = hero
    doc.nodes[badge.id] = badge
    doc.nodes[icon.id] = icon
    doc.pages[0].children = [hero.id]

    const formatted = formatLayerRef(hero.name, hero.id)
    expect(formatted).toBe(`[Hero \\[Main\\]](layer:${hero.id})`)
    expect(parseLayerRefs(`Check ${formatted} and [CTA](layer:${badge.id})`)).toMatchObject([
      { label: 'Hero [Main]', id: hero.id, start: 6, end: 6 + formatted.length },
      { label: 'CTA', id: badge.id, start: 6 + formatted.length + 5, end: 6 + formatted.length + 5 + `[CTA](layer:${badge.id})`.length },
    ])

    expect(activeAtMention('Inspect @pri', 12)).toEqual({ query: 'pri', start: 8, end: 12 })
    expect(activeAtMention('email@example.com', 17)).toBeNull()

    const list = listMentionableLayers(doc, doc.pages[0].id, [badge.id], '', 'sketch')
    expect(list[0].id).toBe(badge.id)
    expect(list[0].selected).toBe(true)
    const iconEntry = list.find(item => item.id === icon.id)
    expect(iconEntry?.kindLabel).toBe('Graphic')

    const block = buildLayerContextBlock(doc, [badge.id], [badge.id, icon.id], 'sketch')
    expect(block).toContain('Sketch 2026')
    expect(block).toContain(`layer:${badge.id}`)
    expect(block).toContain('selection=true')
    expect(block).toContain(`layer:${icon.id}`)
    expect(block).toContain('Graphic')
  })

  test('DesignAgentPanel inserts layer:<ID> pills, navigates on click, reports missing layers, and uses Sketch MCP naming', async () => {
    const doc = blank('Agent Pills')
    const hero = node('frame', 0, 0, 400, 300); hero.name = 'Hero Frame'
    const cta = node('rectangle', 24, 24, 140, 44); cta.name = 'CTA Button'
    const gone = node('rectangle', 200, 24, 60, 40); gone.name = 'Old Badge'
    hero.children = [cta.id, gone.id]
    doc.nodes[hero.id] = hero
    doc.nodes[cta.id] = cta
    doc.nodes[gone.id] = gone
    doc.pages[0].children = [hero.id]

    const editor = makeEditor(doc)
    editor.select([cta.id])
    const revealSpy = vi.spyOn(editor, 'requestReveal')

    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    setAgentDockOpen(true)

    await act(async () => {
      root!.render(<DesignAgentDock editor={editor} />)
    })

    // Click insert-layer-ref-btn to insert selected layer pill into composer
    const insertBtn = document.querySelector<HTMLButtonElement>('[data-testid="insert-layer-ref-btn"]')!
    expect(insertBtn).not.toBeNull()
    await act(async () => { insertBtn.click() })
    const input = document.querySelector<HTMLTextAreaElement>('textarea')!
    expect(input.value).toContain(`[CTA Button](layer:${cta.id})`)
    const pillBar = document.querySelector('.nomi-layer-pill-bar:not(.nomi-context-pill-bar)')
    expect(pillBar?.textContent).toContain('CTA Button')

    // Click composer pill focuses and selects/reveals layer on canvas
    await act(async () => { editor.clearSelection() })
    const chipBtn = pillBar!.querySelector<HTMLButtonElement>('.nomi-layer-pill')!
    await act(async () => { chipBtn.click() })
    expect(editor.state.selection).toEqual([cta.id])
    expect(revealSpy).toHaveBeenCalledWith([cta.id])

    // Test @ mention autocomplete insertion
    await act(async () => {
      setNativeInputValue(input, 'Check @Hero')
      input.setSelectionRange(11, 11)
      input.dispatchEvent(new KeyboardEvent('keyup', { key: 'o', bubbles: true }))
    })
    const mentionList = document.querySelector('.nomi-layer-mention-palette')
    expect(mentionList).not.toBeNull()
    const mentionOpt = mentionList!.querySelector<HTMLButtonElement>('button')!
    await act(async () => {
      mentionOpt.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    })
    expect(input.value).toContain(`[Hero Frame](layer:${hero.id})`)

    // Test missing layer pill yields explicit non-silent status notice
    await act(async () => {
      setNativeInputValue(input, `[Old Badge](layer:${gone.id})`)
    })
    await act(async () => {
      editor.change('Delete old badge', draft => {
        delete draft.nodes[gone.id]
        draft.nodes[hero.id].children = draft.nodes[hero.id].children.filter(id => id !== gone.id)
      })
    })
    await act(async () => {
      const missingBtn = document.querySelector<HTMLButtonElement>('.nomi-layer-pill-bar:not(.nomi-context-pill-bar) .nomi-layer-pill')!
      expect(missingBtn.classList.contains('is-missing')).toBe(true)
      missingBtn.click()
    })
    const notice = document.querySelector('.design-agent-layer-notice')
    expect(notice?.textContent).toContain('图层不存在或已移除')

    // /mcp in Sketch mode renders futureox-sketch-mcp instead of futureox-figma-mcp
    await act(async () => {
      setNativeInputValue(input, '/mcp')
    })
    const form = input.closest('form')!
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    const panelText = document.querySelector('#design-agent-dock')?.textContent ?? ''
    expect(panelText).toContain('futureox-sketch-mcp')
    expect(panelText).not.toContain('futureox-figma-mcp')
  })

  test('⌃J / ⌘J shortcuts, SketchWindowTools Agents button, and ⌘K Command Bar MCP/Agent entries work cleanly', async () => {
    const doc = blank('Sketch Shortcuts')
    const editor = makeEditor(doc)
    const actions: SketchWorkspaceAction[] = []
    const unbind = bindSketchWorkspaceActions(editor, action => actions.push(action))

    // Resolution on macOS and Windows
    expect(resolveShortcut(makeKeyEvent('j', { code: 'KeyJ', ctrlKey: true }), sketchMac)?.command).toBe('sketch-toggle-agents')
    expect(resolveShortcut(makeKeyEvent('j', { code: 'KeyJ', metaKey: true }), sketchMac)?.command).toBe('sketch-start-agent-session')
    expect(resolveShortcut(makeKeyEvent('j', { code: 'KeyJ', ctrlKey: true, altKey: true }), sketchWin)?.command).toBe('sketch-toggle-agents')
    expect(resolveShortcut(makeKeyEvent('j', { code: 'KeyJ', ctrlKey: true }), sketchWin)?.command).toBe('sketch-start-agent-session')

    // Command bar shortcut recorder refuses overriding Mod+J and Mod+Alt+P
    expect(recordSketchCommandBar(makeKeyEvent('j', { code: 'KeyJ', metaKey: true }))).toBeUndefined()
    expect(recordSketchCommandBar(makeKeyEvent('p', { code: 'KeyP', metaKey: true, altKey: true }))).toBeUndefined()

    // Dispatch honors IME composing / editable input guards
    const editable = document.createElement('input')
    document.body.append(editable)
    expect(await dispatchEditorShortcut(editor, makeKeyEvent('j', { code: 'KeyJ', ctrlKey: true, target: editable }), sketchMac)).toBe(false)
    expect(await dispatchEditorShortcut(editor, makeKeyEvent('j', { code: 'KeyJ', metaKey: true, isComposing: true }), sketchMac)).toBe(false)
    expect(actions).toEqual([])

    // Dispatch triggers bound workspace actions
    expect(await dispatchEditorShortcut(editor, makeKeyEvent('j', { code: 'KeyJ', ctrlKey: true }), sketchMac)).toBe(true)
    expect(await dispatchEditorShortcut(editor, makeKeyEvent('j', { code: 'KeyJ', metaKey: true }), sketchMac)).toBe(true)
    expect(actions).toEqual(['toggle-agents', 'start-agent-session'])

    // Command Bar (⌘K) exposes Agents & MCP Server entries in Sketch mode
    const entries = commandSearchEntries(editor, sketchMac, 'zh-CN')
    for (const id of ['sketch-toggle-agents', 'sketch-start-agent-session', 'sketch-start-mcp-server', 'sketch-stop-mcp-server']) {
      const entry = entries.find(e => e.id === id)
      expect(entry, `⌘K entry ${id}`).toBeDefined()
      await runCommandSearch(editor, entry!, sketchMac)
    }
    expect(actions).toEqual([
      'toggle-agents',
      'start-agent-session',
      'toggle-agents',
      'start-agent-session',
      'start-mcp-server',
      'stop-mcp-server',
    ])

    // SketchWindowTools renders visible Agents toggle button & template insert callbacks
    const onToggleAgents = vi.fn()
    const onStartAgentSession = vi.fn()
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <SketchWindowTools
          editor={editor}
          disabled={false}
          onPresets={() => {}}
          onImages={() => {}}
          onSystems={() => {}}
          onShapeBuilder={() => {}}
          onSection={() => {}}
          onEditText={() => {}}
          onToggleAgents={onToggleAgents}
          onStartAgentSession={onStartAgentSession}
        />,
      )
    })
    const toggleBtn = document.querySelector<HTMLButtonElement>('[data-testid="sketch-agents-toggle"]')!
    expect(toggleBtn).not.toBeNull()
    await act(async () => { toggleBtn.click() })
    expect(onToggleAgents).toHaveBeenCalledTimes(1)

    unbind()
  })
})

describe('Issue #2245: Sketch 2026.4.1 Assets View templates, Grid/List, and Show Prototyping [⌥⌘P]', () => {
  test('SketchInsertionDialog inserts cloned Frame Template & Graphic Template without sketchTemplate flag', async () => {
    const doc = blank('Template Insertion')
    doc.schemaVersion = 38
    const frameTpl = node('frame', 0, 0, 320, 200); frameTpl.name = 'Mobile Card'; frameTpl.sketchTemplate = true
    const child = node('rectangle', 16, 16, 100, 40); child.name = 'Header'
    frameTpl.children = [child.id]
    const graphicTpl = node('frame', 400, 0, 64, 64); graphicTpl.name = 'App Icon'; graphicTpl.graphic = true; graphicTpl.sketchTemplate = true
    doc.nodes[frameTpl.id] = frameTpl
    doc.nodes[child.id] = child
    doc.nodes[graphicTpl.id] = graphicTpl
    doc.pages[0].children = [frameTpl.id, graphicTpl.id]

    const editor = makeEditor(doc)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)

    const onClose = vi.fn()
    await act(async () => {
      root!.render(
        <SketchInsertionDialog
          editor={editor}
          anchor={{ documentId: doc.id, page: doc.pages[0].id, generation: editor.sessionGeneration, point: { x: 200, y: 300 }, kind: 'frame-template' }}
          onClose={onClose}
        />,
      )
    })
    const frameOption = document.querySelector<HTMLButtonElement>(`section[role="dialog"] [role="listbox"] [role="option"][data-value="${frameTpl.id}"]`)!
    expect(frameOption).not.toBeNull()
    expect(frameOption.textContent).toContain('Mobile Card')
    await act(async () => frameOption.click())
    expect(frameOption.getAttribute('aria-selected')).toBe('true')
    const submitFrame = document.querySelector<HTMLButtonElement>('section[role="dialog"] button[type="submit"]')!
    await act(async () => { submitFrame.click() })
    expect(onClose).toHaveBeenCalledTimes(1)
    const insertedFrameId = editor.state.selection[0]
    expect(insertedFrameId).not.toBe(frameTpl.id)
    const insertedFrame = editor.state.doc.nodes[insertedFrameId]
    expect(insertedFrame.kind).toBe('frame')
    expect(insertedFrame.sketchTemplate).toBeUndefined()
    expect(insertedFrame.children).toHaveLength(1)
    expect(insertedFrame.children[0]).not.toBe(child.id)

    // Graphic template insertion
    await act(async () => {
      root!.render(
        <SketchInsertionDialog
          editor={editor}
          anchor={{ documentId: doc.id, page: doc.pages[0].id, generation: editor.sessionGeneration, point: { x: 500, y: 300 }, kind: 'graphic-template' }}
          onClose={onClose}
        />,
      )
    })
    const graphicOption = document.querySelector<HTMLButtonElement>(`section[role="dialog"] [role="listbox"] [role="option"][data-value="${graphicTpl.id}"]`)!
    expect(graphicOption).not.toBeNull()
    expect(graphicOption.textContent).toContain('App Icon')
    await act(async () => graphicOption.click())
    expect(graphicOption.getAttribute('aria-selected')).toBe('true')
    const submitGraphic = document.querySelector<HTMLButtonElement>('section[role="dialog"] button[type="submit"]')!
    await act(async () => { submitGraphic.click() })
    const insertedGraphicId = editor.state.selection[0]
    const insertedGraphic = editor.state.doc.nodes[insertedGraphicId]
    expect(insertedGraphic.graphic).toBe(true)
    expect(insertedGraphic.sketchTemplate).toBeUndefined()

    // Undo cleanly removes inserted graphic template
    editor.undo()
    expect(editor.state.doc.nodes[insertedGraphicId]).toBeUndefined()
  })

  test('SketchComponentsView supports controlled viewMode and all 6 category tabs', async () => {
    const doc = blank('Assets View')
    const editor = makeEditor(doc)
    const onCategory = vi.fn()
    const onViewMode = vi.fn()
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)

    const searchField = React.createRef<HTMLInputElement>()
    await act(async () => {
      root!.render(
        <SketchComponentsView
          document={editor.authoredDocument}
          editor={editor}
          category="symbols"
          onCategory={onCategory}
          searchField={searchField}
          onInsert={() => {}}
          viewMode="list"
          onViewMode={onViewMode}
        />,
      )
    })
    const tabs = document.querySelectorAll('[role="tab"]')
    expect(tabs).toHaveLength(6)
    const sizeSelect = document.querySelector<HTMLButtonElement>('button[aria-label="缩略图大小"], button[aria-label="Thumbnail size"]')!
    expect(sizeSelect).not.toBeNull()
    expect(document.querySelector('select[aria-label="缩略图大小"], select[aria-label="Thumbnail size"]')).toBeNull()
    expect(sizeSelect.getAttribute('role')).toBe('combobox')
    expect(sizeSelect.textContent).toContain('紧凑')
    await act(async () => { sizeSelect.click() })
    const sizeMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="缩略图大小"], [role="listbox"][aria-label="Thumbnail size"]')!
    expect(sizeMenu).not.toBeNull()
    expect([...sizeMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => [option.dataset.value, option.textContent])).toEqual([
      ['list', '紧凑'],
      ['grid', '标准'],
    ])
    await act(async () => { sizeMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="grid"]')!.click() })
    expect(document.querySelector('[role="listbox"][aria-label="缩略图大小"], [role="listbox"][aria-label="Thumbnail size"]')).toBeNull()
    expect(onViewMode).toHaveBeenCalledWith('grid')
  })

  test('Show Prototyping [⌥⌘P] persists via interfacePreference, ViewControls, shortcut, and ⌘K Command Bar', async () => {
    const doc = blank('Show Prototyping')
    const editor = makeEditor(doc)
    expect(interfacePreference.getSnapshot().sketchPrototyping).toBe(false)

    // Keyboard shortcut ⌥⌘P toggles sketchPrototyping
    expect(resolveShortcut(makeKeyEvent('p', { code: 'KeyP', metaKey: true, altKey: true }), sketchMac)?.command).toBe('sketch-show-prototyping')
    expect(await dispatchEditorShortcut(editor, makeKeyEvent('p', { code: 'KeyP', metaKey: true, altKey: true }), sketchMac)).toBe(true)
    expect(interfacePreference.getSnapshot().sketchPrototyping).toBe(true)

    // Command Bar entry toggles it back off
    const entry = commandSearchEntries(editor, sketchMac, 'zh-CN').find(e => e.id === 'sketch-show-prototyping')!
    expect(entry).toBeDefined()
    await runCommandSearch(editor, entry, sketchMac)
    expect(interfacePreference.getSnapshot().sketchPrototyping).toBe(false)

    // ViewControls renders Sketch "Show Prototyping" checkbox and toggles it
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <PendingEditContext.Provider value={editor}>
          <ViewControls editor={editor} size={{ width: 960, height: 640 }} fit={() => {}} />
        </PendingEditContext.Provider>,
      )
    })
    const checkbox = [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
      .find(input => input.closest('label')?.textContent?.includes('显示原型'))!
    expect(checkbox).toBeDefined()
    expect(checkbox.checked).toBe(false)
    await act(async () => { checkbox.click() })
    expect(interfacePreference.getSnapshot().sketchPrototyping).toBe(true)
  })
})

describe('Issue #2246: Sketch Fade inspector header, ⌘K & shared style Fade/Motion/Zoom/Glass, and Vector Fill Rule', () => {
  test('Sketch Inspector always shows collapsible Fade header with + add, checkbox toggle, and - remove', async () => {
    const doc = blank('Fade Inspector')
    const rect = node('rectangle', 20, 20, 160, 100); rect.name = 'Card'
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = makeEditor(doc)
    editor.select([rect.id])

    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const renderInspector = async () => {
      await act(async () => {
        root!.render(
          <PendingEditContext.Provider value={editor}>
            <Inspector editor={editor} />
          </PendingEditContext.Provider>,
        )
      })
    }
    await renderInspector()

    // On-demand (#8137): empty shape omits empty Fade placeholder; adding Fade via Effects + mounts the section with toggle and remove controls.
    const fadeSection = () => document.querySelector<HTMLElement>('[data-property-section="fade"]')
    expect(fadeSection()).toBeNull()
    expect(editor.state.doc.nodes[rect.id].sketchFade).toBeUndefined()
    const addEffectTrigger = document.querySelector<HTMLButtonElement>('[data-property-section="blur"] button[aria-label="添加效果"]')!
    expect(addEffectTrigger).not.toBeNull()
    await act(async () => { addEffectTrigger.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="添加效果"] [role="option"][data-value="fade"]')!.click()
    })
    await renderInspector()
    expect(fadeSection()).not.toBeNull()
    expect(editor.state.doc.nodes[rect.id].sketchFade?.enabled).toBe(true)

    // Toggle Fade enabled checkbox
    const toggleCheck = fadeSection()!.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label="启用渐隐"]')!
    expect(toggleCheck.checked).toBe(true)
    await act(async () => { toggleCheck.click() })
    await renderInspector()
    expect(editor.state.doc.nodes[rect.id].sketchFade?.enabled).toBe(false)

    // Remove Fade via '-' button
    const removeBtn = fadeSection()!.querySelector<HTMLButtonElement>('button[aria-label="移除渐隐"]')!
    await act(async () => { removeBtn.click() })
    await renderInspector()
    expect(editor.state.doc.nodes[rect.id].sketchFade).toBeUndefined()

    // Undo restores Fade
    await act(async () => { editor.undo() })
    expect(editor.state.doc.nodes[rect.id].sketchFade).toBeDefined()
  })

  test('⌘K Command Bar and editor-commands add Fade and Motion & Zoom Blur undoably', async () => {
    const doc = blank('Quick Effects')
    const rect = node('rectangle', 10, 10, 120, 80)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = makeEditor(doc)
    editor.select([rect.id])

    const entries = commandSearchEntries(editor, sketchMac, 'zh-CN')
    const addFade = entries.find(e => e.id === 'effect-add-fade')!
    const addMotion = entries.find(e => e.id === 'effect-add-motion-blur')!
    expect(addFade).toBeDefined()
    expect(addMotion).toBeDefined()

    await runCommandSearch(editor, addFade, sketchMac)
    expect(editor.state.doc.nodes[rect.id].sketchFade?.enabled).toBe(true)
    expect(editor.state.doc.schemaVersion).toBeGreaterThanOrEqual(38)

    await runCommandSearch(editor, addMotion, sketchMac)
    expect(editor.state.doc.nodes[rect.id].effects.some(fx => fx.kind === 'motion-blur')).toBe(true)

    // Sketch allows one blur/glass slot per layer; undo motion-blur then verify sketch-add-glass adds Glass cleanly
    editor.undo()
    expect(editor.state.doc.nodes[rect.id].effects.some(fx => fx.kind === 'motion-blur')).toBe(false)
    await dispatchEditorCommand(editor, 'sketch-add-glass')
    const addedGlass = editor.state.doc.nodes[rect.id].effects.find(fx => fx.kind === 'glass')
    expect(addedGlass).toBeTruthy()
    expect(addedGlass?.sketchBackdrop).toBe(true)
    expect(addedGlass?.glass?.material).toBe('clear')

    editor.undo()
    expect(editor.state.doc.nodes[rect.id].effects.some(fx => fx.kind === 'glass')).toBe(false)
    editor.undo()
    expect(editor.state.doc.nodes[rect.id].sketchFade).toBeUndefined()
  })

  test('SketchSharedStyleEditor edits Motion Blur, Zoom Blur, Glass, and Fade with linked-layer sync and .fd roundtrip', async () => {
    const doc = blank('Shared Style 2026')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    const a = node('rectangle', 10, 10, 100, 100); a.name = 'A'
    const b = node('rectangle', 140, 10, 100, 100); b.name = 'B'
    const motion = effect('motion-blur'); motion.radius = 12; motion.motionAngle = 0
    a.effects = [motion]
    a.sketchFade = defaultSketchFade()
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.pages[0].children = [a.id, b.id]
    const editor = makeEditor(doc)
    editor.select([a.id])

    // Create shared layer style capturing motion-blur + sketchFade (same transaction as SketchLayerStyle)
    const styleId = crypto.randomUUID()
    editor.change('Create Hero Style', draft => {
      const source = draft.nodes[a.id]
      draft.designSystem!.styles[styleId] = captureLayerStyle(source, 'Hero Style')
      writeSharedStyleFade(draft, styleId, source.sketchFade)
      source.styleRefs = { ...source.styleRefs, fills: styleId }
      delete source.sketchLayerStyleOverridden
    })
    expect(readSharedStyleFade(editor.authoredDocument, styleId)?.enabled).toBe(true)

    // Apply shared layer style to B — B receives both motion-blur and sketchFade
    editor.change('Apply Hero Style to B', draft => {
      applySketchLayerStyle(draft.nodes[b.id], styleId, draft.designSystem!.styles[styleId], draft)
    })
    expect(editor.authoredDocument.nodes[b.id].effects[0]?.kind).toBe('motion-blur')
    expect(editor.authoredDocument.nodes[b.id].sketchFade?.enabled).toBe(true)

    // Render SketchSharedStyleEditor and verify motion-blur is unlocked and switchable to zoom-blur / glass
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const renderEditor = async () => {
      await act(async () => {
        root!.render(
          <PendingEditContext.Provider value={editor}>
            <SketchSharedStyleEditor doc={editor.authoredDocument} id={styleId} editor={editor} en={true} disabled={false} />
          </PendingEditContext.Provider>,
        )
      })
    }
    await renderEditor()

    const effectTrigger = () => document.querySelector<HTMLButtonElement>('button[aria-label="Effect type"]')!
    const kindSelect = effectTrigger()
    expect(kindSelect).not.toBeNull()
    expect(kindSelect.disabled).toBe(false)
    expect(kindSelect.dataset.value).toBe('motion-blur')
    const chooseKind = async (value: string) => {
      await act(async () => effectTrigger().click())
      const option = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')].find(item => item.dataset.value === value)
      expect(option).toBeTruthy()
      await act(async () => option!.click())
    }
    // Motion blur Angle field is rendered
    expect(document.querySelector('input[aria-label="Angle"]')).not.toBeNull()

    // Switch effect 1 to zoom-blur — Zoom Blur origin X/Y rendered and propagated to A and B
    await chooseKind('zoom-blur')
    await renderEditor()
    expect(editor.authoredDocument.nodes[b.id].effects[0]?.kind).toBe('zoom-blur')
    expect(document.querySelector('input[aria-label="Origin X"]')).not.toBeNull()
    expect(document.querySelector('input[aria-label="Origin Y"]')).not.toBeNull()

    // Switch effect 1 to glass — Glass parameters rendered and propagated
    await chooseKind('glass')
    await renderEditor()
    expect(editor.authoredDocument.nodes[b.id].effects[0]?.kind).toBe('glass')
    expect(document.querySelector('input[aria-label="Refraction"]')).not.toBeNull()
    expect(document.querySelector('input[aria-label="Dispersion"]')).not.toBeNull()

    // Fade section in Shared Style Editor toggles and removes Fade across linked layers
    const fadeToggle = document.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label="Enable Fade"]')!
    expect(fadeToggle.checked).toBe(true)
    await act(async () => { fadeToggle.click() })
    await renderEditor()
    expect(editor.authoredDocument.nodes[a.id].sketchFade?.enabled).toBe(false)
    expect(editor.authoredDocument.nodes[b.id].sketchFade?.enabled).toBe(false)

    // Update shared style back from node A with re-enabled Fade
    await act(async () => {
      editor.change('Re-enable A Fade', draft => {
        draft.nodes[a.id].sketchFade!.enabled = true
      })
      editor.select([a.id])
    })
    expect(updateSketchLayerStyle(editor, styleId)).toBe(true)
    expect(editor.authoredDocument.nodes[b.id].sketchFade?.enabled).toBe(true)

    // Specimen validation + real WASM .fd encode/decode round-trip pass without schema/serde errors
    const specimen = styleSpecimen(editor.authoredDocument, styleId)
    expect(specimen.doc.nodes[specimen.id].sketchFade?.enabled).toBe(true)
    expect(() => validateDocument(specimen.doc)).not.toThrow()
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
    const decoded = parseDocumentJson(forma_decode_json(forma_encode_json(JSON.stringify(editor.authoredDocument)))) as DesignDocument
    expect(readSharedStyleFade(decoded, styleId)?.enabled).toBe(true)
    expect(decoded.nodes[b.id].effects[0]?.kind).toBe('glass')
    expect(decoded.nodes[b.id].sketchFade?.enabled).toBe(true)
  })

  test('Vector Fill Rule appears for closed vectors (single, multi-select mixed, vector-edit), omits open paths, and supports undo/redo', async () => {
    const doc = blank('Fill Rule')
    const closedA = makeClosedVector('Donut A', 'nonzero')
    const closedB = makeClosedVector('Donut B', 'evenodd')
    const lockedClosed = makeClosedVector('Locked Donut', 'nonzero'); lockedClosed.locked = true
    const openPath = makeOpenVector('Open Line')
    doc.nodes[closedA.id] = closedA
    doc.nodes[closedB.id] = closedB
    doc.nodes[lockedClosed.id] = lockedClosed
    doc.nodes[openPath.id] = openPath
    doc.pages[0].children = [closedA.id, closedB.id, lockedClosed.id, openPath.id]

    expect(hasClosedVectorPath(closedA)).toBe(true)
    expect(hasClosedVectorPath(openPath)).toBe(false)
    expect(readVectorFillRule(closedA)).toBe('nonzero')
    expect(readVectorFillRule(closedB)).toBe('evenodd')
    expect(readVectorFillRule(openPath)).toBeUndefined()

    const editor = makeEditor(doc)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const renderInspector = async () => {
      await act(async () => {
        root!.render(
          <PendingEditContext.Provider value={editor}>
            <Inspector editor={editor} />
          </PendingEditContext.Provider>,
        )
      })
    }

    // Open vector does NOT show Fill Rule control
    await act(async () => { editor.select([openPath.id]) })
    await renderInspector()
    expect(document.querySelector('[data-testid="vector-fill-rule"]')).toBeNull()

    // Closed vector shows Fill Rule in Sketch normal mode
    await act(async () => { editor.select([closedA.id]) })
    await renderInspector()
    // #3526: the single-layer inspector fill rule is an in-app listbox, not a native <select>.
    expect(document.querySelector('[data-testid="vector-fill-rule"] select')).toBeNull()
    const selectA = document.querySelector<HTMLButtonElement>('[data-testid="vector-fill-rule-select"]')!
    expect(selectA).not.toBeNull()
    expect(selectA.getAttribute('aria-haspopup')).toBe('listbox')
    expect(selectA.textContent).toContain('非零')
    await act(async () => { selectA.click() })
    const evenOddOption = document.querySelector<HTMLButtonElement>('[data-testid="vector-fill-rule-menu"] [role="option"][data-value="evenodd"]')!
    expect(evenOddOption).not.toBeNull()
    await act(async () => { evenOddOption.click() })
    expect(editor.state.doc.nodes[closedA.id].network?.fillRule).toBe('evenodd')

    // Single-step undo/redo restores Fill Rule
    await act(async () => { editor.undo() })
    expect(editor.state.doc.nodes[closedA.id].network?.fillRule).toBe('nonzero')
    await act(async () => { editor.redo() })
    expect(editor.state.doc.nodes[closedA.id].network?.fillRule).toBe('evenodd')

    // Sketch vector-edit mode (SketchPointControls) ALSO exposes Fill Rule
    await act(async () => { editor.set({ tool: 'vector' }) })
    await renderInspector()
    const vecSelect = document.querySelector<HTMLButtonElement>('[data-testid="sketch-point-controls"] [data-testid="vector-fill-rule"] button[aria-label="填充规则"]')!
    expect(vecSelect).not.toBeNull()
    expect(vecSelect.dataset.value).toBe('evenodd')
    const chooseFillRule = async (trigger: HTMLButtonElement, value: string) => {
      await act(async () => trigger.click())
      const option = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')].find(item => item.dataset.value === value)
      expect(option).toBeTruthy()
      await act(async () => option!.click())
    }
    await chooseFillRule(vecSelect, 'nonzero')
    expect(editor.state.doc.nodes[closedA.id].network?.fillRule).toBe('nonzero')
    await act(async () => { editor.set({ tool: 'select' }) })

    // A locked mixed selection is disabled by the Sketch inspector scope.
    // Verify the real user boundary before editing the unlocked pair.
    await act(async () => { editor.select([closedA.id, closedB.id, lockedClosed.id]) })
    expect(selectionFillRuleState(editor.state.doc, editor.state.selection, editor.parentMap()).value).toBe('mixed')
    await renderInspector()
    const multiTrigger = () => document.querySelector<HTMLButtonElement>('[data-testid="vector-fill-rule"] button[aria-label="填充规则"]')!
    expect(multiTrigger()).not.toBeNull()
    expect(multiTrigger().dataset.value).toBe('mixed')
    expect(multiTrigger().matches(':disabled')).toBe(true)
    const lockedSnapshot = editor.state.doc
    await act(async () => multiTrigger().click())
    expect(editor.state.doc).toBe(lockedSnapshot)
    expect(document.querySelector('[role="listbox"] [role="option"][data-value="evenodd"]')).toBeNull()

    await act(async () => { editor.select([closedA.id, closedB.id]) })
    await renderInspector()
    expect(multiTrigger().dataset.value).toBe('mixed')
    expect(multiTrigger().matches(':disabled')).toBe(false)
    await chooseFillRule(multiTrigger(), 'evenodd')
    expect(editor.state.doc.nodes[closedA.id].network?.fillRule).toBe('evenodd')
    expect(editor.state.doc.nodes[closedB.id].network?.fillRule).toBe('evenodd')
    // Locked vector remains untouched!
    expect(editor.state.doc.nodes[lockedClosed.id].network?.fillRule).toBe('nonzero')

    // Command Bar (⌘K) and editor-commands switch Fill Rule cleanly
    const nonzeroCmd = commandSearchEntries(editor, sketchMac, 'zh-CN').find(e => e.id === 'fill-rule-nonzero')!
    expect(nonzeroCmd).toBeDefined()
    await act(async () => { await runCommandSearch(editor, nonzeroCmd, sketchMac) })
    expect(editor.state.doc.nodes[closedA.id].network?.fillRule).toBe('nonzero')
    expect(editor.state.doc.nodes[closedB.id].network?.fillRule).toBe('nonzero')
    await act(async () => { await dispatchEditorCommand(editor, 'fill-rule-evenodd') })
    expect(editor.state.doc.nodes[closedA.id].network?.fillRule).toBe('evenodd')
  })
})
