import { containerContentBounds, SelectionCommandError } from './commands/selection-command'
import { applyLayoutRemove, prepareLayoutRemove } from './commands/layout-command'
import type { Editor } from './engine'
import { multiply, translate } from './geometry'
import { interfacePreference } from './interface-preference'
import { pageMoveRoots } from './layer-drop'
import { hasSketchSmartLayout } from './page-edit-scope'
import { frameCropPatches } from './selection-properties'
import { readSketchSmartLayoutDirection, rebaseSketchSmartLayout } from './SketchSmartLayoutEditor'
import { deleteSketchNodeBinding, readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import { suspendSketchContainerFit } from './sketch-container-sizing'
import { prunePrototypeReferences } from './prototype'
import { canChangeSketchContainer } from './sketch-sections'
import type { DesignDocument, DesignNode } from './model'

type ContainerType = 'frame' | 'graphic' | 'group' | 'section'
const names = { section: ['分区', 'Section'], frame: ['画框', 'Frame'], graphic: ['图形', 'Graphic'], group: ['编组', 'Group'] } as const
const typeOf = (n: DesignNode): ContainerType => n.kind === 'section' ? 'section' : n.graphic ? 'graphic' : n.kind === 'group' ? 'group' : 'frame'

function readLayerFlags(doc: DesignDocument, node: DesignNode): Record<string, unknown> | undefined {
  const raw = readSketchNodeBinding(doc, node, 'sketchLayerFlags')
  if (raw === undefined) return {}
  try {
    const flags: unknown = JSON.parse(raw)
    if (flags && typeof flags === 'object' && !Array.isArray(flags)) return flags as Record<string, unknown>
  } catch { /* An invalid source binding cannot be rewritten losslessly. */ }
}

function automaticName(layer: DesignNode, type: ContainerType, flags: Record<string, unknown>) {
  // Custom document names stay meaningful even without a Sketch source flag.
  return flags.nameIsFixed !== true && (names[type].some(name => name === layer.name) ||
    type === 'frame' && ['画板', 'Artboard'].includes(layer.name))
}

function clippingCode(source: DesignNode, flags: Record<string, unknown>) {
  const code = flags.clippingBehavior
  if ((code === 0 || code === 1 || code === 2) && (source.kind === 'group' || (code !== 2) === source.clip)) return code
  return source.kind === 'group' ? 0 : source.clip ? 1 : 2
}

function captureStackPadding(source: DesignNode, flags: Record<string, unknown>) {
  const [top, right, bottom, left] = source.layout!.padding
  const paired = top === bottom && right === left, mode = flags.paddingSelection
  const valid = mode === 2 || paired && (mode === 1 || mode === 0 && top === right)
  Object.assign(flags, { topPadding: top, rightPadding: right, bottomPadding: bottom, leftPadding: left,
    paddingSelection: valid ? mode : paired ? 1 : 2 })
}

export function changeSketchContainerType(editor: Editor, target: ContainerType) {
  const { doc, page, selection } = editor.state, parents = editor.parentMap()
  const { uiMode, locale } = interfacePreference.getSnapshot()
  if (uiMode !== 'sketch') return
  const roots = pageMoveRoots(doc, page, selection, parents, true)
  if (!roots?.length || roots.some(id => !canChangeSketchContainer(doc, doc.nodes[id], doc.nodes[parents.get(id)!], target))) return
  const ids = roots.filter(id => typeOf(doc.nodes[id]) !== target)
  if (!ids.length) return
  const en = locale === 'en'
  const stacks = ids.filter(id => {
    const mode = doc.nodes[id].layout?.mode
    return mode === 'horizontal' || mode === 'vertical'
  })
  const flagsById = new Map(ids.map(id => [id, readLayerFlags(doc, doc.nodes[id])]))
  if (ids.some(id => {
    const n = doc.nodes[id]
    return !flagsById.get(id) || n.layout?.mode === 'grid' ||
      hasSketchSmartLayout(doc, n) && readSketchSmartLayoutDirection(doc, n) === 'none' ||
      target === 'group' && (n.sketchTemplate || n.layoutGrid || n.layoutGrids?.length || n.prototypeOverflow || n.spatial?.perspective || n.spatial?.preserve3d)
  })) {
    editor.notify(en ? 'This container uses layout or frame properties that cannot be preserved by this conversion.' : '此转换无法保留容器现有的布局或画框属性。')
    return
  }
  let remove: ReturnType<typeof prepareLayoutRemove> | undefined
  try {
    if (stacks.length) remove = prepareLayoutRemove(doc, stacks, { fresh: true }, true)
  } catch (error) {
    if (!(error instanceof SelectionCommandError)) throw error
    editor.notify(error.message)
    return
  }
  // Sketch materializes a group's content bounds when changing it into a frame
  // or graphic. In the opposite direction it retains the authored frame, and
  // the layer-list/selection geometry derives its visible bounds from the children.
  const patches = new Map<string, Partial<DesignNode>>()
  for (const id of ids) {
    const n = doc.nodes[id]
    if (n.kind !== 'group' || !n.children.length) continue
    const box = containerContentBounds(doc, id, parents)
    const rebased = frameCropPatches(doc, id, {
      transform: multiply(n.transform, translate(box.x, box.y)), width: Math.max(0.01, box.width), height: Math.max(0.01, box.height),
    })
    for (const [child, patch] of Object.entries(rebased)) patches.set(child, patch)
  }
  editor.change('转换容器类型', draft => {
    if (remove) {
      applyLayoutRemove(draft, remove)
      // Sketch bakes the arranged rectangle but keeps each child's declared
      // sizing for later reuse, including Fill on a now-freeform child.
      for (const id of remove.changedIds) {
        for (const childId of doc.nodes[id].children) {
          const sizing = doc.nodes[childId].sizing
          if (sizing) draft.nodes[childId].sizing = { ...sizing }
        }
      }
    }
    for (const [id, patch] of patches) Object.assign(draft.nodes[id], patch)
    for (const id of ids) {
      const n = draft.nodes[id], source = doc.nodes[id], flags = flagsById.get(id)!
      const code = target === 'section' ? 2 : clippingCode(source, flags)
      if (automaticName(source, typeOf(source), flags)) n.name = names[target][en ? 1 : 0]
      if (source.layout?.mode === 'horizontal' || source.layout?.mode === 'vertical') {
        captureStackPadding(source, flags)
        suspendSketchContainerFit(draft, n, source)
      }
      if (target === 'graphic' || source.graphic) {
        for (const childId of n.children) {
          const child = draft.nodes[childId]
          if (target === 'graphic' && !doc.nodes[childId].constraints) {
            setSketchNodeBinding(draft, child, 'sketchGraphicReferenceOnly', 'true')
          } else if (source.graphic && readSketchNodeBinding(doc, doc.nodes[childId], 'sketchGraphicReferenceOnly') === 'true') {
            // The Graphic solver creates these two references to scale its children.
            // Discard only its default anchors when the Graphic no longer owns them.
            if (child.constraints?.horizontal === 'start' && child.constraints.vertical === 'start') delete child.constraints
            deleteSketchNodeBinding(draft, child, 'sketchGraphicReferenceOnly')
          }
        }
      }
      flags.clippingBehavior = code
      if (target === 'section') {
        flags.groupBehavior = 4
        delete n.prototypeOverflow
        delete n.sketchTemplate
        delete n.layoutGrid
        delete n.layoutGrids
      } else if (target === 'group') flags.groupBehavior = 0
      else delete flags.groupBehavior
      setSketchNodeBinding(draft, n, 'sketchLayerFlags', JSON.stringify(flags))
      n.kind = target === 'graphic' ? 'frame' : target
      n.clip = target !== 'group' && code !== 2
      if (target === 'graphic') {
        n.graphic = true
        if (draft.schemaVersion < 23) draft.schemaVersion = 23
      } else delete n.graphic
      if (hasSketchSmartLayout(doc, source)) rebaseSketchSmartLayout(draft, n)
    }
    if (target === 'section') prunePrototypeReferences(doc, draft, ids)
  }, roots)
}
