// @vitest-environment jsdom
// Focused regression suite for legacy UI audit issues #5846, #5845, #2688, and #1948.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { CodeConnectHost } from './CodeConnectPanel'
import { emptySystem } from './design-system'
import { requestOpenCodeConnect } from './code-connect'
import { commandSearchEntries, filterCommandSearch, runCommandSearch } from './command-search'
import { requestOpenPanel } from './command-search-copy'
import { translateAgent } from './design-ai/agent-english'
import type { DesktopBridge, DesktopEditorMenuState } from './desktop'
import { dispatchEditorShortcut, resolveEditorShortcut } from './editor-shortcuts'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, effect, node } from './model'
import { useNativeEditorMenu } from './native-editor-menu'
import { operationStatusText } from './operation-status-messages'
import { translateProfessional } from './professional-dialog-messages'
import { translateProperty } from './property-interface-messages'
import { shortcutReferenceTitle } from './ShortcutReference'
import type { ShortcutContext, ShortcutKey } from './shortcut-profiles'
import { paperDocument } from './sketch-appearance'
import { sketchMenuCapabilities } from './sketch-menu-capabilities'
import { bindSketchWorkspaceActions, type SketchWorkspaceAction } from './sketch-workspace-actions'
import { requestTextLinkDialog, TextLinkDialog } from './TextLinkDialog'
import { localizedToolCommands } from './tool-registry'
import { reconcileUiModeTool } from './ui-mode-switch-cleanup'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let editor: Editor | undefined
let mountHost: HTMLDivElement | undefined

beforeEach(() => {
  interfacePreference.reset()
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  mountHost?.remove()
  mountHost = undefined
  document.body.replaceChildren()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

async function renderNode(element: React.ReactElement) {
  mountHost = document.createElement('div')
  document.body.append(mountHost)
  root = createRoot(mountHost)
  await act(async () => { root?.render(element) })
}

function keyEvent(key: string, extra: Partial<ShortcutKey> = {}): ShortcutKey {
  return {
    key,
    code: key.length === 1 && /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    ...extra,
  }
}

describe('#5846 Figma <-> Sketch layout isolation and Liquid Glass tintColor parity', () => {
  test('CodeConnectHost closes on Figma -> Sketch switch and ignores open events while in Sketch', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Code Connect Switch')
    const comp = node('frame', 0, 0, 120, 40)
    comp.name = 'PrimaryButton'
    comp.component = { variants: {}, properties: {} }
    doc.nodes[comp.id] = comp
    doc.pages[0].children = [comp.id]
    editor = new Editor(doc)

    await renderNode(<CodeConnectHost editor={editor} />)
    await act(async () => { requestOpenCodeConnect({ nodeId: comp.id }) })
    expect(document.querySelector('[data-testid="code-connect-dialog"]')).not.toBeNull()

    // Switching to Sketch immediately dismisses the Figma-only Code Connect modal.
    await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
    expect(document.querySelector('[data-testid="code-connect-dialog"]')).toBeNull()

    // While in Sketch, neither Code Connect open channel may mount the modal.
    await act(async () => {
      requestOpenCodeConnect({ nodeId: comp.id })
      requestOpenPanel('code-connect')
    })
    expect(document.querySelector('[data-testid="code-connect-dialog"]')).toBeNull()
  })

  test('TextLinkDialog closes on layout switch, Shape Builder resets on Figma -> Sketch, and Liquid Glass tintColor is preserved in both layouts', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Layout Cleanup & Glass')
    const text = node('text', 10, 10, 120, 30)
    text.text = 'Hello'
    const card = node('rectangle', 20, 60, 180, 120)
    const glass = effect('glass')
    glass.glass = {
      bevelSize: 12, splay: 0.4, material: 'tinted', tintColor: '#1d4ed8',
      depth: 10, refraction: 0.6, dispersion: 0.1, lightAngle: 45, lightIntensity: 0.8,
    }
    card.effects = [glass]
    doc.nodes[text.id] = text
    doc.nodes[card.id] = card
    doc.pages[0].children = [text.id, card.id]
    editor = new Editor(doc)

    // TextLinkDialog closes on Figma -> Sketch switch.
    await renderNode(<TextLinkDialog editor={editor} />)
    await act(async () => { requestTextLinkDialog(editor!, [text.id], 'https://example.com') })
    expect(document.querySelector('.text-link-dialog')).not.toBeNull()
    await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
    expect(document.querySelector('.text-link-dialog')).toBeNull()

    // Shape Builder tool resets to select in Sketch mode.
    editor.set({ tool: 'shape-builder' })
    reconcileUiModeTool(editor, 'sketch')
    expect(editor.state.tool).toBe('select')

    // Liquid Glass tintColor is identical across Figma and Sketch projections.
    const figmaView = paperDocument(editor.state.doc, editor.state.page, undefined)
    const sketchView = paperDocument(editor.state.doc, editor.state.page, '#f5f5f5')
    expect(figmaView.nodes[card.id].effects[0].glass?.tintColor).toBe('#1d4ed8')
    expect(sketchView.nodes[card.id].effects[0].glass?.tintColor).toBe('#1d4ed8')
  })
})

