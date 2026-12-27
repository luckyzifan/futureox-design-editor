import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, test } from 'vitest'
import { defaultColorSettings } from './color'
import {
  contrastBoundary,
  documentFitsUnmanagedSrgb,
  formatCssColor,
  measureContrast,
  parseCssColorEntry,
  rewriteDocumentColorsForSpace,
} from './color-field'
import { componentFixture, originNode } from './component-fixtures'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { assembleFigPrototype } from './fig-prototype'
import { auditDocumentFonts, removeEmbeddedFont, unembedFont } from './font-management'
import { sourceFonts } from './font-matching'
import { validate_document_json } from './generated/design-kernel/design_kernel'
import { exportDocumentTokens } from './library-token-export'
import { blank, defaultTextStyle, node, paint, validateDocument, type DesignDocument } from './model'
import { applySharedStyleInDraft } from './shared-style-apply'
import { importVariableModeTokens } from './variable-tokens'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

const sansBytes = new Uint8Array(readFileSync(new URL('../public/fonts/dejavu/DejaVuSans.ttf', import.meta.url)))
const serifBytes = new Uint8Array(readFileSync(new URL('../public/fonts/dejavu/DejaVuSerif.ttf', import.meta.url)))
const customFont = {
  family: 'Custom Brand',
  postscript: 'CustomBrand-Regular',
  style: 'Regular',
  data: Buffer.from(sansBytes).toString('base64'),
  index: 0,
}
const fallbackSerif = {
  family: 'Fallback Serif',
  postscript: 'FallbackSerif-Regular',
  style: 'Regular',
  data: Buffer.from(serifBytes).toString('base64'),
  index: 0,
}

function assertWasmValid(doc: DesignDocument) {
  expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()
}

