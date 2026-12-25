import { readFileSync } from 'node:fs'
import { zipSync, strToU8 } from 'fflate'
import { describe, expect, test } from 'vitest'
import { Editor } from '../../engine'
import {
  blank,
  defaultSizing,
  defaultTextStyle,
  node,
  validateDocument,
  type DesignDocument,
} from '../../model'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { openPlugin, pluginBundleFromZip } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'
import { handleSketchTextBaselineHostOp } from './sketch-text-baseline'

const FONT_BYTES = readFileSync(new URL('../../../public/fonts/NotoSansSC.ttf', import.meta.url))

function renderTextPixels(doc: DesignDocument): Uint8Array {
  const engine = new VectorEngine()
  try {
    engine.load_font(FONT_BYTES)
    engine.load_document(JSON.stringify(doc))
    return new Uint8Array(
      engine.render_rgba(
        JSON.stringify({
          pageId: doc.pages[0].id,
          width: 300,
          height: 200,
          view: { x: 10, y: 10, zoom: 1 },
          transparent: true,
          grid: false,
          rasterProfile: 'analytic',
        }),
      ),
    )
  } finally {
    engine.free()
  }
}

function fixedTextFixture(options?: {
  truncation?: 'none' | 'ending'
  maxLines?: number
  schemaVersion?: DesignDocument['schemaVersion']
  includeRect?: boolean
}) {
  const doc = blank('Automate Truncate Text #6485')
  if (options?.schemaVersion !== undefined) doc.schemaVersion = options.schemaVersion
  const text = node('text', 10, 10, 72, 24)
  text.text = 'This long heading overflows the fixed text frame 中文'
  text.fontSize = 16
  text.textStyle = {
    ...defaultTextStyle(),
    wrap: true,
    truncation: options?.truncation ?? 'none',
    ...(options?.maxLines !== undefined ? { maxLines: options.maxLines } : {}),
  }
  text.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  text.textRuns = [
    { start: 0, end: 4, color: '#cc2200' },
    { start: 4, end: text.text.length, color: '#112233' },
  ]
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]

  const rect = node('rectangle', 140, 10, 80, 40)
  if (options?.includeRect) {
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)
  }
  return { doc, text, rect }
}

/**
 * Mirrors Automate Sketch's four Truncate Text commands across both
 * `sketchObject` (modern JS selection) and legacy Cocoa `context.selection`.
 */
function buildAutomateTruncateBundle(style: 'modern-direct' | 'modern-mutableCopy' | 'legacy-mutableCopy') {
  const modeBody = (modeExpr: string) => {
    if (style === 'modern-direct') {
      return `
        var sketch = require('sketch');
        var document = sketch.getSelectedDocument();
        document.selectedLayers.layers.forEach(function (layer) {
          if (layer.type !== 'Text') return;
          var msLayer = layer.sketchObject;
          var paragraphStyle = msLayer.paragraphStyle();
          paragraphStyle.setLineBreakMode(${modeExpr});
          paragraphStyle.setAllowsDefaultTighteningForTruncation(false);
          paragraphStyle.setTighteningFactorForTruncation(0);
          msLayer.addAttribute_value(NSParagraphStyleAttributeName, paragraphStyle);
        });
      `
    }
    if (style === 'modern-mutableCopy') {
      return `
        var sketch = require('sketch');
        var document = sketch.getSelectedDocument();
        document.selectedLayers.layers.forEach(function (layer) {
          if (layer.type !== 'Text') return;
          var msLayer = layer.sketchObject;
          var orig = msLayer.paragraphStyle();
          var beforeMode = orig.lineBreakMode();
          var paragraphStyle = orig.mutableCopy();
          paragraphStyle.setLineBreakMode(${modeExpr});
          if (orig.lineBreakMode() !== beforeMode) throw new Error('mutableCopy mutated original');
          msLayer.addAttribute_value(NSParagraphStyleAttributeName, paragraphStyle);
        });
      `
    }
    return `
      var selection = context.selection;
      for (var i = 0; i < selection.count(); i++) {
        var msLayer = selection.objectAtIndex(i);
        if (!msLayer.isKindOfClass(MSTextLayer)) continue;
        var paragraphStyle = msLayer.paragraphStyle().mutableCopy();
        paragraphStyle.setLineBreakMode(${modeExpr});
        msLayer.addAttribute_value(NSParagraphStyleAttributeName, paragraphStyle);
      }
    `
  }

  const manifest = {
    name: 'Automate Truncate Text Compat',
    identifier: `qa.automate.truncate.${style}`,
    version: '96.3.20230530',
    commands: [
      { identifier: 'truncate_text_not', name: 'Not Truncate Text', script: 'truncate.js', handler: 'truncateTextNot' },
      { identifier: 'truncate_text_at_end', name: 'Truncate Text at End', script: 'truncate.js', handler: 'truncateTextAtEnd' },
      { identifier: 'truncate_text_at_start', name: 'Truncate Text at Start', script: 'truncate.js', handler: 'truncateTextAtStart' },
      { identifier: 'truncate_text_at_middle', name: 'Truncate Text at Middle', script: 'truncate.js', handler: 'truncateTextAtMiddle' },
    ],
  }
  const script = `
    function truncateTextNot(context) { ${modeBody('NSLineBreakByWordWrapping')} }
    function truncateTextAtEnd(context) { ${modeBody('NSLineBreakByTruncatingTail')} }
    function truncateTextAtStart(context) { ${modeBody('NSLineBreakByTruncatingHead')} }
    function truncateTextAtMiddle(context) { ${modeBody('NSLineBreakByTruncatingMiddle')} }
  `
  return {
    manifest,
    script,
    directoryBundle: () => buildSketchPluginBundle(manifest, new Map([['truncate.js', script]])),
    zipBundle: () => {
      const archive = zipSync({
        'automate-truncate.sketchplugin/Contents/Sketch/manifest.json': strToU8(JSON.stringify(manifest)),
        'automate-truncate.sketchplugin/Contents/Sketch/truncate.js': strToU8(script),
      })
      return pluginBundleFromZip(archive)
    },
  }
}

