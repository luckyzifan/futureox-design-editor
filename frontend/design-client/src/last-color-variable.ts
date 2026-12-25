import { effectiveVariableModesForNode, variableValue } from './design-system'
import type { UiMode } from './interface-preference'
import type { DesignDocument, DesignNode } from './model'

export const LAST_COLOR_VARIABLE_KEY = 'forma.sketch-last-color-variable.v1'

type RememberedColorVariable = { id: string; color?: string }

function readRecord(): RememberedColorVariable | undefined {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(LAST_COLOR_VARIABLE_KEY)
    if (!raw || raw.length > 1024) return undefined
    try {
      const parsed = JSON.parse(raw) as Partial<RememberedColorVariable>
      return typeof parsed.id === 'string' && parsed.id.length <= 128
        ? { id: parsed.id, ...(typeof parsed.color === 'string' ? { color: parsed.color } : {}) }
        : undefined
    } catch (error) {
      void error
      return raw.length <= 128 ? { id: raw } : undefined
    }
  } catch (error) { void error; return undefined }
}

export function readLastColorVariable(): string | undefined {
  return readRecord()?.id
}

export function readLastColorVariableRecord(): RememberedColorVariable | undefined {
  return readRecord()
}

export function rememberLastColorVariable(id: string, color?: string): void {
  if (!id || id.length > 128 || id.startsWith('__')) return
  const record: RememberedColorVariable = { id, ...(color ? { color } : {}) }
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(LAST_COLOR_VARIABLE_KEY, JSON.stringify(record)) } catch (error) { void error }
}

/** Resolve the active-mode value for a just-bound variable so new Sketch text
 * can inherit the same authored color as well as the binding. */
export function rememberColorVariableForNode(doc: DesignDocument, nodeId: string, id: string): void {
  const system = doc.designSystem
  const variable = system?.variables[id]
  if (!system || !variable || variable.kind !== 'color') return
  try {
    const resolved = variableValue(system, id, effectiveVariableModesForNode(doc, nodeId), new Set(), variable.collection)
    rememberLastColorVariable(id, typeof resolved === 'string' ? resolved : undefined)
  } catch (error) { void error; rememberLastColorVariable(id) }
}

/** New Sketch text layers inherit the last used local Color Variable. Stale
 * or library variables fail closed instead of creating a broken binding. */
export function applyRememberedColorVariableToNewText(doc: DesignDocument, node: DesignNode, uiMode?: UiMode): boolean {
  if ((uiMode && uiMode !== 'sketch') || node.kind !== 'text' || node.locked) return false
  const stored = readRecord()
  const id = stored?.id
  const variable = id ? doc.designSystem?.variables[id] : undefined
  const system = doc.designSystem
  if (!id || !variable || variable.kind !== 'color' || id.includes('/') || !system) {
    const bound = node.bindings?.['fills.0.color']
    if (bound && (!system || !system.variables[bound])) {
      delete node.bindings?.['fills.0.color']
      if (node.bindings && !Object.keys(node.bindings).length) delete node.bindings
    }
    return false
  }
  const fill = node.fills[0]
  if (!fill || fill.kind !== 'solid') return false
  let color: string | undefined = stored?.color
  try {
    const resolved = variableValue(system, id, effectiveVariableModesForNode(doc, node.id), new Set(), variable.collection)
    if (typeof resolved === 'string') color = resolved
  } catch (error) { void error; return false }
  if (!color) return false
  fill.color = color
  node.bindings = { ...(node.bindings ?? {}), 'fills.0.color': id }
  return true
}
