// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { CanvasLayoutHandles } from './CanvasLayoutHandles'
import { CanvasSmartSelection } from './CanvasSmartSelection'
import { ColorPanel } from './ColorPanel'
import { Editor } from './engine'
import { SpecificationDialog } from './SpecificationDialog'
import { SketchOffsetPathPanel } from './SketchOffsetPathPanel'
import { applyTextLinkToNodes, requestTextLinkDialog, TextLinkDialog } from './TextLinkDialog'
import { tryDeleteActiveMaterialStop } from './canvas-material-stop-delete'
import { defaultColorSettings } from './color'
import { setDevStatus } from './dev-status'
import { dispatchEditorCommand } from './editor-commands'
import { ExportOwner } from './export-ownership'
import { setFigmaDevMode } from './figma-dev-mode'
import {
  beginGradientCanvasEdit,
  endGradientCanvasEdit,
  gradientCanvasEdit,
  handleGradientCanvasKey,
  selectGradientCanvasStop,
  tryDeleteActiveGradientStop,
} from './gradient-canvas-edit'
import { interfacePreference } from './interface-preference'
import { createKeyboardNudgeGesture, keyboardNudgeActive } from './keyboard-nudge-gesture'
import { blank, defaultLayout, node, paint, type DesignNode } from './model'
import { createSpecification } from './specifications'
import { emptySystem } from './design-system'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
let root: Root | undefined
let host: HTMLDivElement | undefined

function makeEditor(doc = blank('Readonly & Lock Guards')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

function buttonByText(scope: ParentNode, text: string): HTMLButtonElement | undefined {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.trim() === text)
}

