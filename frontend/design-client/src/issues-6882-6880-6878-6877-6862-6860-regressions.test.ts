import { afterEach, describe, expect, test, vi } from 'vitest'
import { exportDesignCode } from './automation/export'
import {
  applyPreviewStyleEdit,
  applyPreviewTextEdit,
  CodePreviewError,
  validateCodePreviewSource,
} from './code-preview-source'
import { createMain, insertInstance } from './components'
import {
  clearAiCheckpoints,
  recordAiTurnCheckpoint,
  restoreAiCheckpoint,
} from './design-ai/ai-checkpoints'
import {
  captureCanvasSnapshot,
  diffCanvasSnapshots,
  revertDesignChange,
  revertDesignChanges,
} from './design-ai/design-changes'
import {
  applyVisualTokenEdits,
  LOCAL_CODEBASE_LIMITS,
  validateVisualTokenValue,
} from './design-ai/local-codebase'
import { emptySystem } from './design-system'
import { generateDevCode } from './dev-codegen'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import {
  blank,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  node,
  paint,
  stroke,
  type DesignDocument,
  type DesignNode,
} from './model'
import { MAX_SKETCH_RADIUS } from './canvas-material-handles'
import { defaultVectorBrush } from './vector-brush'
import {
  canEditSketchCorners,
  editSketchCorners,
} from './sketch-corner-commands'
import {
  bindFindColor,
  replaceDocumentColors,
  requestFindColor,
} from './sketch-find-color'
import {
  canFlattenSelectionToBitmap,
  canSketchConvertToOutlines,
} from './sketch-flatten-bitmap'
import {
  bindMakeGridDialog,
  canMakeSketchGrid,
  requestMakeGrid,
} from './sketch-make-grid'
import { setSketchNodeBinding } from './sketch-node-bindings'
import {
  canCloseSelectionPath,
  canOpenSelectionPath,
  canReverseSelectionOrder,
  canReverseSelectionPath,
  closeSelectionPath,
  openSelectionPath,
  reverseSelectionPath,
  sketchPathAction,
} from './sketch-path-commands'
import {
  bindRotateCopiesDialog,
  canRotateCopies,
  requestRotateCopies,
} from './sketch-rotate-copies'
import {
  pageSketchDocument,
  selectedSketchDocument,
} from './sketch-selection-export'
import {
  exportDesignTailwindHtml,
  tailwindClassesForNode,
} from './tailwind-handoff'

