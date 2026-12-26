// Focused helper and source contracts for #5330: identify the persisted parent
// frame, expand it through the real layer disclosure with aria-expanded checks,
// then edit progressive layer blur through the current BlurEffectPanel dialog.
// No live Electron GUI.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { configureProgressiveLayerBlur } from '../scripts/lib/blur-effect-controls.mjs'
import { expandLayerRow, findLayerParent } from '../scripts/lib/layer-tree-controls.mjs'

function documentWithFrame() {
  const child = { id: 'child-1', kind: 'rectangle', children: [] }
  const otherChild = { id: 'child-2', kind: 'rectangle', children: [] }
  const parent = { id: 'frame-1', kind: 'frame', name: '推断画板', children: [child.id, otherChild.id] }
  const other = { id: 'frame-2', kind: 'frame', name: '目标画板', children: [] }
  return { nodes: { [parent.id]: parent, [other.id]: other, [child.id]: child, [otherChild.id]: otherChild } }
}

test('#5330 layer helper resolves the unique persisted parent and rejects broken hierarchies', () => {
  const document = documentWithFrame()
  assert.equal(findLayerParent(document, 'child-1').id, 'frame-1')
  assert.throws(() => findLayerParent(document, 'missing'), /exactly one persisted parent, found 0/)
  assert.throws(() => findLayerParent({
    nodes: {
      a: { id: 'a', children: ['child'] },
      b: { id: 'b', children: ['child'] },
      child: { id: 'child', children: [] },
    },
  }, 'child'), /exactly one persisted parent, found 2/)
  assert.throws(() => findLayerParent(null, 'child'), /requires a persisted document/)
  assert.throws(() => findLayerParent(document, ''), /requires a child id/)
})

