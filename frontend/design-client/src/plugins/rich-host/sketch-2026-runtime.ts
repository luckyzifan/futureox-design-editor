/**
 * Guest-side Sketch 2026 API bridge (Variants, Sections, Libraries, templates,
 * override helpers, layer flags and corner smoothing). Injected into the same
 * isolated QuickJS closure as the existing Sketch compatibility runtime.
 */
export const SKETCH_2026_SOURCE = String.raw`
  function __sketch2026Call(action, payload) {
    return host('sketch2026Host', Object.assign({ action: action }, payload || {}))
  }
  function __sketch2026VariantRead(node) {
    return __sketch2026Call('variantRead', { id: node.id })
  }
  function __sketch2026IsSection(node) {
    if (!node) return false
    if (node.type === 'SECTION') return true
    if (node.type === 'GROUP' || node.type === 'FRAME' || node.type === 'COMPONENT_SET') {
      return !!__sketch2026VariantRead(node).isVariantSet
    }
    return false
  }
  function __sketch2026VariantProperties(node) {
    if (!__sketch2026VariantRead(node).isVariantSet) return undefined
    const state = (__sketch2026VariantRead(node).variantProperties || []).map(function (item) {
      return { name: item.name, values: (item.values || []).slice() }
    })
    function persist(candidate) {
      __sketch2026Call('setVariantProperties', {
        id: node.id,
        properties: (candidate || state).map(function (item) {
          return { name: item.name, values: item.values.slice() }
        }),
      })
    }
    function wrapProperty(entry) {
      return new Proxy(entry, {
        get: function (target, prop) {
          if (prop === 'name') return entry.name
          if (prop === 'values') return entry.values
          if (prop === 'renameValue') {
            return function (oldName, newName) {
              if (typeof oldName !== 'string' || typeof newName !== 'string' || !newName.trim()) {
                throw new Error('invalid_value: Sketch variant value must be a nonempty string')
              }
              if (entry.values.indexOf(oldName) < 0) throw new Error('not_found: Sketch variant value does not exist')
              entry.values = entry.values.map(function (value) { return value === oldName ? newName : value })
              entry.values = entry.values.filter(function (value, index, list) { return list.indexOf(value) === index })
              persist()
              return this
            }
          }
          if (prop === 'toString') return function () { return entry.name }
          return target[prop]
        },
        set: function (_target, prop, value) {
          if (prop === 'name') {
            if (typeof value !== 'string' || !value.trim()) throw new Error('invalid_value: Sketch variant property name must be a nonempty string')
            entry.name = value.trim()
            persist()
            return true
          }
          if (prop === 'values') {
            if (!Array.isArray(value)) throw new Error('invalid_value: Sketch variant property values must be an array')
            const next = []
            for (let i = 0; i < value.length; i++) {
              if (typeof value[i] !== 'string' || !value[i].trim()) throw new Error('invalid_value: Sketch variant value must be a nonempty string')
              if (next.indexOf(value[i]) < 0) next.push(value[i])
            }
            if (!next.length) throw new Error('invalid_value: Sketch variant property requires at least one value')
            entry.values = next
            persist()
            return true
          }
          entry[prop] = value
          return true
        },
      })
    }
    const entries = state.map(wrapProperty)
    return new Proxy(entries, {
      get: function (target, prop) {
        if (prop === 'push') {
          return function () {
            for (let i = 0; i < arguments.length; i++) {
              const item = arguments[i]
              if (!item || typeof item !== 'object' || typeof item.name !== 'string' || !item.name.trim() || !Array.isArray(item.values)) {
                throw new Error('invalid_value: Sketch variant property requires name and values')
              }
              const entry = { name: item.name.trim(), values: item.values.map(String).slice() }
              state.push(entry)
              target.push(wrapProperty(entry))
            }
            persist()
            return target.length
          }
        }
        if (prop === 'pop') {
          return function () {
            if (state.length <= 1) return undefined
            state.pop()
            const out = target.pop()
            persist()
            return out
          }
        }
        if (prop === 'splice') {
          return function (start) {
            const args = Array.prototype.slice.call(arguments)
            if (!args.length) return []
            // Coerce once and let native splice clamp negative or long ranges.
            const range = args.slice(0, 2).map(function (arg) { return +arg })
            const inserted = args.slice(2).map(function (item) {
              if (!item || typeof item !== 'object' || typeof item.name !== 'string' || !item.name.trim() || !Array.isArray(item.values)) {
                throw new Error('invalid_value: Sketch variant property requires name and values')
              }
              const entry = { name: item.name.trim(), values: item.values.map(String).slice() }
              return entry
            })
            const next = state.slice()
            const edits = range.concat(inserted)
            next.splice.apply(next, edits)
            if (!next.length) throw new Error('invalid_value: Sketch VariantSet requires at least one property')
            persist(next)
            state.splice.apply(state, edits)
            return target.splice.apply(target, range.concat(inserted.map(wrapProperty)))
          }
        }
        return Reflect.get(target, prop)
      },
    })
  }
  function __sketch2026Templates(kind) {
    const result = __sketch2026Call('templates', { kind: kind })
    return (result.items || []).map(function (item) {
      return {
        id: item.id,
        name: item.name,
        objectType: item.objectType,
        library: item.library ? __sketch2026WrapLibrary(item.library) : undefined,
        import: function () {
          const placed = __sketch2026Call('importTemplate', { templateId: item.id })
          const node = placed && placed.id ? figma.getNodeById(placed.id) : null
          return node ? wrapLayer(node) : undefined
        },
      }
    })
  }
  function __sketch2026WrapLibrary(info) {
    return {
      id: info.id,
      name: info.name,
      version: info.version,
      valid: info.valid !== false,
      enabled: info.enabled !== false,
      libraryType: 'LocalUser',
      getImportableVariantSetReferencesForDocument: function (document) {
        return __sketch2026VariantSetRefs(info.id, document)
      },
      getImportableSymbolReferencesForDocument: function (document) {
        return __sketch2026SymbolRefs(info.id, document)
      },
      getDocument: function () { return undefined },
    }
  }
  function __sketch2026LibraryInfo(document) {
    const result = __sketch2026Call('libraries', document && typeof document.id === 'string' ? { documentId: document.id } : {})
    return result.libraries || []
  }
  function __sketch2026VariantSetRefs(libraryId, document) {
    const libraries = libraryId ? __sketch2026LibraryInfo(document).filter(function (item) { return item.id === libraryId }) : __sketch2026LibraryInfo(document)
    const out = []
    for (let i = 0; i < libraries.length; i++) {
      const library = libraries[i]
      const sets = library.variantSets || []
      for (let j = 0; j < sets.length; j++) {
        const item = sets[j]
        out.push({
          id: item.id,
          name: item.name,
          objectType: 'VariantSet',
          library: __sketch2026WrapLibrary(library),
          import: function () {
            const node = figma.getNodeById(item.localId)
            return node ? wrapLayer(node) : undefined
          },
        })
      }
    }
    return out
  }
  function __sketch2026SymbolRefs(libraryId, document) {
    const libraries = libraryId ? __sketch2026LibraryInfo(document).filter(function (item) { return item.id === libraryId }) : __sketch2026LibraryInfo(document)
    const out = []
    for (let i = 0; i < libraries.length; i++) {
      const library = libraries[i]
      const symbols = library.symbols || []
      for (let j = 0; j < symbols.length; j++) {
        const item = symbols[j]
        out.push({
          id: item.id,
          name: item.name,
          objectType: 'Symbol',
          library: __sketch2026WrapLibrary(library),
          import: function () {
            const node = figma.getNodeById(item.localId)
            return node ? wrapLayer(node) : undefined
          },
        })
      }
    }
    return out
  }
  function __sketch2026CreateLibrary() {
    function Library() {
      throw new Error('unsupported_api: Use Library.getLibraries() to read local libraries')
    }
    Library.LibraryType = Object.freeze({ Internal: 'Internal', LocalUser: 'LocalUser', RemoteUser: 'RemoteUser', RemoteTeam: 'RemoteTeam', RemoteThirdParty: 'RemoteThirdParty' })
    Library.ImportableObjectType = Object.freeze({ Symbol: 'Symbol', LayerStyle: 'LayerStyle', TextStyle: 'TextStyle', Swatch: 'Swatch', FrameTemplate: 'FrameTemplate', GraphicTemplate: 'GraphicTemplate', VariantSet: 'VariantSet' })
    Library.getLibraries = function (document) {
      __touchApi()
      return __sketch2026LibraryInfo(document).map(__sketch2026WrapLibrary)
    }
    Library.getImportableVariantSetReferencesForDocument = function (document, library) {
      __touchApi()
      return __sketch2026VariantSetRefs(library && library.id ? library.id : undefined, document)
    }
    Library.getImportableSymbolReferencesForDocument = function (document, library) {
      __touchApi()
      return __sketch2026SymbolRefs(library && library.id ? library.id : undefined, document)
    }
    return Library
  }
  const Library = __sketch2026CreateLibrary()
  function __sketch2026InstallLayer(layer, node) {
    const kind = node.type
    const container = kind === 'FRAME' || kind === 'GROUP' || kind === 'SECTION' || kind === 'COMPONENT' || kind === 'COMPONENT_SET' || kind === 'INSTANCE'
    Object.defineProperties(layer, {
      nameIsFixed: {
        configurable: true, enumerable: true,
        get: function () { return !!__sketch2026Call('layerFlagRead', { id: node.id, flag: 'nameIsFixed' }).value },
        set: function (value) { __touchApi(); __sketch2026Call('setLayerFlag', { id: node.id, flag: 'nameIsFixed', value: Boolean(value) }) },
      },
      isVariantSet: {
        configurable: true, enumerable: true,
        get: function () { return container ? !!__sketch2026VariantRead(node).isVariantSet : false },
      },
      isVariant: {
        configurable: true, enumerable: true,
        get: function () { return (kind === 'COMPONENT' || kind === 'INSTANCE') ? !!__sketch2026VariantRead(node).isVariant : false },
      },
      variantProperties: {
        configurable: true, enumerable: true,
        get: function () { return container ? __sketch2026VariantProperties(node) : undefined },
      },
      variantConfiguration: {
        configurable: true, enumerable: true,
        get: function () {
          if (kind !== 'COMPONENT') return undefined
          const info = __sketch2026VariantRead(node)
          return info.variantConfiguration || undefined
        },
      },
      getParentVariantSet: {
        configurable: true, writable: true,
        value: function () {
          __touchApi()
          let current = node.parent
          while (current && current.type !== 'PAGE' && current.type !== 'DOCUMENT') {
            if ((current.type === 'GROUP' || current.type === 'FRAME' || current.type === 'SECTION' || current.type === 'COMPONENT_SET') &&
                __sketch2026VariantRead(current).isVariantSet) return wrapLayer(current)
            current = current.parent
          }
          return undefined
        },
      },
      getParentSection: {
        configurable: true, writable: true,
        value: function () {
          __touchApi()
          let current = node.parent
          while (current && current.type !== 'PAGE' && current.type !== 'DOCUMENT') {
            if (__sketch2026IsSection(current)) return wrapLayer(current)
            current = current.parent
          }
          return undefined
        },
      },
      getBestVariantMasterForConfiguration: {
        configurable: true, writable: true,
        value: function (configuration) {
          __touchApi()
          if (!__sketch2026VariantRead(node).isVariantSet) return undefined
          if (configuration !== undefined && (!configuration || typeof configuration !== 'object' || Array.isArray(configuration))) {
            throw new Error('invalid_value: Variant configuration must be an object')
          }
          const chosen = __sketch2026Call('bestVariant', { id: node.id, configuration: configuration || {} })
          if (!chosen || !chosen.id) return undefined
          const found = figma.getNodeById(chosen.id)
          return found ? wrapLayer(found) : undefined
        },
      },
      updateOverrides: {
        configurable: true, writable: true,
        value: function (callback) {
          __touchApi()
          if (kind !== 'INSTANCE') throw new Error('invalid_kind: updateOverrides requires a SymbolInstance')
          if (typeof callback !== 'function') throw new Error('invalid_value: updateOverrides requires a callback')
          const overrides = layer.overrides || []
          const returned = callback(overrides)
          if (returned && typeof returned.then === 'function') {
            throw new Error('unsupported_api: updateOverrides callback must be synchronous in this local host')
          }
          return layer
        },
      },
      ungroup: {
        configurable: true, writable: true,
        value: function () {
          __touchApi()
          if (!container || kind === 'INSTANCE') return [layer]
          const result = __sketch2026Call('ungroupLayer', { id: node.id })
          const ids = result && Array.isArray(result.ids) ? result.ids : []
          const out = []
          for (let i = 0; i < ids.length; i++) {
            const found = figma.getNodeById(ids[i])
            if (found) out.push(wrapLayer(found))
          }
          return out
        },
      },
      convertToFrame: {
        configurable: true, writable: true,
        value: function () { __touchApi(); return !!__sketch2026Call('convertContainer', { id: node.id, target: 'frame' }).converted },
      },
      convertToGroup: {
        configurable: true, writable: true,
        value: function () { __touchApi(); return !!__sketch2026Call('convertContainer', { id: node.id, target: 'group' }).converted },
      },
      convertToGraphic: {
        configurable: true, writable: true,
        value: function () { __touchApi(); return !!__sketch2026Call('convertContainer', { id: node.id, target: 'graphic' }).converted },
      },
      convertToSection: {
        configurable: true, writable: true,
        value: function () { __touchApi(); return !!__sketch2026Call('convertContainer', { id: node.id, target: 'section' }).converted },
      },
    })
    return layer
  }
  function __sketch2026InstallDocument(doc) {
    Object.defineProperties(doc, {
      getVariantSets: {
        configurable: true, writable: true,
        value: function () {
          __touchApi()
          const result = __sketch2026Call('variantSets', {})
          const ids = result && Array.isArray(result.ids) ? result.ids : []
          const out = []
          for (let i = 0; i < ids.length; i++) {
            const node = figma.getNodeById(ids[i])
            if (node) out.push(wrapLayer(node))
          }
          return out
        },
      },
      getVariantSetWithID: {
        configurable: true, writable: true,
        value: function (id) {
          __touchApi()
          if (id == null) return undefined
          const node = figma.getNodeById(String(id))
          if (!node) return undefined
          return __sketch2026VariantRead(node).isVariantSet ? wrapLayer(node) : undefined
        },
      },
      frameTemplates: {
        configurable: true, enumerable: true,
        get: function () { __touchApi(); return __sketch2026Templates('frame') },
      },
      graphicTemplates: {
        configurable: true, enumerable: true,
        get: function () { __touchApi(); return __sketch2026Templates('graphic') },
      },
      zoomToFitCanvas: {
        configurable: true, writable: true,
        value: function () {
          __touchApi()
          const targets = figma.currentPage.children || []
          if (targets.length) figma.viewport.scrollAndZoomIntoView(targets)
        },
      },
      processPendingChanges: {
        configurable: true, writable: true,
        value: function () {
          __touchApi()
          host('readDocument', null)
        },
      },
    })
    return doc
  }
  function __sketch2026VariantSetConstructor(opts) {
    let live = null
    let name = opts && typeof opts.name === 'string' ? opts.name : 'VariantSet'
    const children = opts && Array.isArray(opts.layers) ? opts.layers.slice() : []
    const initialProperties = opts && Array.isArray(opts.variantProperties)
      ? opts.variantProperties.map(function (prop) {
          return { name: prop && prop.name != null ? String(prop.name) : '', values: Array.isArray(prop && prop.values) ? prop.values.map(String) : [] }
        })
      : undefined
    const localProperties = initialProperties ? initialProperties.slice() : []
    const result = {
      get _figmaNode() { return live && live._figmaNode },
      get id() { return live ? live.id : null },
      get type() { return 'Group' },
      get isSection() { return true },
      get isVariantSet() { return true },
      get name() { return live ? live.name : name },
      set name(value) { if (live) live.name = value; else name = String(value) },
      get layers() { return live ? live.layers : children.slice() },
      get parent() { return live ? live.parent : null },
      get variantProperties() {
        if (live) return live.variantProperties
        const list = localProperties.map(function (entry) {
          return {
            get name() { return entry.name },
            set name(value) {
              if (typeof value !== 'string' || !value.trim()) throw new Error('invalid_value: Sketch variant property name must be a nonempty string')
              entry.name = value.trim()
            },
            get values() { return entry.values },
            set values(value) {
              if (!Array.isArray(value)) throw new Error('invalid_value: Sketch variant property values must be an array')
              const next = []
              for (let i = 0; i < value.length; i++) if (next.indexOf(String(value[i])) < 0) next.push(String(value[i]))
              entry.values = next
            },
            renameValue: function (oldName, newName) {
              if (typeof oldName !== 'string' || typeof newName !== 'string' || !newName.trim()) throw new Error('invalid_value: Sketch variant value must be a nonempty string')
              entry.values = entry.values.map(function (value) { return value === oldName ? newName.trim() : value })
              return this
            },
          }
        })
        list.push = function () {
          for (let i = 0; i < arguments.length; i++) {
            const item = arguments[i]
            const entry = { name: String(item.name), values: Array.isArray(item.values) ? item.values.map(String) : [] }
            localProperties.push(entry)
            list[list.length] = { name: entry.name, values: entry.values }
          }
          return list.length
        }
        return list
      },
      getBestVariantMasterForConfiguration: function (configuration) {
        if (!live) return undefined
        return live.getBestVariantMasterForConfiguration(configuration)
      },
      set parent(value) {
        if (live) throw new Error('unsupported_api: moving an attached VariantSet is not supported')
        const parent = value && value._figmaNode
        if (!parent || (parent.type !== 'PAGE' && parent.type !== 'SECTION' && !__sketch2026IsSection(parent))) {
          throw new Error('invalid_value: VariantSet parent must be an attached Page or Section')
        }
        const layerIds = children.map(function (layer) {
          if (!layer || !layer._figmaNode || !layer.id) throw new Error('invalid_value: VariantSet layers must be attached layers')
          return layer.id
        })
        const created = __sketch2026Call('createVariantSet', {
          parentId: parent.id, name: name, layerIds: layerIds,
          ...(localProperties.length ? { properties: localProperties } : {}),
        })
        live = wrapLayer(figma.getNodeById(created.id))
      },
    }
    if (opts && opts.parent != null) result.parent = opts.parent
    return new Proxy(result, {
      get: function (target, prop, receiver) {
        if (prop in target) return Reflect.get(target, prop, receiver)
        return live ? live[prop] : undefined
      },
      set: function (target, prop, value) {
        if (prop in target) return Reflect.set(target, prop, value)
        if (live) { live[prop] = value; return true }
        return true
      },
      has: function (target, prop) {
        return prop in target || (!!live && prop in live)
      },
    })
  }
`