describe('#7166 & #7176 .fig prototype import (fig-prototype.ts)', () => {
  test('#7166 ON_MEDIA_HIT defaults omitted mediaHitTime to 0ms while still rejecting explicit out-of-range values', () => {
    const doc = blank('Media Hit Default')
    const f1 = node('frame', 0, 0, 120, 80)
    const f2 = node('frame', 200, 0, 120, 80)
    doc.nodes = { [f1.id]: f1, [f2.id]: f2 }
    doc.pages[0].children = [f1.id, f2.id]
    const nav = {
      connectionType: 'INTERNAL_NODE',
      navigationType: 'NAVIGATE',
      transitionNodeID: { sessionID: 1, localID: 2 },
      transitionType: 'PUSH_FROM_LEFT',
      transitionDuration: 0.3,
    }
    const imported = assembleFigPrototype(
      doc,
      new Map([['1:1', {
        prototypeInteractions: [
          { event: { interactionType: 'ON_MEDIA_HIT' }, actions: [nav] },
          { event: { interactionType: 'ON_MEDIA_HIT', mediaHitTime: 1.5 }, actions: [nav] },
          { event: { interactionType: 'ON_MEDIA_HIT', mediaHitTime: -1 }, actions: [nav] },
          { event: { interactionType: 'ON_MEDIA_HIT', mediaHitTimeMs: 4_000_000 }, actions: [nav] },
          { event: { interactionType: 'ON_MEDIA_HIT', mediaHitTimeSeconds: Number.NaN }, actions: [nav] },
        ],
      }]]),
      new Map([['1:1', f1.id], ['1:2', f2.id]]),
    )
    expect(imported.status).toBe('partial')
    expect(imported.schemaFloor).toBeGreaterThanOrEqual(38)
    expect(doc.prototype?.interactions[f1.id]).toHaveLength(2)
    expect(doc.prototype?.interactions[f1.id][0]).toMatchObject({
      trigger: 'on-media-hit',
      mediaHitTimeMs: 0,
    })
    expect(doc.prototype?.interactions[f1.id][1]).toMatchObject({
      trigger: 'on-media-hit',
      mediaHitTimeMs: 1500,
    })
    expect(imported.receipts).toHaveLength(1)
    expect(JSON.parse(imported.receipts[0].prototypeFlow)).toHaveLength(3)
    doc.schemaVersion = imported.schemaFloor as DesignDocument['schemaVersion']
    validateDocument(doc)
    assertWasmValid(doc)
  })

  test('#7176 instance override prototypeInteractions raises schemaFloor and strips unplayable raw Figma objects', () => {
    const doc = blank('Instance Proto Overrides')
    const comp = node('frame', 0, 0, 120, 60)
    comp.component = { variants: {}, properties: {} }
    const btn = node('rectangle', 10, 10, 80, 40)
    btn.componentKey = 'btn-key'
    comp.children = [btn.id]
    const overlay = node('frame', 200, 0, 160, 120)
    const inst = node('frame', 0, 100, 120, 60)
    inst.instance = {
      componentId: comp.id,
      overrides: {
        [btn.id]: {
          prototypeInteractions: [{
            event: { interactionType: 'ON_HOVER', interactionMaintained: true },
            actions: [{
              connectionType: 'INTERNAL_NODE',
              navigationType: 'OVERLAY',
              transitionNodeID: { sessionID: 2, localID: 1 },
              overlayRelativePosition: { x: 10, y: 12 },
            }],
          }],
        },
      },
      propertyValues: {},
    }
    const brokenInst = node('frame', 0, 200, 120, 60)
    brokenInst.instance = {
      componentId: comp.id,
      overrides: {
        [btn.id]: {
          opacity: 0.75,
          prototypeInteractions: [{
            event: { interactionType: 'UNKNOWN_TRIGGER' },
            actions: [{
              connectionType: 'INTERNAL_NODE',
              navigationType: 'NAVIGATE',
              transitionNodeID: { sessionID: 2, localID: 1 },
            }],
          }],
        },
        $root: {
          prototypeInteractions: [{
            event: { interactionType: 'UNKNOWN_ROOT_TRIGGER' },
            actions: [{ connectionType: 'BACK' }],
          }],
        },
      },
      propertyValues: {},
    }
    doc.nodes = {
      [comp.id]: comp,
      [btn.id]: btn,
      [overlay.id]: overlay,
      [inst.id]: inst,
      [brokenInst.id]: brokenInst,
    }
    doc.pages[0].children = [comp.id, overlay.id, inst.id, brokenInst.id]

    const records = new Map<string, unknown>([
      ['2:1', {
        type: 'FRAME',
        overlayPositionType: 'MANUAL',
        overlayBackgroundInteraction: 'CLOSE_ON_CLICK_OUTSIDE',
        overlayBackgroundAppearance: { backgroundType: 'NONE' },
      }],
    ])
    const imported = assembleFigPrototype(doc, records, new Map([['2:1', overlay.id]]))
    // Must include schema 39 from overlay backdrop inside instance overrides!
    expect(imported.schemaFloor).toBeGreaterThanOrEqual(39)
    expect(imported.status).toBe('partial')
    expect(inst.instance.overrides[btn.id].prototypeInteractions).toEqual([
      expect.objectContaining({
        trigger: 'while-hovering',
        actions: [expect.objectContaining({
          kind: 'overlay',
          target: overlay.id,
          overlayPosition: expect.objectContaining({ closeOnOutsideClick: true }),
        })],
        endActions: [{ kind: 'close-overlay' }],
      }),
    ])
    // Raw Figma objects MUST NOT remain in overrides after failed conversion.
    expect(Object.hasOwn(brokenInst.instance.overrides[btn.id], 'prototypeInteractions')).toBe(false)
    expect(brokenInst.instance.overrides[btn.id].opacity).toBe(0.75)
    expect(brokenInst.instance.overrides.$root).toBeUndefined()
    expect(imported.receipts.some(r => r.id === brokenInst.id)).toBe(true)

    doc.schemaVersion = imported.schemaFloor as DesignDocument['schemaVersion']
    validateDocument(doc)
    assertWasmValid(doc)
  })

  test('#7176 ON_HOVER and ON_PRESS without explicit interactionMaintained synthesize symmetric endActions', () => {
    const doc = blank('Maintained Defaults')
    const variantA = node('frame', 0, 0, 100, 40)
    variantA.component = { variants: { State: 'Default' }, properties: {} }
    const variantB = node('frame', 120, 0, 100, 40)
    variantB.component = { variants: { State: 'Hover' }, properties: {} }
    const overlay = node('frame', 240, 0, 120, 80)
    const screen = node('frame', 0, 100, 200, 160)
    doc.nodes = {
      [variantA.id]: variantA,
      [variantB.id]: variantB,
      [overlay.id]: overlay,
      [screen.id]: screen,
    }
    doc.pages[0].children = [variantA.id, variantB.id, overlay.id, screen.id]

    const records = new Map<string, unknown>([
      ['1:1', {
        type: 'SYMBOL',
        prototypeInteractions: [
          {
            event: { interactionType: 'ON_HOVER' },
            actions: [{
              connectionType: 'INTERNAL_NODE',
              navigationType: 'CHANGE_TO',
              transitionNodeID: { sessionID: 1, localID: 2 },
              transitionType: 'DISSOLVE',
              transitionDuration: 0.2,
            }],
          },
          {
            event: { interactionType: 'ON_PRESS' },
            actions: [{
              connectionType: 'INTERNAL_NODE',
              navigationType: 'OVERLAY',
              transitionNodeID: { sessionID: 1, localID: 3 },
            }],
          },
          {
            event: { interactionType: 'ON_HOVER', interactionMaintained: false },
            actions: [{
              connectionType: 'INTERNAL_NODE',
              navigationType: 'NAVIGATE',
              transitionNodeID: { sessionID: 1, localID: 4 },
            }],
          },
        ],
      }],
    ])
    const ids = new Map([['1:1', variantA.id], ['1:2', variantB.id], ['1:3', overlay.id], ['1:4', screen.id]])
    const imported = assembleFigPrototype(doc, records, ids)
    expect(imported.status).toBe('playable')
    expect(imported.schemaFloor).toBeGreaterThanOrEqual(37)
    const events = doc.prototype?.interactions[variantA.id] ?? []
    expect(events).toHaveLength(3)
    expect(events[0]).toMatchObject({
      trigger: 'while-hovering',
      actions: [expect.objectContaining({ kind: 'change-to', target: variantB.id })],
      endActions: [expect.objectContaining({ kind: 'change-to', target: variantA.id, transitionStyle: 'dissolve', durationMs: 200 })],
    })
    expect(events[1]).toMatchObject({
      trigger: 'while-pressing',
      actions: [expect.objectContaining({ kind: 'overlay', target: overlay.id })],
      endActions: [{ kind: 'close-overlay' }],
    })
    expect(events[2]).toMatchObject({
      trigger: 'while-hovering',
      actions: [expect.objectContaining({ kind: 'navigate', target: screen.id })],
      endActions: [{ kind: 'back' }],
    })
    doc.schemaVersion = imported.schemaFloor as DesignDocument['schemaVersion']
    validateDocument(doc)
    assertWasmValid(doc)
  })

  test('#7176 componentSet frames are rejected from prototype flows and legacy prototypeStartNodeID', () => {
    const doc = blank('CompSet Flow Guard')
    const compSet = node('frame', 0, 0, 300, 120)
    compSet.componentSet = true
    const realScreen = node('frame', 400, 0, 300, 200)
    doc.nodes = { [compSet.id]: compSet, [realScreen.id]: realScreen }
    doc.pages[0].children = [compSet.id, realScreen.id]

    const imported = assembleFigPrototype(
      doc,
      new Map<string, unknown>([
        ['0:1', {
          type: 'CANVAS',
          flowStartingPoints: [
            { nodeID: { sessionID: 1, localID: 1 }, name: 'CompSetFlow' },
            { nodeID: { sessionID: 1, localID: 2 }, name: 'ValidFlow' },
          ],
        }],
      ]),
      new Map([['1:1', compSet.id], ['1:2', realScreen.id]]),
    )
    expect(doc.prototype?.flows).toEqual([
      { id: `fig-flow-${realScreen.id}`, name: 'ValidFlow', startNode: realScreen.id },
    ])
    expect(imported.notes.some(n => n.includes('CompSetFlow'))).toBe(true)

    const legacyDoc = blank('Legacy CompSet Start')
    const legacySet = node('frame', 0, 0, 200, 100)
    legacySet.componentSet = true
    legacyDoc.nodes = { [legacySet.id]: legacySet }
    legacyDoc.pages[0].children = [legacySet.id]
    assembleFigPrototype(
      legacyDoc,
      new Map<string, unknown>([['0:1', { type: 'CANVAS', prototypeStartNodeID: { sessionID: 1, localID: 1 } }]]),
      new Map([['1:1', legacySet.id]]),
    )
    expect(legacyDoc.prototype).toBeUndefined()
  })
})

