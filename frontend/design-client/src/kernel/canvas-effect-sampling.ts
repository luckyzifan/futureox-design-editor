import type { DesignDocument } from '../model'

const filteredEffects = new Set(['blur', 'background-blur', 'shadow', 'inner-shadow', 'glass'])

/** Only reachable, visible page content can require the conservative filter
 * density policy. Hidden branches, other pages and detached definitions must
 * not turn every camera sample into a new exact-density raster plan.
 *
 * Keep offscreen effects conservative: authored geometry bounds do not include
 * their filter support, shadows or ancestor compositions. Excluding those from
 * a viewport requires a kernel-certified paint bound, not a raw node rectangle.
 * This changes scheduling eligibility only, never pixel density or effects. */
export function pageHasFilteredContent(
  document: Pick<DesignDocument, 'nodes' | 'pages'>,
  pageId: string,
): boolean {
  const pending = [...(document.pages.find(page => page.id === pageId)?.children || [])]
  const visited = new Set<string>()
  while (pending.length) {
    const id = pending.pop()!
    if (visited.has(id)) continue
    visited.add(id)
    const node = document.nodes[id]
    if (!node?.visible) continue
    // Authored instances/styles can acquire effects only during kernel
    // resolution. Without a resolved paint proof keep their exact policy,
    // even when an instance has no authored children of its own.
    if (node.instance || Object.keys(node.styleRefs || {}).length > 0) return true
    if (node.effects.some(effect => effect.visible && filteredEffects.has(effect.kind))) return true
    for (const child of node.children) pending.push(child)
  }
  return false
}

function rawEffectsHaveFiltered(raw: unknown): boolean {
  if (!Array.isArray(raw)) return false
  return raw.some(effect =>
    !!effect && typeof effect === 'object' &&
    (effect as { visible?: unknown }).visible !== false &&
    filteredEffects.has(String((effect as { kind?: unknown }).kind ?? '')),
  )
}

function sharedStyleHasFilteredEffects(
  document: Pick<DesignDocument, 'designSystem'>,
  styleId: string,
): boolean {
  const style = document.designSystem?.styles?.[styleId]
  if (!style) return true
  if (style.effects?.some(effect => effect.visible && filteredEffects.has(effect.kind))) return true
  if (style.kind === 'effect' && rawEffectsHaveFiltered(style.value)) return true
  return false
}

/** Sound effect inspection for whole-viewport exact refinement on unmanaged
 * analytic pages. Unlike `pageHasFilteredContent`, plain color/text styles and
 * effect-free component masters do not force 512px tiled fallback; missing
 * masters/styles and any visible filtered effect still stay conservative. */
export function pageHasTileLatticeEffects(
  document: Pick<DesignDocument, 'nodes' | 'pages' | 'designSystem'>,
  pageId: string,
): boolean {
  const pending = [...(document.pages.find(page => page.id === pageId)?.children || [])]
  const visited = new Set<string>()
  while (pending.length) {
    const id = pending.pop()!
    if (visited.has(id)) continue
    visited.add(id)
    const node = document.nodes[id]
    if (!node?.visible) continue
    if (node.effects.some(effect => effect.visible && filteredEffects.has(effect.kind))) return true
    for (const styleId of Object.values(node.styleRefs || {})) {
      if (sharedStyleHasFilteredEffects(document, styleId)) return true
    }
    if (node.instance) {
      const master = document.nodes[node.instance.componentId]
      if (!master) return true
      pending.push(master.id)
      for (const fields of Object.values(node.instance.overrides || {})) {
        if (!fields || typeof fields !== 'object') continue
        const rec = fields as Record<string, unknown>
        if ('effects' in rec && rawEffectsHaveFiltered(rec.effects)) return true
        if (rec.styleRefs && typeof rec.styleRefs === 'object') {
          for (const styleId of Object.values(rec.styleRefs as Record<string, unknown>)) {
            if (typeof styleId === 'string' && sharedStyleHasFilteredEffects(document, styleId)) return true
          }
        }
        if (typeof rec.swapComponent === 'string') {
          if (!document.nodes[rec.swapComponent]) return true
          pending.push(rec.swapComponent)
        }
      }
    }
    for (const child of node.children) pending.push(child)
  }
  return false
}
