import type { DesignNode, EllipseArc, Kind } from '../../model'
import { PluginApiError } from './errors'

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

function arcNumber(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    throw new PluginApiError('invalid_value', `${label} must be a finite number from ${min} to ${max}`)
  return value
}

/** Figma's starting/ending arc pair mapped to the editor's start+sweep model. */
export function ellipseArcData(arc: EllipseArc | undefined) {
  return {
    startingAngle: arc?.startAngle ?? 0,
    endingAngle: (arc?.startAngle ?? 0) + (arc?.sweepAngle ?? Math.PI * 2),
    innerRadius: arc?.innerRadius ?? 0,
  }
}

export function parseEllipseArcData(value: unknown, kind: Kind): EllipseArc {
  if (kind !== 'ellipse') throw new PluginApiError('invalid_kind', 'arcData is only available on ellipse')
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new PluginApiError('invalid_value', 'arcData must be an object')
  const data = value as Record<string, unknown>
  const startAngle = arcNumber(data.startingAngle, 'arcData.startingAngle', -1e6, 1e6)
  const endingAngle = arcNumber(data.endingAngle, 'arcData.endingAngle', -1e6, 1e6)
  const innerRadius = arcNumber(data.innerRadius, 'arcData.innerRadius', 0, 1)
  const sweepAngle = endingAngle - startAngle
  if (!(Math.abs(sweepAngle) <= Math.PI * 2))
    throw new PluginApiError('invalid_value', 'arcData must sweep at most one turn')
  return { startAngle, sweepAngle, innerRadius }
}

export function assignEllipseArcData(working: { kind: Kind; arc?: EllipseArc }, value: unknown, patch: { arc?: EllipseArc }) {
  working.arc = parseEllipseArcData(value, working.kind)
  patch.arc = working.arc
}
