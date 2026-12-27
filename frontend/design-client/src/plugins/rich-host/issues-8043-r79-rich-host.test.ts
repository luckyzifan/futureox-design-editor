import { afterEach, describe, expect, it } from 'vitest'
import { emptySystem } from '../../design-system'
import { Editor } from '../../engine'
import { blank, defaultTextStyle, node, stroke, type DesignDocument, type DesignNode } from '../../model'
import { VARIANT_BINDING_PREFIX } from '../../variant-binding-paths'
import { PluginApiError } from './errors'
import { createPluginLayoutTracker } from './plugin-draft-layout'
import { planSetInstancePropertiesOps, readComponentPropertiesOp } from './session-component-ops'
import { buildSketchPluginBundle } from './sketch-plugin'
import { createSketchSelectionListener } from './sketch-selection-listener'
import { sketchBorderOptionsView, sketchStylePatchExtension } from './sketch-style-bridge'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeVariantAndVariableDoc() {
  const doc = blank('R79 Rich Host')
  const system = emptySystem()
  const collectionId = 'col-1'
  system.collections[collectionId] = {
    name: 'Tokens',
    modes: ['m1'],
    defaultMode: 'm1',
  }
  system.activeModes[collectionId] = 'm1'
  system.variables['var-axis'] = {
    name: 'State',
    collection: collectionId,
    kind: 'string',
    values: { m1: 'Primary' },
  }
  // Cyclic variable aliases: var-a -> var-b -> var-a
  system.variables['var-a'] = {
    name: 'CycleA',
    collection: collectionId,
    kind: 'string',
    values: { m1: { alias: 'var-b' } },
  }
  system.variables['var-b'] = {
    name: 'CycleB',
    collection: collectionId,
    kind: 'string',
    values: { m1: { alias: 'var-a' } },
  }
  doc.designSystem = system

  const set = node('frame', 0, 0, 200, 100)
  set.componentSet = true
  set.componentSetProperties = {
    label: { name: 'Label', kind: 'text', defaultValue: 'Default', targetKey: 'label' },
  }
  const primary = node('frame', 0, 0, 80, 40)
  primary.component = {
    description: '',
    variants: { State: 'Primary' },
    properties: {},
  }
  const secondary = node('frame', 90, 0, 80, 40)
  secondary.component = {
    description: '',
    variants: { State: 'Secondary' },
    properties: {},
  }
  set.children = [primary.id, secondary.id]

  const inst = node('frame', 0, 120, 80, 40)
  inst.instance = {
    componentId: primary.id,
    propertyValues: { label: 'Fallback' },
    overrides: {
      $root: {
        bindings: {
          [`${VARIANT_BINDING_PREFIX}State`]: 'var-axis',
        },
      },
    },
  }
  inst.bindings = {
    [`${VARIANT_BINDING_PREFIX}State`]: 'var-axis',
  }

  doc.nodes = {
    [set.id]: set,
    [primary.id]: primary,
    [secondary.id]: secondary,
    [inst.id]: inst,
  }
  doc.pages[0].children = [set.id, inst.id]
  return { doc, set, primary, secondary, inst }
}

