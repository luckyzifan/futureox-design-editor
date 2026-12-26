import { hasControlCharacters } from './shared/text'
import { parentRebaseMatrix, rebaseAnimationTracksForReparent, rebaseNodeLocalGeometryAnimations } from './animation-rebase'
import { fitBounds } from './canvas-camera'
import { selectionParentBounds } from './canvas-view'
import { cloneValue } from './draft'
import type { Editor } from './engine'
import { realPages } from './fig-document'
import { inverse, multiply, unionBounds, worldMatrix, type ParentMap } from './geometry'
import { interfacePreference } from './interface-preference'
import { pageMoveRoots } from './layer-drop'
import { identity, uid, type DesignDocument, type Matrix, type Page } from './model'
import { unbindNodeProperties } from './node-bindings'
import { commitPendingEdits } from './pending-edits'
import { migrateCrossPageReparent } from './reparent-page-migration'
import { setNodeTransformWithRepeat, translateNodeWithRepeat } from './repeat-transforms'
import { frameCropPatches } from './selection-properties'
import { breakOpenPageMaskChain } from './shape-creation'
import { readSketchNodeBinding } from './sketch-node-bindings'
import { SKETCH_SECTION_PADDING } from './sketch-sections'
import { componentsPage } from './sketch-symbol'
import { dormantVariantSet } from './sketch-variants'

export const sendCommands = ['sketch-send-to', 'sketch-send-new-page', 'sketch-send-components'] as const
export type SendCommand = typeof sendCommands[number]
type Owner = { doc: DesignDocument; session: number; version: number; page: string }
export type SendSelection = Owner & { selection: string; roots: string[]; components: boolean }
export type SendTarget = { id: string; name: string; page: string; depth: number; current: boolean }
export type SentLayers = Owner & { target: SendTarget; roots: string[] }
type Destination = { id: string } | { newPage: string } | { components: true }

function libraryMembers(doc: DesignDocument) {
  return new Set(Object.values(doc.designSystem?.libraries ?? {}).flatMap(lib => Object.values(lib.nodeMap)))
}

function available(editor: Editor, owner: Owner) {
  const { doc, version, busy, page } = editor.state
  return interfacePreference.getSnapshot().uiMode === 'sketch' && !editor.readOnly && !busy &&
    !editor.interactionActive && !editor.propertyPreviewActive && editor.sessionGeneration === owner.session &&
    doc === owner.doc && version === owner.version && page === owner.page
}

export function currentSendSelection(editor: Editor, owner: SendSelection) {
  return available(editor, owner) && editor.state.selection.join('\n') === owner.selection
}

function section(doc: DesignDocument, id: string, library: ReadonlySet<string>) {
  const n = doc.nodes[id]
  return n?.kind === 'section' && !n.componentSet && !dormantVariantSet(doc, n) &&
    !n.locked && n.visible && !n.component && !n.instance && !n.instanceOrigin && !library.has(id) &&
    !readSketchNodeBinding(doc, n, 'sketchForeignLibraryID') && (!n.layout || n.layout.mode === 'none')
}

export function sendSelection(editor: Editor): SendSelection | undefined {
  const { doc, selection, page, version } = editor.state
  if (!selection.length || !realPages(doc).some(p => p.id === page)) return
  const owner = { doc, page, version, session: editor.sessionGeneration }
  if (!available(editor, owner)) return
  const parents = editor.parentMap(doc)
  const roots = pageMoveRoots(doc, page, selection, parents, true)
  if (!roots || roots.length !== selection.length) return
  const library = libraryMembers(doc)
  const containsForeign = (id: string): boolean => {
    const n = doc.nodes[id]
    if (library.has(id)) return true
    if (n.instance) return false
    return !!readSketchNodeBinding(doc, n, 'sketchForeignLibraryID') || n.children.some(containsForeign)
  }
  for (const id of roots) {
    const n = doc.nodes[id]
    if (!(n.kind === 'frame' || n.kind === 'section' || n.component || n.graphic) ||
        n.instance || n.instanceOrigin || !n.visible || containsForeign(id)) return
    for (let parent = parents.get(id); parent && parent !== page; parent = parents.get(parent))
      if (!section(doc, parent, library)) return
  }
  const components = roots.every(id => doc.nodes[id].component || doc.nodes[id].componentSet)
  return { ...owner, roots, components, selection: selection.join('\n') }
}

