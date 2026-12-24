import { useSyncExternalStore } from 'react'
import { AppSelect } from './AppSelect'
import type { Editor } from './engine'
import type { DesignDocument, DesignNode } from './model'
import { commitPendingEdits } from './pending-edits'
import { usePropertyText } from './property-interface-messages'
import { applySketchLayerStyle } from './sketch-layer-style'
import { commonValue } from './selection-properties'

/** Sketch multi-select keeps one shared layer style menu for the whole
 * selection (#5838). The Figma per-field shared style picker must not render
 * in the Sketch layout, and applying/detaching mirrors the single-selection
 * Sketch layer style contract (`styleRefs.fills` + override metadata). */
export function SketchMultiLayerStylePicker({ editor, nodes }: { editor: Editor; nodes: DesignNode[] }) {
  const { locale, tr } = usePropertyText()
  const en = locale === 'en'
  const doc = useSyncExternalStore(editor.subscribe, () => editor.state.doc)
  const styles = Object.entries(doc.designSystem?.styles || {}).filter(([, style]) => style.kind === 'paint')
  const targets = nodes.filter(node =>
    node.kind !== 'text' && node.kind !== 'slice' && !node.instance && !node.instanceOrigin)
  if (!targets.length) return null
  const current = commonValue(targets.map(node => node.styleRefs?.fills ?? '')) ?? ''
  const detach = (draft: DesignDocument, target: DesignNode) => {
    // Keep the displayed values, matching the single-selection detach.
    delete target.sketchLayerStyleOverridden
    if (target.styleRefs) {
      delete target.styleRefs.fills
      if (!Object.keys(target.styleRefs).length) delete target.styleRefs
    }
    const meta = draft.designSystem?.sketchContainers?.nodeMetadata as
      | Record<string, { styleRefs?: Record<string, string> }>
      | undefined
    const nodeMeta = meta?.[target.id]
    if (nodeMeta?.styleRefs) delete nodeMeta.styleRefs.sketchSharedStyleID
  }
  const apply = (id: string) => {
    if (!commitPendingEdits(editor)) return
    editor.change(id ? '应用共享样式' : '解除图层样式', draft => {
      const style = id ? draft.designSystem?.styles[id] : undefined
      if (id && style?.kind !== 'paint') return
      for (const node of targets) {
        const target = draft.nodes[node.id]
        if (!target || target.instance || target.instanceOrigin) continue
        if (id && style) applySketchLayerStyle(target, id, style, draft)
        else detach(draft, target)
      }
    })
  }
  return <label className="labeled-select" data-testid="multi-sketch-layer-style">
    <span>{en ? 'Layer Style' : '图层样式'}</span>
    <AppSelect
      ariaLabel={en ? 'Layer style' : '图层样式'}
      triggerTestId="multi-sketch-layer-style-select"
      menuTestId="multi-sketch-layer-style-menu"
      value={current}
      options={[
        { value: '', label: en ? 'No Layer Style' : '无图层样式' },
        ...styles.map(([id, style]) => ({ value: id, label: style.name })),
      ]}
      onChange={apply}
    />
  </label>
}
