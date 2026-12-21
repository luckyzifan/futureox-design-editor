import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, uid, validateDocument, type DesignDocument } from '../../model'
import {
  buildSketchPluginBundle,
  openPlugin,
  parsePluginManifest,
  pluginBundleFromFiles,
  pluginBundleFromZip,
  type PluginBundle,
  type PluginFile,
  type PluginPromptRequest,
  type PluginPromptResult,
} from './index'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function folderFiles(entries: Record<string, Uint8Array>): PluginFile[] {
  return Object.entries(entries).map(([name, bytes]) => ({
    name,
    webkitRelativePath: name,
    size: bytes.byteLength,
    text: async () => new TextDecoder().decode(bytes),
    arrayBuffer: async () => bytes.slice().buffer,
  }))
}

async function packSketchPlugin(
  entries: Record<string, Uint8Array>,
  packaging: 'zip' | 'folder',
): Promise<PluginBundle> {
  return packaging === 'zip'
    ? pluginBundleFromZip(zipSync(entries))
    : pluginBundleFromFiles(folderFiles(entries))
}

function roundtrip(doc: DesignDocument): DesignDocument {
  return validateDocument(decodeDocumentBinary(encodeDocumentBinary(doc)))
}

// Mirrors Custom Zoom 1.1.1's compiled skpm command structure:
// - __skpm_run invokes the default export without returning a Promise
// - UI.getInputFromUser writes to an outer variable
// - zoom application via context.document.canvasView().zoomValue runs AFTER UI.getInputFromUser
const CUSTOM_ZOOM_SCRIPT = `
var globalThis = this;
function __skpm_run(key, context) {
  globalThis.context = context;
  var sketch = require('sketch');
  var run = function () {
    var doc = sketch.getSelectedDocument();
    var selectedLayers = doc.selectedLayers;
    var selectedCount = selectedLayers.length;
    var zoomLevel = 1.0;

    sketch.UI.getInputFromUser(
      'Zoom Level',
      {
        description: 'Set the zoom value in percent (without the % symbol).',
        type: 'string',
        initialValue: '100',
      },
      function (err, value) {
        if (err) {
          return;
        } else {
          zoomLevel = value;
        }
      }
    );

    if (zoomLevel == '' || zoomLevel < 1) {
      sketch.UI.message('Please choose a valid zoom level.');
    } else {
      context.document.canvasView().zoomValue = zoomLevel / 100;

      if (selectedCount >= 1) {
        doc.centerOnLayer(selectedLayers.layers[0]);
      }
    }
  };
  if (key === 'default') run(context);
}
globalThis['onRun'] = __skpm_run.bind(this, 'default');
`