/** Exclude the moved subtree, instance interiors and variant sets. A set
 * can itself move as a unit, but a variant cannot leave its owner here. */
export function sendTargets(editor: Editor, request: SendSelection): SendTarget[] {
  if (!currentSendSelection(editor, request)) return []
  const { doc, roots } = request, library = libraryMembers(doc), parents = editor.parentMap(doc)
  const targets: SendTarget[] = []
  // Library refresh owns these page roots, even when there is no installed
  // symbol yet. They must not become destinations for authored content.
  const managed = new Set(Object.values(doc.designSystem?.libraries ?? {}).map(lib => lib.pageId))
  for (const page of realPages(doc)) {
    if (managed.has(page.id)) continue
    const visit = (id: string, name: string, depth: number, children: string[]) => {
      targets.push({ id, name, page: page.id, depth, current: roots.every(root => parents.get(root) === id) })
      for (const child of children)
        if (!roots.includes(child) && section(doc, child, library))
          visit(child, doc.nodes[child].name, depth + 1, doc.nodes[child].children)
    }
    visit(page.id, page.name, 0, page.children)
  }
  return targets
}

export function suggestedSendPage({ doc, roots }: SendSelection, en: boolean) {
  const first = doc.nodes[roots[0]]
  if (roots.length === 1 && first.kind === 'section' && !first.componentSet) return first.name
  const prefix = en ? 'Page ' : '页面 '
  let i = 1
  while (doc.pages.some(p => p.name === prefix + i)) i++
  return prefix + i
}

function place(doc: DesignDocument, target: SendTarget, roots: string[], parents: ParentMap) {
  const children = (id: string) => doc.nodes[id]?.children ?? doc.pages.find(p => p.id === id)?.children
  const occupied = (ids: string[]) => ids.length ? unionBounds(ids.map(id => selectionParentBounds(doc, id))) : undefined
  const siblings = children(target.id)
  const deltas = new Map<string, { dx: number; dy: number }>()
  if (!siblings) return deltas
  const box = occupied(siblings)
  const gap = target.depth ? SKETCH_SECTION_PADDING : 100, margin = target.depth ? gap : 0
  let x = box ? box.x + box.width + gap : margin
  const y = box?.y ?? margin
  const first = roots.length ? doc.nodes[roots[0]] : undefined
  if (first && !first.mask) breakOpenPageMaskChain(doc, siblings, first)
  for (const id of roots) {
    const n = doc.nodes[id], bounds = selectionParentBounds(doc, id)
    const dx = x - bounds.x
    const dy = y - bounds.y
    translateNodeWithRepeat(n, dx, dy)
    deltas.set(id, { dx, dy })
    x += bounds.width + gap
    siblings.push(id)
  }
  // Native Send To grows a section using its leading inset. Do not
  // resize positioned content or shrink a section with additional space.
  for (let id: string | undefined = target.id; id && id !== target.page; id = parents.get(id)) {
    const n = doc.nodes[id]
    const b = n ? occupied(n.children) : undefined
    if (!n || !b) break
    const width = Math.max(n.width, b.x + b.width + Math.max(0, b.x))
    const height = Math.max(n.height, b.y + b.height + Math.max(0, b.y))
    if (width === n.width && height === n.height) break
    const previous = doc.animations?.length ? cloneValue(n) : undefined
    const axes: ('width' | 'height')[] = []
    if (width !== n.width) axes.push('width')
    if (height !== n.height) axes.push('height')
    unbindNodeProperties(n, axes)
    for (const [child, patch] of Object.entries(frameCropPatches(doc, id, { width, height })))
      Object.assign(doc.nodes[child], patch)
    if (previous && doc.nodes[id]) rebaseNodeLocalGeometryAnimations(doc, previous, doc.nodes[id])
  }
  return deltas
}

