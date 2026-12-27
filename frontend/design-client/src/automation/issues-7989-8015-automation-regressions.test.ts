import { afterEach, describe, expect, test, vi } from 'vitest'
import { emptySystem } from '../design-system'
import { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank, node, paint, uid, validateDocument, type DesignDocument } from '../model'
import { defaultShaderDefinition } from '../shader-model'
import { createSettingsPreference } from '../settings-preference'
import { shortcutPreference } from '../shortcut-preference'
import { setSketchNodeBinding } from '../sketch-node-bindings'
import type { DesktopAutomationRequest } from './bridge'
import { assetReference, checkDesign, contextEntries, getDesignContext } from './context'
import { createEditorDesignAutomation } from './index'
import { interactionExtensions } from './interactions'
import { captureRaster } from './raster'
import { createAutomationSettingsAdapter } from './settings-adapter'
import { collectDocumentShaders } from './shaders'
import { AutomationError } from './types'
import { createWorkspaceAutomationRenderer } from './workspace-bridge'

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.()
  vi.restoreAllMocks()
})

function runInteraction(name: string, d: DesignDocument, p: Record<string, unknown> = {}) {
  const ext = interactionExtensions.find(item => item.name === name)
  if (!ext) throw new Error(`Missing extension ${name}`)
  return ext.execute(d, p, { pageId: d.pages[0].id, selection: [], createdIds: [] })
}

