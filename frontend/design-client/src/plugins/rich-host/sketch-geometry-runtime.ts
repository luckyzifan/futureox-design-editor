// Source fragments evaluated in the existing Sketch guest, not in the renderer host.
export const SKETCH_RECTANGLE_SOURCE = `  function Rectangle(x, y, width, height) {
    if (x && typeof x === 'object') {
      this.x = typeof x.x === 'number' ? x.x : 0
      this.y = typeof x.y === 'number' ? x.y : 0
      this.width = typeof x.width === 'number' ? x.width : 100
      this.height = typeof x.height === 'number' ? x.height : 100
    } else {
      this.x = typeof x === 'number' ? x : 0
      this.y = typeof y === 'number' ? y : 0
      this.width = typeof width === 'number' ? width : 100
      this.height = typeof height === 'number' ? height : 100
    }
  }
  Rectangle.prototype.offset = function (dx, dy) {
    this.x += dx
    this.y += dy
    return this
  }
  Rectangle.prototype.scale = function (sx, sy) {
    this.width *= sx
    this.height *= sy === undefined ? sx : sy
    return this
  }

  const pageCoordinates = [[1, 0, 0], [0, 1, 0]]
  function coordinateSpace(layer) {
    if (layer == null) return { matrix: pageCoordinates, pageId: null, spaceId: null }
    const node = coordinatePageNodes.get(layer) || selectionLayerNodes.get(layer)
    if (!node || node.removed) throw new TypeError('Expected a live Sketch layer or page coordinate space')
    let page = node
    while (page && page.type !== 'PAGE') page = page.parent
    if (!page) throw new TypeError('Expected a coordinate space on a Sketch page')
    return { matrix: node.type === 'PAGE' ? pageCoordinates : node.absoluteTransform, pageId: page.id, spaceId: node.type === 'PAGE' ? null : node.id }
  }
  Rectangle.prototype.changeBasis = function (options) {
    const from = options && options.from
    const to = options && options.to
    if (from == null && to == null) throw new TypeError('Expected a source or destination Sketch coordinate space')
    const source = coordinateSpace(from)
    const destination = coordinateSpace(to)
    if (source.pageId && destination.pageId && source.pageId !== destination.pageId) {
      throw new TypeError('Expected coordinate spaces on the same Sketch page')
    }
    const x0 = this.x
    const y0 = this.y
    if (!Number.isFinite(x0) || !Number.isFinite(y0)) throw new TypeError('Expected a finite rectangle origin')
    // Preserve exact subpixel positions when both sides name the same space.
    if (source.spaceId === destination.spaceId) return new Rectangle(x0, y0, this.width, this.height)
    const [[a, c, tx], [b, d, ty]] = source.matrix
    const [[e, g, ux], [f, h, uy]] = destination.matrix
    const dx = a * x0 + c * y0 + tx - ux
    const dy = b * x0 + d * y0 + ty - uy
    const det = e * h - f * g
    if (!Number.isFinite(det) || det === 0) throw new TypeError('Cannot invert the destination coordinate space')
    const x = (h * dx - g * dy) / det
    const y = (e * dy - f * dx) / det
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new TypeError('Coordinate conversion produced a non-finite point')
    // SketchAPI converts the origin only; width and height are not transformed.
    return new Rectangle(x, y, this.width, this.height)
  }

  function sketchFrameOrigin(node) {
    const w = Number(node.width) || 0, h = Number(node.height) || 0
    const rt = node.relativeTransform
    let m = [1, 0, 0, 1, Number(node.x) || 0, Number(node.y) || 0]
    if (Array.isArray(rt) && Array.isArray(rt[0]) && Array.isArray(rt[1])) {
      const a = Number(rt[0][0]), c = Number(rt[0][1]), tx = Number(rt[0][2])
      const b = Number(rt[1][0]), d = Number(rt[1][1]), ty = Number(rt[1][2])
      if ([a, b, c, d, tx, ty].every(Number.isFinite)) m = [a, b, c, d, tx, ty]
    }
    const cx = m[0] * w / 2 + m[2] * h / 2 + m[4]
    const cy = m[1] * w / 2 + m[3] * h / 2 + m[5]
    return { x: cx - w / 2, y: cy - h / 2 }
  }

  function finiteFrameNumber(value, label) {
    const num = Number(value)
    if (!Number.isFinite(num)) throw new Error('invalid_value: Frame.' + label + ' must be a finite number')
    return num
  }

  function applyFrame(node, frame) {
    if (!frame || typeof frame !== 'object') return
    const hasX = typeof frame.x === 'number'
    const hasY = typeof frame.y === 'number'
    const hasW = typeof frame.width === 'number'
    const hasH = typeof frame.height === 'number'
    if (hasX && !Number.isFinite(frame.x)) throw new Error('invalid_value: Frame.x must be a finite number')
    if (hasY && !Number.isFinite(frame.y)) throw new Error('invalid_value: Frame.y must be a finite number')
    if (hasW && !Number.isFinite(frame.width)) throw new Error('invalid_value: Frame.width must be a finite number')
    if (hasH && !Number.isFinite(frame.height)) throw new Error('invalid_value: Frame.height must be a finite number')
    if (hasX || hasY) {
      const origin = sketchFrameOrigin(node)
      const dx = hasX ? frame.x - origin.x : 0
      const dy = hasY ? frame.y - origin.y : 0
      if (dx !== 0) node.x = (Number(node.x) || 0) + dx
      if (dy !== 0) node.y = (Number(node.y) || 0) + dy
    }
    const w = hasW ? Math.max(0.01, frame.width) : node.width
    const h = hasH ? Math.max(0.01, frame.height) : node.height
    if (hasW || hasH) {
      node.resize(w, h)
    }
  }

  function makeFrameProxy(node) {
    const cached = frameProxies.get(node)
    if (cached) return cached
    let frame
    // Construct lazily: every property read below is served from the live node,
    // and assigning frame.x/y must not force a host readNode (and derived layout
    // solve) on a freshly created text layer (#5306).
    frame = new Proxy(new Rectangle(0, 0, 0, 0), {
      get: function (_t, prop) {
        // Sketch stores rotation separately from its unrotated frame origin;
        // recover that origin from the live parent-local matrix when rotated.
        if (prop === 'x' || prop === 'y') {
          const origin = sketchFrameOrigin(node)
          return prop === 'x' ? origin.x : origin.y
        }
        if (prop === 'width') return node.width
        if (prop === 'height') return node.height
        if (prop === 'changeBasis') return function (options) {
          return Rectangle.prototype.changeBasis.call(frame, options)
        }
        if (prop === 'offset') return function (dx, dy) {
          const ox = finiteFrameNumber(dx, 'x')
          const oy = finiteFrameNumber(dy, 'y')
          node.x = (Number(node.x) || 0) + ox
          node.y = (Number(node.y) || 0) + oy
          return frame
        }
        if (prop === 'scale') return function (sx, sy) {
          const fx = finiteFrameNumber(sx, 'width')
          const fy = finiteFrameNumber(sy === undefined ? sx : sy, 'height')
          node.resize(Math.max(0.01, node.width * fx), Math.max(0.01, node.height * fy))
          return frame
        }
        return undefined
      },
      set: function (_t, prop, value) {
        if (prop === 'x') {
          const nextX = finiteFrameNumber(value, 'x')
          if (host('setSketchUnrotatedFramePosition', { id: node.id, axis: 'x', value: nextX })) return true
          const origin = sketchFrameOrigin(node)
          const dx = nextX - origin.x
          if (dx !== 0) node.x = (Number(node.x) || 0) + dx
          return true
        }
        if (prop === 'y') {
          const nextY = finiteFrameNumber(value, 'y')
          if (host('setSketchUnrotatedFramePosition', { id: node.id, axis: 'y', value: nextY })) return true
          const origin = sketchFrameOrigin(node)
          const dy = nextY - origin.y
          if (dy !== 0) node.y = (Number(node.y) || 0) + dy
          return true
        }
        if (prop === 'width') {
          const nextW = finiteFrameNumber(value, 'width')
          node.resize(Math.max(0.01, nextW), node.height)
          return true
        }
        if (prop === 'height') {
          const nextH = finiteFrameNumber(value, 'height')
          node.resize(node.width, Math.max(0.01, nextH))
          return true
        }
        return true
      },
    })
    frameProxies.set(node, frame)
    return frame
  }

  // Local pages have no authored frame geometry and modern Sketch pages are
  // zero rects in page coordinates. Expose that read-only space for plugins
  // such as Sketch Snap, while keeping frame writes fail-closed.
  function rejectSketchPageFrameWrite() {
    throw new Error('unsupported_api: Sketch Page.frame is read-only in Futureox Design')
  }

  function makePageFrameProxy(node) {
    const cached = frameProxies.get(node)
    if (cached) return cached
    let frame
    frame = new Proxy(new Rectangle(0, 0, 0, 0), {
      get: function (_t, prop) {
        if (prop === 'x' || prop === 'y' || prop === 'width' || prop === 'height') return 0
        if (prop === 'changeBasis') return function (options) {
          return Rectangle.prototype.changeBasis.call(frame, options)
        }
        if (prop === 'offset' || prop === 'scale') return rejectSketchPageFrameWrite
        return undefined
      },
      set: function (_t, prop, value) {
        if (prop === 'x' || prop === 'y' || prop === 'width' || prop === 'height') rejectSketchPageFrameWrite()
        return true
      },
    })
    frameProxies.set(node, frame)
    return frame
  }

  function registerSketchPageCoordinateSpace(layer, pageNode) {
    coordinatePageNodes.set(layer, pageNode)
    Object.defineProperty(layer, 'frame', {
      enumerable: true,
      configurable: true,
      get: function () { return makePageFrameProxy(pageNode) },
      set: function () { rejectSketchPageFrameWrite() },
    })
  }

`

