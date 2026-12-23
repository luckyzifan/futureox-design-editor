/** Local Sketch color-variable compatibility over the existing Figma binding transaction. */
export const SKETCH_SWATCH_SOURCE = `
  const sketchSwatchReferenceIds = new WeakMap()
  function makeSketchSwatches() {
    return Object.freeze(host('readSketchSwatches', {}).map(function (item) {
      const color = item.color
      const ref = Object.freeze(__makeMSColor(color.r, color.g, color.b, color.a))
      sketchSwatchReferenceIds.set(ref, item.id)
      return Object.freeze({ id: item.id,
        get name() { return item.name },
        set name(_value) { throw new Error('unsupported_api: Sketch swatch renaming is not supported by this adapter') },
        get color() { return rgbaToSketchHex(color, color.a) },
        set color(_value) { throw new Error('unsupported_api: Sketch swatch editing is not supported by this adapter') },
        referencingColor: ref })
    }))
  }
  function sketchSolidSwatchPaintColor(node, index) {
    const paint = (Array.isArray(node.fills) ? node.fills : [])[index]
    if (!paint || paint.type !== 'SOLID') return null
    const binding = paint.boundVariables && paint.boundVariables.color
    if (binding) {
      const variable = figma.variables.getVariableById(binding.id)
      if (variable) {
        const resolved = variable.resolveForConsumer(node)
        if (resolved && resolved.resolvedType === 'COLOR') return resolved.value
      }
    }
    return { r: paint.color.r, g: paint.color.g, b: paint.color.b, a: paint.opacity }
  }
  function sketchSolidSwatchPaintHex(node, index) {
    const color = sketchSolidSwatchPaintColor(node, index)
    return color ? rgbaToSketchHex(color, color.a) : null
  }
  function sketchNativeSwatchColor(node, index) {
    const color = sketchSolidSwatchPaintColor(node, index)
    if (!color) return null
    const result = __makeMSColor(color.r, color.g, color.b, color.a)
    result.swatchID = function () {
      const current = (Array.isArray(node.fills) ? node.fills : [])[index]
      return current && current.boundVariables && current.boundVariables.color ? current.boundVariables.color.id : null
    }
    return result
  }
  function setSketchSolidSwatchColor(node, index, value) {
    const paints = (Array.isArray(node.fills) ? node.fills : []).slice()
    const paint = paints[index]
    if (!paint || paint.type !== 'SOLID') throw new Error('unsupported_api: Sketch color variables require an existing solid fill')
    if (node.fillStyleId || (node.type === 'TEXT' && node.textStyleId))
      throw new Error('unsupported_api: Sketch swatch write on linked shared style is not supported')
    const id = sketchSwatchReferenceIds.get(value)
    if (id) {
      const variable = figma.variables.getVariableById(id)
      if (!variable) throw new Error('not_found: Sketch color variable no longer exists')
      paints[index] = figma.variables.setBoundVariableForPaint(paint, 'color', variable)
    } else {
      if (typeof value !== 'string' || !/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(value))
        throw new Error('invalid_value: Sketch color must be a hexadecimal string or a local referencingColor')
      const color = parseSketchColor(value)
      const next = figma.variables.setBoundVariableForPaint(paint, 'color', null)
      next.color = { r: color.r, g: color.g, b: color.b }
      next.opacity = color.a
      paints[index] = next
    }
    node.fills = paints
  }
`
