/**
 * Bounded, receiver-validated CocoaScript Objective-C selector dispatcher for
 * the translated selector subset (#5626 Smartboards). Selectors are still
 * matched against an explicit allowlist of pure JS Sketch document/layer/frame
 * operations only; native AppKit, filesystem, network, and arbitrary selector
 * dispatch remain unavailable.
 */
export const SKETCH_COCOA_SELECTORS_SOURCE = String.raw`
  function __sketchCocoaSend(receiver, selector, arg) {
    __touchApi()
    if (typeof selector !== 'string') throw new Error('invalid_value: CocoaScript selector must be a string')
    const argCount = arguments.length > 2 ? arguments.length - 2 : 0
    const isDocument = function (value) {
      return !!value && typeof value === 'object' && value.type === 'Document' &&
        typeof value.currentPage === 'function' && typeof value.showMessage === 'function'
    }
    const isLayer = function (value) {
      if (!value || typeof value !== 'object') return false
      const node = value._figmaNode
      return !!node && typeof node === 'object' && node.type !== 'PAGE' && node.type !== 'DOCUMENT'
    }
    const requireArgCount = function (expected) {
      if (argCount !== expected) throw new Error('invalid_value: CocoaScript selector "' + selector + '" expects ' + expected + ' argument' + (expected === 1 ? '' : 's'))
    }
    if (selector === 'currentPage') {
      requireArgCount(0)
      if (!isDocument(receiver)) throw new Error('invalid_value: CocoaScript selector "currentPage" requires a Sketch document receiver')
      return receiver.currentPage()
    }
    if (selector === 'artboards') {
      requireArgCount(0)
      if (!receiver || typeof receiver !== 'object' || !receiver._figmaNode || receiver._figmaNode.type !== 'PAGE' || typeof receiver.artboards !== 'function') {
        throw new Error('invalid_value: CocoaScript selector "artboards" requires a Sketch page receiver')
      }
      return receiver.artboards()
    }
    if (selector === 'frame') {
      requireArgCount(0)
      if (!isLayer(receiver) || typeof receiver.frame !== 'function') {
        throw new Error('invalid_value: CocoaScript selector "frame" requires a Sketch layer receiver')
      }
      return receiver.frame()
    }
    if (selector === 'setName:') {
      requireArgCount(1)
      if (!isLayer(receiver) || typeof receiver.setName !== 'function' || arg == null) {
        throw new Error('invalid_value: CocoaScript selector "setName:" requires a Sketch layer receiver and name')
      }
      return receiver.setName(String(arg))
    }
    if (selector === 'setX:' || selector === 'setY:') {
      requireArgCount(1)
      if (!receiver || typeof receiver !== 'object' || typeof receiver.setX !== 'function' || typeof receiver.setY !== 'function' ||
          typeof receiver.width !== 'function' || typeof receiver.height !== 'function') {
        throw new Error('invalid_value: CocoaScript selector "' + selector + '" requires a Sketch frame receiver')
      }
      const value = Number(arg)
      if (!Number.isFinite(value) || Math.abs(value) > 1e7) {
        throw new Error('invalid_value: CocoaScript selector "' + selector + '" requires a finite bounded number')
      }
      return selector === 'setX:' ? receiver.setX(value) : receiver.setY(value)
    }
    if (selector === 'showMessage:') {
      requireArgCount(1)
      if (!isDocument(receiver)) throw new Error('invalid_value: CocoaScript selector "showMessage:" requires a Sketch document receiver')
      return receiver.showMessage(arg)
    }
    throw new Error('unsupported_api: CocoaScript Objective-C selector "' + selector + '" is not supported in this isolated Sketch plugin host')
  }
`
