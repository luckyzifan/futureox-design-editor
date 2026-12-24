import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, defaultLayout, node, type DesignDocument } from '../../model'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { openPlugin, type PluginPromptRequest, type PluginPromptResult } from './index'
import { memoryPluginStorage } from './client-storage'
import { buildSketchPluginBundle, parseSketchManifest } from './sketch-plugin'

const editors: Editor[] = []

function makeEditor() {
  const ed = new Editor(blank('Sketch Compat 2168'))
  editors.push(ed)
  return ed
}

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg=='

function sketchBundle(script: string, id = 'sketch.test.compat') {
  return buildSketchPluginBundle(
    {
      name: 'Sketch Compat Test',
      identifier: id,
      commands: [{ identifier: 'run', name: 'Run', script: 'command.js', handler: 'onRun' }],
    },
    new Map([['command.js', script]]),
  )
}

describe('Sketch selection action-only declarations', () => {
  const actions = { 'SelectionChanged.finish': 'onSelectionChanged' }
  const actionOnly = { identifier: 'watch', name: 'Watch', script: 'watch.js', handlers: { actions } }

  it.each(['SelectionChanged', 'SelectionChanged.begin'])(
    'does not promote %s to a runnable command',
    key => {
      expect(() => parseSketchManifest({ commands: [{
        ...actionOnly, handlers: { actions: { [key]: 'onSelectionChanged' } },
      }] })).toThrow(expect.objectContaining({ code: 'unsupported_api', message: expect.stringContaining('SelectionChanged') }))
    },
  )

  it('admits SelectionChanged.finish action-only manifest without promoting it to an ordinary command (#5137)', async () => {
    const parsed = parseSketchManifest({ commands: [actionOnly] })
    expect(parsed.commands).toEqual([])
    expect(parsed.selectionActionOnly).toBe(true)
    expect(parsed.selectionFinished).toMatchObject({ identifier: 'watch', script: 'watch.js', handler: 'onSelectionChanged' })
    const bundle = buildSketchPluginBundle(
      { name: 'Watch Only', identifier: 'sketch.watch.only', commands: [actionOnly] },
      new Map([['watch.js', 'function onSelectionChanged() {}']]),
    )
    expect(bundle.manifest.commands).toEqual([])
    expect(bundle.sketchSelectionActionOnly).toBe(true)
    await expect(openPlugin(makeEditor(), bundle)).rejects.toMatchObject({
      code: 'unsupported_api',
      message: expect.stringContaining('SelectionChanged'),
    })
  })

  it('keeps mixed packages runnable through their explicit commands', () => {
    const explicit = { ...actionOnly, identifier: 'manual', handler: 'runOriginal' }
    const legacy = { ...actionOnly, identifier: 'legacy', handlers: { actions, run: 'runLegacy' } }
    expect(parseSketchManifest({ commands: [actionOnly, explicit, legacy] }).commands)
      .toMatchObject([{ identifier: 'manual', handler: 'runOriginal' }, { identifier: 'legacy', handler: 'runLegacy' }])
  })
})

