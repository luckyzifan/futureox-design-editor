import { readFileSync } from 'node:fs'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { zipSync, strToU8 } from 'fflate'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { compileSchema, decodeBinarySchema } from 'kiwi-schema'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { figArchive } from './import-fig-archive'
import { importFig } from './import-fig'
import { binfmt_decode, binfmt_encode } from './generated/design-kernel/design_kernel'
import { blank, node, paint, validateDocument, type DesignDocument } from './model'
import { emptySystem, variableValue } from './design-system'
import {
  effectivePrototypeInteractions,
  endPrototypeMaintainedTrigger,
  initialPrototype,
  isSafePrototypeUrl,
  normalizeSafePrototypeUrl,
  prototypeDocument,
  prototypeEvent,
} from './prototype'
import { PrototypePlayer } from './PrototypePlayer'

vi.mock('./kernel/Surface', () => ({
  KernelSurface(props: { document: DesignDocument; pageId: string }) {
    return React.createElement('div', {
      'data-testid': 'surface-boundary',
      'data-page-id': props.pageId,
    })
  },
}))

function buildBinaryFigWithPrototype1509(): Uint8Array {
  const reference = new Uint8Array(
    readFileSync(new URL('../../../testing/fixtures/design/fig-interop-v106.fig', import.meta.url)),
  )
  const files = figArchive(reference)
  const refCanvas = files['canvas.fig']
  const header = refCanvas.subarray(0, 12)
  const dv = new DataView(refCanvas.buffer, refCanvas.byteOffset, refCanvas.byteLength)
  const schemaCompressedLen = dv.getUint32(12, true)
  const schemaCompressed = refCanvas.subarray(16, 16 + schemaCompressedLen)
  const schema = decodeBinarySchema(inflateRawSync(schemaCompressed))
  const compiled = compileSchema(schema) as { encodeMessage(msg: unknown): Uint8Array }

  const id = (sessionID: number, localID: number) => ({ sessionID, localID })
  const matrix = (x = 0, y = 0) => ({ m00: 1, m01: 0, m02: x, m10: 0, m11: 1, m12: y })
  const solid = (r: number, g: number, b: number) => [
    { type: 'SOLID', color: { r, g, b, a: 1 }, opacity: 1, visible: true, blendMode: 'NORMAL' },
  ]

  const nodeChanges = [
    { guid: id(0, 0), type: 'DOCUMENT', name: 'Prototype 1509' },
    {
      guid: id(0, 1),
      parentIndex: { guid: id(0, 0), position: '!' },
      type: 'CANVAS',
      name: 'Page 1',
      backgroundColor: { r: 1, g: 1, b: 1, a: 1 },
      flowStartingPoints: [{ nodeID: id(1, 100), name: 'Main Flow' }],
    },
    // Variable collection + variables
    {
      guid: id(9, 1),
      parentIndex: { guid: id(0, 0), position: '"' },
      type: 'VARIABLE_SET',
      key: 'theme-collection',
      name: 'Theme',
      variableSetModes: [
        { id: id(9, 10), name: 'Light' },
        { id: id(9, 11), name: 'Dark' },
      ],
    },
    {
      guid: id(9, 2),
      parentIndex: { guid: id(9, 1), position: '!' },
      type: 'VARIABLE',
      key: 'var-count',
      name: 'Count',
      variableSetID: { guid: id(9, 1) },
      variableResolvedType: 'FLOAT',
      variableDataValues: {
        entries: [
          { modeID: id(9, 10), variableData: { dataType: 'FLOAT', resolvedDataType: 'FLOAT', value: { floatValue: 0 } } },
          { modeID: id(9, 11), variableData: { dataType: 'FLOAT', resolvedDataType: 'FLOAT', value: { floatValue: 0 } } },
        ],
      },
    },
    {
      guid: id(9, 3),
      parentIndex: { guid: id(9, 1), position: '"' },
      type: 'VARIABLE',
      key: 'var-unlocked',
      name: 'Unlocked',
      variableSetID: { guid: id(9, 1) },
      variableResolvedType: 'BOOLEAN',
      variableDataValues: {
        entries: [
          { modeID: id(9, 10), variableData: { dataType: 'BOOLEAN', resolvedDataType: 'BOOLEAN', value: { boolValue: false } } },
          { modeID: id(9, 11), variableData: { dataType: 'BOOLEAN', resolvedDataType: 'BOOLEAN', value: { boolValue: false } } },
        ],
      },
    },
    {
      guid: id(9, 4),
      parentIndex: { guid: id(9, 1), position: '#' },
      type: 'VARIABLE',
      key: 'var-status',
      name: 'Status',
      variableSetID: { guid: id(9, 1) },
      variableResolvedType: 'STRING',
      variableDataValues: {
        entries: [
          { modeID: id(9, 10), variableData: { dataType: 'STRING', resolvedDataType: 'STRING', value: { textValue: 'Idle' } } },
          { modeID: id(9, 11), variableData: { dataType: 'STRING', resolvedDataType: 'STRING', value: { textValue: 'DarkIdle' } } },
        ],
      },
    },
    {
      guid: id(9, 5),
      parentIndex: { guid: id(9, 1), position: '$' },
      type: 'VARIABLE',
      key: 'var-elevation',
      name: 'Elevation',
      variableSetID: { guid: id(9, 1) },
      variableResolvedType: 'FLOAT',
      variableDataValues: {
        entries: [
          { modeID: id(9, 10), variableData: { dataType: 'FLOAT', resolvedDataType: 'FLOAT', value: { floatValue: 4 } } },
          { modeID: id(9, 11), variableData: { dataType: 'FLOAT', resolvedDataType: 'FLOAT', value: { floatValue: 16 } } },
        ],
      },
    },
    // Interactive Component Set: Toggle (State=Off, State=On, State=Hover)
    {
      guid: id(2, 1),
      parentIndex: { guid: id(0, 1), position: '!' },
      type: 'FRAME',
      isStateGroup: true,
      name: 'Toggle',
      size: { x: 240, y: 80 },
      transform: matrix(0, -160),
      visible: true,
      opacity: 1,
    },
    {
      guid: id(2, 2),
      parentIndex: { guid: id(2, 1), position: '!' },
      type: 'SYMBOL',
      name: 'State=Off',
      size: { x: 64, y: 32 },
      transform: matrix(8, 8),
      fillPaints: solid(0.8, 0.82, 0.86),
      visible: true,
      opacity: 1,
      prototypeInteractions: [
        {
          id: id(8, 1),
          event: { interactionType: 'ON_CLICK' },
          actions: [
            {
              connectionType: 'INTERNAL_NODE',
              navigationType: 'SWAP_STATE',
              transitionNodeID: id(2, 3),
              transitionType: 'SMART_ANIMATE',
              transitionDuration: 0.2,
              easingType: 'OUT_CUBIC',
              transitionShouldSmartAnimate: true,
            },
          ],
        },
        {
          id: id(8, 2),
          event: { interactionType: 'ON_HOVER', interactionMaintained: true },
          actions: [
            {
              connectionType: 'INTERNAL_NODE',
              navigationType: 'SWAP_STATE',
              transitionNodeID: id(2, 4),
              transitionType: 'DISSOLVE',
              transitionDuration: 0.12,
            },
          ],
        },
      ],
    },
    {
      guid: id(2, 20),
      parentIndex: { guid: id(2, 2), position: '!' },
      type: 'RECTANGLE',
      name: 'Knob',
      size: { x: 24, y: 24 },
      transform: matrix(4, 4),
      fillPaints: solid(1, 1, 1),
      visible: true,
      opacity: 1,
    },
    {
      guid: id(2, 3),
      parentIndex: { guid: id(2, 1), position: '"' },
      type: 'SYMBOL',
      name: 'State=On',
      size: { x: 64, y: 32 },
      transform: matrix(84, 8),
      fillPaints: solid(0.15, 0.45, 0.95),
      visible: true,
      opacity: 1,
      prototypeInteractions: [
        {
          id: id(8, 3),
          event: { interactionType: 'ON_CLICK' },
          actions: [
            {
              connectionType: 'INTERNAL_NODE',
              navigationType: 'SWAP_STATE',
              transitionNodeID: id(2, 2),
              transitionType: 'INSTANT_TRANSITION',
              transitionDuration: 0,
            },
          ],
        },
      ],
    },
    {
      guid: id(2, 30),
      parentIndex: { guid: id(2, 3), position: '!' },
      type: 'RECTANGLE',
      name: 'Knob',
      size: { x: 24, y: 24 },
      transform: matrix(36, 4),
      fillPaints: solid(1, 1, 1),
      visible: true,
      opacity: 1,
    },
    {
      guid: id(2, 4),
      parentIndex: { guid: id(2, 1), position: '#' },
      type: 'SYMBOL',
      name: 'State=Hover',
      size: { x: 64, y: 32 },
      transform: matrix(160, 8),
      fillPaints: solid(0.7, 0.74, 0.8),
      visible: true,
      opacity: 1,
    },
    {
      guid: id(2, 40),
      parentIndex: { guid: id(2, 4), position: '!' },
      type: 'RECTANGLE',
      name: 'Knob',
      size: { x: 24, y: 24 },
      transform: matrix(12, 4),
      fillPaints: solid(1, 1, 1),
      visible: true,
      opacity: 1,
    },
    // Screen 1
    {
      guid: id(1, 100),
      parentIndex: { guid: id(0, 1), position: '"' },
      type: 'FRAME',
      name: 'Home Screen',
      size: { x: 360, y: 280 },
      transform: matrix(0, 0),
      fillPaints: solid(0.98, 0.98, 0.99),
      visible: true,
      opacity: 1,
      prototypeStartingPoint: { name: 'Main Flow', description: '', position: '!' },
    },
    // Instance of Toggle on Screen 1
    {
      guid: id(1, 101),
      parentIndex: { guid: id(1, 100), position: '!' },
      type: 'INSTANCE',
      name: 'Primary Toggle',
      size: { x: 64, y: 32 },
      transform: matrix(24, 24),
      symbolData: { symbolID: id(2, 2) },
      visible: true,
      opacity: 1,
    },
    // Action button with SET_VARIABLE + CONDITIONAL + SET_VARIABLE_MODE
    {
      guid: id(1, 102),
      parentIndex: { guid: id(1, 100), position: '"' },
      type: 'RECTANGLE',
      name: 'Step Action',
      size: { x: 120, y: 36 },
      transform: matrix(24, 80),
      fillPaints: solid(0.2, 0.2, 0.25),
      visible: true,
      opacity: 1,
      prototypeInteractions: [
        {
          id: id(8, 10),
          event: { interactionType: 'ON_CLICK' },
          actions: [
            {
              connectionType: 'SET_VARIABLE',
              targetVariable: { id: { guid: id(9, 2) } },
              targetVariableData: {
                dataType: 'EXPRESSION',
                resolvedDataType: 'FLOAT',
                value: {
                  expressionValue: {
                    expressionFunction: 'ADDITION',
                    expressionArguments: [
                      { dataType: 'ALIAS', resolvedDataType: 'FLOAT', value: { alias: { guid: id(9, 2) } } },
                      { dataType: 'FLOAT', resolvedDataType: 'FLOAT', value: { floatValue: 1 } },
                    ],
                  },
                },
              },
            },
            {
              connectionType: 'CONDITIONAL',
              conditionalActions: [
                {
                  condition: {
                    dataType: 'EXPRESSION',
                    resolvedDataType: 'BOOLEAN',
                    value: {
                      expressionValue: {
                        expressionFunction: 'GREATER_THAN_OR_EQUAL',
                        expressionArguments: [
                          { dataType: 'ALIAS', resolvedDataType: 'FLOAT', value: { alias: { guid: id(9, 2) } } },
                          { dataType: 'FLOAT', resolvedDataType: 'FLOAT', value: { floatValue: 2 } },
                        ],
                      },
                    },
                  },
                  actions: [
                    {
                      connectionType: 'SET_VARIABLE',
                      targetVariable: { id: { guid: id(9, 3) } },
                      targetVariableData: {
                        dataType: 'BOOLEAN',
                        resolvedDataType: 'BOOLEAN',
                        value: { boolValue: true },
                      },
                    },
                    {
                      connectionType: 'SET_VARIABLE',
                      targetVariable: { id: { guid: id(9, 4) } },
                      targetVariableData: {
                        dataType: 'STRING',
                        resolvedDataType: 'STRING',
                        value: { textValue: 'Unlocked' },
                      },
                    },
                    {
                      connectionType: 'INTERNAL_NODE',
                      navigationType: 'NAVIGATE',
                      transitionNodeID: id(1, 200),
                      transitionType: 'INSTANT_TRANSITION',
                      transitionDuration: 0,
                      transitionResetInteractiveComponents: false,
                    },
                  ],
                },
                {
                  actions: [
                    {
                      connectionType: 'SET_VARIABLE_MODE',
                      targetVariableSetID: { guid: id(9, 1) },
                      targetVariableModeID: id(9, 11),
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
    // Open Overlay button on Screen 1
    {
      guid: id(1, 103),
      parentIndex: { guid: id(1, 100), position: '#' },
      type: 'RECTANGLE',
      name: 'Open Modal',
      size: { x: 100, y: 32 },
      transform: matrix(24, 132),
      fillPaints: solid(0.3, 0.5, 0.9),
      visible: true,
      opacity: 1,
      prototypeInteractions: [
        {
          id: id(8, 11),
          event: { interactionType: 'ON_CLICK' },
          actions: [
            {
              connectionType: 'INTERNAL_NODE',
              navigationType: 'OVERLAY',
              transitionNodeID: id(1, 300),
              transitionType: 'DISSOLVE',
              transitionDuration: 0.15,
              overlayRelativePosition: { x: 40, y: 50 },
            },
          ],
        },
      ],
    },
    // Safe external link button on Screen 1
    {
      guid: id(1, 104),
      parentIndex: { guid: id(1, 100), position: '$' },
      type: 'RECTANGLE',
      name: 'Docs Link',
      size: { x: 100, y: 32 },
      transform: matrix(140, 132),
      fillPaints: solid(0.1, 0.65, 0.45),
      visible: true,
      opacity: 1,
      prototypeInteractions: [
        {
          id: id(8, 12),
          event: { interactionType: 'ON_CLICK' },
          actions: [
            {
              connectionType: 'URL',
              connectionURL: 'https://figma.com/proto/1509-spec',
              openUrlInNewTab: true,
            },
          ],
        },
      ],
    },
    // Unsafe / unsupported layer on Screen 1 -> must stay inert prototypeFlow receipt
    {
      guid: id(1, 105),
      parentIndex: { guid: id(1, 100), position: '%' },
      type: 'RECTANGLE',
      name: 'Blocked Reactions',
      size: { x: 100, y: 32 },
      transform: matrix(24, 180),
      fillPaints: solid(0.85, 0.25, 0.25),
      visible: true,
      opacity: 1,
      prototypeInteractions: [
        {
          id: id(8, 13),
          event: { interactionType: 'ON_CLICK' },
          actions: [{ connectionType: 'URL', connectionURL: 'javascript:alert(1)' }],
        },
        {
          id: id(8, 14),
          event: { interactionType: 'ON_CLICK' },
          actions: [{ connectionType: 'UPDATE_MEDIA_RUNTIME', mediaAction: 'SET_PLAYBACK_RATE', mediaPlaybackRate: 2 }],
        },
      ],
    },
    // Screen 2 (with Reset Interactive Components navigation vs Back)
    {
      guid: id(1, 200),
      parentIndex: { guid: id(0, 1), position: '#' },
      type: 'FRAME',
      name: 'Detail Screen',
      size: { x: 360, y: 280 },
      transform: matrix(420, 0),
      fillPaints: solid(0.95, 0.97, 1),
      visible: true,
      opacity: 1,
    },
    {
      guid: id(1, 201),
      parentIndex: { guid: id(1, 200), position: '!' },
      type: 'RECTANGLE',
      name: 'Keep State Back',
      size: { x: 120, y: 32 },
      transform: matrix(24, 24),
      fillPaints: solid(0.3, 0.3, 0.35),
      visible: true,
      opacity: 1,
      prototypeInteractions: [
        {
          id: id(8, 20),
          event: { interactionType: 'ON_CLICK' },
          actions: [{ connectionType: 'BACK', transitionType: 'INSTANT_TRANSITION' }],
        },
      ],
    },
    {
      guid: id(1, 202),
      parentIndex: { guid: id(1, 200), position: '"' },
      type: 'RECTANGLE',
      name: 'Reset State Home',
      size: { x: 140, y: 32 },
      transform: matrix(24, 72),
      fillPaints: solid(0.8, 0.35, 0.2),
      visible: true,
      opacity: 1,
      prototypeInteractions: [
        {
          id: id(8, 21),
          event: { interactionType: 'ON_CLICK' },
          actions: [
            {
              connectionType: 'INTERNAL_NODE',
              navigationType: 'NAVIGATE',
              transitionNodeID: id(1, 100),
              transitionType: 'INSTANT_TRANSITION',
              transitionDuration: 0,
              transitionResetInteractiveComponents: true,
            },
          ],
        },
      ],
    },
    // Overlay 1 & Overlay 2 (for SWAP)
    {
      guid: id(1, 300),
      parentIndex: { guid: id(0, 1), position: '$' },
      type: 'FRAME',
      name: 'Overlay Step 1',
      size: { x: 200, y: 140 },
      transform: matrix(0, 340),
      fillPaints: solid(1, 1, 1),
      visible: true,
      opacity: 1,
    },
    {
      guid: id(1, 301),
      parentIndex: { guid: id(1, 300), position: '!' },
      type: 'RECTANGLE',
      name: 'Swap To Step 2',
      size: { x: 140, y: 36 },
      transform: matrix(30, 52),
      fillPaints: solid(0.25, 0.45, 0.9),
      visible: true,
      opacity: 1,
      prototypeInteractions: [
        {
          id: id(8, 30),
          event: { interactionType: 'ON_CLICK' },
          actions: [
            {
              connectionType: 'INTERNAL_NODE',
              navigationType: 'SWAP',
              transitionNodeID: id(1, 310),
              transitionType: 'INSTANT_TRANSITION',
              transitionDuration: 0,
            },
          ],
        },
      ],
    },
    {
      guid: id(1, 310),
      parentIndex: { guid: id(0, 1), position: '%' },
      type: 'FRAME',
      name: 'Overlay Step 2',
      size: { x: 220, y: 150 },
      transform: matrix(240, 340),
      fillPaints: solid(0.96, 1, 0.96),
      visible: true,
      opacity: 1,
    },
  ]

  const encodedMessage = compiled.encodeMessage({
    type: 'JOIN_START',
    sessionID: 1,
    ackID: 0,
    nodeChanges,
  })
  const msgCompressed = deflateRawSync(encodedMessage)
  const canvas = new Uint8Array(12 + 4 + schemaCompressed.length + 4 + msgCompressed.length)
  canvas.set(header, 0)
  const outView = new DataView(canvas.buffer)
  outView.setUint32(12, schemaCompressed.length, true)
  canvas.set(schemaCompressed, 16)
  outView.setUint32(16 + schemaCompressed.length, msgCompressed.length, true)
  canvas.set(msgCompressed, 20 + schemaCompressed.length)
  return zipSync({
    'canvas.fig': canvas,
    'meta.json': strToU8(JSON.stringify({ file_name: 'Prototype 1509' })),
  })
}

test('URL scheme validator admits only https, http, and mailto and rejects unsafe protocols', () => {
  expect(normalizeSafePrototypeUrl('  https://figma.com/file/abc?x=1#s  ')).toBe('https://figma.com/file/abc?x=1#s')
  expect(normalizeSafePrototypeUrl('HTTP://localhost:5173/demo')).toBe('http://localhost:5173/demo')
  expect(normalizeSafePrototypeUrl('MAILTO:design@example.com?subject=Spec')).toBe('mailto:design@example.com?subject=Spec')
  expect(isSafePrototypeUrl('https://example.com')).toBe(true)

  for (const unsafe of [
    '',
    'javascript:alert(1)',
    'JAVASCRIPT:alert(document.cookie)',
    'java\nscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'vbscript:msgbox(1)',
    'blob:https://example.com/uuid',
    'https://',
    'mailto:',
    'mailto://evil.example',
    '//evil.example/path',
    'custom-os-app://open',
  ]) {
    expect(normalizeSafePrototypeUrl(unsafe)).toBeUndefined()
    expect(isSafePrototypeUrl(unsafe)).toBe(false)
  }
})

test('end-to-end binary .fig import -> interactive component CHANGE_TO, SWAP_OVERLAY, OPEN_URL, SET_VARIABLE, SET_VARIABLE_MODE, CONDITIONAL -> Editor undo/redo -> .fd save & reopen', () => {
  const figBytes = buildBinaryFigWithPrototype1509()
  const imported = importFig(figBytes)
  validateDocument(imported.document)

  // Partial status + explicit import warnings because Blocked Reactions has unsafe javascript: URL + media action
  expect(imported.warnings.some(w => w.includes('不安全或不支持的外部链接协议'))).toBe(true)
  expect(imported.warnings.some(w => w.includes('媒体运行时动作暂不支持'))).toBe(true)

  const editor = new Editor(imported.document)
  try {
    const doc = editor.state.doc
    const byName = (name: string) => Object.values(doc.nodes).find(n => n.name === name && !n.instanceOrigin && !n.instance)!
    const home = byName('Home Screen')
    const detail = byName('Detail Screen')
    const toggleInstance = Object.values(doc.nodes).find(n => !!n.instance && !n.instanceOrigin)!
    const stepBtn = byName('Step Action')
    const openModalBtn = byName('Open Modal')
    const docsLinkBtn = byName('Docs Link')
    const blockedBtn = byName('Blocked Reactions')
    const keepBackBtn = byName('Keep State Back')
    const resetHomeBtn = byName('Reset State Home')
    const overlay1 = byName('Overlay Step 1')
    const swapBtn = byName('Swap To Step 2')
    const overlay2 = byName('Overlay Step 2')
    const variantOff = Object.values(doc.nodes).find(n => !!n.component && n.name === 'State=Off')!
    const variantOn = Object.values(doc.nodes).find(n => !!n.component && n.name === 'State=On')!
    const variantHover = Object.values(doc.nodes).find(n => !!n.component && n.name === 'State=Hover')!

    // Unsafe reactions must NOT exist in live prototype.interactions, only in inert nodeMetadata.prototypeFlow
    expect(doc.prototype?.interactions[blockedBtn.id]).toBeUndefined()
    const nodeMeta = doc.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings?: { prototypeFlow?: string } }> | undefined
    const blockedReceipt = JSON.parse(nodeMeta?.[blockedBtn.id]?.bindings?.prototypeFlow ?? '[]')
    expect(blockedReceipt).toHaveLength(2)
    expect(blockedReceipt[0].connectionType).toBe('URL')
    expect(blockedReceipt[1].connectionType).toBe('UPDATE_MEDIA_RUNTIME')

    // Instance inherits playable interactions from its active variant component
    expect(effectivePrototypeInteractions(doc, toggleInstance.id).length).toBeGreaterThanOrEqual(2)

    let state = initialPrototype(doc)
    expect(state.current).toBe(home.id)

    // 1. While hovering -> CHANGE_TO State=Hover, then leave -> reverts to State=Off without changing frame!
    state = prototypeEvent(doc, state, toggleInstance.id, 'while-hovering')
    expect(state.current).toBe(home.id)
    expect(state.instanceStates?.[toggleInstance.id]).toBe(variantHover.id)
    expect(prototypeDocument(doc, state).nodes[toggleInstance.id].instance?.componentId).toBe(variantHover.id)

    state = endPrototypeMaintainedTrigger(doc, state, toggleInstance.id, 'while-hovering')
    expect(state.current).toBe(home.id)
    expect(state.instanceStates?.[toggleInstance.id]).toBe(variantOff.id)

    // 2. Click Toggle -> CHANGE_TO State=On (with Smart Animate plan), stays on Home Screen
    state = prototypeEvent(doc, state, toggleInstance.id, 'click')
    expect(state.current).toBe(home.id)
    expect(state.instanceStates?.[toggleInstance.id]).toBe(variantOn.id)
    expect(state.transitionMs).toBe(200)
    expect(state.transition?.from).toBe(variantOff.id)
    expect(state.transition?.to).toBe(variantOn.id)
    expect(state.transition?.magicMove.length).toBeGreaterThan(0)

    // 3. First click on Step Action: Count becomes 1 (< 2) -> else branch runs SET_VARIABLE_MODE Theme=Dark!
    expect(variableValue(prototypeDocument(doc, state).designSystem!, '9:5')).toBe(4)
    state = prototypeEvent(doc, state, stepBtn.id, 'click')
    expect(state.current).toBe(home.id)
    expect(state.values['9:2']).toBe(1)
    expect(state.activeModes?.['theme-collection']).toBe('Dark')
    expect(variableValue(prototypeDocument(doc, state).designSystem!, '9:5')).toBe(16)

    // 4. Open Overlay Step 1 (manual position x=40, y=50), then SWAP_OVERLAY -> Overlay Step 2 preserving position
    state = prototypeEvent(doc, state, openModalBtn.id, 'click')
    expect(state.overlays).toEqual([overlay1.id])
    expect(state.overlayPositions?.[0]).toMatchObject({ origin: 'manual', x: 40, y: 50 })

    state = prototypeEvent(doc, state, swapBtn.id, 'click')
    expect(state.overlays).toEqual([overlay2.id])
    expect(state.overlayPositions?.[0]).toMatchObject({ origin: 'manual', x: 40, y: 50 })

    // Close overlay, trigger safe OPEN_URL -> sets controlled pendingLink without auto-launching
    state = prototypeEvent(doc, state, overlay2.id, 'click', { trigger: 'click', actions: [{ kind: 'close-overlay' }] })
    expect(state.overlays).toEqual([])
    state = prototypeEvent(doc, state, docsLinkBtn.id, 'click')
    expect(state.pendingLink).toMatchObject({
      url: 'https://figma.com/proto/1509-spec',
      openInNewTab: true,
    })

    // 5. Dark mode now has its own Count value (0 -> 1). One more click reaches
    // 2 (>= 2) -> then branch sets Unlocked=true, Status='Unlocked', and navigates
    // to Detail Screen (transitionResetInteractiveComponents: false). The Light
    // write (1) must not leak into Dark mode.
    state = prototypeEvent(doc, state, stepBtn.id, 'click')
    expect(state.current).toBe(home.id)
    expect(variableValue(prototypeDocument(doc, state).designSystem!, '9:2')).toBe(1)
    expect(state.values['9:3']).not.toBe(true)
    state = prototypeEvent(doc, state, stepBtn.id, 'click')
    expect(variableValue(prototypeDocument(doc, state).designSystem!, '9:2')).toBe(2)
    expect(state.values['9:3']).toBe(true)
    expect(state.values['9:4']).toBe('Unlocked')
    expect(state.current).toBe(detail.id)
    // Toggle state on Home Screen is preserved because transitionResetInteractiveComponents was false
    expect(state.instanceStates?.[toggleInstance.id]).toBe(variantOn.id)

    // Back without reset -> Home Screen still has Toggle=On!
    state = prototypeEvent(doc, state, keepBackBtn.id, 'click')
    expect(state.current).toBe(home.id)
    expect(state.instanceStates?.[toggleInstance.id]).toBe(variantOn.id)

    // Navigate again to Detail Screen, then click Reset State Home (transitionResetInteractiveComponents: true) -> Toggle resets to State=Off!
    state = prototypeEvent(doc, state, stepBtn.id, 'click')
    expect(state.current).toBe(detail.id)
    state = prototypeEvent(doc, state, resetHomeBtn.id, 'click')
    expect(state.current).toBe(home.id)
    expect(state.instanceStates?.[toggleInstance.id]).toBeUndefined()
    expect(prototypeDocument(doc, state).nodes[toggleInstance.id].instance?.componentId).toBe(variantOff.id)

    // 6. Editor transaction + Undo / Redo + .fd binary save & reopen
    const mailLinkBtn = node('rectangle', 24, 224, 100, 28)
    mailLinkBtn.name = 'Contact Mail'
    const commit = editor.change('Add mailto link reaction', draft => {
      draft.nodes[mailLinkBtn.id] = mailLinkBtn
      draft.nodes[home.id].children.push(mailLinkBtn.id)
      draft.prototype!.interactions[mailLinkBtn.id] = [
        {
          trigger: 'click',
          actions: [{ kind: 'open-link', url: 'mailto:team@futureox.design?subject=Proto1509', openInNewTab: false }],
        },
      ]
    })
    expect(commit.status).toBe('committed')
    expect(editor.state.doc.prototype?.interactions[mailLinkBtn.id]?.[0].actions[0]).toMatchObject({
      kind: 'open-link',
      url: 'mailto:team@futureox.design?subject=Proto1509',
      openInNewTab: false,
    })

    editor.undo()
    expect(editor.state.doc.nodes[mailLinkBtn.id]).toBeUndefined()
    expect(editor.state.doc.prototype?.interactions[mailLinkBtn.id]).toBeUndefined()

    editor.redo()
    expect(editor.state.doc.prototype?.interactions[mailLinkBtn.id]?.[0].actions[0].kind).toBe('open-link')

    const fdBytes = binfmt_encode(JSON.stringify(editor.state.doc))
    const reopenedDoc = validateDocument(JSON.parse(binfmt_decode(fdBytes)))
    const reopenedEditor = new Editor(reopenedDoc)
    try {
      let reopenedState = initialPrototype(reopenedEditor.state.doc)
      reopenedState = prototypeEvent(reopenedEditor.state.doc, reopenedState, toggleInstance.id, 'click')
      expect(reopenedState.instanceStates?.[toggleInstance.id]).toBe(variantOn.id)
      reopenedState = prototypeEvent(reopenedEditor.state.doc, reopenedState, mailLinkBtn.id, 'click')
      expect(reopenedState.pendingLink).toMatchObject({
        url: 'mailto:team@futureox.design?subject=Proto1509',
        openInNewTab: false,
      })
    } finally {
      reopenedEditor.dispose()
    }
  } finally {
    editor.dispose()
  }
})

test('nested interactive component instances preserve overrides and nested variant states across outer CHANGE_TO switches', () => {
  const d = blank('Nested Interactive')
  d.schemaVersion = 20
  d.designSystem = emptySystem()

  // Inner Component Set: Chip (Active=No, Active=Yes)
  const chipSet = node('section', 0, -200, 200, 80)
  chipSet.componentSet = true
  chipSet.name = 'Chip Set'
  const chipOff = node('frame', 8, 8, 72, 28)
  chipOff.name = 'Chip / No'
  chipOff.component = { variants: { Active: 'No' }, properties: {} }
  const chipOffLabel = node('text', 8, 4, 56, 20)
  chipOffLabel.name = 'Label'
  chipOffLabel.text = 'Default'
  chipOff.children = [chipOffLabel.id]

  const chipOn = node('frame', 96, 8, 72, 28)
  chipOn.name = 'Chip / Yes'
  chipOn.component = { variants: { Active: 'Yes' }, properties: {} }
  const chipOnLabel = node('text', 8, 4, 56, 20)
  chipOnLabel.name = 'Label'
  chipOnLabel.text = 'Default'
  chipOn.children = [chipOnLabel.id]
  chipSet.children = [chipOff.id, chipOn.id]

  // Outer Component Set: Card (Mode=Compact, Mode=Expanded)
  const cardSet = node('section', 240, -200, 420, 140)
  cardSet.componentSet = true
  cardSet.name = 'Card Set'
  const cardCompact = node('frame', 8, 8, 180, 90)
  cardCompact.name = 'Card / Compact'
  cardCompact.component = { variants: { Mode: 'Compact' }, properties: {} }
  const cardCompactTitle = node('text', 12, 10, 140, 24)
  cardCompactTitle.name = 'Title'
  cardCompactTitle.text = 'Card Title'
  const cardCompactChip = node('frame', 12, 44, 72, 28)
  cardCompactChip.name = 'Nested Chip'
  cardCompactChip.instance = { componentId: chipOff.id, overrides: {}, propertyValues: {} }
  cardCompact.children = [cardCompactTitle.id, cardCompactChip.id]

  const cardExpanded = node('frame', 210, 8, 180, 120)
  cardExpanded.name = 'Card / Expanded'
  cardExpanded.component = { variants: { Mode: 'Expanded' }, properties: {} }
  const cardExpandedTitle = node('text', 12, 10, 140, 24)
  cardExpandedTitle.name = 'Title'
  cardExpandedTitle.text = 'Card Title'
  const cardExpandedChip = node('frame', 12, 56, 72, 28)
  cardExpandedChip.name = 'Nested Chip'
  cardExpandedChip.instance = { componentId: chipOff.id, overrides: {}, propertyValues: {} }
  cardExpanded.children = [cardExpandedTitle.id, cardExpandedChip.id]
  cardSet.children = [cardCompact.id, cardExpanded.id]

  // Screen with an instance of Card / Compact and custom overrides
  const screen = node('frame', 0, 0, 320, 240)
  screen.name = 'Workspace'
  const cardInstance = node('frame', 20, 20, 180, 90)
  cardInstance.name = 'Placed Card'
  cardInstance.instance = {
    componentId: cardCompact.id,
    overrides: {
      [cardCompactTitle.id]: { text: 'Custom Header' },
      [`${cardCompactChip.id}/${chipOffLabel.id}`]: { text: 'Pinned Tag' },
    },
    propertyValues: {},
  }
  screen.children = [cardInstance.id]

  for (const item of [
    chipSet, chipOff, chipOffLabel, chipOn, chipOnLabel,
    cardSet, cardCompact, cardCompactTitle, cardCompactChip,
    cardExpanded, cardExpandedTitle, cardExpandedChip,
    screen, cardInstance,
  ]) {
    d.nodes[item.id] = item
  }
  d.pages[0].children = [chipSet.id, cardSet.id, screen.id]
  d.prototype = {
    startNode: screen.id,
    interactions: {
      [chipOff.id]: [{ trigger: 'click', actions: [{ kind: 'change-to', target: chipOn.id, transitionStyle: 'none' }] }],
      [chipOn.id]: [{ trigger: 'click', actions: [{ kind: 'change-to', target: chipOff.id, transitionStyle: 'none' }] }],
      [cardCompact.id]: [{ trigger: 'click', actions: [{ kind: 'change-to', target: cardExpanded.id, transitionStyle: 'dissolve', durationMs: 150 }] }],
    },
  }

  const editor = new Editor(d)
  try {
    const resolvedDoc = editor.state.doc
    const nestedChipNode = Object.values(resolvedDoc.nodes).find(
      n => n.instanceOrigin?.owner === cardInstance.id && n.instance?.componentId === chipOff.id,
    )!
    expect(nestedChipNode).toBeDefined()

    // 1. Click nested chip -> switches nested chip to Chip / Yes
    let state = initialPrototype(resolvedDoc)
    state = prototypeEvent(resolvedDoc, state, nestedChipNode.id, 'click')
    expect(state.current).toBe(screen.id)

    // 2. Click outer card -> switches Card / Compact to Card / Expanded while preserving BOTH Custom Header AND nested Chip / Yes + Pinned Tag!
    state = prototypeEvent(resolvedDoc, state, cardInstance.id, 'click')
    expect(state.current).toBe(screen.id)
    expect(state.transitionStyle).toBe('dissolve')

    const materializedEditor = new Editor(prototypeDocument(resolvedDoc, state))
    try {
      const afterNodes = Object.values(materializedEditor.state.doc.nodes).filter(
        n => n.instanceOrigin?.owner === cardInstance.id,
      )
      expect(materializedEditor.state.doc.nodes[cardInstance.id].instance?.componentId).toBe(cardExpanded.id)
      expect(afterNodes.some(n => n.kind === 'text' && n.text === 'Custom Header')).toBe(true)
      expect(afterNodes.some(n => n.instance?.componentId === chipOn.id)).toBe(true)
      expect(afterNodes.some(n => n.kind === 'text' && n.text === 'Pinned Tag')).toBe(true)
    } finally {
      materializedEditor.dispose()
    }
  } finally {
    editor.dispose()
  }
})

test('mounted PrototypePlayer renders interactive component hotspots, swaps overlays, and gates open-link behind explicit confirmation', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  const globals = ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'Element', 'Node', 'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'localStorage'] as const
  for (const key of globals) {
    const val = key === 'window' ? dom.window : dom.window[key] ?? dom.window.MouseEvent
    vi.stubGlobal(key, val)
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  dom.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  const openSpy = vi.fn()
  dom.window.open = openSpy

  const d = blank('Mounted Player')
  d.schemaVersion = 37
  const set = node('section', 0, -160, 200, 80)
  set.componentSet = true
  const vOff = node('frame', 8, 8, 80, 32)
  vOff.name = 'Switch Off'
  vOff.component = { variants: { On: 'false' }, properties: {} }
  const vOn = node('frame', 96, 8, 80, 32)
  vOn.name = 'Switch On'
  vOn.component = { variants: { On: 'true' }, properties: {} }
  vOn.fills = [{ ...paint('#2563eb'), opacity: 1 }]
  set.children = [vOff.id, vOn.id]

  const screen = node('frame', 0, 0, 320, 240)
  screen.name = 'Player Home'
  const inst = node('frame', 20, 20, 80, 32)
  inst.name = 'Interactive Switch'
  inst.instance = { componentId: vOff.id, overrides: {}, propertyValues: {} }
  const openOverlayBtn = node('rectangle', 20, 70, 100, 32)
  openOverlayBtn.name = 'Show Sheet 1'
  const linkBtn = node('rectangle', 20, 120, 100, 32)
  linkBtn.name = 'Visit Spec'
  screen.children = [inst.id, openOverlayBtn.id, linkBtn.id]

  const sheet1 = node('frame', 360, 0, 180, 120)
  sheet1.name = 'Sheet 1'
  const swapSheetBtn = node('rectangle', 20, 40, 140, 32)
  swapSheetBtn.name = 'Swap Sheet 2'
  sheet1.children = [swapSheetBtn.id]

  const sheet2 = node('frame', 560, 0, 180, 120)
  sheet2.name = 'Sheet 2'
  const closeSheetBtn = node('rectangle', 20, 40, 140, 32)
  closeSheetBtn.name = 'Close Sheet 2'
  sheet2.children = [closeSheetBtn.id]

  for (const item of [set, vOff, vOn, screen, inst, openOverlayBtn, linkBtn, sheet1, swapSheetBtn, sheet2, closeSheetBtn]) {
    d.nodes[item.id] = item
  }
  d.pages[0].children = [set.id, screen.id, sheet1.id, sheet2.id]
  d.prototype = {
    startNode: screen.id,
    interactions: {
      [vOff.id]: [{ trigger: 'click', actions: [{ kind: 'change-to', target: vOn.id, transitionStyle: 'none' }] }],
      [vOn.id]: [{ trigger: 'click', actions: [{ kind: 'change-to', target: vOff.id, transitionStyle: 'none' }] }],
      [openOverlayBtn.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: sheet1.id }] }],
      [swapSheetBtn.id]: [{ trigger: 'click', actions: [{ kind: 'swap-overlay', target: sheet2.id, transitionStyle: 'none' }] }],
      [closeSheetBtn.id]: [{ trigger: 'click', actions: [{ kind: 'close-overlay' }] }],
      [linkBtn.id]: [{ trigger: 'click', actions: [{ kind: 'open-link', url: 'https://example.com/1509', openInNewTab: true }] }],
    },
  }

  const editor = new Editor(d)
  const confirmedLinks: Array<{ url: string; openInNewTab: boolean }> = []
  const host = dom.window.document.createElement('div')
  dom.window.document.body.appendChild(host)
  const root = createRoot(host)
  try {
    await act(async () => {
      root.render(
        React.createElement(PrototypePlayer, {
          document: editor.state.doc,
          inline: true,
          onClose: () => {},
          onOpenExternalLink: link => confirmedLinks.push(link),
        }),
      )
    })

    // Hotspot for the interactive component instance is rendered via inherited variant interaction,
    // and clicking it switches the rendered variant from "Switch Off" to "Switch On" in place!
    const switchHotspot = host.querySelector('button[aria-label="Switch Off"]') as HTMLButtonElement
    expect(switchHotspot).not.toBeNull()
    await act(async () => {
      switchHotspot.click()
    })
    expect(host.querySelector('button[aria-label="Switch On"]')).not.toBeNull()

    // Open Sheet 1 overlay -> Swap to Sheet 2 overlay -> Close Sheet 2 overlay
    const openBtn = host.querySelector('button[aria-label="Show Sheet 1"]') as HTMLButtonElement
    await act(async () => {
      openBtn.click()
    })
    expect(host.querySelectorAll('.prototype-overlay')).toHaveLength(1)
    const swapHotspot = host.querySelector('button[aria-label="Swap Sheet 2"]') as HTMLButtonElement
    expect(swapHotspot).not.toBeNull()
    await act(async () => {
      swapHotspot.click()
    })
    expect(host.querySelectorAll('.prototype-overlay')).toHaveLength(1)
    const closeHotspot = host.querySelector('button[aria-label="Close Sheet 2"]') as HTMLButtonElement
    expect(closeHotspot).not.toBeNull()
    await act(async () => {
      closeHotspot.click()
    })
    expect(host.querySelectorAll('.prototype-overlay')).toHaveLength(0)

    // External link requires explicit confirmation — never auto-opens
    const visitHotspot = host.querySelector('button[aria-label="Visit Spec"]') as HTMLButtonElement
    await act(async () => {
      visitHotspot.click()
    })
    expect(openSpy).not.toHaveBeenCalled()
    expect(confirmedLinks).toEqual([])
    const prompt = host.querySelector('[data-testid="prototype-open-link-prompt"]') as HTMLElement
    expect(prompt).not.toBeNull()
    expect(prompt.textContent).toContain('https://example.com/1509')

    // Cancel dismisses without opening
    const buttons = Array.from(prompt.querySelectorAll('button'))
    await act(async () => {
      buttons[1].click()
    })
    expect(host.querySelector('[data-testid="prototype-open-link-prompt"]')).toBeNull()
    expect(confirmedLinks).toEqual([])

    // Trigger again and confirm -> invokes controlled callback
    await act(async () => {
      visitHotspot.click()
    })
    const promptAgain = host.querySelector('[data-testid="prototype-open-link-prompt"]') as HTMLElement
    const confirmButton = promptAgain.querySelectorAll('button')[0] as HTMLButtonElement
    await act(async () => {
      confirmButton.click()
    })
    expect(confirmedLinks).toEqual([{ url: 'https://example.com/1509', openInNewTab: true }])
    expect(openSpy).not.toHaveBeenCalled()
  } finally {
    await act(async () => {
      root.unmount()
    })
    editor.dispose()
    vi.unstubAllGlobals()
  }
})
