// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { emptySystem } from '../../design-system'
import { Editor } from '../../engine'
import { interfacePreference } from '../../interface-preference'
import { Layers } from '../../Layers'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint, validateDocument, type DesignDocument } from '../../model'
import { openPlugin, parsePluginManifest, type PluginBundle } from './index'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
let root: Root | undefined

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  document.body.replaceChildren()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function makeBundle(id: string, main: string): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name: `Regression ${id}`,
      id: `local.test.figma.${id}`,
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
      networkAccess: { allowedDomains: ['none'] },
    }),
    main,
    ui: null,
  }
}

async function runPlugin(editor: Editor, id: string, main: string) {
  const messages: unknown[] = []
  const run = await openPlugin(editor, makeBundle(id, main), {
    onPostMessage: msg => messages.push(msg),
  })
  try {
    return { closeMessage: run.closeMessage, messages }
  } finally {
    run.close()
  }
}

describe('Figma plugin API compatibility (#4535, #4544, #4553, #4555, #4600)', () => {
  it('#4535 supports legacy horizontalPadding and verticalPadding on frames and completes Styler Extract Styles', async () => {
    const doc = blank('Styler #4535')
    doc.schemaVersion = 4
    const page = doc.pages[0]
    const existing = node('rectangle', 12, 18, 40, 30)
    existing.name = 'Existing Rect'
    existing.fills = [paint('#334455')]
    doc.nodes[existing.id] = existing
    page.children = [existing.id]
    doc.designSystem = {
      ...emptySystem(),
      styles: {
        'style-primary': { name: 'Brand/Primary', kind: 'paint', value: [paint('#2563eb')] },
        'style-accent': { name: 'Brand/Accent', kind: 'paint', value: [paint('#ef4444')] },
      },
    }
    const editor = makeEditor(doc)

    const { closeMessage, messages } = await runPlugin(editor, 'styler-4535', `
      const styles = figma.getLocalPaintStyles()
      const main = figma.createFrame()
      main.name = 'main'
      main.layoutMode = 'VERTICAL'
      main.horizontalPadding = 24
      main.verticalPadding = 16
      main.itemSpacing = 12
      const preFrame = figma.createFrame()
      preFrame.name = 'before-layout'
      preFrame.horizontalPadding = 10
      preFrame.verticalPadding = 8
      for (const style of styles) {
        const swatch = figma.createRectangle()
        swatch.name = style.name
        swatch.resize(80, 80)
        swatch.fillStyleId = style.id
        main.appendChild(swatch)
      }
      const rect = figma.currentPage.children.find(n => n.name === 'Existing Rect')
      let rectError = null
      try { rect.horizontalPadding = 4 } catch (err) { rectError = String(err.message || err) }
      figma.ui.postMessage({
        mainHasProp: 'horizontalPadding' in main && 'verticalPadding' in main,
        rectHasProp: 'horizontalPadding' in rect || 'verticalPadding' in rect,
        mainPadding: [main.horizontalPadding, main.verticalPadding, main.paddingTop, main.paddingRight, main.paddingBottom, main.paddingLeft],
        prePadding: [preFrame.horizontalPadding, preFrame.verticalPadding],
        swatches: main.children.map(c => c.name),
        rectError,
      })
      figma.closePlugin('extracted')
    `)
    expect(closeMessage).toBe('extracted')
    expect(messages[0]).toEqual({
      mainHasProp: true,
      rectHasProp: false,
      mainPadding: [24, 16, 16, 24, 16, 24],
      prePadding: [10, 8],
      swatches: ['Brand/Primary', 'Brand/Accent'],
      rectError: expect.stringContaining('horizontalPadding is only available on frames'),
    })

    const saved = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
    const mainFrame = Object.values(saved.nodes).find(n => n.name === 'main')
    expect(mainFrame?.layout?.padding).toEqual([16, 24, 16, 24])
    expect(mainFrame?.children).toHaveLength(2)
    expect(saved.nodes[existing.id]?.name).toBe('Existing Rect')
  })

  it('#4544 avoids double-applying ancestor offset when moving a pre-compensated child out of a group', async () => {
    for (const withSibling of [false, true]) {
      const doc = blank(`Send to top #4544 sibling=${withSibling}`)
      const page = doc.pages[0]
      const frame = node('frame', 50, 40, 200, 160)
      frame.name = 'Outer Frame'
      const group = node('group', 9, 13, 60, 40)
      group.name = 'Inner Group'
      const rect = node('rectangle', 8, 6, 30, 20)
      rect.name = 'Target Rect'
      group.children = [rect.id]
      if (withSibling) {
        const sibling = node('rectangle', 20, 10, 15, 15)
        sibling.name = 'Sibling Rect'
        doc.nodes[sibling.id] = sibling
        group.children.push(sibling.id)
      }
      frame.children = [group.id]
      doc.nodes[frame.id] = frame
      doc.nodes[group.id] = group
      doc.nodes[rect.id] = rect
      page.children = [frame.id]

      const editor = makeEditor(doc)
      editor.set({ selection: [rect.id] })

      const { closeMessage } = await runPlugin(editor, `send-to-top-4544-${withSibling}`, `
        const target = figma.currentPage.selection[0]
        let parent = target.parent
        while (parent && parent.type !== 'PAGE') {
          target.x += parent.x
          target.y += parent.y
          parent = parent.parent
        }
        figma.currentPage.appendChild(target)
        figma.closePlugin('sent')
      `)
      expect(closeMessage).toBe('sent')

      const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
      expect(reopened.pages[0].children).toContain(rect.id)
      expect(reopened.nodes[rect.id].transform[4]).toBeCloseTo(67, 6)
      expect(reopened.nodes[rect.id].transform[5]).toBeCloseTo(59, 6)
      if (withSibling) {
        expect(reopened.nodes[group.id]).toBeDefined()
        expect(reopened.nodes[group.id].children).toHaveLength(1)
      } else {
        expect(reopened.nodes[group.id]).toBeUndefined()
      }
    }

    // Control: standalone appendChild without manual coordinate pre-compensation keeps world position.
    const controlDoc = blank('Send to top control #4544')
    const page = controlDoc.pages[0]
    const frame = node('frame', 50, 40, 200, 160)
    const group = node('group', 9, 13, 60, 40)
    const rect = node('rectangle', 8, 6, 30, 20)
    group.children = [rect.id]
    frame.children = [group.id]
    controlDoc.nodes[frame.id] = frame
    controlDoc.nodes[group.id] = group
    controlDoc.nodes[rect.id] = rect
    page.children = [frame.id]
    const controlEditor = makeEditor(controlDoc)
    controlEditor.set({ selection: [rect.id] })

    const { closeMessage } = await runPlugin(controlEditor, 'standalone-append-4544', `
      const target = figma.currentPage.selection[0]
      figma.currentPage.appendChild(target)
      figma.closePlugin('moved')
    `)
    expect(closeMessage).toBe('moved')
    expect(controlEditor.authoredDocument.nodes[rect.id].transform[4]).toBeCloseTo(67, 6)
    expect(controlEditor.authoredDocument.nodes[rect.id].transform[5]).toBeCloseTo(59, 6)
    expect(controlEditor.authoredDocument.nodes[group.id]).toBeUndefined()
  })

  it('#4553 supports writing, reading, reopening, undoing, and fail-closed validation of exportSettings', async () => {
    const doc = blank('ExportSettings #4553')
    const page = doc.pages[0]
    const frame = node('frame', 10, 20, 120, 80)
    frame.name = 'Card'
    const rect = node('rectangle', 10, 10, 40, 40)
    rect.name = 'Icon'
    const locked = node('rectangle', 200, 20, 40, 40)
    locked.name = 'Locked'
    locked.locked = true
    frame.children = [rect.id]
    doc.nodes[frame.id] = frame
    doc.nodes[rect.id] = rect
    doc.nodes[locked.id] = locked
    page.children = [frame.id, locked.id]

    const editor = makeEditor(doc)
    editor.set({ selection: [rect.id] })
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)

    // Android Resources Export (new slice + PNG contentsOnly) & Lazy Export presets (iOS/Android/Web/JPG/PDF/WIDTH)
    const { closeMessage, messages } = await runPlugin(editor, 'export-settings-4553', `
      const selected = figma.currentPage.selection[0]
      const slice = figma.createSlice()
      slice.name = 'ic_launcher'
      slice.resize(40, 40)
      slice.x = selected.x
      slice.y = selected.y
      selected.parent.appendChild(slice)
      slice.exportSettings = [{ format: 'PNG', contentsOnly: true }]

      const card = figma.currentPage.children.find(n => n.name === 'Card')
      card.exportSettings = [
        { format: 'PNG', suffix: '', constraint: { type: 'SCALE', value: 1 }, contentsOnly: true },
        { format: 'PNG', suffix: '@2x', constraint: { type: 'SCALE', value: 2 }, contentsOnly: false, useAbsoluteBounds: true },
        { format: 'PNG', suffix: 'drawable-xhdpi/', constraint: { type: 'WIDTH', value: 96 } },
        { format: 'JPG', suffix: '_photo', constraint: { type: 'HEIGHT', value: 64 } },
        { format: 'SVG', suffix: '_vec', svgIdAttribute: true, svgOutlineText: false },
        { format: 'PDF', suffix: '_doc' },
      ]

      figma.ui.postMessage({
        sliceSettings: slice.exportSettings,
        cardSettings: card.exportSettings,
      })
      figma.closePlugin('ok')
    `)
    expect(closeMessage).toBe('ok')
    expect(messages[0]).toEqual({
      sliceSettings: [
        { format: 'PNG', suffix: '', contentsOnly: true, useAbsoluteBounds: false, colorProfile: 'DOCUMENT', constraint: { type: 'SCALE', value: 1 } },
      ],
      cardSettings: [
        { format: 'PNG', suffix: '', contentsOnly: true, useAbsoluteBounds: false, colorProfile: 'DOCUMENT', constraint: { type: 'SCALE', value: 1 } },
        { format: 'PNG', suffix: '@2x', contentsOnly: false, useAbsoluteBounds: true, colorProfile: 'DOCUMENT', constraint: { type: 'SCALE', value: 2 } },
        { format: 'PNG', suffix: 'drawable-xhdpi/', contentsOnly: true, useAbsoluteBounds: false, colorProfile: 'DOCUMENT', constraint: { type: 'WIDTH', value: 96 } },
        { format: 'JPG', suffix: '_photo', contentsOnly: true, useAbsoluteBounds: false, colorProfile: 'DOCUMENT', constraint: { type: 'HEIGHT', value: 64 } },
        { format: 'SVG', suffix: '_vec', contentsOnly: true, useAbsoluteBounds: false, colorProfile: 'DOCUMENT', svgIdAttribute: true, svgOutlineText: false, svgSimplifyStroke: true },
        { format: 'PDF', suffix: '_doc', contentsOnly: true, useAbsoluteBounds: false, colorProfile: 'DOCUMENT' },
      ],
    })

    // Cold FD binary save/reopen preserves all presets identically.
    const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
    const reopenedEditor = makeEditor(reopened)
    const { closeMessage: readClose, messages: readMsgs } = await runPlugin(reopenedEditor, 'export-settings-read-4553', `
      const card = figma.currentPage.children.find(n => n.name === 'Card')
      const slice = card.children.find(n => n.type === 'SLICE')
      figma.ui.postMessage({ sliceSettings: slice.exportSettings, cardSettings: card.exportSettings })
      card.exportSettings = []
      figma.ui.postMessage({ cleared: card.exportSettings })
      figma.closePlugin('read')
    `)
    expect(readClose).toBe('read')
    expect(readMsgs[0]).toEqual(messages[0])
    expect(readMsgs[1]).toEqual({ cleared: [] })
    expect(reopenedEditor.authoredDocument.nodes[frame.id].exportSettings).toBeUndefined()

    // Single undo restores the original document cleanly.
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)

    // Fail-closed: unsupported format, invalid suffix, fractional WIDTH, and locked layer reject without changing FD bytes.
    const failCases = [
      `figma.currentPage.children[0].exportSettings = [{ format: 'JSON_REST_V1' }]`,
      `figma.currentPage.children[0].exportSettings = [{ format: 'PNG', suffix: '../escape' }]`,
      `figma.currentPage.children[0].exportSettings = [{ format: 'PNG', constraint: { type: 'WIDTH', value: 12.5 } }]`,
      `figma.currentPage.children.find(n => n.name === 'Locked').exportSettings = [{ format: 'PNG' }]`,
    ]
    for (const [idx, script] of failCases.entries()) {
      await expect(runPlugin(editor, `export-fail-${idx}`, script)).rejects.toThrow()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
    }
  })

  it('#4555 wires GroupNode and FrameNode expanded to layer disclosure state with UI sync and document isolation', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const docA = blank('Expanded A #4555')
    const pageA = docA.pages[0]
    const groupA = node('group', 10, 10, 80, 60)
    groupA.name = 'Group A'
    const childA = node('rectangle', 5, 5, 20, 20)
    childA.name = 'Child A'
    groupA.children = [childA.id]
    const frameA = node('frame', 120, 10, 100, 80)
    frameA.name = 'Frame A'
    const fChildA = node('rectangle', 4, 4, 20, 20)
    fChildA.name = 'Frame Child A'
    frameA.children = [fChildA.id]
    docA.nodes[groupA.id] = groupA
    docA.nodes[childA.id] = childA
    docA.nodes[frameA.id] = frameA
    docA.nodes[fChildA.id] = fChildA
    pageA.children = [groupA.id, frameA.id]

    const editor = makeEditor(docA)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(<Layers editor={editor} showPages={false} />)
    })
    const rowOf = (id: string) => host.querySelector<HTMLElement>(`[data-layer-id="${id}"]`)
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)

    // Initially collapsed in Figma layout; child rows hidden.
    expect(rowOf(childA.id)).toBeNull()
    expect(editor.isLayerExpanded(groupA.id, 'figma')).toBe(false)

    // Expand via plugin: UI layer tree shows child rows without mutating FD bytes or undo stack.
    let result!: Awaited<ReturnType<typeof runPlugin>>
    await act(async () => {
      result = await runPlugin(editor, 'expand-open-4555', `
        const group = figma.currentPage.children.find(n => n.name === 'Group A')
        const frame = figma.currentPage.children.find(n => n.name === 'Frame A')
        const initial = [group.expanded, frame.expanded, 'expanded' in group, 'expanded' in frame]
        group.expanded = true
        frame.expanded = true
        const after = [group.expanded, frame.expanded]
        figma.ui.postMessage({ initial, after })
        figma.closePlugin('opened')
      `)
    })
    expect(result.closeMessage).toBe('opened')
    expect(result.messages[0]).toEqual({ initial: [false, false, true, true], after: [true, true] })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
    expect(editor.canUndo).toBe(false)
    expect(rowOf(childA.id)).not.toBeNull()
    expect(rowOf(fChildA.id)).not.toBeNull()

    // Collapse via UI caret -> plugin reads false; collapse newly created frame via plugin -> editor stores false.
    const toggleBtn = rowOf(groupA.id)?.querySelector<HTMLButtonElement>('button.disclosure')
    expect(toggleBtn).toBeTruthy()
    await act(async () => { toggleBtn!.click() })
    expect(rowOf(childA.id)).toBeNull()

    await act(async () => {
      result = await runPlugin(editor, 'expand-check-and-create-4555', `
        const group = figma.currentPage.children.find(n => n.name === 'Group A')
        const frame = figma.currentPage.children.find(n => n.name === 'Frame A')
        const created = figma.createFrame()
        created.name = 'Pattern Frame'
        const dot = figma.createEllipse()
        created.appendChild(dot)
        created.expanded = false
        frame.expanded = false
        figma.ui.postMessage({ groupExpanded: group.expanded, frameExpanded: frame.expanded, createdId: created.id, createdExpanded: created.expanded })
        figma.closePlugin('done')
      `)
    })
    expect(result.closeMessage).toBe('done')
    const payload = result.messages[0] as { groupExpanded: boolean; frameExpanded: boolean; createdId: string; createdExpanded: boolean }
    expect(payload.groupExpanded).toBe(false)
    expect(payload.frameExpanded).toBe(false)
    expect(payload.createdExpanded).toBe(false)
    expect(editor.isLayerExpanded(payload.createdId, 'figma')).toBe(false)
    expect(rowOf(fChildA.id)).toBeNull()

    // Failed plugin turn rolls back pending expanded writes.
    await expect(runPlugin(editor, 'expand-rollback-4555', `
      const group = figma.currentPage.children.find(n => n.name === 'Group A')
      group.expanded = true
      throw new Error('boom after expanded write')
    `)).rejects.toThrow('boom after expanded write')
    expect(editor.isLayerExpanded(groupA.id, 'figma')).toBe(false)

    // Document-switch isolation: Doc B sharing the same node ID does NOT inherit Doc A's expanded state.
    await act(async () => {
      await runPlugin(editor, 'expand-docA-4555', `
        const group = figma.currentPage.children.find(n => n.name === 'Group A')
        group.expanded = true
        figma.closePlugin('ok')
      `)
    })
    expect(editor.isLayerExpanded(groupA.id, 'figma')).toBe(true)

    const docB = blank('Expanded B #4555')
    const groupB = { ...structuredClone(groupA), name: 'Group B' }
    const childB = { ...structuredClone(childA), name: 'Child B' }
    docB.nodes[groupB.id] = groupB
    docB.nodes[childB.id] = childB
    docB.pages[0].children = [groupB.id]
    await act(async () => { editor.load(docB) })
    expect(editor.isLayerExpanded(groupB.id, 'figma')).toBe(false)
    const docBRead = await runPlugin(editor, 'expand-docB-read-4555', `
      const group = figma.currentPage.children[0]
      figma.ui.postMessage({ expanded: group.expanded })
      figma.closePlugin('ok')
    `)
    expect(docBRead.messages[0]).toEqual({ expanded: false })
  })

  it('#4600 accepts PASS_THROUGH blendMode on paints written via backgrounds or fills (Kaleidocode)', async () => {
    const doc = blank('Kaleidocode #4600')
    const editor = makeEditor(doc)

    const { closeMessage, messages } = await runPlugin(editor, 'kaleidocode-4600', `
      const guideFrame = figma.createFrame()
      guideFrame.name = 'Theme Guide'
      guideFrame.backgrounds = [{
        type: 'SOLID',
        color: { r: 0.2, g: 0.4, b: 0.8 },
        opacity: 1,
        visible: false,
        blendMode: 'PASS_THROUGH',
      }]
      const swatch = figma.createRectangle()
      swatch.name = 'Primary Swatch'
      swatch.fills = [{
        type: 'SOLID',
        color: { r: 1, g: 0.5, b: 0 },
        blendMode: 'PASS_THROUGH',
      }]
      guideFrame.appendChild(swatch)
      figma.ui.postMessage({
        guideBg: guideFrame.backgrounds,
        swatchFills: swatch.fills,
      })
      figma.closePlugin('generated')
    `)
    expect(closeMessage).toBe('generated')
    expect(messages[0]).toMatchObject({
      guideBg: [{ type: 'SOLID', visible: false, blendMode: 'NORMAL' }],
      swatchFills: [{ type: 'SOLID', visible: true, blendMode: 'NORMAL' }],
    })

    const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
    const guide = Object.values(reopened.nodes).find(n => n.name === 'Theme Guide')
    expect(guide?.fills[0]).toMatchObject({ kind: 'solid', visible: false, blend: 'normal' })
  })
})
