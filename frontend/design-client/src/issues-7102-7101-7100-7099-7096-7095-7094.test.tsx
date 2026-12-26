// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import {
  blank,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  effect,
  node,
  paint,
  stroke,
  validateDocument,
  type DesignDocument,
  type LocalReview,
} from './model'
import { defaultColorSettings } from './color'
import { convertEncoded, parsePickerColor } from './color-field'
import { emptySystem } from './design-system'
import { insertInstance, stampKeys } from './components'
import { scene } from './geometry'
import { kernelLayout } from './kernel/picking'
import { interfacePreference } from './interface-preference'
import {
  nestedPrototypeClip,
  nestedPrototypeScroll,
  nestedPrototypeView,
} from './prototype-nested-scroll'
import {
  promoteSketchFlowOverlayOverrides,
  resetSketchFlowOverlayOverrides,
  setSketchOverlay,
  sketchBackdrop,
  sketchBackdropSwatchColor,
  sketchFlowOverlay,
  sketchOverlay,
  writeSketchAlignment,
  writeSketchBackdrop,
  writeSketchOverlayInteraction,
} from './sketch-overlay'
import { selectedPaintSwap, swapSelectionPaints } from './sketch-paint-commands'
import {
  replaceSelectionColor,
  resetSelectionColorOverrides,
  selectionColorOpacity,
  selectionColors,
  selectionGradients,
  updateSelectionColorOpacity,
} from './selection-colors'
import { fitSelectionToPixelBounds, roundSelectionToPixels } from './sketch-pixel-alignment'
import { localizeEditHistoryLabel, translateProfessional } from './professional-dialog-messages'
import { csvEscapeCell, exportReviewsToCsv, exportReviewsToMarkdown } from './review-export'
import { ReviewsPanel } from './ReviewsPanel'
import { exportDocumentCommentsCsv } from './persistence'
import { applyPasteOverPlan, planPasteOverSelection } from './paste-over-selection'

