import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint, type DesignDocument } from '../../model'
import { openPlugin, parsePluginManifest, type PluginBundle } from './index'

const editors: Editor[] = []

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor(document: DesignDocument) {
  const editor = new Editor(document)
  editors.push(editor)
  return editor
}

function bundle(main: string): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name: 'Color variable alpha regression', id: 'local.test.figma.color-alpha', api: '1.0.0', main: 'code.js', ui: 'ui.html',
      editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
    }),
    main,
    ui: '<p>ui</p>',
  }
}

async function startPlugin(editor: Editor, main: string) {
  const messages: unknown[] = []
  const errors: unknown[] = []
  const run = await openPlugin(editor, bundle(main), {
    onPostMessage: message => messages.push(message),
    onError: error => errors.push(error),
  })
  return { run, messages, errors }
}

function render(document: DesignDocument, width = 120, height = 40) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(document))
    return engine.render_rgba(JSON.stringify({
      pageId: document.pages[0].id, width, height, view: { x: 0, y: 0, zoom: 1 },
      transparent: true, rasterProfile: 'figma', grid: false,
    }))
  } finally {
    engine.free()
  }
}

function pixel(rgba: Uint8Array, width: number, x: number, y: number) {
  return Array.from(rgba.slice((y * width + x) * 4, (y * width + x) * 4 + 4))
}

function roundtrip(document: DesignDocument) {
  return decodeDocumentBinary(encodeDocumentBinary(document)) as DesignDocument
}

function seedPair(opacity: number) {
  const doc = blank('Variable alpha #4806')
  const target = node('rectangle', 10, 10, 30, 20)
  target.name = 'Target'
  target.fills = [paint('#ff0000')]
  target.fills[0].opacity = opacity
  const control = node('rectangle', 60, 10, 30, 20)
  control.name = 'Control'
  control.fills = [paint('#ff0000')]
  control.fills[0].opacity = opacity
  doc.nodes[target.id] = target
  doc.nodes[control.id] = control
  doc.pages[0].children = [target.id, control.id]
  return { doc, target, control }
}

const bindRedPlugin = (alpha: number) => `
  const rectangle = figma.currentPage.findOne(n => n.name === 'Target')
  const collection = figma.variables.createVariableCollection('Brand')
  const variable = figma.variables.createVariable('red', collection, 'COLOR')
  variable.setValueForMode(collection.defaultModeId, { r: 1, g: 0, b: 0, a: ${alpha} })
  const source = rectangle.fills[0]
  const bound = figma.variables.setBoundVariableForPaint(source, 'color', variable)
  rectangle.fills = [bound]
  const readback = figma.currentPage.findOne(n => n.name === 'Target').fills[0]
  figma.ui.postMessage({
    returnedOpacity: bound.opacity,
    readOpacity: readback.opacity,
    paintBound: readback.boundVariables,
    nodeBound: figma.currentPage.findOne(n => n.name === 'Target').boundVariables,
    variableId: variable.id,
    collectionId: collection.id,
  })
`

