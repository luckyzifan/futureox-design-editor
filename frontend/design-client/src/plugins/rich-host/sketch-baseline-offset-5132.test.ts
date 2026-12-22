import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, defaultTextStyle, node, paint, validateDocument, type DesignDocument, type DesignNode } from '../../model'
import { buildSketchPluginBundle, openPlugin } from './index'

const FONT_BYTES = readFileSync(new URL('../../../public/fonts/NotoSansSC.ttf', import.meta.url))

const editors: Editor[] = []
function trackEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeTextNode(text: string, x: number, y: number, extra?: Partial<DesignNode>): DesignNode {
  const layer = node('text', x, y, 220, 64)
  layer.text = text
  layer.fontSize = 24
  layer.fills = [paint('#111111')]
  layer.textStyle = { ...defaultTextStyle(), wrap: false }
  if (extra) Object.assign(layer, extra)
  return layer
}

function renderAndMeasureInkCentroidY(doc: DesignDocument): { pixels: Uint8Array; centroidY: number; inkPixels: number } {
  const engine = new VectorEngine()
  try {
    engine.load_font(FONT_BYTES)
    engine.load_document(JSON.stringify(doc))
    const pixels = engine.render_rgba(JSON.stringify({
      pageId: doc.pages[0].id,
      width: 240,
      height: 120,
      transparent: true,
      grid: false,
      rasterProfile: 'analytic',
      view: { zoom: 1, x: 0, y: 0 },
    }))
    let sumY = 0
    let sumAlpha = 0
    let inkPixels = 0
    for (let y = 0; y < 120; y++) {
      for (let x = 0; x < 240; x++) {
        const alpha = pixels[(y * 240 + x) * 4 + 3]
        if (alpha > 0) {
          sumY += y * alpha
          sumAlpha += alpha
          inkPixels += 1
        }
      }
    }
    return { pixels, centroidY: sumAlpha > 0 ? sumY / sumAlpha : -1, inkPixels }
  } finally {
    engine.free()
  }
}

function layoutGlyphs(layer: DesignNode): { lines: { baselineOffset: number }[]; glyphs: { cluster: number; y: number }[] } {
  const engine = new VectorEngine()
  try {
    engine.load_font(FONT_BYTES)
    return JSON.parse(engine.text_layout(JSON.stringify(layer))) as {
      lines: { baselineOffset: number }[]
      glyphs: { cluster: number; y: number }[]
    }
  } finally {
    engine.free()
  }
}

// Mirrors Sketch Baseline Offsetter 0.2.1 Raise / Lower / Use Default commands
// using NSBaselineOffsetAttributeName, sketchObject.styleAttributes(),
// addAttribute_value_forRange, and NSMakeRange.
const BASELINE_OFFSETTER_SCRIPT = `
const sketch = require('sketch');

function applyStep(delta, reset) {
  const doc = sketch.getSelectedDocument();
  const selected = doc.selectedLayers.layers;
  const textLayers = selected.filter(function (layer) { return layer.type === 'Text'; });
  for (let i = 0; i < textLayers.length; i++) {
    const layer = textLayers[i];
    const obj = layer.sketchObject;
    const attrs = obj.styleAttributes();
    const rawCurrent = attrs[NSBaselineOffsetAttributeName];
    const fromKey = attrs.objectForKey(NSBaselineOffsetAttributeName);
    if ((rawCurrent || 0) !== (fromKey || 0)) {
      throw new Error('styleAttributes bracket and objectForKey mismatch');
    }
    const current = Number(rawCurrent || 0);
    const next = reset ? 0 : current + delta;
    const range = NSMakeRange(0, obj.stringValue().length);
    obj.setIsEditingText(true);
    obj.addAttribute_value_forRange(
      NSBaselineOffsetAttributeName,
      NSNumber.numberWithFloat(next),
      range
    );
    obj.setIsEditingText(false);
    obj.adjustFrameToFit();
  }
}

function raiseBaseline() { applyStep(8, false); }
function lowerBaseline() { applyStep(-8, false); }
function useDefaultBaseline() { applyStep(0, true); }
`

