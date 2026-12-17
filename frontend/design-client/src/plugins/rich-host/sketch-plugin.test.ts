import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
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

  it('Page.canvasLevelFrames returns top-level page frames read-only, including inactive and empty pages (#3855)', async () => {
    const doc = blank('Sketch Canvas Frames')
    doc.schemaVersion = 38
    const activePage = doc.pages[0]
    activePage.name = 'Normal'
    const inactivePage = { ...activePage, id: 'page-inactive', name: 'Inactive', children: [] as string[] }
    const emptyPage = { ...activePage, id: 'page-empty', name: 'Empty', children: [] as string[] }
    doc.pages.push(inactivePage, emptyPage)

    const normalFrame = node('frame', 0, 0, 200, 200)
    normalFrame.name = 'Normal Frame'
    const normalGraphic = node('frame', 240, 0, 200, 200)
    normalGraphic.name = 'Normal Graphic'
    normalGraphic.graphic = true
    const normalGroup = node('group', 0, 240, 120, 120)
    normalGroup.name = 'Normal Group'
    const normalRect = node('rectangle', 480, 0, 40, 40)
    normalRect.name = 'Normal Rect'
    const nestedFrame = node('frame', 10, 10, 100, 100)
    nestedFrame.name = 'Nested Frame'
    const nestedRect = node('rectangle', 4, 4, 12, 12)
    nestedRect.name = 'Nested Rect'
    nestedFrame.children = [nestedRect.id]
    normalFrame.children = [nestedFrame.id]

    const inactiveFrame = node('frame', 0, 0, 180, 180)
    inactiveFrame.name = 'Inactive Frame'
    const inactiveNested = node('frame', 12, 12, 80, 80)
    inactiveNested.name = 'Inactive Nested Frame'
    inactiveFrame.children = [inactiveNested.id]

    Object.assign(doc.nodes, {
      [normalFrame.id]: normalFrame,
      [normalGraphic.id]: normalGraphic,
      [normalGroup.id]: normalGroup,
      [normalRect.id]: normalRect,
      [nestedFrame.id]: nestedFrame,
      [nestedRect.id]: nestedRect,
      [inactiveFrame.id]: inactiveFrame,
      [inactiveNested.id]: inactiveNested,
    })
    activePage.children = [normalFrame.id, normalGraphic.id, normalGroup.id, normalRect.id]
    inactivePage.children = [inactiveFrame.id]

    const ed = new Editor(doc)
    editors.push(ed)
    ed.select([normalFrame.id, normalRect.id])
    const before = ed.authoredDocument
    const revision = ed.state.version
    const page = ed.state.page
    const selection = [...ed.state.selection]
    const run = await openPlugin(
      ed,
      sketchBundle(`
        const sketch = require('sketch')
        function onRun() {
          const doc = sketch.getSelectedDocument()
          const pages = doc.pages
          function summarize(page) {
            const frames = page.canvasLevelFrames
            const found = sketch.find('Artboard', page)
            return {
              array: Array.isArray(frames),
              frames: frames.map(function (frame) { return { id: frame.id, name: frame.name, type: frame.type } }),
              found: found.map(function (frame) { return frame.id }),
              selected: page.selected,
            }
          }
          const beforePage = doc.selectedPage.id
          const normal = summarize(pages[0])
          const afterNormal = doc.selectedPage.id
          const inactive = summarize(pages[1])
          const afterInactive = doc.selectedPage.id
          const empty = summarize(pages[2])
          const afterEmpty = doc.selectedPage.id
          console.log(JSON.stringify({ selectedPages: [beforePage, afterNormal, afterInactive, afterEmpty] }))
          console.log(JSON.stringify({ array: normal.array, frames: normal.frames }))
          console.log(JSON.stringify({ found: normal.found, selected: normal.selected }))
          console.log(JSON.stringify({ array: inactive.array, frames: inactive.frames }))
          console.log(JSON.stringify({ found: inactive.found, selected: inactive.selected }))
          console.log(JSON.stringify({ array: empty.array, frames: empty.frames }))
          console.log(JSON.stringify({ found: empty.found, selected: empty.selected }))
        }
      `),
    )
    const logs = run.logs.map(line => JSON.parse(line))
    expect(logs[0]).toEqual({ selectedPages: [page, page, page, page] })
    expect(logs[1]).toEqual({
      array: true,
      frames: [
        { id: normalFrame.id, name: 'Normal Frame', type: 'Artboard' },
        { id: normalGraphic.id, name: 'Normal Graphic', type: 'Artboard' },
      ],
    })
    expect(logs[2]).toEqual({ found: [normalFrame.id, normalGraphic.id], selected: true })
    expect(logs[3]).toEqual({
      array: true,
      frames: [{ id: inactiveFrame.id, name: 'Inactive Frame', type: 'Artboard' }],
    })
    expect(logs[4]).toEqual({ found: [inactiveFrame.id], selected: false })
    expect(logs[5]).toEqual({ array: true, frames: [] })
    expect(logs[6]).toEqual({ found: [], selected: false })
    expect(ed.authoredDocument).toBe(before)
    expect(ed.state.version).toBe(revision)
    expect(ed.state.page).toBe(page)
    expect(ed.state.selection).toEqual(selection)
    expect(ed.canUndo).toBe(false)
    run.close()
  })
})