describe('#4806 semi-transparent color variable binding', () => {
  it('applies the variable alpha once for readback, pixels, undo/redo, cold reopen and unbind', async () => {
    const { doc, target, control } = seedPair(0.5)
    const editor = makeEditor(doc)
    const beforePixels = render(editor.authoredDocument)
    const beforeTarget = pixel(beforePixels, 120, 25, 20)
    const beforeControl = pixel(beforePixels, 120, 75, 20)
    expect(beforeTarget).toEqual(beforeControl)

    const { run, messages, errors } = await startPlugin(editor, bindRedPlugin(0.5))
    expect(errors).toEqual([])
    expect(run.closeMessage).toBe('')
    run.close()
    const report = messages[0] as {
      returnedOpacity: number
      readOpacity: number
      paintBound: { color: { type: string; id: string } }
      nodeBound: Record<string, unknown>
      variableId: string
      collectionId: string
    }
    expect(report.returnedOpacity).toBeCloseTo(0.5, 2)
    expect(report.readOpacity).toBeCloseTo(0.5, 2)
    expect(report.paintBound.color).toEqual({ type: 'VARIABLE_ALIAS', id: report.variableId })
    expect(report.paintBound).not.toHaveProperty('opacity')
    expect(report.nodeBound['fills.0.color']).toEqual({ type: 'VARIABLE_ALIAS', id: report.variableId })
    expect(editor.authoredDocument.nodes[target.id].bindings).toEqual({ 'fills.0.color': report.variableId })
    expect(editor.authoredDocument.nodes[control.id].bindings ?? {}).toEqual({})

    const boundPixels = render(editor.authoredDocument)
    const boundTarget = pixel(boundPixels, 120, 25, 20)
    expect(boundTarget).toEqual(beforeTarget)
    expect(boundTarget).toEqual(pixel(boundPixels, 120, 75, 20))

    editor.undo()
    expect(editor.authoredDocument.nodes[target.id].bindings ?? {}).toEqual({})
    expect(pixel(render(editor.authoredDocument), 120, 25, 20)).toEqual(beforeTarget)
    editor.redo()
    expect(editor.authoredDocument.nodes[target.id].bindings).toEqual({ 'fills.0.color': report.variableId })
    expect(pixel(render(editor.authoredDocument), 120, 25, 20)).toEqual(beforeTarget)

    const cold = roundtrip(editor.authoredDocument)
    expect(pixel(render(cold), 120, 25, 20)).toEqual(beforeTarget)
    const coldEditor = makeEditor(cold)
    const coldRead = await startPlugin(coldEditor, `
      const rectangle = figma.currentPage.findOne(n => n.name === 'Target')
      figma.ui.postMessage({ opacity: rectangle.fills[0].opacity, paintBound: rectangle.fills[0].boundVariables })
    `)
    expect(coldRead.errors).toEqual([])
    coldRead.run.close()
    const coldReport = coldRead.messages[0] as { opacity: number; paintBound: { color: { type: string; id: string } } }
    expect(coldReport.opacity).toBeCloseTo(0.5, 2)
    expect(coldReport.paintBound.color.id).toBe(report.variableId)

    const unbound = await startPlugin(editor, `
      const rectangle = figma.currentPage.findOne(n => n.name === 'Target')
      const source = rectangle.fills[0]
      rectangle.fills = [figma.variables.setBoundVariableForPaint(source, 'color', null)]
      figma.ui.postMessage({ opacity: rectangle.fills[0].opacity, paintBound: rectangle.fills[0].boundVariables })
    `)
    expect(unbound.errors).toEqual([])
    unbound.run.close()
    expect(unbound.messages[0]).toEqual({ opacity: 0.5, paintBound: undefined })
    expect(editor.authoredDocument.nodes[target.id].bindings ?? {}).toEqual({})
    expect(pixel(render(editor.authoredDocument), 120, 25, 20)).toEqual(beforeTarget)
    editor.undo()
    expect(editor.authoredDocument.nodes[target.id].bindings).toEqual({ 'fills.0.color': report.variableId })
    expect(pixel(render(editor.authoredDocument), 120, 25, 20)).toEqual(beforeTarget)
  })

  it('keeps fully transparent, opaque and mode-switched color variables exact once', async () => {
    for (const alpha of [0, 0.5, 1]) {
      const { doc } = seedPair(alpha)
      const editor = makeEditor(doc)
      const beforePixels = render(editor.authoredDocument)
      const { run, messages, errors } = await startPlugin(editor, bindRedPlugin(alpha))
      expect(errors).toEqual([])
      run.close()
      const report = messages[0] as { returnedOpacity: number; readOpacity: number }
      expect(report.returnedOpacity).toBeCloseTo(alpha, 2)
      expect(report.readOpacity).toBeCloseTo(alpha, 2)
      expect(render(editor.authoredDocument)).toEqual(beforePixels)
      const cold = roundtrip(editor.authoredDocument)
      expect(render(cold)).toEqual(beforePixels)
      const coldRead = await startPlugin(makeEditor(cold), `
        const rectangle = figma.currentPage.findOne(n => n.name === 'Target')
        figma.ui.postMessage({ opacity: rectangle.fills[0].opacity })
      `)
      expect(coldRead.errors).toEqual([])
      coldRead.run.close()
      expect((coldRead.messages[0] as { opacity: number }).opacity).toBeCloseTo(alpha, 2)
    }

    const { doc } = seedPair(0.5)
    const modeControl = node('rectangle', 90, 10, 30, 20)
    modeControl.name = 'Quarter control'
    modeControl.fills = [paint('#ff0000')]
    modeControl.fills[0].opacity = 0.25
    doc.nodes[modeControl.id] = modeControl
    doc.pages[0].children.push(modeControl.id)
    const editor = makeEditor(doc)
    const quarterPixels = render(editor.authoredDocument)
    const quarterTarget = pixel(quarterPixels, 120, 105, 20)
    const { run, messages, errors } = await startPlugin(editor, `
      const rectangle = figma.currentPage.findOne(n => n.name === 'Target')
      const collection = figma.variables.createVariableCollection('Theme')
      const originalMode = collection.defaultModeId
      collection.renameMode(originalMode, 'Light')
      const darkMode = collection.addMode('Dark')
      const variable = figma.variables.createVariable('red', collection, 'COLOR')
      variable.setValueForMode(originalMode, { r: 1, g: 0, b: 0, a: 0.5 })
      variable.setValueForMode(darkMode, { r: 1, g: 0, b: 0, a: 0.25 })
      const source = rectangle.fills[0]
      rectangle.fills = [figma.variables.setBoundVariableForPaint(source, 'color', variable)]
      figma.ui.postMessage({
        opacity: figma.currentPage.findOne(n => n.name === 'Target').fills[0].opacity,
        collectionId: collection.id,
      })
    `)
    expect(errors).toEqual([])
    run.close()
    expect((messages[0] as { opacity: number }).opacity).toBeCloseTo(0.5, 2)
    const beforeSwitch = render(editor.authoredDocument)
    expect(pixel(beforeSwitch, 120, 25, 20)).toEqual(pixel(beforeSwitch, 120, 75, 20))
    const collectionId = (messages[0] as { collectionId: string }).collectionId
    editor.change('Dark mode', draft => {
      draft.designSystem!.activeModes = { [collectionId]: 'Dark' }
    })
    const switched = render(editor.authoredDocument)
    expect(pixel(switched, 120, 25, 20)).toEqual(quarterTarget)
    expect(render(roundtrip(editor.authoredDocument))).toEqual(switched)
    const cold = makeEditor(roundtrip(editor.authoredDocument))
    const readback = await startPlugin(cold, `
      const rectangle = figma.currentPage.findOne(n => n.name === 'Target')
      figma.ui.postMessage({ opacity: rectangle.fills[0].opacity, color: rectangle.fills[0].color })
    `)
    expect(readback.errors).toEqual([])
    readback.run.close()
    const read = readback.messages[0] as { opacity: number; color: { r: number; g: number; b: number } }
    expect(read.opacity).toBeCloseTo(0.25, 2)
    expect(read.color.r).toBeCloseTo(1, 2)
    expect(read.color.g).toBeCloseTo(0, 2)
    expect(read.color.b).toBeCloseTo(0, 2)
  })

  it('resolves color variable aliases with a single alpha when binding', async () => {
    const { doc } = seedPair(0.5)
    const editor = makeEditor(doc)
    const beforePixels = render(editor.authoredDocument)
    const beforeTarget = pixel(beforePixels, 120, 25, 20)
    const { run, messages, errors } = await startPlugin(editor, `
      const rectangle = figma.currentPage.findOne(n => n.name === 'Target')
      const collection = figma.variables.createVariableCollection('Alias')
      const base = figma.variables.createVariable('base red', collection, 'COLOR')
      base.setValueForMode(collection.defaultModeId, { r: 1, g: 0, b: 0, a: 0.5 })
      const alias = figma.variables.createVariable('alias red', collection, 'COLOR')
      alias.setValueForMode(collection.defaultModeId, figma.variables.createVariableAlias(base))
      const source = rectangle.fills[0]
      rectangle.fills = [figma.variables.setBoundVariableForPaint(source, 'color', alias)]
      const readback = figma.currentPage.findOne(n => n.name === 'Target').fills[0]
      figma.ui.postMessage({ opacity: readback.opacity, boundId: readback.boundVariables.color.id, aliasId: alias.id })
    `)
    expect(errors).toEqual([])
    run.close()
    const report = messages[0] as { opacity: number; boundId: string; aliasId: string }
    expect(report.opacity).toBeCloseTo(0.5, 2)
    expect(report.boundId).toBe(report.aliasId)
    expect(editor.authoredDocument.nodes[Object.values(editor.authoredDocument.nodes).find(n => n.name === 'Target')!.id].bindings)
      .toEqual({ 'fills.0.color': report.aliasId })
    const after = render(editor.authoredDocument)
    expect(pixel(after, 120, 25, 20)).toEqual(beforeTarget)
    expect(pixel(after, 120, 25, 20)).toEqual(pixel(after, 120, 75, 20))
    const cold = roundtrip(editor.authoredDocument)
    expect(render(cold)).toEqual(after)
    const coldRun = await startPlugin(makeEditor(cold), `
      const rectangle = figma.currentPage.findOne(n => n.name === 'Target')
      figma.ui.postMessage({ opacity: rectangle.fills[0].opacity, boundId: rectangle.fills[0].boundVariables.color.id, color: rectangle.fills[0].color })
    `)
    expect(coldRun.errors).toEqual([])
    coldRun.run.close()
    const coldReport = coldRun.messages[0] as { opacity: number; boundId: string; color: { r: number; g: number; b: number } }
    expect(coldReport.opacity).toBeCloseTo(0.5, 2)
    expect(coldReport.boundId).toBe(report.aliasId)
    expect(coldReport.color.r).toBeCloseTo(1, 2)
    expect(coldReport.color.g).toBeCloseTo(0, 2)
    expect(coldReport.color.b).toBeCloseTo(0, 2)
  })

  it('keeps explicit opacity bindings separate and preserves Display P3 colors', async () => {
    const doc = blank('Explicit opacity binding')
    const opacityTarget = node('rectangle', 60, 10, 30, 20)
    opacityTarget.name = 'Opacity target'
    opacityTarget.fills = [paint('#0000ff')]
    const opacityControl = node('rectangle', 10, 10, 30, 20)
    opacityControl.name = 'Opacity control'
    opacityControl.fills = [paint('#0000ff')]
    opacityControl.fills[0].opacity = 0.5
    doc.nodes[opacityTarget.id] = opacityTarget
    doc.nodes[opacityControl.id] = opacityControl
    doc.pages[0].children = [opacityTarget.id, opacityControl.id]
    const editor = makeEditor(doc)
    const controlPixel = pixel(render(editor.authoredDocument), 120, 25, 20)
    const { run, messages, errors } = await startPlugin(editor, `
      const target = figma.currentPage.findOne(n => n.name === 'Opacity target')
      const collection = figma.variables.createVariableCollection('Opacity')
      const fade = figma.variables.createVariable('fade', collection, 'FLOAT')
      fade.setValueForMode(collection.defaultModeId, 0.5)
      const source = target.fills[0]
      target.fills = [figma.variables.setBoundVariableForPaint(source, 'opacity', fade)]
      const readback = figma.currentPage.findOne(n => n.name === 'Opacity target').fills[0]
      figma.ui.postMessage({
        opacity: readback.opacity,
        paintBound: readback.boundVariables,
        color: readback.color,
        nodeBound: figma.currentPage.findOne(n => n.name === 'Opacity target').boundVariables,
      })
    `)
    expect(errors).toEqual([])
    run.close()
    const report = messages[0] as {
      opacity: number
      paintBound: { opacity: { type: string; id: string } }
      color: { r: number; g: number; b: number }
      nodeBound: Record<string, unknown>
    }
    expect(report.opacity).toBeCloseTo(0.5, 2)
    expect(report.paintBound.opacity.type).toBe('VARIABLE_ALIAS')
    expect(report.paintBound).not.toHaveProperty('color')
    expect(report.color).toMatchObject({ r: 0, g: 0, b: 1 })
    expect(report.nodeBound['fills.0.opacity']).toEqual({ type: 'VARIABLE_ALIAS', id: report.paintBound.opacity.id })
    expect(report.nodeBound['fills.0.color']).toBeUndefined()
    expect(editor.authoredDocument.nodes[opacityTarget.id].bindings).toEqual({ 'fills.0.opacity': report.paintBound.opacity.id })
    expect(pixel(render(editor.authoredDocument), 120, 75, 20)).toEqual(controlPixel)

    const p3 = blank('Display P3 variable alpha')
    p3.schemaVersion = 3
    p3.rasterProfile = 'figma'
    p3.colorManagement = { documentSpace: 'display-p3', referenceWhiteNits: 203, peakLuminanceNits: 203 }
    const p3Target = node('rectangle', 10, 10, 30, 20)
    p3Target.name = 'Target'
    p3Target.fills = [paint('color(display-p3 1 0 0 / 0.5)')]
    const p3Control = node('rectangle', 60, 10, 30, 20)
    p3Control.name = 'Control'
    p3Control.fills = [paint('color(display-p3 1 0 0 / 0.5)')]
    p3.nodes[p3Target.id] = p3Target
    p3.nodes[p3Control.id] = p3Control
    p3.pages[0].children = [p3Target.id, p3Control.id]
    const p3Editor = makeEditor(p3)
    const p3Before = render(p3Editor.authoredDocument)
    expect(pixel(p3Before, 120, 25, 20)).toEqual(pixel(p3Before, 120, 75, 20))
    const p3Run = await startPlugin(p3Editor, bindRedPlugin(0.5))
    expect(p3Run.errors).toEqual([])
    p3Run.run.close()
    const p3Report = p3Run.messages[0] as { readOpacity: number; paintBound: { color: { type: string; id: string } } }
    expect(p3Report.readOpacity).toBeCloseTo(0.5, 2)
    const p3After = render(p3Editor.authoredDocument)
    expect(pixel(p3After, 120, 25, 20)).toEqual(pixel(p3Before, 120, 25, 20))
    expect(render(roundtrip(p3Editor.authoredDocument))).toEqual(p3After)
    const p3Read = await startPlugin(makeEditor(roundtrip(p3Editor.authoredDocument)), `
      const rectangle = figma.currentPage.findOne(n => n.name === 'Target')
      figma.ui.postMessage({ opacity: rectangle.fills[0].opacity, color: rectangle.fills[0].color })
    `)
    expect(p3Read.errors).toEqual([])
    p3Read.run.close()
    const p3ReadReport = p3Read.messages[0] as { opacity: number; color: { r: number; g: number; b: number } }
    expect(p3ReadReport.opacity).toBeCloseTo(0.5, 2)
    expect(p3ReadReport.color.r).toBeCloseTo(1, 2)
    expect(p3ReadReport.color.g).toBeCloseTo(0, 2)
    expect(p3ReadReport.color.b).toBeCloseTo(0, 2)
  })

  it('keeps color alpha and explicit opacity variable bindings independent', async () => {
    const doc = blank('Color and opacity bindings')
    const target = node('rectangle', 10, 10, 30, 20)
    target.name = 'Target'
    target.fills = [paint('#ff0000')]
    target.fills[0].opacity = 0.25
    const control = node('rectangle', 60, 10, 30, 20)
    control.name = 'Control'
    control.fills = [paint('#ff0000')]
    control.fills[0].opacity = 0.25
    const eighthControl = node('rectangle', 90, 10, 30, 20)
    eighthControl.name = 'Eighth control'
    eighthControl.fills = [paint('#ff0000')]
    eighthControl.fills[0].opacity = 0.125
    doc.nodes[target.id] = target
    doc.nodes[control.id] = control
    doc.nodes[eighthControl.id] = eighthControl
    doc.pages[0].children = [target.id, control.id, eighthControl.id]
    const editor = makeEditor(doc)
    const before = render(editor.authoredDocument)
    const beforeTarget = pixel(before, 120, 25, 20)
    expect(beforeTarget).toEqual(pixel(before, 120, 75, 20))
    expect(beforeTarget).not.toEqual(pixel(before, 120, 105, 20))
    const { run, messages, errors } = await startPlugin(editor, `
      const target = figma.currentPage.findOne(n => n.name === 'Target')
      const collection = figma.variables.createVariableCollection('Dual')
      const red = figma.variables.createVariable('red', collection, 'COLOR')
      red.setValueForMode(collection.defaultModeId, { r: 1, g: 0, b: 0, a: 0.5 })
      const fade = figma.variables.createVariable('fade', collection, 'FLOAT')
      fade.setValueForMode(collection.defaultModeId, 0.5)
      const source = target.fills[0]
      const withColor = figma.variables.setBoundVariableForPaint(source, 'color', red)
      const both = figma.variables.setBoundVariableForPaint(withColor, 'opacity', fade)
      target.fills = [both]
      const readback = figma.currentPage.findOne(n => n.name === 'Target').fills[0]
      figma.ui.postMessage({
        opacity: readback.opacity,
        color: readback.color,
        bound: readback.boundVariables,
        nodeBound: figma.currentPage.findOne(n => n.name === 'Target').boundVariables,
        redId: red.id,
        fadeId: fade.id,
        modeId: collection.defaultModeId,
      })
    `)
    expect(errors).toEqual([])
    run.close()
    const report = messages[0] as {
      opacity: number
      color: { r: number; g: number; b: number }
      bound: { color: { type: string; id: string }; opacity: { type: string; id: string } }
      nodeBound: Record<string, unknown>
      redId: string
      fadeId: string
      modeId: string
    }
    expect(report.opacity).toBeCloseTo(0.25, 2)
    expect(report.color).toMatchObject({ r: 1, g: 0, b: 0 })
    expect(report.bound.color).toEqual({ type: 'VARIABLE_ALIAS', id: report.redId })
    expect(report.bound.opacity).toEqual({ type: 'VARIABLE_ALIAS', id: report.fadeId })
    expect(report.nodeBound['fills.0.color']).toEqual({ type: 'VARIABLE_ALIAS', id: report.redId })
    expect(report.nodeBound['fills.0.opacity']).toEqual({ type: 'VARIABLE_ALIAS', id: report.fadeId })
    expect(editor.authoredDocument.nodes[target.id].bindings).toEqual({
      'fills.0.color': report.redId,
      'fills.0.opacity': report.fadeId,
    })
    const after = render(editor.authoredDocument)
    expect(pixel(after, 120, 25, 20)).toEqual(beforeTarget)
    expect(pixel(after, 120, 25, 20)).toEqual(pixel(after, 120, 75, 20))
    expect(pixel(after, 120, 25, 20)).not.toEqual(pixel(after, 120, 105, 20))

    const cold = roundtrip(editor.authoredDocument)
    expect(render(cold)).toEqual(after)
    const coldRead = await startPlugin(makeEditor(cold), `
      const rectangle = figma.currentPage.findOne(n => n.name === 'Target')
      figma.ui.postMessage({ opacity: rectangle.fills[0].opacity, bound: rectangle.fills[0].boundVariables })
    `)
    expect(coldRead.errors).toEqual([])
    coldRead.run.close()
    const coldReport = coldRead.messages[0] as { opacity: number; bound: typeof report.bound }
    expect(coldReport.opacity).toBeCloseTo(0.25, 2)
    expect(coldReport.bound).toEqual(report.bound)

    editor.change('Fade variable', draft => {
      draft.designSystem!.variables[report.fadeId].values[report.modeId] = 0.25
    })
    const faded = render(editor.authoredDocument)
    expect(pixel(faded, 120, 25, 20)).toEqual(pixel(faded, 120, 105, 20))
    editor.undo()
    expect(pixel(render(editor.authoredDocument), 120, 25, 20)).toEqual(beforeTarget)
    editor.redo()
    expect(pixel(render(editor.authoredDocument), 120, 25, 20)).toEqual(pixel(faded, 120, 105, 20))

    const detached = await startPlugin(editor, `
      const rectangle = figma.currentPage.findOne(n => n.name === 'Target')
      const source = rectangle.fills[0]
      rectangle.fills = [figma.variables.setBoundVariableForPaint(source, 'opacity', null)]
      figma.ui.postMessage({ opacity: rectangle.fills[0].opacity, bound: rectangle.fills[0].boundVariables })
    `)
    expect(detached.errors).toEqual([])
    detached.run.close()
    const detachedReport = detached.messages[0] as { opacity: number; bound: { color: { type: string; id: string } } }
    expect(detachedReport.opacity).toBeCloseTo(0.125, 2)
    expect(detachedReport.bound).toEqual({ color: { type: 'VARIABLE_ALIAS', id: report.redId } })
    expect(editor.authoredDocument.nodes[target.id].bindings).toEqual({ 'fills.0.color': report.redId })
    expect(pixel(render(editor.authoredDocument), 120, 25, 20)).toEqual(pixel(faded, 120, 105, 20))
  })
})
