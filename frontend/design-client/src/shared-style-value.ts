import { defaultTextStyle, type DesignNode } from './model'

export type SharedStyleKind = 'paint' | 'text' | 'effect' | 'grid'
type StyleSource = Pick<DesignNode, 'fills' | 'effects' | 'textStyle' | 'fontSize' | 'layoutGrids' | 'layoutGrid'>

/** Value captured from a node for a shared style; text styles keep the
 * source font size alongside the text style so updates do not drop it. */
export function sharedStyleValue(kind: SharedStyleKind, n: StyleSource) {
  return kind === 'paint'
    ? n.fills
    : kind === 'effect'
      ? n.effects
      : kind === 'grid'
        ? (n.layoutGrids ?? (n.layoutGrid ? [n.layoutGrid] : []))
        : { ...(n.textStyle || defaultTextStyle()), fontSize: n.fontSize }
}