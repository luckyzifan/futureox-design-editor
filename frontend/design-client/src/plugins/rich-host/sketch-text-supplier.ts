export const SKETCH_TEXT_SUPPLIER_SHIM = String.raw`
  const registered = new Map()
  let pending = null
  const dataSupplier = Object.freeze({
    registerDataSupplier: function (kind, name, action) {
      if (!Object.hasOwn(__supplier, action) || action === 'Startup' || action === 'Shutdown' ||
          typeof name !== 'string' || name.length > 80) throw new Error('Invalid Sketch supplier registration')
      if (kind === 'public.text' || kind === 'public.image') registered.set(action, { kind: kind === 'public.text' ? 'text' : 'image', name })
    },
    deregisterDataSuppliers: function () { registered.clear() },
    supplyData: function (key, values) {
      if (!pending || key !== pending.key || !Array.isArray(values) ||
          values.length !== pending.count || pending.values.some(value => value !== undefined))
        throw new Error('Invalid Sketch text supplier batch')
      pending.values = Array.from(values)
    },
    supplyDataAtIndex: function (key, value, index) {
      if (!pending || key !== pending.key || !Number.isInteger(index) ||
          index < 0 || index >= pending.count || pending.values[index] !== undefined)
        throw new Error('Invalid Sketch text supplier index')
      pending.values[index] = value
    },
  })
  __builtins.sketch = Object.freeze(Object.assign({}, __rt.sketch, { DataSupplier: dataSupplier }))
  __builtins['sketch/data-supplier'] = dataSupplier
  // Local plain arrays only; never resolve the Node builtin module.
  __builtins.util = Object.freeze({ toArray: value => Array.isArray(value) ? value.slice() : [] })

  async function __invokeSupplier(exports, context, action) {
    const resolved = new Map()
    const findHandler = name => {
      const key = __hasOwn(__supplier, name) && __supplier[name]
      if (!key) throw new Error('Sketch supplier action is not exported: ' + name)
      if (resolved.has(key)) return resolved.get(key)
      const receiver = __cache[__selected.script].receiver
      const owner = __hasOwn(exports, key) ? exports : receiver
      const descriptor = __ownDescriptor(owner, key)
      let value
      if (descriptor && __hasOwn(descriptor, 'value')) {
        value = descriptor.value
      } else if (descriptor && descriptor.enumerable === true && typeof descriptor.get === 'function') {
        try {
          value = owner[key]
        } catch (error) {
          const reason = error && typeof error.message === 'string' ? error.message : String(error)
          throw new Error('plugin_error: Sketch data supplier ' + name + ' export getter failed: ' + reason.slice(0, 200))
        }
      } else if (descriptor) {
        throw new Error('unsupported_api: Sketch data supplier ' + name + ' must be exported as a direct function')
      } else {
        throw new Error('Sketch supplier action is not exported: ' + name)
      }
      if (typeof value !== 'function') throw new Error('Sketch supplier action is not exported: ' + name)
      const handler = owner === receiver ? arg => __apply(value, receiver, [arg]) : value
      resolved.set(key, handler)
      return handler
    }
    await findHandler('Startup')(context)
    // A direct launch with no requested action runs registration only.
    // Close after deregistration, without issuing any document mutation.
    if (!action) {
      if (Object.hasOwn(__supplier, 'Shutdown')) await findHandler('Shutdown')(context)
      figma.closePlugin()
      return
    }
    try {
      const registration = registered.get(action)
      if (!registration) throw new Error('Only registered Sketch text and package image actions are supported')
      const count = host('sketchTextSupplyPrepare', { kind: registration.kind })
      const key = 'current'
      const items = Array.from({ length: count }, () => Object.freeze({ type: registration.kind === 'text' ? 'Text' : 'Shape' }))
      Object.defineProperty(items, 'count', { value: () => count })
      pending = { count: count, key: key, values: new Array(count) }
      const resourceNamed = name => {
        const token = host('sketchResourceUrl', { name: String(name) })
        if (!token) throw new Error('Sketch package resource is missing')
        return Object.freeze({ path: () => token })
      }
      const packagedImages = Object.freeze({ resourceNamed })
      await findHandler(action)(Object.assign({}, context, {
        plugin: { urlForResourceNamed: resourceNamed },
        ...(registration.kind === 'image' ? { api: () => packagedImages } : {}),
        data: {
        key: key, description: registration.name, requestedCount: count,
        items: Object.freeze(items), isSymbolInstanceOverride: false,
      } }))
      await __rt.waitUntilDone()
    } finally {
      if (Object.hasOwn(__supplier, 'Shutdown')) await findHandler('Shutdown')(context)
    }
    if (!pending) throw new Error('Sketch text supplier did not run')
    const result = pending.values
    pending = null
    host('sketchTextSupplyApply', { values: result })
    figma.closePlugin()
  }
`
