import { containerContentBounds } from './commands/selection-command'
import type { Editor } from './engine'
import { multiply, translate } from './geometry'
import { interfacePreference } from './interface-preference'
import { pageMoveRoots } from './layer-drop'
import { hasSketchSmartLayout } from './page-edit-scope'
import { frameCropPatches } from './selection-properties'
import { readSketchNodeBinding } from './SketchSmartLayoutEditor'
import type { DesignDocument, DesignNode } from './model'

type ContainerType = 'frame' | 'graphic' | 'group'
const names = { frame: ['画框', 'Frame'], graphic: ['图形', 'Graphic'], group: ['编组', 'Group'] } as const
const typeOf = (n: DesignNode): ContainerType => n.graphic ? 'graphic' : n.kind === 'group' ? 'group' : 'frame'

function automaticName(doc: DesignDocument, layer: DesignNode, type: ContainerType) {
  const flags = readSketchNodeBinding(doc, layer, 'sketchLayerFlags')
  if (flags) {
    try { if (JSON.parse(flags)?.nameIsFixed === true) return false }
    catch { return false }
  }
  // A custom name authored in the editor is meaningful even without Sketch source flags.
  return names[type].some(name => name === layer.name) || type === 'frame' && ['画板', 'Artboard'].includes(layer.name)
}

export function changeSketchContainerType(editor: Editor, target: ContainerType) {
  const { doc, page, selection } = editor.state, parents = editor.parentMap()
  const { uiMode, locale } = interfacePreference.getSnapshot()
  if (uiMode !== 'sketch') return
  const roots = pageMoveRoots(doc, page, selection, parents, true)
  if (!roots?.length || roots.some(id => {
    const n = doc.nodes[id]
    return (n.kind !== 'group' && n.kind !== 'frame') || n.instance || n.instanceOrigin || n.component || n.componentSet || n.booleanOperation
  })) return
  const ids = roots.filter(id => typeOf(doc.nodes[id]) !== target)
  if (!ids.length) return
  const en = locale === 'en'
  if (ids.some(id => doc.nodes[id].clip && (target === 'group' || doc.nodes[id].kind === 'group'))) {
    editor.notify(en ? 'A clipped group cannot yet reopen with its original type in a Sketch file.' : '当前 Sketch 导入器无法将剪裁编组按原类型重新打开。')
    return
  }
  if (ids.some(id => {
    const n = doc.nodes[id]
    return n.layout && n.layout.mode !== 'none' || hasSketchSmartLayout(doc, n) ||
      target === 'group' && (n.sketchTemplate || n.layoutGrid || n.layoutGrids?.length || n.prototypeOverflow || n.spatial?.perspective || n.spatial?.preserve3d)
  })) {
    editor.notify(en ? 'This container uses layout or frame properties that cannot be preserved by this conversion.' : '此转换无法保留容器现有的布局或画框属性。')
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
    for (const [id, patch] of patches) Object.assign(draft.nodes[id], patch)
    for (const id of ids) {
      const n = draft.nodes[id]
      if (automaticName(doc, doc.nodes[id], typeOf(doc.nodes[id]))) n.name = names[target][en ? 1 : 0]
      n.kind = target === 'group' ? 'group' : 'frame'
      if (target === 'graphic') {
        n.graphic = true
        if (draft.schemaVersion < 23) draft.schemaVersion = 23
      } else delete n.graphic
    }
  }, roots)
}