describe('#5845 Sketch native menu capabilities, shortcuts, and Command Bar commands', () => {
  test('sketchMenuCapabilities and useNativeEditorMenu gate empty selection, selection types, and Assets view', async () => {
    const doc = blank('Sketch Capabilities')
    const rect1 = node('rectangle', 10, 10, 100, 80)
    const rect2 = node('rectangle', 140, 10, 100, 80)
    const label = node('text', 10, 120, 120, 30)
    label.text = 'Title'
    doc.nodes[rect1.id] = rect1
    doc.nodes[rect2.id] = rect2
    doc.nodes[label.id] = label
    doc.pages[0].children = [rect1.id, rect2.id, label.id]
    editor = new Editor(doc)

    // Empty selection on canvas: canvas tools on, all selection/type actions off.
    const emptyCaps = sketchMenuCapabilities(editor, true)
    expect(emptyCaps.canvas).toBe(true)
    expect(emptyCaps.canInsert).toBe(true)
    expect(emptyCaps.hasPageLayers).toBe(true)
    expect(emptyCaps.hasSelection).toBe(false)
    expect(emptyCaps.mutable).toBe(false)
    expect(emptyCaps.canBoolean).toBe(false)
    expect(emptyCaps.canAlign).toBe(false)
    expect(emptyCaps.canConvertToHotspot).toBe(false)
    expect(emptyCaps.canText).toBe(false)
    expect(emptyCaps.canEditSelection).toBe(false)

    editor.setMutationRestriction('Read only')
    expect(sketchMenuCapabilities(editor, true).canInsert).toBe(false)
    editor.setMutationRestriction(undefined)

    // Two rectangles selected: boolean/align/hotspot on, text off.
    editor.select([rect1.id, rect2.id])
    const twoRectCaps = sketchMenuCapabilities(editor, true)
    expect(twoRectCaps.hasSelection).toBe(true)
    expect(twoRectCaps.mutable).toBe(true)
    expect(twoRectCaps.canBoolean).toBe(true)
    expect(twoRectCaps.canAlign).toBe(true)
    expect(twoRectCaps.canConvertToHotspot).toBe(true)
    expect(twoRectCaps.canText).toBe(false)

    // Text layer selected: text formatting on, boolean off.
    editor.select([label.id])
    const textCaps = sketchMenuCapabilities(editor, true)
    expect(textCaps.canText).toBe(true)
    expect(textCaps.canBoolean).toBe(false)

    // Assets view (canvasReady = false) disables every canvas & selection menu even with a stale hidden selection.
    const published: DesktopEditorMenuState[] = []
    const desktop = {
      setEditorMenuState: vi.fn(async (state: DesktopEditorMenuState) => {
        published.push(state)
        return { status: 'ok' as const }
      }),
    } as unknown as DesktopBridge

    function MenuSyncHarness({ canvasReady }: { canvasReady: boolean }) {
      useNativeEditorMenu(editor!, desktop, 'sketch', true, canvasReady, true)
      return null
    }
    await renderNode(<MenuSyncHarness canvasReady={false} />)
    expect(published.length).toBeGreaterThan(0)
    const assetsState = published[published.length - 1]
    expect(assetsState.mode).toBe('sketch')
    expect(assetsState.enabled.rename).toBe(false)
    expect(assetsState.enabled.copy).toBe(false)
    expect(assetsState.sketchCapabilities?.canvas).toBe(false)
    expect(assetsState.sketchCapabilities?.canText).toBe(false)
    expect(assetsState.sketchCapabilities?.hasSelection).toBe(false)
  })

  test('#7643 protected pages allow canvas navigation but disable insertion', () => {
    const doc = blank('Protected canvas')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    doc.designSystem.sketchContainers = { figDocument: { source: 'figma', internalPages: [doc.pages[0].id] } }
    editor = new Editor(doc)
    expect(sketchMenuCapabilities(editor, true)).toMatchObject({ canvas: true, canInsert: false })
  })

  test('Option+Shift+Cmd+Up moves a nested non-stack Frame to parent instead of shrinking its height', async () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Nested Frame Move Up')
    const outer = node('frame', 0, 0, 400, 300)
    const inner = node('frame', 40, 40, 200, 120)
    outer.children = [inner.id]
    doc.nodes[outer.id] = outer
    doc.nodes[inner.id] = inner
    doc.pages[0].children = [outer.id]
    editor = new Editor(doc)
    editor.select([inner.id])

    const context: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }
    const upEvent = keyEvent('ArrowUp', { code: 'ArrowUp', metaKey: true, altKey: true, shiftKey: true })
    expect(resolveEditorShortcut(editor, upEvent, context)?.command).toBe('sketch-move-up')

    await dispatchEditorShortcut(editor, { ...upEvent, target: null, preventDefault() {} }, context)
    expect(editor.state.doc.nodes[inner.id].height).toBe(120)
    expect(editor.state.doc.pages[0].children).toContain(inner.id)
    expect(editor.state.doc.nodes[outer.id].children).not.toContain(inner.id)
  })

  test('Sketch Command Bar (Cmd+K) exposes and runs core Sketch menu commands and prototypeNoFrames status localizes', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Sketch Command Bar')
    const rect = node('rectangle', 10, 10, 100, 80)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    editor = new Editor(doc)
    const context: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }

    const actions: SketchWorkspaceAction[] = []
    const unbind = bindSketchWorkspaceActions(editor, action => actions.push(action))
    try {
      const noFrameEntries = commandSearchEntries(editor, context, 'zh-CN')
      // Preview prototype is searchable and disabled when page has no frames.
      const previewMatches = filterCommandSearch(noFrameEntries, '预览原型')
      expect(previewMatches.some(row => row.id === 'preview-prototype')).toBe(true)
      const previewRow = previewMatches.find(row => row.id === 'preview-prototype')
      expect(previewRow?.disabled).toBe(true)

      // Document Settings, Canvas, Assets, Layer Focus/Collapse/Reveal/Find, and Next/Previous Frame are all present.
      const docSettingsMatches = filterCommandSearch(noFrameEntries, '文档设置')
      expect(docSettingsMatches.some(row => row.id === 'sketch-document-settings')).toBe(true)
      for (const id of [
        'zoom-next-frame', 'zoom-previous-frame', 'preview-prototype', 'sketch-document-settings',
        'sketch-show-canvas', 'sketch-show-assets', 'sketch-focus-layers', 'sketch-collapse-layers',
        'sketch-reveal-layer', 'sketch-find-layer',
      ]) {
        expect(noFrameEntries.some(row => row.id === id), `missing Sketch command bar entry: ${id}`).toBe(true)
      }
      expect(noFrameEntries.find(row => row.id === 'sketch-reveal-layer')?.disabled).toBe(true)

      // Adding a frame enables Preview Prototype and selecting enables Reveal Selection.
      const frame = node('frame', 200, 10, 320, 240)
      editor.change('add frame', draft => {
        draft.nodes[frame.id] = frame
        draft.pages[0].children.push(frame.id)
      })
      editor.select([rect.id])

      const readyEntries = commandSearchEntries(editor, context, 'en')
      expect(filterCommandSearch(readyEntries, 'Preview Prototype').find(row => row.id === 'preview-prototype')?.disabled).toBe(false)
      expect(filterCommandSearch(readyEntries, 'Document Settings').find(row => row.id === 'sketch-document-settings')?.disabled).toBe(false)
      expect(readyEntries.find(row => row.id === 'sketch-reveal-layer')?.disabled).toBe(false)

      for (const [id, expectedAction] of [
        ['preview-prototype', 'preview-prototype'],
        ['sketch-document-settings', 'document-settings'],
        ['sketch-show-canvas', 'show-canvas'],
        ['sketch-show-assets', 'show-assets'],
        ['sketch-focus-layers', 'sketch-focus-layers'],
        ['sketch-collapse-layers', 'sketch-collapse-layers'],
        ['sketch-reveal-layer', 'sketch-reveal-layer'],
        ['sketch-find-layer', 'sketch-find-layer'],
      ] as const) {
        const entry = readyEntries.find(row => row.id === id)
        expect(entry, id).toBeDefined()
        await runCommandSearch(editor, entry!, context)
        expect(actions[actions.length - 1]).toBe(expectedAction)
      }
    } finally {
      unbind()
    }

    expect(operationStatusText('当前页面没有可预览的画框', { raw: '当前页面没有可预览的画框', status: { key: 'prototypeNoFrames' } }, 'en'))
      .toBe('This page has no frames to preview')
  })
})

