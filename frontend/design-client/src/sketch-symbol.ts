import { createMain, definitionOwner, insertInstance, instanceOwner } from './components'
import { lowestCommonParent } from './commands/selection-command'
import { userPages } from './fig-document'
import { cloneValue } from './draft'
import type { Editor } from './engine'
import { framePlacementRight } from './frame-presets'
import { allParents, apply, bounds, boxPoints, multiply, translate, worldMatrix } from './geometry'
import { clearNonLayoutSizing } from './layout-sizing'
import { uid, type DesignDocument } from './model'
import { findComponentPage } from './component-pages'

export function sketchSymbolSelection(editor: Editor) {
  const ids = editor.topSelection()
  if (!ids.length || ids.length !== editor.topSelection(true).length) return []
  const doc = editor.state.doc, parents = editor.parentMap(doc)
  if (ids.some(id => !parents.get(id) || instanceOwner(doc, id) || definitionOwner(doc, id, parents))) return []
  return ids
}

export function sketchSourceInPlace(doc: DesignDocument, ids: readonly string[]) {
  if (ids.length !== 1 || doc.nodes[ids[0]]?.kind !== 'frame') return false
  const owner = doc.nodes[allParents(doc).get(ids[0])!]
  return !owner || owner.kind === 'section'
}

export function componentsPage(doc: DesignDocument) {
  const pages = userPages(doc)
  return findComponentPage(doc) ?? pages.find(page => ['Components', '组件', 'Symbols'].includes(page.name))
}

export function createSketchSymbol(doc: DesignDocument, ids: string[], pageId: string, name: string, destination: string, defaultPageName: string) {
  const inPlace = sketchSourceInPlace(doc, ids)
  const parents = allParents(doc), parent = lowestCommonParent(doc, ids, parents, pageId)
  const page = doc.pages.find(item => item.id === pageId)!
  const siblings = doc.nodes[parent]?.children ?? page.children
  const selected = new Set(ids)
  const ordered: string[] = []
  const visit = (list: readonly string[]) => {
    for (const id of list) {
      if (selected.has(id)) ordered.push(id)
      const node = doc.nodes[id]
      if (node?.children.length) visit(node.children)
    }
  }
  visit(siblings)
  const singleOriginal = ordered.length === 1 ? doc.nodes[ordered[0]] : undefined
  const preservedSizing = singleOriginal?.sizing ? cloneValue(singleOriginal.sizing) : undefined
  const sourceId = createMain(doc, ordered, pageId)
  const source = doc.nodes[sourceId]
  source.name = name

  if (inPlace) return sourceId
  if (sourceId !== ordered[0] && (!source.layout || source.layout.mode === 'none')) {
    for (const childId of source.children) {
      const child = doc.nodes[childId]
      if (!child?.sizing) continue
      const cleaned = clearNonLayoutSizing(child.sizing)
      if (cleaned) child.sizing = cleaned
    }
  }
  let sourcePage = destination ? userPages(doc).find(item => item.id === destination) : componentsPage(doc)
  if (destination && !sourcePage) throw new Error('组件源页面已不存在')
  if (!sourcePage) {
    sourcePage = { id: uid(), name: defaultPageName, children: [], background: page.background }
    doc.pages.push(sourcePage)
  }
  const matrix = worldMatrix(doc, sourceId)
  const box = bounds(boxPoints({ x: 0, y: 0, width: source.width, height: source.height }).map(point => apply(matrix, point)))
  const right = framePlacementRight(doc, sourcePage.id)
  const x = Number.isFinite(right) ? right + 100 : 0
  const y = sourcePage.id === pageId ? box.y : 0

  const instanceId = insertInstance(doc, sourceId, pageId, { x: matrix[4], y: matrix[5] }, doc.nodes[parent] ? parent : undefined)
  const instance = doc.nodes[instanceId]
  instance.transform = [...source.transform]
  if (source.constraints) instance.constraints = cloneValue(source.constraints)
  const nextSizing = source.sizing ? cloneValue(source.sizing) : preservedSizing
  if (nextSizing) {
    instance.sizing = cloneValue(nextSizing)
    if (instance.instance) {
      instance.instance = {
        ...instance.instance,
        overrides: {
          ...instance.instance.overrides,
          $root: {
            ...(instance.instance.overrides.$root || {}),
            sizing: cloneValue(nextSizing),
          },
        },
      }
    }
  }
  if (source.variableModes) instance.variableModes = cloneValue(source.variableModes)
  delete instance.sketchTemplate
  siblings.pop()
  siblings.splice(siblings.indexOf(sourceId), 1, instanceId)

  source.transform = multiply(translate(x - box.x, y - box.y), matrix)
  delete source.constraints
  delete source.sizing
  sourcePage.children.push(sourceId)
  return instanceId
}

/** Ghent 2026.4 remembers the last Create Component page per document. */
const destinationFallback = new Map<string, string>()
function destinationKey(documentId: string) {
  return `futureox.sketchSymbolDestination.${documentId}`
}
export function sketchSymbolDestination(documentId: string): string | undefined {
  try {
    if (typeof localStorage !== 'undefined') {
      const value = localStorage.getItem(destinationKey(documentId))
      if (value !== null) return value
      return undefined
    }
  } catch (error) { void error }
  return destinationFallback.get(documentId)
}
export function rememberSketchSymbolDestination(documentId: string, destination: string) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(destinationKey(documentId), destination)
      return
    }
  } catch (error) { void error }
  destinationFallback.set(documentId, destination)
}

const dialogs = new WeakMap<Editor, () => boolean>()

export function bindSketchSymbolDialog(editor: Editor, open: () => boolean) {
  dialogs.set(editor, open)
  return () => { if (dialogs.get(editor) === open) dialogs.delete(editor) }
}

export function requestSketchSymbolDialog(editor: Editor) {
  return dialogs.get(editor)?.()
}