const editors: Editor[] = []
function makeEditor(doc: DesignDocument) {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

afterEach(() => {
  for (const ed of editors.splice(0)) ed.dispose()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

describe('#7102 prototype-nested-scroll custom viewport freeze, pinFixedChild continuity, and singular matrix guard', () => {
  test('freezes auto-layout root at offset=(0,0) when custom viewport pins fixed footer so kernelLayout preserves it', () => {
    const doc = blank('AutoLayout custom viewport')
    doc.schemaVersion = 37
    const root = node('frame', 0, 0, 400, 800)
    root.prototypeOverflow = 'vertical'
    root.clip = true
    root.layout = { ...defaultLayout(), mode: 'vertical', padding: [0, 0, 0, 0], gap: 0 }
    const content = node('rectangle', 0, 0, 400, 740)
    const footer = node('rectangle', 0, 740, 400, 60)
    footer.fixedToViewport = true
    footer.constraints = { horizontal: 'stretch', vertical: 'end' }
    root.children = [content.id, footer.id]
    doc.nodes = { [root.id]: root, [content.id]: content, [footer.id]: footer }
    doc.pages[0].children = [root.id]

    const solved = kernelLayout(doc)
    expect(solved.nodes[footer.id].transform[5]).toBeCloseTo(740, 6)

    const view = nestedPrototypeView(solved, root.id, {}, true, true, { width: 400, height: 400 })
    expect(view.doc.nodes[footer.id].transform[5]).toBeCloseTo(340, 6)
    expect(view.doc.nodes[root.id].layout).toBeUndefined()

    const afterKernel = kernelLayout(view.doc)
    expect(afterKernel.nodes[footer.id].transform[5]).toBeCloseTo(340, 6)
  })

  test('pinFixedChild preserves end margins continuously without jumping and stretches stretch-constrained fixed children', () => {
    const doc = blank('Pin continuity')
    doc.schemaVersion = 37
    const root = node('frame', 0, 0, 500, 600)
    root.prototypeOverflow = 'both'
    root.clip = true
    const fab = node('rectangle', 360, 460, 40, 40)
    fab.fixedToViewport = true
    fab.constraints = { horizontal: 'end', vertical: 'end' }
    const rail = node('rectangle', 16, 20, 40, 560)
    rail.fixedToViewport = true
    rail.constraints = { horizontal: 'start', vertical: 'stretch' }
    root.children = [fab.id, rail.id]
    doc.nodes = { [root.id]: root, [fab.id]: fab, [rail.id]: rail }
    doc.pages[0].children = [root.id]

    const v600 = nestedPrototypeView(doc, root.id, {}, true, true, { width: 500, height: 600 })
    expect(v600.doc.nodes[fab.id].transform[4]).toBeCloseTo(360, 6)
    expect(v600.doc.nodes[fab.id].transform[5]).toBeCloseTo(460, 6)
    expect(v600.doc.nodes[rail.id].height).toBeCloseTo(560, 6)

    const v520 = nestedPrototypeView(doc, root.id, {}, true, true, { width: 420, height: 520 })
    expect(v520.doc.nodes[fab.id].transform[4]).toBeCloseTo(280, 6)
    expect(v520.doc.nodes[fab.id].transform[5]).toBeCloseTo(380, 6)
    expect(v520.doc.nodes[rail.id].height).toBeCloseTo(480, 6)

    const v499 = nestedPrototypeView(doc, root.id, {}, true, true, { width: 399, height: 499 })
    expect(v499.doc.nodes[fab.id].transform[4]).toBeCloseTo(259, 6)
    expect(v499.doc.nodes[fab.id].transform[5]).toBeCloseTo(359, 6)
    expect(v499.doc.nodes[rail.id].height).toBeCloseTo(459, 6)
  })

  test('nestedPrototypeScroll and nestedPrototypeClip guard singular zero-scale containers without throwing', () => {
    const doc = blank('Singular scroll')
    const root = node('frame', 0, 0, 400, 400)
    root.prototypeOverflow = 'vertical'
    root.clip = true
    const zero = node('frame', 50, 50, 200, 200)
    zero.prototypeOverflow = 'vertical'
    zero.clip = true
    zero.transform = [0, 0, 0, 0, 50, 50]
    const innerChild = node('rectangle', 0, 0, 100, 500)
    const rootTail = node('rectangle', 0, 0, 400, 900)
    zero.children = [innerChild.id]
    root.children = [rootTail.id, zero.id]
    doc.nodes = { [root.id]: root, [zero.id]: zero, [innerChild.id]: innerChild, [rootTail.id]: rootTail }
    doc.pages[0].children = [root.id]

    const view = nestedPrototypeView(doc, root.id, {}, true, true)
    const entries = scene(view.doc, doc.pages[0].id)
    const table = new Map(entries.map(e => [e.id, e]))
    expect(() => nestedPrototypeScroll(view, entries, { x: 50, y: 50 }, { x: 0, y: 80 }, {})).not.toThrow()
    expect(nestedPrototypeScroll(view, entries, { x: 50, y: 50 }, { x: 0, y: 80 }, {})).toEqual({
      id: root.id,
      x: 0,
      y: 80,
    })
    const innerEntry = table.get(innerChild.id)
    if (innerEntry) {
      expect(() => nestedPrototypeClip(view, table, innerEntry, 1)).not.toThrow()
      expect(nestedPrototypeClip(view, table, innerEntry, 1)).toBe('inset(100%)')
    }
  })
})

describe('#7101 sketch-overlay endActions cleanup, Display P3 & node dark mode swatch, and link lock guards', () => {
  test('unmarking an overlay frame cleans overlay/swap-overlay actions inside event.endActions as well as actions', () => {
    const doc = blank('EndActions overlay')
    doc.schemaVersion = 39
    const trigger = node('rectangle', 0, 0, 100, 40)
    const overlay = node('frame', 200, 0, 160, 120)
    doc.nodes = { [trigger.id]: trigger, [overlay.id]: overlay }
    doc.pages[0].children = [trigger.id, overlay.id]
    setSketchOverlay(doc, overlay.id, 1)
    writeSketchOverlayInteraction(doc, overlay, trigger, 2)
    doc.prototype = {
      interactions: {
        [trigger.id]: [
          {
            trigger: 'while-hovering',
            actions: [{ kind: 'overlay', target: overlay.id, overlayPosition: { origin: 'center', padding: 0, background: true } }],
            endActions: [
              { kind: 'overlay', target: overlay.id, overlayPosition: { origin: 'top-left', padding: 0, background: true } },
              {
                kind: 'if',
                thenActions: [{ kind: 'swap-overlay', target: overlay.id }],
              },
            ],
          },
        ],
      },
    }

    setSketchOverlay(doc, overlay.id, undefined)
    const ev = doc.prototype?.interactions[trigger.id]?.[0]
    expect(ev).toBeDefined()
    expect(ev?.actions[0].kind).toBe('navigate')
    expect(ev?.actions[0].overlayPosition).toBeUndefined()
    expect(ev?.endActions?.[0].kind).toBe('navigate')
    expect(ev?.endActions?.[0].overlayPosition).toBeUndefined()
    expect(ev?.endActions?.[1].thenActions?.[0].kind).toBe('navigate')
    expect(sketchFlowOverlay(doc, trigger)).toBeUndefined()
  })

  test('sketchBackdropSwatchColor honors node/ancestor variableModes and converts sRGB HEX into Display P3', () => {
    const doc = blank('P3 dark backdrop')
    doc.schemaVersion = 39
    doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }
    doc.designSystem = emptySystem()
    doc.designSystem.collections.theme = { name: 'Theme', modes: ['light', 'dark'], defaultMode: 'light' }
    doc.designSystem.activeModes.theme = 'light'
    doc.designSystem.variables.bg = {
      name: 'Backdrop',
      kind: 'color',
      collection: 'theme',
      values: { light: '#ff0000', dark: '#0000ff' },
    }
    const overlay = node('frame', 0, 0, 200, 160)
    overlay.variableModes = { theme: 'dark' }
    doc.nodes[overlay.id] = overlay
    doc.pages[0].children = [overlay.id]
    setSketchOverlay(doc, overlay.id, 0)

    const lightConverted = sketchBackdropSwatchColor(doc, 'bg')
    const expectedLight = convertEncoded([1, 0, 0], 'srgb', 'display-p3')
    const parsedLight = parsePickerColor(lightConverted ?? '')
    expect(parsedLight?.space).toBe('display-p3')
    expect(parsedLight?.rgb[0]).toBeCloseTo(expectedLight[0], 5)
    expect(parsedLight?.rgb[1]).toBeCloseTo(expectedLight[1], 5)
    expect(parsedLight?.rgb[2]).toBeCloseTo(expectedLight[2], 5)
    expect(lightConverted).not.toBe('color(display-p3 1 0 0)')

    const darkConverted = sketchBackdropSwatchColor(doc, 'bg', overlay.id)
    const expectedDark = convertEncoded([0, 0, 1], 'srgb', 'display-p3')
    const parsedDark = parsePickerColor(darkConverted ?? '')
    expect(parsedDark?.space).toBe('display-p3')
    expect(parsedDark?.rgb[0]).toBeCloseTo(expectedDark[0], 5)
    expect(parsedDark?.rgb[1]).toBeCloseTo(expectedDark[1], 5)
    expect(parsedDark?.rgb[2]).toBeCloseTo(expectedDark[2], 5)

    writeSketchBackdrop(doc, overlay, { swatchID: 'bg', enabled: true })
    const resolved = sketchBackdrop(sketchOverlay(doc, overlay)?.backdrop, doc, overlay.id)
    expect(resolved.color).toBe(darkConverted)
    const rawColor = sketchOverlay(doc, overlay)?.backdrop?.fill?.color
    expect(rawColor?.red).toBeCloseTo(expectedDark[0], 5)
    expect(rawColor?.green).toBeCloseTo(expectedDark[1], 5)
    expect(rawColor?.blue).toBeCloseTo(expectedDark[2], 5)
  })

  test('write/reset/promote overlay trigger helpers block locked links, ancestor-locked links, and instanceOrigin children', () => {
    const doc = blank('Locked trigger')
    doc.schemaVersion = 39
    const overlay = node('frame', 400, 0, 160, 120)
    const lockedLink = node('rectangle', 0, 0, 80, 40)
    lockedLink.locked = true
    const lockedParent = node('frame', 0, 60, 120, 80)
    lockedParent.locked = true
    const childUnderLocked = node('rectangle', 10, 10, 60, 30)
    lockedParent.children = [childUnderLocked.id]
    const master = node('frame', 0, 200, 100, 60)
    master.component = { variants: {}, properties: {} }
    const masterBtn = node('rectangle', 10, 10, 80, 40)
    master.children = [masterBtn.id]
    doc.nodes = {
      [overlay.id]: overlay,
      [lockedLink.id]: lockedLink,
      [lockedParent.id]: lockedParent,
      [childUnderLocked.id]: childUnderLocked,
      [master.id]: master,
      [masterBtn.id]: masterBtn,
    }
    doc.pages[0].children = [overlay.id, lockedLink.id, lockedParent.id, master.id]
    stampKeys(doc, master.id)
    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 200, y: 200 })
    const derivedChildId = doc.nodes[instId].children[0]
    setSketchOverlay(doc, overlay.id, 0)

    for (const blocked of [lockedLink, childUnderLocked, doc.nodes[derivedChildId]]) {
      writeSketchOverlayInteraction(doc, overlay, blocked, 2)
      writeSketchAlignment(doc, overlay, blocked, {
        layer: true,
        source: { x: 1, y: 0 },
        overlay: { x: 0, y: 0 },
        offset: { x: 8, y: 4 },
      })
      writeSketchBackdrop(doc, overlay, { color: '#112233', opacity: 0.8, enabled: true }, blocked)
      expect(sketchFlowOverlay(doc, blocked)).toBeUndefined()
      expect(resetSketchFlowOverlayOverrides(doc, blocked)).toBe(false)
      expect(promoteSketchFlowOverlayOverrides(doc, overlay, blocked)).toBe(false)
    }

    // Unlocked instance root remains editable
    writeSketchOverlayInteraction(doc, overlay, doc.nodes[instId], 2)
    expect(sketchFlowOverlay(doc, doc.nodes[instId])?.interaction).toBe(2)
  })
})