const editors: Editor[] = []
function trackEditor(doc: DesignDocument): Editor {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

afterEach(() => {
  for (const ed of editors.splice(0)) ed.dispose()
  interfacePreference.reset()
  clearAiCheckpoints()
})

describe('#6882 selective and single-page .sketch export metadata preservation', () => {
  test('selectedSketchDocument and pageSketchDocument preserve sketchPointCornerRadii, sketchOpenPath, sketchSourceRoundedPath, and sketchFixedUnpinnedAxes', () => {
    const doc = blank('Sketch Vector Export')
    doc.schemaVersion = 38
    const openVec = node('vector', 20, 20, 120, 80)
    openVec.name = 'OpenPolyline'
    openVec.network = {
      vertices: [
        { id: 'v1', x: 0, y: 0 },
        { id: 'v2', x: 60, y: 80 },
        { id: 'v3', x: 120, y: 0 },
      ],
      edges: [
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v3' },
      ],
      fillRule: 'nonzero',
    }
    doc.nodes[openVec.id] = openVec
    doc.pages[0].children = [openVec.id]

    setSketchNodeBinding(doc, openVec, 'sketchPointCornerRadii', '[0,12,0]')
    setSketchNodeBinding(doc, openVec, 'sketchOpenPath', 'true')
    setSketchNodeBinding(doc, openVec, 'sketchSourceRoundedPath', 'true')
    setSketchNodeBinding(doc, openVec, 'sketchFixedUnpinnedAxes', '["x"]')
    setSketchNodeBinding(doc, openVec, 'sketchUnrelatedField', 'should-be-dropped')

    const selected = selectedSketchDocument(doc, [openVec.id], 'selSk', doc.pages[0].id)
    const selectedMeta = (selected.designSystem?.sketchContainers?.nodeMetadata as
      Record<string, { bindings?: Record<string, string> }> | undefined)?.[openVec.id]?.bindings
    expect(selectedMeta).toEqual({
      sketchPointCornerRadii: '[0,12,0]',
      sketchOpenPath: 'true',
      sketchSourceRoundedPath: 'true',
      sketchFixedUnpinnedAxes: '["x"]',
    })

    const singlePage = pageSketchDocument(doc, doc.pages[0].id, 'pageSk')
    const pageMeta = (singlePage.designSystem?.sketchContainers?.nodeMetadata as
      Record<string, { bindings?: Record<string, string> }> | undefined)?.[openVec.id]?.bindings
    expect(pageMeta).toEqual({
      sketchPointCornerRadii: '[0,12,0]',
      sketchOpenPath: 'true',
      sketchSourceRoundedPath: 'true',
      sketchFixedUnpinnedAxes: '["x"]',
    })
  })
})

describe('#6880 Sketch corner variable unbinding and 9 Sketch write guards in readOnly modes', () => {
  test('editSketchCorners unbinds radii.* and cornerRadius variables so reset/max/auto never snap back', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Corners Bound')
    doc.schemaVersion = 38
    const system = (doc.designSystem = emptySystem())
    system.collections.base = { name: 'Base', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.base = 'Light'
    system.variables['v-rad'] = {
      name: 'Radius/Card',
      kind: 'number',
      collection: 'base',
      values: { Light: 12 },
    }
    const rect = node('rectangle', 20, 20, 120, 80)
    rect.radii = [12, 12, 12, 12]
    rect.bindings = {
      'radii.0': 'v-rad',
      'radii.1': 'v-rad',
      'radii.2': 'v-rad',
      'radii.3': 'v-rad',
      cornerRadius: 'v-rad',
    }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const ed = trackEditor(doc)
    ed.select([rect.id])

    expect(editSketchCorners(ed, 'sketch-corners-reset')).toBe(true)
    const afterReset = ed.state.doc.nodes[rect.id]
    expect(afterReset.radii).toEqual([0, 0, 0, 0])
    expect(afterReset.bindings).toBeUndefined()

    // Re-bind and test sketch-corners-max
    ed.updateProperties([rect.id], target => {
      target.radii = [12, 12, 12, 12]
      target.bindings = {
        'radii.0': 'v-rad',
        'radii.1': 'v-rad',
        'radii.2': 'v-rad',
        'radii.3': 'v-rad',
      }
    })
    expect(editSketchCorners(ed, 'sketch-corners-max')).toBe(true)
    const afterMax = ed.state.doc.nodes[rect.id]
    expect(afterMax.radii).toEqual([MAX_SKETCH_RADIUS, MAX_SKETCH_RADIUS, MAX_SKETCH_RADIUS, MAX_SKETCH_RADIUS])
    expect(afterMax.bindings).toBeUndefined()

    // Re-bind and test sketch-corners-auto
    ed.updateProperties([rect.id], target => {
      target.radii = [12, 12, 12, 12]
      target.bindings = { 'radii.0': 'v-rad', 'radii.1': 'v-rad', 'radii.2': 'v-rad', 'radii.3': 'v-rad' }
    })
    expect(editSketchCorners(ed, 'sketch-corners-auto')).toBe(true)
    const afterAuto = ed.state.doc.nodes[rect.id]
    expect(afterAuto.autoCorners).toBe(true)
    expect(afterAuto.bindings).toBeUndefined()
  })

  test('editSketchCorners unbinds radii.* on a component instance root whose master binds corner radii', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Instance Corners Bound')
    doc.schemaVersion = 38
    const system = (doc.designSystem = emptySystem())
    system.collections.base = { name: 'Base', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.base = 'Light'
    system.variables['v-rad'] = {
      name: 'Radius/Card',
      kind: 'number',
      collection: 'base',
      values: { Light: 14 },
    }
    const frame = node('frame', 0, 0, 120, 80)
    frame.radii = [14, 14, 14, 14]
    frame.bindings = {
      'radii.0': 'v-rad',
      'radii.1': 'v-rad',
      'radii.2': 'v-rad',
      'radii.3': 'v-rad',
    }
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const pageId = doc.pages[0].id
    const masterId = createMain(doc, [frame.id], pageId)
    const instanceId = insertInstance(doc, masterId, pageId, { x: 200, y: 0 })

    const ed = trackEditor(doc)
    ed.select([instanceId])
    expect(ed.state.doc.nodes[instanceId].radii).toEqual([14, 14, 14, 14])
    expect(editSketchCorners(ed, 'sketch-corners-reset')).toBe(true)
    const after = ed.state.doc.nodes[instanceId]
    expect(after.radii).toEqual([0, 0, 0, 0])
    expect(after.bindings?.['radii.0']).toBeUndefined()
  })

  test.each([
    ['file-readonly', '只读文件'],
    ['figma-dev', 'Dev Mode 只读'],
    ['large-document', '大文件只读'],
    ['workspace-observer', '观察者只读'],
  ] as const)('all 9 Sketch write commands and dialogs are blocked in %s read-only mode', (reason, message) => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Sketch ReadOnly Guards')
    doc.schemaVersion = 38
    const rect = node('rectangle', 10, 10, 100, 80)
    rect.fills = [paint('#ff0000')]
    const closedPath = node('vector', 140, 10, 80, 80)
    closedPath.network = {
      vertices: [
        { id: 'c1', x: 0, y: 0 },
        { id: 'c2', x: 80, y: 0 },
        { id: 'c3', x: 40, y: 80 },
      ],
      edges: [
        { id: 'ce1', from: 'c1', to: 'c2' },
        { id: 'ce2', from: 'c2', to: 'c3' },
        { id: 'ce3', from: 'c3', to: 'c1' },
      ],
      fillRule: 'nonzero',
    }
    const openPath = node('vector', 240, 10, 80, 80)
    openPath.network = {
      vertices: [
        { id: 'o1', x: 0, y: 0 },
        { id: 'o2', x: 40, y: 80 },
        { id: 'o3', x: 80, y: 0 },
      ],
      edges: [
        { id: 'oe1', from: 'o1', to: 'o2' },
        { id: 'oe2', from: 'o2', to: 'o3' },
      ],
      fillRule: 'nonzero',
    }
    doc.nodes[rect.id] = rect
    doc.nodes[closedPath.id] = closedPath
    doc.nodes[openPath.id] = openPath
    doc.pages[0].children = [rect.id, closedPath.id, openPath.id]

    const ed = trackEditor(doc)
    const onRotateDialog = vi.fn()
    const onGridDialog = vi.fn()
    const onFindColorDialog = vi.fn()
    const unbindRotate = bindRotateCopiesDialog(ed, onRotateDialog)
    const unbindGrid = bindMakeGridDialog(ed, onGridDialog)
    const unbindFindColor = bindFindColor(ed, onFindColorDialog)

    try {
      // Positive baseline while writable
      ed.select([rect.id])
      expect(canEditSketchCorners(ed)).toBe(true)
      expect(canFlattenSelectionToBitmap(ed)).toBe(true)
      expect(canSketchConvertToOutlines(ed)).toBe(true)
      expect(canRotateCopies(ed)).toBe(true)
      expect(canMakeSketchGrid(ed)).toBe(true)
      ed.select([closedPath.id])
      expect(canOpenSelectionPath(ed)).toBe(true)
      expect(canCloseSelectionPath(ed)).toBe(true)
      expect(canReverseSelectionPath(ed)).toBe(true)

      // Enable read-only mode
      ed.setMutationRestriction(message, reason)
      expect(ed.readOnly).toBe(true)

      ed.select([rect.id])
      expect(canEditSketchCorners(ed)).toBe(false)
      expect(editSketchCorners(ed, 'sketch-corners-reset')).toBe(false)
      expect(canFlattenSelectionToBitmap(ed)).toBe(false)
      expect(canSketchConvertToOutlines(ed)).toBe(false)
      expect(canRotateCopies(ed)).toBe(false)
      requestRotateCopies(ed)
      expect(onRotateDialog).not.toHaveBeenCalled()
      expect(canMakeSketchGrid(ed)).toBe(false)
      requestMakeGrid(ed)
      expect(onGridDialog).not.toHaveBeenCalled()

      requestFindColor(ed)
      expect(onFindColorDialog).not.toHaveBeenCalled()
      expect(replaceDocumentColors(ed, ed.state.doc, {
        find: { color: '#ff0000', opacity: 1 },
        replace: { color: '#00ff00', opacity: 1 },
        allOpacities: true,
        preserveOpacity: false,
      })).toBe(false)

      ed.select([closedPath.id])
      expect(canOpenSelectionPath(ed)).toBe(false)
      expect(openSelectionPath(ed)).toBe(false)
      expect(canCloseSelectionPath(ed)).toBe(false)
      expect(closeSelectionPath(ed)).toBe(false)
      expect(canReverseSelectionPath(ed)).toBe(false)
      expect(canReverseSelectionOrder(ed)).toBe(false)
      expect(reverseSelectionPath(ed)).toBe(false)
      expect(sketchPathAction(ed)).toBe('none')

      ed.select([openPath.id])
      expect(canCloseSelectionPath(ed)).toBe(false)
      expect(closeSelectionPath(ed)).toBe(false)
      expect(canReverseSelectionPath(ed)).toBe(false)
    } finally {
      unbindRotate()
      unbindGrid()
      unbindFindColor()
    }
  })
})

