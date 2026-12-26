// @vitest-environment jsdom
// Regression tests for #7513 (ReviewsPanel.tsx & design-ai/check-designs.ts, 8 defects).
// Scope: Vitest + jsdom mounted UI components & real Rust WASM Editor / document validation
// (not real-GPU Electron window rendering).
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { PINNABLE_ANNOTATION_PROPERTIES } from './annotation-constants'
import { exportDesignCode } from './automation/export'
import { assignSlot, declareSlot } from './component-slots'
import { insertInstance, stampKeys } from './components'
import { applyDesignCheckFixes, checkDesigns, type DesignCheckRow } from './design-ai/check-designs'
import { emptySystem } from './design-system'
import { serializeDocumentJson } from './document-compact-json'
import { changeAnnotation, changeComment } from './editor-mutation-policy'
import { Editor } from './engine'
import { validate_document_json } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { blank, defaultTextStyle, node, paint, uid, validateDocument, type DesignDocument } from './model'
import {
  CommentDraftComposer,
  CommentThreadPopover,
  ReviewsPanel,
  formatPinnedPropertyValue,
} from './ReviewsPanel'

const editors: Editor[] = []
let root: Root | undefined
let host: HTMLDivElement | undefined

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function assertWasmValid(doc: DesignDocument) {
  validateDocument(doc)
  validate_document_json(serializeDocumentJson(doc))
}

function setFormValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = element.tagName === 'TEXTAREA'
    ? HTMLTextAreaElement.prototype
    : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
  element.dispatchEvent(new Event('change', { bubbles: true }))
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  interfacePreference.set({
    locale: 'zh-CN',
    uiMode: 'figma',
    figmaComments: true,
    figmaAnnotations: true,
    figmaResolved: true,
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  host?.remove()
  host = undefined
  editors.splice(0).forEach(ed => ed.dispose())
  interfacePreference.reset()
  vi.restoreAllMocks()
})