describe('#7100 Shift+X swap promotes uniform covering textRuns.color and preserves non-color styling', () => {
  test('promotes visible uniform textRuns.color and its variable binding onto stroke without leaking hidden fallback fill', () => {
    const doc = blank('Text run swap')
    doc.schemaVersion = 27
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c = { name: 'C', modes: ['M'], defaultMode: 'M' }
    doc.designSystem.activeModes.c = 'M'
    doc.designSystem.variables.vRed = { name: 'Red', kind: 'color', collection: 'c', values: { M: '#ff0000' } }
    doc.designSystem.variables.vBlue = { name: 'Blue', kind: 'color', collection: 'c', values: { M: '#2563eb' } }
    doc.designSystem.variables.vFallback = { name: 'Fallback', kind: 'color', collection: 'c', values: { M: '#000000' } }
    doc.designSystem.variables.vSize = { name: 'Size', kind: 'number', collection: 'c', values: { M: 24 } }

    const txt = node('text', 0, 0, 160, 40)
    txt.text = 'RED TEXT'
    txt.fills = [paint('#000000')]
    txt.strokes = [stroke('#2563eb', 2)]
    txt.textRuns = [{ start: 0, end: 8, color: '#ff0000', weight: 700, italic: true }]
    txt.bindings = {
      'fills.0.color': 'vFallback',
      'strokes.0.paint.color': 'vBlue',
      'textRuns.0.color': 'vRed',
      fontSize: 'vSize',
    }
    doc.nodes[txt.id] = txt
    doc.pages[0].children = [txt.id]

    const ed = makeEditor(doc)
    ed.select([txt.id])
    expect(selectedPaintSwap(ed)).toHaveLength(1)
    swapSelectionPaints(ed, 'rejected')

    const after = ed.state.doc.nodes[txt.id]
    expect(after.fills[0].color).toBe('#2563eb')
    expect(after.strokes[0].paint.color).toBe('#ff0000')
    expect(after.strokes[0].width).toBe(2)
    expect(after.textRuns?.[0].color).toBeUndefined()
    expect(after.textRuns?.[0].weight).toBe(700)
    expect(after.textRuns?.[0].italic).toBe(true)
    expect(after.bindings).toEqual({
      'fills.0.color': 'vBlue',
      'strokes.0.paint.color': 'vRed',
      fontSize: 'vSize',
    })
    expect(() => validateDocument(ed.authoredDocument)).not.toThrow()
  })

  test('unbound uniform textRuns.color does not inherit bound fallback fill variable and works with empty fills or empty strokes', () => {
    const doc = blank('Text run edge cases')
    doc.schemaVersion = 8
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c = { name: 'C', modes: ['M'], defaultMode: 'M' }
    doc.designSystem.activeModes.c = 'M'
    doc.designSystem.variables.vBlack = { name: 'Black', kind: 'color', collection: 'c', values: { M: '#000000' } }

    const unboundRun = node('text', 0, 0, 120, 32)
    unboundRun.text = 'Hello'
    unboundRun.fills = [paint('#000000')]
    unboundRun.strokes = [stroke('#0000ff', 1)]
    unboundRun.textRuns = [{ start: 0, end: 5, color: '#ff0000' }]
    unboundRun.bindings = { 'fills.0.color': 'vBlack' }

    const noStroke = node('text', 0, 50, 120, 32)
    noStroke.text = 'Solo'
    noStroke.fills = [paint('#000000')]
    noStroke.strokes = []
    noStroke.textRuns = [{ start: 0, end: 4, color: '#ff0000' }]

    const partialMixed = node('text', 0, 100, 120, 32)
    partialMixed.text = 'Hello World'
    partialMixed.fills = [paint('#000000')]
    partialMixed.strokes = [stroke('#0000ff', 1)]
    partialMixed.textRuns = [{ start: 0, end: 5, color: '#ff0000' }]

    doc.nodes = { [unboundRun.id]: unboundRun, [noStroke.id]: noStroke, [partialMixed.id]: partialMixed }
    doc.pages[0].children = [unboundRun.id, noStroke.id, partialMixed.id]

    const ed = makeEditor(doc)
    ed.select([unboundRun.id])
    swapSelectionPaints(ed, 'rejected')
    expect(ed.state.doc.nodes[unboundRun.id].fills[0].color).toBe('#0000ff')
    expect(ed.state.doc.nodes[unboundRun.id].strokes[0].paint.color).toBe('#ff0000')
    expect(ed.state.doc.nodes[unboundRun.id].bindings).toBeUndefined()

    ed.select([noStroke.id])
    swapSelectionPaints(ed, 'rejected')
    expect(ed.state.doc.nodes[noStroke.id].fills).toHaveLength(0)
    expect(ed.state.doc.nodes[noStroke.id].strokes[0].paint.color).toBe('#ff0000')

    ed.select([partialMixed.id])
    expect(selectedPaintSwap(ed)).toBeNull()
  })
})

