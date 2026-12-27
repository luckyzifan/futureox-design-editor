// Host-owned bounded admission for large Sketch plugin manifests (#5534).
//
// The admitted manifest budget (64 KiB) and command-page budget (40 commands)
// stay unchanged. A Sketch package whose original manifest exceeds either
// bound is scanned once under a separate hard cap, its runnable commands are
// normalized into a bounded index, and the runtime/UI only receive a bounded
// admitted manifest page (plus the separately bounded command index).
// No author script is executed during admission.

export const SKETCH_MANIFEST_SCAN_BYTES = 256 * 1024
export const SKETCH_MANIFEST_INDEX_ENTRIES = 1024
export const SKETCH_MANIFEST_INDEX_BYTES = 64 * 1024
export const SKETCH_MANIFEST_ADMITTED_COMMANDS = 40

const utf8 = new TextEncoder()
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const UNSAFE_TEXT_RE = /[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/
const JS_IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]{0,79}$/
const ACTION_KEY_RE = /^[A-Za-z_][A-Za-z0-9_.]{0,79}$/
const SUPPLIER_ACTION_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,79}$/

function hasLoneSurrogate(value) {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) i += 1
      else return true
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

function hasUnsafeText(value) {
  return UNSAFE_TEXT_RE.test(value) || hasLoneSurrogate(value)
}

function isValidJsIdentifier(value) {
  return typeof value === 'string' && JS_IDENT_RE.test(value) && !FORBIDDEN_KEYS.has(value)
}

function utf8ByteLength(value) {
  return utf8.encode(String(value)).byteLength
}

function cleanText(value, fallback, max) {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > max || hasUnsafeText(trimmed) || FORBIDDEN_KEYS.has(trimmed)) return fallback
  return trimmed
}

function hasExplicitUnsafeField(value) {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  return trimmed.length > 0 && (hasUnsafeText(trimmed) || FORBIDDEN_KEYS.has(trimmed))
}

function cleanShortcut(value) {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 80 || hasUnsafeText(trimmed)) return undefined
  return trimmed
}

