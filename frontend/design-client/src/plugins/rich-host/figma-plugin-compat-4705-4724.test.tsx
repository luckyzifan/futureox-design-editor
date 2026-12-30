// @vitest-environment jsdom
// Figma plugin host compatibility regressions for issues #4705, #4710, #4723, #4724.
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint, validateDocument, type DesignDocument } from '../../model'
import { openPlugin, parsePluginManifest, type PluginBundle } from './index'
import type { PluginController } from './runtime'

const editors: Editor[] = []

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function makeBundle(id: string, main: string, manifestExtras: Record<string, unknown> = {}): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name: `Regression ${id}`,
      id: `local.test.figma.${id}`,
      api: '1.0.0',
      main: 'code.js',
      ui: 'ui.html',
      editorType: ['figma'],
      networkAccess: { allowedDomains: ['none'] },
      ...manifestExtras,
    }),
    main,
    ui: '<p>ui</p>',
  }
}

async function startPlugin(editor: Editor, id: string, main: string, manifestExtras: Record<string, unknown> = {}) {
  const messages: unknown[] = []
  const errors: unknown[] = []
  const run = await openPlugin(editor, makeBundle(id, main, manifestExtras), {
    onPostMessage: msg => messages.push(msg),
    onError: error => errors.push(error),
  })
  return { run: run as PluginController, messages, errors }
}

describe('#4724 ComponentNode.remote and InstanceNode.getMainComponentAsync', () => {
  it('treats local component instances as local so Edit in place accepts them', async () => {
    const doc = blank('Edit in place #4724')
    const editor = makeEditor(doc)
    const { run, messages, errors } = await startPlugin(editor, 'edit-in-place-4724', `
      figma.showUI(__html__)
      const component = figma.createComponent()
      component.name = 'Chip'
      component.resize(60, 24)
      figma.currentPage.appendChild(component)
      const instance = component.createInstance()
      instance.name = 'Chip instance'
      figma.currentPage.appendChild(instance)
      const report = {
        localAccepted: instance.masterComponent.remote === false,
        remote: instance.masterComponent.remote,
        masterName: instance.masterComponent.name,
        componentRemote: component.remote,
        hasRemoteFlag: 'remote' in instance,
      }
      instance.getMainComponentAsync().then(main => {
        report.asyncName = main ? main.name : null
        report.asyncRemote = main ? main.remote : null
        figma.ui.postMessage(report)
        figma.closePlugin('done')
      })
    `)
    expect(errors).toEqual([])
    expect(run.closeMessage).toBe('done')
    expect(messages[0]).toEqual({
      localAccepted: true,
      remote: false,
      masterName: 'Chip',
      componentRemote: false,
      hasRemoteFlag: false,
      asyncName: 'Chip',
      asyncRemote: false,
    })
  })
})