describe('#7099 selection-colors instance detach styleRefs, resetSelectionColorOverrides, selectionGradients, and noise opacityTarget', () => {
  test('replaceSelectionColor detaching inherited fill style on instance child writes overrides.styleRefs and survives commit', () => {
    const doc = blank('Instance detach')
    doc.schemaVersion = 40
    doc.designSystem = emptySystem()
    doc.designSystem.styles.ps1 = { name: 'Brand/Red', kind: 'paint', value: [paint('#ff0000')] }
    const master = node('frame', 0, 0, 120, 120)
    master.component = { variants: {}, properties: {} }
    const mChild = node('rectangle', 10, 10, 40, 40)
    mChild.fills = [paint('#ff0000')]
    mChild.styleRefs = { fills: 'ps1' }
    master.children = [mChild.id]
    doc.nodes = { [master.id]: master, [mChild.id]: mChild }
    doc.pages[0].children = [master.id]
    stampKeys(doc, master.id)
    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 200, y: 0 })

    const ed = makeEditor(doc)
    const childId = ed.state.doc.nodes[instId].children[0]
    const groups = selectionColors(ed.state.doc, [instId], { separateStyles: true })
    const red = groups.find(g => g.color === '#ff0000')!
    expect(red.uses[0].linked).toBe(true)

    const res = ed.updateProperties([childId], (n, d) => {
      replaceSelectionColor(n, red.uses, '#00ff00', true, d)
    })
    expect(res.status).toBe('committed')
    const afterChild = ed.state.doc.nodes[childId]
    expect(afterChild.fills[0].color).toBe('#00ff00')
    expect(afterChild.styleRefs).toBeUndefined()
    const key = afterChild.instanceOrigin!.key
    expect(ed.state.doc.nodes[instId].instance?.overrides[key]?.styleRefs).toEqual({})
  })

  test('resetSelectionColorOverrides restores Figma pure stroke/effect styles, mesh vertices, and duotone noise secondaryColor', () => {
    const doc = blank('Reset styles')
    doc.schemaVersion = 40
    doc.designSystem = emptySystem()
    doc.designSystem.styles.strokeStyle = { name: 'Stroke/Blue', kind: 'paint', value: [paint('#0000ff')] }
    doc.designSystem.styles.effectStyle = { name: 'Shadow/Blue', kind: 'effect', value: [{ ...effect('shadow'), color: '#0000ff' }] }
    doc.designSystem.styles.meshStyle = {
      name: 'Mesh/Green',
      kind: 'paint',
      value: [{
        ...paint('#111111', 'mesh'),
        mesh: {
          rows: 2,
          columns: 2,
          points: [
            { x: 0, y: 0, color: '#00ff00', opacity: 1 },
            { x: 1, y: 0, color: '#0000ff', opacity: 1 },
            { x: 0, y: 1, color: '#ff0000', opacity: 1 },
            { x: 1, y: 1, color: '#ffffff', opacity: 1 },
          ],
        },
      }],
    }
    doc.designSystem.styles.duotoneLayer = {
      name: 'Duotone Layer',
      kind: 'paint',
      value: [paint('#ffffff')],
      effects: [{
        ...effect('noise'),
        color: '#112233',
        opacity: 0.5,
        noise: { mode: 'duotone', noiseSize: [1, 1], density: 0.5, secondaryColor: '#aabbcc' },
      }],
    }

    const rStroke = node('rectangle', 0, 0, 60, 60)
    rStroke.fills = []
    rStroke.strokes = [stroke('#ff0000', 2)]
    rStroke.styleRefs = { strokes: 'strokeStyle' }

    const rEffect = node('rectangle', 80, 0, 60, 60)
    rEffect.fills = []
    rEffect.effects = [{ ...effect('shadow'), color: '#ff0000' }]
    rEffect.styleRefs = { effects: 'effectStyle' }

    const rMesh = node('rectangle', 160, 0, 60, 60)
    rMesh.fills = [{
      ...paint('#111111', 'mesh'),
      mesh: {
        rows: 2,
        columns: 2,
        points: [
          { x: 0, y: 0, color: '#ff0000', opacity: 1 },
          { x: 1, y: 0, color: '#0000ff', opacity: 1 },
          { x: 0, y: 1, color: '#ff0000', opacity: 1 },
          { x: 1, y: 1, color: '#ffffff', opacity: 1 },
        ],
      },
    }]
    rMesh.styleRefs = { fills: 'meshStyle' }

    const rNoise = node('rectangle', 240, 0, 60, 60)
    rNoise.fills = [paint('#ffffff')]
    rNoise.effects = [{
      ...effect('noise'),
      color: '#112233',
      opacity: 0.5,
      noise: { mode: 'duotone', noiseSize: [1, 1], density: 0.5, secondaryColor: '#ff0000' },
    }]
    rNoise.styleRefs = { fills: 'duotoneLayer' }

    doc.nodes = { [rStroke.id]: rStroke, [rEffect.id]: rEffect, [rMesh.id]: rMesh, [rNoise.id]: rNoise }
    doc.pages[0].children = [rStroke.id, rEffect.id, rMesh.id, rNoise.id]

    resetSelectionColorOverrides(doc, rStroke, [{ id: rStroke.id, path: 'strokes.0.paint.color', field: 'strokes', linked: true }])
    expect(rStroke.strokes[0].paint.color).toBe('#0000ff')

    resetSelectionColorOverrides(doc, rEffect, [{ id: rEffect.id, path: 'effects.0.color', field: 'effects', linked: true }])
    expect(rEffect.effects[0].color).toBe('#0000ff')

    resetSelectionColorOverrides(doc, rMesh, [{ id: rMesh.id, path: 'fills.0.mesh.points.0.color', field: 'fills', linked: true }])
    expect(rMesh.fills[0].mesh?.points[0].color).toBe('#00ff00')

    resetSelectionColorOverrides(doc, rNoise, [{ id: rNoise.id, path: 'effects.0.noise.secondaryColor', field: 'effects', linked: true }])
    expect(rNoise.effects[0].noise?.secondaryColor).toBe('#aabbcc')
  })

  test('selectionGradients canonicalizes stop colors and marks stop variable bindings; opacityTarget supports duotone secondaryColor', () => {
    const doc = blank('Gradient & noise')
    doc.schemaVersion = 40
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c = { name: 'C', modes: ['M'], defaultMode: 'M' }
    doc.designSystem.activeModes.c = 'M'
    doc.designSystem.variables.vRed = { name: 'Red', kind: 'color', collection: 'c', values: { M: '#ff0000' } }

    const g1 = node('rectangle', 0, 0, 80, 80)
    g1.fills = [{ ...paint('#ff0000', 'linear'), angle: 90, stops: [{ offset: 0, color: '#FF0000' }, { offset: 1, color: '#0000ff' }] }]
    g1.bindings = { 'fills.0.stops.0.color': 'vRed' }

    const g2 = node('rectangle', 100, 0, 80, 80)
    g2.fills = [{ ...paint('#ff0000', 'linear'), angle: 90, stops: [{ offset: 0, color: 'color(srgb 1 0 0)' }, { offset: 1, color: '#0000FF' }] }]

    const noiseRect = node('rectangle', 200, 0, 80, 80)
    noiseRect.fills = []
    noiseRect.effects = [{
      ...effect('noise'),
      color: '#112233',
      opacity: 0.5,
      noise: { mode: 'duotone', noiseSize: [1, 1], density: 0.5, secondaryColor: '#aabbcc' },
    }]

    doc.nodes = { [g1.id]: g1, [g2.id]: g2, [noiseRect.id]: noiseRect }
    doc.pages[0].children = [g1.id, g2.id, noiseRect.id]

    // #7507 keeps variable-bound and literal stops in separate edit groups.
    const grads = selectionGradients(doc, [g1.id, g2.id])
    expect(grads.map(row => row.uses.map(u => [u.id, u.linked]))).toEqual([
      [[g1.id, true]], [[g2.id, false]],
    ])
    delete g1.bindings
    const literal = selectionGradients(doc, [g1.id, g2.id])
    expect(literal).toHaveLength(1)
    expect(literal[0].uses.map(u => u.id)).toEqual([g1.id, g2.id])

    const noiseGroups = selectionColors(doc, [noiseRect.id])
    const secondary = noiseGroups.find(g => g.color === '#aabbcc')!
    expect(selectionColorOpacity(doc, secondary)).toBeCloseTo(0.5, 6)
    updateSelectionColorOpacity(noiseRect, secondary, 0.75)
    expect(noiseRect.effects[0].opacity).toBeCloseTo(0.75, 6)
  })
})