function expandFixture({ expanded = 'false', name = '推断画板', id = 'frame-1', missingDisclosure = false, ignoreClick = false } = {}) {
  const state = { expanded }
  const calls = []
  const row = {
    async getAttribute(attribute) {
      return attribute === 'aria-expanded' ? state.expanded : null
    },
    locator(selector) {
      assert.equal(selector, 'button.disclosure')
      return disclosure
    },
  }
  const disclosure = {
    async getAttribute(attribute) {
      if (attribute !== 'aria-label') return null
      return `${state.expanded === 'true' ? '折叠' : '展开'} ${name}`
    },
  }
  const page = {
    getByTestId(testId) {
      assert.equal(testId, `layer-${id}`)
      return row
    },
  }
  const expect = target => ({
    async toBeVisible() {
      if (target === disclosure && missingDisclosure) throw new Error('disclosure is not visible')
    },
    async toHaveAttribute(attribute, expected) {
      const actual = await target.getAttribute(attribute)
      if (actual !== expected) throw new Error(`expected ${attribute}=${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
    },
  })
  const click = async (label, target) => {
    calls.push({ label, target })
    assert.equal(target, disclosure)
    if (!ignoreClick) state.expanded = 'true'
  }
  return { page, expect, click, state, calls, row, disclosure }
}

test('#5330 layer disclosure expands through the real button and verifies aria-expanded', async () => {
  const fixture = expandFixture()
  const row = await expandLayerRow(fixture.page, fixture.expect, fixture.click, { id: 'frame-1', name: '推断画板' })
  assert.equal(row, fixture.row)
  assert.equal(fixture.state.expanded, 'true')
  assert.deepEqual(fixture.calls.map(call => call.label), ['expand layer 推断画板'])

  const alreadyOpen = expandFixture({ expanded: 'true' })
  await expandLayerRow(alreadyOpen.page, alreadyOpen.expect, alreadyOpen.click, { id: 'frame-1', name: '推断画板' })
  assert.equal(alreadyOpen.calls.length, 0, 'already expanded rows must not be toggled closed')
})

test('#5330 layer disclosure fails closed on missing state, failed expansion, or non-disclosure clicks', async () => {
  const missingState = expandFixture({ expanded: null })
  await assert.rejects(
    expandLayerRow(missingState.page, missingState.expect, missingState.click, { id: 'frame-1', name: '推断画板' }),
    /must expose aria-expanded before disclosure/,
  )
  assert.equal(missingState.calls.length, 0)

  const ignored = expandFixture({ ignoreClick: true })
  await assert.rejects(
    expandLayerRow(ignored.page, ignored.expect, ignored.click, { id: 'frame-1', name: '推断画板' }),
    /aria-expanded/,
  )

  const hiddenDisclosure = expandFixture({ missingDisclosure: true })
  await assert.rejects(
    expandLayerRow(hiddenDisclosure.page, hiddenDisclosure.expect, hiddenDisclosure.click, { id: 'frame-1', name: '推断画板' }),
    /not visible/,
  )
  assert.equal(hiddenDisclosure.calls.length, 0)

  await assert.rejects(expandLayerRow({}, null, null, { id: '', name: '推断画板' }), /requires a layer id/)
  await assert.rejects(expandLayerRow({}, null, null, { id: 'frame-1', name: '' }), /requires the localized layer name/)
  await assert.rejects(expandLayerRow({}, null, null, { id: 'frame-1', name: '推断画板' }), /requires the real click helper/)
})

function blurFixture({ panelOpens = true, progressiveFails = false, endFieldAppears = true } = {}) {
  const state = {
    menuOpen: false, triggerExpanded: false, panelOpen: false, progressive: false, endClicked: false, typed: '',
  }
  const calls = []
  const addButton = { role: 'button', name: '添加效果' }
  const menuItem = { role: 'menuitem', name: '图层模糊' }
  const trigger = {
    role: 'button', name: '图层模糊 · 设置',
    async getAttribute(attribute) { return attribute === 'aria-expanded' ? String(state.triggerExpanded) : null },
  }
  const progressive = {
    role: 'button', name: '渐进',
    async getAttribute(attribute) { return attribute === 'aria-pressed' ? String(state.progressive) : null },
  }
  const endStrength = { role: 'spinbutton', name: '终点强度' }
  const panel = {
    role: 'dialog', name: '图层模糊 · 设置',
    getByRole(role, options) {
      assert.equal(role, 'button')
      assert.equal(options.exact, true)
      assert.equal(options.name, '渐进')
      return progressive
    },
    getByLabel(label, options) {
      assert.equal(label, '终点强度')
      assert.equal(options.exact, true)
      return endStrength
    },
  }
  const page = {
    getByRole(role, options) {
      assert.equal(options.exact, true)
      if (role === 'button' && options.name === '添加效果') return addButton
      if (role === 'menuitem' && options.name === '图层模糊') return menuItem
      if (role === 'button' && options.name === '图层模糊 · 设置') return trigger
      if (role === 'dialog' && options.name === '图层模糊 · 设置') return panel
      throw new Error(`Unexpected role lookup: ${role} ${options.name}`)
    },
  }
  const expect = target => ({
    async toBeVisible() {
      if (target === panel && !state.panelOpen) throw new Error('blur settings dialog is not visible')
      if (target === progressive && !state.panelOpen) throw new Error('progressive button is not visible')
      if (target === endStrength && !(state.progressive && endFieldAppears)) throw new Error('end strength field is not visible')
    },
    async toHaveAttribute(attribute, expected) {
      const actual = await target.getAttribute(attribute)
      if (actual !== expected) throw new Error(`expected ${attribute}=${expected}, got ${actual}`)
    },
  })
  const click = async (label, target) => {
    calls.push(`click:${label}`)
    if (label === '添加效果' && target === addButton) state.menuOpen = true
    else if (label === 'add layer blur effect' && target === menuItem) {
      assert.equal(state.menuOpen, true)
      if (panelOpens) {
        state.triggerExpanded = true
        state.panelOpen = true
      }
    } else if (label === 'enable progressive blur' && target === progressive) {
      assert.equal(state.panelOpen, true)
      if (!progressiveFails) state.progressive = true
    } else if (label === 'gradient end strength' && target === endStrength) {
      assert.equal(state.progressive && endFieldAppears, true)
      state.endClicked = true
    } else throw new Error(`Unexpected click: ${label}`)
  }
  const key = async value => {
    calls.push(`key:${value}`)
    assert.ok(['Meta+A', 'Enter'].includes(value))
  }
  const type = async value => {
    calls.push(`type:${value}`)
    assert.equal(state.endClicked, true)
    state.typed = value
  }
  return { page, expect, click, key, type, state, calls }
}

test('#5330 progressive blur helper uses the current settings dialog and end strength field', async () => {
  const fixture = blurFixture()
  const result = await configureProgressiveLayerBlur(fixture.page, fixture.expect, fixture.click, fixture.key, {
    endCount: 3, type: fixture.type,
  })
  assert.equal(result.panel.role, 'dialog')
  assert.equal(result.endStrength, fixture.page.getByRole('dialog', { name: '图层模糊 · 设置', exact: true }).getByLabel('终点强度', { exact: true }))
  assert.equal(fixture.state.menuOpen, true)
  assert.equal(fixture.state.triggerExpanded, true)
  assert.equal(fixture.state.panelOpen, true)
  assert.equal(fixture.state.progressive, true)
  assert.equal(fixture.state.typed, '3')
  assert.deepEqual(fixture.calls, [
    'click:添加效果', 'click:add layer blur effect', 'click:enable progressive blur',
    'click:gradient end strength', 'key:Meta+A', 'type:3', 'key:Enter',
  ])
})

test('#5330 progressive blur helper fails closed on stale panel entries or invalid input', async () => {
  const noPanel = blurFixture({ panelOpens: false })
  await assert.rejects(
    configureProgressiveLayerBlur(noPanel.page, noPanel.expect, noPanel.click, noPanel.key, { endCount: 3, type: noPanel.type }),
    /aria-expanded/,
  )
  assert.deepEqual(noPanel.calls, ['click:添加效果', 'click:add layer blur effect'])

  const noToggle = blurFixture({ progressiveFails: true })
  await assert.rejects(
    configureProgressiveLayerBlur(noToggle.page, noToggle.expect, noToggle.click, noToggle.key, { endCount: 3, type: noToggle.type }),
    /aria-pressed/,
  )
  assert.equal(noToggle.calls.includes('click:gradient end strength'), false)

  const noField = blurFixture({ endFieldAppears: false })
  await assert.rejects(
    configureProgressiveLayerBlur(noField.page, noField.expect, noField.click, noField.key, { endCount: 3, type: noField.type }),
    /end strength field is not visible/,
  )
  assert.equal(noField.state.endClicked, false)

  const invalid = blurFixture()
  await assert.rejects(
    configureProgressiveLayerBlur(invalid.page, invalid.expect, invalid.click, invalid.key, { endCount: -1, type: invalid.type }),
    /non-negative number/,
  )
  assert.deepEqual(invalid.calls, [])
  await assert.rejects(
    configureProgressiveLayerBlur(invalid.page, invalid.expect, invalid.click, invalid.key, { endCount: 3, type: null }),
    /text-input helper/,
  )
})

test('#5330 source contracts keep current layer disclosure and BlurEffectPanel entries', async () => {
  const [script, layerHelper, blurHelper, layers, blurPanel, inspector, effectsMenu] = await Promise.all([
    readFile(new URL('../scripts/check-canvas-interaction.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../scripts/lib/layer-tree-controls.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../scripts/lib/blur-effect-controls.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../../design-client/src/Layers.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../../design-client/src/BlurEffectPanel.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../../design-client/src/Inspector.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../../design-client/src/EffectsAddMenu.tsx', import.meta.url), 'utf8'),
  ])
  assert.match(script, /import \{ configureProgressiveLayerBlur \} from '\.\/lib\/blur-effect-controls\.mjs'/)
  assert.match(script, /import \{ expandLayerRow, findLayerParent \} from '\.\/lib\/layer-tree-controls\.mjs'/)
  const gridCheck = script.indexOf("checked('native grid mode consumes solved Rust cells")
  const parentLookup = script.indexOf('findLayerParent(')
  const expandCall = script.indexOf('expandLayerRow(')
  const targetClick = script.indexOf("click('gradient blur target'")
  const blurSetup = script.indexOf('configureProgressiveLayerBlur(')
  const blurStore = script.indexOf('.effects[0].gradientBlur?.endCount).toBe(3)')
  const fixtureReload = script.indexOf('reloadWorkspace(fixture.name,120000)')
  const savedCheck = script.indexOf('assert.deepEqual((await stored(fixture.name)).document,kernelSaved.document)')
  assert.ok(gridCheck > 0 && parentLookup > gridCheck && expandCall > parentLookup && targetClick > expandCall,
    'The script must resolve and expand the current parent frame before selecting the gradient blur target')
  assert.ok(blurSetup > targetClick && blurStore > blurSetup,
    'Progressive blur must be configured through the current panel before persisted assertions')
  assert.ok(fixtureReload > blurStore && savedCheck > fixtureReload,
    'Gradient blur persistence must reload through the real workspace resume path')
  assert.equal(script.includes("getByLabel('渐变模糊'"), false, 'The removed inline Figma checkbox must not be used')
  assert.equal(script.includes("page.getByLabel('终点强度'"), false, 'The blur end strength field belongs to the current settings dialog')
  assert.equal((script.match(/page\.reload\(\)/g) || []).length, 1,
    'Renderer reloads must funnel through the single home-resume helper')
  assert.ok(script.includes('reloadWorkspace(fixture.name, 240000)'), 'Software fixture reload must also resume through home')
  assert.match(layerHelper, /button\.disclosure/)
  assert.match(layerHelper, /aria-expanded/)
  assert.match(layerHelper, /aria-label/)
  assert.match(layerHelper, /展开 \$\{name\}/)
  assert.match(blurHelper, /图层模糊 · 设置/)
  assert.match(blurHelper, /aria-expanded/)
  assert.match(blurHelper, /渐进/)
  assert.match(blurHelper, /aria-pressed/)
  assert.match(blurHelper, /终点强度/)
  assert.match(layers, /visibleExpanded = !activeTypeFilters && \(layerQuery\.trim\(\) \? rowHasVisibleChildren\(start \+ offset, rows\) : expanded\)/)
  assert.match(layers, /aria-expanded=\{n\.children\.length && !activeTypeFilters \? visibleExpanded : undefined\}/)
  assert.match(layers, /className="disclosure"/)
  assert.match(layers, /aria-label=\{`\$\{visibleExpanded \? text\.collapseLayer : text\.expandLayer\} \$\{n\.name\}`\}/)
  assert.match(blurPanel, /role="dialog" aria-label=\{settings\}/)
  assert.match(blurPanel, /aria-expanded=\{open\}/)
  assert.match(blurPanel, /tr\(progressive \? '渐进' : '均匀'\)/)
  assert.match(blurPanel, /radiusField\('终点强度'/)
  assert.match(blurPanel, /setProgressiveMode/)
  assert.match(inspector, /blur: '图层模糊'/)
  assert.match(inspector, /<EffectsAddMenu\b[^>]*\bonChoose=\{addEffectChoice\}/)
  assert.match(inspector, /<LiveBlurEffectPanel/)
  assert.match(inspector, /<EffectsAddMenu disabled=\{propertyEditBlocked\} items=\{effectAddItems\}/)
  assert.match(effectsMenu, /role="menuitem"/)
})
