import { useEffect, useMemo } from 'react'
import type { Pen } from './canvas-types'
import type { Editor } from './engine'
import type { EditorState } from './engine-types'
import { vertexIndex } from './geometry'
import { isVectorEditableNode, vectorVertexDegrees } from './vector-editing-depth'
import { vectorOverlayEntries } from './vector-multi-edit'

type VectorEditStateSlice = Pick<EditorState,
  'doc' | 'selection' | 'tool' | 'vectorEditLatched' | 'editingHandle'>

/** Vector-edit overlays and point tools shared by single and multi-shape editing. */
export function useVectorEditState(
  editor: Editor,
  state: VectorEditStateSlice,
  pen: Pen | null,
  uiMode: 'figma' | 'sketch',
) {
  useEffect(() => {
    const handle = state.editingHandle
    if (handle && (state.tool !== 'vector' || !state.selection.includes(handle.nodeId) || !state.doc.nodes[handle.nodeId]))
      editor.set({ editingHandle: null })
  }, [editor, state.tool, state.selection, state.doc, state.editingHandle])
  const showing = state.tool === 'vector' || ((state.tool === 'pen' || state.tool === 'scale' || state.tool === 'vector-lasso' || state.tool === 'eraser') && !!state.vectorEditLatched && !pen)
  const overlays = useMemo(() => showing
    ? vectorOverlayEntries(state.doc, state.selection, new Set(editor.topSelection()), uiMode === 'sketch')
    : [], [showing, state.selection, state.doc, uiMode, editor])
  const node = useMemo(() =>
    showing && state.selection.length === 1 ? overlays[0]?.node ?? null : null,
    [showing, state.selection, overlays])
  const vertices = useMemo(() => node?.network ? vertexIndex(node.network) : undefined, [node?.network])
  const degrees = useMemo(() => node?.network ? vectorVertexDegrees(node.network) : undefined, [node?.network])
  const barNode = useMemo(() => {
    const active = ['vector', 'bend', 'cut', 'paint-bucket'].includes(state.tool) || ((state.tool === 'pen' || state.tool === 'scale' || state.tool === 'vector-lasso' || state.tool === 'eraser') && !!state.vectorEditLatched)
    if (!active || !state.selection.length) return null
    for (const id of state.selection) {
      const candidate = state.doc.nodes[id]
      if (isVectorEditableNode(candidate)) return candidate
    }
    return null
  }, [state.tool, state.vectorEditLatched, state.selection, state.doc])
  return { overlays, node, vertices, degrees, barNode }
}