function makeLockedParentDocument<T extends DesignNode>(child: T) {
  const doc = blank('Ancestor lock test')
  const parent = node('frame', 0, 0, 400, 300)
  parent.name = 'Locked Parent'
  parent.locked = true
  parent.children = [child.id]
  child.locked = false
  doc.nodes[parent.id] = parent
  doc.nodes[child.id] = child
  doc.pages[0].children = [parent.id]
  return { doc, parent, child }
}

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  setFigmaDevMode(false)
  endGradientCanvasEdit()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) {
    const activeRoot = root
    await act(async () => { activeRoot.unmount() })
  }
  root = undefined
  host?.remove()
  host = undefined
  editors.splice(0).forEach(editor => editor.dispose())
  endGradientCanvasEdit()
  setFigmaDevMode(false)
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('#6845 P0: Editor interactive transaction core read-only guards & callers', () => {
  test.each([
    ['figma-dev', '开发模式只能查看，不能修改文档'],
    ['file-readonly', '此文件为只读或已锁定，不能修改。'],
    ['large-document', '双击画板即可直接编辑原始图层。'],
    ['workspace-observer', '另一个窗口正在编辑此设计。当前为只读，可重新加载或接管编辑。'],
  ] as const)('all 4 read-only barriers (%s) block begin/preview/commit without mutating or trapping undo', (reason, message) => {
    const doc = blank(`ReadOnly ${reason}`)
    const frame = node('frame', 0, 0, 200, 120)
    frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 16, padding: [20, 20, 20, 20] }
    const rect = node('rectangle', 20, 20, 100, 80)
    frame.children = [rect.id]
    doc.nodes[frame.id] = frame
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [frame.id]
    doc.pages.push({ id: '22222222-2222-4222-8222-222222222222', name: 'Page 2', children: [], background: '#ffffff' })

    const editor = makeEditor(doc)
    const beforeDoc = editor.state.doc
    const versionBefore = editor.state.version

    editor.setMutationRestriction(message, reason)
    expect(editor.readOnly).toBe(true)

    // Interactive transaction entrypoints all fail closed.
    expect(editor.begin('调整内边距')).toBe(false)
    expect(editor.interactionActive).toBe(false)
    expect(editor.state.message).toBe(message)

    expect(editor.preview({ [rect.id]: { width: 250 } })).toBe(false)
    expect(editor.preview({ [frame.id]: { layout: { ...frame.layout, padding: [60, 20, 20, 20] } } })).toBe(false)
    expect(editor.state.doc).toBe(beforeDoc)
    expect(editor.state.doc.nodes[rect.id].width).toBe(100)
    expect(editor.state.doc.nodes[frame.id].layout?.padding).toEqual([20, 20, 20, 20])

    const commitResult = editor.commit()
    expect(commitResult).toMatchObject({ status: 'rejected', revision: versionBefore, message })
    expect(editor.state.version).toBe(versionBefore)
    expect(editor.canUndo).toBe(false)
    expect(editor.state.doc).toBe(beforeDoc)

    // Property preview lease acquisition is also blocked.
    editor.select([rect.id])
    expect(editor.acquirePropertyPreview([{ kind: 'solid-fill', nodeId: rect.id, fillIndex: 0, fillId: rect.fills[0].id }])).toBeNull()

    // Auxiliary transaction preview helpers also fail closed.
    expect(editor.previewLayoutOrder(rect.id, { x: 100, y: 40 })).toBe(false)
    expect(editor.moveDuplication(true, [rect.id])).toEqual([rect.id])
    editor.previewFreeMove([rect.id], true)
    editor.previewMoveParent([rect.id], { x: 300, y: 300 })
    expect(editor.state.doc).toBe(beforeDoc)

    // Legitimate read-only viewport & selection operations still work.
    editor.set({ view: { x: 120, y: 80, zoom: 2 } })
    expect(editor.state.view).toEqual({ x: 120, y: 80, zoom: 2 })
    editor.select([frame.id])
    expect(editor.state.selection).toEqual([frame.id])
    expect(editor.switchPage('22222222-2222-4222-8222-222222222222')).toBe(true)
    expect(editor.state.page).toBe('22222222-2222-4222-8222-222222222222')
    expect(editor.switchPage(doc.pages[0].id)).toBe(true)

    // Dev Mode exemption stays intact ONLY for figma-dev (not file-readonly / large-document / workspace-observer).
    const devResult = setDevStatus(editor, [frame.id], 'ready')
    if (reason === 'figma-dev') {
      expect(devResult.status).toBe('committed')
      expect(editor.state.doc.nodes[frame.id].devStatus).toBe('ready')
    } else {
      expect(devResult.status).toBe('rejected')
      expect(editor.state.doc.nodes[frame.id].devStatus).toBeUndefined()
    }
  })

  test('restriction activated mid-transaction rolls back preview on commit without mutating or pushing undo', () => {
    const doc = blank('Mid-transaction lock')
    const rect = node('rectangle', 10, 10, 100, 80)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const editor = makeEditor(doc)
    const beforeDoc = editor.state.doc
    const versionBefore = editor.state.version
    editor.select([rect.id])

    expect(editor.begin('调整大小')).toBe(true)
    expect(editor.preview({ [rect.id]: { width: 240 } })).toBe(true)
    expect(editor.state.doc.nodes[rect.id].width).toBe(240)

    // Another window claims write lease mid-drag.
    editor.setMutationRestriction('另一个窗口正在编辑此设计。当前为只读，可重新加载或接管编辑。', 'workspace-observer')
    expect(editor.preview({ [rect.id]: { width: 320 } })).toBe(false)
    expect(editor.state.doc.nodes[rect.id].width).toBe(240)

    const outcome = editor.commit()
    expect(outcome).toMatchObject({ status: 'rejected', revision: versionBefore })
    expect(editor.interactionActive).toBe(false)
    expect(editor.state.doc).toBe(beforeDoc)
    expect(editor.state.doc.nodes[rect.id].width).toBe(100)
    expect(editor.state.version).toBe(versionBefore)
    expect(editor.canUndo).toBe(false)
  })

  test('restriction activated mid-property-preview rolls back cleanly on commitProperty', () => {
    const doc = blank('Mid-property lock')
    const rect = node('rectangle', 10, 10, 100, 80)
    rect.fills = [paint('#112233')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const editor = makeEditor(doc)
    editor.select([rect.id])
    const beforeDoc = editor.state.doc
    const lease = editor.acquirePropertyPreview([{ kind: 'solid-fill', nodeId: rect.id, fillIndex: 0, fillId: rect.fills[0].id }])
    expect(lease).not.toBeNull()
    expect(editor.previewProperty(lease as NonNullable<typeof lease>, { color: '#ff0000' })).toBe('preview')
    expect(editor.state.doc.nodes[rect.id].fills[0].color).toBe('#ff0000')

    editor.setMutationRestriction('此文件为只读或已锁定，不能修改。', 'file-readonly')
    expect(editor.commitProperty(lease as NonNullable<typeof lease>)).toBe('rejected')
    expect(editor.propertyPreviewActive).toBe(false)
    expect(editor.state.doc).toBe(beforeDoc)
    expect(editor.state.doc.nodes[rect.id].fills[0].color).toBe('#112233')
    expect(editor.canUndo).toBe(false)
  })

  test('mounted CanvasLayoutHandles and CanvasSmartSelection hide handles in read-only and Dev Mode', async () => {
    const doc = blank('Handles read-only')
    const frame = node('frame', 0, 0, 300, 160)
    frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 16, padding: [20, 20, 20, 20] }
    const s1 = node('rectangle', 0, 0, 60, 60)
    const s2 = node('rectangle', 80, 0, 60, 60)
    const s3 = node('rectangle', 160, 0, 60, 60)
    frame.children = [s1.id]
    doc.nodes[frame.id] = frame
    doc.nodes[s1.id] = s1
    doc.nodes[s2.id] = s2
    doc.nodes[s3.id] = s3
    doc.pages[0].children = [frame.id, s2.id, s3.id]

    const editor = makeEditor(doc)
    editor.select([frame.id])
    const view = { x: 0, y: 0, zoom: 1 }
    const size = { width: 800, height: 600 }

    const currentHost = host as HTMLDivElement
    const currentRoot = root as Root
    await act(async () => {
      currentRoot.render(<CanvasLayoutHandles editor={editor} view={view} size={size} visible uiMode="figma" />)
    })
    expect(currentHost.querySelector('[data-testid="layout-handle-top"]')).not.toBeNull()

    editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
    await act(async () => {
      setFigmaDevMode(true)
      currentRoot.render(<CanvasLayoutHandles editor={editor} view={view} size={size} visible uiMode="figma" />)
    })
    expect(currentHost.querySelector('[data-testid="layout-handle-top"]')).toBeNull()

    // Also test SmartSelection with 3 equidistant rects under file-readonly.
    editor.setMutationRestriction(undefined, 'figma-dev')
    const r1 = node('rectangle', 0, 200, 80, 80)
    const r2 = node('rectangle', 100, 200, 80, 80)
    const r3 = node('rectangle', 200, 200, 80, 80)
    await act(async () => {
      setFigmaDevMode(false)
      editor.change('add smart rects', d => {
        d.nodes[r1.id] = r1; d.nodes[r2.id] = r2; d.nodes[r3.id] = r3
        d.pages[0].children.push(r1.id, r2.id, r3.id)
      })
      editor.select([r1.id, r2.id, r3.id])
      editor.setMutationRestriction('此文件为只读或已锁定，不能修改。', 'file-readonly')
      currentRoot.render(<CanvasSmartSelection editor={editor} view={view} size={size} visible />)
    })
    expect(currentHost.querySelector('.canvas-smart-selection')).toBeNull()
  })

  test('SketchOffsetPathPanel disables in read-only, directly locked, and ancestor-locked states', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    const rect = node('rectangle', 0, 0, 100, 100)
    const { doc, parent } = makeLockedParentDocument(rect)
    const editor = makeEditor(doc)
    editor.select([rect.id])

    const currentHost = host as HTMLDivElement
    const currentRoot = root as Root

    // 1. Ancestor locked: fieldset must be disabled.
    await act(async () => {
      currentRoot.render(<SketchOffsetPathPanel editor={editor} node={editor.state.doc.nodes[rect.id]} />)
    })
    expect(currentHost.querySelector<HTMLFieldSetElement>('[data-testid="sketch-offset-path-panel"]')?.disabled).toBe(true)

    // 2. Unlock parent -> enabled; then lock child directly -> disabled.
    editor.change('unlock parent', d => { d.nodes[parent.id].locked = false })
    await act(async () => {
      currentRoot.render(<SketchOffsetPathPanel editor={editor} node={editor.state.doc.nodes[rect.id]} />)
    })
    expect(currentHost.querySelector<HTMLFieldSetElement>('[data-testid="sketch-offset-path-panel"]')?.disabled).toBe(false)

    editor.change('lock child', d => { d.nodes[rect.id].locked = true })
    await act(async () => {
      currentRoot.render(<SketchOffsetPathPanel editor={editor} node={editor.state.doc.nodes[rect.id]} />)
    })
    expect(currentHost.querySelector<HTMLFieldSetElement>('[data-testid="sketch-offset-path-panel"]')?.disabled).toBe(true)

    // 3. Unlock child, activate large-document read-only -> disabled and preview blocked.
    editor.change('unlock child', d => { d.nodes[rect.id].locked = false })
    editor.setMutationRestriction('双击画板即可直接编辑原始图层。', 'large-document')
    await act(async () => {
      currentRoot.render(<SketchOffsetPathPanel editor={editor} node={editor.state.doc.nodes[rect.id]} />)
    })
    expect(currentHost.querySelector<HTMLFieldSetElement>('[data-testid="sketch-offset-path-panel"]')?.disabled).toBe(true)
    expect(editor.begin('路径偏移距离')).toBe(false)
    expect(editor.preview({ [rect.id]: { pathOffset: 12 } })).toBe(false)
    expect(editor.state.doc.nodes[rect.id].pathOffset).toBeUndefined()
  })

  test('createKeyboardNudgeGesture blocks read-only and ancestor-locked targets without sticking active', () => {
    const rect = node('rectangle', 40, 40, 100, 80)
    const { doc, parent } = makeLockedParentDocument(rect)
    const editor = makeEditor(doc)
    editor.select([rect.id])
    const nudge = createKeyboardNudgeGesture(editor)
    const mutate = vi.fn(() => {
      editor.preview({ [rect.id]: { transform: [1, 0, 0, 1, 50, 40] } })
    })
    const keyEvent = { key: 'ArrowRight', repeat: false, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false }

    try {
      // Ancestor-locked selection: blocked.
      nudge.step(keyEvent, '移动图层', mutate)
      expect(mutate).not.toHaveBeenCalled()
      expect(nudge.active).toBe(false)
      expect(keyboardNudgeActive(editor)).toBe(false)
      expect(editor.interactionActive).toBe(false)

      // Unlock parent, enable read-only: blocked.
      editor.change('unlock parent', d => { d.nodes[parent.id].locked = false })
      editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
      nudge.step(keyEvent, '移动图层', mutate)
      expect(mutate).not.toHaveBeenCalled()
      expect(nudge.active).toBe(false)
      expect(keyboardNudgeActive(editor)).toBe(false)
      expect(editor.interactionActive).toBe(false)
      expect(editor.state.doc.nodes[rect.id].transform[4]).toBe(40)
    } finally {
      nudge.dispose()
    }
  })
})

