import { afterEach, describe, expect, test } from 'vitest'
import { createClip } from './animation'
import { arrangePatches, spacingSnap } from './align-engine'
import { applyBatchRename, planBatchRename } from './batch-rename'
import { applyDesignCheckFixes, checkDesigns } from './design-ai/check-designs'
import { emptySystem } from './design-system'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { convertFigmaContainerType } from './figma-container-commands'
import { allParents, regularShapePoints } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, node, validateDocument, type Bounds, type DesignDocument } from './model'
import { presentChrome } from './english-chrome'
import { initialPrototype, prototypeEase, prototypeEvent, type PrototypeState } from './prototype'
import { releasePrototypeDragScrub, type PrototypeDragScrub } from './prototype-drag-scrub'
import { expressionType, prototypeScalarsEqual, validateLogicActions, type Expr } from './prototype-logic'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { geometrySnapCandidates, nearestGeometrySnap } from './snap-to-geometry'
import { installTestGlobals } from './test-dom'
import { OPENTYPE_GROUPS, openTypeFeatureState, openTypeGroupsForFont, setOpenTypeFeature, toggleOpenTypeFeature } from './typography-advanced'

const editors: Editor[] = []
function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

// ---------------------------------------------------------------------------
// Issue #7124: check-designs.ts Hug/Fill, 0px corners, non-wrapping lineGap,
// default weight 400, distance tolerance, and textStyle lineHeightPixels/binding cleanup
// ---------------------------------------------------------------------------
describe('#7124 check-designs.ts false positives and textStyle cleanup', () => {
  test('skips Hug/Fill axes, 0px corners, non-wrapping lineGap, 0 letterSpacing, default weight 400, and far numeric matches', () => {
    const doc = blank('check-7124')
    doc.schemaVersion = 38

    const hugCard = node('frame', 0, 0, 320, 140)
    hugCard.name = 'HugCard'
    hugCard.radii = [0, 0, 0, 0]
    hugCard.layout = { ...defaultLayout(), mode: 'horizontal', wrap: false, gap: 12, lineGap: 12, padding: [16, 16, 16, 16] }
    hugCard.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }

    const fillBox = node('rectangle', 0, 0, 120, 80)
    fillBox.name = 'FillBox'
    fillBox.radii = [0, 0, 0, 0]
    fillBox.sizing = { ...defaultSizing(), width: 'fill', height: 'fill' }
    hugCard.children = [fillBox.id]

    const sharpSquare = node('rectangle', 400, 0, 140, 90)
    sharpSquare.name = 'SharpSquare'
    sharpSquare.radii = [0, 0, 0, 0]

    const bodyTxt = node('text', 0, 200, 200, 40)
    bodyTxt.name = 'BodyTxt'
    bodyTxt.text = 'Hello world'
    bodyTxt.fontSize = 16
    bodyTxt.textStyle = {
      ...defaultTextStyle(),
      weight: 400,
      lineHeight: 1.5,
      lineHeightPixels: 24,
      letterSpacing: 0,
      paragraphSpacing: 0,
      paragraphIndent: 0,
    }
    bodyTxt.bindings = { 'textStyle.lineHeight': 'vLH24' }

    const roundedCard = node('rectangle', 600, 0, 100, 100)
    roundedCard.name = 'RoundedCard'
    roundedCard.radii = [16, 16, 16, 16]

    doc.nodes = {
      [hugCard.id]: hugCard,
      [fillBox.id]: fillBox,
      [sharpSquare.id]: sharpSquare,
      [bodyTxt.id]: bodyTxt,
      [roundedCard.id]: roundedCard,
    }
    doc.pages[0].children = [hugCard.id, sharpSquare.id, bodyTxt.id, roundedCard.id]

    const system = doc.designSystem = emptySystem()
    system.collections.base = { name: 'Base', modes: ['default'], defaultMode: 'default' }
    system.variables.v16 = { name: 'space/16', collection: 'base', kind: 'number', values: { default: 16 } }
    system.variables.v100 = { name: 'size/100', collection: 'base', kind: 'number', values: { default: 100 } }
    system.variables.vLH24 = { name: 'type/lh24', collection: 'base', kind: 'number', values: { default: 24 } }
    system.styles.sText = {
      name: 'Body/16',
      kind: 'text',
      value: { ...defaultTextStyle(), fontSize: 16, lineHeight: 1.5 },
    }

    const report = checkDesigns(doc, { pageId: doc.pages[0].id, nodeIds: [], libraries: new Set(), contrast: null })
    expect(report.status).toBe('ok')
    if (report.status !== 'ok') return

    const dimRowsFor = (id: string) => report.rows.dimensions.filter(r => r.nodeIds.includes(id)).map(r => r.field)
    const typoRowsFor = (id: string) => report.rows.typography.filter(r => r.nodeIds.includes(id)).map(r => r.field)

    // HugCard skips width, height, non-wrapping lineGap, and 0px radii; keeps exact 16px padding.
    expect(dimRowsFor(hugCard.id)).not.toContain('width')
    expect(dimRowsFor(hugCard.id)).not.toContain('height')
    expect(dimRowsFor(hugCard.id)).not.toContain('layout.lineGap')
    expect(dimRowsFor(hugCard.id)).not.toContain('radii.0')
    expect(dimRowsFor(hugCard.id)).toContain('layout.padding.0')

    // FillBox skips width, height, and 0px radii completely.
    expect(dimRowsFor(fillBox.id)).toEqual([])

    // SharpSquare (140x90, sharp corners) has zero false-positive dimension rows.
    expect(dimRowsFor(sharpSquare.id)).toEqual([])

    // RoundedCard (100x100, radii 16) legitimately matches exact width/height/radii tokens.
    expect(dimRowsFor(roundedCard.id)).toEqual(expect.arrayContaining(['width', 'height', 'radii.0']))

    // BodyTxt skips default weight 400 (against unscoped 100) and zero letter/paragraph spacing/indent.
    expect(typoRowsFor(bodyTxt.id)).not.toContain('textStyle.weight')
    expect(typoRowsFor(bodyTxt.id)).not.toContain('textStyle.letterSpacing')
    expect(typoRowsFor(bodyTxt.id)).not.toContain('textStyle.paragraphSpacing')
    expect(typoRowsFor(bodyTxt.id)).not.toContain('textStyle.paragraphIndent')
    expect(typoRowsFor(bodyTxt.id)).toContain('textStyle')

    // Applying all dimension fixes via real Editor keeps SharpSquare at 140x90 sharp and Hug/Fill unbound.
    const editor = makeEditor(doc)
    const dimFixes = report.rows.dimensions
      .filter(r => r.editable && r.choices.length > 0)
      .map(row => ({ row, choice: row.choices[0] }))
    const dimRes = editor.change('Apply all dimensions', draft => applyDesignCheckFixes(draft, dimFixes))
    expect(dimRes.status).toBe('committed')

    const afterSharp = editor.state.doc.nodes[sharpSquare.id]
    expect(afterSharp.width).toBe(140)
    expect(afterSharp.height).toBe(90)
    expect(afterSharp.radii).toEqual([0, 0, 0, 0])
    expect(editor.state.doc.nodes[hugCard.id].bindings?.width).toBeUndefined()
    expect(editor.state.doc.nodes[hugCard.id].bindings?.height).toBeUndefined()
    expect(editor.state.doc.nodes[fillBox.id].bindings?.width).toBeUndefined()
    expect(editor.state.doc.nodes[fillBox.id].bindings?.height).toBeUndefined()

    // Applying textStyle clears stale lineHeightPixels AND unbinds textStyle.lineHeight.
    const textStyleRow = report.rows.typography.find(r => r.field === 'textStyle' && r.nodeIds.includes(bodyTxt.id))
    expect(textStyleRow).toBeDefined()
    const styleRes = editor.change('Apply text style', draft =>
      applyDesignCheckFixes(draft, [{ row: textStyleRow!, choice: textStyleRow!.choices[0] }]),
    )
    expect(styleRes.status).toBe('committed')
    const afterText = editor.state.doc.nodes[bodyTxt.id]
    expect(afterText.styleRefs?.textStyle).toBe('sText')
    expect(afterText.bindings?.['textStyle.lineHeight']).toBeUndefined()
    expect(afterText.textStyle?.lineHeightPixels).toBeUndefined()
    expect(afterText.textStyle?.lineHeight).toBeCloseTo(1.5, 4)
  })

  test('reports lineGap when wrap is true or mode is grid, and matches weight 400 only for explicit FONT_WEIGHT tokens', () => {
    const doc = blank('check-7124-positive')
    const wrapped = node('frame', 0, 0, 200, 100)
    wrapped.layout = { ...defaultLayout(), mode: 'horizontal', wrap: true, gap: 16, lineGap: 16, padding: [16, 16, 16, 16] }
    const grid = node('frame', 240, 0, 200, 100)
    grid.layout = { ...defaultLayout(), mode: 'grid', wrap: false, gap: 16, lineGap: 16, padding: [16, 16, 16, 16] }
    const txt = node('text', 0, 140, 120, 30)
    txt.textStyle = { ...defaultTextStyle(), weight: 400 }
    doc.nodes = { [wrapped.id]: wrapped, [grid.id]: grid, [txt.id]: txt }
    doc.pages[0].children = [wrapped.id, grid.id, txt.id]

    const system = doc.designSystem = emptySystem()
    system.collections.c = { name: 'C', modes: ['m'], defaultMode: 'm' }
    system.variables.gap16 = { name: 'gap/16', collection: 'c', kind: 'number', scopes: ['GAP'], values: { m: 16 } }
    system.variables.unscoped400 = { name: 'width/400', collection: 'c', kind: 'number', values: { m: 400 } }

    let report = checkDesigns(doc, { pageId: doc.pages[0].id, nodeIds: [], libraries: new Set(), contrast: null })
    expect(report.status).toBe('ok')
    if (report.status !== 'ok') return
    expect(report.rows.dimensions.some(r => r.field === 'layout.lineGap' && r.nodeIds.includes(wrapped.id))).toBe(true)
    expect(report.rows.dimensions.some(r => r.field === 'layout.lineGap' && r.nodeIds.includes(grid.id))).toBe(true)
    // Unscoped 400 must not be offered for default font weight 400.
    expect(report.rows.typography.some(r => r.field === 'textStyle.weight' && r.nodeIds.includes(txt.id))).toBe(false)

    // Explicit FONT_WEIGHT-scoped 400 IS offered.
    system.variables.fw400 = { name: 'weight/regular', collection: 'c', kind: 'number', scopes: ['FONT_WEIGHT'], values: { m: 400 } }
    report = checkDesigns(doc, { pageId: doc.pages[0].id, nodeIds: [], libraries: new Set(), contrast: null })
    expect(report.status).toBe('ok')
    if (report.status !== 'ok') return
    const weightRow = report.rows.typography.find(r => r.field === 'textStyle.weight' && r.nodeIds.includes(txt.id))
    expect(weightRow?.choices[0]).toMatchObject({ id: 'fw400', value: 400, exact: true })
  })
})

