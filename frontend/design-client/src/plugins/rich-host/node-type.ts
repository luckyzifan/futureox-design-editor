import type { DesignNode, Kind } from '../../model'

/** Shared type for live SceneNodes and the snapshots exposed after removal. */
export function figmaType(node: DesignNode): string {
  if (node.componentSet) return 'COMPONENT_SET'
  if (node.component) return 'COMPONENT'
  if (node.instance) return 'INSTANCE'
  if (node.booleanOperation) return 'BOOLEAN_OPERATION'
  const names: Record<Kind, string> = {
    rectangle: 'RECTANGLE', ellipse: 'ELLIPSE', frame: 'FRAME', section: 'SECTION', group: 'GROUP',
    polygon: 'POLYGON', star: 'STAR', line: 'LINE', vector: 'VECTOR', text: 'TEXT', slice: 'SLICE',
  }
  return names[node.kind]
}

/** Figma node types implementing the deprecated backgrounds mixin. */
export function supportsBackgrounds(type: string): boolean {
  return type === 'GROUP' || type === 'FRAME' || type === 'COMPONENT' || type === 'COMPONENT_SET' || type === 'INSTANCE'
}
