import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, defaultLayout, node } from '../../model'
import { openPlugin, type PluginPromptRequest, type PluginPromptResult } from './index'
import { memoryPluginStorage } from './client-storage'
import { buildSketchPluginBundle } from './sketch-plugin'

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

describe('Sketch plugin compatibility fixes (#2168)', () => {
  afterEach(() => {
    for (const ed of editors.splice(0)) ed.dispose()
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

it('keeps strict Sketch index writes, cross-page writes, and auto-layout reorders out of history', async () => {
  const doc = blank(), group = node('frame'), layoutChild = node('rectangle')
  const boxes = [node('rectangle'), node('rectangle')]
  const other = node('rectangle')
  group.layout = { ...defaultLayout(), mode: 'horizontal' }
  group.children = [layoutChild.id]
  doc.pages[0].children = [...boxes.map(box => box.id), group.id]
  doc.pages.push({ ...doc.pages[0], id: 'other-page', name: 'Other', children: [other.id] })
  for (const item of [group, layoutChild, ...boxes, other]) doc.nodes[item.id] = item
  const ed = new Editor(doc)
  editors.push(ed)
  const before = ed.authoredDocument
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
      check(() => { other.index = 0 }, 'not on the current page')
      check(() => other.moveToBack(), 'not on the current page')
      check(() => { child.index = 0 }, 'auto-layout containers')
      check(() => child.moveToFront(), 'auto-layout containers')
      console.log(JSON.stringify({ reads, errors }))
    }
  `))
  try {
    expect(JSON.parse(run.logs[0])).toEqual({ reads: [0, 0], errors: Array(9).fill(true) })
    expect(ed.authoredDocument).toEqual(before)
    expect(ed.canUndo).toBe(false)
  } finally { run.close() }
})
