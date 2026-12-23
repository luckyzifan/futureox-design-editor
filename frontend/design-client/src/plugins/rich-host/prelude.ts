import { TEXT_REVIEW_UNAVAILABLE } from './errors'
import { GUEST_CONSOLE_FORMAT } from './guest-console-format'
import { GUEST_NUMERIC_COLLATION } from './guest-numeric-collation'

/** Guest-side Figma-shaped API. It can only reach the host through __host. */
export const PLUGIN_PRELUDE = String.raw`
${GUEST_NUMERIC_COLLATION}${GUEST_CONSOLE_FORMAT}
const __bridge = globalThis.__host
const __binaryEncode = typeof globalThis.__hostBinaryEncode === 'function' ? globalThis.__hostBinaryEncode : null
const __binaryDecode = typeof globalThis.__hostBinaryDecode === 'function' ? globalThis.__hostBinaryDecode : null
const __binaryImage = typeof globalThis.__hostBinaryImage === 'function' ? globalThis.__hostBinaryImage : null
try { delete globalThis.__host } catch (error) {}
try { delete globalThis.__hostBinaryEncode } catch (error) { void error }
try { delete globalThis.__hostBinaryDecode } catch (error) { void error }
try { delete globalThis.__hostBinaryImage } catch (error) { void error }
const DEFAULT_FIND_LIMIT = 10000
function currentFindLimit() {
  const hostLimit = typeof __pluginMeta !== 'undefined' && __pluginMeta && __pluginMeta.limits && __pluginMeta.limits.findNodes
  return (typeof hostLimit === 'number' && Number.isFinite(hostLimit) && hostLimit > 0) ? hostLimit : DEFAULT_FIND_LIMIT
}
const cache = new Map()
const nodeSummaries = new Map()
const missingSummaries = new Set()
let documentCache = null
const dead = new Set()
const proxies = new Map()
const pageProxies = new Map()
let pendingMoves = []
let pendingMovedIds = new Set()
let flushingMoves = false
function clearDocumentSnapshots() {
  cache.clear()
  nodeSummaries.clear()
  missingSummaries.clear()
  documentCache = null
}
function bridgeCall(op, payload) {
  const raw = __bridge(op, JSON.stringify(payload === undefined ? null : payload))
  const parsed = JSON.parse(raw)
  if (!parsed.ok) {
    if (parsed.code === 'plugin_closed') throw new Error('__futureox_plugin_closed__:' + (parsed.message || ''))
    if (parsed.code === 'prompt_suspend') throw new Error('__futureox_prompt_suspend__')
    throw new Error((parsed.code || 'plugin_failed') + ': ' + (parsed.message || 'Plugin failed'))
  }
  return parsed.result
}
function flushPendingMoves() {
  if (!pendingMoves.length || flushingMoves) return
  const moves = pendingMoves
  pendingMoves = []
  pendingMovedIds = new Set()
  flushingMoves = true
  try {
    clearDocumentSnapshots()
    bridgeCall('moves', { moves: moves })
  } finally { flushingMoves = false }
}
function queueMove(id, parentId, index) {
  pendingMoves.push(index === undefined ? { id: id, parentId: parentId } : { id: id, parentId: parentId, index: index })
  pendingMovedIds.add(id)
  if (pendingMoves.length >= 256) flushPendingMoves()
}
function unsupported(api) {
  throw new Error('unsupported_api: ' + api + ' is not available in Futureox Design')
}
function textReviewUnavailable() {
  throw new Error(${JSON.stringify('unsupported_api: ' + TEXT_REVIEW_UNAVAILABLE)})
}
function host(op, payload) {
  flushPendingMoves()
  globalThis.__lastMissingFigmaApi = ''
  const reading = {
    readNode: 1, readNodeSummaries: 1, readVectorNetwork: 1, readVectorPaths: 1, isVectorNode: 1, readDocument: 1, children: 1, fonts: 1, log: 1, logClear: 1, notify: 1, postMessage: 1,
    timerSchedule: 1, timerCancel: 1, textSegments: 1, textRangeRead: 1, getSelectionColors: 1,
    showUI: 1, uiResize: 1, uiShow: 1, uiHide: 1, uiClose: 1, loadFont: 1, meta: 1, listen: 1,
    viewportRead: 1, clientStorageGet: 1, clientStorageKeys: 1,
    pluginDataGet: 1, pluginDataKeys: 1, sharedPluginDataGet: 1, sharedPluginDataKeys: 1, relaunchDataGet: 1,
    gridStyleList: 1, gridStyleRead: 1, variableResolve: 1, readSketchMask: 1, listSketchSourceOverrides: 1, sketchSessionVariableGet: 1, sketchFormatDate: 1, sketchBundleFileRead: 1,
  }
  if (!reading[op]) clearDocumentSnapshots()
  return bridgeCall(op, payload)
}
function readDocument() {
  flushPendingMoves()
  if (!documentCache) documentCache = host('readDocument', null)
  return documentCache
}
function readDocumentColorProfile() {
  const profile = readDocument().documentColorProfile
  if (profile !== 'LEGACY' && profile !== 'SRGB' && profile !== 'DISPLAY_P3')
    throw new Error('unsupported_api: DocumentNode.documentColorProfile is not available for this document color space')
  return profile
}
function rejectDocumentColorProfileWrite() {
  throw new Error('unsupported_api: DocumentNode.documentColorProfile is read-only')
}
function summaryBatchLimit() {
  const hostLimit = typeof __pluginMeta !== 'undefined' && __pluginMeta && __pluginMeta.limits && __pluginMeta.limits.nodeReadBatch
  return (typeof hostLimit === 'number' && Number.isFinite(hostLimit) && hostLimit > 0) ? Math.floor(hostLimit) : 256
}
function cacheSummaryNodes(nodes) {
  if (!Array.isArray(nodes)) return
  for (let i = 0; i < nodes.length; i++) {
    const item = nodes[i]
    if (!item || typeof item.id !== 'string' || typeof item.type !== 'string') continue
    const childIds = Array.isArray(item.childIds) ? item.childIds.filter(function (childId) { return typeof childId === 'string' }) : []
    nodeSummaries.set(item.id, { id: item.id, type: item.type, childIds: childIds, visible: item.visible !== false })
  }
}
function cacheSummaryFromSnap(id, snap) {
  if (!snap || typeof snap.type !== 'string') return
  const childIds = Array.isArray(snap.childIds) ? snap.childIds : []
  nodeSummaries.set(id, { id: id, type: snap.type, childIds: childIds, visible: snap.visible !== false })
}
function ensureNodeSummaries(ids) {
  if (!ids || !ids.length) return
  const limit = summaryBatchLimit()
  const wanted = []
  const seen = new Set()
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i]
    if (typeof id !== 'string' || !id || nodeSummaries.has(id) || missingSummaries.has(id) || seen.has(id)) continue
    seen.add(id)
    wanted.push(id)
  }
  for (let offset = 0; offset < wanted.length; offset += limit) {
    const chunk = wanted.slice(offset, offset + limit)
    const result = host('readNodeSummaries', { ids: chunk })
    const nodes = result && Array.isArray(result.nodes) ? result.nodes : []
    cacheSummaryNodes(nodes)
    const returned = new Set()
    for (let i = 0; i < nodes.length; i++) {
      if (nodes[i] && typeof nodes[i].id === 'string') returned.add(nodes[i].id)
    }
    for (let i = 0; i < chunk.length; i++) if (!returned.has(chunk[i])) missingSummaries.add(chunk[i])
  }
}
function summaryOf(id) {
  if (dead.has(id)) throw new Error('Node has been removed')
  flushPendingMoves()
  let info = nodeSummaries.get(id)
  if (!info) {
    ensureNodeSummaries([id])
    info = nodeSummaries.get(id)
  }
  return info || null
}
function read(id) {
  if (dead.has(id)) throw new Error('Node has been removed')
  flushPendingMoves()
  let snap = cache.get(id)
  if (!snap) {
    snap = host('readNode', { id: id })
    if (!snap || snap.type === 'PAGE') throw new Error('Node does not exist')
    cache.set(id, snap)
    cacheSummaryFromSnap(id, snap)
  }
  return snap
}
function pageRecord(id) {
  const doc = readDocument()
  for (let i = 0; i < doc.pages.length; i++) if (doc.pages[i].id === id) return doc.pages[i]
  throw new Error('Page does not exist')
}
function pluginDataMethods(scope, id) {
  return {
    getPluginData: function (key) { return host('pluginDataGet', { scope: scope, id: id, key: String(key) }) },
    setPluginData: function (key, value) {
      if (typeof value !== 'string') throw new Error('invalid_value: Plugin data values must be strings')
      host('pluginDataSet', { scope: scope, id: id, key: String(key), value: value })
    },
    getPluginDataKeys: function () { return host('pluginDataKeys', { scope: scope, id: id }) },
    getSharedPluginData: function (namespace, key) { return host('sharedPluginDataGet', { scope: scope, id: id, namespace: String(namespace), key: String(key) }) },
    setSharedPluginData: function (namespace, key, value) {
      if (typeof value !== 'string') throw new Error('invalid_value: Plugin data values must be strings')
      host('sharedPluginDataSet', { scope: scope, id: id, namespace: String(namespace), key: String(key), value: value })
    },
    getSharedPluginDataKeys: function (namespace) { return host('sharedPluginDataKeys', { scope: scope, id: id, namespace: String(namespace) }) },
  }
}
function relaunchMethods(scope, id) {
  return {
    getRelaunchData: function () { return host('relaunchDataGet', { scope: scope, id: id }) },
    setRelaunchData: function (data) { host('relaunchDataSet', { scope: scope, id: id, data: data }) },
  }
}
function pageProxy(id) {
  if (pageProxies.has(id)) return pageProxies.get(id)
  const data = pluginDataMethods('page', id)
  const relaunch = relaunchMethods('page', id)
  const page = {
    get id() { return id },
    get type() { return 'PAGE' },
    get name() { return pageRecord(id).name },
    set name(value) { host('renamePage', { id: id, name: value }) },
    get documentColorProfile() { return readDocumentColorProfile() },
    set documentColorProfile(value) { rejectDocumentColorProfileWrite() },
    get children() {
      const childIds = pageRecord(id).childIds
      ensureNodeSummaries(childIds)
      return childIds.map(wrap)
    },
    get backgrounds() { return host('readPageBackgrounds', { id: id }) },
    set backgrounds(_paints) { throw new Error('unsupported_api: PageNode.backgrounds is read-only') },
    // Local pages already reside in the document; validate the page without switching it.
    loadAsync: async function () { pageRecord(id) },
    get selection() {
      const doc = readDocument()
      return doc.currentPageId === id ? doc.selection.map(wrap) : []
    },
    set selection(nodes) {
      const ids = nodes.map(function (node) { return node.id })
      // Selecting on another page must not steal figma.currentPage. Keep the
      // selection scoped to that page until it becomes current.
      if (readDocument().currentPageId === id) host('selection', { ids: ids })
      else host('selection', { ids: ids, pageId: id })
    },
    appendChild: function (child) { queueMove(child.id, id); return child },
    insertChild: function (index, child) { host('move', { id: child.id, parentId: id, index: index }); return child },
    findAll: function (callback) { return findAll(id, callback) },
    findOne: function (callback) { return findOne(id, callback) },
    findAllWithCriteria: function (criteria) { return findAll(id, function (node) { return criteriaMatch(criteria, node) }) },
    findChildren: function (callback) { return findChildren(id, callback) },
    findChild: function (callback) { return findChild(id, callback) },
    get exportSettings() { return [] },
    getPluginData: data.getPluginData,
    setPluginData: data.setPluginData,
    getPluginDataKeys: data.getPluginDataKeys,
    getSharedPluginData: data.getSharedPluginData,
    setSharedPluginData: data.setSharedPluginData,
    getSharedPluginDataKeys: data.getSharedPluginDataKeys,
    getRelaunchData: relaunch.getRelaunchData,
    setRelaunchData: relaunch.setRelaunchData,
  }
  Object.defineProperty(page, 'parent', { get: function () { pageRecord(id); return figma.root }, enumerable: false, configurable: true })
  pageProxies.set(id, page)
  __consoleFormat.label(page, 'PageNode')
  return page
}
function childIdsOf(id) {
  const pages = readDocument().pages
  for (let i = 0; i < pages.length; i++) if (pages[i].id === id) {
    const pageChildren = pages[i].childIds
    ensureNodeSummaries(pageChildren)
    return pageChildren
  }
  if (dead.has(id)) return []
  flushPendingMoves()
  let info = nodeSummaries.get(id)
  if (!info) {
    ensureNodeSummaries([id])
    info = nodeSummaries.get(id)
  }
  if (info) {
    ensureNodeSummaries(info.childIds)
    return info.childIds || []
  }
  let snap = cache.get(id)
  if (!snap) {
    snap = host('readNode', { id: id })
    if (!snap || snap.type === 'PAGE') return []
    cache.set(id, snap)
    cacheSummaryFromSnap(id, snap)
  }
  ensureNodeSummaries(snap.childIds || [])
  return snap.childIds || []
}
function visit(id, callback, into, state, inInstance, hiddenInstance) {
  const children = childIdsOf(id)
  for (let i = 0; i < children.length; i++) {
    const childId = children[i]
    const node = wrap(childId)
    const hidden = !!hiddenInstance || !node.visible
    if (skipInvisibleInstanceChildren && inInstance && hidden) continue
    state.count += 1
    const limit = currentFindLimit()
    if (state.count > limit) throw new Error('plugin_limit: findAll visited more than ' + limit + ' nodes')
    if (!callback || callback(node)) into.push(node)
    // Invisible instance children hide their whole subtree, not only the
    // directly hidden node.
    visit(childId, callback, into, state, inInstance || node.type === 'INSTANCE',
      (inInstance && hidden) || (node.type === 'INSTANCE' && !node.visible))
  }
}
function findAll(id, callback, startInInstance) {
  const found = []
  visit(id, callback, found, { count: 0 }, !!startInInstance, false)
  return found
}
function findOne(id, callback, startInInstance) {
  const found = []
  try { visit(id, function (node) { if (callback(node)) { found.push(node); throw found } return false }, [], { count: 0 }, !!startInInstance, false) }
  catch (error) { if (error === found) return found[0] ; throw error }
  return null
}
function findChildren(id, callback) {
  return host('children', { id: id }).ids.map(wrap).filter(function (node) { return !callback || callback(node) })
}
function findChild(id, callback) {
  const ids = host('children', { id: id }).ids
  for (let i = 0; i < ids.length; i++) {
    const child = wrap(ids[i])
    if (callback(child)) return child
  }
  return null
}
function findAllDocument(callback) {
  const pages = readDocument().pages
  const found = []
  const state = { count: 0 }
  for (let i = 0; i < pages.length; i++) {
    const page = pageProxy(pages[i].id)
    state.count += 1
    const limit = currentFindLimit()
    if (state.count > limit) throw new Error('plugin_limit: findAll visited more than ' + limit + ' nodes')
    if (!callback || callback(page)) found.push(page)
    visit(pages[i].id, callback, found, state, false, false)
  }
  return found
}
function findOneDocument(callback) {
  const pages = readDocument().pages
  const found = []
  const state = { count: 0 }
  try {
    for (let i = 0; i < pages.length; i++) {
      const page = pageProxy(pages[i].id)
      state.count += 1
      const limit = currentFindLimit()
      if (state.count > limit) throw new Error('plugin_limit: findAll visited more than ' + limit + ' nodes')
      if (callback(page)) return page
      visit(pages[i].id, function (node) { if (callback(node)) { found.push(node); throw found } return false }, [], state, false, false)
    }
  } catch (error) { if (error === found) return found[0]; throw error }
  return null
}
function cloneExportSettings(list) {
  return list.map(function (item) {
    return item && item.constraint ? Object.assign({}, item, { constraint: Object.assign({}, item.constraint) }) : Object.assign({}, item)
  })
}
const FILLS_TYPES = {
  BOOLEAN_OPERATION: 1, COMPONENT: 1, COMPONENT_SET: 1, ELLIPSE: 1, FRAME: 1, INSTANCE: 1,
  LINE: 1, POLYGON: 1, RECTANGLE: 1, SECTION: 1, STAR: 1, TEXT: 1, VECTOR: 1,
}
const STROKES_TYPES = {
  BOOLEAN_OPERATION: 1, COMPONENT: 1, COMPONENT_SET: 1, ELLIPSE: 1, FRAME: 1, INSTANCE: 1,
  LINE: 1, POLYGON: 1, RECTANGLE: 1, STAR: 1, TEXT: 1, VECTOR: 1,
}
const BACKGROUND_TYPES = { COMPONENT: 1, COMPONENT_SET: 1, FRAME: 1, GROUP: 1, INSTANCE: 1 }
const BLEND_TYPES = {
  BOOLEAN_OPERATION: 1, COMPONENT: 1, COMPONENT_SET: 1, ELLIPSE: 1, FRAME: 1, GROUP: 1, INSTANCE: 1,
  LINE: 1, POLYGON: 1, RECTANGLE: 1, STAR: 1, TEXT: 1, VECTOR: 1,
}
const ROTATION_TYPES = {
  BOOLEAN_OPERATION: 1, COMPONENT: 1, COMPONENT_SET: 1, ELLIPSE: 1, FRAME: 1, GROUP: 1, INSTANCE: 1,
  LINE: 1, POLYGON: 1, RECTANGLE: 1, SLICE: 1, STAR: 1, TEXT: 1, VECTOR: 1,
}
const CORNER_TYPES = {
  BOOLEAN_OPERATION: 1, COMPONENT: 1, COMPONENT_SET: 1, FRAME: 1, INSTANCE: 1,
  POLYGON: 1, RECTANGLE: 1, STAR: 1, VECTOR: 1,
}
const CLIPS_TYPES = { FRAME: 1, COMPONENT: 1, COMPONENT_SET: 1, INSTANCE: 1 }
const CONTAINER_TYPES = {
  FRAME: 1, GROUP: 1, SECTION: 1, COMPONENT: 1, COMPONENT_SET: 1, INSTANCE: 1, BOOLEAN_OPERATION: 1,
}
const NODE_METHODS = {
  clone: 1, remove: 1, findAll: 1, findAllWithCriteria: 1, findOne: 1, findChildren: 1, findChild: 1,
  createInstance: 1, detachInstance: 1, exportAsync: 1, setBoundVariable: 1,
  getPluginData: 1, setPluginData: 1, getPluginDataKeys: 1,
  getSharedPluginData: 1, setSharedPluginData: 1, getSharedPluginDataKeys: 1,
  getRelaunchData: 1, setRelaunchData: 1, getCSSAsync: 1, resize: 1, resizeWithoutConstraints: 1, rescale: 1,
}
const TEXT_MEMBERS = {
  characters: 1, fontSize: 1, fontName: 1, textAlignHorizontal: 1, textAlignVertical: 1,
  lineHeight: 1, letterSpacing: 1, textCase: 1, textDecoration: 1, textAutoResize: 1,
  paragraphSpacing: 1, paragraphIndent: 1, getStyledTextSegments: 1, getRangeAllFontNames: 1, insertCharacters: 1, deleteCharacters: 1,
  getRangeFontSize: 1, getRangeFontName: 1, getRangeFills: 1, getRangeTextDecoration: 1,
  getRangeTextCase: 1, getRangeLetterSpacing: 1, getRangeLineHeight: 1, getRangeHyperlink: 1,
  getRangeFillStyleId: 1, getRangeTextStyleId: 1,
  setRangeFontSize: 1, setRangeFontName: 1, setRangeFills: 1, setRangeTextDecoration: 1,
  setRangeTextCase: 1, setRangeLetterSpacing: 1, setRangeLineHeight: 1, setRangeHyperlink: 1,
  setRangeFillStyleId: 1, setRangeTextStyleId: 1, setRangeFillStyleIdAsync: 1, setRangeTextStyleIdAsync: 1,
}
const VECTOR_MEMBERS = { vectorNetwork: 1, vectorPaths: 1, setVectorNetworkAsync: 1, handleMirroring: 1 }
// Keep host paint provenance out of ordinary guest JSON. Enumerable symbols
// follow object spread, but not a fresh Figma paint literal.
const nodePaintOrigin = Symbol()
function exposeNodePaints(fills) {
  return fills.map(function (fill) {
    if (typeof fill.__futureoxPaintOrigin === 'string') {
      Object.defineProperty(fill, nodePaintOrigin, { value: fill.__futureoxPaintOrigin, enumerable: true })
      delete fill.__futureoxPaintOrigin
    }
    return fill
  })
}
function marshalNodePaints(fills) {
  return fills.map(function (fill) {
    if (!fill || typeof fill !== 'object') return fill
    const result = { ...fill }
    delete result.__futureoxPaintOrigin
    if (typeof fill[nodePaintOrigin] === 'string') result.__futureoxPaintOrigin = fill[nodePaintOrigin]
    return result
  })
}
function wrap(id) {
  if (proxies.has(id)) return proxies.get(id)
  const proxy = new Proxy({ id: id }, {
    has: function (target, key) {
      if (dead.has(id)) return key === 'id' || key === 'removed' || Reflect.has(target, key)
      // Keep scene-node introspection aligned with Figma's per-type property mixins.
      if (key === 'clone' || NODE_METHODS[key]) return true
      if (TEXT_MEMBERS[key]) return read(id).type === 'TEXT'
      if (VECTOR_MEMBERS[key]) return read(id).type === 'VECTOR'
      if (key === 'mainComponent' || key === 'masterComponent' || key === 'getMainComponentAsync') return read(id).type === 'INSTANCE'
      if (key === 'remote') { const kind = read(id).type; return kind === 'COMPONENT' || kind === 'COMPONENT_SET' }
      if (key === 'locked') return typeof read(id).locked === 'boolean'
      if (key === 'type' || key === 'name') return typeof read(id)[key] === 'string'
      if (key === 'visible') return typeof read(id).visible === 'boolean'
      if (key === 'absoluteBoundingBox') {
        const snap = read(id)
        return Object.prototype.hasOwnProperty.call(snap, key) &&
          snap.absoluteBoundingBox != null && typeof snap.absoluteBoundingBox === 'object'
      }
      if (key === 'blendMode') {
        const snap = read(id)
        return Boolean(BLEND_TYPES[snap.type]) && typeof snap.blendMode === 'string'
      }
      if (key === 'fills') {
        const snap = read(id)
        return Boolean(FILLS_TYPES[snap.type]) && Object.prototype.hasOwnProperty.call(snap, key)
      }
      if (key === 'strokes') {
        const snap = read(id)
        return Boolean(STROKES_TYPES[snap.type]) && Object.prototype.hasOwnProperty.call(snap, key)
      }
      if (key === 'backgrounds') {
        const snap = read(id)
        return Boolean(BACKGROUND_TYPES[snap.type]) && Object.prototype.hasOwnProperty.call(snap, key)
      }
      if (key === 'clipsContent') {
        const snap = read(id)
        return Boolean(CLIPS_TYPES[snap.type]) && typeof snap.clipsContent === 'boolean'
      }
      // rotation is part of Figma's LayoutMixin for these exposed scene types
      // (not SectionNode). Libraries use membership to avoid temporary grouping.
      if (key === 'rotation') {
        const snap = read(id)
        return (Boolean(BLEND_TYPES[snap.type]) || snap.type === 'SLICE') && typeof snap.rotation === 'number'
      }
      if (key === 'x' || key === 'y' || key === 'width' || key === 'height') {
        const snap = read(id)
        return typeof snap[key] === 'number'
      }
      if (key === 'rotation') {
        const snap = read(id)
        return Boolean(ROTATION_TYPES[snap.type]) && typeof snap.rotation === 'number'
      }
      if (key === 'opacity' || key === 'isMask' || key === 'maskType') {
        const snap = read(id)
        return Boolean(BLEND_TYPES[snap.type]) && typeof snap[key] === (key === 'opacity' ? 'number' : key === 'isMask' ? 'boolean' : 'string')
      }
      if (key === 'cornerRadius') {
        const snap = read(id)
        return Boolean(CORNER_TYPES[snap.type]) && Object.prototype.hasOwnProperty.call(snap, key)
      }
      if (key === 'arcData') {
        const snap = read(id)
        return snap.type === 'ELLIPSE' && Object.prototype.hasOwnProperty.call(snap, key)
      }
      if (key === 'defaultVariant') return read(id).type === 'COMPONENT_SET'
      if (key === 'exportSettings') {
        const snap = read(id)
        return Object.prototype.hasOwnProperty.call(snap, key)
      }
      if (key === 'expanded') {
        return Boolean(CONTAINER_TYPES[read(id).type])
      }
      if (key === 'horizontalPadding' || key === 'verticalPadding') {
        return Boolean(CLIPS_TYPES[read(id).type])
      }
      if (key === 'children' || key === 'appendChild' || key === 'insertChild') {
        return Boolean(CONTAINER_TYPES[read(id).type])
      }
      if (key === 'mainComponent' || key === 'masterComponent' || key === 'getMainComponentAsync') return read(id).type === 'INSTANCE'
      return key === 'resize' || key === 'resizeWithoutConstraints' || key === 'rescale' || key === 'getCSSAsync' || Reflect.has(target, key)
    },
    get: function (target, prop) {
      if (typeof prop !== 'string' || prop === 'then') return undefined
      const nodeId = target.id
      if (prop === 'id') return nodeId
      if (prop === 'removed') return dead.has(nodeId)
      if (prop === 'type') {
        const info = summaryOf(nodeId)
        return info ? info.type : read(nodeId).type
      }
      if (prop === 'visible') {
        const info = summaryOf(nodeId)
        return info ? info.visible : read(nodeId).visible
      }
      if (prop === 'reactions') {
        if (dead.has(nodeId)) throw new Error('Node has been removed')
        return host('readReactions', { id: nodeId }) || []
      }
      if (prop === 'parent') {
        if (dead.has(nodeId)) throw new Error('Node has been removed')
        let snap = cache.get(nodeId)
        if (!snap || pendingMovedIds.has(nodeId)) snap = read(nodeId)
        if (!snap.parentId) return null
        return snap.parentIsPage ? pageProxy(snap.parentId) : wrap(snap.parentId)
      }
      if (prop === 'children') {
        const snap = summaryOf(nodeId) || read(nodeId)
        if (!__pluginMeta.sketchCompatibility && !CONTAINER_TYPES[snap.type]) return undefined
        ensureNodeSummaries(snap.childIds)
        return snap.childIds.map(wrap)
      }
      if (prop === 'defaultVariant') {
        const set = read(nodeId)
        if (set.type !== 'COMPONENT_SET') return undefined
        const limit = currentFindLimit()
        if (set.childIds.length > limit) throw new Error('plugin_limit: defaultVariant examined more than ' + limit + ' nodes')
        let id, top = Infinity, left = Infinity
        for (const childId of set.childIds) {
          const child = read(childId)
          if (child.type !== 'COMPONENT') continue
          const [x, y] = child.relativeTransform
          const childLeft = x[2] + Math.min(0, x[0] * child.width) + Math.min(0, x[1] * child.height)
          const childTop = y[2] + Math.min(0, y[0] * child.width) + Math.min(0, y[1] * child.height)
          if (childTop < top || (childTop === top && childLeft < left)) {
            id = childId; top = childTop; left = childLeft
          }
        }
        return id === undefined ? undefined : wrap(id)
      }
      if (prop === 'mainComponent' || prop === 'masterComponent') {
        const snap = read(nodeId)
        if (snap.type !== 'INSTANCE') return null
        const main = snap.mainComponentId
        return main ? wrap(main) : null
      }
      if (prop === 'getMainComponentAsync') {
        return async function () {
          const snap = read(nodeId)
          if (snap.type !== 'INSTANCE') return null
          const main = snap.mainComponentId
          return main ? wrap(main) : null
        }
      }
      // Every component in this host is local; published library components do not exist.
      if (prop === 'remote') {
        const kind = read(nodeId).type
        return kind === 'COMPONENT' || kind === 'COMPONENT_SET' ? false : undefined
      }
      if (prop === 'cornerRadius') { const radius = read(nodeId).cornerRadius; return radius === null ? figma.mixed : radius }
      if (prop === 'resize') return function (width, height) { host('resize', { id: nodeId, width: width, height: height, applyConstraints: true }) }
      if (prop === 'resizeWithoutConstraints') return function (width, height) { host('resize', { id: nodeId, width: width, height: height, applyConstraints: false }) }
      if (prop === 'rescale') return function (factor) { host('rescale', { id: nodeId, factor: factor }) }
      if (prop === 'remove') return function () { host('remove', { id: nodeId }); dead.add(nodeId) }
      if (prop === 'clone') return function () { return wrap(host('clone', { id: nodeId }).id) }
      if (prop === 'appendChild') return function (child) { queueMove(child.id, nodeId); return child }
      if (prop === 'insertChild') return function (index, child) { host('move', { id: child.id, parentId: nodeId, index: index }); return child }
      if (prop === 'findAll') return function (callback) { return findAll(nodeId, callback, read(nodeId).type === 'INSTANCE') }
      if (prop === 'findAllWithCriteria') return function (criteria) { return findAll(nodeId, function (node) { return criteriaMatch(criteria, node) }, read(nodeId).type === 'INSTANCE') }
      if (prop === 'findOne') return function (callback) { return findOne(nodeId, callback, read(nodeId).type === 'INSTANCE') }
      if (prop === 'findChildren') return function (callback) { return findChildren(nodeId, callback) }
      if (prop === 'findChild') return function (callback) { return findChild(nodeId, callback) }
      if (prop === 'createInstance') return function () { return wrap(host('instance', { componentId: nodeId }).id) }
      if (prop === 'detachInstance') return function () { host('detach', { id: nodeId }); return wrap(nodeId) }
      if (prop === 'getPluginData' || prop === 'setPluginData' || prop === 'getPluginDataKeys' || prop === 'getSharedPluginData' || prop === 'setSharedPluginData' || prop === 'getSharedPluginDataKeys')
        return pluginDataMethods('node', nodeId)[prop]
      if (prop === 'getCSSAsync') return async function () { return host('readNodeCss', { id: nodeId }) }
      if (prop === 'exportAsync') return function (settings) {
        const format = settings && settings.format || 'PNG'
        const constraint = settings && settings.constraint
        const normalized = String(format).toUpperCase()
        let scale = constraint && constraint.type === 'SCALE' ? constraint.value : undefined
        if (constraint && (constraint.type === 'WIDTH' || constraint.type === 'HEIGHT')) {
          const node = read(nodeId)
          const base = constraint.type === 'WIDTH' ? node.width : node.height
          const value = Number(constraint.value)
          if (!(value > 0) || !(base > 0)) return Promise.reject(new Error('invalid_value: export constraint needs a positive size'))
          scale = value / base
        }
        if (normalized === 'SVG_STRING') return Promise.resolve().then(function () {
          return host('export', { id: nodeId, format: 'SVG', scale: scale }).text
        })
        if (normalized === 'SVG') return Promise.resolve().then(function () {
          const result = host('export', { id: nodeId, format: 'SVG', scale: scale })
          if (typeof TextEncoder === 'function') return new TextEncoder().encode(result.text)
          const encoded = unescape(encodeURIComponent(result.text))
          const bytes = new Uint8Array(encoded.length)
          for (let i = 0; i < encoded.length; i++) bytes[i] = encoded.charCodeAt(i)
          return bytes
        })
        if (normalized === 'PNG' || normalized === 'JPG' || normalized === 'PDF') {
          return new Promise(function (resolve, reject) {
            let result
            try { result = host('exportBegin', { id: nodeId, format: normalized, scale: scale }) }
            catch (error) { reject(error); return }
            if (result && result.pending) exportWaiters[result.pending] = { resolve: resolve, reject: reject }
            else resolve(null)
          }).then(function (payload) {
            if (!payload) return null
            return new Uint8Array(figma.base64Decode(payload.base64 || ''))
          })
        }
        return Promise.reject(new Error('unsupported_api: exportAsync supports SVG, PNG, JPG and bitmap PDF'))
      }
      if (prop === 'setBoundVariable') return function (field, variable) {
        host('variableBind', { id: nodeId, field: field, variableId: variable ? variable.id : null })
      }
      if (prop === 'boundVariables') {
        const snap = read(nodeId).boundVariables || {}
        const bound = {}
        for (const key in snap) {
          const entry = snap[key]
          if (Array.isArray(entry)) bound[key] = entry.map(function (item) { return Object.assign({}, item) })
          else if (entry && typeof entry === 'object') bound[key] = Object.assign({}, entry)
        }
        return bound
      }
      if (prop === 'getRangeAllFontNames' && read(nodeId).type === 'TEXT') return function (start, end) {
        return host('textRangeFontNames', { id: nodeId, start: start, end: end })
      }
      if (prop === 'getStyledTextSegments' && read(nodeId).type === 'TEXT') return function (fields, start, end) {
        return host('textSegments', { id: nodeId, fields: fields, start: start, end: end })
      }
      if ((prop === 'insertCharacters' || prop === 'deleteCharacters') && read(nodeId).type === 'TEXT') {
        if (prop === 'insertCharacters') return function (start, characters, useStyle) {
          host('textEdit', { id: nodeId, mode: 'insert', start: start, value: characters, useStyle: useStyle })
        }
        return function (start, end) {
          host('textEdit', { id: nodeId, mode: 'delete', start: start, end: end })
        }
      }
      if (
        (prop === 'getRangeFontSize' ||
          prop === 'getRangeFontName' ||
          prop === 'getRangeFills' ||
          prop === 'getRangeTextDecoration' ||
          prop === 'getRangeTextCase' ||
          prop === 'getRangeLetterSpacing' ||
          prop === 'getRangeLineHeight' ||
          prop === 'getRangeHyperlink' ||
          prop === 'getRangeFillStyleId' ||
          prop === 'getRangeTextStyleId') &&
        read(nodeId).type === 'TEXT'
      ) {
        const rangeField = {
          getRangeFontSize: 'fontSize',
          getRangeFontName: 'fontName',
          getRangeFills: 'fills',
          getRangeTextDecoration: 'textDecoration',
          getRangeTextCase: 'textCase',
          getRangeLetterSpacing: 'letterSpacing',
          getRangeLineHeight: 'lineHeight',
          getRangeHyperlink: 'hyperlink',
          getRangeFillStyleId: 'fillStyleId',
          getRangeTextStyleId: 'textStyleId',
        }[prop]
        return function (start, end) {
          const res = host('textRangeRead', { id: nodeId, field: rangeField, start: start, end: end })
          return res && res.mixed ? figma.mixed : res.value
        }
      }
      if (
        (prop === 'setRangeFontSize' ||
          prop === 'setRangeFontName' ||
          prop === 'setRangeFills' ||
          prop === 'setRangeTextDecoration' ||
          prop === 'setRangeTextCase' ||
          prop === 'setRangeLetterSpacing' ||
          prop === 'setRangeLineHeight' ||
          prop === 'setRangeHyperlink' ||
          prop === 'setRangeFillStyleId' ||
          prop === 'setRangeTextStyleId') &&
        read(nodeId).type === 'TEXT'
      ) {
        const rangeField = {
          setRangeFontSize: 'fontSize',
          setRangeFontName: 'fontName',
          setRangeFills: 'fills',
          setRangeTextDecoration: 'textDecoration',
          setRangeTextCase: 'textCase',
          setRangeLetterSpacing: 'letterSpacing',
          setRangeLineHeight: 'lineHeight',
          setRangeHyperlink: 'hyperlink',
          setRangeFillStyleId: 'fillStyleId',
          setRangeTextStyleId: 'textStyleId',
        }[prop]
        return function (start, end, value) {
          if (value === figma.mixed) unsupported('figma.mixed')
          host('textRangeWrite', { id: nodeId, field: rangeField, start: start, end: end, value: value })
        }
      }
      if ((prop === 'setRangeFillStyleIdAsync' || prop === 'setRangeTextStyleIdAsync') && read(nodeId).type === 'TEXT') {
        const asyncField = prop === 'setRangeFillStyleIdAsync' ? 'fillStyleId' : 'textStyleId'
        return function (start, end, styleId) {
          return Promise.resolve().then(function () {
            host('textRangeWrite', { id: nodeId, field: asyncField, start: start, end: end, value: styleId })
          })
        }
      }
      if (prop === 'setVectorNetworkAsync') {
        if (!host('isVectorNode', { id: nodeId })) return undefined
        return async function (network) { host('writeVectorNetwork', { id: nodeId, network: network }) }
      }
      if (prop === 'annotations') return host('annotationsRead', { id: nodeId })
      if (prop === 'getRelaunchData' || prop === 'setRelaunchData')
        return relaunchMethods('node', nodeId)[prop]
      const snap = read(nodeId)
      if (snap.type === 'TEXT' && Array.isArray(snap.mixedTextProperties) && snap.mixedTextProperties.indexOf(prop) >= 0) return figma.mixed
      if (prop === 'vectorNetwork' && snap.type === 'VECTOR') return host('readVectorNetwork', { id: nodeId })
      if (prop === 'vectorPaths' && snap.type === 'VECTOR') return host('readVectorPaths', { id: nodeId })
      if (prop === 'fills' && Array.isArray(snap.fills)) return exposeNodePaints(snap.fills)
      if (prop === 'backgrounds' && Array.isArray(snap.backgrounds)) return exposeNodePaints(snap.backgrounds)
      if (prop === 'exportSettings' && Array.isArray(snap.exportSettings)) return cloneExportSettings(snap.exportSettings)
      if (prop === 'expanded') return CONTAINER_TYPES[snap.type] ? Boolean(snap.expanded) : undefined
      if (prop === 'horizontalPadding' || prop === 'verticalPadding') return CLIPS_TYPES[snap.type] ? snap[prop] : undefined
      if (prop === 'layoutGrids' && Array.isArray(snap.layoutGrids)) return gridAutoCount(snap.layoutGrids, 0, Infinity)
      if (prop === 'rotation') return ROTATION_TYPES[snap.type] ? snap.rotation : undefined
      if (Object.prototype.hasOwnProperty.call(snap, prop)) return (prop === 'isMask' || prop === 'maskType') && !BLEND_TYPES[snap.type] ? undefined : snap[prop]
      return undefined
    },
    set: function (target, prop, value) {
      if (value === figma.mixed) unsupported('figma.mixed')
      if (prop === 'annotations') {
        host('annotationsWrite', { id: target.id, annotations: value })
        return true
      }
      if (prop === 'vectorPaths') {
        host('writeVectorPaths', { id: target.id, paths: value })
        return true
      }
      if (prop === 'exportSettings') {
        host('setExportSettings', { id: target.id, exportSettings: value })
        return true
      }
      if (prop === 'expanded') {
        host('setExpanded', { id: target.id, expanded: value })
        return true
      }
      if (prop === 'backgrounds') {
        if (!BACKGROUND_TYPES[read(target.id).type]) throw new Error('unsupported_api: backgrounds is not available on this node')
        host('patch', { id: target.id, props: { fills: Array.isArray(value) ? marshalNodePaints(value) : value } })
        return true
      }
      host('patch', { id: target.id, props: { [prop]: prop === 'layoutGrids' ? gridAutoCount(value, Infinity, 0) : prop === 'fills' && Array.isArray(value) ? marshalNodePaints(value) : value } })
      return true
    },
  })
  proxies.set(id, proxy)
  __consoleFormat.label(proxy, 'SceneNode')
  return proxy
}
function criteriaMatch(criteria, node) {
  if (!criteria || typeof criteria !== 'object' || !Array.isArray(criteria.types) || !criteria.types.length)
    throw new Error('invalid_value: findAllWithCriteria requires types')
  if (criteria.pluginData || criteria.sharedPluginData) unsupported('findAllWithCriteria plugin data filter')
  for (let i = 0; i < criteria.types.length; i++) if (criteria.types[i] === node.type) return true
  return false
}
// Figma exposes Infinity for Auto rows/columns. Keep the bridge and model
// finite; do not treat null, nonfinite sizes or a uniform GRID as Auto.
function gridAutoCount(grids, from, to) {
  if (!Array.isArray(grids) || grids.length > 32) return grids
  return grids.map(function (grid) {
    return grid && (grid.pattern === 'ROWS' || grid.pattern === 'COLUMNS') && grid.count === from
      ? Object.assign({}, grid, { count: to })
      : grid
  })
}
function gridStyleProxy(id) {
  function read() {
    const snap = host('gridStyleRead', { id: id })
    if (!snap) throw new Error('Style does not exist')
    return snap
  }
  const proxy = {
    get id() { return id },
    get type() { return 'GRID' },
    get name() { return read().name },
    set name(value) { host('gridStylePatch', { id: id, name: value }) },
    get key() { return id },
    get description() { return read().description || '' },
    set description(value) { host('gridStylePatch', { id: id, description: String(value ?? '') }) },
    get layoutGrids() { return gridAutoCount(read().layoutGrids, 0, Infinity) },
    set layoutGrids(value) { host('gridStylePatch', { id: id, layoutGrids: gridAutoCount(value, Infinity, 0) }) },
    remove: function () { host('gridStyleDelete', { id: id }) },
  }
  __consoleFormat.label(proxy, 'GridStyle')
  return proxy
}
function styleProxy(id, paint) {
  function read() {
    const snap = host('styleRead', { id: id })
    if (!snap) throw new Error('Style does not exist')
    return snap
  }
  const paintData = paint ? pluginDataMethods('paintStyle', id) : null
  const proxy = {
    ...(paintData ? {
      getPluginData: paintData.getPluginData,
      setPluginData: paintData.setPluginData,
      getPluginDataKeys: paintData.getPluginDataKeys,
    } : {}),
    get id() { return id },
    get type() { return read().type },
    get name() { return read().name },
    set name(value) { host('stylePatch', { id: id, name: value }) },
    get key() { return id },
    get description() { return read().description || '' },
    set description(value) { host('stylePatch', { id: id, description: String(value ?? '') }) },
    get paints() { return read().paints },
    set paints(value) { host('stylePatch', { id: id, paints: value }) },
    get effects() { return read().effects },
    set effects(value) { host('stylePatch', { id: id, effects: value }) },
    get fontName() { return read().fontName },
    set fontName(value) { host('stylePatch', { id: id, fontName: value }) },
    get fontSize() { return read().fontSize },
    set fontSize(value) { host('stylePatch', { id: id, fontSize: value }) },
    get letterSpacing() { return read().letterSpacing },
    set letterSpacing(value) { host('stylePatch', { id: id, letterSpacing: value }) },
    get lineHeight() { return read().lineHeight },
    set lineHeight(value) { host('stylePatch', { id: id, lineHeight: value }) },
    get textCase() { return read().textCase },
    set textCase(value) { host('stylePatch', { id: id, textCase: value }) },
    get textDecoration() { return read().textDecoration },
    set textDecoration(value) { host('stylePatch', { id: id, textDecoration: value }) },
    get textAlignHorizontal() { return read().textAlignHorizontal },
    get textAlignVertical() { return read().textAlignVertical },
    get textAutoResize() { return read().textAutoResize },
    get paragraphSpacing() { return read().paragraphSpacing },
    set paragraphSpacing(value) { host('stylePatch', { id: id, paragraphSpacing: value }) },
    get paragraphIndent() { return read().paragraphIndent },
    set paragraphIndent(value) { host('stylePatch', { id: id, paragraphIndent: value }) },
    remove: function () { host('styleDelete', { id: id }) },
  }
  __consoleFormat.label(proxy, 'Style')
  return proxy
}
function imageObject(hash) {
  return {
    hash: hash,
    getBytesAsync: function () {
      return Promise.resolve().then(function () { return figma.base64Decode(host('imageBytes', { hash: hash })) })
    },
    getSizeAsync: function () {
      return Promise.resolve().then(function () { return host('imageSize', { hash: hash }) })
    },
  }
}
function variableProxy(id) {
  function read(includeValues) {
    const snap = host('variableRead', includeValues ? { id: id, includeValues: true } : { id: id })
    if (!snap) throw new Error('not_found: Variable does not exist')
    return snap
  }
  const proxy = {
    get id() { return id },
    get key() { read(false); return id },
    get remote() { read(false); return false },
    get hiddenFromPublishing() { read(false); return false },
    set hiddenFromPublishing(value) { if (typeof value !== 'boolean') throw new Error('invalid_value: hiddenFromPublishing must be a boolean') },
    get name() { return read(false).name },
    set name(value) { host('variableRename', { id: id, name: String(value) }) },
    get description() { return read(false).description },
    set description(value) { host('variableUpdateMeta', { id: id, description: String(value == null ? '' : value) }) },
    get scopes() { return read(false).scopes.slice() },
    set scopes(value) { host('variableUpdateMeta', { id: id, scopes: value }) },
    get codeSyntax() { return Object.assign({}, read(false).codeSyntax) },
    setVariableCodeSyntax: function (platform, value) {
      host('variableUpdateMeta', { id: id, codeSyntaxPlatform: String(platform), codeSyntaxValue: String(value) })
    },
    removeVariableCodeSyntax: function (platform) {
      host('variableUpdateMeta', { id: id, codeSyntaxPlatform: String(platform), removeCodeSyntax: true })
    },
    get resolvedType() { return read(false).resolvedType },
    get variableCollectionId() { return read(false).collectionId },
    get valuesByMode() { return read(true).valuesByMode },
    setValueForMode: function (modeId, value) { host('variableSet', { id: id, mode: String(modeId), value: value }) },
    resolveForConsumer: function (node) { return host('variableResolve', { id: id, nodeId: node && node.id }) },
    remove: function () { host('variableDelete', { id: id }) },
  }
  __consoleFormat.label(proxy, 'Variable')
  return proxy
}
function collectionProxy(id) {
  function read() {
    const snap = host('collectionRead', { id: id })
    if (!snap) throw new Error('Variable collection does not exist')
    return snap
  }
  const proxy = {
    get id() { return id },
    get key() { read(); return id },
    get remote() { read(); return false },
    get hiddenFromPublishing() { read(); return false },
    set hiddenFromPublishing(value) { if (typeof value !== 'boolean') throw new Error('invalid_value: hiddenFromPublishing must be a boolean') },
    get name() { return read().name },
    set name(value) { host('collectionRename', { id: id, name: String(value) }) },
    get modes() { return read().modes },
    get defaultModeId() { return read().defaultModeId },
    get variableIds() { return read().variableIds },
    addMode: function (name) { return host('collectionAddMode', { id: id, name: String(name) }).modeId },
    renameMode: function (modeId, name) { host('collectionRenameMode', { id: id, mode: String(modeId), name: String(name) }) },
    removeMode: function (modeId) { host('collectionRemoveMode', { id: id, mode: String(modeId) }) },
    remove: function () { host('collectionDelete', { id: id }) },
  }
  __consoleFormat.label(proxy, 'VariableCollection')
  return proxy
}
function create(kind) { return wrap(host('create', { kind: kind }).id) }
function booleanOp(operation, nodes, parent, index) {
  const payload = { operation: operation, ids: nodes.map(function (node) { return node.id }) }
  if (parent != null) payload.parentId = parent.id
  if (index !== undefined) payload.index = index
  return wrap(host('boolean', payload).id)
}
const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const B64_LUT = new Int16Array(128).fill(-1)
for (let i = 0; i < B64_CHARS.length; i++) B64_LUT[B64_CHARS.charCodeAt(i)] = i
function exactBytesBuffer(view) {
  if (view.buffer instanceof ArrayBuffer && view.byteOffset === 0 && view.byteLength === view.buffer.byteLength) return view.buffer
  return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength)
}
function base64EncodeLocal(data) {
  if (!data || typeof data.length !== 'number') return ''
  if (__binaryEncode && data instanceof Uint8Array) return __binaryEncode(exactBytesBuffer(data))
  const len = data.length
  const parts = []
  for (let i = 0; i < len; i += 3) {
    const a = data[i] & 255
    const b = i + 1 < len ? data[i + 1] & 255 : 0
    const c = i + 2 < len ? data[i + 2] & 255 : 0
    const triple = (a << 16) | (b << 8) | c
    parts.push(
      B64_CHARS[(triple >>> 18) & 63],
      B64_CHARS[(triple >>> 12) & 63],
      i + 1 < len ? B64_CHARS[(triple >>> 6) & 63] : '=',
      i + 2 < len ? B64_CHARS[triple & 63] : '=',
    )
  }
  return parts.join('')
}
function base64DecodeLocal(input) {
  const text = String(input)
  if (text.length === 0) return new Uint8Array(0)
  if (__binaryDecode) return new Uint8Array(__binaryDecode(text))
  if (text.length % 4 !== 0) throw new Error('invalid_value: base64Decode expects base64 text')
  let padding = 0
  if (text.charCodeAt(text.length - 1) === 61) padding++
  if (text.length > 1 && text.charCodeAt(text.length - 2) === 61) padding++
  const outLen = (text.length >>> 2) * 3 - padding
  const out = new Uint8Array(outLen)
  let o = 0
  for (let i = 0; i < text.length; i += 4) {
    const c0 = text.charCodeAt(i)
    const c1 = text.charCodeAt(i + 1)
    const c2 = text.charCodeAt(i + 2)
    const c3 = text.charCodeAt(i + 3)
    const v0 = c0 < 128 ? B64_LUT[c0] : -1
    const v1 = c1 < 128 ? B64_LUT[c1] : -1
    const v2 = c2 === 61 && i + 4 === text.length ? 0 : (c2 < 128 ? B64_LUT[c2] : -1)
    const v3 = c3 === 61 && i + 4 === text.length ? 0 : (c3 < 128 ? B64_LUT[c3] : -1)
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) throw new Error('invalid_value: base64Decode expects base64 text')
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3
    if (o < outLen) out[o++] = (triple >>> 16) & 255
    if (o < outLen) out[o++] = (triple >>> 8) & 255
    if (o < outLen) out[o++] = triple & 255
  }
  return out
}
function utf8DecodeBytes(bytes) {
  const out = []
  let i = 0
  const len = bytes.length
  while (i < len) {
    const b0 = bytes[i++]
    if (b0 < 0x80) {
      out.push(String.fromCharCode(b0))
    } else if ((b0 & 0xe0) === 0xc0 && i < len) {
      const b1 = bytes[i++]
      out.push(String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f)))
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < len) {
      const b1 = bytes[i++], b2 = bytes[i++]
      out.push(String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f)))
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < len) {
      const b1 = bytes[i++], b2 = bytes[i++], b3 = bytes[i++]
      const cp = (((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f)) - 0x10000
      out.push(String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff)))
    } else {
      out.push('\ufffd')
    }
  }
  return out.join('')
}
function packBinaryMessage(value, seen, depth) {
  if (depth > 32) throw new Error('invalid_value: Plugin message exceeds maximum nesting depth')
  if (value === null || typeof value !== 'object') return value
  if (value instanceof Uint8Array) return { __futureox_u8__: base64EncodeLocal(value) }
  if (value instanceof ArrayBuffer) return { __futureox_u8__: base64EncodeLocal(new Uint8Array(value)) }
  if (seen.has(value)) throw new Error('invalid_value: Plugin message cannot contain circular references')
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      const out = new Array(value.length)
      for (let i = 0; i < value.length; i++) out[i] = packBinaryMessage(value[i], seen, depth + 1)
      return out
    }
    const out = {}
    const keys = Object.keys(value)
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i]
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
      const v = value[k]
      if (v !== undefined) out[k] = packBinaryMessage(v, seen, depth + 1)
    }
    return out
  } finally {
    seen.delete(value)
  }
}
function unpackBinaryMessage(value) {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = unpackBinaryMessage(value[i])
    return value
  }
  const keys = Object.keys(value)
  if (keys.length === 1 && keys[0] === '__futureox_u8__' && typeof value.__futureox_u8__ === 'string') {
    return base64DecodeLocal(value.__futureox_u8__)
  }
  for (let i = 0; i < keys.length; i++) {
    value[keys[i]] = unpackBinaryMessage(value[keys[i]])
  }
  return value
}
const __pluginMeta = host('meta', null)
const listeners = { selectionchange: [], currentpagechange: [], documentchange: [], drop: [], close: [], run: [] }
const onceOriginals = new WeakMap()
const uiMessageListeners = []
const parameterListeners = []
const codegenListeners = { generate: [], preferenceschange: [] }
function freezeCodegenPreferences(value) {
  Object.freeze(value.customSettings)
  return Object.freeze(value)
}
let closing = false
let skipInvisibleInstanceChildren = true
function channel(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) throw new Error('invalid_value: color channel must be from 0 to 1')
  return value
}
const NAMED_CSS_COLORS = Object.assign(Object.create(null), {
  black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', lime: '#00ff00',
  blue: '#0000ff', yellow: '#ffff00', cyan: '#00ffff', aqua: '#00ffff', magenta: '#ff00ff',
  fuchsia: '#ff00ff', silver: '#c0c0c0', gray: '#808080', grey: '#808080', maroon: '#800000',
  olive: '#808000', purple: '#800080', teal: '#008080', navy: '#000080', orange: '#ffa500',
  pink: '#ffc0cb', gold: '#ffd700', coral: '#ff7f50', indigo: '#4b0082', violet: '#ee82ee',
  transparent: '#00000000',
})
function hueToRgb(p, q, t) {
  if (t < 0) t += 1
  if (t > 1) t -= 1
  if (t < 1 / 6) return p + (q - p) * 6 * t
  if (t < 1 / 2) return q
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
  return p
}
function parseCssColor(input) {
  if (input && typeof input === 'object') {
    const r = channel(input.r)
    const g = channel(input.g)
    const b = channel(input.b)
    const a = input.a === undefined ? 1 : channel(input.a)
    return { r: r, g: g, b: b, a: a }
  }
  if (typeof input !== 'string') throw new Error('invalid_value: expected a color string or RGB object')
  let raw = input.trim().toLowerCase()
  if (Object.prototype.hasOwnProperty.call(NAMED_CSS_COLORS, raw)) raw = NAMED_CSS_COLORS[raw]
  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(raw)
  if (hexMatch) {
    let hex = hexMatch[1]
    if (hex.length === 3 || hex.length === 4) {
      let expanded = ''
      for (let i = 0; i < hex.length; i++) expanded += hex.charAt(i) + hex.charAt(i)
      hex = expanded
    }
    const value = parseInt(hex.slice(0, 6), 16)
    return {
      r: ((value >> 16) & 255) / 255,
      g: ((value >> 8) & 255) / 255,
      b: (value & 255) / 255,
      a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
    }
  }
  const rgbMatch = /^rgba?\(\s*([0-9.]+)(%?)\s*[,\s]\s*([0-9.]+)(%?)\s*[,\s]\s*([0-9.]+)(%?)(?:\s*[,/]\s*([0-9.]+)(%?))?\s*\)$/.exec(raw)
  if (rgbMatch) {
    const parseComp = function (num, pct) {
      const v = parseFloat(num)
      return Math.max(0, Math.min(1, pct === '%' ? v / 100 : v / 255))
    }
    const a = rgbMatch[7] === undefined ? 1 : Math.max(0, Math.min(1, rgbMatch[8] === '%' ? parseFloat(rgbMatch[7]) / 100 : parseFloat(rgbMatch[7])))
    return { r: parseComp(rgbMatch[1], rgbMatch[2]), g: parseComp(rgbMatch[3], rgbMatch[4]), b: parseComp(rgbMatch[5], rgbMatch[6]), a: a }
  }
  const hslMatch = /^hsla?\(\s*([+-]?[0-9.]+)(?:deg)?\s*[,\s]\s*([0-9.]+)%\s*[,\s]\s*([0-9.]+)%(?:\s*[,/]\s*([0-9.]+)(%?))?\s*\)$/.exec(raw)
  if (hslMatch) {
    const h = (((parseFloat(hslMatch[1]) % 360) + 360) % 360) / 360
    const s = Math.max(0, Math.min(1, parseFloat(hslMatch[2]) / 100))
    const l = Math.max(0, Math.min(1, parseFloat(hslMatch[3]) / 100))
    const a = hslMatch[4] === undefined ? 1 : Math.max(0, Math.min(1, hslMatch[5] === '%' ? parseFloat(hslMatch[4]) / 100 : parseFloat(hslMatch[4])))
    if (s === 0) return { r: l, g: l, b: l, a: a }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s
    const p = 2 * l - q
    return { r: hueToRgb(p, q, h + 1 / 3), g: hueToRgb(p, q, h), b: hueToRgb(p, q, h - 1 / 3), a: a }
  }
  throw new Error('invalid_value: unsupported color string ' + input)
}
const storageWaiters = new Map()
function storageCompletion(result) {
  if (!result || !result.storageJob) return Promise.resolve(result)
  return new Promise(function (resolve, reject) {
    storageWaiters.set(result.storageJob, { resolve: resolve, reject: reject })
  })
}
globalThis.__finishPluginStorage = function (id, payload) {
  clearDocumentSnapshots()
  const waiter = storageWaiters.get(id)
  storageWaiters.delete(id)
  if (!waiter) return
  if (!payload.ok) waiter.reject(new Error(payload.code + ': ' + payload.message))
  else waiter.resolve(payload.value)
}
function parameterHandler(type, callback, once) {
  if (type !== 'input') unsupported('figma.parameters.on(' + type + ')')
  if (typeof callback !== 'function') throw new Error('invalid_value: figma.parameters handlers are functions')
  parameterListeners.push({ callback: callback, once: once })
}
function codegenHandler(type, callback, once) {
  if (!Object.prototype.hasOwnProperty.call(codegenListeners, type))
    unsupported('figma.codegen.on(' + type + ')')
  if (typeof callback !== 'function') throw new Error('invalid_value: figma.codegen handlers are functions')
  if (type === 'generate' && figma.mode === 'codegen' && !codegenListeners[type].length)
    host('listen', { type: 'codegen', active: true })
  codegenListeners[type].push({ callback: callback, once: once })
}
function permissionGranted(name) {
  const list = __pluginMeta.permissions
  return Array.isArray(list) && list.indexOf(name) >= 0
}
function teamLibraryDenied() {
  return Promise.reject(new Error('permission_denied: figma.teamLibrary requires the teamlibrary permission, which this host does not grant'))
}
const payments = Object.freeze({ status: Object.freeze({ type: 'NOT_SUPPORTED' }) })
globalThis.__lastMissingFigmaApi = ''
function trackMissingApi(target, prefix) {
  return new Proxy(target, {
    get: function (obj, prop) {
      if (typeof prop === 'string' && prop !== 'then' && !(prop in obj)) {
        globalThis.__lastMissingFigmaApi = prefix + '.' + prop
        return undefined
      }
      globalThis.__lastMissingFigmaApi = ''
      return Reflect.get(obj, prop, obj)
    },
  })
}
let rootProxy
const rawFigma = {
  get payments() { return payments },
  mixed: Symbol('figma.mixed'),
  createRectangle: function () { return create('rectangle') },
  createEllipse: function () { return create('ellipse') },
  createFrame: function () { return create('frame') },
  createSection: function () { return create('section') },
  createPolygon: function () { return create('polygon') },
  createStar: function () { return create('star') },
  createVector: function () { return create('vector') },
  createLine: function () { return create('line') },
  createSlice: function () { return create('slice') },
  createText: function () { return create('text') },
  createComponent: function () { return wrap(host('component', null).id) },
  createComponentFromNode: function (node) { return wrap(host('componentFromNode', { id: node.id }).id) },
  combineAsVariants: function (nodes, parent, index) {
    if (!nodes || typeof nodes.length !== 'number') throw new Error('invalid_value: combineAsVariants expects an array')
    const payload = { ids: nodes.map(function (node) { return node.id }), parentId: parent && parent.id }
    if (index !== undefined) payload.index = index
    return wrap(host('combineVariants', payload).id)
  },
  createComponentSet: function () { return wrap(host('component', null).id) },
  createPage: function (options) { return pageProxy(host('createPage', { name: options && options.name, makeCurrent: !!(options && options.makeCurrent) }).id) },
  group: function (nodes, parent, index) {
    const payload = { ids: nodes.map(function (node) { return node.id }), parentId: parent.id }
    if (index !== undefined) payload.index = index
    return wrap(host('group', payload).id)
  },
  ungroup: function (node) { return host('ungroup', { id: node.id }).ids.map(wrap) },
  union: function (nodes, parent, index) { return booleanOp('union', nodes, parent, index) },
  subtract: function (nodes, parent, index) { return booleanOp('subtract', nodes, parent, index) },
  intersect: function (nodes, parent, index) { return booleanOp('intersect', nodes, parent, index) },
  exclude: function (nodes, parent, index) { return booleanOp('exclude', nodes, parent, index) },
  getNodeById: function (id) {
    if (id == null) return null
    const snap = host('readNode', { id: String(id) })
    if (!snap) return null
    if (snap.type === 'PAGE') return pageProxy(snap.id)
    cache.set(snap.id, snap)
    cacheSummaryFromSnap(snap.id, snap)
    return wrap(snap.id)
  },
  get currentPage() { return pageProxy(readDocument().currentPageId) },
  set currentPage(page) { host('setPage', { id: page.id }) },
  get root() {
    const id = readDocument().id
    if (rootProxy && rootProxy.id === id) return rootProxy
    const data = pluginDataMethods('root', id)
    const relaunch = relaunchMethods('root', id)
    return rootProxy = {
      get type() { return 'DOCUMENT' },
      get id() { return id },
      get name() { return readDocument().name },
      get documentColorProfile() { return readDocumentColorProfile() },
      set documentColorProfile(value) { rejectDocumentColorProfileWrite() },
      get children() { return readDocument().pages.map(function (page) { return pageProxy(page.id) }) },
      appendChild: function (child) { host('reorderPage', { id: child.id }); return child },
      insertChild: function (index, child) { host('reorderPage', { id: child.id, index: index }); return child },
      findChildren: function (callback) {
        const pages = readDocument().pages
        const limit = currentFindLimit()
        if (pages.length > limit) throw new Error('plugin_limit: findChildren visited more than ' + limit + ' pages')
        return pages.map(function (page) { return pageProxy(page.id) })
          .filter(function (page) { return !callback || callback(page) })
      },
      findChild: function (callback) {
        const pages = readDocument().pages
        const limit = currentFindLimit()
        if (pages.length > limit) throw new Error('plugin_limit: findChild visited more than ' + limit + ' pages')
        for (let i = 0; i < pages.length; i++) {
          const page = pageProxy(pages[i].id)
          if (callback(page)) return page
        }
        return null
      },
      findAll: function (callback) { return findAllDocument(callback) },
      findOne: function (callback) { return findOneDocument(callback) },
      findAllWithCriteria: function (criteria) { return findAllDocument(function (node) { return criteriaMatch(criteria, node) }) },
      getPluginData: data.getPluginData,
      setPluginData: data.setPluginData,
      getPluginDataKeys: data.getPluginDataKeys,
      getSharedPluginData: data.getSharedPluginData,
      setSharedPluginData: data.setSharedPluginData,
      getSharedPluginDataKeys: data.getSharedPluginDataKeys,
      getRelaunchData: relaunch.getRelaunchData,
      setRelaunchData: relaunch.setRelaunchData,
    }
  },
  get editorType() { return host('meta', null).editorType },
  get mode() { return host('meta', null).mode },
  get pluginId() { return __pluginMeta.pluginId },
  get fileKey() { return __pluginMeta.fileKey == null ? null : String(__pluginMeta.fileKey) },
  get command() { return __pluginMeta.command == null ? undefined : __pluginMeta.command },
  get currentUser() {
    return __pluginMeta.currentUser ? Object.freeze(Object.assign({}, __pluginMeta.currentUser)) : null
  },
  parameters: {
    on: function (type, callback) { parameterHandler(type, callback, false) },
    once: function (type, callback) { parameterHandler(type, callback, true) },
    off: function (type, callback) {
      if (type !== 'input') unsupported('figma.parameters.off(' + type + ')')
      for (let i = parameterListeners.length - 1; i >= 0; i--) if (parameterListeners[i].callback === callback) parameterListeners.splice(i, 1)
    },
  },
  teamLibrary: {
    // A declared teamlibrary permission sees this host's real catalog: no
    // cloud libraries adjacent to the local document. Figma throws without it.
    getAvailableLibraryVariableCollectionsAsync: function () {
      return permissionGranted('teamlibrary') ? Promise.resolve([]) : teamLibraryDenied()
    },
    getVariablesInLibraryCollectionAsync: function () {
      return permissionGranted('teamlibrary') ? Promise.resolve([]) : teamLibraryDenied()
    },
  },
  annotations: {
    getAnnotationCategoriesAsync: function () { return Promise.resolve(host('annotationCategoriesGet', null)) },
    getAnnotationCategoryByIdAsync: function (id) {
      if (typeof id !== 'string' || !id) return Promise.reject(new Error('invalid_value: annotation category id must be a string'))
      return Promise.resolve(host('annotationCategoryGet', { id: id }))
    },
    addAnnotationCategoryAsync: function (category) {
      try {
        return Promise.resolve(host('annotationCategoryAdd', { category: category }))
      } catch (error) {
        return Promise.reject(error)
      }
    },
  },
  codegen: {
    on: function (type, callback) { codegenHandler(type, callback, false) },
    once: function (type, callback) { codegenHandler(type, callback, true) },
    off: function (type, callback) {
      if (!Object.prototype.hasOwnProperty.call(codegenListeners, type)) unsupported('figma.codegen.off(' + type + ')')
      const list = codegenListeners[type]
      for (let i = list.length - 1; i >= 0; i--) if (list[i].callback === callback) list.splice(i, 1)
      if (type === 'generate' && !list.length && figma.mode === 'codegen') host('listen', { type: 'codegen', active: false })
    },
    get preferences() { return freezeCodegenPreferences(host('codegenPreferences', null)) },
    refresh: function () { host('codegenRefresh', null) },
  },
  get skipInvisibleInstanceChildren() { return skipInvisibleInstanceChildren },
  set skipInvisibleInstanceChildren(value) { skipInvisibleInstanceChildren = !!value },
  notify: function (message) {
    host('notify', { message: String(message) })
    // Figma returns a notification handle; scripts commonly call cancel().
    return { cancel: function () {}, close: function () {} }
  },
  commitUndo: function () { host('commitUndo', null) },
  closePlugin: function (message) {
    if (!closing) {
      closing = true
      const list = listeners.close.splice(0)
      for (let i = 0; i < list.length; i++) list[i]()
    }
    host('close', { message: message == null ? '' : String(message) })
  },
  showUI: function (html, options) {
    host('showUI', {
      html: html == null ? __html__ : String(html),
      width: options && options.width,
      height: options && options.height,
      visible: options && options.visible,
      title: options && options.title,
      themeColors: options && options.themeColors === true,
    })
  },
  on: function (type, callback) {
    if (type === 'textreview') textReviewUnavailable()
    if (!Object.prototype.hasOwnProperty.call(listeners, type) || typeof callback !== 'function') unsupported('figma.on(' + type + ')')
    listeners[type].push(callback)
    if (type !== 'close' && listeners[type].length === 1) host('listen', { type: type, active: true })
  },
  once: function (type, callback) {
    if (type === 'textreview') textReviewUnavailable()
    if (!Object.prototype.hasOwnProperty.call(listeners, type) || typeof callback !== 'function') unsupported('figma.once(' + type + ')')
    let fired = false
    const wrapper = function (event) {
      if (fired) return
      fired = true
      figma.off(type, wrapper)
      return callback(event)
    }
    onceOriginals.set(wrapper, callback)
    figma.on(type, wrapper)
  },
  off: function (type, callback) {
    if (type === 'textreview') textReviewUnavailable()
    if (!Object.prototype.hasOwnProperty.call(listeners, type)) unsupported('figma.off(' + type + ')')
    if (typeof callback !== 'function') return
    const list = listeners[type]
    const index = list.findIndex(function (entry) { return entry === callback || onceOriginals.get(entry) === callback })
    if (index >= 0) {
      list.splice(index, 1)
      if (type !== 'close' && !list.length) host('listen', { type: type, active: false })
    }
  },
  viewport: {
    get zoom() { return host('viewportRead', null).zoom },
    set zoom(value) { host('viewportZoom', { zoom: value }) },
    get center() { return host('viewportRead', null).center },
    set center(value) { host('viewportCenter', { x: value && value.x, y: value && value.y }) },
    get bounds() { return host('viewportRead', null).bounds },
    scrollAndZoomIntoView: function (nodes) {
      host('viewportReveal', { ids: (nodes || []).map(function (node) { return node.id }) })
    },
  },
  clientStorage: {
    getAsync: function (key) {
      return Promise.resolve().then(async function () {
        const result = await storageCompletion(host('clientStorageGet', { key: key }))
        if (!result.found || result.kind === 'undefined') return undefined
        if (result.kind === 'bytes') {
          const parts = result.parts || []
          const chunks = []
          let total = 0
          for (let index = 0; index < parts.length; index++) {
            const chunk = figma.base64Decode(parts[index])
            chunks.push(chunk)
            total += chunk.length
          }
          const bytes = new Uint8Array(total)
          let offset = 0
          for (let index = 0; index < chunks.length; index++) {
            bytes.set(chunks[index], offset)
            offset += chunks[index].length
          }
          return bytes
        }
        return result.value
      })
    },
    setAsync: function (key, value) {
      return Promise.resolve().then(async function () {
        if (value === undefined) {
          await storageCompletion(host('clientStorageSet', { key: key, kind: 'undefined' }))
          return
        }
        if (typeof Uint8Array === 'function' && value instanceof Uint8Array) {
          const chunk = 120000
          const parts = Math.max(1, Math.ceil(value.length / chunk))
          let result = null
          for (let index = 0; index < parts; index++) {
            const slice = value.subarray(index * chunk, Math.min(value.length, (index + 1) * chunk))
            result = host('clientStorageSet', { key: key, kind: 'bytes', part: index, parts: parts, rawBytes: value.length, base64: figma.base64Encode(slice) })
          }
          await storageCompletion(result)
          return
        }
        let json
        try { json = JSON.stringify(value) } catch (error) { throw new Error('invalid_value: clientStorage value must be JSON') }
        if (typeof json !== 'string') throw new Error('invalid_value: clientStorage value must be JSON')
        await storageCompletion(host('clientStorageSet', { key: key, json: json }))
      })
    },
    deleteAsync: function (key) {
      return Promise.resolve().then(async function () { await storageCompletion(host('clientStorageDelete', { key: key })) })
    },
    keysAsync: function () {
      return Promise.resolve().then(function () { return storageCompletion(host('clientStorageKeys', null)) })
    },
  },
  util: {
    rgb: function (color, g, b) {
      if (arguments.length >= 3 && typeof color === 'number') {
        return { r: channel(color), g: channel(g), b: channel(b) }
      }
      const parsed = parseCssColor(color)
      return { r: parsed.r, g: parsed.g, b: parsed.b }
    },
    rgba: function (color, g, b, a) {
      if (arguments.length >= 3 && typeof color === 'number') {
        return { r: channel(color), g: channel(g), b: channel(b), a: a === undefined ? 1 : channel(a) }
      }
      return parseCssColor(color)
    },
    solidPaint: function (color, overrides) {
      const parsed = parseCssColor(color)
      const paint = {
        type: 'SOLID',
        color: { r: parsed.r, g: parsed.g, b: parsed.b },
        opacity: parsed.a,
        visible: true,
        blendMode: 'NORMAL',
      }
      if (overrides && typeof overrides === 'object') {
        for (const key in overrides) {
          if (Object.prototype.hasOwnProperty.call(overrides, key) && overrides[key] !== undefined && key !== 'type') {
            paint[key] = overrides[key]
          }
        }
      }
      return paint
    },
  },
  loadFontAsync: function (fontName) {
    return new Promise(function (resolve, reject) {
      let result
      try { result = host('loadFont', { family: fontName.family, style: fontName.style }) }
      catch (error) { reject(error); return }
      if (result && result.pending) fontWaiters[result.pending] = { resolve: resolve, reject: reject }
      else resolve(undefined)
    })
  },
  listAvailableFontsAsync: function () {
    return new Promise(function (resolve, reject) {
      let result
      try { result = host('fonts', null) }
      catch (error) { reject(error); return }
      if (result && result.pending) fontCatalogWaiters[result.pending] = { resolve: resolve, reject: reject }
      else resolve(result)
    })
  },
  createImage: function (data) {
    if (!data || typeof data.length !== 'number') throw new Error('invalid_value: createImage expects bytes')
    if (__binaryImage && data instanceof Uint8Array) return imageObject(__binaryImage(exactBytesBuffer(data)))
    return imageObject(host('imageCreate', { base64: figma.base64Encode(data) }).hash)
  },
  createImageAsync: async function (url) {
    if (typeof url !== 'string') throw new Error('invalid_value: createImageAsync expects a URL')
    const response = await fetch(url)
    if (!response.ok) throw new Error('image_fetch_failed: Image request returned ' + response.status)
    return figma.createImage(new Uint8Array(await response.arrayBuffer()))
  },
  getImageByHash: function (hash) {
    const found = host('imageFind', { hash: String(hash) })
    return found ? imageObject(found.hash) : null
  },
  variables: {
    getLocalVariableCollections: function () { return host('collectionList', null).map(function (item) { return collectionProxy(item.id) }) },
    getLocalVariables: function (type) { return host('variableList', { type: type || null }).map(function (item) { return variableProxy(item.id) }) },
    getVariableCollectionById: function (id) {
      if (id == null) return null
      const snap = host('collectionRead', { id: String(id) })
      return snap ? collectionProxy(snap.id) : null
    },
    getVariableById: function (id) {
      if (id == null) return null
      const snap = host('variableRead', { id: String(id) })
      return snap ? variableProxy(snap.id) : null
    },
    getLocalVariableCollectionsAsync: async function () { return figma.variables.getLocalVariableCollections() },
    getLocalVariablesAsync: async function (type) { return figma.variables.getLocalVariables(type) },
    getVariableCollectionByIdAsync: async function (id) { return figma.variables.getVariableCollectionById(id) },
    getVariableByIdAsync: async function (id) { return figma.variables.getVariableById(id) },
    createVariableAlias: function (variable) {
      const target = figma.variables.getVariableById(variable && variable.id)
      if (!target) throw new Error('not_found: Variable alias target does not exist')
      return { type: 'VARIABLE_ALIAS', id: target.id }
    },
    createVariableAliasByIdAsync: async function (id) {
      const target = figma.variables.getVariableById(id)
      if (!target) throw new Error('not_found: Variable alias target does not exist')
      return { type: 'VARIABLE_ALIAS', id: target.id }
    },
    createVariableCollection: function (name) { return collectionProxy(host('collectionCreate', { name: String(name) }).id) },
    createVariable: function (name, collection, resolvedType) {
      const collectionId = typeof collection === 'string' ? collection : (collection && collection.id)
      return variableProxy(host('variableCreate', { name: String(name), collectionId: collectionId, resolvedType: String(resolvedType) }).id)
    },
    setBoundVariableForPaint: function (paint, field, variable) {
      if (!paint || typeof paint !== 'object' || Array.isArray(paint) || paint.type !== 'SOLID')
        throw new Error('unsupported_api: setBoundVariableForPaint requires a SOLID paint')
      if (field !== 'color' && field !== 'opacity')
        throw new Error('unsupported_api: setBoundVariableForPaint field must be color or opacity')
      const next = Object.assign({}, paint)
      const bound = Object.assign({}, paint.boundVariables || {})
      if (variable == null) {
        // Unbinding keeps the authored paint value and only drops the alias.
        delete bound[field]
        if (Object.keys(bound).length) next.boundVariables = bound
        else delete next.boundVariables
        return next
      }
      const id = variable && typeof variable === 'object' && typeof variable.id === 'string' ? variable.id : ''
      const info = id ? host('variableRead', { id: id }) : null
      if (!info) throw new Error('not_found: Variable alias target does not exist')
      let currentInfo = info
      let currentId = info.id
      let resolved
      let found = false
      for (let depth = 0; depth < 16; depth++) {
        const withValues = host('variableRead', { id: currentId, includeValues: true })
        const values = withValues && withValues.valuesByMode ? withValues.valuesByMode : {}
        const mode = host('collectionRead', { id: currentInfo.collectionId })
        const value = values[mode ? mode.defaultModeId : Object.keys(values)[0]]
        if (value && typeof value === 'object' && value.type === 'VARIABLE_ALIAS' && typeof value.id === 'string') {
          currentId = value.id
          currentInfo = host('variableRead', { id: currentId })
          if (!currentInfo) throw new Error('not_found: Variable alias target does not exist')
          continue
        }
        resolved = value
        found = true
        break
      }
      if (!found) throw new Error('invalid_value: Variable alias chain is too deep or cyclic')
      if (field === 'color') {
        if (!resolved || typeof resolved !== 'object' || [resolved.r, resolved.g, resolved.b].some(channel => typeof channel !== 'number'))
          throw new Error('invalid_value: setBoundVariableForPaint color requires a color variable')
        next.color = { r: resolved.r, g: resolved.g, b: resolved.b }
        // The variable defines the whole colour: its alpha replaces the paint
        // opacity, so a variable made from this paint binds with no visible change.
        if (typeof resolved.a === 'number') next.opacity = Math.min(1, Math.max(0, resolved.a))
      } else {
        if (typeof resolved !== 'number') throw new Error('invalid_value: setBoundVariableForPaint opacity requires a number variable')
        next.opacity = resolved
      }
      bound[field] = { type: 'VARIABLE_ALIAS', id: info.id }
      next.boundVariables = bound
      return next
    },
    importVariableByKeyAsync: function () {
      return Promise.reject(new Error('library_unavailable: Team library variable import is not available in this local offline host'))
    },
  },
  createNodeFromSvg: function (svg) { return wrap(host('svg', { svg: String(svg) }).id) },
  getSelectionColors: function () {
    const res = host('getSelectionColors', null)
    if (!res) return null
    return {
      paints: res.paints,
      styles: res.styleIds.map(function (id) { return styleProxy(id, true) }),
    }
  },
  getLocalPaintStyles: function () { return host('styleList', { kind: 'paint' }).map(function (item) { return styleProxy(item.id, true) }) },
  getLocalTextStyles: function () { return host('styleList', { kind: 'text' }).map(function (item) { return styleProxy(item.id) }) },
  getLocalEffectStyles: function () { return host('styleList', { kind: 'effect' }).map(function (item) { return styleProxy(item.id) }) },
  getLocalGridStyles: function () { return host('gridStyleList', null).map(function (item) { return gridStyleProxy(item.id) }) },
  getStyleById: function (id) {
    if (id == null) return null
    const snap = host('styleRead', { id: String(id) })
    if (!snap) return null
    return snap.type === 'GRID' ? gridStyleProxy(snap.id) : styleProxy(snap.id, snap.type === 'PAINT')
  },
  createPaintStyle: function () { return styleProxy(host('styleCreate', { kind: 'paint' }).id, true) },
  createTextStyle: function () { return styleProxy(host('styleCreate', { kind: 'text' }).id) },
  createEffectStyle: function () { return styleProxy(host('styleCreate', { kind: 'effect' }).id) },
  base64Encode: function (data) {
    const view = data && typeof data.length === 'number' ? data : null
    if (!view) throw new Error('invalid_value: base64Encode expects bytes')
    const maxBytes = (__pluginMeta.limits && __pluginMeta.limits.base64Bytes) || 8388608
    if (view.length > maxBytes) throw new Error('plugin_limit: base64Encode input is too large')
    return base64EncodeLocal(view)
  },
  base64Decode: function (data) {
    const text = String(data)
    const maxChars = (__pluginMeta.limits && __pluginMeta.limits.base64Chars) || 12582912
    if (text.length > maxChars) throw new Error('plugin_limit: base64Decode input is too large')
    return base64DecodeLocal(text)
  },
  loadAllPagesAsync: async function () { return host('loadAllPages', null) },
  getNodeByIdAsync: async function (id) { return figma.getNodeById(id) },
  setCurrentPageAsync: async function (page) { return host('setPage', { id: page && page.id }) },
  getStyleByIdAsync: async function (id) { return figma.getStyleById(id) },
  getLocalPaintStylesAsync: async function () { return figma.getLocalPaintStyles() },
  getLocalTextStylesAsync: async function () { return figma.getLocalTextStyles() },
  getLocalEffectStylesAsync: async function () { return figma.getLocalEffectStyles() },
  getLocalGridStylesAsync: async function () { return figma.getLocalGridStyles() },
  importComponentByKeyAsync: async function () {
    throw new Error('library_unavailable: Remote component keys need a published Figma library; this host has no cloud library')
  },
  importStyleByKeyAsync: async function () {
    throw new Error('library_unavailable: Remote style keys need a published Figma library; this host has no cloud library')
  },
  createGridStyle: function () {
    return gridStyleProxy(host('gridStyleCreate', null).id)
  },
  ui: {
    onmessage: null,
    postMessage: function (message) {
      const packed = packBinaryMessage(message, new Set(), 0)
      host('postMessage', { message: packed })
    },
    resize: function (width, height) { host('uiResize', { width: width, height: height }) },
    show: function () { host('uiShow', null) },
    hide: function () { host('uiHide', null) },
    close: function () { host('uiClose', null) },
    on: function (type, callback) {
      if (type !== 'message') unsupported('figma.ui.on')
      if (typeof callback !== 'function') throw new Error('invalid_value: figma.ui.on requires a function')
      uiMessageListeners.push({ callback: callback, once: false })
    },
    once: function (type, callback) {
      if (type !== 'message') unsupported('figma.ui.once')
      if (typeof callback !== 'function') throw new Error('invalid_value: figma.ui.once requires a function')
      uiMessageListeners.push({ callback: callback, once: true })
    },
    off: function (type, callback) {
      if (type !== 'message') unsupported('figma.ui.off')
      for (let i = uiMessageListeners.length - 1; i >= 0; i--) {
        if (uiMessageListeners[i].callback === callback) uiMessageListeners.splice(i, 1)
      }
    },
  },
}
rawFigma.ui = trackMissingApi(rawFigma.ui, 'figma.ui')
rawFigma.viewport = trackMissingApi(rawFigma.viewport, 'figma.viewport')
rawFigma.variables = trackMissingApi(rawFigma.variables, 'figma.variables')
rawFigma.util = trackMissingApi(rawFigma.util, 'figma.util')
rawFigma.clientStorage = trackMissingApi(rawFigma.clientStorage, 'figma.clientStorage')
const figma = trackMissingApi(rawFigma, 'figma')
globalThis.__deliverPluginMessage = function (rawMessage) {
  clearDocumentSnapshots()
  const message = unpackBinaryMessage(rawMessage)
  if (message && typeof message === 'object' && Object.prototype.hasOwnProperty.call(message, '__futureoxSketchPanel') &&
      typeof globalThis.__deliverSketchPanelBridge === 'function') {
    return globalThis.__deliverSketchPanelBridge(message.__futureoxSketchPanel)
  }
  const props = { origin: '' }
  const promises = []
  if (typeof figma.ui.onmessage === 'function') {
    const ret = figma.ui.onmessage(message, props)
    if (ret && typeof ret.then === 'function') promises.push(ret)
  }
  const snapshot = uiMessageListeners.slice()
  for (let i = 0; i < snapshot.length; i++) {
    const entry = snapshot[i]
    if (entry.once) {
      const idx = uiMessageListeners.indexOf(entry)
      if (idx >= 0) uiMessageListeners.splice(idx, 1)
    }
    const ret = entry.callback(message, props)
    if (ret && typeof ret.then === 'function') promises.push(ret)
  }
  if (promises.length === 1) return promises[0]
  if (promises.length > 1) return Promise.all(promises)
}
globalThis.__deliverPluginRun = function () {
  clearDocumentSnapshots()
  const list = listeners.run.slice()
  for (let i = 0; i < list.length; i++) {
    const event = { command: __pluginMeta.command == null ? undefined : __pluginMeta.command }
    if (__pluginMeta.parameters != null) event.parameters = __pluginMeta.parameters
    list[i](event)
  }
}
globalThis.__deliverPluginParameterInput = function (key, query, parameters) {
  clearDocumentSnapshots()
  const entries = parameterListeners.slice()
  const out = { suggestions: [], error: null, loadingMessage: null }
  if (!entries.length) return JSON.stringify(out)
  const result = {
    setSuggestions: function (items) {
      if (Array.isArray(items)) {
        out.suggestions = items.slice(0, 50).map(function (item) {
          return typeof item === 'string' ? { name: item, data: item } : { name: String(item && item.name || ''), data: item && 'data' in item ? item.data : String(item && item.name || '') }
        })
      }
    },
    setError: function (message) { out.error = String(message ?? '') },
    setLoadingMessage: function (message) { out.loadingMessage = String(message ?? '') },
  }
  const event = { key: String(key), query: String(query ?? ''), parameters: parameters || {}, result: result }
  const pending = []
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (entry.once) {
      const at = parameterListeners.indexOf(entry)
      if (at >= 0) parameterListeners.splice(at, 1)
    }
    const ret = entry.callback(event)
    if (ret && typeof ret.then === 'function') pending.push(ret)
  }
  if (!pending.length) return JSON.stringify(out)
  return Promise.all(pending).then(function () {
    return JSON.stringify(out)
  }, function (error) {
    out.suggestions = []
    throw error
  })
}
const promptWaiters = {}
globalThis.__sketchPromptInput = function (message, options) {
  return new Promise(function (resolve, reject) {
    let res
    try { res = host('promptInputBegin', { message: String(message ?? ''), options: options || {} }) }
    catch (error) { reject(error); return }
    if (res && res.pending) promptWaiters[res.pending] = { resolve: resolve, reject: reject }
    else resolve(res)
  })
}
globalThis.__finishPromptInput = function (id, payload) {
  clearDocumentSnapshots()
  const waiter = promptWaiters[id]
  delete promptWaiters[id]
  if (!waiter) return
  if (!payload || payload.ok === false) {
    waiter.reject(new Error((payload && payload.code || 'ui_input_unavailable') + ': ' + (payload && payload.message || 'Interactive input prompt failed')))
  } else {
    waiter.resolve(payload.value)
  }
}
globalThis.__deliverPluginCodegen = function () {
  clearDocumentSnapshots()
  const entries = codegenListeners.generate.slice()
  if (!entries.length) return
  const target = host('codegenTarget', null)
  if (!target) return
  codegenListeners.generate = codegenListeners.generate.filter(function (entry) { return entries.indexOf(entry) < 0 || !entry.once })
  if (!codegenListeners.generate.length) host('listen', { type: 'codegen', active: false })
  const event = {
    node: wrap(target.nodeId),
    language: target.language,
    codegenPreferences: freezeCodegenPreferences(target.preferences),
  }
  const results = new Array(entries.length)
  let settled = 0
  let done = false
  let resolveWait
  const report = function (payload) {
    if (done) return
    done = true
    host('codegenResult', payload)
    if (resolveWait) resolveWait()
  }
  const finish = function () {
    if (done || settled < entries.length) return
    const sections = []
    for (let i = 0; i < results.length; i++) {
      const list = results[i]
      if (!Array.isArray(list)) continue
      for (let j = 0; j < list.length; j++) {
        const item = list[j]
        if (!item || typeof item !== 'object') continue
        const section = { language: String(item.language == null ? '' : item.language), code: item.code == null ? '' : String(item.code) }
        if (item.title != null) section.title = String(item.title)
        sections.push(section)
      }
    }
    report({ sections: sections })
  }
  for (let i = 0; i < entries.length; i++) {
    try {
      const value = entries[i].callback(event)
      if (value && typeof value.then === 'function') {
        value.then(function (list) { results[i] = list; settled += 1; finish() }, function (error) {
          report({ error: String(error && error.message || error) })
        })
      } else {
        results[i] = value
        settled += 1
      }
    } catch (error) {
      report({ error: String(error && error.message || error) })
    }
  }
  finish()
  if (!done) return new Promise(function (resolve) { resolveWait = resolve })
}
// A manifest-declared codegenPreferences action runs only in this plugin's own
// sandbox; the host never dispatches it to another plugin or editor context.
globalThis.__deliverPluginPreferencesChange = function (propertyName) {
  clearDocumentSnapshots()
  const entries = codegenListeners.preferenceschange.slice()
  if (!entries.length) return
  const promises = []
  const event = { propertyName: String(propertyName) }
  for (let i = 0; i < entries.length; i++) {
    const ret = entries[i].callback(event)
    if (ret && typeof ret.then === 'function') promises.push(ret)
  }
  if (promises.length === 1) return promises[0]
  if (promises.length > 1) return Promise.all(promises)
}
// The desktop host supplies only the PNG from this canvas gesture.
globalThis.__deliverPluginPngDrop = function (name, base64, x, y) {
  const list = listeners.drop.slice()
  if (!list.length) return false
  clearDocumentSnapshots()
  const file = { name: name, type: 'image/png',
    getBytesAsync: async function () { return base64DecodeLocal(base64) },
    getTextAsync: async function () { return utf8DecodeBytes(base64DecodeLocal(base64)) },
  }
  const event = { node: figma.currentPage, x: x, y: y, absoluteX: x, absoluteY: y, items: [], files: [file] }
  let handled = false
  for (const callback of list) if (callback(event) === false) handled = true
  return handled
}
// Bounded pluginDrop items or files dragged from the plugin UI.
globalThis.__deliverPluginUiDrop = function (items, files, x, y, dropMetadata) {
  const list = listeners.drop.slice()
  if (!list.length) return false
  clearDocumentSnapshots()
  const safeItems = Array.isArray(items)
    ? items.map(function (item) { return { type: String(item.type), data: String(item.data) } })
    : []
  const safeFiles = Array.isArray(files)
    ? files.map(function (file) {
        const base64 = String(file.base64)
        return {
          name: String(file.name),
          type: String(file.type),
          getBytesAsync: async function () { return base64DecodeLocal(base64) },
          getTextAsync: async function () { return utf8DecodeBytes(base64DecodeLocal(base64)) },
        }
      })
    : []
  const event = {
    node: figma.currentPage,
    x: x,
    y: y,
    absoluteX: x,
    absoluteY: y,
    items: safeItems,
    files: safeFiles,
    ...(dropMetadata === undefined ? {} : { dropMetadata: dropMetadata }),
  }
  let handled = false
  for (const callback of list) if (callback(event) === false) handled = true
  return handled
}
globalThis.__deliverPluginEvent = function (type, changes) {
  const list = (listeners[type] || []).slice()
  if (!list.length) return
  clearDocumentSnapshots()
  let event
  if (type === 'documentchange') {
    dead.clear()
    event = changes || { documentChanges: [] }
    event.documentChanges = event.documentChanges.map(function (change) {
      if (change.type === 'STYLE_CREATE' || change.type === 'STYLE_DELETE' || change.type === 'STYLE_PROPERTY_CHANGE') {
        return Object.assign(change, { style: change.type === 'STYLE_DELETE' ? null : figma.getStyleById(change.id), origin: 'LOCAL' })
      }
      const node = change.type === 'DELETE' ? { id: change.id, removed: true, type: change.nodeType } : wrap(change.id)
      if (change.type === 'DELETE') delete change.nodeType
      return Object.assign(change, { node: node, origin: 'LOCAL' })
    })
  }
  for (let i = 0; i < list.length; i++) list[i](event)
}
globalThis.figma = figma
globalThis.console = {
  log: function () { host('log', { level: 'log', message: __consoleFormat.format(arguments) }) },
  info: function () { host('log', { level: 'info', message: __consoleFormat.format(arguments) }) },
  debug: function () { host('log', { level: 'debug', message: __consoleFormat.format(arguments) }) },
  warn: function () { host('log', { level: 'warn', message: __consoleFormat.format(arguments) }) },
  error: function () { host('log', { level: 'error', message: __consoleFormat.format(arguments) }) },
  clear: function () { host('logClear', null) },
}
const fetchWaiters = {}
const exportWaiters = {}
globalThis.__finishExport = function (id, payload) {
  clearDocumentSnapshots()
  const waiter = exportWaiters[id]
  delete exportWaiters[id]
  if (!waiter) return
  if (!payload || payload.ok === false) waiter.reject(new Error((payload && payload.code || 'export_failed') + ': ' + (payload && payload.message || 'Raster export failed')))
  else waiter.resolve({ base64: payload.base64 || '' })
}
let fetchSerial = 1
const fontWaiters = {}
globalThis.__finishFont = function (id, payload) {
  clearDocumentSnapshots()
  const waiter = fontWaiters[id]
  delete fontWaiters[id]
  if (!waiter) return
  if (!payload || payload.ok === false) waiter.reject(new Error((payload && payload.code || 'font_unavailable') + ': ' + (payload && payload.message || 'Font did not load')))
  else waiter.resolve(undefined)
}
const fontCatalogWaiters = {}
globalThis.__finishFontCatalog = function (id, payload) {
  clearDocumentSnapshots()
  const waiter = fontCatalogWaiters[id]
  delete fontCatalogWaiters[id]
  if (!waiter) return
  if (!payload || payload.ok === false) waiter.reject(new Error((payload && payload.code || 'font_unavailable') + ': ' + (payload && payload.message || 'Font catalog is unavailable')))
  else waiter.resolve(payload.fonts)
}
globalThis.fetch = function (input, init) {
  return new Promise(function (resolve, reject) {
    const url = typeof input === 'string' ? input : input && input.url
    const method = init && init.method || 'GET'
    const headers = {}
    const source = init && init.headers
    try {
      if (source && typeof source.forEach === 'function') source.forEach(function (value, key) { headers[key] = String(value) })
      else if (source && typeof source === 'object') {
        for (const key in source) headers[key] = String(source[key])
      }
      const body = init && init.body
      if (body != null && typeof body !== 'string') throw new Error('invalid_value: fetch body must be a string')
      const id = fetchSerial++
      fetchWaiters[id] = { resolve: resolve, reject: reject }
      try { host('fetchBegin', { id: id, url: String(url), method: method, headers: headers, body: body == null ? null : body }) }
      catch (error) { delete fetchWaiters[id]; reject(error) }
    } catch (error) {
      reject(error)
    }
  })
}
globalThis.__finishFetch = function (id, payload) {
  clearDocumentSnapshots()
  const waiter = fetchWaiters[id]
  delete fetchWaiters[id]
  if (!waiter) return
  if (!payload || payload.ok === false && payload.code) {
    waiter.reject(new Error((payload && payload.code || 'network_denied') + ': ' + (payload && payload.message || 'Plugin fetch failed')))
    return
  }
  try {
    const bytes = base64DecodeLocal(payload.bodyBase64 || '')
    let cachedText = null
    const decodeText = function () {
      if (cachedText === null) cachedText = utf8DecodeBytes(bytes)
      return cachedText
    }
    const response = {
      ok: payload.status >= 200 && payload.status < 300,
      status: payload.status,
      url: payload.url,
      headers: { get: function (name) { const value = payload.headers && payload.headers[String(name).toLowerCase()]; return value == null ? null : value } },
      text: function () { return Promise.resolve().then(decodeText) },
      json: function () { return Promise.resolve().then(function () { return JSON.parse(decodeText()) }) },
      arrayBuffer: function () { return Promise.resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)) },
    }
    waiter.resolve(response)
  } catch (error) {
    waiter.reject(error)
  }
}
const pluginTimers = new Map()
function schedulePluginTimer(callback, delay, args, repeat) {
  if (typeof callback !== 'function') throw new Error('invalid_value: Plugin timers require a function')
  const id = host('timerSchedule', { delay: Math.max(0, Number(delay) || 0), repeat: repeat })
  pluginTimers.set(id, { callback: callback, args: args, repeat: repeat })
  return id
}
function clearPluginTimer(id) {
  const timerId = Number(id)
  if (pluginTimers.delete(timerId)) host('timerCancel', { id: timerId })
}
globalThis.setTimeout = function (callback, delay, ...args) { return schedulePluginTimer(callback, delay, args, false) }
globalThis.setInterval = function (callback, delay, ...args) { return schedulePluginTimer(callback, delay, args, true) }
globalThis.clearTimeout = clearPluginTimer
globalThis.clearInterval = clearPluginTimer
globalThis.__deliverPluginTimer = function (id) {
  const timer = pluginTimers.get(id)
  if (!timer) return
  clearDocumentSnapshots()
  if (!timer.repeat) pluginTimers.delete(id)
  return timer.callback.apply(undefined, timer.args)
}
`