// ---------------------------------------------------------------------------
// Issue #7123: convertFigmaContainerType variable unbind, child animation
// rebase, and Frame -> Section prototype overlay pruning
// ---------------------------------------------------------------------------
describe('#7123 convertFigmaContainerType variable unbind, animation rebase, and overlay prune', () => {
  test('Group -> Frame unbinds stale width/height variables and rebases child animation keyframes cleanly', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('figma-convert-7123')
    doc.schemaVersion = 38

    const grp = node('group', 10, 10, 50, 50)
    grp.name = 'ShiftedGrp'
    grp.fills = []
    grp.bindings = { width: 'vW50', height: 'vH50' }

    const child = node('rectangle', 80, 60, 140, 80)
    child.name = 'AnimChild'
    grp.children = [child.id]

    doc.nodes = { [grp.id]: grp, [child.id]: child }
    doc.pages[0].children = [grp.id]
    const system = doc.designSystem = emptySystem()
    system.collections.c = { name: 'Sizes', modes: ['m'], defaultMode: 'm' }
    system.variables.vW50 = { name: 'narrow-50', collection: 'c', kind: 'number', values: { m: 50 } }
    system.variables.vH50 = { name: 'short-50', collection: 'c', kind: 'number', values: { m: 50 } }
    const clip = createClip(doc, doc.pages[0].id, [child.id], false, 'en')
    clip.tracks[0].keyframes[1].value.transform = [1, 0, 0, 1, 160, 100]
    doc.animations = [clip]

    const editor = makeEditor(doc)
    editor.select([grp.id])
    convertFigmaContainerType(editor, 'frame')

    const out = editor.state.doc
    const converted = out.nodes[grp.id]
    const childAfter = out.nodes[child.id]
    expect(converted.kind).toBe('frame')
    expect(converted.transform[4]).toBeCloseTo(90, 4)
    expect(converted.transform[5]).toBeCloseTo(70, 4)
    expect(converted.width).toBeCloseTo(140, 4)
    expect(converted.height).toBeCloseTo(80, 4)
    expect(converted.bindings?.width).toBeUndefined()
    expect(converted.bindings?.height).toBeUndefined()
    expect(childAfter.transform[4]).toBeCloseTo(0, 4)
    expect(childAfter.transform[5]).toBeCloseTo(0, 4)
    expect(out.animations?.[0].tracks[0].keyframes[0].value.transform[4]).toBeCloseTo(0, 4)
    expect(out.animations?.[0].tracks[0].keyframes[0].value.transform[5]).toBeCloseTo(0, 4)
    expect(out.animations?.[0].tracks[0].keyframes[1].value.transform[4]).toBeCloseTo(80, 4)
    expect(out.animations?.[0].tracks[0].keyframes[1].value.transform[5]).toBeCloseTo(40, 4)
    expect(() => validateDocument(out)).not.toThrow()

    // Undo restores original group, size bindings, and keyframes.
    editor.undo()
    const undone = editor.state.doc
    expect(undone.nodes[grp.id].kind).toBe('group')
    expect(undone.nodes[grp.id].bindings).toEqual({ width: 'vW50', height: 'vH50' })
    expect(undone.animations?.[0].tracks[0].keyframes[0].value.transform[4]).toBeCloseTo(80, 4)
    expect(undone.animations?.[0].tracks[0].keyframes[0].value.transform[5]).toBeCloseTo(60, 4)
  })

  test('Frame -> Section prunes overlay/swap-overlay targets and flow starts while preserving navigate -> section', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('figma-section-overlay-7123')
    doc.schemaVersion = 38

    const startFrame = node('frame', 0, 0, 300, 300)
    const triggerBtn = node('rectangle', 20, 20, 100, 40)
    startFrame.children = [triggerBtn.id]
    const overlayFrame = node('frame', 400, 0, 200, 150)
    const nestedFrame = node('frame', 10, 10, 120, 80)
    overlayFrame.children = [nestedFrame.id]

    doc.nodes = { [startFrame.id]: startFrame, [triggerBtn.id]: triggerBtn, [overlayFrame.id]: overlayFrame, [nestedFrame.id]: nestedFrame }
    doc.pages[0].children = [startFrame.id, overlayFrame.id]
    doc.prototype = {
      startNode: overlayFrame.id,
      flows: [{ id: 'flow-1', name: 'Flow 1', startNode: overlayFrame.id }],
      interactions: {
        [triggerBtn.id]: [
          { trigger: 'click', actions: [{ kind: 'overlay', target: overlayFrame.id }] },
          { trigger: 'hover', actions: [{ kind: 'swap-overlay', target: overlayFrame.id }] },
          { trigger: 'mouse-up', actions: [{ kind: 'navigate', target: overlayFrame.id }] },
        ],
      },
    }

    const editor = makeEditor(doc)
    editor.select([overlayFrame.id])
    convertFigmaContainerType(editor, 'section')

    const out = editor.state.doc
    expect(out.nodes[overlayFrame.id].kind).toBe('section')
    expect(out.prototype?.startNode).toBeUndefined()
    expect(out.prototype?.flows).toBeUndefined()
    const remaining = out.prototype?.interactions[triggerBtn.id] ?? []
    expect(remaining.flatMap(e => e.actions.map(a => a.kind))).toEqual(['navigate'])
    expect(() => validateDocument(out)).not.toThrow()

    // English toast labels translate cleanly.
    expect(presentChrome('转换为画框', 'en')).toBe('Convert to Frame')
    expect(presentChrome('转换为分区', 'en')).toBe('Convert to Section')
    expect(presentChrome('转换为编组', 'en')).toBe('Convert to Group')

    editor.undo()
    expect(editor.state.doc.nodes[overlayFrame.id].kind).toBe('frame')
    expect(editor.state.doc.prototype?.interactions[triggerBtn.id]).toHaveLength(3)
  })
})