describe('#6789 P1: ColorPanel (all 4 tabs), SpecificationDialog, HDR rejection & File menu read-only guards', () => {
  test('ColorPanel disables all write controls across all 4 tabs in Figma Dev Mode while keeping read-only inspection & PNG export', async () => {
    const doc = blank('Dev Mode ColorPanel')
    doc.schemaVersion = 4
    doc.designSystem = emptySystem()
    doc.designSystem.collections.col = { name: 'Colors', modes: ['Light'], defaultMode: 'Light' }
    doc.designSystem.variables.brand = { name: 'Brand', kind: 'color', collection: 'col', values: { Light: '#ff0000' } }
    const txt = node('text', 20, 20, 160, 40)
    txt.text = 'Hello Dev Mode'
    txt.fills = [paint('#112233')]
    txt.bindings = { 'fills.0.color': 'brand' }
    doc.nodes[txt.id] = txt
    doc.pages[0].children = [txt.id]

    const editor = makeEditor(doc)
    editor.select([txt.id])
    editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
    const exportsOwner = new ExportOwner()
    exportsOwner.activate(editor)

    const currentRoot = root as Root

    try {
      await act(async () => {
        setFigmaDevMode(true)
        currentRoot.render(<ColorPanel editor={editor} onClose={() => {}} exports={exportsOwner} initialTab="color" />)
      })

      // Read-only status banner present, zero alerts initially (ColorPanel portals to document.body).
      expect(document.body.querySelector('[data-testid="color-panel-readonly-notice"]')?.textContent).toContain('开发模式')
      expect(document.body.querySelector('[role="alert"]')).toBeNull()

      // Tab 2 (Color & HDR, HDR disabled): "启用广色域 / HDR" button is disabled.
      const enableHdrBtn = buttonByText(document.body, '启用广色域 / HDR')
      expect(enableHdrBtn).toBeDefined()
      expect(enableHdrBtn?.disabled).toBe(true)

      // Tab 1 (General): name input, rename button, and all 3 doc-type radios disabled.
      const generalTab = document.body.querySelector<HTMLButtonElement>('[role="tab"][data-tab="general"]')
      expect(generalTab).not.toBeNull()
      await act(async () => { generalTab?.click() })
      expect(document.body.querySelector<HTMLInputElement>('[data-testid="document-settings-name"]')?.disabled).toBe(true)
      expect(buttonByText(document.body, '重命名')?.disabled).toBe(true)
      const radios = [...document.body.querySelectorAll<HTMLInputElement>('input[name="document-settings-type"]')]
      expect(radios).toHaveLength(3)
      expect(radios.every(radio => radio.disabled)).toBe(true)

      // Tab 3 (Fonts): all write buttons, selects, and checkboxes disabled; search input stays usable.
      const fontsTab = document.body.querySelector<HTMLButtonElement>('[role="tab"][data-tab="fonts"]')
      await act(async () => { fontsTab?.click() })
      const fontPanel = document.body.querySelector<HTMLElement>('.font-management-panel')
      expect(fontPanel).not.toBeNull()
      const fontButtons = [...(fontPanel?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
      expect(fontButtons.length).toBeGreaterThan(0)
      expect(fontButtons.every(btn => btn.disabled)).toBe(true)
      const fontCheckboxes = [...(fontPanel?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? [])]
      expect(fontCheckboxes.length).toBeGreaterThan(0)
      expect(fontCheckboxes.every(cb => cb.disabled)).toBe(true)
      expect(fontPanel?.querySelector<HTMLInputElement>('input[aria-label="搜索文档字体"]')?.disabled).toBe(false)

      // Layout isolation (#7738): Sketch-only Libraries tab is hidden in Figma mode.
      expect(document.body.querySelector('[role="tab"][data-tab="libraries"]')).toBeNull()

      // Tab 2 with Color Management already enabled: color space select, nits inputs, unbind, and extended color disabled;
      // PNG export buttons remain enabled as read-only export actions!
      const colorTab = document.body.querySelector<HTMLButtonElement>('[role="tab"][data-tab="color"]')
      await act(async () => {
        editor.setMutationRestriction(undefined, 'figma-dev')
        const hdrRes = editor.change('enable hdr', d => {
          d.schemaVersion = Math.max(d.schemaVersion, 4) as 4
          d.rasterProfile = 'figma'
          d.colorManagement = defaultColorSettings()
        })
        expect(hdrRes.status).toBe('committed')
        editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
        colorTab?.click()
        currentRoot.render(<ColorPanel editor={editor} onClose={() => {}} exports={exportsOwner} initialTab="color" />)
      })
      const spaceTrigger = document.body.querySelector<HTMLButtonElement>('button[aria-label="默认颜色空间"]')
      expect(spaceTrigger).not.toBeNull()
      expect(spaceTrigger?.disabled).toBe(true)
      expect(document.body.querySelector<HTMLInputElement>('input[aria-label="参考白 nits"]')?.disabled).toBe(true)
      expect(document.body.querySelector<HTMLInputElement>('input[aria-label="峰值亮度 nits"]')?.disabled).toBe(true)
      expect(buttonByText(document.body, '解除绑定')?.disabled).toBe(true)
      expect(document.body.querySelector<HTMLInputElement>('input[aria-label="扩展颜色"]')?.disabled).toBe(true)
      // Export 16-bit PNG buttons remain enabled in read-only mode.
      expect(buttonByText(document.body, 'Display P3')?.disabled).toBe(false)

      // Tab 4 (Libraries, Sketch Document Settings read-only, #8167): Add Local Library button, file input, and all checkboxes disabled.
      await act(async () => {
        interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
        editor.setMutationRestriction('此文件为只读或已锁定，不能修改。', 'file-readonly')
        currentRoot.render(<ColorPanel editor={editor} onClose={() => {}} exports={exportsOwner} initialTab="general" />)
      })
      const libsTab = document.body.querySelector<HTMLButtonElement>('[role="tab"][data-tab="libraries"]')
      expect(libsTab).not.toBeNull()
      await act(async () => { libsTab?.click() })
      const libsPanel = document.body.querySelector<HTMLElement>('[data-testid="document-libraries-panel"]')
      expect(libsPanel).not.toBeNull()
      expect(buttonByText(libsPanel as HTMLElement, '添加本地组件库…')?.disabled).toBe(true)
      expect(libsPanel?.querySelector<HTMLInputElement>('[data-testid="document-libraries-file-input"]')?.disabled).toBe(true)
      const libCheckboxes = [...(libsPanel?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? [])]
      expect(libCheckboxes.length).toBeGreaterThan(0)
      expect(libCheckboxes.every(cb => cb.disabled)).toBe(true)
    } finally {
      exportsOwner.dispose()
    }
  })

  test('ColorPanel surfaces explicit alert feedback when "启用广色域 / HDR" is rejected instead of failing silently', async () => {
    const doc = blank('HDR reject feedback')
    const editor = makeEditor(doc)
    const exportsOwner = new ExportOwner()
    exportsOwner.activate(editor)
    const currentRoot = root as Root

    try {
      await act(async () => {
        currentRoot.render(<ColorPanel editor={editor} onClose={() => {}} exports={exportsOwner} initialTab="color" />)
      })
      const enableHdrBtn = buttonByText(document.body, '启用广色域 / HDR')
      expect(enableHdrBtn).toBeDefined()
      expect(enableHdrBtn?.disabled).toBe(false)

      // Restriction arrives right before click (simulating race or rejected change).
      editor.setMutationRestriction('此文件为只读或已锁定，不能修改。', 'file-readonly')
      await act(async () => { enableHdrBtn?.click() })

      const alert = document.body.querySelector('[role="alert"]')
      expect(alert).not.toBeNull()
      expect(alert?.textContent).toContain('此文件为只读或已锁定')
      expect(editor.state.doc.colorManagement).toBeUndefined()
    } finally {
      exportsOwner.dispose()
    }
  })

  test('SpecificationDialog enters explicit read-only mode (disables Name, Markdown, Save) while preserving Export Markdown', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const doc = blank('Spec ReadOnly')
    doc.schemaVersion = 10
    const spec = createSpecification('en', { x: 40, y: 40 })
    spec.name = 'Auth Spec'
    spec.text = '# Auth\n\nRead-only spec body'
    doc.nodes[spec.id] = spec
    doc.pages[0].children = [spec.id]

    const editor = makeEditor(doc)
    editor.select([spec.id])
    editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')

    const currentHost = host as HTMLDivElement
    const currentRoot = root as Root

    await act(async () => {
      setFigmaDevMode(true)
      currentRoot.render(
        <SpecificationDialog
          editor={editor}
          session={{ mode: 'edit', node: spec, session: editor.sessionGeneration, documentId: doc.id, page: doc.pages[0].id }}
          onClose={() => {}}
        />,
      )
    })

    expect(document.querySelector('[data-testid="specification-readonly-notice"]')?.textContent).toContain('view-only')
    expect(document.querySelector<HTMLInputElement>('.specification-editor input')?.disabled).toBe(true)
    expect(document.querySelector<HTMLTextAreaElement>('.specification-editor textarea')?.disabled).toBe(true)
    expect(buttonByText(document, 'Save')?.disabled).toBe(true)
    expect(buttonByText(document, 'Export Markdown')?.disabled).toBe(false)
    expect(buttonByText(document, 'Cancel')?.disabled).toBe(false)
  })

  test('App.tsx File menu Color & HDR entry and insertSpecification enforce figmaDev and editor.readOnly', () => {
    const appSource = readFileSync(path.resolve(__dirname, './App.tsx'), 'utf8')
    expect(appSource).toContain('disabled={!!source || figmaDev || editor.readOnly} onClick={() => { if (source || figmaDev || editor.readOnly) return; setColorPanelTab(\'color\'); setShowColor((v) => !v) }}')
    expect(appSource).toContain('if (editor.readOnly || figmaDev) return; const view = editor.effectiveView()')
  })
})

describe('#6848 P1: TextLinkDialog / text-create-link and text-case-* read-only & ancestor-lock guards', () => {
  test('text-create-link blocks all read-only modes and ancestor-locked text in both Figma and Sketch', async () => {
    const childText = node('text', 20, 20, 140, 30)
    childText.text = 'Nested Link'
    const { doc, parent } = makeLockedParentDocument(childText)
    const editor = makeEditor(doc)
    editor.select([childText.id])

    const currentHost = host as HTMLDivElement
    const currentRoot = root as Root
    await act(async () => { currentRoot.render(<TextLinkDialog editor={editor} />) })

    // Ancestor-locked in Figma and Sketch: dialog must NOT open and applyTextLinkToNodes returns false.
    for (const uiMode of ['figma', 'sketch'] as const) {
      await act(async () => { interfacePreference.set({ uiMode, locale: 'zh-CN' }) })
      await act(async () => { await dispatchEditorCommand(editor, 'text-create-link') })
      expect(currentHost.querySelector('.text-link-dialog')).toBeNull()
      expect(applyTextLinkToNodes(editor, [childText.id], 'https://example.com')).toBe(false)
      expect(editor.state.doc.nodes[childText.id].textRuns).toBeUndefined()
    }

    // Unlock parent, enable read-only: dialog must NOT open and applyTextLinkToNodes returns false.
    editor.change('unlock parent', d => { d.nodes[parent.id].locked = false })
    for (const reason of ['figma-dev', 'file-readonly', 'large-document', 'workspace-observer'] as const) {
      editor.setMutationRestriction('只读限制', reason)
      await act(async () => { await dispatchEditorCommand(editor, 'text-create-link') })
      expect(currentHost.querySelector('.text-link-dialog')).toBeNull()
      expect(applyTextLinkToNodes(editor, [childText.id], 'https://example.com')).toBe(false)
      expect(editor.state.doc.nodes[childText.id].textRuns).toBeUndefined()
      editor.setMutationRestriction(undefined, reason)
    }
  })

  test('TextLinkDialog stays open with error feedback and preserves entered URL when write is rejected', async () => {
    const doc = blank('TextLinkDialog reject')
    const txt = node('text', 10, 10, 140, 30)
    txt.text = 'Open Docs'
    doc.nodes[txt.id] = txt
    doc.pages[0].children = [txt.id]
    const editor = makeEditor(doc)
    editor.select([txt.id])

    const currentHost = host as HTMLDivElement
    const currentRoot = root as Root
    await act(async () => { currentRoot.render(<TextLinkDialog editor={editor} />) })

    // Open dialog while writable, type a valid URL, then editor becomes read-only before confirm.
    await act(async () => { requestTextLinkDialog(editor, [txt.id], '') })
    const dialog = document.querySelector('.text-link-dialog')
    expect(dialog).not.toBeNull()
    const input = document.querySelector<HTMLInputElement>('.text-link-dialog input')
    expect(input).not.toBeNull()
    await act(async () => { setFieldValue(input as HTMLInputElement, 'https://futureox.design/docs') })

    await act(async () => { editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev') })
    const confirmBtn = buttonByText(document, '确定')
    expect(confirmBtn?.disabled).toBe(true)
    await act(async () => { confirmBtn?.click() })

    // Dialog MUST remain open, URL MUST NOT be discarded, and alert MUST be shown!
    expect(document.querySelector('.text-link-dialog')).not.toBeNull()
    expect(document.querySelector<HTMLInputElement>('.text-link-dialog input')?.value).toBe('https://futureox.design/docs')
    expect(document.querySelector('.text-link-dialog [role="alert"]')?.textContent).toContain('开发模式')
    expect(editor.state.doc.nodes[txt.id].textRuns).toBeUndefined()

    // Once writable again, confirming succeeds and closes the dialog.
    await act(async () => { editor.setMutationRestriction(undefined, 'figma-dev') })
    await act(async () => { buttonByText(document, '确定')?.click() })
    expect(document.querySelector('.text-link-dialog')).toBeNull()
    expect(editor.state.doc.nodes[txt.id].textRuns?.[0]?.link).toBe('https://futureox.design/docs')
  })

  test('text-case-upper/lower/none honor ancestor lock and only mutate unlocked siblings in mixed selections', async () => {
    const childText = node('text', 20, 20, 140, 30)
    childText.text = 'Locked Descendant'
    const { doc } = makeLockedParentDocument(childText)
    const freeText = node('text', 20, 200, 140, 30)
    freeText.text = 'Unlocked Sibling'
    doc.nodes[freeText.id] = freeText
    doc.pages[0].children.push(freeText.id)

    const editor = makeEditor(doc)
    const beforeVersion = editor.state.version

    // Selecting only ancestor-locked text: all 3 commands are no-ops.
    editor.select([childText.id])
    for (const cmd of ['text-case-upper', 'text-case-lower', 'text-case-none'] as const) {
      await dispatchEditorCommand(editor, cmd)
      expect(editor.state.doc.nodes[childText.id].textStyle?.textCase).toBeUndefined()
      expect(editor.state.version).toBe(beforeVersion)
    }

    // #7390 requires an atomic rejection before editing a mixed selection.
    editor.select([childText.id, freeText.id])
    for (const cmd of ['text-case-upper', 'text-case-lower', 'text-case-none'] as const) {
      await dispatchEditorCommand(editor, cmd)
      expect(editor.state.version).toBe(beforeVersion)
      expect(editor.state.doc.nodes[freeText.id].textStyle?.textCase).toBeUndefined()
      expect(editor.state.doc.nodes[childText.id].textStyle?.textCase).toBeUndefined()
    }
    editor.select([freeText.id])
    await dispatchEditorCommand(editor, 'text-case-upper')
    expect(editor.state.doc.nodes[freeText.id].textStyle?.textCase).toBe('upper')
    expect(editor.state.doc.nodes[childText.id].textStyle?.textCase).toBeUndefined()

    await dispatchEditorCommand(editor, 'text-case-lower')
    expect(editor.state.doc.nodes[freeText.id].textStyle?.textCase).toBe('lower')
    expect(editor.state.doc.nodes[childText.id].textStyle?.textCase).toBeUndefined()

    await dispatchEditorCommand(editor, 'text-case-none')
    expect(editor.state.doc.nodes[freeText.id].textStyle?.textCase).toBe('original')
    expect(editor.state.doc.nodes[childText.id].textStyle?.textCase).toBeUndefined()
  })
})

describe('#6849 P1: tryDeleteActiveMaterialStop & gradient stop ancestor-lock and Backspace swallow guards', () => {
  function makeRichMaterialChild() {
    const child = node('rectangle', 20, 20, 160, 120)
    child.fills = [{
      ...paint('#ff0000', 'linear'),
      stops: [
        { offset: 0, color: '#ff0000' },
        { offset: 0.5, color: '#00ff00' },
        { offset: 1, color: '#0000ff' },
      ],
    }]
    child.effects = [{
      id: 'blur-1',
      kind: 'gaussian-blur',
      visible: true,
      radius: 12,
      x: 0,
      y: 0,
      spread: 0,
      color: '#000000',
      opacity: 1,
      amount: 0,
      gradientBlur: {
        start: [0, 0],
        end: [1, 0],
        startCount: 0,
        endCount: 12,
        smooth: true,
        sketch: {
          shape: 'linear',
          ellipse: 1,
          stops: [
            { offset: 0, strength: 0 },
            { offset: 0.5, strength: 0.5 },
            { offset: 1, strength: 1 },
          ],
        },
      },
    }]
    child.sketchFade = {
      enabled: true,
      radial: false,
      from: [0, 0],
      to: [1, 0],
      ellipse: 1,
      stops: [
        { position: 0, alpha: 1 },
        { position: 0.5, alpha: 0.5 },
        { position: 1, alpha: 0 },
      ],
    }
    return child
  }

  test.each(['figma', 'sketch'] as const)('ancestor-locked child in %s mode does not delete blur/fade/gradient stops, swallow Backspace, or shift stop focus', (uiMode) => {
    interfacePreference.set({ uiMode, locale: 'zh-CN' })
    const child = makeRichMaterialChild()
    const { doc } = makeLockedParentDocument(child)
    const editor = makeEditor(doc)
    editor.select([child.id])
    const versionBefore = editor.state.version

    // 1. Progressive blur stop deletion rejected cleanly.
    const onSelectBlurStop = vi.fn()
    expect(tryDeleteActiveMaterialStop(editor, 0, 1, onSelectBlurStop)).toBe(false)
    expect(editor.state.doc.nodes[child.id].effects[0].gradientBlur?.sketch?.stops).toHaveLength(3)
    expect(onSelectBlurStop).not.toHaveBeenCalled()
    expect(editor.state.version).toBe(versionBefore)

    // 2. Sketch fade stop deletion rejected cleanly without shifting sketchFadeEdit.stop.
    editor.set({ sketchFadeEdit: { id: child.id, stop: 1 } })
    expect(tryDeleteActiveMaterialStop(editor)).toBe(false)
    expect(editor.state.doc.nodes[child.id].sketchFade?.stops).toHaveLength(3)
    expect(editor.state.sketchFadeEdit).toEqual({ id: child.id, stop: 1 })
    expect(editor.state.version).toBe(versionBefore)

    // 3. Gradient stop editing rejects ancestor-locked targets on entry (#7955)
    // and rejects stop deletion when locked mid-session without shifting selectedStop.
    beginGradientCanvasEdit(editor, child.id, child.fills[0].id, 1)
    expect(gradientCanvasEdit()).toBeNull()
    expect(tryDeleteActiveGradientStop(editor)).toBe(false)
    expect(tryDeleteActiveMaterialStop(editor)).toBe(false)
    expect(handleGradientCanvasKey(editor, { key: 'Backspace', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false })).toBe(false)
    expect(editor.state.doc.nodes[child.id].fills[0].stops).toHaveLength(3)
    expect(editor.state.version).toBe(versionBefore)

    // Mid-session ancestor lock also preserves stops and selectedStop without swallowing Backspace.
    const parentId = editor.parentMap().get(child.id)
    expect(parentId).toBeDefined()
    if (parentId) editor.change('Unlock parent', d => { d.nodes[parentId].locked = false })
    beginGradientCanvasEdit(editor, child.id, child.fills[0].id, 1)
    expect(gradientCanvasEdit()?.selectedStop).toBe(1)
    if (parentId) editor.change('Relock parent', d => { d.nodes[parentId].locked = true })
    const relockedVersion = editor.state.version
    expect(tryDeleteActiveGradientStop(editor)).toBe(false)
    expect(tryDeleteActiveMaterialStop(editor)).toBe(false)
    expect(handleGradientCanvasKey(editor, { key: 'Backspace', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false })).toBe(false)
    expect(editor.state.doc.nodes[child.id].fills[0].stops).toHaveLength(3)
    expect(gradientCanvasEdit()?.selectedStop).toBe(1)
    expect(editor.state.version).toBe(relockedVersion)
  })

  test('read-only mode blocks blur/fade/gradient stop deletion without swallowing key or shifting focus', () => {
    const child = makeRichMaterialChild()
    const doc = blank('Material stop read-only')
    doc.nodes[child.id] = child
    doc.pages[0].children = [child.id]
    const editor = makeEditor(doc)
    editor.select([child.id])
    editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')

    const onSelectBlurStop = vi.fn()
    expect(tryDeleteActiveMaterialStop(editor, 0, 1, onSelectBlurStop)).toBe(false)
    expect(onSelectBlurStop).not.toHaveBeenCalled()
    expect(editor.state.doc.nodes[child.id].effects[0].gradientBlur?.sketch?.stops).toHaveLength(3)

    editor.set({ sketchFadeEdit: { id: child.id, stop: 1 } })
    expect(tryDeleteActiveMaterialStop(editor)).toBe(false)
    expect(editor.state.sketchFadeEdit?.stop).toBe(1)
    expect(editor.state.doc.nodes[child.id].sketchFade?.stops).toHaveLength(3)

    beginGradientCanvasEdit(editor, child.id, child.fills[0].id, 1)
    expect(gradientCanvasEdit()).toBeNull()
    expect(tryDeleteActiveGradientStop(editor)).toBe(false)
    expect(editor.state.doc.nodes[child.id].fills[0].stops).toHaveLength(3)

    // Mid-session read-only restriction also preserves stops and selectedStop without swallowing Backspace.
    editor.setMutationRestriction(undefined, 'figma-dev')
    beginGradientCanvasEdit(editor, child.id, child.fills[0].id, 1)
    expect(gradientCanvasEdit()?.selectedStop).toBe(1)
    editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
    expect(tryDeleteActiveGradientStop(editor)).toBe(false)
    expect(gradientCanvasEdit()?.selectedStop).toBe(1)
    expect(editor.state.doc.nodes[child.id].fills[0].stops).toHaveLength(3)
  })

  test('unlocked writable node deletes blur, fade, and gradient stops and updates stop focus; 2-stop gradient remains a safe no-op', () => {
    const child = makeRichMaterialChild()
    const doc = blank('Material stop writable')
    doc.nodes[child.id] = child
    doc.pages[0].children = [child.id]
    const editor = makeEditor(doc)
    editor.select([child.id])

    // Blur stop 3 -> 2 (interior stop index 1; endpoints at 0 and 2 stay protected per #6565).
    const onSelectBlurStop = vi.fn()
    expect(tryDeleteActiveMaterialStop(editor, 0, 1, onSelectBlurStop)).toBe(true)
    expect(editor.state.doc.nodes[child.id].effects[0].gradientBlur?.sketch?.stops).toHaveLength(2)
    expect(onSelectBlurStop).toHaveBeenCalledWith(1)

    // Fade stop 3 -> 2.
    editor.set({ sketchFadeEdit: { id: child.id, stop: 2 } })
    expect(tryDeleteActiveMaterialStop(editor)).toBe(true)
    expect(editor.state.doc.nodes[child.id].sketchFade?.stops).toHaveLength(2)
    expect(editor.state.sketchFadeEdit).toEqual({ id: child.id, stop: 1 })

    // Gradient stop 3 -> 2.
    beginGradientCanvasEdit(editor, child.id, child.fills[0].id, 1)
    expect(tryDeleteActiveMaterialStop(editor)).toBe(true)
    expect(editor.state.doc.nodes[child.id].fills[0].stops).toHaveLength(2)
    expect(gradientCanvasEdit()?.selectedStop).toBe(0)

    // 2-stop unlocked writable gradient still consumes Backspace as safe no-op (#6126).
    const versionAtTwo = editor.state.version
    selectGradientCanvasStop(0)
    expect(tryDeleteActiveMaterialStop(editor)).toBe(true)
    expect(editor.state.doc.nodes[child.id].fills[0].stops).toHaveLength(2)
    expect(editor.state.version).toBe(versionAtTwo)
  })
})
