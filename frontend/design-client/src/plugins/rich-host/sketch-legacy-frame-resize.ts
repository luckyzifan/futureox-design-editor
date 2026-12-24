// Legacy CocoaScript frame and proportion-resize bridge for the Sketch plugin
// guest runtime. Real Sketch semantics (MSLayer.h / MSRect.h class dumps):
// MSLayer exposes setWidthRespectingProportions and
// setHeightRespectingProportions beside a shouldConstrainProportions flag.
// Setting one dimension anchors the frame origin (top-left); the dependent
// dimension only follows proportionally while proportions are constrained,
// which plugins signal through frame().constrainProportions = true (e.g.
// Sketch-Icons before fitting an icon into a square). Unconstrained callers
// such as FlipSize set the named dimension exactly, so a width/height swap
// restored through midX/midY assignment keeps the layer centre exact.
//
// Injected as guest source next to the runtime shim; the constrain flag lives
// in per-run guest state, keyed by wrapped layer node, and is never persisted
// to the document.
export const SKETCH_LEGACY_FRAME_RESIZE_SOURCE = String.raw`
const constrainedProportions = new WeakSet()
function setLegacyLayerWidthRespectingProportions(node, width) {
  var nextWidth = Math.max(0.01, Number(width))
  if (constrainedProportions.has(node) && Number.isFinite(node.width) && node.width > 0) {
    // Constrained dependent dimension snaps to whole points.
    node.resize(nextWidth, Math.max(0.01, Math.round(node.height * (nextWidth / node.width))))
    return
  }
  node.resize(nextWidth, node.height)
}
function setLegacyLayerHeightRespectingProportions(node, height) {
  var nextHeight = Math.max(0.01, Number(height))
  if (constrainedProportions.has(node) && Number.isFinite(node.height) && node.height > 0) {
    // Constrained dependent dimension snaps to whole points.
    node.resize(Math.max(0.01, Math.round(node.width * (nextHeight / node.height))), nextHeight)
    return
  }
  node.resize(node.width, nextHeight)
}
// Pages keep a zero read-only frame in page coordinates; see modern Page.frame.
function makeLegacyPageFrame() {
  const rejectWrite = function () {
    throw new Error('unsupported_api: Sketch Page.frame is read-only in Futureox Design')
  }
  const methods = {
    setX: rejectWrite,
    setY: rejectWrite,
    setWidth: rejectWrite,
    setHeight: rejectWrite,
    minX: function () { return 0 },
    midX: function () { return 0 },
    maxX: function () { return 0 },
    minY: function () { return 0 },
    midY: function () { return 0 },
    maxY: function () { return 0 },
    setMinX: rejectWrite,
    setMidX: rejectWrite,
    setMaxX: rejectWrite,
    setMinY: rejectWrite,
    setMidY: rejectWrite,
    setMaxY: rejectWrite,
    origin: function () { return { x: 0, y: 0 } },
    size: function () { return { width: 0, height: 0 } },
    setRectByIgnoringProportions: rejectWrite,
    shouldConstrainProportions: function () { return false },
  }
  return new Proxy({}, {
    get: function (_t, prop) {
      if (prop in methods) return methods[prop]
      if (prop === 'constrainProportions') return false
      if (prop === 'x' || prop === 'y' || prop === 'width' || prop === 'height') return function () { return 0 }
      return undefined
    },
    set: function (_t, prop, value) {
      if (prop === 'constrainProportions') {
        if (value) rejectWrite()
        return true
      }
      if (prop === 'x' || prop === 'y' || prop === 'width' || prop === 'height' ||
          prop === 'minX' || prop === 'minY' || prop === 'maxX' || prop === 'maxY' ||
          prop === 'midX' || prop === 'midY') rejectWrite()
      return true
    },
  })
}
function makeLegacyLiveFrame(node) {
  if (node.type === 'PAGE') return makeLegacyPageFrame()
  const setRect = function (rect) {
    if (!rect) return
    const x = typeof rect.x === 'function' ? rect.x() : Number(rect.x !== undefined ? rect.x : rect.origin && rect.origin.x || 0)
    const y = typeof rect.y === 'function' ? rect.y() : Number(rect.y !== undefined ? rect.y : rect.origin && rect.origin.y || 0)
    const w = typeof rect.width === 'function' ? rect.width() : Number(rect.width !== undefined ? rect.width : rect.size && rect.size.width || node.width)
    const h = typeof rect.height === 'function' ? rect.height() : Number(rect.height !== undefined ? rect.height : rect.size && rect.size.height || node.height)
    if (Number.isFinite(x)) node.x = x
    if (Number.isFinite(y)) node.y = y
    if (Number.isFinite(w) || Number.isFinite(h)) {
      node.resize(Math.max(0.01, Number.isFinite(w) ? w : node.width), Math.max(0.01, Number.isFinite(h) ? h : node.height))
    }
  }
  // FlipSize's legacy command saves the frame midpoint before swapping local
  // dimensions. Preserve the visual center in parent coordinates even when
  // the layer is rotated/reflected; other legacy plugins keep frame semantics.
  const flipCenter = __pluginMeta.pluginId === 'de.apertureless.sketch-flip-size' && __pluginMeta.command === 'flip'
  const midOffset = function (axis) {
    if (!flipCenter) return (axis === 0 ? node.width : node.height) / 2
    const m = node.relativeTransform[axis]
    return (m[0] * node.width + m[1] * node.height) / 2
  }
  const methods = {
    setX: function (v) { node.x = Number(v); return proxy },
    setY: function (v) { node.y = Number(v); return proxy },
    setWidth: function (v) { node.resize(Math.max(0.01, Number(v)), node.height); return proxy },
    setHeight: function (v) { node.resize(node.width, Math.max(0.01, Number(v))); return proxy },
    minX: function () { return node.x },
    midX: function () { return node.x + midOffset(0) },
    maxX: function () { return node.x + node.width },
    minY: function () { return node.y },
    midY: function () { return node.y + midOffset(1) },
    maxY: function () { return node.y + node.height },
    setMinX: function (v) { node.x = Number(v); return proxy },
    setMidX: function (v) { node.x = Number(v) - midOffset(0); return proxy },
    setMaxX: function (v) { node.x = Number(v) - node.width; return proxy },
    setMinY: function (v) { node.y = Number(v); return proxy },
    setMidY: function (v) { node.y = Number(v) - midOffset(1); return proxy },
    setMaxY: function (v) { node.y = Number(v) - node.height; return proxy },
    origin: function () { return { x: node.x, y: node.y } },
    size: function () { return { width: node.width, height: node.height } },
    // Legacy guides plugins read layer.frame().rect() to measure edge and
    // center distances (#5773); keep the same origin/size shape as the layer
    // wrapper's rect().
    rect: function () {
      return {
        origin: { x: node.x, y: node.y },
        size: { width: node.width, height: node.height },
        x: function () { return node.x },
        y: function () { return node.y },
        width: function () { return node.width },
        height: function () { return node.height },
      }
    },
    setRectByIgnoringProportions: function (rect) { setRect(rect); return proxy },
    shouldConstrainProportions: function () { return constrainedProportions.has(node) },
  }
  const proxy = new Proxy({}, {
    get: function (_t, prop) {
      if (prop in methods) return methods[prop]
      if (prop === 'constrainProportions') return constrainedProportions.has(node)
      if (prop === 'x') return function () { return node.x }
      if (prop === 'y') return function () { return node.y }
      if (prop === 'width') return function () { return node.width }
      if (prop === 'height') return function () { return node.height }
      return undefined
    },
    set: function (_t, prop, value) {
      if (prop === 'constrainProportions') {
        if (value) constrainedProportions.add(node)
        else constrainedProportions.delete(node)
        return true
      }
      if (prop === 'x') { node.x = Number(value); return true }
      if (prop === 'y') { node.y = Number(value); return true }
      if (prop === 'width') { node.resize(Math.max(0.01, Number(value)), node.height); return true }
      if (prop === 'height') { node.resize(node.width, Math.max(0.01, Number(value))); return true }
      if (prop === 'minX') { node.x = Number(value); return true }
      if (prop === 'minY') { node.y = Number(value); return true }
      if (prop === 'maxX') { node.x = Number(value) - node.width; return true }
      if (prop === 'maxY') { node.y = Number(value) - node.height; return true }
      if (prop === 'midX') { node.x = Number(value) - midOffset(0); return true }
      if (prop === 'midY') { node.y = Number(value) - midOffset(1); return true }
      return true
    },
  })
  return proxy
}
`
