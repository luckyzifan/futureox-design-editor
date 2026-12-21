/**
 * Pure-JS, zero-ambient-authority Node-compatible `events` (`EventEmitter`)
 * module for the isolated QuickJS Sketch plugin sandbox (#4701).
 */
export const SKETCH_EVENTS_SHIM = String.raw`
function __createSketchEvents() {
  const MAX_HARD_LISTENERS = 1024
  function ensureEvents(emitter) {
    if (!emitter._events || typeof emitter._events !== 'object') {
      emitter._events = Object.create(null)
    }
    return emitter._events
  }
  function assertListener(fn) {
    if (typeof fn !== 'function') {
      throw new TypeError('invalid_value: EventEmitter listener must be a function')
    }
  }
  function EventEmitter() {
    this._events = Object.create(null)
    this._maxListeners = undefined
  }
  EventEmitter.defaultMaxListeners = 10
  EventEmitter.EventEmitter = EventEmitter
  EventEmitter.prototype.setMaxListeners = function setMaxListeners(n) {
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) {
      throw new RangeError('invalid_value: maxListeners must be a non-negative number')
    }
    this._maxListeners = Math.min(n, MAX_HARD_LISTENERS)
    return this
  }
  EventEmitter.prototype.getMaxListeners = function getMaxListeners() {
    return this._maxListeners === undefined ? EventEmitter.defaultMaxListeners : this._maxListeners
  }
  function add(emitter, type, listener, prepend) {
    assertListener(listener)
    const events = ensureEvents(emitter)
    const key = String(type)
    const list = events[key]
    if (list && list.length >= MAX_HARD_LISTENERS) {
      throw new Error('plugin_limit: EventEmitter exceeded maximum listener limit')
    }
    if (!list) events[key] = [listener]
    else if (prepend) list.unshift(listener)
    else list.push(listener)
    return emitter
  }
  EventEmitter.prototype.addListener = function addListener(type, listener) {
    return add(this, type, listener, false)
  }
  EventEmitter.prototype.on = EventEmitter.prototype.addListener
  EventEmitter.prototype.prependListener = function prependListener(type, listener) {
    return add(this, type, listener, true)
  }
  function wrapOnce(emitter, type, listener) {
    assertListener(listener)
    let fired = false
    function onceWrapper() {
      if (fired) return
      fired = true
      emitter.removeListener(type, onceWrapper)
      return listener.apply(emitter, arguments)
    }
    onceWrapper.listener = listener
    return onceWrapper
  }
  EventEmitter.prototype.once = function once(type, listener) {
    return add(this, type, wrapOnce(this, type, listener), false)
  }
  EventEmitter.prototype.prependOnceListener = function prependOnceListener(type, listener) {
    return add(this, type, wrapOnce(this, type, listener), true)
  }
  EventEmitter.prototype.removeListener = function removeListener(type, listener) {
    assertListener(listener)
    const events = this._events
    if (!events) return this
    const key = String(type)
    const list = events[key]
    if (!list) return this
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i] === listener || list[i].listener === listener) {
        list.splice(i, 1)
        if (!list.length) delete events[key]
        break
      }
    }
    return this
  }
  EventEmitter.prototype.off = EventEmitter.prototype.removeListener
  EventEmitter.prototype.removeAllListeners = function removeAllListeners(type) {
    const events = this._events
    if (!events) return this
    if (arguments.length === 0) {
      this._events = Object.create(null)
      return this
    }
    delete events[String(type)]
    return this
  }
  EventEmitter.prototype.emit = function emit(type) {
    const key = String(type)
    const events = this._events
    const list = events && events[key]
    const args = Array.prototype.slice.call(arguments, 1)
    if (!list || !list.length) {
      if (key === 'error') {
        const err = args[0]
        if (err instanceof Error) throw err
        throw new Error('Unhandled error event: ' + String(err))
      }
      return false
    }
    const snapshot = list.slice()
    for (let i = 0; i < snapshot.length; i++) {
      snapshot[i].apply(this, args)
    }
    return true
  }
  EventEmitter.prototype.listeners = function listeners(type) {
    const list = this._events && this._events[String(type)]
    if (!list) return []
    return list.map(function (fn) { return typeof fn.listener === 'function' ? fn.listener : fn })
  }
  EventEmitter.prototype.rawListeners = function rawListeners(type) {
    const list = this._events && this._events[String(type)]
    return list ? list.slice() : []
  }
  EventEmitter.prototype.listenerCount = function listenerCount(type) {
    const list = this._events && this._events[String(type)]
    return list ? list.length : 0
  }
  EventEmitter.prototype.eventNames = function eventNames() {
    return this._events ? Object.keys(this._events) : []
  }
  EventEmitter.listenerCount = function listenerCount(emitter, type) {
    return emitter && typeof emitter.listenerCount === 'function' ? emitter.listenerCount(type) : 0
  }
  return EventEmitter
}
`