describe('#7513 Part 1: ReviewsPanel / CommentThreadPopover / CommentDraftComposer', () => {
  test('defect 1: formatPinnedPropertyValue reports polygon/star cornerRadius, mixed per-corner radii, and ignores hidden fills', async () => {
    const doc = blank('PinnedProps7513')
    doc.schemaVersion = 39

    const roundedHex = node('polygon', 20, 20, 120, 120)
    roundedHex.name = 'RoundedHex'
    roundedHex.cornerRadius = 16
    roundedHex.radii = [0, 0, 0, 0]
    roundedHex.fills = [{ ...paint('#2563eb'), visible: false }]

    const roundedStar = node('star', 160, 20, 120, 120)
    roundedStar.name = 'RoundedStar'
    roundedStar.cornerRadius = 12.5
    roundedStar.radii = [0, 0, 0, 0]
    roundedStar.fills = [
      { ...paint('#ef4444'), visible: false },
      { ...paint('#10b981', 'linear'), visible: true },
    ]

    const mixedRect = node('rectangle', 300, 20, 120, 80)
    mixedRect.name = 'MixedRect'
    mixedRect.radii = [12, 0, 8, 4]
    mixedRect.fills = [
      { ...paint('#ef4444'), visible: false },
      { ...paint('#14532d'), visible: true },
    ]

    const uniformRect = node('rectangle', 440, 20, 120, 80)
    uniformRect.radii = [12, 12, 12, 12]

    doc.nodes = {
      [roundedHex.id]: roundedHex,
      [roundedStar.id]: roundedStar,
      [mixedRect.id]: mixedRect,
      [uniformRect.id]: uniformRect,
    }
    doc.pages[0].children = [roundedHex.id, roundedStar.id, mixedRect.id, uniformRect.id]
    doc.reviews = [
      {
        id: 'ann-hex',
        pageId: doc.pages[0].id,
        nodeId: roundedHex.id,
        position: { x: 10, y: 10 },
        kind: 'annotation',
        category: 'development',
        pinnedProperties: ['cornerRadius', 'fills'],
        properties: ['cornerRadius', 'fills'],
        resolved: false,
        messages: [{ id: 'm1', author: 'QA', text: 'Inspect hex radius & fill', createdAt: 1000 }],
      },
      {
        id: 'ann-mixed',
        pageId: doc.pages[0].id,
        nodeId: mixedRect.id,
        position: { x: 10, y: 10 },
        kind: 'annotation',
        category: 'development',
        pinnedProperties: ['cornerRadius', 'fills'],
        properties: ['cornerRadius', 'fills'],
        resolved: false,
        messages: [{ id: 'm2', author: 'QA', text: 'Inspect mixed corners', createdAt: 2000 }],
      },
    ]
    assertWasmValid(doc)

    expect(formatPinnedPropertyValue(roundedHex, 'cornerRadius')).toBe('16px')
    expect(formatPinnedPropertyValue(roundedHex, 'fills')).toBe('none')
    expect(formatPinnedPropertyValue(roundedStar, 'cornerRadius')).toBe('12.5px')
    expect(formatPinnedPropertyValue(roundedStar, 'fills')).toBe('linear')
    expect(formatPinnedPropertyValue(mixedRect, 'cornerRadius')).toBe('12px / 0px / 8px / 4px')
    expect(formatPinnedPropertyValue(mixedRect, 'fills')).toBe('#14532d')
    expect(formatPinnedPropertyValue(uniformRect, 'cornerRadius')).toBe('12px')

    const editor = makeEditor(doc)
    editor.set({ tool: 'annotate', commentSelection: 'ann-hex' })
    await act(async () => { root!.render(<ReviewsPanel editor={editor} />) })
    expect(host!.querySelector('[data-testid="annotation-chip-cornerRadius"]')?.textContent).toBe('圆角: 16px')
    expect(host!.querySelector('[data-testid="annotation-chip-fills"]')?.textContent).toBe('填充: none')

    await act(async () => { editor.set({ commentSelection: 'ann-mixed' }) })
    expect(host!.querySelector('[data-testid="annotation-chip-cornerRadius"]')?.textContent).toBe('圆角: 12px / 0px / 8px / 4px')
    expect(host!.querySelector('[data-testid="annotation-chip-fills"]')?.textContent).toBe('填充: #14532d')
  })

  test('defect 2: CommentThreadPopover and ReviewsPanel route annotation edit/resolve/reopen/delete through changeAnnotation with separate Dev Mode policy', async () => {
    const doc = blank('AnnotationPolicy7513')
    doc.schemaVersion = 39
    const rect = node('rectangle', 40, 40, 120, 80)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    doc.reviews = [
      {
        id: 'ann-1',
        pageId: doc.pages[0].id,
        nodeId: rect.id,
        position: { x: 10, y: 10 },
        kind: 'annotation',
        category: 'development',
        resolved: false,
        messages: [
          { id: 'am-1', author: 'Dev', text: 'Initial spec note', createdAt: 1000 },
          { id: 'am-2', author: 'Dev', text: 'Second spec note', createdAt: 2000 },
        ],
      },
      {
        id: 'cmt-1',
        pageId: doc.pages[0].id,
        position: { x: 180, y: 80 },
        kind: 'comment',
        resolved: false,
        messages: [
          { id: 'cm-1', author: 'Reviewer', text: 'Comment body', createdAt: 1000 },
        ],
      },
    ]
    assertWasmValid(doc)

    const editor = makeEditor(doc)
    // Enable Figma Dev Mode read-only so policy separation is enforced live.
    editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')

    // Policy separation negative controls: comment exemption cannot spoof annotation edit/delete labels and vice versa.
    expect(changeComment(editor, '编辑标注', d => { d.reviews![0].messages[0].text = 'spoof' }).status).toBe('rejected')
    expect(changeComment(editor, '删除标注回复', d => { d.reviews![0].messages.pop() }).status).toBe('rejected')
    expect(changeAnnotation(editor, '编辑本地评论', d => { d.reviews![1].messages[0].text = 'spoof' }).status).toBe('rejected')
    expect(changeAnnotation(editor, '删除评论回复', d => { d.reviews![1].messages.pop() }).status).toBe('rejected')

    // 1. CommentThreadPopover resolve, reopen, and delete on annotation use annotation labels and succeed in Dev Mode.
    const popReview = () => editor.state.doc.reviews!.find(r => r.id === 'ann-1')!
    await act(async () => {
      root!.render(
        <CommentThreadPopover
          editor={editor}
          review={popReview()}
          view={{ x: 0, y: 0, zoom: 1 }}
          viewport={{ width: 900, height: 700 }}
        />,
      )
    })
    const resolveBtn = [...host!.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '标为已解决')!
    await act(async () => { resolveBtn.click() })
    expect(popReview().resolved).toBe(true)
    expect(editor.undoLabel).toBe('解决标注')

    await act(async () => {
      root!.render(
        <CommentThreadPopover
          editor={editor}
          review={popReview()}
          view={{ x: 0, y: 0, zoom: 1 }}
          viewport={{ width: 900, height: 700 }}
        />,
      )
    })
    const reopenBtn = [...host!.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '重新打开')!
    await act(async () => { reopenBtn.click() })
    expect(popReview().resolved).toBe(false)
    expect(editor.undoLabel).toBe('重新打开标注')

    // 2. ReviewsPanel single-message edit & delete on annotation route through changeAnnotation.
    editor.set({ tool: 'annotate', commentSelection: 'ann-1' })
    await act(async () => { root!.render(<ReviewsPanel editor={editor} />) })

    const editBtns = [...host!.querySelectorAll<HTMLButtonElement>('button[aria-label="编辑此条消息"]')]
    expect(editBtns).toHaveLength(2)
    await act(async () => { editBtns[0].click() })
    const editArea = host!.querySelector<HTMLTextAreaElement>('textarea[aria-label="编辑消息内容"]')!
    await act(async () => { setFormValue(editArea, 'Updated annotation text') })
    const saveEditBtn = [...host!.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '保存编辑')!
    await act(async () => { saveEditBtn.click() })
    expect(popReview().messages[0].text).toBe('Updated annotation text')
    expect(editor.undoLabel).toBe('编辑标注')

    // Delete second reply -> '删除标注回复'
    const deleteMsgBtns = [...host!.querySelectorAll<HTMLButtonElement>('button[aria-label="删除此条消息"]')]
    expect(deleteMsgBtns).toHaveLength(2)
    await act(async () => { deleteMsgBtns[1].click() })
    expect(popReview().messages).toHaveLength(1)
    expect(editor.undoLabel).toBe('删除标注回复')

    // Delete remaining annotation via CommentThreadPopover -> '删除标注' (button says '删除标注')
    await act(async () => {
      root!.render(
        <CommentThreadPopover
          editor={editor}
          review={popReview()}
          view={{ x: 0, y: 0, zoom: 1 }}
          viewport={{ width: 900, height: 700 }}
        />,
      )
    })
    const deleteAnnBtn = [...host!.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '删除标注')!
    expect(deleteAnnBtn).toBeDefined()
    await act(async () => { deleteAnnBtn.click() })
    expect(editor.state.doc.reviews?.some(r => r.id === 'ann-1')).toBe(false)
    expect(editor.undoLabel).toBe('删除标注')

    // Comment single-message edit & delete still use changeComment labels.
    editor.set({ tool: 'comments', commentSelection: 'cmt-1' })
    await act(async () => { root!.render(<ReviewsPanel editor={editor} />) })
    await act(async () => {
      host!.querySelector<HTMLButtonElement>('button[aria-label="编辑此条消息"]')?.click()
    })
    await act(async () => {
      setFormValue(host!.querySelector<HTMLTextAreaElement>('textarea[aria-label="编辑消息内容"]')!, 'Updated comment')
    })
    await act(async () => {
      ;[...host!.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '保存编辑')?.click()
    })
    expect(editor.undoLabel).toBe('编辑本地评论')
    await act(async () => {
      host!.querySelector<HTMLButtonElement>('button[aria-label="删除此条消息"]')?.click()
    })
    expect(editor.undoLabel).toBe('删除本地评论')
    expect(editor.state.doc.reviews).toHaveLength(0)

    // File read-only fails closed on annotation mutations.
    await act(async () => {
      editor.undo() // restore cmt-1
      editor.undo()
      editor.undo() // restore ann-1
      editor.setMutationRestriction('此文件为只读或已锁定，不能修改。', 'file-readonly')
      editor.set({ commentSelection: 'ann-1' })
    })
    await act(async () => { root!.render(<ReviewsPanel editor={editor} />) })
    await act(async () => {
      host!.querySelector<HTMLButtonElement>('button[aria-label="删除此条消息"]')?.click()
    })
    expect(editor.state.doc.reviews?.some(r => r.id === 'ann-1')).toBe(true)
    expect(editor.state.commentSelection).toBe('ann-1')
  })

  test('defect 3: All Pages excludes protected pages (library, Figma internal, Sketch auxiliary) and switches visible pages via editor.switchPage', async () => {
    const doc = blank('ProtectedReviews7513')
    doc.schemaVersion = 39
    const page1 = doc.pages[0]
    const page2 = { id: uid(), name: 'Visible Page 2', children: [] as string[], background: '#ffffff' }
    const libPage = { id: uid(), name: 'External Library Page', children: [] as string[], background: '#ffffff' }
    const internalPage = { id: uid(), name: 'Figma Internal', children: [] as string[], background: '#ffffff' }
    const sketchAuxPage = { id: uid(), name: 'Sketch Aux', children: [] as string[], background: '#ffffff' }
    doc.pages.push(page2, libPage, internalPage, sketchAuxPage)

    const system = (doc.designSystem = emptySystem())
    system.libraries['ext-kit'] = {
      name: 'External UI Kit',
      version: 1,
      digest: 'abc123',
      componentIds: [],
      nodeMap: {},
      pageId: libPage.id,
    }
    system.sketchContainers = {
      figDocument: { source: 'figma', internalPages: [internalPage.id] },
      sketchAuxiliaryPages: { [sketchAuxPage.id]: 'symbols' },
    }
    doc.reviews = [
      {
        id: 'rev-p1', pageId: page1.id, position: { x: 10, y: 10 }, kind: 'comment', resolved: false,
        messages: [{ id: 'm1', author: 'A', text: 'Page 1 visible note', createdAt: 1000 }],
      },
      {
        id: 'rev-p2', pageId: page2.id, position: { x: 20, y: 20 }, kind: 'comment', resolved: false,
        messages: [{ id: 'm2', author: 'A', text: 'Page 2 visible note', createdAt: 2000 }],
      },
      {
        id: 'rev-lib', pageId: libPage.id, position: { x: 30, y: 30 }, kind: 'comment', resolved: false,
        messages: [{ id: 'm3', author: 'Lib', text: 'Secret external library comment', createdAt: 3000 }],
      },
      {
        id: 'rev-int', pageId: internalPage.id, position: { x: 40, y: 40 }, kind: 'comment', resolved: false,
        messages: [{ id: 'm4', author: 'Int', text: 'Secret internal page comment', createdAt: 4000 }],
      },
      {
        id: 'rev-aux', pageId: sketchAuxPage.id, position: { x: 50, y: 50 }, kind: 'comment', resolved: false,
        messages: [{ id: 'm5', author: 'Aux', text: 'Secret sketch aux comment', createdAt: 5000 }],
      },
    ]
    assertWasmValid(doc)

    const editor = makeEditor(doc)
    const switchPageSpy = vi.spyOn(editor, 'switchPage')
    await act(async () => { root!.render(<ReviewsPanel editor={editor} />) })

    const allPagesBtn = [...host!.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '全部页面')!
    await act(async () => { allPagesBtn.click() })

    const threads = [...host!.querySelectorAll<HTMLButtonElement>('button.review-thread')]
    const threadTexts = threads.map(el => el.textContent ?? '')
    expect(threads).toHaveLength(2)
    expect(threadTexts.some(t => t.includes('Page 1 visible note'))).toBe(true)
    expect(threadTexts.some(t => t.includes('Page 2 visible note'))).toBe(true)
    expect(host!.textContent).not.toContain('Secret external library comment')
    expect(host!.textContent).not.toContain('Secret internal page comment')
    expect(host!.textContent).not.toContain('Secret sketch aux comment')

    // Clicking Page 2's review switches via editor.switchPage (not raw editor.set({ page })).
    const page2Thread = threads.find(el => el.textContent?.includes('Page 2 visible note'))!
    await act(async () => { page2Thread.click() })
    expect(switchPageSpy).toHaveBeenCalledWith(page2.id)
    expect(editor.state.page).toBe(page2.id)
    expect(editor.state.commentSelection).toBe('rev-p2')
    expect(editor.state.tool).toBe('comments')
  })

  test('defect 4: CommentDraftComposer exposes all 8 pinnable annotation properties including opacity and gap', async () => {
    const doc = blank('DraftPins7513')
    doc.schemaVersion = 39
    const frame = node('frame', 20, 20, 200, 100)
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    assertWasmValid(doc)

    const editor = makeEditor(doc)
    const draft = { position: { x: 60, y: 60 }, nodeId: frame.id, kind: 'annotation' as const, pageId: doc.pages[0].id }
    editor.set({ tool: 'annotate', commentDraft: draft })

    await act(async () => {
      root!.render(
        <CommentDraftComposer
          editor={editor}
          draft={draft}
          view={{ x: 0, y: 0, zoom: 1 }}
          viewport={{ width: 800, height: 600 }}
        />,
      )
    })

    const checkboxes = [...host!.querySelectorAll<HTMLInputElement>('.annotation-pin-selector input[type="checkbox"]')]
    expect(checkboxes).toHaveLength(PINNABLE_ANNOTATION_PROPERTIES.length)
    for (const prop of PINNABLE_ANNOTATION_PROPERTIES) {
      expect(host!.querySelector(`[data-testid="annotation-draft-pin-${prop}"]`)).not.toBeNull()
    }

    await act(async () => {
      host!.querySelector<HTMLInputElement>('[data-testid="annotation-draft-pin-opacity"]')?.click()
      host!.querySelector<HTMLInputElement>('[data-testid="annotation-draft-pin-gap"]')?.click()
      setFormValue(host!.querySelector<HTMLTextAreaElement>('textarea')!, 'Check opacity and gap')
    })
    await act(async () => {
      host!.querySelector<HTMLButtonElement>('button[type="submit"]')?.click()
    })

    const saved = editor.state.doc.reviews?.[0]
    expect(saved?.properties).toEqual(['opacity', 'gap'])
    expect(saved?.pinnedProperties).toEqual(['opacity', 'gap'])
  })
})