describe('Sketch plugin compatibility fixes (#2168)', () => {
  afterEach(() => {
    for (const ed of editors.splice(0)) ed.dispose()
  })

  it.each(['root', 'ui'])('routes legacy synchronous prompts through the host prompt bridge from %s (#5787)', async namespace => {
    const editor = makeEditor()
    let prompts = 0
    const source = sketchBundle(`
      function onRun() {
        const shortcut = require(${JSON.stringify(namespace === 'ui' ? 'sketch/ui' : 'sketch')})
        const input = shortcut.getStringFromUser('Explicit input', 'do not apply this default')
        const sketch = require('sketch')
        new sketch.ShapePath({ parent: sketch.getSelectedDocument().selectedPage, name: input,
          frame: { x: 0, y: 0, width: 10, height: 10 } })
      }
    `)
    // The synchronous entry suspends, asks through the host-owned prompt, and the
    // replayed run uses the user answer — never a silent default substitution.
    const run = await openPlugin(editor, source, { onPromptInput: () => {
      prompts++
      return { cancelled: false, value: 'User Answered Input' }
    } })
    expect(prompts).toBe(1)
    expect(Object.values(editor.state.doc.nodes).map(n => n.name)).toContain('User Answered Input')
    run.close()
  })

  it('fails closed on legacy synchronous prompts without a prompt handler without writing (#4671/#5787)', async () => {
    const editor = makeEditor()
    const before = encodeDocumentBinary(editor.authoredDocument)
    const source = sketchBundle(`
      function onRun() {
        const shortcut = require('sketch/ui')
        const input = shortcut.getStringFromUser('Explicit input', 'do not apply this default')
        const sketch = require('sketch')
        new sketch.ShapePath({ parent: sketch.getSelectedDocument().selectedPage, name: input,
          frame: { x: 0, y: 0, width: 10, height: 10 } })
      }
    `)
    await expect(openPlugin(editor, source)).rejects.toMatchObject({
      code: 'unsupported_api',
      message: expect.stringContaining('use UI.getInputFromUser'),
    })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
  })

  it('UI.getInputFromUser receives host prompt input, handles cancellation, and fails closed without prompt handler', async () => {
    const prompts: PluginPromptRequest[] = []
    const ed1 = makeEditor()
    const run1 = await openPlugin(
      ed1,
      sketchBundle(`
        const sketch = require('sketch')
        const UI = require('sketch/ui')
        function onRun() {
          UI.getInputFromUser('Layer name?', { initialValue: 'Default' }, function (err, value) {
            if (err) throw err
            const page = sketch.getSelectedDocument().selectedPage
            new sketch.ShapePath({ parent: page, name: value, frame: { x: 10, y: 20, width: 100, height: 60 } })
          })
        }
      `),
      {
        onPromptInput: async (req): Promise<PluginPromptResult> => {
          prompts.push(req)
          return { cancelled: false, value: 'User Prompted Card' }
        },
      },
    )
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toMatchObject({ message: 'Layer name?', initialValue: 'Default', type: 'string' })
    expect(Object.values(ed1.state.doc.nodes).map(n => n.name)).toContain('User Prompted Card')
    run1.close()

    // Cancelled prompt delivers an error to the callback instead of a bogus empty string.
    const ed2 = makeEditor()
    const run2 = await openPlugin(
      ed2,
      sketchBundle(`
        const UI = require('sketch/ui')
        function onRun() {
          UI.getInputFromUser('Pick mode', { type: UI.INPUT_TYPE.selection, possibleValues: ['A', 'B'] }, function (err, value) {
            console.log(JSON.stringify({ hasErr: !!err, value }))
          })
        }
      `),
      { onPromptInput: async () => ({ cancelled: true }) },
    )
    expect(JSON.parse(run2.logs[0])).toEqual({ hasErr: true, value: undefined })
    run2.close()

    // Headless host without onPromptInput fails closed with explicit ui_input_unavailable (never silent initialValue).
    const ed3 = makeEditor()
    const run3 = await openPlugin(
      ed3,
      sketchBundle(`
        const UI = require('sketch/ui')
        function onRun() {
          UI.getInputFromUser('Headless?', { initialValue: 'SilentFallback' }, function (err, value) {
            console.log(JSON.stringify({ err: err ? String(err.message || err) : null, value }))
          })
        }
      `),
    )
    const headlessResult = JSON.parse(run3.logs[0])
    expect(headlessResult.err).toContain('ui_input_unavailable')
    expect(headlessResult.value).toBeUndefined()
    run3.close()
  })

  it('supports legacy CocoaScript command/selection/name methods and reports synchronous prompts explicitly', async () => {
    const doc = blank('Legacy Rename Layers')
    const first = node('rectangle', 12, 18, 60, 40); first.name = 'One'
    const second = node('rectangle', 90, 18, 60, 40); second.name = 'Two'
    doc.nodes[first.id] = first
    doc.nodes[second.id] = second
    doc.pages[0].children = [first.id, second.id]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([first.id, second.id])
    const manifest = {
      name: 'Rename Layers', identifier: 'me.sebj.rename-layers',
      commands: [
        { script: 'script.cocoascript', handler: 'onRun', name: 'Replace Name', identifier: 'replace-name' },
        { script: 'script.cocoascript', handler: 'onRun', name: 'Add Prefix', identifier: 'add-prefix' },
        { script: 'script.cocoascript', handler: 'onRun', name: 'Add Suffix', identifier: 'add-suffix' },
      ],
    }
    const script = (prompt: boolean) => `
      var onRun = function(context) {
        var doc = context.document
        var selection = context.selection
        var identifier = context.command.identifier()
        if (selection.count() == 0) {
          doc.showMessage("Please select one or more items.")
          return
        }
        var newName = ${prompt ? 'doc.askForUserInput_initialValue("Layer name prefix", "")' : '"prefix-"' }
        var loop = selection.objectEnumerator()
        while (layer = loop.nextObject()) {
          layer.setName(newName + layer.name())
        }
      }
      var functions = { replaceName: function() {}, addPrefix: function() {}, addSuffix: function() {} }
    `
    const bundle = (prompt: boolean) => buildSketchPluginBundle(
      manifest,
      new Map([['script.cocoascript', script(prompt)]]),
    )
    const run = await openPlugin(editor, bundle(false), { command: 'add-prefix' })
    expect(Object.values(editor.state.doc.nodes).map(n => n.name)).toEqual(['prefix-One', 'prefix-Two'])
    run.close()

    // The original CocoaScript synchronous prompt cannot block QuickJS in this
    // host; reaching it must fail with an explicit method diagnosis rather than
    // the generic "not a function" error before selection/mutation.
    const beforePrompt = editor.authoredDocument
    await expect(openPlugin(editor, bundle(true), { command: 'add-prefix' }))
      .rejects.toMatchObject({ code: 'unsupported_api', message: expect.stringContaining('askForUserInput_initialValue') })
    expect(editor.authoredDocument).toBe(beforePrompt)
  })

  it('resolves skpm global onRun receivers per module without leaking helpers across scripts', async () => {
    const ed = makeEditor()
    const skpmManifest = {
      name: 'Font Changer', identifier: 'com.example.skpm.entry',
      commands: [{ name: 'Open', identifier: 'open', script: 'command.js', handlers: { run: 'onRun' } }],
    }
    const skpmBundle = buildSketchPluginBundle(skpmManifest, new Map([
      ['command.js', `
        var globalThis = this;
        function __skpm_run(key, context) {
          globalThis.context = context;
          if (key !== 'default') throw new Error('missing export ' + key);
          var page = context.document.selectedPage;
          new (require('sketch/dom').ShapePath)({ parent: page, name: 'skpm-entry', frame: { x: 0, y: 0, width: 20, height: 20 } });
        }
        globalThis['onRun'] = __skpm_run.bind(this, 'default');
      `],
    ]))
    const run = await openPlugin(ed, skpmBundle)
    expect(Object.values(ed.state.doc.nodes).map(n => n.name)).toContain('skpm-entry')
    run.close()

    // A helper required by another module cannot supply that module's declared
    // handler through its own per-module `this` receiver.
    const ed2 = makeEditor()
    const isolated = buildSketchPluginBundle(
      { name: 'Isolated Helper', identifier: 'com.example.skpm.helper', commands: [{ name: 'Run', identifier: 'run', script: 'main.js', handler: 'onRun' }] },
      new Map([
        ['helper.js', `var globalThis = this; globalThis['onRun'] = function() {}; module.exports = 1;`],
        ['main.js', `var helper = require('./helper');`],
      ]),
    )
    await expect(openPlugin(ed2, isolated)).rejects.toThrow(/onRun.*was not exported/)
  })

  it('Settings.setSettingForKey and settingForKey persist across separate plugin runs via clientStorage', async () => {
    const ed = makeEditor()
    const storage = memoryPluginStorage()

    const bundle = buildSketchPluginBundle(
      {
        name: 'Sketch Compat Test',
        identifier: 'sketch.persist.settings',
        commands: [
          { identifier: 'write', name: 'Write', script: 'command.js', handler: 'onWrite' },
          { identifier: 'read', name: 'Read', script: 'command.js', handler: 'onRead' },
        ],
      },
      new Map([[
        'command.js',
        `
          const Settings = require('sketch/settings')
          function onWrite() {
            Settings.setSettingForKey('brandScale', { ratio: 1.25, label: 'Major Third' })
          }
          function onRead() {
            console.log(JSON.stringify(Settings.settingForKey('brandScale')))
          }
        `,
      ]]),
    )

    // Run 1: write setting.
    const run1 = await openPlugin(ed, bundle, { storage, command: 'write' })
    run1.close()

    // Run 2: fresh QuickJS runtime reads persisted setting back synchronously via hydrated cache.
    const run2 = await openPlugin(ed, bundle, { storage, command: 'read' })
    expect(JSON.parse(run2.logs[0])).toEqual({ ratio: 1.25, label: 'Major Third' })
    run2.close()
  })

  it('Style.FillType.Pattern maps real pattern images to IMAGE fills and fails closed when image data is missing', async () => {
    const ed1 = makeEditor()
    const run1 = await openPlugin(
      ed1,
      sketchBundle(`
        const sketch = require('sketch')
        function onRun() {
          const page = sketch.getSelectedDocument().selectedPage
          const layer = new sketch.ShapePath({
            parent: page,
            name: 'Patterned',
            frame: { x: 0, y: 0, width: 120, height: 120 },
            style: {
              fills: [{
                fillType: sketch.Style.FillType.Pattern,
                pattern: {
                  patternType: sketch.Style.PatternFillType.Fill,
                  image: { base64: ${JSON.stringify(TINY_PNG_BASE64)} },
                },
              }],
            },
          })
          console.log(JSON.stringify(layer.style.fills))
        }
      `),
    )
    const fillsOut = JSON.parse(run1.logs[0])
    expect(fillsOut[0].fillType).toBe('Pattern')
    expect(fillsOut[0].pattern?.image?.hash).toBeTruthy()
    const createdNode = Object.values(ed1.state.doc.nodes).find(n => n.name === 'Patterned')
    expect(createdNode?.fills[0]?.kind).toBe('image')
    run1.close()

    // Missing pattern image throws explicit unsupported_pattern_fill instead of silently downgrading to #000000.
    const ed2 = makeEditor()
    await expect(openPlugin(
      ed2,
      sketchBundle(`
        const sketch = require('sketch')
        function onRun() {
          const page = sketch.getSelectedDocument().selectedPage
          new sketch.ShapePath({
            parent: page,
            name: 'BrokenPattern',
            frame: { x: 0, y: 0, width: 80, height: 80 },
            style: {
              fills: [{ fillType: sketch.Style.FillType.Pattern }],
            },
          })
        }
      `),
    )).rejects.toMatchObject({ code: 'unsupported_pattern_fill' })
  })

  it('supports Slice, Image, sketch.find, and sketch.export', async () => {
    const ed = makeEditor()
    const run = await openPlugin(
      ed,
      sketchBundle(`
        const sketch = require('sketch')
        async function onRun() {
          const doc = sketch.getSelectedDocument()
          const page = doc.selectedPage
          new sketch.Image({
            parent: page,
            name: 'Photo',
            frame: { x: 0, y: 0, width: 100, height: 100 },
            image: { base64: ${JSON.stringify(TINY_PNG_BASE64)} },
          })
          const slice = new sketch.Slice({
            parent: page,
            name: 'HeroSlice',
            frame: { x: 0, y: 0, width: 100, height: 100 },
          })
          const foundSlices = sketch.find('Slice', doc)
          const foundByName = sketch.find('[name="Photo"]', doc)
          const exported = await sketch.export(slice, { formats: 'svg', output: false })
          console.log(JSON.stringify({
            slices: foundSlices.length,
            photos: foundByName.length,
            exportedIsUint8: exported instanceof Uint8Array && exported.length > 0,
          }))
        }
      `),
    )
    expect(JSON.parse(run.logs[0])).toEqual({
      slices: 1,
      photos: 1,
      exportedIsUint8: true,
    })
    run.close()
  })

  it('SymbolMaster.fromArtboard converts the artboard in place', async () => {
    const ed = makeEditor()
    const run = await openPlugin(
      ed,
      sketchBundle(`
        const sketch = require('sketch')
        function onRun() {
          const page = sketch.getSelectedDocument().selectedPage
          const artboard = new sketch.Artboard({
            parent: page, name: 'Card', frame: { x: 40, y: 60, width: 240, height: 160 },
          })
          new sketch.Text({ parent: artboard, name: 'Title', text: 'Hello' })
          const master = sketch.SymbolMaster.fromArtboard(artboard)
          const instance = master.createNewInstance()
          instance.frame = { x: 400, y: 60, width: 240, height: 160 }
          const board = page.layers.filter(l => l.type === 'Artboard').length
          console.log(JSON.stringify({
            type: master.type,
            name: master.name,
            frame: master.frame,
            children: master.layers.map(l => l.name),
            board,
            instanceType: instance.type,
            instanceParent: instance.parent && instance.parent.id,
          }))
        }
      `),
    )
    expect(JSON.parse(run.logs[0])).toEqual({
      type: 'SymbolMaster',
      name: 'Card',
      frame: { x: 40, y: 60, width: 240, height: 160 },
      children: ['Title'],
      board: 0,
      instanceType: 'SymbolInstance',
      instanceParent: expect.any(String),
    })
    run.close()
  })
})