describe('#6878 interactive code preview validation, style injection guard, and trailing text preservation', () => {
  test('validateCodePreviewSource permits normal prose containing on*= words and still blocks inline HTML event handler attributes', () => {
    const safeCases = [
      '<div data-node-id="n1"><p>Step one = 1</p></div>',
      '<div data-node-id="n1"><p>Status: onboarding = done</p></div>',
      '<div data-node-id="n1"><p>Pay only = $19/mo</p></div>',
      '<div data-node-id="n1" title="online = true"><p>Run once = ok</p></div>',
    ]
    for (const html of safeCases) {
      expect(() => validateCodePreviewSource({ html, css: '' })).not.toThrow()
    }

    const unsafeCases = [
      '<div onclick="alert(1)">Hi</div>',
      '<img src="x" onerror=alert(1)>',
      '<svg/onload=alert(1)>',
      '<div data-node-id="n1"onmouseover="x()">Hi</div>',
      '<a OnFocus = "y()">Hi</a>',
    ]
    for (const html of unsafeCases) {
      let caught: unknown
      try {
        validateCodePreviewSource({ html, css: '' })
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(CodePreviewError)
      expect((caught as CodePreviewError).code).toBe('unsafe_source')
    }
  })

  test('applyPreviewStyleEdit blocks CSS comment injection and unbalanced delimiters', () => {
    const base = { html: '<div data-node-id="n1" style="opacity:1">Hi</div>', css: '' }
    for (const bad of ['red /*', 'red */', '/* hidden */ red', 'rgba(0, 0, 0', '"Inter', 'red; display:none', 'red\ncolor:blue']) {
      expect(() => applyPreviewStyleEdit(base, { nodeId: 'n1' }, 'color', bad)).toThrow(CodePreviewError)
    }
    const ok = applyPreviewStyleEdit(base, { nodeId: 'n1' }, 'color', 'rgba(17, 24, 39, 0.9)')
    expect(ok.html).toContain('color:rgba(17, 24, 39, 0.9)')
  })

  test('applyPreviewTextEdit preserves trailing and inter-child text nodes', () => {
    const withTrailing = { html: '<p data-node-id="n1">Hello <span>World</span> trailing</p>', css: '' }
    const edited = applyPreviewTextEdit(withTrailing, { nodeId: 'n1' }, 'Updated')
    expect(edited.html).toBe('<p data-node-id="n1">Updated<span>World</span> trailing</p>')

    const multiChild = { html: '<p data-node-id="n1">Lead <b>mid1</b> between <i>mid2</i> tail</p>', css: '' }
    const editedMulti = applyPreviewTextEdit(multiChild, { nodeId: 'n1' }, 'Next')
    expect(editedMulti.html).toBe('<p data-node-id="n1">Next<b>mid1</b> between <i>mid2</i> tail</p>')

    const trailingOnly = { html: '<button data-node-id="b1"><i>*</i> Save</button>', css: '' }
    const editedTrailingOnly = applyPreviewTextEdit(trailingOnly, { nodeId: 'b1' }, ' Submit')
    expect(editedTrailingOnly.html).toBe('<button data-node-id="b1"><i>*</i> Submit</button>')
  })
})

describe('#6877 Figma Dev Mode Compose, Tailwind, and CSS remaining parity gaps', () => {
  test('Compose Row preserves negative horizontal gap and deduplicates rich-text smallCaps comments', () => {
    const doc = blank('Compose Gaps #6877')
    doc.schemaVersion = 43
    const row = node('frame', 0, 0, 200, 48)
    row.name = 'AvatarStack'
    row.layout = { ...defaultLayout(), mode: 'horizontal', gap: -8, align: 'center', justify: 'start' }
    const rowCentered = node('frame', 0, 60, 200, 48)
    rowCentered.name = 'AvatarStackCentered'
    rowCentered.layout = { ...defaultLayout(), mode: 'horizontal', gap: -6, align: 'center', justify: 'center' }
    const rich = node('text', 0, 120, 200, 32)
    rich.name = 'SmallCapsRich'
    rich.text = 'Hello World'
    rich.fontSize = 16
    rich.fills = [paint('#111111')]
    rich.textStyle = { ...defaultTextStyle(), textCase: 'smallCaps' }
    rich.textRuns = [
      { start: 0, end: 5, weight: 700 },
      { start: 5, end: 11, italic: true },
    ]
    doc.nodes = { [row.id]: row, [rowCentered.id]: rowCentered, [rich.id]: rich }
    doc.pages[0].children = [row.id, rowCentered.id, rich.id]

    const compose = generateDevCode(doc, {
      pageId: doc.pages[0].id,
      nodeIds: [row.id, rowCentered.id, rich.id],
      platform: 'compose',
      unit: 'dp',
    })
    expect(compose).toContain('horizontalArrangement = Arrangement.spacedBy(-8.dp)')
    expect(compose).toContain('horizontalArrangement = Arrangement.spacedBy(-6.dp, Alignment.CenterHorizontally)')
    const smallCapsMatches = compose.match(/\/\/ textCase: smallCaps is not directly supported by Compose Text/g) ?? []
    expect(smallCapsMatches).toHaveLength(1)
  })

  test('Tailwind, React-Tailwind, tailwind-handoff, and CSS emit smallCaps, Grid min/max, >12 col-span, and scale alongside rotation', () => {
    const doc = blank('Tailwind Parity #6877')
    doc.schemaVersion = 43

    const sc = node('text', 0, 0, 220, 40)
    sc.name = 'SmallCapsHeadline'
    sc.text = 'Small Caps Title'
    sc.fontSize = 16
    sc.fills = [paint('#111111')]
    sc.textStyle = { ...defaultTextStyle(), textCase: 'smallCaps' }

    const scForced = node('text', 0, 50, 220, 40)
    scForced.name = 'AllSmallCapsHeadline'
    scForced.text = 'All Small Caps'
    scForced.fontSize = 16
    scForced.fills = [paint('#111111')]
    scForced.textStyle = { ...defaultTextStyle(), textCase: 'smallCapsForced' }

    const gridBox = node('frame', 0, 100, 600, 120)
    gridBox.name = 'GridBox'
    gridBox.layout = {
      ...defaultLayout(),
      mode: 'grid',
      columns: 2,
      gridColumns: [
        { mode: 'flex', value: 1, min: 120, max: 300 },
        { mode: 'fixed', value: 200 },
      ],
      gridRows: [
        { mode: 'flex', value: 1, min: 40 },
        { mode: 'hug', min: 20, max: 80 },
      ],
    }

    const grid16 = node('frame', 0, 240, 400, 80)
    grid16.name = 'GridSpan16'
    grid16.layout = { ...defaultLayout(), mode: 'grid', columns: 16, gap: 4 }
    const spanChild = node('rectangle', 0, 0, 300, 40)
    spanChild.fills = [paint('#8b5cf6')]
    spanChild.sizing = { ...defaultSizing(), width: 'fill', columnSpan: 14, rowSpan: 13 }
    grid16.children = [spanChild.id]

    const cos45 = Math.cos(Math.PI / 4)
    const sin45 = Math.sin(Math.PI / 4)
    const rotScaled = node('rectangle', 10, 10, 100, 50)
    rotScaled.name = 'RotScaled'
    rotScaled.fills = [paint('#818cf8')]
    rotScaled.transform = [cos45 * 2, sin45 * 2, -sin45 * 2, cos45 * 2, 10, 10]

    const rotNonUniform = node('rectangle', 10, 10, 100, 50)
    rotNonUniform.name = 'RotNonUniform'
    rotNonUniform.fills = [paint('#818cf8')]
    rotNonUniform.transform = [cos45 * 2, sin45 * 2, -sin45 * 3, cos45 * 3, 10, 10]

    doc.nodes = {
      [sc.id]: sc,
      [scForced.id]: scForced,
      [gridBox.id]: gridBox,
      [grid16.id]: grid16,
      [spanChild.id]: spanChild,
      [rotScaled.id]: rotScaled,
      [rotNonUniform.id]: rotNonUniform,
    }
    doc.pages[0].children = [sc.id, scForced.id, gridBox.id, grid16.id, rotScaled.id, rotNonUniform.id]
    const pageId = doc.pages[0].id

    const twDev = generateDevCode(doc, {
      pageId,
      nodeIds: [sc.id, scForced.id, gridBox.id, grid16.id, rotScaled.id, rotNonUniform.id],
      platform: 'tailwind',
      unit: 'px',
    })
    expect(twDev).toContain('[font-variant-caps:small-caps]')
    expect(twDev).toContain('[font-variant-caps:all-small-caps]')
    expect(twDev).toContain('grid-cols-[minmax(120px,300px)_200px]')
    expect(twDev).toContain('grid-rows-[minmax(40px,1fr)_minmax(20px,80px)]')
    expect(twDev).toContain('grid-cols-16')
    expect(twDev).toContain('col-span-14')
    expect(twDev).toContain('row-span-13')
    expect(twDev).not.toContain('col-span-12')
    expect(twDev).toContain('rotate-[45deg] scale-[2]')
    expect(twDev).toContain('rotate-[45deg] scale-x-[2] scale-y-[3]')

    // tailwind-handoff parity
    expect(tailwindClassesForNode(sc, false, null, doc)).toContain('[font-variant-caps:small-caps]')
    expect(tailwindClassesForNode(scForced, false, null, doc)).toContain('[font-variant-caps:all-small-caps]')
    expect(tailwindClassesForNode(gridBox, false, null, doc)).toContain('grid-cols-[minmax(120px,300px)_200px]')
    expect(tailwindClassesForNode(grid16, false, null, doc)).toContain('grid-cols-16')
    expect(tailwindClassesForNode(spanChild, false, 'grid', doc)).toContain('col-span-14')
    expect(tailwindClassesForNode(spanChild, false, 'grid', doc)).toContain('row-span-13')
    expect(tailwindClassesForNode(rotScaled, false, null, doc)).toContain('rotate-[45deg] scale-[2]')
    expect(tailwindClassesForNode(rotNonUniform, false, null, doc)).toContain('rotate-[45deg] scale-x-[2] scale-y-[3]')

    const twHtml = exportDesignTailwindHtml(doc, { pageId, nodeIds: [sc.id, grid16.id, rotScaled.id] })
    expect(twHtml.html).toContain('[font-variant-caps:small-caps]')
    expect(twHtml.html).toContain('col-span-14')
    expect(twHtml.html).toContain('scale-[2]')

    // CSS export preserves Grid flex max bound
    const cssDev = generateDevCode(doc, { pageId, nodeIds: [gridBox.id], platform: 'css', unit: 'px' })
    expect(cssDev).toContain('grid-template-columns:minmax(120px,300px) 200px')
    const exportedCss = exportDesignCode(doc, { pageId, nodeIds: [gridBox.id] }).css
    expect(exportedCss).toContain('grid-template-columns:minmax(120px,300px) 200px')
  })
})

describe('#6862 local codebase visual token edits size limit, injection guard, and lexer accuracy', () => {
  test('fails closed with content_too_large over 512 KiB, blocks comment/delimiter injection, and skips comments, JS strings, and prefixed tokens', () => {
    // 1. > 512 KiB fail-closed
    const pad = 'x'.repeat(LOCAL_CODEBASE_LIMITS.maxFileBytes - 20)
    const bigContent = `:root { --a: #111; } /* ${pad} */`
    const bigFiles = [{ path: 'big.css', content: bigContent }]
    const oversize = applyVisualTokenEdits(bigFiles, [{ kind: 'token', tokenName: '--a', value: '#112233445566' }])
    expect(oversize).toMatchObject({ ok: false, code: 'content_too_large' })
    expect(bigFiles[0].content).toBe(bigContent)

    // 2. Reject /*, */, unbalanced parens/quotes, control chars, backslash
    for (const bad of ['red /*', 'red */', '/* c */ red', 'rgba(0,0,0', 'rgba(0,0,0))', '"Inter', 'red \\', 'red\n--b: blue']) {
      expect(validateVisualTokenValue(bad), bad).toBe(false)
      expect(applyVisualTokenEdits([{ path: 'a.css', content: ':root { --primary: #111; }' }], [
        { kind: 'token', tokenName: '--primary', value: bad },
      ])).toMatchObject({ ok: false, code: 'invalid_edit' })
    }
    expect(validateVisualTokenValue('0 4px 12px rgba(0, 0, 0, .1)')).toBe(true)
    expect(validateVisualTokenValue('"Inter", sans-serif')).toBe(true)

    // 3. Lexer skips CSS block comments, line comments, JS strings, and prefixed tokens (`---bg`, `--card--bg`)
    const mixed = [
      '/* old --bg: #000; */',
      '// line --bg: #010;',
      ':root { --bg: #111; ---bg: #222; --card--bg: #444; background: url(https://example.com/a.png); --bg: #555; }',
      'const example = "--bg: #333;";',
      "const single = '--bg: #666;';",
      'const tpl = `--bg: #777;`;',
    ].join('\n')
    const result = applyVisualTokenEdits([{ path: 'theme.tsx', content: mixed }], [
      { kind: 'token', tokenName: '--bg', value: '#999' },
    ])
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.applied).toBe(2)
    expect(result.files[0].content).toBe([
      '/* old --bg: #000; */',
      '// line --bg: #010;',
      ':root { --bg: #999; ---bg: #222; --card--bg: #444; background: url(https://example.com/a.png); --bg: #999; }',
      'const example = "--bg: #333;";',
      "const single = '--bg: #666;';",
      'const tpl = `--bg: #777;`;',
    ].join('\n'))
  })
})