describe('Issue #7989: shaders truncation/local styles, instanceOrigin guards, and atomic interactions', () => {
  test('shader.list sets truncated=true past 256 shaders, shader.get resolves >256th shader, and slash local styles are kept', async () => {
    const doc = blank('Shaders 7989')
    doc.schemaVersion = 44
    doc.designSystem = emptySystem()

    for (let i = 1; i <= 260; i += 1) {
      const rect = node('rectangle', i, 0, 10, 10)
      rect.name = `S${i}`
      const sh = defaultShaderDefinition(`sh-${String(i).padStart(3, '0')}`, `Shader ${i}`)
      const fill = paint('#3b82f6', 'shader')
      fill.shader = sh
      rect.fills = [fill]
      doc.nodes[rect.id] = rect
      doc.pages[0].children.push(rect.id)
    }

    // Local shared style with '/' in its ID must NOT be skipped.
    const brandFill = paint('#ec4899', 'shader')
    brandFill.shader = defaultShaderDefinition('brand-hero-shader', 'Brand Hero Shader')
    const remoteFill = paint('#10b981', 'shader')
    remoteFill.shader = defaultShaderDefinition('ext-remote-shader', 'External Remote Shader')
    doc.designSystem.styles['brand/hero-shader'] = { kind: 'paint', name: 'Brand/Hero', value: [brandFill] }
    doc.designSystem.styles['lib1/remote-shader'] = { kind: 'paint', name: 'Lib/Remote', value: [remoteFill] }
    doc.designSystem.libraries = {
      lib1: { name: 'ExtLib', version: 1, digest: 'd', componentIds: [], nodeMap: {} },
    }

    validateDocument(doc)
    const editor = new Editor(doc)
    cleanups.push(() => editor.dispose())
    const api = createEditorDesignAutomation(editor)
    cleanups.push(() => api.dispose())

    const collected = collectDocumentShaders(editor.state.doc)
    expect(collected.some(entry => entry.shader.id === 'brand-hero-shader')).toBe(true)
    expect(collected.some(entry => entry.shader.id === 'ext-remote-shader')).toBe(false)
    expect(collected.length).toBe(261)

    const listed = await api.execute({ method: 'shader.list', params: {} })
    expect(listed.ok).toBe(true)
    if (!listed.ok) throw new Error('expected ok')
    const listResult = listed.result as { shaders: Array<{ id: string }>; truncated: boolean }
    expect(listResult.shaders).toHaveLength(256)
    expect(listResult.truncated).toBe(true)

    const got257 = await api.execute({ method: 'shader.get', params: { id: 'sh-257' } })
    expect(got257.ok).toBe(true)
    const gotBrand = await api.execute({ method: 'shader.get', params: { id: 'brand-hero-shader' } })
    expect(gotBrand.ok).toBe(true)
    const gotRemote = await api.execute({ method: 'shader.get', params: { id: 'ext-remote-shader' } })
    expect(gotRemote.ok).toBe(false)
    if (!gotRemote.ok) expect(gotRemote.error.code).toBe('not_found')
  })

  test('node.patch protects instanceOrigin structure/geometry, enforces layerStyle/stringValue locks, and rejects lone surrogates', () => {
    const doc = blank('Instance Patch 7989')
    const master = node('frame', 0, 0, 160, 120)
    master.name = 'CardMaster'
    master.component = { variants: {}, properties: {} }
    const childRect = node('rectangle', 10, 10, 80, 40)
    childRect.name = 'CardBody'
    childRect.componentKey = 'card-body'
    const childText = node('text', 10, 60, 100, 24)
    childText.name = 'CardTitle'
    childText.componentKey = 'card-title'
    childText.text = 'Title'
    master.children = [childRect.id, childText.id]

    const inst = node('frame', 200, 0, 160, 120)
    inst.name = 'CardInst'
    inst.instance = { componentId: master.id, overrides: {}, propertyValues: {} }

    const freeRect = node('rectangle', 0, 200, 60, 60)
    freeRect.name = 'FreeRect'

    // Disable layerStyle on childRect and stringValue on childText via Sketch overrideProperties metadata.
    setSketchNodeBinding(doc, master, 'sketchOverrideProperties', JSON.stringify([
      { overrideName: `${childRect.id}_layerStyle`, canOverride: false },
      { overrideName: `${childText.id}_stringValue`, canOverride: false },
    ]))

    for (const item of [master, childRect, childText, inst, freeRect]) doc.nodes[item.id] = item
    doc.pages[0].children.push(master.id, inst.id, freeRect.id)
    doc.schemaVersion = 4

    const editor = new Editor(doc)
    cleanups.push(() => editor.dispose())
    const api = createEditorDesignAutomation(editor)
    cleanups.push(() => api.dispose())
    const call = (method: string, params: Record<string, unknown>) => api.execute({
      method,
      params,
      documentId: editor.state.doc.id,
      session: editor.sessionGeneration,
      expectedRevision: editor.state.version,
    })

    const [genRectId, genTextId] = editor.state.doc.nodes[inst.id].children
    expect(editor.state.doc.nodes[genRectId].instanceOrigin).toBeTruthy()

    // Structural/geometry fields are rejected with instance_structure.
    for (const patch of [
      { width: 999 },
      { height: 500 },
      { clip: true },
      { transform: { x: 42 } },
      { layout: { gap: 12 } },
    ]) {
      const res = call('node.patch', { ids: [genRectId], patch })
      expect(res).toMatchObject({ ok: false, error: { code: 'instance_structure' } })
    }
    expect(editor.state.doc.nodes[genRectId].width).toBe(80)
    expect(editor.state.doc.nodes[genRectId].clip).toBe(false)

    // Disabled layerStyle / stringValue override locks are enforced on node.patch.
    expect(call('node.patch', { ids: [genRectId], patch: { opacity: 0.5 } })).toMatchObject({
      ok: false,
      error: { code: 'override_disabled' },
    })
    expect(call('node.patch', { ids: [genTextId], patch: { fontSize: 36 } })).toMatchObject({
      ok: false,
      error: { code: 'override_disabled' },
    })

    // Lone UTF-16 surrogate in node.patch name is rejected upfront.
    expect(call('node.patch', { ids: [freeRect.id], patch: { name: 'Broken\uD800Name' } })).toMatchObject({
      ok: false,
      error: { code: 'invalid_params' },
    })
    expect(editor.state.doc.nodes[freeRect.id].name).toBe('FreeRect')
  })

  test('animation.update enforces layer locks and atomicity; review.edit is atomic; str() rejects control chars and surrogates', () => {
    const doc = blank('Interactions 7989')
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.name = 'Box'
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)

    // str() rejects NUL / control chars and lone UTF-16 surrogates.
    expect(() => runInteraction('animation.create', doc, { pageId: doc.pages[0].id, nodeIds: [rect.id], name: 'Clip\u0000Bad' })).toThrow()
    expect(() => runInteraction('animation.create', doc, { pageId: doc.pages[0].id, nodeIds: [rect.id], name: 'Clip\uD800Bad' })).toThrow()
    expect(() => runInteraction('review.create', doc, { pageId: doc.pages[0].id, x: 0, y: 0, text: 'Note\u0000' })).toThrow()
    expect(() => runInteraction('review.create', doc, { pageId: doc.pages[0].id, x: 0, y: 0, text: 'Note\uD800' })).toThrow()

    runInteraction('animation.create', doc, { pageId: doc.pages[0].id, nodeIds: [rect.id], name: 'OriginalClip' })
    const clipId = doc.animations?.[0]?.id
    expect(clipId).toBeTruthy()

    // Atomic animation.update: invalid repeat leaves name and durationMs untouched.
    const originalDuration = doc.animations?.[0]?.durationMs
    expect(() =>
      runInteraction('animation.update', doc, {
        id: clipId,
        name: 'MutatedBeforeThrow',
        durationMs: 2500,
        repeat: 'INVALID_REPEAT',
      }),
    ).toThrow(/Invalid repeat/)
    expect(doc.animations?.[0]?.name).toBe('OriginalClip')
    expect(doc.animations?.[0]?.durationMs).toBe(originalDuration)

    // Locked layer blocks animation.update just like animation.delete.
    rect.locked = true
    expect(() =>
      runInteraction('animation.update', doc, { id: clipId, name: 'ShouldBlock' }),
    ).toThrow(expect.objectContaining({ code: 'locked_node' }))
    expect(doc.animations?.[0]?.name).toBe('OriginalClip')
    rect.locked = false

    // Atomic review.edit: invalid text without messageId leaves kind unchanged.
    runInteraction('review.create', doc, { pageId: doc.pages[0].id, nodeId: rect.id, x: 10, y: 10, text: 'Hello' })
    const reviewId = doc.reviews?.[0]?.id
    expect(reviewId).toBeTruthy()
    expect(() =>
      runInteraction('review.edit', doc, { id: reviewId, kind: 'annotation', text: 'illegal-without-messageId' }),
    ).toThrow(/Supply messageId/)
    expect(doc.reviews?.[0]?.kind).toBe('comment')

    // Atomic review.edit: invalid category leaves kind unchanged.
    expect(() =>
      runInteraction('review.edit', doc, { id: reviewId, kind: 'annotation', category: 'bogus-category' }),
    ).toThrow(/Invalid review category/)
    expect(doc.reviews?.[0]?.kind).toBe('comment')
  })
})

