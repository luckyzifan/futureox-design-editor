/**
 * Bounded, cross-platform local config dialog bridge for legacy Sketch AppKit
 * configuration panels (`NSAlert`, `NSView`, `NSComboBox`, `NSMatrix`,
 * `NSButtonCell`, `NSTextField`, `NSButton`, `NSFont`, `NSColor`) (#5017).
 *
 * Security & correctness invariants:
 * - Pure in-memory JS data models only: zero native OS / AppKit / Cocoa
 *   execution, zero arbitrary selector dispatch, zero filesystem/network access.
 * - Strict bounds on subviews, matrix cells, options, buttons, and string lengths.
 * - Interactive dialogs (any accessoryView fields or multi-button confirmations)
 *   ALWAYS route through the host `promptInputSync` callback and NEVER
 *   auto-confirm silently; headless hosts without `onPromptInput` fail closed
 *   with `ui_input_unavailable`.
 */
export const SKETCH_COCOA_DIALOG_SHIM = String.raw`
function __installSketchCocoaDialog(options) {
  const host = options.host
  const textOf = options.textOf
  const toArray = options.toArray
  const makeClassToken = options.makeClassToken
  const makeList = options.makeList
  const notify = options.notify
  const isPromptSuspendError = options.isPromptSuspendError

  const MAX_SUBVIEWS = 64
  const MAX_FIELDS = 32
  const MAX_OPTIONS = 64
  const MAX_MATRIX_CELLS = 64
  const MAX_BUTTONS = 8
  const MAX_TEXT = 500

  function clampText(value, limit) {
    const str = textOf(value)
    const max = limit || MAX_TEXT
    return str.length > max ? str.slice(0, max) : str
  }

  function normalizeRect(rect) {
    if (!rect || typeof rect !== 'object') {
      return { x: 0, y: 0, width: 0, height: 0, origin: { x: 0, y: 0 }, size: { width: 0, height: 0 } }
    }
    const raw = typeof rect === 'function' ? rect() : rect
    const x = Number(raw.origin ? raw.origin.x : (typeof raw.x === 'function' ? raw.x() : raw.x)) || 0
    const y = Number(raw.origin ? raw.origin.y : (typeof raw.y === 'function' ? raw.y() : raw.y)) || 0
    const w = Number(raw.size ? raw.size.width : (typeof raw.width === 'function' ? raw.width() : raw.width)) || 0
    const h = Number(raw.size ? raw.size.height : (typeof raw.height === 'function' ? raw.height() : raw.height)) || 0
    const fx = Number.isFinite(x) ? x : 0
    const fy = Number.isFinite(y) ? y : 0
    const fw = Number.isFinite(w) ? w : 0
    const fh = Number.isFinite(h) ? h : 0
    return { x: fx, y: fy, width: fw, height: fh, origin: { x: fx, y: fy }, size: { width: fw, height: fh } }
  }

  function defineFrameProperty(target, state) {
    target.setFrame = function (rect) {
      state.frame = normalizeRect(rect)
      return target
    }
    target.bounds = function () {
      const rect = normalizeRect(state.frame)
      return { origin: { x: rect.x, y: rect.y }, size: { width: rect.width, height: rect.height } }
    }
    Object.defineProperty(target, 'frame', {
      configurable: true,
      enumerable: true,
      get: function () {
        const current = state.frame
        const fn = function () { return current }
        fn.x = current.x
        fn.y = current.y
        fn.width = current.width
        fn.height = current.height
        fn.origin = current.origin
        fn.size = current.size
        return fn
      },
      set: function (rect) {
        state.frame = normalizeRect(rect)
      },
    })
  }

  function normalizeBoolState(value) {
    if (value === true) return 1
    if (value === false || value === null || value === undefined) return 0
    if (typeof value === 'number') return value !== 0 ? 1 : 0
    const s = String(value).trim().toLowerCase()
    return s !== '' && s !== '0' && s !== 'false' && s !== 'no' ? 1 : 0
  }

  globalThis.CGRectGetMinX = function (rect) { return normalizeRect(rect).x }
  globalThis.CGRectGetMinY = function (rect) { return normalizeRect(rect).y }
  globalThis.CGRectGetMaxX = function (rect) { const r = normalizeRect(rect); return r.x + r.width }
  globalThis.CGRectGetMaxY = function (rect) { const r = normalizeRect(rect); return r.y + r.height }
  globalThis.CGRectGetWidth = function (rect) { return normalizeRect(rect).width }
  globalThis.CGRectGetHeight = function (rect) { return normalizeRect(rect).height }
  globalThis.CGColorCreateGenericRGB = function (r, g, b, a) {
    return Object.freeze({
      __sketchClass: 'CGColor',
      r: Number(r) || 0,
      g: Number(g) || 0,
      b: Number(b) || 0,
      a: a === undefined ? 1 : (Number(a) || 0),
    })
  }

  globalThis.NSFont = makeClassToken('NSFont', {
    systemFontSize: function () { return 13 },
    systemFontOfSize: function (size) {
      return Object.freeze({ __sketchClass: 'NSFont', size: Number(size) || 13, bold: false })
    },
    boldSystemFontOfSize: function (size) {
      return Object.freeze({ __sketchClass: 'NSFont', size: Number(size) || 13, bold: true })
    },
  })

  globalThis.NSColor = makeClassToken('NSColor', {
    lightGrayColor: function () { return Object.freeze({ __sketchClass: 'NSColor', name: 'lightGray' }) },
    darkGrayColor: function () { return Object.freeze({ __sketchClass: 'NSColor', name: 'darkGray' }) },
    blackColor: function () { return Object.freeze({ __sketchClass: 'NSColor', name: 'black' }) },
    whiteColor: function () { return Object.freeze({ __sketchClass: 'NSColor', name: 'white' }) },
    labelColor: function () { return Object.freeze({ __sketchClass: 'NSColor', name: 'label' }) },
    secondaryLabelColor: function () { return Object.freeze({ __sketchClass: 'NSColor', name: 'secondaryLabel' }) },
    clearColor: function () { return Object.freeze({ __sketchClass: 'NSColor', name: 'clear' }) },
  })

  function makeView(frame) {
    const state = {
      frame: normalizeRect(frame),
      flipped: false,
      wantsLayer: false,
      backgroundColor: null,
      subviews: [],
    }
    const layerProxy = {
      setBackgroundColor: function (color) { state.backgroundColor = color; return this },
      backgroundColor: function () { return state.backgroundColor },
    }
    const view = {
      __sketchDialogKind: 'NSView',
      __sketchDialogState: state,
      setFlipped: function (flag) { state.flipped = Boolean(flag); return this },
      isFlipped: function () { return state.flipped },
      setWantsLayer: function (flag) { state.wantsLayer = Boolean(flag); return this },
      wantsLayer: function () { return state.wantsLayer },
      layer: function () { return layerProxy },
      addSubview: function (child) {
        if (!child || typeof child !== 'object' || child === view) return this
        if (state.subviews.length >= MAX_SUBVIEWS) {
          throw new Error('plugin_limit: Dialog view exceeds maximum subview count')
        }
        state.subviews.push(child)
        return this
      },
      subviews: function () { return makeList(state.subviews) },
      setNextKeyView: function () { return this },
    }
    defineFrameProperty(view, state)
    return view
  }

  globalThis.NSView = makeClassToken('NSView', {
    alloc: function () {
      return {
        init: function () { return makeView() },
        initWithFrame: function (frame) { return makeView(frame) },
      }
    },
    new: function () { return makeView() },
  })

  function makeTextField(frame) {
    const state = {
      frame: normalizeRect(frame),
      value: '',
      editable: true,
      selectable: true,
      bezeled: true,
      drawsBackground: true,
      font: { size: 13, bold: false },
      textColor: null,
      placeholder: '',
    }
    const field = {
      __sketchDialogKind: 'NSTextField',
      __sketchDialogState: state,
      setStringValue: function (v) { state.value = clampText(v, 2000); return this },
      stringValue: function () { return state.value },
      setEditable: function (b) { state.editable = Boolean(b); return this },
      isEditable: function () { return state.editable },
      setSelectable: function (b) { state.selectable = Boolean(b); return this },
      setBezeled: function (b) { state.bezeled = Boolean(b); return this },
      setDrawsBackground: function (b) { state.drawsBackground = Boolean(b); return this },
      setFont: function (f) { state.font = f && typeof f === 'object' ? f : { size: 13, bold: false }; return this },
      setTextColor: function (c) { state.textColor = c; return this },
      setPlaceholderString: function (v) { state.placeholder = clampText(v, 200); return this },
      setNextKeyView: function () { return this },
    }
    defineFrameProperty(field, state)
    return field
  }

  globalThis.NSTextField = makeClassToken('NSTextField', {
    alloc: function () {
      return {
        init: function () { return makeTextField() },
        initWithFrame: function (frame) { return makeTextField(frame) },
      }
    },
    new: function () { return makeTextField() },
  })

  function makeComboBox(frame) {
    const state = {
      frame: normalizeRect(frame),
      items: [],
      selectedIndex: -1,
      numberOfVisibleItems: 16,
      completes: false,
      editable: false,
    }
    const box = {
      __sketchDialogKind: 'NSComboBox',
      __sketchDialogState: state,
      addItemsWithObjectValues: function (rawItems) {
        const list = toArray(rawItems)
        for (let i = 0; i < list.length && state.items.length < MAX_OPTIONS; i++) {
          state.items.push(clampText(list[i], 200))
        }
        if (state.selectedIndex < 0 && state.items.length > 0) state.selectedIndex = 0
        return this
      },
      addItemWithObjectValue: function (item) {
        if (state.items.length < MAX_OPTIONS) state.items.push(clampText(item, 200))
        if (state.selectedIndex < 0 && state.items.length > 0) state.selectedIndex = 0
        return this
      },
      removeAllItems: function () { state.items = []; state.selectedIndex = -1; return this },
      selectItemAtIndex: function (rawIdx) {
        const idx = Math.trunc(Number(rawIdx))
        if (Number.isFinite(idx) && idx >= 0 && idx < state.items.length) {
          state.selectedIndex = idx
        } else if (state.items.length > 0) {
          state.selectedIndex = Math.max(0, Math.min(state.items.length - 1, Number.isFinite(idx) ? idx : 0))
        }
        return this
      },
      indexOfSelectedItem: function () { return state.selectedIndex },
      objectValueOfSelectedItem: function () {
        return state.selectedIndex >= 0 && state.selectedIndex < state.items.length ? state.items[state.selectedIndex] : null
      },
      stringValue: function () {
        return state.selectedIndex >= 0 && state.selectedIndex < state.items.length ? state.items[state.selectedIndex] : ''
      },
      setStringValue: function (v) {
        const wanted = clampText(v, 200)
        const idx = state.items.indexOf(wanted)
        if (idx >= 0) state.selectedIndex = idx
        return this
      },
      setNumberOfVisibleItems: function (n) { state.numberOfVisibleItems = Math.max(1, Math.min(64, Math.trunc(Number(n) || 16))); return this },
      setCompletes: function (b) { state.completes = Boolean(b); return this },
      setEditable: function (b) { state.editable = Boolean(b); return this },
      setNextKeyView: function () { return this },
    }
    defineFrameProperty(box, state)
    return box
  }

  globalThis.NSComboBox = makeClassToken('NSComboBox', {
    alloc: function () {
      return {
        init: function () { return makeComboBox() },
        initWithFrame: function (frame) { return makeComboBox(frame) },
      }
    },
    new: function () { return makeComboBox() },
  })

  function makeButtonCell(template) {
    const state = {
      buttonType: template && template.__cellState ? template.__cellState.buttonType : 0,
      title: template && template.__cellState ? template.__cellState.title : '',
      tag: template && template.__cellState ? template.__cellState.tag : 0,
      state: 0,
    }
    return {
      __sketchClass: 'NSButtonCell',
      __cellState: state,
      setButtonType: function (t) { state.buttonType = Math.trunc(Number(t) || 0); return this },
      buttonType: function () { return state.buttonType },
      setTitle: function (t) { state.title = clampText(t, 200); return this },
      title: function () { return state.title },
      setTag: function (n) { state.tag = Number.isFinite(Number(n)) ? Math.trunc(Number(n)) : 0; return this },
      tag: function () { return state.tag },
      setState: function (s) { state.state = normalizeBoolState(s); return this },
      state: function () { return state.state },
    }
  }

  globalThis.NSButtonCell = makeClassToken('NSButtonCell', {
    alloc: function () {
      return { init: function () { return makeButtonCell(null) } }
    },
    new: function () { return makeButtonCell(null) },
  })

  function makeMatrix(frame, mode, prototypeCell, rawRows, rawCols) {
    const rows = Math.max(1, Math.trunc(Number(rawRows) || 1))
    const cols = Math.max(1, Math.trunc(Number(rawCols) || 1))
    if (rows * cols > MAX_MATRIX_CELLS) {
      throw new Error('plugin_limit: NSMatrix exceeds maximum cell count')
    }
    const grid = []
    for (let r = 0; r < rows; r++) {
      const row = []
      for (let c = 0; c < cols; c++) row.push(makeButtonCell(prototypeCell))
      grid.push(row)
    }
    const state = {
      frame: normalizeRect(frame),
      mode: Math.trunc(Number(mode) || 0),
      rows: rows,
      cols: cols,
      grid: grid,
      selectedRow: 0,
      selectedCol: 0,
      cellSize: { width: 100, height: 20 },
    }
    const matrix = {
      __sketchDialogKind: 'NSMatrix',
      __sketchDialogState: state,
      setCellSize: function (size) {
        if (size && typeof size === 'object') {
          state.cellSize = { width: Number(size.width) || 100, height: Number(size.height) || 20 }
        }
        return this
      },
      setIntercellSpacing: function () { return this },
      numberOfRows: function () { return state.rows },
      numberOfColumns: function () { return state.cols },
      cellAtRow_column: function (r, c) {
        const ri = Math.trunc(Number(r))
        const ci = Math.trunc(Number(c))
        if (!Number.isFinite(ri) || !Number.isFinite(ci) || ri < 0 || ri >= state.rows || ci < 0 || ci >= state.cols) {
          throw new RangeError('invalid_value: NSMatrix cell index out of range')
        }
        return state.grid[ri][ci]
      },
      selectCellAtRow_column: function (r, c) {
        const ri = Math.trunc(Number(r))
        const ci = Math.trunc(Number(c))
        if (Number.isFinite(ri) && ri >= 0 && ri < state.rows && Number.isFinite(ci) && ci >= 0 && ci < state.cols) {
          state.selectedRow = ri
          state.selectedCol = ci
        }
        return this
      },
      selectedRow: function () { return state.selectedRow },
      selectedColumn: function () { return state.selectedCol },
      selectedCell: function () { return state.grid[state.selectedRow][state.selectedCol] },
      cells: function () {
        const flat = []
        for (let r = 0; r < state.rows; r++) {
          for (let c = 0; c < state.cols; c++) flat.push(state.grid[r][c])
        }
        return makeList(flat)
      },
      setNextKeyView: function () { return this },
    }
    defineFrameProperty(matrix, state)
    return matrix
  }

  globalThis.NSMatrix = makeClassToken('NSMatrix', {
    alloc: function () {
      return {
        initWithFrame_mode_prototype_numberOfRows_numberOfColumns: function (frame, mode, proto, rows, cols) {
          return makeMatrix(frame, mode, proto, rows, cols)
        },
      }
    },
  })

  function makeButton(frame) {
    const state = {
      frame: normalizeRect(frame),
      buttonType: 0,
      bezelStyle: 0,
      title: '',
      tag: 0,
      state: 0,
    }
    const button = {
      __sketchDialogKind: 'NSButton',
      __sketchDialogState: state,
      setButtonType: function (t) { state.buttonType = Math.trunc(Number(t) || 0); return this },
      buttonType: function () { return state.buttonType },
      setBezelStyle: function (s) { state.bezelStyle = Math.trunc(Number(s) || 0); return this },
      setTitle: function (t) { state.title = clampText(t, 200); return this },
      title: function () { return state.title },
      setTag: function (n) { state.tag = Number.isFinite(Number(n)) ? Math.trunc(Number(n)) : 0; return this },
      tag: function () { return state.tag },
      setState: function (s) { state.state = normalizeBoolState(s); return this },
      state: function () { return state.state },
      setNextKeyView: function () { return this },
      // Visual-only button configuration used by legacy icon panels such as
      // Sketch Guides (#5773): image and border state stay stored data.
      setImage: function (image) { state.image = image || null; return this },
      image: function () { return state.image || null },
      setBordered: function (value) { state.bordered = Boolean(value); return this },
      sizeToFit: function () { return this },
      // The native target/action bridge is exactly where local panel support
      // ends: native button clicks cannot reach the isolated guest.
      setAction: function (selector) { state.actionSelector = String(selector == null ? '' : selector).slice(0, 120); return this },
      setCOSJSTargetFunction: function () {
        throw new Error('unsupported_api: Native NSButton target/action callbacks (setCOSJSTargetFunction) are not supported in this isolated Sketch plugin host; use the figma plugin UI or host prompts instead')
      },
    }
    defineFrameProperty(button, state)
    return button
  }

  globalThis.NSButton = makeClassToken('NSButton', {
    alloc: function () {
      return {
        init: function () { return makeButton() },
        initWithFrame: function (frame) { return makeButton(frame) },
      }
    },
    new: function () { return makeButton() },
  })

  function collectDialogNodes(root, out, depth) {
    if (!root || typeof root !== 'object' || depth > 8 || out.length >= MAX_SUBVIEWS * 2) return
    const kind = root.__sketchDialogKind
    if (kind === 'NSView') {
      const children = root.__sketchDialogState ? root.__sketchDialogState.subviews : []
      for (let i = 0; i < children.length; i++) collectDialogNodes(children[i], out, depth + 1)
      return
    }
    if (kind === 'NSTextField' || kind === 'NSComboBox' || kind === 'NSMatrix' || kind === 'NSButton') {
      out.push(root)
    }
  }

  function extractAlertForm(accessoryView) {
    const nodes = []
    collectDialogNodes(accessoryView, nodes, 0)
    const staticLabels = []
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]
      if (node.__sketchDialogKind === 'NSTextField' && !node.__sketchDialogState.editable) {
        staticLabels.push({
          index: i,
          text: node.__sketchDialogState.value.trim(),
          frame: node.__sketchDialogState.frame,
          bold: Boolean(node.__sketchDialogState.font && node.__sketchDialogState.font.bold),
          size: Number(node.__sketchDialogState.font && node.__sketchDialogState.font.size) || 13,
        })
      }
    }

    const claimedSuffixIndices = {}

    function findRowLabel(ctrlIndex, ctrlFrame) {
      let best = null
      for (let i = 0; i < staticLabels.length; i++) {
        const lbl = staticLabels[i]
        if (!lbl.text || lbl.index > ctrlIndex || claimedSuffixIndices[lbl.index]) continue
        const dy = Math.abs(lbl.frame.y - ctrlFrame.y)
        if (lbl.frame.x < ctrlFrame.x && dy <= 16) {
          if (!best || dy < best.dy || (dy === best.dy && lbl.index > best.lbl.index)) {
            best = { lbl: lbl, dy: dy }
          }
        }
      }
      return best ? best.lbl.text : ''
    }

    function findSuffixLabel(ctrlIndex, ctrlFrame) {
      const ctrlMaxX = ctrlFrame.x + ctrlFrame.width
      for (let i = 0; i < staticLabels.length; i++) {
        const lbl = staticLabels[i]
        if (!lbl.text || lbl.index <= ctrlIndex || lbl.index > ctrlIndex + 2 || claimedSuffixIndices[lbl.index]) continue
        if (lbl.text.charAt(lbl.text.length - 1) === ':') continue
        const dy = Math.abs(lbl.frame.y - ctrlFrame.y)
        if (lbl.frame.x >= ctrlMaxX - 2 && lbl.frame.x <= ctrlMaxX + 24 && dy <= 14 && lbl.text.length <= 24) {
          claimedSuffixIndices[lbl.index] = true
          return lbl.text
        }
      }
      return ''
    }

    function findDescription(ctrlIndex, ctrlFrame) {
      const ctrlMaxY = ctrlFrame.y + ctrlFrame.height
      for (let i = 0; i < staticLabels.length; i++) {
        const lbl = staticLabels[i]
        if (!lbl.text || lbl.index <= ctrlIndex || lbl.index > ctrlIndex + 3) continue
        if (lbl.size <= 11.5 && lbl.frame.y >= ctrlMaxY - 2 && lbl.frame.y <= ctrlMaxY + 18) {
          return lbl.text
        }
      }
      return ''
    }

    const fields = []
    const controls = []
    for (let i = 0; i < nodes.length && fields.length < MAX_FIELDS; i++) {
      const node = nodes[i]
      const kind = node.__sketchDialogKind
      const st = node.__sketchDialogState
      if (kind === 'NSComboBox') {
        const id = 'field_' + fields.length
        const baseLabel = findRowLabel(i, st.frame) || ('Option ' + (fields.length + 1))
        const desc = findDescription(i, st.frame)
        fields.push({
          id: id,
          kind: 'select',
          label: baseLabel,
          ...(desc ? { description: desc } : {}),
          options: st.items.slice(0, MAX_OPTIONS),
          selectedIndex: st.selectedIndex >= 0 ? st.selectedIndex : 0,
        })
        controls.push({ id: id, kind: 'select', node: node })
      } else if (kind === 'NSMatrix') {
        const id = 'field_' + fields.length
        const baseLabel = findRowLabel(i, st.frame) || ('Choice ' + (fields.length + 1))
        const flat = []
        let selectedIndex = 0
        for (let r = 0; r < st.rows; r++) {
          for (let c = 0; c < st.cols; c++) {
            if (r === st.selectedRow && c === st.selectedCol) selectedIndex = flat.length
            flat.push(st.grid[r][c].title() || ('Option ' + (flat.length + 1)))
          }
        }
        fields.push({
          id: id,
          kind: 'radio',
          label: baseLabel,
          options: flat,
          selectedIndex: selectedIndex,
        })
        controls.push({ id: id, kind: 'radio', node: node })
      } else if (kind === 'NSTextField' && st.editable) {
        const id = 'field_' + fields.length
        const rowLabel = findRowLabel(i, st.frame)
        const suffix = findSuffixLabel(i, st.frame)
        const label = rowLabel && suffix ? (rowLabel + ' (' + suffix + ')') : (rowLabel || suffix || ('Field ' + (fields.length + 1)))
        fields.push({
          id: id,
          kind: 'text',
          label: label,
          value: st.value,
        })
        controls.push({ id: id, kind: 'text', node: node })
      } else if (kind === 'NSButton') {
        const id = 'field_' + fields.length
        fields.push({
          id: id,
          kind: 'checkbox',
          label: st.title || ('Option ' + (fields.length + 1)),
          checked: st.state === 1,
        })
        controls.push({ id: id, kind: 'checkbox', node: node })
      }
    }
    return { fields: fields, controls: controls }
  }

  function applySubmittedValues(controls, values) {
    if (!values || typeof values !== 'object' || Array.isArray(values)) return
    for (let i = 0; i < controls.length; i++) {
      const entry = controls[i]
      if (!Object.prototype.hasOwnProperty.call(values, entry.id)) continue
      const submitted = values[entry.id]
      if (entry.kind === 'select') {
        const st = entry.node.__sketchDialogState
        if (typeof submitted === 'number' && Number.isFinite(submitted)) {
          entry.node.selectItemAtIndex(submitted)
        } else if (typeof submitted === 'string') {
          const idx = st.items.indexOf(submitted)
          if (idx >= 0) entry.node.selectItemAtIndex(idx)
          else if (/^\d+$/.test(submitted.trim())) entry.node.selectItemAtIndex(Number(submitted.trim()))
        }
      } else if (entry.kind === 'radio') {
        const st = entry.node.__sketchDialogState
        const total = st.rows * st.cols
        let flatIndex = -1
        if (typeof submitted === 'number' && Number.isFinite(submitted)) {
          flatIndex = Math.trunc(submitted)
        } else if (typeof submitted === 'string') {
          const flatTitles = []
          for (let r = 0; r < st.rows; r++) {
            for (let c = 0; c < st.cols; c++) flatTitles.push(st.grid[r][c].title())
          }
          const byTitle = flatTitles.indexOf(submitted)
          if (byTitle >= 0) flatIndex = byTitle
          else if (/^\d+$/.test(submitted.trim())) flatIndex = Number(submitted.trim())
        }
        if (flatIndex >= 0 && flatIndex < total) {
          entry.node.selectCellAtRow_column(Math.floor(flatIndex / st.cols), flatIndex % st.cols)
        }
      } else if (entry.kind === 'text') {
        entry.node.setStringValue(submitted == null ? '' : String(submitted))
      } else if (entry.kind === 'checkbox') {
        entry.node.setState(normalizeBoolState(submitted))
      }
    }
  }

  globalThis.NSAlertFirstButtonReturn = 1000
  globalThis.NSAlertSecondButtonReturn = 1001
  globalThis.NSAlertThirdButtonReturn = 1002
  globalThis.NSModalResponseOK = 1
  globalThis.NSModalResponseCancel = 0
  globalThis.NSRadioButton = 4
  globalThis.NSRadioModeMatrix = 0
  globalThis.NSSwitchButton = 3
  globalThis.NSMomentaryChangeButton = 5
  globalThis.NSMomentaryPushInButton = 7
  globalThis.NSCommandKeyMask = 1048576
  globalThis.NSAlternateKeyMask = 524288
  globalThis.NSControlKeyMask = 262144
  globalThis.NSShiftKeyMask = 131072

  function makeSuppressionButton() {
    const state = { title: '', state: 0 }
    const button = {
      __sketchClass: 'NSButton',
      __sketchDialogState: state,
      setTitle: function (value) { state.title = clampText(value, 200); return button },
      setState: function (value) { state.state = normalizeBoolState(value); return button },
    }
    const defineDualProperty = function (name) {
      Object.defineProperty(button, name, {
        configurable: true,
        enumerable: true,
        get: function () {
          const value = function () { return state[name] }
          value.toString = function () { return String(state[name]) }
          value.valueOf = function () { return state[name] }
          return value
        },
        set: function (value) {
          if (name === 'title') state.title = clampText(value, 200)
          else state.state = normalizeBoolState(value)
        },
      })
    }
    defineDualProperty('title')
    defineDualProperty('state')
    return button
  }

  function makeAlert() {
    const windowStub = {
      setInitialFirstResponder: function () {},
    }
    const alertState = { accessoryView: null, layoutHook: null }
    const suppressionButton = makeSuppressionButton()
    const alert = {
      messageText: '',
      informativeText: '',
      icon: null,
      alertStyle: 0,
      showsSuppressionButton: false,
      _buttons: [],
      _buttonObjects: [],
      setMessageText: function (v) { this.messageText = clampText(v, 240); return this },
      setInformativeText: function (v) { this.informativeText = clampText(v, 500); return this },
      setIcon: function (v) { this.icon = v; return this },
      setAccessoryView: function (v) { alertState.accessoryView = v; return this },
      setShowsSuppressionButton: function (v) { this.showsSuppressionButton = Boolean(v); return this },
      suppressionButton: function () { return suppressionButton },
      addButtonWithTitle: function (title) {
        const label = clampText(title, 80)
        const button = {
          title: function () { return label },
          setNextKeyView: function () {},
          // Legacy alert setup tweaks key equivalents on returned buttons
          // (LayerRenamer #5579); the bounded local prompt has none to set.
          setKeyEquivalentModifierMask: function () { return this },
          setKeyEquivalent: function () { return this },
        }
        if (this._buttons.length < MAX_BUTTONS) {
          this._buttons.push(label)
          this._buttonObjects.push(button)
        }
        return button
      },
      // Raw AppKit callers enumerate button objects after setup (#5579);
      // the plain labels stay on _buttons for the bounded prompt request.
      buttons: function () {
        const list = this._buttonObjects.slice()
        list.count = function () { return list.length }
        return list
      },
      // COSAlertWindow registers its accessory layout here; showAlert invokes
      // the raw alert's runModal directly, so the hook must live on the alert.
      setPreRunModalHook: function (fn) { alertState.layoutHook = typeof fn === 'function' ? fn : null; return this },
      window: function () { return windowStub },
      runModal: function () {
        if (typeof alertState.layoutHook === 'function') alertState.layoutHook()
        const title = clampText(this.messageText, 240)
        const info = clampText(this.informativeText, 500)
        const extracted = alertState.accessoryView ? extractAlertForm(alertState.accessoryView) : { fields: [], controls: [] }
        const buttons = this._buttons.slice(0, MAX_BUTTONS)
        const explicitCancelIndex = buttons.findIndex(function (label) {
          return String(label).trim().toLowerCase() === 'cancel'
        })
        const cancelIndex = explicitCancelIndex >= 0
          ? explicitCancelIndex
          : (buttons.length >= 2 ? buttons.length - 1 : 1)
        if (extracted.fields.length > 0) {
          // A literal Cancel button (or otherwise the trailing dismissal button)
          // maps to the host prompt's cancel action so cancellation never fires
          // an intermediate action button on 3+ button dialogs (#5579, #7796).
          let syncResult
          try {
            syncResult = host('promptInputSync', {
              message: info || title || 'Plugin settings',
              options: {
                type: 'form',
                ...(title ? { title: title } : {}),
                fields: extracted.fields,
                ...(buttons[0] ? { confirmLabel: buttons[0] } : {}),
                ...(buttons[cancelIndex] ? { cancelLabel: buttons[cancelIndex] } : {}),
              },
            })
          } catch (error) {
            if (isPromptSuspendError(error)) throw error
            throw error
          }
          if (!syncResult || !syncResult.resolved) {
            throw new Error('ui_input_unavailable: Interactive plugin configuration dialog is not available here')
          }
          const outcome = syncResult.outcome
          if (!outcome || !outcome.ok) {
            if (outcome && outcome.code === 'user_cancelled') return globalThis.NSAlertFirstButtonReturn + cancelIndex
            throw new Error(((outcome && outcome.code) || 'ui_input_unavailable') + ': ' + ((outcome && outcome.message) || 'Interactive plugin configuration dialog failed'))
          }
          let values = outcome.values
          if (!values && typeof outcome.value === 'string' && outcome.value.trim().charAt(0) === '{') {
            try { values = JSON.parse(outcome.value) } catch (_e) { values = null }
          }
          applySubmittedValues(extracted.controls, values)
          return globalThis.NSAlertFirstButtonReturn
        }
        if (buttons.length >= 2) {
          let syncResult
          try {
            syncResult = host('promptInputSync', {
              message: info || title || 'Confirm plugin action',
              options: {
                type: 'selection',
                ...(title ? { title: title } : {}),
                possibleValues: buttons,
                initialValue: buttons[0],
                confirmLabel: buttons[0],
                cancelLabel: buttons[cancelIndex],
              },
            })
          } catch (error) {
            if (isPromptSuspendError(error)) throw error
            throw error
          }
          if (!syncResult || !syncResult.resolved) {
            throw new Error('ui_input_unavailable: Interactive confirmation dialog is not available here')
          }
          const outcome = syncResult.outcome
          if (!outcome || !outcome.ok) {
            if (outcome && outcome.code === 'user_cancelled') return globalThis.NSAlertFirstButtonReturn + cancelIndex
            throw new Error(((outcome && outcome.code) || 'ui_input_unavailable') + ': ' + ((outcome && outcome.message) || 'Interactive confirmation dialog failed'))
          }
          const chosenIndex = buttons.indexOf(outcome.value)
          return globalThis.NSAlertFirstButtonReturn + (chosenIndex >= 0 ? chosenIndex : 0)
        }
        const summary = title && info ? (title + ': ' + info) : (title || info)
        if (summary) notify(summary)
        return globalThis.NSAlertFirstButtonReturn
      },
    }
    // Dual accessor: alert.accessoryView() stays callable like CocoaScript
    // while internal reads and setters keep working on the stored view.
    Object.defineProperty(alert, 'accessoryView', {
      configurable: true,
      enumerable: true,
      get: function () {
        const current = alertState.accessoryView
        const fn = function () { return current }
        return fn
      },
      set: function (v) { alertState.accessoryView = v },
    })
    return alert
  }

  globalThis.NSAlert = makeClassToken('NSAlert', {
    alloc: function () { return { init: makeAlert } },
    new: makeAlert,
  })

  const LEGACY_TEXT_STRING_METHODS = ['split', 'slice', 'substr', 'substring', 'match', 'replace', 'toLowerCase', 'toUpperCase', 'trim', 'indexOf', 'lastIndexOf', 'startsWith', 'endsWith', 'includes', 'concat', 'padStart', 'padEnd', 'charAt', 'charCodeAt']
  function makeLegacyCocoaTextValue(raw) {
    const text = String(raw == null ? '' : raw)
    const value = {
      __sketchText: text,
      length: function () { return text.length },
      UTF8String: function () { return text },
      isEqualToString: function (other) { return text === textOf(other) },
      isEqual: function (other) { return text === textOf(other) },
      isKindOfClass: function (cls) {
        const target = typeof cls === 'string' ? cls : cls && cls.__sketchClass ? cls.__sketchClass : ''
        return target === 'NSString' || target === 'NSMutableString' || target === 'NSObject'
      },
      isMemberOfClass: function (cls) {
        const target = typeof cls === 'string' ? cls : cls && cls.__sketchClass ? cls.__sketchClass : ''
        return target === 'NSString'
      },
      toString: function () { return text },
      valueOf: function () { return text },
    }
    value[Symbol.toPrimitive] = function () { return text }
    for (let i = 0; i < LEGACY_TEXT_STRING_METHODS.length; i++) {
      const name = LEGACY_TEXT_STRING_METHODS[i]
      Object.defineProperty(value, name, { value: function () { return String.prototype[name].apply(text, arguments) } })
    }
    return Object.freeze(value)
  }

  function makeCOSAlertWindow() {
    const alert = makeAlert()
    const items = []
    const views = []
    const root = makeView({ x: 0, y: 0, width: 360, height: 0 })

    function wrapStringValue(view) {
      view.stringValue = function () {
        return makeLegacyCocoaTextValue(view.__sketchDialogState ? view.__sketchDialogState.value : '')
      }
      return view
    }

    function layoutItems() {
      let y = 0
      const pendingLabels = []
      for (let i = 0; i < items.length; i++) {
        const item = items[i]
        const node = item.node
        const state = node && node.__sketchDialogState ? node.__sketchDialogState : null
        if (!state) continue
        if (item.kind === 'label') {
          pendingLabels.push(item)
          continue
        }
        let x = 0
        if (pendingLabels.length) {
          const label = pendingLabels.shift()
          const labelState = label.node.__sketchDialogState
          const labelWidth = Math.max(60, Math.min(200, String(labelState.value || '').length * 8 + 12))
          labelState.frame = normalizeRect({ x: 0, y: y, width: labelWidth, height: 17 })
          x = labelWidth + 10
        }
        const width = state.frame.width > 0 ? state.frame.width : (item.kind === 'field' ? 240 : 120)
        const height = state.frame.height > 0 ? state.frame.height : (item.kind === 'field' ? 20 : 24)
        state.frame = normalizeRect({ x: x, y: y, width: width, height: height })
        y += Math.max(height, 24) + 10
      }
      while (pendingLabels.length) {
        const label = pendingLabels.shift()
        const labelState = label.node.__sketchDialogState
        const labelWidth = Math.max(60, Math.min(200, String(labelState.value || '').length * 8 + 12))
        labelState.frame = normalizeRect({ x: 0, y: y, width: labelWidth, height: 17 })
        y += 27
      }
      const rootState = root.__sketchDialogState
      rootState.subviews = []
      for (let i = 0; i < items.length; i++) {
        if (items[i].node) rootState.subviews.push(items[i].node)
      }
      rootState.frame = normalizeRect({ x: 0, y: 0, width: 360, height: Math.max(40, y) })
    }

    const window = {
      setMessageText: function (value) { alert.setMessageText(value); return window },
      setInformativeText: function (value) { alert.setInformativeText(value); return window },
      setIcon: function (value) { alert.setIcon(value); return window },
      addAccessoryView: function (view) {
        if (!view || typeof view !== 'object') return window
        if (items.length >= MAX_SUBVIEWS) throw new Error('plugin_limit: COSAlertWindow exceeds maximum accessory count')
        items.push({ kind: 'view', node: view })
        views.push(view)
        return window
      },
      addTextLabelWithValue: function (value) {
        if (items.length >= MAX_SUBVIEWS) throw new Error('plugin_limit: COSAlertWindow exceeds maximum accessory count')
        const label = makeTextField({ x: 0, y: 0, width: 120, height: 17 })
        label.setStringValue(value == null ? '' : clampText(value, 200))
        label.setEditable(false)
        label.setSelectable(false)
        label.setBezeled(false)
        label.setDrawsBackground(false)
        wrapStringValue(label)
        items.push({ kind: 'label', node: label })
        views.push(label)
        return label
      },
      addTextFieldWithValue: function (value) {
        if (items.length >= MAX_SUBVIEWS) throw new Error('plugin_limit: COSAlertWindow exceeds maximum accessory count')
        const field = makeTextField({ x: 0, y: 0, width: 240, height: 20 })
        field.setStringValue(value == null ? '' : clampText(value, 2000))
        wrapStringValue(field)
        items.push({ kind: 'field', node: field })
        views.push(field)
        return field
      },
      viewAtIndex: function (index) {
        const idx = Math.trunc(Number(index))
        if (!Number.isFinite(idx) || idx < 0 || idx >= views.length) {
          throw new RangeError('invalid_value: COSAlertWindow viewAtIndex index is out of range')
        }
        return views[idx]
      },
      addButtonWithTitle: function (title) { return alert.addButtonWithTitle(title) },
      alert: function () { return alert },
      window: function () { return alert.window() },
      // Layout happens at runModal in the bounded prompt; legacy callers
      // still invoke layout() explicitly before touching accessory views.
      layout: function () { layoutItems(); return window },
      runModal: function () { return alert.runModal() },
    }
    alert.setPreRunModalHook(function () { layoutItems() })
    alert.setAccessoryView(root)
    return window
  }

  globalThis.COSAlertWindow = makeClassToken('COSAlertWindow', {
    alloc: function () { return { init: makeCOSAlertWindow } },
    new: makeCOSAlertWindow,
  })
}
`
