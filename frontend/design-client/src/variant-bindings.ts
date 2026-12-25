/** Component instance variant-axis variable bindings. The Rust kernel resolves
 * the same names, matching rules and mode ancestry when it materializes
 * instances; these helpers keep the authored model, editing and UI consistent. */
import { variableValue, type VariableKind } from './design-system'
import { allParents } from './geometry'
import type { DesignDocument, DesignNode } from './model'
import { variantMembers, variantOwner } from './sketch-variants'
import {
  effectiveVariantBindingMap,
  eraseVariantAxisBinding,
  validVariantBindingAxis,
  variantBindingPath,
  writeVariantAxisBinding,
} from './variant-binding-paths'

export type VariantBindingStatus =
  | 'matched'
  | 'unmatched'
  | 'missing-variable'
  | 'incompatible'
  | 'unresolved'

export type VariantBindingResolution = {
  axis: string
  path: string
  variableId: string
  variableName?: string
  kind?: VariableKind
  modes: Record<string, string>
  value?: string | number | boolean
  status: VariantBindingStatus
  targetId?: string
  axisValue?: string
}

function numberVariableText(value: number): string {
  if (!Number.isFinite(value)) return ''
  if (value === 0) return '0'
  const nearest = Math.round(value)
  if (Math.abs(value - nearest) <= 1e-9 && Math.abs(nearest) <= 1e7) return String(nearest || 0)
  const cents = Math.round(value * 100) / 100
  if (Math.abs(cents - value) <= 1e-9) return value.toFixed(2)
  return value.toFixed(10).replace(/0+$/, '').replace(/\.$/, '')
}

const BOOLEAN_VARIANT_PAIRS: readonly (readonly [string, string])[] = [
  ['true', 'false'],
  ['on', 'off'],
  ['yes', 'no'],
]

function booleanVariantPair(axisValues: readonly string[]): readonly [string, string] | undefined {
  const unique = [...new Set(axisValues)]
  if (unique.length !== 2) return undefined
  const normalized = unique.map(value => value.trim().toLowerCase())
  return BOOLEAN_VARIANT_PAIRS.find(([on, off]) => normalized.includes(on) && normalized.includes(off))
}

export function variantAxisValueMatches(
  axisValue: string,
  kind: string,
  value: unknown,
  axisValues?: readonly string[],
): boolean {
  if (kind === 'string') return typeof value === 'string' && value === axisValue
  if (kind === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return false
    const trimmed = axisValue.trim()
    if (!trimmed) return false
    const parsed = Number(trimmed)
    return (Number.isFinite(parsed) && parsed === value) || numberVariableText(value) === axisValue
  }
  if (kind === 'boolean') {
    if (typeof value !== 'boolean') return false
    const normalized = axisValue.trim().toLowerCase()
    if (axisValues !== undefined) {
      const pair = booleanVariantPair(axisValues)
      if (!pair) return false
      return normalized === (value ? pair[0] : pair[1])
    }
    return value
      ? normalized === 'true' || normalized === 'on' || normalized === 'yes'
      : normalized === 'false' || normalized === 'off' || normalized === 'no'
  }
  return false
}

/** Effective modes for a layer, mirroring the kernel's node mode contexts.
 * Page and ancestor modes inherit; an instance `$root` mode map replaces the
 * template/local selections for that instance while retaining ancestors. */
export function effectiveVariantModes(doc: DesignDocument, nodeId: string): Record<string, string> {
  const modes: Record<string, string> = { ...(doc.designSystem?.activeModes || {}) }
  if (!doc.designSystem) return modes
  const parents = allParents(doc)
  const chain: DesignNode[] = []
  const seen = new Set<string>()
  let current: string | undefined = nodeId
  while (current && !seen.has(current)) {
    seen.add(current)
    const node = doc.nodes[current]
    if (!node) break
    chain.push(node)
    current = parents.get(current)
  }
  if (!chain.length) return modes
  chain.reverse()
  const rootId = chain[0].id
  const page = doc.pages.find(candidate => candidate.id === rootId || candidate.children.includes(rootId))
  if (page?.variableModes) Object.assign(modes, page.variableModes)
  for (const node of chain) {
    const rootOverride = node.instance?.overrides?.$root
    if (rootOverride && Object.hasOwn(rootOverride, 'variableModes') &&
        rootOverride.variableModes && typeof rootOverride.variableModes === 'object' &&
        !Array.isArray(rootOverride.variableModes)) {
      Object.assign(modes, rootOverride.variableModes as Record<string, string>)
      continue
    }
    if (node.instance) {
      const template = doc.nodes[node.instance.componentId]
      if (template?.variableModes) Object.assign(modes, template.variableModes)
    }
    if (node.variableModes) Object.assign(modes, node.variableModes)
  }
  return modes
}