describe('#7182 multi-collection export with extended collections (library-token-export.ts)', () => {
  test('base collection variable bindings keep base modes regardless of extended collection sort order', () => {
    for (const [baseId, extId] of [['baseCol', 'extCol'], ['zBaseCol', 'aExtCol']] as const) {
      const doc = blank('Extended Collections Export')
      doc.schemaVersion = 42
      const system = (doc.designSystem = emptySystem())
      system.collections[baseId] = { name: 'Base', modes: ['Light', 'Dark'], defaultMode: 'Light' }
      system.activeModes[baseId] = 'Light'
      system.collections[extId] = {
        name: 'Brand Ext',
        modes: ['BrandDay', 'BrandNight'],
        defaultMode: 'BrandDay',
        extendsCollectionId: baseId,
        overrides: { vBg: { BrandDay: '#fafafa', BrandNight: '#121212' } },
      }
      system.activeModes[extId] = 'BrandDay'
      system.variables.vBg = {
        name: 'surface/bg',
        kind: 'color',
        collection: baseId,
        values: { Light: '#ffffff', Dark: '#111111' },
      }
      system.variables.vAccent = {
        name: 'brand/accent',
        kind: 'color',
        collection: extId,
        values: { BrandDay: '#2563eb', BrandNight: '#60a5fa' },
      }
      system.styles.cardSurface = {
        name: 'Card/Surface',
        kind: 'paint',
        value: [paint('#ffffff')],
        bindings: { 'fills.0.color': 'vBg' },
      }
      system.styles.brandButton = {
        name: 'Button/Brand',
        kind: 'paint',
        value: [paint('#2563eb')],
        bindings: { 'fills.0.color': 'vAccent' },
      }

      const file = exportDocumentTokens(doc)
      const parsed = JSON.parse(file.json) as Record<string, any>
      const baseIndex = parsed.collections.findIndex((entry: { id: string }) => entry.id === baseId)
      const extIndex = parsed.collections.findIndex((entry: { id: string }) => entry.id === extId)
      expect(baseIndex).toBeGreaterThanOrEqual(0)
      expect(extIndex).toBeGreaterThanOrEqual(0)
      const baseBinding = parsed.styles.paint.Card.Surface.$extensions['com.futureox.variableBindings']['fills.0.color']
      expect(baseBinding).toEqual({
        variableId: 'vBg',
        collectionId: baseId,
        name: 'surface/bg',
        references: {
          Light: `{collections.${baseIndex}.variables.Light.surface.bg}`,
          Dark: `{collections.${baseIndex}.variables.Dark.surface.bg}`,
        },
      })
      const extBinding = parsed.styles.paint.Button.Brand.$extensions['com.futureox.variableBindings']['fills.0.color']
      expect(extBinding).toEqual({
        variableId: 'vAccent',
        collectionId: extId,
        name: 'brand/accent',
        references: {
          BrandDay: `{collections.${extIndex}.variables.BrandDay.brand.accent}`,
          BrandNight: `{collections.${extIndex}.variables.BrandNight.brand.accent}`,
        },
      })
    }
  })
})

