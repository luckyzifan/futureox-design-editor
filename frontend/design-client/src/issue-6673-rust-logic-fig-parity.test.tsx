// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, test } from 'vitest'
import { PrototypeLogicBuilder } from './PrototypeLogicBuilder'
import { blank, node, validateDocument, type DesignDocument } from './model'
import { emptySystem, effectiveVariableModesForNode, variableValue } from './design-system'
import { initialPrototype, prototypeDocument, prototypeEvent, SPRING_PRESETS, type Interaction, type PrototypeAction } from './prototype'
import { evaluate, expressionType, parsePrototypeExpr, resolveNodeScopedModes, resolveOpenLinkUrl, validateLogicActions, type Expr } from './prototype-logic'
import { evaluateSpring, springSettlingDurationMs } from './prototype-spring-physics'
import { isPrototypeTrigger } from './prototype-triggers'
import { assembleFigPrototype } from './fig-prototype'
import { figExportSettings } from './import-fig-properties'
import { validatePrototype } from './automation/interactions'
import { readPrototypeDeviceOrientation } from './prototype-presentation'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function mountBuilder(doc: DesignDocument, event: Interaction, pageId?: string) {
  const mount = document.createElement('div')
  document.body.appendChild(mount)
  const changes: PrototypeAction[][] = []
  const root = createRoot(mount)
  act(() => root.render(<PrototypeLogicBuilder doc={doc} event={event} pageId={pageId} onChange={a => changes.push(a)} />))
  return { mount, changes, cleanup: () => { act(() => root.unmount()); mount.remove() } }
}

function appSelect(scope: ParentNode, label: string) {
  const trigger = scope.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)
  if (!trigger) throw new Error(`Missing combobox ${label}`)
  return trigger
}

function selectAppOption(trigger: HTMLButtonElement, value: string) {
  act(() => trigger.click())
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')].find(item => item.dataset.value === value)
  if (!option) throw new Error(`Missing option ${value}`)
  act(() => option.click())
}

function clickButton(scope: ParentNode, text: string, index = 0) {
  const btn = [...scope.querySelectorAll('button')].filter(b => b.textContent === text)[index]
  if (!btn) throw new Error(`Missing button ${text}`)
  act(() => btn.click())
}

function createDoc() {
  const d = blank('Issue 6673')
  d.schemaVersion = 39
  const screen = node('frame', 0, 0, 390, 844)
  screen.name = 'Screen'
  const cardA = node('frame', 10, 10, 150, 100)
  cardA.name = 'Card A'
  const labelA = node('text', 0, 0, 100, 20)
  labelA.name = 'Label A'
  cardA.children = [labelA.id]
  const cardB = node('frame', 180, 10, 150, 100)
  cardB.name = 'Card B'
  screen.children = [cardA.id, cardB.id]
  d.nodes = { [screen.id]: screen, [cardA.id]: cardA, [labelA.id]: labelA, [cardB.id]: cardB }
  d.pages[0].children = [screen.id]
  const system = emptySystem()
  system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark', 'HighContrast'], defaultMode: 'Light' }
  system.activeModes.theme = 'Light'
  system.variables = {
    count: { name: 'count', collection: 'theme', kind: 'number', values: { Light: 10, Dark: 20, HighContrast: 30 } },
    label: { name: 'label', collection: 'theme', kind: 'string', values: { Light: 'hello 😀', Dark: 'dark', HighContrast: 'hc' } },
    slug: { name: 'slug', collection: 'theme', kind: 'string', values: { Light: 'docs/guide', Dark: 'docs/dark', HighContrast: 'docs/hc' } },
    unsafeScheme: { name: 'unsafeScheme', collection: 'theme', kind: 'string', values: { Light: 'javascript:alert(1)', Dark: 'data:text/html,<h1>x</h1>', HighContrast: 'file:///etc/passwd' } },
    flag: { name: 'flag', collection: 'theme', kind: 'boolean', values: { Light: false, Dark: true, HighContrast: true } },
    surface: { name: 'surface', collection: 'theme', kind: 'color', values: { Light: '#ffffff', Dark: '#111111', HighContrast: '#000000' } },
  }
  d.designSystem = system
  return { d, screen, cardA, labelA, cardB }
}

