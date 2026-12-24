/** Variant axis/value validation shared by document admission, FIG import and
 * variant-binding paths. `.fig` serializes variants as `Key=Value` joined by
 * `, `, so names that cannot be represented without ambiguity fail closed. */
import { utf8ByteLength } from './shared/encoding'

export const FORBIDDEN_VARIANT_AXES = new Set(['__proto__', 'constructor', 'prototype'])
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/
const DELIMITER = /[=,]/

export function validVariantAxisName(axis: unknown): axis is string {
  return typeof axis === 'string' && axis.trim().length > 0 && utf8ByteLength(axis) <= 128 &&
    !FORBIDDEN_VARIANT_AXES.has(axis) && !CONTROL.test(axis) && !DELIMITER.test(axis)
}

export function validVariantValue(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && utf8ByteLength(value) <= 128 &&
    !CONTROL.test(value) && !DELIMITER.test(value)
}

export function validVariantMap(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.entries(value as Record<string, unknown>).every(([axis, item]) =>
    validVariantAxisName(axis) && validVariantValue(item))
}