describe('#7096 sketch-pixel-alignment preserves Hug, auto-width text, Sketch Relative, aligns connector endpoints, and localizes labels', () => {
  test('preserves Hug auto-layout frames, auto-width text, and auto-height text without forcing Fixed or wrap', () => {
    const doc = blank('Pixel hug & text')
    doc.schemaVersion = 40
    const hugFrame = node('frame', 10.4, 20.6, 100.4, 40.6)
    hugFrame.layout = { ...defaultLayout(), mode: 'horizontal', padding: [0, 0, 0, 0], gap: 0 }
    hugFrame.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
    const inner = node('rectangle', 0, 0, 100.4, 40.6)
    hugFrame.children = [inner.id]

    const autoText = node('text', 10.4, 100.6, 148.8, 24.3)
    autoText.text = 'Hello Sketch Pixel'
    autoText.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
    autoText.textStyle = { ...defaultTextStyle(), wrap: false }

    const autoHeightText = node('text', 10.4, 160.6, 120.4, 40.3)
    autoHeightText.text = 'Wrapped paragraph'
    autoHeightText.sizing = { ...defaultSizing(), width: 'fixed', height: 'hug' }
    autoHeightText.textStyle = { ...defaultTextStyle(), wrap: true }

    doc.nodes = { [hugFrame.id]: hugFrame, [inner.id]: inner, [autoText.id]: autoText, [autoHeightText.id]: autoHeightText }
    doc.pages[0].children = [hugFrame.id, autoText.id, autoHeightText.id]

    const ed = makeEditor(doc)
    ed.select([hugFrame.id])
    roundSelectionToPixels(ed)
    expect(ed.state.doc.nodes[hugFrame.id].transform[4]).toBe(10)
    expect(ed.state.doc.nodes[hugFrame.id].transform[5]).toBe(21)
    expect(ed.state.doc.nodes[hugFrame.id].sizing?.width).toBe('hug')
    expect(ed.state.doc.nodes[hugFrame.id].sizing?.height).toBe('hug')

    ed.undo()
    ed.select([hugFrame.id])
    fitSelectionToPixelBounds(ed)
    expect(ed.state.doc.nodes[hugFrame.id].transform[4]).toBe(10)
    expect(ed.state.doc.nodes[hugFrame.id].transform[5]).toBe(20)
    expect(ed.state.doc.nodes[hugFrame.id].sizing?.width).toBe('hug')
    expect(ed.state.doc.nodes[hugFrame.id].sizing?.height).toBe('hug')

    ed.select([autoText.id])
    roundSelectionToPixels(ed)
    expect(ed.state.doc.nodes[autoText.id].transform[4]).toBe(10)
    expect(ed.state.doc.nodes[autoText.id].transform[5]).toBe(101)
    expect(ed.state.doc.nodes[autoText.id].sizing?.width).toBe('hug')
    expect(ed.state.doc.nodes[autoText.id].sizing?.height).toBe('hug')
    expect(ed.state.doc.nodes[autoText.id].textStyle?.wrap).toBe(false)

    ed.select([autoHeightText.id])
    roundSelectionToPixels(ed)
    expect(ed.state.doc.nodes[autoHeightText.id].width).toBe(120)
    expect(ed.state.doc.nodes[autoHeightText.id].sizing?.width).toBe('fixed')
    expect(ed.state.doc.nodes[autoHeightText.id].sizing?.height).toBe('hug')
  })

  test('preserves Sketch Relative width ratio on pixel alignment and aligns connector free endpoints cleanly', () => {
    const doc = blank('Pixel relative & connector')
    doc.schemaVersion = 40
    const parent = node('frame', 0, 0, 300, 200)
    const relChild = node('rectangle', 10.4, 20.6, 100.4, 50.6)
    relChild.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 100.4 / 300, height: 'fixed' }
    parent.children = [relChild.id]

    const freeConn = node('vector', 10.4, 300.6, 100.4, 40.6)
    freeConn.connector = {
      style: 'straight',
      from: { point: { x: 10.4, y: 300.6 } },
      to: { point: { x: 110.8, y: 341.2 } },
    }
    const anchorTarget = node('rectangle', 400, 300, 80, 60)
    const halfAttached = node('vector', 480, 330, 50.4, 20.6)
    halfAttached.connector = {
      style: 'straight',
      from: { nodeId: anchorTarget.id, anchor: { x: 1, y: 0.5 }, point: { x: 480, y: 330 } },
      to: { point: { x: 530.4, y: 350.6 } },
    }

    doc.nodes = {
      [parent.id]: parent,
      [relChild.id]: relChild,
      [freeConn.id]: freeConn,
      [anchorTarget.id]: anchorTarget,
      [halfAttached.id]: halfAttached,
    }
    doc.pages[0].children = [parent.id, freeConn.id, anchorTarget.id, halfAttached.id]

    const ed = makeEditor(doc)
    ed.select([relChild.id])
    roundSelectionToPixels(ed)
    const roundedRel = ed.state.doc.nodes[relChild.id]
    expect(roundedRel.width).toBeCloseTo(100, 6)
    expect(roundedRel.height).toBeCloseTo(51, 6)
    expect(roundedRel.sizing?.width).toBe('relative')
    expect(roundedRel.sizing?.widthRatio).toBeCloseTo(100 / 300, 6)

    // Resizing parent still scales the relative child proportionally
    ed.update([parent.id], { width: 600 })
    expect(ed.state.doc.nodes[relChild.id].width).toBeCloseTo(200, 6)

    // Fit connector to pixel bounds -> exact integer endpoints & bounds
    ed.select([freeConn.id])
    fitSelectionToPixelBounds(ed)
    const fittedConn = ed.state.doc.nodes[freeConn.id]
    expect(fittedConn.connector?.from.point).toEqual({ x: 10, y: 300 })
    expect(fittedConn.connector?.to.point).toEqual({ x: 111, y: 342 })
    expect(fittedConn.transform[4]).toBe(10)
    expect(fittedConn.transform[5]).toBe(300)
    expect(fittedConn.width).toBe(101)
    expect(fittedConn.height).toBe(42)

    ed.undo()
    ed.select([freeConn.id])
    roundSelectionToPixels(ed)
    const roundedConn = ed.state.doc.nodes[freeConn.id]
    expect(roundedConn.connector?.from.point).toEqual({ x: 10, y: 301 })
    expect(roundedConn.connector?.to.point).toEqual({ x: 111, y: 341 })
    expect(roundedConn.width).toBe(101)
    expect(roundedConn.height).toBe(40)

    // Semi-attached connector preserves attachment while rounding free endpoint
    ed.select([halfAttached.id])
    roundSelectionToPixels(ed)
    const afterHalf = ed.state.doc.nodes[halfAttached.id]
    expect(afterHalf.connector?.from.nodeId).toBe(anchorTarget.id)
    expect(afterHalf.connector?.to.point).toEqual({ x: 530, y: 351 })

    // Localized undo/toast labels
    expect(localizeEditHistoryLabel('四舍五入到像素', 'en', 'sketch')).toBe('Round to Pixel')
    expect(localizeEditHistoryLabel('贴合像素边界', 'en', 'sketch')).toBe('Fit Selection to Pixel Bounds')
    expect(translateProfessional('层叠布局控制所选图层的位置，无法单独对齐到像素', 'en')).not.toMatch(/[\u4e00-\u9fff]/)
  })
})