export function resolveVariantAxisBinding(
  doc: DesignDocument,
  nodeId: string,
  axis: string,
): VariantBindingResolution | undefined {
  if (!validVariantBindingAxis(axis)) return undefined
  const node = doc.nodes[nodeId]
  if (!node?.instance) return undefined
  const path = variantBindingPath(axis)
  const variableId = effectiveVariantBindingMap(doc, node)[path]
  if (!variableId) return undefined
  const modes = effectiveVariantModes(doc, nodeId)
  const variable = doc.designSystem?.variables[variableId]
  if (!variable) {
    return { axis, path, variableId, modes, status: 'missing-variable' }
  }
  if (!['string', 'number', 'boolean'].includes(variable.kind)) {
    return { axis, path, variableId, variableName: variable.name, kind: variable.kind, modes, status: 'incompatible' }
  }
  let value: string | number | boolean
  try {
    const resolved = variableValue(doc.designSystem!, variableId, modes)
    if (typeof resolved !== 'string' && typeof resolved !== 'number' && typeof resolved !== 'boolean') {
      return { axis, path, variableId, variableName: variable.name, kind: variable.kind, modes, status: 'unresolved' }
    }
    value = resolved
  } catch {
    return { axis, path, variableId, variableName: variable.name, kind: variable.kind, modes, status: 'unresolved' }
  }
  const source = doc.nodes[node.instance.componentId]
  if (!source?.component) {
    return { axis, path, variableId, variableName: variable.name, kind: variable.kind, modes, value, status: 'unresolved' }
  }
  const axisValue = source.component.variants[axis]
  if (axisValue === undefined) {
    return { axis, path, variableId, variableName: variable.name, kind: variable.kind, modes, value, status: 'unresolved' }
  }
  const set = variantOwner(doc, source.id)
  const members = set ? variantMembers(doc, set) : [source.id]
  const axisValues = members
    .map(memberId => doc.nodes[memberId]?.component?.variants[axis])
    .filter((candidate): candidate is string => candidate !== undefined)
  let targetId: string | undefined
  let bestScore = -1
  for (const memberId of members) {
    const member = doc.nodes[memberId]
    const component = member?.component
    if (!component) continue
    const candidateAxis = component.variants[axis]
    if (candidateAxis === undefined || !variantAxisValueMatches(candidateAxis, variable.kind, value, axisValues)) continue
    let score = 0
    for (const [key, previous] of Object.entries(source.component.variants)) {
      if (key === axis) continue
      if (component.variants[key] === previous) score++
    }
    if (score > bestScore) {
      bestScore = score
      targetId = memberId
    }
  }
  return {
    axis, path, variableId, variableName: variable.name, kind: variable.kind, modes, value,
    axisValue, status: targetId ? 'matched' : 'unmatched', targetId,
  }
}

export function assertVariantBindingCompatible(
  doc: DesignDocument,
  instanceId: string,
  axis: string,
  variableId: string,
) {
  const node = doc.nodes[instanceId]
  if (!node?.instance) throw new Error('变体轴变量只能绑定到组件实例')
  if (!validVariantBindingAxis(axis)) throw new Error('变体轴名称无效')
  const source = doc.nodes[node.instance.componentId]
  if (!source?.component) throw new Error('实例缺少主组件')
  if (!Object.hasOwn(source.component.variants, axis)) throw new Error(`未知变体轴: ${axis}`)
  const variable = doc.designSystem?.variables[variableId]
  if (!variable) throw new Error('变量不存在')
  if (!['string', 'number', 'boolean'].includes(variable.kind))
    throw new Error('变体轴变量必须为字符串、数字或布尔类型')
}

export function bindVariantAxisVariable(
  doc: DesignDocument,
  instanceId: string,
  axis: string,
  variableId: string,
) {
  assertVariantBindingCompatible(doc, instanceId, axis, variableId)
  writeVariantAxisBinding(doc, instanceId, axis, variableId)
}

export function unbindVariantAxisVariable(doc: DesignDocument, instanceId: string, axis: string): boolean {
  if (!validVariantBindingAxis(axis)) return false
  return eraseVariantAxisBinding(doc, instanceId, axis)
}