describe('Sketch layer stacking', () => {
  it.each(['page', 'group'] as const)('reorders existing siblings in a %s without changing geometry', async scope => {
    const doc = blank(), group = node('group', 20, 30, 180, 160)
    const layers = [0, 1, 2].map(i => node('rectangle', i * 8, i + 10, 15, 24))
    const ids = layers.map(layer => layer.id)
    for (const layer of layers) doc.nodes[layer.id] = layer
    if (scope === 'group') {
      group.children = ids
      doc.nodes[group.id] = group
      doc.pages[0].children = [group.id]
    } else doc.pages[0].children = ids
    const ed = new Editor(doc)
    editors.push(ed)
    const before = ed.authoredDocument
    const run = await openPlugin(ed, sketchBundle(`
      const sketch = require('sketch/dom')
      function onRun() {
        const doc = sketch.getSelectedDocument()
        const [a,b,c] = ${JSON.stringify(ids)}.map(id => doc.getLayerWithID(id))
        const indices = () => [a.index, b.index, c.index]
        const results = [indices(), a.moveBackward() === a, c.moveForward() === c]
        b.index = 1
        try { b.index = 1.5 } catch (e) { results.push(String(e).includes('within the sibling list')) }
        results.push(indices(), b.moveToFront() === b, indices(), b.moveBackward() === b, indices())
        b.index = 2
        results.push(c.moveToBack() === c, c.moveForward() === c, indices())
        console.log(JSON.stringify(results))
      }
    `))
    try {
      expect(JSON.parse(run.logs[0])).toEqual([[0,1,2], true, true, true, [0,1,2],
        true, [0,2,1], true, [0,1,2], true, true, [0,2,1]])
      const after = ed.authoredDocument
      expect(scope === 'group' ? after.nodes[group.id].children : after.pages[0].children).toEqual([ids[0], ids[2], ids[1]])
      for (const id of ids) expect(after.nodes[id]).toEqual(before.nodes[id])
      expect(ed.undo()?.status).toBe('committed')
      expect(ed.authoredDocument).toEqual(before)
      expect(ed.canUndo).toBe(false)
    } finally { run.close() }
  })

  it('does not create undo history when moving an only child or assigning the current index', async () => {
    const doc = blank(), layer = node('rectangle', 5, 10, 20, 30)
    doc.nodes[layer.id] = layer
    doc.pages[0].children = [layer.id]
    const ed = new Editor(doc)
    editors.push(ed)
    const before = ed.authoredDocument
    const run = await openPlugin(ed, sketchBundle(`
      const sketch = require('sketch/dom')
      function onRun() {
        const t = sketch.getSelectedDocument().getLayerWithID(${JSON.stringify(layer.id)})
        t.index = 0
        console.log(t.moveToFront().moveBackward().moveToBack().moveForward() === t)
      }
    `))
    try {
      expect(run.logs).toEqual(['true'])
      expect(ed.authoredDocument).toEqual(before)
      expect(ed.canUndo).toBe(false)
    } finally { run.close() }
  })
})