describe('#7095 review export world coordinates, negative CSV numbers, metadata, and Sketch/Figma isolation', () => {
  function reviewFixture() {
    const doc = blank('Review Export Spec')
    doc.schemaVersion = 10
    const sec = node('section', -240, -190, 400, 300)
    sec.name = 'NegSection'
    const frame = node('frame', 40, 40, 200, 180)
    frame.name = 'NegFrame'
    const card = node('rectangle', 30, 40, 100, 80)
    card.name = 'AnchoredCard'
    sec.children = [frame.id]
    frame.children = [card.id]
    doc.nodes = { [sec.id]: sec, [frame.id]: frame, [card.id]: card }
    doc.pages[0].children = [sec.id]
    const createdAt = Date.parse('2026-12-25T12:00:00Z')
    const reviews: LocalReview[] = [
      {
        id: 'rev-ann-anchored',
        pageId: doc.pages[0].id,
        nodeId: card.id,
        position: { x: 10, y: 15 },
        kind: 'annotation',
        resolved: false,
        category: 'development',
        pinnedProperties: ['width', 'fills'],
        messages: [{ id: 'm1', author: 'Designer A', text: 'Check card corner radius & fill token', createdAt }],
      },
      {
        id: 'rev-cmt-neg',
        pageId: doc.pages[0].id,
        position: { x: -120, y: -85 },
        kind: 'comment',
        resolved: false,
        messages: [{ id: 'm2', author: 'Designer B', text: 'Negative canvas coordinate pin', createdAt: createdAt + 60000 }],
      },
    ]
    doc.reviews = reviews
    return { doc, reviews }
  }

  test('exports world coordinates, numeric negative coordinates without apostrophe, and Layer/Category/Pinned Properties in CSV & Markdown', () => {
    const { doc, reviews } = reviewFixture()
    const csv = exportReviewsToCsv(doc, reviews)
    const lines = csv.trim().split('\r\n')
    expect(lines[0]).toBe('Thread ID,Page,Section,Frame,Type,Status,X,Y,Message #,Author,Created At,Edited At,Message,Layer,Category,Pinned Properties')
    expect(lines[1]).toContain('rev-ann-anchored,')
    expect(lines[1]).toContain(',NegSection,NegFrame,Annotation,Open,-160,-95,1,Designer A,')
    expect(lines[1]).toContain(',AnchoredCard,development,"width, fills"')
    expect(lines[2]).toContain(',Comment,Open,-120,-85,1,Designer B,')
    expect(lines[2]).not.toContain("'-120")
    expect(lines[2]).not.toContain("'-85")

    // Formula neutralization still protects free-text columns
    expect(csvEscapeCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)")
    expect(csvEscapeCell('-2+3')).toBe("'-2+3")
    expect(csvEscapeCell('+cmd')).toBe("'+cmd")
    expect(csvEscapeCell('@evil')).toBe("'@evil")

    const md = exportReviewsToMarkdown(doc, reviews, {}, 'en')
    expect(md).toContain('NegSection / NegFrame / AnchoredCard (-160, -95)')
    expect(md).toContain('**Category**: Development')
    expect(md).toContain('**Pinned properties**: width, fills')
    expect(md).toContain('(-120, -85)')
  })

  test('ReviewsPanel disables export on zero-match filters and Sketch menu/panel export never leaks Figma annotations', async () => {
    const { doc } = reviewFixture()
    const blobs: Blob[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
      if (blob instanceof Blob) blobs.push(blob)
      return 'blob:test'
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    // Sketch mode: menu export must only include comments, never hidden Figma annotations
    interfacePreference.set({ uiMode: 'sketch', locale: 'en', sketchComments: true })
    const ed = makeEditor(doc)
    exportDocumentCommentsCsv(ed)
    expect(blobs).toHaveLength(1)
    const sketchMenuCsv = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result ?? ''))
      reader.onerror = () => reject(reader.error)
      reader.readAsText(blobs[0])
    })
    expect(sketchMenuCsv).toContain('rev-cmt-neg')
    expect(sketchMenuCsv).not.toContain('rev-ann-anchored')
    expect(sketchMenuCsv).not.toContain(',Annotation,')

    // ReviewsPanel: 0-match filter disables both buttons and prevents fallback export
    ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
    const host = document.createElement('div')
    document.body.append(host)
    const root: Root = createRoot(host)
    try {
      await act(async () => root.render(<ReviewsPanel editor={ed} />))
      const csvBtn = () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Export comments as CSV'))!
      const mdBtn = () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Export Markdown'))!
      expect(csvBtn().disabled).toBe(false)

      const search = host.querySelector<HTMLInputElement>('input[type="search"]')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'zzzz-no-match')
        search.dispatchEvent(new Event('input', { bubbles: true }))
      })
      expect(csvBtn().disabled).toBe(true)
      expect(mdBtn().disabled).toBe(true)

      // Switch to Figma mode, switch to Resolved (0 matches), verify disabled
      await act(async () => {
        interfacePreference.set({ uiMode: 'figma', locale: 'en', figmaComments: true, figmaAnnotations: true })
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '')
        search.dispatchEvent(new Event('input', { bubbles: true }))
      })
      const resolvedBtn = [...host.querySelectorAll('button')].find(b => b.textContent === 'Resolved')!
      await act(async () => resolvedBtn.click())
      expect(csvBtn().disabled).toBe(true)
      expect(mdBtn().disabled).toBe(true)
    } finally {
      await act(async () => root.unmount())
      host.remove()
    }
  })
})

