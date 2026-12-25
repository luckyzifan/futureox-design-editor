import { PluginApiError } from './errors'
import type { PluginParameter } from './manifest'

export type PluginParameterValue = string | boolean | number | null
  | readonly PluginParameterValue[] | { readonly [key: string]: PluginParameterValue }

/** A finite JSON tree; navigation results are data only, not live guest objects. */
export function isPluginParameterValue(value: unknown): value is PluginParameterValue {
  let visited = 0
  let remaining = 16_384
  function visit(value: unknown, depth: number): boolean {
    if (++visited > 256 || depth > 8) return false
    if (value === null || typeof value === 'boolean') return true
    if (typeof value === 'number') return Number.isFinite(value)
    if (typeof value === 'string') return (remaining -= value.length) >= 0
    if (typeof value !== 'object') return false
    if (Array.isArray(value)) return value.length <= 64 && Array.from(value).every(item => visit(item, depth + 1))
    const proto = Object.getPrototypeOf(value)
    if (proto !== null && proto !== Object.prototype) return false
    const fields = Object.entries(value)
    return fields.length <= 64 && fields.every(([key, entry]) =>
      (remaining -= key.length) >= 0 && visit(entry, depth + 1))
  }
  return visit(value, 0)
}

export function parameterValues(value: Readonly<Record<string, PluginParameterValue>> | null | undefined) {
  if (value == null) return null
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new PluginApiError('invalid_value', 'Plugin parameters must be an object')
  const entries = Object.entries(value)
  if (!isPluginParameterValue(value))
    throw new PluginApiError('invalid_value', 'Plugin parameter values must be bounded JSON data')
  return Object.fromEntries(entries)
}

/** Normalize the panel's text placeholders without changing guest-supplied
 * suggestion data, including false, zero, null, or an explicit empty value. */
export function submittedPluginParameters(
  definitions: readonly PluginParameter[],
  values: Readonly<Record<string, PluginParameterValue>>,
  selectedLabels: Readonly<Record<string, string>>,
): { ok: true; values: Record<string, PluginParameterValue> } | { ok: false; missing: string } {
  const result = { ...values }
  for (const param of definitions) {
    const value = values[param.key]
    const blank = value === undefined || (typeof value === 'string' && value.trim() === '' && !Object.hasOwn(selectedLabels, param.key))
    if (!blank) continue
    if (!param.optional) return { ok: false, missing: param.name }
    delete result[param.key]
  }
  return { ok: true, values: result }
}

export type PluginParameterSuggestions = { suggestions: Array<{ name: string; data: PluginParameterValue; icon?: string }>; error: string | null }

/** Resolve an exact typed label to its guest value, in manifest order. Never
 * silently choose between equally named suggestions carrying distinct data. */
export async function resolveTypedPluginParameters(
  definitions: readonly PluginParameter[], values: Record<string, PluginParameterValue>,
  selectedLabels: Readonly<Record<string, string>>,
  suggest: (key: string, query: string, preceding: Readonly<Record<string, PluginParameterValue>>) => Promise<PluginParameterSuggestions>,
  isCurrent: () => boolean,
): Promise<{ ok: true; values: Record<string, PluginParameterValue> } | { ok: false; invalid: PluginParameter; choices: PluginParameterSuggestions } | null> {
  const resolved: Record<string, PluginParameterValue> = {}
  for (const param of definitions) {
    if (!isCurrent()) return null
    if (!Object.hasOwn(values, param.key)) continue
    const value = values[param.key]
    if (param.type === 'boolean' || Object.hasOwn(selectedLabels, param.key) || param.allowFreeform) {
      resolved[param.key] = value
      continue
    }
    const choices = await suggest(param.key, String(value), { ...resolved })
    if (!isCurrent()) return null
    const exact = choices.suggestions.filter(item => item.name === value)
    if (choices.error || !exact.length || exact.some(item => JSON.stringify(item.data) !== JSON.stringify(exact[0].data)))
      return { ok: false, invalid: param, choices }
    resolved[param.key] = exact[0].data
  }
  return { ok: true, values: resolved }
}