describe('#2688 & #1948 ShortcutReference export-selected label and English catalog completeness', () => {
  test('export-selected resolves to localized titles in both zh-CN and en (no raw slug leak)', () => {
    const zhTools = new Map(localizedToolCommands('zh-CN').map(tool => [tool.id, tool.label]))
    const enTools = new Map(localizedToolCommands('en').map(tool => [tool.id, tool.label]))
    expect(shortcutReferenceTitle('export-selected', 'zh-CN', zhTools, 'sketch')).toBe('导出所选内容…')
    expect(shortcutReferenceTitle('export-selected', 'en', enTools, 'sketch')).toBe('Export Selected…')
  })

  test('previously missing static tr() keys resolve to English without Han fallback', () => {
    const han = /[\u4e00-\u9fff]/
    for (const key of ['拷贝颜色值', '渐变预设', '图像', '常用图片', '着色器源码不被允许']) {
      const value = translateProperty(key, 'en', 'figma')
      expect(value, key).not.toBe(key)
      expect(han.test(value), `${key} -> ${value}`).toBe(false)
    }
    for (const key of ['应用于模板中的 $n / $N。', '无法更新组件库，请检查引用或先完成当前操作', '更新组件…', '测量线']) {
      const value = translateProfessional(key, 'en')
      expect(value, key).not.toBe(key)
      expect(han.test(value), `${key} -> ${value}`).toBe(false)
    }
    for (const key of ['隐私脱敏测试失败。', '保存配额上限失败。']) {
      const value = translateAgent(key, 'en')
      expect(value, key).not.toBe(key)
      expect(han.test(value), `${key} -> ${value}`).toBe(false)
    }
  })
})