describe('#7175 CSS Color 4 parsing, 8-digit hex alpha, P3->sRGB prototype rewrite, APCA P3 & formatCssColor (color-field.ts)', () => {
  test('parses color() percentage channels and hsl() turn/rad/grad angles', () => {
    const p3Pct = parseCssColorEntry('color(display-p3 100% 50% 0%)', 'color(display-p3 0.2 0.4 0.8)', 16, 'display-p3')
    const p3Num = parseCssColorEntry('color(display-p3 1 0.5 0)', 'color(display-p3 0.2 0.4 0.8)', 16, 'display-p3')
    expect(p3Pct).not.toBeNull()
    expect(p3Pct).toEqual(p3Num)
    expect(p3Pct?.color).toMatch(/^color\(display-p3 1 0\.5/)

    const srgbPctAlpha = parseCssColorEntry('color(srgb 100% 0% 50% / 50%)', '#000000', 8, 'display-p3')
    expect(srgbPctAlpha).toEqual({ color: 'color(srgb 1 0 0.50196078)', opacity: '50' })

    expect(parseCssColorEntry('hsl(0.5turn 100% 50%)', '#000000', 8, 'srgb')).toEqual({ color: '#00ffff' })
    expect(parseCssColorEntry('hsl(3.141592653589793rad 100% 50%)', '#000000', 8, 'srgb')).toEqual({ color: '#00ffff' })
    expect(parseCssColorEntry('hsl(200grad 100% 50%)', '#000000', 8, 'srgb')).toEqual({ color: '#00ffff' })
    expect(parseCssColorEntry('hsla(0.5turn 100% 50% / 25%)', '#000000', 8, 'srgb')).toEqual({ color: '#00ffff', opacity: '25' })
    // Reject bare percent / invalid angle units
    expect(parseCssColorEntry('color(display-p3 % 50% 0%)', '#000000', 8, 'display-p3')).toBeNull()
    expect(parseCssColorEntry('hsl(10px 100% 50%)', '#000000', 8, 'srgb')).toBeNull()
  })

  test('#rrggbbff/#ffff explicitly resets opacity to 100 and #rrggbbaa keeps embedded alpha on gradient stops', () => {
    expect(parseCssColorEntry('#ff0000ff', 'color(display-p3 0.2 0.4 0.8)', 8, 'display-p3')).toEqual({
      color: 'color(srgb 1 0 0)',
      opacity: '100',
    })
    expect(parseCssColorEntry('#ff0000ff', '#00ff00', 8, 'srgb')).toEqual({
      color: '#ff0000',
      opacity: '100',
    })
    expect(parseCssColorEntry('#ffff', '#000000', 8, 'srgb')).toEqual({
      color: '#ffffff',
      opacity: '100',
    })
    // Embedded-alpha prior (e.g. gradient stop) keeps alpha embedded instead of splitting opacity.
    const stopEdit = parseCssColorEntry('#ff000080', 'color(srgb 0 1 0 / 0.5)', 8, 'srgb')
    expect(stopEdit).toEqual({ color: 'color(srgb 1 0 0 / 0.50196078)' })
    expect(stopEdit && 'opacity' in stopEdit).toBe(false)
    const opaqueStopEdit = parseCssColorEntry('#ff0000ff', 'color(srgb 0 1 0 / 0.5)', 8, 'srgb')
    expect(opaqueStopEdit).toEqual({ color: 'color(srgb 1 0 0 / 1)' })
  })

  test('rewriteDocumentColorsForSpace and documentFitsUnmanagedSrgb cover overlayPosition.backgroundColor and prototype color literals', () => {
    const doc = blank('P3 Prototype Colors')
    doc.schemaVersion = 39
    doc.rasterProfile = 'figma'
    doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3' }
    doc.designSystem = {
      ...emptySystem(),
      collections: { c: { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' } },
      activeModes: { c: 'Default' },
      variables: {
        vColor: { name: 'Accent', collection: 'c', kind: 'color', values: { Default: 'color(display-p3 0 1 0)' } },
        vText: { name: 'Label', collection: 'c', kind: 'string', values: { Default: '#ff0000' } },
      },
    }
    const screen = node('frame', 0, 0, 200, 200)
    const modal = node('frame', 300, 0, 120, 80)
    doc.nodes = { [screen.id]: screen, [modal.id]: modal }
    doc.pages[0].children = [screen.id, modal.id]
    doc.prototype = {
      interactions: {
        [screen.id]: [{
          trigger: 'click',
          condition: { variable: 'vColor', equals: 'color(display-p3 1 0 0)' },
          actions: [
            {
              kind: 'overlay',
              target: modal.id,
              overlayPosition: {
                origin: 'center',
                padding: 0,
                background: true,
                backgroundColor: 'color(display-p3 0.9 0.1 0.2)',
              },
            },
            { kind: 'set-variable', target: 'vColor', value: 'color(display-p3 0 1 0)' },
            { kind: 'set-variable', target: 'vText', value: '#ff0000' },
          ],
        }],
      },
    }

    expect(documentFitsUnmanagedSrgb(doc)).toBe(false)
    rewriteDocumentColorsForSpace(doc, 'display-p3', 'srgb', 'convert')
    const interaction = doc.prototype.interactions[screen.id][0]
    expect(interaction.actions[0].overlayPosition?.backgroundColor).toMatch(/^color\(srgb /)
    expect(interaction.actions[1].value).toMatch(/^color\(srgb /)
    expect(interaction.condition?.equals).toMatch(/^color\(srgb /)
    // String variable literal must not be rewritten.
    expect(interaction.actions[2].value).toBe('#ff0000')
    // Out-of-gamut P3 primaries produce extended sRGB so unmanaged sRGB fit stays false.
    expect(documentFitsUnmanagedSrgb(doc)).toBe(false)

    // In-gamut P3 prototype colors convert to bounded sRGB and pass Rust WASM unmanaged validation!
    const inGamutDoc = blank('P3 In-Gamut Prototype')
    inGamutDoc.schemaVersion = 39
    inGamutDoc.rasterProfile = 'figma'
    inGamutDoc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3' }
    inGamutDoc.designSystem = {
      ...emptySystem(),
      collections: { c: { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' } },
      activeModes: { c: 'Default' },
      variables: {
        vColor: { name: 'Neutral', collection: 'c', kind: 'color', values: { Default: 'color(display-p3 0.5 0.5 0.5)' } },
      },
    }
    const a = node('frame', 0, 0, 100, 100)
    const b = node('frame', 200, 0, 100, 100)
    a.fills = []
    b.fills = []
    inGamutDoc.nodes = { [a.id]: a, [b.id]: b }
    inGamutDoc.pages[0].children = [a.id, b.id]
    inGamutDoc.prototype = {
      interactions: {
        [a.id]: [{
          trigger: 'click',
          condition: { variable: 'vColor', equals: 'color(display-p3 0.5 0.5 0.5)' },
          actions: [
            { kind: 'overlay', target: b.id, overlayPosition: { origin: 'center', padding: 0, background: true, backgroundColor: '#112233' } },
            { kind: 'set-variable', target: 'vColor', value: 'color(display-p3 0.5 0.5 0.5)' },
          ],
        }],
      },
    }
    assertWasmValid(inGamutDoc)
    expect(documentFitsUnmanagedSrgb(inGamutDoc)).toBe(false)
    rewriteDocumentColorsForSpace(inGamutDoc, 'display-p3', 'srgb', 'convert')
    expect(documentFitsUnmanagedSrgb(inGamutDoc)).toBe(true)
    delete inGamutDoc.colorManagement
    assertWasmValid(inGamutDoc)

    // Switching sRGB -> Display P3 must keep valid #rrggbb overlayPosition.backgroundColor valid in Rust WASM!
    const srgbToP3 = blank('sRGB to P3 Overlay')
    srgbToP3.schemaVersion = 39
    srgbToP3.rasterProfile = 'figma'
    srgbToP3.colorManagement = { ...defaultColorSettings(), documentSpace: 'srgb' }
    const s1 = node('frame', 0, 0, 100, 100), s2 = node('frame', 200, 0, 100, 100)
    srgbToP3.nodes = { [s1.id]: s1, [s2.id]: s2 }
    srgbToP3.pages[0].children = [s1.id, s2.id]
    srgbToP3.prototype = {
      interactions: {
        [s1.id]: [{
          trigger: 'click',
          actions: [{ kind: 'overlay', target: s2.id, overlayPosition: { origin: 'center', padding: 0, background: true, backgroundColor: '#112233' } }],
        }],
      },
    }
    rewriteDocumentColorsForSpace(srgbToP3, 'srgb', 'display-p3', 'convert')
    srgbToP3.colorManagement.documentSpace = 'display-p3'
    assertWasmValid(srgbToP3)
  })

  test('APCA distinguishes Display P3 red from sRGB red and formatCssColor multiplies embedded alpha with opacityPercent', () => {
    const p3Red = measureContrast({ space: 'display-p3', rgb: [1, 0, 0], editable: true }, [1, 1, 1], 'apca')
    const srgbRed = measureContrast({ space: 'srgb', rgb: [1, 0, 0], editable: true }, [1, 1, 1], 'apca')
    expect(p3Red.score).not.toBeCloseTo(srgbRed.score, 2)
    // Display P3 red has higher luminance (0.22897 vs 0.21267), so lower contrast on white.
    expect(p3Red.score).toBeLessThan(srgbRed.score)
    expect(contrastBoundary(0, 'display-p3', [1, 1, 1], 'apca')).not.toBe(
      contrastBoundary(0, 'srgb', [1, 1, 1], 'apca'),
    )
    expect(formatCssColor('color(srgb 1 0 0 / 0.5)', '50', 'srgb')).toBe('color(srgb 1 0 0 / 0.25)')
    expect(formatCssColor('color(display-p3 1 0 0 / 0.8)', '50', 'display-p3')).toBe('color(display-p3 1 0 0 / 0.4)')
    expect(formatCssColor('color(srgb 1 0 0 / 0.5)', '100', 'srgb')).toBe('color(srgb 1 0 0 / 0.5)')
  })
})

describe('#7174 W3C DTCG variable/style import (variable-tokens.ts)', () => {
  test('typography tokens resolve embedded fonts or fall back to default + fontSources so applySharedStyle commits cleanly', () => {
    const doc = blank('DTCG Typography Apply')
    doc.schemaVersion = 42
    doc.fonts = { embeddedBrand: customFont }
    const system = (doc.designSystem = emptySystem())
    system.collections.c = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.c = 'Default'
    const text = node('text', 0, 0, 200, 40)
    text.text = 'Heading Sample'
    text.textStyle = { ...defaultTextStyle(), fontId: 'default' }
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]

    const editor = new Editor(doc)
    editors.push(editor)

    const payload = {
      heading: {
        $type: 'typography',
        $value: {
          fontFamily: ['Inter', 'Arial'],
          fontSize: '28px',
          fontWeight: 700,
          lineHeight: '140%',
        },
      },
      brandTitle: {
        $type: 'typography',
        $value: {
          fontFamily: ['Custom Brand', 'Arial'],
          fontSize: '20px',
          fontWeight: 600,
        },
      },
    }
    const importRes = editor.change('导入排版令牌', draft => importVariableModeTokens(draft, 'c', JSON.stringify(payload)))
    expect(importRes.status).toBe('committed')

    const entries = Object.entries(editor.state.doc.designSystem?.styles ?? {})
    const headingEntry = entries.find(([, style]) => style.name === 'heading')
    const brandEntry = entries.find(([, style]) => style.name === 'brandTitle')
    expect(headingEntry).toBeDefined()
    expect(brandEntry).toBeDefined()
    expect(headingEntry?.[1].value).toMatchObject({ fontId: 'default', fallbacks: [] })
    expect(editor.state.doc.designSystem?.fontSources?.[headingEntry?.[0] ?? '']?.style).toBe('Inter')
    expect(brandEntry?.[1].value).toMatchObject({ fontId: 'embeddedBrand', fallbacks: [] })
    expect(editor.state.doc.designSystem?.fontSources?.[brandEntry?.[0] ?? '']).toBeUndefined()

    const applyHeading = editor.change('应用外部字体排版样式', draft => {
      expect(applySharedStyleInDraft(draft, text.id, 'textStyle', headingEntry?.[0] ?? '')).toBe(true)
    })
    expect(applyHeading.status).toBe('committed')
    assertWasmValid(editor.authoredDocument)

    const applyBrand = editor.change('应用嵌入字体排版样式', draft => {
      expect(applySharedStyleInDraft(draft, text.id, 'textStyle', brandEntry?.[0] ?? '')).toBe(true)
    })
    expect(applyBrand.status).toBe('committed')
    expect(editor.state.doc.nodes[text.id].textStyle?.fontId).toBe('embeddedBrand')
    assertWasmValid(editor.authoredDocument)
  })

  test('standard W3C DTCG import without com.figma.scopes preserves existing variable.scopes', () => {
    const doc = blank('Preserve Scopes')
    doc.schemaVersion = 42
    const system = (doc.designSystem = emptySystem())
    system.collections.c = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.c = 'Default'
    system.variables.vPrimary = {
      name: 'color/primary',
      kind: 'color',
      collection: 'c',
      description: 'Primary surface',
      codeSyntax: { WEB: 'var(--primary)' },
      scopes: ['FRAME_FILL', 'SHAPE_FILL'],
      values: { Default: '#112233' },
    }

    importVariableModeTokens(doc, 'c', JSON.stringify({
      color: { primary: { $type: 'color', $value: '#224466' } },
    }))
    expect(system.variables.vPrimary.values.Default).toBe('#224466')
    expect(system.variables.vPrimary.description).toBe('Primary surface')
    expect(system.variables.vPrimary.codeSyntax).toEqual({ WEB: 'var(--primary)' })
    expect(system.variables.vPrimary.scopes).toEqual(['FRAME_FILL', 'SHAPE_FILL'])

    // Explicit com.figma.scopes still updates or clears scopes.
    importVariableModeTokens(doc, 'c', JSON.stringify({
      color: {
        primary: {
          $type: 'color',
          $value: '#335577',
          $extensions: { 'com.figma.scopes': ['TEXT_FILL'] },
        },
      },
    }))
    expect(system.variables.vPrimary.scopes).toEqual(['TEXT_FILL'])
  })

  test('shadow and border tokens accept CSS Color 4 % alpha and rgba()/rgb() in Display P3 and sRGB docs', () => {
    const doc = blank('DTCG Shadow Border Alpha')
    doc.schemaVersion = 42
    doc.rasterProfile = 'figma'
    doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3' }
    const system = (doc.designSystem = emptySystem())
    system.collections.c = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.c = 'Default'

    const payload = {
      elevPct: {
        $type: 'shadow',
        $value: {
          color: 'color(srgb 0 0 0 / 50%)',
          offsetX: '0px',
          offsetY: '4px',
          blur: '12px',
        },
      },
      elevRgba: {
        $type: 'shadow',
        $value: {
          color: 'rgba(10, 20, 30, 0.25)',
          offsetX: '0px',
          offsetY: '2px',
          blur: '6px',
        },
      },
      borderRgba: {
        $type: 'border',
        $value: {
          color: 'rgba(10, 20, 30, 0.25)',
          width: '2px',
          style: 'solid',
        },
      },
      borderRgbSlashPct: {
        $type: 'border',
        $value: {
          color: 'rgb(10 20 30 / 40%)',
          width: '1px',
          style: 'dashed',
        },
      },
    }
    importVariableModeTokens(doc, 'c', JSON.stringify(payload))
    const byName = new Map(Object.values(system.styles).map(style => [style.name, style]))
    expect((byName.get('elevPct')?.value as Array<{ color: string; opacity: number }>)[0]).toMatchObject({
      color: 'color(srgb 0 0 0)',
      opacity: 0.5,
    })
    expect((byName.get('elevRgba')?.value as Array<{ color: string; opacity: number }>)[0]).toMatchObject({
      color: '#0a141e',
      opacity: 0.25,
    })
    expect((byName.get('borderRgba')?.strokes as Array<{ paint: { color: string; opacity: number } }>)[0].paint).toMatchObject({
      color: '#0a141e',
      opacity: 0.25,
    })
    expect((byName.get('borderRgbSlashPct')?.strokes as Array<{ paint: { color: string; opacity: number } }>)[0].paint).toMatchObject({
      color: '#0a141e',
      opacity: 0.4,
    })
    assertWasmValid(doc)

    // Invalid alpha fails closed without mutating the document.
    expect(() => importVariableModeTokens(doc, 'c', JSON.stringify({
      badShadow: {
        $type: 'shadow',
        $value: { color: 'color(srgb 0 0 0 / 150%)', offsetX: '0px', offsetY: '1px', blur: '2px' },
      },
    }))).toThrow()
  })
})

describe('#7173 font management & audit (font-management.ts)', () => {
  test('unembedFont and removeEmbeddedFont unbind textStyle.fontId variables referencing the removed font', () => {
    const buildBoundDoc = () => {
      const doc = blank('Bound Font Unembed')
      doc.schemaVersion = 43
      doc.fonts = { customFont, fallbackSerif }
      const system = (doc.designSystem = emptySystem())
      system.collections.c = { name: 'Type', modes: ['Light', 'Dark'], defaultMode: 'Light' }
      system.activeModes.c = 'Light'
      system.variables.vFont = {
        name: 'font/brand',
        kind: 'string',
        collection: 'c',
        values: { Light: 'customFont', Dark: 'default' },
      }
      const boundText = node('text', 0, 0, 200, 40)
      boundText.text = 'Bound Heading'
      boundText.textStyle = { ...defaultTextStyle(), fontId: 'customFont', variations: [{ tag: 'wdth', value: 125 }] }
      boundText.bindings = { 'textStyle.fontId': 'vFont' }
      doc.nodes[boundText.id] = boundText
      doc.pages[0].children = [boundText.id]
      assertWasmValid(doc)
      return { doc, boundText }
    }

    const u = buildBoundDoc()
    const unembedEditor = new Editor(u.doc)
    editors.push(unembedEditor)
    const unembedRes = unembedFont(unembedEditor, 'customFont')
    expect(unembedRes.status).toBe('committed')
    expect(unembedRes.removedCount).toBe(1)
    expect(unembedEditor.authoredDocument.fonts?.customFont).toBeUndefined()
    expect(unembedEditor.authoredDocument.nodes[u.boundText.id].bindings?.['textStyle.fontId']).toBeUndefined()
    expect(unembedEditor.authoredDocument.nodes[u.boundText.id].textStyle?.fontId).toBe('default')
    expect(unembedEditor.authoredDocument.nodes[u.boundText.id].textStyle?.variations).toBeUndefined()
    expect(unembedEditor.authoredDocument.designSystem?.fontSources?.[u.boundText.id]?.style).toBe('CustomBrand-Regular')
    assertWasmValid(unembedEditor.authoredDocument)

    const r = buildBoundDoc()
    const removeEditor = new Editor(r.doc)
    editors.push(removeEditor)
    const removeRes = removeEmbeddedFont(removeEditor, 'customFont', 'fallbackSerif')
    expect(removeRes.status).toBe('committed')
    expect(removeRes.removedCount).toBe(1)
    expect(removeEditor.authoredDocument.fonts?.customFont).toBeUndefined()
    expect(removeEditor.authoredDocument.nodes[r.boundText.id].bindings?.['textStyle.fontId']).toBeUndefined()
    expect(removeEditor.authoredDocument.nodes[r.boundText.id].textStyle?.fontId).toBe('fallbackSerif')
    expect(removeEditor.authoredDocument.nodes[r.boundText.id].textStyle?.variations).toBeUndefined()
    assertWasmValid(removeEditor.authoredDocument)
  })

  test('unembedFont skips instanceOrigin pollution, preserves instance override fontSources, and clears variations', () => {
    const { doc, ids } = componentFixture()
    doc.schemaVersion = 43
    doc.fonts = { customFont }
    doc.designSystem = emptySystem()
    const axis = [{ tag: 'wdth', value: 125 }]
    doc.nodes[ids.label].textStyle = { ...defaultTextStyle(), fontId: 'customFont', variations: axis }

    const t1 = node('text', 0, 200, 120, 30)
    t1.text = 'Standalone 1'
    t1.textStyle = { ...defaultTextStyle(), fontId: 'customFont', variations: axis }
    const t2 = node('text', 150, 200, 120, 30)
    t2.text = 'Standalone 2'
    t2.textStyle = { ...defaultTextStyle(), fontId: 'customFont' }
    doc.nodes[t1.id] = t1
    doc.nodes[t2.id] = t2
    doc.pages[0].children.push(t1.id, t2.id)

    const editor = new Editor(doc)
    editors.push(editor)
    const labelKey = editor.state.doc.nodes[ids.label].componentKey ?? ''
    const inst2Child = originNode(editor.state.doc, ids.b, labelKey)
    editor.updateProperties([inst2Child.id], n => {
      n.textStyle = { ...defaultTextStyle(), fontId: 'customFont', weight: 700, variations: axis }
    })

    const res = unembedFont(editor, 'customFont')
    expect(res.status).toBe('committed')
    // Only 3 authored text layers (master label + t1 + t2), NOT inflated by 2 hydrated instanceOrigin copies.
    expect(res.reassignedLayers).toBe(3)

    const after = editor.authoredDocument
    const fontSources = after.designSystem?.fontSources ?? {}
    const instanceOriginSourceIds = Object.keys(fontSources).filter(id => !!editor.state.doc.nodes[id]?.instanceOrigin)
    expect(instanceOriginSourceIds).toEqual([])
    expect(fontSources[ids.label]?.style).toBe('CustomBrand-Regular')
    expect(fontSources[t1.id]?.style).toBe('CustomBrand-Regular')
    expect(fontSources[t2.id]?.style).toBe('CustomBrand-Regular')
    // inst2 (ids.b) preserves source font identity for its overridden textStyle, while inst1 (ids.a) keeps pure inheritance.
    expect(fontSources[ids.b]?.style).toBe('CustomBrand-Regular')
    expect(after.nodes[ids.a].instance?.overrides).toEqual({})
    expect(after.nodes[ids.label].textStyle?.variations).toBeUndefined()
    const inst2OverrideStyle = after.nodes[ids.b].instance?.overrides[labelKey]?.textStyle as
      | { fontId?: string; variations?: unknown }
      | undefined
    expect(inst2OverrideStyle?.fontId).toBe('default')
    expect(inst2OverrideStyle?.variations).toBeUndefined()
    // Hydrated inst2 child resolves its override font source via owner.
    const inst2ChildAfter = originNode(editor.state.doc, ids.b, labelKey)
    expect(sourceFonts(editor.state.doc, inst2ChildAfter).style).toBe('CustomBrand-Regular')
    assertWasmValid(after)
  })

  test('auditDocumentFonts counts missing fonts referenced by shared text styles in styleCount', () => {
    const doc = blank('Missing Style Audit')
    doc.schemaVersion = 43
    const system = (doc.designSystem = emptySystem())
    system.styles.heading = {
      name: 'Heading/Missing',
      kind: 'text',
      value: { ...defaultTextStyle(), fontId: 'default', weight: 700 },
    }
    system.styles.body = {
      name: 'Body/Missing',
      kind: 'text',
      value: { ...defaultTextStyle(), fontId: 'default', weight: 400 },
    }
    system.fontSources = {
      heading: { style: 'MissingBrandFont' },
      body: { style: 'MissingBrandFont' },
    }

    const audit = auditDocumentFonts(doc)
    expect(audit.missingCount).toBe(1)
    const missingEntry = audit.entries.find(entry => entry.status === 'missing' && entry.family === 'MissingBrandFont')
    expect(missingEntry).toMatchObject({
      family: 'MissingBrandFont',
      status: 'missing',
      layerCount: 0,
      styleCount: 2,
      weights: [400, 700],
    })
  })
})
