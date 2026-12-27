/** Guest-side legacy Sketch MSPath / MSLayer.layerWithPath compatibility.
 * It bridges SeparateShapes-style controllers to the local Sketch host ops
 * without exposing native Cocoa APIs. Coordinates stay in the source parent
 * container's local space. */
export const SKETCH_PATH_SHIM = String.raw`
  if (typeof globalThis.NSNull === 'undefined') globalThis.NSNull = __makeClassToken('NSNull')

  function __sketchIsKindOfClass(node, cls) {
    if (!cls) return false
    const target = typeof cls === 'string' ? cls : cls.__sketchClass
    return target === legacyClassName(node) || target === 'MSLayer'
  }
  function __sketchPathIsNull(value) {
    if (value === null || value === undefined) return true
    return typeof value.isKindOfClass === 'function' && value.isKindOfClass(globalThis.NSNull)
  }
  function __sketchPathBounds(contours) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (let i = 0; i < contours.length; i++) {
      for (let j = 0; j < contours[i].length; j++) {
        const point = contours[i][j]
        if (point.x < minX) minX = point.x
        if (point.y < minY) minY = point.y
        if (point.x > maxX) maxX = point.x
        if (point.y > maxY) maxY = point.y
      }
    }
    if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 0, height: 0 }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
  }
  function __sketchPathTranslate(contours, dx, dy) {
    return contours.map(function (contour) {
      return contour.map(function (point) { return { x: point.x + dx, y: point.y + dy } })
    })
  }
  function __sketchPathArea(contour) {
    let sum = 0
    for (let i = 0; i < contour.length; i++) {
      const a = contour[i], b = contour[(i + 1) % contour.length]
      sum += a.x * b.y - b.x * a.y
    }
    return sum / 2
  }
  function __sketchPointInContour(point, contour) {
    let inside = false
    for (let i = 0, j = contour.length - 1; i < contour.length; j = i++) {
      const a = contour[i], b = contour[j]
      if ((a.y > point.y) !== (b.y > point.y) &&
          point.x < ((b.x - a.x) * (point.y - a.y)) / ((b.y - a.y) || 1e-12) + a.x) inside = !inside
    }
    return inside
  }
  function __sketchContourBox(contour) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (let i = 0; i < contour.length; i++) {
      const point = contour[i]
      if (point.x < minX) minX = point.x
      if (point.y < minY) minY = point.y
      if (point.x > maxX) maxX = point.x
      if (point.y > maxY) maxY = point.y
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
  }
  function __sketchSplitPathContours(contours) {
    if (!Array.isArray(contours) || !contours.length) return []
    const valid = contours.filter(function (contour) { return Array.isArray(contour) && contour.length >= 3 })
    if (!valid.length) return []
    if (valid.length === 1) return [[valid[0]]]
    const meta = valid.map(function (contour) {
      const box = __sketchContourBox(contour)
      return { area: Math.abs(__sketchPathArea(contour)), box: box, parent: -1 }
    })
    for (let i = 0; i < valid.length; i++) {
      const sample = valid[i][0]
      let best = -1, bestArea = Infinity
      for (let j = 0; j < valid.length; j++) {
        if (i === j || meta[j].area <= meta[i].area + 1e-9) continue
        const box = meta[j].box
        if (sample.x < box.x - 1e-7 || sample.x > box.x + box.width + 1e-7 ||
            sample.y < box.y - 1e-7 || sample.y > box.y + box.height + 1e-7) continue
        if (__sketchPointInContour(sample, valid[j]) && meta[j].area < bestArea) {
          best = j
          bestArea = meta[j].area
        }
      }
      meta[i].parent = best
    }
    const groups = new Map()
    for (let i = 0; i < valid.length; i++) {
      let root = i
      let guard = 0
      while (meta[root].parent >= 0 && guard++ <= valid.length) root = meta[root].parent
      if (!groups.has(root)) groups.set(root, [])
      groups.get(root).push(valid[i])
    }
    return Array.from(groups.values())
  }
  function __sketchPath(contours, parentId) {
    const path = {
      __sketchPath: true,
      contours: contours,
      parentId: parentId || null,
      isKindOfClass: function () { return false },
      booleanSubtractWith: function (other) { return __sketchPathBoolean(path, other, 'subtract') },
      booleanIntersectWith: function (other) { return __sketchPathBoolean(path, other, 'intersect') },
      CGPath: function () {
        throw new Error('unsupported_api: MSPath.CGPath is not available in Futureox Design')
      },
    }
    return path
  }
  function __sketchPathFromLayer(node) {
    const id = node && typeof node.id === 'string' ? node.id : null
    if (!id) throw new Error('invalid_value: Layer has no identity')
    const snapshot = host('sketchLayerPath', { id: id })
    if (!snapshot || !Array.isArray(snapshot.contours)) {
      return __sketchPath([], snapshot ? snapshot.parentId : null)
    }
    return __sketchPath(snapshot.contours, snapshot.parentId)
  }
  function __sketchPathBoolean(left, right, operation) {
    if (!left || !left.__sketchPath) throw new Error('invalid_value: Expected a path from pathInFrameWithTransforms()')
    if (__sketchPathIsNull(right)) {
      throw new Error('invalid_value: Expected a Sketch path argument')
    }
    if (!right.__sketchPath) throw new Error('invalid_value: Expected a path from pathInFrameWithTransforms()')
    const result = host('sketchPathBoolean', {
      left: { contours: left.contours, parentId: left.parentId || null },
      right: { contours: right.contours, parentId: right.parentId || null },
      operation: operation,
    })
    if (!result || !Array.isArray(result.contours)) return null
    return __sketchPath(result.contours, result.parentId)
  }
  function __sketchShapeGroupWithPath(path) {
    if (__sketchPathIsNull(path)) path = __sketchPath([], null)
    if (!path || !path.__sketchPath) throw new Error('invalid_value: MSShapeGroup.layerWithPath expects a Sketch path')
    const contours = path.contours
    const parentId = path.parentId || null
    const box = __sketchPathBounds(contours)
    const pieces = __sketchSplitPathContours(contours)
    const group = {
      __sketchShapeGroup: true,
      isKindOfClass: function () { return false },
      layers: function () {
        return legacyList(pieces.map(function (piece) {
          const local = __sketchPathTranslate(piece, -box.x, -box.y)
          return {
            __sketchPathLayerRef: true,
            isKindOfClass: function () { return false },
            pathInFrameWithTransforms: function () { return __sketchPath(local, parentId) },
          }
        }))
      },
      frame: function () {
        return {
          x: function () { return box.x },
          y: function () { return box.y },
          width: function () { return box.width },
          height: function () { return box.height },
          minX: function () { return box.x },
          minY: function () { return box.y },
          maxX: function () { return box.x + box.width },
          maxY: function () { return box.y + box.height },
          setX: function () { return group },
          setY: function () { return group },
        }
      },
      setName: function () { return group },
      setStyle: function () { return group },
    }
    return group
  }
  function __sketchLayerWithPath(path) {
    if (__sketchPathIsNull(path)) path = __sketchPath([], null)
    if (!path || !path.__sketchPath) throw new Error('invalid_value: MSLayer.layerWithPath expects a Sketch path')
    const state = {
      contours: path.contours,
      parentId: path.parentId || null,
      origin: { x: 0, y: 0 },
      name: 'Shape',
      styleSourceId: null,
      materializedId: null,
    }
    const box = __sketchPathBounds(state.contours)
    let frame = null
    function makeFrame() {
      const proxy = {
        x: function () { return state.origin.x },
        y: function () { return state.origin.y },
        width: function () { return box.width },
        height: function () { return box.height },
        setX: function (value) { state.origin.x = Number(value) || 0; return proxy },
        setY: function (value) { state.origin.y = Number(value) || 0; return proxy },
        minX: function () { return state.origin.x },
        midX: function () { return state.origin.x + box.width / 2 },
        maxX: function () { return state.origin.x + box.width },
        minY: function () { return state.origin.y },
        midY: function () { return state.origin.y + box.height / 2 },
        maxY: function () { return state.origin.y + box.height },
        origin: function () { return { x: state.origin.x, y: state.origin.y } },
        size: function () { return { width: box.width, height: box.height } },
      }
      return proxy
    }
    const layer = {
      __pathLayer: true,
      __sketchState: state,
      isKindOfClass: function () { return false },
      setName: function (value) { state.name = String(value); return layer },
      setStyle: function (style) {
        if (style && typeof style.__sketchStyleNode === 'string') state.styleSourceId = style.__sketchStyleNode
        return layer
      },
      frame: function () { if (!frame) frame = makeFrame(); return frame },
      pathInFrameWithTransforms: function () { return __sketchPath(state.contours, state.parentId) },
      selected: false,
      removeFromParent: function () {},
      remove: function () {},
    }
    Object.defineProperty(layer, 'name', {
      configurable: true,
      get: function () { return function () { return state.name } },
      set: function (value) { state.name = String(value) },
    })
    Object.defineProperty(layer, 'id', {
      configurable: true,
      value: function () { return state.materializedId || '' },
    })
    return layer
  }
  function __sketchSvgPathData(contours) {
    const parts = []
    for (let i = 0; i < contours.length; i++) {
      const contour = contours[i]
      if (contour.length < 3) continue
      let data = 'M ' + contour[0].x + ' ' + contour[0].y
      for (let j = 1; j < contour.length; j++) data += ' L ' + contour[j].x + ' ' + contour[j].y
      parts.push(data + ' Z')
    }
    return parts.join(' ')
  }
  function __sketchMaterializePathLayer(layer, parentNode) {
    if (!layer || !layer.__pathLayer) return null
    const state = layer.__sketchState
    if (state.materializedId) return figma.getNodeById(state.materializedId)
    const contours = __sketchPathTranslate(state.contours, state.origin.x, state.origin.y)
      .filter(function (contour) { return contour.length >= 3 })
    const box = __sketchPathBounds(contours)
    if (!contours.length || !(box.width > 1e-7) || !(box.height > 1e-7)) return null
    const localContours = __sketchPathTranslate(contours, -box.x, -box.y)
    const vector = figma.createVector()
    vector.fills = []
    vector.strokes = []
    vector.vectorPaths = [{ windingRule: 'EVENODD', data: __sketchSvgPathData(localContours) }]
    if (parentNode && typeof parentNode.appendChild === 'function') {
      parentNode.appendChild(vector)
    }
    vector.x = box.x
    vector.y = box.y
    vector.name = state.name
    if (state.styleSourceId) {
      const source = figma.getNodeById(state.styleSourceId)
      if (source) {
        const fills = source.fills
        if (Array.isArray(fills)) vector.fills = fills
        const strokes = source.strokes
        if (Array.isArray(strokes)) vector.strokes = strokes
        const effects = source.effects
        if (Array.isArray(effects)) vector.effects = effects
        if (typeof source.opacity === 'number') vector.opacity = source.opacity
        if (typeof source.blendMode === 'string') vector.blendMode = source.blendMode
      }
    }
    state.materializedId = vector.id
    layer.__materializedId = vector.id
    return vector
  }
  function __sketchApplyLegacyStyle(node, style) {
    if (style && typeof style === 'object' && typeof globalThis.__applySketchLegacyTextStyle === 'function' &&
        (style.__sketchLegacyTextStyle === true || typeof style.__sketchLegacySharedStyleId === 'string')) {
      globalThis.__applySketchLegacyTextStyle(node, style)
      return
    }
    if (!style || typeof style !== 'object' || typeof style.__sketchStyleNode !== 'string') return
    const source = figma.getNodeById(style.__sketchStyleNode)
    if (!source) return
    const fills = source.fills
    if (Array.isArray(fills)) node.fills = fills
    const strokes = source.strokes
    if (Array.isArray(strokes)) node.strokes = strokes
    const effects = source.effects
    if (Array.isArray(effects)) node.effects = effects
    if (typeof source.opacity === 'number') node.opacity = source.opacity
    if (typeof source.blendMode === 'string') node.blendMode = source.blendMode
  }
  function __sketchChangeSelection(parentNode, layers) {
    const list = __sketchToArray(layers)
    const ids = []
    for (let i = 0; i < list.length; i++) {
      const layer = list[i]
      if (!layer) continue
      let id = null
      if (layer.__pathLayer) {
        if (layer.__materializedId) id = layer.__materializedId
        else if (parentNode && typeof parentNode.appendChild === 'function') {
          const materialized = __sketchMaterializePathLayer(layer, parentNode)
          if (materialized) id = materialized.id
        }
      } else if (layer._figmaNode && typeof layer._figmaNode.id === 'string') id = layer._figmaNode.id
      else if (typeof layer.id === 'function') id = layer.id()
      else if (typeof layer.id === 'string') id = layer.id
      if (id) ids.push(id)
    }
    const pageId = parentNode && typeof parentNode.id === 'string' ? parentNode.id : figma.currentPage.id
    host('setSketchSelection', { ids: ids, pageId: pageId })
    return true
  }
`