const BASELINE_OFFSETTER_BUNDLE = buildSketchPluginBundle(
  {
    identifier: 'com.ozgurgunes.sketch.baseline-offsetter.test',
    name: 'Baseline Offsetter Test',
    commands: [
      { identifier: 'raise', name: 'Raise', script: 'offsetter.js', handler: 'raiseBaseline' },
      { identifier: 'lower', name: 'Lower', script: 'offsetter.js', handler: 'lowerBaseline' },
      { identifier: 'default', name: 'Use Default', script: 'offsetter.js', handler: 'useDefaultBaseline' },
    ],
  },
  new Map([['offsetter.js', BASELINE_OFFSETTER_SCRIPT]]),
)

describe('Sketch Baseline Offsetter (#5132)', () => {
  it('raises, lowers, and resets baseline offset across multiple layers with cold FD, real CPU pixels, and single-step undo/redo', async () => {
    const doc = blank('Baseline offsetter multi-layer')
    doc.schemaVersion = 4
    const primary = makeTextNode('Hg', 20, 40)
    const secondary = makeTextNode('Ab', 110, 40)
    secondary.textRuns = [{ start: 0, end: 1, weight: 700, color: '#cc2200' }]
    const untouchedText = makeTextNode('Keep', 20, 80)
    const rect = node('rectangle', 180, 40, 24, 24)
    doc.nodes = {
      [primary.id]: primary,
      [secondary.id]: secondary,
      [untouchedText.id]: untouchedText,
      [rect.id]: rect,
    }
    doc.pages[0].children = [primary.id, secondary.id, untouchedText.id, rect.id]

    const editor = trackEditor(doc)
    editor.select([primary.id, secondary.id, rect.id])

    const initialBinary = encodeDocumentBinary(editor.authoredDocument)
    const baselineRender = renderAndMeasureInkCentroidY(editor.authoredDocument)
    expect(baselineRender.inkPixels).toBeGreaterThan(20)

    // 1. Raise (+8pt) across both selected text layers (rectangle + unselected text untouched)
    const raiseRun = await openPlugin(editor, BASELINE_OFFSETTER_BUNDLE, { command: 'raise' })
    raiseRun.close()

    const raisedDoc = editor.authoredDocument
    validateDocument(raisedDoc)
    expect(raisedDoc.schemaVersion).toBe(43)
    expect(raisedDoc.nodes[primary.id].textStyle?.baselineOffset).toBe(8)
    expect(raisedDoc.nodes[secondary.id].textStyle?.baselineOffset).toBe(8)
    // Mixed formatting on secondary text layer is preserved!
    expect(raisedDoc.nodes[secondary.id].textRuns).toEqual([{ start: 0, end: 1, weight: 700, color: '#cc2200' }])
    expect(raisedDoc.nodes[rect.id]).toEqual(rect)
    expect(raisedDoc.nodes[untouchedText.id]).toEqual(untouchedText)

    // Cold .fd binary roundtrip preserves schema 43 and baselineOffset
    const raisedBinary = encodeDocumentBinary(raisedDoc)
    const raisedCold = decodeDocumentBinary(raisedBinary) as DesignDocument
    validateDocument(raisedCold)
    expect(raisedCold.schemaVersion).toBe(43)
    expect(raisedCold.nodes[primary.id].textStyle?.baselineOffset).toBe(8)
    expect(raisedCold.nodes[secondary.id].textStyle?.baselineOffset).toBe(8)

    // Real CPU pixel verification: positive baselineOffset shifts ink UP (smaller Y)
    const raisedRender = renderAndMeasureInkCentroidY(raisedCold)
    expect(raisedRender.inkPixels).toBeGreaterThan(20)
    expect(raisedRender.centroidY).toBeLessThan(baselineRender.centroidY - 2)
    expect(Buffer.compare(Buffer.from(raisedRender.pixels), Buffer.from(baselineRender.pixels))).not.toBe(0)

    // Single-step undo/redo reverts and replays BOTH text layers atomically
    expect(editor.canUndo).toBe(true)
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(initialBinary)
    expect(editor.canUndo).toBe(false)
    editor.redo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(raisedBinary)

    // 2. Lower twice (+8 -> 0 -> -8pt): ink shifts strictly DOWN (larger Y) relative to baseline
    const lower1 = await openPlugin(editor, BASELINE_OFFSETTER_BUNDLE, { command: 'lower' })
    lower1.close()
    expect(editor.authoredDocument.nodes[primary.id].textStyle?.baselineOffset).toBeUndefined()

    const lower2 = await openPlugin(editor, BASELINE_OFFSETTER_BUNDLE, { command: 'lower' })
    lower2.close()
    const loweredCold = decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)) as DesignDocument
    expect(loweredCold.nodes[primary.id].textStyle?.baselineOffset).toBe(-8)
    expect(loweredCold.nodes[secondary.id].textStyle?.baselineOffset).toBe(-8)
    const loweredRender = renderAndMeasureInkCentroidY(loweredCold)
    expect(loweredRender.centroidY).toBeGreaterThan(baselineRender.centroidY + 2)

    // 3. Use Default resets baselineOffset back to 0 and restores exact baseline pixels
    const resetRun = await openPlugin(editor, BASELINE_OFFSETTER_BUNDLE, { command: 'default' })
    resetRun.close()
    const resetCold = decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)) as DesignDocument
    expect(resetCold.nodes[primary.id].textStyle?.baselineOffset).toBeUndefined()
    expect(resetCold.nodes[secondary.id].textStyle?.baselineOffset).toBeUndefined()
    const resetRender = renderAndMeasureInkCentroidY(resetCold)
    expect(Buffer.compare(Buffer.from(resetRender.pixels), Buffer.from(baselineRender.pixels))).toBe(0)

    // Idempotent Use Default produces no extra version bump or undo step
    const versionBeforeIdempotent = editor.state.version
    const resetAgain = await openPlugin(editor, BASELINE_OFFSETTER_BUNDLE, { command: 'default' })
    resetAgain.close()
    expect(editor.state.version).toBe(versionBeforeIdempotent)
  }, 30_000)

  it('supports UTF-16 surrogate-pair sub-ranges, mixed runs, legacy context.selection, and NSAttributedString without altering line metrics', async () => {
    const doc = blank('UTF-16 mixed baseline runs')
    const layer = makeTextNode('A😀B', 20, 44)
    layer.textStyle = { ...defaultTextStyle(), wrap: false, italic: true }
    // Preserve explicit italic: false override and color run across baseline edits
    layer.textRuns = [
      { start: 0, end: 1, color: '#2255aa' },
      { start: 1, end: 3, italic: false, weight: 700 },
    ]
    doc.nodes[layer.id] = layer
    doc.pages[0].children = [layer.id]

    const baselineLayout = layoutGlyphs(layer)
    const baselineLineMetric = baselineLayout.lines[0].baselineOffset

    const editor = trackEditor(doc)
    editor.select([layer.id])

    const observed: unknown[] = []
    const bundle = buildSketchPluginBundle(
      {
        identifier: 'qa.sketch.baseline-utf16',
        commands: [{ identifier: 'run', name: 'Run', script: 'code.js' }],
      },
      new Map([['code.js', `
        function onRun(context) {
          const legacyText = context.selection.firstObject();
          const attr = legacyText.attributedStringValue().mutableCopy();
          // UTF-16: 'A' is [0,1), '😀' is [1,3), 'B' is [3,4)
          attr.addAttribute_value_forRange(NSBaselineOffsetAttributeName, 6, NSMakeRange(1, 2));
          attr.addAttribute_value_forRange(NSBaselineOffsetAttributeName, -4, NSMakeRange(3, 1));
          legacyText.setAttributedStringValue(attr);

          const refreshed = legacyText.attributedStringValue();
          const rangeA = { location: 0, length: 0 };
          const rangeEmoji = { location: 0, length: 0 };
          const rangeB = { location: 0, length: 0 };
          const offA = refreshed.attribute_atIndex_effectiveRange(NSBaselineOffsetAttributeName, 0, rangeA);
          const offEmoji = refreshed.attribute_atIndex_effectiveRange(NSBaselineOffsetAttributeName, 1, rangeEmoji);
          const offB = refreshed.attribute_atIndex_effectiveRange(NSBaselineOffsetAttributeName, 3, rangeB);
          figma.ui.postMessage({
            len: refreshed.length(),
            offA, rangeA,
            offEmoji, rangeEmoji,
            offB, rangeB,
          });
        }
      `]]),
    )

    const run = await openPlugin(editor, bundle, { onPostMessage: msg => observed.push(msg) })
    run.close()

    expect(observed).toEqual([{
      len: 4,
      offA: null,
      rangeA: { location: 0, length: 1 },
      offEmoji: 6,
      rangeEmoji: { location: 1, length: 2 },
      offB: -4,
      rangeB: { location: 3, length: 1 },
    }])

    const cold = decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)) as DesignDocument
    validateDocument(cold)
    const saved = cold.nodes[layer.id]
    expect(saved.textStyle?.baselineOffset).toBeUndefined()
    expect(saved.textRuns).toEqual([
      { start: 0, end: 1, color: '#2255aa' },
      { start: 1, end: 3, italic: false, weight: 700, baselineOffset: 6 },
      { start: 3, end: 4, baselineOffset: -4 },
    ])

    // Layout places glyph 'B' (cluster 3) 4pt lower than 'A' (cluster 0) without
    // changing the line-box metric TextLine.baseline_offset.
    const shiftedLayout = layoutGlyphs(saved)
    expect(shiftedLayout.lines[0].baselineOffset).toBeCloseTo(baselineLineMetric, 6)
    const glyphA = shiftedLayout.glyphs.find(g => g.cluster === 0)
    const glyphB = shiftedLayout.glyphs.find(g => g.cluster === 3)
    expect(glyphA).toBeDefined()
    expect(glyphB).toBeDefined()
    if (glyphA && glyphB) {
      expect(glyphB.y - glyphA.y).toBeCloseTo(4, 6)
    }

    // removeAttribute_forRange clears only the targeted UTF-16 sub-range
    const removeBundle = buildSketchPluginBundle(
      {
        identifier: 'qa.sketch.baseline-remove',
        commands: [{ identifier: 'run', name: 'Remove', script: 'code.js' }],
      },
      new Map([['code.js', `
        function onRun(context) {
          const legacyText = context.selection.firstObject();
          legacyText.removeAttribute_forRange(NSBaselineOffsetAttributeName, NSMakeRange(3, 1));
        }
      `]]),
    )
    const removeRun = await openPlugin(editor, removeBundle)
    removeRun.close()
    expect(editor.authoredDocument.nodes[layer.id].textRuns).toEqual([
      { start: 0, end: 1, color: '#2255aa' },
      { start: 1, end: 3, italic: false, weight: 700, baselineOffset: 6 },
    ])
  }, 30_000)

  it('fails closed on headless Set dialog (NSTextField), native Cocoa/telemetry, bad ranges, bad attributes, and locked layers without mutating FD', async () => {
    const doc = blank('Fail-closed baseline security')
    const text = makeTextNode('A😀B', 20, 40)
    const locked = makeTextNode('Locked', 20, 80, { locked: true })
    doc.nodes = { [text.id]: text, [locked.id]: locked }
    doc.pages[0].children = [text.id, locked.id]

    const editor = trackEditor(doc)
    editor.select([text.id])
    const baselineBinary = encodeDocumentBinary(editor.authoredDocument)

    const cases: Array<{ name: string; select?: string[]; script: string; expectedCode?: string; expectedMessage: RegExp }> = [
      {
        name: 'headless Set dialog with NSTextField without host onPromptInput',
        script: `
          const alert = NSAlert.alloc().init();
          const field = NSTextField.alloc().initWithFrame(NSMakeRect(0, 0, 120, 24));
          field.setStringValue('5');
          alert.setAccessoryView(field);
          alert.addButtonWithTitle('OK');
          alert.addButtonWithTitle('Cancel');
          alert.runModal();
        `,
        expectedCode: 'ui_input_unavailable',
        expectedMessage: /Interactive input prompt is not available/,
      },
      {
        name: 'native Cocoa escape via NSClassFromString',
        script: `NSClassFromString('NSURLSession');`,
        expectedCode: 'unsupported_api',
        expectedMessage: /NSURLSession.*not supported/,
      },
      {
        name: 'unsupported attributed-text key',
        script: `
          const t = require('sketch').getSelectedDocument().selectedLayers.layers[0];
          t.sketchObject.addAttribute_value_forRange('NSFont', 12, NSMakeRange(0, 1));
        `,
        expectedCode: 'unsupported_api',
        expectedMessage: /NSFont.*not supported/,
      },
      {
        name: 'mid-surrogate UTF-16 range',
        script: `
          const t = require('sketch').getSelectedDocument().selectedLayers.layers[0];
          t.sketchObject.addAttribute_value_forRange(NSBaselineOffsetAttributeName, 2, NSMakeRange(1, 1));
        `,
        expectedCode: 'invalid_value',
        expectedMessage: /UTF-16 grapheme/,
      },
      {
        name: 'out-of-bounds range',
        script: `
          const t = require('sketch').getSelectedDocument().selectedLayers.layers[0];
          t.sketchObject.addAttribute_value_forRange(NSBaselineOffsetAttributeName, 2, NSMakeRange(0, 99));
        `,
        expectedCode: 'invalid_value',
        expectedMessage: /UTF-16 span/,
      },
      {
        name: 'out-of-bounds offset value',
        script: `
          const t = require('sketch').getSelectedDocument().selectedLayers.layers[0];
          t.sketchObject.addAttribute_value_forRange(NSBaselineOffsetAttributeName, 2500, NSMakeRange(0, 1));
        `,
        expectedCode: 'invalid_value',
        expectedMessage: /\[-1000, 1000\]/,
      },
      {
        name: 'locked text layer',
        select: [locked.id],
        script: `
          const t = require('sketch').getSelectedDocument().selectedLayers.layers[0];
          t.sketchObject.addAttribute_value_forRange(NSBaselineOffsetAttributeName, 2, NSMakeRange(0, 2));
        `,
        expectedCode: 'locked',
        expectedMessage: /locked/i,
      },
      {
        name: 'remote telemetry fetch denied',
        script: `
          return fetch('https://www.google-analytics.com/collect', { method: 'POST', body: 'v=1' });
        `,
        expectedMessage: /network|denied|unsupported|not allowed|fetch/i,
      },
    ]

    for (const tc of cases) {
      editor.select(tc.select ?? [text.id])
      const bundle = buildSketchPluginBundle(
        {
          identifier: 'qa.sketch.baseline-fail-closed',
          commands: [{ identifier: 'run', name: tc.name, script: 'c.js' }],
        },
        new Map([['c.js', `function onRun(context) { ${tc.script} }`]]),
      )
      let caught: unknown
      try {
        const handle = await openPlugin(editor, bundle)
        handle.close()
      } catch (err) {
        caught = err
      }
      expect(caught, tc.name).toBeInstanceOf(Error)
      if (tc.expectedCode) {
        expect((caught as { code?: unknown }).code, tc.name).toBe(tc.expectedCode)
      }
      expect((caught as Error).message, tc.name).toMatch(tc.expectedMessage)
      expect(encodeDocumentBinary(editor.authoredDocument), tc.name).toEqual(baselineBinary)
      expect(editor.canUndo, tc.name).toBe(false)
    }
  }, 30_000)
})