// ---------------------------------------------------------------------------
// Issue #7122: pack-horizontal/pack-vertical and 6 distribute-* commands
// rebase repeat.pivot and measure expanded repeat bounds
// ---------------------------------------------------------------------------
describe('#7122 pack-* and distribute-* rebase repeat.pivot and measure repeat bounds', () => {
  const commands = [
    'pack-horizontal',
    'pack-vertical',
    'distribute-left',
    'distribute-horizontal-centers',
    'distribute-right',
    'distribute-top',
    'distribute-vertical-centers',
    'distribute-bottom',
  ] as const

  test.each(commands)('%s keeps radial repeat.pivot locked to source displacement', async (command) => {
    const doc = blank(`repeat-${command}`)
    doc.schemaVersion = 38
    const left = node('rectangle', 20, 40, 40, 40)
    const radial = node('rectangle', 160, 120, 40, 40)
    radial.repeat = {
      count: 4,
      translation: { x: 0, y: 0 },
      pivot: { x: 220, y: 180 },
      rotation: Math.PI / 2,
      scale: { x: 1, y: 1 },
    }
    const rightBot = node('rectangle', 600, 400, 40, 40)
    doc.nodes = { [left.id]: left, [radial.id]: radial, [rightBot.id]: rightBot }
    doc.pages[0].children = [left.id, radial.id, rightBot.id]

    const editor = makeEditor(doc)
    editor.select([left.id, radial.id, rightBot.id])
    const beforeX = radial.transform[4]
    const beforeY = radial.transform[5]
    const beforePivotX = radial.repeat.pivot.x
    const beforePivotY = radial.repeat.pivot.y

    await dispatchEditorCommand(editor, command)

    const after = editor.state.doc.nodes[radial.id]
    const dx = after.transform[4] - beforeX
    const dy = after.transform[5] - beforeY
    const pivotDx = (after.repeat?.pivot.x ?? 0) - beforePivotX
    const pivotDy = (after.repeat?.pivot.y ?? 0) - beforePivotY
    expect(Math.hypot(dx, dy)).toBeGreaterThan(0.5)
    expect(pivotDx).toBeCloseTo(dx, 4)
    expect(pivotDy).toBeCloseTo(dy, 4)

    editor.undo()
    expect(editor.state.doc.nodes[radial.id].transform[4]).toBeCloseTo(beforeX, 4)
    expect(editor.state.doc.nodes[radial.id].repeat?.pivot).toEqual({ x: beforePivotX, y: beforePivotY })
  })

  test('pack-horizontal uses expanded repeat bounds (120x120) so right sibling does not overlap copies', async () => {
    const doc = blank('repeat-pack-bounds')
    doc.schemaVersion = 38
    const left = node('rectangle', 20, 120, 40, 40)
    const radial = node('rectangle', 160, 120, 40, 40)
    radial.repeat = {
      count: 4,
      translation: { x: 0, y: 0 },
      pivot: { x: 220, y: 180 },
      rotation: Math.PI / 2,
      scale: { x: 1, y: 1 },
    }
    const right = node('rectangle', 520, 120, 40, 40)
    doc.nodes = { [left.id]: left, [radial.id]: radial, [right.id]: right }
    doc.pages[0].children = [left.id, radial.id, right.id]

    const patches = arrangePatches(doc, doc.pages[0].id, [left.id, radial.id, right.id], 'pack-horizontal')
    expect(patches).not.toBeNull()
    // Left spans [20..60]; expanded radial spans 120px wide -> moves to [60..180]; Right packs at x=180.
    expect(patches?.[radial.id].transform[4]).toBeCloseTo(60, 4)
    expect(patches?.[right.id].transform[4]).toBeCloseTo(180, 4)

    // English undo labels translate cleanly.
    expect(presentChrome('水平紧贴排列', 'en')).toBe('Pack Horizontal')
    expect(presentChrome('垂直紧贴排列', 'en')).toBe('Pack Vertical')
    expect(presentChrome('分布图层', 'en')).toBe('Distribute Layers')
  })
})