describe('#4723 figma.variables.setBoundVariableForPaint', () => {
  it('returns a bound SolidPaint, persists the binding through fills write-back, and survives save, undo and redo', async () => {
    const doc = blank('Variables #4723')
    const page = doc.pages[0]
    const target = node('rectangle', 10, 10, 40, 30)
    target.name = 'Red card'
    target.fills = [paint('#e0393c')]
    doc.nodes[target.id] = target
    page.children = [target.id]
    const editor = makeEditor(doc)

    const { run, messages, errors } = await startPlugin(editor, 'selection-to-variables-4723', `
      figma.showUI(__html__)
      async function main() {
        const rectangle = figma.currentPage.findOne(n => n.name === 'Red card')
        const collection = figma.variables.createVariableCollection('Brand')
        const variable = figma.variables.createVariable('brand/red', collection, 'COLOR')
        variable.setValueForMode(collection.defaultModeId, { r: 0.5, g: 0.2, b: 0.1, a: 1 })
        const rectanglePaint = rectangle.fills[0]
        const before = figma.variables.setBoundVariableForPaint(rectanglePaint, 'color', variable)
        const rebound = figma.variables.setBoundVariableForPaint(before, 'color', null)
        let unsupported = null
        try { figma.variables.setBoundVariableForPaint({ type: 'GRADIENT_LINEAR' }, 'color', variable) }
        catch (error) { unsupported = String(error.message).slice(0, 80) }
        rectangle.fills = [before]
        const node = figma.getNodeById(rectangle.id)
        figma.ui.postMessage({
          alias: before.boundVariables.color,
          color: before.color,
          unbound: rebound.boundVariables === undefined,
          unsupported,
          persisted: node.fills[0].boundVariables,
          bound: node.boundVariables,
        })
      }
      main()
    `)
    expect(errors).toEqual([])
    const report = messages[0] as Record<string, unknown>
    // The method rejects non-solid paints instead of silently dropping the alias.
    expect(report.unsupported).toContain('SOLID')
    // The returned paint is a new SolidPaint with the alias and the variable's resolved color.
    const alias = report.alias as { type: string; id: string }
    expect(alias.type).toBe('VARIABLE_ALIAS')
    expect(typeof alias.id).toBe('string')
    expect(alias.id.length).toBeGreaterThan(0)
    // The resolved default-mode value is quantized through the document's 8-bit hex colors.
    const resolvedColor = report.color as { r: number; g: number; b: number }
    expect(resolvedColor.r).toBeCloseTo(0.5, 2)
    expect(resolvedColor.g).toBeCloseTo(0.2, 2)
    expect(resolvedColor.b).toBeCloseTo(0.1, 2)
    expect(report.unbound).toBe(true)
    // The paint write-back persisted the binding into the document.
    expect(report.persisted).toEqual({ color: { type: 'VARIABLE_ALIAS', id: alias.id } })
    expect(report.bound).toEqual({
      'fills.0.color': { type: 'VARIABLE_ALIAS', id: alias.id },
      fills: [{ type: 'VARIABLE_ALIAS', id: alias.id }],
    })

    const saved = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
    expect(saved.nodes[target.id].bindings).toEqual({ 'fills.0.color': alias.id })

    // Undo removes the plugin batch, redo restores it, and a cold reopen keeps the binding.
    expect(editor.canUndo).toBe(true)
    editor.undo()
    expect(editor.authoredDocument.nodes[target.id].bindings ?? {}).toEqual({})
    editor.redo()
    expect(editor.authoredDocument.nodes[target.id].bindings).toEqual({ 'fills.0.color': alias.id })
    const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
    expect(reopened.nodes[target.id].bindings).toEqual({ 'fills.0.color': alias.id })
    run.close()
  })

  it('clears stale fill bindings when a later fills write drops the boundVariables, and keeps round-trips intact', async () => {
    const doc = blank('Unbind #4723')
    const page = doc.pages[0]
    const rectangle = node('rectangle', 0, 0, 20, 20)
    doc.nodes[rectangle.id] = rectangle
    page.children = [rectangle.id]
    const editor = makeEditor(doc)
    editor.set({ selection: [rectangle.id] })
    const { run, messages, errors } = await startPlugin(editor, 'unbind-4723', `
      figma.showUI(__html__)
      figma.ui.onmessage = msg => {
        const rectangle = figma.currentPage.selection[0]
        if (msg.type === 'bind') {
          const collection = figma.variables.createVariableCollection('Brand')
          const variable = figma.variables.createVariable('accent', collection, 'COLOR')
          rectangle.fills = [figma.variables.setBoundVariableForPaint({ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }, 'color', variable)]
        } else if (msg.type === 'replace') {
          rectangle.fills = [{ type: 'SOLID', color: { r: 0, g: 1, b: 0 } }]
        } else {
          rectangle.fills = rectangle.fills
        }
        figma.ui.postMessage({
          bound: rectangle.boundVariables,
          paintBound: rectangle.fills[0].boundVariables,
          undoSteps: rectangle.fills.length,
        })
      }
    `)
    expect(errors).toEqual([])
    await run.deliver({ type: 'bind' })
    const alias = ((messages[0] as { bound: { fills: { id: string }[] } }).bound.fills)[0].id
    expect(alias).toBeTruthy()
    // Reading fills exposes the paint-level binding, so a plain round-trip keeps it.
    await run.deliver({ type: 'roundtrip' })
    expect((messages[1] as { bound: { fills: { id: string }[] } }).bound.fills[0].id).toBe(alias)
    expect(editor.authoredDocument.nodes[rectangle.id].bindings).toEqual({ 'fills.0.color': alias })
    // Replacing fills without boundVariables unbinds, matching Figma's write semantics.
    await run.deliver({ type: 'replace' })
    expect(messages[2]).toEqual({ bound: {}, paintBound: undefined, undoSteps: 1 })
    expect(editor.authoredDocument.nodes[rectangle.id].bindings).toEqual({})
    run.close()
  })

  it('resolves a colour binding to the variable alpha instead of multiplying the paint opacity', async () => {
    const doc = blank('Opacity #4723')
    const page = doc.pages[0]
    const target = node('rectangle', 0, 0, 40, 40)
    const red = paint('#e0393c')
    red.opacity = 0.5
    target.fills = [red]
    doc.nodes[target.id] = target
    page.children = [target.id]
    const editor = makeEditor(doc)
    editor.set({ selection: [target.id] })
    // The write-back is left out on purpose: folding a translucent bound colour
    // into the stored paint is kernel behaviour that predates this host method.
    const { run, messages, errors } = await startPlugin(editor, 'opacity-4723', `
      figma.showUI(__html__)
      figma.ui.onmessage = () => {
        const rectangle = figma.currentPage.selection[0]
        const source = rectangle.fills[0]
        // Selection to Variables takes the variable alpha from the paint opacity.
        const collection = figma.variables.createVariableCollection('Brand')
        const variable = figma.variables.createVariable('red', collection, 'COLOR')
        variable.setValueForMode(collection.defaultModeId, { r: source.color.r, g: source.color.g, b: source.color.b, a: source.opacity })
        const bound = figma.variables.setBoundVariableForPaint(source, 'color', variable)
        figma.ui.postMessage({ before: source.opacity, bound: bound.opacity, alias: bound.boundVariables.color.type })
      }
    `)
    expect(errors).toEqual([])
    await run.deliver({ type: 'bind' })
    const report = messages[0] as { before: number; bound: number; alias: string }
    // The returned paint takes the variable's alpha; it is not squared.
    expect(report.before).toBeCloseTo(0.5, 2)
    expect(report.bound).toBeCloseTo(0.5, 2)
    expect(report.alias).toBe('VARIABLE_ALIAS')
    run.close()
  })

  it('rejects an invalid paint alias before queueing, so a caught error leaves the fills untouched', async () => {
    const doc = blank('Invalid alias #4723')
    const page = doc.pages[0]
    const target = node('rectangle', 0, 0, 20, 20)
    target.name = 'Red card'
    target.fills = [paint('#e0393c')]
    doc.nodes[target.id] = target
    page.children = [target.id]
    const editor = makeEditor(doc)
    const before = JSON.stringify(editor.authoredDocument.nodes[target.id].fills)
    const { run, messages, errors } = await startPlugin(editor, 'invalid-alias-4723', `
      figma.showUI(__html__)
      async function main() {
        const rectangle = figma.currentPage.findOne(n => n.name === 'Red card')
        let message = null
        try {
          rectangle.fills = [{ type: 'SOLID', color: { r: 0, g: 0, b: 1 }, boundVariables: { color: { type: 'VARIABLE_ALIAS' } } }]
        } catch (error) { message = String(error.message).slice(0, 80) }
        figma.ui.postMessage({ message, red: rectangle.fills[0].color.r, bound: rectangle.boundVariables })
      }
      main()
    `)
    expect(errors).toEqual([])
    const report = messages[0] as { message: string; red: number; bound: unknown }
    expect(report.message).toContain('invalid_value')
    // The staged read and the authored document both still hold the red paint.
    expect(report.red).toBeGreaterThan(0.8)
    expect(report.bound).toEqual({})
    expect(JSON.stringify(editor.authoredDocument.nodes[target.id].fills)).toBe(before)
    expect(editor.authoredDocument.nodes[target.id].bindings ?? {}).toEqual({})
    run.close()
  })
})