function parseSketchMenu(raw, depth = 0) {
  if (raw === undefined || raw === null || depth > 4) return undefined
  let itemsValue = raw
  let title
  if (!Array.isArray(raw)) {
    if (typeof raw !== 'object') return undefined
    itemsValue = raw.items ?? raw.menu
    title = cleanText(raw.title ?? raw.name, '', 80)
  }
  if (!Array.isArray(itemsValue)) return undefined
  const items = []
  for (const item of itemsValue) {
    if (items.length >= 200) break
    if (typeof item === 'string') {
      const value = cleanText(item, '', 80)
      if (!value) continue
      if (value === '-' || value === '_' || value === '---') {
        items.push({ type: 'separator' })
      } else {
        items.push({ type: 'command', identifier: value })
      }
      continue
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    if (item.separator === true) {
      items.push({ type: 'separator' })
      continue
    }
    if (typeof item.command === 'string' || typeof item.identifier === 'string') {
      const identifier = cleanText(item.command ?? item.identifier, '', 80)
      if (identifier) items.push({ type: 'command', identifier })
      continue
    }
    const nested = parseSketchMenu(item.items ?? item.menu, depth + 1)
    const nestedTitle = cleanText(item.title ?? item.name, '', 80)
    if (!nested || !nested.items.length) continue
    if (nestedTitle) {
      items.push({ type: 'submenu', title: nestedTitle, items: nested.items })
    } else {
      const remaining = 200 - items.length
      if (remaining > 0) items.push(...nested.items.slice(0, remaining))
    }
  }
  if (depth === 0 || title) {
    return { ...(title ? { title } : {}), items }
  }
  return { ...(title ? { title } : {}), items }
}

function filterSketchMenu(menu, selectedIds) {
  if (!menu || !Array.isArray(menu.items)) return undefined
  const kept = []
  for (const item of menu.items) {
    if (item.type === 'separator') { kept.push(item); continue }
    if (item.type === 'command') {
      if (selectedIds.has(item.identifier)) kept.push(item)
      continue
    }
    if (item.type === 'submenu') {
      const items = filterSketchMenu({ items: item.items }, selectedIds)?.items ?? []
      if (items.some(entry => entry.type !== 'separator')) kept.push({ ...item, items })
    }
  }
  if (!kept.some(item => item.type !== 'separator')) return undefined
  while (kept[0]?.type === 'separator') kept.shift()
  while (kept.at(-1)?.type === 'separator') kept.pop()
  return { ...(menu.title ? { title: menu.title } : {}), items: kept }
}

function normalizeScriptPath(raw) {
  if (typeof raw !== 'string') {
    return {
      ok: false,
      code: 'invalid_manifest',
      message: 'Sketch command script must be a string',
      desktopMessage: 'Invalid plugin file',
    }
  }
  const trimmed = raw.trim().replaceAll('\\', '/').replace(/^\.\//, '')
  if (!trimmed || trimmed.length > 180 || trimmed.startsWith('/') || trimmed.includes(':') || hasUnsafeText(trimmed)) {
    return {
      ok: false,
      code: 'invalid_manifest',
      message: 'Sketch command script must be a relative path',
      desktopMessage: 'Invalid plugin file',
    }
  }
  const parts = trimmed.split('/')
  if (parts.some(p => !p || p === '.' || p === '..')) {
    return {
      ok: false,
      code: 'invalid_manifest',
      message: 'Sketch command script cannot leave Contents/Sketch',
      desktopMessage: 'Invalid plugin file',
    }
  }
  return { ok: true, value: parts.join('/') }
}

export function isSketchManifestObject(raw, manifestPath = '') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const obj = raw
  if (String(manifestPath).replaceAll('\\', '/').endsWith('Contents/Sketch/manifest.json')) return true
  return (
    obj.api === undefined &&
    obj.main === undefined &&
    Array.isArray(obj.commands) &&
    obj.commands.some(
      command => !!command && typeof command === 'object' && typeof command.script === 'string',
    )
  )
}

// Pure parser shared by the renderer bundle builder and desktop admission.
// Mirrors the original parseSketchManifest() rules exactly while exposing the
// raw entries used to synthesize bounded command pages.
export function parseSketchManifestValue(raw, options = {}) {
  const maxRawCommands = options.maxRawCommands ?? 40
  const desktopMessages = options.desktopMessages === true
  const fail = (code, message, desktopMessage = 'Invalid plugin manifest') => ({
    ok: false,
    code,
    message,
    desktopMessage: desktopMessages ? desktopMessage : message,
  })
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return fail('invalid_manifest', 'Sketch manifest.json must be an object')
  }
  const obj = raw
  if (hasExplicitUnsafeField(obj.name) || hasExplicitUnsafeField(obj.identifier) || hasExplicitUnsafeField(obj.version)) {
    return fail('invalid_manifest', 'Sketch manifest metadata contains unsafe characters or a reserved property name')
  }
  const name = cleanText(obj.name, 'Sketch Plugin', 120)
  const id = cleanText(obj.identifier, `sketch.local.${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, 160)
  const version = typeof obj.version === 'number' && Number.isFinite(obj.version)
    ? String(obj.version)
    : cleanText(obj.version, '1.0.0', 80)
  if (!Array.isArray(obj.commands) || obj.commands.length === 0 || obj.commands.length > maxRawCommands) {
    const message = maxRawCommands === 40
      ? 'Sketch manifest must declare 1–40 commands'
      : `Sketch manifest lists too many commands for the local command index (limit ${maxRawCommands})`
    return fail('invalid_manifest', message)
  }
  let unsupportedSupplier = false
  let unsupportedSelectionAction = false
  const commands = []
  const entries = []
  const selectionHandlers = []
  let selectionEntry = null
  const seenIds = new Set()
  for (let i = 0; i < obj.commands.length; i++) {
    const item = obj.commands[i]
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return fail('invalid_manifest', 'Sketch command entry must be an object')
    }
    const entry = item
    if (hasExplicitUnsafeField(entry.identifier) || hasExplicitUnsafeField(entry.name)) {
      return fail('invalid_manifest', 'Sketch command metadata contains unsafe characters or a reserved property name')
    }
    if (entry.script === undefined) continue
    const normalized = normalizeScriptPath(entry.script)
    if (!normalized.ok) return fail(normalized.code, normalized.message, normalized.desktopMessage)
    const script = normalized.value
    const handlers = entry.handlers && typeof entry.handlers === 'object' && !Array.isArray(entry.handlers)
      ? entry.handlers
      : undefined
    const actionEntries = handlers?.actions && typeof handlers.actions === 'object' && !Array.isArray(handlers.actions)
      ? Object.entries(handlers.actions).filter(([, value]) => typeof value === 'string')
      : []
    const selectionActions = actionEntries.filter(([action]) => /^SelectionChanged(?:[.](?:begin|finish))?$/.test(action))
    const hasExplicitHandler = typeof entry.handler === 'string' && entry.handler.trim().length > 0
    const hasRunHandler = typeof handlers?.run === 'string' && handlers.run.trim().length > 0
    // Action-only declarations, including multi-action manifests that mix
    // SelectionChanged with other actions (for example Paddy), are listeners,
    // never synthetic menu commands such as "command-5".
    if (!hasExplicitHandler && !hasRunHandler && selectionActions.length) {
      unsupportedSelectionAction = true
      const finish = actionEntries.find(([key]) => key === 'SelectionChanged.finish')?.[1]
      if (isValidJsIdentifier(finish)) {
        const actionIdentifier = cleanText(entry.identifier, 'SelectionChanged.finish', 80)
        selectionHandlers.push({
          identifier: actionIdentifier,
          name: cleanText(entry.name, actionIdentifier, 80),
          script,
          handler: finish,
        })
        selectionEntry = entry
      }
      continue
    }
    // Other action-only declarations are listeners too, not synthetic menu
    // commands. Keep the legacy non-supplier Startup fixture behavior intact.
    if (!hasExplicitHandler && !hasRunHandler && obj.suppliesData !== true && actionEntries.length &&
        !actionEntries.some(([key]) => key === 'Startup') &&
        !(actionEntries.length === 1 && actionEntries[0][0] === 'ExportSlices')) continue
    const rawId = cleanText(entry.identifier, `command-${i + 1}`, 80)
    let identifier = rawId
    if (seenIds.has(identifier)) {
      let suffix = i + 1
      do {
        const tag = `-${suffix}`
        const base = rawId.length + tag.length > 80 ? rawId.slice(0, 80 - tag.length).trimEnd() : rawId
        identifier = `${base}${tag}`
        suffix += 1
      } while (seenIds.has(identifier))
    }
    seenIds.add(identifier)
    const cmdName = cleanText(entry.name, identifier, 80)
    let handler = 'onRun'
    let defaultRunHandler = true
    // The explicit handlers.run form wins over a conflicting legacy handler.
    // Keep the legacy fallback for older action declarations without run.
    if (hasRunHandler) {
      const candidate = handlers.run.trim()
      if (!isValidJsIdentifier(candidate)) {
        return fail('invalid_manifest', 'Sketch command handler is invalid')
      }
      handler = candidate
      defaultRunHandler = handler === 'onRun'
    } else if (hasExplicitHandler) {
      const candidate = entry.handler.trim()
      if (!isValidJsIdentifier(candidate)) {
        return fail('invalid_manifest', 'Sketch command handler is invalid')
      }
      handler = candidate
      defaultRunHandler = handler === 'onRun'
    } else if (actionEntries.length) {
      defaultRunHandler = false
      const firstAction = actionEntries[0]?.[1]
      if (typeof firstAction === 'string' && firstAction.trim()) {
        const candidate = firstAction.trim()
        if (!isValidJsIdentifier(candidate)) {
          return fail('invalid_manifest', 'Sketch command handler is invalid')
        }
        handler = candidate
      }
    }
    const actions = handlers?.actions
    const parsedActions = actions && typeof actions === 'object' && !Array.isArray(actions) && Object.keys(actions).length <= 40
      ? Object.fromEntries(Object.entries(actions).filter(([key, value]) =>
        !FORBIDDEN_KEYS.has(key) && ACTION_KEY_RE.test(key) && isValidJsIdentifier(value),
      ))
      : undefined
    const supplierActions = obj.suppliesData === true && obj.commands.length === 1 &&
      entry.handler === undefined && handlers?.run === undefined && actions && typeof actions === 'object' && !Array.isArray(actions) && Object.keys(actions).length <= 24
      ? Object.fromEntries(Object.entries(actions).filter(([key, value]) =>
        !FORBIDDEN_KEYS.has(key) && SUPPLIER_ACTION_KEY_RE.test(key) && isValidJsIdentifier(value),
      ))
      : undefined
    // A supplier action is not a standalone menu command. The local
    // adapter can run a single registered lifecycle through its Startup.
    const manual = (typeof entry.handler === 'string' && entry.handler.trim()) ||
      (typeof handlers?.run === 'string' && handlers.run.trim())
    if (obj.suppliesData === true && actions && !manual && !supplierActions?.Startup) {
      unsupportedSupplier = true
      continue
    }
    // Only explicitly declared manual-command lifecycle hooks are admitted.
    const lifecycle = {}
    if (manual && !obj.suppliesData) {
      for (const key of ['setUp', 'tearDown']) {
        const hook = handlers?.[key]
        if (hook === undefined) continue
        if (!isValidJsIdentifier(hook)) {
          return fail('invalid_manifest', 'Sketch command lifecycle handler is invalid')
        }
        lifecycle[key] = hook
      }
    }
    const shortcut = cleanShortcut(entry.shortcut)
    const spec = {
      identifier,
      name: cmdName,
      script,
      handler,
      ...lifecycle,
      ...(shortcut ? { shortcut } : {}),
      ...(defaultRunHandler && !obj.suppliesData ? { defaultRunHandler: true } : {}),
      ...(!obj.suppliesData && parsedActions && Object.keys(parsedActions).length ? { actions: parsedActions } : {}),
      ...(supplierActions?.Startup ? { supplierActions } : {}),
    }
    commands.push(spec)
    entries.push({ spec, raw: entry })
  }
  if (!commands.length) {
    if (unsupportedSupplier) {
      return fail('unsupported_api', 'Sketch data supplier needs a single supported Startup lifecycle')
    }
    if (!obj.suppliesData && selectionHandlers.length === 1) {
      const menu = parseSketchMenu(obj.menu ?? obj.menuItems)
      return {
        ok: true,
        parsed: {
          name,
          id,
          version,
          commands: [],
          ...(menu ? { menu } : {}),
          selectionFinished: selectionHandlers[0],
          selectionActionOnly: true,
        },
        entries: [],
        selectionEntry,
      }
    }
    if (unsupportedSelectionAction) {
      return fail('unsupported_api', 'Sketch SelectionChanged action-only plugins require one supported SelectionChanged.finish handler; actions are not menu commands')
    }
    return fail('invalid_manifest', 'Sketch manifest has no runnable script commands')
  }
  const menu = parseSketchMenu(obj.menu ?? obj.menuItems)
  return {
    ok: true,
    parsed: {
      name,
      id,
      version,
      commands,
      ...(menu ? { menu } : {}),
      ...(!obj.suppliesData && selectionHandlers.length === 1 ? { selectionFinished: selectionHandlers[0] } : {}),
    },
    entries,
    selectionEntry: !obj.suppliesData && selectionHandlers.length === 1 ? selectionEntry : null,
  }
}

function synthesizeRawCommand(spec) {
  const command = {
    identifier: spec.identifier,
    name: spec.name,
    script: spec.script,
    ...(spec.shortcut ? { shortcut: spec.shortcut } : {}),
  }
  if (spec.supplierActions) {
    command.handlers = { actions: { ...spec.supplierActions } }
    return command
  }
  command.handler = spec.handler
  if (spec.setUp || spec.tearDown) {
    command.handlers = {
      run: spec.handler,
      ...(spec.setUp ? { setUp: spec.setUp } : {}),
      ...(spec.tearDown ? { tearDown: spec.tearDown } : {}),
      ...(spec.actions && Object.keys(spec.actions).length ? { actions: { ...spec.actions } } : {}),
    }
  } else if (spec.actions && Object.keys(spec.actions).length > 0) {
    command.handlers = { actions: { ...spec.actions } }
  }
  return command
}

/**
 * Build a bounded admitted manifest page and separately bounded command index
 * from one Sketch manifest object. Returns `{ ok: false, code, message }` on
 * any limit, validation, or consistency failure.
 */
export function buildSketchManifestAdmission(raw, options = {}) {
  const manifestLimitBytes = options.manifestBytes ?? 64 * 1024
  const scanLimitBytes = options.scanBytes ?? SKETCH_MANIFEST_SCAN_BYTES
  const maxCommands = options.maxCommands ?? SKETCH_MANIFEST_ADMITTED_COMMANDS
  const maxIndexEntries = options.maxIndexEntries ?? SKETCH_MANIFEST_INDEX_ENTRIES
  const maxIndexBytes = options.maxIndexBytes ?? SKETCH_MANIFEST_INDEX_BYTES
  let actualManifestBytes
  try {
    actualManifestBytes = utf8ByteLength(JSON.stringify(raw))
  } catch {
    return { ok: false, code: 'invalid_manifest', message: 'Sketch manifest.json is not valid JSON' }
  }
  const providedManifestBytes = options.originalManifestBytes
  const originalManifestBytes = Number.isFinite(providedManifestBytes) && providedManifestBytes >= 0
    ? Math.max(actualManifestBytes, providedManifestBytes)
    : actualManifestBytes
  if (originalManifestBytes > scanLimitBytes) {
    return {
      ok: false,
      code: 'plugin_too_large',
      message: `Sketch manifest exceeds the ${Math.floor(scanLimitBytes / 1024)} KiB local scan limit`,
      desktopMessage: 'Invalid plugin manifest',
    }
  }
  const full = parseSketchManifestValue(raw, {
    maxRawCommands: maxIndexEntries,
    desktopMessages: options.desktopMessages === true,
  })
  if (!full.ok) return full
  const resolveScript = typeof options.resolveScript === 'function' ? options.resolveScript : null
  const resolveOne = spec => {
    if (!resolveScript) return { ok: true, spec }
    const resolved = resolveScript(spec.script)
    if (resolved === undefined || resolved === null || resolved === spec.script) return { ok: true, spec }
    const normalized = normalizeScriptPath(resolved)
    if (!normalized.ok) {
      return {
        ok: false,
        code: normalized.code,
        message: normalized.message,
        desktopMessage: options.desktopMessages === true ? normalized.desktopMessage : normalized.message,
      }
    }
    return { ok: true, spec: normalized.value !== spec.script ? { ...spec, script: normalized.value } : spec }
  }
  const specs = []
  for (const spec of full.parsed.commands) {
    const resolved = resolveOne(spec)
    if (!resolved.ok) return resolved
    specs.push(resolved.spec)
  }
  let selectionSpec = null
  if (full.parsed.selectionFinished) {
    const resolved = resolveOne(full.parsed.selectionFinished)
    if (!resolved.ok) return resolved
    selectionSpec = resolved.spec
  }
  const index = {
    total: specs.length,
    commands: specs,
    originalManifestBytes,
    truncated: false,
  }
  const indexBytes = utf8ByteLength(JSON.stringify(index))
  if (indexBytes > maxIndexBytes) {
    return {
      ok: false,
      code: 'plugin_too_large',
      message: `Sketch command index exceeds the ${Math.floor(maxIndexBytes / 1024)} KiB local limit`,
      desktopMessage: 'Invalid plugin manifest',
    }
  }
  const reserved = selectionSpec ? 1 : 0
  const pageSize = maxCommands - reserved
  if (pageSize < 1) {
    return { ok: false, code: 'invalid_manifest', message: 'Sketch command page budget is exhausted', desktopMessage: 'Invalid plugin manifest' }
  }
  let selected
  let page = null
  let pageCount = null
  if (options.selection !== undefined) {
    if (!Array.isArray(options.selection) || options.selection.length > pageSize ||
        (specs.length > 0 && options.selection.length === 0) ||
        options.selection.some(identifier => typeof identifier !== 'string')) {
      return { ok: false, code: 'invalid_manifest', message: `Sketch command subset must list 1–${pageSize} command identifiers`, desktopMessage: 'Invalid plugin manifest' }
    }
    const byIdentifier = new Map(specs.map(spec => [spec.identifier, spec]))
    const chosen = []
    for (const identifier of options.selection) {
      const spec = byIdentifier.get(identifier)
      if (!spec) {
        return { ok: false, code: 'invalid_manifest', message: 'Sketch command subset references an unknown command', desktopMessage: 'Invalid plugin manifest' }
      }
      chosen.push(spec)
    }
    selected = chosen
  } else {
    page = options.page ?? 0
    pageCount = Math.max(1, Math.ceil(specs.length / pageSize))
    if (!Number.isInteger(page) || page < 0 || page >= pageCount) {
      return { ok: false, code: 'invalid_manifest', message: 'Sketch command page is out of range', desktopMessage: 'Invalid plugin manifest' }
    }
    selected = specs.slice(page * pageSize, (page + 1) * pageSize)
  }
  const rawCommands = selected.map(synthesizeRawCommand)
  if (selectionSpec) {
    rawCommands.push({
      name: selectionSpec.name,
      identifier: selectionSpec.identifier,
      script: selectionSpec.script,
      handlers: { actions: { 'SelectionChanged.finish': selectionSpec.handler } },
    })
  }
  const manifest = {
    name: full.parsed.name,
    identifier: full.parsed.id,
    version: full.parsed.version,
  }
  if (raw && typeof raw === 'object' && raw.suppliesData === true && specs.length <= 1 && !selectionSpec) {
    manifest.suppliesData = true
  }
  const admittedMenu = full.parsed.menu
    ? filterSketchMenu(full.parsed.menu, new Set(selected.map(spec => spec.identifier)))
    : undefined
  if (admittedMenu) manifest.menu = admittedMenu
  manifest.commands = rawCommands
  const manifestText = JSON.stringify(manifest)
  const manifestBytes = utf8ByteLength(manifestText)
  if (manifestBytes > manifestLimitBytes) {
    return {
      ok: false,
      code: 'plugin_too_large',
      message: `Sketch command subset exceeds the ${Math.floor(manifestLimitBytes / 1024)} KiB manifest limit`,
      desktopMessage: 'Invalid plugin manifest',
    }
  }
  const admitted = parseSketchManifestValue(manifest, {
    maxRawCommands: maxCommands,
    desktopMessages: options.desktopMessages === true,
  })
  if (!admitted.ok) return admitted
  const admittedIds = admitted.parsed.commands.map(spec => spec.identifier)
  if (admittedIds.length !== selected.length || selected.some((spec, index) => admittedIds[index] !== spec.identifier)) {
    return { ok: false, code: 'invalid_manifest', message: 'Sketch command subset could not be reproduced by the manifest parser', desktopMessage: 'Invalid plugin manifest' }
  }
  return {
    ok: true,
    manifest,
    manifestText,
    manifestBytes,
    index,
    subset: {
      total: specs.length,
      admitted: admittedIds.length,
      omitted: Math.max(0, specs.length - admittedIds.length),
      page,
      pageSize,
      pageCount,
      admittedIdentifiers: admittedIds,
      originalManifestBytes,
      manifestBytes,
      indexBytes,
    },
  }
}

/** Validate a bounded command index received across the desktop bridge. */
export function validateSketchCommandIndex(value) {
  const fail = message => ({ ok: false, code: 'invalid_manifest', message })
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('Sketch command index is invalid')
  if (!Array.isArray(value.commands) || value.commands.length > SKETCH_MANIFEST_INDEX_ENTRIES) {
    return fail('Sketch command index is invalid')
  }
  if (!Number.isSafeInteger(value.originalManifestBytes) ||
      value.originalManifestBytes < 0 ||
      value.originalManifestBytes > SKETCH_MANIFEST_SCAN_BYTES ||
      value.truncated !== false) {
    return fail('Sketch command index is invalid')
  }
  const commands = []
  const seenIds = new Set()
  for (const item of value.commands) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return fail('Sketch command index is invalid')
    const identifier = cleanText(item.identifier, '', 80)
    const name = cleanText(item.name, '', 80)
    const handler = cleanText(item.handler, '', 80)
    const shortcut = cleanShortcut(item.shortcut)
    const normalized = normalizeScriptPath(item.script)
    if (!identifier || seenIds.has(identifier) || !name || !isValidJsIdentifier(handler) || !normalized.ok) {
      return fail('Sketch command index is invalid')
    }
    seenIds.add(identifier)
    let actions
    if (item.actions !== undefined) {
      if (!item.actions || typeof item.actions !== 'object' || Array.isArray(item.actions)) {
        return fail('Sketch command index is invalid')
      }
      const keys = Object.keys(item.actions)
      if (keys.length > 40) return fail('Sketch command index is invalid')
      actions = {}
      for (const key of keys) {
        const target = item.actions[key]
        if (FORBIDDEN_KEYS.has(key) || !ACTION_KEY_RE.test(key) || !isValidJsIdentifier(target)) {
          return fail('Sketch command index is invalid')
        }
        actions[key] = target
      }
    }
    let supplierActions
    if (item.supplierActions !== undefined) {
      if (!item.supplierActions || typeof item.supplierActions !== 'object' || Array.isArray(item.supplierActions)) {
        return fail('Sketch command index is invalid')
      }
      const keys = Object.keys(item.supplierActions)
      if (keys.length === 0 || keys.length > 24) return fail('Sketch command index is invalid')
      supplierActions = {}
      for (const key of keys) {
        const target = item.supplierActions[key]
        if (FORBIDDEN_KEYS.has(key) || !SUPPLIER_ACTION_KEY_RE.test(key) || !isValidJsIdentifier(target)) {
          return fail('Sketch command index is invalid')
        }
        supplierActions[key] = target
      }
      if (!Object.hasOwn(supplierActions, 'Startup')) {
        return fail('Sketch command index is invalid')
      }
    }
    const lifecycle = {}
    for (const key of ['setUp', 'tearDown']) {
      const hook = item[key]
      if (hook === undefined) continue
      if (!isValidJsIdentifier(hook)) return fail('Sketch command index lifecycle handler is invalid')
      lifecycle[key] = hook
    }
    commands.push({
      identifier,
      name,
      script: normalized.value,
      handler,
      ...lifecycle,
      ...(shortcut ? { shortcut } : {}),
      ...(item.defaultRunHandler === true ? { defaultRunHandler: true } : {}),
      ...(actions && Object.keys(actions).length ? { actions } : {}),
      ...(supplierActions ? { supplierActions } : {}),
    })
  }
  if (value.total !== commands.length) return fail('Sketch command index is invalid')
  const index = {
    total: commands.length,
    commands,
    originalManifestBytes: value.originalManifestBytes,
    truncated: false,
  }
  if (utf8ByteLength(JSON.stringify(index)) > SKETCH_MANIFEST_INDEX_BYTES) {
    return fail('Sketch command index exceeds the local limit')
  }
  return { ok: true, value: index }
}

/** Validate non-sensitive subset counters received across the desktop bridge. */
export function validateSketchManifestSubset(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const integer = (key, min = 0, max = Number.MAX_SAFE_INTEGER) =>
    Number.isSafeInteger(value[key]) && value[key] >= min && value[key] <= max ? value[key] : null
  const total = integer('total', 0, SKETCH_MANIFEST_INDEX_ENTRIES)
  const admitted = integer('admitted', 0, SKETCH_MANIFEST_ADMITTED_COMMANDS)
  const omitted = integer('omitted', 0, SKETCH_MANIFEST_INDEX_ENTRIES)
  const originalManifestBytes = integer('originalManifestBytes', 2, SKETCH_MANIFEST_SCAN_BYTES)
  const manifestBytes = integer('manifestBytes', 2, 64 * 1024)
  if (total === null || admitted === null || omitted === null || originalManifestBytes === null || manifestBytes === null ||
      admitted + omitted !== total || (total > 0 && admitted === 0)) return null
  const page = value.page === null ? null : integer('page', 0, SKETCH_MANIFEST_INDEX_ENTRIES)
  const pageSize = integer('pageSize', 1, SKETCH_MANIFEST_ADMITTED_COMMANDS)
  const pageCount = value.pageCount === null ? null : integer('pageCount', 1, SKETCH_MANIFEST_INDEX_ENTRIES)
  if (pageSize === null || admitted > pageSize ||
      (page === null) !== (value.page === null) ||
      (pageCount === null) !== (value.pageCount === null) ||
      (page === null) !== (pageCount === null)) return null
  if (page !== null && pageCount !== null) {
    const expectedPageCount = Math.max(1, Math.ceil(total / pageSize))
    if (pageCount !== expectedPageCount || page >= pageCount) return null
  }
  let admittedIdentifiers
  if (value.admittedIdentifiers !== undefined) {
    if (!Array.isArray(value.admittedIdentifiers) || value.admittedIdentifiers.length !== admitted) return null
    const seen = new Set()
    admittedIdentifiers = []
    for (const rawId of value.admittedIdentifiers) {
      const id = cleanText(rawId, '', 80)
      if (!id || id !== rawId || seen.has(id)) return null
      seen.add(id)
      admittedIdentifiers.push(id)
    }
  }
  let indexBytes
  if (value.indexBytes !== undefined) {
    indexBytes = integer('indexBytes', total > 0 ? 2 : 0, SKETCH_MANIFEST_INDEX_BYTES)
    if (indexBytes === null) return null
  }
  return {
    total,
    admitted,
    omitted,
    page,
    pageSize,
    pageCount,
    ...(admittedIdentifiers !== undefined ? { admittedIdentifiers } : {}),
    originalManifestBytes,
    manifestBytes,
    ...(indexBytes !== undefined ? { indexBytes } : {}),
  }
}
