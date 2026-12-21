import { afterEach, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { parsePluginManifest } from './manifest'
import { openPlugin, type PluginController } from './runtime'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

function bundle(main: string) {
  return {
    manifest: parsePluginManifest({
      name: 'Figma node API probe', id: 'figma.node.api.probe', api: '1.0.0', main: 'code.js',
      editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
    }),
    main,
    ui: null,
  }
}

function makeEditor() {
  const editor = new Editor(blank('Figma node API probe'))
  editors.push(editor)
  return editor
}

async function runProbe(editor: Editor, main: string): Promise<{ run: PluginController; result: Record<string, any> }> {
  const posted: unknown[] = []
  const run = await openPlugin(editor, bundle(main), { onPostMessage: message => posted.push(message) })
  expect(run.closed).toBe(true)
  expect(run.closeMessage).toBe('done')
  expect(posted).toHaveLength(1)
  return { run, result: posted[0] as Record<string, any> }
}

it('node.clone keeps exact position/name and clones a component as an independent COMPONENT', async () => {
  const current = makeEditor()
  const { run, result } = await runProbe(current, `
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
    figma.currentPage.selection = [frame]
    const frameClone = frame.clone()
    const childClone = child.clone()
    const component = figma.createComponent()
    component.name = 'CompA'
    component.resize(50, 60)
    component.x = 10
    component.y = 20
    const inner = figma.createRectangle()
    inner.name = 'Inner'
    component.appendChild(inner)
    const componentClone = component.clone()
    const instance = componentClone.createInstance()
    figma.ui.postMessage({
      frameId: frame.id,
      frameCloneId: frameClone.id,
      frameClone: { name: frameClone.name, x: frameClone.x, y: frameClone.y, type: frameClone.type, width: frameClone.width, height: frameClone.height },
      componentId: component.id,
      componentCloneId: componentClone.id,
      componentClone: {
        name: componentClone.name, x: componentClone.x, y: componentClone.y, type: componentClone.type,
        children: componentClone.children.length,
      },
      componentCloneHasMain: !!componentClone.mainComponent,
      componentCloneHasLegacy: !!componentClone.masterComponent,
      instanceId: instance.id,
      instanceMaster: instance.mainComponent ? instance.mainComponent.id : null,
      instanceLegacyMaster: instance.masterComponent ? instance.masterComponent.id : null,
      childId: child.id,
      childCloneId: childClone.id,
      childClone: { name: childClone.name, x: childClone.x, y: childClone.y, parent: childClone.parent.id },
      selected: figma.currentPage.selection.map(item => item.id),
    })
    figma.closePlugin('done')
  `)
  try {
    expect(result.frameClone).toEqual({ name: 'Frame 1', x: 100, y: 100, type: 'FRAME', width: 200, height: 100 })
    expect(result.frameCloneId).not.toBe(result.frameId)
    expect(result.componentClone).toEqual({ name: 'CompA', x: 10, y: 20, type: 'COMPONENT', children: 1 })
    expect(result.componentCloneId).not.toBe(result.componentId)
    expect(result.componentCloneHasMain).toBe(false)
    expect(result.componentCloneHasLegacy).toBe(false)
    expect(result.instanceMaster).toBe(result.componentCloneId)
    expect(result.instanceLegacyMaster).toBe(result.componentCloneId)
    expect(result.childClone).toEqual({ name: 'Label', x: 12, y: 14, parent: result.frameId })
    expect(result.childCloneId).not.toBe(result.childId)
    expect(result.selected).toEqual([result.frameId])
    const doc = current.state.doc
    const clonedFrame = doc.nodes[result.frameCloneId]
    expect(clonedFrame.transform).toEqual([1, 0, 0, 1, 100, 100])
    expect(clonedFrame.name).toBe('Frame 1')
    const clonedComponent = doc.nodes[result.componentCloneId]
    expect(clonedComponent.component).toBeTruthy()
    expect(clonedComponent.instance).toBeUndefined()
    expect(doc.nodes[result.instanceId].instance?.componentId).toBe(result.componentCloneId)
    expect(doc.nodes[result.childCloneId].transform.slice(4)).toEqual([12, 14])
    expect(current.undo()?.status).toBe('committed')
  } finally { run.close() }
})

it('combineAsVariants accepts one component and honors parent/index without leaving components at page root', async () => {
  const current = makeEditor()
  const { run, result } = await runProbe(current, `
    const frameHost = figma.createFrame()
    frameHost.name = 'Host'
    frameHost.x = 100
    frameHost.y = 100
    frameHost.resize(200, 100)
    const first = figma.createComponent()
    first.name = 'CompA'
    first.resize(40, 20)
    first.x = 10
    first.y = 20
    const single = figma.combineAsVariants([first], frameHost)
    const firstState = {
      setType: single.type,
      setParent: single.parent.id,
      hostChildren: frameHost.children.map(item => item.id),
      children: single.children.map(item => item.id),
      componentParent: first.parent.id,
      componentType: first.type,
    }
    const second = figma.createComponent()
    second.name = 'CompB'
    second.resize(40, 20)
    second.x = 60
    second.y = 20
    const indexed = figma.combineAsVariants([second], frameHost, 0)
    figma.ui.postMessage({
      hostId: frameHost.id,
      singleId: single.id,
      firstId: first.id,
      secondId: second.id,
      indexedId: indexed.id,
      firstState,
      secondState: {
        setType: indexed.type,
        setParent: indexed.parent.id,
        hostChildren: frameHost.children.map(item => item.id),
        children: indexed.children.map(item => item.id),
        componentParent: second.parent.id,
      },
    })
    figma.closePlugin('done')
  `)
  try {
    expect(result.firstState).toEqual({
      setType: 'COMPONENT_SET',
      setParent: result.hostId,
      hostChildren: [result.singleId],
      children: [result.firstId],
      componentParent: result.singleId,
      componentType: 'COMPONENT',
    })
    expect(result.secondState).toEqual({
      setType: 'COMPONENT_SET',
      setParent: result.hostId,
      hostChildren: [result.indexedId, result.singleId],
      children: [result.secondId],
      componentParent: result.indexedId,
    })
    const doc = current.state.doc
    expect(doc.pages[0].children).not.toContain(result.firstId)
    expect(doc.pages[0].children).not.toContain(result.secondId)
    expect(doc.nodes[result.firstId].component).toBeTruthy()
    expect(doc.nodes[result.secondId].component).toBeTruthy()
  } finally { run.close() }
})

it('stagedView reads do not clear a queued cross-page selection before commit', async () => {
  const current = makeEditor()
  const { run, result } = await runProbe(current, `
    const page1 = figma.currentPage
    const marker = figma.createRectangle()
    marker.name = 'CrossPageMarker'
    const page2 = figma.createPage({ name: 'Second' })
    page2.appendChild(marker)
    page2.selection = [marker]
    figma.currentPage = page2
    const selectedBeforeRead = figma.currentPage.selection.map(item => item.id)
    const width = marker.width
    const fills = marker.fills.length
    figma.ui.postMessage({
      page1: page1.id,
      page2: page2.id,
      marker: marker.id,
      selectedBeforeRead,
      width,
      fills,
    })
    figma.closePlugin('done')
  `)
  try {
    expect(result.selectedBeforeRead).toEqual([result.marker])
    expect(result.width).toBe(100)
    expect(current.state.page).toBe(result.page2)
    expect(current.state.selection).toEqual([result.marker])
    const second = current.state.doc.pages.find(page => page.id === result.page2)
    expect(second?.name).toBe('Second')
    expect(second?.children).toContain(result.marker)
    const first = current.state.doc.pages.find(page => page.id === result.page1)
    expect(first?.children).not.toContain(result.marker)
  } finally { run.close() }
})

it('stagedView preserves existing page selections across a queued selection write and commit', async () => {
  const doc = blank('Staged view selection')
  const marker = node('rectangle', 5, 6, 80, 60)
  marker.name = 'ExistingMarker'
  const page2 = { id: crypto.randomUUID(), name: 'Second', children: [marker.id], background: '#ffffff' }
  doc.nodes[marker.id] = marker
  doc.pages.push(page2)
  const current = new Editor(doc)
  editors.push(current)
  const { run, result } = await runProbe(current, `
    const marker = figma.getNodeById(${JSON.stringify(marker.id)})
    const page2 = figma.getNodeById(${JSON.stringify(page2.id)})
    page2.selection = [marker]
    figma.currentPage = page2
    const ready = figma.currentPage.selection.map(item => item.id)
    marker.opacity = 0.5
    const again = figma.currentPage.selection.map(item => item.id)
    figma.ui.postMessage({ ready, again })
    figma.closePlugin('done')
  `)
  try {
    expect(result.ready).toEqual([marker.id])
    expect(result.again).toEqual([marker.id])
    expect(current.state.page).toBe(page2.id)
    expect(current.state.selection).toEqual([marker.id])
    expect(current.state.doc.nodes[marker.id].opacity).toBe(0.5)
  } finally { run.close() }
})