describe('Issue #6673 Section I.1–I.2: triggers, spring physics, and ScrollTo alignment', () => {
  test('touch-down and touch-up triggers validate with schema 37 and hover/leave accept delayMs', () => {
    expect(isPrototypeTrigger('touch-down')).toBe(true)
    expect(isPrototypeTrigger('touch-up')).toBe(true)
    const { d, screen, cardA } = createDoc()
    d.prototype = {
      startNode: screen.id,
      interactions: {
        [cardA.id]: [
          { trigger: 'touch-down', actions: [{ kind: 'back' }] },
          { trigger: 'touch-up', actions: [{ kind: 'back' }] },
          { trigger: 'hover', delayMs: 250, actions: [{ kind: 'scroll-to', target: cardA.id, alignX: 'center', alignY: 'end' }] },
          { trigger: 'leave', delayMs: 120, actions: [{ kind: 'back' }] },
        ],
      },
    }
    expect(() => validateDocument(d)).not.toThrow()
    expect(() => validatePrototype(d, d.prototype)).not.toThrow()

    const state = prototypeEvent(d, initialPrototype(d), cardA.id, 'hover')
    expect(state.scrollTarget).toBe(cardA.id)
    expect(state.scrollAlign).toEqual({ alignX: 'center', alignY: 'end' })

    // Invalid alignX or alignX on non-scroll-to fails closed
    const badAlign = structuredClone(d)
    badAlign.prototype!.interactions[cardA.id][0].actions[0].alignX = 'center'
    expect(() => validateDocument(badAlign)).toThrow()
    expect(() => validatePrototype(badAlign, badAlign.prototype)).toThrow()
  })

  test('springSettlingDurationMs computes exact physics settling across damping regimes and initialVelocity', () => {
    const gentle = springSettlingDurationMs(SPRING_PRESETS.gentle)
    const quick = springSettlingDurationMs(SPRING_PRESETS.quick)
    const slow = springSettlingDurationMs(SPRING_PRESETS.slow)
    const critical = springSettlingDurationMs({ mass: 1, stiffness: 100, damping: 20 })
    const launched = springSettlingDurationMs({ ...SPRING_PRESETS.gentle, initialVelocity: 25 })

    expect(gentle).not.toBeNull()
    expect(quick).not.toBeNull()
    expect(slow).not.toBeNull()
    expect(critical).not.toBeNull()
    expect(launched).not.toBeNull()
    expect(quick as number).toBeLessThan(gentle as number)
    expect(gentle as number).toBeLessThan(slow as number)
    expect(launched as number).toBeGreaterThan(gentle as number)

    const settled = evaluateSpring(SPRING_PRESETS.gentle, (gentle as number) / 1000)
    expect(settled).not.toBeNull()
    expect(Math.abs((settled?.position ?? 0) - 1)).toBeLessThanOrEqual(0.002)
    expect(Math.abs(settled?.velocity ?? 1)).toBeLessThanOrEqual(0.01)

    // Invalid params fail closed
    expect(springSettlingDurationMs({ mass: 0, stiffness: 100, damping: 15 })).toBeNull()
    expect(springSettlingDurationMs({ mass: 1, stiffness: 100, damping: 15, initialVelocity: Number.NaN })).toBeNull()
    expect(springSettlingDurationMs({ mass: 1, stiffness: 100, damping: 15, initialVelocity: Number.POSITIVE_INFINITY })).toBeNull()
  })
})

