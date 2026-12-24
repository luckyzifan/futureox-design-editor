import type { Interaction } from './prototype'

export type PressedElementRecord = {
  element: HTMLElement
  rect: { left: number; top: number; right: number; bottom: number; width: number; height: number }
  clickInteractions: Interaction[]
  ownerKey?: string
  suppressClick?: boolean
}
export type HoveredElementRecord = { element: HTMLElement; rect: PressedElementRecord['rect']; ownerKey?: string }
export function elementRect(element: HTMLElement): PressedElementRecord['rect'] {
  const rect = element.getBoundingClientRect()
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }
}
export function isDesignDescendant(parents: ReadonlyMap<string, string>, candidateId: string, ancestorId: string): boolean {
  let at = parents.get(candidateId)
  while (at) {
    if (at === ancestorId) return true
    at = parents.get(at)
  }
  return false
}