// Mirrors Monzo File Cleaner 1.3.0's compiled skpm commands:
// - __skpm_run invokes an async command using setTimeout(..., 0) hops (like @skpm/promise + core-js setImmediate)
//   and discards its return value
// - validators use legacy context.document.pages() and page.artboards()
// - validate-and-fix initializes MSImmutableColor.colorWithSVGString(...).newMutableCounterpart() at module load
//   and aligns artboards via parentGroup(), removeFromParent(), insertLayer_atIndex(artboard, 0),
//   and artboard.absoluteRect().rulerX / rulerY
const MONZO_VALIDATE_SCRIPT = `
var globalThis = this;
function __skpm_run(key, context) {
  globalThis.context = context;
  var UI = require('sketch/ui');
  var ALLOWED_PAGE_NAMES = ['iOS', 'Android', 'Master', 'Symbols', 'Preview'];

  function tick(fn) {
    setTimeout(fn, 0);
  }
  function getPageByName(ctx, name) {
    var pages = ctx.document.pages();
    for (var i = 0; i < pages.length; i++) {
      if (pages[i].name() == name) return pages[i];
    }
    return null;
  }
  function validateAll(ctx, onDone, onError) {
    tick(function () {
      if (getPageByName(ctx, 'iOS') && !getPageByName(ctx, 'Android')) {
        tick(function () { onError({ message: 'Missing page Android' }); });
        return;
      }
      if (getPageByName(ctx, 'Android') && !getPageByName(ctx, 'iOS')) {
        tick(function () { onError({ message: 'Missing page iOS' }); });
        return;
      }
      if (!getPageByName(ctx, 'Master') && (!getPageByName(ctx, 'iOS') || !getPageByName(ctx, 'Android'))) {
        tick(function () { onError({ message: 'Missing page Master' }); });
        return;
      }
      tick(function () {
        var pages = ctx.document.pages();
        for (var i = 0; i < pages.length; i++) {
          var name = String(pages[i].name());
          if (ALLOWED_PAGE_NAMES.indexOf(name) === -1) {
            tick(function () { onError({ message: "Invalid page name '" + name + "'" }); });
            return;
          }
        }
        tick(function () {
          var failed = null;
          ctx.document.pages().forEach(function (page) {
            if (failed) return;
            var artboards = page.artboards();
            var byName = {};
            var flowStart = false;
            artboards.forEach(function (artboard) {
              if (failed) return;
              var name = String(artboard.name());
              if (name.match(/[0]{2}$/)) flowStart = true;
              if (byName[name]) {
                failed = { message: "Duplicate artboard name '" + name + "'" };
                return;
              }
              byName[name] = name;
              if (!name.match(/^\\d{3,4}(\\.[A-Z]{1,2})?/)) {
                failed = { message: "Invalid artboard name '" + name + "'" };
              }
            });
            if (!failed && !flowStart) {
              failed = { message: 'Missing x00 artboard to start the flow' };
            }
          });
          if (failed) {
            tick(function () { onError(failed); });
            return;
          }
          tick(onDone);
        });
      });
    });
  }

  validateAll(
    context,
    function () { UI.message('😍 Looks good!'); },
    function (error) { UI.message('‼️ ' + error.message); }
  );
}
globalThis['onRun'] = __skpm_run.bind(this, 'default');
`

const MONZO_CLEAN_SCRIPT = `
var globalThis = this;
function __skpm_run(key, context) {
  globalThis.context = context;
  var UI = require('sketch/ui');
  var SCOPED_PAGE_NAMES = ['iOS', 'Android', 'Master'];

  // Module-level MSImmutableColor initialization from src/wip-rows.js
  var defaultArtboardColor = MSImmutableColor.colorWithSVGString('#000000').newMutableCounterpart();
  var wipArtboardColor = MSImmutableColor.colorWithSVGString('#F43951').newMutableCounterpart();
  if (!defaultArtboardColor || !wipArtboardColor || wipArtboardColor.fuzzyIsEqual(defaultArtboardColor)) {
    throw new Error('Unexpected MSImmutableColor state');
  }

  function getPageByName(ctx, name) {
    var pages = ctx.document.pages();
    for (var i = 0; i < pages.length; i++) {
      if (pages[i].name() == name) return pages[i];
    }
    return null;
  }

  function artboardRowsByPosition(page) {
    var artboards = page.artboards();
    var rowCovers = [];
    for (var i = 0; i < artboards.length; i++) {
      var num = parseInt(artboards[i].name(), 10);
      if (num % 100 === 0) rowCovers.push(artboards[i]);
    }
    rowCovers.sort(function (a, b) { return a.frame().y() - b.frame().y(); });
    var rows = {};
    for (var j = 0; j < rowCovers.length; j++) {
      rows[String((j + 1) * 100)] = [rowCovers[j]];
    }
    var yPositions = Object.keys(rows).map(function (name) {
      return [name, rows[name][0].frame().y()];
    });
    for (var k = 0; k < artboards.length; k++) {
      var ab = artboards[k];
      if (rowCovers.includes(ab)) continue;
      var yPos = ab.frame().y();
      var closestRow = yPositions[0][0];
      var smallestDist = Infinity;
      for (var m = 0; m < yPositions.length; m++) {
        var dist = Math.abs(yPos - yPositions[m][1]);
        if (dist < smallestDist) {
          closestRow = yPositions[m][0];
          smallestDist = dist;
        }
      }
      rows[closestRow].push(ab);
    }
    Object.keys(rows).forEach(function (name) {
      rows[name].sort(function (a, b) { return a.frame().x() - b.frame().x(); });
    });
    return rows;
  }

  function autoAlignArtboards(page) {
    var rows = artboardRowsByPosition(page);
    var rowNames = Object.keys(rows).sort(function (a, b) { return parseInt(a, 10) - parseInt(b, 10); });
    var y = 0;
    for (var r = 0; r < rowNames.length; r++) {
      var rowName = rowNames[r];
      var row = rows[rowName];
      var x = 0;
      var nextYOffset = 1000;
      var sequenceNumber = 0;
      for (var i = 0; i < row.length; i++) {
        var artboard = row[i];
        var parent = artboard.parentGroup();
        artboard.removeFromParent();
        parent.insertLayer_atIndex(artboard, 0);

        var artboardNumber = parseInt(rowName, 10) + sequenceNumber;
        artboard.name = artboardNumber.toString();
        artboard.absoluteRect().rulerX = x;
        artboard.absoluteRect().rulerY = y;

        var height = artboard.frame().height() + 100;
        if (height > nextYOffset) {
          nextYOffset = height + (500 - (height % 500));
        }
        x += artboard.frame().width() + 140;
        sequenceNumber++;
      }
      y += nextYOffset;
    }
  }

  setTimeout(function () {
    SCOPED_PAGE_NAMES.forEach(function (pageName) {
      var page = getPageByName(context, pageName);
      autoAlignArtboards(page);
    });
    UI.message('Cleaned scoped pages');
  }, 0);
}
globalThis['onRun'] = __skpm_run.bind(this, 'default');
`

