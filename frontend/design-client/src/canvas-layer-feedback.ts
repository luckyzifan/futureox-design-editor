import { allParents, isHiddenActiveMaskSelection, type ParentMap } from './geometry'
import type { UiMode } from './interface-preference'
import type { DesignDocument } from './model'

/** Tree selection can include hidden or locked layers. In Figma mode any locked
 * selection stays read-only (outline only, no transform handles); in Sketch
 * mode a locked-only selection stays transformable from the Layer List (#6035)
 * while mixed locked/unlocked selections stay read-only. */
export function canvasLayerFeedback(
  document: DesignDocument,
  page: string,
  selection: readonly string[],
  parents: ParentMap = allParents(document),
  uiMode: UiMode = 'figma',
) {
  const visible = new Set<string>(), locked = new Set<string>()
  let hidden = 0, hiddenMask = false, unavailable = 0
  for (const id of new Set(selection)) {
    const path: string[] = [], seen = new Set<string>()
    let at: string | undefined = id
    while (at && at !== page && document.nodes[at] && !seen.has(at)) {
      seen.add(at); path.push(at); at = parents.get(at)
    }
    if (at !== page || !path.length) { unavailable++; continue }
    if (path.some(value => !document.nodes[value].visible)) {
      if (isHiddenActiveMaskSelection(document, page, id, parents)) {
        visible.add(id); hiddenMask = true
      } else hidden++
      continue
    }
    visible.add(id)
    if (path.some(value => document.nodes[value].locked)) locked.add(id)
  }
  // A selected ancestor already supplies the complete feedback bounds.
  const ids = [...visible].filter(id => {
    for (let at = parents.get(id); at && document.nodes[at]; at = parents.get(at))
      if (visible.has(at)) return false
    return true
  })
  const message = hidden
    ? visible.size ? '部分所选图层已隐藏，仅显示可见图层' : '所选图层已隐藏，画布不显示'
    : unavailable ? '所选图层不在当前页面或已不存在'
      : locked.size ? '图层已锁定，仅显示选框' : null
  const allLocked = uiMode === 'sketch' && visible.size > 0 && locked.size === visible.size
  return { ids, readOnly: hidden > 0 || hiddenMask || unavailable > 0 || (locked.size > 0 && !allLocked), locked: locked.size > 0, message }
}