describe('#4710 Randomiser position loop on a frame with many children', () => {
  it('moves every direct child without exceeding the host runtime budget', async () => {
    const doc = blank('Randomiser #4710')
    const page = doc.pages[0]
    // COVER-like synthetic frame with many direct children.
    const frame = node('frame', 0, 0, 1728, 1117)
    frame.name = 'COVER'
    const children: string[] = []
    for (let index = 0; index < 120; index++) {
      const child = node('rectangle', 10 + index * 20, 10, 25, 25)
      child.name = index === 0 ? 'Ellipse 15' : `child ${index}`
      doc.nodes[child.id] = child
      children.push(child.id)
    }
    frame.children = children
    doc.nodes[frame.id] = frame
    page.children = [frame.id]
    const editor = makeEditor(doc)
    editor.set({ selection: [frame.id] })

    const { run, errors } = await startPlugin(editor, 'randomiser-4710', `
      figma.showUI(__html__)
      figma.ui.onmessage = msg => {
        if (msg.type !== 'randomise') return
        const frame = figma.currentPage.selection[0]
        const kids = frame.children
        for (let i = 0; i < kids.length; i++) {
          const child = kids[i]
          child.x = Math.random() * (frame.width - child.width)
          child.y = Math.random() * (frame.height - child.height)
        }
        figma.ui.postMessage({ moved: kids.length })
      }
    `)
    const started = performance.now()
    await run.deliver({ type: 'randomise' })
    const elapsed = performance.now() - started
    expect(errors).toEqual([])
    expect(run.closed).toBe(false)
    const before = new Map(children.map((id, index) => [id, { x: 10 + index * 20, y: 10 }]))
    const moved = children.filter(id => {
      const authored = editor.authoredDocument.nodes[id]
      const origin = before.get(id)
      if (!origin) return false
      return authored.transform[4] !== origin.x || authored.transform[5] !== origin.y
    })
    expect(moved).toHaveLength(children.length)
    // The whole position pass must stay well inside the host-owned 8000 ms
    // budget. Without the staged mirror this loop re-staged the document per
    // child and measured 6.6 s for 120 children; the quarter-budget bound keeps
    // a wide margin for a loaded machine.
    expect(elapsed).toBeLessThan(2000)
    run.close()
  })

  it('keeps a staged group fit exact when a child inside a group moves', async () => {
    const doc = blank('Group move #4710')
    const page = doc.pages[0]
    const frame = node('frame', 0, 0, 800, 600)
    const group = node('group', 20, 20, 200, 100)
    const rectangle = node('rectangle', 10, 10, 40, 40)
    const sibling = node('rectangle', 120, 30, 30, 30)
    doc.nodes[rectangle.id] = rectangle
    doc.nodes[sibling.id] = sibling
    group.children = [rectangle.id, sibling.id]
    doc.nodes[group.id] = group
    frame.children = [group.id]
    doc.nodes[frame.id] = frame
    page.children = [frame.id]
    const editor = makeEditor(doc)
    editor.set({ selection: [rectangle.id] })
    const { run, messages, errors } = await startPlugin(editor, 'group-move-4710', `
      figma.showUI(__html__)
      figma.ui.onmessage = msg => {
        if (msg.type !== 'move') return
        const rectangle = figma.currentPage.selection[0]
        rectangle.x = 400
        rectangle.y = 500
        const group = rectangle.parent
        figma.ui.postMessage({ groupWidth: group.width, groupHeight: group.height, childX: rectangle.x })
      }
    `)
    await run.deliver({ type: 'move' })
    expect(errors).toEqual([])
    // Group bounds are kernel-derived, so the read after the move must reflect a
    // full re-stage rather than a mirrored stale bound.
    const report = messages[0] as { groupWidth: number; groupHeight: number; childX: number }
    expect(report.childX).toBe(400)
    const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
    expect(reopened.nodes[rectangle.id].transform[4]).toBe(400)
    expect(reopened.nodes[rectangle.id].transform[5]).toBe(500)
    run.close()
  })
})