function renderSketchFixture(document: DesignDocument) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(document))
    return engine.render_rgba(JSON.stringify({
      pageId: document.pages[0].id,
      width: 80,
      height: 60,
      view: { x: 0, y: 0, zoom: 1 },
      transparent: true,
      grid: false,
      rasterProfile: 'figma',
    }))
  } finally {
    engine.free()
  }
}

async function createScaleFixture(editor: Editor, shapeType: 'Rectangle' | 'Oval') {
  const run = await openPlugin(
    editor,
    sketchBundle(`
      const sketch = require('sketch')
      function onRun() {
        const page = sketch.getSelectedDocument().selectedPage
        const layer = new sketch.ShapePath({
          parent: page,
          name: 'Scale Fixture',
          shapeType: ${JSON.stringify(shapeType)},
          frame: { x: 12, y: 20, width: 24, height: 16 },
          style: {
            fills: [{ color: '#336699' }],
            borders: [{ color: '#000000', thickness: 2 }],
          },
        })
        console.log(JSON.stringify({ id: layer.id }))
      }
    `),
  )
  const id = JSON.parse(run.logs[0]).id as string
  run.close()
  return id
}

describe('Sketch plugin Layer.scale (#3988)', () => {
  afterEach(() => {
    for (const ed of editors.splice(0)) ed.dispose()
  })

  const cases = [
    {
      name: 'default TopLeft 1.5x uniform scale',
      shapeType: 'Rectangle' as const,
      calls: [{ factor: 1.5 }],
      expected: { x: 12, y: 20, width: 36, height: 24, stroke: 3 },
    },
    {
      name: 'TopLeft 0.5x uniform scale on an Oval',
      shapeType: 'Oval' as const,
      calls: [{ factor: 0.5, options: { origin: 'TopLeft' } }],
      expected: { x: 12, y: 20, width: 12, height: 8, stroke: 1 },
    },
    {
      name: 'Center 1.5x keeps the center fixed',
      shapeType: 'Rectangle' as const,
      calls: [{ factor: 1.5, options: { origin: 'Center' } }],
      expected: { x: 6, y: 16, width: 36, height: 24, stroke: 3 },
    },
    {
      name: 'chained scale calls return the same layer',
      shapeType: 'Rectangle' as const,
      calls: [{ factor: 1.5 }, { factor: 0.5, options: { origin: 'Center' } }],
      expected: { x: 21, y: 26, width: 18, height: 12, stroke: 1.5 },
    },
  ]

  it.each(cases)('$name updates live model, serialized reopen and rendered pixels', async ({ shapeType, calls, expected }) => {
    const editor = makeEditor()
    const id = await createScaleFixture(editor, shapeType)
    const before = editor.authoredDocument
    const beforePixels = renderSketchFixture(before)

    const callLines = calls.map(call => {
      const args = String(call.factor) + (call.options ? ', ' + JSON.stringify(call.options) : '')
      return `          result = result.scale(${args})\n          if (result !== target) same = false`
    }).join('\n')
    const run = await openPlugin(
      editor,
      sketchBundle(`
        const sketch = require('sketch')
        const dom = require('sketch/dom')
        function onRun() {
          const doc = sketch.getSelectedDocument()
          const target = doc.getLayerWithID(${JSON.stringify(id)})
          let result = target
          let same = true
${callLines}
          const after = result.frame
          const originKeys = Object.keys(dom.ScaleOrigin)
          console.log(JSON.stringify({
            hasScale: typeof target.scale,
            center: dom.ScaleOrigin.Center,
            topLeft: sketch.ScaleOrigin.TopLeft,
            originKeys: originKeys.join(','),
            originValuesOk: originKeys.every(key => dom.ScaleOrigin[key] === key && sketch.ScaleOrigin[key] === key),
            same,
          }))
          console.log(JSON.stringify({
            frame: { x: after.x, y: after.y, width: after.width, height: after.height },
            border: result.style.borders[0].thickness,
          }))
        }
      `),
    )
    const metadata = JSON.parse(run.logs[0])
    const observed = JSON.parse(run.logs[1])
    run.close()

    expect(metadata).toEqual({
      hasScale: 'function',
      center: 'Center',
      topLeft: 'TopLeft',
      originKeys: 'TopLeft,TopRight,BottomLeft,BottomRight,Top,Left,Right,Bottom,Center',
      originValuesOk: true,
      same: true,
    })
    expect(observed.frame).toEqual({ x: expected.x, y: expected.y, width: expected.width, height: expected.height })
    expect(observed.border).toBeCloseTo(expected.stroke, 6)

    const live = editor.state.doc.nodes[id]
    expect(live.transform[4]).toBeCloseTo(expected.x, 6)
    expect(live.transform[5]).toBeCloseTo(expected.y, 6)
    expect(live.width).toBeCloseTo(expected.width, 6)
    expect(live.height).toBeCloseTo(expected.height, 6)
    expect(live.strokes[0].width).toBeCloseTo(expected.stroke, 6)

    const after = editor.authoredDocument
    const reopened = new Editor(decodeDocumentBinary(encodeDocumentBinary(after)) as DesignDocument)
    editors.push(reopened)
    const cold = reopened.state.doc.nodes[id]
    expect(cold.transform[4]).toBeCloseTo(expected.x, 6)
    expect(cold.transform[5]).toBeCloseTo(expected.y, 6)
    expect(cold.width).toBeCloseTo(expected.width, 6)
    expect(cold.height).toBeCloseTo(expected.height, 6)
    expect(cold.strokes[0].width).toBeCloseTo(expected.stroke, 6)

    const afterPixels = renderSketchFixture(after)
    expect(afterPixels.some(value => value !== 0)).toBe(true)
    expect(Buffer.compare(afterPixels, beforePixels)).not.toBe(0)
  })

  it('rejects invalid factors and origins without mutating the document', async () => {
    const editor = makeEditor()
    const id = await createScaleFixture(editor, 'Rectangle')
    const before = editor.authoredDocument
    const version = editor.state.version
    const run = await openPlugin(
      editor,
      sketchBundle(`
        const sketch = require('sketch')
        function onRun() {
          const target = sketch.getSelectedDocument().getLayerWithID(${JSON.stringify(id)})
          const attempts = [
            () => target.scale(0),
            () => target.scale(-1),
            () => target.scale(NaN),
            () => target.scale(Infinity),
            () => target.scale('1.5'),
            () => target.scale(1.5, { origin: 'NotAnOrigin' }),
            () => target.scale(1.5, { origin: 42 }),
            () => target.scale(1.5, 'Center'),
          ]
          const errors = []
          for (const attempt of attempts) {
            try { attempt(); errors.push('accepted') }
            catch (error) { errors.push(String(error.message || error)) }
          }
          target.scale(1, { origin: 'TopLeft' })
          const frame = target.frame
          console.log(JSON.stringify({
            count: errors.length,
            allInvalid: errors.every(message => message.indexOf('invalid_value:') === 0),
            frame: { x: frame.x, y: frame.y, width: frame.width, height: frame.height },
            border: target.style.borders[0].thickness,
          }))
        }
      `),
    )
    const observed = JSON.parse(run.logs[0])
    run.close()

    expect(observed).toMatchObject({
      count: 8,
      allInvalid: true,
      frame: { x: 12, y: 20, width: 24, height: 16 },
      border: 2,
    })
    expect(editor.authoredDocument).toBe(before)
    expect(editor.state.version).toBe(version)
  })

  it('scales nested child geometry, borders and text font size from the root origin', async () => {
    const editor = makeEditor()
    const run = await openPlugin(
      editor,
      sketchBundle(`
        const sketch = require('sketch')
        function onRun() {
          const page = sketch.getSelectedDocument().selectedPage
          const group = new sketch.Group({
            parent: page,
            name: 'Scaled Group',
            frame: { x: 10, y: 20, width: 100, height: 80 },
          })
          const rect = new sketch.ShapePath({
            parent: group,
            name: 'Child Rect',
            frame: { x: 5, y: 6, width: 10, height: 8 },
            style: { borders: [{ color: '#000000', thickness: 2 }] },
          })
          const text = new sketch.Text({
            parent: group,
            name: 'Child Text',
            text: 'Hi',
            frame: { x: 2, y: 3, width: 40, height: 20 },
            style: { fontSize: 20 },
          })
          const result = group.scale(2, { origin: sketch.ScaleOrigin.Center })
          const rectFrame = rect.frame
          const textFrame = text.frame
          console.log(JSON.stringify({ group: result.frame, same: result === group }))
          console.log(JSON.stringify({
            rect: { x: rectFrame.x, y: rectFrame.y, width: rectFrame.width, height: rectFrame.height },
            border: rect.style.borders[0].thickness,
            text: { x: textFrame.x, y: textFrame.y, width: textFrame.width, height: textFrame.height },
            fontSize: text.style.fontSize,
          }))
        }
      `),
    )
    const groupObserved = JSON.parse(run.logs[0])
    const childObserved = JSON.parse(run.logs[1])
    run.close()

    expect(groupObserved).toEqual({
      group: { x: -40, y: -20, width: 200, height: 160 },
      same: true,
    })
    expect(childObserved).toEqual({
      rect: { x: 10, y: 12, width: 20, height: 16 },
      border: 4,
      text: { x: 4, y: 6, width: 80, height: 40 },
      fontSize: 40,
    })
  })
})