export const SKETCH_SCALE_SOURCE = `  function normalizeScaleOrigin(raw) {
    if (raw === undefined) return { x: 0, y: 0 }
    if (typeof raw !== 'string') {
      throw new Error('invalid_value: Layer.scale origin must be a ScaleOrigin or string')
    }
    const key = raw.replace(/[\\s_-]+/g, '').toLowerCase()
    const axes = SCALE_ORIGIN_AXES[key]
    if (!axes) throw new Error('invalid_value: Unknown Layer.scale origin "' + raw + '"')
    return { x: axes[0], y: axes[1] }
  }

  function collectSketchScalePlan(node, factor, isRoot, origin, depth, plan) {
    if (!node || depth > 64) throw new Error('invalid_value: Layer hierarchy is too deep to scale')
    const rt = node.relativeTransform
    let a = 1, b = 0, c = 0, d = 1, tx = Number(node.x), ty = Number(node.y)
    if (
      Array.isArray(rt) && rt.length >= 2 &&
      Array.isArray(rt[0]) && Array.isArray(rt[1]) &&
      rt[0].length >= 3 && rt[1].length >= 3
    ) {
      a = Number(rt[0][0]); c = Number(rt[0][1]); tx = Number(rt[0][2])
      b = Number(rt[1][0]); d = Number(rt[1][1]); ty = Number(rt[1][2])
    }
    const width = Number(node.width)
    const height = Number(node.height)
    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || !Number.isFinite(d) ||
        !Number.isFinite(tx) || !Number.isFinite(ty) || !Number.isFinite(width) || !Number.isFinite(height)) {
      throw new Error('invalid_value: Layer geometry is not finite')
    }
    const newWidth = Math.max(0.01, width * factor)
    const newHeight = Math.max(0.01, height * factor)
    let newTx = tx
    let newTy = ty
    if (isRoot) {
      const localX = origin.x * width
      const localY = origin.y * height
      newTx = tx - (factor - 1) * (a * localX + c * localY)
      newTy = ty - (factor - 1) * (b * localX + d * localY)
    } else {
      newTx = tx * factor
      newTy = ty * factor
    }
    if (!Number.isFinite(newWidth) || !Number.isFinite(newHeight) || !Number.isFinite(newTx) || !Number.isFinite(newTy) ||
        newWidth > 1e7 || newHeight > 1e7 || newTx < -1e7 || newTx > 1e7 || newTy < -1e7 || newTy > 1e7) {
      throw new Error('invalid_value: Layer.scale result is outside supported bounds')
    }
    const entry = { node: node, x: newTx, y: newTy, width: newWidth, height: newHeight }
    const strokes = node.strokes
    if (Array.isArray(strokes) && strokes.length > 0) {
      const weight = Number(node.strokeWeight)
      if (Number.isFinite(weight)) {
        const scaledWeight = weight * factor
        if (!Number.isFinite(scaledWeight) || scaledWeight < 0 || scaledWeight > 10000) {
          throw new Error('invalid_value: Layer.scale stroke thickness is outside supported bounds')
        }
        entry.strokeWeight = scaledWeight
      }
    }
    const radii = [node.topLeftRadius, node.topRightRadius, node.bottomRightRadius, node.bottomLeftRadius].map(Number)
    if (radii.some(function (value) { return Number.isFinite(value) && value > 0 })) {
      const scaledRadii = radii.map(function (value) { return Number.isFinite(value) ? value * factor : 0 })
      if (scaledRadii.some(function (value) { return !Number.isFinite(value) || value < 0 || value > 1e7 })) {
        throw new Error('invalid_value: Layer.scale corner radii are outside supported bounds')
      }
      entry.radii = scaledRadii
    }
    if (node.type === 'TEXT') {
      const size = Number(node.fontSize)
      if (Number.isFinite(size) && size > 0) {
        const scaledSize = size * factor
        if (!Number.isFinite(scaledSize) || scaledSize < 1 || scaledSize > 4096) {
          throw new Error('invalid_value: Layer.scale font size is outside supported bounds')
        }
        entry.fontSize = scaledSize
      }
    }
    plan.push(entry)
    const children = Array.isArray(node.children) ? node.children : []
    for (let i = 0; i < children.length; i++) {
      collectSketchScalePlan(children[i], factor, false, origin, depth + 1, plan)
    }
  }

  function applySketchScalePlan(plan) {
    for (let i = 0; i < plan.length; i++) {
      const item = plan[i]
      const target = item.node
      target.resize(item.width, item.height)
      target.x = item.x
      target.y = item.y
      if (item.strokeWeight !== undefined) target.strokeWeight = item.strokeWeight
      if (item.fontSize !== undefined) target.fontSize = item.fontSize
      if (item.radii !== undefined) {
        target.topLeftRadius = item.radii[0]
        target.topRightRadius = item.radii[1]
        target.bottomRightRadius = item.radii[2]
        target.bottomLeftRadius = item.radii[3]
      }
    }
  }

`