describe('#7094 paste & paste-over constraint reference reset, auto-layout flow preservation, and plain-paste grid cleanup', () => {
  test('resets constraints.referenceWidth/Height on both Paste Over Selection and plain Paste into a different-sized frame', () => {
    const doc = blank('Paste constraints')
    doc.schemaVersion = 40
    const srcBig = node('frame', 0, 0, 500, 500)
    const badge = node('rectangle', 400, 450, 80, 32)
    badge.name = 'PinnedBadge'
    badge.constraints = { horizontal: 'end', vertical: 'end', referenceWidth: 500, referenceHeight: 500 }
    srcBig.children = [badge.id]

    const destSmall = node('frame', 600, 0, 300, 200)
    destSmall.clip = true
    doc.nodes = { [srcBig.id]: srcBig, [badge.id]: badge, [destSmall.id]: destSmall }
    doc.pages[0].children = [srcBig.id, destSmall.id]

    const ed = makeEditor(doc)
    ed.select([badge.id])
    const packet = ed.exportClipboard()!
    ed.copy()

    // 1. Figma Paste Over Selection into smaller frame: must stay at (0, 0), not teleport to (-200, -300)
    const plan = planPasteOverSelection(ed.state.doc, ed.state.page, [destSmall.id], packet, 'figma-like')
    const commitOver = ed.change('paste-over', d => applyPasteOverPlan(d, ed.state.doc, plan.document), plan.selection)
    expect(commitOver.status).toBe('committed')
    const overNode = ed.state.doc.nodes[plan.selection[0]]
    expect(overNode.transform[4]).toBeCloseTo(0, 6)
    expect(overNode.transform[5]).toBeCloseTo(0, 6)
    expect(overNode.constraints?.referenceWidth).toBe(300)
    expect(overNode.constraints?.referenceHeight).toBe(200)

    // 2. Plain Paste In Place into smaller frame: must not apply (-200, -300) constraint jump
    ed.undo()
    ed.select([destSmall.id])
    ed.paste(true)
    const pastedId = ed.state.selection[0]
    const pasted = ed.state.doc.nodes[pastedId]
    // World badge x=400 in destSmall x=600 -> local -200 (not -400!), y=450 in destSmall y=0 -> local 450 (not 150!)
    expect(pasted.transform[4]).toBeCloseTo(-200, 6)
    expect(pasted.transform[5]).toBeCloseTo(450, 6)
    expect(pasted.constraints?.referenceWidth).toBe(300)
    expect(pasted.constraints?.referenceHeight).toBe(200)
  })

  test('Figma Paste Over onto auto-layout frame keeps fixed layers in flow and strips CSS Grid fields; plain paste strips all 5 CSS Grid fields in stacks', () => {
    const doc = blank('Paste grid & AL')
    doc.schemaVersion = 40
    const srcGrid = node('frame', 0, 0, 400, 300)
    srcGrid.layout = { ...defaultLayout(), mode: 'grid', columns: 2 }
    const gridChip = node('rectangle', 0, 0, 180, 60)
    gridChip.name = 'GridChip'
    gridChip.sizing = {
      ...defaultSizing(),
      width: 'fixed',
      height: 'fixed',
      absolute: false,
      columnStart: 1,
      rowStart: 1,
      columnSpan: 2,
      rowSpan: 2,
      justifySelf: 'center',
    }
    srcGrid.children = [gridChip.id]

    const destFlex = node('frame', 500, 0, 300, 240)
    destFlex.layout = { ...defaultLayout(), mode: 'vertical', padding: [20, 20, 20, 20], gap: 12 }
    const existingRow = node('rectangle', 0, 0, 200, 40)
    destFlex.children = [existingRow.id]

    const destGrid = node('frame', 900, 0, 400, 300)
    destGrid.layout = { ...defaultLayout(), mode: 'grid', columns: 2 }

    doc.nodes = {
      [srcGrid.id]: srcGrid,
      [gridChip.id]: gridChip,
      [destFlex.id]: destFlex,
      [existingRow.id]: existingRow,
      [destGrid.id]: destGrid,
    }
    doc.pages[0].children = [srcGrid.id, destFlex.id, destGrid.id]

    const ed = makeEditor(doc)
    ed.select([gridChip.id])
    const packet = ed.exportClipboard()!
    ed.copy()

    // 1. Figma Paste Over Selection onto destFlex frame itself -> stays in flow, strips all 5 CSS Grid fields
    const plan = planPasteOverSelection(ed.state.doc, ed.state.page, [destFlex.id], packet, 'figma-like')
    const commitOver = ed.change('paste-over-al', d => applyPasteOverPlan(d, ed.state.doc, plan.document), plan.selection)
    expect(commitOver.status).toBe('committed')
    const pastedOver = ed.state.doc.nodes[plan.selection[0]]
    expect(pastedOver.sizing?.absolute).toBeFalsy()
    expect(pastedOver.sizing?.columnStart).toBeUndefined()
    expect(pastedOver.sizing?.rowStart).toBeUndefined()
    expect(pastedOver.sizing?.justifySelf).toBeUndefined()
    expect(pastedOver.sizing?.columnSpan).toBe(1)
    expect(pastedOver.sizing?.rowSpan).toBe(1)
    // Placed in vertical auto-layout flow below existingRow (padding 20 + height 40 + gap 12 = 72)
    expect(pastedOver.transform[4]).toBeCloseTo(20, 6)
    expect(pastedOver.transform[5]).toBeCloseTo(72, 6)

    // 2. Plain Editor.paste(true) into destFlex -> strips all 5 CSS Grid fields
    ed.undo()
    ed.select([destFlex.id])
    ed.paste(true)
    const plainPasted = ed.state.doc.nodes[ed.state.selection[0]]
    expect(plainPasted.sizing?.columnStart).toBeUndefined()
    expect(plainPasted.sizing?.rowStart).toBeUndefined()
    expect(plainPasted.sizing?.justifySelf).toBeUndefined()
    expect(plainPasted.sizing?.columnSpan).toBe(1)
    expect(plainPasted.sizing?.rowSpan).toBe(1)

    // 3. Negative control: plain Editor.paste(true) into another CSS Grid preserves grid placement
    ed.select([destGrid.id])
    ed.paste(true)
    const gridPasted = ed.state.doc.nodes[ed.state.selection[0]]
    expect(gridPasted.sizing?.columnStart).toBe(1)
    expect(gridPasted.sizing?.rowStart).toBe(1)
    expect(gridPasted.sizing?.columnSpan).toBe(2)
    expect(gridPasted.sizing?.rowSpan).toBe(2)
    expect(gridPasted.sizing?.justifySelf).toBe('center')
  })
})