it('keeps strict Sketch index bounds while allowing stack and inactive-page reorder writes', async () => {
  const doc = blank(), group = node('frame'), layoutChild = node('rectangle')
  const layoutSibling = node('rectangle')
  const boxes = [node('rectangle'), node('rectangle')]
  const other = node('rectangle')
  const otherSibling = node('rectangle')
  group.layout = { ...defaultLayout(), mode: 'horizontal' }
  group.children = [layoutChild.id, layoutSibling.id]
  doc.pages[0].children = [...boxes.map(box => box.id), group.id]
  doc.pages.push({ ...doc.pages[0], id: '11111111-1111-4111-8111-111111111899', name: 'Other', children: [other.id, otherSibling.id] })
  for (const item of [group, layoutChild, layoutSibling, ...boxes, other, otherSibling]) doc.nodes[item.id] = item
  const ed = new Editor(doc)
  editors.push(ed)
  const run = await openPlugin(ed, sketchBundle(`
    const sketch = require('sketch/dom')
    function onRun() {
      const d = sketch.getSelectedDocument()
      const [layer, other, child] = ${JSON.stringify([boxes[0].id, other.id, layoutChild.id])}.map(id => d.getLayerWithID(id))
      const reads = [other.index, child.index]
      const errors = []
      const check = (action, text) => {
        try { action(); errors.push(false) } catch (e) { errors.push(String(e).includes(text)) }
      }
      for (const index of [-1, 3, 1.5, '1', NaN]) {
        check(() => { layer.index = index }, 'within the sibling list')
      }
      child.moveToFront()
      other.moveToFront()
      console.log(JSON.stringify({ reads, errors, childIndex: child.index, otherIndex: other.index }))
    }
  `))
  try {
    expect(JSON.parse(run.logs[0])).toEqual({
      reads: [0, 0], errors: Array(5).fill(true), childIndex: 1, otherIndex: 1,
    })
    expect(ed.authoredDocument.nodes[group.id].children).toEqual([layoutSibling.id, layoutChild.id])
    expect(ed.authoredDocument.pages.find(page => page.id === '11111111-1111-4111-8111-111111111899')?.children)
      .toEqual([otherSibling.id, other.id])
    expect(ed.canUndo).toBe(true)
  } finally { run.close() }
})