describe('#6860 AI checkpoint readOnly & undo preservation, locked revert guard, and diff completeness', () => {
  test.each([
    ['file-readonly', '只读文件'],
    ['figma-dev', 'Dev Mode 只读'],
    ['large-document', '大文件只读'],
    ['workspace-observer', '观察者只读'],
  ] as const)('restoreAiCheckpoint fails closed in %s read-only mode', (reason, message) => {
    const doc = blank('Checkpoint ReadOnly')
    const rect = node('rectangle', 0, 0, 100, 60)
    rect.fills = [paint('#ff0000')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const ed = trackEditor(doc)
    const before = captureCanvasSnapshot(ed)
    const checkpoint = recordAiTurnCheckpoint({
      documentId: doc.id,
      sessionId: 's1',
      turnId: 't1',
      prompt: 'v1',
      before,
      after: before,
      changes: [],
      snapshot: JSON.parse(JSON.stringify(ed.state.doc)) as DesignDocument,
    })

    ed.change('Mutate before readonly', draft => {
      draft.nodes[rect.id].width = 250
      draft.nodes[rect.id].fills = [paint('#00ff00')]
    })
    const versionBefore = ed.state.version
    ed.setMutationRestriction(message, reason)

    const outcome = restoreAiCheckpoint(ed, checkpoint)
    expect(outcome.ok).toBe(false)
    expect(ed.state.doc.nodes[rect.id].width).toBe(250)
    expect(ed.state.doc.nodes[rect.id].fills[0].color).toBe('#00ff00')
    expect(ed.state.version).toBe(versionBefore)
  })

  test('restoreAiCheckpoint preserves prior undo history and pushes a single undoable step', () => {
    const doc = blank('Checkpoint Undo')
    const rect = node('rectangle', 0, 0, 80, 60)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const ed = trackEditor(doc)

    ed.change('Step 1', draft => { draft.nodes[rect.id].width = 100 })
    const snapAt100 = captureCanvasSnapshot(ed)
    const checkpoint = recordAiTurnCheckpoint({
      documentId: doc.id,
      sessionId: 's1',
      turnId: 't1',
      prompt: 'set width 100',
      before: snapAt100,
      after: snapAt100,
      changes: [],
      snapshot: JSON.parse(JSON.stringify(ed.state.doc)) as DesignDocument,
    })

    ed.change('Step 2', draft => { draft.nodes[rect.id].width = 250 })
    expect(ed.state.doc.nodes[rect.id].width).toBe(250)

    const outcome = restoreAiCheckpoint(ed, checkpoint)
    expect(outcome.ok).toBe(true)
    expect(ed.state.doc.nodes[rect.id].width).toBe(100)
    expect(ed.canUndo).toBe(true)

    // First undo restores pre-rollback state (250)
    ed.undo()
    expect(ed.state.doc.nodes[rect.id].width).toBe(250)
    // Second undo proves earlier undo stack was NOT wiped!
    ed.undo()
    expect(ed.state.doc.nodes[rect.id].width).toBe(100)
    ed.undo()
    expect(ed.state.doc.nodes[rect.id].width).toBe(80)
    // Redo steps back cleanly
    ed.redo()
    ed.redo()
    ed.redo()
    expect(ed.state.doc.nodes[rect.id].width).toBe(100)
  })

  test('revertDesignChange and revertDesignChanges refuse to mutate locked layers or layers under locked ancestors', () => {
    const doc = blank('Locked Revert')
    const parent = node('frame', 0, 0, 300, 200)
    const child = node('rectangle', 10, 10, 100, 80)
    child.fills = [paint('#ff0000')]
    const peer = node('rectangle', 140, 10, 100, 80)
    peer.fills = [paint('#ff0000')]
    parent.children = [child.id]
    doc.nodes = { [parent.id]: parent, [child.id]: child, [peer.id]: peer }
    doc.pages[0].children = [parent.id, peer.id]

    const ed = trackEditor(doc)
    const before = captureCanvasSnapshot(ed)
    ed.change('AI color edit', draft => {
      draft.nodes[child.id].fills = [paint('#0000ff')]
      draft.nodes[peer.id].fills = [paint('#0000ff')]
    })
    const changes = diffCanvasSnapshots(before, captureCanvasSnapshot(ed), 'design_batch_apply')
    const childChange = changes.find(item => item.nodeId === child.id)!
    const peerChange = changes.find(item => item.nodeId === peer.id)!

    // Lock peer directly and lock parent (ancestor of child)
    ed.change('Lock layers', draft => {
      draft.nodes[peer.id].locked = true
      draft.nodes[parent.id].locked = true
    })

    expect(revertDesignChange(ed, peerChange)).toBe(false)
    expect(ed.state.doc.nodes[peer.id].fills[0].color).toBe('#0000ff')

    expect(revertDesignChange(ed, childChange)).toBe(false)
    expect(ed.state.doc.nodes[child.id].fills[0].color).toBe('#0000ff')

    // Batch revert must skip both locked targets
    expect(revertDesignChanges(ed, [peerChange, childChange])).toEqual([])
    expect(ed.state.doc.nodes[peer.id].fills[0].color).toBe('#0000ff')
    expect(ed.state.doc.nodes[child.id].fills[0].color).toBe('#0000ff')

    // Unlocking peer allows reverting only peer while child remains protected by locked parent
    ed.change('Unlock peer', draft => { draft.nodes[peer.id].locked = false })
    expect(revertDesignChanges(ed, [peerChange, childChange])).toEqual([peerChange.id])
    expect(ed.state.doc.nodes[peer.id].fills[0].color).toBe('#ff0000')
    expect(ed.state.doc.nodes[child.id].fills[0].color).toBe('#0000ff')
  })

  test('diffCanvasSnapshots detects rotation/flip, gradient/multi-fill, multi-stroke, textStyle, textRuns, locked, mask, vectorBrush, spatial, and codeLayer', () => {
    const doc = blank('Diff Completeness')
    doc.schemaVersion = 44
    const shape = node('rectangle', 10, 10, 120, 80)
    const grad = paint('#ff0000', 'linear')
    grad.stops = [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }]
    shape.fills = [grad]
    shape.strokes = [stroke('#111111', 2)]

    const label = node('text', 10, 110, 200, 40)
    label.text = 'Rich text layer'
    label.fontSize = 16
    label.fills = [paint('#111111')]
    label.textStyle = { ...defaultTextStyle(), weight: 400, italic: false, align: 'start' }

    const extra = node('frame', 150, 10, 100, 80)
    const vec = node('vector', 280, 10, 100, 80)
    vec.network = {
      vertices: [{ id: 'g1', x: 0, y: 40 }, { id: 'g2', x: 100, y: 40 }],
      edges: [{ id: 'ge1', from: 'g1', to: 'g2' }],
      fillRule: 'nonzero',
    }

    doc.nodes = { [shape.id]: shape, [label.id]: label, [extra.id]: extra, [vec.id]: vec }
    doc.pages[0].children = [shape.id, label.id, extra.id, vec.id]

    const ed = trackEditor(doc)
    const testCase = (mutate: (n: Record<string, DesignNode>) => void, nodeId: string, expectedField?: string) => {
      const before = captureCanvasSnapshot(ed)
      const outcome = ed.change('Mutate', draft => mutate(draft.nodes))
      expect(outcome.status, JSON.stringify(outcome)).toBe('committed')
      const diffs = diffCanvasSnapshots(before, captureCanvasSnapshot(ed))
      const match = diffs.find(item => item.nodeId === nodeId && item.changeType === 'modified')
      expect(match, `expected diff for ${expectedField ?? nodeId}`).toBeTruthy()
      if (expectedField) {
        expect(match?.props.some(prop => prop.field === expectedField), JSON.stringify(match?.props)).toBe(true)
      }
    }

    // 1. Rotation 45deg (transform[0..3])
    const c = Math.cos(Math.PI / 4), s = Math.sin(Math.PI / 4)
    testCase(nodes => { nodes[shape.id].transform = [c, s, -s, c, 10, 10] }, shape.id, 'transform')

    // 2. Horizontal flip (transform[0..3])
    testCase(nodes => { nodes[shape.id].transform = [-1, 0, 0, 1, 10, 10] }, shape.id, 'transform')

    // 3. Linear gradient stop color change + second fill
    testCase(nodes => {
      nodes[shape.id].fills[0].stops = [{ offset: 0, color: '#00ff00' }, { offset: 1, color: '#0000ff' }]
    }, shape.id, 'fills')
    testCase(nodes => {
      nodes[shape.id].fills.push(paint('#ffffff'))
    }, shape.id, 'fill')

    // 4. Second stroke added
    testCase(nodes => {
      nodes[shape.id].strokes.push(stroke('#00ff00', 4))
    }, shape.id, 'strokes')

    // 5. Locked state changed
    testCase(nodes => { nodes[shape.id].locked = true }, shape.id, 'locked')

    // 6. textStyle weight/italic/align
    testCase(nodes => {
      nodes[label.id].textStyle = { ...defaultTextStyle(), weight: 700, italic: true, align: 'center' }
    }, label.id, 'textStyle')

    // 7. textRuns rich-text spans
    testCase(nodes => {
      nodes[label.id].textRuns = [{ start: 0, end: 4, color: '#ef4444', weight: 700 }]
    }, label.id, 'textRuns')

    // 8. mask, spatial, codeLayer, vectorBrush
    testCase(nodes => { nodes[extra.id].mask = true }, extra.id, 'attributes')
    testCase(nodes => {
      nodes[extra.id].spatial = {
        pose: { rotateX: 20, rotateY: 0, rotateZ: 0, depth: 0, origin: [0.5, 0.5], backfaceVisible: true, visible: true },
      }
    }, extra.id, 'attributes')
    testCase(nodes => {
      nodes[extra.id].codeLayer = { language: 'javascript', source: 'function render(ctx) { ctx.fillRect(0, 0, 10, 10) }', entry: 'render' }
    }, extra.id, 'attributes')
    testCase(nodes => {
      nodes[vec.id].vectorBrush = defaultVectorBrush({
        vertices: [{ id: 'b1', x: 0, y: 0 }, { id: 'b2', x: 10, y: 0 }, { id: 'b3', x: 10, y: 10 }],
        edges: [{ id: 'be1', from: 'b1', to: 'b2' }, { id: 'be2', from: 'b2', to: 'b3' }, { id: 'be3', from: 'b3', to: 'b1' }],
        fillRule: 'nonzero',
      })
    }, vec.id, 'attributes')

    // 9. Text edit past char 120
    ed.change('Long text baseline', draft => { draft.nodes[label.id].text = `${'A'.repeat(130)}before` })
    testCase(nodes => { nodes[label.id].text = `${'A'.repeat(130)}after` }, label.id, 'attributes')
  })
})