describe('Issue #8015: settings-adapter persistence & atomicity, context/raster protection, and workspace-bridge cancellation', () => {
  test('settings-adapter accurately reports session-only keyboard persistence and rolls back on post-write abort', () => {
    const values = new Map<string, string>()
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value) },
    }
    const editor = new Editor(blank('Settings 8015'))
    const canvas = createSettingsPreference(() => storage)
    cleanups.push(() => editor.dispose())

    // Simulate interfacePreference reporting session-only (both boolean false and string 'session-only').
    const persistenceSpy = vi.spyOn(interfacePreference, 'getPersistenceSnapshot').mockReturnValue(false)
    shortcutPreference.setMode('follow-layout')
    cleanups.push(() => shortcutPreference.setMode('follow-layout'))

    const adapter = createAutomationSettingsAdapter(editor, { canvas, storage: () => storage })
    cleanups.push(() => adapter.dispose())
    const initial = adapter.get()
    expect(initial.persistenceByGroup.keyboard).toBe('session-only')
    expect(initial.persistence).toBe('session-only')

    persistenceSpy.mockReturnValue('session-only' as unknown as boolean)
    expect(adapter.get().persistenceByGroup.keyboard).toBe('session-only')
    persistenceSpy.mockReturnValue(true)
    expect(adapter.get().persistenceByGroup.keyboard).toBe('available')

    // If signal aborts synchronously during update, no partial mutations or receipts remain.
    const abortController = new AbortController()
    const stopListener = editor.subscribe(() => {
      if (editor.state.snap === false && !abortController.signal.aborted) {
        abortController.abort(Object.assign(new Error('Aborted mid-update'), { code: 'CANCELLED' }))
      }
    })
    cleanups.push(stopListener)

    const guard = { documentId: editor.state.doc.id, session: editor.sessionGeneration, expectedRevision: editor.state.version }
    expect(() =>
      adapter.update(
        { patch: { snap: false, scrollWheelZoom: true }, expectedSettingsRevision: initial.settingsRevision, mutationId: 'mid-abort' },
        guard,
        abortController.signal,
      ),
    ).toThrow(expect.objectContaining({ code: 'CANCELLED' }))
    stopListener()

    // State was rolled back and mutationId was NOT cached as a receipt.
    expect(editor.state.snap).toBe(true)
    expect(editor.state.scrollWheelZoom).toBe(false)
    expect(adapter.get().settingsRevision).toBe(initial.settingsRevision)

    const retry = adapter.update(
      { patch: { snap: false }, expectedSettingsRevision: initial.settingsRevision, mutationId: 'mid-abort' },
      guard,
      new AbortController().signal,
    )
    expect(retry.values.snap).toBe(false)
  })

  test('context.ts blocks internalOnly and doc.internalPages, survives null variable values, and rejects blank base64 data URIs', () => {
    const doc = blank('Context 8015')
    const normalRect = node('rectangle', 0, 0, 50, 50)
    normalRect.name = 'NormalRect'
    normalRect.bindings = { opacity: 'v-null' }

    const internalOnlyPage = Object.assign(
      { id: uid(), name: 'PrivateInternalOnly', children: [] as string[], background: '#ffffff' },
      { internalOnly: true },
    )
    const secretNode1 = node('text', 0, 0, 100, 20)
    secretNode1.text = 'SECRET_INTERNAL_ONLY'
    internalOnlyPage.children.push(secretNode1.id)

    const docInternalPage = { id: uid(), name: 'PrivateDocInternal', children: [] as string[], background: '#ffffff' }
    const secretNode2 = node('text', 0, 0, 100, 20)
    secretNode2.text = 'SECRET_DOC_INTERNAL'
    docInternalPage.children.push(secretNode2.id)

    for (const item of [normalRect, secretNode1, secretNode2]) doc.nodes[item.id] = item
    doc.pages[0].children.push(normalRect.id)
    doc.pages.unshift(internalOnlyPage)
    doc.pages.push(docInternalPage)
    doc.schemaVersion = 4
    ;(doc as DesignDocument & { internalPages?: string[] }).internalPages = [docInternalPage.id]
    doc.designSystem = {
      ...emptySystem(),
      collections: { col1: { name: 'Tokens', modes: ['Light'], defaultMode: 'Light' } },
      activeModes: { col1: 'Light' },
      variables: {
        'v-null': {
          name: 'NullableVar',
          collection: 'col1',
          kind: 'number',
          values: { Light: null as unknown as number },
        },
      },
    }

    // Default contextEntries skips internalOnly page[0] and selects normal user page.
    const selected = contextEntries(doc)
    expect(selected.page.id).not.toBe(internalOnlyPage.id)
    expect(selected.page.id).not.toBe(docInternalPage.id)

    // Explicit inspection of internalOnly or doc.internalPages fails closed with protected_page.
    expect(() => contextEntries(doc, { pageId: internalOnlyPage.id })).toThrow(AutomationError)
    expect(() => getDesignContext(doc, { pageId: internalOnlyPage.id })).toThrow(expect.objectContaining({ code: 'protected_page' }))
    expect(() => getDesignContext(doc, { pageId: docInternalPage.id })).toThrow(expect.objectContaining({ code: 'protected_page' }))
    expect(() => checkDesign(doc, { pageId: internalOnlyPage.id })).toThrow(expect.objectContaining({ code: 'protected_page' }))

    // tokenContext does not crash on null variable mode value.
    const ctx = getDesignContext(doc)
    expect(ctx.tokens.variables).toHaveLength(1)
    expect(JSON.stringify(ctx)).not.toContain('SECRET_INTERNAL_ONLY')
    expect(JSON.stringify(ctx)).not.toContain('SECRET_DOC_INTERNAL')

    // assetReference rejects whitespace-only or invalid base64 payloads.
    expect(assetReference('data:image/png;base64,   ', 'n1', 'p1').source).toBe('unsafe')
    expect(assetReference('data:image/png;base64,====', 'n1', 'p1').source).toBe('unsafe')
    expect(assetReference('data:image/png;base64,iVBORw0KGgo=', 'n1', 'p1').source).toBe('embedded')
  })

  test('captureRaster skips leading internalOnly/library page when pageId is omitted, and fails closed if all pages are protected', async () => {
    const doc = blank('Raster Default Page 8015')
    const userRect = node('rectangle', 0, 0, 40, 40)
    doc.nodes[userRect.id] = userRect
    doc.pages[0].children.push(userRect.id)

    const internalPage = Object.assign(
      { id: uid(), name: 'InternalFirst', children: [] as string[], background: '#ffffff' },
      { internalOnly: true },
    )
    const internalRect = node('rectangle', 0, 0, 20, 20)
    doc.nodes[internalRect.id] = internalRect
    internalPage.children.push(internalRect.id)
    doc.pages.unshift(internalPage)

    // Should NOT fail with protected_page; selects pages[1] and reaches Worker check (renderer_unavailable in Node).
    await expect(
      captureRaster(doc, {}, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'renderer_unavailable' })

    // Explicit protected page still fails closed with protected_page.
    await expect(
      captureRaster(doc, { pageId: internalPage.id }, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'protected_page' })

    // Document with ONLY protected pages fails closed with protected_page.
    const onlyProtected = structuredClone(doc)
    onlyProtected.pages = [internalPage]
    await expect(
      captureRaster(onlyProtected, {}, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'protected_page' })
  })

  test('workspace-bridge checks cancellation and deadline before returning workspace.open and workspace.restore results', async () => {
    const editor = new Editor(blank('Workspace Cancel 8015'))
    cleanups.push(() => editor.dispose())
    const state = { storageRevision: 1, dirty: false, busy: false }

    const target = blank('Opened Target')
    const abortController = new AbortController()
    const renderer = createWorkspaceAutomationRenderer(editor, {
      inspect: () => state,
      execute: async () => {
        editor.load(target)
        abortController.abort(Object.assign(new Error('Cancelled during open'), { code: 'CANCELLED' }))
        return { id: target.id, name: target.name, revision: 2 }
      },
    })

    const openPayload: DesktopAutomationRequest = {
      requestId: 'req-open',
      kind: 'host',
      scope: 'read',
      sessionId: 'sess-1',
      documentId: editor.state.doc.id,
      session: editor.sessionGeneration,
      deadline: Date.now() + 10_000,
      request: {
        method: 'workspace.open',
        documentId: editor.state.doc.id,
        session: editor.sessionGeneration,
        expectedRevision: editor.state.version,
      },
      hostOperation: { method: 'workspace.open', params: { id: target.id } },
    }
    await expect(renderer.execute(openPayload, abortController.signal)).rejects.toMatchObject({ code: 'CANCELLED' })

    // Also test deadline expiry during workspace.restore.
    const editor2 = new Editor(blank('Workspace Timeout 8015'))
    cleanups.push(() => editor2.dispose())
    const docId = editor2.state.doc.id
    let currentTime = 1_000
    vi.spyOn(Date, 'now').mockImplementation(() => currentTime)
    const renderer2 = createWorkspaceAutomationRenderer(editor2, {
      inspect: () => state,
      execute: async () => {
        editor2.load({ ...blank('Restored'), id: docId })
        currentTime = 20_000
        return { id: docId, name: 'Restored', revision: 3 }
      },
    })
    const restorePayload: DesktopAutomationRequest = {
      requestId: 'req-restore',
      kind: 'host',
      scope: 'read',
      sessionId: 'sess-2',
      documentId: docId,
      session: editor2.sessionGeneration,
      deadline: 5_000,
      request: {
        method: 'workspace.restore',
        documentId: docId,
        session: editor2.sessionGeneration,
        expectedRevision: editor2.state.version,
      },
      hostOperation: {
        method: 'workspace.restore',
        params: { id: docId, revision: 1, expectedStorageRevision: 1, mutationId: 'restore-timeout' },
      },
    }
    await expect(renderer2.execute(restorePayload, new AbortController().signal)).rejects.toMatchObject({ code: 'TIMEOUT' })
  })
})