function makeCustomZoomScene() {
  const doc = blank('Custom Zoom 4663')
  const rect = node('rectangle', 300, 400, 120, 80)
  rect.name = 'Target Rect'
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  return { doc, rect }
}

function makeMonzoScene(variant: 'valid' | 'invalid-page' | 'duplicate-artboard' | 'missing-flow-start') {
  const doc = blank(`Monzo File Cleaner 4670 (${variant})`)
  const basePage = doc.pages[0]
  doc.pages = []
  const addPage = (
    name: string,
    specs: ReadonlyArray<{ name: string; x: number; y: number; width?: number; height?: number }>,
  ) => {
    const pageId = uid()
    const childIds: string[] = []
    for (const spec of specs) {
      const ab = node('frame', spec.x, spec.y, spec.width ?? 375, spec.height ?? 812)
      ab.name = spec.name
      doc.nodes[ab.id] = ab
      childIds.push(ab.id)
    }
    doc.pages.push({ ...basePage, id: pageId, name, children: childIds })
    return pageId
  }

  addPage('Master', [
    { name: '100', x: 520, y: 180 },
    { name: '101', x: 140, y: 195 },
  ])
  addPage(
    'iOS',
    variant === 'duplicate-artboard'
      ? [
          { name: '100', x: 100, y: 100 },
          { name: '100', x: 600, y: 100 },
        ]
      : variant === 'missing-flow-start'
        ? [
            { name: '101', x: 100, y: 100 },
            { name: '102', x: 600, y: 100 },
          ]
        : [
            { name: '100', x: 80, y: 240 },
            { name: '101', x: 920, y: 260 },
          ],
  )
  addPage('Android', [
    { name: '100', x: 40, y: 90 },
    { name: '101', x: 700, y: 110 },
  ])
  if (variant === 'invalid-page') {
    addPage('Scratch', [{ name: '100', x: 0, y: 0 }])
  } else {
    // Allowed non-scoped pages that Validate accepts and Validate and clean must leave untouched.
    addPage('Symbols', [{ name: '100', x: 640, y: 420 }])
    addPage('Preview', [{ name: '100', x: 777, y: 333 }])
  }
  return doc
}