describe('#7513 Part 2: Check Designs (design-ai/check-designs.ts)', () => {
  test('defect 5: checkDesigns resolves extended variable collection overrides in default and non-default modes matching Rust WASM', () => {
    const doc = blank('ExtendedCollection7513')
    doc.schemaVersion = 15
    const system = (doc.designSystem = emptySystem())
    system.collections.brand = {
      name: 'Brand',
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
    }
    system.collections.brandExt = {
      name: 'BrandExt',
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
      extendsCollectionId: 'brand',
      overrides: {
        'v-bg': { Light: '#14532d', Dark: '#064e3b' },
      },
    }
    // Document activeModes contains both base and extended default modes (standard state after createExtendedCollection).
    system.activeModes = { brand: 'Light', brandExt: 'Light' }
    system.variables['v-bg'] = {
      name: 'brand/bg',
      collection: 'brand',
      kind: 'color',
      values: { Light: '#2563eb', Dark: '#1e3a8a' },
    }

    const extFrame = node('frame', 0, 0, 200, 120)
    extFrame.name = 'BrandExtFrame'
    extFrame.variableModes = { brandExt: 'Light' }
    const extRect = node('rectangle', 10, 10, 80, 60)
    extRect.name = 'ExtMatchRect'
    extRect.fills = [paint('#14532d')]
    const nestedBaseFrame = node('frame', 100, 10, 80, 60)
    nestedBaseFrame.name = 'ResetToBaseDark'
    nestedBaseFrame.variableModes = { brand: 'Dark' }
    const nestedDarkRect = node('rectangle', 10, 10, 40, 40)
    nestedDarkRect.fills = [paint('#1e3a8a')]
    nestedBaseFrame.children = [nestedDarkRect.id]
    extFrame.children = [extRect.id, nestedBaseFrame.id]

    const baseRect = node('rectangle', 240, 0, 80, 60)
    baseRect.name = 'BaseMatchRect'
    baseRect.fills = [paint('#2563eb')]

    doc.nodes = {
      [extFrame.id]: extFrame,
      [extRect.id]: extRect,
      [nestedBaseFrame.id]: nestedBaseFrame,
      [nestedDarkRect.id]: nestedDarkRect,
      [baseRect.id]: baseRect,
    }
    doc.pages[0].children = [extFrame.id, baseRect.id]
    assertWasmValid(doc)

    const report = checkDesigns(doc, {
      pageId: doc.pages[0].id,
      nodeIds: [],
      libraries: new Set(),
      contrast: null,
    })
    expect(report.status).toBe('ok')
    if (report.status !== 'ok') return

    const extRow = report.rows.colors.find(r => r.field === 'fills.0.color' && r.nodeIds.includes(extRect.id))
    expect(extRow?.choices[0]).toMatchObject({ id: 'v-bg', value: '#14532d', exact: true })

    const baseRow = report.rows.colors.find(r => r.field === 'fills.0.color' && r.nodeIds.includes(baseRect.id))
    expect(baseRow?.choices[0]).toMatchObject({ id: 'v-bg', value: '#2563eb', exact: true })

    const nestedDarkRow = report.rows.colors.find(r => r.field === 'fills.0.color' && r.nodeIds.includes(nestedDarkRect.id))
    expect(nestedDarkRow?.choices[0]).toMatchObject({ id: 'v-bg', value: '#1e3a8a', exact: true })

    // Bind via real Rust WASM Editor and confirm exported CSS agrees on #14532d.
    const editor = makeEditor(doc)
    const applied = editor.change('Bind extended color', draft =>
      applyDesignCheckFixes(draft, [{ row: extRow!, choice: extRow!.choices[0] }]),
    )
    expect(applied.status).toBe('committed')
    expect(editor.state.doc.nodes[extRect.id].bindings?.['fills.0.color']).toBe('v-bg')
    const exported = exportDesignCode(editor.state.doc, { syntax: 'css', nodeIds: [extRect.id] })
    expect(exported.css).toContain('#14532d')
    expect(exported.css).not.toContain('#2563eb')
  })

  test('defect 6: checkDesigns keeps user-authored instance slotContents editable while inherited instanceOrigin sublayers and locked slots stay non-editable', () => {
    const doc = blank('InstanceSlots7513')
    doc.schemaVersion = 39
    const pageId = doc.pages[0].id
    const system = (doc.designSystem = emptySystem())
    system.collections.colors = { name: 'Colors', modes: ['light'], defaultMode: 'light' }
    system.variables.accent = { name: 'accent', collection: 'colors', kind: 'color', values: { light: '#2563eb' } }

    const comp = node('frame', 0, 0, 200, 160)
    comp.name = 'CardMaster'
    comp.component = { variants: {}, properties: {} }
    const inheritedBg = node('rectangle', 0, 0, 200, 40)
    inheritedBg.name = 'Header'
    inheritedBg.fills = [paint('#2563eb')]
    const slotContainer = node('frame', 0, 40, 200, 120)
    slotContainer.name = 'BodySlot'
    slotContainer.fills = []
    comp.children = [inheritedBg.id, slotContainer.id]

    const slotRect = node('rectangle', 10, 10, 80, 40)
    slotRect.name = 'SlotRect'
    slotRect.fills = [paint('#2563eb')]
    const slotGroup = node('frame', 10, 60, 100, 40)
    slotGroup.name = 'SlotGroup'
    slotGroup.fills = []
    const slotNested = node('rectangle', 5, 5, 30, 30)
    slotNested.name = 'SlotNested'
    slotNested.fills = [paint('#2563eb')]
    slotGroup.children = [slotNested.id]

    doc.nodes = {
      [comp.id]: comp,
      [inheritedBg.id]: inheritedBg,
      [slotContainer.id]: slotContainer,
      [slotRect.id]: slotRect,
      [slotGroup.id]: slotGroup,
      [slotNested.id]: slotNested,
    }
    doc.pages[0].children = [comp.id, slotRect.id, slotGroup.id]
    stampKeys(doc, comp.id)
    const slotId = declareSlot(doc, slotContainer.id, 'Body', 'body')

    const editor = makeEditor(doc)
    const instRes = editor.change('Insert and assign slot', draft => {
      const instId = insertInstance(draft, comp.id, pageId, { x: 260, y: 0 })
      assignSlot(draft, instId, slotId, [slotRect.id, slotGroup.id])
    })
    expect(instRes.status).toBe('committed')

    const liveDoc = editor.state.doc
    const instId = liveDoc.pages[0].children.find(id => Boolean(liveDoc.nodes[id]?.instance))!
    const inheritedHeader = Object.values(liveDoc.nodes).find(
      n => n.instanceOrigin?.owner === instId && n.name === 'Header',
    )!
    expect(inheritedHeader).toBeDefined()

    const report = checkDesigns(liveDoc, {
      pageId,
      nodeIds: [instId],
      libraries: new Set(),
      contrast: null,
    })
    expect(report.status).toBe('ok')
    if (report.status !== 'ok') return

    const slotRectRow = report.rows.colors.find(r => r.field === 'fills.0.color' && r.nodeIds.includes(slotRect.id))
    const slotNestedRow = report.rows.colors.find(r => r.field === 'fills.0.color' && r.nodeIds.includes(slotNested.id))
    const inheritedRow = report.rows.colors.find(r => r.field === 'fills.0.color' && r.nodeIds.includes(inheritedHeader.id))

    expect(slotRectRow?.editable).toBe(true)
    expect(slotNestedRow?.editable).toBe(true)
    expect(inheritedRow?.editable).toBe(false)

    // Apply fix to user-authored slot layers via real Rust WASM Editor.
    const fixRes = editor.change('Bind slot fills', draft =>
      applyDesignCheckFixes(draft, [{ row: slotRectRow!, choice: slotRectRow!.choices[0] }]),
    )
    expect(fixRes.status).toBe('committed')
    expect(editor.state.doc.nodes[slotRect.id].bindings?.['fills.0.color']).toBe('accent')
    expect(editor.state.doc.nodes[slotNested.id].bindings?.['fills.0.color']).toBe('accent')

    // Locking the instance disables editing for its slot contents too.
    editor.undo()
    editor.change('Lock instance', draft => { draft.nodes[instId].locked = true })
    const lockedReport = checkDesigns(editor.state.doc, {
      pageId,
      nodeIds: [instId],
      libraries: new Set(),
      contrast: null,
    })
    expect(lockedReport.status).toBe('ok')
    if (lockedReport.status !== 'ok') return
    const lockedSlotRow = lockedReport.rows.colors.find(r => r.field === 'fills.0.color' && r.nodeIds.includes(slotRect.id))
    expect(lockedSlotRow?.editable).toBe(false)
    expect(() => applyDesignCheckFixes(editor.state.doc, [{ row: slotRectRow!, choice: slotRectRow!.choices[0] }])).toThrow()
  })

  test('defect 7: numericFields skips textStyle.lineHeight when lineHeightAuto is true while keeping explicit lineHeight checked', () => {
    const doc = blank('AutoLineHeight7513')
    doc.schemaVersion = 39
    const system = (doc.designSystem = emptySystem())
    system.collections.type = { name: 'Type', modes: ['default'], defaultMode: 'default' }
    system.variables.lh192 = {
      name: 'type/lh-19.2',
      collection: 'type',
      kind: 'number',
      scopes: ['LINE_HEIGHT'],
      values: { default: 19.2 },
    }

    const autoText = node('text', 0, 0, 160, 24)
    autoText.name = 'AutoLH'
    autoText.text = 'Auto line height'
    autoText.fontSize = 16
    autoText.textStyle = { ...defaultTextStyle(), lineHeight: 1.2, lineHeightAuto: true }

    const explicitText = node('text', 0, 40, 160, 24)
    explicitText.name = 'ExplicitLH'
    explicitText.text = 'Explicit line height'
    explicitText.fontSize = 16
    explicitText.textStyle = { ...defaultTextStyle(), lineHeight: 1.2, lineHeightAuto: false }

    doc.nodes = { [autoText.id]: autoText, [explicitText.id]: explicitText }
    doc.pages[0].children = [autoText.id, explicitText.id]
    assertWasmValid(doc)

    const report = checkDesigns(doc, {
      pageId: doc.pages[0].id,
      nodeIds: [],
      libraries: new Set(),
      contrast: null,
    })
    expect(report.status).toBe('ok')
    if (report.status !== 'ok') return

    const autoLhRow = report.rows.typography.find(r => r.field === 'textStyle.lineHeight' && r.nodeIds.includes(autoText.id))
    expect(autoLhRow).toBeUndefined()

    const explicitLhRow = report.rows.typography.find(r => r.field === 'textStyle.lineHeight' && r.nodeIds.includes(explicitText.id))
    expect(explicitLhRow).toBeDefined()
    expect(explicitLhRow?.choices[0]).toMatchObject({ id: 'lh192', value: 19.2, exact: true })
  })

  test('defect 8: checkDesigns excludes protected pages and applyDesignCheckFixes fails closed atomically on protected pages and library nodes', () => {
    const doc = blank('ProtectedCheck7513')
    doc.schemaVersion = 39
    const system = (doc.designSystem = emptySystem())
    system.collections.colors = { name: 'Colors', modes: ['light'], defaultMode: 'light' }
    system.variables.primary = { name: 'primary', collection: 'colors', kind: 'color', values: { light: '#2563eb' } }

    const userRect = node('rectangle', 0, 0, 80, 60)
    userRect.name = 'UserRect'
    userRect.fills = [paint('#2563eb')]

    const libRect = node('rectangle', 0, 0, 80, 60)
    libRect.name = 'LibRect'
    libRect.fills = [paint('#2563eb')]
    const libPage = { id: uid(), name: 'External Library', children: [libRect.id], background: '#ffffff' }

    const internalRect = node('rectangle', 0, 0, 80, 60)
    internalRect.fills = [paint('#2563eb')]
    const internalPage = { id: uid(), name: 'Internal Page', children: [internalRect.id], background: '#ffffff' }

    const auxRect = node('rectangle', 0, 0, 80, 60)
    auxRect.fills = [paint('#2563eb')]
    const auxPage = { id: uid(), name: 'Sketch Aux', children: [auxRect.id], background: '#ffffff' }

    doc.pages[0].children = [userRect.id]
    doc.pages.push(libPage, internalPage, auxPage)
    doc.nodes = {
      [userRect.id]: userRect,
      [libRect.id]: libRect,
      [internalRect.id]: internalRect,
      [auxRect.id]: auxRect,
    }
    system.libraries['ext-lib'] = {
      name: 'External Kit',
      version: 1,
      digest: 'deadbeef',
      componentIds: [libRect.id],
      nodeMap: { [libRect.id]: libRect.id },
      pageId: libPage.id,
    }
    system.sketchContainers = {
      figDocument: { source: 'figma', internalPages: [internalPage.id] },
      sketchAuxiliaryPages: { [auxPage.id]: 'symbols' },
    }
    assertWasmValid(doc)

    // Protected pages are rejected from checkDesigns.
    expect(checkDesigns(doc, { pageId: libPage.id, nodeIds: [], libraries: new Set(), contrast: null }).status).toBe('invalid-selection')
    expect(checkDesigns(doc, { pageId: libPage.id, nodeIds: [libRect.id], libraries: new Set(), contrast: null }).status).toBe('invalid-selection')
    expect(checkDesigns(doc, { pageId: internalPage.id, nodeIds: [], libraries: new Set(), contrast: null }).status).toBe('invalid-selection')
    expect(checkDesigns(doc, { pageId: auxPage.id, nodeIds: [], libraries: new Set(), contrast: null }).status).toBe('invalid-selection')

    // User page still scans normally, while library-owned nodes without a library pageId stay non-editable.
    const orphanLibNode = node('rectangle', 120, 0, 80, 60)
    orphanLibNode.name = 'OrphanLibComp'
    orphanLibNode.fills = [paint('#2563eb')]
    doc.nodes[orphanLibNode.id] = orphanLibNode
    doc.pages[0].children.push(orphanLibNode.id)
    system.libraries['ext-lib'].componentIds.push(orphanLibNode.id)

    const userReport = checkDesigns(doc, { pageId: doc.pages[0].id, nodeIds: [], libraries: new Set(), contrast: null })
    expect(userReport.status).toBe('ok')
    if (userReport.status !== 'ok') return
    const userRow = userReport.rows.colors.find(r => r.field === 'fills.0.color' && r.nodeIds.includes(userRect.id))!
    const orphanLibRow = userReport.rows.colors.find(r => r.field === 'fills.0.color' && r.nodeIds.includes(orphanLibNode.id))!
    expect(userRow.editable).toBe(true)
    expect(orphanLibRow.editable).toBe(false)

    // Forged/stale fixes targeting protected pages or library-owned nodes fail closed atomically without mutating either userRect or protected nodes.
    const choice = userRow.choices[0]
    for (const protectedNode of [libRect, internalRect, auxRect, orphanLibNode]) {
      const forgedRow: DesignCheckRow = {
        id: 999,
        category: 'colors',
        kind: 'variable',
        field: 'fills.0.color',
        current: '#2563eb',
        nodeIds: [protectedNode.id],
        choices: [choice],
        editable: true,
      }
      expect(() =>
        applyDesignCheckFixes(doc, [
          { row: userRow, choice },
          { row: forgedRow, choice },
        ]),
      ).toThrow()
      expect(doc.nodes[protectedNode.id].bindings).toBeUndefined()
      expect(doc.nodes[userRect.id].bindings).toBeUndefined()
    }
  })
})
