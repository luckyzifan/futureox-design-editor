import { afterEach, describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { createClip } from '../../animation'
import { readDevMeasures, writeDevMeasures } from '../../dev-measures'
import { Editor } from '../../engine'
import { validate_document_json } from '../../generated/design-kernel/design_kernel'
import { multiply } from '../../geometry'
import { MAX_GRADIENT_STOPS, blank, node, paint, uid, validateDocument, type DesignDocument, type Matrix } from '../../model'
import { readSketchNodeBinding, setSketchNodeBinding } from '../../sketch-node-bindings'
import { mapFills } from './figma-paints'
import { openPlugin, parsePluginManifest, pluginBundleFromZip, type PluginBundle } from './index'
import { createCommandCompiler } from './session-compiler'
import { sketchNativeGeometryExtension } from './sketch-native-geometry'
import { buildSketchPluginBundle } from './sketch-plugin'

const editors: Editor[] = []

function makeEditor(doc?: DesignDocument) {
  const ed = new Editor(doc ?? blank('Rich Host Regression'))
  editors.push(ed)
  return ed
}

function makeFigmaBundle(name: string, main: string, extraManifest: Record<string, unknown> = {}): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name,
      id: `local.test.${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
      ...extraManifest,
    }),
    main,
    ui: null,
  }
}

function makeSketchBundle(
  manifest: Record<string, unknown>,
  scripts: Record<string, string>,
  resources: Record<string, string> = {},
) {
  const entries: Record<string, Uint8Array> = {
    'Test.sketchplugin/Contents/Sketch/manifest.json': strToU8(JSON.stringify(manifest)),
  }
  for (const [name, content] of Object.entries(scripts)) {
    entries[`Test.sketchplugin/Contents/Sketch/${name}`] = strToU8(content)
  }
  for (const [name, content] of Object.entries(resources)) {
    entries[`Test.sketchplugin/Contents/Resources/${name}`] = strToU8(content)
  }
  return pluginBundleFromZip(zipSync(entries))
}

function runNativeGeom(doc: DesignDocument, params: Record<string, unknown>) {
  return sketchNativeGeometryExtension.execute(doc, params, {
    pageId: doc.pages[0].id,
    selection: [],
    createdIds: [],
  })
}

afterEach(() => {
  for (const ed of editors.splice(0)) ed.dispose()
})

describe('#7618 Sketch native geometry guards, cleanup, and transform fidelity', () => {
  it('keeps self-replacement attached and enforces locks across replaceInPlace, markBitmap, moveTransformsToChildren, and resizeFrame', () => {
    const doc = blank('Self replace & locks')
    const r1 = node('rectangle', 10, 20, 40, 30)
    const lockedReplacement = node('rectangle', 60, 20, 40, 30)
    lockedReplacement.locked = true
    const lockedBitmapTarget = node('rectangle', 120, 20, 40, 30)
    lockedBitmapTarget.locked = true
    const groupForMove = node('group', 10, 20, 100, 100)
    groupForMove.transform = [-1, 0, 0, -1, 100, 100]
    const unlockedChildA = node('rectangle', 5, 5, 20, 20)
    const lockedChildA = node('rectangle', 30, 5, 20, 20)
    lockedChildA.locked = true
    groupForMove.children = [unlockedChildA.id, lockedChildA.id]

    const groupForResize = node('group', 200, 20, 100, 100)
    const unlockedChildB = node('rectangle', 5, 5, 20, 20)
    const lockedChildB = node('rectangle', 30, 5, 20, 20)
    lockedChildB.locked = true
    groupForResize.children = [unlockedChildB.id, lockedChildB.id]

    for (const item of [
      r1,
      lockedReplacement,
      lockedBitmapTarget,
      groupForMove,
      unlockedChildA,
      lockedChildA,
      groupForResize,
      unlockedChildB,
      lockedChildB,
    ]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [r1.id, lockedReplacement.id, lockedBitmapTarget.id, groupForMove.id, groupForResize.id]

    // 1. Self replace must be a no-op and leave node attached in page.children.
    const selfRes = runNativeGeom(doc, { action: 'replaceInPlace', originalId: r1.id, replacementId: r1.id })
    expect(selfRes).toEqual({ id: r1.id })
    expect(doc.nodes[r1.id]).toBeDefined()
    expect(doc.pages[0].children).toContain(r1.id)

    // 2a. replaceInPlace must reject locked replacementId without deleting it.
    expect(() => runNativeGeom(doc, {
      action: 'replaceInPlace',
      originalId: r1.id,
      replacementId: lockedReplacement.id,
    })).toThrow(/locked/)
    expect(doc.nodes[lockedReplacement.id]).toBeDefined()
    expect(doc.pages[0].children).toContain(lockedReplacement.id)

    // 2b. markBitmap must reject locked rectangle and leave metadata untouched.
    expect(() => runNativeGeom(doc, { action: 'markBitmap', id: lockedBitmapTarget.id })).toThrow(/locked/)
    expect(readSketchNodeBinding(doc, lockedBitmapTarget, 'sketchSourceBitmap')).toBeUndefined()

    // 2c. moveTransformsToChildren must reject locked child atomically.
    const beforeMoveGroup = [...groupForMove.transform]
    const beforeMoveUnlocked = [...unlockedChildA.transform]
    const beforeMoveLocked = [...lockedChildA.transform]
    expect(() => runNativeGeom(doc, { action: 'moveTransformsToChildren', id: groupForMove.id })).toThrow(/locked/)
    expect(groupForMove.transform).toEqual(beforeMoveGroup)
    expect(unlockedChildA.transform).toEqual(beforeMoveUnlocked)
    expect(lockedChildA.transform).toEqual(beforeMoveLocked)

    // 2d. resizeFrame must reject locked child inside unlocked group atomically.
    expect(() => runNativeGeom(doc, { action: 'resizeFrame', id: groupForResize.id, width: 200, height: 100 })).toThrow(/locked/)
    expect(groupForResize.width).toBe(100)
    expect(unlockedChildB.width).toBe(20)
    expect(lockedChildB.width).toBe(20)

    // Negative controls: unlocked operations still succeed.
    runNativeGeom(doc, { action: 'markBitmap', id: r1.id })
    expect(readSketchNodeBinding(doc, r1, 'sketchSourceBitmap')).toBe('true')
    expect(() => runNativeGeom(doc, { action: 'setRotation', id: lockedBitmapTarget.id, degrees: 30 })).toThrow(/locked/)
  })

  it('blocks writes on external library pages and instanceOrigin internal nodes', () => {
    const doc = blank('Protected guards')
    const libPageId = uid()
    const libRect = node('rectangle', 10, 10, 50, 50)
    const libFrame = node('frame', 80, 10, 100, 100)
    doc.nodes[libRect.id] = libRect
    doc.nodes[libFrame.id] = libFrame
    doc.pages.push({
      id: libPageId,
      name: 'External Library',
      background: '#eeeff3',
      children: [libRect.id, libFrame.id],
    })
    doc.designSystem = {
      ...(doc.designSystem ?? { styles: {}, collections: {}, variables: {}, activeModes: {} }),
      libraries: {
        'ext-lib-1': {
          name: 'Ext Lib',
          version: 1,
          digest: 'ext-lib-1-digest',
          pageId: libPageId,
          componentIds: [],
          nodeMap: {},
        },
      },
    }

    const master = node('frame', 0, 0, 80, 80)
    master.component = { variants: {}, properties: {} }
    const inst = node('frame', 100, 0, 80, 80)
    inst.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
    const instChild = node('rectangle', 10, 10, 30, 30)
    instChild.instanceOrigin = { owner: inst.id, key: 'child-1', source: master.id }
    inst.children = [instChild.id]
    for (const item of [master, inst, instChild]) doc.nodes[item.id] = item
    doc.pages[0].children = [master.id, inst.id]

    for (const params of [
      { action: 'removeLayer', id: libRect.id },
      { action: 'markBitmap', id: libRect.id },
      { action: 'setRotation', id: libRect.id, degrees: 45 },
      { action: 'setFrameOrigin', id: libRect.id, x: 5, y: 5 },
      { action: 'resizeFrame', id: libRect.id, width: 90, height: 90 },
      { action: 'cloneForFlatten', id: libRect.id },
      { action: 'flattenGeometry', id: libRect.id },
      { action: 'setResizesContent', id: libFrame.id, value: true },
    ]) {
      expect(() => runNativeGeom(doc, params)).toThrow(/protected|read-only|library/i)
    }
    expect(doc.nodes[libRect.id]).toBeDefined()

    for (const params of [
      { action: 'removeLayer', id: instChild.id },
      { action: 'markBitmap', id: instChild.id },
      { action: 'setRotation', id: instChild.id, degrees: 15 },
      { action: 'setFrameOrigin', id: instChild.id, x: 0, y: 0 },
      { action: 'resizeFrame', id: instChild.id, width: 60, height: 60 },
      { action: 'resizeFrame', id: inst.id, width: 160, height: 160 },
      { action: 'moveTransformsToChildren', id: inst.id },
    ]) {
      expect(() => runNativeGeom(doc, params)).toThrow(/instance/i)
    }
    expect(doc.nodes[instChild.id]).toBeDefined()
  })

  it('prunes prototype, devMeasures, pattern source, animations, slices, slots, connectors, reviews, and metadata on removeLayer and replaceInPlace', () => {
    const doc = blank('Cleanup pipeline')
    doc.schemaVersion = 37
    const target = node('rectangle', 10, 20, 60, 40)
    const keep = node('rectangle', 100, 20, 60, 40)
    const patternConsumer = node('rectangle', 200, 20, 60, 40)
    const pat = paint('#336699', 'pattern')
    pat.sourceNodeId = target.id
    patternConsumer.fills = [pat]

    const connector = node('vector', 0, 0, 100, 2)
    connector.connector = {
      from: { point: { x: 10, y: 20 }, nodeId: target.id, anchor: { x: 0.5, y: 0.5 } },
      to: { point: { x: 100, y: 20 }, nodeId: keep.id, anchor: { x: 0, y: 0.5 } },
      style: 'straight',
    }
    const slice = node('slice', 0, 0, 200, 200)
    const hostComp = node('frame', 300, 0, 120, 120)
    const masterSlot = node('frame', 0, 0, 100, 100)
    masterSlot.componentKey = 'slot-frame-key'
    hostComp.children = [masterSlot.id]
    hostComp.component = {
      variants: {},
      properties: {},
      slots: { s1: { name: 'Slot', targetKey: 'slot-frame-key' } },
    }
    const slotInst = node('frame', 500, 0, 120, 120)
    const instSlotFrame = node('frame', 0, 0, 100, 100)
    instSlotFrame.instanceOrigin = { owner: slotInst.id, key: 'slot-frame-key', source: masterSlot.id }
    instSlotFrame.children = [target.id]
    slotInst.children = [instSlotFrame.id]
    slotInst.instance = {
      componentId: hostComp.id,
      overrides: {},
      propertyValues: {},
      slotContents: { s1: [target.id] },
    }

    for (const item of [target, keep, patternConsumer, connector, slice, hostComp, masterSlot, slotInst, instSlotFrame]) doc.nodes[item.id] = item
    doc.pages[0].children = [keep.id, patternConsumer.id, connector.id, slice.id, hostComp.id, slotInst.id]
    setSketchNodeBinding(doc, target, 'sketchSourceBitmap', 'true')
    setSketchNodeBinding(doc, slice, 'sketchExportIncludedLayerIds', JSON.stringify([target.id, keep.id]))

    doc.prototype = {
      flows: [{ id: 'f1', name: 'Flow 1', startNode: target.id }],
      interactions: {
        [target.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: keep.id }] }],
        [keep.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: target.id }] }],
      },
    }
    writeDevMeasures(doc, [
      { id: 'm-orphan', pageId: uid(), from: { x: 0, y: 0 }, to: { x: 40, y: 0 } },
      { id: 'm-valid', pageId: doc.pages[0].id, from: { x: 0, y: 0 }, to: { x: 40, y: 0 } },
    ])
    doc.animations = [createClip(doc, doc.pages[0].id, [target.id])]
    doc.reviews = [
      { id: 'rev-ann', pageId: doc.pages[0].id, nodeId: target.id, kind: 'annotation', position: { x: 5, y: 5 }, resolved: false, messages: [{ id: 'msg1', author: 'A', text: 'note', createdAt: 1 }] },
      { id: 'rev-cmt', pageId: doc.pages[0].id, nodeId: target.id, kind: 'comment', position: { x: 5, y: 5 }, resolved: false, messages: [{ id: 'msg2', author: 'A', text: 'hi', createdAt: 1 }] },
    ]

    runNativeGeom(doc, { action: 'removeLayer', id: target.id })

    expect(doc.nodes[target.id]).toBeUndefined()
    expect(doc.prototype?.flows ?? []).toEqual([])
    expect(doc.prototype?.interactions?.[target.id]).toBeUndefined()
    expect(doc.prototype?.interactions?.[keep.id]).toBeUndefined()
    expect(readDevMeasures(doc).map(m => m.id)).toEqual(['m-valid'])
    expect(patternConsumer.fills[0].kind).toBe('solid')
    expect(patternConsumer.fills[0].sourceNodeId).toBeUndefined()
    expect(doc.animations ?? []).toEqual([])
    expect((doc.designSystem?.sketchContainers?.nodeMetadata as Record<string, unknown> | undefined)?.[target.id]).toBeUndefined()
    expect(JSON.parse(readSketchNodeBinding(doc, slice, 'sketchExportIncludedLayerIds') ?? '[]')).toEqual([keep.id])
    expect(slotInst.instance?.slotContents).toBeUndefined()
    expect(connector.connector?.from.nodeId).toBeUndefined()
    expect(connector.connector?.from.anchor).toBeUndefined()
    expect(doc.reviews?.some(r => r.id === 'rev-ann')).toBe(false)
    const comment = doc.reviews?.find(r => r.id === 'rev-cmt')
    expect(comment?.nodeId).toBeUndefined()
    expect(comment?.position).toEqual({ x: 515, y: 25 })
    expect(() => validateDocument(doc)).not.toThrow()
    expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()

    // Also verify replaceInPlace prunes references to deleted replacementId.
    const rep = node('rectangle', 50, 50, 30, 30)
    doc.nodes[rep.id] = rep
    doc.pages[0].children.push(rep.id)
    writeDevMeasures(doc, [
      { id: 'm-orphan-2', pageId: uid(), from: { x: 0, y: 0 }, to: { x: 20, y: 0 } },
      { id: 'm-valid', pageId: doc.pages[0].id, from: { x: 0, y: 0 }, to: { x: 40, y: 0 } },
    ])
    const pat2 = paint('#112233', 'pattern')
    pat2.sourceNodeId = rep.id
    patternConsumer.fills = [pat2]
    runNativeGeom(doc, { action: 'replaceInPlace', originalId: keep.id, replacementId: rep.id })
    expect(doc.nodes[rep.id]).toBeUndefined()
    expect(readDevMeasures(doc).map(m => m.id)).toEqual(['m-valid'])
    expect(patternConsumer.fills[0].kind).toBe('solid')
    expect(() => validateDocument(doc)).not.toThrow()
    expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()
  })

  it('preserves flip and scale linear basis in moveTransformsToChildren', () => {
    const doc = blank('Flip & scale transfer')
    const grp = node('group', 0, 0, 100, 100)
    grp.transform = [-2, 0, 0, 2, 10, 20]
    const child = node('rectangle', 5, 5, 20, 30)
    grp.children = [child.id]
    doc.nodes[grp.id] = grp
    doc.nodes[child.id] = child
    doc.pages[0].children = [grp.id]

    const beforeCombined: Matrix = multiply(grp.transform, child.transform)
    const beforeDet = beforeCombined[0] * beforeCombined[3] - beforeCombined[1] * beforeCombined[2]
    expect(beforeDet).toBeCloseTo(-4, 9)

    runNativeGeom(doc, { action: 'moveTransformsToChildren', id: grp.id })

    expect(grp.transform).toEqual([1, 0, 0, 1, -140, 70])
    const afterCombined = multiply(grp.transform, child.transform)
    const afterDet = afterCombined[0] * afterCombined[3] - afterCombined[1] * afterCombined[2]
    expect(afterDet).toBeCloseTo(-4, 9)
    for (let i = 0; i < 6; i++) {
      expect(afterCombined[i]).toBeCloseTo(beforeCombined[i], 9)
    }
    expect(() => validateDocument(doc)).not.toThrow()
    expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()

    // Singular group transform fails closed.
    const singular = node('group', 0, 0, 50, 50)
    singular.transform = [0, 0, 0, 0, 10, 10]
    const c2 = node('rectangle', 0, 0, 10, 10)
    singular.children = [c2.id]
    doc.nodes[singular.id] = singular
    doc.nodes[c2.id] = c2
    doc.pages[0].children.push(singular.id)
    expect(() => runNativeGeom(doc, { action: 'moveTransformsToChildren', id: singular.id })).toThrow(/singular/i)
  })
})

describe('#7728 dispatchSketchUrl, bounded streaming fetch, and Sketch Cocoa panel bridge', () => {
  it('decodes query values, uses a null-prototype container, and rejects reserved keys and malformed percent-encoding', async () => {
    const ed = makeEditor()
    const bundle = await makeSketchBundle(
      {
        name: 'URL Dispatch Test',
        identifier: 'com.r64.urltest',
        version: '1.0.0',
        commands: [{
          name: 'Cmd',
          identifier: 'cmd',
          script: 'main.js',
          handlers: { run: 'onRun', actions: { HandleURL: 'onUrl' } },
        }],
      },
      {
        'main.js': `
          function onRun(context) {
            coscript.createFiber()
            const panel = NSPanel.alloc().initWithContentRect_styleMask_backing_defer({ x: 0, y: 0, width: 200, height: 120 }, 15, 2, false)
            const webview = WKWebView.alloc().initWithFrame_configuration({ x: 0, y: 0, width: 200, height: 120 }, WKWebViewConfiguration.alloc().init())
            panel.contentView().addSubview(webview)
            const url = context.plugin.urlForResourceNamed('panel.html')
            webview.loadFileURL_allowingReadAccessToURL(url, url)
          }
          function onUrl(context) {
            const q = context.actionContext.query
            figma.ui.postMessage({
              a: q.a,
              b: q.b,
              keys: Object.keys(q),
              nullProto: Object.getPrototypeOf(q) === null,
            })
          }
        `,
      },
      { 'panel.html': '<!doctype html><html><head><title>URL</title></head><body>ok</body></html>' },
    )
    const msgs: unknown[] = []
    const run = await openPlugin(ed, bundle, {
      command: 'cmd',
      onUi: () => {},
      onPostMessage: m => msgs.push(m),
    })
    try {
      await run.dispatchSketchUrl('sketch://plugin/com.r64.urltest/cmd?a=hello%20world&b=1%2B2%3D3')
      expect(msgs[0]).toEqual({
        a: 'hello world',
        b: '1+2=3',
        keys: ['a', 'b'],
        nullProto: true,
      })

      expect(() => run.dispatchSketchUrl('sketch://plugin/com.r64.urltest/cmd?a=ok&__proto__=polluted')).toThrow(/query is invalid/i)
      expect(() => run.dispatchSketchUrl('sketch://plugin/com.r64.urltest/cmd?constructor=bad')).toThrow(/query is invalid/i)
      expect(() => run.dispatchSketchUrl('sketch://plugin/com.r64.urltest/cmd?prototype=bad')).toThrow(/query is invalid/i)
      expect(() => run.dispatchSketchUrl('sketch://plugin/com.r64.urltest/cmd?a=%E0%A4%A')).toThrow(/query value is invalid/i)
    } finally {
      run.close()
    }
  })

  it('aborts streaming fetch as soon as host-narrowed fetchResponseBytes is exceeded', async () => {
    const ed = makeEditor()
    const originalFetch = globalThis.fetch
    let pulledBytes = 0
    let cancelled = false
    globalThis.fetch = (async () => {
      let emitted = 0
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (emitted >= 16) {
            controller.close()
            return
          }
          emitted += 1
          const chunk = new Uint8Array(256).fill(65)
          pulledBytes += chunk.byteLength
          controller.enqueue(chunk)
        },
        cancel() {
          cancelled = true
        },
      }, { highWaterMark: 0 })
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/plain' } })
    }) as typeof globalThis.fetch

    try {
      const run = await openPlugin(
        ed,
        makeFigmaBundle('Fetch Limit Probe', `
          (async function () {
            try {
              await fetch('https://example.com/big')
              figma.closePlugin('OK')
            } catch (error) {
              figma.closePlugin('ERR:' + error.message)
            }
          })()
        `, { networkAccess: { allowedDomains: ['https://example.com'] } }),
        { limits: { fetchResponseBytes: 512 } },
      )
      await new Promise(resolve => setTimeout(resolve, 40))
      expect(run.closeMessage).toContain('plugin_limit')
      expect(cancelled).toBe(true)
      expect(pulledBytes).toBeLessThan(4096)
      expect(pulledBytes).toBeLessThanOrEqual(768)
      run.close()
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('skips HTML comments when injecting head scripts, allows reload at MAX_PANELS=8, and recovers closePanel after windowShouldClose throws', async () => {
    const ed = makeEditor()
    const uis: Array<{ html: string; width: number; height: number; title: string; visible: boolean }> = []
    const bundle = await makeSketchBundle(
      {
        name: 'Cocoa Panel Regressions',
        identifier: 'com.r64.paneltest',
        version: '1.0.0',
        commands: [{ name: 'Run', identifier: 'run', script: 'main.js', handler: 'onRun' }],
      },
      {
        'main.js': `
          function openOne(url) {
            const p = NSPanel.alloc().initWithContentRect_styleMask_backing_defer({ x: 0, y: 0, width: 300, height: 200 }, 15, 2, false)
            const cfg = WKWebViewConfiguration.alloc().init()
            cfg.userContentController().addUserScript(WKUserScript.alloc().initWithSource_injectionTime_forMainFrameOnly('window.__userInjected=1;', 0, true))
            const w = WKWebView.alloc().initWithFrame_configuration({ x: 0, y: 0, width: 300, height: 200 }, cfg)
            p.contentView().addSubview(w)
            w.loadFileURL_allowingReadAccessToURL(url, url)
            return { p: p, w: w }
          }
          function onRun(context) {
            const url = context.plugin.urlForResourceNamed('panel.html')
            const opened = []
            for (let i = 0; i < 8; i++) opened.push(openOne(url))
            let reloadErr = null
            try { opened[0].w.reload() } catch (e) { reloadErr = String(e) }
            let ninthErr = null
            try { openOne(url) } catch (e) { ninthErr = String(e) }

            let firstCloseErr = null
            opened[0].p.setDelegate({
              'windowShouldClose:': function () { throw new Error('boom') },
            })
            try { opened[0].p.performClose() } catch (e) { firstCloseErr = String(e && e.message || e) }

            let willCloseFired = false
            opened[0].p.setDelegate({
              'windowShouldClose:': function () { return true },
              'windowWillClose:': function () { willCloseFired = true },
            })
            opened[0].p.performClose()

            // After closing panel 0, opening a replacement panel should now fit within the 8-panel cap.
            let reopenedAfterCloseErr = null
            try { openOne(url) } catch (e) { reopenedAfterCloseErr = String(e) }

            console.log(JSON.stringify({
              reloadErr: reloadErr,
              ninthErr: ninthErr,
              firstCloseErr: firstCloseErr,
              willCloseFired: willCloseFired,
              reopenedAfterCloseErr: reopenedAfterCloseErr,
            }))
          }
        `,
      },
      {
        'panel.html': '<!doctype html><!-- <head><script src="missing.js"></script><link rel="stylesheet" href="missing.css"> --><head><title>Real</title></head><body>Hi</body>',
      },
    )
    const run = await openPlugin(ed, bundle, {
      command: 'run',
      onUi: ui => uis.push(ui),
    })
    try {
      const result = JSON.parse(run.logs[0])
      expect(result.reloadErr).toBeNull()
      expect(result.ninthErr).toContain('plugin_limit')
      expect(result.firstCloseErr).toBe('boom')
      expect(result.willCloseFired).toBe(true)
      expect(result.reopenedAfterCloseErr).toBeNull()

      expect(uis.length).toBeGreaterThan(0)
      const firstHtml = uis[0].html
      expect(firstHtml.startsWith('<!doctype html><!-- <head><script src="missing.js"></script><link rel="stylesheet" href="missing.css"> --><head><script>')).toBe(true)
      expect(firstHtml).toContain('window.__userInjected=1;')
    } finally {
      run.close()
    }
  })
})

describe('#7752 QuickJS prelude web standards, storage/node lifecycle, and Sketch runtime shim', () => {
  it('fixes encodeInto, TextDecoder fatal/overlong UTF-8, crypto.getRandomValues, URL.port, AbortSignal, variable paint bounds, clientStorage sentinel, and ungroup/page.remove', async () => {
    const ed = makeEditor()
    const receivedMessages: unknown[] = []
    const bundle = makeFigmaBundle('Prelude Regressions', `
      (async function () {
        const enc = new TextEncoder()
        const encZero = enc.encodeInto('abc', new Uint8Array(0))
        const encPartial = enc.encodeInto('aé', new Uint8Array(2))
        const encFull = enc.encodeInto('aé', new Uint8Array(3))
        const encPairFit = enc.encodeInto('😀a', new Uint8Array(4))
        const encPairNoFit = enc.encodeInto('😀', new Uint8Array(3))

        const decFatal = new TextDecoder('utf-8', { fatal: true })
        const decLoose = new TextDecoder('utf-8')
        let fatalInvalidThrew = false
        try { decFatal.decode(new Uint8Array([0xff, 0xfe])) } catch (e) { fatalInvalidThrew = e instanceof TypeError }
        let fatalOverlongThrew = false
        try { decFatal.decode(new Uint8Array([0xc0, 0xaf])) } catch (e) { fatalOverlongThrew = e instanceof TypeError }
        let fatalSurrogateThrew = false
        try { decFatal.decode(new Uint8Array([0xed, 0xa0, 0x80])) } catch (e) { fatalSurrogateThrew = e instanceof TypeError }
        const looseOverlong = decLoose.decode(new Uint8Array([0xc0, 0xaf]))
        const validUtf8 = decFatal.decode(enc.encode('héllo 中 😀'))

        let float32Threw = ''
        try { crypto.getRandomValues(new Float32Array(4)) } catch (e) { float32Threw = e.name + ':' + e.message }
        let float64Threw = ''
        try { crypto.getRandomValues(new Float64Array(2)) } catch (e) { float64Threw = e.name + ':' + e.message }
        const okRand = crypto.getRandomValues(new Uint8Array(4))

        const u = new URL('https://example.com/')
        u.port = '99999'
        const portAfter99999 = u.port
        const hrefAfter99999 = u.href
        u.port = '65535'
        const portAfter65535 = u.port
        u.port = '65536'
        const portAfter65536 = u.port

        let bCalls = 0
        const sharedFn = Object.freeze(function () { bCalls += 1 })
        const acA = new AbortController()
        const acB = new AbortController()
        acA.signal.addEventListener('abort', sharedFn, { once: true })
        acB.signal.addEventListener('abort', sharedFn)
        acA.abort()
        acB.signal.dispatchEvent({ type: 'abort' })
        acB.signal.dispatchEvent({ type: 'abort' })
        const hasOnceProp = Object.prototype.hasOwnProperty.call(sharedFn, '__once')

        const col = figma.variables.createVariableCollection('C')
        const badFloat = figma.variables.createVariable('badOp', col.id, 'FLOAT')
        badFloat.setValueForMode(col.defaultModeId, 5.5)
        const okFloat = figma.variables.createVariable('okOp', col.id, 'FLOAT')
        okFloat.setValueForMode(col.defaultModeId, 0.4)
        const colorVar = figma.variables.createVariable('col', col.id, 'COLOR')
        colorVar.setValueForMode(col.defaultModeId, { r: 0.2, g: 0.4, b: 0.6, a: 1 })
        const solid = { type: 'SOLID', color: { r: 1, g: 0, b: 0 }, opacity: 1 }
        let outOfRangeOpacityThrew = false
        try { figma.variables.setBoundVariableForPaint(solid, 'opacity', badFloat) } catch (_e) { outOfRangeOpacityThrew = true }
        let wrongTypeOpacityThrew = false
        try { figma.variables.setBoundVariableForPaint(solid, 'opacity', colorVar) } catch (_e) { wrongTypeOpacityThrew = true }
        let wrongTypeColorThrew = false
        try { figma.variables.setBoundVariableForPaint(solid, 'color', okFloat) } catch (_e) { wrongTypeColorThrew = true }
        const boundOk = figma.variables.setBoundVariableForPaint(solid, 'opacity', okFloat)

        await figma.clientStorage.setAsync('badSentinel', { __futureox_u8__: 'not-base64!!!' })
        await figma.clientStorage.setAsync('goodSentinel', { __futureox_u8__: 'AAAA' })
        await figma.clientStorage.setAsync('escSentinel', { __futureox_u8_esc__: { __futureox_u8__: 'AAAA' } })
        await figma.clientStorage.setAsync('mixed', {
          bin: new Uint8Array([1, 2, 3]),
          nested: { __futureox_u8__: new Uint8Array([9, 8]) },
        })
        const gotBad = await figma.clientStorage.getAsync('badSentinel')
        const gotGood = await figma.clientStorage.getAsync('goodSentinel')
        const gotEsc = await figma.clientStorage.getAsync('escSentinel')
        const gotMixed = await figma.clientStorage.getAsync('mixed')
        figma.ui.postMessage({ __futureox_u8__: 'not-base64!!!' })
        figma.ui.postMessage({ __futureox_u8__: 'AAAA' })

        const r1 = figma.createRectangle()
        const r2 = figma.createRectangle()
        const grp = figma.group([r1, r2], figma.currentPage)
        figma.ungroup(grp)
        const grpRemoved = grp.removed
        const r1StillAlive = !r1.removed

        const p2 = figma.createPage()
        const frame = figma.createFrame()
        const child = figma.createRectangle()
        frame.appendChild(child)
        p2.appendChild(frame)
        const frameId = frame.id
        const childId = child.id
        p2.remove()
        const pageRemoved = p2.removed
        const frameRemoved = frame.removed
        const childRemoved = child.removed
        const frameById = figma.getNodeById(frameId)
        const childById = figma.getNodeById(childId)

        figma.ui.postMessage({ kind: 'result', data: {
          encZero, encPartial, encFull, encPairFit, encPairNoFit,
          fatalInvalidThrew, fatalOverlongThrew, fatalSurrogateThrew, looseOverlong, validUtf8,
          float32Threw, float64Threw, okRandLen: okRand.length,
          portAfter99999, hrefAfter99999, portAfter65535, portAfter65536,
          bCalls, hasOnceProp,
          outOfRangeOpacityThrew, wrongTypeOpacityThrew, wrongTypeColorThrew, boundOkOpacity: boundOk.opacity,
          gotBad, gotGoodIsU8: gotGood instanceof Uint8Array, gotGood, gotEsc,
          mixedBin: Array.from(gotMixed.bin),
          mixedNestedIsU8: gotMixed.nested.__futureox_u8__ instanceof Uint8Array,
          mixedNestedBytes: Array.from(gotMixed.nested.__futureox_u8__),
          grpRemoved, r1StillAlive,
          pageRemoved, frameRemoved, childRemoved,
          frameByIdNull: frameById === null, childByIdNull: childById === null,
        } })
        figma.closePlugin('done')
      })()
    `)
    const run = await openPlugin(ed, bundle, {
      onPostMessage: msg => receivedMessages.push(msg),
    })
    try {
      await new Promise(resolve => setTimeout(resolve, 50))
      const resultMsg = receivedMessages.find(
        (m): m is { kind: string; data: Record<string, unknown> } =>
          Boolean(m && typeof m === 'object' && (m as { kind?: unknown }).kind === 'result'),
      )
      expect(resultMsg).toBeDefined()
      const out = resultMsg?.data as Record<string, unknown>
      expect(out.encZero).toEqual({ read: 0, written: 0 })
      expect(out.encPartial).toEqual({ read: 1, written: 1 })
      expect(out.encFull).toEqual({ read: 2, written: 3 })
      expect(out.encPairFit).toEqual({ read: 2, written: 4 })
      expect(out.encPairNoFit).toEqual({ read: 0, written: 0 })
      expect(out.fatalInvalidThrew).toBe(true)
      expect(out.fatalOverlongThrew).toBe(true)
      expect(out.fatalSurrogateThrew).toBe(true)
      expect(out.looseOverlong).toBe('\ufffd\ufffd')
      expect(out.validUtf8).toBe('héllo 中 😀')
      expect(out.float32Threw).toContain('TypeMismatchError')
      expect(out.float64Threw).toContain('TypeMismatchError')
      expect(out.okRandLen).toBe(4)
      expect(out.portAfter99999).toBe('')
      expect(out.hrefAfter99999).toBe('https://example.com/')
      expect(out.portAfter65535).toBe('65535')
      expect(out.portAfter65536).toBe('65535')
      expect(out.bCalls).toBe(3)
      expect(out.hasOnceProp).toBe(false)
      expect(out.outOfRangeOpacityThrew).toBe(true)
      expect(out.wrongTypeOpacityThrew).toBe(true)
      expect(out.wrongTypeColorThrew).toBe(true)
      expect(out.boundOkOpacity).toBe(0.4)
      expect(out.gotBad).toEqual({ __futureox_u8__: 'not-base64!!!' })
      expect(out.gotGoodIsU8).toBe(false)
      expect(out.gotGood).toEqual({ __futureox_u8__: 'AAAA' })
      expect(out.gotEsc).toEqual({ __futureox_u8_esc__: { __futureox_u8__: 'AAAA' } })
      expect(out.mixedBin).toEqual([1, 2, 3])
      expect(out.mixedNestedIsU8).toBe(true)
      expect(out.mixedNestedBytes).toEqual([9, 8])
      expect(receivedMessages.slice(0, 2)).toEqual([
        { __futureox_u8__: 'not-base64!!!' },
        { __futureox_u8__: 'AAAA' },
      ])
      expect(out.grpRemoved).toBe(true)
      expect(out.r1StillAlive).toBe(true)
      expect(out.pageRemoved).toBe(true)
      expect(out.frameRemoved).toBe(true)
      expect(out.childRemoved).toBe(true)
      expect(out.frameByIdNull).toBe(true)
      expect(out.childByIdNull).toBe(true)
    } finally {
      run.close()
    }
  })

  it('invalidates pre-existing page descendants on page.remove() even when a clean draft exists', async () => {
    const doc = blank('Preexisting page remove')
    const p2Id = uid()
    const existingChild = node('rectangle', 10, 10, 50, 50)
    doc.nodes[existingChild.id] = existingChild
    doc.pages.push({ id: p2Id, name: 'Second Page', background: '#eeeff3', children: [existingChild.id] })
    const ed = makeEditor(doc)
    const msgs: unknown[] = []
    const bundle = makeFigmaBundle('Preexisting Page Remove', `
      (function () {
        const p2 = figma.root.children[1]
        const child = p2.children[0]
        // Setting selection on a non-current page queues a command that compiles
        // to no draft mutations, creating a non-dirty draft on the host.
        p2.selection = [child]
        const beforeName = child.name
        p2.remove()
        figma.ui.postMessage({
          beforeName,
          pageRemoved: p2.removed,
          childRemoved: child.removed,
          byIdNull: figma.getNodeById(child.id) === null,
        })
        figma.closePlugin('done')
      })()
    `)
    const run = await openPlugin(ed, bundle, { onPostMessage: m => msgs.push(m) })
    try {
      expect(msgs[0]).toEqual({
        beforeName: existingChild.name,
        pageRemoved: true,
        childRemoved: true,
        byIdNull: true,
      })
    } finally {
      run.close()
    }
  })

  it('fixes MSColor NaN normalization, Fiber idempotent cleanup/onCleanup, SymbolMaster.fromArtboard validation & style preservation, and legacy removeFromParent consistency', async () => {
    const ed = makeEditor()
    const bundle = buildSketchPluginBundle(
      {
        name: 'Sketch Shim Regressions',
        identifier: 'local.test.sketch.shim.7752',
        version: '1.0.0',
        commands: [{ identifier: 'run', name: 'Run', script: 'main.js', handler: 'onRun' }],
      },
      new Map([['main.js', `
        const sketch = require('sketch')
        function onRun(context) {
          const cNaN = MSColor.colorWithRGBA(1, 0, 0, NaN)
          const cClamp = MSColor.colorWithRGBA(NaN, -2, 5, NaN)

          let cleanupCount = 0
          const f1 = sketch.async.createFiber()
          const f2 = sketch.async.createFiber()
          f1.onCleanup(function () { cleanupCount += 1 })
          f1.cleanup()
          f1.cleanup()
          const activeAfterDoubleF1 = sketch.async.hasActiveFibers()
          f2.cleanup()
          const activeAfterF2 = sketch.async.hasActiveFibers()

          const page = sketch.getSelectedDocument().selectedPage
          const grp = new sketch.Group({
            parent: page,
            name: 'OrdinaryGroup',
            frame: { x: 0, y: 0, width: 100, height: 100 },
            style: { borders: [{ color: '#ff0000ff', thickness: 3, enabled: true }] },
          })
          let groupRejected = false
          try { sketch.SymbolMaster.fromArtboard(grp) } catch (_e) { groupRejected = true }

          const ab = new sketch.Artboard({
            parent: page,
            name: 'StyledBoard',
            frame: { x: 20, y: 30, width: 200, height: 120 },
            style: {
              fills: [{ color: '#112233ff', enabled: true }],
              borders: [{ color: '#ff0000ff', thickness: 2, enabled: true }],
            },
          })
          const inner = new sketch.ShapePath({
            parent: ab,
            name: 'InnerRect',
            frame: { x: 10, y: 10, width: 40, height: 40 },
          })
          const legacyInner = context.document.currentPage().layers().find(function (l) { return l.id() === ab.id }).layers()[0]
          legacyInner.removeFromParent()
          const detachedParentGroup = legacyInner.parentGroup()
          const detachedParentArtboard = legacyInner.parentArtboard()
          const detachedModernParent = inner.parent
          const detachedModernParentAb = inner.getParentArtboard()
          const detachedAbModernCount = ab.layers.length

          const legacyAb = context.document.currentPage().layers().find(function (l) { return l.id() === ab.id })
          legacyAb.addLayer(legacyInner)
          const reattachedParentAbId = legacyInner.parentArtboard() && legacyInner.parentArtboard().id()
          const reattachedAbModernCount = ab.layers.length

          const sym = sketch.SymbolMaster.fromArtboard(ab)
          figma.ui.postMessage({
            alphaFinite: Number.isFinite(cNaN.alpha()),
            alphaVal: cNaN.alpha(),
            clamped: [cClamp.red(), cClamp.green(), cClamp.blue(), cClamp.alpha()],
            cleanupCount,
            activeAfterDoubleF1,
            activeAfterF2,
            groupRejected,
            detachedParentGroupNull: detachedParentGroup === null,
            detachedParentArtboardNull: detachedParentArtboard === null,
            detachedModernParentNull: detachedModernParent === null,
            detachedModernParentAbUndef: detachedModernParentAb === undefined,
            detachedAbModernCount,
            reattachedParentAbOk: reattachedParentAbId === ab.id,
            reattachedAbModernCount,
            symType: sym.type,
            symBorderCount: sym.style.borders.length,
            symFillCount: sym.style.fills.length,
            symChildNames: sym.layers.map(l => l.name),
          })
        }
      `]]),
    )
    const msgs: unknown[] = []
    const run = await openPlugin(ed, bundle, { command: 'run', onPostMessage: m => msgs.push(m) })
    try {
      const out = msgs[0] as Record<string, unknown>
      expect(out.alphaFinite).toBe(true)
      expect(out.alphaVal).toBe(1)
      expect(out.clamped).toEqual([0, 0, 1, 1])
      expect(out.cleanupCount).toBe(1)
      expect(out.activeAfterDoubleF1).toBe(true)
      expect(out.activeAfterF2).toBe(false)
      expect(out.groupRejected).toBe(true)
      expect(out.detachedParentGroupNull).toBe(true)
      expect(out.detachedParentArtboardNull).toBe(true)
      expect(out.detachedModernParentNull).toBe(true)
      expect(out.detachedModernParentAbUndef).toBe(true)
      expect(out.detachedAbModernCount).toBe(0)
      expect(out.reattachedParentAbOk).toBe(true)
      expect(out.reattachedAbModernCount).toBe(1)
      expect(out.symType).toBe('SymbolMaster')
      expect(out.symBorderCount).toBe(1)
      expect(out.symFillCount).toBe(1)
      expect(out.symChildNames).toEqual(['InnerRect'])
    } finally {
      run.close()
    }
  })
})

describe('#7796 mapFills stop cap, session-compiler pointCount/sizing bounds, and Sketch Cocoa dialog bounds', () => {
  it('enforces MAX_GRADIENT_STOPS in mapFills and produces WASM-valid gradients at the cap', () => {
    const tooMany = Array.from({ length: 300 }, (_, i) => ({
      position: i / 299,
      color: { r: 1, g: 0, b: 0, a: 1 },
    }))
    expect(() => mapFills([{ type: 'GRADIENT_LINEAR', gradientStops: tooMany }])).toThrow(new RegExp(String(MAX_GRADIENT_STOPS)))

    const atCap = Array.from({ length: MAX_GRADIENT_STOPS }, (_, i) => ({
      position: i / (MAX_GRADIENT_STOPS - 1),
      color: { r: 0.2, g: 0.5, b: 0.8, a: 1 },
    }))
    const mapped = mapFills([{ type: 'GRADIENT_LINEAR', gradientStops: atCap }])
    expect(mapped[0].stops).toHaveLength(MAX_GRADIENT_STOPS)
    const doc = blank('Gradient cap')
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.fills = mapped
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    expect(() => validateDocument(doc)).not.toThrow()
    expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()
  })

  it('rejects fractional pointCount and inverted min/max sizing in session-compiler and validateDocument', () => {
    const doc = blank('Compiler bounds')
    const poly = node('polygon', 10, 10, 80, 80)
    const box = node('frame', 100, 10, 200, 120)
    doc.nodes[poly.id] = poly
    doc.nodes[box.id] = box
    doc.pages[0].children = [poly.id, box.id]

    const compiler = createCommandCompiler({
      options: {},
      images: new Map(),
      commands: [],
      currentDoc: () => doc,
      cloneWorking: w => structuredClone(w),
      requireFont: () => ({ fontId: 'default', weight: 400, italic: false }),
      committedStrokePrefs: new Map(),
      committedHandleMirroring: new Map(),
      pageSelections: new Map(),
      flushedGroupPrecompensated: new Set(),
      pluginData: () => ({}),
    })

    expect(() => compiler.compile(
      [{ type: 'update', id: poly.id, assignments: [{ key: 'pointCount', value: 5.7 }] }],
      doc.pages[0].id,
    )).toThrow(/integer/i)

    expect(() => compiler.compile(
      [{ type: 'update', id: box.id, assignments: [{ key: 'minWidth', value: 500 }, { key: 'maxWidth', value: 100 }] }],
      doc.pages[0].id,
    )).toThrow(/minWidth/i)

    expect(() => compiler.compile(
      [{ type: 'update', id: box.id, assignments: [{ key: 'minHeight', value: 300 }, { key: 'maxHeight', value: 50 }] }],
      doc.pages[0].id,
    )).toThrow(/minHeight/i)

    // Valid integer pointCount and ordered sizing bounds compile and pass TS + Rust WASM validation.
    const validOps = compiler.compile(
      [
        { type: 'update', id: poly.id, assignments: [{ key: 'pointCount', value: 6 }] },
        { type: 'update', id: box.id, assignments: [
          { key: 'minWidth', value: 100 },
          { key: 'maxWidth', value: 500 },
          { key: 'minHeight', value: 40 },
          { key: 'maxHeight', value: 300 },
        ] },
      ],
      doc.pages[0].id,
    )
    expect(validOps).toHaveLength(2)
    Object.assign(poly, (validOps[0].params as { patch: Record<string, unknown> }).patch)
    Object.assign(box, (validOps[1].params as { patch: Record<string, unknown> }).patch)
    expect(() => validateDocument(doc)).not.toThrow()
    expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()

    // Direct TS validateDocument also rejects fractional points, matching Rust WASM.
    const invalidDoc = structuredClone(doc)
    invalidDoc.nodes[poly.id].points = 5.7
    expect(() => validateDocument(invalidDoc)).toThrow()
    expect(() => validate_document_json(JSON.stringify(invalidDoc))).toThrow()
  })

  it('throws RangeError on NSMatrix.cellAtRow_column(NaN, 0) and maps 3-button NSAlert cancellation to the trailing dismissal button', async () => {
    const ed = makeEditor()
    const seenCancelLabels: Array<string | undefined> = []
    const bundle = buildSketchPluginBundle(
      {
        name: 'Cocoa Dialog Regressions',
        identifier: 'local.test.cocoa.dialog.7796',
        version: '1.0.0',
        commands: [{ identifier: 'run', name: 'Run', script: 'main.js', handler: 'onRun' }],
      },
      new Map([['main.js', `
        function onRun() {
          const proto = NSButtonCell.alloc().init()
          const matrix = NSMatrix.alloc().initWithFrame_mode_prototype_numberOfRows_numberOfColumns(
            { x: 0, y: 0, width: 100, height: 40 }, 0, proto, 2, 2,
          )
          let nanRowErr = ''
          try { matrix.cellAtRow_column(NaN, 0) } catch (e) { nanRowErr = e.name + ':' + e.message }
          let nanColErr = ''
          try { matrix.cellAtRow_column(0, NaN) } catch (e) { nanColErr = e.name + ':' + e.message }

          // 3-button form alert without literal "Cancel": user_cancelled must map to trailing "Dismiss" (1002), not "Reset" (1001).
          const formAlert = NSAlert.alloc().init()
          formAlert.setMessageText('Settings')
          const view = NSView.alloc().initWithFrame({ x: 0, y: 0, width: 200, height: 40 })
          const input = NSTextField.alloc().initWithFrame({ x: 0, y: 0, width: 180, height: 24 })
          input.setStringValue('abc')
          view.addSubview(input)
          formAlert.setAccessoryView(view)
          formAlert.addButtonWithTitle('OK')
          formAlert.addButtonWithTitle('Reset')
          formAlert.addButtonWithTitle('Dismiss')
          const formCancelCode = formAlert.runModal()

          // 3-button non-form alert without literal "Cancel": also maps cancel to trailing "Dismiss" (1002).
          const plainAlert = NSAlert.alloc().init()
          plainAlert.setMessageText('Confirm')
          plainAlert.addButtonWithTitle('OK')
          plainAlert.addButtonWithTitle('Reset')
          plainAlert.addButtonWithTitle('Dismiss')
          const plainCancelCode = plainAlert.runModal()

          // Explicit literal "Cancel" in middle still maps to that Cancel button (1001).
          const explicitAlert = NSAlert.alloc().init()
          explicitAlert.setMessageText('Explicit')
          const view2 = NSView.alloc().initWithFrame({ x: 0, y: 0, width: 200, height: 40 })
          view2.addSubview(NSTextField.alloc().initWithFrame({ x: 0, y: 0, width: 180, height: 24 }))
          explicitAlert.setAccessoryView(view2)
          explicitAlert.addButtonWithTitle('OK')
          explicitAlert.addButtonWithTitle('Cancel')
          explicitAlert.addButtonWithTitle('Help')
          const explicitCancelCode = explicitAlert.runModal()

          console.log(JSON.stringify({
            nanRowErr,
            nanColErr,
            formCancelCode,
            plainCancelCode,
            explicitCancelCode,
          }))
        }
      `]]),
    )
    const run = await openPlugin(ed, bundle, {
      command: 'run',
      onPromptInput: async req => {
        seenCancelLabels.push(req.cancelLabel)
        return { cancelled: true }
      },
    })
    try {
      const out = JSON.parse(run.logs[0])
      expect(out.nanRowErr).toMatch(/^RangeError:/)
      expect(out.nanColErr).toMatch(/^RangeError:/)
      expect(out.formCancelCode).toBe(1002)
      expect(out.plainCancelCode).toBe(1002)
      expect(out.explicitCancelCode).toBe(1001)
      expect(seenCancelLabels).toEqual(['Dismiss', 'Dismiss', 'Cancel'])
    } finally {
      run.close()
    }
  })
})
