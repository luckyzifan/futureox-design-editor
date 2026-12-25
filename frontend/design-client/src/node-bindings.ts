import type { DesignNode, TextStyle } from './model'

/** Remove specific variable bindings from a draft node and delete `bindings` when empty. */
export function unbindNodeProperties(node: DesignNode, paths: readonly string[]): boolean {
  const bindings = node.bindings
  if (!bindings || !paths.length) return false
  let removed = false
  for (const path of paths) {
    if (Object.hasOwn(bindings, path)) {
      delete bindings[path]
      removed = true
    }
  }
  if (removed && !Object.keys(bindings).length) delete node.bindings
  return removed
}

/** Remove variable bindings matching a predicate and delete `bindings` when empty. */
export function unbindNodePropertiesWhere(node: DesignNode, predicate: (path: string) => boolean): boolean {
  const bindings = node.bindings
  if (!bindings) return false
  let removed = false
  for (const path of Object.keys(bindings)) {
    if (predicate(path)) {
      delete bindings[path]
      removed = true
    }
  }
  if (removed && !Object.keys(bindings).length) delete node.bindings
  return removed
}

/** Delete specific `styleRefs` entries and prune `styleRefs` when empty. */
export function deleteStyleRefFields(
  node: DesignNode,
  fields: readonly (keyof NonNullable<DesignNode['styleRefs']>)[],
): boolean {
  const refs = node.styleRefs
  if (!refs || !fields.length) return false
  let removed = false
  for (const field of fields) {
    if (Object.hasOwn(refs, field)) {
      delete refs[field]
      removed = true
    }
  }
  if (removed && !Object.keys(refs).length) delete node.styleRefs
  return removed
}

const BINDABLE_TEXT_STYLE_FIELDS = [
  'fontId',
  'weight',
  'lineHeight',
  'letterSpacing',
  'paragraphSpacing',
  'paragraphIndent',
] as const

/** Unbind any `textStyle.*` variables overridden by a text-style patch. */
export function unbindTextStylePatch(node: DesignNode, patch: Partial<TextStyle>): boolean {
  if (!node.bindings) return false
  const paths: string[] = []
  for (const field of BINDABLE_TEXT_STYLE_FIELDS) {
    if (Object.hasOwn(patch, field) && patch[field] !== undefined) paths.push(`textStyle.${field}`)
  }
  if ((patch.lineHeightAuto !== undefined || Object.hasOwn(patch, 'lineHeightPixels')) &&
      !paths.includes('textStyle.lineHeight')) {
    paths.push('textStyle.lineHeight')
  }
  return unbindNodeProperties(node, paths)
}
