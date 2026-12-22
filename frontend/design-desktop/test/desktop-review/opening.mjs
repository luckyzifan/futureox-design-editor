import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { exactFrame, importLocal, certifiedPixels } from './window.mjs'

export async function openingTransition(window, fixture, entry = 'fig') {
  const { page, expect } = window
  const source = entry !== 'fig'
  const overlay = page.getByTestId('document-opening')
  if (!source) {
    await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles({
      name: 'invalid-design.fig',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from('Not a design document'),
    })
    await expect(page.locator('.local-home-error')).toBeVisible()
    await expect(overlay).toHaveCount(0)
  }
  if (entry === 'source-menu') {
    await page.locator('.local-home').getByRole('button', { name: 'Figma', exact: true }).click()
    await page.getByTestId('home-new-design').click()
    await expect(page.getByTestId('canvas')).toBeVisible()
    await expect(overlay).toHaveCount(0)
  }
  await page.evaluate(() => {
    const result = { phases: [], replacements: 0, duplicateActivity: false }
    window.documentOpeningTrace = result
    let element
    const observe = () => {
      const current = document.querySelector('[data-testid=document-opening]')
      if (!current) return
      if (element && current !== element) result.replacements++
      element = current
      const phase = current.dataset.phase
      if (phase && result.phases.at(-1) !== phase) result.phases.push(phase)
      if (document.querySelector('.document-transition.activity-banner')) result.duplicateActivity = true
    }
    new MutationObserver(observe).observe(document.body, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['data-phase'],
    })
    observe()
  })
  const start = entry === 'source-menu' ? await openLargeFromMenu(window, fixture)
    : (await importLocal(window, fixture, source ? 'opening.sketch' : 'opening.fig')).start
  if (source) {
    await expect(page.locator('.source-board-navigation')).toBeVisible({ timeout: 40_000 })
    await expect(page.locator('.source-opening-surface image:visible, canvas.native-source-content:visible').first())
      .toBeVisible({ timeout: 40_000 })
  } else {
    await expect(page.getByRole('tree').locator('[data-layer-id]').first()).toBeVisible({ timeout: 25_000 })
    await exactFrame(page)
  }
  await expect(overlay).toHaveCount(0, { timeout: 30_000 })
  const trace = await page.evaluate(() => window.documentOpeningTrace)
  assert.deepEqual(trace.phases, ['reading', 'canvas', 'ready'], 'OPENING_PHASE_HANDOFF_INCOMPLETE')
  assert.equal(trace.replacements, 0, 'OPENING_OVERLAY_REMOUNTED')
  assert.equal(trace.duplicateActivity, false, 'OPENING_DISPLAYED_DUPLICATE_ACTIVITY')
  return { observations: { ...trace, elapsedMs: Math.round(performance.now() - start) } }
}

async function openLargeFromMenu({ page, app, staged }, fixture) {
  const file = await staged(fixture, 'menu-opening.sketch')
  await page.locator('button[aria-label="文件菜单"],button[aria-label="更多工作区操作"],.editor-header button.brand').first().click()
  // The picker selects a local copy. The app indexes and renders it through the production native process.
  await app.evaluate(({ dialog }, selected) => {
    const original = dialog.showOpenDialog
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = original
      return { canceled: false, filePaths: [selected] }
    }
  }, file)
  const start = performance.now()
  await page.getByRole('menuitem', { name: /^打开大型 JSON \/ Sketch/ }).click()
  return start
}

export async function workspaceOpening(window, mode, repeats = 1) {
  const { page, expect } = window
  const home = page.locator('.local-home')
  await home.getByRole('button', { name: mode, exact: true }).click()
  const design = JSON.parse(await readFile(new URL('./native-assets.fd', import.meta.url), 'utf8'))
  const names = ['Opening test Alpha', 'Opening test Beta']
  const ids = await page.evaluate(async ({ design, names }) => {
    const ids = []
    for (const name of names) {
      const document = { ...design, id: crypto.randomUUID(), name }
      const saved = await window.coreDesktop.workspace.commit({
        documentJson: JSON.stringify(document), expectedRevision: null, mutationId: crypto.randomUUID(),
      })
      if (saved.status !== 'ok') throw Error('WORKSPACE_SETUP_FAILED')
      ids.push(saved.id)
    }
    return ids
  }, { design, names })
  await home.locator('.local-home-filter button').first().click()

  const observe = () => page.evaluate(() => {
    window.workspaceOpeningObserver?.disconnect()
    const trace = { phases: [], legacyBanner: false }
    const update = () => {
      const phase = document.querySelector('[data-testid=document-opening]')?.dataset.phase
      if (phase && trace.phases.at(-1) !== phase) trace.phases.push(phase)
      trace.legacyBanner ||= !!document.querySelector('.document-transition.activity-banner')
    }
    window.workspaceOpeningTrace = trace
    window.workspaceOpeningObserver = new MutationObserver(update)
    window.workspaceOpeningObserver.observe(document.body, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['data-phase'],
    })
    update()
  })
  const enterHome = async () => {
    await page.waitForFunction(() => document.querySelector('.app-shell')?.getAttribute('aria-busy') === 'false')
    if (mode === 'Figma') await page.locator('.workspace-tab-new').first().click()
    else {
      await page.locator('button.brand').first().click()
      await page.getByRole('menuitem', { name: /^(本机首页|Local home)$/ }).click()
    }
  }
  const frames = new Map()
  const activate = async (action, name, cold) => {
    await observe()
    await action()
    await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true')
    await page.waitForFunction(id => [...document.querySelectorAll('.kernel-presentation')].some(surface =>
      surface.dataset.displayedDocument === id && surface.dataset.requestedDocument === id), ids[names.indexOf(name)])
    await exactFrame(page)
    await expect(page.getByTestId('document-opening')).toHaveCount(0)
    const trace = await page.evaluate(() => window.workspaceOpeningTrace)
    assert.deepEqual(trace.phases, cold ? ['reading', 'canvas', 'ready'] : [], 'WORKSPACE_OPENING_PHASES_DIFFER')
    assert.equal(trace.legacyBanner, false, 'WORKSPACE_OPENING_LEGACY_BANNER')
    const pixels = await certifiedPixels(page.getByTestId('canvas').first(), page)
    const previous = frames.get(name)
    if (previous) expect(pixels).toEqual(previous)
    else frames.set(name, pixels)
  }
  const recent = name => home.locator('.local-home-file').filter({ hasText: name })
  const tab = name => page.getByRole('tab', { name, exact: true })
  await activate(() => recent(names[0]).click(), names[0], true)
  await enterHome()
  await activate(() => recent(names[1]).click(), names[1], true)
  await activate(() => tab(names[0]).click(), names[0], false)
  await activate(async () => {
    if (mode === 'Sketch') {
      await page.getByTestId('canvas').first().focus()
      await page.keyboard.press('Control+Tab')
    } else await tab(names[1]).click()
  }, names[1], false)
  await enterHome()
  await activate(() => recent(names[0]).click(), names[0], false)
  for (let index = 0; index < repeats; index++) {
    const name = names[(index + 1) % names.length]
    const reclaim = page.evaluate(() => window.coreDesktop.reclaimMemory())
    await activate(() => tab(name).click(), name, false)
    const result = await reclaim
    expect(result.status).toBe('ok')
  }
  return { observations: { firstOpens: 2, revisits: 3 + repeats, memoryReclaims: repeats } }
}