// ---------------------------------------------------------------------------
// Issue #7107: batch-rename.ts 0-match filter, $$ / %% escaping, Sketch variant guard
// ---------------------------------------------------------------------------
describe('#7107 batch-rename.ts 0-match filter, literal $$ escaping, and Sketch variant guard', () => {
  test('0-match filter plan applies as a safe no-op without throwing', () => {
    const doc = blank('rename-7107-zero')
    const r = node('rectangle', 0, 0, 120, 80)
    r.name = 'Button'
    doc.nodes[r.id] = r
    doc.pages[0].children = [r.id]

    const plan = planBatchRename(doc, doc.pages[0].id, [r.id], { filter: 'NO_SUCH_MATCH', prefix: 'X_' })
    expect(plan.entries).toEqual([])
    expect(() => applyBatchRename(doc, plan)).not.toThrow()
    expect(doc.nodes[r.id].name).toBe('Button')
    expect(() => applyBatchRename(doc, { pageId: 'missing-page', entries: [] })).toThrow()
  })

  test('supports literal $$ (Figma) and %% (Sketch) escaping in literal replace, renameTo, prefix, and suffix', () => {
    const doc = blank('rename-7107-escape')
    const r = node('rectangle', 0, 0, 120, 80)
    r.name = 'Price'
    doc.nodes[r.id] = r
    doc.pages[0].children = [r.id]
    const pageId = doc.pages[0].id

    expect(planBatchRename(doc, pageId, [r.id], {
      find: 'Price', replace: '$$W', tokenSyntax: 'figma', useRegex: false,
    }).entries[0].to).toBe('$W')

    expect(planBatchRename(doc, pageId, [r.id], {
      find: 'Price', replace: '$$$W x $$H ($$n / $$&)', tokenSyntax: 'figma', useRegex: false,
    }).entries[0].to).toBe('$120 x $H ($n / $&)')

    expect(planBatchRename(doc, pageId, [r.id], {
      renameTo: '$$$$ $$W', tokenSyntax: 'figma',
    }).entries[0].to).toBe('$$ $W')

    expect(planBatchRename(doc, pageId, [r.id], {
      prefix: '$$n_', suffix: '_$$H', tokenSyntax: 'figma',
      numbering: { start: 5, step: 1, padding: 2, position: 'suffix', separator: '-' },
    }).entries[0].to).toBe('$n_Price_$H-05')

    expect(planBatchRename(doc, pageId, [r.id], {
      renameTo: '%%w %%* %%%w', tokenSyntax: 'sketch',
    }).entries[0].to).toBe('%w %* %120')
  })

  test('enforces sketchLayerRenameBlocked in planBatchRename and applyBatchRename while preserving Figma variant sync', () => {
    const doc = blank('rename-7107-variant')
    doc.schemaVersion = 39
    const set = node('section', 0, 0, 300, 200)
    set.name = 'Button'
    set.componentSet = true
    const variant = node('frame', 20, 20, 120, 40)
    variant.name = 'State=Default'
    variant.component = { variants: { State: 'Default' }, properties: {} }
    set.children = [variant.id]
    doc.nodes = { [set.id]: set, [variant.id]: variant }
    doc.pages[0].children = [set.id]
    const pageId = doc.pages[0].id

    expect(() => planBatchRename(doc, pageId, [variant.id], {
      tokenSyntax: 'sketch', renameTo: 'PlainName',
    })).toThrow('变体属性')

    const forged = { pageId, entries: [{ id: variant.id, from: 'State=Default', to: 'PlainName' }] }
    expect(() => applyBatchRename(doc, forged, { tokenSyntax: 'sketch' })).toThrow('变体属性')
    expect(() => applyBatchRename(doc, { ...forged, excludeSketchVariants: true })).toThrow('变体属性')
    expect(doc.nodes[variant.id].name).toBe('State=Default')
    expect(doc.nodes[variant.id].component?.variants).toEqual({ State: 'Default' })

    // Figma syntax still allows renaming a variant and syncs component.variants.
    const figmaPlan = planBatchRename(doc, pageId, [variant.id], {
      tokenSyntax: 'figma', find: 'Default', replace: 'Primary',
    })
    applyBatchRename(doc, figmaPlan)
    expect(doc.nodes[variant.id].name).toBe('State=Primary')
    expect(doc.nodes[variant.id].component?.variants).toEqual({ State: 'Primary' })
  })
})