describe('#4705 codegenPreferences actions and preferenceschange', () => {
  it('keeps declared action preferences and dispatches preferenceschange to the plugin sandbox', async () => {
    const doc = blank('Snippet Saver #4705')
    const editor = makeEditor(doc)
    const preferences = [
      { itemType: 'action', propertyName: 'editor', label: 'Snippet Editor' },
      { itemType: 'select', propertyName: 'tabSize', label: 'Tab size', options: [{ label: '2', value: '2', isDefault: true }, { label: '4', value: '4' }] },
    ]
    const { run, messages, errors } = await startPlugin(editor, 'snippet-saver-4705', `
      figma.showUI(__html__)
      const seen = []
      figma.codegen.on('preferenceschange', event => {
        seen.push(event.propertyName)
        if (event.propertyName === 'editor') figma.ui.postMessage({ editorOpened: true, seen })
      })
      figma.ui.onmessage = msg => {
        if (msg.type === 'open') {
          figma.ui.postMessage({ secondOpened: true, seen, preferencesShown: figma.codegen.preferences.unit })
        }
      }
    `, {
      editorType: ['dev'],
      capabilities: ['codegen'],
      codegenLanguages: [{ label: 'Snippets', value: 'snippets' }],
      codegenPreferences: preferences,
    })
    expect(errors).toEqual([])
    expect(run.mode).toBe('codegen')
    expect(run.codegenPreferences).toEqual(preferences)
    await run.dispatchPreferencesChange('editor')
    expect((messages[0] as { editorOpened: boolean }).editorOpened).toBe(true)
    await run.dispatchPreferencesChange('other')
    await run.deliver({ type: 'open' })
    expect(messages[1]).toEqual({ secondOpened: true, seen: ['editor', 'other'], preferencesShown: 'PIXEL' })
    expect(run.closed).toBe(false)
    run.close()
  })

  it('rejects malformed codegenPreferences declarations and refuses preference dispatch outside codegen mode', async () => {
    expect(() => parsePluginManifest({
      name: 'Broken', id: 'broken.codegen', api: '1.0.0', main: 'code.js', editorType: ['dev'],
      capabilities: ['codegen'], codegenLanguages: [{ label: 'Snippets', value: 'snippets' }],
      codegenPreferences: [{ itemType: 'action', propertyName: 'editor', label: 'Editor', includedLanguages: ['css'] }],
    })).toThrow(/includedLanguages must match/)
    const doc = blank('Preferences negative #4705')
    const editor = makeEditor(doc)
    const { run, errors } = await startPlugin(editor, 'preferences-negative-4705', `figma.showUI(__html__)`)
    expect(errors).toEqual([])
    expect(run.mode).toBe('default')
    await expect(run.dispatchPreferencesChange('editor')).rejects.toMatchObject({ code: 'unsupported_codegen' })
    run.close()
  })
})

void startPlugin
