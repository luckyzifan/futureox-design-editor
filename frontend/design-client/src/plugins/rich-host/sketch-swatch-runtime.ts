/**
 * Guest-side Sketch Swatch / Color Variable bridge. Kept in a string module so
 * sketch-plugin.ts stays below the shipped file-size budget while running in
 * the same QuickJS closure as the rest of the Sketch adapter.
 */
export const SKETCH_SWATCH_SOURCE = `
  function sketchSwatchError(code, message) {
    return new Error(code + ': ' + message)
  }
  function sketchSwatchRead() {
    return host('readSketchSwatches', {})
  }
  function sketchSwatchInfo(id) {
    const list = sketchSwatchRead()
    for (let i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === id) return list[i]
    }
    throw sketchSwatchError('not_found', 'Sketch swatch does not exist')
  }
  function makeSketchReferencingColor(info) {
    const c = parseSketchColor(info.color)
    const ref = {
      r: c.r, g: c.g, b: c.b, a: c.a,
      red: function () { return c.r },
      green: function () { return c.g },
      blue: function () { return c.b },
      alpha: function () { return c.a },
      swatchID: function () { return info.id },
      toString: function () { return info.color },
    }
    Object.defineProperty(ref, '__sketchSwatchRefId', { value: info.id, enumerable: false })
    Object.defineProperty(ref, '__sketchReferencingColor', { value: true, enumerable: false })
    return ref
  }
  function sketchSwatchIdOf(value) {
    if (!value || typeof value !== 'object') return null
    if (typeof value.__sketchSwatchRefId === 'string' && value.__sketchSwatchRefId) return value.__sketchSwatchRefId
    if (value.type === 'Swatch' && typeof value.id === 'string' && value.id) return value.id
    return null
  }
  function sketchSwatchColorOf(value) {
    if (!value || typeof value !== 'object') return null
    if (typeof value.color === 'string') return value.color
    if (value.__sketchReferencingColor === true && typeof value.toString === 'function') return String(value)
    if (typeof value.toString === 'function' && value.toString !== Object.prototype.toString) {
      const text = String(value)
      if (/^#[0-9a-f]{6,8}$/i.test(text)) return text
    }
    return null
  }
  function makeSketchSwatch(id, initial) {
    const info = initial || sketchSwatchInfo(id)
    const swatch = { type: 'Swatch', id: info.id }
    Object.defineProperty(swatch, 'name', {
      enumerable: true, configurable: true,
      get: function () { return sketchSwatchInfo(id).name },
      set: function (value) {
        if (typeof value !== 'string') throw sketchSwatchError('invalid_value', 'Sketch swatch name must be a string')
        host('updateSketchSwatch', { id: id, name: value })
      },
    })
    Object.defineProperty(swatch, 'color', {
      enumerable: true, configurable: true,
      get: function () { return sketchSwatchInfo(id).color },
      set: function (value) {
        if (typeof value !== 'string') throw sketchSwatchError('invalid_value', 'Sketch swatch color must be a color string')
        host('updateSketchSwatch', { id: id, color: value })
      },
    })
    Object.defineProperty(swatch, 'referencingColor', {
      enumerable: false, configurable: true,
      get: function () { return makeSketchReferencingColor(sketchSwatchInfo(id)) },
    })
    return swatch
  }
  function makeSketchSwatchById(id) {
    const list = sketchSwatchRead()
    for (let i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === id) return makeSketchSwatch(id, list[i])
    }
    return undefined
  }
  function makeSketchSwatches() {
    const list = sketchSwatchRead().map(function (info) { return makeSketchSwatch(info.id, info) })
    function rejectMutation() {
      throw sketchSwatchError('unsupported_api', 'Sketch document.swatches array mutation is not supported')
    }
    return new Proxy(list, {
      set: rejectMutation,
      deleteProperty: rejectMutation,
      defineProperty: rejectMutation,
      get: function (target, prop) {
        if (typeof prop === 'string' && ['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'copyWithin', 'fill'].indexOf(prop) >= 0) {
          return rejectMutation
        }
        const value = target[prop]
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  }
  function sketchFillSwatchId(item) {
    if (!item || typeof item !== 'object') return null
    if (item.swatch !== undefined && item.swatch !== null) {
      const id = sketchSwatchIdOf(item.swatch)
      if (!id) throw sketchSwatchError('invalid_value', 'Fill.swatch must be a Sketch Swatch')
      return id
    }
    return sketchSwatchIdOf(item.color)
  }
  function sketchFillColorInput(item) {
    if (!item || typeof item !== 'object') return '#000000ff'
    if (item.swatch !== undefined && item.swatch !== null) {
      const color = sketchSwatchColorOf(item.swatch)
      if (color) return color
    }
    if (item.color !== undefined && item.color !== null) return item.color
    return '#000000ff'
  }
  function setSketchLiveFill(node, index, value, swatchId) {
    const currentFills = Array.isArray(node.fills) ? node.fills : []
    if (!currentFills[index]) throw sketchSwatchError('invalid_value', 'Sketch fill no longer exists')
    const next = currentFills.map(function (fill) { return Object.assign({}, fill) })
    const current = next[index]
    const boundId = swatchId === undefined ? sketchSwatchIdOf(value) : swatchId
    const c = parseSketchColor(value)
    const bound = Object.assign({}, current.boundVariables || {})
    if (boundId) bound.color = { type: 'VARIABLE_ALIAS', id: boundId }
    else delete bound.color
    next[index] = Object.assign({}, current, {
      type: 'SOLID',
      color: { r: c.r, g: c.g, b: c.b },
      opacity: c.a,
    })
    if (Object.keys(bound).length) next[index].boundVariables = bound
    else delete next[index].boundVariables
    node.fills = next
  }
  function makeSketchSwatchConstructor() {
    function Swatch() {
      throw sketchSwatchError('unsupported_api', 'Creating Sketch Swatches is not supported in this local host')
    }
    Swatch.from = function (object) {
      if (object && object.type === 'Swatch' && typeof object.id === 'string') return object
      throw sketchSwatchError('unsupported_api', 'Creating Sketch Swatches is not supported in this local host')
    }
    Swatch.instantiate = function (id) {
      if (id === undefined || id === null) return undefined
      return makeSketchSwatchById(String(id))
    }
    Swatch.type = 'Swatch'
    return Swatch
  }
`
