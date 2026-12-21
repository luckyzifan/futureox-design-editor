import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint, validateDocument, type DesignDocument } from '../../model'
import { worldMatrix } from '../../geometry'
import { openPlugin } from './index'
import { parsePluginManifest, type PluginBundle } from './manifest'
import { buildSketchPluginBundle } from './sketch-plugin'

const editors: Editor[] = []

function trackEditor(doc: DesignDocument = blank('Plugin Compat R9')): Editor {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

function figmaBundle(name: string, main: string): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name,
      id: `test.r9.${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
    }),
    main,
    ui: null,
  }
}

afterEach(() => {
  for (const ed of editors.splice(0)) ed.dispose()
})

describe('#4695 Sketch Duplicator 2.0.3 CocoaScript compatibility', () => {
  const duplicatorScript = `
    function normalizeObject(obj) {
      if (!obj) return null
      if (obj.isKindOfClass(NSString)) return obj.UTF8String()
      if (obj.isKindOfClass(NSValue)) return obj + 0
      if (obj.isKindOfClass(NSDictionary)) {
        const out = {}
        const keys = obj.allKeys()
        for (let i = 0; i < keys.count(); i++) {
          const k = normalizeObject(keys.objectAtIndex(i))
          out[k] = normalizeObject(obj[k])
        }
        return out
      }
      if (obj.isKindOfClass(NSArray)) {
        const out = []
        for (let i = 0; i < obj.count(); i++) out.push(normalizeObject(obj.objectAtIndex(i)))
        return out
      }
      return obj
    }

    function arrayFastEach(array, iteratee) {
      if (Object.prototype.toString.call(array) === '[object Array]') {
        for (let i = 0; i < array.length; i++) iteratee(array[i], i)
        return
      }
      const enumerator = array.objectEnumerator()
      let obj, index = 0
      while ((obj = enumerator.nextObject())) {
        iteratee(obj, index++)
      }
    }

    function groupBoundsForLayers(layers) {
      if (Object.prototype.toString.call(layers) === '[object Array]') {
        layers = NSArray.arrayWithArray(layers)
      }
      const rects = layers.valueForKeyPath('@distinctUnionOfObjects.rect')
      let totalRect = null
      for (let i = 0; i < rects.count(); i++) {
        const rect = rects.objectAtIndex(i).rectValue()
        totalRect = i === 0 ? rect : CGRectUnion(totalRect, rect)
      }
      return totalRect
    }

    function groupLayersByParentGroup(layers) {
      const result = NSMutableDictionary.new()
      const distinctParentIDs = layers.valueForKeyPath('@distinctUnionOfObjects.parentGroup.objectID')
      for (let i = 0; i < distinctParentIDs.count(); i++) {
        const objectID = distinctParentIDs.objectAtIndex(i)
        const predicate = NSPredicate.predicateWithFormat('parentGroup.objectID = %@', objectID)
        const cluster = layers.filteredArrayUsingPredicate(predicate)
        result.setObject_forKey(cluster, objectID)
      }
      return result
    }

    function makeClustersDescriptor(clusters, direction) {
      const hash = { direction: direction, snapshot: {}, bounds: {} }
      arrayFastEach(clusters.allKeys(), function (key) {
        const cluster = clusters[key]
        const bounds = groupBoundsForLayers(cluster)
        const firstLayer = cluster.firstObject()
        hash.snapshot[key] = bounds.size.width + 'x' + bounds.size.height + 'x' + cluster.count() + '-' + (firstLayer ? firstLayer.objectID() : 'empty')
        hash.bounds[key] = { x: bounds.origin.x, y: bounds.origin.y, width: bounds.size.width, height: bounds.size.height }
      })
      return NSDictionary.dictionaryWithDictionary(hash)
    }

    function compareClustersDescriptors(a, b) {
      if (a.direction != b.direction) return false
      const keysA = a.snapshot.allKeys()
      const keysB = b.snapshot.allKeys()
      if (keysA.count() != keysB.count()) return false
      for (let i = 0; i < keysA.count(); i++) {
        const k = keysA.objectAtIndex(i)
        if (!b.snapshot[k] || !a.snapshot[k].isEqualToString(b.snapshot[k])) return false
      }
      return a.direction.UTF8String() === b.direction.UTF8String()
    }

    function duplicateDirection(layers, direction, injectionMode) {
      if (!layers || layers.count() < 1) {
        MSDocument.currentDocument().showMessage('[Duplicator]: Selection is empty!')
        return
      }
      const clusters = groupLayersByParentGroup(layers)
      const descriptor = makeClustersDescriptor(clusters, direction)
      if (!compareClustersDescriptors(descriptor, descriptor)) {
        throw new Error('Cluster descriptor self-comparison failed')
      }
      const storage = NSThread.currentThread().threadDictionary()
      storage['prev'] = descriptor
      storage.removeObjectForKey('prev')

      const allDuplicates = []
      arrayFastEach(clusters.allKeys(), function (key) {
        const cluster = clusters[key]
        const originalBounds = groupBoundsForLayers(cluster)
        const duplicates = []
        arrayFastEach(cluster, function (layer) {
          duplicates.push(injectionMode === 'default' ? layer.duplicate() : layer.copy())
        })
        if (injectionMode !== 'default') {
          const parentGroup = cluster.firstObject().parentGroup()
          if (injectionMode === 'afterSelection') {
            parentGroup.insertLayers_afterLayer(duplicates, cluster.lastObject())
          } else {
            parentGroup.insertLayers_beforeLayer(NSArray.arrayWithArray(duplicates).reverseObjectEnumerator().allObjects(), cluster.firstObject())
          }
        }
        const newBounds = groupBoundsForLayers(duplicates)
        arrayFastEach(duplicates, function (layer) {
          const offset = layer.isKindOfClass(MSArtboardGroup) ? 100 : 10
          if (direction === 'left') {
            layer.frame().x = originalBounds.origin.x - originalBounds.size.width + (layer.frame().x() - newBounds.origin.x) - offset
            layer.frame().y = originalBounds.origin.y + (layer.frame().y() - newBounds.origin.y)
          } else if (direction === 'right') {
            layer.frame().x = originalBounds.origin.x + originalBounds.size.width + (layer.frame().x() - newBounds.origin.x) + offset
            layer.frame().y = originalBounds.origin.y + (layer.frame().y() - newBounds.origin.y)
          } else if (direction === 'above') {
            layer.frame().x = originalBounds.origin.x + (layer.frame().x() - newBounds.origin.x)
            layer.frame().y = originalBounds.origin.y - originalBounds.size.height + (layer.frame().y() - newBounds.origin.y) - offset
          } else if (direction === 'below') {
            layer.frame().x = originalBounds.origin.x + (layer.frame().x() - newBounds.origin.x)
            layer.frame().y = originalBounds.origin.y + originalBounds.size.height + (layer.frame().y() - newBounds.origin.y) + offset
          }
        })
        for (let i = 0; i < duplicates.length; i++) allDuplicates.push(duplicates[i])
      })

      arrayFastEach(layers.valueForKeyPath('@distinctUnionOfObjects.parentGroup'), function (parent) {
        parent.fixGeometryWithOptions(1)
      })
      arrayFastEach(layers, function (layer) { layer.select_byExtendingSelection(false, false) })
      arrayFastEach(allDuplicates, function (layer) { layer.select_byExtendingSelection(true, true) })
    }

    function openSettingsDialog() {
      const bundleUrl = coscript.printController().pluginBundle().url()
      const bundle = NSBundle.bundleWithURL(bundleUrl)
      const iconPath = bundle.pathForResource_ofType('ic-logo', 'png')
      NSImage.alloc().initWithContentsOfFile(iconPath)
      const alert = NSAlert.alloc().init()
      alert.messageText = 'Duplicator Settings'
      NSPopUpButton.alloc().initWithFrame(NSMakeRect(0, 0, 320, 24))
    }

    function onRun(context) {
      // Negative control: String.prototype must NOT be globally polluted with isKindOfClass.
      if (typeof ''.isKindOfClass !== 'undefined') {
        throw new Error('String.prototype was polluted with isKindOfClass')
      }
      const rawId = context.command.identifier()
      if (!rawId.isKindOfClass(NSString)) {
        throw new Error('command.identifier() did not return an NSString-compatible wrapper')
      }
      const cmd = normalizeObject(rawId)
      if (cmd === 'duplicateLeft') duplicateDirection(context.selection, 'left', 'afterSelection')
      else if (cmd === 'duplicateRight') duplicateDirection(context.selection, 'right', 'afterSelection')
      else if (cmd === 'duplicateAbove') duplicateDirection(context.selection, 'above', 'beforeSelection')
      else if (cmd === 'duplicateBelow') duplicateDirection(context.selection, 'below', 'default')
      else if (cmd === 'duplicateRightRepeater') {
        const layers = MSDocument.currentDocument().selectedLayers().layers()
        const artboards = layers.filteredArrayUsingPredicate(
          NSPredicate.predicateWithFormat("className == 'MSArtboardGroup' || className == 'MSSymbolMaster'"),
        )
        if (layers.count() < 1) {
          MSDocument.currentDocument().showMessage('[Duplicator]: Selection is empty!')
          return
        }
        console.log('artboardCount=' + artboards.count())
        openSettingsDialog()
      } else if (cmd === 'settings') {
        openSettingsDialog()
      }
    }
  `

  function makeDuplicatorBundle() {
    return buildSketchPluginBundle(
      {
        name: 'Duplicator',
        identifier: 'com.turbobabr.sketch.duplicator',
        commands: [
          { name: 'Duplicate Left', identifier: 'duplicateLeft', script: 'plugin.js', handler: 'onRun' },
          { name: 'Duplicate Right', identifier: 'duplicateRight', script: 'plugin.js', handler: 'onRun' },
          { name: 'Duplicate Above', identifier: 'duplicateAbove', script: 'plugin.js', handler: 'onRun' },
          { name: 'Duplicate Below', identifier: 'duplicateBelow', script: 'plugin.js', handler: 'onRun' },
          { name: 'Repeat Right', identifier: 'duplicateRightRepeater', script: 'plugin.js', handler: 'onRun' },
          { name: 'Settings...', identifier: 'settings', script: 'plugin.js', handler: 'onRun' },
        ],
      },
      new Map([['plugin.js', duplicatorScript]]),
    )
  }

  it.each([
    ['duplicateLeft', 30, 100],
    ['duplicateRight', 170, 100],
    ['duplicateAbove', 100, 50],
    ['duplicateBelow', 100, 150],
  ] as const)('executes %s end-to-end without String.prototype pollution, with FD persistence and atomic undo', async (command, expectedX, expectedY) => {
    const doc = blank('Duplicator Test')
    const box = node('rectangle', 100, 100, 60, 40)
    box.name = 'Card'
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]
    const editor = trackEditor(doc)
    editor.select([box.id])

    const run = await openPlugin(editor, makeDuplicatorBundle(), { command })
    try {
      const children = editor.authoredDocument.pages[0].children
      expect(children).toHaveLength(2)
      const duplicateId = children.find(id => id !== box.id)
      expect(duplicateId).toBeTruthy()
      const duplicate = duplicateId ? editor.authoredDocument.nodes[duplicateId] : undefined
      expect(duplicate?.transform[4]).toBe(expectedX)
      expect(duplicate?.transform[5]).toBe(expectedY)
      expect(editor.state.selection).toEqual([duplicateId])

      const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
      expect(duplicateId ? reopened.nodes[duplicateId]?.transform.slice(4) : null).toEqual([expectedX, expectedY])

      editor.undo()
      expect(editor.authoredDocument.pages[0].children).toEqual([box.id])
      expect(Object.keys(editor.authoredDocument.nodes)).toEqual([box.id])
    } finally {
      run.close()
    }
  })

  it('uses artboard offset for MSArtboardGroup and fails closed on Settings/Repeat native AppKit dialogs', async () => {
    const doc = blank('Duplicator Artboard')
    const artboard = node('frame', 0, 0, 200, 300)
    artboard.name = 'Screen'
    doc.nodes[artboard.id] = artboard
    doc.pages[0].children = [artboard.id]
    const editor = trackEditor(doc)
    editor.select([artboard.id])

    const runRight = await openPlugin(editor, makeDuplicatorBundle(), { command: 'duplicateRight' })
    try {
      const dupId = editor.authoredDocument.pages[0].children.find(id => id !== artboard.id)
      expect(dupId ? editor.authoredDocument.nodes[dupId]?.transform[4] : null).toBe(300)
    } finally {
      runRight.close()
    }

    // Empty selection on Repeat reports message cleanly without throwing or mutating.
    editor.select([])
    const beforeEmpty = editor.authoredDocument
    const runEmpty = await openPlugin(editor, makeDuplicatorBundle(), { command: 'duplicateRightRepeater' })
    try {
      expect(runEmpty.notifications).toContain('[Duplicator]: Selection is empty!')
      expect(editor.authoredDocument).toBe(beforeEmpty)
    } finally {
      runEmpty.close()
    }

    // Settings... native AppKit dialog fails closed with unsupported_api and does not mutate document.
    const beforeSettings = editor.authoredDocument
    const beforeBytes = encodeDocumentBinary(beforeSettings)
    await expect(openPlugin(editor, makeDuplicatorBundle(), { command: 'settings' }))
      .rejects.toMatchObject({ code: 'unsupported_api', message: expect.stringContaining('NSPopUpButton') })
    expect(editor.authoredDocument).toBe(beforeSettings)
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
  })
})

describe('#4699 Figma Variables Import complete variable lifecycle', () => {
  it('creates collection, renames/adds/removes modes, creates brand & accent with metadata/codeSyntax, persists in FD, and undoes atomically', async () => {
    const editor = trackEditor(blank('Variables Import Test'))
    const posted: unknown[] = []
    const run = await openPlugin(editor, figmaBundle('Variables Import', `
      ;(async function () {
        const existing = await figma.variables.getLocalVariableCollectionsAsync()
        if (existing.length !== 0) throw new Error('expected empty collections')

        const collection = figma.variables.createVariableCollection('Design Tokens')
        const defaultModeId = collection.defaultModeId
        collection.renameMode(defaultModeId, 'Light')
        const darkModeId = collection.addMode('Dark')
        const tempModeId = collection.addMode('Unused')
        collection.removeMode(tempModeId)

        // Create variables using both VariableCollection object and string ID overloads.
        const brand = figma.variables.createVariable('brand', collection, 'COLOR')
        const accent = figma.variables.createVariable('accent', collection.id, 'COLOR')
        const radius = figma.variables.createVariable('radius/md', collection, 'FLOAT')
        const primaryAlias = figma.variables.createVariable('semantic/primary', collection, 'COLOR')

        // Supports setting values with both pre-rename modeId alias and renamed mode name.
        brand.setValueForMode(defaultModeId, { r: 29 / 255, g: 78 / 255, b: 216 / 255, a: 1 })
        brand.setValueForMode(darkModeId, { r: 96 / 255, g: 165 / 255, b: 250 / 255, a: 1 })
        accent.setValueForMode('Light', { r: 249 / 255, g: 115 / 255, b: 22 / 255 })
        accent.setValueForMode(darkModeId, { r: 251 / 255, g: 146 / 255, b: 60 / 255, a: 1 })
        radius.setValueForMode('Light', 8)
        radius.setValueForMode(darkModeId, 12)
        primaryAlias.setValueForMode('Light', figma.variables.createVariableAlias(brand))
        primaryAlias.setValueForMode(darkModeId, figma.variables.createVariableAlias(accent))

        brand.description = 'Primary brand color'
        brand.scopes = ['ALL_FILLS', 'STROKE_COLOR']
        brand.setVariableCodeSyntax('WEB', 'var(--color-brand)')
        brand.setVariableCodeSyntax('iOS', 'Color.brand')
        brand.removeVariableCodeSyntax('iOS')
        brand.hiddenFromPublishing = false

        let remoteError = ''
        try {
          await figma.variables.importVariableByKeyAsync('remote-key')
        } catch (err) {
          remoteError = String(err && err.message || err)
        }

        figma.ui.postMessage({
          collectionId: collection.id,
          collectionKey: collection.key,
          collectionRemote: collection.remote,
          modes: collection.modes,
          brandId: brand.id,
          accentId: accent.id,
          brandDescription: brand.description,
          brandScopes: brand.scopes,
          brandCodeSyntax: brand.codeSyntax,
          remoteError: remoteError,
        })
        figma.closePlugin('imported')
      })()
    `), { onPostMessage: value => posted.push(value) })

    try {
      const report = posted[0] as {
        collectionId: string
        collectionKey: string
        collectionRemote: boolean
        modes: Array<{ modeId: string; name: string }>
        brandId: string
        accentId: string
        brandDescription: string
        brandScopes: string[]
        brandCodeSyntax: Record<string, string>
        remoteError: string
      }
      expect(report.collectionKey).toBe(report.collectionId)
      expect(report.collectionRemote).toBe(false)
      expect(report.modes).toEqual([{ modeId: 'Light', name: 'Light' }, { modeId: 'Dark', name: 'Dark' }])
      expect(report.brandDescription).toBe('Primary brand color')
      expect(report.brandScopes).toEqual(['ALL_FILLS', 'STROKE_COLOR'])
      expect(report.brandCodeSyntax).toEqual({ WEB: 'var(--color-brand)' })
      expect(report.remoteError).toContain('library_unavailable')

      // Cold binary .fd persistence check.
      const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
      const col = reopened.designSystem?.collections[report.collectionId]
      expect(col).toMatchObject({ name: 'Design Tokens', modes: ['Light', 'Dark'], defaultMode: 'Light' })
      expect(reopened.designSystem?.variables[report.brandId]).toMatchObject({
        name: 'brand',
        kind: 'color',
        description: 'Primary brand color',
        scopes: ['ALL_FILLS', 'STROKE_COLOR'],
        codeSyntax: { WEB: 'var(--color-brand)' },
        values: { Light: '#1d4ed8', Dark: '#60a5fa' },
      })
      expect(reopened.designSystem?.variables[report.accentId]).toMatchObject({
        name: 'accent',
        kind: 'color',
        values: { Light: '#f97316', Dark: '#fb923c' },
      })

      // Single atomic undo removes the entire import.
      editor.undo()
      expect(Object.keys(editor.authoredDocument.designSystem?.collections ?? {})).toHaveLength(0)
      expect(Object.keys(editor.authoredDocument.designSystem?.variables ?? {})).toHaveLength(0)
    } finally {
      run.close()
    }
  })
})

describe('#4701 Sketch Color Variables Migrator events module & web-view isolation boundary', () => {
  it('provides pure-JS EventEmitter for require("events") and require("node:events")', async () => {
    const editor = trackEditor(blank('Sketch Events Test'))
    const bundle = buildSketchPluginBundle(
      {
        name: 'Events Contract',
        identifier: 'test.sketch.events.4701',
        commands: [{ name: 'Run', identifier: 'run', script: 'cmd.js', handler: 'onRun' }],
      },
      new Map([[
        'cmd.js',
        `
          const EventEmitter = require('events')
          const { EventEmitter: NamedEE } = require('node:events')
          function onRun() {
            if (EventEmitter !== NamedEE || EventEmitter.EventEmitter !== EventEmitter) {
              throw new Error('EventEmitter identity mismatch')
            }
            const ee = new EventEmitter()
            const trace = []
            const onPing = function (v) { trace.push('on:' + v) }
            ee.on('ping', onPing)
            ee.prependListener('ping', function (v) { trace.push('pre:' + v) })
            ee.once('ping', function (v) { trace.push('once:' + v) })
            ee.emit('ping', 1)
            ee.off('ping', onPing)
            ee.emit('ping', 2)
            let errorThrown = false
            try { ee.emit('error', new Error('boom')) } catch (e) { errorThrown = String(e.message) === 'boom' }
            console.log(JSON.stringify({
              trace: trace,
              names: ee.eventNames(),
              count: ee.listenerCount('ping'),
              errorThrown: errorThrown,
            }))
          }
        `,
      ]]),
    )
    const run = await openPlugin(editor, bundle)
    try {
      expect(JSON.parse(run.logs[0])).toEqual({
        trace: ['pre:1', 'on:1', 'once:1', 'pre:2'],
        names: ['ping'],
        count: 1,
        errorThrown: true,
      })
    } finally {
      run.close()
    }
  })

  it('loads require("events") in sketch-module-web-view and fails closed with unsupported_api at NSPanel without mutating the document', async () => {
    const doc = blank('CVM Boundary')
    const rect = node('rectangle', 20, 30, 80, 50)
    rect.name = 'Swatch Target'
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = trackEditor(doc)
    editor.select([rect.id])
    const beforeDoc = editor.authoredDocument
    const beforeBytes = encodeDocumentBinary(beforeDoc)

    const cvmBundle = buildSketchPluginBundle(
      {
        name: 'Color Variables Migrator',
        identifier: 'com.sketch.color-variables-migrator',
        commands: [{ name: 'Migrate Color Variables', identifier: 'migrate', script: 'my-command.js', handler: 'onRun' }],
      },
      new Map([[
        'my-command.js',
        `
          const EventEmitter = require('events')
          function BrowserWindow(options) {
            const identifier = (options && options.identifier) || String(NSUUID.UUID().UUIDString())
            const threadDictionary = NSThread.mainThread().threadDictionary()
            if (threadDictionary[identifier]) return threadDictionary[identifier]
            const win = new EventEmitter()
            win.id = identifier
            coscript.createFiber()
            const mainScreenRect = NSScreen.screens().firstObject().frame()
            const bounds = NSMakeRect(
              Math.round((NSWidth(mainScreenRect) - 420) / 2),
              Math.round((NSHeight(mainScreenRect) - 520) / 2),
              420,
              520,
            )
            NSPanel.alloc().initWithContentRect_styleMask_backing_defer(
              bounds,
              NSTitledWindowMask | NSClosableWindowMask,
              NSBackingStoreBuffered,
              true,
            )
          }
          function onRun() {
            new BrowserWindow({ identifier: 'color-variables-migrator.webview', width: 420, height: 520 })
          }
        `,
      ]]),
    )

    await expect(openPlugin(editor, cvmBundle))
      .rejects.toMatchObject({ code: 'unsupported_api', message: expect.stringContaining('NSPanel') })
    expect(editor.authoredDocument).toBe(beforeDoc)
    expect(editor.canUndo).toBe(false)
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
  })
})

describe('#4702 Figma Measure end-to-end measurement geometry and grouping', () => {
  it('positions label & vector next to nested Ellipse 15 inside COVER, hugs text label size, and groups into 📐 Measurements', async () => {
    const doc = blank('Measure Test')
    const cover = node('frame', 1500, 100, 400, 300)
    cover.name = 'COVER'
    const ellipse = node('ellipse', 166, 122, 25, 25)
    ellipse.name = 'Ellipse 15'
    ellipse.fills = [paint('#3b82f6')]
    cover.children = [ellipse.id]
    doc.nodes[cover.id] = cover
    doc.nodes[ellipse.id] = ellipse
    doc.pages[0].children = [cover.id]

    const master = node('frame', 0, 0, 40, 40)
    master.name = 'Badge'
    master.component = { variants: {}, properties: {}, description: '' }
    const inst = node('frame', 50, 0, 40, 40)
    inst.name = 'Badge Instance'
    inst.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
    doc.nodes[master.id] = master
    doc.nodes[inst.id] = inst
    doc.pages[0].children.push(master.id, inst.id)

    const editor = trackEditor(doc)
    editor.select([ellipse.id])

    const run = await openPlugin(editor, figmaBundle('Measure', `
      ;(async function () {
        const current = figma.currentPage.selection[0]
        const instNode = figma.getNodeById(${JSON.stringify(inst.id)})
        const mainComp = await instNode.getMainComponentAsync()
        if (!mainComp || mainComp.id !== ${JSON.stringify(master.id)}) {
          throw new Error('getMainComponentAsync failed')
        }

        const red = { type: 'SOLID', color: { r: 1, g: 0, b: 0 } }
        const white = { type: 'SOLID', color: { r: 1, g: 1, b: 1 } }

        function createLabel(text, labelFontSize) {
          const labelFrame = figma.createFrame()
          const label = figma.createText()
          label.characters = text
          label.fontSize = labelFontSize
          label.fills = [white]
          labelFrame.appendChild(label)
          labelFrame.name = 'label'
          labelFrame.cornerRadius = 3
          // Measure sets padding & counterAxisSizingMode BEFORE layoutMode = 'HORIZONTAL'.
          labelFrame.paddingLeft = (6 * labelFontSize) / 10
          labelFrame.paddingRight = (6 * labelFontSize) / 10
          labelFrame.paddingTop = (3 * labelFontSize) / 10
          labelFrame.paddingBottom = (3 * labelFontSize) / 10
          labelFrame.counterAxisSizingMode = 'AUTO'
          labelFrame.layoutMode = 'HORIZONTAL'
          labelFrame.fills = [red]
          return labelFrame
        }

        function createMeasureLine(target, direction) {
          const isHorizontal = direction === 'horizontal'
          const line = figma.createVector()
          const labelFrame = createLabel(Math.round(isHorizontal ? target.width : target.height) + 'px', 10)
          const group = figma.createFrame()
          group.name = 'line'
          group.resize(
            isHorizontal ? target.width : labelFrame.width,
            isHorizontal ? labelFrame.height : target.height,
          )
          group.backgrounds = []
          group.clipsContent = false
          group.expanded = false
          group.appendChild(line)
          line.constraints = isHorizontal
            ? { vertical: 'CENTER', horizontal: 'STRETCH' }
            : { vertical: 'STRETCH', horizontal: 'CENTER' }
          labelFrame.constraints = { vertical: 'CENTER', horizontal: 'CENTER' }
          group.appendChild(labelFrame)

          line.strokeWeight = 1
          line.x = isHorizontal ? 0 : group.width / 2 - line.strokeWeight / 2
          line.y = isHorizontal ? group.height / 2 + line.strokeWeight / 2 : 0
          line.vectorPaths = [{
            windingRule: 'NONE',
            data: isHorizontal ? 'M 0 0 L ' + target.height + ' 0 Z' : 'M 0 0 L 0 ' + target.width + ' Z',
          }]
          line.strokes = [red]
          line.resize(isHorizontal ? target.width : line.strokeWeight, isHorizontal ? line.strokeWeight : target.height)
          line.strokeCap = 'NONE'
          line.handleMirroring = 'ANGLE_AND_LENGTH'

          const abs = target.absoluteTransform
          const newX = isHorizontal ? abs[0][2] : abs[0][2] - group.width / 2 - 3
          const newY = isHorizontal ? abs[1][2] + target.height - group.height / 2 + 3 : abs[1][2]
          group.relativeTransform = [
            [abs[0][0], abs[0][1], newX],
            [abs[1][0], abs[1][1], newY],
          ]
          return { group: group, labelFrame: labelFrame, line: line }
        }

        function appendToMeasurementsGroup(target, createdNodes, locked) {
          const parent = target.parent
          const existingGroup = parent.findChild(function (n) {
            return n.type === 'GROUP' && n.name === '📐 Measurements'
          })
          const existingChildren = existingGroup ? existingGroup.children : []
          const grouped = figma.group(createdNodes.concat(existingChildren), parent)
          grouped.name = '📐 Measurements'
          grouped.expanded = false
          grouped.locked = locked
          return grouped
        }

        const first = createMeasureLine(current, 'horizontal')
        const g1 = appendToMeasurementsGroup(current, [first.group], false)
        // Second measurement discovers existing 📐 Measurements via parent.findChild()
        // and merges into one grouped container before locking.
        const second = createMeasureLine(current, 'vertical')
        const g2 = appendToMeasurementsGroup(current, [second.group], true)

        figma.closePlugin(JSON.stringify({
          groupId: g2.id,
          firstGroupId: g1.id,
          lineFrameId: first.group.id,
          labelFrameId: first.labelFrame.id,
          vectorId: first.line.id,
          labelSize: { w: first.labelFrame.width, h: first.labelFrame.height },
          primaryMode: first.labelFrame.primaryAxisSizingMode,
          counterMode: first.labelFrame.counterAxisSizingMode,
          handleMirroring: first.line.handleMirroring,
          measurementCount: g2.children.length,
        }))
      })()
    `))

    try {
      const report = JSON.parse(run.closeMessage || '{}') as {
        groupId: string
        lineFrameId: string
        labelFrameId: string
        vectorId: string
        labelSize: { w: number; h: number }
        primaryMode: string
        counterMode: string
        handleMirroring: string
        measurementCount: number
      }

      const finalDoc = editor.authoredDocument
      // Zero orphaned measurement nodes left on Page 1.
      expect(finalDoc.pages[0].children).toEqual([cover.id, master.id, inst.id])

      // 📐 Measurements group lives inside COVER and holds both measurement frames.
      const updatedCover = finalDoc.nodes[cover.id]
      expect(updatedCover.children).toContain(report.groupId)
      const measurementsGroup = finalDoc.nodes[report.groupId]
      expect(measurementsGroup.kind).toBe('group')
      expect(measurementsGroup.name).toBe('📐 Measurements')
      expect(measurementsGroup.locked).toBe(true)
      expect(report.measurementCount).toBe(2)

      // Label frame hugs "25px" + padding (NOT stuck at 100x100) and has red fill.
      expect(report.primaryMode).toBe('AUTO')
      expect(report.counterMode).toBe('AUTO')
      expect(report.labelSize.w).toBeGreaterThan(15)
      expect(report.labelSize.w).toBeLessThan(80)
      expect(report.labelSize.h).toBeGreaterThan(10)
      expect(report.labelSize.h).toBeLessThan(35)
      const labelNode = finalDoc.nodes[report.labelFrameId]
      expect(labelNode.layout).toMatchObject({ mode: 'horizontal', padding: [3, 6, 3, 6] })
      expect(labelNode.sizing).toMatchObject({ width: 'hug', height: 'hug' })
      expect(labelNode.fills[0]).toMatchObject({ kind: 'solid', color: '#ff0000' })

      // Vector line has exact 25px width (NOT 100x100) and preserves handleMirroring.
      const vectorNode = finalDoc.nodes[report.vectorId]
      expect(vectorNode.width).toBeCloseTo(25, 3)
      expect(vectorNode.height).toBeCloseTo(1, 3)
      expect(vectorNode.strokes[0]?.paint).toMatchObject({ kind: 'solid', color: '#ff0000' })
      expect(report.handleMirroring).toBe('ANGLE_AND_LENGTH')

      // World position of the horizontal measurement frame sits near Ellipse 15 (1666, 222), NOT (0, 0).
      const lineWorld = worldMatrix(finalDoc, report.lineFrameId)
      expect(lineWorld[4]).toBeCloseTo(1666, 1)
      expect(lineWorld[5]).toBeGreaterThan(220)
      expect(lineWorld[5]).toBeLessThan(270)

      // Cold binary .fd persistence & atomic undo.
      const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(finalDoc)))
      expect(reopened.nodes[report.groupId]?.name).toBe('📐 Measurements')
      editor.undo()
      expect(editor.authoredDocument.nodes[cover.id].children).toEqual([ellipse.id])
      expect(editor.authoredDocument.pages[0].children).toEqual([cover.id, master.id, inst.id])
    } finally {
      run.close()
    }
  })
})