describe('Sketch plugin compatibility regressions (#4663, #4670)', () => {
  it.each(['zip', 'folder'] as const)(
    '#4663 Custom Zoom 1.1.1 applies 42, 200, 1 percent and invalid zoom via sync UI.getInputFromUser + canvasView().zoomValue (%s)',
    async packaging => {
      const manifest = JSON.stringify({
        name: 'Custom Zoom',
        version: '1.1.1',
        identifier: 'de.alexkaessner.custom-zoom-sketch',
        compatibleVersion: '53',
        commands: [
          { name: 'Zoom to …', identifier: 'custom-zoom-sketch.zoom-to', script: 'zoom-to.js' },
        ],
      })
      const bundle = await packSketchPlugin(
        {
          'custom-zoom-sketch.sketchplugin/Contents/Sketch/manifest.json': strToU8(manifest),
          'custom-zoom-sketch.sketchplugin/Contents/Sketch/zoom-to.js': strToU8(CUSTOM_ZOOM_SCRIPT),
        },
        packaging,
      )

      const sibling = makeEditor(blank('Unrelated FD doc'))
      const siblingBefore = encodeDocumentBinary(sibling.authoredDocument)

      for (const selected of [false, true]) {
        for (const scenario of [
          { input: '42', expectedZoom: 0.42, expectedMessage: null },
          { input: '200', expectedZoom: 2.0, expectedMessage: null },
          { input: '1', expectedZoom: 0.01, expectedMessage: null },
          { input: '0', expectedZoom: 1.25, expectedMessage: 'Please choose a valid zoom level.' },
          { input: '', expectedZoom: 1.25, expectedMessage: 'Please choose a valid zoom level.' },
        ] as const) {
          const { doc, rect } = makeCustomZoomScene()
          const editor = makeEditor(doc)
          editor.set({ view: { x: 40, y: 40, zoom: 1.25 } })
          if (selected) editor.select([rect.id])
          const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
          const prompts: PluginPromptRequest[] = []

          const run = await openPlugin(editor, bundle, {
            viewport: { width: 1000, height: 800 },
            onPromptInput: async (req): Promise<PluginPromptResult> => {
              prompts.push(req)
              return { cancelled: false, value: scenario.input }
            },
          })
          try {
            expect(run.closed).toBe(true)
            expect(prompts).toHaveLength(1)
            expect(prompts[0]).toMatchObject({ message: 'Zoom Level', initialValue: '100', type: 'string' })
            expect(editor.state.view.zoom).toBeCloseTo(scenario.expectedZoom, 6)
            if (scenario.expectedMessage) {
              expect(run.notifications).toEqual([scenario.expectedMessage])
            } else {
              expect(run.notifications).toEqual([])
              if (selected) {
                // Target rect center is (360, 440) inside 1000x800 viewport.
                expect(editor.state.view.x).toBeCloseTo(500 - 360 * scenario.expectedZoom, 4)
                expect(editor.state.view.y).toBeCloseTo(400 - 440 * scenario.expectedZoom, 4)
              }
            }
            expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
            expect(editor.canUndo).toBe(false)
          } finally {
            run.close()
          }
        }

        // Upstream Custom Zoom 1.1.1 quirk (alexkaessner/custom-zoom-sketch#8):
        // its cancel callback returns while leaving outer zoomLevel = 1.0, so the
        // plugin itself assigns zoomValue = 1.0 / 100 (0.01) without crashing or mutating FD.
        const { doc, rect } = makeCustomZoomScene()
        const editor = makeEditor(doc)
        editor.set({ view: { x: 40, y: 40, zoom: 1.25 } })
        if (selected) editor.select([rect.id])
        const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
        let promptCalls = 0
        const run = await openPlugin(editor, bundle, {
          viewport: { width: 1000, height: 800 },
          onPromptInput: async () => {
            promptCalls += 1
            return { cancelled: true }
          },
        })
        try {
          expect(run.closed).toBe(true)
          expect(promptCalls).toBe(1)
          expect(editor.state.view.zoom).toBeCloseTo(0.01, 6)
          expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
          expect(editor.canUndo).toBe(false)
        } finally {
          run.close()
        }
      }

      expect(encodeDocumentBinary(sibling.authoredDocument)).toEqual(siblingBefore)
    },
  )

  it('#4663 preserves viewport on cancel in guarded sync UI.getInputFromUser commands, supports sequential/try-caught/post-effect prompts, and keeps Figma zoom bounds intact', async () => {
    const { doc } = makeCustomZoomScene()
    const editor = makeEditor(doc)
    editor.set({ view: { x: 40, y: 40, zoom: 1.25 } })
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)

    // 1. Guarded cancel keeps exact viewport view and FD bytes untouched.
    const guarded = buildSketchPluginBundle(
      { identifier: 'qa.sketch.zoom.cancel', commands: [{ identifier: 'run', name: 'Run', script: 'zoom.js' }] },
      new Map([[
        'zoom.js',
        `
        const sketch = require('sketch')
        function onRun(context) {
          let cancelled = false
          let value = null
          sketch.UI.getInputFromUser('Zoom', { initialValue: '100' }, function (err, input) {
            if (err) { cancelled = true; return }
            value = input
          })
          if (!cancelled) context.document.canvasView().zoomValue = Number(value) / 100
        }
      `,
      ]]),
    )
    let cancelPrompts = 0
    const cancelRun = await openPlugin(editor, guarded, {
      viewport: { width: 1000, height: 800 },
      onPromptInput: async () => { cancelPrompts += 1; return { cancelled: true } },
    })
    cancelRun.close()
    expect(cancelPrompts).toBe(1)
    expect(editor.state.view).toEqual({ x: 40, y: 40, zoom: 1.25 })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)

    // 2. Sequential prompts + try/catch around UI.getInputFromUser replay cleanly once per prompt.
    const sequential = buildSketchPluginBundle(
      { identifier: 'qa.sketch.prompts.seq', commands: [{ identifier: 'run', name: 'Run', script: 'seq.js' }] },
      new Map([[
        'seq.js',
        `
        const sketch = require('sketch')
        function onRun(context) {
          let first = ''
          let second = ''
          try {
            sketch.UI.getInputFromUser('First', { initialValue: 'a' }, function (err, v) { if (!err) first = v })
          } catch (_swallowed) {
            // Must not mask host prompt suspension.
          }
          sketch.UI.getInputFromUser('Second', { initialValue: 'b' }, function (err, v) { if (!err) second = v })
          context.document.showMessage(first + ':' + second)
          context.document.canvasView().setZoomValue(0.75)
        }
      `,
      ]]),
    )
    const answers = ['42', '200']
    const seenMessages: string[] = []
    const seqRun = await openPlugin(editor, sequential, {
      viewport: { width: 1000, height: 800 },
      onPromptInput: async req => {
        seenMessages.push(req.message)
        return { cancelled: false, value: answers.shift() ?? '' }
      },
    })
    seqRun.close()
    expect(seenMessages).toEqual(['First', 'Second'])
    expect(seqRun.notifications).toEqual(['42:200'])
    expect(editor.state.view.zoom).toBeCloseTo(0.75, 6)

    // 3. Prompt after an irreversible side effect (postMessage) falls back to async without duplicating side effects.
    const postEffect = buildSketchPluginBundle(
      { identifier: 'qa.sketch.prompts.after-msg', commands: [{ identifier: 'run', name: 'Run', script: 'after.js' }] },
      new Map([[
        'after.js',
        `
        const UI = require('sketch/ui')
        function onRun() {
          figma.ui.postMessage('before-prompt')
          UI.getInputFromUser('After', { initialValue: 'x' }, function (err, v) {
            if (!err) figma.ui.postMessage('got:' + v)
          })
        }
      `,
      ]]),
    )
    const messages: unknown[] = []
    const afterRun = await openPlugin(editor, postEffect, {
      onPostMessage: msg => messages.push(msg),
      onPromptInput: async () => ({ cancelled: false, value: 'ok' }),
    })
    afterRun.close()
    expect(messages).toEqual(['before-prompt', 'got:ok'])

    // 4. canvasView().zoomValue fails closed on out-of-range / non-finite zoom values.
    editor.set({ view: { x: 40, y: 40, zoom: 1.25 } })
    for (const bad of ['0', '-1', 'NaN', '300']) {
      const badZoom = buildSketchPluginBundle(
        { identifier: `qa.sketch.zoom.bad.${bad}`, commands: [{ identifier: 'run', name: 'Run', script: 'bad.js' }] },
        new Map([['bad.js', `function onRun(context) { context.document.canvasView().zoomValue = ${bad} }`]]),
      )
      await expect(openPlugin(editor, badZoom)).rejects.toMatchObject({ code: 'invalid_value' })
      expect(editor.state.view.zoom).toBe(1.25)
    }

    // 5. Non-conflict with Figma plugins: figma.viewport.zoom keeps its 0.02 minimum.
    const figmaBundle: PluginBundle = {
      manifest: parsePluginManifest({ name: 'Figma Zoom Min', id: 'qa.figma.zoom.min', api: '1.0.0', main: 'code.js' }),
      main: 'figma.viewport.zoom = 0.01',
      ui: null,
    }
    await expect(openPlugin(editor, figmaBundle)).rejects.toMatchObject({ code: 'invalid_value' })
    expect(editor.state.view.zoom).toBe(1.25)
  })

  it.each(['zip', 'folder'] as const)(
    '#4670 Monzo File Cleaner 1.3.0 Validate reports valid, invalid-page, duplicate-artboard, and missing-flow-start results without modifying FD (%s)',
    async packaging => {
      const manifest = JSON.stringify({
        name: 'Monzo File Cleaner',
        version: '1.3.0',
        identifier: 'Monzo File Cleaner',
        compatibleVersion: 3,
        bundleVersion: 1,
        commands: [
          { name: 'Validate', identifier: 'monzo.validate', script: '__cmd_validate.js' },
          { name: 'Validate and clean', identifier: 'monzo.validate-and-fix', script: '__cmd_validate-and-fix.js' },
        ],
      })
      const bundle = await packSketchPlugin(
        {
          'monzo-file-cleaner.sketchplugin/Contents/Sketch/manifest.json': strToU8(manifest),
          'monzo-file-cleaner.sketchplugin/Contents/Sketch/__cmd_validate.js': strToU8(MONZO_VALIDATE_SCRIPT),
          'monzo-file-cleaner.sketchplugin/Contents/Sketch/__cmd_validate-and-fix.js': strToU8(MONZO_CLEAN_SCRIPT),
        },
        packaging,
      )

      const sibling = makeEditor(blank('Sibling FD doc'))
      const siblingBefore = encodeDocumentBinary(sibling.authoredDocument)

      const cases: ReadonlyArray<{ variant: Parameters<typeof makeMonzoScene>[0]; expected: string }> = [
        { variant: 'valid', expected: '😍 Looks good!' },
        { variant: 'invalid-page', expected: "‼️ Invalid page name 'Scratch'" },
        { variant: 'duplicate-artboard', expected: "‼️ Duplicate artboard name '100'" },
        { variant: 'missing-flow-start', expected: '‼️ Missing x00 artboard to start the flow' },
      ]

      for (const item of cases) {
        const editor = makeEditor(makeMonzoScene(item.variant))
        const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
        const run = await openPlugin(editor, bundle, { command: 'monzo.validate' })
        try {
          expect(run.closed).toBe(true)
          expect(run.notifications).toEqual([item.expected])
          expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
          expect(editor.canUndo).toBe(false)
        } finally {
          run.close()
        }
      }

      expect(encodeDocumentBinary(sibling.authoredDocument)).toEqual(siblingBefore)
    },
  )

  it.each(['zip', 'folder'] as const)(
    '#4670 Monzo File Cleaner 1.3.0 Validate and clean aligns only scoped pages in one undoable step (%s)',
    async packaging => {
      const manifest = JSON.stringify({
        name: 'Monzo File Cleaner',
        version: '1.3.0',
        identifier: 'Monzo File Cleaner',
        compatibleVersion: 3,
        bundleVersion: 1,
        commands: [
          { name: 'Validate', identifier: 'monzo.validate', script: '__cmd_validate.js' },
          { name: 'Validate and clean', identifier: 'monzo.validate-and-fix', script: '__cmd_validate-and-fix.js' },
        ],
      })
      const bundle = await packSketchPlugin(
        {
          'monzo-file-cleaner.sketchplugin/Contents/Sketch/manifest.json': strToU8(manifest),
          'monzo-file-cleaner.sketchplugin/Contents/Sketch/__cmd_validate.js': strToU8(MONZO_VALIDATE_SCRIPT),
          'monzo-file-cleaner.sketchplugin/Contents/Sketch/__cmd_validate-and-fix.js': strToU8(MONZO_CLEAN_SCRIPT),
        },
        packaging,
      )

      const editor = makeEditor(makeMonzoScene('valid'))
      const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
      const sibling = makeEditor(blank('Independent doc'))
      const siblingBefore = encodeDocumentBinary(sibling.authoredDocument)

      const run = await openPlugin(editor, bundle, { command: 'monzo.validate-and-fix' })
      try {
        expect(run.closed).toBe(true)
        expect(run.notifications).toEqual(['Cleaned scoped pages'])
        expect(editor.canUndo).toBe(true)

        const after = roundtrip(editor.authoredDocument)
        for (const scopedName of ['Master', 'iOS', 'Android']) {
          const page = after.pages.find(p => p.name === scopedName)!
          const layers = page.children.map(id => {
            const n = after.nodes[id]!
            return { name: n.name, x: n.transform[4], y: n.transform[5] }
          })
          // insertLayer_atIndex(artboard, 0) inserts 100 then 101 at index 0, producing [101, 100].
          expect(layers).toEqual([
            { name: '101', x: 515, y: 0 },
            { name: '100', x: 0, y: 0 },
          ])
        }

        // Unscoped allowed pages must remain completely unchanged.
        const symbolsPage = after.pages.find(p => p.name === 'Symbols')!
        expect(after.nodes[symbolsPage.children[0]]!.transform.slice(4, 6)).toEqual([640, 420])
        const previewPage = after.pages.find(p => p.name === 'Preview')!
        expect(after.nodes[previewPage.children[0]]!.transform.slice(4, 6)).toEqual([777, 333])

        // Single undo restores exact original FD binary bytes; redo reapplies cleanly.
        editor.undo()
        expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
        expect(editor.canUndo).toBe(false)
        expect(editor.canRedo).toBe(true)

        editor.redo()
        const redone = editor.authoredDocument
        const iosPage = redone.pages.find(p => p.name === 'iOS')!
        expect(iosPage.children.map(id => [redone.nodes[id].name, redone.nodes[id].transform[4], redone.nodes[id].transform[5]])).toEqual([
          ['101', 515, 0],
          ['100', 0, 0],
        ])
      } finally {
        run.close()
      }

      expect(encodeDocumentBinary(sibling.authoredDocument)).toEqual(siblingBefore)
    },
  )

  it('#4670 keeps modern document.pages Array semantics intact alongside legacy context.document.pages(), MSImmutableColor, Document.fromNative, and detached removeFromParent()', async () => {
    const doc = makeMonzoScene('valid')
    const masterPage = doc.pages.find(p => p.name === 'Master')!
    const symMaster = node('frame', 0, 0, 40, 40)
    symMaster.name = 'Badge / WIP'
    symMaster.component = { variants: {}, properties: {} }
    const symInstance = node('frame', 10, 10, 40, 40)
    symInstance.name = 'WIP Instance'
    symInstance.instance = { componentId: symMaster.id, overrides: {}, propertyValues: {} }
    const firstArtboard = doc.nodes[masterPage.children[0]]!
    firstArtboard.children.push(symInstance.id)
    const disposable = node('rectangle', 5, 5, 20, 20)
    disposable.name = 'Remove Me'
    doc.nodes[symMaster.id] = symMaster
    doc.nodes[symInstance.id] = symInstance
    doc.nodes[disposable.id] = disposable
    masterPage.children.push(symMaster.id, disposable.id)

    const editor = makeEditor(doc)
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
    const messages: unknown[] = []

    const probe = buildSketchPluginBundle(
      { identifier: 'qa.sketch.4670.semantics', commands: [{ identifier: 'run', name: 'Run', script: 'probe.js' }] },
      new Map([[
        'probe.js',
        `
        const sketch = require('sketch')
        const dom = require('sketch/dom')
        function onRun(context) {
          const modernDoc = sketch.getSelectedDocument()
          const fromNativeDoc = dom.Document.fromNative(context.document)
          const legacyPages = context.document.pages()
          const c1 = MSImmutableColor.colorWithSVGString('#F43951').newMutableCounterpart()
          const c2 = MSImmutableColor.colorWithSVGString('rgb(244, 57, 81)')
          const c3 = MSImmutableColor.colorWithSVGString('#000000')
          let badColorError = null
          try {
            MSImmutableColor.colorWithSVGString('not-a-color')
          } catch (error) {
            badColorError = String(error && error.message || error)
          }

          const masterSym = fromNativeDoc.getSymbols().find(function (s) { return /\\bWIP$/.test(s.name) })
          const instances = masterSym ? masterSym.getAllInstances() : []
          const instPage = instances[0] ? instances[0].sketchObject.parentPage() : null

          // Detach one layer without re-inserting so host flushes actual removal before close.
          const legacyMaster = legacyPages[0]
          const removable = legacyMaster.layers().find(function (l) { return l.name() === 'Remove Me' })
          removable.removeFromParent()
          const parentWhileDetached = removable.parentGroup()
          const stillListed = legacyMaster.layers().some(function (l) { return l.name() === 'Remove Me' })

          figma.ui.postMessage({
            modernIsArray: Array.isArray(modernDoc.pages),
            modernPageNames: modernDoc.pages.map(function (p) { return p.name }),
            fromNativeIsArray: Array.isArray(fromNativeDoc.pages),
            fromNativePageNames: fromNativeDoc.pages.map(function (p) { return p.name }),
            contextPagesCallable: typeof context.document.pages === 'function',
            legacyPageCount: legacyPages.count(),
            legacyPageNames: legacyPages.map(function (p) { return p.name() }),
            colorFuzzySame: c1.fuzzyIsEqual(c2),
            colorFuzzyDiff: c1.fuzzyIsEqual(c3),
            badColorError: badColorError,
            instanceCount: instances.length,
            instanceOnMaster: instPage === legacyMaster,
            parentWhileDetached: parentWhileDetached,
            stillListed: stillListed,
          })
        }
      `,
      ]]),
    )

    const run = await openPlugin(editor, probe, { onPostMessage: msg => messages.push(msg) })
    run.close()

    expect(messages).toEqual([{
      modernIsArray: true,
      modernPageNames: ['Master', 'iOS', 'Android', 'Symbols', 'Preview'],
      fromNativeIsArray: true,
      fromNativePageNames: ['Master', 'iOS', 'Android', 'Symbols', 'Preview'],
      contextPagesCallable: true,
      legacyPageCount: 5,
      legacyPageNames: ['Master', 'iOS', 'Android', 'Symbols', 'Preview'],
      colorFuzzySame: true,
      colorFuzzyDiff: false,
      badColorError: expect.stringContaining('invalid_value'),
      instanceCount: 1,
      instanceOnMaster: true,
      parentWhileDetached: null,
      stillListed: false,
    }])

    // The detached-without-reinsert layer must be removed from the committed document and undoable.
    expect(editor.authoredDocument.nodes[disposable.id]).toBeUndefined()
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
  })
})