function singleScriptBundle(id: string, body: string) {
  return buildSketchPluginBundle(
    {
      name: 'Paragraph Style Probe',
      identifier: id,
      commands: [{ identifier: 'run', name: 'Run', script: 'run.js', handler: 'onRun' }],
    },
    new Map([['run.js', `function onRun(context) { ${body} }`]]),
  )
}

describe('Issue #6485 Sketch Automate Truncate Text compatibility', () => {
  for (const style of ['modern-direct', 'modern-mutableCopy', 'legacy-mutableCopy'] as const) {
    for (const route of ['directory', 'zip'] as const) {
      test(`truncate_text_at_end and truncate_text_not round-trip through WASM validateDocument, FD binary, CPU pixels, and undo/redo (${style}, ${route})`, async () => {
        // Start below schemaVersion 37 (schema 4 for textRuns/sizing) to verify schema-37 promotion.
        const fixture = fixedTextFixture({ truncation: 'none', schemaVersion: 4, includeRect: true })
        expect(fixture.doc.schemaVersion).toBe(4)
        const editor = new Editor(fixture.doc)
        editor.select([fixture.text.id, fixture.rect.id])
        const initialFd = encodeDocumentBinary(editor.authoredDocument)
        const initialPx = renderTextPixels(editor.authoredDocument)
        const rectSnapshot = structuredClone(editor.authoredDocument.nodes[fixture.rect.id])
        const textSnapshot = structuredClone(editor.authoredDocument.nodes[fixture.text.id])

        const spec = buildAutomateTruncateBundle(style)
        const bundle = route === 'zip' ? await spec.zipBundle() : spec.directoryBundle()
        try {
          const endRun = await openPlugin(editor, bundle, { command: 'truncate_text_at_end' })
          endRun.close()

          const endingDoc = editor.authoredDocument
          const endingNode = endingDoc.nodes[fixture.text.id]
          expect(endingDoc.schemaVersion).toBeGreaterThanOrEqual(37)
          expect(endingNode.textStyle?.truncation).toBe('ending')
          expect(endingNode.text).toBe(textSnapshot.text)
          expect(endingNode.textRuns).toEqual(textSnapshot.textRuns)
          expect(endingNode.transform).toEqual(textSnapshot.transform)
          expect([endingNode.width, endingNode.height]).toEqual([textSnapshot.width, textSnapshot.height])
          expect(endingDoc.nodes[fixture.rect.id]).toEqual(rectSnapshot)

          const endingFd = encodeDocumentBinary(endingDoc)
          const endingPx = renderTextPixels(endingDoc)
          expect(endingPx).not.toEqual(initialPx)
          const reloadedEnding = validateDocument(decodeDocumentBinary(endingFd))
          expect(reloadedEnding.nodes[fixture.text.id].textStyle?.truncation).toBe('ending')
          expect(renderTextPixels(reloadedEnding)).toEqual(endingPx)

          // Clear back to no truncation via truncate_text_not.
          const noneRun = await openPlugin(editor, bundle, { command: 'truncate_text_not' })
          noneRun.close()

          const clearedDoc = editor.authoredDocument
          const clearedNode = clearedDoc.nodes[fixture.text.id]
          expect(clearedNode.textStyle?.truncation).toBe('none')
          expect(clearedNode.textStyle?.maxLines).toBeUndefined()
          expect(clearedNode.textRuns).toEqual(textSnapshot.textRuns)
          expect(clearedDoc.nodes[fixture.rect.id]).toEqual(rectSnapshot)

          const clearedFd = encodeDocumentBinary(clearedDoc)
          const reloadedCleared = validateDocument(decodeDocumentBinary(clearedFd))
          expect(reloadedCleared.nodes[fixture.text.id].textStyle?.truncation).toBe('none')
          expect(renderTextPixels(reloadedCleared)).toEqual(initialPx)

          // Undo/redo across both edits preserves exact FD bytes.
          expect(editor.undo()).toMatchObject({ status: 'committed' })
          expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(endingFd)
          expect(editor.undo()).toMatchObject({ status: 'committed' })
          expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(initialFd)
          expect(editor.redo()).toMatchObject({ status: 'committed' })
          expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(endingFd)
          expect(editor.redo()).toMatchObject({ status: 'committed' })
          expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(clearedFd)
        } finally {
          editor.dispose()
        }
      })
    }
  }

  for (const modeSpec of [
    { label: 'NSLineBreakByWordWrapping (0)', expr: 'NSLineBreakByWordWrapping', expected: 0 },
    { label: 'NSLineBreakByCharWrapping (1)', expr: 'NSLineBreakByCharWrapping', expected: 1 },
    { label: 'NSLineBreakByClipping (2)', expr: 'NSLineBreakByClipping', expected: 2 },
    { label: 'null', expr: 'null', expected: 0 },
  ]) {
    test(`setLineBreakMode(${modeSpec.label}) clears ending truncation and maxLines to none`, async () => {
      const { doc, text } = fixedTextFixture({ truncation: 'ending', maxLines: 1, schemaVersion: 43 })
      const editor = new Editor(doc)
      editor.select([text.id])
      const beforeFd = encodeDocumentBinary(editor.authoredDocument)
      const beforePx = renderTextPixels(editor.authoredDocument)
      try {
        const bundle = singleScriptBundle(
          `qa.para.clear.${modeSpec.expected}`,
          `
            var msLayer = context.selection[0];
            var p = msLayer.paragraphStyle().mutableCopy();
            if (p.lineBreakMode() !== NSLineBreakByTruncatingTail) throw new Error('expected initial tail mode');
            p.setLineBreakMode(${modeSpec.expr});
            if (p.lineBreakMode() !== ${modeSpec.expected}) throw new Error('expected staged mode ' + ${modeSpec.expected});
            msLayer.addAttribute_value(NSParagraphStyleAttributeName, p);
            if (msLayer.paragraphStyle().lineBreakMode() !== NSLineBreakByWordWrapping) throw new Error('expected none mode after apply');
          `,
        )
        const run = await openPlugin(editor, bundle)
        run.close()

        const afterNode = editor.authoredDocument.nodes[text.id]
        expect(afterNode.textStyle?.truncation).toBe('none')
        expect(afterNode.textStyle?.maxLines).toBeUndefined()
        const afterFd = encodeDocumentBinary(editor.authoredDocument)
        expect(renderTextPixels(validateDocument(decodeDocumentBinary(afterFd)))).not.toEqual(beforePx)

        editor.undo()
        expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
        editor.redo()
        expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(afterFd)
      } finally {
        editor.dispose()
      }
    })
  }

  test('supports NSMutableParagraphStyle, NSParagraphStyle.defaultParagraphStyle().mutableCopy(), setParagraphStyle, attributeForKey, and full-range addAttribute_value_forRange', async () => {
    const { doc, text } = fixedTextFixture({ truncation: 'none', schemaVersion: 43 })
    const editor = new Editor(doc)
    editor.select([text.id])
    const initialFd = encodeDocumentBinary(editor.authoredDocument)
    try {
      // 1. NSMutableParagraphStyle.alloc().init() + addAttribute_value_forRange full range -> ending
      const r1 = await openPlugin(
        editor,
        singleScriptBundle(
          'qa.para.alloc.range',
          `
            var msLayer = require('sketch').getSelectedDocument().selectedLayers.layers[0].sketchObject;
            var p = NSMutableParagraphStyle.alloc().init();
            if (!p.isKindOfClass(NSMutableParagraphStyle) || !p.isKindOfClass(NSParagraphStyle)) throw new Error('class mismatch');
            p.setLineBreakMode(NSLineBreakByTruncatingTail);
            msLayer.addAttribute_value_forRange(NSParagraphStyleAttributeName, p, NSMakeRange(0, msLayer.attributeForKey(NSParagraphStyleAttributeName) ? context.selection[0].stringValue().length : 0));
            if (msLayer.attributeForKey(NSParagraphStyleAttributeName).lineBreakMode() !== 4) throw new Error('expected ending after range apply');
          `,
        ),
      )
      r1.close()
      expect(editor.authoredDocument.nodes[text.id].textStyle?.truncation).toBe('ending')

      // 2. NSParagraphStyle.defaultParagraphStyle().mutableCopy() + setParagraphStyle -> none
      const r2 = await openPlugin(
        editor,
        singleScriptBundle(
          'qa.para.default.set',
          `
            var msLayer = context.selection[0];
            var p = NSParagraphStyle.defaultParagraphStyle().mutableCopy();
            p.setLineBreakMode(NSLineBreakByClipping);
            msLayer.setParagraphStyle(p);
          `,
        ),
      )
      r2.close()
      expect(editor.authoredDocument.nodes[text.id].textStyle?.truncation).toBe('none')

      // 3. NSMutableParagraphStyle.new() + literal 'NSParagraphStyleAttributeName' -> ending
      const r3 = await openPlugin(
        editor,
        singleScriptBundle(
          'qa.para.new.alias',
          `
            var msLayer = context.selection[0];
            var p = NSMutableParagraphStyle.new();
            p.setLineBreakMode(4);
            msLayer.addAttribute_value('NSParagraphStyleAttributeName', p);
          `,
        ),
      )
      r3.close()
      expect(editor.authoredDocument.nodes[text.id].textStyle?.truncation).toBe('ending')

      editor.undo()
      editor.undo()
      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(initialFd)
    } finally {
      editor.dispose()
    }
  })

  for (const style of ['modern-direct', 'modern-mutableCopy', 'legacy-mutableCopy'] as const) {
    for (const command of ['truncate_text_at_start', 'truncate_text_at_middle'] as const) {
      for (const initial of ['none', 'ending'] as const) {
        test(`${command} fails closed without degrading to ending (${style}, initial=${initial})`, async () => {
          const { doc, text } = fixedTextFixture({ truncation: initial, schemaVersion: 43 })
          const editor = new Editor(doc)
          editor.select([text.id])
          const beforeFd = encodeDocumentBinary(editor.authoredDocument)
          const bundle = buildAutomateTruncateBundle(style).directoryBundle()
          try {
            await expect(openPlugin(editor, bundle, { command })).rejects.toMatchObject({
              name: 'PluginApiError',
              code: 'unsupported_api',
              message: command === 'truncate_text_at_start'
                ? /NSLineBreakByTruncatingHead/
                : /NSLineBreakByTruncatingMiddle/,
            })
            expect(editor.authoredDocument.nodes[text.id].textStyle?.truncation).toBe(initial)
            expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
            expect(editor.canUndo).toBe(false)
          } finally {
            editor.dispose()
          }
        })
      }
    }
  }

  test('catching head/middle error does not silently degrade state to ending, and multi-layer failure rolls back atomically', async () => {
    const { doc, text } = fixedTextFixture({ truncation: 'none', schemaVersion: 43 })
    const second = node('text', 10, 60, 72, 24)
    second.text = 'Second text layer overflows'
    second.fontSize = 16
    second.textStyle = { ...defaultTextStyle(), wrap: true, truncation: 'none' }
    second.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    doc.nodes[second.id] = second
    doc.pages[0].children.push(second.id)

    const editor = new Editor(doc)
    editor.select([text.id, second.id])
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)
    try {
      // Guest catches setLineBreakMode(3) and still applies p: must stay 'none', never 'ending'.
      const caughtRun = await openPlugin(
        editor,
        singleScriptBundle(
          'qa.para.caught.head',
          `
            var msLayer = context.selection[0];
            var p = msLayer.paragraphStyle().mutableCopy();
            var sawError = false;
            try { p.setLineBreakMode(NSLineBreakByTruncatingHead); } catch (err) { sawError = true; }
            if (!sawError) throw new Error('expected head truncation error');
            msLayer.addAttribute_value(NSParagraphStyleAttributeName, p);
          `,
        ),
      )
      caughtRun.close()
      expect(editor.authoredDocument.nodes[text.id].textStyle?.truncation).toBe('none')
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)

      // Multi-layer turn: first layer mutated to ending, second layer requests middle -> atomic rollback!
      await expect(
        openPlugin(
          editor,
          singleScriptBundle(
            'qa.para.atomic.rollback',
            `
              var first = context.selection[0];
              var p1 = first.paragraphStyle().mutableCopy();
              p1.setLineBreakMode(NSLineBreakByTruncatingTail);
              first.addAttribute_value(NSParagraphStyleAttributeName, p1);

              var second = context.selection[1];
              var p2 = second.paragraphStyle().mutableCopy();
              p2.setLineBreakMode(NSLineBreakByTruncatingMiddle);
              second.addAttribute_value(NSParagraphStyleAttributeName, p2);
            `,
          ),
        ),
      ).rejects.toMatchObject({ code: 'unsupported_api' })
      expect(editor.authoredDocument.nodes[text.id].textStyle?.truncation).toBe('none')
      expect(editor.authoredDocument.nodes[second.id].textStyle?.truncation).toBe('none')
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
      expect(editor.canUndo).toBe(false)
    } finally {
      editor.dispose()
    }
  })

  for (const style of ['modern-direct', 'modern-mutableCopy', 'legacy-mutableCopy'] as const) {
    test(`rectangle control selection is a clean valid no-op across all 4 commands (${style})`, async () => {
      const doc = blank('Rectangle control #6485')
      const rect = node('rectangle', 10, 10, 120, 60)
      doc.nodes[rect.id] = rect
      doc.pages[0].children = [rect.id]
      const editor = new Editor(doc)
      editor.select([rect.id])
      const beforeFd = encodeDocumentBinary(editor.authoredDocument)
      const bundle = buildAutomateTruncateBundle(style).directoryBundle()
      try {
        for (const command of [
          'truncate_text_not',
          'truncate_text_at_end',
          'truncate_text_at_start',
          'truncate_text_at_middle',
        ] as const) {
          const run = await openPlugin(editor, bundle, { command })
          run.close()
          expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
          expect(editor.canUndo).toBe(false)
        }

        // Verify non-text layers do not falsely expose MSTextLayer-only paragraphStyle methods.
        const probe = await openPlugin(
          editor,
          singleScriptBundle(
            'qa.para.rect.surface',
            `
              var legacyRect = context.selection[0];
              var modernRect = require('sketch').getSelectedDocument().selectedLayers.layers[0].sketchObject;
              for (var k of ['paragraphStyle', 'setParagraphStyle', 'addAttribute_value', 'attributeForKey']) {
                if (typeof legacyRect[k] === 'function') throw new Error('legacy rect exposed ' + k);
                if (typeof modernRect[k] === 'function') throw new Error('modern rect exposed ' + k);
              }
            `,
          ),
        )
        probe.close()
        expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
      } finally {
        editor.dispose()
      }
    })
  }

  test('fails closed on forged objects, cross-layer paragraphStyle reuse, immutable defaultParagraphStyle, partial ranges, and locked text', async () => {
    const { doc, text } = fixedTextFixture({ truncation: 'none', schemaVersion: 43 })
    const other = node('text', 10, 60, 72, 24)
    other.text = 'Other text'
    other.textStyle = { ...defaultTextStyle(), wrap: true, truncation: 'none' }
    const locked = node('text', 10, 110, 72, 24)
    locked.text = 'Locked text'
    locked.locked = true
    locked.textStyle = { ...defaultTextStyle(), wrap: true, truncation: 'none' }
    doc.nodes[other.id] = other
    doc.nodes[locked.id] = locked
    doc.pages[0].children.push(other.id, locked.id)

    const editor = new Editor(doc)
    editor.select([text.id, other.id, locked.id])
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)
    try {
      // Forged plain object
      await expect(
        openPlugin(
          editor,
          singleScriptBundle(
            'qa.para.forged',
            `context.selection[0].addAttribute_value(NSParagraphStyleAttributeName, { lineBreakMode: 4 });`,
          ),
        ),
      ).rejects.toMatchObject({ code: 'invalid_value' })

      // Cross-layer reuse of layer-bound paragraphStyle
      await expect(
        openPlugin(
          editor,
          singleScriptBundle(
            'qa.para.cross',
            `
              var p = context.selection[0].paragraphStyle().mutableCopy();
              p.setLineBreakMode(NSLineBreakByTruncatingTail);
              context.selection[1].addAttribute_value(NSParagraphStyleAttributeName, p);
            `,
          ),
        ),
      ).rejects.toMatchObject({ code: 'invalid_value' })

      // Mutating immutable NSParagraphStyle.defaultParagraphStyle() directly
      await expect(
        openPlugin(
          editor,
          singleScriptBundle(
            'qa.para.immutable',
            `NSParagraphStyle.defaultParagraphStyle().setLineBreakMode(NSLineBreakByTruncatingTail);`,
          ),
        ),
      ).rejects.toMatchObject({ code: 'unsupported_api' })

      // Partial sub-range NSParagraphStyleAttributeName fails closed
      await expect(
        openPlugin(
          editor,
          singleScriptBundle(
            'qa.para.partial.range',
            `
              var t = context.selection[0];
              var p = t.paragraphStyle().mutableCopy();
              p.setLineBreakMode(NSLineBreakByTruncatingTail);
              t.addAttribute_value_forRange(NSParagraphStyleAttributeName, p, NSMakeRange(0, 4));
            `,
          ),
        ),
      ).rejects.toMatchObject({ code: 'unsupported_api' })

      // Locked text fails closed even on same-mode (no-op) write
      await expect(
        openPlugin(
          editor,
          singleScriptBundle(
            'qa.para.locked.same',
            `
              var t = context.selection[2];
              var p = t.paragraphStyle().mutableCopy();
              p.setLineBreakMode(NSLineBreakByWordWrapping);
              t.addAttribute_value(NSParagraphStyleAttributeName, p);
            `,
          ),
        ),
      ).rejects.toMatchObject({ code: 'locked_node' })

      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
      expect(editor.canUndo).toBe(false)
    } finally {
      editor.dispose()
    }
  })

  test('host op fails closed on head/middle modes, non-text, vertical text, locked text, and non-Sketch sessions', () => {
    const { doc, text, rect } = fixedTextFixture({ truncation: 'none', schemaVersion: 43, includeRect: true })
    const vertical = node('text', 10, 90, 40, 100)
    vertical.text = '纵向文字'
    vertical.textStyle = { ...defaultTextStyle(), writingMode: 'vertical' }
    doc.nodes[vertical.id] = vertical
    doc.pages[0].children.push(vertical.id)

    let mutated = false
    const ctx = (sketchCompatibility = true) => ({
      sketchCompatibility,
      stagedDocument: () => doc,
      requireDesignWrite: () => {},
      ensureRoom: () => {},
      queueTextResult: () => { mutated = true },
      updateNode: () => { mutated = true },
    })

    for (const badMode of ['head', 3, 'middle', 5, 'start', 99] as const) {
      expect(() =>
        handleSketchTextBaselineHostOp('sketchSetParagraphTruncation', { id: text.id, mode: badMode }, ctx()),
      ).toThrow(/only none and ending truncation|Only no truncation and truncation at end/i)
    }
    expect(() =>
      handleSketchTextBaselineHostOp('sketchParagraphTruncation', { id: rect.id }, ctx()),
    ).toThrow(/requires a text layer/)
    expect(() =>
      handleSketchTextBaselineHostOp('sketchSetParagraphTruncation', { id: vertical.id, mode: 'ending' }, ctx()),
    ).toThrow(/horizontal non-path text/)
    expect(() =>
      handleSketchTextBaselineHostOp('sketchSetParagraphTruncation', { id: text.id, mode: 'ending' }, ctx(false)),
    ).toThrow(/Sketch plugin adapter/)
    expect(mutated).toBe(false)
  })
})