describe('Sketch compatibility issues (#4281, #4250, #4249)', () => {
  afterEach(() => {
    for (const ed of editors.splice(0)) ed.dispose()
  })

  it('#4281 NSClassFromString reports explicit unsupported_api at call time while preserving empty-selection early exit', async () => {
    const ed = makeEditor()
    const before = ed.authoredDocument
    const bundle = sketchBundle(`
      const sketch = require('sketch')
      function onRun() {
        const sel = sketch.getSelectedDocument().selectedLayers
        if (sel.isEmpty) { sketch.UI.message('Select a layer first'); return }
        NSClassFromString('NSPasteboard').generalPasteboard()
      }
    `)
    // Empty selection exits before calling NSClassFromString.
    const emptyRun = await openPlugin(ed, bundle)
    expect(emptyRun.notifications).toEqual(['Select a layer first'])
    emptyRun.close()
    expect(ed.authoredDocument).toEqual(before)

    // With a selected layer, invoking NSClassFromString('NSPasteboard') throws explicit unsupported_api.
    const rect = node('rectangle', 0, 0, 40, 40)
    ed.change('add rect', d => { d.nodes[rect.id] = rect; d.pages[0].children.push(rect.id) })
    ed.select([rect.id])
    const snapshotBefore = ed.authoredDocument
    await expect(openPlugin(ed, bundle)).rejects.toMatchObject({
      code: 'unsupported_api',
      message: expect.stringContaining('NSPasteboard'),
    })
    expect(ed.authoredDocument).toEqual(snapshotBefore)
  })

  it('#4250 expands bounded CocoaScript @import directives and rejects traversal or missing targets', async () => {
    const ed = makeEditor()
    const manifest = {
      name: 'SelectPlus Compat',
      identifier: 'qa.sketch.selectplus',
      commands: [{ identifier: 'select-rect', name: 'Select Rectangle', script: 'select-rect.cocoascript', handler: 'onRun' }],
    }
    const bundle = buildSketchPluginBundle(
      manifest,
      new Map([
        ['select-rect.cocoascript', `
          // @import 'ignored-comment.js'
          const literal = "@import 'ignored-string.js'"
          @import 'lib/common.js';
          @import "lib/common.js"
          function onRun() {
            const page = require('sketch').getSelectedDocument().selectedPage
            new (require('sketch').ShapePath)({ parent: page, name: helperName(literal), frame: { x: 0, y: 0, width: 20, height: 20 } })
          }
        `],
        ['lib/common.js', `
          @import 'nested.js'
          function helperName() { return NESTED_LABEL }
        `],
        ['lib/nested.js', `
          @import '../select-rect.cocoascript'
          const NESTED_LABEL = 'Imported-Via-CocoaScript'
        `],
      ]),
    )
    const run = await openPlugin(ed, bundle)
    run.close()
    expect(Object.values(ed.state.doc.nodes).map(n => n.name)).toContain('Imported-Via-CocoaScript')

    // Reject path traversal outside Contents/Sketch/.
    expect(() => buildSketchPluginBundle(
      manifest,
      new Map([['select-rect.cocoascript', `@import '../outside.js'\nfunction onRun() {}`]]),
    )).toThrow(/cannot escape Contents\/Sketch/)

    // Reject missing @import target.
    expect(() => buildSketchPluginBundle(
      manifest,
      new Map([['select-rect.cocoascript', `@import 'lib/missing.js'\nfunction onRun() {}`]]),
    )).toThrow(/could not be found/)
  })

  it('#4249 exposes legacy sketch.selectedDocument and fails closed on Selection.nativeLayers', async () => {
    const ed = makeEditor()
    const rect = node('rectangle', 17, 13, 23, 23); rect.name = 'Target'
    ed.change('add rect', d => { d.nodes[rect.id] = rect; d.pages[0].children.push(rect.id) })
    ed.select([rect.id])
    const before = ed.authoredDocument

    // context.api().selectedDocument.selectedLayers.layers works cleanly.
    const okRun = await openPlugin(ed, sketchBundle(`
      function onRun(context) {
        const layers = context.api().selectedDocument.selectedLayers.layers
        console.log(JSON.stringify(layers.map(function (l) { return l.name })))
      }
    `))
    expect(JSON.parse(okRun.logs[0])).toEqual(['Target'])
    okRun.close()

    // Groupie's context.api().selectedDocument.selectedLayers.nativeLayers reports explicit unsupported_api.
    await expect(openPlugin(ed, sketchBundle(`
      function onRun(context) {
        return context.api().selectedDocument.selectedLayers.nativeLayers
      }
    `))).rejects.toMatchObject({
      code: 'unsupported_api',
      message: expect.stringContaining('nativeLayers'),
    })
    expect(ed.authoredDocument).toEqual(before)
  })
})
