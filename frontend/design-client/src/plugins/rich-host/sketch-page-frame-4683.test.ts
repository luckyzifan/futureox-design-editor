import { describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

function plugin(script: string) {
  return buildSketchPluginBundle({
    identifier: 'qa.sketch.page-frame',
    commands: [{ identifier: 'probe', script: 'cmd.js', handler: 'onRun' }],
  }, new Map([['cmd.js', `function onRun(context) { ${script} }`]]))
}

describe('Sketch Page.frame compatibility (#4683)', () => {
  it('exposes page coordinates and converts live and standalone rectangles through the page basis', async () => {
    const doc = blank('Page frame coordinates')
    const page = doc.pages[0]
    const board = node('frame', 100, 40, 200, 200)
    const child = node('rectangle', 5, 7, 11, 13)
    const other = node('frame', 200, -15, 200, 200)
    board.transform = [0, 1, -1, 0, 100, 40]
    other.transform = [2, 0, 0, 3, 200, -15]
    board.children = [child.id]
    for (const layer of [board, child, other]) doc.nodes[layer.id] = layer
    page.children = [board.id, other.id]
    doc.pages.push({ ...page, id: 'other-page', name: 'Other', children: [] })
    const editor = new Editor(doc)
    const original = encodeDocumentBinary(editor.authoredDocument)
    const notices: string[] = []
    try {
      const h = await openPlugin(editor, plugin(`
        const s = require('sketch/dom')
        const d = s.Document.getSelectedDocument()
        const page = d.selectedPage
        const board = d.getLayerWithID(${JSON.stringify(board.id)})
        const child = d.getLayerWithID(${JSON.stringify(child.id)})
        const other = d.pages[1]
        const pageFrame = page.frame
        const result = r => [r.x, r.y, r.width, r.height]
        const toBoard = pageFrame.changeBasis({ from: page, to: board })
        const toChild = pageFrame.changeBasis({ from: board.parent, to: child })
        const rect = new s.Rectangle(10, 20, 30, 40)
        const pageToBoard = rect.changeBasis({ from: page, to: board })
        const boardToPage = rect.changeBasis({ from: board, to: page })
        const samePage = pageFrame.changeBasis({ from: d.pages[0], to: board.parent })
        let invalid = 0
        for (const args of [{}, { from: page, to: other }, { from: page, to: { id: board.id } }]) {
          try { pageFrame.changeBasis(args) } catch (_) { invalid++ }
        }
        require('sketch/ui').message(JSON.stringify({
          frame: result(pageFrame), same: pageFrame === page.frame,
          toBoard: result(toBoard), toChild: result(toChild),
          pageToBoard: result(pageToBoard), boardToPage: result(boardToPage),
          samePage: result(samePage), invalid,
        }))
      `), { command: 'probe', onNotify: message => notices.push(message) })
      h.close()
      expect(notices.map(message => JSON.parse(message))).toEqual([{
        frame: [0, 0, 0, 0], same: true,
        toBoard: [-40, 100, 0, 0], toChild: [-45, 93, 0, 0],
        pageToBoard: [-20, 90, 30, 40], boardToPage: [80, 50, 30, 40],
        samePage: [0, 0, 0, 0], invalid: 3,
      }])
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(original)
      expect(editor.canUndo).toBe(false)
    } finally {
      editor.dispose()
    }
  })

  it('rejects modern and legacy Page.frame writes without changing document, selection or history', async () => {
    const doc = blank('Read-only page frame')
    const board = node('frame', 100, 40, 200, 200)
    doc.nodes[board.id] = board
    doc.pages[0].children = [board.id]
    const editor = new Editor(doc)
    editor.select([board.id])
    const original = encodeDocumentBinary(editor.authoredDocument)
    const notices: string[] = []
    try {
      const h = await openPlugin(editor, plugin(`
        const s = require('sketch/dom')
        const d = s.Document.getSelectedDocument()
        const page = d.selectedPage
        const before = [page.frame.x, page.frame.y, page.frame.width, page.frame.height]
        const errors = []
        let firstMessage = null
        const attempt = fn => {
          try {
            fn()
            errors.push('accepted')
          } catch (error) {
            const message = String(error && error.message || error)
            if (firstMessage === null) firstMessage = message
            errors.push(message.split(':')[0])
          }
        }
        attempt(() => { page.frame.x = 12 })
        attempt(() => { page.frame.y = 13 })
        attempt(() => { page.frame.width = 50 })
        attempt(() => { page.frame.height = 60 })
        attempt(() => { page.frame.offset(2, 3) })
        attempt(() => { page.frame.scale(2) })
        attempt(() => { page.frame = new s.Rectangle(1, 2, 3, 4) })
        const legacy = context.document.currentPage().frame()
        attempt(() => { legacy.x = 12 })
        attempt(() => { legacy.setWidth(50) })
        attempt(() => { legacy.setRectByIgnoringProportions(new s.Rectangle(1, 2, 3, 4)) })
        attempt(() => { legacy.constrainProportions = true })
        require('sketch/ui').message(JSON.stringify({
          before,
          after: [page.frame.x, page.frame.y, page.frame.width, page.frame.height],
          errors,
          firstMessage,
        }))
      `), { command: 'probe', onNotify: message => notices.push(message) })
      h.close()
      expect(notices.map(message => JSON.parse(message))).toEqual([{
        before: [0, 0, 0, 0],
        after: [0, 0, 0, 0],
        errors: Array(11).fill('unsupported_api'),
        firstMessage: 'unsupported_api: Sketch Page.frame is read-only in Futureox Design',
      }])
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(original)
      expect(editor.state.selection).toEqual([board.id])
      expect(editor.canUndo).toBe(false)
    } finally {
      editor.dispose()
    }
  })

  it('returns zero legacy PAGE frame geometry and rejects legacy frame writes', async () => {
    const doc = blank('Legacy page frame')
    const board = node('frame', 40, 50, 120, 80)
    doc.nodes[board.id] = board
    doc.pages[0].children = [board.id]
    const editor = new Editor(doc)
    const original = encodeDocumentBinary(editor.authoredDocument)
    const notices: string[] = []
    try {
      const h = await openPlugin(editor, plugin(`
        const s = require('sketch/dom')
        const page = context.document.pages()[0]
        const frame = page.frame()
        const read = () => [
          frame.x(), frame.y(), frame.width(), frame.height(),
          frame.minX(), frame.midX(), frame.maxX(), frame.minY(), frame.midY(), frame.maxY(),
          frame.origin().x, frame.origin().y, frame.size().width, frame.size().height,
          frame.constrainProportions, frame.shouldConstrainProportions(),
        ]
        const errors = []
        let firstMessage = null
        const attempt = fn => {
          try {
            fn()
            errors.push('accepted')
          } catch (error) {
            const message = String(error && error.message || error)
            if (firstMessage === null) firstMessage = message
            errors.push(message.split(':')[0])
          }
        }
        attempt(() => frame.setX(4))
        attempt(() => { frame.y = 5 })
        attempt(() => frame.setWidth(6))
        attempt(() => { frame.height = 7 })
        attempt(() => frame.setMidX(8))
        attempt(() => frame.setRectByIgnoringProportions(new s.Rectangle(1, 2, 3, 4)))
        attempt(() => { frame.constrainProportions = true })
        require('sketch/ui').message(JSON.stringify({ before: read(), after: read(), errors, firstMessage }))
      `), { command: 'probe', onNotify: message => notices.push(message) })
      h.close()
      expect(notices.map(message => JSON.parse(message))).toEqual([{
        before: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, false, false],
        after: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, false, false],
        errors: Array(7).fill('unsupported_api'),
        firstMessage: 'unsupported_api: Sketch Page.frame is read-only in Futureox Design',
      }])
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(original)
      expect(editor.canUndo).toBe(false)
    } finally {
      editor.dispose()
    }
  })

  it('calls Page.frame when an Artboard is selected and snaps the adjacent Artboard', async () => {
    const doc = blank('Sketch Snap artboard')
    const target = node('frame', 100, 100, 200, 150)
    const above = node('frame', 120, 20, 40, 50)
    const below = node('frame', 120, 300, 40, 50)
    target.name = 'Target'
    above.name = 'Above'
    below.name = 'Below'
    for (const layer of [target, above, below]) doc.nodes[layer.id] = layer
    doc.pages[0].children = [above.id, target.id, below.id]
    const editor = new Editor(doc)
    editor.select([target.id])
    const original = encodeDocumentBinary(editor.authoredDocument)
    const notices: string[] = []
    try {
      const h = await openPlugin(editor, plugin(`
        const s = require('sketch/dom')
        const d = s.Document.getSelectedDocument()
        const page = d.selectedPage
        function getParentIds(layer, parents) {
          parents = parents || []
          if (!layer.parent) return parents
          parents.push(layer.parent.id)
          return getParentIds(layer.parent, parents)
        }
        function getLayers(direction, target, context, targetFrame, targetParentIds, layer, output) {
          output = output || { layers: [], position: direction === 'above' ? -Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER }
          targetFrame = targetFrame || target.frame.changeBasis({ from: target.parent, to: context })
          targetParentIds = targetParentIds || getParentIds(target)
          layer = !layer && target.type === 'Artboard' ? target.parent : layer || context
          if (layer.id === target.id) return output
          const frame = layer.frame.changeBasis({
            from: layer.type === 'Page' ? layer : layer.parent,
            to: context,
          })
          let position = 0
          let isInRegion = false
          if (direction === 'above') {
            position = frame.y + frame.height
            isInRegion = position <= targetFrame.y + targetFrame.height
          } else {
            position = frame.y
            isInRegion = position >= targetFrame.y
          }
          if (!targetParentIds.includes(layer.id) && isInRegion) {
            output.layers.push(layer)
            output.position = direction === 'above' ? Math.max(output.position, position) : Math.min(output.position, position)
          } else {
            const children = layer.layers
            if (children && children.length) {
              for (const child of children) output = getLayers(direction, target, context, targetFrame, targetParentIds, child, output)
            }
          }
          return output
        }
        function selectAbove() {
          const selection = d.selectedLayers.layers[0]
          const context = selection.type === 'Artboard' ? d.selectedPage : selection.parent
          const { layers } = getLayers('above', selection, context)
          d.selectedLayers = layers
        }
        function snapTop() {
          const selection = d.selectedLayers.layers[0]
          const context = selection.type === 'Artboard' ? d.selectedPage : selection.parent
          const { layers, position } = getLayers('above', selection, context)
          const frame = selection.frame.changeBasis({ from: selection.parent, to: context })
          const diffY = frame.y - position
          for (const layer of layers) {
            layer.frame.x += 0
            layer.frame.y += diffY
            const parent = layer.parent
            if (parent.type === 'Group') parent.adjustToFit()
          }
          d.selectedLayers = layers
        }
        const initialSelection = d.selectedLayers.layers.map(layer => layer.name)
        const pageFrame = page.frame.changeBasis({ from: page, to: page })
        selectAbove()
        const afterSelect = d.selectedLayers.layers.map(layer => layer.name)
        d.selectedLayers = [d.getLayerWithID(${JSON.stringify(target.id)})]
        snapTop()
        const afterSnap = d.selectedLayers.layers.map(layer => layer.name)
        const moved = d.getLayerWithID(${JSON.stringify(above.id)})
        require('sketch/ui').message(JSON.stringify({
          initialSelection,
          pageFrame: [pageFrame.x, pageFrame.y, pageFrame.width, pageFrame.height],
          afterSelect,
          afterSnap,
          above: [moved.frame.x, moved.frame.y, moved.frame.width, moved.frame.height],
        }))
      `), { command: 'probe', onNotify: message => notices.push(message) })
      h.close()
      expect(notices.map(message => JSON.parse(message))).toEqual([{
        initialSelection: ['Target'],
        pageFrame: [0, 0, 0, 0],
        afterSelect: ['Above'],
        afterSnap: ['Above'],
        above: [120, 50, 40, 50],
      }])
      expect(editor.state.selection).toEqual([above.id])
      expect(editor.authoredDocument.nodes[above.id].transform.slice(4, 6)).toEqual([120, 50])
      expect(editor.authoredDocument.nodes[target.id].transform.slice(4, 6)).toEqual([100, 100])
      expect(editor.authoredDocument.nodes[below.id].transform.slice(4, 6)).toEqual([120, 300])
      expect(editor.canUndo).toBe(true)
      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(original)
      expect(editor.canUndo).toBe(false)
    } finally {
      editor.dispose()
    }
  })
})
