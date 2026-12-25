/** Sketch 2026.4.1 Arrange > Container > Set as Thumbnail (设为文档缩略图). */
import { emptySystem } from './design-system'
import type { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import type { DesignDocument } from './model'
import { isSketchHotspot } from './sketch-hotspot'

export function documentThumbnailId(doc: DesignDocument): string | undefined {
  const raw = doc.designSystem?.sketchContainers?.thumbnailNodeId
  if (typeof raw !== 'string' || !raw) return undefined
  const node = doc.nodes[raw]
  return node && node.kind === 'frame' && !node.instanceOrigin && !isSketchHotspot(doc, node) ? raw : undefined
}

export function canSetSketchThumbnail(editor: Editor): boolean {
  if (editor.state.busy || editor.interactionActive) return false
  const ids = editor.topSelection()
  if (ids.length !== 1 || editor.state.selection.length !== 1) return false
  const node = editor.state.doc.nodes[ids[0]]
  if (!node || node.locked) return false
  return node.kind === 'frame' && !node.component && !node.componentSet && !node.instance && !node.instanceOrigin && !isSketchHotspot(editor.state.doc, node)
}

export function isSelectionSketchThumbnail(editor: Editor): boolean {
  if (!canSetSketchThumbnail(editor)) return false
  const id = editor.topSelection()[0]
  return documentThumbnailId(editor.state.doc) === id
}

export function toggleSketchThumbnail(editor: Editor): boolean {
  if (!canSetSketchThumbnail(editor)) return false
  const id = editor.topSelection()[0]
  const already = documentThumbnailId(editor.state.doc) === id
  const en = interfacePreference.getSnapshot().locale === 'en'
  const res = editor.change(already ? '取消文档缩略图' : '设为文档缩略图', draft => {
    const system = (draft.designSystem ??= emptySystem())
    const containers = (system.sketchContainers ??= {})
    if (already) {
      delete containers.thumbnailNodeId
    } else {
      containers.thumbnailNodeId = id
      if (draft.schemaVersion < 4) draft.schemaVersion = 4
    }
  })
  if (res.status === 'committed') {
    editor.notify(
      already
        ? (en ? 'Removed document thumbnail' : '已取消文档缩略图')
        : (en ? 'Set as document thumbnail' : '已设为文档缩略图'),
    )
    return true
  }
  return false
}
