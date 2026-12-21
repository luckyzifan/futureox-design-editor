import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, paint, type DesignDocument } from '../../model'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin } from './index'
import { pluginBundleFromFiles, type PluginFile } from './load-folder'
import { pluginBundleFromZip } from './load-zip'
import { parsePluginManifest, type PluginBundle } from './manifest'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

function makeEditor(doc = blank('Figma clone 4527')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function bundleFor(main: string, packaging: 'zip' | 'directory', manifest?: Record<string, unknown>): Promise<PluginBundle> {
  const manifestText = JSON.stringify(manifest ?? {
    name: 'Clone probe', id: 'qa.clone.4527', api: '1.0.0', main: 'code.js',
    editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
  })
  const entries: Record<string, string> = { 'manifest.json': manifestText, 'code.js': main }
  if (packaging === 'zip') {
    return pluginBundleFromZip(zipSync(Object.fromEntries(
      Object.entries(entries).map(([name, text]) => [name, strToU8(text)]),
    )))
  }
  const files: PluginFile[] = Object.entries(entries).map(([name, text]) => ({
    name, webkitRelativePath: name, size: text.length, text: async () => text,
  }))
  return pluginBundleFromFiles(files)
}

it('exposes clone membership consistently and clones nodes in place while keeping components independent', async () => {
  const current = makeEditor()
  const bundle = await bundleFor(`
    const rect = figma.createRectangle()
    rect.name = 'Rect'
    rect.x = 30
    rect.y = 40
    rect.resize(70, 50)
    const frame = figma.createFrame()
    frame.name = 'Frame 1'
    frame.x = 100
    frame.y = 100
    frame.resize(200, 100)
    const child = figma.createText()
    child.name = 'Label'
    child.characters = 'Nested'
    frame.appendChild(child)
    child.x = 12
    child.y = 14
    const component = figma.createComponent()
    component.name = 'CompA'
    component.resize(50, 60)
    component.x = 10
    component.y = 20
    const inner = figma.createRectangle()
    inner.name = 'Inner'
    component.appendChild(inner)
    const instance = component.createInstance()
    instance.x = 200
    instance.y = 200
    const removed = figma.createRectangle()
    removed.remove()
    figma.currentPage.selection = [frame]
    const members = {
      rect: ['clone' in rect, typeof rect.clone, 'remove' in rect, 'findAll' in rect, 'getCSSAsync' in rect],
      component: ['clone' in component, typeof component.clone],
      frame: ['clone' in frame, typeof frame.clone],
      text: ['clone' in child, typeof child.clone, 'fontName' in child, 'fontName' in rect],
      instance: ['clone' in instance, typeof instance.clone],
      page: ['clone' in figma.currentPage, typeof figma.currentPage.clone],
      removed: ['clone' in removed],
      imaginary: ['cloneProbeUnknown' in rect],
    }
    const frameClone = frame.clone()
    const childClone = child.clone()
    const componentClone = component.clone()
    const instanceClone = instance.clone()
    const cloneInstance = componentClone.createInstance()
    figma.ui.postMessage({
      frameId: frame.id,
      frameCloneId: frameClone.id,
      frameClone: { name: frameClone.name, x: frameClone.x, y: frameClone.y, type: frameClone.type, width: frameClone.width, height: frameClone.height },
      componentId: component.id,
      componentCloneId: componentClone.id,
      componentClone: {
        name: componentClone.name, x: componentClone.x, y: componentClone.y, type: componentClone.type,
        children: componentClone.children.length, childName: componentClone.children[0] && componentClone.children[0].name,
        mainComponent: componentClone.mainComponent,
      },
      cloneInstanceId: cloneInstance.id,
      cloneInstanceMain: cloneInstance.mainComponent ? cloneInstance.mainComponent.id : null,
      instanceId: instance.id,
      instanceCloneId: instanceClone.id,
      instanceClone: {
        type: instanceClone.type,
        mainComponent: instanceClone.mainComponent ? instanceClone.mainComponent.id : null,
      },
      childId: child.id,
      childCloneId: childClone.id,
      childClone: { name: childClone.name, x: childClone.x, y: childClone.y, parent: childClone.parent.id },
      selected: figma.currentPage.selection.map(item => item.id),
      members,
      frameChildren: frameClone.children.length,
    })
    figma.closePlugin('done')
  `, 'zip')
  const posted: unknown[] = []
  const run = await openPlugin(current, bundle, { onPostMessage: message => posted.push(message) })
  expect(run.closeMessage).toBe('done')
  expect(posted).toHaveLength(1)
  const result = posted[0] as Record<string, any>
  try {
    expect(result.members).toEqual({
      rect: [true, 'function', true, true, true],
      component: [true, 'function'],
      frame: [true, 'function'],
      text: [true, 'function', true, false],
      instance: [true, 'function'],
      page: [false, 'undefined'],
      removed: [false],
      imaginary: [false],
    })
    expect(result.frameClone).toEqual({ name: 'Frame 1', x: 100, y: 100, type: 'FRAME', width: 200, height: 100 })
    expect(result.frameCloneId).not.toBe(result.frameId)
    expect(result.frameChildren).toBe(1)
    expect(result.componentClone).toEqual({
      name: 'CompA', x: 10, y: 20, type: 'COMPONENT', children: 1, childName: 'Inner', mainComponent: null,
    })
    expect(result.componentCloneId).not.toBe(result.componentId)
    expect(result.cloneInstanceMain).toBe(result.componentCloneId)
    expect(result.instanceClone).toEqual({ type: 'INSTANCE', mainComponent: result.componentId })
    expect(result.childClone).toEqual({ name: 'Label', x: 12, y: 14, parent: result.frameId })
    expect(result.childCloneId).not.toBe(result.childId)
    expect(result.selected).toEqual([result.frameId])
    const doc = current.state.doc
    expect(doc.nodes[result.frameCloneId].transform).toEqual([1, 0, 0, 1, 100, 100])
    expect(doc.nodes[result.componentCloneId].component).toBeTruthy()
    expect(doc.nodes[result.componentCloneId].instance).toBeUndefined()
    expect(doc.nodes[result.cloneInstanceId].instance?.componentId).toBe(result.componentCloneId)
    expect(doc.nodes[result.childCloneId].transform.slice(4)).toEqual([12, 14])
    const reopened = decodeDocumentBinary(encodeDocumentBinary(current.authoredDocument)) as DesignDocument
    expect(reopened.nodes[result.componentCloneId].component).toBeTruthy()
    expect(reopened.nodes[result.frameCloneId].name).toBe('Frame 1')
  } finally { run.close() }
})

it('fails closed on clone in Dev inspection mode without changing the document', async () => {
  const doc = blank('Clone permission')
  const rect = node('rectangle', 12, 18, 40, 50)
  rect.name = 'Locked by mode'
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  const current = makeEditor(doc)
  const before = encodeDocumentBinary(current.authoredDocument)
  const version = current.state.version
  const bundle = await bundleFor(`
    let result = 'allowed'
    try { figma.getNodeById(${JSON.stringify(rect.id)}).clone() }
    catch (error) { result = String(error && error.message || error) }
    figma.closePlugin(result)
  `, 'zip', {
    name: 'Dev clone probe', id: 'qa.dev.clone', api: '1.0.0', main: 'code.js',
    editorType: ['dev'], capabilities: ['inspect'], networkAccess: { allowedDomains: ['none'] },
  })
  const run = await openPlugin(current, bundle, { mode: 'inspect' })
  try {
    expect(run.closeMessage).toContain('permission_denied')
    expect(encodeDocumentBinary(current.authoredDocument)).toEqual(before)
    expect(current.state.version).toBe(version)
    expect(current.canUndo).toBe(false)
    expect(Object.keys(current.state.doc.nodes)).toEqual([rect.id])
  } finally { run.close() }
})

const componentUtilitiesCode = `
  const OFFSET = 50
  function insertBeforeNode(node, referenceNode) {
    const parent = referenceNode.parent
    parent.insertChild(parent.children.indexOf(referenceNode), node)
  }
  function isWithinInstanceNode(node) {
    let parent = node.parent
    while (parent && parent.type !== 'PAGE') {
      if (parent.type === 'INSTANCE') return true
      parent = parent.parent
    }
    return false
  }
  function copyAttributes(sourceNode, destinationNode) {
    const attributes = ['clipsContent','cornerRadius','blendMode','effects','effectStyleId','exportSettings','fills','fillStyleId','gridStyleId','layoutGrids','opacity','strokes','strokeStyleId']
    for (const attribute of attributes) {
      const value = sourceNode[attribute]
      if (typeof value !== 'undefined' && attribute !== 'exportSettings') destinationNode[attribute] = value
    }
  }
  function getReferenceNode(node) {
    const parent = node.parent
    if (parent === null) throw new Error('Node has no parent')
    if (parent.type === 'PAGE') return node
    if (parent.type === 'COMPONENT') return parent
    return getReferenceNode(parent)
  }
  function createComponent(node) {
    const component = figma.createComponent()
    component.name = node.name
    component.resizeWithoutConstraints(node.width, node.height)
    component.x = node.absoluteTransform[0][2]
    component.y = node.absoluteTransform[1][2]
    component.fills = []
    if ((node.type === 'FRAME' || node.type === 'GROUP' || node.type === 'INSTANCE') && typeof node.children !== 'undefined') {
      for (const child of node.children) {
        if ('clone' in child) component.appendChild(child.clone())
      }
      copyAttributes(node, component)
    } else {
      if ('clone' in node) {
        const clone = node.clone()
        component.appendChild(clone)
        clone.x = 0
        clone.y = 0
        if (clone.exportSettings.length > 0) {
          component.exportSettings = clone.exportSettings
          clone.exportSettings = []
        }
      }
    }
    const referenceNode = getReferenceNode(node)
    insertBeforeNode(component, referenceNode)
    return component
  }
  function createComponentFromSelection() {
    const nodes = figma.currentPage.selection
    const newSelection = []
    for (const node of nodes) {
      const component = node.type === 'COMPONENT' ? node : createComponent(node)
      if (isWithinInstanceNode(node) === false) {
        const instance = component.createInstance()
        instance.x = node.x
        instance.y = node.y
        insertBeforeNode(instance, node)
        if (node.type !== 'COMPONENT') node.remove()
      }
      component.x += OFFSET
      component.y += OFFSET
      newSelection.push(component)
    }
    figma.currentPage.selection = newSelection
    return newSelection
  }
  function copyComponents() {
    const components = figma.currentPage.selection.filter(node => node.type === 'COMPONENT')
    const newSelection = []
    for (const component of components) {
      if ('clone' in component) {
        const clone = component.clone()
        clone.x = component.x + OFFSET
        clone.y = component.y + OFFSET
        insertBeforeNode(clone, component)
        newSelection.push(clone)
      }
    }
    figma.currentPage.selection = newSelection
    return newSelection
  }
`

describe('Component Utilities-like flows', () => {
  it.each(['zip', 'directory'] as const)('preserves the original layer when converting to component and copies components (%s)', async packaging => {
    const doc = blank('Component utilities')
    const rect = node('rectangle', 20, 30, 80, 60)
    rect.name = 'Source Rect'
    rect.fills = [paint('#cc3319')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)
    const current = makeEditor(doc)
    current.select([rect.id])

    const convert = await bundleFor(`${componentUtilitiesCode}
      const before = figma.currentPage.selection.map(node => node.id)
      const created = createComponentFromSelection()
      const component = created[0]
      const instance = figma.currentPage.children.find(node => node.type === 'INSTANCE' && node.mainComponent && node.mainComponent.id === component.id)
      figma.ui.postMessage({
        before,
        componentId: component.id,
        component: { name: component.name, x: component.x, y: component.y, childCount: component.children.length },
        child: component.children[0] ? { name: component.children[0].name, x: component.children[0].x, y: component.children[0].y, type: component.children[0].type, fills: component.children[0].fills.length } : null,
        instanceId: instance ? instance.id : null,
        instanceX: instance ? instance.x : null,
        instanceY: instance ? instance.y : null,
        originalId: ${JSON.stringify(rect.id)},
        originalRemains: !!figma.getNodeById(${JSON.stringify(rect.id)}),
      })
      figma.closePlugin('converted')
    `, packaging)
    const converted: unknown[] = []
    const first = await openPlugin(current, convert, { onPostMessage: message => converted.push(message) })
    try {
      expect(first.closeMessage).toBe('converted')
      expect(converted).toHaveLength(1)
      const result = converted[0] as Record<string, any>
      expect(result.before).toEqual([rect.id])
      expect(result.originalRemains).toBe(false)
      expect(result.component.name).toBe('Source Rect')
      expect(result.component.x).toBe(70)
      expect(result.component.y).toBe(80)
      expect(result.component.childCount).toBe(1)
      expect(result.child).toMatchObject({ name: 'Source Rect', x: 0, y: 0, type: 'RECTANGLE', fills: 1 })
      expect(result.instanceId).toBeTruthy()
      expect(result.instanceX).toBe(20)
      expect(result.instanceY).toBe(30)
      const afterConvert = current.state.doc
      expect(afterConvert.nodes[result.originalId]).toBeUndefined()
      expect(afterConvert.nodes[result.componentId].component).toBeTruthy()
      expect(afterConvert.nodes[result.componentId].children).toHaveLength(1)
      expect(afterConvert.nodes[result.instanceId].instance?.componentId).toBe(result.componentId)
      const childId = afterConvert.nodes[result.componentId].children[0]
      expect(afterConvert.nodes[childId].fills[0]).toMatchObject({ kind: 'solid', color: '#cc3319' })
      const bytesAfterConvert = encodeDocumentBinary(current.authoredDocument)
      expect(bytesAfterConvert.length).toBeGreaterThan(0)
    } finally { first.close() }

    const componentId = (converted[0] as Record<string, any>).componentId as string
    current.select([componentId])
    const copy = await bundleFor(`${componentUtilitiesCode}
      const beforeBytes = 1
      const copied = copyComponents()
      const clone = copied[0]
      figma.ui.postMessage({
        beforeBytes,
        sourceId: ${JSON.stringify(componentId)},
        cloneId: clone ? clone.id : null,
        clone: clone ? { type: clone.type, name: clone.name, x: clone.x, y: clone.y, childCount: clone.children.length } : null,
        selection: figma.currentPage.selection.map(node => node.id),
      })
      figma.closePlugin('copied')
    `, packaging)
    const copiedMessages: unknown[] = []
    const second = await openPlugin(current, copy, { onPostMessage: message => copiedMessages.push(message) })
    try {
      expect(second.closeMessage).toBe('copied')
      expect(copiedMessages).toHaveLength(1)
      const copied = copiedMessages[0] as Record<string, any>
      expect(copied.sourceId).toBe(componentId)
      expect(copied.cloneId).toBeTruthy()
      expect(copied.cloneId).not.toBe(componentId)
      expect(copied.clone).toEqual({ type: 'COMPONENT', name: 'Source Rect', x: 120, y: 130, childCount: 1 })
      expect(copied.selection).toEqual([copied.cloneId])
      const finalDoc = current.state.doc
      expect(finalDoc.nodes[copied.cloneId].component).toBeTruthy()
      expect(finalDoc.nodes[copied.cloneId].instance).toBeUndefined()
      expect(finalDoc.nodes[copied.cloneId].children).toHaveLength(1)
      const afterCopy = decodeDocumentBinary(encodeDocumentBinary(current.authoredDocument)) as DesignDocument
      expect(afterCopy.nodes[copied.cloneId].component).toBeTruthy()
    } finally { second.close() }
  })
})