describe('Issue #8043: Rich plugin host hardening', () => {
  it('planSetInstancePropertiesOps marks rootBindingsChanged when clearing variant bindings', () => {
    const { doc, secondary, inst } = makeVariantAndVariableDoc()
    const ops = planSetInstancePropertiesOps(doc, {
      id: inst.id,
      properties: { State: 'Secondary' },
    })

    expect(ops).toEqual(expect.arrayContaining([
      { method: 'variable.unbind', params: { nodeId: inst.id, path: `${VARIANT_BINDING_PREFIX}State` } },
      { method: 'component.swap', params: { nodeId: inst.id, componentId: secondary.id } },
      {
        method: 'component.setOverride',
        params: {
          nodeId: inst.id,
          targetKey: '$root',
          values: { bindings: {} },
        },
      },
    ]))
  })

  it('readComponentPropertiesOp and planSetInstancePropertiesOps wrap cyclic variable alias errors as PluginApiError', () => {
    const { doc, inst } = makeVariantAndVariableDoc()
    inst.bindings = { 'componentOverrides.label': 'var-a' }

    try {
      readComponentPropertiesOp(doc, { id: inst.id })
      expect.unreachable('cyclic variable alias must fail closed')
    } catch (error) {
      expect(error).toBeInstanceOf(PluginApiError)
      expect((error as PluginApiError).code).toBe('invalid_value')
    }

    inst.bindings = {}
    try {
      planSetInstancePropertiesOps(doc, {
        id: inst.id,
        properties: { label: { type: 'VARIABLE_ALIAS', id: 'var-a' } },
      })
      expect.unreachable('binding a cyclic variable alias must fail closed')
    } catch (error) {
      expect(error).toBeInstanceOf(PluginApiError)
      expect((error as PluginApiError).code).toBe('invalid_value')
    }
  })

  it('sketchStylePatchExtension rejects protected pages, library nodes, and instanceOrigin children', () => {
    const doc = blank('Protected Style Bridge')
    const editableRect = node('rectangle', 0, 0, 50, 50)
    const internalRect = node('rectangle', 0, 0, 50, 50)
    const libraryRect = node('rectangle', 0, 0, 50, 50)
    const instOwner = node('frame', 0, 0, 100, 100)
    const instChild = node('rectangle', 10, 10, 30, 30)
    instOwner.instance = { componentId: editableRect.id, propertyValues: {}, overrides: {} }
    instChild.instanceOrigin = { owner: instOwner.id, key: 'child-key', source: editableRect.id }
    instOwner.children = [instChild.id]

    const internalPageId = '11111111-1111-4111-8111-111111111111'
    const libraryPageId = '22222222-2222-4222-8222-222222222222'
    doc.pages[0].children = [editableRect.id, instOwner.id]
    doc.pages.push(
      { id: internalPageId, name: 'Internal', background: '#ffffff', children: [internalRect.id] },
      { id: libraryPageId, name: 'External Library', background: '#ffffff', children: [libraryRect.id] },
    )
    doc.nodes = {
      [editableRect.id]: editableRect,
      [internalRect.id]: internalRect,
      [libraryRect.id]: libraryRect,
      [instOwner.id]: instOwner,
      [instChild.id]: instChild,
    }
    const system = emptySystem()
    system.sketchContainers = {
      figDocument: { source: 'figma', internalPages: [internalPageId] },
    }
    system.libraries = {
      'lib-1': {
        name: 'Shared Kit',
        version: 1,
        digest: 'digest-1',
        componentIds: [],
        nodeMap: {},
        pageId: libraryPageId,
      },
    }
    doc.designSystem = system

    const exec = sketchStylePatchExtension.execute
    const ctx = { pageId: doc.pages[0].id, selection: [], createdIds: [] }

    // Protected Figma internal page must reject without mutating radii.
    try {
      exec(doc, { id: internalRect.id, action: 'corners', radii: [8, 8, 8, 8] }, ctx)
      expect.unreachable('internal page layer must reject style mutation')
    } catch (error) {
      expect(error).toBeInstanceOf(PluginApiError)
      expect((error as PluginApiError).code).toBe('protected_page')
    }
    expect(internalRect.radii).toEqual([0, 0, 0, 0])

    // Protected external library page must reject without mutating radii.
    try {
      exec(doc, { id: libraryRect.id, action: 'corners', radii: [6, 6, 6, 6] }, ctx)
      expect.unreachable('library page layer must reject style mutation')
    } catch (error) {
      expect(error).toBeInstanceOf(PluginApiError)
      expect((error as PluginApiError).code).toBe('protected_page')
    }
    expect(libraryRect.radii).toEqual([0, 0, 0, 0])

    // Generated instance child must reject without mutating radii.
    try {
      exec(doc, { id: instChild.id, action: 'corners', radii: [4, 4, 4, 4] }, ctx)
      expect.unreachable('instanceOrigin child must reject style mutation')
    } catch (error) {
      expect(error).toBeInstanceOf(PluginApiError)
      expect((error as PluginApiError).code).toBe('instance_structure')
    }
    expect(instChild.radii).toEqual([0, 0, 0, 0])

    // Editable layer still succeeds.
    exec(doc, { id: editableRect.id, action: 'corners', radii: [5, 5, 5, 5] }, ctx)
    expect(editableRect.radii).toEqual([5, 5, 5, 5])
  })

  it('sketchStylePatchExtension prunes empty TextRuns and sketchBorderOptionsView filters malformed dash values', () => {
    const doc = blank('TextRuns & Dashes')
    const txt = node('text', 0, 0, 120, 30)
    txt.text = 'Hello world'
    txt.textStyle = defaultTextStyle()
    txt.textRuns = [
      { start: 0, end: 5, weight: 700 },
      { start: 6, end: 11, lineHeight: 1.5 },
    ]
    doc.nodes = { [txt.id]: txt }
    doc.pages[0].children = [txt.id]
    const ctx = { pageId: doc.pages[0].id, selection: [], createdIds: [] }

    sketchStylePatchExtension.execute(doc, { id: txt.id, action: 'textStyle', patch: { fontWeight: 600 } }, ctx)
    expect(txt.textRuns).toEqual([{ start: 6, end: 11, lineHeight: 1.5 }])

    sketchStylePatchExtension.execute(doc, { id: txt.id, action: 'textStyle', patch: { lineHeight: 24 } }, ctx)
    expect(txt.textRuns).toBeUndefined()

    const malformedStroke = { ...stroke('#000000', 2), dash: '4, bad, Infinity, -3, 8' }
    const view = sketchBorderOptionsView(malformedStroke, undefined)
    expect(view.dashPattern).toEqual([4, 8])
    expect(view.dashPattern.every(Number.isFinite)).toBe(true)
  })

  it('createSketchSelectionListener enforces isModeCurrent before start and suppresses self-reentrant selection writes', async () => {
    const doc = blank('Sketch Selection Listener')
    const a = node('rectangle', 0, 0, 20, 20)
    const b = node('rectangle', 30, 0, 20, 20)
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]
    const ed = new Editor(doc)
    editors.push(ed)

    const bundle = buildSketchPluginBundle(
      {
        name: 'Reentrant Selection Test',
        identifier: 'com.test.reentrant-selection',
        commands: [
          {
            name: 'Selection Watch',
            identifier: 'watch',
            script: 'watch.js',
            handlers: { actions: { 'SelectionChanged.finish': 'onSelectionChanged' } },
          },
        ],
      },
      new Map([['watch.js', `
        function onSelectionChanged(context) {
          var doc = require('sketch/dom').getSelectedDocument();
          var layers = doc.selectedPage.layers;
          var other = layers[1];
          figma.ui.postMessage({ count: doc.selectedLayers.length, first: doc.selectedLayers.layers[0] ? doc.selectedLayers.layers[0].id : null });
          if (other && doc.selectedLayers.length === 1 && doc.selectedLayers.layers[0].id === layers[0].id) {
            doc.selectedLayers = [other];
          }
        }
      `]]),
    )

    // Mode mismatch must refuse activation before subscribing.
    const blocked = createSketchSelectionListener(ed, bundle, {
      isModeCurrent: () => false,
    })
    try {
      blocked.start()
      expect.unreachable('start() must reject when isModeCurrent() is false')
    } catch (error) {
      expect(error).toBeInstanceOf(PluginApiError)
      expect((error as PluginApiError).code).toBe('editor_mode_changed')
    }
    expect(blocked.active).toBe(false)

    // Self-initiated selection write inside SelectionChanged.finish must not trigger a second re-entrant run.
    const seen: unknown[] = []
    const listener = createSketchSelectionListener(ed, bundle, {
      isModeCurrent: () => true,
      onPostMessage: msg => seen.push(msg),
    })
    listener.start()
    try {
      ed.select([a.id])
      await listener.whenIdle()
      expect(ed.state.selection).toEqual([b.id])
      expect(seen).toEqual([{ count: 1, first: a.id }])
    } finally {
      listener.stop('dispose')
    }
  })

  it('createPluginLayoutTracker invalidates cached parent maps across consecutive markOperations calls', () => {
    const tracker = createPluginLayoutTracker()

    const doc1 = blank('Tracker Batch 1')
    const container = node('frame', 0, 0, 200, 100)
    container.layout = {
      mode: 'horizontal',
      gap: 8,
      lineGap: 0,
      padding: [0, 0, 0, 0],
      wrap: false,
      justify: 'start',
      align: 'start',
      columns: 1,
      fillRows: false,
    }
    const unrelated = node('rectangle', 0, 0, 40, 40)
    doc1.nodes = { [container.id]: container, [unrelated.id]: unrelated }
    doc1.pages[0].children = [container.id, unrelated.id]

    // Batch 1: non-layout update on unrelated node populates internal afterParents cache for doc1.
    const doc1After: DesignDocument = structuredClone(doc1)
    doc1After.nodes[unrelated.id].width = 45
    tracker.markOperations(
      [{ method: 'node.update', params: { ids: [unrelated.id], patch: { width: 45 } } }],
      [{ method: 'node.update', result: null }],
      doc1,
      doc1After,
    )
    expect(tracker.needsLayout).toBe(false)

    // Batch 2: new child added inside auto-layout container in doc2, then updated in width.
    const doc2: DesignDocument = structuredClone(doc1After)
    const child: DesignNode = node('rectangle', 0, 0, 50, 30)
    doc2.nodes[child.id] = child
    doc2.nodes[container.id].children = [child.id]

    const doc2After: DesignDocument = structuredClone(doc2)
    doc2After.nodes[child.id].width = 90
    tracker.markOperations(
      [{ method: 'node.update', params: { ids: [child.id], patch: { width: 90 } } }],
      [{ method: 'node.update', result: null }],
      doc2,
      doc2After,
    )
    expect(tracker.needsLayout).toBe(true)
  })
})