export function sendSketchLayers(editor: Editor, request: SendSelection, destination: Destination): SentLayers | undefined {
  if (!currentSendSelection(editor, request) || !commitPendingEdits(editor) || !currentSendSelection(editor, request)) return
  const plan = sendSelection(editor)
  if (!plan || ('components' in destination && !plan.components)) return
  const { doc, page } = plan, parents = editor.parentMap(doc)
  const en = interfacePreference.getSnapshot().locale === 'en'
  const componentPage = 'components' in destination
  const id = 'id' in destination ? destination.id : componentPage ? componentsPage(doc)?.id : undefined
  let next: Page | undefined
  if (id === undefined) {
    const name = 'newPage' in destination ? destination.newPage.trim() : en ? 'Components' : '组件'
    if (!name || ('newPage' in destination && hasControlCharacters(destination.newPage))) return
    const sourcePage = doc.pages.find(p => p.id === page)
    if (!sourcePage) return
    next = { name, id: uid(), children: [], background: sourcePage.background }
  }
  const target = next ? { id: next.id, name: next.name, page: next.id, depth: 0, current: false }
    : sendTargets(editor, plan).find(t => t.id === id)
  if (!target || target.current) return
  const roots = plan.roots.filter(root => parents.get(root) !== target.id)
  const result = editor.change('发送图层', draft => {
    if (next) draft.pages.splice(componentPage ? draft.pages.length : draft.pages.findIndex(p => p.id === page) + 1, 0, next)
    const newParentWorld = target.depth ? worldMatrix(doc, target.id, parents) : identity()
    const basis = target.depth ? inverse(newParentWorld) : identity()
    const reparentBases = new Map<string, Matrix>()
    for (const root of roots) {
      const previous = parents.get(root)
      const list = (previous ? draft.nodes[previous]?.children : undefined) ?? draft.pages.find(p => p.id === page)?.children
      if (list) {
        const idx = list.indexOf(root)
        if (idx >= 0) list.splice(idx, 1)
      }
      const n = draft.nodes[root]
      const oldParentWorld = previous ? worldMatrix(doc, previous, parents) : identity()
      const rebase = parentRebaseMatrix(oldParentWorld, newParentWorld)
      if (rebase) reparentBases.set(root, rebase)
      setNodeTransformWithRepeat(n, multiply(basis, worldMatrix(doc, root, parents)))
      if (n.constraints) n.constraints = { ...n.constraints, referenceWidth: null, referenceHeight: null }
    }
    const deltas = place(draft, target, roots, parents)
    if (draft.animations?.length) {
      const animationRebase = new Map<string, Matrix>()
      for (const root of roots) {
        const base = reparentBases.get(root) ?? identity()
        const delta = deltas.get(root)
        const combined: Matrix = delta
          ? multiply([1, 0, 0, 1, delta.dx, delta.dy], base)
          : base
        animationRebase.set(root, combined)
      }
      if (animationRebase.size) rebaseAnimationTracksForReparent(draft, animationRebase)
    }
    if (target.page !== page) {
      migrateCrossPageReparent(doc, draft, parents, roots, target.id)
    }
  }, [])
  const receipt = editor.committedEditReceipt(result)
  if (!receipt) return
  const done = { page, session: receipt.session, version: receipt.revision, doc: receipt.document, target, roots }
  return available(editor, done) && !editor.state.selection.length ? done : undefined
}

export function revealSentLayers(editor: Editor, done: SentLayers, size: { width: number; height: number }) {
  if (!available(editor, done) || !commitPendingEdits(editor) || !available(editor, done)) return false
  if (done.target.page !== done.page && !editor.switchPage(done.target.page)) return false
  const owner = { ...done, page: done.target.page }
  if (!available(editor, owner)) return false
  editor.select(done.roots)
  if (!available(editor, owner) || done.roots.join('\n') !== editor.state.selection.join('\n')) return false
  const selected = new Set(done.roots)
  const boxes = editor.entries().filter(n => selected.has(n.id)).map(n => n.bounds)
  if (boxes.length) editor.setViewFromCommand(fitBounds(unionBounds(boxes), size))
  return true
}

type OpenSend = (command: SendCommand, id?: string) => void
const prompts = new WeakMap<Editor, OpenSend>()
export function bindSketchSend(editor: Editor, open: OpenSend) {
  prompts.set(editor, open)
  return () => { if (prompts.get(editor) === open) prompts.delete(editor) }
}
export function requestSketchSend(editor: Editor, command: SendCommand, id?: string) {
  if (interfacePreference.getSnapshot().uiMode === 'sketch') prompts.get(editor)?.(command, id)
}
