/**
 * Bounded legacy Sketch ruler-data bridge for page, frame and section owners
 * (#5773). Guest-side helpers injected into the isolated QuickJS Sketch
 * runtime next to the Cocoa bridge. Sketch's verticalRulerData stores
 * horizontal guide lines (FD axis 'y'); horizontalRulerData stores vertical
 * guide lines (FD axis 'x'). Every mutation rides one host call running the
 * same page.update/node.update kernel operation as the figma page.guides
 * setter, so guides stay undoable, atomic, schema-validated, and persist in
 * the FD cold-open bytes. No native AppKit access is added here.
 */
export const SKETCH_RULER_BRIDGE_SOURCE = String.raw`
function __makeSketchRulerData(ownerId, axis) {
  const data = {
    addGuideWithGuide: function (position) {
      const value = Number(position)
      if (!Number.isFinite(value)) throw new Error('invalid_value: Sketch guide position must be a finite number')
      return host('sketchGuidesChange', { ownerId: ownerId, axis: axis, action: 'add', position: value })
    },
    numberOfGuides: function () {
      return host('sketchGuidesChange', { ownerId: ownerId, axis: axis, action: 'count' }).count
    },
    removeGuideAt: function (index) {
      const idx = Math.trunc(Number(index))
      if (!Number.isInteger(idx) || idx < 0) throw new Error('invalid_value: Sketch guide index must be a non-negative integer')
      host('sketchGuidesChange', { ownerId: ownerId, axis: axis, action: 'removeAt', index: idx })
      return data
    },
    guides: function () {
      return host('sketchGuidesChange', { ownerId: ownerId, axis: axis, action: 'list' }).positions
    },
  }
  Object.defineProperty(data, 'base', {
    enumerable: true,
    get: function () {
      const zero = function () { return 0 }
      return zero
    },
    set: function (value) {
      if (Number(value) !== 0)
        throw new Error('unsupported_api: Sketch ruler base offsets are not supported in this host; guides are measured from the owner origin (base 0)')
    },
  })
  return data
}

function __sketchRulerBaseZero() {
  return {
    x: { integerValue: function () { return 0 } },
    y: { integerValue: function () { return 0 } },
  }
}

// Legacy Sketch currentArtboard: the top-level page scope (frame or section)
// that contains the first selected layer, or null when the selection sits
// directly on the page or on ordinary groups.
function __sketchCurrentArtboardOf(figma, node) {
  if (figma.currentPage.id !== node.id) return null
  const selected = figma.currentPage.selection || []
  let at = null
  for (let i = 0; i < selected.length; i++) {
    if (selected[i] && selected[i].id) { at = figma.getNodeById(selected[i].id); break }
  }
  if (!at) return null
  while (at.parent && at.parent.type !== 'PAGE' && at.parent.type !== 'DOCUMENT') at = at.parent
  if (!at.parent || at.parent.type !== 'PAGE') return null
  if (at.type !== 'FRAME' && at.type !== 'SECTION') return null
  return at
}

// CocoaScript convertRect:toCoordinateSpace: with a nil target space lifts a
// child rect from the receiver's local child space into page space (#5773).
// The receiver is the rect's owning layer; only unrotated ancestors are
// supported, rotated chains fail closed with an explicit error.
function __sketchConvertRectToPageSpace(node, rect, makeRectValue) {
  if (rect === null || rect === undefined) throw new Error('invalid_value: convertRect_toCoordinateSpace_ requires a rect')
  const rectX = typeof rect.x === 'function' ? rect.x() : Number(rect.origin ? rect.origin.x : rect.x || 0)
  const rectY = typeof rect.y === 'function' ? rect.y() : Number(rect.origin ? rect.origin.y : rect.y || 0)
  const rectW = typeof rect.width === 'function' ? rect.width() : Number(rect.size ? rect.size.width : rect.width || 0)
  const rectH = typeof rect.height === 'function' ? rect.height() : Number(rect.size ? rect.size.height : rect.height || 0)
  let x = rectX
  let y = rectY
  let width = rectW
  let height = rectH
  let at = node
  while (at && at.type !== 'PAGE' && at.type !== 'DOCUMENT') {
    const rt = at.relativeTransform
    if (Array.isArray(rt) && Array.isArray(rt[0]) && Array.isArray(rt[1])) {
      const sx = Number(rt[0][0]), sy = Number(rt[1][1])
      const tx = Number(rt[0][2]), ty = Number(rt[1][2])
      if (![sx, sy, tx, ty].every(Number.isFinite))
        throw new Error('invalid_value: convertRect_toCoordinateSpace_ requires a finite ancestor transform')
      if (Math.abs(Number(rt[0][1]) || 0) > 1e-9 || Math.abs(Number(rt[1][0]) || 0) > 1e-9)
        throw new Error('unsupported_api: convertRect_toCoordinateSpace_ cannot cross rotated ancestors in this host')
      // Frame guides are stored in owner-local coordinates, so do not
      // misapply a page-space distance to a scaled/mirrored guide owner.
      if (at.parent && at.parent.type === 'PAGE' && (at.type === 'FRAME' || at.type === 'SECTION') &&
          (Math.abs(sx - 1) > 1e-9 || Math.abs(sy - 1) > 1e-9))
        throw new Error('unsupported_api: convertRect_toCoordinateSpace_ cannot cross a scaled or mirrored artboard owner in this host')
      const x0 = sx * x + tx, x1 = sx * (x + width) + tx
      const y0 = sy * y + ty, y1 = sy * (y + height) + ty
      x = Math.min(x0, x1)
      y = Math.min(y0, y1)
      width = Math.abs(x1 - x0)
      height = Math.abs(y1 - y0)
    } else {
      x += Number(at.x) || 0
      y += Number(at.y) || 0
    }
    at = at.parent
  }
  return makeRectValue({ x: x, y: y, width: width, height: height })
}

function __installSketchRulerSurface(obj, node, touchApi, figma, legacyLayer, makeRectValue) {
  obj.parentObject = function () {
    touchApi()
    const p = node.parent
    if (!p || p.type === 'DOCUMENT') return null
    return legacyLayer(p)
  }
  obj.convertRect_toCoordinateSpace_ = function (rect, space) {
    touchApi()
    if (space !== null && space !== undefined)
      throw new Error('unsupported_api: convertRect_toCoordinateSpace_ supports only the nil (page) coordinate space in this host')
    return __sketchConvertRectToPageSpace(node, rect, makeRectValue)
  }
  if (node.type === 'PAGE') {
    obj.currentArtboard = function () {
      touchApi()
      const artboard = __sketchCurrentArtboardOf(figma, node)
      return artboard ? legacyLayer(artboard) : null
    }
    // FD page rulers have no base offset: page guides are absolute page
    // coordinates, which matches Sketch's zero page ruler base.
    obj.rulerBase = function () { touchApi(); return __sketchRulerBaseZero() }
    obj.verticalRulerData = function () { touchApi(); return __makeSketchRulerData(node.id, 'y') }
    obj.horizontalRulerData = function () { touchApi(); return __makeSketchRulerData(node.id, 'x') }
  }
  if (node.type === 'FRAME' || node.type === 'SECTION') {
    // Sketch artboard rulers hold guide positions relative to the artboard
    // origin; FD frame/section guides render in the same local space.
    obj.verticalRulerData = function () { touchApi(); return __makeSketchRulerData(node.id, 'y') }
    obj.horizontalRulerData = function () { touchApi(); return __makeSketchRulerData(node.id, 'x') }
  }
  return obj
}
`