// ---------------------------------------------------------------------------
// Issue #7106: typography-advanced.ts clig & calt defaultOn: true
// ---------------------------------------------------------------------------
describe('#7106 typography-advanced.ts clig and calt defaultOn', () => {
  test('clig and calt default to enabled and emit -clig / -calt when turned off', () => {
    const staticClig = OPENTYPE_GROUPS.flatMap(g => g.items).find(s => s.tag === 'clig')
    expect(staticClig?.defaultOn).toBe(true)

    const groups = openTypeGroupsForFont([{ tag: 'liga' }, { tag: 'clig' }, { tag: 'calt' }, { tag: 'kern' }], 'en')
    const byTag = new Map(groups.flatMap(g => g.items).map(spec => [spec.tag, spec]))
    const clig = byTag.get('clig')
    const calt = byTag.get('calt')
    expect(clig?.defaultOn).toBe(true)
    expect(calt?.defaultOn).toBe(true)

    expect(openTypeFeatureState(undefined, 'clig', Boolean(clig?.defaultOn))).toBe(true)
    expect(openTypeFeatureState(undefined, 'calt', Boolean(calt?.defaultOn))).toBe(true)

    expect(toggleOpenTypeFeature(undefined, clig!)).toEqual(['-clig'])
    expect(toggleOpenTypeFeature(['-clig'], clig!)).toBeUndefined()

    expect(toggleOpenTypeFeature(undefined, calt!)).toEqual(['-calt'])
    expect(setOpenTypeFeature(undefined, calt!, false)).toEqual(['-calt'])
    expect(setOpenTypeFeature(['-calt'], calt!, true)).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Issue #7105: prototype-logic.ts timing & color equality, prototype-drag-scrub.ts release
// ---------------------------------------------------------------------------
describe('#7105 prototype-logic.ts and prototype-drag-scrub.ts', () => {
  test('expressionType and prototype runtime accept timing variables as numbers', () => {
    const doc = blank('proto-timing-7105')
    doc.schemaVersion = 36
    const frame = node('frame', 0, 0, 200, 200)
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const system = doc.designSystem = emptySystem()
    system.collections.m = { name: 'Motion', modes: ['default'], defaultMode: 'default' }
    system.variables.tDur = { name: 'fastDuration', collection: 'm', kind: 'timing', values: { default: 250 } }
    system.variables.flag = { name: 'isSlow', collection: 'm', kind: 'boolean', values: { default: false } }

    const gtExpr: Expr = { kind: 'binary', op: 'gt', left: { kind: 'variable', id: 'tDur' }, right: { kind: 'literal', value: 100 } }
    expect(expressionType(gtExpr, doc)).toBe('boolean')
    expect(expressionType({ kind: 'binary', op: 'add', left: { kind: 'variable', id: 'tDur' }, right: { kind: 'literal', value: 50 } }, doc)).toBe('number')
    expect(expressionType({ kind: 'unary', op: 'stringify', arg: { kind: 'variable', id: 'tDur' } }, doc)).toBe('string')

    const actions = [
      {
        kind: 'if' as const,
        expression: gtExpr,
        thenActions: [
          { kind: 'set-variable' as const, target: 'flag', value: true },
          { kind: 'set-variable' as const, target: 'tDur', expression: { kind: 'binary' as const, op: 'add' as const, left: { kind: 'variable' as const, id: 'tDur' }, right: { kind: 'literal' as const, value: 50 } } },
        ],
        elseActions: [],
      },
    ]
    expect(() => validateLogicActions(doc, actions)).not.toThrow()
    // Literal negative timing assignment still rejects.
    expect(() => validateLogicActions(doc, [{ kind: 'set-variable', target: 'tDur', expression: { kind: 'literal', value: -10 } }])).toThrow()

    doc.prototype = { startNode: frame.id, interactions: { [frame.id]: [{ trigger: 'click', actions }] } }
    const next = prototypeEvent(doc, initialPrototype(doc), frame.id, 'click')
    expect(next.values.flag).toBe(true)
    expect(next.values.tDur).toBe(300)
  })

  test('prototypeScalarsEqual normalizes 3/4-digit hex, rgb()/rgba(), and CSS Color 4 percentages', () => {
    expect(prototypeScalarsEqual('#f00', '#ff0000')).toBe(true)
    expect(prototypeScalarsEqual('#F00F', '#ff0000')).toBe(true)
    expect(prototypeScalarsEqual('#f008', '#ff000088')).toBe(true)
    expect(prototypeScalarsEqual('rgb(255, 0, 0)', '#ff0000')).toBe(true)
    expect(prototypeScalarsEqual('rgba(255, 0, 0, 1)', '#ff0000')).toBe(true)
    expect(prototypeScalarsEqual('rgba(255, 0, 0, 0.5)', 'color(srgb 1 0 0 / 50%)')).toBe(true)
    expect(prototypeScalarsEqual('rgb(100% 0% 0% / 50%)', 'rgba(255, 0, 0, 50%)')).toBe(true)
    expect(prototypeScalarsEqual('color(srgb 100% 0% 0%)', '#ff0000')).toBe(true)
    expect(prototypeScalarsEqual('color(display-p3 100% 0% 0%)', 'color(display-p3 1 0 0)')).toBe(true)

    // Negative controls: different color spaces or different colors must stay unequal.
    expect(prototypeScalarsEqual('color(display-p3 100% 0% 0%)', '#ff0000')).toBe(false)
    expect(prototypeScalarsEqual('#f00', '#0f0')).toBe(false)
    expect(prototypeScalarsEqual('rgb(255, 0, 0)', 'rgb(0, 255, 0)')).toBe(false)
    expect(prototypeScalarsEqual('not-a-color', '#ff0000')).toBe(false)
  })

  test('releasePrototypeDragScrub clears clock/cancel on full-progress commit and honors authored easing/spring', () => {
    const doc = blank('drag-scrub-7105')
    const f1 = node('frame', 0, 0, 300, 300)
    const f2 = node('frame', 400, 0, 300, 300)
    doc.nodes = { [f1.id]: f1, [f2.id]: f2 }
    doc.pages[0].children = [f1.id, f2.id]

    const sourceState: PrototypeState = { current: f1.id, history: [], overlays: [], values: {}, transitionMs: 0 }
    const makeTargetState = (easing: PrototypeState['transitionEasing'], springParams?: PrototypeState['transitionSpringParams']): PrototypeState => ({
      current: f2.id,
      history: [f1.id],
      overlays: [],
      values: {},
      transitionMs: 400,
      transitionEasing: easing,
      ...(springParams ? { transitionSpringParams: springParams } : {}),
    })

    // 1. Full-progress commit (progress: 1) must clear cancel and clockActive.
    let clockActive = false
    let cancelRef: (() => void) | null = () => {}
    const progressLog: number[] = []
    const fullScrub: PrototypeDragScrub = {
      hotspotId: f1.id,
      sourceState,
      targetState: makeTargetState('bouncy-spring'),
      startX: 0, startY: 0, lastX: 100, lastY: 0, lastTime: 0,
      axis: 'x', sign: 1, distance: 100, progress: 1, velocity: 0, started: true,
    }
    releasePrototypeDragScrub({
      scrub: fullScrub,
      commit: true,
      previewState: fullScrub.targetState,
      committedState: sourceState,
      settledDoc: doc,
      sourceDoc: doc,
      animationInput: undefined,
      canAnimate: true,
      captureScroll: () => ({ left: 0, top: 0 }),
      scrollElement: null,
      setScrollOffset: () => {},
      setDragPreview: () => {},
      commitState: () => {},
      restoreState: () => {},
      lockTransition: () => { clockActive = true },
      setClockActive: active => { clockActive = active },
      setCancel: cancel => { cancelRef = cancel },
      isCurrentCancel: cancel => cancelRef === cancel,
      setProgress: value => { progressLog.push(value) },
      setError: () => {},
    })
    expect(clockActive).toBe(false)
    expect(cancelRef).toBeNull()
    expect(progressLog).toEqual([1])

    // 2. Partial-progress commit honors authored easing/spring curve (not hardcoded ease-out).
    const prevRaf = globalThis.requestAnimationFrame
    const prevCancelRaf = globalThis.cancelAnimationFrame
    const prevPerf = globalThis.performance
    const queued: FrameRequestCallback[] = []
    let nowMs = 0
    installTestGlobals({
      performance: { now: () => nowMs },
      requestAnimationFrame: (cb: FrameRequestCallback) => { queued.push(cb); return queued.length },
      cancelAnimationFrame: () => {},
    })
    try {
      const sampleAtHalf = (easing: PrototypeState['transitionEasing'], springParams?: PrototypeState['transitionSpringParams']) => {
        queued.length = 0
        nowMs = 0
        let activeCancel: (() => void) | null = null
        let activeClock = false
        const values: number[] = []
        const targetState = makeTargetState(easing, springParams)
        const scrub: PrototypeDragScrub = {
          hotspotId: f1.id, sourceState, targetState,
          startX: 0, startY: 0, lastX: 50, lastY: 0, lastTime: 0,
          axis: 'x', sign: 1, distance: 100, progress: 0.5, velocity: 0, started: true,
        }
        releasePrototypeDragScrub({
          scrub,
          commit: true,
          previewState: targetState,
          committedState: sourceState,
          settledDoc: doc,
          sourceDoc: doc,
          animationInput: undefined,
          canAnimate: true,
          captureScroll: () => ({ left: 0, top: 0 }),
          scrollElement: null,
          setScrollOffset: () => {},
          setDragPreview: () => {},
          commitState: () => {},
          restoreState: () => {},
          lockTransition: () => { activeClock = true },
          setClockActive: active => { activeClock = active },
          setCancel: cancel => { activeCancel = cancel },
          isCurrentCancel: cancel => activeCancel === cancel,
          setProgress: value => { values.push(value) },
          setError: () => {},
        })
        // remainingMs = Math.round(400 * 0.5) = 200ms; step to t = 0.5 (100ms), then t = 1 (200ms).
        nowMs = 100
        queued.shift()?.(100)
        const mid = values[values.length - 1]
        nowMs = 200
        queued.shift()?.(200)
        return { mid, end: values[values.length - 1], activeClock, activeCancel }
      }

      const linear = sampleAtHalf('linear')
      const bouncy = sampleAtHalf('bouncy-spring')
      const custom = sampleAtHalf('custom-spring', { mass: 1, stiffness: 800, damping: 10 })
      const expectedLinear = 0.5 + 0.5 * prototypeEase('linear', 0.5, undefined, 200)
      const expectedBouncy = 0.5 + 0.5 * prototypeEase('bouncy-spring', 0.5, undefined, 200)
      const expectedCustom = 0.5 + 0.5 * prototypeEase('custom-spring', 0.5, { mass: 1, stiffness: 800, damping: 10 }, 200)
      const easeOutMid = 0.5 + 0.5 * prototypeEase('ease-out', 0.5, undefined, 200)

      expect(linear.mid).toBeCloseTo(expectedLinear, 6)
      expect(linear.mid).not.toBeCloseTo(easeOutMid, 2)
      expect(bouncy.mid).toBeCloseTo(expectedBouncy, 6)
      expect(bouncy.mid).not.toBeCloseTo(easeOutMid, 2)
      expect(custom.mid).toBeCloseTo(expectedCustom, 6)
      expect(bouncy.end).toBeCloseTo(1, 6)
      expect(bouncy.activeClock).toBe(false)
      expect(bouncy.activeCancel).toBeNull()
    } finally {
      installTestGlobals({
        performance: prevPerf,
        requestAnimationFrame: prevRaf,
        cancelAnimationFrame: prevCancelRaf,
      })
    }
  })
})

// ---------------------------------------------------------------------------
// Issue #7104: snap-to-geometry.ts boolean children, slice/hotspot, polygon/star vertices
// ---------------------------------------------------------------------------
describe('#7104 snap-to-geometry.ts boolean holes, slice/hotspot, and polygon/star vertices', () => {
  test('skips booleanOperation children and slice/hotspot layers, and snaps to true polygon and star vertices', () => {
    const doc = blank('snap-7104')

    const boolNode = node('group', 0, 0, 100, 100)
    boolNode.booleanOperation = 'subtract'
    const outer = node('rectangle', 0, 0, 100, 100)
    const hole = node('rectangle', 30, 30, 40, 40)
    boolNode.children = [outer.id, hole.id]

    const slice = node('slice', 200, 0, 50, 50)
    const hotspot = node('rectangle', 260, 0, 50, 50)
    setSketchNodeBinding(doc, hotspot, 'sketchSourceHotspot', 'true')

    const triangle = node('polygon', 300, 0, 100, 100)
    triangle.points = 3

    const star = node('star', 500, 0, 100, 100)
    star.points = 5
    star.innerRadius = 0.4

    doc.nodes = {
      [boolNode.id]: boolNode,
      [outer.id]: outer,
      [hole.id]: hole,
      [slice.id]: slice,
      [hotspot.id]: hotspot,
      [triangle.id]: triangle,
      [star.id]: star,
    }
    doc.pages[0].children = [boolNode.id, slice.id, hotspot.id, triangle.id, star.id]
    const pageId = doc.pages[0].id
    const parents = allParents(doc)

    // Subtracted hole corner (30, 30) must NOT snap; outer boolean corner (0, 0) still snaps.
    expect(nearestGeometrySnap({ doc, pageId, parents, excludeId: '', point: { x: 30, y: 30 }, radius: 4 })).toBeNull()
    expect(nearestGeometrySnap({ doc, pageId, parents, excludeId: '', point: { x: 0, y: 0 }, radius: 4 })).toEqual({
      point: { x: 0, y: 0 },
      kind: 'corner',
    })

    // Slice and hotspot helper layers must NOT snap.
    expect(nearestGeometrySnap({ doc, pageId, parents, excludeId: '', point: { x: 200, y: 0 }, radius: 4 })).toBeNull()
    expect(nearestGeometrySnap({ doc, pageId, parents, excludeId: '', point: { x: 260, y: 0 }, radius: 4 })).toBeNull()

    // Triangle apex at (350, 0) must snap as a true 'vertex'.
    const apex = nearestGeometrySnap({ doc, pageId, parents, excludeId: '', point: { x: 350, y: 0 }, radius: 4 })
    expect(apex?.kind).toBe('vertex')
    expect(apex?.point.x).toBeCloseTo(350, 4)
    expect(apex?.point.y).toBeCloseTo(0, 4)

    // Star outer tip (550, 0) and inner valley must snap as 'vertex' candidates.
    const starVertices = regularShapePoints(100, 100, 5, 0.4)
    const valley = starVertices[1]
    const snappedValley = nearestGeometrySnap({
      doc, pageId, parents, excludeId: '',
      point: { x: 500 + valley.x, y: valley.y },
      radius: 4,
    })
    expect(snappedValley?.kind).toBe('vertex')
    expect(snappedValley?.point.x).toBeCloseTo(500 + valley.x, 4)
    expect(snappedValley?.point.y).toBeCloseTo(valley.y, 4)

    // geometrySnapCandidates matches nearestGeometrySnap rules.
    const all = geometrySnapCandidates(doc, pageId, '', parents)
    expect(all.some(c => Math.hypot(c.point.x - 30, c.point.y - 30) < 1e-3)).toBe(false)
    expect(all.some(c => Math.hypot(c.point.x - 200, c.point.y - 0) < 1e-3)).toBe(false)
    expect(all.some(c => Math.hypot(c.point.x - 260, c.point.y - 0) < 1e-3)).toBe(false)
    expect(all.some(c => c.kind === 'vertex' && Math.hypot(c.point.x - 350, c.point.y - 0) < 1e-3)).toBe(true)

    // In-place mutation of star innerRadius invalidates cached snap geometry.
    star.innerRadius = 0.2
    const updatedValley = regularShapePoints(100, 100, 5, 0.2)[1]
    const updatedSnap = nearestGeometrySnap({
      doc, pageId, parents, excludeId: '',
      point: { x: 500 + updatedValley.x, y: updatedValley.y },
      radius: 2,
    })
    expect(updatedSnap?.kind).toBe('vertex')
    expect(updatedSnap?.point.x).toBeCloseTo(500 + updatedValley.x, 4)
  })
})

// ---------------------------------------------------------------------------
// Issue #7103: align-engine.ts spacingSnap delta === 0 and cross-row siblings
// ---------------------------------------------------------------------------
describe('#7103 align-engine.ts spacingSnap exact hit and cross-row siblings', () => {
  const rect = (x: number, y: number, width: number, height: number): Bounds => ({ x, y, width, height })

  test('preserves spacing guide when moving layer lands at exact equal-gap coordinate (delta === 0)', () => {
    const siblings = [rect(0, 0, 10, 10), rect(20, 0, 10, 10)]
    const afterExact = spacingSnap(rect(40, 0, 5, 10), siblings, 5)
    expect(afterExact.dx).toBe(0)
    expect(afterExact.guides[0]).not.toBeNull()
    expect(afterExact.guides[0]?.position).toBe(30)

    const beforeExact = spacingSnap(rect(-15, 0, 5, 10), siblings, 5)
    expect(beforeExact.dx).toBe(0)
    expect(beforeExact.guides[0]).not.toBeNull()
    expect(beforeExact.guides[0]?.position).toBe(0)

    // Centered exactly inside a bracketing pair (equal 10px gaps on both sides).
    const centered = spacingSnap(rect(20, 0, 10, 10), [rect(0, 0, 10, 10), rect(40, 0, 10, 10)], 5)
    expect(centered.dx).toBe(0)
    expect(centered.guides[0]).not.toBeNull()
    expect(centered.guides[0]?.position).toBe(10)
  })

  test('detects true same-row and same-column sibling gaps even when cross-row/column siblings sit between them', () => {
    // Row 1: A [0..50], B [70..120] (gap = 20). Row 2: C [10..60] overlaps A horizontally.
    const rowSiblings = [rect(0, 0, 50, 20), rect(10, 40, 50, 20), rect(70, 0, 50, 20)]
    const snapX = spacingSnap(rect(138, 0, 50, 60), rowSiblings, 5)
    expect(snapX.dx).toBe(2)
    expect(snapX.guides[0]).not.toBeNull()
    expect(snapX.guides[0]?.position).toBe(120)

    // Row 2 sibling C [55..65] strictly between A [0..50] and B [70..120] on X.
    const betweenSiblings = [rect(0, 0, 50, 20), rect(55, 40, 10, 20), rect(70, 0, 50, 20)]
    const snapBetween = spacingSnap(rect(138, 0, 50, 60), betweenSiblings, 5)
    expect(snapBetween.dx).toBe(2)
    expect(snapBetween.guides[0]?.position).toBe(120)

    // Symmetric vertical axis: Col 1 A [0..50], B [70..120] (gap = 20); Col 2 C [10..60].
    const colSiblings = [rect(0, 0, 20, 50), rect(40, 10, 20, 50), rect(0, 70, 20, 50)]
    const snapY = spacingSnap(rect(0, 138, 60, 50), colSiblings, 5)
    expect(snapY.dy).toBe(2)
    expect(snapY.guides[1]).not.toBeNull()
    expect(snapY.guides[1]?.position).toBe(120)
  })
})