describe('Issue #6673 Section I.3: else if, % / math & string functions, local SetVariableMode, and dynamic OpenLink', () => {
  test('% modulo and math/string built-in functions parse, typecheck, evaluate, and fail closed on modulo by zero', () => {
    const { d } = createDoc()
    const vars: Record<string, string | number | boolean> = { count: 10, label: 'hello 😀' }
    const read = (id: string) => vars[id]

    const modExpr = parsePrototypeExpr('count % 3')
    expect(expressionType(modExpr, d)).toBe('number')
    expect(evaluate(modExpr, read, { steps: 0 })).toBe(1)

    const divZero = parsePrototypeExpr('count % 0')
    expect(() => evaluate(divZero, read, { steps: 0 })).toThrow('modulo by zero')

    expect(evaluate(parsePrototypeExpr('round(3.6)'), read, { steps: 0 })).toBe(4)
    expect(evaluate(parsePrototypeExpr('round(-2.5)'), read, { steps: 0 })).toBe(-3)
    expect(evaluate(parsePrototypeExpr('floor(3.9)'), read, { steps: 0 })).toBe(3)
    expect(evaluate(parsePrototypeExpr('ceil(3.1)'), read, { steps: 0 })).toBe(4)
    expect(evaluate(parsePrototypeExpr('abs(-42.5)'), read, { steps: 0 })).toBe(42.5)
    expect(evaluate(parsePrototypeExpr('min(count, 4)'), read, { steps: 0 })).toBe(4)
    expect(evaluate(parsePrototypeExpr('max(count, 25)'), read, { steps: 0 })).toBe(25)
    expect(evaluate(parsePrototypeExpr('length(label)'), read, { steps: 0 })).toBe(7)

    const nested = parsePrototypeExpr('min(round(count % 4 + 2.6), length(label))')
    expect(expressionType(nested, d)).toBe('number')
    expect(evaluate(nested, read, { steps: 0 })).toBe(5)

    // Wrong arity / type / unknown func fail closed
    expect(() => expressionType({ kind: 'call', func: 'length', args: [{ kind: 'literal', value: 123 }] }, d)).toThrow('type')
    expect(() => expressionType({ kind: 'call', func: 'min', args: [{ kind: 'literal', value: 1 }] }, d)).toThrow('arity')
    expect(() => parsePrototypeExpr('eval(1)')).toThrow('Unknown prototype function')
  })

  test('elseIf chained conditionals evaluate in order and validate fail-closed', () => {
    const { d, screen, cardA } = createDoc()
    const chainAction: PrototypeAction = {
      kind: 'if',
      expression: parsePrototypeExpr('count == 1'),
      thenActions: [{ kind: 'set-variable', target: 'label', expression: { kind: 'literal', value: 'one' } }],
      elseIf: [
        {
          condition: parsePrototypeExpr('count == 2'),
          actions: [{ kind: 'set-variable', target: 'label', expression: { kind: 'literal', value: 'two' } }],
        },
        {
          condition: parsePrototypeExpr('count == 3'),
          actions: [{ kind: 'set-variable', target: 'label', expression: { kind: 'literal', value: 'three' } }],
        },
      ],
      elseActions: [{ kind: 'set-variable', target: 'label', expression: { kind: 'literal', value: 'other' } }],
    }
    d.prototype = { startNode: screen.id, interactions: { [cardA.id]: [{ trigger: 'click', actions: [chainAction] }] } }
    expect(() => validateDocument(d)).not.toThrow()

    for (const [input, expected] of [[1, 'one'], [2, 'two'], [3, 'three'], [9, 'other']] as const) {
      const start = { ...initialPrototype(d), values: { count: input } }
      const next = prototypeEvent(d, start, cardA.id, 'click')
      expect(next.values.label).toBe(expected)
    }

    // Bad condition type inside elseIf fails closed
    expect(() => validateLogicActions(d, [{
      kind: 'if',
      expression: { kind: 'literal', value: true },
      thenActions: [],
      elseIf: [{ condition: { kind: 'literal', value: 42 }, actions: [] }],
      elseActions: [],
    }])).toThrow('boolean')
  })

  test('local container-scoped SetVariableMode overrides only targetNodeId and its descendants', () => {
    const { d, screen, cardA, labelA, cardB } = createDoc()
    const scopedAction: PrototypeAction = {
      kind: 'set-variable',
      targetVariableSetId: 'theme',
      targetVariableModeId: 'Dark',
      targetNodeId: cardA.id,
    }
    d.prototype = { startNode: screen.id, interactions: { [cardA.id]: [{ trigger: 'click', actions: [scopedAction] }] } }
    expect(() => validateDocument(d)).not.toThrow()

    const state = prototypeEvent(d, initialPrototype(d), cardA.id, 'click')
    expect(state.activeModes).toBeUndefined()
    expect(state.nodeVariableModes?.[cardA.id]).toEqual({ theme: 'Dark' })

    // Scoped mode helper & materialized prototypeDocument show Dark on cardA & labelA, Light on cardB
    expect(resolveNodeScopedModes(d, cardA.id, state).theme).toBe('Dark')
    expect(resolveNodeScopedModes(d, labelA.id, state).theme).toBe('Dark')
    expect(resolveNodeScopedModes(d, cardB.id, state).theme).toBe('Light')

    const liveDoc = prototypeDocument(d, state)
    const sys = liveDoc.designSystem
    expect(sys).toBeDefined()
    if (sys) {
      expect(variableValue(sys, 'surface', effectiveVariableModesForNode(liveDoc, labelA.id))).toBe('#111111')
      expect(variableValue(sys, 'surface', effectiveVariableModesForNode(liveDoc, cardB.id))).toBe('#ffffff')
    }

    // Invalid targetNodeId fails closed
    expect(() => validateLogicActions(d, [{
      kind: 'set-variable',
      targetVariableSetId: 'theme',
      targetVariableModeId: 'Dark',
      targetNodeId: 'nonexistent-node',
    }])).toThrow('Missing prototype target node')
  })

  test('dynamic OpenLink linkParam evaluates safe URLs and rejects unsafe schemes fail-closed', () => {
    const { d, screen, cardA } = createDoc()
    const safeExpr: Expr = {
      kind: 'binary',
      op: 'concat',
      left: { kind: 'literal', value: 'https://example.com/' },
      right: { kind: 'variable', id: 'slug' },
    }
    d.prototype = {
      startNode: screen.id,
      interactions: {
        [cardA.id]: [{ trigger: 'click', actions: [{ kind: 'open-link', linkParam: safeExpr, openInNewTab: true }] }],
      },
    }
    expect(() => validateDocument(d)).not.toThrow()
    const next = prototypeEvent(d, initialPrototype(d), cardA.id, 'click')
    expect(next.pendingLink?.url).toBe('https://example.com/docs/guide')
    expect(next.pendingLink?.openInNewTab).toBe(true)

    // Runtime unsafe schemes from variables fail closed
    for (const bad of ['javascript:alert(1)', 'data:text/html,<script>x</script>', 'file:///etc/passwd', 'vbscript:msgbox(1)']) {
      expect(() => resolveOpenLinkUrl(
        { kind: 'open-link', linkParam: { kind: 'variable', id: 'unsafeScheme' } },
        () => bad,
        { steps: 0 },
      )).toThrow('http、https 或 mailto')
    }

    // Static unsafe scheme literal in linkParam rejected at validation time
    expect(() => validateLogicActions(d, [{
      kind: 'open-link',
      linkParam: { kind: 'literal', value: 'javascript:alert(1)' },
    }])).toThrow('Invalid or unsafe prototype link URL')
  })

  test('fig-prototype imports linkParam, prototypeBackgroundColor, CCW_90 rotation, elseIf, and scoped SetVariableMode', () => {
    const { d, screen, cardA } = createDoc()
    const records = new Map<string, unknown>([
      ['0:1', {
        type: 'CANVAS',
        prototypeDevice: { type: 'PRESET', presetIdentifier: 'APPLE_IPHONE_16_PRO', size: { x: 402, y: 874 }, rotation: 'CCW_90' },
        prototypeBackgroundColor: { r: 0.1, g: 0.2, b: 0.3, a: 1 },
      }],
      ['1:2', {
        type: 'FRAME',
        prototypeInteractions: [
          {
            event: { interactionType: 'TOUCH_DOWN' },
            actions: [{
              connectionType: 'URL',
              linkParam: {
                dataType: 'EXPRESSION',
                value: {
                  expressionValue: {
                    expressionFunction: 'ADDITION',
                    expressionArguments: [
                      { dataType: 'STRING', value: { textValue: 'https://example.com/' } },
                      { dataType: 'ALIAS', value: { alias: 'slug' } },
                    ],
                  },
                },
              },
              openUrlInNewTab: true,
            }],
          },
          {
            event: { interactionType: 'MOUSE_ENTER', transitionTimeout: 0.35 },
            actions: [
              {
                connectionType: 'SET_VARIABLE_MODE',
                targetVariableSetID: 'theme',
                targetVariableModeID: 'Dark',
                transitionNodeID: '1:3',
              },
              {
                connectionType: 'CONDITIONAL',
                conditionalActions: [
                  { condition: { dataType: 'BOOLEAN', value: { boolValue: false } }, actions: [{ connectionType: 'BACK' }] },
                  { condition: { dataType: 'BOOLEAN', value: { boolValue: true } }, actions: [{ connectionType: 'CLOSE' }] },
                  { actions: [{ connectionType: 'BACK' }] },
                ],
              },
            ],
          },
        ],
      }],
    ])
    const ids = new Map([['0:1', d.pages[0].id], ['1:2', screen.id], ['1:3', cardA.id]])
    const imported = assembleFigPrototype(d, records, ids)
    expect(imported.status).toBe('playable')
    expect(imported.receipts).toEqual([])
    expect(d.designSystem?.sketchContainers?.figCanvasPrototypeBackgrounds).toBeDefined()
    expect(readPrototypeDeviceOrientation(d, screen)).toBe('landscape')

    const events = d.prototype?.interactions[screen.id] ?? []
    expect(events[0].trigger).toBe('touch-down')
    expect(events[0].actions[0].kind).toBe('open-link')
    expect(events[0].actions[0].linkParam).toEqual({
      kind: 'binary',
      op: 'concat',
      left: { kind: 'literal', value: 'https://example.com/' },
      right: { kind: 'variable', id: 'slug' },
    })
    expect(events[1].trigger).toBe('hover')
    expect(events[1].delayMs).toBe(350)
    expect(events[1].actions[0].targetNodeId).toBe(cardA.id)
    expect(events[1].actions[1].elseIf).toHaveLength(1)
    expect(events[1].actions[1].elseIf?.[0].actions[0].kind).toBe('close-overlay')

    // Unsafe literal linkParam in FIG import still rejected to receipt
    const unsafeRecords = new Map<string, unknown>([
      ['1:2', {
        type: 'FRAME',
        prototypeInteractions: [{
          event: { interactionType: 'ON_CLICK' },
          actions: [{ connectionType: 'URL', linkParam: { dataType: 'STRING', value: { textValue: 'javascript:alert(1)' } } }],
        }],
      }],
    ])
    const unsafeImport = assembleFigPrototype(structuredClone(d), unsafeRecords, ids)
    expect(unsafeImport.status).toBe('unplayable')
    expect(unsafeImport.receipts).toHaveLength(1)

    // figExportSettings recognizes Kiwi svgIDMode: 'ALWAYS'
    const parsedExport = figExportSettings([{
      imageType: 'SVG',
      suffix: '',
      constraint: { type: 'CONTENT_SCALE', value: 1 },
      svgIDMode: 'ALWAYS',
      svgOutlineText: false,
      svgSimplifyStroke: false,
      contentsOnly: false,
      colorProfile: 'DISPLAY_P3_V4',
    }], true)
    expect(parsedExport.incomplete).toBe(false)
    expect(parsedExport.retainedFields?.[0].fields).toEqual({
      contentsOnly: false,
      colorProfile: 'DISPLAY_P3',
      svgIncludeId: true,
      svgOutlineText: false,
      svgSimplifyStroke: false,
    })
  })

  test('PrototypeLogicBuilder UI supports elseIf branches, % & built-in functions, scoped mode, and dynamic linkParam', () => {
    const { d, screen, cardA } = createDoc()
    const event: Interaction = {
      trigger: 'click',
      actions: [
        {
          kind: 'if',
          expression: { kind: 'literal', value: true },
          thenActions: [],
          elseActions: [],
        },
        {
          kind: 'set-variable',
          target: 'count',
          expression: { kind: 'binary', op: 'mod', left: { kind: 'variable', id: 'count' }, right: { kind: 'literal', value: 3 } },
        },
        {
          kind: 'set-variable',
          targetVariableSetId: 'theme',
          targetVariableModeId: 'Dark',
        },
        {
          kind: 'open-link',
          url: 'https://example.com',
        },
      ],
    }
    d.prototype = { startNode: screen.id, interactions: { [cardA.id]: [event] } }
    const view = mountBuilder(d, event, d.pages[0].id)
    try {
      // Add an else-if branch
      clickButton(view.mount, '添加否则如果')
      expect(view.mount.querySelector('[role="group"][aria-label="否则如果 1"]')).not.toBeNull()

      // Switch 2nd action's expression to a built-in function call (`min`)
      const fieldsets = [...view.mount.querySelectorAll('fieldset')]
      const exprKindTriggers = [...view.mount.querySelectorAll<HTMLButtonElement>('button[role="combobox"][aria-label="表达式类型"]')]
      const modExprTrigger = exprKindTriggers.find(el => el.dataset.value === 'binary')
      expect(modExprTrigger).toBeDefined()
      if (modExprTrigger) {
        selectAppOption(modExprTrigger, 'call')
        const fnTrigger = appSelect(view.mount, '函数名')
        selectAppOption(fnTrigger, 'min')
      }

      // Select local container scope for SetVariableMode
      selectAppOption(appSelect(view.mount, '模式作用域'), cardA.id)

      // Toggle OpenLink to dynamic expression
      selectAppOption(appSelect(view.mount, '链接来源'), 'dynamic')
      expect(fieldsets.length).toBeGreaterThan(0)

      clickButton(view.mount, '应用逻辑')
      expect(view.mount.querySelector('[role="alert"]')).toBeNull()
      expect(view.changes).toHaveLength(1)
      const applied = view.changes[0]
      expect(applied[0].elseIf).toHaveLength(1)
      expect(applied[1].expression).toEqual({
        kind: 'call',
        func: 'min',
        args: [{ kind: 'literal', value: 0 }, { kind: 'literal', value: 0 }],
      })
      expect(applied[2].targetNodeId).toBe(cardA.id)
      expect(applied[3].linkParam).toEqual({ kind: 'literal', value: 'https://example.com' })
      expect(applied[3].url).toBeUndefined()
    } finally {
      view.cleanup()
    }
  })
})
